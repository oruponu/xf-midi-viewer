import type { ScoreBar } from './bars.ts';
import type { Clef, ScoreModel, ScoreStaff } from './notation.ts';
import type { ScoreItem } from './rhythm.ts';
import { LAST_ITEM_ROOM, noteSpacing, widenTo } from './spacing.ts';
import { SIXTEENTH } from './subdivision.ts';

export { LAST_ITEM_ROOM };

// All lengths are in VexFlow units, before the view scales them down.
export const LEFT_PAD = 16;
export const FINAL_BARLINE_ROOM = 10;

// Width of a sixteenth by the shortest note in the song: 32nds and sixteenth-note triplets,
// sixteenths, eighth-note triplets, eighths, anything longer.
const SIXTEENTH_WIDTHS: [shortest: number, width: number][] = [
  [4, 40],
  [6, 32],
  [8, 24],
  [12, 18],
];
const LONG_SIXTEENTH_WIDTH = 13;

export interface BarGeometry {
  x: number[];
  width: number[];
  prefix: number[];
  noteStart: number[];
  // Per bar, the ticks into the bar where the slope changes, from 0 to the bar's length, and the
  // x of each past noteStart. The last x reaches the next bar's noteStart.
  breakTicks: number[][];
  breakOffsets: number[][];
  // How readily each segment between breakTicks takes extra width.
  breakWeights: number[][];
  total: number;
}

function itemLists(model: ScoreModel, bi: number): ScoreItem[][] {
  return model.staves.flatMap((s) => [s.bars[bi] ?? [], s.lowerBars?.[bi] ?? []]);
}

export interface LabelRow {
  // Absolute ticks the labels are anchored at, in any order.
  ticks: readonly number[];
  widths: readonly number[];
  gap: number;
}

export interface PerBarOptions {
  labels: readonly LabelRow[];
}

function songPxPerTick(model: ScoreModel): number {
  let finest = Infinity;
  let lastShortest = Infinity;
  for (const bi of model.bars.keys()) {
    for (const items of itemLists(model, bi)) {
      for (const it of items) if (it.keys.length > 0) finest = Math.min(finest, it.lenGrid);
      const last = items.at(-1);
      if (last) lastShortest = Math.min(lastShortest, last.lenGrid);
    }
  }
  const sixteenthWidth =
    SIXTEENTH_WIDTHS.find(([shortest]) => finest <= shortest)?.[1] ?? LONG_SIXTEENTH_WIDTH;
  const pxPerGrid = Math.max(
    sixteenthWidth / SIXTEENTH,
    LAST_ITEM_ROOM / Math.max(lastShortest, SIXTEENTH),
  );
  return pxPerGrid / model.gridTicks;
}

// Ticks into a bar a label group needs its room between: up to the next group in the bar, or up
// to the bar's end for its last group.
interface LabelSpan {
  from: number;
  to: number;
  room: number;
}

// Labels on one x are laid side by side, so they count as one group as wide as all of them.
// Labels at or past the end of the song run into the room after it, as they do in a scrolling
// score.
function labelSpans(model: ScoreModel, rows: readonly LabelRow[]): LabelSpan[][] {
  const spans: LabelSpan[][] = model.bars.map(() => []);
  for (const row of rows) {
    const order = row.ticks.map((_, i) => i).sort((a, b) => row.ticks[a]! - row.ticks[b]!);
    const groups: { bar: number; into: number; width: number }[] = [];
    for (const i of order) {
      const bi = barAtTick(model.bars, row.ticks[i]!);
      if (bi < 0) continue;
      const bar = model.bars[bi]!;
      const into = Math.min(bar.ticks, Math.max(0, row.ticks[i]! - bar.startTick));
      const width = row.widths[i] ?? 0;
      const last = groups.at(-1);
      if (last && last.bar === bi && last.into === into) last.width += row.gap + width;
      else groups.push({ bar: bi, into, width });
    }
    groups.forEach((a, k) => {
      const b = groups[k + 1];
      const ticks = model.bars[a.bar]!.ticks;
      const room = a.width + row.gap;
      if (b?.bar === a.bar) spans[a.bar]!.push({ from: a.into, to: b.into, room });
      else if (a.into < ticks) spans[a.bar]!.push({ from: a.into, to: ticks, room });
    });
  }
  return spans;
}

interface BarBreaks {
  ticks: number[];
  offsets: number[];
  weights: number[];
  // The bar's width past its prefix, final barline room aside.
  body: number;
}

