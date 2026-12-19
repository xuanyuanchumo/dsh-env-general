import type { SettingsWriteResult } from "dsh-env-core";
import type { SafetyReportOptions, SystemRestoreOptions, SystemRestoreReport, SystemWrite, SystemWriteReport, TerminalReportView, TerminalSampleSummary } from "./service.js";
import type { SystemSafetyReport } from "./safety.js";
import type { OsSnapshotMeta } from "./snapshot.js";
/** Structural view of one OS environment domain. */
export interface SystemDomainRead {
    id: string;
    available: boolean;
    reason?: string;
    writable: boolean;
    values: Record<string, string>;
    source?: string;
    unresolved?: string[];
}
/** Structural view of the system provider used by consumers. */
export interface SystemTarget {
    read(scope: "user" | "sys"): Promise<Record<string, string>>;
    write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
    /** Optional richer write result: snapshot revision and guard warnings. */
    writeReport?(scope: "user" | "sys", changes: SystemWrite): Promise<SystemWriteReport>;
    capabilities?(): {
        platform?: NodeJS.Platform;
        reads?: string[];
        writes: string[];
    };
    /** Optional read-only inventory of the surrounding environment domains. */
    domains?(ids?: readonly string[]): Promise<SystemDomainRead[]>;
    /** Optional inventory with a values-free status projection. */
    inventory?(ids?: readonly string[], options?: {
        force?: boolean;
        trigger?: string;
    }): Promise<{
        domains: SystemDomainRead[];
        scan?: unknown;
    }>;
    /** Drop cached OS values before a forced read. */
    invalidate?(): void;
    /** Values-free inventory status for tool and panel consumers. */
    scanStatus?(ids?: readonly string[]): Promise<unknown>;
    /** Optional read-only terminal inventory for the host terminal page. */
    terminalInfo?(): Promise<TerminalReportView>;
    /** Optional explicit shell sample; returns metadata only. */
    sampleTerminal?(): Promise<TerminalSampleSummary>;
    /** Optional persistence of the plugin's own sampling toggles. */
    configureSampling?(patch: {
        enabled?: boolean;
        mode?: "clean" | "login";
    }): Promise<SettingsWriteResult>;
    /** Optional read-only safety posture (protected keys, PATH risk). */
    safetyReport?(options?: SafetyReportOptions): Promise<SystemSafetyReport>;
    /** Optional values-free metadata of retained OS snapshots (R9). */
    osSnapshots?(scope?: "user" | "sys"): Promise<OsSnapshotMeta[]>;
    /** Optional guarded restore of one retained OS snapshot (R9). */
    restoreOsSnapshot?(scope: "user" | "sys", revision?: number, options?: SystemRestoreOptions): Promise<SystemRestoreReport>;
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
