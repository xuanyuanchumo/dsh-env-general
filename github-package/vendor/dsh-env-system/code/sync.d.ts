import type { SystemWrite } from "./service.js";
/** Structural view of the system provider used by consumers. */
export interface SystemTarget {
    read(scope: "user" | "sys"): Promise<Record<string, string>>;
    write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
    capabilities?(): {
        writes: string[];
    };
}
/** One value that a scope wants the OS to carry. A missing value means remove. */
export interface ScopeChange {
    key: string;
    value?: string;
}
/** Scope kinds the OS can carry. */
export type SystemScope = "user" | "sys";
/** Outcome of pushing one scope to the OS. */
export interface ScopeSyncResult {
    scope: SystemScope;
    written: boolean;
    set: string[];
    unset: string[];
    reason?: string;
    warnings?: string[];
}
/**
 * Push changed keys of a user or system scope into the OS environment.
 * Project, session and profile scopes stay inside the plugin state.
 */
export declare function syncSystemScope(system: SystemTarget, scope: string, changes: readonly ScopeChange[]): Promise<ScopeSyncResult | undefined>;
/** Push changed keys of a user scope into the OS user environment. */
export declare function syncUserScope(system: SystemTarget, scope: string, changes: readonly ScopeChange[]): Promise<ScopeSyncResult | undefined>;
