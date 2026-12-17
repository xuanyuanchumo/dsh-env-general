import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchIndexMeta, MAX_SOURCE_INDEX_BYTES, parseIndex } from "../src/sources.js";
import type { SourceSpec } from "../src/types.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.close(() => done());
        }),
    ),
  );
});

async function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}/index`;
}

function source(url: string): SourceSpec {
  return { id: "test", kind: "custom", url, format: "json" };
}

describe("version index parsing edge cases", () => {
  it("drops incomplete Node rows and honours file metadata", () => {
    const files = [
      {
        filename: "node-v20.1.0-win-x64.zip",
        url: "https://mirror/node.zip",
        sha256: "a",
        size: 5,
      },
      null,
      { filename: "other.zip" },
    ];
    expect(
      parseIndex(
        "node",
        JSON.stringify([
          { version: "v20.1.0", lts: "Iron", files },
          { version: "v20.2.0", lts: true },
          { version: "v20.3.0", lts: false },
          { version: "not-a-version" },
          { files: [] },
          { version: "v20.4.0", files: { filename: "x" } },
        ]),
        "win32",
        "x64",
      ),
    ).toMatchObject([
      { version: "20.1.0", url: "https://mirror/node.zip", sha256: "a", size: 5, lts: "Iron" },
      { version: "20.2.0", lts: true },
      { version: "20.3.0", lts: undefined },
      { version: "20.4.0" },
    ]);

    expect(parseIndex("node", JSON.stringify([{ version: "1.2.3" }]), "aix", "x64")).toEqual([]);
    expect(parseIndex("node", JSON.stringify([{ version: "1.2.3" }]), "win32", "mips")).toEqual([]);
  });

  it("drops incomplete Go rows and builds the download URL", () => {
    const rows = parseIndex(
      "go",
      JSON.stringify([
        {
          version: "go1.22.0",
          files: [
            { os: "linux", arch: "amd64", kind: "archive", filename: "ignore.tgz" },
            {
              os: "windows",
              arch: "amd64",
              kind: "archive",
              filename: "go1.22.0.windows-amd64.zip",
              sha256: "abc",
              size: 3,
            },
          ],
        },
        { files: [] },
        { version: "go1.22.1" },
        { version: "go1.22.2", files: [{ os: "windows", arch: "amd64", kind: "archive" }] },
      ]),
      "win32",
      "x64",
    );
    expect(rows).toEqual([
      {
        version: "1.22.0",
        url: "https://go.dev/dl/go1.22.0.windows-amd64.zip",
        sha256: "abc",
        size: 3,
      },
    ]);
    expect(parseIndex("go", "[]", "aix", "x64")).toEqual([]);
    expect(parseIndex("go", JSON.stringify([{ version: "1.2.3" }]), "win32", "mips")).toEqual([]);
  });

  it("drops incomplete Adoptium assets and keeps a complete one", () => {
    const payload = [
      {
        version: { semver: "17.0.1" },
        binary: { package: { link: "https://x", checksum: "c", size: 7 } },
      },
      { version: "17" },
      { version: {} },
      { version: { semver: 17 } },
      { version: { semver: "17.0.2" }, binary: "pkg" },
      { version: { semver: "17.0.3" }, binary: {} },
      { version: { semver: "17.0.4" }, binary: { package: "pkg" } },
      { version: { semver: "17.0.5" }, binary: { package: {} } },
      { version: { semver: "17.0.6" }, binary: { package: { link: 5 } } },
      {
        version: { semver: "17.0.7" },
        binary: { package: { link: "https://y", checksum: "", size: "7" } },
      },
    ];
    expect(parseIndex("adoptium", JSON.stringify(payload))).toEqual([
      { version: "17.0.1", url: "https://x", sha256: "c", size: 7 },
      { version: "17.0.7", url: "https://y", sha256: undefined, size: undefined },
    ]);
  });

  it("filters every non-final Gradle row and normalises two-part versions", () => {
    expect(() => parseIndex("gradle", "{")).toThrow(/not valid JSON/);
    expect(() => parseIndex("gradle", "{}")).toThrow(/must be an array/);
    const payload = [
      null,
      "row",
      { final: false },
      { snapshot: true },
      { nightly: true },
      { releaseNightly: true },
      { activeRc: true },
      { broken: true },
      { rcFor: "8.6" },
      { rcFor: "   " },
      { milestoneFor: "8.7" },
      { downloadUrl: 1 },
      { version: 1 },
      { version: "beta", downloadUrl: "https://x" },
      { version: "8.6", downloadUrl: "https://gradle/8.6.zip", checksum: 5 },
      { version: "8.6.1", downloadUrl: "https://gradle/8.6.1.zip", checksum: "abc" },
    ];
    expect(parseIndex("gradle", JSON.stringify(payload))).toEqual([
      { version: "8.6.0", url: "https://gradle/8.6.zip", sha256: undefined },
      { version: "8.6.1", url: "https://gradle/8.6.1.zip", sha256: "abc" },
    ]);
  });

  it("rejects malformed npm packuments but accepts partial version rows", () => {
    expect(() => parseIndex("npm", "{")).toThrow(/not valid JSON/);
    expect(() => parseIndex("npm", "[]")).toThrow(/must be an object/);
    expect(() => parseIndex("npm", "null")).toThrow(/must be an object/);
    expect(() => parseIndex("npm", "{}")).toThrow(/no versions object/);
    expect(() => parseIndex("npm", JSON.stringify({ versions: [] }))).toThrow(/no versions object/);
    expect(() => parseIndex("npm", JSON.stringify({ versions: "x" }))).toThrow(
      /no versions object/,
    );

    const digest = Buffer.from("hello").toString("base64");
    const payload = {
      name: "pkg",
      versions: {
        "1.0.0": {},
        "1.0.1": { dist: "x" },
        "1.0.2": { dist: {} },
        "1.0.3": { dist: { tarball: "u", integrity: 42, unpackedSize: "10" }, bin: "cli.js" },
        "1.0.4": {
          dist: { tarball: "u", integrity: "sha1-abc" },
          bin: { a: "a.js", b: "  ", c: 5 },
        },
        "1.0.5": { dist: { tarball: "u", integrity: `sha512-${digest}` }, bin: "bin/cli.js" },
        "1.0.6": { dist: { tarball: "u" }, bin: { a: " a.js " } },
        "1.0.7": { dist: { tarball: "u" }, bin: [] },
        "1.0.8": { dist: { tarball: "u" }, bin: " " },
        bad: { dist: { tarball: "u" } },
        "1.0.9": null,
      },
    };
    expect(parseIndex("npm", JSON.stringify(payload))).toEqual([
      {
        version: "1.0.3",
        url: "u",
        sha512: undefined,
        size: undefined,
        bin: { pkg: "cli.js" },
      },
      { version: "1.0.4", url: "u", sha512: undefined, size: undefined, bin: { a: "a.js" } },
      {
        version: "1.0.5",
        url: "u",
        sha512: Buffer.from("hello").toString("hex"),
        size: undefined,
        bin: { pkg: "bin/cli.js" },
      },
      {
        version: "1.0.6",
        url: "u",
        sha512: undefined,
        size: undefined,
        bin: { a: "a.js" },
      },
      { version: "1.0.7", url: "u", sha512: undefined, size: undefined, bin: undefined },
      { version: "1.0.8", url: "u", sha512: undefined, size: undefined, bin: undefined },
    ]);

    expect(
      parseIndex(
        "npm",
        JSON.stringify({
          name: 7,
          versions: { "1.0.0": { dist: { tarball: "u" }, bin: "cli.js" } },
        }),
      ),
    ).toEqual([{ version: "1.0.0", url: "u", sha512: undefined, size: undefined, bin: undefined }]);
  });

  it("keeps optional generic fields only when their types match", () => {
    const payload = [
      {
        version: "1.0.0",
        url: "https://a",
        sha256: 1,
        sha512: 2,
        size: "3",
        lts: true,
        channel: 4,
      },
      { version: 1, url: "https://b" },
      { version: "1.0.1" },
      { version: "1.0.2", url: "https://c", lts: "Iron", channel: "latest" },
      { version: "1.0.3", url: "https://d", lts: "" },
      null,
    ];
    expect(parseIndex("generic" as never, JSON.stringify(payload))).toEqual([
      {
        version: "1.0.0",
        url: "https://a",
        sha256: undefined,
        sha512: undefined,
        size: undefined,
        lts: true,
        channel: undefined,
      },
      {
        version: "1.0.2",
        url: "https://c",
        sha256: undefined,
        sha512: undefined,
        size: undefined,
        lts: "Iron",
        channel: "latest",
      },
      {
        version: "1.0.3",
        url: "https://d",
        sha256: undefined,
        sha512: undefined,
        size: undefined,
        lts: undefined,
        channel: undefined,
      },
    ]);
    expect(() => parseIndex("json", "{")).toThrow(/not valid JSON/);
    expect(() => parseIndex("json", "{}")).toThrow(/must be an array/);
  });

  it("reads text and Maven indexes while skipping unusable rows", () => {
    expect(
      parseIndex("text", "# comment\n\n1.2.3 https://a abc\n1.2.3\nbad https://b\n2.0.0 https://c"),
    ).toEqual([
      { version: "1.2.3", url: "https://a", sha256: "abc" },
      { version: "2.0.0", url: "https://c", sha256: undefined },
    ]);
    expect(
      parseIndex(
        "maven",
        "<metadata><version>3.9.6</version><version>bad</version><version> 3.9.7 </version></metadata>",
      ),
    ).toEqual([
      {
        version: "3.9.6",
        url: "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.6/apache-maven-3.9.6-bin.zip",
      },
      {
        version: "3.9.7",
        url: "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.7/apache-maven-3.9.7-bin.zip",
      },
    ]);
  });
});

describe("conditional index fetches", () => {
  it("reuses the cached etag when a 304 omits the header", async () => {
    let seen = "";
    const url = await serve((request, response) => {
      seen = String(request.headers["if-none-match"] ?? "");
      response.statusCode = 304;
      response.end();
    });
    const result = await fetchIndexMeta(source(url), 5_000, undefined, '"older"');
    expect(seen).toBe('"older"');
    expect(result).toEqual({ rows: [], etag: '"older"', notModified: true });
  });

  it("treats a 304 without a known etag as an HTTP failure", async () => {
    const url = await serve((_request, response) => {
      response.statusCode = 304;
      response.end();
    });
    await expect(fetchIndexMeta(source(url), 5_000)).rejects.toMatchObject({ code: "E_NETWORK" });
  });

  it("reports HTTP failures and omits a missing response etag", async () => {
    const failed = await serve((_request, response) => {
      response.statusCode = 500;
      response.end("boom");
    });
    await expect(fetchIndexMeta(source(failed), 5_000)).rejects.toMatchObject({
      code: "E_NETWORK",
    });

    const ok = await serve((_request, response) => {
      response.end(JSON.stringify([{ version: "1.2.3", url: "https://x" }]));
    });
    await expect(fetchIndexMeta(source(ok), 5_000)).resolves.toMatchObject({
      etag: undefined,
      notModified: false,
      rows: [{ version: "1.2.3", url: "https://x" }],
    });
  });

  it("wraps transport failures and forwards an abort signal", async () => {
    const url = await serve((_request, response) => {
      response.end("[]");
    });
    const controller = new AbortController();
    controller.abort();
    await expect(fetchIndexMeta(source(url), 5_000, controller.signal)).rejects.toMatchObject({
      code: "E_NETWORK",
    });
  });

  it("fails an index body that stalls after headers instead of waiting forever", async () => {
    const url = await serve((_request, response) => {
      response.write("[");
    });
    await expect(fetchIndexMeta(source(url), 120)).rejects.toMatchObject({
      code: "E_NETWORK",
      message: expect.stringContaining("index stalled"),
    });
  });

  it("fails an index request whose headers never arrive", async () => {
    const url = await serve((_request, response) => {
      const timer = setTimeout(() => response.destroy(), 260);
      timer.unref?.();
    });
    await expect(fetchIndexMeta(source(url), 80)).rejects.toMatchObject({
      code: "E_NETWORK",
      message: expect.stringContaining("index stalled"),
    });
  });

  it("verifies signed index bodies before parsing and fails closed on tamper", async () => {
    const pair = generateKeyPairSync("ed25519");
    const body = JSON.stringify([{ version: "1.2.3", url: "https://x.test/a.tgz" }]);
    const signature = sign(null, createHash("sha256").update(body).digest(), pair.privateKey);
    const jwk = pair.publicKey.export({ format: "jwk" });
    if (!jwk.x) throw new Error("missing Ed25519 JWK x");
    const publicKey = Buffer.from(jwk.x, "base64url").toString("base64");
    let payload = body;
    const url = await serve((request, response) => {
      if (request.url?.endsWith(".sig")) {
        response.end(signature);
        return;
      }
      response.end(payload);
    });
    const signed: SourceSpec = {
      ...source(url),
      indexSignature: { algorithm: "ed25519-sha256", publicKey, url: "{url}.sig" },
    };
    await expect(fetchIndexMeta(signed, 5_000)).resolves.toMatchObject({
      rows: [{ version: "1.2.3", url: "https://x.test/a.tgz" }],
      notModified: false,
    });

    payload = body.replace("1.2.3", "1.2.4");
    await expect(fetchIndexMeta(signed, 5_000)).rejects.toMatchObject({
      code: "E_SIGNATURE_INVALID",
    });

    const missing: SourceSpec = {
      ...source(url),
      indexSignature: { algorithm: "ed25519-sha256", publicKey, url: "{url}.missing" },
    };
    await expect(fetchIndexMeta(missing, 5_000)).rejects.toMatchObject({
      code: "E_SIGNATURE_INVALID",
    });

    const oversizedHeader = new Response("[]", {
      status: 200,
      headers: { "content-length": String(MAX_SOURCE_INDEX_BYTES + 1) },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => oversizedHeader),
    );
    try {
      await expect(
        fetchIndexMeta(source("https://x.test/oversized-header"), 5_000),
      ).rejects.toMatchObject({
        code: "E_NETWORK",
        message: expect.stringContaining("larger than"),
      });
    } finally {
      vi.unstubAllGlobals();
    }

    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_SOURCE_INDEX_BYTES) {
          controller.close();
          return;
        }
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(oversized, { status: 200 })),
    );
    try {
      await expect(fetchIndexMeta(source("https://x.test/oversized"), 5_000)).rejects.toMatchObject(
        {
          code: "E_NETWORK",
          message: expect.stringContaining("larger than"),
        },
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
