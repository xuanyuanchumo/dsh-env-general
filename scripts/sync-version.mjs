import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = readFileSync(join(root, "VERSION"), "utf8").trim();
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`VERSION is not a semantic version: ${JSON.stringify(version)}`);
  process.exit(1);
}

const files = [join(root, "package.json")];
for (const name of ["client", "core", "runtime", "system", "tools", "bundle"]) {
  files.push(join(root, "packages", name, "package.json"));
}

const check = process.argv.includes("--check");
const stale = [];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  const manifest = JSON.parse(source);
  if (manifest.version === version) continue;
  stale.push(`${file}: ${manifest.version} -> ${version}`);
  if (!check) {
    manifest.version = version;
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

if (check && stale.length > 0) {
  console.error("Package versions differ from VERSION:\n" + stale.join("\n"));
  process.exit(1);
}
if (stale.length > 0) console.log(stale.join("\n"));
console.log(`VERSION ${version} is in sync (${files.length} manifests).`);
