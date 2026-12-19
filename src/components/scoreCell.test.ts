import { describe, expect, test } from 'bun:test';
import type { Tuplet } from 'vexflow/bravura';
import type { ScoreBar } from '../lib/score/bars.ts';
import { stemReach } from '../lib/score/geometry.ts';
import type { ScoreModel, ScoreStaff } from '../lib/score/notation.ts';
import type { ScoreItem } from '../lib/score/rhythm.ts';
import { buildLayers, measureStemReach } from './scoreCell.ts';

function bar(numerator: number, denominator: number): ScoreBar {
  return {
    startTick: 0,
    ticks: (480 * 4 * numerator) / denominator,
    numerator,
    denominator,
    timeChanged: false,
    keySharps: 0,
    keyChanged: false,
    sectionStart: false,
  };
}

function staff(kind: ScoreStaff['kind'], items: ScoreItem[]): ScoreStaff {
  return {
    channel: 0,
    kind,
    clef: kind === 'pitched' ? 'treble' : 'percussion',
    bars: [items],
    continuation: false,
    marks: [],
    labels: [],
  };
}

function n(startGrid: number, lenGrid: number, key = 72, triplet?: number): ScoreItem {
  const it: ScoreItem = { startGrid, lenGrid, keys: [key], tieFromPrev: false };
  if (triplet) it.triplet = triplet;
  return it;
}

function r(startGrid: number, lenGrid: number, triplet?: number, hidden?: boolean): ScoreItem {
  const it: ScoreItem = { startGrid, lenGrid, keys: [], tieFromPrev: false };
  if (triplet) it.triplet = triplet;
  if (hidden) it.hidden = true;
  return it;
}

function model(b: ScoreBar, s: ScoreStaff): ScoreModel {
  return { bars: [b], staves: [s], gridTicks: 20 };
}

function layerOf(b: ScoreBar, items: ScoreItem[], kind: ScoreStaff['kind'] = 'pitched') {
  const s = staff(kind, items);
  return buildLayers(model(b, s), 0, s)[0]!;
}

function beamed(b: ScoreBar, items: ScoreItem[], kind: ScoreStaff['kind'] = 'pitched') {
  const layer = layerOf(b, items, kind);
  return layer.beams.map((beam) => beam.getNotes().map((x) => layer.notes.indexOf(x as never)));
}

// Tuplet keeps whether it is bracketed in its protected options.
function bracketed(t: Tuplet | undefined): boolean | undefined {
  return (t as unknown as { options: { bracketed?: boolean } }).options.bracketed;
}

