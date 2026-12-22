import * as THREE from 'three/webgpu'
import { DEFAULT_OCEAN, DEFAULT_RIVERS, Lakes, Ocean, Rivers, WaterPrepass, riverModifiers } from 'threejs-water'
import { classOf, createPanel, specOptions } from '../../shared/panel'
import { applyCleanChromeFromSearch, installDemoShot } from '../../shared/demo-shot'
import { createShaderWarmupDismiss, getDemoLoader, warmRiversAsync, yieldToMain } from '../../shared/loading'
import { detectWebGPU } from '../../shared/demo-world-config'
import { panels } from '../shared/water.panel'
import {
  PRESET_NAMES,
  applyEnvironmentPreset,
  boatSurfaceY,
  coastFrame,
  computeWaterHydrology,
  createBoat,
  createCoastFlora,
  createWaterControls,
  createWaterEnvironment,
  createWaterWorld,
  currentOrigin as originOf,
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
  PrepassMeter,
  type PresetName
} from '../shared/water-scene'

// Sandbox for threejs-water: spherical earthLike globe (default, zoomed on a coastal river mouth with
// WeatherAtmosphere + WeatherClouds + baked planet bathymetry) or `?surface=plane` (flat coastal mouth). The scene,
// presets and HUD are shared with water-r3f.tsx (water-scene.ts).
const params = new URLSearchParams(location.search)
applyCleanChromeFromSearch()
const { planet, urlView, initialPreset } = readWaterParams(params)
const hud = document.getElementById('hud') as HTMLElement
if (planet) document.body.style.background = '#010207'
const demoLoader = getDemoLoader()
const initTask = demoLoader.task('init', 15, 'Initializing WebGPU renderer…')
const skyTask = demoLoader.task('sky', 35, 'Waiting for terrain setup…')
const waterTask = demoLoader.task('water', 30, 'Preparing ocean & rivers…')
const floraTask = demoLoader.task('flora', 20, 'Preparing shoreline flora…')

const webgpu = await detectWebGPU(params)
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  alpha: false,
  reversedDepthBuffer: planet && webgpu,
  logarithmicDepthBuffer: planet && !webgpu,
  forceWebGL: params.has('webgl') || !webgpu
})
const loaderDismiss = createShaderWarmupDismiss(demoLoader, renderer, 4)
renderer.toneMapping = THREE.AgXToneMapping
renderer.toneMappingExposure = planet ? 1.0 : 0.9
document.body.appendChild(renderer.domElement)
await renderer.init().catch((err) => {
  demoLoader.fail(err)
  throw err
})
// Size after init, so the first presented frame is already at the final resolution.
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
renderer.setSize(innerWidth, innerHeight)
initTask.done('WebGPU renderer ready')
await yieldToMain()

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(planet ? 52 : 55, innerWidth / innerHeight, 0.1, planet ? 3e6 : 60_000)

const world = createWaterWorld(planet)
const coast = coastFrame(world, planet)
const { frame } = coast
const coastSite = planet ? locateCoast(world) : null
const sunDir = sunDirection(world, planet, coastSite, urlView)
const controls = createWaterControls(camera, renderer.domElement, world, coast, coastSite, urlView, initialPreset)
const { surfaceControls, orbitControls } = controls
const currentOrigin = () => originOf(controls, coast)

hud.textContent = 'building terrain and sky…'
const env = await createWaterEnvironment({
  renderer,
  scene,
  camera,
  world,
  planet,
  coast,
  origin: currentOrigin(),
  sunDir,
  initialPreset,
  follow: orbitControls?.target,
  onProgress: (f, d) => skyTask.update(f, d)
})
const { terrain, sky, sun, weather, clouds, atmosphere } = env
addEventListener('beforeunload', () => env.dispose())
skyTask.done(planet ? 'Sky & planet textures ready' : 'Sky & clouds ready')
await yieldToMain()