function scrollingBreaks(
  model: ScoreModel,
  bi: number,
  pxPerTick: number,
  nextPrefix: number,
): BarBreaks {
  const bar = model.bars[bi]!;
  const lastStart = Math.max(
    0,
    ...itemLists(model, bi).map((items) => items.at(-1)?.startGrid ?? 0),
  );
  const tailStart = lastStart * model.gridTicks;
  const tailRoom = Math.max(LAST_ITEM_ROOM - (bar.ticks - tailStart) * pxPerTick, 0);
  const tailX = tailStart * pxPerTick;
  const tailPxPerTick = pxPerTick + (nextPrefix + tailRoom) / (bar.ticks - tailStart);
  const endX = tailX + (bar.ticks - tailStart) * tailPxPerTick;
  return {
    ticks: tailStart > 0 ? [0, tailStart, bar.ticks] : [0, bar.ticks],
    offsets: tailStart > 0 ? [0, tailX, endX] : [0, endX],
    weights: tailStart > 0 ? [0, 0] : [0],
    body: bar.ticks * pxPerTick + tailRoom,
  };
}

// Labels may reach end past the x of the bar's last tick: up to the next bar's first note, or up
// to the final barline in the last bar.
function pagedBreaks(
  model: ScoreModel,
  bi: number,
  spans: readonly LabelSpan[],
  nextPrefix: number,
  end: number,
): BarBreaks {
  const bar = model.bars[bi]!;
  const s = noteSpacing(
    model,
    bi,
    spans.map((span) => span.from),
  );
  for (const { from, to, room } of spans) {
    widenTo(s, from, to, to === bar.ticks ? room - nextPrefix - end : room);
  }
  const offsets = [0];
  for (const w of s.widths) offsets.push(offsets.at(-1)! + w);
  const body = offsets.at(-1)!;
  offsets[offsets.length - 1] = body + nextPrefix;
  return { ticks: s.ticks, offsets, weights: s.weights, body };
}

// Without perBar one rate spans the song, so the score scrolls at a steady speed. Ticks map to x
// linearly within a bar, so notes never jump at a barline, and the width a following bar's clef,
// key or time signature needs is taken from the bar's last segment, after the last item on any
// staff: only that segment scrolls a little faster, and no note starts in it. A last item shorter
// than a sixteenth gets the rest of its room the same way.
// With perBar each segment between notes gets the room of its notes, and lyrics and chords widen
// the segments they lack room over.
export function buildGeometry(
  model: ScoreModel,
  prefixWidth: (bi: number) => number,
  perBar?: PerBarOptions,
): BarGeometry {
  const spans = perBar ? labelSpans(model, perBar.labels) : null;
  const songRate = spans ? 0 : songPxPerTick(model);
  const prefix = model.bars.map((_, bi) => prefixWidth(bi));

  const g: BarGeometry = {
    x: [],
    width: [],
    prefix,
    noteStart: [],
    breakTicks: [],
    breakOffsets: [],
    breakWeights: [],
    total: 0,
  };
  let cursor = 0;
  model.bars.forEach((_, bi) => {
    const nextPrefix = prefix[bi + 1] ?? 0;
    const endRoom = bi === model.bars.length - 1 ? FINAL_BARLINE_ROOM : 0;
    // Tick x at the end of the last bar is LEFT_PAD - endRoom past the final barline.
    const end = endRoom > 0 ? endRoom - LEFT_PAD : 0;
    const breaks = spans
      ? pagedBreaks(model, bi, spans[bi]!, nextPrefix, end)
      : scrollingBreaks(model, bi, songRate, nextPrefix);
    g.x.push(cursor);
    g.noteStart.push(cursor + prefix[bi]! + LEFT_PAD);
    g.breakTicks.push(breaks.ticks);
    g.breakOffsets.push(breaks.offsets);
    g.breakWeights.push(breaks.weights);
    g.width.push(prefix[bi]! + breaks.body + endRoom);
    cursor += g.width.at(-1)!;
  });
  g.total = cursor;
  return g;
}

// Spreads extra over the segments of bars first to last by weight, and moves the bars after them.
export function stretchBars(
  g: BarGeometry,
  first: number,
  last: number,
  extra: number,
): BarGeometry {
  let weight = 0;
  for (let bi = first; bi <= last; bi++) for (const w of g.breakWeights[bi]!) weight += w;
  if (extra <= 0 || weight <= 0) return g;
  const s: BarGeometry = {
    ...g,
    x: [...g.x],
    width: [...g.width],
    noteStart: [...g.noteStart],
    breakOffsets: [...g.breakOffsets],
    total: g.total + extra,
  };
  let shift = 0;
  for (let bi = first; bi < g.width.length; bi++) {
    s.x[bi]! += shift;
    s.noteStart[bi]! += shift;
    if (bi > last) continue;
    let grown = 0;
    s.breakOffsets[bi] = g.breakOffsets[bi]!.map((o, j) => {
      if (j > 0) grown += (extra * g.breakWeights[bi]![j - 1]!) / weight;
      return o + grown;
    });
    s.width[bi]! += grown;
    shift += grown;
  }
  return s;
}

