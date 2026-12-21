export interface RowRange {
  start: number;
  end: number;
}

// Row heights vary with lyrics and media queries, so the boxes are measured, not calculated.
export function scoreViewport(
  count: number,
  bounds: (row: number) => { top: number; bottom: number },
  height: number,
): RowRange {
  const first = (test: (row: number) => boolean) => {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (test(mid)) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  // Include two rows on either side for smooth scrolling.
  return {
    start: Math.max(0, first((i) => bounds(i).bottom > 0) - 2),
    end: Math.min(count, first((i) => bounds(i).top >= height) + 2),
  };
}
