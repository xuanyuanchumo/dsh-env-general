import { describe, expect, it } from "vitest";
import { compareVersions, parseVersionName, selectVersion } from "../src/index.js";

describe("version name and comparison edges", () => {
  it("needs a family hint for vendor-style names", () => {
    expect(parseVersionName("jdk-17")).toBeUndefined();
    expect(parseVersionName("jdk-17", "java")).toBe("17.0.0");
    expect(parseVersionName("python310", "python")).toBe("3.10.0");
    expect(parseVersionName("go1.22", "go")).toBe("1.22.0");
  });

  it("treats numerically equal cores and mixed prerelease ids correctly", () => {
    expect(compareVersions("1.0.0", "01.0.0")).toBe(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-1")).toBe(1);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBe(-1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha")).toBe(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
    expect(compareVersions("1.0.0-beta", "1.0.0-alpha")).toBe(1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareVersions("1.0.0-alpha.1", "1.0.0-alpha")).toBe(1);
  });

  it("returns undefined when no selector matches", () => {
    expect(selectVersion([{ version: "1.0.0" }], "  ")).toBeUndefined();
    expect(selectVersion([{ version: "1.0.0" }], "9.9.9")).toBeUndefined();
    expect(selectVersion([{ version: "1.0.0" }], "lts")).toBeUndefined();
    expect(selectVersion([{ version: "1.0.0" }], "nightly")).toBeUndefined();
    expect(selectVersion([{ version: "1.0.0" }], "not a version")).toBeUndefined();

    const prerelease = [{ version: "2.0.0-rc.1" }];
    expect(selectVersion(prerelease, "latest")).toBeUndefined();
    expect(selectVersion(prerelease, "stable")).toBeUndefined();
    expect(selectVersion([{ version: "1.0.0", channel: "nightly" }], "latest")).toBeUndefined();
  });

  it("matches explicit channels and stable rows", () => {
    const rows = [
      { version: "2.0.0-rc.1", channel: "next" },
      { version: "1.2.0", channel: "latest" },
      { version: "1.1.0", lts: true },
    ];
    expect(selectVersion(rows, "latest")?.row.version).toBe("1.2.0");
    expect(selectVersion(rows, "lts")?.row.version).toBe("1.1.0");
    expect(selectVersion(rows, "stable")?.row.version).toBe("1.2.0");
    expect(selectVersion(rows, "next")?.row.version).toBe("2.0.0-rc.1");
    expect(selectVersion(rows, "1.2")?.matchedBy).toBe("prefix");
  });
});
