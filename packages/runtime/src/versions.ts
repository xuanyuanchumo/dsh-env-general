const SEMVER = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?/;

/** Extract the first semantic version from text. */
export function parseVersion(text: string): string | undefined {
  return text.match(SEMVER)?.[1];
}

/** Compare two semantic versions; returns -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const split = (value: string): [number[], string] => {
    const [core = "", pre = ""] = value.split("-", 2) as [string, string?];
    const numbers = core.split(".").map((part) => Number.parseInt(part, 10) || 0);
    return [numbers, pre];
  };
  const [left, leftPre] = split(a);
  const [right, rightPre] = split(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (leftPre === rightPre) return 0;
  if (!leftPre) return 1;
  if (!rightPre) return -1;
  return leftPre > rightPre ? 1 : -1;
}

/** Sort versions from newest to oldest. */
export function sortVersions<T extends { version: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => compareVersions(b.version, a.version));
}
