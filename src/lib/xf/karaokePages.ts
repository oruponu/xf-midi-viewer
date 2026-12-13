import { computeKaraokeSectionBreaks } from './lyricSections.ts';
import type { LyricLine, LyricToken, ParsedKaraoke } from './lyrics.ts';
import type { RehearsalMessage } from './types.ts';

export interface KaraokePage {
  startTick: number;
  displayTick: number;
  endTick: number | null;
  sectionStart: boolean;
  lines: LyricLine[];
}

export interface KaraokeDisplay {
  pageIdx: number;
  lineIdx: number;
  preview: boolean;
  hidden: boolean;
  lineEnded: boolean;
}

const FALLBACK_LINES_PER_PAGE = 4;

export function buildKaraokePages(
  parsed: ParsedKaraoke,
  rehearsals: readonly RehearsalMessage[] = [],
): KaraokePage[] {
  if (parsed.lines.length === 0) return [];

  const pages: Omit<KaraokePage, 'displayTick' | 'sectionStart'>[] = [];
  if (parsed.pages.length >= 2) {
    parsed.pages.forEach((page, i) => {
      pages.push({
        startTick: page.tick,
        endTick: parsed.pages[i + 1]?.tick ?? null,
        lines: page.lines,
      });
    });
  } else {
    for (let i = 0; i < parsed.lines.length; i += FALLBACK_LINES_PER_PAGE) {
      const chunk = parsed.lines.slice(i, i + FALLBACK_LINES_PER_PAGE);
      pages.push({
        startTick: chunk[0]!.tick,
        endTick: parsed.lines[i + FALLBACK_LINES_PER_PAGE]?.tick ?? null,
        lines: chunk,
      });
    }
  }

  const sectionStarts = sectionStartSyllables(parsed.tokens, rehearsals);
  let syllableIdx = 0;
  return pages.map((page, i) => {
    const sectionStart = sectionStarts.has(syllableIdx);
    syllableIdx += page.lines.reduce((sum, line) => sum + line.syllables.length, 0);
    return {
      ...page,
      displayTick: displayTickAfter(pages[i - 1]?.lines ?? [], page),
      sectionStart,
    };
  });
}

function displayTickAfter(
  prevLines: readonly LyricLine[],
  page: Pick<KaraokePage, 'startTick' | 'lines'>,
): number {
  const { startTick } = page;
  if (isNonLyricPage(page)) return startTick;
  const wipeEnd = prevLines.at(-1)?.syllables.at(-1)?.endTick ?? null;
  return wipeEnd === null ? startTick : Math.min(wipeEnd, startTick);
}

function sectionStartSyllables(
  tokens: readonly LyricToken[],
  rehearsals: readonly RehearsalMessage[],
): Set<number> {
  const { replaceWithDivider, dividerBefore } = computeKaraokeSectionBreaks(tokens, rehearsals);
  const starts = new Set<number>();
  let syllableIdx = 0;
  tokens.forEach((token, i) => {
    if (replaceWithDivider.has(i) || dividerBefore.has(i)) starts.add(syllableIdx);
    if (token.kind === 'syllable') syllableIdx += 1;
  });
  return starts;
}

export function resolveKaraokeDisplay(
  pages: KaraokePage[],
  tick: number,
  lookaheadTick: number,
): KaraokeDisplay {
  const lead = lookaheadTick - tick;
  let lo = 0;
  let hi = pages.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (revealTick(pages, mid, lead) <= tick) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) {
    return { pageIdx: 0, lineIdx: 0, preview: false, hidden: true, lineEnded: false };
  }
  const pageIdx = lo - 1;
  const page = pages[pageIdx]!;
  const lineIdx = findActiveLineIndex(page.lines, tick);

  const next = pages[pageIdx + 1];
  const nextRevealTick = next === undefined ? null : revealTick(pages, pageIdx + 1, lead);
  const endTick = lineEndTick(page.lines[lineIdx]!);
  const nextTick = page.lines[lineIdx + 1]?.tick ?? nextRevealTick;
  const lineEnded =
    endTick !== null && endTick <= tick && (nextTick === null || nextTick - endTick > lead);

  const lastLine = page.lines.at(-1)!;
  const preview =
    next !== undefined &&
    nextRevealTick === next.displayTick &&
    lineIdx === page.lines.length - 1 &&
    lastLine.tick <= tick &&
    !lineEnded &&
    next.displayTick <= lookaheadTick;

  if (preview && isNonLyricPage(page)) {
    return { pageIdx: pageIdx + 1, lineIdx: 0, preview: false, hidden: false, lineEnded: false };
  }
  return { pageIdx, lineIdx, preview, hidden: false, lineEnded };
}

