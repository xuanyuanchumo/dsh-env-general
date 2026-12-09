import { existsSync, readFileSync } from "node:fs";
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

const version = read(join(root, "VERSION")).trim();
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
    new RegExp(`^\\|\\s*${name}\\s*\\|\\s*(\\d+)\\s*\\|\\s*([\\d.]+)%\\s*\\|\\s*([\\d.]+)%\\s*\\|`, "mu"),
  );
  if (!row) {
    fail(`testing table has no row for ${name}`);
    continue;
  }
  const [, count, statements, lines] = row;
  if (Number(count) !== metric.count) {
    fail(`testing table ${name} tests ${count} != ${metric.count}`);
  }
  if (Number(statements) !== Number(metric.statements)) {
    fail(`testing table ${name} statements ${statements} != ${metric.statements}`);
  }
  if (Number(lines) !== Number(metric.lines)) {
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
  if (!implementation.includes(`${name} ${metric.statements}/${metric.lines}`)) {
    fail(`implementation coverage missing ${name} ${metric.statements}/${metric.lines}`);
  }
}

const readme = read(join(root, "README.md"));
for (const pattern of [/pnpm -r run test\s+#\s*(\d+) 个测试/u, /pnpm test:coverage\s+#\s*(\d+) 个测试/u]) {
  const match = readme.match(pattern);
  if (!match || Number(match[1]) !== totalTests) {
    fail(`README test count does not match ${totalTests}`);
  }
}

const docsReadme = read(join(root, "docs", "README.md"));
if (!docsReadme.includes(`${totalTests} 个测试`)) {
  fail(`docs/README.md test count does not match ${totalTests}`);
}

const audit = read(
  join(root, "docs", "audit", "00-需求-设计-实现一致性审计与优化建议.md"),
);
if (!audit.includes(`${totalTests} / ${totalFiles} 文件`)) {
  fail(`audit test/file count does not match ${totalTests} / ${totalFiles}`);
}
for (const name of packages) {
  const metric = metrics[name];
  if (!audit.includes(`${name} ${metric.statements}/${metric.lines}`)) {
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
