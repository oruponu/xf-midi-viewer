import {
  Accidental,
  Articulation,
  BarlineType,
  Beam,
  Dot,
  Formatter,
  Fraction,
  Metrics,
  ModifierPosition,
  Stave,
  Stem,
  StaveConnector,
  StaveNote,
  StaveTie,
  SVGContext,
  Tuplet,
  Voice,
} from 'vexflow/bravura';
import type { RenderContext } from 'vexflow/bravura';
import { drumSetKey, OPEN_HI_HAT, percussionKey } from '../lib/score/drums.ts';
import { LEFT_PAD, offsetInBar, stemReach, stemsMayPointDown } from '../lib/score/geometry.ts';
import type { BarGeometry } from '../lib/score/geometry.ts';
import type { Clef, ScoreModel, ScoreStaff } from '../lib/score/notation.ts';
import { beamGroups } from '../lib/score/rhythm.ts';
import type { ScoreItem } from '../lib/score/rhythm.ts';

export const SCALE = 0.6;
export const STAFF_GAP = 112;
export const TOP = 30;
// Middle staff line, measured from the stave's y (VexFlow leaves 4 spaces of 10 above the top line).
export const STAFF_CENTER = 60;

// Same on-screen size as the part names; VexFlow reads a bare number as pt.
const MARK_FONT_SIZE = `${12 / SCALE}px`;
const MARK_Y = TOP + 6;

const DURATIONS: Record<number, [string, number]> = {
  96: ['w', 0],
  72: ['h', 1],
  48: ['h', 0],
  36: ['q', 1],
  24: ['q', 0],
  18: ['8', 1],
  12: ['8', 0],
  9: ['16', 1],
  6: ['16', 0],
  3: ['32', 0],
};

// A note in a triplet is written with the value it would have in three halves of its time.
function writtenDuration(item: ScoreItem): [string, number] {
  return DURATIONS[item.triplet ? (item.lenGrid * 3) / 2 : item.lenGrid]!;
}

const SHARP_NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const FLAT_NAMES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];
const MAJOR_KEYS: Record<number, string> = {
  [-7]: 'Cb',
  [-6]: 'Gb',
  [-5]: 'Db',
  [-4]: 'Ab',
  [-3]: 'Eb',
  [-2]: 'Bb',
  [-1]: 'F',
  0: 'C',
  1: 'G',
  2: 'D',
  3: 'A',
  4: 'E',
  5: 'B',
  6: 'F#',
  7: 'C#',
};

type DrumVoice = 'single' | 'hands' | 'feet';

function keySpecOf(sharps: number): string {
  return MAJOR_KEYS[sharps] ?? 'C';
}

function pitchKey(midi: number, sharps: number): string {
  const names = sharps < 0 ? FLAT_NAMES : SHARP_NAMES;
  return `${names[midi % 12]}/${Math.floor(midi / 12) - 1}`;
}

// KeySignature is positioned by the stave's clef, which Stave only sets when it draws a clef.
class ScoreStave extends Stave {
  setClefWithoutSymbol(clef: string): this {
    this.clef = clef;
    return this;
  }
}

function addBarModifiers(
  stave: ScoreStave,
  model: ScoreModel,
  bi: number,
  staff: ScoreStaff | null,
): void {
  const bar = model.bars[bi]!;
  const clef = staff?.clef ?? 'treble';
  const keyed = clef !== 'percussion';
  if (bi === 0) {
    stave.addClef(clef);
    if (keyed) stave.addKeySignature(keySpecOf(bar.keySharps));
  } else if (bar.keyChanged && keyed) {
    stave.setClefWithoutSymbol(clef);
    stave.addKeySignature(keySpecOf(bar.keySharps), keySpecOf(model.bars[bi - 1]!.keySharps));
  }
  if (bar.timeChanged) stave.addTimeSignature(`${bar.numerator}/${bar.denominator}`);
}

