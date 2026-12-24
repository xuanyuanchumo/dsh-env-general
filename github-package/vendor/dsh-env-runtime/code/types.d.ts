/** Runtime manager types. */
import type { ApplyResult } from "dsh-env-core";
import type { SourceSpec, SourceView } from "./types-source.js";
/** Version managers that can own an installed runtime. */
export declare const ADAPTER_IDS: readonly ["native", "nvm", "fnm", "volta", "sdkman", "pyenv", "pyenv-win", "gvm", "rustup"];
export type AdapterId = (typeof ADAPTER_IDS)[number];
/** Configured adapter, including the auto-detect selector. */
export declare const ADAPTER_KINDS: readonly ["auto", "native", "nvm", "fnm", "volta", "sdkman", "pyenv", "pyenv-win", "gvm", "rustup"];
export type AdapterKind = (typeof ADAPTER_KINDS)[number];
/** Index formats understood by the resolver. */
export interface RuntimeEnvVar {
    key: string;
    value: string;
}
/** One command shim created after a package-manager archive is extracted. */
export interface RuntimeLauncher {
    /** Command name exposed on PATH, for example `npm` or `pnpx`. */
    name: string;
    /** Script path relative to the version root. */
    script: string;
}
/** One managed runtime family. */
export interface RuntimeSpec {
    id: string;
    displayName: string;
    /** Version manager that owns installs; auto prefers nvm, pyenv or rustup. */
    adapter?: AdapterKind;
    /** Variable that points at the version root, for example NODE_HOME. */
    envKey: string;
    /** Primary directory that receives `<version>` subdirectories. */
    root: string;
    /**
     * Additional directories that already hold version directories. The panel
     * scans them read-only, so versions installed by an IDE or a vendor stay
     * visible and can be activated without moving them into the primary root.
     */
    installRoots?: string[];
    /** Subdirectory that contains executables, empty when the root does. */
    binSubdir: string;
    /** Executable used for version detection. */
    exe: string;
    /** Arguments that print a version. */
    versionArgs: string[];
    sources: SourceSpec[];
    /**
     * Extra variables written on activation in addition to the home variable, for
     * example GOROOT for Go or M2_HOME for Maven. Values support `{home}` and
     * `{version}`; adapter-owned variables override entries with the same key.
     */
    env?: RuntimeEnvVar[];
    /**
     * PATH segment template written by `runtime_use`. Defaults to the variable
     * reference `<envKey>` plus the executable subdirectory, for example
     * `%JAVA_HOME%\bin` on Windows and `$JAVA_HOME/bin` elsewhere.
     * Tokens: `{env}` (variable reference), `{home}` (same reference), `{bin}`.
     */
    pathTemplate?: string;
    /**
     * Additional or replacement PATH segments for runtimes with more than one
     * executable directory (Rust toolchain `bin` plus `CARGO_HOME/bin`, Python
     * root plus `Scripts`). Templates accept `{env}`, `{home}`, `{bin}` and
     * `{env:NAME}` for another variable. The first entry is the primary segment
     * that version verification expects at the head of PATH; empty entries are
     * ignored and non-existent secondary directories are skipped with a warning.
     */
    pathSegments?: string[];
    /**
     * Ordering weight for managed PATH segments. Higher values stay ahead of
     * lower values, so package-manager shims can sit before the Node segment
     * even when Node is activated later. Defaults to 0.
     */
    pathPriority?: number;
    /**
     * Command shims created after extracting a package-manager archive. npm and
     * pnpm tarballs carry JavaScript entry points rather than ready-to-run
     * binaries; the installer writes the platform launchers.
     */
    launchers?: RuntimeLauncher[];
    /** Hide the console window while running the version command; default true. */
    probeHidden?: boolean;
    /**
     * Probe the executable when a directory name is not full semver, then fall
     * back to the family-aware name parser. Defaults to false so large custom
     * roots never spawn one process per unknown folder.
     */
    probeUnknown?: boolean;
}
/** One runtime family with live adapter and install state. */
export interface RuntimeView extends RuntimeSpec {
    adapter: AdapterId;
    /** Effective install root, which may belong to nvm, pyenv or rustup. */
    root: string;
    /**
     * Root used by the plugin's built-in installer and download fallback. It is
     * always the native spec root (including any built-in root override) and can
     * differ from `root` when an external version manager owns the active root.
     */
    nativeRoot?: string;
    /** Root owned by the resolved external adapter; absent for the native adapter. */
    adapterRoot?: string;
    /**
     * Versions located under `nativeRoot`. When an external adapter is active
     * these are built-in fallback copies and may differ from `installed`, which
     * also merges versions owned by the external manager.
     */
    nativeInstalled?: string[];
    /** Configured adapter setting before auto-detection (for example `auto` or `native`). */
    adapterSetting?: AdapterKind;
    /** Built-in default adapter setting, used to explain resets in the panel. */
    defaultAdapter?: AdapterKind;
    /** Persisted adapter override, when one is set. */
    adapterOverride?: AdapterKind;
    /** Built-in default install root before overrides. */
    defaultRoot?: string;
    /** Persisted built-in override, when one is set. */
    rootOverride?: string;
    /** Built-in default home environment variable before overrides. */
    defaultEnvKey?: string;
    /** Persisted home environment variable override, when one is set. */
    envKeyOverride?: string;
    /** User-added additional roots, eligible for removal from the panel. */
    extraRoots?: string[];
    installed: string[];
    active?: string;
    /** Version that a scope may not switch away from without force. */
    locked?: string;
    /** Whether this family is part of the user-selected environment. */
    selected: boolean;
    /** True when the family was registered through runtime_add rather than Config. */
    custom?: boolean;
    /** Built-in plus user-added version indexes, in probe order. */
    sources: SourceView[];
}
/** One version row. */
export interface VersionInfo {
    version: string;
    display: string;
    url?: string;
    sha256?: string;
    /** npm registry SRI digest in hexadecimal form. */
    sha512?: string;
    size?: number;
    /** Index that provided this remote row. */
    sourceId?: string;
    /** Node-style LTS codename, or a boolean when the index only exposes a flag. */
    lts?: string | boolean;
    /** Optional release channel exposed by the source. */
    channel?: string;
    installed: boolean;
    /** Directory of the installed copy. */
    path?: string;
    /** True when the copy lives outside the primary install root. */
    external?: boolean;
    /** True when this version is active in at least one known scope. */
    active: boolean;
}
/**
 * Result of listing versions for one runtime family. The root metadata lets
 * the UI explain where an install will be written before it starts, including
 * the built-in fallback root used when an external manager fails.
 */
