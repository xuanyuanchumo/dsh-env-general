import { EnvError, ErrorCode } from "dsh-env-core";
import { MAX_SIGNATURE_KEYS, signatureKeyList, signatureUrlFor } from "./signature.js";
import { isSourceFormat } from "./sources.js";
import {
  SOURCE_FORMATS,
  SOURCE_SIGNATURE_ALGORITHMS,
  SOURCE_SIGNATURE_FORMATS,
  type SourceSpec,
} from "./types.js";

/**
 * Validate and normalize one user-supplied custom source before it is persisted.
 * Built-in source ids are rejected because those must be overridden in Config.
 * Signature key material and keyring structure keep the established
 * `E_SIGNATURE_INVALID` contract: a bad trust root is a configuration error,
 * not a generic value error.
 */
export function normalizeSourceInput(
  runtimeId: string,
  source: SourceSpec,
  builtinSources: readonly SourceSpec[],
): SourceSpec {
  let parsedUrl: URL | undefined;
  try {
    parsedUrl = new URL(source.url);
  } catch {
    parsedUrl = undefined;
  }
  if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
    throw new EnvError(ErrorCode.valueInvalid, "source URL must use http or https");
  }
  if (!isSourceFormat(source.format)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `unsupported source format: ${String(source.format)}; expected ${SOURCE_FORMATS.join(", ")}`,
    );
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(source.id)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      "source id must be 1-64 letters, digits, dots, underscores or dashes",
    );
  }
  const priority = source.priority ?? 0;
  if (!Number.isFinite(priority)) {
    throw new EnvError(ErrorCode.valueInvalid, "source priority must be a finite number");
  }
  const checksumPolicy = source.checksumPolicy ?? "inherit";
  if (!["inherit", "off", "warn", "require"].includes(checksumPolicy)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `unsupported checksum policy: ${String(checksumPolicy)}; expected inherit, off, warn or require`,
    );
  }
  if (builtinSources.some((item) => item.id === source.id)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `source ${source.id} is built into ${runtimeId}; override it in Config`,
    );
  }
  if (source.signature || source.indexSignature) {
    if ((source.signature?.format ?? "raw") === "manifest") {
      throw new EnvError(
        ErrorCode.valueInvalid,
        "manifest signature format is only supported for indexSignature",
      );
    }
    for (const signature of [source.signature, source.indexSignature]) {
      if (!signature) continue;
      if (!SOURCE_SIGNATURE_ALGORITHMS.includes(signature.algorithm)) {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `unsupported signature algorithm: ${String(signature.algorithm)}`,
        );
      }
      const format = signature.format ?? "raw";
      if (!(SOURCE_SIGNATURE_FORMATS as readonly string[]).includes(format)) {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `unsupported signature format: ${String(format)}`,
        );
      }
      if (signature.algorithm === "gpg") {
        if (signature !== source.signature) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            "gpg signatures are only supported for archive signatures, not indexSignature",
          );
        }
        if (format !== "raw") {
          throw new EnvError(ErrorCode.valueInvalid, "gpg signatures must use the raw format");
        }
        if (signature.threshold !== undefined && signature.threshold > 1) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            "gpg signatures do not support a threshold above 1",
          );
        }
        if (!signature.gpgKeyring?.trim()) {
          throw new EnvError(ErrorCode.signatureInvalid, "gpg signature requires a gpgKeyring");
        }
        signatureUrlFor(signature, "https://example.test/archive");
        continue;
      }
      if (signature.maxValidityMs !== undefined) {
        if (signature !== source.indexSignature || format !== "manifest") {
          throw new EnvError(
            ErrorCode.valueInvalid,
            "maxValidityMs is only valid for a manifest index signature",
          );
        }
        if (!Number.isSafeInteger(signature.maxValidityMs) || signature.maxValidityMs < 0) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            "maxValidityMs must be a non-negative safe integer",
          );
        }
      }
      const threshold = signature.threshold ?? 1;
      if (!Number.isInteger(threshold) || threshold < 1 || threshold > MAX_SIGNATURE_KEYS) {
        throw new EnvError(
          ErrorCode.signatureInvalid,
          `threshold must be an integer between 1 and ${MAX_SIGNATURE_KEYS}`,
        );
      }
      if (threshold > 1 && format !== "raw") {
        throw new EnvError(
          ErrorCode.signatureInvalid,
          "threshold above 1 is only valid for raw Ed25519 signatures",
        );
      }
      const parsedKeys = signatureKeyList(signature);
      if (parsedKeys.every((key) => key.revoked)) {
        throw new EnvError(ErrorCode.signatureInvalid, "all signature keys are revoked");
      }
      if (threshold > parsedKeys.length) {
        throw new EnvError(
          ErrorCode.signatureInvalid,
          `threshold ${threshold} exceeds the ${parsedKeys.length} configured keys`,
        );
      }
      signatureUrlFor(signature, "https://example.test/archive");
    }
  }
  return {
    ...source,
    priority,
    checksumPolicy,
    ...(source.signature
      ? { signature: { ...source.signature, format: source.signature.format ?? "raw" } }
      : {}),
    ...(source.indexSignature
      ? {
          indexSignature: {
            ...source.indexSignature,
            format: source.indexSignature.format ?? "raw",
          },
        }
      : {}),
  };
}
