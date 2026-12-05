/**
 * GameService: creates games, keeps one GameActor per live game, rebuilds
 * actors from the database (after a restart, or when an actor failed to
 * persist), and routes every player input to the right actor.
 *
 * A game is created with a fresh 32-byte secret (sealed at rest), the
 * players' frozen decks and their commitments (GAME_CREATED, docs/tcg/03 §5):
 * the server is bound to its randomness and to both decks before either
 * player contributes entropy, and the first player is decided by lot from
 * the resulting seed. In protocol v2 the game starts only once both
 * players have also authorised their session keys with Keychain; a player
 * who declines, or does not answer in time, calls the game off.
 *
 * Every accepted command gets an ack signed with the server's ack key, when
 * one is configured (docs/tcg/11-ack-firmati.md).
 *
 * Anyone signed in may watch one live game at a time (docs/tcg/10); the
 * watch ends when they stop, disconnect, or the game ends.
 *
 * Players and spectators chat at the table (docs/tcg/28-chat.md). A
 * finished game's actor stays a minute before it is let go, so the players
 * can still say "good game" once the result is in.
 *
 * An auto game (docs/tcg/23-automatica.md) has no actor: the AI plays both
 * seats to the end inside the unit of work that creates it, and the game is
 * stored finished. Its result goes on chain like any other.
 *
 * A game may seat the server's AI against a player (a daily challenge,
 * docs/tcg/24-sfide.md): that entrant has an AI profile instead of a user.
 * Such a game is protocol v1 (the AI cannot sign moves, so nobody does),
 * plays by its mode's time policy, and, being a player against the house,
 * its result is not published on chain.
 *
 * Before a game that brings no rules of its own is created, the Chaos Wheel
 * spins when its mode is one of the wheel's (docs/tcg/30-ruota-del-chaos.md):
 * the slice it lands on is stored with the game, and its rule, if any, joins
 * the game's conditions, so GAME_CREATED records it, the engine plays by it
 * and a replay plays the same game. A boss fight brings its own rule and
 * auto games never spin.
 */
import { createCoreCommandRegistry } from "@magic8/engine/domain/commands/registerCoreCommands.js";
import { ChaosWheel } from "@magic8/engine/domain/conditions/ChaosWheel.js";
import { ChaChaRandom } from "@magic8/engine/domain/random/ChaChaRandom.js";
import { EntropySource, GameMode, GameProtocol, GameRecorder, LATEST_GAME_PROTOCOL, SEATS, ackMessage, bytesToHex, canonicalDeck, createGameEngine, deckCommitment, gameResultRecord, hexToBytes, seedCommitment } from "@magic8/protocol";
import { assertImplements } from "../../../kernel/contracts.js";
import { ulid } from "../../../kernel/ulid.js";
import { DEFAULT_TIME_POLICY } from "../domain/TurnClock.js";
import { playAutoGame } from "./AutoGame.js";
import { GameActor, GameError, GameStatus } from "./GameActor.js";
import { GAME_REPOSITORY_METHODS } from "./ports.js";

const SECRET_BYTES = 32;
/** Modes whose results stay off chain: games against the house. */
const UNPUBLISHED_MODES = Object.freeze(/** @type {string[]} */ ([GameMode.DAILY]));
/** How long a finished game's players may still chat before the game is let go. */
const CHAT_AFTER_GAME_MS = 60_000;

/**
 * @typedef {Readonly<{ userId: string | null, account: string, deckId: string | null, deck: readonly { cardId: string, count: number }[], ai?: import("./ports.js").AiProfile }>} Entrant
 *   a player (`userId`) or the server's AI (`ai`, `userId` null)
 */

