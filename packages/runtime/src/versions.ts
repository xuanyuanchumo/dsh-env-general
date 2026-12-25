const SEMVER = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?/;
const EXACT_SEMVER = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?$/u;

/** Extract the first semantic version from text. */
export function parseVersion(text: string): string | undefined {
  return text.match(SEMVER)?.[1];
}

/**
 * Parse one exact semantic version whose whole input is the version. Unlike
 * {@link parseVersion}, which extracts a version from arbitrary command output,
 * this rejects ranges and prose (`^1.2.0`, `>=1.2.0`, `foo-1.2.0`).
 */
export function parseExactVersion(text: string): string | undefined {
  return EXACT_SEMVER.exec(text.trim())?.[1];
}

const NAME_PATTERNS: Record<string, RegExp> = {
  java: /(?:jdk|java)[-_\s]?v?(\d+(?:\.\d+){0,2})(?:$|[-_\s])/iu,
  python: /^python[-_\s]?v?((?:\d+\.\d+(?:\.\d+)?)|\d{2,3})(?:$|[-_\s])/iu,
  go: /^go[-_\s]?v?(\d+(?:\.\d+){0,2})(?:$|[-_\s])/iu,
  gradle: /^gradle[-_\s]?v?(\d+(?:\.\d+){1,2})(?:$|[-_\s])/iu,
  maven: /^(?:apache-)?maven[-_\s]?v?(\d+(?:\.\d+){1,2})(?:$|[-_\s])/iu,
};

/**
 * Read a version from a vendor directory name that is not full semver.
 * Java `jdk-17`, Python `python310`/`python27` and Go `go1.22` are common
 * layouts; the family is explicit so arbitrary numeric folder names are never
 * guessed as versions. Full semver always wins and is handled by
 * {@link parseVersion}.
 */
