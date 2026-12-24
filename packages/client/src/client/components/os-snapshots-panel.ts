// R43: OS system snapshot panel split from os-panel.ts.
import type { AnyRecord } from "../types.js";

export interface OsSnapshotsPanelProps {
  ui: {
    h: any;
    badge: any;
    t: any;
    scopeLabelOf: any;
    formatTime: any;
  };
  snapshotsOpen: any;
  snapshotBusy: any;
  snapshotNotice: any;
  setSnapshotNotice: any;
  loadSnapshots: any;
  snapshotError: any;
  snapshotWarnings: any;
  snapshotList: any;
  restoreTarget: any;
  snapshotPreview: any;
  runRestore: any;
  cancelRestore: any;
}

export function renderOsSnapshotsPanel(props: OsSnapshotsPanelProps) {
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
          { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
          h("span", { className: "dsh-env-muted", style: { flex: "1" } }, t("os.snapshots.hint")),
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
        snapshotNotice ? h("div", { "data-testid": "os-snapshot-notice" }, snapshotNotice) : null,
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
        ...(snapshotList || []).map((row: any) => {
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
    : null;
}
