// The PGMaps scene's grown tree classes, kept in IndexedDB between visits (a page reload, a new PGMaps worker, the next
// case of a batch run): each class's mesh levels and impostor atlases are read back instead of grown and baked again
// (threejs-trees' `VegetationOptions.cache`). Keys carry the scene's build version, so a new build never reads an old
// tree. `?treecache=0` turns it off. IndexedDB exists in pages and workers; where it does not (or fails), every class is
// grown as before.
import {
  geometryData,
  geometryFromData,
  type CachedVariant,
  type GeometryData,
  type VegetationCache
} from 'threejs-trees'
import type { BufferGeometry } from 'three/webgpu'

declare const __WORLDGEN_VERSION__: string | undefined

/** What a cached tree was made by: this build of the scene (a new commit grows its trees again). */
export const TREE_CACHE_VERSION = typeof __WORLDGEN_VERSION__ === 'string' ? __WORLDGEN_VERSION__ : 'unknown'

const DB = 'pgmaps-worldgen-trees'
const STORE = 'variants'
/** At most this many entries (a class is ~10 MB: mesh levels and atlases); the least recently used go first. */
const MAX_ENTRIES = 96

type Entry = { value: CachedVariant | GeometryData; at: number }

let opened: Promise<IDBDatabase | null> | null = null
function db(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null)
      const request = indexedDB.open(DB, 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE).createIndex('at', 'at')
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return opened
}

const done = (request: IDBRequest | IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    if ('oncomplete' in request) {
      request.oncomplete = () => resolve()
      request.onerror = () => reject(request.error)
      request.onabort = () => reject(request.error)
    } else {
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    }
  })

async function read<T>(key: string): Promise<T | null> {
  const d = await db()
  if (!d) return null
  const tx = d.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  const request = store.get(key)
  await done(request)
  const entry = request.result as Entry | undefined
  if (!entry) return null
  // (touched, for the least-recently-used trim)
  store.put({ ...entry, at: Date.now() }, key)
  await done(tx)
  stats.hits++
  return entry.value as T
}

async function write(key: string, value: CachedVariant | GeometryData): Promise<void> {
  const d = await db()
  if (!d) return
  const tx = d.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  store.put({ value, at: Date.now() } satisfies Entry, key)
  const count = store.count()
  await done(count)
  if (count.result > MAX_ENTRIES) {
    // The oldest first, by last use.
    let excess = count.result - MAX_ENTRIES
    const cursor = store.index('at').openKeyCursor()
    await new Promise<void>((resolve) => {
      cursor.onsuccess = () => {
        const c = cursor.result
        if (!c || excess <= 0) return resolve()
        store.delete(c.primaryKey)
        excess--
        c.continue()
      }
      cursor.onerror = () => resolve()
    })
  }
  await done(tx)
  stats.writes++
}

/** Entries read and written this page (for checking from the page: `pgmaps.treeCache`). */
export const stats = { hits: 0, misses: 0, writes: 0 }

const enabled = () => !new URLSearchParams(location.search).has('treecache', '0')

/** The cache `createVegetationLayers` reads and fills, or null when turned off. */
export function treeCache(): VegetationCache | null {
  if (!enabled()) return null
  return {
    async get(key) {
      const value = await read<CachedVariant>(key).catch(() => null)
      if (!value) stats.misses++
      return value
    },
    put: (key, value) => write(key, value)
  }
}

/** A geometry kept under `key` (with the build's version), or `make`'s, which is then kept. */
export async function cachedGeometry(key: string, make: () => BufferGeometry): Promise<BufferGeometry> {
  if (!enabled()) return make()
  const full = JSON.stringify([TREE_CACHE_VERSION, 'geometry', key])
  const kept = await read<GeometryData>(full).catch(() => null)
  if (kept) return geometryFromData(kept)
  stats.misses++
  const made = make()
  await write(full, geometryData(made)).catch(() => undefined)
  return made
}
