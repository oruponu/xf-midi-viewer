import { describe, expect, test } from 'bun:test';
import {
  barAtTick,
  barAtX,
  buildGeometry,
  LAST_ITEM_ROOM,
  offsetInBar,
  staffOverhang,
  stemReach,
  stemsMayPointDown,
  stretchBars,
  tickToX,
  xToTick,
} from './geometry.ts';
import type { BarGeometry, LabelRow } from './geometry.ts';
import type { ScoreBar } from './bars.ts';
import type { ScoreModel, ScoreStaff, StaffKind } from './notation.ts';
import type { ScoreItem } from './rhythm.ts';

const GRID = 20;
const SIXTEENTH_TICKS = 6 * GRID;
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

function scoreModel(barItems: ScoreItem[][]): ScoreModel {
  return {
    bars: barItems.map((_, i) => bar(i)),
    staves: [
      {
        channel: 0,
        kind: 'pitched',
        clef: 'treble',
        bars: barItems,
        continuation: false,
        marks: [],
        labels: [],
      },
    ],
    gridTicks: GRID,
  };
}

// Bar 0 ends with a sixteenth and is followed by a 40-wide signature; bar 1 is a whole rest.
const MODEL = scoreModel([
  [item(0, 24), item(24, 24), item(48, 36), item(84, 6), item(90, 6)],
  [item(0, 96, true)],
  [item(0, 48), item(48, 48)],
]);
const PREFIX = [50, 40, 0];
const geometry = buildGeometry(MODEL, (bi) => PREFIX[bi]!);

function slopeOf(g: BarGeometry, bi: number, k: number): number {
  const ticks = g.breakTicks[bi]!;
  const offsets = g.breakOffsets[bi]!;
  return (offsets[k + 1]! - offsets[k]!) / (ticks[k + 1]! - ticks[k]!);
}

function slopeAt(g: BarGeometry, bars: readonly ScoreBar[], tick: number): number {
  const bi = bars.findLastIndex((b) => b.startTick <= tick);
  const ticks = g.breakTicks[bi]!;
  const into = tick - bars[bi]!.startTick;
  const k = ticks.findLastIndex((t, i) => t <= into && i < ticks.length - 1);
  return slopeOf(g, bi, k);
}

// The slope before the last segment, or of the whole bar when it has nothing before it.
const rate = (g: BarGeometry, bi: number) => slopeOf(g, bi, 0);
const tailStart = (g: BarGeometry, bi: number) => g.breakTicks[bi]!.at(-2)!;

