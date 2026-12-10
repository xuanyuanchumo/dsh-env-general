import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Config } from "../src/index.js";
import { compareVersions, parseVersion } from "../src/versions.js";
import { parseIndex } from "../src/sources.js";
import { archiveNameFor } from "../src/download.js";

describe("versions", () => {
  it("parses a leading v and build metadata", () => {
    expect(parseVersion("v24.11.0")).toBe("24.11.0");
    expect(parseVersion("go version go1.23.4 windows/amd64")).toBe("1.23.4");
    expect(parseVersion("Python 3.12.7")).toBe("3.12.7");
    expect(parseVersion("no version here")).toBeUndefined();
  });

  it("orders releases above pre-releases", () => {
    expect(compareVersions("24.0.0", "23.9.9")).toBe(1);
    expect(compareVersions("24.0.0-rc.1", "24.0.0")).toBe(-1);
    expect(compareVersions("24.0.0", "24.0.0")).toBe(0);
  });
});

describe("download cache names", () => {
  it("ignores query and fragment when deriving a cache filename", () => {
    expect(archiveNameFor("https://example.test/node.zip?token=1#frag", "fallback")).toBe(
      "node.zip",
    );
    expect(archiveNameFor("https://example.test/", "fallback")).toBe("fallback");
    expect(archiveNameFor("https://example.test/..", "fallback")).toBe("fallback");
  });
});

describe("source schema", () => {
  it("keeps a configured source priority", () => {
    const parsed = Config({
      dataDir: "/tmp/dsh-env-priority",
      runtimes: [
        {
          id: "node",
          displayName: "Node.js",
          adapter: "native",
          envKey: "DSH_NODE_HOME",
          root: "/opt/node",
          binSubdir: "",
          exe: "node",
          versionArgs: ["--version"],
          sources: [
            {
              id: "mirror",
              kind: "custom",
              url: "https://example.test/index.json",
              format: "json",
              priority: 7,
            },
          ],
        },
      ],
    });
    expect(parsed.runtimes[0]?.sources[0]?.priority).toBe(7);
  });
});

