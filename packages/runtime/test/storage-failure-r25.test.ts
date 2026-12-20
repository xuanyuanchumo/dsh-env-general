import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvError, EnvService, ErrorCode, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  download,
  extractArchive,
  isDiskFullError,
  isFatalTransferError,
  localWriteError,
  partialPath,
  type RuntimeSpec,
} from "../src/index.js";

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    ),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
  delete process.env.DSH_DEMO_HOME;
});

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
  return `http://127.0.0.1:${address.port}`;
}

async function scratch(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function buildArchive(dir: string): Promise<{ file: string; sha256: string }> {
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

describe("local write failure classification", () => {
  it("maps errno codes of local writes to decided error codes", () => {
    expect(localWriteError(Object.assign(new Error("full"), { code: "ENOSPC" }))).toMatchObject({
      code: ErrorCode.diskFull,
    });
    expect(localWriteError(Object.assign(new Error("quota"), { code: "EDQUOT" }))).toMatchObject({
      code: ErrorCode.diskFull,
    });
    expect(localWriteError(Object.assign(new Error("denied"), { code: "EACCES" }))).toMatchObject({
      code: ErrorCode.fsWrite,
    });
    expect(
      localWriteError(Object.assign(new Error("is a directory"), { code: "EISDIR" })),
    ).toMatchObject({ code: ErrorCode.fsWrite, message: expect.stringContaining("(EISDIR)") });
    expect(localWriteError(new Error("write stream closed before finish"))).toMatchObject({
      code: ErrorCode.fsWrite,
    });
  });

  it("leaves network and unknown errors unclassified", () => {
    expect(
      localWriteError(Object.assign(new Error("reset"), { code: "ECONNRESET" })),
    ).toBeUndefined();
    expect(localWriteError(new Error("socket hang up"))).toBeUndefined();
    expect(localWriteError({ code: 42 })).toBeUndefined();
  });

  it("recognizes disk-full errno codes and tar stderr text", () => {
    expect(isDiskFullError(Object.assign(new Error("full"), { code: "ENOSPC" }))).toBe(true);
    expect(isDiskFullError(Object.assign(new Error("quota"), { code: "EDQUOT" }))).toBe(true);
    expect(
      isDiskFullError({
        stderr: "tar: write error: No space left on device",
        message: "Command failed",
      }),
    ).toBe(true);
    expect(
      isDiskFullError(
        Object.assign(new Error("There is not enough space on the disk"), { stderr: 42 }),
      ),
    ).toBe(true);
    expect(isDiskFullError(new Error("磁盘空间不足"))).toBe(true);
    expect(isDiskFullError(new Error("boom"))).toBe(false);
    expect(isDiskFullError(undefined)).toBe(false);
  });

  it("marks cancelled and local failures fatal for mirror fallback", () => {
    expect(isFatalTransferError(new Error("raw"), true)).toBe(true);
    expect(isFatalTransferError(new EnvError(ErrorCode.diskFull, "full"), false)).toBe(true);
    expect(isFatalTransferError(new EnvError(ErrorCode.fsWrite, "write"), false)).toBe(true);
    expect(isFatalTransferError(new EnvError(ErrorCode.aborted, "stop"), false)).toBe(true);
    expect(isFatalTransferError(new EnvError(ErrorCode.network, "reset"), false)).toBe(false);
    expect(isFatalTransferError(new EnvError(ErrorCode.checksumMismatch, "bad"), false)).toBe(
      false,
    );
    expect(isFatalTransferError(new Error("raw"), false)).toBe(false);
  });
});

describe("disk-full preflight before streaming", () => {
  it("fails fast with E_DISK_FULL without retrying or creating files", async () => {
    const dir = await scratch("dsh-env-diskfull-");
    let calls = 0;
    const base = await serve((_request, response) => {
      calls += 1;
      response.setHeader("content-length", "100");
      response.end("x".repeat(100));
    });
    const target = join(dir, "demo.tgz");
    const url = `${base}/demo.tgz`;
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        retries: 2,
        retryDelayMs: 1,
        diskFree: async () => 10,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.diskFull,
      message: expect.stringContaining("need 100 bytes, 10 free"),
    });
    expect(calls).toBe(1);
    expect(await exists(target)).toBe(false);
    expect(await exists(partialPath(url, target))).toBe(false);
  });

  it("ignores a free-space probe failure and downloads normally", async () => {
    const dir = await scratch("dsh-env-diskprobe-");
    const body = "small-body";
    const base = await serve((_request, response) => {
      response.setHeader("content-length", String(body.length));
      response.end(body);
    });
    const target = join(dir, "small.bin");
    await expect(
      download(`${base}/small.bin`, target, {
        timeoutMs: 5_000,
        diskFree: async () => {
          throw new Error("statfs unsupported");
        },
      }),
    ).resolves.toBe(body.length);
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("refuses a chunked response when free space is below the unknown-length reserve", async () => {
    const dir = await scratch("dsh-env-chunked-");
    let calls = 0;
    const base = await serve((_request, response) => {
      calls += 1;
      response.write("first-");
      response.end("second");
    });
    const target = join(dir, "chunked.bin");
    const url = `${base}/chunked.bin`;
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        retries: 2,
        retryDelayMs: 1,
        // Unknown-size responses keep a 16 MiB safety reserve.
        diskFree: async () => 1024,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.diskFull,
      message: expect.stringContaining("size unknown, need at least 16777216 bytes free"),
    });
    expect(calls).toBe(1);
    expect(await exists(target)).toBe(false);
    expect(await exists(partialPath(url, target))).toBe(false);
  });

  it("downloads a chunked response when free-space probing is unavailable", async () => {
    const dir = await scratch("dsh-env-chunked-unknown-");
    const base = await serve((_request, response) => {
      response.write("first-");
      response.end("second");
    });
    const target = join(dir, "chunked.bin");
    await expect(
      download(`${base}/chunked.bin`, target, {
        timeoutMs: 5_000,
        diskFree: async () => undefined,
      }),
    ).resolves.toBe("first-second".length);
    expect(await readFile(target, "utf8")).toBe("first-second");
  });
});

