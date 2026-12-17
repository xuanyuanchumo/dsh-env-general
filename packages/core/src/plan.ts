import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode } from "./errors.js";
import { keyId } from "./path.js";
import type {
  ChangePlan,
  DiffItem,
  EnvEntry,
  EnvKind,
  EnvOp,
  EnvState,
  PathLedger,
  ScopeId,
  SetOptions,
  Strategy,
} from "./types.js";

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VALUE_BYTES = 32_767;

/** Strategies the merge model understands. */
export const STRATEGIES: readonly Strategy[] = ["replace", "prepend", "append", "mask"];

/** Entry kinds the merge model understands. */
export const ENV_KINDS: readonly EnvKind[] = ["string", "path", "secret", "ref"];

/** True when a stored value can be used as a merge strategy. */
export function isStrategy(value: unknown): value is Strategy {
  return typeof value === "string" && (STRATEGIES as readonly string[]).includes(value);
}

/** True when a stored value can be used as an entry kind. */
export function isEnvKind(value: unknown): value is EnvKind {
  return typeof value === "string" && (ENV_KINDS as readonly string[]).includes(value);
}

/** True when `key` is a portable environment variable name. */
export function isValidKey(key: unknown): key is string {
  return typeof key === "string" && KEY_RE.test(key);
}

/** True when `value` fits the single-line environment contract. */
export function isValidValue(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= MAX_VALUE_BYTES
  );
}

/** Validate and normalize an entry key. */
export function validateKey(key: string): string {
  if (!isValidKey(key)) {
    throw new EnvError(ErrorCode.valueInvalid, `invalid environment variable name: ${key}`);
  }
  return key;
}

/** Validate a value against size and NUL constraints. */
export function validateValue(value: string): string {
  if (typeof value !== "string") {
    throw new EnvError(ErrorCode.valueInvalid, "value must be a string");
  }
  if (value.includes("\0")) {
    throw new EnvError(ErrorCode.valueInvalid, "value must not contain NUL");
  }
  if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) {
    throw new EnvError(ErrorCode.valueInvalid, `value exceeds ${MAX_VALUE_BYTES} bytes`);
  }
  return value;
}

/**
 * Build one entry from user input.
 *
 * Validation happens here, at the single write boundary, so a malformed
 * strategy/kind can never reach `resolveLayers`: an unknown strategy would
 * otherwise make every read of that scope throw and poison the whole scope.
 */
export function createEntry(key: string, value: string, options: SetOptions = {}): EnvEntry {
  const normalizedKey = validateKey(key);
  const normalizedValue = validateValue(value);
  const strategy = options.strategy ?? "replace";
  const kind = options.kind ?? "string";
  if (!isStrategy(strategy)) {
    throw new EnvError(
      ErrorCode.strategyInvalid,
      `unknown strategy ${JSON.stringify(String(strategy))}; use ${STRATEGIES.join(", ")}`,
    );
  }
  if (!isEnvKind(kind)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `unknown entry kind ${JSON.stringify(String(kind))}; use ${ENV_KINDS.join(", ")}`,
    );
  }
  if ((strategy === "prepend" || strategy === "append") && keyId(normalizedKey) !== "PATH") {
    throw new EnvError(
      ErrorCode.strategyInvalid,
      `strategy ${strategy} is only valid for PATH; use replace or mask for ${normalizedKey}`,
    );
  }
  const priority = options.priority ?? 0;
  if (!Number.isSafeInteger(priority)) {
    throw new EnvError(ErrorCode.valueInvalid, `priority must be a safe integer, got ${priority}`);
  }
  return {
    key: normalizedKey,
    value: normalizedValue,
    kind,
    strategy,
    priority,
    updatedAt: new Date().toISOString(),
    updatedBy: options.actor ?? "tool",
  };
}

/** Apply plan operations to one scope's entries, returning a new map. */
export function applyOps(
  entries: Readonly<Record<string, EnvEntry>>,
  ops: readonly EnvOp[],
): Record<string, EnvEntry> {
  const next: Record<string, EnvEntry> = { ...entries };
  for (const op of ops) {
    if (op.op === "set") {
      // Windows variable names are case-insensitive. Keep one spelling so a
      // set of `path` never leaves both `Path` and `PATH` in the same scope.
      for (const key of Object.keys(next)) {
        if (key !== op.entry.key && keyId(key) === keyId(op.entry.key)) delete next[key];
      }
      next[op.entry.key] = op.entry;
    } else if (op.exact) {
      // Case-duplicate repair must keep the surviving spelling.
      delete next[op.key];
    } else {
      for (const key of Object.keys(next)) {
        if (keyId(key) === keyId(op.key)) delete next[key];
      }
    }
  }
  return next;
}

/** One side of a resolved diff; `secret` covers interpolated secret material. */
export interface DiffValue {
  key: string;
  value: string;
  kind?: string;
  secret?: boolean;
}

function isSecret(value: DiffValue | undefined): boolean {
  return value?.secret === true || value?.kind === "secret";
}

/** Compare two resolved value maps. */
export function diffValues(
  before: ReadonlyMap<string, DiffValue>,
  after: ReadonlyMap<string, DiffValue>,
): DiffItem[] {
  const keys = new Set<string>([...before.keys(), ...after.keys()]);
  const items: DiffItem[] = [];
  for (const id of [...keys].sort()) {
    const a = before.get(id);
    const b = after.get(id);
    if (a && !b) {
      items.push({
        key: a.key,
        action: "remove",
        before: isSecret(a) ? "****" : a.value,
        masked: isSecret(a),
      });
    } else if (!a && b) {
      items.push({
        key: b.key,
        action: "add",
        after: isSecret(b) ? "****" : b.value,
        masked: isSecret(b),
      });
    } else if (a && b) {
      // A key that becomes secret without changing its literal text must not
      // expose the old plaintext through the "before" half of the diff. Mask
      // both sides whenever either side carries secret material.
      const masked = isSecret(a) || isSecret(b);
      const before = masked ? "****" : a.value;
      const after = masked ? "****" : b.value;
      items.push(
        a.value === b.value
          ? {
              key: b.key,
              action: "unchanged",
              before,
              after,
              masked,
            }
          : {
              key: b.key,
              action: "update",
              before,
              after,
              masked,
            },
      );
    }
  }
  return items;
}

/** Create an immutable plan for a scope. `now` lets callers share one clock. */
export function createPlan(
  state: EnvState,
  scope: ScopeId,
  ops: EnvOp[],
  diff: DiffItem[],
  actor: string,
  ttlMs = 10 * 60 * 1000,
  ledger?: PathLedger,
  now: Date = new Date(),
): ChangePlan {
  const plan: ChangePlan = {
    id: randomUUID().replace(/-/g, "").slice(0, 22),
    scope,
    baseRevision: state.revisions[scope] ?? 0,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    ops,
    diff,
    actor,
    ...(ledger ? { ledger } : {}),
  };
  return plan;
}
