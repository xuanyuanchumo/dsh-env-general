// R43: versions table and empty states split from versions-modal.ts.
import type { AnyRecord, Ui } from "../types.js";
import { isUiPathWithin } from "../runtime-paths.js";

export const VERSIONS_PAGE_SIZE = 120;

export interface VersionsBodyProps {
  h: Ui["h"];
  React: Ui["React"];
  badge: Ui["badge"];
  data: any;
  allVersions: AnyRecord[];
  versions: AnyRecord[];
  visibleVersions: AnyRecord[];
  pageLimit: number;
  setPageLimit: (updater: (value: number) => number) => void;
  busy: boolean;
  installing: string;
  locked: string;
  setPendingRemove: (version: string) => void;
  install: (version: string) => void;
  clearFilters: () => void;
}

export function renderVersionsBody(props: VersionsBodyProps) {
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
              visibleVersions.map((row: AnyRecord) =>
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
                          badge(typeof row.lts === "string" ? `LTS ${row.lts}` : "LTS", "success"),
                        )
                      : null,
                  ),
                  h("td", null, row.installed ? badge("已安装", "success") : badge("可安装", "")),
                  h(
                    "td",
                    {
                      className: "dsh-env-muted",
                      style: { maxWidth: "260px", wordBreak: "break-all" },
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
                { className: "dsh-env-toolbar", style: { marginTop: "8px" } },
                h(
                  "span",
                  { className: "dsh-env-muted" },
                  `仅显示前 ${pageLimit} 个，共 ${versions.length} 个`,
                ),
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    onClick: () => setPageLimit((value) => value + VERSIONS_PAGE_SIZE),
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
