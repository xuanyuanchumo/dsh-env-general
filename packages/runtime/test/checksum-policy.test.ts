import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService, type RuntimeSpec } from "../src/index.js";

const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function serveIndex(body: string): Promise<string> {
  const server = createServer((request, response) => {
    if (request.url === "/index.json") {
      response.setHeader("content-type", "application/json");
      response.end(body);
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

const demoSpec = (dataDir: string, sources: RuntimeSpec["sources"]): RuntimeSpec => ({
  id: "demo",
  displayName: "Demo",
  adapter: "native",
  envKey: "DSH_DEMO_HOME",
  root: join(dataDir, "runtimes", "demo"),
  binSubdir: "bin",
  exe: "demo",
  versionArgs: ["--version"],
  sources,
});

describe("per-source checksum policy", () => {
  it("rejects an index row without a digest when the source requires one", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-checksum-"));
    temporary.push(dataDir);
    let base = "";
    base = await serveIndex(JSON.stringify([{ version: "1.2.3", url: `${base}/demo.tgz` }]));
    const service = new EnvRuntimeService(
      new Context(),
      Config({
        dataDir,
        checksumPolicy: "warn",
        runtimes: [
          demoSpec(dataDir, [
            {
              id: "no-sha",
              kind: "custom",
              url: `${base}/index.json`,
              format: "json",
              checksumPolicy: "require",
            },
          ]),
        ],
      }),
    );
    await expect(service.install("demo", "1.2.3")).rejects.toMatchObject({
      code: "E_CHECKSUM_REQUIRED",
    });
  });

  it("persists a valid source policy and rejects an unknown one", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-checksum-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, runtimes: [demoSpec(dataDir, [])] }),
    );
    const saved = await service.addSource("demo", {
      id: "mirror",
      kind: "custom",
      url: "https://example.test/index.json",
      format: "json",
      checksumPolicy: "require",
    });
    expect(saved.checksumPolicy).toBe("require");
    expect((await service.sources("demo"))[0]?.checksumPolicy).toBe("require");
    await expect(
      service.addSource("demo", {
        id: "bad",
        kind: "custom",
        url: "https://example.test/index.json",
        format: "json",
        checksumPolicy: "strict" as never,
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });
});
