/** PATH helpers shared by the engine and the system writers. */

/** True when running on Windows. */
export function isWindowsPlatform(): boolean {
  return process.platform === "win32";
}

/** Canonical key used for comparisons. Windows names are case-insensitive. */
export function keyId(key: string, windows = isWindowsPlatform()): string {
  return windows ? key.toUpperCase() : key;
}

/** True when the key denotes PATH on this platform. */
export function isPathKey(key: string, windows = isWindowsPlatform()): boolean {
  return keyId(key, windows) === "PATH";
}

/** Split a PATH value into segments, dropping empty segments. */
export function splitPath(value: string, windows = isWindowsPlatform()): string[] {
  const sep = windows ? ";" : ":";
  return value
    .split(sep)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** Join segments into one PATH value. */
export function joinPath(segments: readonly string[], windows = isWindowsPlatform()): string {
  return segments.join(windows ? ";" : ":");
}

/** Normalize one segment for equality checks: quotes, trailing separators, case. */
export function normalizeSegment(segment: string, windows = isWindowsPlatform()): string {
  let value = segment.trim();
  // Windows PATH entries are sometimes persisted as `"C:\Program Files\x"`.
  // Compare them unquoted so reconciliation does not add a second copy.
  if (windows && value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).trim();
  }
  while (value.length > 1 && (value.endsWith("\\") || value.endsWith("/"))) {
    value = value.slice(0, -1);
  }
  return windows ? value.toLowerCase() : value;
}

/** Reconcile a PATH value with the segments this plugin owns. */
export function reconcilePath(
  current: string,
  nextManaged: readonly string[],
  previousManaged: readonly string[],
  position: "prepend" | "append" = "prepend",
  windows = isWindowsPlatform(),
): { value: string; segments: string[]; removed: string[]; added: string[] } {
  const currentSegments = splitPath(current, windows);
  const unwanted = new Set(previousManaged.map((s) => normalizeSegment(s, windows)));
  const nextKeys = new Set(nextManaged.map((s) => normalizeSegment(s, windows)));

  const kept = currentSegments.filter((segment) => {
    const key = normalizeSegment(segment, windows);
    return !unwanted.has(key) && !nextKeys.has(key);
  });

  const added: string[] = [];
  const managedClean: string[] = [];
  for (const segment of nextManaged) {
    const key = normalizeSegment(segment, windows);
    if (managedClean.some((s) => normalizeSegment(s, windows) === key)) continue;
    managedClean.push(segment);
    if (!currentSegments.some((s) => normalizeSegment(s, windows) === key)) added.push(segment);
  }

  const segments = position === "prepend" ? [...managedClean, ...kept] : [...kept, ...managedClean];
  const removed = currentSegments.filter((segment) => {
    const key = normalizeSegment(segment, windows);
    return unwanted.has(key) && !nextKeys.has(key);
  });
  return { value: joinPath(segments, windows), segments, removed, added };
}

/** Render segments for display without leaking unrelated values. */
export function previewPath(value: string, windows = isWindowsPlatform()): string {
  const segments = splitPath(value, windows);
  if (segments.length <= 6) return value;
  return `${segments.slice(0, 6).join(windows ? ";" : ":")}${windows ? ";" : ":"}…`;
}
