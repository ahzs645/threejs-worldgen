/**
 * IndexedDB cache for expensive deterministic bakes (planet maps, …). Every IndexedDB call is guarded: private
 * windows, blocked storage and Node just bake every time.
 */

const DB_NAME = 'threejs-worldgen-bakes'
const STORE = 'bakes'
// ponytail: wipe-all eviction once the store passes this many entries; add LRU if demos start fighting over it.
const MAX_ENTRIES = 12

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

function request<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = run(db.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result as T)
    req.onerror = () => reject(req.error)
  })
}

/** The cached value for `key`, or `undefined`. */
export async function cacheGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb()
  try {
    return db ? await request<T | undefined>(db, 'readonly', (s) => s.get(key)) : undefined
  } catch {
    return undefined
  }
}

/** Returns the cached value for `key`, or runs `bake`, stores its result (in the background) and returns it. */
export async function cachedBake<T>(key: string, bake: () => Promise<T>): Promise<T> {
  const hit = await cacheGet<T>(key)
  if (hit !== undefined) return hit
  const value = await bake()
  const db = await openDb()
  if (db)
    void (async () => {
      if ((await request<number>(db, 'readonly', (s) => s.count())) >= MAX_ENTRIES)
        await request(db, 'readwrite', (s) => s.clear())
      await request(db, 'readwrite', (s) => s.put(value, key))
    })().catch(() => {})
  return value
}

/** Short stable hash of JSON-able settings for cache keys (FNV-1a over the JSON). */
export function settingsHash(value: unknown): string {
  const json = JSON.stringify(value)
  let h = 0x811c9dc5
  for (let i = 0; i < json.length; i++) h = Math.imul(h ^ json.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16)
}
