import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  CoreDiagnostics,
  EnvService,
  FileDiagnosticSink,
  createTraceId,
  isTraceId,
  sanitizeDiagnosticText,
  type Config,
  type DiagnosticsFileSink,
} from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-diag-"));
  temporary.push(dir);
  return dir;
}

function config(dataDir: string): Config {
  return {
    dataDir,
    storageBackend: "json",
    defaultProjectFile: ".dshenv.toml",
    planTtlMs: 600_000,
    maxSnapshots: 5,
    journalLimit: 100,
  };
}

async function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode === null) child.kill();
  if (child.exitCode === null) await once(child, "exit");
}

async function startLiveOwner(dir: string): Promise<ReturnType<typeof spawn>> {
  const script = [
    "const fs=require('node:fs');",
    "const path=require('node:path');",
    "const dir=process.env.OWNER_DIR;",
    "fs.mkdirSync(dir,{recursive:true});",
    "fs.writeFileSync(path.join(dir,'.dsh-env.owner'),JSON.stringify({",
    "pid:process.pid,",
    "startedAt:Math.round(Date.now()-process.uptime()*1000),",
    "token:'child-owner',",
    "createdAt:new Date().toISOString()",
    "})+'\\n');",
    "process.stdout.write('ready\\n');",
    "setInterval(()=>{},1000);",
  ].join("\n");
  const child = spawn(process.execPath, ["-e", script], {
    env: { ...process.env, OWNER_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", (chunk: Buffer) => {
      if (chunk.toString().includes("ready")) resolve();
    });
    child.once("error", reject);
  });
  return child;
}

