import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
/** Behaviour switches shared by the env tools. */
export interface EnvToolOptions {
    dryRunByDefault: boolean;
    revealRequiresApproval: boolean;
    defaultScope: string;
    /** Mirror user-scope changes into the OS environment. */
    syncUserScope: boolean;
    /** Mirror machine-scope changes into HKLM/system environment. */
    allowSystemWrite?: boolean;
}
/** Build the seventeen env_* tools. */
export declare function envTools(ctx: Context, options: EnvToolOptions): ToolDefinition[];
