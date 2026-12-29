import { Renderer } from 'vexflow/bravura';
import { cellsInView, inDrawOrder } from '../lib/score/cells.ts';
import type { Cell } from '../lib/score/cells.ts';
import type { BarGeometry } from '../lib/score/geometry.ts';
import type { PlacedLyric } from '../lib/score/lyrics.ts';
import type { ScoreModel } from '../lib/score/notation.ts';
import type { StaffRows } from '../lib/score/rows.ts';
import { drawCell, drawStaffPlaceholder, SCALE, STAFF_GAP } from './scoreCell.ts';
import { CHORD_BAND_PX, chordElement } from './scoreChords.ts';
import { LYRIC_BAND_PX, lyricElement } from './scoreLyrics.ts';

// The brace of a grand staff reaches about 8px left of the first cell. The host clips what it
// paints, so the cells start this far inside it, in CSS pixels.
export const HOST_PAD = 12;
const STAFF_KEY = 1000;
// How far before the barline the end of a tie into the next page starts, in score units.
const TIE_IN_LENGTH = 12;

export interface CellContext {
  model: ScoreModel;
  geometry: BarGeometry;
  rows: StaffRows;
  padTop: number;
  lyrics: ReadonlyMap<number, ReadonlyMap<number, readonly PlacedLyric[]>>;
  chords: ReadonlyMap<number, readonly { x: number; label: string }[]>;
  // Null for a scrolling score, which shows neither tie ends nor moved barlines.
  keyChangeWidths: readonly number[] | null;
}

// Cells are made from `from` to `to`, those in view and nearest to `near` first, and dropped
// outside `keepFrom` to `keepTo`. Bars by x in score units, staves by row.
export interface CellRange {
  from: number;
  to: number;
  keepFrom: number;
  keepTo: number;
  viewFrom: number;
  viewTo: number;
  near: number;
  firstRow: number;
  lastRow: number;
  viewFirstRow: number;
  viewLastRow: number;
}

// Drawing stops at `until`, a performance.now() time.
export interface CellLayer {
  prune(range: CellRange): void;
  drawInView(range: CellRange, until: number): void;
  drawRest(range: CellRange, until: number): void;
  drawPlaceholders(range: CellRange, until: number): void;
  forEach(visit: (bar: number, cell: HTMLElement) => void): void;
}

// A tie into the next bar is one path from the cell of the bar it starts in. Its thin end is all
// that reaches past the barline, so a page that starts with the next bar shows a short copy instead.
function addTieEnds(cell: HTMLElement, width: number, nextKeyChange: number): void {
  for (const tie of cell.querySelectorAll<SVGPathElement>('.vf-stavetie path')) {
    const n = tie
      .getAttribute('d')
      ?.match(/-?\d+(\.\d+)?/g)
      ?.map(Number);
    if (!n || n.length < 8) continue;
    const [x1, y, over, x2, under] = [n[0]!, n[1]!, n[3]!, n[4]!, n[7]!];
    if (x2 <= width + 1) continue;
    const from = Math.max(x1, width + nextKeyChange - TIE_IN_LENGTH);
    const mid = (from + x2) / 2;
    const bend = (to: number) => y + (to - y) * 0.6;
    const end = tie.cloneNode() as SVGPathElement;
    end.setAttribute(
      'd',
      `M${from} ${y}Q${mid} ${bend(over)},${x2} ${y}Q${mid} ${bend(under)},${from} ${y}Z`,
    );
    end.classList.add('score-view-tie-in');
    tie.after(end);
  }
}

function markLeadBarline(cell: HTMLElement, keyChange: number): void {
  const barline = keyChange > 0 ? cell.querySelector<SVGElement>('.vf-stavebarline') : null;
  if (!barline) return;
  barline.classList.add('score-view-lead-barline');
  barline.style.setProperty('--key-change', `${keyChange}px`);
}

