import { ASSET_LOAD_HINT } from '../assetLoadError.ts';
import type { KeyShiftChange } from '../smf/fixedKey.ts';
import type { PlaybackSequence } from '../smf/playback.ts';
import type { BuiltinSynthOutput } from '../synth/builtinOutput.ts';
import { builtinSynthStatus } from '../synth/synthController.ts';
import type { BuiltinSynthController } from '../synth/synthController.ts';
import type { MidiOutputLike, MidiSendFailure } from './messages.ts';
import {
  BUILTIN_OUTPUT_ID,
  isBuiltinPreferred,
  resolveOutputSelection,
} from './outputSelection.ts';
import type { ControlledScheduler, PlaybackScheduler, TimerHandle, Timers } from './scheduler.ts';

export type MidiAccessState = 'unsupported' | 'idle' | 'requesting' | 'ready' | 'denied';

export interface MidiOutputOption {
  id: string;
  name: string;
  manufacturer: string;
  state: MIDIPortDeviceState;
}

export interface PlayerFailure {
  message: string;
  hint?: string;
}

export interface MidiOutputPort {
  readonly id: string;
  readonly name: string | null;
  readonly manufacturer: string | null;
  readonly state: MIDIPortDeviceState;
}

export interface MidiAccessHandle {
  outputs(): readonly MidiOutputPort[];
  getOutput(id: string): MidiOutputLike | null;
  setOnStateChange(listener: (() => void) | null): void;
}

export interface PlayerDeps {
  scheduler: ControlledScheduler;
  synth: BuiltinSynthController;
  timers: Timers;
  isMidiSupported(): boolean;
  requestMidiAccess(): Promise<MidiAccessHandle>;
  queryMidiPermission(): Promise<PermissionState | null>;
  loadPreferredOutputId(): string | null;
  savePreferredOutputId(id: string): void;
  isDocumentHidden(): boolean;
  subscribeVisibilityChange(listener: () => void): () => void;
}

export interface PlayerState {
  readonly isPlaying: boolean;
  readonly playbackRate: number;
  readonly keyShift: number;
  readonly midiAccessState: MidiAccessState;
  readonly playerError: string | null;
  readonly failure: PlayerFailure | null;
  readonly midiOutputs: MidiOutputOption[];
  readonly selectedOutputId: string;
  readonly outputReady: boolean;
  readonly isPreparing: boolean;
}

export interface PlayerController {
  readonly scheduler: PlaybackScheduler;
  readonly synth: BuiltinSynthController;
  getState(): PlayerState;
  subscribe(listener: () => void): () => void;
  attach(): void;
  detach(): void;
  setSong(sequence: PlaybackSequence | null, keyShiftMap: readonly KeyShiftChange[] | null): void;
  setTouchPrimary(touchPrimary: boolean): void;
  play(): void;
  pause(): void;
  stop(): void;
  selectOutput(id: string): void;
  requestMidiAccess(): Promise<void>;
}

export const CLOCK_CHECK_INTERVAL_MS = 100;

const MIDI_UNSUPPORTED_MESSAGE = 'このブラウザはWeb MIDI APIに対応していません。';

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PrepareFailure {
  failure: PlayerFailure;
  sequence: PlaybackSequence | null;
  outputId: string;
}

function sameState(a: PlayerState, b: PlayerState): boolean {
  return (Object.keys(a) as (keyof PlayerState)[]).every((key) => a[key] === b[key]);
}

