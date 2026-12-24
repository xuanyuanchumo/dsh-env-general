// R43: pathScan domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { join, resolve as resolvePath } from "node:path";
import { keyId, normalizeSegment, splitPath } from "dsh-env-core";
import { adapterBinSubdir } from "./adapters.js";
import {
  exeDirOf,
  expandPathValue,
  folderVersion,
  matchExecutables,
  probeDirectory,
  type PathValue,
} from "./pathprobe.js";
import {
  type PathResolution,
  type PathScope,
  type RuntimeScan,
  type RuntimeScanRow,
  type RuntimeSpec,
} from "./types.js";
import { compareVersions, parseVersion, parseVersionName } from "./versions.js";
import { runtimeFamilyPattern } from "./config.js";
import { WINDOWS } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "adapter"
  | "config"
  | "core"
  | "current"
  | "installedVersions"
  | "isDirectory"
  | "loaded"
  | "normalizeSources"
  | "pathProbe"
  | "pathSettingsNow"
  | "readOsScopeValues"
  | "root"
  | "safeReaddir"
  | "spec"
  | "systemTarget"
  | "versionFromEnvValues"
  | "versionOfSegment"
  | "versionPath"
>;

export async function versionFromEnvValues(
  host: Host,
  spec: RuntimeSpec,
  values: Record<string, string>,
): Promise<string | undefined> {
  const envEntry = Object.entries(values).find(
    ([key]) => keyId(key, WINDOWS) === keyId(spec.envKey, WINDOWS),
  );
  if (envEntry) {
    const raw = envEntry[1].trim();
    const base = raw.split(/[\\/]/).filter(Boolean).pop() ?? "";
    const parsed =
      parseVersion(raw) ??
      parseVersionName(base, spec.id) ??
      parseVersion(host.versionOfSegment(raw));
    if (parsed) return parsed;
  }
  const pathEntry = Object.entries(values).find(
    ([key]) => keyId(key, WINDOWS) === keyId("PATH", WINDOWS),
  );
  if (!pathEntry) return undefined;
  const roots: string[] = [];
  for (const root of [spec.root, ...(spec.installRoots ?? [])]) {
    if (root) roots.push(normalizeSegment(resolvePath(root), WINDOWS));
  }
  try {
    roots.push(normalizeSegment(resolvePath(await host.root(spec)), WINDOWS));
  } catch {
    // An unavailable adapter root simply narrows the heuristic.
  }
  const family = runtimeFamilyPattern(spec);
  for (const rawSegment of splitPath(pathEntry[1], WINDOWS)) {
    const segment = expandPathValue(rawSegment, values, WINDOWS);
    if (!segment) continue;
    const parts = segment.split(/[\\/]/).filter(Boolean);
    const base = parts.pop() ?? "";
    const parent = parts.pop() ?? "";
    const version =
      parseVersion(base) ??
      parseVersionName(base, spec.id) ??
      (parent ? (parseVersion(parent) ?? parseVersionName(parent, spec.id)) : undefined);
    if (!version) continue;
    const normalized = normalizeSegment(segment, WINDOWS);
    const underRoot = roots.some(
      (root) => normalized === root || normalized.startsWith(`${root}${WINDOWS ? "\\" : "/"}`),
    );
    const named = [base, parent].some((part) => family.test(part));
    if (underRoot || named) return version;
  }
  return undefined;
}

export async function readOsVersion(
  host: Host,
  spec: RuntimeSpec,
  scope: "user" | "sys",
): Promise<string | undefined> {
  const values = await host.readOsScopeValues(scope);
  if (!values) return undefined;
  return host.versionFromEnvValues(spec, values);
}

