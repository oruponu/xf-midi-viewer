import type { StoredSong } from './libraryStore.ts';
import { readSongInfo } from './songInfo.ts';
import type { SongInfo } from './songInfo.ts';

interface BatchWriter<T> {
  save: (songs: readonly T[]) => Promise<void>;
  onAdded: (songs: readonly T[]) => void;
  isCancelled: () => boolean;
}

export interface ScanFolderOptions extends BatchWriter<SongInfo> {
  names: readonly string[];
  known: ReadonlySet<string>;
  readFile: (name: string) => Promise<ArrayBuffer>;
  onRemoved: (names: string[]) => Promise<void>;
}

export interface ImportSongsOptions extends BatchWriter<StoredSong> {
  files: readonly File[];
  known: ReadonlyMap<string, number | undefined>;
}

export interface ImportResult {
  added: number;
  failed: string[];
  quotaExceeded: boolean;
  skipped: string[];
}

const MAX_SONGS = 32;
// Also bounds how much is rolled back and retried when the quota runs out.
const MAX_BYTES = 512 * 1024;
const PROGRESS_INTERVAL_MS = 100;

function createBatch<T>(
  { save, onAdded, isCancelled }: BatchWriter<T>,
  onFailure?: (song: T, error: unknown) => void,
) {
  let pending: T[] = [];
  let bytes = 0;
  // Makes the first song flush immediately.
  let lastCommit = -Infinity;

  const write = async (songs: readonly T[]): Promise<void> => {
    if (isCancelled()) return;
    try {
      await save(songs);
    } catch (error) {
      if (isCancelled()) return;
      if (songs.length === 1) {
        if (!onFailure) throw error;
        onFailure(songs[0]!, error);
        return;
      }
      // A single failing song rolls back the whole batch.
      for (const song of songs) {
        if (isCancelled()) break;
        await write([song]);
      }
      return;
    }
    if (!isCancelled()) onAdded(songs);
  };

  const flush = async () => {
    if (pending.length === 0) return;
    await write(pending);
    pending = [];
    bytes = 0;
    lastCommit = performance.now();
  };

  return {
    flush,
    wouldOverflow: (size: number) => bytes + size > MAX_BYTES,
    add: async (song: T, size = 0) => {
      pending.push(song);
      bytes += size;
      if (
        pending.length >= MAX_SONGS ||
        bytes >= MAX_BYTES ||
        performance.now() - lastCommit >= PROGRESS_INTERVAL_MS
      ) {
        await flush();
      }
    },
  };
}

export async function scanFolder(options: ScanFolderOptions): Promise<{ failed: string[] }> {
  const { names, known, readFile, onRemoved, isCancelled } = options;
  const current = new Set(names);
  const removed = [...known].filter((name) => !current.has(name));
  if (removed.length > 0) await onRemoved(removed);
  const failed: string[] = [];
  const batch = createBatch(options);
  // One at a time: each read of a cloud file can trigger a download.
  for (const name of names) {
    if (known.has(name)) continue;
    if (isCancelled()) break;
    let data: ArrayBuffer;
    try {
      data = await readFile(name);
    } catch {
      await batch.flush();
      failed.push(name);
      continue;
    }
    if (isCancelled()) break;
    await batch.add(readSongInfo(data, name));
  }
  await batch.flush();
  return { failed };
}

export async function importSongs(options: ImportSongsOptions): Promise<ImportResult> {
  const { files, known, save, onAdded, isCancelled } = options;
  const seen = new Set(known.keys());
  const result: ImportResult = { added: 0, failed: [], quotaExceeded: false, skipped: [] };
  const stopped = () => isCancelled() || result.quotaExceeded;
  const batch = createBatch<StoredSong>(
    {
      save,
      isCancelled: stopped,
      onAdded: (songs) => {
        result.added += songs.length;
        onAdded(songs);
      },
    },
    ({ info }, error) => {
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        result.quotaExceeded = true;
      } else {
        result.failed.push(info.fileName);
      }
    },
  );
  for (const file of files) {
    if (stopped()) break;
    if (seen.has(file.name)) {
      const size = known.get(file.name);
      if (size !== undefined && size !== file.size) result.skipped.push(file.name);
      continue;
    }
    seen.add(file.name);
    if (batch.wouldOverflow(file.size)) await batch.flush();
    if (stopped()) break;
    let data: ArrayBuffer;
    try {
      data = await file.arrayBuffer();
    } catch {
      await batch.flush();
      if (stopped()) break;
      result.failed.push(file.name);
      continue;
    }
    if (stopped()) break;
    const info = readSongInfo(data, file.name);
    await batch.add({ info, data }, data.byteLength);
  }
  await batch.flush();
  return result;
}
