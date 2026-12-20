import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { translateText } from "../src/client/text.js";

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (/\.tsx?$/u.test(entry.name)) out.push(path);
  }
  return out;
}

describe("dynamic UI text coverage", () => {
  it("translates every Chinese template literal in rendered samples", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../src/client");
    const translations: string[] = [];
    const misses: string[] = [];
    for (const file of walk(root)) {
      if (/[\\/](i18n|text|text-more)\.ts$/u.test(file)) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (/^\s*(\/\/|\*)/u.test(line)) return;
        for (const match of line.matchAll(/`(?:[^`\\]|\\.)*`/gu)) {
          const raw = match[0];
          if (!/[\u4e00-\u9fff]/u.test(raw)) continue;
          const sample = raw.slice(1, -1).replace(/\$\{[^}]*\}/gu, "1");
          const translated = translateText(sample);
          translations.push(translated);
          if (/[\u4e00-\u9fff]/u.test(translated)) {
            misses.push(`${file.replace(root, "")}:${index + 1}: ${sample}`);
          }
        }
      });
    }
    expect(translations.length).toBeGreaterThan(100);
    expect(misses).toEqual([]);
  });

  it("translates combined runtime/version counters and signature labels", () => {
    const cases: Array<[string, string]> = [
      ["3 已安装 · 2/5 可见", "3 installed · 2/5 visible"],
      ["3 已安装 · 5 可用", "3 installed · 5 available"],
      ["2 个已安装", "2 installed"],
      [
        "将安装 22（已安装则直接切换），并把 user 切换到该版本。当前 21 会保留，可随时切回；写入后仍按版本探测校验，失败自动回滚。",
        "Install 22 (switch directly if already installed) and switch user to that version. The current 21 is kept so you can switch back at any time; after writing, the version probe verifies it and rolls back automatically on failure.",
      ],
      ["归档签名公钥（可选）", "Archive signature public key (optional)"],
      [
        "索引签名吊销列表（密钥 id，逗号分隔）",
        "Index signature revocation list (key ids, comma-separated)",
      ],
      ["1 个域不可读 · 已读取 12 项", "1 domains unreadable · 12 entries read"],
      ["缓存于 较早时间，正在刷新…", "Cached earlier; refreshing…"],
      [
        "已显示 500 / 1000 条；列表按页加载。",
        "Showing 500 / 1000 entries; the list loads by page.",
      ],
    ];
    for (const [input, expected] of cases) expect(translateText(input)).toBe(expected);
  });
});
