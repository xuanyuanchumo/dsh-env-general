import { describe, expect, it } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { buildOverview, createRoutes, invokeTool, type ToolFace } from "../src/index.js";
import { apiUrl, sessionIdFromBase } from "../src/client/api.js";
import { runtimeUseArgs } from "../src/client/runtime-use.js";
const calls: Array<{ name: string; args: unknown }> = [];
let jobWarning: string | undefined;

const tools = {
  get(name: string): ToolFace | undefined {
    if (name === "env_list") {
      return {
        execute: async (args) => {
          calls.push({ name: "env_list", args });
          const scope = (args as { scope: string }).scope;
          return {
            scope,
            revision: 3,
            entries:
              scope === "project"
                ? [{ key: "FOO", value: "bar", kind: "string", masked: false }]
                : [],
            truncated: false,
          };
        },
      };
    }
    if (name === "runtime_list") {
      return {
        execute: async () => ({
          runtimes: [{ id: "node", adapter: "nvm", selected: true }],
        }),
      };
    }
    if (name === "runtime_select") {
      return { execute: async () => ({ selected: ["node"], runtimes: [] }) };
    }
    if (name === "env_rollback") {
      return {
        execute: async (args) => {
          calls.push({ name: "env_rollback", args });
          return { snapshots: [{ ref: "snap-1", scope: "project" }] };
        },
      };
    }
    if (name === "env_diagnose") {
      return {
        execute: async () => ({ diagnostics: [{ code: "PATH_DUP", severity: "warning" }] }),
      };
    }
    if (name === "env_journal") {
      return {
        execute: async () => ({
          records: [{ seq: 1, op: "apply", scope: "project", keys: ["A", 42, "B"] }],
          total: 1,
        }),
      };
    }
    if (name === "runtime_job") {
      return { execute: async () => ({ jobs: [], warning: jobWarning }) };
    }
    if (name === "env_project") {
      return {
        execute: async (args: any) =>
          args?.action === "current"
            ? {
                active: {
                  scope: "project:demo",
                  file: "D:/work/demo/.dshenv.toml",
                  cwd: "D:/work/demo",
                  activatedAt: "2026-12-09T00:00:00.000Z",
                },
                project: { id: "project:demo", origin: "D:/work/demo" },
                file: {
                  file: "D:/work/demo/.dshenv.toml",
                  root: "D:/work/demo",
                  name: "demo",
                  globs: ["packages/**"],
                  env: { FOO: "bar" },
                },
              }
            : {
                projects: [{ id: "project:demo", origin: "D:/work/demo", globs: ["packages/**"] }],
              },
      };
    }
    if (name === "runtime_set_root") {
      return {
        execute: async (args) => {
          calls.push({ name, args });
          return { runtime: { id: "node", installRoots: ["D:/tools"] } };
        },
      };
    }
    if (name === "runtime_import") {
      return {
        execute: async (args) => {
          calls.push({ name, args });
          return { pins: [{ runtimeId: "node", requested: "20.11.1" }] };
        },
      };
    }
    if (name === "env_set") {
      return {
        execute: async (args) => {
          calls.push({ name, args });
          return { planId: "plan-1", diff: [{ key: "FOO", action: "add", after: "bar" }] };
        },
      };
    }
    return undefined;
  },
};

const ctx = { tools } as unknown as Context;
const config = { enabled: true, maxBodyBytes: 262_144, timeoutMs: 60_000 };

