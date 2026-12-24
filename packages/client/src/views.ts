import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { VERSION } from "./meta.js";
import {
  SCOPE_DEFS,
  canonicalKey,
  errorBody,
  isNamedProjectScope,
  safeInvoke,
  scopeOf,
} from "./http.js";
import {
  coreOf,
  systemOf,
  type CoreFace,
  type ElevationView,
  type SystemFace,
  type ToolRegistry,
} from "./faces.js";

interface ScopeEntries {
  id: string;
  entries: Array<{ key: string; kind?: string; value?: string }>;
}

/**
 * Build the merged view for the selected scope. Values are read through the core
 * service so inherited keys keep their source chain; secret values are masked
 * before they cross the HTTP boundary.
 */
export async function buildEffectiveEntries(
  core: CoreFace | undefined,
  scope: string,
  lists: ScopeEntries[],
  warnings: string[],
): Promise<
  Array<{
    key: string;
    value: string;
    kind: string;
    secret: boolean;
    masked: boolean;
    sources: string[];
    owned: boolean;
    ref?: boolean;
  }>
> {
  if (!core?.resolve) return [];
  try {
    const resolved = await core.resolve(scope, process.platform === "win32");
    const display = new Map<string, string>();
    for (const list of lists) {
      for (const entry of list.entries) {
        if (!display.has(canonicalKey(entry.key))) display.set(canonicalKey(entry.key), entry.key);
      }
    }
    const selected = lists.find((list) => list.id === scope);
    const owned = new Set((selected?.entries ?? []).map((entry) => canonicalKey(entry.key)));
    return Object.entries(resolved.values)
      .map(([id, item]) => {
        const key = display.get(id) ?? id;
        const secret = item.secret === true;
        const ref = item.kind === "ref";
        return {
          key,
          value: secret ? "****" : ref ? `@${String(item.value ?? "")}` : String(item.value ?? ""),
          kind: item.kind || "string",
          secret,
          masked: secret,
          sources: Array.isArray(item.sources) ? item.sources : [],
          owned: owned.has(id),
          ref,
        };
      })
      .sort((left, right) => left.key.localeCompare(right.key));
  } catch (error) {
    warnings.push(`envCore.resolve: ${errorBody(error).message}`);
    return [];
  }
}

/** One cached overview keyed by scope + mode. */
export interface OverviewCacheEntry {
  signature: string;
  data: Record<string, unknown>;
}

