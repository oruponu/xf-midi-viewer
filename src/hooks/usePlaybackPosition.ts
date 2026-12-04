import { useSyncExternalStore } from 'react';
import type { PlaybackScheduler } from '../lib/player/scheduler.ts';

type Primitive = string | number | boolean | null | undefined;

export function usePlaybackPosition<T extends Primitive>(
  scheduler: PlaybackScheduler,
  selector: (seconds: number) => T,
): T {
  return useSyncExternalStore(scheduler.subscribe, () => selector(scheduler.getPositionSnapshot()));
}
