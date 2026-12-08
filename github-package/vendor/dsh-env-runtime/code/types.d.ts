/** Runtime manager types. */
/** Where a version list comes from. */
export type SourceKind = "official" | "custom" | "mirror";
/** Version managers that can own an installed runtime. */
export type AdapterId = "native" | "nvm" | "sdkman" | "pyenv" | "gvm" | "rustup";
/** Configured adapter, including the auto-detect selector. */
export type AdapterKind = AdapterId | "auto";
/** Index format understood by the resolver. */
export type SourceFormat = "node" | "go" | "json" | "text" | "adoptium" | "maven";
/** One version index. */
export interface SourceSpec {
    id: string;
    kind: SourceKind;
    url: string;
    format: SourceFormat;
}
/** One managed runtime family. */
export interface RuntimeSpec {
    id: string;
    displayName: string;
    /** Version manager that owns installs; auto prefers nvm, pyenv or rustup. */
    adapter?: AdapterKind;
    /** Variable that points at the version root, for example NODE_HOME. */
    envKey: string;
    /** Directory that holds `<version>` subdirectories. */
    root: string;
    /** Subdirectory that contains executables, empty when the root does. */
    binSubdir: string;
    /** Executable used for version detection. */
    exe: string;
    /** Arguments that print a version. */
    versionArgs: string[];
    sources: SourceSpec[];
}
/** One runtime family with live adapter and install state. */
export interface RuntimeView extends RuntimeSpec {
    adapter: AdapterId;
    /** Effective install root, which may belong to nvm, pyenv or rustup. */
    root: string;
    installed: string[];
    active?: string;
    /** Version that a scope may not switch away from without force. */
    locked?: string;
    /** Whether this family is part of the user-selected environment. */
    selected: boolean;
}
/** One version row. */
export interface VersionInfo {
    version: string;
    display: string;
    url?: string;
    sha256?: string;
    size?: number;
    /** Index that provided this remote row. */
    sourceId?: string;
    installed: boolean;
    /** Directory of the installed copy. */
    path?: string;
    /** True when this version is active in at least one known scope. */
    active: boolean;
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
    error?: string;
}
/** Persisted runtime document. */
export interface RuntimeDoc {
    version: 1;
    sources: Record<string, SourceSpec[]>;
    /** runtimeId -> pinned version. */
    locks?: Record<string, string>;
    /** User-selected runtime families; undefined means every configured family. */
    selected?: string[];
    /** User-added runtime families that need no code change. */
    custom?: RuntimeSpec[];
}
