/**
 * Payload for a user-confirmed runtime switch.
 *
 * `runtime_use` defaults to a dry run for agent callers. A click on a confirmed
 * version button is an explicit write, so the panel must opt out of that
 * default; keeping the arguments here prevents the two call sites drifting.
 */
export function runtimeUseArgs(
  runtimeId: string,
  version: string,
  scope: string,
  force = false,
): { runtimeId: string; version: string; scope: string; force: boolean; dryRun: false } {
  return { runtimeId, version, scope, force: force === true, dryRun: false };
}
