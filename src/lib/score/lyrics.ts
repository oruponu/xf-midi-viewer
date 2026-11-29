import type { LyricSyllable } from '../xf/lyrics.ts';
import { placeLabels } from './labels.ts';
import type { BarGeometry } from './geometry.ts';
import type { ScoreModel, ScoreStaff } from './notation.ts';
import { SIXTEENTH } from './subdivision.ts';

export interface PlacedLyric {
  syllable: LyricSyllable;
  // Bar whose cell holds the syllable: the one x falls in.
  bar: number;
  // Left edge in score units from the start of the strip (same axis as BarGeometry.x).
  x: number;
}

// Staves the lyrics go under, from the top: the last pitched staff of each melody channel.
// melodyChannels is 1-based, as in the XF header.
export function lyricStaffIndexes(
  staves: readonly ScoreStaff[],
  melodyChannels: readonly number[],
): number[] {
  const melody = (s: ScoreStaff) => s.kind === 'pitched' && melodyChannels.includes(s.channel + 1);
  return staves.flatMap((s, si) => {
    const next = staves[si + 1];
    const last = !next || next.kind !== 'pitched' || next.channel !== s.channel;
    return melody(s) && last ? [si] : [];
  });
}

export function visibleSyllables(syllables: readonly LyricSyllable[]): LyricSyllable[] {
  return syllables.filter((s) =>
    s.runs.some((run) => (run.kind === 'text' ? run.text.trim() !== '' : true)),
  );
}

interface Onset {
  tick: number;
}

function noteOnsets(model: ScoreModel, channel: number): Onset[] {
  const onsets: Onset[] = [];
  for (const staff of model.staves) {
    if (staff.kind !== 'pitched' || staff.channel !== channel) continue;
    staff.bars.forEach((items, bar) => {
      const start = model.bars[bar]?.startTick;
      if (start === undefined) return;
      for (const it of items) {
        if (it.keys.length === 0 || it.tieFromPrev) continue;
        onsets.push({ tick: start + it.startGrid * model.gridTicks });
      }
    });
  }
  return onsets.sort((a, b) => a.tick - b.tick);
}

function nearestOnset(onsets: readonly Onset[], tick: number, within: number): Onset | undefined {
  let lo = 0;
  let hi = onsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (onsets[mid]!.tick < tick) lo = mid + 1;
    else hi = mid;
  }
  const before = onsets[lo - 1];
  const after = onsets[lo];
  const nearest =
    before && (!after || tick - before.tick <= after.tick - tick) ? before : (after ?? before);
  return nearest && Math.abs(nearest.tick - tick) <= within ? nearest : undefined;
}

// For each staff, the indexes of the syllables its channel sings: those with a note starting
// within a sixteenth. A syllable no channel sings goes to the first staff.
export function assignLyrics(
  model: ScoreModel,
  staffIndexes: readonly number[],
  syllables: readonly LyricSyllable[],
): number[][] {
  const within = SIXTEENTH * model.gridTicks;
  const onsets = staffIndexes.map((si) => noteOnsets(model, model.staves[si]!.channel));
  const assigned: number[][] = staffIndexes.map(() => []);
  syllables.forEach((syllable, i) => {
    const sung = onsets.flatMap((list, s) =>
      nearestOnset(list, syllable.tick, within) ? [s] : [],
    );
    for (const s of sung.length > 0 ? sung : [0]) assigned[s]?.push(i);
  });
  return assigned;
}

// The tick each syllable is placed at: the note it is sung on, or its own tick.
export function lyricAnchorTicks(
  model: ScoreModel,
  staffIndex: number,
  syllables: readonly LyricSyllable[],
): number[] {
  const staff = model.staves[staffIndex];
  if (!staff) return [];
  const onsets = noteOnsets(model, staff.channel);
  const within = SIXTEENTH * model.gridTicks;
  return syllables.map((s) => nearestOnset(onsets, s.tick, within)?.tick ?? s.tick);
}

// Each syllable is anchored to the note it is sung on. widths[i] is the width of syllables[i] in
// score units.
export function placeLyrics(
  model: ScoreModel,
  geometry: BarGeometry,
  staffIndex: number,
  syllables: readonly LyricSyllable[],
  widths: readonly number[],
  gap: number,
  pageBars?: readonly number[],
): PlacedLyric[] {
  if (!model.staves[staffIndex]) return [];
  const anchors = lyricAnchorTicks(model, staffIndex, syllables);
  return placeLabels(geometry, model.bars, anchors, widths, gap, pageBars).map((label, i) => ({
    syllable: syllables[i]!,
    ...label,
  }));
}
