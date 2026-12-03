/**
 * The CPU grade runs whenever WebGL is unavailable and renders the gallery
 * thumbnails and the share card. These
 * tests pin the behaviour that the fast path is allowed to optimise.
 *
 * Run with `npm test`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LOOKS,
  PRESETS,
  acesForward,
  acesInverse,
  applyGrade,
  briGain,
  decode,
  defaultSettings,
  gameHue,
  gradePlan,
  hsvToRgb,
  packedKeys,
  previewKeys,
  SOURCE_BASELINE,
  rangeEdges,
  paintGrade,
  satGain,
  tintWeight,
  zoneDim,
  type Settings,
} from "./codm.ts";

/** Tone-map a..d: textbook Narkowicz / 0.14, truncated to six significant digits, times 0.14 in float32. */
const NARK = [2.51, 0.03, 2.43, 0.59].map((t) => {
  const q = t / 0.14;
  const p = 10 ** (5 - Math.floor(Math.log10(q)));
  return Math.fround(Math.fround(Math.floor(q * p + 1e-9) / p) * Math.fround(0.14));
});

/**
 * The grade written out plainly, kept as the oracle.
 *
 * `applyGrade` hoists per-zone constants out of the pixel loop and skips
 * neutral zones. That is only safe if it produces bit-identical pixels, so the
 * reference lives here rather than in a comment. It follows the in-game
 * game model (docs/GAME_MODEL_NOTES.md): decode with the exact inverse of the
 * display encode and of ACES, divide by the scene exposure E, one
 * interpolated key per pixel from Rec.709 luma, saturation then colour, times
 * max(E, 0), the standard Narkowicz ACES tone map (clamped at 50.001 + 0.001,
 * floored at 1e-4) and exp2(log2(y) · float32(0.4545)). Every step after the
 * decode is rounded to float32, one operation at a time.
 */
function referenceGrade(data: Uint8ClampedArray, s: Settings, E = 1) {
  const f = Math.fround;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const [AA, BB, CC, DD] = NARK,
    EE = 0.14,
    FLOOR = 1e-4;
  const INV = f(0.4545);
  const acesInv = (y: number) => {
    if (y <= FLOOR) return 0;
    const cap = AA / CC;
    if (y >= cap) y = cap * (1 - 1e-6);
    const A = y * CC - AA;
    const B = y * DD - BB;
    const C = y * EE;
    const disc = Math.max(0, B * B - 4 * A * C);
    const rt = Math.sqrt(disc);
    const r1 = (-B + rt) / (2 * A);
    const r2 = (-B - rt) / (2 * A);
    const x = r1 > 0 ? r1 : r2;
    return x > 0 ? x : 0;
  };
  const toLight = (x: number) => acesInv(clamp(x, 0, 1) ** (1 / INV));
  const top = f(f(50.001) + f(0.001));
  const toDisplay = (v: number) => {
    v = f(f(E) * v);
    const x = Math.min(v, top);
    const n = f(x * f(f(f(AA) * x) + f(BB)));
    const d = f(f(x * f(f(f(CC) * x) + f(DD))) + f(EE));
    const y = Math.max(f(n / d), f(FLOOR));
    return f(2 ** f(f(Math.log2(y)) * INV));
  };
  // The keys themselves are pinned against the research reference model by
  // the parity vectors below; this oracle only checks the per-pixel pass.
  const k = previewKeys(s);
  const shadows = k.key0;
  const midtones = {
    r: k.key0.r + k.key1Delta.r,
    g: k.key0.g + k.key1Delta.g,
    b: k.key0.b + k.key1Delta.b,
    s: k.key0.s + k.key1Delta.s,
  };
  const highlights = k.highlights;
  const ident = (q: { r: number; g: number; b: number; s: number }) =>
    q.r === 1 && q.g === 1 && q.b === 1 && q.s === 1;
  if (ident(shadows) && ident(midtones) && ident(highlights)) return;
  const [lx, ly, lz, lw] = k.ramp.map(f);
  const L709 = [f(0.2125), f(0.7154), f(0.0721)];
  const key = (c: "r" | "g" | "b" | "s", w1: number, w2: number) =>
    f(f(k.key2Delta[c] * w2) + f(f(k.key1Delta[c] * w1) + k.key0[c]));
  for (let i = 0; i < data.length; i += 4) {
    const r = f(toLight(data[i] / 255) / E),
      g = f(toLight(data[i + 1] / 255) / E),
      b = f(toLight(data[i + 2] / 255) / E);
    const L = f(f(f(r * L709[0]) + f(g * L709[1])) + f(b * L709[2]));
    const w1 = clamp(f(f(L * lx) + ly), 0, 1);
    const w2 = clamp(f(f(L * lz) + lw), 0, 1);
    const ks = key("s", w1, w2);
    const Ls = f(f(L * ks) - L);
    data[i] = toDisplay(f(key("r", w1, w2) * f(f(r * ks) - Ls))) * 255;
    data[i + 1] = toDisplay(f(key("g", w1, w2) * f(f(g * ks) - Ls))) * 255;
    data[i + 2] = toDisplay(f(key("b", w1, w2) * f(f(b * ks) - Ls))) * 255;
  }
}

