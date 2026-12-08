import { EnvError, ErrorCode } from "./errors.js";
import { interpolateValues } from "./interpolate.js";
import { isPathKey, joinPath, keyId, splitPath } from "./path.js";
import type { EnvEntry, ResolvedValue, ScopeId } from "./types.js";

/** One scope's contribution to resolution, weakest first. */
export interface MergeLayer {
  scope: ScopeId;
  entries: Readonly<Record<string, EnvEntry>>;
}

/** Resolution output plus the keys that were contributed by several layers. */
export interface MergeResult {
  values: Map<string, ResolvedValue>;
  contributors: Map<string, ScopeId[]>;
}

/**
 * Resolve visible entries by applying layers in order.
 * PATH is composed segment-wise; other keys follow their strategy.
 */
export function resolveLayers(
  layers: readonly MergeLayer[],
  windows = process.platform === "win32",
): MergeResult {
  const values = new Map<string, ResolvedValue>();
  const contributors = new Map<string, ScopeId[]>();
  const pathSegments: string[] = [];
  let pathKind: ResolvedValue["kind"] = "path";
  let pathSecret = false;
  let pathSources: ScopeId[] = [];

  for (const layer of layers) {
    const entries = Object.values(layer.entries).sort((a, b) => a.priority - b.priority);
    for (const entry of entries) {
      const id = keyId(entry.key, windows);
      if (isPathKey(entry.key, windows)) {
        if (entry.strategy === "mask") {
          pathSegments.length = 0;
          pathSources = [];
          continue;
        }
        const incoming = splitPath(entry.value, windows);
        let next: string[];
        if (entry.strategy === "replace" || pathSegments.length === 0) {
          next = incoming;
        } else if (entry.strategy === "prepend") {
          next = [...incoming, ...pathSegments];
        } else {
          next = [...pathSegments, ...incoming];
        }
        pathSegments.length = 0;
        pathSegments.push(...next);
        pathKind = entry.kind;
        pathSecret = entry.kind === "secret";
        pathSources = [...pathSources, layer.scope];
        continue;
      }

      if (entry.strategy === "mask") {
        values.delete(id);
        contributors.delete(id);
        continue;
      }
      if (entry.strategy !== "replace") {
        throw new EnvError(
          ErrorCode.strategyInvalid,
          `strategy ${entry.strategy} is only valid for PATH, got key ${entry.key}`,
        );
      }

      const existing = values.get(id);
      values.set(id, {
        key: entry.key,
        value: entry.value,
        kind: entry.kind,
        secret: entry.kind === "secret",
        sources: existing ? [...existing.sources, layer.scope] : [layer.scope],
      });
      const list = contributors.get(id) ?? [];
      list.push(layer.scope);
      contributors.set(id, list);
    }
  }

  if (pathSegments.length > 0 || pathSources.length > 0) {
    values.set(keyId("PATH", windows), {
      key: "PATH",
      value: joinPath(pathSegments, windows),
      kind: pathKind,
      secret: pathSecret,
      sources: pathSources,
    });
    contributors.set(keyId("PATH", windows), pathSources);
  }

  interpolateValues(values, windows);
  return { values, contributors };
}

/** Build the resolution result for inspection. */
export function mergeLayers(layers: readonly MergeLayer[], windows?: boolean): MergeResult {
  return resolveLayers(layers, windows);
}
