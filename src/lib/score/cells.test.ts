import { describe, expect, test } from 'bun:test';
import { cellsInView, inDrawOrder } from './cells.ts';
import type { Cell } from './cells.ts';

const geometry = { x: [0, 100, 200], width: [100, 100, 100] };

describe('cellsInView', () => {
  test('keeps cells whose bar overlaps the range, in the given order', () => {
    const cells: Cell[] = [
      [1, 0],
      [0, 0],
      [2, 0],
    ];
    expect(cellsInView(cells, geometry, 150, 250, 0, 0)).toEqual([
      [1, 0],
      [2, 0],
    ]);
  });

  test('drops bars that end before or start after the range', () => {
    const cells: Cell[] = [
      [0, 0],
      [2, 0],
    ];
    expect(cellsInView(cells, geometry, 100.5, 199.5, 0, 0)).toEqual([]);
  });

  test('keeps a bar that touches the range at its edge', () => {
    expect(cellsInView([[0, 0]], geometry, 100, 150, 0, 0)).toEqual([[0, 0]]);
  });

  test('drops staves outside the rows', () => {
    const cells: Cell[] = [
      [0, 0],
      [0, 1],
      [0, 2],
      [0, 3],
    ];
    expect(cellsInView(cells, geometry, 0, 300, 1, 2)).toEqual([
      [0, 1],
      [0, 2],
    ]);
  });
});

describe('inDrawOrder', () => {
  const row = (...bars: number[]): Cell[] => bars.map((bi) => [bi, 0]);

  test('puts every bar in view before nearer bars outside it', () => {
    const wide = { x: [0, 100, 200, 300], width: [100, 100, 100, 100] };
    expect(inDrawOrder(row(0, 1, 2, 3), wide, 190, 0.5, 199.5, 0, 0)).toEqual(row(1, 0, 2, 3));
  });

  test('puts staves in view before staves outside it', () => {
    const cells: Cell[] = [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ];
    expect(inDrawOrder(cells, geometry, 0, 0, 200, 1, 1)).toEqual([
      [0, 1],
      [1, 1],
      [0, 0],
      [1, 0],
    ]);
  });

  test('goes from the nearest bar and the top staff down', () => {
    const cells: Cell[] = [
      [0, 1],
      [0, 0],
      [2, 0],
      [1, 1],
      [1, 0],
    ];
    expect(inDrawOrder(cells, geometry, 120, 0, 300, 0, 1)).toEqual([
      [1, 0],
      [1, 1],
      [2, 0],
      [0, 0],
      [0, 1],
    ]);
  });
});
