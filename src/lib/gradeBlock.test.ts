/**
 * Scene exposure, the display encode, binary16 arithmetic, CPU/GPU uniform
 * lockstep and the optional golden vectors for the per-pixel grade block.
 *
 * Run with `npm test`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  LOOKS,
  applyGrade,
  decode,
  defaultSettings,
  encodeDisplay,
  f16round,
  f16roundManual,
  gradePlan,
  gradeUniforms,
  makeGradeBlock,
  packedKeys,
  toDisplay,
  toLight,
  type GradePrecision,
  type Settings,
} from "./codm.ts";

const f = Math.fround;

/** A frame with every 8-bit grey plus a spread of colours. */
function frame() {
  const n = 256 + 768;
  const d = new Uint8ClampedArray(n * 4);
  let x = 12345;
  const rnd = () => (x = (x * 16807) % 2147483647) % 256;
  for (let i = 0; i < n; i++) {
    const grey = i < 256;
    d[i * 4] = grey ? i : rnd();
    d[i * 4 + 1] = grey ? i : rnd();
    d[i * 4 + 2] = grey ? i : rnd();
    d[i * 4 + 3] = 255;
  }
  return d;
}

const EXPOSURES = [0.5, 1, 1.3, 2];

test("the neutral code is an identity at any scene exposure", () => {
  for (const E of EXPOSURES) {
    const plan = gradePlan(defaultSettings(), { exposure: E });
    assert.equal(plan.neutral, true);
    assert.equal(plan.exposure, E);
    const d = frame();
    const before = d.slice();
    applyGrade(d, defaultSettings(), { exposure: E });
    assert.deepEqual(d, before, `E ${E}`);
  }
});

test("the grade block with neutral keys round-trips every byte the decode can invert, at any E", () => {
  // Without the neutral bypass: divide by E, grade with identity keys, multiply by E, encode.
  // Bytes 0–3 decode to the tone map's floor (no unique inverse), so they come back as the floor's byte.
  const ramp = gradePlan(defaultSettings()).ramp;
  for (const E of EXPOSURES) {
    for (const precision of ["f32"] as GradePrecision[]) {
      const px = makeGradeBlock({ key0: [1, 1, 1, 1], key1Delta: [0, 0, 0, 0], key2Delta: [0, 0, 0, 0], ramp, exposure: E, precision });
      const d = frame();
      const out = [0, 0, 0];
      const o = new Uint8ClampedArray(3);
      for (let i = 0; i < d.length; i += 4) {
        px(toLight(d[i] / 255) / E, toLight(d[i + 1] / 255) / E, toLight(d[i + 2] / 255) / E, out);
        o[0] = out[0] * 255;
        o[1] = out[1] * 255;
        o[2] = out[2] * 255;
        for (let c = 0; c < 3; c++) {
          const want = d[i + c] < 4 ? Math.round(encodeDisplay(1e-4) * 255) : d[i + c];
          assert.equal(o[c], want, `E ${E}: byte ${d[i + c]} came back as ${o[c]}`);
        }
      }
    }
  }
});

test("exposure scales scene light, not the screenshot: E only moves pixels through the ramps", () => {
  const s = decode(LOOKS.find((l) => l.name === "Apex")?.code ?? LOOKS[1].code)!;
  const a = frame();
  const b = a.slice();
  applyGrade(a, s, { exposure: 1 });
  applyGrade(b, s, { exposure: 1.5 });
  assert.notDeepEqual(a, b);
  // A grade without ramps or saturation (Simple colour only) commutes with E.
  const flat = defaultSettings();
  flat.zones.global = { hue: 30, tint: 40, sat: 50, bri: 60 };
  const c = frame();
  const e = c.slice();
  applyGrade(c, flat, { exposure: 1 });
  applyGrade(e, flat, { exposure: 1.5 });
  let worst = 0;
  for (let i = 0; i < c.length; i++) worst = Math.max(worst, Math.abs(c[i] - e[i]));
  assert.ok(worst <= 1, `worst ${worst}`);
});

