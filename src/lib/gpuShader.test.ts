/**
 * The WebGL grade (gpuShader.ts, used by gpuGrade.ts) against the golden
 * vectors, run on a real WebGL implementation: headless Chromium through
 * Playwright. Skipped when Playwright or its browser is not installed.
 *
 * The test shader is FRAG_LIB (the preview's precision header, uniforms and
 * grade functions, unchanged) plus a main() that feeds gradeBlock() the
 * golden scene-linear inputs from a float texture and writes the result to a
 * float framebuffer, so the bytes are quantised here exactly as the
 * reference does. Constants come from gradeUniforms(), as the preview
 * uploads them; keys, ramps and exposure come from each golden case.
 *
 * Run with `npm test`. `npm run test:webgl` (REQUIRE_WEBGL=1) needs Playwright and
 * a launchable Chromium and fails instead of skipping; CI uses it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { defaultSettings, gradeUniforms } from "./codm.ts";
import { FRAG, FRAG_LIB, VERT } from "./gpuShader.ts";

const GOLDEN = process.env.UBER_GOLDEN ?? new URL("./uberGolden.json", import.meta.url).pathname;

type Golden = {
  inputs: number[][];
  cases: { name: string; keys: number[][]; exposure: number; precision: string; out: number[][] }[];
};

type Chromium = { launch: () => Promise<{ newPage: () => Promise<Page>; close: () => Promise<void> }> };
type Page = { evaluate: <R, A>(fn: (arg: A) => R | Promise<R>, arg: A) => Promise<R> };

function loadChromium(): Chromium | null {
  try {
    return (createRequire(import.meta.url)("playwright") as { chromium: Chromium }).chromium;
  } catch {
    return null;
  }
}

const TEST_MAIN = `
uniform sampler2D uIn;
void main(){
  vec3 v = texture2D(uIn, vUv).rgb;
  gl_FragColor = vec4(gradeBlock(v, uKey0, uKey1Delta, uKey2Delta, uRamp), 1.0);
}
`;

type PageArg = {
  vert: string;
  frag: string;
  fragTest: string;
  inputs: number[][];
  consts: { luma709: number[]; aces: number[]; acesE: number; acesFloor: number; acesWhite: number; invGamma: number };
  cases: { keys: number[][]; exposure: number }[];
};

/** Runs in the page: returns per case a flat [r, g, b, a, ...] float array, or an error string. */
function runInPage(a: PageArg): { error?: string; highp?: number[]; out?: number[][] } {
  const canvas = document.createElement("canvas");
  const n = a.inputs.length;
  canvas.width = n;
  canvas.height = 1;
  const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false });
  if (!gl) return { error: "no webgl" };
  const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)!;
  if (!gl.getExtension("OES_texture_float") || !gl.getExtension("WEBGL_color_buffer_float"))
    return { error: "no float textures or float render targets" };
  const build = (fragSrc: string) => {
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "compile");
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, a.vert));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fragSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
    return p;
  };
  let prog: WebGLProgram;
  try {
    build(a.frag); // the preview's own program must compile and link too
    prog = build(a.fragTest);
  } catch (e) {
    return { error: String(e) };
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const tex = (data: Float32Array | null) => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n, 1, 0, gl.RGBA, gl.FLOAT, data);
    return t;
  };
  const input = new Float32Array(n * 4);
  a.inputs.forEach((rgb, i) => input.set([rgb[0], rgb[1], rgb[2], 1], i * 4));
  const target = tex(null);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return { error: "float framebuffer incomplete" };
  gl.activeTexture(gl.TEXTURE0);
  tex(input);
  gl.viewport(0, 0, n, 1);

  const u = (name: string) => gl.getUniformLocation(prog, name);
  gl.uniform1i(u("uIn"), 0);
  gl.uniform3fv(u("uLuma709"), a.consts.luma709);
  gl.uniform4fv(u("uAces"), a.consts.aces);
  gl.uniform1f(u("uAcesE"), a.consts.acesE);
  gl.uniform1f(u("uAcesFloor"), a.consts.acesFloor);
  gl.uniform1f(u("uAcesWhite"), a.consts.acesWhite);
  gl.uniform1f(u("uInvGamma"), a.consts.invGamma);
  gl.uniform1f(u("uTransfer"), 0);
  const uKey0 = u("uKey0"),
    uKey1 = u("uKey1Delta"),
    uKey2 = u("uKey2Delta"),
    uRamp = u("uRamp"),
    uE = u("uExposure");
  const px = new Float32Array(n * 4);
  const out: number[][] = [];
  for (const c of a.cases) {
    gl.uniform4fv(uKey0, c.keys[0]);
    gl.uniform4fv(uKey1, c.keys[1]);
    gl.uniform4fv(uKey2, c.keys[2]);
    gl.uniform4fv(uRamp, c.keys[3]);
    gl.uniform1f(uE, c.exposure);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, n, 1, gl.RGBA, gl.FLOAT, px);
    out.push(Array.from(px));
  }
  return { highp: [hp.rangeMin, hp.rangeMax, hp.precision], out };
}