describe("parseIndex", () => {
  it("keeps Maven archive URLs on the configured mirror", () => {
    const rows = parseIndex(
      "maven",
      "<metadata><versioning><versions><version>3.9.11</version></versions></versioning></metadata>",
      "linux",
      "x64",
      "https://maven.aliyun.com/repository/public/org/apache/maven/apache-maven/maven-metadata.xml",
    );
    expect(rows).toEqual([
      {
        version: "3.9.11",
        url: "https://maven.aliyun.com/repository/public/org/apache/maven/apache-maven/3.9.11/apache-maven-3.9.11-bin.zip",
      },
    ]);
  });

  it("falls back to Maven Central when the source is not a Maven index", () => {
    const rows = parseIndex(
      "maven",
      "<version>3.9.11</version>",
      "linux",
      "x64",
      "https://example.test/index.xml",
    );
    expect(rows[0]?.url).toContain("repo.maven.apache.org");
  });

  it("reads a generic JSON index", () => {
    const rows = parseIndex(
      "json",
      JSON.stringify([
        { version: "1.2.3", url: "https://example.test/a.zip", sha256: "abc" },
        { version: "1.2.4", url: "https://example.test/b.zip" },
      ]),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.version).toBe("1.2.3");
    expect(rows[0]?.sha256).toBe("abc");
  });

  it("reads a line-based index and skips comments", () => {
    const rows = parseIndex("text", "# version url\n2.0.0 https://example.test/x.tgz deadbeef\n");
    expect(rows).toEqual([
      { version: "2.0.0", url: "https://example.test/x.tgz", sha256: "deadbeef" },
    ]);
  });

  it("selects the matching Node archive", () => {
    const payload = JSON.stringify([
      {
        version: "v24.11.0",
        files: [
          {
            filename: "node-v24.11.0-win-x64.zip",
            url: "https://nodejs.org/dist/v24.11.0/node-v24.11.0-win-x64.zip",
            sha256: "abc",
            size: 10,
          },
        ],
      },
    ]);
    const rows = parseIndex("node", payload, "win32", "x64");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.version).toBe("24.11.0");
    expect(rows[0]?.url).toContain("win-x64.zip");
  });

  it("selects the matching Node archive from a plain file list", () => {
    const rows = parseIndex(
      "node",
      JSON.stringify([{ version: "v24.11.0", files: ["win-x64", "linux-x64"] }]),
      "win32",
      "x64",
    );
    expect(rows[0]?.url).toBe("https://nodejs.org/dist/v24.11.0/node-v24.11.0-win-x64.zip");
  });

  it("selects the matching Go archive", () => {
    const payload = JSON.stringify([
      {
        version: "go1.23.4",
        files: [
          {
            filename: "go1.23.4.windows-amd64.zip",
            os: "windows",
            arch: "amd64",
            kind: "archive",
            sha256: "abc",
          },
          { filename: "go1.23.4.src.tar.gz", os: "windows", arch: "amd64", kind: "source" },
        ],
      },
    ]);
    const rows = parseIndex("go", payload, "win32", "x64");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.url).toContain("windows-amd64.zip");
  });

  it("reads the Adoptium asset index", () => {
    const payload = JSON.stringify([
      {
        binary: {
          package: {
            link: "https://example.test/OpenJDK21U-jdk_x64_windows_hotspot.zip",
            checksum: "abc",
            size: 100,
          },
        },
        version: { semver: "21.0.9+10" },
      },
    ]);
    const rows = parseIndex("adoptium", payload);
    expect(rows).toEqual([
      {
        version: "21.0.9",
        url: "https://example.test/OpenJDK21U-jdk_x64_windows_hotspot.zip",
        sha256: "abc",
        size: 100,
      },
    ]);
  });

  it("reads an npm packument and converts SRI integrity", () => {
    const digest = createHash("sha512").update("npm-tarball").digest();
    const payload = JSON.stringify({
      name: "npm",
      versions: {
        "11.7.0": {
          bin: { npm: "bin/npm-cli.js", npx: "bin/npx-cli.js" },
          dist: {
            tarball: "https://registry.example/npm-11.7.0.tgz",
            integrity: `sha512-${digest.toString("base64")}`,
            unpackedSize: 123,
          },
        },
        "not-a-version": { dist: { tarball: "https://example.test/bad.tgz" } },
      },
    });
    expect(parseIndex("npm", payload)).toEqual([
      {
        version: "11.7.0",
        url: "https://registry.example/npm-11.7.0.tgz",
        sha512: digest.toString("hex"),
        size: 123,
        bin: { npm: "bin/npm-cli.js", npx: "bin/npx-cli.js" },
      },
    ]);
  });

  it("reads Maven metadata and builds binary URLs", () => {
    const payload =
      "<metadata><versioning><versions><version>3.9.11</version><version>4.0.0-alpha-1</version></versions></versioning></metadata>";
    const rows = parseIndex("maven", payload);
    expect(rows).toEqual([
      {
        version: "3.9.11",
        url: "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.11/apache-maven-3.9.11-bin.zip",
      },
    ]);
  });

  it("keeps only final Gradle releases with their distribution URL", () => {
    const payload = JSON.stringify([
      {
        version: "9.1.0",
        snapshot: false,
        nightly: false,
        releaseNightly: false,
        activeRc: false,
        rcFor: "",
        milestoneFor: "",
        broken: false,
        downloadUrl: "https://services.gradle.org/distributions/gradle-9.1.0-bin.zip",
        checksumUrl: "https://services.gradle.org/distributions/gradle-9.1.0-bin.zip.sha256",
        checksum: "abc123",
      },
      {
        version: "9.2.0-rc-1",
        activeRc: true,
        rcFor: "9.2",
        downloadUrl: "https://services.gradle.org/distributions/gradle-9.2.0-rc-1-bin.zip",
      },
      {
        version: "9.0.0",
        final: false,
        downloadUrl: "https://services.gradle.org/distributions/gradle-9.0.0-bin.zip",
      },
      {
        version: "8.6",
        snapshot: false,
        nightly: false,
        releaseNightly: false,
        broken: false,
        downloadUrl: "https://services.gradle.org/distributions/gradle-8.6-bin.zip",
      },
    ]);
    expect(parseIndex("gradle", payload)).toEqual([
      {
        version: "9.1.0",
        url: "https://services.gradle.org/distributions/gradle-9.1.0-bin.zip",
        sha256: "abc123",
      },
      {
        version: "8.6.0",
        url: "https://services.gradle.org/distributions/gradle-8.6-bin.zip",
      },
    ]);
  });
});
