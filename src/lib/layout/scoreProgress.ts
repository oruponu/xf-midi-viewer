import type { PlacedInRow } from './scoreRows.ts';

interface TimedLabel {
  tick: number;
  endTick?: number | null;
}

export function scoreProgress<T extends TimedLabel>(
  rows: readonly PlacedInRow<T>[][],
  ppq?: number,
) {
  const offsets: number[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  for (const row of rows) {
    offsets.push(starts.length);
    for (const { item } of row) {
      starts.push(item.tick);
      ends.push(item.endTick ?? Infinity);
    }
  }
  if (ppq !== undefined) {
    // Gaps shorter than a quarter note would only make the highlight blink between syllables.
    for (let i = 0; i + 1 < starts.length; i += 1) {
      if (starts[i + 1]! - ends[i]! < ppq) ends[i] = Infinity;
    }
  }
  // XF tracks can overlap, so ticks may go backward in display order.
  // A label is passed as soon as any later label has started.
  for (let i = starts.length - 2; i >= 0; i -= 1) {
    starts[i] = Math.min(starts[i]!, starts[i + 1]!);
  }

  return {
    offsets,
    at(tick: number) {
      let lo = 0;
      let hi = starts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (starts[mid]! <= tick) lo = mid + 1;
        else hi = mid;
      }
      const current = lo - 1;
      const sounding = current >= 0 && tick < ends[current]!;
      return { current, sounding };
    },
  };
}

export function trackProgress(
  progress: ReturnType<typeof scoreProgress>,
  firstRow: number,
  count: number,
  mark: (index: number, passed: boolean, current: boolean) => void,
): (tick: number) => void {
  const offset = progress.offsets[firstRow] ?? 0;
  let previous: ReturnType<typeof progress.at> | undefined;
  return (tick) => {
    const next = progress.at(tick);
    if (previous?.current === next.current && previous.sounding === next.sounding) return;
    const from = previous ? Math.max(0, Math.min(previous.current, next.current) - offset) : 0;
    const to = previous
      ? Math.min(count, Math.max(previous.current, next.current) - offset + 1)
      : count;
    for (let i = from; i < to; i += 1) {
      const active = i + offset === next.current;
      mark(i, i + offset < next.current || (active && !next.sounding), active && next.sounding);
    }
    previous = next;
  };
}
