/*
 * Automatic scene-exposure estimate for a screenshot taken on the neutral filter.
 *
 * Exposure is not a player setting in the game: it is automatic, set by the
 * map and the light in the scene. The preview still needs it, because the
 * grade's luma ramps read light before exposure. This recovers it from the
 * screenshot's own pixel values.
 *
 * Why it works: the game's scene buffer stores each channel as a small
 * unsigned float (red and green: 6-bit mantissa, 5-bit exponent; blue: 5-bit
 * mantissa, 5-bit exponent). Every displayed byte therefore comes from one of a
 * few thousand scene values c, put through
 *
 *   x = c·E → Narkowicz ACES → max(·, 1e-4) → exp2(log2(y)·float32(0.4545)) → floor(v·255 + 0.5)
 *
 * In the midtones blue has fewer lattice values per octave than there are bytes,
 * so some bytes cannot occur at a given E, and which ones depends on E. A
 * lossless screenshot only shows bytes that are reachable at its own E.
 *
 * The lattice is self-similar under ×2, so E is only identifiable modulo a
 * factor of 2; a prior centred on 1.4 picks the octave. Lossy images (JPEG,
 * WebP, or a PNG that was compressed before) fill every byte, show no lattice
 * structure, and get the prior's centre.
 *
 * Works on per-channel byte histograms, never per pixel.
 */

/** Median of exposures fitted on real screenshots so far (about 1.05 to 1.52). */
export const TYPICAL_EXPOSURE = 1.4;
export const EXPOSURE_MIN = 0.5;
export const EXPOSURE_MAX = 2;

export type ExposureEstimate = {
  /** Scene exposure the screenshot was rendered at. */
  E: number;
  /** "lattice": read from the pixel values; "prior": the typical value, because the image carries no lattice structure. */
  confidence: "lattice" | "prior";
  /** Best score minus the median score over the search grid (0 to 1). Small means no structure. */
  margin: number;
};

/** One histogram of 256 byte counts per channel, R, G, B. */
export type ChannelHistograms = [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>];

// Display chain, as the game evaluates it after exposure.
const ACES = [2.51, 0.03, 2.43, 0.59, 0.14] as const;
const FLOOR = 1e-4;
const ENCODE = Math.fround(0.4545);
// Bytes at the floor and in the shoulder carry no exposure information.
const LOW_BYTE = 3;
const HIGH_BYTE = 250;

/** The byte a scene value x (after exposure) is displayed as. */
export function displayByte(x: number): number {
  const [a, b, c, d, e] = ACES;
  const v = x > 0 ? x : 0;
  const y = Math.max((v * (a * v + b)) / (v * (c * v + d) + e), FLOOR);
  // ACES tops out a little above 1, so the stored byte saturates
  return Math.min(255, Math.floor(2 ** (Math.log2(y) * ENCODE) * 255 + 0.5));
}

/** Every finite non-negative value of an unsigned float with `mant` mantissa bits and a 5-bit exponent (bias 15). */
export function latticeValues(mant: number): Float64Array {
  const n = 1 << mant;
  const out = new Float64Array(31 * n);
  let k = 0;
  for (let m = 0; m < n; m++) out[k++] = (m / n) * 2 ** -14; // subnormals, including 0
  for (let ex = 1; ex <= 30; ex++) for (let m = 0; m < n; m++) out[k++] = (1 + m / n) * 2 ** (ex - 15);
  return out;
}

let cache: { thresholds: Float64Array; rg: Float64Array; b: Float64Array } | null = null;
function tables() {
  if (cache) return cache;
  // thresholds[k] = smallest x displayed as byte ≥ k + 1. The chain is monotone, so bisect.
  const top = displayByte(1e6);
  const thresholds = new Float64Array(255).fill(Infinity);
  for (let k = 0; k < 255; k++) {
    const want = k + 1;
    if (want > top) break;
    if (displayByte(0) >= want) {
      thresholds[k] = 0;
      continue;
    }
    let lo = 0;
    let hi = 1e6;
    for (let i = 0; i < 200 && hi - lo > hi * 1e-15; i++) {
      const mid = (lo + hi) / 2;
      if (displayByte(mid) >= want) hi = mid;
      else lo = mid;
    }
    thresholds[k] = hi;
  }
  cache = { thresholds, rg: latticeValues(6), b: latticeValues(5) };
  return cache;
}

/** Marks in `out` (length 256) every byte some lattice value reaches at exposure E. */
export function reachableBytes(lattice: Float64Array, E: number, out: Uint8Array = new Uint8Array(256)): Uint8Array {
  const { thresholds } = tables();
  out.fill(0);
  let byte = 0;
  // lattice is ascending, so the byte only moves up: one walk, no per-value search
  for (let i = 0; i < lattice.length; i++) {
    const x = lattice[i] * E;
    while (byte < 255 && thresholds[byte] <= x) byte++;
    out[byte] = 1;
  }
  return out;
}

// The score is exactly periodic under E ↦ 2E, so one octave, log2 E in [0, 1),
// is searched at 1/512 octave, then at 1/32768 around the best peaks.
const COARSE_STEPS = 512;
const FINE_DIV = 64;
// Below this margin, or with too little information, the histogram shows no lattice.
const MIN_MARGIN = 0.12;
const MIN_BEST = 0.9;
const MIN_WEIGHT = 3;
// Peaks refined; the true one is always among the highest.
const MAX_PEAKS = 8;
// The prior: Gaussian in log2 E around log2 1.4. It only picks the octave.
const PRIOR_SIGMA = 0.35;

