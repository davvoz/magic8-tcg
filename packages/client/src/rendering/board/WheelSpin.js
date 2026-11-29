/**
 * The animation of the Chaos Wheel before the first turn (docs/tcg/30): the
 * table dims, the wheel comes in, is spun, slows down and stops with the
 * pointer on the slice the game is played by; the slice lights up, its name
 * and rule are announced and held long enough to be read, then everything
 * fades back to the board.
 *
 * Presentation state only, like CoinFlip: a Timeline over one record, fed by
 * the loop, with no drawing and no clock of its own. The painter reads
 * `frame` — `veil` how dark the table is, `shown` how far the wheel has come
 * in, `turn` how far through its spin it is (0 at rest, 1 stopped), `shine`
 * the light on the landed slice, `verdict` the announcement coming in — and
 * the derived `rotation` and `sectors`.
 *
 * The wheel is drawn with its sectors (wheelSectors) starting at the pointer
 * and going clockwise; it stops with the pointer at the middle of a sector of
 * the landed slice (the middle one, for Calm's pieces).
 */
import { Timeline } from "../animation/Timeline.js";
import { Easing } from "../animation/Tween.js";

/**
 * @typedef {{ veil: number, shown: number, turn: number, shine: number, verdict: number }} WheelFrame
 * @typedef {import("@magic8/engine/domain/conditions/ChaosWheel.js").WheelSlice} WheelSlice
 * @typedef {Readonly<{ slice: WheelSlice, start: number, end: number }>} WheelSector
 *   a slice's share of the wheel, as fractions of a whole turn from the pointer, clockwise
 */

/** Whole turns the wheel makes before it settles on its slice. */
const FULL_TURNS = 5;
/** Stage lengths, as multiples of the theme's long duration. */
const PACE = Object.freeze({ readWheel: 1, spin: 6, holdVerdict: 8 });
/** The spin slows down to a stop, never overshooting the slice. */
const easeOutQuart = (/** @type {number} */ t) => 1 - (1 - t) ** 4;

export class WheelSpin {
  #landed;
  /** @type {readonly WheelSector[]} */
  #sectors;
  /** Turns the wheel makes from rest to its stop. */
  #turns;
  /** @type {Timeline<WheelFrame>} */
  #timeline;

  /**
   * @param {{ wheel: Pick<import("@magic8/engine/domain/conditions/ChaosWheel.js").ChaosWheel, "slices" | "totalWeight">, sliceId: string, animation: Readonly<Record<string, number>> }} options
   *   `sliceId`: the slice the game is played by, one of the wheel's; `animation`: theme durations (shortMs, mediumMs, longMs)
   */
  constructor({ wheel, sliceId, animation }) {
    this.#sectors = wheelSectors(wheel);
    const pieces = this.#sectors.filter((sector) => sector.slice.id === sliceId);
    const landed = pieces[Math.floor(pieces.length / 2)];
    if (landed === undefined) {
      throw new RangeError(`WheelSpin: the wheel has no slice "${sliceId}"`);
    }
    this.#landed = landed;
    this.#turns = FULL_TURNS - (landed.start + landed.end) / 2;
    const shown = { veil: 1, shown: 1, turn: 0, shine: 0, verdict: 0 };
    const stopped = { ...shown, turn: 1 };
    const lit = { ...stopped, shine: 1 };
    const told = { ...lit, verdict: 1 };
    this.#timeline = new Timeline({
      from: { veil: 0, shown: 0, turn: 0, shine: 0, verdict: 0 },
      stages: [
        { to: shown, durationMs: animation.longMs, easing: Easing.easeOutCubic },
        { to: shown, durationMs: animation.longMs * PACE.readWheel, easing: Easing.linear },
        { to: stopped, durationMs: animation.longMs * PACE.spin, easing: easeOutQuart },
        { to: lit, durationMs: animation.mediumMs, easing: Easing.easeOutCubic },
        { to: told, durationMs: animation.longMs, easing: Easing.easeOutCubic },
        { to: told, durationMs: animation.longMs * PACE.holdVerdict, easing: Easing.linear },
        { to: { veil: 0, shown: 0, turn: 1, shine: 1, verdict: 0 }, durationMs: animation.longMs, easing: Easing.easeInOutQuad },
      ],
    });
  }

  /** The slice the wheel stops on. */
  get slice() {
    return this.#landed.slice;
  }

  /** @returns {readonly WheelSector[]} the wheel's sectors, in its order */
  get sectors() {
    return this.#sectors;
  }

  /** @returns {WheelFrame} */
  get frame() {
    return this.#timeline.frame;
  }

  get isDone() {
    return this.#timeline.isDone;
  }

  /** @returns {number} how far the wheel has turned clockwise, in whole turns */
  get rotation() {
    return this.frame.turn * this.#turns;
  }

  /** True once the wheel has stopped and its slice can be read as the result. */
  get hasStopped() {
    return this.frame.turn >= 1;
  }

  /**
   * The slice under the pointer right now.
   * @returns {WheelSlice}
   */
  get sliceUnderPointer() {
    return (this.#sectors[this.sectorUnderPointer] ?? this.#landed).slice;
  }

  /** Which of the sectors is under the pointer right now (each change is a click of the wheel). */
  get sectorUnderPointer() {
    const at = (((-this.rotation % 1) + 1) % 1);
    return this.#sectors.findIndex((sector) => at >= sector.start && at < sector.end);
  }

  /**
   * @param {number} dtMs
   * @returns {boolean} whether the drawn state changed
   */
  update(dtMs) {
    return this.#timeline.update(dtMs);
  }
}

/**
 * The wheel's sectors, from the pointer clockwise, each as wide as its share of the weight. A slice with no rule
 * (Calm) is cut into pieces about as wide as a slice with one, spread evenly between them, so the wheel reads as
 * alternating sectors instead of one half-wheel of nothing; the odds stay the slices' weights.
 * @param {Pick<import("@magic8/engine/domain/conditions/ChaosWheel.js").ChaosWheel, "slices" | "totalWeight">} wheel
 * @returns {readonly WheelSector[]}
 */
export function wheelSectors(wheel) {
  const ruled = wheel.slices.filter((slice) => slice.rule !== null);
  const quiet = wheel.slices.filter((slice) => slice.rule === null);
  const shares = ruled.length === 0 || quiet.length === 0 ? wheel.slices.map((slice) => ({ slice, weight: slice.weight })) : interleaved(ruled, quiet);
  let start = 0;
  return Object.freeze(
    shares.map(({ slice, weight }) => {
      const end = start + weight / wheel.totalWeight;
      const sector = Object.freeze({ slice, start, end });
      start = end;
      return sector;
    }),
  );
}

/**
 * The slices with a rule in their order, with the pieces of the quiet ones spread evenly between them, a piece first.
 * @param {readonly WheelSlice[]} ruled
 * @param {readonly WheelSlice[]} quiet
 * @returns {{ slice: WheelSlice, weight: number }[]}
 */
function interleaved(ruled, quiet) {
  const typical = ruled.reduce((sum, slice) => sum + slice.weight, 0) / ruled.length;
  const pieces = quiet.flatMap((slice) => {
    const count = Math.min(ruled.length, Math.max(1, Math.round(slice.weight / typical)));
    return Array.from({ length: count }, () => ({ slice, weight: slice.weight / count }));
  });
  const shares = [];
  let next = 0;
  ruled.forEach((slice, index) => {
    while (next < pieces.length && Math.floor((next * ruled.length) / pieces.length) === index) {
      shares.push(pieces[next]);
      next += 1;
    }
    shares.push({ slice, weight: slice.weight });
  });
  return shares;
}
