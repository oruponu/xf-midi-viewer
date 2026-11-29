import { labelOverhang } from './geometry.ts';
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

// Chords pushed past the end of the score sit in the last bar and run into the room after it, so
// the last bar does not count.
export function chordOverhang(
  placed: readonly PlacedChord[],
  widths: readonly number[],
  geometry: BarGeometry,
): number {
  const lastBar = geometry.width.length - 1;
  const inner = placed.flatMap((chord, i) =>
    chord.bar < lastBar ? [{ chord, width: widths[i] ?? 0 }] : [],
  );
  return labelOverhang(
    inner.map((c) => c.chord),
    inner.map((c) => c.width),
    geometry,
  );
}