export function parseVersionName(name: string, runtimeId?: string): string | undefined {
  const exact = parseVersion(name);
  if (exact) return exact;
  if (!runtimeId) return undefined;
  const pattern = NAME_PATTERNS[runtimeId.toLowerCase()];
  const match = pattern?.exec(name.trim());
  if (!match?.[1]) return undefined;
  const raw = match[1];
  const parts = raw.split(".");
  if (parts.length === 3) return raw;
  if (parts.length === 2) return `${raw}.0`;
  if (runtimeId.toLowerCase() === "python") {
    if (raw.length === 2) return `${raw[0]}.${raw[1]}.0`;
    if (raw.length === 3) return `${raw[0]}.${raw.slice(1)}.0`;
  }
  return `${raw}.0.0`;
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
export type VersionMatch = "exact" | "prefix" | "range" | "lts" | "latest" | "stable" | "channel";

type RangeOp = ">=" | ">" | "<=" | "<" | "=";
type Comparator = { op: RangeOp; version: string };

function padVersion(value: string): string | undefined {
  const parts = value.replace(/^v/iu, "").split(".");
  if (parts.length > 3 || parts.some((part) => !/^\d+$/u.test(part))) return undefined;
  while (parts.length < 3) parts.push("0");
  return parts.join(".");
}

/** Parse one npm-style range token; `undefined` means the token is not a range. */
function rangeToken(token: string): Comparator[] | undefined {
  const wildcard = /^(\d+)(?:\.(\d+))?\.[x*]$/iu.exec(token);
  if (wildcard) {
    const major = Number(wildcard[1]);
    const minor = wildcard[2];
    const low = `${major}.${minor ?? "0"}.0`;
    const high = minor === undefined ? `${major + 1}.0.0` : `${major}.${Number(minor) + 1}.0`;
    return [
      { op: ">=", version: low },
      { op: "<", version: high },
    ];
  }
  if (token === "*" || token === "x") return [];
  const caret = /^(\^|~)(\d+(?:\.\d+){0,2})$/u.exec(token);
  if (caret) {
    const low = padVersion(caret[2]!);
    if (!low) return undefined;
    const parts = low.split(".").map(Number);
    const [major, minor, patch] = parts as [number, number, number];
    // How many components the request actually pinned. npm caret semantics
    // bump the left-most non-zero component; when every component is zero the
    // left-most *specified* one decides: ^0.0.3 -> <0.0.4, ^0.0 -> <0.1.0,
    // ^0 -> <1.0.0. Tilde always bumps the minor when it is pinned.
    const specified = caret[2]!.split(".").length;
    let high: string;
    if (caret[1] === "~") {
      high = specified >= 2 ? `${major}.${minor + 1}.0` : `${major + 1}.0.0`;
    } else if (major > 0) {
      high = `${major + 1}.0.0`;
    } else if (minor > 0) {
      high = `0.${minor + 1}.0`;
    } else if (specified >= 3) {
      high = `0.0.${patch + 1}`;
    } else if (specified === 2) {
      high = "0.1.0";
    } else {
      high = "1.0.0";
    }
    return [
      { op: ">=", version: low },
      { op: "<", version: high },
    ];
  }
  const comparator = /^(>=|<=|>|<|=)?v?(\d+(?:\.\d+){0,2})$/u.exec(token);
  if (!comparator) return undefined;
  const version = padVersion(comparator[2]!);
  if (!version) return undefined;
  return [{ op: (comparator[1] as RangeOp | undefined) ?? "=", version }];
}

/** compile a whitespace/comma separated range, or `undefined` when malformed. */
function compileRange(request: string): ((version: string) => boolean) | undefined {
  const hyphen = /^(\d+(?:\.\d+){0,2})\s+-\s+(\d+(?:\.\d+){0,2})$/u.exec(request);
  let tokens: string[];
  if (hyphen) {
    const upper = hyphen[2]!.split(".").map(Number);
    const major = upper[0]!;
    const minor = upper[1];
    const upperComparator =
      upper.length === 3
        ? `<=${hyphen[2]}`
        : upper.length === 2
          ? `<${major}.${(minor ?? 0) + 1}.0`
          : `<${major + 1}.0.0`;
    tokens = [`>=${hyphen[1]}`, upperComparator];
  } else {
    tokens = request.split(/[\s,]+/u).filter(Boolean);
  }
  if (tokens.length === 0) return undefined;
  const comparators: Comparator[] = [];
  for (const token of tokens) {
    const parsed = rangeToken(token);
    if (!parsed) return undefined;
    comparators.push(...parsed);
  }
  return (version: string) =>
    comparators.every(({ op, version: target }) => {
      const diff = compareVersions(version, target);
      if (op === ">=") return diff >= 0;
      if (op === ">") return diff > 0;
      if (op === "<=") return diff <= 0;
      if (op === "<") return diff < 0;
      return diff === 0;
    });
}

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
  if (wanted === "lts" || wanted === "lts/*") {
    const row = sorted.find((item) => stable(item) && item.lts !== undefined && item.lts !== false);
    return row ? { row, matchedBy: "lts" } : undefined;
  }
  if (wanted === "stable") {
    const row = sorted.find((item) => stable(item));
    return row ? { row, matchedBy: "stable" } : undefined;
  }
  if (/^[a-z][a-z0-9-]*$/.test(wanted) && wanted !== "x") {
    const row = sorted.find((item) => (item.channel ?? "").toLowerCase() === wanted);
    return row ? { row, matchedBy: "channel" } : undefined;
  }
  const prefix = wanted
    .replace(/^v/, "")
    .replace(/[.*x]$/, "")
    .replace(/\.$/, "");
  if (/^\d+(?:\.\d+)?$/.test(prefix)) {
    const row = sorted.find((item) => stable(item) && item.version.startsWith(`${prefix}.`));
    if (row) return { row, matchedBy: "prefix" };
    return undefined;
  }
  const range = compileRange(wanted);
  if (range) {
    const row = sorted.find((item) => stable(item) && range(item.version));
    if (row) return { row, matchedBy: "range" };
  }
  return undefined;
}