test("exposure must be finite and above 0; precision must be known", () => {
  for (const exposure of [0, -1, NaN, Infinity])
    assert.throws(() => gradePlan(defaultSettings(), { exposure }), RangeError);
  assert.throws(() => gradePlan(defaultSettings(), { precision: "f64" as GradePrecision }), RangeError);
  const p = gradePlan(defaultSettings());
  assert.equal(p.exposure, 1);
  assert.equal(p.precision, "f32");
});

test("the display encode is exp2(log2(y) · float32(0.4545)) and the decode is its exact inverse", () => {
  const inv = f(0.4545);
  assert.notEqual(inv, f(1 / 2.2));
  assert.equal(encodeDisplay(0.5), 2 ** (Math.log2(0.5) * inv));
  assert.equal(encodeDisplay(0), 0);
  let worst = 0;
  for (let v = 4; v <= 255; v++) worst = Math.max(worst, Math.abs(toDisplay(toLight(v / 255)) - v / 255));
  assert.ok(worst < 1e-9, `decode/encode round trip ${worst}`);
});

test("GPU uniforms carry the CPU plan, exposure and transfer constants", () => {
  const settings = [defaultSettings(), ...LOOKS.slice(0, 6).map((l) => decode(l.code)!)];
  for (const s of settings)
    for (const E of EXPOSURES) {
      const p = gradePlan(s, { exposure: E });
      const u = gradeUniforms(s, { exposure: E });
      assert.deepEqual(u.key0, Array.from(p.key0));
      assert.deepEqual(u.key1Delta, Array.from(p.key1Delta));
      assert.deepEqual(u.key2Delta, Array.from(p.key2Delta));
      assert.deepEqual(u.ramp, Array.from(p.ramp));
      assert.equal(u.exposure, E);
      assert.equal(u.neutral, p.neutral ? 1 : 0);
      assert.equal(u.invDisplayGamma, f(0.4545));
      assert.equal(u.displayGamma, 1 / f(0.4545));
      assert.equal(u.acesWhite, f(f(50.001) + f(0.001)));
    }
});

/** The fragment shader's game path, written from the uniforms alone (float64, like a highp GPU without rounding). */
function shaderGame(c: number[], u: ReturnType<typeof gradeUniforms>) {
  const [A, B, C, D] = u.aces;
  const inv1 = (y: number) => {
    if (y <= u.acesFloor) return 0;
    const cap = A / C;
    if (y >= cap) y = cap * (1 - 1e-6);
    const qa = y * C - A,
      qb = y * D - B,
      qc = y * u.acesE;
    const s = Math.sqrt(Math.max(qb * qb - 4 * qa * qc, 0));
    const r1 = (-qb + s) / (2 * qa),
      r2 = (-qb - s) / (2 * qa);
    const x = r1 > 0 ? r1 : r2;
    return x > 0 ? x : 0;
  };
  const v = c.map((x) => inv1(Math.min(1, Math.max(0, x)) ** u.displayGamma) / u.exposure);
  const L = v[0] * u.luma709[0] + v[1] * u.luma709[1] + v[2] * u.luma709[2];
  const w1 = Math.min(1, Math.max(0, L * u.ramp[0] + u.ramp[1]));
  const w2 = Math.min(1, Math.max(0, L * u.ramp[2] + u.ramp[3]));
  const key = [0, 1, 2, 3].map((i) => u.key0[i] + u.key1Delta[i] * w1 + u.key2Delta[i] * w2);
  return v.map((x, i) => {
    let g = (x * key[3] - (L * key[3] - L)) * key[i] * Math.max(u.exposure, 0);
    g = Math.min(g, u.acesWhite);
    const y = Math.max((g * (A * g + B)) / (g * (C * g + D) + u.acesE), u.acesFloor);
    return 2 ** (Math.log2(y) * u.invDisplayGamma);
  });
}

test("the CPU grade and a shader-maths port driven only by gradeUniforms agree to one 8-bit step", () => {
  const settings: Settings[] = LOOKS.slice(0, 12).map((l) => decode(l.code)!);
  for (const s of settings)
    for (const E of EXPOSURES) {
      const u = gradeUniforms(s, { exposure: E });
      if (u.neutral) continue;
      const d = frame();
      const cpu = d.slice();
      applyGrade(cpu, s, { exposure: E });
      const o = new Uint8ClampedArray(3);
      for (let i = 0; i < d.length; i += 4) {
        const g = shaderGame([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255], u);
        o[0] = g[0] * 255;
        o[1] = g[1] * 255;
        o[2] = g[2] * 255;
        for (let c = 0; c < 3; c++)
          assert.ok(Math.abs(o[c] - cpu[i + c]) <= 1, `E ${E}: ${o[c]} vs ${cpu[i + c]}`);
      }
    }
});

