import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { useMediaQuery } from '../hooks/useMediaQuery.ts';
import { bottomAlignedScrollTop, PANEL_INSET_CHANGE_EVENT } from '../lib/layout/panelCover.ts';
import type { PlaybackScheduler } from '../lib/player/scheduler.ts';
import type { PlaybackSequence } from '../lib/smf/playback.ts';
import { secondsToTick } from '../lib/smf/playback.ts';
import {
  buildKaraokeRows,
  chooseMergedPairs,
  currentLineIndex,
  fitPageFontSize,
  karaokePortraitMetrics,
  mergeSingleRowPages,
  pageRowWidths,
  pairedLineStatuses,
  resolveKaraokeDisplay,
  splitLongPages,
} from '../lib/xf/karaokePages.ts';
import type {
  KaraokeDisplay,
  KaraokePage,
  KaraokePortraitMetrics,
  KaraokeRow,
  LineAlignment,
  LineStatus,
} from '../lib/xf/karaokePages.ts';
import type { LyricLine, LyricRun, LyricSyllable } from '../lib/xf/lyrics.ts';
import type { PitchLane } from '../lib/xf/pitchBars.ts';
import type { VocalPart } from '../lib/xf/types.ts';
import { partColorOf } from '../lib/xf/vocalPart.ts';
import { PitchBarLane } from './PitchBarLane.tsx';

const PREVIEW_LEAD_SECONDS = 1;

const KARAOKE_PORTRAIT_QUERY =
  '(max-width: 720px) and (min-height: 501px) and (orientation: portrait)';

type DurationLabels = ReadonlyMap<LyricSyllable, string>;

interface ResolvedState {
  pages: KaraokePage[];
  display: KaraokeDisplay;
}

interface MeasureState {
  pages: KaraokePage[];
  pairs: boolean[][];
  lineWidths: Map<LyricLine, number>;
  gapWidth: number;
  referenceSize: number;
  availableWidth: number;
}

const EMPTY_MEASURE: MeasureState = {
  pages: [],
  pairs: [],
  lineWidths: new Map(),
  gapWidth: 0,
  referenceSize: 0,
  availableWidth: 0,
};

interface KaraokeViewProps {
  pages: KaraokePage[];
  pitchLane: PitchLane | null;
  nonLyricDurations: Map<LyricSyllable, number>;
  playbackRate: number;
  sequence: PlaybackSequence;
  scheduler: PlaybackScheduler;
}

