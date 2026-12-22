import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useControls } from 'leva'
import { Grass, type GrassImpl } from 'threejs-grass/react'
import { Scatter, ScatterImpl, disposeLayers, type ScatterLayer } from 'threejs-scatter/react'
import type { World } from 'threejs-biomes'
import { setTreeEnvironment } from 'threejs-trees'
import { createCoverReader, type CoverReader } from '../../shared/cover-density'
import { DemoWorld, View, mount, useDemoWorld, useHud, useSpec } from '../../shared/r3f-shared'
import type { DemoWorld as DemoWorldHandle } from '../../shared/demo-world'
import { exposeScatterForDebug } from '../../shared/demo-shot'
import { getDemoLoader, keepAboveGround, warmGrassAsync } from '../../shared/shared'
import {
  ENVIRONMENT,
  ENVIRONMENT_RANGES,
  SCATTER_RANGES,
  SCATTER_START,
  SUN,
  VEGETATION_PANEL,
  buildLineup,
  buildVegetationLayers,
  camOverride,
  createLineupGround,
  createSightClearance,
  describe,
  grassOptions,
  lineupView,
  overlookView,
  vegScatter,
  vegetationOptions,
  worldOptions,
  type V3,
  type VegetationSettings
} from '../shared/scatter-scene'
import { worldWorkers } from '../../shared/world-workers'

// threejs-scatter in React Three Fiber: the sandbox of scatter.ts with the <Scatter> and <Grass> components. Tree,
// shrub, understory and rock species from threejs-trees stream over the globe world with cover-, canopy-light-, biome-
// and water-aware density, around an overlook kept clear of tall trees, over ambient biome-tinted grass (../shared/scatter-scene.ts).
// `?lineup` shows every species preset in a row instead. Same controls as the three.js page: Scatter settings, the
// trees' environment, every createVegetationLayers option (a change re-bakes the layers) and the sun.
const params = new URLSearchParams(location.search)
const lineup = params.has('lineup')
const floraTask = getDemoLoader().task(
  lineup ? 'lineup' : 'flora',
  50,
  lineup ? 'Waiting to build species lineup…' : 'Waiting to build biome flora…'
)
type ViewSpec = { pos: V3; target: V3 }

// Scatter's resolved settings (package defaults + the sandbox's start), the panel's defaults as on the three.js page.
const probe = ScatterImpl.create({ camera: new THREE.PerspectiveCamera(), ...SCATTER_START })
const { layers: _layers, ...SCATTER_SETTINGS } = probe.settings
probe.dispose()
const VEGETATION = vegetationOptions(!params.has('noimpostors'))

type Live = { scatter: ScatterImpl | null; grass: GrassImpl | null }

