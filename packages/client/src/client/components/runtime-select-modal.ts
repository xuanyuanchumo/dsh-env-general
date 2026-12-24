// R43: standalone modal factory split from runtime-editor.ts.
import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createRuntimeSelectModal(ui: Ui) {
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
  return RuntimeSelectModal;
}
