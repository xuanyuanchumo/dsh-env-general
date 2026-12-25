/* 由 src/client 下的模块打包生成，请勿直接编辑。 */
(() => {
  var __DSH_ENV_CLIENT_BUNDLE__ = (function (exports) {
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    // src/client/types.ts
    /**
     * Human-readable error line that keeps the stable code and trace id visible.
     * Plain errors keep their original message; already-decorated messages are
     * left untouched so repeated formatting cannot stack suffixes.
     */
    function errorText(reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      const value = reason;
      const details =
        value?.details && typeof value.details === "object" && !Array.isArray(value.details)
          ? value.details
          : void 0;
      const code = typeof value?.code === "string" && value.code.length > 0 ? value.code : void 0;
      const traceId =
        typeof value?.traceId === "string" && value.traceId.length > 0
          ? value.traceId
          : typeof details?.traceId === "string" && details.traceId.length > 0
            ? details.traceId
            : void 0;
      if (!code && !traceId) return message;
      const suffix = [code, traceId ? `trace ${traceId}` : void 0].filter(Boolean).join(", ");
      if (message.includes(suffix)) return message;
      if (code && traceId && message.includes(code) && message.includes(traceId)) return message;
      return `${message} [${suffix}]`;
    }
    /** True when the server rejected a save because another window changed the same fields. */
    function isConfigConflict(message) {
      return /configuration changed by another DSH window/u.test(message);
    }
    /** Extract field-level conflict details from an API error without trusting its shape. */
    function conflictFields(reason) {
      const details = reason?.details;
      if (!details || !Array.isArray(details.conflicts)) return [];
      const fields = [];
      for (const value of details.conflicts) {
        if (!value || typeof value !== "object") continue;
        const row = value;
        if (
          typeof row.path !== "string" ||
          typeof row.mine !== "string" ||
          typeof row.disk !== "string"
        )
          continue;
        fields.push({
          path: row.path,
          base: typeof row.base === "string" ? row.base : "",
          mine: row.mine,
          disk: row.disk,
        });
      }
      return fields;
    }
    var OVERVIEW_EFFECTIVE_PAGE = 2e3;
    function useOverview(ui, scope) {
      const { React, useState, useEffect, useCallback, request } = ui;
      const sequence = React.useRef(0);
      const active = React.useRef(null);
      const pageActive = React.useRef(null);
      const pageBusyRef = React.useRef(false);
      const loadedScope = React.useRef("");
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(false);
      const [detailLoading, setDetailLoading] = useState(false);
      const [pageBusy, setPageBusy] = useState(false);
      const [error, setError] = useState("");
      const reload = useCallback(async () => {
        const id = ++sequence.current;
        active.current?.abort();
        pageActive.current?.abort();
        pageActive.current = null;
        pageBusyRef.current = false;
        setPageBusy(false);
        if (loadedScope.current && loadedScope.current !== scope) {
          loadedScope.current = "";
          setData(null);
        }
        const controller = new AbortController();
        active.current = controller;
        setLoading(true);
        setDetailLoading(false);
        setError("");
        try {
          const summary = await request(
            `api/dsh-env/overview?scope=${encodeURIComponent(scope)}&mode=summary`,
            { signal: controller.signal },
          );
          if (id !== sequence.current) return;
          loadedScope.current = scope;
          setData(summary);
          setLoading(false);
          setDetailLoading(true);
          const full = await request(
            `api/dsh-env/overview?scope=${encodeURIComponent(scope)}&entriesLimit=500&effective=0`,
            { signal: controller.signal },
          );
          if (id !== sequence.current) return;
          loadedScope.current = scope;
          setData(full);
          setDetailLoading(false);
        } catch (reason) {
          if (controller.signal.aborted || id !== sequence.current) return;
          setError(errorText(reason));
          setLoading(false);
          setDetailLoading(false);
        } finally {
          if (active.current === controller) active.current = null;
        }
      }, [scope]);
      const loadMoreEntries = useCallback(async () => {
        if (pageBusyRef.current) return;
        pageActive.current?.abort();
        const controller = new AbortController();
        pageActive.current = controller;
        pageBusyRef.current = true;
        setPageBusy(true);
        setError("");
        try {
          const current = data?.entries?.length ?? 0;
          const page = await request(
            `api/dsh-env/overview?scope=${encodeURIComponent(scope)}&entriesOffset=${current}&entriesLimit=500&effective=0`,
            { signal: controller.signal },
          );
          if (controller.signal.aborted || pageActive.current !== controller) return;
          loadedScope.current = scope;
          setData((previous) => {
            if (!previous) return page;
            const seen = new Set((previous.entries ?? []).map((row) => row.key));
            const entries = [...(previous.entries ?? [])];
            for (const row of page.entries ?? [])
              if (!seen.has(row.key)) {
                seen.add(row.key);
                entries.push(row);
              }
            return {
              ...previous,
              entries,
              entriesOffset: previous.entriesOffset ?? 0,
              entriesLimit: (previous.entriesLimit ?? 500) + 500,
              entriesTotal: page.entriesTotal ?? previous.entriesTotal,
            };
          });
        } catch (reason) {
          if (!controller.signal.aborted && pageActive.current === controller)
            setError(errorText(reason));
        } finally {
          if (pageActive.current === controller) {
            pageActive.current = null;
            pageBusyRef.current = false;
            setPageBusy(false);
          }
        }
      }, [scope, data?.entries?.length]);
      const loadEffective = useCallback(async () => {
        if (pageBusyRef.current) return;
        pageActive.current?.abort();
        const controller = new AbortController();
        pageActive.current = controller;
        pageBusyRef.current = true;
        setPageBusy(true);
        setError("");
        try {
          const page = await request(
            `api/dsh-env/overview?scope=${encodeURIComponent(scope)}&entriesLimit=0&effective=1&effectiveLimit=${OVERVIEW_EFFECTIVE_PAGE}`,
            { signal: controller.signal },
          );
          if (controller.signal.aborted || pageActive.current !== controller) return;
          loadedScope.current = scope;
          setData((previous) =>
            previous
              ? {
                  ...previous,
                  effective: page.effective ?? [],
                  effectiveOffset: 0,
                  effectiveLimit: OVERVIEW_EFFECTIVE_PAGE,
                  effectiveCount: page.effectiveCount ?? page.effective?.length ?? 0,
                  effectiveTotal: page.effectiveTotal ?? page.effectiveCount ?? 0,
                }
              : page,
          );
        } catch (reason) {
          if (!controller.signal.aborted && pageActive.current === controller)
            setError(errorText(reason));
        } finally {
          if (pageActive.current === controller) {
            pageActive.current = null;
            pageBusyRef.current = false;
            setPageBusy(false);
          }
        }
      }, [scope]);
      /** Append the next effective-view slice beyond the server's per-request cap. */
      const loadMoreEffective = useCallback(async () => {
        if (pageBusyRef.current) return;
        pageActive.current?.abort();
        const controller = new AbortController();
        pageActive.current = controller;
        pageBusyRef.current = true;
        setPageBusy(true);
        setError("");
        try {
          const current = Array.isArray(data?.effective) ? data.effective.length : 0;
          const page = await request(
            `api/dsh-env/overview?scope=${encodeURIComponent(scope)}&entriesLimit=0&effective=1&effectiveOffset=${current}&effectiveLimit=${OVERVIEW_EFFECTIVE_PAGE}`,
            { signal: controller.signal },
          );
          if (controller.signal.aborted || pageActive.current !== controller) return;
          loadedScope.current = scope;
          setData((previous) => {
            if (!previous) return page;
            const seen = new Set((previous.effective ?? []).map((row) => row.key));
            const effective = [...(previous.effective ?? [])];
            for (const row of page.effective ?? [])
              if (!seen.has(row.key)) {
                seen.add(row.key);
                effective.push(row);
              }
            return {
              ...previous,
              effective,
              effectiveOffset: previous.effectiveOffset ?? 0,
              effectiveLimit: (previous.effectiveLimit ?? 2e3) + OVERVIEW_EFFECTIVE_PAGE,
              effectiveCount:
                page.effectiveCount ?? Math.max(previous.effectiveCount ?? 0, effective.length),
              effectiveTotal: page.effectiveTotal ?? page.effectiveCount ?? previous.effectiveTotal,
            };
          });
        } catch (reason) {
          if (!controller.signal.aborted && pageActive.current === controller)
            setError(errorText(reason));
        } finally {
          if (pageActive.current === controller) {
            pageActive.current = null;
            pageBusyRef.current = false;
            setPageBusy(false);
          }
        }
      }, [scope, data?.effective?.length]);
      useEffect(() => {
        reload();
        return () => {
          sequence.current += 1;
          active.current?.abort();
          pageActive.current?.abort();
          pageActive.current = null;
          pageBusyRef.current = false;
        };
      }, [reload]);
      useEffect(() => {
        if (!ui.subscribeChanges) return;
        let timer;
        const unsubscribe = ui.subscribeChanges(() => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => reload(), 200);
        });
        return () => {
          if (timer) clearTimeout(timer);
          unsubscribe();
        };
      }, [reload]);
      return {
        data,
        loading,
        detailLoading,
        pageBusy,
        error,
        setError,
        reload,
        loadMoreEntries,
        loadEffective,
        loadMoreEffective,
      };
    }
    // src/client/os-model.ts
    /** Human label for one OS environment domain. */
    function osDomainLabel(id) {
      if (id === "process") return "进程";
      if (id === "user") return "用户";
      if (id === "sys") return "系统";
      if (id === "volatile") return "会话";
      if (id === "shell") return "Shell";
      return id || "域";
    }
    function asRecord(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
    }
    function text(value) {
      return typeof value === "string" ? value : "";
    }
    function positiveNumber(value) {
      return typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.trunc(value)
        : 0;
    }
    function count(value) {
      return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.trunc(value)
        : 0;
    }
    function parsedObject(value) {
      if (!value.trimStart().startsWith("{")) return void 0;
      try {
        return asRecord(JSON.parse(value));
      } catch {
        return;
      }
    }
    function argumentsOf(block) {
      if (typeof block.argsRaw === "string") return parsedObject(block.argsRaw);
      const call = asRecord(block.call);
      return typeof call?.argsRaw === "string" ? parsedObject(call.argsRaw) : void 0;
    }
    /** Read one string argument from either the legacy raw text or the host's lazy view. */
    function argumentText(block, key) {
      const call = asRecord(block.call);
      for (const source of [block.args, call?.args]) {
        const args = asRecord(source);
        const read = args?.text;
        if (typeof read !== "function") continue;
        try {
          const value = read.call(args, key);
          if (typeof value === "string") return value;
        } catch {}
      }
      return text(argumentsOf(block)?.[key]);
    }
    function textBlocks(block) {
      if (!Array.isArray(block.content)) return [];
      const out = [];
      for (const item of block.content) {
        const content = asRecord(item);
        if (content?.type === "text" && typeof content.text === "string") out.push(content.text);
      }
      return out;
    }
    function payloadOf(block) {
      for (const textBlock of textBlocks(block)) {
        const parsed = parsedObject(textBlock);
        if (parsed) return parsed;
      }
    }
    function isEnvOsPayload(payload) {
      return (
        "platform" in payload ||
        "domains" in payload ||
        "scan" in payload ||
        "summary" in payload ||
        "rows" in payload ||
        "planId" in payload ||
        "applied" in payload ||
        "diff" in payload
      );
    }
    function domainsOf(payload) {
      if (!Array.isArray(payload?.domains)) return [];
      const out = [];
      const seen = /* @__PURE__ */ new Set();
      for (const item of payload.domains) {
        const row = asRecord(item);
        const id = text(row?.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          available: row?.available === true,
          count: count(row?.count),
          writable: row?.writable === true,
          ...(text(row?.source) ? { source: text(row?.source) } : {}),
          ...(text(row?.reason) ? { reason: text(row?.reason) } : {}),
        });
      }
      return out;
    }
    function summaryCount(summary, key) {
      return count(summary?.[key]);
    }
    function scanOf(payload) {
      const row = asRecord(payload?.scan);
      const state = text(row?.state);
      if (!state) return void 0;
      return {
        state,
        ...(text(row?.finishedAt) ? { finishedAt: text(row?.finishedAt) } : {}),
        stale: row?.stale === true,
        refreshing: row?.refreshing === true,
        available: count(row?.available),
        total: count(row?.total),
        entries: count(row?.entries),
        ...(text(row?.error) ? { error: text(row?.error) } : {}),
      };
    }
    /** True while the server reports that a background scan still needs polling. */
    function osScanPending(scan) {
      const row = asRecord(scan);
      if (!row) return false;
      return (
        row.state === "idle" ||
        row.state === "scanning" ||
        row.stale === true ||
        row.refreshing === true
      );
    }
    /** Build the compact card model from one toolview owner's stage props. */
    function envOsCardModel(props) {
      const root = asRecord(props) ?? {};
      const block = asRecord(root.block) ?? {};
      const phase =
        root.phase === "preparing" || root.phase === "start" || root.phase === "result"
          ? root.phase
          : block.kind === "tool-result"
            ? "result"
            : block.phase === "start"
              ? "start"
              : "preparing";
      const parsed = phase === "result" ? payloadOf(block) : void 0;
      const payload = parsed && isEnvOsPayload(parsed) ? parsed : void 0;
      const summary = asRecord(payload?.summary);
      const diff = Array.isArray(payload?.diff) ? payload.diff : [];
      const domains = domainsOf(payload);
      const values = domains.reduce((total, domain) => total + domain.count, 0);
      const available = domains.filter((domain) => domain.available).length;
      const isError = block.isError === true;
      const errorRow = asRecord(block.error);
      const raw = payload === void 0 ? textBlocks(block).join("\n") : "";
      const error =
        text(errorRow?.reason) ||
        text(errorRow?.code) ||
        text(errorRow?.name) ||
        (isError ? (raw.split("\n", 1)[0] ?? "") : "");
      return {
        phase,
        action:
          argumentText(block, "action") === "import" ||
          payload?.planId !== void 0 ||
          count(payload?.applied) > 0 ||
          diff.length > 0
            ? "import"
            : "read",
        scope: text(payload?.scope) || argumentText(block, "scope") || "user",
        platform: text(payload?.platform),
        domains,
        counts: {
          values,
          domains: domains.length,
          available,
          same: summaryCount(summary, "same"),
          differs: summaryCount(summary, "differs"),
          osOnly: summaryCount(summary, "os-only"),
          pluginOnly: summaryCount(summary, "plugin-only"),
          changes: positiveNumber(payload?.count) || count(payload?.applied) || diff.length,
          applied: count(payload?.applied),
          duplicates: Array.isArray(payload?.osDuplicates) ? payload.osDuplicates.length : 0,
        },
        ...(scanOf(payload) ? { scan: scanOf(payload) } : {}),
        planId: text(payload?.planId),
        error,
        raw,
        malformed: phase === "result" && payload === void 0 && !isError,
      };
    }
    // src/client/hooks-os.ts
    /**
     * Values-free system inventory status. The server warms one scan at plugin
     * activation; this hook only polls while that scan is idle, running, stale or
     * refreshing, then stops. It deliberately drives the overview card without
     * pulling thousands of OS values into first paint.
     */
    function useOsStatus(ui, scope, refreshToken = 0) {
      const { React, useState, useEffect, useCallback, request } = ui;
      const sequence = React.useRef(0);
      const active = React.useRef(null);
      const attempts = React.useRef(0);
      const [data, setData] = useState(null);
      const [error, setError] = useState("");
      const [exhausted, setExhausted] = useState(false);
      const load = useCallback(async () => {
        const id = ++sequence.current;
        active.current?.abort();
        const controller = new AbortController();
        active.current = controller;
        setError("");
        try {
          const next = await request(`api/dsh-env/os?status=1&scope=${encodeURIComponent(scope)}`, {
            signal: controller.signal,
          });
          if (id === sequence.current) setData(next);
        } catch (reason) {
          if (controller.signal.aborted || id !== sequence.current) return;
          setError(errorText(reason));
        } finally {
          if (active.current === controller) active.current = null;
        }
      }, [scope]);
      /** A user-visible retry gets a fresh polling budget even after the cap. */
      const reloadOsStatus = useCallback(async () => {
        attempts.current = 0;
        setExhausted(false);
        await load();
      }, [load]);
      useEffect(() => {
        attempts.current = 0;
        setExhausted(false);
        load();
        return () => {
          sequence.current += 1;
          active.current?.abort();
        };
      }, [load, refreshToken]);
      useEffect(() => {
        const scan = data?.scan;
        if (!scan) {
          setExhausted(false);
          return;
        }
        if (!osScanPending(scan)) {
          attempts.current = 0;
          setExhausted(false);
          return;
        }
        if (attempts.current >= 12) {
          setExhausted(true);
          return;
        }
        const timer = setTimeout(() => {
          attempts.current += 1;
          load();
        }, 1200);
        return () => clearTimeout(timer);
      }, [data?.scan, load]);
      return {
        data,
        error,
        exhausted,
        reloadOsStatus,
      };
    }
    // src/client/hooks-audit.ts
    /**
     * Append an older audit page to the records already loaded.
     *
     * Pages are newest-first. New records can arrive between requests, so a row
     * may appear on two adjacent pages; sequence numbers are stable and make a
     * cheap dedupe key.
     */
    function mergeAuditPages(previous, next) {
      if (!previous) return next;
      const seen = new Set((previous.records ?? []).map((row) => row.seq));
      const records = [...(previous.records ?? [])];
      for (const row of next.records ?? [])
        if (!seen.has(row.seq)) {
          seen.add(row.seq);
          records.push(row);
        }
      return {
        ...next,
        records,
        total: next.total ?? previous.total,
      };
    }
    /**
     * Read every page of the audit trail for an explicit download.
     *
     * The tool caps one response at 500 rows, so walking `offset` is the only way
     * to get a complete file. Rows may shift between pages when a write lands
     * concurrently; sequence numbers dedupe overlaps. The page guard keeps a
     * retention race from looping forever.
     */
    async function fetchAuditTrail(call, base, pageSize = 500) {
      const first = await call("env_journal", {
        ...base,
        limit: pageSize,
      });
      const records = [...(first.records ?? [])];
      const seen = new Set(records.map((row) => row.seq));
      let offset = records.length;
      let total = first.total ?? records.length;
      for (let page = 0; offset < total && page < 200; page += 1) {
        const next = await call("env_journal", {
          ...base,
          limit: pageSize,
          offset,
        });
        const rows = next.records ?? [];
        if (!rows.length) break;
        offset += rows.length;
        total = next.total ?? total;
        for (const row of rows)
          if (!seen.has(row.seq)) {
            seen.add(row.seq);
            records.push(row);
          }
      }
      return {
        ...first,
        records,
        total,
      };
    }
    function useAudit(ui, scope, tab, auditScoped, auditOp, onError) {
      const { React, useState, useEffect, useCallback, callTool } = ui;
      const sequence = React.useRef(0);
      const active = React.useRef(null);
      const lastQuery = React.useRef("");
      const [audit, setAudit] = useState(null);
      const [auditBusy, setAuditBusy] = useState(false);
      const loadAudit = useCallback(
        async (scoped, offset = 0, op = auditOp) => {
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
            const args = { limit: 500 };
            if (scoped) args.scope = scope;
            if (op && op !== "all") args.op = op;
            if (offset > 0) args.offset = offset;
            const next = await callTool("env_journal", args, { signal: controller.signal });
            if (id === sequence.current)
              setAudit((previous) => (offset > 0 ? mergeAuditPages(previous, next) : next));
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
        if (tab === "audit") loadAudit(auditScoped);
        return () => {
          sequence.current += 1;
          active.current?.abort();
        };
      }, [tab, auditScoped, auditOp, loadAudit]);
      return {
        audit,
        auditBusy,
        loadAudit,
      };
    }
    function useUpdateReport(ui, notify, onError) {
      const { React, useState, callTool } = ui;
      const inFlight = React.useRef(false);
      const active = React.useRef(null);
      const [updateReport, setUpdateReport] = useState(null);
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
          const report = await callTool("runtime_check_updates", {}, { signal: controller.signal });
          setUpdateReport(report);
          const rows = report.runtimes || [];
          const count = (status) => rows.filter((row) => row.status === status).length;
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
      return {
        updateReport,
        setUpdateReport,
        updateBusy,
        runUpdateCheck,
      };
    }
    // src/client/hooks.ts
    function useToast(ui) {
      const { React, useState, useCallback } = ui;
      const [toast, setToast] = useState(null);
      const timer = React.useRef(null);
      const notify = useCallback((text, kind) => {
        setToast({
          text,
          kind: kind || "ok",
        });
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setToast(null), 3200);
      }, []);
      ui.useEffect(
        () => () => {
          if (timer.current) clearTimeout(timer.current);
        },
        [],
      );
      return {
        toast,
        notify,
      };
    }
    function useVariableFilters(ui, entries, effectiveEntries) {
      const { React, useState, useMemo } = ui;
      const [filter, setFilter] = useState("");
      const [kindFilter, setKindFilter] = useState("all");
      const [variableMode, setVariableMode] = useState("owned");
      const [revealed, setRevealed] = useState({});
      const deferredFilter = React.useDeferredValue(filter);
      return {
        filter,
        setFilter,
        kindFilter,
        setKindFilter,
        variableMode,
        setVariableMode,
        revealed,
        setRevealed,
        filtered: useMemo(() => {
          const query = deferredFilter.trim().toLowerCase();
          return entries.filter(
            (entry) =>
              (kindFilter === "all" ||
                (kindFilter === "secret"
                  ? entry.kind === "secret"
                  : kindFilter === "path"
                    ? entry.kind === "path"
                    : kindFilter === "ref"
                      ? entry.kind === "ref"
                      : entry.strategy === "mask")) &&
              (!query || entry.key.toLowerCase().includes(query)),
          );
        }, [entries, deferredFilter, kindFilter]),
        filteredEffective: useMemo(() => {
          const query = deferredFilter.trim().toLowerCase();
          return effectiveEntries.filter(
            (entry) =>
              (kindFilter === "all" ||
                (kindFilter === "secret"
                  ? entry.kind === "secret"
                  : kindFilter === "path"
                    ? entry.kind === "path"
                    : kindFilter === "ref"
                      ? entry.kind === "ref"
                      : entry.kind === "string")) &&
              (!query ||
                entry.key.toLowerCase().includes(query) ||
                (entry.sources || []).join(" ").toLowerCase().includes(query)),
          );
        }, [effectiveEntries, deferredFilter, kindFilter]),
      };
    }
    // src/client/ui-prefs.ts
    /** Stable persisted layout preferences for the panel; no backend state. */
    var OVERVIEW_METRIC_IDS = ["effective", "runtimes", "system", "diagnostics", "snapshots"];
    var OVERVIEW_SECTION_IDS = ["runtimes", "projects", "jobs", "diagnostics", "journal"];
    var UI_PREFS_KEY = "dsh-env.ui-prefs.v1";
    var DEFAULT_OVERVIEW_PREFS = {
      metrics: [...OVERVIEW_METRIC_IDS],
      sections: [...OVERVIEW_SECTION_IDS],
      collapsed: [],
      compact: false,
    };
    var DEFAULT_RUNTIME_PREFS = {
      mode: "grid",
      compact: false,
      order: [],
      hidden: [],
    };
    function isRecord(value) {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }
    function stringList(value) {
      if (!Array.isArray(value)) return void 0;
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      for (const item of value) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
      }
      return out;
    }
    function idList(value, allowed) {
      const list = stringList(value);
      if (!list) return void 0;
      const known = new Set(allowed);
      return list.filter((item) => known.has(item));
    }
    function sanitizeOverviewPrefs(input) {
      const raw = isRecord(input) ? input : {};
      return {
        metrics: idList(raw.metrics, OVERVIEW_METRIC_IDS) ?? [...DEFAULT_OVERVIEW_PREFS.metrics],
        sections: idList(raw.sections, OVERVIEW_SECTION_IDS) ?? [
          ...DEFAULT_OVERVIEW_PREFS.sections,
        ],
        collapsed: idList(raw.collapsed, OVERVIEW_SECTION_IDS) ?? [],
        compact: raw.compact === true,
      };
    }
    function sanitizeRuntimePrefs(input) {
      const raw = isRecord(input) ? input : {};
      return {
        mode: raw.mode === "list" ? "list" : "grid",
        compact: raw.compact === true,
        order: stringList(raw.order) ?? [],
        hidden: stringList(raw.hidden) ?? [],
      };
    }
    function sanitizeUiPrefs(input) {
      const raw = isRecord(input) ? input : {};
      return {
        overview: sanitizeOverviewPrefs(raw.overview),
        runtimes: sanitizeRuntimePrefs(raw.runtimes),
      };
    }
    function loadUiPrefs(storage) {
      try {
        const raw = storage?.getItem(UI_PREFS_KEY);
        if (!raw) return sanitizeUiPrefs(void 0);
        return sanitizeUiPrefs(JSON.parse(raw));
      } catch {
        return sanitizeUiPrefs(void 0);
      }
    }
    function saveUiPrefs(prefs, storage) {
      try {
        storage?.setItem(UI_PREFS_KEY, JSON.stringify(sanitizeUiPrefs(prefs)));
        return Boolean(storage);
      } catch {
        return false;
      }
    }
    /** Move one list entry by `delta`, returning a new array when the move is valid. */
    function moveListItem(list, index, delta) {
      const target = index + delta;
      if (index < 0 || index >= list.length || target < 0 || target >= list.length)
        return [...list];
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    }
    /** Order runtime rows by saved ids while keeping unlisted rows stable. */
    function orderRuntimeRows(rows, order) {
      if (order.length === 0) return [...rows];
      const rank = new Map(order.map((id, index) => [id, index]));
      return rows
        .map((row, index) => ({
          row,
          index,
          rank: rank.get(row.id) ?? Number.MAX_SAFE_INTEGER,
        }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map((entry) => entry.row);
    }
    /** Keep ordered ids for existing rows and append unknown rows in natural order. */
    function normalizedRuntimeOrder(rows, order) {
      const known = new Set(rows.map((row) => row.id));
      const out = [];
      const seen = /* @__PURE__ */ new Set();
      for (const id of order) {
        if (!known.has(id) || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row.id);
      }
      return out;
    }
    function useUiPrefs(ui) {
      const { React } = ui;
      const storage =
        typeof localStorage === "undefined"
          ? void 0
          : {
              getItem: (key) => localStorage.getItem(key),
              setItem: (key, value) => localStorage.setItem(key, value),
            };
      const [prefs, setPrefs] = React.useState(() => loadUiPrefs(storage));
      return {
        prefs,
        setPrefs: React.useCallback((next) => {
          const sanitized = sanitizeUiPrefs(next);
          setPrefs(sanitized);
          saveUiPrefs(sanitized, storage);
        }, []),
        setOverviewPrefs: React.useCallback((next) => {
          setPrefs((current) => {
            const merged = sanitizeUiPrefs({
              ...current,
              overview: next,
            });
            saveUiPrefs(merged, storage);
            return merged;
          });
        }, []),
        setRuntimePrefs: React.useCallback((next) => {
          setPrefs((current) => {
            const merged = sanitizeUiPrefs({
              ...current,
              runtimes: next,
            });
            saveUiPrefs(merged, storage);
            return merged;
          });
        }, []),
        resetOverviewPrefs: React.useCallback(() => {
          setPrefs((current) => {
            const merged = sanitizeUiPrefs({
              ...current,
              overview: DEFAULT_OVERVIEW_PREFS,
            });
            saveUiPrefs(merged, storage);
            return merged;
          });
        }, []),
        resetRuntimePrefs: React.useCallback(() => {
          setPrefs((current) => {
            const merged = sanitizeUiPrefs({
              ...current,
              runtimes: DEFAULT_RUNTIME_PREFS,
            });
            saveUiPrefs(merged, storage);
            return merged;
          });
        }, []),
      };
    }
    var REPO_URL = "https://github.com/xuanyuanchumo/dsh-env-general";
    var ISSUES_URL = `${REPO_URL}/issues`;
    var RELEASES_URL = `${REPO_URL}/releases`;
    var MARKETPLACE_URL = "https://github.com/awesome-dsh-plugin/awesome-dsh-plugin";
    /** Environment-only diagnostics. Never pass variable values or credentials here. */
    function feedbackDiagnostics(context) {
      const now = context.now ?? /* @__PURE__ */ new Date();
      const time = Number.isNaN(now.getTime()) ? "unknown" : now.toISOString();
      const lines = [
        "### Environment",
        `- Version: ${context.version || "unknown"}`,
        `- Platform: ${context.platform || "unknown"}`,
        `- Scope: ${context.scope || "unknown"}`,
        `- Locale: ${context.locale}`,
        `- Time: ${time}`,
      ];
      if (context.userAgent) lines.push(`- User agent: ${context.userAgent}`);
      if (context.health) {
        const parts = [
          context.health.status ? `status=${context.health.status}` : void 0,
          context.health.state ? `state=${context.health.state}` : void 0,
          typeof context.health.warnings === "number"
            ? `warnings=${context.health.warnings}`
            : void 0,
          typeof context.health.failures === "number"
            ? `recentFailures=${context.health.failures}`
            : void 0,
          context.health.runtimeStatus ? `runtime=${context.health.runtimeStatus}` : void 0,
        ].filter(Boolean);
        if (parts.length > 0) lines.push(`- Health: ${parts.join(", ")}`);
      }
      const match =
        typeof context.lastError === "string"
          ? /\[(E_[A-Z0-9_]+)(?:, trace ([A-Za-z0-9._:-]+))?\]/u.exec(context.lastError)
          : null;
      const code = match?.[1] ?? context.health?.lastErrorCode;
      const traceId = match?.[2] ?? context.health?.lastErrorTraceId;
      if (code || traceId)
        lines.push(
          `- Last error: ${[code, traceId ? `trace ${traceId}` : void 0].filter(Boolean).join(", ")}`,
        );
      return lines.join("\n");
    }
    function bodyFor(kind, context) {
      const prompts =
        context.locale === "zh"
          ? kind === "bug"
            ? ["### 问题描述", "", "### 复现步骤", "", "### 期望结果"]
            : ["### 想解决的问题", "", "### 期望的体验"]
          : kind === "bug"
            ? ["### What happened", "", "### Steps to reproduce", "", "### Expected result"]
            : ["### Problem to solve", "", "### Proposed experience"];
      return [feedbackDiagnostics(context), "", ...prompts].join("\n");
    }
    /** Build a prefilled GitHub issue link; diagnostics are included for triage. */
    function feedbackIssueUrl(kind, context) {
      return `${ISSUES_URL}/new?${new URLSearchParams({
        title: kind === "bug" ? "[Bug] " : "[Feature] ",
        body: bodyFor(kind, context),
      }).toString()}`;
    }
    // src/client/app-shell-modals.ts
    function renderAppShellModals(props) {
      const {
        h,
        parts,
        modal,
        data,
        error,
        scope,
        setModal,
        openPlan,
        planDone,
        notify,
        reload,
        setUpdateReport,
        toast,
      } = props;
      const {
        EditModal,
        PlanModal,
        ImportModal,
        ExportModal,
        LockModal,
        ConfirmModal,
        VersionsModal,
        InstallModal,
        UseModal,
        RuntimeAddModal,
        RuntimeRootModal,
        RuntimeSourcesModal,
        RuntimeImportModal,
        RuntimeLockfileModal,
        RuntimeSelectModal,
        ProjectModal,
        ProjectActivateModal,
        FeedbackModal,
        SourcesModal,
        Toast,
      } = parts;
      return [
        modal?.kind === "edit"
          ? h(EditModal, {
              scope: modal.scope,
              initial: modal.initial,
              title: modal.title,
              onClose: () => setModal(null),
              onPlan: openPlan,
            })
          : null,
        modal?.kind === "plan"
          ? h(PlanModal, {
              plan: modal.plan,
              title: modal.title,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "import"
          ? h(ImportModal, {
              scope: modal.scope,
              onClose: () => setModal(null),
              onPlan: openPlan,
            })
          : null,
        modal?.kind === "export"
          ? h(ExportModal, {
              scope: modal.scope,
              onClose: () => setModal(null),
              onDone: notify,
            })
          : null,
        modal?.kind === "lock"
          ? h(LockModal, {
              runtimeId: modal.runtimeId,
              versions: modal.versions,
              locked: modal.locked,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "confirm"
          ? h(ConfirmModal, {
              ...modal,
              onClose: () => setModal(null),
            })
          : null,
        modal?.kind === "versions"
          ? h(VersionsModal, {
              runtimeId: modal.runtimeId,
              locked: modal.locked,
              focusVersion: modal.focusVersion,
              onClose: () => setModal(null),
              onChanged: () => {
                setUpdateReport(null);
                reload();
              },
            })
          : null,
        modal?.kind === "install"
          ? h(InstallModal, {
              runtimeId: modal.runtimeId,
              row: modal.row,
              onClose: () => setModal(null),
              onDone: (result) =>
                planDone(
                  `已安装 ${result?.runtimeId || modal.runtimeId} ${result?.version || ""}${result?.path ? ` → ${result.path}` : ""}`,
                ),
            })
          : null,
        modal?.kind === "use"
          ? h(UseModal, {
              runtimeId: modal.runtimeId,
              versions: modal.versions,
              scope: modal.scope,
              scopeLabel: modal.scopeLabel,
              locked: modal.locked,
              initial: modal.initial,
              active: modal.active,
              envKey: modal.envKey,
              defaultEnvKey: modal.defaultEnvKey,
              envKeyOverride: modal.envKeyOverride,
              builtinVersions: modal.builtinVersions,
              root: modal.root,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "runtime-add"
          ? h(RuntimeAddModal, {
              initial: modal.initial,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "runtime-root"
          ? h(RuntimeRootModal, {
              initial: modal.row,
              notify,
              onClose: () => setModal(null),
              onChanged: () => reload(),
              onDone: planDone,
            })
          : null,
        modal?.kind === "version-sources"
          ? h(RuntimeSourcesModal, {
              runtimeId: modal.runtimeId,
              onClose: () => {
                setModal(null);
                reload();
              },
            })
          : null,
        modal?.kind === "runtime-import"
          ? h(RuntimeImportModal, {
              cwd: modal.cwd,
              onChanged: () => reload(),
              onClose: () => {
                setModal(null);
                reload();
              },
            })
          : null,
        modal?.kind === "runtime-lockfile"
          ? h(RuntimeLockfileModal, {
              cwd: modal.cwd,
              onChanged: () => reload(),
              onClose: () => {
                setModal(null);
                reload();
              },
            })
          : null,
        modal?.kind === "runtime-select"
          ? h(RuntimeSelectModal, {
              runtimes: modal.runtimes,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "project"
          ? h(ProjectModal, {
              onClose: () => setModal(null),
              onPreview: (preview) =>
                setModal({
                  kind: "project-activate",
                  preview,
                  title: "确认激活项目",
                }),
              onDone: planDone,
            })
          : null,
        modal?.kind === "project-activate"
          ? h(ProjectActivateModal, {
              preview: modal.preview,
              title: modal.title,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "feedback"
          ? h(FeedbackModal, {
              version: data?.version,
              platform: data?.platform,
              scope,
              lastError: error || void 0,
              onClose: () => setModal(null),
              notify,
            })
          : null,
        modal?.kind === "sources"
          ? h(SourcesModal, {
              scope: modal.scope,
              keyName: modal.keyName,
              onClose: () => setModal(null),
            })
          : null,
        h(Toast, { toast }),
      ];
    }
    // src/client/app-shell.ts
    /** Presentational shell: header, tabs, banners, pages and modal host. */
    function renderAppShell(props, h) {
      const {
        ui,
        parts,
        locale,
        data,
        loading,
        detailLoading,
        busy,
        tab,
        tabs,
        onTabKeyDown,
        setTab,
        setModal,
        setLocaleState,
        toggleLocale,
        refreshAll,
        error,
        conflict,
        conflictChoices,
        conflictBusy,
        setConflictChoices,
        discardConflict,
        resolveConflict,
        copyText,
        reload,
        notify,
        switchToUserScope,
        scopeChips,
        renderPage,
        planDone,
        openPlan,
        setUpdateReport,
        scope,
        modal,
        scrollRef,
        toast,
      } = props;
      const { icon, ACCENT, t } = ui;
      const { MachineModeBar } = parts;
      return h(
        "div",
        {
          className: "dsh-env-root",
          "data-locale": locale,
        },
        h(
          "div",
          { className: "dsh-env-head" },
          h(
            "div",
            null,
            h(
              "div",
              { className: "dsh-env-title" },
              h("span", { className: "dsh-env-mark" }, icon("terminal", 17)),
              t("app.title"),
              h("span", { className: "dsh-env-badge" }, "v" + (data?.version || "…")),
            ),
            h("div", { className: "dsh-env-sub" }, t("app.subtitle")),
          ),
          h(
            "div",
            { className: "dsh-env-actions" },
            loading || detailLoading
              ? h("span", {
                  className: "dsh-env-spin",
                  style: { color: ACCENT },
                })
              : null,
            h(
              "a",
              {
                className: "dsh-env-btn ghost",
                href: REPO_URL,
                target: "_blank",
                rel: "noopener noreferrer",
                title: t("app.githubTitle"),
                "aria-label": t("app.githubTitle"),
              },
              icon("external", 14),
              h("span", { className: "dsh-env-github-label" }, t("app.github")),
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => setModal({ kind: "feedback" }),
                title: t("app.feedbackTitle"),
                "aria-label": t("app.feedbackTitle"),
              },
              icon("message", 14),
              h("span", { className: "dsh-env-feedback-label" }, t("app.feedback")),
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => {
                  const next = toggleLocale();
                  setLocaleState(next);
                },
                title: t("app.languageTitle"),
              },
              t("app.language"),
            ),
            h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: refreshAll,
                disabled: busy,
              },
              icon("refresh", 14),
              t("app.refresh"),
            ),
          ),
        ),
        h(
          "div",
          {
            className: "dsh-env-tabs",
            role: "tablist",
            "aria-label": "环境面板视图",
            onKeyDown: onTabKeyDown,
          },
          tabs.map(([id, label]) =>
            h(
              "button",
              {
                key: id,
                id: `dsh-env-tab-${id}`,
                type: "button",
                role: "tab",
                tabIndex: tab === id ? 0 : -1,
                "aria-selected": tab === id,
                "aria-controls": "dsh-env-tabpanel",
                className: "dsh-env-tab" + (tab === id ? " active" : ""),
                onClick: () => setTab(id),
              },
              label,
            ),
          ),
        ),
        h(
          "div",
          {
            id: "dsh-env-tabpanel",
            className: "dsh-env-scroll",
            role: "tabpanel",
            "aria-labelledby": `dsh-env-tab-${tab}`,
            ref: scrollRef,
          },
          error
            ? h(
                "div",
                { className: "dsh-env-banner dsh-env-banner-row" },
                h(
                  "span",
                  null,
                  isConfigConflict(error) ? `${t("app.conflictHint")} ${error}` : error,
                ),
                h(
                  "div",
                  { className: "dsh-env-banner-actions" },
                  isConfigConflict(error) && !(conflict && conflict.length > 0)
                    ? h(
                        "button",
                        {
                          className: "dsh-env-btn",
                          onClick: () => {
                            discardConflict();
                          },
                          disabled: busy || conflictBusy,
                        },
                        t("app.conflictReload"),
                      )
                    : null,
                  h(
                    "button",
                    {
                      className: "dsh-env-link",
                      onClick: () => copyText(error, t("app.errorCopied")),
                    },
                    t("common.copy"),
                  ),
                  isConfigConflict(error)
                    ? null
                    : h(
                        "button",
                        {
                          className: "dsh-env-link",
                          onClick: reload,
                          disabled: busy,
                        },
                        t("common.retry"),
                      ),
                ),
              )
            : null,
          conflict && conflict.length > 0
            ? h(
                "div",
                { className: "dsh-env-conflict" },
                h("div", { className: "dsh-env-conflict-title" }, t("app.conflictTitle")),
                h("div", { className: "dsh-env-conflict-hint" }, t("app.conflictChoose")),
                ...conflict.map((field) =>
                  h(
                    "div",
                    {
                      className: "dsh-env-conflict-row",
                      key: field.path,
                    },
                    h("code", { className: "dsh-env-conflict-path" }, field.path),
                    h(
                      "div",
                      { className: "dsh-env-conflict-base" },
                      h("span", { className: "dsh-env-conflict-label" }, t("app.conflictBase")),
                      h("code", null, field.base || "—"),
                    ),
                    h(
                      "div",
                      { className: "dsh-env-conflict-choices" },
                      h(
                        "button",
                        {
                          className:
                            "dsh-env-conflict-choice" +
                            (conflictChoices[field.path] === "mine" ? " active" : ""),
                          onClick: () =>
                            setConflictChoices((current) => ({
                              ...current,
                              [field.path]: "mine",
                            })),
                          disabled: conflictBusy,
                        },
                        h("span", { className: "dsh-env-conflict-label" }, t("app.conflictMine")),
                        h("code", null, field.mine),
                      ),
                      h(
                        "button",
                        {
                          className:
                            "dsh-env-conflict-choice" +
                            (conflictChoices[field.path] === "disk" ? " active" : ""),
                          onClick: () =>
                            setConflictChoices((current) => ({
                              ...current,
                              [field.path]: "disk",
                            })),
                          disabled: conflictBusy,
                        },
                        h("span", { className: "dsh-env-conflict-label" }, t("app.conflictDisk")),
                        h("code", null, field.disk),
                      ),
                    ),
                  ),
                ),
                h(
                  "div",
                  { className: "dsh-env-conflict-actions" },
                  h(
                    "button",
                    {
                      className: "dsh-env-btn primary",
                      onClick: () => void resolveConflict(),
                      disabled: conflictBusy || busy,
                    },
                    conflictBusy ? h("span", { className: "dsh-env-spin" }) : null,
                    t("app.conflictApply"),
                  ),
                  h(
                    "button",
                    {
                      className: "dsh-env-btn",
                      onClick: () => void discardConflict(),
                      disabled: conflictBusy || busy,
                    },
                    t("app.conflictDiscard"),
                  ),
                ),
              )
            : null,
          h(MachineModeBar, {
            notify,
            onChanged: reload,
            onOpenUserScope: switchToUserScope,
          }),
          scopeChips,
          !data && !error
            ? h("div", { className: "dsh-env-empty" }, t("app.loading"))
            : renderPage(),
        ),
        ...renderAppShellModals({
          h,
          parts,
          modal,
          data,
          error,
          scope,
          setModal,
          openPlan,
          planDone,
          notify,
          reload,
          setUpdateReport,
          toast,
        }),
      );
    }
    // src/client/audit-csv.ts
    /**
     * Columns of the audit CSV export, in the order used by the page and tests.
     * Keeping this list beside the escaping helper makes the export shape explicit
     * instead of duplicating it in the React layer.
     */
    var AUDIT_CSV_COLUMNS = [
      "seq",
      "ts",
      "op",
      "scope",
      "actor",
      "result",
      "before",
      "after",
      "keys",
      "warnings",
    ];
    /**
     * Escape one CSV cell and neutralise spreadsheet formula prefixes.
     *
     * Audit fields such as `actor` and `keys` can contain user-controlled text. A
     * cell beginning with `=`, `+`, `-`, `@`, tab or carriage return is treated as
     * a formula by common spreadsheet programs, so prefix it with an apostrophe
     * before quoting. The raw value is still preserved after the guard prefix.
     */
    function csvCell(value) {
      const text = Array.isArray(value)
        ? value.join(" ")
        : value === void 0 || value === null
          ? ""
          : String(value);
      const guarded = /^[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
      return /[",\n\r]/u.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
    }
    /** Render audit rows as an RFC-4180-style CSV document ending in a newline. */
    function buildAuditCsv(rows) {
      const lines = [AUDIT_CSV_COLUMNS.join(",")];
      for (const row of rows)
        lines.push(AUDIT_CSV_COLUMNS.map((column) => csvCell(row[column])).join(","));
      return `${lines.join("\n")}\n`;
    }
    // src/client/app-actions.ts
    function createAppActions(deps) {
      const {
        scope,
        tab,
        variableMode,
        scopeLabel,
        auditScoped,
        revealed,
        runtimeRows,
        data,
        setScope,
        setTab,
        setVariableMode,
        setFilter,
        setKindFilter,
        setError,
        setRevealed,
        setModal,
        callTool,
        downloadText,
        notify,
        planDone,
      } = deps;
      const openPlan = (plan, title) =>
        setModal({
          kind: "plan",
          plan,
          title,
          scope,
        });
      const openScope = (value) => {
        setScope(value);
        setTab("variables");
        setVariableMode("owned");
        setFilter("");
        setError("");
        setRevealed({});
        setKindFilter("all");
      };
      /** No-admin path: stay on the current tab and target the current-user scope. */
      const switchToUserScope = () => {
        setScope("user");
        if (tab === "variables" && variableMode === "system") {
          setVariableMode("owned");
          setFilter("");
          setKindFilter("all");
        }
        setError("");
      };
      const openAdd = () =>
        setModal({
          kind: "edit",
          scope,
        });
      const openEdit = (entry) =>
        setModal({
          kind: "edit",
          scope,
          initial: entry,
        });
      const openImport = () =>
        setModal({
          kind: "import",
          scope,
        });
      const openExport = () =>
        setModal({
          kind: "export",
          scope,
        });
      const openOverride = (entry) =>
        setModal({
          kind: "edit",
          scope,
          title: `覆盖 ${entry.key}`,
          initial: {
            key: entry.key,
            value: entry.masked ? "" : entry.value,
            kind: entry.kind,
            masked: entry.masked === true,
            inherited: true,
          },
        });
      const openMask = (entry) =>
        setModal({
          kind: "confirm",
          title: `屏蔽 ${entry.key}`,
          message: `将在 ${scope} 写入 mask(${entry.key})，使下层同名变量（来自 ${(entry.sources || []).join("、") || "较低作用域"}）不再生效。更上层仍可重新定义。`,
          confirmLabel: "生成屏蔽计划",
          onConfirm: async () => {
            const plan = await callTool("env_set", {
              scope,
              key: entry.key,
              value: "",
              strategy: "mask",
              dryRun: true,
            });
            setModal({
              kind: "plan",
              plan,
              title: `屏蔽 ${entry.key}`,
              scope,
            });
          },
        });
      const copyValue = async (entry) => {
        const value =
          revealed[entry.key] !== void 0
            ? revealed[entry.key]
            : entry.masked || entry.secret || entry.kind === "ref"
              ? ""
              : String(entry.value ?? "");
        if (!value) {
          notify(
            entry.masked || entry.secret || entry.kind === "ref"
              ? "密钥或 Vault 引用需要先点击「显示」才能复制"
              : "该变量的值为空",
            "error",
          );
          return;
        }
        try {
          await navigator.clipboard.writeText(value);
          notify(`已复制 ${entry.key}`);
        } catch {
          notify("当前浏览器不允许写入剪贴板", "error");
        }
      };
      const openDelete = (entry) =>
        setModal({
          kind: "confirm",
          title: `删除 ${entry.key}`,
          message: `将从 ${scope} 删除 ${entry.key}，先生成计划再确认应用。`,
          confirmLabel: "生成删除计划",
          danger: true,
          onConfirm: async () => {
            const plan = await callTool("env_unset", {
              scope,
              keys: [entry.key],
              dryRun: true,
            });
            setModal({
              kind: "plan",
              plan,
              title: `删除 ${entry.key}`,
              scope,
            });
          },
        });
      const openVault = (entry) =>
        setModal({
          kind: "confirm",
          title: `转入 Vault · ${entry.key}`,
          message: `将 ${entry.key} 的明文存入宿主凭据库，并在 ${scope} 原位替换为引用。插件状态、审计与快照之后只保留 refId。`,
          confirmLabel: "存入并替换",
          onConfirm: async () => {
            const result = await callTool("env_vault_import", {
              scope,
              key: entry.key,
            });
            planDone(`已存入 Vault：${result.ref || entry.key}`);
          },
        });
      const openSources = (keyName) =>
        setModal({
          kind: "sources",
          scope,
          keyName,
        });
      const runtimeRow = (runtimeId) => (data?.runtimes || []).find((row) => row.id === runtimeId);
      const openVersions = (runtimeId, focusVersion) =>
        setModal({
          kind: "versions",
          runtimeId,
          locked: runtimeRow(runtimeId)?.locked,
          focusVersion,
        });
      const openProject = () => setModal({ kind: "project" });
      const openInstall = (runtimeId) =>
        setModal({
          kind: "install",
          runtimeId,
          scope,
          row: runtimeRows.find((row) => row.id === runtimeId),
        });
      const openUse = (row, initial) =>
        setModal({
          kind: "use",
          runtimeId: row.id,
          versions: row.installed || [],
          locked: row.locked,
          scope,
          scopeLabel,
          initial,
          active: row.scopeVersion || row.active,
          envKey: row.envKey,
          defaultEnvKey: row.defaultEnvKey,
          envKeyOverride: row.envKeyOverride,
          builtinVersions: row.adapter !== "native" ? row.nativeInstalled || [] : [],
          root: row.root,
        });
      const openLock = (row) =>
        setModal({
          kind: "lock",
          runtimeId: row.id,
          versions: row.installed || [],
          locked: row.locked,
        });
      const openRollback = (snapshot) =>
        setModal({
          kind: "confirm",
          title: "回滚快照",
          message: `将 ${snapshot.scope} 回滚到 revision ${snapshot.revision}（${snapshot.keys} 个键）。该操作会生成新的 revision。`,
          confirmLabel: "回滚",
          danger: true,
          onConfirm: async () => {
            await callTool("env_rollback", { snapshotRef: snapshot.ref });
            planDone("已回滚到快照");
          },
        });
      const openFix = async () => {
        try {
          const result = await callTool("env_diagnose", {
            scope,
            fix: true,
          });
          if (result.plan?.planId)
            setModal({
              kind: "plan",
              plan: result.plan,
              title: "一键修复",
              scope,
            });
          else notify((result.plan?.actions || []).join("；") || "当前作用域没有可自动修复的问题");
        } catch (reason) {
          setError(errorText(reason));
        }
      };
      const fetchAllAudit = (op = "all") =>
        fetchAuditTrail((name, args) => callTool(name, args), {
          ...(auditScoped ? { scope } : {}),
          ...(op && op !== "all" ? { op } : {}),
        });
      const auditSuffix = (op) =>
        `${auditScoped ? scope.replace(/[^a-z0-9_-]/gi, "_") : "all"}${op && op !== "all" ? `-${op}` : ""}`;
      const downloadAudit = async (op = "all") => {
        try {
          const full = await fetchAllAudit(op);
          const payload = {
            exportedAt: /* @__PURE__ */ new Date().toISOString(),
            scope: auditScoped ? scope : "all",
            op: op || "all",
            summary: full.summary,
            records: full.records ?? [],
          };
          downloadText(
            `dsh-env-audit-${auditSuffix(op)}-${Date.now()}.json`,
            JSON.stringify(payload, null, 2),
          );
          notify(`已下载 ${payload.records.length} 条审计记录`);
        } catch (reason) {
          setError(errorText(reason));
        }
      };
      const downloadAuditCsv = async (op = "all") => {
        try {
          const rows = (await fetchAllAudit(op)).records ?? [];
          downloadText(`dsh-env-audit-${auditSuffix(op)}-${Date.now()}.csv`, buildAuditCsv(rows));
          notify(`已下载 ${rows.length} 条审计记录（CSV）`);
        } catch (reason) {
          setError(errorText(reason));
        }
      };
      const reveal = (entry) =>
        setModal({
          kind: "confirm",
          title: "显示密钥",
          message: `将在本次会话中显示 ${entry.key} 的明文。请确认当前屏幕环境可信。`,
          confirmLabel: "显示",
          onConfirm: async () => {
            const value = await callTool("env_get", {
              scope,
              key: entry.key,
              reveal: true,
              confirmReveal: true,
            });
            setRevealed((previous) => ({
              ...previous,
              [entry.key]: value.value,
            }));
            setModal(null);
          },
        });
      const hideRevealed = (key) =>
        setRevealed((previous) => {
          const next = { ...previous };
          delete next[key];
          return next;
        });
      return {
        openPlan,
        openScope,
        switchToUserScope,
        openAdd,
        openEdit,
        openImport,
        openExport,
        openOverride,
        openMask,
        copyValue,
        openDelete,
        openVault,
        openSources,
        runtimeRow,
        openVersions,
        openProject,
        openInstall,
        openUse,
        openLock,
        openRollback,
        openFix,
        fetchAllAudit,
        auditSuffix,
        downloadAudit,
        downloadAuditCsv,
        reveal,
        hideRevealed,
      };
    }
    // src/client/app-pages.ts
    function createPageNavigation(ui, parts, deps) {
      const { h, t } = ui;
      const {
        PathPanel,
        OverviewPage,
        VariablesPage,
        RuntimePage,
        SnapshotsPage,
        DiagnosticsPage,
        AuditPage,
        TerminalPage,
      } = parts;
      const {
        tab,
        model,
        scope,
        scopeReadOnly,
        notify,
        refreshToken,
        setUpdateReport,
        reload,
        callTool,
        setVariableMode,
        setTab,
      } = deps;
      const renderPage = () => {
        switch (tab) {
          case "overview":
            return h(OverviewPage, model);
          case "variables":
            return h(VariablesPage, model);
          case "runtimes":
            return h(RuntimePage, model);
          case "paths":
            return h(PathPanel, {
              scope,
              scopeReadOnly,
              notify,
              refreshToken,
              onChanged: () => {
                setUpdateReport(null);
                reload();
              },
            });
          case "terminal":
            return h(TerminalPage, {
              refreshToken,
              notify,
              callTool,
              onOpenSystemValues: () => {
                setVariableMode("system");
                setTab("variables");
              },
            });
          case "snapshots":
            return h(SnapshotsPage, model);
          case "diagnostics":
            return h(DiagnosticsPage, model);
          case "audit":
            return h(AuditPage, model);
          default:
            return null;
        }
      };
      const tabs = [
        ["overview", t("app.tab.overview")],
        ["variables", t("app.tab.variables")],
        ["runtimes", t("app.tab.runtimes")],
        ["paths", t("app.tab.paths")],
        ["terminal", t("app.tab.terminal")],
        ["snapshots", t("app.tab.snapshots")],
        ["diagnostics", t("app.tab.diagnostics")],
        ["audit", t("app.tab.audit")],
      ];
      const onTabKeyDown = (event) => {
        if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const currentIndex = tabs.findIndex(([id]) => id === tab);
        let nextIndex = currentIndex < 0 ? 0 : currentIndex;
        if (event.key === "ArrowRight") nextIndex = (nextIndex + 1) % tabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (nextIndex - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = tabs.length - 1;
        const nextId = tabs[nextIndex][0];
        const nextButton = document.getElementById(`dsh-env-tab-${nextId}`);
        if (nextButton instanceof HTMLElement) nextButton.focus();
        setTab(nextId);
      };
      return {
        renderPage,
        tabs,
        onTabKeyDown,
      };
    }
    // src/client/app-scope.ts
    function renderScopeChips(ui, deps) {
      const { h, scopeLabelOf } = ui;
      const { scopes, scope, setScope, setError, setRevealed, setFilter, setKindFilter } = deps;
      return h(
        "div",
        { className: "dsh-env-scopebar" },
        scopes.map((row) =>
          h(
            "button",
            {
              key: row.id,
              className: "dsh-env-scope" + (row.id === scope ? " active" : ""),
              "aria-pressed": row.id === scope,
              onClick: () => {
                setScope(row.id);
                setError("");
                setRevealed({});
                setFilter("");
                setKindFilter("all");
              },
              title: row.readOnly ? "只读作用域" : row.id,
            },
            scopeLabelOf(row.id),
            h("span", { className: "dsh-env-count" }, String(row.count ?? 0)),
          ),
        ),
      );
    }
    // src/client/app-update.ts
    function createRuntimeUpdateView(ui, deps) {
      const { h } = ui;
      const { updateReport, scope, callTool, planDone, setModal, openUse, openVersions } = deps;
      const updateRows = updateReport?.runtimes || [];
      const updateCounts = {
        update: updateRows.filter((row) => row.status === "update").length,
        available: updateRows.filter((row) => row.status === "available").length,
        current: updateRows.filter((row) => row.status === "current").length,
        unavailable: updateRows.filter((row) => row.status === "unavailable").length,
      };
      const updateFor = (id) => updateRows.find((row) => row.runtimeId === id);
      const openUpdate = (row, update, target) =>
        setModal({
          kind: "confirm",
          title: `更新 ${row.displayName || row.id}`,
          message: `将安装 ${target}（已安装则直接切换），并把 ${scope} 切换到该版本。当前 ${update.current || "-"} 会保留，可随时切回；写入后仍按版本探测校验，失败自动回滚。`,
          confirmLabel: "更新并切换",
          onConfirm: async () => {
            const result = await callTool("runtime_update", {
              runtimeId: row.id,
              scope,
              dryRun: false,
            });
            planDone(
              result.status === "updated"
                ? `已更新 ${row.id} 到 ${result.target || target}`
                : `未更新 ${row.id}：${result.status || "unknown"}`,
            );
          },
        });
      const updateBadge = (row) => {
        const update = updateFor(row.id);
        if (!update) return null;
        const style = {
          border: "0",
          cursor: "pointer",
        };
        if (update.status === "update") {
          const sameMajor =
            update.latestSameMajor && update.latestSameMajor !== update.current
              ? update.latestSameMajor
              : void 0;
          return h(
            "button",
            {
              className: "dsh-env-badge warn",
              style,
              title: sameMajor
                ? `${update.current || "未安装"} → ${sameMajor}（同主版本；点击更新并切换）`
                : `${update.current || "未安装"} → ${update.nextMajor || update.latest || "?"}（跨主版本；点击查看）`,
              onClick: () =>
                sameMajor
                  ? openUpdate(row, update, sameMajor)
                  : update.latestInstalled
                    ? openUse(row, update.latest)
                    : openVersions(row.id, update.latest),
            },
            sameMajor ? `可更新 ${sameMajor}` : `可升级 ${update.nextMajor || update.latest || ""}`,
          );
        }
        if (update.status === "available")
          return h(
            "button",
            {
              className: "dsh-env-badge path",
              style,
              title: "尚未安装任何版本，点击查看可安装版本",
              onClick: () => openVersions(row.id, update.latest),
            },
            `可安装 ${update.latest || ""}`,
          );
        if (update.status === "unavailable")
          return h(
            "button",
            {
              className: "dsh-env-badge error",
              style,
              title: `${update.warning || "版本索引不可用"}（点击检查版本源）`,
              onClick: () =>
                setModal({
                  kind: "version-sources",
                  runtimeId: row.id,
                }),
            },
            "检查失败",
          );
        return null;
      };
      return {
        updateCounts,
        updateTime: updateReport?.checkedAt
          ? new Date(updateReport.checkedAt).toLocaleTimeString("zh-CN", { hour12: false })
          : "",
        updateBadge,
      };
    }
    // src/client/app.ts
    function createApp(ui, parts) {
      const {
        React,
        h,
        useState,
        useEffect,
        callTool,
        scopeLabelOf,
        downloadText,
        t,
        getLocale,
        toggleLocale,
      } = ui;
      function App() {
        const [scope, setScope] = useState("project");
        const [tab, setTab] = useState("overview");
        const [locale, setLocaleState] = useState(getLocale());
        useEffect(() => {
          if (!ui.subscribeLocale) return;
          return ui.subscribeLocale(() => setLocaleState(getLocale()));
        }, []);
        const [modal, setModal] = useState(null);
        const [runtimeFilter, setRuntimeFilter] = useState("");
        const [auditScoped, setAuditScoped] = useState(false);
        const [auditOp, setAuditOp] = useState("all");
        const {
          prefs: uiPrefs,
          setOverviewPrefs,
          setRuntimePrefs,
          resetOverviewPrefs,
          resetRuntimePrefs,
        } = useUiPrefs(ui);
        /** Bumped whenever a write settles so lazily loaded tabs re-read their own data. */
        const [refreshToken, setRefreshToken] = useState(0);
        const { toast, notify } = useToast(ui);
        const {
          data,
          loading,
          detailLoading,
          pageBusy,
          error,
          setError,
          reload,
          loadMoreEntries,
          loadEffective,
          loadMoreEffective,
        } = useOverview(ui, scope);
        const {
          data: osStatus,
          error: osStatusError,
          exhausted: osStatusExhausted,
          reloadOsStatus,
        } = useOsStatus(ui, scope, refreshToken);
        const { audit, auditBusy, loadAudit } = useAudit(
          ui,
          scope,
          tab,
          auditScoped,
          auditOp,
          setError,
        );
        const { updateReport, setUpdateReport, updateBusy, runUpdateCheck } = useUpdateReport(
          ui,
          notify,
          setError,
        );
        const [conflict, setConflict] = useState(null);
        const [conflictChoices, setConflictChoices] = useState({});
        const [conflictBusy, setConflictBusy] = useState(false);
        const scrollRef = React.useRef(null);
        useEffect(() => {
          if (scrollRef.current) scrollRef.current.scrollTop = 0;
        }, [tab, scope]);
        useEffect(() => {
          if (!ui.subscribeConfigConflict) return;
          return ui.subscribeConfigConflict((fields, reason) => {
            setConflict(fields);
            setConflictChoices(Object.fromEntries(fields.map((field) => [field.path, "mine"])));
            setError(errorText(reason));
            setModal(null);
          });
        }, []);
        const scopes = data?.scopes || [];
        const entries = data?.entries || [];
        const busy = loading || detailLoading;
        const effectiveEntries = Array.isArray(data?.effective) ? data.effective : [];
        const {
          filter,
          setFilter,
          kindFilter,
          setKindFilter,
          variableMode,
          setVariableMode,
          revealed,
          setRevealed,
          filtered,
          filteredEffective,
        } = useVariableFilters(ui, entries, effectiveEntries);
        const diagnostics = data?.diagnostics || [];
        const errors = diagnostics.filter((row) => row.severity === "error").length;
        const warnings = diagnostics.filter((row) => row.severity === "warning").length;
        const runtimeRows = data?.runtimes || [];
        const selectedRuntimes = runtimeRows.filter((row) => row.selected !== false);
        const installedCount = selectedRuntimes.reduce(
          (total, row) => total + (row.installed ? row.installed.length : 0),
          0,
        );
        const scopeLabel = scopeLabelOf(scope);
        const scopeRow = (data?.scopes || []).find((row) => row.id === scope);
        const scopeReadOnly = scopeRow ? scopeRow.readOnly === true : scope === "sys";
        const planDone = (message) => {
          setModal(null);
          setUpdateReport(null);
          setError("");
          setRevealed({});
          notify(message);
          reload();
          setRefreshToken((value) => value + 1);
          if (tab === "audit") loadAudit(auditScoped);
        };
        const refreshAll = () => {
          setError("");
          setRevealed({});
          reload();
          setRefreshToken((value) => value + 1);
        };
        const clearConflict = () => {
          setConflict(null);
          setConflictChoices({});
        };
        /** POST one resolver decision; both actions persist/discard under the doc lock. */
        const applyConflictAction = async (body, message) => {
          setConflictBusy(true);
          try {
            await ui.request("/api/dsh-env/conflict", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            });
            clearConflict();
            setError("");
            notify(message);
            refreshAll();
          } catch (reason) {
            const fields = conflictFields(reason);
            if (fields.length > 0) {
              setConflict(fields);
              setConflictChoices((current) =>
                Object.fromEntries(
                  fields.map((field) => [field.path, current[field.path] ?? "mine"]),
                ),
              );
            }
            setError(errorText(reason));
          } finally {
            setConflictBusy(false);
          }
        };
        const resolveConflict = () =>
          applyConflictAction(
            {
              action: "resolve",
              choices: conflictChoices,
            },
            t("app.conflictResolved"),
          );
        const discardConflict = () =>
          applyConflictAction({ action: "discard" }, t("app.conflictDiscarded"));
        const copyText = async (text, message) => {
          try {
            await navigator.clipboard.writeText(text);
            notify(message);
          } catch {
            notify(t("feedback.copyFailed"), "error");
          }
        };
        const {
          openPlan,
          openScope,
          switchToUserScope,
          openAdd,
          openEdit,
          openImport,
          openExport,
          openOverride,
          openMask,
          copyValue,
          openDelete,
          openVault,
          openSources,
          openVersions,
          openProject,
          openInstall,
          openUse,
          openLock,
          openRollback,
          openFix,
          downloadAudit,
          downloadAuditCsv,
          reveal,
          hideRevealed,
        } = createAppActions({
          scope,
          tab,
          variableMode,
          scopeLabel,
          auditScoped,
          revealed,
          runtimeRows,
          data,
          setScope,
          setTab,
          setVariableMode,
          setFilter,
          setKindFilter,
          setError,
          setRevealed,
          setModal,
          callTool,
          downloadText,
          notify,
          planDone,
        });
        const scopeChips = renderScopeChips(ui, {
          scopes,
          scope,
          setScope,
          setError,
          setRevealed,
          setFilter,
          setKindFilter,
        });
        const { updateCounts, updateTime, updateBadge } = createRuntimeUpdateView(ui, {
          updateReport,
          scope,
          callTool,
          planDone,
          setModal,
          openUse,
          openVersions,
        });
        const runtimeQuery = runtimeFilter.trim().toLowerCase();
        const { renderPage, tabs, onTabKeyDown } = createPageNavigation(ui, parts, {
          tab,
          model: {
            data,
            osStatus,
            osStatusError,
            osStatusExhausted,
            reloadOsStatus,
            detailLoading,
            pageBusy,
            loadMoreEntries,
            loadEffective,
            loadMoreEffective,
            scopes,
            entries,
            effectiveEntries,
            filtered,
            filteredEffective,
            diagnostics,
            runtimeRows,
            selectedRuntimes,
            scopeRow,
            scopeLabel,
            scope,
            scopeReadOnly,
            tab,
            audit,
            updateReport,
            auditScoped,
            auditOp,
            auditBusy,
            updateBusy,
            filter,
            kindFilter,
            runtimeFilter,
            runtimeQuery,
            variableMode,
            revealed,
            visibleRuntimes: (data?.runtimes || []).filter(
              (row) =>
                !runtimeQuery ||
                `${row.id} ${row.displayName || ""} ${row.adapter || ""}`
                  .toLowerCase()
                  .includes(runtimeQuery),
            ),
            installedCount,
            errors,
            warnings,
            updateTime,
            updateCounts,
            overviewPrefs: uiPrefs.overview,
            runtimePrefs: uiPrefs.runtimes,
            setOverviewPrefs,
            setRuntimePrefs,
            resetOverviewPrefs,
            resetRuntimePrefs,
            setModal,
            setScope,
            setTab,
            setFilter,
            setKindFilter,
            setRuntimeFilter,
            setVariableMode,
            setAuditScoped,
            setAuditOp,
            load: reload,
            loadAudit,
            runUpdateCheck,
            openVersions,
            openProject,
            openScope,
            openImport,
            openExport,
            openAdd,
            openSources,
            openEdit,
            openVault,
            openDelete,
            openOverride,
            openMask,
            openFix,
            openInstall,
            openLock,
            openUse,
            openRollback,
            openPlan,
            planDone,
            reveal,
            hideRevealed,
            copyValue,
            updateBadge,
            downloadAudit,
            downloadAuditCsv,
            callTool,
            notify,
            refreshToken,
          },
          scope,
          scopeReadOnly,
          notify,
          refreshToken,
          setUpdateReport,
          reload,
          callTool,
          setVariableMode,
          setTab,
        });
        return renderAppShell(
          {
            ui,
            parts,
            locale,
            data,
            loading,
            detailLoading,
            busy,
            tab,
            tabs,
            onTabKeyDown,
            setTab,
            setModal,
            setLocaleState,
            toggleLocale,
            refreshAll,
            error,
            conflict,
            conflictChoices,
            conflictBusy,
            setConflictChoices,
            discardConflict,
            resolveConflict,
            copyText,
            reload,
            notify,
            switchToUserScope,
            scopeChips,
            renderPage,
            planDone,
            openPlan,
            setUpdateReport,
            scope,
            modal,
            scrollRef,
            toast,
          },
          h,
        );
      }
      class AppBoundary extends React.Component {
        state = { message: null };
        componentDidCatch(error) {
          this.setState({ message: error.message || String(error) });
        }
        render() {
          if (this.state.message)
            return h(
              "div",
              { className: "dsh-env-banner" },
              t("app.renderFailed", { message: this.state.message }),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  type: "button",
                  onClick: () => this.setState({ message: null }),
                },
                t("common.retry"),
              ),
            );
          return this.props.children;
        }
      }
      function Root() {
        return h(AppBoundary, null, h(App));
      }
      return Root;
    }
    // src/client/components/edit-modal.ts
    function createEditModal(ui) {
      const { React, h, useState, callTool, Modal, t, scopeLabelOf } = ui;
      function EditModal(props) {
        const { scope, initial, title, onClose, onPlan } = props;
        const maskedInitial = initial?.masked === true;
        const scopeKind = String(scope).split(":", 1)[0];
        const osScope = scopeKind === "user" || scopeKind === "sys";
        const [key, setKey] = useState(initial?.key || "");
        const [value, setValue] = useState(maskedInitial ? "" : initial?.value || "");
        const [secret, setSecret] = useState(initial?.kind === "secret");
        const [strategy, setStrategy] = useState(initial?.strategy || "replace");
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const busyRef = React.useRef(false);
        const isPathKey = key.trim().toUpperCase() === "PATH";
        const masking = strategy === "mask";
        const submit = async () => {
          if (busyRef.current) return;
          if (!key.trim()) {
            setError("变量名不能为空");
            return;
          }
          if (maskedInitial && !masking && value === "") {
            setError(t("edit.maskedRequired"));
            return;
          }
          busyRef.current = true;
          setBusy(true);
          setError("");
          try {
            const plan = await callTool("env_set", {
              scope,
              key: key.trim(),
              value: masking ? "" : value,
              strategy,
              secret: masking ? false : secret,
              dryRun: true,
            });
            onPlan(plan, `${initial ? "更新" : "写入"} ${scope} · ${key.trim()}`);
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: title || (initial ? "编辑环境变量" : "新增环境变量"),
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: busy,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "生成变更计划",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "作用域"),
            h("div", { className: "dsh-env-code" }, `${scopeLabelOf(scope)} · ${scope}`),
          ),
          initial?.inherited
            ? h(
                "div",
                {
                  className: "dsh-env-muted",
                  style: { margin: "-2px 0 10px" },
                },
                "该键来自上层作用域；保存会在当前作用域建立覆盖值，不会改动上层。",
              )
            : null,
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "变量名"),
            h("input", {
              className: "dsh-env-input",
              value: key,
              placeholder: "例如 NODE_OPTIONS",
              disabled: Boolean(initial),
              onChange: (event) => {
                const nextKey = String(event.target.value);
                const wasPath = key.trim().toUpperCase() === "PATH";
                const nextIsPath = nextKey.trim().toUpperCase() === "PATH";
                setKey(nextKey);
                setStrategy((current) => {
                  if (nextIsPath) {
                    if (!wasPath && !initial) return "append";
                    if (osScope && current === "mask") return "append";
                    return ["replace", "prepend", "append", "mask"].includes(current)
                      ? current
                      : "append";
                  }
                  return current === "replace" || current === "mask" ? current : "replace";
                });
              },
              autoFocus: !initial,
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "策略"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: strategy,
                onChange: (event) => setStrategy(event.target.value),
              },
              (isPathKey
                ? [
                    ...(osScope ? [] : [["mask", "mask · 屏蔽下层全部 PATH"]]),
                    ["replace", t("edit.pathModeReplace")],
                    ["prepend", t("edit.pathModePrepend")],
                    ["append", t("edit.pathModeAppend")],
                  ]
                : [
                    ["replace", "replace · 覆盖上层值"],
                    ["mask", "mask · 屏蔽上层值"],
                  ]
              ).map(([id, text]) =>
                h(
                  "option",
                  {
                    key: id,
                    value: id,
                  },
                  text,
                ),
              ),
            ),
            masking
              ? h(
                  "div",
                  { className: "dsh-env-muted" },
                  "mask 是显式墓碑：下层同名变量不会生效；更上层仍可重新定义。",
                )
              : null,
            isPathKey && osScope
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner",
                    "data-testid": "edit-path-scope-hint",
                    style: { marginTop: "8px" },
                  },
                  t("edit.pathScopeHint", { scope: scopeLabelOf(scope) }),
                )
              : null,
            isPathKey && osScope && strategy === "replace"
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner",
                    "data-testid": "edit-path-replace-warning",
                    style: { marginTop: "8px" },
                  },
                  t("edit.pathReplaceWarning"),
                )
              : null,
          ),
          masking
            ? null
            : h(
                "div",
                { className: "dsh-env-field" },
                h("label", null, "值"),
                h("textarea", {
                  className: "dsh-env-input",
                  value,
                  rows: 3,
                  placeholder: maskedInitial
                    ? t("edit.maskedPlaceholder")
                    : "支持空格与多行；不会执行其中的命令",
                  autoFocus: maskedInitial,
                  onChange: (event) => setValue(event.target.value),
                }),
                maskedInitial
                  ? h("div", { className: "dsh-env-muted" }, t("edit.maskedHint"))
                  : null,
              ),
          masking
            ? null
            : h(
                "label",
                { className: "dsh-env-check" },
                h("input", {
                  type: "checkbox",
                  checked: secret,
                  onChange: (event) => setSecret(event.target.checked),
                }),
                "标记为密钥（工具输出中始终掩码）",
              ),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      return { EditModal };
    }
    // src/client/components/feedback.ts
    function toHealthSummary(data) {
      if (!data || typeof data !== "object") return void 0;
      const payload = data;
      const summary = {
        ...(typeof payload.status === "string" ? { status: payload.status } : {}),
        ...(typeof payload.state === "string" ? { state: payload.state } : {}),
        ...(Array.isArray(payload.warnings) ? { warnings: payload.warnings.length } : {}),
        ...(typeof payload.failures === "number" ? { failures: payload.failures } : {}),
        ...(typeof payload.runtime?.status === "string"
          ? { runtimeStatus: payload.runtime.status }
          : {}),
        ...(typeof payload.lastFailure?.code === "string"
          ? { lastErrorCode: payload.lastFailure.code }
          : {}),
        ...(typeof payload.lastFailure?.traceId === "string"
          ? { lastErrorTraceId: payload.lastFailure.traceId }
          : {}),
      };
      return Object.keys(summary).length > 0 ? summary : void 0;
    }
    function createFeedbackModal(ui) {
      const { React, h, Modal, icon, badge, t, getLocale } = ui;
      function FeedbackModal({ version, platform, scope, lastError, onClose, notify }) {
        const [health, setHealth] = React.useState(void 0);
        React.useEffect(() => {
          let alive = true;
          Promise.resolve()
            .then(() => ui.request("api/dsh-env/health"))
            .then((data) => {
              if (alive) setHealth(toHealthSummary(data));
            })
            .catch(() => void 0);
          return () => {
            alive = false;
          };
        }, []);
        const context = {
          version,
          platform,
          scope,
          locale: getLocale(),
          userAgent: typeof navigator === "undefined" ? void 0 : navigator.userAgent,
          ...(health ? { health } : {}),
          ...(typeof lastError === "string" && lastError.length > 0 ? { lastError } : {}),
        };
        const diagnostics = feedbackDiagnostics(context);
        const projectLinks = [
          [REPO_URL, t("feedback.repo")],
          [ISSUES_URL, t("feedback.issues")],
          [RELEASES_URL, t("feedback.releases")],
          [MARKETPLACE_URL, t("feedback.marketplace")],
        ];
        return h(
          Modal,
          {
            title: t("feedback.title"),
            onClose,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                },
                t("feedback.close"),
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: async () => {
                    try {
                      await navigator.clipboard.writeText(diagnostics);
                      notify(t("feedback.copied"));
                    } catch {
                      notify(t("feedback.copyFailed"), "error");
                    }
                  },
                },
                icon("copy", 13),
                t("feedback.copy"),
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-repo-card" },
            h(
              "div",
              { className: "dsh-env-repo-head" },
              h("strong", null, "dsh-env-general"),
              badge(`v${version || "—"}`, "path"),
              h("span", { className: "dsh-env-muted" }, "MIT"),
            ),
            h("div", { className: "dsh-env-muted" }, t("feedback.projectDesc")),
            h(
              "div",
              { className: "dsh-env-feedback-links" },
              projectLinks.map(([href, label]) =>
                h(
                  "a",
                  {
                    key: label,
                    href,
                    target: "_blank",
                    rel: "noopener noreferrer",
                  },
                  icon("external", 12),
                  label,
                ),
              ),
            ),
          ),
          h("div", { className: "dsh-env-feedback-intro" }, t("feedback.intro")),
          h(
            "div",
            { className: "dsh-env-feedback-actions" },
            h(
              "a",
              {
                className: "dsh-env-btn primary",
                href: feedbackIssueUrl("bug", context),
                target: "_blank",
                rel: "noopener noreferrer",
              },
              icon("alert", 14),
              t("feedback.bug"),
            ),
            h(
              "a",
              {
                className: "dsh-env-btn",
                href: feedbackIssueUrl("feature", context),
                target: "_blank",
                rel: "noopener noreferrer",
              },
              icon("plus", 14),
              t("feedback.feature"),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, t("feedback.diagnosticsLabel")),
            h("pre", { className: "dsh-env-codeblock dsh-env-feedback-diagnostics" }, diagnostics),
          ),
          h("div", { className: "dsh-env-muted" }, t("feedback.privacy")),
        );
      }
      return { FeedbackModal };
    }
    // src/client/components/machine-mode.ts
    /** Human-only opt-in for machine-wide environment writes. */
    function createMachineModeBar(ui) {
      const { React, h, useCallback, useEffect, useState, request, icon, Modal, ConfirmModal } = ui;
      const CONFIRM = "ENABLE_MACHINE_WRITE";
      function MachineModeBar(props) {
        const { notify, onChanged, onOpenUserScope } = props;
        const [status, setStatus] = useState(null);
        const [notice, setNotice] = useState(null);
        const [error, setError] = useState("");
        const loadStatus = useCallback(async () => {
          try {
            const next = await request("api/dsh-env/machine");
            setStatus(next);
            return next;
          } catch (reason) {
            setError(errorText(reason));
            return null;
          }
        }, []);
        useEffect(() => {
          loadStatus();
        }, [loadStatus]);
        const toggle = async (enabled) => {
          setError("");
          await request("api/dsh-env/machine", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(
              enabled
                ? {
                    enabled: true,
                    confirm: CONFIRM,
                  }
                : { enabled: false },
            ),
          });
          const next = await loadStatus();
          setNotice(null);
          notify(enabled ? "机器级写入已开启（本次会话）" : "机器级写入已关闭");
          onChanged?.();
          return next;
        };
        const openEnable = () => {
          setError("");
          setNotice(status?.elevated ? "enable" : "elevation");
        };
        const copy = async (text) => {
          if (!text) return;
          try {
            await navigator.clipboard.writeText(text);
            notify("已复制到剪贴板");
            setError("");
          } catch {
            setError("复制失败，请手动选择命令");
          }
        };
        const stateLabel = status?.enabled ? "已开启（本次会话）" : "默认关闭";
        const stateClass = status?.enabled ? "success" : "warn";
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-machine dsh-env-banner info" },
            h("span", { className: "dsh-env-machine-icon" }, icon("lock", 15)),
            h(
              "div",
              { className: "dsh-env-machine-copy" },
              h(
                "div",
                { className: "dsh-env-machine-title" },
                "机器级写入",
                h("span", { className: "dsh-env-badge " + stateClass }, stateLabel),
                status && !status.supported
                  ? h("span", { className: "dsh-env-badge error" }, "当前平台不可用")
                  : null,
                status?.enabled && !status.elevated
                  ? h("span", { className: "dsh-env-badge error" }, "当前未提权")
                  : null,
              ),
              h(
                "div",
                { className: "dsh-env-machine-note" },
                status?.enabled
                  ? "开启后 sys 作用域可写；重启 DSH 自动恢复关闭。仅面板可开启，Agent 工具无此入口。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）。"
                  : status?.canRelaunch
                    ? "默认关闭，仅由人手动开启；当前未提权，可在提示中复制管理员重启命令。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）与用户 PATH。"
                    : "默认关闭，仅由人手动开启；需要管理员权限，请手动以管理员身份重启 DSH。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）与用户 PATH。",
              ),
              error ? h("div", { className: "dsh-env-machine-error" }, error) : null,
            ),
            h(
              "div",
              { className: "dsh-env-machine-actions" },
              !status
                ? h("span", { className: "dsh-env-spin" })
                : !status.supported
                  ? h(
                      "button",
                      {
                        className: "dsh-env-btn ghost",
                        disabled: true,
                      },
                      "机器级写入不可用",
                    )
                  : status.panel
                    ? h(
                        "button",
                        {
                          className: "dsh-env-btn ghost",
                          onClick: () => setNotice("disable"),
                        },
                        "关闭机器级写入",
                      )
                    : h(
                        "button",
                        {
                          className: "dsh-env-btn",
                          onClick: openEnable,
                        },
                        "手动开启",
                      ),
              onOpenUserScope
                ? h(
                    "button",
                    {
                      className: "dsh-env-btn ghost",
                      type: "button",
                      "data-testid": "machine-user-scope",
                      title:
                        "无需管理员权限：切换到用户作用域，写入当前用户环境（HKCU）与用户 PATH",
                      onClick: () => onOpenUserScope(),
                    },
                    "改用用户作用域（无需管理员）",
                  )
                : null,
            ),
          ),
          notice === "enable"
            ? h(ConfirmModal, {
                title: "开启机器级写入",
                message:
                  "这会允许本会话写入 HKLM 系统环境变量（当前仅 Windows），使 sys 作用域的切换真正作用于机器级环境。写入后仍做读回校验；失败会回滚。默认关闭，重启 DSH 后需要重新手动开启。是否继续？",
                confirmLabel: "确认开启",
                danger: true,
                onClose: () => setNotice(null),
                onConfirm: async () => {
                  await toggle(true);
                },
              })
            : null,
          notice === "disable"
            ? h(ConfirmModal, {
                title: "关闭机器级写入",
                message:
                  "关闭后 sys 作用域立即恢复只读，已写入 HKLM 的值不会自动回退。需要回退时请先在 sys 作用域执行回滚，再关闭。是否继续？",
                confirmLabel: "确认关闭",
                danger: true,
                onClose: () => setNotice(null),
                onConfirm: async () => {
                  await toggle(false);
                },
              })
            : null,
          notice === "elevation"
            ? h(
                Modal,
                {
                  title: "需要管理员权限",
                  onClose: () => setNotice(null),
                  footer: h(
                    React.Fragment,
                    null,
                    h(
                      "button",
                      {
                        className: "dsh-env-btn",
                        onClick: () => setNotice(null),
                      },
                      "取消",
                    ),
                    status?.canRelaunch
                      ? h(
                          "button",
                          {
                            className: "dsh-env-btn",
                            onClick: () => copy(status.command),
                          },
                          "复制命令",
                        )
                      : null,
                    h(
                      "button",
                      {
                        className: "dsh-env-btn primary",
                        onClick: async () => {
                          if ((await loadStatus())?.elevated) setNotice("enable");
                        },
                      },
                      "重新检测",
                    ),
                  ),
                },
                h(
                  "div",
                  { style: { lineHeight: 1.7 } },
                  status?.mode === "desktop"
                    ? status?.canRelaunch
                      ? "当前 DSH 桌面不是管理员权限。Windows 不能原地提升进程令牌，DSH 的单实例锁也会让第二个实例直接退出。请先完全退出 DSH，然后在 PowerShell 中运行下面复制的命令（会弹出标准 UAC），或右键 DSH 程序选择“以管理员身份运行”。重新打开后再回到本面板点击“手动开启”。"
                      : [
                          "当前 DSH 桌面不是管理员权限，且无法生成精确的重启命令（",
                          status?.reason === "missing-executable"
                            ? "找不到桌面程序路径"
                            : status?.reason === "generic-process"
                              ? "宿主使用通用运行时进程"
                              : "当前环境不支持",
                          "）。请关闭 DSH，右键 DSH 程序选择“以管理员身份运行”。",
                        ]
                    : status?.mode === "cli"
                      ? "当前 DSH 以命令行方式运行。请关闭 DSH，在“以管理员身份运行”的终端中重新执行 dsh，再回到本面板点击“手动开启”。"
                      : "当前宿主不是 Windows 桌面端，无法切换管理员权限。机器级写入仅在 Windows 上可用。",
                ),
                h(
                  "div",
                  {
                    className: "dsh-env-banner info",
                    style: { marginTop: "10px" },
                    "data-testid": "machine-user-scope-hint",
                  },
                  "无需管理员权限：关闭本提示后点击「改用用户作用域（无需管理员）」，即可在当前用户环境（HKCU）新增、修改或切换变量，并在 user 作用域切换运行时（项目 / 会话 / Profile / DSH 全局作用域也无需管理员）。",
                ),
                status?.appPath
                  ? h(
                      "div",
                      {
                        className: "dsh-env-machine-path",
                        style: {
                          marginTop: "10px",
                          padding: "8px 10px",
                          border: "1px solid var(--dsh-env-border, #d0d5dd)",
                          borderRadius: "6px",
                          wordBreak: "break-all",
                          userSelect: "all",
                          fontSize: "12px",
                        },
                      },
                      status.appPath,
                    )
                  : null,
                status?.command
                  ? h(
                      "div",
                      {
                        style: {
                          marginTop: "8px",
                          padding: "8px 10px",
                          border: "1px solid var(--dsh-env-border, #d0d5dd)",
                          borderRadius: "6px",
                          wordBreak: "break-all",
                          userSelect: "all",
                          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                          fontSize: "12px",
                        },
                      },
                      status.command,
                    )
                  : null,
                error
                  ? h(
                      "div",
                      {
                        className: "dsh-env-banner",
                        style: { marginTop: "10px" },
                      },
                      error,
                    )
                  : null,
              )
            : null,
        );
      }
      return { MachineModeBar };
    }
    // src/client/components/path-panel.ts
    function createPathPanel(ui) {
      const {
        React,
        h,
        useCallback,
        useEffect,
        useState,
        request,
        callTool,
        icon,
        badge,
        scopeLabelOf,
        ConfirmModal,
        ACCENT,
        t,
      } = ui;
      const PATH_SOURCE_LABELS = {
        process: "进程",
        user: "用户",
        sys: "系统",
        manual: "手动",
      };
      function PathPanel(props) {
        const { scope, scopeReadOnly, notify, onChanged, refreshToken } = props;
        const [data, setData] = useState(null);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const [notice, setNotice] = useState("");
        const [root, setRoot] = useState("");
        const [pending, setPending] = useState(null);
        const sequence = React.useRef(0);
        const active = React.useRef(null);
        const loadedScope = React.useRef(scope);
        const load = useCallback(async () => {
          const id = ++sequence.current;
          active.current?.abort();
          const controller = new AbortController();
          active.current = controller;
          setBusy(true);
          setError("");
          try {
            const next = await request(`api/dsh-env/paths?scope=${encodeURIComponent(scope)}`, {
              signal: controller.signal,
            });
            if (id === sequence.current) setData(next);
          } catch (reason) {
            if (!controller.signal.aborted && id === sequence.current) setError(errorText(reason));
          } finally {
            if (active.current === controller) active.current = null;
            if (id === sequence.current) setBusy(false);
          }
        }, [scope]);
        useEffect(() => {
          if (loadedScope.current !== scope) {
            loadedScope.current = scope;
            setData(null);
            setError("");
            setNotice("");
            setRoot("");
            setPending(null);
          }
          load();
          return () => {
            sequence.current += 1;
            active.current?.abort();
          };
        }, [load, refreshToken, scope]);
        const settings = data?.settings || {
          sources: ["process", "user"],
          roots: [],
          verify: true,
        };
        const segments = data?.segments || [];
        const conflicts = data?.conflicts || [];
        const summary = data?.summary || null;
        const warnings = data?.warnings || [];
        const save = async (patch, message) => {
          setBusy(true);
          setError("");
          try {
            const saved = await callTool("runtime_path_config", patch);
            setNotice(message);
            setData((current) => ({
              ...current,
              settings: saved.settings,
            }));
            await load();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const toggleSource = (source, on) => {
          const next = (settings.sources || []).filter((row) => row !== source);
          if (on) next.push(source);
          if (next.length === 0) {
            setError("至少保留一个 PATH 来源");
            return;
          }
          save(
            { sources: next },
            `探测来源已更新：${next.map((row) => PATH_SOURCE_LABELS[row] || row).join("、")}`,
          );
        };
        const addRoot = async () => {
          if (!root.trim()) return;
          setBusy(true);
          setError("");
          try {
            await callTool("runtime_path_config", { addRoot: root.trim() });
            setRoot("");
            setNotice(`已加入手动目录 ${root.trim()}`);
            await load();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const copyPath = async () => {
          const dirs = segments.map((row) => row.dir).filter(Boolean);
          if (!dirs.length) return;
          try {
            await navigator.clipboard.writeText(dirs.join(data?.platform === "win32" ? ";" : ":"));
            setNotice(`已复制 ${dirs.length} 段探测 PATH`);
          } catch {
            setError("当前浏览器不允许写入剪贴板");
          }
        };
        const switchTo = async () => {
          if (!pending || scopeReadOnly) return;
          setBusy(true);
          setError("");
          try {
            const result = await callTool("runtime_use_path", {
              runtimeId: pending.runtimeId,
              dir: pending.dir,
              scope,
            });
            const detail = result?.warnings?.length ? `（${result.warnings[0]}）` : "";
            notify(`已切到 ${pending.runtimeId} ${pending.version || pending.dir}${detail}`);
            setPending(null);
            await load();
            onChanged?.();
          } catch (reason) {
            setError(errorText(reason));
            setPending(null);
          } finally {
            setBusy(false);
          }
        };
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-toolbar" },
            h(
              "span",
              { className: "dsh-env-muted" },
              `读取来源（可手动勾选）· 写入作用域 ${scopeLabelOf(scope)}`,
            ),
            h("span", { style: { flex: 1 } }),
            busy
              ? h("span", {
                  className: "dsh-env-spin",
                  style: { color: ACCENT },
                })
              : null,
            h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: load,
                disabled: busy,
              },
              icon("refresh", 13),
              "重新探测",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-toolbar" },
            ["process", "user", "sys"].map((source) =>
              h(
                "label",
                {
                  key: source,
                  className: "dsh-env-check",
                },
                h("input", {
                  type: "checkbox",
                  checked: (settings.sources || []).includes(source),
                  disabled: busy,
                  onChange: (event) => toggleSource(source, event.target.checked),
                }),
                PATH_SOURCE_LABELS[source],
                "PATH",
              ),
            ),
            h(
              "label",
              { className: "dsh-env-check" },
              h("input", {
                type: "checkbox",
                checked: settings.verify !== false,
                disabled: busy,
                onChange: (event) =>
                  save(
                    { verify: event.target.checked },
                    event.target.checked ? "已开启版本校验" : "已关闭版本校验",
                  ),
              }),
              "执行 --version 校验",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-toolbar" },
            h("input", {
              className: "dsh-env-input grow",
              placeholder: "手动加入目录，例如 D:\\sdk\\nodejs\\v24.11.0",
              value: root,
              disabled: busy,
              onChange: (event) => setRoot(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Enter") addRoot();
              },
            }),
            h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: addRoot,
                disabled: busy || !root.trim(),
              },
              icon("plus", 13),
              "加入",
            ),
          ),
          (settings.roots || []).length > 0
            ? h(
                "div",
                {
                  className: "dsh-env-chips",
                  style: { marginBottom: "10px" },
                },
                (settings.roots || []).map((item) =>
                  h(
                    "span",
                    {
                      key: item,
                      className: "dsh-env-chip active",
                      title: item,
                    },
                    item,
                    h(
                      "button",
                      {
                        className: "dsh-env-link",
                        style: { marginLeft: "6px" },
                        disabled: busy,
                        onClick: () => save({ removeRoot: item }, `已移除 ${item}`),
                      },
                      "×",
                    ),
                  ),
                ),
              )
            : null,
          summary
            ? h(
                "div",
                { className: "dsh-env-toolbar" },
                badge(`共 ${summary.segments} 段`, ""),
                summary.missing ? badge(`缺失 ${summary.missing}`, "warn") : null,
                summary.duplicates ? badge(`重复 ${summary.duplicates}`, "warn") : null,
                summary.runtimes ? badge(`命中 ${summary.runtimes} 个运行时`, "success") : null,
                summary.shadowed ? badge(`被遮蔽 ${summary.shadowed}`, "error") : null,
                conflicts.length ? badge(`冲突 ${conflicts.length}`, "warn") : null,
                h("span", { style: { flex: 1 } }),
                h(
                  "button",
                  {
                    className: "dsh-env-btn ghost",
                    onClick: copyPath,
                    disabled: !segments.length,
                    title: "复制当前探测到的 PATH 段",
                  },
                  icon("copy", 12),
                  "复制 PATH",
                ),
              )
            : null,
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
          notice
            ? h(
                "div",
                {
                  className: "dsh-env-banner info",
                  style: { marginBottom: "10px" },
                },
                notice,
              )
            : null,
          conflicts.length
            ? h(
                "div",
                { style: { marginBottom: "10px" } },
                conflicts.map((row) =>
                  h(
                    "div",
                    {
                      key: row.runtimeId + row.segments.join(","),
                      className: "dsh-env-diag",
                    },
                    h("span", { className: "dsh-env-diag-dot warning" }),
                    h(
                      "div",
                      { className: "dsh-env-diag-body" },
                      h("div", { className: "dsh-env-diag-msg" }, row.message),
                      h(
                        "div",
                        { className: "dsh-env-diag-meta" },
                        row.autoFixable
                          ? badge("首位已是最新版本", "success")
                          : badge("存在更高版本，可手动切换", "warn"),
                      ),
                    ),
                  ),
                ),
              )
            : null,
          !data && !error ? h("div", { className: "dsh-env-muted" }, "正在读取 PATH…") : null,
          data && segments.length === 0
            ? h(
                "div",
                { className: "dsh-env-empty" },
                "没有读到 PATH 分段。请勾选至少一个来源，或手动加入目录。",
              )
            : null,
          segments.length
            ? h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, "#"),
                    h("th", null, "来源"),
                    h("th", null, "目录"),
                    h("th", null, "状态"),
                    h("th", null, "运行时命中"),
                    h("th", null, "操作"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  segments.map((row) =>
                    h(
                      "tr",
                      { key: `${row.source}-${row.index}-${row.dir}` },
                      h("td", { className: "dsh-env-muted" }, String(row.index + 1)),
                      h(
                        "td",
                        null,
                        PATH_SOURCE_LABELS[String(row.source)] || row.source,
                        row.managedBy
                          ? h("span", { style: { marginLeft: "5px" } }, badge("插件", "path"))
                          : null,
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          title: row.dir,
                        },
                        row.dir,
                      ),
                      h(
                        "td",
                        null,
                        row.duplicate
                          ? badge("重复", "warn")
                          : (row.sharedWith || []).length > 0
                            ? badge(
                                "同 " +
                                  (row.sharedWith || [])
                                    .map((id) => PATH_SOURCE_LABELS[id] || id)
                                    .join("/") +
                                  " 段",
                                "path",
                              )
                            : !row.exists
                              ? badge("缺失", "error")
                              : !row.isDirectory
                                ? badge("非目录", "error")
                                : badge("就绪", "success"),
                      ),
                      h(
                        "td",
                        null,
                        row.hits.length === 0
                          ? h(
                              "span",
                              { className: "dsh-env-muted" },
                              (row.sharedWith || []).length > 0 ? "已在前段探测" : "—",
                            )
                          : h(
                              "div",
                              { className: "dsh-env-chips" },
                              row.hits.map((hit) =>
                                h(
                                  "span",
                                  {
                                    key: hit.runtimeId,
                                    className: "dsh-env-chip" + (hit.shadowed ? "" : " active"),
                                    title:
                                      hit.error ||
                                      (hit.verified ? "版本来自可执行文件" : "版本来自目录名"),
                                  },
                                  `${hit.runtimeId} ${hit.version || "未知"}`,
                                  hit.shadowed
                                    ? h(
                                        "span",
                                        { style: { marginLeft: "5px" } },
                                        badge("被遮蔽", "warn"),
                                      )
                                    : null,
                                ),
                              ),
                            ),
                      ),
                      h(
                        "td",
                        null,
                        h(
                          "div",
                          { className: "dsh-env-row-actions" },
                          row.hits
                            .filter((hit) => !hit.shadowed)
                            .map((hit) =>
                              h(
                                "button",
                                {
                                  key: hit.runtimeId,
                                  className: "dsh-env-btn ghost",
                                  disabled: busy || scopeReadOnly || !row.exists,
                                  title: scopeReadOnly
                                    ? t("path.readOnly")
                                    : `把 ${hit.runtimeId} 切到此目录`,
                                  onClick: () =>
                                    setPending({
                                      runtimeId: hit.runtimeId,
                                      dir: row.dir,
                                      version: hit.version,
                                    }),
                                },
                                "设为当前",
                              ),
                            ),
                          row.hits.length === 0
                            ? h("span", { className: "dsh-env-muted" }, "无")
                            : row.hits.every((hit) => hit.shadowed)
                              ? h("span", { className: "dsh-env-muted" }, t("path.shadowedOnly"))
                              : null,
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : null,
          warnings.length
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                warnings.slice(0, 6).map((line) => h("div", { key: line }, line)),
              )
            : null,
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: {
                marginTop: "10px",
                lineHeight: 1.7,
              },
            },
            "探测只读；切换会改写所选作用域的 PATH 与运行时 home 变量，写入后立即读回校验，失败自动回滚。",
          ),
          pending
            ? h(ConfirmModal, {
                title: `切换到 ${pending.runtimeId} ${pending.version || pending.dir}`,
                message: `将把 ${pending.dir} 放到 ${scopeLabelOf(scope)} 作用域 PATH 的首位，并写入对应的 home 变量。写入后会读回校验并运行一次版本检查，失败会自动回滚到操作前的快照。`,
                confirmLabel: "切换并校验",
                onClose: () => setPending(null),
                onConfirm: switchTo,
              })
            : null,
        );
      }
      return { PathPanel };
    }
    // src/client/components/plan-modal.ts
    function createPlanModal(ui) {
      const { React, h, useState, callTool, Modal, t } = ui;
      function PlanModal(props) {
        const { plan, title, onClose, onDone } = props;
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const busyRef = React.useRef(false);
        const rows = Array.isArray(plan?.diff) ? plan.diff : [];
        const apply = async () => {
          if (busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          setError("");
          try {
            const system = (await callTool("env_apply", { planId: plan.planId }))?.system || {};
            const notes = [];
            if (system.livePath && system.livePath.updated === true)
              notes.push(t("plan.livePathSynced"));
            const warnings = Array.isArray(system.warnings)
              ? system.warnings.filter(Boolean).map(String)
              : [];
            if (warnings.length > 0) {
              const shown = warnings.slice(0, 2).join("；");
              notes.push(warnings.length > 2 ? `${shown}…` : shown);
            }
            onDone(
              notes.length > 0
                ? `${t("plan.committed")}；${notes.join("；")}`
                : t("plan.committed"),
            );
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: title || "确认变更",
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: apply,
                  disabled: busy || !plan?.planId,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "应用变更",
              ),
            ),
          },
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginBottom: "9px" },
            },
            "计划 ",
            h("span", { className: "dsh-env-kbd" }, plan?.planId || "—"),
            " 会在应用前校验 revision，过期计划不会静默覆盖。",
          ),
          rows.length
            ? h(
                "table",
                { className: "dsh-env-diff" },
                h(
                  "tbody",
                  null,
                  rows.map((row, index) =>
                    h(
                      "tr",
                      { key: index },
                      h("td", null, row.key),
                      h(
                        "td",
                        {
                          className:
                            row.action === "add" ? "add" : row.action === "remove" ? "remove" : "",
                        },
                        row.action === "remove" ? "删除" : row.action === "add" ? "新增" : "更新",
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          style: { maxWidth: "300px" },
                        },
                        row.after === void 0 ? "—" : String(row.after),
                      ),
                    ),
                  ),
                ),
              )
            : h("div", { className: "dsh-env-empty" }, "没有实际差异。"),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      return { PlanModal };
    }
    // src/client/components/project-modal.ts
    function createProjectModal(ui) {
      const { React, h, useState, callTool, Modal } = ui;
      function ProjectModal(props) {
        const { onClose, onDone, onPreview } = props;
        const [name, setName] = useState("");
        const [origin, setOrigin] = useState("");
        const [globs, setGlobs] = useState("");
        const [busy, setBusy] = useState("");
        const busyRef = React.useRef(false);
        const [error, setError] = useState("");
        const submit = async () => {
          if (busyRef.current) return;
          if (!name.trim() || !origin.trim()) {
            setError("项目名与根目录都不能为空");
            return;
          }
          busyRef.current = true;
          setBusy("save");
          setError("");
          try {
            await callTool("env_project", {
              action: "bind",
              name: name.trim(),
              origin: origin.trim(),
              globs: globs
                .split(/[\n,]+/u)
                .map((row) => row.trim())
                .filter(Boolean),
            });
            onDone(`已绑定项目 ${name.trim()}`);
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy("");
          }
        };
        const activate = async () => {
          if (busyRef.current) return;
          if (!origin.trim()) {
            setError("请先填写根目录，再读取 .dshenv.toml");
            return;
          }
          busyRef.current = true;
          setBusy("activate");
          setError("");
          try {
            const preview = await callTool("env_project", {
              action: "preview",
              cwd: origin.trim(),
            });
            if (!preview?.found) {
              setError(`未在 ${origin.trim()} 找到 .dshenv.toml`);
              return;
            }
            if (typeof onPreview === "function") {
              onPreview(preview);
              return;
            }
            const result = await callTool("env_project", {
              action: "activate",
              cwd: origin.trim(),
              apply: true,
            });
            onDone(
              `已激活 ${result?.project?.id || "项目"}（${result?.file?.file || ".dshenv.toml"}）`,
            );
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy("");
          }
        };
        return h(
          Modal,
          {
            title: "绑定项目作用域",
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: Boolean(busy),
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  onClick: activate,
                  disabled: Boolean(busy),
                },
                busy === "activate" ? h("span", { className: "dsh-env-spin" }) : null,
                "预览并激活",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: Boolean(busy),
                },
                busy === "save" ? h("span", { className: "dsh-env-spin" }) : null,
                "保存",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "项目名"),
            h("input", {
              className: "dsh-env-input",
              value: name,
              placeholder: "例如 dsh-env-general",
              onChange: (event) => setName(event.target.value),
              autoFocus: true,
              disabled: Boolean(busy),
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "根目录"),
            h("input", {
              className: "dsh-env-input",
              value: origin,
              placeholder: "D:\\Projects\\demo",
              onChange: (event) => setOrigin(event.target.value),
              disabled: Boolean(busy),
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "子目录 glob（可选）"),
            h("textarea", {
              className: "dsh-env-input",
              value: globs,
              rows: 3,
              placeholder: "每行一个，例如 packages/**",
              onChange: (event) => setGlobs(event.target.value),
              disabled: Boolean(busy),
            }),
            h(
              "div",
              { className: "dsh-env-muted" },
              "不填时根目录及所有子目录都命中；填写后只匹配这些相对路径。",
            ),
          ),
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
        );
      }
      return { ProjectModal };
    }
    // src/client/components/project-activate-modal.ts
    /**
     * Shows what activating a `.dshenv.toml` would change before anything is
     * written. The preview comes from `env_project preview`, which never mutates
     * state; only the confirm button calls `activate`.
     */
    function createProjectActivateModal(ui) {
      const { React, h, useState, callTool, Modal } = ui;
      function ProjectActivateModal(props) {
        const { preview, title, onClose, onDone } = props;
        const [busy, setBusy] = useState(false);
        const busyRef = React.useRef(false);
        const [error, setError] = useState("");
        const rows = [
          ...(Array.isArray(preview?.set) ? preview.set : []).map((row) => ({
            key: row.key,
            action: row.action,
            value: row.value,
          })),
          ...(Array.isArray(preview?.unset) ? preview.unset : []).map((key) => ({
            key,
            action: "remove",
          })),
        ];
        const conflict = typeof preview?.conflict === "string" ? preview.conflict : "";
        const activate = async () => {
          if (busyRef.current || conflict) return;
          busyRef.current = true;
          setBusy(true);
          setError("");
          try {
            const result = await callTool("env_project", {
              action: "activate",
              cwd: preview?.cwd,
              apply: true,
            });
            onDone(
              `已激活 ${result?.project?.id || preview?.scope || "项目"}（${result?.file?.file || preview?.file || ".dshenv.toml"}）`,
            );
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: title || "确认激活项目",
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: activate,
                  disabled: busy || Boolean(conflict),
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "确认激活",
              ),
            ),
          },
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginBottom: "9px" },
            },
            "标记 ",
            h("span", { className: "dsh-env-kbd" }, preview?.file || "—"),
            " 将写入作用域 ",
            h("span", { className: "dsh-env-kbd" }, preview?.scope || "—"),
            "，只修改插件内的项目变量，不改系统环境。",
          ),
          conflict ? h("div", { className: "dsh-env-banner" }, conflict) : null,
          rows.length
            ? h(
                "table",
                { className: "dsh-env-diff" },
                h(
                  "tbody",
                  null,
                  rows.map((row, index) =>
                    h(
                      "tr",
                      { key: `${row.key}-${row.action}-${index}` },
                      h("td", null, row.key),
                      h(
                        "td",
                        {
                          className:
                            row.action === "add" ? "add" : row.action === "remove" ? "remove" : "",
                        },
                        row.action === "remove" ? "删除" : row.action === "add" ? "新增" : "更新",
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          style: { maxWidth: "300px" },
                        },
                        row.action === "remove" ? "—" : String(row.value ?? ""),
                      ),
                    ),
                  ),
                ),
              )
            : h("div", { className: "dsh-env-empty" }, "标记没有 [env] 变化，激活只切换当前项目。"),
          preview?.manual
            ? h(
                "div",
                {
                  className: "dsh-env-muted",
                  style: { marginTop: "8px" },
                },
                `另有 ${preview.manual} 个手动添加的项目变量保持不变。`,
              )
            : null,
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      return { ProjectActivateModal };
    }
    // src/client/runtime-jobs.ts
    /**
     * Poll a background runtime job until it leaves the running state.
     * There is no fixed tick budget: large archives (JDK, Python) can legitimately
     * take many minutes. The caller's AbortSignal ends observation without
     * cancelling the job itself.
     */
    async function waitForJob(callTool, jobId, signal, onJob) {
      let last = null;
      for (;;) {
        if (signal.aborted) return last;
        await new Promise((resolve) => setTimeout(resolve, 700));
        if (signal.aborted) return last;
        const result = await callTool(
          "runtime_job",
          {
            action: "get",
            jobId,
          },
          { signal },
        );
        if (signal.aborted) return last;
        last = result?.job;
        onJob?.(last);
        if (!last || last.status !== "running") return last;
      }
    }
    function jobOutcomeError(job, fallback = "安装失败") {
      if (!job) return fallback;
      return job.error?.message || fallback;
    }
    // src/client/runtime-install-model.ts
    /**
     * Candidate badges: LTS codename or flag, non-default release channels and a
     * pre-release marker. Mirrors the versions table badges while keeping the
     * install modal free of remote-row shape assumptions.
     */
    function installVersionTags(row) {
      const tags = [];
      if (row.lts)
        tags.push({
          label: typeof row.lts === "string" ? `LTS ${row.lts}` : "LTS",
          active: true,
        });
      const channel = typeof row.channel === "string" ? row.channel.trim() : "";
      if (channel && channel.toLowerCase() !== "latest") tags.push({ label: channel });
      if ((typeof row.version === "string" ? row.version : "").includes("-"))
        tags.push({ label: "预发布" });
      return tags;
    }
    // src/client/components/runtime-install-modal.ts
    function createInstallModal(ui) {
      const { React, h, useEffect, useState, callTool, Modal } = ui;
      function InstallModal(props) {
        const { runtimeId, row, onClose, onDone } = props;
        const [version, setVersion] = useState("");
        const [options, setOptions] = useState([]);
        const [meta, setMeta] = useState(() => ({
          adapter: row?.adapter,
          root: row?.root,
          adapterRoot: row?.adapterRoot,
          nativeRoot: row?.nativeRoot,
          nativeInstalled: Array.isArray(row?.nativeInstalled) ? row.nativeInstalled : [],
        }));
        const [loading, setLoading] = useState(false);
        const [warning, setWarning] = useState("");
        const [loadError, setLoadError] = useState("");
        const [prerelease, setPrerelease] = useState(false);
        const [reloadKey, setReloadKey] = useState(0);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const [notice, setNotice] = useState("");
        const [job, setJob] = useState(null);
        const listId = `dsh-env-versions-${runtimeId}`;
        const mounted = React.useRef(true);
        const activeJob = React.useRef(null);
        const adapter = String(meta.adapter || "");
        const externalMode = Boolean(adapter && adapter !== "native");
        const nativeRoot = String(meta.nativeRoot || "");
        const adapterRoot = String(meta.adapterRoot || (externalMode ? meta.root || "" : ""));
        const nativeInstalled = Array.isArray(meta.nativeInstalled) ? meta.nativeInstalled : [];
        const targetLabel = version.trim() || "<版本>";
        useEffect(
          () => () => {
            mounted.current = false;
            activeJob.current?.abort();
            activeJob.current = null;
          },
          [],
        );
        useEffect(() => {
          let alive = true;
          const controller = new AbortController();
          setLoading(true);
          setLoadError("");
          setWarning("");
          callTool(
            "runtime_versions",
            {
              runtimeId,
              prerelease,
            },
            { signal: controller.signal },
          )
            .then((data) => {
              if (!alive) return;
              setOptions((data?.versions || []).filter((row) => !row.installed));
              setWarning(data?.warning || "");
              setMeta({
                adapter: data?.adapter ?? row?.adapter,
                root: data?.root ?? row?.root,
                adapterRoot: data?.adapterRoot ?? row?.adapterRoot,
                nativeRoot: data?.nativeRoot ?? row?.nativeRoot,
                nativeInstalled: data?.nativeInstalled ?? row?.nativeInstalled ?? [],
              });
            })
            .catch((reason) => {
              if (alive && !controller.signal.aborted) setLoadError(errorText(reason));
            })
            .finally(() => {
              if (alive) setLoading(false);
            });
          return () => {
            alive = false;
            controller.abort();
          };
        }, [runtimeId, reloadKey, prerelease]);
        const cancelJob = async () => {
          if (!job?.id) return;
          try {
            const result = await callTool("runtime_job", {
              action: "cancel",
              jobId: job.id,
              reason: "cancel from panel",
            });
            setJob(
              result.job || {
                ...job,
                status: "killed",
              },
            );
            setNotice("已请求取消安装");
          } catch (reason) {
            setError(errorText(reason));
          }
        };
        const submit = async () => {
          const target = version.trim();
          if (!target) {
            setError("请输入版本号或版本范围");
            return;
          }
          setBusy(true);
          setError("");
          setNotice("");
          setJob(null);
          activeJob.current?.abort();
          const controller = new AbortController();
          activeJob.current = controller;
          try {
            const started = await callTool(
              "runtime_install",
              {
                runtimeId,
                version: target,
                background: true,
              },
              { signal: controller.signal },
            );
            if (!mounted.current) return;
            if (!started?.jobId) throw new Error("后台任务未返回 jobId");
            setJob({
              id: started.jobId,
              status: "running",
              progress: "已排队",
            });
            const last = await waitForJob(callTool, started.jobId, controller.signal, (next) => {
              if (mounted.current && !controller.signal.aborted) setJob(next);
            });
            if (!mounted.current || controller.signal.aborted) return;
            if (last?.status === "completed")
              onDone(
                last.result || {
                  runtimeId,
                  version: last.result?.version || target,
                },
              );
            else if (last?.status === "failed") setError(jobOutcomeError(last, "安装失败"));
            else if (last?.status === "killed") setNotice("安装已取消");
            else if (last?.status === "interrupted") setError("上次安装被宿主重启中断，请重试");
            else setError("安装仍在后台运行，请稍后刷新或取消");
          } catch (reason) {
            if (!controller.signal.aborted && mounted.current) setError(errorText(reason));
          } finally {
            if (activeJob.current === controller) activeJob.current = null;
            if (mounted.current) setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: `安装 ${runtimeId}`,
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: busy,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                busy ? "安装中" : "安装",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "目标版本"),
            h("input", {
              className: "dsh-env-input",
              value: version,
              placeholder: "例如 24.11.0 或 ^24.0.0、24.x、lts",
              list: listId,
              disabled: busy,
              onChange: (event) => setVersion(event.target.value),
              autoFocus: true,
            }),
            h(
              "div",
              {
                className: "dsh-env-muted",
                style: { marginTop: "4px" },
              },
              "支持精确版本号或版本范围：24.x、>=20 <22、^20.0.0、~20.11.0、lts/latest/stable。",
            ),
            h(
              "label",
              {
                className: "dsh-env-muted",
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  marginTop: "6px",
                  cursor: "pointer",
                },
              },
              h("input", {
                type: "checkbox",
                checked: prerelease,
                disabled: busy,
                onChange: (event) => setPrerelease(Boolean(event.target.checked)),
              }),
              "包含预发布版本",
            ),
            h(
              "datalist",
              { id: listId },
              options.slice(0, 80).map((row) =>
                h(
                  "option",
                  {
                    key: row.version,
                    value: row.version,
                  },
                  row.display || row.version,
                ),
              ),
            ),
            options.length
              ? h(
                  "div",
                  { className: "dsh-env-chips dsh-env-install-candidates" },
                  options.slice(0, 12).map((row) =>
                    h(
                      "button",
                      {
                        key: row.version,
                        type: "button",
                        className:
                          "dsh-env-chip" + (version.trim() === row.version ? " active" : ""),
                        disabled: busy,
                        title: row.display || row.version,
                        onClick: () => setVersion(row.version),
                      },
                      row.version,
                      installVersionTags(row).map((tag) =>
                        h(
                          "span",
                          {
                            key: tag.label,
                            className: "dsh-env-chip-tag" + (tag.active ? " active" : ""),
                          },
                          tag.label,
                        ),
                      ),
                    ),
                  ),
                )
              : null,
          ),
          adapter
            ? h(
                "div",
                { className: "dsh-env-install-target" },
                h("div", { className: "dsh-env-customize-label" }, "安装位置"),
                externalMode
                  ? h(
                      React.Fragment,
                      null,
                      h(
                        "div",
                        null,
                        "外部管理器根：",
                        h(
                          "code",
                          {
                            className: "dsh-env-code",
                            title: adapterRoot || row?.root || "",
                          },
                          adapterRoot || "—",
                        ),
                      ),
                      h(
                        "div",
                        null,
                        "内置下载/回退根：",
                        h(
                          "code",
                          {
                            className: "dsh-env-code",
                            title: nativeRoot || "",
                          },
                          nativeRoot || "—",
                        ),
                        " / ",
                        targetLabel,
                      ),
                    )
                  : h(
                      "div",
                      null,
                      "内置安装根：",
                      h(
                        "code",
                        {
                          className: "dsh-env-code",
                          title: nativeRoot || "",
                        },
                        nativeRoot || "—",
                      ),
                      " / ",
                      targetLabel,
                    ),
                nativeInstalled.length
                  ? h(
                      "div",
                      { className: "dsh-env-muted" },
                      "内置根已有版本：" + nativeInstalled.join("、"),
                    )
                  : null,
              )
            : null,
          loading
            ? h(
                "div",
                {
                  className: "dsh-env-banner info",
                  style: { marginTop: "8px" },
                },
                h("span", { className: "dsh-env-spin" }),
                "正在读取版本索引…",
              )
            : null,
          loadError
            ? h(
                "div",
                {
                  className: "dsh-env-banner dsh-env-banner-row",
                  style: { marginTop: "8px" },
                },
                h("span", null, "读取版本列表失败：", loadError),
                h(
                  "div",
                  { className: "dsh-env-banner-actions" },
                  h(
                    "button",
                    {
                      className: "dsh-env-link",
                      disabled: busy,
                      onClick: () => setReloadKey((value) => value + 1),
                    },
                    "重试",
                  ),
                ),
              )
            : null,
          warning
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "8px" },
                },
                "版本索引提示：",
                warning,
              )
            : null,
          notice
            ? h(
                "div",
                {
                  className: "dsh-env-banner info",
                  style: { marginTop: "8px" },
                },
                notice,
              )
            : null,
          job
            ? h(
                "div",
                {
                  className: "dsh-env-banner info",
                  style: { marginTop: "8px" },
                },
                job.status === "running" ? "后台安装中" : "后台任务",
                h("span", { style: { marginLeft: "6px" } }, job.progress || job.status),
                job.status === "running"
                  ? h(
                      "button",
                      {
                        className: "dsh-env-btn ghost danger",
                        style: { marginLeft: "10px" },
                        onClick: cancelJob,
                      },
                      "取消安装",
                    )
                  : null,
              )
            : null,
          !loading && !loadError
            ? h(
                "div",
                {
                  className: "dsh-env-muted",
                  style: { marginTop: "8px" },
                },
                "可用远端候选：",
                String(options.length),
                options.length
                  ? h(
                      "button",
                      {
                        className: "dsh-env-link",
                        style: { marginLeft: "6px" },
                        disabled: busy,
                        onClick: () => setVersion(options[0].version),
                      },
                      "使用最新可用版本",
                    )
                  : null,
              )
            : null,
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginTop: "8px" },
            },
            externalMode
              ? "当前由外部管理器接管安装；失败时自动回退内置下载，不会修改管理器全局默认版本。默认只列稳定版本。"
              : "当前使用内置安装方式；不会修改外部管理器全局默认版本。默认只列稳定版本。",
          ),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      return InstallModal;
    }
    // src/client/components/runtime-lock-modal.ts
    function createLockModal(ui) {
      const { React, h, useState, callTool, Modal } = ui;
      function LockModal(props) {
        const { runtimeId, versions, locked, onClose, onDone } = props;
        const [version, setVersion] = useState(locked || versions[0] || "");
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const run = async (next) => {
          setBusy(true);
          setError("");
          try {
            await callTool("runtime_lock", {
              runtimeId,
              version: next,
            });
            onDone(next ? `已锁定 ${runtimeId} ${next}` : `已解除 ${runtimeId} 的锁定`);
          } catch (reason) {
            setError(errorText(reason));
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: `版本锁定 · ${runtimeId}`,
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              locked
                ? h(
                    "button",
                    {
                      className: "dsh-env-btn danger",
                      onClick: () => run(null),
                      disabled: busy,
                    },
                    busy ? h("span", { className: "dsh-env-spin" }) : null,
                    "解除锁定",
                  )
                : null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: () => run(version),
                  disabled: busy || !version,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                locked ? "更新锁定" : "锁定版本",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "锁定到已安装版本"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: version,
                onChange: (event) => setVersion(event.target.value),
              },
              versions.map((item) =>
                h(
                  "option",
                  {
                    key: item,
                    value: item,
                  },
                  item,
                ),
              ),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-muted" },
            "锁定后 runtime_use 切到其他版本会被拒绝，删除锁定版本也会被拒绝；需要 force 或先解锁。",
          ),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      return LockModal;
    }
    // src/client/runtime-use.ts
    /**
     * Payload for a user-confirmed runtime switch.
     *
     * `runtime_use` defaults to a dry run for agent callers. A click on a confirmed
     * version button is an explicit write, so the panel must opt out of that
     * default; keeping the arguments here prevents the two call sites drifting.
     */
    function runtimeUseArgs(runtimeId, version, scope, force = false) {
      return {
        runtimeId,
        version,
        scope,
        force: force === true,
        dryRun: false,
      };
    }
    // src/client/components/runtime-use-modal.ts
    function createUseModal(ui) {
      const { React, h, useEffect, useState, callTool, Modal, scopeLabelOf, t } = ui;
      function UseModal(props) {
        const {
          runtimeId,
          versions,
          scope,
          scopeLabel: scopeLabelProp,
          locked,
          initial,
          active,
          envKey,
          defaultEnvKey,
          envKeyOverride,
          builtinVersions,
          root,
          onClose,
          onDone,
        } = props;
        const list = Array.isArray(versions) ? versions : [];
        const builtin = Array.isArray(builtinVersions) ? builtinVersions : [];
        const [version, setVersion] = useState(list.includes(initial) ? initial : list[0] || "");
        const [query, setQuery] = useState("");
        const [confirm, setConfirm] = useState(false);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const needsForce = Boolean(locked) && version !== locked;
        const scopeKind = String(scope || "").split(":", 1)[0];
        const scopeLabel = scopeLabelProp || scopeLabelOf(scope);
        const needle = query.trim().toLowerCase();
        const shown = needle ? list.filter((item) => item.toLowerCase().includes(needle)) : list;
        const targetText = version
          ? scopeKind === "sys"
            ? t("runtimes.confirm.sys", {
                envKey: envKey || "HOME",
                version,
              })
            : scopeKind === "user"
              ? t("runtimes.confirm.user", {
                  envKey: envKey || "HOME",
                  version,
                })
              : t("runtimes.confirm.scope", {
                  scope,
                  envKey: envKey || "HOME",
                  version,
                })
          : "";
        useEffect(() => {
          setConfirm(false);
        }, [version]);
        const submit = async () => {
          if (needsForce && !confirm) {
            setError("该运行时已锁定，请勾选覆盖确认");
            return;
          }
          setBusy(true);
          setError("");
          try {
            await callTool("runtime_use", runtimeUseArgs(runtimeId, version, scope, needsForce));
            onDone(`已将 ${scope} 切换到 ${runtimeId} ${version}`);
          } catch (reason) {
            setError(errorText(reason));
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: `使用 ${runtimeId}`,
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: busy || !version || (needsForce && !confirm),
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "应用",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-use-summary" },
            h(
              "div",
              { className: "dsh-env-use-summary-row" },
              h("span", { className: "dsh-env-use-summary-label" }, "目标作用域"),
              h(
                "span",
                { className: "dsh-env-use-summary-value" },
                scopeLabel,
                scopeLabel !== scope ? ` · ${scope}` : "",
              ),
            ),
            h(
              "div",
              { className: "dsh-env-use-summary-row" },
              h("span", { className: "dsh-env-use-summary-label" }, "Home 变量"),
              h(
                "span",
                { className: "dsh-env-use-summary-value" },
                h("code", { className: "dsh-env-code" }, envKey || "—"),
                envKeyOverride && defaultEnvKey
                  ? t("runtimes.envOverrideDefault", { envKey: defaultEnvKey })
                  : "",
              ),
            ),
            active || locked
              ? h(
                  "div",
                  { className: "dsh-env-use-summary-row" },
                  h("span", { className: "dsh-env-use-summary-label" }, "当前状态"),
                  h(
                    "span",
                    { className: "dsh-env-use-summary-value" },
                    active ? t("runtimes.activeVersionValue", { version: active }) : "尚未激活",
                    locked ? t("runtimes.lockedStatus", { version: locked }) : "",
                  ),
                )
              : null,
            root
              ? h(
                  "div",
                  { className: "dsh-env-use-summary-row" },
                  h("span", { className: "dsh-env-use-summary-label" }, "安装根"),
                  h(
                    "code",
                    {
                      className: "dsh-env-code dsh-env-use-summary-path",
                      title: root,
                    },
                    root,
                  ),
                )
              : null,
          ),
          list.length > 6
            ? h(
                "div",
                {
                  className: "dsh-env-field",
                  style: { marginTop: "10px" },
                },
                h("label", null, "筛选版本"),
                h("input", {
                  className: "dsh-env-input",
                  value: query,
                  placeholder: t("runtimes.filterInstalled", { count: list.length }),
                  "aria-label": "筛选已安装版本",
                  onChange: (event) => setQuery(event.target.value),
                }),
              )
            : null,
          h(
            "div",
            {
              className: "dsh-env-field",
              style: { marginTop: "10px" },
            },
            h("label", null, t("runtimes.chooseInstalled", { count: list.length })),
            list.length
              ? h(
                  "div",
                  {
                    className: "dsh-env-use-options",
                    role: "radiogroup",
                    "aria-label": "已安装版本",
                  },
                  shown.length
                    ? shown.map((item) =>
                        h(
                          "button",
                          {
                            key: item,
                            type: "button",
                            role: "radio",
                            "aria-checked": item === version,
                            className: "dsh-env-use-option" + (item === version ? " selected" : ""),
                            onClick: () => setVersion(item),
                          },
                          h("span", {
                            className: "dsh-env-radio-dot",
                            "aria-hidden": true,
                          }),
                          h("span", { className: "dsh-env-use-option-version" }, item),
                          active === item
                            ? h("span", { className: "dsh-env-chip-tag active" }, "当前")
                            : null,
                          builtin.includes(item)
                            ? h("span", { className: "dsh-env-chip-tag" }, "内置")
                            : null,
                          locked === item
                            ? h("span", { className: "dsh-env-chip-tag" }, "锁定")
                            : null,
                        ),
                      )
                    : h("div", { className: "dsh-env-muted" }, "没有匹配的版本。"),
                )
              : h("div", { className: "dsh-env-muted" }, "尚未安装任何版本，请先安装。"),
          ),
          targetText
            ? h(
                "div",
                {
                  className: "dsh-env-banner info",
                  style: { marginTop: "10px" },
                },
                targetText,
              )
            : null,
          locked
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "8px" },
                },
                `该运行时已锁定到 ${locked}；切换到其他版本需要显式覆盖。`,
              )
            : null,
          needsForce
            ? h(
                "label",
                {
                  className: "dsh-env-check",
                  style: { marginTop: "8px" },
                },
                h("input", {
                  type: "checkbox",
                  checked: confirm,
                  onChange: (event) => setConfirm(event.target.checked),
                }),
                "我已确认覆盖版本锁定",
              )
            : null,
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginTop: "8px" },
            },
            "只修改目标作用域的 PATH 与运行时 home，不改管理器默认值。",
          ),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      return UseModal;
    }
    // src/client/components/runtime-actions.ts
    function createRuntimeActions(ui) {
      return {
        InstallModal: createInstallModal(ui),
        UseModal: createUseModal(ui),
        LockModal: createLockModal(ui),
      };
    }
    // src/client/components/runtime-add-modal.ts
    function createRuntimeAddModal(ui) {
      const { React, h, useState, callTool, Modal } = ui;
      function RuntimeAddModal(props) {
        const { initial, onClose, onDone } = props;
        const [form, setForm] = useState(() => ({
          runtimeId: initial?.id || "",
          displayName: initial?.displayName || "",
          envKey: initial?.envKey || "",
          root: initial?.root || "",
          installRoots: (initial?.installRoots || []).join("\n"),
          exe: initial?.exe || "",
          binSubdir: initial?.binSubdir ?? "bin",
          adapter: initial?.adapter || "",
          versionArgs: (initial?.versionArgs || ["--version"]).join(", "),
          env: (initial?.env || []).map((row) => `${row.key}=${row.value}`).join("\n"),
          pathTemplate: initial?.pathTemplate || "",
          pathSegments: (initial?.pathSegments || []).join("\n"),
          pathPriority: initial?.pathPriority ?? 0,
          launchers: (initial?.launchers || [])
            .map((row) => `${row.name}=${row.script}`)
            .join("\n"),
          probeHidden: initial?.probeHidden !== false,
          probeUnknown: initial?.probeUnknown === true,
        }));
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const field = (key) => ({
          className: "dsh-env-input",
          value: form[key],
          onChange: (event) =>
            setForm((current) => ({
              ...current,
              [key]: event.target.value,
            })),
        });
        const submit = async () => {
          if (
            ["runtimeId", "displayName", "envKey", "root", "exe"].some(
              (key) => !String(form[key]).trim(),
            )
          ) {
            setError("运行时 id、显示名、home 变量、根目录与可执行文件都不能为空");
            return;
          }
          setBusy(true);
          setError("");
          try {
            const env = String(form.env)
              .split(/\n+/u)
              .map((row) => row.trim())
              .filter(Boolean)
              .map((row) => {
                const index = row.indexOf("=");
                if (index <= 0) throw new Error(`附加环境变量格式应为 KEY=VALUE：${row}`);
                return {
                  key: row.slice(0, index).trim(),
                  value: row.slice(index + 1).trim(),
                };
              });
            const pathPriority = Number(String(form.pathPriority || "0").trim());
            if (!Number.isInteger(pathPriority) || pathPriority < 0)
              throw new Error("PATH 优先级必须是非负整数");
            const launchers = String(form.launchers)
              .split(/\n+/u)
              .map((row) => row.trim())
              .filter(Boolean)
              .map((row) => {
                const index = row.indexOf("=");
                if (index <= 0) throw new Error(`命令入口格式应为 名称=脚本：${row}`);
                return {
                  name: row.slice(0, index).trim(),
                  script: row.slice(index + 1).trim(),
                };
              });
            await callTool("runtime_add", {
              runtimeId: form.runtimeId.trim(),
              displayName: form.displayName.trim(),
              envKey: form.envKey.trim(),
              root: form.root.trim(),
              installRoots: String(form.installRoots)
                .split(/\n+/u)
                .map((row) => row.trim())
                .filter(Boolean),
              exe: form.exe.trim(),
              binSubdir: form.binSubdir.trim(),
              adapter: form.adapter.trim() || void 0,
              versionArgs: form.versionArgs
                .split(/[\n,]+/u)
                .map((row) => row.trim())
                .filter(Boolean),
              env,
              pathTemplate: form.pathTemplate.trim() || void 0,
              pathSegments: form.pathSegments
                .split(/[\n,]+/u)
                .map((row) => row.trim())
                .filter(Boolean),
              pathPriority,
              launchers,
              probeHidden: form.probeHidden,
              probeUnknown: form.probeUnknown,
              sources: initial
                ? (initial.sources || [])
                    .filter((row) => row.builtin)
                    .map(({ id, kind, url, format }) => ({
                      id,
                      kind,
                      url,
                      format,
                    }))
                : [],
            });
            onDone(`${initial ? "已更新" : "已注册"}自定义运行时 ${form["runtimeId"].trim()}`);
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: initial ? `编辑自定义运行时 ${initial.id}` : "新增自定义运行时",
            onClose,
            dismissible: !busy,
            wide: true,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: busy,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "保存",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-muted" },
            initial
              ? "id 不可改；保存会用新字段覆盖该自定义族，已安装版本与锁不受影响。"
              : "不改插件代码即可登记一个新族；同 id 再次保存会覆盖。PATH 模板留空时使用 home 变量引用。",
          ),
          h(
            "div",
            {
              className: "dsh-env-customize-label",
              style: { marginTop: "10px" },
            },
            "基础信息",
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "运行时 id"),
            h("input", {
              ...field("runtimeId"),
              placeholder: initial ? void 0 : "例如 my-sdk",
              disabled: Boolean(initial),
              readOnly: Boolean(initial),
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "显示名"),
            h("input", {
              ...field("displayName"),
              placeholder: "例如 My SDK",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "Home 变量"),
            h("input", {
              ...field("envKey"),
              placeholder: "MY_SDK_HOME",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "安装根目录"),
            h("input", {
              ...field("root"),
              placeholder: "D:\\SDK 或 ~/sdk",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "附加安装根（每行一个）"),
            h("textarea", {
              ...field("installRoots"),
              rows: 2,
              placeholder: "D:\\Vendor\\SDK\n/opt/sdk",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "附加环境变量（每行 KEY=VALUE）"),
            h("textarea", {
              ...field("env"),
              rows: 2,
              placeholder: "SDK_ROOT={home}\nSDK_MODE={version}",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "可执行文件（相对版本根）"),
            h("input", {
              ...field("exe"),
              placeholder: "bin\\mytool.exe",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "可执行子目录"),
            h("input", {
              ...field("binSubdir"),
              placeholder: "bin；根目录直接放可执行文件时留空",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "适配器（可选）"),
            h(
              "select",
              { ...field("adapter") },
              Array.from(
                /* @__PURE__ */ new Set([
                  "",
                  "auto",
                  "native",
                  "nvm",
                  "fnm",
                  "volta",
                  "sdkman",
                  "pyenv",
                  "pyenv-win",
                  "gvm",
                  "rustup",
                  form.adapter || "",
                ]),
              ).map((value) =>
                h(
                  "option",
                  {
                    key: value || "default",
                    value,
                  },
                  value === "" ? "跟随默认（auto）" : value,
                ),
              ),
            ),
            h(
              "div",
              { className: "dsh-env-muted" },
              "自定义族通常使用 native 内置下载；已接入外部管理器的族可选择对应适配器。",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "版本参数"),
            h("input", {
              ...field("versionArgs"),
              placeholder: "--version",
            }),
          ),
          h(
            "div",
            {
              className: "dsh-env-customize-label",
              style: { marginTop: "12px" },
            },
            "PATH 与命令",
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "PATH 模板（可选）"),
            h("input", {
              ...field("pathTemplate"),
              placeholder: "{env}/{bin}",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "PATH 多段（每行一段，可选）"),
            h("textarea", {
              ...field("pathSegments"),
              rows: 3,
              placeholder: "{env}/{bin}\n{env:OTHER_HOME}/{bin}",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "PATH 优先级（可选）"),
            h("input", {
              ...field("pathPriority"),
              type: "number",
              min: 0,
              placeholder: "0；包管理器可设 100 以排在 Node 前面",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "命令入口（每行 名称=脚本，可选）"),
            h("textarea", {
              ...field("launchers"),
              rows: 2,
              placeholder: "npm=bin/npm-cli.js\nnpx=bin/npx-cli.js",
            }),
          ),
          h(
            "div",
            {
              className: "dsh-env-customize-label",
              style: { marginTop: "12px" },
            },
            "探测选项",
          ),
          h(
            "label",
            { className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: form.probeHidden,
              onChange: (event) =>
                setForm((current) => ({
                  ...current,
                  probeHidden: event.target.checked,
                })),
            }),
            "探测版本时隐藏控制台窗口",
          ),
          h(
            "label",
            { className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: form.probeUnknown,
              onChange: (event) =>
                setForm((current) => ({
                  ...current,
                  probeUnknown: event.target.checked,
                })),
            }),
            "目录名不是完整 semver 时探测可执行文件（较慢）",
          ),
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
        );
      }
      return RuntimeAddModal;
    }
    // src/client/text-more.ts
    /** Additional sentence-level patterns for dynamic UI text. */
    var TEXT_EXTRA = {
      "导入会生成一份变更计划，确认后才写入；值不会被 shell 执行，${VAR} 保持字面量。":
        "Import builds a change plan and writes only after confirmation; values are never executed by the shell, and ${VAR} stays literal.",
      审计轨迹: "Audit trail",
      全部作用域: "All scopes",
      当前作用域: "Current scope",
      下载: "Download",
      "下载 JSON": "Download JSON",
      "下载 CSV": "Download CSV",
      时间: "Time",
      操作: "Operation",
      作用域: "Scope",
      变更: "Changes",
      操作人: "Actor",
      全部操作: "All operations",
      应用: "Apply",
      回滚: "Rollback",
      外部写入: "External write",
      读取密钥: "Secret reveal",
      操作筛选: "Filter by operation",
      "每条记录包含作用域、revision、操作人、触碰的键与掩码 diff；读取明文密钥只记录键名，密钥值不会写入审计文件。":
        "Each row carries the scope, revision, actor, touched keys and a masked diff; a clear-text reveal records key names only, never values.",
      "还没有审计记录。应用一次变更后会出现在这里。":
        "No audit records yet. Apply a change and it appears here.",
      审计范围: "Audit scope",
      刷新: "Refresh",
      "改用用户作用域（无需管理员）": "Use user scope (no administrator)",
      "开启后 sys 作用域可写；重启 DSH 自动恢复关闭。仅面板可开启，Agent 工具无此入口。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）。":
        "When enabled, the sys scope becomes writable; restarting DSH resets it to off. Only the panel can enable it; Agent tools have no entry. Without administrator rights, use the user scope to write the current-user environment (HKCU).",
      "默认关闭，仅由人手动开启；当前未提权，可在提示中复制管理员重启命令。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）与用户 PATH。":
        "Off by default and only enabled manually by a person; not elevated now, so copy the administrator relaunch command from the prompt. Without administrator rights, use the user scope to write the current-user environment (HKCU) and user PATH.",
      "默认关闭，仅由人手动开启；需要管理员权限，请手动以管理员身份重启 DSH。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）与用户 PATH。":
        "Off by default and only enabled manually by a person; administrator rights are required, so relaunch DSH as administrator manually. Without administrator rights, use the user scope to write the current-user environment (HKCU) and user PATH.",
      机器级写入不可用: "Machine-wide writes unavailable",
      "无需管理员权限：切换到用户作用域，写入当前用户环境（HKCU）与用户 PATH":
        "No administrator rights needed: switch to user scope to write the current-user environment (HKCU) and user PATH",
      "无需管理员权限：关闭本提示后点击「改用用户作用域（无需管理员）」，即可在当前用户环境（HKCU）新增、修改或切换变量，并在 user 作用域切换运行时（项目 / 会话 / Profile / DSH 全局作用域也无需管理员）。":
        "No administrator rights needed: close this notice and click “Use user scope (no administrator)” to add, edit or switch variables in the current-user environment (HKCU) and switch runtimes in the user scope (project / session / Profile / DSH global scopes also need no administrator).",
      目标作用域: "Target scope",
      当前状态: "Current status",
      筛选版本: "Filter versions",
      筛选已安装版本: "Filter installed versions",
      已安装版本: "Installed versions",
      "尚未安装任何版本，请先安装。": "No versions are installed yet; install one first.",
      "更改 Home 变量后，请重新切换一次版本以按新变量名写入环境变量与 PATH；旧变量不会自动删除，旧默认 DSH_*_HOME 路径段会在重新激活时自动清理。":
        "After changing the Home variable, switch the version once more to write environment variables and PATH under the new name; old variables are not deleted automatically, and legacy default DSH_*_HOME PATH entries are cleaned up on reactivation.",
      用户环境: "User environment",
      "运行时安装根默认位于用户目录；project / session / profile / dshGlobal / user 作用域均无需管理员权限。仅 sys 作用域写入 HKLM 需要管理员权限与机器级写入开关。":
        "Runtime install roots default to the user directory; project / session / profile / dshGlobal / user scopes all need no administrator rights. Only the sys scope writes HKLM and requires administrator rights plus the machine-wide write toggle.",
      安装与切换无需管理员权限: "Installation and switching need no administrator rights",
      "当前切换目标为系统作用域（sys）：写入 HKLM 需要管理员权限并开启机器级写入。无需管理员权限时，可改用用户作用域（仅当前用户）或项目 / 会话 / Profile / DSH 全局作用域。":
        "The target is the system scope (sys): writing HKLM requires administrator rights and machine-wide writes enabled. Without administrator rights, switch to the user scope (current user only) or project / session / Profile / DSH global scopes.",
      "用户作用域写入当前用户环境（HKCU）与用户 PATH，无需管理员权限。":
        "User scope writes the current-user environment (HKCU) and user PATH; no administrator rights required.",
      "运行时 ID": "Runtime ID",
      根: "Root",
      回退: "Fallback",
      "激活时写入的 Home 环境变量": "Home environment variable written on activation",
      激活时同时写入的附加变量: "Additional variables written on activation",
      附加: "Extra",
      安装后生成的命令入口: "Command entry generated after installation",
      命令: "Command",
      "受管 PATH 顺序权重": "Managed PATH priority weight",
      "PATH 优先": "PATH priority",
      远端版本索引源数量: "Number of remote version index sources",
      版本源: "Version sources",
      无远端: "None",
      当前版本: "Current version",
      选择并切换版本: "Choose and switch version",
      请先安装版本: "Install a version first",
      点击版本可直接切换: "Click a version to switch directly",
      "已锁定版本，点击使用此版本": "Version locked; click to use this version",
      点击使用此版本: "Click to use this version",
      尚未安装任何版本: "No versions installed yet",
      安装版本: "Install version",
      "无需管理员权限：写入当前用户环境（HKCU）与用户 PATH":
        "No administrator rights needed: writes the current-user environment (HKCU) and user PATH",
    };
    var TEXT_MORE_PATTERNS = [
      [/^同 (.+) 段$/u, "Shared with $1"],
      [/^(.+) 已安装$/u, "$1 installed"],
      [/^(.+) 已最新$/u, "$1 up to date"],
      [/^(.+) 可安装$/u, "$1 available"],
      [/^(.+) 可更新$/u, "$1 updatable"],
      [/^(.+) 检查失败$/u, "$1 checks failed"],
      [/^(.+) 版本源$/u, "$1 version sources"],
      [/^(.+) 版本$/u, "$1 version"],
      [/^(.+) 错误$/u, "$1 errors"],
      [/^(.+) 警告$/u, "$1 warnings"],
      [/^可安装 (.+)$/u, "Install $1"],
      [/^编辑自定义运行时 (.+)$/u, "Edit custom runtime $1"],
      [/^编辑用户源 (.+)$/u, "Edit user source $1"],
      [/^已删除版本源 (.+)$/u, "Deleted version source $1"],
      [/^已保存版本源 (.+)$/u, "Saved version source $1"],
      [/^已更新版本源 (.+)$/u, "Updated version source $1"],
      [/^归档 (.+)$/u, "Archive $1"],
      [/^索引清单 (.+)$/u, "Index manifest $1"],
      [/^索引 (.+)$/u, "Index $1"],
      [/^命中 (\d+) 个运行时$/u, "$1 runtime matches"],
      [/^切换到 (.+) (.+)$/u, "Switch to $1 $2"],
      [/^缺失 (.+)$/u, "Missing $1"],
      [/^使用 (.+)$/u, "Use $1"],
      [/^锁定 (.+)$/u, "Lock $1"],
      [/^已安装 (.+)$/u, "Installed $1"],
      [/^已锁定 (.+)$/u, "Locked $1"],
      [/^已导出 (\d+) 个用户源$/u, "Exported $1 user sources"],
      [/^已导入 (\d+) 个源$/u, "Imported $1 sources"],
      [/^已读取 (.+)$/u, "Read $1"],
      [/^已复制 (\d+) 段探测 PATH$/u, "Copied $1 probed PATH segments"],
      [/^已复制 (.+)$/u, "Copied $1"],
      [/^已删除 (.+)$/u, "Deleted $1"],
      [/^已移除 (.+)$/u, "Removed $1"],
      [/^已注销 (.+)$/u, "Unregistered $1"],
      [/^已选择 (\d+) 个运行环境$/u, "Selected $1 runtimes"],
      [/^已下载 (\d+) 条审计记录（CSV）$/u, "Downloaded $1 audit records (CSV)"],
      [/^已下载 (\d+) 条审计记录$/u, "Downloaded $1 audit records"],
      [/^重复 (.+)$/u, "Duplicate $1"],
      [/^注销 (.+)$/u, "Unregister $1"],
      [/^导入 (\d+) 个变量到 (.+)$/u, "Import $1 variables into $2"],
      [/^(\d+) 个已安装版本 · (\d+) 个未选$/u, "$1 installed versions · $2 unselected"],
      [/^(\d+) 个已安装版本(.*)$/u, "$1 installed versions$2"],
      [/^共 (\d+) 段$/u, "$1 segments total"],
      [
        /^将 (.+) 的明文存入宿主凭据库，并在 (.+) 原位替换为引用。插件状态、审计与快照之后只保留 refId。$/u,
        "Store the plaintext of $1 in the host credential vault and replace it in place at $2 with a reference. Plugin state, audit, and snapshots keep only the refId.",
      ],
      [
        /^将 (.+) 回滚到 revision (.+)（(.+) 个键）。该操作会生成新的 revision。$/u,
        "Roll back $1 to revision $2 ($3 keys). This creates a new revision.",
      ],
      [
        /^将把 (.+) 放到 (.+) 作用域 PATH 的首位，并写入对应的 home 变量。写入后会读回校验并运行一次版本检查，失败会自动回滚到操作前的快照。$/u,
        "Put $1 first in the $2 scope PATH and write its home variable. The write is read back, a version check runs, and any failure rolls back to the pre-operation snapshot.",
      ],
      [
        /^将在 (.+) 写入 mask\((.+)\)，使下层同名变量（来自 (.+)）不再生效。更上层仍可重新定义。$/u,
        "Write mask($2) at $1 so lower variables of the same name (from $3) no longer apply. Higher layers may still redefine them.",
      ],
      [/^，(\d+) 个失败$/u, ", $1 failed"],
      [/^· 快照 (.+)$/u, "· snapshot $1"],
      [/^(\d+) \/ (\d+) 个运行时族$/u, "$1 / $2 runtime families"],
      [/^(.+) → (.+)（点击查看）$/u, "$1 → $2 (click to view)"],
      [/^(.+)（点击检查版本源）$/u, "$1 (click to check version sources)"],
      [
        /^(.+) 已锁定到 (.+)。切换将显式覆盖锁定，请确认。$/u,
        "$1 is locked to $2. Switching overrides the lock explicitly; confirm.",
      ],
      [/^(.+)版本源 (.+)$/u, "$1 version sources $2"],
      [/^(.+)变量$/u, "$1 variables"],
      [/^(.+)自定义运行时 (.+)$/u, "$1 custom runtime $2"],
      [/^把 (.+) 切到此目录$/u, "Switch $1 to this directory"],
      [/^版本（可用 (\d+) 个远端候选）$/u, "Version ($1 remote candidates available)"],
      [/^被遮蔽 (.+)$/u, "Shadowed $1"],
      [/^编辑用户源 (.+)$/u, "Edit user source $1"],
      [/^冲突 (.+)$/u, "Conflict $1"],
      [/^当前生效 (.+)$/u, "Active $1"],
      [/^导入 \.env → (.+)$/u, "Import .env → $1"],
      [
        /^读取来源（可手动勾选）· 写入作用域 (.+)$/u,
        "Read sources (select manually) · write scope $1",
      ],
      [
        /^该运行时已锁定到 (.+)；切换到其他版本需要显式覆盖。$/u,
        "This runtime is locked to $1; switching to another version requires an explicit override.",
      ],
      [
        /^该族仍有 (\d+) 个已安装版本，注销只从插件账本移除，不会删除磁盘文件；确认继续？$/u,
        "This family still has $1 installed versions. Unregistering only removes it from the plugin ledger and does not delete files. Continue?",
      ],
      [/^更新检查 (.+)：$/u, "Update check $1:"],
      [/^环境面板渲染失败：(.+)$/u, "Environment panel render failed: $1"],
      [/^检测到 (.+)$/u, "Detected $1"],
      [
        /^检查完成：(\d+) 个可更新，(\d+) 个可安装，(\d+) 个已最新$/u,
        "Check complete: $1 updatable, $2 available, $3 up to date",
      ],
      [
        /^将 (.+) 的 PATH 与 (.+) 指向 (.+)；user 作用域会同步到操作系统。$/u,
        "Point $1's PATH and $2 to $3; the user scope syncs to the OS.",
      ],
      [
        /^将从 (.+) 删除 (.+)，先生成计划再确认应用。$/u,
        "Delete $2 from $1; review the plan before applying.",
      ],
      [
        /^将删除已安装版本 (.+)。当前激活版本与锁定版本不会被删除；已写入其他作用域 PATH 的引用需要单独切换。$/u,
        "Delete installed version $1. The active and locked versions are kept; PATH references in other scopes need separate switching.",
      ],
      [
        /^将在本次会话中显示 (.+) 的明文。请确认当前屏幕环境可信。$/u,
        "Show the plaintext of $1 in this session. Confirm the screen environment is trusted.",
      ],
      [
        /^接口返回了非 JSON 内容（HTTP (.+)）$/u,
        "The endpoint returned non-JSON content (HTTP $1)",
      ],
      [
        /^接口返回了非对象内容（HTTP (.+)）$/u,
        "The endpoint returned a non-object value (HTTP $1)",
      ],
      [/^来源 · (.+)$/u, "Sources · $1"],
      [/^命中 (\d+) 个运行时$/u, "$1 runtime matches"],
      [/^目标作用域：(.+)$/u, "Target scope: $1"],
      [/^请求失败（HTTP (.+)）$/u, "Request failed (HTTP $1)"],
      [/^失败：(.+)$/u, "Failed: $1"],
      [/^使用 (.+) (.+)$/u, "Use $1 $2"],
      [/^探测来源已更新：(.+)$/u, "Probed sources updated: $1"],
      [/^跳过内置 id：(.+)$/u, "Skip built-in id: $1"],
      [
        /^已定位到 (.+)；清空筛选可查看全部版本。$/u,
        "Located $1; clear the filter to see all versions.",
      ],
      [/^已激活 (.+)（(.+)）$/u, "Activated $1 ($2)"],
      [/^已加入手动目录 (.+)$/u, "Added manual directory $1"],
      [/^已将 (.+) 切换到 (.+) (.+)$/u, "Switched $1 to $2 $3"],
      [/^已解除 (.+) 的锁定$/u, "Unlocked $1"],
      [/^已切到 (.+) (.+)(.*)$/u, "Switched to $1 $2$3"],
      [/^已下载 (.+) 文件$/u, "Downloaded $1 files"],
      [
        /^正在编辑 (.+)；修改后保存会覆盖该用户源。$/u,
        "Editing $1; saving overwrites this user source.",
      ],
      [/^转入 Vault · (.+)$/u, "Moved to Vault · $1"],
      [/^最近探测 (.+)$/u, "Last probed $1"],
      [/^JSON 解析失败：(.+)$/u, "JSON parse failed: $1"],
      [/^当前筛选下没有审计记录（(.+)）$/u, "No audit records match this filter ($1)"],
      [/^(\d+) \/ (\d+) 条$/u, "$1 / $2 entries"],
      [
        /^仅显示最近 (\d+) 条，共 (\d+) 条；导出可获取全部$/u,
        "Showing the latest $1 of $2 entries; export to get all",
      ],
      [/^(.+) · 快照 (.+)$/u, "$1 · snapshot $2"],
      [/^更新 (.+)$/u, "Update $1"],
      [
        /^将安装 (.+)（已安装则直接切换），并把 (.+) 切换到该版本。当前 (.+) 会保留，可随时切回；写入后仍按版本探测校验，失败自动回滚。$/u,
        "Install $1 (switch directly if already installed) and switch $2 to that version. The current $3 is kept so you can switch back at any time; after writing, the version probe verifies it and rolls back automatically on failure.",
      ],
      [/^未更新 (.+)：(.+)$/u, "Did not update $1: $2"],
      [
        /^(.+) → (.+)（同主版本；点击更新并切换）$/u,
        "$1 → $2 (same major; click to update and switch)",
      ],
      [/^(.+) → (.+)（跨主版本；点击查看）$/u, "$1 → $2 (major upgrade; click to view)"],
      [
        /^另有 (\d+) 个手动添加的项目变量保持不变。$/u,
        "$1 manually added project variables remain unchanged.",
      ],
      [/^未在 (.+) 找到 \.dshenv\.toml$/u, ".dshenv.toml not found in $1"],
      [
        /^未在 (.+) 找到 \.dshenv\.toml，请先添加项目标记文件$/u,
        ".dshenv.toml not found in $1; add the project marker file first",
      ],
      [/^(.+) 个已安装$/u, "$1 installed"],
      [
        /^附加环境变量格式应为 KEY=VALUE：(.+)$/u,
        "Additional environment variables must use KEY=VALUE: $1",
      ],
      [/^命令入口格式应为 名称=脚本：(.+)$/u, "Command entries must use name=script: $1"],
      [/^已应用 (\d+) 个，跳过 (\d+) 个。$/u, "Applied $1, skipped $2."],
      [/^选择 (.+)$/u, "Select $1"],
      [/^已写入 (.+)$/u, "Wrote $1"],
      [
        /^预览完成：(\d+) 个运行时；尚未写入文件。$/u,
        "Preview complete: $1 runtimes; no file written yet.",
      ],
      [
        /^预览完成：可应用 (\d+) 个，尚未执行。$/u,
        "Preview complete: $1 can be applied; nothing executed yet.",
      ],
      [/^(.+)公钥（可选）$/u, "$1 public key (optional)"],
      [/^(.+)附加公钥（轮换，可选）$/u, "$1 additional keys (rotation, optional)"],
      [/^(.+)地址模板（可选）$/u, "$1 URL template (optional)"],
      [/^(.+)阈值（M-of-N，1-8，默认 1）$/u, "$1 threshold (M-of-N, 1-8, default 1)"],
      [/^(.+)吊销列表（密钥 id，逗号分隔）$/u, "$1 revocation list (key ids, comma-separated)"],
      [/^(.+): 不支持的格式 (.+)$/u, "$1: unsupported format $2"],
      [/^(\d+)\/(\d+) 可见$/u, "$1/$2 visible"],
      [/^(\d+) 可用$/u, "$1 available"],
      [/^仅显示前 (\d+) 个，共 (\d+) 个$/u, "Showing the first $1 of $2"],
      [/^激活 (.+)$/u, "Activate $1"],
      [/^状态不可用：(.+)$/u, "Status unavailable: $1"],
      [/^扫描失败：部分系统域不可读$/u, "Scan failed: some system domains are unreadable"],
      [/^扫描失败：(.+)$/u, "Scan failed: $1"],
      [/^(\d+) 个域不可读 · 已读取 (\d+) 项$/u, "$1 domains unreadable · $2 entries read"],
      [/^缓存于 较早时间，正在刷新…$/u, "Cached earlier; refreshing…"],
      [/^缓存于 (.+)，正在刷新…$/u, "Cached at $1; refreshing…"],
      [/^(\d+) 项 · 已扫描$/u, "$1 entries · scanned"],
      [/^(\d+) 项 · (.+)$/u, "$1 entries · $2"],
      [/^导入到 (.+)$/u, "Import into $1"],
      [/^新增到 (.+)$/u, "Add to $1"],
      [
        /^已显示 (\d+) \/ (\d+) 条；列表按页加载。$/u,
        "Showing $1 / $2 entries; the list loads by page.",
      ],
    ];
    // src/client/text-en-base.ts
    var TEXT_EN_BASE = {
      "· 密钥已掩码": " · secret masked",
      "· 生成中…": " · generating…",
      "（空）": "(empty)",
      "（屏蔽下层）": "(masks lower)",
      "(无键)": "(no keys)",
      "****（密钥已掩码）": "**** (secret masked)",
      安装: "Install",
      安装根目录: "Install root",
      安装路径: "Install path",
      环境变量: "Environment variables",
      "附加安装根（每行一个）": "Additional install roots (one per line)",
      "附加环境变量（每行 KEY=VALUE）": "Additional environment variables (KEY=VALUE per line)",
      外部安装: "External install",
      "外部安装根只读；请手动管理该目录":
        "External install roots are read-only; manage that directory manually",
      "安装交给 nvm / pyenv / rustup 或官方二进制下载；不会修改管理器全局默认版本。默认只列稳定版本。":
        "Installation delegates to nvm / pyenv / rustup or official binaries; manager defaults are untouched. Only stable versions are listed by default.",
      "安装仍在后台运行，可稍后刷新或取消":
        "Installation is still running; refresh or cancel later",
      安装失败: "Installation failed",
      安装已取消: "Installation cancelled",
      安装中: "Installing",
      按作用域链合并后的生效环境: "Effective environment after scope-chain merge",
      把本次导入的所有值标记为密钥: "Mark every imported value as secret",
      版本: "Version",
      版本参数: "Version arguments",
      版本来自可执行文件: "Version from executable",
      版本来自目录名: "Version from directory name",
      绑定目录: "Bind directory",
      绑定项目作用域: "Bind project scope",
      包含密钥明文: "Contains plaintext secrets",
      保存: "Save",
      保存修改: "Save changes",
      保存源: "Save source",
      被遮蔽: "Shadowed",
      本地: "Local",
      本作用域: "This scope",
      编辑: "Edit",
      编辑环境变量: "Edit environment variable",
      变更: "Change",
      变更已写入: "Change committed",
      变量: "Variables",
      变量名: "Variable name",
      变量名不能为空: "Variable name is required",
      "变量明细未加载，请点击刷新重试。": "Variable details are not loaded; refresh to retry.",
      "变量明细正在后台加载…": "Variable details are loading in the background…",
      变量视图: "Variable view",
      "标记为密钥（工具输出中始终掩码）": "Mark as secret (always masked in tool output)",
      "不改插件代码即可登记一个新族；同 id 再次保存会覆盖。PATH 模板留空时使用 home 变量引用。":
        "Register a runtime family without changing plugin code; saving the same id overwrites it. Leave the PATH template empty to use the home variable.",
      "不填时根目录及所有子目录都命中；填写后只匹配这些相对路径。":
        "Empty means the root and all subdirectories match; otherwise only these relative paths match.",
      "部分数据源不可用：": "Some data sources are unavailable: ",
      操作: "Actions",
      操作人: "Actor",
      测试: "Test",
      策略: "Strategy",
      插件: "Plugin",
      查看全部: "View all",
      创建时间: "Created",
      "从 .dshenv.toml 激活": "Activate from .dshenv.toml",
      存入并替换: "Store and replace",
      "存入宿主 Vault 并替换为引用": "Store in host Vault and replace with a reference",
      "存在更高版本，可手动切换": "A newer version exists; switch manually",
      打开体检: "Open diagnostics",
      当前浏览器不允许写入剪贴板: "This browser does not allow clipboard writes",
      "当前宿主没有提供合并视图。": "The host does not provide a merged view.",
      当前宿主未提供合并视图: "The host does not provide a merged view",
      "当前项目：": "Current project: ",
      当前用户: "Current user",
      当前作用域: "Current scope",
      当前作用域跨层合并: "Current scope, cross-layer merge",
      "当前作用域没有合并后的环境变量。": "The current scope has no merged environment variables.",
      当前作用域没有可自动修复的问题: "The current scope has no auto-fixable issues",
      "当前作用域没有诊断项。": "The current scope has no diagnostics.",
      导出: "Export",
      导出当前作用域: "Export current scope",
      导出格式: "Export format",
      "导出文件将包含密钥明文，请确认存放位置安全。":
        "The exported file contains plaintext secrets; store it safely.",
      导出用户源: "Export user sources",
      导入: "Import",
      "导入 .env": "Import .env",
      "导入内容需要一个非空的数组，或 { sources: [...] }":
        "Import expects a non-empty array or { sources: [...] }",
      导入用户源: "Import user sources",
      读取文件失败: "Could not read the file",
      段: "Segments",
      非目录: "Not a directory",
      复制: "Copy",
      "复制 PATH": "Copy PATH",
      "复制当前探测到的 PATH 段": "Copy the detected PATH segments",
      复制值: "Copy value",
      覆盖: "Override",
      覆盖并切换: "Override and switch",
      "覆盖链（从低到高）": "Override chain (low to high)",
      被覆盖: "Shadowed",
      合成: "Composed",
      层: "Layer",
      优先级: "Priority",
      逐层值: "Value by layer",
      该键已被上层屏蔽: "This key is masked by an upper layer",
      该变量的值为空: "This variable is empty",
      "该键来自上层作用域；保存会在当前作用域建立覆盖值，不会改动上层。":
        "This key comes from an upper scope; saving creates an override in the current scope without changing the upper scope.",
      "该运行时已锁定，请勾选覆盖确认": "This runtime is locked; check the override box to confirm",
      "该作用域还没有变量。": "This scope has no variables yet.",
      格式: "Format",
      根目录: "Root directory",
      更新: "Update",
      更新并切换: "Update and switch",
      更新锁定: "Update lock",
      关闭: "Close",
      "还没有绑定项目目录。子目录会继承最深匹配的项目变量。":
        "No project directory is bound yet. Subdirectories inherit the deepest matching project variables.",
      "还没有快照。首次应用变更后会自动生成。":
        "No snapshots yet. The first applied change creates one automatically.",
      "还没有审计记录。应用一次变更后会出现在这里。":
        "No audit records yet. Applied changes appear here.",
      "还没有已提交的变更记录。": "No committed changes yet.",
      后台任务: "Background jobs",
      "后台任务未返回 jobId": "The background job did not return a jobId",
      环境: "Environment",
      环境面板视图: "Environment panel views",
      环境体检: "Environment diagnostics",
      环境与运行时: "Environment & runtimes",
      缓存: "Cache",
      回滚: "Rollback",
      回滚快照: "Roll back snapshot",
      会话: "Session",
      "会在应用前校验 revision，过期计划不会静默覆盖。":
        "Revision is checked before apply; stale plans never overwrite silently.",
      计划: "Plan",
      继承: "Inherited",
      加入: "Add",
      检查更新: "Check updates",
      检查失败: "Check failed",
      "检查中…": "Checking…",
      "建议：": "Suggestion: ",
      键: "Key",
      键数: "Keys",
      接口返回了非对象内容: "The API returned non-object content",
      解除锁定: "Unlock",
      解锁: "Unlock",
      解析并生成计划: "Parse and build plan",
    };
    // src/client/text-en-2.ts
    var TEXT_EN_2 = {
      进程: "Process",
      就绪: "Ready",
      可安装: "Available",
      可回滚的历史版本: "Rollback-able versions",
      "可执行文件（相对版本根）": "Executable (relative to version root)",
      可执行子目录: "Executable subdirectory",
      快照: "Snapshots",
      快照与回滚: "Snapshots & rollback",
      来源: "Source",
      来源链: "Source chain",
      类型: "Type",
      "例如 24.11.0，可从下拉候选选择": "e.g. 24.11.0; choose from the candidates",
      "例如 dsh-env-general": "e.g. dsh-env-general",
      "例如 mirror": "e.g. mirror",
      "例如 My SDK": "e.g. My SDK",
      "例如 my-sdk": "e.g. my-sdk",
      "例如 NODE_OPTIONS": "e.g. NODE_OPTIONS",
      "六层作用域叠加，PATH 与运行时版本可追踪、可回滚；PATH 可分段探测，来源（系统/用户/手动目录）可勾选。":
        "Six scope layers with traceable, rollback-able PATH and runtime versions; PATH can be probed per segment from system, user, or manual roots.",
      六个作用域合计: "Six scopes combined",
      "没有读到 PATH 分段。请勾选至少一个来源，或手动加入目录。":
        "No PATH segments were read. Select at least one source or add a directory manually.",
      "没有后台安装任务。": "No background install jobs.",
      "没有可导出的用户源。": "No user sources to export.",
      "没有可用版本。": "No versions available.",
      "没有匹配的版本。": "No matching versions.",
      "没有匹配的变量。": "No matching variables.",
      "没有匹配的变量或来源。": "No matching variables or sources.",
      "没有匹配的运行时。": "No matching runtimes.",
      "没有实际差异。": "No effective differences.",
      "没有运行时数据。": "No runtime data.",
      没有阻塞项: "No blockers",
      "每条记录包含作用域、revision、操作人、触碰的键与掩码 diff；密钥值不会写入审计文件。":
        "Each record contains scope, revision, actor, touched keys, and a masked diff; secret values are never written to audit files.",
      "每行一个，例如 packages/**": "One per line, e.g. packages/**",
      密钥: "Secret",
      "密钥或 Vault 引用需要先点击「显示」才能复制":
        "Secrets and Vault references require Reveal before copying",
      密钥已掩码: "Secret masked",
      目录: "Directory",
      内容: "Content",
      内置: "Built-in",
      "内置 id 自动跳过，其余按 id 覆盖保存。":
        "Built-in ids are skipped; other entries are saved by id.",
      "内置源只读；同 id 再保存会覆盖用户源。探测只发 HTTP 请求，不写磁盘。":
        "Built-in sources are read-only; saving the same id overwrites the user source. Probing only sends HTTP requests and writes nothing.",
      "批量读取版本索引，只检查不安装": "Read version indexes in bulk; check only, never install",
      屏蔽: "Mask",
      切换: "Switch",
      切换并校验: "Switch and verify",
      切换到中文: "Switch to Chinese",
      请输入精确版本号: "Enter an exact version",
      "请先填写根目录，再读取 .dshenv.toml":
        "Fill in the root directory before reading .dshenv.toml",
      "请粘贴 .env 内容或选择文件": "Paste .env content or choose a file",
      取消: "Cancel",
      取消编辑: "Cancel editing",
      全部类型: "All types",
      全部作用域: "All scopes",
      "缺少 id 或 url": "Missing id or url",
      缺失: "Missing",
      确认: "Confirm",
      确认变更: "Confirm change",
      确认导出明文: "Confirm plaintext export",
      确认删除: "Confirm deletion",
      筛选版本号: "Filter versions",
      筛选变量: "Filter variables",
      筛选键或来源: "Filter keys or sources",
      筛选类型: "Filter types",
      删除: "Delete",
      删除此版本: "Delete this version",
      尚未安装: "Not installed",
      "尚未安装任何版本，点击查看可安装版本": "No versions installed; open available versions",
      设为当前: "Set current",
      审计: "Audit",
      审计范围: "Audit scope",
      审计轨迹: "Audit trail",
      生成变更计划: "Build change plan",
      生成屏蔽计划: "Build mask plan",
      生成删除计划: "Build delete plan",
      生效: "Effective",
      生效变量: "Effective variables",
      生效值: "Effective value",
      "生效值按 sys → user → DSH 全局 → Profile → 会话 → 项目 合并；显示来源链，写操作仍落在当前作用域。密钥值需要单独确认显示。":
        "Effective values merge sys → user → DSH global → Profile → session → project. The source chain is shown; writes still land in the current scope. Secret values require explicit reveal.",
      失败: "Failed",
      时间: "Time",
      使用版本: "Use version",
      使用此版本: "Use this version",
      "适配器（可选）": "Adapter (optional)",
      手动: "Manual",
      "手动加入目录，例如 D:\\sdk\\nodejs\\v24.11.0":
        "Add a directory manually, e.g. D:\\sdk\\nodejs\\v24.11.0",
      首位已是最新版本: "The first entry is already the newest",
      刷新: "Refresh",
      "搜索 id / 名称 / 适配器": "Search id / name / adapter",
      锁定: "Lock",
      锁定版本: "Lock version",
      锁定到已安装版本: "Lock to an installed version",
      "锁定后 runtime_use 切到其他版本会被拒绝，删除锁定版本也会被拒绝；需要 force 或先解锁。":
        "While locked, runtime_use to another version and deletion are rejected; use force or unlock first.",
      探测: "Probe",
      探测版本时隐藏控制台窗口: "Hide the console window during version probing",
      探测全部: "Probe all",
      "探测只读；切换会改写所选作用域的 PATH 与运行时 home 变量，写入后立即读回校验，失败自动回滚。":
        "Probing is read-only. Switching rewrites PATH and runtime home variables in the selected scope, reads them back, and rolls back on failure.",
      体检: "Diagnostics",
      同: "Same",
      未检测到可执行文件: "No executable detected",
      未探测到根目录: "Root directory not detected",
      未选: "Unselected",
      "未选择运行环境。点击「自选配置」勾选需要管理的运行时。":
        "No runtimes selected. Open Custom selection to choose the runtimes to manage.",
      我已确认覆盖版本锁定: "I confirm overriding the version lock",
      无: "None",
      系统: "System",
      "系统作用域是只读的；请切换到用户、Profile 或项目作用域编辑。":
        "The system scope is read-only; switch to user, Profile, or project scope to edit.",
      系统作用域只读: "System scope is read-only",
      下载: "Download",
      "下载 CSV": "Download CSV",
      "下载 JSON": "Download JSON",
      显示: "Reveal",
    };
    // src/client/text-en-3.ts
    var TEXT_EN_3 = {
      显示密钥: "Reveal secret",
      显示名: "Display name",
      显示预发布版本: "Show prereleases",
      显示更多: "Show more",
      重测: "Retest",
      仅已安装: "Installed only",
      "仅 LTS": "LTS only",
      清空筛选: "Clear filters",
      后台安装中: "Installing in background",
      "可用远端候选：": "Available remote candidates: ",
      "读取版本列表失败：": "Failed to read version list: ",
      版本索引不可用: "Version index unavailable",
      "· 版本源：": "· Version sources: ",
      目标版本: "Target version",
      取消安装: "Cancel install",
      使用最新可用版本: "Use latest available version",
      "版本索引提示：": "Version index notice: ",
      "正在刷新版本索引…": "Refreshing version indexes…",
      "安装仍在后台运行，请稍后刷新或取消":
        "The install is still running in the background; refresh later or cancel it",
      "· 无远端版本源": "· No remote version source",
      "暂时无法获取版本列表，请检查版本源或网络后重试。":
        "Unable to fetch the version list right now. Check the version sources or network and try again.",
      "优先使用 nvm / pyenv / rustup 等外部管理器，失败时自动回退内置下载；不会修改管理器全局默认版本。默认只列稳定版本。":
        "Prefers external managers such as nvm / pyenv / rustup and falls back to the built-in download on failure; it does not change the manager's global default version. Only stable versions are listed by default.",
      显式屏蔽下层定义: "Explicitly mask lower definitions",
      项目: "Project",
      项目名: "Project name",
      项目名与根目录都不能为空: "Project name and root directory are required",
      项目作用域: "Project scope",
      写入第一条: "Add the first entry",
      新增: "Add",
      新增变量: "Add variable",
      新增环境变量: "Add environment variable",
      新增或覆盖用户源: "Add or overwrite a user source",
      新增自定义: "Add custom",
      新增自定义运行时: "Add custom runtime",
      选择本地文件: "Choose a local file",
      选择文件: "Choose file",
      一键修复: "Fix all",
      已安装: "Installed",
      已复制导出内容: "Export content copied",
      已关闭版本校验: "Version verification disabled",
      已回滚到快照: "Rolled back to snapshot",
      已开启版本校验: "Version verification enabled",
      已排队: "Queued",
      已请求取消安装: "Install cancellation requested",
      "已锁定，请先解锁": "Locked; unlock first",
      已锁定版本: "Locked version",
      已探测版本源: "Version sources probed",
      已在前段探测: "Already found earlier in PATH",
      引用: "Reference",
      应用: "Apply",
      应用变更: "Apply change",
      应用变更前自动保存: "Save automatically before applying",
      用户: "User",
      源: "Source",
      "源 id": "Source id",
      "源 id 与 URL 都不能为空": "Source id and URL are required",
      远端索引: "Remote index",
      运行时: "Runtimes",
      "运行时 id": "Runtime id",
      "运行时 id、显示名、home 变量、根目录与可执行文件都不能为空":
        "Runtime id, display name, home variable, root, and executable are required",
      "运行时服务尚未返回数据。": "The runtime service has not returned data.",
      运行时概览: "Runtime overview",
      运行时命中: "Runtime matches",
      运行时与版本: "Runtimes & versions",
      "暂无版本源。": "No version sources yet.",
      诊断: "Diagnostics",
      正常: "OK",
      "正在读取 PATH…": "Reading PATH…",
      "正在读取版本索引…": "Reading version indexes…",
      "正在读取环境状态…": "Reading environment state…",
      "正在读取审计记录…": "Reading audit records…",
      "正在加载后台任务…": "Loading background jobs…",
      "正在加载快照…": "Loading snapshots…",
      "正在加载项目…": "Loading project…",
      "正在加载运行时…": "Loading runtimes…",
      "正在加载诊断…": "Loading diagnostics…",
      "正在加载最近变更…": "Loading recent changes…",
      "正在解析来源…": "Resolving sources…",
      "支持 .env / JSON / YAML；默认掩码密钥，导出明文需要二次确认。":
        "Supports .env / JSON / YAML; secrets are masked by default and plaintext export needs confirmation.",
      "支持空格与多行；不会执行其中的命令":
        "Supports spaces and multiple lines; commands are never executed",
      "执行 --version 校验": "Run --version verification",
      执行导入: "Run import",
      值: "Value",
      只读作用域: "Read-only scope",
      "只记录需要管理的运行时；未安装的版本不会被自动安装，安装仍需在版本列表里手动触发。":
        "Only managed runtimes are recorded; uninstalled versions are not auto-installed and still require a manual action in the version list.",
      "只修改目标作用域的 PATH 与运行时 home，不改管理器默认值。":
        "Only the target scope's PATH and runtime home are changed; manager defaults are untouched.",
      "至少保留一个 PATH 来源": "Keep at least one PATH source",
      中文: "Chinese",
      重复: "Duplicate",
      重新探测: "Probe again",
      注销: "Unregister",
      "注销后不再管理该族，已写入的 PATH 需要单独切换。":
        "After unregistering, this family is no longer managed; written PATH entries must be switched separately.",
      状态: "Status",
      "子目录 glob（可选）": "Subdirectory glob (optional)",
      自定义: "Custom",
      自选配置: "Custom selection",
      自选运行环境: "Custom runtime selection",
      总览: "Overview",
      "总览已显示，变量明细正在后台加载；稍等即可筛选和编辑。":
        "Overview is ready; variable details load in the background and will soon be filterable and editable.",
      最近变更: "Recent changes",
      最近诊断: "Recent diagnostics",
      作用域: "Scope",
      "append · 追加到下层之后": "append · after lower layers",
      "bin；根目录直接放可执行文件时留空": "bin; leave empty when the executable sits in the root",
      "D:\\SDK 或 ~/sdk": "D:\\SDK or ~/sdk",
      "DSH 全局": "DSH global",
      "FOO=bar\nexport TOKEN=******\n# 支持注释、引号与空行":
        "FOO=bar\nexport TOKEN=******\n# comments, quotes, and blank lines are supported",
      "Home 变量": "Home variable",
      "id 不可改；保存会用新字段覆盖该自定义族，已安装版本与锁不受影响。":
        "The id cannot change; saving overwrites this custom family with the new fields. Installed versions and locks are unaffected.",
      "mask · 屏蔽上层值": "mask · mask upper values",
      "mask · 屏蔽下层全部 PATH": "mask · mask all lower PATH",
      "mask 屏蔽": "mask",
      "mask 是显式墓碑：下层同名变量不会生效；更上层仍可重新定义。":
        "mask is an explicit tombstone: lower values with the same name do not apply, while higher layers may redefine it.",
      "mask：屏蔽下层定义": "mask: mask lower definitions",
      "PATH 多段（每行一段，可选）": "PATH segments (one per line, optional)",
      "PATH 模板（可选）": "PATH template (optional)",
      "prepend · 前置于下层": "prepend · before lower layers",
      "replace · 覆盖上层值": "replace · override upper values",
      "replace · 整体替换": "replace · replace whole value",
      "Vault 引用": "Vault reference",
      机器级写入: "Machine-wide writes",
      默认关闭: "Off by default",
      "已开启（本次会话）": "Enabled (this session)",
      当前平台不可用: "Unavailable on this platform",
      当前未提权: "Not elevated",
      "默认关闭，仅由人手动开启；需要管理员权限（不会自动弹 UAC）。":
        "Off by default and only a human can enable it; administrator rights are required (UAC is never triggered automatically).",
      "开启后 sys 作用域可写；重启 DSH 自动恢复关闭。仅面板可开启，Agent 工具无此入口。":
        "When enabled, the sys scope becomes writable; restarting DSH restores the default-off state. Only the panel can enable it; Agent tools have no entry point.",
      手动开启: "Enable manually",
      不可用: "Unavailable",
      需要管理员权限: "Administrator rights required",
      "当前 DSH 不是管理员权限，不能开启机器级写入。请关闭 DSH，右键选择“以管理员身份运行”后重新打开本面板，再点击“手动开启”。本插件不会自动弹 UAC，也不会自行提权。":
        "DSH is not running as administrator, so machine-wide writes cannot be enabled. Close DSH, reopen it with “Run as administrator”, then return to this panel and click “Enable manually”. The plugin never triggers UAC or elevates itself.",
      重新检测: "Recheck",
      确认开启: "Enable",
      确认关闭: "Disable",
      开启机器级写入: "Enable machine-wide writes",
      关闭机器级写入: "Disable machine-wide writes",
      "这会允许本会话写入 HKLM 系统环境变量（当前仅 Windows），使 sys 作用域的切换真正作用于机器级环境。写入后仍做读回校验；失败会回滚。默认关闭，重启 DSH 后需要重新手动开启。是否继续？":
        "This lets the current session write HKLM system environment variables (Windows only), so sys-scope switches really affect the machine environment. Writes are still read back and rolled back on failure. Off by default; after a DSH restart it must be enabled again manually. Continue?",
      "关闭后 sys 作用域立即恢复只读，已写入 HKLM 的值不会自动回退。需要回退时请先在 sys 作用域执行回滚，再关闭。是否继续？":
        "After disabling, the sys scope becomes read-only immediately; values already written to HKLM are not reverted automatically. Roll them back in the sys scope before disabling. Continue?",
      "机器级写入已开启（本次会话）": "Machine-wide writes enabled (this session)",
      机器级写入已关闭: "Machine-wide writes disabled",
      校验策略: "Checksum policy",
      索引签名格式: "Index signature format",
      "归档签名公钥（可选）": "Archive signature public key (optional)",
      "索引签名公钥（可选）": "Index signature public key (optional)",
      "归档签名地址模板（可选）": "Archive signature URL template (optional)",
      "索引签名地址模板（可选）": "Index signature URL template (optional)",
      "归档签名附加公钥（轮换，可选）": "Archive signature additional keys (rotation, optional)",
      "索引签名附加公钥（轮换，可选）": "Index signature additional keys (rotation, optional)",
      "PEM SPKI 或 base64 原始 32 字节公钥": "PEM SPKI or base64 raw 32-byte public key",
      "配置后每个归档都必须验签；{url} 会替换为归档完整地址，例如 {url}.sig。":
        "When set, every archive must verify; {url} expands to the full archive URL, e.g. {url}.sig.",
      "配置后每个索引响应都必须验签；manifest 还校验有效期与单调序号，拒绝旧清单重放。":
        "When set, every index response must verify; manifest also checks validity and a monotonic sequence to reject stale replays.",
      添加公钥: "Add public key",
      移除: "Remove",
      "密钥 id（可选，如 2026-a）": "Key id (optional, e.g. 2026-a)",
      已吊销: "Revoked",
      "失效时间 ISO（可选，如 2027-01-01T00:00:00.000Z）":
        "Expiry ISO (optional, e.g. 2027-01-01T00:00:00.000Z)",
      "任一未吊销且未过期的公钥验签通过即可；含主公钥最多 8 把。":
        "Any one unrevoked, unexpired key may verify; at most 8 keys including the primary key.",
      "清单最长有效期（天，默认 30，0 为不限）":
        "Manifest max validity (days, default 30, 0 = unlimited)",
      "限制签发窗口 expiresAt - issuedAt；超过上限的清单会被拒绝。":
        "Caps the signed expiresAt - issuedAt window; manifests above the cap are rejected.",
      "归档签名阈值（M-of-N，1-8，默认 1）": "Archive signature threshold (M-of-N, 1-8, default 1)",
      "索引签名阈值（M-of-N，1-8，默认 1）": "Index signature threshold (M-of-N, 1-8, default 1)",
      "大于 1 时需多把不同活跃钥共同验签（仅 raw Ed25519）；清单与 GPG 保持单签。":
        "Above 1, several distinct active keys must co-verify (raw Ed25519 only); manifests and GPG stay single-signature.",
      "归档签名吊销列表（密钥 id，逗号分隔）":
        "Archive signature revocation list (key ids, comma-separated)",
      "索引签名吊销列表（密钥 id，逗号分隔）":
        "Index signature revocation list (key ids, comma-separated)",
      "离线吊销列表：列出的密钥 id 永不验签，无需逐把标记 revoked。":
        "Offline revocation list: listed key ids never verify, without marking each key revoked.",
      归档签名算法: "Archive signature algorithm",
      "GPG keyring 路径（受信公钥环文件）": "GPG keyring path (trusted public-key ring file)",
      "GPG 仅用于归档分离签名；缺少 gpg 或 keyring 时失败关闭。":
        "GPG is for archive detached signatures only; it fails closed without gpg or a keyring.",
    };
    // src/client/text-en-4.ts
    /**
     * Strings added with the elevation, lockfile, project-actions, and on-demand
     * overview surfaces (v0.9.62). Keys are the trimmed runtime text nodes that
     * `translateText` looks up; escape sequences match the rendered string, not
     * the raw source spelling.
     */
    var TEXT_EN_4 = {
      确认激活项目: "Confirm project activation",
      "项目目录；留空使用宿主当前目录": "Project directory; empty uses the host working directory",
      动作: "Action",
      可切换: "Switchable",
      已是当前: "Current",
      需安装: "Needs install",
      校验: "Verify",
      "启动扫描中…": "Starting scan…",
      已复制到剪贴板: "Copied to clipboard",
      "复制失败，请手动选择命令": "Copy failed; select the command manually",
      "默认关闭，仅由人手动开启；当前未提权，可在提示中复制管理员重启命令。":
        "Off by default and only a human can enable it; not elevated now, copy the administrator restart command from the prompt.",
      "默认关闭，仅由人手动开启；需要管理员权限，请手动以管理员身份重启 DSH。":
        "Off by default and only a human can enable it; administrator rights are required — restart DSH as administrator manually.",
      复制命令: "Copy command",
      "当前 DSH 桌面不是管理员权限。Windows 不能原地提升进程令牌，DSH 的单实例锁也会让第二个实例直接退出。请先完全退出 DSH，然后在 PowerShell 中运行下面复制的命令（会弹出标准 UAC），或右键 DSH 程序选择“以管理员身份运行”。重新打开后再回到本面板点击“手动开启”。":
        "DSH desktop is not running as administrator. Windows cannot elevate the process token in place, and the DSH single-instance lock makes a second instance exit immediately. Quit DSH completely, then run the copied command in PowerShell (standard UAC prompt), or right-click the DSH app and choose “Run as administrator”. After reopening, return to this panel and click “Enable manually”.",
      "当前 DSH 桌面不是管理员权限，且无法生成精确的重启命令（":
        "DSH desktop is not running as administrator, and no exact restart command could be built (",
      找不到桌面程序路径: "desktop executable path not found",
      宿主使用通用运行时进程: "host uses a generic runtime process",
      当前环境不支持: "unsupported in this environment",
      "）。请关闭 DSH，右键 DSH 程序选择“以管理员身份运行”。":
        "). Close DSH and right-click the DSH app to choose “Run as administrator”.",
      "当前 DSH 以命令行方式运行。请关闭 DSH，在“以管理员身份运行”的终端中重新执行 dsh，再回到本面板点击“手动开启”。":
        "DSH is running from the command line. Close DSH, run dsh again in an administrator terminal, then return to this panel and click “Enable manually”.",
      "当前宿主不是 Windows 桌面端，无法切换管理员权限。机器级写入仅在 Windows 上可用。":
        "This host is not the Windows desktop app, so administrator rights cannot be switched. Machine-wide writes are only available on Windows.",
      不同: "Differ",
      仅系统: "OS only",
      仅插件: "Plugin only",
      一致: "Same",
      确认激活: "Activate",
      标记: "Tag",
      将写入作用域: "will be written to scope",
      "，只修改插件内的项目变量，不改系统环境。":
        ", changing only project variables inside the plugin, not the system environment.",
      "标记没有 [env] 变化，激活只切换当前项目。":
        "The marker has no [env] changes; activation only switches the current project.",
      预览并激活: "Preview and activate",
      "PATH 优先级必须是非负整数": "PATH priority must be a non-negative integer",
      "PATH 优先级（可选）": "PATH priority (optional)",
      "0；包管理器可设 100 以排在 Node 前面": "0; set 100 for package managers to precede Node",
      "命令入口（每行 名称=脚本，可选）": "Command launchers (one name=script per line, optional)",
      "目录名不是完整 semver 时探测可执行文件（较慢）":
        "Probe the executable when the directory name is not full semver (slower)",
      保存主根: "Save main root",
      "清空并保存可恢复 Config 中的默认值。": "Clear and save to restore the default from Config.",
      新安装根目录: "New install root",
      "D:\\SDK 或 ~/sdk；留空恢复默认": "D:\\SDK or ~/sdk; leave empty to restore default",
      附加只读扫描根: "Additional read-only scan roots",
      移除这个扫描根: "Remove this scan root",
      "尚未配置附加根。": "No additional roots configured.",
      "例如 D:\\other-jdks；只扫描，不写入": "e.g. D:\\other-jdks; scanned only, never written",
      添加: "Add",
      "没有可应用的已安装版本。": "No installed versions can be applied.",
      从项目版本文件导入: "Import from project version files",
      应用已安装版本: "Apply installed versions",
      "只读扫描 .nvmrc、.node-version、.python-version、.ruby-version、mise.toml、.tool-versions、rust-toolchain.toml、global.json、.sdkmanrc、.java-version、package.json 的 Volta/packageManager/engines 字段；不会修改这些文件，也不会自动安装缺失版本。":
        "Read-only scan of .nvmrc, .node-version, .python-version, .ruby-version, mise.toml, .tool-versions, rust-toolchain.toml, global.json, .sdkmanrc, .java-version, and package.json Volta/packageManager/engines fields; files are never modified and missing versions are never installed automatically.",
      扫描: "Scan",
      文件: "File",
      请求: "Request",
      未安装: "Not installed",
      范围未匹配: "Range mismatch",
      无此族: "Unknown family",
      "扫描中…": "Scanning…",
      "未发现可导入的版本文件。": "No importable version files found.",
      "校验完成，未修改任何运行时。": "Verification finished; no runtime was modified.",
      "未找到锁文件。": "No lock file found.",
      导出项: "Exported entries",
      校验和不一致: "Checksum mismatch",
      无此运行时族: "Unknown runtime family",
      匹配: "Match",
      不一致: "Mismatch",
      未知: "Unknown",
      已记录: "Recorded",
      运行时锁文件: "Runtime lock file",
      预览导出: "Preview export",
      写入锁文件: "Write lock file",
      应用预览: "Apply preview",
      应用并切换: "Apply and switch",
      "锁文件记录精确版本、来源和高危校验和（SHA-256/SHA-512）。导出默认只预览，写入与切换需要显式操作；应用不会修改锁文件。":
        "The lock file records exact versions, sources, and strong checksums (SHA-256/SHA-512). Export previews by default; writing and switching require explicit actions, and apply never modifies the lock file.",
      严格校验: "Strict verification",
      校验和: "Checksum",
      未记录: "Not recorded",
      "读取中…": "Reading…",
      "点击“预览导出”或“校验”读取锁文件。":
        "Click “Preview export” or “Verify” to read the lock file.",
      "json · 通用数组": "json · generic array",
      "node · Node 官方": "node · Node official",
      "go · Go 官方": "go · Go official",
      "text · 文本清单": "text · text manifest",
      "html · 页面链接": "html · page links",
      "raw · 64 字节签名（默认）": "raw · 64-byte signature (default)",
      "manifest · JSON 清单（时效 + 单调序号）":
        "manifest · JSON envelope (validity + monotonic sequence)",
      "ed25519-sha256 · 内置验签": "ed25519-sha256 · built-in verification",
      "gpg · 系统 gpg + 受信 keyring": "gpg · system gpg + trusted keyring",
      签名: "Signature",
      清单: "Manifest",
      "inherit · 跟随服务配置": "inherit · follow service config",
      "warn · 缺失哈希只告警": "warn · warn on missing hash",
      "require · 缺失哈希拒绝安装": "require · refuse install without hash",
      "off · 不校验": "off · no verification",
      归档签名: "Archive signature",
      索引签名: "Index signature",
      "上次安装被宿主重启中断，请重试": "The last install was interrupted by a host restart; retry",
      重试: "Retry",
      "外部安装：确认后会删除该目录，请先确认没有其他工具在使用":
        "External install: this directory will be deleted after confirmation; make sure no other tool is using it",
      "这是附加安装根中的外部副本，删除后目录会永久消失；":
        "This is an external copy in an additional install root; once deleted, the directory is gone permanently;",
      "### 问题描述": "### Problem description",
      "### 复现步骤": "### Steps to reproduce",
      "### 期望结果": "### Expected result",
      "### 想解决的问题": "### Problem to solve",
      "### 期望的体验": "### Desired experience",
      域: "Domains",
      "项目根目录为空，无法激活": "Project root directory is empty; cannot activate",
      已取消项目激活: "Project activation cancelled",
      当前宿主未提供扫描状态: "This host does not expose scan status",
      "正在扫描系统环境…": "Scanning the system environment…",
      系统环境: "System environment",
      扫描失败: "Scan failed",
      当前: "Current",
      在变量页打开该项目作用域: "Open this project scope on the Variables tab",
      查看变量: "View variables",
      "重新读取项目根目录下的 .dshenv.toml 并应用 [env]":
        "Re-read .dshenv.toml in the project root and apply [env]",
      "读取项目根目录下的 .dshenv.toml，应用 [env] 并设为当前项目":
        "Read .dshenv.toml in the project root, apply [env], and set it as the current project",
      重新应用: "Reapply",
      激活: "Activate",
      取消激活: "Deactivate",
      同时删除该项目作用域下的全部变量与快照:
        "Also delete all variables and snapshots in this project scope",
      "确认删除（含变量）": "Confirm delete (with variables)",
      "删除该项目作用域，不影响磁盘文件": "Delete this project scope without touching disk files",
      搜索运行时: "Search runtimes",
      清除运行时搜索: "Clear runtime search",
      清除: "Clear",
      "只读扫描项目版本文件，预览后应用已安装版本":
        "Read-only scan of project version files; preview, then apply installed versions",
      导入项目版本: "Import project versions",
      "导出、校验或应用跨机器可复现的运行时锁文件":
        "Export, verify, or apply a portable runtime lock file",
      锁文件: "Lock file",
      根已覆盖: "Root overridden",
      当前使用覆盖根: "Using an override root",
      修改内置族的安装根: "Change the built-in family's install root",
      安装根: "Install root",
      按需加载合并视图: "Load merged view on demand",
      "读取进程、注册表与 shell 中的实际环境，并与当前作用域比较":
        "Read the actual process, registry, and shell environment and compare it with the current scope",
      "加载中…": "Loading…",
      加载更多: "Load more",
      "正在加载合并视图…": "Loading merged view…",
      "合并视图按需加载，请点击「生效值」重试。":
        "The merged view loads on demand; click “Effective values” to retry.",
      上移: "Move up",
      下移: "Move down",
      完成: "Done",
      恢复默认: "Reset to defaults",
      紧凑模式: "Compact mode",
      展开分区: "Expand section",
      收起分区: "Collapse section",
      变量已覆盖: "Env key overridden",
      全选: "Select all",
      清空: "Clear",
      "跟随宿主机（自动探测）": "Follow host (auto-detect)",
      "内置下载 / 自定义根": "Built-in download / custom root",
      "安装配置已更新，切换版本后生效": "Install settings updated; switch a version to apply",
      "安装根与环境 ·": "Install root & environment ·",
      保存配置: "Save settings",
      "当前生效根：": "Effective root: ",
      "覆盖只影响后续安装与扫描，旧根里的版本不会自动移动；清空并保存可恢复默认根。":
        "Overrides only affect future installs and scans; existing versions stay where they are. Clear the field and save to restore the default root.",
      "当前主安装根由外部管理器持有；可添加只读扫描根，或把安装方式切换为内置后自定义主根。":
        "The main install root is owned by an external manager; add read-only scan roots, or switch the install mode to built-in to customize the main root.",
      安装方式: "Install mode",
      "Rust 未配置内置版本源；内置模式仅使用主根与附加根中已有的版本，外部工具链可通过附加扫描根只读查看。":
        "Rust has no built-in version source; built-in mode only uses versions already present in the main and extra roots, and external toolchains remain visible read-only through extra scan roots.",
      "自动会优先使用已安装的外部管理器；内置模式使用插件自己的下载与目录。":
        "Auto prefers an installed external manager; built-in mode uses the plugin's own downloads and directory.",
      主安装根目录: "Main install root",
      "默认根：": "Default root: ",
      "Home 环境变量": "Home environment variable",
      "例如 NODE_HOME": "e.g. NODE_HOME",
      "改用 NODE_HOME": "Use NODE_HOME",
      "默认变量：": "Default variable: ",
      "。留空恢复默认变量。": ". Leave empty to restore the default variable.",
      "更改 Home 变量后，请重新切换一次版本以按新变量名写入环境变量与 PATH；旧变量不会自动删除。":
        "After changing the Home variable, switch a version again to write the new variable name into the environment and PATH; the old variable is not removed automatically.",
      总览界面自定义: "Customize overview",
      指标卡片: "Metric cards",
      显示分区: "Visible sections",
      "可自定义总览卡片与分区，布局保存在本机。":
        "Customize overview cards and sections; the layout is saved on this device.",
      自定义总览: "Customize overview",
      "所有分区已隐藏，可在「自定义总览」中重新显示。":
        "All sections are hidden; show them again in “Customize overview”.",
      运行时界面自定义: "Customize runtimes",
      显示方式: "Display mode",
      卡片视图: "Card view",
      列表视图: "List view",
      卡片显示与顺序: "Card visibility and order",
      已隐藏: "Hidden",
      按安装状态筛选: "Filter by install status",
      全部: "All",
      自定义界面: "Customize UI",
      安装方式已覆盖: "Install mode overridden",
      "（默认": "(default ",
      "配置安装根、安装方式与 Home 环境变量；外部管理器族也支持只读扫描根":
        "Configure install root, install mode, and Home environment variable; manager-owned families also support read-only scan roots",
      尚未激活: "Not activated yet",
      更多: "More",
      "所有运行时卡片已隐藏，可在「自定义界面」中恢复显示。":
        "All runtime cards are hidden; restore them in “Customize UI”.",
      安装位置: "Install location",
      外部管理器根: "External manager root",
      "外部管理器根：": "External manager root:",
      "内置下载/回退根：": "Built-in download/fallback root:",
      "内置安装根：": "Built-in install root:",
      "内置安装/下载回退根：": "Built-in install/download fallback root:",
      "内置根已有版本：": "Existing versions in built-in root:",
      个内置版本: "built-in versions",
      "<版本>": "<version>",
      "/ <版本>": "/ <version>",
      "新版本写入：": "New versions are written to: ",
      新版本写入: "New versions are written to ",
      "，新版本写入": ", new versions are written to ",
      "已加入只读扫描根：": "Added read-only scan root: ",
      "已移除只读扫描根：": "Removed read-only scan root: ",
      "· 已有": " · ",
      "· 新版本写入该目录": " · new versions are written here",
      "· 外部安装失败时写入这里": " · fallback destination when external install fails",
      内置回退: "Built-in fallback",
      "位于内置下载/回退根，点击使用此版本":
        "Located in the built-in download/fallback root; click to use this version",
      "当前由外部管理器接管安装；失败时自动回退内置下载，不会修改管理器全局默认版本。默认只列稳定版本。":
        "An external version manager currently owns installation; failures fall back to the built-in downloader without changing manager defaults. Only stable versions are listed by default.",
      "当前使用内置安装方式；不会修改外部管理器全局默认版本。默认只列稳定版本。":
        "Built-in installation is active; external manager defaults are untouched. Only stable versions are listed by default.",
      "当前主安装根由外部管理器持有；外部安装失败时，内置下载会写入上方的内置下载/回退根。可添加只读扫描根，或把安装方式切换为内置后自定义主根。":
        "The external manager owns the primary install root; if an external install fails, the built-in downloader writes to the fallback root shown above. Add read-only scan roots or switch the install mode to built-in to customize the primary root.",
      "保存后切换为：": "After saving, switch to: ",
      基础信息: "Basic information",
      "跟随默认（auto）": "Use default (auto)",
      "自定义族通常使用 native 内置下载；已接入外部管理器的族可选择对应适配器。":
        "Custom families usually use native built-in downloads; families with an external manager can choose that adapter.",
      "PATH 与命令": "PATH and commands",
      探测选项: "Probing options",
      搜索诊断信息: "Search diagnostics",
      "搜索诊断信息 / 代码 / 键": "Search message / code / key",
      按严重级别筛选诊断: "Filter diagnostics by severity",
      错误: "Errors",
      警告: "Warnings",
      "没有匹配的诊断项。": "No diagnostics match the filter.",
      点击查看: "Click to view",
      已请求取消后台任务: "Requested background job cancellation",
      已重试后台任务: "Retried background job",
      "所有指标卡片已隐藏，可在「自定义总览」中重新显示。":
        "All metric cards are hidden; show them again in “Customize overview”.",
      按作用域筛选快照: "Filter snapshots by scope",
      "当前作用域还没有快照，可切换到「全部」查看其他作用域。":
        "This scope has no snapshots yet; switch to All to view other scopes.",
      "例如 24.11.0 或 ^24.0.0、24.x、lts": "e.g. 24.11.0, or ^24.0.0 / 24.x / lts",
      "支持精确版本号或版本范围：24.x、>=20 <22、^20.0.0、~20.11.0、lts/latest/stable。":
        "Exact versions or ranges are supported: 24.x, >=20 <22, ^20.0.0, ~20.11.0, lts/latest/stable.",
      请输入版本号或版本范围: "Enter a version or version range",
      包含预发布版本: "Include pre-release versions",
      预发布: "pre-release",
    };
    // src/client/text-patterns.ts
    var TEXT_PATTERNS = [
      [/^(\d+) 个键$/u, "$1 keys"],
      [/^(\d+) 个运行时族$/u, "$1 runtime families"],
      [/^(\d+) 个错误$/u, "$1 errors"],
      [/^(\d+) 个警告$/u, "$1 warnings"],
      [/^(\d+) 个已安装版本$/u, "$1 installed versions"],
      [/^(\d+) 个变量$/u, "$1 variables"],
      [/^(\d+) 条$/u, "$1 entries"],
      [/^共 (\d+) 段$/u, "$1 segments total"],
      [/^可更新 (.+)$/u, "Update to $1"],
      [/^可升级 (.+)$/u, "Upgrade to $1"],
      [/^已更新 (.+) 到 (.+)$/u, "Updated $1 to $2"],
      [/^安装 (.+)$/u, "Install $1"],
      [/^版本锁定 · (.+)$/u, "Version lock · $1"],
      [/^覆盖 (.+)$/u, "Override $1"],
      [/^屏蔽 (.+)$/u, "Mask $1"],
      [/^删除 (.+)$/u, "Delete $1"],
      [/^导出 (.+)$/u, "Export $1"],
      [/^来源 · (.+)$/u, "Sources · $1"],
      [/^已切换到 (.+)$/u, "Switched to $1"],
      [/^已激活 (.+)$/u, "Activated $1"],
      [/^已绑定项目 (.+)$/u, "Bound project $1"],
      [/^已存入 Vault：(.+)$/u, "Stored in Vault: $1"],
      [/^已删除项目 (.+) 及其变量$/u, "Deleted project $1 and its variables"],
      [/^已删除 (.+)$/u, "Deleted $1"],
      [/^(\d+) 检查失败$/u, "$1 checks failed"],
      [/^(\d+) 可安装$/u, "$1 available"],
      [/^(\d+) 可更新$/u, "$1 updatable"],
      [/^(\d+) 已最新$/u, "$1 up to date"],
      [/^(\d+) 已安装 · (\d+)\/(\d+) 可见$/u, "$1 installed · $2/$3 visible"],
      [/^(\d+) 已安装 · (\d+) 可用$/u, "$1 installed · $2 available"],
      [/^(\d+) 已安装 · (.+)$/u, "$1 installed · $2"],
      [/^安装根与环境 · (.+)$/u, "Install root & environment · $1"],
      [/^当前生效根：(.+)$/u, "Effective root: $1"],
      [/^默认根：(.+)$/u, "Default root: $1"],
      [/^默认变量：(.+)$/u, "Default variable: $1"],
    ];
    // src/client/text.ts
    /**
     * Literal UI text catalogue used by the panel renderer.
     *
     * The panel historically used Chinese literals inline. To translate the whole
     * UI without touching every call site, `createUi` passes text nodes through
     * `translateText`; keys below are the exact literals, values are English.
     * Dynamic strings with interpolated values are handled by `translateText`.
     */
    var TEXT_EN = {
      ...TEXT_EN_BASE,
      ...TEXT_EN_2,
      ...TEXT_EN_3,
      ...TEXT_EXTRA,
      ...TEXT_EN_4,
    };
    /** Translate one rendered text node, preserving surrounding whitespace. */
    function translateText(value) {
      const leading = /^\s*/u.exec(value)?.[0] ?? "";
      const trailing = /\s*$/u.exec(value)?.[0] ?? "";
      const core = value.slice(leading.length, value.length - trailing.length);
      if (!core) return value;
      const exact = TEXT_EN[core];
      if (exact) return leading + exact + trailing;
      for (const [pattern, replacement] of [...TEXT_PATTERNS, ...TEXT_MORE_PATTERNS])
        if (pattern.test(core)) return leading + core.replace(pattern, replacement) + trailing;
      return value;
    }
    // src/client/components/runtime-root-modal.ts
    function createRuntimeRootModal(ui) {
      const { React, h, useState, callTool, Modal, getLocale, t } = ui;
      function RuntimeRootModal(props) {
        const { initial, onClose, onDone, notify, onChanged } = props;
        const currentAdapter = initial.adapter || "native";
        const adapterOptions = [
          "auto",
          "native",
          ...({
            node: ["nvm", "fnm", "volta"],
            java: ["sdkman"],
            python: ["pyenv", "pyenv-win"],
            go: ["gvm"],
            rust: ["rustup"],
          }[initial.id] || []),
        ];
        if (initial.adapterSetting && !adapterOptions.includes(initial.adapterSetting))
          adapterOptions.push(initial.adapterSetting);
        const [adapter, setAdapter] = useState(() => initial.adapterSetting || currentAdapter);
        const [root, setRoot] = useState(
          () =>
            initial.rootOverride ||
            (currentAdapter === "native" ? initial.root || "" : initial.defaultRoot || ""),
        );
        const [envKey, setEnvKey] = useState(() => initial.envKeyOverride || initial.envKey || "");
        const [additionalRoot, setAdditionalRoot] = useState("");
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const [extraRoots, setExtraRoots] = useState(() =>
          Array.isArray(initial?.extraRoots) ? initial.extraRoots : [],
        );
        const additional = [
          ...(Array.isArray(initial?.installRoots) ? initial.installRoots : []).filter(
            (item) => item !== initial?.root && !extraRoots.includes(item),
          ),
          ...extraRoots,
        ];
        const previewAdapter =
          adapter === "auto" ? initial.defaultAdapter || currentAdapter : adapter;
        const rootEditable = previewAdapter === "native";
        const defaultEnvKey = initial.defaultEnvKey || initial.envKey || "";
        const defaultRoot = initial.defaultRoot || initial.root || "";
        const nativeRoot = initial.nativeRoot || defaultRoot;
        const adapterRoot =
          initial.adapterRoot || (currentAdapter === "native" ? nativeRoot : initial.root || "");
        const nativeInstalled = Array.isArray(initial.nativeInstalled)
          ? initial.nativeInstalled
          : [];
        const previewRoot = rootEditable
          ? root.trim() || defaultRoot
          : previewAdapter === currentAdapter
            ? previewAdapter === "native"
              ? nativeRoot
              : initial.root || "—"
            : "";
        const adapterLabel = (value) =>
          value === "auto"
            ? "跟随宿主机（自动探测）"
            : value === "native"
              ? "内置下载 / 自定义根"
              : value;
        const submit = async () => {
          setBusy(true);
          setError("");
          try {
            const payload = {
              runtimeId: initial.id,
              adapter,
              envKey: envKey.trim(),
            };
            if (rootEditable) payload.root = root.trim();
            await callTool("runtime_set_root", payload);
            onDone("安装配置已更新，切换版本后生效");
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const addRoot = async () => {
          const value = additionalRoot.trim();
          if (!value) return;
          setBusy(true);
          setError("");
          try {
            await callTool("runtime_set_root", {
              runtimeId: initial.id,
              action: "add",
              root: value,
            });
            setExtraRoots((current) => (current.includes(value) ? current : [...current, value]));
            setAdditionalRoot("");
            notify?.("已加入只读扫描根：" + value);
            onChanged?.();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const removeRoot = async (value) => {
          setBusy(true);
          setError("");
          try {
            await callTool("runtime_set_root", {
              runtimeId: initial.id,
              action: "remove",
              root: value,
            });
            setExtraRoots((current) => current.filter((item) => item !== value));
            notify?.("已移除只读扫描根：" + value);
            onChanged?.();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: "安装根与环境 · " + (initial.displayName || initial.id),
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: busy,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "保存配置",
              ),
            ),
          },
          h(
            "div",
            {
              className: "dsh-env-install-target dsh-env-root-summary",
              style: { marginBottom: "10px" },
            },
            h(
              "div",
              null,
              "当前生效根：",
              h(
                "code",
                {
                  className: "dsh-env-code",
                  title: initial.root || "",
                },
                initial.root || "—",
              ),
              " · " + currentAdapter,
            ),
            currentAdapter !== "native"
              ? h(
                  "div",
                  null,
                  "外部管理器根：",
                  h(
                    "code",
                    {
                      className: "dsh-env-code",
                      title: adapterRoot,
                    },
                    adapterRoot || "—",
                  ),
                )
              : null,
            h(
              "div",
              null,
              "内置安装/下载回退根：",
              h(
                "code",
                {
                  className: "dsh-env-code",
                  title: nativeRoot,
                },
                nativeRoot || "—",
              ),
              nativeInstalled.length ? " · 已有 " + nativeInstalled.length + " 个内置版本" : "",
            ),
            nativeInstalled.length
              ? h(
                  "div",
                  { className: "dsh-env-muted" },
                  "内置根已有版本：" + nativeInstalled.join("、"),
                )
              : null,
            previewAdapter !== currentAdapter
              ? h(
                  "div",
                  { className: "dsh-env-muted" },
                  "保存后切换为：" +
                    adapterLabel(previewAdapter) +
                    (previewAdapter === "native" && previewRoot
                      ? "，新版本写入 " + previewRoot
                      : ""),
                )
              : null,
          ),
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginBottom: "10px" },
            },
            rootEditable
              ? "覆盖只影响后续安装与扫描，旧根里的版本不会自动移动；清空并保存可恢复默认根。"
              : "当前主安装根由外部管理器持有；外部安装失败时，内置下载会写入上方的内置下载/回退根。可添加只读扫描根，或把安装方式切换为内置后自定义主根。",
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "安装方式"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: adapter,
                onChange: (event) => setAdapter(event.target.value),
              },
              adapterOptions.map((value) =>
                h(
                  "option",
                  {
                    key: value,
                    value,
                  },
                  getLocale() === "en" ? translateText(adapterLabel(value)) : adapterLabel(value),
                ),
              ),
            ),
            adapter === "native" && initial.id === "rust"
              ? h(
                  "div",
                  { className: "dsh-env-muted" },
                  "Rust 未配置内置版本源；内置模式仅使用主根与附加根中已有的版本，外部工具链可通过附加扫描根只读查看。",
                )
              : h(
                  "div",
                  { className: "dsh-env-muted" },
                  "自动会优先使用已安装的外部管理器；内置模式使用插件自己的下载与目录。",
                ),
          ),
          rootEditable
            ? h(
                "div",
                { className: "dsh-env-field" },
                h("label", null, "主安装根目录"),
                h("input", {
                  className: "dsh-env-input",
                  value: root,
                  placeholder: "D:\\SDK 或 ~/sdk；留空恢复默认",
                  onChange: (event) => setRoot(event.target.value),
                }),
                h(
                  "div",
                  {
                    className: "dsh-env-muted",
                    title: defaultRoot,
                  },
                  "默认根：" + (defaultRoot || "—"),
                ),
                h(
                  "div",
                  {
                    className: "dsh-env-muted",
                    title: previewRoot,
                  },
                  "新版本写入：" + (previewRoot || "—") + " / <版本>",
                ),
              )
            : null,
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "Home 环境变量"),
            h(
              "div",
              {
                style: {
                  display: "flex",
                  gap: "6px",
                  alignItems: "center",
                },
              },
              h("input", {
                className: "dsh-env-input grow",
                value: envKey,
                placeholder: defaultEnvKey || "例如 NODE_HOME",
                onChange: (event) => setEnvKey(event.target.value),
              }),
              defaultEnvKey && envKey.trim() && envKey.trim() !== defaultEnvKey
                ? h(
                    "button",
                    {
                      className: "dsh-env-btn",
                      type: "button",
                      disabled: busy,
                      onClick: () => setEnvKey(defaultEnvKey),
                    },
                    t("runtimes.useOtherEnvKey", { envKey: defaultEnvKey }),
                  )
                : null,
            ),
            h(
              "div",
              { className: "dsh-env-muted" },
              "默认变量：" + (defaultEnvKey || "—") + "。留空恢复默认变量。",
            ),
            h(
              "div",
              { className: "dsh-env-muted" },
              "更改 Home 变量后，请重新切换一次版本以按新变量名写入环境变量与 PATH；旧变量不会自动删除，旧默认 DSH_*_HOME 路径段会在重新激活时自动清理。",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "附加只读扫描根"),
            additional.length
              ? h(
                  "div",
                  {
                    className: "dsh-env-chips",
                    style: { marginBottom: "6px" },
                  },
                  additional.map((item) =>
                    h(
                      "span",
                      {
                        className: "dsh-env-chip",
                        key: item,
                        title: item,
                      },
                      item,
                      extraRoots.includes(item)
                        ? h(
                            "button",
                            {
                              className: "dsh-env-btn ghost danger",
                              style: {
                                marginLeft: "5px",
                                padding: "1px 5px",
                              },
                              disabled: busy,
                              onClick: () => removeRoot(item),
                              title: "移除这个扫描根",
                            },
                            "×",
                          )
                        : h("span", { className: "dsh-env-muted" }, " Config"),
                    ),
                  ),
                )
              : h("div", { className: "dsh-env-muted" }, "尚未配置附加根。"),
            h(
              "div",
              {
                style: {
                  display: "flex",
                  gap: "6px",
                },
              },
              h("input", {
                className: "dsh-env-input grow",
                value: additionalRoot,
                placeholder: "例如 D:\\other-jdks；只扫描，不写入",
                onChange: (event) => setAdditionalRoot(event.target.value),
              }),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: addRoot,
                  disabled: busy || !additionalRoot.trim(),
                },
                "添加",
              ),
            ),
          ),
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
        );
      }
      return RuntimeRootModal;
    }
    // src/client/components/runtime-select-modal.ts
    function createRuntimeSelectModal(ui) {
      const { React, h, useState, callTool, Modal } = ui;
      function RuntimeSelectModal(props) {
        const { runtimes, onClose, onDone } = props;
        const [checked, setChecked] = useState(
          () =>
            new Set((runtimes || []).filter((row) => row.selected !== false).map((row) => row.id)),
        );
        const [query, setQuery] = useState("");
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const busyRef = React.useRef(false);
        const needle = query.trim().toLowerCase();
        const visibleRows = (runtimes || []).filter(
          (row) =>
            !needle ||
            (String(row.id) + " " + String(row.displayName || "") + " " + String(row.adapter || ""))
              .toLowerCase()
              .includes(needle),
        );
        const toggle = (id) => {
          setChecked((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        };
        const selectVisible = () => {
          setChecked((current) => {
            const next = new Set(current);
            for (const row of visibleRows) next.add(row.id);
            return next;
          });
        };
        const clearVisible = () => {
          setChecked((current) => {
            const next = new Set(current);
            for (const row of visibleRows) next.delete(row.id);
            return next;
          });
        };
        const submit = async () => {
          if (busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          setError("");
          try {
            const result = await callTool("runtime_select", {
              runtimeIds: (runtimes || []).map((row) => row.id).filter((id) => checked.has(id)),
            });
            onDone(`已选择 ${(result?.selected || []).length} 个运行环境`);
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: "自选运行环境",
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: busy,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "保存",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-muted" },
            "只记录需要管理的运行时；未安装的版本不会被自动安装，安装仍需在版本列表里手动触发。",
          ),
          h(
            "div",
            {
              className: "dsh-env-toolbar",
              style: { marginTop: "10px" },
            },
            h("input", {
              className: "dsh-env-input grow",
              value: query,
              placeholder: "搜索运行时",
              "aria-label": "搜索运行时",
              onChange: (event) => setQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  setQuery("");
                }
              },
            }),
            h(
              "button",
              {
                className: "dsh-env-link",
                type: "button",
                disabled: busy,
                onClick: selectVisible,
              },
              "全选",
            ),
            h(
              "button",
              {
                className: "dsh-env-link",
                type: "button",
                disabled: busy,
                onClick: clearVisible,
              },
              "清空",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-select-list" },
            visibleRows.length
              ? visibleRows.map((row) =>
                  h(
                    "label",
                    {
                      className: "dsh-env-field dsh-env-select-row",
                      key: row.id,
                      style: {
                        flexDirection: "row",
                        gap: "8px",
                      },
                    },
                    h("input", {
                      type: "checkbox",
                      checked: checked.has(row.id),
                      onChange: () => toggle(row.id),
                    }),
                    h(
                      "span",
                      null,
                      `${row.displayName || row.id} · ${row.adapter || "native"} · ${(row.installed || []).length ? `${row.installed.length} 个已安装` : "尚未安装"}`,
                    ),
                  ),
                )
              : h("div", { className: "dsh-env-empty" }, "没有匹配的运行时。"),
          ),
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
        );
      }
      return RuntimeSelectModal;
    }
    // src/client/components/runtime-editor.ts
    function createRuntimeEditor(ui) {
      return {
        RuntimeSelectModal: createRuntimeSelectModal(ui),
        RuntimeAddModal: createRuntimeAddModal(ui),
        RuntimeRootModal: createRuntimeRootModal(ui),
      };
    }
    // src/client/components/runtime-signature-fields.ts
    var SOURCE_FORMATS = [
      "json",
      "node",
      "go",
      "npm",
      "maven",
      "gradle",
      "adoptium",
      "python",
      "text",
      "github",
      "html",
    ];
    /** Human labels for the server-side SourceFormat union. */
    var SOURCE_FORMAT_LABELS = {
      json: "json · 通用数组",
      node: "node · Node 官方",
      go: "go · Go 官方",
      npm: "npm · registry",
      maven: "maven · metadata",
      gradle: "gradle · services",
      adoptium: "adoptium · API",
      python: "python · python-build-standalone",
      text: "text · 文本清单",
      github: "github · Releases",
      html: "html · 页面链接",
    };
    /** Normalize keyring rows for the flat tool parameters; drop empty keys. */
    function cleanSignatureKeys(value) {
      return (Array.isArray(value) ? value : [])
        .map((key) => ({
          ...(String(key?.id ?? "").trim() ? { id: String(key.id).trim() } : {}),
          publicKey: String(key?.publicKey ?? "").trim(),
          ...(String(key?.notAfter ?? "").trim() ? { notAfter: String(key.notAfter).trim() } : {}),
          ...(key?.revoked === true ? { revoked: true } : {}),
        }))
        .filter((key) => key.publicKey);
    }
    /** Active trusted keys of one signature spec: the primary plus unrevoked rows. */
    function signatureKeyCount(spec) {
      if (!spec) return 0;
      const rows = Array.isArray(spec.publicKeys) ? spec.publicKeys : [];
      return (
        (String(spec.publicKey ?? "").trim() ? 1 : 0) +
        rows.filter((key) => key?.revoked !== true).length
      );
    }
    function createSignatureFields(ui) {
      const { h } = ui;
      function renderSignatureFields(form, setForm, field, title, hint, allowManifest = false) {
        const update = (patch) => {
          setForm((current) => {
            const existing = current[field] ?? {};
            const signature = {
              algorithm: existing.algorithm ?? "ed25519-sha256",
              publicKey: existing.publicKey ?? "",
              url: existing.url ?? "",
              format: existing.format ?? "raw",
              ...(existing.publicKeys ? { publicKeys: existing.publicKeys } : {}),
              ...(existing.maxValidityMs !== void 0
                ? { maxValidityMs: existing.maxValidityMs }
                : {}),
              ...(existing.revokedKeyIds ? { revokedKeyIds: existing.revokedKeyIds } : {}),
              ...(existing.threshold !== void 0 ? { threshold: existing.threshold } : {}),
              ...(existing.gpgKeyring ? { gpgKeyring: existing.gpgKeyring } : {}),
              ...(existing.gpgHome ? { gpgHome: existing.gpgHome } : {}),
              ...patch,
            };
            const hasKeyRows =
              Array.isArray(signature.publicKeys) && signature.publicKeys.length > 0;
            const meaningful =
              String(signature.publicKey).trim() ||
              String(signature.url).trim() ||
              hasKeyRows ||
              signature.format === "manifest" ||
              signature.maxValidityMs !== void 0 ||
              signature.threshold !== void 0 ||
              (Array.isArray(signature.revokedKeyIds) && signature.revokedKeyIds.length > 0) ||
              String(signature.gpgKeyring ?? "").trim() !== "";
            return {
              ...current,
              [field]: meaningful ? signature : void 0,
            };
          });
        };
        const keys = Array.isArray(form[field]?.publicKeys) ? form[field].publicKeys : [];
        const setKeys = (next) => update({ publicKeys: next });
        return h(
          "div",
          {
            style: {
              display: "grid",
              gap: "8px",
            },
          },
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, `${title}公钥（可选）`),
            h("textarea", {
              className: "dsh-env-input",
              rows: 2,
              value: form[field]?.publicKey ?? "",
              placeholder: "PEM SPKI 或 base64 原始 32 字节公钥",
              onChange: (event) => update({ publicKey: event.target.value }),
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, `${title}附加公钥（轮换，可选）`),
            keys.map((key, index) =>
              h(
                "div",
                {
                  key: index,
                  style: {
                    display: "grid",
                    gap: "4px",
                    marginBottom: "6px",
                  },
                },
                h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      gap: "4px",
                    },
                  },
                  h("input", {
                    className: "dsh-env-input",
                    value: key.id ?? "",
                    placeholder: "密钥 id（可选，如 2026-a）",
                    onChange: (event) =>
                      setKeys(
                        keys.map((row, i) =>
                          i === index
                            ? {
                                ...row,
                                id: event.target.value,
                              }
                            : row,
                        ),
                      ),
                  }),
                  h(
                    "button",
                    {
                      className: "dsh-env-btn ghost danger",
                      onClick: () => setKeys(keys.filter((_, i) => i !== index)),
                    },
                    "移除",
                  ),
                ),
                h("textarea", {
                  className: "dsh-env-input",
                  rows: 2,
                  value: key.publicKey ?? "",
                  placeholder: "PEM SPKI 或 base64 原始 32 字节公钥",
                  onChange: (event) =>
                    setKeys(
                      keys.map((row, i) =>
                        i === index
                          ? {
                              ...row,
                              publicKey: event.target.value,
                            }
                          : row,
                      ),
                    ),
                }),
                h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      gap: "8px",
                      alignItems: "center",
                    },
                  },
                  h(
                    "label",
                    {
                      style: {
                        display: "flex",
                        gap: "4px",
                        alignItems: "center",
                        whiteSpace: "nowrap",
                      },
                    },
                    h("input", {
                      type: "checkbox",
                      checked: key.revoked === true,
                      onChange: (event) =>
                        setKeys(
                          keys.map((row, i) =>
                            i === index
                              ? {
                                  ...row,
                                  revoked: event.target.checked,
                                }
                              : row,
                          ),
                        ),
                    }),
                    "已吊销",
                  ),
                  h("input", {
                    className: "dsh-env-input",
                    value: key.notAfter ?? "",
                    placeholder: "失效时间 ISO（可选，如 2027-01-01T00:00:00.000Z）",
                    onChange: (event) =>
                      setKeys(
                        keys.map((row, i) =>
                          i === index
                            ? {
                                ...row,
                                notAfter: event.target.value,
                              }
                            : row,
                        ),
                      ),
                  }),
                ),
              ),
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () =>
                  setKeys([
                    ...keys,
                    {
                      id: "",
                      publicKey: "",
                    },
                  ]),
              },
              "添加公钥",
            ),
            h(
              "span",
              { className: "dsh-env-muted" },
              "任一未吊销且未过期的公钥验签通过即可；含主公钥最多 8 把。",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, `${title}地址模板（可选）`),
            h("input", {
              className: "dsh-env-input",
              value: form[field]?.url ?? "",
              placeholder: "{url}.sig",
              onChange: (event) => update({ url: event.target.value }),
            }),
            h("span", { className: "dsh-env-muted" }, hint),
          ),
          allowManifest
            ? h(
                "div",
                { className: "dsh-env-field" },
                h("label", null, "索引签名格式"),
                h(
                  "select",
                  {
                    className: "dsh-env-input",
                    value: form[field]?.format ?? "raw",
                    onChange: (event) => {
                      const format = event.target.value;
                      update(
                        format === "manifest"
                          ? { format }
                          : {
                              format,
                              maxValidityMs: void 0,
                            },
                      );
                    },
                  },
                  [
                    ["raw", "raw · 64 字节签名（默认）"],
                    ["manifest", "manifest · JSON 清单（时效 + 单调序号）"],
                  ].map(([value, label]) =>
                    h(
                      "option",
                      {
                        key: value,
                        value,
                      },
                      label,
                    ),
                  ),
                ),
              )
            : null,
          allowManifest && (form[field]?.format ?? "raw") === "manifest"
            ? h(
                "div",
                { className: "dsh-env-field" },
                h("label", null, "清单最长有效期（天，默认 30，0 为不限）"),
                h("input", {
                  className: "dsh-env-input",
                  type: "number",
                  min: 0,
                  step: 1,
                  value:
                    form[field]?.maxValidityMs !== void 0
                      ? String(form[field].maxValidityMs / 864e5)
                      : "",
                  placeholder: "30",
                  onChange: (event) => {
                    const text = String(event.target.value ?? "").trim();
                    if (!text) {
                      update({ maxValidityMs: void 0 });
                      return;
                    }
                    const days = Number(text);
                    update({
                      maxValidityMs:
                        Number.isFinite(days) && days >= 0 ? Math.round(days * 864e5) : void 0,
                    });
                  },
                }),
                h(
                  "span",
                  { className: "dsh-env-muted" },
                  "限制签发窗口 expiresAt - issuedAt；超过上限的清单会被拒绝。",
                ),
              )
            : null,
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, `${title}阈值（M-of-N，1-8，默认 1）`),
            h("input", {
              className: "dsh-env-input",
              type: "number",
              min: 1,
              max: 8,
              step: 1,
              value: form[field]?.threshold !== void 0 ? String(form[field].threshold) : "",
              placeholder: "1",
              onChange: (event) => {
                const text = String(event.target.value ?? "").trim();
                if (!text) {
                  update({ threshold: void 0 });
                  return;
                }
                const count = Number(text);
                update({
                  threshold: Number.isInteger(count) && count >= 1 && count <= 8 ? count : void 0,
                });
              },
            }),
            h(
              "span",
              { className: "dsh-env-muted" },
              "大于 1 时需多把不同活跃钥共同验签（仅 raw Ed25519）；清单与 GPG 保持单签。",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, `${title}吊销列表（密钥 id，逗号分隔）`),
            h("input", {
              className: "dsh-env-input",
              value: (form[field]?.revokedKeyIds ?? []).join(", "),
              placeholder: "2025-a, 2025-b",
              onChange: (event) => {
                const rows = String(event.target.value ?? "")
                  .split(",")
                  .map((item) => item.trim())
                  .filter(Boolean);
                update({ revokedKeyIds: rows.length ? rows : void 0 });
              },
            }),
            h(
              "span",
              { className: "dsh-env-muted" },
              "离线吊销列表：列出的密钥 id 永不验签，无需逐把标记 revoked。",
            ),
          ),
          field === "signature"
            ? h(
                "div",
                { className: "dsh-env-field" },
                h("label", null, "归档签名算法"),
                h(
                  "select",
                  {
                    className: "dsh-env-input",
                    value: form[field]?.algorithm ?? "ed25519-sha256",
                    onChange: (event) => update({ algorithm: event.target.value }),
                  },
                  [
                    ["ed25519-sha256", "ed25519-sha256 · 内置验签"],
                    ["gpg", "gpg · 系统 gpg + 受信 keyring"],
                  ].map(([value, label]) =>
                    h(
                      "option",
                      {
                        key: value,
                        value,
                      },
                      label,
                    ),
                  ),
                ),
                (form[field]?.algorithm ?? "ed25519-sha256") === "gpg"
                  ? h("input", {
                      className: "dsh-env-input",
                      value: form[field]?.gpgKeyring ?? "",
                      placeholder: "GPG keyring 路径（受信公钥环文件）",
                      onChange: (event) => update({ gpgKeyring: event.target.value }),
                    })
                  : null,
                h(
                  "span",
                  { className: "dsh-env-muted" },
                  "GPG 仅用于归档分离签名；缺少 gpg 或 keyring 时失败关闭。",
                ),
              )
            : null,
        );
      }
      return renderSignatureFields;
    }
    // src/client/components/runtime-sources-io.ts
    function buildSourceAddArgs(runtimeId, form) {
      const signatureKeys = cleanSignatureKeys(form.signature?.publicKeys);
      const indexKeys = cleanSignatureKeys(form.indexSignature?.publicKeys);
      return {
        runtimeId,
        id: form.id.trim(),
        url: form.url.trim(),
        format: form.format,
        kind: form.kind,
        checksumPolicy: form.checksumPolicy,
        ...(form.signature
          ? {
              signatureAlgorithm: form.signature.algorithm,
              signaturePublicKey: form.signature.publicKey,
              signatureUrl: form.signature.url,
              ...(signatureKeys.length ? { signaturePublicKeys: signatureKeys } : {}),
              ...(form.signature.threshold !== void 0
                ? { signatureThreshold: form.signature.threshold }
                : {}),
              ...(form.signature.revokedKeyIds?.length
                ? { signatureRevokedKeyIds: form.signature.revokedKeyIds }
                : {}),
              ...(form.signature.gpgKeyring
                ? { signatureGpgKeyring: form.signature.gpgKeyring }
                : {}),
              ...(form.signature.gpgHome ? { signatureGpgHome: form.signature.gpgHome } : {}),
            }
          : {}),
        ...(form.indexSignature
          ? {
              indexSignatureAlgorithm: form.indexSignature.algorithm,
              indexSignaturePublicKey: form.indexSignature.publicKey,
              indexSignatureUrl: form.indexSignature.url,
              indexSignatureFormat: form.indexSignature.format ?? "raw",
              ...(indexKeys.length ? { indexSignaturePublicKeys: indexKeys } : {}),
              ...(form.indexSignature.maxValidityMs !== void 0
                ? { indexSignatureMaxValidityMs: form.indexSignature.maxValidityMs }
                : {}),
              ...(form.indexSignature.threshold !== void 0
                ? { indexSignatureThreshold: form.indexSignature.threshold }
                : {}),
              ...(form.indexSignature.revokedKeyIds?.length
                ? { indexSignatureRevokedKeyIds: form.indexSignature.revokedKeyIds }
                : {}),
            }
          : {}),
      };
    }
    function exportUserSources(rows) {
      const userRows = rows.filter((row) => !row.builtin);
      if (!userRows.length) return null;
      const text = `${JSON.stringify(
        userRows.map(({ id, url, format, kind, checksumPolicy, signature, indexSignature }) => ({
          id,
          url,
          format,
          kind,
          checksumPolicy,
          ...(signature ? { signature } : {}),
          ...(indexSignature ? { indexSignature } : {}),
        })),
        null,
        2,
      )}\n`;
      return {
        count: userRows.length,
        text,
      };
    }
    function buildSourceImportArgs(runtimeId, raw) {
      return {
        runtimeId,
        id: String(raw?.id ?? "").trim(),
        url: String(raw?.url ?? "").trim(),
        format: String(raw?.format ?? "json").trim() || "json",
        kind: String(raw?.kind ?? "custom"),
        checksumPolicy: String(raw?.checksumPolicy ?? "inherit"),
        ...(raw?.signature && typeof raw.signature === "object"
          ? {
              signatureAlgorithm: String(raw.signature.algorithm ?? ""),
              signaturePublicKey: String(raw.signature.publicKey ?? ""),
              signatureUrl: String(raw.signature.url ?? ""),
              ...(Array.isArray(raw.signature.publicKeys) && raw.signature.publicKeys.length
                ? { signaturePublicKeys: raw.signature.publicKeys }
                : {}),
              ...(typeof raw.signature.threshold === "number"
                ? { signatureThreshold: raw.signature.threshold }
                : {}),
              ...(Array.isArray(raw.signature.revokedKeyIds) && raw.signature.revokedKeyIds.length
                ? { signatureRevokedKeyIds: raw.signature.revokedKeyIds }
                : {}),
              ...(raw.signature.gpgKeyring
                ? { signatureGpgKeyring: String(raw.signature.gpgKeyring) }
                : {}),
              ...(raw.signature.gpgHome ? { signatureGpgHome: String(raw.signature.gpgHome) } : {}),
            }
          : {}),
        ...(raw?.indexSignature && typeof raw.indexSignature === "object"
          ? {
              indexSignatureAlgorithm: String(raw.indexSignature.algorithm ?? ""),
              indexSignaturePublicKey: String(raw.indexSignature.publicKey ?? ""),
              indexSignatureUrl: String(raw.indexSignature.url ?? ""),
              indexSignatureFormat: String(raw.indexSignature.format ?? "raw"),
              ...(Array.isArray(raw.indexSignature.publicKeys) &&
              raw.indexSignature.publicKeys.length
                ? { indexSignaturePublicKeys: raw.indexSignature.publicKeys }
                : {}),
              ...(typeof raw.indexSignature.maxValidityMs === "number"
                ? { indexSignatureMaxValidityMs: raw.indexSignature.maxValidityMs }
                : {}),
              ...(typeof raw.indexSignature.threshold === "number"
                ? { indexSignatureThreshold: raw.indexSignature.threshold }
                : {}),
              ...(Array.isArray(raw.indexSignature.revokedKeyIds) &&
              raw.indexSignature.revokedKeyIds.length
                ? { indexSignatureRevokedKeyIds: raw.indexSignature.revokedKeyIds }
                : {}),
            }
          : {}),
      };
    }
    function validateImportRow(raw) {
      const id = String(raw?.id ?? "").trim();
      const url = String(raw?.url ?? "").trim();
      const format = String(raw?.format ?? "json").trim() || "json";
      if (!id || !url) return { error: "缺少 id 或 url" };
      if (!SOURCE_FORMATS.includes(format)) return { error: `${id}: 不支持的格式 ${format}` };
      return {
        id,
        url,
        format,
      };
    }
    // src/client/components/runtime-sources-table.ts
    function renderSourcesTable(props) {
      const {
        h,
        badge,
        rows,
        probes,
        locked,
        pendingRemove,
        setPendingRemove,
        test,
        edit,
        remove,
      } = props;
      return rows.length
        ? h(
            "table",
            { className: "dsh-env-table" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", null, "id"),
                h("th", null, "格式"),
                h("th", null, "校验"),
                h("th", null, "签名"),
                h("th", null, "URL"),
                h("th", null, "探测"),
                h("th", null, ""),
              ),
            ),
            h(
              "tbody",
              null,
              rows.map((row) =>
                h(
                  "tr",
                  { key: row.id },
                  h("td", null, row.id, row.builtin ? badge("内置", "path") : null),
                  h("td", null, row.format || "json"),
                  h("td", null, row.checksumPolicy || "inherit"),
                  h(
                    "td",
                    null,
                    row.signature || row.indexSignature
                      ? h(
                          "div",
                          {
                            style: {
                              display: "flex",
                              gap: "4px",
                              flexWrap: "wrap",
                            },
                          },
                          row.signature
                            ? h(
                                "span",
                                {
                                  key: "archive",
                                  className: "dsh-env-badge path",
                                  title: row.signature.url,
                                },
                                `归档 ${row.signature.algorithm || "signed"}${signatureKeyCount(row.signature) > 1 ? ` ×${signatureKeyCount(row.signature)}` : ""}`,
                              )
                            : null,
                          row.indexSignature
                            ? h(
                                "span",
                                {
                                  key: "index",
                                  className: "dsh-env-badge path",
                                  title: row.indexSignature.url,
                                },
                                `索引${row.indexSignature.format === "manifest" ? "清单" : ""} ${row.indexSignature.algorithm || "signed"}${signatureKeyCount(row.indexSignature) > 1 ? ` ×${signatureKeyCount(row.indexSignature)}` : ""}`,
                              )
                            : null,
                        )
                      : h("span", { className: "dsh-env-muted" }, "—"),
                  ),
                  h("td", { style: { wordBreak: "break-all" } }, row.url),
                  h(
                    "td",
                    null,
                    h(
                      "div",
                      {
                        style: {
                          display: "flex",
                          gap: "6px",
                          alignItems: "center",
                          flexWrap: "wrap",
                        },
                      },
                      probes[row.id]
                        ? probes[row.id].ok
                          ? h(
                              "span",
                              null,
                              `${probes[row.id].count} 条${probes[row.id].latencyMs !== void 0 ? ` · ${Math.round(probes[row.id].latencyMs)} ms` : ""}`,
                            )
                          : h(
                              "span",
                              {
                                className: "dsh-env-badge warn",
                                title: probes[row.id].error || "失败",
                              },
                              probes[row.id].error || "失败",
                            )
                        : row.health
                          ? h(
                              "span",
                              {
                                className: `dsh-env-badge ${row.health.ok ? "path" : "warn"}`,
                                title:
                                  row.health.error ||
                                  `最近探测 ${new Date(row.health.at).toLocaleString()}${row.health.latencyMs !== void 0 ? ` · ${Math.round(row.health.latencyMs)} ms` : ""}`,
                              },
                              `${row.health.ok ? `正常${row.health.latencyMs !== void 0 ? ` · ${Math.round(row.health.latencyMs)} ms` : ""}` : row.health.stale ? "缓存" : "失败"}`,
                            )
                          : null,
                      h(
                        "button",
                        {
                          className: "dsh-env-link",
                          onClick: () => test(row.id),
                          disabled: locked,
                        },
                        probes[row.id] || row.health ? "重测" : "测试",
                      ),
                    ),
                  ),
                  h(
                    "td",
                    null,
                    row.builtin
                      ? h("span", { className: "dsh-env-muted" }, "Config")
                      : h(
                          "div",
                          {
                            style: {
                              display: "flex",
                              gap: "4px",
                              flexWrap: "wrap",
                            },
                          },
                          pendingRemove === row.id
                            ? [
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost danger",
                                    key: "confirm",
                                    onClick: () => remove(row.id),
                                    disabled: locked,
                                  },
                                  "确认删除",
                                ),
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    key: "cancel",
                                    onClick: () => setPendingRemove(""),
                                    disabled: locked,
                                  },
                                  "取消",
                                ),
                              ]
                            : [
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    key: "edit",
                                    onClick: () => edit(row),
                                    disabled: locked,
                                  },
                                  "编辑",
                                ),
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost danger",
                                    key: "delete",
                                    onClick: () => setPendingRemove(row.id),
                                    disabled: locked,
                                  },
                                  "删除",
                                ),
                              ],
                        ),
                  ),
                ),
              ),
            ),
          )
        : h("div", { className: "dsh-env-empty" }, "暂无版本源。");
    }
    // src/client/components/runtime-sources.ts
    function createRuntimeSources(ui) {
      const { h, badge, useCallback, useEffect, useState, callTool, icon, Modal, downloadText } =
        ui;
      const renderSignatureFields = createSignatureFields(ui);
      function RuntimeSourcesModal(props) {
        const { runtimeId, onClose } = props;
        const [rows, setRows] = useState([]);
        const [form, setForm] = useState({
          id: "",
          url: "",
          format: "json",
          kind: "custom",
          checksumPolicy: "inherit",
          signature: void 0,
          indexSignature: void 0,
        });
        const [probes, setProbes] = useState({});
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const [notice, setNotice] = useState("");
        const [pendingRemove, setPendingRemove] = useState("");
        const [editing, setEditing] = useState("");
        const [importText, setImportText] = useState("");
        const [importing, setImporting] = useState(false);
        const locked = busy || importing;
        const load = useCallback(async () => {
          try {
            const data = await callTool("source_list", { runtimeId });
            setRows(Array.isArray(data?.sources) ? data.sources : []);
          } catch (reason) {
            setError(errorText(reason));
          }
        }, [runtimeId]);
        useEffect(() => {
          load();
        }, [load]);
        const edit = (row) => {
          const withKeys = (spec) =>
            spec
              ? {
                  ...spec,
                  format: spec.format ?? "raw",
                  publicKeys: (Array.isArray(spec.publicKeys) ? spec.publicKeys : []).map(
                    (key) => ({
                      id: key?.id ?? "",
                      publicKey: key?.publicKey ?? "",
                      ...(key?.notAfter ? { notAfter: key.notAfter } : {}),
                      ...(key?.revoked === true ? { revoked: true } : {}),
                    }),
                  ),
                }
              : void 0;
          setForm({
            id: row.id,
            url: row.url,
            format: row.format || "json",
            kind: row.kind || "custom",
            checksumPolicy: row.checksumPolicy || "inherit",
            signature: withKeys(row.signature),
            indexSignature: withKeys(row.indexSignature),
          });
          setEditing(row.id);
          setPendingRemove("");
          setError("");
          setNotice(`正在编辑 ${row.id}；修改后保存会覆盖该用户源。`);
        };
        const save = async () => {
          if (!form.id.trim() || !form.url.trim()) {
            setError("源 id 与 URL 都不能为空");
            return;
          }
          setBusy(true);
          setError("");
          try {
            await callTool("source_add", buildSourceAddArgs(runtimeId, form));
            setNotice(`${editing ? "已更新" : "已保存"}版本源 ${form.id.trim()}`);
            setEditing("");
            await load();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const test = async (sourceId) => {
          setBusy(true);
          setError("");
          try {
            const result = await callTool("source_test", {
              runtimeId,
              sourceId,
            });
            const next = {};
            for (const row of result?.probes || []) next[row.id] = row;
            setProbes((current) => ({
              ...current,
              ...next,
            }));
            setNotice("已探测版本源");
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const remove = async (sourceId) => {
          setBusy(true);
          setError("");
          try {
            await callTool("source_remove", {
              runtimeId,
              sourceId,
            });
            setNotice(`已删除版本源 ${sourceId}`);
            setPendingRemove("");
            if (editing === sourceId) {
              setEditing("");
              setForm({
                id: "",
                url: "",
                format: "json",
                kind: "custom",
                checksumPolicy: "inherit",
                signature: void 0,
                indexSignature: void 0,
              });
            }
            await load();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const exportSources = () => {
          const exported = exportUserSources(rows);
          if (!exported) {
            setNotice("没有可导出的用户源。");
            return;
          }
          downloadText(`${runtimeId}-sources.json`, exported.text);
          setNotice(`已导出 ${exported.count} 个用户源`);
        };
        const importSources = async () => {
          let parsed;
          try {
            parsed = JSON.parse(importText);
          } catch (reason) {
            setError(`JSON 解析失败：${errorText(reason)}`);
            return;
          }
          const list = Array.isArray(parsed) ? parsed : parsed?.sources;
          if (!Array.isArray(list) || list.length === 0) {
            setError("导入内容需要一个非空的数组，或 { sources: [...] }");
            return;
          }
          setImporting(true);
          setError("");
          const skipped = [];
          const failed = [];
          let saved = 0;
          for (const raw of list) {
            const checked = validateImportRow(raw);
            if ("error" in checked) {
              failed.push(checked.error);
              continue;
            }
            const { id } = checked;
            if (rows.some((row) => row.builtin && row.id === id)) {
              skipped.push(id);
              continue;
            }
            try {
              await callTool("source_add", buildSourceImportArgs(runtimeId, raw));
              saved += 1;
            } catch (reason) {
              failed.push(`${id}: ${errorText(reason)}`);
            }
          }
          setImporting(false);
          await load();
          const notes = [`已导入 ${saved} 个源`];
          if (skipped.length) notes.push(`跳过内置 id：${skipped.join("、")}`);
          if (failed.length) notes.push(`失败：${failed.join("；")}`);
          if (saved > 0) setNotice(notes.join("；"));
          else setError(notes.join("；"));
        };
        return h(
          Modal,
          {
            title: `${runtimeId} 版本源`,
            onClose,
            dismissible: !locked,
            wide: true,
            footer: h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: onClose,
                disabled: busy || importing,
              },
              "关闭",
            ),
          },
          h(
            "div",
            { className: "dsh-env-muted" },
            "内置源只读；同 id 再保存会覆盖用户源。探测只发 HTTP 请求，不写磁盘。",
          ),
          renderSourcesTable({
            h,
            badge,
            rows,
            probes,
            locked,
            pendingRemove,
            setPendingRemove,
            test,
            edit,
            remove,
          }),
          h(
            "div",
            {
              className: "dsh-env-section-title",
              style: { marginTop: "12px" },
            },
            editing ? `编辑用户源 ${editing}` : "新增或覆盖用户源",
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "源 id"),
            h("input", {
              className: "dsh-env-input",
              value: form.id,
              onChange: (event) =>
                setForm((current) => ({
                  ...current,
                  id: event.target.value,
                })),
              placeholder: "例如 mirror",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "URL"),
            h("input", {
              className: "dsh-env-input",
              value: form.url,
              onChange: (event) =>
                setForm((current) => ({
                  ...current,
                  url: event.target.value,
                })),
              placeholder: "https://example.test/index.json",
            }),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "格式"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: form.format,
                onChange: (event) =>
                  setForm((current) => ({
                    ...current,
                    format: event.target.value,
                  })),
              },
              SOURCE_FORMATS.map((value) =>
                h(
                  "option",
                  {
                    key: value,
                    value,
                  },
                  SOURCE_FORMAT_LABELS[value] ?? value,
                ),
              ),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "类型"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: form.kind,
                onChange: (event) =>
                  setForm((current) => ({
                    ...current,
                    kind: event.target.value,
                  })),
              },
              ["custom", "mirror", "official"].map((value) =>
                h(
                  "option",
                  {
                    key: value,
                    value,
                  },
                  value,
                ),
              ),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "校验策略"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: form.checksumPolicy,
                onChange: (event) =>
                  setForm((current) => ({
                    ...current,
                    checksumPolicy: event.target.value,
                  })),
              },
              [
                ["inherit", "inherit · 跟随服务配置"],
                ["warn", "warn · 缺失哈希只告警"],
                ["require", "require · 缺失哈希拒绝安装"],
                ["off", "off · 不校验"],
              ].map(([value, label]) =>
                h(
                  "option",
                  {
                    key: value,
                    value,
                  },
                  label,
                ),
              ),
            ),
          ),
          renderSignatureFields(
            form,
            setForm,
            "signature",
            "归档签名",
            "配置后每个归档都必须验签；{url} 会替换为归档完整地址，例如 {url}.sig。",
          ),
          renderSignatureFields(
            form,
            setForm,
            "indexSignature",
            "索引签名",
            "配置后每个索引响应都必须验签；manifest 还校验有效期与单调序号，拒绝旧清单重放。",
            true,
          ),
          h(
            "div",
            { className: "dsh-env-toolbar" },
            h(
              "button",
              {
                className: "dsh-env-btn primary",
                onClick: save,
                disabled: locked,
              },
              editing ? "保存修改" : "保存源",
            ),
            editing
              ? h(
                  "button",
                  {
                    className: "dsh-env-btn ghost",
                    onClick: () => {
                      setEditing("");
                      setForm({
                        id: "",
                        url: "",
                        format: "json",
                        kind: "custom",
                        checksumPolicy: "inherit",
                        signature: void 0,
                        indexSignature: void 0,
                      });
                    },
                    disabled: locked,
                  },
                  "取消编辑",
                )
              : null,
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => test(void 0),
                disabled: locked,
              },
              "探测全部",
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: exportSources,
                disabled: locked,
              },
              icon("download", 12),
              "导出用户源",
            ),
          ),
          h(
            "div",
            {
              className: "dsh-env-section-title",
              style: { marginTop: "12px" },
            },
            "导入用户源",
          ),
          h("textarea", {
            className: "dsh-env-input",
            rows: 4,
            value: importText,
            placeholder: '[{"id":"mirror","url":"https://...","format":"json","kind":"mirror"}]',
            onChange: (event) => setImportText(event.target.value),
          }),
          h(
            "div",
            {
              className: "dsh-env-toolbar",
              style: { marginTop: "6px" },
            },
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: importSources,
                disabled: importing || !importText.trim(),
              },
              importing ? h("span", { className: "dsh-env-spin" }) : null,
              "执行导入",
            ),
            h("span", { className: "dsh-env-muted" }, "内置 id 自动跳过，其余按 id 覆盖保存。"),
          ),
          notice ? h("div", { className: "dsh-env-muted" }, notice) : null,
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
        );
      }
      return { RuntimeSourcesModal };
    }
    // src/client/components/runtime-import.ts
    /** Preview and apply ecosystem version pins without editing the source files. */
    function createRuntimeImport(ui) {
      const { React, h, Modal, callTool, badge, useState, useCallback, useEffect, t } = ui;
      function RuntimeImportModal(props) {
        const { cwd: initialCwd, onClose, onChanged } = props;
        const [cwd, setCwd] = useState(String(initialCwd || ""));
        const [data, setData] = useState(null);
        const [selected, setSelected] = useState([]);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const [notice, setNotice] = useState("");
        const busyRef = React.useRef(false);
        const initialScanned = React.useRef(false);
        const scan = useCallback(
          async (rawCwd) => {
            if (busyRef.current) return;
            busyRef.current = true;
            setBusy(true);
            setError("");
            setNotice("");
            setData(null);
            setSelected([]);
            try {
              const result = await callTool("runtime_import", {
                cwd: String(rawCwd || "").trim() || void 0,
              });
              setData(result);
              setSelected(
                (result?.pins || [])
                  .filter((row) => row.action === "use")
                  .map((row) => row.runtimeId),
              );
            } catch (reason) {
              setError(errorText(reason));
            } finally {
              busyRef.current = false;
              setBusy(false);
            }
          },
          [callTool],
        );
        useEffect(() => {
          if (initialScanned.current) return;
          initialScanned.current = true;
          scan(String(initialCwd || ""));
        }, [scan, initialCwd]);
        const apply = async () => {
          if (busyRef.current) return;
          if (selected.length === 0) {
            setError("没有可应用的已安装版本。");
            return;
          }
          busyRef.current = true;
          setBusy(true);
          setError("");
          try {
            const result = await callTool("runtime_import", {
              cwd: cwd.trim() || void 0,
              apply: true,
              runtimes: selected,
            });
            setData(result);
            const applied = (result?.applied || []).length;
            const skipped = (result?.skipped || []).length;
            setNotice(`已应用 ${applied} 个，跳过 ${skipped} 个。`);
            setSelected([]);
            onChanged?.();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        };
        const toggle = (runtimeId) => {
          setSelected((current) =>
            current.includes(runtimeId)
              ? current.filter((id) => id !== runtimeId)
              : [...current, runtimeId],
          );
        };
        const rows = data?.pins || [];
        return h(
          Modal,
          {
            title: "从项目版本文件导入",
            onClose,
            dismissible: !busy,
            wide: true,
            footer: h(
              "div",
              {
                style: {
                  display: "flex",
                  gap: "8px",
                },
              },
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: apply,
                  disabled: busy || !rows.length,
                },
                "应用已安装版本",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "关闭",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-muted" },
            "只读扫描 .nvmrc、.node-version、.python-version、.ruby-version、mise.toml、.tool-versions、rust-toolchain.toml、global.json、.sdkmanrc、.java-version、package.json 的 Volta/packageManager/engines 字段；不会修改这些文件，也不会自动安装缺失版本。",
          ),
          h(
            "div",
            {
              className: "dsh-env-toolbar",
              style: { marginTop: "8px" },
            },
            h("input", {
              className: "dsh-env-input",
              style: { flex: 1 },
              value: cwd,
              placeholder: "项目目录；留空使用宿主当前目录",
              onChange: (event) => setCwd(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Enter" && !busy) {
                  event.preventDefault();
                  scan(cwd);
                }
              },
            }),
            h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: () => void scan(cwd),
                disabled: busy,
              },
              busy ? h("span", { className: "dsh-env-spin" }) : null,
              "扫描",
            ),
          ),
          rows.length
            ? h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, ""),
                    h("th", null, "文件"),
                    h("th", null, "运行时"),
                    h("th", null, "请求"),
                    h("th", null, "已安装"),
                    h("th", null, "动作"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  rows.map((row) =>
                    h(
                      "tr",
                      { key: `${row.file}:${row.runtimeId}:${row.line || 0}` },
                      h(
                        "td",
                        null,
                        h("input", {
                          type: "checkbox",
                          checked: row.action === "use" && selected.includes(row.runtimeId),
                          disabled: busy || row.action !== "use",
                          onChange: () => toggle(row.runtimeId),
                          "aria-label": `选择 ${row.runtimeId}`,
                        }),
                      ),
                      h("td", null, row.file, row.line ? `:${row.line}` : ""),
                      h("td", null, row.runtimeId),
                      h("td", null, row.requested),
                      h(
                        "td",
                        null,
                        row.resolved
                          ? row.resolved
                          : h("span", { className: "dsh-env-muted" }, "未安装"),
                      ),
                      h(
                        "td",
                        null,
                        badge(
                          row.action === "use"
                            ? "可切换"
                            : row.action === "current"
                              ? "已是当前"
                              : row.action === "install"
                                ? "需安装"
                                : row.action === "range-unmatched"
                                  ? "范围未匹配"
                                  : row.action === "missing-runtime"
                                    ? "无此族"
                                    : "被覆盖",
                          row.action === "use"
                            ? "path"
                            : row.action === "current"
                              ? "success"
                              : "warn",
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : h(
                "div",
                { className: "dsh-env-empty" },
                busy
                  ? "扫描中…"
                  : error
                    ? t("runtime.import.scanFailed")
                    : "未发现可导入的版本文件。",
              ),
          data?.warnings?.length
            ? h("div", { className: "dsh-env-banner" }, data.warnings.join("；"))
            : null,
          notice ? h("div", { className: "dsh-env-muted" }, notice) : null,
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
        );
      }
      return { RuntimeImportModal };
    }
    // src/client/components/runtime-lockfile.ts
    /**
     * Preview, write, verify and apply the project-level portable runtime lock.
     * Export is a preview until the user explicitly clicks the write button; apply
     * only switches or installs the exact rows named in the file.
     */
    function createRuntimeLockfile(ui) {
      const { React, h, Modal, callTool, badge, useState, useCallback, t } = ui;
      function RuntimeLockfileModal(props) {
        const { cwd: initialCwd, onClose, onChanged } = props;
        const [cwd, setCwd] = useState(String(initialCwd || ""));
        const [data, setData] = useState(null);
        const [strict, setStrict] = useState(false);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const [notice, setNotice] = useState("");
        const busyRef = React.useRef(false);
        const run = useCallback(
          async (action, extra = {}) => {
            if (busyRef.current) return;
            busyRef.current = true;
            setBusy(true);
            setError("");
            setNotice("");
            try {
              const result = await callTool("runtime_lockfile", {
                action,
                ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
                ...extra,
              });
              setData(result);
              if ((action === "export" && extra.write) || (action === "apply" && extra.apply))
                onChanged?.();
              if (action === "export")
                setNotice(
                  result?.written
                    ? `已写入 ${result.file}`
                    : `预览完成：${result?.lock?.runtimes?.length || 0} 个运行时；尚未写入文件。`,
                );
              else if (action === "verify")
                setNotice(result?.found ? "校验完成，未修改任何运行时。" : "未找到锁文件。");
              else if (action === "apply") {
                const applied = (result?.applied || []).length;
                const skipped = (result?.skipped || []).length;
                setNotice(
                  extra.apply
                    ? `已应用 ${applied} 个，跳过 ${skipped} 个。`
                    : `预览完成：可应用 ${(result?.runtimes || []).filter((row) => row.action !== "ok").length} 个，尚未执行。`,
                );
              }
            } catch (reason) {
              setError(errorText(reason));
            } finally {
              busyRef.current = false;
              setBusy(false);
            }
          },
          [cwd, callTool, onChanged],
        );
        const rows = data?.runtimes || data?.lock?.runtimes || [];
        const actionLabel = (row) => {
          const action = row.action;
          if (!action) return "导出项";
          if (action === "ok") return "已是当前";
          if (action === "switch") return "可切换";
          if (action === "install") return "需安装";
          if (action === "checksum-mismatch") return "校验和不一致";
          if (action === "missing-runtime") return "无此运行时族";
          return action;
        };
        const actionKind = (row) =>
          row.action === "ok"
            ? "success"
            : row.action === "checksum-mismatch" || row.action === "missing-runtime"
              ? "error"
              : "warn";
        const checksumLabel = (row) => {
          if (row.checksum === "match") return "匹配";
          if (row.checksum === "mismatch") return "不一致";
          if (row.checksum === "unknown") return "未知";
          if (row.checksum === "missing") return "缺失";
          return row.sha256 || row.sha512 ? "已记录" : "—";
        };
        const checksumText = (row) => {
          const digest = row.sha256 || row.sha512;
          return digest ? `${digest.slice(0, 12)}…` : "";
        };
        return h(
          Modal,
          {
            title: "运行时锁文件",
            onClose,
            dismissible: !busy,
            wide: true,
            footer: h(
              "div",
              {
                style: {
                  display: "flex",
                  gap: "8px",
                  flexWrap: "wrap",
                },
              },
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: () => run("export"),
                  disabled: busy,
                },
                "预览导出",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: () => run("export", { write: true }),
                  disabled: busy,
                },
                "写入锁文件",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: () => run("verify"),
                  disabled: busy,
                },
                "校验",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: () => run("apply"),
                  disabled: busy,
                },
                "应用预览",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: () =>
                    run("apply", {
                      apply: true,
                      strict,
                    }),
                  disabled: busy,
                },
                "应用并切换",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "关闭",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-muted" },
            "锁文件记录精确版本、来源和高危校验和（SHA-256/SHA-512）。导出默认只预览，写入与切换需要显式操作；应用不会修改锁文件。",
          ),
          h(
            "div",
            {
              className: "dsh-env-toolbar",
              style: { marginTop: "8px" },
            },
            h("input", {
              className: "dsh-env-input",
              style: { flex: 1 },
              value: cwd,
              placeholder: "项目目录；留空使用宿主当前目录",
              "aria-label": t("runtime.lockfile.cwd"),
              onChange: (event) => setCwd(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Enter" && !busy) {
                  event.preventDefault();
                  run("verify");
                }
              },
            }),
            h(
              "label",
              {
                className: "dsh-env-muted",
                style: {
                  display: "flex",
                  gap: "4px",
                },
              },
              h("input", {
                type: "checkbox",
                checked: strict,
                onChange: (event) => setStrict(event.target.checked),
              }),
              "严格校验",
            ),
          ),
          rows.length
            ? h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, "运行时"),
                    h("th", null, "版本"),
                    h("th", null, "动作"),
                    h("th", null, "校验和"),
                    h("th", null, "来源"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  rows.map((row, index) =>
                    h(
                      "tr",
                      { key: `${row.id}:${row.version}:${index}` },
                      h("td", null, row.id),
                      h("td", null, row.version),
                      h("td", null, badge(actionLabel(row), actionKind(row))),
                      h(
                        "td",
                        null,
                        checksumLabel(row),
                        checksumText(row)
                          ? h("span", { className: "dsh-env-muted" }, ` ${checksumText(row)}`)
                          : null,
                      ),
                      h(
                        "td",
                        null,
                        row.sourceId || h("span", { className: "dsh-env-muted" }, "未记录"),
                      ),
                    ),
                  ),
                ),
              )
            : h(
                "div",
                { className: "dsh-env-empty" },
                busy ? "读取中…" : "点击“预览导出”或“校验”读取锁文件。",
              ),
          data?.warnings?.length
            ? h("div", { className: "dsh-env-banner" }, data.warnings.join("；"))
            : null,
          data?.applied?.length
            ? h(
                "div",
                { className: "dsh-env-muted" },
                `已应用：${data.applied.map((row) => `${row.runtimeId} ${row.version}`).join("、")}`,
              )
            : null,
          data?.skipped?.length
            ? h(
                "div",
                { className: "dsh-env-muted" },
                `跳过：${data.skipped.map((row) => `${row.runtimeId} ${row.version}`).join("、")}`,
              )
            : null,
          notice ? h("div", { className: "dsh-env-muted" }, notice) : null,
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
        );
      }
      return { RuntimeLockfileModal };
    }
    // src/client/components/toolview.ts
    /**
     * Register the `env_os` row without making the whole panel depend on the Tool
     * presentation package. A host without the keyed slot keeps its generic row.
     */
    function registerEnvOsToolview(slots, ui, disposers) {
      try {
        return slots.inject("tool.call.toolview", () => {
          try {
            const dispose = slots.register(
              {
                name: "tool.call.toolview",
                key: "env_os",
              },
              createEnvOsToolView(ui),
            );
            if (typeof dispose === "function") disposers.push(dispose);
          } catch {}
        });
      } catch {
        return;
      }
    }
    /**
     * Compact read-only card for the `env_os` wire tool. It renders only counts,
     * domain availability and scan metadata: the model never extracts a value from
     * the result. A missing or malformed payload degrades to the recorded text
     * instead of inventing a status.
     */
    function createEnvOsToolView(ui) {
      const { h, icon, badge, t, formatTime, scopeLabelOf } = ui;
      return function EnvOsToolView(props) {
        const card = envOsCardModel(props);
        const title = t("tool.os.title");
        const stateBadge =
          card.phase === "preparing"
            ? badge(t("tool.os.preparing"), "warn")
            : card.phase === "start"
              ? badge(t("tool.os.running"), "path")
              : card.error
                ? badge(t("tool.os.failed"), "error")
                : null;
        const actionBadge = badge(
          t(card.action === "import" ? "tool.os.import" : "tool.os.read"),
          "path",
        );
        const scopeBadge = card.scope ? badge(scopeLabelOf(card.scope)) : null;
        const meta = [];
        if (card.action === "import")
          meta.push(
            card.counts.applied > 0
              ? t("tool.os.appliedSummary", { applied: card.counts.applied })
              : card.planId
                ? t("tool.os.importSummary", {
                    plan: card.planId,
                    changes: card.counts.changes,
                  })
                : card.phase === "start"
                  ? t("tool.os.running")
                  : t("tool.os.importPending"),
          );
        else if (card.phase === "result")
          meta.push(
            t("tool.os.readSummary", {
              values: card.counts.values,
              differs: card.counts.differs,
              osOnly: card.counts.osOnly,
            }),
          );
        if (card.counts.duplicates > 0)
          meta.push(t("tool.os.duplicates", { count: card.counts.duplicates }));
        if (card.scan) {
          const scan = card.scan;
          if (scan.state === "error")
            meta.push(t("tool.os.scanError", { detail: scan.error || "—" }));
          else if (scan.state === "idle" || scan.state === "scanning" || scan.refreshing)
            meta.push(t("tool.os.scanRun"));
          else
            meta.push(
              t("tool.os.scan", {
                available: scan.available,
                total: scan.total,
                entries: scan.entries,
                time: scan.finishedAt ? formatTime(scan.finishedAt) : "—",
              }),
            );
        }
        const domains = card.domains.length
          ? h(
              "div",
              { className: "dsh-env-toolview-domains" },
              card.domains.map((domain) =>
                h(
                  "span",
                  {
                    key: domain.id,
                    className: `dsh-env-badge ${domain.available ? "path" : "warn"}`,
                    title: domain.available
                      ? `${domain.source ?? ""} · ${t(domain.writable ? "tool.os.writable" : "tool.os.readOnly")}`
                      : domain.reason,
                  },
                  `${osDomainLabel(domain.id)} ${domain.available ? domain.count : "—"}`,
                ),
              ),
            )
          : card.phase === "result"
            ? h("div", { className: "dsh-env-muted" }, t("tool.os.empty"))
            : null;
        return h(
          "div",
          {
            className: "dsh-env-toolview",
            "data-phase": card.phase,
            "data-tool": "env_os",
            role: "group",
            "aria-label": title,
          },
          h(
            "div",
            { className: "dsh-env-toolview-head" },
            h("span", { className: "dsh-env-toolview-title" }, icon("terminal", 15), title),
            actionBadge,
            scopeBadge,
            stateBadge,
          ),
          domains,
          meta.length > 0
            ? h(
                "div",
                { className: "dsh-env-toolview-meta" },
                meta.map((line, index) =>
                  h(
                    "span",
                    {
                      key: `${index}:${line}`,
                      className: "dsh-env-toolview-meta-item",
                    },
                    line,
                  ),
                ),
              )
            : null,
          card.error ? h("div", { className: "dsh-env-toolview-error" }, card.error) : null,
          card.malformed && card.raw
            ? h(
                "div",
                { className: "dsh-env-toolview-raw" },
                h("div", { className: "dsh-env-muted" }, t("tool.os.malformed")),
                h("pre", { className: "dsh-env-codeblock" }, card.raw.slice(0, 4e3)),
              )
            : null,
        );
      };
    }
    // src/client/components/variables-modals.ts
    function createVariablesModals(ui) {
      const {
        React,
        h,
        useCallback,
        useEffect,
        useState,
        callTool,
        icon,
        badge,
        scopeLabelOf,
        t,
        Modal,
        downloadText,
      } = ui;
      function SourcesModal(props) {
        const { scope, keyName, onClose } = props;
        const [data, setData] = useState(null);
        const [error, setError] = useState("");
        useEffect(() => {
          let active = true;
          const controller = new AbortController();
          setData(null);
          setError("");
          callTool(
            "env_get",
            {
              scope,
              key: keyName,
            },
            { signal: controller.signal },
          )
            .then((next) => {
              if (active) setData(next);
            })
            .catch((reason) => {
              if (active && !controller.signal.aborted) setError(errorText(reason));
            });
          return () => {
            active = false;
            controller.abort();
          };
        }, [scope, keyName]);
        const stateText = {
          winner: t("生效"),
          shadowed: t("被覆盖"),
          masked: t("屏蔽"),
          composed: t("合成"),
          absent: "—",
        };
        return h(
          Modal,
          {
            title: `来源 · ${keyName}`,
            onClose,
            footer: h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: onClose,
              },
              t("关闭"),
            ),
          },
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
          data
            ? h(
                React.Fragment,
                null,
                data.hidden
                  ? h(
                      "div",
                      { className: "dsh-env-banner" },
                      `${t("该键已被上层屏蔽")}：${(data.maskedBy || []).map(scopeLabelOf).join("、")}`,
                    )
                  : null,
                h(
                  "div",
                  { className: "dsh-env-field" },
                  h("label", null, t("生效值")),
                  h(
                    "div",
                    {
                      className: "dsh-env-value",
                      style: {
                        maxWidth: "none",
                        whiteSpace: "pre-wrap",
                      },
                    },
                    data.masked ? "****（密钥已掩码）" : data.value,
                  ),
                ),
                h(
                  "div",
                  { className: "dsh-env-field" },
                  h("label", null, t("类型")),
                  h("div", null, data.kind),
                ),
                h(
                  "div",
                  { className: "dsh-env-field" },
                  h("label", null, t("覆盖链（从低到高）")),
                  h(
                    "div",
                    { className: "dsh-env-chips" },
                    (data.sources || []).map((source) =>
                      h(
                        "span",
                        {
                          className: "dsh-env-badge path",
                          key: source,
                          title: source,
                        },
                        scopeLabelOf(source),
                      ),
                    ),
                  ),
                ),
                h(
                  "div",
                  { className: "dsh-env-field" },
                  h("label", null, t("逐层值")),
                  h(
                    "table",
                    { className: "dsh-env-table" },
                    h(
                      "thead",
                      null,
                      h(
                        "tr",
                        null,
                        h("th", null, t("层")),
                        h("th", null, t("状态")),
                        h("th", null, t("策略")),
                        h("th", null, t("值")),
                        h("th", null, t("优先级")),
                      ),
                    ),
                    h(
                      "tbody",
                      null,
                      (data.layers || []).map((layer) =>
                        h(
                          "tr",
                          { key: layer.scope },
                          h("td", { className: "dsh-env-key" }, scopeLabelOf(layer.scope)),
                          h(
                            "td",
                            null,
                            layer.state === "winner" || layer.state === "composed"
                              ? badge(stateText[layer.state] ?? layer.state, "path")
                              : layer.state === "masked"
                                ? badge(stateText.masked ?? "masked", "secret")
                                : layer.state === "shadowed"
                                  ? badge(stateText.shadowed ?? "shadowed", "warn")
                                  : h("span", { className: "dsh-env-muted" }, "—"),
                          ),
                          h(
                            "td",
                            null,
                            layer.strategy
                              ? h("code", { className: "dsh-env-code" }, layer.strategy)
                              : "—",
                          ),
                          h(
                            "td",
                            {
                              className: "dsh-env-value",
                              title: layer.masked ? "密钥已掩码" : layer.value,
                              style: { maxWidth: "320px" },
                            },
                            layer.present ? String(layer.value ?? "") : "—",
                          ),
                          h("td", null, layer.priority ?? "—"),
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : error
              ? null
              : h("div", { className: "dsh-env-muted" }, t("正在解析来源…")),
        );
      }
      function ImportModal(props) {
        const { scope, onClose, onPlan } = props;
        const [text, setText] = useState("");
        const [secret, setSecret] = useState(false);
        const [fileName, setFileName] = useState("");
        const [busy, setBusy] = useState(false);
        const busyRef = React.useRef(false);
        const pickSeq = React.useRef(0);
        const [error, setError] = useState("");
        useEffect(
          () => () => {
            pickSeq.current += 1;
          },
          [],
        );
        const pick = (event) => {
          const file = event.target.files && event.target.files[0];
          event.target.value = "";
          if (!file) return;
          const seq = ++pickSeq.current;
          setFileName(file.name);
          setError("");
          const reader = new FileReader();
          reader.onload = () => {
            if (seq === pickSeq.current) setText(String(reader.result || ""));
          };
          reader.onerror = () => {
            if (seq === pickSeq.current) setError("读取文件失败");
          };
          reader.readAsText(file);
        };
        const submit = async () => {
          if (busyRef.current) return;
          if (!text.trim()) {
            setError("请粘贴 .env 内容或选择文件");
            return;
          }
          busyRef.current = true;
          setBusy(true);
          setError("");
          try {
            const plan = await callTool("env_import", {
              scope,
              content: text,
              secret,
              dryRun: true,
            });
            onPlan(plan, `导入 ${plan.count} 个变量到 ${scope}`);
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title: `导入 .env → ${scope}`,
            onClose,
            dismissible: !busy,
            wide: true,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: submit,
                  disabled: busy,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "解析并生成计划",
              ),
            ),
          },
          h(
            "div",
            {
              className: "dsh-env-toolbar",
              style: { marginBottom: "10px" },
            },
            h(
              "span",
              { className: "dsh-env-muted" },
              fileName ? `已读取 ${fileName}` : "选择本地文件",
            ),
            h(
              "label",
              {
                className: "dsh-env-btn",
                style: { cursor: busy ? "not-allowed" : "pointer" },
              },
              icon("upload", 13),
              "选择文件",
              h("input", {
                type: "file",
                accept: ".env,.txt,text/plain",
                style: { display: "none" },
                onChange: pick,
                disabled: busy,
              }),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "内容"),
            h("textarea", {
              className: "dsh-env-input",
              rows: 12,
              value: text,
              placeholder: "FOO=bar\nexport TOKEN=******\n# 支持注释、引号与空行",
              style: {
                fontFamily: 'var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace)',
              },
              onChange: (event) => setText(event.target.value),
              disabled: busy,
            }),
          ),
          h(
            "label",
            { className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: secret,
              onChange: (event) => setSecret(event.target.checked),
              disabled: busy,
            }),
            "把本次导入的所有值标记为密钥",
          ),
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginTop: "8px" },
            },
            "导入会生成一份变更计划，确认后才写入；值不会被 shell 执行，${VAR} 保持字面量。",
          ),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      function ExportModal(props) {
        const { scope, onClose, onDone } = props;
        const [format, setFormat] = useState("dotenv");
        const [includeSecrets, setIncludeSecrets] = useState(false);
        const [askSecret, setAskSecret] = useState(false);
        const [data, setData] = useState(null);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const sequence = React.useRef(0);
        const active = React.useRef(null);
        const load = useCallback(async () => {
          const id = ++sequence.current;
          active.current?.abort();
          const controller = new AbortController();
          active.current = controller;
          setBusy(true);
          setError("");
          setData(null);
          try {
            const next = await callTool(
              "env_export",
              {
                scope,
                format,
                includeSecrets,
                confirmReveal: includeSecrets,
                inline: true,
              },
              { signal: controller.signal },
            );
            if (id === sequence.current) setData(next);
          } catch (reason) {
            if (!controller.signal.aborted && id === sequence.current) setError(errorText(reason));
          } finally {
            if (active.current === controller) active.current = null;
            if (id === sequence.current) setBusy(false);
          }
        }, [scope, format, includeSecrets]);
        useEffect(() => {
          load();
          return () => {
            sequence.current += 1;
            active.current?.abort();
            active.current = null;
          };
        }, [load]);
        const extension = format === "json" ? "json" : format === "yaml" ? "yaml" : "env";
        const text = data?.content || "";
        return h(
          Modal,
          {
            title: `导出 ${scope}`,
            onClose,
            dismissible: !busy,
            wide: true,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "关闭",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: async () => {
                    try {
                      await navigator.clipboard.writeText(text);
                      onDone("已复制导出内容");
                    } catch {
                      onDone("当前浏览器不允许写入剪贴板");
                    }
                  },
                  disabled: !text,
                },
                icon("copy", 12),
                "复制",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: () => {
                    downloadText(`${scope.replace(/[^a-z0-9_-]/gi, "_")}.${extension}`, text);
                    onDone(`已下载 ${extension} 文件`);
                  },
                  disabled: !text || busy,
                },
                icon("download", 12),
                "下载",
              ),
            ),
          },
          h(
            "div",
            { className: "dsh-env-toolbar" },
            h(
              "div",
              {
                className: "dsh-env-segment",
                role: "group",
                "aria-label": "导出格式",
              },
              [
                ["dotenv", ".env"],
                ["json", "JSON"],
                ["yaml", "YAML"],
              ].map(([id, label]) =>
                h(
                  "button",
                  {
                    key: id,
                    type: "button",
                    className: format === id ? "active" : "",
                    "aria-pressed": format === id,
                    onClick: () => setFormat(String(id)),
                  },
                  label,
                ),
              ),
            ),
            h("span", { style: { flex: 1 } }),
            h(
              "label",
              { className: "dsh-env-check" },
              h("input", {
                type: "checkbox",
                checked: includeSecrets,
                onChange: (event) => {
                  if (event.target.checked) setAskSecret(true);
                  else setIncludeSecrets(false);
                },
              }),
              "包含密钥明文",
            ),
          ),
          askSecret
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginBottom: "10px" },
                },
                h("div", null, "导出文件将包含密钥明文，请确认存放位置安全。"),
                h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      gap: "8px",
                      marginTop: "8px",
                    },
                  },
                  h(
                    "button",
                    {
                      className: "dsh-env-btn danger",
                      onClick: () => {
                        setAskSecret(false);
                        setIncludeSecrets(true);
                      },
                    },
                    "确认导出明文",
                  ),
                  h(
                    "button",
                    {
                      className: "dsh-env-btn",
                      onClick: () => setAskSecret(false),
                    },
                    "取消",
                  ),
                ),
              )
            : null,
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginBottom: "6px" },
            },
            `${data?.keys ?? 0} 个键` +
              (data?.redacted ? " · 密钥已掩码" : "") +
              (busy ? " · 生成中…" : ""),
          ),
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
          h("div", { className: "dsh-env-codeblock" }, text || "（空）"),
        );
      }
      return {
        SourcesModal,
        ImportModal,
        ExportModal,
      };
    }
    // src/client/runtime-paths.ts
    /**
     * Normalize a runtime path for display-side comparisons only.
     * Backslashes become forward slashes and trailing separators are trimmed so
     * Windows/macOS/Linux roots reported by different adapters compare cleanly.
     */
    function normalizeUiPath(value) {
      if (typeof value !== "string") return "";
      const trimmed = value.trim();
      if (!trimmed) return "";
      const unified = trimmed.replace(/\\/gu, "/");
      return unified.length > 1 ? unified.replace(/\/+$/u, "") : unified;
    }
    function windowsDrive(path) {
      return /^[A-Za-z]:\//u.test(path);
    }
    /** True when two paths point at the same location (case-insensitive for drive paths). */
    function sameUiPath(left, right) {
      const a = normalizeUiPath(left);
      const b = normalizeUiPath(right);
      if (!a || !b) return false;
      if (a === b) return true;
      return windowsDrive(a) && windowsDrive(b) && a.toLowerCase() === b.toLowerCase();
    }
    /** True when `path` is `root` itself or lives underneath it. */
    function isUiPathWithin(path, root) {
      const p = normalizeUiPath(path);
      const r = normalizeUiPath(root);
      if (!p || !r) return false;
      if (sameUiPath(p, r)) return true;
      const windows = windowsDrive(p) && windowsDrive(r);
      const haystack = windows ? p.toLowerCase() : p;
      const prefix = (windows ? r.toLowerCase() : r) + "/";
      return haystack.startsWith(prefix);
    }
    function renderVersionsBody(props) {
      const {
        h,
        React,
        badge,
        data,
        allVersions,
        versions,
        visibleVersions,
        pageLimit,
        setPageLimit,
        busy,
        installing,
        locked,
        setPendingRemove,
        install,
        clearFilters,
      } = props;
      return allVersions.length
        ? versions.length
          ? h(
              React.Fragment,
              null,
              h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, "版本"),
                    h("th", null, "状态"),
                    h("th", null, "安装路径"),
                    h("th", null, "来源"),
                    h("th", null, "操作"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  visibleVersions.map((row) =>
                    h(
                      "tr",
                      { key: row.version },
                      h(
                        "td",
                        { className: "dsh-env-key" },
                        row.display || row.version,
                        row.active
                          ? h("span", { style: { marginLeft: "5px" } }, badge("生效", "success"))
                          : null,
                        locked === row.version
                          ? h("span", { style: { marginLeft: "5px" } }, badge("锁定", "lock"))
                          : null,
                        row.lts
                          ? h(
                              "span",
                              { style: { marginLeft: "5px" } },
                              badge(
                                typeof row.lts === "string" ? `LTS ${row.lts}` : "LTS",
                                "success",
                              ),
                            )
                          : null,
                      ),
                      h(
                        "td",
                        null,
                        row.installed ? badge("已安装", "success") : badge("可安装", ""),
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-muted",
                          style: {
                            maxWidth: "260px",
                            wordBreak: "break-all",
                          },
                        },
                        row.path || "—",
                        row.external
                          ? h("span", { style: { marginLeft: "5px" } }, badge("外部安装", "path"))
                          : data?.adapter !== "native" &&
                              data?.nativeRoot &&
                              row.path &&
                              isUiPathWithin(row.path, data.nativeRoot)
                            ? h("span", { style: { marginLeft: "5px" } }, badge("内置回退", "path"))
                            : null,
                      ),
                      h(
                        "td",
                        { className: "dsh-env-muted" },
                        row.url ? "远端索引" : row.installed ? "本地" : "—",
                      ),
                      h(
                        "td",
                        null,
                        h(
                          "div",
                          { className: "dsh-env-row-actions" },
                          row.installed
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost danger",
                                  disabled: busy || Boolean(installing) || locked === row.version,
                                  title: row.external
                                    ? "外部安装：确认后会删除该目录，请先确认没有其他工具在使用"
                                    : locked === row.version
                                      ? "已锁定，请先解锁"
                                      : "删除此版本",
                                  onClick: () => setPendingRemove(row.version),
                                },
                                "删除",
                              )
                            : h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  disabled: Boolean(installing) || busy,
                                  onClick: () => install(row.version),
                                },
                                installing === row.version
                                  ? h("span", { className: "dsh-env-spin" })
                                  : null,
                                installing === row.version ? "安装中" : "安装",
                              ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              versions.length > pageLimit
                ? h(
                    "div",
                    {
                      className: "dsh-env-toolbar",
                      style: { marginTop: "8px" },
                    },
                    h(
                      "span",
                      { className: "dsh-env-muted" },
                      `仅显示前 ${pageLimit} 个，共 ${versions.length} 个`,
                    ),
                    h(
                      "button",
                      {
                        className: "dsh-env-link",
                        onClick: () => setPageLimit((value) => value + 120),
                      },
                      "显示更多",
                    ),
                  )
                : null,
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              "没有匹配的版本。",
              h(
                "button",
                {
                  className: "dsh-env-link",
                  style: { marginLeft: "6px" },
                  onClick: clearFilters,
                },
                "清空筛选",
              ),
            )
        : data
          ? h(
              "div",
              { className: "dsh-env-empty" },
              data.warning ? "暂时无法获取版本列表，请检查版本源或网络后重试。" : "没有可用版本。",
            )
          : null;
    }
    // src/client/components/versions-modal.ts
    var PAGE_SIZE = 120;
    function createVersionsModal(ui) {
      const {
        React,
        h,
        useCallback,
        useEffect,
        useState,
        callTool,
        icon,
        badge,
        Modal,
        ConfirmModal,
      } = ui;
      function VersionsModal(props) {
        const { runtimeId, locked, focusVersion, onClose, onChanged } = props;
        const [data, setData] = useState(null);
        const [loading, setLoading] = useState(false);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const [pendingRemove, setPendingRemove] = useState(null);
        const [installing, setInstalling] = useState("");
        const [prerelease, setPrerelease] = useState(false);
        const [notice, setNotice] = useState("");
        const [versionFilter, setVersionFilter] = useState(focusVersion || "");
        const [onlyInstalled, setOnlyInstalled] = useState(false);
        const [onlyLts, setOnlyLts] = useState(false);
        const [pageLimit, setPageLimit] = useState(PAGE_SIZE);
        const [job, setJob] = useState(null);
        const mounted = React.useRef(true);
        const activeLoad = React.useRef(null);
        const activeJob = React.useRef(null);
        useEffect(
          () => () => {
            mounted.current = false;
            activeLoad.current?.abort();
            activeJob.current?.abort();
            activeLoad.current = null;
            activeJob.current = null;
          },
          [],
        );
        useEffect(() => {
          setData(null);
          setError("");
          setNotice("");
          setJob(null);
          setOnlyInstalled(false);
          setOnlyLts(false);
          setPageLimit(PAGE_SIZE);
        }, [runtimeId]);
        useEffect(() => {
          setPageLimit(PAGE_SIZE);
        }, [versionFilter, onlyInstalled, onlyLts, prerelease]);
        const load = useCallback(
          async (includePrerelease) => {
            activeLoad.current?.abort();
            const controller = new AbortController();
            activeLoad.current = controller;
            if (mounted.current) {
              setError("");
              setLoading(true);
            }
            try {
              const next = await callTool(
                "runtime_versions",
                {
                  runtimeId,
                  prerelease: includePrerelease === true,
                },
                { signal: controller.signal },
              );
              if (mounted.current && activeLoad.current === controller) {
                setData(next);
                setError("");
              }
            } catch (reason) {
              if (!controller.signal.aborted && mounted.current) setError(errorText(reason));
            } finally {
              if (activeLoad.current === controller) {
                activeLoad.current = null;
                if (mounted.current) setLoading(false);
              }
            }
          },
          [runtimeId],
        );
        useEffect(() => {
          load(prerelease);
        }, [load, prerelease]);
        const allVersions = data?.versions || [];
        const remove = async (version) => {
          setBusy(true);
          setError("");
          try {
            const row = allVersions.find((item) => item.version === version);
            await callTool("runtime_remove", {
              runtimeId,
              version,
              allowExternal: row?.external === true,
            });
            setPendingRemove(null);
            setNotice(`已删除 ${version}`);
            await load(prerelease);
            onChanged();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setBusy(false);
          }
        };
        const install = async (version, sourceId) => {
          setInstalling(version);
          setError("");
          setNotice("");
          setJob(null);
          activeJob.current?.abort();
          const controller = new AbortController();
          activeJob.current = controller;
          try {
            const started = await callTool(
              "runtime_install",
              {
                runtimeId,
                version,
                ...(sourceId ? { sourceId } : {}),
                background: true,
              },
              { signal: controller.signal },
            );
            if (!mounted.current) return;
            if (!started?.jobId) throw new Error("后台任务未返回 jobId");
            setJob({
              id: started.jobId,
              status: "running",
              progress: "已排队",
            });
            const last = await waitForJob(callTool, started.jobId, controller.signal, (next) => {
              if (mounted.current && !controller.signal.aborted) setJob(next);
            });
            if (!mounted.current || controller.signal.aborted) return;
            if (last?.status === "completed") {
              setNotice(
                "已安装 " +
                  (last.result?.version || version) +
                  (last.result?.path ? " → " + last.result.path : ""),
              );
              await load(prerelease);
              onChanged();
            } else if (last?.status === "failed") setError(jobOutcomeError(last, "安装失败"));
            else if (last?.status === "killed") setNotice("安装已取消");
            else if (last?.status === "interrupted") setError("上次安装被宿主重启中断，请重试");
            else setError("安装仍在后台运行，可稍后刷新或取消");
          } catch (reason) {
            if (!controller.signal.aborted && mounted.current) setError(errorText(reason));
          } finally {
            if (activeJob.current === controller) activeJob.current = null;
            if (mounted.current) setInstalling("");
          }
        };
        const cancelJob = async () => {
          if (!job?.id) return;
          try {
            const result = await callTool("runtime_job", {
              action: "cancel",
              jobId: job.id,
              reason: "cancel from panel",
            });
            setJob(
              result.job || {
                ...job,
                status: "killed",
              },
            );
            setNotice("已请求取消安装");
          } catch (reason) {
            setError(errorText(reason));
          }
        };
        const versionQuery = versionFilter.trim().toLowerCase();
        const versions = allVersions
          .filter(
            (row) => (!onlyInstalled || row.installed === true) && (!onlyLts || Boolean(row.lts)),
          )
          .filter(
            (row) =>
              !versionQuery ||
              `${row.version} ${row.display || ""}`.toLowerCase().includes(versionQuery),
          );
        const filtering = Boolean(versionQuery) || onlyInstalled || onlyLts;
        const visibleVersions = versions.slice(0, pageLimit);
        const clearFilters = () => {
          setVersionFilter("");
          setOnlyInstalled(false);
          setOnlyLts(false);
        };
        const focusActive =
          Boolean(focusVersion) &&
          versionFilter.trim().toLowerCase() === String(focusVersion).trim().toLowerCase();
        return h(
          React.Fragment,
          null,
          h(
            Modal,
            {
              title: `${runtimeId} 版本`,
              onClose,
              dismissible: !busy && !installing,
              wide: true,
              footer: h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy || Boolean(installing),
                },
                "关闭",
              ),
            },
            h(
              "div",
              { className: "dsh-env-toolbar" },
              h(
                "span",
                { className: "dsh-env-muted" },
                `${allVersions.filter((row) => row.installed).length} 已安装 · ${filtering ? `${versions.length}/${allVersions.length} 可见` : `${allVersions.length} 可用`}`,
              ),
              locked ? badge(`锁定 ${locked}`, "lock") : null,
              h("span", { style: { flex: 1 } }),
              h("input", {
                className: "dsh-env-input",
                style: { maxWidth: "170px" },
                value: versionFilter,
                placeholder: "筛选版本号",
                "aria-label": "筛选版本号",
                onChange: (event) => setVersionFilter(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Escape" && versionFilter) {
                    event.preventDefault();
                    setVersionFilter("");
                  }
                },
              }),
              h(
                "label",
                { className: "dsh-env-check" },
                h("input", {
                  type: "checkbox",
                  checked: onlyInstalled,
                  onChange: (event) => setOnlyInstalled(event.target.checked),
                }),
                "仅已安装",
              ),
              h(
                "label",
                { className: "dsh-env-check" },
                h("input", {
                  type: "checkbox",
                  checked: onlyLts,
                  onChange: (event) => setOnlyLts(event.target.checked),
                }),
                "仅 LTS",
              ),
              h(
                "label",
                { className: "dsh-env-check" },
                h("input", {
                  type: "checkbox",
                  checked: prerelease,
                  onChange: (event) => setPrerelease(event.target.checked),
                }),
                "显示预发布版本",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  onClick: () => load(prerelease),
                  disabled: loading,
                },
                loading ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
                "刷新",
              ),
            ),
            data?.adapter
              ? h(
                  "div",
                  {
                    className: "dsh-env-install-target",
                    style: { marginBottom: "10px" },
                  },
                  data.adapter === "native"
                    ? h(
                        "div",
                        null,
                        "内置安装根：",
                        h(
                          "code",
                          {
                            className: "dsh-env-code",
                            title: data.nativeRoot || data.root || "",
                          },
                          data.nativeRoot || data.root || "—",
                        ),
                        " · 新版本写入该目录",
                      )
                    : h(
                        React.Fragment,
                        null,
                        h(
                          "div",
                          null,
                          "外部管理器根：",
                          h(
                            "code",
                            {
                              className: "dsh-env-code",
                              title: data.adapterRoot || data.root || "",
                            },
                            data.adapterRoot || data.root || "—",
                          ),
                        ),
                        h(
                          "div",
                          null,
                          "内置下载/回退根：",
                          h(
                            "code",
                            {
                              className: "dsh-env-code",
                              title: data.nativeRoot || "",
                            },
                            data.nativeRoot || "—",
                          ),
                          " · 外部安装失败时写入这里",
                        ),
                        Array.isArray(data.nativeInstalled) && data.nativeInstalled.length
                          ? h(
                              "div",
                              { className: "dsh-env-muted" },
                              "内置根已有版本：" + data.nativeInstalled.join("、"),
                            )
                          : null,
                      ),
                )
              : null,
            focusActive
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner info",
                    style: {
                      marginBottom: "10px",
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    },
                  },
                  h("span", null, `已定位到 ${focusVersion}；清空筛选可查看全部版本。`),
                  h(
                    "button",
                    {
                      className: "dsh-env-link",
                      type: "button",
                      onClick: () => setVersionFilter(""),
                    },
                    "清空筛选",
                  ),
                )
              : null,
            loading
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner info",
                    style: { marginBottom: "10px" },
                  },
                  h("span", { className: "dsh-env-spin" }),
                  data ? "正在刷新版本索引…" : "正在读取版本索引…",
                )
              : null,
            error
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner dsh-env-banner-row",
                    style: { marginBottom: "10px" },
                  },
                  h("span", null, error),
                  h(
                    "div",
                    { className: "dsh-env-banner-actions" },
                    h(
                      "button",
                      {
                        className: "dsh-env-btn ghost",
                        onClick: () => load(prerelease),
                        disabled: loading,
                      },
                      "重试",
                    ),
                  ),
                )
              : null,
            data?.warning
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner",
                    style: { marginBottom: "10px" },
                  },
                  "版本索引提示：",
                  data.warning,
                )
              : null,
            notice
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner info",
                    style: { marginBottom: "10px" },
                  },
                  notice,
                )
              : null,
            job
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner info",
                    style: { marginBottom: "10px" },
                  },
                  job.status === "running" ? "后台安装中" : "后台任务",
                  h("span", { style: { marginLeft: "6px" } }, job.progress || job.status),
                  job.status === "running"
                    ? h(
                        "button",
                        {
                          className: "dsh-env-btn ghost danger",
                          style: { marginLeft: "10px" },
                          onClick: cancelJob,
                        },
                        "取消",
                      )
                    : null,
                  (job.status === "failed" || job.status === "interrupted") && job.request?.version
                    ? h(
                        "button",
                        {
                          className: "dsh-env-btn ghost",
                          style: { marginLeft: "10px" },
                          onClick: () => install(job.request.version, job.request.sourceId),
                        },
                        "重试",
                      )
                    : null,
                )
              : null,
            renderVersionsBody({
              h,
              React,
              badge,
              data,
              allVersions,
              versions,
              visibleVersions,
              pageLimit,
              setPageLimit,
              busy,
              installing,
              locked,
              setPendingRemove,
              install,
              clearFilters,
            }),
          ),
          pendingRemove
            ? h(ConfirmModal, {
                title: `删除 ${runtimeId} ${pendingRemove}`,
                message: `将删除已安装版本 ${pendingRemove}。${allVersions.find((item) => item.version === pendingRemove)?.external ? "这是附加安装根中的外部副本，删除后目录会永久消失；" : ""}当前激活版本与锁定版本不会被删除；已写入其他作用域 PATH 的引用需要单独切换。`,
                confirmLabel: "确认删除",
                danger: true,
                onClose: () => setPendingRemove(null),
                onConfirm: () => remove(pendingRemove),
              })
            : null,
        );
      }
      return { VersionsModal };
    }
    // src/client/i18n.ts
    /** Minimal, dependency-free locale dictionary for the panel shell. */
    var MESSAGES = {
      zh: {
        "app.title": "环境与运行时",
        "app.subtitle":
          "六层作用域叠加，PATH 与运行时版本可追踪、可回滚；PATH 可分段探测，来源（系统/用户/手动目录）可勾选。",
        "app.refresh": "刷新",
        "app.loading": "正在读取环境状态…",
        "app.tab.overview": "总览",
        "app.tab.variables": "变量",
        "app.tab.runtimes": "运行时",
        "app.tab.paths": "PATH",
        "app.tab.terminal": "终端",
        "app.tab.snapshots": "快照",
        "app.tab.diagnostics": "体检",
        "app.tab.audit": "审计",
        "terminal.title": "终端管理",
        "terminal.subtitle": "宿主模型 Shell 环境、本机 Shell 与启动文件、采样与受管注入",
        "terminal.loading": "正在检测本机终端…",
        "terminal.refresh": "重新检测",
        "terminal.openSystemValues": "在变量页查看系统值",
        "terminal.copyKey": "复制变量名",
        "terminal.keyCopied": "已复制变量名",
        "terminal.copyFailed": "当前浏览器不允许写入剪贴板",
        "terminal.error.load": "读取终端信息失败：{message}",
        "terminal.error.probe": "终端探测返回问题：{message}",
        "terminal.configureFailed": "设置未保存（{reason}）",
        "terminal.configureFailedError": "设置保存失败：{message}",
        "terminal.samplingFailed": "采样失败：{message}",
        "terminal.footerNote":
          "终端页只读取 shell、启动文件元数据与受管注入状态，不返回启动文件里的变量值，也不会自动执行 Shell。",
        "terminal.serviceUnavailable": "当前宿主未提供终端服务。",
        "terminal.path.title": "为什么 PATH 不可注入？",
        "terminal.path.boundary": "仅受管 DSH_* 可注入",
        "terminal.path.allowed": "PATH 可注入",
        "terminal.path.reason":
          "宿主模型 Shell 工具只把 ctx.shellEnv.collect 生成的 DSH_* 受管快照作为 dshEnv 传入；贡献者键名必须以 DSH_ 开头，PATH 不在该命名空间内，启动期的 .env 也禁止 PATH。因此本项目不能通过 ctx.shellEnv 注入 PATH；但通过安全守卫写入用户/系统 PATH 或 POSIX 受管块后，插件会把 PATH 增量同步到当前 DSH 进程，模型 Shell 与子进程无需重启即可看到（仅 PATH，保留系统段与启动器注入项）。",
        "terminal.path.reasonUnavailable":
          "宿主未返回 PATH 边界信息；模型 Shell 的受管环境仍以宿主 DSH_* 规则为准。",
        "terminal.path.optionsTitle": "可行方式",
        "terminal.path.opt1":
          "修改用户/系统 PATH 或 POSIX Shell 受管块：写入成功后插件增量同步当前 DSH 进程 PATH，模型 Shell 与后续子进程立即可用；独立终端/应用仍由 OS 广播或下次启动继承。",
        "terminal.path.opt2":
          "在宿主设置 → Shell 中选择 Shell 可执行文件（若执行器提供路径配置）。",
        "terminal.path.opt3": "使用下方 DSH_* 受管变量把活动运行时安装根提供给模型 Shell。",
        "plan.committed": "变更已写入",
        "plan.livePathSynced": "已同步当前 DSH 进程 PATH",
        "terminal.shellEnv.title": "宿主模型 Shell 环境",
        "terminal.shellEnv.active": "受管注入生效",
        "terminal.shellEnv.inactive": "受管注入已关闭",
        "terminal.shellEnv.unregistered": "未注册贡献者",
        "terminal.shellEnv.unavailable": "宿主未提供 shellEnv",
        "terminal.shellEnv.contributor": "贡献者",
        "terminal.shellEnv.namespace": "命名空间",
        "terminal.shellEnv.injectedCount": "当前注入 {count} 项",
        "terminal.shellEnv.hostError": "宿主注册信息：{message}",
        "terminal.shellEnv.unavailableHint":
          "当前宿主未暴露 ctx.shellEnv；插件其余功能不受影响，受管变量仅保存在插件状态中。",
        "terminal.shellEnv.turnOn": "启用受管注入",
        "terminal.shellEnv.turnOff": "关闭受管注入",
        "terminal.shellEnv.colKey": "受管变量",
        "terminal.shellEnv.colValue": "活动安装根",
        "terminal.shellEnv.emptyValue": "未设置",
        "terminal.shellEnv.hint":
          "仅把 user 作用域中活动的内置运行时安装根映射到固定 DSH_* 键；标准键（如 JAVA_HOME、NODE_HOME）不会、也不能直接通过该通道注入，只以固定 DSH_* 键提供同一安装根值。",
        "terminal.shellEnv.enabledNotice": "已启用 DSH_* 受管注入",
        "terminal.shellEnv.disabledNotice": "已关闭 DSH_* 受管注入",
        "terminal.sampling.title": "Shell 采样",
        "terminal.sampling.enabled": "采样开启",
        "terminal.sampling.disabled": "采样关闭",
        "terminal.sampling.target": "目标 Shell",
        "terminal.sampling.noTarget": "未检测到可采样 Shell",
        "terminal.sampling.turnOn": "开启采样",
        "terminal.sampling.turnOff": "关闭采样",
        "terminal.sampling.modeLabel": "采样模式",
        "terminal.sampling.modeClean": "干净模式",
        "terminal.sampling.modeLogin": "登录模式",
        "terminal.sampling.run": "立即采样",
        "terminal.sampling.cleanHint": "干净模式跳过用户 rc 文件，只读取固定命令输出的展开结果。",
        "terminal.sampling.loginHint":
          "登录模式会执行 Shell 的登录启动文件；仅在信任本机配置时使用。",
        "terminal.sampling.disabledHint":
          "采样默认关闭；开启后才会在读取系统值时运行固定采样命令。",
        "terminal.sampling.unsupportedHint": "未检测到可执行固定采样命令的 Shell，暂不能立即采样。",
        "terminal.sampling.result": "采样完成：{count} 个变量，PATH {segments} 段",
        "terminal.sampling.truncated": "结果已截断",
        "terminal.sampling.notRun": "本次未采样（采样已关闭）",
        "terminal.sampling.enabledNotice": "已开启 Shell 采样",
        "terminal.sampling.disabledNotice": "已关闭 Shell 采样",
        "terminal.sampling.modeNotice": "采样模式已更新",
        "terminal.launch.title": "启动环境来源",
        "terminal.launch.ssh": "经 SSH 启动",
        "terminal.launch.local": "本地启动",
        "terminal.launch.unavailableShort": "快照不可用",
        "terminal.launch.hint":
          "仅显示来源层与文件路径，不显示变量值；优先级为进程环境 → 项目 .env → 用户 .env。",
        "terminal.launch.absent": "宿主未返回启动环境快照；可能为旧版宿主，诊断仅显示不可用。",
        "terminal.launch.unavailableDetail": "宿主未提供 launchEnvironment 快照（{reason}）。",
        "terminal.launch.colKey": "变量名",
        "terminal.launch.colSource": "来源层",
        "terminal.launch.colFile": "文件",
        "terminal.launch.sourceProcess": "进程环境",
        "terminal.launch.sourceProject": "项目 .env",
        "terminal.launch.sourceUser": "用户 .env",
        "terminal.launch.missing": "未提供",
        "terminal.shells.title": "检测到的终端",
        "terminal.shells.count": "{count} 个 Shell",
        "terminal.shells.empty": "未在标准位置发现本机 Shell；可检查 PATH 或在系统值中导入。",
        "terminal.shells.colShell": "Shell",
        "terminal.shells.colPath": "路径",
        "terminal.shells.colCapability": "采样能力",
        "terminal.shells.sourceKnown": "标准路径",
        "terminal.shells.sourcePath": "PATH 发现",
        "terminal.shells.sourceEnv": "登录 Shell",
        "terminal.shells.sampleCapable": "支持固定采样",
        "terminal.shells.sampleUnsupported": "仅探测",
        "terminal.profiles.title": "终端启动文件",
        "terminal.profiles.writable": "POSIX 受管写入",
        "terminal.profiles.readonly": "Windows 只读",
        "terminal.profiles.note":
          "POSIX 应用用户作用域变更时会同步写入 ~/.profile 及已存在的 Shell 启动文件受管块；Windows 的 shell 域仅读取，不写入启动文件。",
        "terminal.profiles.empty": "尚未发现终端启动文件。",
        "terminal.profiles.colGroup": "Shell 族",
        "terminal.profiles.colPath": "文件",
        "terminal.profiles.colState": "状态",
        "terminal.profiles.colManaged": "受管块",
        "terminal.profiles.present": "已存在",
        "terminal.profiles.missing": "尚未创建",
        "terminal.profiles.unreadable": "无法读取该启动文件，已跳过内容解析。",
        "terminal.profiles.unreadableBadge": "不可读",
        "terminal.profiles.managed": "含受管块",
        "terminal.profiles.unmanaged": "无受管块",
        "terminal.profiles.keys": "{count} 个键",
        "terminal.profiles.notManagedYet": "写入后创建",
        "terminal.group.powershell7": "PowerShell 7",
        "terminal.group.windowsPowershell": "Windows PowerShell 5.1",
        "terminal.group.bash": "Bash / Git Bash",
        "terminal.group.zsh": "Zsh",
        "terminal.group.fish": "fish",
        "terminal.group.profile": "Profile",
        "app.language": "EN",
        "app.languageTitle": "Switch to English",
        "app.feedback": "反馈",
        "app.feedbackTitle": "报告问题或提出建议",
        "app.github": "GitHub",
        "app.githubTitle": "在 GitHub 打开项目",
        "app.errorCopied": "已复制错误信息",
        "app.renderFailed": "环境面板渲染失败：{message}",
        "app.conflictHint": "另一个 DSH 窗口修改了相同配置，磁盘内容未被覆盖。",
        "app.conflictReload": "重新加载配置",
        "app.conflictTitle": "字段级冲突",
        "app.conflictChoose": "逐项选择保留本窗口的值，或采用磁盘上另一个窗口的值。",
        "app.conflictBase": "基线",
        "app.conflictMine": "我的值",
        "app.conflictDisk": "磁盘值",
        "app.conflictApply": "应用选择并保存",
        "app.conflictDiscard": "放弃我的修改",
        "app.conflictResolved": "冲突已解决并保存",
        "app.conflictDiscarded": "已放弃本窗口的配置修改",
        "common.copy": "复制",
        "common.retry": "重试",
        "feedback.title": "反馈与支持",
        "feedback.projectDesc":
          "DeepSeek Harness 的统一环境与运行时管理器：六层作用域、9 族运行时、44 个工具。",
        "feedback.repo": "项目仓库",
        "feedback.issues": "问题列表",
        "feedback.releases": "版本发布",
        "feedback.marketplace": "插件市场",
        "feedback.intro": "遇到问题或有功能建议？可以直接在 GitHub 提交；附上诊断信息能更快定位。",
        "feedback.bug": "报告问题",
        "feedback.feature": "功能建议",
        "feedback.diagnosticsLabel": "诊断信息（不含变量值或密钥）",
        "feedback.privacy": "反馈会公开在 GitHub Issues。请勿粘贴密钥、令牌或变量值。",
        "feedback.copy": "复制诊断信息",
        "feedback.copied": "已复制诊断信息",
        "feedback.copyFailed": "当前浏览器不允许写入剪贴板",
        "feedback.close": "关闭",
        "common.close": "关闭",
        "audit.title": "审计轨迹",
        "audit.scope": "审计范围",
        "audit.scopeAll": "全部作用域",
        "audit.scopeCurrent": "当前作用域",
        "audit.filterLabel": "操作筛选",
        "audit.op.all": "全部操作",
        "audit.op.apply": "应用",
        "audit.op.rollback": "回滚",
        "audit.op.external": "外部写入",
        "audit.op.reveal": "读取密钥",
        "audit.empty": "还没有审计记录。应用一次变更后会出现在这里。",
        "audit.emptyFiltered": "当前筛选下没有审计记录（{op}）。",
        "audit.window": "仅显示最近 {shown} 条，共 {total} 条",
        "audit.loadMoreCount": "加载更多（{count} 条）",
        "audit.cap": "已加载最近 {shown} 条，共 {total} 条；更多请导出",
        "audit.archiveError": "审计归档写入失败（{count} 条）：{error}",
        "audit.banner":
          "每条记录包含作用域、revision、操作人、触碰的键与掩码 diff；读取明文密钥只记录键名，密钥值不会写入审计文件。",
        "scope.sys": "系统",
        "scope.user": "当前用户",
        "scope.dshGlobal": "DSH 全局",
        "scope.profile": "Profile",
        "scope.session": "会话",
        "scope.project": "项目",
        "os.tab": "系统值",
        "os.safety.title": "写入安全策略",
        "os.safety.summary": "保护 {count} 个关键变量 · 严格守卫",
        "os.safety.risk.ok": "正常",
        "os.safety.risk.warn": "需留意",
        "os.safety.risk.high": "高风险",
        "os.safety.elevated": "已提权",
        "os.safety.hardening": "纵深 {count}/7",
        "os.safety.snapshots": "快照 {count}",
        "os.snapshots.manage": "快照",
        "os.snapshots.heading": "保留的写前快照",
        "os.snapshots.hint": "写前加密快照；恢复先预览再确认，凭据键不会恢复",
        "os.snapshots.refresh": "刷新",
        "os.snapshots.loading": "正在读取快照…",
        "os.snapshots.loadFailed": "读取快照失败：{detail}",
        "os.snapshots.empty": "暂无快照（首次写入后生成）",
        "os.snapshots.keys": "{keys} 键 · {redacted} 脱敏",
        "os.snapshots.restore": "恢复",
        "os.snapshots.previewing": "正在生成预览…",
        "os.snapshots.preview": "将设置 {set} 项、删除 {unset} 项；跳过脱敏 {skipped} 项",
        "os.snapshots.previewSet": "将设置：{keys}",
        "os.snapshots.previewUnset": "将删除：{keys}",
        "os.snapshots.moreKeys": "{keys} 等另 {count} 项",
        "os.snapshots.previewEmpty": "当前值已与该快照一致，无需恢复",
        "os.snapshots.confirmHint": "确认后将先保存当前快照再写入",
        "os.snapshots.warnings": "提示：{detail}",
        "os.snapshots.skipped": "未恢复的脱敏键：{keys}",
        "os.snapshots.confirm": "确认恢复 #{revision}",
        "os.snapshots.cancel": "取消",
        "os.snapshots.done": "已从快照 #{revision} 恢复",
        "os.snapshots.unchanged": "与快照 #{revision} 一致，无需恢复",
        "os.snapshots.failed": "恢复失败：{detail}",
        "os.title": "系统环境域",
        "os.summary": "一致 {same} · 不同 {differs} · 仅系统 {osOnly} · 仅插件 {pluginOnly}",
        "os.filter": "筛选键或域",
        "os.clearFilter": "清空筛选",
        "os.filterEmpty": "没有匹配的系统变量。",
        "os.loading": "正在读取系统环境…",
        "os.refresh": "重读",
        "os.reveal": "显示密钥值",
        "os.selectImportable": "全选可导入",
        "os.import": "导入 {count}",
        "os.importHint": "把所选系统值生成计划，确认后写入当前作用域",
        "os.importTitle": "导入 {count} 个系统变量到 {scope}",
        "os.columnKey": "键",
        "os.columnStatus": "状态",
        "os.columnPlugin": "插件值",
        "os.columnOs": "系统值",
        "os.columnDomains": "来源域",
        "os.importOne": "选择导入",
        "os.masked": "密钥已掩码",
        "os.duplicates": "系统域大小写重复：{keys}",
        "os.degraded": "部分系统域读取失败（{count} 条告警），下表可能不完整：{detail}",
        "os.scan.ready": "扫描于 {time} · {available}/{total} 域 · {entries} 项",
        "os.scan.degraded": "{available}/{total} 域可读 · {entries} 项 · 扫描于 {time}",
        "os.scan.scanning": "正在扫描系统环境…",
        "os.scan.stale": "缓存于 {time}，正在后台刷新…",
        "os.scan.error": "扫描失败：{detail}",
        "os.scan.unsupported": "当前宿主未提供扫描状态",
        "os.empty": "没有可读的系统环境域。",
        "os.emptyHint":
          "在管理员进程中重启 DSH 可读取机器级作用域；空结果也可能表示该平台没有对应域。",
        "os.footnote":
          "系统值只读展示；导入会走计划与差异确认，疑似密钥需要按密钥导入。会话（volatile）与 Shell 域永不由插件写入。",
        "overview.os.retry": "重试",
        "overview.os.polling": "扫描仍在后台进行，点击重试",
        "tool.os.title": "系统环境",
        "tool.os.read": "读取",
        "tool.os.import": "导入",
        "tool.os.preparing": "准备中",
        "tool.os.running": "执行中…",
        "tool.os.failed": "失败",
        "tool.os.readSummary": "各域 {values} 项 · 不一致 {differs} · 仅系统 {osOnly}",
        "tool.os.importSummary": "计划 {plan} · {changes} 项变更",
        "tool.os.appliedSummary": "已应用 {applied} 项变更",
        "tool.os.importPending": "已生成导入计划，等待应用",
        "tool.os.scan": "{available}/{total} 域 · {entries} 项 · {time}",
        "tool.os.scanRun": "系统环境扫描中…",
        "tool.os.scanError": "扫描失败：{detail}",
        "tool.os.malformed": "结果格式无法识别，已显示原始文本",
        "tool.os.empty": "没有可用的系统域",
        "tool.os.writable": "可写",
        "tool.os.readOnly": "只读",
        "tool.os.duplicates": "大小写重复 {count} 项",
        "tool.os.retry": "重试",
        "tool.os.polling": "扫描仍在后台进行，点击重试",
        "edit.maskedRequired": "请输入新的密钥值（当前值已掩码，不会沿用旧值）。",
        "edit.maskedPlaceholder": "当前密钥已掩码；请输入新值",
        "edit.maskedHint": "当前值不会回显；保存会用这里输入的新值替换旧密钥，留空不会保留旧值。",
        "edit.pathModeReplace": "replace · 整体替换（移除未包含的现有项）",
        "edit.pathModePrepend": "prepend · 前置到现有 PATH（保留现有项）",
        "edit.pathModeAppend": "append · 追加到现有 PATH（保留现有项）",
        "edit.pathScopeHint":
          "PATH 会同步到操作系统{scope}环境变量。append / prepend 会读取当前 PATH 并保留现有项；replace 才会整体替换。",
        "edit.pathReplaceWarning":
          "整体替换会移除未包含的现有 PATH 段。建议改用 append 或 prepend；生成计划后请核对完整 PATH 再确认。",
        "variables.systemTitle": "系统值（操作系统环境）",
        "variables.osScopeHint": "插件对照作用域：{scope}（此页不直接写入插件作用域）",
        "variables.osWriteTargetHint":
          "此处显示操作系统实际环境并与「{scope}」对照，不直接写入插件作用域。要修改系统环境变量或系统 PATH，请在顶部切换到「{sys}」作用域（需在概览开启机器级写入并以管理员运行 DSH）；要修改当前用户环境，请切换到「{user}」作用域后新增或编辑变量——用户作用域写入 HKCU 与用户 PATH，无需管理员权限。",
        "runtimes.confirm.user":
          "将用户作用域的 PATH 与 {envKey} 指向 {version}；PATH 会合并保留现有用户 PATH 并同步到用户环境变量。",
        "runtimes.confirm.sys":
          "将系统作用域的 PATH 与 {envKey} 指向 {version}；PATH 会合并保留现有系统项，需要已开启机器级写入并以管理员运行 DSH。",
        "runtimes.confirm.scope":
          "将 {scope} 的 PATH 与 {envKey} 指向 {version}（仅影响插件内该作用域）。",
        "runtimes.source.sys": "来自操作系统系统环境变量",
        "runtimes.source.user": "来自操作系统用户环境变量",
        "runtimes.source.scope": "来自当前插件作用域",
        "runtimes.active": "当前生效",
        "runtimes.activeSuffix.sys": " · 系统环境",
        "runtimes.activeSuffix.user": " · 用户环境",
        "runtimes.envOverrideDefault": "（覆盖，默认 {envKey}）",
        "runtimes.activeVersionValue": "当前 {version}",
        "runtimes.lockedStatus": " · 锁定 {version}",
        "runtimes.filterInstalled": "在 {count} 个已安装版本中筛选",
        "runtimes.chooseInstalled": "选择已安装版本（{count}）",
        "runtimes.nativeVersionCount": "{count} 个内置版本",
        "runtimes.defaultEnvKeyNote": "默认 {envKey}",
        "runtimes.activeChipTitle": "当前生效版本 {version}；点击重新选择",
        "runtimes.unregisterWithInstalled":
          "该族仍有 {count} 个已安装版本，注销只从插件账本移除，不会删除磁盘文件；确认继续？",
        "runtimes.useOtherEnvKey": "改用 {envKey}",
        "variables.effectiveShown": "已加载 {shown} / {total} 条生效变量。",
        "variables.loadMore": "加载更多",
        "variables.hide": "隐藏",
        "runtime.lockfile.cwd": "项目目录",
        "variables.loadingMore": "加载中…",
        "variables.capNote":
          "该作用域共有 {total} 个变量，当前仅载入 {shown} 条（达到单次载入上限）；完整内容请使用导出或减少变量数量。",
        "path.readOnly": "当前作用域只读，不能切换运行时版本",
        "path.shadowedOnly": "已遮蔽",
        "overview.effectivePartial": "当前作用域跨层合并 · 已载入 {shown} / {total}",
        "overview.jobsCollapse": "收起任务列表",
        "overview.jobsExpand": "展开全部 {count} 条任务",
        "runtime.import.scanFailed": "扫描失败，请查看下方错误信息。",
      },
      en: {
        "app.title": "Environment & runtimes",
        "app.subtitle":
          "Six stacked scopes with traceable, reversible PATH and runtime versions; PATH can be segmented and sources (system/user/manual) selected.",
        "app.refresh": "Refresh",
        "app.loading": "Reading environment state…",
        "app.tab.overview": "Overview",
        "app.tab.variables": "Variables",
        "app.tab.runtimes": "Runtimes",
        "app.tab.paths": "PATH",
        "app.tab.terminal": "Terminal",
        "app.tab.snapshots": "Snapshots",
        "app.tab.diagnostics": "Diagnostics",
        "app.tab.audit": "Audit",
        "terminal.title": "Terminal management",
        "terminal.subtitle":
          "Host model-shell environment, local shells and startup files, sampling and managed injection",
        "terminal.loading": "Detecting local terminals…",
        "terminal.refresh": "Refresh detection",
        "terminal.openSystemValues": "View system values",
        "terminal.copyKey": "Copy variable name",
        "terminal.keyCopied": "Variable name copied",
        "terminal.copyFailed": "The browser blocked clipboard access",
        "terminal.error.load": "Failed to read terminal information: {message}",
        "terminal.error.probe": "Terminal detection reported a problem: {message}",
        "terminal.configureFailed": "Setting was not saved ({reason})",
        "terminal.configureFailedError": "Failed to save setting: {message}",
        "terminal.samplingFailed": "Sampling failed: {message}",
        "terminal.footerNote":
          "This page only reads shells, startup-file metadata and managed-injection state; it never returns values stored in startup files and never runs a shell on its own.",
        "terminal.serviceUnavailable": "The host does not expose a terminal service.",
        "terminal.path.title": "Why PATH cannot be injected",
        "terminal.path.boundary": "Only managed DSH_* facts",
        "terminal.path.allowed": "PATH injectable",
        "terminal.path.reason":
          "Host model-shell tools pass only the managed DSH_* snapshot produced by ctx.shellEnv.collect as dshEnv. Contributor keys must start with DSH_, PATH is outside that namespace, and the bootstrap .env loader forbids PATH, so this plugin cannot inject PATH through ctx.shellEnv. After a guard-verified OS user/system PATH or POSIX managed-block write, however, the plugin incrementally syncs PATH into the running DSH process so model shells and subprocesses see it without a restart (PATH only; system and launcher segments are preserved).",
        "terminal.path.reasonUnavailable":
          "The host did not return PATH boundary metadata; the host DSH_* rules still govern model-shell environment injection.",
        "terminal.path.optionsTitle": "Supported paths",
        "terminal.path.opt1":
          "Edit user/system PATH or the POSIX shell managed block: after a verified write the plugin incrementally syncs the running DSH process PATH, so model shells and later subprocesses pick it up immediately; standalone terminals and apps still rely on the OS broadcast or their next launch.",
        "terminal.path.opt2":
          "Pick the shell executable in DSH Settings → Shell when the executor exposes a path field.",
        "terminal.path.opt3":
          "Use the managed DSH_* variables below to expose active runtime homes to model shells.",
        "plan.committed": "Change committed",
        "plan.livePathSynced": "Current DSH process PATH synced",
        "terminal.shellEnv.title": "Host model-shell environment",
        "terminal.shellEnv.active": "Managed injection active",
        "terminal.shellEnv.inactive": "Managed injection off",
        "terminal.shellEnv.unregistered": "Contributor not registered",
        "terminal.shellEnv.unavailable": "Host has no shellEnv",
        "terminal.shellEnv.contributor": "Contributor",
        "terminal.shellEnv.namespace": "Namespace",
        "terminal.shellEnv.injectedCount": "{count} active values",
        "terminal.shellEnv.hostError": "Host registration: {message}",
        "terminal.shellEnv.unavailableHint":
          "This host does not expose ctx.shellEnv; the rest of the plugin still works and managed values stay in plugin state.",
        "terminal.shellEnv.turnOn": "Enable managed injection",
        "terminal.shellEnv.turnOff": "Disable managed injection",
        "terminal.shellEnv.colKey": "Managed variable",
        "terminal.shellEnv.colValue": "Active home",
        "terminal.shellEnv.emptyValue": "Not set",
        "terminal.shellEnv.hint":
          "Only active built-in runtime homes from the user scope map to fixed DSH_* keys; standard keys such as JAVA_HOME or NODE_HOME cannot be injected directly through this channel and are only exposed under the fixed DSH_* key with the same install-root value.",
        "terminal.shellEnv.enabledNotice": "DSH_* managed injection enabled",
        "terminal.shellEnv.disabledNotice": "DSH_* managed injection disabled",
        "terminal.sampling.title": "Shell sampling",
        "terminal.sampling.enabled": "Sampling on",
        "terminal.sampling.disabled": "Sampling off",
        "terminal.sampling.target": "Target shell",
        "terminal.sampling.noTarget": "No sample-capable shell detected",
        "terminal.sampling.turnOn": "Enable sampling",
        "terminal.sampling.turnOff": "Disable sampling",
        "terminal.sampling.modeLabel": "Sampling mode",
        "terminal.sampling.modeClean": "Clean",
        "terminal.sampling.modeLogin": "Login",
        "terminal.sampling.run": "Sample now",
        "terminal.sampling.cleanHint":
          "Clean mode skips user rc files and reads only expansions from the fixed sampling command.",
        "terminal.sampling.loginHint":
          "Login mode runs the shell's login startup files; use it only with trusted local configuration.",
        "terminal.sampling.disabledHint":
          "Sampling is off by default; enabling it allows the fixed sampling command to run on system-value reads.",
        "terminal.sampling.unsupportedHint":
          "No shell that supports the fixed sampling command was detected, so sampling cannot run yet.",
        "terminal.sampling.result": "Sample complete: {count} variables, {segments} PATH segments",
        "terminal.sampling.truncated": "Result truncated",
        "terminal.sampling.notRun": "No sample taken (sampling is off)",
        "terminal.sampling.enabledNotice": "Shell sampling enabled",
        "terminal.sampling.disabledNotice": "Shell sampling disabled",
        "terminal.sampling.modeNotice": "Sampling mode updated",
        "terminal.launch.title": "Launch environment sources",
        "terminal.launch.ssh": "Launched over SSH",
        "terminal.launch.local": "Local launch",
        "terminal.launch.unavailableShort": "Snapshot unavailable",
        "terminal.launch.hint":
          "Shows only the source layer and file path, never values; precedence is process → project .env → user .env.",
        "terminal.launch.absent":
          "The host did not return a launch snapshot (likely an older host); diagnostics show unavailable.",
        "terminal.launch.unavailableDetail":
          "The host did not provide a launchEnvironment snapshot ({reason}).",
        "terminal.launch.colKey": "Variable",
        "terminal.launch.colSource": "Source layer",
        "terminal.launch.colFile": "File",
        "terminal.launch.sourceProcess": "Process environment",
        "terminal.launch.sourceProject": "Project .env",
        "terminal.launch.sourceUser": "User .env",
        "terminal.launch.missing": "Not set",
        "terminal.shells.title": "Detected terminals",
        "terminal.shells.count": "{count} shells",
        "terminal.shells.empty":
          "No local shell was found in standard locations; inspect PATH or import system values.",
        "terminal.shells.colShell": "Shell",
        "terminal.shells.colPath": "Path",
        "terminal.shells.colCapability": "Sampling",
        "terminal.shells.sourceKnown": "Standard path",
        "terminal.shells.sourcePath": "Found on PATH",
        "terminal.shells.sourceEnv": "Login shell",
        "terminal.shells.sampleCapable": "Fixed sampler",
        "terminal.shells.sampleUnsupported": "Detect only",
        "terminal.profiles.title": "Terminal startup files",
        "terminal.profiles.writable": "POSIX managed writes",
        "terminal.profiles.readonly": "Windows read-only",
        "terminal.profiles.note":
          "On POSIX, applying user-scope changes updates the managed block in ~/.profile and existing shell startup files; on Windows the shell domain is read-only and startup files are never written.",
        "terminal.profiles.empty": "No terminal startup files found yet.",
        "terminal.profiles.colGroup": "Shell family",
        "terminal.profiles.colPath": "File",
        "terminal.profiles.colState": "State",
        "terminal.profiles.colManaged": "Managed block",
        "terminal.profiles.present": "Present",
        "terminal.profiles.missing": "Not created yet",
        "terminal.profiles.unreadable":
          "This startup file could not be read; content parsing was skipped.",
        "terminal.profiles.unreadableBadge": "Unreadable",
        "terminal.profiles.managed": "Managed block",
        "terminal.profiles.unmanaged": "No managed block",
        "terminal.profiles.keys": "{count} keys",
        "terminal.profiles.notManagedYet": "Created on write",
        "terminal.group.powershell7": "PowerShell 7",
        "terminal.group.windowsPowershell": "Windows PowerShell 5.1",
        "terminal.group.bash": "Bash / Git Bash",
        "terminal.group.zsh": "Zsh",
        "terminal.group.fish": "fish",
        "terminal.group.profile": "Profile",
        "app.language": "中文",
        "app.languageTitle": "切换到中文",
        "app.feedback": "Feedback",
        "app.feedbackTitle": "Report a problem or suggest a feature",
        "app.github": "GitHub",
        "app.githubTitle": "Open the project on GitHub",
        "app.errorCopied": "Error copied",
        "app.renderFailed": "The environment panel failed to render: {message}",
        "app.conflictHint":
          "Another DSH window changed overlapping configuration; the disk copy was not overwritten.",
        "app.conflictReload": "Reload configuration",
        "app.conflictTitle": "Field-level conflicts",
        "app.conflictChoose":
          "Choose this window's value or the disk value from the other window for each field.",
        "app.conflictBase": "Base",
        "app.conflictMine": "Mine",
        "app.conflictDisk": "Disk",
        "app.conflictApply": "Apply choices and save",
        "app.conflictDiscard": "Discard my changes",
        "app.conflictResolved": "Conflicts resolved and saved",
        "app.conflictDiscarded": "Discarded this window's configuration changes",
        "common.copy": "Copy",
        "common.retry": "Retry",
        "feedback.title": "Feedback & support",
        "feedback.projectDesc":
          "Unified environment and runtime manager for DeepSeek Harness with six scopes, nine runtime families, and 44 tools.",
        "feedback.repo": "Repository",
        "feedback.issues": "Issues",
        "feedback.releases": "Releases",
        "feedback.marketplace": "Marketplace",
        "feedback.intro":
          "Found a problem or have an idea? Open a GitHub issue with diagnostics attached so it can be triaged faster.",
        "feedback.bug": "Report a problem",
        "feedback.feature": "Suggest a feature",
        "feedback.diagnosticsLabel": "Diagnostics (no variable values or secrets)",
        "feedback.privacy":
          "Feedback is public on GitHub Issues. Do not paste secrets, tokens, or variable values.",
        "feedback.copy": "Copy diagnostics",
        "feedback.copied": "Diagnostics copied",
        "feedback.copyFailed": "The browser blocked clipboard access",
        "feedback.close": "Close",
        "common.close": "Close",
        "audit.title": "Audit trail",
        "audit.scope": "Audit scope",
        "audit.scopeAll": "All scopes",
        "audit.scopeCurrent": "Current scope",
        "audit.filterLabel": "Filter by operation",
        "audit.op.all": "All operations",
        "audit.op.apply": "Apply",
        "audit.op.rollback": "Rollback",
        "audit.op.external": "External write",
        "audit.op.reveal": "Secret reveal",
        "audit.empty": "No audit records yet. Apply a change and it appears here.",
        "audit.emptyFiltered": "No audit records match this filter ({op}).",
        "audit.window": "Showing the latest {shown} of {total} entries",
        "audit.loadMoreCount": "Load more ({count} entries)",
        "audit.cap": "Loaded the latest {shown} of {total} entries; export for more",
        "audit.archiveError": "Audit archive write failed ({count}): {error}",
        "audit.banner":
          "Each row carries the scope, revision, actor, touched keys and a masked diff; a clear-text reveal records key names only, never values.",
        "scope.sys": "System",
        "scope.user": "Current user",
        "scope.dshGlobal": "DSH global",
        "scope.profile": "Profile",
        "scope.session": "Session",
        "scope.project": "Project",
        "os.tab": "System values",
        "os.safety.title": "Write safety",
        "os.safety.summary": "{count} protected keys · strict guard",
        "os.safety.risk.ok": "ok",
        "os.safety.risk.warn": "review",
        "os.safety.risk.high": "high risk",
        "os.safety.elevated": "elevated",
        "os.safety.hardening": "defence {count}/7",
        "os.safety.snapshots": "snapshots {count}",
        "os.snapshots.manage": "Snapshots",
        "os.snapshots.heading": "Retained pre-write snapshots",
        "os.snapshots.hint":
          "Encrypted pre-write snapshots; restore previews first, needs a second confirmation and never restores credential keys",
        "os.snapshots.refresh": "Refresh",
        "os.snapshots.loading": "Loading snapshots…",
        "os.snapshots.loadFailed": "Failed to load snapshots: {detail}",
        "os.snapshots.empty": "No snapshots yet (created by the first write)",
        "os.snapshots.keys": "{keys} keys · {redacted} redacted",
        "os.snapshots.restore": "Restore",
        "os.snapshots.previewing": "Preparing preview…",
        "os.snapshots.preview": "Would set {set}, remove {unset}, skip {skipped} redacted",
        "os.snapshots.previewSet": "Will set: {keys}",
        "os.snapshots.previewUnset": "Will remove: {keys}",
        "os.snapshots.moreKeys": "{keys} (+{count} more)",
        "os.snapshots.previewEmpty":
          "The current scope already matches this snapshot; nothing to restore",
        "os.snapshots.confirmHint": "Confirming saves a pre-restore snapshot before writing",
        "os.snapshots.warnings": "Notes: {detail}",
        "os.snapshots.skipped": "Redacted keys left untouched: {keys}",
        "os.snapshots.confirm": "Confirm restore #{revision}",
        "os.snapshots.cancel": "Cancel",
        "os.snapshots.done": "Restored from snapshot #{revision}",
        "os.snapshots.unchanged": "Already matches snapshot #{revision}; nothing to restore",
        "os.snapshots.failed": "Restore failed: {detail}",
        "os.title": "Environment domains",
        "os.summary":
          "same {same} · differ {differs} · OS-only {osOnly} · plugin-only {pluginOnly}",
        "os.filter": "Filter keys or domains",
        "os.clearFilter": "Clear filter",
        "os.filterEmpty": "No system variables match the filter.",
        "os.loading": "Reading the system environment…",
        "os.refresh": "Re-read",
        "os.reveal": "Show secret values",
        "os.selectImportable": "Select importable",
        "os.import": "Import {count}",
        "os.importHint": "Stage the selected OS values as one plan before writing",
        "os.importTitle": "Import {count} OS variables into {scope}",
        "os.columnKey": "Key",
        "os.columnStatus": "Status",
        "os.columnPlugin": "Plugin value",
        "os.columnOs": "OS value",
        "os.columnDomains": "Domains",
        "os.importOne": "Select for import",
        "os.masked": "Secret masked",
        "os.duplicates": "Case-duplicate OS keys: {keys}",
        "os.degraded":
          "Some domains could not be read ({count} warnings), so the table may be incomplete: {detail}",
        "os.scan.ready": "Scanned {time} · {available}/{total} domains · {entries} values",
        "os.scan.degraded":
          "{available}/{total} domains readable · {entries} values · scanned {time}",
        "os.scan.scanning": "Scanning the system environment…",
        "os.scan.stale": "Cached {time}; refreshing in the background…",
        "os.scan.error": "Scan failed: {detail}",
        "os.scan.unsupported": "This host does not expose scan status",
        "os.empty": "No readable environment domain.",
        "os.emptyHint":
          "Restart DSH in an elevated process to read the machine scope; an empty result can also mean the platform has no such domain.",
        "os.footnote":
          "OS values are read-only here; import stages a reviewed plan. Volatile and shell domains are never written by this plugin.",
        "overview.os.retry": "Retry",
        "overview.os.polling": "The scan is still running in the background; click to retry",
        "tool.os.title": "System environment",
        "tool.os.read": "Read",
        "tool.os.import": "Import",
        "tool.os.preparing": "Preparing",
        "tool.os.running": "Running…",
        "tool.os.failed": "Failed",
        "tool.os.readSummary":
          "{values} values across domains · {differs} differ · {osOnly} OS-only",
        "tool.os.importSummary": "Plan {plan} · {changes} changes",
        "tool.os.appliedSummary": "Applied {applied} changes",
        "tool.os.importPending": "Import plan staged; waiting for apply",
        "tool.os.scan": "{available}/{total} domains · {entries} values · {time}",
        "tool.os.scanRun": "Scanning the system environment…",
        "tool.os.scanError": "Scan failed: {detail}",
        "tool.os.malformed": "Unrecognized result shape; showing raw text",
        "tool.os.empty": "No system domain is available",
        "tool.os.writable": "writable",
        "tool.os.readOnly": "read-only",
        "tool.os.duplicates": "{count} case-duplicate keys",
        "tool.os.retry": "Retry",
        "tool.os.polling": "The scan is still running in the background; click to retry",
        "edit.maskedRequired": "Enter a new secret value; the masked value is never reused.",
        "edit.maskedPlaceholder": "Current secret is masked; enter a new value",
        "edit.maskedHint":
          "The current value is not echoed. Saving replaces the old secret with the value entered here; leaving it blank does not keep the old value.",
        "edit.pathModeReplace": "replace · Replace the whole value (drops entries not included)",
        "edit.pathModePrepend": "prepend · Prepend to the existing PATH (keeps existing entries)",
        "edit.pathModeAppend": "append · Append to the existing PATH (keeps existing entries)",
        "edit.pathScopeHint":
          "PATH is mirrored to the operating system {scope} environment. append / prepend read the current PATH and keep existing entries; only replace swaps the whole value.",
        "edit.pathReplaceWarning":
          "Replacing removes existing PATH entries not included above. Prefer append or prepend; review the full PATH in the generated plan before confirming.",
        "variables.systemTitle": "System values (OS environment)",
        "variables.osScopeHint":
          "Plugin comparison scope: {scope} (edits here never write the plugin scope)",
        "variables.osWriteTargetHint":
          "This view shows the live OS environment next to the “{scope}” scope and never writes the plugin scope. To change system variables or system PATH, switch to the “{sys}” scope above (enable machine-level writes in Overview and run DSH as administrator); to change the current user environment without administrator rights, switch to the “{user}” scope and add or edit variables — user scope writes HKCU and user PATH.",
        "runtimes.confirm.user":
          "Point the user-scope PATH and {envKey} to {version}; PATH is merged with the existing user PATH and mirrored to the user environment.",
        "runtimes.confirm.sys":
          "Point the system-scope PATH and {envKey} to {version}; PATH is merged with existing system entries and requires machine-level writes enabled and DSH running as administrator.",
        "runtimes.confirm.scope":
          "Point the {scope} scope PATH and {envKey} to {version} (plugin scope only).",
        "runtimes.source.sys": "From the operating system environment",
        "runtimes.source.user": "From the operating system user environment",
        "runtimes.source.scope": "From the current plugin scope",
        "runtimes.active": "Active now",
        "runtimes.activeSuffix.sys": " · system environment",
        "runtimes.activeSuffix.user": " · user environment",
        "runtimes.envOverrideDefault": " (override; default {envKey})",
        "runtimes.activeVersionValue": "Active {version}",
        "runtimes.lockedStatus": " · locked {version}",
        "runtimes.filterInstalled": "Filter among {count} installed versions",
        "runtimes.chooseInstalled": "Choose an installed version ({count})",
        "runtimes.nativeVersionCount": "{count} built-in versions",
        "runtimes.defaultEnvKeyNote": "Default {envKey}",
        "runtimes.activeChipTitle": "Active version {version}; click to choose again",
        "runtimes.unregisterWithInstalled":
          "This family still has {count} installed versions. Unregistering only removes them from the plugin ledger and does not delete files on disk; continue?",
        "runtimes.useOtherEnvKey": "Use {envKey}",
        "variables.effectiveShown": "Loaded {shown} of {total} effective variables.",
        "variables.loadMore": "Load more",
        "variables.hide": "Hide",
        "runtime.lockfile.cwd": "Project directory",
        "variables.loadingMore": "Loading…",
        "variables.capNote":
          "This scope has {total} variables; only {shown} are loaded (single-load cap). Use export or reduce the variable count for the complete set.",
        "path.readOnly": "This scope is read-only; runtime version cannot be switched here",
        "path.shadowedOnly": "Shadowed",
        "overview.effectivePartial": "Merged across scopes · {shown} of {total} loaded",
        "overview.jobsCollapse": "Collapse jobs",
        "overview.jobsExpand": "Show all {count} jobs",
        "runtime.import.scanFailed": "Scan failed; see the error below.",
      },
    };
    /** Accept a browser language tag or a saved preference. */
    function normalizeLocale(value) {
      return String(value ?? "")
        .toLowerCase()
        .startsWith("en")
        ? "en"
        : "zh";
    }
    /** Translate one key, substituting `{name}` placeholders. */
    function translate(locale, key, vars = {}) {
      return (MESSAGES[locale][key] ?? MESSAGES.zh[key] ?? key).replace(
        /\{([A-Za-z0-9_]+)\}/gu,
        (match, name) => (name in vars ? String(vars[name]) : match),
      );
    }
    /** Build a locale store that persists the choice when storage is available. */
    function createI18n(options = {}) {
      let current;
      try {
        current = normalizeLocale(
          options.storage?.getItem("dsh-env.locale") ?? options.language ?? "zh",
        );
      } catch {
        current = normalizeLocale(options.language);
      }
      const save = (next) => {
        current = next;
        try {
          options.storage?.setItem("dsh-env.locale", next);
        } catch {}
        return current;
      };
      return {
        getLocale: () => current,
        setLocale: save,
        toggle: () => save(current === "zh" ? "en" : "zh"),
        t: (key, vars) => translate(current, key, vars),
      };
    }
    // src/client/pages/audit.ts
    /**
     * Operations the audit page can filter on.
     *
     * `reveal` joins the write operations because a clear-text disclosure is an
     * auditable event even though it never advances a revision.
     */
    var AUDIT_OP_FILTERS = ["all", "apply", "rollback", "external", "reveal"];
    /** Message key for a filter; `all` covers records of every operation. */
    var AUDIT_OP_KEYS = {
      all: "audit.op.all",
      apply: "audit.op.apply",
      rollback: "audit.op.rollback",
      external: "audit.op.external",
      reveal: "audit.op.reveal",
    };
    /** Keep records matching the selected operation, preserving order. */
    function filterAuditRecords(records, op) {
      return op === "all" ? [...records] : records.filter((row) => row.op === op);
    }
    /** Message key for one journal row's operation badge, if it has one. */
    function auditOpKey(op) {
      return op === "reveal" ? "audit.op.reveal" : void 0;
    }
    function createAuditPage(ui) {
      const { React, h, icon, badge, formatTime, t } = ui;
      return function AuditPage(props) {
        const {
          audit,
          data,
          auditScoped,
          setAuditScoped,
          auditOp,
          setAuditOp,
          loadAudit,
          auditBusy,
          downloadAudit,
          downloadAuditCsv,
        } = props;
        const opFilter = AUDIT_OP_FILTERS.includes(auditOp) ? auditOp : "all";
        const rawRecords = (audit?.records || data?.journal || []).filter(Boolean);
        const auditRecords = filterAuditRecords(rawRecords, opFilter);
        const usingAudit = Boolean(audit?.records);
        const total = usingAudit
          ? (audit?.total ?? auditRecords.length)
          : opFilter === "all"
            ? (data?.journalTotal ?? rawRecords.length)
            : auditRecords.length;
        const remaining = Math.max(0, total - rawRecords.length);
        const canLoadMore = usingAudit && remaining > 0 && rawRecords.length < 2e3;
        const archiveErrors = Array.isArray(audit?.archive?.errors) ? audit.archive.errors : [];
        const countText =
          opFilter === "all" || usingAudit
            ? `${total} 条`
            : `${auditRecords.length} / ${rawRecords.length} 条`;
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-section" },
            h(
              "div",
              { className: "dsh-env-section-title" },
              t("audit.title"),
              badge(countText, ""),
            ),
            h("span", { style: { flex: 1 } }),
            h(
              "div",
              {
                className: "dsh-env-segment",
                role: "group",
                "aria-label": t("audit.scope"),
              },
              h(
                "button",
                {
                  type: "button",
                  className: auditScoped ? "" : "active",
                  "aria-pressed": !auditScoped,
                  onClick: () => setAuditScoped(false),
                },
                t("audit.scopeAll"),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: auditScoped ? "active" : "",
                  "aria-pressed": auditScoped,
                  onClick: () => setAuditScoped(true),
                },
                t("audit.scopeCurrent"),
              ),
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => loadAudit(auditScoped, 0, opFilter),
                disabled: auditBusy,
              },
              auditBusy ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
              "刷新",
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => downloadAudit(opFilter),
                disabled: !rawRecords.length || auditBusy,
              },
              icon("download", 12),
              "下载 JSON",
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => downloadAuditCsv(opFilter),
                disabled: !rawRecords.length || auditBusy,
              },
              icon("download", 12),
              "下载 CSV",
            ),
          ),
          h(
            "div",
            {
              className: "dsh-env-banner info",
              style: { marginBottom: "9px" },
            },
            t("audit.banner"),
          ),
          archiveErrors.length
            ? h(
                "div",
                {
                  className: "dsh-env-banner error",
                  style: { marginBottom: "9px" },
                },
                t("audit.archiveError", {
                  count: archiveErrors.length,
                  error: archiveErrors[0] ?? "",
                }),
              )
            : null,
          h(
            "div",
            {
              className: "dsh-env-segment",
              role: "group",
              "aria-label": t("audit.filterLabel"),
            },
            ...AUDIT_OP_FILTERS.map((op) =>
              h(
                "button",
                {
                  key: op,
                  type: "button",
                  className: opFilter === op ? "active" : "",
                  "aria-pressed": opFilter === op,
                  onClick: () => setAuditOp(op),
                },
                t(AUDIT_OP_KEYS[op]),
              ),
            ),
          ),
          remaining > 0
            ? h(
                "div",
                {
                  className: "dsh-env-muted",
                  style: {
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    marginBottom: "9px",
                  },
                },
                h(
                  "span",
                  null,
                  canLoadMore
                    ? t("audit.window", {
                        shown: rawRecords.length,
                        total,
                      })
                    : t("audit.cap", {
                        shown: rawRecords.length,
                        total,
                      }),
                ),
                canLoadMore
                  ? h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-env-btn ghost",
                        onClick: () => loadAudit(auditScoped, rawRecords.length, opFilter),
                        disabled: auditBusy,
                      },
                      auditBusy ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
                      t("audit.loadMoreCount", { count: Math.min(500, remaining) }),
                    )
                  : null,
              )
            : null,
          auditRecords.length
            ? h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, "时间"),
                    h("th", null, "操作"),
                    h("th", null, "作用域"),
                    h("th", null, "变更"),
                    h("th", null, "操作人"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  auditRecords.map((row) => {
                    const diff = Array.isArray(row.diff) ? row.diff : [];
                    const added = diff.filter((item) => item.action === "add").length;
                    const changed = diff.filter((item) => item.action === "update").length;
                    const removed = diff.filter((item) => item.action === "remove").length;
                    const diffKeys = diff.map((item) => item.key).filter((key) => Boolean(key));
                    return h(
                      "tr",
                      { key: row.seq },
                      h("td", { className: "dsh-env-muted" }, formatTime(row.ts)),
                      h(
                        "td",
                        null,
                        badge(
                          auditOpKey(row.op) ? t(auditOpKey(row.op)) : row.op,
                          row.op === "rollback" ? "warn" : row.op === "reveal" ? "info" : "success",
                        ),
                      ),
                      h("td", { className: "dsh-env-code" }, row.scope),
                      h(
                        "td",
                        null,
                        h(
                          "div",
                          { className: "dsh-env-chips" },
                          added ? badge(`+${added}`, "success") : null,
                          changed ? badge(`~${changed}`, "warn") : null,
                          removed ? badge(`-${removed}`, "error") : null,
                          diffKeys.length
                            ? h(
                                "span",
                                {
                                  className: "dsh-env-muted",
                                  title: diffKeys.join(", "),
                                  style: {
                                    maxWidth: "180px",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  },
                                },
                                diffKeys.slice(0, 3).join(", ") + (diffKeys.length > 3 ? " …" : ""),
                              )
                            : null,
                          diff.length
                            ? null
                            : h(
                                "span",
                                { className: "dsh-env-muted" },
                                (row.keys || []).join(", ") || "—",
                              ),
                        ),
                      ),
                      h(
                        "td",
                        { className: "dsh-env-muted" },
                        row.actor || "unknown",
                        row.before ? ` · 快照 ${row.before}` : "",
                      ),
                    );
                  }),
                ),
              )
            : h(
                "div",
                { className: "dsh-env-empty" },
                auditBusy
                  ? "正在读取审计记录…"
                  : opFilter === "all"
                    ? t("audit.empty")
                    : t("audit.emptyFiltered", { op: t(AUDIT_OP_KEYS[opFilter]) }),
              ),
        );
      };
    }
    // src/client/pages/diagnostics.ts
    function createDiagnosticsPage(ui) {
      const { React, h, icon, badge, useState, scopeLabelOf } = ui;
      return function DiagnosticsPage(props) {
        const { diagnostics, errors, warnings, scopeReadOnly, openFix, openExport } = props;
        const [severity, setSeverity] = useState("all");
        const [query, setQuery] = useState("");
        const keyword = query.trim().toLowerCase();
        const filtering = severity !== "all" || Boolean(keyword);
        const shown = diagnostics.filter((row) => {
          if (severity !== "all" && row.severity !== severity) return false;
          if (!keyword) return true;
          return [row.message, row.code, row.key, row.fix, row.scope]
            .filter((value) => value !== void 0 && value !== null)
            .some((value) => String(value).toLowerCase().includes(keyword));
        });
        const severityButton = (id, label, count) =>
          h(
            "button",
            {
              type: "button",
              className: severity === id ? "active" : "",
              "aria-pressed": severity === id,
              onClick: () => setSeverity(id),
            },
            label,
            h("span", { className: "dsh-env-count" }, String(count)),
          );
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-section" },
            h(
              "div",
              { className: "dsh-env-section-title" },
              "环境体检",
              errors ? badge(`${errors} 错误`, "error") : null,
              warnings ? badge(`${warnings} 警告`, "warn") : null,
            ),
            h("span", { style: { flex: 1 } }),
            h("input", {
              className: "dsh-env-input",
              style: { maxWidth: "210px" },
              value: query,
              placeholder: "搜索诊断信息 / 代码 / 键",
              "aria-label": "搜索诊断信息",
              onChange: (event) => setQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  setQuery("");
                }
              },
            }),
            h(
              "div",
              {
                className: "dsh-env-segment",
                role: "group",
                "aria-label": "按严重级别筛选诊断",
              },
              severityButton("all", "全部", diagnostics.length),
              severityButton(
                "error",
                "错误",
                diagnostics.filter((row) => row.severity === "error").length,
              ),
              severityButton(
                "warning",
                "警告",
                diagnostics.filter((row) => row.severity === "warning").length,
              ),
            ),
            filtering
              ? h(
                  "button",
                  {
                    className: "dsh-env-btn ghost",
                    type: "button",
                    title: "清空筛选",
                    onClick: () => {
                      setSeverity("all");
                      setQuery("");
                    },
                  },
                  "清空筛选",
                )
              : null,
            h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: openFix,
                disabled: scopeReadOnly || diagnostics.length === 0,
              },
              icon("wrench", 12),
              "一键修复",
            ),
          ),
          diagnosisList(shown, diagnostics.length, scopeLabelOf),
          h(
            "div",
            { className: "dsh-env-section" },
            h("div", { className: "dsh-env-section-title" }, "导出当前作用域"),
            h(
              "button",
              {
                className: "dsh-env-btn",
                onClick: openExport,
              },
              icon("download", 12),
              "导出",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-empty" },
            "支持 .env / JSON / YAML；默认掩码密钥，导出明文需要二次确认。",
          ),
        );
      };
      function diagnosisList(shown, total, scopeLabelOf) {
        if (shown.length)
          return shown.map((row, index) =>
            h(
              "div",
              {
                className: "dsh-env-diag",
                key: (row.code || "") + ":" + (row.key || "") + ":" + index,
              },
              h("span", { className: "dsh-env-diag-dot " + row.severity }),
              h(
                "div",
                { className: "dsh-env-diag-body" },
                h("div", { className: "dsh-env-diag-msg" }, row.message),
                h(
                  "div",
                  { className: "dsh-env-diag-meta" },
                  `${scopeLabelOf(row.scope)} · ${row.code}` + (row.key ? ` · ${row.key}` : ""),
                ),
                row.fix ? h("div", { className: "dsh-env-diag-meta" }, "建议：", row.fix) : null,
              ),
            ),
          );
        return h(
          "div",
          { className: "dsh-env-empty" },
          total ? "没有匹配的诊断项。" : "当前作用域没有诊断项。",
        );
      }
    }
    // src/client/pages/overview-activity-sections.ts
    function createOverviewActivitySections(props) {
      const { React, h, badge, t, scopeLabelOf, formatTime } = props.ui;
      const { data, jobsExpanded, setJobsExpanded, jobBusy, runJob, pending, diagnostics } = props;
      const allJobs = data?.jobs || [];
      const visibleJobs = jobsExpanded ? allJobs : allJobs.slice(0, 4);
      return {
        jobsSectionBody: allJobs.length
          ? h(
              React.Fragment,
              null,
              visibleJobs.map((row, index) =>
                h(
                  "div",
                  {
                    className: "dsh-env-diag",
                    key: row.id || index,
                  },
                  h("span", {
                    className:
                      "dsh-env-diag-dot " +
                      (row.status === "failed" || row.status === "interrupted" ? "error" : "info"),
                  }),
                  h(
                    "div",
                    { className: "dsh-env-diag-body" },
                    h("div", { className: "dsh-env-diag-msg" }, row.label || row.id),
                    h(
                      "div",
                      { className: "dsh-env-diag-meta" },
                      `${row.status}${row.progress ? ` · ${row.progress}` : ""}${row.error?.message ? ` · ${row.error.message}` : ""}`,
                    ),
                  ),
                  row.id && row.status === "running"
                    ? h(
                        "button",
                        {
                          className: "dsh-env-link",
                          style: { marginLeft: "auto" },
                          disabled: jobBusy === row.id + ":cancel",
                          onClick: () => runJob(row.id, "cancel"),
                        },
                        "取消",
                      )
                    : row.id && (row.status === "failed" || row.status === "interrupted")
                      ? h(
                          "button",
                          {
                            className: "dsh-env-link",
                            style: { marginLeft: "auto" },
                            disabled: jobBusy === row.id + ":retry",
                            onClick: () => runJob(row.id, "retry"),
                          },
                          "重试",
                        )
                      : null,
                ),
              ),
              allJobs.length > 4
                ? h(
                    "div",
                    { style: { marginTop: "6px" } },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-env-link",
                        "aria-expanded": jobsExpanded,
                        onClick: () => setJobsExpanded(!jobsExpanded),
                      },
                      jobsExpanded
                        ? t("overview.jobsCollapse")
                        : t("overview.jobsExpand", { count: allJobs.length }),
                    ),
                  )
                : null,
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              pending ? "正在加载后台任务…" : "没有后台安装任务。",
            ),
        diagnosticsSectionBody: diagnostics.length
          ? diagnostics.slice(0, 4).map((row, index) =>
              h(
                "div",
                {
                  className: "dsh-env-diag",
                  key: index,
                },
                h("span", { className: "dsh-env-diag-dot " + row.severity }),
                h(
                  "div",
                  { className: "dsh-env-diag-body" },
                  h("div", { className: "dsh-env-diag-msg" }, row.message),
                  h(
                    "div",
                    { className: "dsh-env-diag-meta" },
                    `${scopeLabelOf(row.scope)} · ${row.code}` + (row.key ? ` · ${row.key}` : ""),
                  ),
                ),
              ),
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              pending ? "正在加载诊断…" : "当前作用域没有诊断项。",
            ),
        journalSectionBody: (data?.journal || []).length
          ? (data?.journal || []).slice(0, 4).map((row) =>
              h(
                "div",
                {
                  className: "dsh-env-diag",
                  key: row.seq,
                },
                h("span", { className: "dsh-env-diag-dot info" }),
                h(
                  "div",
                  { className: "dsh-env-diag-body" },
                  h(
                    "div",
                    { className: "dsh-env-diag-msg" },
                    badge(row.op, row.op === "rollback" ? "warn" : "success"),
                    " ",
                    (row.keys || []).slice(0, 6).join(", ") || row.after || "(无键)",
                  ),
                  h(
                    "div",
                    { className: "dsh-env-diag-meta" },
                    `${scopeLabelOf(row.scope)} · ${formatTime(row.ts)} · ${row.actor || "unknown"}`,
                  ),
                ),
              ),
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              pending ? "正在加载最近变更…" : "还没有已提交的变更记录。",
            ),
      };
    }
    // src/client/pages/overview-customize.ts
    var OVERVIEW_ALL_METRICS = ["effective", "runtimes", "system", "diagnostics", "snapshots"];
    var OVERVIEW_ALL_SECTIONS = ["runtimes", "projects", "jobs", "diagnostics", "journal"];
    function renderOverviewCustomizePanel(props) {
      const { h } = props.ui;
      const {
        customizeOpen,
        setCustomizeOpen,
        resetOverviewPrefs,
        overviewPrefs,
        updateOverview,
        toggleMetric,
        toggleSection,
        metricLabel,
        sectionLabel,
      } = props;
      const customizeRow = (key, label, visible, index, total, onToggle, onMove) =>
        h(
          "div",
          {
            className: "dsh-env-customize-row",
            key,
          },
          h(
            "label",
            { className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: visible,
              onChange: onToggle,
            }),
            label,
          ),
          h(
            "div",
            { className: "dsh-env-customize-actions" },
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                type: "button",
                title: "上移",
                "aria-label": "上移",
                disabled: index <= 0,
                onClick: () => onMove(-1),
              },
              "↑",
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                type: "button",
                title: "下移",
                "aria-label": "下移",
                disabled: index >= total - 1,
                onClick: () => onMove(1),
              },
              "↓",
            ),
          ),
        );
      return customizeOpen
        ? h(
            "div",
            { className: "dsh-env-customize" },
            h(
              "div",
              { className: "dsh-env-customize-head" },
              h("div", { className: "dsh-env-section-title" }, "总览界面自定义"),
              h(
                "div",
                { className: "dsh-env-customize-actions" },
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    type: "button",
                    onClick: () => resetOverviewPrefs(),
                  },
                  "恢复默认",
                ),
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    type: "button",
                    onClick: () => setCustomizeOpen(false),
                  },
                  "完成",
                ),
              ),
            ),
            h(
              "label",
              {
                className: "dsh-env-check",
                style: { marginBottom: "10px" },
              },
              h("input", {
                type: "checkbox",
                checked: overviewPrefs.compact,
                onChange: (event) => updateOverview({ compact: event.target.checked }),
              }),
              "紧凑模式",
            ),
            h(
              "div",
              { className: "dsh-env-customize-group" },
              h("div", { className: "dsh-env-customize-label" }, "指标卡片"),
              overviewPrefs.metrics.map((id, index) =>
                customizeRow(
                  "metric-" + id,
                  metricLabel[id],
                  true,
                  index,
                  overviewPrefs.metrics.length,
                  () => toggleMetric(id),
                  (delta) =>
                    updateOverview({ metrics: moveListItem(overviewPrefs.metrics, index, delta) }),
                ),
              ),
              OVERVIEW_ALL_METRICS.filter((id) => !overviewPrefs.metrics.includes(id)).map((id) =>
                customizeRow(
                  "metric-" + id,
                  metricLabel[id],
                  false,
                  0,
                  1,
                  () => toggleMetric(id),
                  () => {},
                ),
              ),
            ),
            h(
              "div",
              { className: "dsh-env-customize-group" },
              h("div", { className: "dsh-env-customize-label" }, "显示分区"),
              overviewPrefs.sections.map((id, index) =>
                customizeRow(
                  "section-" + id,
                  sectionLabel[id],
                  true,
                  index,
                  overviewPrefs.sections.length,
                  () => toggleSection(id),
                  (delta) =>
                    updateOverview({
                      sections: moveListItem(overviewPrefs.sections, index, delta),
                    }),
                ),
              ),
              OVERVIEW_ALL_SECTIONS.filter((id) => !overviewPrefs.sections.includes(id)).map((id) =>
                customizeRow(
                  "section-" + id,
                  sectionLabel[id],
                  false,
                  0,
                  1,
                  () => toggleSection(id),
                  () => {},
                ),
              ),
            ),
          )
        : null;
    }
    // src/client/pages/overview-project-section.ts
    function renderOverviewProjectSection(props) {
      const { React, h, badge } = props.ui;
      const {
        data,
        openScope,
        projectBusy,
        runProject,
        pendingDelete,
        setPendingDelete,
        removeProject,
        pending,
      } = props;
      return h(
        React.Fragment,
        null,
        data?.activeProject
          ? h(
              "div",
              {
                className: "dsh-env-muted",
                style: { marginBottom: "6px" },
              },
              "当前项目：",
              badge(data.activeProject.scope.replace(/^project:/u, ""), "success"),
              h("span", { style: { marginLeft: "8px" } }, data.activeProject.file),
            )
          : null,
        (data?.projects || []).length
          ? h(
              "div",
              { className: "dsh-env-table" },
              (data?.projects || []).map((row) => {
                const active = data?.activeProject?.scope === row.id;
                return h(
                  "div",
                  {
                    className: "dsh-env-section-title",
                    key: row.id,
                    style: { padding: "6px 0" },
                  },
                  badge(row.id.replace(/^project:/u, ""), "path"),
                  h("span", { style: { marginLeft: "8px" } }, row.origin || "—"),
                  (row.globs || []).length
                    ? h(
                        "span",
                        { className: "dsh-env-muted" },
                        ` · ${(row.globs || []).join(", ")}`,
                      )
                    : null,
                  active ? badge("当前", "success") : null,
                  h(
                    "div",
                    {
                      className: "dsh-env-chips",
                      style: { marginLeft: "auto" },
                    },
                    h(
                      "button",
                      {
                        className: "dsh-env-link",
                        onClick: () => openScope(row.id),
                        title: "在变量页打开该项目作用域",
                      },
                      "查看变量",
                    ),
                    h(
                      "button",
                      {
                        className: "dsh-env-link",
                        disabled: Boolean(projectBusy),
                        title: active
                          ? "重新读取项目根目录下的 .dshenv.toml 并应用 [env]"
                          : "读取项目根目录下的 .dshenv.toml，应用 [env] 并设为当前项目",
                        onClick: () => runProject(row, false),
                      },
                      active ? "重新应用" : "激活",
                    ),
                    active
                      ? h(
                          "button",
                          {
                            className: "dsh-env-link",
                            disabled: Boolean(projectBusy),
                            onClick: () => runProject(row, true),
                          },
                          "取消激活",
                        )
                      : pendingDelete === row.id
                        ? [
                            h(
                              "button",
                              {
                                className: "dsh-env-link",
                                key: "confirm",
                                disabled: Boolean(projectBusy),
                                title: "同时删除该项目作用域下的全部变量与快照",
                                onClick: () => removeProject(row),
                              },
                              "确认删除（含变量）",
                            ),
                            h(
                              "button",
                              {
                                className: "dsh-env-link",
                                key: "cancel",
                                disabled: Boolean(projectBusy),
                                onClick: () => setPendingDelete(""),
                              },
                              "取消",
                            ),
                          ]
                        : h(
                            "button",
                            {
                              className: "dsh-env-link",
                              disabled: Boolean(projectBusy),
                              title: "删除该项目作用域，不影响磁盘文件",
                              onClick: () => setPendingDelete(row.id),
                            },
                            "删除",
                          ),
                  ),
                );
              }),
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              pending ? "正在加载项目…" : "还没有绑定项目目录。子目录会继承最深匹配的项目变量。",
            ),
      );
    }
    // src/client/pages/overview-runtime-section.ts
    function renderOverviewRuntimeSection(props) {
      const { h, badge } = props.ui;
      const { selectedRuntimes, openVersions, openInstall, pending, runtimeRows } = props;
      return selectedRuntimes.length
        ? h(
            "div",
            { className: "dsh-env-runtime-grid" },
            selectedRuntimes.map((row) =>
              h(
                "div",
                {
                  className: "dsh-env-runtime",
                  key: row.id,
                },
                h(
                  "div",
                  { className: "dsh-env-runtime-top" },
                  h(
                    "div",
                    { className: "dsh-env-runtime-name" },
                    row.displayName || row.id,
                    badge(row.adapter || "native", "path"),
                    row.envKeyOverride ? badge("变量已覆盖", "path") : null,
                    row.locked ? badge(`锁定 ${row.locked}`, "lock") : null,
                  ),
                  h(
                    "div",
                    { className: "dsh-env-card-actions" },
                    h(
                      "button",
                      {
                        className: "dsh-env-link",
                        onClick: () => openVersions(row.id),
                      },
                      "版本",
                    ),
                    h(
                      "button",
                      {
                        className: "dsh-env-link",
                        onClick: () => openInstall(row.id),
                      },
                      "安装",
                    ),
                  ),
                ),
                h(
                  "div",
                  {
                    className: "dsh-env-muted dsh-env-runtime-root",
                    title: row.root || "未探测到根目录",
                  },
                  row.root || "未探测到根目录",
                ),
                row.adapter !== "native" && row.nativeRoot && !sameUiPath(row.nativeRoot, row.root)
                  ? h(
                      "div",
                      {
                        className: "dsh-env-muted dsh-env-runtime-root dsh-env-runtime-native-root",
                        title: row.nativeRoot,
                      },
                      "内置下载/回退根：" +
                        row.nativeRoot +
                        ((row.nativeInstalled || []).length
                          ? " · " + (row.nativeInstalled || []).length + " 个内置版本"
                          : ""),
                    )
                  : null,
                h("div", { className: "dsh-env-runtime-meta" }, h("span", null, row.envKey || "—")),
                h(
                  "div",
                  { className: "dsh-env-chips" },
                  (row.installed || []).slice(0, 8).map((version) =>
                    h(
                      "span",
                      {
                        className:
                          "dsh-env-chip" +
                          ((row.scopeVersion || row.active) === version ? " active" : ""),
                        key: version,
                      },
                      version,
                    ),
                  ),
                  (row.installed || []).length === 0
                    ? h("span", { className: "dsh-env-muted" }, "尚未安装")
                    : null,
                ),
              ),
            ),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            pending
              ? "正在加载运行时…"
              : runtimeRows.length
                ? "未选择运行环境。点击「自选配置」勾选需要管理的运行时。"
                : "运行时服务尚未返回数据。",
          );
    }
    // src/client/pages/overview.ts
    function createOverviewPage(ui) {
      const { React, h, icon, badge, formatTime, t, useState, scopeLabelOf } = ui;
      return function OverviewPage(props) {
        const {
          data,
          detailLoading,
          scopes,
          selectedRuntimes,
          installedCount,
          effectiveEntries,
          errors,
          warnings,
          diagnostics,
          runtimeRows,
          overviewPrefs,
          setOverviewPrefs,
          resetOverviewPrefs,
          setModal,
          setTab,
          setVariableMode,
          setFilter,
          setKindFilter,
          openVersions,
          openInstall,
          openProject,
          openScope,
          callTool,
          notify,
          load,
          osStatus,
          osStatusError,
          osStatusExhausted,
          reloadOsStatus,
        } = props;
        const [projectBusy, setProjectBusy] = useState("");
        const [pendingDelete, setPendingDelete] = useState("");
        const [customizeOpen, setCustomizeOpen] = useState(false);
        const [jobBusy, setJobBusy] = useState("");
        const [jobsExpanded, setJobsExpanded] = useState(false);
        const navigateMetric = (id) => {
          if (id === "effective") {
            setVariableMode("effective");
            setFilter("");
            setKindFilter("all");
            setTab("variables");
          } else if (id === "system") {
            setVariableMode("system");
            setFilter("");
            setKindFilter("all");
            setTab("variables");
          } else if (id === "diagnostics") setTab("diagnostics");
          else if (id === "snapshots") setTab("snapshots");
          else setTab("runtimes");
        };
        const cardProps = (id) => ({
          className: "dsh-env-card dsh-env-card-link",
          title: t("点击查看"),
          onClick: () => navigateMetric(id),
        });
        const metricHeader = (id, iconName, label) =>
          h(
            "div",
            { className: "dsh-env-metric-head" },
            h("div", { className: "dsh-env-metric-label" }, icon(iconName, 14), label),
            h(
              "button",
              {
                type: "button",
                className: "dsh-env-metric-jump",
                title: t("点击查看"),
                "aria-label": label + " · " + t("点击查看"),
                onClick: (event) => {
                  event.stopPropagation();
                  navigateMetric(id);
                },
              },
              "→",
            ),
          );
        const runJob = async (jobId, action) => {
          if (!jobId) return;
          setJobBusy(jobId + ":" + action);
          try {
            await callTool("runtime_job", {
              action,
              jobId,
              ...(action === "cancel" ? { reason: "cancel from overview panel" } : {}),
            });
            notify(action === "cancel" ? "已请求取消后台任务" : "已重试后台任务");
            await load();
          } catch (reason) {
            notify(errorText(reason), "error");
          } finally {
            setJobBusy("");
          }
        };
        const updateOverview = (patch) =>
          setOverviewPrefs({
            ...overviewPrefs,
            ...patch,
          });
        const toggleMetric = (id) => {
          const visible = overviewPrefs.metrics.includes(id);
          updateOverview({
            metrics: visible
              ? overviewPrefs.metrics.filter((item) => item !== id)
              : [...overviewPrefs.metrics, id],
          });
        };
        const toggleSection = (id) => {
          const visible = overviewPrefs.sections.includes(id);
          updateOverview({
            sections: visible
              ? overviewPrefs.sections.filter((item) => item !== id)
              : [...overviewPrefs.sections, id],
          });
        };
        const toggleCollapsed = (id) => {
          const collapsed = overviewPrefs.collapsed.includes(id);
          updateOverview({
            collapsed: collapsed
              ? overviewPrefs.collapsed.filter((item) => item !== id)
              : [...overviewPrefs.collapsed, id],
          });
        };
        const removeProject = async (row) => {
          setProjectBusy(row.id);
          try {
            await callTool("env_project", {
              action: "remove",
              name: row.id.replace(/^project:/u, ""),
              force: true,
            });
            setPendingDelete("");
            notify(`已删除项目 ${row.id.replace(/^project:/u, "")} 及其变量`);
            await load();
          } catch (reason) {
            notify(errorText(reason), "error");
          } finally {
            setProjectBusy("");
          }
        };
        const runProject = async (row, deactivate) => {
          if (!deactivate && !row.origin) {
            notify("项目根目录为空，无法激活", "error");
            return;
          }
          setProjectBusy(row.id);
          try {
            if (deactivate) {
              await callTool("env_project", { action: "deactivate" });
              notify("已取消项目激活");
              await load();
            } else {
              const preview = await callTool("env_project", {
                action: "preview",
                cwd: row.origin,
              });
              if (!preview?.found) {
                notify(`未在 ${row.origin} 找到 .dshenv.toml，请先添加项目标记文件`, "error");
                return;
              }
              setModal({
                kind: "project-activate",
                preview,
                title: `激活 ${row.id}`,
              });
            }
          } catch (reason) {
            notify(errorText(reason), "error");
          } finally {
            setProjectBusy("");
          }
        };
        const pending = data?.partial === true && detailLoading;
        const pendingValue = h("span", { className: "dsh-env-muted" }, "…");
        const pendingHint = (text) => h("div", { className: "dsh-env-metric-hint" }, text);
        const osScan = osStatus?.scan;
        const osScanning =
          !osScan || osScan.state === "idle" || osScan.state === "scanning" || osScan.refreshing;
        const osHint = osStatusError
          ? `状态不可用：${osStatusError}`
          : osStatusExhausted
            ? t("overview.os.polling")
            : !osScan
              ? osStatus
                ? "当前宿主未提供扫描状态"
                : "启动扫描中…"
              : osScan.state === "error"
                ? `扫描失败：${osScan.error || "部分系统域不可读"}`
                : osScan.state === "idle" || osScan.state === "scanning"
                  ? "正在扫描系统环境…"
                  : osScan.state === "degraded"
                    ? `${osScan.unavailable} 个域不可读 · 已读取 ${osScan.entries} 项`
                    : osScan.stale
                      ? `缓存于 ${osScan.finishedAt ? formatTime(osScan.finishedAt) : "较早时间"}，正在刷新…`
                      : `${osScan.entries} 项 · ${osScan.finishedAt ? formatTime(osScan.finishedAt) : "已扫描"}`;
        const effectiveLoaded = Array.isArray(data?.effective);
        const hasEffectiveCount = typeof data?.effectiveCount === "number";
        const effectiveTotal = hasEffectiveCount
          ? data?.effectiveCount
          : effectiveLoaded
            ? effectiveEntries.length
            : scopes.reduce((n, s) => n + (s.count || 0), 0);
        const metricCards = {
          effective: h(
            "div",
            cardProps("effective"),
            metricHeader("effective", "layers", "生效变量"),
            h("div", { className: "dsh-env-metric-value" }, String(effectiveTotal)),
            h(
              "div",
              { className: "dsh-env-metric-hint" },
              hasEffectiveCount || effectiveLoaded
                ? hasEffectiveCount && effectiveLoaded && effectiveEntries.length < effectiveTotal
                  ? t("overview.effectivePartial", {
                      shown: effectiveEntries.length,
                      total: effectiveTotal,
                    })
                  : "当前作用域跨层合并"
                : "六个作用域合计",
            ),
          ),
          runtimes: h(
            "div",
            cardProps("runtimes"),
            metricHeader("runtimes", "box", "运行时"),
            h(
              "div",
              { className: "dsh-env-metric-value" },
              pending ? pendingValue : String(selectedRuntimes.length),
            ),
            pending
              ? pendingHint("正在加载运行时…")
              : h(
                  "div",
                  { className: "dsh-env-metric-hint" },
                  `${installedCount} 个已安装版本${runtimeRows.length > selectedRuntimes.length ? ` · ${runtimeRows.length - selectedRuntimes.length} 个未选` : ""}`,
                ),
          ),
          system: h(
            "div",
            cardProps("system"),
            metricHeader("system", "terminal", "系统环境"),
            h(
              "div",
              { className: "dsh-env-metric-value" },
              osScan ? `${osScan.available}/${osScan.total}` : "…",
            ),
            h(
              "div",
              {
                className: "dsh-env-metric-hint",
                title: osHint,
              },
              osScanning && !osStatus
                ? "启动扫描中…"
                : osScan?.state === "error"
                  ? "扫描失败"
                  : osHint,
              (osStatusError || osStatusExhausted || osScan?.state === "error") &&
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    style: { marginLeft: "6px" },
                    onClick: (event) => {
                      event.stopPropagation();
                      reloadOsStatus();
                    },
                    onKeyDown: (event) => event.stopPropagation(),
                  },
                  t("overview.os.retry"),
                ),
            ),
          ),
          diagnostics: h(
            "div",
            cardProps("diagnostics"),
            metricHeader("diagnostics", "alert", "诊断"),
            h(
              "div",
              { className: "dsh-env-metric-value" },
              pending ? pendingValue : String(errors + warnings),
            ),
            pending
              ? pendingHint("正在加载诊断…")
              : h(
                  "div",
                  { className: "dsh-env-metric-hint" },
                  errors ? `${errors} 个错误` : warnings ? `${warnings} 个警告` : "没有阻塞项",
                ),
          ),
          snapshots: h(
            "div",
            cardProps("snapshots"),
            metricHeader("snapshots", "clock", "快照"),
            h(
              "div",
              { className: "dsh-env-metric-value" },
              pending
                ? pendingValue
                : String(
                    (data?.snapshots || []).filter(
                      (row) => row.scope === (data?.selectedScope || ""),
                    ).length,
                  ),
            ),
            pending
              ? pendingHint("正在加载快照…")
              : h("div", { className: "dsh-env-metric-hint" }, "可回滚的历史版本"),
          ),
        };
        const metricLabel = {
          effective: "生效变量",
          runtimes: "运行时",
          system: "系统环境",
          diagnostics: "诊断",
          snapshots: "快照",
        };
        const sectionLabel = {
          runtimes: "运行时概览",
          projects: "项目作用域",
          jobs: "后台任务",
          diagnostics: "最近诊断",
          journal: "最近变更",
        };
        const customizePanel = renderOverviewCustomizePanel({
          ui: { h },
          customizeOpen,
          setCustomizeOpen,
          resetOverviewPrefs,
          overviewPrefs,
          updateOverview,
          toggleMetric,
          toggleSection,
          metricLabel,
          sectionLabel,
        });
        const sectionHeader = (id, actions) => {
          const collapsed = overviewPrefs.collapsed.includes(id);
          return h(
            "div",
            { className: "dsh-env-section" },
            h(
              "div",
              { className: "dsh-env-section-title" },
              h(
                "button",
                {
                  className: "dsh-env-btn ghost dsh-env-collapse-btn",
                  type: "button",
                  title: collapsed ? "展开分区" : "收起分区",
                  "aria-label": collapsed ? "展开分区" : "收起分区",
                  "aria-expanded": !collapsed,
                  onClick: () => toggleCollapsed(id),
                },
                collapsed ? "▸" : "▾",
              ),
              sectionLabel[id],
            ),
            actions,
          );
        };
        const isCollapsed = (id) => overviewPrefs.collapsed.includes(id);
        const runtimeSectionBody = renderOverviewRuntimeSection({
          ui: {
            h,
            badge,
          },
          selectedRuntimes,
          openVersions,
          openInstall,
          pending,
          runtimeRows,
        });
        const projectSectionBody = renderOverviewProjectSection({
          ui: {
            React,
            h,
            badge,
          },
          data,
          openScope,
          projectBusy,
          runProject,
          pendingDelete,
          setPendingDelete,
          removeProject,
          pending,
        });
        const { jobsSectionBody, diagnosticsSectionBody, journalSectionBody } =
          createOverviewActivitySections({
            ui: {
              React,
              h,
              badge,
              t,
              scopeLabelOf,
              formatTime,
            },
            data,
            jobsExpanded,
            setJobsExpanded,
            jobBusy,
            runJob,
            pending,
            diagnostics,
          });
        const sectionActions = {
          runtimes: h(
            React.Fragment,
            null,
            h(
              "button",
              {
                className: "dsh-env-link",
                onClick: () =>
                  setModal({
                    kind: "runtime-select",
                    runtimes: runtimeRows,
                  }),
              },
              "自选配置",
            ),
            h(
              "button",
              {
                className: "dsh-env-link",
                onClick: () => setTab("runtimes"),
              },
              "查看全部",
            ),
          ),
          projects: h(
            "button",
            {
              className: "dsh-env-link",
              onClick: openProject,
            },
            "绑定目录",
          ),
          jobs: h(
            "button",
            {
              className: "dsh-env-link",
              onClick: () => load(),
            },
            "刷新",
          ),
          diagnostics: h(
            "button",
            {
              className: "dsh-env-link",
              onClick: () => setTab("diagnostics"),
            },
            "打开体检",
          ),
          journal: h(
            "button",
            {
              className: "dsh-env-link",
              onClick: () => setTab("audit"),
            },
            "审计轨迹",
          ),
        };
        const sectionBodies = {
          runtimes: runtimeSectionBody,
          projects: projectSectionBody,
          jobs: jobsSectionBody,
          diagnostics: diagnosticsSectionBody,
          journal: journalSectionBody,
        };
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-overview" + (overviewPrefs.compact ? " dsh-env-compact" : "") },
            h(
              "div",
              { className: "dsh-env-toolbar dsh-env-toolbar-between" },
              h("span", { className: "dsh-env-muted" }, "可自定义总览卡片与分区，布局保存在本机。"),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  type: "button",
                  "aria-expanded": customizeOpen,
                  onClick: () => setCustomizeOpen(!customizeOpen),
                },
                icon("wrench", 13),
                customizeOpen ? "完成" : "自定义总览",
              ),
            ),
            customizePanel,
            overviewPrefs.metrics.length
              ? h(
                  "div",
                  { className: "dsh-env-grid" },
                  overviewPrefs.metrics.map((id) => metricCards[id]),
                )
              : h(
                  "div",
                  { className: "dsh-env-empty" },
                  "所有指标卡片已隐藏，可在「自定义总览」中重新显示。",
                ),
            data?.warnings?.length
              ? h(
                  "div",
                  { className: "dsh-env-banner" },
                  "部分数据源不可用：",
                  data.warnings.join("；"),
                )
              : null,
            overviewPrefs.sections.length
              ? overviewPrefs.sections.map((id) =>
                  h(
                    React.Fragment,
                    { key: id },
                    sectionHeader(id, sectionActions[id]),
                    isCollapsed(id) ? null : sectionBodies[id],
                  ),
                )
              : h(
                  "div",
                  { className: "dsh-env-empty" },
                  "所有分区已隐藏，可在「自定义总览」中重新显示。",
                ),
          ),
        );
      };
    }
    // src/client/pages/runtimes-card-view.ts
    function renderRuntimeCard(ui, ctx, row) {
      const { h, icon, badge, t } = ui;
      const {
        activeOf,
        activeSourceLabel,
        activeSourceTitle,
        updateBadge,
        openVersions,
        openInstall,
        openLock,
        openUse,
        setModal,
        planDone,
        callTool,
        notify,
        probing,
        probingRef,
        setProbing,
      } = ctx;
      const activeVersion = activeOf(row);
      const installed = Array.isArray(row.installed) ? row.installed : [];
      const orderedInstalled =
        activeVersion && installed.includes(activeVersion)
          ? [activeVersion, ...installed.filter((item) => item !== activeVersion)]
          : installed;
      const adapter = row.adapter || "native";
      const nativeInstalled = Array.isArray(row.nativeInstalled) ? row.nativeInstalled : [];
      const showNativeRoot =
        adapter !== "native" && row.nativeRoot && !sameUiPath(row.nativeRoot, row.root);
      const extraKeys = (row.env || []).map((item) => item.key);
      const launcherNames = (row.launchers || []).map((item) => item.name);
      const sourceCount = (row.sources || []).length;
      return h(
        "div",
        {
          className: "dsh-env-runtime" + (activeVersion ? " has-active" : ""),
          key: row.id,
          "data-runtime-id": row.id,
        },
        h(
          "div",
          { className: "dsh-env-runtime-head" },
          h(
            "div",
            { className: "dsh-env-runtime-title" },
            h(
              "div",
              { className: "dsh-env-runtime-name" },
              h("span", { className: "dsh-env-runtime-title-text" }, row.displayName || row.id),
              row.displayName && row.displayName !== row.id
                ? h(
                    "code",
                    {
                      className: "dsh-env-runtime-id",
                      title: "运行时 ID",
                    },
                    row.id,
                  )
                : null,
              badge(adapter, "path"),
              row.selected === false ? badge("未选", "path") : null,
              row.custom ? badge("自定义", "path") : null,
              row.rootOverride ? badge("根已覆盖", "path") : null,
              row.envKeyOverride ? badge("变量已覆盖", "path") : null,
              row.adapterOverride ? badge("安装方式已覆盖", "path") : null,
              row.locked ? badge(`锁定 ${row.locked}`, "lock") : null,
              updateBadge(row),
            ),
            h(
              "div",
              { className: "dsh-env-runtime-root-line" },
              h("span", { className: "dsh-env-runtime-field-label" }, "根"),
              h(
                "code",
                {
                  className: "dsh-env-runtime-root",
                  title: row.root || "未探测到根目录",
                },
                row.root || "未探测到根目录",
              ),
            ),
            showNativeRoot
              ? h(
                  "div",
                  { className: "dsh-env-runtime-root-line" },
                  h("span", { className: "dsh-env-runtime-field-label" }, "回退"),
                  h(
                    "code",
                    {
                      className: "dsh-env-runtime-root",
                      title: row.nativeRoot,
                    },
                    row.nativeRoot,
                  ),
                  nativeInstalled.length
                    ? h(
                        "span",
                        { className: "dsh-env-runtime-inline-note" },
                        t("runtimes.nativeVersionCount", { count: nativeInstalled.length }),
                      )
                    : null,
                )
              : null,
            h(
              "div",
              { className: "dsh-env-runtime-tags" },
              h(
                "span",
                {
                  className: "dsh-env-runtime-tag",
                  title: "激活时写入的 Home 环境变量",
                },
                h("span", { className: "dsh-env-runtime-tag-label" }, "环境变量"),
                h("code", { className: "dsh-env-runtime-tag-value" }, row.envKey || "—"),
                row.envKeyOverride && row.defaultEnvKey
                  ? h(
                      "span",
                      { className: "dsh-env-runtime-tag-note" },
                      t("runtimes.defaultEnvKeyNote", { envKey: row.defaultEnvKey }),
                    )
                  : null,
              ),
              extraKeys.length
                ? h(
                    "span",
                    {
                      className: "dsh-env-runtime-tag",
                      title: "激活时同时写入的附加变量",
                    },
                    h("span", { className: "dsh-env-runtime-tag-label" }, "附加"),
                    h("span", { className: "dsh-env-runtime-tag-value" }, extraKeys.join(" / ")),
                  )
                : null,
              launcherNames.length
                ? h(
                    "span",
                    {
                      className: "dsh-env-runtime-tag",
                      title: "安装后生成的命令入口",
                    },
                    h("span", { className: "dsh-env-runtime-tag-label" }, "命令"),
                    h(
                      "span",
                      { className: "dsh-env-runtime-tag-value" },
                      launcherNames.join(" / "),
                    ),
                  )
                : null,
              Number(row.pathPriority) > 0
                ? h(
                    "span",
                    {
                      className: "dsh-env-runtime-tag",
                      title: "受管 PATH 顺序权重",
                    },
                    h("span", { className: "dsh-env-runtime-tag-label" }, "PATH 优先"),
                    h("span", { className: "dsh-env-runtime-tag-value" }, String(row.pathPriority)),
                  )
                : null,
              h(
                "span",
                {
                  className: "dsh-env-runtime-tag",
                  title: "远端版本索引源数量",
                },
                h("span", { className: "dsh-env-runtime-tag-label" }, "版本源"),
                h(
                  "span",
                  { className: "dsh-env-runtime-tag-value" },
                  sourceCount ? String(sourceCount) : "无远端",
                ),
              ),
            ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-runtime-version-panel" },
          h(
            "div",
            { className: "dsh-env-runtime-version-head" },
            h("span", { className: "dsh-env-runtime-version-label" }, "当前版本"),
            activeVersion
              ? h(
                  "span",
                  {
                    className: "dsh-env-runtime-active",
                    title: activeSourceTitle(),
                  },
                  h("span", { className: "dsh-env-runtime-active-version" }, activeVersion),
                  h("span", { className: "dsh-env-runtime-active-source" }, activeSourceLabel()),
                )
              : h("span", { className: "dsh-env-runtime-inactive" }, "尚未激活"),
            h(
              "button",
              {
                className: "dsh-env-btn",
                type: "button",
                onClick: () => openUse(row),
                disabled: !installed.length,
                title: installed.length ? "选择并切换版本" : "请先安装版本",
              },
              "使用版本",
            ),
          ),
          installed.length
            ? h(
                "div",
                { className: "dsh-env-runtime-installed" },
                h(
                  "div",
                  { className: "dsh-env-runtime-installed-label" },
                  "已安装",
                  h("span", { className: "dsh-env-count" }, String(installed.length)),
                  h("span", { className: "dsh-env-runtime-inline-note" }, "点击版本可直接切换"),
                ),
                h(
                  "div",
                  { className: "dsh-env-chips dsh-env-version-chips" },
                  orderedInstalled.map((version) => {
                    const isActive = activeVersion === version;
                    const builtinFallback =
                      adapter !== "native" && nativeInstalled.includes(version);
                    return h(
                      "button",
                      {
                        className:
                          "dsh-env-chip dsh-env-version-chip" + (isActive ? " active" : ""),
                        key: version,
                        type: "button",
                        "aria-pressed": isActive,
                        title: isActive
                          ? t("runtimes.activeChipTitle", { version })
                          : builtinFallback
                            ? "位于内置下载/回退根，点击使用此版本"
                            : row.locked === version
                              ? "已锁定版本，点击使用此版本"
                              : "点击使用此版本",
                        onClick: () => openUse(row, version),
                      },
                      version,
                      isActive ? h("span", { className: "dsh-env-chip-tag active" }, "当前") : null,
                      builtinFallback ? h("span", { className: "dsh-env-chip-tag" }, "内置") : null,
                    );
                  }),
                ),
              )
            : h(
                "div",
                { className: "dsh-env-runtime-installed-empty" },
                h("span", { className: "dsh-env-muted" }, "尚未安装任何版本"),
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    type: "button",
                    onClick: () => openInstall(row.id),
                  },
                  "安装版本",
                ),
              ),
        ),
        h(
          "div",
          { className: "dsh-env-runtime-actionsbar" },
          h(
            "div",
            { className: "dsh-env-card-actions" },
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                type: "button",
                onClick: () => openVersions(row.id),
              },
              "版本",
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                type: "button",
                onClick: () => openInstall(row.id),
              },
              "安装",
            ),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                type: "button",
                onClick: () =>
                  setModal({
                    kind: "version-sources",
                    runtimeId: row.id,
                  }),
              },
              "源",
            ),
            !row.custom
              ? h(
                  "button",
                  {
                    className: "dsh-env-btn ghost",
                    type: "button",
                    onClick: () =>
                      setModal({
                        kind: "runtime-root",
                        row,
                      }),
                    title: "配置安装根、安装方式与 Home 环境变量；外部管理器族也支持只读扫描根",
                  },
                  "安装根",
                )
              : null,
          ),
          h(
            "details",
            { className: "dsh-env-more" },
            h("summary", null, "更多"),
            h(
              "div",
              { className: "dsh-env-more-actions" },
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  type: "button",
                  onClick: () => openLock(row),
                  disabled: !installed.length,
                  title: row.locked ? `已锁定 ${row.locked}` : "锁定版本",
                },
                icon("lock", 12),
                row.locked ? "解锁" : "锁定",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  type: "button",
                  onClick: async () => {
                    if (probingRef.current) return;
                    probingRef.current = row.id;
                    setProbing(row.id);
                    try {
                      const detected = await callTool("runtime_detect", { runtimeId: row.id });
                      notify(detected.found ? `检测到 ${detected.found}` : "未检测到可执行文件");
                    } catch (reason) {
                      notify(errorText(reason), "error");
                    } finally {
                      probingRef.current = "";
                      setProbing("");
                    }
                  },
                  disabled: Boolean(probing),
                },
                probing === row.id ? h("span", { className: "dsh-env-spin" }) : null,
                "探测",
              ),
              row.custom
                ? h(
                    "button",
                    {
                      className: "dsh-env-btn ghost",
                      type: "button",
                      onClick: () =>
                        setModal({
                          kind: "runtime-add",
                          initial: row,
                        }),
                    },
                    "编辑",
                  )
                : null,
              row.custom
                ? h(
                    "button",
                    {
                      className: "dsh-env-btn ghost danger",
                      type: "button",
                      onClick: () =>
                        setModal({
                          kind: "confirm",
                          title: `注销 ${row.id}`,
                          message: installed.length
                            ? t("runtimes.unregisterWithInstalled", { count: installed.length })
                            : "注销后不再管理该族，已写入的 PATH 需要单独切换。",
                          confirmLabel: "注销",
                          danger: true,
                          onConfirm: async () => {
                            await callTool("runtime_unregister", {
                              runtimeId: row.id,
                              force: installed.length > 0,
                            });
                            planDone(`已注销 ${row.id}`);
                          },
                        }),
                    },
                    "注销",
                  )
                : null,
            ),
          ),
        ),
      );
    }
    // src/client/pages/runtimes-customize-panel.ts
    function renderRuntimesCustomizePanel(props) {
      const { h } = props.ui;
      const {
        customizeOpen,
        setCustomizeOpen,
        resetRuntimePrefs,
        runtimePrefs,
        updatePrefs,
        allRows,
        normalizedOrder,
        toggleRuntimeHidden,
        moveRuntime,
      } = props;
      return customizeOpen
        ? h(
            "div",
            { className: "dsh-env-customize" },
            h(
              "div",
              { className: "dsh-env-customize-head" },
              h("div", { className: "dsh-env-section-title" }, "运行时界面自定义"),
              h(
                "div",
                { className: "dsh-env-customize-actions" },
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    type: "button",
                    onClick: () => resetRuntimePrefs(),
                  },
                  "恢复默认",
                ),
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    type: "button",
                    onClick: () => setCustomizeOpen(false),
                  },
                  "完成",
                ),
              ),
            ),
            h(
              "div",
              { className: "dsh-env-customize-group" },
              h("div", { className: "dsh-env-customize-label" }, "显示方式"),
              h(
                "div",
                {
                  className: "dsh-env-toolbar",
                  style: { marginBottom: "6px" },
                },
                h(
                  "div",
                  { className: "dsh-env-segment" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: runtimePrefs.mode === "grid" ? "active" : "",
                      "aria-pressed": runtimePrefs.mode === "grid",
                      onClick: () => updatePrefs({ mode: "grid" }),
                    },
                    "卡片视图",
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: runtimePrefs.mode === "list" ? "active" : "",
                      "aria-pressed": runtimePrefs.mode === "list",
                      onClick: () => updatePrefs({ mode: "list" }),
                    },
                    "列表视图",
                  ),
                ),
                h(
                  "label",
                  { className: "dsh-env-check" },
                  h("input", {
                    type: "checkbox",
                    checked: runtimePrefs.compact,
                    onChange: (event) => updatePrefs({ compact: event.target.checked }),
                  }),
                  "紧凑模式",
                ),
              ),
            ),
            h(
              "div",
              { className: "dsh-env-customize-group" },
              h("div", { className: "dsh-env-customize-label" }, "卡片显示与顺序"),
              allRows.length
                ? normalizedOrder.map((id, index) => {
                    const row = allRows.find((item) => item.id === id);
                    if (!row) return null;
                    const hidden = runtimePrefs.hidden.includes(id);
                    return h(
                      "div",
                      {
                        className: "dsh-env-customize-row",
                        key: id,
                      },
                      h(
                        "label",
                        { className: "dsh-env-check" },
                        h("input", {
                          type: "checkbox",
                          checked: !hidden,
                          onChange: () => toggleRuntimeHidden(id),
                        }),
                        (row.displayName || row.id) + " · " + row.id,
                      ),
                      h(
                        "div",
                        { className: "dsh-env-customize-actions" },
                        h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            type: "button",
                            title: "上移",
                            "aria-label": "上移",
                            disabled: index <= 0,
                            onClick: () => moveRuntime(id, -1),
                          },
                          "↑",
                        ),
                        h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            type: "button",
                            title: "下移",
                            "aria-label": "下移",
                            disabled: index >= normalizedOrder.length - 1,
                            onClick: () => moveRuntime(id, 1),
                          },
                          "↓",
                        ),
                      ),
                    );
                  })
                : h("div", { className: "dsh-env-muted" }, "没有运行时数据。"),
            ),
          )
        : null;
    }
    // src/client/pages/runtimes.ts
    function createRuntimePage(ui) {
      const { React, h, icon, badge, useState, t } = ui;
      return function RuntimePage(props) {
        const {
          data,
          runtimeQuery,
          visibleRuntimes,
          runtimeFilter,
          setRuntimeFilter,
          runtimePrefs,
          setRuntimePrefs,
          resetRuntimePrefs,
          runUpdateCheck,
          updateBusy,
          setModal,
          updateReport,
          updateTime,
          updateCounts,
          updateBadge,
          openVersions,
          openInstall,
          openLock,
          planDone,
          scope,
          setScope,
          callTool,
          openUse,
          notify,
        } = props;
        const scopeKind = scope.split(":", 1)[0];
        const activeOf = (row) => row.scopeVersion || row.active;
        const activeSourceLabel = () =>
          scopeKind === "sys" ? "系统环境" : scopeKind === "user" ? "用户环境" : "当前作用域";
        const activeSourceTitle = () =>
          scopeKind === "sys"
            ? t("runtimes.source.sys")
            : scopeKind === "user"
              ? t("runtimes.source.user")
              : t("runtimes.source.scope");
        const [installedFilter, setInstalledFilter] = useState("all");
        const [customizeOpen, setCustomizeOpen] = useState(false);
        const [probing, setProbing] = useState("");
        const probingRef = React.useRef("");
        const allRows = data?.runtimes || [];
        const shownRows = orderRuntimeRows(visibleRuntimes, runtimePrefs.order)
          .filter((row) => {
            const count = (row.installed || []).length;
            if (installedFilter === "installed") return count > 0;
            if (installedFilter === "empty") return count === 0;
            return true;
          })
          .filter((row) => !runtimePrefs.hidden.includes(row.id));
        const hiddenCount = allRows.filter((row) => runtimePrefs.hidden.includes(row.id)).length;
        const installedCount = allRows.filter((row) => (row.installed || []).length > 0).length;
        const emptyCount = allRows.length - installedCount;
        const updatePrefs = (patch) =>
          setRuntimePrefs({
            ...runtimePrefs,
            ...patch,
          });
        const normalizedOrder = normalizedRuntimeOrder(allRows, runtimePrefs.order);
        const toggleRuntimeHidden = (id) => {
          const hidden = runtimePrefs.hidden.includes(id);
          updatePrefs({
            hidden: hidden
              ? runtimePrefs.hidden.filter((item) => item !== id)
              : [...runtimePrefs.hidden, id],
          });
        };
        const moveRuntime = (id, delta) => {
          const index = normalizedOrder.indexOf(id);
          if (index < 0) return;
          updatePrefs({ order: moveListItem(normalizedOrder, index, delta) });
        };
        const updateFailures = (updateReport?.runtimes || []).filter(
          (row) => row.status === "unavailable",
        );
        const filterButton = (id, label, count) =>
          h(
            "button",
            {
              type: "button",
              className: installedFilter === id ? "active" : "",
              "aria-pressed": installedFilter === id,
              onClick: () => setInstalledFilter(id),
            },
            label,
            h("span", { className: "dsh-env-count" }, String(count)),
          );
        const customizePanel = renderRuntimesCustomizePanel({
          ui: { h },
          customizeOpen,
          setCustomizeOpen,
          resetRuntimePrefs,
          runtimePrefs,
          updatePrefs,
          allRows,
          normalizedOrder,
          toggleRuntimeHidden,
          moveRuntime,
        });
        return h(
          React.Fragment,
          null,
          h(
            React.Fragment,
            null,
            h(
              "div",
              { className: "dsh-env-section dsh-env-runtime-toolbar" },
              h("div", { className: "dsh-env-section-title" }, "运行时与版本"),
              h(
                "span",
                { className: "dsh-env-muted" },
                runtimeQuery || hiddenCount
                  ? `${shownRows.length} / ${allRows.length} 个运行时族`
                  : `${allRows.length} 个运行时族`,
              ),
              hiddenCount
                ? h(
                    "span",
                    { className: "dsh-env-muted" },
                    "已隐藏 ",
                    h("span", { className: "dsh-env-count" }, String(hiddenCount)),
                  )
                : null,
              h(
                "div",
                {
                  className: "dsh-env-segment",
                  role: "group",
                  "aria-label": "按安装状态筛选",
                },
                filterButton("all", "全部", allRows.length),
                filterButton("installed", "已安装", installedCount),
                filterButton("empty", "未安装", emptyCount),
              ),
              h("input", {
                className: "dsh-env-input",
                style: { maxWidth: "180px" },
                value: runtimeFilter,
                placeholder: "搜索 id / 名称 / 适配器",
                "aria-label": "搜索运行时",
                onChange: (event) => setRuntimeFilter(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Escape" && runtimeFilter) {
                    event.preventDefault();
                    setRuntimeFilter("");
                  }
                },
              }),
              runtimeQuery
                ? h(
                    "button",
                    {
                      className: "dsh-env-link",
                      onClick: () => setRuntimeFilter(""),
                      title: "清除运行时搜索",
                    },
                    "清除",
                  )
                : null,
            ),
            h(
              "div",
              { className: "dsh-env-toolbar dsh-env-runtime-actions" },
              h(
                "button",
                {
                  className: "dsh-env-link",
                  onClick: runUpdateCheck,
                  disabled: updateBusy,
                  title: "批量读取版本索引，只检查不安装",
                },
                updateBusy ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
                updateBusy ? "检查中…" : "检查更新",
              ),
              h(
                "button",
                {
                  className: "dsh-env-link",
                  onClick: () =>
                    setModal({
                      kind: "runtime-select",
                      runtimes: allRows,
                    }),
                },
                "自选配置",
              ),
              h(
                "button",
                {
                  className: "dsh-env-link",
                  onClick: () => setModal({ kind: "runtime-add" }),
                },
                "新增自定义",
              ),
              h(
                "button",
                {
                  className: "dsh-env-link",
                  onClick: () =>
                    setModal({
                      kind: "runtime-import",
                      cwd: data?.activeProject?.cwd || data?.projects?.[0]?.origin || "",
                    }),
                  title: "只读扫描项目版本文件，预览后应用已安装版本",
                },
                "导入项目版本",
              ),
              h(
                "button",
                {
                  className: "dsh-env-link",
                  onClick: () =>
                    setModal({
                      kind: "runtime-lockfile",
                      cwd: data?.activeProject?.cwd || data?.projects?.[0]?.origin || "",
                    }),
                  title: "导出、校验或应用跨机器可复现的运行时锁文件",
                },
                "锁文件",
              ),
              h(
                "span",
                {
                  className: "dsh-env-muted dsh-env-runtime-permission-note",
                  title:
                    "运行时安装根默认位于用户目录；project / session / profile / dshGlobal / user 作用域均无需管理员权限。仅 sys 作用域写入 HKLM 需要管理员权限与机器级写入开关。",
                },
                "安装与切换无需管理员权限",
              ),
              h("span", { style: { flex: 1 } }),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  type: "button",
                  "aria-expanded": customizeOpen,
                  onClick: () => setCustomizeOpen(!customizeOpen),
                },
                icon("wrench", 13),
                customizeOpen ? "完成" : "自定义界面",
              ),
            ),
          ),
          customizePanel,
          scopeKind === "sys"
            ? h(
                "div",
                {
                  className: "dsh-env-banner info dsh-env-runtime-scope-hint",
                  "data-testid": "runtime-sys-scope-hint",
                },
                h(
                  "span",
                  null,
                  "当前切换目标为系统作用域（sys）：写入 HKLM 需要管理员权限并开启机器级写入。无需管理员权限时，可改用用户作用域（仅当前用户）或项目 / 会话 / Profile / DSH 全局作用域。",
                ),
                h(
                  "div",
                  { className: "dsh-env-banner-actions" },
                  h(
                    "button",
                    {
                      className: "dsh-env-btn",
                      type: "button",
                      onClick: () => setScope?.("user"),
                    },
                    "改用用户作用域（无需管理员）",
                  ),
                ),
              )
            : scopeKind === "user"
              ? h(
                  "div",
                  {
                    className: "dsh-env-banner info dsh-env-runtime-scope-hint",
                    "data-testid": "runtime-user-scope-hint",
                  },
                  "用户作用域写入当前用户环境（HKCU）与用户 PATH，无需管理员权限。",
                )
              : null,
          updateReport
            ? h(
                "div",
                { className: "dsh-env-banner" },
                `更新检查 ${updateTime}：`,
                badge(`${updateCounts.update} 可更新`, updateCounts.update ? "warn" : "success"),
                badge(`${updateCounts.available} 可安装`, "path"),
                badge(`${updateCounts.current} 已最新`, "success"),
                updateCounts.unavailable
                  ? badge(`${updateCounts.unavailable} 检查失败`, "error")
                  : null,
                updateFailures.length
                  ? updateFailures.map((row) =>
                      h(
                        "div",
                        {
                          key: row.runtimeId,
                          className: "dsh-env-muted",
                          style: {
                            marginTop: "4px",
                            lineHeight: "1.5",
                            display: "flex",
                            gap: "6px",
                            flexWrap: "wrap",
                          },
                        },
                        h("span", { className: "dsh-env-key" }, row.runtimeId),
                        h("span", null, row.warning || "版本索引不可用"),
                      ),
                    )
                  : null,
              )
            : null,
          allRows.length
            ? shownRows.length
              ? h(
                  "div",
                  {
                    className:
                      (runtimePrefs.mode === "list"
                        ? "dsh-env-runtime-list"
                        : "dsh-env-runtime-grid") +
                      (runtimePrefs.compact ? " dsh-env-compact" : ""),
                  },
                  shownRows.map((row) =>
                    renderRuntimeCard(
                      {
                        h,
                        icon,
                        badge,
                        t,
                      },
                      {
                        activeOf,
                        activeSourceLabel,
                        activeSourceTitle,
                        updateBadge,
                        openVersions,
                        openInstall,
                        openLock,
                        openUse,
                        setModal,
                        planDone,
                        callTool,
                        notify,
                        probing,
                        probingRef,
                        setProbing,
                      },
                      row,
                    ),
                  ),
                )
              : h(
                  "div",
                  { className: "dsh-env-empty" },
                  allRows.length && hiddenCount === allRows.length
                    ? "所有运行时卡片已隐藏，可在「自定义界面」中恢复显示。"
                    : "没有匹配的运行时。",
                )
            : h("div", { className: "dsh-env-empty" }, "没有运行时数据。"),
        );
      };
    }
    // src/client/pages/snapshots.ts
    function createSnapshotsPage(ui) {
      const { React, h, useState, badge, formatTime, scopeLabelOf } = ui;
      return function SnapshotsPage(props) {
        const { data, scope, openRollback } = props;
        const [scopeFilter, setScopeFilter] = useState("all");
        const all = data?.snapshots || [];
        const shown = scopeFilter === "all" ? all : all.filter((row) => row.scope === scope);
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-section" },
            h("div", { className: "dsh-env-section-title" }, "快照与回滚"),
            h("span", { className: "dsh-env-muted" }, "应用变更前自动保存"),
            h("span", { style: { flex: 1 } }),
            h(
              "div",
              {
                className: "dsh-env-segment",
                role: "group",
                "aria-label": "按作用域筛选快照",
              },
              h(
                "button",
                {
                  type: "button",
                  className: scopeFilter === "all" ? "active" : "",
                  "aria-pressed": scopeFilter === "all",
                  onClick: () => setScopeFilter("all"),
                },
                "全部",
                h("span", { className: "dsh-env-count" }, String(all.length)),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: scopeFilter === "current" ? "active" : "",
                  "aria-pressed": scopeFilter === "current",
                  onClick: () => setScopeFilter("current"),
                },
                "当前作用域",
                h(
                  "span",
                  { className: "dsh-env-count" },
                  String(all.filter((row) => row.scope === scope).length),
                ),
              ),
            ),
          ),
          shown.length
            ? h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, "引用"),
                    h("th", null, "作用域"),
                    h("th", null, "Revision"),
                    h("th", null, "键数"),
                    h("th", null, "创建时间"),
                    h("th", null, "操作"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  shown.map((row) =>
                    h(
                      "tr",
                      { key: row.ref },
                      h("td", { className: "dsh-env-key" }, row.ref),
                      h("td", null, badge(scopeLabelOf(row.scope), "")),
                      h("td", null, String(row.revision)),
                      h("td", null, String(row.keys)),
                      h("td", { className: "dsh-env-muted" }, formatTime(row.createdAt)),
                      h(
                        "td",
                        null,
                        h(
                          "button",
                          {
                            className: "dsh-env-btn ghost danger",
                            onClick: () => openRollback(row),
                          },
                          "回滚",
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : h(
                "div",
                { className: "dsh-env-empty" },
                all.length
                  ? "当前作用域还没有快照，可切换到「全部」查看其他作用域。"
                  : "还没有快照。首次应用变更后会自动生成。",
              ),
        );
      };
    }
    // src/client/pages/terminal-boundary-view.ts
    function launchSourceKey(source) {
      if (source === "project-env") return "terminal.launch.sourceProject";
      if (source === "user-env") return "terminal.launch.sourceUser";
      return "terminal.launch.sourceProcess";
    }
    function renderTerminalBoundaryLaunch(props) {
      const { h, badge, t } = props.ui;
      const { boundary, launch, launchRows } = props;
      return [
        h(
          "div",
          {
            className: "dsh-env-terminal-boundary",
            "data-testid": "terminal-path-boundary",
          },
          h(
            "div",
            { className: "dsh-env-terminal-boundary-head" },
            h("strong", null, t("terminal.path.title")),
            badge(
              boundary.allowed === true ? t("terminal.path.allowed") : t("terminal.path.boundary"),
              boundary.allowed === true ? "success" : "info",
            ),
          ),
          h(
            "p",
            { className: "dsh-env-terminal-copy" },
            boundary.reasonCode ? t("terminal.path.reason") : t("terminal.path.reasonUnavailable"),
          ),
          h("div", { className: "dsh-env-terminal-sub" }, t("terminal.path.optionsTitle")),
          h(
            "ul",
            { className: "dsh-env-terminal-list" },
            h("li", null, t("terminal.path.opt1")),
            h("li", null, t("terminal.path.opt2")),
            h("li", null, t("terminal.path.opt3")),
          ),
        ),
        h(
          "section",
          {
            className: "dsh-env-terminal-card",
            "data-testid": "terminal-launch-environment",
            "aria-labelledby": "dsh-env-terminal-launch",
          },
          h(
            "div",
            { className: "dsh-env-terminal-card-head" },
            h("h3", { id: "dsh-env-terminal-launch" }, t("terminal.launch.title")),
            launch === void 0
              ? null
              : launch.available
                ? badge(
                    launch.ssh === true ? t("terminal.launch.ssh") : t("terminal.launch.local"),
                    launch.ssh === true ? "path" : "info",
                  )
                : badge(t("terminal.launch.unavailableShort"), "warn"),
          ),
          h("div", { className: "dsh-env-terminal-note" }, t("terminal.launch.hint")),
          launch === void 0
            ? h("div", { className: "dsh-env-terminal-note" }, t("terminal.launch.absent"))
            : launch.available !== true
              ? h(
                  "div",
                  { className: "dsh-env-terminal-note warn" },
                  t("terminal.launch.unavailableDetail", {
                    reason: launch.reason || "host_unavailable",
                  }),
                )
              : h(
                  "div",
                  { className: "dsh-env-terminal-table-wrap" },
                  h(
                    "table",
                    { className: "dsh-env-table dsh-env-terminal-table" },
                    h(
                      "thead",
                      null,
                      h(
                        "tr",
                        null,
                        h("th", null, t("terminal.launch.colKey")),
                        h("th", null, t("terminal.launch.colSource")),
                        h("th", null, t("terminal.launch.colFile")),
                      ),
                    ),
                    h(
                      "tbody",
                      null,
                      launchRows.map((row) =>
                        h(
                          "tr",
                          { key: row.key },
                          h("td", null, h("code", { className: "dsh-env-code" }, row.key || "—")),
                          h(
                            "td",
                            null,
                            row.found === true
                              ? badge(
                                  t(launchSourceKey(row.source)),
                                  row.source === "process" ? "info" : "path",
                                )
                              : badge(t("terminal.launch.missing"), ""),
                          ),
                          h(
                            "td",
                            { className: "dsh-env-terminal-path" },
                            row.path
                              ? h("code", { className: "dsh-env-code" }, row.path)
                              : h("span", { className: "dsh-env-muted" }, "—"),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
        ),
      ];
    }
    // src/client/pages/terminal-sampling-view.ts
    function renderTerminalSamplingGrid(props) {
      const { h, badge, t } = props.ui;
      const {
        shellEnvTone,
        shellEnvStatus,
        shellEnv,
        declared,
        injectedCount,
        busy,
        loading,
        toggleContribution,
        copy,
        sampling,
        toggleSampling,
        setSamplingMode,
        runSample,
        sampleError,
        sample,
      } = props;
      return h(
        "div",
        { className: "dsh-env-terminal-grid" },
        h(
          "section",
          {
            className: "dsh-env-terminal-card",
            "aria-labelledby": "dsh-env-terminal-host",
          },
          h(
            "div",
            { className: "dsh-env-terminal-card-head" },
            h("h3", { id: "dsh-env-terminal-host" }, t("terminal.shellEnv.title")),
            badge(shellEnvStatus, shellEnvTone),
          ),
          h(
            "div",
            { className: "dsh-env-terminal-meta" },
            h(
              "span",
              null,
              t("terminal.shellEnv.contributor"),
              ": ",
              h("code", { className: "dsh-env-code" }, shellEnv.contributor || "—"),
            ),
            h(
              "span",
              null,
              t("terminal.shellEnv.namespace"),
              ": ",
              h("code", { className: "dsh-env-code" }, shellEnv.namespace || "DSH_*"),
            ),
            h("span", null, t("terminal.shellEnv.injectedCount", { count: injectedCount })),
          ),
          shellEnv.lastError
            ? h(
                "div",
                { className: "dsh-env-terminal-note warn" },
                t("terminal.shellEnv.hostError", { message: shellEnv.lastError }),
              )
            : null,
          !shellEnv.available && shellEnv.reason
            ? h(
                "div",
                { className: "dsh-env-terminal-note" },
                t("terminal.shellEnv.unavailableHint"),
              )
            : null,
          h(
            "div",
            { className: "dsh-env-terminal-actions" },
            h(
              "button",
              {
                type: "button",
                className: "dsh-env-btn",
                onClick: () => void toggleContribution(),
                disabled: !shellEnv.available || busy !== "" || loading,
                "aria-pressed": shellEnv.enabled !== false,
              },
              shellEnv.enabled !== false
                ? t("terminal.shellEnv.turnOff")
                : t("terminal.shellEnv.turnOn"),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-terminal-table-wrap" },
            h(
              "table",
              { className: "dsh-env-table dsh-env-terminal-table" },
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  h("th", null, t("terminal.shellEnv.colKey")),
                  h("th", null, t("terminal.shellEnv.colValue")),
                ),
              ),
              h(
                "tbody",
                null,
                declared.map((row) =>
                  h(
                    "tr",
                    { key: row.key },
                    h(
                      "td",
                      null,
                      h(
                        "button",
                        {
                          type: "button",
                          className: "dsh-env-code dsh-env-terminal-key",
                          title: t("terminal.copyKey"),
                          onClick: () => void copy(String(row.key || ""), "terminal.keyCopied"),
                        },
                        row.key,
                      ),
                    ),
                    h(
                      "td",
                      { className: "dsh-env-terminal-path" },
                      row.value
                        ? h("code", { className: "dsh-env-code" }, row.value)
                        : h(
                            "span",
                            { className: "dsh-env-muted" },
                            t("terminal.shellEnv.emptyValue"),
                          ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          h("div", { className: "dsh-env-terminal-note" }, t("terminal.shellEnv.hint")),
        ),
        h(
          "section",
          {
            className: "dsh-env-terminal-card",
            "aria-labelledby": "dsh-env-terminal-sampling",
          },
          h(
            "div",
            { className: "dsh-env-terminal-card-head" },
            h("h3", { id: "dsh-env-terminal-sampling" }, t("terminal.sampling.title")),
            badge(
              sampling.enabled === true
                ? t("terminal.sampling.enabled")
                : t("terminal.sampling.disabled"),
              sampling.enabled === true ? "success" : "",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-terminal-meta" },
            h(
              "span",
              null,
              t("terminal.sampling.target"),
              ": ",
              sampling.shell
                ? h("code", { className: "dsh-env-code" }, sampling.shell)
                : h("span", { className: "dsh-env-muted" }, t("terminal.sampling.noTarget")),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-terminal-actions" },
            h(
              "button",
              {
                type: "button",
                className: "dsh-env-btn",
                onClick: () => void toggleSampling(),
                disabled: busy !== "" || loading,
                "aria-pressed": sampling.enabled === true,
              },
              sampling.enabled === true
                ? t("terminal.sampling.turnOff")
                : t("terminal.sampling.turnOn"),
            ),
            h(
              "div",
              {
                className: "dsh-env-segment",
                role: "group",
                "aria-label": t("terminal.sampling.modeLabel"),
              },
              h(
                "button",
                {
                  type: "button",
                  className: sampling.mode !== "login" ? "active" : "",
                  "aria-pressed": sampling.mode !== "login",
                  disabled: busy !== "" || loading,
                  onClick: () => void setSamplingMode("clean"),
                },
                t("terminal.sampling.modeClean"),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: sampling.mode === "login" ? "active" : "",
                  "aria-pressed": sampling.mode === "login",
                  disabled: busy !== "" || loading,
                  onClick: () => void setSamplingMode("login"),
                },
                t("terminal.sampling.modeLogin"),
              ),
            ),
            h(
              "button",
              {
                type: "button",
                className: "dsh-env-btn primary",
                onClick: () => void runSample(),
                disabled:
                  sampling.enabled !== true || sampling.capable !== true || busy !== "" || loading,
              },
              busy === "sample" ? h("span", { className: "dsh-env-spin" }) : null,
              t("terminal.sampling.run"),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-terminal-note" },
            sampling.mode === "login"
              ? t("terminal.sampling.loginHint")
              : t("terminal.sampling.cleanHint"),
          ),
          sampling.enabled !== true
            ? h("div", { className: "dsh-env-terminal-note" }, t("terminal.sampling.disabledHint"))
            : sampling.capable !== true
              ? h(
                  "div",
                  { className: "dsh-env-terminal-note warn" },
                  t("terminal.sampling.unsupportedHint"),
                )
              : null,
          sampleError
            ? h(
                "div",
                {
                  className: "dsh-env-terminal-note warn",
                  role: "alert",
                },
                sampleError,
              )
            : null,
          sample
            ? h(
                "div",
                {
                  className: "dsh-env-terminal-result",
                  role: "status",
                  "aria-live": "polite",
                },
                sample.sampled === true
                  ? t("terminal.sampling.result", {
                      count: Number(sample.count || 0),
                      segments: Number(sample.pathSegments || 0),
                    }) +
                      (sample.truncated ? ` · ${t("terminal.sampling.truncated")}` : "") +
                      (sample.shell ? ` · ${sample.shell}` : "")
                  : t("terminal.sampling.notRun"),
              )
            : null,
        ),
      );
    }
    // src/client/pages/terminal-shells-view.ts
    var PROFILE_GROUPS = {
      bash: "terminal.group.bash",
      zsh: "terminal.group.zsh",
      fish: "terminal.group.fish",
      sh: "terminal.group.sh",
      pwsh: "terminal.group.pwsh",
      powershell: "terminal.group.powershell",
      profile: "terminal.group.profile",
    };
    function sourceLabelKey(source) {
      if (source === "path") return "terminal.shells.sourcePath";
      if (source === "env-shell") return "terminal.shells.sourceEnv";
      return "terminal.shells.sourceKnown";
    }
    function renderTerminalShellsProfiles(props) {
      const { h, badge, t } = props.ui;
      const { shells, terminal, profiles } = props;
      return [
        h(
          "section",
          {
            className: "dsh-env-terminal-card",
            "aria-labelledby": "dsh-env-terminal-shells",
          },
          h(
            "div",
            { className: "dsh-env-terminal-card-head" },
            h("h3", { id: "dsh-env-terminal-shells" }, t("terminal.shells.title")),
            badge(t("terminal.shells.count", { count: shells.length }), "path"),
          ),
          shells.length === 0
            ? h(
                "div",
                { className: "dsh-env-empty" },
                terminal.error === "terminal_service_unavailable"
                  ? t("terminal.serviceUnavailable")
                  : t("terminal.shells.empty"),
              )
            : h(
                "div",
                { className: "dsh-env-terminal-table-wrap" },
                h(
                  "table",
                  { className: "dsh-env-table dsh-env-terminal-table" },
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      h("th", null, t("terminal.shells.colShell")),
                      h("th", null, t("terminal.shells.colPath")),
                      h("th", null, t("terminal.shells.colCapability")),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    shells.map((shell) =>
                      h(
                        "tr",
                        { key: shell.id || shell.path },
                        h(
                          "td",
                          null,
                          h(
                            "div",
                            { className: "dsh-env-terminal-shell-name" },
                            h("strong", null, shell.label || shell.kind || "—"),
                            h(
                              "span",
                              { className: "dsh-env-badge" },
                              t(sourceLabelKey(shell.source)),
                            ),
                          ),
                        ),
                        h(
                          "td",
                          { className: "dsh-env-terminal-path" },
                          h("code", { className: "dsh-env-code" }, shell.path || "—"),
                        ),
                        h(
                          "td",
                          null,
                          shell.sampleCapable === true
                            ? badge(t("terminal.shells.sampleCapable"), "success")
                            : badge(t("terminal.shells.sampleUnsupported"), ""),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        ),
        h(
          "section",
          {
            className: "dsh-env-terminal-card",
            "aria-labelledby": "dsh-env-terminal-profiles",
          },
          h(
            "div",
            { className: "dsh-env-terminal-card-head" },
            h("h3", { id: "dsh-env-terminal-profiles" }, t("terminal.profiles.title")),
            badge(
              terminal.profileWritable === true
                ? t("terminal.profiles.writable")
                : t("terminal.profiles.readonly"),
              terminal.profileWritable === true ? "path" : "",
            ),
          ),
          h("div", { className: "dsh-env-terminal-note" }, t("terminal.profiles.note")),
          profiles.length === 0
            ? h("div", { className: "dsh-env-empty" }, t("terminal.profiles.empty"))
            : h(
                "div",
                { className: "dsh-env-terminal-table-wrap" },
                h(
                  "table",
                  { className: "dsh-env-table dsh-env-terminal-table" },
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      h("th", null, t("terminal.profiles.colGroup")),
                      h("th", null, t("terminal.profiles.colPath")),
                      h("th", null, t("terminal.profiles.colState")),
                      h("th", null, t("terminal.profiles.colManaged")),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    profiles.map((profile) =>
                      h(
                        "tr",
                        { key: profile.path },
                        h(
                          "td",
                          null,
                          t(PROFILE_GROUPS[String(profile.group)] || "terminal.group.profile"),
                        ),
                        h(
                          "td",
                          { className: "dsh-env-terminal-path" },
                          h("code", { className: "dsh-env-code" }, profile.path || "—"),
                          profile.reason
                            ? h(
                                "div",
                                { className: "dsh-env-terminal-note warn" },
                                t("terminal.profiles.unreadable"),
                              )
                            : null,
                        ),
                        h(
                          "td",
                          null,
                          profile.exists === false
                            ? badge(t("terminal.profiles.missing"), "warn")
                            : profile.readable === false
                              ? badge(t("terminal.profiles.unreadableBadge"), "error")
                              : badge(t("terminal.profiles.present"), "success"),
                        ),
                        h(
                          "td",
                          null,
                          profile.managed === true
                            ? h(
                                "span",
                                { className: "dsh-env-terminal-managed" },
                                badge(t("terminal.profiles.managed"), "success"),
                                h(
                                  "span",
                                  { className: "dsh-env-muted" },
                                  t("terminal.profiles.keys", {
                                    count: Number(profile.managedKeys || 0),
                                  }),
                                ),
                              )
                            : badge(
                                profile.exists === false
                                  ? t("terminal.profiles.notManagedYet")
                                  : t("terminal.profiles.unmanaged"),
                                "",
                              ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        ),
      ];
    }
    // src/client/pages/terminal.ts
    function configureFailureReason(result) {
      const failed = (Array.isArray(result?.results) ? result.results : []).find(
        (row) => row && row.updated !== true,
      );
      return String(failed?.reason ?? "host_settings_unavailable");
    }
    /**
     * Host terminal management page: detected shells, startup-file metadata,
     * opt-in shell sampling and the managed DSH_* model-shell contributor.
     * Reinforces why PATH is intentionally outside the injectable namespace.
     */
    function createTerminalPage(ui) {
      const { React, h, useCallback, useEffect, useState, icon, badge, t } = ui;
      return function TerminalPage(props) {
        const { refreshToken, notify: showToast, callTool: call, onOpenSystemValues } = props;
        const [data, setData] = useState(null);
        const [loading, setLoading] = useState(false);
        const [busy, setBusy] = useState("");
        const [error, setError] = useState("");
        const [sample, setSample] = useState(null);
        const [sampleError, setSampleError] = useState("");
        const sequence = React.useRef(0);
        const active = React.useRef(null);
        const load = useCallback(async () => {
          const id = ++sequence.current;
          active.current?.abort();
          const controller = new AbortController();
          active.current = controller;
          setLoading(true);
          setError("");
          try {
            const next = await call(
              "env_terminal",
              { action: "read" },
              { signal: controller.signal },
            );
            if (id !== sequence.current || controller.signal.aborted) return;
            setData(next);
          } catch (reason) {
            if (controller.signal.aborted || id !== sequence.current) return;
            setError(t("terminal.error.load", { message: errorText(reason) }));
          } finally {
            if (active.current === controller) active.current = null;
            if (id === sequence.current) setLoading(false);
          }
        }, [call, t]);
        useEffect(() => {
          load();
          return () => {
            sequence.current += 1;
            active.current?.abort();
            active.current = null;
          };
        }, [load, refreshToken]);
        const terminal = data?.terminal || {};
        const shellEnv = data?.hostShell?.shellEnv || {};
        const boundary = data?.hostShell?.pathInjection || {};
        const launch = data?.hostShell?.launchEnvironment;
        const launchRows = Array.isArray(launch?.keys) ? launch.keys : [];
        const sampling = terminal.sampling || {};
        const shells = Array.isArray(terminal.shells) ? terminal.shells : [];
        const profiles = Array.isArray(terminal.profiles) ? terminal.profiles : [];
        const declared = Array.isArray(shellEnv.declared) ? shellEnv.declared : [];
        const injectedCount = Object.keys(shellEnv.values || {}).length;
        const configure = async (patch, busyKey, messageKey) => {
          setBusy(busyKey);
          setError("");
          try {
            const result = await call("env_terminal", {
              action: "configure",
              ...patch,
            });
            if (!result?.updated) {
              const reason = configureFailureReason(result);
              showToast(t("terminal.configureFailed", { reason }), "error");
              setError(t("terminal.configureFailed", { reason }));
              return false;
            }
            setSample(null);
            setSampleError("");
            showToast(t(messageKey), "ok");
            await load();
            return true;
          } catch (reason) {
            const message = t("terminal.configureFailedError", { message: errorText(reason) });
            showToast(message, "error");
            setError(message);
            return false;
          } finally {
            setBusy("");
          }
        };
        const runSample = async () => {
          setBusy("sample");
          setError("");
          setSampleError("");
          try {
            const result = await call("env_terminal", { action: "sample" });
            setSample(result);
          } catch (reason) {
            setSample(null);
            setSampleError(t("terminal.samplingFailed", { message: errorText(reason) }));
          } finally {
            setBusy("");
          }
        };
        const toggleContribution = async () => {
          const enabled = shellEnv.enabled !== false;
          await configure(
            { shellEnvContribution: !enabled },
            "contribution",
            !enabled ? "terminal.shellEnv.enabledNotice" : "terminal.shellEnv.disabledNotice",
          );
        };
        const toggleSampling = async () => {
          await configure(
            { samplingEnabled: sampling.enabled !== true },
            "sampling",
            sampling.enabled === true
              ? "terminal.sampling.disabledNotice"
              : "terminal.sampling.enabledNotice",
          );
        };
        const setSamplingMode = async (mode) => {
          if (sampling.mode === mode) return;
          await configure({ samplingMode: mode }, "sampling-mode", "terminal.sampling.modeNotice");
        };
        const copy = async (text, messageKey) => {
          try {
            await navigator.clipboard.writeText(text);
            showToast(t(messageKey));
          } catch {
            setError(t("terminal.copyFailed"));
          }
        };
        const shellEnvTone = !shellEnv.available
          ? "warn"
          : shellEnv.registered && shellEnv.enabled !== false
            ? "success"
            : shellEnv.registered
              ? "info"
              : "warn";
        const shellEnvStatus = !shellEnv.available
          ? t("terminal.shellEnv.unavailable")
          : shellEnv.registered
            ? shellEnv.enabled !== false
              ? t("terminal.shellEnv.active")
              : t("terminal.shellEnv.inactive")
            : t("terminal.shellEnv.unregistered");
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-section" },
            h(
              "div",
              { className: "dsh-env-section-title" },
              icon("terminal", 14),
              t("terminal.title"),
              loading ? h("span", { className: "dsh-env-spin" }) : null,
            ),
            h("span", { className: "dsh-env-muted" }, t("terminal.subtitle")),
            h("span", { style: { flex: 1 } }),
            onOpenSystemValues
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-env-btn ghost",
                    onClick: onOpenSystemValues,
                  },
                  icon("layers", 12),
                  t("terminal.openSystemValues"),
                )
              : null,
            h(
              "button",
              {
                type: "button",
                className: "dsh-env-btn",
                onClick: () => void load(),
                disabled: loading || Boolean(busy),
              },
              icon("refresh", 12),
              t("terminal.refresh"),
            ),
          ),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner dsh-env-banner-row",
                  role: "alert",
                },
                error,
              )
            : null,
          terminal.error && terminal.error !== "terminal_service_unavailable"
            ? h(
                "div",
                {
                  className: "dsh-env-banner dsh-env-banner-row",
                  role: "alert",
                },
                t("terminal.error.probe", { message: terminal.error }),
              )
            : null,
          !data && loading ? h("div", { className: "dsh-env-empty" }, t("terminal.loading")) : null,
          data
            ? h(
                React.Fragment,
                null,
                ...renderTerminalBoundaryLaunch({
                  ui: {
                    h,
                    badge,
                    t,
                  },
                  boundary,
                  launch,
                  launchRows,
                }),
                renderTerminalSamplingGrid({
                  ui: {
                    h,
                    badge,
                    t,
                  },
                  shellEnvTone,
                  shellEnvStatus,
                  shellEnv,
                  declared,
                  injectedCount,
                  busy,
                  loading,
                  toggleContribution,
                  copy,
                  sampling,
                  toggleSampling,
                  setSamplingMode,
                  runSample,
                  sampleError,
                  sample,
                }),
                ...renderTerminalShellsProfiles({
                  ui: {
                    h,
                    badge,
                    t,
                  },
                  shells,
                  terminal,
                  profiles,
                }),
                h("div", { className: "dsh-env-terminal-note" }, t("terminal.footerNote")),
              )
            : null,
        );
      };
    }
    // src/client/pages/variables-owned-view.ts
    function renderOwnedVariables(props) {
      const { h, icon, badge, t } = props.ui;
      const {
        filtered,
        ownedWindow,
        spacer,
        revealed,
        scopeReadOnly,
        data,
        filter,
        viewport,
        setOwnedScroll,
        openSources,
        reveal,
        copyValue,
        hideRevealed,
        openEdit,
        openVault,
        openDelete,
        openAdd,
      } = props;
      return filtered.length
        ? h(
            "div",
            {
              style: {
                maxHeight: `${viewport}px`,
                overflow: "auto",
              },
              onScroll: (event) => setOwnedScroll(event.currentTarget.scrollTop),
            },
            h(
              "table",
              { className: "dsh-env-table" },
              h(
                "thead",
                {
                  style: {
                    position: "sticky",
                    top: 0,
                    zIndex: 2,
                  },
                },
                h(
                  "tr",
                  null,
                  h("th", null, "键"),
                  h("th", null, "值"),
                  h("th", null, "类型"),
                  h("th", null, "策略"),
                  h("th", null, "操作"),
                ),
              ),
              h(
                "tbody",
                null,
                ownedWindow.start > 0 ? spacer(ownedWindow.top, 5, "owned-top") : null,
                filtered.slice(ownedWindow.start, ownedWindow.end).map((entry) =>
                  h(
                    "tr",
                    { key: entry.key },
                    h(
                      "td",
                      { className: "dsh-env-key" },
                      entry.key,
                      entry.priority
                        ? h("span", { className: "dsh-env-muted" }, ` · P${entry.priority}`)
                        : null,
                    ),
                    h(
                      "td",
                      {
                        className: "dsh-env-value",
                        title:
                          entry.strategy === "mask"
                            ? "mask：屏蔽下层定义"
                            : entry.masked
                              ? "密钥已掩码"
                              : entry.value,
                      },
                      entry.strategy === "mask"
                        ? "（屏蔽下层）"
                        : revealed[entry.key] !== void 0
                          ? revealed[entry.key]
                          : entry.masked
                            ? "****"
                            : String(entry.value ?? ""),
                    ),
                    h(
                      "td",
                      null,
                      entry.kind === "secret"
                        ? badge("密钥", "secret")
                        : entry.kind === "path"
                          ? badge("PATH", "path")
                          : entry.kind === "ref"
                            ? badge("Vault", "secret")
                            : badge(entry.kind || "string"),
                    ),
                    h(
                      "td",
                      { className: "dsh-env-muted" },
                      entry.strategy === "mask"
                        ? badge("mask 屏蔽", "mask")
                        : entry.strategy || "replace",
                    ),
                    h(
                      "td",
                      null,
                      h(
                        "div",
                        { className: "dsh-env-row-actions" },
                        h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            onClick: () => openSources(entry.key),
                          },
                          "来源",
                        ),
                        (entry.masked || entry.kind === "ref") && revealed[entry.key] === void 0
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost",
                                onClick: () => reveal(entry),
                              },
                              "显示",
                            )
                          : entry.strategy === "mask"
                            ? null
                            : h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  title: "复制值",
                                  onClick: () => copyValue(entry),
                                },
                                icon("copy", 12),
                                "复制",
                              ),
                        revealed[entry.key] !== void 0
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost",
                                onClick: () => hideRevealed(entry.key),
                              },
                              t("variables.hide"),
                            )
                          : null,
                        !scopeReadOnly &&
                          entry.kind !== "ref" &&
                          entry.strategy !== "mask" &&
                          (!entry.masked || entry.kind === "secret")
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost",
                                onClick: () => openEdit(entry),
                              },
                              "编辑",
                            )
                          : null,
                        entry.kind === "secret" && !scopeReadOnly
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost",
                                title: "存入宿主 Vault 并替换为引用",
                                onClick: () => openVault(entry),
                              },
                              "Vault",
                            )
                          : null,
                        !scopeReadOnly
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost danger",
                                onClick: () => openDelete(entry),
                              },
                              "删除",
                            )
                          : null,
                      ),
                    ),
                  ),
                ),
                ownedWindow.end < filtered.length
                  ? spacer(ownedWindow.bottom, 5, "owned-bottom")
                  : null,
              ),
            ),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            h(
              "div",
              null,
              data?.partial
                ? "变量明细正在后台加载…"
                : filter
                  ? "没有匹配的变量。"
                  : "该作用域还没有变量。",
            ),
            !scopeReadOnly
              ? h(
                  "button",
                  {
                    className: "dsh-env-btn primary",
                    style: { marginTop: "10px" },
                    onClick: openAdd,
                  },
                  icon("plus", 14),
                  "写入第一条",
                )
              : null,
          );
    }
    // src/client/pages/variables-effective-view.ts
    function renderEffectiveVariables(props) {
      const { React, h, icon, badge, scopeLabelOf, t } = props.ui;
      const {
        data,
        pageBusy,
        filteredEffective,
        effectiveWindow,
        spacer,
        entries,
        scopeReadOnly,
        revealed,
        viewport,
        setEffectiveScroll,
        openSources,
        reveal,
        copyValue,
        hideRevealed,
        openOverride,
        openMask,
        openEdit,
        openVault,
        openDelete,
        filter,
      } = props;
      return !Array.isArray(data?.effective)
        ? h(
            "div",
            { className: "dsh-env-empty" },
            (data?.effectiveCount ?? 0) > 0
              ? pageBusy
                ? "正在加载合并视图…"
                : "合并视图按需加载，请点击「生效值」重试。"
              : "当前宿主没有提供合并视图。",
          )
        : filteredEffective.length
          ? h(
              React.Fragment,
              null,
              h(
                "div",
                {
                  style: {
                    maxHeight: `${viewport}px`,
                    overflow: "auto",
                  },
                  onScroll: (event) => setEffectiveScroll(event.currentTarget.scrollTop),
                },
                h(
                  "table",
                  { className: "dsh-env-table" },
                  h(
                    "thead",
                    {
                      style: {
                        position: "sticky",
                        top: 0,
                        zIndex: 2,
                      },
                    },
                    h(
                      "tr",
                      null,
                      h("th", null, "键"),
                      h("th", null, "生效值"),
                      h("th", null, "类型"),
                      h("th", null, "来源链"),
                      h("th", null, "操作"),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    effectiveWindow.start > 0
                      ? spacer(effectiveWindow.top, 5, "effective-top")
                      : null,
                    filteredEffective
                      .slice(effectiveWindow.start, effectiveWindow.end)
                      .map((entry) => {
                        const secret = entry.secret === true || entry.kind === "secret";
                        const rawEntry = entries.find(
                          (row) => row.key.toLowerCase() === entry.key.toLowerCase(),
                        );
                        return h(
                          "tr",
                          { key: entry.key },
                          h(
                            "td",
                            { className: "dsh-env-key" },
                            entry.key,
                            entry.owned ? null : badge("继承", "warn"),
                          ),
                          h(
                            "td",
                            {
                              className: "dsh-env-value",
                              title: secret ? "密钥已掩码" : entry.value,
                            },
                            revealed[entry.key] !== void 0
                              ? revealed[entry.key]
                              : entry.masked
                                ? "****"
                                : String(entry.value ?? ""),
                          ),
                          h(
                            "td",
                            null,
                            secret
                              ? badge("密钥", "secret")
                              : entry.kind === "path"
                                ? badge("PATH", "path")
                                : badge(entry.kind || "string"),
                          ),
                          h(
                            "td",
                            null,
                            h(
                              "div",
                              { className: "dsh-env-sourcechain" },
                              (entry.sources || []).map((source) =>
                                h(
                                  "span",
                                  {
                                    className: "dsh-env-badge path",
                                    key: source,
                                  },
                                  scopeLabelOf(source),
                                ),
                              ),
                            ),
                          ),
                          h(
                            "td",
                            null,
                            h(
                              "div",
                              { className: "dsh-env-row-actions" },
                              h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  onClick: () => openSources(entry.key),
                                },
                                "来源",
                              ),
                              (secret || entry.kind === "ref") && revealed[entry.key] === void 0
                                ? h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost",
                                      onClick: () => reveal(entry),
                                    },
                                    "显示",
                                  )
                                : h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost",
                                      title: "复制值",
                                      onClick: () => copyValue(entry),
                                    },
                                    icon("copy", 12),
                                    "复制",
                                  ),
                              revealed[entry.key] !== void 0
                                ? h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost",
                                      onClick: () => hideRevealed(entry.key),
                                    },
                                    t("variables.hide"),
                                  )
                                : null,
                              !scopeReadOnly && !entry.owned
                                ? h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost",
                                      onClick: () => openOverride(entry),
                                    },
                                    "覆盖",
                                  )
                                : null,
                              !scopeReadOnly && !entry.owned
                                ? h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost",
                                      title: "显式屏蔽下层定义",
                                      onClick: () => openMask(entry),
                                    },
                                    "屏蔽",
                                  )
                                : null,
                              !scopeReadOnly &&
                                entry.owned &&
                                rawEntry &&
                                rawEntry.kind !== "ref" &&
                                rawEntry.strategy !== "mask" &&
                                (!rawEntry.masked || rawEntry.kind === "secret")
                                ? h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost",
                                      onClick: () => openEdit(rawEntry),
                                    },
                                    "编辑",
                                  )
                                : null,
                              !scopeReadOnly && entry.owned && entry.kind === "secret"
                                ? h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost",
                                      title: "存入宿主 Vault 并替换为引用",
                                      onClick: () => openVault(rawEntry || entry),
                                    },
                                    "Vault",
                                  )
                                : null,
                              !scopeReadOnly && entry.owned
                                ? h(
                                    "button",
                                    {
                                      className: "dsh-env-btn ghost danger",
                                      onClick: () => openDelete(rawEntry || entry),
                                    },
                                    "删除",
                                  )
                                : null,
                            ),
                          ),
                        );
                      }),
                    effectiveWindow.end < filteredEffective.length
                      ? spacer(effectiveWindow.bottom, 5, "effective-bottom")
                      : null,
                  ),
                ),
              ),
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              data?.partial
                ? "变量明细正在后台加载…"
                : filter
                  ? "没有匹配的变量或来源。"
                  : "当前作用域没有合并后的环境变量。",
            );
    }
    // src/client/virtual.ts
    /**
     * Compute the visible row slice for a fixed-height table. The table renders
     * spacer rows above and below, so scroll geometry stays stable while only the
     * visible slice is materialized.
     */
    function virtualWindow(count, scrollTop, rowHeight, viewport, overscan = 4) {
      const total = Math.max(0, count);
      const height = Math.max(1, rowHeight);
      const visible = Math.ceil(Math.max(1, viewport) / height);
      const maxStart = Math.max(0, total - visible);
      const start = Math.min(
        maxStart,
        Math.max(0, Math.floor(Math.max(0, scrollTop) / height) - overscan),
      );
      const end = Math.min(total, start + visible + overscan * 2);
      return {
        start,
        end,
        top: start * height,
        bottom: Math.max(0, (total - end) * height),
      };
    }
    // src/client/components/os-rows-view.ts
    function renderOsRows(props) {
      const { h, t } = props.ui;
      const ui = props.ui;
      const {
        rows,
        loading,
        data,
        error,
        filtered,
        setFilter,
        setScroll,
        viewport,
        window,
        spacer,
        importable,
        selected,
        toggle,
        statusBadge,
      } = props;
      return rows.length === 0
        ? loading || (!data && !error)
          ? h("div", { className: "dsh-env-empty" }, t("os.loading"))
          : error
            ? null
            : h(
                "div",
                { className: "dsh-env-empty" },
                h("div", null, t("os.empty")),
                h(
                  "div",
                  {
                    className: "dsh-env-muted",
                    style: { marginTop: "6px" },
                  },
                  t("os.emptyHint"),
                ),
              )
        : filtered.length === 0
          ? h(
              "div",
              { className: "dsh-env-empty" },
              t("os.filterEmpty"),
              h(
                "button",
                {
                  className: "dsh-env-link",
                  type: "button",
                  style: { marginLeft: "6px" },
                  onClick: () => setFilter(""),
                },
                t("os.clearFilter"),
              ),
            )
          : h(
              "div",
              {
                style: {
                  maxHeight: `${viewport}px`,
                  overflow: "auto",
                },
                onScroll: (event) => setScroll(event.currentTarget.scrollTop),
              },
              h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  {
                    style: {
                      position: "sticky",
                      top: 0,
                      zIndex: 2,
                    },
                  },
                  h(
                    "tr",
                    null,
                    h("th", { style: { width: "34px" } }, ""),
                    h("th", null, t("os.columnKey")),
                    h("th", null, t("os.columnStatus")),
                    h("th", null, t("os.columnPlugin")),
                    h("th", null, t("os.columnOs")),
                    h("th", null, t("os.columnDomains")),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  window.start > 0 ? spacer(window.top, 6, "os-top") : null,
                  filtered.slice(window.start, window.end).map((row) =>
                    h(
                      "tr",
                      { key: row.key },
                      h(
                        "td",
                        null,
                        importable(row)
                          ? h("input", {
                              type: "checkbox",
                              "aria-label": `${t("os.importOne")} ${row.key}`,
                              checked: Boolean(selected[row.key]),
                              onChange: () => toggle(row.key),
                            })
                          : null,
                      ),
                      h("td", { className: "dsh-env-key" }, row.key),
                      h("td", null, statusBadge(ui, String(row.status))),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          title: row.plugin?.masked ? t("os.masked") : row.plugin?.value,
                        },
                        row.plugin
                          ? String(row.plugin.value)
                          : h("span", { className: "dsh-env-muted" }, "—"),
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          title: row.os?.masked ? t("os.masked") : row.os?.value,
                        },
                        row.os
                          ? String(row.os.value)
                          : h("span", { className: "dsh-env-muted" }, "—"),
                      ),
                      h(
                        "td",
                        null,
                        h(
                          "div",
                          { className: "dsh-env-sourcechain" },
                          (row.os?.domains || []).map((id) =>
                            h(
                              "span",
                              {
                                key: id,
                                className: "dsh-env-badge path",
                              },
                              osDomainLabel(id),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                  window.end < filtered.length ? spacer(window.bottom, 6, "os-bottom") : null,
                ),
              ),
            );
    }
    // src/client/components/os-snapshots-panel.ts
    function renderOsSnapshotsPanel(props) {
      const { h, badge, t, scopeLabelOf, formatTime } = props.ui;
      const {
        snapshotsOpen,
        snapshotBusy,
        snapshotNotice,
        setSnapshotNotice,
        loadSnapshots,
        snapshotError,
        snapshotWarnings,
        snapshotList,
        restoreTarget,
        snapshotPreview,
        runRestore,
        cancelRestore,
      } = props;
      return snapshotsOpen
        ? h(
            "div",
            {
              className: "dsh-env-banner",
              "data-testid": "os-snapshots-panel",
              style: {
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                marginBottom: "8px",
              },
            },
            h(
              "div",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  flexWrap: "wrap",
                },
              },
              h(
                "span",
                {
                  className: "dsh-env-muted",
                  style: { flex: "1" },
                },
                t("os.snapshots.hint"),
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  type: "button",
                  "data-testid": "os-snapshots-refresh",
                  disabled: snapshotBusy,
                  onClick: () => {
                    setSnapshotNotice("");
                    loadSnapshots();
                  },
                },
                t("os.snapshots.refresh"),
              ),
            ),
            snapshotError ? h("div", { "data-testid": "os-snapshot-error" }, snapshotError) : null,
            snapshotNotice
              ? h("div", { "data-testid": "os-snapshot-notice" }, snapshotNotice)
              : null,
            snapshotWarnings.length > 0
              ? h(
                  "div",
                  {
                    className: "dsh-env-muted",
                    "data-testid": "os-snapshot-warnings",
                  },
                  t("os.snapshots.warnings", { detail: snapshotWarnings.slice(0, 4).join("; ") }),
                )
              : null,
            snapshotBusy && snapshotList === null
              ? h("div", { className: "dsh-env-muted" }, t("os.snapshots.loading"))
              : null,
            snapshotList !== null && snapshotList.length === 0
              ? h("div", { className: "dsh-env-muted" }, t("os.snapshots.empty"))
              : null,
            ...(snapshotList || []).map((row) => {
              const restoreScope = String(row.scope ?? "user");
              const revision = Number(row.revision ?? 0);
              const id = `${restoreScope}:${revision}`;
              const isTarget = restoreTarget === id;
              const preview = isTarget ? snapshotPreview : null;
              const previewChanges =
                preview?.changes && typeof preview.changes === "object" ? preview.changes : {};
              const previewSetKeys = Array.isArray(previewChanges.set)
                ? previewChanges.set.map(String)
                : [];
              const previewUnsetKeys = Array.isArray(previewChanges.unset)
                ? previewChanges.unset.map(String)
                : [];
              const previewSet = previewSetKeys.length;
              const previewUnset = previewUnsetKeys.length;
              const previewKeyText = (keys) => {
                const shown = keys.slice(0, 8).join(", ");
                return keys.length > 8
                  ? t("os.snapshots.moreKeys", {
                      keys: shown,
                      count: keys.length - 8,
                    })
                  : shown;
              };
              const previewSkipped = Array.isArray(preview?.skippedRedacted)
                ? preview.skippedRedacted.length
                : 0;
              const previewWarnings = Array.isArray(preview?.warnings)
                ? preview.warnings.map(String)
                : [];
              const previewReady = isTarget && preview !== null;
              const previewEmpty = previewReady && previewSet + previewUnset === 0;
              const confirmDisabled = snapshotBusy || (isTarget && (!previewReady || previewEmpty));
              return h(
                "div",
                {
                  key: id,
                  "data-testid": `os-snapshot-${restoreScope}-${revision}`,
                  style: {
                    display: "flex",
                    gap: "8px",
                    alignItems: "center",
                    flexWrap: "wrap",
                  },
                },
                badge(`#${revision}`, "path"),
                h(
                  "span",
                  null,
                  `${scopeLabelOf(restoreScope)} · ${formatTime(String(row.createdAt ?? ""))} · ${String(row.reason ?? "write")}`,
                ),
                h(
                  "span",
                  { className: "dsh-env-muted" },
                  t("os.snapshots.keys", {
                    keys: Number(row.keys ?? 0),
                    redacted: Number(row.redacted ?? 0),
                  }),
                ),
                h(
                  "button",
                  {
                    className: "dsh-env-btn",
                    type: "button",
                    disabled: confirmDisabled,
                    onClick: () => void runRestore(restoreScope, revision),
                  },
                  isTarget
                    ? previewReady
                      ? t("os.snapshots.confirm", { revision })
                      : t("os.snapshots.previewing")
                    : t("os.snapshots.restore"),
                ),
                isTarget
                  ? h(
                      "button",
                      {
                        className: "dsh-env-link",
                        type: "button",
                        disabled: snapshotBusy,
                        onClick: cancelRestore,
                      },
                      t("os.snapshots.cancel"),
                    )
                  : null,
                previewReady
                  ? h(
                      "div",
                      {
                        "data-testid": `os-snapshot-preview-${restoreScope}-${revision}`,
                        className: "dsh-env-muted",
                        style: {
                          width: "100%",
                          display: "flex",
                          flexDirection: "column",
                          gap: "2px",
                        },
                      },
                      h(
                        "div",
                        null,
                        previewEmpty
                          ? t("os.snapshots.previewEmpty")
                          : t("os.snapshots.preview", {
                              set: previewSet,
                              unset: previewUnset,
                              skipped: previewSkipped,
                            }),
                      ),
                      previewEmpty
                        ? null
                        : previewSetKeys.length > 0
                          ? h(
                              "div",
                              {
                                "data-testid": `os-snapshot-preview-set-${restoreScope}-${revision}`,
                              },
                              t("os.snapshots.previewSet", {
                                keys: previewKeyText(previewSetKeys),
                              }),
                            )
                          : null,
                      previewEmpty
                        ? null
                        : previewUnsetKeys.length > 0
                          ? h(
                              "div",
                              {
                                "data-testid": `os-snapshot-preview-unset-${restoreScope}-${revision}`,
                              },
                              t("os.snapshots.previewUnset", {
                                keys: previewKeyText(previewUnsetKeys),
                              }),
                            )
                          : null,
                      previewWarnings.length > 0
                        ? h(
                            "div",
                            null,
                            t("os.snapshots.warnings", {
                              detail: previewWarnings.slice(0, 3).join("; "),
                            }),
                          )
                        : null,
                      previewEmpty ? null : h("div", null, t("os.snapshots.confirmHint")),
                    )
                  : null,
              );
            }),
          )
        : null;
    }
    // src/client/components/os-toolbar-view.ts
    function renderOsToolbar(props) {
      const { h, badge, icon, t } = props.ui;
      const {
        summary,
        filter,
        setFilter,
        load,
        loading,
        reveal,
        chooseVisible,
        visibleImportable,
        runImport,
        importing,
        chosen,
        scanText,
        safety,
        safetyRisk,
        safetyPaths,
        scopeLabelOf,
        hardening,
        snapshotTitle,
        layerCount,
        snapshotCount,
        toggleSnapshots,
        snapshotsOpen,
      } = props;
      return [
        h(
          "div",
          { className: "dsh-env-toolbar" },
          h("div", { className: "dsh-env-section-title" }, t("os.title")),
          h(
            "span",
            { className: "dsh-env-muted" },
            t("os.summary", {
              same: Number(summary.same ?? 0),
              differs: Number(summary.differs ?? 0),
              osOnly: Number(summary["os-only"] ?? 0),
              pluginOnly: Number(summary["plugin-only"] ?? 0),
            }),
          ),
          h("span", { style: { flex: 1 } }),
          h("input", {
            className: "dsh-env-input",
            "aria-label": t("os.filter"),
            style: { width: "150px" },
            placeholder: t("os.filter"),
            value: filter,
            onChange: (event) => setFilter(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Escape" && filter) {
                event.preventDefault();
                setFilter("");
              }
            },
          }),
          filter
            ? h(
                "button",
                {
                  className: "dsh-env-link",
                  type: "button",
                  onClick: () => setFilter(""),
                },
                t("os.clearFilter"),
              )
            : null,
          h(
            "button",
            {
              className: "dsh-env-btn",
              onClick: () => void load(true),
              disabled: loading,
            },
            loading ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 13),
            t("os.refresh"),
          ),
          h(
            "button",
            {
              className: "dsh-env-btn",
              onClick: () => void reveal(),
              disabled: loading,
            },
            icon("eye", 13),
            t("os.reveal"),
          ),
          h(
            "button",
            {
              className: "dsh-env-btn",
              onClick: chooseVisible,
              disabled: visibleImportable.length === 0,
            },
            t("os.selectImportable"),
          ),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: () => void runImport(),
              disabled: importing || chosen.length === 0,
              title: t("os.importHint"),
            },
            importing ? h("span", { className: "dsh-env-spin" }) : icon("upload", 13),
            t("os.import", { count: chosen.length }),
          ),
        ),
        scanText
          ? h(
              "div",
              {
                className: "dsh-env-muted",
                style: { margin: "0 0 6px" },
                title: scanText,
              },
              scanText,
            )
          : null,
        safety
          ? h(
              "div",
              {
                className: "dsh-env-banner dsh-env-banner-row",
                "data-testid": "os-safety",
                style: {
                  display: "flex",
                  gap: "8px",
                  alignItems: "center",
                  flexWrap: "wrap",
                },
              },
              badge(
                `${t("os.safety.title")} · ${t(`os.safety.risk.${safetyRisk}`)}`,
                safetyRisk === "high" ? "secret" : safetyRisk === "warn" ? "warn" : "",
              ),
              h(
                "span",
                { className: "dsh-env-muted" },
                t("os.safety.summary", { count: Number(safety.protectedKeys?.length ?? 0) }),
              ),
              ...safetyPaths.map((row) =>
                h(
                  "span",
                  {
                    key: String(row.scope),
                    className: "dsh-env-muted",
                    title: (row.findings || [])
                      .slice(0, 3)
                      .map((item) => `${item.code}: ${item.detail}`)
                      .join("; "),
                  },
                  `${scopeLabelOf(String(row.scope))}: ${t(`os.safety.risk.${String(row.risk ?? "ok")}`)} · ${Number(row.segments ?? 0)}`,
                ),
              ),
              safety.elevated ? badge(t("os.safety.elevated"), "path") : null,
              hardening
                ? h(
                    "span",
                    {
                      className: "dsh-env-muted",
                      "data-testid": "os-safety-layers",
                      title: snapshotTitle || void 0,
                    },
                    `${t("os.safety.hardening", { count: layerCount })} · ${t("os.safety.snapshots", { count: snapshotCount })}`,
                  )
                : null,
              hardening
                ? h(
                    "button",
                    {
                      className: "dsh-env-btn",
                      type: "button",
                      "data-testid": "os-snapshots-toggle",
                      title: t("os.snapshots.hint"),
                      onClick: toggleSnapshots,
                    },
                    snapshotsOpen
                      ? t("os.snapshots.manage")
                      : `${t("os.snapshots.manage")} (${snapshotCount})`,
                  )
                : null,
            )
          : null,
      ];
    }
    // src/client/components/os-panel.ts
    /** Status badge and colour for one plugin-versus-OS row. */
    function statusBadge(ui, status) {
      const { badge } = ui;
      if (status === "differs") return badge("不同", "warn");
      if (status === "os-only") return badge("仅系统", "path");
      if (status === "plugin-only") return badge("仅插件", "secret");
      return badge("一致");
    }
    /**
     * Read-only inventory of the surrounding environment domains with a drift
     * view and an import path. The value table is still fetched when the tab
     * opens; only the values-free scan status is warmed by the overview card.
     */
    function createOsPanel(ui) {
      const {
        React,
        h,
        useState,
        useEffect,
        useCallback,
        icon,
        badge,
        t,
        scopeLabelOf,
        formatTime,
      } = ui;
      const rowHeight = 34;
      const viewport = 360;
      return function OsPanel(props) {
        const { scope, callTool, openPlan, refreshToken } = props;
        const [data, setData] = useState(null);
        const [loading, setLoading] = useState(false);
        const [importing, setImporting] = useState(false);
        const [error, setError] = useState("");
        const [filter, setFilter] = useState("");
        const [selected, setSelected] = useState({});
        const [scroll, setScroll] = useState(0);
        const [snapshotsOpen, setSnapshotsOpen] = useState(false);
        const [snapshotList, setSnapshotList] = useState(null);
        const [snapshotBusy, setSnapshotBusy] = useState(false);
        const [snapshotError, setSnapshotError] = useState("");
        const [snapshotNotice, setSnapshotNotice] = useState("");
        const [snapshotWarnings, setSnapshotWarnings] = useState([]);
        const [snapshotPreview, setSnapshotPreview] = useState(null);
        const [restoreTarget, setRestoreTarget] = useState("");
        const sequence = React.useRef(0);
        const active = React.useRef(null);
        const load = useCallback(
          async (force = false) => {
            const id = ++sequence.current;
            active.current?.abort();
            const controller = new AbortController();
            active.current = controller;
            setLoading(true);
            setError("");
            try {
              const next = await ui.request(
                `api/dsh-env/os?scope=${encodeURIComponent(scope)}` + (force ? "&refresh=1" : ""),
                { signal: controller.signal },
              );
              if (controller.signal.aborted || id !== sequence.current) return;
              setData(next);
              setSelected({});
            } catch (reason) {
              if (!controller.signal.aborted && id === sequence.current)
                setError(errorText(reason));
            } finally {
              if (active.current === controller) active.current = null;
              if (id === sequence.current) setLoading(false);
            }
          },
          [scope],
        );
        useEffect(() => {
          setData(null);
          setSelected({});
          setFilter("");
          setScroll(0);
          setError("");
        }, [scope]);
        useEffect(() => {
          load();
        }, [load, refreshToken]);
        useEffect(
          () => () => {
            sequence.current += 1;
            active.current?.abort();
            active.current = null;
          },
          [],
        );
        useEffect(() => {
          setScroll(0);
        }, [filter]);
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        const query = filter.trim().toLowerCase();
        const filtered = rows.filter(
          (row) =>
            !query ||
            String(row.key).toLowerCase().includes(query) ||
            (row.os?.domains || []).join(" ").toLowerCase().includes(query),
        );
        const window = virtualWindow(filtered.length, scroll, rowHeight, viewport);
        const importable = (row) => row.status === "differs" || row.status === "os-only";
        const chosen = filtered.filter((row) => selected[row.key] && importable(row));
        const summary = data?.summary || {};
        const warnings = Array.isArray(data?.warnings) ? data.warnings.map(String) : [];
        const scan = data?.scan && typeof data.scan === "object" ? data.scan : null;
        const safety = data?.safety && typeof data.safety === "object" ? data.safety : null;
        const safetyRisk = String(safety?.risk ?? "ok");
        const safetyPaths = Array.isArray(safety?.paths) ? safety.paths : [];
        const hardening =
          safety?.hardening && typeof safety.hardening === "object" ? safety.hardening : null;
        const layerCount = hardening
          ? [
              "snapshots",
              "snapshotEncryption",
              "snapshotRestore",
              "scopeLock",
              "linkDetection",
              "valueTypeWhitelist",
              "hijackOrder",
            ].filter((name) => hardening[name] === true).length
          : 0;
        const snapshotRows = Array.isArray(safety?.snapshots) ? safety.snapshots : [];
        const snapshotCount = snapshotRows.reduce((sum, row) => sum + Number(row.count ?? 0), 0);
        const snapshotTitle = snapshotRows
          .map((row) => `${scopeLabelOf(String(row.scope))}: ${Number(row.count ?? 0)}`)
          .join(" · ");
        const scanTime = scan?.finishedAt ? formatTime(scan.finishedAt) : "";
        const scanText = !scan
          ? data
            ? t("os.scan.unsupported")
            : ""
          : scan.state === "idle" || scan.state === "scanning"
            ? t("os.scan.scanning")
            : scan.state === "error"
              ? t("os.scan.error", {
                  detail: String(scan.error || scan.domains?.[0]?.reason || ""),
                })
              : scan.stale
                ? t("os.scan.stale", { time: scanTime || "…" })
                : scan.state === "degraded"
                  ? t("os.scan.degraded", {
                      available: Number(scan.available || 0),
                      total: Number(scan.total || 0),
                      entries: Number(scan.entries || 0),
                      time: scanTime,
                    })
                  : t("os.scan.ready", {
                      available: Number(scan.available || 0),
                      total: Number(scan.total || 0),
                      entries: Number(scan.entries || 0),
                      time: scanTime,
                    });
        const toggle = (key) =>
          setSelected((current) => {
            const next = { ...current };
            if (next[key]) delete next[key];
            else next[key] = true;
            return next;
          });
        const visibleImportable = filtered.filter(importable);
        const chooseVisible = () =>
          setSelected(Object.fromEntries(visibleImportable.map((row) => [row.key, true])));
        const loadSnapshots = async (resetPreview = true) => {
          if (resetPreview) {
            setRestoreTarget("");
            setSnapshotPreview(null);
            setSnapshotWarnings([]);
          }
          setSnapshotBusy(true);
          setSnapshotError("");
          try {
            const next = await callTool("env_os", { action: "snapshots" });
            setSnapshotList(Array.isArray(next?.snapshots) ? next.snapshots : []);
          } catch (reason) {
            setSnapshotList([]);
            setSnapshotError(t("os.snapshots.loadFailed", { detail: errorText(reason) }));
          } finally {
            setSnapshotBusy(false);
          }
        };
        const toggleSnapshots = () => {
          const next = !snapshotsOpen;
          setSnapshotsOpen(next);
          setRestoreTarget("");
          setSnapshotPreview(null);
          setSnapshotWarnings([]);
          setSnapshotNotice("");
          setSnapshotError("");
          if (next) loadSnapshots();
        };
        const cancelRestore = () => {
          setRestoreTarget("");
          setSnapshotPreview(null);
          setSnapshotNotice("");
          setSnapshotWarnings([]);
        };
        const runRestore = async (restoreScope, revision) => {
          const id = `${restoreScope}:${revision}`;
          if (restoreTarget !== id) {
            setRestoreTarget(id);
            setSnapshotPreview(null);
            setSnapshotNotice("");
            setSnapshotWarnings([]);
            setSnapshotError("");
            setSnapshotBusy(true);
            try {
              const preview = await callTool("env_os", {
                action: "restore",
                scope: restoreScope,
                revision,
                dryRun: true,
              });
              setSnapshotPreview(preview && typeof preview === "object" ? preview : {});
            } catch (reason) {
              setRestoreTarget("");
              setSnapshotPreview(null);
              setSnapshotError(t("os.snapshots.failed", { detail: errorText(reason) }));
            } finally {
              setSnapshotBusy(false);
            }
            return;
          }
          if (snapshotBusy || snapshotPreview === null) return;
          const previewChanges =
            snapshotPreview.changes && typeof snapshotPreview.changes === "object"
              ? snapshotPreview.changes
              : {};
          if (
            (Array.isArray(previewChanges.set) ? previewChanges.set.length : 0) +
              (Array.isArray(previewChanges.unset) ? previewChanges.unset.length : 0) ===
            0
          )
            return;
          setRestoreTarget("");
          setSnapshotPreview(null);
          setSnapshotBusy(true);
          setSnapshotError("");
          setSnapshotNotice("");
          setSnapshotWarnings([]);
          try {
            const result = await callTool("env_os", {
              action: "restore",
              scope: restoreScope,
              revision,
            });
            setSnapshotNotice(
              result?.restored === false
                ? t("os.snapshots.unchanged", { revision })
                : t("os.snapshots.done", { revision }),
            );
            const notes = Array.isArray(result?.warnings) ? result.warnings.map(String) : [];
            const skipped = Array.isArray(result?.skippedRedacted)
              ? result.skippedRedacted.map(String)
              : [];
            if (skipped.length > 0)
              notes.push(t("os.snapshots.skipped", { keys: skipped.join(", ") }));
            setSnapshotWarnings(notes);
            await loadSnapshots(false);
            await load(true);
          } catch (reason) {
            setSnapshotError(t("os.snapshots.failed", { detail: errorText(reason) }));
          } finally {
            setSnapshotBusy(false);
          }
        };
        const reveal = async () => {
          const id = ++sequence.current;
          active.current?.abort();
          const controller = new AbortController();
          active.current = controller;
          setLoading(true);
          setError("");
          try {
            const next = await callTool(
              "env_os",
              {
                action: "read",
                scope,
                reveal: true,
                confirmReveal: true,
              },
              { signal: controller.signal },
            );
            if (controller.signal.aborted || id !== sequence.current) return;
            setData((current) =>
              current
                ? {
                    ...current,
                    rows: next.rows,
                    domains: next.domains,
                    summary: next.summary,
                  }
                : next,
            );
          } catch (reason) {
            if (!controller.signal.aborted && id === sequence.current) setError(errorText(reason));
          } finally {
            if (active.current === controller) active.current = null;
            if (id === sequence.current) setLoading(false);
          }
        };
        const runImport = async () => {
          if (chosen.length === 0) return;
          setImporting(true);
          setError("");
          try {
            const keys = chosen.map((row) => row.key);
            const sensitive = keys.some((key) =>
              /(key|secret|token|password|credential)/i.test(key),
            );
            const plan = await callTool("env_os", {
              action: "import",
              scope,
              keys,
              secret: sensitive,
              dryRun: true,
            });
            openPlan(
              plan,
              t("os.importTitle", {
                count: keys.length,
                scope: scopeLabelOf(scope),
              }),
            );
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setImporting(false);
          }
        };
        const domains = Array.isArray(data?.domains) ? data.domains : [];
        const spacer = (height, columns, key) =>
          h(
            "tr",
            {
              key,
              "aria-hidden": true,
            },
            h("td", {
              colSpan: columns,
              style: {
                height,
                padding: 0,
                border: 0,
              },
            }),
          );
        return h(
          React.Fragment,
          null,
          ...renderOsToolbar({
            ui: {
              h,
              badge,
              icon,
              t,
            },
            summary,
            filter,
            setFilter,
            load,
            loading,
            reveal,
            chooseVisible,
            visibleImportable,
            runImport,
            importing,
            chosen,
            scanText,
            safety,
            safetyRisk,
            safetyPaths,
            scopeLabelOf,
            hardening,
            snapshotTitle,
            layerCount,
            snapshotCount,
            toggleSnapshots,
            snapshotsOpen,
          }),
          renderOsSnapshotsPanel({
            ui: {
              h,
              badge,
              t,
              scopeLabelOf,
              formatTime,
            },
            snapshotsOpen,
            snapshotBusy,
            snapshotNotice,
            setSnapshotNotice,
            loadSnapshots,
            snapshotError,
            snapshotWarnings,
            snapshotList,
            restoreTarget,
            snapshotPreview,
            runRestore,
            cancelRestore,
          }),
          h(
            "div",
            {
              className: "dsh-env-sourcechain",
              style: { margin: "4px 0 8px" },
            },
            domains.map((domain) =>
              h(
                "span",
                {
                  key: domain.id,
                  className: `dsh-env-badge ${domain.available ? "path" : "warn"}`,
                  title: domain.available
                    ? `${domain.source ?? ""} · ${domain.writable ? "可写" : "只读"}`
                    : domain.reason,
                },
                `${osDomainLabel(domain.id)} ${domain.available ? domain.count : "不可读"}`,
              ),
            ),
            (data?.osDuplicates || []).length > 0
              ? badge(t("os.duplicates", { keys: (data?.osDuplicates || []).join(", ") }), "warn")
              : null,
          ),
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
          warnings.length > 0
            ? h(
                "div",
                { className: "dsh-env-banner" },
                t("os.degraded", {
                  count: warnings.length,
                  detail: warnings.slice(0, 2).join("; ") + (warnings.length > 2 ? " …" : ""),
                }),
              )
            : null,
          renderOsRows({
            ui: {
              h,
              badge,
              t,
            },
            rows,
            loading,
            data,
            error,
            filtered,
            setFilter,
            setScroll,
            viewport,
            window,
            spacer,
            importable,
            selected,
            toggle,
            statusBadge,
          }),
          h(
            "div",
            {
              className: "dsh-env-muted",
              style: { marginTop: "8px" },
            },
            t("os.footnote"),
          ),
        );
      };
    }
    // src/client/pages/variables.ts
    function createVariablesPage(ui) {
      const { React, h, icon, badge, scopeLabelOf, t } = ui;
      const OsPanel = createOsPanel(ui);
      return function VariablesPage(props) {
        const {
          data,
          detailLoading,
          pageBusy,
          loadMoreEntries,
          loadEffective,
          loadMoreEffective,
          scopeLabel,
          scope,
          setScope,
          variableMode,
          setVariableMode,
          setFilter,
          entries,
          setKindFilter,
          effectiveEntries,
          filter,
          kindFilter,
          openImport,
          scopeReadOnly,
          openExport,
          openAdd,
          filtered,
          revealed,
          openSources,
          reveal,
          hideRevealed,
          copyValue,
          openEdit,
          openVault,
          openDelete,
          openOverride,
          openMask,
          filteredEffective,
          callTool,
          openPlan,
          refreshToken,
        } = props;
        const rowHeight = 34;
        const viewport = 360;
        const filtering = Boolean(filter.trim()) || kindFilter !== "all";
        const switchToUserScope = () => {
          setScope?.("user");
          setVariableMode("owned");
          setFilter("");
          setKindFilter("all");
        };
        const userScopeButton =
          scope !== "user"
            ? h(
                "button",
                {
                  className: "dsh-env-btn",
                  type: "button",
                  "data-testid": "os-switch-user-scope",
                  title: "无需管理员权限：写入当前用户环境（HKCU）与用户 PATH",
                  onClick: switchToUserScope,
                },
                "改用用户作用域（无需管理员）",
              )
            : null;
        const [ownedScroll, setOwnedScroll] = React.useState(0);
        const [effectiveScroll, setEffectiveScroll] = React.useState(0);
        React.useEffect(() => {
          if (
            !pageBusy &&
            variableMode === "effective" &&
            !Array.isArray(data?.effective) &&
            (data?.effectiveCount ?? 0) > 0
          )
            loadEffective();
        }, [variableMode, data?.effective, data?.effectiveCount, loadEffective, pageBusy]);
        const ownedWindow = virtualWindow(filtered.length, ownedScroll, rowHeight, viewport);
        const effectiveWindow = virtualWindow(
          filteredEffective.length,
          effectiveScroll,
          rowHeight,
          viewport,
        );
        const spacer = (height, columns, key) =>
          h(
            "tr",
            {
              key,
              "aria-hidden": true,
            },
            h("td", {
              colSpan: columns,
              style: {
                height,
                padding: 0,
                border: 0,
              },
            }),
          );
        const effectiveMore =
          variableMode === "effective" &&
          data &&
          Array.isArray(data.effective) &&
          (data.effectiveCount ?? 0) > effectiveEntries.length
            ? h(
                "div",
                {
                  className: "dsh-env-banner info",
                  style: { marginTop: "8px" },
                },
                t("variables.effectiveShown", {
                  shown: effectiveEntries.length,
                  total: data.effectiveCount ?? effectiveEntries.length,
                }),
                h(
                  "button",
                  {
                    className: "dsh-env-btn",
                    style: { marginLeft: "8px" },
                    disabled: pageBusy,
                    onClick: () => void loadMoreEffective(),
                  },
                  pageBusy ? t("variables.loadingMore") : t("variables.loadMore"),
                ),
              )
            : null;
        React.useEffect(() => {
          setOwnedScroll(0);
          setEffectiveScroll(0);
        }, [filter, kindFilter, variableMode]);
        return h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "dsh-env-toolbar" },
            h(
              "div",
              { className: "dsh-env-section-title" },
              variableMode === "system" ? t("variables.systemTitle") : `${scopeLabel}变量`,
            ),
            h(
              "div",
              {
                className: "dsh-env-segment",
                role: "group",
                "aria-label": "变量视图",
              },
              h(
                "button",
                {
                  type: "button",
                  className: variableMode === "owned" ? "active" : "",
                  "aria-pressed": variableMode === "owned",
                  onClick: () => {
                    setVariableMode("owned");
                    setFilter("");
                    setKindFilter("all");
                  },
                },
                "本作用域",
                h("span", { className: "dsh-env-count" }, String(entries.length)),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: variableMode === "effective" ? "active" : "",
                  "aria-pressed": variableMode === "effective",
                  disabled:
                    data?.partial === true ||
                    (!Array.isArray(data?.effective) && (data?.effectiveCount ?? 0) === 0),
                  title: Array.isArray(data?.effective)
                    ? "按作用域链合并后的生效环境"
                    : (data?.effectiveCount ?? 0) > 0
                      ? "按需加载合并视图"
                      : "当前宿主未提供合并视图",
                  onClick: () => {
                    setVariableMode("effective");
                    setFilter("");
                    setKindFilter("all");
                    if (!Array.isArray(data?.effective) && (data?.effectiveCount ?? 0) > 0)
                      loadEffective();
                  },
                },
                "生效值",
                h(
                  "span",
                  { className: "dsh-env-count" },
                  String(
                    typeof data?.effectiveCount === "number"
                      ? data.effectiveCount
                      : effectiveEntries.length,
                  ),
                ),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: variableMode === "system" ? "active" : "",
                  "aria-pressed": variableMode === "system",
                  title: "读取进程、注册表与 shell 中的实际环境，并与当前作用域比较",
                  onClick: () => {
                    setVariableMode("system");
                    setFilter("");
                    setKindFilter("all");
                  },
                },
                t("os.tab"),
              ),
            ),
            h("span", { className: "dsh-env-muted" }, `revision ${data?.revision ?? 0}`),
            h("span", { style: { flex: 1 } }),
            variableMode === "system"
              ? h(
                  "span",
                  {
                    className: "dsh-env-muted",
                    "data-testid": "os-scope-hint",
                  },
                  t("variables.osScopeHint", { scope: scopeLabel }),
                )
              : h(
                  React.Fragment,
                  null,
                  h(
                    "div",
                    { style: { position: "relative" } },
                    h(
                      "span",
                      {
                        style: {
                          position: "absolute",
                          left: "8px",
                          top: "6px",
                          opacity: 0.55,
                        },
                      },
                      icon("search", 13),
                    ),
                    h("input", {
                      className: "dsh-env-input",
                      "aria-label": "筛选变量",
                      style: {
                        paddingLeft: "26px",
                        width: "170px",
                      },
                      placeholder: variableMode === "effective" ? "筛选键或来源" : "筛选变量",
                      value: filter,
                      onChange: (event) => setFilter(event.target.value),
                      onKeyDown: (event) => {
                        if (event.key === "Escape" && filter) {
                          event.preventDefault();
                          setFilter("");
                        }
                      },
                    }),
                  ),
                  h(
                    "select",
                    {
                      className: "dsh-env-input",
                      "aria-label": "筛选类型",
                      value: kindFilter,
                      onChange: (event) => setKindFilter(event.target.value),
                    },
                    h("option", { value: "all" }, "全部类型"),
                    h("option", { value: "secret" }, "密钥"),
                    h("option", { value: "ref" }, "Vault 引用"),
                    h("option", { value: "path" }, "PATH"),
                    variableMode === "owned" ? h("option", { value: "mask" }, "mask 屏蔽") : null,
                  ),
                  filtering
                    ? h(
                        "button",
                        {
                          className: "dsh-env-btn ghost",
                          type: "button",
                          onClick: () => {
                            setFilter("");
                            setKindFilter("all");
                          },
                          title: "清空筛选",
                        },
                        "清空筛选",
                      )
                    : null,
                  h(
                    "button",
                    {
                      className: "dsh-env-btn",
                      onClick: openImport,
                      disabled: scopeReadOnly,
                      title: scopeReadOnly ? "系统作用域只读" : `导入到 ${scopeLabel}`,
                    },
                    icon("upload", 13),
                    "导入",
                  ),
                  h(
                    "button",
                    {
                      className: "dsh-env-btn",
                      onClick: openExport,
                    },
                    icon("download", 13),
                    "导出",
                  ),
                  h(
                    "button",
                    {
                      className: "dsh-env-btn primary",
                      onClick: openAdd,
                      disabled: scopeReadOnly,
                      title: scopeReadOnly ? "系统作用域只读" : `新增到 ${scopeLabel}`,
                    },
                    icon("plus", 14),
                    "新增",
                  ),
                ),
          ),
          variableMode === "owned" &&
            !data?.partial &&
            (data?.entriesTotal ?? 0) > entries.length &&
            entries.length < Math.min(data?.entriesTotal ?? 0, data?.entriesCap ?? 2e3)
            ? h(
                "div",
                { className: "dsh-env-banner info" },
                `已显示 ${entries.length} / ${data?.entriesTotal ?? 0} 条；列表按页加载。`,
                h(
                  "button",
                  {
                    className: "dsh-env-btn",
                    style: { marginLeft: "8px" },
                    disabled: pageBusy,
                    onClick: () => void loadMoreEntries(),
                  },
                  pageBusy ? "加载中…" : "加载更多",
                ),
              )
            : null,
          variableMode === "owned" &&
            !data?.partial &&
            (data?.entriesTotal ?? 0) > entries.length &&
            entries.length >= (data?.entriesCap ?? entries.length)
            ? h(
                "div",
                { className: "dsh-env-banner info" },
                t("variables.capNote", {
                  shown: entries.length,
                  total: data?.entriesTotal ?? entries.length,
                }),
              )
            : null,
          data?.partial
            ? h(
                "div",
                { className: "dsh-env-banner info" },
                detailLoading
                  ? "总览已显示，变量明细正在后台加载；稍等即可筛选和编辑。"
                  : "变量明细未加载，请点击刷新重试。",
              )
            : variableMode === "effective"
              ? h(
                  "div",
                  { className: "dsh-env-banner info" },
                  "生效值按 sys → user → DSH 全局 → Profile → 会话 → 项目 合并；显示来源链，写操作仍落在当前作用域。密钥值需要单独确认显示。",
                )
              : scopeReadOnly
                ? h(
                    "div",
                    { className: "dsh-env-banner dsh-env-banner-row" },
                    h("span", null, "系统作用域是只读的；请切换到用户、Profile 或项目作用域编辑。"),
                    userScopeButton
                      ? h("div", { className: "dsh-env-banner-actions" }, userScopeButton)
                      : null,
                  )
                : null,
          variableMode === "system"
            ? h(
                "div",
                {
                  className: "dsh-env-banner info",
                  "data-testid": "os-write-target-hint",
                },
                h(
                  "div",
                  null,
                  t("variables.osWriteTargetHint", {
                    scope: scopeLabel,
                    sys: scopeLabelOf("sys"),
                    user: scopeLabelOf("user"),
                  }),
                ),
                userScopeButton
                  ? h(
                      "div",
                      {
                        className: "dsh-env-banner-actions",
                        style: { marginTop: "6px" },
                      },
                      userScopeButton,
                    )
                  : null,
              )
            : null,
          variableMode === "system"
            ? h(OsPanel, {
                key: scope,
                scope,
                callTool,
                openPlan,
                refreshToken,
              })
            : variableMode === "owned"
              ? renderOwnedVariables({
                  ui: {
                    React,
                    h,
                    icon,
                    badge,
                    t,
                  },
                  filtered,
                  ownedWindow,
                  spacer,
                  revealed,
                  scopeReadOnly,
                  data,
                  filter,
                  viewport,
                  setOwnedScroll,
                  openSources,
                  reveal,
                  copyValue,
                  hideRevealed,
                  openEdit,
                  openVault,
                  openDelete,
                  openAdd,
                })
              : renderEffectiveVariables({
                  ui: {
                    React,
                    h,
                    icon,
                    badge,
                    scopeLabelOf,
                    t,
                  },
                  data,
                  pageBusy,
                  filteredEffective,
                  effectiveWindow,
                  spacer,
                  entries,
                  scopeReadOnly,
                  revealed,
                  viewport,
                  setEffectiveScroll,
                  openSources,
                  reveal,
                  copyValue,
                  hideRevealed,
                  openOverride,
                  openMask,
                  openEdit,
                  openVault,
                  openDelete,
                  filter,
                }),
          effectiveMore,
        );
      };
    }
    // src/client/constants.ts
    var PANEL_ID = "dsh-env-general";
    var ACCENT = "var(--dsh-env-accent, #4f7cff)";
    var CSS = `
.dsh-env-root{--dsh-env-accent:#4f7cff;--dsh-env-accent-strong:#2f6bff;--dsh-env-accent-soft:#7c5cff;--dsh-env-danger:#d33a3a;--dsh-env-success:#128047;--dsh-env-warning:#8a5b00;--dsh-env-ink:#1f2329;--dsh-env-muted:#5b626b;--dsh-env-faint:#8a9099;--dsh-env-line:#e5e7eb;--dsh-env-line-strong:#d0d5dd;--dsh-env-accent-ink:#245be0;--dsh-env-danger-ink:#b23636;--dsh-env-warning-ink:#8a5b00;--dsh-env-success-ink:#128047;--dsh-env-radius:12px;--dsh-env-gap:10px;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);font-family:var(--dsw-font-family,system-ui,-apple-system,"Segoe UI",sans-serif);overflow:hidden}
@media (prefers-color-scheme:dark){.dsh-env-root{--dsh-env-accent:#8aa4ff;--dsh-env-accent-strong:#6f8fff;--dsh-env-accent-soft:#a78bfa;--dsh-env-danger:#ff7b7b;--dsh-env-success:#5dd39e;--dsh-env-warning:#f0c36a;--dsh-env-ink:#e6e9ef;--dsh-env-muted:#aab2bd;--dsh-env-faint:#8b94a3;--dsh-env-line:#303844;--dsh-env-line-strong:#3b4451;--dsh-env-accent-ink:#8aa4ff;--dsh-env-danger-ink:#ff7b7b;--dsh-env-warning-ink:#f0c36a;--dsh-env-success-ink:#5dd39e}}
.dsh-env-scroll{min-height:0;flex:1;overflow:auto;padding:0 20px 24px}
.dsh-env-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:18px 20px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line))}
.dsh-env-title{display:flex;align-items:center;gap:10px;font-size:16px;font-weight:650;letter-spacing:.01em}
.dsh-env-mark{width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(135deg,var(--dsh-env-accent),var(--dsh-env-accent-soft));box-shadow:0 4px 10px rgba(79,124,255,.24)}
.dsh-env-sub{font-size:12px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-top:5px;line-height:1.55}
.dsh-env-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.dsh-env-btn{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:8px;padding:6px 11px;font-size:12px;line-height:18px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;transition:background .15s,border-color .15s,opacity .15s}
.dsh-env-btn{text-decoration:none}
.dsh-env-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.05));border-color:var(--dsw-alias-border-l2,var(--dsh-env-line-strong))}
.dsh-env-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-env-btn.primary{background:var(--dsh-env-accent-strong);border-color:var(--dsh-env-accent-strong);color:#fff}
.dsh-env-btn.primary:hover{background:var(--dsh-env-accent-strong);filter:brightness(.92)}
.dsh-env-btn.danger{color:#d33a3a;border-color:rgba(211,58,58,.3)}
.dsh-env-btn.danger:hover{background:rgba(211,58,58,.07)}
.dsh-env-btn.ghost{border-color:transparent;background:transparent;padding:4px 6px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-btn.ghost:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06))}
.dsh-env-tabs{display:flex;gap:2px;padding:10px 20px 0;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));flex:0 0 auto;overflow-x:auto;scrollbar-width:thin}
.dsh-env-tab{flex:0 0 auto;border:0;background:transparent;padding:7px 10px 9px;font-size:13px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px}
.dsh-env-tab.active{color:var(--dsh-env-accent-strong);border-bottom-color:var(--dsh-env-accent-strong);font-weight:600}
.dsh-env-scopebar{display:flex;gap:6px;flex-wrap:wrap;padding:12px 0 14px;align-items:center}
.dsh-env-scope{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));background:transparent;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.dsh-env-scope:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.05))}
.dsh-env-scope.active{border-color:rgba(47,107,255,.45);background:rgba(47,107,255,.08);color:var(--dsh-env-accent-ink);font-weight:600}
.dsh-env-count{font-size:10px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:rgba(31,35,41,.07);color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-scope.active .dsh-env-count{background:rgba(47,107,255,.14);color:var(--dsh-env-accent-ink)}
.dsh-env-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}
.dsh-env-card{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:13px 14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 1px 1px rgba(16,24,40,.02)}
.dsh-env-card-link{cursor:pointer;transition:border-color .15s,box-shadow .15s}
.dsh-env-card-link:hover{border-color:var(--dsh-env-line-strong);box-shadow:0 3px 12px rgba(16,24,40,.08)}
.dsh-env-card-link:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
.dsh-env-metric-head{display:flex;align-items:center;gap:6px}
.dsh-env-metric-jump{margin-left:auto;border:0;background:none;padding:2px 4px;cursor:pointer;font:inherit;font-size:12px;line-height:1;border-radius:4px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));opacity:.55;transition:opacity .15s,transform .15s,background .15s}
.dsh-env-metric-jump:hover{background:rgba(31,35,41,.06)}
.dsh-env-metric-jump:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:1px}
.dsh-env-card-link:hover .dsh-env-metric-jump,.dsh-env-card-link:focus-within .dsh-env-metric-jump{opacity:1}
.dsh-env-card-link:hover .dsh-env-metric-jump{transform:translateX(2px)}
.dsh-env-metric-label{font-size:12px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));display:flex;align-items:center;gap:6px}
.dsh-env-metric-value{font-size:24px;font-weight:680;line-height:1.25;margin-top:7px;letter-spacing:-.02em}
.dsh-env-metric-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-top:2px}
.dsh-env-section{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:16px 0 8px}
.dsh-env-section-title{font-size:13px;font-weight:650;display:flex;align-items:center;gap:7px}
.dsh-env-muted{color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:12px}
.dsh-env-banner{border:1px solid rgba(214,158,46,.35);background:rgba(214,158,46,.07);color:var(--dsh-env-warning-ink);border-radius:9px;padding:8px 10px;font-size:12px;margin:0 0 10px;line-height:1.5}
.dsh-env-banner.info{border-color:rgba(47,107,255,.25);background:rgba(47,107,255,.055);color:var(--dsh-env-accent-ink)}
.dsh-env-banner-row{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.dsh-env-banner-actions{display:flex;align-items:center;gap:10px;flex:0 0 auto}
.dsh-env-conflict{border:1px solid rgba(214,158,46,.42);background:rgba(214,158,46,.06);border-radius:10px;padding:11px 12px;margin:0 0 12px}
.dsh-env-conflict-title{font-size:13px;font-weight:650;margin-bottom:3px}
.dsh-env-conflict-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-bottom:9px;line-height:1.55}
.dsh-env-conflict-row{padding:8px 0;border-top:1px solid rgba(214,158,46,.18)}
.dsh-env-conflict-path{display:block;font-size:11px;margin-bottom:6px;word-break:break-all}
.dsh-env-conflict-base{display:flex;gap:6px;align-items:flex-start;margin-bottom:6px;font-size:10px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-conflict-base code{font-size:10px;line-height:1.45;max-height:48px;overflow:auto;white-space:pre-wrap;word-break:break-all;color:inherit}
.dsh-env-conflict-choices{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.dsh-env-conflict-choice{display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:inherit;padding:7px 8px;cursor:pointer;min-width:0}
.dsh-env-conflict-choice.active{border-color:var(--dsh-env-accent);background:rgba(79,124,255,.09)}
.dsh-env-conflict-choice code{font-size:10px;line-height:1.45;max-height:70px;overflow:auto;white-space:pre-wrap;word-break:break-all}
.dsh-env-conflict-label{font-size:11px;font-weight:650}
.dsh-env-conflict-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.dsh-env-feedback-intro{line-height:1.65;margin-bottom:10px}
.dsh-env-repo-card{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:10px 12px;margin-bottom:14px;background:var(--dsw-alias-bg-base,#fff)}
.dsh-env-repo-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px}
.dsh-env-repo-head strong{font-size:13px}
.dsh-env-feedback-links{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;margin-top:7px}
.dsh-env-feedback-links a{display:inline-flex;align-items:center;gap:3px;color:var(--dsh-env-accent-ink);text-decoration:none}
.dsh-env-feedback-links a:hover{text-decoration:underline}
.dsh-env-feedback-actions{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 14px}
.dsh-env-codeblock.dsh-env-feedback-diagnostics{white-space:pre-wrap;word-break:break-word;margin:0;max-height:240px;overflow:auto}
.dsh-env-machine{display:flex;align-items:flex-start;gap:8px}
.dsh-env-machine-icon{display:flex;align-items:center;padding-top:1px;color:var(--dsh-env-accent-ink)}
.dsh-env-machine-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dsh-env-machine-title{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-weight:600;color:var(--dsh-env-ink)}
.dsh-env-machine-note{font-size:11.5px;line-height:1.5;color:var(--dsh-env-muted)}
.dsh-env-machine-error{font-size:11.5px;line-height:1.5;color:var(--dsh-env-danger-ink)}
.dsh-env-machine-actions{display:flex;align-items:center;gap:6px;flex-shrink:0;padding-top:1px}
.dsh-env-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:11px;overflow:hidden}
.dsh-env-table th{text-align:left;padding:8px 10px;background:rgba(31,35,41,.025);color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-weight:560;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));white-space:nowrap}
.dsh-env-table td{padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f3);vertical-align:middle}
.dsh-env-table tr:last-child td{border-bottom:0}
.dsh-env-table tbody tr:hover{background:rgba(47,107,255,.035)}
.dsh-env-key{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;font-weight:600;white-space:nowrap}
.dsh-env-value{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11.5px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-badge{display:inline-flex;align-items:center;border-radius:5px;padding:1px 6px;font-size:10.5px;line-height:17px;background:rgba(31,35,41,.06);color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));white-space:nowrap}
.dsh-env-badge.secret{background:rgba(211,58,58,.08);color:var(--dsh-env-danger-ink)}
.dsh-env-badge.path{background:rgba(47,107,255,.08);color:var(--dsh-env-accent-ink)}
.dsh-env-badge.success{background:rgba(24,160,88,.1);color:var(--dsh-env-success-ink)}
.dsh-env-badge.info{background:rgba(47,107,255,.1);color:var(--dsh-env-accent-ink)}
.dsh-env-badge.warn{background:rgba(214,158,46,.13);color:var(--dsh-env-warning-ink)}
.dsh-env-badge.error{background:rgba(211,58,58,.1);color:var(--dsh-env-danger-ink)}
.dsh-env-badge.mask{background:rgba(124,92,255,.12);color:#5b3fc4}
.dsh-env-badge.lock{background:rgba(214,158,46,.15);color:#7a5200}
.dsh-env-toolview{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:9px 11px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);font-size:12px;line-height:1.5;margin:4px 0}
.dsh-env-toolview-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-env-toolview-title{display:inline-flex;align-items:center;gap:6px;font-weight:650}
.dsh-env-toolview-domains{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:7px}
.dsh-env-toolview-meta{display:flex;flex-direction:column;align-items:flex-start;gap:2px;margin-top:6px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:11.5px}
.dsh-env-toolview-error{margin-top:6px;color:var(--dsh-env-danger-ink);font-size:11.5px}
.dsh-env-toolview-raw{margin-top:7px}
.dsh-env-toolview-raw .dsh-env-codeblock{margin:5px 0 0;max-height:180px}
.dsh-env-codeblock{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11.5px;line-height:1.6;white-space:pre;overflow:auto;max-height:260px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:9px;padding:9px 10px;background:rgba(31,35,41,.025);color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:9px}
.dsh-env-segment{display:inline-flex;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:8px;padding:2px;background:rgba(31,35,41,.025)}
.dsh-env-segment button{border:0;background:transparent;border-radius:6px;padding:3px 8px;font-size:11.5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.dsh-env-segment button.active{background:var(--dsw-alias-bg-base,#fff);color:var(--dsh-env-accent-ink);box-shadow:0 1px 3px rgba(16,24,40,.12);font-weight:600}
.dsh-env-count{font-size:10px;line-height:15px;padding:0 4px;border-radius:8px;background:rgba(31,35,41,.06);color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-variant-numeric:tabular-nums}
.dsh-env-segment button.active .dsh-env-count{background:rgba(47,107,255,.1);color:var(--dsh-env-accent-ink)}
.dsh-env-segment button:disabled{opacity:.45;cursor:not-allowed}
.dsh-env-sourcechain{display:flex;gap:4px;flex-wrap:wrap}
.dsh-env-sourcechain .dsh-env-badge{font-size:10px;line-height:16px}
.dsh-env-row-actions{display:flex;gap:1px;flex-wrap:wrap;align-items:center}
.dsh-env-input{border:1px solid var(--dsw-alias-border-l1,#dfe3e8);border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);padding:6px 9px;font-size:12px;line-height:18px;outline:none;min-width:0}
.dsh-env-input:focus{border-color:var(--dsh-env-accent-strong);box-shadow:0 0 0 2px rgba(47,107,255,.12)}
.dsh-env-input.grow{flex:1}
.dsh-env-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));cursor:pointer}
.dsh-env-empty{border:1px dashed var(--dsw-alias-border-l2,var(--dsh-env-line-strong));border-radius:12px;padding:30px 16px;text-align:center;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:12px;line-height:1.6}
.dsh-env-runtime-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:10px;align-items:start}
.dsh-env-runtime{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:12px 13px;display:flex;flex-direction:column;gap:8px;min-width:0}
.dsh-env-runtime.has-active{border-color:rgba(24,160,88,.24)}
.dsh-env-runtime-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}
.dsh-env-runtime-top>div:first-child{min-width:0;flex:1}
.dsh-env-runtime-head{display:flex;flex-direction:column;gap:6px;min-width:0}
.dsh-env-runtime-title{display:flex;flex-direction:column;gap:5px;min-width:0}
.dsh-env-runtime-name{font-size:13px;font-weight:650;display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;line-height:1.45}
.dsh-env-runtime-title-text{min-width:0;overflow-wrap:anywhere}
.dsh-env-runtime-id{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:10px;font-weight:500;line-height:15px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:4px;padding:0 4px}
.dsh-env-runtime-root-line{display:flex;align-items:baseline;gap:6px;min-width:0}
.dsh-env-runtime-field-label{flex:0 0 auto;font-size:10px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-inline-note{font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));flex:0 0 auto}
.dsh-env-runtime-tags{display:flex;flex-wrap:wrap;gap:4px 5px;min-width:0}
.dsh-env-runtime-tag{display:inline-flex;align-items:center;gap:4px;max-width:100%;min-width:0;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:6px;padding:1px 6px;font-size:10.5px;line-height:17px;background:rgba(31,35,41,.02)}
.dsh-env-runtime-tag-label{color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));flex:0 0 auto}
.dsh-env-runtime-tag-value{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:10.5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));overflow-wrap:anywhere;min-width:0}
.dsh-env-runtime-tag-note{color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:10px;white-space:nowrap}
.dsh-env-runtime-version-panel{display:flex;flex-direction:column;gap:6px;min-width:0;border:1px solid rgba(47,107,255,.14);background:rgba(47,107,255,.03);border-radius:10px;padding:8px 9px}
.dsh-env-runtime-version-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dsh-env-runtime-version-label{font-size:10.5px;font-weight:600;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-version-head .dsh-env-btn{margin-left:auto;padding:2px 8px;font-size:11px}
.dsh-env-runtime-active{display:inline-flex;align-items:center;gap:5px;max-width:100%;border:1px solid rgba(24,160,88,.35);background:rgba(24,160,88,.09);color:var(--dsh-env-success-ink);border-radius:6px;padding:1px 6px;line-height:18px}
.dsh-env-runtime-active-version{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11.5px;font-weight:650;overflow-wrap:anywhere}
.dsh-env-runtime-active-source{font-size:9.5px;font-weight:500;opacity:.78;white-space:nowrap}
.dsh-env-runtime-inactive{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-installed{display:flex;flex-direction:column;gap:5px;min-width:0}
.dsh-env-runtime-installed-label{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-installed-label .dsh-env-count{font-size:9.5px}
.dsh-env-version-chips{max-height:92px;overflow:auto;padding-right:2px}
.dsh-env-version-chip{display:inline-flex;align-items:center;gap:3px;font-size:11px;line-height:18px;padding:1px 7px;border-radius:6px}
.dsh-env-version-chip.active{border-color:rgba(24,160,88,.45);background:rgba(24,160,88,.1);color:var(--dsh-env-success-ink);font-weight:650}
.dsh-env-version-chip.active:hover{background:rgba(24,160,88,.14)}
.dsh-env-runtime-installed-empty{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:11px}
.dsh-env-runtime-actionsbar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding-top:7px;border-top:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));margin-top:auto;min-width:0}
.dsh-env-runtime-actionsbar .dsh-env-card-actions{justify-content:flex-start}
.dsh-env-runtime-permission-note{font-size:10.5px}
.dsh-env-runtime-scope-hint{justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}
.dsh-env-chip-tag.active{background:rgba(24,160,88,.14);color:var(--dsh-env-success-ink)}
span.dsh-env-chip{cursor:default}
button.dsh-env-chip:focus-visible,.dsh-env-use-option:focus-visible,.dsh-env-more summary:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
.dsh-env-use-summary{display:flex;flex-direction:column;gap:4px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:8px 10px;background:rgba(47,107,255,.03);font-size:11.5px}
.dsh-env-use-summary-row{display:flex;align-items:baseline;gap:8px;min-width:0;line-height:1.55}
.dsh-env-use-summary-label{flex:0 0 68px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:10.5px}
.dsh-env-use-summary-value{flex:1;min-width:0;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));overflow-wrap:anywhere}
.dsh-env-use-summary-path{font-size:11px;word-break:break-all}
.dsh-env-use-options{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto;padding:4px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;background:var(--dsw-alias-bg-base,#fff)}
.dsh-env-use-option{display:flex;align-items:center;gap:7px;width:100%;border:1px solid transparent;border-radius:8px;background:transparent;padding:6px 8px;font-size:12px;color:var(--dsw-alias-label-primary,#1f2329);cursor:pointer;text-align:left;box-sizing:border-box}
.dsh-env-use-option:hover{background:rgba(31,35,41,.04)}
.dsh-env-use-option.selected{border-color:rgba(47,107,255,.3);background:rgba(47,107,255,.07)}
.dsh-env-radio-dot{width:12px;height:12px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2,var(--dsh-env-line-strong));flex:0 0 auto;display:inline-block;box-sizing:border-box}
.dsh-env-use-option.selected .dsh-env-radio-dot{border:3px solid var(--dsh-env-accent-strong);background:var(--dsw-alias-bg-base,#fff)}
.dsh-env-use-option-version{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;font-weight:600;flex:1;min-width:0;overflow-wrap:anywhere}
.dsh-env-use-option .dsh-env-chip-tag{margin-left:0;flex:0 0 auto}
.dsh-env-install-candidates{margin-top:6px}
.dsh-env-runtime-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));line-height:1.55;overflow-wrap:anywhere;word-break:break-word}
.dsh-env-chips{display:flex;gap:5px;flex-wrap:wrap}
.dsh-env-chip{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:10.5px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:5px;padding:1px 5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));background:transparent;cursor:pointer}
.dsh-env-chip:hover{background:rgba(31,35,41,.04)}
.dsh-env-chip.active{border-color:rgba(24,160,88,.4);background:rgba(24,160,88,.08);color:var(--dsh-env-success-ink)}
.dsh-env-chip.active:hover{background:rgba(24,160,88,.12)}
.dsh-env-chip-tag{margin-left:4px;font-family:var(--dsw-font-family,system-ui,sans-serif);font-size:9px;line-height:13px;padding:0 3px;border-radius:3px;background:rgba(47,107,255,.1);color:var(--dsh-env-accent-ink)}
.dsh-env-diag{display:flex;align-items:flex-start;gap:9px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:9px 11px;margin-bottom:7px}
.dsh-env-diag-dot{width:7px;height:7px;border-radius:50%;margin-top:6px;flex:0 0 auto;background:var(--dsh-env-faint)}
.dsh-env-diag-dot.error{background:#d33a3a}.dsh-env-diag-dot.warning{background:#d69e2e}.dsh-env-diag-dot.info{background:#2f6bff}
.dsh-env-diag-body{min-width:0;flex:1}
.dsh-env-diag-msg{font-size:12px;line-height:1.55}
.dsh-env-diag-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-top:3px;line-height:1.5;word-break:break-word}
.dsh-env-overlay{position:fixed;inset:0;z-index:12000;background:rgba(16,24,40,.38);display:flex;align-items:center;justify-content:center;padding:20px}
.dsh-env-modal{width:620px;max-width:94vw;max-height:86vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:14px;box-shadow:0 24px 70px rgba(16,24,40,.26);overflow:hidden}
.dsh-env-modal-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line))}
.dsh-env-modal-title{font-size:14px;font-weight:650}
.dsh-env-modal-body{padding:14px 16px;overflow:auto;min-height:0;font-size:12.5px;line-height:1.6}
.dsh-env-modal-foot{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:11px 16px;border-top:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line))}
.dsh-env-field{display:flex;flex-direction:column;gap:5px;margin-bottom:10px}
.dsh-env-field label{font-size:11.5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-field .dsh-env-input{width:100%;box-sizing:border-box}
.dsh-env-diff{width:100%;border-collapse:collapse;font-size:12px}
.dsh-env-diff td{padding:5px 6px;border-bottom:1px solid rgba(31,35,41,.07);vertical-align:top}
.dsh-env-diff td:first-child{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);white-space:nowrap;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-diff .add{color:var(--dsh-env-success-ink)}.dsh-env-diff .remove{color:var(--dsh-env-danger-ink)}
.dsh-env-toast{position:fixed;right:22px;bottom:22px;z-index:13000;max-width:360px;padding:9px 13px;border-radius:9px;background:#1f2329;color:#fff;font-size:12px;line-height:1.5;box-shadow:0 10px 30px rgba(16,24,40,.25)}
.dsh-env-toast.error{background:var(--dsh-env-danger-ink)}
.dsh-env-spin{width:13px;height:13px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;display:inline-block;animation:dsh-env-spin .7s linear infinite}
@keyframes dsh-env-spin{to{transform:rotate(360deg)}}
.dsh-env-link{border:0;background:transparent;padding:0;color:var(--dsh-env-accent-strong);font-size:12px;cursor:pointer}
.dsh-env-kbd{font-family:var(--ds-font-family-code,monospace);font-size:10.5px;background:rgba(31,35,41,.06);padding:1px 4px;border-radius:4px}
.dsh-env-code{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-install-target{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:9px;padding:8px 10px;margin-top:10px;background:rgba(47,107,255,.035);line-height:1.65;word-break:break-all}
.dsh-env-install-target .dsh-env-code{font-size:11.5px}
.dsh-env-install-target .dsh-env-muted{margin-top:2px}
.dsh-env-icon{display:block}
.dsh-env-btn:focus-visible,.dsh-env-link:focus-visible,.dsh-env-tab:focus-visible,.dsh-env-scope:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.dsh-env-spin{animation:none}.dsh-env-btn{transition:none}}
@media (max-width:900px){.dsh-env-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.dsh-env-runtime-grid{grid-template-columns:1fr}}
@media (max-width:560px){.dsh-env-grid{grid-template-columns:1fr 1fr}.dsh-env-value{max-width:160px}.dsh-env-head{padding:14px 14px 10px}.dsh-env-scroll{padding:0 14px 20px}.dsh-env-tabs{padding-left:14px}.dsh-env-feedback-label,.dsh-env-github-label{display:none}}
.dsh-env-toolbar-between{justify-content:space-between;align-items:flex-start}
.dsh-env-runtime-toolbar{align-items:center;justify-content:flex-start}
.dsh-env-runtime-actions{margin-top:-3px}
.dsh-env-runtime-native-root{display:flex;align-items:baseline;gap:4px;min-width:0}
.dsh-env-runtime-native-root .dsh-env-runtime-root{flex:1;min-width:0}
.dsh-env-customize{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:12px;margin:4px 0 12px;background:rgba(31,35,41,.018)}
.dsh-env-customize-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.dsh-env-customize-group{margin-top:8px}
.dsh-env-customize-label{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-bottom:5px}
.dsh-env-customize-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 7px;border-radius:8px;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));margin-bottom:4px}
.dsh-env-customize-actions{display:inline-flex;align-items:center;gap:3px}
.dsh-env-collapse-btn{border:0;background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));cursor:pointer;border-radius:6px;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;padding:0}
.dsh-env-collapse-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06));color:var(--dsw-alias-label-primary,#1f2329)}
.dsh-env-collapse-btn:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
.dsh-env-card-actions{display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap;justify-content:flex-end}
.dsh-env-runtime-root{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-env-more{position:relative;margin-left:auto}
.dsh-env-more summary{list-style:none;cursor:pointer;font-size:11.5px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));padding:3px 7px;border-radius:6px;user-select:none}
.dsh-env-more summary::-webkit-details-marker{display:none}
.dsh-env-more summary:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06))}
.dsh-env-more-actions{display:none}
.dsh-env-more[open] .dsh-env-more-actions{position:absolute;right:0;top:calc(100% + 4px);z-index:30;display:flex;flex-direction:column;align-items:stretch;gap:2px;min-width:118px;padding:5px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 10px 30px rgba(16,24,40,.16)}
.dsh-env-more-actions .dsh-env-btn{justify-content:flex-start;white-space:nowrap}
.dsh-env-runtime-list{display:flex;flex-direction:column;gap:8px}
.dsh-env-runtime-list .dsh-env-runtime{padding:10px 12px}
.dsh-env-compact .dsh-env-runtime{padding:9px 11px;gap:6px}
.dsh-env-compact .dsh-env-card-actions{gap:0}
.dsh-env-compact .dsh-env-chip{padding:0 4px}
.dsh-env-compact .dsh-env-runtime-version-panel{padding:6px 7px;gap:4px}
.dsh-env-compact .dsh-env-version-chips{max-height:64px}
.dsh-env-compact .dsh-env-runtime-tags{gap:3px 4px}
.dsh-env-select-list{max-height:280px;overflow:auto;margin-top:8px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:4px}
.dsh-env-select-row{margin-bottom:2px;padding:5px 7px;border-radius:7px;align-items:center;cursor:pointer}
.dsh-env-select-row:hover{background:rgba(31,35,41,.035)}
@media (max-width:560px){.dsh-env-customize-row{flex-wrap:wrap}.dsh-env-card-actions{justify-content:flex-start}}
.dsh-env-terminal-boundary{border:1px solid rgba(47,107,255,.22);background:rgba(47,107,255,.045);border-radius:12px;padding:11px 13px;margin:0 0 12px}
.dsh-env-terminal-boundary-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dsh-env-terminal-boundary-head strong{font-size:13px;font-weight:650}
.dsh-env-terminal-copy{font-size:12px;line-height:1.62;margin:6px 0 4px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-terminal-sub{font-size:11.5px;font-weight:600;color:var(--dsh-env-ink);margin-top:6px}
.dsh-env-terminal-list{margin:3px 0 0;padding-left:18px;font-size:11.5px;line-height:1.65;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-terminal-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:12px}
.dsh-env-terminal-card{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:12px 13px;background:var(--dsw-alias-bg-base,#fff);display:flex;flex-direction:column;gap:8px;min-width:0;margin-bottom:10px}
.dsh-env-terminal-grid .dsh-env-terminal-card{margin-bottom:0}
.dsh-env-terminal-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsh-env-terminal-card-head h3{margin:0;font-size:13px;font-weight:650}
.dsh-env-terminal-meta{display:flex;flex-direction:column;gap:3px;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));word-break:break-word}
.dsh-env-terminal-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-env-terminal-note{font-size:11.5px;line-height:1.58;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-terminal-note.warn{color:var(--dsh-env-warning-ink)}
.dsh-env-terminal-table-wrap{overflow-x:auto;max-width:100%;border-radius:11px}
.dsh-env-terminal-table{min-width:430px;font-size:11.5px}
.dsh-env-terminal-table td{padding:7px 9px}
.dsh-env-terminal-path{max-width:360px;word-break:break-all;line-height:1.5}
.dsh-env-terminal-path code{white-space:normal;word-break:break-all}
.dsh-env-terminal-key{border:0;background:transparent;padding:0;cursor:pointer;color:var(--dsh-env-accent-ink);text-align:left}
.dsh-env-terminal-key:hover{text-decoration:underline}
.dsh-env-terminal-key:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px;border-radius:3px}
.dsh-env-terminal-shell-name{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-env-terminal-managed{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap}
.dsh-env-terminal-result{border:1px dashed var(--dsh-env-line-strong);border-radius:8px;padding:6px 9px;font-size:11.5px;line-height:1.5;color:var(--dsh-env-accent-ink);background:rgba(47,107,255,.045);word-break:break-word}
.dsh-env-segment button:focus-visible,.dsh-env-terminal-card button:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
@media (max-width:900px){.dsh-env-terminal-grid{grid-template-columns:1fr}}
@media (max-width:560px){.dsh-env-terminal-card{padding:10px 11px}.dsh-env-terminal-table{min-width:380px}}
`;
    // src/client/api.ts
    /** Browser API failure that preserves the server's stable code and details. */
    var ApiError = class extends Error {
      code;
      details;
      traceId;
      constructor(message, code, details, traceId) {
        super(message);
        this.name = "ApiError";
        this.code = code;
        this.details = details;
        this.traceId = traceId;
      }
    };
    /** Resolve an API path against the app origin, never the current route. */
    function apiUrl(path, base) {
      return new URL(path.startsWith("/") ? path : `/${path}`, base).toString();
    }
    /**
     * Read the DSH session id from a `/session/<id>` page. The API itself stays
     * origin-relative; this id travels in a custom header so the server can pick
     * the matching session instead of the panel-wide last activation.
     */
    function sessionIdFromBase(base) {
      try {
        const match = /\/session\/([^/?#]+)/u.exec(new URL(base).pathname);
        if (!match) return void 0;
        const id = decodeURIComponent(match[1]);
        return id.length > 0 && id.length <= 128 ? id : void 0;
      } catch {
        return;
      }
    }
    /**
     * Pure reads. `env_project` and `runtime_job` are mixed and checked separately.
     * Keeping this list conservative matters: waking every panel after a poll would
     * turn version/audit refreshes into a reload storm.
     */
    var READ_TOOLS = /* @__PURE__ */ new Set([
      "env_diagnose",
      "env_diff",
      "env_export",
      "env_get",
      "env_journal",
      "env_list",
      "env_os",
      "env_vault_list",
      "runtime_check_updates",
      "runtime_versions",
      "source_list",
      "source_test",
    ]);
    function isWriteTool(name, args) {
      if (READ_TOOLS.has(name)) return false;
      if (name === "env_project") {
        const action = String(args?.action ?? "");
        return ["bind", "activate", "deactivate", "remove", "watch", "unwatch"].includes(action);
      }
      if (name === "runtime_job") {
        const action = String(args?.action ?? "list");
        return action !== "get" && action !== "list";
      }
      if (name === "runtime_lockfile")
        return args?.action === "apply" ? args?.apply === true : args?.write === true;
      if (name === "env_terminal") return String(args?.action ?? "read") === "configure";
      return true;
    }
    /**
     * Resolve after `ms` or on abort, whichever comes first. The abort listener
     * is removed on every exit so a long-lived polling controller does not
     * accumulate listeners across retries.
     */
    function abortableDelay(ms, signal) {
      return new Promise((resolve) => {
        let timer;
        const done = () => {
          if (timer) clearTimeout(timer);
          timer = void 0;
          signal.removeEventListener("abort", done);
          resolve();
        };
        if (signal.aborted) {
          done();
          return;
        }
        timer = setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
      });
    }
    /**
     * Build a transport client with a per-instance response cache. GET responses
     * with an ETag are revalidated by the next request; any successful write
     * clears the cache because it may change any read model.
     */
    function createApiClient(options = {}) {
      const cache = /* @__PURE__ */ new Map();
      const base = options.base ?? (() => document.baseURI);
      const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
      const listeners = /* @__PURE__ */ new Set();
      let channel;
      let events;
      let eventsOpened = false;
      let lastLocalWriteAt = 0;
      let polling = false;
      let pollAbort;
      let pollCursor = 0;
      let pollFailures = 0;
      const channelName = "dsh-env-panel-changes";
      const POLL_WAIT_MS = 25e3;
      const POLL_RETRY_MS = 3e3;
      const POLL_RETRY_MAX_MS = 1e4;
      const LOCAL_WRITE_QUIET_MS = 1500;
      function emitChange() {
        for (const listener of listeners) listener();
      }
      function ensureChannel() {
        if (channel) return channel;
        if (typeof BroadcastChannel !== "function") return void 0;
        try {
          channel = new BroadcastChannel(channelName);
          channel.unref?.();
          channel.onmessage = (event) => {
            if (event.data?.type !== "changed") return;
            emitChange();
          };
          return channel;
        } catch {
          return;
        }
      }
      /**
       * Cross-process signal. EventSource sends no custom headers, so the stream is
       * intentionally session-free: it only says "something changed" and every
       * panel re-reads through its normal session-scoped requests.
       */
      function ensureEvents() {
        if (events) return events;
        if (!options.eventSource && typeof EventSource !== "function") {
          startPolling();
          return;
        }
        try {
          const source = options.eventSource
            ? options.eventSource(apiUrl("api/dsh-env/events", base()))
            : new EventSource(apiUrl("api/dsh-env/events", base()));
          source.addEventListener("changed", () => {
            if (Date.now() - lastLocalWriteAt < LOCAL_WRITE_QUIET_MS) return;
            emitChange();
          });
          source.addEventListener("open", () => {
            if (eventsOpened) emitChange();
            eventsOpened = true;
          });
          source.addEventListener("error", () => {
            if (source.readyState === 2) {
              closeEvents();
              startPolling();
            }
          });
          events = source;
          return source;
        } catch {
          startPolling();
          return;
        }
      }
      function pollEnabled() {
        return options.pollFallback ?? typeof document !== "undefined";
      }
      function stopPolling() {
        polling = false;
        pollAbort?.abort();
        pollAbort = void 0;
      }
      /**
       * Transport fallback used when `EventSource` cannot open. One request is held
       * open server-side for up to 25 s and answers only when the shared documents
       * move or the window elapses, so idle panels do not poll in a tight loop.
       */
      function startPolling() {
        if (polling || !pollEnabled()) return;
        polling = true;
        const controller = new AbortController();
        pollAbort = controller;
        (async () => {
          while (polling && !controller.signal.aborted)
            try {
              const response = await fetchImpl(
                apiUrl(
                  `api/dsh-env/changes?cursor=${pollCursor}&timeoutMs=${POLL_WAIT_MS}`,
                  base(),
                ),
                {
                  cache: "no-store",
                  headers: { "x-dsh-env-desktop": "1" },
                  signal: controller.signal,
                },
              );
              if (!response.ok) throw new Error(`change poll failed: ${response.status}`);
              const body = await response.json();
              if (!body || body.ok === false) throw new Error("change poll rejected");
              const data = body.data;
              if (data?.closed === true) throw new Error("change feed closed");
              pollFailures = 0;
              const next = Number(data?.cursor);
              if (Number.isFinite(next) && next >= 0) pollCursor = next;
              if (
                (data?.changed === true || data?.reset === true) &&
                Date.now() - lastLocalWriteAt >= LOCAL_WRITE_QUIET_MS
              )
                emitChange();
            } catch {
              if (controller.signal.aborted || !polling) return;
              const delay = Math.min(POLL_RETRY_MS * 2 ** pollFailures, POLL_RETRY_MAX_MS);
              pollFailures = Math.min(pollFailures + 1, 4);
              await abortableDelay(delay, controller.signal);
            }
        })();
      }
      function closeEvents() {
        events?.close();
        events = void 0;
        eventsOpened = false;
        stopPolling();
      }
      /** Wake this panel and sibling panels after a successful write. */
      function notifyChanged() {
        lastLocalWriteAt = Date.now();
        emitChange();
        if (listeners.size > 0) ensureChannel()?.postMessage({ type: "changed" });
      }
      async function request(path, init) {
        const baseUrl = base();
        const url = apiUrl(path, baseUrl);
        const method = (init?.method ?? "GET").toUpperCase();
        const session = sessionIdFromBase(baseUrl);
        const cacheKey = session ? `${url}#${session}` : url;
        const cached = method === "GET" ? cache.get(cacheKey) : void 0;
        const headers = new Headers(init?.headers);
        if (!headers.has("x-dsh-env-desktop")) headers.set("x-dsh-env-desktop", "1");
        if (session && !headers.has("x-dsh-env-session")) headers.set("x-dsh-env-session", session);
        if (cached && !headers.has("if-none-match")) headers.set("if-none-match", cached.etag);
        const response = await fetchImpl(url, {
          cache: "no-store",
          ...init,
          headers,
        });
        if (response.status === 304 && cached) return cached.data;
        let body;
        try {
          const parsed = await response.json();
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            throw new Error(`接口返回了非对象内容（HTTP ${response.status}）`);
          body = parsed;
        } catch (reason) {
          if (reason instanceof Error && reason.message.startsWith("接口返回了非对象内容"))
            throw reason;
          throw new Error(`接口返回了非 JSON 内容（HTTP ${response.status}）`);
        }
        if (!response.ok || body?.ok === false) {
          const details = body?.error?.details;
          const nested =
            details && typeof details === "object" && !Array.isArray(details)
              ? details.traceId
              : void 0;
          const traceId =
            typeof body?.error?.traceId === "string"
              ? body.error.traceId
              : typeof nested === "string"
                ? nested
                : void 0;
          throw new ApiError(
            body?.error?.message || `请求失败（HTTP ${response.status}）`,
            body?.error?.code,
            details,
            traceId,
          );
        }
        const etag = response.headers.get("etag");
        if (method === "GET" && etag)
          cache.set(cacheKey, {
            etag,
            data: body.data,
          });
        return body.data;
      }
      async function callTool(name, args, options) {
        try {
          const result = await request("api/dsh-env/tool", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name,
              args,
            }),
            signal: options?.signal,
          });
          cache.clear();
          if (isWriteTool(name, args)) notifyChanged();
          return result;
        } finally {
          cache.clear();
        }
      }
      function subscribeChanges(listener) {
        listeners.add(listener);
        ensureChannel();
        ensureEvents();
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) {
            closeEvents();
            channel?.close();
            channel = void 0;
          }
        };
      }
      return {
        request,
        callTool,
        subscribeChanges,
      };
    }
    // src/client/ui.ts
    function createUi(React, locale) {
      const baseH = React.createElement;
      const { useCallback, useEffect, useMemo, useState } = React;
      const i18n =
        locale ??
        createI18n({
          storage:
            typeof localStorage === "undefined"
              ? void 0
              : {
                  getItem: (key) => localStorage.getItem(key),
                  setItem: (key, value) => localStorage.setItem(key, value),
                },
        });
      const t = i18n.t;
      const DATA_TAGS = /* @__PURE__ */ new Set(["td", "code", "pre", "option", "textarea"]);
      const translateChild = (child, type) => {
        if (typeof child === "string") {
          if (i18n.getLocale() === "zh") return child;
          if (typeof type === "string" && DATA_TAGS.has(type)) return child;
          return translateText(child);
        }
        if (Array.isArray(child)) return child.map((item) => translateChild(item, type));
        return child;
      };
      const h = (type, props, ...children) => {
        let nextProps = props;
        if (props && typeof props === "object") {
          nextProps = { ...props };
          for (const key of ["title", "placeholder", "aria-label", "alt"]) {
            const value = nextProps[key];
            if (typeof value === "string" && i18n.getLocale() !== "zh")
              nextProps[key] = translateText(value);
          }
        }
        return baseH(type, nextProps, ...children.map((child) => translateChild(child, type)));
      };
      function ensureStyles() {
        if (document.getElementById("dsh-env-style")) return () => {};
        const style = document.createElement("style");
        style.id = "dsh-env-style";
        style.textContent = CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }
      const api = createApiClient();
      const { request, subscribeChanges } = api;
      const conflictListeners = /* @__PURE__ */ new Set();
      /** Topmost modal owns Escape and Tab; nested confirmations must not close their parent. */
      const modalStack = [];
      /**
       * Every component calls through this seam, so a conflict raised by a modal
       * reaches the same global resolver as one raised by a page action.
       */
      async function callTool(name, args, options) {
        try {
          return await api.callTool(name, args, options);
        } catch (reason) {
          const fields = conflictFields(reason);
          if (fields.length > 0) for (const listener of conflictListeners) listener(fields, reason);
          throw reason;
        }
      }
      function subscribeConfigConflict(listener) {
        conflictListeners.add(listener);
        return () => {
          conflictListeners.delete(listener);
        };
      }
      function icon(name, size) {
        const common = {
          className: "dsh-env-icon",
          viewBox: "0 0 24 24",
          width: size || 16,
          height: size || 16,
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.7,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        };
        if (name === "refresh")
          return h(
            "svg",
            common,
            h("path", { d: "M20 11a8 8 0 1 0-2.3 6.3" }),
            h("path", { d: "M20 5v6h-6" }),
          );
        if (name === "plus") return h("svg", common, h("path", { d: "M12 5v14M5 12h14" }));
        if (name === "terminal")
          return h(
            "svg",
            common,
            h("rect", {
              x: 3,
              y: 4,
              width: 18,
              height: 16,
              rx: 2,
            }),
            h("path", { d: "m7 9 3 3-3 3M13 15h4" }),
          );
        if (name === "layers")
          return h(
            "svg",
            common,
            h("path", { d: "m12 3 9 5-9 5-9-5 9-5Z" }),
            h("path", { d: "m3 12 9 5 9-5M3 16l9 5 9-5" }),
          );
        if (name === "clock")
          return h(
            "svg",
            common,
            h("circle", {
              cx: 12,
              cy: 12,
              r: 9,
            }),
            h("path", { d: "M12 7v5l3 2" }),
          );
        if (name === "external")
          return h(
            "svg",
            common,
            h("path", { d: "M14 4h6v6" }),
            h("path", { d: "M20 4 10 14" }),
            h("path", { d: "M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5" }),
          );
        if (name === "message")
          return h(
            "svg",
            common,
            h("path", { d: "M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" }),
            h("path", { d: "M8 9h8M8 13h5" }),
          );
        if (name === "alert")
          return h(
            "svg",
            common,
            h("path", {
              d: "M10.3 3.9 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
            }),
            h("path", { d: "M12 9v4M12 17h.01" }),
          );
        if (name === "box")
          return h(
            "svg",
            common,
            h("path", { d: "m21 8-9-5-9 5 9 5 9-5Z" }),
            h("path", { d: "M3 8v8l9 5 9-5V8M12 13v8" }),
          );
        if (name === "trash")
          return h(
            "svg",
            common,
            h("path", { d: "M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" }),
          );
        if (name === "x") return h("svg", common, h("path", { d: "M6 6l12 12M18 6 6 18" }));
        if (name === "search")
          return h(
            "svg",
            common,
            h("circle", {
              cx: 11,
              cy: 11,
              r: 7,
            }),
            h("path", { d: "m20 20-3.5-3.5" }),
          );
        if (name === "copy")
          return h(
            "svg",
            common,
            h("rect", {
              x: 9,
              y: 9,
              width: 11,
              height: 11,
              rx: 2,
            }),
            h("path", { d: "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" }),
          );
        if (name === "chevron") return h("svg", common, h("path", { d: "m9 18 6-6-6-6" }));
        if (name === "upload")
          return h(
            "svg",
            common,
            h("path", { d: "M12 16V4M8 8l4-4 4 4" }),
            h("path", { d: "M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" }),
          );
        if (name === "download")
          return h(
            "svg",
            common,
            h("path", { d: "M12 4v12M8 12l4 4 4-4" }),
            h("path", { d: "M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" }),
          );
        if (name === "lock")
          return h(
            "svg",
            common,
            h("rect", {
              x: 4,
              y: 10,
              width: 16,
              height: 11,
              rx: 2,
            }),
            h("path", { d: "M8 10V7a4 4 0 0 1 8 0v3" }),
          );
        if (name === "eye")
          return h(
            "svg",
            common,
            h("path", { d: "M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" }),
            h("circle", {
              cx: 12,
              cy: 12,
              r: 3,
            }),
          );
        if (name === "wrench")
          return h(
            "svg",
            common,
            h("path", { d: "M14 6a4 4 0 0 1 5 5l-8 8-3-3 8-8" }),
            h("path", { d: "M7 4 4 7l3 3 3-3z" }),
          );
        if (name === "history")
          return h(
            "svg",
            common,
            h("path", { d: "M3 12a9 9 0 1 0 3-6.7" }),
            h("path", { d: "M3 4v5h5M12 8v4l3 2" }),
          );
        return h(
          "svg",
          common,
          h("circle", {
            cx: 12,
            cy: 12,
            r: 9,
          }),
        );
      }
      function badge(text, className) {
        return h("span", { className: "dsh-env-badge " + (className || "") }, text);
      }
      function scopeLabelOf(id) {
        const kind = String(id).split(":")[0] ?? "";
        const key = `scope.${kind}`;
        const label = t(key);
        if (kind === "project" && String(id).startsWith("project:"))
          return `${label === key ? "Project" : label} · ${String(id).slice(8)}`;
        return label === key ? id : label;
      }
      function Modal({ title, onClose, children, footer, wide, dismissible }) {
        const panel = React.useRef(null);
        const onCloseRef = React.useRef(onClose);
        onCloseRef.current = onClose;
        const dismissibleRef = React.useRef(true);
        dismissibleRef.current = dismissible !== false;
        useEffect(() => {
          const previous = document.activeElement;
          const token = Symbol("dsh-env-modal");
          modalStack.push(token);
          const current = document.activeElement;
          if (!panel.current?.contains(current) || current === panel.current)
            panel.current?.focus();
          const focusables = () => {
            const root = panel.current;
            if (!root) return [];
            return Array.from(
              root.querySelectorAll(
                'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
              ),
            ).filter((item) => !item.hasAttribute("hidden") && item.getClientRects().length > 0);
          };
          const handler = (event) => {
            if (event.defaultPrevented) return;
            if (modalStack[modalStack.length - 1] !== token) return;
            if (event.key === "Escape") {
              event.stopPropagation();
              if (!dismissibleRef.current) {
                event.preventDefault();
                return;
              }
              onCloseRef.current();
              return;
            }
            if (event.key !== "Tab") return;
            const list = focusables();
            if (list.length === 0) {
              event.preventDefault();
              panel.current?.focus();
              return;
            }
            const first = list[0];
            const last = list[list.length - 1];
            const activeElement = document.activeElement;
            if (event.shiftKey) {
              if (
                activeElement === first ||
                activeElement === panel.current ||
                !panel.current?.contains(activeElement)
              ) {
                event.preventDefault();
                last.focus();
              }
            } else if (activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          };
          window.addEventListener("keydown", handler);
          return () => {
            window.removeEventListener("keydown", handler);
            const index = modalStack.lastIndexOf(token);
            if (index >= 0) modalStack.splice(index, 1);
            if (previous instanceof HTMLElement) previous.focus();
          };
        }, []);
        const requestClose = () => {
          if (dismissibleRef.current) onCloseRef.current();
        };
        return h(
          "div",
          {
            className: "dsh-env-overlay",
            onMouseDown: (event) => {
              if (event.target === event.currentTarget) requestClose();
            },
          },
          h(
            "div",
            {
              className: "dsh-env-modal",
              role: "dialog",
              "aria-modal": "true",
              "aria-label": title,
              tabIndex: -1,
              ref: panel,
              style: wide ? { width: "760px" } : void 0,
            },
            h(
              "div",
              { className: "dsh-env-modal-head" },
              h("div", { className: "dsh-env-modal-title" }, title),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  onClick: requestClose,
                  disabled: dismissible === false,
                  "aria-label": t("common.close"),
                  title: t("common.close"),
                },
                icon("x"),
              ),
            ),
            h("div", { className: "dsh-env-modal-body" }, children),
            footer ? h("div", { className: "dsh-env-modal-foot" }, footer) : null,
          ),
        );
      }
      function ConfirmModal({ title, message, confirmLabel, danger, onClose, onConfirm }) {
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const busyRef = React.useRef(false);
        const run = async () => {
          if (busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          setError("");
          try {
            await onConfirm();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        };
        return h(
          Modal,
          {
            title,
            onClose,
            dismissible: !busy,
            footer: h(
              React.Fragment,
              null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: onClose,
                  disabled: busy,
                },
                "取消",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn " + (danger ? "danger" : "primary"),
                  onClick: run,
                  disabled: busy,
                },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                confirmLabel || "确认",
              ),
            ),
          },
          h("div", { style: { lineHeight: 1.7 } }, message),
          error
            ? h(
                "div",
                {
                  className: "dsh-env-banner",
                  style: { marginTop: "10px" },
                },
                error,
              )
            : null,
        );
      }
      function Toast({ toast }) {
        if (!toast) return null;
        return h(
          "div",
          {
            className: "dsh-env-toast" + (toast.kind === "error" ? " error" : ""),
            role: toast.kind === "error" ? "alert" : "status",
            "aria-live": toast.kind === "error" ? "assertive" : "polite",
          },
          toast.text,
        );
      }
      function formatTime(value) {
        if (!value) return "—";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleString("zh-CN", { hour12: false });
      }
      function downloadText(filename, text) {
        const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1e3);
      }
      return {
        React,
        h,
        useCallback,
        useEffect,
        useMemo,
        useState,
        request,
        callTool,
        subscribeChanges,
        subscribeConfigConflict,
        ensureStyles,
        icon,
        badge,
        scopeLabelOf,
        t,
        getLocale: i18n.getLocale,
        setLocale: i18n.setLocale,
        toggleLocale: i18n.toggle,
        subscribeLocale: locale?.subscribe,
        Modal,
        ConfirmModal,
        Toast,
        formatTime,
        downloadText,
        PANEL_ID,
        ACCENT,
      };
    }
    // src/client/main.ts
    /** Translate through the host locale when available, keeping the local store as a fallback. */
    function hostLocaleOf(ctx, effect) {
      const locale = ctx.locale;
      if (!locale?.bind || !locale.getSnapshot) return {};
      let dispose;
      const register = () => {
        try {
          dispose = locale.register?.("dsh.env", {
            zh: MESSAGES.zh,
            en: MESSAGES.en,
          });
        } catch {}
      };
      if (effect)
        effect(() => {
          register();
          return () => dispose?.();
        }, "dsh-env-client: locale dictionaries");
      else register();
      const t = locale.bind("dsh.env");
      const getLocale = () => normalizeLocale(locale.getSnapshot?.().active);
      const setLocale = (next) => {
        locale.setLocale?.(next);
        return next;
      };
      return {
        ui: {
          t,
          getLocale,
          setLocale,
          toggle: () => setLocale(getLocale() === "zh" ? "en" : "zh"),
          subscribe: locale.subscribe ? (fn) => locale.subscribe(fn) : void 0,
        },
        dispose: effect ? void 0 : dispose,
      };
    }
    function createClient(React) {
      function apply(ctx) {
        const effect = typeof ctx.effect === "function" ? ctx.effect : void 0;
        const host = hostLocaleOf(ctx, effect);
        const ui = createUi(React, host.ui);
        const { h, ensureStyles, icon, PANEL_ID } = ui;
        const App = createApp(ui, {
          Toast: ui.Toast,
          ConfirmModal: ui.ConfirmModal,
          ...createEditModal(ui),
          ...createPlanModal(ui),
          ...createProjectModal(ui),
          ...createProjectActivateModal(ui),
          ...createPathPanel(ui),
          ...createVariablesModals(ui),
          ...createVersionsModal(ui),
          ...createRuntimeEditor(ui),
          ...createRuntimeSources(ui),
          ...createRuntimeImport(ui),
          ...createRuntimeLockfile(ui),
          ...createRuntimeActions(ui),
          ...createMachineModeBar(ui),
          ...createFeedbackModal(ui),
          OverviewPage: createOverviewPage(ui),
          VariablesPage: createVariablesPage(ui),
          RuntimePage: createRuntimePage(ui),
          SnapshotsPage: createSnapshotsPage(ui),
          DiagnosticsPage: createDiagnosticsPage(ui),
          AuditPage: createAuditPage(ui),
          TerminalPage: createTerminalPage(ui),
        });
        let disposeStyle;
        if (effect)
          effect(() => {
            disposeStyle = ensureStyles();
            return () => disposeStyle?.();
          }, "dsh-env-client: styles");
        else disposeStyle = ensureStyles();
        const disposers = [];
        const renderIcon = (props) => {
          const size = props && props.size ? props.size : 18;
          return h(
            "span",
            {
              style: {
                width: size,
                height: size,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              },
            },
            icon("terminal", size - 2),
          );
        };
        const sidebar = ctx.slots.inject("sidebar.panellist", () => {
          const dispose = ctx.slots.register(
            {
              name: "sidebar.panellist",
              id: PANEL_ID,
              label: () => ui.t("app.title"),
              order: 64,
            },
            renderIcon,
          );
          disposers.push(dispose);
        });
        const toolview = registerEnvOsToolview(ctx.slots, ui, disposers);
        const main = ctx.slots.inject("main", () => {
          const dispose = ctx.slots.register(
            {
              name: "main",
              key: PANEL_ID,
            },
            () => h(App),
          );
          disposers.push(dispose);
        });
        return () => {
          try {
            toolview?.();
            sidebar?.();
            main?.();
          } finally {
            for (const dispose of disposers) dispose();
            host.dispose?.();
            if (!effect) disposeStyle?.();
          }
        };
      }
      return {
        inject: ["slots", "layout", "locale"],
        apply,
      };
    }
    exports.createClient = createClient;
    exports.hostLocaleOf = hostLocaleOf;
    return exports;
  })({});

  window.__ModuleLoader__.load({
    id: "dsh-env-client",
    factory(require) {
      const React = require("react");
      return __DSH_ENV_CLIENT_BUNDLE__.createClient(React);
    },
  });
})();
