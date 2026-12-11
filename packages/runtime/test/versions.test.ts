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

  it("resolves comparator, caret, tilde and hyphen ranges", () => {
    expect(selectVersion(rows, ">=18 <20")).toMatchObject({
      row: { version: "18.20.0" },
      matchedBy: "range",
    });
    expect(selectVersion(rows, ">=18.20 <20")?.row.version).toBe("18.20.0");
    expect(selectVersion(rows, ">=18.21 <20")).toBeUndefined();
    expect(selectVersion(rows, "^18.0.0")?.row.version).toBe("18.20.0");
    expect(selectVersion(rows, "~18.19.0")?.row.version).toBe("18.19.0");
    expect(selectVersion(rows, "18 - 20")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, ">=16 <30")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, ">=99")).toBeUndefined();
    expect(selectVersion(rows, "not a range")).toBeUndefined();
  });

  it("resolves wildcard, comparator and zero-major ranges", () => {
    expect(selectVersion(rows, "18.20.*")?.row.version).toBe("18.20.0");
    expect(selectVersion(rows, ">=18 18.20.*")?.row.version).toBe("18.20.0");
    expect(selectVersion(rows, "*")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, "x")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, ">18.19.0")?.row.version).toBe("20.11.0");
    expect(selectVersion(rows, "<=18.20.0")?.row.version).toBe("18.20.0");
    expect(selectVersion(rows, "<18.20.0")?.row.version).toBe("18.19.0");
    expect(selectVersion(rows, "=18.20.0")?.row.version).toBe("18.20.0");
    const zero = [
      { version: "0.2.4" },
      { version: "0.0.3" },
      { version: "0.0.4" },
      { version: "0.2.9" },
    ];
    expect(selectVersion(zero, "^0.2.3")?.row.version).toBe("0.2.9");
    expect(selectVersion(zero, "^0.0.3")?.row.version).toBe("0.0.3");
    expect(selectVersion(rows, "~18")?.row.version).toBe("18.20.0");
  });

  it("matches npm caret and tilde semantics for zero-major requests", () => {
    const span = [
      { version: "0.0.0" },
      { version: "0.0.3" },
      { version: "0.0.9" },
      { version: "0.1.0" },
      { version: "0.9.0" },
      { version: "1.0.0" },
      { version: "2.0.0" },
    ];
    // ^0 bumps the major (only component pinned): >=0.0.0 <1.0.0.
    expect(selectVersion(span, "^0")?.row.version).toBe("0.9.0");
    // ^0.0 bumps the minor: >=0.0.0 <0.1.0.
    expect(selectVersion(span, "^0.0")?.row.version).toBe("0.0.9");
    // ^0.0.0 pins the patch: >=0.0.0 <0.0.1.
    expect(selectVersion(span, "^0.0.0")?.row.version).toBe("0.0.0");
    expect(selectVersion(span, "^0.0.3")?.row.version).toBe("0.0.3");
    expect(selectVersion(span, "^0.1")?.row.version).toBe("0.1.0");
    // Tilde with a zero major follows the same pinned-component rule.
    expect(selectVersion(span, "~0.0")?.row.version).toBe("0.0.9");
    expect(selectVersion(span, "~0")?.row.version).toBe("0.9.0");
  });

  it("rejects malformed or empty ranges", () => {
    expect(selectVersion(rows, "^")).toBeUndefined();
    expect(selectVersion(rows, ">=18 <")).toBeUndefined();
    expect(selectVersion(rows, "18 -")).toBeUndefined();
    expect(selectVersion(rows, ">=18 <=x")).toBeUndefined();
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
