const SEMVER = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?/;

/** Extract the first semantic version from text. */
export function parseVersion(text: string): string | undefined {
  return text.match(SEMVER)?.[1];
}

/** Compare two semantic versions; returns -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const split = (value: string): { core: number[]; pre: string[] } => {
    let text = value.trim().replace(/^v/iu, "");
    const plus = text.indexOf("+");
    if (plus >= 0) text = text.slice(0, plus);
    const dash = text.indexOf("-");
    const coreText = dash >= 0 ? text.slice(0, dash) : text;
    const preText = dash >= 0 ? text.slice(dash + 1) : "";
    return {
      core: coreText.split(".").map((part) => Number.parseInt(part, 10) || 0),
      pre: preText ? preText.split(".") : [],
    };
  };
  const compareIdentifier = (left: string, right: string): number => {
    const leftNumeric = /^\d+$/u.test(left);
    const rightNumeric = /^\d+$/u.test(right);
    if (leftNumeric && rightNumeric) {
      const diff = Number(left) - Number(right);
      return diff === 0 ? 0 : diff > 0 ? 1 : -1;
    }
    // SemVer: numeric identifiers always sort below alphanumeric ones.
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (left === right) return 0;
    return left > right ? 1 : -1;
  };
  const left = split(a);
  const right = split(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index += 1) {
    const leftPart = left.pre[index];
    const rightPart = right.pre[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const diff = compareIdentifier(leftPart, rightPart);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Sort versions from newest to oldest. */
export function sortVersions<T extends { version: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => compareVersions(b.version, a.version));
}

/** One row accepted by {@link selectVersion}. */
export interface VersionCandidate {
  version: string;
  /** Node-style LTS codename, or true when the index only exposes a flag. */
  lts?: string | boolean;
  channel?: string;
}

/** How a version request was interpreted. */
export type VersionMatch = "exact" | "prefix" | "lts" | "latest" | "stable" | "channel";

/** Resolve `20.11.0`, `20.x`, `lts`, `latest` or a channel against candidate rows. */
export function selectVersion<T extends VersionCandidate>(
  rows: readonly T[],
  request: string,
  options: { prerelease?: boolean } = {},
): { row: T; matchedBy: VersionMatch } | undefined {
  const wanted = request.trim().toLowerCase();
  if (!wanted) return undefined;
  const sorted = sortVersions([...rows]);
  const stable = (row: T): boolean => options.prerelease === true || !row.version.includes("-");
  const exact = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(wanted);
  if (exact) {
    const version = exact[1]!;
    const row = sorted.find((item) => item.version === version);
    return row ? { row, matchedBy: "exact" } : undefined;
  }
  if (wanted === "latest") {
    const row = sorted.find((item) => stable(item) && (!item.channel || item.channel === "latest"));
    return row ? { row, matchedBy: "latest" } : undefined;
  }
  if (wanted === "lts") {
    const row = sorted.find((item) => stable(item) && item.lts !== undefined && item.lts !== false);
    return row ? { row, matchedBy: "lts" } : undefined;
  }
  if (wanted === "stable") {
    const row = sorted.find((item) => stable(item));
    return row ? { row, matchedBy: "stable" } : undefined;
  }
  if (/^[a-z][a-z0-9-]*$/.test(wanted)) {
    const row = sorted.find((item) => (item.channel ?? "").toLowerCase() === wanted);
    return row ? { row, matchedBy: "channel" } : undefined;
  }
  const prefix = wanted
    .replace(/^v/, "")
    .replace(/[.*x]$/, "")
    .replace(/\.$/, "");
  if (!/^\d+(?:\.\d+)?$/.test(prefix)) return undefined;
  const row = sorted.find((item) => stable(item) && item.version.startsWith(`${prefix}.`));
  return row ? { row, matchedBy: "prefix" } : undefined;
}
