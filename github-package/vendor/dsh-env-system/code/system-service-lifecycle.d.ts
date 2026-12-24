import { type ElevationStatus } from "./elevation.js";
import { type OsSnapshotMeta } from "./snapshot.js";
import type { SystemServiceHost } from "./system-service-host.js";
/**
 * Kick the deferred startup scan and return a disposer. The timer is
 * intentionally short but asynchronous: service registration must finish
 * before the first registry query, and an unref'd timer cannot hold the host
 * process open during shutdown.
 */
export declare function start(host: SystemServiceHost): () => void;
/**
 * Values-free description of the host's elevation state. Desktop hosts get
 * an exact executable path and a manual PowerShell relaunch command; CLI
 * and non-Windows hosts keep the generic manual guidance.
 */
export declare function elevation(host: SystemServiceHost): Promise<ElevationStatus>;
/** Whether this process has the OS privilege needed for machine writes. */
export declare function isElevated(host: SystemServiceHost): Promise<boolean>;
/** Platform and supported scopes. */
export declare function capabilities(host: SystemServiceHost): {
    platform: NodeJS.Platform;
    reads: string[];
    writes: string[];
};
/**
 * Directory that owns pre-write snapshots (R1) and scope locks (R3).
 * Prefers an injected deps value (hermetic tests), then the core service's
 * `dataDir`. Uses the owner context because Cordis rebinds `this.ctx` to
 * the caller when the service is invoked through another plugin.
 */
export declare function dataDir(host: SystemServiceHost): string | undefined;
/**
 * The registry is writable only when a human enabled the session-only panel
 * opt-in on the core service. The provider never turns this on by itself;
 * the legacy `allowSystemWrite` config key is accepted but ignored.
 */
export declare function machineAllowed(host: SystemServiceHost): boolean;
/** Drop cached OS values after a write or a cross-process change. */
export declare function invalidate(host: SystemServiceHost): void;
/** Sanitized copy of the current process environment. */
export declare function childEnv(host: SystemServiceHost): NodeJS.ProcessEnv;
/** Values-free metadata of retained OS snapshots (optionally one scope). */
export declare function osSnapshots(host: SystemServiceHost, scope?: "user" | "sys"): Promise<OsSnapshotMeta[]>;
