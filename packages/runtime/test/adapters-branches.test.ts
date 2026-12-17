import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  adapterBinSubdir,
  adapterEnvPatch,
  adapterInstalled,
  adapterRemote,
  adapterRoot,
  adapterVersionPath,
  parseGvmRemote,
  parseNvmList,
  parseNvmRemote,
  parseNvmRoot,
  parsePyenvRemote,
  parseRustupToolchains,
  parseVoltaList,
  type RunCommand,
} from "../src/adapters.js";

const temporary: string[] = [];
const original = { ...process.env };

afterEach(async () => {
  process.env = { ...original };
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

const failing: RunCommand = async () => {
  throw new Error("manager missing");
};

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

describe("adapter parser gaps", () => {
  it("ignores lines without versions", () => {
    expect(parseNvmList("system\nno version")).toEqual([]);
    expect(parseVoltaList("system\nno v here")).toEqual([]);
    expect(parseNvmRemote("not a release")).toEqual([]);
    expect(parseRustupToolchains("stable-x86_64 (default)\n../escape")).toEqual(["stable-x86_64"]);
    expect(parsePyenvRemote("available versions:\n../escape\n3.12.7")).toEqual(["3.12.7"]);
    expect(parseGvmRemote("*->\nnot-a-version\n1.23.4\ngo1.22")).toEqual(["1.23.4", "1.22"]);
  });

  it("reads a bare absolute nvm root and rejects unknown text", () => {
    const root = process.platform === "win32" ? "C:\\nvm" : "/nvm";
    expect(parseNvmRoot(root)).toBe(root);
    expect(parseNvmRoot("no absolute path")).toBeUndefined();
  });
});

describe("adapter environment fallbacks", () => {
  it("falls back to manager env vars when commands fail", async () => {
    const dir = await temp("dsh-env-adapter-env-");
    process.env = {
      NVM_DIR: join(dir, "nvm"),
      PYENV_ROOT: join(dir, "pyenv"),
      RUSTUP_HOME: join(dir, "rustup"),
      APPDATA: "",
      LOCALAPPDATA: "",
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      ComSpec: process.env.ComSpec,
    };
    await expect(adapterRoot("nvm", failing)).resolves.toBe(join(dir, "nvm"));
    await expect(adapterRoot("pyenv", failing)).resolves.toBe(join(dir, "pyenv"));
    await expect(adapterRoot("rustup", failing)).resolves.toBe(join(dir, "rustup"));
    expect(await adapterRoot("fnm", failing)).toContain("fnm");
    expect((await adapterRoot("volta", failing)).toLowerCase()).toContain("volta");
  });

  it("honours a pyenv-win root that already ends in pyenv-win", async () => {
    const dir = await temp("dsh-env-pyenv-win-");
    process.env.PYENV_ROOT = join(dir, "pyenv-win");
    await expect(adapterRoot("pyenv-win", failing)).resolves.toBe(join(dir, "pyenv-win"));
    process.env.PYENV_ROOT = join(dir, "plain");
    await expect(adapterRoot("pyenv-win", failing)).resolves.toBe(join(dir, "plain", "pyenv-win"));
  });
});

describe("adapter paths and metadata", () => {
  it("prefers an nvm version without the v prefix and a Volta image without it", async () => {
    const dir = await temp("dsh-env-adapter-paths-");
    const nvmDir = join(dir, "nvm");
    await mkdir(join(nvmDir, "v1.2.3"), { recursive: true });
    const run: RunCommand = async (_command, args) => {
      if (args[0] === "root") return { stdout: nvmDir, stderr: "" };
      return { stdout: "", stderr: "" };
    };
    await expect(adapterVersionPath("nvm", "1.2.3", run)).resolves.toBe(join(nvmDir, "v1.2.3"));

    process.env.VOLTA_HOME = join(dir, "volta");
    await mkdir(join(dir, "volta", "tools", "image", "node", "1.2.3"), { recursive: true });
    await expect(adapterVersionPath("volta", "1.2.3", run)).resolves.toBe(
      join(dir, "volta", "tools", "image", "node", "1.2.3"),
    );
  });

  it("reads rustup toolchains and reports empty remote sets", async () => {
    const run: RunCommand = async (_command, args) => {
      if (args[0] === "toolchain") return { stdout: "stable-x86_64\nnightly", stderr: "" };
      return { stdout: "", stderr: "" };
    };
    await expect(adapterInstalled("rustup", run)).resolves.toEqual(["stable-x86_64", "nightly"]);
    await expect(adapterInstalled("native", run)).resolves.toEqual([]);
    await expect(adapterRemote("volta", run, 1_000)).resolves.toEqual([]);
  });

  it("uses CARGO_HOME when set and platform-aware bin layouts", async () => {
    const dir = await temp("dsh-env-adapter-envpatch-");
    process.env.CARGO_HOME = join(dir, "cargo");
    expect(adapterEnvPatch("rustup", "stable")).toMatchObject({
      RUSTUP_TOOLCHAIN: "stable",
      CARGO_HOME: join(dir, "cargo"),
    });
    delete process.env.CARGO_HOME;
    expect(adapterEnvPatch("rustup", "stable").CARGO_HOME).toBe(join(homedir(), ".cargo"));
    expect(adapterBinSubdir("pyenv-win", "linux")).toBe("bin");
    expect(adapterBinSubdir("rustup", "win32")).toBe("bin");
    expect(adapterBinSubdir("native", "win32")).toBe("");
  });
});