export class GameService {
  #repository;
  #currentContent;
  #contentVersion;
  #effects;
  #secrets;
  #notifier;
  #clock;
  #random;
  #unitOfWork;
  #audit;
  #logger;
  #timePolicy;
  #network;
  #results;
  #ackSigner;
  #signatures;
  #gameProtocol;
  #createAi;
  #timePolicies;
  #wheel;
  /** @type {((summary: import("./ports.js").FinishedGame) => Promise<void>)[]} */
  #finishedListeners = [];
  /** @type {((summary: import("./ports.js").AbortedGame) => Promise<void>)[]} */
  #abortedListeners = [];
  /** @type {Map<string, GameActor>} */
  #actors = new Map();
  /** @type {Map<string, string>} spectator user id → game id */
  #watching = new Map();
  /** @type {Map<string, number>} finished game id → when a tick first found it over */
  #overSince = new Map();
  /** @type {Map<string, Promise<GameActor | null>>} actors being rebuilt */
  #loading = new Map();

  /**
   * @param {{
   *   repository: import("./ports.js").GameRepository,
   *   currentContent: () => { hash: string, engineVersion: string, content: import("@magic8/engine/domain/content/GameContent.js").GameContent },
   *   contentVersion: (hash: string) => Promise<{ hash: string, engineVersion: string, content: import("@magic8/engine/domain/content/GameContent.js").GameContent } | null>,
   *   effects: import("@magic8/engine/domain/effects/EffectRegistry.js").EffectRegistry,
   *   secrets: import("../../../kernel/crypto/SecretBox.js").SecretBox,
   *   notifier: import("./ports.js").GameNotifier,
   *   clock: import("../../../kernel/time.js").Clock,
   *   random: import("../../../kernel/random.js").SecureRandom,
   *   unitOfWork: import("../../../kernel/unitOfWork.js").UnitOfWork,
   *   audit: import("../../../kernel/audit/AuditTrail.js").AuditTrail,
   *   logger: import("../../../kernel/logger.js").Logger,
   *   network: string,
   *   results?: import("./ports.js").ResultOutbox | null,
   *   timePolicy?: Partial<import("../domain/TurnClock.js").TimePolicy>,
   *   ackSigner?: import("./ports.js").AckSigner | null,
   *   signatures?: import("./ports.js").MoveSignatures | null,
   *   gameProtocol?: number,
   *   createAi?: import("./ports.js").AiFactory | null,
   *   timePolicies?: Readonly<Record<string, Partial<import("../domain/TurnClock.js").TimePolicy>>>,
   *   wheel?: ChaosWheel,
   * }} deps `gameProtocol`: the version new games are created with (2: signed moves, which needs `signatures`);
   *   `createAi`: builds the AI of a seat the server plays (none: no such games); `timePolicies`: per mode, over `timePolicy`;
   *   `wheel`: the Chaos Wheel new games spin (none: the still wheel, every game by the plain rules)
   */
  constructor({ repository, currentContent, contentVersion, effects, secrets, notifier, clock, random, unitOfWork, audit, logger, network, results = null, timePolicy = {}, ackSigner = null, signatures = null, gameProtocol = LATEST_GAME_PROTOCOL, createAi = null, timePolicies = {}, wheel = ChaosWheel.STILL }) {
    assertImplements(repository, GAME_REPOSITORY_METHODS, "GameRepository");
    this.#repository = repository;
    this.#currentContent = currentContent;
    this.#contentVersion = contentVersion;
    this.#effects = effects;
    this.#secrets = secrets;
    this.#notifier = notifier;
    this.#clock = clock;
    this.#random = random;
    this.#unitOfWork = unitOfWork;
    this.#audit = audit;
    this.#logger = logger;
    this.#network = network;
    this.#results = results;
    this.#ackSigner = ackSigner;
    this.#signatures = signatures;
    this.#gameProtocol = gameProtocol;
    this.#createAi = createAi;
    this.#timePolicies = timePolicies;
    this.#wheel = wheel;
    this.#timePolicy = Object.freeze({ ...DEFAULT_TIME_POLICY, ...timePolicy });
  }

  /**
   * Called after a game ends and is committed (ranking, statistics). A listener that fails is logged; the game is over anyway.
   * @param {(summary: import("./ports.js").FinishedGame) => Promise<void>} listener
   */
  onGameFinished(listener) {
    this.#finishedListeners.push(listener);
  }

