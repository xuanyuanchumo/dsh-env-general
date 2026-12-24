// R43: lock domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { mkdir, readFile, stat, writeFile, rename } from "node:fs/promises";
import { dirname, join, resolve as resolvePath } from "node:path";
import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode } from "dsh-env-core";
import { isSafeVersion } from "./adapters.js";
import {
  type RuntimeInstallRecord,
  type RuntimeLockAction,
  type RuntimeLockApplyResult,
  type RuntimeLockChecksum,
  type RuntimeLockEntry,
  type RuntimeLockExportResult,
  type RuntimeLockFile,
  type RuntimeLockRow,
  type RuntimeLockVerifyResult,
  type RuntimeSpec,
} from "./types.js";
import { parseVersion } from "./versions.js";
import {
  MAX_LOCK_BYTES,
  RUNTIME_LOCK_FILE,
  parseRuntimeLock,
  serializeRuntimeLock,
} from "./lockfile.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "adapter"
  | "canonicalVersion"
  | "chosen"
  | "current"
  | "doc"
  | "emit"
  | "install"
  | "installedVersions"
  | "loaded"
  | "lockChecksum"
  | "lockPath"
  | "lockRow"
  | "readRuntimeLock"
  | "saveDoc"
  | "sourcesFor"
  | "spec"
  | "use"
  | "verifyRuntimeLock"
>;

export async function lockVersion(
  host: Host,
  id: string,
  version: string | null,
): Promise<{ runtimeId: string; locked?: string }> {
  await host.loaded;
  const spec = host.spec(id);
  const kind = await host.adapter(spec);
  if (version === null) {
    if (host.doc.locks) delete host.doc.locks[id];
    await host.saveDoc();
    host.emit("runtime/locked", { runtimeId: id, locked: null });
    return { runtimeId: id };
  }
  const requested = kind === "native" ? parseVersion(version) : version.trim();
  if (!requested || !isSafeVersion(requested)) {
    throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
  }
  const normalized = await host.canonicalVersion(spec, requested);
  const installed = await host.installedVersions(spec);
  if (!installed.includes(normalized)) {
    throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
  }
  host.doc.locks ??= {};
  host.doc.locks[id] = normalized;
  await host.saveDoc();
  host.emit("runtime/locked", { runtimeId: id, locked: normalized });
  return { runtimeId: id, locked: normalized };
}

export async function listLocks(host: Host): Promise<Record<string, string>> {
  await host.loaded;
  return { ...host.doc.locks };
}

export function lockPath(host: Host, cwd: string, file?: string): string {
  const root = resolvePath(cwd);
  return file?.trim() ? resolvePath(root, file.trim()) : join(root, RUNTIME_LOCK_FILE);
}

export async function readRuntimeLock(
  host: Host,
  file: string,
): Promise<{ found: boolean; lock?: RuntimeLockFile; warnings: string[] }> {
  let text: string;
  try {
    const info = await stat(file);
    if (!info.isFile()) {
      throw new EnvError(ErrorCode.valueInvalid, `${file}: lock file is not a regular file`);
    }
    if (info.size > MAX_LOCK_BYTES) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `${file}: lock file exceeds ${MAX_LOCK_BYTES} bytes`,
      );
    }
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof EnvError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { found: false, warnings: [`lock file not found: ${file}`] };
    }
    throw error;
  }
  try {
    return { found: true, lock: parseRuntimeLock(text), warnings: [] };
  } catch (error) {
    throw new EnvError(ErrorCode.valueInvalid, `${file}: ${(error as Error).message}`);
  }
}

export async function recordInstall(
  host: Host,
  id: string,
  version: string,
  record: RuntimeInstallRecord,
  onProgress?: (line: string) => void,
): Promise<void> {
  host.doc.installs ??= {};
  host.doc.installs[id] ??= {};
  host.doc.installs[id][version] = {
    ...record,
    ...(record.sha256 ? { sha256: record.sha256.toLowerCase() } : {}),
    ...(record.sha512 ? { sha512: record.sha512.toLowerCase() } : {}),
  };
  try {
    await host.saveDoc();
  } catch (error) {
    onProgress?.(`警告：安装来源写入失败，lock 导出将缺少校验和：${(error as Error).message}`);
  }
}

export function lockChecksum(
  host: Host,
  entry: RuntimeLockEntry,
  record?: RuntimeInstallRecord,
): RuntimeLockChecksum {
  if (!entry.sha256 && !entry.sha512) return "missing";
  if (!record || (!record.sha256 && !record.sha512)) return "unknown";
  const checks: boolean[] = [];
  if (entry.sha256 && record.sha256) checks.push(entry.sha256 === record.sha256);
  if (entry.sha512 && record.sha512) checks.push(entry.sha512 === record.sha512);
  if (checks.length === 0) return "unknown";
  return checks.every(Boolean) ? "match" : "mismatch";
}

