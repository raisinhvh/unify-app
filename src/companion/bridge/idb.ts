/** A tiny key-value store on IndexedDB; falls back to memory where IndexedDB is unavailable (private mode). */
const storeName = 'kv';
const memory = new Map<string, unknown>();
let database: Promise<IDBDatabase | undefined> | undefined;

function open(): Promise<IDBDatabase | undefined> {
  database ??= new Promise(resolve => {
    try {
      const request = indexedDB.open('unify-companion-offline', 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
  return database;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise(resolve => {
    try {
      const transaction = db.transaction(storeName, mode);
      const request = work(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  if (!(await open())) return memory.get(key) as T | undefined;
  return run<T>('readonly', store => store.get(key) as IDBRequest<T>);
}

export async function idbSet(key: string, value: unknown): Promise<void> {
  if (!(await open())) {
    memory.set(key, value);
    return;
  }
  await run('readwrite', store => store.put(value, key));
}

export async function idbDelete(key: string): Promise<void> {
  memory.delete(key);
  await run('readwrite', store => store.delete(key));
}

export async function idbKeys(): Promise<string[]> {
  if (!(await open())) return [...memory.keys()];
  return (await run('readonly', store => store.getAllKeys()) ?? []).map(String);
}
