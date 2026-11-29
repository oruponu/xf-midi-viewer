import { describe, expect, test } from 'bun:test';
import type { ScoreBar } from './bars.ts';
import { fitPages, labelReach } from './fit.ts';
import { buildGeometry, tickToX } from './geometry.ts';
import type { BarGeometry, LabelRow } from './geometry.ts';
import { placeLabels } from './labels.ts';
import type { ScoreModel } from './notation.ts';
import { buildScorePages, MIN_PAGE_WIDTH } from './pages.ts';
import type { ScorePage } from './pages.ts';
import type { ScoreItem } from './rhythm.ts';

const GRID = 20;
const BAR = 1920;
const LAST_BEAT = 72 * GRID;
const WIDTH = 500;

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

const note = (startGrid: number, lenGrid: number): ScoreItem => ({
  startGrid,
  lenGrid,
  keys: [60],
  tieFromPrev: false,
});
const QUARTERS = [0, 24, 48, 72].map((s) => note(s, 24));
const SIXTEENTHS = Array.from({ length: 16 }, (_, i) => note(i * 6, 6));

function scoreModel(bars: ScoreItem[][]): ScoreModel {
  return {
    bars: bars.map((_, i) => bar(i)),
    staves: [
      {
        channel: 0,
        kind: 'pitched',
        clef: 'treble',
        bars,
        continuation: false,
        marks: [],
        labels: [],
      },
    ],
    gridTicks: GRID,
  };
}

// Bars 222 wide, so a page of 500 holds two.
const model = scoreModel(Array.from({ length: 6 }, () => QUARTERS));
const ZERO_KEYS = model.bars.map(() => 0);
const row = (ticks: number[], widths: number[]): LabelRow => ({ ticks, widths, gap: 2 });
const geometryOf = (m: ScoreModel, rows: LabelRow[]) =>
  buildGeometry(m, () => 30, { labels: rows });
const spans = (ps: readonly ScorePage[]) => ps.map((p) => [p.firstBar, p.lastBar]);
const barEnd = (g: BarGeometry, bi: number) => g.x[bi]! + g.width[bi]!;

describe('labelReach', () => {
  test('is the last barline without labels', () => {
    const g = geometryOf(model, []);
    expect(labelReach(g, model.bars, [], 0, 1)).toBe(barEnd(g, 1));
  });

  test('reaches the end of a label hanging past the last barline', () => {
    const rows = [row([BAR + LAST_BEAT], [70])];
    const g = geometryOf(model, rows);
    const x = tickToX(g, model.bars, BAR + LAST_BEAT);
    expect(x + 70).toBeGreaterThan(barEnd(g, 1));
    expect(labelReach(g, model.bars, rows, 0, 1)).toBe(x + 70);
  });

  test('leaves out labels outside the bars', () => {
    const rows = [row([2 * BAR], [1000])];
    const g = geometryOf(model, []);
    expect(labelReach(g, model.bars, rows, 0, 1)).toBe(barEnd(g, 1));
  });
});

