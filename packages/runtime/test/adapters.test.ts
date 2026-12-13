import { describe, expect, it } from "vitest";
import {
  adapterAvailable,
  adapterBinSubdir,
  adapterEnvPatch,
  adapterInstalled,
  adapterInstall,
  adapterRemove,
  isSafeVersion,
  parseNvmList,
  parseNvmRemote,
  parseNvmRoot,
  parsePyenvRemote,
  parsePyenvVersions,
  parseGvmRemote,
  parseSdkmanInstalled,
  parseSdkmanRemote,
  parseRustupToolchains,
  resolveToolchain,
  type RunCommand,
} from "../src/adapters.js";

describe("adapter parsers", () => {
  it("parses nvm list with the active marker", () => {
    const text = `    24.14.0\n  * 22.22.1 (Currently using 64-bit executable)\n-> v20.11.1\n    18.19.0\n`;
    expect(parseNvmList(text)).toEqual(["24.14.0", "22.22.1", "20.11.1", "18.19.0"]);
  });

  it("parses the nvm root path", () => {
    expect(parseNvmRoot("Current Root: D:\\JetBrains\\nodejs\n")).toBe("D:\\JetBrains\\nodejs");
    expect(parseNvmRoot("D:\\nvm\n")).toBe("D:\\nvm");
  });

  it("parses nvm remote releases and drops LTS labels", () => {
    const text = "       v24.11.0   (LTS: Jod)\n       v23.4.0\n";
    expect(parseNvmRemote(text)).toEqual(["24.11.0", "23.4.0"]);
  });

  it("parses pyenv versions without aliases", () => {
    const text = "3.12.7\n3.11.9\nsystem\n3.12.7/envs/demo\n";
    expect(parsePyenvVersions(text)).toEqual(["3.12.7", "3.11.9"]);
  });

  it("parses pyenv remote versions and skips the heading", () => {
    const text = "Available versions:\n  3.12.7\n  3.11.9\n";
    expect(parsePyenvRemote(text)).toEqual(["3.12.7", "3.11.9"]);
  });

  it("parses rustup toolchains and resolves a channel", () => {
    const text =
      "stable-x86_64-pc-windows-msvc (active, default)\nnightly-x86_64-pc-windows-msvc\n";
    const rows = parseRustupToolchains(text);
    expect(rows).toEqual(["stable-x86_64-pc-windows-msvc", "nightly-x86_64-pc-windows-msvc"]);
    expect(resolveToolchain(rows, "stable")).toBe("stable-x86_64-pc-windows-msvc");
    expect(resolveToolchain(rows, "1.94.0")).toBe("1.94.0");
  });

  it("parses SDKMAN java candidates and installed directories", () => {
    const text = `Available Java Versions for Linux 64bit
 Temurin 21.0.5-tem 21.0.5+11-LTS
 Amazon 17.0.15-amzn 17.0.15+6-LTS
`;
    expect(parseSdkmanRemote(text)).toEqual(["21.0.5-tem", "17.0.15-amzn"]);
    expect(parseSdkmanInstalled(["21.0.5-tem", "current", "17.0.15-amzn", "tmp"])).toEqual([
      "21.0.5-tem",
      "17.0.15-amzn",
    ]);
  });

  it("parses gvm versions with and without the go prefix", () => {
    expect(parseGvmRemote("go1.23.4\ngo1.22.9\n1.21.13\n")).toEqual([
      "1.23.4",
      "1.22.9",
      "1.21.13",
    ]);
  });

  it("rejects unsafe version ids", () => {
    expect(isSafeVersion("24.11.0")).toBe(true);
    expect(isSafeVersion("stable")).toBe(true);
    expect(isSafeVersion("../24.11.0")).toBe(false);
    expect(isSafeVersion("-rf")).toBe(false);
    expect(isSafeVersion("24 11")).toBe(false);
  });

  it("reports manager-specific env and bin layout", () => {
    expect(adapterEnvPatch("pyenv", "3.12.7")).toEqual({ PYENV_VERSION: "3.12.7" });
    expect(adapterEnvPatch("pyenv-win", "3.12.7")).toMatchObject({ PYENV_VERSION: "3.12.7" });
    expect(adapterEnvPatch("fnm", "22.22.1")).toMatchObject({ FNM_DIR: expect.any(String) });
    expect(adapterEnvPatch("volta", "22.22.1")).toMatchObject({ VOLTA_HOME: expect.any(String) });
    expect(adapterEnvPatch("rustup", "stable")).toMatchObject({ RUSTUP_TOOLCHAIN: "stable" });
    expect(typeof adapterEnvPatch("rustup", "stable").CARGO_HOME).toBe("string");
    expect(typeof adapterEnvPatch("sdkman", "21.0.5-tem").SDKMAN_CANDIDATES_DIR).toBe("string");
    expect(typeof adapterEnvPatch("gvm", "1.23.4").GVM_ROOT).toBe("string");
    expect(adapterBinSubdir("nvm", "win32")).toBe("");
    expect(adapterBinSubdir("nvm", "linux")).toBe("bin");
    expect(adapterBinSubdir("fnm", "win32")).toBe("");
    expect(adapterBinSubdir("fnm", "linux")).toBe("bin");
    expect(adapterBinSubdir("volta", "linux")).toBe("bin");
    expect(adapterBinSubdir("pyenv-win", "win32")).toBe("");
    expect(adapterBinSubdir("pyenv-win", "linux")).toBe("bin");
    expect(adapterBinSubdir("pyenv")).toBe("bin");
    expect(adapterBinSubdir("sdkman")).toBe("bin");
    expect(adapterBinSubdir("gvm")).toBe("bin");
    expect(adapterBinSubdir("rustup")).toBe("bin");
  });
});

describe("adapter probing", () => {
  const run =
    (outputs: Record<string, string>): RunCommand =>
    async (command, args) => {
      const key = `${command} ${args.join(" ")}`;
      if (!(key in outputs)) throw new Error(`unexpected command: ${key}`);
      return { stdout: outputs[key] ?? "", stderr: "" };
    };

  it("reads installed versions through the manager", async () => {
    const fake = run({
      "nvm list": "    24.14.0\n  * 22.22.1\n",
      "pyenv versions --bare --skip-aliases": "3.12.7\nsystem\n",
      "rustup toolchain list": "stable-x86_64-pc-windows-msvc (active)\n",
    });
    expect(await adapterInstalled("nvm", fake)).toEqual(["24.14.0", "22.22.1"]);
    expect(await adapterInstalled("pyenv", fake)).toEqual(["3.12.7"]);
    expect(await adapterInstalled("rustup", fake)).toEqual(["stable-x86_64-pc-windows-msvc"]);
  });

  it("treats a missing manager as unavailable", async () => {
    const fake: RunCommand = async () => {
      throw new Error("ENOENT");
    };
    expect(await adapterAvailable("rustup", fake)).toBe(false);
    expect(await adapterAvailable("native", fake)).toBe(true);
  });

  it("routes install and remove through nvm", async () => {
    const calls: string[] = [];
    const fake: RunCommand = async (command, args) => {
      calls.push(`${command} ${args.join(" ")}`);
      if (args[0] === "root") return { stdout: "Current Root: D:\\nodejs\n", stderr: "" };
      return { stdout: "", stderr: "" };
    };
    await adapterInstall("nvm", "24.11.0", fake, { timeoutMs: 1_000 });
    await adapterRemove("nvm", "24.11.0", fake, 1_000);
    expect(calls).toContain("nvm install 24.11.0");
    expect(calls).toContain("nvm uninstall 24.11.0");
  });
});
