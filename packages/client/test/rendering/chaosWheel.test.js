/**
 * The Chaos Wheel on the client (docs/tcg/30): the practice match that spins
 * it (MatchSetupService with a wheel seed: the slice's rule in the engine and
 * in the transcript the server plays again), the online game that names its
 * slice (RemoteMatchSession), the WheelSpin animation and the ChaosWheelNode
 * that paints it, and the match screen that plays it after the coin toss and
 * names it among the game's rules.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import { ChaosWheel } from "@magic8/engine/domain/conditions/ChaosWheel.js";
import { GameEventType } from "@magic8/engine/domain/game/GameEventType.js";
import { BasicAiController } from "../../src/application/match/BasicAiController.js";
import { humanController } from "../../src/application/match/HumanController.js";
import { MatchSetupError, MatchSetupService } from "../../src/application/match/MatchSetupService.js";
import { RemoteMatchSession } from "../../src/application/online/RemoteMatchSession.js";
import { MemoryLogger } from "../../src/infrastructure/logging/MemoryLogger.js";
import { immediateScheduler } from "../../src/infrastructure/time/ImmediateScheduler.js";
import { ChaosWheelNode } from "../../src/rendering/board/ChaosWheelNode.js";
import { CoinTossNode } from "../../src/rendering/board/CoinTossNode.js";
import { WheelSpin, wheelSectors } from "../../src/rendering/board/WheelSpin.js";
import { Viewport } from "../../src/rendering/canvas/Viewport.js";
import { MatchScene } from "../../src/rendering/scenes/MatchScene.js";
import { effects, loadBundledContent } from "../application/fixtures.js";
import { FakeContext2D, loadTheme } from "./fakes.js";

const theme = loadTheme();
const content = await loadBundledContent();
const [ember, iron] = content.preconDecks;
const { animation } = theme;
const DATA = resolve(import.meta.dirname, "../../../../data");
const bundled = ChaosWheel.fromPlain(JSON.parse(readFileSync(join(DATA, "rules/chaos-wheel.json"), "utf8"))).value;
/** Long enough for a toss and a spin to play out whole. */
const WHOLE_OPENING_MS = 40 * animation.longMs;

/** A wheel of one slice with a rule, and a calm one. */
const small = ChaosWheel.fromPlain({
  schemaVersion: 1,
  modes: ["practice"],
  slices: [
    { id: "calm", name: "Calm", text: "The wheel rests. A normal match.", weight: 1 },
    { id: "titans", name: "Titans' Duel", text: "Everyone starts with 10 more life.", weight: 3, rule: { kind: "starting_life", amount: 10 } },
  ],
}).value;

function services(overrides = {}) {
  const viewport = new Viewport(theme.layout);
  viewport.resize({ cssWidth: 1600, cssHeight: 900 });
  return { theme, viewport, logger: new MemoryLogger(), requestRender: () => undefined, navigate: () => undefined, hasScene: () => true, ...overrides };
}

const rendered = (scene) => {
  const context = new FakeContext2D();
  scene.render(context);
  return context.texts;
};
const paintedTexts = (node) => {
  const context = new FakeContext2D();
  node.draw(context, theme);
  return context.texts;
};
const nodesOf = (root) => [root, ...root.children.flatMap((child) => nodesOf(child))];
const runUntil = (thing, reached, label, { step = 40, limitMs = WHOLE_OPENING_MS } = {}) => {
  for (let elapsed = 0; elapsed <= limitMs; elapsed += step) {
    if (reached()) {
      return elapsed;
    }
    thing.update(step);
  }
  return assert.fail(`never reached: ${label}`);
};

/** @param {{ wheel?: ChaosWheel, wheelSeed?: string | number, coinSeed?: string | number }} [options] */
function practiceMatch({ wheel = small, wheelSeed, coinSeed = 1 } = {}) {
  const service = new MatchSetupService({ content, effects, scheduler: immediateScheduler, logger: new MemoryLogger(), wheel });
  return service.createMatch({
    seats: [
      { id: "player", name: "You", deckList: ember, controller: humanController },
      { id: "ai", name: "Opponent", deckList: iron, controller: new BasicAiController() },
    ],
    seed: "ab".repeat(32),
    coinSeed,
    wheelSeed,
  });
}

