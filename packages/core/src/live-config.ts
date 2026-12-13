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
