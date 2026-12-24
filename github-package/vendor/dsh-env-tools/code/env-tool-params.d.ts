export declare const scopeParam: {
    type: "string";
    description: string;
    required: true;
};
/**
 * Read tools accept an omitted scope and fall back to the plugin's
 * `defaultScope`. Write tools keep the scope required so a missing field can
 * never land a variable in an unexpected layer.
 */
export declare const readScopeParam: {
    type: "string";
    description: string;
};
export declare function csvCell(value: unknown): string;
export declare function journalCsv(records: readonly Record<string, unknown>[]): string;
export declare const dryRunParam: {
    type: "boolean";
    description: string;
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
export declare function parseBundleChanges(raw: unknown): BundleChangeRow[];
