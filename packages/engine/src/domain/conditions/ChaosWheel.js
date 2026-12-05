/**
 * The Chaos Wheel (docs/tcg/30-ruota-del-chaos.md): before a game begins a
 * wheel spins and stops on one of its slices. A slice with a rule brings
 * that rule to the table for both players and the whole game, as a match
 * condition (MatchCondition); the calm slices bring none, and the game is
 * played by the plain rules.
 *
 * The wheel is data (data/rules/chaos-wheel.json): its slices, each with a
 * name, a line of text for the player, a weight (how likely it is) and its
 * rule, and the modes it spins in. This module only reads it and draws a
 * slice; who spins, and when, is the caller's business. A rule names no
 * players: the slice's conditions are made for the game's players when it
 * lands.
 *
 * Immutable.
 */
import { Issues, checkArrayOf, checkInteger, checkObject, checkString, checkUnique } from "../../shared/validation.js";
import { MatchConditions } from "./MatchConditions.js";

const SCHEMA_VERSION = 1;
const MAX_SLICES = 32;
const MAX_WEIGHT = 1000;
const SLICE_KEYS = Object.freeze(["id", "name", "text", "weight", "rule"]);
const WHEEL_KEYS = Object.freeze(["schemaVersion", "modes", "slices"]);
const ID_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const MODE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
/** Stand-in players a slice's rule is checked against: a rule is a condition once players are given. */
const CHECK_PLAYERS = Object.freeze(["first", "second"]);

/**
 * @typedef {Readonly<Record<string, unknown>>} PlainRule a match condition without its players
 * @typedef {Readonly<{ id: string, name: string, text: string, weight: number, rule: PlainRule | null }>} WheelSlice
 *   `rule`: null on a calm slice
 * @typedef {{ nextInt: (maxExclusive: number) => number }} WheelRandom
 */

export class ChaosWheel {
  /** @type {readonly WheelSlice[]} */
  #slices;
  /** @type {readonly string[]} */
  #modes;
  #totalWeight;

  /**
   * @param {{ slices: readonly WheelSlice[], modes: readonly string[] }} fields
   */
  constructor({ slices, modes }) {
    this.#slices = Object.freeze([...slices]);
    this.#modes = Object.freeze([...modes]);
    this.#totalWeight = slices.reduce((total, slice) => total + slice.weight, 0);
    Object.freeze(this);
  }

  /** A wheel that spins nowhere: every game is played by the plain rules. */
  static get STILL() {
    return STILL;
  }

  /**
   * Reads a wheel from its data file.
   * @param {unknown} raw
   * @returns {import("../../shared/Result.js").Ok<ChaosWheel> | import("../../shared/Result.js").Fail}
   */
  static fromPlain(raw) {
    const issues = new Issues();
    const object = checkObject(issues, raw, "wheel", WHEEL_KEYS);
    if (object === undefined) {
      return issues.toResult(undefined);
    }
    checkInteger(issues, object.schemaVersion, "wheel.schemaVersion", { min: SCHEMA_VERSION, max: SCHEMA_VERSION });
    const modes = checkArrayOf(issues, object.modes, "wheel.modes", { maxLength: MAX_SLICES, item: (item, path) => checkString(issues, item, path, { pattern: MODE_PATTERN }) });
    const slices = checkArrayOf(issues, object.slices, "wheel.slices", { minLength: 1, maxLength: MAX_SLICES, item: (item, path) => sliceOf(issues, item, path) });
    if (modes !== undefined) {
      checkUnique(issues, modes, "wheel.modes", String);
    }
    if (slices !== undefined) {
      checkUnique(issues, slices, "wheel.slices", (slice) => slice.id);
    }
    return issues.toResult(modes === undefined || slices === undefined ? undefined : new ChaosWheel({ slices, modes }));
  }

  /** @returns {readonly WheelSlice[]} in the wheel's order */
  get slices() {
    return this.#slices;
  }

