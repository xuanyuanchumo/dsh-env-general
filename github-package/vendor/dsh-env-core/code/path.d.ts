/** PATH helpers shared by the engine and the system writers. */
/** True when running on Windows. */
export declare function isWindowsPlatform(): boolean;
/** Canonical key used for comparisons. Windows names are case-insensitive. */
export declare function keyId(key: string, windows?: boolean): string;
/** True when the key denotes PATH on this platform. */
export declare function isPathKey(key: string, windows?: boolean): boolean;
/** Split a PATH value into segments, dropping empty segments. */
export declare function splitPath(value: string, windows?: boolean): string[];
/** Join segments into one PATH value. */
export declare function joinPath(segments: readonly string[], windows?: boolean): string;
/** Normalize one segment for equality checks: quotes, trailing separators, case. */
export declare function normalizeSegment(segment: string, windows?: boolean): string;
/** Reconcile a PATH value with the segments this plugin owns. */
export declare function reconcilePath(current: string, nextManaged: readonly string[], previousManaged: readonly string[], position?: "prepend" | "append", windows?: boolean): {
    value: string;
    segments: string[];
    removed: string[];
    added: string[];
};
/** Render segments for display without leaking unrelated values. */
export declare function previewPath(value: string, windows?: boolean): string;
