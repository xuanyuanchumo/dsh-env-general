import { mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  MemoryStateStore,
  createState,
  discoverProjectFile,
  normalizeState,
  parseProjectFile,
  runWithSession,
  type Config,
} from "../src/index.js";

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

describe("project file parser", () => {
  it("parses name, globs and env with comments and both quote styles", () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    writeFileSync(
      file,
      [
        "# team marker",
        "[project]",
        'name = "demo"',
        'globs = ["packages/**", "apps/*"] # relative to root',
        "",
        "[env]",
        'JAVA_HOME = "C:\\\\Java\\\\17"',
        "TEAM = 'platform'",
      ].join("\n"),
    );
    const parsed = parseProjectFile(readFileSync(file, "utf8"), file);
    expect(parsed.root).toBe(root);
    expect(parsed.name).toBe("demo");
    expect(parsed.globs).toEqual(["packages/**", "apps/*"]);
    expect(parsed.env).toEqual({ JAVA_HOME: "C:\\Java\\17", TEAM: "platform" });
  });

  it("falls back to the directory name and rejects unknown or malformed tables", () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    expect(parseProjectFile("[env]\nFOO = 'bar'\n", file).name).toMatch(/dsh-env-project/);
    expect(() => parseProjectFile("[other]\nFOO = 'bar'\n", file)).toThrow(/unsupported table/u);
    expect(() => parseProjectFile("[env]\nFOO = [1]\n", file)).toThrow(/string array/u);
    expect(() => parseProjectFile("[project]\nname = 'demo'\nname = 'again'\n", file)).toThrow(
      /duplicate key: name/u,
    );
    expect(() => parseProjectFile("[env]\nBAD-KEY = 'x'\n", file)).toThrow(/invalid environment/u);
  });

  it("finds the nearest marker from a nested directory", () => {
    const root = temp();
    const nested = join(root, "packages", "app");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'outer'\n");
    writeFileSync(join(root, "packages", ".dshenv.toml"), "[project]\nname = 'inner'\n");
    expect(discoverProjectFile(nested)?.name).toBe("inner");
    expect(discoverProjectFile(join(root, "missing"))?.name).toBe("outer");
  });
});

