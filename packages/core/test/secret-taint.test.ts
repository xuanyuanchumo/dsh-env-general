import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  MemoryStateStore,
  diffValues,
  interpolateValues,
  type Config,
  type ResolvedValue,
} from "../src/index.js";

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 100,
};

function value(text: string, secret = false, key = "X"): ResolvedValue {
  return { key, value: text, kind: secret ? "secret" : "string", secret, sources: [] };
}

describe("secret material propagates through ${VAR} interpolation", () => {
  it("taints direct, chained, and PATH-style references to a secret", () => {
    const values = new Map<string, ResolvedValue>([
      ["TOKEN", value("s3cret", true, "TOKEN")],
      ["AUTH", value("Bearer ${TOKEN}", false, "AUTH")],
      ["CHAINED", value("${AUTH}-extra", false, "CHAINED")],
      ["PLAIN", value("plain", false, "PLAIN")],
      ["MIXED", value("${PLAIN}:${TOKEN}", false, "MIXED")],
    ]);
    interpolateValues(values, false);
    expect(values.get("TOKEN")).toMatchObject({ value: "s3cret", secret: true });
    expect(values.get("AUTH")).toMatchObject({ value: "Bearer s3cret", secret: true });
    expect(values.get("CHAINED")).toMatchObject({ value: "Bearer s3cret-extra", secret: true });
    expect(values.get("MIXED")).toMatchObject({ value: "plain:s3cret", secret: true });
    expect(values.get("PLAIN")).toMatchObject({ value: "plain", secret: false });
  });

  it("keeps a plain key plain when it only references plain values", () => {
    const values = new Map<string, ResolvedValue>([
      ["A", value("1", false, "A")],
      ["B", value("a=${A}", false, "B")],
    ]);
    interpolateValues(values, false);
    expect(values.get("B")).toMatchObject({ value: "a=1", secret: false });
  });

  it("does not taint escaped or unknown references", () => {
    const values = new Map<string, ResolvedValue>([
      ["TOKEN", value("s3cret", true, "TOKEN")],
      ["ESCAPED", value("$${TOKEN}", false, "ESCAPED")],
      ["UNKNOWN", value("${NOT_OURS}", false, "UNKNOWN")],
    ]);
    interpolateValues(values, false);
    expect(values.get("ESCAPED")).toMatchObject({ value: "${TOKEN}", secret: false });
    expect(values.get("UNKNOWN")).toMatchObject({ value: "${NOT_OURS}", secret: false });
  });

  it("taints a key that inlines a value whose own reference is escaped or secret", () => {
    const values = new Map<string, ResolvedValue>([
      ["TOKEN", value("s3cret", true, "TOKEN")],
      ["WRAP", value("<${TOKEN}>", false, "WRAP")],
      ["OUTER", value("o:${WRAP}", false, "OUTER")],
    ]);
    interpolateValues(values, false);
    expect(values.get("OUTER")).toMatchObject({ value: "o:<s3cret>", secret: true });
  });
});

describe("diffs mask secret flags, not only the stored kind", () => {
  it("masks a path that inherited secret material while its kind is path", () => {
    const before = new Map([
      ["path", { key: "PATH", value: "/secret/bin", kind: "path", secret: true }],
    ]);
    const after = new Map([
      ["path", { key: "PATH", value: "/plain/bin:/secret/bin", kind: "path", secret: true }],
    ]);
    const [row] = diffValues(before, after);
    expect(row).toMatchObject({ key: "PATH", action: "update", masked: true });
    expect(row?.before).toBe("****");
    expect(row?.after).toBe("****");
  });

  it("masks an unchanged row when the value became secret without changing text", () => {
    const before = new Map([["k", { key: "AUTH", value: "Bearer s3cret", kind: "string" }]]);
    const after = new Map([
      ["k", { key: "AUTH", value: "Bearer s3cret", kind: "string", secret: true }],
    ]);
    const [row] = diffValues(before, after);
    expect(row).toMatchObject({ action: "unchanged", masked: true, before: "****", after: "****" });
  });

  it("masks add and remove sides when secret is set", () => {
    const added = diffValues(
      new Map(),
      new Map([["k", { key: "A", value: "hidden", secret: true }]]),
    );
    expect(added[0]).toMatchObject({ action: "add", after: "****", masked: true });
    const removed = diffValues(
      new Map([["k", { key: "A", value: "hidden", secret: true }]]),
      new Map(),
    );
    expect(removed[0]).toMatchObject({ action: "remove", before: "****", masked: true });
  });
});

describe("service-level masking of interpolated secrets", () => {
  const store = new MemoryStateStore();
  const core = new EnvService(new Context(), config, { store });

  it("masks, redacts, and audits a plain key that renders a secret", async () => {
    await core.apply((await core.planSet("user", "TOKEN", "s3cret", { kind: "secret" })).id);
    await core.apply((await core.planSet("user", "AUTH", "Bearer ${TOKEN}")).id);

    const resolved = await core.resolve("user", false);
    expect(resolved.values.AUTH).toMatchObject({ value: "Bearer s3cret", secret: true });

    const masked = await core.get("AUTH", "user");
    expect(masked.masked).toBe(true);
    expect(masked.value).toBeUndefined();

    const revealed = await core.get("AUTH", "user", { reveal: true });
    expect(revealed.value).toBe("Bearer s3cret");

    const exported = await core.export("user");
    expect(exported.values.AUTH).toBe("****");
    expect(exported.secretKeys).toContain("AUTH");
    expect(JSON.stringify(exported)).not.toContain("s3cret");

    const plan = await core.planSet("user", "OTHER", "x");
    const authRow = plan.diff.find((row) => row.key === "AUTH");
    expect(authRow).toMatchObject({ action: "unchanged", masked: true, after: "****" });
    expect(JSON.stringify(plan)).not.toContain("s3cret");
  });

  it("masks a PATH that merged a plain segment over a secret lower layer", async () => {
    await core.apply((await core.planSet("user", "PATH", "/secret/bin", { kind: "secret" })).id);
    await core.apply(
      (
        await core.planSet("profile:work", "PATH", "/plain/bin", {
          strategy: "prepend",
          kind: "path",
        })
      ).id,
    );
    const resolved = await core.resolve("profile:work", false);
    expect(resolved.values.PATH).toMatchObject({
      value: "/plain/bin:/secret/bin",
      kind: "path",
      secret: true,
    });
    const plan = await core.planSet("profile:work", "OTHER", "1");
    const row = plan.diff.find((item) => item.key === "PATH");
    expect(row).toMatchObject({ masked: true, before: "****", after: "****" });
    expect(JSON.stringify(plan)).not.toContain("/secret/bin");
  });
});
