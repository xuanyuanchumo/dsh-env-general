import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertHostContract,
  FORWARD_HOST_LINES,
  HOST_FLOOR,
  hostContractSummary,
  hostTierOf,
  probeHostContract,
  readHostVersion,
  VERIFIED_HOSTS,
} from "../src/host-contract.js";
import { ErrorCode } from "../src/errors.js";

const NOW = () => new Date("2026-12-13T00:00:00.000Z");

function host(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    get(name: string) {
      return extra[name];
    },
    effect: () => () => {},
    on: () => () => {},
  };
}

function resolveMissing(): string {
  throw new Error("not resolvable");
}

describe("host version discovery", () => {
  it("prefers environment keys and ignores malformed values", () => {
    expect(
      readHostVersion({ DSH_VERSION: "0.4.1", DSH_HOST_VERSION: "9.9.9" }, resolveMissing),
    ).toBe("0.4.1");
    expect(
      readHostVersion({ DSH_VERSION: "not-a-version", DSH_CLI_VERSION: "0.3.0" }, resolveMissing),
    ).toBe("0.3.0");
    expect(readHostVersion({}, resolveMissing)).toBeUndefined();
  });

  it("falls back to a resolvable host manifest", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-hostver-"));
    try {
      const manifest = join(dir, "package.json");
      await writeFile(manifest, JSON.stringify({ version: "0.4.0-rc.2" }));
      const resolve = (name: string): string => {
        if (name === "@deepseek-ai/dsh-app-boot/package.json") throw new Error("absent");
        return manifest;
      };
      expect(readHostVersion({}, resolve)).toBe("0.4.0-rc.2");
      // A resolvable but malformed manifest is skipped, not thrown.
      await writeFile(manifest, JSON.stringify({ version: 7 }));
      expect(readHostVersion({}, resolve)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("returns undefined through the real resolver when no host manifest is installed", () => {
    // Exercises the production resolver: a plugin bundle legitimately sees no
    // host manifest, which must be a normal answer rather than a failure.
    expect(readHostVersion({})).toBeUndefined();
  });

  it("classifies exact versions into tiers that never gate behaviour", () => {
    for (const version of VERIFIED_HOSTS) expect(hostTierOf(version)).toBe("verified");
    expect(VERIFIED_HOSTS).toContain("0.3.0-rc.4");
    expect(hostTierOf("0.3.0")).toBe("forward");
    expect(hostTierOf("0.3.99")).toBe("forward");
    expect(hostTierOf("0.4.0")).toBe("unverified");
    expect(hostTierOf("1.2.3")).toBe("unverified");
    expect(hostTierOf(undefined)).toBe("unverified");
    expect(hostTierOf("nightly")).toBe("unverified");
    expect(FORWARD_HOST_LINES).toEqual([{ major: 0, minor: 3 }]);
    expect(HOST_FLOOR).toBe("0.2.3-alpha.2");
  });
});

describe("capability probe", () => {
  it("reports a complete host as fully capable", () => {
    const report = probeHostContract(
      host({
        storage: { backend: { get: () => ({ kv: { open: () => {} } }) } },
        settings: { configure: () => {} },
        credentials: { resolve: () => {}, set: () => {}, unset: () => {} },
        approval: { request: () => {} },
        workingDirectory: { get: () => {} },
        tools: { register: () => {} },
        launchEnvironment: { get: () => undefined, getFrom: () => undefined },
      }),
      { env: { DSH_VERSION: "0.3.0" }, resolve: resolveMissing, now: NOW },
    );
    expect(report.version).toBe("0.3.0");
    expect(report.tier).toBe("forward");
    expect(report.missing).toEqual([]);
    expect(report.degraded).toEqual([]);
    expect(report.checkedAt).toBe("2026-12-13T00:00:00.000Z");
    expect(report.capabilities.every((row) => row.ok)).toBe(true);
    expect(hostContractSummary(report)).toBe("host 0.3.0 (forward)");
  });

  it("lists optional services as degraded instead of failing the mount", () => {
    const report = probeHostContract(host(), { env: {}, resolve: resolveMissing, now: NOW });
    expect(report.version).toBeUndefined();
    expect(report.missing).toEqual([]);
    expect(report.degraded).toEqual([
      "storage",
      "settings",
      "credentials",
      "approval",
      "workingDirectory",
      "tools",
      "launchEnvironment",
    ]);
    expect(report.notes.join(" ")).toContain("宿主版本不可见");
    expect(report.notes.join(" ")).toContain("可选能力缺失");
    expect(hostContractSummary(report)).toContain("degraded storage");
    expect(() => assertHostContract(report)).not.toThrow();
  });

  it("treats a missing Cordis primitive as a required failure", () => {
    const report = probeHostContract(
      { get: () => undefined, effect: undefined, on: () => {} },
      { env: { DSH_VERSION: "0.4.2" }, resolve: resolveMissing, now: NOW },
    );
    expect(report.tier).toBe("unverified");
    expect(report.missing).toEqual(["cordis"]);
    expect(report.notes.join(" ")).toContain("0.4.2");
    expect(() => assertHostContract(report)).toThrowError(/ctx.get \/ ctx.effect \/ ctx.on/u);
    try {
      assertHostContract(report);
    } catch (error) {
      expect((error as { code?: string }).code).toBe(ErrorCode.hostIncompatible);
      expect((error as { details?: unknown }).details).toBe(report);
    }
  });

  it("honours caller-declared required capabilities", () => {
    const report = probeHostContract(host(), {
      required: ["tools"],
      env: { DSH_VERSION: "0.3.1" },
      resolve: resolveMissing,
      now: NOW,
    });
    expect(report.missing).toEqual(["tools"]);
    expect(() => assertHostContract(report)).toThrowError(/tools/u);
  });

  it("survives a service getter that throws", () => {
    const report = probeHostContract(
      {
        get(name: string) {
          if (name === "storage") throw new Error("broken service");
          return undefined;
        },
        effect: () => () => {},
        on: () => {},
      },
      { env: { DSH_VERSION: "0.3.0-rc.1" }, resolve: resolveMissing, now: NOW },
    );
    expect(report.tier).toBe("verified");
    expect(report.degraded).toContain("storage");
  });

  it("produces plain data that survives lossless JSON", () => {
    const report = probeHostContract(host(), { env: {}, resolve: resolveMissing });
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    expect(Object.values(report).some((value) => value === undefined)).toBe(false);
  });
});
