import type * as ReactNS from "react";
import type { AnyProps, ConfigConflictFieldView, Locale, Ui } from "./types.js";
import { conflictFields, errorText } from "./types.js";
import { ACCENT, CSS, PANEL_ID } from "./constants.js";
import { createApiClient } from "./api.js";
import { createI18n } from "./i18n.js";
import { translateText } from "./text.js";

export { apiUrl, sessionIdFromBase } from "./api.js";

/** Locale surface shared with the host locale service. */
export interface UiLocale {
  t: (key: string, vars?: Record<string, string | number>) => string;
  getLocale: () => Locale;
  setLocale: (locale: Locale) => Locale;
  toggle: () => Locale;
  subscribe?: (fn: () => void) => () => void;
}

export function createUi(React: typeof ReactNS, locale?: UiLocale): Ui {
  const baseH = React.createElement;
  const { useCallback, useEffect, useMemo, useState } = React;
  const storage =
    typeof localStorage === "undefined"
      ? undefined
      : {
          getItem: (key: string) => localStorage.getItem(key),
          setItem: (key: string, value: string) => localStorage.setItem(key, value),
        };
  const i18n = locale ?? createI18n({ storage });
  const t = i18n.t;

  const DATA_TAGS = new Set(["td", "code", "pre", "option", "textarea"]);
  const translateChild = (child: unknown, type: unknown): unknown => {
    if (typeof child === "string") {
      if (i18n.getLocale() === "zh") return child;
      if (typeof type === "string" && DATA_TAGS.has(type)) return child;
      return translateText(child);
    }
    if (Array.isArray(child)) return child.map((item) => translateChild(item, type));
    return child;
  };
  const h = ((type: unknown, props: unknown, ...children: unknown[]) => {
    let nextProps = props;
    if (props && typeof props === "object") {
      nextProps = { ...(props as Record<string, unknown>) };
      for (const key of ["title", "placeholder", "aria-label", "alt"]) {
        const value = (nextProps as Record<string, unknown>)[key];
        if (typeof value === "string" && i18n.getLocale() !== "zh") {
          (nextProps as Record<string, unknown>)[key] = translateText(value);
        }
      }
    }
    return baseH(
      type as ReactNS.ElementType,
      nextProps as ReactNS.Attributes | null,
      ...(children.map((child) => translateChild(child, type)) as ReactNS.ReactNode[]),
    );
  }) as typeof ReactNS.createElement;

  function ensureStyles() {
    if (document.getElementById("dsh-env-style")) return () => {};
    const style = document.createElement("style");
    style.id = "dsh-env-style";
    style.textContent = CSS;
    document.head.appendChild(style);
    return () => style.remove();
  }

  const api = createApiClient();
  const { request, subscribeChanges } = api;
  const conflictListeners = new Set<(fields: ConfigConflictFieldView[], reason: unknown) => void>();
  /** Topmost modal owns Escape and Tab; nested confirmations must not close their parent. */
  const modalStack: symbol[] = [];

  /**
   * Every component calls through this seam, so a conflict raised by a modal
   * reaches the same global resolver as one raised by a page action.
   */
  async function callTool<T = any>(
    name: string,
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<T> {
    try {
      return await api.callTool<T>(name, args, options);
    } catch (reason) {
      const fields = conflictFields(reason);
      if (fields.length > 0) {
        for (const listener of conflictListeners) listener(fields, reason);
      }
      throw reason;
    }
  }

  function subscribeConfigConflict(
    listener: (fields: ConfigConflictFieldView[], reason: unknown) => void,
  ): () => void {
    conflictListeners.add(listener);
    return () => {
      conflictListeners.delete(listener);
    };
  }

  function icon(name: string, size?: number): ReactNS.ReactNode {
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
    if (name === "external")
      return h(
        "svg",
        common,
        h("path", { d: "M14 4h6v6" }),
        h("path", { d: "M20 4 10 14" }),
        h("path", { d: "M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5" }),
      );
    if (name === "message")
      return h(
        "svg",
        common,
        h("path", { d: "M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" }),
        h("path", { d: "M8 9h8M8 13h5" }),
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
    if (name === "upload")
      return h(
        "svg",
        common,
        h("path", { d: "M12 16V4M8 8l4-4 4 4" }),
        h("path", { d: "M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" }),
      );
    if (name === "download")
      return h(
        "svg",
        common,
        h("path", { d: "M12 4v12M8 12l4 4 4-4" }),
        h("path", { d: "M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" }),
      );
    if (name === "lock")
      return h(
        "svg",
        common,
        h("rect", { x: 4, y: 10, width: 16, height: 11, rx: 2 }),
        h("path", { d: "M8 10V7a4 4 0 0 1 8 0v3" }),
      );
    if (name === "eye")
      return h(
        "svg",
        common,
        h("path", { d: "M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" }),
        h("circle", { cx: 12, cy: 12, r: 3 }),
      );
    if (name === "wrench")
      return h(
        "svg",
        common,
        h("path", { d: "M14 6a4 4 0 0 1 5 5l-8 8-3-3 8-8" }),
        h("path", { d: "M7 4 4 7l3 3 3-3z" }),
      );
    if (name === "history")
      return h(
        "svg",
        common,
        h("path", { d: "M3 12a9 9 0 1 0 3-6.7" }),
        h("path", { d: "M3 4v5h5M12 8v4l3 2" }),
      );
    return h("svg", common, h("circle", { cx: 12, cy: 12, r: 9 }));
  }

  function badge(text: string, className?: string): ReactNS.ReactNode {
    return h("span", { className: "dsh-env-badge " + (className || "") }, text);
  }

  function scopeLabelOf(id: string): string {
    const kind = String(id).split(":")[0] ?? "";
    const key = `scope.${kind}`;
    const label = t(key);
    if (kind === "project" && String(id).startsWith("project:")) {
      return `${label === key ? "Project" : label} · ${String(id).slice("project:".length)}`;
    }
    return label === key ? id : label;
  }

  function Modal({ title, onClose, children, footer, wide, dismissible }: AnyProps) {
    const panel = React.useRef<HTMLDivElement | null>(null);
    const onCloseRef = React.useRef(onClose);
    onCloseRef.current = onClose;
    const dismissibleRef = React.useRef(true);
    dismissibleRef.current = dismissible !== false;
    useEffect(() => {
      const previous = document.activeElement;
      const token = Symbol("dsh-env-modal");
      modalStack.push(token);
      // Preserve an autoFocus field inside the dialog; otherwise focus the
      // dialog container so Escape/Tab work immediately.
      const current = document.activeElement;
      if (!panel.current?.contains(current) || current === panel.current) {
        panel.current?.focus();
      }
      const focusables = (): HTMLElement[] => {
        const root = panel.current;
        if (!root) return [];
        return Array.from(
          root.querySelectorAll<HTMLElement>(
            'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
          ),
        ).filter((item) => !item.hasAttribute("hidden") && item.getClientRects().length > 0);
      };
      const handler = (event: KeyboardEvent) => {
        // Inputs that consume Escape to clear a filter call preventDefault();
        // that must not also dismiss the dialog hosting them.
        if (event.defaultPrevented) return;
        if (modalStack[modalStack.length - 1] !== token) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          if (!dismissibleRef.current) {
            event.preventDefault();
            return;
          }
          onCloseRef.current();
          return;
        }
        if (event.key !== "Tab") return;
        const list = focusables();
        if (list.length === 0) {
          event.preventDefault();
          panel.current?.focus();
          return;
        }
        const first = list[0]!;
        const last = list[list.length - 1]!;
        const activeElement = document.activeElement;
        if (event.shiftKey) {
          if (
            activeElement === first ||
            activeElement === panel.current ||
            !panel.current?.contains(activeElement)
          ) {
            event.preventDefault();
            last.focus();
          }
        } else if (activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      };
      window.addEventListener("keydown", handler);
      return () => {
        window.removeEventListener("keydown", handler);
        const index = modalStack.lastIndexOf(token);
        if (index >= 0) modalStack.splice(index, 1);
        if (previous instanceof HTMLElement) previous.focus();
      };
    }, []);
    const requestClose = () => {
      if (dismissibleRef.current) onCloseRef.current();
    };
    return h(
      "div",
      {
        className: "dsh-env-overlay",
        onMouseDown: (event: ReactNS.MouseEvent<HTMLDivElement>) => {
          if (event.target === event.currentTarget) requestClose();
        },
      },
      h(
        "div",
        {
          className: "dsh-env-modal",
          role: "dialog",
          "aria-modal": "true",
          "aria-label": title,
          tabIndex: -1,
          ref: panel,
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
              onClick: requestClose,
              disabled: dismissible === false,
              "aria-label": t("common.close"),
              title: t("common.close"),
            },
            icon("x"),
          ),
        ),
        h("div", { className: "dsh-env-modal-body" }, children),
        footer ? h("div", { className: "dsh-env-modal-foot" }, footer) : null,
      ),
    );
  }

  function ConfirmModal({ title, message, confirmLabel, danger, onClose, onConfirm }: AnyProps) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = React.useRef(false);
    const run = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        await onConfirm();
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
        title,
        onClose,
        dismissible: !busy,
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
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  function Toast({ toast }: AnyProps) {
    if (!toast) return null;
    return h(
      "div",
      {
        className: "dsh-env-toast" + (toast.kind === "error" ? " error" : ""),
        role: toast.kind === "error" ? "alert" : "status",
        "aria-live": toast.kind === "error" ? "assertive" : "polite",
      },
      toast.text,
    );
  }

  function formatTime(value: unknown): string {
    if (!value) return "—";
    const date = new Date(value as string | number | Date);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString("zh-CN", { hour12: false });
  }

  function downloadText(filename: string, text: string): void {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return {
    React,
    h,
    useCallback,
    useEffect,
    useMemo,
    useState,
    request,
    callTool,
    subscribeChanges,
    subscribeConfigConflict,
    ensureStyles,
    icon,
    badge,
    scopeLabelOf,
    t,
    getLocale: i18n.getLocale,
    setLocale: i18n.setLocale,
    toggleLocale: i18n.toggle,
    subscribeLocale: locale?.subscribe,
    Modal,
    ConfirmModal,
    Toast,
    formatTime,
    downloadText,
    PANEL_ID,
    ACCENT,
  };
}