export function currentLineIndex(display: KaraokeDisplay, lineCount: number): number | null {
  if (display.hidden) return null;
  if (!display.lineEnded) return display.lineIdx;
  const next = display.lineIdx + 1;
  return next < lineCount ? next : null;
}

function revealTick(pages: readonly KaraokePage[], index: number, lead: number): number {
  const page = pages[index]!;
  if (isNonLyricPage(page)) return page.displayTick;
  const leadIn = page.startTick - lead;
  return index === 0 ? leadIn : Math.max(page.displayTick, leadIn);
}

function lineEndTick(line: LyricLine): number | null {
  if (line.syllables.every((syl) => syl.vocalPart === 'nonLyric')) return null;
  const last = line.syllables.at(-1)!;
  const wipeEnd = last.vocalPart === 'speech' ? null : last.endTick;
  return wipeEnd ?? line.endTick;
}

export type LineAlignment = 'left' | 'right' | 'center';

export function lineAlignment(index: number, lineCount: number): LineAlignment {
  if (lineCount % 2 === 1 && index === lineCount - 1) return 'center';
  return index % 2 === 0 ? 'left' : 'right';
}

export interface KaraokeRow {
  lineIndices: [number] | [number, number];
  alignment: LineAlignment;
}

export type LineStatus = 'past' | 'sung' | 'active' | 'waiting' | 'upcoming';

export function pairedLineStatuses(left: LineStatus, right: LineStatus): [LineStatus, LineStatus] {
  return [
    left === 'past' ? 'sung' : left,
    right === 'upcoming' && left !== 'upcoming' ? 'waiting' : right,
  ];
}

export function chooseMergedPairs(
  lineWidths: readonly number[],
  gapWidth: number,
  availableWidth: number,
): boolean[] {
  const candidates = lineWidths
    .slice(0, -1)
    .map((width, i) => ({ index: i, width: width + gapWidth + lineWidths[i + 1]! }))
    .filter((pair) => pair.width <= availableWidth)
    .sort((a, b) => a.width - b.width || a.index - b.index);

  const merged = lineWidths.map(() => false);
  const used = new Set<number>();
  for (const { index } of candidates) {
    if (used.has(index) || used.has(index + 1)) continue;
    merged[index] = true;
    used.add(index);
    used.add(index + 1);
  }
  return merged;
}

export function buildKaraokeRows(merged: readonly boolean[]): KaraokeRow[] {
  const groups: KaraokeRow['lineIndices'][] = [];
  for (let i = 0; i < merged.length; i += 1) {
    if (merged[i] && i + 1 < merged.length) {
      groups.push([i, i + 1]);
      i += 1;
    } else {
      groups.push([i]);
    }
  }
  return groups.map((lineIndices, i) => ({
    lineIndices,
    alignment: lineAlignment(i, groups.length),
  }));
}

export function mergeSingleRowPages(
  pages: readonly KaraokePage[],
  pairs: readonly (readonly boolean[])[],
): { pages: KaraokePage[]; pairs: boolean[][] } {
  const pagePairs = pages.map((page, i) => pairs[i] ?? page.lines.map(() => false));
  const canJoin = (i: number) => {
    const page = pages[i];
    return page !== undefined && !isNonLyricPage(page);
  };
  const joinsPrev = pages.map(() => false);
  pages.forEach((page, i) => {
    if (buildKaraokeRows(pagePairs[i]!).length !== 1 || !canJoin(i)) return;
    if (canJoin(i - 1) && !page.sectionStart) joinsPrev[i] = true;
    else if (canJoin(i + 1) && !pages[i + 1]!.sectionStart) joinsPrev[i + 1] = true;
    else if (canJoin(i - 1)) joinsPrev[i] = true;
    else if (canJoin(i + 1)) joinsPrev[i + 1] = true;
  });

  const mergedPages: KaraokePage[] = [];
  const mergedPairs: boolean[][] = [];
  pages.forEach((page, i) => {
    const prev = mergedPages.at(-1);
    if (joinsPrev[i] && prev !== undefined) {
      mergedPages[mergedPages.length - 1] = {
        ...prev,
        endTick: page.endTick,
        lines: [...prev.lines, ...page.lines],
      };
      mergedPairs[mergedPairs.length - 1] = [...mergedPairs.at(-1)!, ...pagePairs[i]!];
      return;
    }
    mergedPages.push(page);
    mergedPairs.push([...pagePairs[i]!]);
  });
  return { pages: mergedPages, pairs: mergedPairs };
}

const MAX_ROWS_PER_PAGE = 3;

