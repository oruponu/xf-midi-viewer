import { describe, expect, test } from 'bun:test';
import { releaseVelocity } from '../momentum.ts';
import { buildGeometry, LEFT_PAD } from './geometry.ts';
import type { BarGeometry } from './geometry.ts';
import type { ScoreBar } from './bars.ts';
import type { ScoreModel } from './notation.ts';
import {
  buildScorePages,
  createWheelPager,
  dragAxis,
  dragSlide,
  dragTurn,
  pageIndexAt,
  pageStartTick,
  pageViewStart,
  releaseTurn,
  settleSlide,
  turnPage,
  wheelTurn,
} from './pages.ts';
import type { ScorePage } from './pages.ts';

const BAR = 1920;

function barsOf(count: number): ScoreBar[] {
  return Array.from({ length: count }, (_, i) => ({
    startTick: i * BAR,
    ticks: BAR,
    numerator: 4,
    denominator: 4,
    timeChanged: i === 0,
    keySharps: 0,
    keyChanged: false,
    sectionStart: false,
  }));
}

// Ticks advance in proportion to the bar's width.
function geometryOf(widths: number[]): BarGeometry {
  const x: number[] = [];
  let cursor = 0;
  for (const w of widths) {
    x.push(cursor);
    cursor += w;
  }
  return {
    x,
    width: widths,
    prefix: widths.map(() => 0),
    noteStart: x.map((v) => v + LEFT_PAD),
    breakTicks: widths.map(() => [0, BAR]),
    breakOffsets: widths.map((w) => [0, w]),
    breakWeights: widths.map(() => [1]),
    total: cursor,
  };
}

const WIDTHS = [400, 400, 400, 300, 1000, 2500, 200];
const g = geometryOf(WIDTHS);
const bars = barsOf(WIDTHS.length);
const pages = buildScorePages(g, 1000);

describe('buildScorePages', () => {
  test('packs bars while they fit and splits a bar wider than the page', () => {
    expect(pages).toEqual([
      { start: 0, end: 800, firstBar: 0, lastBar: 1 },
      { start: 800, end: 1500, firstBar: 2, lastBar: 3 },
      { start: 1500, end: 2500, firstBar: 4, lastBar: 4 },
      { start: 2500, end: 3500, firstBar: 5, lastBar: 5 },
      { start: 3500, end: 4500, firstBar: 5, lastBar: 5 },
      { start: 4500, end: 5000, firstBar: 5, lastBar: 5 },
      { start: 5000, end: 5200, firstBar: 6, lastBar: 6 },
    ]);
  });

  const overhangAt = (geo: BarGeometry, bar: number, by: number) => (_: number, l: number) =>
    geo.x[l]! + geo.width[l]! + (l === bar ? by : 0);
  const spans = (ps: ScorePage[]) => ps.map((p) => [p.firstBar, p.lastBar]);

  test('takes off only the overhang of the last bar of each page', () => {
    const geo = geometryOf([400, 400, 400, 400]);
    expect(spans(buildScorePages(geo, 1000, overhangAt(geo, 1, 300)))).toEqual([
      [0, 0],
      [1, 2],
      [3, 3],
    ]);
  });

  test('takes the next bar in when it ends the page within the width', () => {
    const geo = geometryOf([300, 500, 150]);
    expect(spans(buildScorePages(geo, 1000, overhangAt(geo, 1, 300)))).toEqual([[0, 2]]);
  });

  test('cuts a bar whose labels do not fit so that its last piece holds them', () => {
    const geo = geometryOf([600, 600]);
    expect(buildScorePages(geo, 1000, overhangAt(geo, 0, 500))).toEqual([
      { start: 0, end: 100, firstBar: 0, lastBar: 0 },
      { start: 100, end: 600, firstBar: 0, lastBar: 0 },
      { start: 600, end: 1200, firstBar: 1, lastBar: 1 },
    ]);
  });

  test('cuts the rest of such a bar by the page width', () => {
    const geo = geometryOf([2600, 600]);
    expect(buildScorePages(geo, 1000, overhangAt(geo, 0, 999.5))).toEqual([
      { start: 0, end: 1000, firstBar: 0, lastBar: 0 },
      { start: 1000, end: 2000, firstBar: 0, lastBar: 0 },
      { start: 2000, end: 2599.5, firstBar: 0, lastBar: 0 },
      { start: 2599.5, end: 2600, firstBar: 0, lastBar: 0 },
      { start: 2600, end: 3200, firstBar: 1, lastBar: 1 },
    ]);
  });

  test('puts a bar alone when its labels are wider than the page', () => {
    const geo = geometryOf([600, 600]);
    expect(buildScorePages(geo, 1000, overhangAt(geo, 0, 1000))).toEqual([
      { start: 0, end: 600, firstBar: 0, lastBar: 0 },
      { start: 600, end: 1200, firstBar: 1, lastBar: 1 },
    ]);
  });

  test('covers the whole strip without gaps or overlaps', () => {
    for (const width of [150, 640, 1000, 9999]) {
      const built = buildScorePages(g, width);
      expect(built[0]!.start).toBe(0);
      expect(built.at(-1)!.end).toBe(g.total);
      built.slice(1).forEach((p, i) => expect(p.start).toBe(built[i]!.end));
    }
  });

  test('treats a page narrower than the minimum as the minimum', () => {
    expect(buildScorePages(g, 0)).toEqual(buildScorePages(g, 100));
    expect(buildScorePages(g, -50)).toEqual(buildScorePages(g, 100));
  });

  test('returns no pages without bars', () => {
    expect(buildScorePages(geometryOf([]), 1000)).toEqual([]);
  });
});

