import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PlaybackScheduler } from '../lib/player/scheduler.ts';
import type { ChannelPart } from '../lib/smf/channelVoices.ts';
import type { KeyShiftChange } from '../lib/smf/fixedKey.ts';
import { secondsToTick, tickToSeconds } from '../lib/smf/playback.ts';
import type { PlaybackSequence } from '../lib/smf/playback.ts';
import type { SmfTiming } from '../lib/smf/timing.ts';
import { formatChordLabel } from '../lib/xf/chordLabel.ts';
import type { LyricSyllable } from '../lib/xf/lyrics.ts';
import type { ChordMessage, RehearsalMessage } from '../lib/xf/types.ts';
import { placeChords } from '../lib/score/chords.ts';
import { fitPages } from '../lib/score/fit.ts';
import { barAtX, buildGeometry, staffOverhang, tickToX, xToTick } from '../lib/score/geometry.ts';
import type { BarGeometry, LabelRow } from '../lib/score/geometry.ts';
import {
  assignLyrics,
  lyricAnchorTicks,
  lyricStaffIndexes,
  placeLyrics,
  visibleSyllables,
} from '../lib/score/lyrics.ts';
import type { PlacedLyric } from '../lib/score/lyrics.ts';
import { buildScoreModel } from '../lib/score/notation.ts';
import type { NamedTick, ScoreStaff } from '../lib/score/notation.ts';
import {
  createWheelPager,
  dragAxis,
  dragSlide,
  pageIndexAt,
  pageStartTick,
  pageViewStart,
  releaseTurn,
  settleSlide,
  turnPage,
  wheelTurn,
} from '../lib/score/pages.ts';
import type { ScorePage } from '../lib/score/pages.ts';
import { buildStaffRows, rowRange } from '../lib/score/rows.ts';
import { useMediaQuery } from '../hooks/useMediaQuery.ts';
import {
  momentumOffset,
  momentumSpeed,
  releaseVelocity,
  SAMPLE_WINDOW_MS,
} from '../lib/momentum.ts';
import type { MotionSample } from '../lib/momentum.ts';
import {
  measureKeyChange,
  measurePrefix,
  measureSignature,
  measureStemReach,
  SCALE,
  STAFF_CENTER,
  STAFF_GAP,
  TOP,
} from './scoreCell.ts';
import { createCellLayer, HOST_PAD } from './scoreCellLayer.ts';
import type { CellRange } from './scoreCellLayer.ts';
import { createSheetFactory } from './scoreSheet.ts';
import type { RowWindow, ScoreSheet } from './scoreSheet.ts';
import { CHORD_BAND_PX, CHORD_GAP_PX, measureChords } from './scoreChords.ts';
import { LYRIC_BAND_PX, LYRIC_GAP_PX, measureLyrics } from './scoreLyrics.ts';

const LABEL_WIDTH = 120;
const PLAYHEAD_RATIO = 0.25;
const FRAME_BUDGET_MS = 6;
const PLACEHOLDER_BUDGET_MS = 4;
const BOTTOM_ROOM = 30;
const HALF_STAFF = 20;
const NOTE_MARGIN = 10;
// Room the frame leaves above the first staff's top line and below the last staff's bottom line.
const ROOM_ABOVE = TOP + STAFF_CENTER - HALF_STAFF;
const ROOM_BELOW = STAFF_GAP - STAFF_CENTER - HALF_STAFF + BOTTOM_ROOM;
// Extra width rendered beyond the visible area on each side, in score units.
const RENDER_MARGIN = 200;
// A barline is drawn right of its x, so the last one on a page needs this room past its bar.
const BARLINE_WIDTH = 1;
const DRAG_THRESHOLD_PX = 5;
const WHEEL_LINE_PX = 16;
const GLIDE_MS = 250;
const SETTLE_MS = 200;
const WHEEL_TURN_MS = 250;
// In client pixels per millisecond.
const COAST_START_SPEED = 0.1;
const COAST_STOP_SPEED = 0.02;
// Short screens, such as phones in landscape, show the whole score view smaller. Inside the zoom,
// styles and clientWidth are in the view's own pixels; events and getBoundingClientRect are in
// screen pixels, which are SHORT_SCREEN_ZOOM times as large.
const SHORT_SCREEN_QUERY = '(max-height: 500px)';
const SHORT_SCREEN_ZOOM = 0.75;

type DragSource = 'mouse' | 'pen' | 'touch';

