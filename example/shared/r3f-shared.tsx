// Shared pieces of the per-package React Three Fiber sandboxes (`<pkg>-r3f.html`): a WebGPU canvas,
// daylight, a terrain patch from a threejs-biomes world, orbit controls, a HUD, and leva controls
// generated from a package's JSON options.
import * as THREE from 'three/webgpu'
import { pass } from 'three/tsl'
import { createRoot } from 'react-dom/client'
import { StrictMode, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Canvas, extend, useFrame, useThree, type CameraProps, type ThreeToJSXElements } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { folder, levaStore, useControls } from 'leva'
import { WorldTerrain as WorldTerrainImpl, type TerrainInput, type World } from 'threejs-biomes'
import { Sky as SkyImpl, type CloudOptions } from 'threejs-sky'
import {
  createGlobeWorld,
  DEMO_GLOBE_ATMOSPHERE,
  DEMO_GLOBE_CLOUDS,
  DEMO_GLOBE_RADIUS,
  setGlobeSkySun,
  syncGlobeTerrain,
  updateGlobeClipPlanes,
  type GlobeFlatPadOptions
} from './globe'
import { levaSchema, nest, specSchema, type SchemaOptions } from './leva-options'
import type { PanelClassSpec } from './panel'
import { worldGround } from './world-ground'
import { applyCleanChromeFromSearch, installDemoShot, type DemoShotControlsLike } from './demo-shot'
import { getDemoLoader, warmTerrainAsync, type LoaderTask } from './loading'
import { detectWebGPU } from './demo-world-config'
import { worldWorkers } from './world-workers'

declare module '@react-three/fiber' {
  interface ThreeElements extends ThreeToJSXElements<typeof THREE> {}
}
extend(THREE as any)

export {
  DemoWorld,
  DemoWorldContext,
  useDemoWorld,
  type DemoWorldProps
} from './demo-world-r3f'

export type V3 = [number, number, number]

/**
 * Renders `scene` into `#root` on a WebGPURenderer (`?webgl` forces the WebGL backend), as the grass R3F demo does.
 * `?strict` wraps it in React StrictMode, to check that a component survives its effects running twice.
 * `renderer` settings (e.g. the three.js sandbox's tone mapping and depth buffer strategy) are applied once it is created.
 */
function ShotBridge() {
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const gl = useThree((s) => s.gl)
  const controls = useThree((s) => s.controls) as unknown as DemoShotControlsLike | null
  useEffect(() => {
    installDemoShot({
      camera,
      scene,
      renderer: gl as unknown as THREE.WebGPURenderer,
      controls
    })
  }, [camera, scene, gl, controls])
  return null
}

function AdaptiveDprGuard() {
  const gl = useThree((s) => s.gl)
  const setDpr = useThree((s) => s.setDpr)
  const stateRef = useRef({ frames: 0, emaMs: 16, slowStreak: 0, lastStepTs: 0, disabled: false })

  useEffect(() => {
    stateRef.current.disabled = typeof location !== 'undefined' && location.search.includes('shot=')
  }, [])

  useFrame((_, delta) => {
    const st = stateRef.current
    if (st.disabled || getDemoLoader().visible) return
    const dtMs = Math.min(200, Math.max(1, delta * 1000))
    st.emaMs = st.emaMs * 0.85 + dtMs * 0.15
    st.frames++
    const now = performance.now()
    if (st.frames > 20 && now - st.lastStepTs > 1200) {
      if (st.emaMs > 31) st.slowStreak++
      else st.slowStreak = 0
      if (st.slowStreak >= 15) {
        const cur = gl.getPixelRatio()
        if (cur > 0.71) {
          setDpr(Math.max(0.7, Math.round(cur * 0.85 * 100) / 100))
        }
        st.slowStreak = 0
        st.lastStepTs = now
      }
    }
  })

  return null
}

