// R43: EnvService session pointers, watcher ownership and project refresh.
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { isWindowsPlatform } from "./path.js";
import { currentSession, runWithSession } from "./session.js";
import type { ProjectActivation, ScopeId } from "./types.js";
import type { ProjectWatch } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";

/** Active named scopes configured for this mount. */
export function activeScopes(host: CoreServiceHost): { profile?: string; session?: string } {
  return { profile: host.config.activeProfile, session: host.config.activeSession };
}

/**
 * Remember a DSH session object by its durable id. A resumed session can
 * replace an older object with the same id; move the project pointer when
 * the replacement has none, so the panel and the host keep one answer.
 */
export function rememberSession(host: CoreServiceHost, session: object): void {
  const id = (session as { id?: unknown }).id;
  if (typeof id !== "string" || id.length === 0) return;
  const previous = host.sessionRefs.get(id)?.deref();
  if (previous === session) return;
  const stub = host.sessionStubs.get(id);
  // A panel stub is already stable in its own map; promoting it to the
  // weak live-session map would let it be collected between two requests.
  if (stub === session) return;
  const source = previous ?? stub;
  const pointer = source ? host.sessionProjects.get(source) : undefined;
  host.sessionRefs.set(id, new WeakRef(session));
  if (source && source !== session) {
    if (pointer && !host.sessionProjects.has(session)) {
      host.sessionProjects.set(session, pointer);
    }
    host.sessionProjects.delete(source);
  }
  host.sessionStubs.delete(id);
}

export function sessionFor(host: CoreServiceHost, id: string): object {
  const ref = host.sessionRefs.get(id);
  const live = ref?.deref();
  if (live) return live;
  if (ref) host.sessionRefs.delete(id);
  const existing = host.sessionStubs.get(id);
  if (existing) return existing;
  const stub = Object.create(null) as object;
  Object.defineProperty(stub, "id", { value: id, enumerable: true });
  if (host.sessionStubs.size >= 128) {
    // The cap check guarantees a first key and a live stub.
    const oldest = host.sessionStubs.keys().next().value!;
    const stale = host.sessionStubs.get(oldest)!;
    host.sessionProjects.delete(stale);
    host.sessionStubs.delete(oldest);
  }
  host.sessionStubs.set(id, stub);
  return stub;
}

/**
 * Run a stateless panel request under the session named by its URL. The
 * id is only a lookup key: an unknown or stale id gets an empty session,
 * never the global last activation.
 */
export async function runInSession<T>(
  host: CoreServiceHost,
  id: string | undefined,
  run: () => T | Promise<T>,
): Promise<T> {
  if (!id) return run();
  return runWithSession(host.sessionFor(id), run);
}

/** Live owners of one watcher, pruning collected and duplicate references. */
export function liveWatchOwners(host: CoreServiceHost, watch: ProjectWatch): object[] {
  const live: object[] = [];
  let write = 0;
  for (const ref of watch.owners) {
    const owner = ref.deref();
    if (!owner) continue;
    live.push(owner);
    watch.owners[write] = ref;
    write += 1;
  }
  watch.owners.length = write;
  return live;
}

export function addWatchOwner(
  host: CoreServiceHost,
  watch: ProjectWatch,
  session: object | null,
): void {
  if (!session) {
    watch.panel = true;
    return;
  }
  if (!host.liveWatchOwners(watch).includes(session)) {
    watch.owners.push(new WeakRef(session));
  }
}

/**
 * Release one session's (or the panel's) interest in a root. The watcher
 * closes only when no session and no panel interest remain, so a panel
 * deactivation can never stop a watcher another session still uses.
 */
export function releaseWatchOwner(
  host: CoreServiceHost,
  root: string,
  session: object | null,
): boolean {
  const watch = host.projectWatches.get(root);
  if (!watch) return false;
  if (session === null) {
    if (!watch.panel) {
      host.closeWatchIfUnowned(root, watch);
      return false;
    }
    watch.panel = false;
  } else {
    const owners = host.liveWatchOwners(watch);
    const index = owners.indexOf(session);
    if (index < 0) {
      host.closeWatchIfUnowned(root, watch);
      return false;
    }
    owners.splice(index, 1);
    watch.owners.splice(0, watch.owners.length, ...owners.map((owner) => new WeakRef(owner)));
  }
  host.closeWatchIfUnowned(root, watch);
  return true;
}

