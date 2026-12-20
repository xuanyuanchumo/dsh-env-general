import { describe, expect, it } from "vitest";
import { decodeRegistryOutput } from "../src/windows.js";

describe("R33: reg.exe output decoding", () => {
  it("accepts UTF-8, UTF-8 BOM and UTF-16LE BOM output", () => {
    expect(decodeRegistryOutput(Buffer.from("ProbeName    REG_SZ    中文路径", "utf8"))).toBe(
      "ProbeName    REG_SZ    中文路径",
    );
    expect(
      decodeRegistryOutput(
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("A=1", "utf8")]),
      ),
    ).toBe("A=1");
    expect(
      decodeRegistryOutput(
        Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("拒绝访问", "utf16le")]),
      ),
    ).toBe("拒绝访问");
    expect(decodeRegistryOutput(undefined)).toBe("");
    expect(decodeRegistryOutput("already text")).toBe("already text");
  });

  it("decodes GBK bytes from a code page 936 console instead of U+FFFD", () => {
    // GBK encoding of "中文路径 测试" as emitted by reg.exe on zh-CN consoles.
    const gbk = Buffer.from([
      0xd6, 0xd0, 0xce, 0xc4, 0xc2, 0xb7, 0xbe, 0xb6, 0x20, 0xb2, 0xe2, 0xca, 0xd4,
    ]);
    const row = Buffer.concat([
      Buffer.from("    ProbeName    REG_SZ    ", "ascii"),
      gbk,
      Buffer.from("\r\n", "ascii"),
    ]);
    const decoded = decodeRegistryOutput(row);
    expect(decoded).toBe("    ProbeName    REG_SZ    中文路径 测试\r\n");
    expect(decoded).not.toContain("\uFFFD");
  });

  it("falls back losslessly when neither UTF-8 nor GBK applies", () => {
    expect(decodeRegistryOutput(Buffer.from([0xff]))).toBe("\u00ff");
  });
});