describe("project activation", () => {
  it("binds the marker, applies [env], and remembers the active project", async () => {
    const root = temp();
    writeFileSync(
      join(root, ".dshenv.toml"),
      [
        "[project]",
        'name = "team-demo"',
        'globs = ["packages/**"]',
        "[env]",
        'TEAM_MODE = "on"',
      ].join("\n"),
    );
    const store = new MemoryStateStore();
    const core = new EnvService(new Context(), config, { store });
    const result = await core.activateProject(root);
    expect(result.project.id).toBe("project:team-demo");
    expect(result.project.origin).toBe(root);
    expect(result.applied?.applied).toBe(1);
    expect((await core.resolve("project:team-demo")).values.TEAM_MODE?.value).toBe("on");
    const aliased = await core.resolve("project");
    expect(aliased.scope).toBe("project:team-demo");
    expect(aliased.values.TEAM_MODE?.value).toBe("on");
    expect((await core.list("project")).scope).toBe("project:team-demo");
    await core.apply((await core.planSet("project", "ALIAS_ONLY", "yes")).id);
    expect((await core.resolve("project:team-demo")).values.ALIAS_ONLY?.value).toBe("yes");
    expect((await core.currentProject()).active).toMatchObject({
      scope: "project:team-demo",
      file: join(root, ".dshenv.toml"),
    });

    const reloaded = new EnvService(new Context(), config, { store });
    expect((await reloaded.currentProject()).active?.scope).toBe("project:team-demo");

    await core.bindProject("team-demo", join(root, "other"));
    await expect(core.activateProject(root)).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });

    const raw = JSON.parse(JSON.stringify(createState())) as ReturnType<typeof createState>;
    raw.activeProject = result.active;
    expect(normalizeState(raw).activeProject).toEqual(result.active);
  });

  it("falls back from the project alias when no marker is active", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    expect((await core.resolve("project")).scope).toBe("project");
    const root = temp();
    writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'alias-demo'\n");
    await core.activateProject(root);
    expect((await core.resolve("project")).scope).toBe("project:alias-demo");
    await core.deactivateProject();
    expect((await core.resolve("project")).scope).toBe("project");
    await core.dispose();
  });

  it("keeps project aliases isolated between host sessions", async () => {
    const first = temp();
    const second = temp();
    writeFileSync(join(first, ".dshenv.toml"), "[project]\nname = 'first'\n[env]\nFIRST = '1'\n");
    writeFileSync(
      join(second, ".dshenv.toml"),
      "[project]\nname = 'second'\n[env]\nSECOND = '2'\n",
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const sessionA = {};
    const sessionB = {};

    await runWithSession(sessionA, () =>
      core.activateProject(first, { apply: true, watch: false }),
    );
    await runWithSession(sessionB, () =>
      core.activateProject(second, { apply: true, watch: false }),
    );

    const a = await runWithSession(sessionA, () => core.resolve("project"));
    const b = await runWithSession(sessionB, () => core.resolve("project"));
    expect(a.scope).toBe("project:first");
    expect(a.values.FIRST?.value).toBe("1");
    expect(a.values.SECOND).toBeUndefined();
    expect(b.scope).toBe("project:second");
    expect(b.values.SECOND?.value).toBe("2");
    expect(b.values.FIRST).toBeUndefined();

    // A third, unactivated session must not fall back to the global
    // "last activation" hint that A/B update for the panel.
    const unactivated = await runWithSession({}, () => core.resolve("project"));
    expect(unactivated.scope).toBe("project");
    expect(unactivated.values.FIRST).toBeUndefined();
    expect(unactivated.values.SECOND).toBeUndefined();

    expect(await runWithSession(sessionA, () => core.deactivateProject())).toBe(true);
    expect(await runWithSession(sessionA, () => core.currentProject())).toEqual({});
    expect(await runWithSession({}, () => core.deactivateProject())).toBe(false);
    expect((await runWithSession(sessionB, () => core.currentProject())).active?.scope).toBe(
      "project:second",
    );
    expect(await runWithSession(sessionB, () => core.deactivateProject())).toBe(true);
    await core.dispose();
  });

  it("lets a stateless panel request resolve only its own session project", async () => {
    const root = temp();
    writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'panel-own'\n[env]\nOWN = '1'\n");
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    try {
      const host = { id: "session-own" };
      await runWithSession(host, () => core.activateProject(root, { apply: true, watch: false }));

      const own = await core.runInSession("session-own", () => core.resolve("project"));
      expect(own.scope).toBe("project:panel-own");
      expect(own.values.OWN?.value).toBe("1");

      // A panel that activates before any host session object exists keeps
      // one stable stub, so the next request still sees the activation.
      await core.runInSession("panel-only", () =>
        core.activateProject(root, { apply: true, watch: false }),
      );
      const panel = await core.runInSession("panel-only", () => core.resolve("project"));
      expect(panel.scope).toBe("project:panel-own");

      // No header (an older panel) still gets the documented global hint.
      const legacy = await core.resolve("project");
      expect(legacy.scope).toBe("project:panel-own");

      // A different or unknown session must not inherit that hint.
      const other = await core.runInSession("session-other", () => core.resolve("project"));
      expect(other.scope).toBe("project");
      expect(other.values.OWN).toBeUndefined();
      const unknown = await core.runInSession("missing-session", () => core.resolve("project"));
      expect(unknown.scope).toBe("project");
    } finally {
      await core.dispose();
    }
  });

  it("releases the old root when a session switches projects", async () => {
    const first = temp();
    const second = temp();
    writeFileSync(
      join(first, ".dshenv.toml"),
      ["[project]", "name = 'switch-first'", "[env]", "SWITCH = 'first'"].join("\n"),
    );
    writeFileSync(
      join(second, ".dshenv.toml"),
      ["[project]", "name = 'switch-second'", "[env]", "SWITCH = 'second'"].join("\n"),
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const session = {};
    try {
      await runWithSession(session, () => core.activateProject(first));
      // Activating the same project from a subdirectory must reuse the root
      // watcher; releasing the subdirectory must close that single watcher.
      const nested = join(first, "nested");
      mkdirSync(nested);
      await runWithSession(session, () => core.activateProject(nested));
      expect(await runWithSession(session, () => core.unwatchProject(nested))).toMatchObject({
        removed: true,
        watching: false,
      });
      await runWithSession(session, () => core.activateProject(second));
      expect(await runWithSession(session, () => core.unwatchProject(first))).toMatchObject({
        removed: false,
        watching: false,
      });

      // A stale watcher would reactivate the first project on this write.
      writeFileSync(
        join(first, ".dshenv.toml"),
        ["[project]", "name = 'switch-first'", "[env]", "SWITCH = 'stale'"].join("\n"),
      );
      await new Promise((resolve) => setTimeout(resolve, 450));
      expect((await runWithSession(session, () => core.currentProject())).active?.scope).toBe(
        "project:switch-second",
      );
    } finally {
      await core.dispose();
    }
  });

  it("lets a panel leave a watcher that a host session still owns", async () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    writeFileSync(
      file,
      ["[project]", "name = 'panel-shared'", "[env]", "PANEL = 'one'"].join("\n"),
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const session = {};
    try {
      await runWithSession(session, () => core.activateProject(root));
      // A repeated activation reuses the same owner and the same watcher.
      await runWithSession(session, () => core.activateProject(root));
      // A panel release without a panel interest is a no-op, not a close.
      expect(await core.unwatchProject(root)).toMatchObject({ removed: false, watching: true });
      await core.activateProject(root);
      expect(await core.unwatchProject(root)).toMatchObject({ removed: true, watching: true });

      writeFileSync(
        file,
        ["[project]", "name = 'panel-shared'", "[env]", "PANEL = 'two'"].join("\n"),
      );
      await waitFor(
        async () =>
          (await runWithSession(session, () => core.get("PANEL", "project:panel-shared"))).value ===
          "two",
      );
    } finally {
      await core.dispose();
    }
  });

  it("moves a project pointer when the host replaces a session object", async () => {
    const root = temp();
    writeFileSync(
      join(root, ".dshenv.toml"),
      ["[project]", "name = 'session-replace'", "[env]", "REPLACE = 'on'"].join("\n"),
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const first = { id: "replace-me" };
    const second = { id: "replace-me" };
    try {
      await runWithSession(first, () => core.activateProject(root));
      expect(
        (await core.runInSession("replace-me", () => core.currentProject())).active?.scope,
      ).toBe("project:session-replace");
      await runWithSession(second, () => core.activateProject(root));
      expect(
        (await core.runInSession("replace-me", () => core.currentProject())).active?.scope,
      ).toBe("project:session-replace");
    } finally {
      await core.dispose();
    }
  });

  it("caps synthetic panel session stubs", async () => {
    const root = temp();
    writeFileSync(
      join(root, ".dshenv.toml"),
      ["[project]", "name = 'stub-cap'", "[env]", "STUB = 'on'"].join("\n"),
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    try {
      await core.runInSession("stub-0", () => core.activateProject(root));
      for (let index = 1; index <= 128; index += 1) {
        await core.runInSession(`stub-${index}`, () => undefined);
      }
      // The oldest stub and its pointer were evicted; a later request for the
      // same id must not fall back to the global active project.
      expect(
        (await core.runInSession("stub-0", () => core.currentProject())).active,
      ).toBeUndefined();
    } finally {
      await core.dispose();
    }
  });

  it("keeps a shared watcher alive until the last session releases it", async () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    writeFileSync(
      file,
      ["[project]", "name = 'shared-watch'", "[env]", "SHARED = 'one'"].join("\n"),
    );
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const sessionA = {};
    const sessionB = {};
    try {
      await runWithSession(sessionA, () => core.activateProject(root));
      await runWithSession(sessionB, () => core.activateProject(root));

      expect(await runWithSession(sessionA, () => core.deactivateProject())).toBe(true);
      expect((await runWithSession(sessionB, () => core.currentProject())).active?.scope).toBe(
        "project:shared-watch",
      );
      // A did not own the global "last activation" hint (B activated later),
      // so deactivating A must not clear what the panel sees.
      expect((await core.currentProject()).active?.scope).toBe("project:shared-watch");

      writeFileSync(
        file,
        ["[project]", "name = 'shared-watch'", "[env]", "SHARED = 'two'"].join("\n"),
      );
      await waitFor(
        async () =>
          (await runWithSession(sessionB, () => core.get("SHARED", "project:shared-watch")))
            .value === "two",
      );

      // A no longer owns the watcher; releasing from A is a no-op, while the
      // last owner (B) really removes it.
      expect(await runWithSession(sessionA, () => core.unwatchProject(root))).toMatchObject({
        removed: false,
        watching: true,
      });
      expect(await runWithSession(sessionB, () => core.unwatchProject(root))).toMatchObject({
        removed: true,
        watching: false,
      });
    } finally {
      await core.dispose();
    }
  });

  it("can preview the plan without committing project entries", async () => {
    const root = temp();
    writeFileSync(join(root, ".dshenv.toml"), "[env]\nPREVIEW_ONLY = '1'\n");
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const result = await core.activateProject(root, { apply: false });
    expect(result.plan?.diff.some((row) => row.key === "PREVIEW_ONLY")).toBe(true);
    expect((await core.resolve(result.project.id)).values.PREVIEW_ONLY).toBeUndefined();
    expect((await core.currentProject()).active?.scope).toBe(result.project.id);
    await core.dispose();
  });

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

describe("project file edge cases", () => {
  const file = join(temp(), ".dshenv.toml");
  it("rejects malformed syntax, limits and unsupported keys", () => {
    expect(() => parseProjectFile("[bad\nname='x'", file)).toThrow(/invalid table header/u);
    expect(() => parseProjectFile("[project]\nname='x'\nunknown='y'\n", file)).toThrow(
      /unsupported \[project\] key/u,
    );
    expect(() => parseProjectFile("[project]\nglobs='x'\n", file)).toThrow(/array must start/u);
    expect(() => parseProjectFile("[project]\nglobs=['a','b']\nglobs=['c']\n", file)).toThrow(
      /duplicate key: globs/u,
    );
    expect(() => parseProjectFile("name='x'", file)).toThrow(/must be inside \[project\]/u);
    expect(() => parseProjectFile("[env]\nFOO=\n", file)).toThrow(/missing value/u);
    expect(() => parseProjectFile("[env]\nFOO='a'\nFOO='b'\n", file)).toThrow(
      /duplicate environment variable/u,
    );
    expect(() => parseProjectFile('[env]\nFOO="\\q"\n', file)).toThrow(/invalid escape sequence/u);
    expect(() => parseProjectFile("[env]\nFOO='open\n", file)).toThrow(/unterminated/u);
    expect(() => parseProjectFile("[env]\nFOO='a' 'b'\n", file)).toThrow(/unexpected characters/u);
    expect(() => parseProjectFile("[project]\nname='///'\n", file)).toThrow(
      /project name is empty/u,
    );
    expect(() => parseProjectFile("[project]\nname='x'\nglobs=[]\n", file)).not.toThrow();
  });

  it("enforces file, glob and env limits", () => {
    const tooBig = "#" + "x".repeat(64 * 1024);
    expect(() => parseProjectFile(tooBig, file)).toThrow(/file exceeds/u);
    const manyGlobs = Array.from({ length: 65 }, (_, i) => `"g${i}"`).join(",");
    expect(() => parseProjectFile(`[project]\nglobs=[${manyGlobs}]\n`, file)).toThrow(
      /globs exceeds/u,
    );
    const manyEnv = Array.from({ length: 257 }, (_, i) => `K${i}="v"`).join("\n");
    expect(() => parseProjectFile(`[env]\n${manyEnv}\n`, file)).toThrow(/\[env\] exceeds/u);
    const crlf = parseProjectFile("[project]\r\nname='win'\r\n", file);
    expect(crlf.name).toBe("win");
  });
});
