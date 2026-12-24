import { joinPath, normalizeSegment, splitPath } from "dsh-env-core";
import { adapterBinSubdir } from "./adapters.js";
import { legacyEnvKeys } from "./config.js";
import {
  cleanPathSegment,
  exeDirOf,
  exeSubdirOf,
  expandPathValue,
  renderPathSegment,
} from "./pathprobe.js";
import { WINDOWS } from "./platform.js";
import type { AdapterId, RuntimeSpec } from "./types.js";

/** Executable subdirectory of one runtime on this platform. */
export function exeSubdir(spec: RuntimeSpec, kind: AdapterId): string {
  return exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
}

/**
 * Managed PATH segments of every runtime: the literal home, the executable
 * directory and every rendered reference (primary plus secondary segments
 * such as CARGO_HOME/bin). Callers expand these against the activation env.
 */
export function managedSegments(
  specs: readonly RuntimeSpec[],
  managed: Record<string, string>,
  env: Record<string, string | undefined>,
): string[] {
  return Object.entries(managed).flatMap(([id, segment]) => {
    const spec = specs.find((item) => item.id === id);
    if (!spec) return [segment];
    const kind = spec.adapter && spec.adapter !== "auto" ? spec.adapter : "native";
    const sub = exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
    const templates =
      spec.pathSegments && spec.pathSegments.length > 0
        ? spec.pathSegments
        : [spec.pathTemplate ?? ""];
    const rendered = templates.map((template) =>
      renderPathSegment(spec.envKey, sub, WINDOWS, template),
    );
    const legacy = spec.pathTemplate
      ? [renderPathSegment(spec.envKey, sub, WINDOWS, spec.pathTemplate)]
      : [];
    // A built-in whose default home variable moved to `<TOOL>_HOME` may still
    // have `%DSH_<ID>_HOME%\...` segments from earlier releases. Recognize
    // both the raw and expanded legacy forms so one re-activation removes
    // them.
    const legacyDefault = legacyEnvKeys(spec).flatMap((key) => {
      const refs = templates.map((template) => renderPathSegment(key, sub, WINDOWS, template));
      if (spec.pathTemplate) {
        refs.push(renderPathSegment(key, sub, WINDOWS, spec.pathTemplate));
      }
      return [
        ...refs,
        ...refs.map((reference) => expandPathValue(reference, env, WINDOWS)),
        ...refs.map((reference) => expandPathValue(reference, { ...env, [key]: segment }, WINDOWS)),
      ];
    });
    return [
      segment,
      exeDirOf(segment, sub),
      // Earlier releases wrote the absolute executable directory; keep every
      // reference form in the removable set so old entries do not linger.
      ...rendered,
      ...legacy,
      ...rendered.map((reference) => expandPathValue(reference, env, WINDOWS)),
      ...legacy.map((reference) => expandPathValue(reference, env, WINDOWS)),
      ...legacyDefault,
    ];
  });
}

/** Expanded secondary segments (Rust cargo bin, Python Scripts) per family. */
export function companionSegments(
  specs: readonly RuntimeSpec[],
  managed: Record<string, string>,
  env: Record<string, string | undefined>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, home] of Object.entries(managed)) {
    const spec = specs.find((item) => item.id === id);
    if (!spec?.pathSegments || spec.pathSegments.length < 2) continue;
    const kind = spec.adapter && spec.adapter !== "auto" ? spec.adapter : "native";
    const sub = exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
    const scoped = { ...env, [spec.envKey]: home };
    const list: string[] = [];
    for (const [index, template] of spec.pathSegments.entries()) {
      if (index === 0) continue;
      const ref = renderPathSegment(spec.envKey, sub, WINDOWS, template);
      const expanded = expandPathValue(ref, scoped, WINDOWS);
      if (!expanded || expanded === ref) continue;
      list.push(expanded);
    }
    if (list.length > 0) out[id] = list;
  }
  return out;
}

/**
 * Environment used to expand PATH references: process env first, then every
 * managed home as a fallback, then the authoritative scope view, then adapter
 * extras and the activation home. The scope wins over stale ledger homes so
 * `%VAR%\bin` expands to the value the user actually has.
 */
export function activationEnv(
  specs: readonly RuntimeSpec[],
  values: Record<string, { value?: string } | undefined>,
  managed: Record<string, string>,
  spec: RuntimeSpec,
  home: string,
  extra: Record<string, string>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const [id, dir] of Object.entries(managed)) {
    const target = specs.find((item) => item.id === id);
    if (target) env[target.envKey] = dir;
  }
  for (const [key, entry] of Object.entries(values)) {
    if (entry?.value !== undefined) env[key] = entry.value;
  }
  Object.assign(env, extra);
  env[spec.envKey] = home;
  return env;
}

/** Drop managed/duplicate entries, then prepend every new segment in order. */
export function composePath(
  current: string,
  next: readonly string[],
  own: readonly string[],
  env: Record<string, string | undefined>,
): string {
  const keyOf = (segment: string): string => {
    const expanded = expandPathValue(cleanPathSegment(segment), env, WINDOWS);
    return normalizeSegment(expanded, WINDOWS);
  };
  const ownKeys = new Set(own.map(keyOf).filter(Boolean));
  const nextList: string[] = [];
  const seen = new Set<string>();
  for (const segment of next) {
    const key = keyOf(segment);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    nextList.push(segment);
  }
  const kept: string[] = [];
  for (const segment of splitPath(current, WINDOWS)) {
    const key = keyOf(segment);
    if (!key || ownKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    kept.push(segment);
  }
  return joinPath([...nextList, ...kept], WINDOWS);
}

/**
 * Keep package-manager shims ahead of the Node segment and keep ordinary
 * runtimes behind higher-priority managed segments. Unmanaged PATH entries
 * always stay after the managed block.
 */
export function orderPath(
  specs: readonly RuntimeSpec[],
  current: string,
  spec: RuntimeSpec,
  managed: Record<string, string>,
  env: Record<string, string | undefined>,
): string {
  const priority = spec.pathPriority ?? 0;
  const priorities = new Map<string, number>();
  for (const [id, home] of Object.entries(managed)) {
    const owner = specs.find((item) => item.id === id);
    if (!owner) continue;
    const ownerPriority = owner.pathPriority ?? 0;
    for (const segment of managedSegments(specs, { [id]: home }, env)) {
      const key = normalizeSegment(
        expandPathValue(cleanPathSegment(segment), env, WINDOWS),
        WINDOWS,
      );
      if (key) priorities.set(key, ownerPriority);
    }
  }
  const segments = splitPath(current, WINDOWS);
  if (segments.length < 2) return current;
  const primary = segments[0]!;
  const rest = segments.slice(1);
  const keyOf = (segment: string): string =>
    normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS);
  let index = 0;
  if (priority > 0) {
    const firstLower = rest.findIndex((segment) => {
      const ownerPriority = priorities.get(keyOf(segment));
      return ownerPriority !== undefined && ownerPriority < priority;
    });
    if (firstLower >= 0) index = firstLower;
  } else {
    let lastHigher = -1;
    for (const [indexInRest, segment] of rest.entries()) {
      const ownerPriority = priorities.get(keyOf(segment));
      if (ownerPriority !== undefined && ownerPriority > priority) lastHigher = indexInRest;
    }
    if (lastHigher >= 0) index = lastHigher + 1;
  }
  return joinPath([...rest.slice(0, index), primary, ...rest.slice(index)], WINDOWS);
}