  /**
   * Called while a game that never started is called off, inside that unit of work: what the listener writes
   * commits with the abort, and a listener that fails fails the abort like any failed write.
   * @param {(summary: import("./ports.js").AbortedGame) => Promise<void>} listener
   */
  onGameAborted(listener) {
    this.#abortedListeners.push(listener);
  }

  /**
   * Finished games of a mode since a time, oldest first (listeners catch up on games they missed).
   * @param {{ mode: string, since: number, limit?: number }} query
   */
  finishedGames({ mode, since, limit = 500 }) {
    return this.#repository.listFinished({ mode, since, limit });
  }

  /**
   * @param {string} userId
   * @param {string} mode
   */
  countFinished(userId, mode) {
    return this.#repository.countFinished(userId, mode);
  }

  /**
   * The finished games an account played, newest first, a page at a time: `next` continues the list, null at its end.
   * @param {{ account: string, before?: string | null, limit?: number }} query
   */
  async history({ account, before = null, limit = 30 }) {
    const games = await this.#repository.listHistory({ account, before, limit: limit + 1 });
    const page = games.slice(0, limit);
    return Object.freeze({ account, games: Object.freeze(page), next: games.length > limit ? page[page.length - 1].gameId : null });
  }

  get timePolicy() {
    return this.#timePolicy;
  }

  /** The public key that signs acks, or null when acks are not signed. */
  get ackKey() {
    return this.#ackSigner?.publicKey ?? null;
  }

  /**
   * Creates a game for two entrants (seat order as given) and tells both.
   * @param {{ mode?: string, entrants: readonly Entrant[] }} request
   * @returns {Promise<string>} the game id
   */
  async createGame(request) {
    const staged = await this.#unitOfWork(() => this.stageGame(request));
    this.launchGame(staged);
    return staged.game.id;
  }

