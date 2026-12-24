// R43: activation domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { basename, dirname, join, resolve as resolvePath, sep } from "node:path";
import { EnvError, ErrorCode, keyId, normalizeSegment, type ApplyResult } from "dsh-env-core";
import { syncSystemScope } from "dsh-env-system";
import { adapterBinSubdir, adapterEnvPatch, adapterRemove, isSafeVersion } from "./adapters.js";
import {
  activationEnv as pathActivationEnv,
  companionSegments as pathCompanionSegments,
  composePath as pathComposePath,
  exeSubdir as pathExeSubdir,
  managedSegments as pathManagedSegments,
  orderPath as pathOrderPath,
} from "./activation-path.js";
import { removeTree } from "./fsx.js";
import { folderVersion, matchExecutables } from "./pathprobe.js";
import { type AdapterId, type RuntimeSpec, type UseResult } from "./types.js";
import { compareVersions, parseVersion } from "./versions.js";
import { WINDOWS } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "activate"
  | "activationEnv"
  | "active"
  | "adapter"
  | "allSpecs"
  | "binaryPath"
  | "canonicalVersion"
  | "composePath"
  | "config"
  | "core"
  | "doc"
  | "emit"
  | "exists"
  | "invalidateRuntime"
  | "isDirectory"
  | "loaded"
  | "managedSegments"
  | "mergePathBaseline"
  | "newestSnapshot"
  | "orderPath"
  | "pathSegmentsFor"
  | "readScopeOsPath"
  | "root"
  | "runCommand"
  | "runtimeEnv"
  | "saveDoc"
  | "snapshotRefs"
  | "sourceIndex"
  | "spec"
  | "syncScopeKeys"
  | "systemTarget"
  | "tryVersion"
  | "undoActivation"
  | "verifyActivation"
  | "versionPath"
  | "withNotes"
>;

export async function remove(
  host: Host,
  id: string,
  version: string,
  options: { allowExternal?: boolean } = {},
): Promise<void> {
  await host.loaded;
  const spec = host.spec(id);
  const kind = await host.adapter(spec);
  const requested = kind === "native" ? parseVersion(version) : version.trim();
  if (!requested || !isSafeVersion(requested)) {
    throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
  }
  const normalized = await host.canonicalVersion(spec, requested);
  const target = await host.versionPath(spec, normalized);
  const targetPath = resolvePath(target);
  const within = (base: string): boolean =>
    targetPath === base || targetPath.startsWith(`${base}${sep}`);
  const nativeRoot = resolvePath(spec.root);
  const adapterRoot = kind === "native" ? nativeRoot : resolvePath(await host.root(spec));
  const internalRoots = [...new Set([nativeRoot, adapterRoot])];
  const roots = [
    ...new Set([...internalRoots, ...(spec.installRoots ?? []).map((item) => resolvePath(item))]),
  ];
  const owner = roots.find((item) => within(item));
  if (!owner) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `refusing to remove path outside ${internalRoots.join(" or ")}`,
    );
  }
  if (!internalRoots.includes(owner) && options.allowExternal !== true) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `${targetPath} is an external install under ${owner}; pass allowExternal to remove it`,
    );
  }
  if (host.doc.locks?.[id] === normalized) {
    throw new EnvError(
      ErrorCode.versionLocked,
      `${id} ${normalized} is locked; unlock it before removing it`,
    );
  }
  if ((await host.active(spec)) === normalized) {
    throw new EnvError(
      ErrorCode.providerFailed,
      `${id} ${normalized} is active; switch to another version first`,
    );
  }
  if (!(await host.exists(target))) {
    throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
  }
  if (kind === "native" || within(nativeRoot)) {
    await removeTree(target);
  } else {
    await adapterRemove(kind, normalized, host.runCommand, host.config.downloadTimeoutMs);
    if (await host.exists(target)) {
      throw new EnvError(ErrorCode.verifyFailed, `${id} ${normalized} is still present`);
    }
  }
  host.emit("runtime/removed", { runtimeId: id, version: normalized });
  host.invalidateRuntime(id);
  host.sourceIndex.invalidate(id);
  if (host.doc.installs?.[id]?.[normalized]) {
    delete host.doc.installs[id][normalized];
    await host.saveDoc().catch(() => {});
  }
}

