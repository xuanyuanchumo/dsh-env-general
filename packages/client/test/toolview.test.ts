import { describe, expect, it, vi } from "vitest";
import { createEnvOsToolView, registerEnvOsToolview } from "../src/client/components/toolview.js";
import type { Handler, Ui } from "../src/client/types.js";

interface FakeNode {
  type: unknown;
  props: Record<string, unknown>;
  children: unknown[];
}

function readTree(tree: unknown): string {
  return JSON.stringify(tree);
}

const ui = {
  h: (type: unknown, props: unknown, ...children: unknown[]): FakeNode => ({
    type,
    props: (props ?? {}) as Record<string, unknown>,
    children,
  }),
  icon: (name: string) => ({ icon: name }),
  badge: (text: string, className?: string) => ({ badge: text, className }),
  t: (key: string, vars?: Record<string, string | number>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key,
  formatTime: () => "time",
  scopeLabelOf: (id: string) => `scope:${id}`,
} as unknown as Ui;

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

describe("env_os tool view", () => {
  it("renders read counts, domains and scan metadata", () => {
    const View = createEnvOsToolView(ui);
    const tree = View(
      result({
        scope: "user",
        domains: [{ id: "user", available: true, writable: true, count: 3 }],
        summary: { differs: 1 },
        scan: {
          state: "ready",
          finishedAt: "2026-12-13T00:00:00.000Z",
          available: 1,
          total: 1,
          entries: 3,
        },
      }),
    );
    const text = readTree(tree);

    expect(text).toContain("tool.os.title");
    expect(text).toContain("tool.os.readSummary");
    expect(text).toContain("用户 3");
    expect(text).toContain("tool.os.scan");
    expect(text).toContain("scope:user");
  });

  it("distinguishes an applied import from a staged plan", () => {
    const View = createEnvOsToolView(ui);
    const applied = View(result({ scope: "user", applied: 2, diff: [{ key: "A" }, { key: "B" }] }));
    const staged = View(
      result(
        { scope: "user", planId: "plan-1", diff: [{ key: "A" }] },
        { call: { name: "env_os", argsRaw: '{"action":"import"}' } },
      ),
    );

    expect(readTree(applied)).toContain("tool.os.appliedSummary");
    expect(readTree(staged)).toContain("tool.os.importSummary");
  });

  it("renders a structured error", () => {
    const View = createEnvOsToolView(ui);
    const tree = View({
      phase: "result",
      block: {
        kind: "tool-result",
        name: "env_os",
        content: [],
        isError: true,
        error: { code: "E_PROVIDER", reason: "registry unavailable" },
      },
    });
    const text = readTree(tree);

    expect(text).toContain("tool.os.failed");
    expect(text).toContain("registry unavailable");
  });

  it("falls back to raw text only for a malformed result", () => {
    const View = createEnvOsToolView(ui);
    const tree = View({
      phase: "result",
      block: {
        kind: "tool-result",
        name: "env_os",
        content: [{ type: "text", text: "not-json" }],
        isError: false,
      },
    });
    const text = readTree(tree);

    expect(text).toContain("tool.os.malformed");
    expect(text).toContain("not-json");
  });

  it("renders preparing and running stages", () => {
    const View = createEnvOsToolView(ui);
    const preparing = View({
      phase: "preparing",
      block: { phase: "preparing", name: "env_os" },
    });
    const running = View({
      phase: "start",
      block: {
        phase: "start",
        name: "env_os",
        argsRaw: '{"action":"import","scope":"project"}',
      },
    });

    expect(readTree(preparing)).toContain("tool.os.preparing");
    expect(readTree(running)).toContain("tool.os.running");
    expect(readTree(running)).toContain("scope:project");
  });

  it("does not render a value from a parsed result", () => {
    const View = createEnvOsToolView(ui);
    const tree = View(
      result({
        scope: "user",
        domains: [],
        rows: [{ key: "API_TOKEN", os: { value: "super-secret" } }],
      }),
    );

    expect(readTree(tree)).not.toContain("super-secret");
  });

  it("registers only the env_os key and records its disposer", () => {
    const cleanup = vi.fn();
    let injected: (() => void) | undefined;
    const slots = {
      inject: vi.fn((name: string, callback: () => void) => {
        expect(name).toBe("tool.call.toolview");
        injected = callback;
        return cleanup;
      }),
      register: vi.fn(() => vi.fn()),
    };
    const disposers: Handler[] = [];

    const injectedCleanup = registerEnvOsToolview(slots as never, ui, disposers);
    expect(injectedCleanup).toBe(cleanup);
    expect(slots.register).not.toHaveBeenCalled();

    injected?.();
    expect(slots.register).toHaveBeenCalledWith(
      { name: "tool.call.toolview", key: "env_os" },
      expect.any(Function),
    );
    expect(disposers).toHaveLength(1);
  });

  it("keeps the panel alive when the host has no Tool slot", () => {
    const disposers: Handler[] = [];
    const slots = {
      inject: vi.fn(() => {
        throw new Error("unknown slot");
      }),
      register: vi.fn(),
    };

    expect(() => registerEnvOsToolview(slots as never, ui, disposers)).not.toThrow();
    expect(registerEnvOsToolview(slots as never, ui, disposers)).toBeUndefined();
    expect(disposers).toHaveLength(0);
  });

  it("contains a failure raised from the host's inject callback", () => {
    const cleanup = vi.fn();
    let injected: (() => void) | undefined;
    const slots = {
      inject: vi.fn((_name: string, callback: () => void) => {
        injected = callback;
        return cleanup;
      }),
      register: vi.fn(() => {
        throw new Error("slot registration rejected");
      }),
    };
    const disposers: Handler[] = [];

    expect(() => registerEnvOsToolview(slots as never, ui, disposers)).not.toThrow();
    expect(() => injected?.()).not.toThrow();
    expect(disposers).toHaveLength(0);
  });
});