// offsetPx is where the score's x = 0 falls in the host.
export function createCellLayer(
  host: HTMLElement,
  context: CellContext,
  offsetPx: number,
  barClass: (bar: number) => string | null = () => null,
): CellLayer {
  const { model, geometry, rows, padTop, lyrics, chords, keyChangeWidths } = context;
  const rendered = new Map<number, HTMLElement>();
  const placeholders = new Map<number, HTMLElement>();

  const cellElement = (bi: number, si: number) => {
    const div = document.createElement('div');
    const width = geometry.width[bi]!;
    const renderer = new Renderer(div, Renderer.Backends.SVG);
    renderer.resize(width * SCALE, STAFF_GAP * SCALE);
    const ctx = renderer.getContext();
    ctx.scale(SCALE, SCALE);
    div.className = 'score-view-cell';
    const extra = barClass(bi);
    if (extra) div.classList.add(extra);
    div.style.width = `${width * SCALE}px`;
    div.style.height = `${STAFF_GAP * SCALE}px`;
    div.style.left = `${geometry.x[bi]! * SCALE + offsetPx}px`;
    div.style.top = `${(padTop + rows.tops[si]!) * SCALE}px`;
    return { div, ctx };
  };

  const renderPlaceholder = (bi: number, si: number) => {
    const { div, ctx } = cellElement(bi, si);
    drawStaffPlaceholder(ctx, model, bi, si, geometry);
    if (keyChangeWidths) markLeadBarline(div, keyChangeWidths[bi]!);
    host.appendChild(div);
    placeholders.set(bi * STAFF_KEY + si, div);
  };

  const renderCell = (bi: number, si: number) => {
    const { div, ctx } = cellElement(bi, si);
    if (drawCell(ctx, model, bi, si, geometry)) div.classList.add('score-view-cell--mark');
    const barLyrics = lyrics.get(si)?.get(bi);
    const lyricTop = rows.lyricTops[si];
    if (barLyrics && lyricTop != null) {
      const band = document.createElement('div');
      band.className = 'score-view-lyrics';
      band.style.top = `${(lyricTop - rows.tops[si]!) * SCALE}px`;
      band.style.height = `${LYRIC_BAND_PX}px`;
      for (const lyric of barLyrics) {
        const el = lyricElement(lyric.syllable);
        el.style.left = `${(lyric.x - geometry.x[bi]!) * SCALE}px`;
        band.appendChild(el);
      }
      div.appendChild(band);
    }
    const barChords = si === 0 ? chords.get(bi) : undefined;
    if (barChords) {
      const band = document.createElement('div');
      band.className = 'score-view-chords';
      band.style.top = `${-(padTop + rows.tops[0]!) * SCALE}px`;
      band.style.height = `${CHORD_BAND_PX}px`;
      for (const chord of barChords) {
        const el = chordElement(chord.label);
        el.style.left = `${(chord.x - geometry.x[bi]!) * SCALE}px`;
        band.appendChild(el);
      }
      div.appendChild(band);
    }
    if (keyChangeWidths) {
      addTieEnds(div, geometry.width[bi]!, keyChangeWidths[bi + 1] ?? 0);
      markLeadBarline(div, keyChangeWidths[bi]!);
    }
    const key = bi * STAFF_KEY + si;
    host.appendChild(div);
    rendered.set(key, div);
    placeholders.get(key)?.remove();
    placeholders.delete(key);
  };

  const missingCells = ({ from, to, firstRow, lastRow }: CellRange) => {
    const missing: Cell[] = [];
    model.bars.forEach((_, bi) => {
      const bx = geometry.x[bi]!;
      if (bx + geometry.width[bi]! < from || bx > to) return;
      for (let si = firstRow; si <= lastRow; si += 1) {
        if (!rendered.has(bi * STAFF_KEY + si)) missing.push([bi, si]);
      }
    });
    return missing;
  };
  const inView = (cells: readonly Cell[], r: CellRange) =>
    cellsInView(cells, geometry, r.viewFrom, r.viewTo, r.viewFirstRow, r.viewLastRow);
  const ordered = (cells: readonly Cell[], r: CellRange) =>
    inDrawOrder(cells, geometry, r.near, r.viewFrom, r.viewTo, r.viewFirstRow, r.viewLastRow);
  const drawUntil = (
    cells: readonly Cell[],
    until: number,
    draw: (bi: number, si: number) => void,
  ) => {
    for (const [bi, si] of cells) {
      if (performance.now() > until) return;
      draw(bi, si);
    }
  };

  return {
    prune({ keepFrom, keepTo, firstRow, lastRow }) {
      for (const cells of [rendered, placeholders]) {
        for (const [key, el] of cells) {
          const bi = Math.floor(key / STAFF_KEY);
          const si = key % STAFF_KEY;
          const bx = geometry.x[bi]!;
          const outside =
            bx + geometry.width[bi]! < keepFrom ||
            bx > keepTo ||
            si < firstRow - 2 ||
            si > lastRow + 2;
          if (outside) {
            el.remove();
            cells.delete(key);
          }
        }
      }
    },
    drawInView(range, until) {
      drawUntil(ordered(inView(missingCells(range), range), range), until, renderCell);
    },
    drawRest(range, until) {
      drawUntil(ordered(missingCells(range), range), until, renderCell);
    },
    drawPlaceholders(range, until) {
      const bare = inView(missingCells(range), range).filter(
        ([bi, si]) => !placeholders.has(bi * STAFF_KEY + si),
      );
      drawUntil(ordered(bare, range), until, renderPlaceholder);
    },
    forEach(visit) {
      for (const cells of [rendered, placeholders]) {
        for (const [key, el] of cells) visit(Math.floor(key / STAFF_KEY), el);
      }
    },
  };
}
