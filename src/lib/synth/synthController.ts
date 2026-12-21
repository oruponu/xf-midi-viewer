import { ASSET_LOAD_HINT, AssetLoadError } from '../assetLoadError.ts';
import type {
  BuiltinSynthEngine,
  BuiltinSynthEngineCallbacks,
  SoundBankLoadResult,
} from './engine.ts';
import { processorFailureNotice } from './processorFailure.ts';
import type { ProcessorFailureNotice } from './processorFailure.ts';
import {
  BUNDLED_SOUND_BANK,
  DELETE_FAILURE_MESSAGE,
  nextSoundBankToLoad,
  SAVED_LOAD_FAILURE_MESSAGE,
  saveFailureMessage,
  savedAfterAttempt,
} from './soundBank.ts';
import type { SoundBankEntry } from './soundBank.ts';
import type { StoredSoundBank } from './soundBankStore.ts';

export type BuiltinSynthStatus = 'unsupported' | 'idle' | 'loading' | 'ready' | 'error';

export interface SoundBankFile {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface BuiltinSynthDeps {
  isSupported(): boolean;
  createEngine(callbacks: BuiltinSynthEngineCallbacks): Promise<BuiltinSynthEngine>;
  loadSavedSoundBank(): Promise<StoredSoundBank | null>;
  saveSoundBank(bank: StoredSoundBank): Promise<void>;
  deleteSavedSoundBank(): Promise<void>;
  fetchBundledSoundBank(): Promise<ArrayBuffer>;
}

export interface BuiltinSynthState {
  readonly supported: boolean;
  readonly active: boolean;
  readonly engine: BuiltinSynthEngine | null;
  readonly error: string | null;
  readonly assetLoadFailed: boolean;
  readonly soundBank: SoundBankEntry | null;
  readonly savedSoundBank: SoundBankEntry | null;
  readonly notice: string | null;
  readonly processorFailure: ProcessorFailureNotice | null;
  readonly isBusy: boolean;
}

export interface BuiltinSynthController {
  getState(): BuiltinSynthState;
  subscribe(listener: () => void): () => void;
  attach(): void;
  detach(): void;
  setActive(active: boolean): void;
  setAudioIdle(audioIdle: boolean): void;
  setOnStall(onStall: (stalledAtMs: number) => void): void;
  prepare(): Promise<void>;
  retry(): void;
  unlockAudio(): void;
  loadUserSoundBank(file: SoundBankFile): Promise<void>;
  resetSoundBank(): Promise<void>;
}

// Long enough for release tails at the end of a song to fade out before suspending.
export const AUDIO_IDLE_SUSPEND_MS = 10_000;

interface LoadedEngine {
  engine: BuiltinSynthEngine;
  soundBank: SoundBankEntry;
  saved: SoundBankEntry | null;
  result: Promise<SoundBankLoadResult>;
}

const SKIPPED = Symbol('skipped');

export function builtinSynthStatus(state: BuiltinSynthState): BuiltinSynthStatus {
  if (!state.supported) return 'unsupported';
  if (state.error !== null) return 'error';
  if (state.engine) return 'ready';
  return state.active ? 'loading' : 'idle';
}

export function createBuiltinSynthController(deps: BuiltinSynthDeps): BuiltinSynthController {
  const supported = deps.isSupported();
  const initialState = (active: boolean): BuiltinSynthState => ({
    supported,
    active,
    engine: null,
    error: null,
    assetLoadFailed: false,
    soundBank: null,
    savedSoundBank: null,
    notice: null,
    processorFailure: null,
    isBusy: false,
  });
  let state = initialState(false);
  const listeners = new Set<() => void>();
  let attached = false;
  // Bumped by detach; work started in an older generation is dropped.
  let generation = 0;
  // Bumped on every load start and cancel; a load that finishes with a stale token is discarded.
  let loadToken = 0;
  let loading = false;
  let onStall: (stalledAtMs: number) => void = () => {};
  let audioIdle = false;
  let suspend: { engine: BuiltinSynthEngine; cancel: () => void } | null = null;
  let busyCount = 0;
  let storeQueue: Promise<unknown> = Promise.resolve();
  const initialSettled = new WeakMap<BuiltinSynthEngine, Promise<void>>();

  const cancelSuspend = () => {
    suspend?.cancel();
    suspend = null;
  };

  const syncSuspend = () => {
    const engine = state.engine;
    const wanted = attached && engine !== null && audioIdle && !state.isBusy;
    if (suspend && (!wanted || suspend.engine !== engine)) cancelSuspend();
    if (wanted && !suspend) {
      suspend = { engine, cancel: engine.scheduleSuspend(AUDIO_IDLE_SUSPEND_MS) };
    }
  };

  const update = (patch: Partial<BuiltinSynthState>) => {
    state = { ...state, ...patch };
    syncSuspend();
    for (const listener of [...listeners]) listener();
  };

  // Saved sound bank reads and writes run one at a time, across engines.
  const enqueueStore = <T>(task: () => Promise<T>): Promise<T> => {
    const run = storeQueue.then(task, task);
    storeQueue = run.catch(() => {});
    return run;
  };

  const loadEngine = async (callbacks: BuiltinSynthEngineCallbacks): Promise<LoadedEngine> => {
    const engine = await deps.createEngine(callbacks);
    try {
      const saved = await enqueueStore(() => deps.loadSavedSoundBank()).catch(() => null);
      if (saved) {
        const entry: SoundBankEntry = { name: saved.name, bundled: false };
        const result = engine.loadSoundBank(saved.data, {
          bundled: false,
          fallback: () => deps.fetchBundledSoundBank(),
        });
        return { engine, soundBank: entry, saved: entry, result };
      }
      const result = engine.loadSoundBank(await deps.fetchBundledSoundBank(), { bundled: true });
      return { engine, soundBank: BUNDLED_SOUND_BANK, saved: null, result };
    } catch (error) {
      engine.destroy();
      throw error;
    }
  };

  const applyInitialResult = async (loaded: LoadedEngine, loadGeneration: number) => {
    const isLive = () => loadGeneration === generation && state.engine === loaded.engine;
    let outcome: SoundBankLoadResult;
    try {
      outcome = await loaded.result;
    } catch (e) {
      if (isLive()) update(loadFailure('音源を読み込めませんでした', e));
      return;
    }
    if (outcome !== 'fallback' || !isLive()) return;
    const deleted = await enqueueStore(async () => {
      if (!isLive()) throw SKIPPED;
      await deps.deleteSavedSoundBank();
    }).then(
      () => true,
      () => false,
    );
    if (!isLive()) return;
    update(
      deleted
        ? {
            soundBank: BUNDLED_SOUND_BANK,
            savedSoundBank: null,
            notice: SAVED_LOAD_FAILURE_MESSAGE,
          }
        : {
            soundBank: BUNDLED_SOUND_BANK,
            notice: `${SAVED_LOAD_FAILURE_MESSAGE}。${DELETE_FAILURE_MESSAGE}`,
          },
    );
  };

  const beginOperation = (engine: BuiltinSynthEngine) => {
    const operationGeneration = generation;
    void engine.resumeAudio().catch(() => {});
    busyCount += 1;
    update({ isBusy: true, notice: null });
    return {
      isLive: () => operationGeneration === generation,
      settled: initialSettled.get(engine) ?? Promise.resolve(),
      end: () => {
        if (operationGeneration !== generation) return;
        busyCount -= 1;
        if (busyCount === 0) update({ isBusy: false });
      },
    };
  };

  const loadUserSoundBank = async (file: SoundBankFile): Promise<void> => {
    const engine = state.engine;
    if (!engine) return;
    const operation = beginOperation(engine);
    try {
      let data: ArrayBuffer;
      try {
        data = await file.arrayBuffer();
        await engine.loadSoundBank(data.slice(0), { bundled: false });
      } catch (e) {
        await operation.settled;
        if (operation.isLive()) {
          update({ notice: `${file.name} を読み込めませんでした: ${formatError(e)}` });
        }
        return;
      }
      await operation.settled;
      if (!operation.isLive()) return;
      const entry: SoundBankEntry = { name: file.name, bundled: false };
      update({ soundBank: entry });
      const saved = await enqueueStore(async () => {
        if (!operation.isLive()) throw SKIPPED;
        await deps.saveSoundBank({ name: file.name, data });
      }).then(
        () => true,
        () => false,
      );
      if (!operation.isLive()) return;
      const nextSaved = savedAfterAttempt(state.savedSoundBank, entry, saved);
      update(
        saved
          ? { savedSoundBank: nextSaved }
          : {
              savedSoundBank: nextSaved,
              notice: saveFailureMessage(nextSoundBankToLoad(nextSaved)),
            },
      );
    } finally {
      operation.end();
    }
  };

  const resetSoundBank = async (): Promise<void> => {
    const engine = state.engine;
    if (!engine) return;
    const operation = beginOperation(engine);
    const messages: string[] = [];
    try {
      await operation.settled;
      try {
        await enqueueStore(async () => {
          if (!operation.isLive()) throw SKIPPED;
          await deps.deleteSavedSoundBank();
        });
        if (operation.isLive()) update({ savedSoundBank: null });
      } catch {
        messages.push(DELETE_FAILURE_MESSAGE);
      }
      if (!operation.isLive()) return;
      try {
        await engine.loadSoundBank(await deps.fetchBundledSoundBank(), { bundled: true });
        if (operation.isLive()) update({ soundBank: BUNDLED_SOUND_BANK });
      } catch (e) {
        messages.push(
          e instanceof AssetLoadError
            ? `標準の音源を読み込めませんでした。${ASSET_LOAD_HINT}`
            : `標準の音源を読み込めませんでした: ${formatError(e)}`,
        );
      }
      if (operation.isLive()) update({ notice: messages.length > 0 ? messages.join(' ') : null });
    } finally {
      operation.end();
    }
  };

  const cancelLoad = () => {
    loadToken += 1;
    loading = false;
  };

  const maybeLoad = () => {
    if (!attached || !supported || !state.active || state.engine || loading) return;
    loading = true;
    loadToken += 1;
    const token = loadToken;
    const loadGeneration = generation;
    let loadedEngine: BuiltinSynthEngine | null = null;
    const callbacks: BuiltinSynthEngineCallbacks = {
      onStall: (stalledAtMs) => onStall(stalledAtMs),
      onProcessorError: (reason) => {
        const crashed = loadedEngine;
        if (!crashed || state.engine !== crashed) return;
        update({
          engine: null,
          processorFailure: processorFailureNotice(reason, state.soundBank ?? BUNDLED_SOUND_BANK),
        });
        crashed.destroy();
        maybeLoad();
      },
    };
    void loadEngine(callbacks).then(
      (loaded) => {
        if (token !== loadToken) {
          loaded.result.catch(() => {});
          loaded.engine.destroy();
          return;
        }
        loading = false;
        loadedEngine = loaded.engine;
        update({
          engine: loaded.engine,
          error: null,
          assetLoadFailed: false,
          processorFailure: null,
          soundBank: loaded.soundBank,
          savedSoundBank: loaded.saved,
        });
        initialSettled.set(loaded.engine, applyInitialResult(loaded, loadGeneration));
      },
      (e: unknown) => {
        if (token !== loadToken) return;
        loading = false;
        update({
          ...loadFailure('内蔵音源を準備できませんでした', e),
          processorFailure: null,
        });
      },
    );
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach: () => {
      attached = true;
      maybeLoad();
    },
    detach: () => {
      attached = false;
      cancelSuspend();
      generation += 1;
      busyCount = 0;
      cancelLoad();
      const previous = state.engine;
      state = initialState(state.active);
      for (const listener of [...listeners]) listener();
      previous?.destroy();
    },
    setActive: (active) => {
      if (active === state.active) return;
      if (!active) cancelLoad();
      update({ active });
      maybeLoad();
    },
    setAudioIdle: (next) => {
      audioIdle = next;
      syncSuspend();
    },
    setOnStall: (next) => {
      onStall = next;
    },
    prepare: () =>
      state.engine
        ? state.engine.prepare()
        : Promise.reject(new Error('内蔵音源の準備ができていません')),
    retry: () => {
      const previous = state.engine;
      cancelLoad();
      update({ error: null, assetLoadFailed: false, engine: null });
      previous?.destroy();
      maybeLoad();
    },
    unlockAudio: () => {
      const engine = state.engine;
      if (!engine) return;
      void engine.resumeAudio().catch(() => {});
      cancelSuspend();
      syncSuspend();
    },
    loadUserSoundBank,
    resetSoundBank,
  };
}

function loadFailure(
  message: string,
  error: unknown,
): Pick<BuiltinSynthState, 'error' | 'assetLoadFailed'> {
  return error instanceof AssetLoadError
    ? { error: '内蔵音源を読み込めませんでした。', assetLoadFailed: true }
    : { error: `${message}: ${formatError(error)}`, assetLoadFailed: false };
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
