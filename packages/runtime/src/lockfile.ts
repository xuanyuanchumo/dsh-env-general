/**
 * Portable runtime lock files.
 *
 * The file records exact versions plus the source and archive digest that were
 * used to install them. Parsing is deliberately strict: a lock file is a
 * reproducibility input, not a place for partial or hand-written guesses.
 */

import type { RuntimeLockEntry, RuntimeLockFile } from "./types.js";
import { hasControlCharacters } from "./url-safety.js";

export const RUNTIME_LOCK_SCHEMA = "dsh-env-runtime-lock";
export const RUNTIME_LOCK_VERSION = 1;
export const RUNTIME_LOCK_FILE = "dsh-env.runtime.lock.json";
/** Hard cap applied before parsing a lock file (also used before reading it). */
export const MAX_LOCK_BYTES = 2 * 1024 * 1024;

const ID = /^[a-z0-9][a-z0-9._-]*$/iu;
const VERSION = /^[0-9a-z][0-9a-z._+-]*$/iu;
const SHA256 = /^[a-f0-9]{64}$/iu;
const SHA512 = /^[a-f0-9]{128}$/iu;

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredString(value, field);
}

function optionalDigest(value: unknown, field: string, pattern: RegExp): string | undefined {
  const text = optionalString(value, field);
  if (text === undefined) return undefined;
  if (!pattern.test(text)) throw new Error(`${field} must be a hexadecimal digest`);
  return text.toLowerCase();
}

/** Parse and validate one lock document. Throws a plain Error with a precise reason. */
export function parseRuntimeLock(text: string): RuntimeLockFile {
  if (Buffer.byteLength(text, "utf8") > MAX_LOCK_BYTES) {
    throw new Error(`lock file exceeds ${MAX_LOCK_BYTES} bytes`);
  }
  const sourceText = text.replace(/^\uFEFF/u, "");
  let raw: unknown;
  try {
    raw = JSON.parse(sourceText);
  } catch {
    throw new Error("lock file is not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("lock file must be a JSON object");
  }
  const source = raw as Record<string, unknown>;
  if (source.schema !== RUNTIME_LOCK_SCHEMA) {
    throw new Error(`schema must be ${RUNTIME_LOCK_SCHEMA}`);
  }
  if (source.version !== RUNTIME_LOCK_VERSION) {
    throw new Error(`version must be ${RUNTIME_LOCK_VERSION}`);
  }
  const generatedAt = requiredString(source.generatedAt, "generatedAt");
  if (!Array.isArray(source.runtimes)) throw new Error("runtimes must be an array");

  const seen = new Set<string>();
  const runtimes = source.runtimes.map((item, index): RuntimeLockEntry => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`runtimes[${index}] must be an object`);
    }
    const row = item as Record<string, unknown>;
    const id = requiredString(row.id, `runtimes[${index}].id`);
    if (!ID.test(id)) throw new Error(`runtimes[${index}].id is not a valid runtime id`);
    if (seen.has(id)) throw new Error(`duplicate runtime id: ${id}`);
    seen.add(id);
    const version = requiredString(row.version, `runtimes[${index}].version`);
    if (!VERSION.test(version)) {
      throw new Error(`runtimes[${index}].version contains unsupported characters`);
    }
    const sourceId = optionalString(row.sourceId, `runtimes[${index}].sourceId`);
    const url = optionalString(row.url, `runtimes[${index}].url`);
    if (url !== undefined) {
      if (hasControlCharacters(url)) {
        throw new Error(`runtimes[${index}].url must not contain control characters`);
      }
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`runtimes[${index}].url must be an absolute URL`);
      }
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.hostname.length === 0
      ) {
        throw new Error(`runtimes[${index}].url must use http or https`);
      }
    }
    const sha256 = optionalDigest(row.sha256, `runtimes[${index}].sha256`, SHA256);
    const sha512 = optionalDigest(row.sha512, `runtimes[${index}].sha512`, SHA512);
    return {
      id,
      adapter: requiredString(row.adapter, `runtimes[${index}].adapter`),
      version,
      ...(sourceId ? { sourceId } : {}),
      ...(url ? { url } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(sha512 ? { sha512 } : {}),
      ...(optionalString(row.installedAt, `runtimes[${index}].installedAt`)
        ? { installedAt: requiredString(row.installedAt, `runtimes[${index}].installedAt`) }
        : {}),
    };
  });
  return {
    schema: RUNTIME_LOCK_SCHEMA,
    version: RUNTIME_LOCK_VERSION,
    generatedAt,
    runtimes,
  };
}

/** Serialize a lock document in the canonical two-space JSON form. */
export function serializeRuntimeLock(lock: RuntimeLockFile): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}
