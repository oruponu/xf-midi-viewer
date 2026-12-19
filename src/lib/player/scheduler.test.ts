import { describe, expect, test } from 'bun:test';
import {
  clampKeyShift,
  clampPlaybackRate,
  firstMidiMessageIndexAtOrAfter,
  LOOKAHEAD_SECONDS,
  MidiScheduler,
  scheduleDueMidiMessages,
} from './scheduler.ts';
import type { Timers } from './scheduler.ts';
import type { MidiOutputLike } from './messages.ts';
import type { PlaybackMidiMessage, PlaybackSequence } from '../smf/playback.ts';

function msg(seconds: number, data: number[] = [0xc0, 0]): PlaybackMidiMessage {
  return { tick: Math.round(seconds * 960), seconds, data };
}

function drumMsg(seconds: number, data: number[]): PlaybackMidiMessage {
  return { ...msg(seconds, data), isDrum: true };
}

function noteOnsOf(sent: SentMessage[]): number[][] {
  return sent.filter((m) => (m.data[0]! & 0xf0) === 0x90).map((m) => m.data);
}

describe('scheduleDueMidiMessages', () => {
  test('advances past a failed message so the same message is not retried forever', () => {
    const messages: PlaybackMidiMessage[] = [
      { tick: 480, seconds: 0.5, data: [0x90, 60, 100] },
      { tick: 960, seconds: 1, data: [0x80, 60, 0] },
    ];
    const attempts: PlaybackMidiMessage[] = [];

    const result = scheduleDueMidiMessages(messages, 0, 0.45, 0.55, (message) => {
      attempts.push(message);
      return false;
    });

    expect(attempts).toEqual([messages[0]!]);
    expect(result).toEqual({ nextIndex: 1, failed: true });
  });

  test('skips live note-ons that are already in the past but keeps other messages', () => {
    const messages = [
      msg(0.1, [0x90, 60, 100]),
      msg(0.1, [0xb0, 7, 100]),
      msg(0.3, [0x90, 62, 100]),
      msg(0.5, [0x80, 62, 0]),
    ];
    const scheduled: number[][] = [];

    const result = scheduleDueMidiMessages(messages, 0, 0.2, 0.35, (m) => {
      scheduled.push(m.data);
      return true;
    });

    expect(scheduled).toEqual([
      [0xb0, 7, 100],
      [0x90, 62, 100],
    ]);
    expect(result).toEqual({ nextIndex: 3, failed: false });
  });
});

describe('clampPlaybackRate', () => {
  test('clamps to [0.5, 2.0], rounds to one decimal and falls back to 1 for NaN', () => {
    expect(clampPlaybackRate(3)).toBe(2);
    expect(clampPlaybackRate(0.1)).toBe(0.5);
    expect(clampPlaybackRate(1.26)).toBe(1.3);
    expect(clampPlaybackRate(Number.NaN)).toBe(1);
  });
});

describe('clampKeyShift', () => {
  test('clamps to [-6, 6], rounds to an integer and falls back to 0 for NaN', () => {
    expect(clampKeyShift(9)).toBe(6);
    expect(clampKeyShift(-7.6)).toBe(-6);
    expect(clampKeyShift(1.4)).toBe(1);
    expect(clampKeyShift(Number.NaN)).toBe(0);
  });
});

describe('firstMidiMessageIndexAtOrAfter', () => {
  const messages = [msg(0), msg(0.5), msg(0.5), msg(1)];

  test('returns the first index whose seconds is at or after the target', () => {
    expect(firstMidiMessageIndexAtOrAfter(messages, 0)).toBe(0);
    expect(firstMidiMessageIndexAtOrAfter(messages, 0.25)).toBe(1);
    expect(firstMidiMessageIndexAtOrAfter(messages, 0.5)).toBe(1);
    expect(firstMidiMessageIndexAtOrAfter(messages, 0.75)).toBe(3);
    expect(firstMidiMessageIndexAtOrAfter(messages, 2)).toBe(4);
  });
});

class FakeClock {
  now = 1000;
  private nextHandle = 1;
  private readonly intervals = new Map<number, { fn: () => void; ms: number; due: number }>();
  readonly disposedWithActive: number[] = [];

  readonly timers: Timers = {
    setInterval: (fn, ms) => {
      const handle = this.nextHandle;
      this.nextHandle += 1;
      this.intervals.set(handle, { fn, ms, due: this.now + ms });
      return handle;
    },
    clearInterval: (handle) => {
      this.intervals.delete(handle);
    },
    dispose: () => {
      this.disposedWithActive.push(this.intervals.size);
    },
  };

  activeTimerCount(): number {
    return this.intervals.size;
  }

  block(ms: number): void {
    this.now += ms;
    for (const t of this.intervals.values()) t.due = this.now;
    this.advance(0);
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      const next = this.earliest();
      if (!next || next.due > target) break;
      this.now = next.due;
      next.fire();
    }
    this.now = target;
  }

  private earliest(): { due: number; fire: () => void } | null {
    let best: { due: number; fire: () => void } | null = null;
    for (const t of this.intervals.values()) {
      if (!best || t.due < best.due) {
        best = {
          due: t.due,
          fire: () => {
            t.due += t.ms;
            t.fn();
          },
        };
      }
    }
    return best;
  }
}

interface SentMessage {
  data: number[];
  timestamp: number;
}

interface OutputOptions {
  clear?: boolean;
  now?: () => number;
  latencyMs?: () => number;
  muteUntil?: (timestampMs: number) => void;
}

function createOutput(options: OutputOptions = {}) {
  const sent: SentMessage[] = [];
  const sendTimes: number[] = [];
  let failure: { error: unknown } | null = null;
  const output: MidiOutputLike = {
    send(data, timestamp) {
      if (failure) throw failure.error;
      sent.push({ data: Array.from(data), timestamp: timestamp ?? 0 });
      sendTimes.push(options.now?.() ?? 0);
    },
  };
  if (options.clear !== false) output.clear = () => {};
  if (options.latencyMs) output.latencyMs = options.latencyMs;
  if (options.muteUntil) output.muteUntil = options.muteUntil;
  return {
    output,
    sent,
    sendTimes,
    failWith(error: unknown) {
      failure = { error };
    },
    succeed() {
      failure = null;
    },
  };
}

function isPanic(m: SentMessage): boolean {
  return (m.data[0]! & 0xf0) === 0xb0 && (m.data[1] === 120 || m.data[1] === 123);
}

function isChasePrelude(m: SentMessage): boolean {
  return (m.data[0]! & 0xf0) === 0xb0 && m.data[1] === 121;
}

function playbackOnly(sent: SentMessage[]): SentMessage[] {
  return sent.filter((m) => !isPanic(m) && !isChasePrelude(m));
}

interface Arrival extends SentMessage {
  order: number;
}

function arrivesBefore(a: Arrival, b: Arrival): boolean {
  return a.timestamp < b.timestamp || (a.timestamp === b.timestamp && a.order < b.order);
}

function expectFenced(sent: SentMessage[], interruptedAt: number): void {
  const all: Arrival[] = sent.map((m, order) => ({ ...m, order }));
  const earlier = all.slice(0, interruptedAt);
  const later = all.slice(interruptedAt);
  const lastPanic = later
    .filter(isPanic)
    .reduce((latest, m) => (arrivesBefore(latest, m) ? m : latest));
  for (const m of earlier) expect(arrivesBefore(m, lastPanic)).toBe(true);
  for (const m of later.filter((m) => !isPanic(m))) expect(arrivesBefore(lastPanic, m)).toBe(true);
}

