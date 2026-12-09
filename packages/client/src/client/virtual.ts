/** A row window for a fixed-height virtualized table. */
export interface VirtualWindow {
  start: number;
  end: number;
  top: number;
  bottom: number;
}

/**
 * Compute the visible row slice for a fixed-height table. The table renders
 * spacer rows above and below, so scroll geometry stays stable while only the
 * visible slice is materialized.
 */
export function virtualWindow(
  count: number,
  scrollTop: number,
  rowHeight: number,
  viewport: number,
  overscan = 4,
): VirtualWindow {
  const total = Math.max(0, count);
  const height = Math.max(1, rowHeight);
  const visible = Math.ceil(Math.max(1, viewport) / height);
  const maxStart = Math.max(0, total - visible);
  const start = Math.min(
    maxStart,
    Math.max(0, Math.floor(Math.max(0, scrollTop) / height) - overscan),
  );
  const end = Math.min(total, start + visible + overscan * 2);
  return {
    start,
    end,
    top: start * height,
    bottom: Math.max(0, (total - end) * height),
  };
}
