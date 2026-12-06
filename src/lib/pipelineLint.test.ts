/*
 * The pipeline guard (pipelineLint.ts): the real pipeline files pass, and the two
 * textbook shortcuts it exists to stop are caught in samples written to fail.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PIPELINE_FILES, findPipelineViolations, stripComments } from "./pipelineLint.ts";

const read = (f: string) => readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
const rules = (src: string) => findPipelineViolations(src).map((v) => v.rule);

test("the pipeline files have no textbook ACES constants and no pow() display encode", () => {
  for (const f of PIPELINE_FILES) {
    const bad = findPipelineViolations(read(f));
    assert.deepEqual(bad, [], `${f}: ${bad.map((v) => `${v.rule} at line ${v.line}: ${v.text}`).join("; ")}`);
  }
});

test("the scan still sees the real code (comment stripping did not swallow it)", () => {
  const codm = stripComments(read("codm.ts"));
  assert.match(codm, /const ACES_A = acesCoef\(2\.51\)/);
  assert.match(codm, /2 \*\* \(Math\.log2\(y\) \* INV_DISPLAY_GAMMA\)/);
  assert.match(stripComments(read("gpuShader.ts")), /exp2\(log2\(/);
  assert.equal(stripComments(read("codm.ts")).length, read("codm.ts").length);
});

test("textbook Narkowicz constants used as the tone map are caught", () => {
  const js = "const y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);";
  assert.ok(rules(js).includes("textbook-aces"));
  const glsl = "vec3 aces(vec3 x){ return (x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14); }";
  assert.ok(rules(glsl).includes("textbook-aces"));
  const named = "const A = 2.51, B = 0.03, C = 2.43, D = 0.59, E = 0.14;";
  assert.ok(rules(named).includes("textbook-aces"));
  assert.ok(rules("const a = 2.51;").includes("textbook-aces"));
  assert.ok(rules("float c = 2.43f;").includes("textbook-aces"));
  assert.ok(rules("const c = 2.430;").includes("textbook-aces"));
  assert.ok(rules("const s = [0.03, 0.59, 0.14];").includes("textbook-aces"));
});

test("the derived coefficients, other uses of these numbers, and comments are fine", () => {
  const derived = [
    "const ACES_E = 0.14;",
    "const ACES_A = acesCoef(2.51);",
    "const ACES_B = acesCoef(0.03);",
    "const ACES_C = acesCoef(2.43);",
    "const ACES_D = acesCoef(0.59);",
  ].join("\n");
  assert.deepEqual(rules(derived), []);
  assert.deepEqual(rules("// Narkowicz: (2.51, 0.03, 2.43, 0.59, 0.14)\n/* 2.51 */ const x = 1;"), []);
  assert.deepEqual(rules("const stops = [0.59, 1, 0]; const sat = 0.14; const k = 12.51;"), []);
  assert.deepEqual(rules('const note = "a url // with slashes"; const e = 0.14;'), []);
});

test("pow() or ** with the display-gamma inverse is caught, in JS and GLSL", () => {
  const bad = [
    "const v = Math.pow(y, 1 / 2.2);",
    "const v = Math.pow(y, 1.0 / 2.2);",
    "const v = y ** (1 / 2.2);",
    "const v = y ** 0.4545;",
    "const v = y ** Math.fround(0.4545);",
    "const v = y ** INV_DISPLAY_GAMMA;",
    "const v = Math.pow(clamp(y, 0, 1), INV_DISPLAY_GAMMA);",
    "vec3 o = pow(y, vec3(1.0/2.2));",
    "vec3 o = pow(max(y, vec3(0.0)), vec3(0.4545));",
    "float o = pow(y, 0.4545f);",
    "vec3 o = pow(y, vec3(uInvGamma));",
    "vec3 o = pow(y, vec3(0.45454545));",
  ];
  for (const s of bad) assert.ok(rules(s).includes("pow-display-encode"), s);
});

test("log2/exp2 encode and unrelated pow() calls are fine", () => {
  const ok = [
    "return y > 0 ? 2 ** (Math.log2(y) * INV_DISPLAY_GAMMA) : 0;",
    "return R(2 ** R(R(Math.log2(y)) * inv));",
    "return exp2(log2(max(y, vec3(1e-30))) * uInvGamma);",
    "const lin = clamp(x, 0, 1) ** DISPLAY_GAMMA;",
    "vec3 y = pow(clamp(srgb, 0.0, 1.0), vec3(uGamma));",
    "const t = 1 - (1 - full) * clamp(tint / 100, 0, 1) ** 0.85;",
    "const x = a ** (1 / LEGACY_GAMMA);",
    "const INV = Math.fround(0.4545);",
    "const INV = DISPLAY_ENCODE === 'game' ? Math.fround(0.4545) : 1 / 2.2;",
    "// pow(y, 1/2.2) was the old encode\nconst z = 1;",
  ];
  for (const s of ok) assert.deepEqual(rules(s), [], s);
});
