/**
 * Read-only inventory of the environment domains around the plugin: the DSH
 * process, the Windows registry (user, machine and session volatile), the POSIX
 * profile block and the shell rc files a user actually sources.
 * @module dsh-env-system/domains
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { REGISTRY_PATHS, readWindows, type WindowsScope } from "./windows.js";
import { readPosix } from "./posix.js";

/** Every domain a read may cover. */
export const OS_DOMAINS = ["process", "user", "sys", "volatile", "shell"] as const;

/** One readable environment domain. */
export type OsDomain = (typeof OS_DOMAINS)[number];

/** Outcome of reading one domain. */
export interface OsDomainRead {
  id: OsDomain;
  available: boolean;
  /** Why the domain could not be read; absent when `available` is true. */
  reason?: string;
  /** True when this plugin is allowed to write the domain. */
  writable: boolean;
  values: Record<string, string>;
  /** Where the values came from (registry key or the files that were read). */
  source?: string;
  /** Shell keys whose text still contains an expansion and is not a literal. */
  unresolved?: string[];
}

/** Shell rc inventory with provenance. */
export interface ShellProfileRead {
  files: string[];
  values: Record<string, string>;
  /** Keys whose value contains `$`, `${…}` or backticks rather than a literal. */
  unresolved: string[];
}

/** Injectable readers, primarily for hermetic tests. */
export interface OsDomainDeps {
  platform?: NodeJS.Platform;
  processEnv?: NodeJS.ProcessEnv;
  readRegistry?: (scope: WindowsScope) => Promise<Record<string, string>>;
  readProfile?: () => Promise<Record<string, string>>;
  readShell?: () => Promise<ShellProfileRead>;
  /** Opt-in resolved-login-shell sample; absent means profile parsing only. */
  sampleShell?: () => Promise<ShellProfileRead>;
  /** Machine writes need both the panel opt-in and an elevated process. */
  machineWritable?: boolean;
  elevated?: boolean;
}

/** Candidate shell rc files, in the order a login shell would source them. */
export function shellProfileFiles(home = homedir()): string[] {
  return [".profile", ".bash_profile", ".bashrc", ".zshrc", ".config/fish/config.fish"].map(
    (name) => join(home, name),
  );
}

