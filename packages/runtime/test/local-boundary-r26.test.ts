import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EnvError, ErrorCode } from "dsh-env-core";
import { download, extractArchive, publishPartial } from "../src/index.js";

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

describe("local publish classification", () => {
  it("classifies a missing .part file as a local write failure", async () => {
    const dir = await scratch("dsh-env-publish-");
    await expect(
      publishPartial(join(dir, "gone.part"), join(dir, "final.bin")),
    ).rejects.toMatchObject({
      code: ErrorCode.fsWrite,
      cause: expect.objectContaining({ code: "ENOENT" }),
    });
  });

  it("keeps E_FS_REMOVE_FAILED when the target path cannot be cleared", async () => {
    const dir = await scratch("dsh-env-publish-dir-");
    const part = join(dir, "ready.part");
    const target = join(dir, "target.bin");
    await writeFile(part, "payload");
    await mkdir(target);
    await expect(publishPartial(part, target)).rejects.toMatchObject({
      code: ErrorCode.fsRemoveFailed,
    });
    // The downloaded payload is untouched so a later attempt can still publish it.
    await expect(readFile(part, "utf8")).resolves.toBe("payload");
  });
});

describe("destination directory classification", () => {
  it("classifies a blocked destination directory as a decided write failure without retrying", async () => {
    const dir = await scratch("dsh-env-mkdir-");
    const blocker = join(dir, "blocker");
    await writeFile(blocker, "file");
    const target = join(blocker, "nested", "archive.tgz");
    await expect(
      download("http://127.0.0.1:1/never", target, {
        timeoutMs: 200,
        retries: 2,
        retryDelayMs: 1,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.fsWrite,
      cause: expect.objectContaining({ code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/u) }),
    });
  });

  it("rethrows an unclassified directory error unchanged", async () => {
    const dir = await scratch("dsh-env-mkdir-raw-");
    const target = join(dir, "bad\0name", "archive.tgz");
    await expect(
      download("http://127.0.0.1:1/never", target, { timeoutMs: 200 }),
    ).rejects.toMatchObject({ name: "TypeError", code: "ERR_INVALID_ARG_VALUE" });
  });
});

describe("archive listing failure mapping", () => {
  it("maps a tar listing failure to E_PROVIDER_FAILED instead of E_ARCHIVE_UNSAFE", async () => {
    const dir = await scratch("dsh-env-list-");
    const archive = join(dir, "runtime.tar.gz");
    await writeFile(archive, "not really an archive");
    const run = (async () => {
      throw new Error("tar missing");
    }) as never;
    await expect(extractArchive(archive, join(dir, "out"), { run })).rejects.toMatchObject({
      code: ErrorCode.providerFailed,
      message: expect.stringContaining("cannot list archive runtime.tar.gz: tar missing"),
    });
    await expect(access(join(dir, "runtime.tar.gz"))).resolves.toBeUndefined();
    const names = await readdir(dir);
    expect(names.some((name) => name.includes(".staging-"))).toBe(false);
  });

  it("passes an EnvError raised while listing through unchanged", async () => {
    const dir = await scratch("dsh-env-list-abort-");
    const archive = join(dir, "runtime.tar.gz");
    await writeFile(archive, "not really an archive");
    const run = (async () => {
      throw new EnvError(ErrorCode.aborted, "cancelled");
    }) as never;
    await expect(extractArchive(archive, join(dir, "out"), { run })).rejects.toMatchObject({
      code: ErrorCode.aborted,
      message: "cancelled",
    });
  });
});
