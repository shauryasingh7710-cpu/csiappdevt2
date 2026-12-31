// IndexedDB storage for encrypted offline downloads, download progress and the device key.
const DB_NAME = "vitwallah-secure";
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("downloads")) db.createObjectStore("downloads", { keyPath: "id" });
        if (!db.objectStoreNames.contains("chunks")) db.createObjectStore("chunks");
        if (!db.objectStoreNames.contains("device")) db.createObjectStore("device");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("Could not open local storage"));
    });
  }
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Storage write failed"));
    tx.onabort = () => reject(tx.error || new Error("Storage write aborted"));
  });
}

async function getStore(store: string, mode: IDBTransactionMode = "readonly"): Promise<{ store: IDBObjectStore; tx: IDBTransaction }> {
  const db = await openDb();
  const tx = db.transaction(store, mode);
  return { store: tx.objectStore(store), tx };
}

export async function idbGet<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const { store: s } = await getStore(store);
  return new Promise((resolve, reject) => {
    const req = s.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function idbPut(store: string, value: unknown, key?: IDBValidKey): Promise<void> {
  const { store: s, tx } = await getStore(store, "readwrite");
  if (key !== undefined) s.put(value, key);
  else s.put(value);
  await txDone(tx);
}

export async function idbDelete(store: string, key: IDBValidKey): Promise<void> {
  const { store: s, tx } = await getStore(store, "readwrite");
  s.delete(key);
  await txDone(tx);
}

export async function idbGetAll<T>(store: string): Promise<T[]> {
  const { store: s } = await getStore(store);
  return new Promise((resolve, reject) => {
    const req = s.getAll();
    req.onsuccess = () => resolve((req.result || []) as T[]);
    req.onerror = () => reject(req.error);
  });
}

export async function idbClear(store: string): Promise<void> {
  const { store: s, tx } = await getStore(store, "readwrite");
  s.clear();
  await txDone(tx);
}
