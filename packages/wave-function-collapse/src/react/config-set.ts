/**
 * Suspense-loaded `<ConfigSet src>` context provider, `useConfigSet()`, `useConfigSet.preload(url)`,
 * and StrictMode-safe disposal for both remote GLB configsets and built-in synthetic fallbacks.
 *
 * Uses pure TypeScript (`createElement`) so Node 24 tests can import directly under `--conditions=worldgen-source`.
 */
import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { Vec3 } from '../core/base.ts'
import type { AssetLibrary, GLTFLoaderLike, LoadAssetLibraryOptions } from '../three/assets.ts'
import { DEFAULT_SPOT_SIZE, createSyntheticConfigSet, type ConfigSetManifest } from '../volume/configset.ts'
import { compileConfigSet, type CompiledConfigSet } from '../volume/detail-wfc.ts'
import {
  createSyntheticConfigSetAssetLibrary,
  loadConfigSetAssetLibrary,
  loadConfigSetManifest
} from '../volume/synthetic-meshes.ts'
import {
  ARCHITECTURAL_VARIANTS,
  extractGltfMaterialVariants,
  type GltfMaterialVariants,
  type GltfResultLike
} from './variants.ts'

/** Loaded configuration set bundle provided by `<ConfigSet>` and returned by `useConfigSet()`. */
export interface ConfigSetResource {
  /** Parsed `configset.json` manifest (or synthetic 55-configuration manifest). */
  readonly manifest: ConfigSetManifest
  /** Precompiled WFC lookup tables and solver adapter for {@link manifest}. */
  readonly compiled: CompiledConfigSet
  /** Renderable {@link AssetLibrary} wired with per-instance `aTint` / `aWear` / `aEmission` attributes. */
  readonly library: AssetLibrary
  /** Source URL if loaded remotely, or `null` for synthetic / pre-built configsets. */
  readonly src: string | null
  /** `true` when using the built-in plain-grey synthetic architectural configset. */
  readonly isSynthetic: boolean
  /** Available variant names (`KHR_materials_variants` discovered on loaded GLBs plus built-in architectural styles). */
  readonly variants: readonly string[]
  /** Optional raw `KHR_materials_variants` data extracted from loaded GLBs. */
  readonly gltfVariants?: GltfMaterialVariants | null
}

/** Options accepted by `useConfigSet.preload(url, options)` and `<ConfigSet>`. */
export interface ConfigSetLoadOptions {
  /** Custom `fetch` implementation (useful in tests / SSR). */
  readonly fetch?: typeof fetch
  /** Custom `GLTFLoaderLike` implementation (defaults to three.js `GLTFLoader`). */
  readonly loader?: GLTFLoaderLike
  /** Additional loader options (e.g. `baseUrl`, `mergeByMaterial`). */
  readonly loaderOptions?: Omit<LoadAssetLibraryOptions, 'loader'>
  /** Fall back to the synthetic architectural configset when fetching/loading `src` fails (default `true`). */
  readonly fallbackToSynthetic?: boolean
  /** Spot size `[sx, sy, sz]` used for synthetic fallback (default `[3.0, 3.2, 3.0]`). */
  readonly cell?: Vec3
}

interface CacheEntry {
  status: 'pending' | 'resolved' | 'rejected'
  promise: Promise<ConfigSetResource>
  value?: ConfigSetResource
  error?: unknown
  refCount: number
  disposeScheduled: boolean
}

const configSetCache = new Map<string, CacheEntry>()

function cacheKey(url: string, fallbackToSynthetic: boolean): string {
  return `${url}::fallback=${fallbackToSynthetic ? '1' : '0'}`
}

async function fetchConfigSetBundle(url: string, options: ConfigSetLoadOptions = {}): Promise<ConfigSetResource> {
  const fallback = options.fallbackToSynthetic ?? true
  const cell = options.cell ?? DEFAULT_SPOT_SIZE
  try {
    const manifest = await loadConfigSetManifest(url, { fetch: options.fetch })
    const baseUrl = options.loaderOptions?.baseUrl ?? (url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : '')

    // Wrap the GLTF loader to passively capture any KHR_materials_variants declarations.
    const innerLoader: GLTFLoaderLike = options.loader ?? new GLTFLoader()
    let discoveredGltfVariants: GltfMaterialVariants | null = null
    const variantAwareLoader: GLTFLoaderLike = {
      async loadAsync(assetUrl: string) {
        const res = await innerLoader.loadAsync(assetUrl)
        if (!discoveredGltfVariants) {
          discoveredGltfVariants = await extractGltfMaterialVariants(res as unknown as GltfResultLike)
        }
        return res
      }
    }

    const library = await loadConfigSetAssetLibrary(manifest, {
      ...options.loaderOptions,
      baseUrl,
      loader: variantAwareLoader
    })
    const compiled = compileConfigSet(manifest)
    const variants = [
      ...new Set([
        ...library.materialVariants,
        ...(discoveredGltfVariants ? (discoveredGltfVariants as GltfMaterialVariants).names : []),
        ...Object.keys(ARCHITECTURAL_VARIANTS)
      ])
    ]

    return {
      manifest,
      compiled,
      library,
      src: url,
      isSynthetic: false,
      variants,
      gltfVariants: discoveredGltfVariants
    }
  } catch (err) {
    if (!fallback) throw err
    const manifest = createSyntheticConfigSet(cell)
    const library = createSyntheticConfigSetAssetLibrary(manifest)
    return {
      manifest,
      compiled: compileConfigSet(manifest),
      library,
      src: url,
      isSynthetic: true,
      variants: Object.keys(ARCHITECTURAL_VARIANTS),
      gltfVariants: null
    }
  }
}

