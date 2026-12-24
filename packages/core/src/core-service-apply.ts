// R43: EnvService plan/rollback commit, path repair and external provider commits.
import { EnvError, ErrorCode } from "./errors.js";
import { sanitizeDiagnosticText } from "./diagnostics.js";
import { applyOps, createEntry } from "./plan.js";
import { isWindowsPlatform, joinPath, keyId, normalizeSegment, splitPath } from "./path.js";
import { ensureScope } from "./scopes.js";
import type { ApplyResult, ChangePlan, EnvEntry } from "./types.js";
import { isSessionScope } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";

/** Apply a staged plan. Commits are serialized so one plan applies once. */
export async function apply(
  host: CoreServiceHost,
  planId: string,
  actor = "tool:env_apply",
): Promise<ApplyResult> {
  await host.ready();
  return host.commits.run(() => host.commitPlan(planId, actor));
}

export async function commitPlan(
  host: CoreServiceHost,
  planId: string,
  actor: string,
): Promise<ApplyResult> {
  const plan = host.state.plans[planId];
  if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
  if (new Date(plan.expiresAt).getTime() < host.now().getTime()) {
    delete host.state.plans[planId];
    try {
      await host.persist();
    } catch (error) {
      // The plan is unusable either way, but a failed cleanup must not leave
      // memory and disk disagreeing about whether it still exists.
      host.state.plans[planId] = plan;
      try {
        await host.persist();
      } catch {
        // Report the original cleanup failure; the plan stays retryable.
      }
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `plan ${planId} expired, but its cleanup could not be saved: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    throw new EnvError(ErrorCode.planExpired, `plan expired: ${planId}`);
  }
  const current = host.state.revisions[plan.scope] ?? 0;
  if (current !== plan.baseRevision) {
    throw new EnvError(
      ErrorCode.conflictRevision,
      `scope changed since the plan was created (expected ${plan.baseRevision}, got ${current})`,
    );
  }

  const before = host.state.entries[plan.scope] ?? {};
  const snapshot = await host.prepareSnapshot(plan.scope, before);
  const next = applyOps(before, plan.ops);
  const keys = plan.ops.map((op) => (op.op === "set" ? op.entry.key : op.key));
  const restore = {
    revision: current,
    ledger: host.state.ledgers[plan.scope],
    seq: host.state.seq,
    journal: [...host.state.journal],
    segments: structuredClone(host.state.journalSegments ?? {}),
  };
  try {
    host.state.entries[plan.scope] = next;
    host.state.revisions[plan.scope] = current + 1;
    if (plan.ledger) host.state.ledgers[plan.scope] = plan.ledger;
    delete host.state.plans[planId];
    if (!isSessionScope(plan.scope)) {
      host.state.seq += 1;
      host.appendJournal({
        seq: host.state.seq,
        ts: host.stamp(),
        op: "apply",
        scope: plan.scope,
        before: snapshot,
        after: String(host.state.revisions[plan.scope]),
        actor,
        result: "ok",
        warnings: [],
        keys,
        diff: plan.diff,
      });
      await host.flushJournal();
    }
    await host.persist();
  } catch (error) {
    // The document did not reach disk. Put memory back in the pre-apply
    // shape and keep the plan so the caller can retry instead of living in a
    // state no restart would reproduce.
    host.state.entries[plan.scope] = before;
    host.state.revisions[plan.scope] = restore.revision;
    if (restore.ledger) host.state.ledgers[plan.scope] = restore.ledger;
    else delete host.state.ledgers[plan.scope];
    host.state.plans[planId] = plan;
    host.state.seq = restore.seq;
    host.state.journal = restore.journal;
    host.state.journalSegments = restore.segments;
    try {
      await host.persist();
    } catch {
      // A second failure is reported by the original error; the restored
      // memory state is still what the next successful write would persist.
    }
    throw error;
  }
  host.emit("env/changed", {
    scope: plan.scope,
    keys,
    revision: host.state.revisions[plan.scope],
    op: "apply",
  });
  return {
    scope: plan.scope,
    revision: host.state.revisions[plan.scope] ?? 0,
    applied: plan.ops.filter((op) => op.op === "set").length,
    skipped: 0,
    diff: plan.diff,
    snapshotRef: snapshot,
  };
}

export function emit(host: CoreServiceHost, name: string, payload: unknown): void {
  const ctx = host.ctx as unknown as { emit?: (name: string, payload: unknown) => void };
  try {
    ctx.emit?.(name, payload);
  } catch (error) {
    // Events are advisory; a listener failure must not fail a committed write.
    host.recordDiagnostic({
      level: "warn",
      event: "event.listener_failed",
      source: "core",
      op: name,
      message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)),
    });
  }
}

/** Remove duplicate PATH segments in one scope. */
export async function fixPath(
  host: CoreServiceHost,
  scope: string,
): Promise<ChangePlan | undefined> {
  await host.ready();
  const id = host.scopeId(scope);
  const entries = host.state.entries[id] ?? {};
  const path = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
  if (!path) return undefined;
  const windows = isWindowsPlatform();
  const seen = new Set<string>();
  const segments = splitPath(path.value, windows).filter((segment) => {
    const key = normalizeSegment(segment, windows);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const next = joinPath(segments);
  if (next === path.value) return undefined;
  return host.planSet(id, "PATH", next, {
    kind: "path",
    strategy: "replace",
    actor: "tool:env_diagnose",
  });
}

/**
 * Apply one external provider snapshot. The default `replace` mode matches a
 * full provider export and drops unlisted keys; `merge` updates only the keys
 * present in `values`. Vault references are never replaced by plaintext in
 * either mode.
 */
export async function commitExternal(
  host: CoreServiceHost,
  scope: string,
  values: Record<string, string>,
  options: { mode?: "replace" | "merge" } = {},
): Promise<number> {
  await host.ready();
  const mode = options.mode ?? "replace";
  if (mode !== "replace" && mode !== "merge") {
    throw new EnvError(ErrorCode.valueInvalid, `unknown external commit mode: ${String(mode)}`);
  }
  return host.commits.run(() => host.commitExternalEntries(scope, values, mode));
}

export async function commitExternalEntries(
  host: CoreServiceHost,
  scope: string,
  values: Record<string, string>,
  mode: "replace" | "merge",
): Promise<number> {
  const id = host.scopeId(scope);
  const node = ensureScope(host.state, id);
  if (node.readOnly) {
    throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
  }
  const before = host.state.entries[id] ?? {};
  const byId = new Map(Object.values(before).map((entry) => [keyId(entry.key), entry]));
  const entries: Record<string, EnvEntry> = mode === "merge" ? { ...before } : {};
  const warnings: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    const existing = byId.get(keyId(key));
    if (existing?.kind === "ref") {
      // The provider only exposes resolved plaintext. Re-importing it would
      // turn a vault reference into a literal secret, so keep the reference
      // and tell the caller the external value was not adopted.
      entries[existing.key] = existing;
      warnings.push(`kept vault reference for ${existing.key}; external plaintext ignored`);
      continue;
    }
    if (existing) {
      // Keep kind/strategy/priority: an external provider changed the value,
      // not how the layer contributes to the merge.
      const updated = {
        ...existing,
        value: createEntry(existing.key, value).value,
        updatedAt: host.stamp(),
        updatedBy: "provider",
      } as EnvEntry;
      entries[existing.key] = updated;
      byId.set(keyId(existing.key), updated);
    } else {
      const created = createEntry(key, value, { actor: "provider" });
      entries[created.key] = created;
      // Track the new key immediately. Otherwise a later key that differs
      // only by case would create a second entry in the same Windows scope.
      byId.set(keyId(created.key), created);
    }
  }
  const diff = host.diffFor(id, entries);
  const snapshot = await host.prepareSnapshot(id, before, "external");
  const previousRevision = host.state.revisions[id] ?? 0;
  const restore = {
    seq: host.state.seq,
    journal: [...host.state.journal],
    segments: structuredClone(host.state.journalSegments ?? {}),
  };
  try {
    host.state.entries[id] = entries;
    host.state.revisions[id] = previousRevision + 1;
    if (!isSessionScope(id)) {
      host.state.seq += 1;
      host.appendJournal({
        seq: host.state.seq,
        ts: host.stamp(),
        op: "external",
        scope: id,
        before: snapshot,
        after: String(host.state.revisions[id]),
        actor: "provider",
        result: "ok",
        warnings,
        keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
        diff,
      });
      await host.flushJournal();
    }
    await host.persist();
  } catch (error) {
    // The provider snapshot did not reach disk. Restore the pre-commit
    // entries and audit chain so a retry starts from the same revision.
    host.state.entries[id] = before;
    host.state.revisions[id] = previousRevision;
    host.state.seq = restore.seq;
    host.state.journal = restore.journal;
    host.state.journalSegments = restore.segments;
    try {
      await host.persist();
    } catch (restoreError) {
      // The original failure stays authoritative; restored memory is the
      // shape the next successful write will persist.
      host.recordDiagnostic({
        level: "warn",
        event: "external.restore_persist_failed",
        source: "core",
        op: "external",
        scope: id,
        keys: Object.keys(entries),
        message: sanitizeDiagnosticText(
          restoreError instanceof Error ? restoreError.message : String(restoreError),
        ),
      });
    }
    throw error;
  }
  host.emit("env/changed", {
    scope: id,
    keys: Object.keys(entries),
    revision: host.state.revisions[id],
    op: "external",
  });
  return host.state.revisions[id] ?? 0;
}