describe('pageIndexAt', () => {
  test('finds the page of the bar that contains the tick', () => {
    expect(pageIndexAt(pages, g, bars, 0)).toBe(0);
    expect(pageIndexAt(pages, g, bars, 2 * BAR)).toBe(1);
    expect(pageIndexAt(pages, g, bars, 6 * BAR)).toBe(6);
  });

  test('stays on the page until the tick leaves its last bar', () => {
    // The playhead x is already past the page end here.
    expect(pageIndexAt(pages, g, bars, 2 * BAR - 1)).toBe(0);
  });

  test('advances by x inside a split bar', () => {
    expect(pageIndexAt(pages, g, bars, 5 * BAR)).toBe(3);
    expect(pageIndexAt(pages, g, bars, 5 * BAR + BAR / 2)).toBe(4);
    expect(pageIndexAt(pages, g, bars, 6 * BAR - 1)).toBe(5);
  });

  test('clamps ticks outside the song', () => {
    expect(pageIndexAt(pages, g, bars, -1)).toBe(0);
    expect(pageIndexAt(pages, g, bars, Infinity)).toBe(6);
  });

  test('returns -1 without pages', () => {
    expect(pageIndexAt([], geometryOf([]), [], 0)).toBe(-1);
  });
});

describe('pageStartTick', () => {
  test('is the start of the first bar on a page that starts at a barline', () => {
    expect(pageStartTick(pages[1]!, g, bars)).toBe(2 * BAR);
  });

  test('is the tick at the page start inside a split bar', () => {
    const expected = 5 * BAR + (3500 - (2500 + LEFT_PAD)) / (2500 / BAR);
    expect(pageStartTick(pages[4]!, g, bars)).toBeCloseTo(expected);
  });
});

describe('pageViewStart', () => {
  const leads = [0, 0, 60, 0, 0, 80, 0];

  test('skips the key signature of a first bar that changes key', () => {
    expect(pageViewStart(pages[1]!, g, leads)).toBe(860);
  });

  test('is the page start when the first bar keeps the key', () => {
    expect(pageViewStart(pages[2]!, g, leads)).toBe(1500);
  });

  test('skips the key signature only on the first page of a split bar', () => {
    expect(pageViewStart(pages[3]!, g, leads)).toBe(2580);
    expect(pageViewStart(pages[4]!, g, leads)).toBe(3500);
  });
});

