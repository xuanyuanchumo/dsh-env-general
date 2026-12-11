import { describe, expect, it } from "vitest";
import { MAX_HTML_INDEX_ANCHORS, MAX_SOURCE_INDEX_ROWS, parseIndex } from "../src/sources.js";

/**
 * Resource boundaries of the index parsers: the byte cap bounds the wire
 * payload, these caps bound the objects and regex work kept in memory.
 */
describe("version index resource limits", () => {
  it("fails fast once the text row cap is reached", () => {
    const lines: string[] = [];
    for (let i = 0; i <= MAX_SOURCE_INDEX_ROWS; i += 1) {
      lines.push(`1.0.${i} https://mirror.test/x.zip`);
    }
    expect(() => parseIndex("text", lines.join("\n"))).toThrow(/exceeds 50000 rows/);
    try {
      parseIndex("text", lines.join("\n"));
    } catch (error) {
      expect((error as { code: string }).code).toBe("E_NETWORK");
    }
    // Exactly the cap is still accepted.
    expect(parseIndex("text", lines.slice(0, MAX_SOURCE_INDEX_ROWS).join("\n"))).toHaveLength(
      MAX_SOURCE_INDEX_ROWS,
    );
  });

  it("scans text lines without materializing a full split array", () => {
    // CRLF, comments, blank lines and a trailing line without a newline keep
    // the same semantics as the previous split-based parser.
    const payload = "# comment\r\n\r\n1.2.3 https://m/a.zip abc\r\n  \n2.0.0 https://m/b.zip";
    expect(parseIndex("text", payload)).toEqual([
      { version: "1.2.3", url: "https://m/a.zip", sha256: "abc" },
      { version: "2.0.0", url: "https://m/b.zip", sha256: undefined },
    ]);
    // A newline flood produces no rows and no huge intermediate array.
    expect(parseIndex("text", "\n".repeat(200_000))).toEqual([]);
  });

  it("caps rows parsed from a generic JSON array", () => {
    const rows = Array.from({ length: MAX_SOURCE_INDEX_ROWS + 1 }, (_, i) => ({
      version: `1.0.${i}`,
      url: "https://mirror.test/x.zip",
    }));
    expect(() => parseIndex("json", JSON.stringify(rows))).toThrow(/exceeds 50000 rows/);
  });

  it("caps rows parsed from an npm packument", () => {
    const versions: Record<string, unknown> = {};
    for (let i = 0; i <= MAX_SOURCE_INDEX_ROWS; i += 1) {
      versions[`1.0.${i}`] = { dist: { tarball: "https://registry.test/x.tgz" } };
    }
    expect(() => parseIndex("npm", JSON.stringify({ name: "pnpm", versions }))).toThrow(
      /exceeds 50000 rows/,
    );
  });

  it("caps rows parsed from Maven metadata", () => {
    const tags: string[] = [];
    for (let i = 0; i <= MAX_SOURCE_INDEX_ROWS; i += 1) {
      tags.push(`<version>1.0.${i}</version>`);
    }
    expect(() =>
      parseIndex(
        "maven",
        `<metadata><versioning><versions>${tags.join("")}</versions></versioning></metadata>`,
        undefined,
        undefined,
        "https://maven.example.test/maven2/org/apache/maven/apache-maven/maven-metadata.xml",
      ),
    ).toThrow(/exceeds 50000 rows/);
  });

  it("caps the number of HTML anchors examined", () => {
    const anchors = '<a href="x">t</a>'.repeat(MAX_HTML_INDEX_ANCHORS + 1);
    expect(() =>
      parseIndex("html", anchors, undefined, undefined, "https://nodejs.org/dist/index.html"),
    ).toThrow(/exceeds 50000 anchors/);
  });

  it("bounds HTML anchor windows so unclosed anchors stay linear", () => {
    // Dense unclosed anchors used to make the lazy inner-text scan quadratic;
    // with bounded windows the parse completes quickly and yields no rows.
    const started = Date.now();
    expect(() =>
      parseIndex(
        "html",
        '<a href="x">'.repeat(20_000),
        undefined,
        undefined,
        "https://nodejs.org/dist/index.html",
      ),
    ).toThrow(/no archive links/);
    expect(Date.now() - started).toBeLessThan(5_000);

    // Inner text beyond the window is skipped; normal links still parse.
    const padded = `<a href="node-v20.1.0-win-x64.zip">${"x".repeat(5_000)}</a>`;
    const normal = '<a href="node-v20.2.0-win-x64.zip">node-v20.2.0-win-x64.zip</a>';
    expect(
      parseIndex("html", padded + normal, undefined, undefined, "https://nodejs.org/dist/"),
    ).toEqual([{ version: "20.2.0", url: "https://nodejs.org/dist/node-v20.2.0-win-x64.zip" }]);
  });

  it("bounds Maven version-tag whitespace against backtracking floods", () => {
    const url =
      "https://maven.example.test/maven2/org/apache/maven/apache-maven/maven-metadata.xml";
    const flooded = `<version>${" ".repeat(100)}1.2.3</version>`;
    expect(parseIndex("maven", flooded, undefined, undefined, url)).toEqual([]);
    expect(
      parseIndex("maven", "<version>\n  3.9.6\n</version>", undefined, undefined, url),
    ).toEqual([
      {
        version: "3.9.6",
        url: "https://maven.example.test/maven2/org/apache/maven/apache-maven/3.9.6/apache-maven-3.9.6-bin.zip",
      },
    ]);
  });
});
