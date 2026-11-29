import { describe, expect, test } from 'bun:test';
import type { ScoreBar } from './bars.ts';
import type { ScoreModel, ScoreStaff } from './notation.ts';
import type { ScoreItem } from './rhythm.ts';
import {
  accidentals,
  ACCIDENTAL_ROOM,
  DOT_ROOM,
  itemRoom,
  LAST_ITEM_ROOM,
  NOTE_ROOM,
  noteSpacing,
  widenTo,
} from './spacing.ts';
import type { BarSpacing } from './spacing.ts';

const GRID = 20;
const BAR = 1920;

function bar(index: number): ScoreBar {
  return {
    startTick: index * BAR,
    ticks: BAR,
    numerator: 4,
    denominator: 4,
    timeChanged: index === 0,
    keySharps: 0,
    keyChanged: false,
    sectionStart: false,
  };
}

const item = (startGrid: number, lenGrid: number, rest = false): ScoreItem => ({
  startGrid,
  lenGrid,
  keys: rest ? [] : [60],
  tieFromPrev: false,
});

const note = (startGrid: number, lenGrid: number, keys: number[]): ScoreItem => ({
  startGrid,
  lenGrid,
  keys,
  tieFromPrev: false,
});

function staff(bars: ScoreItem[][]): ScoreStaff {
  return {
    channel: 0,
    kind: 'pitched',
    clef: 'treble',
    bars,
    continuation: false,
    marks: [],
    labels: [],
  };
}

function scoreModel(...staves: ScoreItem[][][]): ScoreModel {
  return {
    bars: staves[0]!.map((_, i) => bar(i)),
    staves: staves.map(staff),
    gridTicks: GRID,
  };
}

function expectSpacing(s: BarSpacing, ticks: number[], widths: number[]) {
  expect(s.ticks).toEqual(ticks);
  expect(s.widths).toHaveLength(widths.length);
  s.widths.forEach((w, k) => expect(w).toBeCloseTo(widths[k]!, 9));
}

const quarters = [item(0, 24), item(24, 24), item(48, 24), item(72, 24)];
const sixteenths = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => item(from + i * 6, 6));

describe('noteSpacing', () => {
  test('spaces a note by the square root of its length', () => {
    expectSpacing(
      noteSpacing(scoreModel([quarters]), 0, []),
      [0, 480, 960, 1440, 1920],
      [48, 48, 48, 48],
    );
    expectSpacing(noteSpacing(scoreModel([[item(0, 96)]]), 0, []), [0, 1920], [96]);
  });

  test('gives the last item its room before the barline', () => {
    const s = noteSpacing(scoreModel([sixteenths(0, 16)]), 0, []);
    expect(s.widths.slice(0, 15).every((w) => Math.abs(w - 24) < 1e-9)).toBe(true);
    expect(s.widths[15]).toBeCloseTo(LAST_ITEM_ROOM, 9);
  });

  test('takes the shortest note sounding across staves', () => {
    const model = scoreModel([[item(0, 96)]], [[...sixteenths(0, 4), item(24, 72)]]);
    expectSpacing(
      noteSpacing(model, 0, []),
      [0, 120, 240, 360, 480, 1920],
      [24, 24, 24, 24, 24 * Math.sqrt(12)],
    );
  });

  test('does not push apart segments cut short by another staff', () => {
    const triplet = (startGrid: number): ScoreItem => ({ ...item(startGrid, 8), triplet: 24 });
    const model = scoreModel(
      [[triplet(0), triplet(8), triplet(16), item(24, 72)]],
      [[...sixteenths(0, 4), item(24, 72)]],
    );
    expectSpacing(
      noteSpacing(model, 0, []),
      [0, 120, 160, 240, 320, 360, 480, 1920],
      [24, 8, 16, 16, 8, 24, 24 * Math.sqrt(12)],
    );
  });

  test('keeps thirty-seconds a note room apart', () => {
    const s = noteSpacing(scoreModel([[item(0, 3), item(3, 3), item(6, 18), item(24, 72)]]), 0, []);
    expect(s.widths[0]).toBeCloseTo(NOTE_ROOM, 9);
    expect(s.widths[1]).toBeCloseTo(NOTE_ROOM, 9);
  });

  test('makes room for an accidental on the next note', () => {
    const items = [note(0, 3, [60]), note(3, 3, [66]), item(6, 18), item(24, 72)];
    const s = noteSpacing(scoreModel([items]), 0, []);
    expect(s.widths[0]).toBeCloseTo(NOTE_ROOM + ACCIDENTAL_ROOM, 9);
    expect(s.widths[1]).toBeCloseTo(NOTE_ROOM, 9);
  });

  test('takes hidden rests into the shortest length', () => {
    const hidden: ScoreItem = { ...item(48, 48, true), hidden: true };
    // The hidden rest's start is not a break; the segment after the anchor takes d from it.
    expectSpacing(
      noteSpacing(scoreModel([[item(0, 48), hidden]]), 0, [72 * GRID]),
      [0, 1440, 1920],
      [36 * Math.sqrt(8), 12 * Math.sqrt(8)],
    );
  });

  test('treats a bar without items as a whole note', () => {
    const model = { ...scoreModel([[item(0, 96)]]), staves: [] };
    expectSpacing(noteSpacing(model, 0, []), [0, 1920], [96]);
  });

  test('cuts a segment at an anchor off the notes', () => {
    expectSpacing(
      noteSpacing(scoreModel([[item(0, 96)]]), 0, [1680, 0]),
      [0, 1680, 1920],
      [84, 12],
    );
  });
});

describe('widenTo', () => {
  const spacing = (): BarSpacing => ({
    ticks: [0, 1, 2, 3],
    widths: [10, 20, 30],
    weights: [10, 20, 30],
  });

  test('spreads what a range lacks by weight', () => {
    const s = spacing();
    widenTo(s, 0, 2, 45);
    expect(s.widths).toEqual([15, 30, 30]);
  });

  test('leaves a range that already has the room', () => {
    const s = spacing();
    widenTo(s, 0, 2, 30);
    expect(s.widths).toEqual([10, 20, 30]);
  });
});

describe('accidentals', () => {
  const notes = (keys: number[]) => keys.map((k, i) => note(i * 24, 24, [k]));

  test('marks notes outside the key signature', () => {
    expect(accidentals(notes([66, 66, 65, 77]), 0)).toEqual([true, false, true, false]);
  });

  test('reads the key signature', () => {
    expect(accidentals(notes([66, 65]), 1)).toEqual([false, true]);
    expect(accidentals(notes([70, 71]), -1)).toEqual([false, true]);
  });

  test('skips rests and tied notes', () => {
    const tied = { ...note(24, 24, [66]), tieFromPrev: true };
    expect(accidentals([item(0, 24, true), tied], 0)).toEqual([false, false]);
  });
});

describe('itemRoom', () => {
  test('adds room for a dot and for the next accidental', () => {
    expect(itemRoom(item(0, 18), false)).toBe(NOTE_ROOM + DOT_ROOM);
    expect(itemRoom(item(0, 12), true)).toBe(NOTE_ROOM + ACCIDENTAL_ROOM);
    expect(itemRoom({ ...item(0, 12), triplet: 24 }, false)).toBe(NOTE_ROOM + DOT_ROOM);
    expect(itemRoom({ ...item(0, 8), triplet: 24 }, false)).toBe(NOTE_ROOM);
  });
});