/** Build the first-paint payload consumed by the side panel. */
export async function buildOverview(
  tools: ToolRegistry,
  requestedScope: string,
  core?: CoreFace,
  options: {
    mode?: "full" | "summary";
    /** Zero-based row window of the selected scope's entries. */
    entriesOffset?: number;
    /** Maximum selected-scope entries in this response; defaults to the legacy 2000. */
    entriesLimit?: number;
    /** Zero-based window of the merged effective view. */
    effectiveOffset?: number;
    /** Maximum effective rows in this response; defaults to the legacy 2000. */
    effectiveLimit?: number;
    /** Set false to skip serializing the (potentially large) effective view. */
    includeEffective?: boolean;
    /** Optional per-route cache; reuses the body when scope revisions are unchanged. */
    cache?: Map<string, OverviewCacheEntry>;
    /** Panel session id; keeps two sessions from sharing one cached body. */
    session?: string;
    /**
     * Metadata stamp of `state.json`, `runtime.json` and the change marker.
     * Scope revisions cover env writes, but another host can change runtime
     * configuration, job history or the journal without touching them; the
     * stamp keeps the cached body from masking a cross-process change.
     */
    stamp?: string;
  } = {},
): Promise<Record<string, unknown>> {
  const summary = options.mode === "summary";
  const pageOffset = (value: number | undefined): number =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(Math.max(0, Math.trunc(value)), 1_000_000)
      : 0;
  const pageLimit = (value: number | undefined): number =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(Math.max(0, Math.trunc(value)), 2_000)
      : 2_000;
  const entriesOffset = pageOffset(options.entriesOffset);
  const entriesLimit = pageLimit(options.entriesLimit);
  const effectiveOffset = pageOffset(options.effectiveOffset);
  const effectiveLimit = pageLimit(options.effectiveLimit);
  const includeEffective = options.includeEffective !== false;
  let selectedScope = scopeOf(requestedScope);
  const warnings: string[] = [];
  let projectData: Record<string, unknown> = {};
  let currentProject: Record<string, unknown> = {};
  const namedProject = isNamedProjectScope(selectedScope);
  if (!summary || namedProject) {
    [projectData, currentProject] = await Promise.all([
      safeInvoke(tools, "env_project", { action: "list" }, warnings),
      safeInvoke(tools, "env_project", { action: "current" }, warnings),
    ]);
  }
  const knownProjects: Array<Record<string, unknown>> = Array.isArray(projectData.projects)
    ? (projectData.projects as Array<Record<string, unknown>>)
    : [];
  if (
    namedProject &&
    !knownProjects.some((row) => typeof row.id === "string" && row.id === selectedScope)
  ) {
    selectedScope = "project";
  }
  const readScope = async (id: string): Promise<Record<string, unknown>> => {
    if (summary && core?.count) {
      try {
        return (await core.count(id)) as unknown as Record<string, unknown>;
      } catch (error) {
        // Older or partially registered cores keep the tool fallback; the
        // warning is surfaced in the panel instead of failing first paint.
        warnings.push(`envCore.count: ${errorBody(error).message}`);
      }
    }
    return safeInvoke(tools, "env_list", { scope: id, limit: summary ? 0 : 2_000 }, warnings);
  };
  const lists: Array<{
    id: string;
    label: string;
    readOnly: boolean;
    revision: number;
    count: number;
    entries: ScopeEntries["entries"];
    truncated: boolean;
  }> = await Promise.all(
    SCOPE_DEFS.map(async (scope) => {
      const data = await readScope(scope.id);
      const entries = (Array.isArray(data.entries) ? data.entries : []) as ScopeEntries["entries"];
      return {
        id: scope.id,
        label: scope.label,
        readOnly: scope.readOnly,
        revision: typeof data.revision === "number" ? data.revision : 0,
        count: typeof data.total === "number" ? data.total : entries.length,
        entries,
        truncated: data.truncated === true,
      };
    }),
  );
  if (isNamedProjectScope(selectedScope)) {
    const data = await readScope(selectedScope);
    const entries = (Array.isArray(data.entries) ? data.entries : []) as ScopeEntries["entries"];
    const row = knownProjects.find((item) => item.id === selectedScope);
    lists.push({
      id: selectedScope,
      label: typeof row?.name === "string" ? String(row.name) : selectedScope,
      readOnly: false,
      revision: typeof data.revision === "number" ? data.revision : 0,
      count: typeof data.total === "number" ? data.total : entries.length,
      entries,
      truncated: data.truncated === true,
    });
  }
  const selected = lists.find((row) => row.id === selectedScope) ?? lists[lists.length - 1]!;
  const cacheKey = `${summary ? "summary" : "full"}:${selectedScope}:${options.session ?? ""}:${entriesOffset}:${entriesLimit}:${effectiveOffset}:${effectiveLimit}:${includeEffective ? 1 : 0}`;
  const signature =
    lists.map((row) => `${row.id}:${row.revision}:${row.count}`).join("|") +
    `|projects:${knownProjects.map((row) => String(row.id ?? "")).join(",")}` +
    `|documents:${options.stamp ?? ""}`;
  const cached = options.cache?.get(cacheKey);
  if (cached && cached.signature === signature) return cached.data;
  let runtimeData: Record<string, unknown> = {};
  let snapshotData: Record<string, unknown> = {};
  let diagnosticData: Record<string, unknown> = {};
  if (!summary) {
    [runtimeData, snapshotData, diagnosticData] = await Promise.all([
      safeInvoke(tools, "runtime_list", { scope: selectedScope }, warnings),
      // List every scope's snapshots so the Snapshots tab can switch between
      // "all" and the current scope; the overview metric filters by scope.
      safeInvoke(tools, "env_rollback", {}, warnings),
      safeInvoke(tools, "env_diagnose", { scope: selectedScope }, warnings),
    ]);
  }
  let journal: unknown[] = [];
  let journalTotal = 0;
  let jobs: unknown[] = [];
  let effective: Awaited<ReturnType<typeof buildEffectiveEntries>> = [];
  if (!summary) {
    const [journalData, jobData] = await Promise.all([
      safeInvoke(tools, "env_journal", { scope: selectedScope, limit: 20 }, warnings),
      safeInvoke(tools, "runtime_job", { action: "list" }, warnings),
    ]);
    journal = Array.isArray(journalData.records) ? journalData.records : [];
    journalTotal = typeof journalData.total === "number" ? journalData.total : 0;
    jobs = Array.isArray(jobData.jobs) ? jobData.jobs : [];
    if (typeof jobData.warning === "string" && jobData.warning) {
      warnings.push(jobData.warning);
    }
    effective = await buildEffectiveEntries(core, selectedScope, lists, warnings);
  }
  let scopeNodes: Array<{ id: string; kind: string; readOnly?: boolean; origin?: string }> = [];
  try {
    scopeNodes = (await core?.listScopes?.()) ?? [];
  } catch (error) {
    warnings.push(`envCore.listScopes: ${errorBody(error).message}`);
  }

  const effectivePage = summary
    ? []
    : effective.slice(effectiveOffset, effectiveOffset + effectiveLimit);
  const journalPage = summary
    ? []
    : journal.map((row) => {
        const record = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
        const keys = Array.isArray(record.keys)
          ? record.keys.filter((key) => typeof key === "string")
          : [];
        return {
          ...(record.seq !== undefined ? { seq: record.seq } : {}),
          ...(record.ts !== undefined ? { ts: record.ts } : {}),
          ...(record.op !== undefined ? { op: record.op } : {}),
          ...(record.scope !== undefined ? { scope: record.scope } : {}),
          ...(record.after !== undefined ? { after: record.after } : {}),
          ...(record.actor !== undefined ? { actor: record.actor } : {}),
          ...(record.result !== undefined ? { result: record.result } : {}),
          ...(Array.isArray(record.warnings) && record.warnings.length > 0
            ? { warnings: record.warnings }
            : {}),
          // The overview never needs the complete diff: a 2000-key import would
          // add hundreds of kilobytes to first paint. Keep a readable preview and
          // an explicit count; the audit tab reads the full records on demand.
          ...(keys.length > 0 ? { keys: keys.slice(0, 6) } : {}),
          keyCount: keys.length,
        };
      });
  const data: Record<string, unknown> = {
    version: VERSION,
    platform: process.platform,
    scopes: lists.map(({ entries: _entries, ...row }) => {
      const node = scopeNodes.find((item) => item.id === row.id);
      return { ...row, readOnly: node?.readOnly ?? row.readOnly };
    }),
    selectedScope,
    revision: selected.revision,
    partial: summary,
    entries: summary ? [] : selected.entries.slice(entriesOffset, entriesOffset + entriesLimit),
    entriesOffset,
    entriesLimit,
    entriesTotal: selected.count,
    entriesCap: selected.entries.length,
    effective: summary || !includeEffective ? undefined : effectivePage,
    effectiveOffset,
    effectiveLimit,
    effectiveCount: effective.length,
    effectiveTotal: effective.length,
    truncated: summary
      ? false
      : selected.truncated || entriesOffset + entriesLimit < selected.entries.length,
    runtimes: Array.isArray(runtimeData.runtimes) ? runtimeData.runtimes : [],
    jobs,
    projects: Array.isArray(projectData.projects) ? projectData.projects : [],
    activeProject:
      currentProject && typeof currentProject === "object" && "active" in currentProject
        ? currentProject.active
        : null,
    projectFile:
      currentProject && typeof currentProject === "object" && "file" in currentProject
        ? currentProject.file
        : null,
    snapshots: Array.isArray(snapshotData.snapshots) ? snapshotData.snapshots : [],
    diagnostics: Array.isArray(diagnosticData.diagnostics) ? diagnosticData.diagnostics : [],
    journal: journalPage,
    journalTotal,
    warnings,
  };
  // A payload built with warnings is not a complete snapshot: caching it would
  // pin a transient service/tool failure until the next write invalidated the
  // entry. Retry instead, so recovery is visible on the next panel refresh.
  if (options.cache && warnings.length === 0) {
    if (options.cache.size >= 12) {
      const oldest = options.cache.keys().next().value;
      if (oldest !== undefined && oldest !== cacheKey) options.cache.delete(oldest);
    }
    options.cache.set(cacheKey, { signature, data });
  }
  return data;
}

