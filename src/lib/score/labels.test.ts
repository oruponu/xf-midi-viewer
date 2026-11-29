import { describe, expect, test } from 'bun:test';
import type { ScoreBar } from './bars.ts';
import { buildGeometry, tickToX } from './geometry.ts';
import { placeLabels } from './labels.ts';
import type { ScoreModel } from './notation.ts';
import type { ScoreItem } from './rhythm.ts';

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

const WHOLE: ScoreItem = { startGrid: 0, lenGrid: 96, keys: [60], tieFromPrev: false };

const model: ScoreModel = {
  bars: Array.from({ length: 4 }, (_, i) => bar(i)),
  staves: [
    {
      channel: 0,
      kind: 'pitched',
      clef: 'treble',
      bars: Array.from({ length: 4 }, () => [WHOLE]),
      continuation: false,
      marks: [],
      labels: [],
    },
  ],
  gridTicks: GRID,
};
const g = buildGeometry(model, () => 0);
const xAt = (tick: number) => tickToX(g, model.bars, tick);

describe('placeLabels', () => {
  test('pushes a label right of the one before it in the same page', () => {
    const placed = placeLabels(g, model.bars, [0, 20], [50, 50], 4, [0, 2]);
    expect(placed[1]!.x).toBe(xAt(0) + 54);
  });

  test('does not push the first label of a page by the page before', () => {
    const ticks = [2 * BAR - 20, 2 * BAR];
    expect(placeLabels(g, model.bars, ticks, [500, 10], 4)[1]!.x).toBeGreaterThan(xAt(2 * BAR));
    expect(placeLabels(g, model.bars, ticks, [500, 10], 4, [0, 2])[1]!.x).toBe(xAt(2 * BAR));
  });

  test('keeps a label pushed past its page in the last bar of the page', () => {
    const ticks = [2 * BAR - 40, 2 * BAR - 20];
    expect(placeLabels(g, model.bars, ticks, [500, 10], 4)[1]!.bar).toBeGreaterThan(1);
    expect(placeLabels(g, model.bars, ticks, [500, 10], 4, [0, 2])[1]!.bar).toBe(1);
  });

  test('keeps a label pushed past the last page in the last bar', () => {
    const placed = placeLabels(g, model.bars, [4 * BAR - 20, 4 * BAR - 10], [500, 10], 4, [0, 2]);
    expect(placed[1]!.bar).toBe(3);
  });

  test('accepts repeated first bars of split pages', () => {
    const placed = placeLabels(
      g,
      model.bars,
      [BAR, BAR + 20, 2 * BAR],
      [50, 50, 10],
      4,
      [0, 1, 1, 2],
    );
    expect(placed.map((p) => p.x)).toEqual([xAt(BAR), xAt(BAR) + 54, xAt(2 * BAR)]);
  });

  test('returns the labels in the order given', () => {
    const placed = placeLabels(g, model.bars, [BAR, 0], [10, 10], 4);
    expect(placed.map((p) => p.bar)).toEqual([1, 0]);
  });
});
