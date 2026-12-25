import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packages = ["core", "system", "runtime", "tools", "client"];
const failures = [];

function read(path) {
  return readFileSync(path, "utf8");
}

function readJson(path) {
  return JSON.parse(read(path));
}

function fail(message) {
  failures.push(message);
}

function percent(value) {
  if (typeof value !== "number") throw new Error(`coverage pct is not numeric: ${value}`);
  return value.toFixed(2);
}

/**
 * Coverage moves by a few hundredths between parallel runs and by a few
 * tenths between Windows and Linux because platform-only branches cannot
 * execute everywhere. Keep docs honest without flaking or forcing a rewrite
 * of every aggregate when the gate runs on another OS.
 */
function coverageClose(documented, actual) {
  return Math.abs(Number(documented) - Number(actual)) <= 0.75;
}

function hasCoverage(text, name, metric) {
  // Accept both `name 95.12/96.58` and the four-metric
  // `name 95.12/88.32/95.51/96.58` form. The first number is statements and
  // the last is lines, so a branch/function column inserted in the middle
  // does not shift the comparison.
  const pattern = new RegExp(
    `${name}\\s+((?:\\d+(?:\\.\\d+)?\\s*/\\s*){1,3}\\d+(?:\\.\\d+)?)`,
    "gu",
  );
  for (const match of text.matchAll(pattern)) {
    const values = match[1].split("/").map((value) => value.trim());
    if (
      coverageClose(values[0], metric.statements) &&
      coverageClose(values[values.length - 1], metric.lines)
    ) {
      return true;
    }
  }
  return false;
}

const version = read(join(root, "VERSION")).trim();
const rootManifest = readJson(join(root, "package.json"));
if (rootManifest.version !== version) {
  fail(`package.json version ${rootManifest.version} != VERSION ${version}`);
}
for (const name of ["client", "core", "runtime", "system", "tools", "bundle"]) {
  const manifest = readJson(join(root, "packages", name, "package.json"));
  if (manifest.version !== version) {
    fail(`packages/${name}/package.json version ${manifest.version} != VERSION ${version}`);
  }
}

const metrics = {};
let totalTests = 0;
let totalFiles = 0;
for (const name of packages) {
  const testPath = join(root, "packages", name, "coverage", "test-results.json");
  const coveragePath = join(root, "packages", name, "coverage", "coverage-summary.json");
  if (!existsSync(testPath)) {
    fail(`missing ${testPath}; run pnpm test:coverage first`);
    continue;
  }
  if (!existsSync(coveragePath)) {
    fail(`missing ${coveragePath}; run pnpm test:coverage first`);
    continue;
  }
  const tests = readJson(testPath);
  const coverage = readJson(coveragePath);
  if (tests.numFailedTests !== 0 || tests.success !== true) {
    fail(`${name} test run is not green (${tests.numFailedTests} failed)`);
  }
  const files = Array.isArray(tests.testResults) ? tests.testResults.length : 0;
  const count = Number(tests.numTotalTests);
  const statements = percent(coverage.total?.statements?.pct);
  const lines = percent(coverage.total?.lines?.pct);
  const branches = percent(coverage.total?.branches?.pct);
  metrics[name] = { count, files, statements, lines, branches };
  totalTests += count;
  totalFiles += files;
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}

const testing = read(join(root, "docs", "testing", "00-测试报告.md"));
for (const name of packages) {
  const metric = metrics[name];
  const row = testing.match(
    new RegExp(
      `^\\|\\s*${name}\\s*\\|\\s*(\\d+)\\s*\\|\\s*([\\d.]+)%\\s*\\|\\s*([\\d.]+)%\\s*\\|`,
      "mu",
    ),
  );
  if (!row) {
    fail(`testing table has no row for ${name}`);
    continue;
  }
  const [, count, statements, lines] = row;
  if (Number(count) !== metric.count) {
    fail(`testing table ${name} tests ${count} != ${metric.count}`);
  }
  if (!coverageClose(statements, metric.statements)) {
    fail(`testing table ${name} statements ${statements} != ${metric.statements}`);
  }
  if (!coverageClose(lines, metric.lines)) {
    fail(`testing table ${name} lines ${lines} != ${metric.lines}`);
  }
}

