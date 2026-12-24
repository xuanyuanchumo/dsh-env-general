// R43: EnvService project activation, directory watching and sync.
import { dirname, resolve } from "node:path";
import { EnvError, ErrorCode } from "./errors.js";
import { createEntry } from "./plan.js";
import { isWindowsPlatform, keyId } from "./path.js";
import type { ProjectFileInfo } from "./project-file.js";
import { watchProjectDirs } from "./project-watch.js";
import { ensureScope, normalizeScopeId } from "./scopes.js";
import { currentSession, runWithSession } from "./session.js";
import type { ApplyResult, ChangePlan, EnvOp, ProjectActivation, ScopeNode } from "./types.js";
import type { ProjectWatch, ProjectWatchView } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";

/**
 * Bind the scope described by the nearest marker and copy its `[env]` entries
 * into the project scope. Only project configuration is written; the OS is
 * not touched. `apply:false` returns the plan without committing it.
 */
export async function activateProject(
  host: CoreServiceHost,
  cwd: string,
  options: { fileName?: string; apply?: boolean; watch?: boolean } = {},
): Promise<{
  project: ScopeNode;
  file: ProjectFileInfo;
  plan?: ChangePlan;
  applied?: ApplyResult;
  active: ProjectActivation;
}> {
  await host.ready();
  const found = await host.discoverProject(cwd, options.fileName);
  if (!found) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `no ${options.fileName ?? host.config.defaultProjectFile} found from ${cwd}`,
    );
  }
  const scopeId = normalizeScopeId(`project:${found.name}`);
  const existing = host.state.scopes[scopeId];
  const sameOrigin =
    existing?.origin &&
    (isWindowsPlatform()
      ? resolve(existing.origin).toLowerCase() === found.root.toLowerCase()
      : resolve(existing.origin) === found.root);
  if (existing?.origin && !sameOrigin) {
    throw new EnvError(
      ErrorCode.stateInconsistent,
      `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`,
    );
  }
  const node = await host.bindProject(found.name, found.root, found.globs);
  let plan: ChangePlan | undefined;
  let applied: ApplyResult | undefined;
  const enabled = Object.keys(found.env);
  const previousManaged =
    existing?.managed ??
    Object.values(host.state.entries[scopeId] ?? {})
      .filter((entry) => entry.updatedBy === "project-file")
      .map((entry) => entry.key);
  const nextIds = new Set(enabled.map((key) => keyId(key)));
  const stale = previousManaged.filter((key) => !nextIds.has(keyId(key)));
  const ops: EnvOp[] = [
    ...enabled.map((key) => ({
      op: "set" as const,
      entry: createEntry(key, found.env[key]!, {
        actor: "project-file",
        kind: keyId(key) === "PATH" ? "path" : undefined,
        strategy: keyId(key) === "PATH" ? "replace" : undefined,
      }),
    })),
    ...stale.map((key) => ({ op: "unset" as const, key, exact: true })),
  ];
  if (ops.length > 0) {
    plan = await host.planOps(node.id, ops, "project-file");
    if (options.apply !== false) applied = await host.apply(plan.id, "project-file");
  }
  if (options.apply !== false) {
    // Only keys still declared by the marker remain plugin-managed. Manual
    // project entries are preserved because they were never in this list.
    // bindProject returns a clone, so update the node held by state.
    const stored = ensureScope(host.state, node.id);
    stored.managed = enabled;
    await host.persist();
  }
  const active: ProjectActivation = {
    scope: node.id,
    file: found.file,
    cwd: resolve(cwd),
    activatedAt: host.now().toISOString(),
  };
  const session = currentSession();
  if (session) host.rememberSession(session);
  const previous = session ? host.sessionProjects.get(session) : host.state.activeProject;
  if (previous && !host.sameProjectRoot(dirname(previous.file), found.root)) {
    // Switching roots must release the old interest before the new pointer
    // is written. Otherwise the old watcher stays alive and a later marker
    // edit there can reactivate the project this session just left.
    const previousRoot = dirname(previous.file);
    host.releaseWatchOwner(
      host.projectWatches.has(previousRoot) ? previousRoot : previous.cwd,
      session ?? null,
    );
  }
  if (session) host.sessionProjects.set(session, structuredClone(active));
  host.state.activeProject = active;
  host.activeProjectOwner = session ? new WeakRef(session) : undefined;
  await host.persist();
  if (options.watch !== false) {
    // Watch the project root, not the caller's subdirectory. Activating the
    // same project from two subdirectories must reuse one watcher.
    await host.watchProject(found.root, {
      fileName: options.fileName,
      apply: options.apply !== false,
    });
    // A markerless subdirectory watcher installed before this marker existed
    // observes the same ancestors as the new root watcher. Release this
    // session's stale descendant interest so a later marker edit cannot
    // reactivate the parent after this session moved elsewhere.
    await host.releaseSubsumedWatches(found.root, session, options.fileName);
  }
  return {
    project: structuredClone(node),
    file: found,
    plan,
    applied,
    active,
  };
}

/**
 * Watch the activated marker and its ancestors. The callback re-reads the
 * nearest marker, rebinds the project and applies its `[env]` entries. This
 * is the portable substitute for a host cwd event: a marker edit is visible
 * while the panel stays open, and a newly created marker is picked up from
 * any watched parent.
 */
