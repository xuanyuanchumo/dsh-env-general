import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm, stat, writeFile, rename } from "node:fs/promises";
import { join, dirname, resolve as resolvePath } from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import {
  EnvError,
  ErrorCode,
  defaultDataDir,
  keyId,
  reconcilePath,
  type ApplyResult,
  type EnvService,
} from "dsh-env-core";
import { syncSystemScope, type ScopeChange, type SystemTarget } from "dsh-env-system";
import { download, extractArchive } from "./download.js";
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
import { fetchIndex, type IndexEntry } from "./sources.js";
import { RuntimeJobs, type RuntimeJobView } from "./jobs.js";
import type {
  AdapterId,
  InstallResult,
  RuntimeDoc,
  RuntimeSpec,
  RuntimeView,
  SourceProbe,
  SourceSpec,
  VersionInfo,
} from "./types.js";
import { compareVersions, parseVersion, sortVersions } from "./versions.js";

const execFileAsync = promisify(execFile);

const WINDOWS = process.platform === "win32";
const EXE = WINDOWS ? ".exe" : "";

/** Plugin configuration. */
export interface Config {
  runtimes: RuntimeSpec[];
  defaultMirror: "official" | "custom";
  offline: boolean;
  dataDir?: string;
  downloadTimeoutMs: number;
  indexTimeoutMs: number;
}

function defaultRuntimes(): RuntimeSpec[] {
  const home = defaultDataDir();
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
      envKey: "DSH_NODE_HOME",
      root: join(home, "runtimes", "node"),
      binSubdir: "",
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
      id: "python",
      displayName: "Python",
      adapter: "auto",
      envKey: "DSH_PYTHON_HOME",
      root: join(home, "runtimes", "python"),
      binSubdir: "",
      exe: WINDOWS ? "python.exe" : "bin/python3",
      versionArgs: ["--version"],
      sources: [],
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
      id: "go",
      displayName: "Go",
      adapter: "auto",
      envKey: "DSH_GO_HOME",
      root: join(home, "runtimes", "go"),
      binSubdir: "bin",
      exe: `go${EXE}`,
      versionArgs: ["version"],
      sources: [
        { id: "go-official", kind: "official", url: "https://go.dev/dl/?mode=json", format: "go" },
      ],
    },
    {
      id: "rust",
      displayName: "Rust",
      adapter: "auto",
      envKey: "DSH_RUST_HOME",
      root: join(home, "runtimes", "rust"),
      binSubdir: "bin",
      exe: `rustc${EXE}`,
      versionArgs: ["--version"],
      sources: [],
    },
  ];
}

const SourceSchema: Schema<SourceSpec> = Schema.object({
  id: Schema.string().required(),
  kind: Schema.union(["official", "custom", "mirror"]).default("custom"),
  url: Schema.string().required(),
  format: Schema.union(["node", "go", "json", "text", "adoptium", "maven"]).default("json"),
});

const RuntimeSchema: Schema<RuntimeSpec> = Schema.object({
  id: Schema.string().required(),
  displayName: Schema.string().required(),
  adapter: Schema.union(["native", "auto", "nvm", "sdkman", "pyenv", "gvm", "rustup"]).default(
    "auto",
  ),
  envKey: Schema.string().required(),
  root: Schema.string().required(),
  binSubdir: Schema.string().default(""),
  exe: Schema.string().required(),
  versionArgs: Schema.array(Schema.string()).default(["--version"]),
  sources: Schema.array(SourceSchema).default([]),
});

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  runtimes: Schema.array(RuntimeSchema).default(defaultRuntimes()),
  defaultMirror: Schema.union(["official", "custom"]).default("official"),
  offline: Schema.boolean().default(false),
  dataDir: Schema.string(),
  downloadTimeoutMs: Schema.natural().default(180_000),
  indexTimeoutMs: Schema.natural().default(30_000),
});

/** Runtime version manager exposed as `ctx.envRuntime`. */
export class EnvRuntimeService extends Service {
  readonly config: Config;
  private doc: RuntimeDoc = { version: 1, sources: {}, locks: {} };
  private readonly docPath: string;
  private readonly loaded: Promise<void>;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly adapterCache = new Map<string, Promise<AdapterId>>();
  private readonly rootCache = new Map<string, Promise<string>>();
  private readonly jobs = new RuntimeJobs();

