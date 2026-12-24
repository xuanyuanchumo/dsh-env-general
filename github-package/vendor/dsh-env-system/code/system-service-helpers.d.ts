import type { SystemWrite } from "./service-contract.js";
export declare function normalizeExtraUserDirs(configured: unknown, requested: unknown): string[];
/**
 * Invert a failed write against the pre-write snapshot. Keys that existed
 * before are restored; keys introduced by the failed write are removed.
 */
export declare function restoreChanges(changes: SystemWrite, before: Record<string, string>, caseInsensitive?: boolean): SystemWrite;
export declare function messageOf(error: unknown): string;
