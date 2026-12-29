import { Renderer } from 'vexflow/bravura';
import { pageViewStart } from '../lib/score/pages.ts';
import type { ScorePage } from '../lib/score/pages.ts';
import { drawSignature, SCALE, STAFF_GAP } from './scoreCell.ts';
import { createCellLayer, HOST_PAD } from './scoreCellLayer.ts';
import type { CellContext, CellLayer, CellRange } from './scoreCellLayer.ts';

export interface SheetContext extends CellContext {
  keyChangeWidths: readonly number[];
  pages: readonly ScorePage[];
  signaturePx: number;
}

export type RowWindow = Pick<CellRange, 'firstRow' | 'lastRow' | 'viewFirstRow' | 'viewLastRow'>;

export interface ScoreSheet {
  readonly cells: CellLayer;
  range(rows: RowWindow, near: number): CellRange;
  // offset is a CSS length or percentage, order the z-index.
  place(offset: string, order: number): void;
  // Score x, or null for a page without the playhead.
  setPlayhead(x: number | null): void;
  remove(): void;
}

export function createSheetFactory(
  parent: HTMLElement,
  context: SheetContext,
): (index: number) => ScoreSheet {
  const { model, geometry, rows, padTop, keyChangeWidths, pages, signaturePx } = context;
  const signatures = new Map<number, HTMLElement>();

  const signatureFor = (keySharps: number) => {
    let signature = signatures.get(keySharps);
    if (!signature) {
      signature = document.createElement('div');
      signature.className = 'score-view-signature';
      signature.style.width = `${signaturePx}px`;
      const width = (signaturePx - HOST_PAD) / SCALE;
      for (const [si, staff] of model.staves.entries()) {
        const div = document.createElement('div');
        const renderer = new Renderer(div, Renderer.Backends.SVG);
        renderer.resize(width * SCALE, STAFF_GAP * SCALE);
        const ctx = renderer.getContext();
        ctx.scale(SCALE, SCALE);
        div.className = 'score-view-cell';
        div.style.left = `${HOST_PAD}px`;
        div.style.top = `${(padTop + rows.tops[si]!) * SCALE}px`;
        drawSignature(ctx, staff, keySharps, width);
        signature.appendChild(div);
      }
      signatures.set(keySharps, signature);
    }
    return signature.cloneNode(true) as HTMLElement;
  };

  const append = (sheet: HTMLElement, className: string) => {
    const div = document.createElement('div');
    div.className = className;
    sheet.appendChild(div);
    return div;
  };

  return (index) => {
    const page = pages[index]!;
    const barStart = geometry.x[page.firstBar]!;
    const barEnd = geometry.x[page.lastBar]! + geometry.width[page.lastBar]!;
    const viewStart = pageViewStart(page, geometry, keyChangeWidths);
    const leftOf = (x: number) => signaturePx + (x - viewStart) * SCALE;
    // The bar before the page is drawn here too, for the ties it carries into the page.
    const tailBar = page.start === barStart ? page.firstBar - 1 : -1;
    const leadBar = viewStart > page.start ? page.firstBar : -1;

    const sheet = document.createElement('div');
    sheet.className = 'score-view-sheet';
    // The first bar of the song draws its own clef and key signature.
    if (page.start > 0) {
      const signature = signatureFor(model.bars[page.firstBar]!.keySharps);
      // Accidentals of the page's first notes reach over the column, which lies under the cells.
      // A page that starts inside a bar has the column cover the part before it instead.
      if (page.start > barStart) signature.style.zIndex = '1';
      sheet.appendChild(signature);
    }
    const cells = createCellLayer(
      append(sheet, 'score-view-sheet-cells'),
      context,
      signaturePx - viewStart * SCALE,
      (bar) =>
        bar === tailBar
          ? 'score-view-cell--tail'
          : bar === leadBar
            ? 'score-view-cell--lead'
            : null,
    );
    if (page.end < barEnd) {
      append(sheet, 'score-view-page-end').style.left = `${leftOf(page.end)}px`;
    }
    const playhead = append(sheet, 'score-view-playhead');
    playhead.style.left = '0';
    playhead.hidden = true;
    parent.appendChild(sheet);

    // Half a unit keeps out the bars that only touch the range.
    const from = (tailBar < 0 ? page.start : geometry.x[tailBar]!) + 0.5;
    const to = page.end - 0.5;
    let placedAt: string | null = null;
    let placedOrder: number | null = null;
    let playheadX: number | null = null;
    return {
      cells,
      range: (rowWindow, near) => ({
        from,
        to,
        keepFrom: from,
        keepTo: to,
        viewFrom: from,
        viewTo: to,
        near,
        ...rowWindow,
      }),
      place(offset, order) {
        if (offset !== placedAt) {
          placedAt = offset;
          sheet.style.transform = `translate3d(${offset}, 0, 0)`;
        }
        if (order !== placedOrder) {
          placedOrder = order;
          sheet.style.zIndex = String(order);
        }
      },
      setPlayhead(x) {
        const shownX = x === null ? null : Math.min(x, page.end);
        if (shownX === playheadX) return;
        playheadX = shownX;
        playhead.hidden = shownX === null;
        if (shownX !== null) {
          playhead.style.transform = `translate3d(${leftOf(shownX)}px, 0, 0)`;
        }
      },
      remove: () => sheet.remove(),
    };
  };
}
