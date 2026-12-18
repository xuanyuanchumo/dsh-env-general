/**
 * Host-settings bridge.
 *
 * DSH's settings service projects schema fields marked `.volatile()` into
 * stable references read with `.get()`. Plain config objects and references
 * therefore coexist while a plugin is being mounted or reloaded. Services read
 * configuration during normal operations, not only at construction, so they
 * need a single access path that unwraps the current value without changing
 * their call sites.
 */

/** Minimal structural view of a host settings service. */
export interface SettingsFace {
  configure?: (presentation: { auto?: boolean }) => unknown;
}

/** Minimal structural view of the host settings mutation surface. */
export interface SettingsMutationFace {
  describe?: () => Array<{ ns?: unknown; revision?: unknown }>;
  mutate?: (
    ns: string,
    ops: readonly { op: "set"; path: readonly string[]; value: unknown }[],
    expectedRevision?: number,
  ) => Promise<void>;
}

/** Outcome of a best-effort write to this plugin's own volatile settings. */
export interface SettingsWriteResult {
  updated: boolean;
  namespace?: string;
  /** Stable reason code when the write did not happen. */
  reason?: string;
  /** Host error text, when there was one. */
  message?: string;
  /** True when the host refused the write because the revision moved. */
  conflict?: boolean;
}

interface ContextFace {
  get?: (name: string, required?: boolean) => unknown;
  effect?: (factory: () => () => void, label: string) => unknown;
}

/** A DSH volatile configuration reference. */
export interface VolatileValue<T = unknown> {
  get(): T;
}

function isVolatile(value: unknown): value is VolatileValue {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { get?: unknown }).get === "function"
  );
}

/**
 * Return a read-through view of a plugin config.
 *
 * Every property access resolves volatile leaves to their current snapshot.
 * The proxy is cached per source object, so nested objects keep identity while
 * the values below them remain live. Config objects contain only data; class
 * instances and functions are intentionally not re-wrapped.
 */
export function liveConfig<T extends object>(config: T): T {
  const wrapped = new WeakMap<object, object>();
  const wrap = (value: unknown): unknown => {
    if (isVolatile(value)) return wrap(value.get());
    if (value === null || typeof value !== "object") return value;
    const known = wrapped.get(value);
    if (known) return known;
    const proxy = new Proxy(value, {
      get(target, key, receiver) {
        return wrap(Reflect.get(target, key, receiver));
      },
    });
    wrapped.set(value, proxy);
    return proxy;
  };
  return wrap(config) as T;
}

/**
 * Ask the host to project this plugin's volatile config fields into a settings
 * page. Registration is optional: CLI/headless hosts and older DSH builds do
 * not expose `ctx.settings`, and a missing settings page must never prevent
 * the plugin from loading. The effect owns the registration so hot reload
 * releases the namespace before the next mount claims it.
 */
export function configureSettings(ctx: unknown, label: string): void {
  const host = ctx as ContextFace | undefined;
  const settings = host?.get?.("settings", false) as SettingsFace | undefined;
  if (typeof settings?.configure !== "function") return;
  const register = (): (() => void) => {
    try {
      const dispose = settings.configure!({ auto: true });
      return typeof dispose === "function" ? (dispose as () => void) : () => {};
    } catch {
      // A duplicate registration during hot reload is already owned by the
      // previous effect; keep loading instead of failing the whole plugin.
      return () => {};
    }
  };
  if (typeof host?.effect === "function") {
    try {
      host.effect(register, label);
      return;
    } catch {
      // Older hosts may expose a different effect signature. Fall through to
      // a direct registration; the host still owns the page lifetime.
    }
  }
  register();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Profile entry id owned by the calling plugin context. The host exposes the
 * entry on the fiber; older embeddings may only carry `options.id`.
 */
export function ownSettingsNamespace(ctx: unknown): string | undefined {
  const fiber = (
    ctx as { fiber?: { entry?: { id?: unknown; options?: { id?: unknown } } } } | undefined
  )?.fiber;
  const optionId = fiber?.entry?.options?.id;
  if (typeof optionId === "string" && optionId.length > 0) return optionId;
  const entryId = fiber?.entry?.id;
  if (typeof entryId !== "string" || entryId.length === 0) return undefined;
  // Nested bundle entries prefix the profile entry id with their parent
  // (`include:dsh-env-system`); the settings namespace is the bare id.
  const separator = entryId.lastIndexOf(":");
  return separator >= 0 ? entryId.slice(separator + 1) : entryId;
}

/**
 * Persist selected volatile fields of this plugin through DSH settings.
 *
 * The host `ctx.settings` service is optional: headless and older hosts may
 * not expose it. A missing service, an unexposed namespace (nested include) or
 * a plugin without volatile fields returns a structured reason instead of
 * throwing, so a settings-page convenience never breaks a tool call. A stale
 * revision is retried once with the fresh descriptor.
 */
export async function updateOwnVolatileSettings(
  ctx: unknown,
  patch: Record<string, unknown>,
): Promise<SettingsWriteResult> {
  const keys = Object.keys(patch).filter((key) => patch[key] !== undefined);
  if (keys.length === 0) return { updated: false, reason: "empty_patch" };
  const host = ctx as { get?: (name: string, required?: boolean) => unknown } | undefined;
  const settings = host?.get?.("settings", false) as SettingsMutationFace | undefined;
  if (typeof settings?.mutate !== "function" || typeof settings.describe !== "function") {
    return { updated: false, reason: "host_settings_unavailable" };
  }
  const namespace = ownSettingsNamespace(ctx);
  if (!namespace) return { updated: false, reason: "namespace_unavailable" };
  let descriptor: { ns?: unknown; revision?: unknown } | undefined;
  try {
    descriptor = settings.describe().find((row) => row?.ns === namespace);
  } catch (error) {
    return {
      updated: false,
      namespace,
      reason: "settings_describe_failed",
      message: messageOf(error),
    };
  }
  if (!descriptor) return { updated: false, namespace, reason: "namespace_not_exposed" };
  const ops = keys.map((key) => ({ op: "set" as const, path: [key], value: patch[key] }));
  const revisionOf = (row: { revision?: unknown } | undefined): number | undefined =>
    typeof row?.revision === "number" ? row.revision : undefined;
  try {
    await settings.mutate(namespace, ops, revisionOf(descriptor));
    return { updated: true, namespace };
  } catch (error) {
    const message = messageOf(error);
    const conflict =
      (error as { code?: unknown } | null)?.code === "SETTINGS_CONFLICT" ||
      /changed since it was read/u.test(message);
    if (!conflict) {
      return { updated: false, namespace, reason: "settings_write_failed", message };
    }
    try {
      const fresh = settings.describe().find((row) => row?.ns === namespace);
      await settings.mutate(namespace, ops, revisionOf(fresh));
      return { updated: true, namespace, reason: "revision_refreshed" };
    } catch (retryError) {
      return {
        updated: false,
        namespace,
        reason: "settings_conflict",
        conflict: true,
        message: messageOf(retryError),
      };
    }
  }
}
