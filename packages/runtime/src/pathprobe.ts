import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { normalizeSegment, splitPath } from "dsh-env-core";
import { sanitizeEnv } from "dsh-env-system";
import type { RuntimeSpec } from "./types.js";
import { compareVersions, parseVersion } from "./versions.js";

const execFileAsync = promisify(execFile);

/** Scope of a PATH value that participates in probing. */
export type PathScopeId = "process" | "user" | "sys";

/** Where a segment came from: an OS scope, or a manually added directory. */
export type PathOrigin = PathScopeId | "manual";

/** Every scope a probe may read. */
export const PATH_SCOPES: readonly PathScopeId[] = ["process", "user", "sys"];

/** Runner used to execute a version command; injected by tests. */
export type VersionRunner = (
  binary: string,
  args: readonly string[],
  timeoutMs: number,
  options?: { hidden?: boolean },
) => Promise<string>;

/** One PATH value supplied to the prober. */
export interface PathValue {
  source: PathScopeId;
  /** Raw text, still containing `%VAR%` or `$VAR` placeholders. */
  value?: string;
  /** False when the scope could not be read at all. */
  available?: boolean;
  reason?: string;
}

/** One runtime found inside a directory. */
export interface RuntimeHit {
  runtimeId: string;
  /** Executable file name as it appears in the directory. */
  exe: string;
  /** Version reported by the binary, or inferred from the directory name. */
  version?: string;
  /** True when `version` came from running the binary. */
  verified: boolean;
  /** True when an earlier PATH segment already provides the same runtime. */
  shadowed: boolean;
  /** Directory version (from folder names) when it could be inferred. */
  folderVersion?: string;
  /** Probe failure for this hit, for example a timeout. */
  error?: string;
}

/** One PATH segment after expansion and probing. */
export interface PathSegmentView {
  index: number;
  source: PathOrigin;
  raw: string;
  dir: string;
  exists: boolean;
  isDirectory: boolean;
  /** True when the same source lists this directory twice. */
  duplicate: boolean;
  /** Other scopes that list the same directory (process is often a merge). */
  sharedWith?: PathOrigin[];
  /** Runtime id whose managed segment this directory belongs to, if any. */
  managedBy?: string;
  /** True for a configured companion segment (Rust CARGO_HOME/bin, Python Scripts). */
  companion?: boolean;
  hits: RuntimeHit[];
}

/** Multiple segments provide the same runtime. */
export interface PathConflict {
  runtimeId: string;
  /** C_ver when the directories report different versions, C_dup otherwise. */
  code: "C_ver" | "C_dup";
  segments: number[];
  versions: string[];
  message: string;
  /** True when the first hit already carries the highest detected version. */
  autoFixable: boolean;
}

/** Outcome of probing every selected PATH scope plus manual roots. */
export interface PathProbeResult {
  platform: "win32" | "posix";
  sources: Array<{ source: PathScopeId; available: boolean; reason?: string; count: number }>;
  segments: PathSegmentView[];
  conflicts: PathConflict[];
  warnings: string[];
  summary: {
    segments: number;
    missing: number;
    duplicates: number;
    runtimes: number;
    shadowed: number;
  };
}

/** Input of {@link probePath}. */
export interface ProbeInput {
  paths: readonly PathValue[];
  /** Directories the user picked by hand; each is probed as one segment. */
  manualRoots?: readonly string[];
  specs: readonly RuntimeSpec[];
  /** Run each found binary to read its real version. */
  verify?: boolean;
  timeoutMs?: number;
  /** Wall-clock budget for executing binaries; beyond it versions come from folder names. */
  budgetMs?: number;
  /** Hard cap on how many binaries one probe may execute. */
  maxVerifyRuns?: number;
  windows?: boolean;
  env?: Record<string, string | undefined>;
  /** runtimeId -> managed PATH segment, used to flag plugin-owned entries. */
  managed?: Record<string, string>;
  /** runtimeId -> companion executable dirs that belong to the same family. */
  companions?: Record<string, readonly string[]>;
  runner?: VersionRunner;
}

/** Run one version command and return the combined output. */
export async function runVersionCommand(
  binary: string,
  args: readonly string[],
  timeoutMs: number,
  options: { hidden?: boolean } = {},
): Promise<string> {
  const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(binary);
  const command = needsShell ? (process.env.ComSpec ?? "cmd.exe") : binary;
  const argv = needsShell
    ? [
        "/d",
        "/s",
        "/c",
        // cmd strips one outer quote pair; keep an extra pair so the quoted
        // executable path and its arguments survive intact.
        `""${binary}" ${args.map((arg) => `"${arg}"`).join(" ")}"`,
      ]
    : [...args];
  const { stdout, stderr } = await execFileAsync(command, argv, {
    windowsHide: options.hidden !== false,
    // cmd.exe must receive the already-quoted command line verbatim; without
    // this Node escapes the inner quotes and cmd reports “not recognized”.
    windowsVerbatimArguments: needsShell,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: sanitizeEnv(process.env),
  });
  return `${stdout}\n${stderr}`.trim();
}

