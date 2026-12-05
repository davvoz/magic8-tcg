/**
 * The Chaos Wheel spinning before the first turn (docs/tcg/30), drawn over
 * the whole board. It reads a WheelSpin every frame and holds no state of
 * its own: the table dims, the wheel comes in under its title, spins and
 * slows to a stop under the golden pointer; the sector it stopped on lights
 * up in gold.
 *
 * Under the wheel a stone plate names the slice under the pointer all along,
 * so the names tick by as the wheel turns and the last one is the result:
 * once the wheel has stopped the name turns gold and the slice's rule is
 * written beneath it.
 *
 * The wheel is dressed like the rest of the game, gold on dark: the slices
 * with a rule in deep tones of the factions in turn, Calm's pieces in dark
 * slate between them, fine gold dividers, a dark rim set with gold studs and
 * engraved ticks, a gold hub and pointer, and a ring of runes turning the
 * other way behind it. Each sector carries its name along its radius,
 * shrunk to fit.
 *
 * The node covers the scene and takes pointer presses, so nothing on the
 * board underneath can be played while the wheel turns.
 *
 * The wheel is composed for a 1600×900 screen; on a smaller stage (a phone)
 * all of it but the veil is drawn smaller, uniformly, so it fits.
 */
import { mix, withAlpha } from "../theme/color.js";
import { displayFont } from "../theme/Theme.js";
import { drawOutlinedText, fillRoundedRect, glowRoundedRect, radialGradient, verticalGradient } from "../ui/drawing.js";
import { paintCorners, paintStone } from "../ui/Panel.js";
import { starPath } from "../ui/shapes.js";
import { UiNode } from "../ui/UiNode.js";

const VEIL = Object.freeze({ dim: 0.84, glow: 0.4, glowReach: 0.5 });
/** The wheel, in logical pixels: its radius, how far below the centre it turns, its rim, hub, studs, and how much it grows coming in. */
const WHEEL = Object.freeze({ radius: 225, drop: -10, rim: 16, hub: 36, stud: 4, tick: 5, ticks: 72, grow: 0.15 });
const LABEL = Object.freeze({ font: 18, minFont: 11, outerInset: 14, innerInset: 12 });
const POINTER = Object.freeze({ width: 42, height: 54, overlap: 20, blur: 14, gem: 7 });
/** The ring of runes behind the wheel: its radii (multiples of the wheel's), its runes, how fast it turns against the wheel, how bright. */
const HALO = Object.freeze({ inner: 1.14, outer: 1.24, runes: 24, rune: 4.5, counter: -0.2, alpha: 0.45, glow: 0.3 });
const TITLE = Object.freeze({ top: 395, font: 44, height: 56, subtitleFont: 20, subtitleGap: 4 });
const PLATE = Object.freeze({ below: 34, width: 640, height: 112, radius: 12, nameFont: 36, nameHeight: 48, ruleFont: 22, ruleHeight: 30, pad: 14, rise: 10, corners: 0.28 });
const SHINE = Object.freeze({ blur: 26, wash: 0.22 });
/** How far the composition reaches from the centre, either way. */
const REACH = Object.freeze({ x: 470, y: 405 });
/** The tones the slices with a rule take in turn. */
const SLICE_FACTIONS = Object.freeze(["ember", "arcane", "verdant", "shadow", "iron"]);
const TURN = 2 * Math.PI;
/** The pointer stands at the top: angles are measured from there, clockwise. */
const TOP = -Math.PI / 2;

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ inner: string, outer: string, ink: string, weight: "normal" | "bold" }} SectorColours
 * @typedef {{ from: number, to: number, colours: SectorColours, landed: number, name: string }} PaintedSector
 */

export class ChaosWheelNode extends UiNode {
  #spin;
  /** @type {import("@magic8/engine/shared/geometry.js").Rect | null} */
  #stage;

