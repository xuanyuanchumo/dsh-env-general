// R43: versions domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { stat } from "node:fs/promises";
import { resolve as resolvePath, sep } from "node:path";
import { EnvError, ErrorCode } from "dsh-env-core";
import { adapterRemote } from "./adapters.js";
import { type RuntimeSpec, type RuntimeVersionsResult, type VersionInfo } from "./types.js";
import { compareVersions, selectVersion, sortVersions } from "./versions.js";
import { scanVersionFiles } from "./version-files.js";
import {
  type VersionFileAction,
  type VersionFileApplyResult,
  type VersionFilePreview,
  type VersionFilePreviewRow,
} from "./config.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "active"
  | "adapter"
  | "allSpecs"
  | "config"
  | "core"
  | "current"
  | "installedVersions"
  | "loaded"
  | "nativeLocations"
  | "previewVersionFiles"
  | "readOsVersion"
  | "root"
  | "runCommand"
  | "sourceIndex"
  | "sourcesFor"
  | "spec"
  | "use"
  | "versionFromEnvValues"
  | "versionOfSegment"
  | "versionPath"
>;

export async function active(
  host: Host,
  spec: RuntimeSpec,
  preloaded?: { sys?: Record<string, string>; user?: Record<string, string> },
): Promise<string | undefined> {
  if (preloaded) {
    for (const osScope of ["sys", "user"] as const) {
      const values = preloaded[osScope];
      if (values) {
        const fromOs = await host.versionFromEnvValues(spec, values);
        if (fromOs) return fromOs;
      }
    }
  } else {
    for (const osScope of ["sys", "user"] as const) {
      const fromOs = await host.readOsVersion(spec, osScope);
      if (fromOs) return fromOs;
    }
  }
  const core = host.core();
  for (const scope of ["project", "session", "profile", "dshGlobal", "sys", "user"]) {
    try {
      const ledger = await core.ledger(scope);
      const managed = ledger.managed[spec.id];
      if (managed) return host.versionOfSegment(managed);
    } catch {
      // Unknown scopes are normal in a fresh project.
    }
  }
  return undefined;
}

export async function versions(
  host: Host,
  id: string,
  options: { prerelease?: boolean; force?: boolean } = {},
): Promise<RuntimeVersionsResult> {
  await host.loaded;
  const spec = host.spec(id);
  const kind = await host.adapter(spec);
  const installed = new Set(await host.installedVersions(spec));
  const active = await host.active(spec);
  const root = resolvePath(spec.root);
  const adapterRoot = kind === "native" ? root : resolvePath(await host.root(spec));
  const internalPath = (target: string): boolean => {
    const normalized = resolvePath(target);
    return [root, adapterRoot].some(
      (base) => normalized === base || normalized.startsWith(`${base}${sep}`),
    );
  };
  const rows = new Map<string, VersionInfo>();
  for (const version of installed) {
    const path = await host.versionPath(spec, version);
    rows.set(version, {
      version,
      display: version.includes(".") ? `v${version}` : version,
      installed: true,
      path,
      external: !internalPath(path),
      active: active === version,
    });
  }
  let warning: string | undefined;
  if (!host.config.offline) {
    if (
      kind === "pyenv" ||
      kind === "pyenv-win" ||
      kind === "rustup" ||
      kind === "sdkman" ||
      kind === "gvm" ||
      kind === "fnm"
    ) {
      try {
        for (const version of await adapterRemote(
          kind,
          host.runCommand,
          host.config.indexTimeoutMs,
        )) {
          if (rows.has(version)) continue;
          rows.set(version, {
            version,
            display: version.includes(".") ? `v${version}` : version,
            installed: false,
            active: active === version,
          });
        }
      } catch (error) {
        warning = (error as Error).message;
      }
    } else {
      const sources = host.sourcesFor(spec);
      if (sources.length === 0) {
        warning = `no source configured for ${id}; showing installed versions only`;
      } else {
        // Try the highest-scored source first: its download URL and checksum
        // describe the artifact `install` will actually pick. A lower-ranked
        // mirror only fills rows the preferred source does not carry.
        const ranked = sources
          .map((source) => ({
            source,
            score: host.sourceIndex.score(
              source,
              host.sourceIndex.healthByKey(host.sourceIndex.key(id, source)),
            ),
          }))
          .sort((left, right) => right.score - left.score);
        const results = await Promise.allSettled(
          ranked.map(({ source }) =>
            host.sourceIndex.indexFor(id, source, undefined, options.force === true),
          ),
        );
        for (const [index, result] of results.entries()) {
          const source = ranked[index]!.source;
          if (result.status === "rejected") {
            warning ??= (result.reason as Error).message;
            continue;
          }
          const health = host.sourceIndex.healthByKey(host.sourceIndex.key(id, source));
          if (health?.stale) {
            warning ??= `索引 ${source.id} 离线，使用缓存：${health.error ?? "unknown"}`;
          }
          for (const entry of result.value) {
            const existing = rows.get(entry.version);
            if (existing?.url) continue;
            rows.set(entry.version, {
              version: entry.version,
              display: `v${entry.version}`,
              url: entry.url,
              sha256: entry.sha256,
              sha512: entry.sha512,
              size: entry.size,
              installed: existing?.installed ?? false,
              path: existing?.path,
              external: existing?.external,
              active: active === entry.version,
              sourceId: source.id,
              lts: entry.lts ?? existing?.lts,
              channel: entry.channel ?? existing?.channel,
            });
          }
        }
      }
    }
  }
  const stableOnly = options.prerelease !== true;
  const rowsOut = [...rows.values()].filter(
    (row) => row.installed || !stableOnly || !row.version.includes("-"),
  );
  const nativeInstalled = [...(await host.nativeLocations(spec)).keys()].sort((a, b) =>
    compareVersions(b, a),
  );
  return {
    versions: sortVersions(rowsOut),
    warning,
    adapter: kind,
    root: adapterRoot,
    nativeRoot: root,
    ...(kind === "native" ? {} : { adapterRoot }),
    nativeInstalled,
  };
}