  constructor(ctx: Context, config: Config) {
    super(ctx, "envRuntime");
    this.config = config;
    this.docPath = join(config.dataDir ?? defaultDataDir(), "runtime.json");
    this.loaded = this.loadDoc();
  }

  private async loadDoc(): Promise<void> {
    try {
      const text = await readFile(this.docPath, "utf8");
      const parsed = JSON.parse(text) as RuntimeDoc;
      if (parsed && parsed.version === 1 && parsed.sources) {
        this.doc = { ...parsed, locks: parsed.locks ?? {} };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private async saveDoc(): Promise<void> {
    await mkdir(dirname(this.docPath), { recursive: true });
    const tmp = `${this.docPath}.tmp-${randomUUID().slice(0, 8)}`;
    await writeFile(tmp, JSON.stringify(this.doc, null, 2), { mode: 0o600 });
    await rename(tmp, this.docPath);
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

  private preferredAdapter(spec: RuntimeSpec): AdapterId {
    if (spec.id === "node") return "nvm";
    if (spec.id === "java") return "sdkman";
    if (spec.id === "python") return "pyenv";
    if (spec.id === "go") return "gvm";
    if (spec.id === "rust") return "rustup";
    return "native";
  }

  /** Concrete adapter for one runtime, resolving `auto` by probing the host. */
  async adapter(spec: RuntimeSpec): Promise<AdapterId> {
    const configured = spec.adapter ?? "auto";
    if (configured !== "auto") return configured;
    const cached = this.adapterCache.get(spec.id);
    if (cached) return cached;
    const resolved = (async (): Promise<AdapterId> => {
      const preferred = this.preferredAdapter(spec);
      if (preferred === "native") return "native";
      return (await adapterAvailable(preferred, this.runCommand)) ? preferred : "native";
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
    for (const spec of this.allSpecs()) {
      const installed = await this.installedVersions(spec);
      const adapter = await this.adapter(spec);
      rows.push({
        ...spec,
        adapter,
        root: await this.root(spec),
        installed,
        active: await this.active(spec),
        locked: this.doc.locks?.[spec.id],
        selected: this.isSelected(spec.id),
      });
    }
    return rows;
  }

  private allSpecs(): RuntimeSpec[] {
    return [...this.config.runtimes, ...(this.doc.custom ?? [])];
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
    return found;
  }

  /** Add or replace a user-defined runtime family without editing plugin code. */
  async addRuntime(spec: RuntimeSpec): Promise<RuntimeView> {
    await this.loaded;
    if (!spec.id || !/^[a-z][a-z0-9_-]*$/u.test(spec.id)) {
      throw new EnvError(ErrorCode.valueInvalid, `invalid runtime id: ${spec.id}`);
    }
    if (this.config.runtimes.some((item) => item.id === spec.id)) {
      throw new EnvError(ErrorCode.valueInvalid, `${spec.id} is a built-in runtime`);
    }
    if (!spec.envKey || !spec.root || !spec.exe) {
      throw new EnvError(ErrorCode.valueInvalid, "envKey, root and exe are required");
    }
    if (!Array.isArray(spec.versionArgs) || spec.versionArgs.length === 0) {
      throw new EnvError(ErrorCode.valueInvalid, "versionArgs must not be empty");
    }
    this.doc.custom = [...(this.doc.custom ?? []).filter((item) => item.id !== spec.id), spec];
    await this.saveDoc();
    return {
      ...spec,
      adapter: await this.adapter(spec),
      root: await this.root(spec),
      installed: await this.installedVersions(spec),
      active: await this.active(spec),
      locked: this.doc.locks?.[spec.id],
      selected: this.isSelected(spec.id),
    };
  }

  private sourcesFor(spec: RuntimeSpec): SourceSpec[] {
    return [...spec.sources, ...(this.doc.sources[spec.id] ?? [])];
  }

  /** Configured plus user-added sources of one runtime. */
  async sources(runtimeId: string): Promise<SourceSpec[]> {
    await this.loaded;
    return this.sourcesFor(this.spec(runtimeId));
  }

  /** Installed versions found through the resolved adapter. */
  async installedVersions(spec: RuntimeSpec): Promise<string[]> {
    const kind = await this.adapter(spec);
    if (kind !== "native") {
      try {
        const versions = await adapterInstalled(kind, this.runCommand);
        return versions.sort((a, b) => compareVersions(b, a));
      } catch {
        return [];
      }
    }
    let entries: string[];
    try {
      entries = await readdir(spec.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return entries
      .map((entry) => parseVersion(entry))
      .filter((version): version is string => version !== undefined)
      .sort((a, b) => compareVersions(b, a));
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
    const kind = await this.adapter(spec);
    if (kind === "native") return join(spec.root, version);
    return adapterVersionPath(kind, version, this.runCommand);
  }

  /** Executable path of one installed version. */
  async binaryPath(spec: RuntimeSpec, version: string): Promise<string> {
    const kind = await this.adapter(spec);
    const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
    return join(await this.versionPath(spec, version), binSubdir, spec.exe);
  }

  /** Active version recorded in a scope ledger, if any. */
  async active(spec: RuntimeSpec): Promise<string | undefined> {
    const core = this.core();
    for (const scope of ["project", "session", "profile", "dshGlobal", "user"]) {
      try {
        const ledger = await core.ledger(scope);
        const managed = ledger.managed[spec.id];
        if (managed) {
          const base = managed.split(/[\\/]/).filter(Boolean).pop() ?? managed;
          return parseVersion(base) ?? base;
        }
      } catch {
        // Unknown scopes are normal in a fresh project.
      }
    }
    return undefined;
  }

  /** Merge installed versions with remote index rows. */
  async versions(
    id: string,
    options: { prerelease?: boolean } = {},
  ): Promise<{ versions: VersionInfo[]; warning?: string }> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const installed = new Set(await this.installedVersions(spec));
    const active = await this.active(spec);
    const rows = new Map<string, VersionInfo>();
    for (const version of installed) {
      rows.set(version, {
        version,
        display: version.includes(".") ? `v${version}` : version,
        installed: true,
        path: await this.versionPath(spec, version),
        active: active === version,
      });
    }
    let warning: string | undefined;
    if (!this.config.offline) {
      if (kind === "pyenv" || kind === "rustup" || kind === "sdkman" || kind === "gvm") {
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
          const results = await Promise.allSettled(
            sources.map((source) => fetchIndex(source, this.config.indexTimeoutMs)),
          );
          for (const [index, result] of results.entries()) {
            if (result.status === "rejected") {
              warning ??= (result.reason as Error).message;
              continue;
            }
            for (const entry of result.value) {
              const existing = rows.get(entry.version);
              rows.set(entry.version, {
                version: entry.version,
                display: `v${entry.version}`,
                url: entry.url,
                sha256: entry.sha256,
                size: entry.size,
                installed: existing?.installed ?? false,
                path: existing?.path,
                active: active === entry.version,
                sourceId: sources[index]?.id,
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
    return { versions: sortVersions(rowsOut), warning };
  }

  private lock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.locks.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  /** Install one version through its adapter. */
  async install(
    id: string,
    version: string,
    sourceId?: string,
    signal?: AbortSignal,
    onProgress?: (line: string) => void,
  ): Promise<InstallResult> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const requested = kind === "native" ? parseVersion(version) : version.trim();
    if (!requested || !isSafeVersion(requested)) {
      throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
    }
    return this.lock(`${id}@${requested}`, async () => {
      const installed = await this.installedVersions(spec);
      const canonical =
        installed.find((item) => item === requested) ??
        installed.find((item) => item.startsWith(`${requested}.`)) ??
        installed.find((item) => item.startsWith(`${requested}-`));
      const already = canonical ?? requested;
      const existing =
        kind === "native"
          ? join(spec.root, requested)
          : await adapterVersionPath(kind, already, this.runCommand);
      if (await this.exists(existing)) {
        return {
          runtimeId: id,
          version: already,
          path: existing,
          bytes: 0,
          source: "installed",
        };
      }
      if (this.config.offline) throw new EnvError(ErrorCode.network, "offline mode is enabled");
      if (kind !== "native") {
        onProgress?.(`通过 ${kind} 安装 ${requested}`);
        const result = await adapterInstall(kind, requested, this.runCommand, {
          timeoutMs: this.config.downloadTimeoutMs,
          signal,
        });
        const resolved = await this.canonicalVersion(spec, requested);
        const binary = await this.binaryPath(spec, resolved);
        if (!(await this.exists(binary))) {
          throw new EnvError(
            ErrorCode.verifyFailed,
            `${kind} reported ${requested} but ${binary} is missing`,
          );
        }
        this.emit("runtime/installed", { runtimeId: id, version: resolved, path: result.path });
        return {
          runtimeId: id,
          version: resolved,
          path: result.path,
          bytes: 0,
          source: result.source,
        };
      }
      const sources = this.sourcesFor(spec);
      const candidates = sourceId ? sources.filter((item) => item.id === sourceId) : sources;
      if (candidates.length === 0) {
        throw new EnvError(ErrorCode.versionNotFound, `no source configured for ${id}`);
      }
      let source = candidates[0]!;
      let entry: IndexEntry | undefined;
      onProgress?.("读取远端版本索引");
      for (const candidate of candidates) {
        const rows = await fetchIndex(candidate, this.config.indexTimeoutMs, signal);
        const hit = rows.find((item) => item.version === requested);
        if (hit) {
          source = candidate;
          entry = hit;
          break;
        }
      }
      if (!entry) {
        throw new EnvError(
          ErrorCode.versionNotFound,
          `${id} ${requested} is not in ${candidates.map((item) => item.id).join(", ")}`,
        );
      }
      const archiveName = entry.url.split("/").pop() ?? `runtime-${requested}`;
      const archive = join(spec.root, ".cache", archiveName);
      const bytes = await download(entry.url, archive, {
        timeoutMs: this.config.downloadTimeoutMs,
        signal,
        expectedSha256: entry.sha256,
        onProgress: (received, total) => {
          const percent = total ? ` ${Math.round((received / total) * 100)}%` : "";
          onProgress?.(`下载 ${archiveName}: ${(received / 1_048_576).toFixed(1)} MiB${percent}`);
        },
      });
      await mkdir(spec.root, { recursive: true });
      onProgress?.("解压归档");
      await extractArchive(archive, existing);
      onProgress?.("校验安装结果");
      await rm(archive, { force: true });
      const binary = await this.binaryPath(spec, requested);
      if (!(await this.exists(binary))) {
        await rm(existing, { recursive: true, force: true });
        throw new EnvError(
          ErrorCode.verifyFailed,
          `archive did not contain ${spec.binSubdir}/${spec.exe}`,
        );
      }
      this.emit("runtime/installed", { runtimeId: id, version: requested, path: existing });
      return { runtimeId: id, version: requested, path: existing, bytes, source: source.id };
    });
  }

  /** Start an install in the background and return a pollable job id. */
  installBackground(id: string, version: string, sourceId?: string): string {
    void this.loaded;
    this.spec(id);
    return this.jobs.start("install", `安装 ${id} ${version}`, (context) =>
      this.install(id, version, sourceId, context.signal, context.progress),
    );
  }

  /** Background jobs, newest first. */
  jobList(): RuntimeJobView[] {
    return this.jobs.list();
  }

  /** One background job projection. */
  jobGet(id: string): RuntimeJobView | undefined {
    return this.jobs.get(id);
  }

  /** Cancel one background job. */
  jobCancel(id: string, reason?: string): boolean {
    return this.jobs.cancel(id, reason);
  }

  /** Remove one installed version. */
  async remove(id: string, version: string): Promise<void> {
    await this.loaded;
    const spec = this.spec(id);
    const kind = await this.adapter(spec);
    const requested = kind === "native" ? parseVersion(version) : version.trim();
    if (!requested || !isSafeVersion(requested)) {
      throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
    }
    const normalized = await this.canonicalVersion(spec, requested);
    const target = await this.versionPath(spec, normalized);
    const root = resolvePath(await this.root(spec));
    if (!resolvePath(target).startsWith(root + (WINDOWS ? "\\" : "/"))) {
      throw new EnvError(ErrorCode.valueInvalid, `refusing to remove path outside ${root}`);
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
    if (kind === "native") {
      await rm(target, { recursive: true, force: true });
    } else {
      await adapterRemove(kind, normalized, this.runCommand, this.config.downloadTimeoutMs);
      if (await this.exists(target)) {
        throw new EnvError(ErrorCode.verifyFailed, `${id} ${normalized} is still present`);
      }
    }
    this.emit("runtime/removed", { runtimeId: id, version: normalized });
  }

  /** Point a scope at one installed version. */
  async use(
    id: string,
    version: string,
    scope: string,
    options: { force?: boolean } = {},
  ): Promise<ApplyResult> {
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
    const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
    const binDir = dirname(binary);
    const core = this.core();
    const resolved = await core.resolve(scope);
    const currentPath = resolved.values[keyId("PATH")]?.value ?? "";
    const ledger = await core.ledger(scope);
    const managedPaths = Object.values(ledger.managed).flatMap((previous) => [
      previous,
      join(previous, binSubdir),
    ]);
    const next = reconcilePath(currentPath, [binDir], managedPaths, "prepend");
    const extra = adapterEnvPatch(kind, normalized);
    const plan = await core.planBatch(
      scope,
      { PATH: next.value, [spec.envKey]: target, ...extra },
      { actor: "tool:runtime_use", managed: { [id]: target }, order: [id] },
    );
    const result = await core.apply(plan.id, "tool:runtime_use");
    const kindOfScope = scope.split(":", 1)[0];
    if (kindOfScope === "user" || kindOfScope === "sys") {
      const system = (
        this.ctx as unknown as { get?: (name: string) => SystemTarget | undefined }
      ).get?.("envSystem");
      if (system) {
        const raw = await core.rawEntries(scope);
        const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
        const changes: ScopeChange[] = ["PATH", spec.envKey, ...Object.keys(extra)].map((key) => {
          const entry = byKey.get(keyId(key));
          return entry ? { key: entry.key, value: entry.value } : { key };
        });
        await syncSystemScope(system, scope, changes);
      }
    }
    this.emit("runtime/activated", { runtimeId: id, version: normalized, scope, path: target });
    return result;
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
          windowsHide: true,
          timeout: 15_000,
        });
        const raw = `${stdout} ${stderr}`.trim();
        const detected = parseVersion(raw);
        if (detected) return { version: detected, path: binary, raw };
      } catch {
        // A broken install must not hide the remaining candidates.
      }
    }
    const fromEnv = process.env[spec.envKey];
    if (fromEnv) {
      const detected = parseVersion(fromEnv);
      if (detected) return { version: detected, path: fromEnv, raw: fromEnv };
    }
    return undefined;
  }

  /** Current version of a scope: ledger first, then the env key. */
  async current(id: string, scope: string): Promise<string | undefined> {
    const spec = this.spec(id);
    const core = this.core();
    const ledger = await core.ledger(scope);
    const managed = ledger.managed[id];
    if (managed) {
      const base = managed.split(/[\\/]/).filter(Boolean).pop() ?? managed;
      return parseVersion(base) ?? base;
    }
    const resolved = await core.resolve(scope);
    const value = resolved.values[keyId(spec.envKey)]?.value;
    return value ? (parseVersion(value) ?? value) : undefined;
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

  /** Add a custom source and persist it. */
  async addSource(runtimeId: string, source: SourceSpec): Promise<SourceSpec> {
    await this.loaded;
    const spec = this.spec(runtimeId);
    if (!/^https?:\/\//i.test(source.url)) {
      throw new EnvError(ErrorCode.valueInvalid, "source URL must use http or https");
    }
    const existing = [...this.sourcesFor(spec)];
    if (existing.some((item) => item.id === source.id)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `source ${source.id} already exists for ${runtimeId}`,
      );
    }
    const next = { ...source };
    this.doc.sources[runtimeId] = [...(this.doc.sources[runtimeId] ?? []), next];
    await this.saveDoc();
    return next;
  }

  /** Probe every source of one runtime. */
  async testSources(runtimeId: string, sourceId?: string): Promise<SourceProbe[]> {
    await this.loaded;
    const spec = this.spec(runtimeId);
    const sources = this.sourcesFor(spec).filter((item) => !sourceId || item.id === sourceId);
    const rows: SourceProbe[] = [];
    for (const source of sources) {
      try {
        const entries = await fetchIndex(source, this.config.indexTimeoutMs);
        rows.push({ id: source.id, ok: true, count: entries.length });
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
