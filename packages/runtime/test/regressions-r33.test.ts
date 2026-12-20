import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSafeVersion, parseGvmRemote } from "../src/adapters.js";
import {
  download,
  extractArchive,
  parseContentLength,
  parseContentRange,
  partialPath,
} from "../src/download.js";
import { RUNTIME_LOCK_SCHEMA, RUNTIME_LOCK_VERSION, parseRuntimeLock } from "../src/lockfile.js";
import { parseVersionFile, scanVersionFiles } from "../src/version-files.js";

const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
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

async function scratch(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

async function serve(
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

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("R33: parser BOM handling", () => {
  it("parses a BOM-prefixed runtime lock", () => {
    const text = JSON.stringify({
      schema: RUNTIME_LOCK_SCHEMA,
      version: RUNTIME_LOCK_VERSION,
      generatedAt: "2026-12-21T00:00:00.000Z",
      runtimes: [],
    });
    expect(parseRuntimeLock(`\uFEFF${text}`)).toMatchObject({
      schema: RUNTIME_LOCK_SCHEMA,
      version: RUNTIME_LOCK_VERSION,
      runtimes: [],
    });
  });

  it("strips a BOM from line and JSON version files and directory scans", async () => {
    expect(parseVersionFile(".nvmrc", "nvm", "\uFEFF20.11.1\n").pins).toEqual([
      expect.objectContaining({ runtimeId: "node", requested: "20.11.1" }),
    ]);
    expect(
      parseVersionFile("package.json", "package-json", '\uFEFF{"volta":{"node":"20.11.1"}}').pins,
    ).toEqual([expect.objectContaining({ runtimeId: "node", requested: "20.11.1" })]);
    expect(
      parseVersionFile("global.json", "global-json", '\uFEFF{"sdk":{"version":"8.0.100"}}').pins,
    ).toEqual([expect.objectContaining({ runtimeId: "dotnet", requested: "8.0.100" })]);

    const dir = await scratch("dsh-env-r33-bom-");
    await writeFile(join(dir, ".nvmrc"), "\uFEFF18.20.4\n");
    const scan = await scanVersionFiles(dir);
    expect(scan.pins).toEqual([
      expect.objectContaining({ file: ".nvmrc", runtimeId: "node", requested: "18.20.4" }),
    ]);
  });
});

describe("R33: adapter version boundaries", () => {
  it("bounds version directory names and parses GVM's default marker", () => {
    expect(isSafeVersion("a".repeat(128))).toBe(true);
    expect(isSafeVersion("a".repeat(129))).toBe(false);
    expect(parseGvmRemote("gvm gos (installed)\n   go1.20.4\n=> go1.23.4\n* go1.22.0\n")).toEqual([
      "1.20.4",
      "1.23.4",
      "1.22.0",
    ]);
  });
});

describe("R33: download response validation", () => {
  it("parses Content-Length strictly and Content-Range mechanically", () => {
    expect(parseContentLength("0")).toBe(0);
    expect(parseContentLength("42")).toBe(42);
    expect(parseContentLength("-1")).toBeUndefined();
    expect(parseContentLength("12x")).toBeUndefined();
    expect(parseContentLength("99999999999999999999999")).toBeUndefined();
    expect(parseContentLength(null)).toBeUndefined();

    expect(parseContentRange("bytes 0-9/10")).toEqual({ start: 0, end: 9, total: 10 });
    expect(parseContentRange("bytes 0-9/*")).toEqual({ start: 0, end: 9 });
    expect(parseContentRange("bytes 5-4/10")).toBeUndefined();
    expect(parseContentRange("bytes 0-10/10")).toBeUndefined();
    expect(parseContentRange("items 0-9/10")).toBeUndefined();
  });

  it("keeps URL query secrets out of transfer error messages", async () => {
    const url = await serve((_request, response) => {
      response.setHeader("content-encoding", "gzip");
      response.end("compressed-bytes");
    });
    const dir = await scratch("dsh-env-r33-label-");
    let message = "";
    try {
      await download(`${url}?token=supersecret`, join(dir, "out.bin"), { timeoutMs: 5_000 });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("for file:");
    expect(message).not.toContain("supersecret");
    expect(message).not.toContain("token");
  });

  it("rejects an unsolicited partial 206 that does not cover the whole file", async () => {
    const url = await serve((_request, response) => {
      response.statusCode = 206;
      response.setHeader("content-range", "bytes 0-3/10");
      response.end("xxxx");
    });
    const dir = await scratch("dsh-env-r33-206-");
    const target = join(dir, "out.bin");
    await expect(download(url, target, { timeoutMs: 5_000 })).rejects.toMatchObject({
      code: "E_NETWORK",
      message: expect.stringContaining("invalid partial response"),
    });
    await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("discards an oversized partial before requesting the source again", async () => {
    const body = "fresh";
    const ranges: Array<string | undefined> = [];
    const url = await serve((request, response) => {
      ranges.push(request.headers.range);
      if (request.headers.range) {
        response.statusCode = 206;
        response.setHeader("content-range", "bytes 10-9/10");
        response.end();
        return;
      }
      response.setHeader("content-length", String(Buffer.byteLength(body)));
      response.end(body);
    });
    const dir = await scratch("dsh-env-r33-part-");
    const target = join(dir, "out.bin");
    await writeFile(partialPath(url, target), "0123456789");
    await expect(
      download(url, target, { timeoutMs: 5_000, maxBytes: 6, expectedSha256: sha256(body) }),
    ).resolves.toBe(Buffer.byteLength(body));
    expect(ranges).toEqual([undefined]);
    expect(await readFile(target, "utf8")).toBe(body);
  });
});

describe("R33: archive staging directories are created exclusively", () => {
  it("ignores a pre-created predictable staging path", async () => {
    const dir = await scratch("dsh-env-r33-stage-");
    const archive = join(dir, "runtime.tar.gz");
    await writeFile(archive, "archive-placeholder");
    const target = join(dir, "out");
    const trap = join(dir, `out.staging-${process.pid}-123456`);
    await mkdir(trap, { recursive: true });
    await writeFile(join(trap, "trap.txt"), "keep");
    vi.spyOn(Date, "now").mockReturnValue(123456);
    const run = (async (_file: string, args: readonly string[]) => {
      if (args.includes("-tzf")) return { stdout: "pkg/\n", stderr: "" };
      const staging = args[args.indexOf("-C") + 1]!;
      await mkdir(join(staging, "pkg"), { recursive: true });
      await writeFile(join(staging, "pkg", "bin.txt"), "payload");
      return { stdout: "", stderr: "" };
    }) as never;

    await extractArchive(archive, target, { run });
    expect(await readFile(join(target, "bin.txt"), "utf8")).toBe("payload");
    expect(await readFile(join(trap, "trap.txt"), "utf8")).toBe("keep");
  });
});
