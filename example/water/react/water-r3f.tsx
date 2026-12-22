import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { button, levaStore, useControls } from 'leva'
import {
  DEFAULT_OCEAN,
  DEFAULT_RIVERS,
  Lakes,
  Ocean,
  Rivers,
  WaterPrepass,
  riverModifiers,
  type HydrologyResult,
  type LakesImpl,
  type OceanImpl,
  type RiversImpl
} from 'threejs-water/react'
import { mount, useHud, useSpec } from '../../shared/r3f-shared'
import { getDemoLoader, warmRiversAsync } from '../../shared/loading'
import { panels } from '../shared/water.panel'
import {
  PRESET_NAMES,
  PrepassMeter,
  applyEnvironmentPreset,
  boatSurfaceY,
  coastFrame,
  computeWaterHydrology,
  createBoat,
  createCoastFlora,
  createWaterControls,
  createWaterEnvironment,
  createWaterWorld,
  currentOrigin,
  describe,
  lakeMooring,
  lakesStart,
  locateCoast,
  lookAtView,
  mooring,
  oceanStart,
  presetWater,
  readWaterParams,
  rideWaves,
  riversStart,
  settleTerrain,
  sunDirection,
  updateWaterEnvironment,
  wetShores,
  type CoastFlora,
  type PresetName,
  type WaterControls,
  type WaterEnvironment
} from '../shared/water-scene'

// threejs-water in React Three Fiber: the sandbox of water.ts with <Ocean>, <Rivers> and <Lakes>. A spherical
// earthLike globe zoomed on a coastal river mouth (WeatherAtmosphere, WeatherClouds, baked planet bathymetry), or
// `?surface=plane` for a flat coastal mouth under threejs-sky with bounded hydrology. The scene, weather presets and
// HUD are shared with water.ts (water-scene.ts); every setting of the ocean, rivers and lakes is a control, from the
// same panel manifest (water.panel.ts).
const { planet, urlView, initialPreset } = readWaterParams(new URLSearchParams(location.search))
if (planet) document.body.style.background = '#010207'
const world = createWaterWorld(planet)
const coast = coastFrame(world, planet)
const site = planet ? locateCoast(world) : null
const sunDir = sunDirection(world, planet, site, urlView)

const spec = panels['threejs-water']
const start = oceanStart(planet)
const OCEAN = {
  ...spec.Ocean,
  target: { ...structuredClone(DEFAULT_OCEAN), waves: { ...structuredClone(DEFAULT_OCEAN.waves), ...start.waves } }
}
const RIVERS = { ...spec.Rivers, target: { ...structuredClone(DEFAULT_RIVERS), ...riversStart(planet) } }
const LAKES = { ...spec.Lakes, target: lakesStart() }

const loader = getDemoLoader()
const skyTask = loader.task('sky', 35, 'Waiting for terrain setup…')
const waterTask = loader.task('water', 30, 'Preparing ocean & rivers…')
const floraTask = loader.task('flora', 20, 'Preparing shoreline flora…')

/** Writes a preset's settings into a leva folder (keys are `/`-joined paths inside nested folders, as useSpec makes them). */
function setLeva(root: string, values: object, path: string[] = []) {
  const data = levaStore.getData()
  for (const [name, value] of Object.entries(values)) {
    const p = [...path, name]
    if (value && typeof value === 'object') setLeva(root, value, p)
    else {
      const key = [root, ...p.slice(0, -1), p.join('/')].join('.')
      if (key in data) levaStore.setValueAtPath(key, value, false)
    }
  }
}