const chromium = loadChromium();
const mustRun = process.env.REQUIRE_WEBGL === "1";
const skip = mustRun ? false : !existsSync(GOLDEN) ? "no uberGolden.json" : !chromium ? "playwright not installed" : false;
/** Skips, unless the run must exercise WebGL, where a skip would hide a broken setup. */
const bail = (t: { skip: (m: string) => void }, why: string) => {
  assert.ok(!mustRun, `WebGL parity cannot run: ${why}`);
  t.skip(why);
};

test("golden vectors: the WebGL grade block matches the reference bytes", { skip }, async (t) => {
  assert.ok(!mustRun || (existsSync(GOLDEN) && chromium), "REQUIRE_WEBGL=1 needs uberGolden.json and the playwright package");
  const g = JSON.parse(readFileSync(GOLDEN, "utf8")) as Golden;
  // The preview shader runs at highp (binary32); the f16 cases model mediump and are the CPU test's job.
  const cases = g.cases.filter((c) => c.precision === "f32");
  assert.ok(cases.length > 0, "no f32 cases");
  const u = gradeUniforms(defaultSettings());
  let browser;
  try {
    browser = await chromium!.launch();
  } catch (e) {
    bail(t, `chromium did not launch: ${(e as Error).message.split("\n")[0]}`);
    return;
  }
  try {
    const page = await browser.newPage();
    const r = await page.evaluate(runInPage, {
      vert: VERT,
      frag: FRAG,
      fragTest: FRAG_LIB + TEST_MAIN,
      inputs: g.inputs,
      consts: {
        luma709: u.luma709,
        aces: u.aces,
        acesE: u.acesE,
        acesFloor: u.acesFloor,
        acesWhite: u.acesWhite,
        invGamma: u.invDisplayGamma,
      },
      cases: cases.map((c) => ({ keys: c.keys, exposure: c.exposure })),
    } satisfies PageArg);
    if (r.error === "no webgl" || r.error?.startsWith("no float")) {
      bail(t, r.error);
      return;
    }
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.highp![2] >= 23, `fragment highp has ${r.highp![2]} mantissa bits`);
    let total = 0,
      off = 0,
      worst = 0;
    cases.forEach((c, k) => {
      const px = r.out![k];
      c.out.forEach((want, n) => {
        for (let ch = 0; ch < 3; ch++) {
          const v = px[n * 4 + ch];
          const got = Number.isNaN(v) ? 0 : Math.floor(Math.min(Math.max(v, 0), 1) * 255 + 0.5);
          const d = Math.abs(got - want[ch]);
          total++;
          if (d) off++;
          worst = Math.max(worst, d);
        }
      });
    });
    t.diagnostic(`webgl f32: ${off}/${total} channels off, worst ${worst}`);
    // Looser than the CPU f32 test (gradeBlock.test.ts, exact): a GPU driver may fuse or
    // reorder operations. SwiftShader in headless Chromium gives 0 off today.
    assert.ok(worst <= 1, `worst ${worst}`);
    assert.ok(off / total <= 2e-3, `${off} of ${total} channels differ`);
  } finally {
    await browser.close();
  }
});

