import { describe, expect, test } from 'bun:test';
import type { SmfFile, SmfTrack } from './types.ts';
import {
  extractTiming,
  formatBarBeat,
  formatKeySignature,
  formatTickAsBarBeat,
  positionWidths,
  shiftKeySignature,
  tickToBarBeat,
} from './timing.ts';

const u8 = (...values: number[]): Uint8Array => new Uint8Array(values);

const makeSmf = (tracks: SmfTrack[], ppq = 480, smpte = false): SmfFile => ({
  header: {
    format: 0,
    trackCount: tracks.length,
    division: smpte
      ? { kind: 'smpte', framesPerSecond: 25, ticksPerFrame: 40 }
      : { kind: 'tpqn', ticksPerQuarter: ppq },
  },
  tracks,
  extraChunks: [],
});

const timeSigMeta = (numerator: number, denominatorPow: number, deltaTime = 0) => ({
  deltaTime,
  event: {
    kind: 'meta' as const,
    metaType: 0x58,
    data: u8(numerator, denominatorPow, 24, 8),
  },
});

const keySigMeta = (sharps: number, minor: boolean, deltaTime = 0) => ({
  deltaTime,
  event: {
    kind: 'meta' as const,
    metaType: 0x59,
    data: u8(sharps & 0xff, minor ? 1 : 0),
  },
});

