/** One parsed variable line. */
export interface EnvFileRecord {
    key: string;
    value: string;
}
/** Output formats supported by export. */
export type EnvFileFormat = "json" | "dotenv" | "yaml";
/**
 * Parse a `.env` document. Supports comments, `export` prefixes, single and
 * double quotes (including quoted values that span lines), empty values and
 * duplicate keys (last one wins). Values are never executed or interpolated;
 * `${VAR}` stays literal.
 */
export declare function parseEnvFile(text: string): EnvFileRecord[];
/** Serialize a value map as a `.env` document. */
export declare function toDotenv(values: Readonly<Record<string, string>>): string;
/** Serialize a value map as a YAML mapping; every scalar is JSON-quoted. */
export declare function toYaml(values: Readonly<Record<string, string>>): string;
/** Render an exported value map in the requested format. */
export declare function formatEnvExport(values: Readonly<Record<string, string>>, format: EnvFileFormat): string;
