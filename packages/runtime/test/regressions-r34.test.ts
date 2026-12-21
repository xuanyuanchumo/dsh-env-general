import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, ErrorCode, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  RUNTIME_LOCK_FILE,
  RUNTIME_LOCK_SCHEMA,
  RUNTIME_LOCK_VERSION,
  assertSafeEntryName,
  download,
  parseIndex,
  parseRuntimeLock,
  publishPartial,
} from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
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

function lockText(url: string): string {
  return JSON.stringify({
    schema: RUNTIME_LOCK_SCHEMA,
    version: RUNTIME_LOCK_VERSION,
    generatedAt: "2026-12-21T00:00:00.000Z",
    runtimes: [{ id: "demo", adapter: "native", version: "1.2.3", url }],
  });
}

describe("runtime lock URL and read bounds (R34)", () => {
  it("accepts http(s) lock URLs and rejects non-http or malformed URLs", () => {
    expect(parseRuntimeLock(lockText("https://example.test/demo.tar.gz")).runtimes[0]?.url).toBe(
      "https://example.test/demo.tar.gz",
    );
    expect(parseRuntimeLock(lockText("http://127.0.0.1/demo.tar.gz")).runtimes).toHaveLength(1);
    for (const bad of [
      "file:///etc/passwd",
      "ftp://example.test/demo.tar.gz",
      "data:text/plain,hello",
      "/relative/demo.tar.gz",
      "https://",
      "https://example.test/demo\n.tar.gz",
    ]) {
      expect(() => parseRuntimeLock(lockText(bad)), bad).toThrow(/url must/u);
    }
  });

  it("rejects oversized and non-regular lock files before reading them", async () => {
    const dataDir = await scratch("dsh-env-r34-lock-");
    const projectDir = await scratch("dsh-env-r34-lock-project-");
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
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [] }));
    const lockFile = join(projectDir, RUNTIME_LOCK_FILE);
    await writeFile(lockFile, " ".repeat(2 * 1024 * 1024 + 1));
    await expect(service.verifyRuntimeLock({ cwd: projectDir })).rejects.toMatchObject({
      code: ErrorCode.valueInvalid,
      message: expect.stringMatching(/lock file exceeds 2097152 bytes/u),
    });

    const secondProject = await scratch("dsh-env-r34-lock-dir-");
    await mkdir(join(secondProject, RUNTIME_LOCK_FILE));
    await expect(service.verifyRuntimeLock({ cwd: secondProject })).rejects.toMatchObject({
      code: ErrorCode.valueInvalid,
      message: expect.stringMatching(/not a regular file/u),
    });
  });
});

describe("archive entry and download URL hardening (R34)", () => {
  it("rejects Windows reserved names, ADS, trailing dots/spaces and control characters", () => {
    for (const name of [
      "CON",
      "dir/NUL.txt",
      "bin/COM1",
      "lpt9.log",
      "aux ",
      "foo.",
      "dir./file",
      "foo:stream",
      "bad\u0001name",
      "bad\nname",
    ]) {
      expect(() => assertSafeEntryName(name, true), name).toThrow(/unsafe archive entry/u);
    }
    expect(() => assertSafeEntryName("bad\u0001name", false)).toThrow(/unsafe archive entry/u);
    expect(() => assertSafeEntryName("CON", false)).not.toThrow();
    expect(() => assertSafeEntryName("bin/demo.js", true)).not.toThrow();
  });

  it("rejects non-http(s) download URLs before any request", async () => {
    const dir = await scratch("dsh-env-r34-download-");
    const target = join(dir, "out.bin");
    for (const url of ["file:///etc/passwd", "data:text/plain,hello", "ftp://example.test/x"]) {
      await expect(download(url, target, { timeoutMs: 50 }), url).rejects.toMatchObject({
        code: ErrorCode.valueInvalid,
      });
    }
  });

  it("drops non-http(s) index entries and keeps valid rows", () => {
    const payload = JSON.stringify([
      { version: "1.0.0", url: "file:///tmp/x.tgz" },
      { version: "2.0.0", url: "ftp://example.test/x.tgz" },
      { version: "3.0.0", url: "https://example.test/x.tgz" },
    ]);
    expect(parseIndex("json", payload, "linux", "x64")).toEqual([
      { version: "3.0.0", url: "https://example.test/x.tgz" },
    ]);
    expect(parseIndex("text", "1.0.0 file:///tmp/x.tgz\n")).toEqual([]);
    expect(
      parseIndex(
        "json",
        JSON.stringify([{ version: "4.0.0", url: "/files/x.tgz" }]),
        "linux",
        "x64",
        "https://mirror.test/index.json",
      ),
    ).toEqual([{ version: "4.0.0", url: "https://mirror.test/files/x.tgz" }]);
  });

  it("atomically publishes a partial over an existing target", async () => {
    const dir = await scratch("dsh-env-r34-publish-");
    const part = join(dir, "new.part");
    const target = join(dir, "archive.tgz");
    await writeFile(part, "new payload");
    await writeFile(target, "old payload");
    await publishPartial(part, target);
    expect(await readFile(target, "utf8")).toBe("new payload");
    await expect(access(part)).rejects.toThrow();
  });
});
