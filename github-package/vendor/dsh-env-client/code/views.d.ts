import type { Context } from "@deepseek-ai/cordis";
import { type CoreFace, type SystemFace, type ToolRegistry } from "./faces.js";
interface ScopeEntries {
    id: string;
    entries: Array<{
        key: string;
        kind?: string;
        value?: string;
    }>;
}
/**
 * Build the merged view for the selected scope. Values are read through the core
 * service so inherited keys keep their source chain; secret values are masked
 * before they cross the HTTP boundary.
 */
export declare function buildEffectiveEntries(core: CoreFace | undefined, scope: string, lists: ScopeEntries[], warnings: string[]): Promise<Array<{
    key: string;
    value: string;
    kind: string;
    secret: boolean;
    masked: boolean;
    sources: string[];
    owned: boolean;
    ref?: boolean;
}>>;
/** One cached overview keyed by scope + mode. */
export interface OverviewCacheEntry {
    signature: string;
    data: Record<string, unknown>;
}
/** Build the first-paint payload consumed by the side panel. */
export declare function buildOverview(tools: ToolRegistry, requestedScope: string, core?: CoreFace, options?: {
    mode?: "full" | "summary";
    /** Zero-based row window of the selected scope's entries. */
    entriesOffset?: number;
    /** Maximum selected-scope entries in this response; defaults to the legacy 2000. */
    entriesLimit?: number;
    /** Zero-based window of the merged effective view. */
    effectiveOffset?: number;
    /** Maximum effective rows in this response; defaults to the legacy 2000. */
    effectiveLimit?: number;
    /** Set false to skip serializing the (potentially large) effective view. */
    includeEffective?: boolean;
    /** Optional per-route cache; reuses the body when scope revisions are unchanged. */
    cache?: Map<string, OverviewCacheEntry>;
    /** Panel session id; keeps two sessions from sharing one cached body. */
    session?: string;
    /**
     * Metadata stamp of `state.json`, `runtime.json` and the change marker.
     * Scope revisions cover env writes, but another host can change runtime
     * configuration, job history or the journal without touching them; the
     * stamp keeps the cached body from masking a cross-process change.
     */
    stamp?: string;
}): Promise<Record<string, unknown>>;
/** Build the PATH probe payload: saved selection plus the probed segments. */
export declare function buildPaths(tools: ToolRegistry, options?: {
    scope?: string;
    sources?: string[];
    verify?: boolean;
    runtimeId?: string;
}): Promise<Record<string, unknown>>;
/** Build the OS-domain inventory payload: domains, drift rows and warnings. */
export declare function buildOsView(tools: ToolRegistry, options?: {
    scope?: string;
    domains?: string[];
    /** Return only the values-free scan projection for the overview card. */
    statusOnly?: boolean;
    /** Force the tool read past the inventory cache. */
    refresh?: boolean;
    system?: SystemFace;
}): Promise<Record<string, unknown>>;
/**
 * Metadata stamp of the durable documents plus core's change marker. It
 * deliberately uses size and mtime, never content: the overview cache only
 * needs to notice that *some* writer changed a file, not what it holds.
 */
export declare function documentStamp(dataDir: string | undefined): Promise<string>;
/** Human-only machine-write status. The opt-in lives in the current process. */
export declare function buildMachineStatus(ctx: Context): Promise<Record<string, unknown>>;
export {};
