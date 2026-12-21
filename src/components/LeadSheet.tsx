import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { useMediaQuery } from '../hooks/useMediaQuery.ts';
import { barDemands, barFits, labelScale, sampleLabels } from '../lib/layout/barFit.ts';
import type { BarDemand, LabelDemands, LabelSamples, MeasuredLabel } from '../lib/layout/barFit.ts';
import { barTempos } from '../lib/layout/barTempos.ts';
import { PANEL_INSET_CHANGE_EVENT } from '../lib/layout/panelCover.ts';
import { scoreProgress, trackProgress } from '../lib/layout/scoreProgress.ts';
import {
  barCellAt,
  buildScoreRows,
  countScoreBars,
  placeInRows,
  sameScoreRows,
} from '../lib/layout/scoreRows.ts';
import type { BarCell, PlacedInRow, ScoreRowSpec } from '../lib/layout/scoreRows.ts';
import { scoreViewport } from '../lib/layout/scoreViewport.ts';
import type { RowRange } from '../lib/layout/scoreViewport.ts';
import { labelSpan, spreadLabels } from '../lib/layout/spread.ts';
import type { SpreadItem } from '../lib/layout/spread.ts';
import type { PlaybackScheduler } from '../lib/player/scheduler.ts';
import { keyShiftAt } from '../lib/smf/fixedKey.ts';
import type { KeyShiftChange } from '../lib/smf/fixedKey.ts';
import { secondsToTick } from '../lib/smf/playback.ts';
import type { PlaybackSequence } from '../lib/smf/playback.ts';
import { formatKeySignature, shiftKeySignature, tickToBarBeat } from '../lib/smf/timing.ts';
import type {
  KeySignature,
  KeySignatureChange,
  SmfTiming,
  TimeSignature,
  TimeSignatureChange,
} from '../lib/smf/timing.ts';
import { formatChordLabel } from '../lib/xf/chordLabel.ts';
import type { LyricSyllable } from '../lib/xf/lyrics.ts';
import type { ChordMessage, RehearsalMessage } from '../lib/xf/types.ts';
import { AccidentalText } from './AccidentalText.tsx';

const BARS_PER_ROW = 4;
const NARROW_BARS_PER_ROW = 2;
const LARGE_LABELS_QUERY = '(min-width: 721px) and (min-height: 501px)';

const CHORD_PAD = 2;
const CHORD_GAP = 8;
const LYRIC_PAD = 6;
const LYRIC_GAP = 2;

const STAFF_BORDER = 2;

interface LabelFit {
  demands: LabelDemands;
  width: number;
}

type LabelSize = Omit<MeasuredLabel, 'bar'>;

interface LeadSheetProps {
  chords: ChordMessage[];
  rehearsals: RehearsalMessage[];
  syllables: LyricSyllable[];
  timing: SmfTiming;
  sequence: PlaybackSequence;
  scheduler: PlaybackScheduler;
  autoScroll: boolean;
  chordDegrees: boolean;
  keyShifts: readonly KeyShiftChange[];
  playbackRate: number;
}

