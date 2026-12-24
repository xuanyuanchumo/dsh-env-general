import type { Context } from "@deepseek-ai/cordis";
import { runtimeIdParam } from "./runtime-tools-common.js";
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
import { OUT, asJson, runtimeOf, renderJson } from "./helpers.js";

export function runtimeRegistryTools(ctx: Context): ToolDefinition[] {
  return [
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
