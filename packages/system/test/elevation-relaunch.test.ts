import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { describeElevation, EnvSystemService, type ElevationDeps } from "../src/index.js";

const config = {
  allowSystemWrite: false,
  pathLedger: true,
  protectCriticalKeys: true,
  sanitizeEnv: true,
};
const desktopPath = "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe";

function input(overrides: Partial<Parameters<typeof describeElevation>[0]> = {}) {
  return {
    platform: "win32" as NodeJS.Platform,
    elevated: false,
    env: { DSH_DESKTOP_NODE_EXECUTABLE: desktopPath } as NodeJS.ProcessEnv,
    execPath: desktopPath,
    versions: {} as NodeJS.ProcessVersions,
    ipc: true,
    exists: () => true,
    ...overrides,
  };
}

function service(elevated = false, elevationDeps: ElevationDeps = {}) {
  const ctx = new Context();
  return new EnvSystemService(
    ctx,
    { ...config, inventoryWarmup: false },
    {
      platform: "win32",
      readWindows: vi.fn(async () => ({})),
      writeWindows: vi.fn(async () => undefined),
      readPosix: vi.fn(async () => ({})),
      writePosix: vi.fn(async () => undefined),
      isElevated: vi.fn(async () => elevated),
    },
    {
      env: { DSH_DESKTOP_NODE_EXECUTABLE: desktopPath } as NodeJS.ProcessEnv,
      execPath: desktopPath,
      versions: {} as NodeJS.ProcessVersions,
      ipc: true,
      exists: () => true,
      ...elevationDeps,
    },
  );
}

describe("describeElevation", () => {
  it("recognizes the desktop boot marker and offers an exact command", () => {
    const status = describeElevation(input());
    expect(status).toMatchObject({
      mode: "desktop",
      appPath: desktopPath,
      processName: "DeepSeek Harness",
      canRelaunch: true,
    });
    expect(status.command).toContain("Start-Process -FilePath");
    expect(status.command).toContain("DeepSeek Harness.exe");
    expect(status.command).toContain("-Verb RunAs");
  });

  it("falls back to Electron's IPC-attached executable when the marker is absent", () => {
    // The primary desktop child is spawned without DSH_DESKTOP_NODE_EXECUTABLE;
    // it is IPC-attached and still exposes its executable and version.
    const status = describeElevation(
      input({
        env: {} as NodeJS.ProcessEnv,
        versions: { electron: "44.11.5" } as NodeJS.ProcessVersions,
        ipc: true,
      }),
    );
    expect(status.mode).toBe("desktop");
    expect(status.appPath).toBe(desktopPath);
    expect(status.canRelaunch).toBe(true);
  });

  it("does not treat a plain dsh.cmd launch through Electron as a desktop host", () => {
    // `dsh.cmd` sets ELECTRON_RUN_AS_NODE but inherits stdio; there is no IPC.
    const status = describeElevation(
      input({
        env: {} as NodeJS.ProcessEnv,
        versions: { electron: "44.11.5" } as NodeJS.ProcessVersions,
        ipc: false,
      }),
    );
    expect(status).toMatchObject({ mode: "cli", canRelaunch: false, reason: "not-desktop" });
  });

  it("keeps CLI and non-Windows hosts on manual guidance", () => {
    expect(
      describeElevation(
        input({
          env: {} as NodeJS.ProcessEnv,
          versions: {} as NodeJS.ProcessVersions,
          ipc: false,
        }),
      ),
    ).toMatchObject({ mode: "cli", canRelaunch: false, reason: "not-desktop" });
    expect(
      describeElevation(input({ platform: "linux", env: {}, execPath: "/usr/bin/dsh" })),
    ).toMatchObject({ mode: "unsupported", canRelaunch: false, reason: "not-windows" });
  });

  it("does not offer a command for generic runtimes, missing files, or an elevated host", () => {
    const generic = describeElevation(
      input({
        env: { DSH_DESKTOP_NODE_EXECUTABLE: "C:\\Electron\\electron.exe" } as NodeJS.ProcessEnv,
      }),
    );
    expect(generic).toMatchObject({
      mode: "desktop",
      canRelaunch: false,
      reason: "generic-process",
    });
    expect(generic.command).toBeUndefined();
    const missing = describeElevation(input({ exists: () => false }));
    expect(missing).toMatchObject({ canRelaunch: false, reason: "missing-executable" });
    expect(missing.command).toBeUndefined();
    const elevated = describeElevation(input({ elevated: true }));
    expect(elevated).toMatchObject({ canRelaunch: false, reason: "already-elevated" });
    expect(elevated.command).toBeUndefined();
  });

  it("quotes a path containing an apostrophe for PowerShell", () => {
    const status = describeElevation(
      input({
        env: { DSH_DESKTOP_NODE_EXECUTABLE: "C:\\It's here\\DSH's App.exe" } as NodeJS.ProcessEnv,
      }),
    );
    expect(status.command).toContain("'C:\\It''s here\\DSH''s App.exe'");
  });
});

describe("EnvSystemService.elevation", () => {
  it("reports the desktop mode without touching elevation state", async () => {
    const envSystem = service(false);
    await expect(envSystem.elevation()).resolves.toMatchObject({
      mode: "desktop",
      elevated: false,
      canRelaunch: true,
    });
  });

  it("reports an elevated host as already satisfied", async () => {
    await expect(service(true).elevation()).resolves.toMatchObject({
      mode: "desktop",
      elevated: true,
      canRelaunch: false,
      reason: "already-elevated",
    });
  });

  it("falls back to the CLI mode when no desktop marker exists", async () => {
    const envSystem = service(false, {
      env: {} as NodeJS.ProcessEnv,
      versions: {} as NodeJS.ProcessVersions,
      ipc: false,
    });
    await expect(envSystem.elevation()).resolves.toMatchObject({
      mode: "cli",
      canRelaunch: false,
    });
  });
});