function LoaderAutoDismiss({ autoDone }: { autoDone: boolean }) {
  const loader = getDemoLoader()
  const gl = useThree((s) => s.gl)
  const graceFramesRef = useRef(0)
  const compileFramesRef = useRef(0)
  const gpuWaitStartedRef = useRef(false)
  const gpuSettledRef = useRef(false)

  useFrame(() => {
    if (!autoDone || !loader.visible || loader.failed) {
      compileFramesRef.current = 0
      gpuWaitStartedRef.current = false
      gpuSettledRef.current = false
      return
    }
    graceFramesRef.current++
    if (graceFramesRef.current === 2) {
      loader.task('renderer', 15).done()
    }
    if (graceFramesRef.current < 4) return
    if (loader.hasPendingTasks()) {
      compileFramesRef.current = 0
      gpuWaitStartedRef.current = false
      gpuSettledRef.current = false
      return
    }
    if (compileFramesRef.current === 0) {
      loader.set(0.98, 'Compiling WebGPU shaders…')
    }
    compileFramesRef.current++
    if (compileFramesRef.current === 4 && !gpuWaitStartedRef.current) {
      gpuWaitStartedRef.current = true
      const queue = (
        gl as unknown as { backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } } }
      )?.backend?.device?.queue
      if (typeof queue?.onSubmittedWorkDone === 'function') {
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeoutPromise = new Promise<void>((r) => {
          timer = setTimeout(r, 15_000)
        })
        void Promise.race([queue.onSubmittedWorkDone().catch(() => {}), timeoutPromise]).finally(() => {
          if (timer !== undefined) clearTimeout(timer)
          gpuSettledRef.current = true
        })
      } else {
        gpuSettledRef.current = true
      }
    }
    if (compileFramesRef.current >= 6 && gpuSettledRef.current) {
      loader.done()
    }
  })

  return null
}

export function mount(
  scene: ReactNode,
  camera: CameraProps,
  renderer: Partial<Pick<THREE.WebGPURenderer, 'toneMapping' | 'toneMappingExposure'>> & {
    depthBuffer?: 'reversed' | 'logarithmic'
  } = {},
  options: { loading?: boolean; autoDone?: boolean; title?: string } = {}
) {
  applyCleanChromeFromSearch()
  Object.assign(window, { levaStore }) // for the console: levaStore.setValueAtPath('City.facade.facade/night', 1, true)
  const loadingEnabled = options.loading !== false
  const loader = loadingEnabled ? getDemoLoader(options.title ? { title: options.title } : undefined) : null
  const rendererTask: LoaderTask | null = loader ? loader.task('renderer', 15, 'Initializing WebGPU renderer…') : null
  const pixelBudgetDpr =
    typeof innerWidth === 'number' && typeof innerHeight === 'number'
      ? Math.max(1, Math.min(1.5, Math.sqrt(2_200_000 / Math.max(1, innerWidth * innerHeight))))
      : 1.5
  const initialMaxDpr = typeof location !== 'undefined' && location.search.includes('shot=') ? 1.5 : pixelBudgetDpr
  const canvas = (
    <Canvas
      dpr={[1, initialMaxDpr]}
      shadows="percentage"
      camera={camera}
      onCreated={({ gl }) => {
        gl.toneMapping = renderer.toneMapping ?? THREE.ACESFilmicToneMapping
        gl.toneMappingExposure = renderer.toneMappingExposure ?? 0.86
      }}
      gl={async (props) => {
        try {
          const webgpu = await detectWebGPU(location.search)
          const useLog = renderer.depthBuffer === 'logarithmic'
          const instance = new THREE.WebGPURenderer({
            ...(props as any),
            antialias: true,
            alpha: false,
            reversedDepthBuffer: webgpu && !useLog,
            logarithmicDepthBuffer: webgpu && useLog,
            forceWebGL: !webgpu
          })
          await instance.init()
          rendererTask?.update(0.15, 'Preparing scene…')
          return instance
        } catch (err) {
          loader?.fail(err)
          throw err
        }
      }}
    >
      {scene}
      <ShotBridge />
      <AdaptiveDprGuard />
      {loadingEnabled && <LoaderAutoDismiss autoDone={options.autoDone ?? true} />}
    </Canvas>
  )
  createRoot(document.getElementById('root')!).render(
    location.search.includes('strict') ? <StrictMode>{canvas}</StrictMode> : canvas
  )
}