describe("core diagnostics and failure audit", () => {
  it("redacts free text, bounds metadata and creates log-safe trace ids", () => {
    const cleaned = sanitizeDiagnosticText(
      "failed token=supersecret\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz",
      120,
    );
    expect(cleaned).toContain("token=[redacted]");
    expect(cleaned).toContain("Bearer [redacted]");
    expect(cleaned).not.toContain("supersecret");
    expect(cleaned).not.toContain("\n");
    const traceId = createTraceId();
    expect(traceId).toMatch(/^[a-f0-9]{16}$/u);
    expect(isTraceId(traceId)).toBe(true);
    expect(isTraceId("bad trace id")).toBe(false);
    expect(isTraceId("")).toBe(false);
  });

  it("falls back to the wall clock when no clock is injected", async () => {
    const diagnostics = new CoreDiagnostics();
    try {
      const entry = diagnostics.record({ level: "info", event: "clock.fallback", message: "ok" });
      expect(Number.isNaN(Date.parse(entry.ts))).toBe(false);
      expect(diagnostics.recordFailure({ op: "env_set", code: "E_VALUE_INVALID" }).ts).toMatch(
        /^\d{4}-\d{2}-\d{2}T/u,
      );
      await diagnostics.flush();
    } finally {
      await diagnostics.dispose();
    }
  });

  it("contains unexpected sink lookup failures without rejecting the write chain", async () => {
    const diagnostics = new CoreDiagnostics({
      getSink: () => {
        throw new Error("sink getter failed");
      },
      now: () => new Date("2026-12-23T00:00:00.000Z"),
    });
    try {
      diagnostics.record({ level: "warn", event: "sink.throw", message: "tick" });
      await diagnostics.flush();
      expect(diagnostics.summary().logPersistence.lastError).toContain("sink getter failed");
    } finally {
      await diagnostics.dispose();
    }
  });

  it("writes sanitized daily logs and monthly failure audit records", async () => {
    const dir = await tempDir();
    const sink = new FileDiagnosticSink(dir);
    const diagnostics = new CoreDiagnostics({
      getSink: () => sink,
      now: () => new Date("2026-12-23T04:05:06.000Z"),
    });
    try {
      const record = diagnostics.recordFailure({
        traceId: "trace-1",
        source: "tool",
        op: "env_set",
        code: "E_UNSAFE_WRITE",
        scope: "user",
        keys: ["PATH", "SECRET_TOKEN", "PATH"],
        message: "blocked password=hunter2\nsecond line",
      });
      expect(record.traceId).toBe("trace-1");
      expect(record.keys).toEqual(["PATH", "SECRET_TOKEN"]);
      expect(record.message).toContain("password=[redacted]");
      expect(record.message).not.toContain("hunter2");
      expect(record.message).not.toContain("\n");
      diagnostics.record({
        level: "warn",
        event: "runtime.persist_failed",
        source: "runtime",
        traceId: "trace-2",
        message: "disk full",
      });
      await diagnostics.flush();

      const failureRows = (await readFile(join(dir, "audit", "failures-2026-12.ndjson"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(failureRows).toHaveLength(1);
      expect(failureRows[0]).toMatchObject({
        ts: "2026-12-23T04:05:06.000Z",
        traceId: "trace-1",
        source: "tool",
        op: "env_set",
        code: "E_UNSAFE_WRITE",
        scope: "user",
        keys: ["PATH", "SECRET_TOKEN"],
      });
      expect(JSON.stringify(failureRows[0])).not.toContain("hunter2");

      const logRows = (await readFile(join(dir, "logs", "plugin-2026-12-23.ndjson"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(logRows.map((row) => row.event)).toEqual(["failure", "runtime.persist_failed"]);
      expect(logRows[0]).toMatchObject({ code: "E_UNSAFE_WRITE", traceId: "trace-1" });
      expect(diagnostics.recentFailures(10)).toHaveLength(1);
      expect(diagnostics.recentLogs(10)).toHaveLength(2);
      expect(diagnostics.summary().lastFailure?.code).toBe("E_UNSAFE_WRITE");
      expect(diagnostics.summary().failureAudit.errors).toBe(0);
    } finally {
      await diagnostics.dispose();
    }
  });

  it("bounds the in-memory rings and queue without a sink", async () => {
    const diagnostics = new CoreDiagnostics({ now: () => new Date("2026-12-23T00:00:00.000Z") });
    try {
      for (let index = 0; index < 230; index += 1) {
        diagnostics.record({ level: "info", event: "tick", message: `line ${index}` });
      }
      for (let index = 0; index < 60; index += 1) {
        diagnostics.recordFailure({
          op: "env_set",
          code: "E_VALUE_INVALID",
          message: `bad ${index}`,
        });
      }
      expect(diagnostics.recentLogs(500)).toHaveLength(200);
      expect(diagnostics.recentFailures(500)).toHaveLength(50);
      expect(diagnostics.recentLogs(1)[0]?.event).toBe("failure");
      expect(diagnostics.summary().dropped).toBeGreaterThan(0);
      expect(diagnostics.summary().logPersistence.available).toBe(false);
      await diagnostics.flush();
    } finally {
      await diagnostics.dispose();
    }
  });

  it("records append failures in bounded error rings and stops timers on dispose", async () => {
    let logAttempts = 0;
    let auditAttempts = 0;
    let recover = false;
    const failingAudit: DiagnosticsFileSink = {
      async append(name) {
        if (name.startsWith("logs/")) logAttempts += 1;
        if (name.startsWith("audit/")) {
          auditAttempts += 1;
          if (!recover) throw new Error("EACCES: audit write denied");
        }
      },
      async list() {
        return [];
      },
      async delete() {},
    };
    const diagnostics = new CoreDiagnostics({
      getSink: () => failingAudit,
      now: () => new Date("2026-12-23T00:00:00.000Z"),
    });
    try {
      diagnostics.recordFailure({
        op: "env_set",
        code: "E_FS_WRITE_FAILED",
        message: "disk read-only",
      });
      await diagnostics.flush();
      expect(logAttempts).toBeGreaterThanOrEqual(1);
      const summary = diagnostics.summary();
      expect(summary.failureAudit.errors).toBeGreaterThanOrEqual(1);
      expect(summary.failureAudit.lastError).toContain("EACCES");
      expect(summary.failureAudit.recentErrors.length).toBeLessThanOrEqual(10);
      recover = true;
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      await diagnostics.flush();
      expect(auditAttempts).toBeGreaterThanOrEqual(2);
    } finally {
      await diagnostics.dispose();
    }
    // A disposed instance must not keep retry timers alive; a later call is ignored.
    diagnostics.record({ event: "after.dispose" });
    await diagnostics.flush();
  });

  it("prunes old daily log files while keeping the newest window", async () => {
    const dir = await tempDir();
    const sink = new FileDiagnosticSink(dir);
    for (const day of ["01", "02", "03", "04"]) {
      await sink.append(`logs/plugin-2026-12-${day}.ndjson`, "{}\n");
    }
    const diagnostics = new CoreDiagnostics({ getSink: () => sink });
    try {
      await diagnostics.pruneLogs(2);
      expect(await readdir(join(dir, "logs"))).toEqual([
        "plugin-2026-12-03.ndjson",
        "plugin-2026-12-04.ndjson",
      ]);
    } finally {
      await diagnostics.dispose();
    }
  });

  it("records prune failures in the bounded error ring", async () => {
    const failing: DiagnosticsFileSink = {
      async append() {},
      async list() {
        return ["logs/plugin-2026-12-01.ndjson", "logs/plugin-2026-12-02.ndjson"];
      },
      async delete() {
        throw new Error("EPERM: prune denied");
      },
    };
    const diagnostics = new CoreDiagnostics({
      getSink: () => failing,
      now: () => new Date("2026-12-23T00:00:00.000Z"),
    });
    try {
      await diagnostics.pruneLogs(1);
      expect(diagnostics.summary().logPersistence.lastError).toContain("prune denied");
    } finally {
      await diagnostics.dispose();
    }
  });

  it("exposes failure records and degraded health on a ready service", async () => {
    const dir = await tempDir();
    const core = new EnvService(new Context(), config(dir), {
      now: () => new Date("2026-12-23T01:02:03.000Z"),
    });
    try {
      await core.ready();
      const record = core.recordFailure({
        traceId: "trace-service",
        source: "tool",
        op: "env_set",
        code: "E_UNSAFE_WRITE",
        scope: "user",
        keys: ["PATH"],
        message: "protected key refused",
      });
      expect(record.traceId).toBe("trace-service");
      await core.flushDiagnostics();
      const rows = (await readFile(join(dir, "audit", "failures-2026-12.ndjson"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { traceId: string; code: string; op: string });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        traceId: "trace-service",
        code: "E_UNSAFE_WRITE",
        op: "env_set",
      });
      const health = core.healthSnapshot();
      expect(health.status).toBe("ok");
      expect(health.state).toBe("ready");
      expect(health.ready).toBe(true);
      expect(health.diagnostics.recentFailures).toBe(1);
      expect(health.diagnostics.lastFailure?.traceId).toBe("trace-service");
      expect(core.recentFailures(5)).toHaveLength(1);
      expect(core.recentDiagnostics(5).some((entry) => entry.event === "failure")).toBe(true);
    } finally {
      await core.dispose();
    }
  });

  it("reports locked health and still audits failures while another host owns the data dir", async () => {
    const dir = await tempDir();
    const child = await startLiveOwner(dir);
    const core = new EnvService(new Context(), config(dir), {
      now: () => new Date("2026-12-23T01:02:03.000Z"),
    });
    try {
      await expect(core.ready()).rejects.toMatchObject({ code: "E_STATE_LOCKED" });
      const health = core.healthSnapshot();
      expect(health.status).toBe("locked");
      expect(health.state).toBe("locked");
      expect(health.ready).toBe(false);
      expect(health.error?.code).toBe("E_STATE_LOCKED");
      expect(health.auditArchive.restored).toBe(false);
      core.recordFailure({
        traceId: "locked-trace",
        source: "tool",
        op: "env_set",
        code: "E_STATE_LOCKED",
        scope: "user",
        keys: ["FOO"],
        message: "another DSH window owns the data directory",
      });
      await core.flushDiagnostics();
      const text = await readFile(join(dir, "audit", "failures-2026-12.ndjson"), "utf8");
      expect(text).toContain('"traceId":"locked-trace"');
      expect(text).toContain('"code":"E_STATE_LOCKED"');
      const logs = await readFile(join(dir, "logs", "plugin-2026-12-23.ndjson"), "utf8");
      expect(logs).toContain('"event":"core.locked"');
    } finally {
      await core.dispose();
      await stopChild(child);
    }
  }, 20_000);

  it("reports degraded health when initialization fails for a non-lock reason", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "state.json"), "{broken", "utf8");
    const core = new EnvService(new Context(), config(dir), {
      now: () => new Date("2026-12-23T01:02:03.000Z"),
    });
    try {
      await expect(core.ready()).rejects.toBeInstanceOf(SyntaxError);
      const health = core.healthSnapshot();
      expect(health.status).toBe("degraded");
      expect(health.state).toBe("failed");
      expect(health.ready).toBe(false);
      expect(health.warnings.length).toBeGreaterThan(0);
    } finally {
      await core.dispose();
    }
  });

  it("forwards sanitized diagnostic entries to an optional host logger", async () => {
    const dir = await tempDir();
    const warn = vi.fn();
    const ctx = new Context() as unknown as { logger?: { warn: typeof warn } };
    ctx.logger = { warn };
    const core = new EnvService(ctx as never, config(dir), {
      now: () => new Date("2026-12-23T01:02:03.000Z"),
    });
    try {
      core.recordDiagnostic({
        level: "warn",
        event: "test.event",
        code: "E_VALUE_INVALID",
        traceId: "trace-log",
        message: "password=hidden\nvalue",
      });
      await core.flushDiagnostics();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("dsh-env: test.event [E_VALUE_INVALID] trace=trace-log"),
      );
      expect(String(warn.mock.calls[0]?.[0])).not.toContain("hidden");
    } finally {
      await core.dispose();
    }
  });
});
