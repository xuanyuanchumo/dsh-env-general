import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EnvError, ErrorCode } from "dsh-env-core";

const execFileAsync = promisify(execFile);

/** Registry roots per scope. */
export const REGISTRY_PATHS = {
  user: "HKCU\\Environment",
  sys: "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
} as const;

export type WindowsScope = keyof typeof REGISTRY_PATHS;

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/(key|secret|token|password)/i.test(key)) delete env[key];
  }
  return env;
}

function classify(error: unknown): EnvError {
  const err = error as { code?: number; stderr?: string; message?: string };
  const text = `${err.stderr ?? ""} ${err.message ?? ""}`;
  if (/拒绝访问|Access is denied|access denied|0x5\b/i.test(text)) {
    return new EnvError(ErrorCode.elevationRequired, "writing this scope requires elevation");
  }
  return new EnvError(ErrorCode.providerFailed, `registry operation failed: ${text.trim()}`);
}

async function reg(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("reg.exe", args, {
      windowsHide: true,
      env: cleanEnv(),
      timeout: 15_000,
    });
    return stdout;
  } catch (error) {
    throw classify(error);
  }
}

/** Read one registry scope as a plain map. */
export async function readWindows(scope: WindowsScope): Promise<Record<string, string>> {
  const stdout = await reg(["query", REGISTRY_PATHS[scope]]);
  const values: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s{4}([\s\S]*)$/);
    if (!match) continue;
    const [, name, , value] = match;
    if (!name || value === undefined) continue;
    values[name] = value;
  }
  return values;
}

/** Apply set/unset operations to one registry scope and verify the result. */
export async function writeWindows(
  scope: WindowsScope,
  changes: { set: Record<string, string>; unset: readonly string[] },
): Promise<void> {
  const root = REGISTRY_PATHS[scope];
  for (const [key, value] of Object.entries(changes.set)) {
    const type = value.includes("%") ? "REG_EXPAND_SZ" : "REG_SZ";
    await reg(["add", root, "/v", key, "/t", type, "/d", value, "/f"]);
  }
  for (const key of changes.unset) {
    try {
      await reg(["delete", root, "/v", key, "/f"]);
    } catch (error) {
      if (
        error instanceof EnvError &&
        error.code === ErrorCode.providerFailed &&
        /找不到|unable to find|not find/i.test(error.message)
      ) {
        continue;
      }
      throw error;
    }
  }
  const after = await readWindows(scope);
  for (const [key, value] of Object.entries(changes.set)) {
    if ((after[key] ?? "") !== value) {
      throw new EnvError(ErrorCode.verifyFailed, `registry read-back mismatch for ${key}`);
    }
  }
  for (const key of changes.unset) {
    if (key in after) {
      throw new EnvError(ErrorCode.verifyFailed, `registry still contains ${key} after removal`);
    }
  }
}
