/**
 * Provider-neutral call cards for the model-facing tools.
 *
 * Presenters are pure functions of the arguments: they run during replay too,
 * so they must not read state, clocks or secrets. Titles name the action and
 * scope; values and clear-text secrets stay out of the card (the panel is the
 * place that can reveal them after approval).
 * @module dsh-env-tools/present
 */
import type { GenericCallView, ToolCallView } from "@deepseek-ai/dsh-tools";

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function size(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function short(value: unknown): string {
  const id = text(value);
  return id.length > 8 ? `${id.slice(0, 8)}…` : id || "?";
}

function card(
  title: string,
  kind: GenericCallView["kind"],
  rawInput?: Record<string, unknown>,
): ToolCallView {
  return {
    card: "generic",
    kind,
    title,
    ...(rawInput === undefined ? {} : { rawInput }),
  };
}

/**
 * Card for one `env_*` call. Unknown tools return `undefined`, which keeps the
 * host's default argument rendering.
 */
export function presentEnvCall(tool: string, raw: unknown): ToolCallView | undefined {
  const args = record(raw);
  const scope = text(args.scope) || "project";
  switch (tool) {
    case "env_set":
      return card(`Set ${text(args.key) || "(missing key)"} in ${scope}`, "edit", {
        scope,
        strategy: text(args.strategy) || "replace",
        secret: args.secret === true,
      });
    case "env_unset":
      return card(`Remove ${size(args.keys)} variable(s) from ${scope}`, "delete", {
        keys: Array.isArray(args.keys) ? args.keys : [],
      });
    case "env_bundle":
      return card(`Apply ${size(args.changes)} change(s) to ${scope}`, "edit");
    case "env_import":
      return card(`Import .env into ${scope}`, "edit");
    case "env_apply":
      return card(`Apply plan ${short(args.planId)}`, "edit");
    case "env_rollback":
      return args.snapshotRef
        ? card(`Roll back to snapshot ${short(args.snapshotRef)}`, "move")
        : card("List environment snapshots", "read");
    case "env_export":
      return card(
        `Export ${scope} as ${text(args.format) || "json"}${args.includeSecrets === true ? " with secrets" : ""}`,
        "read",
      );
    case "env_vault_set":
      return card(`Store secret ${text(args.key) || "?"} in the vault (${scope})`, "edit");
    case "env_vault_import":
      return card(`Move ${text(args.key) || "?"} into the vault (${scope})`, "move");
    case "env_vault_remove":
      return card(`Remove vault reference ${text(args.key) || "?"} (${scope})`, "delete");
    default:
      return undefined;
  }
}

/** Card for one `runtime_*` call that changes installed versions or PATH. */
export function presentRuntimeCall(tool: string, raw: unknown): ToolCallView | undefined {
  const args = record(raw);
  const runtime = text(args.runtimeId) || text(args.id) || text(args.runtime) || "runtime";
  switch (tool) {
    case "runtime_install":
      return card(`Install ${runtime} ${text(args.version) || "latest"}`, "execute");
    case "runtime_use":
      return card(`Switch ${runtime} to ${text(args.version) || "current"}`, "execute");
    case "runtime_use_path":
      return card(`Use ${runtime} from ${text(args.dir) || "a directory"}`, "move");
    case "runtime_update":
      return card(`Update ${runtime}${args.dryRun === false ? "" : " (preview)"}`, "execute");
    case "runtime_lockfile":
      return card(`Runtime lockfile: ${text(args.action) || "read"}`, "edit");
    default:
      return undefined;
  }
}
