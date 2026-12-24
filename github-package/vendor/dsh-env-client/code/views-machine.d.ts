import type { Context } from "@deepseek-ai/cordis";
/**
 * Metadata stamp of the durable documents plus core's change marker. It
 * deliberately uses size and mtime, never content: the overview cache only
 * needs to notice that *some* writer changed a file, not what it holds.
 */
export declare function documentStamp(dataDir: string | undefined): Promise<string>;
/** Human-only machine-write status. The opt-in lives in the current process. */
export declare function buildMachineStatus(ctx: Context): Promise<Record<string, unknown>>;
