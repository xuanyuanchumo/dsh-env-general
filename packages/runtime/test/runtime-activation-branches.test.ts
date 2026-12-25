import { mkdir, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { keyId } from "dsh-env-core";
import { Config, EnvRuntimeService } from "../src/index.js";

import {
  cleanupServiceCoverage,
  dataDir,
  internals,
  runtime,
  setup,
} from "./service-coverage-support.js";
import type { VerifyOptions } from "./service-coverage-support.js";
afterEach(cleanupServiceCoverage);
describe("activation verification branches", () => {
  it("skips verification when the core exposes no snapshots", async () => {
    const dir = await dataDir("dsh-env-verify-bare-");
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir: dir, offline: true, runtimes: [runtime({ root: join(dir, "go") })] }),
    );
    const result = await internals(service).verifyActivation(
      runtime({ root: join(dir, "go") }),
      "project",
      {
        home: join(dir, "home"),
        segment: join(dir, "home", "bin"),
        version: "1.2.3",
        actor: "test",
        kind: "native",
        verifyVersion: false,
      },
    );
    expect(result).toEqual({ warnings: ["核心未暴露快照能力，跳过写后校验"] });
  });

  it("handles an empty PATH and default expected segments", async () => {
    const dir = await dataDir("dsh-env-verify-empty-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    await mkdir(target, { recursive: true });
    const { service, state } = setup(dir, [runtime({ root })]);
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    const api = internals(service);
    const base: VerifyOptions = {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      verifyVersion: false,
    };
    await expect(api.verifyActivation(runtime({ root }), "project", base)).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("(空)"),
    });

    state.values[keyId("PATH")] = { value: target };
    const result = await api.verifyActivation(runtime({ root }), "project", {
      ...base,
      segments: [target],
    });
    expect(result.warnings).toEqual([]);
  });

  it("warns when PATH has no executable and falls back when ledger read fails", async () => {
    const dir = await dataDir("dsh-env-verify-warn-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    await mkdir(target, { recursive: true });
    const { service, core, state } = setup(dir, [runtime({ root })]);
    core.ledger.mockRejectedValueOnce(new Error("ledger unavailable"));
    state.values[keyId("PATH")] = { value: join(dir, "other") };
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    const result = await internals(service).verifyActivation(runtime({ root }), "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: join(dir, "other"),
      verifyVersion: false,
    });
    expect(result.warnings.join(" ")).toContain("没有找到");
  });

  it("rejects a higher-priority winner, missing home and mismatched aux keys", async () => {
    const dir = await dataDir("dsh-env-verify-guards-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    const other = join(dir, "other");
    await mkdir(target, { recursive: true });
    await mkdir(other, { recursive: true });
    await writeFile(join(other, "go"), "");
    const { service, state } = setup(dir, [runtime({ root })]);
    state.values[keyId("PATH")] = { value: other };
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    const api = internals(service);
    const spec = runtime({ root });
    const base: VerifyOptions = {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: other,
      verifyVersion: false,
    };
    await expect(api.verifyActivation(spec, "project", base)).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("PATH 首位"),
    });

    state.values[keyId("PATH")] = { value: target };
    delete state.values[keyId("DSH_GO_HOME")];
    await expect(
      api.verifyActivation(spec, "project", { ...base, expectedPath: target }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("写入后未读回"),
    });

    state.values[keyId("DSH_GO_HOME")] = { value: join(dir, "wrong") };
    await expect(
      api.verifyActivation(spec, "project", { ...base, expectedPath: target }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("回读为"),
    });

    state.values[keyId("DSH_GO_HOME")] = { value: target };
    await expect(
      api.verifyActivation(spec, "project", {
        ...base,
        expectedPath: target,
        extra: { GOROOT: target },
      }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("GOROOT 写入后未读回"),
    });

    state.values[keyId("GOROOT")] = { value: other };
    await expect(
      api.verifyActivation(spec, "project", {
        ...base,
        expectedPath: target,
        extra: { GOROOT: target },
      }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("GOROOT 回读为"),
    });
  });

  it("rejects PATH order mismatches and reports unparsable or missing binaries", async () => {
    const dir = await dataDir("dsh-env-verify-path-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    const other = join(dir, "other");
    const third = join(dir, "third");
    for (const path of [target, other, third]) await mkdir(path, { recursive: true });
    const { service, state } = setup(dir, [runtime({ root })]);
    const api = internals(service);
    const spec = runtime({ root });
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    state.values[keyId("PATH")] = { value: `${target};${other}` };

    await expect(
      api.verifyActivation(spec, "project", {
        home: target,
        segment: target,
        version: "1.2.3",
        actor: "test",
        kind: "native",
        expectedPath: target,
        verifyVersion: false,
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("期望") });

    await expect(
      api.verifyActivation(spec, "project", {
        home: target,
        segment: target,
        version: "1.2.3",
        actor: "test",
        kind: "native",
        expectedPath: `${target};${third}`,
        verifyVersion: false,
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("期望") });

    state.values[keyId("PATH")] = { value: target };
    const missing = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(missing.warnings.join(" ")).toContain("未找到");

    await writeFile(join(target, "go"), "");
    vi.spyOn(api, "tryVersion").mockResolvedValue("nightly");
    const unparsable = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(unparsable.warnings.join(" ")).toContain("无法从输出识别版本");

    vi.spyOn(api, "tryVersion").mockResolvedValue(undefined);
    const failed = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(failed.warnings.join(" ")).toContain("无法执行");

    vi.spyOn(api, "tryVersion").mockResolvedValue("2.0.0");
    await expect(
      api.verifyActivation(spec, "project", {
        home: target,
        segment: target,
        version: "1.2.3",
        actor: "test",
        kind: "native",
        expectedPath: target,
      }),
    ).rejects.toMatchObject({ code: "E_VERIFY_FAILED", message: expect.stringContaining("期望") });

    vi.spyOn(api, "tryVersion").mockResolvedValue("1.2.3");
    const verified = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(verified.reported).toBe("1.2.3");
  });
});
describe("rollback helpers", () => {
  it("appends notes without losing error kinds", () => {
    const { service } = setup(join("C:\\", "dsh-env-notes"), []);
    const api = internals(service);
    const original = new Error("boom");
    expect(api.withNotes(original, [])).toBe(original);

    const envError = api.withNotes(Object.assign(new Error("bad"), { code: "E_TEST" }), [
      "rolled back",
    ]) as Error & { code?: string };
    expect(envError.message).toContain("rolled back");
    expect(envError.code).toBe("E_TEST");

    const plain = new Error("plain");
    expect(api.withNotes(plain, ["note"])).toBe(plain);
    expect(plain.message).toContain("note");
    expect(api.withNotes("text", ["note"])).toBe("text");
  });

  it("finds the newest snapshot and reports rollback failures", async () => {
    const { service, core, state } = setup(join("C:\\", "dsh-env-snap"), []);
    const api = internals(service);
    expect(await api.newestSnapshot("project", [])).toBeUndefined();
    state.refs = ["a"];
    expect(await api.newestSnapshot("project", [])).toBe("a");
    state.refs = ["a", "b"];
    expect(await api.newestSnapshot("project", ["a"])).toBe("b");
    state.refs = ["a"];
    expect(await api.newestSnapshot("project", ["a"])).toBe("a");

    state.refs = [];
    expect(await api.undoActivation("project", [], ["PATH"])).toEqual(["没有可用快照，未回滚"]);

    state.refs = ["snap"];
    core.rollback.mockRejectedValueOnce(new Error("rollback down"));
    const failed = await api.undoActivation("project", [], ["PATH"]);
    expect(failed.join(" ")).toContain("失败");

    core.rollback.mockResolvedValue(undefined);
    vi.spyOn(api, "syncScopeKeys").mockRejectedValue(new Error("sync down"));
    const unsynced = await api.undoActivation("project", [], ["PATH"]);
    expect(unsynced.join(" ")).toContain("同步系统环境失败");

    vi.spyOn(api, "syncScopeKeys").mockResolvedValue(undefined);
    expect(await api.undoActivation("project", [], ["PATH"])).toEqual(["已回滚到快照 snap"]);
  });
});
