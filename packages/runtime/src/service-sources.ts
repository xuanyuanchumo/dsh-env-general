// R43: sourceDomain domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { readdir } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";
import { EnvError, ErrorCode } from "dsh-env-core";
import { adapterBinSubdir, adapterInstalled, adapterVersionPath } from "./adapters.js";
import { normalizeSourceInput } from "./source-validation.js";
import { type RuntimeSpec, type SourceProbe, type SourceSpec, type SourceView } from "./types.js";
import { compareVersions, parseVersion, parseVersionName } from "./versions.js";
import {
  metricsAuditRows,
  metricsSnapshot,
  type MetricAuditRow,
  type RuntimeMetrics,
} from "./metrics.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "adapter"
  | "adapterCache"
  | "config"
  | "doc"
  | "emit"
  | "exists"
  | "installedCache"
  | "installedVersions"
  | "loaded"
  | "locationCache"
  | "nativeLocations"
  | "rootCache"
  | "runCommand"
  | "saveDoc"
  | "sourceIndex"
  | "sourceViews"
  | "sourcesFor"
  | "spec"
  | "tryVersion"
  | "versionPath"
  | "versionPathCache"
>;

export function sourcesFor(host: Host, spec: RuntimeSpec): SourceSpec[] {
  return [...spec.sources, ...(host.doc.sources[spec.id] ?? [])];
}

export function sourceViews(host: Host, spec: RuntimeSpec): SourceView[] {
  return [
    ...spec.sources.map((source) => {
      const health = host.sourceIndex.healthByKey(host.sourceIndex.key(spec.id, source));
      return {
        ...source,
        builtin: true,
        health,
        score: host.sourceIndex.score(source, health),
      };
    }),
    ...(host.doc.sources[spec.id] ?? []).map((source) => {
      const health = host.sourceIndex.healthByKey(host.sourceIndex.key(spec.id, source));
      return {
        ...source,
        builtin: false,
        health,
        score: host.sourceIndex.score(source, health),
      };
    }),
  ];
}

export function metrics(_host: Host): RuntimeMetrics {
  return metricsSnapshot();
}

export function metricsAudit(_host: Host): { generatedAt: string; rows: MetricAuditRow[] } {
  return metricsAuditRows();
}

export async function sources(host: Host, runtimeId: string): Promise<SourceView[]> {
  await host.loaded;
  return host.sourceViews(host.spec(runtimeId));
}

export async function nativeLocations(
  host: Host,
  spec: RuntimeSpec,
  force = false,
): Promise<Map<string, string>> {
  const cached = host.locationCache.get(spec.id);
  if (!force && cached && Date.now() - cached.at < host.config.runtimeCacheMs) {
    return cached.locations;
  }
  const found = new Map<string, { dir: string; rank: number }>();
  const roots = [
    ...new Set([spec.root, ...(spec.installRoots ?? [])].map((item) => resolvePath(item))),
  ];
  for (const root of roots) {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = join(root, entry.name);
      const binary = join(dir, spec.binSubdir, spec.exe);
      if (!(await host.exists(binary))) continue;
      const named = parseVersion(entry.name);
      let version = named;
      // Prefer the binary's exact patch only when the directory name cannot
      // provide a full semver. Full-name versions remain authoritative.
      let rank = named ? 0 : 3;
      if (!version && spec.probeUnknown === true) {
        const raw = await host.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
        const probed = raw ? parseVersion(raw) : undefined;
        if (probed) {
          version = probed;
          rank = 1;
        }
      }
      if (!version) {
        const fromName = parseVersionName(entry.name, spec.id);
        if (!fromName) continue;
        version = fromName;
        rank = 2;
      }
      const existing = found.get(version);
      if (!existing || rank < existing.rank) found.set(version, { dir, rank });
    }
  }
  const locations = new Map([...found].map(([version, entry]) => [version, entry.dir] as const));
  host.locationCache.set(spec.id, { at: Date.now(), locations });
  return locations;
}

export async function installedVersions(
  host: Host,
  spec: RuntimeSpec,
  force = false,
): Promise<string[]> {
  const cached = host.installedCache.get(spec.id);
  if (!force && cached && Date.now() - cached.at < host.config.runtimeCacheMs) {
    return [...cached.versions];
  }
  const kind = await host.adapter(spec);
  // Native copies may exist beside an external manager because install falls
  // back to the built-in downloader when the manager cannot fetch a version.
  const native = [...(await host.nativeLocations(spec, force)).keys()];
  let versions: string[] = native;
  if (kind !== "native") {
    try {
      versions = [...new Set([...(await adapterInstalled(kind, host.runCommand)), ...native])];
    } catch {
      versions = native;
    }
  }
  versions = [...versions].sort((a, b) => compareVersions(b, a));
  host.installedCache.set(spec.id, { at: Date.now(), versions });
  return [...versions];
}