/** A small, varied frame: every tonal band and every hue gets a pixel. */
function fixture(w = 24, h = 24) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = (i * 37) % 256;
    d[i * 4] = v;
    d[i * 4 + 1] = (v * 1.7 + 40) % 256;
    d[i * 4 + 2] = (v * 0.6 + 120) % 256;
    d[i * 4 + 3] = 255;
  }
  return d;
}

function randomised(seed: number): Settings {
  const s = defaultSettings();
  let x = seed;
  const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  s.shadowPos = Math.round(rnd() * 1000);
  s.highlightPos = Math.round(rnd() * 1000);
  s.shadowEdge = Math.min(1500, s.shadowPos + Math.round(rnd() * 500));
  s.highlightEdge = Math.min(1500, s.highlightPos + Math.round(rnd() * 500));
  for (const k of ["global", "shadows", "midtones", "highlights"] as const) {
    s.zones[k] = {
      hue: Math.round(rnd() * 360),
      tint: Math.round(rnd() * 100),
      sat: Math.round(rnd() * 100),
      bri: Math.round(rnd() * 100),
    };
  }
  return s;
}

function assertSameGrade(s: Settings, label: string, E = 1) {
  const a = fixture();
  const b = new Uint8ClampedArray(a);
  referenceGrade(a, s, E);
  applyGrade(b, s, { exposure: E });
  for (let i = 0; i < a.length; i++) {
    assert.equal(b[i], a[i], `${label}: channel ${i} differs (${b[i]} vs ${a[i]})`);
  }
}

test("applyGrade is bit-identical to the unoptimised reference", () => {
  for (const look of LOOKS) {
    const s = decode(look.code);
    assert.ok(s, look.name);
    assertSameGrade(s, look.name);
  }
  for (const preset of PRESETS) {
    const s = decode(preset.code);
    assert.ok(s, preset.name);
    assertSameGrade(s, preset.name);
  }
  assertSameGrade(defaultSettings(), "default");
  for (let seed = 1; seed <= 25; seed++) assertSameGrade(randomised(seed), `random ${seed}`);
  for (const E of [0.5, 1.05, 1.3, 1.52, 2])
    for (let seed = 1; seed <= 6; seed++) assertSameGrade(randomised(seed), `random ${seed} at E ${E}`, E);
});

test("paintGrade with a prebuilt plan matches applyGrade", () => {
  const s = decode(LOOKS[0].code)!;
  const a = fixture();
  const b = new Uint8ClampedArray(a);
  applyGrade(a, s);
  paintGrade(b, gradePlan(s));
  assert.deepEqual(Array.from(b), Array.from(a));
});

test("the reset state's absolute keys carry the 6500 K white balance", () => {
  // The game folds the master-temperature white balance into every key, so the
  // reset code's absolute keys are not identity (about 1.036, 0.978, 1.019).
  // The preview removes it (SOURCE_BASELINE "neutral"), so its plan is neutral.
  const k = packedKeys(defaultSettings()).shadows;
  assert.ok(Math.abs(k.r - 1.036) < 5e-3 && Math.abs(k.g - 0.978) < 5e-3 && Math.abs(k.b - 1.019) < 5e-3);
  assert.equal(gradePlan(defaultSettings()).neutral, true);
});

test("a neutral zone does not accumulate rounding error", () => {
  // Only the global zone does anything; the per-zone weights must still be
  // applied exactly as the reference does.
  const s = defaultSettings();
  s.zones.global = { hue: 120, tint: 35, sat: 65, bri: 45 };
  assert.equal(gradePlan(s).neutral, false);
  assertSameGrade(s, "global only");
});