/** The first integer wheel seed that lands `sliceId`. */
function wheelSeedLanding(sliceId, wheel = small) {
  for (let wheelSeed = 1; wheelSeed < 200; wheelSeed += 1) {
    const created = practiceMatch({ wheel, wheelSeed });
    if (created.ok && created.value.wheelSlice === sliceId) {
      return wheelSeed;
    }
  }
  return assert.fail(`no wheel seed below 200 lands ${sliceId}`);
}

describe("Chaos Wheel — the practice match", () => {
  it("spins from the wheel seed: the slice's rule holds for both seats, and the transcript names the slice", () => {
    const created = practiceMatch({ wheelSeed: wheelSeedLanding("titans") });
    assert.ok(created.ok);
    const session = created.value;
    assert.deepEqual([session.wheelSlice, session.openingSpin], ["titans", "titans"]);
    assert.deepEqual(session.snapshotFor(null).players.map((player) => player.life), [30, 30]);
    assert.equal(session.transcript?.wheel, "titans", "the server plays it again by the same rule");
  });

  it("a calm slice is shown spinning, and the game is the plain one", () => {
    const created = practiceMatch({ wheelSeed: wheelSeedLanding("calm") });
    assert.ok(created.ok);
    assert.equal(created.value.openingSpin, "calm");
    assert.deepEqual(created.value.snapshotFor(null).conditions, []);
    assert.deepEqual(created.value.snapshotFor(null).players.map((player) => player.life), [20, 20]);
  });

  it("the same wheel seed lands the same slice; no seed, or a wheel that does not spin for practice, spins nothing", () => {
    const seed = wheelSeedLanding("titans");
    assert.equal(practiceMatch({ wheelSeed: seed }).value.wheelSlice, practiceMatch({ wheelSeed: seed }).value.wheelSlice);
    const unspun = practiceMatch();
    assert.deepEqual([unspun.value.wheelSlice, unspun.value.openingSpin, unspun.value.transcript?.wheel], [null, null, undefined]);
    const still = practiceMatch({ wheel: ChaosWheel.STILL, wheelSeed: 5 });
    assert.equal(still.value.wheelSlice, null);
  });

  it("refuses a seed that is not one", () => {
    const created = practiceMatch({ wheelSeed: "nope" });
    assert.equal(created.ok, false);
    assert.equal(created.error.code, MatchSetupError.INVALID_SEED);
    assert.match(created.error.message, /wheel seed/);
  });

  it("the opening spin is offered until the match begins", async () => {
    const session = practiceMatch({ wheelSeed: wheelSeedLanding("titans") }).value;
    session.begin();
    await session.whenIdle();
    assert.equal(session.openingSpin, null);
    assert.equal(session.wheelSlice, "titans", "the slice is still the game's");
  });
});

describe("Chaos Wheel — the online game", () => {
  const remote = () => new RemoteMatchSession({ gameId: "01j8x3r6h2qkq4w0v7m5a9c1dz", seat: "s0", request: async () => ({ ok: false, error: { code: "OFFLINE", message: "offline" } }), newCommandId: () => "c1" });
  const snapshot = (version) => ({ version, players: [{ id: "s0" }, { id: "s1" }], isOver: false });

  it("takes the slice from the server's views, and offers it with the opening toss only", () => {
    const session = remote();
    session.apply({ version: 1, snapshot: snapshot(1), wheel: "frenzy", events: [{ type: GameEventType.GAME_STARTED, firstPlayerId: "s1" }] });
    assert.deepEqual([session.wheelSlice, session.openingSpin], ["frenzy", "frenzy"]);
    session.apply({ version: 2, snapshot: snapshot(2), events: [] });
    assert.deepEqual([session.wheelSlice, session.openingSpin], ["frenzy", null], "a move later the opening is over; the slice stays");
  });

  it("a game the wheel did not spin for, or one joined after its opening, shows no spin", () => {
    const unspun = remote();
    unspun.apply({ version: 1, snapshot: snapshot(1), wheel: null, events: [{ type: GameEventType.GAME_STARTED, firstPlayerId: "s1" }] });
    assert.deepEqual([unspun.wheelSlice, unspun.openingSpin], [null, null]);
    const joined = remote();
    joined.apply({ version: 7, snapshot: snapshot(7), wheel: "frenzy", events: [] });
    assert.deepEqual([joined.wheelSlice, joined.openingSpin], ["frenzy", null]);
  });
});

