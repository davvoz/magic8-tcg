/**
 * Headless AI-vs-AI simulation over the bundled preconstructed decks: every
 * ordered pairing (so each deck plays both seats), `games` seeds each.
 * Prints per-deck win rates, the first-seat win rate and match length, for
 * balance checks after content changes. With a comma-separated list of deck
 * ids only those decks play. The pairwise matrix shows each deck's win rate
 * against each other deck, both seats combined.
 *
 * With --styles every pairing (mirrors included) is played once per pair of
 * AI styles (docs/tcg/23-automatica.md): it prints each style's win rate
 * against the other styles, the style-against-style matrix, and each deck's
 * win rate with each style.
 *
 * With --ai the AI's own decks (data/decks/ai/, the daily challenges'
 * characters') play instead of the preconstructed ones.
 *
 * With --versus=first,second two AIs play each other on every pairing
 * (mirrors included), each seat in turn: it prints the first AI's win rate,
 * overall and with each deck, and how long the AIs took. An AI is written
 * basic[:style] or search:level[:style] (application/match/AiOpponents.js),
 * e.g. --versus=search:5,basic.
 *
 * With --ai-spec=ai both seats of the round robin are that AI instead of
 * BasicAi (e.g. --ai-spec=search:5, the AI the challenges and practice use).
 *
 * With --wheel every game of the round robin spins the Chaos Wheel
 * (data/rules/chaos-wheel.json, docs/tcg/30) and is played by the slice it
 * lands on. With --wheel=each the round robin is played once per slice,
 * every game by that slice, and a table shows each deck's win rate under
 * each slice, and how far the slice moves a deck from its calm one: the
 * slices that move a deck too far are the ones to soften.
 *
 *   node tools/simulate.js [gamesPerPairing=25] [deckId,deckId,...] [--ai] [--ai-spec=ai] [--wheel | --wheel=each] [--styles | --versus=ai,ai]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { loadContent } from "../src/application/content/ContentService.js";
import { deckMix } from "../src/application/decks/deckMix.js";
import { AI_STYLES, AiStyle } from "@magic8/engine/domain/ai/BasicAi.js";
import { buildAiDecks } from "@magic8/engine/domain/content/AiDecks.js";
import { ChaosWheel } from "@magic8/engine/domain/conditions/ChaosWheel.js";
import { AiOpponentFactory, describeAiSpec, parseAiSpec } from "../src/application/match/AiOpponents.js";
import { BasicAiController } from "../src/application/match/BasicAiController.js";
import { MatchSetupService } from "../src/application/match/MatchSetupService.js";
import { ContentResource } from "../src/application/ports/ContentSource.contract.js";
import { createCoreEffectRegistry } from "@magic8/engine/domain/effects/registerCoreEffects.js";
import { StaticContentSource } from "../src/infrastructure/config/StaticContentSource.js";
import { MemoryLogger } from "../src/infrastructure/logging/MemoryLogger.js";
import { immediateScheduler } from "../src/infrastructure/time/ImmediateScheduler.js";

const DATA = resolve(import.meta.dirname, "../../../data");
const readJson = (relativePath) => JSON.parse(readFileSync(join(DATA, relativePath), "utf8"));
const listJson = (directory, suffix) => readdirSync(join(DATA, directory)).filter((name) => name.endsWith(suffix)).sort().map((name) => readJson(`${directory}/${name}`));
const MAX_GAMES = 500;
const CELL = 8;
const percent = (wins, games) => `${((wins / games) * 100).toFixed(1)}%`;
/** "iron 26 · neutral 4": what a deck is made of. */
const mixText = (mix) => mix.map(({ faction, count }) => `${faction} ${count}`).join(" · ");

/** Loads and validates the bundled content exactly as the browser would. */
async function loadBundled(effects) {
  const content = await loadContent(
    new StaticContentSource({
      [ContentResource.CARD_SETS]: listJson("cards", ".cards.json"),
      [ContentResource.PRECON_DECKS]: listJson("decks", ".deck.json"),
      [ContentResource.GAME_RULES]: readJson("rules/game-rules.json"),
      [ContentResource.DECK_RULES]: readJson("rules/deck-rules.json"),
    }),
    effects,
  );
  if (!content.ok) {
    throw new Error(`content invalid: ${content.error.message}`);
  }
  return content.value;
}

