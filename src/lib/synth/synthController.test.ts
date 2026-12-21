import { describe, expect, test } from 'bun:test';
import { ASSET_LOAD_HINT, AssetLoadError } from '../assetLoadError.ts';
import type { BuiltinSynthOutput } from './builtinOutput.ts';
import type {
  BuiltinSynthEngine,
  BuiltinSynthEngineCallbacks,
  SoundBankLoadOptions,
  SoundBankLoadResult,
} from './engine.ts';
import { processorFailureNotice } from './processorFailure.ts';
import {
  BUNDLED_SOUND_BANK,
  DELETE_FAILURE_MESSAGE,
  nextSoundBankToLoad,
  SAVED_LOAD_FAILURE_MESSAGE,
  saveFailureMessage,
} from './soundBank.ts';
import type { StoredSoundBank } from './soundBankStore.ts';
import {
  AUDIO_IDLE_SUSPEND_MS,
  builtinSynthStatus,
  createBuiltinSynthController,
} from './synthController.ts';
import type { BuiltinSynthDeps, BuiltinSynthState } from './synthController.ts';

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
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0));
};

interface FakeLoad {
  data: ArrayBuffer;
  options: SoundBankLoadOptions;
  result: Deferred<SoundBankLoadResult>;
}

class FakeEngine implements BuiltinSynthEngine {
  readonly output = {} as BuiltinSynthOutput;
  readonly loads: FakeLoad[] = [];
  readonly suspends: { delayMs: number; cancelled: boolean }[] = [];
  resumeCalls = 0;
  prepareCalls = 0;
  destroyed = false;
  private failure: Error | null = null;

  readonly callbacks: BuiltinSynthEngineCallbacks;

  constructor(callbacks: BuiltinSynthEngineCallbacks) {
    this.callbacks = callbacks;
  }

  loadSoundBank(data: ArrayBuffer, options: SoundBankLoadOptions): Promise<SoundBankLoadResult> {
    const result = deferred<SoundBankLoadResult>();
    this.loads.push({ data, options, result });
    if (this.failure) result.reject(this.failure);
    return result.promise;
  }

  resumeAudio(): Promise<void> {
    this.resumeCalls += 1;
    return Promise.resolve();
  }

  scheduleSuspend(delayMs: number): () => void {
    const entry = { delayMs, cancelled: false };
    this.suspends.push(entry);
    return () => {
      entry.cancelled = true;
    };
  }

  prepare(): Promise<void> {
    this.prepareCalls += 1;
    return Promise.resolve();
  }

  destroy(): void {
    this.destroyed = true;
    this.fail(new Error('destroyed'));
  }

  crash(reason: string): void {
    this.fail(new Error('内蔵音源が停止しました'));
    this.callbacks.onProcessorError(reason);
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const load of this.loads) load.result.reject(this.failure);
  }
}

type StoreKind = 'load' | 'save' | 'delete';

function createFakeStore(initial: StoredSoundBank | null) {
  const blocks = new Map<StoreKind, Deferred<void>[]>();
  const failures = new Map<StoreKind, unknown[]>();
  const store = {
    saved: initial,
    calls: [] as StoreKind[],
    block(kind: StoreKind): Deferred<void> {
      const gate = deferred();
      blocks.set(kind, [...(blocks.get(kind) ?? []), gate]);
      return gate;
    },
    failNext(kind: StoreKind, error: unknown): void {
      failures.set(kind, [...(failures.get(kind) ?? []), error]);
    },
  };
  const run = async <T>(kind: StoreKind, apply: () => T): Promise<T> => {
    store.calls.push(kind);
    const gate = blocks.get(kind)?.shift();
    if (gate) await gate.promise;
    const failure = failures.get(kind)?.shift();
    if (failure !== undefined) throw failure;
    return apply();
  };
  const deps = {
    loadSavedSoundBank: () => run('load', () => store.saved),
    saveSoundBank: (bank: StoredSoundBank) =>
      run('save', () => {
        store.saved = bank;
      }),
    deleteSavedSoundBank: () =>
      run('delete', () => {
        store.saved = null;
      }),
  };
  return { store, deps };
}

interface PendingCreate {
  callbacks: BuiltinSynthEngineCallbacks;
  resolve(): FakeEngine;
  reject(error: unknown): void;
}