// Width of the clef, key and time signatures at the start of a bar, shared by every staff.
export function measurePrefix(model: ScoreModel, bi: number): number {
  const bar = model.bars[bi]!;
  if (bi > 0 && !bar.keyChanged && !bar.timeChanged) return 0;
  const stave = new ScoreStave(0, 0, 1000);
  addBarModifiers(stave, model, bi, null);
  return stave.getNoteStartX();
}

// Width of the cancelled and new key signatures at the start of a bar that changes key.
export function measureKeyChange(model: ScoreModel, bi: number): number {
  const bar = model.bars[bi]!;
  if (bi === 0 || !bar.keyChanged) return 0;
  if (!bar.timeChanged) return measurePrefix(model, bi);
  const stave = new ScoreStave(0, 0, 1000);
  stave.addTimeSignature(`${bar.numerator}/${bar.denominator}`);
  return measurePrefix(model, bi) - stave.getNoteStartX();
}

// Room after the key signature, wide enough for the accidentals of the first notes, which are
// drawn left of their bar.
const SIGNATURE_GAP = 24;

// Width of a treble clef, the widest key signature in the song and the gap after it, in score
// units.
export function measureSignature(model: ScoreModel): number {
  let width = 0;
  for (const sharps of new Set(model.bars.map((bar) => bar.keySharps))) {
    const stave = new ScoreStave(0, 0, 1000).addClef('treble').addKeySignature(keySpecOf(sharps));
    width = Math.max(width, stave.getNoteStartX());
  }
  return width + SIGNATURE_GAP;
}

export function drawSignature(
  ctx: RenderContext,
  staff: ScoreStaff,
  keySharps: number,
  width: number,
): void {
  const stave = new ScoreStave(0, TOP, width).addClef(staff.clef);
  if (staff.clef !== 'percussion') stave.addKeySignature(keySpecOf(keySharps));
  stave.setBegBarType(BarlineType.NONE).setEndBarType(BarlineType.NONE);
  stave.setContext(ctx).draw();
}

function makeNotes(
  items: readonly ScoreItem[],
  staff: ScoreStaff,
  sharps: number,
  drumVoice: DrumVoice,
): StaveNote[] {
  const drums = staff.kind !== 'pitched';
  return items.map((item) => {
    const rest = item.keys.length === 0;
    const [duration, dots] = rest && items.length === 1 ? ['w', 0] : writtenDuration(item);
    let keys: string[];
    if (rest) keys = [staff.clef === 'bass' ? 'd/3' : 'b/4'];
    else if (staff.kind === 'drumSet') keys = [...new Set(item.keys.map(drumSetKey))];
    else if (staff.kind === 'percussion') keys = [...new Set(item.keys.map(percussionKey))];
    else keys = item.keys.map((k) => pitchKey(k, sharps));
    const note = new StaveNote({
      keys,
      duration: duration + (rest ? 'r' : ''),
      dots,
      clef: staff.clef,
      autoStem: !drums,
      stemDirection: drums ? (drumVoice === 'feet' ? -1 : 1) : undefined,
    });
    if (item.hidden) note.renderOptions.draw = false;
    if (dots > 0) Dot.buildAndAttach([note], { all: true });
    if (staff.kind === 'drumSet' && item.keys.includes(OPEN_HI_HAT)) {
      note.addModifier(new Articulation('ah').setPosition(ModifierPosition.ABOVE), 0);
    }
    return note;
  });
}

// Triplets are created before the notes join a voice, so that their ticks are already scaled.
function makeTuplets(items: readonly ScoreItem[], notes: readonly StaveNote[]): Tuplet[] {
  const tuplets: Tuplet[] = [];
  let group: StaveNote[] = [];
  let groupKey = '';
  const flush = () => {
    if (group.length > 0) tuplets.push(new Tuplet(group, { numNotes: 3, notesOccupied: 2 }));
    group = [];
  };
  items.forEach((it, i) => {
    const key = it.triplet ? `${it.triplet}:${Math.floor(it.startGrid / it.triplet)}` : '';
    if (key !== groupKey) flush();
    groupKey = key;
    if (it.triplet) group.push(notes[i]!);
  });
  flush();
  return tuplets;
}