/** The AI's own decks, validated as the game does. */
function aiDecksOf(content) {
  const decks = buildAiDecks(listJson("decks/ai", ".deck.json"), content);
  if (!decks.ok) {
    throw new Error(`AI decks invalid: ${decks.error.message}`);
  }
  return decks.value;
}

/** The bundled Chaos Wheel, spinning for the simulated games whatever modes it names. */
function bundledWheel() {
  const wheel = ChaosWheel.fromPlain({ ...readJson("rules/chaos-wheel.json"), modes: ["practice"] });
  if (!wheel.ok) {
    throw new Error(`chaos wheel invalid: ${wheel.error.message}`);
  }
  return wheel.value;
}

/**
 * A wheel that always lands on one slice of `wheel`.
 * @param {ChaosWheel} wheel
 * @param {import("@magic8/engine/domain/conditions/ChaosWheel.js").WheelSlice} slice
 */
function onlySlice(wheel, slice) {
  const { rule, ...rest } = slice;
  return /** @type {ChaosWheel} */ (ChaosWheel.fromPlain({ schemaVersion: 1, modes: wheel.modes, slices: [rule === null ? rest : slice] }).value);
}

/** BasicAi controllers playing these styles, seat "a" first. */
const basicControllers = (styles = [AiStyle.BALANCED, AiStyle.BALANCED]) => styles.map((style) => new BasicAiController(style));

/**
 * One AI-vs-AI game; seat "a" plays `first` with the first controller.
 * `wheelSeed`: the game spins the setup's wheel from it (none: no spin).
 * @returns {Promise<{ winner: "a" | "b" | null, turns: number }>}
 */
async function playGame(setup, [first, second], seed, { controllers = basicControllers(), wheelSeed = undefined } = {}) {
  const created = setup.createMatch({
    seats: [
      { id: "a", name: first.name, deckList: first, controller: controllers[0] },
      { id: "b", name: second.name, deckList: second, controller: controllers[1] },
    ],
    seed,
    wheelSeed,
  });
  if (!created.ok) {
    throw new Error(created.error.message);
  }
  const session = created.value;
  session.start();
  await session.whenIdle();
  const snapshot = session.snapshotFor(null);
  if (!snapshot.isOver) {
    throw new Error(`game did not finish (seed ${seed}, ${first.id} vs ${second.id})`);
  }
  return { winner: /** @type {"a" | "b" | null} */ (snapshot.winnerId), turns: snapshot.turnNumber };
}

/** Every ordered pairing of distinct decks. */
function pairings(decks) {
  return decks.flatMap((first) => decks.filter((second) => second.id !== first.id).map((second) => [first, second]));
}

/**
 * @param {readonly any[]} decks
 * @param {string | undefined} filter comma-separated deck ids
 */
function selectDecks(decks, filter) {
  if (filter === undefined) {
    return decks;
  }
  const ids = filter.split(",").map((id) => id.trim());
  const unknown = ids.filter((id) => !decks.some((deck) => deck.id === id));
  if (unknown.length > 0 || ids.length < 2) {
    throw new Error(`expected at least two known deck ids; unknown: ${unknown.join(", ") || "none"}`);
  }
  return decks.filter((deck) => ids.includes(deck.id));
}

/** Head-to-head wins, keyed "winner>loser". */
function recordMatchup(matchups, winner, loser) {
  const key = `${winner.id}>${loser.id}`;
  matchups.set(key, (matchups.get(key) ?? 0) + 1);
}

function printMatrix(decks, matchups) {
  const header = decks.map((deck) => deck.id.replace("precon_", "").slice(0, CELL - 1).padStart(CELL)).join("");
  console.log(`\n${"vs".padEnd(16)}${header}`);
  for (const row of decks) {
    const cells = decks.map((column) => {
      if (column.id === row.id) {
        return "-".padStart(CELL);
      }
      const won = matchups.get(`${row.id}>${column.id}`) ?? 0;
      const lost = matchups.get(`${column.id}>${row.id}`) ?? 0;
      return percent(won, Math.max(1, won + lost)).padStart(CELL);
    });
    console.log(`${row.name.padEnd(16)}${cells.join("")}`);
  }
}