function setup({
  saved = null,
  supported = true,
}: { saved?: StoredSoundBank | null; supported?: boolean } = {}) {
  const bundled = new ArrayBuffer(8);
  const { store, deps: storeDeps } = createFakeStore(saved);
  const creates: PendingCreate[] = [];
  const fetchFailures: unknown[] = [];
  const deps: BuiltinSynthDeps = {
    isSupported: () => supported,
    createEngine: (callbacks) => {
      const engine = deferred<BuiltinSynthEngine>();
      creates.push({
        callbacks,
        resolve: () => {
          const created = new FakeEngine(callbacks);
          engine.resolve(created);
          return created;
        },
        reject: (error) => engine.reject(error),
      });
      return engine.promise;
    },
    ...storeDeps,
    fetchBundledSoundBank: async () => {
      if (fetchFailures.length > 0) throw fetchFailures.shift();
      return bundled;
    },
  };
  const controller = createBuiltinSynthController(deps);
  return {
    controller,
    creates,
    store,
    bundled,
    failNextFetch: (error: unknown) => fetchFailures.push(error),
  };
}

type Harness = ReturnType<typeof setup>;

async function ready(h: Harness, index = h.creates.length - 1): Promise<FakeEngine> {
  const engine = h.creates[index]!.resolve();
  await flush();
  return engine;
}

async function start(h: Harness): Promise<FakeEngine> {
  h.controller.attach();
  h.controller.setActive(true);
  return ready(h);
}

const savedBank = (): StoredSoundBank => ({ name: 'mine.sf2', data: new ArrayBuffer(4) });
const userEntry = { name: 'mine.sf2', bundled: false };
const assetError = () => new AssetLoadError('Failed to load an app file');

