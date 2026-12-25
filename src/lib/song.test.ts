import { describe, expect, test } from 'bun:test';
import { soundingChannels } from './smf/noteActivity.ts';
import { buildSong, hasLeadSheet } from './song.ts';
import type { SmfChunk, SmfFile, TrackEvent } from './smf/types.ts';

const meta = (deltaTime: number, metaType: number, data: number[]): TrackEvent => ({
  deltaTime,
  event: { kind: 'meta', metaType, data: new Uint8Array(data) },
});

const noteOn = (deltaTime: number, note: number): TrackEvent => ({
  deltaTime,
  event: { kind: 'noteOn', channel: 0, note, velocity: 100 },
});

const noteOff = (deltaTime: number, note: number): TrackEvent => ({
  deltaTime,
  event: { kind: 'noteOff', channel: 0, note, velocity: 0 },
});

const BROKEN_XFKM: SmfChunk = {
  type: 'XFKM',
  data: new Uint8Array([0x00, 0x90, 0x3c, 0x40]),
};

const NO_SINCE: readonly number[] = new Array<number>(16).fill(0);

const ascii = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));

const makeSmf = (events: TrackEvent[], extraChunks: SmfChunk[] = []): SmfFile => ({
  header: { format: 0, trackCount: 1, division: { kind: 'tpqn', ticksPerQuarter: 480 } },
  tracks: [{ events }],
  extraChunks,
});