describe('turnPage', () => {
  test('moves one page and stops at both ends', () => {
    expect(turnPage(pages, 2, 1)).toBe(3);
    expect(turnPage(pages, 2, -1)).toBe(1);
    expect(turnPage(pages, 0, -1)).toBe(0);
    expect(turnPage(pages, 6, 1)).toBe(6);
  });
});

describe('wheelTurn', () => {
  test('turns by the horizontal direction when it dominates', () => {
    expect(wheelTurn(40, 0, false)).toBe(1);
    expect(wheelTurn(-40, 10, false)).toBe(-1);
  });

  test('ignores the sideways drift of a vertical scroll', () => {
    expect(wheelTurn(2, 60, false)).toBe(0);
    expect(wheelTurn(-30, 30, false)).toBe(0);
    expect(wheelTurn(0, 60, false)).toBe(0);
  });

  test('reads a vertical wheel as horizontal while Shift is held', () => {
    expect(wheelTurn(0, 60, true)).toBe(1);
    expect(wheelTurn(0, -60, true)).toBe(-1);
    expect(wheelTurn(0, 0, true)).toBe(0);
  });
});

describe('dragTurn', () => {
  test('turns forward on a drag to the left and back on a drag to the right', () => {
    expect(dragTurn(-120, 10)).toBe(1);
    expect(dragTurn(50, 0)).toBe(-1);
  });

  test('ignores a short drag', () => {
    expect(dragTurn(-49, 0)).toBe(0);
  });

  test('ignores a mostly vertical drag that drifts sideways', () => {
    expect(dragTurn(-60, 200)).toBe(0);
    expect(dragTurn(60, -60)).toBe(0);
  });
});

describe('dragAxis', () => {
  test('is horizontal only when the sideways move is larger', () => {
    expect(dragAxis(-6, 2)).toBe('x');
    expect(dragAxis(6, 5)).toBe('x');
    expect(dragAxis(5, 5)).toBe('y');
    expect(dragAxis(3, -8)).toBe('y');
  });
});

describe('dragSlide', () => {
  test('follows the drag up to one page', () => {
    expect(dragSlide(-300, 800, true, true)).toBe(-300);
    expect(dragSlide(300, 800, true, true)).toBe(300);
    expect(dragSlide(-1000, 800, true, true)).toBe(-800);
    expect(dragSlide(1000, 800, true, true)).toBe(800);
  });

  test('gives a little where there is no page to turn to', () => {
    expect(dragSlide(100, 800, false, true)).toBe(20);
    expect(dragSlide(1000, 800, false, true)).toBe(40);
    expect(dragSlide(-100, 800, true, false)).toBe(-20);
    expect(dragSlide(-1000, 800, true, false)).toBe(-40);
    expect(dragSlide(-100, 800, false, true)).toBe(-100);
  });
});

describe('releaseTurn', () => {
  test('turns a slow release past a quarter of the page', () => {
    expect(releaseTurn(-200, 0, 800, true, true)).toBe(1);
    expect(releaseTurn(200, 0, 800, true, true)).toBe(-1);
    expect(releaseTurn(-199, 0, 800, true, true)).toBe(0);
    expect(releaseTurn(-200, 0.29, 800, true, true)).toBe(1);
  });

  test('turns a flick at any distance', () => {
    expect(releaseTurn(-20, -0.3, 800, true, true)).toBe(1);
    expect(releaseTurn(20, 0.3, 800, true, true)).toBe(-1);
  });

  test('goes back on a flick the other way', () => {
    expect(releaseTurn(-600, 0.3, 800, true, true)).toBe(0);
    expect(releaseTurn(600, -0.3, 800, true, true)).toBe(0);
  });

  test('ignores a flick that rested before the release', () => {
    const samples = [
      { t: 0, x: 60, y: 0 },
      { t: 50, x: 0, y: 0 },
    ];
    expect(releaseTurn(-60, releaseVelocity(samples, 60).vx, 800, true, true)).toBe(1);
    expect(releaseTurn(-60, releaseVelocity(samples, 101).vx, 800, true, true)).toBe(0);
  });

  test('stays where there is no page to turn to', () => {
    expect(releaseTurn(40, 1, 100, false, true)).toBe(0);
    expect(releaseTurn(-40, -1, 100, true, false)).toBe(0);
    expect(releaseTurn(0, -1, 800, true, true)).toBe(0);
  });
});

