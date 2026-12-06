/*
 * Guard for the colour pipeline's two easy-to-get-wrong spots. Both have a
 * plausible textbook form that looks right and is not what the grade does:
 *
 *   - Tone map: the textbook Narkowicz ACES constants (2.51, 0.03, 2.43, 0.59,
 *     0.14). The pipeline uses coefficients derived from them (see acesCoef in
 *     codm.ts), a few float32 steps away. The textbook set is only allowed as
 *     the input of acesCoef().
 *   - Display encode: exp2(log2(y) * 0.4545f). pow(y, 1/2.2) and pow(y, 0.4545)
 *     give different bytes, and so does any pow() with the inverse-gamma constant.
 *
 * Comments are ignored (they may describe the textbook values), so the scan sees
 * code only. This is a text check, not a parser: it is scoped to the pipeline
 * files in PIPELINE_FILES so other code can use whatever constants it needs.
 */

/** The files that implement the grade, relative to this directory. */
export const PIPELINE_FILES = ["codm.ts", "gpuShader.ts", "gpuGrade.ts", "screenPreview.ts", "exposureEstimate.ts"] as const;

export type Violation = { rule: "textbook-aces" | "pow-display-encode"; index: number; line: number; text: string };

/** Replaces // and block comments with spaces (newlines kept), leaving quoted strings alone. Template literals count as code: the GLSL lives in them. */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      for (; i < stop; i++) out += src[i] === "\n" ? "\n" : " ";
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const lineOf = (src: string, index: number) => src.slice(0, index).split("\n").length;

/** The text inside the parentheses that open at `open`, split on top-level commas. */
function callArgs(src: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") {
      depth--;
      if (depth === 0) {
        args.push(src.slice(from, i));
        return args;
      }
    } else if (c === "," && depth === 1) {
      args.push(src.slice(from, i));
      from = i + 1;
    }
  }
  return args;
}

/** True when an exponent is only the display-gamma inverse: 1/2.2, 0.4545…, or a named inverse-gamma constant. */
function isInverseGamma(expr: string): boolean {
  const bare = expr
    .replace(/\s+/g, "")
    .replace(/Math\.fround|vec[234]|float|[()]/g, "")
    .replace(/(\d)f\b/g, "$1");
  return /^(1(\.0*)?\/2\.20*|0?\.4545\d*|\w*inv\w*gamma)$/i.test(bare);
}

/** The operand to the right of `**` starting at `from`: a parenthesised group or one token. */
function powOperand(src: string, from: number): string {
  let i = from;
  while (/\s/.test(src[i] ?? "")) i++;
  if (src[i] === "(") return callArgs(src, i).join(",");
  const m = /^[\w.]+(\([^)]*\))?/.exec(src.slice(i));
  return m ? m[0] : "";
}

const TEXTBOOK = ["2.51", "0.03", "2.43", "0.59", "0.14"] as const;
const TEXTBOOK_WINDOW = 300;

export function findPipelineViolations(source: string): Violation[] {
  const code = stripComments(source);
  const found: Violation[] = [];
  const add = (rule: Violation["rule"], index: number, len: number) =>
    found.push({ rule, index, line: lineOf(code, index), text: code.slice(index, index + len).trim() });

  // Textbook ACES: hits outside acesCoef(...) calls.
  const allowed: [number, number][] = [];
  for (const m of code.matchAll(/\bacesCoef\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    allowed.push([open, open + callArgs(code, open).join(",").length + 2]);
  }
  const hits: { value: string; index: number }[] = [];
  for (const m of code.matchAll(/(?<![\w.])(\d*\.\d+|\d+)f?(?![\w.])/g)) {
    const value = TEXTBOOK.find((t) => Number(t) === Number(m[1]));
    if (!value) continue;
    if (allowed.some(([lo, hi]) => m.index! > lo && m.index! < hi)) continue;
    hits.push({ value, index: m.index! });
  }
  const flagged = new Set<number>();
  for (const h of hits) {
    if (h.value === "2.51" || h.value === "2.43") flagged.add(h.index);
    const near = new Set(hits.filter((o) => Math.abs(o.index - h.index) <= TEXTBOOK_WINDOW).map((o) => o.value));
    if (near.size >= 3) flagged.add(h.index);
  }
  for (const index of [...flagged].sort((a, b) => a - b)) add("textbook-aces", index, 24);

  // pow(x, inverse gamma) and x ** inverse gamma.
  for (const m of code.matchAll(/\bpow\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const args = callArgs(code, open);
    if (args.length === 2 && isInverseGamma(args[1])) add("pow-display-encode", m.index!, 40);
  }
  for (const m of code.matchAll(/\*\*/g)) {
    if (isInverseGamma(powOperand(code, m.index! + 2))) add("pow-display-encode", m.index!, 30);
  }
  return found;
}
