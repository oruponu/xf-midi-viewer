import { describe, expect, test } from 'bun:test';
import { scoreViewport } from './scoreViewport.ts';

describe('scoreViewport', () => {
  test('clamps the extra rows to the score', () => {
    const bounds = (i: number) => ({ top: i * 100, bottom: i * 100 + 92 });
    expect(scoreViewport(0, bounds, 500)).toEqual({ start: 0, end: 0 });
    expect(scoreViewport(1, bounds, 500)).toEqual({ start: 0, end: 1 });
    expect(scoreViewport(128, bounds, 500)).toEqual({ start: 0, end: 7 });
  });

  test('includes partially visible rows at either edge and adapts to lyric height', () => {
    const bounds = (i: number) => {
      const top = Math.floor(i / 2) * 240 + (i % 2) * 102 - 557;
      return { top, bottom: top + (i % 2 ? 130 : 94) };
    };
    // Row 4 ends at 17, row 7 starts at 265, row 8 starts at 403.
    expect(scoreViewport(16, bounds, 266)).toEqual({ start: 2, end: 10 });
    expect(scoreViewport(16, bounds, 265)).toEqual({ start: 2, end: 9 });
  });

  test('jumps to the end without measuring every row', () => {
    let reads = 0;
    const bounds = (i: number) => {
      reads += 1;
      const top = (i - 507) * 100;
      return { top, bottom: top + 92 };
    };
    expect(scoreViewport(512, bounds, 600)).toEqual({ start: 505, end: 512 });
    expect(reads).toBeLessThanOrEqual(20);
  });
});
