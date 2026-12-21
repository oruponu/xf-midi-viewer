import { describe, expect, test } from 'bun:test';
import { MAX_BARS } from '../smf/timing.ts';
import type { SmfTiming } from '../smf/timing.ts';
import {
  barCellAt,
  buildScoreRows,
  countScoreBars,
  placeInRows,
  sameScoreRows,
} from './scoreRows.ts';
import type { BarFit } from './scoreRows.ts';

const rows = (barsPerRow: number, ...specs: [number, number][]) =>
  specs.map(([startBar, barCount]) => ({ startBar, barCount, barsPerRow }));

const row = (startBar: number, barCount: number, barsPerRow: number) => ({
  startBar,
  barCount,
  barsPerRow,
});

const fitsUpTo =
  (maxBarsPerRow: Record<number, number>): BarFit =>
  (bar, barsPerRow) =>
    barsPerRow <= (maxBarsPerRow[bar] ?? Infinity);

describe('buildScoreRows', () => {
  test('returns no rows for an empty score', () => {
    expect(buildScoreRows(0, 4, [])).toEqual([]);
  });

  test('splits the score into fixed rows without section starts', () => {
    expect(buildScoreRows(10, 4, [])).toEqual(rows(4, [1, 4], [5, 4], [9, 2]));
  });

  test('starts a new row at each section start', () => {
    expect(buildScoreRows(13, 4, [2, 6])).toEqual(rows(4, [1, 1], [2, 4], [6, 4], [10, 4]));
  });

  test('leaves a short row before the next section', () => {
    expect(buildScoreRows(22, 4, [10, 19])).toEqual(
      rows(4, [1, 4], [5, 4], [9, 1], [10, 4], [14, 4], [18, 1], [19, 4]),
    );
  });

  test('counts rows of two bars on narrow screens', () => {
    expect(buildScoreRows(8, 2, [3, 6])).toEqual(rows(2, [1, 2], [3, 2], [5, 1], [6, 2], [8, 1]));
  });

  test('ignores duplicate and unsorted section starts', () => {
    expect(buildScoreRows(9, 4, [5, 2, 5])).toEqual(rows(4, [1, 1], [2, 3], [5, 4], [9, 1]));
  });

  test('ignores section starts at bar 1 or outside the score', () => {
    expect(buildScoreRows(6, 4, [1, 0, 7, 12])).toEqual(rows(4, [1, 4], [5, 2]));
  });

  test('keeps the fixed rows when every bar fits', () => {
    expect(buildScoreRows(8, 4, [], () => true)).toEqual(rows(4, [1, 4], [5, 4]));
  });

  test('halves a row with a bar that does not fit', () => {
    expect(buildScoreRows(8, 4, [], fitsUpTo({ 2: 2 }))).toEqual([
      row(1, 2, 2),
      row(3, 2, 2),
      row(5, 4, 4),
    ]);
  });

  test('halves only the half that still does not fit', () => {
    expect(buildScoreRows(4, 4, [], fitsUpTo({ 1: 1 }))).toEqual([
      row(1, 1, 1),
      row(2, 1, 1),
      row(3, 2, 2),
    ]);
  });

  test('splits a three-bar row into two bars and one bar', () => {
    expect(buildScoreRows(3, 4, [], fitsUpTo({ 3: 2 }))).toEqual([row(1, 2, 2), row(3, 1, 2)]);
  });

  test('widens a single-bar row instead of splitting it', () => {
    expect(buildScoreRows(5, 4, [], fitsUpTo({ 5: 1 }))).toEqual([row(1, 4, 4), row(5, 1, 1)]);
  });

  test('gives a bar that fits nowhere a full row', () => {
    expect(buildScoreRows(4, 4, [], fitsUpTo({ 2: 0 }))).toEqual([
      row(1, 1, 1),
      row(2, 1, 1),
      row(3, 2, 2),
    ]);
  });

  test('splits rows within each section', () => {
    expect(buildScoreRows(8, 4, [5], fitsUpTo({ 6: 2 }))).toEqual([
      row(1, 4, 4),
      row(5, 2, 2),
      row(7, 2, 2),
    ]);
  });

  test('halves two-bar rows on narrow screens', () => {
    expect(buildScoreRows(4, 2, [], fitsUpTo({ 3: 1 }))).toEqual([
      row(1, 2, 2),
      row(3, 1, 1),
      row(4, 1, 1),
    ]);
  });

  test('builds rows up to MAX_BARS and ignores a section start after it', () => {
    const result = buildScoreRows(MAX_BARS, 4, [MAX_BARS + 5]);
    expect(result).toHaveLength(MAX_BARS / 4);
    expect(result.at(-1)).toEqual(row(MAX_BARS - 3, 4, 4));
  });
});

