/**
 * The Chaos Wheel (docs/tcg/30-ruota-del-chaos.md): before a game that
 * brings no rules of its own is created, the wheel spins in the modes it
 * spins in. The slice is stored with the game and shown to its players; its
 * rule joins the game's conditions, so GAME_CREATED records it and the
 * engine plays by it. A practice game names the slice it was played by, and
 * the server plays it again by that rule.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BasicAi } from "@magic8/engine/domain/ai/BasicAi.js";
import { ChaosWheel } from "@magic8/engine/domain/conditions/ChaosWheel.js";
import { MatchConditions } from "@magic8/engine/domain/conditions/MatchConditions.js";
import { createCoreCommandRegistry } from "@magic8/engine/domain/commands/registerCoreCommands.js";
import { createCoreEffectRegistry } from "@magic8/engine/domain/effects/registerCoreEffects.js";
import { GameEngine } from "@magic8/engine/domain/game/GameEngine.js";
import { GameMode } from "@magic8/protocol";
import { uuidV4 } from "../../src/kernel/random.js";
import { buildTestApp, bundledContent, deterministicRandom } from "../helpers.js";

const ENTROPY = Object.freeze({ s0: "0a".repeat(16), s1: "0b".repeat(16) });
const HASTE = Object.freeze({ kind: "keyword", keyword: "haste" });

/**
 * A wheel of the given slices, spinning in the given modes.
 * @param {readonly { id: string, weight?: number, rule?: object }[]} slices
 * @param {readonly string[]} [modes]
 */
const wheelOf = (slices, modes = [GameMode.CASUAL, GameMode.DAILY, "practice"]) => ({
  schemaVersion: 1,
  modes,
  slices: slices.map(({ id, weight = 1, rule }) => ({ id, name: id, text: `The ${id} slice.`, weight, ...(rule === undefined ? {} : { rule }) })),
});

/** Alice and Bob, signed up, with a preconstructed deck each, on a server whose wheel is `chaosWheel`. */
async function world(chaosWheel) {
  const setup = await buildTestApp({ chaosWheel });
  const content = setup.app.catalog.current().content;
  const person = async (account, deckId) => {
    const user = await setup.users.findOrCreate({ network: "steem", account }, setup.clock.now(), uuidV4(deterministicRandom(`user:${account}`)));
    const inbox = [];
    setup.app.hub.attach(user.id, { send: (message) => inbox.push(JSON.parse(message)), close: () => undefined });
    return { id: user.id, inbox, entrant: { userId: user.id, account, deckId: null, deck: content.preconDecks.find((deck) => deck.id === deckId).entries } };
  };
  const alice = await person("alice", "precon_foundry");
  const bob = await person("bob", "precon_harvest");
  const games = setup.app.games;
  /** Creates a game and lets it start. @param {{ mode?: string, conditions?: object[] }} [request] */
  const play = async (request = {}) => {
    const gameId = await games.createGame({ entrants: [alice.entrant, bob.entrant], ...request });
    assert.equal((await games.entropy(alice.id, gameId, ENTROPY.s0)).ok, true);
    assert.equal((await games.entropy(bob.id, gameId, ENTROPY.s1)).ok, true);
    return gameId;
  };
  const created = async (gameId) => (await setup.database.maybeOne("SELECT payload FROM game_events WHERE game_id = $1 AND kind = 'GAME_CREATED'", [gameId])).payload;
  const stored = async (gameId) => (await setup.database.maybeOne("SELECT wheel, conditions FROM games WHERE id = $1", [gameId]));
  return { setup, content, alice, bob, games, play, created, stored };
}

