import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvSystemService, apply, type EnvSystemDeps } from "../src/index.js";

const config = { allowSystemWrite: false, pathLedger: true, sanitizeEnv: true };

function fakeDeps(platform: NodeJS.Platform): Required<EnvSystemDeps> {
  return {
    platform,
    readWindows: vi.fn(async (scope) => ({ PATH: `${scope}-path` })),
    writeWindows: vi.fn(async () => undefined),
    readPosix: vi.fn(async () => ({ PATH: "/usr/bin" })),
    writePosix: vi.fn(async () => undefined),
  };
}

describe("EnvSystemService", () => {
  it("reports Windows capabilities for read and write scopes", () => {
    const ctx = new Context();
    const service = new EnvSystemService(ctx, config, fakeDeps("win32"));
    expect(service.capabilities()).toEqual({
      platform: "win32",
      reads: ["user", "sys"],
      writes: ["user"],
    });
    const elevated = new EnvSystemService(
      new Context(),
      { ...config, allowSystemWrite: true },
      fakeDeps("win32"),
    );
    expect(elevated.capabilities().writes).toEqual(["user", "sys"]);
  });

  it("reports POSIX capabilities and reads the shell profile", async () => {
    const deps = fakeDeps("linux");
    const service = new EnvSystemService(new Context(), config, deps);
    expect(service.capabilities()).toEqual({
      platform: "linux",
      reads: ["user"],
      writes: ["user"],
    });
    await expect(service.read("user")).resolves.toEqual({ PATH: "/usr/bin" });
    await expect(service.read("sys")).rejects.toMatchObject({ code: "E_SCOPE_NOT_WRITABLE" });
    await service.write("user", { set: { A: "1" }, unset: [] });
    expect(deps.writePosix).toHaveBeenCalledWith({ set: { A: "1" }, unset: [] });
    await expect(service.write("sys", { set: {}, unset: [] })).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });
  });

  it("reads both Windows scopes and blocks sys writes until enabled", async () => {
    const deps = fakeDeps("win32");
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(service.read("user")).resolves.toEqual({ PATH: "user-path" });
    await expect(service.read("sys")).resolves.toEqual({ PATH: "sys-path" });
    await service.write("user", { set: { A: "1" }, unset: [] });
    expect(deps.writeWindows).toHaveBeenCalledWith("user", { set: { A: "1" }, unset: [] });
    await expect(service.write("sys", { set: {}, unset: [] })).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });

    const elevated = new EnvSystemService(
      new Context(),
      { ...config, allowSystemWrite: true },
      deps,
    );
    await elevated.write("sys", { set: { B: "2" }, unset: [] });
    expect(deps.writeWindows).toHaveBeenCalledWith("sys", { set: { B: "2" }, unset: [] });
  });

  it("returns a sanitized or raw child environment", () => {
    process.env.DSH_ENV_TEST_SECRET = "do-not-copy";
    const sanitized = new EnvSystemService(new Context(), config, fakeDeps("linux")).childEnv();
    expect(sanitized).not.toHaveProperty("DSH_ENV_TEST_SECRET");
    const raw = new EnvSystemService(
      new Context(),
      { ...config, sanitizeEnv: false },
      fakeDeps("linux"),
    ).childEnv();
    expect(raw).toHaveProperty("DSH_ENV_TEST_SECRET");
    delete process.env.DSH_ENV_TEST_SECRET;
  });

  it("rejects sys writes on POSIX even when elevation is allowed", async () => {
    const service = new EnvSystemService(
      new Context(),
      { ...config, allowSystemWrite: true },
      fakeDeps("darwin"),
    );
    await expect(service.write("sys", { set: {}, unset: [] })).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });
  });

  it("defaults adapters to the current platform and mounts on a context", () => {
    const ctx = new Context();
    apply(ctx, config);
    const service = new EnvSystemService(new Context(), config);
    expect(service.capabilities().platform).toBe(process.platform);
    expect(service.childEnv()).toHaveProperty("PATH");
    expect(ctx.envSystem).toBeInstanceOf(EnvSystemService);
  });
});
