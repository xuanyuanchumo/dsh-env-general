import { type SettingsWriteResult } from "dsh-env-core";
import { type OsDomain, type OsDomainRead } from "./domains.js";
import type { OsInventory, OsInventoryOptions, OsScanView } from "./inventory.js";
import { type ShellSampleMode } from "./shell-sample.js";
import type { TerminalReportView, TerminalSampleSummary } from "./service-contract.js";
import type { SystemServiceHost } from "./system-service-host.js";
/** Read one OS scope. */
export declare function read(host: SystemServiceHost, scope: "user" | "sys"): Promise<Record<string, string>>;
/**
 * Read the surrounding environment domains without writing anything. Each
 * row reports availability separately so one unreadable domain (an unelevated
 * machine store, a missing profile) never hides the others. Public callers go
 * through the inventory cache so a startup warm-up and a panel open share one
 * scan; `readDomains` is the uncached primitive used by that cache.
 */
export declare function domains(host: SystemServiceHost, ids?: readonly OsDomain[]): Promise<OsDomainRead[]>;
/** Cached inventory with a values-free status projection. */
export declare function inventory(host: SystemServiceHost, ids?: readonly OsDomain[], options?: OsInventoryOptions): Promise<OsInventory>;
/** Last scan status, starting a background scan when none is in flight. */
export declare function scanStatus(host: SystemServiceHost, ids?: readonly OsDomain[]): Promise<OsScanView>;
export declare function readDomains(host: SystemServiceHost, ids?: readonly OsDomain[]): Promise<OsDomainRead[]>;
/**
 * Read-only terminal management view: detected shells, startup-file metadata
 * and the current opt-in sampling configuration. Never returns profile
 * variable values and never spawns a process.
 */
export declare function terminalInfo(host: SystemServiceHost): Promise<TerminalReportView>;
/**
 * Run one explicit shell sample when the opt-in is enabled. Returns counts
 * and PATH segment metadata only; raw sampled values stay in memory for the
 * shell domain and never travel through this summary.
 */
export declare function sampleTerminal(host: SystemServiceHost): Promise<TerminalSampleSummary>;
/** Persist this plugin's own sampling fields through the host settings page. */
export declare function configureSampling(host: SystemServiceHost, patch: {
    enabled?: boolean;
    mode?: ShellSampleMode;
}): Promise<SettingsWriteResult>;