function WaterSandbox() {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera
  const set = useThree((s) => s.set)
  const renderer = gl as unknown as THREE.WebGPURenderer

  const ocean = useSpec('Ocean', OCEAN)
  const rivers = useSpec('Rivers', RIVERS)
  const lakes = useSpec('Lakes', LAKES)
  const runHydrology = useRef(() => {})
  const ui = useControls('sandbox', {
    preset: { value: initialPreset, options: PRESET_NAMES, label: 'weather preset' },
    ...(planet
      ? { view: { value: urlView === 'orbit' ? 'orbit' : 'coast', options: ['orbit', 'coast'], label: 'camera view' } }
      : {}),
    prepass: { value: true, label: 'depth/normal prepass' },
    measure: { value: false, label: 'measure prepass cost' },
    ...(planet ? {} : { 'bounded hydrology (carve rivers, lakes)': button(() => runHydrology.current()) })
  }) as { preset: PresetName; view?: string; prepass: boolean; measure: boolean }

  // SurfaceControls on the planet, OrbitControls on the flat coast: the default controls (for the demo shot).
  const [controls, setControls] = useState<WaterControls | null>(null)
  useEffect(() => {
    const c = createWaterControls(camera, gl.domElement, world, coast, site, urlView, initialPreset)
    setControls(c)
    set({ controls: (c.surfaceControls ?? c.orbitControls) as unknown as THREE.EventDispatcher })
    return () => {
      c.surfaceControls?.dispose()
      c.orbitControls?.dispose()
      set({ controls: null })
      setControls(null)
    }
  }, [camera, gl])

  // Terrain, sky or atmosphere, clouds, weather and lights.
  const [env, setEnv] = useState<WaterEnvironment | null>(null)
  const [environment, setEnvironment] = useState<THREE.Texture | null>(null)
  useEffect(() => {
    if (!controls) return
    let cancelled = false
    let owned: WaterEnvironment | null = null
    void createWaterEnvironment({
      renderer,
      scene,
      camera,
      world,
      planet,
      coast,
      origin: currentOrigin(controls, coast),
      sunDir,
      initialPreset,
      follow: controls.orbitControls?.target,
      onProgress: (f, d) => skyTask.update(f, d)
    }).then((e) => {
      if (cancelled) return e.dispose()
      owned = e
      skyTask.done(planet ? 'Sky & planet textures ready' : 'Sky & clouds ready')
      setEnv(e)
      setEnvironment(e.environment)
    })
    return () => {
      cancelled = true
      owned?.dispose()
      setEnv(null)
    }
  }, [controls])

  const prepass = useMemo(() => new WaterPrepass({ camera, resolutionScale: 0.5 }), [camera])
  useEffect(() => () => prepass.dispose(), [prepass])

  const [oceanImpl, setOceanImpl] = useState<OceanImpl | null>(null)
  const [riversImpl, setRiversImpl] = useState<RiversImpl | null>(null)
  const [lakesImpl, setLakesImpl] = useState<LakesImpl | null>(null)
  useEffect(() => {
    if (!riversImpl) return
    void warmRiversAsync(riversImpl, 600, (f, d) => waterTask.update(0.6 + f * 0.4, d)).then(() =>
      waterTask.done('Ocean & rivers ready')
    )
  }, [riversImpl])

  const boat = useMemo(createBoat, [])
  const moor = useMemo(() => mooring(world, coast, site, boat), [boat])
  const lakeLevel = useRef<number | null>(null)

  // Coastal flora and grass, once the sun exists.
  const [flora, setFlora] = useState<CoastFlora | null>(null)
  useEffect(() => {
    if (!env || !controls) return
    let cancelled = false
    let owned: CoastFlora | null = null
    void createCoastFlora({
      world,
      planet,
      coast,
      site,
      boat,
      camera,
      scene,
      renderer,
      sun: env.sun,
      origin: currentOrigin(controls, coast),
      onProgress: (f, d) => floraTask.update(f, d)
    }).then((f) => {
      if (cancelled) return f.dispose()
      owned = f
      floraTask.done('Water scene ready')
      setFlora(f)
    })
    return () => {
      cancelled = true
      owned?.dispose()
      setFlora(null)
    }
  }, [env])

  // Weather presets: the water settings go through leva (so its controls show them), the rest straight to the scene.
  const appliedPreset = useRef<PresetName>('breeze')
  useEffect(() => {
    if (!env || ui.preset === appliedPreset.current) return
    appliedPreset.current = ui.preset
    const water = presetWater(ui.preset, planet)
    setLeva('Ocean', water.ocean)
    setLeva('Rivers', water.rivers)
    setLeva('Lakes', water.lakes)
    applyEnvironmentPreset(env, ui.preset, renderer)
    if (controls?.surfaceControls && site && ui.view === 'coast') {
      lookAtView(controls.surfaceControls, world, site, 'coast', ui.preset)
      controls.surfaceControls.update()
    }
  }, [env, ui.preset])

  const shownView = useRef(ui.view)
  useEffect(() => {
    if (!controls?.surfaceControls || !site || !ui.view || ui.view === shownView.current) return
    shownView.current = ui.view
    lookAtView(controls.surfaceControls, world, site, ui.view, ui.preset)
  }, [controls, ui.view])

  const meter = useMemo(() => new PrepassMeter(), [])
  useEffect(() => meter.reset(), [ui.measure])

  const [hydrology, setHydrology] = useState<HydrologyResult | null>(null)
  runHydrology.current = async () => {
    if (!env || !controls) return
    const hud = document.getElementById('hud')
    if (hud) hud.textContent = 'running hydrology…'
    world.set({ rivers: { enabled: false } })
    if (riversImpl) riversImpl.object.visible = false
    const hydrology = computeWaterHydrology(world, coast)
    flora?.setHydrology(hydrology)
    if (env.lakeShoreField) wetShores(env.lakeShoreField, hydrology, currentOrigin(controls, coast))
    world.addModifier(...riverModifiers(hydrology, coast.frame))
    lakeLevel.current = null
    const moorAt = lakeMooring(hydrology, coast, camera)
    if (moorAt) {
      lakeLevel.current = moorAt.level
      boat.position.set(moorAt.position.x, moorAt.level + 0.16, moorAt.position.z)
    }
    setHydrology(hydrology)
    // Await full worker terrain rebuild so no popped chunks or underwater trees remain.
    await settleTerrain(env.terrain)
    flora?.regrow()
  }

  useEffect(() => {
    Object.assign(window, {
      world,
      terrain: env?.terrain,
      ocean: oceanImpl,
      rivers: riversImpl,
      lakes: lakesImpl,
      scene,
      camera,
      renderer,
      controls: controls?.surfaceControls ?? controls?.orbitControls,
      prepass,
      boat,
      sky: env?.sky,
      weather: env?.weather,
      clouds: env?.clouds,
      atmosphere: env?.atmosphere,
      setPreset: (name: PresetName) => levaStore.setValueAtPath('sandbox.preset', name, false),
      runHydrology: planet ? undefined : () => runHydrology.current()
    })
  }, [env, oceanImpl, riversImpl, lakesImpl, controls])

  // Before the water components' own useFrame: controls, floating origin, environment, boat and the prepass.
  const weatherTime = useRef(0)
  useFrame(() => {
    if (!controls || !env) return
    const { surfaceControls, orbitControls } = controls
    const dt = meter.begin(performance.now())
    weatherTime.current += Math.min(0.1, dt / 1000) * 35
    if (surfaceControls) surfaceControls.update()
    else orbitControls?.update()

    const origin = currentOrigin(controls, coast)
    env.terrain.setOrigin(origin)
    oceanImpl?.setOrigin(origin)
    riversImpl?.setOrigin(origin)
    lakesImpl?.setOrigin(origin)
    const nearCoast = !planet || (surfaceControls?.distance ?? 0) < 3500
    flora?.update(origin, nearCoast)

    let oceanOpacity = 1
    const alt = surfaceControls ? surfaceControls.altitude : (oceanImpl?.stats.altitude ?? 0)
    updateWaterEnvironment(env, {
      origin,
      world,
      dt,
      weatherTime: weatherTime.current,
      preset: ui.preset,
      altitude: alt
    })
    if (planet) {
      oceanOpacity = 1 - THREE.MathUtils.smoothstep(alt, 10_000, 20_000)
      if (oceanImpl) {
        oceanImpl.uniforms.opacity.value = oceanOpacity
        oceanImpl.object.visible = oceanOpacity > 0.005
        rideWaves(boat, oceanImpl, moor, origin, surfaceControls?.distance ?? 0)
      }
      if (riversImpl) riversImpl.object.visible = (surfaceControls?.distance ?? 0) < 8000
    } else if (env.sky) {
      if (scene.environment && scene.environment !== environment) setEnvironment(scene.environment)
      if (oceanImpl) boat.position.y = boatSurfaceY(oceanImpl, boat, coast, lakeLevel.current) + 0.18
    }

    const runPass =
      ui.prepass &&
      (!ui.measure || meter.run) &&
      (!planet || oceanOpacity > 0.005 || (surfaceControls?.distance ?? 0) < 3500)
    const beforePrepass = performance.now()
    if (runPass) prepass.update(renderer, scene)
    meter.prepass(performance.now() - beforePrepass)
    meter.end(dt, ui.prepass, ui.measure)
  }, -1)

  useHud(() =>
    controls && env && oceanImpl && riversImpl
      ? describe({
          ocean: oceanImpl,
          rivers: riversImpl,
          terrain: env.terrain,
          lakes: lakesImpl,
          preset: ui.preset,
          world,
          coast,
          controls,
          meter,
          prepass: ui.prepass,
          measure: ui.measure
        })
      : 'building terrain and sky…'
  )

  if (!env || !controls) return null
  const origin = currentOrigin(controls, coast)
  const shared = { sun: env.sun, environment, origin, prepass: ui.prepass ? prepass : null }
  return (
    <>
      <Ocean ref={setOceanImpl} world={world} {...shared} {...ocean} />
      <Rivers ref={setRiversImpl} world={world} {...shared} {...rivers} />
      {hydrology && <Lakes ref={setLakesImpl} hydrology={hydrology} frame={coast.frame} {...shared} {...lakes} />}
      <primitive object={boat} />
    </>
  )
}

mount(
  <WaterSandbox />,
  { fov: planet ? 52 : 55, near: 0.1, far: planet ? 3e6 : 60_000 },
  { toneMapping: THREE.AgXToneMapping, toneMappingExposure: planet ? 1.0 : 0.9 }
)
