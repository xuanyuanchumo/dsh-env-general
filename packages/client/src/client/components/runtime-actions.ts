import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";
import { runtimeUseArgs } from "../runtime-use.js";

export function createRuntimeActions(ui: Ui) {
  const { React, h, useEffect, useState, callTool, Modal } = ui;

  function InstallModal(props: AnyProps) {
    const { runtimeId, onClose, onDone } = props;
    const [version, setVersion] = useState("");
    const [options, setOptions] = useState<any[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const listId = `dsh-env-versions-${runtimeId}`;
    useEffect(() => {
      let alive = true;
      callTool("runtime_versions", { runtimeId })
        .then((data) => {
          if (alive) setOptions((data?.versions || []).filter((row: AnyRecord) => !row.installed));
        })
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [runtimeId]);
    const submit = async () => {
      if (!version.trim()) {
        setError("请输入精确版本号");
        return;
      }
      setBusy(true);
      setError("");
      try {
        const result = await callTool("runtime_install", {
          runtimeId,
          version: version.trim(),
        });
        onDone(result);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    return h(
      Modal,
      {
        title: `安装 ${runtimeId}`,
        onClose,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: submit, disabled: busy },
            busy ? h("span", { className: "dsh-env-spin" }) : null,
            "安装",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, `版本（可用 ${options.length} 个远端候选）`),
        h("input", {
          className: "dsh-env-input",
          value: version,
          placeholder: "例如 24.11.0，可从下拉候选选择",
          list: listId,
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
      ),
      h(
        "div",
        { className: "dsh-env-muted" },
        "安装交给 nvm / pyenv / rustup 或官方二进制下载；不会修改管理器全局默认版本。默认只列稳定版本。",
      ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  function UseModal(props: AnyProps) {
    const { runtimeId, versions, scope, locked, initial, onClose, onDone } = props;
    const [version, setVersion] = useState(
      versions.includes(initial) ? initial : versions[0] || "",
    );
    const [confirm, setConfirm] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const needsForce = Boolean(locked) && version !== locked;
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
        { className: "dsh-env-field" },
        h("label", null, `目标作用域：${scope}`),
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
      locked
        ? h(
            "div",
            { className: "dsh-env-banner" },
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
