/**
 * Read-only inventory of the environment domains around the plugin: the DSH
 * process, the Windows registry (user, machine and session volatile), the POSIX
 * profile block and the shell rc files a user actually sources.
 * @module dsh-env-system/domains
 */

import { REGISTRY_PATHS, readWindows, type WindowsScope } from "./windows.js";
import { readPosixProfiles } from "./posix.js";
import {
  readShellProfiles,
  readWindowsShellProfiles,
  type ShellProfileRead,
} from "./shell-profiles.js";

export {
  parsePowerShellProfile,
  parseShellProfile,
  powershellProfileFiles,
  readShellProfiles,
  readWindowsShellProfiles,
  shellProfileFiles,
} from "./shell-profiles.js";
export type { ShellProfileRead } from "./shell-profiles.js";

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
  const readProfile = deps.readProfile ?? readPosixProfiles;
  const readShell = deps.readShell ?? (windows ? readWindowsShellProfiles : readShellProfiles);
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
          const empty = windows ? "未找到 PowerShell 或 shell 配置文件" : "未找到 shell 配置文件";
          source = shell.files.join(", ") || empty;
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
      out.push({
        id,
        available: true,
        writable: true,
        values,
        source: "~/.profile 与已有 shell rc 受管块",
      });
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
 *
 * On Windows variable names are case-insensitive: when a later domain carries
 * `PATH` while an earlier one stored `Path`, the earlier spelling is removed
 * instead of surviving as a second key that exact-match lookups could read
 * back as the effective value.
 */
export function mergeDomains(
  domains: readonly OsDomainRead[],
  windows = process.platform === "win32",
): Record<string, string> {
  const merged: Record<string, string> = {};
  // Latest spellings per case-insensitive id, so a later domain replaces an
  // earlier `Path` with `PATH` while duplicates inside one domain survive for
  // `diffScopeWithOs` to report.
  const spellings = new Map<string, string[]>();
  const ordered = [...domains].sort(
    (left, right) => OS_MERGE_ORDER.indexOf(left.id) - OS_MERGE_ORDER.indexOf(right.id),
  );
  for (const domain of ordered) {
    if (!domain.available) continue;
    if (!windows) {
      Object.assign(merged, domain.values);
      continue;
    }
    const current = new Map<string, string[]>();
    for (const key of Object.keys(domain.values)) {
      const id = key.toUpperCase();
      const list = current.get(id) ?? [];
      list.push(key);
      current.set(id, list);
    }
    for (const [id, keys] of current) {
      for (const previous of spellings.get(id) ?? []) {
        if (!keys.includes(previous)) delete merged[previous];
      }
      spellings.set(id, keys);
    }
    Object.assign(merged, domain.values);
  }
  return merged;
}