describe('BuiltinSynthController loading', () => {
  test('does not load before attach or while inactive', () => {
    const h = setup();
    h.controller.setActive(true);
    expect(h.creates).toHaveLength(0);
    const other = setup();
    other.controller.attach();
    expect(other.creates).toHaveLength(0);
    h.controller.attach();
    expect(h.creates).toHaveLength(1);
  });

  test('does not load when unsupported', () => {
    const h = setup({ supported: false });
    h.controller.attach();
    h.controller.setActive(true);
    expect(h.creates).toHaveLength(0);
    expect(builtinSynthStatus(h.controller.getState())).toBe('unsupported');
  });

  test('loads the bundled sound bank when nothing is saved', async () => {
    const h = setup();
    const engine = await start(h);
    expect(engine.loads).toHaveLength(1);
    expect(engine.loads[0]!.options).toEqual({ bundled: true });
    expect(engine.loads[0]!.data).toBe(h.bundled);
    const state = h.controller.getState();
    expect(builtinSynthStatus(state)).toBe('ready');
    expect(state.engine).toBe(engine);
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
    expect(state.savedSoundBank).toBeNull();
  });

  test('loads the saved sound bank with the bundled one as fallback', async () => {
    const saved = savedBank();
    const h = setup({ saved });
    const engine = await start(h);
    const load = engine.loads[0]!;
    expect(load.data).toBe(saved.data);
    expect(load.options.bundled).toBe(false);
    expect(await load.options.fallback!()).toBe(h.bundled);
    const state = h.controller.getState();
    expect(state.soundBank).toEqual(userEntry);
    expect(state.savedSoundBank).toEqual(userEntry);
  });

  test('treats a failed read of the saved sound bank as nothing saved', async () => {
    const h = setup({ saved: savedBank() });
    h.store.failNext('load', new Error('idb'));
    const engine = await start(h);
    expect(engine.loads[0]!.options).toEqual({ bundled: true });
    expect(h.controller.getState().savedSoundBank).toBeNull();
  });

  test('falls back and deletes the saved sound bank', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    engine.loads[0]!.result.resolve('fallback');
    await flush();
    expect(h.store.calls.filter((c) => c === 'delete')).toHaveLength(1);
    const state = h.controller.getState();
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
    expect(state.savedSoundBank).toBeNull();
    expect(state.notice).toBe(SAVED_LOAD_FAILURE_MESSAGE);
  });

  test('keeps the saved sound bank when deleting it fails', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    h.store.failNext('delete', new Error('idb'));
    engine.loads[0]!.result.resolve('fallback');
    await flush();
    const state = h.controller.getState();
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
    expect(state.savedSoundBank).toEqual(userEntry);
    expect(state.notice).toBe(`${SAVED_LOAD_FAILURE_MESSAGE}。${DELETE_FAILURE_MESSAGE}`);
  });

  test('reports a failed initial sound bank load', async () => {
    const h = setup();
    const engine = await start(h);
    engine.loads[0]!.result.reject(new Error('bad'));
    await flush();
    const state = h.controller.getState();
    expect(state.error).toBe('音源を読み込めませんでした: bad');
    expect(builtinSynthStatus(state)).toBe('error');
    expect(state.engine).toBe(engine);
  });

  test('reports a failed engine creation', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.creates[0]!.reject(new Error('no worklet'));
    await flush();
    const state = h.controller.getState();
    expect(state.error).toBe('内蔵音源を準備できませんでした: no worklet');
    expect(state.assetLoadFailed).toBe(false);
    expect(state.processorFailure).toBeNull();
    expect(builtinSynthStatus(state)).toBe('error');
  });

  test('destroys the engine when fetching the bundled sound bank fails', async () => {
    const h = setup();
    h.failNextFetch(new Error('offline'));
    const engine = await start(h);
    expect(engine.destroyed).toBe(true);
    const state = h.controller.getState();
    expect(state.engine).toBeNull();
    expect(state.error).toBe('内蔵音源を準備できませんでした: offline');
  });

  test('asks to reload the page when the engine files cannot be loaded', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.creates[0]!.reject(assetError());
    await flush();
    const state = h.controller.getState();
    expect(state.error).toBe('内蔵音源を読み込めませんでした。');
    expect(state.assetLoadFailed).toBe(true);
  });

  test('asks to reload the page when the bundled sound bank cannot be fetched', async () => {
    const h = setup();
    h.failNextFetch(assetError());
    const engine = await start(h);
    expect(engine.destroyed).toBe(true);
    const state = h.controller.getState();
    expect(state.error).toBe('内蔵音源を読み込めませんでした。');
    expect(state.assetLoadFailed).toBe(true);
  });

  test('asks to reload the page when the fallback sound bank cannot be fetched', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    engine.loads[0]!.result.reject(assetError());
    await flush();
    const state = h.controller.getState();
    expect(state.error).toBe('内蔵音源を読み込めませんでした。');
    expect(state.assetLoadFailed).toBe(true);
  });

  test('clears the asset failure once a retry succeeds', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.creates[0]!.reject(assetError());
    await flush();
    h.controller.retry();
    await ready(h);
    const state = h.controller.getState();
    expect(state.assetLoadFailed).toBe(false);
    expect(state.error).toBeNull();
  });

  test('cancels loading when deactivated before the engine arrives', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.controller.setActive(false);
    const engine = await ready(h, 0);
    expect(engine.destroyed).toBe(true);
    const state = h.controller.getState();
    expect(state.engine).toBeNull();
    expect(state.error).toBeNull();
    expect(builtinSynthStatus(state)).toBe('idle');
    h.controller.setActive(true);
    expect(h.creates).toHaveLength(2);
  });

  test('keeps the engine when deactivated after it is ready', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    h.controller.setActive(false);
    expect(engine.destroyed).toBe(false);
    expect(h.controller.getState().engine).toBe(engine);
    expect(builtinSynthStatus(h.controller.getState())).toBe('ready');
    engine.loads[0]!.result.resolve('fallback');
    await flush();
    expect(h.controller.getState().notice).toBe(SAVED_LOAD_FAILURE_MESSAGE);
    expect(h.controller.getState().soundBank).toEqual(BUNDLED_SOUND_BANK);
  });

  test('retries on reactivation only after an error without an engine', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.creates[0]!.reject(new Error('no worklet'));
    await flush();
    h.controller.setActive(false);
    h.controller.setActive(true);
    expect(h.creates).toHaveLength(2);
    expect(builtinSynthStatus(h.controller.getState())).toBe('error');
    await ready(h, 1);
    expect(h.controller.getState().error).toBeNull();
    expect(builtinSynthStatus(h.controller.getState())).toBe('ready');

    const kept = setup();
    const engine = await start(kept);
    engine.loads[0]!.result.reject(new Error('bad'));
    await flush();
    kept.controller.setActive(false);
    kept.controller.setActive(true);
    expect(kept.creates).toHaveLength(1);
  });

  test('does not reload when setActive repeats the same value', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.creates[0]!.reject(new Error('no worklet'));
    await flush();
    h.controller.setActive(true);
    expect(h.creates).toHaveLength(1);
  });

  test('getState returns the same object until something changes', async () => {
    const h = setup();
    let calls = 0;
    const unsubscribe = h.controller.subscribe(() => {
      calls += 1;
    });
    const first = h.controller.getState();
    expect(h.controller.getState()).toBe(first);
    h.controller.attach();
    h.controller.setActive(true);
    expect(calls).toBeGreaterThan(0);
    const second = h.controller.getState();
    expect(second).not.toBe(first);
    expect(h.controller.getState()).toBe(second);
    const before = calls;
    unsubscribe();
    await ready(h, 0);
    expect(calls).toBe(before);
  });

  test('derives status and next sound bank', () => {
    const base: BuiltinSynthState = setup().controller.getState();
    const engine = new FakeEngine({ onStall: () => {}, onProcessorError: () => {} });
    expect(builtinSynthStatus({ ...base, supported: false, error: 'x' })).toBe('unsupported');
    expect(builtinSynthStatus({ ...base, error: 'x', engine })).toBe('error');
    expect(builtinSynthStatus({ ...base, engine })).toBe('ready');
    expect(builtinSynthStatus({ ...base, active: true })).toBe('loading');
    expect(builtinSynthStatus(base)).toBe('idle');
  });
});

