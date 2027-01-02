import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { usePlaybackPosition } from '../hooks/usePlaybackPosition.ts';
import { isPlaybackAdvance } from '../lib/player/advance.ts';
import {
  KEY_SHIFT_MAX,
  KEY_SHIFT_MIN,
  KEY_SHIFT_STEP,
  PLAYBACK_RATE_MAX,
  PLAYBACK_RATE_MIN,
  PLAYBACK_RATE_STEP,
} from '../lib/player/scheduler.ts';
import type { PlaybackScheduler } from '../lib/player/scheduler.ts';
import { keyShiftAt } from '../lib/smf/fixedKey.ts';
import type { KeyShiftChange } from '../lib/smf/fixedKey.ts';
import { secondsToTick } from '../lib/smf/playback.ts';
import type { PlaybackSequence } from '../lib/smf/playback.ts';
import {
  formatKeySignature,
  positionWidths,
  shiftKeySignature,
  tickToBarBeat,
} from '../lib/smf/timing.ts';
import type { KeySignature, SmfTiming } from '../lib/smf/timing.ts';
import { AccidentalText } from './AccidentalText.tsx';

const FIXED_KEY_NOTICE_MS = 4000;
const SEEK_KEY_STEP_SECONDS = 5;
const SEEK_KEY_DIRECTIONS: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
};

interface PlaybackPanelProps {
  sequence: PlaybackSequence;
  timing: SmfTiming;
  scheduler: PlaybackScheduler;
  isPlaying: boolean;
  playbackRate: number;
  keyShift: number;
  keyShifts: readonly KeyShiftChange[];
  isKeyFixed: boolean;
  outputReady: boolean;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  partCount: number;
  isPartPanelOpen: boolean;
  partPanelId: string;
  onTogglePartPanel: () => void;
}

