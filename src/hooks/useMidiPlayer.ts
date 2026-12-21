import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPlayerController } from '../lib/player/playerController.ts';
import type {
  MidiAccessState,
  MidiOutputOption,
  PlayerFailure,
} from '../lib/player/playerController.ts';
import { createDefaultPlayerDeps } from '../lib/player/playerDeps.ts';
import type { PlaybackScheduler } from '../lib/player/scheduler.ts';
import type { KeyShiftChange } from '../lib/smf/fixedKey.ts';
import type { PlaybackSequence } from '../lib/smf/playback.ts';
import type { BuiltinSynthOutput } from '../lib/synth/builtinOutput.ts';
import type { ProcessorFailureNotice } from '../lib/synth/processorFailure.ts';
import { nextSoundBankToLoad } from '../lib/synth/soundBank.ts';
import type { SoundBankEntry } from '../lib/synth/soundBank.ts';
import { builtinSynthUnsupportedReason } from '../lib/synth/support.ts';
import { builtinSynthStatus } from '../lib/synth/synthController.ts';
import type { BuiltinSynthStatus } from '../lib/synth/synthController.ts';
import { useMediaQuery } from './useMediaQuery.ts';

export type { MidiAccessState, MidiOutputOption, PlayerFailure };

export interface BuiltinSynth {
  status: BuiltinSynthStatus;
  error: string | null;
  assetLoadFailed: boolean;
  output: BuiltinSynthOutput | null;
  soundBank: SoundBankEntry | null;
  nextSoundBank: SoundBankEntry;
  notice: string | null;
  processorFailure: ProcessorFailureNotice | null;
  isBusy: boolean;
  prepare: () => Promise<void>;
  retry: () => void;
  unlockAudio: () => void;
  loadUserSoundBank: (file: File) => Promise<void>;
  resetSoundBank: () => Promise<void>;
}

export interface MidiPlayer {
  scheduler: PlaybackScheduler;
  isPlaying: boolean;
  playbackRate: number;
  keyShift: number;
  keyShifts: readonly KeyShiftChange[];
  isKeyFixed: boolean;
  midiAccessState: MidiAccessState;
  playerError: string | null;
  failure: PlayerFailure | null;
  midiOutputs: MidiOutputOption[];
  selectedOutputId: string;
  outputReady: boolean;
  isPreparing: boolean;
  builtin: BuiltinSynth;
  requestMidiAccess: () => Promise<void>;
  selectOutput: (id: string) => void;
  play: () => void;
  pause: () => void;
  stop: () => void;
}

export function useMidiPlayer(
  sequence: PlaybackSequence | null,
  keyShiftMap: readonly KeyShiftChange[] | null,
): MidiPlayer {
  const [{ controller, scheduler }] = useState(() => {
    const deps = createDefaultPlayerDeps();
    return { controller: createPlayerController(deps), scheduler: deps.scheduler };
  });
  const { synth } = controller;
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const synthState = useSyncExternalStore(synth.subscribe, synth.getState);
  const isTouchPrimary = useMediaQuery('(pointer: coarse)');

  useEffect(() => {
    controller.attach();
    return () => controller.detach();
  }, [controller]);

  useEffect(() => controller.setSong(sequence, keyShiftMap), [controller, sequence, keyShiftMap]);
  useEffect(() => controller.setTouchPrimary(isTouchPrimary), [controller, isTouchPrimary]);

  const manualKeyShifts = useMemo(
    (): readonly KeyShiftChange[] => [{ tick: 0, semitones: state.keyShift }],
    [state.keyShift],
  );
  const keyShifts = keyShiftMap ?? manualKeyShifts;
  const isKeyFixed = keyShiftMap !== null;

  const builtin = useMemo(
    (): BuiltinSynth => ({
      status: builtinSynthStatus(synthState),
      error: synthState.supported ? synthState.error : builtinSynthUnsupportedReason(),
      assetLoadFailed: synthState.assetLoadFailed,
      output: synthState.engine?.output ?? null,
      soundBank: synthState.soundBank,
      nextSoundBank: nextSoundBankToLoad(synthState.savedSoundBank),
      notice: synthState.notice,
      processorFailure: synthState.processorFailure,
      isBusy: synthState.isBusy,
      prepare: synth.prepare,
      retry: synth.retry,
      unlockAudio: synth.unlockAudio,
      loadUserSoundBank: synth.loadUserSoundBank,
      resetSoundBank: synth.resetSoundBank,
    }),
    [synth, synthState],
  );

  return useMemo(
    () => ({
      scheduler,
      ...state,
      keyShifts,
      isKeyFixed,
      builtin,
      requestMidiAccess: controller.requestMidiAccess,
      selectOutput: controller.selectOutput,
      play: controller.play,
      pause: controller.pause,
      stop: controller.stop,
    }),
    [scheduler, state, keyShifts, isKeyFixed, builtin, controller],
  );
}
