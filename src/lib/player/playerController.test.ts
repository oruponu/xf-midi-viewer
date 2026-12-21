import { describe, expect, test } from 'bun:test';
import { ASSET_LOAD_HINT } from '../assetLoadError.ts';
import type { KeyShiftChange } from '../smf/fixedKey.ts';
import type { PlaybackSequence } from '../smf/playback.ts';
import type { BuiltinSynthOutput } from '../synth/builtinOutput.ts';
import { processorFailureNotice } from '../synth/processorFailure.ts';
import { BUNDLED_SOUND_BANK } from '../synth/soundBank.ts';
import type { BuiltinSynthEngine } from '../synth/engine.ts';
import type { BuiltinSynthController, BuiltinSynthState } from '../synth/synthController.ts';
import type { MidiOutputLike } from './messages.ts';
import { CLOCK_CHECK_INTERVAL_MS, createPlayerController } from './playerController.ts';
import type { MidiAccessHandle, MidiOutputPort, PlayerController } from './playerController.ts';
import type { ControlledScheduler, SchedulerState, TimerHandle, Timers } from './scheduler.ts';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
};

const INITIAL_SCHEDULER_STATE: SchedulerState = {
  isPlaying: false,
  playbackRate: 1,
  keyShift: 0,
  mutedChannels: 0,
  soloChannels: 0,
  sendError: null,
};

class FakeScheduler implements ControlledScheduler {
  readonly calls: string[] = [];
  readonly sequenceArgs: (PlaybackSequence | null)[] = [];
  readonly shiftArgs: (readonly KeyShiftChange[] | null)[] = [];
  output: MidiOutputLike | null = null;
  setOutputCalls = 0;
  state: SchedulerState = INITIAL_SCHEDULER_STATE;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getState = () => this.state;
  getPosition = () => 0;
  getPositionSnapshot = () => 0;
  getNoteSince = (): readonly number[] => [];

  emit(patch: Partial<SchedulerState>): void {
    this.state = { ...this.state, ...patch };
    this.notify();
  }

  tickPosition(): void {
    this.notify();
  }

  seek(): void {}
  setPlaybackRate(): void {}
  setKeyShift(): void {}
  toggleMute(): void {}
  toggleSolo(): void {}
  clearChannelMasks(): void {}
  sendReset(): void {}
  bufferForRender(): void {}

