/**
 * Portable runtime lock files.
 *
 * The file records exact versions plus the source and archive digest that were
 * used to install them. Parsing is deliberately strict: a lock file is a
 * reproducibility input, not a place for partial or hand-written guesses.
 */
import type { RuntimeLockFile } from "./types.js";
export declare const RUNTIME_LOCK_SCHEMA = "dsh-env-runtime-lock";
export declare const RUNTIME_LOCK_VERSION = 1;
export declare const RUNTIME_LOCK_FILE = "dsh-env.runtime.lock.json";
/** Hard cap applied before parsing a lock file (also used before reading it). */
export declare const MAX_LOCK_BYTES: number;
/** Parse and validate one lock document. Throws a plain Error with a precise reason. */
export declare function parseRuntimeLock(text: string): RuntimeLockFile;
/** Serialize a lock document in the canonical two-space JSON form. */
export declare function serializeRuntimeLock(lock: RuntimeLockFile): string;