type Search = { grid: number[]; rg: Float64Array; b: Float64Array; weight: Float64Array[] };
let search: Search | null = null;
function searchTables(): Search {
  if (search) return search;
  const { thresholds, rg: rgAll, b: bAll } = tables();
  // Only scene values that can land on a scored byte at some searched exposure
  // (log2 E within [-1, 2), the octave and the refinement around it) matter.
  const lo = thresholds[LOW_BYTE] / 4;
  const hi = thresholds[HIGH_BYTE - 1];
  const rg = rgAll.filter((c) => c >= lo && c <= hi);
  const b = bAll.filter((c) => c >= lo && c <= hi);
  const grid: number[] = [];
  for (let i = 0; i < COARSE_STEPS; i++) grid.push(2 ** (i / COARSE_STEPS));
  // A byte's weight is the share of exposures at which it cannot occur: a byte
  // reachable at every exposure says nothing, one that is rarely reachable
  // says a lot when it shows up.
  const reach = new Uint8Array(256);
  const weightOf = (lattice: Float64Array) => {
    const hits = new Float64Array(256);
    for (const E of grid) {
      reachableBytes(lattice, E, reach);
      for (let k = 0; k < 256; k++) hits[k] += reach[k];
    }
    const w = new Float64Array(256);
    for (let k = LOW_BYTE + 1; k < HIGH_BYTE; k++) w[k] = 1 - hits[k] / grid.length;
    return w;
  };
  const rgWeight = weightOf(rg);
  search = { grid, rg, b, weight: [rgWeight, rgWeight, weightOf(b)] };
  return search;
}

const logPrior = (E: number) => -0.5 * (Math.log2(E / TYPICAL_EXPOSURE) / PRIOR_SIGMA) ** 2;

/**
 * Estimate the scene exposure of a lossless, neutral-filter screenshot from its
 * per-channel byte histograms.
 *
 * Score(E) = Σ w_k·[byte k reachable at E] / Σ w_k over the distinct bytes k
 * the image shows in 4..249, with w_k the share of exposures at which byte k
 * is unreachable. A lossless frame scores 1 at its own exposure; a lossy one
 * scores about the same everywhere.
 */
export function estimateExposure(hist: ChannelHistograms): ExposureEstimate {
  const { grid, rg, b, weight } = searchTables();
  const bytes: number[][] = [[], [], []];
  let total = 0;
  for (let ch = 0; ch < 3; ch++) {
    for (let k = LOW_BYTE + 1; k < HIGH_BYTE; k++) {
      if (hist[ch][k] > 0 && weight[ch][k] > 0) {
        bytes[ch].push(k);
        total += weight[ch][k];
      }
    }
  }
  if (total < MIN_WEIGHT) return priorEstimate();

  const rgReach = new Uint8Array(256);
  const bReach = new Uint8Array(256);
  const [wr, wg, wb] = weight;
  const score = (E: number) => {
    reachableBytes(rg, E, rgReach);
    reachableBytes(b, E, bReach);
    let hit = 0;
    for (const k of bytes[0]) hit += rgReach[k] * wr[k];
    for (const k of bytes[1]) hit += rgReach[k] * wg[k];
    for (const k of bytes[2]) hit += bReach[k] * wb[k];
    return hit / total;
  };

  const coarse = grid.map(score);
  const sorted = [...coarse].sort((p, q) => p - q);
  const median = sorted[sorted.length >> 1];
  const n = grid.length;

  // Refine around the highest local maxima (the grid wraps around the octave).
  const peaks: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = coarse[i];
    if (coarse[(i + n - 1) % n] > s || coarse[(i + 1) % n] > s) continue;
    peaks.push(i);
  }
  peaks.sort((p, q) => coarse[q] - coarse[p]);
  const step = 1 / COARSE_STEPS;
  let top = -1;
  let topLog2 = 0;
  for (const i of peaks.slice(0, MAX_PEAKS)) {
    const l2 = i * step;
    let best = -1;
    let runStart = 0;
    let runEnd = 0;
    let inRun = false;
    for (let j = -FINE_DIV; j <= FINE_DIV; j++) {
      const t = l2 + (j * step) / FINE_DIV;
      const fs = score(2 ** t);
      if (fs > best + 1e-12) {
        best = fs;
        runStart = runEnd = t;
        inRun = true;
      } else if (inRun && Math.abs(fs - best) <= 1e-12) {
        runEnd = t;
      } else {
        inRun = false;
      }
    }
    if (best > top + 1e-12) {
      top = best;
      // the middle of the best plateau: every exposure in it explains the bytes equally
      topLog2 = (runStart + runEnd) / 2;
    }
  }
  const margin = top - median;
  if (margin < MIN_MARGIN || top < MIN_BEST) return { ...priorEstimate(), margin };

  // E, E/2 and 2E score the same; the prior picks the octave inside [0.5, 2].
  const base = 2 ** (topLog2 - Math.floor(topLog2));
  let E = base;
  for (const c of [base / 2, base, base * 2]) {
    if (c < EXPOSURE_MIN - 1e-9 || c > EXPOSURE_MAX + 1e-9) continue;
    if (logPrior(c) > logPrior(E)) E = c;
  }
  return { E, confidence: "lattice", margin };
}

/** Per-channel byte histograms of RGBA pixels, skipping fully transparent ones. */
export function histograms(data: ArrayLike<number>): ChannelHistograms {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    r[data[i]]++;
    g[data[i + 1]]++;
    b[data[i + 2]]++;
  }
  return [r, g, b];
}

/** The estimate for a lossy image: the typical exposure, read from nothing. */
export const priorEstimate = (): ExposureEstimate => ({ E: TYPICAL_EXPOSURE, confidence: "prior", margin: 0 });

/** Formats lossy by design; their bytes never keep the lattice. */
export const isLossyType = (mime: string) => /^image\/(jpeg|jpg|pjpeg|webp|avif|heic|heif)$/i.test(mime);
