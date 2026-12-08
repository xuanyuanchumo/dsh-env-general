/**
 * Vault helpers: translate `ref` entries to `ctx.credentials` references.
 * @module dsh-env-tools/vault
 */

import type { Context } from "@deepseek-ai/cordis";
import { EnvError, ErrorCode, type EnvEntry, keyId } from "dsh-env-core";

/** Structural face of the host credential provider; values never enter plugin state. */
export interface CredentialFace {
  resolve(ref: unknown): Promise<{ value: string; source?: string } | undefined>;
  describe?(ref: unknown): Promise<{ configured: boolean; source?: string; masked?: string }>;
  set(ref: unknown, value: string): Promise<void>;
  unset(ref: unknown): Promise<void>;
}

/** Structural face of the host approval service. */
export interface ApprovalFace {
  request(req: {
    agent: unknown;
    toolName: string;
    callId?: string;
    reason?: string;
    signal?: AbortSignal;
  }): Promise<string>;
}

/** Credential provider, when the host composes one. */
export function credentialsOf(ctx: Context): CredentialFace | undefined {
  return ctx.get?.("credentials", false) as CredentialFace | undefined;
}

/** Approval service, when the host composes one. */
export function approvalOf(ctx: Context): ApprovalFace | undefined {
  return ctx.get?.("approval", false) as ApprovalFace | undefined;
}

/** Deterministic vault address for one scoped variable. */
export function vaultRef(scope: string, key: string): string {
  const scopePart = scope.replace(/[^A-Za-z0-9]+/gu, "_").toUpperCase();
  const keyPart = key.replace(/[^A-Za-z0-9]+/gu, "_").toUpperCase();
  return `DSH_ENV_${scopePart}_${keyPart}`;
}

/** Resolve one vault reference; `undefined` when unconfigured or no provider exists. */
export async function resolveVaultRef(
  ctx: Context,
  ref: string,
): Promise<{ value: string; source?: string } | undefined> {
  const credentials = credentialsOf(ctx);
  if (!credentials) return undefined;
  try {
    return await credentials.resolve(ref as never);
  } catch {
    return undefined;
  }
}

/** Store one secret under a vault reference. */
export async function storeVaultRef(ctx: Context, ref: string, value: string): Promise<void> {
  const credentials = credentialsOf(ctx);
  if (!credentials) {
    throw new EnvError(
      ErrorCode.secretUnavailable,
      "the host does not expose ctx.credentials; cannot store this secret",
    );
  }
  if (value.length === 0) {
    throw new EnvError(ErrorCode.valueInvalid, "a stored secret must not be empty");
  }
  await credentials.set(ref as never, value);
}

/** Remove one vault reference; a missing record is a no-op. */
export async function removeVaultRef(ctx: Context, ref: string): Promise<void> {
  const credentials = credentialsOf(ctx);
  if (!credentials) {
    throw new EnvError(
      ErrorCode.secretUnavailable,
      "the host does not expose ctx.credentials; cannot remove this secret",
    );
  }
  await credentials.unset(ref as never);
}

/**
 * Replace `ref` entries with their vault values before an OS write.
 * Missing references are omitted and reported; plaintext never enters state.
 */
export async function materializeEntries(
  ctx: Context,
  entries: Readonly<Record<string, EnvEntry>>,
  keys: readonly string[],
): Promise<{ values: Map<string, string>; warnings: string[] }> {
  const values = new Map<string, string>();
  const warnings: string[] = [];
  const byKey = new Map(Object.values(entries).map((entry) => [keyId(entry.key), entry]));
  for (const key of keys) {
    const entry = byKey.get(keyId(key));
    if (!entry) continue;
    if (entry.kind !== "ref") {
      values.set(entry.key, entry.value);
      continue;
    }
    const resolved = await resolveVaultRef(ctx, entry.value);
    if (!resolved) {
      warnings.push(`${entry.key}: vault reference ${entry.value} is not configured`);
      continue;
    }
    values.set(entry.key, resolved.value);
  }
  return { values, warnings };
}

/** Reveal approval gate shared by `env_get` and vault tools. */
export async function approveReveal(
  ctx: Context,
  exec: unknown,
  options: { revealRequiresApproval: boolean; confirmReveal?: boolean },
  toolName: string,
  reason: string,
): Promise<boolean> {
  if (!options.revealRequiresApproval) return true;
  const approval = approvalOf(ctx);
  const agent = (exec as { agent?: unknown } | undefined)?.agent;
  if (approval && agent) {
    const outcome = await approval.request({
      agent,
      toolName,
      callId: (exec as { callId?: string } | undefined)?.callId,
      reason,
    });
    return outcome === "allowed-once";
  }
  return options.confirmReveal === true;
}