/** Close a watcher whose last session/panel owner is gone. */
export function closeWatchIfUnowned(
  host: CoreServiceHost,
  root: string,
  watch: ProjectWatch,
): boolean {
  if (watch.panel || host.liveWatchOwners(watch).length > 0) return false;
  watch.handle.close();
  host.projectWatches.delete(root);
  return true;
}

/** Active project for the current session, or the panel-wide last activation. */
export function activeProject(host: CoreServiceHost): ProjectActivation | undefined {
  const session = currentSession();
  if (session) {
    // Registering here covers a host session that only reads state before
    // its first activation, so a later panel request can find it by id.
    host.rememberSession(session);
    return host.sessionProjects.get(session);
  }
  return host.state.activeProject;
}

/** True when a live session or the panel hint still points at one scope. */
export function scopeInUse(host: CoreServiceHost, scope: ScopeId): boolean {
  if (host.state.activeProject?.scope === scope) return true;
  const check = (session: object | undefined): boolean =>
    session !== undefined && host.sessionProjects.get(session)?.scope === scope;
  for (const ref of host.sessionRefs.values()) {
    if (check(ref.deref())) return true;
  }
  for (const stub of host.sessionStubs.values()) {
    if (check(stub)) return true;
  }
  return false;
}

/** True when `candidate` is strictly below `root`. */
export function isDescendantPath(host: CoreServiceHost, root: string, candidate: string): boolean {
  // `path.relative` is case-insensitive on Windows, so normalizing case by
  // hand would be wrong on POSIX and unnecessary here.
  const rel = relative(resolve(root), resolve(candidate));
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Map a caller directory to the watcher key. Watchers are keyed by the
 * canonical project root, while callers may still hold the subdirectory they
 * activated from.
 */
export async function watchRootForRelease(
  host: CoreServiceHost,
  cwd: string,
  fileName: string,
): Promise<string> {
  const requested = resolve(cwd);
  if (host.projectWatches.has(requested)) return requested;
  const found = await host.discoverProject(requested, fileName);
  if (found && host.projectWatches.has(found.root)) return found.root;
  const active = host.activeProject();
  if (active && host.sameProjectRoot(active.cwd, requested)) {
    const activeRoot = dirname(active.file);
    if (host.projectWatches.has(activeRoot)) return activeRoot;
  }
  return requested;
}

/**
 * Release the activating session's (or panel's) watchers that sit under a
 * newly activated root and no longer have a marker of their own. They were
 * installed before the root marker existed and observe the same ancestors, so
 * keeping them would let a later marker edit reactivate the parent after the
 * session moved elsewhere. A nested directory with its own marker is a
 * separate project and is kept.
 */
export async function releaseSubsumedWatches(
  host: CoreServiceHost,
  root: string,
  session: object | null | undefined,
  fileName?: string,
): Promise<void> {
  const marker = fileName ?? host.config.defaultProjectFile;
  for (const key of Array.from(host.projectWatches.keys())) {
    if (host.sameProjectRoot(key, root) || !host.isDescendantPath(root, key)) continue;
    const found = await host.discoverProject(key, marker);
    if (found && host.sameProjectRoot(found.root, key)) continue;
    host.releaseWatchOwner(key, session ?? null);
  }
}

export function sameProjectRoot(host: CoreServiceHost, left: string, right: string): boolean {
  return isWindowsPlatform()
    ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
    : resolve(left) === resolve(right);
}

/** Rebind a marker change; `null` means the marker disappeared. */
export async function refreshProject(
  host: CoreServiceHost,
  cwd: string,
  options: { fileName?: string; apply?: boolean },
): Promise<ProjectActivation | null | undefined> {
  try {
    const found = await host.discoverProject(cwd, options.fileName);
    if (!found) {
      const active = host.activeProject();
      if (active && host.sameProjectRoot(active.cwd, resolve(cwd))) {
        // The marker that established the active project disappeared. Close
        // the watcher and clear the binding so the next pre-step cannot keep
        // resolving the project alias against a deleted file.
        await host.deactivateProject();
      }
      host.emit("env/projectMissing", { cwd: resolve(cwd) });
      return null;
    }
    const result = await host.activateProject(cwd, {
      fileName: options.fileName,
      apply: options.apply !== false,
      watch: false,
    });
    host.emit("env/projectActivated", result.active);
    return result.active;
  } catch (error) {
    host.emit("env/projectError", {
      cwd: resolve(cwd),
      message: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}
