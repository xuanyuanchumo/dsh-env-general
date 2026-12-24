import type * as ReactNS from "react";
import { renderOsRows } from "./os-rows-view.js";
import { renderOsSnapshotsPanel } from "./os-snapshots-panel.js";
import { renderOsToolbar } from "./os-toolbar-view.js";
import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { osDomainLabel } from "../os-model.js";
import { errorText } from "../types.js";
import { virtualWindow } from "../virtual.js";

/** Status badge and colour for one plugin-versus-OS row. */
function statusBadge(ui: Ui, status: string): ReactNS.ReactNode {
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
export function createOsPanel(ui: Ui) {
  const { React, h, useState, useEffect, useCallback, icon, badge, t, scopeLabelOf, formatTime } =
    ui;
  const rowHeight = 34;
  const viewport = 360;

  return function OsPanel(props: AnyProps) {
    const { scope, callTool, openPlan, refreshToken } = props;
    const [data, setData] = useState<AnyRecord | null>(null);
    const [loading, setLoading] = useState(false);
    const [importing, setImporting] = useState(false);
    const [error, setError] = useState("");
    const [filter, setFilter] = useState("");
    const [selected, setSelected] = useState<Record<string, true>>({});
    const [scroll, setScroll] = useState(0);
    const [snapshotsOpen, setSnapshotsOpen] = useState(false);
    const [snapshotList, setSnapshotList] = useState<AnyRecord[] | null>(null);
    const [snapshotBusy, setSnapshotBusy] = useState(false);
    const [snapshotError, setSnapshotError] = useState("");
    const [snapshotNotice, setSnapshotNotice] = useState("");
    const [snapshotWarnings, setSnapshotWarnings] = useState<string[]>([]);
    const [snapshotPreview, setSnapshotPreview] = useState<AnyRecord | null>(null);
    const [restoreTarget, setRestoreTarget] = useState("");
    const sequence = React.useRef(0);
    const active = React.useRef<AbortController | null>(null);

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
          if (!controller.signal.aborted && id === sequence.current) {
            setError(errorText(reason));
          }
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
      void load();
      // `refreshToken` changes when a plan applies, so the table reflects the
      // import instead of the snapshot taken when the tab first opened.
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

    const rows: AnyRecord[] = Array.isArray(data?.rows) ? data.rows : [];
    const query = filter.trim().toLowerCase();
    const filtered = rows.filter(
      (row) =>
        !query ||
        String(row.key).toLowerCase().includes(query) ||
        (row.os?.domains || []).join(" ").toLowerCase().includes(query),
    );
    const window = virtualWindow(filtered.length, scroll, rowHeight, viewport);
    const importable = (row: AnyRecord) => row.status === "differs" || row.status === "os-only";
    const chosen = filtered.filter((row) => selected[row.key] && importable(row));
    const summary = data?.summary || {};
    const warnings: string[] = Array.isArray(data?.warnings) ? data.warnings.map(String) : [];
    const scan = data?.scan && typeof data.scan === "object" ? (data.scan as AnyRecord) : null;
    const safety =
      data?.safety && typeof data.safety === "object" ? (data.safety as AnyRecord) : null;
    const safetyRisk = String(safety?.risk ?? "ok");
    const safetyPaths: AnyRecord[] = Array.isArray(safety?.paths)
      ? (safety.paths as AnyRecord[])
      : [];
    const hardening =
      safety?.hardening && typeof safety.hardening === "object"
        ? (safety.hardening as AnyRecord)
        : null;
    const layerNames = [
      "snapshots",
      "snapshotEncryption",
      "snapshotRestore",
      "scopeLock",
      "linkDetection",
      "valueTypeWhitelist",
      "hijackOrder",
    ];
    const layerCount = hardening ? layerNames.filter((name) => hardening[name] === true).length : 0;
    const snapshotRows: AnyRecord[] = Array.isArray(safety?.snapshots)
      ? (safety.snapshots as AnyRecord[])
      : [];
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
          ? t("os.scan.error", { detail: String(scan.error || scan.domains?.[0]?.reason || "") })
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

    const toggle = (key: string) =>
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
      if (next) void loadSnapshots();
    };

    const cancelRestore = () => {
      setRestoreTarget("");
      setSnapshotPreview(null);
      setSnapshotNotice("");
      setSnapshotWarnings([]);
    };

    const runRestore = async (restoreScope: string, revision: number) => {
      const id = `${restoreScope}:${revision}`;
      if (restoreTarget !== id) {
        // First click: ask the backend for a dry-run preview (no OS write).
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
          ? (snapshotPreview.changes as AnyRecord)
          : {};
      const setCount = Array.isArray(previewChanges.set) ? previewChanges.set.length : 0;
      const unsetCount = Array.isArray(previewChanges.unset) ? previewChanges.unset.length : 0;
      if (setCount + unsetCount === 0) return;
      // Second click: apply the previewed plan.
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
        const notes: string[] = Array.isArray(result?.warnings) ? result.warnings.map(String) : [];
        const skipped: string[] = Array.isArray(result?.skippedRedacted)
          ? result.skippedRedacted.map(String)
          : [];
        if (skipped.length > 0) {
          notes.push(t("os.snapshots.skipped", { keys: skipped.join(", ") }));
        }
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
        // The click is the human confirmation; store-level approval still
        // applies to model-initiated reveals.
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
        if (!controller.signal.aborted && id === sequence.current) {
          setError(errorText(reason));
        }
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
        const sensitive = keys.some((key) => /(key|secret|token|password|credential)/i.test(key));
        const plan = await callTool("env_os", {
          action: "import",
          scope,
          keys,
          secret: sensitive,
          dryRun: true,
        });
        openPlan(plan, t("os.importTitle", { count: keys.length, scope: scopeLabelOf(scope) }));
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setImporting(false);
      }
    };

    const domains: AnyRecord[] = Array.isArray(data?.domains) ? data.domains : [];
    const spacer = (height: number, columns: number, key: string) =>
      h(
        "tr",
        { key, "aria-hidden": true },
        h("td", { colSpan: columns, style: { height, padding: 0, border: 0 } }),
      );

    return h(
      React.Fragment,
      null,
      ...renderOsToolbar({
        ui: { h, badge, icon, t },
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
        ui: { h, badge, t, scopeLabelOf, formatTime },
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
        { className: "dsh-env-sourcechain", style: { margin: "4px 0 8px" } },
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
        ui: { h, badge, t },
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
      h("div", { className: "dsh-env-muted", style: { marginTop: "8px" } }, t("os.footnote")),
    );
  };
}