export function splitLongPages(
  pages: readonly KaraokePage[],
  pairs: readonly (readonly boolean[])[],
): { pages: KaraokePage[]; pairs: boolean[][] } {
  const splitPages: KaraokePage[] = [];
  const splitPairs: boolean[][] = [];
  pages.forEach((page, i) => {
    const pagePairs = pairs[i] ?? page.lines.map(() => false);
    const rows = buildKaraokeRows(pagePairs);
    if (rows.length <= MAX_ROWS_PER_PAGE) {
      splitPages.push(page);
      splitPairs.push([...pagePairs]);
      return;
    }

    const pageCount = Math.ceil(rows.length / MAX_ROWS_PER_PAGE);
    const lineStarts: number[] = [];
    let rowIdx = 0;
    for (let p = 0; p < pageCount; p += 1) {
      lineStarts.push(rows[rowIdx]!.lineIndices[0]);
      rowIdx += Math.floor(rows.length / pageCount) + (p < rows.length % pageCount ? 1 : 0);
    }
    lineStarts.forEach((start, p) => {
      const end = lineStarts[p + 1] ?? page.lines.length;
      const lines = page.lines.slice(start, end);
      const next = page.lines[end];
      splitPages.push(
        p === 0
          ? { ...page, endTick: next!.tick, lines }
          : {
              startTick: lines[0]!.tick,
              displayTick: displayTickAfter(page.lines.slice(0, start), {
                startTick: lines[0]!.tick,
                lines,
              }),
              endTick: next?.tick ?? page.endTick,
              sectionStart: false,
              lines,
            },
      );
      splitPairs.push(pagePairs.slice(start, end));
    });
  });
  return { pages: splitPages, pairs: splitPairs };
}

const FONT_MAX_RATIO = 0.08;
const FONT_MIN_RATIO = 0.052;
const LANE_RATIO = 0.35;
const LANE_MIN_RATIO = 0.17;
const LANE_GAP_RATIO = 0.06;
const ROW_SLOT_EM = 2.2;
const FIT_TOLERANCE_PX = 0.5;

export interface KaraokePortraitMetrics {
  fontMax: number;
  fontMin: number;
  laneHeight: number;
  laneGap: number;
  rowSlot: number;
  stageHeight: number;
  fits: boolean;
}

export function karaokePortraitMetrics(
  width: number,
  availableHeight: number,
  hasLane: boolean,
): KaraokePortraitMetrics {
  const fontMin = width * FONT_MIN_RATIO;
  const laneGap = hasLane ? width * LANE_GAP_RATIO : 0;
  let laneHeight = hasLane ? width * LANE_RATIO : 0;
  const rowsEm = MAX_ROWS_PER_PAGE * ROW_SLOT_EM;
  let fontMax = Math.min(width * FONT_MAX_RATIO, (availableHeight - laneHeight - laneGap) / rowsEm);
  if (fontMax < fontMin) {
    fontMax = fontMin;
    if (hasLane) {
      laneHeight = Math.min(
        width * LANE_RATIO,
        Math.max(width * LANE_MIN_RATIO, availableHeight - laneGap - rowsEm * fontMin),
      );
    }
  }
  const rowSlot = fontMax * ROW_SLOT_EM;
  const contentHeight = laneHeight + laneGap + MAX_ROWS_PER_PAGE * rowSlot;
  return {
    fontMax,
    fontMin,
    laneHeight,
    laneGap,
    rowSlot,
    stageHeight: Math.max(availableHeight, contentHeight),
    fits: contentHeight <= availableHeight + FIT_TOLERANCE_PX,
  };
}

export function pageRowWidths(
  lines: readonly LyricLine[],
  pairs: readonly boolean[],
  lineWidths: ReadonlyMap<LyricLine, number>,
  gapWidth: number,
): number[] {
  const widthOf = (i: number) => {
    const line = lines[i];
    return line ? (lineWidths.get(line) ?? 0) : 0;
  };
  return buildKaraokeRows(pairs).map(({ lineIndices }) =>
    lineIndices.reduce((sum, i) => sum + widthOf(i), gapWidth * (lineIndices.length - 1)),
  );
}

export function fitPageFontSize(
  rowWidths: readonly number[],
  referenceSize: number,
  availableWidth: number,
  min: number,
  max: number,
): number {
  const widest = Math.max(0, ...rowWidths);
  if (widest <= 0) return max;
  return Math.min(max, Math.max(min, (referenceSize * availableWidth) / widest));
}

function isNonLyricPage(page: Pick<KaraokePage, 'lines'>): boolean {
  return page.lines.every((line) => line.syllables.every((syl) => syl.vocalPart === 'nonLyric'));
}

function findActiveLineIndex(lines: LyricLine[], tick: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid]!.tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}