/** leva controls for a package's JSON options (see {@link levaSchema}), returned nested, ready to spread onto the package's component. */
export function useOptions(
  name: string,
  defaults: object,
  opts: SchemaOptions = {},
  collapsed = false
): Record<string, any> {
  const [values] = useControls(name, () => levaSchema(defaults, folder, opts) as any, { collapsed }, []) as unknown as [
    Record<string, unknown>
  ]
  return nest(values)
}

/**
 * leva controls for one class of a panel manifest (`example/<demo>.panel.ts`): its `target` (or `defaults`) with the
 * manifest's skips, ranges, choices and arrays, so the R3F sandbox shows what the three.js sandbox shows. The folder
 * is named after the class (or `folder`, for one folder per instance); scripts/options-coverage.mjs checks every class
 * a manifest's `r3f` lists this way.
 */
export function useSpec(
  name: string,
  spec: PanelClassSpec,
  { collapsed = false, folder = name }: { collapsed?: boolean; folder?: string } = {}
): Record<string, any> {
  return useOptions(folder, (spec.target ?? spec.defaults) as object, specSchema(spec), collapsed)
}

/**
 * Renders the frame through a RenderPipeline whose output is `output(scene colour)` (bloom and the like) instead of
 * R3F's plain render. Runs after every other `useFrame`.
 */
export function Post({ output }: { output: (color: any) => any }) {
  const { gl, scene, camera } = useThree()
  const pipeline = useMemo(() => {
    const p = new THREE.RenderPipeline(gl as unknown as THREE.WebGPURenderer)
    p.outputNode = output(pass(scene, camera).getTextureNode('output'))
    return p
  }, [gl, scene, camera])
  useEffect(() => {
    // Tells DemoWorld's HoldRender that this pipeline already draws every frame, so it skips its own preview render.
    scene.userData.postPipeline = (scene.userData.postPipeline ?? 0) + 1
    return () => {
      scene.userData.postPipeline -= 1
      pipeline.dispose()
    }
  }, [pipeline, scene])
  useFrame(() => pipeline.render(), 1)
  return null
}

/** Sets the scene's background colour and fog (`[near, far]` linear, or an exp² density) while mounted. */
export function Backdrop({ color, fog }: { color: string; fog?: [near: number, far: number] | number }) {
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    scene.background = new THREE.Color(color)
    scene.fog =
      fog === undefined
        ? null
        : typeof fog === 'number'
          ? new THREE.FogExp2(color, fog)
          : new THREE.Fog(color, fog[0], fog[1])
    return () => void ((scene.background = null), (scene.fog = null))
  }, [scene, color, JSON.stringify(fog)])
  return null
}

/** Writes `text()` into `#hud` twice a second. */
export function useHud(text: () => string) {
  const last = useRef(0)
  useFrame(() => {
    const now = performance.now()
    if (now - last.current < 500) return
    last.current = now
    document.getElementById('hud')!.textContent = text()
  })
}

/**
 * Physical `threejs-sky` atmosphere, volumetric clouds, IBL and shadow-casting sun on a spherical globe (`R = 120 km`).
 */
