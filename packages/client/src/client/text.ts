/**
 * Literal UI text catalogue used by the panel renderer.
 *
 * The panel historically used Chinese literals inline. To translate the whole
 * UI without touching every call site, `createUi` passes text nodes through
 * `translateText`; keys below are the exact literals, values are English.
 * Dynamic strings with interpolated values are handled by `translateText`.
 */
import { TEXT_EXTRA, TEXT_MORE_PATTERNS } from "./text-more.js";
import { TEXT_EN_BASE } from "./text-en-base.js";
import { TEXT_EN_2 } from "./text-en-2.js";
import { TEXT_EN_3 } from "./text-en-3.js";
import { TEXT_EN_4 } from "./text-en-4.js";
import { TEXT_PATTERNS } from "./text-patterns.js";

export const TEXT_EN: Record<string, string> = {
  ...TEXT_EN_BASE,
  ...TEXT_EN_2,
  ...TEXT_EN_3,
  ...TEXT_EXTRA,
  ...TEXT_EN_4,
};

/** Translate one rendered text node, preserving surrounding whitespace. */
export function translateText(value: string): string {
  const leading = /^\s*/u.exec(value)?.[0] ?? "";
  const trailing = /\s*$/u.exec(value)?.[0] ?? "";
  const core = value.slice(leading.length, value.length - trailing.length);
  if (!core) return value;
  const exact = TEXT_EN[core];
  if (exact) return leading + exact + trailing;
  for (const [pattern, replacement] of [...TEXT_PATTERNS, ...TEXT_MORE_PATTERNS]) {
    if (pattern.test(core)) return leading + core.replace(pattern, replacement) + trailing;
  }
  return value;
}
