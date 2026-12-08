import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { SourceFormat, SourceKind } from "dsh-env-runtime";
import { OUT, asJson, runtimeOf, renderJson } from "./helpers.js";

const runtimeIdParam = {
  type: "string" as const,
  description: "Runtime id, for example node, python, go or rust.",
  required: true as const,
};

/** Build the six runtime_* tools. */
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
      name: "runtime_versions",
      description: "List installed and remote versions of one runtime.",
      parameters: {
        runtimeId: runtimeIdParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const result = await runtime.versions(args.runtimeId);
        return asJson({ runtimeId: args.runtimeId, ...result });
      },
    }),

    defineTool({
      name: "runtime_install",
      description:
        "Install one runtime version through its adapter: native download, nvm, pyenv or rustup.",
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
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        return asJson(await runtimeOf(ctx).install(args.runtimeId, args.version, args.sourceId));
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
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        return asJson(await runtimeOf(ctx).use(args.runtimeId, args.version, args.scope));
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
