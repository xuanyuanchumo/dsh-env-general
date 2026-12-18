import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvError } from "dsh-env-core";
import {
  EnvSystemService,
  guardSystemWrite,
  inspectPathValue,
  isProtectedKey,
  protectedKeys,
  type EnvSystemDeps,
} from "../src/index.js";

const config = {
  allowSystemWrite: false,
  pathLedger: true,
  protectCriticalKeys: true,
  sanitizeEnv: true,
};

function unsafe(fn: () => unknown): EnvError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(EnvError);
    return error as EnvError;
  }
  throw new Error("expected the guard to throw");
}

describe("system write guard", () => {
  it("names the protected keys of each platform", () => {
    expect(protectedKeys("win32")).toContain("SystemRoot");
    expect(protectedKeys("linux")).toContain("HOME");
    expect(isProtectedKey("win32", "systemroot")).toBe(true);
    expect(isProtectedKey("linux", "HOME")).toBe(true);
    expect(isProtectedKey("linux", "JAVA_HOME")).toBe(false);
  });

  it("accepts an ordinary write", () => {
    expect(
      guardSystemWrite("win32", { set: { JAVA_HOME: "C:\\Java" }, unset: ["OLD"] }, {}),
    ).toEqual([]);
  });

  it("refuses to change or remove a protected variable", () => {
    const change = unsafe(() =>
      guardSystemWrite(
        "win32",
        { set: { SystemRoot: "D:\\Windows" }, unset: [] },
        { SystemRoot: "C:\\Windows" },
      ),
    );
    expect(change.code).toBe("E_UNSAFE_WRITE");
    expect(change.details).toMatchObject({ reason: "protected-key" });

    const remove = unsafe(() =>
      guardSystemWrite("win32", { set: {}, unset: ["ComSpec"] }, { ComSpec: "cmd.exe" }),
    );
    expect(remove.details).toMatchObject({ reason: "protected-key" });
  });

  it("allows an idempotent rewrite of a protected value", () => {
    expect(() =>
      guardSystemWrite(
        "win32",
        { set: { SystemRoot: "C:\\Windows" }, unset: [] },
        { SystemRoot: "C:\\Windows" },
      ),
    ).not.toThrow();
  });

  it("lets an operator turn the critical-key policy off", () => {
    expect(() =>
      guardSystemWrite(
        "win32",
        { set: { SystemRoot: "D:\\Windows" }, unset: [] },
        { SystemRoot: "C:\\Windows" },
        { protectCriticalKeys: false },
      ),
    ).not.toThrow();
  });

  it("rejects malformed names, control characters, and oversized values", () => {
    expect(unsafe(() => guardSystemWrite("win32", { set: { "A/B": "1" }, unset: [] })).code).toBe(
      "E_VALUE_INVALID",
    );
    expect(unsafe(() => guardSystemWrite("win32", { set: { A: "x\ny" }, unset: [] })).code).toBe(
      "E_VALUE_INVALID",
    );
    expect(
      unsafe(() => guardSystemWrite("win32", { set: { A: "x".repeat(40_000) }, unset: [] }, {}))
        .code,
    ).toBe("E_VALUE_INVALID");
  });

  it("refuses to remove PATH", () => {
    const error = unsafe(() =>
      guardSystemWrite("win32", { set: {}, unset: ["Path"] }, { Path: "C:\\Windows" }),
    );
    expect(error.details).toMatchObject({ reason: "path-removal" });
  });

  it("refuses relative, quoted, expanding, and duplicated PATH additions", () => {
    const before = { PATH: "C:\\Windows\\system32;C:\\Tools" };
    expect(
      unsafe(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: "bin;C:\\Windows\\system32;C:\\Tools" }, unset: [] },
          before,
        ),
      ).details,
    ).toMatchObject({ reason: "path-segment" });
    expect(
      unsafe(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: '"C:\\Evil";C:\\Windows\\system32;C:\\Tools' }, unset: [] },
          before,
        ),
      ).details,
    ).toMatchObject({ reason: "path-segment" });
    expect(
      unsafe(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: "%TEMP%;C:\\Windows\\system32;C:\\Tools" }, unset: [] },
          before,
        ),
      ).details,
    ).toMatchObject({ reason: "path-segment" });
    expect(
      unsafe(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: "C:\\Tools;C:\\Windows\\system32;C:\\Tools" }, unset: [] },
          before,
        ),
      ).details,
    ).toMatchObject({ reason: "path-duplicate" });
  });

  it("accepts an absolute addition and keeps the critical directories", () => {
    expect(
      guardSystemWrite(
        "win32",
        { set: { PATH: "D:\\Runtimes\\node;C:\\Windows\\system32;C:\\Tools" }, unset: [] },
        { PATH: "C:\\Windows\\system32;C:\\Tools" },
      ),
    ).toEqual([]);
  });

  it("refuses to drop a system directory from PATH", () => {
    const error = unsafe(() =>
      guardSystemWrite(
        "win32",
        { set: { PATH: "C:\\Tools" }, unset: [] },
        { PATH: "%SystemRoot%\\system32;C:\\Tools" },
      ),
    );
    expect(error.details).toMatchObject({ reason: "path-critical-segment" });
  });

  it("refuses an empty PATH and a PATH above the hard limit", () => {
    expect(
      unsafe(() => guardSystemWrite("win32", { set: { PATH: "  " }, unset: [] }, {})).details,
    ).toMatchObject({ reason: "path-empty" });
    expect(
      unsafe(() =>
        guardSystemWrite("win32", { set: { PATH: `C:\\${"x".repeat(40_000)}` }, unset: [] }, {}),
      ).details,
    ).toMatchObject({ reason: "path-too-long" });
  });

  it("rejects a new empty PATH segment but tolerates an existing trailing separator", () => {
    expect(
      unsafe(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: "C:\\A;;C:\\B" }, unset: [] },
          { PATH: "C:\\A;C:\\B" },
        ),
      ).details,
    ).toMatchObject({ reason: "path-empty-segment" });
    expect(() =>
      guardSystemWrite(
        "win32",
        { set: { PATH: "C:\\A;C:\\B;" }, unset: [] },
        { PATH: "C:\\A;C:\\B;" },
      ),
    ).not.toThrow();
  });

  it("matches protected Windows keys case-insensitively against the snapshot", () => {
    expect(() =>
      guardSystemWrite(
        "win32",
        { set: { SYSTEMROOT: "C:\\Windows" }, unset: [] },
        { SystemRoot: "C:\\Windows" },
      ),
    ).not.toThrow();
  });
  it("warns above the legacy PATH line without blocking", () => {
    const long = `C:\\${"a".repeat(9_000)}`;
    const warnings = guardSystemWrite("win32", { set: { PATH: long }, unset: [] }, {});
    expect(warnings.join(" ")).toContain("truncate");
  });

  it("refuses a PATH value that splits into no segments", () => {
    expect(
      unsafe(() => guardSystemWrite("win32", { set: { PATH: ";;" }, unset: [] }, { PATH: "C:\\A" }))
        .details,
    ).toMatchObject({ reason: "path-empty" });
  });

  it("refuses device namespaces and parent traversal in new segments", () => {
    const before = { PATH: "C:\\Windows\\system32" };
    expect(
      unsafe(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: "\\\\?\\C:\\evil;C:\\Windows\\system32" }, unset: [] },
          before,
        ),
      ).details,
    ).toMatchObject({ reason: "path-segment" });
    expect(
      unsafe(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: "..\\evil;C:\\Windows\\system32" }, unset: [] },
          before,
        ),
      ).details,
    ).toMatchObject({ reason: "path-segment" });
  });

  it("warns when duplicates already exist and are preserved", () => {
    const warnings = guardSystemWrite(
      "win32",
      { set: { PATH: "C:\\A;C:\\A" }, unset: [] },
      { PATH: "C:\\A;C:\\A" },
    );
    expect(warnings.join(" ")).toContain("duplicate");
  });

  it("protects POSIX keys when the write has no previous value", () => {
    expect(
      unsafe(() => guardSystemWrite("linux", { set: { HOME: "/tmp" }, unset: [] }, {})).details,
    ).toMatchObject({ reason: "protected-key" });
  });
  it("allows $HOME and DSH_* expansions on POSIX but blocks command substitution", () => {
    expect(() =>
      guardSystemWrite(
        "linux",
        { set: { PATH: "/usr/bin:$HOME/bin:$DSH_NODE_HOME/bin" }, unset: [] },
        { PATH: "/usr/bin" },
      ),
    ).not.toThrow();
    expect(
      unsafe(() =>
        guardSystemWrite(
          "linux",
          { set: { PATH: "/usr/bin:/usr/bin$(id)" }, unset: [] },
          { PATH: "/usr/bin" },
        ),
      ).details,
    ).toMatchObject({ reason: "path-segment" });
  });
});

