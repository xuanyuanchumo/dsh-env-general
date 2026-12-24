// R43: EnvService project registry, marker discovery and activation preview.
import { resolve } from "node:path";
import { EnvError, ErrorCode } from "./errors.js";
import { keyId } from "./path.js";
import { matchProjectScope } from "./project.js";
import { discoverProjectFile, type ProjectFileInfo } from "./project-file.js";
import { ensureScope, normalizeScopeId } from "./scopes.js";
import type { ProjectActivation, ProjectActivationPreview, ScopeId, ScopeNode } from "./types.js";
import type { CoreServiceHost } from "./core-service-host.js";

/**
 * Register or update a project scope with a directory root and optional
 * relative globs. The deepest matching root wins during resolution.
 */
export async function bindProject(
  host: CoreServiceHost,
  name: string,
  origin: string,
  globs: readonly string[] = [],
): Promise<ScopeNode> {
  await host.ready();
  const id = normalizeScopeId(`project:${name}`);
  const node = ensureScope(host.state, id);
  node.origin = origin;
  node.globs = globs.map((glob) => glob.trim()).filter((glob) => glob.length > 0);
  node.label = name;
  host.state.revisions[id] = (host.state.revisions[id] ?? 0) + 1;
  await host.persist();
  return structuredClone(node);
}

/** Project scopes with a registered directory root. */
export async function projects(host: CoreServiceHost): Promise<ScopeNode[]> {
  await host.ready();
  return Object.values(host.state.scopes)
    .filter((node) => node.kind === "project" && node.origin)
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((node) => structuredClone(node));
}

/**
 * Delete one project scope and its owned data. The active project and every
 * live session pointer must be released first; otherwise a later marker
 * event could resurrect a half-deleted scope. Existing entries require
 * `force` so an accidental click cannot erase a project's variables.
 */
export async function removeProject(
  host: CoreServiceHost,
  name: string,
  options: { force?: boolean } = {},
): Promise<{
  removed: true;
  scope: ScopeId;
  entries: number;
  snapshots: number;
  warnings?: string[];
}> {
  await host.ready();
  // Removing a scope races every other state mutation; keep it in the same
  // commit queue as apply/rollback/external so a concurrent plan cannot
  // resurrect entries that this call just removed.
  return host.commits.run(() => host.removeProjectEntries(name, options));
}

