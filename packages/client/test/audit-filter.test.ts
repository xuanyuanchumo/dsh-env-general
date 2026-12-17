import { describe, expect, it } from "vitest";
import type { JournalView } from "../src/client/contracts.js";
import {
  AUDIT_OP_FILTERS,
  AUDIT_OP_KEYS,
  auditOpKey,
  filterAuditRecords,
} from "../src/client/pages/audit.js";
import { translate } from "../src/client/i18n.js";
import { fetchAuditTrail, mergeAuditPages } from "../src/client/hooks.js";

const rows: JournalView[] = [
  { seq: 3, ts: "2026-12-14T00:00:03.000Z", op: "apply", scope: "user" },
  {
    seq: 2,
    ts: "2026-12-14T00:00:02.000Z",
    op: "reveal",
    scope: "user",
    keys: ["TOKEN"],
    actor: "tool:env_get",
  },
  { seq: 1, ts: "2026-12-14T00:00:01.000Z", op: "rollback", scope: "session" },
];

describe("audit operation filter", () => {
  it("keeps every record for all and narrows to one operation otherwise", () => {
    expect(filterAuditRecords(rows, "all").map((row) => row.seq)).toEqual([3, 2, 1]);
    expect(filterAuditRecords(rows, "reveal").map((row) => row.seq)).toEqual([2]);
    expect(filterAuditRecords(rows, "external")).toEqual([]);
    expect(AUDIT_OP_FILTERS).toContain("reveal");
  });

  it("never mutates the source array", () => {
    const filtered = filterAuditRecords(rows, "apply");
    filtered.pop();
    expect(rows).toHaveLength(3);
  });

  it("maps reveal rows to a translated badge label", () => {
    expect(auditOpKey("reveal")).toBe("audit.op.reveal");
    expect(auditOpKey("apply")).toBeUndefined();
    expect(translate("zh", AUDIT_OP_KEYS.reveal)).toBe("读取密钥");
    expect(translate("en", AUDIT_OP_KEYS.reveal)).toBe("Secret reveal");
    expect(translate("en", AUDIT_OP_KEYS.rollback, {})).toBe("Rollback");
    expect(translate("en", "audit.emptyFiltered", { op: "Secret reveal" })).toBe(
      "No audit records match this filter (Secret reveal).",
    );
  });

  it("appends older pages and deduplicates rows that moved between pages", () => {
    const first = {
      records: [rows[0]!, rows[1]!],
      total: 3,
    };
    const older = {
      records: [rows[2]!, rows[1]!],
      total: 3,
    };
    const merged = mergeAuditPages(first, older);
    expect(merged.records?.map((row) => row.seq)).toEqual([3, 2, 1]);
    expect(merged.total).toBe(3);
    expect(mergeAuditPages(null, older)).toBe(older);
  });

  it("walks every audit page for a complete download", async () => {
    const pages = new Map<number, JournalView[]>([
      [0, [rows[0]!, rows[1]!]],
      [2, [rows[2]!]],
    ]);
    const offsets: number[] = [];
    const full = await fetchAuditTrail(
      async (_name, args) => {
        const offset = Number(args.offset ?? 0);
        offsets.push(offset);
        return { records: pages.get(offset) ?? [], total: 3 };
      },
      { scope: "user" },
      2,
    );
    expect(offsets).toEqual([0, 2]);
    expect(full.records?.map((row) => row.seq)).toEqual([3, 2, 1]);
    expect(full.total).toBe(3);
  });
});
