/**
 * Normalize a runtime path for display-side comparisons only.
 * Backslashes become forward slashes and trailing separators are trimmed so
 * Windows/macOS/Linux roots reported by different adapters compare cleanly.
 */
export function normalizeUiPath(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  const unified = trimmed.replace(/\\/gu, "/");
  return unified.length > 1 ? unified.replace(/\/+$/u, "") : unified;
}

function windowsDrive(path: string): boolean {
  return /^[A-Za-z]:\//u.test(path);
}

/** True when two paths point at the same location (case-insensitive for drive paths). */
export function sameUiPath(left: unknown, right: unknown): boolean {
  const a = normalizeUiPath(left);
  const b = normalizeUiPath(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return windowsDrive(a) && windowsDrive(b) && a.toLowerCase() === b.toLowerCase();
}

/** True when `path` is `root` itself or lives underneath it. */
export function isUiPathWithin(path: unknown, root: unknown): boolean {
  const p = normalizeUiPath(path);
  const r = normalizeUiPath(root);
  if (!p || !r) return false;
  if (sameUiPath(p, r)) return true;
  const windows = windowsDrive(p) && windowsDrive(r);
  const haystack = windows ? p.toLowerCase() : p;
  const prefix = (windows ? r.toLowerCase() : r) + "/";
  return haystack.startsWith(prefix);
}