describe("the chaos wheel — online games", () => {
  it("a slice with a rule: stored with the game, recorded in GAME_CREATED for both seats, played by the engine and shown to the players", async () => {
    const w = await world(wheelOf([{ id: "frenzy", rule: HASTE }]));
    const gameId = await w.play();
    assert.deepEqual(await w.stored(gameId), { wheel: "frenzy", conditions: [{ ...HASTE, players: ["s0", "s1"] }] });
    assert.deepEqual((await w.created(gameId)).cond, [{ ...HASTE, players: ["s0", "s1"] }]);
    const view = await w.games.view(w.alice.id, gameId);
    assert.equal(view.wheel, "frenzy");
    assert.deepEqual(view.snapshot.conditions, [{ ...HASTE, filter: {}, players: ["s0", "s1"] }], "the engine plays by it");
    const state = w.bob.inbox.filter((message) => message.d?.gameId === gameId).at(-1)?.d;
    assert.equal(state.wheel, "frenzy", "each player is told the slice with the game");
  });

  it("a calm slice: the slice is kept, no rule, the plain game", async () => {
    const w = await world(wheelOf([{ id: "calm" }]));
    const gameId = await w.play();
    assert.deepEqual(await w.stored(gameId), { wheel: "calm", conditions: [] });
    assert.equal((await w.created(gameId)).cond, undefined, "GAME_CREATED is as it always was");
    const view = await w.games.view(w.alice.id, gameId);
    assert.deepEqual([view.wheel, view.snapshot.conditions], ["calm", []]);
  });

  it("does not spin in a mode it does not name, nor in a game that brings its own rules (a boss fight)", async () => {
    const w = await world(wheelOf([{ id: "frenzy", rule: HASTE }], [GameMode.DAILY]));
    const casual = await w.play();
    assert.deepEqual(await w.stored(casual), { wheel: null, conditions: [] });
    assert.equal((await w.games.view(w.alice.id, casual)).wheel, null);
    const fortress = { kind: "enter_stats", attack: 0, health: 2, players: ["s0", "s1"] };
    const boss = await w.play({ mode: GameMode.DAILY, conditions: [fortress] });
    assert.deepEqual(await w.stored(boss), { wheel: null, conditions: [fortress] }, "the boss's rule, and no slice");
  });

  it("spins by the weights: over many games each slice lands about as often as its weight says", async () => {
    const w = await world(wheelOf([{ id: "calm", weight: 3 }, { id: "frenzy", weight: 1, rule: HASTE }]));
    const landed = { calm: 0, frenzy: 0 };
    for (let game = 0; game < 40; game += 1) {
      const staged = await w.games.stageGame({ entrants: [w.alice.entrant, w.bob.entrant] });
      landed[staged.game.wheel] += 1;
    }
    assert.ok(landed.calm > landed.frenzy && landed.frenzy > 0, JSON.stringify(landed));
  });

  it("a restarted server rebuilds the game with its slice", async () => {
    const w = await world(wheelOf([{ id: "frenzy", rule: HASTE }]));
    const gameId = await w.play();
    const restarted = await buildTestApp({ database: w.setup.database, clock: w.setup.clock, random: deterministicRandom("restart"), chaosWheel: wheelOf([{ id: "calm" }]) });
    const view = await restarted.app.games.view(w.alice.id, gameId);
    assert.deepEqual([view.wheel, view.snapshot.conditions], ["frenzy", [{ ...HASTE, filter: {}, players: ["s0", "s1"] }]], "the game keeps the slice it landed on, whatever the wheel is now");
  });

  it("the bundled wheel spins in casual and ranked games, not in the challenges nor in auto games", async () => {
    const bundled = await bundledContent();
    const wheel = ChaosWheel.fromPlain(bundled.chaosWheel);
    assert.equal(wheel.ok, true, JSON.stringify(wheel));
    assert.ok([GameMode.CASUAL, GameMode.RANKED].every((mode) => wheel.value.spinsIn(mode)));
    assert.equal(wheel.value.spinsIn(GameMode.DAILY), false, "the challenges keep their own rules");
    assert.equal(wheel.value.spinsIn(GameMode.AUTO), false, "auto games are played by the plain rules");
    const w = await world(true);
    const gameId = await w.play();
    assert.ok(wheel.value.slice((await w.stored(gameId)).wheel) !== undefined);
  });
});

