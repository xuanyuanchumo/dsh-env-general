import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode, keyId } from "dsh-env-core";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import { presentEnvCall } from "./present.js";
import {
  applyPlan,
  applyVaultPlan,
  messageOf,
  previousVaultValue,
  scopeParam,
  storeVaultForPlan,
  type EnvToolOptions,
} from "./env-tool-support.js";
import { credentialsOf, removeVaultRef, vaultRef, vaultRotation } from "./vault.js";

/** Build the project-binding and vault tools; kept apart from variable CRUD. */
export function projectVaultTools(ctx: Context, options: EnvToolOptions): ToolDefinition[] {
  return [
    defineTool({
      name: "env_project",
      description:
        "Bind, list or resolve project scopes by directory. A working directory matches " +
        "the deepest project root; globs (`**`, `*`, `?`) are relative to that root. " +
        "`discover` reads the nearest .dshenv.toml; `preview` reports the bind target and " +
        "the [env] diff without changing state; `activate` binds it, copies `[env]` entries " +
        "and starts watching the marker; `deactivate` clears the active binding without deleting " +
        "the project scope; `remove` deletes a project scope and its entries (requires force when " +
        "entries exist, and refuses while the project is active); `watch`/`unwatch` manage that " +
        "watcher explicitly.",
      parameters: {
        action: {
          type: "string",
          description:
            "bind, list, match, discover, preview, activate, deactivate, remove, watch, unwatch or current.",
          required: true,
        },
        name: { type: "string", description: "Project scope name (without the project: prefix)." },
        origin: { type: "string", description: "Absolute project directory." },
        globs: {
          type: "array",
          items: { type: "string" },
          description: "Relative directory globs, e.g. packages/**.",
        },
        cwd: {
          type: "string",
          description: "Working directory to resolve for match/discover/activate.",
        },
        file: { type: "string", description: "Marker file name, default .dshenv.toml." },
        apply: {
          type: "boolean",
          description:
            "For activate/watch, commit the parsed [env] entries and re-apply on marker changes. Defaults to true.",
        },
        force: {
          type: "boolean",
          description:
            "For remove, also delete the project's variables. Without it a non-empty project is refused.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        if (args.action === "current") {
          return asJson(await core.currentProject());
        }
        if (args.action === "discover") {
          const cwd = args.cwd || process.cwd();
          const file = await core.discoverProject(cwd, args.file);
          return asJson({ cwd, file: file ?? null });
        }
        if (args.action === "preview") {
          const cwd = args.cwd || process.cwd();
          return asJson(await core.previewProjectActivation(cwd, { fileName: args.file }));
        }
        if (args.action === "activate") {
          const cwd = args.cwd || process.cwd();
          return asJson(
            await core.activateProject(cwd, {
              fileName: args.file,
              apply: args.apply !== false,
            }),
          );
        }
        if (args.action === "watch") {
          const cwd = args.cwd || process.cwd();
          return asJson(
            await core.watchProject(cwd, {
              fileName: args.file,
              apply: args.apply !== false,
            }),
          );
        }
        if (args.action === "deactivate") {
          const removed = await core.deactivateProject();
          return asJson({ removed, current: await core.currentProject() });
        }
        if (args.action === "unwatch") {
          const cwd = args.cwd || process.cwd();
          return asJson(await core.unwatchProject(cwd));
        }
        if (args.action === "remove") {
          if (!args.name) {
            throw new EnvError(ErrorCode.valueInvalid, "name is required for remove");
          }
          return asJson(await core.removeProject(args.name, { force: args.force === true }));
        }
        if (args.action === "bind") {
          if (!args.name || !args.origin) {
            throw new EnvError(ErrorCode.valueInvalid, "name and origin are required for bind");
          }
          const node = await core.bindProject(args.name, args.origin, args.globs ?? []);
          return asJson({ project: node });
        }
        if (args.action === "list") {
          return asJson({ projects: await core.projects() });
        }
        if (args.action === "match") {
          if (!args.cwd) throw new EnvError(ErrorCode.valueInvalid, "cwd is required for match");
          const node = await core.projectFor(args.cwd);
          return asJson({ cwd: args.cwd, project: node ?? null, scope: node?.id ?? null });
        }
        throw new EnvError(ErrorCode.valueInvalid, `unknown project action: ${args.action}`);
      },
    }),

    defineTool({
      name: "env_vault_set",
      presentCall: (args) => presentEnvCall("env_vault_set", args),
      description:
        "Store a secret in the host credential vault and reference it by a stable refId. " +
        "The vault value never enters plugin state; only the refId is planned. " +
        "Writing an existing ref rotates the secret in place.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
        value: { type: "string", description: "Secret value to store.", required: true },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        // Existing ref entries keep their stored refId so upgrading the id
        // scheme never orphans a secret that is already in the host vault.
        // A state read failure here is not fatal: the fresh ref is used and
        // the real state error surfaces from apply/cleanup below.
        let ref = vaultRef(args.scope, args.key);
        try {
          const raw = await core.rawEntries(args.scope);
          const existing = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
          if (existing?.kind === "ref" && existing.value) ref = existing.value;
        } catch {
          // keep the freshly derived ref
        }
        const plan = await core.planSet(args.scope, args.key, ref, {
          actor: "tool:env_vault_set",
          kind: "ref",
        });
        const previous = await previousVaultValue(ctx, ref);
        await storeVaultForPlan(ctx, core, plan.id, ref, args.value);
        return asJson({
          ref,
          rotated: previous !== undefined,
          ...(await applyVaultPlan(
            ctx,
            core,
            plan.id,
            args.scope,
            args.key,
            ref,
            "tool:env_vault_set",
            options,
            previous,
          )),
        });
      },
    }),

    defineTool({
      name: "env_vault_import",
      presentCall: (args) => presentEnvCall("env_vault_import", args),
      description:
        "Move a plaintext secret variable into the host credential vault and replace it " +
        "in place with a ref entry. Already referenced entries are left untouched.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const raw = await core.rawEntries(args.scope);
        const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
        if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
        if (entry.kind === "ref")
          return asJson({ key: entry.key, ref: entry.value, changed: false });
        const ref = vaultRef(args.scope, entry.key);
        const plan = await core.planSet(args.scope, entry.key, ref, {
          actor: "tool:env_vault_import",
          kind: "ref",
        });
        const previous = await previousVaultValue(ctx, ref);
        await storeVaultForPlan(ctx, core, plan.id, ref, entry.value);
        return asJson({
          ref,
          changed: true,
          ...(await applyVaultPlan(
            ctx,
            core,
            plan.id,
            args.scope,
            entry.key,
            ref,
            "tool:env_vault_import",
            options,
            previous,
          )),
        });
      },
    }),

    defineTool({
      name: "env_vault_remove",
      presentCall: (args) => presentEnvCall("env_vault_remove", args),
      description: "Delete a referenced variable and its stored vault secret.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const raw = await core.rawEntries(args.scope);
        const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
        if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
        if (entry.kind !== "ref") {
          throw new EnvError(ErrorCode.valueInvalid, `${entry.key} is not a vault reference`);
        }
        if (!credentialsOf(ctx)) {
          throw new EnvError(
            ErrorCode.secretUnavailable,
            "the host does not expose ctx.credentials; cannot remove this secret",
          );
        }
        const plan = await core.planUnset(args.scope, [entry.key], "tool:env_vault_remove");
        const applied = await applyPlan(ctx, core, plan.id, "tool:env_vault_remove", options);
        try {
          await removeVaultRef(ctx, entry.value);
          return asJson({ removed: entry.value, ...applied });
        } catch (error) {
          // The reference is already gone. Keep the successful state change and
          // report the orphaned secret instead of failing after commit.
          return asJson({
            removed: entry.value,
            warning: `variable removed, but vault cleanup failed: ${messageOf(error)}`,
            ...applied,
          });
        }
      },
    }),

    defineTool({
      name: "env_vault_list",
      description:
        "List referenced variables, whether each vault record is configured, and rotation age.",
      parameters: {
        scope: scopeParam,
        reveal: { type: "boolean", description: "Ask the host for a masked preview." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const list = await core.list(args.scope, { limit: 500 });
        const refs = list.entries.filter((entry) => entry.kind === "ref");
        const credentials = credentialsOf(ctx);
        const journal = await core.journal({ scope: args.scope, limit: 500 });
        const maxAgeDays = options.vaultMaxAgeDays ?? 90;
        const rows = await Promise.all(
          refs.map(async (entry) => {
            const info = credentials?.describe
              ? await credentials.describe(entry.value as never).catch(() => undefined)
              : undefined;
            const rotation = vaultRotation(journal.records, entry.key, maxAgeDays);
            return {
              key: entry.key,
              ref: entry.value,
              configured: info?.configured === true,
              source: info?.source,
              masked: args.reveal === true ? info?.masked : undefined,
              ...(rotation.rotatedAt
                ? {
                    rotatedAt: rotation.rotatedAt,
                    ageDays: rotation.ageDays,
                    rotationDue: rotation.rotationDue,
                  }
                : {}),
            };
          }),
        );
        return asJson({
          scope: args.scope,
          refs: rows,
          count: rows.length,
          rotationDue: rows.filter((row) => row.rotationDue === true).length,
          maxAgeDays,
        });
      },
    }),
  ];
}
