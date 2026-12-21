import { describe, expect, test } from 'bun:test';
import { scoreProgress, trackProgress } from './scoreProgress.ts';

const label = (tick: number, endTick: number | null = null) => ({
  item: { tick, endTick },
  xPercent: 0,
  barIndex: 0,
});

describe('scoreProgress', () => {
  test('keeps the last eligible label in display order for duplicate and interleaved ticks', () => {
    const ticks = [10, 60, 30, 30, 40, 120];
    const progress = scoreProgress([ticks.map((tick) => label(tick))]);
    for (const tick of [0, 10, 29, 30, 35, 40, 60, 120, 31, 9]) {
      const current = ticks.findLastIndex((start) => start <= tick);
      expect(progress.at(tick)).toEqual({ current, sounding: current >= 0 });
    }
  });

  test('bridges only gaps shorter than a quarter note across rows, including empty ones', () => {
    const progress = scoreProgress([[label(0, 21)], [], [label(120, 140), label(240, 300)]], 100);
    expect(progress.at(119)).toEqual({ current: 0, sounding: true });
    expect(progress.at(139)).toEqual({ current: 1, sounding: true });
    expect(progress.at(140)).toEqual({ current: 1, sounding: false });
    expect(progress.at(240)).toEqual({ current: 2, sounding: true });
    expect(progress.at(300)).toEqual({ current: 2, sounding: false });
  });

  test('initializes the viewport and changes only the crossed labels on seeks and rests', () => {
    const progress = scoreProgress(
      [[label(0)], [label(100, 120), label(200), label(300)], [label(400)]],
      50,
    );
    const state: string[] = [];
    const changes: number[] = [];
    const update = trackProgress(progress, 1, 3, (index, passed, current) => {
      changes.push(index);
      state[index] = current ? 'current' : passed ? 'passed' : 'future';
    });
    update(105);
    expect(state).toEqual(['current', 'future', 'future']);
    expect(changes.splice(0)).toEqual([0, 1, 2]);
    update(110);
    expect(changes).toEqual([]);
    update(120);
    expect(state).toEqual(['passed', 'future', 'future']);
    expect(changes.splice(0)).toEqual([0]);
    update(405);
    expect(state).toEqual(['passed', 'passed', 'passed']);
    update(225);
    expect(state).toEqual(['passed', 'current', 'future']);
    changes.length = 0;
    update(101);
    expect(changes).toEqual([0, 1]);
    update(0);
    expect(state).toEqual(['future', 'future', 'future']);
  });

  for (const bars of [128, 512]) {
    test(`matches full-sheet highlighting at ${bars} bars after scrolling and seeking`, () => {
      const rows = Array.from({ length: bars / 4 }, (_, i) =>
        Array.from({ length: 32 }, (_, j) => label((i * 32 + j) * 240)),
      );
      const progress = scoreProgress(rows, 480);
      const starts = rows.flat().map(({ item }) => item.tick);
      for (const first of [0, rows.length / 2, rows.length - 4]) {
        const state: string[] = [];
        const update = trackProgress(progress, first, 128, (i, passed, current) => {
          state[i] = current ? 'current' : passed ? 'passed' : 'future';
        });
        for (const tick of [bars * 960 + 480, bars * 1920 - 1, 0, 240, 239, -1]) {
          update(tick);
          const current = starts.findLastIndex((start) => start <= tick);
          const expected = starts.map((_, i) =>
            i === current ? 'current' : i < current ? 'passed' : 'future',
          );
          expect(state).toEqual(expected.slice(first * 32, first * 32 + 128));
        }
      }
    });
  }
});