export async function watchProject(
  host: CoreServiceHost,
  cwd: string,
  options: { fileName?: string; apply?: boolean; debounceMs?: number } = {},
): Promise<ProjectWatchView> {
  await host.ready();
  const requested = resolve(cwd);
  const fileName = options.fileName ?? host.config.defaultProjectFile;
  const found = await host.discoverProject(requested, fileName);
  // Canonicalize to the nearest marker. A project may be entered from any
  // subdirectory; keying by the requested cwd would create one watcher per
  // subdirectory even though all of them observe the same marker.
  const root = found?.root ?? requested;
  const session = currentSession();
  if (session) host.rememberSession(session);
  const existing = host.projectWatches.get(root);
  if (existing) {
    // A second session may share the same project root. Keep the watcher
    // alive until every session (and the panel, if any) releases it.
    host.addWatchOwner(existing, session ?? null);
    return {
      cwd: root,
      file: found,
      root: found?.root,
      watching: true,
      directories: [...existing.handle.directories],
      reused: true,
    };
  }
  let watch!: ProjectWatch;
  const handle = watchProjectDirs(root, {
    fileName,
    debounceMs: options.debounceMs,
    onChange: (changed) => {
      // The watcher callback runs outside the host's pre-step, so restore an
      // activating session before rebinding. Pick a live owner rather than
      // the first creator: the creator may have deactivated while another
      // session still shares this root.
      const owners = host.liveWatchOwners(watch);
      if (!watch.panel && owners.length === 0) {
        // Every session that opted in was collected; the pending event must
        // not keep an ownerless watcher alive.
        watch.handle.close();
        host.projectWatches.delete(root);
        return;
      }
      const primary = owners[0];
      const refresh = async () => {
        const active = await host.refreshProject(changed, {
          fileName,
          apply: options.apply !== false,
        });
        if (active === null) {
          // The marker disappeared. Every session sharing this root must
          // drop its pointer, not only the session that ran the refresh.
          for (const owner of owners) {
            await runWithSession(owner, () => host.deactivateProject());
          }
        } else if (active) {
          // The shared project scope is common; propagate the refreshed
          // activation to the other sessions without applying it again.
          for (const owner of owners) {
            // A session may have deactivated while the marker refresh was
            // in flight; never resurrect a pointer it already dropped.
            if (host.sessionProjects.has(owner)) {
              host.sessionProjects.set(owner, structuredClone(active));
            }
          }
        }
      };
      void (primary ? runWithSession(primary, refresh) : refresh());
    },
  });
  watch = { handle, owners: [], panel: false };
  host.addWatchOwner(watch, session ?? null);
  host.projectWatches.set(root, watch);
  return {
    cwd: root,
    file: found,
    root: found?.root,
    watching: true,
    directories: [...handle.directories],
    reused: false,
  };
}

/**
 * Release this session's watch interest. A no-session call releases only
 * the panel slot, so it cannot stop a watcher a host session still uses.
 */
export async function unwatchProject(
  host: CoreServiceHost,
  cwd: string,
): Promise<{ cwd: string; watching: boolean; removed: boolean }> {
  await host.ready();
  const root = await host.watchRootForRelease(cwd, host.config.defaultProjectFile);
  const session = currentSession();
  const removed = host.releaseWatchOwner(root, session ?? null);
  return { cwd: root, watching: host.projectWatches.has(root), removed };
}

/** Clear the active project without deleting its scope or entries. */
export async function deactivateProject(host: CoreServiceHost): Promise<boolean> {
  await host.ready();
  const session = currentSession();
  if (session) {
    host.rememberSession(session);
    const own = host.sessionProjects.get(session);
    if (!own) return false;
    // Release the watcher interest before dropping the pointer: a marker
    // event racing with deactivation must not resolve this half-closed
    // session and reactivate the project.
    await host.unwatchProject(own.cwd);
    host.sessionProjects.delete(session);
    // The last activation is only a panel hint. Clear it only when this
    // session wrote it; another session may have activated the same project
    // afterwards, and its hint must survive this deactivation.
    if (host.activeProjectOwner?.deref() === session) {
      delete host.state.activeProject;
      host.activeProjectOwner = undefined;
      await host.persist();
    }
    return true;
  }
  const active = host.state.activeProject;
  if (!active) return false;
  await host.unwatchProject(active.cwd);
  delete host.state.activeProject;
  host.activeProjectOwner = undefined;
  await host.persist();
  return true;
}

/**
 * Align the active project with one host working directory. A marker found
 * from `cwd` activates the project; leaving every marker clears the active
 * project while keeping the project scope for later reuse. This method never
 * throws for a missing marker, so a host pre-step hook can call it directly.
 */
export async function syncProjectDirectory(
  host: CoreServiceHost,
  cwd: string,
  options: { fileName?: string; apply?: boolean; watch?: boolean } = {},
): Promise<{
  action: "activated" | "deactivated" | "unchanged" | "none";
  cwd: string;
  active?: ProjectActivation;
  file?: ProjectFileInfo;
  previous?: ProjectActivation;
}> {
  await host.ready();
  const normalized = resolve(cwd);
  const found = await host.discoverProject(normalized, options.fileName);
  const active = host.activeProject();
  if (!found) {
    if (!active) return { action: "none", cwd: normalized };
    await host.deactivateProject();
    return { action: "deactivated", cwd: normalized, previous: structuredClone(active) };
  }
  if (active && host.sameProjectRoot(dirname(active.file), found.root)) {
    return {
      action: "unchanged",
      cwd: normalized,
      active: structuredClone(active),
      file: found,
    };
  }
  const result = await host.activateProject(normalized, {
    fileName: options.fileName,
    apply: options.apply !== false,
    watch: options.watch !== false,
  });
  return { action: "activated", cwd: normalized, active: result.active, file: result.file };
}
