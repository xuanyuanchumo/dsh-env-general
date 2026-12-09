import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
    } finally {
      await core.dispose();
    }
  });
});