describe('buildGeometry', () => {
  test('uses one rate across a bar with no signature after it', () => {
    expect(geometry.breakTicks[1]).toEqual([0, BAR]);
    for (const into of [0, 480, 1000, BAR]) {
      expect(offsetInBar(geometry, 1, into)).toBeCloseTo(rate(geometry, 1) * into, 9);
    }
  });

  test("takes the next bar's prefix from the last segment only", () => {
    expect(tailStart(geometry, 0)).toBe(15 * SIXTEENTH_TICKS);
    expect(offsetInBar(geometry, 0, 15 * SIXTEENTH_TICKS)).toBeCloseTo(
      rate(geometry, 0) * 15 * SIXTEENTH_TICKS,
      9,
    );
    expect(offsetInBar(geometry, 0, BAR)).toBeCloseTo(rate(geometry, 0) * BAR + 40, 9);
  });

  test('is increasing over the whole song', () => {
    let prev = -Infinity;
    for (let tick = 0; tick <= 3 * BAR; tick += 10) {
      const x = tickToX(geometry, MODEL.bars, tick);
      expect(x).toBeGreaterThan(prev);
      prev = x;
    }
  });

  test('is continuous at segment and bar boundaries', () => {
    const boundaries = [15 * SIXTEENTH_TICKS, BAR, 2 * BAR, 2 * BAR + 8 * SIXTEENTH_TICKS];
    for (const b of boundaries) {
      const at = tickToX(geometry, MODEL.bars, b);
      const left = at - tickToX(geometry, MODEL.bars, b - 1);
      const right = tickToX(geometry, MODEL.bars, b + 1) - at;
      expect(left).toBeCloseTo(slopeAt(geometry, MODEL.bars, b - 1), 9);
      expect(right).toBeCloseTo(slopeAt(geometry, MODEL.bars, b), 9);
    }
  });

  test('gives the last sixteenth room before the barline', () => {
    expect(rate(geometry, 0) * SIXTEENTH_TICKS).toBeGreaterThanOrEqual(LAST_ITEM_ROOM);
    const eighthLast = buildGeometry(
      scoreModel([
        [item(0, 6), item(6, 6), item(12, 12), item(24, 24), item(48, 36), item(84, 12)],
      ]),
      () => 0,
    );
    expect(rate(eighthLast, 0) * SIXTEENTH_TICKS).toBeCloseTo(32, 9);
  });

  test('widens sixteenths for thirty-seconds and narrows them for eighth-note triplets', () => {
    const sixteenthWidth = (items: ScoreItem[]) =>
      rate(
        buildGeometry(scoreModel([items, [item(0, 96)]]), () => 0),
        0,
      ) * SIXTEENTH_TICKS;
    expect(sixteenthWidth([item(0, 3), item(3, 3), item(6, 18), item(24, 72)])).toBeCloseTo(40, 9);
    expect(sixteenthWidth([item(0, 8), item(8, 8), item(16, 8), item(24, 72)])).toBeCloseTo(24, 9);
  });

  test('gives a last item shorter than a sixteenth its room in the last segment', () => {
    const g = buildGeometry(
      scoreModel([
        [item(0, 48), item(48, 36), item(84, 6), item(90, 3), item(93, 3)],
        [item(0, 96)],
      ]),
      () => 0,
    );
    const room = LAST_ITEM_ROOM - 3 * GRID * rate(g, 0);
    expect(room).toBeGreaterThan(0);
    expect(tailStart(g, 0)).toBe(93 * GRID);
    expect(offsetInBar(g, 0, BAR)).toBeCloseTo(rate(g, 0) * BAR + room, 9);
    expect(g.width[0]).toBeCloseTo(BAR * rate(g, 0) + room, 9);
  });

  test('adds room before the final barline', () => {
    expect(geometry.width[2]).toBeCloseTo(PREFIX[2]! + BAR * rate(geometry, 2) + 10, 9);
  });
});

describe('buildGeometry per bar', () => {
  const PER_BAR = { labels: [] };
  const quarters = [item(0, 24), item(24, 24), item(48, 24), item(72, 24)];

  test('spaces paged bars by note length', () => {
    const g = buildGeometry(scoreModel([quarters, [item(0, 96)], quarters]), () => 0, PER_BAR);
    expect(g.width[0]).toBeCloseTo(192, 9);
    expect(g.width[1]).toBeCloseTo(96, 9);
    expect(g.width[2]).toBeCloseTo(192 + 10, 9);
  });

  test("adds the next bar's prefix to the last segment only", () => {
    const model = scoreModel([quarters, [item(0, 96)]]);
    const g = buildGeometry(model, (bi) => (bi === 1 ? 40 : 0), PER_BAR);
    expect(offsetInBar(g, 0, 1440)).toBeCloseTo(144, 9);
    expect(offsetInBar(g, 0, BAR)).toBeCloseTo(192 + 40, 9);
    expect(g.width[0]).toBeCloseTo(192, 9);
  });

  test('keeps the scrolling geometry without the option', () => {
    const items = [
      [item(0, 3), item(3, 3), item(6, 18), item(24, 72)],
      [item(0, 12), item(12, 12), item(24, 72)],
      [item(0, 96)],
    ];
    const g = buildGeometry(scoreModel(items), () => 0);
    for (const bi of g.width.keys()) expect(rate(g, bi)).toBeCloseTo(rate(g, 0), 12);
    expect(rate(g, 0) * SIXTEENTH_TICKS).toBeCloseTo(40, 9);
  });
});

