import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";
import { jobOutcomeError, waitForJob } from "../runtime-jobs.js";
import { isUiPathWithin } from "../runtime-paths.js";

const PAGE_SIZE = 120;

export function createVersionsModal(ui: Ui) {
  const { React, h, useCallback, useEffect, useState, callTool, icon, badge, Modal, ConfirmModal } =
    ui;

  function VersionsModal(props: AnyProps) {
    const { runtimeId, locked, focusVersion, onClose, onChanged } = props;
    const [data, setData] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [pendingRemove, setPendingRemove] = useState<any>(null);
    const [installing, setInstalling] = useState("");
    const [prerelease, setPrerelease] = useState(false);
    const [notice, setNotice] = useState("");
    const [versionFilter, setVersionFilter] = useState(focusVersion || "");
    const [onlyInstalled, setOnlyInstalled] = useState(false);
    const [onlyLts, setOnlyLts] = useState(false);
    const [pageLimit, setPageLimit] = useState(PAGE_SIZE);
    const [job, setJob] = useState<any>(null);
    const mounted = React.useRef(true);
    const activeLoad = React.useRef<AbortController | null>(null);
    const activeJob = React.useRef<AbortController | null>(null);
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
      async (includePrerelease: boolean) => {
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
    const remove = async (version: string) => {
      setBusy(true);
      setError("");
      try {
        const row = allVersions.find((item: AnyRecord) => item.version === version);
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
    const install = async (version: string, sourceId?: string) => {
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
        setJob({ id: started.jobId, status: "running", progress: "已排队" });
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
        } else if (last?.status === "failed") {
          setError(jobOutcomeError(last, "安装失败"));
        } else if (last?.status === "killed") {
          setNotice("安装已取消");
        } else if (last?.status === "interrupted") {
          setError("上次安装被宿主重启中断，请重试");
        } else {
          setError("安装仍在后台运行，可稍后刷新或取消");
        }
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
        setJob(result.job || { ...job, status: "killed" });
        setNotice("已请求取消安装");
      } catch (reason) {
        setError(errorText(reason));
      }
    };
    const versionQuery = versionFilter.trim().toLowerCase();
    const baseVersions = allVersions.filter(
      (row: AnyRecord) =>
        (!onlyInstalled || row.installed === true) && (!onlyLts || Boolean(row.lts)),
    );
    const versions = baseVersions.filter(
      (row: AnyRecord) =>
        !versionQuery || `${row.version} ${row.display || ""}`.toLowerCase().includes(versionQuery),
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
            { className: "dsh-env-btn", onClick: onClose, disabled: busy || Boolean(installing) },
            "关闭",
          ),
        },
        h(
          "div",
          { className: "dsh-env-toolbar" },
          h(
            "span",
            { className: "dsh-env-muted" },
            `${allVersions.filter((row: AnyRecord) => row.installed).length} 已安装 · ${
              filtering
                ? `${versions.length}/${allVersions.length} 可见`
                : `${allVersions.length} 可用`
            }`,
          ),
          locked ? badge(`锁定 ${locked}`, "lock") : null,
          h("span", { style: { flex: 1 } }),
          h("input", {
            className: "dsh-env-input",
            style: { maxWidth: "170px" },
            value: versionFilter,
            placeholder: "筛选版本号",
            "aria-label": "筛选版本号",
            onChange: (event: any) => setVersionFilter(event.target.value),
            onKeyDown: (event: any) => {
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
              onChange: (event: any) => setOnlyInstalled(event.target.checked),
            }),
            "仅已安装",
          ),
          h(
            "label",
            { className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: onlyLts,
              onChange: (event: any) => setOnlyLts(event.target.checked),
            }),
            "仅 LTS",
          ),
          h(
            "label",
            { className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: prerelease,
              onChange: (event: any) => setPrerelease(event.target.checked),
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
              { className: "dsh-env-install-target", style: { marginBottom: "10px" } },
              data.adapter === "native"
                ? h(
                    "div",
                    null,
                    "内置安装根：",
                    h(
                      "code",
                      { className: "dsh-env-code", title: data.nativeRoot || data.root || "" },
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
                        { className: "dsh-env-code", title: data.adapterRoot || data.root || "" },
                        data.adapterRoot || data.root || "—",
                      ),
                    ),
                    h(
                      "div",
                      null,
                      "内置下载/回退根：",
                      h(
                        "code",
                        { className: "dsh-env-code", title: data.nativeRoot || "" },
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
              { className: "dsh-env-banner info", style: { marginBottom: "10px" } },
              h("span", { className: "dsh-env-spin" }),
              data ? "正在刷新版本索引…" : "正在读取版本索引…",
            )
          : null,
        error
          ? h(
              "div",
              { className: "dsh-env-banner dsh-env-banner-row", style: { marginBottom: "10px" } },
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
              { className: "dsh-env-banner", style: { marginBottom: "10px" } },
              "版本索引提示：",
              data.warning,
            )
          : null,
        notice
          ? h("div", { className: "dsh-env-banner info", style: { marginBottom: "10px" } }, notice)
          : null,
        job
          ? h(
              "div",
              { className: "dsh-env-banner info", style: { marginBottom: "10px" } },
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
        allVersions.length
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
                            style: { maxWidth: "260px", wordBreak: "break-all" },
                          },
                          row.path || "—",
                          row.external
                            ? h("span", { style: { marginLeft: "5px" } }, badge("外部安装", "path"))
                            : data?.adapter !== "native" &&
                                data?.nativeRoot &&
                                row.path &&
                                isUiPathWithin(row.path, data.nativeRoot)
                              ? h(
                                  "span",
                                  { style: { marginLeft: "5px" } },
                                  badge("内置回退", "path"),
                                )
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
                          onClick: () => setPageLimit((value) => value + PAGE_SIZE),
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
                data.warning
                  ? "暂时无法获取版本列表，请检查版本源或网络后重试。"
                  : "没有可用版本。",
              )
            : null,
      ),
      pendingRemove
        ? h(ConfirmModal, {
            title: `删除 ${runtimeId} ${pendingRemove}`,
            message: `将删除已安装版本 ${pendingRemove}。${
              allVersions.find((item: AnyRecord) => item.version === pendingRemove)?.external
                ? "这是附加安装根中的外部副本，删除后目录会永久消失；"
                : ""
            }当前激活版本与锁定版本不会被删除；已写入其他作用域 PATH 的引用需要单独切换。`,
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
