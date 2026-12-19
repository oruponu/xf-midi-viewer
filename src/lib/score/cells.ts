import type { BarGeometry } from './geometry.ts';

export type Cell = readonly [bar: number, staff: number];

export function cellsInView(
  cells: readonly Cell[],
  geometry: Pick<BarGeometry, 'x' | 'width'>,
  from: number,
  to: number,
  firstRow: number,
  lastRow: number,
): Cell[] {
  return cells.filter(([bi, si]) => {
    const x = geometry.x[bi]!;
    return x + geometry.width[bi]! >= from && x <= to && si >= firstRow && si <= lastRow;
  });
}

export function inDrawOrder(
  cells: readonly Cell[],
  geometry: Pick<BarGeometry, 'x' | 'width'>,
  near: number,
  from: number,
  to: number,
  firstRow: number,
  lastRow: number,
): Cell[] {
  const inView = new Set(cellsInView(cells, geometry, from, to, firstRow, lastRow));
  const distance = ([bi]: Cell) => Math.abs(geometry.x[bi]! - near);
  return [...cells].sort(
    (a, b) =>
      Number(inView.has(b)) - Number(inView.has(a)) || distance(a) - distance(b) || a[1] - b[1],
  );
}
