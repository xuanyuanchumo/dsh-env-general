#!/usr/bin/env node
/**
 * Advisory i18n coverage report for the panel.
 *
 * The panel translates rendered text nodes through `translateText`, not through
 * `t("key")` at every call site. Coverage therefore has two shapes:
 *
 * 1. static literals that must exist in `TEXT_EN` / `TEXT_EXTRA`;
 * 2. template literals with interpolation, handled by `TEXT_MORE_PATTERNS` or
 *    still untranslated.
 *
 * Static literals are compared the way `translateText` looks them up: escape
 * sequences are decoded (`\\n` is a newline, not two characters) and the core
 * is trimmed before the dictionary lookup. Comparing raw source text used to
 * hide double-escaped dictionary keys and count known trimmed text as missing.
 *
 * This scanner is intentionally conservative: it skips comments, reports exact
 * key misses, and lists template literals separately. It does not try to prove
 * that a template has a matching pattern, so treat the template count as an
 * upper bound. Output is a baseline for migration, not a gate.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve("packages/client/src/client");
const cjk = (value) => /[\u4e00-\u9fff]/u.test(value);

function stripComments(source) {
  const out = [];
  let block = false;
  for (const line of source.split("\n")) {
    if (!block && /^\s*\/\*/u.test(line)) {
      block = !/\*\//u.test(line);
      continue;
    }
    if (block) {
      if (/\*\//u.test(line)) block = false;
      continue;
    }
    if (/^\s*\/\//u.test(line)) continue;
    out.push(line);
  }
  return out.join("\n");
}

/** Decode the escape sequences JavaScript would decode in a string literal. */
function decode(raw) {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char !== "\\") {
      out += char;
      continue;
    }
    const next = raw[++index];
    if (next === undefined) break;
    const simple = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };
    if (next in simple) {
      out += simple[next];
      continue;
    }
    if (next === "x") {
      const hex = raw.slice(index + 1, index + 3);
      if (/^[0-9a-f]{2}$/iu.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16));
        index += 2;
        continue;
      }
    }
    if (next === "u") {
      if (raw[index + 1] === "{") {
        const end = raw.indexOf("}", index + 2);
        const hex = end < 0 ? "" : raw.slice(index + 2, end);
        if (/^[0-9a-f]+$/iu.test(hex) && Number.parseInt(hex, 16) <= 0x10ffff) {
          out += String.fromCodePoint(Number.parseInt(hex, 16));
          index = end;
          continue;
        }
      } else {
        const hex = raw.slice(index + 1, index + 5);
        if (/^[0-9a-f]{4}$/iu.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          index += 4;
          continue;
        }
      }
    }
    if (next === "\n") continue;
    if (next === "\r") {
      if (raw[index + 1] === "\n") index += 1;
      continue;
    }
    out += next;
  }
  return out;
}

function objectKeys(file) {
  const keys = new Set();
  for (const match of stripComments(readFileSync(file, "utf8")).matchAll(
    /^\s{2}(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([\p{L}_$][\p{L}\p{N}_$]*))\s*:/gmu,
  )) {
    const raw = match[1] ?? match[2] ?? match[3];
    if (raw !== undefined) keys.add(decode(raw));
  }
  return keys;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (/\.tsx?$/u.test(entry.name)) out.push(path);
  }
  return out;
}

// R43 split the literal catalogue across text-en-*.ts; add them as dictionary
// modules and skip them (plus i18n dictionaries/patterns) when scanning source literals.
const dictionaryFiles = [
  "text.ts",
  "text-more.ts",
  "text-en-base.ts",
  "text-en-2.ts",
  "text-en-3.ts",
  "text-en-4.ts",
  "text-patterns.ts",
];
const i18nFiles = new Set(["i18n.ts", "i18n-zh.ts", "i18n-en.ts", ...dictionaryFiles]);
const known = new Set(dictionaryFiles.flatMap((name) => [...objectKeys(join(root, name))]));
const missing = [];
const templates = [];
for (const file of walk(root)) {
  const name = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1);
  if (i18nFiles.has(name)) continue;
  const source = stripComments(readFileSync(file, "utf8"));
  source.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/gu)) {
      const raw = match[1] ?? match[2] ?? match[3] ?? "";
      const value = decode(raw);
      if (!cjk(value)) continue;
      const where = `${file.replace(root, "")}:${index + 1}`;
      if (value.includes("${")) templates.push(`${where}: ${value.slice(0, 120)}`);
      else if (!known.has(value.trim())) missing.push(`${where}: ${value.slice(0, 120)}`);
    }
  });
}

const unique = new Map();
for (const entry of missing) {
  const text = entry.slice(entry.indexOf(": ") + 2);
  unique.set(text, (unique.get(text) ?? 0) + 1);
}

if (process.argv.includes("--check")) {
  const baseline = JSON.parse(
    readFileSync(join(import.meta.dirname, "i18n-baseline.json"), "utf8"),
  );
  const regressions = [];
  if (known.size < baseline.dictionaryKeys) {
    regressions.push(`dictionary keys ${known.size} < ${baseline.dictionaryKeys}`);
  }
  if (missing.length > baseline.staticMisses) {
    regressions.push(`static misses ${missing.length} > ${baseline.staticMisses}`);
  }
  if (unique.size > baseline.uniqueStaticMisses) {
    regressions.push(`unique static misses ${unique.size} > ${baseline.uniqueStaticMisses}`);
  }
  if (templates.length > baseline.templateLiterals) {
    regressions.push(`template literals ${templates.length} > ${baseline.templateLiterals}`);
  }
  if (regressions.length > 0) {
    console.error("i18n coverage regressed:\n" + regressions.map((item) => `- ${item}`).join("\n"));
    process.exit(1);
  }
  console.log(
    `i18n coverage within baseline: keys ${known.size}/${baseline.dictionaryKeys}, ` +
      `static ${missing.length}/${baseline.staticMisses}, ` +
      `unique ${unique.size}/${baseline.uniqueStaticMisses}, ` +
      `templates ${templates.length}/${baseline.templateLiterals}`,
  );
  process.exit(0);
}

console.log(`dictionary keys: ${known.size}`);
console.log(`static misses: ${missing.length} (${unique.size} unique)`);
console.log(`template literals: ${templates.length} (pattern coverage not evaluated)`);
console.log("\nStatic misses:");
console.log([...unique.entries()].sort((a, b) => b[1] - a[1]).map(([text, count]) => `${count}x ${text}`).join("\n"));
console.log("\nTemplate literals:");
console.log(templates.join("\n"));