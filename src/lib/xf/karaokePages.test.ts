import { describe, expect, test } from 'bun:test';
import {
  buildKaraokePages,
  buildKaraokeRows,
  chooseMergedPairs,
  currentLineIndex,
  fitPageFontSize,
  karaokePortraitMetrics,
  lineAlignment,
  mergeSingleRowPages,
  pageRowWidths,
  pairedLineStatuses,
  resolveKaraokeDisplay,
  splitLongPages,
} from './karaokePages.ts';
import type { KaraokeDisplay, KaraokePage } from './karaokePages.ts';
import { parseKaraoke } from './lyrics.ts';
import type { ParsedKaraoke, LyricLine, LyricSyllable } from './lyrics.ts';
import type { RehearsalMessage } from './types.ts';

function line(tick: number, endTick: number | null): LyricLine {
  return { tick, endTick, syllables: [], closedBy: null };
}

function parsed(opts: {
  lines: LyricLine[];
  pages: { tick: number; endTick: number | null; lines: LyricLine[] }[];
}): ParsedKaraoke {
  return {
    header: null,
    tokens: [],
    syllables: [],
    lines: opts.lines,
    pages: opts.pages,
  };
}

describe('buildKaraokePages', () => {
  test('returns empty when no lines', () => {
    expect(buildKaraokePages(parsed({ lines: [], pages: [] }))).toEqual([]);
  });

  test('maps existing multi-page parsed data as-is', () => {
    const l1 = line(10, 50);
    const l2 = line(50, 90);
    const l3 = line(100, null);
    const result = buildKaraokePages(
      parsed({
        lines: [l1, l2, l3],
        pages: [
          { tick: 10, endTick: 90, lines: [l1, l2] },
          { tick: 100, endTick: null, lines: [l3] },
        ],
      }),
    );
    expect(result).toEqual([
      { startTick: 10, displayTick: 10, endTick: 100, sectionStart: false, lines: [l1, l2] },
      { startTick: 100, displayTick: 100, endTick: null, sectionStart: false, lines: [l3] },
    ]);
  });

  test('falls back to 4-line chunking when only one page', () => {
    const lines = [
      line(10, 20),
      line(20, 30),
      line(30, 40),
      line(40, 50),
      line(50, 60),
      line(60, null),
    ];
    const result = buildKaraokePages(
      parsed({
        lines,
        pages: [{ tick: 10, endTick: null, lines }],
      }),
    );
    expect(result).toEqual([
      {
        startTick: 10,
        displayTick: 10,
        endTick: 50,
        sectionStart: false,
        lines: [lines[0]!, lines[1]!, lines[2]!, lines[3]!],
      },
      {
        startTick: 50,
        displayTick: 50,
        endTick: null,
        sectionStart: false,
        lines: [lines[4]!, lines[5]!],
      },
    ]);
  });

  test('falls back to 4-line chunking when no page breaks', () => {
    const lines = [line(0, 10), line(10, 20), line(20, null)];
    const result = buildKaraokePages(parsed({ lines, pages: [] }));
    expect(result).toEqual([
      { startTick: 0, displayTick: 0, endTick: null, sectionStart: false, lines },
    ]);
  });
});

describe('buildKaraokePages section start', () => {
  const lyric = (tick: number, text: string) => ({ kind: 'lyric' as const, tick, text });
  const rehearsal = (tick: number): RehearsalMessage => ({
    kind: 'rehearsal',
    tick,
    letter: 'A',
    variation: 0,
  });
  const karaoke = parseKaraoke({
    header: null,
    events: [
      lyric(0, 'a1/'),
      lyric(480, 'a2<'),
      lyric(960, 'b1/'),
      lyric(1440, 'b2<'),
      lyric(1920, 'c1'),
    ],
  });

  test('marks the page that follows a section break', () => {
    const result = buildKaraokePages(karaoke, [rehearsal(900)]);
    expect(result.map((p) => p.sectionStart)).toEqual([false, true, false]);
  });

  test('ignores a section break inside a page', () => {
    const result = buildKaraokePages(karaoke, [rehearsal(1000)]);
    expect(result.map((p) => p.sectionStart)).toEqual([false, false, false]);
  });
});

function syl(tick: number, endTick: number | null): LyricSyllable {
  return { tick, endTick, runs: [], vocalPart: null };
}