test("alpha is never touched", () => {
  const d = fixture();
  const alpha = d.filter((_, i) => i % 4 === 3);
  for (const look of LOOKS) applyGrade(d, decode(look.code)!);
  assert.deepEqual(
    d.filter((_, i) => i % 4 === 3),
    alpha,
  );
});

test("the game key model uses a plain HSV wheel, linear 0–2 gains and additive saturation", () => {
  const orange = hsvToRgb(45, 1, 1);
  assert.equal(orange[0], 1);
  assert.ok(Math.abs(orange[1] - 0.75) < 1e-12);
  assert.equal(orange[2], 0);
  const linear = gameHue(45);
  assert.equal(linear[0], 1);
  assert.ok(Math.abs(linear[1] - 0.75) < 1e-12);
  assert.equal(linear[2], 0);

  assert.equal(tintWeight(0), 0);
  assert.equal(tintWeight(25), 0.25);
  assert.equal(tintWeight(50), 0.5);
  assert.equal(tintWeight(100), 1);

  assert.equal(satGain(0), 0);
  assert.equal(satGain(50), 1);
  assert.equal(satGain(100), 2);
  assert.equal(briGain(0), 0);
  assert.equal(briGain(50), 1);
  assert.equal(briGain(100), 2);
  assert.equal(briGain(25), 0.5);
  // same gain for Shadows as for every other zone
  assert.equal(briGain(100, 3.3), 2);

  assert.ok(Math.abs(zoneDim(100, 0) - 0.299) < 1e-12);
  assert.ok(Math.abs(zoneDim(100, 45) - (0.299 + 0.587 * 0.75)) < 1e-12);
  assert.equal(zoneDim(0, 0), 1);

  const s = defaultSettings();
  s.zones.midtones.sat = 100;
  s.zones.global.sat = 100;
  const packed = packedKeys(s);
  // zone + simple − 1 is not clamped after the fold, so it can reach 3.
  assert.equal(packed.midtones.s, 3);
  assert.equal(packed.simple.s, 2);
});

test("the ACES inverse is the unique non-negative root and respects the floor", () => {
  const floor = 1e-4;
  assert.equal(acesForward(0), floor);
  assert.equal(acesInverse(floor), 0);
  assert.equal(acesInverse(0), 0);
  // Display white inverts to a finite scene-linear value, about 7.242.
  assert.ok(Math.abs(acesInverse(1) - 7.24198975624822) < 1e-9);
  let worst = 0;
  for (let i = 1; i <= 2000; i++) {
    const y = i / 2000;
    if (y <= floor) continue;
    worst = Math.max(worst, Math.abs(acesForward(acesInverse(y)) - y));
  }
  assert.ok(worst < 1e-12, `round-trip error ${worst}`);
  // The plus root at y = 0.5 is negative; the preview must not use it.
  const [a, b, c, d] = NARK,
    e = 0.14,
    y = 0.5;
  const A = y * c - a,
    B = y * d - b,
    C = y * e;
  const disc = B * B - 4 * A * C;
  const plus = (-B + Math.sqrt(disc)) / (2 * A);
  assert.ok(plus < 0);
  assert.ok(acesInverse(0.5) > 0);
});

test("Apex (Cranked) packs to the reference keys with the 6500 K white balance", () => {
  const look = LOOKS.find((l) => l.name === "Apex");
  assert.ok(look?.cranked);
  const packed = packedKeys(decode(look.cranked)!);
  const close = (got: number, want: number) =>
    assert.ok(Math.abs(got - want) < 5e-3, `${got} vs ${want}`);
  // Identity white balance would give (1.137, 1.166, 0.883).
  close(packed.key0.r, 1.178);
  close(packed.key0.g, 1.14);
  close(packed.key0.b, 0.899);
  close(packed.key0.s, 0.98);
  assert.ok(packed.key2Delta.r < 0);
});

/**
 * Parity vectors generated by the research reference model: share code, then
 * key0, key1Delta, key2Delta and the Range ramps. They cover every look and
 * preset, hue sectors and edges, saturation folds past 2 and below 0,
 * crossed and equal Range edges, and random codes.
 */
const PARITY = JSON.parse(readFileSync(new URL("./keyParity.json", import.meta.url), "utf8")) as [
  string,
  number[],
  number[],
  number[],
  number[],
][];

