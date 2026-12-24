import { join } from "node:path";
import Schema from "@deepseek-ai/schemastery";
import { defaultDataDir } from "dsh-env-core";
import {
  SOURCE_FORMATS,
  SOURCE_SIGNATURE_ALGORITHMS,
  SOURCE_SIGNATURE_FORMATS,
  type RuntimeDoc,
  type RuntimeEnvVar,
  type RuntimeLauncher,
  type RuntimeSpec,
  type SourceSignatureKey,
  type SourceSignatureSpec,
  type SourceSpec,
} from "./types.js";
import type { RuntimeJobView } from "./jobs.js";
import type { VersionPin } from "./version-files.js";
import { EXE, WINDOWS } from "./platform.js";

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

export function defaultRuntimes(dataDir?: string): RuntimeSpec[] {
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

/** Configuration half of the runtime document; job history has its own merge. */
export type RuntimeConfig = Omit<RuntimeDoc, "jobs">;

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
export function configOf(doc: RuntimeDoc): RuntimeConfig {
  const copy: Record<string, unknown> = { ...doc };
  delete copy.jobs;
  return JSON.parse(JSON.stringify(copy)) as RuntimeConfig;
}

/** Fingerprint everything except the mergeable job history. */
export function configFingerprint(doc: RuntimeDoc): string {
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
export function mergeConfig(
  base: RuntimeConfig,
  memory: RuntimeConfig,
  disk: RuntimeConfig,
  choices?: ConfigConflictChoices,
): { value: RuntimeConfig; conflicts: ConfigConflictField[] } {
  const conflicts: ConfigConflictField[] = [];
  const value = mergeConfigValue(base, memory, disk, "", conflicts, choices) as RuntimeConfig;
  return { value, conflicts };
}

/** Pick the more advanced record when merging job history from two processes. */
export function preferredJob(left: RuntimeJobView, right: RuntimeJobView): RuntimeJobView {
  const leftRunning = left.status === "running";
  const rightRunning = right.status === "running";
  if (leftRunning !== rightRunning) return leftRunning ? right : left;
  return (right.finishedAt ?? 0) > (left.finishedAt ?? 0) ? right : left;
}
