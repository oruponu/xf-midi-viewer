import { useEffect, useMemo, useState } from 'react';
import { supportsFolderAccess } from '../lib/library/folderAccess.ts';
import {
  createLibraryController,
  INITIAL_LIBRARY_STATE,
} from '../lib/library/libraryController.ts';
import type { LibraryActions, LibraryState } from '../lib/library/libraryController.ts';
import { defaultLibraryDeps } from '../lib/library/libraryDeps.ts';

export type {
  LibraryActions,
  LibraryNotice,
  LibraryState,
} from '../lib/library/libraryController.ts';

export interface Library extends LibraryState, LibraryActions {
  supportsFolderAccess: boolean;
}

export function useLibrary(): Library {
  const [state, setState] = useState<LibraryState>(INITIAL_LIBRARY_STATE);
  const [controller] = useState(() => createLibraryController(setState, defaultLibraryDeps));
  useEffect(() => {
    void controller.init();
  }, [controller]);
  return useMemo(
    () => ({ ...state, ...controller.actions, supportsFolderAccess: supportsFolderAccess() }),
    [state, controller],
  );
}
