import { createLatestGate } from './latest.ts';
import { importSongs, scanFolder } from './libraryScan.ts';
import type { SavedLibrarySource, StoredSong } from './libraryStore.ts';
import { topLevelMidiFiles } from './midiFiles.ts';
import { isSongInfoOutdated, readSongInfo, sameSongInfo } from './songInfo.ts';
import type { SongInfo } from './songInfo.ts';
import { insertSong, sortSongs } from './songSearch.ts';

export interface LibraryNotice {
  id: number;
  kind:
    | 'readFailed'
    | 'quotaExceeded'
    | 'duplicateSkipped'
    | 'outdated'
    | 'missing'
    | 'noSongs'
    | 'loadFailed'
    | 'switchFailed'
    | 'folderUnavailable'
    | 'saveFailed'
    | 'failed';
  fileNames: string[];
}

export interface LibraryState {
  status: 'loading' | 'empty' | 'ready';
  sourceKind: 'folder' | 'stored' | null;
  folderName: string | null;
  // The folder was listed and has no MIDI files, unlike a folder still being listed.
  folderEmpty: boolean;
  // The folder has not been listed because reading it needs permission.
  needsPermission: boolean;
  songs: SongInfo[];
  progress: { done: number; total: number } | null;
  notice: LibraryNotice | null;
}

export interface LibraryActions {
  chooseFolder(): void;
  importFolder(files: readonly File[], mode: 'replace' | 'add'): void;
  refresh(options?: { prompt: boolean }): void;
  rereadAll(): void;
  openSong(fileName: string): Promise<File | null>;
  updateOpenedSong(file: File, info: SongInfo): void;
  dismissNotice(): void;
}

export interface LibraryDeps {
  pickFolder(): Promise<FileSystemDirectoryHandle | null>;
  hasReadPermission(handle: FileSystemDirectoryHandle): Promise<boolean>;
  requestReadPermission(handle: FileSystemDirectoryHandle): Promise<boolean>;
  listMidiFileNames(handle: FileSystemDirectoryHandle): Promise<string[]>;
  readFolderFile(handle: FileSystemDirectoryHandle, name: string): Promise<File>;
  loadLibrarySource(): Promise<SavedLibrarySource | null>;
  loadSongInfos(): Promise<SongInfo[]>;
  replaceLibrary(source: SavedLibrarySource): Promise<void>;
  deleteSongs(fileNames: readonly string[]): Promise<void>;
  clearSongInfos(): Promise<void>;
  putSongInfos(infos: readonly SongInfo[]): Promise<void>;
  putStoredSongs(songs: readonly StoredSong[]): Promise<void>;
  loadStoredSongData(fileName: string): Promise<ArrayBuffer | null>;
  requestPersistentStorage(): void;
}

export const INITIAL_LIBRARY_STATE: LibraryState = {
  status: 'loading',
  sourceKind: null,
  folderName: null,
  folderEmpty: false,
  needsPermission: false,
  songs: [],
  progress: null,
  notice: null,
};

const UNNAMED_FOLDER = '選択した曲';

type OpenResult =
  { kind: 'file'; file: File } | { kind: 'denied' } | { kind: 'missing' } | { kind: 'failed' };

