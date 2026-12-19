/**
 * Host capability contract.
 *
 * A plugin can only rely on the host surface it can observe. Version ranges are
 * a proxy for that surface: they are useful for install-time refusal below a
 * tested floor, but an upper bound would make every future host release a
 * deliberate re-release of this plugin even when nothing it uses changed.
 *
 * This module therefore describes *capabilities*, not versions. The declared
 * `engines.dsh` range keeps the floor and leaves the upper bound open; the
 * report below tells the user which host tier is running, which optional
 * services are absent, and what that costs. Behaviour never branches on the
 * version number — only on the probes — so an unlisted 0.4.x host keeps
 * working while the report says it is unverified.
 *
 * @module dsh-env-core/host-contract
 */

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { EnvError, ErrorCode } from "./errors.js";

/** Compatibility tier of the running host, derived from an exact version when known. */
export type HostTier = "verified" | "forward" | "unverified";

/** One probed host capability. */
export interface HostCapability {
  /** Stable capability id used by diagnostics. */
  id: string;
  /** Whether the plugin cannot mount without it. */
  required: boolean;
  /** Whether the structural probe succeeded. */
  ok: boolean;
  /** What the probe looked for, shown when `ok` is false. */
  detail: string;
}

/** Result of probing the host once. Plain data so it survives lossless JSON. */
export interface HostContractReport {
  /** Exact host version when the host exposes it; omitted otherwise. */
  version?: string;
  /** Compatibility tier; `unverified` never blocks mounting on its own. */
  tier: HostTier;
  /** Ordered capability rows. */
  capabilities: HostCapability[];
  /** Required capability ids that failed; mounting stops when non-empty. */
  missing: string[];
  /** Optional capability ids that failed; features degrade to explicit errors. */
  degraded: string[];
  /** Human notes about tier or degraded features. */
  notes: string[];
  /** ISO timestamp of the probe. */
  checkedAt: string;
}

/** Hosts this release executed against in CI or on a real desktop. */
export const VERIFIED_HOSTS = ["0.2.3-alpha.4", "0.3.0-rc.1", "0.3.0-rc.2", "0.3.0-rc.4"] as const;
/** Host minor lines covered by the forward matrix without execution. */
export const FORWARD_HOST_LINES: ReadonlyArray<{ major: number; minor: number }> = [
  { major: 0, minor: 3 },
];

/** Lowest host version the plugin declares support for. */
export const HOST_FLOOR = "0.2.3-alpha.2";

/** Environment keys a host may use to publish its exact version. */
const VERSION_ENV_KEYS = ["DSH_VERSION", "DSH_HOST_VERSION", "DSH_CLI_VERSION"] as const;

/** Packages whose manifest version identifies the running host when resolvable. */
const VERSION_PACKAGES = [
  "@deepseek-ai/dsh-app-boot/package.json",
  "@deepseek-ai/dsh/package.json",
] as const;

/** Structural context surface; every probe tolerates a missing method. */
interface HostFace {
  get?: (name: string, required?: boolean) => unknown;
  effect?: unknown;
  on?: unknown;
}

/** Structural storage face used by `openKvStore`. */
interface StorageFace {
  backend?: { get?: (name: string) => { kv?: { open?: unknown } } | undefined };
}

/** Structural settings face used by the settings bridge. */
interface SettingsFace {
  configure?: unknown;
}

/** Structural credential face used by the vault. */
interface CredentialFace {
  resolve?: unknown;
  set?: unknown;
  unset?: unknown;
}

/** Structural approval face used by reveal gating. */
interface ApprovalFace {
  request?: unknown;
}

/** Structural working-directory face used by project auto-activation. */
interface DirectoryFace {
  get?: unknown;
}

/** Structural tool registry face used by the tool package. */
interface ToolRegistryFace {
  register?: unknown;
}