function makeSequence(messages: PlaybackMidiMessage[], durationSeconds: number): PlaybackSequence {
  return {
    notes: [],
    midiMessages: messages,
    tempos: [{ tick: 0, seconds: 0, bpm: 120 }],
    durationSeconds,
    durationTicks: Math.round(durationSeconds * 960),
    ticksPerQuarter: 480,
  };
}

function setup(
  messages: PlaybackMidiMessage[],
  durationSeconds: number,
  driftPerReadMs = 0,
  outputOptions: OutputOptions = {},
) {
  const clock = new FakeClock();
  const scheduler = new MidiScheduler({
    now: () => {
      clock.now += driftPerReadMs;
      return clock.now;
    },
    timers: clock.timers,
  });
  const out = createOutput({ now: () => clock.now, ...outputOptions });
  scheduler.setSequence(makeSequence(messages, durationSeconds));
  scheduler.setOutput(out.output);
  return { clock, scheduler, out };
}

describe('MidiScheduler playback', () => {
  test('play() sends messages inside the lookahead window with timestamps relative to now', () => {
    const { clock, scheduler, out } = setup(
      [msg(0, [0xc0, 5]), msg(0.02, [0x90, 60, 100]), msg(0.2, [0x80, 60, 0])],
      1,
    );

    scheduler.play();

    expect(scheduler.getState().isPlaying).toBe(true);
    expect(playbackOnly(out.sent)).toEqual([
      { data: [0xc0, 5], timestamp: 1000 },
      { data: [0x90, 60, 100], timestamp: 1020 },
    ]);

    clock.advance(200);

    const noteOff = playbackOnly(out.sent).at(-1)!;
    expect(noteOff.data).toEqual([0x80, 60, 0]);
    expect(noteOff.timestamp).toBeCloseTo(1200, 6);
  });

  test('play() sends a note-on that starts exactly at the start position even if the clock advances during play()', () => {
    const { scheduler, out } = setup([msg(0, [0x90, 60, 100])], 1, 0.01);

    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([[0x90, 60, 100]]);
  });

  test('play() does nothing without an output or without messages', () => {
    const clock = new FakeClock();
    const scheduler = new MidiScheduler({
      now: () => clock.now,
      timers: clock.timers,
    });
    scheduler.setSequence(makeSequence([msg(0, [0xc0, 1])], 1));

    scheduler.play();
    expect(scheduler.getState().isPlaying).toBe(false);

    const out = createOutput();
    scheduler.setOutput(out.output);
    scheduler.setSequence(makeSequence([], 1));

    scheduler.play();
    expect(scheduler.getState().isPlaying).toBe(false);
    expect(out.sent).toHaveLength(0);
  });

  test('pause() freezes the position, sends a panic and reports isPlaying=false', () => {
    const { clock, scheduler, out } = setup([msg(0, [0x90, 60, 100]), msg(0.9, [0x80, 60, 0])], 1);
    scheduler.play();
    clock.advance(250);
    const before = out.sent.length;

    scheduler.pause();

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBeCloseTo(0.25, 6);
    expect(out.sent.slice(before).filter(isPanic)).toHaveLength(32);

    clock.advance(500);

    expect(scheduler.getPosition()).toBeCloseTo(0.25, 6);
    expect(playbackOnly(out.sent)).toHaveLength(1);
  });

  test('stop() rewinds to 0', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    clock.advance(300);

    scheduler.stop();

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBe(0);
    expect(scheduler.getPositionSnapshot()).toBe(0);
  });

  test('reaching the end stops playback and stays at the end', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 0.5);
    scheduler.play();

    clock.advance(600);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBe(0.5);
    expect(scheduler.getPositionSnapshot()).toBe(0.5);
  });

  test('reaching the end lets the sound ring out without a panic', () => {
    let cleared = 0;
    const { clock, scheduler, out } = setup(
      [msg(0, [0x90, 60, 100]), msg(0.4, [0x80, 60, 0])],
      0.5,
    );
    out.output.clear = () => {
      cleared += 1;
    };
    scheduler.play();
    const before = out.sent.length;
    const clearedBefore = cleared;

    clock.advance(600);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(out.sent.slice(before).map((m) => m.data)).toEqual([[0x80, 60, 0]]);
    expect(cleared).toBe(clearedBefore);
  });

  test('play() after the end silences the ringing sound before restarting', () => {
    const { clock, scheduler, out } = setup([msg(0, [0x90, 60, 100])], 0.5);
    scheduler.play();
    clock.advance(600);
    const before = out.sent.length;

    scheduler.play();

    const restarted = out.sent.slice(before);
    expect(restarted.filter(isPanic)).toHaveLength(32);
    expectFenced(out.sent, before);
  });

  test('stop() after the end silences the ringing sound', () => {
    const { clock, scheduler, out } = setup([msg(0, [0x90, 60, 100])], 0.5);
    scheduler.play();
    clock.advance(600);
    const before = out.sent.length;

    scheduler.stop();

    expect(out.sent.slice(before).filter(isPanic)).toHaveLength(32);
  });

  test('play() at the end restarts from 0', () => {
    const { clock, scheduler, out } = setup([msg(0, [0x90, 60, 100])], 0.5);
    scheduler.play();
    clock.advance(600);
    const before = playbackOnly(out.sent).length;

    scheduler.play();

    expect(scheduler.getState().isPlaying).toBe(true);
    expect(scheduler.getPosition()).toBe(0);
    expect(
      playbackOnly(out.sent)
        .slice(before)
        .map((m) => m.data),
    ).toEqual([[0x90, 60, 100]]);
  });

  test('setOutput(null) while playing pauses at the current position', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    clock.advance(100);

    scheduler.setOutput(null);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBeCloseTo(0.1, 6);
  });

  test('setOutput(next) while playing silences the old output and restarts on the new one', () => {
    const { clock, scheduler, out } = setup([msg(0, [0xc0, 1]), msg(0.3, [0x90, 60, 100])], 10);
    scheduler.play();
    clock.advance(100);
    const next = createOutput();
    const oldCount = out.sent.length;
    out.failWith(new Error('disconnected'));

    scheduler.setOutput(next.output);
    clock.advance(300);

    expect(scheduler.getState().isPlaying).toBe(true);
    expect(scheduler.getState().sendError).toBeNull();
    expect(playbackOnly(next.sent).map((m) => m.data)).toEqual([
      [0xc0, 1],
      [0x90, 60, 100],
    ]);
    expect(out.sent.length).toBe(oldCount);
  });

  test('setSequence() while playing stops and rewinds to 0', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    clock.advance(100);

    scheduler.setSequence(makeSequence([], 1));

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBe(0);
  });

  test('setSequence() resets the playback rate and the key shift', () => {
    const { scheduler } = setup([msg(0, [0x90, 60, 100])], 1);
    scheduler.setPlaybackRate(1.5);
    scheduler.setKeyShift(-3);
    let calls = 0;
    scheduler.subscribe(() => {
      calls += 1;
    });

    scheduler.setSequence(makeSequence([msg(0, [0x90, 60, 100])], 1));

    expect(scheduler.getState().playbackRate).toBe(1);
    expect(scheduler.getState().keyShift).toBe(0);
    expect(calls).toBe(1);
  });

  test('dispose() stops the timer and silences the output', () => {
    const { clock, scheduler, out } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    clock.advance(100);
    const before = out.sent.length;

    scheduler.dispose();

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(out.sent.slice(before).filter(isPanic)).toHaveLength(32);

    clock.advance(1000);

    expect(out.sent.length).toBe(before + 32);
  });

  test('dispose() disposes the timers after stopping the interval', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    clock.advance(100);

    scheduler.dispose();

    expect(clock.disposedWithActive).toEqual([0]);
  });

  test('plays again after dispose()', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    scheduler.dispose();

    scheduler.play();

    expect(scheduler.getState().isPlaying).toBe(true);
    expect(clock.activeTimerCount()).toBe(1);
  });

  test('sendReset() sends GM and XG System On to the current output', () => {
    const { scheduler, out } = setup([], 1);

    scheduler.sendReset();

    expect(out.sent.map((m) => m.data)).toEqual([
      [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7],
      [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
    ]);
  });
});

