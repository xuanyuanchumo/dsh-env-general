import { describe, expect, it } from "vitest";
import { createState, normalizeState } from "../src/index.js";

describe("normalizeState repair surface", () => {
  it("returns a fresh state for non-object documents", () => {
    for (const raw of [null, undefined, "text", 42, true, []]) {
      expect(normalizeState(raw)).toMatchObject({ version: 1, seq: 0 });
    }
    expect(normalizeState({}).scopes.user).toMatchObject({ kind: "user" });
    expect(normalizeState({ scopes: [], entries: [], revisions: [] }).entries.user).toEqual({});
  });

  it("repairs malformed nodes, entries, ledgers, snapshots and segments in one pass", () => {
    const long = "x".repeat(32_768);
    const state = normalizeState({
      scopes: {
        sys: { id: "sys", kind: "sys", parent: "missing" },
        user: {
          label: "",
          parent: "user",
          origin: "C:/work",
          globs: ["src", 7],
          managed: "bad",
          readOnly: true,
        },
        "profile:desk": {},
        "project:p": { parent: "ghost" },
        "profile:raw": "not-a-node",
      },
      entries: {
        user: {
          NUM: { value: 42, kind: "secret" },
          NIL: { value: null, strategy: "append" },
          NUL: { value: "a\0b" },
          LONG: { value: long },
          PATH: { value: "", strategy: "append", priority: 1e300 },
          "1BAD": { key: "1BAD", value: "x" },
          alias: { key: "GOOD", value: "1", updatedBy: "me", updatedAt: "t" },
          EMPTY: { key: "EMPTY" },
        },
        "profile:desk": { A: { value: "1" } },
        "profile:raw": { B: { value: "2" } },
        "bad scope": { C: { value: "3" } },
      },
      revisions: { user: 3.5, "profile:desk": 2 },
      ledgers: {
        user: { managed: { node: 5, ok: "/v" }, order: ["ok", 3] },
        "profile:desk": "bad-ledger",
      },
      snapshots: {
        bad: "nope",
        noDate: { ref: "r1", scope: "user" },
        coerced: {
          ref: "r2",
          scope: "user",
          revision: 2.5,
          createdAt: "t",
          entries: { A: { value: "1" } },
          ledger: { managed: { java: "/jdk" }, order: ["java"] },
          reason: "manual",
          keyCount: 1.5,
          digest: 5,
        },
        complete: {
          ref: "r3",
          scope: "user",
          revision: 4,
          createdAt: "t",
          reason: "apply",
          keyCount: 2,
          digest: "d",
          entries: "bad",
          ledger: "bad",
        },
      },
      plans: "bad",
      journal: [{ seq: 7 }],
      journalSegments: {
        none: "bad",
        noRange: { from: "1", to: 2 },
        sparse: { from: 1, to: 2, count: 2.5, file: 3, records: "bad" },
        real: {
          id: 5,
          from: 1,
          to: 2,
          count: 2,
          file: "journal/1-2.ndjson",
          records: [null, { seq: "2" }, { seq: 2, ts: "t" }],
        },
      },
      seq: "9",
      activeProject: { scope: "project:p", file: "f", cwd: "c" },
    });

    expect(state.scopes.sys?.parent).toBeUndefined();
    expect(state.scopes.user).toMatchObject({
      kind: "user",
      label: "User",
      parent: "sys",
      origin: "C:/work",
      globs: ["src"],
      readOnly: true,
    });
    expect(state.scopes["profile:desk"]).toMatchObject({ kind: "profile", label: "desk" });
    expect(state.scopes["project:p"]?.parent).toBe("dshGlobal");
    expect(state.scopes["profile:raw"]).toMatchObject({ kind: "profile", label: "raw" });

    expect(state.entries.user?.NUM).toMatchObject({ value: "42", kind: "secret" });
    expect(state.entries.user?.NIL).toMatchObject({ value: "", strategy: "replace" });
    expect(state.entries.user?.NUL).toBeUndefined();
    expect(state.entries.user?.LONG).toBeUndefined();
    expect(state.entries.user?.PATH).toMatchObject({ value: "", strategy: "append", priority: 0 });
    expect(state.entries.user?.["1BAD"]).toBeUndefined();
    expect(state.entries.user?.GOOD).toMatchObject({ value: "1", updatedBy: "me" });
    expect(state.entries.user?.EMPTY).toMatchObject({ value: "" });
    expect(state.entries["profile:desk"]?.A?.value).toBe("1");
    expect(state.entries["profile:raw"]?.B?.value).toBe("2");
    expect(state.entries["bad scope"]).toBeUndefined();

    expect(state.revisions.user).toBe(0);
    expect(state.revisions["profile:desk"]).toBe(2);
    expect(state.ledgers.user).toEqual({ managed: { ok: "/v" }, order: ["ok"] });
    expect(state.ledgers["profile:desk"]).toEqual({ managed: {}, order: [] });

    expect(state.snapshots.bad).toBeUndefined();
    expect(state.snapshots.noDate).toBeUndefined();
    expect(state.snapshots.r2).toMatchObject({
      revision: 0,
      entries: { A: { value: "1" } },
      ledger: { managed: { java: "/jdk" }, order: ["java"] },
    });
    expect(state.snapshots.r2?.reason).toBeUndefined();
    expect(state.snapshots.r2?.keyCount).toBeUndefined();
    expect(state.snapshots.r2?.digest).toBeUndefined();
    expect(state.snapshots.r3).toMatchObject({
      revision: 4,
      reason: "apply",
      keyCount: 2,
      digest: "d",
    });
    expect(state.snapshots.r3?.entries).toBeUndefined();
    expect(state.snapshots.r3?.ledger).toBeUndefined();

    expect(state.plans).toEqual({});
    expect(state.journalSegments?.none).toBeUndefined();
    expect(state.journalSegments?.noRange).toBeUndefined();
    expect(state.journalSegments?.sparse).toEqual({ id: "sparse", from: 1, to: 2 });
    expect(state.journalSegments?.real).toEqual({
      id: "real",
      from: 1,
      to: 2,
      count: 2,
      file: "journal/1-2.ndjson",
      records: [{ seq: 2, ts: "t" }],
    });
    expect(state.seq).toBe(7);
    expect(state.activeProject).toBeUndefined();
  });

  it("keeps a valid active project and a sequence ahead of the journal", () => {
    const state = normalizeState({
      journal: [{ seq: 2 }],
      seq: 9,
      activeProject: { scope: "project:p", file: "f", cwd: "c", activatedAt: "now" },
    });
    expect(state.seq).toBe(9);
    expect(state.activeProject).toEqual({
      scope: "project:p",
      file: "f",
      cwd: "c",
      activatedAt: "now",
    });
  });

  it("gives every registered node its sibling maps", () => {
    const state = normalizeState({ scopes: { "profile:only": { id: "profile:only" } } });
    expect(state.entries["profile:only"]).toEqual({});
    expect(state.revisions["profile:only"]).toBe(0);
    expect(state.ledgers["profile:only"]).toEqual({ managed: {}, order: [] });
    expect(createState().seq).toBe(0);
  });

  it("keeps canonical entries by reference so large states do not clone on load", () => {
    const state = createState();
    const entry = {
      key: "A",
      value: "1",
      kind: "string" as const,
      strategy: "replace" as const,
      priority: 1,
      updatedAt: "2026-12-12T00:00:00.000Z",
    };
    state.entries.user = { A: entry };
    const normalized = normalizeState(state);
    expect(normalized.entries.user.A).toBe(entry);
  });

  it("drops plans and journal rows that would crash apply", () => {
    const state = normalizeState({
      plans: {
        p1: {
          id: "p1",
          scope: "user",
          baseRevision: 1,
          createdAt: "t",
          expiresAt: "t",
          ops: [],
          diff: [],
          actor: "me",
        },
        bad: null,
        missing: { id: "missing" },
      },
      journal: [null, { seq: 2 }],
    });
    expect(state.plans.p1).toMatchObject({ id: "p1", actor: "me", baseRevision: 1 });
    expect(state.plans.bad).toBeUndefined();
    expect(state.plans.missing).toBeUndefined();
    expect(state.journal).toEqual([{ seq: 2 }]);
  });
});