export function PlaybackPanel({
  sequence,
  timing,
  scheduler,
  isPlaying,
  playbackRate,
  keyShift,
  keyShifts,
  isKeyFixed,
  outputReady,
  onPlay,
  onPause,
  onStop,
  partCount,
  isPartPanelOpen,
  partPanelId,
  onTogglePartPanel,
}: PlaybackPanelProps) {
  const hasMidiMessages = sequence.midiMessages.length > 0 && sequence.durationSeconds > 0;
  const canPlay = hasMidiMessages && outputReady;

  return (
    <section
      className={timing.ppq > 0 ? 'playback-panel' : 'playback-panel playback-panel--no-bars'}
      aria-label="再生バー"
    >
      <div className="playback-controls">
        <button
          className="transport-button primary"
          type="button"
          disabled={!canPlay}
          aria-label={isPlaying ? '一時停止' : '再生'}
          title={isPlaying ? '一時停止' : '再生'}
          onClick={() => {
            if (isPlaying) onPause();
            else onPlay();
          }}
        >
          {isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          className="transport-button"
          type="button"
          disabled={!canPlay}
          aria-label="停止"
          title="停止"
          onClick={onStop}
        >
          <StopIcon />
        </button>
      </div>

      <PlaybackReadout
        sequence={sequence}
        timing={timing}
        scheduler={scheduler}
        playbackRate={playbackRate}
        keyShift={keyShift}
        keyShifts={keyShifts}
        isKeyFixed={isKeyFixed}
        canPlay={canPlay}
        partCount={partCount}
        isPartPanelOpen={isPartPanelOpen}
        partPanelId={partPanelId}
        onTogglePartPanel={onTogglePartPanel}
      />
    </section>
  );
}

interface PlaybackReadoutProps {
  sequence: PlaybackSequence;
  timing: SmfTiming;
  scheduler: PlaybackScheduler;
  playbackRate: number;
  keyShift: number;
  keyShifts: readonly KeyShiftChange[];
  isKeyFixed: boolean;
  canPlay: boolean;
  partCount: number;
  isPartPanelOpen: boolean;
  partPanelId: string;
  onTogglePartPanel: () => void;
}

function PlaybackReadout({
  sequence,
  timing,
  scheduler,
  playbackRate,
  keyShift,
  keyShifts,
  isKeyFixed,
  canPlay,
  partCount,
  isPartPanelOpen,
  partPanelId,
  onTogglePartPanel,
}: PlaybackReadoutProps) {
  const playbackSeconds = usePlaybackPosition(scheduler, (seconds) => seconds);
  const [dragSeconds, setDragSeconds] = useState<number | null>(null);
  const positionSeconds = dragSeconds ?? playbackSeconds;
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const isDraggingRef = useRef(false);
  const [fixedKeyNotice, setFixedKeyNotice] = useState(() => ({
    sequence,
    visible: isKeyFixed,
  }));
  if (fixedKeyNotice.sequence !== sequence) {
    setFixedKeyNotice({ sequence, visible: isKeyFixed });
  } else if (fixedKeyNotice.visible && !isKeyFixed) {
    setFixedKeyNotice({ sequence, visible: false });
  }

  useEffect(() => {
    isDraggingRef.current = dragSeconds !== null;
  }, [dragSeconds]);

  useEffect(() => {
    if (!fixedKeyNotice.visible) return;
    const handle = window.setTimeout(
      () => setFixedKeyNotice((notice) => ({ ...notice, visible: false })),
      FIXED_KEY_NOTICE_MS,
    );
    return () => window.clearTimeout(handle);
  }, [fixedKeyNotice]);

  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    const commit = () => {
      scheduler.seek(slider.valueAsNumber);
      setDragSeconds(null);
    };
    const cancel = () => setDragSeconds(null);
    slider.addEventListener('change', commit);
    slider.addEventListener('pointercancel', cancel);
    slider.addEventListener('blur', cancel);
    return () => {
      slider.removeEventListener('change', commit);
      slider.removeEventListener('pointercancel', cancel);
      slider.removeEventListener('blur', cancel);
    };
  }, [scheduler]);

  const durationLabel = formatTime(sequence.durationSeconds);
  const progress = sequence.durationSeconds > 0 ? positionSeconds / sequence.durationSeconds : 0;
  const tempoBpm = useMemo(() => {
    if (sequence.tempos.length === 0) return null;
    let segment = sequence.tempos[0]!;
    for (const t of sequence.tempos) {
      if (t.seconds <= positionSeconds) segment = t;
      else break;
    }
    return Math.round(segment.bpm * playbackRate);
  }, [playbackRate, positionSeconds, sequence.tempos]);
  const canDecreaseRate = playbackRate > PLAYBACK_RATE_MIN + 1e-6;
  const canIncreaseRate = playbackRate < PLAYBACK_RATE_MAX - 1e-6;
  const isRateModified = Math.abs(playbackRate - 1) > 1e-6;
  const playbackRateLabel = `×${playbackRate.toFixed(1)}`;
  const barBeat = useMemo(
    () => tickToBarBeat(secondsToTick(positionSeconds, sequence), timing),
    [positionSeconds, sequence, timing],
  );
  const widths = useMemo(() => positionWidths(timing, sequence.durationTicks), [sequence, timing]);
  const currentKeyShift = useMemo(
    () => keyShiftAt(secondsToTick(positionSeconds, sequence), keyShifts),
    [keyShifts, positionSeconds, sequence],
  );
  const keyLabel = useMemo(() => {
    const signature = keySignatureAt(positionSeconds, sequence, timing);
    if (!signature) return null;
    return formatKeySignature(
      currentKeyShift === 0 ? signature : shiftKeySignature(signature, currentKeyShift),
    );
  }, [currentKeyShift, positionSeconds, sequence, timing]);
  const canDecreaseShift = !isKeyFixed && keyShift > KEY_SHIFT_MIN;
  const canIncreaseShift = !isKeyFixed && keyShift < KEY_SHIFT_MAX;
  const isShiftModified = currentKeyShift !== 0;
  const keyShiftLabel = currentKeyShift > 0 ? `+${currentKeyShift}` : String(currentKeyShift);
  const timeSigLabel = useMemo(
    () => timeSignatureLabelAt(positionSeconds, sequence, timing),
    [positionSeconds, sequence, timing],
  );
  const keyIdentityAt = useCallback(
    (seconds: number) => {
      const signature = keySignatureAt(seconds, sequence, timing);
      return signature ? formatKeySignature(signature) : null;
    },
    [sequence, timing],
  );
  const timeSigIdentityAt = useCallback(
    (seconds: number) => timeSignatureLabelAt(seconds, sequence, timing),
    [sequence, timing],
  );
  const keyPulse = useChangePulse(scheduler, keyIdentityAt, isDraggingRef);
  const timeSigPulse = useChangePulse(scheduler, timeSigIdentityAt, isDraggingRef);

  return (
    <>
      {barBeat && widths && (
        <>
          <span
            className={
              widths.bar >= 4 ? 'playback-position playback-position--long' : 'playback-position'
            }
            title="現在の再生位置"
          >
            <span className="playback-position-number" style={{ minWidth: `${widths.bar}ch` }}>
              {barBeat.bar}
            </span>
            <span className="playback-position-unit">小節</span>
            <span className="playback-position-number" style={{ minWidth: `${widths.beat}ch` }}>
              {barBeat.beat}
            </span>
            <span className="playback-position-unit">拍</span>
          </span>
          {timeSigLabel && (
            <span className="playback-time-sig" title="現在の拍子">
              {timeSigPulse > 0 && (
                <span key={timeSigPulse} className="playback-pulse" aria-hidden="true" />
              )}
              <span className="playback-time-sig-label">拍子</span>
              <span
                className="playback-time-sig-value"
                style={{ minWidth: `${widths.timeSignature}ch` }}
              >
                {timeSigLabel}
              </span>
            </span>
          )}
          {tempoBpm !== null && (
            <span className="playback-tempo" title="現在のテンポ（倍率適用後）">
              <span className="playback-tempo-header">
                <span className="playback-tempo-label">テンポ</span>
                <span
                  className={
                    isRateModified
                      ? 'playback-tempo-value playback-tempo-value--modified'
                      : 'playback-tempo-value'
                  }
                >
                  {tempoBpm}
                </span>
              </span>
              <span className="playback-tempo-rate">
                <button
                  type="button"
                  className="playback-rate-button"
                  aria-label="倍率を下げる"
                  title="倍率を下げる"
                  disabled={!canDecreaseRate}
                  onClick={() => scheduler.setPlaybackRate(playbackRate - PLAYBACK_RATE_STEP)}
                >
                  <ChevronDownIcon />
                </button>
                <span className="playback-rate-value">{playbackRateLabel}</span>
                <button
                  type="button"
                  className="playback-rate-button"
                  aria-label="倍率を上げる"
                  title="倍率を上げる"
                  disabled={!canIncreaseRate}
                  onClick={() => scheduler.setPlaybackRate(playbackRate + PLAYBACK_RATE_STEP)}
                >
                  <ChevronUpIcon />
                </button>
              </span>
            </span>
          )}
          <span
            className="playback-key"
            title={isKeyFixed ? 'キーを C / Am に固定中' : '現在のキー（移調適用後）'}
          >
            {keyPulse > 0 && <span key={keyPulse} className="playback-pulse" aria-hidden="true" />}
            <span className="playback-key-notice-region" role="status">
              {fixedKeyNotice.visible && (
                <button
                  type="button"
                  className="playback-key-notice"
                  onClick={() => setFixedKeyNotice((notice) => ({ ...notice, visible: false }))}
                >
                  キーを C / Am に固定中
                </button>
              )}
            </span>
            <span className="playback-key-header">
              <span className="playback-key-label">キー</span>
              <span
                className={
                  isShiftModified
                    ? 'playback-key-value playback-key-value--modified'
                    : 'playback-key-value'
                }
              >
                {keyLabel ? <AccidentalText text={keyLabel} /> : '—'}
              </span>
            </span>
            <span className="playback-key-shift">
              <button
                type="button"
                className="playback-rate-button"
                aria-label="移調を下げる"
                title="移調を下げる"
                disabled={!canDecreaseShift}
                onClick={() => scheduler.setKeyShift(keyShift - KEY_SHIFT_STEP)}
              >
                <ChevronDownIcon />
              </button>
              <span className="playback-rate-value">{keyShiftLabel}</span>
              <button
                type="button"
                className="playback-rate-button"
                aria-label="移調を上げる"
                title="移調を上げる"
                disabled={!canIncreaseShift}
                onClick={() => scheduler.setKeyShift(keyShift + KEY_SHIFT_STEP)}
              >
                <ChevronUpIcon />
              </button>
            </span>
          </span>
        </>
      )}

      <div className="playback-timeline">
        <span className="timecode" style={{ minWidth: `${durationLabel.length}ch` }}>
          {formatTime(positionSeconds)}
        </span>
        <input
          ref={sliderRef}
          aria-label="再生位置"
          type="range"
          min="0"
          max={Math.max(0, sequence.durationSeconds)}
          step="0.01"
          value={Math.min(positionSeconds, sequence.durationSeconds)}
          aria-valuetext={`${formatTime(positionSeconds)} / ${durationLabel}`}
          disabled={!canPlay}
          style={progressStyle(progress)}
          onChange={(e) => setDragSeconds(e.currentTarget.valueAsNumber)}
          onKeyDown={(e) => {
            const direction = SEEK_KEY_DIRECTIONS[e.key];
            if (direction === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
            e.preventDefault();
            scheduler.seek(positionSeconds + direction * SEEK_KEY_STEP_SECONDS);
            setDragSeconds(null);
          }}
        />
        <span className="timecode">{durationLabel}</span>
      </div>
      <PartPanelButton
        scheduler={scheduler}
        disabled={partCount === 0}
        expanded={isPartPanelOpen}
        controls={partPanelId}
        onClick={onTogglePartPanel}
      />
    </>
  );
}

