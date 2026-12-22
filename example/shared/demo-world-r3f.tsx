import * as THREE from 'three/webgpu'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getDemoLoader, type LoaderTask } from './loading'
import { useFrame, useThree } from '@react-three/fiber'
import type { TerrainInput, World, WorldInput } from 'threejs-biomes'
import type { CloudOptions } from 'threejs-sky'
import type { MaterialStates } from 'threejs-weathering'
import type { GlobeFlatPadOptions } from './globe'
import {
  createDemoWorld,
  type DemoBloomOptions,
  type DemoGrassOptions,
  type DemoPackage,
  type DemoPropsOptions,
  type DemoSkyOptions,
  type DemoTreesOptions,
  type DemoVehiclesOptions,
  type DemoWaterOptions,
  type DemoWorld as DemoWorldHandle
} from './demo-world'
import { globePivot } from './globe-pivot'
import { urlSun } from './demo-shot'

/** React context providing the active {@link DemoWorldHandle} once initialized. */
export const DemoWorldContext = createContext<DemoWorldHandle | null>(null)

/** Reads the surrounding {@link DemoWorldHandle} mounted by `<DemoWorld>` (or `null` while initializing). */
export function useDemoWorld(): DemoWorldHandle | null {
  return useContext(DemoWorldContext)
}

/** Props for {@link DemoWorld}. Mirrors {@link createDemoWorld} with R3F-idiomatic props. */
export interface DemoWorldProps {
  /** Packages omitted because this demo constructs or showcases them directly. */
  omit?: readonly DemoPackage[]
  /** World seed when creating the globe world (default `11`). */
  seed?: number | string
  /** Optional external `World` instance. */
  world?: World
  /** Extra `WorldInput` options when creating a globe world. */
  worldOptions?: WorldInput
  /** Optional flat circular stage pad around origin. */
  flatPad?: GlobeFlatPadOptions
  /** Use full `earthLike` climate belts. */
  planetScale?: boolean
  /** Protected stage center `[x, z]` kept free of background vegetation/props. */
  clearCenter?: readonly [number, number]
  /** Protected radius around `clearCenter`, metres. */
  clearRadius?: number
  /** Custom planar exclusion predicate for background vegetation/props (`tall`: trees). */
  exclude?: (x: number, z: number, tall: boolean) => boolean
  /** @deprecated Ignored: sun shadows always centre on the camera (common 105). */
  target?: readonly [number, number, number]
  /** Shadow orthographic half-extent, metres (default `110`). */
  extent?: number
  /** Sun elevation, degrees (default `28`). */
  sunElevation?: number
  /** Sun azimuth, degrees (default `50`). */
  sunAzimuth?: number
  /** Night blend `0..1` (default `0`). */
  night?: number
  /** Sky clouds overrides. */
  clouds?: Partial<CloudOptions>
  /** Full sky overrides. */
  sky?: DemoSkyOptions
  /** Streaming terrain overrides. */
  terrain?: TerrainInput
  /** Live weather channels (`wetness`, `snow`, `burn`, `damage`). */
  weather?: Partial<MaterialStates> & { seed?: number | string }
  /** Water configuration overrides. */
  water?: DemoWaterOptions
  /** Background trees + scatter configuration overrides. */
  trees?: DemoTreesOptions
  /** Background grass configuration overrides. */
  grass?: DemoGrassOptions
  /** Settlement network overrides (roads, tracks, rail, and pylons along power lines). */
  props?: DemoPropsOptions
  /** Contextual vehicle flight configuration. */
  vehicles?: DemoVehiclesOptions
  /** Enable HDR bloom `RenderPipeline` (takes over R3F rendering via `useFrame(..., 1)`). */
  bloom?: boolean | DemoBloomOptions
  /** Renderer exposure override. */
  exposure?: number
  /** Minimum height clearance above `world.height(cam.x, cam.z)`. */
  groundClearance?: number
  /** Integrate with `#demo-loader` progress bar (default `true`). */
  loading?: boolean
  /** Time-sliced pre-first-frame terrain warmup budget in ms (default `24`). */
  terrainWarmupMs?: number
  /** Called once `DemoWorld` finishes initializing (or changes). */
  onReady?: (handle: DemoWorldHandle | null) => void
  /** Optional child scene elements rendered inside `DemoWorldContext.Provider`. */
  children?: ReactNode
}

function DemoWorldBloomRender({ handle }: { handle: DemoWorldHandle }) {
  useFrame(() => {
    handle.render()
  }, 1)
  return null
}

