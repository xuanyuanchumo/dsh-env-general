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
/**
 * Windows variable names are case-insensitive: importing two spellings of the
 * same key, or a spelling that already exists in the scope, would overwrite
 * one of them. POSIX keeps them distinct. Extracted so both branches stay
 * testable on either host platform.
 */
export declare function importCaseConflict(windows: boolean, key: string, twin: string | undefined, clash: string | undefined): string | undefined;
/** Build the eighteen env_* tools. */
export declare function envTools(ctx: Context, options: EnvToolOptions): ToolDefinition[];
