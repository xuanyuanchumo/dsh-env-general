import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService } from "../src/service.js";
import {
  acquireDataDirOwner,
  OWNER_LOCK_FILE,
  releaseAllOwnersSync,
  type OwnerRecord,
} from "../src/owner.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-owner-"));
  temporary.push(dir);
  return dir;
}

async function readOwner(dir: string): Promise<OwnerRecord> {
  return JSON.parse(await readFile(join(dir, OWNER_LOCK_FILE), "utf8")) as OwnerRecord;
}

function serviceConfig(dataDir: string, singleWriter = true) {
  return {
    dataDir,
    storageBackend: "json",
    defaultProjectFile: ".dshenv.toml",
    planTtlMs: 600_000,
    maxSnapshots: 5,
    journalLimit: 100,
    singleWriter,
  };
}

async function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode === null) child.kill();
  if (child.exitCode === null) await once(child, "exit");
}

describe("data-directory owner lease", () => {
  it("shares one marker by reference count and removes it on the last release", async () => {
    const dir = await tempDir();
    const first = await acquireDataDirOwner(dir);
    const second = await acquireDataDirOwner(dir);
    const record = await readOwner(dir);
    expect(record.pid).toBe(process.pid);
    expect(record.token.length).toBeGreaterThan(10);

    await first.release();
    expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(true);
    await second.release();
    expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(false);

    // Release is idempotent.
    await second.release();
    const third = await acquireDataDirOwner(dir);
    expect((await readOwner(dir)).token).not.toBe(record.token);
    await third.release();
  });

  it("waits for marker removal before a concurrent reacquire", async () => {
    const dir = await tempDir();
    for (let index = 0; index < 25; index += 1) {
      const first = await acquireDataDirOwner(dir);
      const releasing = first.release();
      // Start the next acquisition before the old marker is gone. It must
      // wait for the removal, then create a fresh marker.
      const reacquiring = acquireDataDirOwner(dir);
      await releasing;
      const second = await reacquiring;
      expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(true);
      await second.release();
    }
  }, 20_000);

  it("can reacquire after a synchronous release-all", async () => {
    const dir = await tempDir();
    const first = await acquireDataDirOwner(dir);
    releaseAllOwnersSync();
    expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(false);

    const second = await acquireDataDirOwner(dir);
    expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(true);
    await first.release();
    await second.release();
    expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(false);
  });

  it("rejects a live writer in another process", async () => {
    const dir = await tempDir();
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
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout?.once("data", (chunk: Buffer) => {
          if (chunk.toString().includes("ready")) resolve();
        });
        child.once("error", reject);
      });
      await expect(acquireDataDirOwner(dir)).rejects.toMatchObject({
        code: "E_STATE_LOCKED",
        message: expect.stringContaining("pid"),
      });
    } finally {
      await stopChild(child);
    }
    const lease = await acquireDataDirOwner(dir);
    await lease.release();
  });

  it("takes over a marker whose process is gone", async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, OWNER_LOCK_FILE),
      `${JSON.stringify({
        pid: 2_147_483_647,
        startedAt: 1,
        token: "dead-owner",
        createdAt: new Date(0).toISOString(),
      })}\n`,
      "utf8",
    );
    const lease = await acquireDataDirOwner(dir);
    const record = await readOwner(dir);
    expect(record.pid).toBe(process.pid);
    expect(record.token).not.toBe("dead-owner");
    await lease.release();
  });

  it("does not steal a malformed marker while it may still be written", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, OWNER_LOCK_FILE), "{not-json", "utf8");
    await expect(acquireDataDirOwner(dir)).rejects.toMatchObject({ code: "E_STATE_LOCKED" });
  });

  it("takes over a malformed marker after the grace period", async () => {
    const dir = await tempDir();
    const file = join(dir, OWNER_LOCK_FILE);
    await writeFile(file, "{not-json", "utf8");
    const old = new Date(Date.now() - 10_000);
    await utimes(file, old, old);
    const lease = await acquireDataDirOwner(dir);
    expect((await readOwner(dir)).pid).toBe(process.pid);
    await lease.release();
  });

  it("reuses a marker written by the same process", async () => {
    const dir = await tempDir();
    const startedAt = Math.round(Date.now() - process.uptime() * 1000);
    await writeFile(
      join(dir, OWNER_LOCK_FILE),
      `${JSON.stringify({
        pid: process.pid,
        startedAt,
        token: "same-process",
        createdAt: new Date().toISOString(),
      })}\n`,
      "utf8",
    );
    const lease = await acquireDataDirOwner(dir);
    expect((await readOwner(dir)).token).toBe("same-process");
    await lease.release();
  });

  it("rejects malformed owner records while the grace period is active", async () => {
    const dir = await tempDir();
    const file = join(dir, OWNER_LOCK_FILE);
    const invalid: unknown[] = [
      null,
      [],
      "not-an-object",
      { pid: 0, startedAt: 1, token: "x", createdAt: "x" },
      { pid: 1.5, startedAt: 1, token: "x", createdAt: "x" },
      { pid: process.pid, startedAt: "x", token: "x", createdAt: "x" },
      { pid: process.pid, startedAt: 1, token: "", createdAt: "x" },
      { pid: process.pid, startedAt: 1, token: "x", createdAt: 1 },
    ];
    for (const record of invalid) {
      await writeFile(file, `${JSON.stringify(record)}\n`, "utf8");
      await expect(acquireDataDirOwner(dir)).rejects.toMatchObject({ code: "E_STATE_LOCKED" });
    }
  });

  it("keeps a marker whose token changed before release", async () => {
    const dir = await tempDir();
    const lease = await acquireDataDirOwner(dir);
    const replacement = {
      pid: process.pid,
      startedAt: 1,
      token: "replacement",
      createdAt: new Date().toISOString(),
    };
    await writeFile(join(dir, OWNER_LOCK_FILE), `${JSON.stringify(replacement)}\n`, "utf8");
    await lease.release();
    expect((await readOwner(dir)).token).toBe("replacement");
  });

  it("ignores marker read failures during release", async () => {
    const dir = await tempDir();
    const lease = await acquireDataDirOwner(dir);
    const file = join(dir, OWNER_LOCK_FILE);
    await rm(file, { force: true });
    await mkdir(file);
    await lease.release();
    expect(existsSync(file)).toBe(true);
  });

  it("releases all tracked markers synchronously", async () => {
    const firstDir = await tempDir();
    const secondDir = await tempDir();
    const first = await acquireDataDirOwner(firstDir);
    const second = await acquireDataDirOwner(secondDir);
    await rm(secondDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    releaseAllOwnersSync();
    expect(existsSync(join(firstDir, OWNER_LOCK_FILE))).toBe(false);
    await first.release();
    await second.release();
  });
});