  /**
   * @param {{ spin: import("./WheelSpin.js").WheelSpin, x?: number, y?: number, width: number, height: number, stage?: import("@magic8/engine/shared/geometry.js").Rect }} options
   *   `stage`: where the wheel must fit (clear of a notch), the whole node by default
   */
  constructor({ spin, x = 0, y = 0, width, height, stage }) {
    super({ id: "chaosWheel", x, y, width, height });
    this.interactive = true;
    this.#spin = spin;
    this.#stage = stage ?? null;
  }

  /** Presses land here and go no further while the wheel turns. */
  activate() {
    // Nothing on the board may be played until the wheel has stopped and faded.
  }

  /** @returns {string} what the wheel says once it has stopped */
  get verdictText() {
    return this.#spin.slice.name;
  }

  /**
   * @param {CanvasRenderingContext2D} context
   * @param {import("../theme/Theme.js").Theme} theme
   */
  paint(context, theme) {
    const stage = this.#stage ?? this.bounds;
    const centre = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    this.#paintVeil(context, theme, centre);
    const scale = Math.min(1, stage.width / (2 * REACH.x), stage.height / (2 * REACH.y));
    context.save();
    if (scale < 1) {
      context.translate(centre.x, centre.y);
      context.scale(scale, scale);
      context.translate(-centre.x, -centre.y);
    }
    const at = { x: centre.x, y: centre.y + WHEEL.drop };
    this.#paintTitle(context, theme, centre);
    this.#paintWheel(context, theme, at);
    this.#paintPlate(context, theme, at);
    context.restore();
  }

  /**
   * The table dims, with a pool of light where the wheel turns.
   * @param {CanvasRenderingContext2D} context
   * @param {import("../theme/Theme.js").Theme} theme
   * @param {Point} centre
   */
  #paintVeil(context, theme, centre) {
    const area = this.bounds;
    const { veil } = this.#spin.frame;
    context.save();
    context.fillStyle = withAlpha(theme.colors.letterbox, VEIL.dim * veil);
    context.fillRect(area.x, area.y, area.width, area.height);
    context.fillStyle = radialGradient(context, centre, Math.max(area.width, area.height) * VEIL.glowReach, [
      [0, withAlpha(theme.colors.backgroundGlow, VEIL.glow * veil)],
      [1, withAlpha(theme.colors.backgroundGlow, 0)],
    ]);
    context.fillRect(area.x, area.y, area.width, area.height);
    context.restore();
  }

  /**
   * @param {CanvasRenderingContext2D} context
   * @param {import("../theme/Theme.js").Theme} theme
   * @param {Point} centre
   */
  #paintTitle(context, theme, centre) {
    const { shown } = this.#spin.frame;
    const box = { x: centre.x - REACH.x, y: centre.y - TITLE.top, width: 2 * REACH.x, height: TITLE.height };
    context.save();
    context.globalAlpha = shown;
    drawOutlinedText(context, "Chaos Wheel", box, { font: displayFont(theme, TITLE.font), color: theme.colors.accentLight, outline: withAlpha(theme.colors.letterbox, 0.9), outlineWidth: 5, glow: withAlpha(theme.colors.accent, 0.8), glowBlur: 18 });
    const subtitle = { ...box, y: box.y + TITLE.height + TITLE.subtitleGap, height: TITLE.subtitleFont * 1.6 };
    drawOutlinedText(context, "One rule for this match, for both players", subtitle, { font: displayFont(theme, TITLE.subtitleFont, "normal"), color: theme.colors.textMuted, outline: withAlpha(theme.colors.letterbox, 0.8), outlineWidth: 3 });
    context.restore();
  }

  /**
   * The wheel itself, turned as far as the spin says, with its pointer.
   * @param {CanvasRenderingContext2D} context
   * @param {import("../theme/Theme.js").Theme} theme
   * @param {Point} at
   */
  #paintWheel(context, theme, at) {
    const spin = this.#spin;
    const { shown, shine } = spin.frame;
    if (shown <= 0) {
      return;
    }
    const radius = WHEEL.radius * (1 - WHEEL.grow * (1 - shown));
    context.save();
    context.globalAlpha = shown;
    paintWheelDisc(context, theme, { at, radius, sectors: spin.sectors, rotation: spin.rotation, lit: { sliceId: spin.slice.id, shine } });
    context.restore();
  }

  /**
   * The stone plate under the wheel: the name of the slice under the pointer, gold once the wheel has stopped, and then its rule.
   * @param {CanvasRenderingContext2D} context
   * @param {import("../theme/Theme.js").Theme} theme
   * @param {Point} at
   */
  #paintPlate(context, theme, at) {
    const spin = this.#spin;
    const { shown, shine, verdict } = spin.frame;
    if (shown <= 0) {
      return;
    }
    const { colors } = theme;
    const area = { x: at.x - PLATE.width / 2, y: at.y + WHEEL.radius + WHEEL.rim + PLATE.below, width: PLATE.width, height: PLATE.height };
    context.save();
    context.globalAlpha = shown;
    fillRoundedRect(context, area, { fill: verticalGradient(context, area, [[0, colors.panel], [1, colors.panelDark]]), radius: PLATE.radius });
    paintStone(context, theme, area, PLATE.radius);
    fillRoundedRect(context, area, { stroke: mix(colors.accentDark, colors.accent, 0.4 + 0.6 * shine), radius: PLATE.radius, lineWidth: 2 });
    paintCorners(context, theme, area, { maxScale: PLATE.corners });
    if (shine > 0) {
      glowRoundedRect(context, area, { color: colors.accent, radius: PLATE.radius, blur: 18, alpha: shine * 0.7 });
    }
    const name = spin.hasStopped ? spin.slice.name : spin.sliceUnderPointer.name;
    const nameTop = area.y + PLATE.pad + ((1 - verdict) * (PLATE.height - 2 * PLATE.pad - PLATE.nameHeight)) / 2;
    const nameBox = { x: area.x, y: nameTop, width: area.width, height: PLATE.nameHeight };
    drawOutlinedText(context, name, nameBox, { font: displayFont(theme, PLATE.nameFont), color: mix(colors.text, colors.accentLight, shine), outline: withAlpha(colors.letterbox, 0.9), outlineWidth: 5, glow: withAlpha(colors.accent, 0.9 * shine), glowBlur: 20 * shine });
    if (verdict > 0) {
      context.globalAlpha = shown * verdict;
      const ruleBox = { x: area.x, y: nameTop + PLATE.nameHeight + (1 - verdict) * PLATE.rise, width: area.width, height: PLATE.ruleHeight };
      drawOutlinedText(context, spin.slice.text, ruleBox, { font: displayFont(theme, PLATE.ruleFont, "normal"), color: colors.text, outline: withAlpha(colors.letterbox, 0.9), outlineWidth: 4 });
    }
    context.restore();
  }
}