function sungLine(...syllables: LyricSyllable[]): LyricLine {
  return { tick: syllables[0]!.tick, endTick: null, syllables, closedBy: null };
}

describe('buildKaraokePages display tick', () => {
  test('shows the next page when the last syllable of the previous page ends', () => {
    const a1 = sungLine(syl(0, 100));
    const b1 = sungLine(syl(100, 200), syl(200, 300));
    const a2 = sungLine(syl(1000, null));
    const result = buildKaraokePages(
      parsed({
        lines: [a1, b1, a2],
        pages: [
          { tick: 0, endTick: 1000, lines: [a1, b1] },
          { tick: 1000, endTick: null, lines: [a2] },
        ],
      }),
    );
    expect(result.map((p) => p.displayTick)).toEqual([0, 300]);
  });

  test('keeps the start tick when the previous page has no syllable end', () => {
    const a1 = sungLine(syl(0, null));
    const a2 = sungLine(syl(1000, null));
    const result = buildKaraokePages(
      parsed({
        lines: [a1, a2],
        pages: [
          { tick: 0, endTick: 1000, lines: [a1] },
          { tick: 1000, endTick: null, lines: [a2] },
        ],
      }),
    );
    expect(result.map((p) => p.displayTick)).toEqual([0, 1000]);
  });

  test('shows a non-lyric page at its start tick', () => {
    const a1 = sungLine(syl(0, 300));
    const interlude = sungLine({ ...syl(1000, null), vocalPart: 'nonLyric' });
    const result = buildKaraokePages(
      parsed({
        lines: [a1, interlude],
        pages: [
          { tick: 0, endTick: 1000, lines: [a1] },
          { tick: 1000, endTick: null, lines: [interlude] },
        ],
      }),
    );
    expect(result.map((p) => p.displayTick)).toEqual([0, 1000]);
  });
});

