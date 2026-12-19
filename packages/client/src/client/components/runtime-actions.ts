import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";
import { runtimeUseArgs } from "../runtime-use.js";
import { jobOutcomeError, waitForJob } from "../runtime-jobs.js";

export function createRuntimeActions(ui: Ui) {
  const { React, h, useEffect, useState, callTool, Modal, scopeLabelOf, t } = ui;

  function InstallModal(props: AnyProps) {
    const { runtimeId, row, onClose, onDone } = props;
    const [version, setVersion] = useState("");
    const [options, setOptions] = useState<any[]>([]);
    const [meta, setMeta] = useState<AnyRecord>(() => ({
      adapter: row?.adapter,
      root: row?.root,
      adapterRoot: row?.adapterRoot,
      nativeRoot: row?.nativeRoot,
      nativeInstalled: Array.isArray(row?.nativeInstalled) ? row.nativeInstalled : [],
    }));
    const [loading, setLoading] = useState(false);
    const [warning, setWarning] = useState("");
    const [loadError, setLoadError] = useState("");
    const [reloadKey, setReloadKey] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [job, setJob] = useState<any>(null);
    const listId = `dsh-env-versions-${runtimeId}`;
    const mounted = React.useRef(true);
    const activeJob = React.useRef<AbortController | null>(null);
    const adapter = String(meta.adapter || "");
    const externalMode = Boolean(adapter && adapter !== "native");
    const nativeRoot = String(meta.nativeRoot || "");
    const adapterRoot = String(meta.adapterRoot || (externalMode ? meta.root || "" : ""));
    const nativeInstalled: string[] = Array.isArray(meta.nativeInstalled)
      ? meta.nativeInstalled
      : [];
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
      callTool("runtime_versions", { runtimeId }, { signal: controller.signal })
        .then((data) => {
          if (!alive) return;
          setOptions((data?.versions || []).filter((row: AnyRecord) => !row.installed));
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
    }, [runtimeId, reloadKey]);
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
    const submit = async () => {
      const target = version.trim();
      if (!target) {
        setError("请输入精确版本号");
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
        setJob({ id: started.jobId, status: "running", progress: "已排队" });
        const last = await waitForJob(callTool, started.jobId, controller.signal, (next) => {
          if (mounted.current && !controller.signal.aborted) setJob(next);
        });
        if (!mounted.current || controller.signal.aborted) return;
        if (last?.status === "completed") {
          onDone(last.result || { runtimeId, version: last.result?.version || target });
        } else if (last?.status === "failed") {
          setError(jobOutcomeError(last, "安装失败"));
        } else if (last?.status === "killed") {
          setNotice("安装已取消");
        } else if (last?.status === "interrupted") {
          setError("上次安装被宿主重启中断，请重试");
        } else {
          setError("安装仍在后台运行，请稍后刷新或取消");
        }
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
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: submit, disabled: busy },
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
          placeholder: "例如 24.11.0，可从下拉候选选择",
          list: listId,
          disabled: busy,
          onChange: (event: any) => setVersion(event.target.value),
          autoFocus: true,
        }),
        h(
          "datalist",
          { id: listId },
          options
            .slice(0, 80)
            .map((row: AnyRecord) =>
              h("option", { key: row.version, value: row.version }, row.display || row.version),
            ),
        ),
        options.length
          ? h(
              "div",
              { className: "dsh-env-chips dsh-env-install-candidates" },
              options.slice(0, 12).map((row: AnyRecord) =>
                h(
                  "button",
                  {
                    key: row.version,
                    type: "button",
                    className: "dsh-env-chip" + (version.trim() === row.version ? " active" : ""),
                    disabled: busy,
                    title: row.display || row.version,
                    onClick: () => setVersion(row.version),
                  },
                  row.version,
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
                      { className: "dsh-env-code", title: adapterRoot || row?.root || "" },
                      adapterRoot || "—",
                    ),
                  ),
                  h(
                    "div",
                    null,
                    "内置下载/回退根：",
                    h(
                      "code",
                      { className: "dsh-env-code", title: nativeRoot || "" },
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
                    { className: "dsh-env-code", title: nativeRoot || "" },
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
            { className: "dsh-env-banner info", style: { marginTop: "8px" } },
            h("span", { className: "dsh-env-spin" }),
            "正在读取版本索引…",
          )
        : null,
      loadError
        ? h(
            "div",
            { className: "dsh-env-banner dsh-env-banner-row", style: { marginTop: "8px" } },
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
            { className: "dsh-env-banner", style: { marginTop: "8px" } },
            "版本索引提示：",
            warning,
          )
        : null,
      notice
        ? h("div", { className: "dsh-env-banner info", style: { marginTop: "8px" } }, notice)
        : null,
      job
        ? h(
            "div",
            { className: "dsh-env-banner info", style: { marginTop: "8px" } },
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
            { className: "dsh-env-muted", style: { marginTop: "8px" } },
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
        { className: "dsh-env-muted", style: { marginTop: "8px" } },
        externalMode
          ? "当前由外部管理器接管安装；失败时自动回退内置下载，不会修改管理器全局默认版本。默认只列稳定版本。"
          : "当前使用内置安装方式；不会修改外部管理器全局默认版本。默认只列稳定版本。",
      ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  function UseModal(props: AnyProps) {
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
    const list: string[] = Array.isArray(versions) ? versions : [];
    const builtin: string[] = Array.isArray(builtinVersions) ? builtinVersions : [];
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
        ? t("runtimes.confirm.sys", { envKey: envKey || "HOME", version })
        : scopeKind === "user"
          ? t("runtimes.confirm.user", { envKey: envKey || "HOME", version })
          : t("runtimes.confirm.scope", { scope, envKey: envKey || "HOME", version })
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
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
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
              h("code", { className: "dsh-env-code dsh-env-use-summary-path", title: root }, root),
            )
          : null,
      ),
      list.length > 6
        ? h(
            "div",
            { className: "dsh-env-field", style: { marginTop: "10px" } },
            h("label", null, "筛选版本"),
            h("input", {
              className: "dsh-env-input",
              value: query,
              placeholder: t("runtimes.filterInstalled", { count: list.length }),
              "aria-label": "筛选已安装版本",
              onChange: (event: any) => setQuery(event.target.value),
            }),
          )
        : null,
      h(
        "div",
        { className: "dsh-env-field", style: { marginTop: "10px" } },
        h("label", null, t("runtimes.chooseInstalled", { count: list.length })),
        list.length
          ? h(
              "div",
              { className: "dsh-env-use-options", role: "radiogroup", "aria-label": "已安装版本" },
              shown.length
                ? shown.map((item: string) =>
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
                      h("span", { className: "dsh-env-radio-dot", "aria-hidden": true }),
                      h("span", { className: "dsh-env-use-option-version" }, item),
                      active === item
                        ? h("span", { className: "dsh-env-chip-tag active" }, "当前")
                        : null,
                      builtin.includes(item)
                        ? h("span", { className: "dsh-env-chip-tag" }, "内置")
                        : null,
                      locked === item ? h("span", { className: "dsh-env-chip-tag" }, "锁定") : null,
                    ),
                  )
                : h("div", { className: "dsh-env-muted" }, "没有匹配的版本。"),
            )
          : h("div", { className: "dsh-env-muted" }, "尚未安装任何版本，请先安装。"),
      ),
      targetText
        ? h("div", { className: "dsh-env-banner info", style: { marginTop: "10px" } }, targetText)
        : null,
      locked
        ? h(
            "div",
            { className: "dsh-env-banner", style: { marginTop: "8px" } },
            `该运行时已锁定到 ${locked}；切换到其他版本需要显式覆盖。`,
          )
        : null,
      needsForce
        ? h(
            "label",
            { className: "dsh-env-check", style: { marginTop: "8px" } },
            h("input", {
              type: "checkbox",
              checked: confirm,
              onChange: (event: any) => setConfirm(event.target.checked),
            }),
            "我已确认覆盖版本锁定",
          )
        : null,
      h(
        "div",
        { className: "dsh-env-muted", style: { marginTop: "8px" } },
        "只修改目标作用域的 PATH 与运行时 home，不改管理器默认值。",
      ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  function LockModal(props: AnyProps) {
    const { runtimeId, versions, locked, onClose, onDone } = props;
    const [version, setVersion] = useState(locked || versions[0] || "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const run = async (next: any) => {
      setBusy(true);
      setError("");
      try {
        await callTool("runtime_lock", { runtimeId, version: next });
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
                { className: "dsh-env-btn danger", onClick: () => run(null), disabled: busy },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "解除锁定",
              )
            : null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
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
            onChange: (event: any) => setVersion(event.target.value),
          },
          versions.map((item: string) => h("option", { key: item, value: item }, item)),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-muted" },
        "锁定后 runtime_use 切到其他版本会被拒绝，删除锁定版本也会被拒绝；需要 force 或先解锁。",
      ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  return { InstallModal, UseModal, LockModal };
}