const EXPORT_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u;
const FISH_LINE = /^set\s+(?:-[A-Za-z]+\s+)*([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/u;
// `$` and backticks mean the value is an expression, not a literal we can copy.
const EXPANSION = /[$`]/u;

/** Strip one matched quote pair and any trailing unquoted comment. */
function shellValue(raw: string): string {
  const text = raw.trim();
  const head = text[0];
  if (text.length >= 2 && (head === '"' || head === "'") && text.endsWith(head)) {
    return text.slice(1, -1).trim();
  }
  // A `#` only starts a comment after whitespace; paths such as `a#b` stay whole.
  const comment = text.search(/\s#/u);
  return (comment === -1 ? text : text.slice(0, comment)).trim();
}

/**
 * Parse `export KEY=VALUE`, bare `KEY=VALUE` and fish `set -gx KEY VALUE` lines
 * at column zero. Lines inside `if`/function bodies are indented and therefore
 * skipped: the reader reports what a shell would export, not what it might
 * conditionally export.
 */
export function parseShellProfile(text: string): {
  values: Record<string, string>;
  unresolved: string[];
} {
  const values: Record<string, string> = {};
  const unresolved: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!line || /^[\s#]/u.test(line)) continue;
    const match = FISH_LINE.exec(line) ?? EXPORT_LINE.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    const key = match[1];
    const value = shellValue(match[2]);
    if (value === "") continue;
    values[key] = value;
    if (EXPANSION.test(value)) {
      if (!unresolved.includes(key)) unresolved.push(key);
    } else {
      const index = unresolved.indexOf(key);
      if (index !== -1) unresolved.splice(index, 1);
    }
  }
  return { values, unresolved };
}

/** Read every existing rc file; later files win, matching shell sourcing order. */
export async function readShellProfiles(files = shellProfileFiles()): Promise<ShellProfileRead> {
  const values: Record<string, string> = {};
  const unresolved = new Set<string>();
  const read: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    read.push(file);
    const parsed = parseShellProfile(text);
    for (const [key, value] of Object.entries(parsed.values)) {
      values[key] = value;
      if (parsed.unresolved.includes(key)) unresolved.add(key);
      else unresolved.delete(key);
    }
  }
  return { files: read, values, unresolved: [...unresolved] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function processValues(env: NodeJS.ProcessEnv): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") values[key] = value;
  }
  return values;
}

async function readWindowsDomain(
  id: "user" | "sys" | "volatile",
  deps: Required<Pick<OsDomainDeps, "readRegistry">> & OsDomainDeps,
): Promise<OsDomainRead> {
  const writable =
    id === "user"
      ? true
      : id === "sys"
        ? deps.machineWritable === true && deps.elevated === true
        : false;
  try {
    const values = await deps.readRegistry(id);
    return { id, available: true, writable, values, source: REGISTRY_PATHS[id] };
  } catch (error) {
    return { id, available: false, reason: messageOf(error), writable: false, values: {} };
  }
}

/**
 * Read the requested domains. A domain that cannot be read reports why instead
 * of failing the whole inventory, so a panel can still show the others.
 */
export async function readOsDomains(
  ids: readonly OsDomain[] = OS_DOMAINS,
  deps: OsDomainDeps = {},
): Promise<OsDomainRead[]> {
  const platform = deps.platform ?? process.platform;
  const windows = platform === "win32";
  // Bind real readers by reference so tests can inject without leaving unused
  // closures behind in the coverage denominator.
  const readRegistry = deps.readRegistry ?? readWindows;
  const readProfile = deps.readProfile ?? readPosix;
  const readShell = deps.readShell ?? readShellProfiles;
  const ready = { ...deps, readRegistry } as Required<Pick<OsDomainDeps, "readRegistry">> &
    OsDomainDeps;
  const out: OsDomainRead[] = [];
  for (const id of new Set(ids)) {
    if (id === "process") {
      out.push({
        id,
        available: true,
        writable: false,
        values: processValues(deps.processEnv ?? process.env),
        source: "DSH 进程环境",
      });
      continue;
    }
    if (id === "shell") {
      if (windows) {
        out.push({
          id,
          available: false,
          reason: "Windows 没有等价的 shell 配置域；用户与系统值已由注册表覆盖",
          writable: false,
          values: {},
        });
        continue;
      }
      try {
        let shell: ShellProfileRead;
        let source: string;
        if (deps.sampleShell) {
          try {
            shell = await deps.sampleShell();
            source =
              shell.files.length > 0 ? `实时采样 ${shell.files.join(", ")}` : "实时采样未返回文件";
          } catch (sampleError) {
            // A failed opt-in sample falls back to static parsing instead of
            // hiding the whole domain; the reason stays visible in `source`.
            shell = await readShell();
            source = `实时采样失败，回退配置文件：${messageOf(sampleError)}`;
          }
        } else {
          shell = await readShell();
          source = shell.files.join(", ") || "未找到 shell 配置文件";
        }
        out.push({
          id,
          available: true,
          writable: false,
          values: shell.values,
          unresolved: shell.unresolved,
          source,
        });
      } catch (error) {
        out.push({ id, available: false, reason: messageOf(error), writable: false, values: {} });
      }
      continue;
    }
    if (id === "volatile") {
      if (!windows) {
        out.push({
          id,
          available: false,
          reason: "会话易变环境只有 Windows 提供",
          writable: false,
          values: {},
        });
        continue;
      }
      out.push(await readWindowsDomain("volatile", ready));
      continue;
    }
    if (id === "sys") {
      if (!windows) {
        out.push({
          id,
          available: false,
          reason: "该平台没有机器级环境作用域；用户值在 shell 配置中",
          writable: false,
          values: {},
        });
        continue;
      }
      out.push(await readWindowsDomain("sys", ready));
      continue;
    }
    // user: the registry on Windows, the managed profile block on POSIX.
    if (windows) {
      out.push(await readWindowsDomain("user", ready));
      continue;
    }
    try {
      const values = await readProfile();
      out.push({ id, available: true, writable: true, values, source: "~/.profile" });
    } catch (error) {
      out.push({ id, available: false, reason: messageOf(error), writable: false, values: {} });
    }
  }
  return out;
}

/** Merge precedence: machine first, process last, so the closest wins. */
export const OS_MERGE_ORDER: readonly OsDomain[] = ["sys", "user", "volatile", "shell", "process"];

/**
 * Merge domains into the view a child process would see. Domains are ordered by
 * the platform's real precedence (`sys → user → volatile → shell → process`),
 * so a caller that passes them in registry order cannot let the machine value
 * shadow the user value. Later domains win and PATH-like values are left
 * verbatim; callers that need expansion use `expandPathValue` from the runtime
 * package.
 */
export function mergeDomains(domains: readonly OsDomainRead[]): Record<string, string> {
  const merged: Record<string, string> = {};
  const ordered = [...domains].sort(
    (left, right) => OS_MERGE_ORDER.indexOf(left.id) - OS_MERGE_ORDER.indexOf(right.id),
  );
  for (const domain of ordered) {
    if (!domain.available) continue;
    Object.assign(merged, domain.values);
  }
  return merged;
}
