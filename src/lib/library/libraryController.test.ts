import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createLibraryController, INITIAL_LIBRARY_STATE } from './libraryController.ts';
import type { LibraryDeps, LibraryState } from './libraryController.ts';
import type { SavedLibrarySource } from './libraryStore.ts';
import type { SongInfo } from './songInfo.ts';

function smfFile(name: string): File {
  const bytes = new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4,
    0x00, 0xff, 0x2f, 0x00,
  ]);
  return new File([bytes], name);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0));
};

const songs = { name: 'Songs' } as FileSystemDirectoryHandle;

function fakeLibrary() {
  const store = {
    source: { kind: 'folder', handle: songs } as SavedLibrarySource | null,
    infos: [
      { fileName: '帰り道の歌.mid', title: '帰り道の歌' },
      { fileName: '夕焼けの坂道.mid', title: '夕焼けの坂道' },
    ] as SongInfo[],
  };
  const folders = new Map<FileSystemDirectoryHandle, string[]>([
    [songs, ['帰り道の歌.mid', '夕焼けの坂道.mid', '星降る丘.mid']],
  ]);
  const listed: string[] = [];
  const readGates = new Map<string, ReturnType<typeof deferred>[]>();
  const putInfos = async (infos: readonly SongInfo[]) => {
    const names = new Set(infos.map((s) => s.fileName));
    store.infos = [...store.infos.filter((s) => !names.has(s.fileName)), ...infos];
  };
  const deps: LibraryDeps = {
    pickFolder: async () => songs,
    hasReadPermission: async () => true,
    requestReadPermission: async () => true,
    listMidiFileNames: async (handle) => {
      listed.push(handle.name);
      return [...(folders.get(handle) ?? [])];
    },
    readFolderFile: async (_handle, name) => {
      const gate = readGates.get(name)?.shift();
      if (gate) await gate.promise;
      return smfFile(name);
    },
    loadLibrarySource: async () => store.source,
    loadSongInfos: async () => [...store.infos],
    replaceLibrary: async (source) => {
      store.source = source;
      store.infos = [];
    },
    deleteSongs: async (fileNames) => {
      store.infos = store.infos.filter((s) => !fileNames.includes(s.fileName));
    },
    clearSongInfos: async () => {
      store.infos = [];
    },
    putSongInfos: putInfos,
    putStoredSongs: async (batch) => putInfos(batch.map((s) => s.info)),
    loadStoredSongData: async () => null,
    requestPersistentStorage: () => {},
  };
  const blockNextRead = (name: string) => {
    const gate = deferred();
    readGates.set(name, [...(readGates.get(name) ?? []), gate]);
    return gate;
  };
  return { deps, store, folders, listed, blockNextRead };
}

function blockStoredBatch(deps: LibraryDeps) {
  const writing = deferred();
  const release = deferred();
  const put = deps.putStoredSongs;
  deps.putStoredSongs = async (batch) => {
    if (batch.length > 1) {
      writing.resolve();
      await release.promise;
    }
    await put(batch);
  };
  return { writing, release };
}

function blockedFile(name: string) {
  const reading = deferred();
  const release = deferred();
  const file = smfFile(name);
  file.arrayBuffer = async () => {
    reading.resolve();
    await release.promise;
    return smfFile(name).arrayBuffer();
  };
  return { file, reading, release };
}

const other = { name: 'Other' } as FileSystemDirectoryHandle;
const third = { name: 'Third' } as FileSystemDirectoryHandle;

function start(deps: LibraryDeps) {
  let state: LibraryState = INITIAL_LIBRARY_STATE;
  const controller = createLibraryController((next) => {
    state = next;
  }, deps);
  return {
    init: () => controller.init(),
    actions: controller.actions,
    get state() {
      return state;
    },
    get songNames() {
      return state.songs.map((s) => s.fileName).toSorted();
    },
  };
}