describe('MidiScheduler notifications', () => {
  test('getState() keeps the same reference while only the position changes', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    const playing = scheduler.getState();

    clock.advance(500);
    expect(scheduler.getState()).toBe(playing);

    scheduler.pause();
    expect(scheduler.getState()).not.toBe(playing);
  });

  test('getPositionSnapshot() advances only every 33ms while getPosition() is continuous', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    scheduler.play();
    expect(scheduler.getPositionSnapshot()).toBe(0);

    clock.advance(20);
    expect(scheduler.getPosition()).toBeCloseTo(0.02, 6);
    expect(scheduler.getPositionSnapshot()).toBe(0);

    clock.advance(20);
    expect(scheduler.getPositionSnapshot()).toBeCloseTo(0.04, 6);
  });

  test('subscribe() notifies on state changes and position updates, and stops after unsubscribe', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 10);
    let calls = 0;
    const unsubscribe = scheduler.subscribe(() => {
      calls += 1;
    });

    scheduler.play();
    expect(calls).toBe(1);

    clock.advance(40);
    expect(calls).toBe(2);

    unsubscribe();
    scheduler.pause();
    expect(calls).toBe(2);
  });
});

describe('MidiScheduler send failures', () => {
  test('records the first error, stops playback, ignores later errors and clears on the next play()', () => {
    const { clock, scheduler, out } = setup([msg(0, [0x90, 60, 100]), msg(0.5, [0x80, 60, 0])], 1);
    const boom = new Error('boom');
    out.failWith(boom);

    scheduler.play();

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getState().sendError).toEqual({ error: boom });

    out.failWith(new Error('later'));
    clock.advance(200);
    expect(scheduler.getState().sendError).toEqual({ error: boom });

    out.succeed();
    scheduler.play();

    expect(scheduler.getState().sendError).toBeNull();
    expect(scheduler.getState().isPlaying).toBe(true);
  });

  test('clears the recorded error when the output changes', () => {
    const { scheduler, out } = setup([msg(0, [0x90, 60, 100]), msg(0.5, [0x80, 60, 0])], 1);
    out.failWith(new Error('boom'));
    scheduler.play();

    let calls = 0;
    scheduler.subscribe(() => calls++);

    scheduler.setOutput(createOutput().output);

    expect(scheduler.getState().sendError).toBeNull();
    expect(calls).toBeGreaterThan(0);
  });

  test('clears the recorded error when the sequence changes', () => {
    const { scheduler, out } = setup([msg(0, [0x90, 60, 100]), msg(0.5, [0x80, 60, 0])], 1);
    out.failWith(new Error('boom'));
    scheduler.play();

    scheduler.setSequence(null);

    expect(scheduler.getState().sendError).toBeNull();
  });
});

describe('MidiScheduler seek', () => {
  test('seek() while stopped moves the position and sends chase messages on the next play()', () => {
    const { scheduler, out } = setup(
      [
        msg(0, [0xc0, 7]),
        msg(0, [0xb0, 7, 100]),
        msg(0.1, [0x90, 60, 100]),
        msg(0.4, [0x80, 60, 0]),
        msg(0.6, [0x90, 62, 100]),
      ],
      2,
    );

    scheduler.seek(0.5);

    expect(scheduler.getPosition()).toBe(0.5);
    expect(scheduler.getPositionSnapshot()).toBe(0.5);

    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0xc0, 7],
      [0xb0, 7, 100],
    ]);
  });

  test('seek() while playing keeps playing from the new position', () => {
    const { clock, scheduler, out } = setup([msg(0, [0xc0, 7]), msg(1.0, [0x90, 60, 100])], 2);
    scheduler.play();
    clock.advance(100);

    scheduler.seek(0.98);

    expect(scheduler.getState().isPlaying).toBe(true);
    expect(scheduler.getPosition()).toBeCloseTo(0.98, 6);
    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0xc0, 7],
      [0xc0, 7],
      [0x90, 60, 100],
    ]);
  });

  test('seek() clamps to [0, duration]', () => {
    const { scheduler } = setup([msg(0, [0xc0, 7])], 2);

    scheduler.seek(-1);
    expect(scheduler.getPosition()).toBe(0);

    scheduler.seek(5);
    expect(scheduler.getPosition()).toBe(2);
  });

  test('a note-on exactly at the seek position is sent on play() even if the clock advances during play()', () => {
    const { scheduler, out } = setup([msg(0, [0xc0, 7]), msg(0.5, [0x90, 60, 100])], 2, 0.01);

    scheduler.seek(0.5);
    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0xc0, 7],
      [0x90, 60, 100],
    ]);
  });
});

describe('MidiScheduler playback rate', () => {
  test('setPlaybackRate() while playing keeps the position continuous and rescales timestamps', () => {
    const { clock, scheduler, out } = setup([msg(0, [0xc0, 7]), msg(0.3, [0x90, 60, 100])], 10);
    scheduler.play();
    clock.advance(200);

    scheduler.setPlaybackRate(2);

    expect(scheduler.getState().playbackRate).toBe(2);
    expect(scheduler.getPosition()).toBeCloseTo(0.2, 6);

    clock.advance(50);

    expect(scheduler.getPosition()).toBeCloseTo(0.3, 6);
    const noteOn = playbackOnly(out.sent).find((m) => m.data[0] === 0x90)!;
    expect(noteOn.timestamp).toBeCloseTo(1250, 6);
  });

  test('setPlaybackRate() applies the clamp and skips notification when unchanged', () => {
    const { scheduler } = setup([], 1);
    let calls = 0;
    scheduler.subscribe(() => {
      calls += 1;
    });

    scheduler.setPlaybackRate(3);
    expect(scheduler.getState().playbackRate).toBe(2);
    expect(calls).toBe(1);

    scheduler.setPlaybackRate(2);
    expect(calls).toBe(1);
  });

  test('setPlaybackRate() while notes are queued switches the rate after the queued notes', () => {
    const { clock, scheduler, out } = setup(
      [msg(0.04, [0x90, 60, 100]), msg(0.06, [0x80, 60, 0]), msg(0.1, [0x90, 62, 100])],
      10,
      0,
      { clear: false },
    );
    scheduler.play();
    clock.advance(5);

    scheduler.setPlaybackRate(2);

    expect(scheduler.getPosition()).toBeCloseTo(0.005, 6);
    clock.advance(35);
    expect(scheduler.getPosition()).toBeCloseTo(0.04, 6);
    clock.advance(10);
    expect(scheduler.getPosition()).toBeCloseTo(0.06, 6);
    clock.advance(100);

    const played = playbackOnly(out.sent);
    expect(played.map((m) => m.data)).toEqual([
      [0x90, 60, 100],
      [0x80, 60, 0],
      [0x90, 62, 100],
    ]);
    expect(played[0]!.timestamp).toBeCloseTo(1040, 6);
    expect(played[1]!.timestamp).toBeCloseTo(1050, 6);
    expect(played[2]!.timestamp).toBeCloseTo(1070, 6);
  });
});