const implementation = read(join(root, "docs", "implementation", "00-实现说明.md"));
const testRow = implementation.match(
  /^\|\s*`pnpm test`\s*\|\s*(\d+)\s*通过 \/\s*(\d+)\s*文件：(.+?)\s*\|$/mu,
);
if (!testRow) {
  fail("implementation table has no `pnpm test` row");
} else {
  const [, count, files, packageCounts] = testRow;
  if (Number(count) !== totalTests) fail(`implementation tests ${count} != ${totalTests}`);
  if (Number(files) !== totalFiles) fail(`implementation files ${files} != ${totalFiles}`);
  for (const name of packages) {
    const match = packageCounts.match(new RegExp(`${name}\\s+(\\d+)`, "u"));
    if (!match || Number(match[1]) !== metrics[name].count) {
      fail(`implementation ${name} count does not match ${metrics[name].count}`);
    }
  }
}
for (const [name, metric] of Object.entries(metrics)) {
  if (!hasCoverage(implementation, name, metric)) {
    fail(`implementation coverage missing ${name} ${metric.statements}/${metric.lines}`);
  }
}

// Coverage ratchets live in each package's vite.config.ts. Keep them at or
// above the design baseline and in sync with the threshold line in the testing
// report so a silent downgrade cannot slip past review.
const thresholdFloors = { statements: 90, branches: 85, functions: 90, lines: 90 };
const thresholdPattern =
  /thresholds:\s*\{\s*statements:\s*(\d+),\s*branches:\s*(\d+),\s*functions:\s*(\d+),\s*lines:\s*(\d+)\s*\}/u;
const configuredThresholds = {};
for (const name of packages) {
  const config = read(join(root, "packages", name, "vite.config.ts"));
  const match = thresholdPattern.exec(config);
  if (!match) {
    fail(`missing coverage thresholds in packages/${name}/vite.config.ts`);
    continue;
  }
  const [statements, branches, functions, lines] = match.slice(1).map(Number);
  configuredThresholds[name] = `${statements}/${branches}/${functions}/${lines}`;
  for (const [metric, value] of Object.entries({ statements, branches, functions, lines })) {
    if (value < thresholdFloors[metric]) {
      fail(`coverage threshold ${name}.${metric} ${value} < baseline ${thresholdFloors[metric]}`);
    }
  }
}
const thresholdRow = /覆盖率阈值（语句\/分支\/函数\/行）：(.+?)。/u.exec(testing);
if (!thresholdRow) {
  fail("testing report has no coverage threshold line");
} else {
  for (const name of packages) {
    const documented = new RegExp(`${name}\\s+(\\d+/\\d+/\\d+/\\d+)`, "u").exec(thresholdRow[1])?.[1];
    if (!documented || documented !== configuredThresholds[name]) {
      fail(
        `testing thresholds ${name} ${documented ?? "missing"} != vite.config.ts ${configuredThresholds[name] ?? "missing"}`,
      );
    }
  }
}

const readme = read(join(root, "README.md"));
for (const pattern of [
  /pnpm -r run test\s+#\s*(\d+) 个测试/u,
  /pnpm test:coverage\s+#\s*(\d+) 个测试/u,
]) {
  const match = readme.match(pattern);
  if (!match || Number(match[1]) !== totalTests) {
    fail(`README test count does not match ${totalTests}`);
  }
}