  /**
   * Writes a new game inside the caller's unit of work (matchmaking pairs
   * the tickets and creates the game atomically). Nothing is announced:
   * call launchGame once the unit of work has committed.
   * @param {{ mode?: string, entrants: readonly Entrant[], conditions?: readonly Readonly<Record<string, unknown>>[] }} request
   *   `conditions`: the game's match conditions as plain data, naming seats (a boss fight's, docs/tcg/24-sfide.md);
   *   without any, the Chaos Wheel spins in the modes it spins in, and its slice's rule becomes the game's
   * @returns {Promise<Readonly<{ game: import("./ports.js").StoredGame, recorder: GameRecorder }>>}
   */
  async stageGame({ mode = GameMode.CASUAL, entrants, conditions: brought = [] }) {
    const { hash, engineVersion } = this.#currentContent();
    const slice = brought.length === 0 && this.#wheel.spinsIn(mode) ? this.#wheel.spin(ChaChaRandom.fromSeed(bytesToHex(this.#random.bytes(SECRET_BYTES)))) : null;
    const conditions = slice === null ? brought : this.#wheel.conditionsOf(slice, SEATS);
    const seatsAi = entrants.some((entrant) => entrant.ai !== undefined);
    if (seatsAi && this.#createAi === null) {
      throw new Error("a game seats the AI but nothing builds AIs (createAi)");
    }
    const protocolVersion = seatsAi ? GameProtocol.V1 : this.#gameProtocol;
    const id = ulid(this.#clock, this.#random);
    const secret = bytesToHex(this.#random.bytes(SECRET_BYTES));
    const decks = entrants.map((entrant) => canonicalDeck(entrant.deck.map((entry) => [entry.cardId, entry.count])));
    const recorder = new GameRecorder({ gameId: id, secret, decks, version: protocolVersion });
    const now = this.#clock.now();
    const created = recorder.created({ mode, network: this.#network, engineVersion, contentHash: hash, accounts: entrants.map((entrant) => entrant.account), ms: 0, conditions });
    /** @type {import("./ports.js").StoredGame} */
    const game = Object.freeze({
      id,
      mode,
      status: GameStatus.CREATED,
      network: this.#network,
      protocolVersion,
      engineVersion,
      contentHash: hash,
      sealedSecret: this.#secrets.seal(hexToBytes(secret), secretContext(id)),
      seedCommit: seedCommitment(secret),
      firstSeat: null,
      winnerSeat: null,
      endReason: null,
      version: 0,
      lastEventSeq: created.event.i,
      chainHead: created.head,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      conditions: Object.freeze([...conditions]),
      wheel: slice?.id ?? null,
      players: Object.freeze(
        entrants.map((entrant, index) =>
          Object.freeze({
            seat: seatAt(index),
            userId: entrant.userId,
            account: entrant.account,
            deckId: entrant.deckId,
            deck: decks[index],
            deckCommit: deckCommitment(secret, index, decks[index]),
            entropy: null,
            entropySource: null,
            ai: entrant.ai ?? null,
          }),
        ),
      ),
    });
    await this.#repository.insertGame(game, created);
    await this.#audit.record({ actorKind: "system", action: "gameplay.game_created", targetKind: "game", targetId: id, details: { mode, seats: entrants.map((entrant) => entrant.account), content: hash, ...(slice === null ? {} : { wheel: slice.id }) } });
    return Object.freeze({ game, recorder });
  }

  /**
   * Plays an auto game to its end and stores it finished, inside the caller's unit of work (the one that matches its
   * tickets). The players gave their entropy with their tickets, and the secret derives from the tickets' secrets
   * (autoGameSecret): nobody chose the seed. Nothing is announced: call announceFinished once the unit of work has
   * committed.
   * @param {{ entrants: readonly Entrant[], styles: readonly string[], secret: string, entropies: readonly string[] }} request seat order
   * @returns {Promise<import("./ports.js").FinishedGame>}
   */
  async playAutoGame({ entrants, styles, secret, entropies }) {
    const { hash, engineVersion, content } = this.#currentContent();
    const id = ulid(this.#clock, this.#random);
    const decks = entrants.map((entrant) => canonicalDeck(entrant.deck.map((entry) => [entry.cardId, entry.count])));
    const recorder = new GameRecorder({ gameId: id, secret, decks, version: GameProtocol.V1 });
    const now = this.#clock.now();
    const accounts = entrants.map((entrant) => entrant.account);
    const created = recorder.created({ mode: GameMode.AUTO, network: this.#network, engineVersion, contentHash: hash, accounts, ms: 0 });
    const players = Object.freeze(
      entrants.map((entrant, index) =>
        Object.freeze({ seat: seatAt(index), userId: entrant.userId, account: entrant.account, deckId: entrant.deckId, deck: decks[index], deckCommit: deckCommitment(secret, index, decks[index]), entropy: null, entropySource: null, ai: null }),
      ),
    );
    /** @type {import("./ports.js").StoredGame} */
    const game = Object.freeze({
      id,
      mode: GameMode.AUTO,
      status: GameStatus.CREATED,
      network: this.#network,
      protocolVersion: GameProtocol.V1,
      engineVersion,
      contentHash: hash,
      sealedSecret: this.#secrets.seal(hexToBytes(secret), secretContext(id)),
      seedCommit: seedCommitment(secret),
      firstSeat: null,
      winnerSeat: null,
      endReason: null,
      version: 0,
      lastEventSeq: created.event.i,
      chainHead: created.head,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      conditions: Object.freeze([]),
      wheel: null,
      players,
    });
    await this.#repository.insertGame(game, created);
    const opening = SEATS.map((seat, index) => recorder.joined({ seat, entropy: entropies[index], source: EntropySource.CLIENT, ms: 0 }));
    opening.push(recorder.started({ ms: 0 }));
    const engine = createGameEngine({
      content: { rules: content.gameRules, catalog: content.catalog, effects: this.#effects, createCommands: createCoreCommandRegistry },
      accounts,
      decks,
      firstSeat: recorder.firstSeat,
      engineSeed: recorder.engineSeed,
    });
    if (!engine.ok) {
      throw new Error(`auto game ${id}: the engine could not be built (${engine.error.message})`);
    }
    const started = engine.value.start();
    if (!started.ok) {
      throw new Error(`auto game ${id}: the engine did not start (${started.error.message})`);
    }
    const played = playAutoGame({ engine: engine.value, recorder, styles });
    const chained = [...opening, ...played.chained];
    const changes = { status: GameStatus.FINISHED, version: played.version, firstSeat: recorder.firstSeat, winnerSeat: played.winner, endReason: played.reason, startedAt: now, finishedAt: now };
    if (!(await this.#repository.appendEvents(id, created.event.i, chained, changes))) {
      throw new Error(`auto game ${id}: another writer appended events`);
    }
    for (const [index, seat] of SEATS.entries()) {
      await this.#repository.setEntropy(id, seat, entropies[index], EntropySource.CLIENT);
    }
    for (const { event } of chained.filter(({ event: candidate }) => candidate.k === "STATE_CHECKPOINT")) {
      await this.#repository.insertSnapshot(id, /** @type {number} */ (event.d.ver), /** @type {string} */ (event.d.sc));
    }
    await this.#repository.setResults(id, Object.fromEntries(SEATS.map((seat) => [seat, resultOf(seat, played.winner)])));
    const last = chained[chained.length - 1];
    if (this.#results !== null) {
      const payload = gameResultRecord({ gameId: id, mode: GameMode.AUTO, accounts, seq: last.event.i, head: last.head, winner: played.winner, reason: played.reason });
      await this.#results.enqueueResult({ network: this.#network, gameId: id, payload });
    }
    await this.#audit.record({ actorKind: "system", action: "gameplay.auto_game_played", targetKind: "game", targetId: id, details: { seats: accounts, styles: [...styles], winner: played.winner, turns: played.turn, content: hash } });
    if (played.fallbacks > 0) {
      this.#logger.warn("the AI had no move the engine accepted; the smallest move was made instead", { game: id, moves: played.fallbacks });
    }
    return Object.freeze({
      gameId: id,
      mode: GameMode.AUTO,
      finishedAt: now,
      winnerSeat: played.winner,
      endReason: played.reason,
      turn: played.turn,
      players: Object.freeze(players.map(({ seat, userId, account }) => Object.freeze({ seat, userId, account }))),
    });
  }

  /**
   * Tells the finished-game listeners about a game that ended outside an actor (an auto game), once committed.
   * @param {import("./ports.js").FinishedGame} summary
   */
  announceFinished(summary) {
    for (const listener of this.#finishedListeners) {
      listener(summary).catch((error) => this.#logger.error("a finished-game listener failed", { game: summary.gameId, error: error instanceof Error ? error.message : String(error) }));
    }
  }

  /**
   * A finished game as anyone may replay it: its players and every event (the last one reveals the secret and the
   * decks, so the whole game can be rebuilt with the engine). Null for a game that is not finished.
   * @param {string} gameId
   */
  async finishedGame(gameId) {
    const game = await this.#repository.findGame(gameId);
    if (game === null || game.status !== GameStatus.FINISHED) {
      return null;
    }
    return Object.freeze({
      gameId: game.id,
      mode: game.mode,
      protocol: game.protocolVersion,
      engineVersion: game.engineVersion,
      contentHash: game.contentHash,
      winnerSeat: game.winnerSeat,
      endReason: game.endReason,
      finishedAt: game.finishedAt,
      players: Object.freeze(game.players.map(({ seat, account }) => Object.freeze({ seat, account }))),
      events: await this.#repository.listEvents(gameId),
    });
  }

  /**
   * Starts the actor of a committed game and tells both players (they answer with their entropy).
   * @param {Readonly<{ game: import("./ports.js").StoredGame, recorder: GameRecorder }>} staged
   */
  launchGame({ game, recorder }) {
    const actor = this.#newActor(game, recorder, this.#currentContent().content);
    this.#actors.set(game.id, actor);
    const policy = this.#policyFor(game.mode);
    for (const player of game.players) {
      if (player.userId === null) {
        continue;
      }
      const opponent = game.players.find((other) => other.seat !== player.seat);
      const authorizeDeadline = game.protocolVersion >= GameProtocol.V2 ? { authorizeDeadline: game.createdAt + policy.authorizeMs } : {};
      this.#notifier.send(player.userId, "match.found", { gameId: game.id, mode: game.mode, seat: player.seat, opponent: { account: opponent?.account ?? null }, seedCommit: game.seedCommit, protocol: game.protocolVersion, entropyDeadline: game.createdAt + policy.entropyMs, ...authorizeDeadline });
    }
    actor.wakeAi().catch((error) => this.#logger.error("the AI could not join its game", { game: game.id, error: error instanceof Error ? error.message : String(error) }));
  }

  /**
   * The live game a user plays in, if any.
   * @param {string} userId
   */
  activeGameOf(userId) {
    for (const actor of this.#actors.values()) {
      if (!actor.isOver && actor.seatOf(userId) !== null) {
        return Promise.resolve(actor.id);
      }
    }
    return this.#repository.activeGameOf(userId);
  }

  /**
   * The users seated in a game this process runs that is not over (the lobby's "in a game").
   * @returns {Set<string>}
   */
  playingUsers() {
    const playing = new Set();
    for (const actor of this.#actors.values()) {
      if (!actor.isOver) {
        for (const userId of actor.userIds()) {
          playing.add(userId);
        }
      }
    }
    return playing;
  }

  /**
   * @param {string} userId
   * @param {unknown} gameId
   * @param {unknown} entropy
   */
  async entropy(userId, gameId, entropy) {
    const actor = await this.#actorFor(gameId);
    return actor === null ? notInGame() : actor.entropy(userId, entropy);
  }

  /**
   * v2: authorises the key the player's browser signs moves with.
   * @param {string} userId
   * @param {{ gameId: unknown, key: unknown, authorization: unknown }} request
   */
  async session(userId, { gameId, key, authorization }) {
    const actor = await this.#actorFor(gameId);
    return actor === null ? notInGame() : actor.session(userId, { key, authorization });
  }

  /**
   * v2: the player will not authorise a session key; the game, not yet started, is called off.
   * @param {string} userId
   * @param {unknown} gameId
   */
  async decline(userId, gameId) {
    const actor = await this.#actorFor(gameId);
    return actor === null ? notInGame() : actor.decline(userId);
  }

  /**
   * @param {string} userId
   * @param {{ gameId: unknown, commandId: unknown, expectedVersion: unknown, command: unknown, signature?: unknown }} request
   */
  async command(userId, { gameId, commandId, expectedVersion, command, signature }) {
    const actor = await this.#actorFor(gameId);
    if (actor === null) {
      return Object.freeze({ commandId: String(commandId).slice(0, 36), ok: false, error: Object.freeze({ code: GameError.NOT_IN_GAME, message: "no such game" }) });
    }
    return actor.command(userId, { commandId, expectedVersion, command, signature });
  }

  /**
   * @param {string} userId
   * @param {{ gameId: unknown, commandId: unknown, expectedVersion?: unknown, signature?: unknown }} request
   */
  async concede(userId, { gameId, commandId, expectedVersion, signature }) {
    const actor = await this.#actorFor(gameId);
    if (actor === null) {
      return Object.freeze({ commandId: String(commandId).slice(0, 36), ok: false, error: Object.freeze({ code: GameError.NOT_IN_GAME, message: "no such game" }) });
    }
    return actor.concede(userId, { commandId, expectedVersion, signature });
  }

  /**
   * The user's view of a game (their own perspective), or null.
   * @param {string} userId
   * @param {unknown} gameId
   */
  async view(userId, gameId) {
    const actor = await this.#actorFor(gameId);
    return actor === null ? null : actor.view(userId);
  }

  /**
   * Starts watching a live game (and stops watching any other).
   * @param {string} userId
   * @param {unknown} gameId
   */
  async watch(userId, gameId) {
    const actor = await this.#actorFor(gameId);
    if (actor === null) {
      return notInGame();
    }
    if (this.#watching.get(userId) !== actor.id) {
      this.unwatch(userId);
    }
    const result = await actor.watch(userId);
    if (result.ok) {
      this.#watching.set(userId, actor.id);
    }
    return result;
  }

  /** @param {string} userId */
  unwatch(userId) {
    const gameId = this.#watching.get(userId);
    if (gameId !== undefined) {
      this.#watching.delete(userId);
      this.#actors.get(gameId)?.unwatch(userId);
    }
  }

  /**
   * Games being played now, the most watched first.
   * @param {number} [limit]
   */
  liveGames(limit = 50) {
    const live = [...this.#actors.values()].filter((actor) => actor.status === GameStatus.ACTIVE && !actor.isOver).map((actor) => actor.summary());
    live.sort((left, right) => right.spectators - left.spectators || (right.startedAt ?? 0) - (left.startedAt ?? 0));
    return Object.freeze(live.slice(0, limit));
  }

  /**
   * A user connected or left: their games' clocks take it into account.
   * @param {string} userId
   * @param {boolean} connected
   */
  async presence(userId, connected) {
    if (!connected) {
      this.unwatch(userId);
    }
    const gameId = await this.activeGameOf(userId);
    const actor = gameId === null ? null : await this.#actorFor(gameId);
    await actor?.presence(userId, connected);
  }

  /**
   * A line said at a game's table, by one of its players or by someone watching it.
   * @param {{ userId: string, account: string }} speaker
   * @param {unknown} gameId
   * @param {unknown} text
   */
  async chat(speaker, gameId, text) {
    const actor = await this.#actorFor(gameId);
    return actor === null ? notInGame() : actor.chat(speaker, text);
  }

  /** Runs every live game's timers; forgets finished games once their players had time for a last word. */
  async tick() {
    const now = this.#clock.now();
    for (const actor of [...this.#actors.values()]) {
      if (actor.isOver) {
        this.#forgetSpectators(actor.id);
        const since = this.#overSince.get(actor.id) ?? now;
        this.#overSince.set(actor.id, since);
        // A game called off before it started has no chat to keep it.
        if (actor.status === GameStatus.ABORTED || now - since >= CHAT_AFTER_GAME_MS) {
          this.#actors.delete(actor.id);
          this.#overSince.delete(actor.id);
        }
        continue;
      }
      try {
        await actor.tick();
      } catch (error) {
        this.#logger.error("game tick failed", { game: actor.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  /** Rebuilds every unfinished game (server start). Players count as absent until they reconnect. */
  async restoreAll() {
    let restored = 0;
    for (const gameId of await this.#repository.listActive()) {
      const actor = await this.#actorFor(gameId);
      if (actor !== null) {
        for (const userId of await this.#playersOf(gameId)) {
          await actor.presence(userId, false);
        }
        restored += 1;
      }
    }
    return restored;
  }

  /** @param {string} gameId */
  #forgetSpectators(gameId) {
    for (const [userId, watched] of this.#watching) {
      if (watched === gameId) {
        this.#watching.delete(userId);
      }
    }
  }

  /** @param {unknown} gameId */
  async #actorFor(gameId) {
    if (typeof gameId !== "string") {
      return null;
    }
    const live = this.#actors.get(gameId);
    if (live !== undefined) {
      return live;
    }
    const pending = this.#loading.get(gameId) ?? this.#load(gameId);
    this.#loading.set(gameId, pending);
    try {
      return await pending;
    } finally {
      this.#loading.delete(gameId);
    }
  }

  /** @param {string} gameId */
  async #load(gameId) {
    const game = await this.#repository.findGame(gameId);
    if (game === null || game.status === GameStatus.FINISHED || game.status === GameStatus.ABORTED) {
      return null;
    }
    const version = game.engineVersion === this.#currentContent().engineVersion ? await this.#contentVersion(game.contentHash) : null;
    if (version === null) {
      this.#logger.error("the game's content or engine version cannot be loaded; the game cannot resume", { game: gameId, content: game.contentHash, engine: game.engineVersion });
      return null;
    }
    const secret = bytesToHex(this.#secrets.open(game.sealedSecret, secretContext(gameId)));
    /** @type {Record<string, string>} */
    const entropies = {};
    for (const player of game.players) {
      if (player.entropy !== null) {
        entropies[player.seat] = player.entropy;
      }
    }
    const recorder = new GameRecorder({ gameId, secret, decks: game.players.map((player) => player.deck), head: game.chainHead, nextSeq: game.lastEventSeq + 1, entropies, version: game.protocolVersion });
    const actor = this.#newActor(game, recorder, version.content);
    actor.replay(await this.#repository.listEvents(gameId));
    this.#actors.set(gameId, actor);
    await actor.wakeAi();
    // A rebuilt actor keeps streaming to whoever watched the one it replaces.
    for (const [userId, watched] of this.#watching) {
      if (watched === gameId) {
        actor.watch(userId).catch(() => this.#watching.delete(userId));
      }
    }
    return actor;
  }

  /**
   * @param {import("./ports.js").StoredGame} game
   * @param {GameRecorder} recorder
   * @param {import("@magic8/engine/domain/content/GameContent.js").GameContent} content the version the game was created with
   */
  #newActor(game, recorder, content) {
    const ais = new Map(game.players.flatMap((player) => (player.ai === null ? [] : [[player.seat, this.#aiFor(player.ai, content)]])));
    return new GameActor({
      game,
      recorder,
      content: { rules: content.gameRules, catalog: content.catalog, effects: this.#effects, createCommands: createCoreCommandRegistry },
      repository: this.#repository,
      notifier: this.#notifier,
      clock: this.#clock,
      random: this.#random,
      unitOfWork: this.#unitOfWork,
      logger: this.#logger,
      timePolicy: this.#policyFor(game.mode),
      onBroken: (gameId) => {
        this.#logger.error("game actor failed to persist; it will be rebuilt from the database", { game: gameId });
        this.#actors.delete(gameId);
      },
      signAck: (fields) => this.#signAck(fields),
      signatures: this.#signatures,
      results: UNPUBLISHED_MODES.includes(game.mode) ? null : this.#results,
      ais,
      onAborted: async (summary) => {
        for (const listener of this.#abortedListeners) {
          await listener(summary);
        }
      },
      onFinished: (summary) => {
        for (const listener of this.#finishedListeners) {
          listener(summary).catch((error) => this.#logger.error("a finished-game listener failed", { game: summary.gameId, error: error instanceof Error ? error.message : String(error) }));
        }
      },
    });
  }

  /**
   * @param {import("./ports.js").AiProfile} profile
   * @param {import("@magic8/engine/domain/content/GameContent.js").GameContent} content
   */
  #aiFor(profile, content) {
    if (this.#createAi === null) {
      throw new Error(`a seat is played by the AI "${profile.id}" but nothing builds AIs (createAi)`);
    }
    return this.#createAi(profile, content);
  }

  /**
   * The time policy of a mode's games.
   * @param {string} mode
   * @returns {import("../domain/TurnClock.js").TimePolicy}
   */
  #policyFor(mode) {
    const overrides = this.#timePolicies[mode];
    return overrides === undefined ? this.#timePolicy : Object.freeze({ ...this.#timePolicy, ...overrides });
  }

  /** @type {import("./GameActor.js").AckSignature} */
  #signAck(fields) {
    if (this.#ackSigner === null) {
      return {};
    }
    const at = this.#clock.now();
    const key = this.#ackSigner.publicKey;
    return Object.freeze({ at, key, sig: this.#ackSigner.sign(ackMessage({ ...fields, at, key })) });
  }

  /** @param {string} gameId */
  async #playersOf(gameId) {
    const game = await this.#repository.findGame(gameId);
    return game === null ? [] : game.players.flatMap((player) => (player.userId === null ? [] : [player.userId]));
  }
}

/** @param {number} index */
const seatAt = (index) => (index === 0 ? "s0" : "s1");

/**
 * @param {string} seat
 * @param {string | null} winner null for a draw
 */
const resultOf = (seat, winner) => {
  if (winner === null) {
    return "draw";
  }
  return seat === winner ? "win" : "loss";
};

/** @param {string} gameId */
const secretContext = (gameId) => `game:${gameId}`;

function notInGame() {
  return Object.freeze({ ok: false, error: Object.freeze({ code: GameError.NOT_IN_GAME, message: "no such game" }) });
}
