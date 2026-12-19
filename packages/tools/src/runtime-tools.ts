import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode } from "dsh-env-core";
import type {
  AdapterKind,
  RuntimeConfigurePatch,
  RuntimeSpec,
  SourceChecksumPolicy,
  SourceFormat,
  SourceKind,
  SourceSignatureAlgorithm,
  SourceSignatureFormat,
  SourceSignatureKey,
} from "dsh-env-runtime";
import { presentRuntimeCall } from "./present.js";
import { OUT, asJson, coreOf, runtimeOf, renderJson } from "./helpers.js";

const runtimeIdParam = {
  type: "string" as const,
  description: "Runtime id, for example node, python, go or rust.",
  required: true as const,
};

/** Build the runtime_* and source_* tools. */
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
          description: "Primary directory holding <version> folders.",
          required: true,
        },
        installRoots: {
          type: "array",
          items: { type: "string" },
          description:
            "Additional read-only directories that already hold <version> folders; versions there " +
            "stay visible and can be activated but are not deleted by runtime_remove.",
        },
        env: {
          type: "array",
          description:
            "Auxiliary variables written on activation: [{key,value}]. Values support {home} and " +
            "{version}; adapter-owned keys win on conflict.",
          items: { type: "object", additionalProperties: true },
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
        adapter: {
          type: "string",
          description: "native, auto, nvm, fnm, volta, sdkman, pyenv, pyenv-win, gvm or rustup.",
        },
        pathTemplate: {
          type: "string",
          description:
            "PATH segment template; tokens {env}/{home} expand to the variable reference and " +
            "{bin} to the executable subdirectory. Defaults to the variable reference.",
        },
        pathSegments: {
          type: "array",
          items: { type: "string" },
          description:
            "Multiple PATH segments (first is primary); {env:NAME} references another variable, " +
            "e.g. {env}/{bin} plus {env:CARGO_HOME}/{bin} for Rust.",
        },
        pathPriority: {
          type: "number",
          description:
            "Managed PATH ordering weight; higher stays ahead. Package managers use 100 so their " +
            "shims survive a later Node switch.",
        },
        launchers: {
          type: "array",
          description:
            "Command shims for package-manager archives: [{name,script}], script relative to the " +
            "version root. npm/pnpm tarballs need these because they carry JS entry points.",
          items: { type: "object", additionalProperties: true },
        },
        probeHidden: {
          type: "boolean",
          description: "Hide the console window while running the version command; default true.",
        },
        probeUnknown: {
          type: "boolean",
          description:
            "Probe the executable for an exact version when a version directory has no full " +
            "semver name; default false.",
        },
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
          installRoots: (args.installRoots ?? []).map((item) => item.trim()).filter(Boolean),
          binSubdir: args.binSubdir ?? "",
          exe: args.exe,
          versionArgs: args.versionArgs?.length ? args.versionArgs : ["--version"],
          env: (args.env ?? [])
            .map((item) => ({
              key: String((item as Record<string, unknown>).key ?? "").trim(),
              value: String((item as Record<string, unknown>).value ?? "").trim(),
            }))
            .filter((item) => item.key),
          pathTemplate: args.pathTemplate?.trim() || undefined,
          pathSegments: (args.pathSegments ?? []).map((item) => item.trim()).filter(Boolean),
          pathPriority: args.pathPriority ?? 0,
          launchers: (args.launchers ?? [])
            .map((item) => ({
              name: String((item as Record<string, unknown>).name ?? "").trim(),
              script: String((item as Record<string, unknown>).script ?? "").trim(),
            }))
            .filter((item) => item.name && item.script),
          probeHidden: args.probeHidden ?? true,
          probeUnknown: args.probeUnknown === true,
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
      name: "runtime_unregister",
      description:
        "Forget one user-added runtime family. Built-in families stay in Config; a family " +
        "with installed versions requires force.",
      parameters: {
        runtimeId: runtimeIdParam,
        force: {
          type: "boolean",
          description: "Forget the family even when installed versions remain on disk.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson(await runtime.removeRuntime(args.runtimeId, { force: args.force }));
      },
    }),

    defineTool({
      name: "runtime_set_root",
      description:
        "Configure a built-in runtime family: set the primary install root (native adapter), add or " +
        "remove an additional read-only scan root (any adapter), change the home environment " +
        "variable (for example NODE_HOME to NODEJS_HOME), or switch the adapter mode (auto / " +
        "native / a manager). Existing versions are not moved and changing the home variable does " +
        "not rewrite previously activated variables until the next runtime_use.",
      parameters: {
        runtimeId: runtimeIdParam,
        action: {
          type: "string",
          description:
            "set (default) configures the family, add adds a read-only scan root, remove deletes a " +
            "user-added scan root.",
        },
        root: {
          type: "string",
          description:
            "Directory for set/add/remove; empty set restores the default root. Additional roots " +
            "are scanned but never receive installs or deletion.",
        },
        envKey: {
          type: "string",
          description:
            "Home environment variable name for action=set; empty restores the built-in name. " +
            "Must be a valid variable name and must not collide with another runtime.",
        },
        adapter: {
          type: "string",
          description:
            "Adapter setting for action=set: auto, native, nvm, fnm, volta, sdkman, pyenv, " +
            "pyenv-win, gvm or rustup; empty restores the built-in setting.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const root = args.root?.trim() || "";
        const action = args.action === "add" || args.action === "remove" ? args.action : "set";
        if (action === "add") {
          if (!root) throw new EnvError(ErrorCode.valueInvalid, "root is required for action=add");
          return asJson({ runtime: await runtime.addInstallRoot(args.runtimeId, root) });
        }
        if (action === "remove") {
          if (!root)
            throw new EnvError(ErrorCode.valueInvalid, "root is required for action=remove");
          return asJson({ runtime: await runtime.removeInstallRoot(args.runtimeId, root) });
        }
        const hasEnvKey = args.envKey !== undefined;
        const hasAdapter = args.adapter !== undefined;
        if (hasEnvKey || hasAdapter) {
          const patch: RuntimeConfigurePatch = {};
          if (args.root !== undefined) patch.root = root || null;
          if (hasEnvKey) patch.envKey = args.envKey?.trim() || null;
          if (hasAdapter) {
            const adapter = args.adapter?.trim() || "";
            patch.adapter = adapter ? (adapter as AdapterKind) : null;
          }
          return asJson({ runtime: await runtime.configureRuntime(args.runtimeId, patch) });
        }
        return asJson({ runtime: await runtime.setInstallRoot(args.runtimeId, root || null) });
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
      description: "Add or update a custom version index to one runtime.",
      parameters: {
        runtimeId: runtimeIdParam,
        id: {
          type: "string",
          description: "Source id; re-adding the same id updates it.",
          required: true,
        },
        url: { type: "string", description: "HTTP(S) URL of the index.", required: true },
        format: {
          type: "string",
          description:
            "Index format: node, go, maven, gradle, npm, adoptium, python, github, html, json or text.",
          required: true,
        },
        kind: { type: "string", description: "official, custom or mirror. Defaults to custom." },
        priority: {
          type: "number",
          description: "Higher values are tried first when installing. Defaults to 0.",
        },
        checksumPolicy: {
          type: "string",
          description:
            "inherit (default), off, warn or require. require refuses artifacts without SHA-256/SHA-512.",
        },
        signatureAlgorithm: {
          type: "string",
          description:
            "Optional detached signature algorithm: ed25519-sha256 (default) or gpg. " +
            "ed25519-sha256 requires signaturePublicKey/signaturePublicKeys and signatureUrl; " +
            "gpg requires signatureGpgKeyring and signatureUrl and verifies the archive file with the system gpg.",
        },
        signaturePublicKey: {
          type: "string",
          description:
            "Ed25519 public key: PEM SPKI or base64 raw 32-byte key. Required with signatureAlgorithm unless signaturePublicKeys supplies keys.",
        },
        signaturePublicKeys: {
          type: "array",
          description:
            "Additional trusted Ed25519 keys for overlap rotation: [{id?,publicKey,notAfter?,revoked?}]. Any one active key " +
            "may verify; at most 8 keys total including signaturePublicKey. ids are unique labels. " +
            "notAfter is a canonical UTC ISO expiry; revoked:true keeps the key for audit but never verifies.",
          items: { type: "object", additionalProperties: true },
        },
        signatureUrl: {
          type: "string",
          description:
            "Signature URL template; {url} is replaced with the archive's full URL. Use {url}.sig for a sibling signature. Required with signatureAlgorithm.",
        },
        indexSignatureAlgorithm: {
          type: "string",
          description:
            "Optional detached signature over the index body: ed25519-sha256. Requires indexSignaturePublicKey and indexSignatureUrl.",
        },
        indexSignaturePublicKey: {
          type: "string",
          description:
            "Ed25519 public key for the index signature: PEM SPKI or base64 raw 32-byte key.",
        },
        indexSignaturePublicKeys: {
          type: "array",
          description:
            "Additional trusted Ed25519 keys for index-signature overlap rotation: [{id?,publicKey,notAfter?,revoked?}]. " +
            "Any one active key may verify; at most 8 keys total including indexSignaturePublicKey. " +
            "notAfter is a canonical UTC ISO expiry; revoked:true never verifies.",
          items: { type: "object", additionalProperties: true },
        },
        indexSignatureUrl: {
          type: "string",
          description:
            "Index signature URL template; {url} is replaced with the index URL. Use {url}.sig for a sibling signature.",
        },
        indexSignatureFormat: {
          type: "string",
          description:
            "Index signature format: raw (default) or manifest. manifest verifies a JSON envelope with issuedAt, expiresAt and a monotonic sequence to reject stale replays.",
        },
        indexSignatureMaxValidityMs: {
          type: "number",
          description:
            "Manifest only: maximum accepted expiresAt-issuedAt window in milliseconds. " +
            "Defaults to 30 days; 0 disables the cap explicitly.",
        },
        signatureRevokedKeyIds: {
          type: "array",
          description:
            "Offline revocation list for the archive signature: key ids revoked source-wide. " +
            "A key whose id appears here never verifies, even without a per-key revoked flag.",
          items: { type: "string" },
        },
        signatureThreshold: {
          type: "number",
          description:
            "Raw Ed25519 only: require at least this many distinct active keys (M-of-N), 1-8, default 1. " +
            "Above 1 the signature payload is a JSON {signatures:[{keyId?,signature}]} bundle.",
        },
        signatureGpgKeyring: {
          type: "string",
          description:
            "GPG only (signatureAlgorithm=gpg): path to a trusted keyring file used as the trust root. " +
            "Verification fails closed when gpg or the keyring is unavailable.",
        },
        signatureGpgHome: {
          type: "string",
          description:
            "GPG only: optional GNUPGHOME directory; a temporary home is used otherwise.",
        },
        indexSignatureRevokedKeyIds: {
          type: "array",
          description:
            "Offline revocation list for the index signature: key ids revoked source-wide.",
          items: { type: "string" },
        },
        indexSignatureThreshold: {
          type: "number",
          description:
            "Raw Ed25519 index signature only: require at least this many distinct active keys (M-of-N), 1-8, default 1.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        const keyList = (value: unknown): SourceSignatureKey[] | undefined => {
          if (!Array.isArray(value) || value.length === 0) return undefined;
          return value.map((item) => {
            const record = item as Record<string, unknown>;
            const id = String(record.id ?? "").trim();
            const notAfter = String(record.notAfter ?? "").trim();
            return {
              ...(id ? { id } : {}),
              publicKey: String(record.publicKey ?? "").trim(),
              ...(notAfter ? { notAfter } : {}),
              ...(record.revoked === true ? { revoked: true } : {}),
            };
          });
        };
        const stringList = (value: unknown): string[] | undefined => {
          if (!Array.isArray(value) || value.length === 0) return undefined;
          const rows = value.map((item) => String(item).trim()).filter(Boolean);
          return rows.length ? rows : undefined;
        };
        const signatureKeys = keyList(args.signaturePublicKeys);
        const signatureRevoked = stringList(args.signatureRevokedKeyIds);
        const signature =
          args.signatureAlgorithm ||
          args.signaturePublicKey ||
          args.signatureUrl ||
          signatureKeys ||
          signatureRevoked ||
          args.signatureGpgKeyring ||
          args.signatureThreshold !== undefined
            ? {
                algorithm: (args.signatureAlgorithm ??
                  "ed25519-sha256") as SourceSignatureAlgorithm,
                ...(args.signaturePublicKey ? { publicKey: args.signaturePublicKey } : {}),
                ...(signatureKeys ? { publicKeys: signatureKeys } : {}),
                url: args.signatureUrl ?? "",
                ...(signatureRevoked ? { revokedKeyIds: signatureRevoked } : {}),
                ...(args.signatureThreshold !== undefined
                  ? { threshold: args.signatureThreshold }
                  : {}),
                ...(args.signatureGpgKeyring ? { gpgKeyring: args.signatureGpgKeyring } : {}),
                ...(args.signatureGpgHome ? { gpgHome: args.signatureGpgHome } : {}),
              }
            : undefined;
        const indexKeys = keyList(args.indexSignaturePublicKeys);
        const indexRevoked = stringList(args.indexSignatureRevokedKeyIds);
        const indexSignature =
          args.indexSignatureAlgorithm ||
          args.indexSignaturePublicKey ||
          args.indexSignatureUrl ||
          args.indexSignatureFormat ||
          indexKeys ||
          indexRevoked ||
          args.indexSignatureThreshold !== undefined ||
          args.indexSignatureMaxValidityMs !== undefined
            ? {
                algorithm: (args.indexSignatureAlgorithm ??
                  "ed25519-sha256") as SourceSignatureAlgorithm,
                ...(args.indexSignaturePublicKey
                  ? { publicKey: args.indexSignaturePublicKey }
                  : {}),
                ...(indexKeys ? { publicKeys: indexKeys } : {}),
                url: args.indexSignatureUrl ?? "",
                format: (args.indexSignatureFormat ?? "raw") as SourceSignatureFormat,
                ...(args.indexSignatureMaxValidityMs !== undefined
                  ? { maxValidityMs: args.indexSignatureMaxValidityMs }
                  : {}),
                ...(indexRevoked ? { revokedKeyIds: indexRevoked } : {}),
                ...(args.indexSignatureThreshold !== undefined
                  ? { threshold: args.indexSignatureThreshold }
                  : {}),
              }
            : undefined;
        const source = await runtime.addSource(args.runtimeId, {
          id: args.id,
          url: args.url,
          format: args.format as SourceFormat,
          kind: (args.kind ?? "custom") as SourceKind,
          priority: args.priority,
          checksumPolicy: (args.checksumPolicy ?? "inherit") as SourceChecksumPolicy,
          ...(signature ? { signature } : {}),
          ...(indexSignature ? { indexSignature } : {}),
        });
        return asJson({ added: source });
      },
    }),

    defineTool({
      name: "source_remove",
      description: "Remove one user-added version index; built-in sources stay in Config.",
      parameters: {
        runtimeId: runtimeIdParam,
        sourceId: { type: "string", description: "Source id to remove.", required: true },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson(await runtime.removeSource(args.runtimeId, args.sourceId));
      },
    }),

    defineTool({
      name: "source_test",
      description:
        "Probe one or every source of a runtime, reporting entry counts and the measured " +
        "index round-trip latency in milliseconds; successful probes feed the latency-aware source score.",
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

    defineTool({
      name: "runtime_metrics",
      description:
        "Read aggregate trust/index observability counters (signature attempts/accepted/rejected, " +
        "revoked/expired keys, threshold failures, GPG attempts, cache hits/misses, replay rejections). " +
        "Counters carry no URLs, key material or payloads. Set export=true for the canonical audit rows.",
      parameters: {
        export: {
          type: "boolean",
          description: "Return the canonical audit export rows with a generation timestamp.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const runtime = runtimeOf(ctx);
        return asJson(
          args.export === true ? { audit: runtime.metricsAudit() } : { metrics: runtime.metrics() },
        );
      },
    }),
  ];
}