describe("streaming write failures", () => {
  it("classifies an unwritable destination as E_FS_WRITE_FAILED without retrying", async () => {
    const dir = await scratch("dsh-env-fswrite-");
    let calls = 0;
    const base = await serve((_request, response) => {
      calls += 1;
      response.setHeader("content-length", "5");
      response.end("hello");
    });
    const target = join(dir, "nested", "demo.tgz");
    const url = `${base}/demo.tgz`;
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        retries: 2,
        retryDelayMs: 1,
        // Remove the destination directory after the pre-flight probe so the
        // write stream itself fails with ENOENT, the way a vanished volume or
        // a concurrently cleaned directory would.
        diskFree: async () => {
          await rm(dirname(partialPath(url, target)), { recursive: true, force: true });
          return undefined;
        },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.fsWrite,
      message: expect.stringContaining("(ENOENT)"),
    });
    expect(calls).toBe(1);
  });
});

describe("extraction disk-full mapping", () => {
  it("maps ENOSPC from tar to E_DISK_FULL and keeps staging clean", async () => {
    const dir = await scratch("dsh-env-extract-full-");
    const archive = join(dir, "demo.tgz");
    await writeFile(archive, "not really an archive");
    const target = join(dir, "out");
    const failure = Object.assign(new Error("Command failed"), {
      stderr: "tar: demo/bin/demo: Cannot write: No space left on device",
    });
    const run = (async (_file: string, args: readonly string[]) => {
      if (args.includes("-tzf")) return { stdout: "demo/\n", stderr: "" };
      throw failure;
    }) as never;
    await expect(extractArchive(archive, target, { run })).rejects.toMatchObject({
      code: ErrorCode.diskFull,
      message: expect.stringContaining("no space left on device (demo.tgz)"),
    });
    expect(await exists(target)).toBe(false);
  });

  it("maps a non-Error disk-full report from tar without a cause", async () => {
    const dir = await scratch("dsh-env-extract-full2-");
    const archive = join(dir, "demo.tgz");
    await writeFile(archive, "not really an archive");
    const target = join(dir, "out");
    const run = (async (_file: string, args: readonly string[]) => {
      if (args.includes("-tzf")) return { stdout: "demo/\n", stderr: "" };
      throw { stderr: "write error: There is not enough space on the disk", message: "failed" };
    }) as never;
    const error = await extractArchive(archive, target, { run }).catch((caught) => caught);
    expect(error).toBeInstanceOf(EnvError);
    expect(error.code).toBe(ErrorCode.diskFull);
    expect(error.cause).toBeUndefined();
  });
});

