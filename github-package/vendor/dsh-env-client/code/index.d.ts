import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { type CoreHealthView, type FailureAuditInput } from "dsh-env-core";
/** Plugin name used in logs. */
export declare const name = "dsh-env-client";
/** The panel needs the tool registry; the web server is optional for headless hosts. */
export declare const inject: string[];
/** Behaviour switches for the browser bridge. */
export interface Config {
    enabled: boolean;
    maxBodyBytes: number;
    timeoutMs: number;
    /** Cross-process metadata poll interval for the SSE feed. */
    eventPollMs?: number;
    /** Poll interval while the filesystem watcher is unavailable. */
    eventFallbackPollMs?: number;
    /** First watcher retry delay; doubles up to 5 minutes. */
    eventWatchRetryMs?: number;
    /** Set false on filesystems where `fs.watch` is unreliable or costly. */
    eventWatch?: boolean;
    /** Idle SSE keep-alive interval. */
    eventHeartbeatMs?: number;
    /** Default long-poll window for hosts without `EventSource`. */
    eventWaitMs?: number;
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
/** Effective JSON body limit for the panel bridge. */
export declare function panelBodyLimit(value: number | undefined): number;
/** Effective per-request abort timeout for the panel bridge. */
export declare function panelTimeoutMs(value: number | undefined): number;
/** Minimal structural face of one registered tool. */
export interface ToolFace {
    execute?: (args: unknown, exec: unknown) => Promise<unknown>;
}
/** Minimal structural face of the tools service. */
export interface ToolRegistry {
    get?: (name: string) => ToolFace | undefined;
}
/** Optional face of the core service used for a merged, read-only view. */
export interface CoreFace {
    /** Effective data directory, including the service default. */
    dataDir?: string;
    /** Public core config; older hosts expose only `config.dataDir`. */
    config?: {
        dataDir?: string;
    };
    resolve?: (scope: string, windows?: boolean) => Promise<{
        values: Record<string, {
            value: string;
            kind: string;
            secret: boolean;
            sources: string[];
        }>;
    }>;
    listScopes?: () => Promise<Array<{
        id: string;
        kind: string;
        readOnly?: boolean;
        origin?: string;
    }>>;
    /** Cheap first-paint count; avoids materialising every entry in summary mode. */
    count?: (scope: string) => Promise<{
        scope: string;
        revision: number;
        total: number;
    }>;
    machineWriteEnabled?: () => boolean;
    machineWriteAllowed?: () => boolean;
    setMachineWriteEnabled?: (enabled: boolean) => Promise<{
        enabled: boolean;
    }>;
    /**
     * Optional panel bridge: run one request under the host session named by
     * `X-DSH-Env-Session`. Older cores omit it and keep the global behavior.
     */
    runInSession?: <T>(id: string | undefined, run: () => T | Promise<T>) => Promise<T>;
    /**
     * Host capability report. Optional so the panel keeps serving a host whose
     * core predates the probe; health omits the field instead of failing.
     */
    hostContract?: () => unknown;
    /** Values-free engine health snapshot; optional for older cores. */
    healthSnapshot?: () => CoreHealthView;
    /** Append one values-free failure audit entry; optional for older cores. */
    recordFailure?: (input: FailureAuditInput) => unknown;
    /** Append one operational diagnostic event; optional for older cores. */
    recordDiagnostic?: (input: {
        level?: "info" | "warn" | "error";
        event: string;
        source?: string;
        op?: string;
        traceId?: string;
        code?: string;
        scope?: string;
        keys?: readonly string[];
        message?: string;
    }) => unknown;
}
/** Optional face of the system provider used for capability checks. */
export interface SystemFace {
    isElevated?: () => Promise<boolean>;
    capabilities?: () => {
        platform?: string;
        writes?: string[];
    };
    /** Values-free elevation report; optional for older providers. */
    elevation?: () => Promise<ElevationView>;
    /** Values-free scan status; optional for older providers. */
    scanStatus?: (ids?: readonly string[]) => Promise<unknown>;
    /** Values-free safety posture; optional for older providers. */
    safetyReport?: () => Promise<SystemSafetyView>;
    /** Drop cached OS reads after a write or a sibling change. */
    invalidate?: () => void;
}
/** Structural copy of the system provider's safety report. */
export interface SystemSafetyView {
    platform?: string;
    guard?: string;
    protectedKeys?: string[];
    limits?: {
        maxValueBytes?: number;
        maxPathBytes?: number;
        warnPathBytes?: number;
    };
    machineWritable?: boolean;
    elevated?: boolean;
    risk?: "ok" | "warn" | "high";
    hardening?: {
        snapshots?: boolean;
        snapshotEncryption?: boolean;
        snapshotRestore?: boolean;
        scopeLock?: boolean;
        linkDetection?: boolean;
        valueTypeWhitelist?: boolean;
        hijackOrder?: boolean;
    };
    snapshots?: {
        scope?: string;
        count?: number;
        latestAt?: string;
        latestRevision?: number;
    }[];
    paths?: {
        scope?: string;
        present?: boolean;
        segments?: number;
        bytes?: number;
        risk?: "ok" | "warn" | "high";
        findings?: {
            code?: string;
            detail?: string;
        }[];
    }[];
}
/** Structural copy of the system provider's elevation report. */
export interface ElevationView {
    platform?: string;
    mode?: "desktop" | "cli" | "unsupported";
    elevated?: boolean;
    appPath?: string;
    processName?: string;
    canRelaunch?: boolean;
    command?: string;
    reason?: string;
}
/** Values-free runtime health shape; mirrored structurally for old cores. */
export interface RuntimeHealthFace {
    status?: "ok" | "degraded" | string;
    persistenceFailure?: string;
    jobs?: {
        total?: number;
        running?: number;
        failed?: number;
        interrupted?: number;
    };
}
/** One exact HTTP route accepted by the host web server. */
interface Route {
    kind: "exact";
    path: string;
    auth: "anonymous";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;
}
/** Extract a trace id already attached by the tool wrapper, if any. */
export declare function traceIdFromError(error: unknown): string | undefined;
/**
 * Bridge an HTTP disconnect (or the configured timeout) to a tool AbortSignal.
 * The panel must stop work when the browser closes the request; otherwise a
 * long version/index probe keeps running after the user navigated away.
 */
export declare function requestAbortSignal(req: Pick<IncomingMessage, "once" | "off">, res: Pick<ServerResponse, "once" | "off">, timeoutMs: number): {
    signal: AbortSignal;
    dispose: () => void;
};
/** Invoke one of the plugin's registered tools by its wire name. */
export declare function invokeTool(tools: ToolRegistry, toolName: string, args: unknown, signal?: AbortSignal): Promise<unknown>;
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
interface OverviewCacheEntry {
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
/** Create the exact routes this panel owns. Exported for contract tests. */
export declare function createRoutes(ctx: Context, config: Config, lifecycle?: AbortSignal): Route[];
/** Mount the browser bridge when a web server is part of this host. */
export declare function apply(ctx: Context, config: Config): void;
export {};
