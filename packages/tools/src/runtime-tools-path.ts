import type { Context } from "@deepseek-ai/cordis";
import { runtimeIdParam } from "./runtime-tools-common.js";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode } from "dsh-env-core";
import { presentRuntimeCall } from "./present.js";
import { OUT, asJson, coreOf, runtimeOf, renderJson } from "./helpers.js";

export function runtimePathTools(ctx: Context): ToolDefinition[] {
  return [
    defineTool({
      name: "runtime_path_config",
      description:
        "Inspect or change the manual PATH probe selection: which environment scopes to scan " +
        "(process, user, sys) plus directories the user picked by hand.",
      parameters: {
        action: {
          type: "string",
          description: "show (default), or a write through sources, roots, addRoot, removeRoot.",
        },
        sources: {
          type: "array",
          items: { type: "string" },
          description: "Scopes to scan, in order: process, user, sys.",
        },
        roots: {
          type: "array",
          items: { type: "string" },
          description: "Replace the manual directory list with these paths.",
        },
        addRoot: { type: "string", description: "Add one existing directory to the manual list." },
        removeRoot: { type: "string", description: "Remove one directory from the manual list." },
        verify: {
          type: "boolean",
          description: "Run each binary to read its version during probes. Defaults to true.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const write =
          args.action === "set" ||
          args.action === "addRoot" ||
          args.action === "removeRoot" ||
          args.sources !== undefined ||
          args.roots !== undefined ||
          args.addRoot !== undefined ||
          args.removeRoot !== undefined ||
          args.verify !== undefined;
        const settings = write
          ? await runtime.setPathSettings({
              sources: args.sources,
              roots: args.roots,
              verify: args.verify,
              addRoot: args.addRoot,
              removeRoot: args.removeRoot,
            })
          : await runtime.pathSettings();
        return asJson({ settings });
      },
    }),

    defineTool({
      name: "runtime_path_probe",
      description:
        "Probe PATH segments of the selected scopes and manual directories without writing " +
        "anything: report runtime hits with per-directory versions, shadowed copies, missing " +
        "directories and multi-version conflicts.",
      parameters: {
        sources: {
          type: "array",
          items: { type: "string" },
          description: "Scopes to read: process, user, sys. Defaults to the saved selection.",
        },
        roots: {
          type: "array",
          items: { type: "string" },
          description: "Probe these directories instead of the saved manual list.",
        },
        runtimeIds: {
          type: "array",
          items: { type: "string" },
          description: "Only look for these runtimes; defaults to every configured family.",
        },
        verify: {
          type: "boolean",
          description: "Run each binary to read its version; defaults to the saved setting.",
        },
        scope: {
          type: "string",
          description: "Scope whose ledger marks plugin-owned segments, defaults to user.",
        },
        timeoutMs: {
          type: "integer",
          description: "Per-binary probe timeout in milliseconds.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const settings = await runtime.pathSettings();
        const probe = await runtime.pathProbe({
          sources: args.sources,
          roots: args.roots,
          runtimeIds: args.runtimeIds,
          verify: args.verify,
          scope: args.scope,
          timeoutMs: args.timeoutMs,
        });
        return asJson({ settings, ...probe });
      },
    }),

    defineTool({
      name: "runtime_scan",
      description:
        "Recognise every version of one runtime across the install root, manual directories and " +
        "PATH; mark the PATH winner and compare the folder version with the reported version.",
      parameters: {
        runtimeId: runtimeIdParam,
        verify: {
          type: "boolean",
          description: "Execute each version to confirm the reported version.",
        },
        sources: {
          type: "array",
          items: { type: "string" },
          description: "PATH scopes to include: process, user, sys.",
        },
        includePath: {
          type: "boolean",
          description: "Include PATH hits; defaults to true.",
        },
        scope: {
          type: "string",
          description: "Scope whose ledger marks the active row, defaults to user.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson(
          await runtime.scanVersions(args.runtimeId, {
            verify: args.verify,
            sources: args.sources,
            includePath: args.includePath,
            scope: args.scope,
          }),
        );
      },
    }),

    defineTool({
      name: "runtime_use_path",
      presentCall: (args) => presentRuntimeCall("runtime_use_path", args),
      description:
        "Make a directory that PATH or a manual probe found the active version: prepend it to " +
        "PATH, write the home variable, read back the result and roll back on mismatch. " +
        "Use dryRun=true to preview the plan without touching PATH.",
      parameters: {
        runtimeId: runtimeIdParam,
        dir: {
          type: "string",
          description: "Directory holding the executable, for example .../v24.11.0 or .../jdk/bin.",
          required: true,
        },
        scope: {
          type: "string",
          description: "Scope to change: project, session, profile, dshGlobal, user or sys.",
          required: true,
        },
        home: {
          type: "string",
          description: "Home variable value; defaults to the parent of a bin directory.",
        },
        force: {
          type: "boolean",
          description: "Switch even when the runtime is pinned to another version.",
        },
        verify: {
          type: "boolean",
          description: "Run the binary after switching; defaults to true.",
        },
        dryRun: {
          type: "boolean",
          description:
            "Preview the PATH/home change as a plan without writing it. Defaults to false; " +
            "apply the returned planId with env_apply to switch for real.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        return asJson(
          await runtimeOf(ctx).usePath(args.runtimeId, args.dir, args.scope, {
            home: args.home,
            force: args.force === true,
            verify: args.verify,
            dryRun: args.dryRun === true,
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
      name: "runtime_lockfile",
      presentCall: (args) => presentRuntimeCall("runtime_lockfile", args),
      description:
        "Export, verify or apply a portable dsh-env.runtime.lock.json with exact versions, " +
        "source ids and archive checksums. Export and verify are read-only by default; apply " +
        "only installs/switches the versions named in the file and never edits the lock.",
      parameters: {
        action: {
          type: "string",
          description: "export, verify or apply.",
          required: true,
        },
        cwd: {
          type: "string",
          description: "Project directory; defaults to the current directory.",
        },
        file: {
          type: "string",
          description: "Lock path, relative to cwd. Defaults to dsh-env.runtime.lock.json in cwd.",
        },
        runtimes: {
          type: "array",
          items: { type: "string" },
          description: "Runtime ids to export; defaults to the selected runtime families.",
        },
        scope: {
          type: "string",
          description:
            "Scope whose current versions are exported or applied: project (default), session, profile, dshGlobal or user.",
        },
        write: {
          type: "boolean",
          description: "Action=export: write the lock file. Defaults to false (preview only).",
        },
        apply: {
          type: "boolean",
          description: "Action=apply: perform installs/switches. Defaults to false (preview only).",
        },
        force: {
          type: "boolean",
          description: "Action=apply: override a conflicting per-runtime runtime_lock.",
        },
        strict: {
          type: "boolean",
          description: "Action=apply: refuse any row without a matching local checksum.",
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
        const action = args.action?.trim().toLowerCase();
        if (action === "export") {
          return asJson(
            await runtime.exportRuntimeLock({
              cwd,
              ...(args.file ? { file: args.file } : {}),
              ...(args.runtimes ? { runtimes: args.runtimes } : {}),
              scope,
              write: args.write === true,
            }),
          );
        }
        if (action === "verify") {
          return asJson(
            await runtime.verifyRuntimeLock({
              cwd,
              ...(args.file ? { file: args.file } : {}),
              scope,
            }),
          );
        }
        if (action === "apply") {
          return asJson(
            await runtime.applyRuntimeLock({
              cwd,
              ...(args.file ? { file: args.file } : {}),
              scope,
              apply: args.apply === true,
              force: args.force === true,
              strict: args.strict === true,
            }),
          );
        }
        throw new EnvError(ErrorCode.valueInvalid, `unknown lockfile action: ${args.action}`);
      },
    }),

    defineTool({
      name: "runtime_job",
      description:
        "Inspect, cancel or retry background runtime jobs: list, get, cancel or retry. Install jobs report " +
        "a live progress line and keep the terminal result; retry replays a failed or interrupted install.",
      parameters: {
        action: { type: "string", description: "list, get, cancel or retry.", required: true },
        jobId: { type: "string", description: "Job id returned by runtime_install." },
        reason: { type: "string", description: "Cancellation reason." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        if (args.action === "list") {
          return asJson({
            jobs: runtime.jobList(),
            warning:
              typeof runtime.persistenceWarning === "function"
                ? runtime.persistenceWarning()
                : undefined,
          });
        }
        if (!args.jobId) throw new EnvError(ErrorCode.valueInvalid, "jobId is required");
        if (args.action === "cancel") {
          const cancelled = runtime.jobCancel(args.jobId, args.reason);
          return asJson({ jobId: args.jobId, cancelled, job: runtime.jobGet(args.jobId) ?? null });
        }
        if (args.action === "retry") {
          const jobId = runtime.jobRetry(args.jobId);
          return asJson({ jobId, job: runtime.jobGet(jobId) ?? null });
        }
        if (args.action === "get") {
          return asJson({ job: runtime.jobGet(args.jobId) ?? null });
        }
        throw new EnvError(ErrorCode.valueInvalid, `unknown job action: ${args.action}`);
      },
    }),
  ];
}
