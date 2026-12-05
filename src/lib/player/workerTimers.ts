import { windowTimers } from './scheduler.ts';
import type { TimerHandle, Timers } from './scheduler.ts';

export type TimerCommand = { type: 'set'; id: number; ms: number } | { type: 'clear'; id: number };

export interface TimerWorkerLike {
  postMessage(command: TimerCommand): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<number>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

interface Interval {
  fn: () => void;
  ms: number;
  fallbackHandle: TimerHandle | null;
}

export function createWorkerTimers(createWorker: () => TimerWorkerLike, fallback: Timers): Timers {
  const intervals = new Map<TimerHandle, Interval>();
  let worker: TimerWorkerLike | null = null;
  let failed = false;
  let ticking = false;
  let nextId = 1;

  const terminateWorker = () => {
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = null;
  };

  const switchToFallback = () => {
    terminateWorker();
    failed = true;
    for (const interval of intervals.values()) {
      if (interval.fallbackHandle === null) {
        interval.fallbackHandle = fallback.setInterval(interval.fn, interval.ms);
      }
    }
  };

  const stopFallbackTimers = () => {
    ticking = true;
    for (const interval of intervals.values()) {
      if (interval.fallbackHandle === null) continue;
      fallback.clearInterval(interval.fallbackHandle);
      interval.fallbackHandle = null;
    }
  };

  const ensureWorker = (): TimerWorkerLike | null => {
    if (worker || failed) return worker;
    try {
      worker = createWorker();
    } catch {
      failed = true;
      return null;
    }
    worker.onmessage = (event) => {
      if (!ticking) stopFallbackTimers();
      intervals.get(event.data)?.fn();
    };
    worker.onerror = switchToFallback;
    return worker;
  };

  return {
    setInterval(fn, ms) {
      const id = nextId++;
      const current = ensureWorker();
      // Loading the worker script can take longer than the lookahead, so the fallback
      // keeps scheduling until the worker's first tick arrives.
      const fallbackHandle = current && ticking ? null : fallback.setInterval(fn, ms);
      intervals.set(id, { fn, ms, fallbackHandle });
      current?.postMessage({ type: 'set', id, ms });
      return id;
    },
    clearInterval(handle) {
      const interval = intervals.get(handle);
      if (!interval) return;
      intervals.delete(handle);
      if (interval.fallbackHandle !== null) fallback.clearInterval(interval.fallbackHandle);
      worker?.postMessage({ type: 'clear', id: handle });
    },
    dispose() {
      for (const interval of intervals.values()) {
        if (interval.fallbackHandle !== null) fallback.clearInterval(interval.fallbackHandle);
      }
      intervals.clear();
      terminateWorker();
      ticking = false;
    },
  };
}

// Hidden pages throttle main-thread timers to once a second or slower, far beyond the
// lookahead, while timers in a dedicated worker keep running.
export function createSchedulerTimers(): Timers {
  return createWorkerTimers(
    () => new Worker(new URL('./timerWorker.ts', import.meta.url), { type: 'module' }),
    windowTimers,
  );
}