function Forest({
  demo,
  world,
  live,
  setView
}: {
  demo: DemoWorldHandle
  world: World
  live: Live
  setView: (v: ViewSpec) => void
}) {
  const height = demo.height
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer
  const scatterOptions = useSpec('Scatter', { defaults: SCATTER_SETTINGS, ranges: SCATTER_RANGES })
  const veg = useSpec('createVegetationLayers', { defaults: VEGETATION, ...VEGETATION_PANEL }) as VegetationSettings
  const cam = useMemo(() => camOverride(params, false, height), [height])
  const sight = useMemo(() => createSightClearance(cam), [cam])
  // Cover tiles build on the worker pool while the layers are made; the first scatter tiles read them.
  const [cover, setCover] = useState<CoverReader | null>(null)
  useEffect(() => {
    const reader = createCoverReader(world, worldWorkers())
    setCover(reader)
    return () => reader.dispose()
  }, [world])
  const camera = useThree((s) => s.camera)
  useFrame(() => void cover?.follow(camera.position.x, camera.position.z, scatterOptions.maxDistance))
  // Density and terrain as rules: tiles build on the world worker pool (same instances as on this thread).
  const vegData = useMemo(() => cover && vegScatter(world, sight, !!cam, cover), [world, sight, cam, cover])

  // Layers are (re)built, impostors baked, whenever a createVegetationLayers option changes (debounced).
  const [layers, setLayers] = useState<ScatterLayer[] | null>(null)
  const initial = layers === null
  const vegKey = JSON.stringify(veg)
  useEffect(() => {
    if (!cover || !vegData) return
    let cancelled = false
    const coverReady = cover.follow(
      cam?.pos[0] ?? camera.position.x,
      cam?.pos[2] ?? camera.position.z,
      SCATTER_START.maxDistance
    )
    const timer = setTimeout(
      async () => {
        const next = await buildVegetationLayers(
          veg,
          gl,
          vegData.density,
          initial ? (done, total, detail) => floraTask.update((total > 0 ? done / total : 1) * 0.7, detail) : undefined
        )
        await coverReady
        if (cancelled) disposeLayers(next)
        else setLayers(next)
      },
      initial ? 0 : 300
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [vegKey, vegData, gl])
  // The replaced layers are freed once <Scatter> has swapped them out.
  useEffect(() => {
    if (!layers) return
    return () => void setTimeout(() => disposeLayers(layers))
  }, [layers])

  // Once: aim the view at the clear overlook (and clear the sightline for it), then grow the grass.
  const [scatter, setScatter] = useState<ScatterImpl | null>(null)
  const [aimed, setAimed] = useState(false)
  useEffect(() => {
    live.scatter = scatter
    if (scatter) exposeScatterForDebug(scatter)
    if (!scatter || aimed) return
    floraTask.update(0.85, 'Placing the overlook…')
    if (cam) setView(cam)
    else {
      setView(overlookView(scatter, height, sight))
      scatter.regenerate()
    }
    setAimed(true)
  }, [scatter])

  const grassProps = useMemo(() => grassOptions(world, demo.sun, cover), [world, demo.sun, cover])
  const [grass, setGrass] = useState<GrassImpl | null>(null)
  useEffect(() => {
    live.grass = grass
    if (!grass) return
    let cancelled = false
    void warmGrassAsync(grass, 200, (f, d) => floraTask.update(0.85 + f * 0.15, d)).then(() => {
      if (!cancelled) floraTask.done('Vegetation & scatter ready')
    })
    return () => {
      cancelled = true
    }
  }, [grass])

  if (!layers || !vegData) return null
  return (
    <>
      <Scatter ref={setScatter} {...vegData.settings} layers={layers} {...scatterOptions} />
      {aimed && <Grass ref={setGrass} {...grassProps} />}
    </>
  )
}

function Lineup({ setView }: { setView: (v: ViewSpec) => void }) {
  const ground = useMemo(() => createLineupGround(), [])
  const [row, setRow] = useState<THREE.Group | null>(null)
  useEffect(() => {
    let cancelled = false
    void buildLineup((f, d) => floraTask.update(f, d)).then(({ group, width }) => {
      if (cancelled) return
      setRow(group)
      floraTask.done('Species lineup ready')
      setView(camOverride(params, true, () => 0) ?? lineupView(width))
    })
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <>
      <primitive object={ground} />
      {row && <primitive object={row} />}
    </>
  )
}

function Sandbox({ setView }: { setView: (v: ViewSpec) => void }) {
  const demo = useDemoWorld()
  const camera = useThree((s) => s.camera)
  const environment = useSpec('TreeEnvironment', { defaults: ENVIRONMENT, ranges: ENVIRONMENT_RANGES })
  const { wetness, snow, burn, damage } = environment
  useEffect(() => void setTreeEnvironment(environment), [JSON.stringify(environment)])
  useEffect(() => demo?.setWeather({ wetness, snow, burn, damage }), [demo, wetness, snow, burn, damage])

  const live = useMemo<Live>(() => ({ scatter: null, grass: null }), [])
  const fps = useRef(60)
  const height = lineup ? () => 0 : demo?.height
  useFrame((_, delta) => {
    fps.current = fps.current * 0.95 + (1 / Math.max(0.001, delta)) * 0.05
    if (!demo || !height) return
    keepAboveGround(camera, height, 1)
    setTreeEnvironment({ sun: demo.sun })
  })
  useHud(() => (demo ? describe(fps.current, live.scatter?.stats) : 'generating trees…'))
  const { scene, gl } = useThree()
  useEffect(() => {
    // for poking at it from the console, as on the three.js page
    Object.assign(window, { demo: { scene, camera, renderer: gl, env: demo, setTreeEnvironment, live } })
  }, [scene, camera, gl, demo, live])

  if (!demo) return null
  if (lineup) return <Lineup setView={setView} />
  return demo.world && <Forest demo={demo} world={demo.world} live={live} setView={setView} />
}

function Scene() {
  const sun = useControls('sandbox', {
    elevation: { value: SUN.elevation, min: 2, max: 85 },
    azimuth: { value: SUN.azimuth, min: 0, max: 360 }
  })
  // The overlook is only known once the scatter exists; until then the loader covers this provisional view.
  const [view, setView] = useState<ViewSpec>({ pos: [87, 40, 21], target: [6, 20, 102] })
  return (
    <>
      <DemoWorld {...worldOptions(lineup)} sunElevation={sun.elevation} sunAzimuth={sun.azimuth}>
        <Sandbox setView={setView} />
      </DemoWorld>
      <View position={view.pos} target={view.target} />
    </>
  )
}

mount(<Scene />, { fov: 50, near: 0.1, far: 350_000 })