describe('resolveKaraokeDisplay', () => {
  const page = (displayTick: number, lines: LyricLine[]): KaraokePage => ({
    startTick: lines[0]!.tick,
    displayTick,
    endTick: null,
    sectionStart: false,
    lines,
  });
  const pages = [
    page(0, [sungLine(syl(0, 100)), sungLine(syl(100, 200)), sungLine(syl(200, 300))]),
    page(300, [sungLine(syl(400, 500)), sungLine(syl(500, 600)), sungLine(syl(600, null))]),
  ];

  test('follows the active line without preview', () => {
    expect(resolveKaraokeDisplay(pages, 150, 150)).toEqual({
      pageIdx: 0,
      lineIdx: 1,
      preview: false,
      hidden: false,
      lineEnded: false,
    });
  });

  test('previews the next page while the last line is sung and the lookahead reaches it', () => {
    expect(resolveKaraokeDisplay(pages, 250, 400)).toEqual({
      pageIdx: 0,
      lineIdx: 2,
      preview: true,
      hidden: false,
      lineEnded: false,
    });
  });

  test('does not preview before the lookahead reaches the next page', () => {
    expect(resolveKaraokeDisplay(pages, 250, 299).preview).toBe(false);
  });

  test('waits for the last line to start before previewing', () => {
    expect(resolveKaraokeDisplay(pages, 150, 400)).toEqual({
      pageIdx: 0,
      lineIdx: 1,
      preview: false,
      hidden: false,
      lineEnded: false,
    });
  });

  test('switches to the next page at its display tick before its first line starts', () => {
    expect(resolveKaraokeDisplay(pages, 300, 400)).toEqual({
      pageIdx: 1,
      lineIdx: 0,
      preview: false,
      hidden: false,
      lineEnded: false,
    });
  });

  test('holds the next page until the lookahead reaches its first line after a long gap', () => {
    const gap = [page(0, [sungLine(syl(0, 100))]), page(100, [sungLine(syl(1000, null))])];
    expect(resolveKaraokeDisplay(gap, 500, 600).pageIdx).toBe(0);
    expect(resolveKaraokeDisplay(gap, 899, 999).pageIdx).toBe(0);
    expect(resolveKaraokeDisplay(gap, 900, 1000).pageIdx).toBe(1);
  });

  test('does not preview a page held for its first line', () => {
    const gap = [page(0, [sungLine(syl(0, 100))]), page(100, [sungLine(syl(1000, null))])];
    expect(resolveKaraokeDisplay(gap, 350, 950)).toEqual({
      pageIdx: 0,
      lineIdx: 0,
      preview: false,
      hidden: false,
      lineEnded: false,
    });
  });

  test('shows the whole next page at once after the last line has ended', () => {
    const gap = [page(0, [sungLine(syl(0, 100))]), page(100, [sungLine(syl(1000, null))])];
    expect(resolveKaraokeDisplay(gap, 800, 900)).toEqual({
      pageIdx: 0,
      lineIdx: 0,
      preview: false,
      hidden: false,
      lineEnded: true,
    });
  });

  test('never previews on the last page', () => {
    expect(resolveKaraokeDisplay(pages, 1250, 5000).preview).toBe(false);
  });

  test('does not preview a single-line page before its line starts', () => {
    const single = [
      page(0, [sungLine(syl(0, 100))]),
      page(100, [sungLine(syl(500, 600))]),
      page(600, [sungLine(syl(1000, 1100)), sungLine(syl(1100, null))]),
    ];
    expect(resolveKaraokeDisplay(single, 200, 700).preview).toBe(false);
    expect(resolveKaraokeDisplay(single, 500, 900)).toEqual({
      pageIdx: 1,
      lineIdx: 0,
      preview: true,
      hidden: false,
      lineEnded: false,
    });
  });

  test('switches from a non-lyric page to the next page when the preview would start', () => {
    const nonLyric = [
      page(0, [sungLine({ ...syl(0, 500), vocalPart: 'nonLyric' })]),
      page(1000, [sungLine(syl(1000, 1100)), sungLine(syl(1100, null))]),
    ];
    expect(resolveKaraokeDisplay(nonLyric, 500, 999).preview).toBe(false);
    expect(resolveKaraokeDisplay(nonLyric, 500, 1000)).toEqual({
      pageIdx: 1,
      lineIdx: 0,
      preview: false,
      hidden: false,
      lineEnded: false,
    });
  });

  test('hides a leading non-lyric page until it starts', () => {
    const nonLyric = [
      page(480, [sungLine({ ...syl(480, 500), vocalPart: 'nonLyric' })]),
      page(1000, [sungLine(syl(1000, 1100))]),
    ];
    expect(resolveKaraokeDisplay(nonLyric, 479, 479).hidden).toBe(true);
    expect(resolveKaraokeDisplay(nonLyric, 480, 480).hidden).toBe(false);
  });

  test('shows a leading lyric page once the lookahead reaches it', () => {
    const lyric = [page(480, [sungLine(syl(480, 500))])];
    expect(resolveKaraokeDisplay(lyric, 0, 479).hidden).toBe(true);
    expect(resolveKaraokeDisplay(lyric, 0, 480).hidden).toBe(false);
  });

  describe('lineEnded', () => {
    const endedAt = (first: LyricLine, tick: number) =>
      resolveKaraokeDisplay([page(0, [first, sungLine(syl(1000, null))])], tick, tick).lineEnded;

    test('ends a sung line when its wipe finishes after the line break', () => {
      const first = { ...sungLine(syl(0, 100)), endTick: 80 };
      expect(endedAt(first, 99)).toBe(false);
      expect(endedAt(first, 100)).toBe(true);
    });

    test('ends a sung line when its wipe finishes before a later line break', () => {
      const first = { ...sungLine(syl(0, 100)), endTick: 900 };
      expect(endedAt(first, 99)).toBe(false);
      expect(endedAt(first, 100)).toBe(true);
    });

    test('uses the line break when the wipe end is unknown', () => {
      const first = { ...sungLine(syl(0, null)), endTick: 200 };
      expect(endedAt(first, 199)).toBe(false);
      expect(endedAt(first, 200)).toBe(true);
    });

    test('ends a speech line at its line end', () => {
      const first = { ...sungLine({ ...syl(0, 1000), vocalPart: 'speech' }), endTick: 200 };
      expect(endedAt(first, 200)).toBe(true);
    });

    test('keeps a non-lyric line until the next line starts', () => {
      const first = { ...sungLine({ ...syl(0, 100), vocalPart: 'nonLyric' }), endTick: 100 };
      expect(endedAt(first, 999)).toBe(false);
    });

    test('keeps a line without an end', () => {
      expect(endedAt(sungLine(syl(0, null)), 999)).toBe(false);
    });

    test('keeps a finished line when the next line follows within the lookahead', () => {
      const pages = [page(0, [sungLine(syl(0, 200)), sungLine(syl(1000, null))])];
      expect(resolveKaraokeDisplay(pages, 300, 1100).lineEnded).toBe(false);
      expect(resolveKaraokeDisplay(pages, 300, 1000).lineEnded).toBe(true);
    });

    test('keeps the last line when the next page follows within the lookahead', () => {
      const pages = [page(0, [sungLine(syl(0, 200))]), page(250, [sungLine(syl(250, null))])];
      expect(resolveKaraokeDisplay(pages, 200, 300).lineEnded).toBe(false);
    });

    test('ends the last line of the song', () => {
      const pages = [page(0, [sungLine(syl(0, 200))])];
      expect(resolveKaraokeDisplay(pages, 200, 1200).lineEnded).toBe(true);
    });
  });
});

