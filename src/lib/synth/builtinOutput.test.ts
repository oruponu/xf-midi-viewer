import { describe, expect, test } from 'bun:test';
import {
  BuiltinSynthOutput,
  CLOCK_START_TIMEOUT_MS,
  CLOCK_STEADY_WINDOW_MS,
  STALL_THRESHOLD_SECONDS,
  toContextTime,
  waitForClockStart,
  waitForClockTime,
  waitForSteadyClock,
} from './builtinOutput.ts';

interface ClockState {
  currentTime: number;
  state: string;
  outputLatency?: number;
  baseLatency?: number;
}

function setupOutput(clockInit: Partial<ClockState> = {}, processingLatency?: number) {
  const calls: { data: number[]; time: number }[] = [];
  const gainCalls: string[] = [];
  const clock: ClockState = { currentTime: 10, state: 'running', ...clockInit };
  let nowMs = 1000;
  const stallTimes: number[] = [];
  const output = new BuiltinSynthOutput({
    synth: {
      sendMessage: (message, _channelOffset, eventOptions) => {
        calls.push({ data: Array.from(message), time: eventOptions?.time ?? -1 });
      },
    },
    clock,
    gain: {
      cancelScheduledValues: (t) => gainCalls.push(`cancel ${t}`),
      setValueAtTime: (v, t) => gainCalls.push(`set ${v} ${t}`),
    },
    now: () => nowMs,
    onStall: (stalledAtMs) => {
      stallTimes.push(stalledAtMs);
    },
    processingLatency,
  });
  return {
    output,
    calls,
    gainCalls,
    clock,
    setNow(ms: number) {
      nowMs = ms;
    },
    stallTimes,
    stalls: () => stallTimes.length,
  };
}

const isPanic = (c: { data: number[] }) =>
  (c.data[0]! & 0xf0) === 0xb0 && (c.data[1] === 120 || c.data[1] === 123);

describe('toContextTime', () => {
  test('adds the anchor to the timestamp in seconds', () => {
    expect(toContextTime(1500, 9)).toBeCloseTo(10.5, 9);
  });
});

