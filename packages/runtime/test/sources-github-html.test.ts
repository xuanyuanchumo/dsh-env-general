import { describe, expect, it } from "vitest";
import { isSourceFormat, parseIndex } from "../src/index.js";

const SHA = "a".repeat(64);

describe("GitHub Releases index", () => {
  const releases = [
    {
      tag_name: "v20.10.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "node-v20.10.0-linux-x64.tar.gz",
          browser_download_url: "https://example.test/node-v20.10.0-linux-x64.tar.gz",
          size: 2,
        },
      ],
    },
    {
      tag_name: "v20.11.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "node-v20.11.0-linux-x64.tar.gz",
          browser_download_url: "https://example.test/node-v20.11.0-linux-x64.tar.gz",
          size: 1,
        },
        {
          name: "node-v20.11.0-win-arm64.zip",
          browser_download_url: "https://example.test/node-v20.11.0-win-arm64.zip",
          size: 3,
        },
        {
          name: "node-v20.11.0-win-x64.zip",
          browser_download_url: "https://example.test/node-v20.11.0-win-x64.zip",
          size: 4,
          digest: `sha256:${SHA}`,
        },
      ],
    },
    {
      tag_name: "v21.0.0-rc.1",
      draft: false,
      prerelease: true,
      assets: [
        {
          name: "tool-win-x64.zip",
          browser_download_url: "https://example.test/tool-21-rc.zip",
        },
      ],
    },
    {
      tag_name: "v22.0.0",
      draft: false,
      prerelease: true,
      assets: [
        {
          name: "tool-win-x64.zip",
          browser_download_url: "https://example.test/tool-22.zip",
        },
      ],
    },
    {
      tag_name: "v23.0.0",
      draft: true,
      assets: [
        {
          name: "tool-win-x64.zip",
          browser_download_url: "https://example.test/tool-23.zip",
        },
      ],
    },
    {
      tag_name: "v24.0.0",
      draft: false,
      prerelease: false,
      assets: [],
    },
  ];

  it("selects the matching OS/arch asset and keeps its digest", () => {
    const rows = parseIndex("github", JSON.stringify(releases), "win32", "x64");
    expect(rows.find((row) => row.version === "20.11.0")).toEqual({
      version: "20.11.0",
      url: "https://example.test/node-v20.11.0-win-x64.zip",
      sha256: SHA,
      size: 4,
    });
    expect(rows.find((row) => row.version === "21.0.0-rc.1")?.channel).toBe("next");
  });

  it("skips foreign-platform, clean-tag prerelease and draft releases", () => {
    const rows = parseIndex("github", JSON.stringify(releases), "win32", "x64");
    expect(rows.map((row) => row.version)).toEqual(["20.11.0", "21.0.0-rc.1"]);
  });

  it("accepts a platform-neutral archive when no OS token exists", () => {
    const rows = parseIndex(
      "github",
      JSON.stringify([
        {
          tag_name: "v1.2.3",
          assets: [
            { name: "tool.jar", browser_download_url: "https://example.test/tool.jar" },
            { name: "tool.zip", browser_download_url: "https://example.test/tool.zip" },
          ],
        },
      ]),
      "linux",
      "x64",
    );
    expect(rows[0]).toMatchObject({ version: "1.2.3", url: "https://example.test/tool.zip" });
  });

  it("rejects malformed payloads", () => {
    expect(() => parseIndex("github", "not-json")).toThrow(
      expect.objectContaining({ code: "E_PROVIDER_FAILED" }),
    );
    expect(() => parseIndex("github", "{}")).toThrow(
      expect.objectContaining({ code: "E_PROVIDER_FAILED" }),
    );
  });
});

describe("HTML index", () => {
  it("resolves relative links, decodes entities and drops duplicates", () => {
    const payload = `
      <a href="node-v20.0.0-linux-x64.tar.gz?mirror=1&amp;x=2">Node 20</a>
      <a href='https://cdn.example.test/node-v20.0.0-linux-x64.tar.gz'>duplicate</a>
      <a href="/download/node-v18.20.4-win-x64.zip#sha">Windows</a>
      <a href="/about">about</a>
      <a href="javascript:alert(1)">js</a>
      <a href="#top">top</a>
      <a href="/download/linux">Node v19.0.0</a>
    `;
    const rows = parseIndex("html", payload, "linux", "x64", "https://nodejs.org/dist/");
    expect(rows).toEqual([
      {
        version: "20.0.0",
        url: "https://nodejs.org/dist/node-v20.0.0-linux-x64.tar.gz?mirror=1&x=2",
      },
      {
        version: "18.20.4",
        url: "https://nodejs.org/download/node-v18.20.4-win-x64.zip",
      },
    ]);
  });

  it("requires a source URL and at least one archive link", () => {
    expect(() => parseIndex("html", "<a href='x.zip'>x</a>")).toThrow(
      expect.objectContaining({ code: "E_PROVIDER_FAILED" }),
    );
    expect(() =>
      parseIndex("html", "<a href='/about'>about</a>", "linux", "x64", "https://example.test/"),
    ).toThrow(expect.objectContaining({ code: "E_PROVIDER_FAILED" }));
  });
});

describe("source format validation", () => {
  it("recognises every documented format", () => {
    for (const format of [
      "node",
      "go",
      "json",
      "npm",
      "text",
      "adoptium",
      "maven",
      "gradle",
      "github",
      "html",
    ]) {
      expect(isSourceFormat(format)).toBe(true);
    }
    expect(isSourceFormat("yaml")).toBe(false);
  });
});