export async function readPathScopes(
  host: Host,
  sources: readonly PathScope[],
  scope?: string,
): Promise<{ values: PathValue[]; env: Record<string, string | undefined>; warnings: string[] }> {
  const warnings: string[] = [];
  const maps: Partial<Record<"user" | "sys", Record<string, string>>> = {};
  const system = host.systemTarget();
  if (system) {
    for (const scope of ["sys", "user"] as const) {
      try {
        maps[scope] = await system.read(scope);
      } catch (error) {
        warnings.push(`${scope}: ${(error as Error).message}`);
      }
    }
  }
  const env: Record<string, string | undefined> = {};
  for (const source of ["sys", "user"] as const) Object.assign(env, maps[source] ?? {});
  Object.assign(env, process.env);
  // A PATH entry may be written as `%JAVA_HOME%\bin`; the variable often
  // lives only in the plugin state, so the resolved scope must win last.
  if (scope) {
    const resolved = await host
      .core()
      .resolve(scope)
      .catch(() => undefined);
    for (const [key, entry] of Object.entries(resolved?.values ?? {})) {
      if (entry?.value !== undefined) env[key] = entry.value;
    }
  }

  const values: PathValue[] = [];
  for (const source of sources) {
    if (source === "process") {
      values.push({ source, value: process.env.PATH ?? process.env.Path });
      continue;
    }
    const map = maps[source];
    if (map) {
      const key = Object.keys(map).find((name) => keyId(name) === "PATH");
      values.push({
        source,
        value: key ? map[key] : undefined,
        available: true,
        reason: key ? undefined : `${source} 作用域没有 PATH 变量`,
      });
      continue;
    }
    if (!WINDOWS && source === "user") {
      let path: string | undefined;
      try {
        path = (await host.core().resolve("user")).values[keyId("PATH")]?.value;
      } catch {
        path = undefined;
      }
      values.push({
        source,
        value: path,
        available: Boolean(path),
        reason: path ? undefined : "用户作用域没有 PATH 记录",
      });
      continue;
    }
    values.push({
      source,
      available: false,
      reason: WINDOWS ? "未组合 envSystem，无法读取该作用域" : "该平台不支持系统级 PATH",
    });
  }
  return { values, env, warnings };
}

export async function scanVersions(
  host: Host,
  id: string,
  options: {
    verify?: boolean;
    sources?: readonly string[];
    includePath?: boolean;
    scope?: string;
  } = {},
): Promise<RuntimeScan> {
  await host.loaded;
  const spec = host.spec(id);
  const kind = await host.adapter(spec);
  const settings = host.pathSettingsNow();
  const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
  const sources = host.normalizeSources(options.sources ?? settings.sources);
  const includePath = options.includePath !== false;
  const extraRoots = [...settings.roots, ...(spec.installRoots ?? [])];
  const probe = await host.pathProbe({
    runtimeIds: [id],
    sources,
    // `includePath` only controls PATH hits; manual roots stay in the scan.
    roots: extraRoots,
    verify: options.verify ?? settings.verify,
    scope: options.scope,
  });
  const warnings = [...probe.warnings];
  const verifyDeadline = Date.now() + host.config.probeBudgetMs;
  let verifySkipped = 0;

  const rows: RuntimeScanRow[] = [];
  for (const version of await host.installedVersions(spec)) {
    const path = await host.versionPath(spec, version);
    rows.push({
      version,
      display: version.includes(".") ? `v${version}` : version,
      path,
      origins: ["root"],
      verified: false,
      active: false,
    });
  }
  for (const root of extraRoots) {
    // A manual root may itself be one install (…/v24.11.0). Its children are
    // bin/lib, not versions; scanning them would add a bogus `…/bin` row.
    if (parseVersion(folderVersion(root) ?? "")) continue;
    for (const name of await host.safeReaddir(root)) {
      const dir = join(root, name);
      const version = folderVersion(dir);
      if (!version) continue;
      const probed = await probeDirectory(dir, [spec], { verify: false, windows: WINDOWS });
      if (probed.hits.length === 0) continue;
      rows.push({
        version,
        display: version.includes(".") ? `v${version}` : version,
        path: dir,
        origins: ["manual"],
        verified: false,
        active: false,
      });
    }
  }
  if (includePath) {
    for (const segment of probe.segments) {
      if (segment.duplicate || segment.companion) continue;
      for (const hit of segment.hits) {
        if (hit.runtimeId !== id) continue;
        const detected = hit.version ?? folderVersion(segment.dir);
        rows.push({
          version: detected ?? "",
          display: detected ? (detected.includes(".") ? `v${detected}` : detected) : "未知版本",
          path: segment.dir,
          origins: [segment.source === "manual" ? "manual" : "path"],
          verified: hit.verified,
          reported: hit.version,
          pathIndex: segment.source === "manual" ? undefined : segment.index,
          active: false,
        });
      }
    }
  }

  const merged = new Map<string, RuntimeScanRow>();
  for (const row of rows) {
    const key = normalizeSegment(row.path, WINDOWS);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, row);
      continue;
    }
    for (const origin of row.origins) {
      if (!existing.origins.includes(origin)) existing.origins.push(origin);
    }
    existing.verified ||= row.verified;
    existing.reported ??= row.reported;
    existing.pathIndex ??= row.pathIndex;
    if (!existing.version.includes(".") && row.version.includes(".")) {
      existing.version = row.version;
      existing.display = row.display;
    }
  }
  const mergedRows = [...merged.values()];

  const activeSegment = probe.segments.find(
    (segment) =>
      segment.source !== "manual" &&
      !segment.duplicate &&
      !segment.companion &&
      segment.hits.some((hit) => hit.runtimeId === id && !hit.shadowed),
  );
  const activePath = activeSegment?.dir;
  const activeVersion = activeSegment?.hits.find((hit) => hit.runtimeId === id)?.version;

  for (const row of mergedRows) {
    const exeDir = row.origins.includes("path") ? row.path : exeDirOf(row.path, binSubdir);
    row.active = Boolean(
      activePath && normalizeSegment(exeDir, WINDOWS) === normalizeSegment(activePath, WINDOWS),
    );
    if (options.verify === false) continue;
    if (row.verified) continue;
    if (Date.now() >= verifyDeadline) {
      verifySkipped += 1;
      continue;
    }
    // A manual directory may already be the executable folder, while a root
    // version directory keeps its binaries one level down.
    const candidates = row.origins.includes("path")
      ? [row.path]
      : [exeDirOf(row.path, binSubdir), row.path];
    let hit: { version?: string; verified: boolean; error?: string } | undefined;
    for (const dir of new Set(candidates)) {
      const probed = await probeDirectory(dir, [spec], {
        verify: true,
        timeoutMs: host.config.probeTimeoutMs,
        windows: WINDOWS,
      });
      hit = probed.hits[0];
      if (hit) break;
    }
    if (!hit) {
      row.error = `缺少 ${spec.exe}`;
      continue;
    }
    row.verified = hit.verified;
    row.reported = hit.version;
    if (hit.error) row.error = hit.error;
    const expected = parseVersion(row.version);
    const reported = hit.version ? parseVersion(hit.version) : undefined;
    if (expected && reported) {
      row.matches = compareVersions(expected, reported) === 0;
      if (!row.matches) {
        warnings.push(
          `${id} ${row.path}：目录版本 ${row.version} 与可执行文件报告的 ${hit.version} 不一致`,
        );
      }
    }
  }

  if (verifySkipped > 0) {
    warnings.push(`版本校验已超时，${verifySkipped} 个版本仅按目录名推断`);
  }

  mergedRows.sort((left, right) => compareVersions(right.version, left.version));
  let activeRow = mergedRows.find((row) => row.active);
  if (!activeRow) {
    // No PATH winner: the scope ledger or env key still names the current
    // version, so the table must not look like nothing is selected.
    const chosen = await host.current(id, options.scope ?? "user").catch(() => undefined);
    const wanted = chosen ? parseVersion(chosen) : undefined;
    if (wanted) {
      activeRow = mergedRows.find((row) => {
        const value = parseVersion(row.version);
        return Boolean(value && compareVersions(value, wanted) === 0);
      });
      if (activeRow) activeRow.active = true;
    }
  }
  return {
    runtimeId: id,
    root: await host.root(spec),
    activePath,
    activeVersion: activeRow?.version || activeVersion || undefined,
    rows: mergedRows,
    conflicts: probe.conflicts,
    warnings,
  };
}