describe('buildGeometry per bar with labels', () => {
  const GAP = 4;
  const withLabels = (model: ScoreModel, labels: LabelRow[], prefix = () => 0) =>
    buildGeometry(model, prefix, { labels });
  const notesOnly = (model: ScoreModel, prefix = () => 0) =>
    buildGeometry(model, prefix, { labels: [] });
  const quarters = [item(0, 24), item(24, 24), item(48, 24), item(72, 24)];

  // Labels at the same x are laid side by side, and each group ends gap before the next one.
  function expectApart(g: BarGeometry, bars: readonly ScoreBar[], row: LabelRow) {
    const order = row.ticks.map((_, i) => i).sort((a, b) => row.ticks[a]! - row.ticks[b]!);
    const groups: { x: number; width: number }[] = [];
    for (const i of order) {
      const x = tickToX(g, bars, row.ticks[i]!);
      const last = groups.at(-1);
      if (last && last.x === x) last.width += row.gap + row.widths[i]!;
      else groups.push({ x, width: row.widths[i]! });
    }
    for (let k = 1; k < groups.length; k++) {
      const prev = groups[k - 1]!;
      expect(groups[k]!.x - prev.x).toBeGreaterThanOrEqual(prev.width + row.gap - 1e-9);
    }
  }

  test('widens a bar until its labels fit', () => {
    const model = scoreModel([
      Array.from({ length: 8 }, (_, i) => item(i * 12, 12)),
      [item(0, 96)],
    ]);
    const row = {
      ticks: Array.from({ length: 8 }, (_, i) => i * 2 * SIXTEENTH_TICKS),
      widths: Array.from({ length: 8 }, () => 60),
      gap: GAP,
    };
    const g = withLabels(model, [row]);
    expect(g.width[1]).toBeCloseTo(notesOnly(model).width[1]!, 9);
    expectApart(g, model.bars, row);
  });

  test('groups labels on the same tick', () => {
    const model = scoreModel([quarters, [item(0, 96)]]);
    const next = 4 * SIXTEENTH_TICKS;
    const g = withLabels(model, [{ ticks: [0, 0, next], widths: [30, 30, 30], gap: GAP }]);
    expect(tickToX(g, model.bars, next) - tickToX(g, model.bars, 0)).toBeGreaterThanOrEqual(
      30 + GAP + 30 + GAP - 1e-9,
    );
  });

  test('sorts labels by tick before grouping', () => {
    const model = scoreModel([quarters, [item(0, 96)]]);
    const shuffled = withLabels(model, [{ ticks: [960, 0, 480], widths: [50, 70, 60], gap: GAP }]);
    const sorted = withLabels(model, [{ ticks: [0, 480, 960], widths: [70, 60, 50], gap: GAP }]);
    expect(shuffled).toEqual(sorted);
    expect(sorted.width[0]).toBeGreaterThan(notesOnly(model).width[0]!);
  });

  test('keeps labels in the last segment apart', () => {
    const model = scoreModel([[item(0, 96)], [item(0, 96)]]);
    const row = { ticks: [0, 960], widths: [200, 200], gap: GAP };
    const g = withLabels(model, [row], () => 30);
    expectApart(g, model.bars, row);
    expect(tickToX(g, model.bars, 960) + 200 + GAP).toBeLessThanOrEqual(g.noteStart[1]! + 1e-9);
  });

  test('widens a whole-rest bar only by what a label near its end lacks', () => {
    const model = scoreModel([quarters, [item(0, 96, true)], quarters]);
    const tick = BAR + 14 * SIXTEENTH_TICKS;
    const row = { ticks: [tick], widths: [60], gap: GAP };
    const g = withLabels(model, [row]);
    expect(g.width[1]).toBeLessThanOrEqual(notesOnly(model).width[1]! + 60 + GAP + 1e-9);
    expect(tickToX(g, model.bars, tick) + 60 + GAP).toBeLessThanOrEqual(g.noteStart[2]! + 1e-9);
  });

  test('widens only the segment after a label off the notes', () => {
    const model = scoreModel([quarters, [item(0, 96, true)], quarters]);
    const g = withLabels(model, [{ ticks: [BAR + 1680], widths: [60], gap: GAP }]);
    expect(offsetInBar(g, 1, 1680)).toBeCloseTo(84, 9);
    expect(g.width[1]).toBeCloseTo(84 + 60 + GAP, 9);
  });

  test("fits the last label of a bar before the next bar's first note", () => {
    const model = scoreModel([[item(0, 84), item(84, 6), item(90, 6)], [item(0, 96)]]);
    const tick = 90 * GRID;
    const g = withLabels(model, [{ ticks: [tick], widths: [80], gap: GAP }]);
    expect(tickToX(g, model.bars, tick) + 80 + GAP).toBeLessThanOrEqual(g.noteStart[1]! + 1e-9);
    expect(offsetInBar(g, 0, tick)).toBeCloseTo(offsetInBar(notesOnly(model), 0, tick), 9);
  });

  test('fits the last label of the song before the final barline', () => {
    const model = scoreModel([[item(0, 96)], [item(0, 84), item(84, 6), item(90, 6)]]);
    const tick = BAR + 90 * GRID;
    const g = withLabels(model, [{ ticks: [tick], widths: [80], gap: GAP }]);
    expect(tickToX(g, model.bars, tick) + 80 + GAP).toBeLessThanOrEqual(g.total + 1e-9);
  });

  test('leaves labels at the end of the song to the room after it', () => {
    const model = scoreModel([[item(0, 96)], [item(0, 96)]]);
    const row = { ticks: [BAR, 2 * BAR, 2 * BAR + 500], widths: [20, 80, 80], gap: GAP };
    const g = withLabels(model, [row]);
    expect([...g.width, ...g.breakOffsets.flat()].every(Number.isFinite)).toBe(true);
    expect(g).toEqual(notesOnly(model));
    expectApart(g, model.bars, row);
  });

  test('takes the widest need across rows', () => {
    const model = scoreModel([
      Array.from({ length: 8 }, (_, i) => item(i * 12, 12)),
      [item(0, 96)],
    ]);
    const lyrics = {
      ticks: Array.from({ length: 8 }, (_, i) => i * 2 * SIXTEENTH_TICKS),
      widths: Array.from({ length: 8 }, () => 50),
      gap: 2,
    };
    const chords = {
      ticks: [0, 4, 8, 12].map((s) => s * SIXTEENTH_TICKS),
      widths: [120, 120, 120, 120],
      gap: 6,
    };
    const g = withLabels(model, [lyrics, chords]);
    expectApart(g, model.bars, lyrics);
    expectApart(g, model.bars, chords);
  });
});

