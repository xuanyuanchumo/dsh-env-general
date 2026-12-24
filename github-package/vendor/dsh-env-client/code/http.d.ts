import type { IncomingMessage, ServerResponse } from "node:http";
import type { Config } from "./config.js";
import type { ToolRegistry } from "./faces.js";
/** Effective JSON body limit for the panel bridge. */
export declare function panelBodyLimit(value: number | undefined): number;
/** Effective per-request abort timeout for the panel bridge. */
export declare function panelTimeoutMs(value: number | undefined): number;
/** HTTP status for a request-body failure; validation errors stay 400. */
export declare function requestErrorStatus(error: unknown): number;
export declare const SCOPE_DEFS: readonly [{
    readonly id: "sys";
    readonly label: "系统";
    readonly readOnly: true;
}, {
    readonly id: "user";
    readonly label: "当前用户";
    readonly readOnly: false;
}, {
    readonly id: "dshGlobal";
    readonly label: "DSH 全局";
    readonly readOnly: false;
}, {
    readonly id: "profile";
    readonly label: "Profile";
    readonly readOnly: false;
}, {
    readonly id: "session";
    readonly label: "会话";
    readonly readOnly: false;
}, {
    readonly id: "project";
    readonly label: "项目";
    readonly readOnly: false;
}];
export declare function canonicalKey(key: string): string;
export declare function applySecurityHeaders(res: ServerResponse): void;
export declare function json(res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void;
/** Serve a GET payload with a strong ETag and honor If-None-Match. */
export declare function conditionalJson(req: IncomingMessage, res: ServerResponse, data: unknown): void;
/** Extract a trace id already attached by the tool wrapper, if any. */
export declare function traceIdFromError(error: unknown): string | undefined;
export declare function errorBody(error: unknown, traceId?: string): {
    code: string;
    message: string;
    details?: unknown;
    traceId?: string;
};
/**
 * Bridge an HTTP disconnect (or the configured timeout) to a tool AbortSignal.
 * The panel must stop work when the browser closes the request; otherwise a
 * long version/index probe keeps running after the user navigated away.
 */
export declare function requestAbortSignal(req: Pick<IncomingMessage, "once" | "off">, res: Pick<ServerResponse, "once" | "off">, timeoutMs: number): {
    signal: AbortSignal;
    dispose: () => void;
};
export declare function guard(req: IncomingMessage, res: ServerResponse, method: "GET" | "POST", config: Config): boolean;
export declare function readBody(req: IncomingMessage, max: number): Promise<string>;
export declare function scopeOf(value: string | null): string;
/** Project scopes are addressable as `project:<name>`; reject path-shaped ids. */
export declare function isNamedProjectScope(value: string): boolean;
/** Invoke one of the plugin's registered tools by its wire name. */
export declare function invokeTool(tools: ToolRegistry, toolName: string, args: unknown, signal?: AbortSignal): Promise<unknown>;
export declare function safeInvoke(tools: ToolRegistry, toolName: string, args: unknown, warnings: string[]): Promise<Record<string, unknown>>;
