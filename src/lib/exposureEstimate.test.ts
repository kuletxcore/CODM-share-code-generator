import test from "node:test";
import assert from "node:assert/strict";
import {
  displayByte,
  estimateExposure,
  histograms,
  isLossyType,
  latticeValues,
  reachableBytes,
  TYPICAL_EXPOSURE,
} from "./exposureEstimate.ts";

const RG = latticeValues(6);
const B = latticeValues(5);

/** Deterministic generator, so a failure reproduces. */
function rng(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** The scene buffer rounds to its nearest representable value. */
function quantise(lattice: Float64Array, v: number) {
  let lo = 0;
  let hi = lattice.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (lattice[m] <= v) lo = m;
    else hi = m;
  }
  return v - lattice[lo] < lattice[hi] - v ? lattice[lo] : lattice[hi];
}

/** A lossless neutral-filter frame of random scene light rendered at exposure E. */
function frame(E: number, seed = 1, pixels = 160 * 120) {
  const r = rng(seed);
  const d = new Uint8ClampedArray(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    // light over ten octaves, with some colour
    const L = 2 ** (-8 + 10 * r());
    d[i * 4] = displayByte(quantise(RG, L * (0.5 + r())) * E);
    d[i * 4 + 1] = displayByte(quantise(RG, L * (0.5 + r())) * E);
    d[i * 4 + 2] = displayByte(quantise(B, L * (0.5 + r())) * E);
    d[i * 4 + 3] = 255;
  }
  return d;
}

test("the display chain floors at byte 4 and saturates at 255", () => {
  assert.equal(displayByte(0), 4);
  assert.equal(displayByte(1e5), 255);
  // monotone
  let last = 0;
  for (let x = 1e-5; x < 100; x *= 1.01) {
    const b = displayByte(x);
    assert.ok(b >= last);
    last = b;
  }
});

test("the lattice has 31 exponents and the given mantissa widths", () => {
  assert.equal(RG.length, 31 * 64);
  assert.equal(B.length, 31 * 32);
  assert.equal(RG[RG.length - 1], 65024);
  assert.equal(B[B.length - 1], (1 + 31 / 32) * 2 ** 15);
});

test("reachable bytes repeat under E ↦ 2E, so E is only known modulo ×2", () => {
  for (const E of [0.6, 0.73, 0.9]) {
    const a = reachableBytes(B, E);
    const b = reachableBytes(B, 2 * E);
    for (let k = 4; k < 250; k++) assert.equal(a[k], b[k], `byte ${k} at E=${E}`);
  }
});

for (const E of [1.0, 1.25, 1.45, 1.6]) {
  test(`a lossless frame at E = ${E} gives E back from the lattice`, () => {
    const est = estimateExposure(histograms(frame(E, Math.round(E * 100))));
    assert.equal(est.confidence, "lattice");
    assert.ok(Math.abs(est.E - E) <= 0.02, `got ${est.E}`);
    assert.ok(est.margin > 0.12);
  });
}

test("the ×2 alias is resolved by the prior around 1.4", () => {
  // 0.725 and 1.45 show exactly the same bytes; the prior prefers 1.45
  const low = estimateExposure(histograms(frame(0.725, 7)));
  assert.equal(low.confidence, "lattice");
  assert.ok(Math.abs(low.E - 1.45) <= 0.02, `got ${low.E}`);
  // 1.9 and 0.95 alias too; 1.9 is nearer 1.4 in log terms
  const high = estimateExposure(histograms(frame(1.9, 8)));
  assert.ok(Math.abs(high.E - 1.9) <= 0.02, `got ${high.E}`);
});

test("a JPEG-like noisy frame shows no lattice and gets the typical 1.4", () => {
  const d = frame(1.3, 3);
  const r = rng(99);
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) d[i + c] = d[i + c] + Math.round((r() - 0.5) * 6);
  }
  const est = estimateExposure(histograms(d));
  assert.equal(est.confidence, "prior");
  assert.equal(est.E, TYPICAL_EXPOSURE);
  assert.ok(est.margin < 0.12);
});

