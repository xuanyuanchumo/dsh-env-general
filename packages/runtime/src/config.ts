// R43: runtime config schema, shared types and facade over defaults/merge modules.
import Schema from "@deepseek-ai/schemastery";
import {
  SOURCE_FORMATS,
  SOURCE_SIGNATURE_ALGORITHMS,
  SOURCE_SIGNATURE_FORMATS,
  type RuntimeEnvVar,
  type RuntimeLauncher,
  type RuntimeSpec,
  type SourceSignatureKey,
  type SourceSignatureSpec,
  type SourceSpec,
} from "./types.js";
import type { VersionPin } from "./version-files.js";

/** Plugin configuration. */
export interface Config {
  runtimes: RuntimeSpec[];
  defaultMirror: "official" | "custom";
  offline: boolean;
  dataDir?: string;
  downloadTimeoutMs: number;
  /** Delete a `.part` older than this before resuming; 0 disables the age check. */
  partialMaxAgeMs: number;
  /** Delete a `.part` larger than this before resuming; 0 disables the size check. */
  partialMaxBytes: number;
  /** Hard cap on one archive download; 0 disables. */
  downloadMaxBytes: number;
  /** Extra attempts after a retryable network failure. */
  downloadRetries: number;
  /** Total bytes kept in one runtime's download cache; 0 disables eviction. */
  cacheMaxBytes: number;
  indexTimeoutMs: number;
  /** Timeout for one version probe, in milliseconds. */
  probeTimeoutMs: number;
  /** Wall-clock budget of one PATH probe, in milliseconds. */
  probeBudgetMs: number;
  /** What to do when an index row has no SHA-256. */
  checksumPolicy: "off" | "warn" | "require";
  /** TTL of the installed-version cache, in milliseconds. */
  runtimeCacheMs: number;
  /** Total wait for the runtime.json cross-process lock, in milliseconds. */
  lockTimeoutMs: number;
  /** Age after which an abandoned runtime.json lock may be removed. */
  lockStaleMs: number;
  /** Poll interval while another process holds the runtime.json lock. */
  lockRetryMs: number;
  /** TTL of remote index cache, in milliseconds. */
  indexCacheMs: number;
}

/**
 * Default `<TOOL>_HOME` variables used before R27. They stay in the removable
 * PATH set so re-activating a runtime clears `%DSH_NODE_HOME%\bin`-style
 * segments left by earlier releases without touching user-owned variables.
 */
const LEGACY_DEFAULT_ENV_KEYS: Record<string, string> = {
  node: "DSH_NODE_HOME",
  npm: "DSH_NPM_HOME",
  pnpm: "DSH_PNPM_HOME",
  python: "DSH_PYTHON_HOME",
  go: "DSH_GO_HOME",
  rust: "DSH_RUST_HOME",
};

/**
 * Family aliases allowed to name a PATH directory segment for each built-in
 * runtime. Keeping the list per family prevents a Node/nvm directory on PATH
 * from being reported as the active version of npm, Python, Maven or any other
 * runtime (R27).
 */
