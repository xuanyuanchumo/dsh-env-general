import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compareVersions, selectVersion, sortVersions } from "../src/index.js";

const version = fc
  .tuple(
    fc.integer({ min: 0, max: 50 }),
    fc.integer({ min: 0, max: 50 }),
    fc.integer({ min: 0, max: 50 }),
  )
  .map(([major, minor, patch]) => `${major}.${minor}.${patch}`);

describe("version ordering properties", () => {
  it("compareVersions is antisymmetric and reflexive", () => {
    fc.assert(
      fc.property(version, version, (a, b) => {
        expect(compareVersions(a, a)).toBe(0);
        const forward = compareVersions(a, b);
        const backward = compareVersions(b, a);
        // `-0` is a valid comparator result; normalize equal pairs before
        // checking antisymmetry so Object.is(-0, 0) does not create flakes.
        expect(forward === 0 ? 0 : forward).toBe(backward === 0 ? 0 : -backward);
      }),
      { numRuns: 1_000 },
    );
  });

  it("sortVersions is idempotent and descending", () => {
    fc.assert(
      fc.property(fc.array(version, { maxLength: 20 }), (versions) => {
        const rows = versions.map((item) => ({ version: item }));
        const once = sortVersions(rows);
        const twice = sortVersions(once);
        expect(twice.map((row) => row.version)).toEqual(once.map((row) => row.version));
        for (let index = 1; index < once.length; index += 1) {
          expect(
            compareVersions(once[index - 1]!.version, once[index]!.version),
          ).toBeGreaterThanOrEqual(0);
        }
      }),
      { numRuns: 1_000 },
    );
  });

  it("selectVersion returns the exact stable version", () => {
    fc.assert(
      fc.property(version, (wanted) => {
        const rows = [{ version: wanted }];
        const selected = selectVersion(rows, wanted);
        expect(selected?.row.version).toBe(wanted);
        expect(selected?.matchedBy).toBe("exact");
      }),
      { numRuns: 1_000 },
    );
  });
});
