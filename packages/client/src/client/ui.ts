import type * as ReactNS from "react";
import type { AnyProps, AnyRecord, Locale, Ui } from "./types.js";
import { errorText } from "./types.js";
import { ACCENT, CSS, PANEL_ID } from "./constants.js";
import { createI18n } from "./i18n.js";
import { translateText } from "./text.js";

/** Locale surface shared with the host locale service. */
export interface UiLocale {
  t: (key: string, vars?: Record<string, string | number>) => string;
  getLocale: () => Locale;
  setLocale: (locale: Locale) => Locale;
  toggle: () => Locale;
  subscribe?: (fn: () => void) => () => void;
}

/** Resolve an API path against the app origin, never the current route. */
export function apiUrl(path: string, base: string): string {
  return new URL(path.startsWith("/") ? path : `/${path}`, base).toString();
}

/**
 * Read the DSH session id from a `/session/<id>` page. The API itself stays
 * origin-relative; this id travels in a custom header so the server can pick
 * the matching session instead of the panel-wide last activation.
 */
export function sessionIdFromBase(base: string): string | undefined {
  try {
    const match = /\/session\/([^/?#]+)/u.exec(new URL(base).pathname);
    if (!match) return undefined;
    const id = decodeURIComponent(match[1]!);
    return id.length > 0 && id.length <= 128 ? id : undefined;
  } catch {
    return undefined;
  }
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

  const responseCache = new Map<string, { etag: string; data: unknown }>();

  async function request<T = any>(path: string, init?: RequestInit): Promise<T> {
    const url = apiUrl(path, document.baseURI);
    const method = (init?.method ?? "GET").toUpperCase();
    const session = sessionIdFromBase(document.baseURI);
    // A panel page lives under `/session/<id>`; the API stays at the origin,
    // so the session marker must travel as a header to keep the cache and
    // project resolution scoped to this session.
    const cacheKey = session ? `${url}#${session}` : url;
    const cached = method === "GET" ? responseCache.get(cacheKey) : undefined;
    const headers = new Headers(init?.headers);
    // DSH Desktop's dsh-app:// protocol drops Origin and Sec-Fetch-* headers
    // while forwarding. This marker is a custom header, so a cross-site form
    // or no-cors fetch cannot set it; the server still requires loopback.
    if (!headers.has("x-dsh-env-desktop")) headers.set("x-dsh-env-desktop", "1");
    if (session && !headers.has("x-dsh-env-session")) {
      headers.set("x-dsh-env-session", session);
    }
    if (cached && !headers.has("if-none-match")) headers.set("if-none-match", cached.etag);
    const response = await fetch(url, {
      cache: "no-store",
      ...init,
      headers,
    });
    if (response.status === 304 && cached) return cached.data as T;
    let body: { ok?: boolean; error?: { message?: string }; data?: unknown };
    try {
      const parsed: unknown = await response.json();
      if (!parsed || typeof parsed !== "object") {
        throw new Error(`接口返回了非对象内容（HTTP ${response.status}）`);
      }
      body = parsed as typeof body;
    } catch (reason) {
      if (reason instanceof Error && reason.message.startsWith("接口返回了非对象内容"))
        throw reason;
      throw new Error(`接口返回了非 JSON 内容（HTTP ${response.status}）`);
    }
    if (!response.ok || body?.ok === false) {
      throw new Error(body?.error?.message || `请求失败（HTTP ${response.status}）`);
    }
    const etag = response.headers.get("etag");
    if (method === "GET" && etag) responseCache.set(cacheKey, { etag, data: body.data });
    return body.data as T;
  }

  const callTool = async <T = any>(name: string, args?: AnyRecord): Promise<T> => {
    const result = await request<T>("api/dsh-env/tool", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, args }),
    });
    responseCache.clear();
    return result;
  };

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

  function Modal({ title, onClose, children, footer, wide }: AnyProps) {
    const panel = React.useRef<HTMLDivElement | null>(null);
    const onCloseRef = React.useRef(onClose);
    onCloseRef.current = onClose;
    useEffect(() => {
      const previous = document.activeElement;
      panel.current?.focus();
      const handler = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCloseRef.current();
        }
      };
      window.addEventListener("keydown", handler);
      return () => {
        window.removeEventListener("keydown", handler);
        if (previous instanceof HTMLElement) previous.focus();
      };
    }, []);
    return h(
      "div",
      {
        className: "dsh-env-overlay",
        onMouseDown: (event: ReactNS.MouseEvent<HTMLDivElement>) => {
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
              onClick: onClose,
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
    const run = async () => {
      setBusy(true);
      setError("");
      try {
        await onConfirm();
        setBusy(false);
      } catch (reason) {
        setError(errorText(reason));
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
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  function Toast({ toast }: AnyProps) {
    if (!toast) return null;
    return h(
      "div",
      {
        className: "dsh-env-toast" + (toast.kind === "error" ? " error" : ""),
        role: "status",
        "aria-live": "polite",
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
