// R43: config domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { resolve as resolvePath } from "node:path";
import { EnvError, ErrorCode } from "dsh-env-core";
import { adapterAvailable, adapterRoot } from "./adapters.js";
import {
  ADAPTER_KINDS,
  type AdapterId,
  type AdapterKind,
  type RuntimeConfigurePatch,
  type RuntimeSpec,
  type RuntimeView,
} from "./types.js";
import { compareVersions } from "./versions.js";
import { WINDOWS } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "active"
  | "adapter"
  | "adapterCache"
  | "allSpecs"
  | "configureRuntime"
  | "doc"
  | "emit"
  | "installedVersions"
  | "invalidateRuntime"
  | "isSelected"
  | "list"
  | "loaded"
  | "nativeLocations"
  | "preferredAdapters"
  | "readOsScopeValues"
  | "root"
  | "rootCache"
  | "runCommand"
  | "saveDoc"
  | "sourceIndex"
  | "sourceViews"
  | "spec"
  | "specs"
>;

export function preferredAdapters(host: Host, spec: RuntimeSpec): AdapterId[] {
  if (spec.id === "node") return ["nvm", "fnm", "volta"];
  if (spec.id === "java") return ["sdkman"];
  if (spec.id === "python") return ["pyenv", "pyenv-win"];
  if (spec.id === "go") return ["gvm"];
  if (spec.id === "rust") return ["rustup"];
  return ["native"];
}

export async function adapter(host: Host, spec: RuntimeSpec): Promise<AdapterId> {
  const configured = spec.adapter ?? "auto";
  if (configured !== "auto") return configured;
  const cached = host.adapterCache.get(spec.id);
  if (cached) return cached;
  const resolved = (async (): Promise<AdapterId> => {
    for (const preferred of host.preferredAdapters(spec)) {
      if (preferred === "native") return "native";
      if (await adapterAvailable(preferred, host.runCommand)) return preferred;
    }
    return "native";
  })();
  host.adapterCache.set(spec.id, resolved);
  return resolved;
}

export async function root(host: Host, spec: RuntimeSpec): Promise<string> {
  const kind = await host.adapter(spec);
  if (kind === "native") return spec.root;
  const cached = host.rootCache.get(kind);
  if (cached) return cached;
  const resolved = adapterRoot(kind, host.runCommand);
  host.rootCache.set(kind, resolved);
  return resolved;
}

export async function list(host: Host): Promise<RuntimeView[]> {
  await host.loaded;
  const rows: RuntimeView[] = [];
  const [sysValues, userValues] = await Promise.all([
    host.readOsScopeValues("sys"),
    host.readOsScopeValues("user"),
  ]);
  const osValues = { sys: sysValues, user: userValues };
  for (const base of host.allSpecs()) {
    const spec = host.spec(base.id);
    const installed = await host.installedVersions(spec);
    const adapter = await host.adapter(spec);
    const root = await host.root(spec);
    const nativeRoot = resolvePath(spec.root);
    const nativeInstalled = [...(await host.nativeLocations(spec)).keys()].sort((a, b) =>
      compareVersions(b, a),
    );
    const builtin = host.specs.find((item) => item.id === base.id);
    rows.push({
      ...spec,
      adapter,
      adapterSetting: spec.adapter ?? "auto",
      defaultAdapter: builtin?.adapter,
      adapterOverride: host.doc.adapterOverrides?.[spec.id],
      root,
      nativeRoot,
      ...(adapter === "native" ? {} : { adapterRoot: resolvePath(root) }),
      nativeInstalled,
      defaultRoot: builtin?.root,
      rootOverride: host.doc.rootOverrides?.[spec.id],
      defaultEnvKey: builtin?.envKey,
      envKeyOverride: host.doc.envKeyOverrides?.[spec.id],
      extraRoots: host.doc.extraRoots?.[spec.id] ?? [],
      installed,
      active: await host.active(spec, osValues),
      locked: host.doc.locks?.[spec.id],
      selected: host.isSelected(spec.id),
      custom: (host.doc.custom ?? []).some((item) => item.id === spec.id),
      sources: host.sourceViews(spec),
    });
  }
  return rows;
}

export function allSpecs(host: Host): RuntimeSpec[] {
  return [...host.specs, ...(host.doc.custom ?? [])];
}

