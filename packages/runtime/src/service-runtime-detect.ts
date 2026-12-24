// R43: runtimeDetect domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { readdir, stat } from "node:fs/promises";
import { keyId } from "dsh-env-core";
import { sanitizeEnv } from "dsh-env-system";
import { parseVersion } from "./versions.js";
import { WINDOWS, execFileAsync } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "binaryPath"
  | "config"
  | "core"
  | "currentWithOs"
  | "exists"
  | "installedVersions"
  | "loaded"
  | "readOsScopeValues"
  | "resolveOnPath"
  | "spec"
  | "versionFromEnvValues"
  | "versionOfSegment"
>;

export async function safeReaddir(host: Host, dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

export async function isDirectory(host: Host, path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function detect(
  host: Host,
  id: string,
): Promise<{ version: string; path: string; raw: string } | undefined> {
  await host.loaded;
  const spec = host.spec(id);
  for (const version of await host.installedVersions(spec)) {
    const binary = await host.binaryPath(spec, version);
    if (!(await host.exists(binary))) continue;
    try {
      const needsShell = WINDOWS && /\.(cmd|bat)$/i.test(binary);
      const command = needsShell ? (process.env.ComSpec ?? "cmd.exe") : binary;
      const args = needsShell
        ? ["/d", "/s", "/c", `"${binary}" ${spec.versionArgs.map((arg) => `"${arg}"`).join(" ")}`]
        : spec.versionArgs;
      const { stdout, stderr } = await execFileAsync(command, args, {
        windowsHide: spec.probeHidden !== false,
        timeout: host.config.probeTimeoutMs,
        env: sanitizeEnv(process.env),
      });
      const raw = `${stdout} ${stderr}`.trim();
      const detected = parseVersion(raw);
      if (detected) return { version: detected, path: binary, raw };
    } catch {
      // A broken install must not hide the remaining candidates.
    }
  }
  const onPath = await host
    .resolveOnPath(id, { verify: true, scope: "user" })
    .catch(() => undefined);
  if (onPath?.dir && onPath.version) {
    return { version: onPath.version, path: onPath.exePath ?? onPath.dir, raw: onPath.version };
  }
  const fromEnv = process.env[spec.envKey];
  if (fromEnv) {
    const detected = parseVersion(fromEnv);
    if (detected) return { version: detected, path: fromEnv, raw: fromEnv };
  }
  return undefined;
}

export async function currentWithOs(
  host: Host,
  id: string,
  scope: string,
  preloaded?: Record<string, string>,
): Promise<string | undefined> {
  const spec = host.spec(id);
  const scopeKind = scope.split(":", 1)[0];
  if (scopeKind === "user" || scopeKind === "sys") {
    const values = preloaded ?? (await host.readOsScopeValues(scopeKind));
    if (values) {
      const fromOs = await host.versionFromEnvValues(spec, values);
      if (fromOs) return fromOs;
    }
  }
  const core = host.core();
  const ledger = await core.ledger(scope);
  const managed = ledger.managed[id];
  if (managed) return host.versionOfSegment(managed);
  const resolved = await core.resolve(scope);
  const value = resolved.values[keyId(spec.envKey)]?.value;
  return value ? (parseVersion(value) ?? value) : undefined;
}

export async function current(host: Host, id: string, scope: string): Promise<string | undefined> {
  return host.currentWithOs(id, scope);
}

export async function currentMany(
  host: Host,
  ids: readonly string[],
  scope: string,
): Promise<Record<string, string | undefined>> {
  const scopeKind = scope.split(":", 1)[0];
  const preloaded =
    scopeKind === "user" || scopeKind === "sys"
      ? await host.readOsScopeValues(scopeKind)
      : undefined;
  const values: Record<string, string | undefined> = {};
  for (const id of ids) values[id] = await host.currentWithOs(id, scope, preloaded);
  return values;
}