describe('MidiScheduler key shift', () => {
  test('setKeyShift() transposes scheduled notes and skips drum channels', () => {
    const clock = new FakeClock();
    const scheduler = new MidiScheduler({
      now: () => clock.now,
      timers: clock.timers,
    });
    const out = createOutput();
    scheduler.setSequence(makeSequence([msg(0, [0x90, 60, 100]), drumMsg(0, [0x99, 36, 100])], 1));
    scheduler.setOutput(out.output);

    scheduler.setKeyShift(2);
    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0x90, 62, 100],
      [0x99, 36, 100],
    ]);
  });

  test('setKeyShift() while playing silences queued notes and reschedules from the current position', () => {
    const { clock, scheduler, out } = setup([msg(0, [0xc0, 7]), msg(0.14, [0x90, 60, 100])], 10);
    scheduler.play();
    clock.advance(100);
    const before = out.sent.length;

    scheduler.setKeyShift(-1);

    expect(out.sent.slice(before).filter(isPanic)).toHaveLength(64);
    clock.advance(100);
    expect(playbackOnly(out.sent).at(-1)!.data).toEqual([0x90, 59, 100]);
  });

  test('setKeyShift() applies the clamp and skips notification when unchanged', () => {
    const { scheduler } = setup([], 1);
    let calls = 0;
    scheduler.subscribe(() => {
      calls += 1;
    });

    scheduler.setKeyShift(9);
    expect(scheduler.getState().keyShift).toBe(6);
    expect(calls).toBe(1);

    scheduler.setKeyShift(6);
    expect(calls).toBe(1);
  });

  test('setKeyShift() transposes a channel only outside its drum sections', () => {
    const { scheduler, out } = setup(
      [
        drumMsg(0, [0x98, 36, 100]),
        drumMsg(0.01, [0x88, 36, 0]),
        msg(0.02, [0x98, 60, 100]),
        msg(0.03, [0x88, 60, 0]),
      ],
      1,
    );
    scheduler.setKeyShift(2);

    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0x98, 36, 100],
      [0x88, 36, 0],
      [0x98, 62, 100],
      [0x88, 62, 0],
    ]);
  });

  test('transposes from a seek position inside a melody section of a former drum channel', () => {
    const { clock, scheduler, out } = setup(
      [drumMsg(0, [0x98, 36, 100]), drumMsg(0.5, [0x88, 36, 0]), msg(5, [0x98, 60, 100])],
      10,
    );
    scheduler.setKeyShift(2);
    scheduler.seek(4.98);

    scheduler.play();
    clock.advance(100);

    expect(noteOnsOf(out.sent)).toEqual([[0x98, 62, 100]]);
  });
});

describe('MidiScheduler key shift map', () => {
  test('setSequence() with a key shift map sends the transposed messages from the first play', () => {
    const { scheduler, out } = setup([], 1);
    scheduler.setSequence(makeSequence([msg(0, [0x90, 60, 100]), msg(0.01, [0x80, 60, 0])], 1), [
      { tick: 0, semitones: -2 },
    ]);
    scheduler.play();
    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0x90, 58, 100],
      [0x80, 58, 0],
    ]);
  });

  test('setKeyShiftMap() sends the transposed messages and ignores the manual key shift', () => {
    const { scheduler, out } = setup([msg(0, [0x90, 60, 100]), msg(0.01, [0x80, 60, 0])], 1);
    scheduler.setKeyShift(3);

    scheduler.setKeyShiftMap([{ tick: 0, semitones: -2 }]);
    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0x90, 58, 100],
      [0x80, 58, 0],
    ]);
  });

  test('applies a new shift after a key change and ends a held note with its own shift', () => {
    const { clock, scheduler, out } = setup(
      [msg(0, [0x90, 60, 100]), msg(0.6, [0x80, 60, 0]), msg(0.6, [0x90, 62, 100])],
      1,
    );
    scheduler.setKeyShiftMap([
      { tick: 0, semitones: 2 },
      { tick: 480, semitones: -1 },
    ]);

    scheduler.play();
    clock.advance(700);

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0x90, 62, 100],
      [0x80, 62, 0],
      [0x90, 61, 100],
    ]);
  });

  test('seek() past a key change sends the note-off of an earlier note with its note-on shift', () => {
    const { scheduler, out } = setup([msg(0, [0x90, 60, 100]), msg(0.6, [0x80, 60, 0])], 1);
    scheduler.setKeyShiftMap([
      { tick: 0, semitones: 2 },
      { tick: 480, semitones: -1 },
    ]);

    scheduler.seek(0.58);
    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([[0x80, 62, 0]]);
  });

  test('setKeyShiftMap() while playing restarts from the current position', () => {
    const { clock, scheduler, out } = setup([msg(0, [0xc0, 7]), msg(0.14, [0x90, 60, 100])], 10);
    scheduler.play();
    clock.advance(100);
    const before = out.sent.length;

    scheduler.setKeyShiftMap([{ tick: 0, semitones: -1 }]);

    expect(out.sent.slice(before).filter(isPanic)).toHaveLength(64);
    expect(scheduler.getState().isPlaying).toBe(true);
    expect(scheduler.getPosition()).toBeCloseTo(0.1, 3);
    clock.advance(100);
    expect(playbackOnly(out.sent).at(-1)!.data).toEqual([0x90, 59, 100]);
  });

  test('setKeyShiftMap(null) returns to the manual key shift', () => {
    const { scheduler, out } = setup([msg(0, [0x90, 60, 100])], 1);
    scheduler.setKeyShift(3);
    scheduler.setKeyShiftMap([{ tick: 0, semitones: -2 }]);

    scheduler.setKeyShiftMap(null);
    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([[0x90, 63, 100]]);
  });

  test('setKeyShiftMap(null) without a map does not restart playback', () => {
    const { clock, scheduler, out } = setup([msg(0, [0xc0, 7])], 10);
    scheduler.play();
    clock.advance(100);
    const before = out.sent.length;

    scheduler.setKeyShiftMap(null);

    expect(out.sent.slice(before).filter(isPanic)).toHaveLength(0);
  });

  test('setSequence() clears the key shift map', () => {
    const { scheduler, out } = setup([msg(0, [0x90, 60, 100])], 1);
    scheduler.setKeyShiftMap([{ tick: 0, semitones: -2 }]);

    scheduler.setSequence(makeSequence([msg(0, [0x90, 60, 100])], 1));
    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([[0x90, 60, 100]]);
  });

  test('setKeyShiftMap() leaves notes marked as drums', () => {
    const { scheduler, out } = setup(
      [
        drumMsg(0, [0x98, 36, 100]),
        drumMsg(0.01, [0x88, 36, 0]),
        msg(0.02, [0x98, 60, 100]),
        msg(0.03, [0x88, 60, 0]),
      ],
      1,
    );
    scheduler.setKeyShiftMap([{ tick: 0, semitones: 2 }]);

    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0x98, 36, 100],
      [0x88, 36, 0],
      [0x98, 62, 100],
      [0x88, 62, 0],
    ]);
  });
});

