import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, encode, DEFAULT_CODE } from "./codm.ts";
import {
  briRaw, hueRaw, rangeEdgeRaw, satRaw, swatchCss, tintRaw, zoneBri, zoneHue, zoneLabels, zoneSat, zoneTint,
} from "./panel.ts";

const withField = (i: number, v: number) => {
  const f = DEFAULT_CODE.split("_").map(Number);
  f[i] = v;
  return f.join("_");
};
const GROUPS = ["global", "shadows", "midtones", "highlights"] as const;

  test("matches the game's raw values at known points", () => {
    assert.equal(hueRaw(1, 0), 125);
    assert.equal(hueRaw(0, 100), 125);
    assert.equal(hueRaw(7, 100), 1000);
    assert.equal(tintRaw(100), 1000);
    assert.equal(tintRaw(0), 10);
    assert.equal(briRaw(50), 0);
    assert.equal(briRaw(0), -1000);
    assert.equal(satRaw(50), 1000);
    assert.ok(rangeEdgeRaw(30) >= 129);
  });

  test("draws the swatches from HSVToRGB at full tint", () => {
    assert.equal(swatchCss(0), "rgb(255 0 0)");
    assert.equal(swatchCss(1), "rgb(255 191 0)");
    assert.equal(swatchCss(4), "rgb(0 255 255)");
  });

  // Every value a panel slider can write: code -> labels -> same slider -> same code.
  GROUPS.forEach((g, gi) => {
    const base = 6 + gi * 4;
    test(`round-trips every panel value in ${g}`, () => {
      const cases: [number, (z: ReturnType<typeof zoneLabels>) => Record<string, number>, number][] = [];
      for (let s = 0; s < 8; s++)
        for (let v = 0; v <= 100; v++) cases.push([0, (l) => ({ hue: zoneHue(l.swatch, l.hue) }), hueRaw(s, v)]);
      for (let v = 1; v <= 100; v++) cases.push([1, (l) => ({ tint: zoneTint(l.tint) }), tintRaw(v)]);
      for (let v = 0; v <= 100; v++) cases.push([2, (l) => ({ bri: zoneBri(l.bri) }), briRaw(v)]);
      for (let v = 0; v <= 100; v++) cases.push([3, (l) => ({ sat: zoneSat(l.sat) }), satRaw(v)]);
      for (const [off, apply, raw] of cases) {
        const code = withField(base + off, raw);
        const st = decode(code)!;
        assert.equal(encode(st), code);
        const z = st.zones[g];
        const again = { ...st, zones: { ...st.zones, [g]: { ...z, ...apply(zoneLabels(z)) } } };
        if (off !== 0) assert.equal(encode(again), code);
        else {
          // Hue labels round to nearest, as in game, so re-saving a shown label can
          // move a truncated raw by 1 (the game drifts the same way). Untouched, the
          // code stays exact (above).
          const r2 = Number(encode(again).split("_")[base]);
          assert.ok(Math.abs(r2 - raw) <= 1);
        }
      }
    });
  });

  test("round-trips every Range handle position", () => {
    for (let p = 0; p <= 1000; p++) {
      const f = DEFAULT_CODE.split("_").map(Number);
      f[2] = p; f[3] = rangeEdgeRaw(p); f[4] = 1000; f[5] = rangeEdgeRaw(1000);
      const code = f.join("_");
      assert.equal(encode(decode(code)!), code);
    }
  });