describe("install mirror loop and local failures", () => {
  function runtimeService(dataDir: string, base: string): EnvRuntimeService {
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "runtimes", "demo"),
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [
        { id: "a", kind: "custom", url: `${base}/a/index.json`, format: "json" },
        { id: "b", kind: "custom", url: `${base}/b/index.json`, format: "json" },
      ],
    };
    return new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
  }

  it("stops the mirror loop immediately when the caller aborts", async () => {
    const dataDir = await scratch("dsh-env-abort-");
    const archive = await buildArchive(dataDir);
    let base = "";
    let bHits = 0;
    const controller = new AbortController();
    const server = createServer((request, response) => {
      const url = request.url ?? "";
      const id = url.startsWith("/b/") ? "b" : "a";
      if (url === "/a/index.json" || url === "/b/index.json") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify([
            {
              version: "1.2.3",
              url: `${base}/${id}/demo.tgz`,
              sha256: archive.sha256,
            },
          ]),
        );
        return;
      }
      if (url === "/a/demo.tgz") {
        response.setHeader("content-type", "application/gzip");
        response.setHeader("content-length", "100000");
        response.write("x".repeat(16));
        setTimeout(() => controller.abort(), 50);
        return;
      }
      if (url === "/b/demo.tgz") {
        bHits += 1;
        response.setHeader("content-type", "application/gzip");
        response.end("should never be requested");
        return;
      }
      response.statusCode = 404;
      response.end("missing");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind");
    base = `http://127.0.0.1:${address.port}`;
    const service = runtimeService(dataDir, base);
    const progress: string[] = [];
    await expect(
      service.install("demo", "1.2.3", undefined, controller.signal, (line) => progress.push(line)),
    ).rejects.toMatchObject({ code: ErrorCode.aborted });
    expect(bHits).toBe(0);
    expect(progress.some((line) => line.includes("尝试下一个源"))).toBe(false);
    expect(await exists(join(dataDir, "runtimes", "demo", "1.2.3"))).toBe(false);
  }, 20_000);

  it("keeps the failure visible when archive cleanup also fails", async () => {
    const dataDir = await scratch("dsh-env-cleanup-");
    const archive = await buildArchive(dataDir);
    let base = "";
    let archiveHits = 0;
    const server = createServer(async (request, response) => {
      const url = request.url ?? "";
      const id = url.startsWith("/b/") ? "b" : "a";
      if (url === "/a/index.json" || url === "/b/index.json") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify([
            {
              version: "1.2.3",
              url: `${base}/${id}/demo.tgz`,
              sha256: archive.sha256,
            },
          ]),
        );
        return;
      }
      if (url === "/a/demo.tgz" || url === "/b/demo.tgz") {
        archiveHits += 1;
        response.setHeader("content-type", "application/gzip");
        response.end(await readFile(archive.file));
        return;
      }
      response.statusCode = 404;
      response.end("missing");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind");
    base = `http://127.0.0.1:${address.port}`;
    const service = runtimeService(dataDir, base);
    // A directory at the archive path makes publishing the finished download
    // fail, and the per-source cleanup then fails for the same reason.
    await mkdir(join(dataDir, "runtimes", "demo", ".cache", "demo.tgz"), { recursive: true });
    const error = await service.install("demo", "1.2.3").catch((caught) => caught);
    expect(error).toBeInstanceOf(EnvError);
    expect(error.code).toBe(ErrorCode.fsRemoveFailed);
    expect(error.message).toContain("清理归档失败");
    expect(error.message).toContain("a: ");
    expect(error.message).toContain("b: ");
    expect(archiveHits).toBe(2);
  }, 20_000);
});
