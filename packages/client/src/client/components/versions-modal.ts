import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";
import { jobOutcomeError, waitForJob } from "../runtime-jobs.js";
import { renderVersionsBody, VERSIONS_PAGE_SIZE } from "./versions-table.js";

const PAGE_SIZE = VERSIONS_PAGE_SIZE;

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