type ScoreViewProps = {
  sequence: PlaybackSequence;
  timing: SmfTiming;
  parts: readonly ChannelPart[];
  rehearsals: readonly RehearsalMessage[];
  keyShifts: readonly KeyShiftChange[];
  scheduler: PlaybackScheduler;
  title: string;
  paged: boolean;
  syllables: readonly LyricSyllable[];
  // 1-based, as in the XF lyrics header.
  melodyChannels: readonly number[];
  chords: readonly ChordMessage[];
  chordDegrees: boolean;
};

const NO_WIDTHS: readonly number[] = [];

// The tabs share the page's scroll position, so the score keeps its own for each song.
const savedScrollY = new WeakMap<PlaybackSequence, number>();

interface LabelPlacement {
  staff: ScoreStaff;
  first: number;
  count: number;
}

// The lower staff of a grand staff shares the label of the staff above it.
function labelPlacements(staves: readonly ScoreStaff[]): LabelPlacement[] {
  const out: LabelPlacement[] = [];
  staves.forEach((staff, si) => {
    const last = out.at(-1);
    if (staff.continuation && last) last.count += 1;
    else out.push({ staff, first: si, count: 1 });
  });
  return out;
}

function labelIndexAt(labels: readonly NamedTick[], tick: number): number {
  return labels.findLastIndex((l) => l.tick <= tick);
}

// Before a staff's first note: pitched and drum staves name the voice they will start with,
// percussion staves stay generic rather than naming an instrument that has not played yet.
function labelText(staff: ScoreStaff, index: number): string {
  const label = staff.labels[index] ?? (staff.kind === 'percussion' ? undefined : staff.labels[0]);
  return `${staff.channel + 1}: ${label?.name ?? 'Perc.'}`;
}

