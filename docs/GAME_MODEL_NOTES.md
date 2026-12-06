# Preview model notes

The live preview aims to follow Call of Duty: Mobile's Graphic Style colour filter as closely as a static screenshot allows. Findings are from the owner's private research on CODM version 1.0.60, written here as maths only.

The share-code codec is unchanged: 22 integers, units ×1000, brightness centred on 0, saturation centred on 1000, Range falloff = handle + 100.

## What the preview does

Controlled by `USE_GAME_KEY_MODEL` (default `true`), `PIXEL_TRANSFER` (default `"aces"`) and `DISPLAY_ENCODE` (default `"game"`) in `src/lib/codm.ts`. The GPU path in `src/lib/gpuGrade.ts` reads the same values from `gradeUniforms`. Flip `USE_GAME_KEY_MODEL` to restore the earlier screenshot-fitted key curves; set `PIXEL_TRANSFER` to `"reinhard-hdr"` to compare against the earlier Reinhard tone-map fit.

### Colour keys

For each of Simple, Shadows, Midtones and Highlights:

- **Hue** is a plain colour wheel with eight swatches 45° apart. The colour is `HSV(hue, tint, 1)` — at tint 100, Orange is `(1, 0.75, 0)`.
- **Tint** is linear (tint 25 is a weight of 0.25). There is no `^1.5` curve.
- **Brightness** is a single gain `1 + lerp(−1, 1, slider)`: 0× at 0, 1× at 50, 2× at 100, the same for every group.
- **Saturation** is `2 × slider` (0 at 0, 1 at 50, 2 at 100).
- **Zone colour** (Shadows, Midtones, Highlights) is also scaled by that colour's own Rec.601 luma (`0.299R + 0.587G + 0.114B`), so a strong tint darkens as well as shifts. Simple is multiplied in without that darkening.
- Zone tint uses the fused HSV wheel; a hue outside sectors −1..6 (raw outside −166..1166) gives black. Zone brightness is clamped to [−1, 1] and saturation to [0, 2] before the fold.
- Simple saturation has no floor: a negative value (in-game test: −500) gives a negative factor, which inverts colour around luma instead of greying it.
- Simple is then folded into each zone: RGB is multiplied, and saturations add around the neutral 1 (`zone + simple − 1`) with no clamp afterwards, so both at 100 give 3 and both at 0 give −1.
- **White balance:** every zone key is also multiplied by the master-temperature white balance (`rgb / Rec.601(rgb)` of the 6500 K colour, about `1.036, 0.978, 1.019`). Every shipped look uses 6500 K, so the reset code is not an identity in the game.
- **Range repair:** each Range value is clamped to 0–5 (raw / 1000), then walked left to right; a value not above the previous one becomes that value + 0.01 (including the midtone pair). No clamp after the repair.
- Key maths runs in float32 (`Math.fround` at each step); the keys match the reference model within 1 ULP.

**Preview baseline (assumption).** Screenshots were already rendered by the game with the neutral code, so they already carry the 6500 K white balance. The preview applies each key relative to the neutral code's key (`rgb / neutral rgb`; saturation and ramps unchanged), so the default code leaves every byte from 4 up unchanged. It is not skipped: the game runs every pixel through the tone map, whose floor lifts bytes 0–3 to 4, and the preview does the same. Absolute keys stay exported for parity tests. `SOURCE_BASELINE` in `src/lib/codm.ts` switches this (`"neutral"` or `"none"` for absolute keys); CPU and GPU both read the same plan.

There is no lookup table on this path.

### Per-pixel grade

The three folded zone keys are interpolated with two linear ramps, not applied as four sequential passes. The grade runs on scene-linear light *before* exposure. For a pixel `c` of scene light and a scene exposure `E`:

1. Luma is Rec.709 on that pre-exposure light: `L = dot(c, (0.2125, 0.7154, 0.0721))`.
2. Two ramps are read from that luma: `w1 = saturate(L·x + y)` between the shadows handle and its falloff, `w2 = saturate(L·z + w)` between the highlights handle and its falloff. The default range (30 / 300 / 1000 / 1500) gives ramps `(≈3.704, −0.111, 2, −2)`: Shadows fade into Midtones over luma 0.03–0.30, Midtones into Highlights over 1.0–1.5.
3. The key is `key0 + Δ1·w1 + Δ2·w2`, with `key0` = shadows, `Δ1` = midtones − shadows, `Δ2` = highlights − midtones.
4. Saturation and colour together: `c' = (c·s − (L·s − L)) · key.rgb`, with `s = key.w`. This is `lerp(L, c, s) · key.rgb` written the way it is evaluated.
5. Exposure: `c' × max(E, 0)`.
6. Tone map and encode (next section).

#### Scene exposure

A screenshot was rendered at its own exposure, so the decode in the next section gives `E·c`, not `c`. The preview therefore divides by `E` before step 1 and multiplies by `E` again in step 5:

