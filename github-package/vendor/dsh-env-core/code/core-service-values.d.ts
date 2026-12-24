import { type HostContractReport } from "./host-contract.js";
import type { ChangePlan, Diagnostic, DiffItem, EntryView, EntryDetail, EnvEntry, PathLedger, ScopeId, ScopeNode, Snapshot } from "./types.js";
import { buildLayerChain, type ResolveView } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";
/** Current revision of one scope. */
export declare function revision(host: CoreServiceHost, scope: string): Promise<number>;
/** Known scopes. */
export declare function listScopes(host: CoreServiceHost): Promise<ScopeNode[]>;
/** Resolve every visible value of a scope. */
export declare function resolveService(host: CoreServiceHost, scope: string, windows?: boolean): Promise<ResolveView>;
/** List entries owned by one scope. */
export declare function list(host: CoreServiceHost, scope: string, options?: {
    prefix?: string;
    limit?: number;
    reveal?: boolean;
}): Promise<{
    scope: ScopeId;
    revision: number;
    entries: EntryView[];
    total: number;
    truncated: boolean;
}>;
/**
 * Count one scope without materialising or sorting its entries. The panel's
 * first-paint summary only needs revision and total, so this keeps an
 * 8k-entry scope off the allocation-heavy `list()` path.
 */
export declare function count(host: CoreServiceHost, scope: string): Promise<{
    scope: ScopeId;
    revision: number;
    total: number;
}>;
export declare function toView(host: CoreServiceHost, entry: EnvEntry, reveal: boolean): EntryView;
/** Read one resolved value with provenance and the per-layer chain. */
export declare function get(host: CoreServiceHost, key: string, scope: string, options?: {
    reveal?: boolean;
}): Promise<EntryDetail>;
/** One row per scope in the chain, including the losing layers. */
export declare function layerChain(host: CoreServiceHost, id: ScopeId, key: string, reveal: boolean): ReturnType<typeof buildLayerChain>;
export declare function layersFor(host: CoreServiceHost, id: ScopeId): {
    scope: ScopeId;
    entries: Record<string, EnvEntry>;
}[];
export declare function diffFor(host: CoreServiceHost, scope: ScopeId, nextEntries: Record<string, EnvEntry>): DiffItem[];
export declare function savePlan(host: CoreServiceHost, plan: ChangePlan): void;
/** Snapshots, newest first. Payloads are hydrated from their blobs. */
export declare function snapshots(host: CoreServiceHost, scope?: string): Promise<Snapshot[]>;
/** Ledger of PATH segments managed in one scope. */
export declare function ledger(host: CoreServiceHost, scope: string): Promise<PathLedger>;
/** Run diagnostics for one scope or every scope. */
export declare function diagnose(host: CoreServiceHost, scope?: string): Promise<Diagnostic[]>;
/**
 * Describe the host surface this instance is running on.
 *
 * Recomputed per call instead of captured at mount: services composed after
 * core (tools, credentials, settings) only appear once their own mount ran,
 * and a panel that opens later must see the steady state rather than the
 * ordering artefact of the first millisecond.
 */
export declare function hostContract(host: CoreServiceHost): HostContractReport;
/** Export visible values, redacted by default. */
export declare function exportService(host: CoreServiceHost, scope: string, includeSecrets?: boolean): Promise<{
    scope: ScopeId;
    scopes: ScopeId[];
    values: Record<string, string>;
    refs: Record<string, string>;
    redacted: boolean;
    /** Keys whose resolved value carries secret material, in any form. */
    secretKeys: string[];
}>;
/** Raw entry map of one scope, used by providers before writing. */
export declare function rawEntries(host: CoreServiceHost, scope: string): Promise<Record<string, EnvEntry>>;
/** Resolved values as a plain map, for child-process environments. */
export declare function resolvedMap(host: CoreServiceHost, scope: string): Promise<Record<string, string>>;