/**
 * The wheel, turned `rotation` whole turns clockwise, with the ring of runes behind it, its rim, its named sectors,
 * its hub and its pointer at the top; the season's news draws it too. Composed for a wheel of WHEEL.radius: labels
 * keep their size on another.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ at: Point, radius: number, sectors: readonly import("./WheelSpin.js").WheelSector[], rotation: number, lit?: { sliceId: string, shine: number } }} wheel
 *   `lit`: the slice lit up, and how much (the pointer glows as much)
 */
export function paintWheelDisc(context, theme, { at, radius, sectors, rotation, lit = { sliceId: "", shine: 0 } }) {
  const painted = paintedSectors(theme, { sectors, rotation, lit });
  const wheel = { at, radius };
  const turned = TOP + rotation * TURN;
  paintHalo(context, theme, wheel, rotation * HALO.counter * TURN);
  paintRim(context, theme, wheel, turned);
  for (const sector of painted) {
    paintSector(context, theme, wheel, sector);
  }
  paintDividers(context, theme, wheel, painted);
  for (const sector of painted) {
    paintLabel(context, theme, wheel, sector);
  }
  paintHub(context, theme, at);
  paintPointer(context, theme, { x: at.x, y: at.y - radius - WHEEL.rim + POINTER.overlap }, lit.shine);
}

/**
 * Where each sector is now, its colours, and how lit it is: only the sector the wheel stopped on lights up.
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ sectors: readonly import("./WheelSpin.js").WheelSector[], rotation: number, lit: { sliceId: string, shine: number } }} wheel
 * @returns {PaintedSector[]}
 */
