/** How the current DSH host was launched. */
export type ElevationMode = "desktop" | "cli" | "unsupported";
/** Why a guided elevated relaunch is not available. */
export type RelaunchBlock = "already-elevated" | "not-windows" | "not-desktop" | "generic-process" | "missing-executable";
/** Values-free description of the host's elevation options. */
export interface ElevationStatus {
    platform: NodeJS.Platform;
    mode: ElevationMode;
    elevated: boolean;
    /** Desktop executable the user must relaunch elevated; desktop mode only. */
    appPath?: string;
    /** Process name shown for diagnostics (basename without `.exe`). */
    processName?: string;
    /** True when a concrete manual relaunch command can be offered. */
    canRelaunch: boolean;
    /** Manual PowerShell command; present only when {@link canRelaunch} is true. */
    command?: string;
    /** Machine-readable reason when `canRelaunch` is false. */
    reason?: RelaunchBlock;
}
/** Inputs for {@link describeElevation}; all injectable for tests. */
export interface ElevationInput {
    platform: NodeJS.Platform;
    elevated: boolean;
    env?: NodeJS.ProcessEnv;
    execPath?: string;
    versions?: NodeJS.ProcessVersions;
    /** True only for the desktop's IPC-attached Node-mode child. */
    ipc?: boolean;
    exists?: (path: string) => boolean;
}
/** Describe the host without side effects. */
export declare function describeElevation(input: ElevationInput): ElevationStatus;
