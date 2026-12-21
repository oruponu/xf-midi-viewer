import { MAX_BARS, tickToBarBeat } from '../smf/timing.ts';
import type { SmfTiming } from '../smf/timing.ts';

export interface ScoreRowSpec {
  startBar: number;
  barCount: number;
  barsPerRow: number;
}

export type BarFit = (bar: number, barsPerRow: number) => boolean;

export interface BarCell {
  row: number;
  cell: number;
}

export function barCellAt(pos: number, rows: readonly ScoreRowSpec[]): BarCell | null {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const row = (lo + hi) >>> 1;
    const { startBar, barCount } = rows[row]!;
    const start = startBar - 1;
    if (pos < start) hi = row;
    else if (pos < start + barCount) return { row, cell: Math.floor(pos - start) };
    else lo = row + 1;
  }
  return null;
}

export interface PlacedInRow<T> {
  item: T;
  xPercent: number;
  barIndex: number;
}

export function placeInRows<T>(
  items: readonly T[],
  positionOf: (item: T) => number,
  rows: readonly ScoreRowSpec[],
): PlacedInRow<T>[][] {
  const placed: PlacedInRow<T>[][] = rows.map(() => []);
  for (const item of items) {
    const pos = positionOf(item);
    const at = barCellAt(pos, rows);
    if (at === null) continue;
    const { startBar, barCount } = rows[at.row]!;
    const xPercent = ((pos - (startBar - 1)) / barCount) * 100;
    placed[at.row]!.push({ item, xPercent, barIndex: at.cell });
  }
  return placed;
}

export function buildScoreRows(
  totalBars: number,
  barsPerRow: number,
  sectionStartBars: Iterable<number>,
  fits: BarFit = () => true,
): ScoreRowSpec[] {
  const breaks = [...new Set(sectionStartBars)]
    .filter((bar) => bar > 1 && bar <= totalBars)
    .sort((a, b) => a - b);
  breaks.push(totalBars + 1);
  const rows: ScoreRowSpec[] = [];
  let start = 1;
  for (const end of breaks) {
    for (let s = start; s < end; s += barsPerRow) {
      pushFittedRows(rows, s, Math.min(barsPerRow, end - s), barsPerRow, fits);
    }
    start = end;
  }
  return rows;
}

export function sameScoreRows(a: readonly ScoreRowSpec[], b: readonly ScoreRowSpec[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (row, i) =>
        row.startBar === b[i]!.startBar &&
        row.barCount === b[i]!.barCount &&
        row.barsPerRow === b[i]!.barsPerRow,
    )
  );
}

function pushFittedRows(
  rows: ScoreRowSpec[],
  startBar: number,
  barCount: number,
  barsPerRow: number,
  fits: BarFit,
): void {
  const end = startBar + barCount;
  let allFit = true;
  for (let bar = startBar; bar < end && allFit; bar += 1) allFit = fits(bar, barsPerRow);
  if (allFit || barsPerRow <= 1) {
    rows.push({ startBar, barCount, barsPerRow });
    return;
  }
  const next = Math.floor(barsPerRow / 2);
  for (let s = startBar; s < end; s += next) {
    pushFittedRows(rows, s, Math.min(next, end - s), next, fits);
  }
}

export function countScoreBars(
  markTicks: readonly number[],
  endTick: number,
  timing: SmfTiming,
): number {
  if (markTicks.length === 0) return 0;
  let lastTick = endTick - 1;
  for (const tick of markTicks) lastTick = Math.max(lastTick, tick);
  return Math.min(tickToBarBeat(lastTick, timing)?.bar ?? 1, MAX_BARS);
}
