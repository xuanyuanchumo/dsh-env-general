// R43: audit trail and update report hooks split from hooks.ts.
import type { AuditData, UpdateReportView } from "./contracts.js";
import type { Ui } from "./types.js";
import { errorText } from "./types.js";

/**
 * Append an older audit page to the records already loaded.
 *
 * Pages are newest-first. New records can arrive between requests, so a row
 * may appear on two adjacent pages; sequence numbers are stable and make a
 * cheap dedupe key.
 */
export function mergeAuditPages(previous: AuditData | null, next: AuditData): AuditData {
  if (!previous) return next;
  const seen = new Set((previous.records ?? []).map((row) => row.seq));
  const records = [...(previous.records ?? [])];
  for (const row of next.records ?? []) {
    if (!seen.has(row.seq)) {
      seen.add(row.seq);
      records.push(row);
    }
  }
  return { ...next, records, total: next.total ?? previous.total };
}

/**
 * Read every page of the audit trail for an explicit download.
 *
 * The tool caps one response at 500 rows, so walking `offset` is the only way
 * to get a complete file. Rows may shift between pages when a write lands
 * concurrently; sequence numbers dedupe overlaps. The page guard keeps a
 * retention race from looping forever.
 */
export async function fetchAuditTrail(
  call: (name: string, args: Record<string, unknown>) => Promise<AuditData>,
  base: Record<string, unknown>,
  pageSize = 500,
): Promise<AuditData> {
  const first = await call("env_journal", { ...base, limit: pageSize });
  const records = [...(first.records ?? [])];
  const seen = new Set(records.map((row) => row.seq));
  let offset = records.length;
  let total = first.total ?? records.length;
  for (let page = 0; offset < total && page < 200; page += 1) {
    const next = await call("env_journal", { ...base, limit: pageSize, offset });
    const rows = next.records ?? [];
    if (!rows.length) break;
    offset += rows.length;
    total = next.total ?? total;
    for (const row of rows) {
      if (!seen.has(row.seq)) {
        seen.add(row.seq);
        records.push(row);
      }
    }
  }
  return { ...first, records, total };
}

export function useAudit(
  ui: Ui,
  scope: string,
  tab: string,
  auditScoped: boolean,
  auditOp: string,
  onError: (message: string) => void,
) {
  const { React, useState, useEffect, useCallback, callTool } = ui;
  const sequence = React.useRef(0);
  const active = React.useRef<AbortController | null>(null);
  const lastQuery = React.useRef("");
  const [audit, setAudit] = useState<AuditData | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const loadAudit = useCallback(
    async (scoped: boolean, offset = 0, op = auditOp) => {
      const queryKey = `${scoped ? scope : "*"}:${op || "all"}`;
      if (offset === 0 && lastQuery.current !== queryKey) {
        lastQuery.current = queryKey;
        setAudit(null);
      }
      const id = ++sequence.current;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setAuditBusy(true);
      try {
        const args: Record<string, unknown> = { limit: 500 };
        if (scoped) args.scope = scope;
        if (op && op !== "all") args.op = op;
        if (offset > 0) args.offset = offset;
        const next = await callTool<AuditData>("env_journal", args, {
          signal: controller.signal,
        });
        if (id === sequence.current) {
          setAudit((previous) => (offset > 0 ? mergeAuditPages(previous, next) : next));
        }
      } catch (reason) {
        if (!controller.signal.aborted && id === sequence.current) onError(errorText(reason));
      } finally {
        if (active.current === controller) active.current = null;
        if (id === sequence.current) setAuditBusy(false);
      }
    },
    [scope, auditOp, callTool, onError],
  );
  useEffect(() => {
    if (tab === "audit") void loadAudit(auditScoped);
    return () => {
      sequence.current += 1;
      active.current?.abort();
    };
  }, [tab, auditScoped, auditOp, loadAudit]);
  return { audit, auditBusy, loadAudit };
}

export function useUpdateReport(
  ui: Ui,
  notify: (text: string, kind?: "ok" | "error") => void,
  onError: (message: string) => void,
) {
  const { React, useState, callTool } = ui;
  const inFlight = React.useRef(false);
  const active = React.useRef<AbortController | null>(null);
  const [updateReport, setUpdateReport] = useState<UpdateReportView | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  React.useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  const runUpdateCheck = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController();
    active.current = controller;
    setUpdateBusy(true);
    try {
      const report = await callTool<UpdateReportView>(
        "runtime_check_updates",
        {},
        { signal: controller.signal },
      );
      setUpdateReport(report);
      const rows = report.runtimes || [];
      const count = (status: string) => rows.filter((row) => row.status === status).length;
      notify(
        `检查完成：${count("update")} 个可更新，${count("available")} 个可安装，${count("current")} 个已最新` +
          (count("unavailable") ? `，${count("unavailable")} 个失败` : ""),
      );
    } catch (reason) {
      if (!controller.signal.aborted) onError(errorText(reason));
    } finally {
      if (active.current === controller) active.current = null;
      inFlight.current = false;
      setUpdateBusy(false);
    }
  };
  return { updateReport, setUpdateReport, updateBusy, runUpdateCheck };
}
