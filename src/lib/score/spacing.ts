import type { ScoreModel } from './notation.ts';
import type { ScoreItem } from './rhythm.ts';
import { SIXTEENTH } from './subdivision.ts';

// All lengths are in VexFlow units, before the view scales them down.
// The barline sits LEFT_PAD before the next downbeat, so a bar's last item needs room for a
// notehead (about 12), LEFT_PAD and a little over half a staff space before the barline.
export const LAST_ITEM_ROOM = 36;
export const SIXTEENTH_SPACE = 24;
export const NOTE_ROOM = 20;
export const DOT_ROOM = 6;
export const ACCIDENTAL_ROOM = 10;

export interface BarSpacing {
  // Ticks into the bar, from 0 to the bar's length.
  ticks: number[];
  // Width and stretchability of each segment between consecutive ticks.
  widths: number[];
  weights: number[];
}

function space(lenGrid: number): number {
  return SIXTEENTH_SPACE * Math.sqrt(lenGrid / SIXTEENTH);
}

// Spreads what the segments from `from` to `to` lack of `room` over them by stretchability.
export function widenTo(s: BarSpacing, from: number, to: number, room: number): void {
  const first = s.ticks.indexOf(from);
  const end = s.ticks.indexOf(to);
  let sum = 0;
  let weight = 0;
  for (let k = first; k < end; k++) {
    sum += s.widths[k]!;
    weight += s.weights[k]!;
  }
  const lack = room - sum;
  if (lack <= 0) return;
  for (let k = first; k < end; k++) s.widths[k]! += (lack * s.weights[k]!) / weight;
}

// [letter, alteration] of each pitch class, spelled as the score spells it.
const SHARP_SPELLING = [
  [0, 0],
  [0, 1],
  [1, 0],
  [1, 1],
  [2, 0],
  [3, 0],
  [3, 1],
  [4, 0],
  [4, 1],
  [5, 0],
  [5, 1],
  [6, 0],
] as const;
const FLAT_SPELLING = [
  [0, 0],
  [1, -1],
  [1, 0],
  [2, -1],
  [2, 0],
  [3, 0],
  [4, -1],
  [4, 0],
  [5, -1],
  [5, 0],
  [6, -1],
  [6, 0],
] as const;
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6];
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];

// An estimate: the score's accidentals are only known once VexFlow draws the bar.
export function accidentals(items: readonly ScoreItem[], keySharps: number): boolean[] {
  const spelling = keySharps < 0 ? FLAT_SPELLING : SHARP_SPELLING;
  const key = [0, 0, 0, 0, 0, 0, 0];
  if (keySharps > 0) for (const l of SHARP_ORDER.slice(0, keySharps)) key[l] = 1;
  else for (const l of FLAT_ORDER.slice(0, -keySharps)) key[l] = -1;
  const altered = new Map<number, number>();
  return items.map((it) => {
    if (it.tieFromPrev) return false;
    let marked = false;
    for (const k of it.keys) {
      const [letter, alteration] = spelling[k % 12]!;
      const step = (Math.floor(k / 12) - 1) * 7 + letter;
      if ((altered.get(step) ?? key[letter]!) !== alteration) marked = true;
      altered.set(step, alteration);
    }
    return marked;
  });
}

export function itemRoom(item: ScoreItem, nextHasAccidental: boolean): number {
  const written = item.triplet ? (item.lenGrid * 3) / 2 : item.lenGrid;
  const dotted = written % 9 === 0;
  return NOTE_ROOM + (dotted ? DOT_ROOM : 0) + (nextHasAccidental ? ACCIDENTAL_ROOM : 0);
}

// Each segment between item starts on any staff, and the anchors, gets the room of the shortest
// item sounding in it, so short notes keep their spacing under a long one.
export function noteSpacing(model: ScoreModel, bi: number, anchors: readonly number[]): BarSpacing {
  const bar = model.bars[bi]!;
  const grid = model.gridTicks;
  const lists = model.staves.flatMap((staff) => [
    {
      items: staff.bars[bi] ?? [],
      marked: staff.kind === 'pitched' && staff.clef !== 'percussion',
    },
    { items: staff.lowerBars?.[bi] ?? [], marked: false },
  ]);
  const starts = new Set([0, bar.ticks, ...anchors]);
  for (const { items } of lists) {
    for (const it of items) if (!it.hidden) starts.add(it.startGrid * grid);
  }
  const ticks = [...starts].sort((a, b) => a - b);
  const widths = ticks.slice(1).map((end, k) => {
    const from = ticks[k]!;
    let shortest = Infinity;
    for (const { items } of lists) {
      for (const it of items) {
        const start = it.startGrid * grid;
        if (start <= from && from < start + it.lenGrid * grid) {
          shortest = Math.min(shortest, it.lenGrid);
        }
      }
    }
    const d = shortest === Infinity ? bar.ticks / grid : shortest;
    return (space(d) * (end - from)) / grid / d;
  });
  const s: BarSpacing = { ticks, widths, weights: [...widths] };
  for (const { items, marked } of lists) {
    const drawn = items.filter((it) => !it.hidden);
    const marks = marked ? accidentals(drawn, bar.keySharps) : [];
    drawn.forEach((it, i) => {
      const next = drawn[i + 1];
      const room = itemRoom(it, marks[i + 1] ?? false);
      if (next) widenTo(s, it.startGrid * grid, next.startGrid * grid, room);
      else widenTo(s, it.startGrid * grid, bar.ticks, Math.max(room, LAST_ITEM_ROOM));
    });
  }
  return s;
}