async function startLoaded(h: Harness): Promise<FakeEngine> {
  const engine = await start(h);
  engine.loads[0]!.result.resolve('loaded');
  await flush();
  return engine;
}

describe('BuiltinSynthController recovery', () => {
  test('recreates the engine after a processor failure', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    engine.crash('boom');
    const state = h.controller.getState();
    expect(state.processorFailure).toEqual(processorFailureNotice('boom', BUNDLED_SOUND_BANK));
    expect(engine.destroyed).toBe(true);
    expect(state.engine).toBeNull();
    expect(h.creates).toHaveLength(2);
    expect(builtinSynthStatus(state)).toBe('loading');
    await ready(h, 1);
    expect(h.controller.getState().processorFailure).toBeNull();
  });

  test('includes the hint only for a user sound bank', async () => {
    const user = setup({ saved: savedBank() });
    (await startLoaded(user)).crash('boom');
    expect(user.controller.getState().processorFailure?.hint).toBeDefined();
    const bundled = setup();
    (await startLoaded(bundled)).crash('boom');
    expect(bundled.controller.getState().processorFailure?.hint).toBeUndefined();
  });

  test('does not recreate after a processor failure while inactive', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    h.controller.setActive(false);
    engine.crash('boom');
    expect(h.creates).toHaveLength(1);
    expect(builtinSynthStatus(h.controller.getState())).toBe('idle');
  });

  test('ignores a processor failure from an engine that is no longer current', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    engine.crash('boom');
    await ready(h, 1);
    const before = h.controller.getState();
    engine.callbacks.onProcessorError('late');
    expect(h.controller.getState()).toBe(before);
    expect(h.creates).toHaveLength(2);
  });

  test('ignores a processor failure before the engine is ready', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.creates[0]!.callbacks.onProcessorError('early');
    expect(h.controller.getState().processorFailure).toBeNull();
    const engine = await ready(h, 0);
    expect(h.controller.getState().engine).toBe(engine);
    expect(h.creates).toHaveLength(1);
  });

  test('retry clears the error and loads again', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.creates[0]!.reject(new Error('no worklet'));
    await flush();
    h.controller.retry();
    expect(h.controller.getState().error).toBeNull();
    expect(h.creates).toHaveLength(2);

    const kept = setup();
    const engine = await start(kept);
    engine.loads[0]!.result.reject(new Error('bad'));
    await flush();
    kept.controller.retry();
    expect(engine.destroyed).toBe(true);
    expect(kept.controller.getState().engine).toBeNull();
    expect(kept.controller.getState().error).toBeNull();
    expect(kept.creates).toHaveLength(2);
  });

  test('retry while creating cancels the pending load', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.controller.retry();
    expect(h.creates).toHaveLength(2);
    const stale = await ready(h, 0);
    expect(stale.destroyed).toBe(true);
    const engine = await ready(h, 1);
    expect(h.controller.getState().engine).toBe(engine);
  });

  test('forwards stalls to the latest onStall without recreating the engine', async () => {
    const h = setup();
    const first: number[] = [];
    const second: number[] = [];
    h.controller.setOnStall((ms) => first.push(ms));
    const engine = await startLoaded(h);
    h.controller.setOnStall((ms) => second.push(ms));
    engine.callbacks.onStall(123);
    expect(second).toEqual([123]);
    expect(first).toEqual([]);
    expect(h.creates).toHaveLength(1);
  });

  test('detach destroys the engine and resets the state', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await startLoaded(h);
    h.controller.detach();
    expect(engine.destroyed).toBe(true);
    const state = h.controller.getState();
    expect(state.engine).toBeNull();
    expect(state.error).toBeNull();
    expect(state.notice).toBeNull();
    expect(state.soundBank).toBeNull();
    expect(state.savedSoundBank).toBeNull();
    expect(state.processorFailure).toBeNull();
    expect(state.isBusy).toBe(false);
    expect(state.active).toBe(true);
  });

  test('detach cancels a pending load', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.controller.detach();
    const engine = await ready(h, 0);
    expect(engine.destroyed).toBe(true);
    expect(h.controller.getState().engine).toBeNull();
  });

  test('drops initial results that arrive after detach', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    engine.loads[0]!.result.resolve('fallback');
    h.controller.detach();
    h.controller.attach();
    await flush();
    const state = h.controller.getState();
    expect(state.notice).toBeNull();
    expect(state.soundBank).toBeNull();
    expect(h.store.calls).not.toContain('delete');

    const pending = setup();
    await start(pending);
    pending.controller.detach();
    await flush();
    expect(pending.controller.getState().error).toBeNull();
  });

  test('restarts loading when attached again after detach with active kept', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.controller.detach();
    h.controller.attach();
    expect(h.creates).toHaveLength(2);
    const stale = await ready(h, 0);
    expect(stale.destroyed).toBe(true);
    const engine = await ready(h, 1);
    expect(engine.destroyed).toBe(false);
    expect(h.controller.getState().engine).toBe(engine);
  });
});