/** Expand `%VAR%` on Windows and `$VAR` / `${VAR}` elsewhere. */
export function expandPathValue(
  value: string,
  env: Record<string, string | undefined> = process.env,
  windows = process.platform === "win32",
): string {
  if (!windows) {
    return value.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu,
      (match, braced?: string, plain?: string) => env[braced ?? plain ?? ""] ?? match,
    );
  }
  const lookup = (name: string): string | undefined => {
    const wanted = name.toUpperCase();
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === wanted) return env[key];
    }
    return undefined;
  };
  return value.replace(/%([^%]+)%/gu, (match, name: string) => lookup(name) ?? match);
}

/**
 * Drop the quote pair some legacy PATH writers wrap around one segment.
 * `"C:\Program Files\x"` and `'~/bin'` both reach the prober as raw text.
 */
export function cleanPathSegment(segment: string): string {
  const value = segment.trim();
  const head = value[0];
  if (value.length >= 2 && (head === '"' || head === "'") && value.endsWith(head)) {
    return value.slice(1, -1).trim();
  }
  return value;
}

/** Version carried by a directory name, or by its parent for `bin` folders. */
export function folderVersion(dir: string): string | undefined {
  for (const candidate of [basename(dir), basename(dirname(dir))]) {
    const parsed = parseVersion(candidate);
    if (parsed) return parsed;
    const loose = candidate.match(/(\d+(?:\.\d+){1,3})/u);
    if (loose?.[1]) return loose[1];
  }
  return undefined;
}

/** Executable names a directory may contain for one runtime family. */
export function exeNames(spec: RuntimeSpec, windows: boolean): string[] {
  const base = basename(spec.exe);
  const stem = base.replace(/\.(exe|cmd|bat|ps1)$/iu, "");
  const names = new Set<string>([base]);
  if (windows) {
    for (const ext of [".exe", ".cmd", ".bat", ".ps1"]) names.add(`${stem}${ext}`);
  } else {
    names.add(stem);
  }
  return [...names];
}

/** Directory that a runtime's executables live in below one version root. */
export function exeDirOf(versionPath: string, binSubdir: string): string {
  return binSubdir ? join(versionPath, binSubdir) : versionPath;
}

/** Executable subdirectory inferred from the spec when none is configured. */
export function exeSubdirOf(spec: Pick<RuntimeSpec, "binSubdir" | "exe">, kindSubdir = ""): string {
  const configured = kindSubdir.trim() || spec.binSubdir?.trim() || "";
  if (configured) return configured;
  const dir = dirname(spec.exe);
  return dir === "." || dir === "" ? "" : dir;
}

/**
 * Render the PATH segment for one runtime. The default keeps the variable
 * reference instead of the absolute install path, so PATH reads as
 * `%JAVA_HOME%\bin` (Windows) or `$JAVA_HOME/bin` (POSIX) and the install
 * location stays in one place: the home variable.
 *
 * Custom templates accept `{env}` / `{home}` (variable reference), `{bin}`
 * (executable subdirectory), `{env:NAME}` (reference to another variable) and
 * literal separators.
 */