// Scene readback for the water: depth, view-space normals and colour in one frame.
let activeEnv: THREE.Texture | null = env.environment
const prepass = new WaterPrepass({ camera, resolutionScale: 0.5 })
const ocean = await Ocean.create({
  camera,
  scene,
  renderer,
  world,
  sun,
  origin: currentOrigin(),
  environment: activeEnv,
  prepass,
  ...oceanStart(planet)
})
const rivers = await Rivers.create({
  camera,
  scene,
  renderer,
  world,
  sun,
  origin: currentOrigin(),
  environment: activeEnv,
  prepass,
  ...riversStart(planet),
  onProgress: (f, d) => waterTask.update(0.2 + f * 0.4, d)
})
await warmRiversAsync(rivers, 600, (f, d) => waterTask.update(0.6 + f * 0.4, d))
waterTask.done('Ocean & rivers ready')
await yieldToMain()
let lakes: Lakes | null = null
let activeLakeLevel: number | null = null

const boat = createBoat()
const moor = mooring(world, coast, coastSite, boat)
if (!planet) boat.position.y = boatSurfaceY(ocean, boat, coast, activeLakeLevel) + 0.18
scene.add(boat)

const flora = await createCoastFlora({
  world,
  planet,
  coast,
  site: coastSite,
  boat,
  camera,
  scene,
  renderer,
  sun,
  origin: currentOrigin(),
  onProgress: (f, d) => floraTask.update(f, d)
})
addEventListener('beforeunload', () => flora.dispose())
floraTask.done('Water scene ready')

const ui = {
  preset: initialPreset,
  view: urlView === 'orbit' ? 'orbit' : 'coast',
  prepass: true,
  measure: false
}

const spec = panels['threejs-water']
const lakeOptions = lakesStart()
const setLakes = () =>
  lakes?.set({ ...structuredClone(lakeOptions), origin: currentOrigin(), sun, environment: activeEnv })

function applyPreset(name: PresetName) {
  ui.preset = name
  const water = presetWater(name, planet)
  ocean.set(water.ocean)
  rivers.set(water.rivers)
  const { waves, ...rest } = water.lakes
  Object.assign(lakeOptions.waves, waves)
  Object.assign(lakeOptions, rest)
  setLakes()
  applyEnvironmentPreset(env, name, renderer)
  if (surfaceControls && ui.view === 'coast' && coastSite) {
    lookAtView(surfaceControls, world, coastSite, 'coast', name)
    surfaceControls.update()
  }
  for (const c of gui.controllersRecursive()) c.updateDisplay()
}

// Panel: every JSON setting of the ocean, the rivers and the lakes on the shared panel (search, per-class
// reset, share-by-URL).
const gui = createPanel([
  {
    name: 'threejs-water',
    classes: [
      classOf('Ocean', ocean, structuredClone(DEFAULT_OCEAN), specOptions(spec.Ocean)),
      classOf('Rivers', rivers, structuredClone(DEFAULT_RIVERS), specOptions(spec.Rivers)),
      // The lakes have no instance until hydrology runs, so their target is the input the next `Lakes`
      // is built with; once it exists, each edit re-applies the whole target (keeping the demo's origin).
      { name: 'Lakes', target: lakeOptions, onChange: setLakes, ...specOptions(spec.Lakes) }
    ]
  }
])
const sandbox = gui.addFolder('sandbox')
sandbox.add(ui, 'preset', PRESET_NAMES).name('weather preset').onChange(applyPreset)
if (surfaceControls && coastSite) {
  sandbox
    .add(ui, 'view', ['orbit', 'coast'])
    .name('camera view')
    .onChange((v: string) => lookAtView(surfaceControls, world, coastSite, v, ui.preset))
}
sandbox
  .add(ui, 'prepass')
  .name('depth/normal prepass')
  .onChange((on: boolean) => {
    ocean.setPrepass(on ? prepass : null)
    rivers.setPrepass(on ? prepass : null)
    lakes?.setPrepass(on ? prepass : null)
  })
const meter = new PrepassMeter()
sandbox
  .add(ui, 'measure')
  .name('measure prepass cost')
  .onChange(() => meter.reset())
if (!planet) sandbox.add({ hydrology: runHydrology }, 'hydrology').name('bounded hydrology (carve rivers, lakes)')

if (initialPreset !== 'breeze') applyPreset(initialPreset)

