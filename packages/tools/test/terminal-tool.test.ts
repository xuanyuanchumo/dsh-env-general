import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { PATH_INJECTION_BOUNDARY } from "../src/shell-env.js";
import { envTools, type EnvToolOptions } from "../src/env-tools.js";

const options: EnvToolOptions = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
  shellEnvContribution: true,
};
describe("env_terminal tool", () => {
  const exec = {} as never;

  it("reports fallback terminal state and PATH boundary when no system service exists", async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!({}, exec)) as {
      action: string;
      terminal: { error?: string; shells: unknown[] };
      hostShell: { shellEnv: { reason?: string }; pathInjection: { allowed: boolean } };
    };
    expect(out.action).toBe("read");
    expect(out.terminal.error).toBe("terminal_service_unavailable");
    expect(out.terminal.shells).toEqual([]);
    expect(out.hostShell.shellEnv.reason).toBe("host_unavailable");
    expect(out.hostShell.pathInjection.allowed).toBe(false);
    expect((out.hostShell as { launchEnvironment?: unknown }).launchEnvironment).toEqual({
      available: false,
      reason: "host_unavailable",
      keys: [],
    });
  });

  it("reports launch environment provenance without leaking values", async () => {
    const secret = "TOP-SECRET-LAUNCH-VALUE";
    const entries: Record<
      string,
      { value: string; source: "process" | "project-env" | "user-env"; path?: string }
    > = {
      DSH_HOME: { value: secret, source: "process" },
      PATH: { value: secret, source: "project-env", path: "/repo/.env" },
      DSH_ENV_NVM_BIN: { value: secret, source: "user-env", path: "/home/u/.dsh/.env" },
      SSH_CONNECTION: { value: "10.0.0.1 1234 10.0.0.2 22", source: "process" },
    };
    const launch = {
      get: (name: string) => entries[name.toUpperCase()],
      getFrom: (name: string, sources: readonly string[]) => {
        const entry = entries[name.toUpperCase()];
        return entry && sources.includes(entry.source) ? entry : undefined;
      },
    };
    const ctx = {
      get: (name: string) => (name === "launchEnvironment" ? launch : undefined),
    } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!({ action: "read" }, exec)) as {
      hostShell: {
        launchEnvironment: {
          available: boolean;
          ssh?: boolean;
          keys: Array<{ key: string; found: boolean; source?: string; path?: string }>;
        };
      };
    };
    expect(out.hostShell.launchEnvironment.available).toBe(true);
    expect(out.hostShell.launchEnvironment.ssh).toBe(true);
    const byKey = new Map(
      out.hostShell.launchEnvironment.keys.map((row) => [row.key, row] as const),
    );
    expect(byKey.get("DSH_HOME")).toEqual({ key: "DSH_HOME", found: true, source: "process" });
    expect(byKey.get("PATH")).toEqual({
      key: "PATH",
      found: true,
      source: "project-env",
      path: "/repo/.env",
    });
    expect(byKey.get("DSH_ENV_NVM_BIN")).toEqual({
      key: "DSH_ENV_NVM_BIN",
      found: true,
      source: "user-env",
      path: "/home/u/.dsh/.env",
    });
    expect(byKey.has("DSH_ENV_RUSTUP_BIN")).toBe(true);
    expect(JSON.stringify(out)).not.toContain(secret);
  });

  it("reads live terminal and contributor reports through injected services", async () => {
    const terminal = {
      platform: "win32",
      shells: [],
      profiles: [],
      sampling: { enabled: true, mode: "clean", capable: false },
      capabilities: { platform: "win32", reads: ["user", "shell"], writes: ["user"] },
      profileWritable: false,
    };
    const system = { terminalInfo: vi.fn(async () => terminal) };
    const shellEnv = {
      refresh: vi.fn(async () => undefined),
      report: vi.fn(() => ({
        available: true,
        registered: true,
        enabled: true,
        contributor: "dsh-env-general",
        namespace: "DSH_*",
        declared: [],
        values: { DSH_NODE_HOME: "/node" },
        pathInjection: PATH_INJECTION_BOUNDARY,
      })),
    };
    const ctx = {
      get: (name: string) => (name === "envSystem" ? system : undefined),
    } as unknown as Context;
    const tool = envTools(ctx, options, shellEnv as never).find(
      (row) => row.name === "env_terminal",
    )!;
    const out = (await tool.execute!({ action: "read" }, exec)) as {
      terminal: unknown;
      hostShell: { shellEnv: { values: Record<string, string> } };
    };
    expect(out.terminal).toEqual(terminal);
    expect(out.hostShell.shellEnv.values).toEqual({ DSH_NODE_HOME: "/node" });
    expect(shellEnv.refresh).toHaveBeenCalled();
  });

  it("samples only through the system service and surfaces its summary", async () => {
    const sample = vi.fn(async () => ({
      sampled: true,
      mode: "clean",
      shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      count: 3,
      truncated: false,
      pathSegments: 4,
    }));
    const system = { sampleTerminal: sample };
    const ctx = {
      get: (name: string) => (name === "envSystem" ? system : undefined),
    } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!({ action: "sample" }, exec)) as {
      action: string;
      sampled: boolean;
      hint: string;
    };
    expect(out).toMatchObject({ action: "sample", sampled: true });
    expect(out.hint).toMatch(/Raw sampled values are not returned/u);
    await expect(
      envTools({ get: () => undefined } as unknown as Context, options).find(
        (row) => row.name === "env_terminal",
      )!.execute!({ action: "sample" }, exec),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
  });

  it("validates configure requests before touching services", async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    await expect(tool.execute!({ action: "nope" }, exec)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(tool.execute!({ action: "configure" }, exec)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(
      tool.execute!(
        { action: "configure", samplingEnabled: true, samplingMode: "interactive" },
        exec,
      ),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("combines sampling and contributor writes with structured outcomes", async () => {
    const mutate = vi.fn(async () => undefined);
    const configureSampling = vi.fn(async () => ({
      updated: true,
      namespace: "dsh-env-system",
      reason: "revision_refreshed",
    }));
    const terminal = {
      platform: "linux",
      shells: [],
      profiles: [],
      sampling: { enabled: true, mode: "login", capable: true, shell: "/bin/bash" },
      capabilities: { platform: "linux", reads: ["user", "shell"], writes: ["user"] },
      profileWritable: true,
    };
    const system = {
      configureSampling,
      terminalInfo: vi.fn(async () => terminal),
    };
    const shellEnv = {
      refresh: vi.fn(async () => undefined),
      report: vi.fn(() => ({
        available: true,
        registered: true,
        enabled: false,
        contributor: "dsh-env-general",
        namespace: "DSH_*",
        declared: [],
        values: {},
        pathInjection: PATH_INJECTION_BOUNDARY,
      })),
    };
    const ctx = {
      fiber: { entry: { id: "dsh-env-tools" } },
      get: (name: string) => {
        if (name === "envSystem") return system;
        if (name === "settings") {
          return {
            describe: () => [{ ns: "dsh-env-tools", revision: 3 }],
            mutate,
          };
        }
        return undefined;
      },
    } as unknown as Context;
    const tool = envTools(ctx, options, shellEnv as never).find(
      (row) => row.name === "env_terminal",
    )!;
    const out = (await tool.execute!(
      {
        action: "configure",
        samplingEnabled: true,
        samplingMode: "login",
        shellEnvContribution: false,
      },
      exec,
    )) as {
      action: string;
      updated: boolean;
      results: Array<{ field: string; updated: boolean; reason?: string }>;
      sampling: { enabled: boolean; mode: string; capable: boolean };
      shellEnv: { enabled: boolean };
    };
    expect(configureSampling).toHaveBeenCalledWith({ enabled: true, mode: "login" });
    expect(mutate).toHaveBeenCalledWith(
      "dsh-env-tools",
      [{ op: "set", path: ["shellEnvContribution"], value: false }],
      3,
    );
    expect(out).toMatchObject({
      action: "configure",
      updated: true,
      sampling: { enabled: true, mode: "login", capable: true },
      shellEnv: { enabled: false },
    });
    expect(out.results.map((row) => [row.field, row.updated])).toEqual([
      ["sampling", true],
      ["shellEnvContribution", true],
    ]);
    expect(shellEnv.refresh).toHaveBeenCalled();
  });

  it("reports host_service_unavailable when configuration services are missing", async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!(
      { action: "configure", samplingEnabled: true, shellEnvContribution: true },
      exec,
    )) as {
      updated: boolean;
      results: Array<{ field: string; updated: boolean; reason?: string }>;
    };
    expect(out.updated).toBe(false);
    expect(out.results).toEqual([
      { field: "sampling", updated: false, reason: "host_service_unavailable" },
      { field: "shellEnvContribution", updated: false, reason: "host_service_unavailable" },
    ]);
  });
});
