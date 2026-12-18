import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
/** Plugin configuration for the tool surface. */
export interface Config {
    dryRunByDefault: boolean;
    revealRequiresApproval: boolean;
    defaultScope: string;
    syncUserScope: boolean;
    /** Deprecated compatibility key; machine sync follows the panel opt-in. */
    allowSystemWrite: boolean;
    /** Warn when a vault secret has not been rotated for this many days (0 disables). */
    vaultMaxAgeDays: number;
    /** Contribute active runtime homes to host model shells as DSH_* facts. */
    shellEnvContribution: boolean;
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
/** Plugin name used in logs. */
export declare const name = "dsh-env-tools";
/** Wait for the tool registry and the services the tools call. */
export declare const inject: string[];
/** Register the 44 model-facing tools. */
export declare function apply(ctx: Context, config: Config): void;