describe('currentLineIndex', () => {
  const display = (d: Partial<KaraokeDisplay>): KaraokeDisplay => ({
    pageIdx: 0,
    lineIdx: 0,
    preview: false,
    hidden: false,
    lineEnded: false,
    ...d,
  });

  test('returns the wiping line while it has not ended', () => {
    expect(currentLineIndex(display({ lineIdx: 1 }), 3)).toBe(1);
  });

  test('returns the next line after the current line ended', () => {
    expect(currentLineIndex(display({ lineIdx: 0, lineEnded: true }), 3)).toBe(1);
  });

  test('returns null after the last line of the page ended', () => {
    expect(currentLineIndex(display({ lineIdx: 2, lineEnded: true }), 3)).toBeNull();
  });

  test('returns null while the page is hidden', () => {
    expect(currentLineIndex(display({ hidden: true }), 3)).toBeNull();
  });
});

describe('karaokePortraitMetrics', () => {
  test('uses the width-based maximum when the height is enough', () => {
    const m = karaokePortraitMetrics(400, 800, true);
    expect(m.fontMax).toBeCloseTo(32);
    expect(m.fontMin).toBeCloseTo(20.8);
    expect(m.laneHeight).toBeCloseTo(140);
    expect(m.laneGap).toBeCloseTo(24);
    expect(m.rowSlot).toBeCloseTo(70.4);
    expect(m.stageHeight).toBeCloseTo(800);
  });

  test('lowers the maximum font size to fit the height', () => {
    const m = karaokePortraitMetrics(400, 340, true);
    expect(m.fontMax).toBeCloseTo((340 - 140 - 24) / 6.6);
    expect(m.laneHeight).toBeCloseTo(140);
    expect(m.stageHeight).toBeCloseTo(340);
  });

  test('shrinks the lane after the font size reaches the minimum', () => {
    const m = karaokePortraitMetrics(400, 300, true);
    expect(m.fontMax).toBeCloseTo(20.8);
    expect(m.laneHeight).toBeCloseTo(300 - 24 - 137.28);
    expect(m.stageHeight).toBeCloseTo(300);
  });

  test('fits while the minimum layout fits the available height', () => {
    expect(karaokePortraitMetrics(400, 800, true).fits).toBe(true);
    expect(karaokePortraitMetrics(400, 300, true).fits).toBe(true);
    expect(karaokePortraitMetrics(400, 200, true).fits).toBe(false);
  });

  test('grows the stage past the available height when even the minimum does not fit', () => {
    const m = karaokePortraitMetrics(400, 200, true);
    expect(m.fontMax).toBeCloseTo(20.8);
    expect(m.laneHeight).toBeCloseTo(68);
    expect(m.stageHeight).toBeCloseTo(68 + 24 + 137.28);
  });

  test('gives all the height to the lyrics without a lane', () => {
    const m = karaokePortraitMetrics(400, 300, false);
    expect(m.fontMax).toBeCloseTo(32);
    expect(m.laneHeight).toBe(0);
    expect(m.laneGap).toBe(0);
    expect(m.stageHeight).toBeCloseTo(300);
  });
});

describe('pageRowWidths', () => {
  test('adds the gap between paired lines', () => {
    const a = line(0, 480);
    const b = line(480, 960);
    const c = line(960, 1440);
    const widths = new Map([
      [a, 100],
      [b, 50],
      [c, 80],
    ]);
    expect(pageRowWidths([a, b, c], [true, false, false], widths, 10)).toEqual([160, 80]);
  });

  test('counts a line without a measured width as 0', () => {
    expect(pageRowWidths([line(0, 480)], [false], new Map(), 10)).toEqual([0]);
  });
});

