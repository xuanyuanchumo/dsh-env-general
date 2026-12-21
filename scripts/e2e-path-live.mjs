#!/usr/bin/env node
/**
 * R36 isolated real-process verification for live PATH propagation.
 *
 * The probe process uses fake OS adapters (so no real registry/profile is
 * written) and the mounted plugin's wiring (`hostEnv: process.env`). It then
 * spawns a real child Node process and asserts the child inherits the new
 * PATH, matching how DSH model shells and `app.relaunch()` inherit it.
 *
 * Usage: node scripts/e2e-path-live.mjs
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const libUrl = pathToFileURL(join(root, "packages", "system", "lib", "index.js")).href;
const isWindows = process.platform === "win32";

async function probe() {
  const { EnvSystemService, syncSystemScope } = await import(libUrl);
  const { Context } = await import(pathToFileURL(join(root, "node_modules", "@deepseek-ai", "cordis", "lib", "index.js")).href);
  const sandbox = mkdtempSync(join(tmpdir(), "dsh-env-r36-path-"));
  const firstDir = isWindows ? `${sandbox}\\first-bin` : `${sandbox}/first-bin`;
  const secondDir = isWindows ? `${sandbox}\\second-bin` : `${sandbox}/second-bin`;
  const oldUserDir = isWindows ? `${sandbox}\\old-user-bin` : `${sandbox}/old-user-bin`;
  const defaultKey = isWindows ? "Path" : "PATH";
  const pathKeyOf = (env) =>
    Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? defaultKey;
  const originalKey = pathKeyOf(process.env);
  const originalPath = process.env[originalKey] ?? "";
  const stores = {
    user: { ...(isWindows ? { Path: oldUserDir } : { PATH: oldUserDir }) },
    sys: isWindows ? { Path: "C:\\Windows\\System32" } : {},
  };
  const deps = {
    platform: process.platform,
    readWindows: async (scope) => ({ ...stores[scope] }),
    writeWindows: async (scope, changes) => {
      const next = { ...stores[scope] };
      for (const key of Object.keys(changes.set)) next[key] = changes.set[key];
      for (const key of changes.unset) delete next[key];
      stores[scope] = next;
    },
    readPosix: async () => ({ ...stores.user }),
    writePosix: async (changes) => {
      const next = { ...stores.user };
      for (const key of Object.keys(changes.set)) next[key] = changes.set[key];
      for (const key of changes.unset) delete next[key];
      stores.user = next;
    },
    readOtherScope: async (scope) => ({ ...stores[scope] }),
    hostEnv: process.env,
    isElevated: async () => false,
  };
  const service = new EnvSystemService(
    new Context(),
    {
      allowSystemWrite: false,
      pathLedger: true,
      protectCriticalKeys: true,
      sanitizeEnv: true,
      inventoryWarmup: false,
      snapshotKeep: 2,
    },
    deps,
  );
  const childPath = () => {
    const child = spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(process.env.PATH || process.env.Path || '')"],
      { encoding: "utf8" },
    );
    if (child.status !== 0) throw new Error(`child failed: ${child.stderr}`);
    return child.stdout;
  };

  try {
    const result = await syncSystemScope(service, "user", [
      { key: isWindows ? "Path" : "PATH", value: firstDir, strategy: "append" },
    ]);
    const childAfterWrite = childPath();
    const writeChecks = {
      written: result?.written === true,
      liveUpdated: result?.livePath?.updated === true,
      hostHasDir: (process.env[pathKeyOf(process.env)] ?? "").toLowerCase().includes(firstDir.toLowerCase()),
      childHasDir: childAfterWrite.toLowerCase().includes(firstDir.toLowerCase()),
      childKeepsOriginal: childAfterWrite.toLowerCase().includes(
        (originalPath.split(isWindows ? ";" : ":")[0] ?? "").toLowerCase(),
      ),
    };

    // Simulate a stale host PATH (DSH launched before an external OS change)
    // and a no-op scope request; reconcile must re-add missing segments.
    delete process.env[originalKey];
    process.env[originalKey] = originalPath;
    const storedKey = Object.keys(stores.user).find((key) => key.toUpperCase() === "PATH");
    stores.user[storedKey] += (isWindows ? ";" : ":") + secondDir;
    const reconcile = await syncSystemScope(service, "user", [
      {
        key: isWindows ? "Path" : "PATH",
        value: stores.user[storedKey],
        strategy: "replace",
      },
    ]);
    const childAfterReconcile = childPath();
    const reconcileChecks = {
      noOsWrite: reconcile?.written === false,
      liveUpdated: reconcile?.livePath?.updated === true,
      hostHasDir: (process.env[pathKeyOf(process.env)] ?? "").toLowerCase().includes(secondDir.toLowerCase()),
      childHasDir: childAfterReconcile.toLowerCase().includes(secondDir.toLowerCase()),
    };
    return { ok: true, platform: process.platform, writeChecks, reconcileChecks };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

if (process.argv.includes("--probe")) {
  const report = await probe();
  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

if (!isWindows && !process.platform.startsWith("linux")) {
  console.error(`unsupported platform: ${process.platform}`);
  process.exit(1);
}
if (!existsSync(join(root, "packages", "system", "lib", "index.js"))) {
  console.error("packages/system/lib/index.js is missing; run `pnpm -r run build` first");
  process.exit(1);
}

const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--probe"], {
  encoding: "utf8",
  env: process.env,
});
if (child.status !== 0) {
  console.error("probe failed", child.error ?? "", child.stdout, child.stderr);
  process.exit(1);
}
let parsed;
try {
  parsed = JSON.parse(child.stdout);
} catch {
  console.error("probe returned invalid JSON", child.stdout, child.stderr);
  process.exit(1);
}
const all = { ...parsed.writeChecks, ...parsed.reconcileChecks };
const failed = Object.entries(all).filter(([, value]) => value !== true);
console.log(`platform=${parsed.platform}`);
for (const [name, value] of Object.entries(all)) {
  console.log(`${value === true ? "PASS" : "FAIL"} ${name}`);
}
if (failed.length > 0) process.exit(1);
console.log(`path-live checks passed (${Object.keys(all).length}/${Object.keys(all).length})`);