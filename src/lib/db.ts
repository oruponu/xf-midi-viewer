const DB_NAME = 'xf-midi-viewer';
const DB_VERSION = 2;

export type StoreName = 'soundBank' | 'libraryMeta' | 'songInfo' | 'songData';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ['soundBank', 'libraryMeta', 'songData'] as const) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
      if (!db.objectStoreNames.contains('songInfo')) {
        db.createObjectStore('songInfo', { keyPath: 'fileName' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function runTransaction<T>(
  stores: StoreName | StoreName[],
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      let request: IDBRequest<T>;
      try {
        request = operation(transaction);
      } catch (error) {
        // A synchronous put error does not roll back requests already queued.
        transaction.abort();
        throw error;
      }
      transaction.oncomplete = () => resolve(request.result);
      // A failed earlier request can leave the last one pending until abort.
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}