/** Totals, per-deck records and head-to-head results of a run. */
class Standings {
  totals = { games: 0, firstSeatWins: 0, turns: 0, draws: 0 };
  /** @type {Map<string, number>} */
  matchups = new Map();

  /** @param {readonly { id: string }[]} decks */
  constructor(decks) {
    /** @type {Map<string, { wins: number, games: number }>} */
    this.record = new Map(decks.map((deck) => [deck.id, { wins: 0, games: 0 }]));
  }

  /**
   * @param {any} first
   * @param {any} second
   * @param {{ winner: "a" | "b" | null, turns: number }} result
   */
  add(first, second, result) {
    this.totals.games += 1;
    this.totals.turns += result.turns;
    this.record.get(first.id).games += 1;
    this.record.get(second.id).games += 1;
    if (result.winner === null) {
      this.totals.draws += 1;
      return;
    }
    const [winner, loser] = result.winner === "a" ? [first, second] : [second, first];
    this.record.get(winner.id).wins += 1;
    recordMatchup(this.matchups, winner, loser);
    this.totals.firstSeatWins += result.winner === "a" ? 1 : 0;
  }
}

/** Wins and games under a key. */
class Tally {
  /** @type {Map<string, { wins: number, games: number }>} */
  #rows = new Map();

  /** @param {string} key @param {boolean} won */
  add(key, won) {
    const row = this.#rows.get(key) ?? { wins: 0, games: 0 };
    row.wins += won ? 1 : 0;
    row.games += 1;
    this.#rows.set(key, row);
  }

  /** @param {string} key */
  rate(key) {
    const row = this.#rows.get(key) ?? { wins: 0, games: 0 };
    return { ...row, text: percent(row.wins, Math.max(1, row.games)) };
  }
}

/** @param {string} text */
const cell = (text) => text.padStart(CELL + 4);

/** @param {string} label @param {readonly string[]} columns */
const tableHeader = (label, columns) => `\n${label.padEnd(20)}${columns.map(cell).join("")}`;

/**
 * Every pairing of decks (mirrors included) under every pair of styles.
 * @returns {{ decks: [any, any], styles: [string, string] }[]}
 */
function styledPairings(decks) {
  const stylePairs = AI_STYLES.flatMap((first) => AI_STYLES.map((second) => [first, second]));
  return decks.flatMap((first) => decks.flatMap((second) => stylePairs.map((styles) => ({ decks: [first, second], styles }))));
}

/** Win rates by style, style against style, and deck with style. A draw is a game nobody won. */
class StyleStandings {
  byStyle = new Tally();
  styleVsStyle = new Tally();
  byDeckStyle = new Tally();

  /**
   * @param {{ decks: [any, any], styles: [string, string] }} pairing
   * @param {"a" | "b" | null} winner
   */
  add({ decks: [first, second], styles: [firstStyle, secondStyle] }, winner) {
    const seats = [
      { seat: "a", deck: first, style: firstStyle, against: secondStyle },
      { seat: "b", deck: second, style: secondStyle, against: firstStyle },
    ];
    for (const { seat, deck, style, against } of seats) {
      const won = winner === seat;
      if (style !== against) {
        this.byStyle.add(style, won);
        this.styleVsStyle.add(`${style}>${against}`, won);
      }
      if (first.id !== second.id) {
        this.byDeckStyle.add(`${deck.id}:${style}`, won);
      }
    }
  }

  /** @param {readonly any[]} decks */
  print(decks) {
    const versus = (row, column) => (row === column ? "-" : this.styleVsStyle.rate(`${row}>${column}`).text);
    console.log(tableHeader("style vs others", ["win rate"]));
    for (const style of AI_STYLES) {
      console.log(style.padEnd(20) + cell(this.byStyle.rate(style).text));
    }
    console.log(tableHeader("vs", AI_STYLES));
    for (const row of AI_STYLES) {
      console.log(row.padEnd(20) + AI_STYLES.map((column) => cell(versus(row, column))).join(""));
    }
    console.log(tableHeader("deck vs other decks", AI_STYLES));
    for (const deck of decks) {
      console.log(deck.name.padEnd(20) + AI_STYLES.map((style) => cell(this.byDeckStyle.rate(`${deck.id}:${style}`).text)).join(""));
    }
  }
}