describe('stretchBars', () => {
  const paged = buildGeometry(MODEL, (bi) => PREFIX[bi]!, { labels: [] });
  const segments = (g: BarGeometry, bi: number) =>
    g.breakOffsets[bi]!.slice(1).map((o, k) => o - g.breakOffsets[bi]![k]!);

  test('spreads the extra width over the segments of the bars by weight', () => {
    const s = stretchBars(paged, 0, 1, 100);
    const weights = [...paged.breakWeights[0]!, ...paged.breakWeights[1]!];
    const total = weights.reduce((a, b) => a + b, 0);
    const grown = [0, 1].flatMap((bi) =>
      segments(s, bi).map((w, k) => w - segments(paged, bi)[k]!),
    );
    expect(grown).toHaveLength(weights.length);
    grown.forEach((e, k) => expect(e).toBeCloseTo((100 * weights[k]!) / total, 9));
  });

  test('keeps the prefixes and the final barline room', () => {
    const s = stretchBars(paged, 0, 2, 100);
    expect(s.prefix).toEqual(paged.prefix);
    for (const bi of [0, 1, 2]) {
      expect(s.noteStart[bi]! - s.x[bi]!).toBeCloseTo(paged.noteStart[bi]! - paged.x[bi]!, 9);
      expect(s.width[bi]! - s.breakOffsets[bi]!.at(-1)!).toBeCloseTo(
        paged.width[bi]! - paged.breakOffsets[bi]!.at(-1)!,
        9,
      );
    }
  });

  test('shifts the bars after the stretched ones', () => {
    const s = stretchBars(paged, 0, 1, 100);
    expect(s.x[2]).toBeCloseTo(paged.x[2]! + 100, 9);
    expect(s.noteStart[2]).toBeCloseTo(paged.noteStart[2]! + 100, 9);
    expect(s.width[2]).toBe(paged.width[2]!);
    expect(s.breakOffsets[2]).toEqual(paged.breakOffsets[2]!);
    expect(s.total).toBeCloseTo(paged.total + 100, 9);
  });

  test('leaves the input geometry unchanged', () => {
    const before = structuredClone(paged);
    stretchBars(paged, 0, 1, 100);
    expect(paged).toEqual(before);
  });

  test('returns the geometry as it is without extra width', () => {
    expect(stretchBars(paged, 0, 1, 0)).toBe(paged);
  });

  test('gives a scrolling score no weight', () => {
    expect(geometry.breakWeights).toHaveLength(geometry.breakTicks.length);
    geometry.breakTicks.forEach((ticks, bi) =>
      expect(geometry.breakWeights[bi]).toEqual(ticks.slice(1).map(() => 0)),
    );
  });
});