describe("the chaos wheel — practice games", () => {
  /**
   * A practice game played to its end by the AI for both seats, by a slice's rule.
   * @param {import("@magic8/engine/domain/content/GameContent.js").GameContent} content
   * @param {{ seed: string, rule?: object, wheel?: string }} game
   */
  function practiceGame(content, { seed, rule, wheel }) {
    const [mine, theirs] = content.preconDecks;
    const seats = [
      { id: "player", deckList: mine },
      { id: "ai", deckList: theirs },
    ];
    const conditions = MatchConditions.fromPlain(rule === undefined ? [] : [{ ...rule, players: ["player", "ai"] }], ["player", "ai"]).value;
    const engine = GameEngine.create({ rules: content.gameRules, catalog: content.catalog, effects: createCoreEffectRegistry(), commands: createCoreCommandRegistry(), players: seats.map((seat) => ({ ...seat, name: seat.id })), seed, conditions }).value;
    engine.start();
    const ai = new BasicAi();
    const moves = [];
    while (!engine.isOver) {
      const move = ai.decide(engine.getSnapshot(engine.getSnapshot(null).awaitingPlayerId));
      assert.equal(engine.execute(move).ok, true);
      moves.push(move);
    }
    const players = seats.map((seat) => ({ id: seat.id, deck: seat.deckList.entries.map(({ cardId, count }) => ({ cardId, count })) }));
    return { seed, you: "player", players, moves: JSON.parse(JSON.stringify(moves)), ...(wheel === undefined ? {} : { wheel }) };
  }

  const STARTING_LIFE = Object.freeze({ kind: "starting_life", amount: 10 });

  it("plays a game again by the rule of the slice it names", async () => {
    const w = await world(wheelOf([{ id: "calm" }, { id: "titans", rule: STARTING_LIFE }]));
    const game = practiceGame(w.content, { seed: "c".repeat(64), rule: STARTING_LIFE, wheel: "titans" });
    assert.deepEqual(await w.setup.app.practice.report(w.alice.id, game), { counted: true, practiceGames: 1 });
  });

  it("refuses a game that does not replay by the slice it names, a slice the wheel lacks, or a malformed one", async () => {
    const w = await world(wheelOf([{ id: "calm" }, { id: "titans", rule: STARTING_LIFE }]));
    const plain = practiceGame(w.content, { seed: "d".repeat(64) });
    await assert.rejects(w.setup.app.practice.report(w.alice.id, { ...plain, wheel: "titans" }), /does not replay|not over/, "played without the rule, replayed with it");
    await assert.rejects(w.setup.app.practice.report(w.alice.id, { ...plain, wheel: "frenzy" }), /names no slice/);
    await assert.rejects(w.setup.app.practice.report(w.alice.id, { ...plain, wheel: 7 }), /invalid wheel slice/);
    assert.deepEqual(await w.setup.app.practice.report(w.alice.id, { ...plain, wheel: "calm" }), { counted: true, practiceGames: 1 }, "a calm slice plays the plain game");
  });

  it("a game without a slice (an older browser) is played by the plain rules, as before", async () => {
    const w = await world(wheelOf([{ id: "titans", rule: STARTING_LIFE }]));
    const plain = practiceGame(w.content, { seed: "e".repeat(64) });
    assert.deepEqual(await w.setup.app.practice.report(w.alice.id, plain), { counted: true, practiceGames: 1 });
  });

  it("refuses a slice when the wheel does not spin for practice games", async () => {
    const w = await world(wheelOf([{ id: "titans", rule: STARTING_LIFE }], [GameMode.CASUAL]));
    const game = practiceGame(w.content, { seed: "f".repeat(64), rule: STARTING_LIFE, wheel: "titans" });
    await assert.rejects(w.setup.app.practice.report(w.alice.id, game), /names no slice/);
  });
});
