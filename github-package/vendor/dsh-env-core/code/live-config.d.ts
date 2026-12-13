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
    configure?: (presentation: {
        auto?: boolean;
    }) => unknown;
}
/** A DSH volatile configuration reference. */
export interface VolatileValue<T = unknown> {
    get(): T;
}
/**
 * Return a read-through view of a plugin config.
 *
 * Every property access resolves volatile leaves to their current snapshot.
 * The proxy is cached per source object, so nested objects keep identity while
 * the values below them remain live. Config objects contain only data; class
 * instances and functions are intentionally not re-wrapped.
 */
export declare function liveConfig<T extends object>(config: T): T;
/**
 * Ask the host to project this plugin's volatile config fields into a settings
 * page. Registration is optional: CLI/headless hosts and older DSH builds do
 * not expose `ctx.settings`, and a missing settings page must never prevent
 * the plugin from loading. The effect owns the registration so hot reload
 * releases the namespace before the next mount claims it.
 */
export declare function configureSettings(ctx: unknown, label: string): void;
