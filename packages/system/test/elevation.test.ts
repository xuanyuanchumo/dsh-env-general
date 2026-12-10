import { describe, expect, it, vi } from "vitest";
import { isElevatedWindows } from "../src/windows.js";

describe("Windows elevation probe", () => {
  it("reports an elevated token", async () => {
    const probe = vi.fn(async () => ({ stdout: "True\r\n" }));
    await expect(isElevatedWindows(probe)).resolves.toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("reports a non-elevated token", async () => {
    await expect(isElevatedWindows(async () => ({ stdout: "False\r\n" }))).resolves.toBe(false);
  });

  it("fails closed when the probe cannot run", async () => {
    await expect(
      isElevatedWindows(async () => {
        throw new Error("powershell unavailable");
      }),
    ).resolves.toBe(false);
  });

  it("runs the real probe without throwing", async () => {
    await expect(isElevatedWindows()).resolves.toBeTypeOf("boolean");
  });
});