export async function use(
  host: Host,
  id: string,
  version: string,
  scope: string,
  options: { force?: boolean; verify?: boolean; dryRun?: boolean; actor?: string } = {},
): Promise<UseResult> {
  await host.loaded;
  const spec = host.spec(id);
  const kind = await host.adapter(spec);
  const requested = kind === "native" ? parseVersion(version) : version.trim();
  if (!requested || !isSafeVersion(requested)) {
    throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
  }
  const normalized = await host.canonicalVersion(spec, requested);
  const locked = host.doc.locks?.[id];
  if (locked && locked !== normalized && options.force !== true) {
    throw new EnvError(
      ErrorCode.versionLocked,
      `${id} is locked to ${locked}; switch with force or unlock it first`,
    );
  }
  const target = await host.versionPath(spec, normalized);
  const binary = await host.binaryPath(spec, normalized);
  if (!(await host.exists(binary))) {
    throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
  }
  const extra = {
    ...host.runtimeEnv(spec, target, normalized),
    ...adapterEnvPatch(kind, normalized),
  };
  const result = await host.activate(spec, scope, {
    home: target,
    segment: dirname(binary),
    version: normalized,
    actor: options.actor ?? "tool:runtime_use",
    kind,
    extra,
    verifyVersion: options.verify,
    dryRun: options.dryRun,
  });
  host.emit("runtime/activated", {
    runtimeId: id,
    version: normalized,
    scope,
    path: target,
    verified: result.verified,
  });
  return result;
}

export async function usePath(
  host: Host,
  id: string,
  dir: string,
  scope: string,
  options: { force?: boolean; home?: string; verify?: boolean; dryRun?: boolean } = {},
): Promise<
  ApplyResult & {
    verified: boolean;
    reported?: string;
    warnings: string[];
    planId?: string;
    dryRun?: boolean;
  }
> {
  await host.loaded;
  const spec = host.spec(id);
  const kind = await host.adapter(spec);
  const target = resolvePath(dir);
  if (!(await host.isDirectory(target))) {
    throw new EnvError(ErrorCode.versionNotFound, `directory not found: ${target}`);
  }
  const hits = await matchExecutables(target, [spec], WINDOWS);
  if (hits.length === 0) {
    throw new EnvError(ErrorCode.versionNotFound, `${target} does not contain ${spec.exe}`);
  }
  const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
  const binName = binSubdir ? basename(binSubdir) : "";
  const home =
    options.home?.trim() ||
    (binName && normalizeSegment(basename(target), WINDOWS) === normalizeSegment(binName, WINDOWS)
      ? dirname(target)
      : target);
  const folder = folderVersion(home);
  const reported = await host.tryVersion(
    join(target, hits[0]!.exe),
    spec.versionArgs,
    spec.probeHidden !== false,
  );
  const version = folder ?? reported ?? basename(target);
  const folderParsed = folder ? parseVersion(folder) : undefined;
  const reportedParsed = reported ? parseVersion(reported) : undefined;
  const mismatch = Boolean(
    folderParsed && reportedParsed && compareVersions(folderParsed, reportedParsed) !== 0,
  );
  const locked = host.doc.locks?.[id];
  if (locked && options.force !== true) {
    const pinned = parseVersion(locked);
    const current = parseVersion(version);
    if (!pinned || !current || compareVersions(pinned, current) !== 0) {
      throw new EnvError(
        ErrorCode.versionLocked,
        `${id} is locked to ${locked}; switch with force or unlock it first`,
      );
    }
  }
  const result = await host.activate(spec, scope, {
    home,
    segment: target,
    version,
    actor: "tool:runtime_use_path",
    kind,
    extra: host.runtimeEnv(spec, home, version),
    verifyVersion: options.verify,
    dryRun: options.dryRun === true,
  });
  if (mismatch) {
    result.warnings.push(
      `目录名给出 ${folder}，但 ${spec.exe} 报告 ${reported}；记录采用目录版本 ${version}`,
    );
  }
  if (result.dryRun !== true) {
    host.emit("runtime/activated", {
      runtimeId: id,
      version,
      scope,
      path: target,
      source: "path",
      verified: result.verified,
    });
  }
  return result;
}