describe('offsetInBar', () => {
  const g: BarGeometry = {
    x: [0],
    width: [100],
    prefix: [0],
    noteStart: [16],
    breakTicks: [[0, 100, 300]],
    breakOffsets: [[0, 50, 70]],
    breakWeights: [[1, 1]],
    total: 100,
  };
  const bars = [{ ...bar(0), ticks: 300 }];

  test('interpolates between breaks', () => {
    expect(offsetInBar(g, 0, 0)).toBe(0);
    expect(offsetInBar(g, 0, 50)).toBe(25);
    expect(offsetInBar(g, 0, 100)).toBe(50);
    expect(offsetInBar(g, 0, 200)).toBe(60);
    expect(offsetInBar(g, 0, 300)).toBe(70);
  });

  test('is inverted by xToTick', () => {
    for (const tick of [0, 50, 100, 200, 300]) {
      expect(xToTick(g, bars, 16 + offsetInBar(g, 0, tick))).toBeCloseTo(tick, 9);
    }
  });
});

describe('barAtX', () => {
  test('finds the bar whose cell holds x, signatures included', () => {
    expect(barAtX(geometry, 0)).toBe(0);
    expect(barAtX(geometry, geometry.x[1]! - 0.01)).toBe(0);
    expect(barAtX(geometry, geometry.x[1]!)).toBe(1);
    expect(barAtX(geometry, geometry.x[1]! + PREFIX[1]! / 2)).toBe(1);
    expect(barAtX(geometry, geometry.x[2]! + 1)).toBe(2);
  });

  test('clamps x outside the score to the first and last bars', () => {
    expect(barAtX(geometry, -100)).toBe(0);
    expect(barAtX(geometry, geometry.total + 100)).toBe(2);
  });
});

describe('xToTick', () => {
  test('inverts tickToX across segments and bars', () => {
    for (let tick = 0; tick <= 3 * BAR; tick += 30) {
      expect(xToTick(geometry, MODEL.bars, tickToX(geometry, MODEL.bars, tick))).toBeCloseTo(
        tick,
        6,
      );
    }
  });

  test('clamps x outside the notes to the start and end of the song', () => {
    expect(xToTick(geometry, MODEL.bars, 0)).toBe(0);
    expect(xToTick(geometry, MODEL.bars, geometry.total + 100)).toBe(3 * BAR);
  });
});

