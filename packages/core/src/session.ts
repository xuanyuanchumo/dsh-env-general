import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The host can run several sessions in one process. Project activation is a
 * session-local pointer even though the project scopes themselves are shared;
 * this storage lets the tool layer tell the service which session is calling
 * without adding a session parameter to every public method.
 */
const sessions = new AsyncLocalStorage<object>();

/** Run one operation with the calling session attached, if the host supplied one. */
export function runWithSession<T>(session: object | undefined, run: () => T): T {
  return session ? sessions.run(session, run) : run();
}

/** Session attached to the current asynchronous operation, if any. */
export function currentSession(): object | undefined {
  return sessions.getStore();
}
