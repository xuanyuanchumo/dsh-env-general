import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createVariablesModals(ui: Ui) {
  const {
    React,
    h,
    useCallback,
    useEffect,
    useState,
    callTool,
    icon,
    badge,
    scopeLabelOf,
    t,
    Modal,
    downloadText,
  } = ui;

  function SourcesModal(props: AnyProps) {
    const { scope, keyName, onClose } = props;
    const [data, setData] = useState<any>(null);
    const [error, setError] = useState("");
    useEffect(() => {
      let active = true;
      const controller = new AbortController();
      setData(null);
      setError("");
      callTool("env_get", { scope, key: keyName }, { signal: controller.signal })
        .then((next) => {
          if (active) setData(next);
        })
        .catch((reason) => {
          if (active && !controller.signal.aborted) setError(errorText(reason));
        });
      return () => {
        active = false;
        controller.abort();
      };
    }, [scope, keyName]);
    const stateText: Record<string, string> = {
      winner: t("生效"),
      shadowed: t("被覆盖"),
      masked: t("屏蔽"),
      composed: t("合成"),
      absent: "—",
    };
    return h(
      Modal,
      {
        title: `来源 · ${keyName}`,
        onClose,
        footer: h("button", { className: "dsh-env-btn", onClick: onClose }, t("关闭")),
      },
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
      data
        ? h(
            React.Fragment,
            null,
            data.hidden
              ? h(
                  "div",
                  { className: "dsh-env-banner" },
                  `${t("该键已被上层屏蔽")}：${(data.maskedBy || []).map(scopeLabelOf).join("、")}`,
                )
              : null,
            h(
              "div",
              { className: "dsh-env-field" },
              h("label", null, t("生效值")),
              h(
                "div",
                {
                  className: "dsh-env-value",
                  style: { maxWidth: "none", whiteSpace: "pre-wrap" },
                },
                data.masked ? "****（密钥已掩码）" : data.value,
              ),
            ),
            h(
              "div",
              { className: "dsh-env-field" },
              h("label", null, t("类型")),
              h("div", null, data.kind),
            ),
            h(
              "div",
              { className: "dsh-env-field" },
              h("label", null, t("覆盖链（从低到高）")),
              h(
                "div",
                { className: "dsh-env-chips" },
                (data.sources || []).map((source: string) =>
                  h(
                    "span",
                    { className: "dsh-env-badge path", key: source, title: source },
                    scopeLabelOf(source),
                  ),
                ),
              ),
            ),
            h(
              "div",
              { className: "dsh-env-field" },
              h("label", null, t("逐层值")),
              h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, t("层")),
                    h("th", null, t("状态")),
                    h("th", null, t("策略")),
                    h("th", null, t("值")),
                    h("th", null, t("优先级")),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  (data.layers || []).map((layer: any) =>
                    h(
                      "tr",
                      { key: layer.scope },
                      h("td", { className: "dsh-env-key" }, scopeLabelOf(layer.scope)),
                      h(
                        "td",
                        null,
                        layer.state === "winner" || layer.state === "composed"
                          ? badge(stateText[layer.state] ?? layer.state, "path")
                          : layer.state === "masked"
                            ? badge(stateText.masked ?? "masked", "secret")
                            : layer.state === "shadowed"
                              ? badge(stateText.shadowed ?? "shadowed", "warn")
                              : h("span", { className: "dsh-env-muted" }, "—"),
                      ),
                      h(
                        "td",
                        null,
                        layer.strategy
                          ? h("code", { className: "dsh-env-code" }, layer.strategy)
                          : "—",
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          title: layer.masked ? "密钥已掩码" : layer.value,
                          style: { maxWidth: "320px" },
                        },
                        layer.present ? String(layer.value ?? "") : "—",
                      ),
                      h("td", null, layer.priority ?? "—"),
                    ),
                  ),
                ),
              ),
            ),
          )
        : error
          ? null
          : h("div", { className: "dsh-env-muted" }, t("正在解析来源…")),
    );
  }

  function ImportModal(props: AnyProps) {
    const { scope, onClose, onPlan } = props;
    const [text, setText] = useState("");
    const [secret, setSecret] = useState(false);
    const [fileName, setFileName] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = React.useRef(false);
    const pickSeq = React.useRef(0);
    const [error, setError] = useState("");
    useEffect(
      () => () => {
        pickSeq.current += 1;
      },
      [],
    );
    const pick = (event: any) => {
      const file = event.target.files && event.target.files[0];
      // Reset the native value so picking the same file again still fires change.
      event.target.value = "";
      if (!file) return;
      const seq = ++pickSeq.current;
      setFileName(file.name);
      setError("");
      const reader = new FileReader();
      reader.onload = () => {
        if (seq === pickSeq.current) setText(String(reader.result || ""));
      };
      reader.onerror = () => {
        if (seq === pickSeq.current) setError("读取文件失败");
      };
      reader.readAsText(file);
    };
    const submit = async () => {
      if (busyRef.current) return;
      if (!text.trim()) {
        setError("请粘贴 .env 内容或选择文件");
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        const plan = await callTool("env_import", {
          scope,
          content: text,
          secret,
          dryRun: true,
        });
        onPlan(plan, `导入 ${plan.count} 个变量到 ${scope}`);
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
        title: `导入 .env → ${scope}`,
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
            "解析并生成计划",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-toolbar", style: { marginBottom: "10px" } },
        h("span", { className: "dsh-env-muted" }, fileName ? `已读取 ${fileName}` : "选择本地文件"),
        h(
          "label",
          { className: "dsh-env-btn", style: { cursor: busy ? "not-allowed" : "pointer" } },
          icon("upload", 13),
          "选择文件",
          h("input", {
            type: "file",
            accept: ".env,.txt,text/plain",
            style: { display: "none" },
            onChange: pick,
            disabled: busy,
          }),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "内容"),
        h("textarea", {
          className: "dsh-env-input",
          rows: 12,
          value: text,
          placeholder: "FOO=bar\nexport TOKEN=******\n# 支持注释、引号与空行",
          style: { fontFamily: 'var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace)' },
          onChange: (event: any) => setText(event.target.value),
          disabled: busy,
        }),
      ),
      h(
        "label",
        { className: "dsh-env-check" },
        h("input", {
          type: "checkbox",
          checked: secret,
          onChange: (event: any) => setSecret(event.target.checked),
          disabled: busy,
        }),
        "把本次导入的所有值标记为密钥",
      ),
      h(
        "div",
        { className: "dsh-env-muted", style: { marginTop: "8px" } },
        "导入会生成一份变更计划，确认后才写入；值不会被 shell 执行，${VAR} 保持字面量。",
      ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  function ExportModal(props: AnyProps) {
    const { scope, onClose, onDone } = props;
    const [format, setFormat] = useState("dotenv");
    const [includeSecrets, setIncludeSecrets] = useState(false);
    const [askSecret, setAskSecret] = useState(false);
    const [data, setData] = useState<any>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const sequence = React.useRef(0);
    const active = React.useRef<AbortController | null>(null);
    const load = useCallback(async () => {
      const id = ++sequence.current;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setError("");
      setData(null);
      try {
        const next = await callTool(
          "env_export",
          {
            scope,
            format,
            includeSecrets,
            confirmReveal: includeSecrets,
            inline: true,
          },
          { signal: controller.signal },
        );
        if (id === sequence.current) setData(next);
      } catch (reason) {
        if (!controller.signal.aborted && id === sequence.current) {
          setError(errorText(reason));
        }
      } finally {
        if (active.current === controller) active.current = null;
        if (id === sequence.current) setBusy(false);
      }
    }, [scope, format, includeSecrets]);
    useEffect(() => {
      void load();
      return () => {
        sequence.current += 1;
        active.current?.abort();
        active.current = null;
      };
    }, [load]);
    const extension = format === "json" ? "json" : format === "yaml" ? "yaml" : "env";
    const text = data?.content || "";
    return h(
      Modal,
      {
        title: `导出 ${scope}`,
        onClose,
        dismissible: !busy,
        wide: true,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "关闭"),
          h(
            "button",
            {
              className: "dsh-env-btn",
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(text);
                  onDone("已复制导出内容");
                } catch {
                  onDone("当前浏览器不允许写入剪贴板");
                }
              },
              disabled: !text,
            },
            icon("copy", 12),
            "复制",
          ),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: () => {
                downloadText(`${scope.replace(/[^a-z0-9_-]/gi, "_")}.${extension}`, text);
                onDone(`已下载 ${extension} 文件`);
              },
              disabled: !text || busy,
            },
            icon("download", 12),
            "下载",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-toolbar" },
        h(
          "div",
          { className: "dsh-env-segment", role: "group", "aria-label": "导出格式" },
          [
            ["dotenv", ".env"],
            ["json", "JSON"],
            ["yaml", "YAML"],
          ].map(([id, label]) =>
            h(
              "button",
              {
                key: id,
                type: "button",
                className: format === id ? "active" : "",
                "aria-pressed": format === id,
                onClick: () => setFormat(String(id)),
              },
              label,
            ),
          ),
        ),
        h("span", { style: { flex: 1 } }),
        h(
          "label",
          { className: "dsh-env-check" },
          h("input", {
            type: "checkbox",
            checked: includeSecrets,
            onChange: (event: any) => {
              if (event.target.checked) setAskSecret(true);
              else setIncludeSecrets(false);
            },
          }),
          "包含密钥明文",
        ),
      ),
      askSecret
        ? h(
            "div",
            { className: "dsh-env-banner", style: { marginBottom: "10px" } },
            h("div", null, "导出文件将包含密钥明文，请确认存放位置安全。"),
            h(
              "div",
              { style: { display: "flex", gap: "8px", marginTop: "8px" } },
              h(
                "button",
                {
                  className: "dsh-env-btn danger",
                  onClick: () => {
                    setAskSecret(false);
                    setIncludeSecrets(true);
                  },
                },
                "确认导出明文",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: () => setAskSecret(false),
                },
                "取消",
              ),
            ),
          )
        : null,
      h(
        "div",
        { className: "dsh-env-muted", style: { marginBottom: "6px" } },
        `${data?.keys ?? 0} 个键` +
          (data?.redacted ? " · 密钥已掩码" : "") +
          (busy ? " · 生成中…" : ""),
      ),
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
      h("div", { className: "dsh-env-codeblock" }, text || "（空）"),
    );
  }

  return { SourcesModal, ImportModal, ExportModal };
}