function PartPanelButton({
  scheduler,
  disabled,
  expanded,
  controls,
  onClick,
}: {
  scheduler: PlaybackScheduler;
  disabled: boolean;
  expanded: boolean;
  controls: string;
  onClick: () => void;
}) {
  const { mutedChannels, soloChannels } = useSyncExternalStore(
    scheduler.subscribe,
    scheduler.getState,
  );
  const hasMask = mutedChannels !== 0 || soloChannels !== 0;
  const label = hasMask ? 'パート (ミュートまたはソロあり)' : 'パート';
  return (
    <button
      type="button"
      className="transport-button part-panel-button"
      disabled={disabled}
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      onClick={onClick}
    >
      <MixerIcon />
      {hasMask && <span className="part-panel-button-dot" aria-hidden="true" />}
    </button>
  );
}

function useChangePulse(
  scheduler: PlaybackScheduler,
  identityAt: (seconds: number) => string | null,
  isDraggingRef: RefObject<boolean>,
): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let previousSeconds = scheduler.getPositionSnapshot();
    let previousIdentity = identityAt(previousSeconds);
    return scheduler.subscribe(() => {
      const seconds = scheduler.getPositionSnapshot();
      const identity = identityAt(seconds);
      if (
        previousIdentity !== null &&
        identity !== null &&
        identity !== previousIdentity &&
        scheduler.getState().isPlaying &&
        !isDraggingRef.current &&
        isPlaybackAdvance(previousSeconds, seconds)
      ) {
        setCount((c) => c + 1);
      }
      previousSeconds = seconds;
      previousIdentity = identity;
    });
  }, [scheduler, identityAt, isDraggingRef]);

  return count;
}

