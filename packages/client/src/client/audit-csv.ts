import type { AnyRecord } from "./types.js";

/**
 * Columns of the audit CSV export, in the order used by the page and tests.
 * Keeping this list beside the escaping helper makes the export shape explicit
 * instead of duplicating it in the React layer.
 */
export const AUDIT_CSV_COLUMNS = [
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
] as const;

/**
 * Escape one CSV cell and neutralise spreadsheet formula prefixes.
 *
 * Audit fields such as `actor` and `keys` can contain user-controlled text. A
 * cell beginning with `=`, `+`, `-`, `@`, tab or carriage return is treated as
 * a formula by common spreadsheet programs, so prefix it with an apostrophe
 * before quoting. The raw value is still preserved after the guard prefix.
 */
export function csvCell(value: unknown): string {
  const text = Array.isArray(value)
    ? value.join(" ")
    : value === undefined || value === null
      ? ""
      : String(value);
  const guarded = /^[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
  return /[",\n\r]/u.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

/** Render audit rows as an RFC-4180-style CSV document ending in a newline. */
export function buildAuditCsv(rows: readonly AnyRecord[]): string {
  const lines = [AUDIT_CSV_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(AUDIT_CSV_COLUMNS.map((column) => csvCell(row[column])).join(","));
  }
  return `${lines.join("\n")}\n`;
}
