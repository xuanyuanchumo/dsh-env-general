import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode } from "./errors.js";
import { keyId } from "./path.js";
import type {
  ChangePlan,
  DiffItem,
  EnvEntry,
  EnvOp,
  EnvState,
  PathLedger,
  ScopeId,
  SetOptions,
  Strategy,
} from "./types.js";

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VALUE_BYTES = 32_767;

/** Validate and normalize an entry key. */
export function validateKey(key: string): string {
  if (!KEY_RE.test(key)) {
    throw new EnvError(ErrorCode.valueInvalid, `invalid environment variable name: ${key}`);
  }
  return key;
}

/** Validate a value against size and NUL constraints. */
export function validateValue(value: string): string {
  if (value.includes("\0")) {
    throw new EnvError(ErrorCode.valueInvalid, "value must not contain NUL");
  }
  if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) {
    throw new EnvError(ErrorCode.valueInvalid, `value exceeds ${MAX_VALUE_BYTES} bytes`);
  }
  return value;
}

/** Build one entry from user input. */
export function createEntry(key: string, value: string, options: SetOptions = {}): EnvEntry {
  const strategy: Strategy = options.strategy ?? "replace";
  const kind = options.kind ?? "string";
  if ((strategy === "prepend" || strategy === "append") && keyId(key) !== "PATH") {
    throw new EnvError(
      ErrorCode.strategyInvalid,
      `strategy ${strategy} is only valid for PATH; use replace or mask for ${key}`,
    );
  }
  return {
    key: validateKey(key),
    value: validateValue(value),
    kind,
    strategy,
    priority: options.priority ?? 0,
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

/** Compare two resolved value maps. */
export function diffValues(
  before: ReadonlyMap<string, { key: string; value: string; kind?: string }>,
  after: ReadonlyMap<string, { key: string; value: string; kind?: string }>,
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
        before: a.kind === "secret" ? "****" : a.value,
        masked: a.kind === "secret",
      });
    } else if (!a && b) {
      items.push({
        key: b.key,
        action: "add",
        after: b.kind === "secret" ? "****" : b.value,
        masked: b.kind === "secret",
      });
    } else if (a && b) {
      const before = a.kind === "secret" ? "****" : a.value;
      const after = b.kind === "secret" ? "****" : b.value;
      items.push(
        a.value === b.value
          ? {
              key: b.key,
              action: "unchanged",
              before,
              after,
              masked: b.kind === "secret",
            }
          : {
              key: b.key,
              action: "update",
              before,
              after,
              masked: b.kind === "secret",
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
