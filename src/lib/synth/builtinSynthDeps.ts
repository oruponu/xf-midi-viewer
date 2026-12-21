import { loadAsset } from '../assetLoadError.ts';
import { deleteSavedSoundBank, loadSavedSoundBank, saveSoundBank } from './soundBankStore.ts';
import { fetchBundledSoundBank, isBuiltinSynthSupported } from './support.ts';
import type { BuiltinSynthDeps } from './synthController.ts';

export const defaultBuiltinSynthDeps: BuiltinSynthDeps = {
  isSupported: isBuiltinSynthSupported,
  createEngine: async (callbacks) => {
    const { createBuiltinSynthEngine } = await loadAsset(() => import('./engine.ts'));
    return createBuiltinSynthEngine(callbacks);
  },
  loadSavedSoundBank,
  saveSoundBank,
  deleteSavedSoundBank,
  fetchBundledSoundBank,
};