export async function previewVersionFiles(
  host: Host,
  cwd: string,
  scope = "project",
): Promise<VersionFilePreview> {
  await host.loaded;
  const root = resolvePath(cwd);
  let info;
  try {
    info = await stat(root);
  } catch {
    throw new EnvError(ErrorCode.valueInvalid, `project directory not found: ${cwd}`);
  }
  if (!info.isDirectory()) {
    throw new EnvError(ErrorCode.valueInvalid, `project path is not a directory: ${cwd}`);
  }
  const scan = await scanVersionFiles(root);
  const known = new Set(host.allSpecs().map((item) => item.id));
  const rows: VersionFilePreviewRow[] = [];
  for (const pin of scan.pins) {
    if (!known.has(pin.runtimeId)) {
      rows.push({
        ...pin,
        installed: false,
        action: "missing-runtime",
        note: `未配置 ${pin.runtimeId} 运行时族`,
      });
      continue;
    }
    const spec = host.spec(pin.runtimeId);
    const installed = await host.installedVersions(spec);
    const resolved =
      installed.find((version) => version === pin.requested) ??
      selectVersion(
        installed.map((version) => ({ version })),
        pin.requested,
      )?.row.version;
    const current = await host.current(pin.runtimeId, scope).catch(() => undefined);
    const action: VersionFileAction = pin.shadowed
      ? "shadowed"
      : !resolved
        ? pin.range
          ? "range-unmatched"
          : "install"
        : current === resolved
          ? "current"
          : "use";
    rows.push({
      ...pin,
      installed: resolved !== undefined,
      resolved,
      current,
      action,
      note:
        action === "install"
          ? `未安装 ${pin.requested}；先运行 runtime_install`
          : action === "range-unmatched"
            ? `兼容范围 ${pin.requested} 未匹配已安装版本；不会自动安装范围`
            : pin.shadowed
              ? "被更高优先级的文件覆盖"
              : undefined,
    });
  }
  return {
    root,
    scope,
    files: scan.files,
    pins: rows,
    warnings: scan.warnings,
  };
}

export async function applyVersionFiles(
  host: Host,
  cwd: string,
  scope: string,
  options: { apply?: boolean; runtimes?: string[]; force?: boolean } = {},
): Promise<VersionFileApplyResult> {
  const preview = await host.previewVersionFiles(cwd, scope);
  const applied: VersionFileApplyResult["applied"] = [];
  const skipped: VersionFileApplyResult["skipped"] = [];
  if (options.apply !== true) return { ...preview, applied, skipped };
  const wanted = new Set((options.runtimes ?? []).map((id) => id.trim()).filter(Boolean));
  const done = new Set<string>();
  for (const row of preview.pins) {
    if (done.has(row.runtimeId)) {
      if (row.shadowed) {
        skipped.push({
          runtimeId: row.runtimeId,
          requested: row.requested,
          reason: "被更高优先级的文件覆盖",
        });
      }
      continue;
    }
    done.add(row.runtimeId);
    if (wanted.size > 0 && !wanted.has(row.runtimeId)) {
      skipped.push({ runtimeId: row.runtimeId, requested: row.requested, reason: "未选择" });
      continue;
    }
    if (row.action === "current") {
      skipped.push({
        runtimeId: row.runtimeId,
        requested: row.requested,
        reason: "已是当前版本",
      });
      continue;
    }
    if (row.action !== "use" || !row.resolved) {
      skipped.push({
        runtimeId: row.runtimeId,
        requested: row.requested,
        reason: row.note ?? "不可应用",
      });
      continue;
    }
    try {
      await host.use(row.runtimeId, row.resolved, scope, {
        force: options.force,
        actor: "tool:runtime_import",
      });
      applied.push({ runtimeId: row.runtimeId, version: row.resolved, scope });
    } catch (error) {
      skipped.push({
        runtimeId: row.runtimeId,
        requested: row.requested,
        reason: (error as Error).message,
      });
    }
  }
  return { ...preview, applied, skipped };
}