/** Decode a binary16 bit pattern to a double. */
function halfBits(h: number) {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

test("binary16 rounding: every half is fixed, midpoints go to even, overflow and underflow are right", () => {
  const finite: number[] = [];
  for (let h = 0; h < 0x8000; h++) {
    const v = halfBits(h);
    if (Number.isNaN(v)) continue;
    assert.ok(Object.is(f16roundManual(v), v), `half ${h.toString(16)}`);
    assert.ok(Object.is(f16roundManual(-v), -v));
    if (Number.isFinite(v)) finite.push(v);
  }
  for (let i = 0; i + 1 < finite.length; i++) {
    const a = finite[i],
      b = finite[i + 1];
    const mid = (a + b) / 2; // exact in double
    const even = i % 2 === 0 ? a : b; // consecutive patterns alternate even/odd mantissa
    assert.equal(f16roundManual(mid), even, `tie between ${a} and ${b}`);
    // just off the midpoint rounds to the nearer side
    const below = mid - (b - a) / 1024,
      above = mid + (b - a) / 1024;
    assert.equal(f16roundManual(below), a);
    assert.equal(f16roundManual(above), b);
  }
  assert.equal(f16roundManual(65504), 65504);
  assert.equal(f16roundManual(65519.99), 65504);
  assert.equal(f16roundManual(65520), Infinity);
  assert.equal(f16roundManual(-1e9), -Infinity);
  assert.equal(f16roundManual(2 ** -25), 0); // tie, to even (0)
  assert.equal(f16roundManual(3 * 2 ** -25), 2 ** -23); // tie, to even (2 ULP)
  assert.ok(Object.is(f16roundManual(-(2 ** -26)), -0));
  assert.equal(f16roundManual(1 + 2 ** -11), 1);
  assert.equal(f16roundManual(1 + 3 * 2 ** -11), 1 + 2 ** -9);
  assert.equal(f16roundManual(1.0364930629730225), 1.0361328125);
  assert.ok(Number.isNaN(f16roundManual(NaN)));
  // When the runtime has Math.f16round, the exported helper is it, and both agree.
  const native = (Math as unknown as { f16round?: (x: number) => number }).f16round;
  if (typeof native === "function") {
    assert.equal(f16round, native);
    let x = 7;
    for (let i = 0; i < 20000; i++) {
      x = (x * 16807) % 2147483647;
      const v = (x / 2147483647 - 0.5) * 2 ** ((x % 60) - 30);
      assert.ok(Object.is(f16roundManual(v), native(v)), `${v}`);
    }
  } else {
    assert.equal(f16round, f16roundManual);
  }
});

test("precision f16 rounds the grade block to binary16 and stays close to f32", () => {
  let differs = 0;
  let worst = 0;
  for (const look of LOOKS.slice(0, 12)) {
    const s = decode(look.code)!;
    if (gradePlan(s).neutral) continue;
    const a = frame();
    const b = a.slice();
    applyGrade(a, s, { precision: "f32" });
    applyGrade(b, s, { precision: "f16", exposure: 1 });
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) differs++;
      worst = Math.max(worst, Math.abs(a[i] - b[i]));
    }
  }
  assert.ok(differs > 0, "f16 should change some bytes");
  assert.ok(worst <= 8, `worst f16 vs f32 ${worst}`);
  // Every output of the f16 block is itself a binary16 value.
  const s = decode(LOOKS[1].code)!;
  const p = gradePlan(s, { precision: "f16" });
  const px = makeGradeBlock(p);
  const out = [0, 0, 0];
  for (let v = 0; v < 256; v += 5) {
    px(toLight(v / 255), toLight(((v * 7) % 256) / 255), toLight(((v * 3) % 256) / 255), out);
    for (const o of out) assert.equal(f16roundManual(o), o);
  }
});

