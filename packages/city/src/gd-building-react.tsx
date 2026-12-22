/**
 * Optional React Three Fiber wrapper for {@link GdBuildingImpl | GdBuilding}.
 *
 * `react` and `@react-three/fiber` are optional peer dependencies; this module is kept separate from
 * the core `threejs-city` entry point so plain three.js users never pull React.
 */
import { useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { useThree } from '@react-three/fiber'
import type { GdBuildingInput } from './gd-building-solver.ts'
import {
  createGdAssetCache,
  GdBuilding as GdBuildingImpl,
  loadGdAssetManifest,
  loadGdBuildingAssets,
  type GdAnisotropyRendererLike,
  type GdAssetCache,
  type GdAssetManifest,
  type GdBuildingAssets,
  type GdBuildingRenderOptions
} from './gd-building-three.ts'

export { GdBuilding as GdBuildingImpl } from './gd-building-three.ts'

/** State returned by {@link useGdBuildingAssets}. */
export interface GdBuildingAssetsState {
  manifest: GdAssetManifest | null
  assets: GdBuildingAssets | null
  loading: boolean
  error: Error | null
}

/**
 * Load `manifest.json` and the per-asset GLBs for `type` with a persistent cache across type switches,
 * configuring texture anisotropy from the active R3F renderer. An empty `type` loads nothing.
 */
export function useGdBuildingAssets(
  type: string,
  manifestUrl = '/assets/glb/manifest.json',
  sharedCache?: GdAssetCache
): GdBuildingAssetsState {
  const gl = useThree((s) => s.gl) as unknown as GdAnisotropyRendererLike
  const ownCache = useMemo(() => createGdAssetCache(), [])
  const cache = sharedCache ?? ownCache

  const [manifest, setManifest] = useState<GdAssetManifest | null>(null)
  const [assets, setAssets] = useState<GdBuildingAssets | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const wanted = type !== ''
  useEffect(() => {
    // `<GdBuilding assets={…}>` passes no type: fetching the manifest then is wasted, and the root-absolute default
    // URL 404s on any page not served from the site root (city 66).
    if (!wanted) {
      setLoading(false)
      return
    }
    let cancelled = false
    setError(null)
    loadGdAssetManifest(manifestUrl)
      .then((m) => {
        if (!cancelled) setManifest(m)
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err : new Error(String(err)))
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [manifestUrl, wanted])

  useEffect(() => {
    if (!manifest || !type) return
    let cancelled = false
    const baseUrl = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1)
    setLoading(true)
    setError(null)
    loadGdBuildingAssets(manifest, type, { baseUrl, cache, anisotropy: gl })
      .then((loaded) => {
        if (!cancelled) {
          setAssets(loaded)
          setLoading(false)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err : new Error(String(err)))
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [manifest, type, manifestUrl, cache, gl])

  return { manifest, assets, loading, error }
}

/** Props of `<GdBuilding>`: every {@link GdBuildingInput} option plus asset / rendering props. */
export interface GdBuildingProps extends GdBuildingInput, GdBuildingRenderOptions {
  /** Pre-loaded assets bundle from {@link loadGdBuildingAssets} or {@link useGdBuildingAssets}. */
  assets?: GdBuildingAssets | null
  /** Building type slug in `manifest.json` (used when `assets` is not passed directly). */
  type?: string
  /** Manifest URL (default `'/assets/glb/manifest.json'`, used with `type`). */
  manifestUrl?: string
  /** Optional shared asset cache across multiple `<GdBuilding>` components. */
  cache?: GdAssetCache
  /** Position in scene space `[x, y, z]`. */
  position?: [number, number, number]
  /** Rotation in radians `[x, y, z]`. */
  rotation?: [number, number, number]
  /** Receives the underlying {@link GdBuildingImpl} instance. */
  ref?: Ref<GdBuildingImpl | null>
  /** Called whenever the building rebuilds with fresh layout/stats. */
  onBuild?: (building: GdBuildingImpl) => void
}

function assignRef<T>(ref: Ref<T> | undefined, value: T): void {
  if (!ref) return
  if (typeof ref === 'function') ref(value)
  else (ref as { current: T }).current = value
}

/**
 * Declarative React Three Fiber gradient-descent building component.
 *
 * Pass either pre-loaded `assets` or a manifest `type` slug (e.g. `type="brownstone"`).
 * All solver and roof options (`seed`, `sizeX`, `sizeY`, `sizeZ`, `footprint`, `roofStyle`,
 * `setback`, `heightNoise`, etc.) update the instanced meshes and generated roof live.
 */
export function GdBuilding({
  assets: directAssets,
  type = 'brownstone',
  manifestUrl = '/assets/glb/manifest.json',
  cache,
  castShadow = true,
  receiveShadow = true,
  position,
  rotation,
  ref,
  onBuild,
  ...options
}: GdBuildingProps): React.JSX.Element | null {
  const loaded = useGdBuildingAssets(directAssets ? '' : type, manifestUrl, cache)
  const activeAssets = directAssets ?? loaded.assets

  const [building, setBuilding] = useState<GdBuildingImpl | null>(null)
  const latestOptions = useRef(options)
  latestOptions.current = options
  const latestOnBuild = useRef(onBuild)
  latestOnBuild.current = onBuild

  useEffect(() => {
    if (!activeAssets) {
      setBuilding(null)
      assignRef(ref, null)
      return
    }
    const inst = new GdBuildingImpl(activeAssets, latestOptions.current, { castShadow, receiveShadow })
    setBuilding(inst)
    assignRef(ref, inst)
    latestOnBuild.current?.(inst)
    return () => {
      assignRef(ref, null)
      inst.dispose()
    }
  }, [activeAssets, castShadow, receiveShadow])

  const optionsKey = JSON.stringify(options)
  const lastAppliedKey = useRef<string | null>(null)
  const lastAppliedInst = useRef<GdBuildingImpl | null>(null)

  useEffect(() => {
    if (!building) return
    if (lastAppliedInst.current !== building) {
      lastAppliedInst.current = building
      lastAppliedKey.current = optionsKey
      return
    }
    if (lastAppliedKey.current === optionsKey) return
    lastAppliedKey.current = optionsKey
    building.reset(options)
    latestOnBuild.current?.(building)
  }, [building, optionsKey])

  if (!building) return null
  return <primitive object={building.object} position={position} rotation={rotation} />
}