type PreviewArg = { vert: string; frag: string; u: Record<string, number | number[]>; bytes: number[]; w: number; h: number };

/** Runs in the page: draws the preview's own program over a byte texture and returns the 8-bit canvas pixels. */
function runPreview(a: PreviewArg): { error?: string; px?: number[] } {
  const canvas = document.createElement("canvas");
  canvas.width = a.w;
  canvas.height = a.h;
  const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) return { error: "no webgl" };
  const sh = (type: number, src: string) => {
    const x = gl.createShader(type)!;
    gl.shaderSource(x, src);
    gl.compileShader(x);
    if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) ?? "compile");
    return x;
  };
  const prog = gl.createProgram()!;
  try {
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, a.vert));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, a.frag));
  } catch (e) {
    return { error: String(e) };
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return { error: gl.getProgramInfoLog(prog) ?? "link" };
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, a.w, a.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(a.bytes));
  gl.viewport(0, 0, a.w, a.h);
  for (const [name, v] of Object.entries(a.u)) {
    const l = gl.getUniformLocation(prog, name);
    if (l === null) continue;
    if (typeof v === "number") gl.uniform1f(l, v);
    else if (name === "uSize") gl.uniform2fv(l, v);
    else if (v.length === 3 || name === "uTint") gl.uniform3fv(l, v);
    else gl.uniform4fv(l, v);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const px = new Uint8Array(a.w * a.h * 4);
  gl.readPixels(0, 0, a.w, a.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return { px: Array.from(px) };
}

test("the preview shader with the default code lifts bytes 0-3 to 4 and keeps 4..255, with no bypass", { skip }, async (t) => {
  const s = defaultSettings();
  const g = gradeUniforms(s);
  const w = 256,
    h = 3;
  // Row c puts the ramp on channel c, its reverse on the next and a scramble on the last.
  const bytes: number[] = [];
  for (let c = 0; c < h; c++)
    for (let v = 0; v < w; v++) {
      const px = [0, 0, 0, 255];
      px[c] = v;
      px[(c + 1) % 3] = 255 - v;
      px[(c + 2) % 3] = (v * 7) % 256;
      bytes.push(...px);
    }
  const u: PreviewArg["u"] = {
    uTex: 0,
    uBands: g.bands,
    uTint: g.tint,
    uP: g.params,
    uPin: 0,
    uSize: [w, h],
    uSplitX: 0,
    uLuma: g.luma,
    uSmooth: g.smooth,
    uGamma: g.displayGamma,
    uInvGamma: g.invDisplayGamma,
    uWhite: g.reinhardWhite,
    uGame: g.useGameModel,
    uKey0: g.key0,
    uKey1Delta: g.key1Delta,
    uKey2Delta: g.key2Delta,
    uRamp: g.ramp,
    uLuma709: g.luma709,
    uExposure: g.exposure,
    uTransfer: g.pixelTransfer,
    uAces: g.aces,
    uAcesE: g.acesE,
    uAcesFloor: g.acesFloor,
    uAcesWhite: g.acesWhite,
  };
  let browser;
  try {
    browser = await chromium!.launch();
  } catch (e) {
    bail(t, `chromium did not launch: ${(e as Error).message.split("\n")[0]}`);
    return;
  }
  try {
    const page = await browser.newPage();
    const r = await page.evaluate(runPreview, { vert: VERT, frag: FRAG, u, bytes, w, h } satisfies PreviewArg);
    if (r.error === "no webgl") {
      bail(t, r.error);
      return;
    }
    assert.equal(r.error, undefined, r.error);
    let off = 0,
      worst = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (i % 4 === 3) continue;
      const d = Math.abs(r.px![i] - Math.max(bytes[i], 4));
      if (d) off++;
      worst = Math.max(worst, d);
    }
    t.diagnostic(`preview shader, default code: ${off} channels off, worst ${worst}`);
    for (let v = 0; v < 4; v++) assert.equal(r.px![v * 4 + 0], 4, `byte ${v} on the first channel of row 0`);
    assert.equal(off, 0, `${off} channels differ from max(byte, 4), worst ${worst}`);
  } finally {
    await browser.close();
  }
});
