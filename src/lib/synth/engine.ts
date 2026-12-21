import { WorkletSynthesizer } from 'spessasynth_lib';
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url';
import { loadAsset } from '../assetLoadError.ts';
import {
  BuiltinSynthOutput,
  waitForClockStart,
  waitForClockTime,
  waitForSteadyClock,
} from './builtinOutput.ts';
import { HiddenLatencyMeter } from './hiddenLatency.ts';
import { ProcessorFailure } from './processorFailure.ts';
import { soundBankGain } from './soundBank.ts';
import { SynthClockOffset, withClockOffset } from './synthClock.ts';
import { XgDrumKitFallback, withXgDrumKitFallback } from './xgDrumKitFallback.ts';

export type SoundBankLoadResult = 'loaded' | 'fallback';

export interface SoundBankLoadOptions {
  readonly bundled: boolean;
  readonly fallback?: () => Promise<ArrayBuffer>;
}

export interface BuiltinSynthEngine {
  readonly output: BuiltinSynthOutput;
  loadSoundBank(data: ArrayBuffer, options: SoundBankLoadOptions): Promise<SoundBankLoadResult>;
  resumeAudio(): Promise<void>;
  scheduleSuspend(delayMs: number): () => void;
  prepare(): Promise<void>;
  destroy(): void;
}

const MAIN_SOUND_BANK_ID = 'main';

// Cancels SPESSASYNTH_GAIN_FACTOR (0.6) that spessasynth applies to every voice.
const MASTER_GAIN = 1 / 0.6;

const LIMITER_OPTIONS: DynamicsCompressorOptions = {
  threshold: -6,
  knee: 0,
  ratio: 20,
  attack: 0,
  release: 0.25,
};

// Look-ahead of DynamicsCompressorNode, measured in Chrome; the API does not expose it.
const LIMITER_LATENCY_SECONDS = 0.006;

const HIDDEN_LATENCY_SAMPLE_MS = 50;

type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

export interface BuiltinSynthEngineCallbacks {
  onStall: (stalledAtMs: number) => void;
  onProcessorError: (reason: string) => void;
}

