window.__ModuleLoader__.load({
  id: "dsh-env-client",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useState } = React;
    const PANEL_ID = "dsh-env-general";
    const SCOPE_LABELS = {
      sys: "系统",
      user: "当前用户",
      dshGlobal: "DSH 全局",
      profile: "Profile",
      session: "会话",
      project: "项目",
    };
    const ACCENT = "#4f7cff";

    const CSS = `
.dsh-env-root{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);font-family:var(--dsw-font-family,system-ui,-apple-system,"Segoe UI",sans-serif);overflow:hidden}
.dsh-env-scroll{min-height:0;flex:1;overflow:auto;padding:0 20px 24px}
.dsh-env-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:18px 20px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb)}
.dsh-env-title{display:flex;align-items:center;gap:10px;font-size:16px;font-weight:650;letter-spacing:.01em}
.dsh-env-mark{width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(135deg,#4f7cff,#7c5cff);box-shadow:0 4px 10px rgba(79,124,255,.24)}
.dsh-env-sub{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a9099);margin-top:5px;line-height:1.55}
.dsh-env-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.dsh-env-btn{border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:8px;padding:6px 11px;font-size:12px;line-height:18px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;transition:background .15s,border-color .15s,opacity .15s}
.dsh-env-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.05));border-color:var(--dsw-alias-border-l2,#d0d5dd)}
.dsh-env-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-env-btn.primary{background:#2f6bff;border-color:#2f6bff;color:#fff}
.dsh-env-btn.primary:hover{background:#245be0}
.dsh-env-btn.danger{color:#d33a3a;border-color:rgba(211,58,58,.3)}
.dsh-env-btn.danger:hover{background:rgba(211,58,58,.07)}
.dsh-env-btn.ghost{border-color:transparent;background:transparent;padding:4px 6px;color:var(--dsw-alias-label-secondary,#5b626b)}
.dsh-env-btn.ghost:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06))}
.dsh-env-tabs{display:flex;gap:2px;padding:10px 20px 0;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);flex:0 0 auto}
.dsh-env-tab{border:0;background:transparent;padding:7px 10px 9px;font-size:13px;color:var(--dsw-alias-label-secondary,#5b626b);cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px}
.dsh-env-tab.active{color:#2f6bff;border-bottom-color:#2f6bff;font-weight:600}
.dsh-env-scopebar{display:flex;gap:6px;flex-wrap:wrap;padding:12px 0 14px;align-items:center}
.dsh-env-scope{border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:transparent;color:var(--dsw-alias-label-secondary,#5b626b);border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.dsh-env-scope:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.05))}
.dsh-env-scope.active{border-color:rgba(47,107,255,.45);background:rgba(47,107,255,.08);color:#245be0;font-weight:600}
.dsh-env-count{font-size:10px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:rgba(31,35,41,.07);color:var(--dsw-alias-label-tertiary,#8a9099)}
.dsh-env-scope.active .dsh-env-count{background:rgba(47,107,255,.14);color:#245be0}
.dsh-env-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}
.dsh-env-card{border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:12px;padding:13px 14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 1px 1px rgba(16,24,40,.02)}
.dsh-env-metric-label{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a9099);display:flex;align-items:center;gap:6px}
.dsh-env-metric-value{font-size:24px;font-weight:680;line-height:1.25;margin-top:7px;letter-spacing:-.02em}
.dsh-env-metric-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a9099);margin-top:2px}
.dsh-env-section{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:16px 0 8px}
.dsh-env-section-title{font-size:13px;font-weight:650;display:flex;align-items:center;gap:7px}
.dsh-env-muted{color:var(--dsw-alias-label-tertiary,#8a9099);font-size:12px}
.dsh-env-banner{border:1px solid rgba(214,158,46,.35);background:rgba(214,158,46,.07);color:#8a5b00;border-radius:9px;padding:8px 10px;font-size:12px;margin:0 0 10px;line-height:1.5}
.dsh-env-banner.info{border-color:rgba(47,107,255,.25);background:rgba(47,107,255,.055);color:#245be0}
.dsh-env-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:11px;overflow:hidden}
.dsh-env-table th{text-align:left;padding:8px 10px;background:rgba(31,35,41,.025);color:var(--dsw-alias-label-tertiary,#8a9099);font-weight:560;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);white-space:nowrap}
.dsh-env-table td{padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f3);vertical-align:middle}
.dsh-env-table tr:last-child td{border-bottom:0}
.dsh-env-table tbody tr:hover{background:rgba(47,107,255,.035)}
.dsh-env-key{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;font-weight:600;white-space:nowrap}
.dsh-env-value{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11.5px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,#5b626b)}
.dsh-env-badge{display:inline-flex;align-items:center;border-radius:5px;padding:1px 6px;font-size:10.5px;line-height:17px;background:rgba(31,35,41,.06);color:var(--dsw-alias-label-secondary,#5b626b);white-space:nowrap}
.dsh-env-badge.secret{background:rgba(211,58,58,.08);color:#b23636}
.dsh-env-badge.path{background:rgba(47,107,255,.08);color:#245be0}
.dsh-env-badge.success{background:rgba(24,160,88,.1);color:#128047}
.dsh-env-badge.warn{background:rgba(214,158,46,.13);color:#8a5b00}
.dsh-env-badge.error{background:rgba(211,58,58,.1);color:#b23636}
.dsh-env-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:9px}
.dsh-env-segment{display:inline-flex;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:8px;padding:2px;background:rgba(31,35,41,.025)}
.dsh-env-segment button{border:0;background:transparent;border-radius:6px;padding:3px 8px;font-size:11.5px;color:var(--dsw-alias-label-secondary,#5b626b);cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.dsh-env-segment button.active{background:var(--dsw-alias-bg-base,#fff);color:#245be0;box-shadow:0 1px 3px rgba(16,24,40,.12);font-weight:600}
.dsh-env-count{font-size:10px;line-height:15px;padding:0 4px;border-radius:8px;background:rgba(31,35,41,.06);color:var(--dsw-alias-label-tertiary,#8a9099);font-variant-numeric:tabular-nums}
.dsh-env-segment button.active .dsh-env-count{background:rgba(47,107,255,.1);color:#245be0}
.dsh-env-segment button:disabled{opacity:.45;cursor:not-allowed}
.dsh-env-sourcechain{display:flex;gap:4px;flex-wrap:wrap}
.dsh-env-sourcechain .dsh-env-badge{font-size:10px;line-height:16px}
.dsh-env-row-actions{display:flex;gap:1px;flex-wrap:wrap;align-items:center}
.dsh-env-input{border:1px solid var(--dsw-alias-border-l1,#dfe3e8);border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);padding:6px 9px;font-size:12px;line-height:18px;outline:none;min-width:0}
.dsh-env-input:focus{border-color:#2f6bff;box-shadow:0 0 0 2px rgba(47,107,255,.12)}
.dsh-env-input.grow{flex:1}
.dsh-env-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,#5b626b);cursor:pointer}
.dsh-env-empty{border:1px dashed var(--dsw-alias-border-l2,#d0d5dd);border-radius:12px;padding:30px 16px;text-align:center;color:var(--dsw-alias-label-tertiary,#8a9099);font-size:12px;line-height:1.6}
.dsh-env-runtime-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.dsh-env-runtime{border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:12px;padding:12px 13px;display:flex;flex-direction:column;gap:8px}
.dsh-env-runtime-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.dsh-env-runtime-name{font-size:13px;font-weight:650;display:flex;align-items:center;gap:6px}
.dsh-env-runtime-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a9099);line-height:1.55;word-break:break-all}
.dsh-env-chips{display:flex;gap:5px;flex-wrap:wrap}
.dsh-env-chip{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:10.5px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:5px;padding:1px 5px;color:var(--dsw-alias-label-secondary,#5b626b);background:transparent;cursor:pointer}
.dsh-env-chip.active{border-color:rgba(24,160,88,.4);background:rgba(24,160,88,.08);color:#128047}
.dsh-env-chip:hover{background:rgba(31,35,41,.04)}
.dsh-env-diag{display:flex;align-items:flex-start;gap:9px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:10px;padding:9px 11px;margin-bottom:7px}
.dsh-env-diag-dot{width:7px;height:7px;border-radius:50%;margin-top:6px;flex:0 0 auto;background:#8a9099}
.dsh-env-diag-dot.error{background:#d33a3a}.dsh-env-diag-dot.warning{background:#d69e2e}.dsh-env-diag-dot.info{background:#2f6bff}
.dsh-env-diag-body{min-width:0;flex:1}
.dsh-env-diag-msg{font-size:12px;line-height:1.55}
.dsh-env-diag-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a9099);margin-top:3px;line-height:1.5;word-break:break-word}
.dsh-env-overlay{position:fixed;inset:0;z-index:12000;background:rgba(16,24,40,.38);display:flex;align-items:center;justify-content:center;padding:20px}
.dsh-env-modal{width:620px;max-width:94vw;max-height:86vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:14px;box-shadow:0 24px 70px rgba(16,24,40,.26);overflow:hidden}
.dsh-env-modal-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb)}
.dsh-env-modal-title{font-size:14px;font-weight:650}
.dsh-env-modal-body{padding:14px 16px;overflow:auto;min-height:0;font-size:12.5px;line-height:1.6}
.dsh-env-modal-foot{display:flex;justify-content:flex-end;gap:8px;padding:11px 16px;border-top:1px solid var(--dsw-alias-border-l1,#e5e7eb)}
.dsh-env-field{display:flex;flex-direction:column;gap:5px;margin-bottom:10px}
.dsh-env-field label{font-size:11.5px;color:var(--dsw-alias-label-secondary,#5b626b)}
.dsh-env-field .dsh-env-input{width:100%;box-sizing:border-box}
.dsh-env-diff{width:100%;border-collapse:collapse;font-size:12px}
.dsh-env-diff td{padding:5px 6px;border-bottom:1px solid rgba(31,35,41,.07);vertical-align:top}
.dsh-env-diff td:first-child{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);white-space:nowrap;color:var(--dsw-alias-label-secondary,#5b626b)}
.dsh-env-diff .add{color:#128047}.dsh-env-diff .remove{color:#b23636}
.dsh-env-toast{position:fixed;right:22px;bottom:22px;z-index:13000;max-width:360px;padding:9px 13px;border-radius:9px;background:#1f2329;color:#fff;font-size:12px;line-height:1.5;box-shadow:0 10px 30px rgba(16,24,40,.25)}
.dsh-env-toast.error{background:#b23636}
.dsh-env-spin{width:13px;height:13px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;display:inline-block;animation:dsh-env-spin .7s linear infinite}
@keyframes dsh-env-spin{to{transform:rotate(360deg)}}
.dsh-env-link{border:0;background:transparent;padding:0;color:#2f6bff;font-size:12px;cursor:pointer}
.dsh-env-kbd{font-family:var(--ds-font-family-code,monospace);font-size:10.5px;background:rgba(31,35,41,.06);padding:1px 4px;border-radius:4px}
.dsh-env-code{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;color:var(--dsw-alias-label-secondary,#5b626b)}
.dsh-env-icon{display:block}
@media (max-width:900px){.dsh-env-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.dsh-env-runtime-grid{grid-template-columns:1fr}}
@media (max-width:560px){.dsh-env-grid{grid-template-columns:1fr 1fr}.dsh-env-value{max-width:160px}.dsh-env-head{padding:14px 14px 10px}.dsh-env-scroll{padding:0 14px 20px}.dsh-env-tabs{padding-left:14px}}
`;

    function ensureStyles() {
      if (document.getElementById("dsh-env-style")) return () => {};
      const style = document.createElement("style");
      style.id = "dsh-env-style";
      style.textContent = CSS;
      document.head.appendChild(style);
      return () => style.remove();
    }

    async function request(path, init) {
      const response = await fetch(new URL(path, document.baseURI).toString(), {
        cache: "no-store",
        ...init,
      });
      let body;
      try {
        body = await response.json();
      } catch {
        throw new Error(`接口返回了非 JSON 内容（HTTP ${response.status}）`);
      }
      if (!response.ok || body?.ok === false) {
        const error = body?.error;
        throw new Error(error?.message || `请求失败（HTTP ${response.status}）`);
      }
      return body.data;
    }

    const callTool = (name, args) =>
      request("api/dsh-env/tool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, args }),
      });

    function icon(name, size) {
      const common = {
        className: "dsh-env-icon",
        viewBox: "0 0 24 24",
        width: size || 16,
        height: size || 16,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.7,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
      };
      if (name === "refresh")
        return h(
          "svg",
          common,
          h("path", { d: "M20 11a8 8 0 1 0-2.3 6.3" }),
          h("path", { d: "M20 5v6h-6" }),
        );
      if (name === "plus") return h("svg", common, h("path", { d: "M12 5v14M5 12h14" }));
      if (name === "terminal")
        return h(
          "svg",
          common,
          h("rect", { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
          h("path", { d: "m7 9 3 3-3 3M13 15h4" }),
        );
      if (name === "layers")
        return h(
          "svg",
          common,
          h("path", { d: "m12 3 9 5-9 5-9-5 9-5Z" }),
          h("path", { d: "m3 12 9 5 9-5M3 16l9 5 9-5" }),
        );
      if (name === "clock")
        return h(
          "svg",
          common,
          h("circle", { cx: 12, cy: 12, r: 9 }),
          h("path", { d: "M12 7v5l3 2" }),
        );
      if (name === "alert")
        return h(
          "svg",
          common,
          h("path", {
            d: "M10.3 3.9 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
          }),
          h("path", { d: "M12 9v4M12 17h.01" }),
        );
      if (name === "box")
        return h(
          "svg",
          common,
          h("path", { d: "m21 8-9-5-9 5 9 5 9-5Z" }),
          h("path", { d: "M3 8v8l9 5 9-5V8M12 13v8" }),
        );
      if (name === "trash")
        return h(
          "svg",
          common,
          h("path", { d: "M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" }),
        );
      if (name === "x") return h("svg", common, h("path", { d: "M6 6l12 12M18 6 6 18" }));
      if (name === "search")
        return h(
          "svg",
          common,
          h("circle", { cx: 11, cy: 11, r: 7 }),
          h("path", { d: "m20 20-3.5-3.5" }),
        );
      if (name === "copy")
        return h(
          "svg",
          common,
          h("rect", { x: 9, y: 9, width: 11, height: 11, rx: 2 }),
          h("path", { d: "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" }),
        );
      if (name === "chevron") return h("svg", common, h("path", { d: "m9 18 6-6-6-6" }));
      return h("svg", common, h("circle", { cx: 12, cy: 12, r: 9 }));
    }

    function badge(text, className) {
      return h("span", { className: "dsh-env-badge " + (className || "") }, text);
    }

    function scopeLabelOf(id) {
      return SCOPE_LABELS[String(id).split(":")[0]] || id;
    }

    function Modal({ title, onClose, children, footer, wide }) {
      useEffect(() => {
        const handler = (event) => {
          if (event.key === "Escape") onClose();
        };
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
      }, [onClose]);
      return h(
        "div",
        {
          className: "dsh-env-overlay",
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onClose();
          },
        },
        h(
          "div",
          {
            className: "dsh-env-modal",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": title,
            style: wide ? { width: "760px" } : undefined,
          },
          h(
            "div",
            { className: "dsh-env-modal-head" },
            h("div", { className: "dsh-env-modal-title" }, title),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: onClose,
                "aria-label": "关闭",
                title: "关闭",
              },
              icon("x"),
            ),
          ),
          h("div", { className: "dsh-env-modal-body" }, children),
          footer ? h("div", { className: "dsh-env-modal-foot" }, footer) : null,
        ),
      );
    }

    function EditModal({ scope, initial, title, onClose, onPlan }) {
      const [key, setKey] = useState(initial?.key || "");
      const [value, setValue] = useState(initial?.value || "");
      const [secret, setSecret] = useState(initial?.kind === "secret");
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const submit = async () => {
        if (!key.trim()) {
          setError("变量名不能为空");
          return;
        }
        setBusy(true);
        setError("");
        try {
          const plan = await callTool("env_set", {
            scope,
            key: key.trim(),
            value,
            secret,
            dryRun: true,
          });
          onPlan(plan, `${initial ? "更新" : "写入"} ${scope} · ${key.trim()}`);
        } catch (reason) {
          setError(reason.message);
        } finally {
          setBusy(false);
        }
      };
      return h(
        Modal,
        {
          title: title || (initial ? "编辑环境变量" : "新增环境变量"),
          onClose,
          footer: h(
            React.Fragment,
            null,
            h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
            h(
              "button",
              { className: "dsh-env-btn primary", onClick: submit, disabled: busy },
              busy ? h("span", { className: "dsh-env-spin" }) : null,
              "生成变更计划",
            ),
          ),
        },
        h(
          "div",
          { className: "dsh-env-field" },
          h("label", null, "作用域"),
          h("div", { className: "dsh-env-code" }, scope),
        ),
        initial?.inherited
          ? h(
              "div",
              { className: "dsh-env-muted", style: { margin: "-2px 0 10px" } },
              "该键来自上层作用域；保存会在当前作用域建立覆盖值，不会改动上层。",
            )
          : null,
        h(
          "div",
          { className: "dsh-env-field" },
          h("label", null, "变量名"),
          h("input", {
            className: "dsh-env-input",
            value: key,
            placeholder: "例如 NODE_OPTIONS",
            disabled: Boolean(initial),
            onChange: (event) => setKey(event.target.value),
            autoFocus: !initial,
          }),
        ),
        h(
          "div",
          { className: "dsh-env-field" },
          h("label", null, "值"),
          h("textarea", {
            className: "dsh-env-input",
            value,
            rows: 3,
            placeholder: "支持空格与多行；不会执行其中的命令",
            onChange: (event) => setValue(event.target.value),
          }),
        ),
        h(
          "label",
          { className: "dsh-env-check" },
          h("input", {
            type: "checkbox",
            checked: secret,
            onChange: (event) => setSecret(event.target.checked),
          }),
          "标记为密钥（工具输出中始终掩码）",
        ),
        error
          ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error)
          : null,
      );
    }

    function PlanModal({ plan, title, onClose, onDone }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const rows = Array.isArray(plan?.diff) ? plan.diff : [];
      const apply = async () => {
        setBusy(true);
        setError("");
        try {
          await callTool("env_apply", { planId: plan.planId });
          onDone("变更已写入");
        } catch (reason) {
          setError(reason.message);
        } finally {
          setBusy(false);
        }
      };
      return h(
        Modal,
        {
          title: title || "确认变更",
          onClose,
          footer: h(
            React.Fragment,
            null,
            h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
            h(
              "button",
              { className: "dsh-env-btn primary", onClick: apply, disabled: busy || !plan?.planId },
              busy ? h("span", { className: "dsh-env-spin" }) : null,
              "应用变更",
            ),
          ),
        },
        h(
          "div",
          { className: "dsh-env-muted", style: { marginBottom: "9px" } },
          "计划 ",
          h("span", { className: "dsh-env-kbd" }, plan?.planId || "—"),
          " 会在应用前校验 revision，过期计划不会静默覆盖。",
        ),
        rows.length
          ? h(
              "table",
              { className: "dsh-env-diff" },
              h(
                "tbody",
                null,
                rows.map((row, index) =>
                  h(
                    "tr",
                    { key: index },
                    h("td", null, row.key),
                    h(
                      "td",
                      {
                        className:
                          row.action === "add" ? "add" : row.action === "remove" ? "remove" : "",
                      },
                      row.action === "remove" ? "删除" : row.action === "add" ? "新增" : "更新",
                    ),
                    h(
                      "td",
                      { className: "dsh-env-value", style: { maxWidth: "300px" } },
                      row.after === undefined ? "—" : String(row.after),
                    ),
                  ),
                ),
              ),
            )
          : h("div", { className: "dsh-env-empty" }, "没有实际差异。"),
        error
          ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error)
          : null,
      );
    }

    function ConfirmModal({ title, message, confirmLabel, danger, onClose, onConfirm }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const run = async () => {
        setBusy(true);
        setError("");
        try {
          await onConfirm();
          setBusy(false);
        } catch (reason) {
          setError(reason.message);
          setBusy(false);
        }
      };
      return h(
        Modal,
        {
          title,
          onClose,
          footer: h(
            React.Fragment,
            null,
            h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
            h(
              "button",
              {
                className: "dsh-env-btn " + (danger ? "danger" : "primary"),
                onClick: run,
                disabled: busy,
              },
              busy ? h("span", { className: "dsh-env-spin" }) : null,
              confirmLabel || "确认",
            ),
          ),
        },
        h("div", { style: { lineHeight: 1.7 } }, message),
        error
          ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error)
          : null,
      );
    }

    function VersionsModal({ runtimeId, onClose, onChanged }) {
      const [data, setData] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const [pendingRemove, setPendingRemove] = useState(null);
      const load = useCallback(async () => {
        try {
          setData(await callTool("runtime_versions", { runtimeId }));
        } catch (reason) {
          setError(reason.message);
        }
      }, [runtimeId]);
      useEffect(() => {
        load();
      }, [load]);
      const remove = async (version) => {
        setBusy(true);
        try {
          await callTool("runtime_remove", { runtimeId, version });
          setPendingRemove(null);
          await load();
          onChanged();
        } finally {
          setBusy(false);
        }
      };
      const versions = data?.versions || [];
      return h(
        React.Fragment,
        null,
        h(
          Modal,
          {
            title: `${runtimeId} 版本`,
            onClose,
            wide: true,
            footer: h("button", { className: "dsh-env-btn", onClick: onClose }, "关闭"),
          },
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
          data ? null : h("div", { className: "dsh-env-muted" }, "正在读取版本索引…"),
          versions.length
            ? h(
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
                    h("th", null, "来源"),
                    h("th", null, "操作"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  versions.slice(0, 80).map((row) =>
                    h(
                      "tr",
                      { key: row.version },
                      h("td", { className: "dsh-env-key" }, row.display || row.version),
                      h(
                        "td",
                        null,
                        row.installed ? badge("已安装", "success") : badge("可安装", ""),
                      ),
                      h("td", { className: "dsh-env-muted" }, row.url ? "远端索引" : "本地"),
                      h(
                        "td",
                        null,
                        row.installed
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost danger",
                                disabled: busy,
                                onClick: () => setPendingRemove(row.version),
                              },
                              "删除",
                            )
                          : null,
                      ),
                    ),
                  ),
                ),
              )
            : data
              ? h("div", { className: "dsh-env-empty" }, "没有可用版本。")
              : null,
          data?.warning
            ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, data.warning)
            : null,
        ),
        pendingRemove
          ? h(ConfirmModal, {
              title: `删除 ${runtimeId} ${pendingRemove}`,
              message: `将删除已安装版本 ${pendingRemove}。当前激活版本不会被删除；已写入其他作用域 PATH 的引用需要单独切换。`,
              confirmLabel: "确认删除",
              danger: true,
              onClose: () => setPendingRemove(null),
              onConfirm: () => remove(pendingRemove),
            })
          : null,
      );
    }

    function SourcesModal({ scope, keyName, onClose }) {
      const [data, setData] = useState(null);
      const [error, setError] = useState("");
      useEffect(() => {
        callTool("env_get", { scope, key: keyName })
          .then(setData)
          .catch((reason) => setError(reason.message));
      }, [scope, keyName]);
      return h(
        Modal,
        {
          title: `来源 · ${keyName}`,
          onClose,
          footer: h("button", { className: "dsh-env-btn", onClick: onClose }, "关闭"),
        },
        error ? h("div", { className: "dsh-env-banner" }, error) : null,
        data
          ? h(
              React.Fragment,
              null,
              h(
                "div",
                { className: "dsh-env-field" },
                h("label", null, "生效值"),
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
                h("label", null, "类型"),
                h("div", null, data.kind),
              ),
              h(
                "div",
                { className: "dsh-env-field" },
                h("label", null, "覆盖链（从低到高）"),
                h(
                  "div",
                  { className: "dsh-env-chips" },
                  (data.sources || []).map((source) =>
                    h(
                      "span",
                      { className: "dsh-env-badge path", key: source, title: source },
                      scopeLabelOf(source),
                    ),
                  ),
                ),
              ),
            )
          : h("div", { className: "dsh-env-muted" }, "正在解析来源…"),
      );
    }

    function Toast({ toast }) {
      if (!toast) return null;
      return h(
        "div",
        { className: "dsh-env-toast" + (toast.kind === "error" ? " error" : "") },
        toast.text,
      );
    }

    function App() {
      const [data, setData] = useState(null);
      const [scope, setScope] = useState("project");
      const [tab, setTab] = useState("overview");
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState("");
      const [toast, setToast] = useState(null);
      const [modal, setModal] = useState(null);
      const [filter, setFilter] = useState("");
      const [variableMode, setVariableMode] = useState("owned");
      const [revealed, setRevealed] = useState({});
      const toastTimer = React.useRef(null);
      const notify = useCallback((text, kind) => {
        setToast({ text, kind: kind || "ok" });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 3200);
      }, []);
      const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
          const next = await request(`api/dsh-env/overview?scope=${encodeURIComponent(scope)}`);
          setData(next);
        } catch (reason) {
          setError(reason.message);
        } finally {
          setLoading(false);
        }
      }, [scope]);
      useEffect(() => {
        load();
      }, [load]);
      useEffect(() => () => toastTimer.current && clearTimeout(toastTimer.current), []);

      const scopes = data?.scopes || [];
      const entries = data?.entries || [];
      const effectiveEntries = Array.isArray(data?.effective) ? data.effective : [];
      const filtered = useMemo(() => {
        const query = filter.trim().toLowerCase();
        return query ? entries.filter((entry) => entry.key.toLowerCase().includes(query)) : entries;
      }, [entries, filter]);
      const filteredEffective = useMemo(() => {
        const query = filter.trim().toLowerCase();
        return query
          ? effectiveEntries.filter(
              (entry) =>
                entry.key.toLowerCase().includes(query) ||
                (entry.sources || []).join(" ").toLowerCase().includes(query),
            )
          : effectiveEntries;
      }, [effectiveEntries, filter]);
      const diagnostics = data?.diagnostics || [];
      const errors = diagnostics.filter((row) => row.severity === "error").length;
      const warnings = diagnostics.filter((row) => row.severity === "warning").length;
      const installedCount = (data?.runtimes || []).reduce(
        (total, row) => total + (row.installed ? row.installed.length : 0),
        0,
      );
      const scopeLabel = scopeLabelOf(scope);

      const planDone = (message) => {
        setModal(null);
        notify(message);
        load();
      };

      const openPlan = (plan, title) => setModal({ kind: "plan", plan, title, scope });
      const openAdd = () => setModal({ kind: "edit", scope });
      const openEdit = (entry) => setModal({ kind: "edit", scope, initial: entry });
      const openOverride = (entry) =>
        setModal({
          kind: "edit",
          scope,
          title: `覆盖 ${entry.key}`,
          initial: {
            key: entry.key,
            value: entry.masked ? "" : entry.value,
            kind: entry.kind,
            inherited: true,
          },
        });
      const copyValue = async (entry) => {
        const value =
          revealed[entry.key] !== undefined
            ? revealed[entry.key]
            : entry.masked || entry.secret
              ? ""
              : String(entry.value ?? "");
        if (!value) {
          notify(
            entry.masked || entry.secret ? "密钥需要先点击「显示」才能复制" : "该变量的值为空",
            "error",
          );
          return;
        }
        try {
          await navigator.clipboard.writeText(value);
          notify(`已复制 ${entry.key}`);
        } catch {
          notify("当前浏览器不允许写入剪贴板", "error");
        }
      };
      const openDelete = (entry) =>
        setModal({
          kind: "confirm",
          title: `删除 ${entry.key}`,
          message: `将从 ${scope} 删除 ${entry.key}，先生成计划再确认应用。`,
          confirmLabel: "生成删除计划",
          danger: true,
          onConfirm: async () => {
            const plan = await callTool("env_unset", {
              scope,
              keys: [entry.key],
              dryRun: true,
            });
            setModal({ kind: "plan", plan, title: `删除 ${entry.key}`, scope });
          },
        });
      const openSources = (keyName) => setModal({ kind: "sources", scope, keyName });
      const openVersions = (runtimeId) =>
        setModal({ kind: "versions", runtimeId, onChanged: load });
      const openInstall = (runtimeId) => setModal({ kind: "install", runtimeId, scope });
      const openUse = (row) =>
        setModal({
          kind: "use",
          runtimeId: row.id,
          versions: row.installed || [],
          scope,
        });
      const openRollback = (snapshot) =>
        setModal({
          kind: "confirm",
          title: "回滚快照",
          message: `将 ${snapshot.scope} 回滚到 revision ${snapshot.revision}（${snapshot.keys} 个键）。该操作会生成新的 revision。`,
          confirmLabel: "回滚",
          danger: true,
          onConfirm: async () => {
            await callTool("env_rollback", { snapshotRef: snapshot.ref });
            planDone("已回滚到快照");
          },
        });
      const openFix = () =>
        setModal({
          kind: "confirm",
          title: "修复 PATH 重复项",
          message: "将扫描当前作用域的 PATH，生成去重计划；确认后仍需在计划窗口应用。",
          confirmLabel: "生成计划",
          onConfirm: async () => {
            const result = await callTool("env_diagnose", { scope, fix: true });
            if (result.plan) {
              setModal({ kind: "plan", plan: result.plan, title: "PATH 去重", scope });
            } else {
              notify("没有发现可修复的 PATH 重复项");
              setModal(null);
            }
          },
        });
      const reveal = (entry) =>
        setModal({
          kind: "confirm",
          title: "显示密钥",
          message: `将在本次会话中显示 ${entry.key} 的明文。请确认当前屏幕环境可信。`,
          confirmLabel: "显示",
          onConfirm: async () => {
            const value = await callTool("env_get", {
              scope,
              key: entry.key,
              reveal: true,
              confirmReveal: true,
            });
            setRevealed((previous) => ({ ...previous, [entry.key]: value.value }));
            setModal(null);
          },
        });

      const scopeChips = h(
        "div",
        { className: "dsh-env-scopebar" },
        scopes.map((row) =>
          h(
            "button",
            {
              key: row.id,
              className: "dsh-env-scope" + (row.id === scope ? " active" : ""),
              "aria-pressed": row.id === scope,
              onClick: () => {
                setScope(row.id);
                setRevealed({});
              },
              title: row.readOnly ? "只读作用域" : row.id,
            },
            row.label,
            h("span", { className: "dsh-env-count" }, String(row.count ?? 0)),
          ),
        ),
      );

      const overview = h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "dsh-env-grid" },
          h(
            "div",
            { className: "dsh-env-card" },
            h("div", { className: "dsh-env-metric-label" }, icon("layers", 14), "生效变量"),
            h(
              "div",
              { className: "dsh-env-metric-value" },
              String(
                Array.isArray(data?.effective)
                  ? effectiveEntries.length
                  : scopes.reduce((n, s) => n + (s.count || 0), 0),
              ),
            ),
            h(
              "div",
              { className: "dsh-env-metric-hint" },
              Array.isArray(data?.effective) ? "当前作用域跨层合并" : "六个作用域合计",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-card" },
            h("div", { className: "dsh-env-metric-label" }, icon("box", 14), "运行时"),
            h("div", { className: "dsh-env-metric-value" }, String((data?.runtimes || []).length)),
            h("div", { className: "dsh-env-metric-hint" }, `${installedCount} 个已安装版本`),
          ),
          h(
            "div",
            { className: "dsh-env-card" },
            h("div", { className: "dsh-env-metric-label" }, icon("alert", 14), "诊断"),
            h("div", { className: "dsh-env-metric-value" }, String(errors + warnings)),
            h(
              "div",
              { className: "dsh-env-metric-hint" },
              errors ? `${errors} 个错误` : warnings ? `${warnings} 个警告` : "没有阻塞项",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-card" },
            h("div", { className: "dsh-env-metric-label" }, icon("clock", 14), "快照"),
            h("div", { className: "dsh-env-metric-value" }, String((data?.snapshots || []).length)),
            h("div", { className: "dsh-env-metric-hint" }, "可回滚的历史版本"),
          ),
        ),
        data?.warnings?.length
          ? h(
              "div",
              { className: "dsh-env-banner" },
              "部分数据源不可用：" + data.warnings.join("；"),
            )
          : null,
        h(
          "div",
          { className: "dsh-env-section" },
          h("div", { className: "dsh-env-section-title" }, "运行时概览"),
          h("button", { className: "dsh-env-link", onClick: () => setTab("runtimes") }, "查看全部"),
        ),
        (data?.runtimes || []).length
          ? h(
              "div",
              { className: "dsh-env-runtime-grid" },
              (data.runtimes || []).map((row) =>
                h(
                  "div",
                  { className: "dsh-env-runtime", key: row.id },
                  h(
                    "div",
                    { className: "dsh-env-runtime-top" },
                    h(
                      "div",
                      { className: "dsh-env-runtime-name" },
                      row.displayName || row.id,
                      badge(row.adapter || "native", "path"),
                    ),
                    h(
                      "button",
                      { className: "dsh-env-link", onClick: () => openVersions(row.id) },
                      "版本",
                    ),
                  ),
                  h("div", { className: "dsh-env-muted" }, row.root || "未探测到根目录"),
                  h(
                    "div",
                    { className: "dsh-env-chips" },
                    (row.installed || []).slice(0, 8).map((version) =>
                      h(
                        "span",
                        {
                          className:
                            "dsh-env-chip" +
                            ((row.scopeVersion || row.active) === version ? " active" : ""),
                          key: version,
                        },
                        version,
                      ),
                    ),
                    (row.installed || []).length === 0
                      ? h("span", { className: "dsh-env-muted" }, "尚未安装")
                      : null,
                  ),
                ),
              ),
            )
          : h("div", { className: "dsh-env-empty" }, "运行时服务尚未返回数据。"),
        h(
          "div",
          { className: "dsh-env-section" },
          h("div", { className: "dsh-env-section-title" }, "最近诊断"),
          h(
            "button",
            { className: "dsh-env-link", onClick: () => setTab("diagnostics") },
            "打开体检",
          ),
        ),
        diagnostics.length
          ? diagnostics
              .slice(0, 4)
              .map((row, index) =>
                h(
                  "div",
                  { className: "dsh-env-diag", key: index },
                  h("span", { className: "dsh-env-diag-dot " + row.severity }),
                  h(
                    "div",
                    { className: "dsh-env-diag-body" },
                    h("div", { className: "dsh-env-diag-msg" }, row.message),
                    h(
                      "div",
                      { className: "dsh-env-diag-meta" },
                      `${row.scope} · ${row.code}` + (row.key ? ` · ${row.key}` : ""),
                    ),
                  ),
                ),
              )
          : h("div", { className: "dsh-env-empty" }, "当前作用域没有诊断项。"),
      );

      const variables = h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "dsh-env-toolbar" },
          h("div", { className: "dsh-env-section-title" }, `${scopeLabel}变量`),
          h(
            "div",
            { className: "dsh-env-segment", role: "group", "aria-label": "变量视图" },
            h(
              "button",
              {
                type: "button",
                className: variableMode === "owned" ? "active" : "",
                onClick: () => {
                  setVariableMode("owned");
                  setFilter("");
                },
              },
              "本作用域",
              h("span", { className: "dsh-env-count" }, String(entries.length)),
            ),
            h(
              "button",
              {
                type: "button",
                className: variableMode === "effective" ? "active" : "",
                disabled: !Array.isArray(data?.effective),
                title: Array.isArray(data?.effective)
                  ? "按作用域链合并后的生效环境"
                  : "当前宿主未提供合并视图",
                onClick: () => {
                  setVariableMode("effective");
                  setFilter("");
                },
              },
              "生效值",
              h("span", { className: "dsh-env-count" }, String(effectiveEntries.length)),
            ),
          ),
          h("span", { className: "dsh-env-muted" }, `revision ${data?.revision ?? 0}`),
          h("span", { style: { flex: 1 } }),
          h(
            "div",
            { style: { position: "relative" } },
            h(
              "span",
              { style: { position: "absolute", left: "8px", top: "6px", opacity: 0.55 } },
              icon("search", 13),
            ),
            h("input", {
              className: "dsh-env-input",
              "aria-label": "筛选变量",
              style: { paddingLeft: "26px", width: "170px" },
              placeholder: variableMode === "effective" ? "筛选键或来源" : "筛选变量",
              value: filter,
              onChange: (event) => setFilter(event.target.value),
            }),
          ),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: openAdd,
              disabled: scope === "sys",
              title: scope === "sys" ? "系统作用域只读" : "新增变量",
            },
            icon("plus", 14),
            "新增",
          ),
        ),
        variableMode === "effective"
          ? h(
              "div",
              { className: "dsh-env-banner info" },
              "生效值按 sys → user → DSH 全局 → Profile → 会话 → 项目 合并；显示来源链，写操作仍落在当前作用域。密钥值需要单独确认显示。",
            )
          : scope === "sys"
            ? h(
                "div",
                { className: "dsh-env-banner" },
                "系统作用域是只读的；请切换到用户、Profile 或项目作用域编辑。",
              )
            : null,
        variableMode === "owned"
          ? filtered.length
            ? h(
                "table",
                { className: "dsh-env-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, "键"),
                    h("th", null, "值"),
                    h("th", null, "类型"),
                    h("th", null, "策略"),
                    h("th", null, "操作"),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  filtered.map((entry) =>
                    h(
                      "tr",
                      { key: entry.key },
                      h(
                        "td",
                        { className: "dsh-env-key" },
                        entry.key,
                        entry.priority
                          ? h("span", { className: "dsh-env-muted" }, ` · P${entry.priority}`)
                          : null,
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          title: entry.masked ? "密钥已掩码" : entry.value,
                        },
                        revealed[entry.key] !== undefined
                          ? revealed[entry.key]
                          : entry.masked
                            ? "****"
                            : String(entry.value ?? ""),
                      ),
                      h(
                        "td",
                        null,
                        entry.kind === "secret"
                          ? badge("密钥", "secret")
                          : entry.kind === "path"
                            ? badge("PATH", "path")
                            : badge(entry.kind || "string"),
                      ),
                      h("td", { className: "dsh-env-muted" }, entry.strategy || "replace"),
                      h(
                        "td",
                        null,
                        h(
                          "div",
                          { className: "dsh-env-row-actions" },
                          h(
                            "button",
                            {
                              className: "dsh-env-btn ghost",
                              onClick: () => openSources(entry.key),
                            },
                            "来源",
                          ),
                          entry.masked && revealed[entry.key] === undefined
                            ? h(
                                "button",
                                { className: "dsh-env-btn ghost", onClick: () => reveal(entry) },
                                "显示",
                              )
                            : h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  title: "复制值",
                                  onClick: () => copyValue(entry),
                                },
                                icon("copy", 12),
                                "复制",
                              ),
                          scope !== "sys" && !entry.masked
                            ? h(
                                "button",
                                { className: "dsh-env-btn ghost", onClick: () => openEdit(entry) },
                                "编辑",
                              )
                            : null,
                          scope !== "sys"
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost danger",
                                  onClick: () => openDelete(entry),
                                },
                                "删除",
                              )
                            : null,
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : h(
                "div",
                { className: "dsh-env-empty" },
                h("div", null, filter ? "没有匹配的变量。" : "该作用域还没有变量。"),
                scope !== "sys"
                  ? h(
                      "button",
                      {
                        className: "dsh-env-btn primary",
                        style: { marginTop: "10px" },
                        onClick: openAdd,
                      },
                      icon("plus", 14),
                      "写入第一条",
                    )
                  : null,
              )
          : !Array.isArray(data?.effective)
            ? h("div", { className: "dsh-env-empty" }, "当前宿主没有提供合并视图。")
            : filteredEffective.length
              ? h(
                  "table",
                  { className: "dsh-env-table" },
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      h("th", null, "键"),
                      h("th", null, "生效值"),
                      h("th", null, "类型"),
                      h("th", null, "来源链"),
                      h("th", null, "操作"),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    filteredEffective.map((entry) => {
                      const secret = entry.secret === true || entry.kind === "secret";
                      const rawEntry = entries.find(
                        (row) => row.key.toLowerCase() === entry.key.toLowerCase(),
                      );
                      return h(
                        "tr",
                        { key: entry.key },
                        h(
                          "td",
                          { className: "dsh-env-key" },
                          entry.key,
                          entry.owned ? null : badge("继承", "warn"),
                        ),
                        h(
                          "td",
                          {
                            className: "dsh-env-value",
                            title: secret ? "密钥已掩码" : entry.value,
                          },
                          revealed[entry.key] !== undefined
                            ? revealed[entry.key]
                            : entry.masked
                              ? "****"
                              : String(entry.value ?? ""),
                        ),
                        h(
                          "td",
                          null,
                          secret
                            ? badge("密钥", "secret")
                            : entry.kind === "path"
                              ? badge("PATH", "path")
                              : badge(entry.kind || "string"),
                        ),
                        h(
                          "td",
                          null,
                          h(
                            "div",
                            { className: "dsh-env-sourcechain" },
                            (entry.sources || []).map((source) =>
                              h(
                                "span",
                                { className: "dsh-env-badge path", key: source },
                                scopeLabelOf(source),
                              ),
                            ),
                          ),
                        ),
                        h(
                          "td",
                          null,
                          h(
                            "div",
                            { className: "dsh-env-row-actions" },
                            h(
                              "button",
                              {
                                className: "dsh-env-btn ghost",
                                onClick: () => openSources(entry.key),
                              },
                              "来源",
                            ),
                            secret && revealed[entry.key] === undefined
                              ? h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    onClick: () => reveal(entry),
                                  },
                                  "显示",
                                )
                              : h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    title: "复制值",
                                    onClick: () => copyValue(entry),
                                  },
                                  icon("copy", 12),
                                  "复制",
                                ),
                            scope !== "sys" && !entry.owned
                              ? h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    onClick: () => openOverride(entry),
                                  },
                                  "覆盖",
                                )
                              : null,
                            scope !== "sys" && entry.owned && !secret
                              ? h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    onClick: () => openEdit(rawEntry || entry),
                                  },
                                  "编辑",
                                )
                              : null,
                            scope !== "sys" && entry.owned
                              ? h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost danger",
                                    onClick: () => openDelete(rawEntry || entry),
                                  },
                                  "删除",
                                )
                              : null,
                          ),
                        ),
                      );
                    }),
                  ),
                )
              : h(
                  "div",
                  { className: "dsh-env-empty" },
                  filter ? "没有匹配的变量或来源。" : "当前作用域没有合并后的环境变量。",
                ),
      );

      const runtimes = h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "dsh-env-section" },
          h("div", { className: "dsh-env-section-title" }, "运行时与版本"),
          h("span", { className: "dsh-env-muted" }, `${(data?.runtimes || []).length} 个运行时族`),
        ),
        (data?.runtimes || []).length
          ? h(
              "div",
              { className: "dsh-env-runtime-grid" },
              (data.runtimes || []).map((row) =>
                h(
                  "div",
                  { className: "dsh-env-runtime", key: row.id },
                  h(
                    "div",
                    { className: "dsh-env-runtime-top" },
                    h(
                      "div",
                      null,
                      h(
                        "div",
                        { className: "dsh-env-runtime-name" },
                        row.displayName || row.id,
                        badge(row.adapter || "native", "path"),
                      ),
                      h("div", { className: "dsh-env-runtime-meta" }, row.root || "未探测到根目录"),
                    ),
                    h(
                      "div",
                      { style: { display: "flex", gap: "2px", flexWrap: "wrap" } },
                      h(
                        "button",
                        { className: "dsh-env-btn ghost", onClick: () => openVersions(row.id) },
                        "版本",
                      ),
                      h(
                        "button",
                        { className: "dsh-env-btn ghost", onClick: () => openInstall(row.id) },
                        "安装",
                      ),
                    ),
                  ),
                  h(
                    "div",
                    null,
                    h(
                      "div",
                      { className: "dsh-env-muted", style: { marginBottom: "5px" } },
                      "已安装",
                    ),
                    h(
                      "div",
                      { className: "dsh-env-chips" },
                      (row.installed || []).length
                        ? row.installed.map((version) =>
                            h(
                              "button",
                              {
                                className:
                                  "dsh-env-chip" +
                                  ((row.scopeVersion || row.active) === version ? " active" : ""),
                                key: version,
                                title: "使用此版本",
                                onClick: () =>
                                  setModal({
                                    kind: "confirm",
                                    title: `使用 ${row.id} ${version}`,
                                    message: `将 ${scope} 的 PATH 与 ${row.envKey} 指向 ${version}；user 作用域会同步到操作系统。`,
                                    confirmLabel: "切换",
                                    onConfirm: async () => {
                                      await callTool("runtime_use", {
                                        runtimeId: row.id,
                                        version,
                                        scope,
                                      });
                                      planDone(`已切换到 ${row.id} ${version}`);
                                    },
                                  }),
                              },
                              version,
                            ),
                          )
                        : h("span", { className: "dsh-env-muted" }, "尚未安装"),
                    ),
                  ),
                  h(
                    "div",
                    { style: { display: "flex", gap: "8px", alignItems: "center" } },
                    h(
                      "button",
                      {
                        className: "dsh-env-btn",
                        onClick: () => openUse(row),
                        disabled: !(row.installed || []).length,
                      },
                      "使用版本",
                    ),
                    h(
                      "button",
                      {
                        className: "dsh-env-btn ghost",
                        onClick: async () => {
                          try {
                            const detected = await callTool("runtime_detect", {
                              runtimeId: row.id,
                            });
                            notify(
                              detected.found ? `检测到 ${detected.found}` : "未检测到可执行文件",
                            );
                          } catch (reason) {
                            notify(reason.message, "error");
                          }
                        },
                      },
                      "探测",
                    ),
                    row.active
                      ? h("span", { className: "dsh-env-muted" }, `全局默认 ${row.active}`)
                      : null,
                  ),
                ),
              ),
            )
          : h("div", { className: "dsh-env-empty" }, "没有运行时数据。"),
      );

      const snapshots = h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "dsh-env-section" },
          h("div", { className: "dsh-env-section-title" }, "快照与回滚"),
          h("span", { className: "dsh-env-muted" }, "应用变更前自动保存"),
        ),
        (data?.snapshots || []).length
          ? h(
              "table",
              { className: "dsh-env-table" },
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  h("th", null, "引用"),
                  h("th", null, "作用域"),
                  h("th", null, "Revision"),
                  h("th", null, "键数"),
                  h("th", null, "创建时间"),
                  h("th", null, "操作"),
                ),
              ),
              h(
                "tbody",
                null,
                data.snapshots.map((row) =>
                  h(
                    "tr",
                    { key: row.ref },
                    h("td", { className: "dsh-env-key" }, row.ref),
                    h("td", null, row.scope),
                    h("td", null, String(row.revision)),
                    h("td", null, String(row.keys)),
                    h(
                      "td",
                      { className: "dsh-env-muted" },
                      new Date(row.createdAt).toLocaleString(),
                    ),
                    h(
                      "td",
                      null,
                      h(
                        "button",
                        { className: "dsh-env-btn ghost danger", onClick: () => openRollback(row) },
                        "回滚",
                      ),
                    ),
                  ),
                ),
              ),
            )
          : h("div", { className: "dsh-env-empty" }, "还没有快照。首次应用变更后会自动生成。"),
      );

      const diagnosticsView = h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "dsh-env-section" },
          h(
            "div",
            { className: "dsh-env-section-title" },
            "环境体检",
            errors ? badge(`${errors} 错误`, "error") : null,
            warnings ? badge(`${warnings} 警告`, "warn") : null,
          ),
          h(
            "button",
            { className: "dsh-env-btn", onClick: openFix, disabled: scope === "sys" },
            "修复 PATH 重复",
          ),
        ),
        diagnostics.length
          ? diagnostics.map((row, index) =>
              h(
                "div",
                { className: "dsh-env-diag", key: index },
                h("span", { className: "dsh-env-diag-dot " + row.severity }),
                h(
                  "div",
                  { className: "dsh-env-diag-body" },
                  h("div", { className: "dsh-env-diag-msg" }, row.message),
                  h(
                    "div",
                    { className: "dsh-env-diag-meta" },
                    `${row.scope} · ${row.code}` + (row.key ? ` · ${row.key}` : ""),
                  ),
                  row.fix ? h("div", { className: "dsh-env-diag-meta" }, "建议：" + row.fix) : null,
                ),
              ),
            )
          : h("div", { className: "dsh-env-empty" }, "当前作用域没有诊断项。"),
        h(
          "div",
          { className: "dsh-env-section" },
          h("div", { className: "dsh-env-section-title" }, "导出"),
          h(
            "button",
            {
              className: "dsh-env-btn",
              onClick: async () => {
                try {
                  const result = await callTool("env_export", { scope });
                  notify(`已导出 ${result.keys} 个键：${result.path}`);
                } catch (reason) {
                  notify(reason.message, "error");
                }
              },
            },
            "导出当前作用域",
          ),
        ),
        h(
          "div",
          { className: "dsh-env-empty" },
          "导出文件写入 DSH 数据目录的 exports/，默认掩码所有密钥。",
        ),
      );

      const tabs = [
        ["overview", "总览"],
        ["variables", "变量"],
        ["runtimes", "运行时"],
        ["snapshots", "快照"],
        ["diagnostics", "体检"],
      ];

      return h(
        "div",
        { className: "dsh-env-root" },
        h(
          "div",
          { className: "dsh-env-head" },
          h(
            "div",
            null,
            h(
              "div",
              { className: "dsh-env-title" },
              h("span", { className: "dsh-env-mark" }, icon("terminal", 17)),
              "环境与运行时",
              h("span", { className: "dsh-env-badge" }, "v" + (data?.version || "…")),
            ),
            h(
              "div",
              { className: "dsh-env-sub" },
              "六层作用域叠加，PATH 与运行时版本可追踪、可回滚；web 面板只经本机回环 API 调用已注册工具。",
            ),
          ),
          h(
            "div",
            { className: "dsh-env-actions" },
            loading ? h("span", { className: "dsh-env-spin", style: { color: ACCENT } }) : null,
            h(
              "button",
              { className: "dsh-env-btn", onClick: load, disabled: loading },
              icon("refresh", 14),
              "刷新",
            ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-tabs", role: "tablist", "aria-label": "环境面板视图" },
          tabs.map(([id, label]) =>
            h(
              "button",
              {
                key: id,
                type: "button",
                role: "tab",
                "aria-selected": tab === id,
                className: "dsh-env-tab" + (tab === id ? " active" : ""),
                onClick: () => setTab(id),
              },
              label,
            ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-scroll" },
          error ? h("div", { className: "dsh-env-banner" }, error) : null,
          scopeChips,
          !data && !error
            ? h("div", { className: "dsh-env-empty" }, "正在读取环境状态…")
            : tab === "overview"
              ? overview
              : tab === "variables"
                ? variables
                : tab === "runtimes"
                  ? runtimes
                  : tab === "snapshots"
                    ? snapshots
                    : diagnosticsView,
        ),
        modal?.kind === "edit"
          ? h(EditModal, {
              scope: modal.scope,
              initial: modal.initial,
              title: modal.title,
              onClose: () => setModal(null),
              onPlan: openPlan,
            })
          : null,
        modal?.kind === "plan"
          ? h(PlanModal, {
              plan: modal.plan,
              title: modal.title,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "confirm"
          ? h(ConfirmModal, { ...modal, onClose: () => setModal(null) })
          : null,
        modal?.kind === "versions"
          ? h(VersionsModal, {
              runtimeId: modal.runtimeId,
              onClose: () => setModal(null),
              onChanged: load,
            })
          : null,
        modal?.kind === "install"
          ? h(InstallModal, {
              runtimeId: modal.runtimeId,
              onClose: () => setModal(null),
              onDone: (result) =>
                planDone(`已安装 ${result?.runtimeId || modal.runtimeId} ${result?.version || ""}`),
            })
          : null,
        modal?.kind === "use"
          ? h(UseModal, {
              runtimeId: modal.runtimeId,
              versions: modal.versions,
              scope: modal.scope,
              onClose: () => setModal(null),
              onDone: planDone,
            })
          : null,
        modal?.kind === "sources"
          ? h(SourcesModal, {
              scope: modal.scope,
              keyName: modal.keyName,
              onClose: () => setModal(null),
            })
          : null,
        h(Toast, { toast }),
      );
    }

    function InstallModal({ runtimeId, onClose, onDone }) {
      const [version, setVersion] = useState("");
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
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
          setError(reason.message);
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
          h("label", null, "版本"),
          h("input", {
            className: "dsh-env-input",
            value: version,
            placeholder: "例如 24.11.0",
            onChange: (event) => setVersion(event.target.value),
            autoFocus: true,
          }),
        ),
        h(
          "div",
          { className: "dsh-env-muted" },
          "安装交给 nvm / pyenv / rustup 或官方二进制下载；不会修改管理器全局默认版本。",
        ),
        error
          ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error)
          : null,
      );
    }

    function UseModal({ runtimeId, versions, scope, onClose, onDone }) {
      const [version, setVersion] = useState(versions[0] || "");
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const submit = async () => {
        setBusy(true);
        setError("");
        try {
          await callTool("runtime_use", { runtimeId, version, scope });
          onDone(`已将 ${scope} 切换到 ${runtimeId} ${version}`);
        } catch (reason) {
          setError(reason.message);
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
              { className: "dsh-env-btn primary", onClick: submit, disabled: busy || !version },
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
              onChange: (event) => setVersion(event.target.value),
            },
            versions.map((item) => h("option", { key: item, value: item }, item)),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-muted" },
          "只修改目标作用域的 PATH 与运行时 home，不改管理器默认值。",
        ),
        error
          ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error)
          : null,
      );
    }

    function apply(ctx) {
      const disposeStyle = ensureStyles();
      const disposers = [];
      const renderIcon = (props) => {
        const size = props && props.size ? props.size : 18;
        return h(
          "span",
          {
            style: {
              width: size,
              height: size,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            },
          },
          icon("terminal", size - 2),
        );
      };
      const sidebar = ctx.slots.inject("sidebar.panellist", () => {
        const dispose = ctx.slots.register(
          {
            name: "sidebar.panellist",
            id: PANEL_ID,
            label: () => "环境",
            order: 64,
          },
          renderIcon,
        );
        disposers.push(dispose);
      });
      const main = ctx.slots.inject("main", () => {
        const dispose = ctx.slots.register(
          {
            name: "main",
            key: PANEL_ID,
          },
          () => h(App),
        );
        disposers.push(dispose);
      });
      return () => {
        try {
          sidebar?.();
          main?.();
        } finally {
          for (const dispose of disposers) dispose();
          disposeStyle();
        }
      };
    }

    return { inject: ["slots", "layout"], apply };
  },
});