function paintedSectors(theme, { sectors, rotation, lit }) {
  const turned = TOP + rotation * TURN;
  const pieces = sectors.filter((sector) => sector.slice.id === lit.sliceId);
  const landed = pieces[Math.floor(pieces.length / 2)];
  let faction = 0;
  return sectors.map((sector) => ({
    from: turned + sector.start * TURN,
    to: turned + sector.end * TURN,
    colours: sector.slice.rule === null ? calmColours(theme) : factionColours(theme, SLICE_FACTIONS[faction++ % SLICE_FACTIONS.length]),
    landed: sector === landed ? lit.shine : 0,
    name: sector.slice.name,
  }));
}

/** @param {import("../theme/Theme.js").Theme} theme @returns {SectorColours} */
function calmColours(theme) {
  const { panelDark, panelLight, textMuted } = theme.colors;
  return { inner: panelDark, outer: panelLight, ink: textMuted, weight: "normal" };
}

/**
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {string} faction
 * @returns {SectorColours}
 */
function factionColours(theme, faction) {
  const colours = /** @type {Record<string, { base: string, light: string, dark: string }> | undefined} */ (theme.colors.factions)?.[faction];
  const base = colours?.base ?? theme.colors.accentDark;
  const dark = colours?.dark ?? theme.colors.letterbox;
  return { inner: dark, outer: mix(dark, base, 0.7), ink: theme.colors.accentLight, weight: "bold" };
}

/**
 * A faint ring of runes behind the wheel, turning the other way, in a pool of golden light.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ at: Point, radius: number }} wheel
 * @param {number} turned how far the ring has turned, in radians
 */
function paintHalo(context, theme, { at, radius }, turned) {
  const { accent, accentLight } = theme.colors;
  const inner = radius * HALO.inner;
  const outer = radius * HALO.outer;
  context.save();
  context.fillStyle = radialGradient(context, at, outer * 1.15, [
    [0, withAlpha(accent, HALO.glow)],
    [0.7, withAlpha(accent, HALO.glow * 0.4)],
    [1, withAlpha(accent, 0)],
  ]);
  context.beginPath();
  context.arc(at.x, at.y, outer * 1.15, 0, TURN);
  context.fill();
  context.globalAlpha *= HALO.alpha;
  context.strokeStyle = accentLight;
  context.lineWidth = 1.5;
  for (const ring of [inner, outer]) {
    context.beginPath();
    context.arc(at.x, at.y, ring, 0, TURN);
    context.stroke();
  }
  context.fillStyle = accentLight;
  const middle = (inner + outer) / 2;
  for (let rune = 0; rune < HALO.runes; rune += 1) {
    const angle = turned + (rune / HALO.runes) * TURN;
    const point = { x: at.x + Math.cos(angle) * middle, y: at.y + Math.sin(angle) * middle };
    starPath(context, point, rune % 2 === 0 ? HALO.rune : HALO.rune * 0.6, { points: rune % 3 === 0 ? 4 : 6, innerRatio: 0.4, rotation: angle });
    context.fill();
  }
  context.restore();
}

/**
 * The dark rim the sectors sit in, edged with gold and engraved with ticks that turn with the wheel.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ at: Point, radius: number }} wheel
 * @param {number} turned where the wheel's first sector starts, in radians
 */