export function invalidateRuntime(host: Host, id: string): void {
  host.installedCache.delete(id);
  host.locationCache.delete(id);
  host.adapterCache.delete(id);
  host.rootCache.delete(id);
  for (const key of host.versionPathCache.keys()) {
    if (key.startsWith(`${id}@`)) host.versionPathCache.delete(key);
  }
}

export async function canonicalVersion(
  host: Host,
  spec: RuntimeSpec,
  version: string,
): Promise<string> {
  const installed = await host.installedVersions(spec);
  return (
    installed.find((item) => item === version) ??
    installed.find((item) => item.startsWith(`${version}.`)) ??
    installed.find((item) => item.startsWith(`${version}-`)) ??
    version
  );
}

export async function versionPath(host: Host, spec: RuntimeSpec, version: string): Promise<string> {
  const cacheKey = `${spec.id}@${version}`;
  const cached = host.versionPathCache.get(cacheKey);
  if (cached) return cached;
  const kind = await host.adapter(spec);
  // Prefer a plugin-managed native copy when both layouts exist for the same
  // version, so a manager fallback and explicit selection stay deterministic.
  const native = (await host.nativeLocations(spec)).get(version);
  const path =
    native ??
    (kind === "native"
      ? join(spec.root, version)
      : await adapterVersionPath(kind, version, host.runCommand));
  host.versionPathCache.set(cacheKey, path);
  return path;
}

export async function binaryPath(host: Host, spec: RuntimeSpec, version: string): Promise<string> {
  const kind = await host.adapter(spec);
  const dir = await host.versionPath(spec, version);
  // A fallback native install lives under the plugin root and follows the
  // family's own layout, even when the family normally delegates to a manager
  // with a different bin directory convention.
  const native = (await host.nativeLocations(spec)).get(version);
  const usesNativeLayout =
    kind === "native" || (native !== undefined && resolvePath(native) === resolvePath(dir));
  const binSubdir = usesNativeLayout ? spec.binSubdir : adapterBinSubdir(kind);
  return join(dir, binSubdir, spec.exe);
}

export function versionOfSegment(host: Host, segment: string): string {
  const parts = segment.split(/[\\/]/).filter(Boolean);
  const base = parts.pop() ?? segment;
  const parent = parts.pop();
  return parseVersion(base) ?? (parent ? parseVersion(parent) : undefined) ?? base;
}

export async function addSource(
  host: Host,
  runtimeId: string,
  source: SourceSpec,
): Promise<SourceSpec> {
  await host.loaded;
  const next = normalizeSourceInput(runtimeId, source, host.spec(runtimeId).sources);
  const userSources = host.doc.sources[runtimeId] ?? [];
  // Re-adding the same id updates the user source instead of duplicating it.
  host.doc.sources[runtimeId] = [...userSources.filter((item) => item.id !== source.id), next];
  await host.saveDoc();
  host.sourceIndex.invalidate(runtimeId);
  host.emit("runtime/source-added", { runtimeId, source: next });
  return next;
}

export async function removeSource(
  host: Host,
  runtimeId: string,
  sourceId: string,
): Promise<{ runtimeId: string; sourceId: string; removed: boolean }> {
  await host.loaded;
  const spec = host.spec(runtimeId);
  if (spec.sources.some((item) => item.id === sourceId)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `source ${sourceId} is built into ${runtimeId}; change it in Config`,
    );
  }
  const current = host.doc.sources[runtimeId] ?? [];
  const next = current.filter((item) => item.id !== sourceId);
  if (next.length === current.length) {
    throw new EnvError(ErrorCode.valueInvalid, `source ${sourceId} not found for ${runtimeId}`);
  }
  if (next.length > 0) host.doc.sources[runtimeId] = next;
  else delete host.doc.sources[runtimeId];
  host.sourceIndex.forgetSequences(runtimeId, sourceId);
  await host.saveDoc();
  host.sourceIndex.invalidate(runtimeId);
  host.emit("runtime/source-removed", { runtimeId, sourceId });
  return { runtimeId, sourceId, removed: true };
}

export async function testSources(
  host: Host,
  runtimeId: string,
  sourceId?: string,
): Promise<SourceProbe[]> {
  await host.loaded;
  const spec = host.spec(runtimeId);
  const sources = host.sourcesFor(spec).filter((item) => !sourceId || item.id === sourceId);
  const rows: SourceProbe[] = [];
  for (const source of sources) {
    rows.push(await host.sourceIndex.probe(runtimeId, source));
  }
  return rows;
}