describe("client host bridge", () => {
  it("exposes only the panel routes", () => {
    expect(createRoutes(ctx, config).map((route) => route.path)).toEqual([
      "/api/dsh-env/health",
      "/api/dsh-env/machine",
      "/api/dsh-env/overview",
      "/api/dsh-env/paths",
      "/api/dsh-env/os",
      "/api/dsh-env/tool",
      "/api/dsh-env/changes",
      "/api/dsh-env/events",
      "/api/dsh-env/conflict",
    ]);
  });

  it("resolves API paths against the origin, not the current route", () => {
    expect(apiUrl("api/dsh-env/overview", "http://127.0.0.1:3080/session/abc")).toBe(
      "http://127.0.0.1:3080/api/dsh-env/overview",
    );
    expect(apiUrl("/api/dsh-env/health", "http://127.0.0.1:3080/")).toBe(
      "http://127.0.0.1:3080/api/dsh-env/health",
    );
  });

  it("reads the session marker from a session route and ignores other pages", () => {
    expect(sessionIdFromBase("http://127.0.0.1:3080/session/ses-1")).toBe("ses-1");
    expect(sessionIdFromBase("http://127.0.0.1:3080/session/a%20b/")).toBe("a b");
    expect(sessionIdFromBase("http://127.0.0.1:3080/session/")).toBeUndefined();
    expect(sessionIdFromBase("dsh-app://app/")).toBeUndefined();
    expect(sessionIdFromBase("not a url")).toBeUndefined();
    expect(sessionIdFromBase(`http://127.0.0.1:3080/session/${"x".repeat(129)}`)).toBeUndefined();
  });

  it("rejects tools outside the allowlist", async () => {
    await expect(invokeTool(tools, "exec_shell", {})).rejects.toThrow("not exposed");
    await expect(invokeTool(tools, "env_missing", {})).rejects.toThrow("not exposed");
  });

  it("forwards allowed tool arguments unchanged", async () => {
    const result = await invokeTool(tools, "env_set", { scope: "project", key: "FOO" });
    expect(result).toMatchObject({ planId: "plan-1" });
    expect(calls.at(-1)).toMatchObject({ name: "env_set", args: { scope: "project" } });
    // A confirmed panel switch must opt out of runtime_use's agent-facing dry run.
    expect(runtimeUseArgs("node", "24.11.0", "user", true)).toEqual({
      runtimeId: "node",
      version: "24.11.0",
      scope: "user",
      force: true,
      dryRun: false,
    });
  });

  it("forwards runtime_set_root so the install-root dialog works", async () => {
    const result = await invokeTool(tools, "runtime_set_root", {
      runtimeId: "node",
      action: "add",
      root: "D:/tools",
    });
    expect(result).toMatchObject({ runtime: { id: "node" } });
    expect(calls.at(-1)).toMatchObject({
      name: "runtime_set_root",
      args: { runtimeId: "node", action: "add" },
    });
  });

  it("forwards runtime_import so the project version dialog works", async () => {
    const result = await invokeTool(tools, "runtime_import", { cwd: "D:/work/demo" });
    expect(result).toMatchObject({ pins: [{ runtimeId: "node" }] });
    expect(calls.at(-1)).toMatchObject({
      name: "runtime_import",
      args: { cwd: "D:/work/demo" },
    });
  });

  it("surfaces a job-history persistence warning in overview warnings", async () => {
    jobWarning = "job history not saved: disk full";
    try {
      const overview = await buildOverview(tools, "project");
      expect(overview.warnings).toContain("job history not saved: disk full");
    } finally {
      jobWarning = undefined;
    }
  });

  it("lists snapshots across every scope so the tab can filter locally", async () => {
    await buildOverview(tools, "project");
    const call = calls.find((entry) => entry.name === "env_rollback");
    expect(call?.args).toEqual({});
  });

  it("builds a six-scope overview from registered tools", async () => {
    const overview = await buildOverview(tools, "project");
    expect(overview.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(overview.selectedScope).toBe("project");
    expect((overview.scopes as unknown[]).length).toBe(6);
    expect(overview.entries).toEqual([{ key: "FOO", value: "bar", kind: "string", masked: false }]);
    expect(overview.effective).toEqual([]);
    expect(overview.runtimes).toEqual([{ id: "node", adapter: "nvm", selected: true }]);
    expect(overview.snapshots).toEqual([{ ref: "snap-1", scope: "project" }]);
    expect(overview.journal).toEqual([
      { seq: 1, op: "apply", scope: "project", keys: ["A", "B"], keyCount: 2 },
    ]);
    expect(overview.journalTotal).toBe(1);
    expect(overview.projects).toEqual([
      { id: "project:demo", origin: "D:/work/demo", globs: ["packages/**"] },
    ]);
    expect(overview.activeProject).toMatchObject({
      scope: "project:demo",
      file: "D:/work/demo/.dshenv.toml",
    });
    expect(overview.projectFile).toMatchObject({
      name: "demo",
      env: { FOO: "bar" },
    });
    expect(overview.warnings).toEqual([]);
    const projectList = calls
      .filter((call) => call.name === "env_list")
      .findLast((call) => (call.args as { scope?: string }).scope === "project");
    expect((projectList?.args as { limit?: number } | undefined)?.limit).toBe(2000);
  });

  it("pages the selected entries and omits the effective payload on request", async () => {
    const overview = await buildOverview(tools, "project", undefined, {
      entriesOffset: 0,
      entriesLimit: 0,
      includeEffective: false,
    });
    expect(overview.entries).toEqual([]);
    expect(overview.entriesOffset).toBe(0);
    expect(overview.entriesLimit).toBe(0);
    expect(overview.entriesTotal).toBe(1);
    expect(overview.entriesCap).toBe(1);
    expect(overview.effective).toBeUndefined();
    expect(overview.effectiveTotal).toBe(0);
  });

  it("caps oversized page requests instead of trusting the query string", async () => {
    const overview = await buildOverview(tools, "project", undefined, {
      entriesOffset: -3,
      entriesLimit: 99_999,
      effectiveOffset: -1,
      effectiveLimit: 99_999,
    });
    expect(overview.entriesOffset).toBe(0);
    expect(overview.entriesLimit).toBe(2_000);
    expect(overview.effectiveOffset).toBe(0);
    expect(overview.effectiveLimit).toBe(2_000);
  });

  it("counts summary scopes through the core fast path", async () => {
    const counted: string[] = [];
    const core = {
      count: async (scope: string) => {
        counted.push(scope);
        return { scope, revision: 4, total: scope === "user" ? 3 : 0 };
      },
      listScopes: async () => [],
    };
    const before = calls.filter((call) => call.name === "env_list").length;
    const overview = await buildOverview(tools, "user", core, { mode: "summary" });
    expect(calls.filter((call) => call.name === "env_list").length).toBe(before);
    expect(counted).toEqual(["sys", "user", "dshGlobal", "profile", "session", "project"]);
    expect(
      (overview.scopes as Array<{ id: string; count: number }>).find((row) => row.id === "user")
        ?.count,
    ).toBe(3);
  });

  it("adds a merged effective view without leaking secrets", async () => {
    const core = {
      async resolve() {
        return {
          values: {
            FOO: { value: "bar", kind: "string", secret: false, sources: ["user", "project"] },
            TOKEN: { value: "plain-text", kind: "secret", secret: true, sources: ["user"] },
            API_TOKEN: {
              value: "DSH_ENV_PROJECT_API_TOKEN",
              kind: "ref",
              secret: true,
              sources: ["project"],
            },
          },
        };
      },
    };
    const overview = await buildOverview(tools, "project", core);
    expect(overview.effectiveCount).toBe(3);
    expect(overview.effective).toEqual([
      {
        key: "API_TOKEN",
        value: "****",
        kind: "ref",
        secret: true,
        masked: true,
        sources: ["project"],
        owned: false,
        ref: true,
      },
      {
        key: "FOO",
        value: "bar",
        kind: "string",
        secret: false,
        masked: false,
        sources: ["user", "project"],
        owned: true,
        ref: false,
      },
      {
        key: "TOKEN",
        value: "****",
        kind: "secret",
        secret: true,
        masked: true,
        sources: ["user"],
        owned: false,
        ref: false,
      },
    ]);
  });
});