export function renderPathSegment(
  envKey: string,
  binSubdir: string,
  windows: boolean,
  template?: string,
): string {
  const env = windows ? `%${envKey}%` : `$${envKey}`;
  const bin = binSubdir.trim().replace(/^[\\/]+|[\\/]+$/gu, "");
  const sep = windows ? "\\" : "/";
  const custom = template?.trim();
  if (!custom) return bin ? `${env}${sep}${bin}` : env;
  let text = custom
    .replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/giu, (_match, name: string) =>
      windows ? `%${name}%` : `$${name}`,
    )
    .replace(/\{env\}/giu, env)
    .replace(/\{home\}/giu, env)
    .replace(/\{bin\}/giu, bin);
  text = text.replace(/\\+/gu, "\\").replace(/\/+/gu, "/");
  if (windows) text = text.replace(/\//gu, "\\").replace(/\\+/gu, "\\");
  text = text.replace(/[\\/]+$/gu, "");
  return text;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Find the runtime executables that a directory contains. */
export async function matchExecutables(
  dir: string,
  specs: readonly RuntimeSpec[],
  windows: boolean,
): Promise<Array<{ spec: RuntimeSpec; exe: string }>> {
  let entries: string[];
  try {
    entries = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => !entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const present = new Map(entries.map((name) => [name.toLowerCase(), name]));
  const found: Array<{ spec: RuntimeSpec; exe: string }> = [];
  for (const spec of specs) {
    for (const name of exeNames(spec, windows)) {
      const actual = present.get(name.toLowerCase());
      if (actual) {
        found.push({ spec, exe: actual });
        break;
      }
    }
  }
  return found;
}

/** Probe one directory: existence plus every runtime executable inside it. */
export async function probeDirectory(
  dir: string,
  specs: readonly RuntimeSpec[],
  options: {
    verify?: boolean;
    timeoutMs?: number;
    windows?: boolean;
    runner?: VersionRunner;
    /** Asked before every binary execution so callers can cap the total cost. */
    verifyGuard?: () => boolean;
  } = {},
): Promise<{ exists: boolean; isDirectory: boolean; hits: RuntimeHit[] }> {
  const windows = options.windows ?? process.platform === "win32";
  const runner = options.runner ?? runVersionCommand;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const present = await exists(dir);
  const directory = present && (await isDirectory(dir));
  if (!directory) return { exists: present, isDirectory: directory, hits: [] };

  const hits: RuntimeHit[] = [];
  const inferred = folderVersion(dir);
  for (const { spec, exe } of await matchExecutables(dir, specs, windows)) {
    const hit: RuntimeHit = { runtimeId: spec.id, exe, shadowed: false, verified: false };
    if (inferred) hit.folderVersion = inferred;
    if (options.verify !== false && (options.verifyGuard?.() ?? true)) {
      try {
        const raw = await runner(join(dir, exe), spec.versionArgs, timeoutMs, {
          hidden: spec.probeHidden !== false,
        });
        const detected = parseVersion(raw);
        if (detected) {
          hit.version = detected;
          hit.verified = true;
        } else {
          hit.version = inferred;
          hit.error = `无法从输出中识别版本: ${raw.slice(0, 120)}`;
        }
      } catch (error) {
        hit.version = inferred;
        hit.error = (error as Error).message.slice(0, 120);
      }
    } else {
      hit.version = inferred;
    }
    hits.push(hit);
  }
  return { exists: present, isDirectory: directory, hits };
}

function normalize(dir: string, windows: boolean): string {
  return normalizeSegment(dir, windows);
}

function managedByOf(
  dir: string,
  managed: Record<string, string> | undefined,
  windows: boolean,
): string | undefined {
  if (!managed) return undefined;
  const target = normalize(dir, windows);
  for (const [runtimeId, segment] of Object.entries(managed)) {
    const base = normalize(segment, windows);
    if (!base) continue;
    if (target === base || target.startsWith(`${base}${windows ? "\\" : "/"}`)) return runtimeId;
  }
  return undefined;
}

/**
 * Probe the selected PATH scopes and manual roots, then report per-runtime
 * shadowing and multi-version conflicts.
 */
export async function probePath(input: ProbeInput): Promise<PathProbeResult> {
  const windows = input.windows ?? process.platform === "win32";
  const env = input.env ?? process.env;
  const warnings: string[] = [];
  const segments: PathSegmentView[] = [];
  const sourceCounts = new Map<PathScopeId, number>();

  const seen = new Map<string, { index: number; source: PathOrigin }>();
  const timeoutMs = input.timeoutMs ?? 10_000;
  const maxVerifyRuns = input.maxVerifyRuns ?? 40;
  const budget = input.budgetMs ?? 20_000;
  const deadline = input.verify === false ? Number.POSITIVE_INFINITY : Date.now() + budget;
  let verifyRuns = 0;
  let verifySkipped = 0;
  const allowVerify = (): boolean => {
    if (input.verify === false) return false;
    if (verifyRuns >= maxVerifyRuns || Date.now() >= deadline) {
      verifySkipped += 1;
      return false;
    }
    verifyRuns += 1;
    return true;
  };
  const push = async (raw: string, source: PathOrigin): Promise<void> => {
    const text = raw.trim();
    if (!text) return;
    const dir = cleanPathSegment(text);
    if (!dir) return;
    if (source !== "manual") sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + 1);
    const key = normalize(dir, windows);
    const existing = seen.get(key);
    if (existing) {
      // The same directory in another scope is normal: `process` is already a
      // merge of user and system. Only a repeat inside one scope is a defect.
      const sameSource = existing.source === source;
      segments.push({
        index: segments.length,
        source,
        raw: text,
        dir,
        exists: segments[existing.index]?.exists ?? false,
        isDirectory: segments[existing.index]?.isDirectory ?? false,
        duplicate: sameSource,
        sharedWith: sameSource ? undefined : [existing.source],
        hits: [],
      });
      if (sameSource) {
        warnings.push(`同一来源内重复出现：${dir}`);
      } else {
        const owner = segments[existing.index];
        if (owner) {
          owner.sharedWith = [...new Set([...(owner.sharedWith ?? []), source])];
        }
      }
      return;
    }
    seen.set(key, { index: segments.length, source });
    const probed = await probeDirectory(dir, input.specs, {
      verify: input.verify,
      timeoutMs,
      windows,
      runner: input.runner,
      verifyGuard: allowVerify,
    });
    if (!probed.exists) warnings.push(`PATH 目录不存在：${dir}`);
    const companionFor = Object.entries(input.companions ?? {}).find(([, dirs]) =>
      dirs.some((item) => normalizeSegment(item, windows) === normalizeSegment(dir, windows)),
    )?.[0];
    segments.push({
      index: segments.length,
      source,
      raw,
      dir,
      exists: probed.exists,
      isDirectory: probed.isDirectory,
      duplicate: false,
      managedBy: managedByOf(dir, input.managed, windows) ?? companionFor,
      companion: Boolean(companionFor),
      hits: probed.hits,
    });
  };

  const ordered = [...input.paths];
  for (const value of ordered) {
    if (value.available === false) continue;
    if (!value.value) continue;
    const expanded = expandPathValue(value.value, env, windows);
    for (const segment of splitPath(expanded, windows)) {
      await push(segment, value.source);
    }
  }
  for (const root of input.manualRoots ?? []) await push(root, "manual");
  if (verifySkipped > 0) {
    warnings.push(
      `执行校验已达上限（${maxVerifyRuns} 次 / ${Math.round(budget / 1000)} 秒），` +
        `${verifySkipped} 个命中改用目录名推断版本`,
    );
  }

  // A directory listed twice would double-run every version command. Manual
  // roots are scan targets rather than PATH entries, so they never shadow.
  const firstHit = new Map<string, number>();
  for (const segment of segments) {
    if (segment.duplicate || segment.source === "manual" || segment.companion) continue;
    for (const hit of segment.hits) {
      const owner = firstHit.get(hit.runtimeId);
      if (owner === undefined) firstHit.set(hit.runtimeId, segment.index);
      else hit.shadowed = true;
    }
  }

  const conflicts: PathConflict[] = [];
  for (const spec of input.specs) {
    const rows = segments.filter(
      (segment) =>
        !segment.duplicate &&
        !segment.companion &&
        segment.source !== "manual" &&
        segment.hits.some((hit) => hit.runtimeId === spec.id),
    );
    if (rows.length < 2) continue;
    const versions = rows
      .map((segment) => segment.hits.find((hit) => hit.runtimeId === spec.id)?.version)
      .filter((value): value is string => Boolean(value));
    const first = rows[0]!.hits.find((hit) => hit.runtimeId === spec.id);
    const highest = versions.length
      ? [...versions].sort((a, b) => compareVersions(b, a))[0]
      : undefined;
    const autoFixable = Boolean(
      highest && first?.version && compareVersions(first.version, highest) === 0,
    );
    conflicts.push({
      runtimeId: spec.id,
      code: new Set(versions).size > 1 ? "C_ver" : "C_dup",
      segments: rows.map((segment) => segment.index),
      versions,
      autoFixable,
      message:
        `${spec.displayName || spec.id}：PATH 中有 ${rows.length} 个目录提供 ${spec.id}` +
        `（${rows.map((segment) => `#${segment.index + 1}`).join("、")}），` +
        (versions.length ? `版本 ${versions.join(" / ")}；` : "") +
        "只有最靠前的目录生效",
    });
  }

  const runtimes = new Set(segments.flatMap((segment) => segment.hits.map((hit) => hit.runtimeId)));
  const summary = {
    segments: segments.length,
    missing: segments.filter((segment) => !segment.exists).length,
    duplicates: segments.filter((segment) => segment.duplicate).length,
    runtimes: runtimes.size,
    shadowed: segments.reduce(
      (total, segment) => total + segment.hits.filter((hit) => hit.shadowed).length,
      0,
    ),
  };
  const scopeRows = ordered.map((value) => ({
    source: value.source,
    available: value.available !== false,
    reason: value.reason,
    count: sourceCounts.get(value.source) ?? 0,
  }));

  return {
    platform: windows ? "win32" : "posix",
    sources: scopeRows as PathProbeResult["sources"],
    segments,
    conflicts,
    warnings,
    summary,
  };
}