describe("EnvService single-writer integration", () => {
  it("lets two services in one process share the lease and releases it on dispose", async () => {
    const dir = await tempDir();
    const first = new EnvService(new Context(), serviceConfig(dir));
    await first.ready();
    const second = new EnvService(new Context(), serviceConfig(dir));
    await second.ready();

    expect((await readOwner(dir)).pid).toBe(process.pid);
    await first.dispose();
    expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(true);
    await second.dispose();
    expect(existsSync(join(dir, OWNER_LOCK_FILE))).toBe(false);
  });

  it("releases the lease when initialization fails", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "state.json"), "{not-json", "utf8");
    const core = new EnvService(new Context(), serviceConfig(dir));
    await expect(core.ready()).rejects.toBeInstanceOf(SyntaxError);
    const lease = await acquireDataDirOwner(dir);
    await lease.release();
  });

  it("skips the lease when singleWriter is false", async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, OWNER_LOCK_FILE),
      `${JSON.stringify({
        pid: 2_147_483_647,
        startedAt: 1,
        token: "ignored",
        createdAt: new Date(0).toISOString(),
      })}\n`,
      "utf8",
    );
    const core = new EnvService(new Context(), serviceConfig(dir, false));
    await core.ready();
    expect((await readOwner(dir)).token).toBe("ignored");
    await core.dispose();
  });
});