describe('BuiltinSynthOutput', () => {
  test('drops messages until activated', () => {
    const { output, calls, stalls } = setupOutput();
    output.send([0x90, 60, 100], 1000);
    expect(calls).toEqual([]);
    expect(stalls()).toBe(0);
    expect(output.isActive).toBe(false);
  });

  test('activate() with nothing queued maps timestamps from the current audio time', () => {
    const { output, calls, gainCalls } = setupOutput();

    output.activate();

    expect(calls).toHaveLength(34);
    expect(calls.slice(0, 32).every((c) => isPanic(c) && c.time === 10)).toBe(true);
    expect(calls.slice(32)).toEqual([
      { data: [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7], time: 10 },
      { data: [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7], time: 10 },
    ]);
    expect(gainCalls).toEqual(['cancel 10', 'set 1 10']);
    output.send([0x90, 60, 100], 1020);
    expect(calls.at(-1)!.data).toEqual([0x90, 60, 100]);
    expect(calls.at(-1)!.time).toBeCloseTo(10.02, 9);
    expect(output.latencyMs()).toBe(0);
  });

  test('drops messages and reports a stall once when the context is not running', () => {
    const { output, calls, clock, stalls, stallTimes } = setupOutput();
    output.activate();
    const before = calls.length;
    clock.state = 'suspended';

    output.send([0x90, 60, 100], 1010);
    output.send([0x80, 60, 0], 1020);

    expect(calls).toHaveLength(before);
    expect(stalls()).toBe(1);
    expect(stallTimes[0]).toBeCloseTo(1000, 6);
    expect(output.isActive).toBe(false);
  });

  test('mutes the output as soon as a stall is detected', () => {
    const { output, gainCalls, clock } = setupOutput();
    output.activate();
    gainCalls.length = 0;
    clock.state = 'suspended';

    output.send([0x80, 60, 0], 1010);

    expect(gainCalls).toEqual(['cancel 10', 'set 0 10']);
  });

  test('reports a stall after a sleep and can play again', () => {
    const { output, calls, clock, setNow, stalls } = setupOutput();
    output.activate();
    const before = calls.length;
    setNow(3_601_000);
    clock.currentTime = 10.05;

    output.send([0x80, 60, 0], 3_601_000);

    expect(stalls()).toBe(1);
    expect(calls).toHaveLength(before);
    expect(output.queuedUntil).toBeLessThanOrEqual(clock.currentTime);
  });

  test('muteUntil() silences queued notes and restores the volume at the given time', () => {
    const { output, clock, setNow, gainCalls } = setupOutput();
    output.activate();
    output.send([0x90, 60, 100], 1250);
    clock.currentTime = 10.1;
    setNow(1100);
    gainCalls.length = 0;

    output.muteUntil(1250);

    expect(gainCalls).toEqual(['cancel 10.1', 'set 0 10.1', 'set 1 10.25']);
  });

  test('muteUntil(Infinity) stays silent until the next activate()', () => {
    const { output, clock, setNow, gainCalls } = setupOutput();
    output.activate();
    output.send([0x90, 60, 100], 1250);
    clock.currentTime = 10.1;
    setNow(1100);
    gainCalls.length = 0;

    output.muteUntil(Infinity);
    expect(gainCalls).toEqual(['cancel 10.1', 'set 0 10.1']);

    clock.currentTime = 10.4;
    setNow(1400);
    output.activate();
    expect(gainCalls.slice(2)).toEqual(['cancel 10.4', 'set 1 10.4']);
  });

  test('muteUntil() with the current time only restores the volume', () => {
    const { output, gainCalls } = setupOutput();
    output.activate();
    output.muteUntil(Infinity);
    gainCalls.length = 0;

    output.muteUntil(1000);

    expect(gainCalls).toEqual(['cancel 10', 'set 1 10']);
  });

  test('muteUntil() leaves a stalled output muted', () => {
    const { output, gainCalls } = setupOutput();
    output.activate();
    output.halt();
    gainCalls.length = 0;

    output.muteUntil(1000);

    expect(gainCalls).toEqual([]);
  });

  test('activate() after waiting for queuedUntil leaves no extra latency', async () => {
    const { output, clock, setNow } = setupOutput();
    output.activate();
    output.send([0x90, 60, 100], 1300);
    expect(output.queuedUntil).toBeCloseTo(10.3, 9);
    let nowMs = 1000;
    const sleep = (ms: number) => {
      nowMs += ms;
      setNow(nowMs);
      clock.currentTime += ms / 1000;
      return Promise.resolve();
    };

    await waitForClockTime(clock, output.queuedUntil, { now: () => nowMs, sleep });
    output.activate();

    expect(nowMs).toBeLessThanOrEqual(1310);
    expect(output.latencyMs()).toBe(0);
  });

  test('detects a frozen audio clock even while the state still says running', () => {
    const { output, calls, stalls, stallTimes, setNow } = setupOutput();
    output.activate();

    setNow(1200);
    output.send([0x90, 60, 100], 1200);
    expect(calls.at(-1)!.data).toEqual([0x90, 60, 100]);
    expect(stalls()).toBe(0);

    setNow(1000 + STALL_THRESHOLD_SECONDS * 1000 + 50);
    output.send([0x80, 60, 0], 1000 + STALL_THRESHOLD_SECONDS * 1000 + 50);
    expect(calls.at(-1)!.data).toEqual([0x90, 60, 100]);
    expect(stalls()).toBe(1);
    expect(stallTimes[0]).toBeCloseTo(1000, 6);
  });

  for (const queued of [true, false]) {
    test(`keeps playing when the clock reads stale after a long block (queued: ${queued})`, () => {
      const { output, clock, setNow, stalls } = setupOutput();
      output.activate();
      if (queued) output.send([0x90, 60, 100], 1700);
      setNow(1500);

      output.checkClock();
      output.send([0x80, 60, 0], 1750);
      output.send([0x80, 64, 0], 1750);
      expect(stalls()).toBe(0);

      clock.currentTime = 10.6;
      setNow(1600);
      output.checkClock();
      expect(stalls()).toBe(0);
      expect(output.isActive).toBe(true);
    });
  }

  test('reports a stall when the clock has not caught up 100ms after a long block', () => {
    const { output, setNow, stalls, stallTimes } = setupOutput();
    output.activate();
    setNow(1500);
    output.checkClock();
    setNow(1590);
    output.checkClock();
    expect(stalls()).toBe(0);

    setNow(1600);
    output.checkClock();

    expect(stalls()).toBe(1);
    expect(stallTimes[0]).toBeCloseTo(1000, 6);
  });

  test('keeps playing through two long blocks in a row', () => {
    const { output, clock, setNow, stalls } = setupOutput();
    output.activate();
    setNow(1500);
    output.checkClock();
    clock.currentTime = 10.51;
    setNow(1510);
    output.checkClock();

    setNow(2010);
    output.checkClock();
    clock.currentTime = 11.02;
    setNow(2020);
    output.checkClock();

    expect(stalls()).toBe(0);
  });

  test('reports a frozen clock without a grace period while checks keep coming', () => {
    const { output, setNow, stalls } = setupOutput();
    output.activate();
    for (const ms of [1100, 1200, 1249]) {
      setNow(ms);
      output.checkClock();
    }
    expect(stalls()).toBe(0);

    setNow(1250);
    output.checkClock();

    expect(stalls()).toBe(1);
  });

  test('reports a suspended context at once even right after a long block', () => {
    const { output, clock, setNow, stalls } = setupOutput();
    output.activate();
    clock.state = 'suspended';
    setNow(1500);

    output.checkClock();

    expect(stalls()).toBe(1);
  });

  test('activate() after a stall mutes the leftover queue and starts new messages after it', () => {
    const { output, calls, gainCalls, clock, setNow } = setupOutput({ outputLatency: 0.02 });
    output.activate();
    output.send([0x90, 60, 100], 1040);
    clock.state = 'suspended';
    output.send([0x80, 60, 0], 1100);

    clock.state = 'running';
    clock.currentTime = 10.01;
    setNow(5000);
    gainCalls.length = 0;
    const before = calls.length;

    output.activate();

    expect(gainCalls).toEqual(['cancel 10.01', 'set 0 10.01', 'set 1 10.04']);
    const panics = calls.slice(before).filter(isPanic);
    expect(panics).toHaveLength(32);
    expect(panics.every((c) => Math.abs(c.time - 10.04) < 1e-9)).toBe(true);
    output.send([0x90, 62, 100], 5000);
    expect(calls.at(-1)!.time).toBeCloseTo(10.04, 9);
    expect(output.latencyMs()).toBeCloseTo(50, 6);
  });

  test('does not treat the anchor lead after a resume as a frozen clock', () => {
    const { output, clock, stalls, setNow } = setupOutput();
    output.activate();
    output.send([0x90, 60, 100], 1240);
    clock.state = 'suspended';
    output.notifyStateChange();
    clock.state = 'running';
    clock.currentTime = 10.005;
    setNow(5000);
    output.activate();

    output.send([0x90, 62, 100], 5000);
    output.send([0x80, 62, 0], 5045);
    output.checkClock();

    expect(stalls()).toBe(1);
    expect(output.isActive).toBe(true);

    for (const ms of [5100, 5200, 5300]) {
      setNow(ms);
      output.checkClock();
    }
    expect(stalls()).toBe(2);
  });

  test('resets the synth on the next activate() after a stall', () => {
    const { output, calls, clock } = setupOutput();
    output.activate();
    clock.state = 'suspended';
    output.notifyStateChange();
    clock.state = 'running';
    const before = calls.length;

    output.activate();

    expect(
      calls
        .slice(before)
        .filter((c) => c.data[0] === 0xf0)
        .map((c) => c.data),
    ).toEqual([
      [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7],
      [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
    ]);
  });

  test('resets the synth only on the first activate() without a stall', () => {
    const { output, calls } = setupOutput();
    output.activate();
    output.activate();

    expect(calls.filter((c) => c.data[0] === 0xf0).map((c) => c.data)).toEqual([
      [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7],
      [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
    ]);
  });

  test('resets the synth on the next activate() after requestReset()', () => {
    const { output, calls } = setupOutput();
    output.activate();
    const before = calls.length;

    output.requestReset();
    expect(calls.length).toBe(before);
    output.activate();

    expect(
      calls
        .slice(before)
        .filter((c) => c.data[0] === 0xf0)
        .map((c) => c.data),
    ).toEqual([
      [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7],
      [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
    ]);
  });

  test('checkClock() detects a frozen audio clock without any message', () => {
    const { output, stalls, stallTimes, setNow } = setupOutput();
    output.checkClock();
    expect(stalls()).toBe(0);
    output.activate();

    setNow(1200);
    output.checkClock();
    expect(stalls()).toBe(0);

    setNow(1300);
    output.checkClock();
    expect(stalls()).toBe(1);
    expect(stallTimes[0]).toBeCloseTo(1000, 6);
  });

  test('notifyStateChange() reports a stall only while active', () => {
    const { output, clock, stalls } = setupOutput();
    clock.state = 'interrupted';
    output.notifyStateChange();
    expect(stalls()).toBe(0);

    clock.state = 'running';
    output.activate();
    clock.state = 'interrupted';
    output.notifyStateChange();
    output.notifyStateChange();
    expect(stalls()).toBe(1);
  });

  test('halt() reports a stall at the current position once and drops later messages', () => {
    const { output, calls, clock, stalls, stallTimes } = setupOutput();
    output.activate();
    const before = calls.length;
    clock.currentTime = 12;

    output.halt();
    output.halt();
    output.send([0x90, 60, 100], 3010);

    expect(stalls()).toBe(1);
    expect(stallTimes[0]).toBeCloseTo(3000, 6);
    expect(calls).toHaveLength(before);
    expect(output.isActive).toBe(false);
  });

  test('deactivate() drops later messages and ignores a suspend without reporting a stall', () => {
    const { output, calls, clock, stalls } = setupOutput();
    output.activate();
    const before = calls.length;

    output.deactivate();
    clock.state = 'suspended';
    output.notifyStateChange();
    output.send([0x90, 60, 100], 1010);

    expect(stalls()).toBe(0);
    expect(calls).toHaveLength(before);
    expect(output.isActive).toBe(false);
  });

  test('deactivate() mutes the output so frozen voices stay silent on resume', () => {
    const { output, clock, gainCalls } = setupOutput();
    output.activate();
    clock.currentTime = 20;
    const before = gainCalls.length;

    output.deactivate();

    expect(gainCalls.slice(before)).toEqual(['cancel 20', 'set 0 20']);
  });

  test('resets the synth on the next activate() after deactivate()', () => {
    const { output, calls } = setupOutput();
    output.activate();
    const before = calls.length;

    output.deactivate();
    output.activate();

    expect(
      calls
        .slice(before)
        .filter((c) => c.data[0] === 0xf0)
        .map((c) => c.data),
    ).toEqual([
      [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7],
      [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
    ]);
  });

  test('halt() does nothing while inactive', () => {
    const { output, stalls, gainCalls } = setupOutput();
    output.halt();
    expect(stalls()).toBe(0);
    expect(gainCalls).toEqual([]);
  });

  test('latencyMs() falls back from outputLatency to baseLatency to 0', () => {
    expect(setupOutput({ outputLatency: 0.03, baseLatency: 0.01 }).output.latencyMs()).toBeCloseTo(
      30,
      6,
    );
    expect(setupOutput({ baseLatency: 0.01 }).output.latencyMs()).toBeCloseTo(10, 6);
    expect(setupOutput().output.latencyMs()).toBe(0);
  });

  test('latencyMs() adds the processing latency', () => {
    expect(setupOutput({ outputLatency: 0.03 }, 0.006).output.latencyMs()).toBeCloseTo(36, 6);
    expect(setupOutput({}, 0.006).output.latencyMs()).toBeCloseTo(6, 6);
  });
});

describe('waitForClockStart', () => {
  function setupClock(startsAfterMs: number) {
    const clock: ClockState = { currentTime: 0, state: 'running' };
    let nowMs = 0;
    const sleep = (ms: number) => {
      nowMs += ms;
      if (nowMs >= startsAfterMs) clock.currentTime = (nowMs - startsAfterMs) / 1000 + 0.01;
      return Promise.resolve();
    };
    return { clock, now: () => nowMs, sleep };
  }

  test('waits until the audio clock actually advances', async () => {
    const { clock, now, sleep } = setupClock(1000);

    await waitForClockStart(clock, { now, sleep });

    expect(now()).toBeGreaterThanOrEqual(1000);
    expect(clock.currentTime).toBeGreaterThan(0);
  });

  test('resolves after a single poll when the clock is already running', async () => {
    const clock: ClockState = { currentTime: 5, state: 'running' };
    let slept = 0;
    const sleep = () => {
      slept += 1;
      clock.currentTime += 0.01;
      return Promise.resolve();
    };

    await waitForClockStart(clock, { now: () => 0, sleep });

    expect(slept).toBe(1);
  });

  test('rejects when the audio clock does not advance before the timeout', async () => {
    const { clock, now, sleep } = setupClock(Infinity);

    await expect(waitForClockStart(clock, { now, sleep })).rejects.toThrow();
    expect(now()).toBeGreaterThanOrEqual(CLOCK_START_TIMEOUT_MS);
    expect(now()).toBeLessThan(CLOCK_START_TIMEOUT_MS + 100);
  });
});

describe('waitForClockTime', () => {
  test('resolves without sleeping when the time has already passed', async () => {
    const clock: ClockState = { currentTime: 5, state: 'running' };
    let slept = 0;
    const sleep = () => {
      slept += 1;
      return Promise.resolve();
    };

    await waitForClockTime(clock, 5, { now: () => 0, sleep });

    expect(slept).toBe(0);
  });

  test('rejects when the clock does not reach the time before the timeout', async () => {
    const clock: ClockState = { currentTime: 5, state: 'running' };
    let nowMs = 0;
    const sleep = (ms: number) => {
      nowMs += ms;
      return Promise.resolve();
    };

    await expect(waitForClockTime(clock, 5.3, { now: () => nowMs, sleep })).rejects.toThrow();
    expect(nowMs).toBeGreaterThanOrEqual(CLOCK_START_TIMEOUT_MS);
    expect(nowMs).toBeLessThan(CLOCK_START_TIMEOUT_MS + 100);
  });
});

describe('waitForSteadyClock', () => {
  function setupFreezingClock(freezeMs: number) {
    const clock: ClockState = { currentTime: 16.5733, state: 'running' };
    const start = clock.currentTime;
    let nowMs = 0;
    const sleep = (ms: number) => {
      nowMs += ms;
      if (nowMs >= freezeMs) clock.currentTime = start + nowMs / 1000;
      return Promise.resolve();
    };
    return { clock, now: () => nowMs, sleep };
  }

  test('waits out a freeze that follows the first advance of the clock', async () => {
    const { clock, now, sleep } = setupFreezingClock(1000);

    await waitForSteadyClock(clock, { now, sleep });

    expect(now()).toBeGreaterThanOrEqual(1000 + CLOCK_STEADY_WINDOW_MS);
    expect(now()).toBeLessThan(1000 + CLOCK_STEADY_WINDOW_MS * 3);
  });

  test('resolves after one window when the clock keeps pace with the wall clock', async () => {
    const { now, sleep, clock } = setupFreezingClock(0);

    await waitForSteadyClock(clock, { now, sleep });

    expect(now()).toBeGreaterThanOrEqual(CLOCK_STEADY_WINDOW_MS);
    expect(now()).toBeLessThan(CLOCK_STEADY_WINDOW_MS * 2);
  });

  test('rejects when the clock does not become steady before the timeout', async () => {
    const { clock, now, sleep } = setupFreezingClock(Infinity);

    await expect(waitForSteadyClock(clock, { now, sleep })).rejects.toThrow();
    expect(now()).toBeGreaterThanOrEqual(CLOCK_START_TIMEOUT_MS);
    expect(now()).toBeLessThan(CLOCK_START_TIMEOUT_MS + 200);
  });
});

describe('BuiltinSynthOutput hidden latency', () => {
  test('latencyMs() includes the hidden latency of the output path', () => {
    const hiddenLatency = { seconds: 0 };
    const output = new BuiltinSynthOutput({
      synth: { sendMessage: () => {} },
      clock: { currentTime: 10, state: 'running', outputLatency: 0.008 },
      gain: { cancelScheduledValues: () => {}, setValueAtTime: () => {} },
      hiddenLatency,
    });
    expect(output.latencyMs()).toBeCloseTo(8, 6);

    hiddenLatency.seconds = 0.93;

    expect(output.latencyMs()).toBeCloseTo(938, 6);
  });
});