describe('createLibraryController', () => {
  test('rereadAll keeps every song when a refresh starts while it waits', async () => {
    const { deps, store, blockNextRead } = fakeLibrary();
    let shown: string[] = [];
    const controller = createLibraryController((state) => {
      shown = state.songs.map((s) => s.fileName);
    }, deps);
    const firstRead = blockNextRead('星降る丘.mid');
    const refreshRead = blockNextRead('星降る丘.mid');
    await controller.init();
    await flush();

    controller.actions.rereadAll();
    await flush();
    controller.actions.refresh({ prompt: false });
    await flush();
    firstRead.resolve();
    await flush();
    refreshRead.resolve();
    await flush();

    expect(shown.toSorted()).toEqual(
      ['夕焼けの坂道.mid', '帰り道の歌.mid', '星降る丘.mid'].toSorted(),
    );
    expect(store.infos.map((s) => s.fileName).toSorted()).toEqual(shown.toSorted());
  });
  describe('failure notices', () => {
    let errorSpy: ReturnType<typeof spyOn>;
    beforeEach(() => {
      errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      errorSpy.mockRestore();
    });

    test('shows loadFailed when the saved library cannot be loaded', async () => {
      const { deps } = fakeLibrary();
      deps.loadSongInfos = async () => {
        throw new Error('db');
      };
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state.status).toBe('empty');
      expect(library.state.notice?.kind).toBe('loadFailed');
    });

    test('shows folderUnavailable when the folder cannot be listed during a scan', async () => {
      const { deps } = fakeLibrary();
      deps.listMidiFileNames = async () => {
        throw new DOMException('gone', 'NotFoundError');
      };
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state.notice).toMatchObject({
        kind: 'folderUnavailable',
        fileNames: ['Songs'],
      });
      expect(library.state.progress).toBeNull();
      expect(library.songNames).toEqual(['夕焼けの坂道.mid', '帰り道の歌.mid'].toSorted());
    });

    test('shows folderUnavailable when rereadAll cannot list the folder', async () => {
      const { deps } = fakeLibrary();
      const library = start(deps);
      await library.init();
      await flush();
      deps.listMidiFileNames = async () => {
        throw new DOMException('gone', 'NotFoundError');
      };

      library.actions.rereadAll();
      await flush();

      expect(library.state.notice?.kind).toBe('folderUnavailable');
      expect(library.songNames).toHaveLength(3);
    });

    test('clears the progress when rereadAll cannot clear the songs during a scan', async () => {
      const { deps, blockNextRead } = fakeLibrary();
      const read = blockNextRead('星降る丘.mid');
      deps.clearSongInfos = async () => {
        throw new Error('db');
      };
      const library = start(deps);
      await library.init();
      await flush();
      expect(library.state.progress).not.toBeNull();

      library.actions.rereadAll();
      await flush();
      read.resolve();
      await flush();

      expect(library.state.notice?.kind).toBe('saveFailed');
      expect(library.state.progress).toBeNull();
    });

    test('shows saveFailed when a scanned song cannot be saved', async () => {
      const { deps } = fakeLibrary();
      deps.putSongInfos = async () => {
        throw new Error('db');
      };
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state.notice?.kind).toBe('saveFailed');
      expect(library.songNames).not.toContain('星降る丘.mid');
      expect(library.state.progress).toBeNull();
    });

    test('shows failed for an unexpected error', async () => {
      const { deps } = fakeLibrary();
      deps.pickFolder = async () => {
        throw new Error('boom');
      };
      const library = start(deps);
      await library.init();
      await flush();

      library.actions.chooseFolder();
      await flush();

      expect(library.state.notice?.kind).toBe('failed');
    });

    test('shows no notice when the permission is declined', async () => {
      const { deps } = fakeLibrary();
      deps.hasReadPermission = async () => false;
      deps.requestReadPermission = async () => false;
      const library = start(deps);
      await library.init();
      await flush();

      library.actions.refresh({ prompt: true });
      await flush();

      expect(library.state.notice).toBeNull();
    });

    test('shows no notice for a failure of a cancelled scan', async () => {
      const { deps, folders } = fakeLibrary();
      folders.set(other, ['新しい歌.mid']);
      const listing = deferred();
      const list = deps.listMidiFileNames;
      deps.listMidiFileNames = async (handle) => {
        if (handle !== songs) return list(handle);
        await listing.promise;
        throw new DOMException('gone', 'NotFoundError');
      };
      deps.pickFolder = async () => other;
      const library = start(deps);
      await library.init();
      await flush();

      library.actions.chooseFolder();
      await flush();
      listing.resolve();
      await flush();

      expect(library.state.notice).toBeNull();
    });

    test('scans again on refresh after the folder could not be listed', async () => {
      const { deps, listed } = fakeLibrary();
      const list = deps.listMidiFileNames;
      let failNext = true;
      deps.listMidiFileNames = async (handle) => {
        if (!failNext) return list(handle);
        failNext = false;
        listed.push(handle.name);
        throw new DOMException('gone', 'NotFoundError');
      };
      const library = start(deps);
      await library.init();
      await flush();

      library.actions.refresh({ prompt: false });
      await flush();

      expect(listed).toEqual(['Songs', 'Songs']);
      expect(library.songNames).toHaveLength(3);
    });
  });

  describe('folderEmpty', () => {
    let errorSpy: ReturnType<typeof spyOn>;
    beforeEach(() => {
      errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      errorSpy.mockRestore();
    });

    async function startWithEmptyFolder() {
      const { deps, store, folders } = fakeLibrary();
      store.infos = [];
      folders.set(songs, []);
      const library = start(deps);
      await library.init();
      await flush();
      expect(library.state.folderEmpty).toBe(true);
      return { deps, folders, library };
    }

    test('is set when the folder has no MIDI files', async () => {
      const { library } = await startWithEmptyFolder();

      expect(library.state).toMatchObject({ songs: [], progress: null, notice: null });
    });

    test('stays unset until the chosen folder has been listed', async () => {
      const { deps, store } = fakeLibrary();
      store.source = null;
      store.infos = [];
      const listing = deferred();
      deps.pickFolder = async () => other;
      deps.listMidiFileNames = async () => {
        await listing.promise;
        return [];
      };
      const library = start(deps);
      await library.init();

      library.actions.chooseFolder();
      await flush();
      expect(library.state).toMatchObject({ status: 'ready', songs: [], folderEmpty: false });

      listing.resolve();
      await flush();
      expect(library.state.folderEmpty).toBe(true);
    });

    test('stays unset when no song in the folder can be read', async () => {
      const { deps, store } = fakeLibrary();
      store.infos = [];
      deps.readFolderFile = async () => {
        throw new Error('offline');
      };
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state).toMatchObject({
        songs: [],
        folderEmpty: false,
        notice: { kind: 'readFailed' },
      });
    });

    test('is cleared when a refresh finds a MIDI file', async () => {
      const { folders, library } = await startWithEmptyFolder();
      folders.set(songs, ['星降る丘.mid']);

      library.actions.refresh();
      await flush();

      expect(library.state.folderEmpty).toBe(false);
      expect(library.songNames).toEqual(['星降る丘.mid']);
    });

    test('is cleared when rereadAll finds a MIDI file but cannot clear the songs', async () => {
      const { deps, folders, library } = await startWithEmptyFolder();
      folders.set(songs, ['星降る丘.mid']);
      deps.clearSongInfos = async () => {
        throw new Error('db');
      };

      library.actions.rereadAll();
      await flush();

      expect(library.state).toMatchObject({
        folderEmpty: false,
        notice: { kind: 'saveFailed' },
      });
    });

    test('is cleared when the songs are imported from another folder', async () => {
      const { library } = await startWithEmptyFolder();

      library.actions.importFolder([smfFile('星降る丘.mid')], 'replace');
      await flush();

      expect(library.state).toMatchObject({ sourceKind: 'stored', folderEmpty: false });
    });

    test.each(['refresh', 'rereadAll'] as const)(
      'is cleared when %s cannot list the folder',
      async (action) => {
        const { deps, library } = await startWithEmptyFolder();
        deps.listMidiFileNames = async () => {
          throw new DOMException('gone', 'NotFoundError');
        };

        library.actions[action]();
        await flush();

        expect(library.state).toMatchObject({
          folderEmpty: false,
          notice: { kind: 'folderUnavailable' },
        });
      },
    );
  });

  describe('needsPermission', () => {
    let errorSpy: ReturnType<typeof spyOn>;
    beforeEach(() => {
      errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      errorSpy.mockRestore();
    });

    async function startWithoutPermission() {
      const { deps, store, folders } = fakeLibrary();
      store.infos = [];
      let granted = false;
      deps.hasReadPermission = async () => granted;
      deps.requestReadPermission = async () => (granted = true);
      const library = start(deps);
      await library.init();
      await flush();
      expect(library.state).toMatchObject({
        status: 'ready',
        needsPermission: true,
        folderEmpty: false,
        notice: null,
      });
      return { deps, folders, library };
    }

    test('stays unset when the saved folder can be read', async () => {
      const { deps } = fakeLibrary();
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state.needsPermission).toBe(false);
    });

    test('is cleared before the folder is listed once a refresh gets the permission', async () => {
      const { deps, library } = await startWithoutPermission();
      const listing = deferred();
      deps.listMidiFileNames = async () => {
        await listing.promise;
        return [];
      };

      library.actions.refresh();
      await flush();
      expect(library.state).toMatchObject({ needsPermission: false, folderEmpty: false });

      listing.resolve();
      await flush();
      expect(library.state).toMatchObject({ needsPermission: false, folderEmpty: true });
    });

    test('stays set when the permission is declined', async () => {
      const { deps, library } = await startWithoutPermission();
      deps.requestReadPermission = async () => false;

      library.actions.refresh();
      await flush();

      expect(library.state).toMatchObject({ needsPermission: true, notice: null });
    });

    test('is cleared when rereadAll gets the permission but cannot list the folder', async () => {
      const { deps, library } = await startWithoutPermission();
      deps.listMidiFileNames = async () => {
        throw new DOMException('gone', 'NotFoundError');
      };

      library.actions.rereadAll();
      await flush();

      expect(library.state).toMatchObject({
        needsPermission: false,
        notice: { kind: 'folderUnavailable' },
      });
    });

    test('is cleared when the songs are imported from another folder', async () => {
      const { library } = await startWithoutPermission();

      library.actions.importFolder([smfFile('星降る丘.mid')], 'replace');
      await flush();

      expect(library.state).toMatchObject({ sourceKind: 'stored', needsPermission: false });
    });
  });

  describe('folder switching', () => {
    let errorSpy: ReturnType<typeof spyOn>;
    beforeEach(() => {
      errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      errorSpy.mockRestore();
    });

    function switchingLibrary() {
      const fake = fakeLibrary();
      fake.folders.set(other, ['新しい歌.mid']);
      fake.folders.set(third, ['星降る丘.mid']);
      const picks: FileSystemDirectoryHandle[] = [];
      fake.deps.pickFolder = async () => picks.shift() ?? other;
      const replace = fake.deps.replaceLibrary;
      const saves: { gate: ReturnType<typeof deferred> | null; fail: boolean }[] = [];
      fake.deps.replaceLibrary = async (source) => {
        const save = saves.shift();
        if (save?.gate) await save.gate.promise;
        if (save?.fail) throw new Error('db');
        await replace(source);
      };
      const blockNextSave = () => {
        const gate = deferred();
        saves.push({ gate, fail: false });
        return gate;
      };
      const failNextSave = (gate: ReturnType<typeof deferred> | null = null) => {
        saves.push({ gate, fail: true });
      };
      return { ...fake, picks, blockNextSave, failNextSave };
    }

    const savedHandle = (source: SavedLibrarySource | null) =>
      source?.kind === 'folder' ? source.handle : null;

    test('recovers a stored batch committed during a failed folder switch', async () => {
      const { deps, store, failNextSave } = switchingLibrary();
      store.source = { kind: 'stored', name: 'Songs' };
      store.infos = [];
      const { writing, release } = blockStoredBatch(deps);
      const library = start(deps);
      await library.init();
      library.actions.importFolder(['a.mid', 'b.mid', 'c.mid'].map(smfFile), 'add');
      await writing.promise;
      failNextSave();
      library.actions.chooseFolder();
      await flush();
      release.resolve();
      await flush();

      expect(library.state.notice?.kind).toBe('switchFailed');
      expect(library.state.progress).toBeNull();
      expect(library.songNames).toEqual(['a.mid', 'b.mid', 'c.mid']);
      expect(library.state.songs).toEqual(store.infos);
    });

    test('shows that the folder saved last needs permission when a later switch fails', async () => {
      const { deps, store, folders, picks, blockNextSave, failNextSave } = switchingLibrary();
      store.infos = [];
      folders.set(songs, []);
      const library = start(deps);
      await library.init();
      await flush();
      expect(library.state.folderEmpty).toBe(true);
      picks.push(other, third);
      const saving = blockNextSave();
      failNextSave();
      deps.hasReadPermission = async () => false;

      library.actions.chooseFolder();
      await flush();
      library.actions.chooseFolder();
      await flush();
      saving.resolve();
      await flush();

      expect(library.state).toMatchObject({
        folderName: 'Other',
        folderEmpty: false,
        needsPermission: true,
        notice: { kind: 'switchFailed' },
      });
    });

    test('clears needsPermission when a failed switch shows the stored songs saved before it', async () => {
      const { deps, store, blockNextSave, failNextSave } = switchingLibrary();
      store.infos = [];
      deps.hasReadPermission = async () => false;
      const library = start(deps);
      await library.init();
      await flush();
      expect(library.state.needsPermission).toBe(true);
      const saving = blockNextSave();
      failNextSave();

      library.actions.importFolder([smfFile('星降る丘.mid')], 'replace');
      await flush();
      library.actions.chooseFolder();
      await flush();
      saving.resolve();
      await flush();

      expect(library.state).toMatchObject({
        sourceKind: 'stored',
        needsPermission: false,
        notice: { kind: 'switchFailed' },
      });
    });

    test('keeps the previous folder on screen until the new folder is saved', async () => {
      const { deps, store, blockNextSave } = switchingLibrary();
      const library = start(deps);
      await library.init();
      await flush();

      const saving = blockNextSave();
      library.actions.chooseFolder();
      await flush();

      expect(library.state.folderName).toBe('Songs');
      expect(library.songNames).toHaveLength(3);

      saving.resolve();
      await flush();

      expect(library.state.folderName).toBe('Other');
      expect(savedHandle(store.source)).toBe(other);
      expect(library.songNames).toEqual(['新しい歌.mid']);
    });

    test('stays on the previous folder and rescans it when saving fails', async () => {
      const { deps, store, listed, failNextSave } = switchingLibrary();
      const library = start(deps);
      await library.init();
      await flush();

      failNextSave();
      library.actions.chooseFolder();
      await flush();

      expect(library.state.folderName).toBe('Songs');
      expect(library.songNames).toHaveLength(3);
      expect(library.state.notice?.kind).toBe('switchFailed');
      expect(savedHandle(store.source)).toBe(songs);
      expect(listed).toEqual(['Songs', 'Songs']);
    });

    test('keeps only the later folder when another folder is chosen while saving', async () => {
      const { deps, store, picks, blockNextSave } = switchingLibrary();
      const library = start(deps);
      await library.init();
      await flush();

      picks.push(other, third);
      const saving = blockNextSave();
      library.actions.chooseFolder();
      await flush();
      library.actions.chooseFolder();
      await flush();
      saving.resolve();
      await flush();

      expect(library.state.folderName).toBe('Third');
      expect(savedHandle(store.source)).toBe(third);
      expect(library.state.notice).toBeNull();
    });

    test('shows the last saved folder when a later save fails', async () => {
      const { deps, store, listed, picks, blockNextSave, failNextSave } = switchingLibrary();
      const library = start(deps);
      await library.init();
      await flush();

      picks.push(other, third);
      const saving = blockNextSave();
      failNextSave();
      library.actions.chooseFolder();
      await flush();
      library.actions.chooseFolder();
      await flush();
      saving.resolve();
      await flush();

      expect(library.state.folderName).toBe('Other');
      expect(library.songNames).toEqual(['新しい歌.mid']);
      expect(library.state.notice?.kind).toBe('switchFailed');
      expect(savedHandle(store.source)).toBe(other);
      expect(listed).toContain('Other');
    });

    test('shows the last saved stored library when a later save fails', async () => {
      const { deps, picks, blockNextSave, failNextSave } = switchingLibrary();
      let stored = 0;
      deps.putStoredSongs = async () => {
        stored += 1;
      };
      const library = start(deps);
      await library.init();
      await flush();

      picks.push(third);
      const saving = blockNextSave();
      failNextSave();
      library.actions.importFolder([smfFile('帰り道の歌.mid')], 'replace');
      await flush();
      library.actions.chooseFolder();
      await flush();
      saving.resolve();
      await flush();

      expect(library.state.sourceKind).toBe('stored');
      expect(library.state.folderName).toBe('選択した曲');
      expect(library.songNames).toEqual([]);
      expect(library.state.notice?.kind).toBe('switchFailed');
      expect(stored).toBe(0);
    });

    test('does not start an old-folder scan while a new folder is being saved', async () => {
      const { deps, store, listed, blockNextSave } = switchingLibrary();
      const library = start(deps);
      await library.init();
      await flush();

      const saving = blockNextSave();
      library.actions.chooseFolder();
      await flush();
      library.actions.refresh({ prompt: false });
      library.actions.rereadAll();
      await flush();
      saving.resolve();
      await flush();

      expect(listed).toEqual(['Songs', 'Other']);
      expect(store.infos.map((s) => s.fileName)).toEqual(['新しい歌.mid']);
      expect(library.songNames).toEqual(['新しい歌.mid']);
    });

    test('does not remove a missing song while a new folder is being saved', async () => {
      const { deps, blockNextSave } = switchingLibrary();
      const deleted: string[] = [];
      const remove = deps.deleteSongs;
      deps.deleteSongs = async (fileNames) => {
        deleted.push(...fileNames);
        await remove(fileNames);
      };
      const library = start(deps);
      await library.init();
      await flush();
      deps.readFolderFile = async () => {
        throw new DOMException('gone', 'NotFoundError');
      };

      const saving = blockNextSave();
      library.actions.chooseFolder();
      await flush();
      const opened = await library.actions.openSong('夕焼けの坂道.mid');
      saving.resolve();
      await flush();

      expect(opened).toBeNull();
      expect(deleted).toEqual([]);
      expect(library.state.notice?.kind).not.toBe('missing');
    });

    test('does not reread the old folder when its listing finishes during a switch', async () => {
      const { deps, store, blockNextSave } = switchingLibrary();
      const library = start(deps);
      await library.init();
      await flush();
      const listing = deferred();
      let blockListing = true;
      const list = deps.listMidiFileNames;
      deps.listMidiFileNames = async (handle) => {
        if (handle === songs && blockListing) {
          blockListing = false;
          await listing.promise;
        }
        return list(handle);
      };

      library.actions.rereadAll();
      await flush();
      const saving = blockNextSave();
      library.actions.chooseFolder();
      await flush();
      listing.resolve();
      await flush();
      saving.resolve();
      await flush();

      expect(library.state.folderName).toBe('Other');
      expect(savedHandle(store.source)).toBe(other);
      expect(store.infos.map((s) => s.fileName)).toEqual(['新しい歌.mid']);
      expect(library.songNames).toEqual(['新しい歌.mid']);
    });

    test('does not reread the old folder when its listing finishes after a failed switch', async () => {
      const { deps, failNextSave } = switchingLibrary();
      let cleared = 0;
      deps.clearSongInfos = async () => {
        cleared += 1;
      };
      const library = start(deps);
      await library.init();
      await flush();
      const listing = deferred();
      let blockListing = true;
      const list = deps.listMidiFileNames;
      deps.listMidiFileNames = async (handle) => {
        if (handle === songs && blockListing) {
          blockListing = false;
          await listing.promise;
        }
        return list(handle);
      };

      library.actions.rereadAll();
      await flush();
      failNextSave();
      library.actions.chooseFolder();
      await flush();
      listing.resolve();
      await flush();

      expect(cleared).toBe(0);
      expect(library.songNames).toHaveLength(3);
      expect(library.state.notice?.kind).toBe('switchFailed');
    });

    test('does not remove a missing song when the switch finishes during the read', async () => {
      const { deps, blockNextSave } = switchingLibrary();
      const deleted: string[] = [];
      const remove = deps.deleteSongs;
      deps.deleteSongs = async (fileNames) => {
        deleted.push(...fileNames);
        await remove(fileNames);
      };
      const library = start(deps);
      await library.init();
      await flush();
      const reading = deferred();
      const read = deps.readFolderFile;
      deps.readFolderFile = async (handle, name) => {
        if (name !== '夕焼けの坂道.mid') return read(handle, name);
        await reading.promise;
        throw new DOMException('gone', 'NotFoundError');
      };

      const saving = blockNextSave();
      library.actions.chooseFolder();
      await flush();
      const opened = library.actions.openSong('夕焼けの坂道.mid');
      await flush();
      saving.resolve();
      await flush();
      reading.resolve();

      expect(await opened).toBeNull();
      await flush();
      expect(deleted).toEqual([]);
      expect(library.state.notice?.kind).not.toBe('missing');
      expect(library.songNames).toEqual(['新しい歌.mid']);
    });

    test('treats an add import as a replace while a new folder is being saved', async () => {
      const { deps, store, blockNextSave } = switchingLibrary();
      store.source = { kind: 'stored', name: '取り込んだ曲' };
      const library = start(deps);
      await library.init();
      await flush();

      const saving = blockNextSave();
      library.actions.chooseFolder();
      await flush();
      library.actions.importFolder([smfFile('星降る丘.mid')], 'add');
      await flush();
      saving.resolve();
      await flush();

      expect(store.source).toEqual({ kind: 'stored', name: '選択した曲' });
      expect(store.infos.map((s) => s.fileName)).toEqual(['星降る丘.mid']);
      expect(library.songNames).toEqual(['星降る丘.mid']);
    });

    test('keeps the saved songs when a switch fails after rereadAll cleared them', async () => {
      const { deps, store, failNextSave } = switchingLibrary();
      const library = start(deps);
      await library.init();
      await flush();
      const clearing = deferred();
      const clear = deps.clearSongInfos;
      deps.clearSongInfos = async () => {
        await clearing.promise;
        await clear();
      };

      library.actions.rereadAll();
      await flush();
      failNextSave();
      library.actions.chooseFolder();
      await flush();
      clearing.resolve();
      await flush();

      expect(library.state.notice?.kind).toBe('switchFailed');
      expect(library.songNames).toHaveLength(3);
      expect(store.infos.map((s) => s.fileName).toSorted()).toEqual(library.songNames);
    });

    test('shows the loaded folder when a switch during loading fails', async () => {
      const { deps, failNextSave } = switchingLibrary();
      const loading = deferred();
      const load = deps.loadSongInfos;
      deps.loadSongInfos = async () => {
        await loading.promise;
        return load();
      };
      const library = start(deps);

      const initialized = library.init();
      await flush();
      failNextSave();
      library.actions.chooseFolder();
      await flush();
      loading.resolve();
      await initialized;
      await flush();

      expect(library.state.folderName).toBe('Songs');
      expect(library.songNames).toContain('帰り道の歌.mid');
      expect(library.songNames).toContain('夕焼けの坂道.mid');
      expect(library.state.notice?.kind).toBe('switchFailed');
    });

    test('shows the empty screen when a switch during loading fails without a saved library', async () => {
      const { deps, store, failNextSave } = switchingLibrary();
      store.source = null;
      const loading = deferred();
      const load = deps.loadSongInfos;
      deps.loadSongInfos = async () => {
        await loading.promise;
        return load();
      };
      const library = start(deps);

      const initialized = library.init();
      await flush();
      failNextSave();
      library.actions.chooseFolder();
      await flush();
      loading.resolve();
      await initialized;
      await flush();

      expect(library.state.status).toBe('empty');
      expect(library.state.notice?.kind).toBe('switchFailed');
    });

    test('shows the empty screen when a switch during a failed load fails', async () => {
      const { deps, failNextSave } = switchingLibrary();
      const loading = deferred();
      deps.loadSongInfos = async () => {
        await loading.promise;
        throw new Error('db');
      };
      const library = start(deps);

      const initialized = library.init();
      await flush();
      failNextSave();
      library.actions.chooseFolder();
      await flush();
      loading.resolve();
      await initialized;
      await flush();

      expect(library.state.status).toBe('empty');
      expect(library.state.notice?.kind).toBe('switchFailed');
    });
  });

  test('publishes sorted songs together with progress only after each commit', async () => {
    const { deps } = fakeLibrary();
    const { writing, release } = blockStoredBatch(deps);
    const finished = deferred();
    const progress: [number, string[]][] = [];
    const library = createLibraryController((state) => {
      if (state.progress) {
        progress.push([state.progress.done, state.songs.map((s) => s.fileName)]);
      } else if (progress.length) {
        finished.resolve();
      }
    }, deps);
    library.actions.importFolder(['c.mid', 'b.mid', 'a.mid'].map(smfFile), 'replace');
    await writing.promise;
    expect(progress).toEqual([
      [0, []],
      [1, ['c.mid']],
    ]);
    release.resolve();
    await finished.promise;
    expect(progress.slice(2)).toEqual([[3, ['a.mid', 'b.mid', 'c.mid']]]);
  });

  test('checks a second Add against songs the first import has not saved yet', async () => {
    const { deps, store } = fakeLibrary();
    store.source = { kind: 'stored', name: 'Songs' };
    store.infos = [];
    const library = start(deps);
    await library.init();
    const { file, reading, release } = blockedFile('c.mid');
    library.actions.importFolder([smfFile('a.mid'), smfFile('b.mid'), file], 'add');
    await reading.promise;
    const others = ['b.mid', 'c.mid'].map((name) => new File(['other'], name));
    library.actions.importFolder(others, 'add');
    release.resolve();
    await flush();

    expect(library.state.notice).toMatchObject({
      kind: 'duplicateSkipped',
      fileNames: ['b.mid', 'c.mid'],
    });
    expect(store.infos.map((s) => s.size)).toEqual([26, 26, 26]);
    expect(library.songNames).toEqual(['a.mid', 'b.mid', 'c.mid']);
  });

  test('cancels a buffered batch and a queued Add when replacing the library', async () => {
    const { deps, store } = fakeLibrary();
    store.source = { kind: 'stored', name: 'Songs' };
    store.infos = [];
    const library = start(deps);
    await library.init();
    const { file, reading, release } = blockedFile('c.mid');
    const writes: string[] = [];
    const put = deps.putStoredSongs;
    deps.putStoredSongs = async (batch) => {
      writes.push(...batch.map((s) => s.info.fileName));
      await put(batch);
    };
    library.actions.importFolder([smfFile('a.mid'), smfFile('b.mid'), file], 'add');
    await reading.promise;
    library.actions.importFolder([smfFile('queued.mid')], 'add');
    library.actions.importFolder([smfFile('new.mid')], 'replace');
    await flush();
    expect(library.songNames).toEqual(['new.mid']);
    release.resolve();
    await flush();

    expect(writes).toEqual(['a.mid', 'new.mid']);
    expect(library.state.songs).toEqual(store.infos);
    expect(library.state.notice).toBeNull();
    expect(library.state.progress).toBeNull();
  });

  describe('duplicate names on add', () => {
    function storedLibrary(size: number) {
      const fake = fakeLibrary();
      fake.store.source = { kind: 'stored', name: '取り込んだ曲' };
      fake.store.infos = [{ fileName: '帰り道の歌.mid', title: '帰り道の歌', version: 1, size }];
      return fake;
    }

    test('shows duplicateSkipped for an add with a different size', async () => {
      const { deps } = storedLibrary(30);
      const library = start(deps);
      await library.init();

      library.actions.importFolder([smfFile('帰り道の歌.mid'), smfFile('星降る丘.mid')], 'add');
      await flush();

      expect(library.state.notice).toMatchObject({
        kind: 'duplicateSkipped',
        fileNames: ['帰り道の歌.mid'],
      });
      expect(library.songNames).toEqual(['帰り道の歌.mid', '星降る丘.mid']);
    });

    test('shows no notice when every song is already listed', async () => {
      const { deps } = storedLibrary(26);
      const library = start(deps);
      await library.init();

      library.actions.importFolder([smfFile('帰り道の歌.mid')], 'add');
      await flush();

      expect(library.state.notice).toBeNull();
    });

    test('prefers readFailed over duplicateSkipped', async () => {
      const { deps } = storedLibrary(30);
      const library = start(deps);
      await library.init();
      const unreadable = smfFile('星降る丘.mid');
      unreadable.arrayBuffer = () => Promise.reject(new Error('gone'));

      library.actions.importFolder([smfFile('帰り道の歌.mid'), unreadable], 'add');
      await flush();

      expect(library.state.notice).toMatchObject({
        kind: 'readFailed',
        fileNames: ['星降る丘.mid'],
      });
    });
  });

  describe('recompute of stored songs', () => {
    let errorSpy: ReturnType<typeof spyOn>;

    beforeEach(() => {
      errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      errorSpy.mockRestore();
    });

    const outdated = (fileName: string): SongInfo => ({
      fileName,
      title: '古い曲名',
      version: 0,
      size: 26,
    });

    function storedLibrary(infos: SongInfo[]) {
      const fake = fakeLibrary();
      fake.store.source = { kind: 'stored', name: '取り込んだ曲' };
      fake.store.infos = infos;
      const loads: string[] = [];
      const loadGates = new Map<string, ReturnType<typeof deferred>[]>();
      const unreadable = new Set<string>();
      const missing = new Set<string>();
      fake.deps.loadStoredSongData = async (name) => {
        loads.push(name);
        const isMissing = missing.has(name);
        const gate = loadGates.get(name)?.shift();
        if (gate) await gate.promise;
        if (unreadable.has(name)) throw new Error('db');
        return isMissing ? null : smfFile(name).arrayBuffer();
      };
      const blockNextLoad = (name: string) => {
        const gate = deferred();
        loadGates.set(name, [...(loadGates.get(name) ?? []), gate]);
        return gate;
      };
      const puts: string[] = [];
      let failPuts = false;
      const put = fake.deps.putSongInfos;
      fake.deps.putSongInfos = async (infos) => {
        puts.push(...infos.map((info) => info.fileName));
        if (failPuts) throw new Error('db');
        await put(infos);
      };
      const saveGates: ReturnType<typeof deferred>[] = [];
      const putStored = fake.deps.putStoredSongs;
      fake.deps.putStoredSongs = async (batch) => {
        const gate = saveGates.shift();
        if (gate) await gate.promise;
        await putStored(batch);
      };
      const blockNextStoredSave = () => {
        const gate = deferred();
        saveGates.push(gate);
        return gate;
      };
      return {
        ...fake,
        loads,
        puts,
        unreadable,
        missing,
        blockNextLoad,
        blockNextStoredSave,
        failPuts: () => {
          failPuts = true;
        },
      };
    }

    const infoOf = (infos: SongInfo[], fileName: string) =>
      infos.find((s) => s.fileName === fileName);

    test('recomputes only outdated songs and songs without a size', async () => {
      const { deps, store, loads } = storedLibrary([
        outdated('帰り道の歌.mid'),
        { fileName: '夕焼けの坂道.mid', title: '古い曲名' },
        { fileName: '星降る丘.mid', title: '星降る丘', version: 1, size: 26 },
      ]);
      const library = start(deps);
      await library.init();
      await flush();

      expect(loads.toSorted()).toEqual(['夕焼けの坂道.mid', '帰り道の歌.mid'].toSorted());
      expect(infoOf(store.infos, '帰り道の歌.mid')).toEqual({
        fileName: '帰り道の歌.mid',
        title: '帰り道の歌',
        version: 1,
        size: 26,
      });
      expect(infoOf(store.infos, '夕焼けの坂道.mid')).toMatchObject({ version: 1, size: 26 });
      expect(infoOf(library.state.songs, '帰り道の歌.mid')?.title).toBe('帰り道の歌');
    });

    test('does not recompute songs in a folder library', async () => {
      const { deps, store, loads } = storedLibrary([]);
      store.source = { kind: 'folder', handle: songs };
      store.infos = [{ fileName: '帰り道の歌.mid', title: '古い曲名' }];
      const library = start(deps);
      await library.init();
      await flush();

      expect(loads).toEqual([]);
      expect(infoOf(store.infos, '帰り道の歌.mid')).toEqual({
        fileName: '帰り道の歌.mid',
        title: '古い曲名',
      });
    });

    test('keeps the old info and continues when the data cannot be read', async () => {
      const { deps, store, unreadable } = storedLibrary([
        outdated('帰り道の歌.mid'),
        outdated('夕焼けの坂道.mid'),
      ]);
      unreadable.add('帰り道の歌.mid');
      const library = start(deps);
      await library.init();
      await flush();

      expect(infoOf(store.infos, '帰り道の歌.mid')).toEqual(outdated('帰り道の歌.mid'));
      expect(infoOf(store.infos, '夕焼けの坂道.mid')?.title).toBe('夕焼けの坂道');
      expect(library.state.notice).toBeNull();
    });

    test('does not add back a song removed during the recompute', async () => {
      const { deps, store, missing, blockNextLoad } = storedLibrary([outdated('帰り道の歌.mid')]);
      const loading = blockNextLoad('帰り道の歌.mid');
      const library = start(deps);
      await library.init();
      await flush();

      missing.add('帰り道の歌.mid');
      await library.actions.openSong('帰り道の歌.mid');
      await flush();
      loading.resolve();
      await flush();

      expect(library.songNames).toEqual([]);
      expect(store.infos).toEqual([]);
    });

    test('stops when the library is replaced', async () => {
      const { deps, store, puts, blockNextLoad } = storedLibrary([outdated('帰り道の歌.mid')]);
      const loading = blockNextLoad('帰り道の歌.mid');
      const library = start(deps);
      await library.init();
      await flush();

      library.actions.importFolder([smfFile('新しい歌.mid')], 'replace');
      await flush();
      loading.resolve();
      await flush();

      expect(puts).toEqual([]);
      expect(store.infos.map((s) => s.fileName)).toEqual(['新しい歌.mid']);
    });

    test('does not write a recomputed song after a switch while waiting to write', async () => {
      const { deps, store, puts, blockNextLoad, blockNextStoredSave } = storedLibrary([
        outdated('帰り道の歌.mid'),
      ]);
      const loading = blockNextLoad('帰り道の歌.mid');
      const library = start(deps);
      await library.init();
      await flush();

      const saving = blockNextStoredSave();
      library.actions.importFolder([smfFile('星降る丘.mid')], 'add');
      await flush();
      loading.resolve();
      await flush();
      library.actions.importFolder([smfFile('新しい歌.mid')], 'replace');
      await flush();
      saving.resolve();
      await flush();

      expect(puts).toEqual([]);
      expect(store.infos.map((s) => s.fileName)).toEqual(['新しい歌.mid']);
    });

    test('runs alongside an add import', async () => {
      const { deps, store, blockNextLoad } = storedLibrary([outdated('帰り道の歌.mid')]);
      const loading = blockNextLoad('帰り道の歌.mid');
      const library = start(deps);
      await library.init();
      await flush();

      library.actions.importFolder([smfFile('星降る丘.mid')], 'add');
      await flush();
      loading.resolve();
      await flush();

      expect(library.songNames).toEqual(['帰り道の歌.mid', '星降る丘.mid']);
      expect(infoOf(store.infos, '帰り道の歌.mid')?.title).toBe('帰り道の歌');
      expect(infoOf(store.infos, '星降る丘.mid')).toBeDefined();
    });

    test('shows saveFailed when a recomputed song cannot be saved', async () => {
      const { deps, failPuts } = storedLibrary([outdated('帰り道の歌.mid')]);
      failPuts();
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state.notice?.kind).toBe('saveFailed');
      expect(infoOf(library.state.songs, '帰り道の歌.mid')?.title).toBe('古い曲名');
    });
  });

  describe('outdated songs in a folder library', () => {
    test('shows outdated for a folder library with an outdated song', async () => {
      const { deps, store } = fakeLibrary();
      store.infos = [{ fileName: '帰り道の歌.mid', title: '帰り道の歌', version: 0 }];
      const library = start(deps);
      await library.init();

      expect(library.state.notice?.kind).toBe('outdated');
    });

    test('shows no outdated notice for current songs', async () => {
      const { deps } = fakeLibrary();
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state.notice).toBeNull();
    });

    test('clears the outdated notice when rereadAll clears the songs', async () => {
      const { deps, store } = fakeLibrary();
      store.infos = [{ fileName: '帰り道の歌.mid', title: '帰り道の歌', version: 0 }];
      const library = start(deps);
      await library.init();
      await flush();

      library.actions.rereadAll();
      await flush();

      expect(library.state.notice).toBeNull();
      expect(library.songNames).toHaveLength(3);
    });

    test('keeps another notice when rereadAll clears the songs', async () => {
      const { deps, store } = fakeLibrary();
      store.infos = [{ fileName: '帰り道の歌.mid', title: '帰り道の歌', version: 0 }];
      const readFolderFile = deps.readFolderFile;
      deps.readFolderFile = async () => {
        throw new Error('read');
      };
      const library = start(deps);
      await library.init();
      await flush();
      expect(library.state.notice?.kind).toBe('readFailed');
      deps.readFolderFile = readFolderFile;

      library.actions.rereadAll();
      await flush();

      expect(library.state.notice?.kind).toBe('readFailed');
    });

    test('shows no outdated notice for a stored library', async () => {
      const { deps, store } = fakeLibrary();
      store.source = { kind: 'stored', name: '取り込んだ曲' };
      store.infos = [{ fileName: '帰り道の歌.mid', title: '帰り道の歌', version: 0 }];
      const library = start(deps);
      await library.init();
      await flush();

      expect(library.state.notice).toBeNull();
    });
  });

  describe('updateOpenedSong', () => {
    const changed: SongInfo = {
      fileName: '帰り道の歌.mid',
      title: '帰り道の歌 (新)',
      version: 1,
      size: 26,
    };
    const infoOf = (infos: SongInfo[], fileName: string) =>
      infos.find((s) => s.fileName === fileName);

    function recorded() {
      const fake = fakeLibrary();
      const puts: SongInfo[] = [];
      const gates = new Map<string, ReturnType<typeof deferred>>();
      let failing = false;
      const put = fake.deps.putSongInfos;
      fake.deps.putSongInfos = async (infos) => {
        puts.push(...infos);
        for (const info of infos) {
          const gate = gates.get(info.fileName);
          if (gate) {
            gates.delete(info.fileName);
            await gate.promise;
          }
        }
        if (failing) throw new Error('db');
        await put(infos);
      };
      const blockNextPut = (fileName: string) => {
        const gate = deferred();
        gates.set(fileName, gate);
        return gate;
      };
      const library = start(fake.deps);
      return { ...fake, library, puts, blockNextPut, failPuts: () => (failing = true) };
    }

    async function opened() {
      const fake = recorded();
      await fake.library.init();
      await flush();
      const file = await fake.library.actions.openSong('帰り道の歌.mid');
      fake.puts.length = 0;
      return { ...fake, file: file! };
    }

    test('saves and shows a changed song', async () => {
      const { library, store, file } = await opened();

      library.actions.updateOpenedSong(file, changed);
      await flush();

      expect(infoOf(store.infos, '帰り道の歌.mid')).toEqual(changed);
      expect(infoOf(library.state.songs, '帰り道の歌.mid')).toEqual(changed);
    });

    test('does not write an unchanged song', async () => {
      const { library, puts, file } = await opened();

      library.actions.updateOpenedSong(file, { fileName: '帰り道の歌.mid', title: '帰り道の歌' });
      await flush();

      expect(puts).toEqual([]);
    });

    test('ignores a song that was not opened from the list', async () => {
      const { library, puts } = await opened();

      library.actions.updateOpenedSong(smfFile('帰り道の歌.mid'), changed);
      await library.actions.openSong('夕焼けの坂道.mid');
      library.actions.updateOpenedSong(smfFile('帰り道の歌.mid'), changed);
      await flush();

      expect(puts).toEqual([]);
      expect(infoOf(library.state.songs, '帰り道の歌.mid')?.title).toBe('帰り道の歌');
    });

    test('ignores info for another file name', async () => {
      const { library, puts, file } = await opened();

      library.actions.updateOpenedSong(file, { ...changed, fileName: '夕焼けの坂道.mid' });
      await flush();

      expect(puts).toEqual([]);
    });

    test('ignores a result opened before a switch with the same name', async () => {
      const { deps, folders, library, puts, file: before } = await opened();
      folders.set(other, ['帰り道の歌.mid']);
      deps.pickFolder = async () => other;
      library.actions.chooseFolder();
      await flush();
      const after = await library.actions.openSong('帰り道の歌.mid');
      puts.length = 0;

      library.actions.updateOpenedSong(before, changed);
      await flush();
      expect(puts).toEqual([]);

      library.actions.updateOpenedSong(after!, changed);
      await flush();
      expect(puts).toEqual([changed]);
    });

    test('ignores the result after a reread', async () => {
      const { library, puts, file } = await opened();
      library.actions.rereadAll();
      await flush();
      puts.length = 0;

      library.actions.updateOpenedSong(file, changed);
      await flush();

      expect(puts).toEqual([]);
    });

    test('does not write an opened song after a reread while waiting to write', async () => {
      const { library, puts, blockNextPut } = recorded();
      const scanWrite = blockNextPut('星降る丘.mid');
      await library.init();
      await flush();
      const file = await library.actions.openSong('帰り道の歌.mid');

      library.actions.updateOpenedSong(file!, changed);
      library.actions.rereadAll();
      await flush();
      scanWrite.resolve();
      await flush();

      expect(puts).not.toContainEqual(changed);
    });

    test('saves a song after another song is opened while waiting to write', async () => {
      const { library, store, blockNextPut } = recorded();
      const scanWrite = blockNextPut('星降る丘.mid');
      await library.init();
      await flush();
      const file = await library.actions.openSong('帰り道の歌.mid');

      library.actions.updateOpenedSong(file!, changed);
      await library.actions.openSong('夕焼けの坂道.mid');
      scanWrite.resolve();
      await flush();

      expect(infoOf(store.infos, '帰り道の歌.mid')).toEqual(changed);
      expect(infoOf(library.state.songs, '帰り道の歌.mid')).toEqual(changed);
    });

    test('keeps the later result when the same song is opened again while waiting', async () => {
      const { library, store, blockNextPut } = recorded();
      const scanWrite = blockNextPut('星降る丘.mid');
      await library.init();
      await flush();
      const first = await library.actions.openSong('帰り道の歌.mid');
      library.actions.updateOpenedSong(first!, changed);
      const second = await library.actions.openSong('帰り道の歌.mid');

      library.actions.updateOpenedSong(second!, {
        fileName: '帰り道の歌.mid',
        title: '帰り道の歌',
      });
      scanWrite.resolve();
      await flush();

      expect(infoOf(store.infos, '帰り道の歌.mid')?.title).toBe('帰り道の歌');
      expect(infoOf(library.state.songs, '帰り道の歌.mid')?.title).toBe('帰り道の歌');
    });

    test('shows a saved song after another song is opened during the write', async () => {
      const { library, store, file, blockNextPut } = await opened();
      const write = blockNextPut('帰り道の歌.mid');

      library.actions.updateOpenedSong(file, changed);
      await flush();
      await library.actions.openSong('夕焼けの坂道.mid');
      write.resolve();
      await flush();

      expect(infoOf(store.infos, '帰り道の歌.mid')).toEqual(changed);
      expect(infoOf(library.state.songs, '帰り道の歌.mid')).toEqual(changed);
    });

    test('does not add a song that left the list', async () => {
      const { folders, library, puts, file } = await opened();
      folders.set(songs, ['夕焼けの坂道.mid', '星降る丘.mid']);
      library.actions.refresh();
      await flush();
      expect(library.songNames).not.toContain('帰り道の歌.mid');

      library.actions.updateOpenedSong(file, changed);
      await flush();

      expect(puts).toEqual([]);
      expect(library.songNames).not.toContain('帰り道の歌.mid');
    });

    test('shows saveFailed when the song cannot be saved', async () => {
      const { library, file, failPuts } = await opened();
      failPuts();

      library.actions.updateOpenedSong(file, changed);
      await flush();

      expect(library.state.notice?.kind).toBe('saveFailed');
      expect(infoOf(library.state.songs, '帰り道の歌.mid')?.title).toBe('帰り道の歌');
    });
  });
});