/** Build the PATH probe payload: saved selection plus the probed segments. */
export async function buildPaths(
  tools: ToolRegistry,
  options: { scope?: string; sources?: string[]; verify?: boolean; runtimeId?: string } = {},
): Promise<Record<string, unknown>> {
  const warnings: string[] = [];
  let scope = scopeOf(options.scope ?? null);
  if (isNamedProjectScope(scope)) {
    const projectData = await safeInvoke(tools, "env_project", { action: "list" }, warnings);
    const projects = Array.isArray(projectData.projects) ? projectData.projects : [];
    if (!projects.some((row) => (row as { id?: unknown }).id === scope)) scope = "project";
  }
  const settings = await safeInvoke(tools, "runtime_path_config", { action: "show" }, warnings);
  const probe = await safeInvoke(
    tools,
    "runtime_path_probe",
    {
      scope,
      sources: options.sources,
      verify: options.verify,
      runtimeIds: options.runtimeId ? [options.runtimeId] : undefined,
    },
    warnings,
  );
  const probeWarnings = Array.isArray(probe.warnings) ? (probe.warnings as string[]) : [];
  return {
    scope,
    settings: settings.settings ?? null,
    segments: Array.isArray(probe.segments) ? probe.segments : [],
    sources: Array.isArray(probe.sources) ? probe.sources : [],
    conflicts: Array.isArray(probe.conflicts) ? probe.conflicts : [],
    summary: probe.summary ?? null,
    platform: probe.platform ?? process.platform,
    warnings: [...warnings, ...probeWarnings],
  };
}

