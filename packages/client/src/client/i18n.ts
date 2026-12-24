/** Minimal, dependency-free locale dictionary for the panel shell. */
import { EN_MESSAGES } from "./i18n-en.js";
import { ZH_MESSAGES } from "./i18n-zh.js";

export type Locale = "zh" | "en";

type Vars = Record<string, string | number>;

export const MESSAGES: Record<Locale, Record<string, string>> = {
  zh: ZH_MESSAGES,
  en: EN_MESSAGES,
};

/** Accept a browser language tag or a saved preference. */
export function normalizeLocale(value: unknown): Locale {
  return String(value ?? "")
    .toLowerCase()
    .startsWith("en")
    ? "en"
    : "zh";
}

/** Translate one key, substituting `{name}` placeholders. */
export function translate(locale: Locale, key: string, vars: Vars = {}): string {
  const text = MESSAGES[locale][key] ?? MESSAGES.zh[key] ?? key;
  return text.replace(/\{([A-Za-z0-9_]+)\}/gu, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

export interface I18n {
  getLocale(): Locale;
  setLocale(next: Locale): Locale;
  toggle(): Locale;
  t(key: string, vars?: Vars): string;
}

/** Build a locale store that persists the choice when storage is available. */
export function createI18n(
  options: { language?: string; storage?: Pick<Storage, "getItem" | "setItem"> } = {},
): I18n {
  let current: Locale;
  try {
    current = normalizeLocale(
      options.storage?.getItem("dsh-env.locale") ?? options.language ?? "zh",
    );
  } catch {
    current = normalizeLocale(options.language);
  }
  const save = (next: Locale): Locale => {
    current = next;
    try {
      options.storage?.setItem("dsh-env.locale", next);
    } catch {
      // Private mode may reject storage writes; the in-memory choice still works.
    }
    return current;
  };
  return {
    getLocale: () => current,
    setLocale: save,
    toggle: () => save(current === "zh" ? "en" : "zh"),
    t: (key, vars) => translate(current, key, vars),
  };
}