async function simulateStyles(setup, decks, games) {
  const standings = new StyleStandings();
  const started = performance.now();
  let played = 0;
  for (const pairing of styledPairings(decks)) {
    for (let seed = 1; seed <= games; seed += 1) {
      played += 1;
      const { winner } = await playGame(setup, pairing.decks, seed * 7919 + played, { controllers: basicControllers(pairing.styles) });
      standings.add(pairing, winner);
    }
  }
  console.log(`${played} games, ${((performance.now() - started) / played).toFixed(1)} ms/game`);
  standings.print(decks);
}

/** The first AI's record against the second: overall, and with each deck. A draw is a game nobody won. */
class VersusStandings {
  wins = 0;
  draws = 0;
  games = 0;
  byDeck = new Tally();

  /**
   * @param {{ id: string }} deck the deck the first AI played
   * @param {boolean} won
   * @param {boolean} drawn
   */
  add(deck, won, drawn) {
    this.games += 1;
    this.wins += won ? 1 : 0;
    this.draws += drawn ? 1 : 0;
    this.byDeck.add(deck.id, won);
  }

  /**
   * @param {readonly any[]} decks
   * @param {readonly [string, string]} names
   * @param {number} elapsedMs
   */
  print(decks, [first, second], elapsedMs) {
    console.log(`${this.games} games, ${(elapsedMs / this.games).toFixed(1)} ms/game, ${this.draws} draws`);
    console.log(`${first} beats ${second} ${percent(this.wins, this.games)}`);
    console.log(tableHeader(`${first} with`, ["win rate"]));
    for (const deck of decks) {
      console.log(deck.name.padEnd(20) + cell(this.byDeck.rate(deck.id).text));
    }
  }
}

/**
 * Two AIs on every pairing of decks, mirrors included; the first AI takes seat "a" in even games and "b" in odd ones.
 * @param {{ setup: MatchSetupService, opponents: AiOpponentFactory, decks: readonly any[], games: number }} run `games` per pairing
 * @param {readonly import("../src/application/match/AiOpponents.js").AiSpec[]} specs the two AIs
 */
async function simulateVersus({ setup, opponents, decks, games }, [first, second]) {
  const standings = new VersusStandings();
  const started = performance.now();
  for (const pairing of decks.flatMap((one) => decks.map((other) => [one, other]))) {
    for (let seed = 1; seed <= games; seed += 1) {
      const firstSeat = standings.games % 2 === 0 ? "a" : "b";
      const controllers = [opponents.controllerFor(first, `${seed}`), opponents.controllerFor(second, `${seed}`)];
      const { winner } = await playGame(setup, pairing, seed * 7919 + standings.games, { controllers: firstSeat === "a" ? controllers : controllers.reverse() });
      standings.add(pairing[firstSeat === "a" ? 0 : 1], winner === firstSeat, winner === null);
    }
  }
  standings.print(decks, [describeAiSpec(first), describeAiSpec(second)], performance.now() - started);
}

/**
 * The round robin: every ordered pairing of distinct decks, `games` games each.
 * @param {{ setup: MatchSetupService, decks: readonly any[], games: number, controllersFor: (seed: number) => any[], spins: boolean }} run
 *   `controllersFor`: the two seats' controllers for a game; `spins`: whether each game spins the setup's wheel
 */
async function roundRobin({ setup, decks, games, controllersFor, spins }) {
  const standings = new Standings(decks);
  for (const [first, second] of pairings(decks)) {
    for (let seed = 1; seed <= games; seed += 1) {
      const gameSeed = seed * 1000 + standings.totals.games;
      const result = await playGame(setup, [first, second], gameSeed, { controllers: controllersFor(gameSeed), wheelSeed: spins ? gameSeed * 31 + 7 : undefined });
      standings.add(first, second, result);
    }
  }
  return standings;
}

/**
 * The round robin once per slice of the wheel, every game by that slice: each deck's win rate under each, and the
 * most any deck moves from its calm one (the swing).
 * @param {{ content: any, effects: any, logger: MemoryLogger, decks: readonly any[], games: number, controllersFor: (seed: number) => any[] }} run
 */
