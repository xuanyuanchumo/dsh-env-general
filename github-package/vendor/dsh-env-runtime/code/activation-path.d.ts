import type { AdapterId, RuntimeSpec } from "./types.js";
/** Executable subdirectory of one runtime on this platform. */
export declare function exeSubdir(spec: RuntimeSpec, kind: AdapterId): string;
/**
 * Managed PATH segments of every runtime: the literal home, the executable
 * directory and every rendered reference (primary plus secondary segments
 * such as CARGO_HOME/bin). Callers expand these against the activation env.
 */
export declare function managedSegments(specs: readonly RuntimeSpec[], managed: Record<string, string>, env: Record<string, string | undefined>): string[];
/** Expanded secondary segments (Rust cargo bin, Python Scripts) per family. */
export declare function companionSegments(specs: readonly RuntimeSpec[], managed: Record<string, string>, env: Record<string, string | undefined>): Record<string, string[]>;
/**
 * Environment used to expand PATH references: process env first, then every
 * managed home as a fallback, then the authoritative scope view, then adapter
 * extras and the activation home. The scope wins over stale ledger homes so
 * `%VAR%\bin` expands to the value the user actually has.
 */
export declare function activationEnv(specs: readonly RuntimeSpec[], values: Record<string, {
    value?: string;
} | undefined>, managed: Record<string, string>, spec: RuntimeSpec, home: string, extra: Record<string, string>): Record<string, string | undefined>;
/** Drop managed/duplicate entries, then prepend every new segment in order. */
export declare function composePath(current: string, next: readonly string[], own: readonly string[], env: Record<string, string | undefined>): string;
/**
 * Keep package-manager shims ahead of the Node segment and keep ordinary
 * runtimes behind higher-priority managed segments. Unmanaged PATH entries
 * always stay after the managed block.
 */
export declare function orderPath(specs: readonly RuntimeSpec[], current: string, spec: RuntimeSpec, managed: Record<string, string>, env: Record<string, string | undefined>): string;
