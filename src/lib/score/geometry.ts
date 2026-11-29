import type { ScoreBar } from './bars.ts';
import type { Clef, ScoreModel, ScoreStaff } from './notation.ts';
import type { ScoreItem } from './rhythm.ts';
import { LAST_ITEM_ROOM } from './spacing.ts';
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

function pxPerTickFor(model: ScoreModel, barIndexes: Iterable<number>): number {
  let finest = Infinity;
  let lastShortest = Infinity;
  for (const bi of barIndexes) {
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

interface LabelNeeds {
  minRate: number[];
  // The last label group of each bar on each row, with its room up to the next group.
  ends: { into: number; room: number }[][];
}

// Labels on one x are laid side by side, so they count as one group as wide as all of them.
// A slope at least the bar's rate keeps groups in one bar apart wherever they sit. Labels at or
// past the end of the song run into the room after it, as they do in a scrolling score.
function labelNeeds(model: ScoreModel, rows: readonly LabelRow[]): LabelNeeds {
  const minRate = model.bars.map(() => 0);
  const ends: LabelNeeds['ends'] = model.bars.map(() => []);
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
      const room = a.width + row.gap;
      if (b?.bar === a.bar) minRate[a.bar] = Math.max(minRate[a.bar]!, room / (b.into - a.into));
      else if (a.into < model.bars[a.bar]!.ticks) ends[a.bar]!.push({ into: a.into, room });
    });
  }
  return { minRate, ends };
}

// The least tail room that leaves each of the bar's last label groups its room before the next
// bar's first note, or before the final barline in the last bar. The groups start at or before
// the tail segment, so the room adds to the bar as it is.
function tailRoomForLabels(
  ends: readonly { into: number; room: number }[],
  ticks: number,
  pxPerTick: number,
  nextPrefix: number,
  end: number,
): number {
  return ends.reduce(
    (max, { into, room }) => Math.max(max, room - end - (ticks - into) * pxPerTick - nextPrefix),
    0,
  );
}

// Ticks map to x linearly within a bar, so notes never jump at a barline. The width a following
// bar's clef, key or time signature needs is taken from this bar's last segment, after both the
// last item on any staff and the bar's last label start: only that segment scrolls a little
// faster, and no note starts in it. A last item shorter than a sixteenth, and the bar's last label
// groups, get the rest of their room the same way.
// Without perBar one rate spans the song, so the score scrolls at a steady speed.
export function buildGeometry(
  model: ScoreModel,
  prefixWidth: (bi: number) => number,
  perBar?: PerBarOptions,
): BarGeometry {
  const songRate = perBar ? 0 : pxPerTickFor(model, model.bars.keys());
  const needs = perBar ? labelNeeds(model, perBar.labels) : null;
  const prefix = model.bars.map((_, bi) => prefixWidth(bi));

  const g: BarGeometry = {
    x: [],
    width: [],
    prefix,
    noteStart: [],
    breakTicks: [],
    breakOffsets: [],
    total: 0,
  };
  let cursor = 0;
  model.bars.forEach((bar, bi) => {
    const lastStart = Math.max(
      0,
      ...itemLists(model, bi).map((items) => items.at(-1)?.startGrid ?? 0),
    );
    const lastItemStart = lastStart * model.gridTicks;
    // Stretching from an earlier start would multiply the room a label near the end lacks, as in
    // a bar of whole rests.
    const ends = needs?.ends[bi] ?? [];
    const tailStart = Math.max(lastItemStart, ...ends.map((e) => e.into));
    const nextPrefix = prefix[bi + 1] ?? 0;
    const isLast = bi === model.bars.length - 1;
    const endRoom = isLast ? FINAL_BARLINE_ROOM : 0;
    const pxPerTick = needs ? Math.max(pxPerTickFor(model, [bi]), needs.minRate[bi]!) : songRate;
    const labelTailRoom = tailRoomForLabels(
      ends,
      bar.ticks,
      pxPerTick,
      nextPrefix,
      // Tick x at the end of the last bar is LEFT_PAD - endRoom past the final barline.
      isLast ? endRoom - LEFT_PAD : 0,
    );
    const tailRoom = Math.max(
      LAST_ITEM_ROOM - (bar.ticks - lastItemStart) * pxPerTick,
      labelTailRoom,
    );
    g.x.push(cursor);
    g.noteStart.push(cursor + prefix[bi]! + LEFT_PAD);
    const tailX = tailStart * pxPerTick;
    const tailPxPerTick = pxPerTick + (nextPrefix + tailRoom) / (bar.ticks - tailStart);
    const endX = tailX + (bar.ticks - tailStart) * tailPxPerTick;
    g.breakTicks.push(tailStart > 0 ? [0, tailStart, bar.ticks] : [0, bar.ticks]);
    g.breakOffsets.push(tailStart > 0 ? [0, tailX, endX] : [0, endX]);
    g.width.push(prefix[bi]! + bar.ticks * pxPerTick + tailRoom + endRoom);
    cursor += g.width.at(-1)!;
  });
  g.total = cursor;
  return g;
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

// The most any label reaches past the end of the bar it sits in. widths[i] is the width of
// placed[i].
export function labelOverhang(
  placed: readonly { bar: number; x: number }[],
  widths: readonly number[],
  geometry: BarGeometry,
): number {
  return placed.reduce((max, label, i) => {
    const barEnd = geometry.x[label.bar]! + geometry.width[label.bar]!;
    return Math.max(max, label.x + (widths[i] ?? 0) - barEnd);
  }, 0);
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

// How far the stem of a note reaches below the bottom line when it points down.
export function stemReach(clef: Clef, keys: readonly number[], beamed: boolean): number {
  if (clef === 'percussion' || keys.length === 0) return 0;
  const lowest = Math.min(...keys.map((k) => diatonic(k, STEP_DOWN)));
  const reach = (OUTER_LINES[clef][1] - lowest) * STEP + STEM_LENGTH + (beamed ? BEAM_ROOM : 0);
  return Math.max(0, reach);
}
