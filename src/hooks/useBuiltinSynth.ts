import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { BuiltinSynthOutput } from '../lib/synth/builtinOutput.ts';
import { defaultBuiltinSynthDeps } from '../lib/synth/builtinSynthDeps.ts';
import type { ProcessorFailureNotice } from '../lib/synth/processorFailure.ts';
import { nextSoundBankToLoad } from '../lib/synth/soundBank.ts';
import type { SoundBankEntry } from '../lib/synth/soundBank.ts';
import { builtinSynthUnsupportedReason } from '../lib/synth/support.ts';
import { builtinSynthStatus, createBuiltinSynthController } from '../lib/synth/synthController.ts';
import type { BuiltinSynthStatus } from '../lib/synth/synthController.ts';

export interface BuiltinSynth {
  status: BuiltinSynthStatus;
  error: string | null;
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

interface BuiltinSynthOptions {
  active: boolean;
  audioIdle: boolean;
  onStall: (stalledAtMs: number) => void;
}

export function useBuiltinSynth({ active, audioIdle, onStall }: BuiltinSynthOptions): BuiltinSynth {
  const [controller] = useState(() => createBuiltinSynthController(defaultBuiltinSynthDeps));
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  useEffect(() => {
    controller.attach();
    return () => controller.detach();
  }, [controller]);

  useEffect(() => controller.setActive(active), [controller, active]);
  useEffect(() => controller.setAudioIdle(audioIdle), [controller, audioIdle]);
  useEffect(() => controller.setOnStall(onStall), [controller, onStall]);

  return useMemo(
    () => ({
      status: builtinSynthStatus(state),
      error: state.supported ? state.error : builtinSynthUnsupportedReason(),
      output: state.engine?.output ?? null,
      soundBank: state.soundBank,
      nextSoundBank: nextSoundBankToLoad(state.savedSoundBank),
      notice: state.notice,
      processorFailure: state.processorFailure,
      isBusy: state.isBusy,
      prepare: controller.prepare,
      retry: controller.retry,
      unlockAudio: controller.unlockAudio,
      loadUserSoundBank: controller.loadUserSoundBank,
      resetSoundBank: controller.resetSoundBank,
    }),
    [controller, state],
  );
}
