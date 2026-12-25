import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INDEX_MANIFEST_SCHEMA,
  INDEX_MANIFEST_VERSION,
  indexManifestMessage,
  type IndexManifestFields,
} from "../src/index.js";

export const temporary: string[] = [];
export const servers: Server[] = [];

export async function cleanupSignatureResources(): Promise<void> {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.close(() => done());
        }),
    ),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
}

export async function serve(
  handler: (
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}/file`;
}

export async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "dsh-env-signature-"));
  temporary.push(path);
  return path;
}

export async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export function keyPair(): {
  privateKey: KeyObject;
  pem: string;
  raw: string;
} {
  const pair = generateKeyPairSync("ed25519");
  const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const jwk = pair.publicKey.export({ format: "jwk" });
  if (!jwk.x) throw new Error("missing JWK x");
  return {
    privateKey: pair.privateKey,
    pem,
    raw: Buffer.from(jwk.x, "base64url").toString("base64"),
  };
}

export function digestOf(body: string): Buffer {
  return createHash("sha256").update(body).digest();
}

export function manifestPayload(
  pair: ReturnType<typeof keyPair>,
  targetUrl: string,
  body: Buffer,
  overrides: Partial<IndexManifestFields> = {},
): Buffer {
  const now = Date.now();
  const fields: IndexManifestFields = {
    sha256: createHash("sha256").update(body).digest("hex"),
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 3_600_000).toISOString(),
    sequence: 7,
    url: targetUrl,
    ...overrides,
  };
  const signature = sign(null, indexManifestMessage(fields), pair.privateKey).toString("base64");
  return Buffer.from(
    JSON.stringify({
      schema: INDEX_MANIFEST_SCHEMA,
      version: INDEX_MANIFEST_VERSION,
      algorithm: "ed25519-sha256",
      sha256: fields.sha256,
      issuedAt: fields.issuedAt,
      expiresAt: fields.expiresAt,
      sequence: fields.sequence,
      signature,
    }),
  );
}