describe('MidiScheduler lookahead', () => {
  for (const rate of [0.5, 1, 2]) {
    test(`never sends a message more than 50ms ahead of the current time at rate ${rate}`, () => {
      const messages = Array.from({ length: 100 }, (_, i) => msg(i * 0.01, [0xb0, 7, i]));
      const { clock, scheduler, out } = setup(messages, 2);
      scheduler.setPlaybackRate(rate);

      scheduler.play();
      clock.advance(1500);

      expect(out.sent.length).toBeGreaterThan(0);
      out.sent.forEach((m, i) => {
        expect(m.timestamp).toBeLessThanOrEqual(out.sendTimes[i]! + 50 + 1e-6);
      });
    });
  }

  test('schedules 100ms of the song ahead at double speed', () => {
    const { scheduler, out } = setup(
      [msg(0, [0xc0, 1]), msg(0.09, [0x90, 60, 100]), msg(0.11, [0x90, 62, 100])],
      1,
    );
    scheduler.setPlaybackRate(2);

    scheduler.play();

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0xc0, 1],
      [0x90, 60, 100],
    ]);
    expect(playbackOnly(out.sent)[1]!.timestamp).toBeCloseTo(1045, 6);
  });
});

describe('MidiScheduler bufferForRender', () => {
  const everyTenMs = (count: number) =>
    Array.from({ length: count }, (_, i) => msg(i * 0.01, [0x90, i % 128, 100]));

  function setupMuting(messages: PlaybackMidiMessage[], durationSeconds: number) {
    const mutes: number[] = [];
    const result = setup(messages, durationSeconds, 0, {
      clear: false,
      muteUntil: (timestampMs) => mutes.push(timestampMs),
    });
    return { ...result, mutes };
  }

  for (const rate of [0.5, 1, 2]) {
    test(`sends exactly 300ms ahead in real time at rate ${rate}`, () => {
      const { scheduler, out } = setup(everyTenMs(200), 2);
      scheduler.setPlaybackRate(rate);
      scheduler.play();

      scheduler.bufferForRender();

      const last = playbackOnly(out.sent).at(-1)!;
      expect(last.timestamp).toBeLessThanOrEqual(1300 + 1e-6);
      expect(last.timestamp).toBeGreaterThan(1300 - 10 / rate);
    });
  }

  test('repeated calls and later ticks send each message once and do not extend the buffer', () => {
    const { clock, scheduler, out } = setup(everyTenMs(100), 1);
    scheduler.play();
    for (let i = 0; i < 5; i += 1) {
      clock.advance(10);
      scheduler.bufferForRender();
      expect(out.sent.at(-1)!.timestamp).toBeLessThanOrEqual(clock.now + 300 + 1e-6);
    }

    clock.advance(1000);

    expect(noteOnsOf(out.sent).map((data) => data[1])).toEqual(
      Array.from({ length: 100 }, (_, i) => i),
    );
  });

  test('sends nothing before play() and after pause()', () => {
    const { clock, scheduler, out } = setup(everyTenMs(100), 1);
    scheduler.bufferForRender();
    expect(out.sent).toEqual([]);
    scheduler.play();
    clock.advance(20);
    scheduler.pause();
    const before = out.sent.length;

    scheduler.bufferForRender();

    expect(out.sent).toHaveLength(before);
    expect(scheduler.getState().isPlaying).toBe(false);
  });

  test('no note is sent late or dropped when the main thread blocks for 300ms', () => {
    const { clock, scheduler, out } = setup(everyTenMs(100), 1);
    scheduler.play();
    clock.advance(100);

    scheduler.bufferForRender();
    clock.block(300);
    clock.advance(1000);

    expect(noteOnsOf(out.sent)).toHaveLength(100);
    out.sent.forEach((m, i) => {
      expect(out.sendTimes[i]!).toBeLessThanOrEqual(m.timestamp + 1e-6);
    });
  });

  test('a delayed timer keeps the 50ms lookahead', () => {
    const { clock, scheduler, out } = setup(everyTenMs(100), 1);
    scheduler.play();

    clock.block(200);

    expect(out.sent.at(-1)!.timestamp).toBeLessThanOrEqual(clock.now + 50 + 1e-6);
  });

  for (const action of ['pause', 'seek'] as const) {
    test(`${action}() after buffering delivers the last panic after every buffered message`, () => {
      const { clock, scheduler, out } = setup(everyTenMs(200), 2, 0, { clear: false });
      scheduler.play();
      scheduler.bufferForRender();
      clock.advance(20);
      const before = out.sent.length;

      if (action === 'pause') scheduler.pause();
      else scheduler.seek(1);

      expectFenced(out.sent, before);
    });
  }

  test('buffering during the wait after a seek does not move the restart', () => {
    const { clock, scheduler, out } = setup(everyTenMs(200), 2, 0, { clear: false });
    scheduler.play();
    scheduler.bufferForRender();
    clock.advance(20);
    scheduler.seek(1);

    scheduler.bufferForRender();

    expect(out.sent.at(-1)!.timestamp).toBeLessThanOrEqual(clock.now + 300 + 1e-6);
    expect(scheduler.getPosition()).toBe(1);
    clock.advance(380);
    expect(scheduler.getPosition()).toBeCloseTo(1.1, 6);
  });

  test('muting after buffering stops the channel at the end of the buffer', () => {
    const { clock, scheduler, out } = setup(everyTenMs(100), 1);
    scheduler.play();
    scheduler.bufferForRender();
    const before = out.sent.length;

    scheduler.toggleMute(0);
    clock.advance(1000);

    expect(out.sent.slice(before)).toEqual([
      { data: [0xb0, 120, 0], timestamp: 1300 },
      { data: [0xb0, 123, 0], timestamp: 1300 },
    ]);
  });

  test('buffering past the end of the song still plays up to the end', () => {
    const { clock, scheduler, out } = setup(everyTenMs(20), 0.2);
    scheduler.play();

    scheduler.bufferForRender();

    expect(noteOnsOf(out.sent)).toHaveLength(20);
    expect(scheduler.getState().isPlaying).toBe(true);
    clock.advance(190);
    expect(scheduler.getState().isPlaying).toBe(true);
    clock.advance(20);
    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBe(0.2);
  });

  test('a send failure while buffering records the error and stops', () => {
    const { scheduler, out } = setup(everyTenMs(100), 1);
    scheduler.play();
    const boom = new Error('boom');
    out.failWith(boom);

    expect(() => scheduler.bufferForRender()).not.toThrow();

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getState().sendError).toEqual({ error: boom });
  });

  test('stopping mutes the output only while a long buffer remains', () => {
    const { clock, scheduler, mutes } = setupMuting(everyTenMs(200), 2);
    scheduler.play();
    clock.advance(100);
    mutes.length = 0;
    scheduler.pause();
    expect(mutes).toEqual([]);

    clock.advance(100);
    scheduler.play();
    scheduler.bufferForRender();
    mutes.length = 0;
    scheduler.pause();
    expect(mutes).toEqual([Infinity]);
  });

  test('seeking mutes the output until the restart time only while a long buffer remains', () => {
    const { clock, scheduler, mutes } = setupMuting(everyTenMs(200), 2);
    scheduler.play();
    clock.advance(100);
    mutes.length = 0;
    scheduler.seek(1);
    expect(mutes).toEqual([]);

    clock.advance(200);
    scheduler.bufferForRender();
    const bufferedUntil = clock.now + 300;
    mutes.length = 0;
    scheduler.seek(0.5);
    expect(mutes).toHaveLength(1);
    expect(mutes[0]!).toBeLessThanOrEqual(bufferedUntil + 1e-6);
    expect(mutes[0]!).toBeGreaterThan(bufferedUntil - 11);
  });

  test('seeking again near the end of the buffer keeps the output muted', () => {
    const { clock, scheduler, out, mutes } = setupMuting(everyTenMs(200), 2);
    scheduler.play();
    scheduler.bufferForRender();
    scheduler.seek(1);
    clock.advance(285);
    const queuedUntil = Math.max(...out.sent.map((m) => m.timestamp));
    expect(queuedUntil).toBeLessThan(clock.now + 50);
    mutes.length = 0;

    scheduler.seek(0.5);

    expect(mutes).toEqual([queuedUntil]);
  });

  test('switching outputs mutes the old one and restores it on the way back', () => {
    const { clock, scheduler, out, mutes } = setupMuting(everyTenMs(200), 2);
    const other = createOutput({ clear: false, now: () => clock.now });
    scheduler.play();
    scheduler.bufferForRender();
    mutes.length = 0;

    scheduler.setOutput(other.output);
    expect(mutes).toEqual([Infinity]);

    clock.advance(400);
    scheduler.setOutput(out.output);
    expect(mutes).toEqual([Infinity, clock.now]);
  });
});