// generateBeams drops only one rest at each end of a group, so a beam can still start or end on a
// rest. Triplets are then bracketed again as generateBeams does.
function trimBeamRests(beams: readonly Beam[], tuplets: readonly Tuplet[]): Beam[] {
  const out: Beam[] = [];
  let trimmed = false;
  for (const beam of beams) {
    const notes = beam.getNotes();
    let from = 0;
    let to = notes.length;
    while (from < to && notes[from]!.isRest()) from += 1;
    while (to > from && notes[to - 1]!.isRest()) to -= 1;
    if (from === 0 && to === notes.length) {
      out.push(beam);
      continue;
    }
    trimmed = true;
    for (const n of notes) n.setBeam(undefined as unknown as Beam);
    if (to - from >= 2) out.push(new Beam(notes.slice(from, to)));
  }
  if (trimmed) {
    for (const t of tuplets) t.setBracketed(t.getNotes().some((n) => !n.hasBeam()));
  }
  return out;
}

// A triplet whose beam also carries notes outside it gets a bracket to show where it ends.
function bracketSharedBeams(tuplets: readonly Tuplet[], beams: readonly Beam[]): void {
  for (const tuplet of tuplets) {
    const notes = new Set(tuplet.getNotes());
    const shared = beams.some((b) => {
      const beamed = b.getNotes();
      return beamed.some((n) => notes.has(n)) && beamed.some((n) => !notes.has(n));
    });
    if (shared) tuplet.setBracketed(true);
  }
}

function cellLayers(staff: ScoreStaff, bi: number): { items: ScoreItem[]; drumVoice: DrumVoice }[] {
  const items = staff.bars[bi] ?? [];
  const lower = staff.lowerBars?.[bi];
  if (!lower) return [{ items, drumVoice: 'single' }];
  const silent = (list: readonly ScoreItem[]) => list.every((it) => it.keys.length === 0);
  if (silent(items) && silent(lower)) return [{ items, drumVoice: 'single' }];
  if (silent(lower)) return [{ items, drumVoice: 'hands' }];
  if (silent(items)) return [{ items: lower, drumVoice: 'feet' }];
  return [
    { items, drumVoice: 'hands' },
    { items: lower, drumVoice: 'feet' },
  ];
}

// Each staff is its own SVG, so the upper staff of a grand staff extends its barlines down to the
// lower staff (copying their x and width, which covers double and final barlines) and, if asked,
// draws the brace.
function connectGrandStaff(
  ctx: RenderContext,
  stave: Stave,
  bi: number,
  width: number,
  brace: boolean,
): void {
  const top = stave.getYForLine(4);
  const lower = new Stave(0, stave.getY() + STAFF_GAP, width);
  const bottom = lower.getYForLine(0);
  if (ctx instanceof SVGContext) {
    ctx.openGroup('score-view-connector');
    for (const rect of ctx.svg.querySelectorAll('.vf-stavebarline rect')) {
      ctx.fillRect(
        Number(rect.getAttribute('x')),
        top,
        Number(rect.getAttribute('width')),
        bottom - top,
      );
    }
    ctx.closeGroup();
  }
  if (brace && bi === 0) new StaveConnector(stave, lower).setType('brace').setContext(ctx).draw();
}

function setEndBarline(stave: Stave, model: ScoreModel, bi: number): void {
  if (bi === model.bars.length - 1) stave.setEndBarType(BarlineType.END);
  else if (model.bars[bi + 1]!.sectionStart) stave.setEndBarType(BarlineType.DOUBLE);
}

