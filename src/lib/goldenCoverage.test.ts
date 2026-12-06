/*
 * The golden file itself: the checks that read it (gradeBlock.test.ts on the CPU,
 * gpuShader.test.ts on WebGL) skip quietly when it is missing, and a truncated
 * file would still pass them. This pins its shape so that cannot go unnoticed.
 * With GOLDEN_STRICT=1 (the CI golden job) a missing file is a failure, not a skip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { decode } from "./codm.ts";

const GOLDEN = process.env.UBER_GOLDEN ?? new URL("./uberGolden.json", import.meta.url).pathname;
const strict = process.env.GOLDEN_STRICT === "1";

const EXPECT = { inputs: 128, codes: 134, precisions: ["f16", "f16-highp-input", "f32"] };

test("golden file: 134 codes x 128 inputs at all three precisions", { skip: !strict && !existsSync(GOLDEN) && "no uberGolden.json" }, (t) => {
  assert.ok(existsSync(GOLDEN), `golden file missing: ${GOLDEN}`);
  const g = JSON.parse(readFileSync(GOLDEN, "utf8")) as {
    inputs: number[][];
    cases: { name: string; code: string; precision: string; out: number[][] }[];
  };
  assert.equal(g.inputs.length, EXPECT.inputs);
  const codes = new Set(g.cases.map((c) => c.code));
  assert.equal(codes.size, EXPECT.codes);
  const per: Record<string, number> = {};
  for (const c of g.cases) {
    per[c.precision] = (per[c.precision] ?? 0) + 1;
    assert.equal(c.out.length, EXPECT.inputs, `${c.name}: ${c.out.length} outputs`);
    assert.ok(c.out.every((px) => px.length === 3), `${c.name}: output is not RGB`);
  }
  assert.deepEqual(Object.keys(per).sort(), EXPECT.precisions);
  const counts = Object.values(per);
  assert.ok(counts.every((n) => n === counts[0]), `uneven cases per precision: ${JSON.stringify(per)}`);
  for (const code of codes) assert.ok(decode(code), `a golden code does not decode: ${code}`);
  t.diagnostic(
    `${codes.size} codes x ${g.inputs.length} inputs; cases per precision ${JSON.stringify(per)}; ` +
      `channels per precision ${counts[0] * g.inputs.length * 3}`,
  );
});
