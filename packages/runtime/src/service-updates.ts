// R43: updates domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { EnvError, ErrorCode } from "dsh-env-core";
import { type UpdateCheck, type UpdateReport, type UpdateResult } from "./types.js";
import { compareVersions } from "./versions.js";
import { majorOf } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "allSpecs"
  | "config"
  | "current"
  | "doc"
  | "install"
  | "loaded"
  | "spec"
  | "updateOf"
  | "use"
  | "versions"
>;

export async function checkUpdates(
  host: Host,
  options: { runtimeIds?: string[]; prerelease?: boolean; concurrency?: number } = {},
): Promise<UpdateReport> {
  await host.loaded;
  const requested = [...new Set((options.runtimeIds ?? []).map((id) => id.trim()).filter(Boolean))];
  const ids = requested.length ? requested : host.allSpecs().map((spec) => spec.id);
  const collected: Array<{ index: number; row: UpdateCheck }> = [];
  const warnings: string[] = [];
  let cursor = 0;
  const limit = Math.max(1, Math.min(options.concurrency ?? 4, ids.length));
  const worker = async (): Promise<void> => {
    while (cursor < ids.length) {
      const index = cursor;
      cursor += 1;
      const id = ids[index]!;
      try {
        collected.push({ index, row: await host.updateOf(id, options.prerelease === true) });
      } catch (error) {
        const message = (error as Error).message;
        warnings.push(`${id}: ${message}`);
        collected.push({
          index,
          row: {
            runtimeId: id,
            displayName: id,
            status: "unavailable",
            currentSource: "none",
            warning: message,
          },
        });
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, () => worker()));
  const runtimes = collected.sort((left, right) => left.index - right.index).map((row) => row.row);
  return { checkedAt: new Date().toISOString(), runtimes, warnings };
}

export async function update(
  host: Host,
  id: string,
  options: {
    scope: string;
    apply?: boolean;
    allowMajor?: boolean;
    force?: boolean;
    prerelease?: boolean;
    sourceId?: string;
    signal?: AbortSignal;
    onProgress?: (line: string) => void;
  },
): Promise<UpdateResult> {
  await host.loaded;
  const { versions, warning } = await host.versions(id, {
    prerelease: options.prerelease === true,
  });
  const installed = versions
    .filter((row) => row.installed)
    .map((row) => row.version)
    .sort((a, b) => compareVersions(b, a));
  const scoped = await host.current(id, options.scope);
  const current = scoped ?? versions.find((row) => row.active)?.version ?? installed[0];
  if (!current) {
    throw new EnvError(
      ErrorCode.versionNotFound,
      `${id} has no current version; install and select a version before updating`,
    );
  }
  const currentMajor = majorOf(current);
  const sameMajorRow = versions.find((row) => majorOf(row.version) === currentMajor);
  const latestSameMajor =
    sameMajorRow && compareVersions(sameMajorRow.version, current) > 0
      ? sameMajorRow.version
      : current;
  const latestRow = versions[0];
  const nextMajor =
    latestRow && majorOf(latestRow.version) !== currentMajor ? latestRow.version : undefined;
  const base = { runtimeId: id, scope: options.scope, current, latest: latestSameMajor };

  if (host.config.offline) {
    return { ...base, status: "unavailable", warning: "offline mode skips remote indexes" };
  }
  if (!latestRow || (warning && !versions.some((row) => !row.installed))) {
    return {
      ...base,
      status: "unavailable",
      warning: warning ?? "no version rows",
    };
  }
  if (currentMajor === undefined) {
    return {
      ...base,
      status: "unavailable",
      warning: `cannot parse a major version from ${current}`,
    };
  }

  const targetRow = options.allowMajor
    ? latestRow && compareVersions(latestRow.version, current) > 0
      ? latestRow
      : undefined
    : versions.find(
        (row) => majorOf(row.version) === currentMajor && compareVersions(row.version, current) > 0,
      );
  if (!targetRow) {
    return nextMajor
      ? { ...base, status: "major-available", nextMajor, warning }
      : { ...base, status: "current", warning };
  }
  const target = targetRow.version;
  const installedBefore = targetRow.installed === true;
  const resultBase: UpdateResult = {
    ...base,
    status: options.apply === true ? "updated" : "preview",
    target,
    installed: installedBefore,
    nextMajor,
    warning,
  };
  if (options.apply !== true) return resultBase;

  const locked = host.doc.locks?.[id];
  if (locked && locked !== target && options.force !== true) {
    throw new EnvError(
      ErrorCode.versionLocked,
      `${id} is locked to ${locked}; update with force or unlock it first`,
    );
  }
  if (!installedBefore) {
    await host.install(id, target, options.sourceId, options.signal, options.onProgress);
  }
  const activation = await host.use(id, target, options.scope, {
    force: options.force,
    actor: "tool:runtime_update",
  });
  return { ...resultBase, installed: true, activation };
}

export async function updateOf(host: Host, id: string, prerelease: boolean): Promise<UpdateCheck> {
  const spec = host.spec(id);
  const { versions, warning } = await host.versions(id, { prerelease });

  const active = versions.find((row) => row.active)?.version;
  const installed = versions
    .filter((row) => row.installed)
    .map((row) => row.version)
    .sort((a, b) => compareVersions(b, a));
  const current = active ?? installed[0];
  const currentSource: UpdateCheck["currentSource"] = active
    ? "active"
    : current
      ? "installed"
      : "none";
  const latestRow = versions[0];
  const latest = latestRow?.version;
  const currentMajor = majorOf(current);
  const sameMajorRow = versions.find((row) => majorOf(row.version) === currentMajor);
  const latestSameMajor =
    sameMajorRow && current && compareVersions(sameMajorRow.version, current) > 0
      ? sameMajorRow.version
      : current;
  const nextMajor = latest && majorOf(latest) !== currentMajor ? latest : undefined;
  const base = { runtimeId: id, displayName: spec.displayName, currentSource };

  if (host.config.offline) {
    return {
      ...base,
      current,
      latest,
      latestSameMajor,
      nextMajor,
      status: "unavailable",
      warning: "offline mode skips remote indexes",
    };
  }
  if (warning && !versions.some((row) => !row.installed)) {
    return {
      ...base,
      current,
      latest,
      latestSameMajor,
      nextMajor,
      status: "unavailable",
      warning,
    };
  }
  if (!latest) {
    return { ...base, current, status: "unavailable", warning: warning ?? "no version rows" };
  }
  if (!current) {
    return {
      ...base,
      latest,
      latestInstalled: latestRow?.installed,
      status: "available",
      warning,
    };
  }
  return {
    ...base,
    current,
    latest,
    latestSameMajor,
    nextMajor,
    latestInstalled: latestRow?.installed,
    status: compareVersions(latest, current) > 0 ? "update" : "current",
    warning,
  };
}
