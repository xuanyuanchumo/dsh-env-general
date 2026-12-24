import { type SystemSafetyReport } from "./safety.js";
import type { SafetyReportOptions } from "./service-contract.js";
import type { SystemServiceHost } from "./system-service-host.js";
/**
 * Read-only safety posture: which keys the guard protects, the limits it
 * enforces, and a values-free risk inspection of every writable PATH.
 *
 * The report never returns a full PATH value; findings name the segment that
 * triggered them, which is enough to act on in the panel.
 */
export declare function safetyReport(host: SystemServiceHost, options?: SafetyReportOptions): Promise<SystemSafetyReport>;