describe('BuiltinSynthController suspend and prepare', () => {
  test('schedules a suspend while idle', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    h.controller.setAudioIdle(true);
    expect(engine.suspends).toEqual([{ delayMs: AUDIO_IDLE_SUSPEND_MS, cancelled: false }]);
    expect(AUDIO_IDLE_SUSPEND_MS).toBe(10_000);
    h.controller.setAudioIdle(false);
    expect(engine.suspends[0]!.cancelled).toBe(true);
  });

  test('does not schedule without an engine', async () => {
    const h = setup();
    h.controller.attach();
    h.controller.setActive(true);
    h.controller.setAudioIdle(true);
    const engine = await ready(h, 0);
    expect(engine.suspends).toHaveLength(1);
    expect(engine.suspends[0]!.cancelled).toBe(false);
  });

  test('cancels the suspend when the engine goes away', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    h.controller.setAudioIdle(true);
    engine.crash('boom');
    expect(engine.suspends[0]!.cancelled).toBe(true);
    const next = await ready(h, 1);
    expect(next.suspends).toHaveLength(1);
    h.controller.detach();
    expect(next.suspends[0]!.cancelled).toBe(true);
  });

  test('unlockAudio resumes and reschedules', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    h.controller.setAudioIdle(true);
    h.controller.unlockAudio();
    expect(engine.resumeCalls).toBe(1);
    expect(engine.suspends).toHaveLength(2);
    expect(engine.suspends[0]!.cancelled).toBe(true);
    expect(engine.suspends[1]!.cancelled).toBe(false);

    h.controller.setAudioIdle(false);
    h.controller.unlockAudio();
    expect(engine.resumeCalls).toBe(2);
    expect(engine.suspends).toHaveLength(2);

    const none = setup();
    none.controller.unlockAudio();
    expect(none.controller.getState().engine).toBeNull();
  });

  test('prepare delegates to the engine', async () => {
    const none = setup();
    await expect(none.controller.prepare()).rejects.toThrow('内蔵音源の準備ができていません');
    const h = setup();
    const engine = await startLoaded(h);
    await h.controller.prepare();
    expect(engine.prepareCalls).toBe(1);
  });
});

