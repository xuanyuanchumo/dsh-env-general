// R43: runtime sources table renderer split from runtime-sources.ts.
import type { AnyRecord, Ui } from "../types.js";
import { signatureKeyCount } from "./runtime-signature-fields.js";

export interface SourcesTableProps {
  h: Ui["h"];
  badge: Ui["badge"];
  rows: AnyRecord[];
  probes: AnyRecord;
  locked: boolean;
  pendingRemove: string;
  setPendingRemove: (id: string) => void;
  test: (sourceId?: string) => void;
  edit: (row: AnyRecord) => void;
  remove: (sourceId: string) => void;
}

export function renderSourcesTable(props: SourcesTableProps) {
  const { h, badge, rows, probes, locked, pendingRemove, setPendingRemove, test, edit, remove } =
    props;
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
          rows.map((row: AnyRecord) =>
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
                      { style: { display: "flex", gap: "4px", flexWrap: "wrap" } },
                      row.signature
                        ? h(
                            "span",
                            {
                              key: "archive",
                              className: "dsh-env-badge path",
                              title: row.signature.url,
                            },
                            `归档 ${row.signature.algorithm || "signed"}${
                              signatureKeyCount(row.signature) > 1
                                ? ` ×${signatureKeyCount(row.signature)}`
                                : ""
                            }`,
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
                            `索引${
                              row.indexSignature.format === "manifest" ? "清单" : ""
                            } ${row.indexSignature.algorithm || "signed"}${
                              signatureKeyCount(row.indexSignature) > 1
                                ? ` ×${signatureKeyCount(row.indexSignature)}`
                                : ""
                            }`,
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
                          `${probes[row.id].count} 条${
                            probes[row.id].latencyMs !== undefined
                              ? ` · ${Math.round(probes[row.id].latencyMs)} ms`
                              : ""
                          }`,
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
                              `最近探测 ${new Date(row.health.at).toLocaleString()}${
                                row.health.latencyMs !== undefined
                                  ? ` · ${Math.round(row.health.latencyMs)} ms`
                                  : ""
                              }`,
                          },
                          `${
                            row.health.ok
                              ? `正常${
                                  row.health.latencyMs !== undefined
                                    ? ` · ${Math.round(row.health.latencyMs)} ms`
                                    : ""
                                }`
                              : row.health.stale
                                ? "缓存"
                                : "失败"
                          }`,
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
                      { style: { display: "flex", gap: "4px", flexWrap: "wrap" } },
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