export async function exportRuntimeLock(
  host: Host,
  options: {
    cwd: string;
    file?: string;
    runtimes?: string[];
    scope?: string;
    write?: boolean;
  },
): Promise<RuntimeLockExportResult> {
  await host.loaded;
  const file = host.lockPath(options.cwd, options.file);
  const scope = options.scope?.trim() || "project";
  const requested = [...new Set((options.runtimes ?? []).map((id) => id.trim()).filter(Boolean))];
  const ids = requested.length ? requested : await host.chosen();
  const warnings: string[] = [];
  const runtimes: RuntimeLockEntry[] = [];
  for (const id of ids) {
    let spec: RuntimeSpec;
    try {
      spec = host.spec(id);
    } catch (error) {
      warnings.push(`${id}: ${(error as Error).message}`);
      continue;
    }
    const current = await host.current(id, scope).catch(() => undefined);
    if (!current) {
      warnings.push(`${id}: ${scope} 没有当前版本，已跳过`);
      continue;
    }
    const installed = await host.installedVersions(spec);
    if (!installed.includes(current)) {
      warnings.push(`${id} ${current}: 当前版本不在安装目录，已跳过`);
      continue;
    }
    const record = host.doc.installs?.[id]?.[current];
    const adapter = await host
      .adapter(spec)
      .catch(
        () => record?.adapter ?? (spec.adapter === "auto" ? "native" : spec.adapter) ?? "native",
      );
    runtimes.push({
      id,
      adapter,
      version: current,
      ...(record?.sourceId ? { sourceId: record.sourceId } : {}),
      ...(record?.url ? { url: record.url } : {}),
      ...(record?.sha256 ? { sha256: record.sha256 } : {}),
      ...(record?.sha512 ? { sha512: record.sha512 } : {}),
      ...(record?.installedAt ? { installedAt: record.installedAt } : {}),
    });
    if (!record?.sourceId) warnings.push(`${id} ${current}: 缺少安装来源`);
    if (!record?.sha256 && !record?.sha512) {
      warnings.push(`${id} ${current}: 缺少校验和，lock 无法证明归档完整性`);
    }
  }
  const lock: RuntimeLockFile = {
    schema: "dsh-env-runtime-lock",
    version: 1,
    generatedAt: new Date().toISOString(),
    runtimes,
  };
  let written = false;
  if (options.write === true) {
    let same = false;
    let existing: RuntimeLockFile | undefined;
    try {
      existing = parseRuntimeLock(await readFile(file, "utf8"));
    } catch {
      // Missing or invalid files are replaced.
    }
    if (existing && JSON.stringify(existing.runtimes) === JSON.stringify(lock.runtimes)) {
      lock.generatedAt = existing.generatedAt;
    }
    const text = serializeRuntimeLock(lock);
    if (existing) {
      same = serializeRuntimeLock(existing) === text;
    }
    if (!same) {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
      await writeFile(tmp, text, { mode: 0o600 });
      await rename(tmp, file);
      written = true;
    }
  }
  return { file, lock, written, warnings };
}

export async function lockRow(
  host: Host,
  entry: RuntimeLockEntry,
  scope: string,
): Promise<RuntimeLockRow> {
  let spec: RuntimeSpec;
  try {
    spec = host.spec(entry.id);
  } catch (error) {
    return {
      ...entry,
      installed: false,
      checksum: "unknown",
      action: "missing-runtime",
      note: (error as Error).message,
    };
  }
  const installed = await host.installedVersions(spec);
  const isInstalled = installed.includes(entry.version);
  const current = await host.current(entry.id, scope).catch(() => undefined);
  const record = host.doc.installs?.[entry.id]?.[entry.version];
  const checksum = host.lockChecksum(entry, record);
  let action: RuntimeLockAction;
  if (checksum === "mismatch") action = "checksum-mismatch";
  else if (!isInstalled) action = "install";
  else if (current !== entry.version) action = "switch";
  else action = "ok";
  return {
    ...entry,
    installed: isInstalled,
    ...(current ? { current } : {}),
    checksum,
    action,
    ...(action === "checksum-mismatch" ? { note: "本地安装记录与 lock 校验和不一致" } : {}),
    ...(action === "install" ? { note: `未安装 ${entry.version}` } : {}),
    ...(action === "switch" ? { note: `当前为 ${current ?? "未设置"}` } : {}),
  };
}

