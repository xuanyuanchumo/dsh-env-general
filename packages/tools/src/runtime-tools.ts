import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { RuntimeSpec, SourceFormat, SourceKind } from "dsh-env-runtime";
import { OUT, asJson, runtimeOf, renderJson } from "./helpers.js";

const runtimeIdParam = {
  type: "string" as const,
  description: "Runtime id, for example node, python, go or rust.",
  required: true as const,
};

/** Build the ten runtime_* tools. */
export function runtimeTools(ctx: Context): ToolDefinition[] {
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
        const withScope = args.scope
          ? await Promise.all(
              rows.map(async (row) => ({
                ...row,
                scopeVersion: await runtime.current(row.id, args.scope!),
              })),
            )
          : rows;
        return asJson({ runtimes: withScope });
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
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const result = await runtime.versions(args.runtimeId, {
          prerelease: args.prerelease === true,
        });
        return asJson({ runtimeId: args.runtimeId, ...result });
      },
    }),

    defineTool({
      name: "runtime_install",
      description:
        "Install one runtime version through its adapter: native download, nvm, sdkman, pyenv, gvm or rustup.",
      parameters: {
        runtimeId: runtimeIdParam,
        version: {
          type: "string",
          description: "Exact version, for example 24.11.0.",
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
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        await runtime.remove(args.runtimeId, args.version);
        return asJson({ runtimeId: args.runtimeId, version: args.version, removed: true });
      },
    }),

    defineTool({
      name: "runtime_use",
      description:
        "Point a scope at an installed version by rewriting PATH and the runtime home variable.",
      parameters: {
        runtimeId: runtimeIdParam,
        version: { type: "string", description: "Exact installed version.", required: true },
        scope: {
          type: "string",
          description: "Scope to change: project, session, profile, dshGlobal or user.",
          required: true,
        },
        force: {
          type: "boolean",
          description: "Switch even when the runtime is pinned to another version.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        return asJson(
          await runtimeOf(ctx).use(args.runtimeId, args.version, args.scope, {
            force: args.force === true,
          }),
        );
      },
    }),

    defineTool({
      name: "runtime_lock",
      description:
        "Pin a runtime to one installed version. Omit version to unlock; locked runtimes reject removal and silent switching.",
      parameters: {
        runtimeId: runtimeIdParam,
        version: {
          type: "string",
          description: "Installed version to pin. Omit to unlock.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson(await runtime.lockVersion(args.runtimeId, args.version?.trim() || null));
      },
    }),

    defineTool({
      name: "runtime_job",
      description:
        "Inspect or cancel background runtime jobs: list, get or cancel. Install jobs report " +
        "a live progress line and keep the terminal result.",
      parameters: {
        action: { type: "string", description: "list, get or cancel.", required: true },
        jobId: { type: "string", description: "Job id returned by runtime_install." },
        reason: { type: "string", description: "Cancellation reason." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        if (args.action === "list") return asJson({ jobs: runtime.jobList() });
        if (!args.jobId) throw new Error("jobId is required");
        if (args.action === "cancel") {
          const cancelled = runtime.jobCancel(args.jobId, args.reason);
          return asJson({ jobId: args.jobId, cancelled, job: runtime.jobGet(args.jobId) ?? null });
        }
        if (args.action === "get") {
          return asJson({ job: runtime.jobGet(args.jobId) ?? null });
        }
        throw new Error(`unknown job action: ${args.action}`);
      },
    }),

    defineTool({
      name: "runtime_add",
      description:
        "Register a custom runtime family (envKey, root, executable, version args, sources) " +
        "without changing plugin code. Re-registering the same id replaces it.",
      parameters: {
        runtimeId: runtimeIdParam,
        displayName: { type: "string", description: "Label shown in the panel.", required: true },
        envKey: { type: "string", description: "Home variable, e.g. MY_SDK_HOME.", required: true },
        root: {
          type: "string",
          description: "Directory holding <version> folders.",
          required: true,
        },
        exe: {
          type: "string",
          description: "Executable path relative to the version root.",
          required: true,
        },
        binSubdir: { type: "string", description: "Executable subdirectory, e.g. bin." },
        versionArgs: {
          type: "array",
          items: { type: "string" },
          description: "Arguments that print a version; defaults to --version.",
        },
        adapter: { type: "string", description: "native, auto, nvm, pyenv or rustup." },
        sources: {
          type: "array",
          description: "Version indexes: {id,url,format,kind}.",
          items: { type: "object", additionalProperties: true },
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const spec: RuntimeSpec = {
          id: args.runtimeId,
          displayName: args.displayName,
          adapter: (args.adapter ?? "auto") as RuntimeSpec["adapter"],
          envKey: args.envKey,
          root: args.root,
          binSubdir: args.binSubdir ?? "",
          exe: args.exe,
          versionArgs: args.versionArgs?.length ? args.versionArgs : ["--version"],
          sources: (args.sources ?? []).map((source) => ({
            id: String((source as Record<string, unknown>).id ?? ""),
            kind: String((source as Record<string, unknown>).kind ?? "custom") as SourceKind,
            url: String((source as Record<string, unknown>).url ?? ""),
            format: String((source as Record<string, unknown>).format ?? "json") as SourceFormat,
          })),
        };
        return asJson({ runtime: await runtime.addRuntime(spec) });
      },
    }),

    defineTool({
      name: "runtime_detect",
      description: "Run the installed binary to detect the version it reports.",
      parameters: {
        runtimeId: runtimeIdParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const found = await runtimeOf(ctx).detect(args.runtimeId);
        return asJson({ runtimeId: args.runtimeId, found: found ?? null });
      },
    }),

    defineTool({
      name: "source_list",
      description: "List version sources of one runtime.",
      parameters: {
        runtimeId: runtimeIdParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson({
          runtimeId: args.runtimeId,
          sources: await runtime.sources(args.runtimeId),
        });
      },
    }),

    defineTool({
      name: "source_add",
      description: "Add a custom version index to one runtime.",
      parameters: {
        runtimeId: runtimeIdParam,
        id: { type: "string", description: "Source id, unique per runtime.", required: true },
        url: { type: "string", description: "HTTP(S) URL of the index.", required: true },
        format: {
          type: "string",
          description: "Index format: node, go, json or text.",
          required: true,
        },
        kind: { type: "string", description: "official, custom or mirror. Defaults to custom." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const source = await runtime.addSource(args.runtimeId, {
          id: args.id,
          url: args.url,
          format: args.format as SourceFormat,
          kind: (args.kind ?? "custom") as SourceKind,
        });
        return asJson({ added: source });
      },
    }),

    defineTool({
      name: "source_test",
      description: "Probe one or every source of a runtime and report entry counts.",
      parameters: {
        runtimeId: runtimeIdParam,
        sourceId: { type: "string", description: "Probe only this source." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson({
          runtimeId: args.runtimeId,
          probes: await runtime.testSources(args.runtimeId, args.sourceId),
        });
      },
    }),
  ];
}
