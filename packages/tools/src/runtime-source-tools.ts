// R43: runtime source management and testing tool definitions.
import type { Context } from "@deepseek-ai/cordis";
import { runtimeIdParam } from "./runtime-tools-common.js";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type {
  SourceChecksumPolicy,
  SourceFormat,
  SourceKind,
  SourceSignatureAlgorithm,
  SourceSignatureFormat,
  SourceSignatureKey,
} from "dsh-env-runtime";
import { OUT, asJson, runtimeOf, renderJson } from "./helpers.js";

export function sourceListTool(ctx: Context): ToolDefinition {
  return defineTool({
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
  });
}

export function sourceAddTool(ctx: Context): ToolDefinition {
  return defineTool({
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
        description: "GPG only: optional GNUPGHOME directory; a temporary home is used otherwise.",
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
              algorithm: (args.signatureAlgorithm ?? "ed25519-sha256") as SourceSignatureAlgorithm,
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
              ...(args.indexSignaturePublicKey ? { publicKey: args.indexSignaturePublicKey } : {}),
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
  });
}

export function sourceRemoveTool(ctx: Context): ToolDefinition {
  return defineTool({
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
  });
}

export function sourceTestTool(ctx: Context): ToolDefinition {
  return defineTool({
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
  });
}
