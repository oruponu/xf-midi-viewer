import { GM_SYSTEM_ON, XG_SYSTEM_ON } from '../midi/sysex.ts';
import type { MidiOutputLike } from '../player/messages.ts';
import type { HiddenLatencyLike } from './hiddenLatency.ts';

export const STALL_THRESHOLD_SECONDS = 0.25;
export const CLOCK_START_TIMEOUT_MS = 3000;
export const CLOCK_START_POLL_MS = 10;
export const CLOCK_STEADY_WINDOW_MS = 100;
export const CLOCK_CHECK_GAP_MS = 150;
export const CLOCK_SLEEP_GAP_MS = 3000;
export const CLOCK_CATCH_UP_MS = 100;

const CLOCK_START_FAILURE_MESSAGE = '出力が時間内に始まりませんでした';
const STEADY_RATE_MIN = 0.5;
const STEADY_RATE_MAX = 1.5;

export interface SynthLike {
  sendMessage(
    message: Iterable<number>,
    channelOffset?: number,
    eventOptions?: { time: number },
  ): void;
}

export interface AudioClockLike {
  readonly currentTime: number;
  readonly state: string;
  readonly outputLatency?: number;
  readonly baseLatency?: number;
}

export interface GainParamLike {
  cancelScheduledValues(startTime: number): unknown;
  setValueAtTime(value: number, startTime: number): unknown;
}

export interface BuiltinSynthOutputOptions {
  synth: SynthLike;
  clock: AudioClockLike;
  gain: GainParamLike;
  now?: () => number;
  onStall?: (stalledAtMs: number) => void;
  processingLatency?: number;
  hiddenLatency?: HiddenLatencyLike;
}

export function toContextTime(timestampMs: number, anchorSeconds: number): number {
  return timestampMs / 1000 + anchorSeconds;
}

export interface WaitForClockStartOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export async function waitForClockStart(
  clock: AudioClockLike,
  options: WaitForClockStartOptions = {},
): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startTime = clock.currentTime;
  const deadline = now() + CLOCK_START_TIMEOUT_MS;
  while (clock.currentTime <= startTime) {
    if (now() >= deadline) throw new Error(CLOCK_START_FAILURE_MESSAGE);
    await sleep(CLOCK_START_POLL_MS);
  }
}

export async function waitForClockTime(
  clock: AudioClockLike,
  time: number,
  options: WaitForClockStartOptions = {},
): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + CLOCK_START_TIMEOUT_MS;
  while (clock.currentTime < time) {
    if (now() >= deadline) throw new Error(CLOCK_START_FAILURE_MESSAGE);
    await sleep(CLOCK_START_POLL_MS);
  }
}

// After a resume, WebKit can render one quantum and then freeze for about a second before
// catching up in a burst, so a single advance does not mean the clock is running.
export async function waitForSteadyClock(
  clock: AudioClockLike,
  options: WaitForClockStartOptions = {},
): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + CLOCK_START_TIMEOUT_MS;
  let windowStart = now();
  let windowTime = clock.currentTime;
  for (;;) {
    await sleep(CLOCK_START_POLL_MS);
    const elapsedMs = now() - windowStart;
    if (elapsedMs >= CLOCK_STEADY_WINDOW_MS) {
      const rate = ((clock.currentTime - windowTime) * 1000) / elapsedMs;
      if (rate >= STEADY_RATE_MIN && rate <= STEADY_RATE_MAX) return;
      windowStart = now();
      windowTime = clock.currentTime;
    }
    if (now() >= deadline) throw new Error(CLOCK_START_FAILURE_MESSAGE);
  }
}

export class BuiltinSynthOutput implements MidiOutputLike {
  private readonly synth: SynthLike;
  private readonly clock: AudioClockLike;
  private readonly gain: GainParamLike;
  private readonly now: () => number;
  private readonly onStall: (stalledAtMs: number) => void;
  private readonly processingLatency: number;
  private readonly hiddenLatency: HiddenLatencyLike;
  private anchor = 0;
  private anchorLead = 0;
  private lastQueuedTime = 0;
  private lastClockCheckMs = 0;
  private trustClockAtMs = 0;
  private active = false;
  private resetPending = true;