function getOrStartCacheEntry(url: string, options: ConfigSetLoadOptions = {}): CacheEntry {
  const key = cacheKey(url, options.fallbackToSynthetic ?? true)
  const existing = configSetCache.get(key)
  // Never hand out a previously disposed cached library (StrictMode / remount safety).
  if (existing && !(existing.status === 'resolved' && existing.value?.library.disposed)) {
    return existing
  }

  const entry: CacheEntry = {
    status: 'pending',
    promise: null as unknown as Promise<ConfigSetResource>,
    refCount: 0,
    disposeScheduled: false
  }
  entry.promise = fetchConfigSetBundle(url, options).then(
    (resource) => {
      entry.status = 'resolved'
      entry.value = resource
      return resource
    },
    (error) => {
      entry.status = 'rejected'
      entry.error = error
      throw error
    }
  )
  configSetCache.set(key, entry)
  return entry
}

function retainCacheEntry(key: string): () => void {
  const entry = configSetCache.get(key)
  if (!entry) return () => {}
  entry.refCount++
  entry.disposeScheduled = false

  let released = false
  return () => {
    if (released) return
    released = true
    entry.refCount = Math.max(0, entry.refCount - 1)
    if (entry.refCount === 0 && !entry.disposeScheduled) {
      entry.disposeScheduled = true
      // Defer disposal by one microtask so React StrictMode's synchronous cleanup -> re-setup
      // keeps the fetched GLB AssetLibrary alive without double-fetching, while a real unmount
      // disposes the library and evicts the cache entry cleanly.
      queueMicrotask(() => {
        if (entry.refCount > 0) return
        entry.disposeScheduled = false
        if (configSetCache.get(key) === entry) {
          configSetCache.delete(key)
        }
        if (entry.status === 'resolved' && entry.value) {
          entry.value.library.dispose()
        } else if (entry.status === 'pending') {
          void entry.promise.then(
            (res) => {
              if (entry.refCount === 0) res.library.dispose()
            },
            () => {}
          )
        }
      })
    }
  }
}

function readConfigSetSuspense(url: string, options: ConfigSetLoadOptions = {}): ConfigSetResource {
  const entry = getOrStartCacheEntry(url, options)
  if (entry.status === 'pending') {
    throw entry.promise
  }
  if (entry.status === 'rejected') {
    throw entry.error
  }
  return entry.value as ConfigSetResource
}

const ConfigSetContext = createContext<ConfigSetResource | null>(null)

/** Return the nearest `<ConfigSet>` context resource, or `null` when none is mounted. */
export function useOptionalConfigSet(): ConfigSetResource | null {
  return useContext(ConfigSetContext)
}

/**
 * Read the active {@link ConfigSetResource} from the nearest `<ConfigSet>` provider,
 * or suspend-load a `configset.json` URL directly when `src` is provided.
 *
 * Includes `useConfigSet.preload(url)` and `useConfigSet.clear(url?)` static helpers.
 */
export interface UseConfigSetHook {
  (src?: string, options?: ConfigSetLoadOptions): ConfigSetResource
  /** Warm the Suspense cache for `url` before mounting `<ConfigSet src={url}>`. */
  preload(url: string, options?: ConfigSetLoadOptions): Promise<ConfigSetResource>
  /** Dispose and evict cached entries for `url` (or all cached URLs when omitted). */
  clear(url?: string): void
}

function useConfigSetImpl(src?: string, options?: ConfigSetLoadOptions): ConfigSetResource {
  const ctx = useContext(ConfigSetContext)
  const key = src !== undefined ? cacheKey(src, options?.fallbackToSynthetic ?? true) : null
  useEffect(() => (key ? retainCacheEntry(key) : undefined), [key])
  if (src !== undefined) {
    return readConfigSetSuspense(src, options)
  }
  if (!ctx) {
    throw new Error('useConfigSet() must be used inside <ConfigSet> or passed a configset.json URL.')
  }
  return ctx
}