export function isSelected(host: Host, id: string): boolean {
  return host.doc.selected === undefined || host.doc.selected.includes(id);
}

export async function chosen(host: Host): Promise<string[]> {
  await host.loaded;
  return host.doc.selected === undefined
    ? host.allSpecs().map((item) => item.id)
    : [...host.doc.selected];
}

export async function select(host: Host, ids: string[]): Promise<RuntimeView[]> {
  await host.loaded;
  const known = new Set(host.allSpecs().map((item) => item.id));
  const next = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  for (const id of next) {
    if (!known.has(id)) throw new EnvError(ErrorCode.versionNotFound, `unknown runtime: ${id}`);
  }
  host.doc.selected = next;
  await host.saveDoc();
  return host.list();
}

export function spec(host: Host, id: string): RuntimeSpec {
  const found = host.allSpecs().find((item) => item.id === id);
  if (!found) throw new EnvError(ErrorCode.versionNotFound, `unknown runtime: ${id}`);
  const builtin = host.specs.some((item) => item.id === id);
  const override = builtin ? host.doc.rootOverrides?.[id] : undefined;
  const envKeyOverride = builtin ? host.doc.envKeyOverrides?.[id] : undefined;
  const adapterOverride = builtin ? host.doc.adapterOverrides?.[id] : undefined;
  const extra = builtin ? (host.doc.extraRoots?.[id] ?? []) : [];
  let merged: RuntimeSpec = {
    ...found,
    installRoots: [...new Set([...(found.installRoots ?? []), ...extra])],
  };
  if (override) merged = { ...merged, root: override };
  if (envKeyOverride) merged = { ...merged, envKey: envKeyOverride };
  if (adapterOverride) merged = { ...merged, adapter: adapterOverride };
  return merged;
}

export async function configureRuntime(
  host: Host,
  id: string,
  patch: RuntimeConfigurePatch,
): Promise<RuntimeView> {
  await host.loaded;
  const base = host.specs.find((item) => item.id === id);
  if (!base) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `${id} is a custom runtime; edit its fields with runtime_add`,
    );
  }
  const current = host.spec(id);
  let nextAdapterSetting: AdapterKind = current.adapter ?? "auto";
  if ("adapter" in patch) {
    const raw = patch.adapter?.trim() || "";
    if (!raw) {
      nextAdapterSetting = base.adapter ?? "auto";
    } else if (!(ADAPTER_KINDS as readonly string[]).includes(raw)) {
      throw new EnvError(ErrorCode.valueInvalid, `invalid adapter: ${raw}`);
    } else {
      nextAdapterSetting = raw as AdapterKind;
    }
  }
  let nextEnvKey = current.envKey;
  if ("envKey" in patch) {
    const raw = patch.envKey?.trim() || "";
    if (!raw) {
      nextEnvKey = base.envKey;
    } else {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(raw) || raw.toUpperCase() === "PATH") {
        throw new EnvError(ErrorCode.valueInvalid, `invalid envKey: ${raw}`);
      }
      const normalized = WINDOWS ? raw.toLowerCase() : raw;
      const conflict = host.allSpecs().some((other) => {
        if (other.id === id) return false;
        const otherSpec = host.spec(other.id);
        const keys = [otherSpec.envKey, ...(otherSpec.env ?? []).map((item) => item.key)];
        return keys.some((key) => (WINDOWS ? key.toLowerCase() : key) === normalized);
      });
      if (conflict) {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `envKey conflicts with another runtime variable: ${raw}`,
        );
      }
      nextEnvKey = raw;
    }
  }
  let nextRootOverride = host.doc.rootOverrides?.[id];
  if ("root" in patch) {
    const raw = patch.root?.trim() || "";
    if (!raw) {
      nextRootOverride = undefined;
    } else {
      nextRootOverride = resolvePath(raw);
    }
  }
  const candidate: RuntimeSpec = {
    ...current,
    root: nextRootOverride ?? base.root,
    envKey: nextEnvKey,
    adapter: nextAdapterSetting,
  };
  host.adapterCache.delete(id);
  const resolved = await host.adapter(candidate);
  // The probe result is only for validating this patch; cached lookup must
  // follow the persisted document once the patch succeeds or fails.
  host.adapterCache.delete(id);
  if (resolved !== "native") {
    if ("root" in patch && patch.root?.trim()) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `${id} is managed by ${resolved}; its install root belongs to that version manager`,
      );
    }
    // A root override only has meaning for the native adapter; keep the
    // persisted state consistent when a family is switched to a manager.
    nextRootOverride = undefined;
  }
  if ("root" in patch || resolved !== "native") {
    if (!nextRootOverride || resolvePath(nextRootOverride) === resolvePath(base.root)) {
      if (host.doc.rootOverrides) delete host.doc.rootOverrides[id];
    } else {
      host.doc.rootOverrides = { ...host.doc.rootOverrides, [id]: nextRootOverride };
    }
  }
  if (nextEnvKey === base.envKey) {
    if (host.doc.envKeyOverrides) delete host.doc.envKeyOverrides[id];
  } else {
    host.doc.envKeyOverrides = { ...host.doc.envKeyOverrides, [id]: nextEnvKey };
  }
  if (nextAdapterSetting === (base.adapter ?? "auto")) {
    if (host.doc.adapterOverrides) delete host.doc.adapterOverrides[id];
  } else {
    host.doc.adapterOverrides = { ...host.doc.adapterOverrides, [id]: nextAdapterSetting };
  }
  for (const key of ["rootOverrides", "envKeyOverrides", "adapterOverrides"] as const) {
    const map = host.doc[key];
    if (map && Object.keys(map).length === 0) delete host.doc[key];
  }
  await host.saveDoc();
  host.invalidateRuntime(id);
  return (await host.list()).find((row) => row.id === id)!;
}

