import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { RuntimeSpec } from "../src/index.js";

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
const servers: Server[] = [];
const WINDOWS = process.platform === "win32";

afterEach(async () => {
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
});

async function archiveReporting(dir: string, version: string, exe: string): Promise<string> {
  const stage = join(dir, "stage");
  await mkdir(join(stage, "demo", "bin"), { recursive: true });
  const script = WINDOWS
    ? `@echo off\r\necho demo ${version}\r\n`
    : `#!/bin/sh\necho demo ${version}\n`;
  await writeFile(join(stage, "demo", "bin", exe), script, { mode: 0o755 });
  const file = join(dir, "demo.tgz");
  await execFileAsync("tar", ["-czf", file, "-C", stage, "demo"]);
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function serve(
  archive: string,
): Promise<{ base: string; setVersion: (version: string, sha256: string) => void }> {
  let version = "1.2.3";
  let sha256 = "";
  const server = createServer(async (request, response) => {
    if (request.url === "/index.json") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify([{ version, url: `http://127.0.0.1:${port}/demo.tgz`, sha256 }]));
      return;
    }
    if (request.url === "/demo.tgz") {
      response.end(await readFile(archive));
      return;
    }
    response.statusCode = 404;
    response.end("missing");
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  const port = address.port;
  return {
    base: `http://127.0.0.1:${port}`,
    setVersion(next, digest) {
      version = next;
      sha256 = digest;
    },
  };
}

describe("package manager install", () => {
  it("extracts an npm tarball and writes runnable shims", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-npm-"));
    temporary.push(dataDir);
    const stage = join(dataDir, "stage");
    await mkdir(join(stage, "package", "bin"), { recursive: true });
    await writeFile(
      join(stage, "package", "bin", "npm-cli.js"),
      'if (process.argv.includes("--version")) console.log("1.2.3");\n',
    );
    const archive = join(dataDir, "npm.tgz");
    await execFileAsync("tar", ["-czf", archive, "-C", stage, "package"]);
    const digest = createHash("sha512")
      .update(await readFile(archive))
      .digest();
    const server = createServer(async (request, response) => {
      if (request.url === "/npm") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            name: "npm",
            versions: {
              "1.2.3": {
                bin: { npm: "bin/npm-cli.js" },
                dist: {
                  tarball: `http://127.0.0.1:${port}/npm-1.2.3.tgz`,
                  integrity: `sha512-${digest.toString("base64")}`,
                  unpackedSize: 10,
                },
              },
            },
          }),
        );
        return;
      }
      if (request.url === "/npm-1.2.3.tgz") {
        response.end(await readFile(archive));
        return;
      }
      response.statusCode = 404;
      response.end("missing");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind");
    const port = address.port;
    const root = join(dataDir, "runtimes", "npm");
    const spec: RuntimeSpec = {
      id: "npm",
      displayName: "npm",
      adapter: "native",
      envKey: "DSH_NPM_HOME",
      root,
      binSubdir: "",
      exe: WINDOWS ? "npm.cmd" : "npm",
      versionArgs: ["--version"],
      launchers: [{ name: "npm", script: "bin/fallback.js" }],
      sources: [
        { id: "local-npm", kind: "custom", url: `http://127.0.0.1:${port}/npm`, format: "npm" },
      ],
    };
    const service = new EnvRuntimeService(new Context(), Config({ dataDir, runtimes: [spec] }));
    const result = await service.install("npm", "1.2.3");
    expect(result.path).toBe(join(root, "1.2.3"));
    const shim = await readFile(join(root, "1.2.3", WINDOWS ? "npm.cmd" : "npm"), "utf8");
    expect(shim).toContain("bin");
  });
});

describe("install version probe", () => {
  it("cleans the version directory when the binary reports another version", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-probe-"));
    temporary.push(dataDir);
    const exe = WINDOWS ? "demo.cmd" : "demo";
    const sha256 = await archiveReporting(dataDir, "9.9.9", exe);
    const archive = join(dataDir, "demo.tgz");
    const server = await serve(archive);
    server.setVersion("1.2.3", sha256);
    const root = join(dataDir, "runtimes", "demo");
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root,
      binSubdir: "bin",
      exe,
      versionArgs: ["--version"],
      sources: [{ id: "local", kind: "custom", url: `${server.base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(new Context(), Config({ dataDir, runtimes: [spec] }));
    await expect(service.install("demo", "1.2.3")).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
    });
    expect(await readdir(root).catch(() => [])).not.toContain("1.2.3");
  }, 20_000);
});
