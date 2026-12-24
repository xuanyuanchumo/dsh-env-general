import type { Context } from "@deepseek-ai/cordis";
import { runtimeIdParam } from "./runtime-tools-common.js";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { presentRuntimeCall } from "./present.js";
import { OUT, asJson, coreOf, runtimeOf, renderJson } from "./helpers.js";

export function runtimeInstallTools(ctx: Context): ToolDefinition[] {
  return [
    defineTool({
      name: "runtime_list",
      description:
        "List runtime families with the resolved adapter, installed versions and the active version.",
      parameters: {
        scope: { type: "string", description: "Also report the active version of this scope." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const rows = await runtime.list();
        const scoped = args.scope
          ? typeof runtime.currentMany === "function"
            ? await runtime.currentMany(
                rows.map((row) => row.id),
                args.scope,
              )
            : undefined
          : undefined;
        const withScope = args.scope
          ? await Promise.all(
              rows.map(async (row) => ({
                ...row,
                scopeVersion: scoped ? scoped[row.id] : await runtime.current(row.id, args.scope!),
              })),
            )
          : rows;
        return asJson({ runtimes: withScope });
      },
    }),

    defineTool({
      name: "runtime_import",
      description:
        "Preview or apply runtime versions pinned by a project's ecosystem files " +
        "(.nvmrc, .node-version, .python-version, .ruby-version, mise.toml, .tool-versions, " +
        "rust-toolchain.toml, global.json, .sdkmanrc, .java-version, package.json " +
        "Volta/packageManager/engines). " +
        "Preview is the default and never writes " +
        "the files or installs anything. Apply only switches runtimes whose exact version " +
        "is already installed; missing versions are reported for runtime_install.",
      parameters: {
        cwd: {
          type: "string",
          description: "Project directory to scan; defaults to the current directory.",
        },
        scope: {
          type: "string",
          description:
            "Scope to change when apply is true: project (default), session, profile, dshGlobal or user.",
        },
        apply: {
          type: "boolean",
          description: "Switch installed pins. Defaults to false (preview only).",
        },
        runtimes: {
          type: "array",
          items: { type: "string" },
          description: "Only apply these runtime ids; omit to apply every installed pin.",
        },
        force: {
          type: "boolean",
          description: "Switch even when a runtime is pinned to another version.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const core = coreOf(ctx);
        const cwd = args.cwd?.trim() || process.cwd();
        let scope = args.scope?.trim() || "project";
        if (scope === "project") {
          const project = await core.projectFor(cwd).catch(() => undefined);
          if (project) scope = project.id;
        }
        return asJson(
          await runtime.applyVersionFiles(cwd, scope, {
            apply: args.apply === true,
            ...(args.runtimes ? { runtimes: args.runtimes } : {}),
            force: args.force === true,
          }),
        );
      },
    }),

    defineTool({
      name: "runtime_select",
      description:
        "Choose which runtime families belong to the user-configured environment. Selection never installs missing versions; an empty list clears the selection.",
      parameters: {
        runtimeIds: {
          type: "array",
          items: { type: "string" },
          description: "Runtime ids to keep, for example node, python or java.",
          required: true,
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const runtimes = await runtime.select(args.runtimeIds);
        return asJson({
          selected: runtimes.filter((row) => row.selected).map((row) => row.id),
          runtimes,
        });
      },
    }),

    defineTool({
      name: "runtime_versions",
      description: "List installed and remote versions of one runtime.",
      parameters: {
        runtimeId: runtimeIdParam,
        prerelease: {
          type: "boolean",
          description: "Include rc, beta and nightly versions in the remote rows.",
        },
        refresh: {
          type: "boolean",
          description: "Bypass the remote index cache and fetch every source again.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const result = await runtime.versions(args.runtimeId, {
          prerelease: args.prerelease === true,
          ...(args.refresh === true ? { force: true } : {}),
        });
        return asJson({ runtimeId: args.runtimeId, ...result });
      },
    }),

    defineTool({
      name: "runtime_check_updates",
      description:
        "Check configured runtimes for newer versions in one batch. Each row reports update, current, available or unavailable without installing anything.",
      parameters: {
        runtimeIds: {
          type: "array",
          items: { type: "string" },
          description: "Only check these runtime ids; omit to check every configured family.",
        },
        prerelease: {
          type: "boolean",
          description: "Treat rc, beta and nightly rows as candidates.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson(
          await runtime.checkUpdates({
            runtimeIds: args.runtimeIds,
            prerelease: args.prerelease === true,
          }),
        );
      },
    }),

    defineTool({
      name: "runtime_update",
      presentCall: (args) => presentRuntimeCall("runtime_update", args),
      description:
        "Preview or apply a same-major runtime update. The current version stays installed for " +
        "rollback; a newer major is reported as major-available instead of being installed. " +
        "Applying installs the target when needed and switches the scope in one step.",
      parameters: {
        runtimeId: runtimeIdParam,
        scope: {
          type: "string",
          description:
            "Scope to switch after the update: project, session, profile, dshGlobal or user.",
          required: true,
        },
        dryRun: {
          type: "boolean",
          description:
            "Preview current, target and installed state without installing or switching. " +
            "Defaults to true; set false to install and switch.",
        },
        allowMajor: {
          type: "boolean",
          description: "Allow a newer major version to become the target.",
        },
        force: {
          type: "boolean",
          description: "Update even when the runtime is pinned to another version.",
        },
        prerelease: {
          type: "boolean",
          description: "Treat rc, beta and nightly rows as candidates.",
        },
        sourceId: {
          type: "string",
          description: "Source id used when the target must be installed.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson(
          await runtime.update(args.runtimeId, {
            scope: args.scope,
            apply: args.dryRun === false,
            allowMajor: args.allowMajor === true,
            force: args.force === true,
            prerelease: args.prerelease === true,
            sourceId: args.sourceId,
          }),
        );
      },
    }),

    defineTool({
      name: "runtime_install",
      presentCall: (args) => presentRuntimeCall("runtime_install", args),
      description:
        "Install one runtime version through its adapter: native download, nvm, sdkman, pyenv, gvm or rustup. " +
        "Native accepts exact versions, major/minor prefixes such as 18.x, comparator ranges such as " +
        ">=18 <20, caret/tilde ranges, and lts/latest/stable.",
      parameters: {
        runtimeId: runtimeIdParam,
        version: {
          type: "string",
          description:
            "Exact version, prefix (18.x), comparator/caret/tilde range (>=18 <20), or lts/latest/stable.",
          required: true,
        },
        sourceId: {
          type: "string",
          description: "Source id; defaults to the first configured source.",
        },
        background: {
          type: "boolean",
          description: "Start a pollable background job instead of waiting for the install.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        if (args.background === true) {
          const jobId = runtime.installBackground(args.runtimeId, args.version, args.sourceId);
          return asJson({
            runtimeId: args.runtimeId,
            version: args.version,
            jobId,
            status: "running",
          });
        }
        return asJson(await runtime.install(args.runtimeId, args.version, args.sourceId));
      },
    }),

    defineTool({
      name: "runtime_remove",
      description:
        "Delete one installed runtime version through its adapter. The active version is protected.",
      parameters: {
        runtimeId: runtimeIdParam,
        version: { type: "string", description: "Exact installed version.", required: true },
        allowExternal: {
          type: "boolean",
          description:
            "Also delete a copy under installRoots. External versions stay read-only unless this " +
            "flag is set explicitly.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        await runtime.remove(args.runtimeId, args.version, {
          allowExternal: args.allowExternal === true,
        });
        return asJson({ runtimeId: args.runtimeId, version: args.version, removed: true });
      },
    }),

    defineTool({
      name: "runtime_use",
      presentCall: (args) => presentRuntimeCall("runtime_use", args),
      description:
        "Point a scope at an installed version by rewriting PATH and the runtime home variable. " +
        "project, session, profile, dshGlobal and user scopes never require administrator rights; " +
        "user writes the current-user environment (HKCU on Windows and user shell profiles on POSIX).",
      parameters: {
        runtimeId: runtimeIdParam,
        version: { type: "string", description: "Exact installed version.", required: true },
        scope: {
          type: "string",
          description:
            "Scope to change: project, session, profile, dshGlobal or user (none requires administrator rights).",
          required: true,
        },
        force: {
          type: "boolean",
          description: "Switch even when the runtime is pinned to another version.",
        },
        dryRun: {
          type: "boolean",
          description:
            "Preview the PATH/home change as a plan without writing it. Defaults to true; " +
            "apply the returned planId with env_apply to switch for real.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        return asJson(
          await runtimeOf(ctx).use(args.runtimeId, args.version, args.scope, {
            force: args.force === true,
            dryRun: args.dryRun !== false,
          }),
        );
      },
    }),
  ];
}