export async function createBuiltinSynthEngine({
  onStall,
  onProcessorError,
}: BuiltinSynthEngineCallbacks): Promise<BuiltinSynthEngine> {
  const context = new AudioContext({ latencyHint: 'interactive' });
  try {
    await loadAsset(() => context.audioWorklet.addModule(processorUrl));
  } catch (error) {
    void context.close();
    throw error;
  }
  let workletNode: AudioWorkletNode | undefined;
  const synth = new WorkletSynthesizer(context, {
    audioNodeCreators: {
      worklet: (ctx, name, options) => (workletNode = new AudioWorkletNode(ctx, name, options)),
    },
  });
  const clockOffset = new SynthClockOffset();
  // The bursts are only known to turn into latency in WebKit, which alone has audioSession.
  const hiddenLatency = 'audioSession' in navigator ? new HiddenLatencyMeter() : undefined;
  let hiddenLatencyTimer: ReturnType<typeof setInterval> | undefined;
  const sampleHiddenLatency = () =>
    hiddenLatency?.observe(
      performance.now() / 1000,
      context.currentTime,
      context.state === 'running',
    );
  // The timer runs only while running so that a suspended context leaves the page idle.
  const syncHiddenLatencySampling = () => {
    if (!hiddenLatency) return;
    if (context.state === 'running') {
      hiddenLatencyTimer ??= setInterval(sampleHiddenLatency, HIDDEN_LATENCY_SAMPLE_MS);
    } else {
      clearInterval(hiddenLatencyTimer);
      hiddenLatencyTimer = undefined;
    }
    sampleHiddenLatency();
  };
  syncHiddenLatencySampling();
  const kitFallback = new XgDrumKitFallback();
  const onWorkletMessage = (event: MessageEvent<unknown>) =>
    clockOffset.observeWorkletMessages(context.currentTime, event.data);
  workletNode?.port.addEventListener('message', onWorkletMessage);
  synth.setSystemParameter('gain', MASTER_GAIN);
  const gain = context.createGain();
  const limiter = new DynamicsCompressorNode(context, LIMITER_OPTIONS);
  synth.connect(gain);
  gain.connect(limiter);
  limiter.connect(context.destination);
  const output = new BuiltinSynthOutput({
    synth: withXgDrumKitFallback(withClockOffset(synth, clockOffset), kitFallback),
    clock: context,
    gain: gain.gain,
    onStall,
    processingLatency: LIMITER_LATENCY_SECONDS,
    hiddenLatency,
  });
  const onStateChange = () => {
    syncHiddenLatencySampling();
    output.notifyStateChange();
  };
  context.addEventListener('statechange', onStateChange);
  const processorFailure = new ProcessorFailure();
  if (workletNode) {
    // Chrome does not call processorerror listeners added with addEventListener.
    workletNode.onprocessorerror = (event) => {
      processorFailure.fail(new Error(event.message || '内蔵音源が停止しました'));
      output.halt();
      onProcessorError(event.message);
    };
  }

  let pending: Promise<unknown> = Promise.resolve();
  let loadCount = 0;
  let hasSoundBank = false;

  const addSoundBank = (data: ArrayBuffer) =>
    new Promise<void>((resolve, reject) => {
      loadCount += 1;
      const eventId = `xf-midi-viewer-sound-bank-${loadCount}`;
      const settle = (error?: Error) => {
        synth.eventHandler.removeEvent('soundBankError', eventId);
        if (error) reject(error);
        else resolve();
      };
      synth.eventHandler.addEvent('soundBankError', eventId, (error) => settle(error));
      synth.isReady
        .then(() => synth.soundBankManager.addSoundBank(data, MAIN_SOUND_BANK_ID))
        .then(
          () => {
            hasSoundBank = true;
            // spessasynth resets itself to GS on every sound bank load.
            output.requestReset();
            settle();
          },
          (error: unknown) => settle(error instanceof Error ? error : new Error(String(error))),
        );
    });

  const applySoundBankKind = (bundled: boolean) => {
    synth.setSystemParameter('gain', MASTER_GAIN * soundBankGain(bundled));
    kitFallback.enabled = bundled;
  };

  const loadSoundBank = (
    data: ArrayBuffer,
    options: SoundBankLoadOptions,
  ): Promise<SoundBankLoadResult> => {
    const run = async (): Promise<SoundBankLoadResult> => {
      try {
        await addSoundBank(data);
      } catch (error) {
        if (!options.fallback) throw error;
        await addSoundBank(await options.fallback());
        applySoundBankKind(true);
        return 'fallback';
      }
      applySoundBankKind(options.bundled);
      return 'loaded';
    };
    const result = processorFailure.guard(pending.then(run, run));
    pending = result.catch(() => {});
    return result;
  };

  let resumeCount = 0;

  const resumeAudio = (): Promise<void> => {
    resumeCount += 1;
    const nav = navigator as AudioSessionNavigator;
    if (nav.audioSession) nav.audioSession.type = 'playback';
    return context.resume();
  };

  // A resume requested after scheduling (a play click) wins even if the timer fires before
  // the caller cancels it. Sound bank loads may not progress while suspended, so wait for them.
  // An interrupted context returns to running on its own, so keep watching until then.
  const scheduleSuspend = (delayMs: number): (() => void) => {
    const scheduledAt = resumeCount;
    let cancelled = false;
    const suspendIfIdle = () => {
      if (cancelled || resumeCount !== scheduledAt || context.state !== 'running') return;
      output.deactivate();
      void context.suspend().catch(() => {});
    };
    const timer = setTimeout(() => {
      void pending.then(() => {
        if (cancelled) return;
        context.addEventListener('statechange', suspendIfIdle);
        suspendIfIdle();
      });
    }, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      context.removeEventListener('statechange', suspendIfIdle);
    };
  };

  const prepare = async (): Promise<void> => {
    if (processorFailure.error) throw processorFailure.error;
    const wasRunning = context.state === 'running';
    await resumeAudio();
    await pending;
    if (!hasSoundBank) throw new Error('音源が読み込まれていません');
    if (wasRunning) await waitForClockStart(context);
    else await waitForSteadyClock(context);
    output.muteUntil(Infinity);
    // activate() would keep the rest of the queue as latency.
    await waitForClockTime(context, output.queuedUntil);
    output.activate();
  };

  const destroy = () => {
    context.removeEventListener('statechange', onStateChange);
    workletNode?.port.removeEventListener('message', onWorkletMessage);
    if (workletNode) workletNode.onprocessorerror = null;
    clearInterval(hiddenLatencyTimer);
    synth.destroy();
    void context.close();
  };

  return { output, loadSoundBank, resumeAudio, scheduleSuspend, prepare, destroy };
}
