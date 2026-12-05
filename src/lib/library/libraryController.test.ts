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
    putSongInfo: async (info) => {
      store.infos = [...store.infos.filter((s) => s.fileName !== info.fileName), info];
    },
    deleteSongs: async (fileNames) => {
      store.infos = store.infos.filter((s) => !fileNames.includes(s.fileName));
    },
    clearSongInfos: async () => {
      store.infos = [];
    },
    putStoredSong: async (info) => {
      store.infos = [...store.infos.filter((s) => s.fileName !== info.fileName), info];
    },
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

const other = { name: 'Other' } as FileSystemDirectoryHandle;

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
      deps.putSongInfo = async () => {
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
});
