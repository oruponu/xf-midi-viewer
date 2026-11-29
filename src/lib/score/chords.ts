import type { BarGeometry } from './geometry.ts';
import { placeLabels } from './labels.ts';
import type { PlacedLabel } from './labels.ts';
import type { ScoreModel } from './notation.ts';

export type PlacedChord = PlacedLabel;

// Chords read from several tracks are not in tick order. widths[i] is the width of the chord at
// ticks[i] in score units; the result keeps that order.
export function placeChords(
  model: ScoreModel,
  geometry: BarGeometry,
  ticks: readonly number[],
  widths: readonly number[],
  gap: number,
  pageBars?: readonly number[],
): PlacedChord[] {
  return placeLabels(geometry, model.bars, ticks, widths, gap, pageBars);
}
