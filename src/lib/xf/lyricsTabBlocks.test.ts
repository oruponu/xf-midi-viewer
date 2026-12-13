import { describe, expect, test } from 'bun:test';
import type { LyricToken } from './lyrics.ts';
import { buildLyricsTabBlocks } from './lyricsTabBlocks.ts';
import type { LyricsTabBlock } from './lyricsTabBlocks.ts';
import type { VocalPart } from './types.ts';

const syl = (text: string): LyricToken => ({
  kind: 'syllable',
  tick: 0,
  runs: [{ kind: 'text', text }],
});
const br = (): LyricToken => ({ kind: 'lineBreak', tick: 0, source: 'controlChar' });
const page = (): LyricToken => ({ kind: 'pageBreak', tick: 0, source: 'controlChar' });
const sub = (): LyricToken => ({ kind: 'subBreak', tick: 0 });
const part = (p: VocalPart): LyricToken => ({ kind: 'vocalPart', tick: 0, part: p });

function build(
  tokens: LyricToken[],
  replace: Set<number> = new Set(),
  before: Set<number> = new Set(),
): LyricsTabBlock[] {
  return buildLyricsTabBlocks(tokens, replace, before);
}

type Summary = '-' | [VocalPart | null, string[]];

function summarize(blocks: LyricsTabBlock[]): Summary[] {
  return blocks.map((block) =>
    block.kind === 'divider'
      ? '-'
      : [
          block.part,
          block.lines.map((line) =>
            line.items
              .map((item) =>
                item.kind === 'subBreak'
                  ? '%'
                  : item.runs.map((run) => (run.kind === 'text' ? run.text : run.base)).join(''),
              )
              .join(''),
          ),
        ],
  );
}

function lineRanges(blocks: LyricsTabBlock[]): [number, number][] {
  return blocks.flatMap((block) =>
    block.kind === 'divider'
      ? []
      : block.lines.map((line): [number, number] => [line.firstSyllable, line.lastSyllable]),
  );
}

describe('buildLyricsTabBlocks', () => {
  test('splits lines at line and page breaks', () => {
    const tokens = [syl('あ'), syl('い'), br(), syl('う'), page(), syl('え')];
    expect(summarize(build(tokens))).toEqual([[null, ['あい', 'う', 'え']]]);
  });

  test('skips leading, repeated and trailing breaks', () => {
    const tokens = [br(), syl('あ'), br(), page(), syl('い'), br()];
    expect(summarize(build(tokens))).toEqual([[null, ['あ', 'い']]]);
  });

  test('keeps sub breaks inside the line', () => {
    const tokens = [syl('あ'), sub(), syl('い')];
    expect(summarize(build(tokens))).toEqual([[null, ['あ%い']]]);
  });

  test('numbers syllables across lines and blocks', () => {
    const tokens = [part('male'), syl('あ'), syl('い'), br(), syl('う'), part('female'), syl('え')];
    expect(lineRanges(build(tokens))).toEqual([
      [0, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  test('starts a new block with a badge when the part changes mid-line', () => {
    const tokens = [part('mixed'), syl('ほ'), syl('し'), part('male'), syl('ひ'), br(), syl('か')];
    expect(summarize(build(tokens))).toEqual([
      ['mixed', ['ほし']],
      ['male', ['ひ', 'か']],
    ]);
  });

  test('replaces the chosen break with a divider', () => {
    const tokens = [syl('あ'), br(), syl('い')];
    expect(summarize(build(tokens, new Set([1])))).toEqual([[null, ['あ']], '-', [null, ['い']]]);
  });

  test('inserts a divider before the given token', () => {
    const tokens = [syl('あ'), syl('い'), syl('う')];
    expect(summarize(build(tokens, new Set(), new Set([2])))).toEqual([
      [null, ['あい']],
      '-',
      [null, ['う']],
    ]);
  });

  test('does not repeat the badge after a divider within the same part', () => {
    const tokens = [part('female'), syl('あ'), br(), syl('い')];
    expect(summarize(build(tokens, new Set([2])))).toEqual([
      ['female', ['あ']],
      '-',
      [null, ['い']],
    ]);
  });

  test('shows the badge again when the part returns after another part', () => {
    const tokens = [part('male'), syl('あ'), part('female'), syl('い'), part('male'), syl('う')];
    expect(summarize(build(tokens)).map((b) => b[0])).toEqual(['male', 'female', 'male']);
  });
});
