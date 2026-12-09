import { describe, expect, it } from "vitest";
import { createI18n, normalizeLocale, translate } from "../src/client/i18n.js";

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
