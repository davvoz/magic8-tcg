/**
 * The season 3 cards whose abilities combine the engine's primitives in a
 * new way: a creature that reanimates as it enters (Gravecaller Hag), Iron's
 * first targeted damage (Arc Cannon) and a creature with two entry
 * abilities (The Fateweaver). Keyword-only cards need no test of their own.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { playCard } from "../../../src/domain/commands/commandFactories.js";
import { ZoneType } from "../../../src/domain/game/ZoneType.js";
import { P1, P2, player } from "./fixtures.js";
import { createScenario } from "./scenario.js";

const HAND = ZoneType.HAND;
const BF = ZoneType.BATTLEFIELD;

/** @param {ReturnType<typeof player>} seat */
const board = (seat) => seat.battlefield.map((card) => `${card.definitionId} ${card.attack}/${card.health}`);

describe("season 3 cards", () => {
  it("Gravecaller Hag brings back the top creature of the graveyard, without its entry ability", () => {
    const { engine, id } = createScenario({
      p1: { hand: ["gravecaller_hag"], graveyard: ["grave_rat", "magma_hurler", "ember_bolt"], resources: 4 },
      p2: { battlefield: ["scrap_golem"] },
    });
    const result = engine.execute(playCard(P1, id(P1, HAND)));
    assert.equal(result.ok, true, JSON.stringify(result));
    const me = player(engine, P1);
    assert.deepEqual(board(me), ["gravecaller_hag 2/3", "magma_hurler 3/3"]);
    assert.deepEqual(me.graveyard.map((card) => card.definitionId), ["grave_rat", "ember_bolt"]);
    assert.deepEqual(board(player(engine, P2)), ["scrap_golem 1/2"], "Magma Hurler rises without dealing its damage");
  });

  it("Gravecaller Hag with no creature in the graveyard is just a body", () => {
    const { engine, id } = createScenario({ p1: { hand: ["gravecaller_hag"], graveyard: ["ember_bolt"], resources: 4 } });
    assert.equal(engine.execute(playCard(P1, id(P1, HAND))).ok, true);
    assert.deepEqual(board(player(engine, P1)), ["gravecaller_hag 2/3"]);
  });

  it("Arc Cannon deals 3 damage to an enemy creature, and to nothing else", () => {
    const { engine, id } = createScenario({
      p1: { hand: ["arc_cannon"], battlefield: ["scrap_golem"], resources: 3 },
      p2: { battlefield: ["thornback_bear"] },
    });
    assert.equal(engine.execute(playCard(P1, id(P1, HAND), [id(P1, BF, 0)])).ok, false, "not a friendly creature");
    assert.equal(engine.execute(playCard(P1, id(P1, HAND), [P2])).ok, false, "not a player");
    assert.equal(engine.execute(playCard(P1, id(P1, HAND), [id(P2, BF, 0)])).ok, true);
    assert.deepEqual(board(player(engine, P2)), ["thornback_bear 3/1"]);
  });

  it("The Fateweaver draws two cards and restores 4 health to its controller", () => {
    const { engine, id } = createScenario({ p1: { hand: ["the_fateweaver"], library: ["ember_imp", "ember_imp", "ember_imp"], life: 10, resources: 6 } });
    const result = engine.execute(playCard(P1, id(P1, HAND)));
    assert.equal(result.ok, true, JSON.stringify(result));
    const me = player(engine, P1);
    assert.equal(me.hand.length, 2);
    assert.equal(me.life, 14);
  });
});
