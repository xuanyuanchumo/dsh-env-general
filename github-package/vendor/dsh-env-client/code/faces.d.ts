import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CoreHealthView, FailureAuditInput } from "dsh-env-core";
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
/** Optional runtime control face used by the conflict resolver. */
export interface RuntimeFace {
    /** Effective data directory, including the service default. */
    dataDir?: string;
    config?: {
        dataDir?: string;
    };
    resolveConfigConflict?: (choices: Record<string, "mine" | "disk">) => Promise<{
        resolved: string[];
    }>;
    discardConfigChanges?: () => Promise<void>;
    /** Values-free runtime persistence/job health; optional for older runtimes. */
    healthSnapshot?: () => RuntimeHealthFace;
}
/** One exact HTTP route accepted by the host web server. */
export interface Route {
    kind: "exact";
    path: string;
    auth: "anonymous";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;
}
/** The optional web-server face the desktop/web host provides. */
export interface WebServerFace {
    register?: (route: Route) => () => void;
}
export declare function toolsOf(ctx: Context): ToolRegistry;
export declare function webServerOf(ctx: Context): WebServerFace | undefined;
export declare function coreOf(ctx: Context): CoreFace | undefined;
export declare function systemOf(ctx: Context): SystemFace | undefined;
export declare function runtimeOf(ctx: Context): RuntimeFace | undefined;
