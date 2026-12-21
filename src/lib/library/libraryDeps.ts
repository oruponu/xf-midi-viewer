import {
  hasReadPermission,
  listMidiFileNames,
  pickFolder,
  readFolderFile,
  requestReadPermission,
} from './folderAccess.ts';
import type { LibraryDeps } from './libraryController.ts';
import {
  clearSongInfos,
  deleteSongs,
  loadLibrarySource,
  loadSongInfos,
  loadStoredSongData,
  putSongInfos,
  putStoredSongs,
  replaceLibrary,
} from './libraryStore.ts';

export const defaultLibraryDeps: LibraryDeps = {
  pickFolder,
  hasReadPermission,
  requestReadPermission,
  listMidiFileNames,
  readFolderFile,
  loadLibrarySource,
  loadSongInfos,
  replaceLibrary,
  deleteSongs,
  clearSongInfos,
  putSongInfos,
  putStoredSongs,
  loadStoredSongData,
  requestPersistentStorage: () => {
    void navigator.storage?.persist?.().catch(() => {});
  },
};