// The staff lines and barlines of a cell, drawn where drawCell draws them, to stand in for the cell
// until it is drawn.
export function drawStaffPlaceholder(
  ctx: RenderContext,
  model: ScoreModel,
  bi: number,
  si: number,
  geometry: BarGeometry,
): void {
  const width = geometry.width[bi]!;
  const stave = new ScoreStave(0, TOP, width);
  setEndBarline(stave, model, bi);
  stave.setContext(ctx).draw();
  if (model.staves[si + 1]?.continuation) connectGrandStaff(ctx, stave, bi, width, false);
}

export function buildLayers(model: ScoreModel, bi: number, staff: ScoreStaff) {
  const bar = model.bars[bi]!;
  return cellLayers(staff, bi).map(({ items, drumVoice }) => {
    const notes = makeNotes(items, staff, bar.keySharps, drumVoice);
    const tuplets = makeTuplets(items, notes);
    const voice = new Voice({ numBeats: bar.numerator, beatValue: bar.denominator }).setMode(
      Voice.Mode.SOFT,
    );
    voice.addTickables(notes);
    if (staff.kind === 'pitched') Accidental.applyAccidentals([voice], keySpecOf(bar.keySharps));
    const groups = beamGroups(bar, items);
    // Beams must exist before the voice is drawn, or beamed notes also get flags.
    const generated = Beam.generateBeams(notes, {
      groups: groups
        ? groups.map(([n, d]) => new Fraction(n, d))
        : Beam.getDefaultBeamGroups(`${bar.numerator}/${bar.denominator}`),
      maintainStemDirections: staff.kind !== 'pitched',
      beamRests: true,
      beamMiddleOnly: true,
    });
    const beams = trimBeamRests(generated, tuplets);
    bracketSharedBeams(tuplets, beams);
    return { items, notes, voice, beams, tuplets };
  });
}

// The most the stem of an item can reach, as if it pointed down. Only notes shorter than a quarter
// are beamed, and a whole note has no stem.
function reachBound(clef: Clef, item: ScoreItem): number {
  if (item.keys.length === 0) return 0;
  const [duration] = writtenDuration(item);
  if (duration === 'w') return 0;
  return stemReach(clef, item.keys, duration !== 'h' && duration !== 'q');
}

// How far stems pointing down reach below the bottom line, anywhere on a pitched staff. The notes
// and beams are built as the cells build them, so the stems point the way they are drawn.
export function measureStemReach(model: ScoreModel, si: number): number {
  const staff = model.staves[si];
  if (!staff || staff.kind !== 'pitched') return 0;
  const bounds = model.bars.map(({ keySharps }, bi) => {
    let bound = 0;
    for (const { items } of cellLayers(staff, bi)) {
      const mayPointDown = stemsMayPointDown(
        staff.clef,
        keySharps,
        items.map((it) => it.keys),
      );
      items.forEach((it, i) => {
        if (mayPointDown[i]) bound = Math.max(bound, reachBound(staff.clef, it));
      });
    }
    return { bi, bound };
  });
  bounds.sort((a, b) => b.bound - a.bound);
  let reach = 0;
  for (const { bi, bound } of bounds) {
    if (bound <= reach) break;
    for (const { items, notes, beams } of buildLayers(model, bi, staff)) {
      const beamed = new Set(beams.flatMap((b) => b.getNotes()));
      notes.forEach((n, ni) => {
        if (n.isRest() || !n.hasStem() || n.getStemDirection() !== Stem.DOWN) return;
        reach = Math.max(reach, stemReach(staff.clef, items[ni]!.keys, beamed.has(n)));
      });
    }
  }
  return reach;
}

