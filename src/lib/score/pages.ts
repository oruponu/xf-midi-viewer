import type { ScoreBar } from './bars.ts';
import { barAtTick, tickToX, xToTick } from './geometry.ts';
import type { BarGeometry } from './geometry.ts';

export const MIN_PAGE_WIDTH = 100;

export interface ScorePage {
  // x range in score units, end exclusive
  start: number;
  end: number;
  firstBar: number;
  lastBar: number;
}

// Pages tile the strip. reach gives the right end of a page of bars first to last, labels that
// hang past its last barline included. A longer page may reach less far, as its last bar may have
// less hanging past it, so every page whose bars fit is tried. A bar that does not fit alone is
// cut into pages of its own, the last of which also holds what hangs past it when that fits a page.
export function buildScorePages(
  g: BarGeometry,
  pageWidth: number,
  reach: (first: number, last: number) => number = (_, last) => g.x[last]! + g.width[last]!,
): ScorePage[] {
  const width = Math.max(pageWidth, MIN_PAGE_WIDTH);
  const pages: ScorePage[] = [];
  let bi = 0;
  while (bi < g.width.length) {
    const start = g.x[bi]!;
    const barEnd = start + g.width[bi]!;
    let last = -1;
    for (let l = bi; l < g.width.length && g.x[l]! + g.width[l]! - start <= width; l++) {
      if (reach(bi, l) - start <= width) last = l;
    }
    if (last < 0) {
      const over = reach(bi, bi) - barEnd;
      // The last piece starts where it leaves room for what hangs past the bar.
      const cut = over > 0 && over < width ? Math.max(start, barEnd - (width - over)) : barEnd;
      for (let x = start; x < cut; x += width) {
        pages.push({ start: x, end: Math.min(x + width, cut), firstBar: bi, lastBar: bi });
      }
      for (let x = cut; x < barEnd; x += width) {
        pages.push({ start: x, end: Math.min(x + width, barEnd), firstBar: bi, lastBar: bi });
      }
      bi += 1;
      continue;
    }
    pages.push({ start, end: g.x[last]! + g.width[last]!, firstBar: bi, lastBar: last });
    bi = last + 1;
  }
  return pages;
}

// The page follows the bar the tick is in, not the playhead's x: the x runs into the next bar's
// left padding before the tick leaves the bar.
export function pageIndexAt(
  pages: readonly ScorePage[],
  g: BarGeometry,
  bars: readonly ScoreBar[],
  tick: number,
): number {
  const bi = barAtTick(bars, tick);
  const first = pages.findIndex((p) => p.firstBar <= bi && bi <= p.lastBar);
  if (first < 0) return -1;
  const x = tickToX(g, bars, tick);
  let index = first;
  while (pages[index + 1]?.firstBar === bi && pages[index]!.end <= x) index += 1;
  return index;
}

export function pageStartTick(page: ScorePage, g: BarGeometry, bars: readonly ScoreBar[]): number {
  if (page.start <= g.noteStart[page.firstBar]!) return bars[page.firstBar]!.startTick;
  return xToTick(g, bars, page.start);
}

// A first bar that changes key repeats what the clef and key signature column shows, so the view
// starts after its key signature.
export function pageViewStart(
  page: ScorePage,
  g: BarGeometry,
  keyChangeWidths: readonly number[],
): number {
  if (page.start > g.x[page.firstBar]!) return page.start;
  return page.start + keyChangeWidths[page.firstBar]!;
}

export function turnPage(pages: readonly ScorePage[], index: number, direction: 1 | -1): number {
  return Math.min(pages.length - 1, Math.max(0, index + direction));
}

const DRAG_TURN_PX = 50;

// A vertical scroll on a trackpad drifts sideways, so only a mostly horizontal wheel turns a page.
export function wheelTurn(deltaX: number, deltaY: number, shiftKey: boolean): 1 | -1 | 0 {
  const delta =
    deltaX === 0 && shiftKey ? deltaY : Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : 0;
  return delta === 0 ? 0 : delta > 0 ? 1 : -1;
}

export function dragTurn(dx: number, dy: number): 1 | -1 | 0 {
  if (Math.abs(dx) < DRAG_TURN_PX || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

export function dragAxis(dx: number, dy: number): 'x' | 'y' {
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
}

const NO_PAGE_FOLLOW = 1 / 5;
const NO_PAGE_MAX_PX = 40;

export function dragSlide(dx: number, width: number, hasPrev: boolean, hasNext: boolean): number {
  const hasPage = dx < 0 ? hasNext : hasPrev;
  const distance = hasPage
    ? Math.min(Math.abs(dx), width)
    : Math.min(Math.abs(dx) * NO_PAGE_FOLLOW, NO_PAGE_MAX_PX);
  return dx < 0 ? -distance : distance;
}

const FLICK_PX_PER_MS = 0.3;
const TURN_DISTANCE = 1 / 4;

export function releaseTurn(
  slide: number,
  vx: number,
  width: number,
  hasPrev: boolean,
  hasNext: boolean,
): 1 | -1 | 0 {
  if (slide === 0 || !(slide < 0 ? hasNext : hasPrev)) return 0;
  const turns =
    Math.abs(vx) >= FLICK_PX_PER_MS
      ? vx < 0 === slide < 0
      : Math.abs(slide) >= width * TURN_DISTANCE;
  if (!turns) return 0;
  return slide < 0 ? 1 : -1;
}

export function settleSlide(from: number, elapsedMs: number, durationMs: number): number {
  if (elapsedMs >= durationMs) return 0;
  return from * (1 - elapsedMs / durationMs) ** 3;
}

const WHEEL_GESTURE_GAP_MS = 300;
const WHEEL_NOTCH_PX = 40;

// Turns pages from the horizontal wheel events it is fed, with deltas in pixels. A swipe arrives
// as a run of events, inertia included, and turns one page; a pause starts the next swipe. A
// stepped wheel, as a mouse wheel is, turns a page for every notch instead.
export function createWheelPager(): (
  delta: number,
  stepped: boolean,
  timeMs: number,
) => 1 | -1 | 0 {
  let lastMs = -Infinity;
  let sum = 0;
  return (delta, stepped, timeMs) => {
    const paused = timeMs - lastMs >= WHEEL_GESTURE_GAP_MS;
    lastMs = timeMs;
    const direction = delta > 0 ? 1 : -1;
    if (!stepped) return paused ? direction : 0;
    if (paused || sum * delta <= 0) sum = 0;
    sum += delta;
    if (Math.abs(sum) < WHEEL_NOTCH_PX) return 0;
    sum = 0;
    return direction;
  };
}