function soundBankFile(name = 'mine.sf2', data = new ArrayBuffer(16)) {
  return { name, data, arrayBuffer: async () => data };
}

function blockedFile(name = 'mine.sf2') {
  const read = deferred<ArrayBuffer>();
  return { name, read, arrayBuffer: () => read.promise };
}

describe('BuiltinSynthController sound bank operations', () => {
  test('loads and saves a user sound bank', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    const file = soundBankFile();
    const done = h.controller.loadUserSoundBank(file);
    expect(h.controller.getState().isBusy).toBe(true);
    expect(h.controller.getState().notice).toBeNull();
    expect(engine.resumeCalls).toBe(1);
    await flush();
    const load = engine.loads[1]!;
    expect(load.options).toEqual({ bundled: false });
    expect(load.data).not.toBe(file.data);
    expect(load.data.byteLength).toBe(file.data.byteLength);
    load.result.resolve('loaded');
    await done;
    const state = h.controller.getState();
    expect(state.soundBank).toEqual(userEntry);
    expect(state.savedSoundBank).toEqual(userEntry);
    expect(h.store.calls.filter((c) => c === 'save')).toHaveLength(1);
    expect(h.store.saved).toEqual({ name: 'mine.sf2', data: file.data });
    expect(state.isBusy).toBe(false);
  });

  test('reports a user sound bank the engine rejects', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    const done = h.controller.loadUserSoundBank(soundBankFile());
    await flush();
    engine.loads[1]!.result.reject(new Error('bad'));
    await done;
    const state = h.controller.getState();
    expect(state.notice).toBe('mine.sf2 を読み込めませんでした: bad');
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
    expect(h.store.calls).not.toContain('save');
    expect(state.isBusy).toBe(false);
  });

  test('keeps the previous saved sound bank when saving fails', async () => {
    const previous = { name: 'old.sf2', data: new ArrayBuffer(4) };
    const h = setup({ saved: previous });
    const engine = await startLoaded(h);
    h.store.failNext('save', new Error('quota'));
    const done = h.controller.loadUserSoundBank(soundBankFile());
    await flush();
    engine.loads[1]!.result.resolve('loaded');
    await done;
    const state = h.controller.getState();
    const oldEntry = { name: 'old.sf2', bundled: false };
    expect(state.soundBank).toEqual(userEntry);
    expect(state.savedSoundBank).toEqual(oldEntry);
    expect(state.notice).toBe(saveFailureMessage(nextSoundBankToLoad(oldEntry)));
  });

  test('does nothing without an engine', async () => {
    const h = setup();
    const before = h.controller.getState();
    await h.controller.loadUserSoundBank(soundBankFile());
    await h.controller.resetSoundBank();
    expect(h.controller.getState()).toBe(before);
    expect(h.store.calls).toEqual([]);
  });

  test('resets to the bundled sound bank', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await startLoaded(h);
    const done = h.controller.resetSoundBank();
    expect(h.controller.getState().isBusy).toBe(true);
    await flush();
    const load = engine.loads.at(-1)!;
    expect(load.options).toEqual({ bundled: true });
    expect(load.data).toBe(h.bundled);
    load.result.resolve('loaded');
    await done;
    const state = h.controller.getState();
    expect(h.store.calls.filter((c) => c === 'delete')).toHaveLength(1);
    expect(state.savedSoundBank).toBeNull();
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
    expect(state.notice).toBeNull();
    expect(state.isBusy).toBe(false);
  });

  test('reports both reset failures', async () => {
    const h = setup({ saved: savedBank() });
    await startLoaded(h);
    h.store.failNext('delete', new Error('idb'));
    h.failNextFetch(new Error('offline'));
    await h.controller.resetSoundBank();
    const state = h.controller.getState();
    expect(state.savedSoundBank).toEqual(userEntry);
    expect(state.soundBank).toEqual(userEntry);
    expect(state.notice).toBe(
      `${DELETE_FAILURE_MESSAGE} 標準の音源を読み込めませんでした: offline`,
    );
    expect(state.isBusy).toBe(false);
  });

  test('reports a failed delete alone on reset', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await startLoaded(h);
    h.store.failNext('delete', new Error('idb'));
    const done = h.controller.resetSoundBank();
    await flush();
    engine.loads.at(-1)!.result.resolve('loaded');
    await done;
    const state = h.controller.getState();
    expect(state.savedSoundBank).toEqual(userEntry);
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
    expect(state.notice).toBe(DELETE_FAILURE_MESSAGE);
  });

  test('reports a failed bundled load alone on reset', async () => {
    const h = setup({ saved: savedBank() });
    await startLoaded(h);
    h.failNextFetch(new Error('offline'));
    await h.controller.resetSoundBank();
    const state = h.controller.getState();
    expect(state.savedSoundBank).toBeNull();
    expect(state.soundBank).toEqual(userEntry);
    expect(state.notice).toBe('標準の音源を読み込めませんでした: offline');
  });

  test('asks to reload the page when resetting to the bundled sound bank cannot fetch it', async () => {
    const h = setup({ saved: savedBank() });
    await startLoaded(h);
    h.failNextFetch(assetError());
    await h.controller.resetSoundBank();
    const state = h.controller.getState();
    expect(state.notice).toBe(`標準の音源を読み込めませんでした。${ASSET_LOAD_HINT}`);
    expect(state.assetLoadFailed).toBe(false);
  });

  test('does not schedule a suspend while busy', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    h.controller.setAudioIdle(true);
    const done = h.controller.loadUserSoundBank(soundBankFile());
    expect(engine.suspends[0]!.cancelled).toBe(true);
    await flush();
    engine.loads[1]!.result.resolve('loaded');
    await done;
    expect(engine.suspends).toHaveLength(2);
    expect(engine.suspends[1]!.cancelled).toBe(false);
  });

  test('waits for the initial result before applying an operation', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    const done = h.controller.loadUserSoundBank(soundBankFile('new.sf2'));
    await flush();
    const deleting = h.store.block('delete');
    engine.loads[0]!.result.resolve('fallback');
    engine.loads[1]!.result.resolve('loaded');
    await flush();
    expect(h.store.calls).toContain('delete');
    expect(h.store.calls).not.toContain('save');
    deleting.resolve();
    await done;
    const newEntry = { name: 'new.sf2', bundled: false };
    expect(h.store.calls.filter((c) => c === 'save')).toHaveLength(1);
    expect(h.store.saved?.name).toBe('new.sf2');
    expect(h.controller.getState().savedSoundBank).toEqual(newEntry);
    expect(h.controller.getState().soundBank).toEqual(newEntry);
  });

  test('serializes store writes across engines', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    const deleting = h.store.block('delete');
    engine.loads[0]!.result.resolve('fallback');
    await flush();
    h.controller.retry();
    h.creates[1]!.resolve();
    await flush();
    expect(h.store.calls).toEqual(['load', 'delete']);
    expect(h.controller.getState().engine).toBeNull();
    deleting.resolve();
    await flush();
    const next = h.controller.getState().engine as FakeEngine;
    expect(next).not.toBeNull();
    next.loads[0]!.result.resolve('loaded');
    const done = h.controller.loadUserSoundBank(soundBankFile('new.sf2'));
    await flush();
    next.loads[1]!.result.resolve('loaded');
    await done;
    expect(h.store.calls).toEqual(['load', 'delete', 'load', 'save']);
    expect(h.store.saved?.name).toBe('new.sf2');
  });

  test('keeps busy until every operation finishes', async () => {
    const h = setup();
    const first = await startLoaded(h);
    const fileA = blockedFile('a.sf2');
    const doneA = h.controller.loadUserSoundBank(fileA);
    first.crash('boom');
    const second = await ready(h, 1);
    second.loads[0]!.result.resolve('loaded');
    const doneB = h.controller.loadUserSoundBank(soundBankFile('b.sf2'));
    await flush();
    fileA.read.resolve(new ArrayBuffer(4));
    await doneA;
    expect(h.controller.getState().notice).toBe(
      'a.sf2 を読み込めませんでした: 内蔵音源が停止しました',
    );
    expect(h.controller.getState().isBusy).toBe(true);
    second.loads[1]!.result.resolve('loaded');
    await doneB;
    expect(h.controller.getState().isBusy).toBe(false);
  });

  test('reports a user sound bank interrupted by a processor failure', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    const done = h.controller.loadUserSoundBank(soundBankFile());
    await flush();
    engine.crash('boom');
    await done;
    const state = h.controller.getState();
    expect(state.notice).toBe('mine.sf2 を読み込めませんでした: 内蔵音源が停止しました');
    expect(state.isBusy).toBe(false);
  });

  test('drops operation results after detach', async () => {
    const h = setup();
    await startLoaded(h);
    const fileA = blockedFile('a.sf2');
    const doneA = h.controller.loadUserSoundBank(fileA);
    h.controller.detach();
    expect(h.controller.getState().isBusy).toBe(false);
    h.controller.attach();
    const next = await ready(h, 1);
    next.loads[0]!.result.resolve('loaded');
    const doneB = h.controller.loadUserSoundBank(soundBankFile('b.sf2'));
    await flush();
    fileA.read.resolve(new ArrayBuffer(4));
    await doneA;
    const state = h.controller.getState();
    expect(state.notice).toBeNull();
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
    expect(state.isBusy).toBe(true);
    expect(h.store.calls).not.toContain('save');
    next.loads[1]!.result.resolve('loaded');
    await doneB;
    expect(h.controller.getState().isBusy).toBe(false);
  });

  test('skips a queued save when detached while waiting', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await startLoaded(h);
    const deleting = h.store.block('delete');
    const reset = h.controller.resetSoundBank();
    await flush();
    const done = h.controller.loadUserSoundBank(soundBankFile('new.sf2'));
    await flush();
    engine.loads[1]!.result.resolve('loaded');
    await flush();
    expect(h.store.calls).toEqual(['load', 'delete']);
    h.controller.detach();
    deleting.resolve();
    await Promise.all([reset, done]);
    expect(h.store.calls).not.toContain('save');
  });
});