export function GlobeSky({
  world,
  night = 0,
  extent = 220,
  sunElevation = 28,
  sunAzimuth = 50,
  clouds
}: {
  world?: World
  night?: number
  /** Ignored: the sun's shadows follow the camera (common 105). */
  target?: V3
  extent?: number
  sunElevation?: number
  sunAzimuth?: number
  clouds?: Partial<CloudOptions>
}) {
  const { gl, scene, camera } = useThree()
  const activeWorld = useMemo(() => world ?? createGlobeWorld(), [world])
  const sphere = activeWorld.options.surface === 'sphere'
  const origin = activeWorld.frame.origin
  const planetCenter = useMemo<[number, number, number]>(
    () => (sphere ? [-origin[0], -origin[1], -origin[2]] : [0, -6.371e6, 0]),
    [sphere, origin[0], origin[1], origin[2]]
  )
  const radius = sphere ? activeWorld.options.radius || DEMO_GLOBE_RADIUS : 6.371e6
  const [sky, setSky] = useState<SkyImpl | null>(null)
  const cloudsKey = JSON.stringify(clouds ?? {})

  useEffect(() => {
    let disposed = false
    let owned: SkyImpl | null = null
    void SkyImpl.create({
      renderer: gl as unknown as THREE.WebGPURenderer,
      scene: scene as unknown as THREE.Scene,
      camera,
      world: activeWorld,
      clock: { date: '2026-06-21T08:40:00Z', paused: true },
      observer: sphere ? { frame: 'planet', planetCenter } : { latitude: 45, longitude: 0 },
      atmosphere: sphere ? DEMO_GLOBE_ATMOSPHERE : undefined,
      clouds: { ...DEMO_GLOBE_CLOUDS, ...clouds },
      lighting: {
        shadows: true,
        lightDistance: Math.max(400, extent * 3),
        sunIntensity: 3.1,
        environmentIntensity: 0.55,
        environmentFacesPerFrame: 6,
        fog: true,
        fogDensity: 0.00028,
        autoExposure: false,
        nightAmbient: 0.16
      }
    }).then((instance) => {
      if (disposed) {
        instance.dispose()
        return
      }
      owned = instance
      instance.sun.shadow.mapSize.set(2048, 2048)
      instance.sun.shadow.bias = -0.0004
      instance.sun.shadow.normalBias = 0.04
      instance.update(0)
      setSky(instance)
    })
    return () => {
      disposed = true
      owned?.dispose()
      setSky(null)
    }
  }, [gl, scene, activeWorld, sphere, planetCenter[0], planetCenter[1], planetCenter[2], cloudsKey])

  useLayoutEffect(() => {
    if (!sky) return
    const cam = sky.sun.shadow.camera
    const d = Math.max(80, extent)
    Object.assign(cam, { left: -d, right: d, top: d, bottom: -d, near: 1, far: d * 8 })
    cam.updateProjectionMatrix()
    sky.set({ lighting: { lightDistance: Math.max(400, d * 3) } })
  }, [sky, extent])

  useEffect(() => {
    if (!sky) return
    const effElev = night > 0.01 ? THREE.MathUtils.lerp(sunElevation, -14, Math.min(1, night)) : sunElevation
    if (sphere) setGlobeSkySun(sky, effElev, sunAzimuth)
  }, [sky, sphere, night, sunElevation, sunAzimuth])

  useFrame(() => {
    if (!sky) return
    sky.camera = camera
    if (sphere && camera instanceof THREE.PerspectiveCamera) {
      updateGlobeClipPlanes(camera, planetCenter, radius)
    }
    sky.update(0)
  })

  return null
}

/**
 * Streaming spherical `WorldTerrain` for React Three Fiber synced to the active camera and globe lighting.
 */
export function GlobeTerrain({
  world,
  night = 0,
  sunElevation = 28,
  sunAzimuth = 50,
  ...terrainOptions
}: {
  world: World
  night?: number
  sunElevation?: number
  sunAzimuth?: number
} & TerrainInput) {
  const { camera } = useThree()
  const [terrain, setTerrain] = useState<WorldTerrainImpl | null>(null)
  const effElev = night > 0.01 ? THREE.MathUtils.lerp(sunElevation, -14, Math.min(1, night)) : sunElevation
  const sunVec = useMemo(() => {
    const phi = THREE.MathUtils.degToRad(90 - effElev)
    const theta = THREE.MathUtils.degToRad(sunAzimuth)
    return new THREE.Vector3().setFromSphericalCoords(1, phi, theta)
  }, [effElev, sunAzimuth])

  useEffect(() => {
    const t = new WorldTerrainImpl({
      world,
      camera,
      origin: world.frame.origin,
      lodFactor: 1.8,
      minChunkSize: 4,
      viewDistance: 240_000,
      receiveShadow: true,
      castShadow: false,
      buildBudget: 6,
      pool: worldWorkers(),
      material: { detail: 1, detailScale: 1.2, detailDistance: 240, bump: 1.0, ...terrainOptions.material },
      ...terrainOptions
    })
    void warmTerrainAsync(t, 24)
    setTerrain(t)
    return () => {
      t.dispose()
      setTerrain(null)
    }
  }, [world, camera])

  useFrame(() => {
    if (!terrain) return
    terrain.camera = camera
    if (world.options.surface === 'sphere') {
      syncGlobeTerrain(terrain, world, sunVec)
    }
    terrain.update()
  })

  return terrain ? <primitive object={terrain.object} /> : null
}

