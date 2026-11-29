/**
 * The Chaos Wheel online, end to end (docs/tcg/30): two real clients on a
 * real server. Once both have signed the game, each client's session names
 * the same slice and offers it as the opening spin, after the coin toss; the
 * slice's rule is in the game both clients see, for both seats; and once a
 * move is made the opening is over, while the slice stays the game's.
 */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { ChaosWheel } from "@magic8/engine/domain/conditions/ChaosWheel.js";
import { bundledContent } from "../helpers.js";
import { onlineWorld, until } from "./onlineHarness.js";

const SECOND = 1000;
/** A wheel that always lands on one rule: everyone starts with 10 more life. */
const TITANS = Object.freeze({
  schemaVersion: 1,
  modes: ["casual", "ranked"],
  slices: [{ id: "titans_duel", name: "Titans' Duel", text: "Everyone starts with 10 more life.", weight: 1, rule: { kind: "starting_life", amount: 10 } }],
});

describe("the Chaos Wheel online (two real clients, real server)", () => {
  /** @type {Awaited<ReturnType<typeof onlineWorld>>[]} */
  const worlds = [];
  after(async () => {
    for (const world of worlds) {
      await world.close();
    }
  });

  /** Alice and Bob, matched in a casual game on a server spinning `chaosWheel`, both signed in to it. */
  const playing = async (chaosWheel) => {
    const w = await onlineWorld({ chaosWheel });
    worlds.push(w);
    const alice = await w.player("alice");
    const bob = await w.player("bob");
    await alice.online.queue(alice.deckId);
    await bob.online.queue(bob.deckId);
    await until(() => alice.keychain.open.length === 1 && bob.keychain.open.length === 1, "each is asked to sign");
    alice.keychain.approve();
    bob.keychain.approve();
    await until(() => alice.online.state.status === "playing" && bob.online.state.status === "playing", "the game starts");
    return { w, alice, bob };
  };

  it("both players see the same slice spin at the opening, and play by its rule", async () => {
    const { w, alice, bob } = await playing(TITANS);
    for (const player of [alice, bob]) {
      const session = player.online.state.session;
      assert.ok(session.openingToss !== null, "the coin toss first");
      assert.deepEqual([session.wheelSlice, session.openingSpin], ["titans_duel", "titans_duel"], `${player.account} is shown the wheel`);
      const snapshot = session.snapshotFor(session.seat);
      assert.deepEqual(snapshot.players.map((seat) => seat.life), [30, 30], `${player.account} sees both start with 30 life`);
      assert.deepEqual(snapshot.conditions.map((condition) => condition.players.length), [2], "one rule, for both seats");
    }
    await w.tick(200 * SECOND); // a turn and its reserve run out: the server moves for the player
    await until(() => alice.online.state.session.openingSpin === null, "the opening is over once a move is made");
    assert.equal(alice.online.state.session.wheelSlice, "titans_duel", "the slice is still the game's");
    for (const player of [alice, bob]) {
      assert.equal(player.online.state.error, null);
      assert.deepEqual(player.logger.entries, []);
    }
  });

  it("with the bundled wheel, the slice is one of its slices, the same for both", async () => {
    const wheel = /** @type {ChaosWheel} */ (ChaosWheel.fromPlain((await bundledContent()).chaosWheel).value);
    const { alice, bob } = await playing(true);
    const slice = alice.online.state.session.wheelSlice;
    assert.ok(wheel.slice(slice) !== undefined, `"${slice}" is a slice of the wheel`);
    assert.equal(bob.online.state.session.wheelSlice, slice);
  });
});
