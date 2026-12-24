import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CoreDiagnostics,
  FileDiagnosticSink,
  parseProjectFile,
  sanitizeDiagnosticText,
  type DiagnosticsFileSink,
} from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

describe("R40 diagnostic redaction", () => {
  const secrets: Array<[label: string, input: string, leaked: string, expected: string]> = [
    [
      "prefixed token",
      "GITHUB_TOKEN=ghp_abcdef1234567890",
      "ghp_abcdef1234567890",
      "GITHUB_TOKEN=[redacted]",
    ],
    [
      "prefixed api key",
      "OPENAI_API_KEY=sk-proj-abcdef1234567890",
      "sk-proj-abcdef1234567890",
      "OPENAI_API_KEY=[redacted]",
    ],
    ["client secret", "client_secret=abcdef123456", "abcdef123456", "client_secret=[redacted]"],
    ["access token", "access_token=abcdef123456", "abcdef123456", "access_token=[redacted]"],
    ["refresh token", "refresh_token: abcdef123456", "abcdef123456", "refresh_token: [redacted]"],
    [
      "AWS secret",
      "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      "wJalrXUtnFEMI",
      "AWS_SECRET_ACCESS_KEY=[redacted]",
    ],
    [
      "AWS access key id",
      "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE",
      "AKIAIOSFODNN7EXAMPLE",
      "AWS_ACCESS_KEY_ID=[redacted]",
    ],
    ["secret key", "SECRET_KEY=mysecretvalue", "mysecretvalue", "SECRET_KEY=[redacted]"],
    ["user password", "MY_PASSWORD=hunter2", "hunter2", "MY_PASSWORD=[redacted]"],
    ["header case", "x-api-key: abcdef123456", "abcdef123456", "x-api-key: [redacted]"],
    ["short bearer", "Authorization: Bearer abc", "abc", "Authorization: [redacted]"],
    [
      "JSON quoted key",
      '{"password": "hunter2", "user": "bob"}',
      "hunter2",
      '{"password": [redacted], "user": "bob"}',
    ],
    [
      "URL userinfo",
      "connect postgres://alice:s3cr3t@db.example.com/app",
      "s3cr3t",
      "postgres://[redacted]@db.example.com/app",
    ],
  ];

  it.each(secrets)("masks %s without leaking the value", (_label, input, leaked, expected) => {
    const cleaned = sanitizeDiagnosticText(input, 240);
    expect(cleaned).not.toContain(leaked);
    expect(cleaned).toContain(expected);
  });

  it("keeps ordinary words and intact Bearer redaction untouched", () => {
    expect(sanitizeDiagnosticText("monkey=banana", 240)).toBe("monkey=banana");
    expect(
      sanitizeDiagnosticText(
        "failed token=supersecret\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz",
        120,
      ),
    ).toContain("Authorization: Bearer [redacted]");
  });
});

describe("R40 failure audit retention", () => {
  it("keeps only the newest monthly failure audit files", async () => {
    const dir = await tempDir("dsh-env-audit-prune-");
    const sink = new FileDiagnosticSink(dir);
    const diagnostics = new CoreDiagnostics({ getSink: () => sink });
    const months = [
      "2025-10",
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ];
    for (const month of months) {
      await sink.append(`audit/failures-${month}.ndjson`, "{}\n");
    }
    // Non-audit and non-matching files must never be touched by retention.
    await sink.append("audit/failures-notes.ndjson", "{}\n");
    await sink.append("logs/plugin-2025-01-01.ndjson", "{}\n");

    await diagnostics.pruneFailures();

    const kept = (await sink.list("audit"))
      .filter((name) => /^audit\/failures-\d{4}-\d{2}/u.test(name))
      .sort();
    expect(kept).toHaveLength(12);
    expect(kept[0]).toBe("audit/failures-2026-01.ndjson");
    expect(kept.at(-1)).toBe("audit/failures-2026-12.ndjson");
    expect(await readFile(join(dir, "audit", "failures-notes.ndjson"), "utf8")).toBe("{}\n");
    expect(await readFile(join(dir, "logs", "plugin-2025-01-01.ndjson"), "utf8")).toBe("{}\n");
    expect((await readdir(join(dir, "audit"))).sort()).toEqual([
      "failures-2026-01.ndjson",
      "failures-2026-02.ndjson",
      "failures-2026-03.ndjson",
      "failures-2026-04.ndjson",
      "failures-2026-05.ndjson",
      "failures-2026-06.ndjson",
      "failures-2026-07.ndjson",
      "failures-2026-08.ndjson",
      "failures-2026-09.ndjson",
      "failures-2026-10.ndjson",
      "failures-2026-11.ndjson",
      "failures-2026-12.ndjson",
      "failures-notes.ndjson",
    ]);
  });

  it("records audit prune failures in the bounded failure error ring", async () => {
    const sink: DiagnosticsFileSink = {
      append: async () => undefined,
      list: async () => {
        throw new Error("audit dir unreadable token=hunter2");
      },
      delete: async () => undefined,
    };
    const diagnostics = new CoreDiagnostics({ getSink: () => sink });
    await expect(diagnostics.pruneFailures()).resolves.toBeUndefined();
    const summary = diagnostics.summary();
    expect(summary.failureAudit.errors).toBe(1);
    expect(summary.failureAudit.lastError).toBe("audit dir unreadable token=[redacted]");
    expect(summary.logPersistence.errors).toBe(0);
  });
});

describe("R40 project file prototype-safe environment keys", () => {
  it("accepts Object.prototype names as ordinary environment keys", async () => {
    const dir = await tempDir("dsh-env-project-env-");
    const file = join(dir, ".dshenv.toml");
    await writeFile(
      file,
      [
        "[project]",
        'name = "proto"',
        "[env]",
        'constructor = "a"',
        'toString = "b"',
        '__proto__ = "c"',
        'hasOwnProperty = "d"',
        'PATH = "/x"',
        "",
      ].join("\n"),
    );
    const info = parseProjectFile(await readFile(file, "utf8"), file);
    expect(Object.keys(info.env)).toEqual([
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
      "PATH",
    ]);
    expect(info.env.constructor).toBe("a");
    expect(info.env.toString).toBe("b");
    expect(info.env["__proto__"]).toBe("c");
    expect(info.env.hasOwnProperty).toBe("d");
    expect(info.env.PATH).toBe("/x");
    // The returned map stays a plain object with an untouched prototype.
    expect(Object.getPrototypeOf(info.env)).toBe(Object.prototype);
    expect(({} as { c?: string }).c).toBeUndefined();
  });

  it("still rejects a real duplicate key among prototype-named entries", () => {
    expect(() => parseProjectFile('[env]\nconstructor = "a"\nconstructor = "b"\n')).toThrow(
      /duplicate environment variable: constructor/u,
    );
  });
});