export async function setInstallRoot(
  host: Host,
  id: string,
  root: string | null,
): Promise<RuntimeView> {
  return host.configureRuntime(id, { root });
}

export async function addInstallRoot(host: Host, id: string, root: string): Promise<RuntimeView> {
  await host.loaded;
  const base = host.specs.find((item) => item.id === id);
  if (!base) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `${id} is a custom runtime; edit its install roots with runtime_add`,
    );
  }
  const spec = host.spec(id);
  const raw = root.trim();
  if (!raw) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
  const target = resolvePath(raw);
  const configured = [...(spec.installRoots ?? []), spec.root].map((item) => resolvePath(item));
  if (configured.some((item) => item === target)) {
    throw new EnvError(ErrorCode.valueInvalid, `${target} is already an install root`);
  }
  const current = host.doc.extraRoots?.[id] ?? [];
  if (current.length >= 8) {
    throw new EnvError(ErrorCode.valueInvalid, "at most 8 extra install roots are allowed");
  }
  host.doc.extraRoots = { ...host.doc.extraRoots, [id]: [...current, target] };
  await host.saveDoc();
  host.invalidateRuntime(id);
  return (await host.list()).find((row) => row.id === id)!;
}

export async function removeInstallRoot(
  host: Host,
  id: string,
  root: string,
): Promise<RuntimeView> {
  await host.loaded;
  const raw = root.trim();
  if (!raw) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
  const target = resolvePath(raw);
  const current = host.doc.extraRoots?.[id] ?? [];
  const next = current.filter((item) => resolvePath(item) !== target);
  if (next.length === current.length) {
    throw new EnvError(ErrorCode.valueInvalid, `${target} is not a user-added install root`);
  }
  if (next.length > 0) host.doc.extraRoots = { ...host.doc.extraRoots, [id]: next };
  else if (host.doc.extraRoots) delete host.doc.extraRoots[id];
  await host.saveDoc();
  host.invalidateRuntime(id);
  return (await host.list()).find((row) => row.id === id)!;
}