describe("WheelSpin", () => {
  it("cuts Calm into pieces spread between the slices with a rule, keeping every slice's odds", () => {
    const sectors = wheelSectors(bundled);
    const calm = sectors.filter((sector) => sector.slice.rule === null);
    assert.ok(calm.length > 1, "Calm is cut into pieces");
    assert.equal(sectors[0].slice.id, "calm", "a piece of Calm under the pointer at rest");
    sectors.forEach((sector, index) => {
      const next = sectors[(index + 1) % sectors.length];
      assert.ok(sector.slice.rule !== null || next.slice.rule !== null, "no two pieces of Calm side by side");
      assert.ok(index === 0 || sector.start === sectors[index - 1].end, "the sectors follow one another");
    });
    assert.ok(Math.abs(sectors.at(-1).end - 1) < 1e-9, "a whole turn");
    for (const slice of bundled.slices) {
      const share = sectors.filter((sector) => sector.slice === slice).reduce((sum, sector) => sum + sector.end - sector.start, 0);
      assert.ok(Math.abs(share - slice.weight / bundled.totalWeight) < 1e-9, `${slice.id} keeps its odds`);
    }
    assert.deepEqual(wheelSectors(small).map((sector) => sector.slice.id), ["calm", "titans"], "a piece is never narrower than it must be");
  });

  it("every slice of the bundled wheel: spins whole turns and stops with the pointer on it", () => {
    for (const slice of bundled.slices) {
      const spin = new WheelSpin({ wheel: bundled, sliceId: slice.id, animation });
      const seen = new Set();
      runUntil({ update: (dt) => (spin.update(dt), seen.add(spin.sliceUnderPointer.id)) }, () => spin.hasStopped, `${slice.id}: the wheel stops`, { step: 10 });
      assert.equal(spin.sliceUnderPointer.id, slice.id);
      assert.ok(spin.rotation > 4, "several whole turns");
      assert.ok(seen.size > 5, "slices go by under the pointer");
    }
  });

  it("brings the wheel in, spins, lights the slice, tells it, holds it, then fades and is done", () => {
    const spin = new WheelSpin({ wheel: small, sliceId: "titans", animation });
    assert.deepEqual(spin.frame, { veil: 0, shown: 0, turn: 0, shine: 0, verdict: 0 });
    spin.update(animation.longMs);
    assert.equal(spin.frame.shown, 1);
    assert.equal(spin.frame.turn, 0, "shown at rest before it is spun");
    runUntil(spin, () => spin.frame.verdict === 1, "the verdict is in");
    assert.equal(spin.frame.shine, 1, "the slice lit up first");
    assert.equal(spin.isDone, false, "held to be read");
    runUntil(spin, () => spin.isDone, "the spin is over");
    assert.deepEqual([spin.frame.veil, spin.frame.shown, spin.frame.verdict], [0, 0, 0], "faded back to the board");
  });

  it("refuses a slice the wheel lacks", () => {
    assert.throws(() => new WheelSpin({ wheel: small, sliceId: "frenzy", animation }), RangeError);
  });
});

