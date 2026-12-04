import { defaultBuiltinSynthDeps } from '../synth/builtinSynthDeps.ts';
import { createBuiltinSynthController } from '../synth/synthController.ts';
import { loadPreferredOutputId, savePreferredOutputId } from './outputSelection.ts';
import type { MidiAccessHandle, PlayerDeps } from './playerController.ts';
import { MidiScheduler, windowTimers } from './scheduler.ts';
import { createSchedulerTimers } from './workerTimers.ts';

type MidiPermissionDescriptor = PermissionDescriptor & {
  name: 'midi';
  sysex?: boolean;
};

async function queryMidiPermission(): Promise<PermissionState | null> {
  if (!navigator.permissions) return null;
  try {
    const status = await navigator.permissions.query({
      name: 'midi',
      sysex: true,
    } as MidiPermissionDescriptor);
    return status.state;
  } catch {
    return null;
  }
}

function wrapMidiAccess(access: MIDIAccess): MidiAccessHandle {
  return {
    outputs: () => Array.from(access.outputs.values()),
    getOutput: (id) => access.outputs.get(id) ?? null,
    setOnStateChange: (listener) => {
      access.onstatechange = listener;
    },
  };
}

export function createDefaultPlayerDeps(): PlayerDeps & { scheduler: MidiScheduler } {
  return {
    scheduler: new MidiScheduler({ timers: createSchedulerTimers() }),
    synth: createBuiltinSynthController(defaultBuiltinSynthDeps),
    timers: windowTimers,
    isMidiSupported: () => typeof navigator.requestMIDIAccess === 'function',
    requestMidiAccess: async () =>
      wrapMidiAccess(await navigator.requestMIDIAccess({ sysex: true })),
    queryMidiPermission,
    loadPreferredOutputId,
    savePreferredOutputId,
    isDocumentHidden: () => document.visibilityState === 'hidden',
    subscribeVisibilityChange: (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
  };
}