function paintRim(context, theme, { at, radius }, turned) {
  const { accent, accentLight, accentDark, letterbox } = theme.colors;
  const outer = radius + WHEEL.rim;
  context.save();
  context.shadowColor = withAlpha(letterbox, 0.9);
  context.shadowBlur = 30;
  context.fillStyle = radialGradient(context, at, outer, [
    [radius / outer, mix(letterbox, accentDark, 0.55)],
    [1, mix(letterbox, accentDark, 0.25)],
  ]);
  context.beginPath();
  context.arc(at.x, at.y, outer, 0, TURN);
  context.fill();
  context.shadowBlur = 0;
  context.strokeStyle = withAlpha(accent, 0.55);
  context.lineWidth = 1;
  for (let tick = 0; tick < WHEEL.ticks; tick += 1) {
    const angle = turned + (tick / WHEEL.ticks) * TURN;
    const from = outer - WHEEL.rim / 2 - WHEEL.tick / 2;
    context.beginPath();
    context.moveTo(at.x + Math.cos(angle) * from, at.y + Math.sin(angle) * from);
    context.lineTo(at.x + Math.cos(angle) * (from + WHEEL.tick), at.y + Math.sin(angle) * (from + WHEEL.tick));
    context.stroke();
  }
  context.strokeStyle = accentLight;
  context.lineWidth = 2.5;
  context.beginPath();
  context.arc(at.x, at.y, outer, 0, TURN);
  context.stroke();
  context.strokeStyle = accent;
  context.lineWidth = 2;
  context.beginPath();
  context.arc(at.x, at.y, radius + 1, 0, TURN);
  context.stroke();
  context.restore();
}

/**
 * One sector: darkest at the hub, its tone towards the rim, washed with gold when it is the one the wheel stopped on.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ at: Point, radius: number }} wheel
 * @param {PaintedSector} sector
 */
function paintSector(context, theme, { at, radius }, { from, to, colours, landed }) {
  context.save();
  context.beginPath();
  context.moveTo(at.x, at.y);
  context.arc(at.x, at.y, radius, from, to);
  context.closePath();
  context.fillStyle = radialGradient(context, at, radius, [
    [0, colours.inner],
    [1, colours.outer],
  ]);
  context.fill();
  if (landed > 0) {
    context.fillStyle = radialGradient(context, at, radius, [
      [0, withAlpha(theme.colors.accent, 0)],
      [1, withAlpha(theme.colors.accentLight, SHINE.wash * 2 * landed)],
    ]);
    context.fill();
    context.shadowColor = withAlpha(theme.colors.accentLight, landed);
    context.shadowBlur = SHINE.blur * landed;
    context.lineWidth = 3;
    context.strokeStyle = withAlpha(theme.colors.accentLight, landed);
    context.stroke();
  }
  context.restore();
}

/**
 * Fine gold lines between the sectors, a stud on the rim at each, and a gold ring round the hub.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ at: Point, radius: number }} wheel
 * @param {readonly PaintedSector[]} sectors
 */
function paintDividers(context, theme, { at, radius }, sectors) {
  const { accent, accentLight, accentDark } = theme.colors;
  context.save();
  context.lineWidth = 1.5;
  context.strokeStyle = withAlpha(accent, 0.85);
  for (const { from } of sectors) {
    context.beginPath();
    context.moveTo(at.x + Math.cos(from) * WHEEL.hub, at.y + Math.sin(from) * WHEEL.hub);
    context.lineTo(at.x + Math.cos(from) * radius, at.y + Math.sin(from) * radius);
    context.stroke();
  }
  for (const { from } of sectors) {
    const stud = { x: at.x + Math.cos(from) * (radius + WHEEL.rim / 2), y: at.y + Math.sin(from) * (radius + WHEEL.rim / 2) };
    context.fillStyle = radialGradient(context, { x: stud.x - 1.2, y: stud.y - 1.2 }, WHEEL.stud * 1.6, [
      [0, "#ffffff"],
      [0.35, accentLight],
      [1, accentDark],
    ]);
    context.beginPath();
    context.arc(stud.x, stud.y, WHEEL.stud, 0, TURN);
    context.fill();
  }
  context.restore();
}

/**
 * A sector's name along its middle, reading outwards and set against the rim, shrunk until it fits.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ at: Point, radius: number }} wheel
 * @param {PaintedSector} sector
 */
function paintLabel(context, theme, { at, radius }, { from, to, colours, landed, name }) {
  const length = radius - WHEEL.hub - LABEL.outerInset - LABEL.innerInset;
  const font = fittedFont(context, theme, { name, weight: colours.weight }, length);
  context.save();
  context.translate(at.x, at.y);
  context.rotate((from + to) / 2);
  const box = { x: WHEEL.hub + LABEL.innerInset, y: -LABEL.font, width: length, height: 2 * LABEL.font };
  const ink = landed > 0 ? mix(colours.ink, "#ffffff", landed) : colours.ink;
  drawOutlinedText(context, name, box, { font, color: ink, outline: withAlpha(theme.colors.letterbox, 0.85), outlineWidth: 3, align: "right" });
  context.restore();
}

