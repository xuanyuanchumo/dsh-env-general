// R43: runtime administration, detection and metrics tool definitions.
import type { Context } from "@deepseek-ai/cordis";
import { runtimeIdParam } from "./runtime-tools-common.js";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode } from "dsh-env-core";
import type {
  AdapterKind,
  RuntimeConfigurePatch,
  RuntimeSpec,
  SourceFormat,
  SourceKind,
} from "dsh-env-runtime";
import { OUT, asJson, runtimeOf, renderJson } from "./helpers.js";

export function runtimeAddTool(ctx: Context): ToolDefinition {
  return defineTool({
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
  });
}

export function runtimeUnregisterTool(ctx: Context): ToolDefinition {
  return defineTool({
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
  });
}

export function runtimeSetRootTool(ctx: Context): ToolDefinition {
  return defineTool({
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
        if (!root) throw new EnvError(ErrorCode.valueInvalid, "root is required for action=remove");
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
  });
}

export function runtimeDetectTool(ctx: Context): ToolDefinition {
  return defineTool({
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
  });
}

export function runtimeMetricsTool(ctx: Context): ToolDefinition {
  return defineTool({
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
  });
}
