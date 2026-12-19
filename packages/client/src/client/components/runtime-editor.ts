import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";
import { translateText } from "../text.js";

export function createRuntimeEditor(ui: Ui) {
  const { React, h, useState, callTool, Modal, getLocale, t } = ui;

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
    const [query, setQuery] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = React.useRef(false);
    const needle = query.trim().toLowerCase();
    const visibleRows = (runtimes || []).filter(
      (row: AnyRecord) =>
        !needle ||
        (String(row.id) + " " + String(row.displayName || "") + " " + String(row.adapter || ""))
          .toLowerCase()
          .includes(needle),
    );
    const toggle = (id: string) => {
      setChecked((current: any) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };
    const selectVisible = () => {
      setChecked((current: any) => {
        const next = new Set(current);
        for (const row of visibleRows) next.add(row.id);
        return next;
      });
    };
    const clearVisible = () => {
      setChecked((current: any) => {
        const next = new Set(current);
        for (const row of visibleRows) next.delete(row.id);
        return next;
      });
    };
    const submit = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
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
        busyRef.current = false;
        setBusy(false);
      }
    };
    return h(
      Modal,
      {
        title: "自选运行环境",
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
            "保存",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-muted" },
        "只记录需要管理的运行时；未安装的版本不会被自动安装，安装仍需在版本列表里手动触发。",
      ),
      h(
        "div",
        { className: "dsh-env-toolbar", style: { marginTop: "10px" } },
        h("input", {
          className: "dsh-env-input grow",
          value: query,
          placeholder: "搜索运行时",
          "aria-label": "搜索运行时",
          onChange: (event: any) => setQuery(event.target.value),
          onKeyDown: (event: any) => {
            if (event.key === "Escape" && query) {
              event.preventDefault();
              setQuery("");
            }
          },
        }),
        h(
          "button",
          {
            className: "dsh-env-link",
            type: "button",
            disabled: busy,
            onClick: selectVisible,
          },
          "全选",
        ),
        h(
          "button",
          {
            className: "dsh-env-link",
            type: "button",
            disabled: busy,
            onClick: clearVisible,
          },
          "清空",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-select-list" },
        visibleRows.length
          ? visibleRows.map((row: AnyRecord) =>
              h(
                "label",
                {
                  className: "dsh-env-field dsh-env-select-row",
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
            )
          : h("div", { className: "dsh-env-empty" }, "没有匹配的运行时。"),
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
  return { RuntimeSelectModal, RuntimeAddModal, RuntimeRootModal };
}
