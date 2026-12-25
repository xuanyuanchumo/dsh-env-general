import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { vi } from "vitest";

const execFileAsync = promisify(execFile);
export const temporary: string[] = [];
export const servers: Server[] = [];

export async function cleanupFlows(): Promise<void> {
  vi.restoreAllMocks();
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
  delete process.env.DSH_DEMO_HOME;
}

export async function serve(
  payload: string | (() => string),
  archive?: string,
  signature?: Buffer,
  indexSignature?: (body: string) => Buffer,
) {
  const text = () => (typeof payload === "function" ? payload() : payload);
  const server = createServer(async (request, response) => {
    if (request.url === "/index.json.sig" && indexSignature) {
      response.end(indexSignature(text()));
      return;
    }
    if (request.url === "/index.json") {
      const etag = `"${createHash("sha1").update(text()).digest("hex").slice(0, 12)}"`;
      response.setHeader("content-type", "application/json");
      response.setHeader("etag", etag);
      if (request.headers["if-none-match"] === etag) {
        response.statusCode = 304;
        response.end();
        return;
      }
      response.end(text());
      return;
    }
    if (request.url === "/demo.tgz.sig" && signature) {
      response.end(signature);
      return;
    }
    if (request.url === "/demo.tgz" && archive) {
      const bytes = await readFile(archive);
      const range = request.headers.range;
      const match = /^bytes=(\d+)-$/u.exec(range ?? "");
      const start = match ? Number(match[1]) : 0;
      response.setHeader("content-type", "application/gzip");
      if (start > 0 && start < bytes.length) {
        response.statusCode = 206;
        response.setHeader("content-range", `bytes ${start}-${bytes.length - 1}/${bytes.length}`);
        response.setHeader("content-length", String(bytes.length - start));
        response.end(bytes.subarray(start));
        return;
      }
      response.end(bytes);
      return;
    }
    response.statusCode = 404;
    response.end("missing");
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}`;
}

export async function buildArchive(dir: string): Promise<{ file: string; sha256: string }> {
  const stage = join(dir, "stage");
  await mkdir(join(stage, "demo", "bin"), { recursive: true });
  await writeFile(join(stage, "demo", "bin", "demo"), "#!/bin/sh\necho demo 1.2.3\n");
  const file = join(dir, "demo.tgz");
  await execFileAsync("tar", ["-czf", file, "-C", stage, "demo"]);
  const sha256 = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
  return { file, sha256 };
}
