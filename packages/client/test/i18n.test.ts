import { describe, expect, it, vi } from "vitest";
import { createI18n, normalizeLocale, translate } from "../src/client/i18n.js";
import { hostLocaleOf } from "../src/client/main.js";
import { TEXT_EN, translateText } from "../src/client/text.js";
import { createUi } from "../src/client/ui.js";

describe("panel i18n", () => {
  it("normalizes browser language tags and falls back to Chinese", () => {
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("EN")).toBe("en");
    expect(normalizeLocale("zh-CN")).toBe("zh");
    expect(normalizeLocale(undefined)).toBe("zh");
  });

  it("translates keys with placeholders and preserves unknown keys", () => {
    expect(translate("zh", "app.refresh")).toBe("刷新");
    expect(translate("en", "app.title")).toBe("Environment & runtimes");
    expect(translate("en", "scope.project")).toBe("Project");
    expect(translate("en", "missing.key")).toBe("missing.key");
    expect(translate("en", "app.languageTitle", { name: "x" })).toBe("切换到中文");
  });

  it("switches, persists and toggles the locale", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const i18n = createI18n({ language: "en-GB", storage });
    expect(i18n.getLocale()).toBe("en");
    expect(i18n.t("app.tab.overview")).toBe("Overview");
    expect(i18n.setLocale("zh")).toBe("zh");
    expect(values.get("dsh-env.locale")).toBe("zh");
    expect(i18n.toggle()).toBe("en");
    expect(values.get("dsh-env.locale")).toBe("en");
  });
});

describe("host locale bridge", () => {
  it("registers the namespace, binds host translation and follows host switches", () => {
    let active = "en";
    const dispose = vi.fn();
    let notify = () => {};
    const ctx = {
      locale: {
        register: vi.fn(() => dispose),
        bind: () => (key: string) => `host:${key}`,
        getSnapshot: () => ({ active }),
        setLocale: (next: string) => {
          active = next;
          notify();
        },
        subscribe: (fn: () => void) => {
          notify = fn;
          return () => {
            notify = () => {};
          };
        },
      },
    };
    const host = hostLocaleOf(ctx);
    expect(ctx.locale.register).toHaveBeenCalledWith("dsh.env", {
      zh: expect.any(Object),
      en: expect.any(Object),
    });
    expect(host.ui?.t("app.title")).toBe("host:app.title");
    expect(host.ui?.getLocale()).toBe("en");
    const seen: string[] = [];
    const stop = host.ui?.subscribe?.(() => seen.push(host.ui!.getLocale()));
    expect(host.ui?.setLocale("zh")).toBe("zh");
    expect(active).toBe("zh");
    expect(seen).toEqual(["zh"]);
    stop?.();
    expect(host.ui?.toggle()).toBe("en");
    expect(active).toBe("en");
    host.dispose?.();
    expect(dispose).toHaveBeenCalled();
  });

  it("routes locale registration through ctx.effect when available", () => {
    const dispose = vi.fn();
    const effect = vi.fn((factory: () => () => void) => factory());
    const ctx = {
      locale: {
        register: vi.fn(() => dispose),
        bind: () => (key: string) => key,
        getSnapshot: () => ({ active: "en" }),
      },
    };
    const host = hostLocaleOf(ctx, effect);
    expect(effect).toHaveBeenCalledWith(
      expect.any(Function),
      "dsh-env-client: locale dictionaries",
    );
    expect(host.dispose).toBeUndefined();
    const cleanup = effect.mock.results[0]?.value;
    expect(typeof cleanup).toBe("function");
    (cleanup as () => void)();
    expect(dispose).toHaveBeenCalled();
  });

  it("falls back when the host has no locale service", () => {
    expect(hostLocaleOf({})).toEqual({});
    expect(hostLocaleOf({ locale: {} })).toEqual({});
  });
});

describe("full-page text catalogue", () => {
  it("translates exact literals and preserves surrounding whitespace", () => {
    expect(TEXT_EN["安装"]).toBe("Install");
    expect(TEXT_EN["安装路径"]).toBe("Install path");
    expect(TEXT_EN["环境变量"]).toBe("Environment variables");
    expect(translateText(" 安装 ")).toBe(" Install ");
    expect(translateText("尚未安装")).toBe("Not installed");
    expect(translateText("未知文案")).toBe("未知文案");
  });

  it("translates count and title patterns", () => {
    expect(translateText("12 个键")).toBe("12 keys");
    expect(translateText("3 个运行时族")).toBe("3 runtime families");
    expect(translateText("删除 FOO")).toBe("Delete FOO");
    expect(translateText("版本锁定 · node")).toBe("Version lock · node");
    expect(translateText("5 条")).toBe("5 entries");
  });

  it("wraps createElement children and accessible props", () => {
    const ReactStub = {
      createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
        type,
        props,
        children,
      }),
    } as unknown as typeof import("react");
    const locale = {
      t: (key: string) => key,
      getLocale: () => "en" as const,
      setLocale: () => "en" as const,
      toggle: () => "en" as const,
    };
    const ui = createUi(ReactStub, locale);
    const node = ui.h("button", { title: "安装" }, " 安装 ") as unknown as {
      props: Record<string, string>;
      children: string[];
    };
    expect(node.props.title).toBe("Install");
    expect(node.children[0]).toBe(" Install ");
    const cell = ui.h("td", null, "安装") as unknown as { children: string[] };
    expect(cell.children[0]).toBe("安装");
  });
});
