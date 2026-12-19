import type * as ReactNS from "react";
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
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => setFilter(event.target.value),
          onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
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
          { className: "dsh-env-btn", onClick: () => void load(true), disabled: loading },
          loading ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 13),
          t("os.refresh"),
        ),
        h(
          "button",
          { className: "dsh-env-btn", onClick: () => void reveal(), disabled: loading },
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
            { className: "dsh-env-muted", style: { margin: "0 0 6px" }, title: scanText },
            scanText,
          )
        : null,
      safety
        ? h(
            "div",
            {
              className: "dsh-env-banner dsh-env-banner-row",
              "data-testid": "os-safety",
              style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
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
                    .map((item: AnyRecord) => `${item.code}: ${item.detail}`)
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
                    title: snapshotTitle || undefined,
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
      snapshotsOpen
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
              { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
              h(
                "span",
                { className: "dsh-env-muted", style: { flex: "1" } },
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
                    void loadSnapshots();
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
                  { className: "dsh-env-muted", "data-testid": "os-snapshot-warnings" },
                  t("os.snapshots.warnings", {
                    detail: snapshotWarnings.slice(0, 4).join("; "),
                  }),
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
                preview?.changes && typeof preview.changes === "object"
                  ? (preview.changes as AnyRecord)
                  : {};
              const previewSetKeys: string[] = Array.isArray(previewChanges.set)
                ? previewChanges.set.map(String)
                : [];
              const previewUnsetKeys: string[] = Array.isArray(previewChanges.unset)
                ? previewChanges.unset.map(String)
                : [];
              const previewSet = previewSetKeys.length;
              const previewUnset = previewUnsetKeys.length;
              const previewKeyText = (keys: string[]): string => {
                const shown = keys.slice(0, 8).join(", ");
                return keys.length > 8
                  ? t("os.snapshots.moreKeys", { keys: shown, count: keys.length - 8 })
                  : shown;
              };
              const previewSkipped = Array.isArray(preview?.skippedRedacted)
                ? preview.skippedRedacted.length
                : 0;
              const previewWarnings: string[] = Array.isArray(preview?.warnings)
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
                  style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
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
        : null,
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
      rows.length === 0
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
                  { className: "dsh-env-muted", style: { marginTop: "6px" } },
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
                style: { maxHeight: `${viewport}px`, overflow: "auto" },
                onScroll: (event: React.UIEvent<HTMLDivElement>) =>
                  setScroll(event.currentTarget.scrollTop),
              },
              h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  { style: { position: "sticky", top: 0, zIndex: 2 } },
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
                          (row.os?.domains || []).map((id: string) =>
                            h(
                              "span",
                              { key: id, className: "dsh-env-badge path" },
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
            ),
      h("div", { className: "dsh-env-muted", style: { marginTop: "8px" } }, t("os.footnote")),
    );
  };
}
