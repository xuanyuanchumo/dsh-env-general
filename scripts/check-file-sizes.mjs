#!/usr/bin/env node
/**
 * Guard single-file growth after the R41/R42 module splits.
 *
 * Source files under each package's src directory must stay within a per-file line budget so
 * new features land in focused modules instead of re-inflating the former
 * monoliths. Two stateful orchestrators that predate R41 carry an explicit
 * baseline: their budget only allows small transitional headroom and must not
 * be raised casually. Generated bundles (`packages/client/client.js`) and test
 * files are intentionally outside this guard.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const packagesDir = join(root, "packages");
const DEFAULT_BUDGET = 1100;

/** Explicit transition budgets for large stateful orchestrators. */
const BASELINES = new Map([
  ["packages/runtime/src/service.ts", 4000],
  ["packages/core/src/service.ts", 2850],
]);

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "lib" || entry.name === "coverage") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/u.test(entry.name)) out.push(full);
  }
  return out;
}

function lineCount(file) {
  const text = readFileSync(file, "utf8").replace(/\r\n/gu, "\n");
  return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
}

const rows = [];
for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
  if (!pkg.isDirectory()) continue;
  const srcDir = join(packagesDir, pkg.name, "src");
  let files;
  try {
    files = sourceFiles(srcDir);
  } catch {
    continue;
  }
  for (const file of files) {
    const key = relative(root, file).replaceAll("\\", "/");
    rows.push({ key, lines: lineCount(file), budget: BASELINES.get(key) ?? DEFAULT_BUDGET });
  }
}
rows.sort((left, right) => right.lines - left.lines);

const failures = rows.filter((row) => row.lines > row.budget);
if (process.argv.includes("--report")) {
  console.log(`源码文件 ${rows.length} 个，默认预算 ${DEFAULT_BUDGET} 行`);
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
  `文件规模检查通过：${rows.length} 个源码文件，最大 ${rows[0]?.lines ?? 0} 行（${rows[0]?.key ?? "-"}）`,
);
console.log("预算基线：");
for (const [key, budget] of BASELINES) {
  const row = rows.find((item) => item.key === key);
  if (row) console.log(`- ${key}: ${row.lines} / ${budget} 行`);
}