export async function removeProjectEntries(
  host: CoreServiceHost,
  name: string,
  options: { force?: boolean },
): Promise<{
  removed: true;
  scope: ScopeId;
  entries: number;
  snapshots: number;
  warnings?: string[];
}> {
  const id = normalizeScopeId(name.includes(":") ? name : `project:${name}`);
  const node = host.state.scopes[id];
  if (!node || node.kind !== "project") {
    throw new EnvError(ErrorCode.scopeNotFound, `unknown project scope: ${id}`);
  }
  if (host.scopeInUse(id)) {
    throw new EnvError(
      ErrorCode.stateInconsistent,
      `project ${id} is still active; run env_project deactivate first`,
    );
  }
  const entries = Object.keys(host.state.entries[id] ?? {}).length;
  if (entries > 0 && options.force !== true) {
    throw new EnvError(
      ErrorCode.stateInconsistent,
      `project ${id} owns ${entries} entries; pass force to delete them`,
    );
  }
  const origin = node.origin ? resolve(node.origin) : undefined;
  const watch = origin ? host.projectWatches.get(origin) : undefined;
  if (watch) {
    const owners = host.liveWatchOwners(watch);
    if (watch.panel || owners.length > 0) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `project ${id} still has an active watcher; run env_project deactivate first`,
      );
    }
  }

  const removedPlans = Object.entries(host.state.plans).filter(([, plan]) => plan.scope === id);
  const removedSnapshots = Object.entries(host.state.snapshots).filter(
    ([, snapshot]) => snapshot.scope === id,
  );
  const restore = {
    node,
    entries: host.state.entries[id],
    revision: host.state.revisions[id],
    ledger: host.state.ledgers[id],
  };
  for (const [planId] of removedPlans) delete host.state.plans[planId];
  for (const [ref] of removedSnapshots) delete host.state.snapshots[ref];
  delete host.state.scopes[id];
  delete host.state.entries[id];
  delete host.state.revisions[id];
  delete host.state.ledgers[id];
  try {
    await host.persist();
  } catch (error) {
    // The document did not reach disk. Restore every map so memory still
    // describes the last saved revision; the caller may retry the removal.
    host.state.scopes[id] = restore.node;
    if (restore.entries) host.state.entries[id] = restore.entries;
    if (restore.revision !== undefined) host.state.revisions[id] = restore.revision;
    if (restore.ledger) host.state.ledgers[id] = restore.ledger;
    for (const [planId, plan] of removedPlans) host.state.plans[planId] = plan;
    for (const [ref, snapshot] of removedSnapshots) host.state.snapshots[ref] = snapshot;
    try {
      await host.persist();
    } catch {
      // Keep the original failure; memory is back to the pre-removal shape
      // and the next save will retry from a consistent document.
    }
    throw new EnvError(
      ErrorCode.stateInconsistent,
      `project ${id} removal could not be saved: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  // Close an unowned watcher only after the removal reached disk. A failed
  // save leaves the watcher untouched, so a retry starts from the same state.
  if (watch && origin) {
    watch.handle.close();
    host.projectWatches.delete(origin);
  }

  const warnings: string[] = [];
  for (const [, snapshot] of removedSnapshots) {
    // Snapshot blobs are content-addressed (`snapshots/<digest>.json`), not
    // named after the short `snap-…` reference; delete the same path that
    // `snapshotBlob()` writes and `collectSnapshotBlobs()` tracks.
    try {
      await host.blobs?.delete(host.snapshotBlob(snapshot));
    } catch (error) {
      warnings.push(`snapshot ${snapshot.ref} cleanup failed: ${(error as Error).message}`);
    }
  }
  host.emit("env/projectRemoved", { scope: id, origin, entries });
  return {
    removed: true,
    scope: id,
    entries,
    snapshots: removedSnapshots.length,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/** Deepest project scope matching one working directory. */
export async function projectFor(
  host: CoreServiceHost,
  cwd: string,
): Promise<ScopeNode | undefined> {
  await host.ready();
  const match = matchProjectScope(host.state, cwd);
  return match ? structuredClone(match) : undefined;
}

/** Read the nearest `.dshenv.toml` without changing state. */
export async function discoverProject(
  host: CoreServiceHost,
  cwd: string,
  fileName = host.config.defaultProjectFile,
): Promise<ProjectFileInfo | undefined> {
  await host.ready();
  return discoverProjectFile(cwd, fileName);
}

/**
 * Describe what activating the nearest marker would change, without binding
 * the project, writing entries, starting a watcher or touching
 * `activeProject`. The panel uses this to show a diff before committing.
 */
export async function previewProjectActivation(
  host: CoreServiceHost,
  cwd: string,
  options: { fileName?: string } = {},
): Promise<ProjectActivationPreview> {
  await host.ready();
  const normalized = resolve(cwd);
  const found = await host.discoverProject(normalized, options.fileName);
  if (!found) {
    return {
      cwd: normalized,
      found: false,
      bound: false,
      active: false,
      managed: [],
      set: [],
      unset: [],
      manual: 0,
    };
  }
  const scopeId = normalizeScopeId(`project:${found.name}`);
  const existing = host.state.scopes[scopeId];
  const entries = host.state.entries[scopeId] ?? {};
  const entryIds = new Set(Object.keys(entries).map((key) => keyId(key)));
  const managed = existing?.managed
    ? [...existing.managed]
    : Object.values(entries)
        .filter((entry) => entry.updatedBy === "project-file")
        .map((entry) => entry.key);
  const managedIds = new Set(managed.map((key) => keyId(key)));
  const nextIds = new Set(Object.keys(found.env).map((key) => keyId(key)));
  const unset = managed.filter((key) => !nextIds.has(keyId(key)));
  const set = Object.keys(found.env).map((key) => ({
    key,
    value: found.env[key]!,
    action: (entryIds.has(keyId(key)) ? "update" : "add") as "add" | "update",
  }));
  const manual = Object.values(entries).filter(
    (entry) => !managedIds.has(keyId(entry.key)) && !nextIds.has(keyId(entry.key)),
  ).length;
  let conflict: string | undefined;
  if (existing?.origin && !host.sameProjectRoot(existing.origin, found.root)) {
    conflict = `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`;
  }
  return {
    cwd: normalized,
    found: true,
    file: found.file,
    root: found.root,
    name: found.name,
    scope: scopeId,
    globs: found.globs,
    env: { ...found.env },
    bound: Boolean(existing),
    active: host.activeProject()?.scope === scopeId,
    conflict,
    managed,
    set,
    unset,
    manual,
  };
}

/** Last project activated from a marker file. */
export async function currentProject(host: CoreServiceHost): Promise<{
  active?: ProjectActivation;
  project?: ScopeNode;
  file?: ProjectFileInfo;
}> {
  await host.ready();
  const active = host.activeProject();
  if (!active) return {};
  const node = host.state.scopes[active.scope];
  const file = await host.discoverProject(active.cwd);
  return {
    active: structuredClone(active),
    project: node ? structuredClone(node) : undefined,
    file,
  };
}
