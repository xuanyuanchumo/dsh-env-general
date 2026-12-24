import { type SourceSpec } from "./types.js";
/**
 * Validate and normalize one user-supplied custom source before it is persisted.
 * Built-in source ids are rejected because those must be overridden in Config.
 * Signature key material and keyring structure keep the established
 * `E_SIGNATURE_INVALID` contract: a bad trust root is a configuration error,
 * not a generic value error.
 */
export declare function normalizeSourceInput(runtimeId: string, source: SourceSpec, builtinSources: readonly SourceSpec[]): SourceSpec;