describe('buildLayers beams', () => {
  test('beams across a rest between eighths in 6/8', () => {
    const items = [n(0, 12), r(12, 12), n(24, 12), n(36, 12), n(48, 12), n(60, 12)];
    expect(beamed(bar(6, 8), items)).toEqual([
      [0, 1, 2],
      [3, 4, 5],
    ]);
  });

  test('breaks beams on rests at either end of a group', () => {
    const items = [r(0, 12), n(12, 12), n(24, 12), n(36, 12), n(48, 12), r(60, 12)];
    expect(beamed(bar(6, 8), items)).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  test('beams across a sixteenth rest within a beat in 4/4', () => {
    const items = [n(0, 12), r(12, 6), n(18, 6), r(24, 24), r(48, 48)];
    expect(beamed(bar(4, 4), items)).toEqual([[0, 1, 2]]);
  });

  test('beams a half bar with a rest between eighths in 4/4', () => {
    const items = [n(0, 12), r(12, 12), n(24, 12), n(36, 12), r(48, 48)];
    expect(beamed(bar(4, 4), items)).toEqual([[0, 1, 2, 3]]);
  });

  test('beams across the beat after a rest at the start of a half bar', () => {
    const items = [r(0, 12), n(12, 12), n(24, 12), n(36, 12), r(48, 48)];
    expect(beamed(bar(4, 4), items)).toEqual([[1, 2, 3]]);
  });

  test('beams offbeat eighths across the rest between them', () => {
    const items = [r(0, 12), n(12, 12), r(24, 12), n(36, 12), r(48, 48)];
    expect(beamed(bar(4, 4), items)).toEqual([[1, 2, 3]]);
  });

  test('leaves a drum hit between eighth rests in a half bar unbeamed', () => {
    const items = [r(0, 12, undefined, true), r(12, 12), n(24, 12, 42), r(36, 12), r(48, 48)];
    expect(beamed(bar(4, 4), items, 'drumSet')).toEqual([]);
    expect(layerOf(bar(4, 4), items, 'drumSet').notes.some((x) => x.hasBeam())).toBe(false);
  });

  test('beams across a rest inside an eighth-note triplet', () => {
    const items = [n(0, 8, 72, 24), r(8, 8, 24), n(16, 8, 72, 24), r(24, 24), r(48, 48)];
    expect(beamed(bar(4, 4), items)).toEqual([[0, 1, 2]]);
    expect(bracketed(layerOf(bar(4, 4), items).tuplets[0])).toBe(false);
  });

  test('brackets a triplet with a rest when its beam carries a note outside it', () => {
    const items = [n(0, 4, 72, 12), r(4, 4, 12), n(8, 4, 72, 12), n(12, 12), r(24, 24), r(48, 48)];
    expect(beamed(bar(4, 4), items)).toEqual([[0, 1, 2, 3]]);
    expect(bracketed(layerOf(bar(4, 4), items).tuplets[0])).toBe(true);
  });

  test('beams drum hits across a hidden rest and keeps stems up', () => {
    const items = [n(0, 12, 42), r(12, 12, undefined, true), n(24, 12, 42), r(36, 12), r(48, 24)];
    expect(beamed(bar(6, 8), items, 'drumSet')).toEqual([[0, 1, 2]]);
    const layer = layerOf(bar(6, 8), items, 'drumSet');
    expect(layer.notes.filter((x) => !x.isRest()).every((x) => x.getStemDirection() === 1)).toBe(
      true,
    );
  });

  test('leaves a note after two rests at the start of a beat unbeamed', () => {
    const items = [r(0, 12), r(12, 6), n(18, 6), r(24, 24), r(48, 48)];
    expect(beamed(bar(4, 4), items)).toEqual([]);
    const layer = layerOf(bar(4, 4), items);
    expect(layer.notes.some((x) => x.hasBeam())).toBe(false);
  });

  test('ends a beam on its last note before two rests', () => {
    const items = [n(0, 12), n(12, 6), r(18, 6), r(24, 12), r(36, 12), r(48, 24)];
    expect(beamed(bar(6, 8), items)).toEqual([[0, 1]]);
    expect(layerOf(bar(6, 8), items).notes[2]!.hasBeam()).toBe(false);
  });

  test('keeps the bracket on a triplet whose rest is trimmed from the beam', () => {
    const items = [
      r(0, 12),
      r(12, 4, 12),
      n(16, 4, 72, 12),
      n(20, 4, 72, 12),
      r(24, 24),
      r(48, 48),
    ];
    expect(beamed(bar(4, 4), items)).toEqual([[2, 3]]);
    expect(bracketed(layerOf(bar(4, 4), items).tuplets[0])).toBe(true);
  });

  test('leaves a drum hit before two rests unbeamed', () => {
    const items = [n(0, 6, 42), r(6, 6), r(12, 12, undefined, true), r(24, 24), r(48, 48)];
    expect(beamed(bar(4, 4), items, 'drumSet')).toEqual([]);
  });

  test('counts beam room for stems down beamed across a rest', () => {
    const items = [n(0, 12, 72), r(12, 12), n(24, 12, 72), r(36, 12), r(48, 24)];
    const s = staff('pitched', items);
    expect(measureStemReach(model(bar(6, 8), s), 0)).toBe(stemReach('treble', [72], true));
  });
});

describe('measureStemReach', () => {
  function song(bars: ScoreItem[][]): { m: ScoreModel; s: ScoreStaff } {
    const s: ScoreStaff = { ...staff('pitched', []), bars };
    const m: ScoreModel = {
      bars: bars.map((_, i) => ({ ...bar(4, 4), startTick: i * 1920 })),
      staves: [s],
      gridTicks: 20,
    };
    return { m, s };
  }

  const eighths = (key: number) => Array.from({ length: 8 }, (_, i) => n(i * 12, 12, key));

  test('finds the reach of a stem down in a later bar', () => {
    const { m } = song([[n(0, 96, 79)], [n(0, 96, 79)], eighths(72)]);
    expect(measureStemReach(m, 0)).toBe(stemReach('treble', [72], true));
  });

  test('looks past a low bar whose stems point up', () => {
    const { m } = song([[n(0, 24, 60), r(24, 24), r(48, 48)], eighths(72)]);
    expect(measureStemReach(m, 0)).toBe(stemReach('treble', [72], true));
  });

  test('keeps the longest reach when several bars point down', () => {
    const { m } = song([eighths(76), [n(0, 96, 72)], eighths(72), eighths(74)]);
    expect(measureStemReach(m, 0)).toBe(stemReach('treble', [72], true));
  });

  test('counts a low quarter note turned down by the eighths around it', () => {
    const { m } = song([eighths(72), [n(0, 12, 84), n(12, 24, 62), n(36, 12, 84), r(48, 48)]]);
    expect(measureStemReach(m, 0)).toBe(stemReach('treble', [62], false));
  });

  test('is zero when every stem points up', () => {
    const { m } = song([eighths(60), eighths(64), [n(0, 96, 62)]]);
    expect(measureStemReach(m, 0)).toBe(0);
  });
});