export const LeadSheet = memo(function LeadSheet({
  chords,
  rehearsals,
  syllables,
  timing,
  sequence,
  scheduler,
  autoScroll,
  chordDegrees,
  keyShifts,
  playbackRate,
}: LeadSheetProps) {
  const renderable = useMemo(() => syllables.filter((s) => s.runs.length > 0), [syllables]);

  const totalBars = useMemo(
    () =>
      countScoreBars(
        [...chords, ...rehearsals, ...syllables].map((m) => m.tick),
        sequence.durationTicks,
        timing,
      ),
    [chords, rehearsals, syllables, sequence.durationTicks, timing],
  );

  const isNarrow = useMediaQuery('(max-width: 720px)');
  const barsPerRow = isNarrow ? NARROW_BARS_PER_ROW : BARS_PER_ROW;
  const largeLabels = useMediaQuery(LARGE_LABELS_QUERY);

  const chordSamples = useMemo(
    () => sampleLabels(chords, (c) => formatChordLabel(c, timing, keyShifts, chordDegrees)),
    [chords, timing, keyShifts, chordDegrees],
  );
  const lyricSamples = useMemo(
    () => sampleLabels(renderable, (s) => JSON.stringify(s.runs)),
    [renderable],
  );

  const scoreRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [labelFit, setLabelFit] = useState<LabelFit | null>(null);

  useLayoutEffect(() => {
    const score = scoreRef.current;
    const layer = measureRef.current;
    if (!score || !layer) return;
    let cancelled = false;
    const measure = () => ({
      chords: measureSamples(layer.querySelector('.score-measure-chords')),
      lyrics: measureSamples(layer.querySelector('.score-measure-lyrics')),
    });
    const demandsOf = (sizes: ReturnType<typeof measure>): LabelDemands => ({
      chords: layerDemands(sizes.chords, chords, chordSamples, timing, CHORD_PAD, CHORD_GAP),
      lyrics: layerDemands(sizes.lyrics, renderable, lyricSamples, timing, LYRIC_PAD, LYRIC_GAP),
    });
    const sizes = measure();
    let demands = demandsOf(sizes);
    const update = () => {
      const width = score.clientWidth;
      setLabelFit((prev) =>
        prev?.demands === demands && prev.width === width ? prev : { demands, width },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(score);
    void document.fonts.ready.then(() => {
      if (cancelled) return;
      const measured = measure();
      if (JSON.stringify(measured) === JSON.stringify(sizes)) return;
      demands = demandsOf(measured);
      update();
    });
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [chords, renderable, chordSamples, lyricSamples, timing, totalBars, largeLabels]);

  const builtRows = useMemo<ScoreRowSpec[]>(() => {
    const sectionStartBars = rehearsals.flatMap((r) => tickToBarBeat(r.tick, timing)?.bar ?? []);
    const fit = labelFit !== null && labelFit.width > 0 ? labelFit : null;
    const fits = fit
      ? (bar: number, rowBars: number) => barFits(fit.demands, bar, barWidth(fit.width, rowBars))
      : undefined;
    return buildScoreRows(totalBars, barsPerRow, sectionStartBars, fits);
  }, [rehearsals, timing, totalBars, barsPerRow, labelFit]);

  // A new array for the same rows would restart the playhead effect, which auto-scrolls.
  const [rows, setRows] = useState(builtRows);
  if (rows !== builtRows && !sameScoreRows(rows, builtRows)) setRows(builtRows);

  const placed = useMemo(() => {
    const positionOf = ({ tick }: { tick: number }) => barPositionAt(tick, timing);
    return {
      chords: placeInRows(chords, positionOf, rows),
      rehearsals: placeInRows(rehearsals, positionOf, rows),
      syllables: placeInRows(renderable, positionOf, rows),
    };
  }, [chords, rehearsals, renderable, timing, rows]);

  const progress = useMemo(
    () => ({
      chords: scoreProgress(placed.chords),
      lyrics: scoreProgress(placed.syllables, timing.ppq),
    }),
    [placed, timing.ppq],
  );

  const [viewport, setViewport] = useState<RowRange>({ start: 0, end: 0 });
  const updateViewport = useCallback(() => {
    const boxes = scoreRef.current?.children;
    if (!boxes) return;
    const next = scoreViewport(
      boxes.length,
      (i) => boxes[i]!.getBoundingClientRect(),
      // Safari shrinks innerHeight while the page is pinch-zoomed.
      Math.max(window.innerHeight, document.documentElement.clientHeight),
    );
    setViewport((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, []);
  useLayoutEffect(() => {
    const score = scoreRef.current;
    if (!score) return;
    updateViewport();
    // Rendering before the paint avoids a frame of empty rows after a long jump. During playback,
    // that would put the render and the paint in one long task, which can delay notes.
    const update = () => {
      if (scheduler.getState().isPlaying) updateViewport();
      else flushSync(updateViewport);
    };
    const showAll = () => flushSync(() => setViewport({ start: 0, end: score.children.length }));
    const observer = new ResizeObserver(update);
    observer.observe(score);
    window.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('beforeprint', showAll);
    window.addEventListener('afterprint', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('beforeprint', showAll);
      window.removeEventListener('afterprint', update);
    };
  }, [placed, scheduler, updateViewport]);

  // Separate from the playhead effect: scrolling must not restart it and re-center the page.
  // Runs before labelShifts reads layout, or the first colors would fade in.
  const mark = useRef<((tick: number, at: BarCell | null) => void) | null>(null);
  useLayoutEffect(() => {
    const container = scoreRef.current;
    if (!container) return;
    const chords = markProgress(container, 'score-chord', progress.chords, viewport.start);
    const lyrics = markProgress(container, 'score-lyric', progress.lyrics, viewport.start);
    const cells = rows
      .slice(viewport.start, viewport.end)
      .map((_, i) =>
        container.children[viewport.start + i]!.querySelectorAll<HTMLElement>('.score-bar-cell'),
      );
    let currentCell: HTMLElement | null = null;
    mark.current = (tick, at) => {
      const cell = at ? (cells[at.row - viewport.start]?.[at.cell] ?? null) : null;
      if (cell !== currentCell) {
        currentCell?.classList.remove('score-bar-cell--current');
        cell?.classList.add('score-bar-cell--current');
        currentCell = cell;
      }
      chords(tick);
      lyrics(tick);
    };
    const tick = secondsToTick(scheduler.getPosition(), sequence);
    mark.current(tick, barCellAt(barPositionAt(tick, timing), rows));
    return () => {
      currentCell?.classList.remove('score-bar-cell--current');
      mark.current = null;
    };
  }, [sequence, scheduler, timing, rows, progress, viewport]);

  const previousLayout = useRef<{ rows: ScoreRowSpec[]; fit: LabelFit; viewport: RowRange } | null>(
    null,
  );
  useLayoutEffect(() => {
    const score = scoreRef.current;
    if (!score || labelFit === null) return;
    const prev = previousLayout.current;
    const keep = prev?.rows === rows && prev.fit === labelFit ? prev.viewport : null;
    previousLayout.current = { rows, fit: labelFit, viewport };
    // Every row is read before any is written, or each row would lay the page out again.
    const shifts = rows.slice(viewport.start, viewport.end).flatMap(({ barCount }, offset) => {
      const i = viewport.start + offset;
      if (keep && i >= keep.start && i < keep.end) return [];
      const row = score.children[i]!;
      return [
        ...labelShifts(row.querySelector('.score-chords'), barCount, CHORD_PAD, CHORD_GAP),
        ...labelShifts(row.querySelector('.score-lyrics'), barCount, LYRIC_PAD, LYRIC_GAP),
      ];
    });
    for (const { el, dx } of shifts) el.style.transform = `translateX(${dx}px)`;
  }, [rows, labelFit, viewport]);

  const barTimeSignatures = useMemo(() => {
    const map = new Map<number, TimeSignature>();
    let lastShown: TimeSignature | null = null;
    for (const change of timing.timeSignatures) {
      const bb = tickToBarBeat(change.tick, timing);
      if (!bb) continue;
      if (bb.bar > totalBars) break;
      if (lastShown && sameSignatureDisplay(lastShown, change.signature)) continue;
      map.set(bb.bar, change.signature);
      lastShown = change.signature;
    }
    return map;
  }, [timing, totalBars]);

  const barKeySignatures = useMemo(() => {
    const map = new Map<number, KeySignatureChange>();
    let lastKey: KeySignature | null = null;
    for (const change of timing.keySignatures) {
      const bb = tickToBarBeat(change.tick, timing);
      if (!bb) continue;
      if (bb.bar > totalBars) break;
      if (lastKey && sameKeyDisplay(lastKey, change.signature)) continue;
      map.set(bb.bar, change);
      lastKey = change.signature;
    }
    return map;
  }, [timing, totalBars]);

  const barTempoBpms = useMemo(
    () => barTempos(sequence.tempos, timing, totalBars, playbackRate),
    [sequence.tempos, timing, totalBars, playbackRate],
  );

  useEffect(() => {
    const container = scoreRef.current;
    if (!container) return;
    const staffEls = container.querySelectorAll<HTMLElement>(':scope > .score-row > .score-staff');
    const playheads = container.querySelectorAll<HTMLSpanElement>(
      ':scope > .score-row > .score-playhead',
    );
    let raf = 0;
    let cancelled = false;
    let lastTick = NaN;
    let lastActiveRowIdx = -1;
    let recenter = false;
    let scrolled = false;
    const tick = () => {
      if (cancelled) return;
      const seconds = scheduler.getPosition();
      const tickValue = secondsToTick(seconds, sequence);
      if (tickValue !== lastTick) {
        lastTick = tickValue;
        const pos = barPositionAt(tickValue, timing);
        const at = barCellAt(pos, rows);
        mark.current?.(tickValue, at);
        const activeRowIdx = at?.row ?? -1;
        const head = playheads[activeRowIdx];
        if (head) {
          const row = rows[activeRowIdx]!;
          head.style.left = `${((pos - (row.startBar - 1)) / row.barCount) * 100}%`;
        }
        const rowChanged = activeRowIdx !== lastActiveRowIdx;
        if (rowChanged) {
          const previous = playheads[lastActiveRowIdx];
          if (previous) previous.style.opacity = '0';
          if (head) head.style.opacity = '';
          lastActiveRowIdx = activeRowIdx;
        }
        const activeStaff = staffEls[activeRowIdx];
        if (autoScroll && activeStaff && (rowChanged || recenter)) {
          activeStaff.scrollIntoView({
            block: 'center',
            behavior: scrolled ? 'smooth' : 'instant',
          });
          // The scroll event for an instant jump comes only after this frame is painted.
          if (!scrolled) flushSync(updateViewport);
          scrolled = true;
        }
        recenter = false;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const onInsetChange = () => {
      lastTick = NaN;
      recenter = true;
    };
    window.addEventListener(PANEL_INSET_CHANGE_EVENT, onInsetChange);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener(PANEL_INSET_CHANGE_EVENT, onInsetChange);
      const head = playheads[lastActiveRowIdx];
      if (head) head.style.opacity = '0';
    };
  }, [sequence, scheduler, rows, timing, autoScroll, updateViewport]);

  const measureLayer = useMemo(
    () => (
      <div className="score-measure" ref={measureRef} aria-hidden="true">
        <div className="score-measure-chords">
          {chordSamples.samples.map((c, i) => (
            <ChordLabel
              key={i}
              msg={c}
              timing={timing}
              keyShifts={keyShifts}
              chordDegrees={chordDegrees}
            />
          ))}
        </div>
        <div className="score-measure-lyrics">
          {lyricSamples.samples.map((s, i) => (
            <LyricLabel key={i} syllable={s} />
          ))}
        </div>
      </div>
    ),
    [chordSamples, timing, keyShifts, chordDegrees, lyricSamples],
  );

  if (totalBars === 0) return null;
  if (timing.ppq <= 0) return null;

  return (
    <div className="card lead-sheet">
      <div className="score" ref={scoreRef}>
        {rows.map((row, i) => {
          const scales = rowScales(labelFit, row);
          return (
            <ScoreRow
              key={row.startBar}
              visible={i >= viewport.start && i < viewport.end}
              startBar={row.startBar}
              barCount={row.barCount}
              barsPerRow={row.barsPerRow}
              chordScale={scales.chord}
              lyricScale={scales.lyric}
              chords={placed.chords[i]!}
              rehearsals={placed.rehearsals[i]!}
              syllables={placed.syllables[i]!}
              timing={timing}
              barTimeSignatures={barTimeSignatures}
              barKeySignatures={barKeySignatures}
              barTempoBpms={barTempoBpms}
              keyShifts={keyShifts}
              chordDegrees={chordDegrees}
            />
          );
        })}
      </div>
      {measureLayer}
    </div>
  );
});

function markProgress(
  container: HTMLElement,
  block: string,
  progress: ReturnType<typeof scoreProgress>,
  firstRow: number,
) {
  const els = container.querySelectorAll<HTMLElement>(`.${block}`);
  return trackProgress(progress, firstRow, els.length, (i, passed, current) => {
    const classes = els[i]!.classList;
    classes.toggle(`${block}--passed`, passed);
    classes.toggle(`${block}--current`, current);
  });
}

function sameSignatureDisplay(a: TimeSignature, b: TimeSignature): boolean {
  return a.numerator === b.numerator && a.denominator === b.denominator;
}

function sameKeyDisplay(a: KeySignature, b: KeySignature): boolean {
  return a.sharps === b.sharps && a.mode === b.mode;
}

const ScoreRow = memo(function ScoreRow({
  visible,
  startBar,
  barCount,
  barsPerRow,
  chordScale,
  lyricScale,
  chords,
  rehearsals,
  syllables,
  timing,
  barTimeSignatures,
  barKeySignatures,
  barTempoBpms,
  keyShifts,
  chordDegrees,
}: {
  visible: boolean;
  startBar: number;
  barCount: number;
  barsPerRow: number;
  chordScale: number;
  lyricScale: number;
  chords: PlacedInRow<ChordMessage>[];
  rehearsals: PlacedInRow<RehearsalMessage>[];
  syllables: PlacedInRow<LyricSyllable>[];
  timing: SmfTiming;
  barTimeSignatures: Map<number, TimeSignature>;
  barKeySignatures: Map<number, KeySignatureChange>;
  barTempoBpms: Map<number, number>;
  keyShifts: readonly KeyShiftChange[];
  chordDegrees: boolean;
}) {
  const bars = useMemo(
    () => Array.from({ length: barCount }, (_, i) => startBar + i),
    [barCount, startBar],
  );

  // Keep the empty staff and lyric layers at their natural heights for scrollIntoView.
  return (
    <div className="score-row" style={{ width: `${(barCount / barsPerRow) * 100}%` }}>
      <span className="score-playhead" aria-hidden="true" style={{ opacity: 0 }} />
      <div className="score-rehearsals">
        {visible &&
          rehearsals.map((p, i) => (
            <span
              key={i}
              className={
                p.xPercent === 0 ? 'score-rehearsal score-rehearsal--start' : 'score-rehearsal'
              }
              style={{ left: `${p.xPercent}%` }}
            >
              {p.item.letter}
              {"'".repeat(p.item.variation)}
            </span>
          ))}
      </div>

      <div className="score-staff">
        {visible && (
          <div className="score-bars">
            {bars.map((bar) => {
              const sig = barTimeSignatures.get(bar);
              const key = barKeySignatures.get(bar);
              const bpm = barTempoBpms.get(bar);
              return (
                <div key={bar} className="score-bar-cell">
                  <div className="score-bar-head">
                    <span className="score-bar-num">{bar}</span>
                    {key &&
                      (() => {
                        const semitones = keyShiftAt(key.tick, keyShifts);
                        const shifted =
                          semitones === 0
                            ? key.signature
                            : shiftKeySignature(key.signature, semitones);
                        const label = formatKeySignature(shifted);
                        return (
                          <span className="score-key">
                            <span className="score-key-label">KEY</span>
                            <span className="score-key-value">
                              <AccidentalText text={label} />
                            </span>
                          </span>
                        );
                      })()}
                    {sig && (
                      <span className="score-timesig">
                        {sig.numerator}/{sig.denominator}
                      </span>
                    )}
                    {bpm !== undefined && (
                      <span className="score-tempo">
                        <span className="score-tempo-note">♩</span>={bpm}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="score-chords" style={scaleStyle('--score-chord-scale', chordScale)}>
          {visible &&
            chords.map((p, i) => (
              <ChordLabel
                key={i}
                msg={p.item}
                bar={p.barIndex}
                left={p.xPercent}
                timing={timing}
                keyShifts={keyShifts}
                chordDegrees={chordDegrees}
              />
            ))}
        </div>

        {syllables.length > 0 && (
          <div className="score-lyrics" style={scaleStyle('--score-lyric-scale', lyricScale)}>
            {visible &&
              syllables.map((p, i) => (
                <LyricLabel key={i} syllable={p.item} bar={p.barIndex} left={p.xPercent} />
              ))}
          </div>
        )}
      </div>
    </div>
  );
});

function ChordLabel({
  msg,
  bar,
  left,
  timing,
  keyShifts,
  chordDegrees,
}: {
  msg: ChordMessage;
  bar?: number;
  left?: number;
  timing: SmfTiming;
  keyShifts: readonly KeyShiftChange[];
  chordDegrees: boolean;
}) {
  return (
    <span
      className="score-chord"
      data-bar={bar}
      style={left === undefined ? undefined : { left: `${left}%` }}
    >
      <AccidentalText text={formatChordLabel(msg, timing, keyShifts, chordDegrees)} />
    </span>
  );
}

function LyricLabel({
  syllable,
  bar,
  left,
}: {
  syllable: LyricSyllable;
  bar?: number;
  left?: number;
}) {
  return (
    <span
      className="score-lyric"
      data-bar={bar}
      style={left === undefined ? undefined : { left: `${left}%` }}
    >
      {syllable.runs.map((run, j) => {
        if (run.kind === 'text') {
          return <span key={j}>{run.text}</span>;
        }
        return (
          <ruby key={j}>
            <span>{run.base}</span>
            <rt>{run.reading}</rt>
          </ruby>
        );
      })}
    </span>
  );
}

function scaleStyle(name: string, scale: number): CSSProperties | undefined {
  return scale === 1 ? undefined : ({ [name]: scale } as CSSProperties);
}

function findSignatureAt(tick: number, signatures: TimeSignatureChange[]): TimeSignature {
  let result = signatures[0]!.signature;
  for (const s of signatures) {
    if (s.tick <= tick) result = s.signature;
    else break;
  }
  return result;
}

function barPositionAt(tick: number, timing: SmfTiming): number {
  const bb = tickToBarBeat(tick, timing);
  if (!bb) return 0;
  const sig = findSignatureAt(tick, timing.timeSignatures);
  const ticksPerBeat = Math.max(1, Math.round((timing.ppq * 4) / sig.denominator));
  const beatPos = bb.beat - 1 + bb.tickInBeat / ticksPerBeat;
  return bb.bar - 1 + beatPos / sig.numerator;
}

function labelShifts(
  layer: Element | null | undefined,
  barCount: number,
  pad: number,
  gap: number,
): { el: HTMLElement; dx: number }[] {
  if (!layer) return [];
  const els = Array.from(layer.children) as HTMLElement[];
  const anchors = els.map((el) => el.offsetLeft);
  const items = els.map((el, i) => measureLabel(el, anchors[i]! + pad));
  const width = layer.clientWidth;
  const barWidth = width / barCount;

  const order = els.map((_, i) => i).sort((a, b) => anchors[a]! - anchors[b]!);
  const bars = new Map<number, number[]>();
  for (const i of order) {
    const barIndex = Number(els[i]!.dataset.bar ?? '0');
    const group = bars.get(barIndex);
    if (group) group.push(i);
    else bars.set(barIndex, [i]);
  }

  const itemsOf = (indices: number[]) => indices.map((i) => items[i]!);
  const xs = new Array<number>(els.length);
  const place = (indices: number[], lo: number, hi: number) => {
    const placed = spreadLabels(itemsOf(indices), lo, hi, gap);
    indices.forEach((i, k) => (xs[i] = placed[k]!));
  };
  const barsFit = Array.from(bars.values()).every(
    (group) => labelSpan(itemsOf(group), gap) <= barWidth - pad * 2,
  );
  if (barsFit) {
    for (const [barIndex, group] of bars) {
      place(group, barIndex * barWidth + pad, (barIndex + 1) * barWidth - pad);
    }
  } else {
    place(order, pad, width - pad);
  }

  return els.map((el, i) => ({ el, dx: xs[i]! - anchors[i]! }));
}

function measureLabel(el: HTMLElement, x: number): SpreadItem {
  const rect = el.getBoundingClientRect();
  let left = 0;
  let right = rect.width;
  for (const rt of el.querySelectorAll('rt')) {
    const r = rt.getBoundingClientRect();
    left = Math.min(left, r.left - rect.left);
    right = Math.max(right, r.right - rect.left);
  }
  return { x, left, right };
}

function barNumberAt(tick: number, timing: SmfTiming): number {
  return Math.floor(barPositionAt(tick, timing)) + 1;
}

function barWidth(scoreWidth: number, barsPerRow: number): number {
  return scoreWidth / barsPerRow - STAFF_BORDER;
}

function rowScales(fit: LabelFit | null, row: ScoreRowSpec): { chord: number; lyric: number } {
  if (fit === null || fit.width <= 0) return { chord: 1, lyric: 1 };
  const width = barWidth(fit.width, row.barsPerRow);
  return {
    chord: labelScale(fit.demands.chords, row.startBar, row.barCount, width),
    lyric: labelScale(fit.demands.lyrics, row.startBar, row.barCount, width),
  };
}

function layerDemands<T extends { tick: number }>(
  sizes: readonly LabelSize[],
  labels: readonly T[],
  { sampleOf }: LabelSamples<T>,
  timing: SmfTiming,
  pad: number,
  gap: number,
): Map<number, BarDemand> {
  const measured = labels.map((label, i) => ({
    bar: barNumberAt(label.tick, timing),
    ...sizes[sampleOf[i]!]!,
  }));
  return barDemands(measured, pad, gap);
}

function measureSamples(layer: Element | null): LabelSize[] {
  if (!layer) return [];
  return Array.from(layer.children as HTMLCollectionOf<HTMLElement>, (el) => {
    const { left, right } = measureLabel(el, 0);
    const style = getComputedStyle(el);
    return {
      left,
      right,
      fixed: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
    };
  });
}