test("a frame with almost no distinct values falls back to the prior", () => {
  const d = new Uint8ClampedArray(64 * 4).fill(128);
  const est = estimateExposure(histograms(d));
  assert.equal(est.confidence, "prior");
  assert.equal(est.E, TYPICAL_EXPOSURE);
});

test("the estimate runs well under 100 ms", () => {
  const h = histograms(frame(1.2, 5));
  estimateExposure(h);
  const t = performance.now();
  estimateExposure(h);
  assert.ok(performance.now() - t < 100);
});

test("lossy formats are recognised by type", () => {
  assert.ok(isLossyType("image/jpeg"));
  assert.ok(isLossyType("image/webp"));
  assert.ok(!isLossyType("image/png"));
  assert.ok(!isLossyType(""));
});

import { createRequire } from "node:module";
import { acesForward, defaultSettings, encodeDisplay, gradePlan, makeGradeBlock } from "./codm.ts";

/** Scene light put through the shipped grade (default/neutral keys, f32) at exposure E, then quantised to bytes the way the golden tests do. */
function pipelineFrame(E: number, seed = 1, width = 160, height = 120) {
  const r = rng(seed);
  const pixels = width * height;
  const d = new Uint8ClampedArray(pixels * 4);
  const block = makeGradeBlock(gradePlan(defaultSettings(), { exposure: E, precision: "f32" }));
  const out = [0, 0, 0];
  for (let i = 0; i < pixels; i++) {
    const L = 2 ** (-8 + 10 * r());
    block(quantise(RG, L * (0.5 + r())), quantise(RG, L * (0.5 + r())), quantise(B, L * (0.5 + r())), out);
    for (let ch = 0; ch < 3; ch++) {
      const v = out[ch];
      d[i * 4 + ch] = Number.isNaN(v) ? 0 : Math.floor(Math.min(Math.max(v, 0), 1) * 255 + 0.5);
    }
    d[i * 4 + 3] = 255;
  }
  return { data: d, width, height };
}

test("displayByte is the grade's derived ACES path, then the game encode, to a byte", () => {
  assert.equal(displayByte(0), 4);
  assert.equal(displayByte(1e5), 255);
  for (let e = -16; e <= 8; e += 0.05) {
    const x = 2 ** e;
    const y = encodeDisplay(acesForward(x > 0 ? x : 0));
    const want = Math.min(255, Math.floor(y * 255 + 0.5));
    assert.equal(displayByte(x), want, `x=${x}`);
  }
});

for (const E of [1.0, 1.25, 1.45, 1.6]) {
  test(`a lossless frame from the grade at E = ${E} gives E back`, () => {
    const est = estimateExposure(histograms(pipelineFrame(E, Math.round(E * 100)).data));
    assert.equal(est.confidence, "lattice");
    assert.ok(Math.abs(est.E - E) <= 0.02, `got ${est.E}`);
    assert.ok(est.margin > 0.12);
  });
}

type SharpFn = typeof import("sharp")["default"];

test("a JPEG round-trip at typical quality has no lattice and gets the typical 1.4", async (t) => {
  let sharp: SharpFn | null = null;
  try {
    sharp = createRequire(import.meta.url)("sharp") as SharpFn;
  } catch {
    t.skip("sharp is not installed");
    return;
  }
  const E = 1.25;
  const { data, width, height } = pipelineFrame(E, 125);
  const lossless = estimateExposure(histograms(data));
  assert.equal(lossless.confidence, "lattice");
  assert.ok(Math.abs(lossless.E - E) <= 0.02, `lossless got ${lossless.E}`);
  for (const quality of [75, 85, 90]) {
    const jpeg = await sharp(Buffer.from(data), { raw: { width, height, channels: 4 } })
      .jpeg({ quality })
      .toBuffer();
    const { data: raw } = await sharp(jpeg).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const est = estimateExposure(histograms(raw));
    assert.equal(est.confidence, "prior", `q${quality} confidence`);
    assert.equal(est.E, TYPICAL_EXPOSURE, `q${quality} got ${est.E}`);
    assert.ok(est.margin < 0.12, `q${quality} margin ${est.margin}`);
  }
});