export async function verifyRuntimeLock(
  host: Host,
  options: {
    cwd: string;
    file?: string;
    scope?: string;
  },
): Promise<RuntimeLockVerifyResult> {
  await host.loaded;
  const file = host.lockPath(options.cwd, options.file);
  const read = await host.readRuntimeLock(file);
  if (!read.found || !read.lock) {
    return { file, found: false, runtimes: [], warnings: read.warnings };
  }
  const scope = options.scope?.trim() || "project";
  const runtimes: RuntimeLockRow[] = [];
  const warnings = [...read.warnings];
  for (const entry of read.lock.runtimes) {
    const row = await host.lockRow(entry, scope);
    runtimes.push(row);
    if (row.checksum === "missing") warnings.push(`${entry.id}: lock 未包含校验和`);
    if (row.checksum === "unknown") warnings.push(`${entry.id}: 本地没有校验和记录，无法验证归档`);
    if (row.action === "missing-runtime") warnings.push(`${entry.id}: 未配置该运行时族`);
    if (row.action === "checksum-mismatch") {
      warnings.push(`${entry.id}: 本地安装记录与 lock 校验和不一致`);
    }
  }
  return { file, found: true, lock: read.lock, runtimes, warnings };
}

export async function applyRuntimeLock(
  host: Host,
  options: {
    cwd: string;
    file?: string;
    scope?: string;
    apply?: boolean;
    force?: boolean;
    strict?: boolean;
  },
): Promise<RuntimeLockApplyResult> {
  const verification = await host.verifyRuntimeLock(options);
  const applied: RuntimeLockApplyResult["applied"] = [];
  const skipped: RuntimeLockApplyResult["skipped"] = [];
  if (options.apply !== true) return { ...verification, applied, skipped };
  const scope = options.scope?.trim() || "project";
  if (options.strict === true) {
    const blocked = verification.runtimes.filter(
      (row) =>
        row.action === "missing-runtime" ||
        row.action === "checksum-mismatch" ||
        row.checksum === "unknown" ||
        row.checksum === "missing",
    );
    if (blocked.length > 0) {
      const mismatch = blocked.some((row) => row.action === "checksum-mismatch");
      const detail = blocked
        .map((row) => `${row.id} ${row.version} (${row.action}/${row.checksum})`)
        .join(", ");
      throw new EnvError(
        mismatch ? ErrorCode.checksumMismatch : ErrorCode.verifyFailed,
        `strict lock verification refused: ${detail}`,
      );
    }
  }
  for (const row of verification.runtimes) {
    if (row.action === "checksum-mismatch" || row.action === "missing-runtime") {
      skipped.push({
        runtimeId: row.id,
        version: row.version,
        reason: row.note ?? row.action,
      });
      continue;
    }
    if (row.action === "ok") {
      skipped.push({ runtimeId: row.id, version: row.version, reason: "已是目标版本" });
      continue;
    }
    let installedNow = row.installed;
    if (row.action === "install") {
      let installSource = row.sourceId;
      if (installSource) {
        let configured = false;
        try {
          configured = host
            .sourcesFor(host.spec(row.id))
            .some((source) => source.id === installSource);
        } catch {
          // The missing-runtime branch above already handles an unknown id.
        }
        if (!configured) {
          if (!row.sha256 && !row.sha512) {
            skipped.push({
              runtimeId: row.id,
              version: row.version,
              reason: `目标机没有源 ${installSource}，且 lock 没有校验和，无法安全回退`,
            });
            continue;
          }
          verification.warnings.push(
            `${row.id} ${row.version}: 目标机没有源 ${installSource}，` +
              "改按 lock 校验和尝试其他源",
          );
          installSource = undefined;
        }
      }
      try {
        await host.install(row.id, row.version, installSource, undefined, undefined, {
          ...(installSource ? { sourceId: installSource } : {}),
          ...(row.sha256 ? { sha256: row.sha256 } : {}),
          ...(row.sha512 ? { sha512: row.sha512 } : {}),
        });
        installedNow = true;
      } catch (error) {
        skipped.push({
          runtimeId: row.id,
          version: row.version,
          reason: (error as Error).message,
        });
        continue;
      }
    }
    try {
      await host.use(row.id, row.version, scope, {
        force: options.force === true,
        actor: "tool:runtime_lockfile",
      });
      applied.push({ runtimeId: row.id, version: row.version, scope, installed: installedNow });
    } catch (error) {
      skipped.push({
        runtimeId: row.id,
        version: row.version,
        reason: (error as Error).message,
      });
    }
  }
  return { ...verification, applied, skipped };
}