  /** @returns {readonly string[]} the modes whose games it spins for */
  get modes() {
    return this.#modes;
  }

  /** The sum of the slices' weights: a slice lands weight times in this many spins, on average. */
  get totalWeight() {
    return this.#totalWeight;
  }

  /** @param {string} mode */
  spinsIn(mode) {
    return this.#slices.length > 0 && this.#modes.includes(mode);
  }

  /**
   * @param {string} id
   * @returns {WheelSlice | undefined}
   */
  slice(id) {
    return this.#slices.find((slice) => slice.id === id);
  }

  /**
   * The slice a roll lands on: rolls 0..totalWeight-1 cover the slices in order, each as many rolls as its weight.
   * @param {number} roll
   * @returns {WheelSlice}
   */
  sliceAt(roll) {
    if (!Number.isInteger(roll) || roll < 0 || roll >= this.#totalWeight) {
      throw new RangeError(`ChaosWheel.sliceAt: roll must be an integer in 0..${this.#totalWeight - 1}`);
    }
    let left = roll;
    for (const slice of this.#slices) {
      if (left < slice.weight) {
        return slice;
      }
      left -= slice.weight;
    }
    throw new RangeError("ChaosWheel.sliceAt: no slice covers the roll");
  }

  /**
   * Spins the wheel.
   * @param {WheelRandom} random
   * @returns {WheelSlice}
   */
  spin(random) {
    return this.sliceAt(random.nextInt(this.#totalWeight));
  }

  /**
   * The match conditions a slice brings to a game: its rule for every player, none for a calm slice.
   * @param {WheelSlice} slice
   * @param {readonly string[]} playerIds
   * @returns {readonly PlainRule[]} plain conditions, as GAME_CREATED records them
   */
  conditionsOf(slice, playerIds) {
    return slice.rule === null ? Object.freeze([]) : Object.freeze([Object.freeze({ ...slice.rule, players: Object.freeze([...playerIds]) })]);
  }
}

const STILL = new ChaosWheel({ slices: [], modes: [] });

/**
 * @param {Issues} issues
 * @param {unknown} raw
 * @param {string} path
 * @returns {WheelSlice | undefined}
 */
function sliceOf(issues, raw, path) {
  const object = checkObject(issues, raw, path, SLICE_KEYS);
  if (object === undefined) {
    return undefined;
  }
  const id = checkString(issues, object.id, `${path}.id`, { pattern: ID_PATTERN });
  const name = checkString(issues, object.name, `${path}.name`, { minLength: 1, maxLength: 32 });
  const text = checkString(issues, object.text, `${path}.text`, { minLength: 1, maxLength: 120 });
  const weight = checkInteger(issues, object.weight, `${path}.weight`, { min: 1, max: MAX_WEIGHT });
  const rule = object.rule === undefined ? null : ruleOf(issues, object.rule, `${path}.rule`);
  if (id === undefined || name === undefined || text === undefined || weight === undefined || rule === undefined) {
    return undefined;
  }
  return Object.freeze({ id, name, text, weight, rule });
}

/**
 * A slice's rule: a match condition but for its players, which the game gives.
 * @param {Issues} issues
 * @param {unknown} raw
 * @param {string} path
 * @returns {PlainRule | undefined}
 */
function ruleOf(issues, raw, path) {
  const object = checkObject(issues, raw, path);
  if (object === undefined) {
    return undefined;
  }
  if ("players" in object) {
    return issues.add(`${path}.players`, "a slice's rule holds for every player: it names none");
  }
  const checked = MatchConditions.fromPlain([{ ...object, players: CHECK_PLAYERS }], CHECK_PLAYERS);
  if (!checked.ok) {
    const problems = /** @type {{ problems?: readonly string[] }} */ (checked.error.details ?? {}).problems ?? [checked.error.message];
    problems.forEach((problem) => issues.add(path, problem.replace(/^conditions\[0\]\.?/, "")));
    return undefined;
  }
  return Object.freeze(JSON.parse(JSON.stringify(object)));
}

