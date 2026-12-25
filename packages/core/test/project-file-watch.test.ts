import { mkdtempSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore, runWithSession, type Config } from "../src/index.js";

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 100,
};

function temp(): string {
  return mkdtempSync(join(tmpdir(), "dsh-env-project-"));
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("condition was not met before timeout");
}

describe("project activation watchers", () => {
  it("watches the marker and re-applies [env] when it changes", async () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    writeFileSync(
      file,
      ["[project]", 'name = "watched-demo"', "[env]", "TEAM_MODE = 'on'"].join("\n"),
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    try {
      await core.activateProject(root);
      const watched = await core.watchProject(root);
      expect(watched.reused).toBe(true);
      expect(watched.directories.length).toBeGreaterThan(0);

      writeFileSync(
        file,
        ["[project]", 'name = "watched-demo"', "[env]", "TEAM_MODE = 'off'"].join("\n"),
      );
      await waitFor(
        async () => (await core.get("TEAM_MODE", "project:watched-demo")).value === "off",
      );
      expect((await core.currentProject()).active?.file).toBe(watched.file?.file);

      const stopped = await core.unwatchProject(root);
      expect(stopped).toMatchObject({ removed: true, watching: false });
      expect(await core.unwatchProject(root)).toMatchObject({ removed: false, watching: false });
    } finally {
      await core.dispose();
    }
  });

  it("prunes stale marker keys but keeps manual project entries", async () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    writeFileSync(file, "[project]\nname = 'prune-demo'\n[env]\nTEAM_MODE = 'on'\n");
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    try {
      await core.activateProject(root);
      await core.apply((await core.planSet("project:prune-demo", "MANUAL", "keep")).id);
      writeFileSync(file, "[project]\nname = 'prune-demo'\n[env]\nNEXT_MODE = 'yes'\n");
      const result = await core.activateProject(root);
      expect(result.plan?.diff).toEqual(
        expect.arrayContaining([expect.objectContaining({ key: "TEAM_MODE", action: "remove" })]),
      );
      await expect(core.get("TEAM_MODE", "project:prune-demo")).rejects.toMatchObject({
        code: "E_VALUE_INVALID",
      });
      expect((await core.get("MANUAL", "project:prune-demo")).value).toBe("keep");
      expect(
        (await core.projects()).find((row) => row.id === "project:prune-demo")?.managed,
      ).toEqual(["NEXT_MODE"]);
    } finally {
      await core.dispose();
    }
  });

  it("deactivates every session when a shared marker disappears", async () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    writeFileSync(
      file,
      ["[project]", "name = 'shared-delete'", "[env]", "SHARED = 'one'"].join("\n"),
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const sessionA = {};
    const sessionB = {};
    try {
      await runWithSession(sessionA, () => core.activateProject(root));
      await runWithSession(sessionB, () => core.activateProject(root));
      unlinkSync(file);
      await waitFor(async () => {
        const a = await runWithSession(sessionA, () => core.currentProject());
        const b = await runWithSession(sessionB, () => core.currentProject());
        return a.active === undefined && b.active === undefined;
      });
      // The last owner also clears the panel-wide hint.
      expect((await core.currentProject()).active).toBeUndefined();
    } finally {
      await core.dispose();
    }
  });

  it("picks up a marker created after watching starts", async () => {
    const root = temp();
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    try {
      const watched = await core.watchProject(root);
      expect(watched.file).toBeUndefined();
      writeFileSync(
        join(root, ".dshenv.toml"),
        "[project]\nname = 'late-demo'\n[env]\nLATE = 'yes'\n",
      );
      await waitFor(async () => {
        try {
          return (await core.get("LATE", "project:late-demo")).value === "yes";
        } catch {
          return false;
        }
      });
      expect((await core.currentProject()).active?.scope).toBe("project:late-demo");

      unlinkSync(join(root, ".dshenv.toml"));
      await waitFor(async () => (await core.currentProject()).active === undefined);
      expect((await core.currentProject()).active).toBeUndefined();
    } finally {
      await core.dispose();
    }
  });

  it("releases a markerless subdirectory watcher after the parent project activates", async () => {
    const root = temp();
    const nested = join(root, "nested");
    mkdirSync(nested);
    const other = temp();
    writeFileSync(
      join(other, ".dshenv.toml"),
      "[project]\nname = 'stale-other'\n[env]\nSTALE = 'other'\n",
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const session = {};
    try {
      // Watching a markerless subdirectory installs a watcher on its ancestors.
      // Once the parent marker appears and the parent activates, that old
      // descendant watcher must not survive and reactivate the parent later.
      await runWithSession(session, () => core.watchProject(nested));
      writeFileSync(
        join(root, ".dshenv.toml"),
        "[project]\nname = 'late-parent'\n[env]\nLATE = 'parent'\n",
      );
      await waitFor(
        async () =>
          (await runWithSession(session, () => core.currentProject())).active?.scope ===
          "project:late-parent",
      );
      await runWithSession(session, () => core.activateProject(other));

      writeFileSync(
        join(root, ".dshenv.toml"),
        "[project]\nname = 'late-parent'\n[env]\nLATE = 'changed'\n",
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect((await runWithSession(session, () => core.currentProject())).active?.scope).toBe(
        "project:stale-other",
      );
    } finally {
      await core.dispose();
    }
  });

  it("migrates a panel-owned markerless watcher", async () => {
    const root = temp();
    const nested = join(root, "nested");
    mkdirSync(nested);
    const other = temp();
    writeFileSync(join(other, ".dshenv.toml"), "[project]\nname = 'panel-other'\n");
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    try {
      await core.watchProject(nested);
      writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'panel-parent'\n");
      await waitFor(
        async () => (await core.currentProject()).active?.scope === "project:panel-parent",
      );
      await core.activateProject(root);
      await core.activateProject(other);
      writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'panel-parent'\n[env]\nX='y'\n");
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect((await core.currentProject()).active?.scope).toBe("project:panel-other");
    } finally {
      await core.dispose();
    }
  });

  it("keeps a nested project watcher that has its own marker", async () => {
    const root = temp();
    const nested = join(root, "nested");
    mkdirSync(nested);
    writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'outer'\n");
    writeFileSync(join(nested, ".dshenv.toml"), "[project]\nname = 'inner'\n");
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const session = {};
    try {
      await runWithSession(session, () => core.watchProject(nested));
      await runWithSession(session, () => core.activateProject(root));
      expect(await runWithSession(session, () => core.unwatchProject(nested))).toMatchObject({
        removed: true,
        watching: false,
      });
    } finally {
      await core.dispose();
    }
  });
});