export function runtimeEnv(
  host: Host,
  spec: RuntimeSpec,
  home: string,
  version: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of spec.env ?? []) {
    const key = item.key.trim();
    if (!key) continue;
    out[key] = item.value.replaceAll("{home}", home).replaceAll("{version}", version);
  }
  return out;
}

export async function activate(
  host: Host,
  spec: RuntimeSpec,
  scope: string,
  options: {
    home: string;
    segment: string;
    version: string;
    actor: string;
    kind: AdapterId;
    extra: Record<string, string>;
    verifyVersion?: boolean;
    dryRun?: boolean;
  },
): Promise<
  ApplyResult & {
    verified: boolean;
    reported?: string;
    warnings: string[];
    planId?: string;
    dryRun?: boolean;
  }
> {
  const core = host.core();
  const scopeKind = scope.split(":", 1)[0];
  const osScope = scopeKind === "user" || scopeKind === "sys" ? scopeKind : undefined;
  // R23: seed the composition with the live OS PATH so an append/activation
  // keeps unmanaged system/user entries instead of replacing them.
  const osPathBefore = osScope ? await host.readScopeOsPath(osScope) : undefined;
  const resolved = await core.resolve(scope);
  const currentPath = host.mergePathBaseline(
    resolved.values[keyId("PATH")]?.value ?? "",
    osPathBefore,
  );
  const ledger = await core.ledger(scope);
  const extra = options.extra;
  const env = host.activationEnv(resolved.values, ledger.managed, spec, options.home, extra);
  const ownPaths = host.managedSegments(
    { [spec.id]: ledger.managed[spec.id] ?? options.home },
    env,
  );
  const chosen = await host.pathSegmentsFor(spec, options.kind, options.home, options.segment, env);
  const next = host.composePath(currentPath, chosen.segments, ownPaths, env);
  const ordered = host.orderPath(next, spec, ledger.managed, env);
  const keys = ["PATH", spec.envKey, ...Object.keys(extra)];
  const warnings: string[] = [];
  warnings.push(...chosen.warnings);
  if (WINDOWS && ordered.length > 8191) {
    // `reg add` receives the whole value on one command line; oversized
    // values fail late, so say it before writing.
    warnings.push(`PATH 长度 ${ordered.length} 字符，可能超过系统写入上限，建议先清理重复目录`);
  }
  const plan = await core.planBatch(
    scope,
    { PATH: ordered, [spec.envKey]: options.home, ...extra },
    { actor: options.actor, managed: { [spec.id]: options.home }, order: [spec.id] },
  );
  if (options.dryRun === true) {
    return {
      scope: plan.scope,
      revision: plan.baseRevision,
      applied: 0,
      skipped: plan.ops.length,
      diff: plan.diff,
      verified: false,
      warnings,
      planId: plan.id,
      dryRun: true,
    };
  }
  const before = await host.snapshotRefs(scope);
  const result = await core.apply(plan.id, options.actor);
  try {
    const sync = await host.syncScopeKeys(scope, keys, { allowPathShrink: false });
    if (sync && sync.written === false && sync.reason) {
      // The profile carries the change but the OS refuses it: say so instead
      // of reporting a clean activation.
      warnings.push(`系统环境未写入：${sync.reason}`);
    }
  } catch (error) {
    // The profile already carries the new value; leaving it beside an
    // unwritten OS half would read back as a different world. Undo first.
    const notes = await host.undoActivation(scope, before, keys, osPathBefore);
    throw host.withNotes(error, notes);
  }

  let reported: string | undefined;
  try {
    const verification = await host.verifyActivation(spec, scope, {
      ...options,
      segments: chosen.segments,
      expectedPath: ordered,
    });
    reported = verification.reported;
    warnings.push(...verification.warnings);
  } catch (error) {
    const notes = await host.undoActivation(scope, before, keys, osPathBefore);
    throw host.withNotes(error, notes);
  }
  return { ...result, verified: reported !== undefined, reported, warnings };
}

