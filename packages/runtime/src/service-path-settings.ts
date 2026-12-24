// R43: pathSettings domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { resolve as resolvePath } from "node:path";
import { EnvError, ErrorCode, joinPath, keyId, normalizeSegment, splitPath } from "dsh-env-core";
import { type SystemTarget } from "dsh-env-system";
import {
  PATH_SCOPES,
  probePath,
  type PathProbeResult,
  type PathScopeId,
  type VersionRunner,
} from "./pathprobe.js";
import { type PathScanSettings, type PathScope } from "./types.js";
import { MAX_MANUAL_ROOTS, WINDOWS } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "allSpecs"
  | "cleanRoots"
  | "companionSegments"
  | "config"
  | "core"
  | "pluginContext"
  | "doc"
  | "emit"
  | "isDirectory"
  | "loaded"
  | "normalizeSources"
  | "pathSettingsNow"
  | "readOsScopeValues"
  | "readPathScopes"
  | "saveDoc"
  | "spec"
  | "systemTarget"
>;

export async function pathProbe(
  host: Host,
  options: {
    sources?: readonly string[];
    roots?: readonly string[];
    verify?: boolean;
    runtimeIds?: readonly string[];
    scope?: string;
    timeoutMs?: number;
    budgetMs?: number;
    maxVerifyRuns?: number;
    runner?: VersionRunner;
  } = {},
): Promise<PathProbeResult> {
  await host.loaded;
  const settings = host.pathSettingsNow();
  const sources = host.normalizeSources(options.sources ?? settings.sources);
  const roots = (options.roots ?? settings.roots).slice(0, MAX_MANUAL_ROOTS);
  const specs =
    options.runtimeIds && options.runtimeIds.length > 0
      ? options.runtimeIds.map((id) => host.spec(id))
      : host.allSpecs();
  const read = await host.readPathScopes(sources, options.scope);
  const managed = await host
    .core()
    .ledger(options.scope ?? "user")
    .then((ledger) => ledger.managed)
    .catch(() => ({}));
  const result = await probePath({
    paths: read.values,
    manualRoots: roots,
    specs,
    verify: options.verify ?? settings.verify,
    timeoutMs: options.timeoutMs ?? host.config.probeTimeoutMs,
    budgetMs: options.budgetMs ?? host.config.probeBudgetMs,
    maxVerifyRuns: options.maxVerifyRuns,
    env: read.env,
    managed,
    companions: host.companionSegments(managed, read.env),
    windows: WINDOWS,
    runner: options.runner,
  });
  result.warnings.unshift(...read.warnings);
  return result;
}

export async function pathSettings(host: Host): Promise<PathScanSettings> {
  await host.loaded;
  return host.pathSettingsNow();
}

export function pathSettingsNow(host: Host): PathScanSettings {
  const stored = host.doc.pathScan;
  const sources = (stored?.sources ?? ["process", "user"]).filter((item): item is PathScope =>
    PATH_SCOPES.includes(item as PathScopeId),
  );
  return {
    sources: sources.length > 0 ? [...new Set(sources)] : ["process", "user"],
    roots: [
      ...new Set(
        (stored?.roots ?? [])
          .map((root) => root.trim())
          .filter(Boolean)
          .slice(0, MAX_MANUAL_ROOTS),
      ),
    ],
    verify: stored?.verify !== false,
  };
}

export function normalizeSources(host: Host, sources: readonly string[]): PathScope[] {
  if (sources.length === 0) return ["process", "user"];
  const next: PathScope[] = [];
  for (const source of sources) {
    if (!PATH_SCOPES.includes(source as PathScopeId)) {
      throw new EnvError(ErrorCode.valueInvalid, `unknown PATH scope: ${source}`);
    }
    next.push(source as PathScope);
  }
  return [...new Set(next)];
}

export function cleanRoots(host: Host, roots: readonly string[]): string[] {
  const kept: string[] = [];
  for (const root of roots) {
    const text = root.trim();
    if (!text) continue;
    const dir = resolvePath(text);
    const key = normalizeSegment(dir, WINDOWS);
    if (kept.some((item) => normalizeSegment(item, WINDOWS) === key)) continue;
    if (kept.length >= MAX_MANUAL_ROOTS) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `manual directories are capped at ${MAX_MANUAL_ROOTS}; remove one first`,
      );
    }
    kept.push(dir);
  }
  return kept;
}

export async function setPathSettings(
  host: Host,
  patch: {
    sources?: readonly string[];
    roots?: readonly string[];
    verify?: boolean;
    addRoot?: string;
    removeRoot?: string;
  } = {},
): Promise<PathScanSettings> {
  await host.loaded;
  const current = host.pathSettingsNow();
  const next: PathScanSettings = {
    sources: patch.sources ? host.normalizeSources(patch.sources) : current.sources,
    roots: patch.roots ? host.cleanRoots(patch.roots) : [...current.roots],
    verify: patch.verify ?? current.verify,
  };
  if (patch.addRoot?.trim()) {
    const dir = resolvePath(patch.addRoot.trim());
    if (!(await host.isDirectory(dir))) {
      throw new EnvError(ErrorCode.valueInvalid, `manual root is not a directory: ${dir}`);
    }
    next.roots = host.cleanRoots([...next.roots, dir]);
  }
  if (patch.removeRoot?.trim()) {
    const dir = patch.removeRoot.trim();
    next.roots = next.roots.filter(
      (root) => normalizeSegment(root, WINDOWS) !== normalizeSegment(dir, WINDOWS),
    );
  }
  host.doc.pathScan = {
    sources: next.sources,
    roots: next.roots,
    verify: next.verify,
  };
  await host.saveDoc();
  host.emit("runtime/path-settings", next);
  return next;
}

export function systemTarget(host: Host): SystemTarget | undefined {
  return (
    host.pluginContext as unknown as { get?: (name: string) => SystemTarget | undefined }
  ).get?.("envSystem");
}

export async function readOsScopeValues(
  host: Host,
  scope: "user" | "sys",
): Promise<Record<string, string> | undefined> {
  const system = host.systemTarget();
  if (!system) return undefined;
  if (scope === "sys" && !WINDOWS) return undefined;
  const capabilities = system.capabilities?.();
  if (capabilities?.reads && !capabilities.reads.includes(scope)) return undefined;
  try {
    return await system.read(scope);
  } catch {
    return undefined;
  }
}

export async function readScopeOsPath(
  host: Host,
  scope: "user" | "sys",
): Promise<string | undefined> {
  const values = await host.readOsScopeValues(scope);
  if (!values) return undefined;
  const key = Object.keys(values).find((name) => keyId(name, WINDOWS) === keyId("PATH", WINDOWS));
  return key === undefined ? undefined : values[key];
}

export function mergePathBaseline(
  host: Host,
  pluginPath: string,
  osPath: string | undefined,
): string {
  if (!osPath) return pluginPath;
  if (!pluginPath) return osPath;
  const merged = splitPath(pluginPath, WINDOWS);
  const seen = new Set(merged.map((segment) => normalizeSegment(segment, WINDOWS)));
  for (const segment of splitPath(osPath, WINDOWS)) {
    const id = normalizeSegment(segment, WINDOWS);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    merged.push(segment);
  }
  return joinPath(merged, WINDOWS);
}
