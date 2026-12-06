import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// The white-balance pivot is one number with one name. A second bare copy can
// drift from it without any test noticing, so only its definition may spell it.
const ROOT = new URL("..", import.meta.url).pathname;
const PIVOT = /\b6500\b/;
const DEFINITION = /export const MASTER_TEMPERATURE = 6500;/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

const withoutComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

test("the white-balance pivot is only spelled out in MASTER_TEMPERATURE", () => {
  const offenders = sources(ROOT).flatMap((file) =>
    withoutComments(readFileSync(file, "utf8"))
      .split("\n")
      .filter((line) => PIVOT.test(line) && !DEFINITION.test(line))
      .map((line) => `${file.slice(ROOT.length)}: ${line.trim()}`),
  );
  assert.deepEqual(offenders, [], "use MASTER_TEMPERATURE instead of a bare 6500");
});