  play(): void {
    this.calls.push('play');
    this.emit({ isPlaying: true });
  }
  pause(): void {
    this.calls.push('pause');
    this.emit({ isPlaying: false });
  }
  pauseAt(timeMs: number): void {
    this.calls.push(`pauseAt:${timeMs}`);
    this.emit({ isPlaying: false });
  }
  stop(): void {
    this.calls.push('stop');
    this.emit({ isPlaying: false });
  }
  dispose(): void {
    this.calls.push('dispose');
    this.emit({ isPlaying: false });
  }
  setSequence(
    sequence: PlaybackSequence | null,
    shifts: readonly KeyShiftChange[] | null = null,
  ): void {
    this.sequenceArgs.push(sequence);
    this.shiftArgs.push(shifts);
    this.calls.push(shifts ? 'setSequence+map' : 'setSequence');
  }
  setKeyShiftMap(shifts: readonly KeyShiftChange[] | null): void {
    this.shiftArgs.push(shifts);
    this.calls.push('setKeyShiftMap');
  }
  setOutput(output: MidiOutputLike | null): void {
    // Mirrors MidiScheduler.setOutput: the same output is a no-op.
    if (output === this.output) return;
    this.setOutputCalls += 1;
    this.calls.push(output ? 'output' : 'output:null');
    this.output = output;
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

class FakeBuiltinOutput {
  checkClockCalls = 0;
  send(): void {}
  checkClock(): void {
    this.checkClockCalls += 1;
  }
}

class FakeSynth implements BuiltinSynthController {
  state: BuiltinSynthState;
  readonly actives: boolean[] = [];
  readonly audioIdles: boolean[] = [];
  readonly prepares: Deferred<void>[] = [];
  attachCount = 0;
  detachCount = 0;
  onStall: (stalledAtMs: number) => void = () => {};
  onSetActive: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(supported: boolean) {
    this.state = {
      supported,
      active: false,
      engine: null,
      error: null,
      assetLoadFailed: false,
      soundBank: null,
      savedSoundBank: null,
      notice: null,
      processorFailure: null,
      isBusy: false,
    };
  }

  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setState(patch: Partial<BuiltinSynthState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  ready(output: FakeBuiltinOutput = new FakeBuiltinOutput()): FakeBuiltinOutput {
    const engine = { output: output as unknown as BuiltinSynthOutput };
    this.setState({ engine: engine as unknown as BuiltinSynthEngine });
    return output;
  }

  attach(): void {
    this.attachCount += 1;
  }
  detach(): void {
    this.detachCount += 1;
  }
  setActive(active: boolean): void {
    this.actives.push(active);
    if (active === this.state.active) return;
    this.setState({ active });
    this.onSetActive?.();
  }
  setAudioIdle(audioIdle: boolean): void {
    this.audioIdles.push(audioIdle);
  }
  setOnStall(onStall: (stalledAtMs: number) => void): void {
    this.onStall = onStall;
  }
  prepare(): Promise<void> {
    const gate = deferred();
    this.prepares.push(gate);
    return gate.promise;
  }
  retry(): void {}
  unlockAudio(): void {}
  loadUserSoundBank(): Promise<void> {
    return Promise.resolve();
  }
  resetSoundBank(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeTimers implements Timers {
  now = 0;
  private nextHandle = 1;
  private readonly intervals = new Map<TimerHandle, { fn: () => void; ms: number; due: number }>();

  setInterval = (fn: () => void, ms: number): TimerHandle => {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.intervals.set(handle, { fn, ms, due: this.now + ms });
    return handle;
  };
  clearInterval = (handle: TimerHandle): void => {
    this.intervals.delete(handle);
  };
  dispose = (): void => {};

  get activeCount(): number {
    return this.intervals.size;
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let next: { fn: () => void; ms: number; due: number } | null = null;
      for (const t of this.intervals.values()) if (!next || t.due < next.due) next = t;
      if (!next || next.due > target) break;
      this.now = next.due;
      next.due += next.ms;
      next.fn();
    }
    this.now = target;
  }
}

class FakeAccess implements MidiAccessHandle {
  ports: MidiOutputPort[];
  listener: (() => void) | null = null;
  readonly outputsById = new Map<string, MidiOutputLike>();

  constructor(ports: MidiOutputPort[] = []) {
    this.ports = ports;
  }

  outputs(): readonly MidiOutputPort[] {
    return this.ports;
  }
  getOutput(id: string): MidiOutputLike | null {
    if (!this.ports.some((port) => port.id === id && port.state === 'connected')) return null;
    let output = this.outputsById.get(id);
    if (!output) {
      output = { send: () => {} };
      this.outputsById.set(id, output);
    }
    return output;
  }
  setOnStateChange(listener: (() => void) | null): void {
    this.listener = listener;
  }
  fireStateChange(): void {
    this.listener?.();
  }
}

function port(id: string, overrides: Partial<MidiOutputPort> = {}): MidiOutputPort {
  return { id, name: id.toUpperCase(), manufacturer: 'Maker', state: 'connected', ...overrides };
}

function createFakeMidi(supported: boolean) {
  return {
    supported,
    requests: [] as Deferred<MidiAccessHandle>[],
    permission: [] as Deferred<PermissionState | null>[],
  };
}

interface SetupOptions {
  builtinSupported?: boolean;
  midiSupported?: boolean;
  preferred?: string | null;
  attach?: boolean;
  onSetActive?: (synth: FakeSynth) => void;
}

function setup(options: SetupOptions = {}) {
  const scheduler = new FakeScheduler();
  const synth = new FakeSynth(options.builtinSupported ?? true);
  const timers = new FakeTimers();
  const midi = createFakeMidi(options.midiSupported ?? true);
  const saved: string[] = [];
  const visibility = { hidden: false, listeners: new Set<() => void>() };
  if (options.onSetActive) synth.onSetActive = () => options.onSetActive?.(synth);
  const controller: PlayerController = createPlayerController({
    scheduler,
    synth,
    timers,
    isMidiSupported: () => midi.supported,
    requestMidiAccess: () => {
      const gate = deferred<MidiAccessHandle>();
      midi.requests.push(gate);
      return gate.promise;
    },
    queryMidiPermission: () => {
      const gate = deferred<PermissionState | null>();
      midi.permission.push(gate);
      return gate.promise;
    },
    loadPreferredOutputId: () => options.preferred ?? null,
    savePreferredOutputId: (id) => {
      saved.push(id);
    },
    isDocumentHidden: () => visibility.hidden,
    subscribeVisibilityChange: (listener) => {
      visibility.listeners.add(listener);
      return () => {
        visibility.listeners.delete(listener);
      };
    },
  });
  let notifications = 0;
  controller.subscribe(() => {
    notifications += 1;
  });
  if (options.attach !== false) controller.attach();
  return {
    controller,
    scheduler,
    synth,
    timers,
    midi,
    saved,
    visibility,
    notifications: () => notifications,
  };
}

function setCalls(env: ReturnType<typeof setup>): string[] {
  return env.scheduler.calls.filter((call) => call.startsWith('set'));
}

async function grantAccess(env: ReturnType<typeof setup>, access: FakeAccess): Promise<void> {
  const request = env.controller.requestMidiAccess();
  env.midi.requests.at(-1)!.resolve(access);
  await request;
}

describe('PlayerController MIDI access', () => {
  test('starts idle or unsupported', () => {
    expect(setup().controller.getState().midiAccessState).toBe('idle');
    expect(setup({ midiSupported: false }).controller.getState().midiAccessState).toBe(
      'unsupported',
    );
  });

  test('requests access when permission is granted', async () => {
    const env = setup();
    env.midi.permission[0]!.resolve('granted');
    await flush();
    expect(env.midi.requests.length).toBe(1);
    expect(env.controller.getState().midiAccessState).toBe('requesting');
  });

  test('marks denied when permission is denied', async () => {
    const env = setup();
    env.midi.permission[0]!.resolve('denied');
    await flush();
    expect(env.controller.getState().midiAccessState).toBe('denied');
    expect(env.midi.requests.length).toBe(0);

    for (const result of ['prompt', null] as const) {
      const other = setup();
      other.midi.permission[0]!.resolve(result);
      await flush();
      expect(other.controller.getState().midiAccessState).toBe('idle');
      expect(other.midi.requests.length).toBe(0);
    }
  });

  test('drops a permission result after leaving idle', async () => {
    const env = setup();
    void env.controller.requestMidiAccess();
    expect(env.controller.getState().midiAccessState).toBe('requesting');
    env.midi.permission[0]!.resolve('denied');
    await flush();
    expect(env.controller.getState().midiAccessState).toBe('requesting');
  });

  test('drops a permission result after detach and checks again on attach', async () => {
    const env = setup();
    env.controller.detach();
    env.midi.permission[0]!.resolve('granted');
    await flush();
    expect(env.midi.requests.length).toBe(0);
    env.controller.attach();
    expect(env.midi.permission.length).toBe(2);
  });

  test('reports unsupported on request', async () => {
    const env = setup({ midiSupported: false });
    await env.controller.requestMidiAccess();
    expect(env.controller.getState().midiAccessState).toBe('unsupported');
    expect(env.controller.getState().playerError).toBe(
      'このブラウザはWeb MIDI APIに対応していません。',
    );
    expect(env.midi.requests.length).toBe(0);
  });

  test('lists connected outputs after access is granted', async () => {
    const env = setup();
    await grantAccess(
      env,
      new FakeAccess([
        port('a', { name: null, manufacturer: null }),
        port('b', { state: 'disconnected' }),
      ]),
    );
    const state = env.controller.getState();
    expect(state.midiOutputs).toEqual([
      { id: 'a', name: 'MIDI 出力', manufacturer: '', state: 'connected' },
    ]);
    expect(state.midiAccessState).toBe('ready');
    expect(state.playerError).toBeNull();
  });

  test('refreshes outputs on state change', async () => {
    const env = setup();
    const access = new FakeAccess([port('a')]);
    await grantAccess(env, access);
    access.ports = [port('a'), port('c')];
    access.fireStateChange();
    expect(env.controller.getState().midiOutputs.map((o) => o.id)).toEqual(['a', 'c']);
  });

  test('reports a failed request', async () => {
    const env = setup();
    const request = env.controller.requestMidiAccess();
    env.midi.requests[0]!.reject(new Error('nope'));
    await request;
    expect(env.controller.getState().midiAccessState).toBe('denied');
    expect(env.controller.getState().playerError).toBe('nope');
  });

  test('applies a request that resolves after detach and resubscribes on attach', async () => {
    const env = setup();
    const access = new FakeAccess([port('a')]);
    const request = env.controller.requestMidiAccess();
    env.controller.detach();
    env.midi.requests[0]!.resolve(access);
    await request;
    expect(env.controller.getState().midiAccessState).toBe('ready');
    expect(env.controller.getState().midiOutputs.map((o) => o.id)).toEqual(['a']);
    expect(access.listener).toBeNull();

    access.ports = [port('a'), port('b')];
    env.controller.attach();
    expect(access.listener).not.toBeNull();
    expect(env.controller.getState().midiOutputs.map((o) => o.id)).toEqual(['a', 'b']);
    access.ports = [port('b')];
    access.fireStateChange();
    expect(env.controller.getState().midiOutputs.map((o) => o.id)).toEqual(['b']);
  });

  test('applies only the latest request', async () => {
    const env = setup();
    const first = env.controller.requestMidiAccess();
    const second = env.controller.requestMidiAccess();
    env.midi.requests[1]!.resolve(new FakeAccess([port('new')]));
    await second;
    env.midi.requests[0]!.resolve(new FakeAccess([port('old')]));
    await first;
    expect(env.controller.getState().midiOutputs.map((o) => o.id)).toEqual(['new']);
  });

  test('unsubscribes the previous access when replaced', async () => {
    const env = setup();
    const previous = new FakeAccess([port('a')]);
    await grantAccess(env, previous);
    const next = new FakeAccess([port('b')]);
    await grantAccess(env, next);
    expect(previous.listener).toBeNull();
    expect(next.listener).not.toBeNull();
    previous.ports = [port('z')];
    previous.fireStateChange();
    expect(env.controller.getState().midiOutputs.map((o) => o.id)).toEqual(['b']);
  });
});

describe('PlayerController state', () => {
  test('keeps the same state object when only the scheduler position changes', () => {
    const env = setup();
    const before = env.controller.getState();
    const notified = env.notifications();
    env.scheduler.tickPosition();
    expect(env.controller.getState()).toBe(before);
    expect(env.notifications()).toBe(notified);
  });
});

describe('PlayerController output selection', () => {
  test('reads the preferred output on creation and saves on select', async () => {
    const env = setup({ preferred: 'a' });
    await grantAccess(env, new FakeAccess([port('a')]));
    expect(env.controller.getState().selectedOutputId).toBe('a');
    env.controller.selectOutput('builtin');
    expect(env.saved).toEqual(['builtin']);
    expect(env.controller.getState().selectedOutputId).toBe('builtin');
  });

  test('resolves the selection like resolveOutputSelection', async () => {
    const fallback = setup({ builtinSupported: false });
    await grantAccess(fallback, new FakeAccess([port('x'), port('y')]));
    expect(fallback.controller.getState().selectedOutputId).toBe('x');

    const missing = setup({ preferred: 'z' });
    await grantAccess(missing, new FakeAccess([port('x')]));
    expect(missing.controller.getState().selectedOutputId).toBe('');
  });

  test('drives synth active from the preferred output', async () => {
    const env = setup();
    expect(env.synth.actives.at(-1)).toBe(true);
    await grantAccess(env, new FakeAccess([port('x')]));
    env.controller.selectOutput('x');
    expect(env.synth.actives.at(-1)).toBe(false);

    const unsupported = setup({ preferred: 'builtin', builtinSupported: false });
    expect(unsupported.synth.actives.at(-1)).toBe(false);
  });

  test('drives synth audioIdle from playing', async () => {
    const env = setup();
    env.synth.ready();
    env.scheduler.emit({ isPlaying: true });
    expect(env.synth.audioIdles.at(-1)).toBe(false);
    env.scheduler.emit({ isPlaying: false });
    expect(env.synth.audioIdles.at(-1)).toBe(true);

    await grantAccess(env, new FakeAccess([port('x')]));
    env.controller.selectOutput('x');
    env.scheduler.emit({ isPlaying: true });
    expect(env.synth.audioIdles.at(-1)).toBe(true);
  });

  test('computes outputReady', async () => {
    const env = setup();
    expect(env.controller.getState().outputReady).toBe(false);
    env.synth.ready();
    expect(env.controller.getState().outputReady).toBe(true);
    env.synth.setState({ isBusy: true });
    expect(env.controller.getState().outputReady).toBe(false);
    env.synth.setState({ isBusy: false, engine: null });
    expect(env.controller.getState().outputReady).toBe(false);

    await grantAccess(env, new FakeAccess([port('x')]));
    env.controller.selectOutput('x');
    expect(env.controller.getState().outputReady).toBe(true);
    env.controller.selectOutput('gone');
    expect(env.controller.getState().selectedOutputId).toBe('');
    expect(env.controller.getState().outputReady).toBe(false);
  });

  test('routes the scheduler output', async () => {
    const env = setup();
    expect(env.scheduler.output).toBeNull();
    const builtinOutput = env.synth.ready();
    expect(env.scheduler.output).toBe(builtinOutput as unknown as MidiOutputLike);
    env.synth.setState({ error: 'broken' });
    expect(env.scheduler.output).toBeNull();

    const access = new FakeAccess([port('x')]);
    await grantAccess(env, access);
    env.controller.selectOutput('x');
    expect(env.scheduler.output).toBe(access.getOutput('x'));
    access.ports = [];
    access.fireStateChange();
    expect(env.scheduler.output).toBeNull();
  });

  test('settles when the synth notifies during sync', () => {
    const env = setup({ onSetActive: (synth) => synth.setState({ notice: 'changed' }) });
    expect(env.synth.actives).toEqual([true]);
    expect(env.synth.state.notice).toBe('changed');
  });

  test('settles when the scheduler notifies during setOutput', async () => {
    const env = setup();
    env.synth.ready();
    const access = new FakeAccess([port('x')]);
    await grantAccess(env, access);
    const before = env.scheduler.setOutputCalls;
    env.controller.selectOutput('x');
    expect(env.scheduler.setOutputCalls - before).toBe(1);
    expect(env.scheduler.output).toBe(access.getOutput('x'));
    expect(env.controller.getState().selectedOutputId).toBe('x');
  });
});

function fakeSequence(): PlaybackSequence {
  return {} as PlaybackSequence;
}

describe('PlayerController playback', () => {
  test('plays immediately on a MIDI output', async () => {
    const env = setup();
    await grantAccess(env, new FakeAccess([port('x')]));
    env.controller.selectOutput('x');
    env.controller.play();
    expect(env.scheduler.calls.at(-1)).toBe('play');
    expect(env.synth.prepares.length).toBe(0);
  });

  test('prepares the builtin synth before playing', async () => {
    const env = setup();
    env.synth.ready();
    env.controller.play();
    expect(env.controller.getState().isPreparing).toBe(true);
    expect(env.synth.audioIdles.at(-1)).toBe(false);
    expect(env.scheduler.calls).not.toContain('play');
    env.synth.prepares[0]!.resolve();
    await flush();
    expect(env.scheduler.calls).toContain('play');
    expect(env.controller.getState().isPreparing).toBe(false);
  });

  test('ignores play while preparing or busy', async () => {
    const env = setup();
    env.synth.ready();
    env.controller.play();
    env.controller.play();
    expect(env.synth.prepares.length).toBe(1);
    env.synth.prepares[0]!.resolve();
    await flush();
    env.scheduler.pause();
    env.synth.setState({ isBusy: true });
    env.controller.play();
    expect(env.synth.prepares.length).toBe(1);
  });

  test('reports a prepare failure', async () => {
    const env = setup();
    env.synth.ready();
    env.controller.play();
    env.synth.prepares[0]!.reject(new Error('x'));
    await flush();
    const state = env.controller.getState();
    expect(state.failure).toEqual({ message: '音声を開始できませんでした: x' });
    expect(state.playerError).toBe('音声を開始できませんでした: x');
    expect(state.isPreparing).toBe(false);
  });

  test('stop and pause cancel a pending prepare', async () => {
    for (const op of ['stop', 'pause'] as const) {
      const env = setup();
      env.synth.ready();
      env.controller.play();
      env.controller[op]();
      expect(env.scheduler.calls).toContain(op);
      env.synth.prepares[0]!.resolve();
      await flush();
      expect(env.scheduler.calls).not.toContain('play');
      expect(env.controller.getState().isPreparing).toBe(false);
    }
  });

  test('a sequence or output change cancels a pending prepare', async () => {
    const changes: ((env: ReturnType<typeof setup>) => void)[] = [
      (env) => env.controller.setSong(fakeSequence(), null),
      (env) => env.controller.selectOutput('x'),
    ];
    for (const change of changes) {
      for (const outcome of ['resolve', 'reject'] as const) {
        const env = setup();
        await grantAccess(env, new FakeAccess([port('x')]));
        env.synth.ready();
        env.controller.play();
        change(env);
        if (outcome === 'resolve') env.synth.prepares[0]!.resolve();
        else env.synth.prepares[0]!.reject(new Error('late'));
        await flush();
        expect(env.scheduler.calls).not.toContain('play');
        expect(env.controller.getState().failure).toBeNull();
      }
    }
  });

  test('pauses at the stall time on the next microtask', async () => {
    const env = setup();
    env.synth.ready();
    env.synth.onStall(1234);
    expect(env.scheduler.calls).not.toContain('pauseAt:1234');
    await Promise.resolve();
    expect(env.scheduler.calls).toContain('pauseAt:1234');
  });

  test('ignores a stall after switching away from the builtin synth', async () => {
    const env = setup();
    await grantAccess(env, new FakeAccess([port('x')]));
    env.synth.ready();
    env.synth.onStall(1234);
    env.controller.selectOutput('x');
    await Promise.resolve();
    expect(env.scheduler.calls.some((call) => call.startsWith('pauseAt'))).toBe(false);
  });

  test('ignores a stall after detach and attach', async () => {
    const env = setup();
    env.synth.ready();
    env.synth.onStall(1234);
    env.controller.detach();
    env.controller.attach();
    await Promise.resolve();
    expect(env.scheduler.calls.some((call) => call.startsWith('pauseAt'))).toBe(false);
  });

  test('a stall cancels a pending prepare', async () => {
    const env = setup();
    env.synth.ready();
    env.controller.play();
    env.synth.onStall(5);
    await Promise.resolve();
    env.synth.prepares[0]!.resolve();
    await flush();
    expect(env.scheduler.calls).not.toContain('play');
  });

  test('pauses when hidden on a touch device with the builtin synth', async () => {
    const env = setup();
    await grantAccess(env, new FakeAccess([port('x')]));
    expect(env.visibility.listeners.size).toBe(0);
    env.controller.setTouchPrimary(true);
    expect(env.visibility.listeners.size).toBe(1);
    for (const listener of env.visibility.listeners) listener();
    expect(env.scheduler.calls).not.toContain('pause');
    env.visibility.hidden = true;
    for (const listener of env.visibility.listeners) listener();
    expect(env.scheduler.calls).toContain('pause');

    env.controller.setTouchPrimary(false);
    expect(env.visibility.listeners.size).toBe(0);
    env.controller.setTouchPrimary(true);
    env.controller.selectOutput('x');
    expect(env.visibility.listeners.size).toBe(0);
    env.controller.selectOutput('builtin');
    expect(env.visibility.listeners.size).toBe(1);
    env.controller.detach();
    expect(env.visibility.listeners.size).toBe(0);
  });

  test('passes the song and the key shift map in one call', () => {
    const env = setup();
    const shifts = [{ tick: 0, semitones: 2 }];
    env.controller.setSong(fakeSequence(), shifts);
    expect(setCalls(env)).toEqual(['setSequence+map']);
    expect(env.scheduler.shiftArgs).toEqual([shifts]);
    expect(env.scheduler.shiftArgs[0]).toBe(shifts);
  });

  test('passes only the key shift map when the song is unchanged', () => {
    const env = setup();
    const sequence = fakeSequence();
    const fixed = [{ tick: 0, semitones: 2 }];
    const other = [{ tick: 0, semitones: -1 }];
    env.controller.setSong(sequence, fixed);
    env.controller.setSong(sequence, other);
    env.controller.setSong(sequence, null);
    expect(setCalls(env)).toEqual(['setSequence+map', 'setKeyShiftMap', 'setKeyShiftMap']);
    expect(env.scheduler.shiftArgs[1]).toBe(other);
    expect(env.scheduler.shiftArgs[2]).toBeNull();
  });

  test('passes the next song with the same key shift map', () => {
    const env = setup();
    const first = fakeSequence();
    const second = fakeSequence();
    const shifts = [{ tick: 0, semitones: 2 }];
    env.controller.setSong(first, shifts);
    env.controller.setSong(second, shifts);
    expect(setCalls(env)).toEqual(['setSequence+map', 'setSequence+map']);
    expect(env.scheduler.sequenceArgs[1]).toBe(second);
    expect(env.scheduler.shiftArgs[1]).toBe(shifts);
  });

  test('does nothing when the song and the key shift map are unchanged', () => {
    const env = setup();
    const sequence = fakeSequence();
    const shifts = [{ tick: 0, semitones: 2 }];
    env.controller.setSong(sequence, shifts);
    env.controller.setSong(sequence, shifts);
    expect(setCalls(env)).toEqual(['setSequence+map']);
  });

  test('does not pass the song again after detach and attach', () => {
    const env = setup();
    const sequence = fakeSequence();
    const shifts = [{ tick: 0, semitones: 2 }];
    env.controller.setSong(sequence, shifts);
    env.controller.detach();
    env.controller.attach();
    env.controller.setSong(sequence, shifts);
    expect(setCalls(env)).toEqual(['setSequence+map']);
  });

  test('detach during prepare clears preparing and drops the late result', async () => {
    const env = setup();
    env.synth.ready();
    env.controller.play();
    env.controller.detach();
    expect(env.controller.getState().isPreparing).toBe(false);
    env.controller.attach();
    env.controller.play();
    expect(env.synth.prepares.length).toBe(2);
    env.synth.prepares[0]!.resolve();
    await flush();
    expect(env.scheduler.calls).not.toContain('play');
    expect(env.controller.getState().isPreparing).toBe(true);
    env.synth.prepares[1]!.resolve();
    await flush();
    expect(env.scheduler.calls).toContain('play');
  });
});

describe('PlayerController clock, failures and lifecycle', () => {
  test('checks the builtin clock while playing', async () => {
    const env = setup();
    const output = env.synth.ready();
    env.scheduler.emit({ isPlaying: true });
    env.timers.advance(CLOCK_CHECK_INTERVAL_MS * 3);
    expect(output.checkClockCalls).toBe(3);
    env.scheduler.emit({ isPlaying: false });
    env.timers.advance(CLOCK_CHECK_INTERVAL_MS * 3);
    expect(output.checkClockCalls).toBe(3);

    await grantAccess(env, new FakeAccess([port('x')]));
    env.controller.selectOutput('x');
    env.scheduler.emit({ isPlaying: true });
    env.timers.advance(CLOCK_CHECK_INTERVAL_MS * 3);
    expect(output.checkClockCalls).toBe(3);
    expect(env.timers.activeCount).toBe(0);
  });

  test('drops a prepare failure when the song changes', async () => {
    const env = setup();
    const first = fakeSequence();
    env.controller.setSong(first, null);
    env.synth.ready();
    env.controller.play();
    env.synth.prepares[0]!.reject(new Error('x'));
    await flush();
    expect(env.controller.getState().failure).not.toBeNull();
    env.controller.setSong(fakeSequence(), null);
    expect(env.controller.getState().failure).toBeNull();
    expect(env.controller.getState().playerError).toBeNull();
    env.controller.setSong(first, null);
    expect(env.controller.getState().failure).toBeNull();
  });

  test('drops a prepare failure when the output changes', async () => {
    const env = setup();
    await grantAccess(env, new FakeAccess([port('x')]));
    env.synth.ready();
    env.controller.play();
    env.synth.prepares[0]!.reject(new Error('x'));
    await flush();
    expect(env.controller.getState().failure).not.toBeNull();
    env.controller.selectOutput('x');
    expect(env.controller.getState().failure).toBeNull();
    env.controller.selectOutput('builtin');
    expect(env.controller.getState().failure).toBeNull();
  });

  test('orders failures', async () => {
    const env = setup();
    await grantAccess(env, new FakeAccess([port('x')]));
    env.synth.ready();
    env.controller.play();
    env.synth.prepares[0]!.reject(new Error('p'));
    await flush();
    env.scheduler.emit({ sendError: { error: new Error('s') } });
    expect(env.controller.getState().failure?.message).toBe('音声を開始できませんでした: p');

    env.controller.setSong(fakeSequence(), null);
    expect(env.controller.getState().failure).toEqual({ message: '音の送信に失敗しました: s' });

    const notice = processorFailureNotice('boom', BUNDLED_SOUND_BANK);
    env.scheduler.emit({ sendError: null });
    env.synth.setState({ processorFailure: notice });
    expect(env.controller.getState().failure).toBe(notice);

    env.synth.setState({ processorFailure: null, error: 'e' });
    expect(env.controller.getState().failure).toEqual({
      message: 'e',
      hint: '設定から再読み込みできます。',
    });

    env.synth.setState({ processorFailure: notice });
    env.controller.selectOutput('x');
    expect(env.controller.getState().failure).toBeNull();
  });

  test('hints at reloading the page when app files are missing', () => {
    const env = setup();
    env.synth.ready();
    env.synth.setState({ error: '内蔵音源を読み込めませんでした。', assetLoadFailed: true });
    expect(env.controller.getState().failure).toEqual({
      message: '内蔵音源を読み込めませんでした。',
      hint: ASSET_LOAD_HINT,
    });
  });

  test('playerError ignores synth failures', () => {
    const env = setup();
    env.synth.ready();
    env.synth.setState({ processorFailure: processorFailureNotice('boom', BUNDLED_SOUND_BANK) });
    expect(env.controller.getState().playerError).toBeNull();
    env.scheduler.emit({ sendError: { error: new Error('s') } });
    expect(env.controller.getState().playerError).toBe('音の送信に失敗しました: s');
  });

  test('keeps failure identity until its source changes', () => {
    const env = setup();
    env.synth.ready();
    env.scheduler.emit({ sendError: { error: new Error('s') } });
    const sendFailure = env.controller.getState().failure;
    env.scheduler.tickPosition();
    env.synth.setState({ isBusy: true });
    expect(env.controller.getState().failure).toBe(sendFailure);
    env.scheduler.emit({ sendError: { error: new Error('s') } });
    expect(env.controller.getState().failure).not.toBe(sendFailure);

    env.scheduler.emit({ sendError: null });
    env.synth.setState({ isBusy: false, error: 'e' });
    const loadFailure = env.controller.getState().failure;
    env.synth.setState({ notice: 'n' });
    expect(env.controller.getState().failure).toBe(loadFailure);
    env.synth.setState({ error: 'e2' });
    expect(env.controller.getState().failure).not.toBe(loadFailure);
  });

  test('detach tears everything down', async () => {
    const env = setup();
    const access = new FakeAccess([port('x')]);
    await grantAccess(env, access);
    const output = env.synth.ready();
    env.controller.setTouchPrimary(true);
    env.scheduler.emit({ isPlaying: true });
    env.controller.detach();
    expect(env.scheduler.calls).toContain('dispose');
    expect(env.synth.detachCount).toBe(1);
    expect(access.listener).toBeNull();
    expect(env.visibility.listeners.size).toBe(0);
    env.timers.advance(CLOCK_CHECK_INTERVAL_MS * 3);
    expect(output.checkClockCalls).toBe(0);
    expect(env.timers.activeCount).toBe(0);
  });

  test('works again after attach, detach and attach', async () => {
    const env = setup();
    env.controller.detach();
    env.controller.attach();
    expect(env.synth.attachCount).toBe(2);
    env.synth.ready();
    env.controller.play();
    env.synth.prepares[0]!.resolve();
    await flush();
    expect(env.scheduler.calls).toContain('play');
  });
});

describe('PlayerController processor failure', () => {
  test('applies a pending stall before the builtin output goes away', async () => {
    const env = setup();
    env.synth.ready();
    env.scheduler.play();
    env.synth.onStall(1234);
    env.synth.setState({ engine: null });
    const pauseAt = env.scheduler.calls.indexOf('pauseAt:1234');
    expect(pauseAt).toBeGreaterThanOrEqual(0);
    expect(pauseAt).toBeLessThan(env.scheduler.calls.lastIndexOf('output:null'));
    await Promise.resolve();
    expect(env.scheduler.calls.filter((call) => call === 'pauseAt:1234').length).toBe(1);
  });
});

describe('PlayerController repeated stalls', () => {
  test('pauses at the first of several stalls in one task', async () => {
    const env = setup();
    env.synth.ready();
    env.scheduler.play();
    env.synth.onStall(1000);
    env.synth.onStall(2000);
    await Promise.resolve();
    await Promise.resolve();
    expect(env.scheduler.calls.filter((call) => call.startsWith('pauseAt'))).toEqual([
      'pauseAt:1000',
    ]);
  });
});
