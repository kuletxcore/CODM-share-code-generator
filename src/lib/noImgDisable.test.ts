import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// Plain images go through PlainImg, whose lint rule is switched off once in
// eslint.config.mjs. A suppression comment for that rule anywhere else means a
// new copy of the workaround, so it fails here.
const ROOT = new URL("..", import.meta.url).pathname;
const RULE = "no-img-element";

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

test("no source file suppresses the img lint rule; use PlainImg", () => {
  const offenders = sources(ROOT).flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => /eslint-disable/.test(line) && line.includes(RULE))
      .map(({ n }) => `${file.slice(ROOT.length)}:${n}`),
  );
  assert.deepEqual(offenders, [], "use <PlainImg> instead of <img> with a disable comment");
});
