import type { ScoreBar } from './bars.ts';
import { stretchBars } from './geometry.ts';
import type { BarGeometry, LabelRow } from './geometry.ts';
import { placeLabels } from './labels.ts';
import { buildScorePages, MIN_PAGE_WIDTH } from './pages.ts';
import type { ScorePage } from './pages.ts';

// Halving the extra this many times leaves well under a hundredth of a unit.
const FIT_STEPS = 40;

function lowerBound(ticks: readonly number[], tick: number): number {
  let lo = 0;
  let hi = ticks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ticks[mid]! < tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The right end of a page of bars first to last: its last barline, or the end of a label in its
// bars when that reaches further. The labels are placed as the page shows them, pushed by none
// before the page. The last bar also holds the labels at or past the end of the song. Each row's
// ticks must be in order.
export function labelReach(
  g: BarGeometry,
  bars: readonly ScoreBar[],
  rows: readonly LabelRow[],
  first: number,
  last: number,
): number {
  let reach = g.x[last]! + g.width[last]!;
  const end = last === bars.length - 1 ? Infinity : bars[last]!.startTick + bars[last]!.ticks;
  for (const row of rows) {
    const from = lowerBound(row.ticks, bars[first]!.startTick);
    const to = lowerBound(row.ticks, end);
    if (from === to) continue;
    const widths = row.widths.slice(from, to);
    const placed = placeLabels(g, bars, row.ticks.slice(from, to), widths, row.gap);
    placed.forEach((label, i) => {
      reach = Math.max(reach, label.x + (widths[i] ?? 0));
    });
  }
  return reach;
}

function sortedRows(rows: readonly LabelRow[]): LabelRow[] {
  return rows.map((row) => {
    const order = row.ticks.map((_, i) => i).sort((a, b) => row.ticks[a]! - row.ticks[b]!);
    return {
      ticks: order.map((i) => row.ticks[i]!),
      widths: order.map((i) => row.widths[i] ?? 0),
      gap: row.gap,
    };
  });
}

// Breaks the strip into pages by its widths as they are, then widens each page's bars by weight
// until its right end meets the page's: the view starts a page that changes key after the key
// signature, so that page has the key signature's width more. A bar cut into pages is left as it
// is.
export function fitPages(
  g: BarGeometry,
  bars: readonly ScoreBar[],
  rows: readonly LabelRow[],
  pageWidth: number,
  keyChangeWidths: readonly number[],
): { geometry: BarGeometry; pages: ScorePage[] } {
  const width = Math.max(pageWidth, MIN_PAGE_WIDTH);
  const sorted = sortedRows(rows);
  const base = buildScorePages(g, width, (f, l) => labelReach(g, bars, sorted, f, l));
  let cur = g;
  for (const { start, end, firstBar: f, lastBar: l } of base) {
    if (start !== g.x[f] || end !== g.x[l]! + g.width[l]!) continue;
    const target = width + keyChangeWidths[f]!;
    const extent = (extra: number) =>
      labelReach(stretchBars(cur, f, l, extra), bars, sorted, f, l) - cur.x[f]!;
    // The last barline moves by the extra, so no more than this fits.
    const most = target - (cur.x[l]! + cur.width[l]! - cur.x[f]!);
    if (most <= 0) continue;
    let extra = most;
    if (extent(most) > target) {
      let lo = 0;
      let hi = most;
      for (let i = 0; i < FIT_STEPS; i++) {
        const mid = (lo + hi) / 2;
        if (extent(mid) <= target) lo = mid;
        else hi = mid;
      }
      extra = lo;
    }
    cur = stretchBars(cur, f, l, extra);
  }
  const pages = base.map((p) => {
    const f = p.firstBar;
    if (p.start === g.x[f] && p.end === g.x[p.lastBar]! + g.width[p.lastBar]!) {
      return { ...p, start: cur.x[f]!, end: cur.x[p.lastBar]! + cur.width[p.lastBar]! };
    }
    // The view compares a piece's ends with the bar's, so those are taken as they are.
    const shift = cur.x[f]! - g.x[f]!;
    const end = g.x[f]! + g.width[f]!;
    return {
      ...p,
      start: p.start === g.x[f] ? cur.x[f]! : p.start + shift,
      end: p.end === end ? cur.x[f]! + cur.width[f]! : p.end + shift,
    };
  });
  return { geometry: cur, pages };
}
