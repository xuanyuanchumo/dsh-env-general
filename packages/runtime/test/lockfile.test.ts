import { describe, expect, it } from "vitest";
import {
  RUNTIME_LOCK_SCHEMA,
  RUNTIME_LOCK_VERSION,
  parseRuntimeLock,
  serializeRuntimeLock,
} from "../src/index.js";

const sha256 = "a".repeat(64);
const sha512 = "b".repeat(128);

describe("runtime lock file parsing", () => {
  it("round-trips a canonical lock", () => {
    const text = `${JSON.stringify(
      {
        schema: RUNTIME_LOCK_SCHEMA,
        version: RUNTIME_LOCK_VERSION,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [
          {
            id: "node",
            adapter: "nvm",
            version: "24.11.0",
            sourceId: "nodejs",
            url: "https://example.test/node.tar.gz",
            sha256,
            sha512,
            installedAt: "2026-12-11T00:00:00.000Z",
          },
        ],
      },
      null,
      2,
    )}\n`;
    const lock = parseRuntimeLock(text);
    expect(lock.runtimes[0]).toMatchObject({
      id: "node",
      adapter: "nvm",
      version: "24.11.0",
      sourceId: "nodejs",
      sha256,
    });
    expect(serializeRuntimeLock(lock)).toBe(text);
  });

  it("rejects malformed documents and unsafe fields", () => {
    const valid = {
      schema: RUNTIME_LOCK_SCHEMA,
      version: RUNTIME_LOCK_VERSION,
      generatedAt: "2026-12-11T00:00:00.000Z",
      runtimes: [{ id: "node", adapter: "nvm", version: "24.11.0" }],
    };
    expect(() => parseRuntimeLock("{")).toThrow("JSON");
    expect(() => parseRuntimeLock("[]")).toThrow("object");
    expect(() => parseRuntimeLock("x".repeat(2 * 1024 * 1024 + 1))).toThrow("exceeds");
    expect(() => parseRuntimeLock(JSON.stringify({ ...valid, generatedAt: "" }))).toThrow(
      "generatedAt",
    );
    expect(() => parseRuntimeLock(JSON.stringify({ ...valid, runtimes: [null] }))).toThrow(
      "must be an object",
    );
    expect(() => parseRuntimeLock(JSON.stringify({ ...valid, runtimes: {} }))).toThrow(
      "runtimes must be an array",
    );
    expect(() =>
      parseRuntimeLock(
        JSON.stringify({
          ...valid,
          runtimes: [{ ...valid.runtimes[0], id: "Bad Id" }],
        }),
      ),
    ).toThrow("not a valid runtime id");
    expect(() => parseRuntimeLock(JSON.stringify({ ...valid, schema: "other" }))).toThrow("schema");
    expect(() => parseRuntimeLock(JSON.stringify({ ...valid, version: 2 }))).toThrow("version");
    expect(() =>
      parseRuntimeLock(
        JSON.stringify({
          ...valid,
          runtimes: [valid.runtimes[0], valid.runtimes[0]],
        }),
      ),
    ).toThrow("duplicate runtime");
    expect(() =>
      parseRuntimeLock(
        JSON.stringify({
          ...valid,
          runtimes: [{ ...valid.runtimes[0], version: "24.11.0 --bad" }],
        }),
      ),
    ).toThrow("unsupported characters");
    expect(() =>
      parseRuntimeLock(
        JSON.stringify({
          ...valid,
          runtimes: [{ ...valid.runtimes[0], sha256: "not-a-digest" }],
        }),
      ),
    ).toThrow("sha256");
    expect(() =>
      parseRuntimeLock(
        JSON.stringify({
          ...valid,
          runtimes: [{ ...valid.runtimes[0], url: "file:///tmp/node.tgz" }],
        }),
      ),
    ).toThrow("http");
  });

  it("accepts upper-case digests and omits absent optional fields", () => {
    const lock = parseRuntimeLock(
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [
          { id: "go", adapter: "native", version: "1.23.0", sha256: sha256.toUpperCase() },
        ],
      }),
    );
    expect(lock.runtimes[0]?.sha256).toBe(sha256);
    expect(lock.runtimes[0]?.sourceId).toBeUndefined();
  });
});