describe('staffOverhang', () => {
  const staff = (
    clef: 'treble' | 'bass',
    keys: number[],
    kind: StaffKind = 'pitched',
  ): ScoreStaff => ({
    channel: 0,
    kind,
    clef,
    bars: [keys.map((k, i) => ({ startGrid: i * 4, lenGrid: 4, keys: [k], tieFromPrev: false }))],
    continuation: false,
    marks: [],
    labels: [],
  });

  test('measures how far noteheads reach past the outer staff lines', () => {
    expect(staffOverhang(staff('treble', [64, 77]))).toEqual({ above: 5, below: 5 });
    expect(staffOverhang(staff('treble', [107])).above).toBe(90);
    expect(staffOverhang(staff('bass', [0])).below).toBe(130);
  });

  test('rounds accidentals outwards', () => {
    expect(staffOverhang(staff('treble', [78])).above).toBe(10);
    expect(staffOverhang(staff('bass', [42])).below).toBe(10);
  });

  test('ignores drum staves', () => {
    expect(staffOverhang(staff('treble', [36], 'drumSet'))).toEqual({ above: 0, below: 0 });
  });
});

describe('barAtTick', () => {
  const bars = [bar(0), bar(1), bar(2)];

  test('returns the bar that contains the tick', () => {
    expect(barAtTick(bars, 0)).toBe(0);
    expect(barAtTick(bars, BAR - 1)).toBe(0);
    expect(barAtTick(bars, BAR)).toBe(1);
  });

  test('clamps ticks outside the song', () => {
    expect(barAtTick(bars, -5)).toBe(0);
    expect(barAtTick(bars, Infinity)).toBe(2);
  });

  test('returns -1 without bars', () => {
    expect(barAtTick([], 0)).toBe(-1);
  });
});

describe('stemsMayPointDown', () => {
  test('is false for notes below the middle line with no high notes around them', () => {
    expect(stemsMayPointDown('treble', 0, [[60], [69], [64]])).toEqual([false, false, false]);
    expect(stemsMayPointDown('bass', 0, [[48], [43]])).toEqual([false, false]);
  });

  test('is true from the middle line up', () => {
    expect(stemsMayPointDown('treble', 0, [[71]])).toEqual([true]);
    expect(stemsMayPointDown('bass', 0, [[50]])).toEqual([true]);
  });

  test('spells black keys as the key signature does', () => {
    expect(stemsMayPointDown('treble', 1, [[70]])).toEqual([false]);
    expect(stemsMayPointDown('treble', -1, [[70]])).toEqual([true]);
  });

  test('is true for a low note that high notes next to it can outweigh', () => {
    expect(stemsMayPointDown('treble', 0, [[84], [62], [84]])).toEqual([true, true, true]);
    expect(stemsMayPointDown('treble', 0, [[72], [60], [60]])).toEqual([true, false, false]);
  });

  test('looks past rests, which a beam can span', () => {
    expect(stemsMayPointDown('treble', 0, [[84], [], [62]])).toEqual([true, false, true]);
  });

  test('weighs a chord by its outer notes as well as by all of them', () => {
    expect(stemsMayPointDown('treble', 0, [[60, 62, 83]])).toEqual([true]);
    expect(stemsMayPointDown('treble', 0, [[60, 79, 81]])).toEqual([true]);
  });
});

describe('stemReach', () => {
  test('measures how far a stem pointing down reaches below the bottom line', () => {
    expect(stemReach('treble', [71], false)).toBe(15);
    expect(stemReach('bass', [50], false)).toBe(15);
  });

  test('measures from the lowest note of a chord', () => {
    expect(stemReach('treble', [64, 79], false)).toBe(35);
  });

  test('adds room for a beam', () => {
    expect(stemReach('treble', [71], true)).toBe(23);
    expect(stemReach('treble', [64], true)).toBe(43);
  });

  test('is zero when the stem ends above the bottom line', () => {
    expect(stemReach('treble', [96], false)).toBe(0);
  });

  test('is zero without notes and on percussion staves', () => {
    expect(stemReach('treble', [], false)).toBe(0);
    expect(stemReach('percussion', [38], false)).toBe(0);
  });
});
