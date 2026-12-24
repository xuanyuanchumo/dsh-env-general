// R43: pathActivation domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { join } from "node:path";
import { EnvError, ErrorCode, joinPath, keyId, normalizeSegment, splitPath } from "dsh-env-core";
import { syncSystemScope, type ScopeChange, type ScopeSyncResult } from "dsh-env-system";
import {
  cleanPathSegment,
  expandPathValue,
  matchExecutables,
  renderPathSegment,
  runVersionCommand,
} from "./pathprobe.js";
import { type AdapterId, type RuntimeSpec } from "./types.js";
import { compareVersions, parseVersion } from "./versions.js";
import { WINDOWS } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "activationEnv"
  | "config"
  | "core"
  | "exeSubdir"
  | "exists"
  | "snapshotRefs"
  | "systemTarget"
  | "tryVersion"
>;

export async function pathSegmentsFor(
  host: Host,
  spec: RuntimeSpec,
  kind: AdapterId,
  home: string,
  segment: string,
  env: Record<string, string | undefined>,
): Promise<{ segments: string[]; warnings: string[] }> {
  const sub = host.exeSubdir(spec, kind);
  const templates = (spec.pathSegments ?? []).map((item) => item.trim()).filter(Boolean);
  const primaryWarning = (rendered: string, expanded: string): string =>
    `PATH 模板 ${rendered} 解析为 ${expanded}，与目标 ${segment} 不一致，改用字面路径`;
  if (templates.length === 0) {
    const rendered = renderPathSegment(spec.envKey, sub, WINDOWS, spec.pathTemplate);
    const expanded = expandPathValue(rendered, env, WINDOWS);
    if (normalizeSegment(expanded, WINDOWS) === normalizeSegment(segment, WINDOWS)) {
      return { segments: [rendered], warnings: [] };
    }
    return { segments: [segment], warnings: [primaryWarning(rendered, expanded)] };
  }
  const segments: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const [index, template] of templates.entries()) {
    const rendered = renderPathSegment(spec.envKey, sub, WINDOWS, template);
    const expanded = expandPathValue(rendered, env, WINDOWS);
    const unresolved = WINDOWS
      ? /%[A-Za-z_][A-Za-z0-9_]*%/u.test(expanded)
      : /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/u.test(expanded);
    if (unresolved) {
      if (index === 0) {
        segments.push(segment);
        seen.add(normalizeSegment(segment, WINDOWS));
        warnings.push(primaryWarning(rendered, expanded));
      } else {
        warnings.push(`PATH 段 ${rendered} 的变量未定义，已跳过`);
      }
      continue;
    }
    const key = normalizeSegment(expanded, WINDOWS);
    if (!key || seen.has(key)) continue;
    if (index === 0) {
      if (key !== normalizeSegment(segment, WINDOWS)) {
        segments.push(segment);
        seen.add(normalizeSegment(segment, WINDOWS));
        warnings.push(primaryWarning(rendered, expanded));
      } else {
        segments.push(rendered);
        seen.add(key);
      }
      continue;
    }
    if (!(await host.exists(expanded))) {
      warnings.push(`PATH 段 ${rendered} 目录不存在，已跳过`);
      continue;
    }
    segments.push(rendered);
    seen.add(key);
  }
  if (segments.length === 0) segments.push(segment);
  return { segments, warnings };
}

export async function syncScopeKeys(
  host: Host,
  scope: string,
  keys: readonly string[],
  syncOptions: { allowPathShrink?: boolean } = {},
): Promise<ScopeSyncResult | undefined> {
  const kindOfScope = scope.split(":", 1)[0];
  if (kindOfScope !== "user" && kindOfScope !== "sys") return undefined;
  const system = host.systemTarget();
  if (!system) return undefined;
  const core = host.core();
  const raw = await core.rawEntries(scope);
  const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
  const changes: ScopeChange[] = keys.map((key) => {
    const entry = byKey.get(keyId(key));
    if (!entry) return { key };
    const strategy =
      entry.strategy === "prepend" || entry.strategy === "append" || entry.strategy === "mask"
        ? entry.strategy
        : "replace";
    return {
      key: entry.key,
      value: entry.value,
      strategy,
      ...(keyId(key) === "PATH" && strategy === "replace" && syncOptions.allowPathShrink === true
        ? { allowPathShrink: true }
        : {}),
    };
  });
  return syncSystemScope(system, scope, changes);
}

export async function snapshotRefs(host: Host, scope: string): Promise<string[]> {
  const core = host.core();
  if (typeof (core as unknown as { snapshots?: unknown }).snapshots !== "function") return [];
  try {
    return (await core.snapshots(scope)).map((row) => row.ref);
  } catch {
    return [];
  }
}