export interface RuntimeVersionsResult {
    versions: VersionInfo[];
    warning?: string;
    adapter?: AdapterId;
    /** Effective root of the resolved adapter. */
    root?: string;
    /** Built-in installer/download-fallback root. */
    nativeRoot?: string;
    /** External adapter root; absent for the native adapter. */
    adapterRoot?: string;
    /** Versions currently located under `nativeRoot`. */
    nativeInstalled?: string[];
}
/** Update check state of one runtime family. */
export type UpdateStatus = "update" | "current" | "available" | "unavailable";
/** One row of a batch update check. */
export interface UpdateCheck {
    runtimeId: string;
    displayName: string;
    /** `update` means a newer version exists, `available` means none is installed yet. */
    status: UpdateStatus;
    /** Active version in a known scope, or the newest installed version. */
    current?: string;
    currentSource: "active" | "installed" | "none";
    /** Newest version visible in the configured indexes. */
    latest?: string;
    /** Newest version in the same major as `current`; equals current when none is newer. */
    latestSameMajor?: string;
    /** Newest version in a later major, when one exists. */
    nextMajor?: string;
    /** True when the newest version is already on disk. */
    latestInstalled?: boolean;
    warning?: string;
}
/** Result of checking every runtime for newer versions. */
export interface UpdateReport {
    checkedAt: string;
    runtimes: UpdateCheck[];
    warnings: string[];
}
/** Activation result after switching to a version. */
export interface UseResult extends ApplyResult {
    verified: boolean;
    reported?: string;
    warnings: string[];
    planId?: string;
    dryRun?: boolean;
}
/** Result of a same-major update preview or application. */
export interface UpdateResult {
    runtimeId: string;
    scope: string;
    status: "current" | "major-available" | "preview" | "updated" | "unavailable";
    current?: string;
    /** Newest version in the current major, including the current version. */
    latest?: string;
    /** Newest version in a later major, when one exists. */
    nextMajor?: string;
    /** Chosen same-major target; omitted for current, major-available and unavailable. */
    target?: string;
    /** True when the target is already installed. */
    installed?: boolean;
    activation?: UseResult;
    warning?: string;
}
/** Result of an install. */
export interface InstallResult {
    runtimeId: string;
    version: string;
    path: string;
    bytes: number;
    source: string;
}
/** Result of a source probe. */
export interface SourceProbe {
    id: string;
    ok: boolean;
    count: number;
    /** Index round-trip latency measured by this probe, in milliseconds. */
    latencyMs?: number;
    error?: string;
    /** Failed refresh, cached rows still available. */
    stale?: boolean;
}
/** PATH scopes a probe may read. `process` is the inherited environment. */
export type PathScope = "process" | "user" | "sys";
/** Where a discovered version came from. */
export type ScanOrigin = "root" | "manual" | "path";
/** Manual selection kept in `runtime.json`. */
export interface PathScanSettings {
    /** PATH scopes the user chose to inspect. */
    sources: PathScope[];
    /** Extra directories the user added by hand. */
    roots: string[];
    /** Run each binary to read its real version. */
    verify: boolean;
}
/** One version row found by a scan. */
export interface RuntimeScanRow {
    version: string;
    display: string;
    /** Directory of the installation, or the directory holding the binary. */
    path: string;
    origins: ScanOrigin[];
    /** True when the version came from the binary itself. */
    verified: boolean;
    /** Version reported by the executable. */
    reported?: string;
    /** False when the reported version disagrees with the folder name. */
    matches?: boolean;
    /** Index of the PATH segment this row was found in. */
    pathIndex?: number;
    active: boolean;
    error?: string;
}
/** Merged result of root, manual and PATH scans. */
export interface RuntimeScan {
    runtimeId: string;
    /** Directory that currently wins on PATH. */
    activePath?: string;
    activeVersion?: string;
    /** Registered install root. */
    root: string;
    rows: RuntimeScanRow[];
    conflicts: Array<{
        runtimeId: string;
        segments: number[];
        versions: string[];
        message: string;
        autoFixable: boolean;
    }>;
    warnings: string[];
}
/** Which directory an id resolves to on PATH. */
export interface PathResolution {
    runtimeId: string;
    dir?: string;
    exePath?: string;
    version?: string;
    /** True when the version came from running the binary. */
    verified: boolean;
    source?: "path" | "env";
    segmentIndex?: number;
    warnings: string[];
}
/** One runtime version recorded as installed by this service. */
export interface RuntimeInstallRecord {
    /** Source that supplied the archive. */
    sourceId: string;
    /** Adapter used for the install. */
    adapter: AdapterId;
    /** Archive URL used for the install. */
    url: string;
    sha256?: string;
    sha512?: string;
    installedAt: string;
}
export * from "./types-source.js";
export * from "./types-lock.js";