test("packed keys match the reference model to float32 rounding", () => {
  let worst = 0;
  for (const [code, k0, k1, k2, ramp] of PARITY) {
    const s = decode(code);
    assert.ok(s, code);
    const p = packedKeys(s);
    const got = [
      [p.key0.r, p.key0.g, p.key0.b, p.key0.s],
      [p.key1Delta.r, p.key1Delta.g, p.key1Delta.b, p.key1Delta.s],
      [p.key2Delta.r, p.key2Delta.g, p.key2Delta.b, p.key2Delta.s],
      p.ramp,
    ];
    [k0, k1, k2, ramp].forEach((want, i) =>
      want.forEach((w, j) => {
        const d = Math.abs(got[i][j] - w);
        worst = Math.max(worst, d);
        assert.ok(
          d <= 1e-6 * Math.max(1, Math.abs(w)),
          `${code} [${i}][${j}] ${got[i][j]} vs ${w}`,
        );
      }),
    );
  }
  assert.ok(worst < 1e-6, `worst ${worst}`);
});

test("Range edges are repaired left to right, never sorted", () => {
  // Crossed edges: Midtones would otherwise get a negative weight.
  const [d, m0, m1, b0] = rangeEdges(600, 700, 200, 300);
  assert.equal(d, Math.fround(0.6));
  assert.equal(m0, Math.fround(0.7));
  assert.equal(m1, Math.fround(Math.fround(0.7) + Math.fround(0.01)));
  assert.equal(b0, Math.fround(m1 + Math.fround(0.01)));
});

test("on the default Range, Highlights stay off mid-greys but can reach near-white after the inverse tone map", () => {
  const s = defaultSettings();
  s.zones.highlights = { hue: 0, tint: 100, sat: 50, bri: 50 };
  const mid = new Uint8ClampedArray([128, 128, 128, 255]);
  const midAfter = new Uint8ClampedArray(mid);
  applyGrade(midAfter, s);
  const midReset = new Uint8ClampedArray(mid);
  applyGrade(midReset, defaultSettings());
  assert.deepEqual(Array.from(midAfter), Array.from(midReset));
  const bright = new Uint8ClampedArray([250, 250, 250, 255]);
  const brightAfter = new Uint8ClampedArray(bright);
  applyGrade(brightAfter, s);
  assert.notDeepEqual(Array.from(brightAfter), Array.from(bright));
});

test("the tone map clamps from above only: negative lanes go through the curve", () => {
  const f = (x: number) => (x * (NARK[0] * x + NARK[1])) / (x * (NARK[2] * x + NARK[3]) + 0.14);
  // Small negative lanes floor; strongly negative ones come out positive, as the shader's maths gives.
  assert.equal(acesForward(-0.005), 1e-4);
  assert.ok(Math.abs(acesForward(-0.5) - f(-0.5)) < 1e-15);
  assert.ok(acesForward(-0.5) > 1);
  // Above the white point the input is held at 50.001 + 0.001 (float32 sum, about 50.002).
  const top = Math.fround(Math.fround(50.001) + Math.fround(0.001));
  assert.ok(Math.abs(top - 50.002) < 1e-5);
  assert.equal(acesForward(1e6), f(top));
  // Saturation 2 on a saturated red pushes green and blue below zero; flooring them would give ~4/255.
  const s = defaultSettings();
  s.zones.global = { hue: 0, tint: 0, sat: 100, bri: 50 };
  const px = new Uint8ClampedArray([200, 40, 30, 255]);
  applyGrade(px, s);
  assert.ok(px[1] > 60 && px[2] > 60, `got ${Array.from(px)}`);
});

test("default code is exact identity in the preview (neutral baseline)", () => {
  assert.equal(SOURCE_BASELINE, "neutral");
  const k = previewKeys(defaultSettings());
  for (const z of [k.shadows, k.midtones, k.highlights])
    assert.deepEqual([z.r, z.g, z.b, z.s], [1, 1, 1, 1]);
  assert.equal(gradePlan(defaultSettings()).neutral, true);
  const d = fixture();
  const before = d.slice();
  applyGrade(d, defaultSettings());
  assert.deepEqual(d, before);
});

test("preview keys are absolute keys divided by the neutral code's keys", () => {
  const n = packedKeys(defaultSettings());
  for (const look of LOOKS) {
    const s = decode(look.code);
    if (!s) continue;
    const a = packedKeys(s);
    const p = previewKeys(s);
    for (const z of ["shadows", "midtones", "highlights"] as const) {
      for (const c of ["r", "g", "b"] as const)
        assert.equal(p[z][c], Math.fround(a[z][c] / n[z][c]));
      assert.equal(p[z].s, a[z].s);
    }
    assert.deepEqual(p.ramp, a.ramp);
  }
});
