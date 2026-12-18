import { describe, expect, it } from "vitest";
import { isUiPathWithin, normalizeUiPath, sameUiPath } from "../src/client/runtime-paths.js";

describe("runtime path display helpers", () => {
  it("normalizes separators and trailing slashes", () => {
    expect(normalizeUiPath(" D:\\JetBrains\\nodejs\\ ")).toBe("D:/JetBrains/nodejs");
    expect(normalizeUiPath("/usr/local/")).toBe("/usr/local");
    expect(normalizeUiPath("")).toBe("");
  });

  it("compares drive paths case-insensitively", () => {
    expect(sameUiPath("D:\\JetBrains\\nodejs", "d:/JetBrains/nodejs/")).toBe(true);
    expect(sameUiPath("/opt/node", "/opt/Node")).toBe(false);
    expect(sameUiPath("", "/opt/node")).toBe(false);
  });

  it("detects versions located inside a fallback root", () => {
    expect(isUiPathWithin("D:\\runtimes\\node\\25.0.5", "D:\\runtimes\\node")).toBe(true);
    expect(isUiPathWithin("D:\\runtimes\\node", "D:\\runtimes\\node\\")).toBe(true);
    expect(isUiPathWithin("D:\\runtimes\\nodejs\\25.0.5", "D:\\runtimes\\node")).toBe(false);
  });
});
