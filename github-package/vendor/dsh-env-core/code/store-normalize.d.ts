import type { EnvState } from "./types.js";
/** Normalize a parsed state so older documents keep loading. */
export declare function normalizeState(raw: unknown): EnvState;