/**
 * Combined spherical-globe sky, atmosphere, volumetric clouds, lighting, and streaming `WorldTerrain`.
 */
export function GlobeBackdrop({
  world: providedWorld,
  flatPad,
  night = 0,
  target = [0, 0, 0],
  extent = 220,
  sunElevation = 28,
  sunAzimuth = 50,
  clouds,
  terrain = true
}: {
  world?: World
  flatPad?: GlobeFlatPadOptions
  night?: number
  target?: V3
  extent?: number
  sunElevation?: number
  sunAzimuth?: number
  clouds?: Partial<CloudOptions>
  terrain?: boolean
}) {
  const padKey = JSON.stringify(flatPad ?? null)
  const world = useMemo(() => providedWorld ?? createGlobeWorld({ flatPad }), [providedWorld, padKey])
  return (
    <>
      <GlobeSky
        world={world}
        night={night}
        target={target}
        extent={extent}
        sunElevation={sunElevation}
        sunAzimuth={sunAzimuth}
        clouds={clouds}
      />
      {terrain && <GlobeTerrain world={world} night={night} sunElevation={sunElevation} sunAzimuth={sunAzimuth} />}
    </>
  )
}

/** Sky atmosphere, clouds, fog, and a shadow-casting sun around the camera; `night` 0…1 dims it cleanly. */
export function Daylight({
  night = 0,
  target = [0, 0, 0],
  extent = 200,
  world,
  clouds,
  sunElevation = 28,
  sunAzimuth = 50
}: {
  night?: number
  target?: V3
  extent?: number
  fog?: [near: number, far: number]
  world?: World
  clouds?: Partial<CloudOptions>
  sunElevation?: number
  sunAzimuth?: number
}) {
  return (
    <GlobeSky
      world={world}
      night={night}
      target={target}
      extent={extent}
      clouds={clouds}
      sunElevation={sunElevation}
      sunAzimuth={sunAzimuth}
    />
  )
}

/** Orbit controls around `target`; the camera jumps to `position` whenever either changes, supporting orbital zoom-out. */
export function View({ position, target, maxDistance = 350_000 }: { position: V3; target: V3; maxDistance?: number }) {
  const camera = useThree((s) => s.camera)
  useEffect(() => void camera.position.set(...position), [camera, ...position, ...target])
  return <OrbitControls makeDefault enableDamping maxDistance={maxDistance} target={target} />
}

function FlatGround({
  world,
  center,
  size,
  segments = 200,
  waterOpacity = 0.85
}: {
  world: World
  center: [number, number]
  size: number
  segments?: number
  waterOpacity?: number
}) {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = world.onChange(() => {
      clearTimeout(timer)
      timer = setTimeout(() => setVersion((v) => v + 1), 50)
    })
    return () => (clearTimeout(timer), off())
  }, [world])
  const { terrain, water } = useMemo(
    () => worldGround(world, center, size, segments),
    [world, center[0], center[1], size, segments, version]
  )
  useEffect(() => () => (terrain.dispose(), water.dispose()), [terrain, water])
  return (
    <>
      <mesh geometry={terrain} receiveShadow>
        <meshStandardNodeMaterial vertexColors roughness={0.95} />
      </mesh>
      <mesh geometry={water}>
        <meshStandardNodeMaterial
          color="#3a6f8f"
          roughness={0.08}
          metalness={0.1}
          transparent
          opacity={waterOpacity}
          depthWrite={waterOpacity > 0.5}
        />
      </mesh>
    </>
  )
}

/**
 * Streaming spherical `WorldTerrain` for planet worlds, or a square terrain patch on flat worlds.
 */
export function Ground(props: {
  world: World
  center: [number, number]
  size: number
  segments?: number
  waterOpacity?: number
  night?: number
}) {
  if (props.world.options.surface === 'sphere') {
    return <GlobeTerrain world={props.world} night={props.night} />
  }
  return <FlatGround {...props} />
}