```
c = decode(display) / E        →  grade (steps 1–4)  →  × max(E, 0)  →  tone map, encode
```

With a neutral key (`key.rgb = 1`, `s = 1`) this is `decode(display)` again, so the reset code keeps every byte from 4 up at any `E` (bytes 0–3 come back as 4). `E` only changes the result through the luma ramps (and saturation, which reads `L`): a larger `E` moves a pixel towards Shadows. A key with no ramp difference and `s = 1` commutes with `E`.

**Exposure is automatic in the game, not a setting.** There is no exposure option for players: the game picks it from the map and the light in the scene. `E` is therefore not part of a share code, and the site does not offer it as a game option. `gradePlan`, `applyGrade` and `gradeUniforms` take `{ exposure }` (default `DEFAULT_EXPOSURE = 1`; it must be finite and above 0), and the WebGL `render` takes the same option for both sides of the compare wipe. Fitted on real screenshots, `E` comes out between about 1.05 and 1.52 (median about 1.4), so a still is not usually at exposure 1.

#### Estimating `E` from a screenshot

`src/lib/exposureEstimate.ts` reads `E` from the pixel values of a lossless screenshot taken with the neutral filter.

The game's scene buffer stores each channel as a small unsigned float with a 5-bit exponent (bias 15): red and green have a 6-bit mantissa, blue a 5-bit one. So a channel can only hold a fixed set of values `c`, about 2,000 for red and green and 1,000 for blue. Each displayed byte is

```
byte = floor(encode(max(ACES(c · E), 1e-4)) · 255 + 0.5),   encode(y) = exp2(log2(y) · float32(0.4545))
```

with the Narkowicz ACES constants above. Through the midtones (blue bytes about 48 to 224, red and green about 104 to 170) the curve spends more bytes per octave of light than the lattice has values, so some bytes cannot occur at a given `E`, and which ones depends on `E`. A lossless screenshot only contains bytes that are reachable at its own exposure.

The estimator:

1. Builds a byte histogram per channel (never per pixel), and keeps the distinct bytes from 4 to 249. Bytes 3 and below (the floor; `c = 0` gives byte 4) and 250 and above (the shoulder) are dropped.
2. Weights each byte by the share of exposures at which it is unreachable, so a byte that is reachable almost everywhere counts for little.
3. Scores each candidate `E` as the weighted share of observed bytes that some lattice value reaches at that `E`. Scene values are sorted, so one walk over them against the 255 byte thresholds gives every reachable byte.
4. The reachable set is exactly periodic under `E ↦ 2E` (the lattice is self-similar), so `E` is only identifiable modulo ×2. The search covers one octave on a log grid at 1/512 octave, then refines around the best peaks at 1/32768 and takes the middle of the best plateau.
5. Picks the octave with a prior: a Gaussian in `log2 E` centred on 1.4, which keeps the result in about 0.99 to 1.98 and favours 1.0 to 1.6.
6. Returns `{ E, confidence, margin }`, where `margin` is the best score minus the median score over the grid. A lossless frame scores 1 at its own exposure and about 0.7 to 0.8 at most others (synthetic test frames). A lossy image (JPEG, WebP, or a PNG made from one) fills every byte and scores about the same everywhere; if the margin is below 0.12, the best score is below 0.9, or there are too few informative bytes, the result is `E = 1.4` with `confidence: "prior"`. JPEG and WebP files skip the read and get the prior directly.

The estimate reads the file at its own size with no colour conversion, because scaling or colour-managing the pixels blends bytes and erases the structure. It runs in about 20 to 40 ms in Node on the test frames, after a one-off table build. The preview uses it for every uploaded or screen-test screenshot; the built-in sample scenes are compressed, so they use 1.4. The visitor can still override it in the preview ("Screenshot brightness"), which is labelled as preview-only.

#### Arithmetic precision

On device the grade uniforms and intermediates are evaluated at half precision. The CPU grade block takes `precision`:

- `"f32"` (default): every intermediate is rounded to float32, one operation at a time (no fused multiply-add), uniforms and constants included.
- `"f16"`: the same, rounded to IEEE binary16 with round-to-nearest-even (`f16round`; it uses `Math.f16round` when the runtime has it, otherwise a hand-written rounding that goes straight from the double with no float32 step). Results move by a few 8-bit steps at most. It is several times slower, so it is for comparison, not the live preview.

The WebGL path runs at whatever float precision the browser gives the fragment shader (normally float32) and ignores `precision`.

### Tone map, and static screenshots

The game's display path after the grade is:

1. Clamp from above at the white point, `min(x, 50.001 + 0.001)` with the sum taken in float32 (about 50.002). No lower clamp.
2. Narkowicz ACES, `y = x(ax+b) / (x(cx+d)+e)` with `(a, b, c, d, e) = (2.51, 0.03, 2.43, 0.59, 0.14)`.
3. Floor: `max(y, 1e-4)`.
4. Encode: `exp2(log2(y) · g)` with `g = float32(0.4545) = 0.45449999…`. That is not `1/2.2 = 0.45454545…`; the two differ by about 1e-4 relative, enough to move some 8-bit values by one step.

