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
  putSongInfo,
  putStoredSong,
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
  putSongInfo,
  deleteSongs,
  clearSongInfos,
  putStoredSong,
  loadStoredSongData,
  requestPersistentStorage: () => {
    void navigator.storage?.persist?.().catch(() => {});
  },
};
