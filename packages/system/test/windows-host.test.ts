import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execFile: vi.fn() }));

vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));

import { EnvError, ErrorCode } from "dsh-env-core";
import { writeWindowsWithBroadcast } from "../src/index.js";
import { broadcastWindowsEnvironment, isElevatedWindows, readWindows } from "../src/windows.js";

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function reply(stdout: string): void {
  mocks.execFile.mockImplementation(
    (
      _file: string,
      _args: readonly string[],
      _options: unknown,
      callback: (error: Error | null, result: { stdout: string; stderr: string }) => void,
    ) => callback(null, { stdout, stderr: "" }),
  );
}

function fail(error: Error): void {
  mocks.execFile.mockImplementation(
    (
      _file: string,
      _args: readonly string[],
      _options: unknown,
      callback: (error: Error) => void,
    ) => callback(error),
  );
}

describe("Windows host bridge", () => {
  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    mocks.execFile.mockReset();
  });

  afterAll(() => {
    if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
  });

  it("queries the registry through the default reg.exe runner", async () => {
    reply("HKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\bin\r\n");
    await expect(readWindows("user")).resolves.toEqual({ Path: "C:\\bin" });
    expect(mocks.execFile).toHaveBeenCalledWith(
      "reg.exe",
      ["query", "HKCU\\Environment"],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    );
  });

  it("classifies an access-denied registry failure as elevation required", async () => {
    fail(Object.assign(new Error("Access is denied"), { stderr: "Access is denied." }));
    await expect(readWindows("sys")).rejects.toMatchObject({
      code: ErrorCode.elevationRequired,
    });
  });

  it("reads the default elevation probe instead of assuming a token", async () => {
    reply("True\r\n");
    await expect(isElevatedWindows()).resolves.toBe(true);
    expect(mocks.execFile).toHaveBeenCalledWith(
      expect.stringMatching(/powershell\.exe$/u),
      expect.arrayContaining(["-NoProfile", "-NonInteractive"]),
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    );
  });

  it("broadcasts without leaking secret-looking environment values", async () => {
    process.env.DSH_TEST_API_TOKEN = "do-not-leak";
    try {
      reply("");
      await broadcastWindowsEnvironment("Environment");
      const call = mocks.execFile.mock.calls.at(-1) as unknown[];
      const options = call[2] as { env: NodeJS.ProcessEnv };
      expect(options.env.DSH_TEST_API_TOKEN).toBeUndefined();
      expect(options.env.DSH_ENV_BROADCAST_CHANNEL).toBe("Environment");
    } finally {
      delete process.env.DSH_TEST_API_TOKEN;
    }
  });

  it("maps a missing registry binary to a provider failure", async () => {
    fail(new EnvError(ErrorCode.providerFailed, "spawn reg.exe ENOENT"));
    await expect(readWindows("user")).rejects.toMatchObject({ code: ErrorCode.providerFailed });
  });

  it("mounts the broadcast-enabled write adapter without changing values", async () => {
    reply("HKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\bin\r\n");
    await expect(
      writeWindowsWithBroadcast("user", { set: {}, unset: [] }),
    ).resolves.toBeUndefined();
    expect(mocks.execFile).toHaveBeenCalledTimes(1);
  });
});