describe('fitPages', () => {
  test('fills each page to the page width', () => {
    const g = geometryOf(model, []);
    const r = fitPages(g, model.bars, [], WIDTH, ZERO_KEYS);
    expect(spans(r.pages)).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
    for (const p of r.pages) expect(p.end - p.start).toBeCloseTo(WIDTH, 3);
    expect(r.pages.at(-1)!.end).toBeCloseTo(r.geometry.total, 9);
  });

  test('ends a page with a long label in its last bar at the page width', () => {
    const rows = [row([BAR + LAST_BEAT], [70])];
    const g = geometryOf(model, rows);
    const r = fitPages(g, model.bars, rows, WIDTH, ZERO_KEYS);
    const p = r.pages[0]!;
    expect([p.firstBar, p.lastBar]).toEqual([0, 1]);
    expect(labelReach(r.geometry, model.bars, rows, 0, 1) - p.start).toBeCloseTo(WIDTH, 3);
    expect(p.end - p.start).toBeLessThan(WIDTH - 1);
  });

  test('fits a page whose last bar holds a label pushed from the one before', () => {
    const ticks = [BAR + 48 * GRID, BAR + LAST_BEAT];
    const rows = [row(ticks, [90, 40])];
    const g = geometryOf(model, []);
    expect(placeLabels(g, model.bars, ticks, [90, 40], 2)[1]!.x).toBeGreaterThan(
      tickToX(g, model.bars, ticks[1]!),
    );
    const r = fitPages(g, model.bars, rows, WIDTH, ZERO_KEYS);
    const p = r.pages[0]!;
    expect([p.firstBar, p.lastBar]).toEqual([0, 1]);
    expect(labelReach(r.geometry, model.bars, rows, 0, 1) - p.start).toBeCloseTo(WIDTH, 3);
  });

  test('adds the hidden key change to the page', () => {
    const g = geometryOf(model, []);
    const keys = [0, 0, 40, 0, 0, 0];
    const r = fitPages(g, model.bars, [], WIDTH, keys);
    const p = r.pages[1]!;
    expect([p.firstBar, p.lastBar]).toEqual([2, 3]);
    expect(p.end - p.start).toBeCloseTo(WIDTH + 40, 3);
  });

  test('cuts a bar whose labels do not fit and leaves it as it is', () => {
    const rows = [row([2 * BAR + LAST_BEAT], [400])];
    const g = geometryOf(model, []);
    const r = fitPages(g, model.bars, rows, WIDTH, ZERO_KEYS);
    expect(spans(r.pages)).toEqual([
      [0, 1],
      [2, 2],
      [2, 2],
      [3, 4],
      [5, 5],
    ]);
    expect(r.geometry.width[2]).toBe(g.width[2]!);
    const last = r.pages[2]!;
    expect(labelReach(r.geometry, model.bars, rows, 2, 2) - last.start).toBeLessThanOrEqual(WIDTH);
    expect(r.pages[3]!.end - r.pages[3]!.start).toBeCloseTo(WIDTH, 3);
    expect(Number.isFinite(r.geometry.total)).toBe(true);
  });

  test('shifts a split page by the pages filled before it', () => {
    // Bar 2 is 426 wide, over a page of 400.
    const mixed = scoreModel([QUARTERS, QUARTERS, SIXTEENTHS, QUARTERS, QUARTERS]);
    const g = geometryOf(mixed, []);
    const r = fitPages(
      g,
      mixed.bars,
      [],
      400,
      mixed.bars.map(() => 0),
    );
    expect(spans(r.pages)).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
      [2, 2],
      [3, 3],
      [4, 4],
    ]);
    expect(r.pages[0]!.start).toBe(0);
    for (let i = 1; i < r.pages.length; i++) {
      expect(r.pages[i]!.start).toBeCloseTo(r.pages[i - 1]!.end, 9);
    }
    expect(r.geometry.width[2]).toBe(g.width[2]!);
    expect(r.pages[2]!.start).toBeCloseTo(r.geometry.x[2]!, 9);
    expect(r.pages[3]!.end).toBeCloseTo(barEnd(r.geometry, 2), 9);
    expect(r.pages[1]!.end - r.pages[1]!.start).toBeCloseTo(400, 3);
    expect(r.pages.at(-1)!.end).toBeCloseTo(r.geometry.total, 9);
  });

  test('cuts a split bar exactly at its stretched x and barline', () => {
    // Widths with fractions, so that sums in another order round differently.
    for (let a = 0.1; a < 3; a += 0.173) {
      const widths = [100.1 + a, 0.3 + 90 * a, 777.7 + a, 50.05];
      const x = widths.map((_, i) => widths.slice(0, i).reduce((s, w) => s + w, 0));
      const g: BarGeometry = {
        x,
        width: widths,
        prefix: widths.map(() => 0),
        noteStart: x.map((v) => v + 16),
        breakTicks: widths.map(() => [0, BAR]),
        breakOffsets: widths.map((w) => [0, w]),
        breakWeights: widths.map(() => [1]),
        total: x.at(-1)! + widths.at(-1)!,
      };
      const bars = widths.map((_, i) => bar(i));
      for (const width of [250.7, 301.3, 333.33, 410.01]) {
        const r = fitPages(g, bars, [], width, ZERO_KEYS);
        const pieces = r.pages.filter((p) => p.firstBar === 2);
        expect(pieces.length).toBeGreaterThan(1);
        expect(pieces[0]!.start).toBe(r.geometry.x[2]!);
        expect(pieces.at(-1)!.end).toBe(barEnd(r.geometry, 2));
      }
    }
  });

  test('keeps labels at the end of the song inside the last page', () => {
    const rows = [row([6 * BAR], [30])];
    const g = geometryOf(model, rows);
    const r = fitPages(g, model.bars, rows, WIDTH, ZERO_KEYS);
    const last = r.pages.at(-1)!;
    expect([last.firstBar, last.lastBar]).toEqual([4, 5]);
    const x = tickToX(r.geometry, model.bars, 6 * BAR);
    expect(x + 30 - last.start).toBeCloseTo(WIDTH, 3);
    expect(labelReach(r.geometry, model.bars, rows, 4, 5)).toBe(x + 30);
  });

  test('lays a narrower page out as MIN_PAGE_WIDTH', () => {
    const g = geometryOf(model, []);
    expect(fitPages(g, model.bars, [], 50, ZERO_KEYS)).toEqual(
      fitPages(g, model.bars, [], MIN_PAGE_WIDTH, ZERO_KEYS),
    );
  });

  test('breaks pages by the widths before stretching', () => {
    const rows = [row([BAR + LAST_BEAT, 3 * BAR + LAST_BEAT], [70, 150])];
    const g = geometryOf(model, rows);
    const r = fitPages(g, model.bars, rows, WIDTH, ZERO_KEYS);
    expect(spans(r.pages)).toEqual(
      spans(buildScorePages(g, WIDTH, (f, l) => labelReach(g, model.bars, rows, f, l))),
    );
  });
});