const RUNTIME_FAMILY_ALIASES: Record<string, readonly string[]> = {
  node: ["node", "nodejs", "nvm", "fnm", "volta"],
  npm: ["npm"],
  pnpm: ["pnpm"],
  python: ["python", "python3", "cpython", "pyenv", "py"],
  java: ["java", "jdk", "jre", "temurin", "corretto", "zulu", "sdkman", "graalvm"],
  maven: ["maven", "apache-maven", "m2"],
  gradle: ["gradle"],
  go: ["go", "golang"],
  rust: ["rust", "rustup", "rustc", "cargo"],
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function legacyEnvKeys(spec: RuntimeSpec): string[] {
  const legacy = LEGACY_DEFAULT_ENV_KEYS[spec.id];
  return legacy && legacy !== spec.envKey ? [legacy] : [];
}

export function runtimeFamilyPattern(spec: RuntimeSpec): RegExp {
  const aliases = RUNTIME_FAMILY_ALIASES[spec.id.toLowerCase()] ?? [spec.id];
  const body = aliases.map((alias) => escapeRegExp(alias)).join("|");
  return new RegExp(`^(?:${body})(?:$|[-_.\\d])`, "i");
}

const SignatureKeySchema: Schema<SourceSignatureKey> = Schema.object({
  id: Schema.string(),
  publicKey: Schema.string().required(),
  notAfter: Schema.string(),
  revoked: Schema.boolean(),
});

/** Shared shape of the archive and index signature configuration. */
const SignatureSchema: Schema<SourceSignatureSpec> = Schema.object({
  algorithm: Schema.union([...SOURCE_SIGNATURE_ALGORITHMS]).required(),
  publicKey: Schema.string(),
  publicKeys: Schema.array(SignatureKeySchema),
  url: Schema.string().required(),
  format: Schema.union([...SOURCE_SIGNATURE_FORMATS]).default("raw"),
  maxValidityMs: Schema.natural(),
  revokedKeyIds: Schema.array(Schema.string()),
  threshold: Schema.natural(),
  gpgKeyring: Schema.string(),
  gpgHome: Schema.string(),
});

const SourceSchema: Schema<SourceSpec> = Schema.object({
  id: Schema.string().required(),
  kind: Schema.union(["official", "custom", "mirror"]).default("custom"),
  url: Schema.string().required(),
  /** Higher values are tried first during install; defaults to 0. */
  priority: Schema.number().default(0),
  format: Schema.union([...SOURCE_FORMATS]).default("json"),
  /** Per-source override; inherit keeps the service-wide policy. */
  checksumPolicy: Schema.union(["inherit", "off", "warn", "require"]).default("inherit"),
  /** Optional detached signature; every archive must verify when present. */
  signature: SignatureSchema.required(false).default(undefined as unknown as SourceSignatureSpec),
  /** Optional detached signature over the raw index body. */
  indexSignature: SignatureSchema.required(false).default(
    undefined as unknown as SourceSignatureSpec,
  ),
});

const RuntimeEnvSchema: Schema<RuntimeEnvVar> = Schema.object({
  key: Schema.string().required(),
  value: Schema.string().required(),
});

const LauncherSchema: Schema<RuntimeLauncher> = Schema.object({
  name: Schema.string().required(),
  script: Schema.string().required(),
});

const RuntimeSchema: Schema<RuntimeSpec> = Schema.object({
  id: Schema.string().required(),
  displayName: Schema.string().required(),
  adapter: Schema.union([
    "native",
    "auto",
    "nvm",
    "fnm",
    "volta",
    "sdkman",
    "pyenv",
    "pyenv-win",
    "gvm",
    "rustup",
  ]).default("auto"),
  envKey: Schema.string().required(),
  root: Schema.string().required(),
  installRoots: Schema.array(Schema.string()).default([]),
  binSubdir: Schema.string().default(""),
  exe: Schema.string().required(),
  versionArgs: Schema.array(Schema.string()).default(["--version"]),
  sources: Schema.array(SourceSchema).default([]),
  env: Schema.array(RuntimeEnvSchema).default([]),
  pathTemplate: Schema.string(),
  pathSegments: Schema.array(Schema.string()).default([]),
  pathPriority: Schema.natural().default(0),
  launchers: Schema.array(LauncherSchema).default([]),
  probeHidden: Schema.boolean().default(true),
  probeUnknown: Schema.boolean().default(false),
});

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  runtimes: Schema.array(RuntimeSchema).default([]),
  defaultMirror: Schema.union(["official", "custom"]).default("official"),
  offline: Schema.boolean().default(false).volatile().description("Refuse all network access"),
  dataDir: Schema.string(),
  downloadTimeoutMs: Schema.natural()
    .default(180_000)
    .volatile()
    .description("Archive download inactivity timeout in milliseconds (reset on progress)"),
  partialMaxAgeMs: Schema.natural()
    .default(24 * 60 * 60 * 1000)
    .volatile()
    .description("Discard a .part file older than this (0 disables)"),
  partialMaxBytes: Schema.natural()
    .default(1024 * 1024 * 1024)
    .volatile()
    .description("Discard a .part file larger than this (0 disables)"),
  downloadMaxBytes: Schema.natural()
    .default(2 * 1024 * 1024 * 1024)
    .volatile()
    .description("Hard cap on one archive download in bytes (0 disables)"),
  downloadRetries: Schema.natural()
    .default(1)
    .volatile()
    .description("Extra attempts after a retryable download failure"),
  cacheMaxBytes: Schema.natural()
    .default(2 * 1024 * 1024 * 1024)
    .volatile()
    .description("Download-cache budget per runtime; oldest archives evicted first (0 disables)"),
  indexTimeoutMs: Schema.natural()
    .default(30_000)
    .volatile()
    .description("Version index inactivity timeout in milliseconds (reset on progress)"),
  probeTimeoutMs: Schema.natural()
    .default(10_000)
    .volatile()
    .description("One version probe timeout in milliseconds"),
  probeBudgetMs: Schema.natural()
    .default(15_000)
    .volatile()
    .description("Wall-clock budget of one PATH probe in milliseconds"),
  checksumPolicy: Schema.union(["off", "warn", "require"]).default("warn"),
  runtimeCacheMs: Schema.natural()
    .default(60_000)
    .volatile()
    .description("Installed-version cache TTL in milliseconds"),
  lockTimeoutMs: Schema.natural()
    .default(5_000)
    .volatile()
    .description("runtime.json lock wait in milliseconds"),
  lockStaleMs: Schema.natural()
    .default(30_000)
    .volatile()
    .description("Age after which an abandoned runtime.json lock may be removed"),
  lockRetryMs: Schema.natural()
    .default(25)
    .volatile()
    .description("Poll interval while another process holds the runtime.json lock"),
  indexCacheMs: Schema.natural()
    .default(600_000)
    .volatile()
    .description("Remote index cache TTL in milliseconds"),
}) as unknown as Schema<Config>;

/** What importing one pin would do to a scope. */
export type VersionFileAction =
  | "current"
  | "use"
  | "install"
  | "range-unmatched"
  | "missing-runtime"
  | "shadowed";

/** One version pin enriched with local install state. */
export interface VersionFilePreviewRow extends VersionPin {
  installed: boolean;
  resolved?: string;
  current?: string;
  action: VersionFileAction;
  note?: string;
}

/** Read-only result of scanning a project's ecosystem version files. */
export interface VersionFilePreview {
  root: string;
  scope: string;
  files: Array<{ file: string; format: string }>;
  pins: VersionFilePreviewRow[];
  warnings: string[];
}

/** Result of applying the applicable pins. */
export interface VersionFileApplyResult extends VersionFilePreview {
  applied: Array<{ runtimeId: string; version: string; scope: string }>;
  skipped: Array<{ runtimeId: string; requested: string; reason: string }>;
}

/** Bounded backoff for a failed `runtime.json` save; exhausted stays visible. */
export const SAVE_RETRY_DELAYS = [500, 1_000, 2_000, 4_000, 8_000] as const;

/** Canonical JSON so key order from disk or memory cannot fake a change. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export { defaultRuntimes } from "./config-defaults.js";
export { configFingerprint, configOf, mergeConfig, preferredJob } from "./config-merge.js";
export type {
  ConfigConflictChoices,
  ConfigConflictDetails,
  ConfigConflictField,
  RuntimeConfig,
} from "./config-merge.js";