export function withNotes(host: Host, error: unknown, notes: readonly string[]): unknown {
  if (notes.length === 0) return error;
  if (error instanceof EnvError)
    return new EnvError(error.code, `${error.message}；${notes.join("；")}`);
  if (error instanceof Error) {
    error.message = `${error.message}；${notes.join("；")}`;
    return error;
  }
  return error;
}

export async function undoActivation(
  host: Host,
  scope: string,
  before: readonly string[],
  keys: readonly string[],
  osPathBefore?: string,
): Promise<string[]> {
  const core = host.core();
  const notes: string[] = [];
  const ref = await host.newestSnapshot(scope, before);
  if (!ref) {
    notes.push("没有可用快照，未回滚");
    return notes;
  }
  try {
    await core.rollback?.(ref);
    notes.push(`已回滚到快照 ${ref}`);
  } catch (error) {
    notes.push(`回滚到 ${ref} 失败：${(error as Error).message}`);
  }
  await host.syncScopeKeys(scope, keys, { allowPathShrink: false }).catch((error: Error) => {
    notes.push(`回滚后同步系统环境失败：${error.message}`);
  });
  const scopeKind = scope.split(":", 1)[0];
  if ((scopeKind === "user" || scopeKind === "sys") && osPathBefore !== undefined) {
    try {
      const restored = await syncSystemScope(host.systemTarget()!, scope, [
        {
          key: "PATH",
          value: osPathBefore,
          strategy: "replace",
          allowPathShrink: true,
        },
      ]);
      if (restored?.written) notes.push("已恢复操作前的操作系统 PATH");
    } catch (error) {
      notes.push(`恢复操作前系统 PATH 失败：${(error as Error).message}`);
    }
  }
  return notes;
}

export function managedSegments(
  host: Host,
  managed: Record<string, string>,
  env: Record<string, string | undefined>,
): string[] {
  return pathManagedSegments(host.allSpecs(), managed, env);
}

export function companionSegments(
  host: Host,
  managed: Record<string, string>,
  env: Record<string, string | undefined>,
): Record<string, string[]> {
  return pathCompanionSegments(host.allSpecs(), managed, env);
}

export function exeSubdir(host: Host, spec: RuntimeSpec, kind: AdapterId): string {
  return pathExeSubdir(spec, kind);
}

export function activationEnv(
  host: Host,
  values: Record<string, { value?: string } | undefined>,
  managed: Record<string, string>,
  spec: RuntimeSpec,
  home: string,
  extra: Record<string, string>,
): Record<string, string | undefined> {
  return pathActivationEnv(host.allSpecs(), values, managed, spec, home, extra);
}

export function composePath(
  host: Host,
  current: string,
  next: readonly string[],
  own: readonly string[],
  env: Record<string, string | undefined>,
): string {
  return pathComposePath(current, next, own, env);
}

export function orderPath(
  host: Host,
  current: string,
  spec: RuntimeSpec,
  managed: Record<string, string>,
  env: Record<string, string | undefined>,
): string {
  return pathOrderPath(host.allSpecs(), current, spec, managed, env);
}
