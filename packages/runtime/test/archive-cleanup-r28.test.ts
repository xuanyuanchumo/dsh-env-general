import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EnvError, ErrorCode } from "dsh-env-core";
import { extractArchive } from "../src/index.js";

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

function runner(extract: (staging: string) => Promise<void>): {
  run: ((
    command: string,
    args: string[],
    options: unknown,
  ) => Promise<{ stdout: string; stderr: string }>) &
    never;
} {
  const run = async (_command: string, args: string[]) => {
    if (args[0] === "-tzf" || args[0] === "-tf") {
      return { stdout: "pkg/bin/demo\n", stderr: "" };
    }
    const staging = args[args.indexOf("-C") + 1] as string;
    await extract(staging);
    return { stdout: "", stderr: "" };
  };
  return { run: run as never };
}

describe("extractArchive cleanup boundaries (R28)", () => {
  it("does not fail a published install when removing the empty staging dir fails", async () => {
    const dir = await scratch("dsh-env-archive-published-");
    const archive = join(dir, "runtime.tgz");
    const target = join(dir, "installed");
    await writeFile(archive, "archive");
    const { run } = runner(async (staging) => {
      await mkdir(join(staging, "pkg", "bin"), { recursive: true });
      await writeFile(join(staging, "pkg", "bin", "demo"), "demo");
    });
    let removals = 0;
    const remove = async (): Promise<void> => {
      removals += 1;
      throw new Error("staging busy");
    };
    await expect(extractArchive(archive, target, { run, remove })).resolves.toBeUndefined();
    await expect(readFile(join(target, "bin", "demo"), "utf8")).resolves.toBe("demo");
    expect(removals).toBe(1);
  });

  it("preserves the extraction failure when staging cleanup also fails", async () => {
    const dir = await scratch("dsh-env-archive-cleanup-");
    const archive = join(dir, "runtime.tgz");
    const target = join(dir, "installed");
    await writeFile(archive, "archive");
    const { run } = runner(async () => {
      throw new Error("tar exploded");
    });
    const remove = async (): Promise<void> => {
      throw new EnvError(ErrorCode.fsRemoveFailed, "staging busy");
    };
    const error = await extractArchive(archive, target, { run, remove }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(EnvError);
    expect((error as EnvError).code).toBe(ErrorCode.providerFailed);
    expect((error as EnvError).message).toContain("extract failed: tar exploded");
    expect((error as EnvError).message).toContain("staging cleanup failed: staging busy");
  });

  it("keeps an EnvError code and details when cleanup fails during unwinding", async () => {
    const dir = await scratch("dsh-env-archive-env-");
    const archive = join(dir, "runtime.tgz");
    const target = join(dir, "installed");
    await writeFile(archive, "archive");
    const original = new EnvError(ErrorCode.archiveUnsafe, "unsafe entry", {
      details: { reason: "escape" },
    });
    const { run } = runner(async () => {
      throw original;
    });
    const remove = async (): Promise<void> => {
      throw new Error("cleanup denied");
    };
    const error = await extractArchive(archive, target, { run, remove }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(EnvError);
    expect((error as EnvError).code).toBe(ErrorCode.archiveUnsafe);
    expect((error as EnvError).details).toEqual({ reason: "escape" });
    expect((error as EnvError).message).toContain("unsafe entry");
    expect((error as EnvError).message).toContain("staging cleanup failed: cleanup denied");
  });

  it("keeps E_DISK_FULL classification and reports cleanup failure", async () => {
    const dir = await scratch("dsh-env-archive-full-");
    const archive = join(dir, "runtime.tgz");
    const target = join(dir, "installed");
    await writeFile(archive, "archive");
    const { run } = runner(async () => {
      throw new Error("No space left on device");
    });
    const remove = async (): Promise<void> => {
      throw new Error("cleanup denied");
    };
    await expect(extractArchive(archive, target, { run, remove })).rejects.toMatchObject({
      code: ErrorCode.diskFull,
      message: expect.stringContaining("extract failed: no space left on device (runtime.tgz)"),
    });
    await expect(extractArchive(archive, target, { run, remove })).rejects.toMatchObject({
      message: expect.stringContaining("staging cleanup failed: cleanup denied"),
    });
    await expect(access(archive)).resolves.toBeUndefined();
  });
});
