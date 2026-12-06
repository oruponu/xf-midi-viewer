import { NotSmfError, parseSmf } from './smf/parser.ts';
import type { SmfFile } from './smf/types.ts';
import { buildSong } from './song.ts';
import type { Song } from './song.ts';

export interface FileSummary {
  name: string;
  size: number;
  lastModified: number;
}

export interface SongSource extends FileSummary {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type SongErrorReason = 'notSmf' | 'broken' | 'readFailed';

export interface LoadedSong {
  file: FileSummary;
  song: Song;
}

export interface LoadFailure {
  id: number;
  file: FileSummary;
  reason: SongErrorReason;
  detail: string;
}

export interface SongState {
  current: LoadedSong | null;
  pending: FileSummary | null;
  failure: LoadFailure | null;
}

export const INITIAL_SONG_STATE: SongState = { current: null, pending: null, failure: null };

export interface SongLoader {
  load(source: SongSource, beforeSwap?: () => void): Promise<LoadedSong | null>;
}

type ReadResult =
  { ok: true; smf: SmfFile } | { ok: false; reason: SongErrorReason; detail: string };

export function createSongLoader(
  onChange: (state: SongState) => void,
  build: (smf: SmfFile) => Song = buildSong,
): SongLoader {
  let state = INITIAL_SONG_STATE;
  let latest = 0;
  let failureCount = 0;
  const update = (next: SongState) => {
    state = next;
    onChange(next);
  };
  const load = async (source: SongSource, beforeSwap?: () => void): Promise<LoadedSong | null> => {
    latest += 1;
    const token = latest;
    const file: FileSummary = {
      name: source.name,
      size: source.size,
      lastModified: source.lastModified,
    };
    update({ ...state, pending: file });
    const fail = (reason: SongErrorReason, detail: string) => {
      failureCount += 1;
      update({
        current: state.current,
        pending: null,
        failure: { id: failureCount, file, reason, detail },
      });
    };
    const result = await readSong(source);
    if (token !== latest) return null;
    if (!result.ok) {
      fail(result.reason, result.detail);
      return null;
    }
    // Stop the previous song before the slow build, which blocks the scheduler.
    beforeSwap?.();
    let song: Song;
    try {
      song = build(result.smf);
    } catch (error) {
      fail('broken', errorMessage(error));
      return null;
    }
    const loaded: LoadedSong = { file, song };
    update({ current: loaded, pending: null, failure: null });
    return loaded;
  };
  return { load };
}

async function readSong(source: SongSource): Promise<ReadResult> {
  let buffer: ArrayBuffer;
  try {
    buffer = await source.arrayBuffer();
  } catch (error) {
    return { ok: false, reason: 'readFailed', detail: errorMessage(error) };
  }
  try {
    return { ok: true, smf: parseSmf(buffer) };
  } catch (error) {
    const reason = error instanceof NotSmfError ? 'notSmf' : 'broken';
    return { ok: false, reason, detail: errorMessage(error) };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
