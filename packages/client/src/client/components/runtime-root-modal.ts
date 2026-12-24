// R43: standalone modal factory split from runtime-editor.ts.
import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";
import { translateText } from "../text.js";

export function createRuntimeRootModal(ui: Ui) {
  const { React, h, useState, callTool, Modal, getLocale, t } = ui;
  function RuntimeRootModal(props: AnyProps) {
    const { initial, onClose, onDone, notify, onChanged } = props;
    const currentAdapter = initial.adapter || "native";
    const managers: Record<string, string[]> = {
      node: ["nvm", "fnm", "volta"],
      java: ["sdkman"],
      python: ["pyenv", "pyenv-win"],
      go: ["gvm"],
      rust: ["rustup"],
    };
    const adapterOptions = ["auto", "native", ...(managers[initial.id] || [])];
    if (initial.adapterSetting && !adapterOptions.includes(initial.adapterSetting)) {
      adapterOptions.push(initial.adapterSetting);
    }
    const [adapter, setAdapter] = useState(() => initial.adapterSetting || currentAdapter);
    const [root, setRoot] = useState(
      () =>
        initial.rootOverride ||
        (currentAdapter === "native" ? initial.root || "" : initial.defaultRoot || ""),
    );
    const [envKey, setEnvKey] = useState(() => initial.envKeyOverride || initial.envKey || "");
    const [additionalRoot, setAdditionalRoot] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [extraRoots, setExtraRoots] = useState<string[]>(() =>
      Array.isArray(initial?.extraRoots) ? initial.extraRoots : [],
    );
    const configuredRoots = (
      Array.isArray(initial?.installRoots) ? initial.installRoots : []
    ).filter((item: string) => item !== initial?.root && !extraRoots.includes(item));
    const additional = [...configuredRoots, ...extraRoots];
    const previewAdapter = adapter === "auto" ? initial.defaultAdapter || currentAdapter : adapter;
    const rootEditable = previewAdapter === "native";
    const defaultEnvKey = initial.defaultEnvKey || initial.envKey || "";
    const defaultRoot = initial.defaultRoot || initial.root || "";
    const nativeRoot = initial.nativeRoot || defaultRoot;
    const adapterRoot =
      initial.adapterRoot || (currentAdapter === "native" ? nativeRoot : initial.root || "");
    const nativeInstalled: string[] = Array.isArray(initial.nativeInstalled)
      ? initial.nativeInstalled
      : [];
    const previewRoot = rootEditable
      ? root.trim() || defaultRoot
      : previewAdapter === currentAdapter
        ? previewAdapter === "native"
          ? nativeRoot
          : initial.root || "—"
        : "";
    const adapterLabel = (value: string) =>
      value === "auto"
        ? "跟随宿主机（自动探测）"
        : value === "native"
          ? "内置下载 / 自定义根"
          : value;
    const submit = async () => {
      setBusy(true);
      setError("");
      try {
        const payload: AnyRecord = {
          runtimeId: initial.id,
          adapter,
          envKey: envKey.trim(),
        };
        if (rootEditable) payload.root = root.trim();
        await callTool("runtime_set_root", payload);
        onDone("安装配置已更新，切换版本后生效");
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const addRoot = async () => {
      const value = additionalRoot.trim();
      if (!value) return;
      setBusy(true);
      setError("");
      try {
        await callTool("runtime_set_root", {
          runtimeId: initial.id,
          action: "add",
          root: value,
        });
        setExtraRoots((current) => (current.includes(value) ? current : [...current, value]));
        setAdditionalRoot("");
        notify?.("已加入只读扫描根：" + value);
        onChanged?.();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const removeRoot = async (value: string) => {
      setBusy(true);
      setError("");
      try {
        await callTool("runtime_set_root", {
          runtimeId: initial.id,
          action: "remove",
          root: value,
        });
        setExtraRoots((current) => current.filter((item) => item !== value));
        notify?.("已移除只读扫描根：" + value);
        onChanged?.();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    return h(
      Modal,
      {
        title: "安装根与环境 · " + (initial.displayName || initial.id),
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
            "保存配置",
          ),
        ),
      },
      h(
        "div",
        {
          className: "dsh-env-install-target dsh-env-root-summary",
          style: { marginBottom: "10px" },
        },
        h(
          "div",
          null,
          "当前生效根：",
          h("code", { className: "dsh-env-code", title: initial.root || "" }, initial.root || "—"),
          " · " + currentAdapter,
        ),
        currentAdapter !== "native"
          ? h(
              "div",
              null,
              "外部管理器根：",
              h("code", { className: "dsh-env-code", title: adapterRoot }, adapterRoot || "—"),
            )
          : null,
        h(
          "div",
          null,
          "内置安装/下载回退根：",
          h("code", { className: "dsh-env-code", title: nativeRoot }, nativeRoot || "—"),
          nativeInstalled.length ? " · 已有 " + nativeInstalled.length + " 个内置版本" : "",
        ),
        nativeInstalled.length
          ? h(
              "div",
              { className: "dsh-env-muted" },
              "内置根已有版本：" + nativeInstalled.join("、"),
            )
          : null,
        previewAdapter !== currentAdapter
          ? h(
              "div",
              { className: "dsh-env-muted" },
              "保存后切换为：" +
                adapterLabel(previewAdapter) +
                (previewAdapter === "native" && previewRoot ? "，新版本写入 " + previewRoot : ""),
            )
          : null,
      ),
      h(
        "div",
        { className: "dsh-env-muted", style: { marginBottom: "10px" } },
        rootEditable
          ? "覆盖只影响后续安装与扫描，旧根里的版本不会自动移动；清空并保存可恢复默认根。"
          : "当前主安装根由外部管理器持有；外部安装失败时，内置下载会写入上方的内置下载/回退根。可添加只读扫描根，或把安装方式切换为内置后自定义主根。",
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "安装方式"),
        h(
          "select",
          {
            className: "dsh-env-input",
            value: adapter,
            onChange: (event: any) => setAdapter(event.target.value),
          },
          adapterOptions.map((value: string) =>
            h(
              "option",
              { key: value, value },
              getLocale() === "en" ? translateText(adapterLabel(value)) : adapterLabel(value),
            ),
          ),
        ),
        adapter === "native" && initial.id === "rust"
          ? h(
              "div",
              { className: "dsh-env-muted" },
              "Rust 未配置内置版本源；内置模式仅使用主根与附加根中已有的版本，外部工具链可通过附加扫描根只读查看。",
            )
          : h(
              "div",
              { className: "dsh-env-muted" },
              "自动会优先使用已安装的外部管理器；内置模式使用插件自己的下载与目录。",
            ),
      ),
      rootEditable
        ? h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "主安装根目录"),
            h("input", {
              className: "dsh-env-input",
              value: root,
              placeholder: "D:\\SDK 或 ~/sdk；留空恢复默认",
              onChange: (event: any) => setRoot(event.target.value),
            }),
            h(
              "div",
              { className: "dsh-env-muted", title: defaultRoot },
              "默认根：" + (defaultRoot || "—"),
            ),
            h(
              "div",
              { className: "dsh-env-muted", title: previewRoot },
              "新版本写入：" + (previewRoot || "—") + " / <版本>",
            ),
          )
        : null,
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "Home 环境变量"),
        h(
          "div",
          { style: { display: "flex", gap: "6px", alignItems: "center" } },
          h("input", {
            className: "dsh-env-input grow",
            value: envKey,
            placeholder: defaultEnvKey || "例如 NODE_HOME",
            onChange: (event: any) => setEnvKey(event.target.value),
          }),
          defaultEnvKey && envKey.trim() && envKey.trim() !== defaultEnvKey
            ? h(
                "button",
                {
                  className: "dsh-env-btn",
                  type: "button",
                  disabled: busy,
                  onClick: () => setEnvKey(defaultEnvKey),
                },
                t("runtimes.useOtherEnvKey", { envKey: defaultEnvKey }),
              )
            : null,
        ),
        h(
          "div",
          { className: "dsh-env-muted" },
          "默认变量：" + (defaultEnvKey || "—") + "。留空恢复默认变量。",
        ),
        h(
          "div",
          { className: "dsh-env-muted" },
          "更改 Home 变量后，请重新切换一次版本以按新变量名写入环境变量与 PATH；旧变量不会自动删除，旧默认 DSH_*_HOME 路径段会在重新激活时自动清理。",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "附加只读扫描根"),
        additional.length
          ? h(
              "div",
              { className: "dsh-env-chips", style: { marginBottom: "6px" } },
              additional.map((item: string) =>
                h(
                  "span",
                  { className: "dsh-env-chip", key: item, title: item },
                  item,
                  extraRoots.includes(item)
                    ? h(
                        "button",
                        {
                          className: "dsh-env-btn ghost danger",
                          style: { marginLeft: "5px", padding: "1px 5px" },
                          disabled: busy,
                          onClick: () => removeRoot(item),
                          title: "移除这个扫描根",
                        },
                        "×",
                      )
                    : h("span", { className: "dsh-env-muted" }, " Config"),
                ),
              ),
            )
          : h("div", { className: "dsh-env-muted" }, "尚未配置附加根。"),
        h(
          "div",
          { style: { display: "flex", gap: "6px" } },
          h("input", {
            className: "dsh-env-input grow",
            value: additionalRoot,
            placeholder: "例如 D:\\other-jdks；只扫描，不写入",
            onChange: (event: any) => setAdditionalRoot(event.target.value),
          }),
          h(
            "button",
            {
              className: "dsh-env-btn",
              onClick: addRoot,
              disabled: busy || !additionalRoot.trim(),
            },
            "添加",
          ),
        ),
      ),
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }
  return RuntimeRootModal;
}