Object.assign(window, {
  world,
  terrain,
  ocean,
  rivers,
  scene,
  camera,
  renderer,
  controls: surfaceControls ?? orbitControls,
  prepass,
  boat,
  sky,
  weather,
  clouds,
  atmosphere,
  setPreset: applyPreset,
  runHydrology: planet ? undefined : runHydrology
})
installDemoShot({
  camera,
  controls: surfaceControls ?? orbitControls,
  scene,
  renderer,
  extras: { setPreset: applyPreset, runHydrology: planet ? undefined : runHydrology }
})

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})

let weatherTime = 0

renderer.setAnimationLoop(() => {
  const dt = meter.begin(performance.now())
  weatherTime += Math.min(0.1, dt / 1000) * 35

  if (surfaceControls) {
    surfaceControls.update()
  } else {
    orbitControls?.update()
  }

  const origin = currentOrigin()
  terrain.setOrigin(origin)
  ocean.setOrigin(origin)
  rivers.setOrigin(origin)
  lakes?.setOrigin(origin)
  const nearCoast = !planet || (surfaceControls?.distance ?? 0) < 3500
  flora.update(origin, nearCoast)

  let oceanOpacity = 1
  const alt = surfaceControls ? surfaceControls.altitude : ocean.stats.altitude
  updateWaterEnvironment(env, { origin, world, dt, weatherTime, preset: ui.preset, altitude: alt })
  if (planet) {
    oceanOpacity = 1 - THREE.MathUtils.smoothstep(alt, 10_000, 20_000)
    ocean.uniforms.opacity.value = oceanOpacity
    ocean.object.visible = oceanOpacity > 0.005
    rivers.object.visible = (surfaceControls?.distance ?? 0) < 8000
    rideWaves(boat, ocean, moor, origin, surfaceControls?.distance ?? 0)
  } else if (sky) {
    if (scene.environment && scene.environment !== activeEnv) {
      activeEnv = scene.environment
      ocean.set({ environment: activeEnv })
      rivers.set({ environment: activeEnv })
      lakes?.set({ environment: activeEnv })
    }
    boat.position.y = boatSurfaceY(ocean, boat, coast, activeLakeLevel) + 0.18
  }

  const runPass =
    !!ui.prepass &&
    (!ui.measure || meter.run) &&
    (!planet || oceanOpacity > 0.005 || (surfaceControls?.distance ?? 0) < 3500)
  const beforePrepass = performance.now()
  if (runPass) prepass.update(renderer, scene)
  meter.prepass(performance.now() - beforePrepass)
  loaderDismiss.beforeRender()
  renderer.render(scene, camera)
  loaderDismiss.afterRender()

  meter.end(dt, ui.prepass, ui.measure)
  hud.textContent = describe({
    ocean,
    rivers,
    terrain,
    lakes,
    preset: ui.preset,
    world,
    coast,
    controls,
    meter,
    prepass: ui.prepass,
    measure: ui.measure
  })
})

/** Turns the noise rivers off, runs drainage on the patch, carves the rivers/lakes, rebuilds terrain & flora, and moors cleanly. */
async function runHydrology(): Promise<void> {
  hud.textContent = 'running hydrology…'
  world.set({ rivers: { enabled: false } })
  rivers.object.visible = false
  const hydrology = computeWaterHydrology(world, coast)
  flora.setHydrology(hydrology)
  if (env.lakeShoreField) wetShores(env.lakeShoreField, hydrology, currentOrigin())
  world.addModifier(...riverModifiers(hydrology, frame))
  lakes?.dispose()
  lakes = new Lakes({
    ...structuredClone(lakeOptions),
    hydrology,
    frame,
    camera,
    scene,
    sun,
    origin: currentOrigin(),
    environment: activeEnv,
    prepass: ui.prepass ? prepass : null
  })
  activeLakeLevel = null
  const moorAt = lakeMooring(hydrology, coast, camera)
  if (moorAt) {
    activeLakeLevel = moorAt.level
    boat.position.set(moorAt.position.x, activeLakeLevel + 0.16, moorAt.position.z)
  }
  Object.assign(window, { lakes })

  // Await full worker terrain rebuild before returning so no popped chunks or underwater trees remain.
  await settleTerrain(terrain)
  flora.regrow()
  floraTask.done('Water scene ready')
}
