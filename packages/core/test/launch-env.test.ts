import { describe, expect, it } from "vitest";
import { describeLaunchEnvironment, type LaunchEnvironmentSource } from "../src/launch-env.js";

type Entry = { value: string; source: LaunchEnvironmentSource; path?: string };

function snapshot(entries: Record<string, Entry>) {
  const getFrom = (name: string, sources: readonly LaunchEnvironmentSource[]) => {
    const entry = entries[name.toUpperCase()];
    return entry && sources.includes(entry.source) ? entry : undefined;
  };
  return {
    get(name: string) {
      const entry = entries[name.toUpperCase()];
      return entry ?? undefined;
    },
    getFrom,
  };
}

describe("launch environment provenance (R28)", () => {
  it("reports unavailable when the host slot is absent, throwing or malformed", () => {
    expect(describeLaunchEnvironment({}, ["PATH"])).toEqual({
      available: false,
      reason: "host_unavailable",
      keys: [],
    });
    expect(
      describeLaunchEnvironment(
        {
          get() {
            throw new Error("service offline");
          },
        },
        ["PATH"],
      ),
    ).toEqual({ available: false, reason: "host_unavailable", keys: [] });
    expect(describeLaunchEnvironment({ get: () => (name: string) => name }, ["PATH"])).toEqual({
      available: false,
      reason: "invalid_snapshot",
      keys: [],
    });
  });

  it("resolves layers and paths without ever returning values", () => {
    const secret = "TOP-SECRET-VALUE";
    const view = describeLaunchEnvironment(
      {
        get: () => ({
          get: () => undefined,
          getFrom: snapshot({
            DSH_HOME: { value: secret, source: "process" },
            PATH: { value: secret, source: "project-env", path: "/repo/.env" },
            DSH_ENV_NVM_BIN: { value: secret, source: "user-env", path: "/home/u/.dsh/.env" },
            EMPTY: { value: "", source: "process" },
          }).getFrom,
        }),
      },
      ["DSH_HOME", "PATH", "DSH_ENV_NVM_BIN", "EMPTY", "MISSING"],
    );
    expect(view).toEqual({
      available: true,
      ssh: false,
      keys: [
        { key: "DSH_HOME", found: true, source: "process" },
        { key: "PATH", found: true, source: "project-env", path: "/repo/.env" },
        { key: "DSH_ENV_NVM_BIN", found: true, source: "user-env", path: "/home/u/.dsh/.env" },
        { key: "EMPTY", found: true, source: "process" },
        { key: "MISSING", found: false },
      ],
    });
    expect(JSON.stringify(view)).not.toContain(secret);
  });

  it("detects SSH launch only from process-layer SSH keys", () => {
    const viaConnection = describeLaunchEnvironment(
      {
        launchEnvironment: snapshot({
          SSH_CONNECTION: { value: "1 2 3 4", source: "process" },
        }),
      },
      ["PATH"],
    );
    expect(viaConnection.ssh).toBe(true);
    const viaTty = describeLaunchEnvironment(
      {
        launchEnvironment: snapshot({
          SSH_TTY: { value: "/dev/pts/1", source: "process" },
        }),
      },
      ["PATH"],
    );
    expect(viaTty.ssh).toBe(true);
    const ignored = describeLaunchEnvironment(
      {
        launchEnvironment: snapshot({
          SSH_CONNECTION: { value: "1 2 3 4", source: "project-env", path: "/repo/.env" },
        }),
      },
      ["PATH"],
    );
    expect(ignored.ssh).toBe(false);
  });

  it("deduplicates case-insensitively on Windows, skips invalid keys and honors the cap", () => {
    const keys = [
      "Path",
      "PATH",
      "bad-key",
      "ok",
      ...Array.from({ length: 40 }, (_, index) => `K${index}`),
    ];
    const snapshotFace = {
      getFrom: () => undefined,
    };
    const windows = describeLaunchEnvironment({ launchEnvironment: snapshotFace }, keys, {
      platform: "win32",
    });
    expect(windows.keys[0]).toEqual({ key: "Path", found: false });
    expect(windows.keys[1]).toEqual({ key: "ok", found: false });
    expect(windows.keys).toHaveLength(32);
    expect(windows.keys.some((row) => row.key === "PATH")).toBe(false);
    const posix = describeLaunchEnvironment({ launchEnvironment: snapshotFace }, ["Path", "PATH"], {
      platform: "linux",
    });
    expect(posix.keys.map((row) => row.key)).toEqual(["Path", "PATH"]);
  });

  it("isolates per-key lookup failures and uses get when getFrom is absent", () => {
    const failed = describeLaunchEnvironment(
      {
        launchEnvironment: {
          getFrom(name: string) {
            if (name === "BAD") throw new Error("lookup failed");
            if (name === "GOOD") return { value: "/x", source: "process" };
            return undefined;
          },
        },
      },
      ["BAD", "GOOD"],
    );
    expect(failed).toEqual({
      available: true,
      ssh: false,
      keys: [
        { key: "BAD", found: false, reason: "lookup_failed" },
        { key: "GOOD", found: true, source: "process" },
      ],
    });
    const getOnly = describeLaunchEnvironment(
      {
        launchEnvironment: {
          get: (name: string) => ({ value: "/x", source: "process", name }),
        },
      },
      ["PATH"],
    );
    expect(getOnly).toEqual({
      available: true,
      keys: [{ key: "PATH", found: true, source: "process" }],
    });
    const thrownSsh = describeLaunchEnvironment(
      {
        launchEnvironment: {
          getFrom(name: string) {
            if (name.startsWith("SSH_")) throw new Error("ssh lookup failed");
            return undefined;
          },
        },
      },
      ["PATH"],
    );
    expect(thrownSsh).toEqual({
      available: true,
      keys: [{ key: "PATH", found: false }],
    });
  });
});