describe('fitPageFontSize', () => {
  test('stops at the maximum', () => {
    expect(fitPageFontSize([100], 32, 300, 20, 32)).toBe(32);
  });

  test('fits the widest row', () => {
    expect(fitPageFontSize([200, 400], 32, 300, 20, 32)).toBe(24);
  });

  test('stops at the minimum', () => {
    expect(fitPageFontSize([1000], 32, 300, 20, 32)).toBe(20);
  });

  test('uses the maximum for an empty page', () => {
    expect(fitPageFontSize([], 32, 300, 20, 32)).toBe(32);
    expect(fitPageFontSize([0], 32, 300, 20, 32)).toBe(32);
  });
});

describe('mergeSingleRowPages', () => {
  const page = (...lines: LyricLine[]): KaraokePage => ({
    startTick: lines[0]!.tick,
    displayTick: lines[0]!.tick,
    endTick: lines.at(-1)!.syllables.at(-1)!.endTick,
    sectionStart: false,
    lines,
  });
  const sectionPage = (...lines: LyricLine[]): KaraokePage => ({
    ...page(...lines),
    sectionStart: true,
  });
  const nonLyricLine = (tick: number, endTick: number): LyricLine => ({
    ...sungLine(syl(tick, endTick)),
    syllables: [{ ...syl(tick, endTick), vocalPart: 'nonLyric' }],
  });

  test('appends a single-row page to the previous page', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = page(sungLine(syl(300, 400)), sungLine(syl(400, 500)));
    const result = mergeSingleRowPages(
      [a, b],
      [
        [false, false],
        [true, false],
      ],
    );
    expect(result).toEqual({
      pages: [
        {
          startTick: a.startTick,
          displayTick: a.displayTick,
          endTick: b.endTick,
          sectionStart: false,
          lines: [...a.lines, ...b.lines],
        },
      ],
      pairs: [[false, false, true, false]],
    });
  });

  test('keeps pages with more than one row', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = page(sungLine(syl(300, 400)), sungLine(syl(400, 500)));
    const pairs = [
      [false, false],
      [false, false],
    ];
    expect(mergeSingleRowPages([a, b], pairs)).toEqual({ pages: [a, b], pairs });
  });

  test('keeps a single-row first page', () => {
    const a = page(sungLine(syl(0, 100)));
    expect(mergeSingleRowPages([a], [[false]])).toEqual({ pages: [a], pairs: [[false]] });
  });

  test('does not merge a non-lyric page', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = page(nonLyricLine(300, 400));
    const pairs = [[false, false], [false]];
    expect(mergeSingleRowPages([a, b], pairs)).toEqual({ pages: [a, b], pairs });
  });

  test('does not merge into a non-lyric page', () => {
    const a = page(nonLyricLine(0, 100), nonLyricLine(100, 200));
    const b = page(sungLine(syl(300, 400)));
    const pairs = [[false, false], [false]];
    expect(mergeSingleRowPages([a, b], pairs)).toEqual({ pages: [a, b], pairs });
  });

  test('merges a page mixing lyrics and non-lyric syllables', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const mixed = sungLine(syl(300, 400), { ...syl(400, 500), vocalPart: 'nonLyric' });
    const b = page(mixed);
    const result = mergeSingleRowPages([a, b], [[false, false], [false]]);
    expect(result.pages.map((p) => p.lines)).toEqual([[...a.lines, mixed]]);
  });

  test('keeps merging consecutive single-row pages into the same page', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = page(sungLine(syl(300, 400)));
    const c = page(sungLine(syl(500, 600)));
    const d = page(sungLine(syl(700, 800)), sungLine(syl(800, 900)));
    const result = mergeSingleRowPages(
      [a, b, c, d],
      [[false, false], [false], [false], [false, false]],
    );
    expect(result.pages.map((p) => p.lines)).toEqual([
      [...a.lines, ...b.lines, ...c.lines],
      d.lines,
    ]);
    expect(result.pages[0]!.endTick).toBe(c.endTick);
    expect(result.pairs).toEqual([
      [false, false, false, false],
      [false, false],
    ]);
  });

  test('prepends a single-row page that starts a section to the next page', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = sectionPage(sungLine(syl(300, 400)));
    const c = page(sungLine(syl(500, 600)), sungLine(syl(600, 700)));
    const result = mergeSingleRowPages([a, b, c], [[false, false], [false], [true, false]]);
    expect(result).toEqual({
      pages: [
        a,
        {
          startTick: b.startTick,
          displayTick: b.displayTick,
          endTick: c.endTick,
          sectionStart: true,
          lines: [...b.lines, ...c.lines],
        },
      ],
      pairs: [
        [false, false],
        [false, true, false],
      ],
    });
  });

  test('prepends a single-row first page to the next page', () => {
    const a = page(sungLine(syl(0, 100)));
    const b = page(sungLine(syl(300, 400)), sungLine(syl(400, 500)));
    const result = mergeSingleRowPages([a, b], [[false], [false, false]]);
    expect(result.pages.map((p) => p.lines)).toEqual([[...a.lines, ...b.lines]]);
  });

  test('prepends a single-row page after a non-lyric page to the next page', () => {
    const a = page(nonLyricLine(0, 100));
    const b = page(sungLine(syl(300, 400)));
    const c = page(sungLine(syl(500, 600)), sungLine(syl(600, 700)));
    const result = mergeSingleRowPages([a, b, c], [[false], [false], [false, false]]);
    expect(result.pages.map((p) => p.lines)).toEqual([a.lines, [...b.lines, ...c.lines]]);
  });

  test('prefers the previous page when both neighbors are in the same section', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = page(sungLine(syl(300, 400)));
    const c = page(sungLine(syl(500, 600)), sungLine(syl(600, 700)));
    const result = mergeSingleRowPages([a, b, c], [[false, false], [false], [false, false]]);
    expect(result.pages.map((p) => p.lines)).toEqual([[...a.lines, ...b.lines], c.lines]);
  });

  test('merges across a section into the previous page when both neighbors are in other sections', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = sectionPage(sungLine(syl(300, 400)));
    const c = sectionPage(sungLine(syl(500, 600)), sungLine(syl(600, 700)));
    const result = mergeSingleRowPages([a, b, c], [[false, false], [false], [false, false]]);
    expect(result.pages.map((p) => p.lines)).toEqual([[...a.lines, ...b.lines], c.lines]);
  });

  test('merges across a section into the next page when the previous page is unavailable', () => {
    const a = page(nonLyricLine(0, 100));
    const b = page(sungLine(syl(300, 400)));
    const c = sectionPage(sungLine(syl(500, 600)), sungLine(syl(600, 700)));
    const result = mergeSingleRowPages([a, b, c], [[false], [false], [false, false]]);
    expect(result.pages.map((p) => p.lines)).toEqual([a.lines, [...b.lines, ...c.lines]]);
  });

  test('joins consecutive single-row pages that start a section', () => {
    const a = page(sungLine(syl(0, 100)), sungLine(syl(100, 200)));
    const b = sectionPage(sungLine(syl(300, 400)));
    const c = page(sungLine(syl(500, 600)));
    const d = page(sungLine(syl(700, 800)), sungLine(syl(800, 900)));
    const result = mergeSingleRowPages(
      [a, b, c, d],
      [[false, false], [false], [false], [false, false]],
    );
    expect(result.pages.map((p) => p.lines)).toEqual([a.lines, [...b.lines, ...c.lines], d.lines]);
  });
});

