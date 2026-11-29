import type { ScoreBar } from './bars.ts';
import { barAtTick, barAtX, tickToX } from './geometry.ts';
import type { BarGeometry } from './geometry.ts';

export interface PlacedLabel {
  // Bar whose cell holds the label: the one x falls in, but no later than the last bar of its
  // page.
  bar: number;
  // Left edge in score units, on the same axis as BarGeometry.x.
  x: number;
}

// The first and last bar of the page that holds bar bi. pageBars may repeat a bar it splits.
function pageOf(pageBars: readonly number[], bi: number, barCount: number): [number, number] {
  let first = 0;
  let last = barCount - 1;
  for (const start of pageBars) {
    if (start <= bi) first = start;
    else {
      last = start - 1;
      break;
    }
  }
  return [first, last];
}

// Each label starts at its tick, or right of the label before it when that one is too wide, in
// tick order. widths[i] is the width of the label at ticks[i]; the result keeps that order. With
// pageBars, the first bars of the pages, a label is not pushed by those of an earlier page and its
// cell stays in its page, which is shown on its own.
export function placeLabels(
  g: BarGeometry,
  bars: readonly ScoreBar[],
  ticks: readonly number[],
  widths: readonly number[],
  gap: number,
  pageBars?: readonly number[],
): PlacedLabel[] {
  if (bars.length === 0) return [];
  const order = ticks.map((_, i) => i).sort((a, b) => ticks[a]! - ticks[b]!);
  const placed = new Array<PlacedLabel>(ticks.length);
  let free = -Infinity;
  let page = -1;
  for (const i of order) {
    let lastBar = Infinity;
    if (pageBars) {
      const [first, last] = pageOf(pageBars, barAtTick(bars, ticks[i]!), bars.length);
      if (first !== page) free = -Infinity;
      page = first;
      lastBar = last;
    }
    const x = Math.max(tickToX(g, bars, ticks[i]!), free);
    free = x + (widths[i] ?? 0) + gap;
    placed[i] = { bar: Math.min(barAtX(g, x), lastBar), x };
  }
  return placed;
}
