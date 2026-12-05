/**
 * The Chaos Wheel (docs/tcg/30). Like a fortune wheel's flapper snapping
 * off its pegs: every sector going by under the pointer is a short, dry
 * click — a knock of wood with a hard plastic edge — quick and close while
 * the wheel races, one by one as it slows down. The verdict that follows
 * is the toss's chord.
 */
import { SoundCue } from "../../../application/audio/SoundCue.js";

/** @type {readonly import("../SoundBank.js").SoundPatch[]} */
export const WHEEL_PATCHES = Object.freeze([
  {
    cue: SoundCue.WHEEL_TICK,
    space: 0.06,
    vary: 0.04,
    render: (voice) => {
      voice.noise({ attack: 0.0005, decay: 0.018, peak: 0.13, filter: { type: "bandpass", freq: 3400, q: 2.5 } });
      voice.tone({ wave: "triangle", freq: 1250, to: 700, attack: 0.0005, decay: 0.035, peak: 0.07 });
      voice.tone({ freq: 240, to: 160, attack: 0.001, decay: 0.03, peak: 0.05 });
    },
  },
]);