describe('settleSlide', () => {
  test('slows down to rest at zero', () => {
    expect(settleSlide(-400, 0, 200)).toBe(-400);
    expect(settleSlide(-400, 100, 200)).toBe(-50);
    expect(settleSlide(-400, 200, 200)).toBe(0);
    expect(settleSlide(400, 500, 200)).toBe(0);
  });
});

describe('createWheelPager', () => {
  test('turns a page on every notch of a stepped wheel', () => {
    const pager = createWheelPager();
    expect(pager(100, true, 1000)).toBe(1);
    expect(pager(100, true, 1100)).toBe(1);
    expect(pager(100, true, 1180)).toBe(1);
    expect(pager(-100, true, 1260)).toBe(-1);
  });

  test('adds up the small steps of a stepped wheel', () => {
    const pager = createWheelPager();
    expect([10, 10, 10, 10].map((delta, i) => pager(delta, true, 1000 + i * 16))).toEqual([
      0, 0, 0, 1,
    ]);
  });

  test('starts over when a stepped wheel turns the other way or pauses', () => {
    const pager = createWheelPager();
    expect(pager(30, true, 1000)).toBe(0);
    expect(pager(-30, true, 1016)).toBe(0);
    expect(pager(-30, true, 1032)).toBe(-1);
    expect(pager(30, true, 1048)).toBe(0);
    expect(pager(30, true, 1400)).toBe(0);
  });

  test('turns one page for a run of swipe events, inertia included', () => {
    const pager = createWheelPager();
    const turns = Array.from({ length: 70 }, (_, i) => pager(30, false, 1000 + i * 16));
    expect(turns.filter((t) => t !== 0)).toEqual([1]);
    expect(turns[0]).toBe(1);
  });

  test('turns again for the next swipe after a pause', () => {
    const pager = createWheelPager();
    expect(pager(30, false, 1000)).toBe(1);
    expect(pager(30, false, 1016)).toBe(0);
    expect(pager(-30, false, 1316)).toBe(-1);
  });
});

describe('buildScorePages with labels', () => {
  test('splits a bar widened by its labels', () => {
    const GRID = 20;
    const note = (startGrid: number, lenGrid: number) => ({
      startGrid,
      lenGrid,
      keys: [60],
      tieFromPrev: false,
    });
    const model: ScoreModel = {
      bars: barsOf(2),
      staves: [
        {
          channel: 0,
          kind: 'pitched',
          clef: 'treble',
          bars: [Array.from({ length: 8 }, (_, i) => note(i * 12, 12)), [note(0, 96)]],
          continuation: false,
          marks: [],
          labels: [],
        },
      ],
      gridTicks: GRID,
    };
    const labels = [
      { ticks: Array.from({ length: 8 }, (_, i) => i * 240), widths: Array(8).fill(300), gap: 2 },
    ];
    const geometry = buildGeometry(model, () => 0, { labels });
    const wide = buildScorePages(geometry, 1000);
    const first = wide.filter((p) => p.firstBar === 0);
    expect(geometry.width[0]).toBeGreaterThan(1000);
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first.every((p) => p.lastBar === 0)).toBe(true);
    expect(wide[first.length]).toMatchObject({ firstBar: 1, start: geometry.x[1] });
  });
});
