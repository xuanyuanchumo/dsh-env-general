#!/usr/bin/env node
/**
 * Guard single-file growth after the R41–R44 module splits.
 *
 * Every hand-written TypeScript module under `packages/<pkg>/src` and
 * `packages/<pkg>/test`, plus every script under `scripts/`, shares the same
 * 500-line budget. There are no per-file transitional baselines: new features
 * and tests land in focused modules instead of re-inflating former monoliths.
 * Generated bundles (`packages/client/client.js`, `lib/`, `dist/`) and
 * dependencies are intentionally outside this guard.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const packagesDir = join(root, "packages");
const scriptsDir = join(root, "scripts");
const DEFAULT_BUDGET = 500;

function filesUnder(dir, pattern, skip = new Set(["node_modules", "lib", "coverage", "dist"])) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (skip.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, pattern, skip));
    else if (pattern.test(entry.name)) out.push(full);
  }
  return out;
}

function lineCount(file) {
  const text = readFileSync(file, "utf8").replace(/\r\n/gu, "\n");
  return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
}

const rows = [];
function add(files) {
  for (const file of files) {
    const key = relative(root, file).replaceAll("\\", "/");
    rows.push({ key, lines: lineCount(file), budget: DEFAULT_BUDGET });
  }
}

for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
  if (!pkg.isDirectory()) continue;
  const packageDir = join(packagesDir, pkg.name);
  add(filesUnder(join(packageDir, "src"), /\.(ts|tsx)$/u));
  add(filesUnder(join(packageDir, "test"), /\.(ts|tsx)$/u));
}
add(filesUnder(scriptsDir, /\.(mjs|js)$/u));
rows.sort((left, right) => right.lines - left.lines);

const failures = rows.filter((row) => row.lines > row.budget);
if (process.argv.includes("--report")) {
  console.log(`手写文件 ${rows.length} 个，默认预算 ${DEFAULT_BUDGET} 行`);
  for (const row of rows.slice(0, 15)) {
    console.log(`${String(row.lines).padStart(5)} / ${String(row.budget).padStart(5)}  ${row.key}`);
  }
}
if (failures.length > 0) {
  for (const row of failures) {
    console.error(`文件超出规模预算：${row.key} 为 ${row.lines} 行，预算 ${row.budget} 行`);
  }
  console.error(
    "请沿职责边界拆分模块；仅当确有必要时，在 docs 与脚本基线中说明理由后再调整预算。",
  );
  process.exit(1);
}
console.log(
  `文件规模检查通过：${rows.length} 个手写文件，默认预算 ${DEFAULT_BUDGET} 行，最大 ${rows[0]?.lines ?? 0} 行（${rows[0]?.key ?? "-"}）`,
);