/** Domain names accepted by the status-only endpoint. */
const OS_DOMAIN_IDS = new Set(["process", "user", "sys", "volatile", "shell"]);

function statusDomainFilter(ids: string[] | undefined): {
  domains?: string[];
  rejected: string[];
} {
  if (!ids?.length) return { domains: undefined, rejected: [] };
  const domains: string[] = [];
  const rejected: string[] = [];
  for (const id of ids) {
    if (!OS_DOMAIN_IDS.has(id)) rejected.push(id);
    else if (!domains.includes(id)) domains.push(id);
  }
  return { domains, rejected };
}

/** Build the OS-domain inventory payload: domains, drift rows and warnings. */
export async function buildOsView(
  tools: ToolRegistry,
  options: {
    scope?: string;
    domains?: string[];
    /** Return only the values-free scan projection for the overview card. */
    statusOnly?: boolean;
    /** Force the tool read past the inventory cache. */
    refresh?: boolean;
    system?: SystemFace;
  } = {},
): Promise<Record<string, unknown>> {
  const warnings: string[] = [];
  const scope = scopeOf(options.scope ?? null);
  const readScan = async (domains: readonly string[] | undefined): Promise<unknown> =>
    options.system?.scanStatus === undefined
      ? null
      : await options.system.scanStatus(domains).catch((error: unknown) => {
          warnings.push(`envSystem.scanStatus: ${errorBody(error).message}`);
          return null;
        });
  if (options.statusOnly) {
    const filtered = statusDomainFilter(options.domains);
    if (filtered.rejected.length > 0) {
      warnings.push(`ignored unknown OS domains: ${filtered.rejected.join(", ")}`);
    }
    return {
      scope,
      platform: process.platform,
      // An explicitly empty/invalid selection must not silently fall back to
      // every domain: that would scan more than the caller asked for.
      scan: filtered.domains?.length === 0 ? null : await readScan(filtered.domains),
      warnings,
    };
  }
  const args: Record<string, unknown> = { action: "read", scope };
  if (options.refresh === true) args.refresh = true;
  // Only send domains when the caller narrowed the set: an explicit `undefined`
  // property can trip host-side argument validation.
  if (options.domains && options.domains.length > 0) args.domains = options.domains;
  const data = await safeInvoke(tools, "env_os", args, warnings);
  const safety =
    options.system?.safetyReport === undefined
      ? null
      : await options.system.safetyReport().catch((error: unknown) => {
          warnings.push(`envSystem.safetyReport: ${errorBody(error).message}`);
          return null;
        });
  return {
    scope,
    platform: data.platform ?? process.platform,
    domains: Array.isArray(data.domains) ? data.domains : [],
    rows: Array.isArray(data.rows) ? data.rows : [],
    summary: data.summary ?? null,
    osDuplicates: Array.isArray(data.osDuplicates) ? data.osDuplicates : [],
    safety,
    scan: await readScan(options.domains),
    warnings,
  };
}

/**
 * Metadata stamp of the durable documents plus core's change marker. It
 * deliberately uses size and mtime, never content: the overview cache only
 * needs to notice that *some* writer changed a file, not what it holds.
 */
export async function documentStamp(dataDir: string | undefined): Promise<string> {
  if (!dataDir) return "";
  const names = ["state.json", "runtime.json", ".dsh-env-change.json"];
  const parts = await Promise.all(
    names.map(async (name) => {
      try {
        const info = await stat(join(dataDir, name));
        return `${name}:${info.mtimeMs}:${info.size}`;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return `${name}:${code === "ENOENT" ? "-" : "error"}`;
      }
    }),
  );
  return parts.join("|");
}

/** Human-only machine-write status. The opt-in lives in the current process. */
export async function buildMachineStatus(ctx: Context): Promise<Record<string, unknown>> {
  const core = coreOf(ctx);
  const system = systemOf(ctx);
  const panel = core?.machineWriteEnabled?.() === true;
  let elevation: ElevationView | undefined;
  try {
    elevation = await system?.elevation?.();
  } catch {
    elevation = undefined;
  }
  let elevated = elevation?.elevated === true;
  if (elevation?.elevated === undefined) {
    try {
      elevated = (await system?.isElevated?.()) === true;
    } catch {
      elevated = false;
    }
  }
  const platform = system?.capabilities?.()?.platform ?? process.platform;
  const supported =
    platform === "win32" &&
    typeof core?.setMachineWriteEnabled === "function" &&
    typeof system?.isElevated === "function";
  return {
    enabled: panel,
    panel,
    elevated,
    platform,
    supported,
    ...(elevation
      ? {
          mode: elevation.mode,
          appPath: elevation.appPath,
          processName: elevation.processName,
          canRelaunch: elevation.canRelaunch === true,
          command: elevation.command,
          reason: elevation.reason,
        }
      : {}),
  };
}
