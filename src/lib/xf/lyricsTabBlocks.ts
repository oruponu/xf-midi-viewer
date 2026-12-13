import type { LyricRun, LyricToken } from './lyrics.ts';
import type { VocalPart } from './types.ts';

export type LyricsTabItem =
  | { kind: 'syllable'; key: number; syllableIndex: number; runs: LyricRun[] }
  | { kind: 'subBreak'; key: number };

export interface LyricsTabLine {
  key: number;
  items: LyricsTabItem[];
  firstSyllable: number;
  lastSyllable: number;
}

export type LyricsTabBlock =
  { kind: 'divider' } | { kind: 'lyrics'; part: VocalPart | null; lines: LyricsTabLine[] };

export function buildLyricsTabBlocks(
  tokens: readonly LyricToken[],
  replaceWithDivider: ReadonlySet<number>,
  dividerBefore: ReadonlySet<number>,
): LyricsTabBlock[] {
  const blocks: LyricsTabBlock[] = [];
  let pendingPart: VocalPart | null = null;
  let activePart: VocalPart | null = null;
  let displayedPart: VocalPart | null = null;
  let lines: LyricsTabLine[] = [];
  let items: LyricsTabItem[] = [];
  let firstSyllable = -1;
  let lastSyllable = -1;
  let syllableCounter = 0;

  const closeLine = (): void => {
    if (firstSyllable < 0) return;
    lines.push({ key: items[0]!.key, items, firstSyllable, lastSyllable });
    items = [];
    firstSyllable = -1;
    lastSyllable = -1;
  };

  const closeBlock = (): void => {
    closeLine();
    if (lines.length > 0) {
      const part = activePart !== null && activePart !== displayedPart ? activePart : null;
      blocks.push({ kind: 'lyrics', part, lines });
      if (part !== null) displayedPart = part;
    }
    lines = [];
    items = [];
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;

    if (dividerBefore.has(i)) {
      closeBlock();
      blocks.push({ kind: 'divider' });
    }

    if (replaceWithDivider.has(i)) {
      closeBlock();
      blocks.push({ kind: 'divider' });
      continue;
    }

    switch (tok.kind) {
      case 'vocalPart':
        pendingPart = tok.part;
        break;
      case 'lineBreak':
      case 'pageBreak':
        closeLine();
        break;
      case 'subBreak':
        items.push({ kind: 'subBreak', key: i });
        break;
      case 'syllable':
        if (pendingPart !== activePart) {
          closeBlock();
          activePart = pendingPart;
        }
        items.push({ kind: 'syllable', key: i, syllableIndex: syllableCounter, runs: tok.runs });
        if (firstSyllable < 0) firstSyllable = syllableCounter;
        lastSyllable = syllableCounter;
        syllableCounter += 1;
        break;
    }
  }

  closeBlock();
  return blocks;
}