export function ScoreView({
  sequence,
  timing,
  parts,
  rehearsals,
  keyShifts,
  scheduler,
  title,
  paged,
  syllables,
  melodyChannels,
  chords,
  chordDegrees,
}: ScoreViewProps) {
  const zoom = useMediaQuery(SHORT_SCREEN_QUERY) ? SHORT_SCREEN_ZOOM : 1;
  useLayoutEffect(() => {
    window.scrollTo(0, savedScrollY.get(sequence) ?? 0);
    return () => {
      savedScrollY.set(sequence, window.scrollY);
    };
  }, [sequence]);
  const model = useMemo(
    () =>
      buildScoreModel({
        sequence,
        timing,
        parts,
        sectionTicks: rehearsals.map((r) => r.tick),
        keyShifts,
      }),
    [sequence, timing, parts, rehearsals, keyShifts],
  );
  const placements = useMemo(() => labelPlacements(model.staves), [model]);
  const lyricStaves = useMemo(
    () => lyricStaffIndexes(model.staves, melodyChannels),
    [model, melodyChannels],
  );
  const hasLyricStaff = lyricStaves.length > 0;
  const shownChords = useMemo(() => (model.staves.length > 0 ? chords : []), [model, chords]);
  const chordLabels = useMemo(
    () => shownChords.map((c) => formatChordLabel(c, timing, keyShifts, chordDegrees)),
    [shownChords, timing, keyShifts, chordDegrees],
  );
  const hasChords = shownChords.length > 0;
  const shownSyllables = useMemo(
    () => (hasLyricStaff ? visibleSyllables(syllables) : []),
    [hasLyricStaff, syllables],
  );
  // The syllables under each lyric staff, as indexes into shownSyllables.
  const staffLyrics = useMemo(() => {
    const assigned = assignLyrics(model, lyricStaves, shownSyllables);
    const byStaff = new Map<number, number[]>();
    lyricStaves.forEach((si, i) => {
      if (assigned[i]!.length > 0) byStaff.set(si, assigned[i]!);
    });
    return byStaff;
  }, [model, lyricStaves, shownSyllables]);
  const rows = useMemo(
    () =>
      buildStaffRows(
        model.staves,
        STAFF_GAP,
        staffLyrics.size === 0
          ? null
          : {
              stems: new Map(
                [...staffLyrics.keys()].map((si) => [si, measureStemReach(model, si)]),
              ),
              height: LYRIC_BAND_PX / SCALE,
              staffBottom: TOP + STAFF_CENTER + HALF_STAFF,
              margin: NOTE_MARGIN,
            },
        hasChords ? CHORD_BAND_PX / SCALE : 0,
      ),
    [model, staffLyrics, hasChords],
  );
  // The frame clips its content, so it grows to fit notes far above or below the outer staves.
  const pad = useMemo(() => {
    const first = model.staves[0];
    const last = model.staves.at(-1);
    // A lyric band under the last staff already clears its low notes.
    const bandLast = rows.lyricTops.at(-1) != null;
    return {
      top: first ? Math.max(0, staffOverhang(first).above + NOTE_MARGIN - ROOM_ABOVE) : 0,
      bottom:
        last && !bandLast ? Math.max(0, staffOverhang(last).below + NOTE_MARGIN - ROOM_BELOW) : 0,
    };
  }, [model, rows]);
  // Syllable widths in score units. They change when a font the lyrics use finishes loading.
  const [lyricWidths, setLyricWidths] = useState(NO_WIDTHS);
  useLayoutEffect(() => {
    if (shownSyllables.length === 0) return;
    const measure = () => {
      const next = measureLyrics(shownSyllables).map((w) => w / SCALE);
      setLyricWidths((prev) =>
        prev.length === next.length && prev.every((w, i) => w === next[i]) ? prev : next,
      );
    };
    measure();
    document.fonts.addEventListener('loadingdone', measure);
    return () => document.fonts.removeEventListener('loadingdone', measure);
  }, [shownSyllables]);
  // Chord widths in score units.
  const [chordWidths, setChordWidths] = useState(NO_WIDTHS);
  useLayoutEffect(() => {
    if (chordLabels.length === 0) return;
    const measure = () => {
      const next = measureChords(chordLabels).map((w) => w / SCALE);
      setChordWidths((prev) =>
        prev.length === next.length && prev.every((w, i) => w === next[i]) ? prev : next,
      );
    };
    measure();
    document.fonts.addEventListener('loadingdone', measure);
    return () => document.fonts.removeEventListener('loadingdone', measure);
  }, [chordLabels]);
  // A paged score sizes each bar to what it holds, so its lyrics and chords take part. Rows whose
  // widths are not measured yet are left out until they are.
  const labelRows = useMemo<LabelRow[] | null>(() => {
    if (!paged) return null;
    const rows: LabelRow[] = [];
    if (lyricWidths.length === shownSyllables.length) {
      for (const [si, indexes] of staffLyrics) {
        rows.push({
          ticks: lyricAnchorTicks(
            model,
            si,
            indexes.map((i) => shownSyllables[i]!),
          ),
          widths: indexes.map((i) => lyricWidths[i]!),
          gap: LYRIC_GAP_PX / SCALE,
        });
      }
    }
    if (chordWidths.length === chordLabels.length) {
      rows.push({
        ticks: shownChords.map((c) => c.tick),
        widths: chordWidths,
        gap: CHORD_GAP_PX / SCALE,
      });
    }
    return rows;
  }, [
    paged,
    model,
    staffLyrics,
    shownSyllables,
    lyricWidths,
    shownChords,
    chordLabels,
    chordWidths,
  ]);
  const viewportRef = useRef<HTMLDivElement>(null);
  // Where a page starts, in CSS pixels: right of the clef and key signature column, whose cells
  // sit HOST_PAD inside it.
  const signaturePx = useMemo(() => HOST_PAD + measureSignature(model) * SCALE, [model]);
  const keyChangeWidths = useMemo(
    () => model.bars.map((_, bi) => measureKeyChange(model, bi)),
    [model],
  );
  // In CSS pixels; 0 until measured.
  const [viewportWidth, setViewportWidth] = useState(0);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!paged || !viewport) return;
    // clientWidth rounds, which may lay a page out past the edge.
    const measure = () => setViewportWidth(viewport.getBoundingClientRect().width / zoom);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [paged, model, zoom]);
  const baseGeometry = useMemo(
    () =>
      buildGeometry(
        model,
        (bi) => measurePrefix(model, bi),
        labelRows ? { labels: labelRows } : undefined,
      ),
    [model, labelRows],
  );
  // Pages are null for a scrolling score.
  const layout = useMemo<{ geometry: BarGeometry; pages: ScorePage[] | null }>(() => {
    if (!labelRows) return { geometry: baseGeometry, pages: null };
    if (viewportWidth === 0) return { geometry: baseGeometry, pages: [] };
    const pageWidth = (viewportWidth - signaturePx) / SCALE - BARLINE_WIDTH;
    return fitPages(baseGeometry, model.bars, labelRows, pageWidth, keyChangeWidths);
  }, [model, baseGeometry, labelRows, viewportWidth, signaturePx, keyChangeWidths]);
  const geometry = layout.geometry;
  const pageBars = useMemo(() => layout.pages?.map((p) => p.firstBar), [layout]);
  const lyricLayout = useMemo(() => {
    const byStaff = new Map<number, Map<number, PlacedLyric[]>>();
    if (lyricWidths.length !== shownSyllables.length) return { byStaff };
    for (const [si, indexes] of staffLyrics) {
      const placed = placeLyrics(
        model,
        geometry,
        si,
        indexes.map((i) => shownSyllables[i]!),
        indexes.map((i) => lyricWidths[i]!),
        LYRIC_GAP_PX / SCALE,
        pageBars,
      );
      const byBar = new Map<number, PlacedLyric[]>();
      for (const lyric of placed) {
        const list = byBar.get(lyric.bar);
        if (list) list.push(lyric);
        else byBar.set(lyric.bar, [lyric]);
      }
      byStaff.set(si, byBar);
    }
    return { byStaff };
  }, [model, geometry, pageBars, staffLyrics, shownSyllables, lyricWidths]);
  const chordLayout = useMemo(() => {
    const byBar = new Map<number, { x: number; label: string }[]>();
    if (chordWidths.length !== chordLabels.length) return { byBar };
    const placed = placeChords(
      model,
      geometry,
      shownChords.map((c) => c.tick),
      chordWidths,
      CHORD_GAP_PX / SCALE,
      pageBars,
    );
    placed.forEach((chord, i) => {
      const entry = { x: chord.x, label: chordLabels[i]! };
      const list = byBar.get(chord.bar);
      if (list) list.push(entry);
      else byBar.set(chord.bar, [entry]);
    });
    return { byBar };
  }, [model, geometry, pageBars, shownChords, chordLabels, chordWidths]);
  const hostRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const sheetsRef = useRef<HTMLDivElement>(null);
  const [labelKey, setLabelKey] = useState('');

  useEffect(() => {
    const host = hostRef.current;
    const viewport = viewportRef.current;
    const playhead = playheadRef.current;
    const sheetsHost = sheetsRef.current;
    if (!viewport) return;
    const context = {
      model,
      geometry,
      rows,
      padTop: pad.top,
      lyrics: lyricLayout.byStaff,
      chords: chordLayout.byBar,
    };
    const pages = layout.pages ?? [];
    const strip =
      host && playhead
        ? {
            host,
            playhead,
            cells: createCellLayer(host, { ...context, keyChangeWidths: null }, HOST_PAD),
          }
        : null;
    const makeSheet =
      sheetsHost &&
      createSheetFactory(sheetsHost, { ...context, keyChangeWidths, pages, signaturePx });
    const sheets = new Map<number, ScoreSheet>();
    const sheetEdge = document.createElement('div');
    sheetEdge.className = 'score-view-sheet-edge';
    sheetEdge.hidden = true;
    sheetsHost?.appendChild(sheetEdge);
    let raf = 0;
    const minX = tickToX(geometry, model.bars, 0);
    const maxX = tickToX(geometry, model.bars, Infinity);
    const clampX = (x: number) => Math.min(maxX, Math.max(minX, x));
    // The score x shown at the playhead line while scrolled by hand; null follows playback.
    let viewX: number | null = null;
    let shownX = minX;
    let lastPosition = scheduler.getPosition();
    // The page shown while paged through by hand; null follows playback.
    let viewPage: number | null = null;
    // How far the sheets are from rest, in the view's own pixels: below 0 the shown page has slid
    // left off the next one, above 0 the previous page has come in over it.
    let slide = 0;
    let settle: { from: number; startMs: number; durationMs: number } | null = null;
    const wheelPager = createWheelPager();
    let glide: { from: number; startMs: number } | null = null;
    let drag: {
      id: number;
      source: DragSource;
      press: MotionSample;
      lastClientY: number;
      startX: number;
      // Null until the pointer has moved; x turns the page, y does everything else.
      axis: 'x' | 'y' | null;
      // Playback or a seek took the page over.
      cancelled: boolean;
      // A press that stops a coast or a settling page only stops it.
      clickable: boolean;
      samples: MotionSample[];
    } | null = null;
    // Velocities are in client pixels per millisecond; vy scrolls the page.
    let coast: {
      startMs: number;
      vx: number;
      vy: number;
      fromX: number;
      scrolledY: number;
    } | null = null;

    const isPlaying = () => scheduler.getState().isPlaying;
    const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const scrollTo = (x: number) => {
      viewX = clampX(x);
      glide = null;
    };

    const playheadPage = () =>
      pageIndexAt(pages, geometry, model.bars, secondsToTick(scheduler.getPosition(), sequence));
    const shownPage = () => viewPage ?? playheadPage();
    const startSettle = (durationMs: number) => {
      if (reducedMotion()) slide = 0;
      settle = slide === 0 ? null : { from: slide, startMs: performance.now(), durationMs };
    };
    const finishSettle = () => {
      if (settle) slide = 0;
      settle = null;
    };
    const turn = (direction: 1 | -1, durationMs: number) => {
      finishSettle();
      const from = shownPage();
      const to = turnPage(pages, from, direction);
      if (to === from) return;
      viewPage = to;
      slide += direction * viewportWidth;
      startSettle(durationMs);
    };

    const wheelPixels = (e: WheelEvent, delta: number, page: number) =>
      delta *
      (e.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? WHEEL_LINE_PX
        : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? page
          : 1);

    const onWheel = (e: WheelEvent) => {
      coast = null;
      if (isPlaying()) return;
      if (paged) {
        const direction = wheelTurn(e.deltaX, e.deltaY, e.shiftKey);
        if (direction === 0) return;
        e.preventDefault();
        const delta = wheelPixels(
          e,
          e.deltaX !== 0 ? e.deltaX : e.deltaY,
          viewport.getBoundingClientRect().width,
        );
        // Shift and line or page deltas come from a mouse wheel, which turns in notches.
        const stepped = e.shiftKey || e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL;
        const step = wheelPager(delta, stepped, e.timeStamp);
        if (step !== 0 && !drag) turn(step, WHEEL_TURN_MS);
        return;
      }
      const horizontal = e.deltaX !== 0 ? e.deltaX : e.shiftKey ? e.deltaY : 0;
      if (horizontal === 0) return;
      e.preventDefault();
      const pixels = wheelPixels(e, horizontal, viewport.getBoundingClientRect().width);
      scrollTo((viewX ?? shownX) + pixels / (SCALE * zoom));
      // Cancelling the wheel also stops the page's vertical scroll.
      if (e.deltaX !== 0 && e.deltaY !== 0) {
        window.scrollBy(0, wheelPixels(e, e.deltaY, window.innerHeight));
      }
    };

    const endDrag = () => {
      drag = null;
      delete viewport.dataset.dragging;
    };
    const cancelDrag = () => {
      endDrag();
      startSettle(SETTLE_MS);
    };

    const startDrag = (
      id: number,
      source: DragSource,
      press: MotionSample,
      clickable = coast === null && settle === null,
    ) => {
      drag = {
        id,
        source,
        press,
        lastClientY: press.y,
        startX: viewX ?? shownX,
        axis: null,
        cancelled: false,
        clickable,
        samples: [],
      };
      coast = null;
      finishSettle();
    };

    const moveDrag = (sample: MotionSample) => {
      if (!drag) return;
      drag.samples.push(sample);
      while (sample.t - drag.samples[0]!.t > SAMPLE_WINDOW_MS) drag.samples.shift();
      const dx = sample.x - drag.press.x;
      const dy = sample.y - drag.press.y;
      if (!drag.axis) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        drag.axis = paged && !isPlaying() ? dragAxis(dx, dy) : 'y';
      }
      viewport.dataset.dragging = '';
      if (drag.axis === 'x') {
        if (drag.cancelled) return;
        const index = shownPage();
        slide = dragSlide(dx, viewportWidth * zoom, index > 0, index < pages.length - 1) / zoom;
        return;
      }
      // The browser already pans the page for touch and pen.
      if (drag.source === 'mouse') {
        window.scrollBy(0, drag.lastClientY - sample.y);
        drag.lastClientY = sample.y;
      }
      if (isPlaying() || paged) return;
      scrollTo(drag.startX - dx / (SCALE * zoom));
    };

    const startCoast = (
      samples: readonly MotionSample[],
      releasedAt: number,
      source: DragSource,
    ) => {
      if (reducedMotion()) return;
      const v = releaseVelocity(samples, releasedAt);
      const vx = isPlaying() || paged ? 0 : v.vx;
      const vy = source === 'mouse' ? v.vy : 0;
      if (Math.hypot(vx, vy) < COAST_START_SPEED) return;
      coast = { startMs: performance.now(), vx, vy, fromX: viewX ?? shownX, scrolledY: 0 };
    };

    const releaseSheet = (samples: readonly MotionSample[], releasedAt: number) => {
      const index = shownPage();
      const direction = releaseTurn(
        slide * zoom,
        releaseVelocity(samples, releasedAt).vx,
        viewportWidth * zoom,
        index > 0,
        index < pages.length - 1,
      );
      if (direction === 0) startSettle(SETTLE_MS);
      else turn(direction, SETTLE_MS);
    };

    const finishDrag = ({ t, x: clientX }: MotionSample) => {
      if (!drag) return;
      const { axis, cancelled, clickable, press, samples, source } = drag;
      endDrag();
      if (axis === 'x') {
        // A quick flick can send a single move, which has no speed without the press.
        if (!cancelled) releaseSheet(samples.length > 1 ? samples : [press, ...samples], t);
        return;
      }
      if (axis === 'y') {
        startCoast(samples, t, source);
        return;
      }
      if (!clickable || isPlaying()) return;
      const offset = (clientX - viewport.getBoundingClientRect().left) / zoom;
      let x: number;
      if (paged) {
        const page = pages[shownPage()];
        const start = page ? pageViewStart(page, geometry, keyChangeWidths) : 0;
        x = start + (offset - signaturePx) / SCALE;
        if (!page || x < start || x >= page.end) return;
      } else {
        x = shownX + (offset - viewport.clientWidth * PLAYHEAD_RATIO) / SCALE;
      }
      const bar = model.bars[barAtX(geometry, x)];
      if (!bar) return;
      const from = shownX;
      scheduler.seek(tickToSeconds(bar.startTick, sequence));
      lastPosition = scheduler.getPosition();
      viewX = null;
      viewPage = null;
      glide = paged || reducedMotion() ? null : { from, startMs: performance.now() };
    };

    // The event's own time: handlers run late while a new page is being drawn.
    const sampleOf = (e: Event, at: { clientX: number; clientY: number }): MotionSample => ({
      t: e.timeStamp,
      x: at.clientX,
      y: at.clientY,
    });
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.button !== 0 || drag) return;
      startDrag(e.pointerId, e.pointerType === 'pen' ? 'pen' : 'mouse', sampleOf(e, e));
      viewport.setPointerCapture(e.pointerId);
    };
    const isPointerDrag = (e: PointerEvent) =>
      drag !== null && drag.source !== 'touch' && drag.id === e.pointerId;
    const onPointerMove = (e: PointerEvent) => {
      if (isPointerDrag(e)) moveDrag(sampleOf(e, e));
    };
    const onPointerUp = (e: PointerEvent) => {
      if (isPointerDrag(e)) finishDrag(sampleOf(e, e));
    };
    const onPointerCancel = (e: PointerEvent) => {
      if (isPointerDrag(e)) cancelDrag();
    };

    // Touch leaves the vertical pan to the browser and reads touch events, which keep coming while
    // the page scrolls. Scrolling the page from script mid-touch makes iOS report touches off by the
    // scroll offset.
    const draggedTouch = (list: TouchList) =>
      drag?.source === 'touch'
        ? Array.from(list).find((t) => t.identifier === drag?.id)
        : undefined;
    const onTouchStart = (e: TouchEvent) => {
      // A second finger is a pinch, which the browser handles.
      if (e.touches.length > 1) {
        if (drag?.source === 'touch') cancelDrag();
        return;
      }
      const t = e.changedTouches[0];
      if (!t) return;
      if (!drag) {
        startDrag(t.identifier, 'touch', sampleOf(e, t));
      } else if (drag.source === 'pen' && !drag.axis) {
        // iOS also sends touch events for a pencil, which keep coming while the page scrolls.
        startDrag(t.identifier, 'touch', sampleOf(e, t), drag.clickable);
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      const t = draggedTouch(e.touches);
      if (t) moveDrag(sampleOf(e, t));
    };
    const onTouchEnd = (e: TouchEvent) => {
      const t = draggedTouch(e.changedTouches);
      if (t) finishDrag(sampleOf(e, t));
    };
    const onTouchCancel = (e: TouchEvent) => {
      if (draggedTouch(e.changedTouches)) cancelDrag();
    };

    viewport.addEventListener('wheel', onWheel, { passive: false });
    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('pointermove', onPointerMove);
    viewport.addEventListener('pointerup', onPointerUp);
    viewport.addEventListener('pointercancel', onPointerCancel);
    viewport.addEventListener('touchstart', onTouchStart, { passive: true });
    viewport.addEventListener('touchmove', onTouchMove, { passive: true });
    viewport.addEventListener('touchend', onTouchEnd);
    viewport.addEventListener('touchcancel', onTouchCancel);

    const showStrip = (
      frameStart: number,
      tick: number,
      playheadX: number,
      rowWindow: RowWindow,
      drawEnd: number,
    ): number | null => {
      if (!strip) return null;
      const viewWidth = viewport.clientWidth / SCALE;
      let x = viewX ?? playheadX;
      if (glide) {
        const t = (frameStart - glide.startMs) / GLIDE_MS;
        if (t >= 1) glide = null;
        else x = glide.from + (playheadX - glide.from) * (1 - (1 - t) ** 3);
      }
      shownX = x;
      strip.host.style.transform = `translate3d(${viewport.clientWidth * PLAYHEAD_RATIO - x * SCALE - HOST_PAD}px, 0, 0)`;
      strip.playhead.style.transform = `translate3d(${(playheadX - x) * SCALE}px, 0, 0)`;
      const viewFrom = x - viewWidth * PLAYHEAD_RATIO;
      const viewTo = x + viewWidth * (1 - PLAYHEAD_RATIO);
      const from = viewFrom - RENDER_MARGIN;
      const to = viewTo + RENDER_MARGIN;
      const range: CellRange = {
        from,
        to,
        keepFrom: from - viewWidth,
        keepTo: to + viewWidth,
        viewFrom,
        viewTo,
        near: x,
        ...rowWindow,
      };
      strip.cells.prune(range);
      strip.cells.drawInView(range, drawEnd);
      strip.cells.drawRest(range, drawEnd);
      strip.cells.drawPlaceholders(range, performance.now() + PLACEHOLDER_BUDGET_MS);
      return x === playheadX ? tick : xToTick(geometry, model.bars, x);
    };

    const sheetAt = (index: number) => {
      let sheet = sheets.get(index);
      if (!sheet && makeSheet && pages[index]) {
        sheet = makeSheet(index);
        sheets.set(index, sheet);
      }
      return sheet;
    };

    const showSheetEdge = (comesIn: boolean) => {
      sheetEdge.hidden = slide === 0;
      if (slide === 0) return;
      const leftEdge = slide > 0 && !comesIn;
      sheetEdge.dataset.side = leftEdge ? 'left' : 'right';
      const x = slide < 0 ? viewportWidth + slide : slide;
      sheetEdge.style.transform = `translate3d(${leftEdge ? `calc(${x}px - 100%)` : `${x}px`}, 0, 0)`;
    };

    const showSheets = (
      playing: boolean,
      tick: number,
      playheadX: number,
      rowWindow: RowWindow,
      drawEnd: number,
    ): number | null => {
      const playIndex = pageIndexAt(pages, geometry, model.bars, tick);
      const base = viewPage ?? playIndex;
      const page = pages[base];
      const current = sheetAt(base);
      if (!page || !current) return null;
      for (const [index, sheet] of sheets) {
        if (Math.abs(index - base) <= 1) continue;
        sheet.remove();
        sheets.delete(index);
      }
      const next = sheetAt(base + 1);
      // Playback never goes back a page, but the one it has just left can stay.
      const previous = playing ? sheets.get(base - 1) : sheetAt(base - 1);
      const uncovered = slide === 0 ? -1 : base + (slide < 0 ? 1 : -1);
      const comesIn = slide > 0 && base > 0;
      // Percentages, as the viewport can grow before the sheets are laid out again.
      previous?.place(comesIn ? `calc(${slide}px - 100%)` : '-100%', 3);
      current.place(comesIn ? '0px' : `${slide}px`, 2);
      // Nothing but the background shows left of the first page.
      next?.place(slide > 0 && !comesIn ? '100%' : '0px', 1);
      showSheetEdge(comesIn);
      for (const [index, sheet] of sheets)
        sheet.setPlayhead(index === playIndex ? playheadX : null);

      const following = base === playIndex;
      const nearOf = (index: number) => {
        const { start, end } = pages[index]!;
        if (index === base) return following ? Math.min(playheadX, end) : start;
        return index === uncovered ? end : start;
      };
      const layers = [base, base + 1, base - 1].flatMap((index) => {
        const sheet = sheets.get(index);
        return sheet
          ? [{ index, cells: sheet.cells, range: sheet.range(rowWindow, nearOf(index)) }]
          : [];
      });
      const inView = layers.filter(({ index }) => index === base || index === uncovered);
      for (const { cells, range } of layers) cells.prune(range);
      for (const { cells, range } of inView) cells.drawInView(range, drawEnd);
      for (const { index, cells, range } of layers) {
        if (index >= base || !playing) cells.drawRest(range, drawEnd);
      }
      for (const { cells, range } of inView) {
        cells.drawPlaceholders(range, performance.now() + PLACEHOLDER_BUDGET_MS);
      }
      return following ? tick : pageStartTick(page, geometry, model.bars);
    };

    const loop = () => {
      const frameStart = performance.now();
      const position = scheduler.getPosition();
      const playing = isPlaying();
      // Playing, or a seek from elsewhere, brings the view back to the playhead.
      if (position !== lastPosition || playing) {
        lastPosition = position;
        viewX = null;
        viewPage = null;
        glide = null;
        slide = 0;
        settle = null;
        if (drag?.axis === 'x') drag.cancelled = true;
        if (coast?.vx) coast = null;
      }
      if (settle) {
        slide = settleSlide(settle.from, frameStart - settle.startMs, settle.durationMs);
        if (slide === 0) settle = null;
      }
      if (coast) {
        const t = frameStart - coast.startMs;
        // A coast that reaches an edge stops there, so the next press can click.
        if (coast.vx) {
          const x = coast.fromX - momentumOffset(coast.vx, t) / (SCALE * zoom);
          viewX = clampX(x);
          if (viewX !== x) coast.vx = 0;
        }
        if (coast.vy) {
          const y = momentumOffset(coast.vy, t);
          const by = coast.scrolledY - y;
          const maxY = document.documentElement.scrollHeight - window.innerHeight;
          if ((by < 0 && window.scrollY <= 0) || (by > 0 && window.scrollY >= maxY)) coast.vy = 0;
          else window.scrollBy(0, by);
          coast.scrolledY = y;
        }
        const speed = Math.hypot(momentumSpeed(coast.vx, t), momentumSpeed(coast.vy, t));
        if (speed < COAST_STOP_SPEED) coast = null;
      }
      if (playing !== 'playing' in viewport.dataset) {
        if (playing) viewport.dataset.playing = '';
        else delete viewport.dataset.playing;
      }

      const tick = secondsToTick(position, sequence);
      const playheadX = tickToX(geometry, model.bars, tick);

      const top = viewport.getBoundingClientRect().top + pad.top * SCALE * zoom;
      const viewTop = -top / (SCALE * zoom);
      const viewBottom = (window.innerHeight - top) / (SCALE * zoom);
      const [firstRow, lastRow] = rowRange(rows, viewTop, viewBottom, 1);
      const [viewFirstRow, viewLastRow] = rowRange(rows, viewTop, viewBottom, 0);
      const rowWindow = { firstRow, lastRow, viewFirstRow, viewLastRow };

      const drawEnd = frameStart + FRAME_BUDGET_MS;
      const labelTick = strip
        ? showStrip(frameStart, tick, playheadX, rowWindow, drawEnd)
        : showSheets(playing, tick, playheadX, rowWindow, drawEnd);
      if (labelTick !== null) {
        setLabelKey(placements.map((p) => labelIndexAt(p.staff.labels, labelTick)).join(','));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      viewport.removeEventListener('wheel', onWheel);
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('pointermove', onPointerMove);
      viewport.removeEventListener('pointerup', onPointerUp);
      viewport.removeEventListener('pointercancel', onPointerCancel);
      viewport.removeEventListener('touchstart', onTouchStart);
      viewport.removeEventListener('touchmove', onTouchMove);
      viewport.removeEventListener('touchend', onTouchEnd);
      viewport.removeEventListener('touchcancel', onTouchCancel);
      delete viewport.dataset.dragging;
      delete viewport.dataset.playing;
      host?.replaceChildren();
      sheetsHost?.replaceChildren();
    };
  }, [
    model,
    geometry,
    layout,
    placements,
    rows,
    lyricLayout,
    chordLayout,
    pad,
    scheduler,
    sequence,
    paged,
    signaturePx,
    viewportWidth,
    keyChangeWidths,
    zoom,
  ]);

  if (model.staves.length === 0) {
    return (
      <div className="card empty-view">
        <h3>譜面にできる音がありません</h3>
      </div>
    );
  }

  const labelIndexes = labelKey ? labelKey.split(',').map(Number) : [];
  const height = (pad.top + TOP + rows.height + BOTTOM_ROOM + pad.bottom) * SCALE;
  return (
    <div className="card score-view" style={zoom === 1 ? undefined : { zoom }}>
      <div className="score-view-frame" style={{ height }}>
        <div className="score-view-labels" style={{ width: LABEL_WIDTH }}>
          {placements.map((p, i) => {
            const first = rows.tops[p.first]!;
            const last = rows.tops[p.first + p.count - 1]!;
            const centre = pad.top + (first + last) / 2 + TOP + STAFF_CENTER;
            return (
              <div key={p.first} className="score-view-label" style={{ top: centre * SCALE }}>
                {labelText(p.staff, labelIndexes[i] ?? -1)}
              </div>
            );
          })}
        </div>
        <div
          className="score-view-viewport"
          ref={viewportRef}
          role="img"
          aria-label={title ? `${title} の譜面` : '譜面'}
          style={{ left: LABEL_WIDTH }}
        >
          {paged ? (
            <div className="score-view-sheets" ref={sheetsRef} />
          ) : (
            <>
              <div
                className="score-view-svg"
                ref={hostRef}
                // A label in the last bar can run any distance past the end of the score, so the
                // host reaches as far beyond it as the viewport can show.
                style={{
                  width: `calc(${geometry.total * SCALE + HOST_PAD}px + ${100 / zoom}vw)`,
                  height,
                }}
              />
              <div
                className="score-view-playhead"
                ref={playheadRef}
                style={{ left: `${PLAYHEAD_RATIO * 100}%` }}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
