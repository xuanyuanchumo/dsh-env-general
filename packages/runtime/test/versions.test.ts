import { describe, expect, it } from "vitest";
import {
  compareVersions,
  parseIndex,
  parseVersionName,
  selectVersion,
  sortVersions,
} from "../src/index.js";

const rows = [
  { version: "20.11.0" },
  { version: "18.20.0", lts: "Iron" },
  { version: "18.19.0", lts: "Hydrogen" },
  { version: "22.0.0-nightly.1", channel: "nightly" },
];

describe("version ordering", () => {
  it("compares prerelease identifiers numerically, not lexically", () => {
    expect(compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10")).toBe(-1);
    expect(compareVersions("1.0.0-alpha.10", "1.0.0-alpha.2")).toBe(1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBe(1);
    expect(compareVersions("v1.0.0+build.1", "1.0.0+build.2")).toBe(0);
  });

  it("sorts prerelease rows below the matching release", () => {
    const sorted = sortVersions([
      { version: "1.0.0-alpha.10" },
      { version: "1.0.0" },
      { version: "1.0.0-alpha.2" },
    ]);
    expect(sorted.map((row) => row.version)).toEqual(["1.0.0", "1.0.0-alpha.10", "1.0.0-alpha.2"]);
  });

  it("keeps prerelease rows out of prefix matches unless requested", () => {
    const candidates = [{ version: "2.0.0-rc.1" }, { version: "2.0.0" }];
    expect(selectVersion(candidates, "2.0.x")?.row.version).toBe("2.0.0");
    expect(selectVersion(candidates, "2.0.x", { prerelease: true })?.row.version).toBe("2.0.0");
  });
});

describe("vendor directory names", () => {
  it("reads common non-semver names by family without guessing arbitrary digits", () => {
    expect(parseVersionName("jdk-17", "java")).toBe("17.0.0");
    expect(parseVersionName("jdk21.0.2", "java")).toBe("21.0.2");
    expect(parseVersionName("python310", "python")).toBe("3.10.0");
    expect(parseVersionName("python27", "python")).toBe("2.7.0");
    expect(parseVersionName("python-3.12.9", "python")).toBe("3.12.9");
    expect(parseVersionName("go1.22", "go")).toBe("1.22.0");
    expect(parseVersionName("gradle-8.6", "gradle")).toBe("8.6.0");
    expect(parseVersionName("apache-maven-3.9", "maven")).toBe("3.9.0");
    expect(parseVersionName("py310", "python")).toBeUndefined();
    expect(parseVersionName("random310", "python")).toBeUndefined();
    expect(parseVersionName("310", "python")).toBeUndefined();
    expect(parseVersionName("python3100", "python")).toBeUndefined();
  });
});

describe("version request selection", () => {
  it("resolves exact versions and major/minor prefixes", () => {
    expect(selectVersion(rows, "20.11.0")?.matchedBy).toBe("exact");
    expect(selectVersion(rows, "18.x")?.row.version).toBe("18.20.0");
    expect(selectVersion(rows, "18")?.row.version).toBe("18.20.0");
    expect(selectVersion(rows, "20")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, "19.x")).toBeUndefined();
  });

  it("resolves lts, latest, stable and channels", () => {
    expect(selectVersion(rows, "lts")?.row).toMatchObject({ version: "18.20.0", lts: "Iron" });
    expect(selectVersion(rows, "latest")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, "stable")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, "nightly")?.row.version).toBe("22.0.0-nightly.1");
    expect(selectVersion(rows, "lts", { prerelease: true })?.row.version).toBe("18.20.0");
  });

  it("keeps the Node LTS flag from the official index", () => {
    const payload = JSON.stringify([
      {
        version: "v18.20.0",
        lts: "Iron",
        files: [{ filename: "node-v18.20.0-win-x64.zip", sha256: "abc" }],
      },
      { version: "v20.11.0", lts: false, files: [] },
    ]);
    const parsed = parseIndex("node", payload, "win32", "x64");
    expect(parsed.find((row) => row.version === "18.20.0")?.lts).toBe("Iron");
    expect(parsed.find((row) => row.version === "20.11.0")?.lts).toBeUndefined();
  });
});