export const KaraokeView = memo(function KaraokeView({
  pages,
  pitchLane,
  nonLyricDurations,
  playbackRate,
  sequence,
  scheduler,
}: KaraokeViewProps) {
  const durationLabels = useMemo(
    () =>
      new Map(
        Array.from(nonLyricDurations, ([syl, seconds]) => [
          syl,
          `約${Math.round(seconds / playbackRate)}秒`,
        ]),
      ),
    [nonLyricDurations, playbackRate],
  );

  const [resolvedState, setResolvedState] = useState<ResolvedState | null>(null);
  const [measureState, setMeasureState] = useState<MeasureState>(EMPTY_MEASURE);

  const viewRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const measureLayerRef = useRef<HTMLDivElement | null>(null);
  const sizerRef = useRef<HTMLDivElement | null>(null);
  const lyricsRef = useRef<HTMLDivElement | null>(null);

  const isPortrait = useMediaQuery(KARAOKE_PORTRAIT_QUERY);
  const [portraitSize, setPortraitSize] = useState<{ width: number; height: number } | null>(null);
  const hasLane = pitchLane !== null;
  const metrics = useMemo<KaraokePortraitMetrics | null>(() => {
    if (!isPortrait || !portraitSize) return null;
    const m = karaokePortraitMetrics(portraitSize.width, portraitSize.height, hasLane);
    return m.fits ? m : null;
  }, [isPortrait, portraitSize, hasLane]);
  const portraitLayout = metrics !== null;

  useLayoutEffect(() => {
    const sizer = sizerRef.current;
    if (!isPortrait || !sizer) return;
    const update = () => {
      const width = sizer.clientWidth;
      const height = sizer.offsetHeight;
      setPortraitSize((prev) =>
        prev && prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(sizer);
    return () => {
      observer.disconnect();
      setPortraitSize(null);
    };
  }, [isPortrait]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    const screen = screenRef.current;
    if (!view || !screen) return;
    const update = () => {
      const top = screen.getBoundingClientRect().top + window.scrollY;
      view.style.setProperty('--karaoke-top', `${top}px`);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  useLayoutEffect(() => {
    const screen = screenRef.current;
    if (!screen) return;
    const alignAboveCover = () => {
      const cover =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--part-panel-cover'),
        ) || 0;
      if (cover <= 0) return;
      const target = portraitLayout ? lyricsRef.current : screen;
      if (!target) return;
      const bottom = target.getBoundingClientRect().bottom;
      window.scrollTo({
        top: bottomAlignedScrollTop(window.scrollY, bottom, window.innerHeight - cover),
      });
    };
    const observer = new ResizeObserver(alignAboveCover);
    observer.observe(screen);
    window.addEventListener(PANEL_INSET_CHANGE_EVENT, alignAboveCover);
    return () => {
      observer.disconnect();
      window.removeEventListener(PANEL_INSET_CHANGE_EVENT, alignAboveCover);
    };
  }, [portraitLayout]);

  const fontMax = metrics?.fontMax;
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const layer = measureLayerRef.current;
    if (!stage || !layer) return;
    let cancelled = false;
    const measure = () => {
      if (cancelled) return;
      const style = getComputedStyle(stage);
      const availableWidth =
        stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const gapEl = layer.querySelector<HTMLElement>('.karaoke-gap');
      const gapWidth = gapEl?.getBoundingClientRect().width ?? 0;
      const referenceSize = gapEl ? parseFloat(getComputedStyle(gapEl).fontSize) : 0;
      const lineWidths = new Map<LyricLine, number>();
      const pairs = Array.from(
        layer.querySelectorAll<HTMLElement>('[data-measure-page]'),
        (el, p) => {
          const widths = Array.from(el.children, (lineEl) => lineEl.getBoundingClientRect().width);
          pages[p]?.lines.forEach((line, i) => lineWidths.set(line, widths[i] ?? 0));
          return chooseMergedPairs(widths, gapWidth, availableWidth);
        },
      );
      setMeasureState((prev) => {
        if (prev.pages !== pages || !samePairs(prev.pairs, pairs)) {
          return { pages, pairs, lineWidths, gapWidth, referenceSize, availableWidth };
        }
        if (
          prev.gapWidth === gapWidth &&
          prev.referenceSize === referenceSize &&
          prev.availableWidth === availableWidth &&
          sameWidths(prev.lineWidths, lineWidths)
        ) {
          return prev;
        }
        return { ...prev, lineWidths, gapWidth, referenceSize, availableWidth };
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    void document.fonts.ready.then(measure);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pages, durationLabels, fontMax]);

  const measuredPages = measureState.pages;
  const measuredPairs = measureState.pairs;
  const layout = useMemo(() => {
    if (measuredPages !== pages) {
      return { pages, pairs: pages.map((page) => page.lines.map(() => false)) };
    }
    const merged = mergeSingleRowPages(pages, measuredPairs);
    return splitLongPages(merged.pages, merged.pairs);
  }, [pages, measuredPages, measuredPairs]);
  const displayPages = layout.pages;

  const fontSizes = useMemo(() => {
    if (!metrics || measureState.pages !== pages) return null;
    const { lineWidths, gapWidth, referenceSize, availableWidth } = measureState;
    return layout.pages.map((page, i) =>
      fitPageFontSize(
        pageRowWidths(page.lines, layout.pairs[i]!, lineWidths, gapWidth),
        referenceSize,
        availableWidth,
        metrics.fontMin,
        metrics.fontMax,
      ),
    );
  }, [metrics, measureState, pages, layout]);

  let activeState = resolvedState?.pages === displayPages ? resolvedState.display : null;
  if (activeState === null && displayPages.length > 0) {
    const { tick, lookaheadTick } = playbackTicks(sequence, scheduler);
    activeState = resolveKaraokeDisplay(displayPages, tick, lookaheadTick);
    setResolvedState({ pages: displayPages, display: activeState });
  }

  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const lineMetricsRef = useRef<{
    width: number;
    syllableLefts: number[];
    syllableWidths: number[];
  } | null>(null);
  const fillRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const lineEl = activeLineRef.current;
    if (!lineEl) {
      lineMetricsRef.current = null;
      return;
    }
    const sylEls = Array.from(
      lineEl.querySelectorAll<HTMLSpanElement>('.karaoke-line-base .karaoke-syl'),
    );
    const measure = () => {
      lineMetricsRef.current = {
        width: lineEl.offsetWidth,
        syllableLefts: sylEls.map((el) => el.offsetLeft),
        syllableWidths: sylEls.map((el) => el.offsetWidth),
      };
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(lineEl);
    return () => observer.disconnect();
  }, [activeState, layout]);

  useEffect(() => {
    if (displayPages.length === 0) return;

    let raf = 0;
    let cancelled = false;
    let last: KaraokeDisplay | null = null;

    const loop = () => {
      if (cancelled) return;
      const { tick, lookaheadTick } = playbackTicks(sequence, scheduler);
      const display = resolveKaraokeDisplay(displayPages, tick, lookaheadTick);
      const { pageIdx, lineIdx } = display;
      const page = displayPages[pageIdx]!;
      const switched =
        last === null ||
        pageIdx !== last.pageIdx ||
        lineIdx !== last.lineIdx ||
        display.preview !== last.preview ||
        display.hidden !== last.hidden ||
        display.lineEnded !== last.lineEnded;
      if (switched) {
        last = display;
        setResolvedState({ pages: displayPages, display });
      }

      const currentIdx = currentLineIndex(display, page.lines.length);
      if (!switched && currentIdx !== null) {
        const fillEl = fillRef.current;
        const metrics = lineMetricsRef.current;
        if (fillEl && metrics && page.lines[currentIdx]) {
          const widthPx = computeFillWidth(
            page.lines[currentIdx]!,
            page,
            displayPages,
            pageIdx,
            tick,
            metrics,
          );
          fillEl.style.width = `${widthPx}px`;
        }
      }

      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [sequence, scheduler, displayPages]);

  if (activeState === null) return null;
  const activePageIdx = Math.min(activeState.pageIdx, displayPages.length - 1);
  const activePage = displayPages[activePageIdx]!;
  const activeLineIndex = Math.min(activeState.lineIdx, activePage.lines.length - 1);
  const pastLineCount = activeLineIndex + (activeState.lineEnded ? 1 : 0);
  const currentIdx = currentLineIndex(activeState, activePage.lines.length);
  const nextPage = activeState.preview ? displayPages[activePageIdx + 1] : undefined;
  const rowsOf = (pageIdx: number) => buildKaraokeRows(layout.pairs[pageIdx]!);

  return (
    <div
      className={portraitLayout ? 'card karaoke-view karaoke-view--portrait' : 'card karaoke-view'}
      ref={viewRef}
    >
      {isPortrait && <div className="karaoke-portrait-sizer" ref={sizerRef} aria-hidden="true" />}
      <div className="karaoke-screen" ref={screenRef} style={portraitStyle(metrics)}>
        <div className="karaoke-stage" ref={stageRef}>
          <KaraokeMeasureLayer
            pages={pages}
            durationLabels={durationLabels}
            layerRef={measureLayerRef}
          />
          {pitchLane && <PitchBarLane lane={pitchLane} sequence={sequence} scheduler={scheduler} />}
          <div className="karaoke-lyrics" ref={lyricsRef}>
            {nextPage &&
              rowsOf(activePageIdx + 1)
                .slice(0, -1)
                .map((row) => (
                  <KaraokeRowView
                    key={`preview-${rowKey(row)}`}
                    row={row}
                    lines={nextPage.lines}
                    durationLabels={durationLabels}
                    statusOf={() => 'upcoming'}
                    fontSize={fontSizes?.[activePageIdx + 1]}
                    activeLineRef={activeLineRef}
                    fillRef={fillRef}
                  />
                ))}
            {!activeState.hidden &&
              rowsOf(activePageIdx).map((row) => (
                <KaraokeRowView
                  key={rowKey(row)}
                  row={row}
                  lines={activePage.lines}
                  durationLabels={durationLabels}
                  statusOf={(i) =>
                    i < pastLineCount ? 'past' : i === currentIdx ? 'active' : 'upcoming'
                  }
                  fontSize={fontSizes?.[activePageIdx]}
                  activeLineRef={activeLineRef}
                  fillRef={fillRef}
                />
              ))}
          </div>
        </div>
      </div>
    </div>
  );
});

const KaraokeMeasureLayer = memo(function KaraokeMeasureLayer({
  pages,
  durationLabels,
  layerRef,
}: {
  pages: KaraokePage[];
  durationLabels: DurationLabels;
  layerRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="karaoke-measure" ref={layerRef} aria-hidden="true">
      <span className="karaoke-line karaoke-gap"> </span>
      {pages.map((page, p) => (
        <div key={p} data-measure-page="">
          {page.lines.map((line, i) => (
            <div key={i} className="karaoke-line">
              {renderLineContent(line, durationLabels)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
});

function KaraokeRowView({
  row,
  lines,
  durationLabels,
  statusOf,
  fontSize,
  activeLineRef,
  fillRef,
}: {
  row: KaraokeRow;
  lines: LyricLine[];
  durationLabels: DurationLabels;
  statusOf: (lineIndex: number) => LineStatus;
  fontSize?: number;
  activeLineRef: RefObject<HTMLDivElement | null>;
  fillRef: RefObject<HTMLSpanElement | null>;
}) {
  const [left, right] = row.lineIndices;
  if (right === undefined) {
    return (
      <KaraokeLineView
        line={lines[left]!}
        durationLabels={durationLabels}
        alignment={row.alignment}
        status={statusOf(left)}
        style={fontSizeStyle(fontSize)}
        activeLineRef={activeLineRef}
        fillRef={fillRef}
      />
    );
  }
  const rightStatus = statusOf(right);
  const [leftShown, rightShown] = pairedLineStatuses(statusOf(left), rightStatus);
  let className = `karaoke-row karaoke-row--${row.alignment}`;
  if (rightStatus === 'past') className += ' karaoke-row--past';
  return (
    <div className={className} style={fontSizeStyle(fontSize)}>
      <KaraokeLineView
        line={lines[left]!}
        durationLabels={durationLabels}
        status={leftShown}
        activeLineRef={activeLineRef}
        fillRef={fillRef}
      />
      <span className="karaoke-line karaoke-gap"> </span>
      <KaraokeLineView
        line={lines[right]!}
        durationLabels={durationLabels}
        status={rightShown}
        activeLineRef={activeLineRef}
        fillRef={fillRef}
      />
    </div>
  );
}

function KaraokeLineView({
  line,
  durationLabels,
  alignment,
  status,
  style,
  activeLineRef,
  fillRef,
}: {
  line: LyricLine;
  durationLabels: DurationLabels;
  alignment?: LineAlignment;
  status: LineStatus;
  style?: CSSProperties;
  activeLineRef: RefObject<HTMLDivElement | null>;
  fillRef: RefObject<HTMLSpanElement | null>;
}) {
  const isActive = status === 'active';
  let className = 'karaoke-line';
  if (alignment) className += ` karaoke-line--${alignment}`;
  if (status === 'past') className += ' karaoke-line--past';
  if (isActive) className += ' karaoke-line--active';
  if (status === 'upcoming') className += ' karaoke-line--upcoming';
  return (
    <div className={className} style={style} ref={isActive ? activeLineRef : undefined}>
      <span className="karaoke-line-base">{renderLineContent(line, durationLabels)}</span>
      {isActive && (
        <span className="karaoke-line-fill" ref={fillRef} style={{ width: 0 }}>
          {renderLineContent(line, durationLabels)}
        </span>
      )}
      {status === 'sung' && (
        <span className="karaoke-line-fill" style={{ width: '100%' }}>
          {renderLineContent(line, durationLabels)}
        </span>
      )}
    </div>
  );
}

function playbackTicks(
  sequence: PlaybackSequence,
  scheduler: PlaybackScheduler,
): { tick: number; lookaheadTick: number } {
  const position = scheduler.getPosition();
  return {
    tick: secondsToTick(position, sequence),
    lookaheadTick: secondsToTick(
      position + PREVIEW_LEAD_SECONDS * scheduler.getState().playbackRate,
      sequence,
    ),
  };
}

function portraitStyle(metrics: KaraokePortraitMetrics | null): CSSProperties | undefined {
  if (!metrics) return undefined;
  return {
    '--karaoke-font-max': `${metrics.fontMax}px`,
    '--karaoke-lane-height': `${metrics.laneHeight}px`,
    '--karaoke-lane-gap': `${metrics.laneGap}px`,
    '--karaoke-row-slot': `${metrics.rowSlot}px`,
    '--karaoke-stage-height': `${metrics.stageHeight}px`,
  } as CSSProperties;
}

function fontSizeStyle(fontSize: number | undefined): CSSProperties | undefined {
  if (fontSize === undefined) return undefined;
  return { '--karaoke-font-size': `${fontSize}px` } as CSSProperties;
}

function rowKey(row: KaraokeRow): number {
  return row.lineIndices[0];
}

function sameWidths(a: Map<LyricLine, number>, b: Map<LyricLine, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [line, width] of a) {
    if (b.get(line) !== width) return false;
  }
  return true;
}

function samePairs(a: boolean[][], b: boolean[][]): boolean {
  return (
    a.length === b.length &&
    a.every((row, i) => row.length === b[i]!.length && row.every((v, j) => v === b[i]![j]))
  );
}

function renderLineContent(line: LyricLine, durationLabels: DurationLabels): ReactNode {
  return line.syllables.map((syl, i) => (
    <span key={i} className={syllableClassName(syl.vocalPart)} data-syl-idx={i}>
      {syl.runs.map((run, j) => renderRun(run, j))}
      {durationLabels.has(syl) && (
        <>
          {' '}
          <span className="karaoke-syl-duration">{durationLabels.get(syl)}</span>
        </>
      )}
    </span>
  ));
}

function syllableClassName(vocalPart: VocalPart | null): string {
  const className = `karaoke-syl karaoke-syl--part-${partColorOf(vocalPart)}`;
  if (vocalPart === 'speech') return `${className} karaoke-syl--speech`;
  if (vocalPart === 'nonLyric') return `${className} karaoke-syl--non-lyric`;
  return className;
}

function renderRun(run: LyricRun, index: number): ReactNode {
  if (run.kind === 'text') {
    return <span key={index}>{run.text}</span>;
  }
  return (
    <ruby key={index}>
      <span>{run.base}</span>
      <rt>{run.reading}</rt>
    </ruby>
  );
}

function computeFillWidth(
  line: LyricLine,
  page: KaraokePage,
  pages: KaraokePage[],
  pageIdx: number,
  tick: number,
  metrics: {
    width: number;
    syllableLefts: number[];
    syllableWidths: number[];
  },
): number {
  const syls = line.syllables;
  if (syls.length === 0) return 0;

  let activeIdx = -1;
  for (let i = syls.length - 1; i >= 0; i -= 1) {
    if (syls[i]!.tick <= tick) {
      activeIdx = i;
      break;
    }
  }
  if (activeIdx < 0) return 0;

  const activeSyl = syls[activeIdx]!;
  if (activeSyl.vocalPart === 'nonLyric') {
    return metrics.syllableLefts[activeIdx] ?? 0;
  }

  const endTick =
    activeSyl.endTick ?? line.endTick ?? page.endTick ?? pages[pageIdx + 1]?.startTick ?? null;

  let fraction: number;
  if (endTick === null) {
    fraction = 1;
  } else {
    const span = endTick - activeSyl.tick;
    fraction = span <= 0 ? 1 : Math.min(1, Math.max(0, (tick - activeSyl.tick) / span));
  }

  const left = metrics.syllableLefts[activeIdx] ?? 0;
  const width = metrics.syllableWidths[activeIdx] ?? 0;
  return left + fraction * width;
}