/** Read a `export const NAME = [...] as const` array from source. */
function constArray(path, name) {
  const source = read(path);
  const match = new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`, "u").exec(
    source,
  );
  if (!match) {
    fail(`cannot find ${name} in ${path}`);
    return [];
  }
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((row) => row[1]);
}

const toolNames = [];
for (const file of readdirSync(join(root, "packages", "tools", "src"))) {
  if (!file.endsWith(".ts")) continue;
  const source = read(join(root, "packages", "tools", "src", file));
  for (const match of source.matchAll(/defineTool\(\{[\s\S]*?name:\s*"([a-z0-9_]+)"/gu)) {
    if (!toolNames.includes(match[1])) toolNames.push(match[1]);
  }
}
toolNames.sort();
const toolFamilies = {
  env: toolNames.filter((name) => name.startsWith("env_")).length,
  runtime: toolNames.filter((name) => name.startsWith("runtime_")).length,
  source: toolNames.filter((name) => name.startsWith("source_")).length,
};
const diagnosticCodes = constArray(
  join(root, "packages", "core", "src", "types.ts"),
  "DIAGNOSTIC_CODES",
);
// R43 split source/signature types into types-source.ts; types.ts re-exports them.
const runtimeTypesSource = join(root, "packages", "runtime", "src", "types-source.ts");
const sourceFormats = constArray(
  existsSync(runtimeTypesSource) ? runtimeTypesSource : join(root, "packages", "runtime", "src", "types.ts"),
  "SOURCE_FORMATS",
);
const clientSource = read(join(root, "packages", "client", "src", "http.ts"));
const allowlist = /const TOOL_NAMES = new Set\(\[([\s\S]*?)\]\);/u.exec(clientSource);
if (!allowlist) {
  fail("cannot find TOOL_NAMES in packages/client/src/http.ts");
} else {
  const clientTools = [...allowlist[1].matchAll(/"([a-z0-9_]+)"/gu)].map((row) => row[1]);
  const missing = toolNames.filter((name) => !clientTools.includes(name));
  const extra = clientTools.filter((name) => !toolNames.includes(name));
  if (missing.length) fail(`client tool allowlist is missing: ${missing.join(", ")}`);
  if (extra.length) fail(`client tool allowlist has unknown tools: ${extra.join(", ")}`);
}
if (toolNames.length === 0) fail("no defineTool names found");
for (const text of [readme, implementation]) {
  if (!text.includes(`${toolNames.length} 个工具`)) {
    fail(`tool count ${toolNames.length} is not stated in README/implementation`);
  }
}
for (const code of diagnosticCodes) {
  if (!implementation.includes(code)) {
    fail(`diagnostic code ${code} is not documented in implementation`);
  }
}
const contracts = read(join(root, "docs", "design", "06-接口契约.md"));
const contractTools =
  /工具共\s*(\d+)\s*个：环境\s*(\d+)\s*个、运行时\s*(\d+)\s*个、版本源\s*(\d+)\s*个/u.exec(
    contracts,
  );
if (!contractTools) {
  fail("cannot find the tool family count sentence in design/06");
} else {
  const stated = contractTools.slice(1).map(Number);
  const actual = [toolNames.length, toolFamilies.env, toolFamilies.runtime, toolFamilies.source];
  if (stated.some((value, index) => value !== actual[index])) {
    fail(
      `design/06 states ${stated.join("/")} tools but the source has ${actual.join("/")} ` +
        "(total/env/runtime/source)",
    );
  }
}
for (const format of sourceFormats) {
  if (!contracts.includes(format)) {
    fail(`source format ${format} is not documented in design/06`);
  }
}
for (const code of diagnosticCodes) {
  if (!contracts.includes(code)) {
    fail(`diagnostic code ${code} is not documented in design/06`);
  }
}

const docsReadme = read(join(root, "docs", "README.md"));
if (!docsReadme.includes(`${totalTests} 个测试`)) {
  fail(`docs/README.md test count does not match ${totalTests}`);
}

const audit = read(join(root, "docs", "audit", "00-需求-设计-实现一致性审计与优化建议.md"));
if (!audit.includes(`${totalTests} / ${totalFiles} 文件`)) {
  fail(`audit test/file count does not match ${totalTests} / ${totalFiles}`);
}
for (const name of packages) {
  const metric = metrics[name];
  if (!hasCoverage(audit, name, metric)) {
    fail(`audit P1-8 coverage missing ${name} ${metric.statements}/${metric.lines}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(
  `docs numbers are in sync: ${totalTests} tests / ${totalFiles} files; ` +
    packages.map((name) => `${name} ${metrics[name].statements}/${metrics[name].lines}`).join(", "),
);
