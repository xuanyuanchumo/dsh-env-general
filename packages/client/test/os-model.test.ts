import { describe, expect, it } from "vitest";
import { envOsCardModel, osDomainLabel, osScanPending } from "../src/client/os-model.js";

function result(payload: unknown, block: Record<string, unknown> = {}) {
  return {
    phase: "result",
    block: {
      kind: "tool-result",
      name: "env_os",
      content: [{ type: "text", text: JSON.stringify(payload) }],
      isError: false,
      ...block,
    },
  };
}

describe("env_os tool card model", () => {
  it("labels every OS domain", () => {
    expect(osDomainLabel("process")).toBe("进程");
    expect(osDomainLabel("user")).toBe("用户");
    expect(osDomainLabel("sys")).toBe("系统");
    expect(osDomainLabel("volatile")).toBe("会话");
    expect(osDomainLabel("shell")).toBe("Shell");
    expect(osDomainLabel("future")).toBe("future");
    expect(osDomainLabel("")).toBe("域");
  });

  it("projects a read result without exposing values", () => {
    const model = envOsCardModel(
      result({
        platform: "win32",
        scope: "user",
        domains: [
          { id: "user", available: true, writable: true, count: 3, source: "HKCU" },
          { id: "sys", available: false, count: 0, reason: "denied" },
        ],
        summary: { same: 1, differs: 2, "os-only": 3, "plugin-only": 4 },
        osDuplicates: ["Path", "PATH"],
        rows: [{ key: "API_TOKEN", os: { value: "super-secret" } }],
        scan: {
          state: "ready",
          finishedAt: "2026-12-13T00:00:00.000Z",
          stale: false,
          refreshing: false,
          available: 2,
          total: 3,
          entries: 10,
        },
      }),
    );

    expect(model).toMatchObject({
      phase: "result",
      action: "read",
      scope: "user",
      platform: "win32",
      counts: {
        values: 3,
        domains: 2,
        available: 1,
        same: 1,
        differs: 2,
        osOnly: 3,
        pluginOnly: 4,
        duplicates: 2,
      },
      scan: { state: "ready", available: 2, total: 3, entries: 10 },
      malformed: false,
      error: "",
    });
    expect(JSON.stringify(model)).not.toContain("secret");
  });

  it("recognizes a dry-run import plan from the paired call", () => {
    const model = envOsCardModel(
      result(
        {
          scope: "project",
          planId: "plan-1",
          diff: [{ key: "A" }, { key: "B" }],
          summary: { "os-only": 2 },
        },
        { call: { name: "env_os", argsRaw: '{"action":"import","scope":"project"}' } },
      ),
    );

    expect(model.action).toBe("import");
    expect(model.scope).toBe("project");
    expect(model.planId).toBe("plan-1");
    expect(model.counts.changes).toBe(2);
    expect(model.counts.applied).toBe(0);
  });

  it("recognizes an applied import result", () => {
    const model = envOsCardModel(
      result({
        scope: "user",
        applied: 4,
        diff: [{ key: "A" }, { key: "B" }, { key: "C" }, { key: "D" }],
      }),
    );

    expect(model.action).toBe("import");
    expect(model.counts.applied).toBe(4);
    expect(model.counts.changes).toBe(4);
    expect(model.planId).toBe("");
  });

  it("reads the action from start-stage arguments", () => {
    const model = envOsCardModel({
      phase: "start",
      block: {
        phase: "start",
        name: "env_os",
        argsRaw: '{"action":"import","scope":"user"}',
      },
    });

    expect(model.phase).toBe("start");
    expect(model.action).toBe("import");
    expect(model.scope).toBe("user");
    expect(model.malformed).toBe(false);
  });

  it("prefers the host's lazy argument reader and tolerates reader errors", () => {
    const lazy = envOsCardModel({
      phase: "start",
      block: {
        phase: "start",
        name: "env_os",
        args: {
          text: (key: string) =>
            key === "action" ? "import" : key === "scope" ? "project" : undefined,
        },
      },
    });
    expect(lazy.action).toBe("import");
    expect(lazy.scope).toBe("project");

    const throwing = envOsCardModel({
      phase: "start",
      block: {
        phase: "start",
        name: "env_os",
        argsRaw: '{"action":"import","scope":"user"}',
        args: {
          text: () => {
            throw new Error("partial reader failed");
          },
        },
      },
    });
    expect(throwing.action).toBe("import");
    expect(throwing.scope).toBe("user");
  });

  it("renders a preparing stage without inventing a result", () => {
    const model = envOsCardModel({
      phase: "preparing",
      block: { phase: "preparing", name: "env_os" },
    });

    expect(model.phase).toBe("preparing");
    expect(model.action).toBe("read");
    expect(model.malformed).toBe(false);
    expect(model.counts.values).toBe(0);
  });

  it("marks unrecognized result text as malformed and keeps it for fallback", () => {
    const model = envOsCardModel({
      phase: "result",
      block: {
        kind: "tool-result",
        name: "env_os",
        content: [{ type: "text", text: "not-json" }],
        isError: false,
      },
    });

    expect(model.malformed).toBe(true);
    expect(model.raw).toBe("not-json");
    expect(model.error).toBe("");

    const emptyObject = envOsCardModel({
      phase: "result",
      block: {
        kind: "tool-result",
        name: "env_os",
        content: [{ type: "text", text: "{}" }],
        isError: false,
      },
    });
    expect(emptyObject.malformed).toBe(true);
    expect(emptyObject.raw).toBe("{}");
  });

  it("surfaces a structured error without parsing its payload", () => {
    const model = envOsCardModel({
      phase: "result",
      block: {
        kind: "tool-result",
        name: "env_os",
        content: [{ type: "text", text: "failed" }],
        isError: true,
        error: { name: "EnvError", code: "E_PROVIDER", reason: "registry unavailable" },
      },
    });

    expect(model.error).toBe("registry unavailable");
    expect(model.malformed).toBe(false);
  });

  it("falls back through code and the first raw line", () => {
    const byCode = envOsCardModel({
      phase: "result",
      block: {
        kind: "tool-result",
        name: "env_os",
        content: [],
        isError: true,
        error: { name: "EnvError", code: "E_PROVIDER" },
      },
    });
    const byRaw = envOsCardModel({
      phase: "result",
      block: {
        kind: "tool-result",
        name: "env_os",
        content: [{ type: "text", text: "first line\nsecond line" }],
        isError: true,
      },
    });

    expect(byCode.error).toBe("E_PROVIDER");
    expect(byRaw.error).toBe("first line");
  });

  it("drops invalid domain rows and ignores malformed optional fields", () => {
    const model = envOsCardModel(
      result({
        domains: [
          null,
          { id: "", count: 4 },
          { id: "user", available: true, count: 2, writable: false },
          { id: "user", available: false, count: 99, writable: true },
        ],
        summary: "not-an-object",
        osDuplicates: "not-an-array",
        scan: { state: "" },
      }),
    );

    expect(model.domains).toEqual([{ id: "user", available: true, count: 2, writable: false }]);
    expect(model.counts.duplicates).toBe(0);
    expect(model.scan).toBeUndefined();
  });

  it("keeps unknown phases as preparing and tolerates missing props", () => {
    expect(envOsCardModel(undefined)).toMatchObject({ phase: "preparing", malformed: false });
    expect(envOsCardModel({ phase: "other" })).toMatchObject({ phase: "preparing" });
  });
});

describe("osScanPending", () => {
  it("polls only active or stale scan projections", () => {
    expect(osScanPending(null)).toBe(false);
    expect(osScanPending({})).toBe(false);
    expect(osScanPending({ state: "ready" })).toBe(false);
    expect(osScanPending({ state: "error" })).toBe(false);
    expect(osScanPending({ state: "idle" })).toBe(true);
    expect(osScanPending({ state: "scanning" })).toBe(true);
    expect(osScanPending({ state: "ready", stale: true })).toBe(true);
    expect(osScanPending({ state: "ready", refreshing: true })).toBe(true);
  });
});