describe('MidiScheduler fence', () => {
  const queuedNote = () => [
    msg(0, [0xc0, 7]),
    msg(0.03, [0xb0, 7, 90]),
    msg(0.04, [0x90, 60, 100]),
    msg(1, [0x80, 60, 0]),
    msg(5, [0x90, 62, 100]),
    msg(6, [0x80, 62, 0]),
  ];

  test('seek() while playing delivers queued messages before the last panic and the chase after it', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;

    scheduler.seek(5);

    expectFenced(out.sent, before);
    expect(out.sent.slice(before).find((m) => !isPanic(m))!.data).toEqual([0xb0, 121, 0]);
    expect(playbackOnly(out.sent.slice(before)).map((m) => m.data)).toEqual([
      [0xc0, 7],
      [0xb0, 7, 90],
      [0x90, 62, 100],
    ]);
  });

  test('getPosition() stays at the seek target until the restart time', () => {
    const { clock, scheduler } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);

    scheduler.seek(5);

    expect(scheduler.getPosition()).toBe(5);
    clock.advance(30);
    expect(scheduler.getPosition()).toBe(5);
    clock.advance(20);
    expect(scheduler.getPosition()).toBeCloseTo(5.015, 6);
  });

  test('setPlaybackRate() during the wait does not move the restart earlier', () => {
    const { clock, scheduler } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    scheduler.seek(5);

    scheduler.setPlaybackRate(2);

    clock.advance(35);
    expect(scheduler.getPosition()).toBe(5);
    clock.advance(10);
    expect(scheduler.getPosition()).toBeCloseTo(5.02, 6);
  });

  test('seek() while playing keeps isPlaying=true in every notification', () => {
    const { clock, scheduler } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    const observed: boolean[] = [];
    scheduler.subscribe(() => observed.push(scheduler.getState().isPlaying));

    scheduler.seek(5);

    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every((isPlaying) => isPlaying)).toBe(true);
  });

  test('repeated seeks while waiting never push the restart more than 50ms ahead', () => {
    const messages = Array.from({ length: 200 }, (_, i) =>
      msg(i * 0.01, [0x90, 60 + (i % 12), 100]),
    );
    const { clock, scheduler, out } = setup(messages, 3, 0, { clear: false });
    scheduler.play();

    for (let i = 0; i < 20; i += 1) {
      clock.advance(5);
      const before = out.sent.length;
      scheduler.seek(0.5 + i * 0.05);
      const chaseStart = out.sent.slice(before).find((m) => !isPanic(m))!;
      expect(chaseStart.timestamp).toBeLessThanOrEqual(clock.now + 50);
    }

    out.sent.forEach((m, i) => {
      expect(m.timestamp).toBeLessThanOrEqual(out.sendTimes[i]! + 50 + 1e-6);
    });
  });

  test('setKeyShift() while playing delivers queued old-key notes before the last panic', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;

    scheduler.setKeyShift(2);

    expectFenced(out.sent, before);
    clock.advance(60);
    const resumedNoteOns = playbackOnly(out.sent.slice(before)).filter((m) => m.data[0] === 0x90);
    expect(resumedNoteOns.map((m) => m.data)).toEqual([[0x90, 62, 100]]);
  });

  test('pause() delivers queued messages before the last panic and leaves no timers', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;

    scheduler.pause();

    expectFenced(out.sent, before);
    expect(clock.activeTimerCount()).toBe(0);
  });

  test('stop() leaves no timers', () => {
    const { clock, scheduler } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);

    scheduler.stop();

    expect(clock.activeTimerCount()).toBe(0);
  });

  test('play() right after pause() sends the chase after the pause panic', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    const beforePause = out.sent.length;
    scheduler.pause();

    scheduler.play();

    expectFenced(out.sent, beforePause);
  });

  test('pause() during the wait keeps the seek target and fences the chase', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    scheduler.seek(5);
    const beforePause = out.sent.length;

    scheduler.pause();

    expect(scheduler.getPosition()).toBe(5);
    expectFenced(out.sent, beforePause);
  });

  test('seek() to the end while playing stops at the end', () => {
    const { clock, scheduler } = setup(queuedNote(), 1, 0, { clear: false });
    scheduler.play();
    clock.advance(5);

    scheduler.seek(1);
    clock.advance(200);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBe(1);
  });

  test('a send failure while restarting stops even when the next window is empty', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    out.failWith(new Error('boom'));

    scheduler.seek(3);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBe(3);
  });

  test('setPlaybackRate() while playing never lets a later message arrive before a queued one', () => {
    const { clock, scheduler, out } = setup(
      [msg(0.04, [0x90, 60, 100]), msg(0.06, [0x80, 60, 0])],
      10,
      0,
      { clear: false },
    );
    scheduler.play();
    clock.advance(5);

    scheduler.setPlaybackRate(2);
    clock.advance(100);

    const all: Arrival[] = out.sent.map((m, order) => ({ ...m, order }));
    const noteOn = all.find((m) => m.data[0] === 0x90)!;
    const noteOff = all.find((m) => m.data[0] === 0x80)!;
    expect(arrivesBefore(noteOn, noteOff)).toBe(true);
  });

  test('a send failure during a seek records the error and stops', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    const boom = new Error('boom');
    out.failWith(boom);

    expect(() => scheduler.seek(5)).not.toThrow();

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getState().sendError).toEqual({ error: boom });
  });

  test('setOutput(next) while playing fences the old output and chases the new one', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;
    const next = createOutput({ clear: false, now: () => clock.now });

    scheduler.setOutput(next.output);

    expectFenced(out.sent, before);
    expect(next.sent.find((m) => !isPanic(m))!.data).toEqual([0xb0, 121, 0]);
    clock.advance(50);
    expect(playbackOnly(next.sent).map((m) => m.data)).toEqual([
      [0xc0, 7],
      [0xb0, 7, 90],
      [0x90, 60, 100],
    ]);
    expect(scheduler.getState().isPlaying).toBe(true);
  });

  test('switching A -> B -> A while playing keeps the fence of A', () => {
    const { clock, scheduler, out } = setup(queuedNote(), 10, 0, { clear: false });
    const other = createOutput({ clear: false, now: () => clock.now });
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;

    scheduler.setOutput(other.output);
    scheduler.setOutput(out.output);

    expectFenced(out.sent, before);
    expect(out.sent.slice(before).find((m) => !isPanic(m))!.data).toEqual([0xb0, 121, 0]);
  });
});