export function createPlayerController(deps: PlayerDeps): PlayerController {
  const { scheduler, synth } = deps;
  const listeners = new Set<() => void>();
  let attached = false;
  let preferredOutputId = deps.loadPreferredOutputId();
  // Bumped by detach; async work started while attached earlier is dropped.
  let attachGeneration = 0;
  let access: MidiAccessHandle | null = null;
  let accessRequest = 0;
  let midiOutputs: MidiOutputOption[] = [];
  let midiAccessState: MidiAccessState = deps.isMidiSupported() ? 'idle' : 'unsupported';
  let accessError: string | null = null;
  let syncing = false;
  let dirty = false;
  let sequence: PlaybackSequence | null = null;
  let keyShiftMap: readonly KeyShiftChange[] | null = null;
  let touchPrimary = false;
  // Bumped whenever a pending prepare must no longer start playback.
  let playRequest = 0;
  let preparingRequest: number | null = null;
  let prepareFailure: PrepareFailure | null = null;
  let unsubscribeVisibility: (() => void) | null = null;
  let pendingStall: { stalledAtMs: number; generation: number } | null = null;
  let clock: { output: BuiltinSynthOutput; handle: TimerHandle } | null = null;
  // Failures are rebuilt only when their source changes so notices keep their identity.
  let sendFailureCache: { source: MidiSendFailure; failure: PlayerFailure } | null = null;
  let loadFailureCache: { message: string; failure: PlayerFailure } | null = null;
  // Last values handed to the synth and scheduler; the synth ones are reset on attach so they are sent again.
  let sentActive: boolean | null = null;
  let sentAudioIdle: boolean | null = null;
  let sentOutput: MidiOutputLike | null | undefined;

  const derive = () => {
    const synthState = synth.getState();
    const selectedOutputId = resolveOutputSelection(
      preferredOutputId,
      midiOutputs.map((output) => output.id),
      synthState.supported,
    );
    const builtinSelected = selectedOutputId === BUILTIN_OUTPUT_ID;
    const builtinOutput =
      builtinSynthStatus(synthState) === 'ready' ? (synthState.engine?.output ?? null) : null;
    return { synthState, selectedOutputId, builtinSelected, builtinOutput };
  };

  const applyEffects = () => {
    const { synthState, selectedOutputId, builtinSelected, builtinOutput } = derive();
    const active = isBuiltinPreferred(preferredOutputId, synthState.supported);
    if (active !== sentActive) {
      sentActive = active;
      synth.setActive(active);
    }
    const audioIdle = !(
      builtinSelected &&
      (scheduler.getState().isPlaying || preparingRequest !== null)
    );
    if (audioIdle !== sentAudioIdle) {
      sentAudioIdle = audioIdle;
      synth.setAudioIdle(audioIdle);
    }
    let output: MidiOutputLike | null = null;
    if (builtinSelected) output = builtinOutput;
    else if (selectedOutputId) output = access?.getOutput(selectedOutputId) ?? null;
    if (output !== sentOutput) {
      // A processor failure reports the stall and then drops the engine in the same task.
      applyPendingStall();
      sentOutput = output;
      scheduler.setOutput(output);
    }
    const clockOutput = builtinSelected && scheduler.getState().isPlaying ? builtinOutput : null;
    if (clock && clock.output !== clockOutput) stopClock();
    if (clockOutput && !clock) {
      clock = {
        output: clockOutput,
        handle: deps.timers.setInterval(() => clockOutput.checkClock(), CLOCK_CHECK_INTERVAL_MS),
      };
    }
    const watchVisibility = builtinSelected && touchPrimary;
    if (watchVisibility && !unsubscribeVisibility) {
      unsubscribeVisibility = deps.subscribeVisibilityChange(onVisibilityChange);
    } else if (!watchVisibility) {
      stopWatchingVisibility();
    }
  };

  const applyPendingStall = () => {
    const stall = pendingStall;
    pendingStall = null;
    if (!stall || stall.generation !== attachGeneration || !attached) return;
    if (!derive().builtinSelected) return;
    playRequest += 1;
    scheduler.pauseAt(stall.stalledAtMs);
  };

  const stopClock = () => {
    if (clock) deps.timers.clearInterval(clock.handle);
    clock = null;
  };

  const sendFailureOf = (source: MidiSendFailure | null): PlayerFailure | null => {
    if (!source) return null;
    if (sendFailureCache?.source !== source) {
      sendFailureCache = {
        source,
        failure: { message: `音の送信に失敗しました: ${formatError(source.error)}` },
      };
    }
    return sendFailureCache.failure;
  };

  const loadFailureOf = (
    message: string | null,
    assetLoadFailed: boolean,
  ): PlayerFailure | null => {
    if (message === null) return null;
    if (loadFailureCache?.message !== message) {
      const hint = assetLoadFailed ? ASSET_LOAD_HINT : '設定から再読み込みできます。';
      loadFailureCache = { message, failure: { message, hint } };
    }
    return loadFailureCache.failure;
  };

  const stopWatchingVisibility = () => {
    unsubscribeVisibility?.();
    unsubscribeVisibility = null;
  };

  const onVisibilityChange = () => {
    if (!deps.isDocumentHidden()) return;
    playRequest += 1;
    scheduler.pause();
  };

  const buildState = (): PlayerState => {
    const schedulerState = scheduler.getState();
    const { synthState, selectedOutputId, builtinSelected, builtinOutput } = derive();
    const activePrepareFailure = prepareFailure?.failure ?? null;
    const sendFailure = sendFailureOf(schedulerState.sendError);
    const processorFailure = builtinSelected ? synthState.processorFailure : null;
    const loadFailure = loadFailureOf(
      builtinSelected && builtinSynthStatus(synthState) === 'error' ? synthState.error : null,
      synthState.assetLoadFailed,
    );
    const outputReady = builtinSelected
      ? builtinOutput !== null && !synthState.isBusy
      : selectedOutputId !== '';
    return {
      isPlaying: schedulerState.isPlaying,
      playbackRate: schedulerState.playbackRate,
      keyShift: schedulerState.keyShift,
      midiAccessState,
      playerError: accessError ?? (activePrepareFailure ?? sendFailure)?.message ?? null,
      failure: activePrepareFailure ?? sendFailure ?? processorFailure ?? loadFailure,
      midiOutputs,
      selectedOutputId,
      outputReady,
      isPreparing: preparingRequest !== null,
    };
  };

  let state = buildState();
  let lastSelectedOutputId = state.selectedOutputId;

  // Effects inside sync can notify synchronously; nested calls are folded into the running loop.
  const sync = () => {
    if (syncing) {
      dirty = true;
      return;
    }
    syncing = true;
    try {
      do {
        dirty = false;
        const { selectedOutputId } = derive();
        if (selectedOutputId !== lastSelectedOutputId) {
          lastSelectedOutputId = selectedOutputId;
          playRequest += 1;
        }
        if (
          prepareFailure &&
          (prepareFailure.sequence !== sequence || prepareFailure.outputId !== selectedOutputId)
        ) {
          prepareFailure = null;
        }
        if (attached) applyEffects();
        const next = buildState();
        if (!sameState(next, state)) {
          state = next;
          for (const listener of [...listeners]) listener();
        }
      } while (dirty);
    } finally {
      syncing = false;
    }
  };

  const refreshOutputs = () => {
    midiOutputs = access
      ? access
          .outputs()
          .filter((output) => output.state === 'connected')
          .map((output) => ({
            id: output.id,
            name: output.name ?? 'MIDI 出力',
            manufacturer: output.manufacturer ?? '',
            state: output.state,
          }))
      : [];
  };

  const onAccessStateChange = () => {
    refreshOutputs();
    sync();
  };

  const requestMidiAccess = async (): Promise<void> => {
    if (!deps.isMidiSupported()) {
      midiAccessState = 'unsupported';
      accessError = MIDI_UNSUPPORTED_MESSAGE;
      sync();
      return;
    }
    accessRequest += 1;
    const request = accessRequest;
    midiAccessState = 'requesting';
    accessError = null;
    sync();
    try {
      const next = await deps.requestMidiAccess();
      if (request !== accessRequest) return;
      if (access && access !== next) access.setOnStateChange(null);
      access = next;
      midiAccessState = 'ready';
      refreshOutputs();
      if (attached) next.setOnStateChange(onAccessStateChange);
    } catch (error) {
      if (request !== accessRequest) return;
      midiAccessState = 'denied';
      accessError = formatError(error);
    }
    sync();
  };

  const checkPermission = () => {
    if (midiAccessState !== 'idle') return;
    const generation = attachGeneration;
    void deps.queryMidiPermission().then((permission) => {
      if (generation !== attachGeneration || midiAccessState !== 'idle') return;
      if (permission === 'granted') {
        void requestMidiAccess();
      } else if (permission === 'denied') {
        midiAccessState = 'denied';
        sync();
      }
    });
  };

  const play = () => {
    const { synthState, selectedOutputId, builtinSelected } = derive();
    if (!builtinSelected) {
      scheduler.play();
      return;
    }
    if (preparingRequest !== null || synthState.isBusy) return;
    playRequest += 1;
    const request = playRequest;
    const requestedSequence = sequence;
    preparingRequest = request;
    prepareFailure = null;
    sync();
    synth
      .prepare()
      .then(
        () => {
          if (request === playRequest) scheduler.play();
        },
        (error: unknown) => {
          if (request !== playRequest) return;
          prepareFailure = {
            failure: { message: `音声を開始できませんでした: ${formatError(error)}` },
            sequence: requestedSequence,
            outputId: selectedOutputId,
          };
        },
      )
      .finally(() => {
        if (preparingRequest === request) preparingRequest = null;
        sync();
      });
  };

  synth.setOnStall((stalledAtMs) => {
    if (pendingStall?.generation !== attachGeneration) {
      pendingStall = { stalledAtMs, generation: attachGeneration };
    }
    queueMicrotask(applyPendingStall);
  });
  scheduler.subscribe(sync);
  synth.subscribe(sync);

  return {
    scheduler,
    synth,
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    attach: () => {
      attached = true;
      sentActive = null;
      sentAudioIdle = null;
      synth.attach();
      if (access) {
        access.setOnStateChange(onAccessStateChange);
        refreshOutputs();
      }
      checkPermission();
      sync();
    },
    detach: () => {
      attached = false;
      attachGeneration += 1;
      playRequest += 1;
      preparingRequest = null;
      stopWatchingVisibility();
      stopClock();
      access?.setOnStateChange(null);
      scheduler.dispose();
      synth.detach();
      sync();
    },
    setSong: (nextSequence, nextKeyShiftMap) => {
      if (nextSequence !== sequence) {
        sequence = nextSequence;
        keyShiftMap = nextKeyShiftMap;
        playRequest += 1;
        scheduler.setSequence(nextSequence, nextKeyShiftMap);
        sync();
      } else if (nextKeyShiftMap !== keyShiftMap) {
        keyShiftMap = nextKeyShiftMap;
        scheduler.setKeyShiftMap(nextKeyShiftMap);
      }
    },
    setTouchPrimary: (next) => {
      touchPrimary = next;
      sync();
    },
    play,
    pause: () => {
      playRequest += 1;
      scheduler.pause();
    },
    stop: () => {
      playRequest += 1;
      scheduler.stop();
    },
    selectOutput: (id) => {
      deps.savePreferredOutputId(id);
      preferredOutputId = id;
      sync();
    },
    requestMidiAccess,
  };
}