describe('buildSong', () => {
  test('takes time and key signatures from the SMF', () => {
    const song = buildSong(
      makeSmf([meta(0, 0x58, [3, 2, 24, 8]), meta(0, 0x59, [0xfe, 0]), noteOn(0, 60)]),
    );

    expect(song.timing.ppq).toBe(480);
    expect(song.timing.timeSignatures).toEqual([
      {
        tick: 0,
        signature: {
          numerator: 3,
          denominator: 4,
          clocksPerClick: 24,
          thirtySecondNotesPerQuarter: 8,
        },
      },
    ]);
    expect(song.timing.keySignatures).toEqual([
      { tick: 0, signature: { sharps: -2, mode: 'major' } },
    ]);
    expect(song.sequence.midiMessages.map((m) => m.data)).toEqual([[0x90, 60, 100]]);
    expect('timing' in song.xf).toBe(false);
  });

  test('keeps SMF meta events without defaults', () => {
    const song = buildSong(makeSmf([meta(0, 0x03, ascii('Test Song')), noteOn(0, 60)]));

    expect(song.metaEvents).toEqual({
      trackName: 'Test Song',
      timeSignatures: [],
      tempos: [],
      keySignatures: [],
    });
  });

  test('parses lyrics and builds karaoke pages', () => {
    const song = buildSong(
      makeSmf([meta(0, 0x05, ascii('Hel')), meta(240, 0x05, ascii('lo')), meta(240, 0x05, [0x0d])]),
    );

    expect(song.karaoke.syllables.map((s) => s.tick)).toEqual([0, 240]);
    expect(song.karaokePages).toHaveLength(1);
    expect(song.karaokePages[0]!.lines[0]!.syllables).toHaveLength(2);
  });

  test('measures non-lyric markers up to the next lyric in seconds', () => {
    const song = buildSong(
      makeSmf([
        meta(0, 0x07, ascii('&x')),
        meta(0, 0x05, ascii('Intro')),
        meta(0, 0x07, ascii('&s')),
        meta(1920, 0x05, ascii('a')),
      ]),
    );

    const intro = song.karaoke.syllables[0]!;
    expect([...song.nonLyricDurations]).toEqual([[intro, 2]]);
  });

  test('ends syllables at the note-off of the melody channel', () => {
    const song = buildSong(
      makeSmf([
        meta(0, 0x07, ascii('$Lyrc:1:0:')),
        meta(0, 0x05, ascii('a/')),
        noteOn(0, 60),
        { deltaTime: 240, event: { kind: 'noteOff', channel: 0, note: 60, velocity: 0 } },
        meta(720, 0x05, ascii('b')),
      ]),
    );

    expect(song.karaoke.syllables.map((s) => [s.tick, s.endTick])).toEqual([
      [0, 240],
      [960, null],
    ]);
  });

  test('builds the pitch lane from the melody channel and the vocal parts', () => {
    const song = buildSong(
      makeSmf([
        meta(0, 0x07, ascii('$Lyrc:1:0:')),
        meta(0, 0x07, ascii('&f')),
        meta(0, 0x05, ascii('a')),
        noteOn(0, 60),
        { deltaTime: 240, event: { kind: 'noteOff', channel: 0, note: 60, velocity: 0 } },
      ]),
    );

    expect(song.pitchLane).toEqual({
      lowNote: 55,
      highNote: 66,
      notes: [{ note: 60, startTick: 0, endTick: 240, part: 'female' }],
      barTicks: [0],
      rehearsals: [],
      endTick: 1920,
      viewTicks: 7680,
    });
  });

  test('extracts chords and rehearsals in order and ignores other style messages', () => {
    const song = buildSong(
      makeSmf([
        meta(0, 0x7f, [0x43, 0x7b, 0x01, 0x31, 0x00, 0x7f, 0x7f]),
        meta(480, 0x7f, [0x43, 0x7b, 0x02, 0x03]),
        meta(0, 0x7f, [0x43, 0x7b, 0x03, 0x00, 0x01]),
        meta(480, 0x7f, [0x43, 0x7b, 0x01, 0x35, 0x13, 0x7f, 0x7f]),
      ]),
    );

    expect(song.chords.map((c) => [c.tick, c.root.note, c.typeIndex])).toEqual([
      [0, 'C', 0],
      [960, 'G', 19],
    ]);
    expect(song.rehearsals.map((r) => [r.tick, r.letter])).toEqual([[480, 'A']]);
  });

  test('returns empty XF data without an error for an SMF without XF', () => {
    const song = buildSong(makeSmf([noteOn(0, 60)]));

    expect(song.xfError).toBeNull();
    expect(song.xf.version).toBeNull();
    expect(song.xf.karaoke.events).toEqual([]);
    expect(song.xf.style.events).toEqual([]);
    expect(song.chords).toEqual([]);
    expect(song.karaokePages).toEqual([]);
    expect(song.pitchLane).toBeNull();
    expect(song.sequence.midiMessages).toHaveLength(1);
  });

  test('keeps the playback sequence and reports the error when the XF data is broken', () => {
    const song = buildSong(makeSmf([noteOn(0, 60)], [BROKEN_XFKM]));

    expect(song.xfError).toMatch(/unexpected status.*XFKM/);
    expect(song.xf.karaoke.events).toEqual([]);
    expect(song.sequence.midiMessages.map((m) => m.data)).toEqual([[0x90, 60, 100]]);
  });

  test('collects the voices of each channel that has notes', () => {
    const song = buildSong(makeSmf([noteOn(0, 60)]));

    expect(song.channelParts).toEqual([
      {
        channel: 0,
        firstNoteSeconds: 0,
        firstNoteVoiceIndex: 0,
        voices: [{ tick: 0, seconds: 0, bankMSB: 0, bankLSB: 0, program: 0, isDrum: false }],
      },
    ]);
  });

  test('lights a short note for 0.12 seconds and a long note until its note-off', () => {
    const short = buildSong(makeSmf([noteOn(0, 60), noteOff(10, 60)]));
    const long = buildSong(makeSmf([noteOn(0, 60), noteOff(480, 60)]));

    expect(soundingChannels(short.noteActivity, 0.1, NO_SINCE)).toBe(1);
    expect(soundingChannels(short.noteActivity, 0.12, NO_SINCE)).toBe(0);
    expect(soundingChannels(long.noteActivity, 0.49, NO_SINCE)).toBe(1);
    expect(soundingChannels(long.noteActivity, 0.5, NO_SINCE)).toBe(0);
  });
});

describe('hasLeadSheet', () => {
  test.each([
    ['a chord', [meta(0, 0x7f, [0x43, 0x7b, 0x01, 0x31, 0x00, 0x7f, 0x7f])], true],
    ['a rehearsal mark', [meta(0, 0x7f, [0x43, 0x7b, 0x02, 0x03])], true],
    ['a lyric', [meta(0, 0x05, ascii('a'))], true],
    ['notes only', [noteOn(0, 60)], false],
  ])('checks a song with %s', (_, events, expected) => {
    expect(hasLeadSheet(buildSong(makeSmf(events)))).toBe(expected);
  });

  test('is false when the XF data is broken', () => {
    expect(hasLeadSheet(buildSong(makeSmf([noteOn(0, 60)], [BROKEN_XFKM])))).toBe(false);
  });
});
