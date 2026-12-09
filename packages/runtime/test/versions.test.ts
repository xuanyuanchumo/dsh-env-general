import { describe, expect, it } from "vitest";
import { parseIndex, selectVersion } from "../src/index.js";

const rows = [
  { version: "20.11.0" },
  { version: "18.20.0", lts: "Iron" },
  { version: "18.19.0", lts: "Hydrogen" },
  { version: "22.0.0-nightly.1", channel: "nightly" },
];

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