export async function resolveOnPath(
  host: Host,
  id: string,
  options: { sources?: readonly string[]; scope?: string; verify?: boolean } = {},
): Promise<PathResolution> {
  await host.loaded;
  const spec = host.spec(id);
  const probe = await host.pathProbe({
    runtimeIds: [id],
    sources: options.sources,
    roots: [],
    verify: options.verify !== false,
    scope: options.scope,
  });
  const segment = probe.segments.find(
    (row) =>
      !row.duplicate &&
      !row.companion &&
      row.hits.some((hit) => hit.runtimeId === id && !hit.shadowed),
  );
  if (segment) {
    const hit = segment.hits.find((row) => row.runtimeId === id)!;
    return {
      runtimeId: id,
      dir: segment.dir,
      exePath: join(segment.dir, hit.exe),
      version: hit.version,
      verified: hit.verified,
      source: "path",
      segmentIndex: segment.index,
      warnings: probe.warnings,
    };
  }
  const home = await host
    .core()
    .resolve(options.scope ?? "user")
    .then((view) => view.values[keyId(spec.envKey)]?.value)
    .catch(() => undefined);
  if (home) {
    const dir = (await host.isDirectory(join(home, spec.binSubdir || "")))
      ? join(home, spec.binSubdir || "")
      : home;
    const hits = await matchExecutables(dir, [spec], WINDOWS);
    if (hits.length > 0) {
      return {
        runtimeId: id,
        dir,
        exePath: join(dir, hits[0]!.exe),
        version: folderVersion(home) ?? parseVersion(home),
        verified: false,
        source: "env",
        warnings: probe.warnings,
      };
    }
  }
  return { runtimeId: id, verified: false, warnings: probe.warnings };
}