describe("PATH inspection", () => {
  const statDirectory = async (path: string) => {
    if (path === "/tmp") return { isDirectory: () => true, mode: 0o1777 };
    if (path === "/usr/bin") return { isDirectory: () => true, mode: 0o755 };
    if (path === "/missing") return { isDirectory: () => false, mode: 0o644 };
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  };

  it("reports duplicates, relative segments, staging directories, and missing paths", async () => {
    const report = await inspectPathValue("linux", "/usr/bin:/tmp:bin:/usr/bin:/missing", {
      statPath: statDirectory,
    });
    expect(report.risk).toBe("high");
    const codes = report.findings.map((item) => item.code);
    expect(codes).toContain("relative-segment");
    expect(codes).toContain("staging-directory");
    expect(codes).toContain("duplicate-segment");
    expect(codes).toContain("missing-directory");
    expect(codes).toContain("world-writable-directory");
    expect(report.segments).toBe(5);
  });

  it("flags quoted absolute segments without calling them relative", async () => {
    const report = await inspectPathValue("win32", '"C:\\Tools"', {
      statPath: async () => ({ isDirectory: () => true, mode: 0o755 }),
    });
    const codes = report.findings.map((item) => item.code);
    expect(codes).toContain("quoted-segment");
    expect(codes).not.toContain("relative-segment");
  });

  it("flags expandable segments and skips stat before expansion", async () => {
    const statPath = vi.fn(async () => ({ isDirectory: () => true, mode: 0o755 }));
    const report = await inspectPathValue("win32", "%SystemRoot%\\system32", { statPath });
    expect(report.findings.map((item) => item.code)).toContain("expandable-segment");
    expect(statPath).not.toHaveBeenCalled();
  });

  it("flags empty segments produced by repeated separators", async () => {
    const report = await inspectPathValue("linux", "/usr/bin::/tmp", {
      statPath: statDirectory,
    });
    expect(report.findings.map((item) => item.code)).toContain("empty-segment");
  });
  it("defaults to the real filesystem when no stat probe is injected", async () => {
    const report = await inspectPathValue("linux", "/usr/bin");
    expect(report.segments).toBe(1);
  });
  it("keeps a clean PATH at ok", async () => {
    const report = await inspectPathValue("linux", "/usr/bin", { statPath: statDirectory });
    expect(report).toMatchObject({ risk: "ok", findings: [], segments: 1 });
  });

  it("flags an oversized PATH without returning its value", async () => {
    const long = `/${"a".repeat(9_000)}`;
    const report = await inspectPathValue("linux", long, { statPath: statDirectory });
    expect(report.findings.map((item) => item.code)).toContain("too-long");
  });
});

