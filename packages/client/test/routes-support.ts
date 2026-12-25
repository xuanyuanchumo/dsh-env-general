import { Readable } from "node:stream";
import type { ToolRegistry } from "../src/index.js";
export const config = { enabled: true, maxBodyBytes: 128, timeoutMs: 60_000 };

export interface FakeResponse {
  statusCode: number;
  headers: Record<string, string | number>;
  body: string;
  destroyed: boolean;
  writableEnded: boolean;
  setHeader(name: string, value: string | number): void;
  write(chunk: unknown): void;
  flushHeaders(): void;
  end(chunk?: unknown): void;
  once(event: string, listener: (...args: unknown[]) => void): FakeResponse;
  off(event: string, listener: (...args: unknown[]) => void): FakeResponse;
}

export function response(): FakeResponse {
  const result: FakeResponse = {
    statusCode: 0,
    headers: {},
    body: "",
    destroyed: false,
    writableEnded: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    write(chunk) {
      this.body += String(chunk);
    },
    flushHeaders() {},
    end(chunk) {
      this.writableEnded = true;
      this.body = chunk === undefined ? this.body : String(chunk);
    },
    once() {
      return this;
    },
    off() {
      return this;
    },
  };
  return result;
}

export function request(options: {
  method?: string;
  url?: string;
  body?: string;
  headers?: Record<string, string>;
  remoteAddress?: string;
}): never {
  const stream = Readable.from(options.body === undefined ? [] : [Buffer.from(options.body)]);
  const headers: Record<string, string> = {
    host: "127.0.0.1",
    ...(options.method === "POST" ? { origin: "http://127.0.0.1" } : {}),
    ...options.headers,
  };
  return Object.assign(stream, {
    method: options.method ?? "GET",
    url: options.url ?? "/",
    headers,
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
  }) as never;
}

export async function call(
  route: ReturnType<typeof createRoutes>[number],
  req: ReturnType<typeof request>,
): Promise<FakeResponse> {
  const res = response();
  await route.handler(req, res as never);
  return res;
}

export function jsonBody(res: FakeResponse): { ok: boolean; data?: unknown; error?: unknown } {
  return JSON.parse(res.body) as { ok: boolean; data?: unknown; error?: unknown };
}

export const pathCalls: Array<Record<string, unknown>> = [];
const counters = { journalCalls: 0, runtimeCalls: 0 };

export function resetToolCounters(): void {
  counters.journalCalls = 0;
  counters.runtimeCalls = 0;
}

export function toolCounters(): { journalCalls: number; runtimeCalls: number } {
  return { ...counters };
}

export const tools: ToolRegistry = {
  get(name) {
    if (name === "env_list") {
      return {
        execute: async (args) => {
          const scope = (args as { scope: string }).scope;
          return scope === "user"
            ? {
                revision: 7,
                entries: [{ key: "HOME", value: "/home" }],
                total: 1,
                truncated: false,
              }
            : scope === "project:demo"
              ? {
                  revision: 3,
                  entries: [{ key: "DEMO_MODE", value: "on" }],
                  total: 1,
                  truncated: false,
                }
              : { revision: 0, entries: [], total: 0 };
        },
      };
    }
    if (name === "env_project") {
      return {
        execute: async (args) => {
          const action = (args as { action?: string }).action;
          if (action === "list") {
            return {
              projects: [{ id: "project:demo", name: "demo", origin: "D:/work/demo", globs: [] }],
            };
          }
          return {};
        },
      };
    }
    if (name === "runtime_list") {
      return {
        execute: async () => {
          counters.runtimeCalls += 1;
          return { runtimes: [{ id: "node" }] };
        },
      };
    }
    if (name === "env_journal")
      return {
        execute: async () => {
          counters.journalCalls += 1;
          return { records: [], total: 0 };
        },
      };
    if (name === "runtime_path_config") {
      return {
        execute: async (args) => {
          const patch = args as { action?: string; addRoot?: string };
          if (patch.action === "show" || !patch.addRoot) {
            return { settings: { sources: ["process", "user"], roots: [], verify: true } };
          }
          return {
            settings: { sources: ["process", "user"], roots: [patch.addRoot], verify: true },
          };
        },
      };
    }
    if (name === "runtime_path_probe") {
      return {
        execute: async (args) => {
          pathCalls.push(args as Record<string, unknown>);
          return {
            platform: "win32",
            sources: [{ source: "user", available: true, count: 1 }],
            segments: [
              {
                index: 0,
                source: "user",
                dir: "C:\\node\\v24.11.0",
                exists: true,
                isDirectory: true,
                duplicate: false,
                hits: [{ runtimeId: "node", exe: "node.exe", version: "24.11.0" }],
              },
            ],
            conflicts: [],
            warnings: ["示例告警"],
            summary: { segments: 1, missing: 0, duplicates: 0, runtimes: 1, shadowed: 0 },
          };
        },
      };
    }
    if (name === "env_os") {
      return {
        execute: async (args) => {
          const patch = args as { action?: string };
          if (patch.action === "import") return { planId: "plan-os", keys: ["A"] };
          return {
            platform: "win32",
            scope: "user",
            domains: [{ id: "user", available: true, writable: true, count: 1, source: "HKCU" }],
            rows: [
              {
                key: "A",
                status: "differs",
                plugin: { value: "1" },
                os: { value: "2", domains: ["user"] },
              },
            ],
            summary: { same: 0, differs: 1, "os-only": 0, "plugin-only": 0 },
            osDuplicates: [],
          };
        },
      };
    }
    if (name === "env_set") {
      return {
        execute: async (args) => ({ echo: args }),
      };
    }
    return { execute: async () => ({}) };
  },
};