describe('splitLongPages', () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, i) => sungLine(syl(i * 100, i * 100 + 50)));
  const page = (pageLines: LyricLine[], sectionStart = false): KaraokePage => ({
    startTick: pageLines[0]!.tick,
    displayTick: pageLines[0]!.tick,
    endTick: 1000,
    sectionStart,
    lines: pageLines,
  });
  const unpaired = (count: number) => Array.from({ length: count }, () => false);

  test('keeps pages with up to three rows', () => {
    const pages = [page(lines(3))];
    const pairs = [unpaired(3)];
    expect(splitLongPages(pages, pairs)).toEqual({ pages, pairs });
  });

  test('splits four rows into two pages of two rows', () => {
    const l = lines(4);
    expect(splitLongPages([page(l, true)], [unpaired(4)])).toEqual({
      pages: [
        { startTick: 0, displayTick: 0, endTick: 200, sectionStart: true, lines: [l[0]!, l[1]!] },
        {
          startTick: 200,
          displayTick: 150,
          endTick: 1000,
          sectionStart: false,
          lines: [l[2]!, l[3]!],
        },
      ],
      pairs: [unpaired(2), unpaired(2)],
    });
  });

  test('puts the pages with more rows first', () => {
    const rowCounts = (count: number) =>
      splitLongPages([page(lines(count))], [unpaired(count)]).pages.map((p) => p.lines.length);
    expect(rowCounts(5)).toEqual([3, 2]);
    expect(rowCounts(6)).toEqual([3, 3]);
    expect(rowCounts(7)).toEqual([3, 2, 2]);
  });

  test('counts rows after merging and keeps merged lines on the same page', () => {
    const l = lines(5);
    const result = splitLongPages([page(l)], [[true, false, false, false, false]]);
    expect(result.pages.map((p) => p.lines)).toEqual([
      [l[0]!, l[1]!, l[2]!],
      [l[3]!, l[4]!],
    ]);
    expect(result.pairs).toEqual([[true, false, false], unpaired(2)]);
  });

  test('splits only the long pages', () => {
    const short = page(lines(2));
    const long = page(lines(4));
    const result = splitLongPages([short, long], [unpaired(2), unpaired(4)]);
    expect(result.pages.map((p) => p.lines.length)).toEqual([2, 2, 2]);
    expect(result.pages[0]).toBe(short);
  });
});

