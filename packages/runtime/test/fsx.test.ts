import { mkdtemp, mkdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ErrorCode, EnvError } from "dsh-env-core";
import { REMOVE_RETRIES, REMOVE_RETRY_DELAY_MS, removeFile, removeTree } from "../src/fsx.js";

describe("removal policy", () => {
  it("asks the remover to retry directory trees on transient Windows codes", async () => {
    const remover = vi.fn(async () => {});
    await removeTree("C:\\tmp\\demo", remover as never);
    expect(remover).toHaveBeenCalledWith("C:\\tmp\\demo", {
      recursive: true,
      force: true,
      maxRetries: REMOVE_RETRIES,
      retryDelay: REMOVE_RETRY_DELAY_MS,
    });
  });

  it("uses the same budget for a single file without recursive mode", async () => {
    const remover = vi.fn(async () => {});
    await removeFile("/tmp/demo.part", remover as never);
    expect(remover).toHaveBeenCalledWith("/tmp/demo.part", {
      force: true,
      maxRetries: REMOVE_RETRIES,
      retryDelay: REMOVE_RETRY_DELAY_MS,
    });
  });

  it("removes a nested directory and tolerates a missing target", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-env-fsx-"));
    await mkdir(join(root, "a", "b"), { recursive: true });
    await writeFile(join(root, "a", "b", "file.txt"), "x");
    await removeTree(root);
    await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
    await removeTree(root);
    await removeFile(join(root, "gone.part"));
  });

  it("wraps a permanent Windows lock with actionable details", async () => {
    const remover = vi.fn(async () => {
      throw Object.assign(new Error("locked by scanner"), { code: "EPERM" });
    });
    const error = await removeTree("C:\\data\\locked", remover as never).catch((value) => value);
    expect(error).toBeInstanceOf(EnvError);
    expect(error.code).toBe(ErrorCode.fsRemoveFailed);
    expect(error.details).toMatchObject({
      target: "C:\\data\\locked",
      code: "EPERM",
      retries: REMOVE_RETRIES,
      retryDelayMs: REMOVE_RETRY_DELAY_MS,
      transient: true,
    });
    expect(error.message).toContain("cannot remove C:\\data\\locked");
    expect(error.message).toContain("EPERM");
    expect(error.details?.remediation).toContain("antivirus");
    expect(remover).toHaveBeenCalledTimes(1);
  });

  it("classifies a non-transient failure without claiming a share violation", async () => {
    const remover = vi.fn(async () => {
      throw Object.assign(new Error("bad path"), { code: "EINVAL" });
    });
    const error = await removeFile("C:\\data\\bad", remover as never).catch((value) => value);
    expect(error).toBeInstanceOf(EnvError);
    expect(error.details).toMatchObject({ transient: false, code: "EINVAL" });
    expect(error.details?.remediation).toContain("permissions");
  });
});
