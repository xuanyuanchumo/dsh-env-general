import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
/** Behaviour switches shared by the env tools. */
export interface EnvToolOptions {
    dryRunByDefault: boolean;
    revealRequiresApproval: boolean;
    defaultScope: string;
    /** Mirror user-scope changes into the OS environment. */
    syncUserScope: boolean;
    /**
     * Deprecated compatibility key. Machine-scope sync now follows the panel
     * opt-in exposed by the core service; this value is accepted but ignored.
     */
    allowSystemWrite?: boolean;
    /** Rotation warning threshold in days; 0 disables the hint. */
    vaultMaxAgeDays?: number;
}
/** Build the seventeen env_* tools. */
export declare function envTools(ctx: Context, options: EnvToolOptions): ToolDefinition[];