  constructor(options: BuiltinSynthOutputOptions) {
    this.synth = options.synth;
    this.clock = options.clock;
    this.gain = options.gain;
    this.now = options.now ?? (() => performance.now());
    this.onStall = options.onStall ?? (() => {});
    this.processingLatency = options.processingLatency ?? 0;
    this.hiddenLatency = options.hiddenLatency ?? { seconds: 0 };
  }

  get isActive(): boolean {
    return this.active;
  }

  get queuedUntil(): number {
    return this.lastQueuedTime;
  }

  send(data: number[], timestamp?: number): void {
    if (!this.active) return;
    const time = toContextTime(timestamp ?? this.now(), this.anchor);
    if (this.isClockStalled()) {
      this.stall();
      return;
    }
    this.synth.sendMessage(data, 0, { time });
    if (time > this.lastQueuedTime) this.lastQueuedTime = time;
  }

  // spessasynth cannot cancel scheduled messages.
  muteUntil(timestampMs: number): void {
    if (!this.active) return;
    const current = this.clock.currentTime;
    const until = toContextTime(timestampMs, this.anchor);
    this.gain.cancelScheduledValues(current);
    if (until > current) this.gain.setValueAtTime(0, current);
    if (until !== Infinity) this.gain.setValueAtTime(1, Math.max(current, until));
  }

  requestReset(): void {
    this.resetPending = true;
  }

  latencyMs(): number {
    return (
      (hardwareLatencySeconds(this.clock) +
        this.processingLatency +
        this.hiddenLatency.seconds +
        this.anchorLead) *
      1000
    );
  }

  notifyStateChange(): void {
    if (this.active && this.clock.state !== 'running') this.stall();
  }

  checkClock(): void {
    if (this.active && this.isClockStalled()) this.stall();
  }

  halt(): void {
    if (this.active) this.stall();
  }

  // Muted so that voices still held when the context suspends stay silent after a resume.
  // Messages dropped while inactive (e.g. the reset on opening a file) are made up for by
  // resetting on the next activate().
  deactivate(): void {
    this.active = false;
    this.resetPending = true;
    this.mute();
  }

  activate(): void {
    const current = this.clock.currentTime;
    const drainUntil = Math.max(current, this.lastQueuedTime);
    this.gain.cancelScheduledValues(current);
    if (drainUntil > current) this.gain.setValueAtTime(0, current);
    this.gain.setValueAtTime(1, drainUntil);
    for (let channel = 0; channel < 16; channel += 1) {
      this.synth.sendMessage([0xb0 | channel, 120, 0], 0, { time: drainUntil });
      this.synth.sendMessage([0xb0 | channel, 123, 0], 0, { time: drainUntil });
    }
    if (this.resetPending) {
      this.synth.sendMessage(GM_SYSTEM_ON, 0, { time: drainUntil });
      this.synth.sendMessage(XG_SYSTEM_ON, 0, { time: drainUntil });
      this.resetPending = false;
    }
    this.lastQueuedTime = drainUntil;
    this.anchor = drainUntil - this.now() / 1000;
    this.anchorLead = drainUntil - current;
    this.lastClockCheckMs = this.now();
    this.trustClockAtMs = 0;
    this.active = true;
  }

  private isClockStalled(): boolean {
    if (this.clock.state !== 'running') return true;
    const now = this.now();
    const gapMs = now - this.lastClockCheckMs;
    // Firefox does not update currentTime while the main thread is blocked.
    // The clock does not catch up after the computer sleeps.
    if (gapMs >= CLOCK_CHECK_GAP_MS && gapMs < CLOCK_SLEEP_GAP_MS) {
      this.trustClockAtMs = now + CLOCK_CATCH_UP_MS;
    }
    this.lastClockCheckMs = now;
    const expected = toContextTime(now, this.anchor) - this.anchorLead;
    if (expected - this.clock.currentTime < STALL_THRESHOLD_SECONDS) return false;
    return now >= this.trustClockAtMs;
  }

  private stall(): void {
    this.active = false;
    this.resetPending = true;
    this.mute();
    this.onStall((this.clock.currentTime - this.anchor) * 1000);
  }

  private mute(): void {
    const current = this.clock.currentTime;
    this.gain.cancelScheduledValues(current);
    this.gain.setValueAtTime(0, current);
  }
}

function hardwareLatencySeconds(clock: AudioClockLike): number {
  if (typeof clock.outputLatency === 'number') return clock.outputLatency;
  if (typeof clock.baseLatency === 'number') return clock.baseLatency;
  return 0;
}