export function drawCell(
  ctx: RenderContext,
  model: ScoreModel,
  bi: number,
  si: number,
  geometry: BarGeometry,
): boolean {
  const bar = model.bars[bi]!;
  const staff = model.staves[si]!;
  const width = geometry.width[bi]!;
  const prefix = geometry.prefix[bi]!;
  const stave = new ScoreStave(0, TOP, width);
  addBarModifiers(stave, model, bi, staff);
  setEndBarline(stave, model, bi);
  stave.setNoteStartX(prefix);
  stave.setContext(ctx).draw();
  if (model.staves[si + 1]?.continuation) connectGrandStaff(ctx, stave, bi, width, true);

  const layers = buildLayers(model, bi, staff);
  const voices = layers.map((l) => l.voice);
  new Formatter().joinVoices(voices).format(voices, Math.max(20, width - prefix - LEFT_PAD));
  const stavePadding = Metrics.get('Stave.padding', 0) as number;
  for (const { items, notes, voice, beams, tuplets } of layers) {
    voice.setStave(stave);
    // A silent bar is one whole rest centred between the bar's signatures and its barline.
    const wholeBarRest = items.length === 1 && items[0]!.keys.length === 0;
    notes.forEach((n, ni) => {
      const x = wholeBarRest
        ? (width - prefix) / 2 - n.getWidth() / 2
        : LEFT_PAD + offsetInBar(geometry, bi, items[ni]!.startGrid * model.gridTicks);
      n.getTickContext().setX(x - stavePadding);
    });
    voice.draw(ctx, stave);
    beams.forEach((b) => b.setContext(ctx).draw());
    tuplets.forEach((t) => t.setContext(ctx).draw());
  }
  if (staff.kind === 'pitched') drawTies(ctx, bi, staff, stave, layers[0]!, geometry);
  return drawMarks(ctx, bar, staff, bi, geometry);
}

function drawTies(
  ctx: RenderContext,
  bi: number,
  staff: ScoreStaff,
  stave: Stave,
  { items, notes }: { items: ScoreItem[]; notes: StaveNote[] },
  geometry: BarGeometry,
): void {
  const nextBarFirst = staff.bars[bi + 1]?.[0];
  notes.forEach((n, ni) => {
    const indices = n.getKeys().map((_, k) => k);
    if (items[ni]!.tieFromPrev && ni > 0 && !notes[ni - 1]!.isRest()) {
      new StaveTie({
        firstNote: notes[ni - 1]!,
        lastNote: n,
        firstIndexes: indices,
        lastIndexes: indices,
      })
        .setContext(ctx)
        .draw();
    }
    // A tie into the next bar is drawn whole from this cell, reaching past the barline.
    if (ni === notes.length - 1 && !n.isRest() && nextBarFirst?.tieFromPrev) {
      const nextNoteX = geometry.noteStart[bi + 1]! - geometry.x[bi]! - 2;
      const tie = new StaveTie({
        firstNote: n,
        lastNote: null,
        firstIndexes: indices,
        lastIndexes: indices,
      });
      tie.renderOptions.lastXShift = nextNoteX - stave.getTieEndX();
      tie.setContext(ctx).draw();
    }
  });
}

// Drawn last so the halo stays on top of this staff's notes.
function drawMarks(
  ctx: RenderContext,
  bar: ScoreModel['bars'][number],
  staff: ScoreStaff,
  bi: number,
  geometry: BarGeometry,
): boolean {
  const end = bar.startTick + bar.ticks;
  let drawn = false;
  for (const mark of staff.marks) {
    if (mark.tick < bar.startTick || mark.tick >= end) continue;
    drawn = true;
    const x =
      geometry.noteStart[bi]! -
      geometry.x[bi]! +
      offsetInBar(geometry, bi, mark.tick - bar.startTick);
    ctx.openGroup('score-view-mark');
    ctx.setFont('sans-serif', MARK_FONT_SIZE);
    ctx.fillText(staff.kind === 'percussion' ? mark.name : `→ ${mark.name}`, x, MARK_Y);
    ctx.closeGroup();
  }
  return drawn;
}
