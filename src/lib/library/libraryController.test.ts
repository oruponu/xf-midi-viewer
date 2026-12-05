import { describe, expect, test } from 'bun:test';
import { createLibraryController } from './libraryController.ts';
import type { LibraryDeps } from './libraryController.ts';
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
});