/** Structural launch-environment snapshot face used by provenance diagnostics. */
interface LaunchEnvironmentFace {
  get?: unknown;
  getFrom?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read the exact host version without importing host code.
 *
 * Order: explicit environment keys, then a resolvable host manifest. Desktop
 * builds bundle their packages, and CLI profiles may not carry them, so an
 * absent answer is normal and only makes the tier `unverified`.
 */
export function readHostVersion(
  env: NodeJS.ProcessEnv = process.env,
  resolve: (name: string) => string = (name) => createRequire(import.meta.url).resolve(name),
): string | undefined {
  for (const key of VERSION_ENV_KEYS) {
    const value = env[key]?.trim();
    if (value && isVersionLike(value)) return value;
  }
  for (const name of VERSION_PACKAGES) {
    try {
      const manifest = JSON.parse(readFileSync(resolve(name), "utf8")) as { version?: unknown };
      if (typeof manifest.version === "string" && isVersionLike(manifest.version)) {
        return manifest.version;
      }
    } catch {
      // Not resolvable from inside a bundled host; the next strategy may work.
    }
  }
  return undefined;
}

/** Whether a string looks like a SemVer release or prerelease. */
function isVersionLike(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(value);
}

/** Numeric major/minor of one version, or undefined when unparsable. */
function lineOf(version: string): { major: number; minor: number } | undefined {
  const match = /^(\d+)\.(\d+)\./u.exec(version);
  if (!match) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

/** Classify an exact host version into the compatibility tier. */
export function hostTierOf(version?: string): HostTier {
  if (!version) return "unverified";
  if ((VERIFIED_HOSTS as readonly string[]).includes(version)) return "verified";
  const line = lineOf(version);
  if (
    line &&
    FORWARD_HOST_LINES.some((item) => item.major === line.major && item.minor === line.minor)
  ) {
    return "forward";
  }
  return "unverified";
}

/** Read one optional service without letting a throwing getter escape. */
function serviceOf<T>(host: HostFace, name: string): T | undefined {
  try {
    return host.get?.(name, false) as T | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Probe the host surface.
 *
 * @param ctx Cordis context of the mounting plugin.
 * @param options Required capability ids beyond the always-required Cordis
 *   primitives, plus an injectable version reader for tests.
 * @returns The report; never throws, so a probe can run on every call.
 */
export function probeHostContract(
  ctx: unknown,
  options: {
    required?: readonly string[];
    env?: NodeJS.ProcessEnv;
    resolve?: (name: string) => string;
    now?: () => Date;
  } = {},
): HostContractReport {
  const host = (isRecord(ctx) ? ctx : {}) as HostFace;
  const required = new Set(["cordis", ...(options.required ?? [])]);
  const version = readHostVersion(options.env, options.resolve);
  const storage = serviceOf<StorageFace>(host, "storage");
  const settings = serviceOf<SettingsFace>(host, "settings");
  const credentials = serviceOf<CredentialFace>(host, "credentials");
  const approval = serviceOf<ApprovalFace>(host, "approval");
  const directory = serviceOf<DirectoryFace>(host, "workingDirectory");
  const tools = serviceOf<ToolRegistryFace>(host, "tools");
  const launchEnvironment = serviceOf<LaunchEnvironmentFace>(host, "launchEnvironment");

  const capabilities: HostCapability[] = [
    {
      id: "cordis",
      required: required.has("cordis"),
      ok:
        typeof host.get === "function" &&
        typeof host.effect === "function" &&
        typeof host.on === "function",
      detail: "ctx.get / ctx.effect / ctx.on",
    },
    {
      id: "storage",
      required: required.has("storage"),
      ok: typeof storage?.backend?.get === "function",
      detail: "ctx.storage.backend.get(name)",
    },
    {
      id: "settings",
      required: required.has("settings"),
      ok: typeof settings?.configure === "function",
      detail: "ctx.settings.configure({ auto: true })",
    },
    {
      id: "credentials",
      required: required.has("credentials"),
      ok:
        typeof credentials?.resolve === "function" &&
        typeof credentials.set === "function" &&
        typeof credentials.unset === "function",
      detail: "ctx.credentials resolve/set/unset",
    },
    {
      id: "approval",
      required: required.has("approval"),
      ok: typeof approval?.request === "function",
      detail: "ctx.approval.request({ agent, toolName, reason })",
    },
    {
      id: "workingDirectory",
      required: required.has("workingDirectory"),
      ok: typeof directory?.get === "function",
      detail: "ctx.workingDirectory.get(session)",
    },
    {
      id: "tools",
      required: required.has("tools"),
      ok: typeof tools?.register === "function",
      detail: "ctx.tools.register(definition)",
    },
    {
      id: "launchEnvironment",
      required: required.has("launchEnvironment"),
      ok:
        typeof launchEnvironment?.get === "function" ||
        typeof launchEnvironment?.getFrom === "function",
      detail: "ctx.launchEnvironment get/getFrom",
    },
  ];

  const missing = capabilities.filter((row) => row.required && !row.ok).map((row) => row.id);
  const degraded = capabilities.filter((row) => !row.required && !row.ok).map((row) => row.id);
  const tier = hostTierOf(version);
  const notes: string[] = [];
  if (!version) {
    notes.push("宿主版本不可见；按能力探测运行，未声明具体版本。");
  } else if (tier === "unverified") {
    notes.push(`宿主 ${version} 不在实测矩阵内；按能力探测继续运行，缺失能力会列在 degraded。`);
  }
  if (degraded.length > 0) {
    notes.push(`可选能力缺失：${degraded.join(", ")}；相关功能会以明确错误降级。`);
  }

  return {
    ...(version === undefined ? {} : { version }),
    tier,
    capabilities,
    missing,
    degraded,
    notes,
    checkedAt: (options.now ?? (() => new Date()))().toISOString(),
  };
}

/** One-line summary for logs and health payloads. */
export function hostContractSummary(report: HostContractReport): string {
  const version = report.version ?? "unknown";
  const degraded = report.degraded.length === 0 ? "" : `; degraded ${report.degraded.join(",")}`;
  return `host ${version} (${report.tier})${degraded}`;
}

/**
 * Stop mounting when a required capability is missing.
 *
 * Only required rows throw: an absent optional service must degrade instead.
 * The message names the probe and the remedy so a future host rename is
 * diagnosed in one line instead of an obscure constructor failure.
 */
export function assertHostContract(report: HostContractReport): void {
  if (report.missing.length === 0) return;
  const detail = report.capabilities
    .filter((row) => row.required && !row.ok)
    .map((row) => `${row.id} (${row.detail})`)
    .join("; ");
  throw new EnvError(
    ErrorCode.hostIncompatible,
    `dsh-env requires host capabilities that are missing: ${detail}. ` +
      `The running host may be newer than this plugin; update dsh-env-general or report the host version.`,
    { details: report },
  );
}