function keySignatureAt(
  seconds: number,
  sequence: PlaybackSequence,
  timing: SmfTiming,
): KeySignature | null {
  if (timing.keySignatures.length === 0) return null;
  const tick = secondsToTick(seconds, sequence);
  let current = timing.keySignatures[0]!;
  for (const change of timing.keySignatures) {
    if (change.tick <= tick) current = change;
    else break;
  }
  return current.signature;
}

function timeSignatureLabelAt(
  seconds: number,
  sequence: PlaybackSequence,
  timing: SmfTiming,
): string | null {
  if (timing.timeSignatures.length === 0) return null;
  const tick = secondsToTick(seconds, sequence);
  let current = timing.timeSignatures[0]!;
  for (const change of timing.timeSignatures) {
    if (change.tick <= tick) current = change;
    else break;
  }
  return `${current.signature.numerator}/${current.signature.denominator}`;
}

function PlayIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M4 3.2c0-.7.8-1.1 1.4-.7l7.2 4.8c.5.4.5 1.1 0 1.4L5.4 13.5c-.6.4-1.4 0-1.4-.7V3.2Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="4" y="3" width="3" height="10" rx="0.6" />
      <rect x="9" y="3" width="3" height="10" rx="0.6" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="3.5" y="3.5" width="9" height="9" rx="0.8" />
    </svg>
  );
}

function MixerIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 4v5M6 13v7M12 4v9M12 17v3M18 4v3M18 11v9" />
      <circle cx="6" cy="11" r="2" />
      <circle cx="12" cy="15" r="2" />
      <circle cx="18" cy="9" r="2" />
    </svg>
  );
}

function ChevronUpIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 7.5 6 4l3.5 3.5" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 4.5 6 8l3.5-3.5" />
    </svg>
  );
}

function progressStyle(value: number): CSSProperties {
  return {
    '--progress': `${Math.max(0, Math.min(1, value)) * 100}%`,
  } as CSSProperties;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const whole = Math.floor(seconds);
  const min = Math.floor(whole / 60);
  const sec = whole % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}