`PIXEL_TRANSFER = "aces"` (the default) takes a static screenshot into linear light and back as:

1. Undo the display encode exactly: `lin = display ^ (1/g)`, with `g` the same float32 constant (`DISPLAY_ENCODE = "game"`; `"gamma-2.2"` restores the earlier `^2.2` / `^(1/2.2)` pair).
2. Invert the standard Narkowicz ACES tone map, `y = x(ax+b) / (x(cx+d)+e)` with `(a, b, c, d, e) = (2.51, 0.03, 2.43, 0.59, 0.14)`. The inverse is the unique non-negative root of that quadratic (with these coefficients, the minus root; the plus root is negative and must not be used). Inputs at or below `1e-4` have no unique inverse and map to 0, because the forward curve floors at `1e-4` before gamma encode. Display white inverts to a finite scene-linear value of about 7.24.
3. Divide by `E`, run the grade above, multiply by `max(E, 0)`.
4. Apply the display path above.

Those ACES coefficients, the floor, and the inverse root are also named hooks (`ACES_A`…`ACES_E`, `ACES_FLOOR`) so a later finding can retune them without touching the codec. The earlier Reinhard path (`v = l/(1−l)` after gamma) remains selectable via `PIXEL_TRANSFER = "reinhard-hdr"`.

The site previews on static, already tone-mapped LDR screenshots, so this inverse is the practical way to recover a working linear range. It is exact on midtones for this curve, but ACES is many-to-one near and above its white point, so pre-tone-map highlights cannot be recovered uniquely. After the inverse, display values around 0.91 and up already map to scene-linear luma ≥ 1, so the default Highlights ramp *can* affect near-white regions of a still; that is expected, and it will still not match bloomed in-game highlights pixel-for-pixel.

The default code is not special-cased. Every pixel goes through the tone map, so bytes 0–3 come out as 4 and bytes 4–255 come back unchanged, on the CPU and in the WebGL shader; `grade.test.ts`, `gradeBlock.test.ts` and `gpuShader.test.ts` pin this.

### What the preview leaves out

- **Quality tier.** Higher graphics tiers grade in HDR with a multi-pass tone map, lower tiers in one LDR pass. Some night modes cap the tier, so they always take the lower path. The preview models one path.
- **Battle Royale zones.** Some BR areas blend the frame into a different grade towards the edge of the zone (over the outer 30% of its radius), so the same code can look different in places on the BR map.
- **Damage overlay.** The red full-screen effect lerps the active grade towards a fixed red, on all four keys, by its intensity. It is not part of a code.
- **Exposure changes over time.** The game's automatic exposure follows the scene, and can change at round reset and after some scorestreaks, which changes overall brightness without changing the code. The preview uses one exposure per screenshot.

## What this replaced

The earlier preview applied four sequential zone passes and read band weights on display luma, with a Reinhard undo and several fitted constants (Rec.709 as `0.2126/0.7152/0.0722` in places, a `^1.5` tint curve, a 1.75 saturation cap, 2.4 / 3.3 brightness tops, smoothstep ramps, gamma-mapped handles). Those constants were absorbing the composition error and the missing tone map; they are still in this file behind `USE_GAME_KEY_MODEL = false` so the change is reversible, but they should not be re-tuned until this model is compared to in-game screenshots.

## Agreements that did not need a code change

The codec already had the right units, the handle + 100 falloff, and the Apex (Cranked) decoding.

## Reverting

- Keys: set `USE_GAME_KEY_MODEL` to `false`.
- Tone map only: set `PIXEL_TRANSFER` to `"reinhard-hdr"`.
- Display encode only: set `DISPLAY_ENCODE` to `"gamma-2.2"`.
- Exposure: the grade's default is `{ exposure: 1 }`; in the preview, set Screenshot brightness to 1.00 under Adjust.

## Golden vectors

`src/lib/gradeBlock.test.ts` checks the float32 grade block against `src/lib/uberGolden.json` when that file is present, and skips otherwise (`UBER_GOLDEN=<path>` points it at another file). The fixture is numbers only: `inputs` is base64 of N 8-bit RGB triples; each case has a share `code`, `keys` = `[key0, Δ1, Δ2, ramp]` as float32 values, and `out`, base64 of the N expected triples. The expected path is: decode each byte (exact inverse encode, then inverse ACES), divide by the reset code's absolute key colour (its white balance), round to float32, run the block at `E = 1` in float32, and store with `Uint8ClampedArray` rounding (ties to even). The test also checks that each code packs to the fixture's keys bit for bit (`keyParity.json` is held to the same standard). It allows a few channels to differ by one step, because the reference may round the tone-map constants differently from the textbook five.

The GPU shader follows both flags through `gradeUniforms`. Update the oracle in `src/lib/grade.test.ts` only if you change the grade maths itself.
