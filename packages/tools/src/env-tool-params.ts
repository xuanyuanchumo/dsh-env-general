// R43: shared tool parameter schemas, CSV and env_bundle row validation.
import { EnvError, ErrorCode } from "dsh-env-core";

export const scopeParam = {
  type: "string" as const,
  description: "Scope id: sys, user, dshGlobal, profile, session or project.",
  required: true as const,
};

/**
 * Read tools accept an omitted scope and fall back to the plugin's
 * `defaultScope`. Write tools keep the scope required so a missing field can
 * never land a variable in an unexpected layer.
 */
export const readScopeParam = {
  type: "string" as const,
  description:
    "Scope id: sys, user, dshGlobal, profile, session or project. Defaults to the plugin defaultScope.",
};

export function csvCell(value: unknown): string {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\n\r]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function journalCsv(records: readonly Record<string, unknown>[]): string {
  const columns = [
    "seq",
    "ts",
    "op",
    "scope",
    "actor",
    "result",
    "before",
    "after",
    "keys",
    "warnings",
  ];
  const lines = [columns.join(",")];
  for (const record of records) {
    lines.push(
      columns
        .map((column) => {
          const value = record[column];
          if (Array.isArray(value)) return csvCell(value.join(" "));
          return csvCell(value);
        })
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

export const dryRunParam = {
  type: "boolean" as const,
  description: "Stage a plan without writing (default depends on plugin config).",
};

/** One validated env_bundle row; extra fields stay unknown for service validation. */
export interface BundleChangeRow {
  key: string;
  value?: string;
  kind?: unknown;
  strategy?: unknown;
  priority?: unknown;
  [field: string]: unknown;
}

/**
 * Defensively validate env_bundle rows. The public tool schema rejects bad
 * shapes first with INVALID_ARGS; this guard keeps direct/internal callers on
 * the same E_VALUE_INVALID contract before any core state is touched.
 */
export function parseBundleChanges(raw: unknown): BundleChangeRow[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new EnvError(ErrorCode.valueInvalid, "changes must contain at least one row");
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `changes[${index}] must be an object with a string key`,
      );
    }
    const row = entry as Record<string, unknown>;
    if (typeof row.key !== "string") {
      throw new EnvError(ErrorCode.valueInvalid, `changes[${index}].key must be a string`);
    }
    if (row.value !== undefined && typeof row.value !== "string") {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `changes[${index}].value must be a string when provided`,
      );
    }
    return row as BundleChangeRow;
  });
}