describe('BuiltinSynthController stale initial results', () => {
  test('does not report the initial load of a crashed engine', async () => {
    const h = setup();
    const engine = await start(h);
    engine.crash('boom');
    await flush();
    const state = h.controller.getState();
    expect(state.error).toBeNull();
    expect(builtinSynthStatus(state)).toBe('loading');
    expect(state.processorFailure).not.toBeNull();

    const inactive = setup();
    const idleEngine = await start(inactive);
    inactive.controller.setActive(false);
    idleEngine.crash('boom');
    await flush();
    expect(inactive.controller.getState().error).toBeNull();
    expect(builtinSynthStatus(inactive.controller.getState())).toBe('idle');
  });

  test('does not report the initial load of an engine replaced by retry', async () => {
    const h = setup();
    const engine = await start(h);
    h.controller.retry();
    await flush();
    expect(engine.destroyed).toBe(true);
    expect(h.controller.getState().error).toBeNull();
    expect(builtinSynthStatus(h.controller.getState())).toBe('loading');
  });

  test('does not start deleting for a replaced engine', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    engine.loads[0]!.result.resolve('fallback');
    h.controller.retry();
    await flush();
    expect(h.store.calls).not.toContain('delete');
    expect(h.controller.getState().notice).toBeNull();
  });

  test('drops the delete result when the engine is replaced during the delete', async () => {
    const h = setup({ saved: savedBank() });
    const engine = await start(h);
    const deleting = h.store.block('delete');
    engine.loads[0]!.result.resolve('fallback');
    await flush();
    expect(h.store.calls).toContain('delete');
    engine.crash('boom');
    h.creates[1]!.resolve();
    deleting.resolve();
    await flush();
    const state = h.controller.getState();
    expect(state.notice).toBeNull();
    expect(state.savedSoundBank).toBeNull();
    expect(state.soundBank).toEqual(BUNDLED_SOUND_BANK);
  });
});

describe('BuiltinSynthController unreadable sound bank file', () => {
  test('reports a sound bank file that cannot be read', async () => {
    const h = setup();
    const engine = await startLoaded(h);
    const file = { name: 'mine.sf2', arrayBuffer: () => Promise.reject(new Error('denied')) };
    await h.controller.loadUserSoundBank(file);
    const state = h.controller.getState();
    expect(state.notice).toBe('mine.sf2 を読み込めませんでした: denied');
    expect(state.isBusy).toBe(false);
    expect(engine.loads).toHaveLength(1);
    expect(h.store.calls).not.toContain('save');
  });
});
