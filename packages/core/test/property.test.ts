import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyOps,
  globToRegExp,
  interpolateValues,
  joinPath,
  parseEnvFile,
  reconcilePath,
  resolveLayers,
  splitPath,
  toDotenv,
  type EnvEntry,
  type MergeLayer,
  type ScopeId,
} from "../src/index.js";

const segment = fc.stringMatching(/^[A-Za-z0-9_.-]{1,8}$/u);
const segments = fc.array(segment, { minLength: 1, maxLength: 8 });
const value = fc.stringMatching(/^[A-Za-z0-9_.-]{1,12}$/u);
const printableValue = fc.string({ maxLength: 20 }).filter((text) => !text.includes("\0"));
const plainValue = printableValue.filter((text) => !text.includes("$"));
const literalGlob = fc.stringMatching(/^[A-Za-z0-9_.:/\\@%+=, -]{1,20}$/u);

function entry(valueText: string): EnvEntry {
  return {
    key: "FOO",
    value: valueText,
    kind: "literal",
    strategy: "replace",
    priority: 0,
    updatedAt: "2026-12-09T00:00:00.000Z",
  };
}

describe("core algebraic properties", () => {
  it("splitPath(joinPath(parts)) is the identity for simple segments", () => {
    fc.assert(
      fc.property(segments, (parts) => {
        expect(splitPath(joinPath(parts, true), true)).toEqual(parts);
        expect(splitPath(joinPath(parts, false), false)).toEqual(parts);
      }),
      { numRuns: 1_000 },
    );
  });

  it("reconcilePath is idempotent after the first reconciliation", () => {
    fc.assert(
      fc.property(segments, segments, segments, (current, next, previous) => {
        const once = reconcilePath(joinPath(current, true), next, previous, "prepend", true);
        const twice = reconcilePath(once.value, next, next, "prepend", true);
        expect(twice.value).toBe(once.value);
      }),
      { numRuns: 1_000 },
    );
  });

  it("the last scalar layer wins", () => {
    fc.assert(
      fc.property(value, value, (first, last) => {
        const layers: MergeLayer[] = [
          { scope: "user" as ScopeId, entries: { FOO: entry(first) } },
          { scope: "project" as ScopeId, entries: { FOO: entry(last) } },
        ];
        const result = resolveLayers(layers);
        expect(result.values.get("FOO")?.value).toBe(last);
      }),
      { numRuns: 1_000 },
    );
  });

  it("parseEnvFile(toDotenv(values)) round-trips values", () => {
    fc.assert(
      fc.property(printableValue, (text) => {
        const rows = parseEnvFile(toDotenv({ FOO: text }));
        expect(rows).toEqual([{ key: "FOO", value: text }]);
      }),
      { numRuns: 1_000 },
    );
  });

  it("a literal glob matches itself", () => {
    fc.assert(
      fc.property(literalGlob, (text) => {
        expect(globToRegExp(text).test(text)).toBe(true);
      }),
      { numRuns: 1_000 },
    );
  });

  it("interpolation leaves values without references unchanged", () => {
    fc.assert(
      fc.property(plainValue, (text) => {
        const values = new Map([
          [
            "FOO",
            { key: "FOO", value: text, kind: "literal" as const, secret: false, sources: [] },
          ],
        ]);
        interpolateValues(values, false);
        expect(values.get("FOO")?.value).toBe(text);
      }),
      { numRuns: 1_000 },
    );
  });

  it("applyOps set then remove restores unrelated entries", () => {
    fc.assert(
      fc.property(value, value, (next, keep) => {
        const base = {
          FOO: entry("base"),
          BAR: { ...entry(keep), key: "BAR" },
        };
        const set = applyOps(base, [{ op: "set", entry: entry(next) }]);
        const removed = applyOps(set, [{ op: "remove", key: "FOO" }]);
        expect(set.FOO?.value).toBe(next);
        expect(removed.FOO).toBeUndefined();
        expect(removed.BAR).toEqual(base.BAR);
      }),
      { numRuns: 1_000 },
    );
  });
});
