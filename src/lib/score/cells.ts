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