export function createLibraryController(
  onChange: (state: LibraryState) => void,
  deps: LibraryDeps,
): {
  init(): Promise<void>;
  actions: LibraryActions;
} {
  let state = INITIAL_LIBRARY_STATE;
  let source: SavedLibrarySource | null = null;
  // The source the database last saved, so the screen can follow it when a later switch fails.
  let saved: { source: SavedLibrarySource; songs: SongInfo[] } | null = null;
  let switching = false;
  // Bumped when the folder changes or is reread; work from an older generation is dropped.
  let generation = 0;
  let scan: Promise<void> | null = null;
  let scanned = false;
  let initialized = false;
  let persistRequested = false;
  let noticeCount = 0;
  let opened: { file: File; gen: number; source: SavedLibrarySource } | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  const gate = createLatestGate();

  const update = (patch: Partial<LibraryState>) => {
    state = { ...state, ...patch };
    onChange(state);
  };
  const showNotice = (kind: LibraryNotice['kind'], fileNames: string[]) => {
    noticeCount += 1;
    update({ notice: { id: noticeCount, kind, fileNames } });
  };
  const addSongs = (infos: readonly SongInfo[], done: number, total: number) => {
    update({ songs: infos.reduce(insertSong, state.songs), progress: { done, total } });
  };
  const replaceSong = (info: SongInfo) => {
    if (state.songs.some((s) => s.fileName === info.fileName)) {
      update({ songs: insertSong(state.songs, info) });
    }
  };
  const removeSongs = (fileNames: readonly string[]) => {
    const removed = new Set(fileNames);
    update({ songs: state.songs.filter((s) => !removed.has(s.fileName)) });
  };

  // Writes run one at a time so that clearing the library never overtakes an older write.
  const enqueue = <T>(write: () => Promise<T>): Promise<T> => {
    const next = writes.then(write);
    writes = next.catch(() => {});
    return next;
  };

  const sourceName = (s: SavedLibrarySource) => (s.kind === 'folder' ? s.handle.name : s.name);

  const replaceSource = async (next: SavedLibrarySource): Promise<number | null> => {
    generation += 1;
    const gen = generation;
    gate.invalidate();
    scan = null;
    scanned = false;
    switching = true;
    update({ progress: null });
    let failure: { error: unknown } | null = null;
    try {
      await enqueue(async () => {
        if (gen !== generation) return;
        await deps.replaceLibrary(next);
        saved = { source: next, songs: [] };
      });
    } catch (error) {
      failure = { error };
    }
    if (gen !== generation) return null;
    // A stored batch may have committed while the switch cancelled its screen update.
    if (failure && source?.kind === 'stored' && saved?.source === source) {
      try {
        const infos = await deps.loadSongInfos();
        if (gen === generation) update({ songs: sortSongs(infos) });
      } catch (error) {
        console.error('Failed to reload the song library', error);
      }
      if (gen !== generation) return null;
    }
    switching = false;
    if (failure) {
      console.error('Failed to switch the song library', failure.error);
      showNotice('switchFailed', []);
      await showSaved(gen);
      return null;
    }
    source = next;
    update({
      status: 'ready',
      sourceKind: next.kind,
      folderName: sourceName(next),
      folderEmpty: false,
      needsPermission: false,
      songs: [],
      progress: null,
      notice: null,
    });
    return gen;
  };

  const showSaved = async (gen: number) => {
    const target = saved;
    if ((target?.source ?? null) !== source || state.status === 'loading') {
      source = target?.source ?? null;
      update(
        target === null
          ? {
              status: 'empty',
              sourceKind: null,
              folderName: null,
              folderEmpty: false,
              needsPermission: false,
              songs: [],
              progress: null,
            }
          : {
              status: 'ready',
              sourceKind: target.source.kind,
              folderName: sourceName(target.source),
              folderEmpty: false,
              needsPermission: false,
              songs: sortSongs(target.songs),
              progress: null,
            },
      );
    }
    if (target?.source.kind === 'folder') await scanIfPermitted(target.source.handle, gen);
  };

  const runScan = async (
    handle: FileSystemDirectoryHandle,
    gen: number,
    listed: string[] | undefined,
  ) => {
    const cancelled = () => gen !== generation;
    update({ needsPermission: false });
    let names: string[];
    try {
      names = listed ?? (await deps.listMidiFileNames(handle));
    } catch (error) {
      if (cancelled()) return;
      console.error('Failed to read the song folder', error);
      update({ folderEmpty: false });
      showNotice('folderUnavailable', [handle.name]);
      return;
    }
    if (cancelled()) return;
    update({ folderEmpty: names.length === 0 });
    try {
      const known = new Set(state.songs.map((s) => s.fileName));
      const total = names.filter((name) => !known.has(name)).length;
      let done = 0;
      if (total > 0) update({ progress: { done, total } });
      const { failed } = await scanFolder({
        names,
        known,
        readFile: async (name) => (await deps.readFolderFile(handle, name)).arrayBuffer(),
        onRemoved: async (removed) => {
          await enqueue(async () => {
            if (!cancelled()) await deps.deleteSongs(removed);
          });
          if (!cancelled()) removeSongs(removed);
        },
        save: (infos) =>
          enqueue(async () => {
            if (!cancelled()) await deps.putSongInfos(infos);
          }),
        onAdded: (infos) => {
          done += infos.length;
          addSongs(infos, done, total);
        },
        isCancelled: cancelled,
      });
      if (cancelled()) return;
      scanned = true;
      update({ progress: null });
      if (failed.length > 0) showNotice('readFailed', failed);
    } catch (error) {
      if (cancelled()) return;
      update({ progress: null });
      console.error('Failed to save the song library', error);
      showNotice('saveFailed', []);
    }
  };

  const trackScan = (task: Promise<void>): Promise<void> => {
    const run: Promise<void> = task.finally(() => {
      if (scan === run) scan = null;
    });
    scan = run;
    return run;
  };

  const startScan = (): Promise<void> => {
    if (scan) return scan;
    if (switching || source?.kind !== 'folder') return Promise.resolve();
    return trackScan(runScan(source.handle, generation, undefined));
  };

  const scanIfPermitted = async (handle: FileSystemDirectoryHandle, gen: number) => {
    try {
      const permitted = await deps.hasReadPermission(handle);
      if (gen !== generation) return;
      if (permitted) void startScan();
      else update({ needsPermission: true });
    } catch (error) {
      console.error('Failed to read the song folder', error);
    }
  };

  const recomputeStoredSongs = async (
    current: SavedLibrarySource,
    gen: number,
    infos: readonly SongInfo[],
  ) => {
    const stale = () => gen !== generation || current !== source;
    const listed = (fileName: string) => state.songs.some((s) => s.fileName === fileName);
    for (const target of infos.filter((s) => isSongInfoOutdated(s) || s.size === undefined)) {
      if (stale()) return;
      let data: ArrayBuffer | null;
      try {
        data = await deps.loadStoredSongData(target.fileName);
      } catch (error) {
        console.error('Failed to read a stored song', error);
        continue;
      }
      if (data === null) continue;
      const info = readSongInfo(data, target.fileName);
      let written = false;
      try {
        await enqueue(async () => {
          if (stale() || !listed(info.fileName)) return;
          await deps.putSongInfos([info]);
          written = true;
        });
      } catch (error) {
        if (stale()) return;
        console.error('Failed to save the song library', error);
        showNotice('saveFailed', []);
        return;
      }
      if (written && !stale()) replaceSong(info);
    }
  };

  const ensurePermission = async (handle: FileSystemDirectoryHandle, prompt: boolean) =>
    (await deps.hasReadPermission(handle)) ||
    (prompt && (await deps.requestReadPermission(handle)));

  const readSong = async (current: SavedLibrarySource, fileName: string): Promise<OpenResult> => {
    if (current.kind === 'stored') {
      const data = await deps.loadStoredSongData(fileName);
      return data ? { kind: 'file', file: new File([data], fileName) } : { kind: 'missing' };
    }
    if (!(await ensurePermission(current.handle, true))) return { kind: 'denied' };
    try {
      return { kind: 'file', file: await deps.readFolderFile(current.handle, fileName) };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return { kind: 'missing' };
      }
      return { kind: 'failed' };
    }
  };

  const init = async () => {
    if (initialized) return;
    initialized = true;
    const gen = generation;
    let loaded: SavedLibrarySource | null;
    let infos: SongInfo[];
    try {
      // Queued so that a folder switch started meanwhile saves after this read.
      [loaded, infos] = await enqueue(() =>
        Promise.all([deps.loadLibrarySource(), deps.loadSongInfos()]),
      );
    } catch (error) {
      console.error('Failed to load the song library', error);
      if (gen !== generation) return;
      update({ status: 'empty' });
      showNotice('loadFailed', []);
      return;
    }
    saved = loaded === null ? null : { source: loaded, songs: infos };
    if (gen !== generation) return;
    if (loaded === null) {
      update({ status: 'empty' });
      return;
    }
    source = loaded;
    update({
      status: 'ready',
      sourceKind: loaded.kind,
      folderName: sourceName(loaded),
      songs: sortSongs(infos),
    });
    if (loaded.kind === 'stored') {
      report(recomputeStoredSongs(loaded, gen, infos));
      return;
    }
    if (infos.some(isSongInfoOutdated)) showNotice('outdated', []);
    await scanIfPermitted(loaded.handle, gen);
  };

  const chooseFolder = async () => {
    const handle = await deps.pickFolder();
    if (handle === null) return;
    const gen = await replaceSource({ kind: 'folder', handle });
    if (gen === generation) void startScan();
  };

  const importFolder = async (files: readonly File[], mode: 'replace' | 'add') => {
    const midiFiles = topLevelMidiFiles(files);
    if (midiFiles.length === 0) {
      showNotice('noSongs', []);
      return;
    }
    if (!persistRequested) {
      persistRequested = true;
      deps.requestPersistentStorage();
    }
    const folder = midiFiles[0]!.webkitRelativePath?.split('/')[0];
    // Adding during a switch would land in the folder being saved, so it replaces instead.
    const gen =
      mode === 'replace' || switching || source?.kind !== 'stored'
        ? await replaceSource({ kind: 'stored', name: folder || UNNAMED_FOLDER })
        : generation;
    if (gen === null || gen !== generation) return;
    // An Add must check duplicates against the preceding import's committed songs.
    const previous = scan ?? Promise.resolve();
    await trackScan(previous.then(() => runImport(midiFiles, gen)));
  };

  const runImport = async (midiFiles: readonly File[], gen: number) => {
    const cancelled = () => gen !== generation;
    if (cancelled()) return;
    const known = new Map(state.songs.map((s) => [s.fileName, s.size]));
    const total = new Set(midiFiles.map((f) => f.name).filter((name) => !known.has(name))).size;
    let done = 0;
    update({ progress: { done, total } });
    const result = await importSongs({
      files: midiFiles,
      known,
      save: (songs) =>
        enqueue(async () => {
          if (!cancelled()) await deps.putStoredSongs(songs);
        }),
      onAdded: (songs) => {
        done += songs.length;
        addSongs(
          songs.map((s) => s.info),
          done,
          total,
        );
      },
      isCancelled: cancelled,
    });
    if (cancelled()) return;
    update({ progress: null });
    if (result.quotaExceeded) showNotice('quotaExceeded', []);
    else if (result.failed.length > 0) showNotice('readFailed', result.failed);
    else if (result.skipped.length > 0) showNotice('duplicateSkipped', result.skipped);
  };

  const refresh = async ({ prompt }: { prompt: boolean } = { prompt: true }) => {
    const current = source;
    if (current?.kind !== 'folder' || scan || switching) return;
    if (!(await ensurePermission(current.handle, prompt))) return;
    if (current === source) void startScan();
  };

  const rereadAll = async () => {
    const current = source;
    if (current?.kind !== 'folder' || switching) return;
    // A folder switch bumps the generation when it starts, so this stops for it either way it ends.
    const startGen = generation;
    if (!(await ensurePermission(current.handle, true))) return;
    if (startGen !== generation) return;
    update({ needsPermission: false });
    let names: string[];
    try {
      names = await deps.listMidiFileNames(current.handle);
    } catch (error) {
      if (startGen !== generation) return;
      console.error('Failed to read the song folder', error);
      update({ folderEmpty: false });
      showNotice('folderUnavailable', [current.handle.name]);
      return;
    }
    if (startGen !== generation) return;
    update({ folderEmpty: names.length === 0 });
    generation += 1;
    const gen = generation;
    const running = scan;
    // Registered as the running scan right away, so a refresh in the meantime does not start another scan
    await trackScan(
      (async () => {
        if (running) await running;
        let cleared = false;
        try {
          await enqueue(async () => {
            if (gen !== generation) return;
            await deps.clearSongInfos();
            cleared = true;
          });
        } catch (error) {
          if (gen !== generation) return;
          update({ progress: null });
          console.error('Failed to save the song library', error);
          showNotice('saveFailed', []);
          return;
        }
        if (gen !== generation) {
          // Match the cleared database, so a scan after a failed switch adds every song again.
          if (cleared && current === source) update({ songs: [] });
          return;
        }
        update({ songs: [], progress: null });
        if (state.notice?.kind === 'outdated') update({ notice: null });
        await runScan(current.handle, gen, names);
      })(),
    );
  };

  const openSong = async (fileName: string): Promise<File | null> => {
    const current = source;
    if (current === null) return null;
    const gen = generation;
    let result: OpenResult | null;
    try {
      result = await gate.run(readSong(current, fileName));
    } catch {
      result = { kind: 'failed' };
    }
    if (result === null || gen !== generation) return null;
    switch (result.kind) {
      case 'file':
        opened = { file: result.file, gen, source: current };
        if (current.kind === 'folder' && !scanned) void startScan();
        return result.file;
      case 'missing':
        // A finished switch keeps the generation, so the source is compared as well.
        if (switching || current !== source) return null;
        await enqueue(async () => {
          if (gen === generation) await deps.deleteSongs([fileName]);
        });
        if (gen !== generation) return null;
        removeSongs([fileName]);
        showNotice('missing', [fileName]);
        return null;
      case 'failed':
        showNotice('readFailed', [fileName]);
        return null;
      case 'denied':
        return null;
    }
  };

  const updateOpenedSong = async (file: File, info: SongInfo) => {
    const target = opened;
    if (target?.file !== file || info.fileName !== file.name) return;
    // Only this check compares the opened file, so opening another song keeps the update.
    const stale = () => target.gen !== generation || target.source !== source;
    const listed = () => state.songs.find((s) => s.fileName === info.fileName);
    const unchanged = () => {
      const current = listed();
      return current === undefined || sameSongInfo(current, info);
    };
    if (stale()) return;
    let written = false;
    try {
      await enqueue(async () => {
        if (stale() || unchanged()) return;
        await deps.putSongInfos([info]);
        written = true;
      });
    } catch (error) {
      if (stale()) return;
      console.error('Failed to save the song library', error);
      showNotice('saveFailed', []);
      return;
    }
    if (written && !stale()) replaceSong(info);
  };

  const report = (task: Promise<unknown>) => {
    task.catch((error: unknown) => {
      console.error('Song library operation failed', error);
      showNotice('failed', []);
    });
  };

  return {
    init,
    actions: {
      chooseFolder: () => report(chooseFolder()),
      importFolder: (files, mode) => report(importFolder(files, mode)),
      refresh: (options) => report(refresh(options)),
      rereadAll: () => report(rereadAll()),
      openSong,
      updateOpenedSong: (file, info) => report(updateOpenedSong(file, info)),
      dismissNotice: () => update({ notice: null }),
    },
  };
}
