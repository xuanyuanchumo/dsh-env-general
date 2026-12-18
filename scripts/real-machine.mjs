import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "../packages/core/lib/index.js";
import { EnvRuntimeService, Config as RuntimeConfig } from "../packages/runtime/lib/index.js";
import {
  EnvSystemService,
  readPosix,
  readWindows,
  readOsDomains,
  mergeDomains,
  OsInventoryCache,
  sampleShellEnvironment,
} from "../packages/system/lib/index.js";
import { diffScopeWithOs } from "../packages/core/lib/index.js";

const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-real-"));
const checks = [];

function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function digest(map) {
  return JSON.stringify(Object.entries(map).sort(([left], [right]) => left.localeCompare(right)));
}

try {
  const platform = process.platform;
  console.log(`platform=${platform} node=${process.version} dataDir=${dataDir}`);

  if (platform === "win32") {
    const before = await readWindows("user");
    const beforeDigest = digest(before);
    const system = await readWindows("sys");
    check(
      "HKCU environment readable",
      Object.keys(before).length > 0,
      `${Object.keys(before).length} values`,
    );
    check(
      "registry carries PATH",
      [before, system].some((scope) =>
        Object.keys(scope).some((key) => key.toUpperCase() === "PATH"),
      ),
    );
    check(
      "HKLM environment readable",
      Object.keys(system).length > 0,
      `${Object.keys(system).length} values`,
    );
    const after = await readWindows("user");
    check("read-only probe left HKCU unchanged", digest(after) === beforeDigest);

    const domains = await readOsDomains(["process", "user", "sys", "volatile"]);
    const byId = new Map(domains.map((row) => [row.id, row]));
    check(
      "volatile environment readable",
      byId.get("volatile")?.available === true &&
        Object.keys(byId.get("volatile")?.values ?? {}).length > 0,
      `${Object.keys(byId.get("volatile")?.values ?? {}).length} values`,
    );
    check("volatile domain stays read-only", byId.get("volatile")?.writable === false);
    check(
      "sys domain exposes writability without writing",
      byId.get("sys")?.available === true && typeof byId.get("sys")?.writable === "boolean",
      `writable=${byId.get("sys")?.writable}`,
    );
    const merged = mergeDomains(
      [byId.get("sys"), byId.get("user"), byId.get("volatile")].filter(Boolean),
    );
    const drift = diffScopeWithOs({}, merged, { windows: true });
    check(
      "drift view sees OS-only keys",
      drift.summary["os-only"] > 0,
      `${drift.summary["os-only"]} os-only`,
    );
    check("drift report leaves HKCU unchanged", digest(await readWindows("user")) === beforeDigest);

    const shellDomains = await readOsDomains(["shell"]);
    const shellDomain = shellDomains[0];
    check(
      "Windows PowerShell/Git Bash shell domain readable",
      shellDomain?.available === true && shellDomain?.writable === false,
      shellDomain?.source ?? "unavailable",
    );
    try {
      const sampled = await sampleShellEnvironment({ platform: "win32", timeoutMs: 5_000 });
      const pathKey = Object.keys(sampled.values).find((key) => key.toLowerCase() === "path");
      check(
        "PowerShell shell sample returns PATH",
        Boolean(pathKey && sampled.values[pathKey]),
        sampled.shell,
      );
    } catch (error) {
      check("PowerShell shell sample returns PATH", false, error.message);
    }

    const inventory = new OsInventoryCache({
      read: (ids) => readOsDomains(ids),
      defaultDomains: () => ["user", "sys", "volatile", "shell"],
    });
    const cold = await inventory.get(["user", "sys", "volatile", "shell"]);
    check(
      "inventory cold scan settles",
      cold.scan.state === "ready" && cold.scan.available === 4 && cold.scan.total === 4,
      `${cold.scan.state} ${cold.scan.available}/${cold.scan.total} domains`,
    );
    const warm = await inventory.get(["user", "sys", "volatile", "shell"]);
    check(
      "inventory warm scan reuses snapshot",
      warm.scan.revision === cold.scan.revision && warm.scan.stale === false,
      `revision=${warm.scan.revision}`,
    );
    inventory.dispose();
  } else {
    const profile = await readPosix();
    check(
      "POSIX profile block readable",
      Object.keys(profile).length > 0,
      `${Object.keys(profile).length} values`,
    );
    const domains = await readOsDomains(["user", "shell"]);
    const byId = new Map(domains.map((row) => [row.id, row]));
    check("shell rc domain readable", byId.get("shell")?.available === true);
    check("shell domain stays read-only", byId.get("shell")?.writable === false);
  }

  const ctx = new Context();
  const core = new EnvService(
    ctx,
    {
      storageBackend: "json",
      dataDir,
      defaultProjectFile: ".dshenv.toml",
      planTtlMs: 600_000,
      maxSnapshots: 5,
      journalLimit: 100,
    },
    { store: new MemoryStateStore() },
  );
  const runtime = new EnvRuntimeService(ctx, RuntimeConfig({ dataDir, offline: true }));
  const systemConfig = {
    allowSystemWrite: false,
    pathLedger: true,
    sanitizeEnv: true,
    sampleShell: false,
    shellSampleMode: "clean",
    inventoryWarmup: false,
    inventoryCacheMs: 0,
  };
  const systemDeps = {
    platform,
    isElevated: async () => false,
    readWindows,
    writeWindows: async () => undefined,
    readPosix,
    writePosix: async () => undefined,
  };
  const elevationHost = new EnvSystemService(ctx, systemConfig, systemDeps, {
    env: {},
    execPath: process.execPath,
    versions: process.versions,
  });
  const hostElevation = await elevationHost.elevation();
  check(
    "real host elevation mode",
    platform === "win32" ? hostElevation.mode === "cli" : hostElevation.mode === "unsupported",
    `${hostElevation.mode} elevated=${hostElevation.elevated}`,
  );

  const safetyBefore = platform === "win32" ? digest(await readWindows("user")) : "";
  const safety = await elevationHost.safetyReport();
  check(
    "safety report is read-only",
    safety.guard === "strict" &&
      safety.protectedKeys.length > 0 &&
      Array.isArray(safety.paths) &&
      ["ok", "warn", "high"].includes(safety.risk) &&
      safety.hardening?.linkDetection === true &&
      safety.hardening?.hijackOrder === true &&
      safety.hardening?.valueTypeWhitelist === true &&
      typeof safety.hardening?.snapshotEncryption === "boolean" &&
      typeof safety.hardening?.snapshotRestore === "boolean" &&
      Array.isArray(safety.snapshots),
    `risk=${safety.risk} paths=${safety.paths.length} layers=${JSON.stringify(safety.hardening)}`,
  );
  if (platform === "win32") {
    check("safety report left HKCU unchanged", digest(await readWindows("user")) === safetyBefore);
  }

  const desktopPath = "D:\\DSH\\DeepSeek Harness\\DeepSeek Harness.exe";
  if (platform === "win32" && existsSync(desktopPath)) {
    const desktopHost = new EnvSystemService(new Context(), systemConfig, systemDeps, {
      env: {},
      execPath: desktopPath,
      versions: { electron: "real-host" },
      ipc: true,
      exists: () => true,
    });
    const desktopElevation = await desktopHost.elevation();
    check(
      "desktop elevation command is exact",
      desktopElevation.mode === "desktop" &&
        desktopElevation.canRelaunch === true &&
        desktopElevation.command?.includes("DeepSeek Harness.exe") === true,
      `${desktopElevation.mode} ${desktopElevation.processName}`,
    );
  }

  const rows = await runtime.list();
  check("runtime list on real host", rows.length >= 3, `${rows.length} families`);
  check(
    "all families selected by default",
    rows.every((row) => row.selected),
  );
  check("no install jobs started", runtime.jobList().length === 0);
  const report = rows.map((row) => ({
    id: row.id,
    adapter: row.adapter,
    installed: row.installed.length,
    nativeInstalled: row.nativeInstalled?.length ?? 0,
    active: row.active ?? null,
  }));
  console.log(JSON.stringify(report));
  check(
    "runtime root metadata on real host",
    rows.every(
      (row) =>
        typeof row.nativeRoot === "string" &&
        row.nativeRoot.length > 0 &&
        Array.isArray(row.nativeInstalled) &&
        (row.adapter === "native" || Boolean(row.adapterRoot)),
    ),
  );
  const detected = await runtime.detect("node");
  check(
    "node binary detected from real host",
    Boolean(detected?.version),
    detected?.version ?? "none",
  );

  const revision = await core.commitExternal("project", { DSH_ENV_REAL_PROBE: "read-only" });
  check("in-memory project scope writable", revision === 1);
  check("real OS scopes untouched by engine", (await core.revision("user")) === 0);
} catch (error) {
  check("real machine run", false, error.message);
  console.error(error);
} finally {
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}

const failed = checks.filter((item) => !item.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