/**
 * Access the nearest `<ConfigSet>` resource (or suspend-load a `src` URL directly).
 * Call `useConfigSet.preload(url)` to begin loading ahead of render.
 */
export const useConfigSet: UseConfigSetHook = Object.assign(useConfigSetImpl, {
  preload(url: string, options?: ConfigSetLoadOptions): Promise<ConfigSetResource> {
    return getOrStartCacheEntry(url, options).promise
  },
  clear(url?: string): void {
    if (url === undefined) {
      for (const entry of configSetCache.values()) {
        if (entry.status === 'resolved' && entry.value) entry.value.library.dispose()
      }
      configSetCache.clear()
      return
    }
    for (const [k, entry] of [...configSetCache.entries()]) {
      if (k.startsWith(`${url}::`)) {
        if (entry.status === 'resolved' && entry.value) entry.value.library.dispose()
        configSetCache.delete(k)
      }
    }
  }
})

/** Props for `<ConfigSet>`. */
export interface ConfigSetProps extends ConfigSetLoadOptions {
  /** URL of `configset.json` to load via Suspense + `GLTFLoader`. Omit for synthetic plain-grey fallback. */
  readonly src?: string | null
  /** Optional caller-owned manifest (pair with `library` to skip loading and disposal). */
  readonly manifest?: ConfigSetManifest
  /** Optional caller-owned {@link AssetLibrary} (never disposed by `<ConfigSet>`). */
  readonly library?: AssetLibrary
  /** Optional callback fired once the active {@link ConfigSetResource} is ready. */
  readonly onReady?: (resource: ConfigSetResource) => void
  readonly children?: ReactNode
}

function RemoteConfigSetProvider({
  src,
  fetch: fetchFn,
  loader,
  loaderOptions,
  fallbackToSynthetic = true,
  cell,
  onReady,
  children
}: ConfigSetProps & { readonly src: string }): React.JSX.Element {
  const resource = readConfigSetSuspense(src, {
    fetch: fetchFn,
    loader,
    loaderOptions,
    fallbackToSynthetic,
    cell
  })
  const key = cacheKey(src, fallbackToSynthetic)

  useEffect(() => {
    const release = retainCacheEntry(key)
    onReady?.(resource)
    return release
  }, [key, resource])

  return createElement(ConfigSetContext.Provider, { value: resource }, children)
}

function SyntheticConfigSetProvider({
  cell = DEFAULT_SPOT_SIZE,
  onReady,
  children
}: {
  readonly cell?: Vec3
  readonly onReady?: (resource: ConfigSetResource) => void
  readonly children?: ReactNode
}): React.JSX.Element | null {
  // StrictMode-safe pattern (ticket 25): create and dispose the synthetic AssetLibrary in ONE effect.
  const [resource, setResource] = useState<ConfigSetResource | null>(null)
  const cellKey = `${cell[0]},${cell[1]},${cell[2]}`

  useEffect(() => {
    const manifest = createSyntheticConfigSet(cell)
    const library = createSyntheticConfigSetAssetLibrary(manifest)
    const next: ConfigSetResource = {
      manifest,
      compiled: compileConfigSet(manifest),
      library,
      src: null,
      isSynthetic: true,
      variants: Object.keys(ARCHITECTURAL_VARIANTS),
      gltfVariants: null
    }
    setResource(next)
    onReady?.(next)
    return () => {
      library.dispose()
      setResource(null)
    }
  }, [cellKey])

  if (!resource) return null
  return createElement(ConfigSetContext.Provider, { value: resource }, children)
}

/**
 * Suspense-enabled configuration set provider for dual-grid volume buildings.
 *
 * - Pass `src="/cfg/configset.json"` to load a manifest + GLB tileset with Suspense (`useConfigSet.preload(url)`).
 * - Omit `src` for a zero-network plain-grey synthetic architectural configset.
 * - StrictMode-safe: creates and disposes owned GPU assets inside a single effect lifecycle.
 */
export function ConfigSet(props: ConfigSetProps): React.JSX.Element | null {
  const { src, manifest, library, onReady, children } = props

  const callerResource = useMemo<ConfigSetResource | null>(() => {
    if (!manifest || !library) return null
    return {
      manifest,
      compiled: compileConfigSet(manifest),
      library,
      src: null,
      isSynthetic: false,
      variants: Object.keys(ARCHITECTURAL_VARIANTS),
      gltfVariants: null
    }
  }, [manifest, library])

  useEffect(() => {
    if (callerResource) onReady?.(callerResource)
  }, [callerResource, onReady])

  if (callerResource) {
    return createElement(ConfigSetContext.Provider, { value: callerResource }, children)
  }

  if (typeof src === 'string' && src.length > 0) {
    return createElement(RemoteConfigSetProvider, { ...props, src })
  }

  return createElement(SyntheticConfigSetProvider, { cell: props.cell, onReady }, children)
}
