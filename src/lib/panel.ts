// Customize Color panel: the in-game sliders and the raw share-code values
// they write.
//
// Every slider is continuous: the game keeps its position as a 0–1 float and
// shows it rounded to the nearest integer 0–100. It builds the colour key in float32 and saves `key × 1000`, truncated
// toward zero. The functions here repeat that arithmetic with Math.fround, so
// a value picked on a Filter Lab slider writes the same integer the game
// would. Shown labels round to nearest.

import { hsvToRgb, SWATCH_NAMES, type Zone } from "./codm.ts";

export { SWATCH_NAMES };

const f = Math.fround;
/** float32 `x × 1000`, truncated toward zero, as the game saves a key value. */
const save = (x: number) => Math.trunc(f(f(x) * 1000));
/** Slider position 0–100 as the 0–1 float the game holds. */
const unit = (v: number) => f(v / 100);

export const SWATCH_COUNT = 8;

/** Raw hue for swatch `s` and slider `v`: (swatch + slider) × 45 / 360. */
export const hueRaw = (s: number, v: number) => save(f(f(f(unit(v) + s) * 45) / 360));
/** Raw tint: the slider itself. The tint bar never goes below 1. */
export const tintRaw = (v: number) => save(unit(Math.max(1, v)));
/** Raw brightness: lerp(−1, 1, slider), fused multiply-add. */
export const briRaw = (v: number) => save(f(-1 + unit(v) * 2));
/** Raw saturation: 2 × slider. */
export const satRaw = (v: number) => save(f(unit(v) * 2));

/** Range handle 0–100% of the bar, kept at the game's 0–1000 resolution. */
export const rangeRaw = (pos: number) => Math.min(1000, Math.max(0, Math.round(pos)));
/** Falloff the game writes beside a dragged handle: handle + 0.1, saved ×1000. */
export const rangeEdgeRaw = (pos: number) => save(f(f(pos / 1000) + f(0.1)));

/** Shown label for a raw value: round to nearest. */
const label = (x: number) => Math.min(100, Math.max(0, Math.round(x)));

/** Swatch and slider shown for a raw hue. `prefer` keeps slider 100 on the swatch the user picked. */
export function hueControl(raw: number, prefer?: number): { swatch: number; pos: number } {
  const h = Math.min(1000, Math.max(0, raw));
  if (prefer !== undefined && Math.abs(h - (prefer + 1) * 125) < 0.5) return { swatch: prefer, pos: 100 };
  const swatch = Math.min(SWATCH_COUNT - 1, Math.floor(h / 125 + 1e-9));
  return { swatch, pos: (h - swatch * 125) / 1.25 };
}

/** Continuous slider positions (0–100, unrounded) for a zone: where each handle sits. */
export function zonePositions(z: Zone, prefer?: number) {
  const hp = hueControl((z.hue / 360) * 1000, prefer);
  const clamp = (x: number) => Math.min(100, Math.max(0, x));
  return { swatch: hp.swatch, hue: hp.pos, tint: Math.max(1, clamp(z.tint)), sat: clamp(z.sat), bri: clamp(z.bri) };
}

/** The four labels the panel shows for a zone. Tint reads at least 1. */
export function zoneLabels(z: Zone, prefer?: number) {
  const p = zonePositions(z, prefer);
  return {
    swatch: p.swatch,
    hue: label(p.hue),
    tint: Math.max(1, label(p.tint)),
    sat: label(p.sat),
    bri: label(p.bri),
  };
}

/** Zone fields after a slider is set, from the raw value the game would save. */
export const zoneHue = (s: number, v: number) => (hueRaw(s, v) / 1000) * 360;
export const zoneTint = (v: number) => tintRaw(v) / 10;
export const zoneBri = (v: number) => briRaw(v) / 20 + 50;
export const zoneSat = (v: number) => satRaw(v) / 20;

/** Swatch colour as the panel draws it: HSVToRGB(k/8, 1, 1). */
export function swatchCss(k: number): string {
  const [r, g, b] = hsvToRgb(k * 45, 1, 1).map((c) => Math.round(c * 255));
  return `rgb(${r} ${g} ${b})`;
}
