import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
/** Plugin name used in logs. */
export declare const name = "dsh-env-client";
/** The panel needs the tool registry; the web server is optional for headless hosts. */
export declare const inject: string[];
/** Behaviour switches for the browser bridge. */
export interface Config {
    enabled: boolean;
    maxBodyBytes: number;
    timeoutMs: number;
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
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
    machineWriteEnabled?: () => boolean;
    machineWriteAllowed?: () => boolean;
    setMachineWriteEnabled?: (enabled: boolean) => Promise<{
        enabled: boolean;
    }>;
}
/** One exact HTTP route accepted by the host web server. */
interface Route {
    kind: "exact";
    path: string;
    auth: "anonymous";
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;
}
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
    /** Optional per-route cache; reuses the body when scope revisions are unchanged. */
    cache?: Map<string, OverviewCacheEntry>;
}): Promise<Record<string, unknown>>;
/** Build the PATH probe payload: saved selection plus the probed segments. */
export declare function buildPaths(tools: ToolRegistry, options?: {
    scope?: string;
    sources?: string[];
    verify?: boolean;
    runtimeId?: string;
}): Promise<Record<string, unknown>>;
/** Create the exact routes this panel owns. Exported for contract tests. */
export declare function createRoutes(ctx: Context, config: Config): Route[];
/** Mount the browser bridge when a web server is part of this host. */
export declare function apply(ctx: Context, config: Config): void;
export {};
