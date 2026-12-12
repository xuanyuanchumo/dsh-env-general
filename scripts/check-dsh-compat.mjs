#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const requireFromRoot = createRequire(pathToFileURL(join(root, "package.json")));
const semver = requireFromRoot("semver");
const packages = ["core", "system", "runtime", "tools", "client", "bundle"];
// `tested` is executed in CI or on a real host; `forward` is the declared
// forward-compat policy for later 0.3.x releases. A future 0.4 major/minor
// requires a fresh compatibility review instead of being accepted silently.
const tested = ["0.2.3-alpha.4", "0.3.0-rc.1"];
const forward = ["0.3.0", "0.3.1", "0.3.99"];
const rejected = ["0.2.3-alpha.1", "0.3.0-alpha.1", "0.4.0"];
const expected = ">=0.2.3-alpha.2 <0.3.0 || >=0.3.0-rc.1 <0.4.0";
const failures = [];

for (const name of packages) {
  const manifest = JSON.parse(
    readFileSync(join(root, "packages", name, "package.json"), "utf8"),
  );
  const engine = manifest.engines?.dsh;
  if (engine !== expected) {
    failures.push(`${name}: engines.dsh=${String(engine)} != ${expected}`);
    continue;
  }
  for (const version of tested) {
    if (!semver.satisfies(version, engine)) {
      failures.push(`${name}: engines.dsh rejects tested host ${version}`);
    }
  }
  for (const version of forward) {
    if (!semver.satisfies(version, engine)) {
      failures.push(`${name}: engines.dsh rejects forward-compatible host ${version}`);
    }
  }
  for (const version of rejected) {
    if (semver.satisfies(version, engine)) {
      failures.push(`${name}: engines.dsh unexpectedly accepts ${version}`);
    }
  }
  for (const [peer, range] of Object.entries(manifest.peerDependencies ?? {})) {
    if (!peer.startsWith("@deepseek-ai/dsh-")) continue;
    for (const version of tested) {
      if (!semver.satisfies(version, range)) {
        failures.push(`${name}: peer ${peer}@${range} rejects tested host ${version}`);
      }
    }
    for (const version of forward) {
      if (!semver.satisfies(version, range)) {
        failures.push(`${name}: peer ${peer}@${range} rejects forward host ${version}`);
      }
    }
    if (semver.satisfies("0.4.0", range)) {
      failures.push(`${name}: peer ${peer}@${range} accepts unreviewed host 0.4.0`);
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(
  `dsh compatibility ok: ${packages.length} manifests cover tested ${tested.join(", ")}; ` +
    `forward ${forward.join(", ")}; reject ${rejected.join(", ")}`,
);
