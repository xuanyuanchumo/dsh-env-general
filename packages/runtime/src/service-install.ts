// R43: install domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { mkdir } from "node:fs/promises";
import { join, resolve as resolvePath, sep } from "node:path";
import { EnvError, ErrorCode } from "dsh-env-core";
import {
  archiveNameFor,
  download,
  extractArchive,
  isFatalTransferError,
  sweepCache,
} from "./download.js";
import { adapterInstall, adapterVersionPath, isSafeVersion } from "./adapters.js";
import type { IndexEntry } from "./sources.js";
import { removeFile, removeTree } from "./fsx.js";
import { type InstallResult, type SourceSpec } from "./types.js";
import { compareVersions, parseExactVersion, parseVersion, selectVersion } from "./versions.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "adapter"
  | "binaryPath"
  | "canonicalVersion"
  | "config"
  | "emit"
  | "exists"
  | "installedVersions"
  | "invalidateRuntime"
  | "launchersFor"
  | "loaded"
  | "lock"
  | "materializeLaunchers"
  | "nativeLocations"
  | "recordInstall"
  | "root"
  | "runCommand"
  | "sourceIndex"
  | "sourcesFor"
  | "spec"
  | "tryVersion"
  | "versions"
>;

export async function install(
  host: Host,
  id: string,
  version: string,
  sourceId?: string,
  signal?: AbortSignal,
  onProgress?: (line: string) => void,
  expected?: { sourceId?: string; sha256?: string; sha512?: string },
): Promise<InstallResult> {
  await host.loaded;
  const spec = host.spec(id);
  if (sourceId && expected?.sourceId && sourceId !== expected.sourceId) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `source ${sourceId} does not match lock source ${expected.sourceId}`,
    );
  }
  const wantedSource = sourceId ?? expected?.sourceId;
  const kind = await host.adapter(spec);
  const nativeRoot = resolvePath(spec.root);
  const adapterRoot = kind === "native" ? nativeRoot : resolvePath(await host.root(spec));
  const within = (base: string, target: string): boolean => {
    const normalized = resolvePath(target);
    return normalized === base || normalized.startsWith(`${base}${sep}`);
  };
  let requested = kind === "native" ? parseExactVersion(version) : version.trim();
  if (kind === "native" && !requested) {
    const rows = await host.versions(id, { prerelease: true });
    const picked = selectVersion(rows.versions, version);
    if (!picked) {
      throw new EnvError(ErrorCode.versionNotFound, `${id} has no version matching ${version}`);
    }
    requested = picked.row.version;
    onProgress?.(`版本 ${version} 解析为 ${requested}（${picked.matchedBy}）`);
  }
  if (!requested || !isSafeVersion(requested)) {
    throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
  }
  return host.lock(`${id}@${requested}`, async () => {
    const installed = await host.installedVersions(spec);
    const canonical =
      installed.find((item) => item === requested) ??
      installed.find((item) => item.startsWith(`${requested}.`)) ??
      installed.find((item) => item.startsWith(`${requested}-`));
    let targetVersion = canonical ?? requested;
    let existingIsNative = kind === "native";
    let existing: string;
    const nativeHit = (await host.nativeLocations(spec)).get(targetVersion);
    if (nativeHit) {
      existing = nativeHit;
      existingIsNative = true;
    } else if (kind === "native") {
      existing = join(spec.root, requested);
      existingIsNative = true;
    } else {
      existing = await adapterVersionPath(kind, targetVersion, host.runCommand);
    }
    const tryReuse = async (): Promise<InstallResult | undefined> => {
      if (!(await host.exists(existing))) return undefined;
      const ready =
        spec.launchers && spec.launchers.length > 0
          ? await host.exists(await host.binaryPath(spec, targetVersion))
          : true;
      if (ready) {
        return {
          runtimeId: id,
          version: targetVersion,
          path: existing,
          bytes: 0,
          source: "installed",
        };
      }
      const primaryRoot = existingIsNative ? nativeRoot : adapterRoot;
      if (!within(primaryRoot, existing)) {
        // Additional install roots are read-only by contract. A half-vendored
        // toolchain there is reported, never deleted and re-downloaded.
        throw new EnvError(
          ErrorCode.stateInconsistent,
          `${existing} is incomplete but outside the primary install root; ` +
            `refusing to delete it (add/repair that copy yourself, or remove the root)`,
        );
      }
      await removeTree(existing);
      return undefined;
    };
    const reused = await tryReuse();
    if (reused) return reused;
    if (host.config.offline) throw new EnvError(ErrorCode.network, "offline mode is enabled");
    if (kind !== "native") {
      onProgress?.(`通过 ${kind} 安装 ${requested}`);
      try {
        const result = await adapterInstall(kind, requested, host.runCommand, {
          timeoutMs: host.config.downloadTimeoutMs,
          signal,
        });
        host.invalidateRuntime(id);
        const resolved = await host.canonicalVersion(spec, requested);
        const binary = await host.binaryPath(spec, resolved);
        if (!(await host.exists(binary))) {
          throw new EnvError(
            ErrorCode.verifyFailed,
            `${kind} reported ${requested} but ${binary} is missing`,
          );
        }
        host.emit("runtime/installed", { runtimeId: id, version: resolved, path: result.path });
        host.invalidateRuntime(id);
        return {
          runtimeId: id,
          version: resolved,
          path: result.path,
          bytes: 0,
          source: result.source,
        };
      } catch (error) {
        if (
          signal?.aborted ||
          (error instanceof EnvError && error.code === ErrorCode.aborted) ||
          host.sourcesFor(spec).length === 0
        ) {
          throw error;
        }
        // External managers may lag behind (or use a stale mirror for) the
        // version index this plugin reads. Fall back to the built-in downloader
        // so the exact version the user selected remains installable.
        onProgress?.(`${kind} 安装失败：${(error as Error).message}；改用内置下载`);
        const parsed = parseExactVersion(version);
        if (parsed) {
          targetVersion = parsed;
        } else {
          const rows = await host.versions(id, { prerelease: true });
          const picked = selectVersion(rows.versions, version);
          if (!picked) throw error;
          targetVersion = picked.row.version;
          onProgress?.(`版本 ${version} 解析为 ${targetVersion}（内置下载回退）`);
        }
        existingIsNative = true;
        existing =
          (await host.nativeLocations(spec)).get(targetVersion) ?? join(spec.root, targetVersion);
        const fallbackReused = await tryReuse();
        if (fallbackReused) return fallbackReused;
      }
    }
    const sources = host.sourcesFor(spec);
    // Sweep interrupted `.part` files and archives left by a process that
    // died between download and extract. Both are cache-only, so the sweep
    // never touches an installed version.
    await sweepCache(join(spec.root, ".cache"), {
      maxAgeMs: host.config.partialMaxAgeMs,
      maxBytes: host.config.partialMaxBytes,
      maxTotalBytes: host.config.cacheMaxBytes,
    });
    const candidates = (wantedSource ? sources.filter((item) => item.id === wantedSource) : sources)
      .slice()
      .sort(
        (a, b) =>
          host.sourceIndex.score(b, host.sourceIndex.healthByKey(host.sourceIndex.key(id, b))) -
          host.sourceIndex.score(a, host.sourceIndex.healthByKey(host.sourceIndex.key(id, a))),
      );
    if (candidates.length === 0) {
      throw new EnvError(ErrorCode.versionNotFound, `no source configured for ${id}`);
    }
    const matches: Array<{ source: SourceSpec; entry: IndexEntry }> = [];
    let signatureError: EnvError | undefined;
    onProgress?.("读取远端版本索引");
    for (const candidate of candidates) {
      try {
        const rows = await host.sourceIndex.indexFor(id, candidate, signal);
        const hit = rows.find((item) => item.version === targetVersion);
        if (hit) matches.push({ source: candidate, entry: hit });
      } catch (error) {
        if (error instanceof EnvError && error.code === ErrorCode.signatureInvalid) {
          signatureError ??= error;
        }
        onProgress?.(`索引 ${candidate.id} 不可用：${(error as Error).message}`);
      }
    }
    if (matches.length === 0) {
      if (signatureError) throw signatureError;
      throw new EnvError(
        ErrorCode.versionNotFound,
        `${id} ${targetVersion} is not in ${candidates.map((item) => item.id).join(", ")}`,
      );
    }
    const failures: string[] = [];
    let lastError: unknown;
    for (const match of matches) {
      const { source, entry } = match;
      const checksumPolicy =
        source.checksumPolicy && source.checksumPolicy !== "inherit"
          ? source.checksumPolicy
          : host.config.checksumPolicy;
      const expectedSha256 = expected?.sha256?.toLowerCase();
      const expectedSha512 = expected?.sha512?.toLowerCase();
      if (expectedSha256 && entry.sha256 && expectedSha256 !== entry.sha256.toLowerCase()) {
        failures.push(`${source.id}: SHA-256 与 lock 不一致`);
        lastError = new EnvError(
          ErrorCode.checksumMismatch,
          `${id} ${entry.version} SHA-256 differs from the lock file in source ${source.id}`,
        );
        continue;
      }
      if (expectedSha512 && entry.sha512 && expectedSha512 !== entry.sha512.toLowerCase()) {
        failures.push(`${source.id}: SHA-512 与 lock 不一致`);
        lastError = new EnvError(
          ErrorCode.checksumMismatch,
          `${id} ${entry.version} SHA-512 differs from the lock file in source ${source.id}`,
        );
        continue;
      }
      const hasExpected = Boolean(expectedSha256 || expectedSha512);
      if (!entry.sha256 && !entry.sha512 && !hasExpected && checksumPolicy === "require") {
        failures.push(`${source.id}: 缺少 SHA-256/SHA-512`);
        lastError = new EnvError(
          ErrorCode.checksumRequired,
          `${id} ${entry.version} has no SHA-256 or SHA-512 in source ${source.id}`,
        );
        continue;
      }
      if (!entry.sha256 && !entry.sha512 && !hasExpected && checksumPolicy === "warn") {
        onProgress?.(`警告：${source.id} 未提供 SHA-256/SHA-512，跳过校验`);
      }
      const verifiedSha256 =
        expectedSha256 ?? (checksumPolicy === "off" ? undefined : entry.sha256);
      const verifiedSha512 =
        expectedSha512 ?? (checksumPolicy === "off" ? undefined : entry.sha512);
      const archiveName = archiveNameFor(entry.url, `runtime-${targetVersion}`);
      const archive = join(spec.root, ".cache", archiveName);
      try {
        const bytes = await download(entry.url, archive, {
          timeoutMs: host.config.downloadTimeoutMs,
          signal,
          expectedSha256: verifiedSha256,
          expectedSha512: verifiedSha512,
          ...(source.signature ? { signature: source.signature } : {}),
          partialMaxAgeMs: host.config.partialMaxAgeMs,
          partialMaxBytes: host.config.partialMaxBytes,
          maxBytes: host.config.downloadMaxBytes,
          retries: host.config.downloadRetries,
          onProgress: (received, total) => {
            const percent = total ? ` ${Math.round((received / total) * 100)}%` : "";
            onProgress?.(`下载 ${archiveName}: ${(received / 1_048_576).toFixed(1)} MiB${percent}`);
          },
        });
        await mkdir(spec.root, { recursive: true });
        onProgress?.("解压归档");
        await extractArchive(archive, existing);
        onProgress?.("生成命令入口");
        await host.materializeLaunchers(existing, host.launchersFor(entry, spec));
        onProgress?.("校验安装结果");
        await removeFile(archive);
        // Drop cached installed-version/path probes taken before extraction so
        // binary resolution sees the fresh native directory.
        host.invalidateRuntime(id);
        const binary = await host.binaryPath(spec, targetVersion);
        if (!(await host.exists(binary))) {
          throw new EnvError(
            ErrorCode.verifyFailed,
            `archive did not contain ${spec.binSubdir}/${spec.exe}`,
          );
        }
        // Probe the freshly extracted binary before publishing the install.
        // A recorded mismatch aborts this source; an unparsable/failed probe
        // only warns so platform-specific outputs never block a valid install.
        const raw = await host.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
        if (raw !== undefined) {
          const reported = parseVersion(raw);
          if (reported && compareVersions(reported, targetVersion) !== 0) {
            throw new EnvError(
              ErrorCode.verifyFailed,
              `${spec.id} reports ${reported}, expected ${targetVersion}`,
            );
          }
        } else {
          onProgress?.(`警告：${spec.exe} 无法执行，跳过安装后版本探测`);
        }
        host.emit("runtime/installed", {
          runtimeId: id,
          version: targetVersion,
          path: existing,
        });
        host.invalidateRuntime(id);
        await host.recordInstall(
          id,
          targetVersion,
          {
            sourceId: source.id,
            adapter: "native",
            url: entry.url,
            sha256: expectedSha256 ?? entry.sha256,
            sha512: expectedSha512 ?? entry.sha512,
            installedAt: new Date().toISOString(),
          },
          onProgress,
        );
        return {
          runtimeId: id,
          version: targetVersion,
          path: existing,
          bytes,
          source: source.id,
        };
      } catch (error) {
        lastError = error;
        failures.push(`${source.id}: ${(error as Error).message}`);
        await removeFile(archive).catch((cleanup: Error) => {
          failures.push(`${source.id}: 清理归档失败：${cleanup.message}`);
        });
        if (within(nativeRoot, existing)) await removeTree(existing);
        // R25: cancellation, a full disk or an unwritable destination would
        // fail the same way on every remaining source; stop immediately so
        // the user's cancel takes effect and a decided local error is not
        // buried under one "tried next source" line per mirror.
        if (isFatalTransferError(error, signal?.aborted === true)) break;
        onProgress?.(`源 ${source.id} 失败，尝试下一个源`);
      }
    }
    const detail = failures.length > 0 ? ` (${failures.join("; ")})` : "";
    if (lastError instanceof EnvError) {
      throw new EnvError(lastError.code, `${id} ${targetVersion} 安装失败${detail}`);
    }
    throw new EnvError(ErrorCode.network, `${id} ${targetVersion} 安装失败${detail}`);
  });
}
