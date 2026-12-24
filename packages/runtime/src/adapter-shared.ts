// R43: shared adapter version-id validation and line splitting.
export const MAX_VERSION_CHARS = 128;

/** Reject ids that could escape a version directory or look like a flag. */
export function isSafeVersion(version: string): boolean {
  return (
    version.length > 0 &&
    version.length <= MAX_VERSION_CHARS &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(version) &&
    !version.includes("..")
  );
}

export function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}