export async function addRuntime(host: Host, spec: RuntimeSpec): Promise<RuntimeView> {
  await host.loaded;
  if (!spec.id || !/^[a-z][a-z0-9_-]*$/u.test(spec.id)) {
    throw new EnvError(ErrorCode.valueInvalid, `invalid runtime id: ${spec.id}`);
  }
  if (host.specs.some((item) => item.id === spec.id)) {
    throw new EnvError(ErrorCode.valueInvalid, `${spec.id} is a built-in runtime`);
  }
  if (!spec.envKey || !spec.root || !spec.exe) {
    throw new EnvError(ErrorCode.valueInvalid, "envKey, root and exe are required");
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(spec.envKey) || spec.envKey.toUpperCase() === "PATH") {
    throw new EnvError(ErrorCode.valueInvalid, `invalid envKey: ${spec.envKey}`);
  }
  const seenEnv = new Set<string>();
  for (const item of spec.env ?? []) {
    const key = item.key.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) {
      throw new EnvError(ErrorCode.valueInvalid, `invalid auxiliary env key: ${item.key}`);
    }
    if (key.toUpperCase() === "PATH" || key === spec.envKey) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `auxiliary env key conflicts with a reserved variable: ${key}`,
      );
    }
    const normalized = WINDOWS ? key.toLowerCase() : key;
    if (seenEnv.has(normalized)) {
      throw new EnvError(ErrorCode.valueInvalid, `duplicate auxiliary env key: ${key}`);
    }
    seenEnv.add(normalized);
  }
  if (!Array.isArray(spec.versionArgs) || spec.versionArgs.length === 0) {
    throw new EnvError(ErrorCode.valueInvalid, "versionArgs must not be empty");
  }
  host.doc.custom = [...(host.doc.custom ?? []).filter((item) => item.id !== spec.id), spec];
  if (host.doc.rootOverrides) delete host.doc.rootOverrides[spec.id];
  if (host.doc.envKeyOverrides) delete host.doc.envKeyOverrides[spec.id];
  if (host.doc.adapterOverrides) delete host.doc.adapterOverrides[spec.id];
  if (host.doc.extraRoots) delete host.doc.extraRoots[spec.id];
  await host.saveDoc();
  host.invalidateRuntime(spec.id);
  host.sourceIndex.invalidate(spec.id);
  const adapter = await host.adapter(spec);
  const root = await host.root(spec);
  return {
    ...spec,
    adapter,
    adapterSetting: spec.adapter ?? "auto",
    adapterOverride: host.doc.adapterOverrides?.[spec.id],
    root,
    nativeRoot: resolvePath(spec.root),
    ...(adapter === "native" ? {} : { adapterRoot: resolvePath(root) }),
    nativeInstalled: [...(await host.nativeLocations(spec)).keys()].sort((a, b) =>
      compareVersions(b, a),
    ),
    rootOverride: host.doc.rootOverrides?.[spec.id],
    envKeyOverride: host.doc.envKeyOverrides?.[spec.id],
    extraRoots: host.doc.extraRoots?.[spec.id] ?? [],
    installed: await host.installedVersions(spec),
    active: await host.active(spec),
    locked: host.doc.locks?.[spec.id],
    selected: host.isSelected(spec.id),
    custom: true,
    sources: host.sourceViews(spec),
  };
}

export async function removeRuntime(
  host: Host,
  id: string,
  options: { force?: boolean } = {},
): Promise<{ runtimeId: string; removed: boolean }> {
  await host.loaded;
  if (host.specs.some((item) => item.id === id)) {
    throw new EnvError(ErrorCode.valueInvalid, `${id} is a built-in runtime`);
  }
  const spec = host.spec(id);
  const installed = await host.installedVersions(spec).catch(() => [] as string[]);
  if (installed.length > 0 && options.force !== true) {
    throw new EnvError(
      ErrorCode.stateInconsistent,
      `${id} still has ${installed.length} installed version(s); pass force to forget it`,
    );
  }
  host.doc.custom = (host.doc.custom ?? []).filter((item) => item.id !== id);
  if (host.doc.locks) delete host.doc.locks[id];
  if (host.doc.installs) delete host.doc.installs[id];
  if (host.doc.rootOverrides) delete host.doc.rootOverrides[id];
  if (host.doc.envKeyOverrides) delete host.doc.envKeyOverrides[id];
  if (host.doc.adapterOverrides) delete host.doc.adapterOverrides[id];
  if (host.doc.extraRoots) delete host.doc.extraRoots[id];
  delete host.doc.sources[id];
  host.sourceIndex.forgetSequences(id);
  await host.saveDoc();
  host.invalidateRuntime(id);
  host.sourceIndex.invalidate(id);
  host.emit("runtime/removed-family", { runtimeId: id });
  return { runtimeId: id, removed: true };
}