describe("ChaosWheelNode", () => {
  it("titles the wheel, names the slices wide enough, and announces the slice and its rule once stopped", () => {
    const spin = new WheelSpin({ wheel: bundled, sliceId: "stampede", animation });
    const node = new ChaosWheelNode({ spin, width: 1600, height: 900 });
    spin.update(animation.longMs);
    const before = paintedTexts(node);
    assert.ok(before.includes("Chaos Wheel"));
    assert.ok(before.includes("Calm") && before.includes("Bloodlust"), before.join(", "));
    assert.ok(!before.includes("All creatures enter the battlefield with Trample."), "no verdict while it turns");
    runUntil(spin, () => spin.rotation > 1 && spin.sliceUnderPointer.rule !== null, "the wheel turns, a slice with a rule under the pointer", { step: 10 });
    assert.ok(paintedTexts(node).filter((text) => text === spin.sliceUnderPointer.name).length >= 2, "the plate names the slice under the pointer as it goes by");
    runUntil(spin, () => spin.frame.verdict === 1, "the verdict is in");
    const after = paintedTexts(node);
    assert.ok(after.includes("All creatures enter the battlefield with Trample."));
    assert.equal(node.verdictText, "Stampede");
  });

  it("swallows presses, and fits a phone", () => {
    const spin = new WheelSpin({ wheel: small, sliceId: "calm", animation });
    const node = new ChaosWheelNode({ spin, width: 800, height: 400, stage: { x: 0, y: 0, width: 800, height: 400 } });
    assert.equal(node.hitTest({ x: 400, y: 200 }), node);
    assert.doesNotThrow(() => node.activate());
    spin.update(animation.longMs);
    assert.doesNotThrow(() => paintedTexts(node));
  });
});

describe("MatchScene — the Chaos Wheel", () => {
  it("spins after the coin toss and holds the match back until it has stopped and faded", async () => {
    const session = practiceMatch({ wheelSeed: wheelSeedLanding("titans") }).value;
    const scene = new MatchScene(services(), { wheel: small });
    scene.enter({ session });
    assert.ok(nodesOf(scene.root).some((node) => node instanceof CoinTossNode), "the coin comes first");
    assert.ok(!nodesOf(scene.root).some((node) => node instanceof ChaosWheelNode));
    runUntil(scene, () => nodesOf(scene.root).some((node) => node instanceof ChaosWheelNode), "the wheel comes in");
    assert.ok(!nodesOf(scene.root).some((node) => node instanceof CoinTossNode), "once the coin is gone");
    assert.ok(rendered(scene).join(" ").includes("Spinning the Chaos"), "the side panel says what is happening");
    assert.equal(scene.isTossing, true, "nothing can be played while it turns");
    await session.whenIdle();
    assert.equal(session.version, 0, "the match has not begun");
    runUntil(scene, () => !scene.isTossing, "the wheel is gone");
    await session.whenIdle();
    assert.ok(session.version > 0, "the match began once the wheel had stopped");
    assert.ok(!rendered(scene).includes("Chaos Wheel"));
  });

  it("names the slice first among the game's rules", () => {
    const session = practiceMatch({ wheelSeed: wheelSeedLanding("titans") }).value;
    const scene = new MatchScene(services(), { wheel: small });
    scene.enter({ session });
    runUntil(scene, () => !scene.isTossing, "the opening ends");
    nodesOf(scene.root).find((node) => node.id === "rules").activate();
    const texts = nodesOf(scene.modal).map((node) => node.text).filter((text) => typeof text === "string");
    assert.ok(texts.includes("• Chaos Wheel: Titans' Duel."), texts.join(" | "));
    assert.ok(texts.some((text) => /starts with 10 more life/.test(text)), texts.join(" | "));
  });

  it("a board that does not know the wheel plays the toss alone", () => {
    const session = practiceMatch({ wheelSeed: wheelSeedLanding("titans") }).value;
    const scene = new MatchScene(services());
    scene.enter({ session });
    let wheelShown = false;
    runUntil({ update: (dt) => (scene.update(dt), (wheelShown ||= nodesOf(scene.root).some((node) => node instanceof ChaosWheelNode))) }, () => !scene.isTossing, "the toss ends");
    assert.equal(wheelShown, false, "no wheel is drawn");
    assert.equal(session.wheelSlice, "titans", "though the game is still played by its slice");
  });
});