describe('lineAlignment', () => {
  const layout = (count: number) =>
    Array.from({ length: count }, (_, i) => lineAlignment(i, count));

  test('centers a single line', () => {
    expect(layout(1)).toEqual(['center']);
  });

  test('alternates left and right on even line counts', () => {
    expect(layout(2)).toEqual(['left', 'right']);
    expect(layout(4)).toEqual(['left', 'right', 'left', 'right']);
  });

  test('centers the last line on odd line counts', () => {
    expect(layout(3)).toEqual(['left', 'right', 'center']);
    expect(layout(5)).toEqual(['left', 'right', 'left', 'right', 'center']);
  });
});

describe('chooseMergedPairs', () => {
  test('merges the narrowest adjacent pair first', () => {
    expect(chooseMergedPairs([100, 30, 30, 100], 5, 200)).toEqual([false, true, false, false]);
  });

  test('keeps merging remaining pairs that do not share a line', () => {
    expect(chooseMergedPairs([10, 10, 50, 50], 0, 100)).toEqual([true, false, true, false]);
  });

  test('prefers the upper pair on equal widths', () => {
    expect(chooseMergedPairs([30, 30, 30], 0, 100)).toEqual([true, false, false]);
  });

  test('skips pairs wider than the available width', () => {
    expect(chooseMergedPairs([60, 60], 5, 100)).toEqual([false, false]);
  });
});

describe('buildKaraokeRows', () => {
  test('keeps alternating lines when nothing is merged', () => {
    expect(buildKaraokeRows([false, false, false])).toEqual([
      { lineIndices: [0], alignment: 'left' },
      { lineIndices: [1], alignment: 'right' },
      { lineIndices: [2], alignment: 'center' },
    ]);
  });

  test('aligns rows by their position after merging', () => {
    expect(buildKaraokeRows([false, true, false, false])).toEqual([
      { lineIndices: [0], alignment: 'left' },
      { lineIndices: [1, 2], alignment: 'right' },
      { lineIndices: [3], alignment: 'center' },
    ]);
    expect(buildKaraokeRows([true, false, true, false])).toEqual([
      { lineIndices: [0, 1], alignment: 'left' },
      { lineIndices: [2, 3], alignment: 'right' },
    ]);
  });
});

describe('pairedLineStatuses', () => {
  test('keeps the right line bright while the left line is being sung', () => {
    expect(pairedLineStatuses('active', 'upcoming')).toEqual(['active', 'waiting']);
  });

  test('shows the left line fully wiped once the right line starts', () => {
    expect(pairedLineStatuses('past', 'active')).toEqual(['sung', 'active']);
  });

  test('dims both lines of a row that has not started', () => {
    expect(pairedLineStatuses('upcoming', 'upcoming')).toEqual(['upcoming', 'upcoming']);
  });
});