export async function newestSnapshot(
  host: Host,
  scope: string,
  before: readonly string[],
): Promise<string | undefined> {
  const after = await host.snapshotRefs(scope);
  if (after.length === 0) return undefined;
  if (before.length === 0) return after[0];
  return after.find((ref) => !before.includes(ref)) ?? after[0];
}

export async function verifyActivation(
  host: Host,
  spec: RuntimeSpec,
  scope: string,
  options: {
    home: string;
    segment: string;
    version: string;
    extra?: Record<string, string>;
    verifyVersion?: boolean;
    segments?: readonly string[];
    expectedPath?: string;
  },
): Promise<{ reported?: string; warnings: string[] }> {
  const core = host.core();
  if (typeof (core as unknown as { snapshots?: unknown }).snapshots !== "function") {
    return { warnings: ["核心未暴露快照能力，跳过写后校验"] };
  }
  const warnings: string[] = [];
  const resolved = await core.resolve(scope);
  const ledger = await core.ledger(scope).catch(() => ({ managed: {} as Record<string, string> }));
  const env = host.activationEnv(
    resolved.values,
    ledger.managed,
    spec,
    options.home,
    options.extra ?? {},
  );
  const path = resolved.values[keyId("PATH")]?.value ?? "";
  const wanted = normalizeSegment(options.segment, WINDOWS);
  let winner: string | undefined;
  for (const segment of splitPath(path, WINDOWS)) {
    const dir = expandPathValue(cleanPathSegment(segment), env, WINDOWS);
    if (normalizeSegment(dir, WINDOWS) === wanted) {
      winner = dir;
      break;
    }
    if ((await matchExecutables(dir, [spec], WINDOWS)).length > 0) {
      winner = dir;
      break;
    }
  }
  if (!winner) {
    warnings.push(`PATH 中没有找到 ${spec.exe}，跳过优先级校验`);
  } else if (normalizeSegment(winner, WINDOWS) !== wanted) {
    throw new EnvError(ErrorCode.verifyFailed, `${spec.id}: PATH 首位仍是 ${winner}，切换未生效`);
  }
  const homeValue = resolved.values[keyId(spec.envKey)]?.value;
  if (homeValue === undefined) {
    throw new EnvError(ErrorCode.verifyFailed, `${spec.envKey} 写入后未读回`);
  }
  if (normalizeSegment(homeValue, WINDOWS) !== normalizeSegment(options.home, WINDOWS)) {
    throw new EnvError(
      ErrorCode.verifyFailed,
      `${spec.envKey} 回读为 ${homeValue}，期望 ${options.home}`,
    );
  }
  for (const [key, expected] of Object.entries(options.extra ?? {})) {
    const actual = resolved.values[keyId(key)]?.value;
    if (actual === undefined) {
      throw new EnvError(ErrorCode.verifyFailed, `${key} 写入后未读回`);
    }
    if (normalizeSegment(actual, WINDOWS) !== normalizeSegment(expected, WINDOWS)) {
      throw new EnvError(ErrorCode.verifyFailed, `${key} 回读为 ${actual}，期望 ${expected}`);
    }
  }
  const expectedPath =
    options.expectedPath ?? joinPath(options.segments ?? [options.segment], WINDOWS);
  const actualSegments = splitPath(path, WINDOWS).map((segment) =>
    normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS),
  );
  const expectedSegments = splitPath(expectedPath, WINDOWS).map((segment) =>
    normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS),
  );
  if (
    actualSegments.length !== expectedSegments.length ||
    actualSegments.some((segment, index) => segment !== expectedSegments[index])
  ) {
    throw new EnvError(
      ErrorCode.verifyFailed,
      `${spec.id}: PATH 前 ${expectedSegments.length} 段为 ${actualSegments.join(" ; ") || "(空)"}，期望 ${expectedSegments.join(" ; ")}`,
    );
  }
  if (options.verifyVersion === false) return { warnings };
  const binary = join(options.segment, spec.exe);
  if (!(await host.exists(binary))) {
    warnings.push(`未找到 ${binary}，跳过版本校验`);
    return { warnings };
  }
  const raw = await host.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
  if (raw === undefined) {
    warnings.push(`${spec.exe} 无法执行，跳过版本校验`);
    return { warnings };
  }
  const reported = parseVersion(raw);
  if (!reported) {
    warnings.push(`无法从输出识别版本：${raw.slice(0, 120)}`);
    return { warnings };
  }
  const expected = parseVersion(options.version);
  if (expected && compareVersions(expected, reported) !== 0) {
    throw new EnvError(ErrorCode.verifyFailed, `${spec.id} 报告 ${reported}，期望 ${expected}`);
  }
  return { reported, warnings };
}

export async function tryVersion(
  host: Host,
  binary: string,
  args: readonly string[],
  hidden = true,
): Promise<string | undefined> {
  try {
    return await runVersionCommand(binary, args, host.config.probeTimeoutMs, { hidden });
  } catch {
    return undefined;
  }
}