// Linear between breaks, and exact at them.
function interpolate(from: readonly number[], to: readonly number[], v: number): number {
  const k = lastAtOrBefore(from, v, from.length - 2);
  if (v === from[k]) return to[k]!;
  if (v >= from[k + 1]!) return to[k + 1]!;
  return to[k]! + ((v - from[k]!) * (to[k + 1]! - to[k]!)) / (from[k + 1]! - from[k]!);
}

export function offsetInBar(g: BarGeometry, bi: number, intoTicks: number): number {
  return interpolate(g.breakTicks[bi]!, g.breakOffsets[bi]!, intoTicks);
}

export function barAtTick(bars: readonly ScoreBar[], tick: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid]!.startTick <= tick) lo = mid;
    else hi = mid - 1;
  }
  return hi;
}

export function tickToX(g: BarGeometry, bars: readonly ScoreBar[], tick: number): number {
  const lo = barAtTick(bars, tick);
  if (lo < 0) return 0;
  const bar = bars[lo]!;
  const into = Math.min(bar.ticks, Math.max(0, tick - bar.startTick));
  return g.noteStart[lo]! + offsetInBar(g, lo, into);
}

function lastAtOrBefore(starts: readonly number[], x: number, last = starts.length - 1): number {
  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function barAtX(g: BarGeometry, x: number): number {
  return lastAtOrBefore(g.x, x);
}

export function xToTick(g: BarGeometry, bars: readonly ScoreBar[], x: number): number {
  if (bars.length === 0) return 0;
  const bi = lastAtOrBefore(g.noteStart, x);
  const bar = bars[bi]!;
  const into = Math.max(0, x - g.noteStart[bi]!);
  const ticks = interpolate(g.breakOffsets[bi]!, g.breakTicks[bi]!, into);
  return bar.startTick + Math.min(bar.ticks, ticks);
}

const STEP = 5;
const NOTEHEAD_HALF = 5;
// Diatonic step of each pitch class, with black keys spelled from the note below or above.
const STEP_DOWN = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const STEP_UP = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
// Diatonic steps of the top and bottom lines: F5 and E4, A3 and G2.
const OUTER_LINES = { treble: [38, 30], bass: [26, 18] } as const;

function diatonic(midi: number, steps: readonly number[]): number {
  return (Math.floor(midi / 12) - 1) * 7 + steps[midi % 12]!;
}

// How far noteheads reach above the top line and below the bottom line. Drum staves keep their
// notes on fixed positions near the staff.
export function staffOverhang(staff: ScoreStaff): { above: number; below: number } {
  if (staff.kind !== 'pitched' || staff.clef === 'percussion') return { above: 0, below: 0 };
  const [top, bottom] = OUTER_LINES[staff.clef];
  let above = 0;
  let below = 0;
  for (const it of staff.bars.flat()) {
    for (const k of it.keys) {
      above = Math.max(above, (diatonic(k, STEP_UP) - top) * STEP + NOTEHEAD_HALF);
      below = Math.max(below, (bottom - diatonic(k, STEP_DOWN)) * STEP + NOTEHEAD_HALF);
    }
  }
  return { above, below };
}

const STEM_LENGTH = 35;
// A beam is thicker than a stem tip and slopes below it.
const BEAM_ROOM = 8;

// VexFlow points the stems of a beam group down when its notes average on or above the middle line,
// so this tries every run of notes around each one. The result may be true for a stem that points
// up, but never false for one that points down.
export function stemsMayPointDown(
  clef: Clef,
  keySharps: number,
  notes: readonly (readonly number[])[],
): boolean[] {
  if (clef === 'percussion') return notes.map(() => false);
  const [top, bottom] = OUTER_LINES[clef];
  const middle = (top + bottom) / 2;
  const spelling = keySharps < 0 ? STEP_UP : STEP_DOWN;
  const heights = notes.map((keys) => keys.map((k) => diatonic(k, spelling) - middle));
  const sums = heights.map((hs) => hs.reduce((a, b) => a + b, 0));
  // The highest sum of a run that ends at each note, and then of one that starts there.
  const before: number[] = [];
  sums.forEach((sum, i) => before.push(sum + Math.max(0, before[i - 1] ?? 0)));
  let after = 0;
  const highest = sums.map(() => 0);
  for (let i = sums.length - 1; i >= 0; i--) {
    highest[i] = before[i]! + Math.max(0, after);
    after = sums[i]! + Math.max(0, after);
  }
  return heights.map(
    (hs, i) => hs.length > 0 && (highest[i]! >= 0 || Math.min(...hs) + Math.max(...hs) >= 0),
  );
}

// How far the stem of a note reaches below the bottom line when it points down.
export function stemReach(clef: Clef, keys: readonly number[], beamed: boolean): number {
  if (clef === 'percussion' || keys.length === 0) return 0;
  const lowest = Math.min(...keys.map((k) => diatonic(k, STEP_DOWN)));
  const reach = (OUTER_LINES[clef][1] - lowest) * STEP + STEM_LENGTH + (beamed ? BEAM_ROOM : 0);
  return Math.max(0, reach);
}
