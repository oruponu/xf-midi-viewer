import type { ScoreBar } from './bars.ts';
import type { Clef, ScoreModel, ScoreStaff } from './notation.ts';
import type { ScoreItem } from './rhythm.ts';
import { SIXTEENTH } from './subdivision.ts';

// All lengths are in VexFlow units, before the view scales them down.
export const LEFT_PAD = 16;
// The barline sits LEFT_PAD before the next downbeat, so a bar's last item needs room for a
// notehead (about 12), LEFT_PAD and a little over half a staff space before the barline.
export const LAST_ITEM_ROOM = 36;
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
  pxPerTick: number[];
  tailStart: number[];
  tailPxPerTick: number[];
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

// Ticks map to x linearly within a bar, so notes never jump at a barline. The width a following
// bar's clef, key or time signature needs is taken from this bar's last segment, after the last
// item starts on any staff: only that segment scrolls a little faster, and no note starts in it.
// A last item shorter than a sixteenth gets the rest of its room the same way.
// Without perBar one rate spans the song, so the score scrolls at a steady speed.
export function buildGeometry(
  model: ScoreModel,
  prefixWidth: (bi: number) => number,
  perBar?: PerBarOptions,
): BarGeometry {
  const songRate = perBar ? 0 : pxPerTickFor(model, model.bars.keys());
  const prefix = model.bars.map((_, bi) => prefixWidth(bi));

  const g: BarGeometry = {
    x: [],
    width: [],
    prefix,
    noteStart: [],
    pxPerTick: [],
    tailStart: [],
    tailPxPerTick: [],
    total: 0,
  };
  let cursor = 0;
  model.bars.forEach((bar, bi) => {
    const lastStart = Math.max(
      0,
      ...itemLists(model, bi).map((items) => items.at(-1)?.startGrid ?? 0),
    );
    const tailStart = lastStart * model.gridTicks;
    const nextPrefix = prefix[bi + 1] ?? 0;
    const endRoom = bi === model.bars.length - 1 ? FINAL_BARLINE_ROOM : 0;
    const pxPerTick = perBar ? pxPerTickFor(model, [bi]) : songRate;
    const tailRoom = Math.max(0, LAST_ITEM_ROOM - (bar.ticks - tailStart) * pxPerTick);
    g.x.push(cursor);
    g.noteStart.push(cursor + prefix[bi]! + LEFT_PAD);
    g.pxPerTick.push(pxPerTick);
    g.tailStart.push(tailStart);
    g.tailPxPerTick.push(pxPerTick + (nextPrefix + tailRoom) / (bar.ticks - tailStart));
    g.width.push(prefix[bi]! + bar.ticks * pxPerTick + tailRoom + endRoom);
    cursor += g.width.at(-1)!;
  });
  g.total = cursor;
  return g;
}

export function offsetInBar(g: BarGeometry, bi: number, intoTicks: number): number {
  const tail = g.tailStart[bi]!;
  const rate = g.pxPerTick[bi]!;
  if (intoTicks <= tail) return intoTicks * rate;
  return tail * rate + (intoTicks - tail) * g.tailPxPerTick[bi]!;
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

function lastAtOrBefore(starts: readonly number[], x: number): number {
  let lo = 0;
  let hi = starts.length - 1;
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
  const rate = g.pxPerTick[bi]!;
  const tailX = g.tailStart[bi]! * rate;
  const ticks =
    into <= tailX ? into / rate : g.tailStart[bi]! + (into - tailX) / g.tailPxPerTick[bi]!;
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