type PreviewFrame = (dt: number, target?: THREE.Vector3) => void

/**
 * While `createDemoWorld` is still building, a positive-priority `useFrame` so R3F skips its own render: until sky and
 * terrain are lit (`preview` is null) it draws nothing, so the canvas never shows the half-built world (equinox
 * twilight sky dome, unlit terrain); after that it draws `createDemoWorld`'s progressive preview, which applies the
 * real sun first and shows each later stage once its pipelines are compiled. Pages with `<Post>` keep Post's render
 * instead. Other `useFrame`s keep running.
 */
function HoldRender({ preview, target }: { preview: PreviewFrame | null; target: () => THREE.Vector3 | undefined }) {
  const scene = useThree((s) => s.scene)
  // A mounted <Post> renders the scene itself each frame; drawing the preview too would render twice.
  useFrame((_, dt) => {
    if (!scene.userData.postPipeline) preview?.(dt, target())
  }, 1)
  return null
}

/**
 * React Three Fiber counterpart of {@link createDemoWorld}: instantiates the shared spherical-globe
 * environment (`biomes`, `terrain`, `sky`, `weathering`, `water`, `trees`, `grass`, `scatter`, `props`,
 * `vehicles`, `city`) omitting any packages listed in `omit`.
 */
export function DemoWorld({
  omit,
  seed,
  world,
  worldOptions,
  flatPad,
  planetScale,
  clearCenter,
  clearRadius,
  exclude,
  target,
  extent = 110,
  sunElevation = 28,
  sunAzimuth = 50,
  night = 0,
  clouds,
  sky,
  terrain,
  weather,
  water,
  trees,
  grass,
  props,
  vehicles,
  bloom = false,
  exposure,
  groundClearance,
  loading = true,
  terrainWarmupMs,
  onReady,
  children
}: DemoWorldProps) {
  const { gl, scene, camera, controls } = useThree() as unknown as {
    gl: THREE.WebGPURenderer
    scene: THREE.Scene
    camera: THREE.Camera
    controls?: { target?: THREE.Vector3 } | null
  }
  const [handle, setHandle] = useState<DemoWorldHandle | null>(null)
  const [preview, setPreview] = useState<PreviewFrame | null>(null)
  const excludeRef = useRef(exclude)
  excludeRef.current = exclude
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const mountedRef = useRef(false)
  const worldTaskRef = useRef<LoaderTask | null>(null)

  useLayoutEffect(() => {
    mountedRef.current = true
    if (loading) {
      worldTaskRef.current = getDemoLoader().task('world', 60, 'Building procedural world…')
    }
    return () => {
      mountedRef.current = false
    }
  }, [loading])

  // Capture initial values for infrequent mount-time configs while syncing live props in effects below.
  const latestRef = useRef({
    sky,
    terrain,
    water,
    trees,
    grass,
    props,
    vehicles,
    worldOptions,
    weather,
    target,
    sunElevation,
    sunAzimuth,
    night,
    extent,
    exposure,
    groundClearance,
    terrainWarmupMs
  })
  latestRef.current = {
    sky,
    terrain,
    water,
    trees,
    grass,
    props,
    vehicles,
    worldOptions,
    weather,
    target,
    sunElevation,
    sunAzimuth,
    night,
    extent,
    exposure,
    groundClearance,
    terrainWarmupMs
  }

  const omitKey = JSON.stringify(omit ?? [])
  const padKey = JSON.stringify(flatPad ?? null)
  const clearCenterKey = JSON.stringify(clearCenter ?? null)
  const cloudsKey = JSON.stringify(clouds ?? null)
  const bloomKey = JSON.stringify(bloom)
  const prepassFlag = Boolean(water?.prepass)

  useEffect(() => {
    let cancelled = false
    let owned: DemoWorldHandle | null = null
    const ac = new AbortController()
    const snap = latestRef.current
    const parsedClouds = cloudsKey !== 'null' ? (JSON.parse(cloudsKey) as Partial<CloudOptions>) : undefined
    const skyConfig: DemoSkyOptions = {
      ...snap.sky,
      elevation: snap.sunElevation,
      azimuth: snap.sunAzimuth,
      shadowRange: snap.extent,
      clouds: parsedClouds ? { ...snap.sky?.clouds, ...parsedClouds } : snap.sky?.clouds
    }
    const task = loading
      ? (worldTaskRef.current ?? getDemoLoader().task('world', 60, 'Building procedural world…'))
      : null

    void createDemoWorld({
      renderer: gl,
      scene,
      camera,
      controls: null,
      omit,
      seed,
      world,
      worldOptions: snap.worldOptions,
      flatPad,
      planetScale,
      clearCenter,
      clearRadius,
      exclude: (x, z, tall) => excludeRef.current?.(x, z, tall) ?? false,
      target: snap.target,
      sky: skyConfig,
      terrain: snap.terrain,
      terrainWarmupMs: snap.terrainWarmupMs,
      loading: false,
      signal: ac.signal,
      onPreview: (frame) => {
        if (!cancelled) setPreview(() => frame)
      },
      onProgress: (f, d) => {
        if (!cancelled) task?.update(f, d)
      },
      weather: snap.weather,
      water: snap.water,
      trees: snap.trees,
      grass: snap.grass,
      props: snap.props,
      vehicles: snap.vehicles,
      night: snap.night,
      bloom,
      exposure: snap.exposure,
      groundClearance: snap.groundClearance
    })
      .then((dw) => {
        if (cancelled) {
          dw.dispose()
          return
        }
        owned = dw
        setHandle(dw)
        onReadyRef.current?.(dw)
        task?.done('World ready')
      })
      .catch((err) => {
        if (cancelled && err instanceof DOMException && err.name === 'AbortError') return
        if (loading) getDemoLoader().fail(err)
      })

    return () => {
      cancelled = true
      ac.abort()
      setHandle(null)
      setPreview(null)
      onReadyRef.current?.(null)
      owned?.dispose()
      if (task) {
        Promise.resolve().then(() => {
          if (!mountedRef.current) task.done()
        })
      }
    }
  }, [
    gl,
    scene,
    camera,
    world,
    seed,
    planetScale,
    clearRadius,
    omitKey,
    padKey,
    clearCenterKey,
    cloudsKey,
    bloomKey,
    loading
  ])

  // A `?sun=` reference view (demo-shot.ts) wins over the props until they next change.
  const sunFromUrl = useRef(typeof location === 'undefined' ? null : urlSun(location.search))
  useEffect(() => {
    if (!handle) return
    const [elevation, azimuth] = sunFromUrl.current ?? [sunElevation, sunAzimuth]
    sunFromUrl.current = null
    handle.setSun(elevation, azimuth)
  }, [handle, sunElevation, sunAzimuth])

  useEffect(() => {
    if (!handle) return
    handle.setNight(night)
  }, [handle, night])

  useEffect(() => {
    if (!handle) return
    handle.setShadowExtent(extent)
  }, [handle, extent])

  const bloomObj = typeof bloom === 'object' ? bloom : null
  useEffect(() => {
    if (!handle) return
    if (exposure !== undefined) handle.renderer.toneMappingExposure = exposure
    if (handle.bloomPass && bloomObj) {
      if (bloomObj.strength !== undefined) handle.bloomPass.strength.value = bloomObj.strength
      if (bloomObj.radius !== undefined) handle.bloomPass.radius.value = bloomObj.radius
      if (bloomObj.threshold !== undefined) handle.bloomPass.threshold.value = bloomObj.threshold
    }
  }, [handle, exposure, bloomObj?.strength, bloomObj?.radius, bloomObj?.threshold])

  const wetness = weather?.wetness ?? 0
  const snow = weather?.snow ?? 0
  const burn = weather?.burn ?? 0
  const damage = weather?.damage ?? 0
  useEffect(() => {
    if (!handle) return
    handle.setWeather({ wetness, snow, burn, damage })
  }, [handle, wetness, snow, burn, damage])

  const followVec = useMemo(() => new THREE.Vector3(), [])
  const followTarget = () =>
    target
      ? followVec.set(target[0], target[1], target[2])
      : controls?.target
        ? followVec.copy(controls.target)
        : undefined
  useFrame((_, dt) => {
    if (!handle) return
    // Far out, orbit the planet centre rather than a spot on the ground (see globe-pivot.ts).
    if (handle.planet && controls?.target) {
      globePivot(controls.target, camera.position, handle.planet.center, handle.planet.radius)
    }
    handle.update(Math.min(0.1, dt), followTarget(), { updatePrepass: prepassFlag && !bloom })
  })

  return (
    <DemoWorldContext.Provider value={handle}>
      {!handle ? (
        <HoldRender preview={preview} target={followTarget} />
      ) : bloom ? (
        <DemoWorldBloomRender handle={handle} />
      ) : null}
      {children}
    </DemoWorldContext.Provider>
  )
}
