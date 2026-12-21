#!/usr/bin/env node
/**
 * Host compatibility gate.
 *
 * The contract is a floor, not a window: below `HOST_FLOOR` the plugin refuses
 * to install, and every later host release is allowed. Whether a later host
 * still works is decided at runtime by the capability probe in
 * `packages/core/src/host-contract.ts`, not by a version number baked into six
 * manifests. Keeping the ceiling open means a host 0.4.x/1.x upgrade does not
 * require a re-release here just to become installable again.
 *
 * The gate therefore checks:
 *   1. every manifest declares the floor-only range;
 *   2. tested, forward and far-future hosts all satisfy it;
 *   3. hosts below the floor do not;
 *   4. DSH peer ranges agree with `engines.dsh`;
 *   5. the capability probe and its regression test exist.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const requireFromRoot = createRequire(pathToFileURL(join(root, "package.json")));
const semver = requireFromRoot("semver");
const packages = ["core", "system", "runtime", "tools", "client", "bundle"];
const FLOOR = "0.2.3-alpha.2";
const expected = `>=${FLOOR}`;
// Executed against a real host in CI or on a desktop.
const tested = ["0.2.3-alpha.4", "0.3.0-rc.1", "0.3.0-rc.2", "0.3.0-rc.4"];
// Declared forward-compat lines, still only excluded at the floor.
const forward = ["0.3.0", "0.3.1", "0.3.99"];
// Every later release must install; the capability probe decides at runtime.
const future = ["0.4.0", "0.5.0", "1.0.0", "99.0.0"];
// At or below the floor the plugin has never run and now refuses to.
const rejected = ["0.1.0", "0.2.2", "0.2.3-alpha.1"];
const contractFile = join(root, "packages", "core", "src", "host-contract.ts");
const contractTest = join(root, "packages", "core", "test", "host-contract.test.ts");
const failures = [];

const manifestEntries = [
  ["root", JSON.parse(readFileSync(join(root, "package.json"), "utf8"))],
  ...packages.map((name) => [
    name,
    JSON.parse(readFileSync(join(root, "packages", name, "package.json"), "utf8")),
  ]),
];

for (const [name, manifest] of manifestEntries) {
  const engine = manifest.engines?.dsh;
  if (engine !== expected) {
    failures.push(`${name}: engines.dsh=${String(engine)} != ${expected}`);
  } else {
    for (const version of [...tested, ...forward, ...future]) {
      if (!semver.satisfies(version, engine, { includePrerelease: true })) {
        failures.push(`${name}: engines.dsh rejects announced host ${version}`);
      }
    }
    for (const version of rejected) {
      if (semver.satisfies(version, engine, { includePrerelease: true })) {
        failures.push(`${name}: engines.dsh unexpectedly accepts ${version}`);
      }
    }
    if (engine.includes("<")) {
      failures.push(`${name}: engines.dsh still caps the host ceiling (${engine})`);
    }
  }
  for (const [peer, range] of Object.entries(manifest.peerDependencies ?? {})) {
    if (!peer.startsWith("@deepseek-ai/dsh-")) continue;
    for (const version of [...tested, ...forward, ...future]) {
      if (!semver.satisfies(version, range, { includePrerelease: true })) {
        failures.push(`${name}: peer ${peer}@${range} rejects announced host ${version}`);
      }
    }
    for (const version of rejected) {
      if (semver.satisfies(version, range, { includePrerelease: true })) {
        failures.push(`${name}: peer ${peer}@${range} accepts unreviewed host ${version}`);
      }
    }
    if (range.includes("<")) {
      failures.push(`${name}: peer ${peer}@${range} caps the host ceiling`);
    }
  }
}

if (!existsSync(contractFile)) {
  failures.push("packages/core/src/host-contract.ts is missing");
} else {
  const source = readFileSync(contractFile, "utf8");
  for (const symbol of ["probeHostContract", "assertHostContract", "hostTierOf"]) {
    if (!source.includes(`export function ${symbol}`)) {
      failures.push(`host-contract.ts does not export ${symbol}`);
    }
  }
  if (!source.includes(`"${FLOOR}"`)) {
    failures.push(`host-contract.ts does not declare HOST_FLOOR ${FLOOR}`);
  }
}
if (!existsSync(contractTest)) {
  failures.push("packages/core/test/host-contract.test.ts is missing");
}

// Host 0.3 renamed the tool-host override (`environment` → `host`) and the
// corresponding failure code. Env tools operate on the machine that runs the
// plugin, so they must keep the field omitted in every host generation. These
// banned strings catch an accidental remote-host claim before it ships.
const toolSources = ["packages/tools/src/env-tools.ts", "packages/tools/src/runtime-tools.ts"];
const bannedHostHints = [
  "exec.environment",
  "exec.host",
  "resolveEnvironment",
  "resolveHost",
  'environment: "bound"',
  'host: "bound"',
];
for (const file of toolSources) {
  const source = readFileSync(join(root, file), "utf8");
  for (const hint of bannedHostHints) {
    if (source.includes(hint)) {
      failures.push(`${file}: declares ${hint}; env tools must stay local-host only`);
    }
  }
}
if (!existsSync(join(root, "packages/tools/test/host-mode.test.ts"))) {
  failures.push("packages/tools/test/host-mode.test.ts is missing");
}

const generated = join(root, "github-package", "package.json");
if (existsSync(generated)) {
  const manifest = JSON.parse(readFileSync(generated, "utf8"));
  if (manifest.engines?.dsh !== expected) {
    failures.push(`github-package: engines.dsh=${String(manifest.engines?.dsh)} != ${expected}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(
  `dsh compatibility ok: root + ${packages.length} package manifests use floor-only ${expected}; ` +
    `tested ${tested.join(", ")}; forward ${forward.join(", ")}; ` +
    `future ${future.join(", ")} accepted; reject ${rejected.join(", ")}; capability probe present`,
);
