import { describe, expect, it } from "vitest";
import { cleanSignatureKeys, signatureKeyCount } from "../src/client/components/runtime-sources.js";

describe("source keyring form helpers", () => {
  it("normalizes keyring rows and drops empty keys", () => {
    expect(cleanSignatureKeys(undefined)).toEqual([]);
    expect(cleanSignatureKeys("not-an-array")).toEqual([]);
    expect(
      cleanSignatureKeys([
        { id: " 2026-a ", publicKey: " key-a " },
        { id: "  ", publicKey: "key-b" },
        { id: "empty", publicKey: "   " },
        null,
        {},
      ]),
    ).toEqual([{ id: "2026-a", publicKey: "key-a" }, { publicKey: "key-b" }]);
  });

  it("counts the primary key plus rotation keys", () => {
    expect(signatureKeyCount(undefined)).toBe(0);
    expect(signatureKeyCount({})).toBe(0);
    expect(signatureKeyCount({ publicKey: "  " })).toBe(0);
    expect(signatureKeyCount({ publicKey: "a" })).toBe(1);
    expect(
      signatureKeyCount({ publicKey: "a", publicKeys: [{ publicKey: "b" }, { publicKey: "c" }] }),
    ).toBe(3);
    expect(signatureKeyCount({ publicKeys: [{ publicKey: "b" }] })).toBe(1);
  });

  it("preserves revocation and expiry status while normalizing rows", () => {
    expect(
      cleanSignatureKeys([
        { id: "old", publicKey: "key-a", revoked: true, notAfter: " 2027-01-01T00:00:00.000Z " },
        { publicKey: "key-b", revoked: false, notAfter: "  " },
      ]),
    ).toEqual([
      { id: "old", publicKey: "key-a", notAfter: "2027-01-01T00:00:00.000Z", revoked: true },
      { publicKey: "key-b" },
    ]);
  });

  it("counts only unrevoked keys toward the active trust badge", () => {
    expect(
      signatureKeyCount({
        publicKey: "a",
        publicKeys: [{ publicKey: "b", revoked: true }, { publicKey: "c" }],
      }),
    ).toBe(2);
    expect(signatureKeyCount({ publicKeys: [{ publicKey: "b", revoked: true }] })).toBe(0);
  });
});