describe('MidiScheduler output latency', () => {
  const far = () => [msg(5, [0x90, 60, 100])];

  test('holds the display at the start position for the output latency', () => {
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.play();

    expect(scheduler.getPosition()).toBe(0);
    clock.advance(100);
    expect(scheduler.getPosition()).toBe(0);
    clock.advance(50);
    expect(scheduler.getPosition()).toBeCloseTo(0.05, 6);
  });

  test('keeps the old rate on screen until the latency has passed after a rate change', () => {
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.play();
    clock.advance(500);
    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);

    scheduler.setPlaybackRate(2);

    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);
    clock.advance(100);
    expect(scheduler.getPosition()).toBeCloseTo(0.5, 6);
    clock.advance(50);
    expect(scheduler.getPosition()).toBeCloseTo(0.6, 6);
  });

  test('never moves the display backwards when the latency grows', () => {
    let latency = 0;
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => latency });
    scheduler.play();
    clock.advance(500);
    expect(scheduler.getPosition()).toBeCloseTo(0.5, 6);

    latency = 200;

    expect(scheduler.getPosition()).toBeCloseTo(0.5, 6);
    clock.advance(100);
    expect(scheduler.getPosition()).toBeCloseTo(0.5, 6);
    clock.advance(150);
    expect(scheduler.getPosition()).toBeCloseTo(0.55, 6);
  });

  test('jumps forward when the latency shrinks', () => {
    let latency = 200;
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => latency });
    scheduler.play();
    clock.advance(500);
    expect(scheduler.getPosition()).toBeCloseTo(0.3, 6);

    latency = 0;

    expect(scheduler.getPosition()).toBeCloseTo(0.5, 6);
  });

  test('handles a rate change and a latency change together', () => {
    let latency = 100;
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => latency });
    scheduler.play();
    clock.advance(500);
    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);

    scheduler.setPlaybackRate(2);
    latency = 300;

    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);
    clock.advance(200);
    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);
    clock.advance(100);
    expect(scheduler.getPosition()).toBeCloseTo(0.5, 6);
    clock.advance(100);
    expect(scheduler.getPosition()).toBeCloseTo(0.7, 6);
  });

  test('seek() resets the display floor', () => {
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.play();
    clock.advance(500);
    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);

    scheduler.seek(0.1);

    expect(scheduler.getPosition()).toBeCloseTo(0.1, 6);
  });

  test('a send failure during a backward seek stops at the seek target', () => {
    const { clock, scheduler, out } = setup(far(), 10);
    scheduler.play();
    clock.advance(4900);
    out.failWith(new Error('boom'));

    scheduler.seek(1);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBeCloseTo(1, 6);
  });

  test('pause() keeps the audible position', () => {
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.play();
    clock.advance(500);

    scheduler.pause();

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);
  });

  test('setOutput(null) while playing keeps the audible position', () => {
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.play();
    clock.advance(500);

    scheduler.setOutput(null);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);
  });

  test('pauseAt() keeps the position at the given time when it is earlier than the audible one', () => {
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.play();
    clock.advance(1000);

    scheduler.pauseAt(1300);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBeCloseTo(0.3, 6);
  });

  test('pauseAt() uses the audible position when the given time is later', () => {
    const { clock, scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.play();
    clock.advance(500);

    scheduler.pauseAt(1500);

    expect(scheduler.getPosition()).toBeCloseTo(0.4, 6);
  });

  test('pauseAt() does nothing while stopped', () => {
    const { scheduler } = setup(far(), 10, 0, { latencyMs: () => 100 });
    scheduler.seek(2);

    scheduler.pauseAt(1000);

    expect(scheduler.getPosition()).toBe(2);
  });

  test('reaches the end only after the latency has passed', () => {
    const { clock, scheduler } = setup([msg(0, [0xc0, 1])], 1, 0, { latencyMs: () => 200 });
    scheduler.play();

    clock.advance(1000);
    expect(scheduler.getState().isPlaying).toBe(true);
    clock.advance(200);
    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getPosition()).toBe(1);
  });
});