describe('extractTiming', () => {
  test('returns default 4/4 when no Time Signature events', () => {
    const timing = extractTiming(makeSmf([]));
    expect(timing.ppq).toBe(480);
    expect(timing.timeSignatures).toEqual([
      {
        tick: 0,
        signature: {
          numerator: 4,
          denominator: 4,
          clocksPerClick: 24,
          thirtySecondNotesPerQuarter: 8,
        },
      },
    ]);
  });

  test('extracts a single Time Signature', () => {
    const timing = extractTiming(makeSmf([{ events: [timeSigMeta(3, 2)] }]));
    expect(timing.timeSignatures).toEqual([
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
  });

  test('ignores a time signature with a zero numerator', () => {
    const timing = extractTiming(makeSmf([{ events: [timeSigMeta(0, 2)] }]));
    expect(timing.timeSignatures).toEqual([
      {
        tick: 0,
        signature: {
          numerator: 4,
          denominator: 4,
          clocksPerClick: 24,
          thirtySecondNotesPerQuarter: 8,
        },
      },
    ]);
  });

  test('ignores a time signature with a denominator finer than 1/128', () => {
    const timing = extractTiming(
      makeSmf([{ events: [timeSigMeta(3, 8), timeSigMeta(3, 31), timeSigMeta(3, 32)] }]),
    );
    expect(timing.timeSignatures.map((c) => c.signature.denominator)).toEqual([4]);
    expect(timing.timeSignatures[0]!.signature.numerator).toBe(4);
  });

  test('accepts a 1/128 time signature', () => {
    const timing = extractTiming(makeSmf([{ events: [timeSigMeta(1, 7)] }]));
    expect(timing.timeSignatures[0]!.signature).toMatchObject({ numerator: 1, denominator: 128 });
  });

  test('keeps the previous time signature when a later one is invalid', () => {
    const timing = extractTiming(
      makeSmf([{ events: [timeSigMeta(3, 2), timeSigMeta(0, 2, 1440)] }]),
    );
    expect(timing.timeSignatures).toHaveLength(1);
    expect(timing.timeSignatures[0]!.signature).toMatchObject({ numerator: 3, denominator: 4 });
    expect(tickToBarBeat(1440 * 2, timing)).toEqual({ bar: 3, beat: 1, tickInBeat: 0 });
  });

  test('assumes 4/4 at tick 0 when the time signature there is invalid', () => {
    const timing = extractTiming(
      makeSmf([{ events: [timeSigMeta(0, 2), timeSigMeta(3, 2, 1920)] }]),
    );
    expect(timing.timeSignatures.map((c) => [c.tick, c.signature.numerator])).toEqual([
      [0, 4],
      [1920, 3],
    ]);
  });

  test('decodes denominator from power-of-two', () => {
    const timing = extractTiming(makeSmf([{ events: [timeSigMeta(6, 3)] }]));
    expect(timing.timeSignatures[0]?.signature.denominator).toBe(8);
  });

  test('prepends default 4/4 if first event is not at tick 0', () => {
    const timing = extractTiming(makeSmf([{ events: [timeSigMeta(3, 2, 1920)] }]));
    expect(timing.timeSignatures).toHaveLength(2);
    expect(timing.timeSignatures[0]?.tick).toBe(0);
    expect(timing.timeSignatures[0]?.signature.numerator).toBe(4);
    expect(timing.timeSignatures[1]?.tick).toBe(1920);
    expect(timing.timeSignatures[1]?.signature.numerator).toBe(3);
  });

  test('sorts events from multiple tracks', () => {
    const timing = extractTiming(
      makeSmf([{ events: [timeSigMeta(5, 2, 480)] }, { events: [timeSigMeta(7, 2, 240)] }]),
    );
    const ticks = timing.timeSignatures.map((c) => c.tick);
    expect(ticks).toEqual([0, 240, 480]);
  });

  test('SMPTE division yields ppq=0', () => {
    const timing = extractTiming(makeSmf([], 480, true));
    expect(timing.ppq).toBe(0);
  });

  test('returns empty keySignatures when no Key Signature events', () => {
    const timing = extractTiming(makeSmf([]));
    expect(timing.keySignatures).toEqual([]);
  });

  test('extracts a major Key Signature', () => {
    const timing = extractTiming(makeSmf([{ events: [keySigMeta(2, false)] }]));
    expect(timing.keySignatures).toEqual([{ tick: 0, signature: { sharps: 2, mode: 'major' } }]);
  });

  test('extracts a minor Key Signature', () => {
    const timing = extractTiming(makeSmf([{ events: [keySigMeta(0, true)] }]));
    expect(timing.keySignatures).toEqual([{ tick: 0, signature: { sharps: 0, mode: 'minor' } }]);
  });

  test('decodes flats as negative sharps via sign-extension', () => {
    const timing = extractTiming(makeSmf([{ events: [keySigMeta(-3, false)] }]));
    expect(timing.keySignatures[0]?.signature.sharps).toBe(-3);
  });

  test('sorts Key Signatures from multiple tracks', () => {
    const timing = extractTiming(
      makeSmf([{ events: [keySigMeta(2, false, 480)] }, { events: [keySigMeta(-1, true, 240)] }]),
    );
    const ticks = timing.keySignatures.map((c) => c.tick);
    expect(ticks).toEqual([240, 480]);
  });
});

describe('formatKeySignature', () => {
  test.each([
    [0, 'major', 'C'],
    [1, 'major', 'G'],
    [2, 'major', 'D'],
    [7, 'major', 'C#'],
    [-1, 'major', 'F'],
    [-2, 'major', 'Bb'],
    [-7, 'major', 'Cb'],
    [0, 'minor', 'Am'],
    [1, 'minor', 'Em'],
    [3, 'minor', 'F#m'],
    [-1, 'minor', 'Dm'],
    [-5, 'minor', 'Bbm'],
  ] as const)('sharps=%i mode=%s -> %s', (sharps, mode, expected) => {
    expect(formatKeySignature({ sharps, mode })).toBe(expected);
  });
});

describe('shiftKeySignature', () => {
  test('returns the same key when semitones is 0', () => {
    const key = { sharps: 2, mode: 'major' as const };
    expect(shiftKeySignature(key, 0)).toEqual(key);
  });

  test.each([
    [0, 'major', 2, 2, 'major'], // C -> D
    [0, 'major', 1, -5, 'major'], // C -> Db
    [0, 'major', -1, 5, 'major'], // C -> B
    [0, 'major', 6, 6, 'major'], // C -> F#
    [0, 'major', -6, 6, 'major'], // C -> F# (enharmonic of Gb)
    [1, 'major', 1, -4, 'major'], // G -> Ab
    [-1, 'major', 1, 6, 'major'], // F -> F#
    [7, 'major', -1, 0, 'major'], // C# -> C
    [0, 'minor', 3, -3, 'minor'], // Am -> Cm
    [0, 'minor', -3, 3, 'minor'], // Am -> F#m
    [-1, 'minor', 1, 6, 'minor'], // Dm -> D#m (enharmonic of Ebm)
  ] as const)(
    'sharps=%i mode=%s shift=%i -> sharps=%i mode=%s',
    (sharps, mode, shift, expSharps, expMode) => {
      expect(shiftKeySignature({ sharps, mode }, shift)).toEqual({
        sharps: expSharps,
        mode: expMode,
      });
    },
  );

  test('shifting by ±12 yields the same key', () => {
    const key = { sharps: 3, mode: 'major' as const };
    expect(shiftKeySignature(key, 12)).toEqual(key);
    expect(shiftKeySignature(key, -12)).toEqual(key);
  });
});

describe('tickToBarBeat', () => {
  const timing4_4 = extractTiming(makeSmf([{ events: [timeSigMeta(4, 2)] }]));

  test.each([
    [0, { bar: 1, beat: 1, tickInBeat: 0 }],
    [240, { bar: 1, beat: 1, tickInBeat: 240 }],
    [480, { bar: 1, beat: 2, tickInBeat: 0 }],
    [720, { bar: 1, beat: 2, tickInBeat: 240 }],
    [1920, { bar: 2, beat: 1, tickInBeat: 0 }],
    [3840, { bar: 3, beat: 1, tickInBeat: 0 }],
  ])('4/4 480ppq: tick %i -> %p', (tick, expected) => {
    expect(tickToBarBeat(tick, timing4_4)).toEqual(expected);
  });

  test('3/4 480ppq: bar boundary at 1440 ticks', () => {
    const timing = extractTiming(makeSmf([{ events: [timeSigMeta(3, 2)] }]));
    expect(tickToBarBeat(1440, timing)).toEqual({
      bar: 2,
      beat: 1,
      tickInBeat: 0,
    });
  });

  test('handles a Time Signature change mid-song', () => {
    const timing = extractTiming(
      makeSmf([
        {
          events: [timeSigMeta(4, 2, 0), timeSigMeta(3, 2, 1920)],
        },
      ]),
    );
    expect(tickToBarBeat(1920, timing)).toEqual({
      bar: 2,
      beat: 1,
      tickInBeat: 0,
    });
    expect(tickToBarBeat(3360, timing)).toEqual({
      bar: 3,
      beat: 1,
      tickInBeat: 0,
    });
  });

  test('counts a partial bar as a full bar when the meter changes mid-bar', () => {
    const timing = extractTiming(
      makeSmf([
        {
          events: [timeSigMeta(4, 2, 0), timeSigMeta(3, 2, 960)],
        },
      ]),
    );
    expect(tickToBarBeat(959, timing)).toEqual({
      bar: 1,
      beat: 2,
      tickInBeat: 479,
    });
    expect(tickToBarBeat(960, timing)).toEqual({
      bar: 2,
      beat: 1,
      tickInBeat: 0,
    });
  });

  test('returns null for SMPTE division', () => {
    const timing = extractTiming(makeSmf([], 480, true));
    expect(tickToBarBeat(0, timing)).toBeNull();
  });

  test('returns null for negative tick', () => {
    expect(tickToBarBeat(-1, timing4_4)).toBeNull();
  });
});

describe('positionWidths', () => {
  const BAR = 480 * 4;

  test('counts the digits of the last bar and the widest beat', () => {
    const timing = extractTiming(makeSmf([]));
    expect(positionWidths(timing, BAR * 99 - 1)).toEqual({ bar: 2, beat: 1, timeSignature: 3 });
  });

  test('includes the bar reached exactly at the end', () => {
    const timing = extractTiming(makeSmf([]));
    expect(positionWidths(timing, BAR * 99)).toEqual({ bar: 3, beat: 1, timeSignature: 3 });
  });

  test('uses the widest time signature in the song', () => {
    const timing = extractTiming(
      makeSmf([
        { events: [timeSigMeta(4, 2), timeSigMeta(12, 3, BAR * 8), timeSigMeta(3, 2, BAR * 3)] },
      ]),
    );
    expect(positionWidths(timing, BAR * 20)).toEqual({ bar: 2, beat: 2, timeSignature: 4 });
  });

  test('returns null when bars are unavailable', () => {
    const timing = extractTiming(makeSmf([], 480, true));
    expect(positionWidths(timing, 1000)).toBeNull();
  });
});

describe('formatBarBeat / formatTickAsBarBeat', () => {
  test('formats as "bar:beat:tick"', () => {
    expect(formatBarBeat({ bar: 2, beat: 3, tickInBeat: 240 })).toBe('2:3:240');
  });

  test('formatTickAsBarBeat falls back to raw tick when SMPTE', () => {
    const timing = extractTiming(makeSmf([], 480, true));
    expect(formatTickAsBarBeat(1234, timing)).toBe('1234');
  });

  test('formatTickAsBarBeat uses bar:beat for TPQ', () => {
    const timing = extractTiming(makeSmf([{ events: [timeSigMeta(4, 2)] }]));
    expect(formatTickAsBarBeat(1920, timing)).toBe('2:1:0');
  });
});
