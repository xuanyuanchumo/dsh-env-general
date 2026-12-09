import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createRuntimeEditor(ui: Ui) {
  const { React, h, useState, callTool, Modal } = ui;

  function RuntimeSelectModal(props: AnyProps) {
    const { runtimes, onClose, onDone } = props;
    const [checked, setChecked] = useState(
      () =>
        new Set(
          (runtimes || [])
            .filter((row: AnyRecord) => row.selected !== false)
            .map((row: AnyRecord) => row.id),
        ),
    );
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const toggle = (id: string) => {
      setChecked((current: any) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };
    const submit = async () => {
      setBusy(true);
      setError("");
      try {
        const result = await callTool("runtime_select", {
          runtimeIds: (runtimes || [])
            .map((row: AnyRecord) => row.id)
            .filter((id: string) => checked.has(id)),
        });
        onDone(`已选择 ${(result?.selected || []).length} 个运行环境`);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    return h(
      Modal,
      {
        title: "自选运行环境",
        onClose,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: submit, disabled: busy },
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
      (runtimes || []).map((row: AnyRecord) =>
        h(
          "label",
          {
            className: "dsh-env-field",
            key: row.id,
            style: { flexDirection: "row", gap: "8px" },
          },
          h("input", {
            type: "checkbox",
            checked: checked.has(row.id),
            onChange: () => toggle(row.id),
          }),
          h(
            "span",
            null,
            `${row.displayName || row.id} · ${row.adapter || "native"} · ${
              (row.installed || []).length ? `${row.installed.length} 个已安装` : "尚未安装"
            }`,
          ),
        ),
      ),
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }

  function RuntimeAddModal(props: AnyProps) {
    const { initial, onClose, onDone } = props;
    const [form, setForm] = useState<AnyRecord>(() => ({
      runtimeId: initial?.id || "",
      displayName: initial?.displayName || "",
      envKey: initial?.envKey || "",
      root: initial?.root || "",
      exe: initial?.exe || "",
      binSubdir: initial?.binSubdir ?? "bin",
      adapter: initial?.adapter || "",
      versionArgs: (initial?.versionArgs || ["--version"]).join("\n"),
      pathTemplate: initial?.pathTemplate || "",
      pathSegments: (initial?.pathSegments || []).join("\n"),
      probeHidden: initial?.probeHidden !== false,
    }));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const field = (key: string) => ({
      className: "dsh-env-input",
      value: form[key],
      onChange: (event: any) =>
        setForm((current: any) => ({ ...current, [key]: event.target.value })),
    });
    const submit = async () => {
      const required = ["runtimeId", "displayName", "envKey", "root", "exe"];
      if (required.some((key: string) => !String(form[key]).trim())) {
        setError("运行时 id、显示名、home 变量、根目录与可执行文件都不能为空");
        return;
      }
      setBusy(true);
      setError("");
      try {
        await callTool("runtime_add", {
          runtimeId: form.runtimeId.trim(),
          displayName: form.displayName.trim(),
          envKey: form.envKey.trim(),
          root: form.root.trim(),
          exe: form.exe.trim(),
          binSubdir: form.binSubdir.trim(),
          adapter: form.adapter.trim() || undefined,
          versionArgs: form.versionArgs
            .split(/[\n,]+/u)
            .map((row: AnyRecord) => row.trim())
            .filter(Boolean),
          pathTemplate: form.pathTemplate.trim() || undefined,
          pathSegments: form.pathSegments
            .split(/[\n,]+/u)
            .map((row: AnyRecord) => row.trim())
            .filter(Boolean),
          probeHidden: form.probeHidden,
          sources: initial
            ? (initial.sources || [])
                .filter((row: AnyRecord) => row.builtin)
                .map(({ id, kind, url, format }: AnyRecord) => ({ id, kind, url, format }))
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
        wide: true,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: submit, disabled: busy },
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
        { className: "dsh-env-field" },
        h("label", null, "运行时 id"),
        h("input", {
          ...field("runtimeId"),
          placeholder: initial ? undefined : "例如 my-sdk",
          disabled: Boolean(initial),
          readOnly: Boolean(initial),
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "显示名"),
        h("input", { ...field("displayName"), placeholder: "例如 My SDK" }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "Home 变量"),
        h("input", { ...field("envKey"), placeholder: "MY_SDK_HOME" }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "安装根目录"),
        h("input", { ...field("root"), placeholder: "D:\\SDK 或 ~/sdk" }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "可执行文件（相对版本根）"),
        h("input", { ...field("exe"), placeholder: "bin\\mytool.exe" }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "可执行子目录"),
        h("input", { ...field("binSubdir"), placeholder: "bin；根目录直接放可执行文件时留空" }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "适配器（可选）"),
        h("input", { ...field("adapter"), placeholder: "native / nvm / pyenv / rustup" }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "版本参数"),
        h("input", { ...field("versionArgs"), placeholder: "--version" }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "PATH 模板（可选）"),
        h("input", { ...field("pathTemplate"), placeholder: "{env}/{bin}" }),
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
        "label",
        { className: "dsh-env-check" },
        h("input", {
          type: "checkbox",
          checked: form.probeHidden,
          onChange: (event: any) =>
            setForm((current: any) => ({ ...current, probeHidden: event.target.checked })),
        }),
        "探测版本时隐藏控制台窗口",
      ),
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }

  return { RuntimeSelectModal, RuntimeAddModal };
}