describe('MidiScheduler channel masks', () => {
  const twoChannels = () => [
    msg(0, [0xc0, 1]),
    msg(0, [0xc1, 2]),
    msg(0.02, [0x90, 60, 100]),
    msg(0.02, [0x91, 64, 100]),
    msg(0.2, [0x80, 60, 0]),
    msg(0.2, [0x81, 64, 0]),
    msg(0.3, [0xb0, 7, 90]),
    msg(0.3, [0x90, 62, 100]),
    msg(0.3, [0x91, 65, 100]),
    msg(0.4, [0x80, 62, 0]),
    msg(0.4, [0x81, 65, 0]),
  ];
  const noteOns = (sent: SentMessage[]) =>
    playbackOnly(sent)
      .filter((m) => (m.data[0]! & 0xf0) === 0x90)
      .map((m) => m.data);

  test('does not send note-ons of a muted channel but sends its other messages', () => {
    const { clock, scheduler, out } = setup(twoChannels(), 1);
    scheduler.toggleMute(0);
    scheduler.play();
    clock.advance(500);

    expect(playbackOnly(out.sent).map((m) => m.data)).toEqual([
      [0xc0, 1],
      [0xc1, 2],
      [0x91, 64, 100],
      [0x80, 60, 0],
      [0x81, 64, 0],
      [0xb0, 7, 90],
      [0x91, 65, 100],
      [0x80, 62, 0],
      [0x81, 65, 0],
    ]);
  });

  test('plays only soloed channels, even when they are muted', () => {
    const { clock, scheduler, out } = setup(twoChannels(), 1);
    scheduler.toggleSolo(1);
    scheduler.toggleMute(1);
    scheduler.play();
    clock.advance(500);

    expect(noteOns(out.sent)).toEqual([
      [0x91, 64, 100],
      [0x91, 65, 100],
    ]);
  });

  test('muting while playing stops that channel at the fence and skips its later note-ons', () => {
    const { clock, scheduler, out } = setup(twoChannels(), 1);
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;

    scheduler.toggleMute(0);

    expect(out.sent.slice(before)).toEqual([
      { data: [0xb0, 120, 0], timestamp: 1020 },
      { data: [0xb0, 123, 0], timestamp: 1020 },
    ]);
    clock.advance(500);
    expect(noteOns(out.sent)).toEqual([
      [0x90, 60, 100],
      [0x91, 64, 100],
      [0x91, 65, 100],
    ]);
  });

  test('sends the stop messages within the lookahead even with a note queued at its end', () => {
    const { clock, scheduler, out } = setup(
      [msg(0.05, [0x90, 60, 100]), msg(0.5, [0x80, 60, 0])],
      1,
    );
    scheduler.play();
    const before = out.sent.length;
    const mutedAt = clock.now;

    scheduler.toggleMute(0);

    const stops = out.sent.slice(before);
    expect(stops.map((m) => m.data)).toEqual([
      [0xb0, 120, 0],
      [0xb0, 123, 0],
    ]);
    for (const m of stops) {
      expect(m.timestamp).toBeGreaterThanOrEqual(1050);
      expect(m.timestamp).toBeLessThanOrEqual(mutedAt + LOOKAHEAD_SECONDS * 1000);
    }
  });

  test('unmuting while playing skips note-ons already passed over in the lookahead', () => {
    const { clock, scheduler, out } = setup(twoChannels(), 1);
    scheduler.toggleMute(0);
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;

    scheduler.toggleMute(0);

    expect(out.sent.slice(before)).toEqual([]);
    clock.advance(500);
    expect(noteOns(out.sent)).toEqual([
      [0x91, 64, 100],
      [0x90, 62, 100],
      [0x91, 65, 100],
    ]);
  });

  test('soloing while playing stops every channel that was audible except the soloed one', () => {
    const { clock, scheduler, out } = setup(
      [...twoChannels(), msg(0.3, [0x92, 67, 100]), msg(0.4, [0x82, 67, 0])],
      1,
    );
    scheduler.toggleMute(2);
    scheduler.play();
    clock.advance(5);
    const before = out.sent.length;

    scheduler.toggleSolo(0);

    const stopped = Array.from({ length: 16 }, (_, c) => c).filter((c) => c !== 0 && c !== 2);
    expect(out.sent.slice(before).map((m) => m.data)).toEqual(
      stopped.flatMap((c) => [
        [0xb0 | c, 120, 0],
        [0xb0 | c, 123, 0],
      ]),
    );
  });

  test.each(['seeking', 'shifting the key', 'changing the playback rate', 'switching the output'])(
    'keeps a muted channel silent after %s',
    (operation) => {
      const { clock, scheduler, out } = setup(twoChannels(), 1);
      const other = createOutput({ now: () => clock.now });
      scheduler.toggleMute(0);
      scheduler.play();
      clock.advance(5);
      const before = out.sent.length;

      if (operation === 'seeking') scheduler.seek(0.25);
      else if (operation === 'shifting the key') scheduler.setKeyShift(1);
      else if (operation === 'changing the playback rate') scheduler.setPlaybackRate(1.5);
      else scheduler.setOutput(other.output);
      clock.advance(500);

      const after = [...out.sent.slice(before), ...other.sent];
      const channels = noteOns(after).map((d) => d[0]! & 0x0f);
      expect(channels).not.toContain(0);
      expect(channels).toContain(1);
    },
  );

  test('changing the masks while stopped sends nothing but notifies', () => {
    const { scheduler, out } = setup(twoChannels(), 1);
    let notified = 0;
    scheduler.subscribe(() => {
      notified += 1;
    });

    scheduler.toggleMute(3);
    scheduler.toggleSolo(4);

    expect(out.sent).toEqual([]);
    expect(notified).toBe(2);
    expect(scheduler.getState()).toMatchObject({ mutedChannels: 0b1000, soloChannels: 0b10000 });
  });

  test('clearChannelMasks() clears both masks and skips notification when already clear', () => {
    const { scheduler } = setup(twoChannels(), 1);
    scheduler.toggleMute(0);
    scheduler.toggleSolo(1);
    let notified = 0;
    scheduler.subscribe(() => {
      notified += 1;
    });

    scheduler.clearChannelMasks();
    scheduler.clearChannelMasks();

    expect(scheduler.getState()).toMatchObject({ mutedChannels: 0, soloChannels: 0 });
    expect(notified).toBe(1);
  });

  test('setSequence() clears both masks', () => {
    const { scheduler } = setup(twoChannels(), 1);
    scheduler.toggleMute(0);
    scheduler.toggleSolo(1);

    scheduler.setSequence(makeSequence(twoChannels(), 1));

    expect(scheduler.getState()).toMatchObject({ mutedChannels: 0, soloChannels: 0 });
  });

  test('a send failure while muting stops playback', () => {
    const { clock, scheduler, out } = setup(twoChannels(), 1);
    scheduler.play();
    clock.advance(5);
    out.failWith(new Error('port closed'));

    scheduler.toggleMute(0);

    expect(scheduler.getState().isPlaying).toBe(false);
    expect(scheduler.getState().sendError).not.toBeNull();
  });
});

describe('MidiScheduler note since', () => {
  const twoChannels = () => [
    msg(0, [0x90, 60, 100]),
    msg(0.3, [0x91, 64, 100]),
    msg(0.5, [0x80, 60, 0]),
    msg(0.6, [0x81, 64, 0]),
    msg(0.8, [0x91, 65, 100]),
    msg(0.9, [0x81, 65, 0]),
  ];
  const all = (value: number) => new Array<number>(16).fill(value);

  test('starts every channel at 0', () => {
    const { scheduler } = setup(twoChannels(), 1);

    expect(scheduler.getNoteSince()).toEqual(all(0));
  });

  test('sets every channel to the restart position on play and seek', () => {
    const { clock, scheduler } = setup(twoChannels(), 1);
    scheduler.seek(0.25);
    scheduler.play();

    expect(scheduler.getNoteSince()).toEqual(all(0.25));

    clock.advance(5);
    scheduler.seek(0.7);

    expect(scheduler.getNoteSince()).toEqual(all(0.7));
  });

  test('sets every channel to the restart position after a key shift', () => {
    const { clock, scheduler } = setup(twoChannels(), 1);
    scheduler.play();
    clock.advance(100);
    const position = scheduler.getPosition();

    scheduler.setKeyShift(1);

    expect(scheduler.getNoteSince()).toEqual(all(position));
  });

  test('unmuting while playing moves only that channel to the next message', () => {
    const { clock, scheduler, out } = setup(twoChannels(), 1);
    scheduler.toggleMute(1);
    scheduler.play();
    clock.advance(5);

    scheduler.toggleMute(1);

    const since = scheduler.getNoteSince();
    expect(since[0]).toBe(0);
    expect(since[1]).toBe(0.3);
    clock.advance(500);
    expect(playbackOnly(out.sent).map((m) => m.data)).toContainEqual([0x91, 64, 100]);
  });

  test('uses Infinity when no message is left to send', () => {
    const { clock, scheduler } = setup([msg(0, [0x91, 64, 100]), msg(0.01, [0x81, 64, 0])], 1);
    scheduler.toggleMute(1);
    scheduler.play();
    clock.advance(5);

    scheduler.toggleMute(1);

    expect(scheduler.getNoteSince()[1]).toBe(Infinity);
  });

  test('keeps the since when the masks change while stopped', () => {
    const { scheduler } = setup(twoChannels(), 1);
    scheduler.seek(0.25);
    scheduler.play();
    scheduler.pause();
    scheduler.toggleMute(1);
    scheduler.toggleMute(1);

    expect(scheduler.getNoteSince()).toEqual(all(0.25));
  });

  test('setSequence() resets every channel to 0', () => {
    const { scheduler } = setup(twoChannels(), 1);
    scheduler.seek(0.25);
    scheduler.play();

    scheduler.setSequence(makeSequence(twoChannels(), 1));

    expect(scheduler.getNoteSince()).toEqual(all(0));
  });
});
