import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseVersion } from "./versions.js";

export const execFileAsync = promisify(execFile);

export const WINDOWS = process.platform === "win32";
export const EXE = WINDOWS ? ".exe" : "";
/** Upper bound on manual probe directories kept in `runtime.json`. */
export const MAX_MANUAL_ROOTS = 64;

/** Numeric major component of a semantic version, if one can be parsed. */
export function majorOf(version: string | undefined): number | undefined {
  if (!version) return undefined;
  const parsed = parseVersion(version);
  if (!parsed) return undefined;
  const major = Number.parseInt(parsed.split(".")[0] ?? "", 10);
  return Number.isFinite(major) ? major : undefined;
}