const timing: SmfTiming = {
  ppq: 480,
  timeSignatures: [
    {
      tick: 0,
      signature: {
        numerator: 4,
        denominator: 4,
        clocksPerClick: 24,
        thirtySecondNotesPerQuarter: 8,
      },
    },
  ],
  keySignatures: [],
};
const BAR = 1920;

describe('sameScoreRows', () => {
  test('treats rows built again from the same layout as the same', () => {
    expect(sameScoreRows(rows(4, [1, 4], [5, 2]), rows(4, [1, 4], [5, 2]))).toBe(true);
  });

  test('tells apart a different number of rows', () => {
    expect(sameScoreRows(rows(4, [1, 4]), rows(4, [1, 4], [5, 2]))).toBe(false);
  });

  test('tells apart a row with another bar count', () => {
    expect(sameScoreRows(rows(4, [1, 4], [5, 2]), rows(4, [1, 4], [5, 1]))).toBe(false);
  });

  test('tells apart a row with another bars-per-row', () => {
    expect(sameScoreRows([row(1, 2, 4)], [row(1, 2, 2)])).toBe(false);
  });
});

describe('countScoreBars', () => {
  test('returns 0 without chords, rehearsal marks or lyrics', () => {
    expect(countScoreBars([], BAR * 3, timing)).toBe(0);
  });

  test('ends at the bar of the last mark when the song ends earlier', () => {
    expect(countScoreBars([0, BAR * 4], BAR, timing)).toBe(5);
  });

  test('extends to the bar containing the end of the song', () => {
    expect(countScoreBars([0, BAR * 4], BAR * 6 + 240, timing)).toBe(7);
  });

  test('does not add a bar for a song ending on a bar line', () => {
    expect(countScoreBars([0], BAR * 2, timing)).toBe(2);
  });

  test('stops at MAX_BARS for a song that ends far later', () => {
    expect(countScoreBars([0], BAR * 20_000, timing)).toBe(MAX_BARS);
  });

  test('stops at MAX_BARS for a mark far after the end of the song', () => {
    expect(countScoreBars([0, BAR * 20_000], BAR, timing)).toBe(MAX_BARS);
  });
});

describe('placeInRows', () => {
  const split = [row(1, 4, 4), row(5, 2, 2), row(7, 2, 2)];
  const place = (positions: number[]) => placeInRows(positions, (pos) => pos, split);

  test('returns a list for every row, empty or not', () => {
    expect(place([])).toEqual([[], [], []]);
  });

  test('places items by their position in their row', () => {
    expect(place([0, 2.5, 4, 5.5, 7])).toEqual([
      [
        { item: 0, xPercent: 0, barIndex: 0 },
        { item: 2.5, xPercent: 62.5, barIndex: 2 },
      ],
      [
        { item: 4, xPercent: 0, barIndex: 0 },
        { item: 5.5, xPercent: 75, barIndex: 1 },
      ],
      [{ item: 7, xPercent: 50, barIndex: 1 }],
    ]);
  });

  test('keeps the order of the items and leaves out those outside the rows', () => {
    expect(place([3, 8, 1, -1])[0]!.map((p) => p.item)).toEqual([3, 1]);
  });
});

describe('barCellAt', () => {
  const four = [row(1, 4, 4), row(5, 4, 4)];

  test('finds the row and the bar inside it', () => {
    expect(barCellAt(6.5, four)).toEqual({ row: 1, cell: 2 });
  });

  test('moves to the next row exactly at a row boundary', () => {
    expect(barCellAt(4, four)).toEqual({ row: 1, cell: 0 });
  });

  test('follows rows split into fewer bars', () => {
    const split = [row(1, 4, 4), row(5, 2, 2), row(7, 2, 2)];
    expect(barCellAt(6.25, split)).toEqual({ row: 2, cell: 0 });
  });

  test('returns null outside the rows', () => {
    expect(barCellAt(0, [])).toBeNull();
    expect(barCellAt(NaN, four)).toBeNull();
    expect(barCellAt(-0.5, four)).toBeNull();
    expect(barCellAt(8, four)).toBeNull();
  });

  test('leaves gaps before and between rows empty', () => {
    const partial = rows(4, [3, 1], [5, 2]);
    expect(barCellAt(1.5, partial)).toBeNull();
    expect(barCellAt(2.99, partial)).toEqual({ row: 0, cell: 0 });
    expect(barCellAt(3, partial)).toBeNull();
    expect(barCellAt(4, partial)).toEqual({ row: 1, cell: 0 });
  });

  test('finds every bar across section breaks and uneven splits in a long score', () => {
    const split = buildScoreRows(512, 4, [11, 125, 509], fitsUpTo({ 4: 2, 128: 1, 510: 1 }));
    split.forEach(({ startBar, barCount }, row) => {
      for (let cell = 0; cell < barCount; cell += 1) {
        const pos = startBar - 1 + cell;
        expect(barCellAt(pos, split)).toEqual({ row, cell });
        expect(barCellAt(pos + 0.99, split)).toEqual({ row, cell });
      }
    });
  });
});
