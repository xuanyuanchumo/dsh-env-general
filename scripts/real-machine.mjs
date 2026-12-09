import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "../packages/core/lib/index.js";
import { EnvRuntimeService, Config as RuntimeConfig } from "../packages/runtime/lib/index.js";
import { readPosix, readWindows } from "../packages/system/lib/index.js";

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
    check(
      "HKCU environment readable",
      Object.keys(before).length > 0,
      `${Object.keys(before).length} values`,
    );
    check(
      "HKCU carries PATH",
      Object.keys(before).some((key) => key.toUpperCase() === "PATH"),
    );
    const system = await readWindows("sys");
    check(
      "HKLM environment readable",
      Object.keys(system).length > 0,
      `${Object.keys(system).length} values`,
    );
    const after = await readWindows("user");
    check("read-only probe left HKCU unchanged", digest(after) === beforeDigest);
  } else {
    const profile = await readPosix();
    check(
      "POSIX profile block readable",
      Object.keys(profile).length > 0,
      `${Object.keys(profile).length} values`,
    );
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
    active: row.active ?? null,
  }));
  console.log(JSON.stringify(report));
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
