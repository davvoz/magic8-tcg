import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import { createCoreCommandRegistry } from "../../src/domain/commands/registerCoreCommands.js";
import { endTurn } from "../../src/domain/commands/commandFactories.js";
import { ChaosWheel } from "../../src/domain/conditions/ChaosWheel.js";
import { MatchConditions } from "../../src/domain/conditions/MatchConditions.js";
import { GameEngine } from "../../src/domain/game/GameEngine.js";
import { ChaChaRandom } from "../../src/domain/random/ChaChaRandom.js";
import { P1, P2, catalog, effects, emberDeck, ironDeck, rulesWith } from "./engine/fixtures.js";

const DATA = resolve(import.meta.dirname, "../../../../data");
const bundled = JSON.parse(readFileSync(join(DATA, "rules/chaos-wheel.json"), "utf8"));
const PLAYERS = Object.freeze([P1, P2]);

/** A small wheel: calm three times in six, haste twice, +1 life once. */
const small = () => ({
  schemaVersion: 1,
  modes: ["casual"],
  slices: [
    { id: "calm", name: "Calm", text: "A normal match.", weight: 3 },
    { id: "frenzy", name: "Frenzy", text: "Haste for all.", weight: 2, rule: { kind: "keyword", keyword: "haste" } },
    { id: "titans", name: "Titans", text: "More life.", weight: 1, rule: { kind: "starting_life", amount: 1 } },
  ],
});

/** @param {unknown} raw */
function wheelOf(raw) {
  const wheel = ChaosWheel.fromPlain(raw);
  assert.equal(wheel.ok, true, JSON.stringify(wheel));
  return wheel.value;
}

/** @param {readonly unknown[]} conditions */
function startedGame(conditions) {
  const matchConditions = MatchConditions.fromPlain(conditions, PLAYERS);
  assert.equal(matchConditions.ok, true, JSON.stringify(matchConditions));
  const created = GameEngine.create({ rules: rulesWith(), catalog, effects, commands: createCoreCommandRegistry(), players: [{ id: P1, name: "A", deckList: emberDeck }, { id: P2, name: "B", deckList: ironDeck }], seed: 7, conditions: matchConditions.value });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.value.start().ok, true);
  return created.value;
}

describe("the chaos wheel — the bundled wheel", () => {
  const wheel = wheelOf(bundled);

  it("is valid, spins in the online modes and practice, and lands calm two times in five", () => {
    assert.deepEqual([...wheel.modes].sort(), ["casual", "practice", "ranked"]);
    assert.equal(wheel.totalWeight, 100, "weights read as percentages");
    const calm = wheel.slices.filter((slice) => slice.rule === null).reduce((total, slice) => total + slice.weight, 0);
    assert.equal(calm, 40);
  });

  it("every slice's rule sets up and plays a game for both players", () => {
    for (const slice of wheel.slices) {
      const conditions = wheel.conditionsOf(slice, PLAYERS);
      const engine = startedGame(conditions);
      const snapshot = engine.getSnapshot(null);
      assert.equal(snapshot.conditions.length, slice.rule === null ? 0 : 1, slice.id);
      assert.ok(snapshot.conditions.every((condition) => condition.players.length === 2), `${slice.id} holds for everyone`);
      assert.equal(engine.execute(endTurn(snapshot.activePlayerId)).ok, true, `${slice.id}: a turn passes`);
    }
  });
});

describe("the chaos wheel — spinning", () => {
  it("covers the rolls with the slices in order, each as many as its weight", () => {
    const wheel = wheelOf(small());
    assert.deepEqual([0, 1, 2, 3, 4, 5].map((roll) => wheel.sliceAt(roll).id), ["calm", "calm", "calm", "frenzy", "frenzy", "titans"]);
    assert.throws(() => wheel.sliceAt(6), RangeError);
    assert.throws(() => wheel.sliceAt(-1), RangeError);
    assert.throws(() => wheel.sliceAt(1.5), RangeError);
  });

  it("lands where the random source says, so a seed always lands the same slice", () => {
    const wheel = wheelOf(small());
    assert.equal(wheel.spin({ nextInt: () => 5 }).id, "titans");
    const seed = "a".repeat(64);
    assert.equal(wheel.spin(ChaChaRandom.fromSeed(seed)).id, wheel.spin(ChaChaRandom.fromSeed(seed)).id);
    const landed = new Map();
    const random = ChaChaRandom.fromSeed(seed);
    for (let spin = 0; spin < 6000; spin += 1) {
      const { id } = wheel.spin(random);
      landed.set(id, (landed.get(id) ?? 0) + 1);
    }
    assert.ok(Math.abs(landed.get("calm") - 3000) < 200, `calm lands about half the time (${landed.get("calm")})`);
    assert.ok(Math.abs(landed.get("titans") - 1000) < 150, `titans about a sixth (${landed.get("titans")})`);
  });

  it("a slice's rule holds for every player of the game; a calm slice brings no rule", () => {
    const wheel = wheelOf(small());
    assert.deepEqual(wheel.conditionsOf(wheel.slice("frenzy"), PLAYERS), [{ kind: "keyword", keyword: "haste", players: [P1, P2] }]);
    assert.deepEqual(wheel.conditionsOf(wheel.slice("calm"), PLAYERS), []);
    const engine = startedGame(wheel.conditionsOf(wheel.slice("titans"), PLAYERS));
    assert.deepEqual(engine.getSnapshot(null).players.map((player) => player.life), [21, 21]);
  });

  it("spins only in its modes, and the still wheel nowhere", () => {
    const wheel = wheelOf(small());
    assert.equal(wheel.spinsIn("casual"), true);
    assert.equal(wheel.spinsIn("auto"), false);
    assert.equal(ChaosWheel.STILL.spinsIn("casual"), false);
    assert.equal(ChaosWheel.STILL.slices.length, 0);
  });
});

describe("the chaos wheel — a bad wheel is refused", () => {
  /** @param {unknown} raw */
  const refusal = (raw) => {
    const wheel = ChaosWheel.fromPlain(raw);
    assert.equal(wheel.ok, false);
    return wheel.error.details.problems.join(" | ");
  };
  /** The small wheel with one slice changed. @param {number} index @param {object} fields */
  const withSlice = (index, fields) => {
    const raw = small();
    return { ...raw, slices: raw.slices.map((slice, at) => (at === index ? { ...slice, ...fields } : slice)) };
  };
  /** The small wheel with one slice's rule changed. @param {number} index @param {object} fields */
  const withRule = (index, fields) => withSlice(index, { rule: { ...small().slices[index].rule, ...fields } });

  it("names the players a rule holds for", () => {
    assert.match(refusal(withRule(1, { players: ["p1"] })), /names none/);
  });

  it("a rule that is no condition", () => {
    assert.match(refusal(withSlice(1, { rule: { kind: "fly" } })), /slices\[1\]\.rule: kind/);
    assert.match(refusal(withRule(2, { amount: 99 })), /slices\[2\]\.rule: amount/);
  });

  it("repeated ids, weightless slices, unknown fields, no slices, another schema", () => {
    assert.match(refusal(withSlice(2, { id: "calm" })), /duplicate "calm"/);
    assert.match(refusal(withSlice(0, { weight: 0 })), /weight/);
    assert.match(refusal(withSlice(0, { colour: "red" })), /unknown field/);
    assert.match(refusal({ ...small(), slices: [] }), /at least 1/);
    assert.match(refusal({ ...small(), schemaVersion: 2 }), /schemaVersion/);
    assert.match(refusal({ ...small(), modes: ["Casual!"] }), /modes/);
  });
});