describe("safety report", () => {
  function deps(platform: NodeJS.Platform): EnvSystemDeps {
    return {
      platform,
      readWindows: vi.fn(async () => ({ Path: "C:\\Windows\\system32;C:\\Tools" })),
      writeWindows: vi.fn(async () => undefined),
      readPosix: vi.fn(async () => ({ PATH: "/usr/bin:/tmp" })),
      writePosix: vi.fn(async () => undefined),
      statPath: vi.fn(async () => ({ isDirectory: () => true, mode: 0o755 })),
      isElevated: vi.fn(async () => false),
    };
  }

  it("summarizes the guard without leaking values", async () => {
    const service = new EnvSystemService(new Context(), config, deps("win32"));
    const report = await service.safetyReport();
    expect(report.guard).toBe("strict");
    expect(report.protectedKeys).toContain("SystemRoot");
    expect(report.paths).toHaveLength(2);
    expect(report.paths.every((row) => row.present)).toBe(true);
    expect(report.risk).toBe("ok");
    expect(JSON.stringify(report)).not.toContain("C:\\\\Tools");
  });

  it("raises the risk when a scope holds a relative PATH segment", async () => {
    const service = new EnvSystemService(new Context(), config, {
      ...deps("linux"),
      readPosix: vi.fn(async () => ({ PATH: "/usr/bin:bin" })),
    });
    const report = await service.safetyReport();
    expect(report.risk).toBe("high");
    expect(report.paths[0]?.findings.map((item) => item.code)).toContain("relative-segment");
  });
});
