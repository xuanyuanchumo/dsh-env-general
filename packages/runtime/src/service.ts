import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm, stat, writeFile, rename, chmod } from "node:fs/promises";
import { basename, dirname, join, resolve as resolvePath, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import {
  EnvError,
  ErrorCode,
  defaultDataDir,
  joinPath,
  keyId,
  liveConfig,
  normalizeSegment,
  sanitizeDiagnosticText,
  splitPath,
  type ApplyResult,
  type EnvService,
} from "dsh-env-core";
import {
  sanitizeEnv,
  syncSystemScope,
  type ScopeChange,
  type ScopeSyncResult,
  type SystemTarget,
} from "dsh-env-system";
import {
  archiveNameFor,
  download,
  extractArchive,
  isFatalTransferError,
  sweepCache,
} from "./download.js";
import {
  adapterAvailable,
  adapterBinSubdir,
  adapterEnvPatch,
  adapterInstall,
  adapterInstalled,
  adapterRemote,
  adapterRemove,
  adapterRoot,
  adapterVersionPath,
  isSafeVersion,
} from "./adapters.js";
import { fetchIndexMeta, isSourceFormat, type IndexEntry } from "./sources.js";
import { RuntimeJobs, type RuntimeJobView } from "./jobs.js";
import { removeFile, removeTree } from "./fsx.js";
import { acquireFileLock } from "./file-lock.js";
import {
  PATH_SCOPES,
  cleanPathSegment,
  exeDirOf,
  exeSubdirOf,
  expandPathValue,
  folderVersion,
  matchExecutables,
  probeDirectory,
  probePath,
  renderPathSegment,
  runVersionCommand,
  type PathProbeResult,
  type PathScopeId,
  type PathValue,
  type VersionRunner,
} from "./pathprobe.js";
import {
  ADAPTER_KINDS,
  SOURCE_FORMATS,
  SOURCE_SIGNATURE_ALGORITHMS,
  SOURCE_SIGNATURE_FORMATS,
  type AdapterId,
  type AdapterKind,
  type InstallResult,
  type PathResolution,
  type PathScanSettings,
  type PathScope,
  type RuntimeConfigurePatch,
  type RuntimeDoc,
  type RuntimeInstallRecord,
  type RuntimeLockAction,
  type RuntimeLockApplyResult,
  type RuntimeLockChecksum,
  type RuntimeLockEntry,
  type RuntimeLockExportResult,
  type RuntimeLockFile,
  type RuntimeLockRow,
  type RuntimeLockVerifyResult,
  type RuntimeEnvVar,
  type RuntimeLauncher,
  type RuntimeScan,
  type RuntimeScanRow,
  type RuntimeSpec,
  type RuntimeView,
  type RuntimeVersionsResult,
  type SourceHealth,
  type SourceProbe,
  type SourceSignatureKey,
  type SourceSignatureSpec,
  type SourceSpec,
  type SourceView,
  type UpdateCheck,
  type UpdateReport,
  type UpdateResult,
  type UseResult,
  type VersionInfo,
} from "./types.js";
import {
  compareVersions,
  parseVersion,
  parseVersionName,
  selectVersion,
  sortVersions,
} from "./versions.js";
import { scanVersionFiles, type VersionPin } from "./version-files.js";
import {
  MAX_LOCK_BYTES,
  RUNTIME_LOCK_FILE,
  parseRuntimeLock,
  serializeRuntimeLock,
} from "./lockfile.js";
import {
  MAX_SIGNATURE_KEYS,
  signatureKeyList,
  signatureUrlFor,
  type SourceSignatureMetadata,
} from "./signature.js";
import {
  metricsAuditRows,
  metricsSnapshot,
  recordMetric,
  type MetricAuditRow,
  type RuntimeMetrics,
} from "./metrics.js";

const execFileAsync = promisify(execFile);

const WINDOWS = process.platform === "win32";
const EXE = WINDOWS ? ".exe" : "";
/** Upper bound on manual probe directories kept in `runtime.json`. */
const MAX_MANUAL_ROOTS = 64;

/** Numeric major component of a semantic version, if one can be parsed. */
function majorOf(version: string | undefined): number | undefined {
  if (!version) return undefined;
  const parsed = parseVersion(version);
  if (!parsed) return undefined;
  const major = Number.parseInt(parsed.split(".")[0] ?? "", 10);
  return Number.isFinite(major) ? major : undefined;
}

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

function defaultRuntimes(dataDir?: string): RuntimeSpec[] {
  const home = dataDir ?? defaultDataDir();
  const adoptOs = WINDOWS ? "windows" : process.platform === "darwin" ? "mac" : "linux";
  const adoptArch = process.arch === "arm64" ? "aarch64" : "x64";
  const adoptium = (feature: number): SourceSpec => ({
    id: `java-${feature}`,
    kind: "official",
    url: `https://api.adoptium.net/v3/assets/latest/${feature}/hotspot?architecture=${adoptArch}&image_type=jdk&os=${adoptOs}&vendor=eclipse`,
    format: "adoptium",
  });
  return [
    {
      id: "node",
      displayName: "Node.js",
      adapter: "auto",
      envKey: "NODE_HOME",
      root: join(home, "runtimes", "node"),
      binSubdir: WINDOWS ? "" : "bin",
      exe: `node${EXE}`,
      versionArgs: ["--version"],
      sources: [
        {
          id: "node-official",
          kind: "official",
          url: "https://nodejs.org/dist/index.json",
          format: "node",
        },
      ],
    },
    {
      id: "npm",
      displayName: "npm",
      adapter: "native",
      envKey: "NPM_HOME",
      root: join(home, "runtimes", "npm"),
      binSubdir: "",
      exe: WINDOWS ? "npm.cmd" : "npm",
      versionArgs: ["--version"],
      // Package-manager shims must stay ahead of the Node segment so switching
      // npm does not get shadowed by the npm bundled in the active Node.
      pathPriority: 100,
      launchers: [
        { name: "npm", script: "bin/npm-cli.js" },
        { name: "npx", script: "bin/npx-cli.js" },
      ],
      sources: [
        {
          id: "npm-registry",
          kind: "official",
          url: "https://registry.npmjs.org/npm",
          format: "npm",
        },
      ],
    },
    {
      id: "pnpm",
      displayName: "pnpm",
      adapter: "native",
      envKey: "PNPM_HOME",
      root: join(home, "runtimes", "pnpm"),
      binSubdir: "",
      exe: WINDOWS ? "pnpm.cmd" : "pnpm",
      versionArgs: ["--version"],
      pathPriority: 100,
      launchers: [
        { name: "pnpm", script: "bin/pnpm.mjs" },
        { name: "pnpx", script: "bin/pnpx.mjs" },
        { name: "pn", script: "bin/pnpm.mjs" },
        { name: "pnx", script: "bin/pnpx.mjs" },
      ],
      sources: [
        {
          id: "pnpm-registry",
          kind: "official",
          url: "https://registry.npmjs.org/pnpm",
          format: "npm",
        },
      ],
    },
    {
      id: "python",
      displayName: "Python",
      adapter: "auto",
      envKey: "PYTHON_HOME",
      root: join(home, "runtimes", "python"),
      binSubdir: WINDOWS ? "" : "bin",
      exe: WINDOWS ? "python.exe" : "python3",
      versionArgs: ["--version"],
      // Windows embeddable installs commonly use `python310` / `python27`
      // instead of full semver directory names; probe the binary for the exact
      // patch when the name is not enough.
      probeUnknown: true,
      // Windows keeps pip and console scripts in `Scripts`; POSIX installs the
      // interpreter in `bin`. Both segments are expressed through the home
      // variable so a switch never leaves an absolute install path on PATH.
      pathSegments: WINDOWS ? ["{env}", "{env}/Scripts"] : ["{env}/{bin}"],
      sources: [
        {
          id: "python-standalone",
          kind: "official",
          // python-build-standalone publishes relocatable CPython builds with
          // pip bundled for Windows, macOS and Linux; the single release object
          // keeps the index payload small enough for slow networks.
          url: "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest",
          format: "python",
        },
      ],
    },
    {
      id: "java",
      displayName: "Java (Temurin JDK)",
      adapter: "auto",
      envKey: "JAVA_HOME",
      root: join(home, "runtimes", "java"),
      binSubdir: "bin",
      exe: `java${EXE}`,
      versionArgs: ["-version"],
      // `jdk-17` is a common vendor folder name and has no patch number. Probe
      // for a full version first; if the JDK still reports only `17`, the
      // family parser canonicalizes it to 17.0.0.
      probeUnknown: true,
      sources: [8, 17, 21, 25].map(adoptium),
    },
    {
      id: "maven",
      displayName: "Maven",
      adapter: "native",
      envKey: "MAVEN_HOME",
      root: join(home, "runtimes", "maven"),
      binSubdir: "bin",
      exe: WINDOWS ? "mvn.cmd" : "mvn",
      versionArgs: ["--version"],
      // M2_HOME is still read by older Maven wrappers and IDE integrations;
      // MAVEN_HOME remains the primary home variable.
      env: [{ key: "M2_HOME", value: "{home}" }],
      sources: [
        {
          id: "maven-central",
          kind: "official",
          url: "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/maven-metadata.xml",
          format: "maven",
        },
      ],
    },
    {
      id: "gradle",
      displayName: "Gradle",
      adapter: "native",
      envKey: "GRADLE_HOME",
      root: join(home, "runtimes", "gradle"),
      binSubdir: "bin",
      exe: WINDOWS ? "gradle.bat" : "gradle",
      versionArgs: ["--version"],
      sources: [
        {
          id: "gradle-services",
          kind: "official",
          url: "https://services.gradle.org/versions/all",
          format: "gradle",
        },
      ],
    },
    {
      id: "go",
      displayName: "Go",
      adapter: "auto",
      envKey: "GO_HOME",
      root: join(home, "runtimes", "go"),
      binSubdir: "bin",
      exe: `go${EXE}`,
      versionArgs: ["version"],
      probeUnknown: true,
      // GOROOT is what editors and build tools read; the `go` command itself
      // can infer it from the executable path, but external integrations often
      // do not. Built-in home variables follow the `<TOOL>_HOME` convention
      // (R27), while GOROOT stays as the ecosystem compatibility variable.
      env: [{ key: "GOROOT", value: "{home}" }],
      sources: [
        { id: "go-official", kind: "official", url: "https://go.dev/dl/?mode=json", format: "go" },
      ],
    },
    {
      id: "rust",
      displayName: "Rust",
      adapter: "auto",
      envKey: "RUST_HOME",
      root: join(home, "runtimes", "rust"),
      binSubdir: "bin",
      exe: `rustc${EXE}`,
      versionArgs: ["--version"],
      // rustup installs toolchain binaries under the toolchain root and keeps
      // the `rustup` proxy plus cargo subcommands in CARGO_HOME/bin. Both
      // directories matter: the first runs rustc/cargo, the second exposes
      // rustup and `cargo <subcommand>`.
      pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
      sources: [],
    },
  ];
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

function legacyEnvKeys(spec: RuntimeSpec): string[] {
  const legacy = LEGACY_DEFAULT_ENV_KEYS[spec.id];
  return legacy && legacy !== spec.envKey ? [legacy] : [];
}

function runtimeFamilyPattern(spec: RuntimeSpec): RegExp {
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
const SAVE_RETRY_DELAYS = [500, 1_000, 2_000, 4_000, 8_000] as const;

/** Canonical JSON so key order from disk or memory cannot fake a change. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Configuration half of the runtime document; job history has its own merge. */
type RuntimeConfig = Omit<RuntimeDoc, "jobs">;

/** One overlapping field that needs a human decision after a concurrent save. */
export interface ConfigConflictField {
  /** Dot/bracket path, e.g. `sources.node[mirror].url`. */
  path: string;
  /** JSON preview of the loaded baseline, the in-memory value and disk value. */
  base: string;
  mine: string;
  disk: string;
}

/** Error details returned with `E_STATE_INCONSISTENT` for a config conflict. */
export interface ConfigConflictDetails {
  conflicts: ConfigConflictField[];
}

/** Per-field resolution supplied by the panel. */
export type ConfigConflictChoices = Record<string, "mine" | "disk">;

function conflictPreview(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? "null";
  } catch {
    text = String(value);
  }
  return text.length > 2_000 ? `${text.slice(0, 1_997)}...` : text;
}

function configConflictField(
  path: string,
  base: unknown,
  mine: unknown,
  disk: unknown,
): ConfigConflictField {
  return {
    path: path || "<root>",
    base: conflictPreview(base),
    mine: conflictPreview(mine),
    disk: conflictPreview(disk),
  };
}

interface ResolvedConflict {
  resolved: boolean;
  value: unknown;
}

/** Apply a panel choice or record the field for a later decision. */
function resolveConflict(
  path: string,
  base: unknown,
  mine: unknown,
  disk: unknown,
  conflicts: ConfigConflictField[],
  choices?: ConfigConflictChoices,
): ResolvedConflict {
  const key = path || "<root>";
  if (choices?.[key] === "disk") return { resolved: true, value: disk };
  if (choices?.[key] === "mine") return { resolved: true, value: mine };
  conflicts.push(configConflictField(key, base, mine, disk));
  return { resolved: false, value: mine };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Deep, JSON-safe copy of the configuration half of a runtime document. */
function configOf(doc: RuntimeDoc): RuntimeConfig {
  const copy: Record<string, unknown> = { ...doc };
  delete copy.jobs;
  return JSON.parse(JSON.stringify(copy)) as RuntimeConfig;
}

/** Fingerprint everything except the mergeable job history. */
function configFingerprint(doc: RuntimeDoc): string {
  return canonicalJson(configOf(doc));
}

/**
 * Merge arrays of records that carry a unique string `id` (source lists). The
 * id is the identity, so two windows adding different sources do not conflict.
 * Arrays without ids, or with duplicate ids, stay conservative and conflict.
 */
function mergeConfigArray(
  base: unknown[],
  memory: unknown[],
  disk: unknown[],
  path: string,
  conflicts: ConfigConflictField[],
  choices?: ConfigConflictChoices,
): unknown[] {
  const keyed = (value: unknown): value is Record<string, unknown> & { id: string } =>
    isRecord(value) && typeof value.id === "string";
  if (![...base, ...memory, ...disk].every(keyed)) {
    return resolveConflict(path, base, memory, disk, conflicts, choices).value as unknown[];
  }
  const index = (items: unknown[]): Map<string, unknown> => {
    const map = new Map<string, unknown>();
    for (const item of items) {
      if (!keyed(item) || map.has(item.id)) return new Map();
      map.set(item.id, item);
    }
    return map;
  };
  const baseItems = index(base);
  const memoryItems = index(memory);
  const diskItems = index(disk);
  if (
    baseItems.size !== base.length ||
    memoryItems.size !== memory.length ||
    diskItems.size !== disk.length
  ) {
    return resolveConflict(path, base, memory, disk, conflicts, choices).value as unknown[];
  }
  const ids = new Set([...baseItems.keys(), ...memoryItems.keys(), ...diskItems.keys()]);
  const merged: unknown[] = [];
  for (const id of ids) {
    const value = mergeConfigValue(
      baseItems.get(id),
      memoryItems.get(id),
      diskItems.get(id),
      `${path}[${id}]`,
      conflicts,
      choices,
    );
    if (value !== undefined) merged.push(value);
  }
  return merged;
}

/**
 * Three-way merge one configuration value. If only one side moved from the
 * baseline, that side wins. If both moved identically, the value is stable.
 * Plain records merge recursively and id-keyed arrays merge by id, so two
 * windows editing different runtimes, fields or sources do not discard each
 * other; arrays and scalars that both moved differently are genuine conflicts.
 */
function mergeConfigValue(
  base: unknown,
  memory: unknown,
  disk: unknown,
  path: string,
  conflicts: ConfigConflictField[],
  choices?: ConfigConflictChoices,
): unknown {
  const memoryJson = canonicalJson(memory);
  const diskJson = canonicalJson(disk);
  const baseJson = canonicalJson(base);
  if (memoryJson === diskJson) return memory;
  if (memoryJson === baseJson) return disk;
  if (diskJson === baseJson) return memory;
  if (Array.isArray(memory) && Array.isArray(disk) && (base === undefined || Array.isArray(base))) {
    return mergeConfigArray(
      Array.isArray(base) ? base : [],
      memory,
      disk,
      path,
      conflicts,
      choices,
    );
  }
  if (isRecord(memory) && isRecord(disk) && (base === undefined || isRecord(base))) {
    const baseRecord = isRecord(base) ? base : {};
    const merged: Record<string, unknown> = {};
    const keys = new Set([
      ...Object.keys(baseRecord),
      ...Object.keys(memory),
      ...Object.keys(disk),
    ]);
    for (const key of keys) {
      const value = mergeConfigValue(
        baseRecord[key],
        memory[key],
        disk[key],
        path ? `${path}.${key}` : key,
        conflicts,
        choices,
      );
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }
  return resolveConflict(path, base, memory, disk, conflicts, choices).value;
}

/** Merge the configuration halves; conflicts list overlapping field paths. */
function mergeConfig(
  base: RuntimeConfig,
  memory: RuntimeConfig,
  disk: RuntimeConfig,
  choices?: ConfigConflictChoices,
): { value: RuntimeConfig; conflicts: ConfigConflictField[] } {
  const conflicts: ConfigConflictField[] = [];
  const value = mergeConfigValue(base, memory, disk, "", conflicts, choices) as RuntimeConfig;
  return { value, conflicts };
}

/** Pick the more advanced record when merging job history from two processes. */ function preferredJob(
  left: RuntimeJobView,
  right: RuntimeJobView,
): RuntimeJobView {
  const leftRunning = left.status === "running";
  const rightRunning = right.status === "running";
  if (leftRunning !== rightRunning) return leftRunning ? right : left;
  return (right.finishedAt ?? 0) > (left.finishedAt ?? 0) ? right : left;
}

/** Runtime version manager exposed as `ctx.envRuntime`. */
export class EnvRuntimeService extends Service {
  readonly config: Config;
  private readonly specs: RuntimeSpec[];
  private doc: RuntimeDoc = { version: 1, sources: {}, locks: {} };
  /** Canonical configuration seen at load or last successful save. */
  private configBaseline?: RuntimeConfig;
  private readonly docPath: string;
  private readonly loaded: Promise<void>;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly adapterCache = new Map<string, Promise<AdapterId>>();
  private readonly rootCache = new Map<string, Promise<string>>();
  private readonly installedCache = new Map<string, { at: number; versions: string[] }>();
  private readonly locationCache = new Map<
    string,
    { at: number; locations: Map<string, string> }
  >();
  private readonly versionPathCache = new Map<string, string>();
  private readonly indexCache = new Map<
    string,
    { at: number; rows: IndexEntry[]; etag?: string; expiresAt?: string }
  >();
  /**
   * Concurrent no-signal reads of one source share a single fetch. Signals are
   * caller-owned, so a caller that can abort never joins another caller's
   * request.
   */
  private readonly indexInflight = new Map<string, Promise<IndexEntry[]>>();
  private readonly sourceHealth = new Map<string, SourceHealth>();
  private readonly jobs: RuntimeJobs;
  private persistenceFailure?: string;
  private saveRetryTimer?: ReturnType<typeof setTimeout>;
  private saveRetryAttempts = 0;
  /** Incremented by explicit conflict actions to invalidate queued/in-flight retries. */
  private saveRetryEpoch = 0;
  private jobsRefreshAt = 0;
  private jobsRefresh?: Promise<void>;
  /** True after the plugin fiber unloaded; blocks timers and late document writes. */
  private disposed = false;

  /**
   * Effective data directory. Public so the panel can watch `runtime.json`
   * even when `config.dataDir` is left to the service default.
   */
  get dataDir(): string {
    return dirname(this.docPath);
  }

  constructor(ctx: Context, config: Config) {
    super(ctx, "envRuntime");
    this.config = liveConfig(config);
    this.specs =
      this.config.runtimes.length > 0 ? this.config.runtimes : defaultRuntimes(this.config.dataDir);
    this.docPath = join(this.config.dataDir ?? defaultDataDir(), "runtime.json");
    this.jobs = new RuntimeJobs(
      20,
      {
        // Persist a projection on every transition. Wait for the document to
        // load first, otherwise an early job would save the empty defaults over
        // the real runtime.json. A failed save stays advisory and never turns a
        // completed install into a failure.
        save: (views) => {
          void this.loaded
            .then(() => {
              this.doc.jobs = [...views];
              return this.saveDoc();
            })
            .catch(() => undefined);
        },
      },
      // Background failures bypass the tool wrapper; record a values-free
      // failure audit entry when the core diagnostics surface is available.
      (view) => {
        try {
          const host = this.ctx as unknown as {
            envCore?: EnvService;
            get?: (name: string) => unknown;
          };
          const core = (host.envCore ?? host.get?.("envCore")) as EnvService | undefined;
          const keys = [view.request?.runtimeId, view.request?.version].filter(
            (value): value is string => typeof value === "string" && value.length > 0,
          );
          core?.recordFailure?.({
            source: "runtime-job",
            op: `job:${view.kind}`,
            code: view.error?.code ?? "E_PROVIDER_FAILED",
            message: view.error?.message ?? `background job ${view.id} failed`,
            ...(keys.length > 0 ? { keys } : {}),
          });
        } catch {
          // Failure telemetry must never affect job settlement or persistence.
        }
      },
    );
    this.loaded = this.loadDoc();
    // A corrupt runtime.json rejects `loaded`; attach a no-op handler so the
    // rejection never surfaces as unhandledRejection before the first caller
    // awaits it. Awaiters still observe the original SyntaxError.
    void this.loaded.catch(() => undefined);
  }

  /**
   * Release plugin-owned work when the cordis fiber unloads or hot-reloads:
   * cancel the persistence retry timer, interrupt running background jobs and
   * refuse further document writes so a stale service instance cannot overwrite
   * the next instance's runtime.json. Synchronous and idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelSaveRetry();
    this.jobs.shutdown("plugin unloaded");
  }

  /**
   * Normalize a parsed document the same way for load, disk merge and save.
   * Persisted `envKeyOverrides` that now equal the built-in default are
   * leftovers from an earlier default suggestion (for example an override to
   * `NODE_HOME` from v0.9.64–v0.9.79); dropping them prevents a stale
   * "variable overridden" badge after the R27 default rename.
   */
  private normalizeDoc(parsed: RuntimeDoc): RuntimeDoc {
    const doc: RuntimeDoc = { ...parsed, locks: parsed.locks ?? {} };
    const overrides = doc.envKeyOverrides;
    if (overrides) {
      const kept = Object.entries(overrides).filter(
        ([id, key]) => this.specs.find((spec) => spec.id === id)?.envKey !== key,
      );
      if (kept.length === 0) delete doc.envKeyOverrides;
      else doc.envKeyOverrides = Object.fromEntries(kept);
    }
    return doc;
  }

  private async loadDoc(): Promise<void> {
    try {
      const text = await readFile(this.docPath, "utf8");
      const parsed = JSON.parse(text) as RuntimeDoc;
      if (parsed && parsed.version === 1 && parsed.sources) {
        this.doc = this.normalizeDoc(parsed);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const stored = this.doc.jobs ?? [];
    this.configBaseline = configOf(this.doc);
    this.jobs.restore(stored);
    if (stored.some((job) => job.status === "running")) {
      // No process owns a running job after a restart; persist the correction
      // so a second restart does not report the same job again.
      this.doc.jobs = this.jobs.list();
      void this.saveDoc().catch(() => undefined);
    }
  }

  private async saveDoc(): Promise<void> {
    if (this.disposed) {
      throw new EnvError(ErrorCode.aborted, "runtime service disposed");
    }
    // A manual or retry-triggered save supersedes any pending timer; attempts
    // keep accumulating until one save succeeds.
    if (this.saveRetryTimer) {
      clearTimeout(this.saveRetryTimer);
      this.saveRetryTimer = undefined;
    }
    const retryEpoch = this.saveRetryEpoch;
    // Serialize renames so an older snapshot cannot overwrite a newer one, and
    // take a cross-process lock so two hosts sharing `dataDir` cannot interleave
    // a read-modify-write of the same runtime.json.
    return this.lock("doc-save", async () => {
      let fileLock: Awaited<ReturnType<typeof acquireFileLock>> | undefined;
      let configDirty = false;
      try {
        // Attribute a failure correctly even when mkdir itself fails before the
        // lock and merge steps run.
        configDirty =
          this.configBaseline === undefined ||
          configFingerprint(this.doc) !== canonicalJson(this.configBaseline);
        await mkdir(dirname(this.docPath), { recursive: true });
        fileLock = await acquireFileLock(`${this.docPath}.lock`, {
          timeoutMs: this.config.lockTimeoutMs,
          staleMs: this.config.lockStaleMs,
          retryMs: this.config.lockRetryMs,
        });
        // Job history merges by id. Configuration merges three ways from the
        // load/save baseline: non-overlapping edits survive, overlapping edits
        // are refused instead of silently overwriting another window.
        const disk = await this.readDiskDoc();
        let nextConfig = configOf(this.doc);
        if (disk) {
          const base = this.configBaseline;
          if (base) {
            const merged = mergeConfig(base, configOf(this.doc), configOf(disk));
            if (merged.conflicts.length > 0) {
              throw new EnvError(
                ErrorCode.stateInconsistent,
                `runtime.json configuration changed by another DSH window in overlapping fields (${merged.conflicts
                  .map((field) => field.path)
                  .join(", ")}); reopen the panel before saving`,
                { details: { conflicts: merged.conflicts } satisfies ConfigConflictDetails },
              );
            }
            nextConfig = merged.value;
          } else {
            nextConfig = configOf(disk);
          }
        }
        await this.persistRuntimeConfig(nextConfig);
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        const conflict =
          error instanceof EnvError &&
          error.code === ErrorCode.stateInconsistent &&
          message.includes("configuration changed");
        const subject = configDirty ? "runtime configuration and job history" : "job history";
        this.persistenceFailure = `${subject} not saved${
          this.saveRetryAttempts > 0 ? ` after ${this.saveRetryAttempts} retries` : ""
        }: ${message}`;
        // A configuration conflict needs a user decision; retrying the same
        // document would fail forever. Transient I/O failures use the backoff,
        // unless an explicit conflict action cancelled this retry chain.
        if (!conflict && this.saveRetryEpoch === retryEpoch) this.scheduleSaveRetry(retryEpoch);
        throw error;
      } finally {
        await fileLock?.release();
      }
    });
  }

  /**
   * Persist one already-merged configuration plus the freshest job projection.
   * The caller holds both the in-process `doc-save` lock and the file lock.
   */
  private async persistRuntimeConfig(value: RuntimeConfig): Promise<void> {
    this.doc = { ...value, jobs: this.doc.jobs } as RuntimeDoc;
    this.doc.jobs = await this.mergeJobsWithDisk(this.doc.jobs ?? []);
    const tmp = `${this.docPath}.tmp-${randomUUID().slice(0, 8)}`;
    try {
      await writeFile(tmp, JSON.stringify(this.doc, null, 2), { mode: 0o600 });
      await rename(tmp, this.docPath);
    } catch (error) {
      // A failed write/rename must not leave a temporary document behind.
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
    this.configBaseline = configOf(this.doc);
    this.persistenceFailure = undefined;
    this.saveRetryAttempts = 0;
  }

  /**
   * Resolve a concurrent `runtime.json` edit field by field. The in-memory
   * document still holds the rejected write, so choosing `mine` keeps it while
   * `disk` adopts the other window's value. Missing choices are reported again
   * instead of silently choosing one side.
   */
  async resolveConfigConflict(choices: ConfigConflictChoices): Promise<{ resolved: string[] }> {
    await this.loaded;
    this.cancelSaveRetry();
    return this.lock("doc-save", async () => {
      let fileLock: Awaited<ReturnType<typeof acquireFileLock>> | undefined;
      try {
        await mkdir(dirname(this.docPath), { recursive: true });
        fileLock = await acquireFileLock(`${this.docPath}.lock`, {
          timeoutMs: this.config.lockTimeoutMs,
          staleMs: this.config.lockStaleMs,
          retryMs: this.config.lockRetryMs,
        });
        const disk = await this.readDiskDoc();
        const base = this.configBaseline;
        if (!disk || !base) {
          throw new EnvError(
            ErrorCode.stateInconsistent,
            "runtime.json is unavailable; reload the panel before resolving conflicts",
          );
        }
        const merged = mergeConfig(base, configOf(this.doc), configOf(disk), choices);
        if (merged.conflicts.length > 0) {
          throw new EnvError(
            ErrorCode.stateInconsistent,
            `runtime.json still has overlapping fields (${merged.conflicts
              .map((field) => field.path)
              .join(", ")}); choose mine or disk for every field`,
            { details: { conflicts: merged.conflicts } satisfies ConfigConflictDetails },
          );
        }
        await this.persistRuntimeConfig(merged.value);
        return { resolved: Object.keys(choices) };
      } finally {
        await fileLock?.release();
      }
    });
  }

  /**
   * Drop the rejected in-memory configuration and adopt the disk document.
   * Used by the panel's "reload configuration" action; job history stays live.
   */
  async discardConfigChanges(): Promise<void> {
    await this.loaded;
    this.cancelSaveRetry();
    await this.lock("doc-save", async () => {
      const disk = await this.readDiskDoc();
      if (!disk) {
        throw new EnvError(
          ErrorCode.stateInconsistent,
          "runtime.json is unavailable; there is nothing to reload",
        );
      }
      this.doc = { ...disk, jobs: this.doc.jobs };
      this.configBaseline = configOf(this.doc);
      this.persistenceFailure = undefined;
      this.saveRetryAttempts = 0;
    });
  }

  /** Last persistence failure, surfaced through `runtime_job list`. */
  persistenceWarning(): string | undefined {
    return this.persistenceFailure;
  }

  /** Values-free runtime health snapshot consumed by the panel `/health` route. */
  healthSnapshot(): {
    status: "ok" | "degraded";
    persistenceFailure?: string;
    jobs: { total: number; running: number; failed: number; interrupted: number };
  } {
    const jobs = this.jobs.list();
    const failure = this.persistenceFailure
      ? sanitizeDiagnosticText(this.persistenceFailure, 240)
      : undefined;
    return {
      status: failure ? "degraded" : "ok",
      ...(failure ? { persistenceFailure: failure } : {}),
      jobs: {
        total: jobs.length,
        running: jobs.filter((job) => job.status === "running").length,
        failed: jobs.filter((job) => job.status === "failed").length,
        interrupted: jobs.filter((job) => job.status === "interrupted").length,
      },
    };
  }

  /** Cancel any pending or in-flight save retry chain before conflict actions. */
  private cancelSaveRetry(): void {
    this.saveRetryEpoch += 1;
    if (this.saveRetryTimer) {
      clearTimeout(this.saveRetryTimer);
      this.saveRetryTimer = undefined;
    }
  }

  /** Retry a transient save failure with bounded exponential backoff. */
  private scheduleSaveRetry(epoch: number): void {
    const index = this.saveRetryAttempts;
    if (index >= SAVE_RETRY_DELAYS.length) return;
    const delay = SAVE_RETRY_DELAYS[index]!;
    this.saveRetryAttempts += 1;
    this.saveRetryTimer = setTimeout(() => {
      this.saveRetryTimer = undefined;
      // A conflict action may have cancelled this chain while the timer fired.
      if (this.saveRetryEpoch !== epoch) return;
      // The retry itself records a new failure and schedules the next step.
      void this.saveDoc().catch(() => undefined);
    }, delay);
    // Do not keep the host process alive only for a persistence retry.
    this.saveRetryTimer.unref?.();
  }

  /** Read the on-disk document under the save lock; malformed files are absent. */
  private async readDiskDoc(): Promise<RuntimeDoc | undefined> {
    try {
      const parsed = JSON.parse(await readFile(this.docPath, "utf8")) as RuntimeDoc;
      if (!parsed || parsed.version !== 1 || !parsed.sources) return undefined;
      // Normalize the same way `loadDoc` does so a missing optional map (or a
      // redundant env-key override pruned at load) is not mistaken for a
      // concurrent edit.
      return this.normalizeDoc(parsed);
    } catch {
      return undefined;
    }
  }

  /**
   * Union this process's job projection with whatever is on disk. A settled
   * record wins over a stale `running` one; otherwise the later `finishedAt`
   * wins. Configuration fields are not merged.
   */
  private async mergeJobsWithDisk(memory: readonly RuntimeJobView[]): Promise<RuntimeJobView[]> {
    let disk: RuntimeJobView[] = [];
    try {
      const parsed = JSON.parse(await readFile(this.docPath, "utf8")) as RuntimeDoc;
      disk = Array.isArray(parsed.jobs) ? parsed.jobs : [];
    } catch {
      // Missing or half-written file: the atomic rename keeps this rare.
    }
    const byId = new Map<string, RuntimeJobView>();
    for (const view of [...disk, ...memory]) {
      if (!view || typeof view.id !== "string") continue;
      const current = byId.get(view.id);
      byId.set(view.id, current ? preferredJob(current, view) : view);
    }
    return [...byId.values()].sort((left, right) => right.startedAt - left.startedAt);
  }

  private async runCommand(
    command: string,
    args: string[],
    options: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await execFileAsync(command, args, {
        windowsHide: true,
        timeout: options.timeoutMs,
        signal: options.signal,
        maxBuffer: 10 * 1024 * 1024,
        env: sanitizeEnv(process.env),
      });
      return { stdout, stderr };
    } catch (error) {
      const failure = error as {
        name?: string;
        code?: string;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      if (failure.name === "AbortError") {
        throw new EnvError(ErrorCode.aborted, `${command} was cancelled`);
      }
      const detail =
        `${failure.stderr ?? ""} ${failure.stdout ?? ""} ${failure.message ?? ""}`.trim();
      throw new EnvError(ErrorCode.providerFailed, `${command} failed: ${detail}`);
    }
  }

  /** Candidate adapters for an `auto` runtime, in detection order. */
  private preferredAdapters(spec: RuntimeSpec): AdapterId[] {
    if (spec.id === "node") return ["nvm", "fnm", "volta"];
    if (spec.id === "java") return ["sdkman"];
    if (spec.id === "python") return ["pyenv", "pyenv-win"];
    if (spec.id === "go") return ["gvm"];
    if (spec.id === "rust") return ["rustup"];
    return ["native"];
  }

  /** Concrete adapter for one runtime, resolving `auto` by probing the host. */
  async adapter(spec: RuntimeSpec): Promise<AdapterId> {
    const configured = spec.adapter ?? "auto";
    if (configured !== "auto") return configured;
    const cached = this.adapterCache.get(spec.id);
    if (cached) return cached;
    const resolved = (async (): Promise<AdapterId> => {
      for (const preferred of this.preferredAdapters(spec)) {
        if (preferred === "native") return "native";
        if (await adapterAvailable(preferred, this.runCommand)) return preferred;
      }
      return "native";
    })();
    this.adapterCache.set(spec.id, resolved);
    return resolved;
  }

  /** Root that holds installed versions for the resolved adapter. */
  async root(spec: RuntimeSpec): Promise<string> {
    const kind = await this.adapter(spec);
    if (kind === "native") return spec.root;
    const cached = this.rootCache.get(kind);
    if (cached) return cached;
    const resolved = adapterRoot(kind, this.runCommand);
    this.rootCache.set(kind, resolved);
    return resolved;
  }

  /** Configured runtime families. */
  async list(): Promise<RuntimeView[]> {
    await this.loaded;
    const rows: RuntimeView[] = [];
    const [sysValues, userValues] = await Promise.all([
      this.readOsScopeValues("sys"),
      this.readOsScopeValues("user"),
    ]);
    const osValues = { sys: sysValues, user: userValues };
    for (const base of this.allSpecs()) {
      const spec = this.spec(base.id);
      const installed = await this.installedVersions(spec);
      const adapter = await this.adapter(spec);
      const root = await this.root(spec);
      const nativeRoot = resolvePath(spec.root);
      const nativeInstalled = [...(await this.nativeLocations(spec)).keys()].sort((a, b) =>
        compareVersions(b, a),
      );
      const builtin = this.specs.find((item) => item.id === base.id);
      rows.push({
        ...spec,
        adapter,
        adapterSetting: spec.adapter ?? "auto",
        defaultAdapter: builtin?.adapter,
        adapterOverride: this.doc.adapterOverrides?.[spec.id],
        root,
        nativeRoot,
        ...(adapter === "native" ? {} : { adapterRoot: resolvePath(root) }),
        nativeInstalled,
        defaultRoot: builtin?.root,
        rootOverride: this.doc.rootOverrides?.[spec.id],
        defaultEnvKey: builtin?.envKey,
        envKeyOverride: this.doc.envKeyOverrides?.[spec.id],
        extraRoots: this.doc.extraRoots?.[spec.id] ?? [],
        installed,
        active: await this.active(spec, osValues),
        locked: this.doc.locks?.[spec.id],
        selected: this.isSelected(spec.id),
        custom: (this.doc.custom ?? []).some((item) => item.id === spec.id),
        sources: this.sourceViews(spec),
      });
    }
    return rows;
  }

  private allSpecs(): RuntimeSpec[] {
    return [...this.specs, ...(this.doc.custom ?? [])];
  }

  private isSelected(id: string): boolean {
    return this.doc.selected === undefined || this.doc.selected.includes(id);
  }

  /** Runtime ids currently chosen by the user; undefined selection means all. */
  async chosen(): Promise<string[]> {
    await this.loaded;
    return this.doc.selected === undefined
      ? this.allSpecs().map((item) => item.id)
      : [...this.doc.selected];
  }

  /**
   * Replace the user-selected runtime set. Selection only changes what the panel
   * treats as managed; it never installs a missing version.
   */
  async select(ids: string[]): Promise<RuntimeView[]> {
    await this.loaded;
    const known = new Set(this.allSpecs().map((item) => item.id));
    const next = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    for (const id of next) {
      if (!known.has(id)) throw new EnvError(ErrorCode.versionNotFound, `unknown runtime: ${id}`);
    }
    this.doc.selected = next;
    await this.saveDoc();
    return this.list();
  }

  /** Resolve one runtime spec. */
  spec(id: string): RuntimeSpec {
    const found = this.allSpecs().find((item) => item.id === id);
    if (!found) throw new EnvError(ErrorCode.versionNotFound, `unknown runtime: ${id}`);
    const builtin = this.specs.some((item) => item.id === id);
    const override = builtin ? this.doc.rootOverrides?.[id] : undefined;
    const envKeyOverride = builtin ? this.doc.envKeyOverrides?.[id] : undefined;
    const adapterOverride = builtin ? this.doc.adapterOverrides?.[id] : undefined;
    const extra = builtin ? (this.doc.extraRoots?.[id] ?? []) : [];
    let merged: RuntimeSpec = {
      ...found,
      installRoots: [...new Set([...(found.installRoots ?? []), ...extra])],
    };
    if (override) merged = { ...merged, root: override };
    if (envKeyOverride) merged = { ...merged, envKey: envKeyOverride };
    if (adapterOverride) merged = { ...merged, adapter: adapterOverride };
    return merged;
  }

  /**
   * Persist configuration patches for a built-in family: install root,
   * additional scan roots, home environment variable and adapter mode.
   * Validation happens before the document is touched, so a rejected patch
   * never leaves a half-written runtime.json.
   */
  async configureRuntime(id: string, patch: RuntimeConfigurePatch): Promise<RuntimeView> {
    await this.loaded;
    const base = this.specs.find((item) => item.id === id);
    if (!base) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `${id} is a custom runtime; edit its fields with runtime_add`,
      );
    }
    const current = this.spec(id);
    let nextAdapterSetting: AdapterKind = current.adapter ?? "auto";
    if ("adapter" in patch) {
      const raw = patch.adapter?.trim() || "";
      if (!raw) {
        nextAdapterSetting = base.adapter ?? "auto";
      } else if (!(ADAPTER_KINDS as readonly string[]).includes(raw)) {
        throw new EnvError(ErrorCode.valueInvalid, `invalid adapter: ${raw}`);
      } else {
        nextAdapterSetting = raw as AdapterKind;
      }
    }
    let nextEnvKey = current.envKey;
    if ("envKey" in patch) {
      const raw = patch.envKey?.trim() || "";
      if (!raw) {
        nextEnvKey = base.envKey;
      } else {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(raw) || raw.toUpperCase() === "PATH") {
          throw new EnvError(ErrorCode.valueInvalid, `invalid envKey: ${raw}`);
        }
        const normalized = WINDOWS ? raw.toLowerCase() : raw;
        const conflict = this.allSpecs().some((other) => {
          if (other.id === id) return false;
          const otherSpec = this.spec(other.id);
          const keys = [otherSpec.envKey, ...(otherSpec.env ?? []).map((item) => item.key)];
          return keys.some((key) => (WINDOWS ? key.toLowerCase() : key) === normalized);
        });
        if (conflict) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `envKey conflicts with another runtime variable: ${raw}`,
          );
        }
        nextEnvKey = raw;
      }
    }
    let nextRootOverride = this.doc.rootOverrides?.[id];
    if ("root" in patch) {
      const raw = patch.root?.trim() || "";
      if (!raw) {
        nextRootOverride = undefined;
      } else {
        nextRootOverride = resolvePath(raw);
      }
    }
    const candidate: RuntimeSpec = {
      ...current,
      root: nextRootOverride ?? base.root,
      envKey: nextEnvKey,
      adapter: nextAdapterSetting,
    };
    this.adapterCache.delete(id);
    const resolved = await this.adapter(candidate);
    // The probe result is only for validating this patch; cached lookup must
    // follow the persisted document once the patch succeeds or fails.
    this.adapterCache.delete(id);
    if (resolved !== "native") {
      if ("root" in patch && patch.root?.trim()) {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `${id} is managed by ${resolved}; its install root belongs to that version manager`,
        );
      }
      // A root override only has meaning for the native adapter; keep the
      // persisted state consistent when a family is switched to a manager.
      nextRootOverride = undefined;
    }
    if ("root" in patch || resolved !== "native") {
      if (!nextRootOverride || resolvePath(nextRootOverride) === resolvePath(base.root)) {
        if (this.doc.rootOverrides) delete this.doc.rootOverrides[id];
      } else {
        this.doc.rootOverrides = { ...this.doc.rootOverrides, [id]: nextRootOverride };
      }
    }
    if (nextEnvKey === base.envKey) {
      if (this.doc.envKeyOverrides) delete this.doc.envKeyOverrides[id];
    } else {
      this.doc.envKeyOverrides = { ...this.doc.envKeyOverrides, [id]: nextEnvKey };
    }
    if (nextAdapterSetting === (base.adapter ?? "auto")) {
      if (this.doc.adapterOverrides) delete this.doc.adapterOverrides[id];
    } else {
      this.doc.adapterOverrides = { ...this.doc.adapterOverrides, [id]: nextAdapterSetting };
    }
    for (const key of ["rootOverrides", "envKeyOverrides", "adapterOverrides"] as const) {
      const map = this.doc[key];
      if (map && Object.keys(map).length === 0) delete this.doc[key];
    }
    await this.saveDoc();
    this.invalidateRuntime(id);
    return (await this.list()).find((row) => row.id === id)!;
  }

  /** Persist an install-root override for a built-in family. */
  async setInstallRoot(id: string, root: string | null): Promise<RuntimeView> {
    return this.configureRuntime(id, { root });
  }

  /**
   * Add a read-only scan root to one built-in family. This works regardless of
   * the active adapter: versions in the extra root remain visible beside nvm,
   * rustup or other manager-owned installations.
   */
  async addInstallRoot(id: string, root: string): Promise<RuntimeView> {
    await this.loaded;
    const base = this.specs.find((item) => item.id === id);
    if (!base) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `${id} is a custom runtime; edit its install roots with runtime_add`,
      );
    }
    const spec = this.spec(id);
    const raw = root.trim();
    if (!raw) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
    const target = resolvePath(raw);
    const configured = [...(spec.installRoots ?? []), spec.root].map((item) => resolvePath(item));
    if (configured.some((item) => item === target)) {
      throw new EnvError(ErrorCode.valueInvalid, `${target} is already an install root`);
    }
    const current = this.doc.extraRoots?.[id] ?? [];
    if (current.length >= 8) {
      throw new EnvError(ErrorCode.valueInvalid, "at most 8 extra install roots are allowed");
    }
    this.doc.extraRoots = { ...this.doc.extraRoots, [id]: [...current, target] };
    await this.saveDoc();
    this.invalidateRuntime(id);
    return (await this.list()).find((row) => row.id === id)!;
  }

  /** Remove one user-added scan root; configured roots are never removed. */
  async removeInstallRoot(id: string, root: string): Promise<RuntimeView> {
    await this.loaded;
    const raw = root.trim();
    if (!raw) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
    const target = resolvePath(raw);
    const current = this.doc.extraRoots?.[id] ?? [];
    const next = current.filter((item) => resolvePath(item) !== target);
    if (next.length === current.length) {
      throw new EnvError(ErrorCode.valueInvalid, `${target} is not a user-added install root`);
    }
    if (next.length > 0) this.doc.extraRoots = { ...this.doc.extraRoots, [id]: next };
    else if (this.doc.extraRoots) delete this.doc.extraRoots[id];
    await this.saveDoc();
    this.invalidateRuntime(id);
    return (await this.list()).find((row) => row.id === id)!;
  }

  /** Add or replace a user-defined runtime family without editing plugin code. */
  async addRuntime(spec: RuntimeSpec): Promise<RuntimeView> {
    await this.loaded;
    if (!spec.id || !/^[a-z][a-z0-9_-]*$/u.test(spec.id)) {
      throw new EnvError(ErrorCode.valueInvalid, `invalid runtime id: ${spec.id}`);
    }
    if (this.specs.some((item) => item.id === spec.id)) {
      throw new EnvError(ErrorCode.valueInvalid, `${spec.id} is a built-in runtime`);
    }
    if (!spec.envKey || !spec.root || !spec.exe) {
      throw new EnvError(ErrorCode.valueInvalid, "envKey, root and exe are required");
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(spec.envKey) || spec.envKey.toUpperCase() === "PATH") {
      throw new EnvError(ErrorCode.valueInvalid, `invalid envKey: ${spec.envKey}`);
    }
    const seenEnv = new Set<string>();
    for (const item of spec.env ?? []) {
      const key = item.key.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) {
        throw new EnvError(ErrorCode.valueInvalid, `invalid auxiliary env key: ${item.key}`);
      }
      if (key.toUpperCase() === "PATH" || key === spec.envKey) {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `auxiliary env key conflicts with a reserved variable: ${key}`,
        );
      }
      const normalized = WINDOWS ? key.toLowerCase() : key;
      if (seenEnv.has(normalized)) {
        throw new EnvError(ErrorCode.valueInvalid, `duplicate auxiliary env key: ${key}`);
      }
      seenEnv.add(normalized);
    }
    if (!Array.isArray(spec.versionArgs) || spec.versionArgs.length === 0) {
      throw new EnvError(ErrorCode.valueInvalid, "versionArgs must not be empty");
    }
    this.doc.custom = [...(this.doc.custom ?? []).filter((item) => item.id !== spec.id), spec];
    if (this.doc.rootOverrides) delete this.doc.rootOverrides[spec.id];
    if (this.doc.envKeyOverrides) delete this.doc.envKeyOverrides[spec.id];
    if (this.doc.adapterOverrides) delete this.doc.adapterOverrides[spec.id];
    if (this.doc.extraRoots) delete this.doc.extraRoots[spec.id];
    await this.saveDoc();
    this.invalidateRuntime(spec.id);
    this.invalidateIndexes(spec.id);
    const adapter = await this.adapter(spec);
    const root = await this.root(spec);
    return {
      ...spec,
      adapter,
      adapterSetting: spec.adapter ?? "auto",
      adapterOverride: this.doc.adapterOverrides?.[spec.id],
      root,
      nativeRoot: resolvePath(spec.root),
      ...(adapter === "native" ? {} : { adapterRoot: resolvePath(root) }),
      nativeInstalled: [...(await this.nativeLocations(spec)).keys()].sort((a, b) =>
        compareVersions(b, a),
      ),
      rootOverride: this.doc.rootOverrides?.[spec.id],
      envKeyOverride: this.doc.envKeyOverrides?.[spec.id],
      extraRoots: this.doc.extraRoots?.[spec.id] ?? [],
      installed: await this.installedVersions(spec),
      active: await this.active(spec),
      locked: this.doc.locks?.[spec.id],
      selected: this.isSelected(spec.id),
      custom: true,
      sources: this.sourceViews(spec),
    };
  }

  /**
   * Forget one user-defined family. Built-ins belong to Config, and a family
   * with installed versions needs `force` so the caller acknowledges the
   * leftover directories.
   */
  async removeRuntime(
    id: string,
    options: { force?: boolean } = {},
  ): Promise<{ runtimeId: string; removed: boolean }> {
    await this.loaded;
    if (this.specs.some((item) => item.id === id)) {
      throw new EnvError(ErrorCode.valueInvalid, `${id} is a built-in runtime`);
    }
    const spec = this.spec(id);
    const installed = await this.installedVersions(spec).catch(() => [] as string[]);
    if (installed.length > 0 && options.force !== true) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `${id} still has ${installed.length} installed version(s); pass force to forget it`,
      );
    }
    this.doc.custom = (this.doc.custom ?? []).filter((item) => item.id !== id);
    if (this.doc.locks) delete this.doc.locks[id];
    if (this.doc.installs) delete this.doc.installs[id];
    if (this.doc.rootOverrides) delete this.doc.rootOverrides[id];
    if (this.doc.envKeyOverrides) delete this.doc.envKeyOverrides[id];
    if (this.doc.adapterOverrides) delete this.doc.adapterOverrides[id];
    if (this.doc.extraRoots) delete this.doc.extraRoots[id];
    delete this.doc.sources[id];
    this.forgetIndexSequences(id);
    await this.saveDoc();
    this.invalidateRuntime(id);
    this.invalidateIndexes(id);
    this.emit("runtime/removed-family", { runtimeId: id });
    return { runtimeId: id, removed: true };
  }

  private sourcesFor(spec: RuntimeSpec): SourceSpec[] {
    return [...spec.sources, ...(this.doc.sources[spec.id] ?? [])];
  }

  private sourceKey(runtimeId: string, source: SourceSpec): string {
    const spec = source.indexSignature;
    // The legacy single-key fingerprint is kept byte-for-byte so an upgrade
    // does not reset cached indexes or accepted manifest sequences. Keyring
    // entries extend the fingerprint only by key material and id; `notAfter`,
    // `revoked` and `maxValidityMs` are local trust/verification policy, not
    // part of the trust root, so the TTL cache re-verifies them without
    // resetting sequences.
    const signature = spec
      ? createHash("sha256")
          .update(
            [
              `${spec.algorithm}\0${spec.format ?? "raw"}\0${spec.url}\0${spec.publicKey ?? ""}`,
              ...(spec.publicKeys ?? []).map((key) => `${key.id ?? ""}\0${key.publicKey}`),
            ].join("\0"),
          )
          .digest("hex")
      : "unsigned";
    return `${runtimeId}|${source.id}|${source.url}|${source.format}|${signature}`;
  }

  /** Drop manifest sequence records that can no longer match any source. */
  private forgetIndexSequences(runtimeId: string, sourceId?: string): void {
    if (!this.doc.indexSequences) return;
    const prefix = `${runtimeId}|${sourceId ?? ""}`;
    for (const key of Object.keys(this.doc.indexSequences)) {
      if (key.startsWith(prefix)) delete this.doc.indexSequences[key];
    }
  }

  /** Fetch one index through the TTL cache. Errors are not cached. */
  private async indexFor(
    runtimeId: string,
    source: SourceSpec,
    signal?: AbortSignal,
    force = false,
  ): Promise<IndexEntry[]> {
    const key = this.sourceKey(runtimeId, source);
    const cached = this.indexCache.get(key);
    if (!force && cached && this.indexCacheFresh(cached)) {
      recordMetric("indexCacheHits");
      return cached.rows;
    }
    recordMetric("indexCacheMisses");
    // A forced probe and an abortable caller keep their own request. Only
    // cache-miss reads without a signal share an in-flight fetch, so one
    // caller's abort cannot cancel another caller's result.
    const pending = !force && signal === undefined ? this.indexInflight.get(key) : undefined;
    if (pending) return pending;
    const task = this.loadIndex(key, source, signal, cached);
    if (!force && signal === undefined) {
      this.indexInflight.set(key, task);
      const cleanup = (): void => {
        if (this.indexInflight.get(key) === task) this.indexInflight.delete(key);
      };
      void task.then(cleanup, cleanup);
    }
    return task;
  }

  /** A signed index cache entry is only fresh until its manifest expires. */
  private indexCacheFresh(entry: { at: number; expiresAt?: string }): boolean {
    if (Date.now() - entry.at >= this.config.indexCacheMs) return false;
    return !entry.expiresAt || Date.parse(entry.expiresAt) > Date.now();
  }

  /** Aggregate trust/index counters; never carries URLs or key material. */
  metrics(): RuntimeMetrics {
    return metricsSnapshot();
  }

  /** Canonical audit export of the counters with a generation timestamp. */
  metricsAudit(): { generatedAt: string; rows: MetricAuditRow[] } {
    return metricsAuditRows();
  }

  /** Run one index request and update the cache and source health. */
  private async loadIndex(
    key: string,
    source: SourceSpec,
    signal: AbortSignal | undefined,
    cached: { at: number; rows: IndexEntry[]; etag?: string; expiresAt?: string } | undefined,
  ): Promise<IndexEntry[]> {
    const expiredCache =
      cached?.expiresAt !== undefined && Date.parse(cached.expiresAt) <= Date.now();
    const conditional = expiredCache ? undefined : cached?.etag;
    try {
      const result = await fetchIndexMeta(source, this.config.indexTimeoutMs, signal, conditional);
      if (result.signature) await this.acceptIndexSequence(key, result.signature);
      const at = Date.now();
      if (result.notModified && cached && !expiredCache) {
        this.indexCache.set(key, {
          at,
          rows: cached.rows,
          etag: result.etag,
          ...(cached.expiresAt ? { expiresAt: cached.expiresAt } : {}),
        });
        this.sourceHealth.set(key, {
          ok: true,
          at,
          etag: result.etag,
          confidence: this.nextConfidence(key, true),
        });
        return cached.rows;
      }
      if (result.notModified) {
        throw new EnvError(
          ErrorCode.signatureInvalid,
          "signed index cache expired and the server returned 304 without a fresh manifest",
        );
      }
      this.indexCache.set(key, {
        at,
        rows: result.rows,
        etag: result.etag,
        ...(result.signature?.expiresAt ? { expiresAt: result.signature.expiresAt } : {}),
      });
      this.sourceHealth.set(key, {
        ok: true,
        at,
        etag: result.etag,
        confidence: this.nextConfidence(key, true),
      });
      return result.rows;
    } catch (error) {
      const at = Date.now();
      const hardFailure =
        error instanceof EnvError &&
        (error.code === ErrorCode.signatureInvalid || error.code === ErrorCode.stateInconsistent);
      this.sourceHealth.set(key, {
        ok: false,
        at,
        error: (error as Error).message,
        stale: cached !== undefined && !hardFailure && !expiredCache,
        confidence: this.nextConfidence(key, false),
      });
      if (cached && !hardFailure && !expiredCache) return cached.rows;
      throw error;
    }
  }

  /**
   * Accept a signed manifest only when its sequence advances, or repeats the
   * exact digest already accepted. The record is persisted before the index is
   * cached, so a restart cannot forget the last seen sequence.
   */
  private async acceptIndexSequence(key: string, meta: SourceSignatureMetadata): Promise<void> {
    // One global lock serializes sequence mutations and their saveDoc write, so
    // two sources cannot overwrite each other's just-accepted sequence.
    await this.lock("index-sequences", async () => {
      const previous = this.doc.indexSequences?.[key];
      if (previous) {
        if (meta.sequence < previous.sequence) {
          recordMetric("indexReplayRejected");
          throw new EnvError(
            ErrorCode.signatureInvalid,
            `index sequence ${meta.sequence} is older than accepted sequence ${previous.sequence}`,
          );
        }
        if (meta.sequence === previous.sequence && meta.digest !== previous.digest) {
          recordMetric("indexReplayRejected");
          throw new EnvError(
            ErrorCode.signatureInvalid,
            `index sequence ${meta.sequence} was already used by another digest`,
          );
        }
        if (meta.sequence === previous.sequence && meta.digest === previous.digest) return;
      }
      this.doc.indexSequences ??= {};
      this.doc.indexSequences[key] = { ...meta };
      try {
        await this.saveDoc();
      } catch (error) {
        if (previous) this.doc.indexSequences[key] = previous;
        else delete this.doc.indexSequences[key];
        throw new EnvError(
          ErrorCode.stateInconsistent,
          `cannot persist index sequence state: ${(error as Error).message}`,
        );
      }
    });
  }

  /** Drop cached indexes of one family. */
  private invalidateIndexes(runtimeId: string): void {
    for (const key of this.indexCache.keys()) {
      if (key.startsWith(`${runtimeId}|`)) this.indexCache.delete(key);
    }
    for (const key of this.sourceHealth.keys()) {
      if (key.startsWith(`${runtimeId}|`)) this.sourceHealth.delete(key);
    }
  }

  private sourceViews(spec: RuntimeSpec): SourceView[] {
    return [
      ...spec.sources.map((source) => {
        const health = this.sourceHealth.get(this.sourceKey(spec.id, source));
        return {
          ...source,
          builtin: true,
          health,
          score: this.sourceScore(source, health),
        };
      }),
      ...(this.doc.sources[spec.id] ?? []).map((source) => {
        const health = this.sourceHealth.get(this.sourceKey(spec.id, source));
        return {
          ...source,
          builtin: false,
          health,
          score: this.sourceScore(source, health),
        };
      }),
    ];
  }

  /** Exponential moving average of successful index fetches. */
  private nextConfidence(key: string, ok: boolean): number {
    const previous = this.sourceHealth.get(key)?.confidence ?? 0.5;
    const next = previous * 0.7 + (ok ? 0.3 : 0);
    return Math.round(next * 1000) / 1000;
  }

  /**
   * Health-aware source ordering. A failed index drops below an untested one,
   * a stale cache sits between them, and `defaultMirror` breaks ties between
   * official and custom sources. Priority remains an explicit multiplier so
   * operators can still force a preference. A latency probe adds a bounded
   * bonus (full 5 points at or below 100 ms, fading linearly to 0 at 2 s) only
   * after `source_test` measured it, so unprobed ordering is unchanged and
   * priority (10 points per level) still dominates.
   */
  private sourceScore(source: SourceSpec, health?: SourceHealth): number {
    const confidence = health?.confidence;
    const availability = health
      ? health.stale
        ? 55
        : health.ok
          ? confidence === undefined
            ? 100
            : 20 + 80 * confidence
          : 20
      : 70;
    const priority = Math.max(0, Math.min(100, source.priority ?? 0)) * 10;
    const preferred =
      (source.kind === "official" && this.config.defaultMirror === "official") ||
      (source.kind === "custom" && this.config.defaultMirror === "custom")
        ? 10
        : 0;
    const latency = health?.ok && !health.stale ? health.latencyMs : undefined;
    const speed =
      latency === undefined
        ? 0
        : Math.round(Math.max(0, Math.min(1, (2000 - latency) / 1900)) * 50) / 10;
    return availability + priority + preferred + speed;
  }

  /** Exponential moving average of probe latencies, rounded to whole ms. */
  private nextLatency(key: string, sampleMs: number): number {
    const previous = this.sourceHealth.get(key)?.latencyMs;
    if (previous === undefined) return sampleMs;
    return Math.round(previous * 0.7 + sampleMs * 0.3);
  }

  /** Configured plus user-added sources of one runtime. */
  /** Effective sources, with built-in rows marked read-only for callers. */
  async sources(runtimeId: string): Promise<SourceView[]> {
    await this.loaded;
    return this.sourceViews(this.spec(runtimeId));
  }

  /**
   * Read-only locations of native versions in the primary root and configured
   * extra install roots. A directory only counts when its executable exists, so
   * an empty or partial download never shows up as installed.
   */
  private async nativeLocations(spec: RuntimeSpec, force = false): Promise<Map<string, string>> {
    const cached = this.locationCache.get(spec.id);
    if (!force && cached && Date.now() - cached.at < this.config.runtimeCacheMs) {
      return cached.locations;
    }
    const found = new Map<string, { dir: string; rank: number }>();
    const roots = [
      ...new Set([spec.root, ...(spec.installRoots ?? [])].map((item) => resolvePath(item))),
    ];
    for (const root of roots) {
      let entries;
      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = join(root, entry.name);
        const binary = join(dir, spec.binSubdir, spec.exe);
        if (!(await this.exists(binary))) continue;
        const named = parseVersion(entry.name);
        let version = named;
        // Prefer the binary's exact patch only when the directory name cannot
        // provide a full semver. Full-name versions remain authoritative.
        let rank = named ? 0 : 3;
        if (!version && spec.probeUnknown === true) {
          const raw = await this.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
          const probed = raw ? parseVersion(raw) : undefined;
          if (probed) {
            version = probed;
            rank = 1;
          }
        }
        if (!version) {
          const fromName = parseVersionName(entry.name, spec.id);
          if (!fromName) continue;
          version = fromName;
          rank = 2;
        }
        const existing = found.get(version);
        if (!existing || rank < existing.rank) found.set(version, { dir, rank });
      }
    }
    const locations = new Map([...found].map(([version, entry]) => [version, entry.dir] as const));
    this.locationCache.set(spec.id, { at: Date.now(), locations });
    return locations;
  }

  /** Installed versions found through the resolved adapter. */
  async installedVersions(spec: RuntimeSpec, force = false): Promise<string[]> {
    const cached = this.installedCache.get(spec.id);
    if (!force && cached && Date.now() - cached.at < this.config.runtimeCacheMs) {
      return [...cached.versions];
    }
    const kind = await this.adapter(spec);
    // Native copies may exist beside an external manager because install falls
    // back to the built-in downloader when the manager cannot fetch a version.
    const native = [...(await this.nativeLocations(spec, force)).keys()];
    let versions: string[] = native;
    if (kind !== "native") {
      try {
        versions = [...new Set([...(await adapterInstalled(kind, this.runCommand)), ...native])];
      } catch {
        versions = native;
      }
    }
    versions = [...versions].sort((a, b) => compareVersions(b, a));
    this.installedCache.set(spec.id, { at: Date.now(), versions });
    return [...versions];
  }

  /** Drop cached installed versions and paths for one family. */
  private invalidateRuntime(id: string): void {
    this.installedCache.delete(id);
    this.locationCache.delete(id);
    this.adapterCache.delete(id);
    this.rootCache.delete(id);
    for (const key of this.versionPathCache.keys()) {
      if (key.startsWith(`${id}@`)) this.versionPathCache.delete(key);
    }
  }

  /** Canonical installed id for a requested version. */
  private async canonicalVersion(spec: RuntimeSpec, version: string): Promise<string> {
    const installed = await this.installedVersions(spec);
    return (
      installed.find((item) => item === version) ??
      installed.find((item) => item.startsWith(`${version}.`)) ??
      installed.find((item) => item.startsWith(`${version}-`)) ??
      version
    );
  }

  /** Version directory of one installed runtime. */
  async versionPath(spec: RuntimeSpec, version: string): Promise<string> {
    const cacheKey = `${spec.id}@${version}`;
    const cached = this.versionPathCache.get(cacheKey);
    if (cached) return cached;
    const kind = await this.adapter(spec);
    // Prefer a plugin-managed native copy when both layouts exist for the same
    // version, so a manager fallback and explicit selection stay deterministic.
    const native = (await this.nativeLocations(spec)).get(version);
    const path =
      native ??
      (kind === "native"
        ? join(spec.root, version)
        : await adapterVersionPath(kind, version, this.runCommand));
    this.versionPathCache.set(cacheKey, path);
    return path;
  }

  /** Executable path of one installed version. */
  async binaryPath(spec: RuntimeSpec, version: string): Promise<string> {
    const kind = await this.adapter(spec);
    const dir = await this.versionPath(spec, version);
    // A fallback native install lives under the plugin root and follows the
    // family's own layout, even when the family normally delegates to a manager
    // with a different bin directory convention.
    const native = (await this.nativeLocations(spec)).get(version);
    const usesNativeLayout =
      kind === "native" || (native !== undefined && resolvePath(native) === resolvePath(dir));
    const binSubdir = usesNativeLayout ? spec.binSubdir : adapterBinSubdir(kind);
    return join(dir, binSubdir, spec.exe);
  }

  /** Version encoded in a managed segment, or its parent for `bin` folders. */
  private versionOfSegment(segment: string): string {
    const parts = segment.split(/[\\/]/).filter(Boolean);
    const base = parts.pop() ?? segment;
    const parent = parts.pop();
    return parseVersion(base) ?? (parent ? parseVersion(parent) : undefined) ?? base;
  }

  /** Active version: live OS environment first, then recorded scope ledgers. */
  async active(
    spec: RuntimeSpec,
    preloaded?: { sys?: Record<string, string>; user?: Record<string, string> },
  ): Promise<string | undefined> {
    if (preloaded) {
      for (const osScope of ["sys", "user"] as const) {
        const values = preloaded[osScope];
        if (values) {
          const fromOs = await this.versionFromEnvValues(spec, values);
          if (fromOs) return fromOs;
        }
      }
    } else {
      for (const osScope of ["sys", "user"] as const) {
        const fromOs = await this.readOsVersion(spec, osScope);
        if (fromOs) return fromOs;
      }
    }
    const core = this.core();
    for (const scope of ["project", "session", "profile", "dshGlobal", "sys", "user"]) {
      try {
        const ledger = await core.ledger(scope);
        const managed = ledger.managed[spec.id];
        if (managed) return this.versionOfSegment(managed);
      } catch {
        // Unknown scopes are normal in a fresh project.
      }
    }
    return undefined;
  }

  /** Merge installed versions with remote index rows. */
  async versions(
    id: string,
    options: { prerelease?: boolean; force?: boolean } = {},
  ): Promise<RuntimeVersionsResult> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const installed = new Set(await this.installedVersions(spec));
    const active = await this.active(spec);
    const root = resolvePath(spec.root);
    const adapterRoot = kind === "native" ? root : resolvePath(await this.root(spec));
    const internalPath = (target: string): boolean => {
      const normalized = resolvePath(target);
      return [root, adapterRoot].some(
        (base) => normalized === base || normalized.startsWith(`${base}${sep}`),
      );
    };
    const rows = new Map<string, VersionInfo>();
    for (const version of installed) {
      const path = await this.versionPath(spec, version);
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
    if (!this.config.offline) {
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
            this.runCommand,
            this.config.indexTimeoutMs,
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
        const sources = this.sourcesFor(spec);
        if (sources.length === 0) {
          warning = `no source configured for ${id}; showing installed versions only`;
        } else {
          // Try the highest-scored source first: its download URL and checksum
          // describe the artifact `install` will actually pick. A lower-ranked
          // mirror only fills rows the preferred source does not carry.
          const ranked = sources
            .map((source) => ({
              source,
              score: this.sourceScore(source, this.sourceHealth.get(this.sourceKey(id, source))),
            }))
            .sort((left, right) => right.score - left.score);
          const results = await Promise.allSettled(
            ranked.map(({ source }) =>
              this.indexFor(id, source, undefined, options.force === true),
            ),
          );
          for (const [index, result] of results.entries()) {
            const source = ranked[index]!.source;
            if (result.status === "rejected") {
              warning ??= (result.reason as Error).message;
              continue;
            }
            const health = this.sourceHealth.get(this.sourceKey(id, source));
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
    const nativeInstalled = [...(await this.nativeLocations(spec)).keys()].sort((a, b) =>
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

  /**
   * Scan a project's ecosystem version files and resolve each pin against the
   * versions already installed for this plugin. This is read-only: it does not
   * install, activate or edit the source files.
   */
  async previewVersionFiles(cwd: string, scope = "project"): Promise<VersionFilePreview> {
    await this.loaded;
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
    const known = new Set(this.allSpecs().map((item) => item.id));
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
      const spec = this.spec(pin.runtimeId);
      const installed = await this.installedVersions(spec);
      const resolved =
        installed.find((version) => version === pin.requested) ??
        selectVersion(
          installed.map((version) => ({ version })),
          pin.requested,
        )?.row.version;
      const current = await this.current(pin.runtimeId, scope).catch(() => undefined);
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

  /**
   * Apply the installed pins from {@link previewVersionFiles}. `apply:false`
   * returns the preview unchanged. Missing versions are reported, never
   * installed implicitly; source files are never edited.
   */
  async applyVersionFiles(
    cwd: string,
    scope: string,
    options: { apply?: boolean; runtimes?: string[]; force?: boolean } = {},
  ): Promise<VersionFileApplyResult> {
    const preview = await this.previewVersionFiles(cwd, scope);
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
        await this.use(row.runtimeId, row.resolved, scope, {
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

  /**
   * Check several runtime families for newer remote versions. Checks run with a
   * small concurrency limit so a panel action does not fan out every index at
   * once, and one failing family never hides the other results.
   */
  async checkUpdates(
    options: { runtimeIds?: string[]; prerelease?: boolean; concurrency?: number } = {},
  ): Promise<UpdateReport> {
    await this.loaded;
    const requested = [
      ...new Set((options.runtimeIds ?? []).map((id) => id.trim()).filter(Boolean)),
    ];
    const ids = requested.length ? requested : this.allSpecs().map((spec) => spec.id);
    const collected: Array<{ index: number; row: UpdateCheck }> = [];
    const warnings: string[] = [];
    let cursor = 0;
    const limit = Math.max(1, Math.min(options.concurrency ?? 4, ids.length));
    const worker = async (): Promise<void> => {
      while (cursor < ids.length) {
        const index = cursor;
        cursor += 1;
        const id = ids[index]!;
        try {
          collected.push({ index, row: await this.updateOf(id, options.prerelease === true) });
        } catch (error) {
          const message = (error as Error).message;
          warnings.push(`${id}: ${message}`);
          collected.push({
            index,
            row: {
              runtimeId: id,
              displayName: id,
              status: "unavailable",
              currentSource: "none",
              warning: message,
            },
          });
        }
      }
    };
    await Promise.all(Array.from({ length: limit }, () => worker()));
    const runtimes = collected
      .sort((left, right) => left.index - right.index)
      .map((row) => row.row);
    return { checkedAt: new Date().toISOString(), runtimes, warnings };
  }

  /**
   * Preview or apply a same-major update. `apply` installs the target when
   * needed, then switches the requested scope; the current version stays
   * installed so the user can switch back at any time. A newer major is
   * reported as `major-available` unless `allowMajor` is set.
   */
  async update(
    id: string,
    options: {
      scope: string;
      apply?: boolean;
      allowMajor?: boolean;
      force?: boolean;
      prerelease?: boolean;
      sourceId?: string;
      signal?: AbortSignal;
      onProgress?: (line: string) => void;
    },
  ): Promise<UpdateResult> {
    await this.loaded;
    const { versions, warning } = await this.versions(id, {
      prerelease: options.prerelease === true,
    });
    const installed = versions
      .filter((row) => row.installed)
      .map((row) => row.version)
      .sort((a, b) => compareVersions(b, a));
    const scoped = await this.current(id, options.scope);
    const current = scoped ?? versions.find((row) => row.active)?.version ?? installed[0];
    if (!current) {
      throw new EnvError(
        ErrorCode.versionNotFound,
        `${id} has no current version; install and select a version before updating`,
      );
    }
    const currentMajor = majorOf(current);
    const sameMajorRow = versions.find((row) => majorOf(row.version) === currentMajor);
    const latestSameMajor =
      sameMajorRow && compareVersions(sameMajorRow.version, current) > 0
        ? sameMajorRow.version
        : current;
    const latestRow = versions[0];
    const nextMajor =
      latestRow && majorOf(latestRow.version) !== currentMajor ? latestRow.version : undefined;
    const base = { runtimeId: id, scope: options.scope, current, latest: latestSameMajor };

    if (this.config.offline) {
      return { ...base, status: "unavailable", warning: "offline mode skips remote indexes" };
    }
    if (!latestRow || (warning && !versions.some((row) => !row.installed))) {
      return {
        ...base,
        status: "unavailable",
        warning: warning ?? "no version rows",
      };
    }
    if (currentMajor === undefined) {
      return {
        ...base,
        status: "unavailable",
        warning: `cannot parse a major version from ${current}`,
      };
    }

    const targetRow = options.allowMajor
      ? latestRow && compareVersions(latestRow.version, current) > 0
        ? latestRow
        : undefined
      : versions.find(
          (row) =>
            majorOf(row.version) === currentMajor && compareVersions(row.version, current) > 0,
        );
    if (!targetRow) {
      return nextMajor
        ? { ...base, status: "major-available", nextMajor, warning }
        : { ...base, status: "current", warning };
    }
    const target = targetRow.version;
    const installedBefore = targetRow.installed === true;
    const resultBase: UpdateResult = {
      ...base,
      status: options.apply === true ? "updated" : "preview",
      target,
      installed: installedBefore,
      nextMajor,
      warning,
    };
    if (options.apply !== true) return resultBase;

    const locked = this.doc.locks?.[id];
    if (locked && locked !== target && options.force !== true) {
      throw new EnvError(
        ErrorCode.versionLocked,
        `${id} is locked to ${locked}; update with force or unlock it first`,
      );
    }
    if (!installedBefore) {
      await this.install(id, target, options.sourceId, options.signal, options.onProgress);
    }
    const activation = await this.use(id, target, options.scope, {
      force: options.force,
      actor: "tool:runtime_update",
    });
    return { ...resultBase, installed: true, activation };
  }

  private async updateOf(id: string, prerelease: boolean): Promise<UpdateCheck> {
    const spec = this.spec(id);
    const { versions, warning } = await this.versions(id, { prerelease });

    const active = versions.find((row) => row.active)?.version;
    const installed = versions
      .filter((row) => row.installed)
      .map((row) => row.version)
      .sort((a, b) => compareVersions(b, a));
    const current = active ?? installed[0];
    const currentSource: UpdateCheck["currentSource"] = active
      ? "active"
      : current
        ? "installed"
        : "none";
    const latestRow = versions[0];
    const latest = latestRow?.version;
    const currentMajor = majorOf(current);
    const sameMajorRow = versions.find((row) => majorOf(row.version) === currentMajor);
    const latestSameMajor =
      sameMajorRow && current && compareVersions(sameMajorRow.version, current) > 0
        ? sameMajorRow.version
        : current;
    const nextMajor = latest && majorOf(latest) !== currentMajor ? latest : undefined;
    const base = { runtimeId: id, displayName: spec.displayName, currentSource };

    if (this.config.offline) {
      return {
        ...base,
        current,
        latest,
        latestSameMajor,
        nextMajor,
        status: "unavailable",
        warning: "offline mode skips remote indexes",
      };
    }
    if (warning && !versions.some((row) => !row.installed)) {
      return {
        ...base,
        current,
        latest,
        latestSameMajor,
        nextMajor,
        status: "unavailable",
        warning,
      };
    }
    if (!latest) {
      return { ...base, current, status: "unavailable", warning: warning ?? "no version rows" };
    }
    if (!current) {
      return {
        ...base,
        latest,
        latestInstalled: latestRow?.installed,
        status: "available",
        warning,
      };
    }
    return {
      ...base,
      current,
      latest,
      latestSameMajor,
      nextMajor,
      latestInstalled: latestRow?.installed,
      status: compareVersions(latest, current) > 0 ? "update" : "current",
      warning,
    };
  }

  private lock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled: Promise<unknown> = next
      .catch(() => undefined)
      .finally(() => {
        // Drop the slot once the last queued task settles so a closed runtime id
        // or version key cannot keep the map growing for the host's lifetime.
        if (this.locks.get(key) === settled) this.locks.delete(key);
      });
    this.locks.set(key, settled);
    return next;
  }

  /**
   * Write package-manager launchers after extraction. npm and pnpm tarballs
   * contain Node entry points, not native executables, so the version root
   * needs a small `npm.cmd` / `npm` shim before PATH and binary probes work.
   */
  /** Prefer the package's own `bin` map when it points at JavaScript entry points. */
  private launchersFor(
    entry: { bin?: Record<string, string> },
    spec: RuntimeSpec,
  ): RuntimeLauncher[] {
    const dynamic = Object.entries(entry.bin ?? {})
      .filter(([, script]) => /\.(?:c|m)?js$/iu.test(script))
      .map(([name, script]) => ({ name, script }));
    return dynamic.length > 0 ? dynamic : (spec.launchers ?? []);
  }

  /** Create command shims that call the package's JavaScript entry points. */
  private async materializeLaunchers(
    target: string,
    launchers: readonly RuntimeLauncher[],
  ): Promise<void> {
    if (launchers.length === 0) return;
    const root = resolvePath(target);
    for (const launcher of launchers) {
      const name = launcher.name.trim();
      const script = launcher.script.trim();
      if (!/^[A-Za-z0-9._-]+$/u.test(name) || !script) {
        throw new EnvError(ErrorCode.valueInvalid, `invalid launcher ${JSON.stringify(launcher)}`);
      }
      const scriptPath = resolvePath(root, script);
      if (!scriptPath.startsWith(root + (WINDOWS ? "\\" : "/"))) {
        throw new EnvError(ErrorCode.valueInvalid, `launcher script escapes ${target}`);
      }
      if (!(await this.exists(scriptPath))) {
        throw new EnvError(ErrorCode.verifyFailed, `launcher script ${scriptPath} is missing`);
      }
      const relative = script.replaceAll("\\", "/");
      if (WINDOWS) {
        await writeFile(
          join(root, `${name}.cmd`),
          `@echo off\r\nnode "%~dp0${relative.replaceAll("/", "\\")}" %*\r\n`,
        );
      }
      const shell = `#!/bin/sh\nexec node "$(dirname "$0")/${relative}" "$@"\n`;
      await writeFile(join(root, name), shell);
      if (!WINDOWS) await chmod(join(root, name), 0o755);
    }
  }

  /** Install one version through its adapter. */
  async install(
    id: string,
    version: string,
    sourceId?: string,
    signal?: AbortSignal,
    onProgress?: (line: string) => void,
    expected?: { sourceId?: string; sha256?: string; sha512?: string },
  ): Promise<InstallResult> {
    await this.loaded;
    const spec = this.spec(id);
    if (sourceId && expected?.sourceId && sourceId !== expected.sourceId) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `source ${sourceId} does not match lock source ${expected.sourceId}`,
      );
    }
    const wantedSource = sourceId ?? expected?.sourceId;
    const kind = await this.adapter(spec);
    const nativeRoot = resolvePath(spec.root);
    const adapterRoot = kind === "native" ? nativeRoot : resolvePath(await this.root(spec));
    const within = (base: string, target: string): boolean => {
      const normalized = resolvePath(target);
      return normalized === base || normalized.startsWith(`${base}${sep}`);
    };
    let requested = kind === "native" ? parseVersion(version) : version.trim();
    if (kind === "native" && !requested) {
      const rows = await this.versions(id, { prerelease: true });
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
    return this.lock(`${id}@${requested}`, async () => {
      const installed = await this.installedVersions(spec);
      const canonical =
        installed.find((item) => item === requested) ??
        installed.find((item) => item.startsWith(`${requested}.`)) ??
        installed.find((item) => item.startsWith(`${requested}-`));
      let targetVersion = canonical ?? requested;
      let existingIsNative = kind === "native";
      let existing: string;
      const nativeHit = (await this.nativeLocations(spec)).get(targetVersion);
      if (nativeHit) {
        existing = nativeHit;
        existingIsNative = true;
      } else if (kind === "native") {
        existing = join(spec.root, requested);
        existingIsNative = true;
      } else {
        existing = await adapterVersionPath(kind, targetVersion, this.runCommand);
      }
      const tryReuse = async (): Promise<InstallResult | undefined> => {
        if (!(await this.exists(existing))) return undefined;
        const ready =
          spec.launchers && spec.launchers.length > 0
            ? await this.exists(await this.binaryPath(spec, targetVersion))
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
      if (this.config.offline) throw new EnvError(ErrorCode.network, "offline mode is enabled");
      if (kind !== "native") {
        onProgress?.(`通过 ${kind} 安装 ${requested}`);
        try {
          const result = await adapterInstall(kind, requested, this.runCommand, {
            timeoutMs: this.config.downloadTimeoutMs,
            signal,
          });
          this.invalidateRuntime(id);
          const resolved = await this.canonicalVersion(spec, requested);
          const binary = await this.binaryPath(spec, resolved);
          if (!(await this.exists(binary))) {
            throw new EnvError(
              ErrorCode.verifyFailed,
              `${kind} reported ${requested} but ${binary} is missing`,
            );
          }
          this.emit("runtime/installed", { runtimeId: id, version: resolved, path: result.path });
          this.invalidateRuntime(id);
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
            this.sourcesFor(spec).length === 0
          ) {
            throw error;
          }
          // External managers may lag behind (or use a stale mirror for) the
          // version index this plugin reads. Fall back to the built-in downloader
          // so the exact version the user selected remains installable.
          onProgress?.(`${kind} 安装失败：${(error as Error).message}；改用内置下载`);
          const parsed = parseVersion(version);
          if (parsed) {
            targetVersion = parsed;
          } else {
            const rows = await this.versions(id, { prerelease: true });
            const picked = selectVersion(rows.versions, version);
            if (!picked) throw error;
            targetVersion = picked.row.version;
            onProgress?.(`版本 ${version} 解析为 ${targetVersion}（内置下载回退）`);
          }
          existingIsNative = true;
          existing =
            (await this.nativeLocations(spec)).get(targetVersion) ?? join(spec.root, targetVersion);
          const fallbackReused = await tryReuse();
          if (fallbackReused) return fallbackReused;
        }
      }
      const sources = this.sourcesFor(spec);
      // Sweep interrupted `.part` files and archives left by a process that
      // died between download and extract. Both are cache-only, so the sweep
      // never touches an installed version.
      await sweepCache(join(spec.root, ".cache"), {
        maxAgeMs: this.config.partialMaxAgeMs,
        maxBytes: this.config.partialMaxBytes,
        maxTotalBytes: this.config.cacheMaxBytes,
      });
      const candidates = (
        wantedSource ? sources.filter((item) => item.id === wantedSource) : sources
      )
        .slice()
        .sort(
          (a, b) =>
            this.sourceScore(b, this.sourceHealth.get(this.sourceKey(id, b))) -
            this.sourceScore(a, this.sourceHealth.get(this.sourceKey(id, a))),
        );
      if (candidates.length === 0) {
        throw new EnvError(ErrorCode.versionNotFound, `no source configured for ${id}`);
      }
      const matches: Array<{ source: SourceSpec; entry: IndexEntry }> = [];
      let signatureError: EnvError | undefined;
      onProgress?.("读取远端版本索引");
      for (const candidate of candidates) {
        try {
          const rows = await this.indexFor(id, candidate, signal);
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
            : this.config.checksumPolicy;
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
            timeoutMs: this.config.downloadTimeoutMs,
            signal,
            expectedSha256: verifiedSha256,
            expectedSha512: verifiedSha512,
            ...(source.signature ? { signature: source.signature } : {}),
            partialMaxAgeMs: this.config.partialMaxAgeMs,
            partialMaxBytes: this.config.partialMaxBytes,
            maxBytes: this.config.downloadMaxBytes,
            retries: this.config.downloadRetries,
            onProgress: (received, total) => {
              const percent = total ? ` ${Math.round((received / total) * 100)}%` : "";
              onProgress?.(
                `下载 ${archiveName}: ${(received / 1_048_576).toFixed(1)} MiB${percent}`,
              );
            },
          });
          await mkdir(spec.root, { recursive: true });
          onProgress?.("解压归档");
          await extractArchive(archive, existing);
          onProgress?.("生成命令入口");
          await this.materializeLaunchers(existing, this.launchersFor(entry, spec));
          onProgress?.("校验安装结果");
          await removeFile(archive);
          // Drop cached installed-version/path probes taken before extraction so
          // binary resolution sees the fresh native directory.
          this.invalidateRuntime(id);
          const binary = await this.binaryPath(spec, targetVersion);
          if (!(await this.exists(binary))) {
            throw new EnvError(
              ErrorCode.verifyFailed,
              `archive did not contain ${spec.binSubdir}/${spec.exe}`,
            );
          }
          // Probe the freshly extracted binary before publishing the install.
          // A recorded mismatch aborts this source; an unparsable/failed probe
          // only warns so platform-specific outputs never block a valid install.
          const raw = await this.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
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
          this.emit("runtime/installed", {
            runtimeId: id,
            version: targetVersion,
            path: existing,
          });
          this.invalidateRuntime(id);
          await this.recordInstall(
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

  /** Start an install in the background and return a pollable job id. */
  installBackground(id: string, version: string, sourceId?: string): string {
    void this.loaded;
    this.spec(id);
    return this.jobs.start(
      "install",
      `安装 ${id} ${version}`,
      (context) => this.install(id, version, sourceId, context.signal, context.progress),
      { runtimeId: id, version, sourceId },
    );
  }

  /**
   * Lazily pull foreign job history from disk. Reads are throttled and never
   * awaited by the caller: a poll renders the current projection and the next
   * poll sees the refreshed one. Refreshing never writes, so two hosts cannot
   * ping-pong saves just by looking at the job list.
   */
  private refreshJobsFromDisk(): void {
    const now = Date.now();
    if (this.jobsRefresh || now - this.jobsRefreshAt < 500) return;
    this.jobsRefreshAt = now;
    this.jobsRefresh = this.loaded
      .then(() => this.readDiskDoc())
      .then((disk) => {
        if (disk?.jobs) this.jobs.syncExternal(disk.jobs);
      })
      .catch(() => undefined)
      .finally(() => {
        this.jobsRefresh = undefined;
      });
  }

  /** Background jobs, newest first. */
  jobList(): RuntimeJobView[] {
    this.refreshJobsFromDisk();
    return this.jobs.list();
  }

  /** One background job projection. */
  jobGet(id: string): RuntimeJobView | undefined {
    this.refreshJobsFromDisk();
    return this.jobs.get(id);
  }

  /** Cancel one background job. */
  jobCancel(id: string, reason?: string): boolean {
    return this.jobs.cancel(id, reason);
  }

  /**
   * Start a fresh install job from the recorded request of a failed or
   * interrupted job. Completed, running and request-less jobs are rejected:
   * retrying them would either duplicate work or guess parameters.
   */
  jobRetry(id: string): string {
    const job = this.jobs.get(id);
    if (!job) {
      throw new EnvError(ErrorCode.valueInvalid, `unknown job: ${id}`);
    }
    if (job.status !== "failed" && job.status !== "interrupted") {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `job ${id} is ${job.status}; only failed or interrupted jobs can be retried`,
      );
    }
    if (!job.request) {
      throw new EnvError(ErrorCode.valueInvalid, `job ${id} has no install request to replay`);
    }
    return this.installBackground(job.request.runtimeId, job.request.version, job.request.sourceId);
  }

  /** Remove one installed version. */
  async remove(
    id: string,
    version: string,
    options: { allowExternal?: boolean } = {},
  ): Promise<void> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const requested = kind === "native" ? parseVersion(version) : version.trim();
    if (!requested || !isSafeVersion(requested)) {
      throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
    }
    const normalized = await this.canonicalVersion(spec, requested);
    const target = await this.versionPath(spec, normalized);
    const targetPath = resolvePath(target);
    const within = (base: string): boolean =>
      targetPath === base || targetPath.startsWith(`${base}${sep}`);
    const nativeRoot = resolvePath(spec.root);
    const adapterRoot = kind === "native" ? nativeRoot : resolvePath(await this.root(spec));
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
    if (this.doc.locks?.[id] === normalized) {
      throw new EnvError(
        ErrorCode.versionLocked,
        `${id} ${normalized} is locked; unlock it before removing it`,
      );
    }
    if ((await this.active(spec)) === normalized) {
      throw new EnvError(
        ErrorCode.providerFailed,
        `${id} ${normalized} is active; switch to another version first`,
      );
    }
    if (!(await this.exists(target))) {
      throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
    }
    if (kind === "native" || within(nativeRoot)) {
      await removeTree(target);
    } else {
      await adapterRemove(kind, normalized, this.runCommand, this.config.downloadTimeoutMs);
      if (await this.exists(target)) {
        throw new EnvError(ErrorCode.verifyFailed, `${id} ${normalized} is still present`);
      }
    }
    this.emit("runtime/removed", { runtimeId: id, version: normalized });
    this.invalidateRuntime(id);
    this.invalidateIndexes(id);
    if (this.doc.installs?.[id]?.[normalized]) {
      delete this.doc.installs[id][normalized];
      await this.saveDoc().catch(() => {});
    }
  }

  /** Point a scope at one installed version. */
  async use(
    id: string,
    version: string,
    scope: string,
    options: { force?: boolean; verify?: boolean; dryRun?: boolean; actor?: string } = {},
  ): Promise<UseResult> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const requested = kind === "native" ? parseVersion(version) : version.trim();
    if (!requested || !isSafeVersion(requested)) {
      throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
    }
    const normalized = await this.canonicalVersion(spec, requested);
    const locked = this.doc.locks?.[id];
    if (locked && locked !== normalized && options.force !== true) {
      throw new EnvError(
        ErrorCode.versionLocked,
        `${id} is locked to ${locked}; switch with force or unlock it first`,
      );
    }
    const target = await this.versionPath(spec, normalized);
    const binary = await this.binaryPath(spec, normalized);
    if (!(await this.exists(binary))) {
      throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
    }
    const extra = {
      ...this.runtimeEnv(spec, target, normalized),
      ...adapterEnvPatch(kind, normalized),
    };
    const result = await this.activate(spec, scope, {
      home: target,
      segment: dirname(binary),
      version: normalized,
      actor: options.actor ?? "tool:runtime_use",
      kind,
      extra,
      verifyVersion: options.verify,
      dryRun: options.dryRun,
    });
    this.emit("runtime/activated", {
      runtimeId: id,
      version: normalized,
      scope,
      path: target,
      verified: result.verified,
    });
    return result;
  }

  /**
   * Point a scope at a directory discovered outside the install root, for
   * example a JDK that `PATH` already exposes. The directory itself becomes the
   * managed PATH segment; the home variable points at its parent when the user
   * picked a `bin` folder.
   */
  async usePath(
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
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const target = resolvePath(dir);
    if (!(await this.isDirectory(target))) {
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
    const reported = await this.tryVersion(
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
    const locked = this.doc.locks?.[id];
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
    const result = await this.activate(spec, scope, {
      home,
      segment: target,
      version,
      actor: "tool:runtime_use_path",
      kind,
      extra: this.runtimeEnv(spec, home, version),
      verifyVersion: options.verify,
      dryRun: options.dryRun === true,
    });
    if (mismatch) {
      result.warnings.push(
        `目录名给出 ${folder}，但 ${spec.exe} 报告 ${reported}；记录采用目录版本 ${version}`,
      );
    }
    if (result.dryRun !== true) {
      this.emit("runtime/activated", {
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

  /** Render auxiliary variables declared by the runtime spec. */
  private runtimeEnv(spec: RuntimeSpec, home: string, version: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const item of spec.env ?? []) {
      const key = item.key.trim();
      if (!key) continue;
      out[key] = item.value.replaceAll("{home}", home).replaceAll("{version}", version);
    }
    return out;
  }

  /**
   * Transactional activation shared by `use` and `usePath`: reconcile PATH,
   * write the home variable, push user/sys scopes to the OS, then read back the
   * resolved state and run the binary. A mismatch rolls the revision back.
   */
  private async activate(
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
    const core = this.core();
    const scopeKind = scope.split(":", 1)[0];
    const osScope = scopeKind === "user" || scopeKind === "sys" ? scopeKind : undefined;
    // R23: seed the composition with the live OS PATH so an append/activation
    // keeps unmanaged system/user entries instead of replacing them.
    const osPathBefore = osScope ? await this.readScopeOsPath(osScope) : undefined;
    const resolved = await core.resolve(scope);
    const currentPath = this.mergePathBaseline(
      resolved.values[keyId("PATH")]?.value ?? "",
      osPathBefore,
    );
    const ledger = await core.ledger(scope);
    const extra = options.extra;
    const env = this.activationEnv(resolved.values, ledger.managed, spec, options.home, extra);
    const ownPaths = this.managedSegments(
      { [spec.id]: ledger.managed[spec.id] ?? options.home },
      env,
    );
    const chosen = await this.pathSegmentsFor(
      spec,
      options.kind,
      options.home,
      options.segment,
      env,
    );
    const next = this.composePath(currentPath, chosen.segments, ownPaths, env);
    const ordered = this.orderPath(next, spec, ledger.managed, env);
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
    const before = await this.snapshotRefs(scope);
    const result = await core.apply(plan.id, options.actor);
    try {
      const sync = await this.syncScopeKeys(scope, keys, { allowPathShrink: false });
      if (sync && sync.written === false && sync.reason) {
        // The profile carries the change but the OS refuses it: say so instead
        // of reporting a clean activation.
        warnings.push(`系统环境未写入：${sync.reason}`);
      }
    } catch (error) {
      // The profile already carries the new value; leaving it beside an
      // unwritten OS half would read back as a different world. Undo first.
      const notes = await this.undoActivation(scope, before, keys, osPathBefore);
      throw this.withNotes(error, notes);
    }

    let reported: string | undefined;
    try {
      const verification = await this.verifyActivation(spec, scope, {
        ...options,
        segments: chosen.segments,
        expectedPath: ordered,
      });
      reported = verification.reported;
      warnings.push(...verification.warnings);
    } catch (error) {
      const notes = await this.undoActivation(scope, before, keys, osPathBefore);
      throw this.withNotes(error, notes);
    }
    return { ...result, verified: reported !== undefined, reported, warnings };
  }

  /** Append rollback notes to an error without losing its code. */
  private withNotes(error: unknown, notes: readonly string[]): unknown {
    if (notes.length === 0) return error;
    if (error instanceof EnvError)
      return new EnvError(error.code, `${error.message}；${notes.join("；")}`);
    if (error instanceof Error) {
      error.message = `${error.message}；${notes.join("；")}`;
      return error;
    }
    return error;
  }

  /** Best-effort rollback and OS resync; every failure becomes a visible note. */
  private async undoActivation(
    scope: string,
    before: readonly string[],
    keys: readonly string[],
    osPathBefore?: string,
  ): Promise<string[]> {
    const core = this.core();
    const notes: string[] = [];
    const ref = await this.newestSnapshot(scope, before);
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
    await this.syncScopeKeys(scope, keys, { allowPathShrink: false }).catch((error: Error) => {
      notes.push(`回滚后同步系统环境失败：${error.message}`);
    });
    const scopeKind = scope.split(":", 1)[0];
    if ((scopeKind === "user" || scopeKind === "sys") && osPathBefore !== undefined) {
      try {
        const restored = await syncSystemScope(this.systemTarget()!, scope, [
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

  /**
   * Managed PATH segments of every runtime: the literal home, the executable
   * directory and every rendered reference (primary plus secondary segments
   * such as CARGO_HOME/bin). Callers expand these against the activation env.
   */
  private managedSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string[] {
    const specs = this.allSpecs();
    return Object.entries(managed).flatMap(([id, segment]) => {
      const spec = specs.find((item) => item.id === id);
      if (!spec) return [segment];
      const kind = spec.adapter && spec.adapter !== "auto" ? spec.adapter : "native";
      const sub = exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
      const templates =
        spec.pathSegments && spec.pathSegments.length > 0
          ? spec.pathSegments
          : [spec.pathTemplate ?? ""];
      const rendered = templates.map((template) =>
        renderPathSegment(spec.envKey, sub, WINDOWS, template),
      );
      const legacy = spec.pathTemplate
        ? [renderPathSegment(spec.envKey, sub, WINDOWS, spec.pathTemplate)]
        : [];
      // A built-in whose default home variable moved to `<TOOL>_HOME` may still
      // have `%DSH_<ID>_HOME%\...` segments from earlier releases. Recognize
      // both the raw and expanded legacy forms so one re-activation removes
      // them.
      const legacyDefault = legacyEnvKeys(spec).flatMap((key) => {
        const refs = templates.map((template) => renderPathSegment(key, sub, WINDOWS, template));
        if (spec.pathTemplate) {
          refs.push(renderPathSegment(key, sub, WINDOWS, spec.pathTemplate));
        }
        return [
          ...refs,
          ...refs.map((reference) => expandPathValue(reference, env, WINDOWS)),
          ...refs.map((reference) =>
            expandPathValue(reference, { ...env, [key]: segment }, WINDOWS),
          ),
        ];
      });
      return [
        segment,
        exeDirOf(segment, sub),
        // Earlier releases wrote the absolute executable directory; keep every
        // reference form in the removable set so old entries do not linger.
        ...rendered,
        ...legacy,
        ...rendered.map((reference) => expandPathValue(reference, env, WINDOWS)),
        ...legacy.map((reference) => expandPathValue(reference, env, WINDOWS)),
        ...legacyDefault,
      ];
    });
  }

  /** Expanded secondary segments (Rust cargo bin, Python Scripts) per family. */
  private companionSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [id, home] of Object.entries(managed)) {
      const spec = this.allSpecs().find((item) => item.id === id);
      if (!spec?.pathSegments || spec.pathSegments.length < 2) continue;
      const kind = spec.adapter && spec.adapter !== "auto" ? spec.adapter : "native";
      const sub = exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
      const scoped = { ...env, [spec.envKey]: home };
      const list: string[] = [];
      for (const [index, template] of spec.pathSegments.entries()) {
        if (index === 0) continue;
        const ref = renderPathSegment(spec.envKey, sub, WINDOWS, template);
        const expanded = expandPathValue(ref, scoped, WINDOWS);
        if (!expanded || expanded === ref) continue;
        list.push(expanded);
      }
      if (list.length > 0) out[id] = list;
    }
    return out;
  }

  /** Executable subdirectory of one runtime on this platform. */
  private exeSubdir(spec: RuntimeSpec, kind: AdapterId): string {
    return exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
  }

  /**
   * Environment used to expand PATH references: process env first, then every
   * managed home as a fallback, then the authoritative scope view, then adapter
   * extras and the activation home. The scope wins over stale ledger homes so
   * `%VAR%\bin` expands to the value the user actually has.
   */
  private activationEnv(
    values: Record<string, { value?: string } | undefined>,
    managed: Record<string, string>,
    spec: RuntimeSpec,
    home: string,
    extra: Record<string, string>,
  ): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const [id, dir] of Object.entries(managed)) {
      const target = this.allSpecs().find((item) => item.id === id);
      if (target) env[target.envKey] = dir;
    }
    for (const [key, entry] of Object.entries(values)) {
      if (entry?.value !== undefined) env[key] = entry.value;
    }
    Object.assign(env, extra);
    env[spec.envKey] = home;
    return env;
  }

  /** Drop managed/duplicate entries, then prepend every new segment in order. */
  private composePath(
    current: string,
    next: readonly string[],
    own: readonly string[],
    env: Record<string, string | undefined>,
  ): string {
    const keyOf = (segment: string): string => {
      const expanded = expandPathValue(cleanPathSegment(segment), env, WINDOWS);
      return normalizeSegment(expanded, WINDOWS);
    };
    const ownKeys = new Set(own.map(keyOf).filter(Boolean));
    const nextList: string[] = [];
    const seen = new Set<string>();
    for (const segment of next) {
      const key = keyOf(segment);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      nextList.push(segment);
    }
    const kept: string[] = [];
    for (const segment of splitPath(current, WINDOWS)) {
      const key = keyOf(segment);
      if (!key || ownKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      kept.push(segment);
    }
    return joinPath([...nextList, ...kept], WINDOWS);
  }

  /**
   * Keep package-manager shims ahead of the Node segment and keep ordinary
   * runtimes behind higher-priority managed segments. Unmanaged PATH entries
   * always stay after the managed block.
   */
  private orderPath(
    current: string,
    spec: RuntimeSpec,
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string {
    const priority = spec.pathPriority ?? 0;
    const priorities = new Map<string, number>();
    for (const [id, home] of Object.entries(managed)) {
      const owner = this.allSpecs().find((item) => item.id === id);
      if (!owner) continue;
      const ownerPriority = owner.pathPriority ?? 0;
      for (const segment of this.managedSegments({ [id]: home }, env)) {
        const key = normalizeSegment(
          expandPathValue(cleanPathSegment(segment), env, WINDOWS),
          WINDOWS,
        );
        if (key) priorities.set(key, ownerPriority);
      }
    }
    const segments = splitPath(current, WINDOWS);
    if (segments.length < 2) return current;
    const primary = segments[0]!;
    const rest = segments.slice(1);
    const keyOf = (segment: string): string =>
      normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS);
    let index = 0;
    if (priority > 0) {
      const firstLower = rest.findIndex((segment) => {
        const ownerPriority = priorities.get(keyOf(segment));
        return ownerPriority !== undefined && ownerPriority < priority;
      });
      if (firstLower >= 0) index = firstLower;
    } else {
      let lastHigher = -1;
      for (const [indexInRest, segment] of rest.entries()) {
        const ownerPriority = priorities.get(keyOf(segment));
        if (ownerPriority !== undefined && ownerPriority > priority) lastHigher = indexInRest;
      }
      if (lastHigher >= 0) index = lastHigher + 1;
    }
    return joinPath([...rest.slice(0, index), primary, ...rest.slice(index)], WINDOWS);
  }

  /**
   * PATH segments to write for one activation. The primary segment keeps the
   * variable reference (`%JAVA_HOME%\bin`) and must expand to the executable
   * directory; secondary segments (Rust `CARGO_HOME/bin`, Python `Scripts`)
   * are kept only when their variables resolve and the directory exists.
   */
  private async pathSegmentsFor(
    spec: RuntimeSpec,
    kind: AdapterId,
    home: string,
    segment: string,
    env: Record<string, string | undefined>,
  ): Promise<{ segments: string[]; warnings: string[] }> {
    const sub = this.exeSubdir(spec, kind);
    const templates = (spec.pathSegments ?? []).map((item) => item.trim()).filter(Boolean);
    const primaryWarning = (rendered: string, expanded: string): string =>
      `PATH 模板 ${rendered} 解析为 ${expanded}，与目标 ${segment} 不一致，改用字面路径`;
    if (templates.length === 0) {
      const rendered = renderPathSegment(spec.envKey, sub, WINDOWS, spec.pathTemplate);
      const expanded = expandPathValue(rendered, env, WINDOWS);
      if (normalizeSegment(expanded, WINDOWS) === normalizeSegment(segment, WINDOWS)) {
        return { segments: [rendered], warnings: [] };
      }
      return { segments: [segment], warnings: [primaryWarning(rendered, expanded)] };
    }
    const segments: string[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();
    for (const [index, template] of templates.entries()) {
      const rendered = renderPathSegment(spec.envKey, sub, WINDOWS, template);
      const expanded = expandPathValue(rendered, env, WINDOWS);
      const unresolved = WINDOWS
        ? /%[A-Za-z_][A-Za-z0-9_]*%/u.test(expanded)
        : /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/u.test(expanded);
      if (unresolved) {
        if (index === 0) {
          segments.push(segment);
          seen.add(normalizeSegment(segment, WINDOWS));
          warnings.push(primaryWarning(rendered, expanded));
        } else {
          warnings.push(`PATH 段 ${rendered} 的变量未定义，已跳过`);
        }
        continue;
      }
      const key = normalizeSegment(expanded, WINDOWS);
      if (!key || seen.has(key)) continue;
      if (index === 0) {
        if (key !== normalizeSegment(segment, WINDOWS)) {
          segments.push(segment);
          seen.add(normalizeSegment(segment, WINDOWS));
          warnings.push(primaryWarning(rendered, expanded));
        } else {
          segments.push(rendered);
          seen.add(key);
        }
        continue;
      }
      if (!(await this.exists(expanded))) {
        warnings.push(`PATH 段 ${rendered} 目录不存在，已跳过`);
        continue;
      }
      segments.push(rendered);
      seen.add(key);
    }
    if (segments.length === 0) segments.push(segment);
    return { segments, warnings };
  }

  /** Push changed keys of a user or sys scope into the operating system. */
  private async syncScopeKeys(
    scope: string,
    keys: readonly string[],
    syncOptions: { allowPathShrink?: boolean } = {},
  ): Promise<ScopeSyncResult | undefined> {
    const kindOfScope = scope.split(":", 1)[0];
    if (kindOfScope !== "user" && kindOfScope !== "sys") return undefined;
    const system = this.systemTarget();
    if (!system) return undefined;
    const core = this.core();
    const raw = await core.rawEntries(scope);
    const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
    const changes: ScopeChange[] = keys.map((key) => {
      const entry = byKey.get(keyId(key));
      if (!entry) return { key };
      const strategy =
        entry.strategy === "prepend" || entry.strategy === "append" || entry.strategy === "mask"
          ? entry.strategy
          : "replace";
      return {
        key: entry.key,
        value: entry.value,
        strategy,
        ...(keyId(key) === "PATH" && strategy === "replace" && syncOptions.allowPathShrink === true
          ? { allowPathShrink: true }
          : {}),
      };
    });
    return syncSystemScope(system, scope, changes);
  }

  private async snapshotRefs(scope: string): Promise<string[]> {
    const core = this.core();
    if (typeof (core as unknown as { snapshots?: unknown }).snapshots !== "function") return [];
    try {
      return (await core.snapshots(scope)).map((row) => row.ref);
    } catch {
      return [];
    }
  }

  /** Snapshot created by the last apply, or the newest one when nothing is new. */
  private async newestSnapshot(
    scope: string,
    before: readonly string[],
  ): Promise<string | undefined> {
    const after = await this.snapshotRefs(scope);
    if (after.length === 0) return undefined;
    if (before.length === 0) return after[0];
    return after.find((ref) => !before.includes(ref)) ?? after[0];
  }

  /**
   * Verify an activation from the plugin's own resolved state: the target
   * directory must be the first PATH segment that provides the executable, the
   * home variable must read back, and the binary must report the expected
   * version. Failures are raised so the caller can roll back.
   */
  private async verifyActivation(
    spec: RuntimeSpec,
    scope: string,
    options: {
      home: string;
      segment: string;
      version: string;
      extra?: Record<string, string>;
      verifyVersion?: boolean;
      segments?: readonly string[];
      expectedPath?: string;
    },
  ): Promise<{ reported?: string; warnings: string[] }> {
    const core = this.core();
    if (typeof (core as unknown as { snapshots?: unknown }).snapshots !== "function") {
      return { warnings: ["核心未暴露快照能力，跳过写后校验"] };
    }
    const warnings: string[] = [];
    const resolved = await core.resolve(scope);
    const ledger = await core
      .ledger(scope)
      .catch(() => ({ managed: {} as Record<string, string> }));
    const env = this.activationEnv(
      resolved.values,
      ledger.managed,
      spec,
      options.home,
      options.extra ?? {},
    );
    const path = resolved.values[keyId("PATH")]?.value ?? "";
    const wanted = normalizeSegment(options.segment, WINDOWS);
    let winner: string | undefined;
    for (const segment of splitPath(path, WINDOWS)) {
      const dir = expandPathValue(cleanPathSegment(segment), env, WINDOWS);
      if (normalizeSegment(dir, WINDOWS) === wanted) {
        winner = dir;
        break;
      }
      if ((await matchExecutables(dir, [spec], WINDOWS)).length > 0) {
        winner = dir;
        break;
      }
    }
    if (!winner) {
      warnings.push(`PATH 中没有找到 ${spec.exe}，跳过优先级校验`);
    } else if (normalizeSegment(winner, WINDOWS) !== wanted) {
      throw new EnvError(ErrorCode.verifyFailed, `${spec.id}: PATH 首位仍是 ${winner}，切换未生效`);
    }
    const homeValue = resolved.values[keyId(spec.envKey)]?.value;
    if (homeValue === undefined) {
      throw new EnvError(ErrorCode.verifyFailed, `${spec.envKey} 写入后未读回`);
    }
    if (normalizeSegment(homeValue, WINDOWS) !== normalizeSegment(options.home, WINDOWS)) {
      throw new EnvError(
        ErrorCode.verifyFailed,
        `${spec.envKey} 回读为 ${homeValue}，期望 ${options.home}`,
      );
    }
    for (const [key, expected] of Object.entries(options.extra ?? {})) {
      const actual = resolved.values[keyId(key)]?.value;
      if (actual === undefined) {
        throw new EnvError(ErrorCode.verifyFailed, `${key} 写入后未读回`);
      }
      if (normalizeSegment(actual, WINDOWS) !== normalizeSegment(expected, WINDOWS)) {
        throw new EnvError(ErrorCode.verifyFailed, `${key} 回读为 ${actual}，期望 ${expected}`);
      }
    }
    const expectedPath =
      options.expectedPath ?? joinPath(options.segments ?? [options.segment], WINDOWS);
    const actualSegments = splitPath(path, WINDOWS).map((segment) =>
      normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS),
    );
    const expectedSegments = splitPath(expectedPath, WINDOWS).map((segment) =>
      normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS),
    );
    if (
      actualSegments.length !== expectedSegments.length ||
      actualSegments.some((segment, index) => segment !== expectedSegments[index])
    ) {
      throw new EnvError(
        ErrorCode.verifyFailed,
        `${spec.id}: PATH 前 ${expectedSegments.length} 段为 ${actualSegments.join(" ; ") || "(空)"}，期望 ${expectedSegments.join(" ; ")}`,
      );
    }
    if (options.verifyVersion === false) return { warnings };
    const binary = join(options.segment, spec.exe);
    if (!(await this.exists(binary))) {
      warnings.push(`未找到 ${binary}，跳过版本校验`);
      return { warnings };
    }
    const raw = await this.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
    if (raw === undefined) {
      warnings.push(`${spec.exe} 无法执行，跳过版本校验`);
      return { warnings };
    }
    const reported = parseVersion(raw);
    if (!reported) {
      warnings.push(`无法从输出识别版本：${raw.slice(0, 120)}`);
      return { warnings };
    }
    const expected = parseVersion(options.version);
    if (expected && compareVersions(expected, reported) !== 0) {
      throw new EnvError(ErrorCode.verifyFailed, `${spec.id} 报告 ${reported}，期望 ${expected}`);
    }
    return { reported, warnings };
  }

  private async tryVersion(
    binary: string,
    args: readonly string[],
    hidden = true,
  ): Promise<string | undefined> {
    try {
      return await runVersionCommand(binary, args, this.config.probeTimeoutMs, { hidden });
    } catch {
      return undefined;
    }
  }

  /** Read the selected PATH scopes plus manual roots and probe every segment. */
  async pathProbe(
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
    await this.loaded;
    const settings = this.pathSettingsNow();
    const sources = this.normalizeSources(options.sources ?? settings.sources);
    const roots = (options.roots ?? settings.roots).slice(0, MAX_MANUAL_ROOTS);
    const specs =
      options.runtimeIds && options.runtimeIds.length > 0
        ? options.runtimeIds.map((id) => this.spec(id))
        : this.allSpecs();
    const read = await this.readPathScopes(sources, options.scope);
    const managed = await this.core()
      .ledger(options.scope ?? "user")
      .then((ledger) => ledger.managed)
      .catch(() => ({}));
    const result = await probePath({
      paths: read.values,
      manualRoots: roots,
      specs,
      verify: options.verify ?? settings.verify,
      timeoutMs: options.timeoutMs ?? this.config.probeTimeoutMs,
      budgetMs: options.budgetMs ?? this.config.probeBudgetMs,
      maxVerifyRuns: options.maxVerifyRuns,
      env: read.env,
      managed,
      companions: this.companionSegments(managed, read.env),
      windows: WINDOWS,
      runner: options.runner,
    });
    result.warnings.unshift(...read.warnings);
    return result;
  }

  /** Manual PATH selection persisted in `runtime.json`. */
  async pathSettings(): Promise<PathScanSettings> {
    await this.loaded;
    return this.pathSettingsNow();
  }

  private pathSettingsNow(): PathScanSettings {
    const stored = this.doc.pathScan;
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

  private normalizeSources(sources: readonly string[]): PathScope[] {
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

  /** Trim, absolutize and dedupe manual roots; the list stays bounded. */
  private cleanRoots(roots: readonly string[]): string[] {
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

  /**
   * Update the manual probe selection. `addRoot` and `removeRoot` mutate the
   * directory list, everything else replaces the given field.
   */
  async setPathSettings(
    patch: {
      sources?: readonly string[];
      roots?: readonly string[];
      verify?: boolean;
      addRoot?: string;
      removeRoot?: string;
    } = {},
  ): Promise<PathScanSettings> {
    await this.loaded;
    const current = this.pathSettingsNow();
    const next: PathScanSettings = {
      sources: patch.sources ? this.normalizeSources(patch.sources) : current.sources,
      roots: patch.roots ? this.cleanRoots(patch.roots) : [...current.roots],
      verify: patch.verify ?? current.verify,
    };
    if (patch.addRoot?.trim()) {
      const dir = resolvePath(patch.addRoot.trim());
      if (!(await this.isDirectory(dir))) {
        throw new EnvError(ErrorCode.valueInvalid, `manual root is not a directory: ${dir}`);
      }
      next.roots = this.cleanRoots([...next.roots, dir]);
    }
    if (patch.removeRoot?.trim()) {
      const dir = patch.removeRoot.trim();
      next.roots = next.roots.filter(
        (root) => normalizeSegment(root, WINDOWS) !== normalizeSegment(dir, WINDOWS),
      );
    }
    this.doc.pathScan = {
      sources: next.sources,
      roots: next.roots,
      verify: next.verify,
    };
    await this.saveDoc();
    this.emit("runtime/path-settings", next);
    return next;
  }

  private systemTarget(): SystemTarget | undefined {
    return (this.ctx as unknown as { get?: (name: string) => SystemTarget | undefined }).get?.(
      "envSystem",
    );
  }

  /** Read one writable OS domain without caching; undefined when unavailable. */
  private async readOsScopeValues(
    scope: "user" | "sys",
  ): Promise<Record<string, string> | undefined> {
    const system = this.systemTarget();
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

  /** Live OS PATH of one scope, when the host exposes the system provider. */
  private async readScopeOsPath(scope: "user" | "sys"): Promise<string | undefined> {
    const values = await this.readOsScopeValues(scope);
    if (!values) return undefined;
    const key = Object.keys(values).find((name) => keyId(name, WINDOWS) === keyId("PATH", WINDOWS));
    return key === undefined ? undefined : values[key];
  }

  /**
   * Union a plugin PATH with the live OS PATH. Plugin order stays first so
   * runtime ordering still works, while OS-only entries are appended once.
   */
  private mergePathBaseline(pluginPath: string, osPath: string | undefined): string {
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

  /**
   * Infer a runtime version from real OS environment values: the family env
   * key first, then PATH entries under a configured runtime root or named after
   * the family. This is what makes the panel report the version the system
   * environment actually exposes instead of a stale plugin ledger.
   */
  private async versionFromEnvValues(
    spec: RuntimeSpec,
    values: Record<string, string>,
  ): Promise<string | undefined> {
    const envEntry = Object.entries(values).find(
      ([key]) => keyId(key, WINDOWS) === keyId(spec.envKey, WINDOWS),
    );
    if (envEntry) {
      const raw = envEntry[1].trim();
      const base = raw.split(/[\\/]/).filter(Boolean).pop() ?? "";
      const parsed =
        parseVersion(raw) ??
        parseVersionName(base, spec.id) ??
        parseVersion(this.versionOfSegment(raw));
      if (parsed) return parsed;
    }
    const pathEntry = Object.entries(values).find(
      ([key]) => keyId(key, WINDOWS) === keyId("PATH", WINDOWS),
    );
    if (!pathEntry) return undefined;
    const roots: string[] = [];
    for (const root of [spec.root, ...(spec.installRoots ?? [])]) {
      if (root) roots.push(normalizeSegment(resolvePath(root), WINDOWS));
    }
    try {
      roots.push(normalizeSegment(resolvePath(await this.root(spec)), WINDOWS));
    } catch {
      // An unavailable adapter root simply narrows the heuristic.
    }
    const family = runtimeFamilyPattern(spec);
    for (const rawSegment of splitPath(pathEntry[1], WINDOWS)) {
      const segment = expandPathValue(rawSegment, values, WINDOWS);
      if (!segment) continue;
      const parts = segment.split(/[\\/]/).filter(Boolean);
      const base = parts.pop() ?? "";
      const parent = parts.pop() ?? "";
      const version =
        parseVersion(base) ??
        parseVersionName(base, spec.id) ??
        (parent ? (parseVersion(parent) ?? parseVersionName(parent, spec.id)) : undefined);
      if (!version) continue;
      const normalized = normalizeSegment(segment, WINDOWS);
      const underRoot = roots.some(
        (root) => normalized === root || normalized.startsWith(`${root}${WINDOWS ? "\\" : "/"}`),
      );
      const named = [base, parent].some((part) => family.test(part));
      if (underRoot || named) return version;
    }
    return undefined;
  }

  private async readOsVersion(
    spec: RuntimeSpec,
    scope: "user" | "sys",
  ): Promise<string | undefined> {
    const values = await this.readOsScopeValues(scope);
    if (!values) return undefined;
    return this.versionFromEnvValues(spec, values);
  }

  /** Read the chosen PATH scopes without writing anything. */
  private async readPathScopes(
    sources: readonly PathScope[],
    scope?: string,
  ): Promise<{ values: PathValue[]; env: Record<string, string | undefined>; warnings: string[] }> {
    const warnings: string[] = [];
    const maps: Partial<Record<"user" | "sys", Record<string, string>>> = {};
    const system = this.systemTarget();
    if (system) {
      for (const scope of ["sys", "user"] as const) {
        try {
          maps[scope] = await system.read(scope);
        } catch (error) {
          warnings.push(`${scope}: ${(error as Error).message}`);
        }
      }
    }
    const env: Record<string, string | undefined> = {};
    for (const source of ["sys", "user"] as const) Object.assign(env, maps[source] ?? {});
    Object.assign(env, process.env);
    // A PATH entry may be written as `%JAVA_HOME%\bin`; the variable often
    // lives only in the plugin state, so the resolved scope must win last.
    if (scope) {
      const resolved = await this.core()
        .resolve(scope)
        .catch(() => undefined);
      for (const [key, entry] of Object.entries(resolved?.values ?? {})) {
        if (entry?.value !== undefined) env[key] = entry.value;
      }
    }

    const values: PathValue[] = [];
    for (const source of sources) {
      if (source === "process") {
        values.push({ source, value: process.env.PATH ?? process.env.Path });
        continue;
      }
      const map = maps[source];
      if (map) {
        const key = Object.keys(map).find((name) => keyId(name) === "PATH");
        values.push({
          source,
          value: key ? map[key] : undefined,
          available: true,
          reason: key ? undefined : `${source} 作用域没有 PATH 变量`,
        });
        continue;
      }
      if (!WINDOWS && source === "user") {
        let path: string | undefined;
        try {
          path = (await this.core().resolve("user")).values[keyId("PATH")]?.value;
        } catch {
          path = undefined;
        }
        values.push({
          source,
          value: path,
          available: Boolean(path),
          reason: path ? undefined : "用户作用域没有 PATH 记录",
        });
        continue;
      }
      values.push({
        source,
        available: false,
        reason: WINDOWS ? "未组合 envSystem，无法读取该作用域" : "该平台不支持系统级 PATH",
      });
    }
    return { values, env, warnings };
  }

  /**
   * Merge root installs, manual roots and PATH hits into one version table.
   * Rows carry their origin, the reported version and whether they win on PATH.
   */
  async scanVersions(
    id: string,
    options: {
      verify?: boolean;
      sources?: readonly string[];
      includePath?: boolean;
      scope?: string;
    } = {},
  ): Promise<RuntimeScan> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const settings = this.pathSettingsNow();
    const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
    const sources = this.normalizeSources(options.sources ?? settings.sources);
    const includePath = options.includePath !== false;
    const extraRoots = [...settings.roots, ...(spec.installRoots ?? [])];
    const probe = await this.pathProbe({
      runtimeIds: [id],
      sources,
      // `includePath` only controls PATH hits; manual roots stay in the scan.
      roots: extraRoots,
      verify: options.verify ?? settings.verify,
      scope: options.scope,
    });
    const warnings = [...probe.warnings];
    const verifyDeadline = Date.now() + this.config.probeBudgetMs;
    let verifySkipped = 0;

    const rows: RuntimeScanRow[] = [];
    for (const version of await this.installedVersions(spec)) {
      const path = await this.versionPath(spec, version);
      rows.push({
        version,
        display: version.includes(".") ? `v${version}` : version,
        path,
        origins: ["root"],
        verified: false,
        active: false,
      });
    }
    for (const root of extraRoots) {
      // A manual root may itself be one install (…/v24.11.0). Its children are
      // bin/lib, not versions; scanning them would add a bogus `…/bin` row.
      if (parseVersion(folderVersion(root) ?? "")) continue;
      for (const name of await this.safeReaddir(root)) {
        const dir = join(root, name);
        const version = folderVersion(dir);
        if (!version) continue;
        const probed = await probeDirectory(dir, [spec], { verify: false, windows: WINDOWS });
        if (probed.hits.length === 0) continue;
        rows.push({
          version,
          display: version.includes(".") ? `v${version}` : version,
          path: dir,
          origins: ["manual"],
          verified: false,
          active: false,
        });
      }
    }
    if (includePath) {
      for (const segment of probe.segments) {
        if (segment.duplicate || segment.companion) continue;
        for (const hit of segment.hits) {
          if (hit.runtimeId !== id) continue;
          const detected = hit.version ?? folderVersion(segment.dir);
          rows.push({
            version: detected ?? "",
            display: detected ? (detected.includes(".") ? `v${detected}` : detected) : "未知版本",
            path: segment.dir,
            origins: [segment.source === "manual" ? "manual" : "path"],
            verified: hit.verified,
            reported: hit.version,
            pathIndex: segment.source === "manual" ? undefined : segment.index,
            active: false,
          });
        }
      }
    }

    const merged = new Map<string, RuntimeScanRow>();
    for (const row of rows) {
      const key = normalizeSegment(row.path, WINDOWS);
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, row);
        continue;
      }
      for (const origin of row.origins) {
        if (!existing.origins.includes(origin)) existing.origins.push(origin);
      }
      existing.verified ||= row.verified;
      existing.reported ??= row.reported;
      existing.pathIndex ??= row.pathIndex;
      if (!existing.version.includes(".") && row.version.includes(".")) {
        existing.version = row.version;
        existing.display = row.display;
      }
    }
    const mergedRows = [...merged.values()];

    const activeSegment = probe.segments.find(
      (segment) =>
        segment.source !== "manual" &&
        !segment.duplicate &&
        !segment.companion &&
        segment.hits.some((hit) => hit.runtimeId === id && !hit.shadowed),
    );
    const activePath = activeSegment?.dir;
    const activeVersion = activeSegment?.hits.find((hit) => hit.runtimeId === id)?.version;

    for (const row of mergedRows) {
      const exeDir = row.origins.includes("path") ? row.path : exeDirOf(row.path, binSubdir);
      row.active = Boolean(
        activePath && normalizeSegment(exeDir, WINDOWS) === normalizeSegment(activePath, WINDOWS),
      );
      if (options.verify === false) continue;
      if (row.verified) continue;
      if (Date.now() >= verifyDeadline) {
        verifySkipped += 1;
        continue;
      }
      // A manual directory may already be the executable folder, while a root
      // version directory keeps its binaries one level down.
      const candidates = row.origins.includes("path")
        ? [row.path]
        : [exeDirOf(row.path, binSubdir), row.path];
      let hit: { version?: string; verified: boolean; error?: string } | undefined;
      for (const dir of new Set(candidates)) {
        const probed = await probeDirectory(dir, [spec], {
          verify: true,
          timeoutMs: this.config.probeTimeoutMs,
          windows: WINDOWS,
        });
        hit = probed.hits[0];
        if (hit) break;
      }
      if (!hit) {
        row.error = `缺少 ${spec.exe}`;
        continue;
      }
      row.verified = hit.verified;
      row.reported = hit.version;
      if (hit.error) row.error = hit.error;
      const expected = parseVersion(row.version);
      const reported = hit.version ? parseVersion(hit.version) : undefined;
      if (expected && reported) {
        row.matches = compareVersions(expected, reported) === 0;
        if (!row.matches) {
          warnings.push(
            `${id} ${row.path}：目录版本 ${row.version} 与可执行文件报告的 ${hit.version} 不一致`,
          );
        }
      }
    }

    if (verifySkipped > 0) {
      warnings.push(`版本校验已超时，${verifySkipped} 个版本仅按目录名推断`);
    }

    mergedRows.sort((left, right) => compareVersions(right.version, left.version));
    let activeRow = mergedRows.find((row) => row.active);
    if (!activeRow) {
      // No PATH winner: the scope ledger or env key still names the current
      // version, so the table must not look like nothing is selected.
      const chosen = await this.current(id, options.scope ?? "user").catch(() => undefined);
      const wanted = chosen ? parseVersion(chosen) : undefined;
      if (wanted) {
        activeRow = mergedRows.find((row) => {
          const value = parseVersion(row.version);
          return Boolean(value && compareVersions(value, wanted) === 0);
        });
        if (activeRow) activeRow.active = true;
      }
    }
    return {
      runtimeId: id,
      root: await this.root(spec),
      activePath,
      activeVersion: activeRow?.version || activeVersion || undefined,
      rows: mergedRows,
      conflicts: probe.conflicts,
      warnings,
    };
  }

  /** Directory that wins for one runtime on the effective PATH. */
  async resolveOnPath(
    id: string,
    options: { sources?: readonly string[]; scope?: string; verify?: boolean } = {},
  ): Promise<PathResolution> {
    await this.loaded;
    const spec = this.spec(id);
    const probe = await this.pathProbe({
      runtimeIds: [id],
      sources: options.sources,
      roots: [],
      verify: options.verify !== false,
      scope: options.scope,
    });
    const segment = probe.segments.find(
      (row) =>
        !row.duplicate &&
        !row.companion &&
        row.hits.some((hit) => hit.runtimeId === id && !hit.shadowed),
    );
    if (segment) {
      const hit = segment.hits.find((row) => row.runtimeId === id)!;
      return {
        runtimeId: id,
        dir: segment.dir,
        exePath: join(segment.dir, hit.exe),
        version: hit.version,
        verified: hit.verified,
        source: "path",
        segmentIndex: segment.index,
        warnings: probe.warnings,
      };
    }
    const home = await this.core()
      .resolve(options.scope ?? "user")
      .then((view) => view.values[keyId(spec.envKey)]?.value)
      .catch(() => undefined);
    if (home) {
      const dir = (await this.isDirectory(join(home, spec.binSubdir || "")))
        ? join(home, spec.binSubdir || "")
        : home;
      const hits = await matchExecutables(dir, [spec], WINDOWS);
      if (hits.length > 0) {
        return {
          runtimeId: id,
          dir,
          exePath: join(dir, hits[0]!.exe),
          version: folderVersion(home) ?? parseVersion(home),
          verified: false,
          source: "env",
          warnings: probe.warnings,
        };
      }
    }
    return { runtimeId: id, verified: false, warnings: probe.warnings };
  }

  private async safeReaddir(dir: string): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch {
      return [];
    }
  }

  private async isDirectory(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  }

  /** Detect the version that a binary reports. */
  async detect(id: string): Promise<{ version: string; path: string; raw: string } | undefined> {
    await this.loaded;
    const spec = this.spec(id);
    for (const version of await this.installedVersions(spec)) {
      const binary = await this.binaryPath(spec, version);
      if (!(await this.exists(binary))) continue;
      try {
        const needsShell = WINDOWS && /\.(cmd|bat)$/i.test(binary);
        const command = needsShell ? (process.env.ComSpec ?? "cmd.exe") : binary;
        const args = needsShell
          ? ["/d", "/s", "/c", `"${binary}" ${spec.versionArgs.map((arg) => `"${arg}"`).join(" ")}`]
          : spec.versionArgs;
        const { stdout, stderr } = await execFileAsync(command, args, {
          windowsHide: spec.probeHidden !== false,
          timeout: this.config.probeTimeoutMs,
          env: sanitizeEnv(process.env),
        });
        const raw = `${stdout} ${stderr}`.trim();
        const detected = parseVersion(raw);
        if (detected) return { version: detected, path: binary, raw };
      } catch {
        // A broken install must not hide the remaining candidates.
      }
    }
    const onPath = await this.resolveOnPath(id, { verify: true, scope: "user" }).catch(
      () => undefined,
    );
    if (onPath?.dir && onPath.version) {
      return { version: onPath.version, path: onPath.exePath ?? onPath.dir, raw: onPath.version };
    }
    const fromEnv = process.env[spec.envKey];
    if (fromEnv) {
      const detected = parseVersion(fromEnv);
      if (detected) return { version: detected, path: fromEnv, raw: fromEnv };
    }
    return undefined;
  }

  /** Current version of a scope: live OS env for user/sys, then ledger/env key. */
  private async currentWithOs(
    id: string,
    scope: string,
    preloaded?: Record<string, string>,
  ): Promise<string | undefined> {
    const spec = this.spec(id);
    const scopeKind = scope.split(":", 1)[0];
    if (scopeKind === "user" || scopeKind === "sys") {
      const values = preloaded ?? (await this.readOsScopeValues(scopeKind));
      if (values) {
        const fromOs = await this.versionFromEnvValues(spec, values);
        if (fromOs) return fromOs;
      }
    }
    const core = this.core();
    const ledger = await core.ledger(scope);
    const managed = ledger.managed[id];
    if (managed) return this.versionOfSegment(managed);
    const resolved = await core.resolve(scope);
    const value = resolved.values[keyId(spec.envKey)]?.value;
    return value ? (parseVersion(value) ?? value) : undefined;
  }

  /** Current version of a scope: live OS env for user/sys, then ledger/env key. */
  async current(id: string, scope: string): Promise<string | undefined> {
    return this.currentWithOs(id, scope);
  }

  /** Resolve several runtime ids in one scope while reading the OS env once. */
  async currentMany(
    ids: readonly string[],
    scope: string,
  ): Promise<Record<string, string | undefined>> {
    const scopeKind = scope.split(":", 1)[0];
    const preloaded =
      scopeKind === "user" || scopeKind === "sys"
        ? await this.readOsScopeValues(scopeKind)
        : undefined;
    const values: Record<string, string | undefined> = {};
    for (const id of ids) values[id] = await this.currentWithOs(id, scope, preloaded);
    return values;
  }

  /** Pin one runtime to an installed version; pass null to unlock. */
  async lockVersion(
    id: string,
    version: string | null,
  ): Promise<{ runtimeId: string; locked?: string }> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    if (version === null) {
      if (this.doc.locks) delete this.doc.locks[id];
      await this.saveDoc();
      this.emit("runtime/locked", { runtimeId: id, locked: null });
      return { runtimeId: id };
    }
    const requested = kind === "native" ? parseVersion(version) : version.trim();
    if (!requested || !isSafeVersion(requested)) {
      throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
    }
    const normalized = await this.canonicalVersion(spec, requested);
    const installed = await this.installedVersions(spec);
    if (!installed.includes(normalized)) {
      throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
    }
    this.doc.locks ??= {};
    this.doc.locks[id] = normalized;
    await this.saveDoc();
    this.emit("runtime/locked", { runtimeId: id, locked: normalized });
    return { runtimeId: id, locked: normalized };
  }

  /** Current locks of every runtime. */
  async listLocks(): Promise<Record<string, string>> {
    await this.loaded;
    return { ...this.doc.locks };
  }

  /** Resolve the portable lock path for a project directory. */
  private lockPath(cwd: string, file?: string): string {
    const root = resolvePath(cwd);
    return file?.trim() ? resolvePath(root, file.trim()) : join(root, RUNTIME_LOCK_FILE);
  }

  /** Read and parse a lock file; a missing file is a normal preview state. */
  private async readRuntimeLock(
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

  /** Persist install provenance; failure is a warning, never an install failure. */
  private async recordInstall(
    id: string,
    version: string,
    record: RuntimeInstallRecord,
    onProgress?: (line: string) => void,
  ): Promise<void> {
    this.doc.installs ??= {};
    this.doc.installs[id] ??= {};
    this.doc.installs[id][version] = {
      ...record,
      ...(record.sha256 ? { sha256: record.sha256.toLowerCase() } : {}),
      ...(record.sha512 ? { sha512: record.sha512.toLowerCase() } : {}),
    };
    try {
      await this.saveDoc();
    } catch (error) {
      onProgress?.(`警告：安装来源写入失败，lock 导出将缺少校验和：${(error as Error).message}`);
    }
  }

  /** Compare a lock entry with the recorded local install. */
  private lockChecksum(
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

  /**
   * Export a portable lock for the versions currently selected in one scope.
   * Checksums come from the install provenance, so the result stays usable
   * offline; missing provenance is reported instead of silently fabricated.
   */
  async exportRuntimeLock(options: {
    cwd: string;
    file?: string;
    runtimes?: string[];
    scope?: string;
    write?: boolean;
  }): Promise<RuntimeLockExportResult> {
    await this.loaded;
    const file = this.lockPath(options.cwd, options.file);
    const scope = options.scope?.trim() || "project";
    const requested = [...new Set((options.runtimes ?? []).map((id) => id.trim()).filter(Boolean))];
    const ids = requested.length ? requested : await this.chosen();
    const warnings: string[] = [];
    const runtimes: RuntimeLockEntry[] = [];
    for (const id of ids) {
      let spec: RuntimeSpec;
      try {
        spec = this.spec(id);
      } catch (error) {
        warnings.push(`${id}: ${(error as Error).message}`);
        continue;
      }
      const current = await this.current(id, scope).catch(() => undefined);
      if (!current) {
        warnings.push(`${id}: ${scope} 没有当前版本，已跳过`);
        continue;
      }
      const installed = await this.installedVersions(spec);
      if (!installed.includes(current)) {
        warnings.push(`${id} ${current}: 当前版本不在安装目录，已跳过`);
        continue;
      }
      const record = this.doc.installs?.[id]?.[current];
      const adapter = await this.adapter(spec).catch(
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

  /** Resolve one lock entry against installed versions and the install ledger. */
  private async lockRow(entry: RuntimeLockEntry, scope: string): Promise<RuntimeLockRow> {
    let spec: RuntimeSpec;
    try {
      spec = this.spec(entry.id);
    } catch (error) {
      return {
        ...entry,
        installed: false,
        checksum: "unknown",
        action: "missing-runtime",
        note: (error as Error).message,
      };
    }
    const installed = await this.installedVersions(spec);
    const isInstalled = installed.includes(entry.version);
    const current = await this.current(entry.id, scope).catch(() => undefined);
    const record = this.doc.installs?.[entry.id]?.[entry.version];
    const checksum = this.lockChecksum(entry, record);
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

  /** Verify a lock file without changing any runtime or scope. */
  async verifyRuntimeLock(options: {
    cwd: string;
    file?: string;
    scope?: string;
  }): Promise<RuntimeLockVerifyResult> {
    await this.loaded;
    const file = this.lockPath(options.cwd, options.file);
    const read = await this.readRuntimeLock(file);
    if (!read.found || !read.lock) {
      return { file, found: false, runtimes: [], warnings: read.warnings };
    }
    const scope = options.scope?.trim() || "project";
    const runtimes: RuntimeLockRow[] = [];
    const warnings = [...read.warnings];
    for (const entry of read.lock.runtimes) {
      const row = await this.lockRow(entry, scope);
      runtimes.push(row);
      if (row.checksum === "missing") warnings.push(`${entry.id}: lock 未包含校验和`);
      if (row.checksum === "unknown")
        warnings.push(`${entry.id}: 本地没有校验和记录，无法验证归档`);
      if (row.action === "missing-runtime") warnings.push(`${entry.id}: 未配置该运行时族`);
      if (row.action === "checksum-mismatch") {
        warnings.push(`${entry.id}: 本地安装记录与 lock 校验和不一致`);
      }
    }
    return { file, found: true, lock: read.lock, runtimes, warnings };
  }

  /**
   * Apply a lock file. `apply:false` is a preview. Exact installs use the
   * recorded source and checksum; `strict` refuses any row that cannot be
   * verified before the first write.
   */
  async applyRuntimeLock(options: {
    cwd: string;
    file?: string;
    scope?: string;
    apply?: boolean;
    force?: boolean;
    strict?: boolean;
  }): Promise<RuntimeLockApplyResult> {
    const verification = await this.verifyRuntimeLock(options);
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
            configured = this.sourcesFor(this.spec(row.id)).some(
              (source) => source.id === installSource,
            );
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
          await this.install(row.id, row.version, installSource, undefined, undefined, {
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
        await this.use(row.id, row.version, scope, {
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

  /** Add a custom source and persist it. */
  async addSource(runtimeId: string, source: SourceSpec): Promise<SourceSpec> {
    await this.loaded;
    const spec = this.spec(runtimeId);
    let parsedUrl: URL | undefined;
    try {
      parsedUrl = new URL(source.url);
    } catch {
      parsedUrl = undefined;
    }
    if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
      throw new EnvError(ErrorCode.valueInvalid, "source URL must use http or https");
    }
    if (!isSourceFormat(source.format)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `unsupported source format: ${String(source.format)}; expected ${SOURCE_FORMATS.join(", ")}`,
      );
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(source.id)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        "source id must be 1-64 letters, digits, dots, underscores or dashes",
      );
    }
    const priority = source.priority ?? 0;
    if (!Number.isFinite(priority)) {
      throw new EnvError(ErrorCode.valueInvalid, "source priority must be a finite number");
    }
    const checksumPolicy = source.checksumPolicy ?? "inherit";
    if (!["inherit", "off", "warn", "require"].includes(checksumPolicy)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `unsupported checksum policy: ${String(checksumPolicy)}; expected inherit, off, warn or require`,
      );
    }
    if (spec.sources.some((item) => item.id === source.id)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `source ${source.id} is built into ${runtimeId}; override it in Config`,
      );
    }
    if (source.signature || source.indexSignature) {
      if ((source.signature?.format ?? "raw") === "manifest") {
        throw new EnvError(
          ErrorCode.valueInvalid,
          "manifest signature format is only supported for indexSignature",
        );
      }
      for (const signature of [source.signature, source.indexSignature]) {
        if (!signature) continue;
        if (!SOURCE_SIGNATURE_ALGORITHMS.includes(signature.algorithm)) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `unsupported signature algorithm: ${String(signature.algorithm)}`,
          );
        }
        const format = signature.format ?? "raw";
        if (!(SOURCE_SIGNATURE_FORMATS as readonly string[]).includes(format)) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `unsupported signature format: ${String(format)}`,
          );
        }
        if (signature.algorithm === "gpg") {
          if (signature !== source.signature) {
            throw new EnvError(
              ErrorCode.valueInvalid,
              "gpg signatures are only supported for archive signatures, not indexSignature",
            );
          }
          if (format !== "raw") {
            throw new EnvError(ErrorCode.valueInvalid, "gpg signatures must use the raw format");
          }
          if (signature.threshold !== undefined && signature.threshold > 1) {
            throw new EnvError(
              ErrorCode.valueInvalid,
              "gpg signatures do not support a threshold above 1",
            );
          }
          if (!signature.gpgKeyring?.trim()) {
            throw new EnvError(ErrorCode.signatureInvalid, "gpg signature requires a gpgKeyring");
          }
          signatureUrlFor(signature, "https://example.test/archive");
          continue;
        }
        if (signature.maxValidityMs !== undefined) {
          if (signature !== source.indexSignature || format !== "manifest") {
            throw new EnvError(
              ErrorCode.valueInvalid,
              "maxValidityMs is only valid for a manifest index signature",
            );
          }
          if (!Number.isSafeInteger(signature.maxValidityMs) || signature.maxValidityMs < 0) {
            throw new EnvError(
              ErrorCode.valueInvalid,
              "maxValidityMs must be a non-negative safe integer",
            );
          }
        }
        const threshold = signature.threshold ?? 1;
        if (!Number.isInteger(threshold) || threshold < 1 || threshold > MAX_SIGNATURE_KEYS) {
          throw new EnvError(
            ErrorCode.signatureInvalid,
            `threshold must be an integer between 1 and ${MAX_SIGNATURE_KEYS}`,
          );
        }
        if (threshold > 1 && format !== "raw") {
          throw new EnvError(
            ErrorCode.signatureInvalid,
            "threshold above 1 is only valid for raw Ed25519 signatures",
          );
        }
        // Key material and keyring structure keep the established
        // E_SIGNATURE_INVALID contract: a bad trust root is a signature
        // configuration error, not a generic value error.
        const parsedKeys = signatureKeyList(signature);
        if (parsedKeys.every((key) => key.revoked)) {
          throw new EnvError(ErrorCode.signatureInvalid, "all signature keys are revoked");
        }
        if (threshold > parsedKeys.length) {
          throw new EnvError(
            ErrorCode.signatureInvalid,
            `threshold ${threshold} exceeds the ${parsedKeys.length} configured keys`,
          );
        }
        signatureUrlFor(signature, "https://example.test/archive");
      }
    }
    const next = {
      ...source,
      priority,
      checksumPolicy,
      ...(source.signature
        ? { signature: { ...source.signature, format: source.signature.format ?? "raw" } }
        : {}),
      ...(source.indexSignature
        ? {
            indexSignature: {
              ...source.indexSignature,
              format: source.indexSignature.format ?? "raw",
            },
          }
        : {}),
    };
    const userSources = this.doc.sources[runtimeId] ?? [];
    // Re-adding the same id updates the user source instead of duplicating it.
    this.doc.sources[runtimeId] = [...userSources.filter((item) => item.id !== source.id), next];
    await this.saveDoc();
    this.invalidateIndexes(runtimeId);
    this.emit("runtime/source-added", { runtimeId, source: next });
    return next;
  }

  /** Remove one user-added source; built-in sources must be changed in Config. */
  async removeSource(
    runtimeId: string,
    sourceId: string,
  ): Promise<{ runtimeId: string; sourceId: string; removed: boolean }> {
    await this.loaded;
    const spec = this.spec(runtimeId);
    if (spec.sources.some((item) => item.id === sourceId)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `source ${sourceId} is built into ${runtimeId}; change it in Config`,
      );
    }
    const current = this.doc.sources[runtimeId] ?? [];
    const next = current.filter((item) => item.id !== sourceId);
    if (next.length === current.length) {
      throw new EnvError(ErrorCode.valueInvalid, `source ${sourceId} not found for ${runtimeId}`);
    }
    if (next.length > 0) this.doc.sources[runtimeId] = next;
    else delete this.doc.sources[runtimeId];
    this.forgetIndexSequences(runtimeId, sourceId);
    await this.saveDoc();
    this.invalidateIndexes(runtimeId);
    this.emit("runtime/source-removed", { runtimeId, sourceId });
    return { runtimeId, sourceId, removed: true };
  }

  /**
   * Probe every source of one runtime and record each successful index
   * round-trip latency (EMA) for the latency-aware source score.
   */
  async testSources(runtimeId: string, sourceId?: string): Promise<SourceProbe[]> {
    await this.loaded;
    const spec = this.spec(runtimeId);
    const sources = this.sourcesFor(spec).filter((item) => !sourceId || item.id === sourceId);
    const rows: SourceProbe[] = [];
    for (const source of sources) {
      const key = this.sourceKey(runtimeId, source);
      try {
        const started = Date.now();
        const entries = await this.indexFor(runtimeId, source, undefined, true);
        const sample = Math.max(1, Date.now() - started);
        const health = this.sourceHealth.get(key) ?? { ok: true, at: Date.now() };
        // A stale or failed record can stay behind when a caller short-circuits
        // indexFor; only a fresh successful probe earns a latency sample.
        const latencyMs = health.ok && !health.stale ? this.nextLatency(key, sample) : undefined;
        if (latencyMs !== undefined) this.sourceHealth.set(key, { ...health, latencyMs });
        rows.push({
          id: source.id,
          ok: health.ok,
          count: entries.length,
          ...(latencyMs !== undefined ? { latencyMs } : {}),
          ...(health.error ? { error: health.error } : {}),
          ...(health.stale ? { stale: true } : {}),
        });
      } catch (error) {
        rows.push({ id: source.id, ok: false, count: 0, error: (error as Error).message });
      }
    }
    return rows;
  }

  private core(): EnvService {
    const core = (this.ctx as unknown as { envCore?: EnvService }).envCore;
    if (!core) throw new EnvError(ErrorCode.stateInconsistent, "envCore service is not available");
    return core;
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }

  private emit(name: string, payload: unknown): void {
    try {
      (this.ctx as unknown as { emit?: (name: string, payload: unknown) => void }).emit?.(
        name,
        payload,
      );
    } catch {
      // Events are advisory.
    }
  }
}