/*
 * Golden vectors for the grade block, when src/lib/uberGolden.json is present
 * (UBER_GOLDEN overrides the path). Schema: { inputs: base64 of N 8-bit RGB
 * triples, cases: [{ name, code, keys: [key0, key1Delta, key2Delta, ramp],
 * out: base64 of the N expected RGB triples }] }. Expected path: decode each
 * byte (exact inverse encode, then inverse ACES), divide by the reset code's
 * absolute key colour (its white balance; the "reset" case's key0 when present), round to float32, run the block in
 * float32 at E = 1, store with Uint8ClampedArray rounding. A case whose three
 * band keys all equal the reset key returns its input unchanged.
 */
const GOLDEN = process.env.UBER_GOLDEN ?? new URL("./uberGolden.json", import.meta.url).pathname;

test("golden vectors: the float32 grade block matches the reference bytes", { skip: !existsSync(GOLDEN) && "no uberGolden.json" }, (t) => {
  const g = JSON.parse(readFileSync(GOLDEN, "utf8")) as {
    inputs: string;
    cases: { name: string; code: string; keys: number[][]; out: string }[];
  };
  const px = Uint8Array.from(Buffer.from(g.inputs, "base64"));
  assert.equal(px.length % 3, 0);
  // The reference divides by its own reset key; ours agrees to float32 rounding (checked below).
  const wbKey = packedKeys(defaultSettings()).key0;
  const wb = g.cases.find((c) => c.name === "reset")?.keys[0].slice(0, 3) ?? [wbKey.r, wbKey.g, wbKey.b];
  const x = Float64Array.from(px, (v, i) => f(toLight(v / 255) / wb[i % 3]));
  let total = 0,
    off = 0,
    worst = 0,
    keyErr = 0;
  for (const c of g.cases) {
    const [k0, k1, k2, ramp] = c.keys;
    // The share code must pack to the fixture's keys.
    const p = packedKeys(decode(c.code)!);
    const mine = [
      [p.key0.r, p.key0.g, p.key0.b, p.key0.s],
      [p.key1Delta.r, p.key1Delta.g, p.key1Delta.b, p.key1Delta.s],
      [p.key2Delta.r, p.key2Delta.g, p.key2Delta.b, p.key2Delta.s],
      p.ramp,
    ];
    c.keys.forEach((row, i) =>
      row.forEach((w, j) => (keyErr = Math.max(keyErr, Math.abs(mine[i][j] - w) / Math.max(1, Math.abs(w))))),
    );
    const want = Uint8Array.from(Buffer.from(c.out, "base64"));
    assert.equal(want.length, px.length, c.name);
    const bands = [k0, k0.map((v, i) => v + k1[i]), k0.map((v, i) => v + k1[i] + k2[i])];
    const bypass = bands.every((b) => b.every((v, i) => f(v) === f(i < 3 ? wb[i] : 1)));
    const got = new Uint8ClampedArray(px.length);
    if (bypass) got.set(px);
    else {
      const block = makeGradeBlock({ key0: k0, key1Delta: k1, key2Delta: k2, ramp, exposure: 1, precision: "f32" });
      const o = [0, 0, 0];
      for (let i = 0; i < px.length; i += 3) {
        block(x[i], x[i + 1], x[i + 2], o);
        got[i] = o[0] * 255;
        got[i + 1] = o[1] * 255;
        got[i + 2] = o[2] * 255;
      }
    }
    for (let i = 0; i < px.length; i++) {
      const d = Math.abs(got[i] - want[i]);
      total++;
      if (d) off++;
      worst = Math.max(worst, d);
    }
  }
  t.diagnostic(`${g.cases.length} cases, ${off}/${total} channels off by up to ${worst}, key error ${keyErr.toExponential(2)}`);
  assert.ok(keyErr <= 1e-6, `keys differ by ${keyErr}`);
  // The tone-map constants here are the rounded Narkowicz set (2.51, 0.03, 2.43, 0.59, 0.14);
  // a reference built from differently rounded constants can move a few channels by one step.
  assert.ok(worst <= 1, `worst ${worst}`);
  assert.ok(off / total <= 1e-3, `${off} of ${total} channels differ`);
});
