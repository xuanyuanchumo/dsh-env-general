/**
 * Vault helpers: translate `ref` entries to `ctx.credentials` references.
 * @module dsh-env-tools/vault
 */
import type { Context } from "@deepseek-ai/cordis";
import { type EnvEntry } from "dsh-env-core";
/** Structural face of the host credential provider; values never enter plugin state. */
export interface CredentialFace {
    resolve(ref: unknown): Promise<{
        value: string;
        source?: string;
    } | undefined>;
    describe?(ref: unknown): Promise<{
        configured: boolean;
        source?: string;
        masked?: string;
    }>;
    set(ref: unknown, value: string): Promise<void>;
    unset(ref: unknown): Promise<void>;
}
/** Structural face of the host approval service. */
export interface ApprovalFace {
    request(req: {
        agent: unknown;
        toolName: string;
        callId?: string;
        reason?: string;
        signal?: AbortSignal;
    }): Promise<string>;
}
/** Credential provider, when the host composes one. */
export declare function credentialsOf(ctx: Context): CredentialFace | undefined;
/** Approval service, when the host composes one. */
export declare function approvalOf(ctx: Context): ApprovalFace | undefined;
/**
 * Deterministic vault address for one scoped variable.
 *
 * The readable prefix alone is lossy: `A-B` and `A_B` (or `profile:work` +
 * `X` and `profile` + `work_X`) collapse to the same POSIX name and would
 * share one stored secret across scopes or keys. A stable digest of the exact
 * `(scope, key)` pair appended to the readable part keeps the id POSIX-valid
 * and collision-free while remaining deterministic across processes.
 */
export declare function vaultRef(scope: string, key: string): string;
/** Rotation age derived from the audit journal, never from the secret itself. */
export interface VaultRotation {
    rotatedAt?: string;
    ageDays?: number;
    rotationDue: boolean;
}
/**
 * Find the newest successful vault write for `key` and classify its age.
 * `maxAgeDays <= 0` disables the policy; a missing journal entry is unknown,
 * not stale, because old state may predate journal retention.
 */
export declare function vaultRotation(records: readonly {
    ts: string;
    actor: string;
    result: string;
    keys?: string[];
}[], key: string, maxAgeDays: number, now?: number): VaultRotation;
/** Resolve one vault reference; `undefined` when unconfigured or no provider exists. */
export declare function resolveVaultRef(ctx: Context, ref: string): Promise<{
    value: string;
    source?: string;
} | undefined>;
/** Store one secret under a vault reference. */
export declare function storeVaultRef(ctx: Context, ref: string, value: string): Promise<void>;
/** Remove one vault reference; a missing record is a no-op. */
export declare function removeVaultRef(ctx: Context, ref: string): Promise<void>;
/**
 * Replace `ref` entries with their vault values before an OS write.
 * Missing references are omitted and reported; plaintext never enters state.
 */
export declare function materializeEntries(ctx: Context, entries: Readonly<Record<string, EnvEntry>>, keys: readonly string[]): Promise<{
    values: Map<string, string>;
    warnings: string[];
}>;
/** Reveal approval gate shared by `env_get` and vault tools. */
export declare function approveReveal(ctx: Context, exec: unknown, options: {
    revealRequiresApproval: boolean;
    confirmReveal?: boolean;
}, toolName: string, reason: string): Promise<boolean>;