/**
 * The label font, as large as LABEL.font and small enough for the name to fit `length`.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {{ name: string, weight: "normal" | "bold" }} label
 * @param {number} length
 */
function fittedFont(context, theme, { name, weight }, length) {
  let size = LABEL.font;
  let font = displayFont(theme, size, weight);
  context.save();
  context.font = font;
  while (size > LABEL.minFont && context.measureText(name).width > length) {
    size -= 1;
    font = displayFont(theme, size, weight);
    context.font = font;
  }
  context.restore();
  return font;
}

/**
 * The hub at the centre, with a star struck on it.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {Point} at
 */
function paintHub(context, theme, at) {
  const { accent, accentLight, accentDark } = theme.colors;
  context.save();
  context.shadowColor = withAlpha(theme.colors.letterbox, 0.8);
  context.shadowBlur = 14;
  context.fillStyle = radialGradient(context, { x: at.x - WHEEL.hub * 0.3, y: at.y - WHEEL.hub * 0.3 }, WHEEL.hub * 1.6, [
    [0, accentLight],
    [0.5, accent],
    [1, accentDark],
  ]);
  context.beginPath();
  context.arc(at.x, at.y, WHEEL.hub, 0, TURN);
  context.fill();
  context.shadowBlur = 0;
  context.lineWidth = 3;
  context.strokeStyle = accentDark;
  context.stroke();
  context.beginPath();
  context.arc(at.x, at.y, WHEEL.hub * 0.78, 0, TURN);
  context.lineWidth = 1;
  context.stroke();
  context.fillStyle = accentDark;
  starPath(context, at, WHEEL.hub * 0.6, { points: 8, innerRatio: 0.45 });
  context.fill();
  context.restore();
}

/**
 * The golden pointer at the top, pointing down into the wheel, a gem set in it; it glows when the wheel has stopped.
 * @param {CanvasRenderingContext2D} context
 * @param {import("../theme/Theme.js").Theme} theme
 * @param {Point} tip where it points
 * @param {number} shine
 */
function paintPointer(context, theme, tip, shine) {
  const { accent, accentLight, accentDark } = theme.colors;
  const top = tip.y - POINTER.height;
  context.save();
  context.shadowColor = withAlpha(shine > 0 ? accentLight : theme.colors.letterbox, 0.6 + 0.3 * shine);
  context.shadowBlur = POINTER.blur * (1 + shine);
  context.fillStyle = verticalGradient(context, { x: tip.x - POINTER.width / 2, y: top, width: POINTER.width, height: POINTER.height }, [
    [0, accentLight],
    [0.6, accent],
    [1, accentDark],
  ]);
  context.strokeStyle = accentDark;
  context.lineWidth = 3;
  context.beginPath();
  context.moveTo(tip.x, tip.y);
  context.lineTo(tip.x - POINTER.width / 2, top + POINTER.width / 4);
  context.quadraticCurveTo(tip.x, top - POINTER.width / 4, tip.x + POINTER.width / 2, top + POINTER.width / 4);
  context.closePath();
  context.fill();
  context.shadowBlur = 0;
  context.stroke();
  const gem = { x: tip.x, y: top + POINTER.width / 3 };
  context.fillStyle = radialGradient(context, { x: gem.x - 2, y: gem.y - 2 }, POINTER.gem * 1.6, [
    [0, "#ffd6d0"],
    [0.4, "#d8342c"],
    [1, "#5a0c0a"],
  ]);
  context.beginPath();
  context.arc(gem.x, gem.y, POINTER.gem, 0, TURN);
  context.fill();
  context.lineWidth = 1.5;
  context.stroke();
  context.restore();
}

/** The radius the wheel is composed for: drawn at another size, it is best drawn at this one and scaled. */
export const WHEEL_DISC_RADIUS = WHEEL.radius;