async function simulateEachSlice({ content, effects, logger, decks, games, controllersFor }) {
  const wheel = bundledWheel();
  const runs = new Map();
  for (const slice of wheel.slices) {
    const setup = new MatchSetupService({ content, effects, scheduler: immediateScheduler, logger, wheel: onlySlice(wheel, slice) });
    runs.set(slice.id, await roundRobin({ setup, decks, games, controllersFor, spins: true }));
  }
  const calm = runs.get(wheel.slices.find((slice) => slice.rule === null)?.id ?? "");
  const rateOf = (deck, standings) => {
    const { wins, games: played } = standings.record.get(deck.id);
    return wins / Math.max(1, played);
  };
  console.log(tableHeader("slice", ["1st seat", "turns", "swing", ...decks.map((deck) => deck.id.replace("ai_", "").slice(0, CELL))]));
  for (const slice of wheel.slices) {
    const standings = runs.get(slice.id);
    const { games: played, firstSeatWins, turns } = standings.totals;
    const swing = calm === undefined ? 0 : Math.max(...decks.map((deck) => Math.abs(rateOf(deck, standings) - rateOf(deck, calm))));
    console.log(slice.id.padEnd(20) + [percent(firstSeatWins, played), (turns / played).toFixed(1), percent(swing, 1), ...decks.map((deck) => percent(rateOf(deck, standings), 1))].map(cell).join(""));
  }
}

async function main() {
  const flags = process.argv.slice(2).filter((arg) => arg.startsWith("--"));
  const [gamesArg, decksArg] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const games = Math.min(MAX_GAMES, Math.max(1, Number.parseInt(gamesArg ?? "25", 10) || 25));
  const effects = createCoreEffectRegistry();
  const content = await loadBundled(effects);
  const logger = new MemoryLogger();
  const spins = flags.includes("--wheel");
  const setup = new MatchSetupService({ content, effects, scheduler: immediateScheduler, logger, ...(spins ? { wheel: bundledWheel() } : {}) });
  const opponents = new AiOpponentFactory({ content, effects });
  const aiSpec = flags.find((flag) => flag.startsWith("--ai-spec="));
  const spec = aiSpec === undefined ? null : parseAiSpec(aiSpec.slice("--ai-spec=".length));
  /** @param {number} seed */
  const controllersFor = (seed) => (spec === null ? basicControllers() : [opponents.controllerFor(spec, `a${seed}`), opponents.controllerFor(spec, `b${seed}`)]);
  const decks = selectDecks(flags.includes("--ai") ? aiDecksOf(content) : content.preconDecks, decksArg);
  if (flags.includes("--styles")) {
    await simulateStyles(setup, decks, games);
    return;
  }
  const versus = flags.find((flag) => flag.startsWith("--versus="));
  if (versus !== undefined) {
    const specs = versus.slice("--versus=".length).split(",").map(parseAiSpec);
    if (specs.length !== 2) {
      throw new Error("--versus takes two AIs, e.g. --versus=search:5,basic");
    }
    await simulateVersus({ setup, opponents, decks, games }, specs);
    return;
  }
  if (flags.includes("--wheel=each")) {
    await simulateEachSlice({ content, effects, logger, decks, games, controllersFor });
    return;
  }
  const started = performance.now();
  const { totals, record, matchups } = await roundRobin({ setup, decks, games, controllersFor, spins });

  const elapsed = performance.now() - started;
  console.log(`${totals.games} games, ${(elapsed / totals.games).toFixed(1)} ms/game, average ${(totals.turns / totals.games).toFixed(1)} turns, ${totals.draws} draws`);
  console.log(`first seat wins ${percent(totals.firstSeatWins, totals.games)}`);
  for (const deck of decks) {
    const { wins, games: played } = record.get(deck.id);
    console.log(`${deck.name.padEnd(16)} ${percent(wins, played).padStart(6)} of ${played}  ${mixText(deckMix(content, deck.entries))}`);
  }
  printMatrix(decks, matchups);
  const diagnostics = logger.entries.filter((entry) => entry.level !== "info");
  if (diagnostics.length > 0) {
    console.log(`diagnostics: ${diagnostics.length} (first: ${diagnostics[0].message})`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
