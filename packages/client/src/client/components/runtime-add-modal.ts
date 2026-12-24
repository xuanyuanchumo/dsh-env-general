// R43: standalone modal factory split from runtime-editor.ts.
import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createRuntimeAddModal(ui: Ui) {
  const { React, h, useState, callTool, Modal } = ui;
  function RuntimeAddModal(props: AnyProps) {
    const { initial, onClose, onDone } = props;
    const [form, setForm] = useState<AnyRecord>(() => ({
      runtimeId: initial?.id || "",
      displayName: initial?.displayName || "",
      envKey: initial?.envKey || "",
      root: initial?.root || "",
      installRoots: (initial?.installRoots || []).join("\n"),
      exe: initial?.exe || "",
      binSubdir: initial?.binSubdir ?? "bin",
      adapter: initial?.adapter || "",
      versionArgs: (initial?.versionArgs || ["--version"]).join(", "),
      env: (initial?.env || []).map((row: AnyRecord) => `${row.key}=${row.value}`).join("\n"),
      pathTemplate: initial?.pathTemplate || "",
      pathSegments: (initial?.pathSegments || []).join("\n"),
      pathPriority: initial?.pathPriority ?? 0,
      launchers: (initial?.launchers || [])
        .map((row: AnyRecord) => `${row.name}=${row.script}`)
        .join("\n"),
      probeHidden: initial?.probeHidden !== false,
      probeUnknown: initial?.probeUnknown === true,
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
        const env = String(form.env)
          .split(/\n+/u)
          .map((row: string) => row.trim())
          .filter(Boolean)
          .map((row: string) => {
            const index = row.indexOf("=");
            if (index <= 0) throw new Error(`附加环境变量格式应为 KEY=VALUE：${row}`);
            return { key: row.slice(0, index).trim(), value: row.slice(index + 1).trim() };
          });
        const pathPriority = Number(String(form.pathPriority || "0").trim());
        if (!Number.isInteger(pathPriority) || pathPriority < 0) {
          throw new Error("PATH 优先级必须是非负整数");
        }
        const launchers = String(form.launchers)
          .split(/\n+/u)
          .map((row: string) => row.trim())
          .filter(Boolean)
          .map((row: string) => {
            const index = row.indexOf("=");
            if (index <= 0) throw new Error(`命令入口格式应为 名称=脚本：${row}`);
            return { name: row.slice(0, index).trim(), script: row.slice(index + 1).trim() };
          });
        await callTool("runtime_add", {
          runtimeId: form.runtimeId.trim(),
          displayName: form.displayName.trim(),
          envKey: form.envKey.trim(),
          root: form.root.trim(),
          installRoots: String(form.installRoots)
            .split(/\n+/u)
            .map((row: string) => row.trim())
            .filter(Boolean),
          exe: form.exe.trim(),
          binSubdir: form.binSubdir.trim(),
          adapter: form.adapter.trim() || undefined,
          versionArgs: form.versionArgs
            .split(/[\n,]+/u)
            .map((row: AnyRecord) => row.trim())
            .filter(Boolean),
          env,
          pathTemplate: form.pathTemplate.trim() || undefined,
          pathSegments: form.pathSegments
            .split(/[\n,]+/u)
            .map((row: AnyRecord) => row.trim())
            .filter(Boolean),
          pathPriority,
          launchers,
          probeHidden: form.probeHidden,
          probeUnknown: form.probeUnknown,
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
        dismissible: !busy,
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
      h("div", { className: "dsh-env-customize-label", style: { marginTop: "10px" } }, "基础信息"),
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
        h("label", null, "附加安装根（每行一个）"),
        h("textarea", {
          ...field("installRoots"),
          rows: 2,
          placeholder: "D:\\Vendor\\SDK\n/opt/sdk",
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "附加环境变量（每行 KEY=VALUE）"),
        h("textarea", {
          ...field("env"),
          rows: 2,
          placeholder: "SDK_ROOT={home}\nSDK_MODE={version}",
        }),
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
        h(
          "select",
          { ...field("adapter") },
          Array.from(
            new Set([
              "",
              "auto",
              "native",
              "nvm",
              "fnm",
              "volta",
              "sdkman",
              "pyenv",
              "pyenv-win",
              "gvm",
              "rustup",
              form.adapter || "",
            ]),
          ).map((value) =>
            h(
              "option",
              { key: value || "default", value },
              value === "" ? "跟随默认（auto）" : value,
            ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-muted" },
          "自定义族通常使用 native 内置下载；已接入外部管理器的族可选择对应适配器。",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "版本参数"),
        h("input", { ...field("versionArgs"), placeholder: "--version" }),
      ),
      h(
        "div",
        { className: "dsh-env-customize-label", style: { marginTop: "12px" } },
        "PATH 与命令",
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
        "div",
        { className: "dsh-env-field" },
        h("label", null, "PATH 优先级（可选）"),
        h("input", {
          ...field("pathPriority"),
          type: "number",
          min: 0,
          placeholder: "0；包管理器可设 100 以排在 Node 前面",
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "命令入口（每行 名称=脚本，可选）"),
        h("textarea", {
          ...field("launchers"),
          rows: 2,
          placeholder: "npm=bin/npm-cli.js\nnpx=bin/npx-cli.js",
        }),
      ),
      h("div", { className: "dsh-env-customize-label", style: { marginTop: "12px" } }, "探测选项"),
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
      h(
        "label",
        { className: "dsh-env-check" },
        h("input", {
          type: "checkbox",
          checked: form.probeUnknown,
          onChange: (event: any) =>
            setForm((current: any) => ({ ...current, probeUnknown: event.target.checked })),
        }),
        "目录名不是完整 semver 时探测可执行文件（较慢）",
      ),
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }
  return RuntimeAddModal;
}
