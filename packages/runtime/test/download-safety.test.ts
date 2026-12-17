import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EnvError, ErrorCode } from "dsh-env-core";
import { assertContainedSymlinks, extractArchive, symlinkEscapes } from "../src/index.js";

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

/** Directory links: a junction on Windows (no privilege) and a symlink elsewhere. */
async function linkDir(target: string, path: string): Promise<void> {
  await symlink(target, path, process.platform === "win32" ? "junction" : "dir");
}

describe("symlink policy", () => {
  it("treats any absolute link as an escape", () => {
    expect(symlinkEscapes("/srv/runtime", "/srv/runtime/bin/alias", "/opt/elsewhere/bin")).toBe(
      true,
    );
  });

  it("accepts a relative link that stays inside", () => {
    expect(symlinkEscapes("/srv/runtime", "/srv/runtime/bin/alias", "../lib/tool")).toBe(false);
  });

  it("accepts a relative link at the top level of the root", () => {
    expect(symlinkEscapes("/srv/runtime", "/srv/runtime/alias", "bin/tool")).toBe(false);
  });

  it("rejects a relative link that climbs out", () => {
    expect(symlinkEscapes("/srv/runtime", "/srv/runtime/bin/alias", "../../etc/passwd")).toBe(true);
  });

  it("rejects a link that resolves to the root itself", () => {
    expect(symlinkEscapes("/srv/runtime", "/srv/runtime/bin/alias", "..")).toBe(true);
  });
});

describe("symlink containment on disk", () => {
  it("rejects a link that leaves the staging directory", async () => {
    const root = await scratch("dsh-env-link-");
    const outside = await scratch("dsh-env-link-out-");
    await mkdir(join(root, "nested"), { recursive: true });
    await linkDir(outside, join(root, "nested", "escape"));
    await expect(assertContainedSymlinks(root)).rejects.toMatchObject({
      code: ErrorCode.archiveUnsafe,
    });
  });

  it("walks nested directories without links", async () => {
    const root = await scratch("dsh-env-link-plain-");
    await mkdir(join(root, "a", "b"), { recursive: true });
    await writeFile(join(root, "a", "b", "file"), "x");
    await expect(assertContainedSymlinks(root)).resolves.toBeUndefined();
  });
});

describe("extract failure mapping", () => {
  it("maps a failed extraction to a provider error and removes staging", async () => {
    const dir = await scratch("dsh-env-extract-");
    const archive = join(dir, "runtime.tar.gz");
    await writeFile(archive, "not really an archive");
    const target = join(dir, "out");
    const run = (async (_file: string, args: readonly string[]) => {
      if (args.includes("-tzf")) return { stdout: "runtime/\n", stderr: "" };
      throw new Error("tar exploded");
    }) as never;

    await expect(extractArchive(archive, target, { run })).rejects.toMatchObject({
      code: ErrorCode.providerFailed,
    });
    expect(
      await readdir(dir).then((names) => names.some((name) => name.includes(".staging-"))),
    ).toBe(false);
  });

  it("keeps an archive-safety error untouched", async () => {
    const dir = await scratch("dsh-env-extract-safe-");
    const archive = join(dir, "runtime.tar.gz");
    await writeFile(archive, "not really an archive");
    const target = join(dir, "out");
    const run = (async () => {
      throw new EnvError(ErrorCode.archiveUnsafe, "unsafe");
    }) as never;
    await expect(extractArchive(archive, target, { run })).rejects.toMatchObject({
      code: ErrorCode.archiveUnsafe,
    });
  });
});
