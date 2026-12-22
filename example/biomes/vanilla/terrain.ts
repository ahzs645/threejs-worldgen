import * as THREE from 'three/webgpu'
import { World, WorldTerrain, SurfaceControls, type WorldInput } from 'threejs-biomes'
import { setTreeEnvironment } from 'threejs-trees'
import { patch } from '../../shared/options-gui'
import { classOf, createPanel } from '../../shared/panel'
import { applyCleanChromeFromSearch, installDemoShot } from '../../shared/demo-shot'
import { createShaderWarmupDismiss, getDemoLoader, yieldToMain, yieldToPaint } from '../../shared/loading'
import { detectWebGPU } from '../../shared/demo-world-config'
import { worldWorkers } from '../../shared/world-workers'
import {
  MAP_MODES,
  PANEL,
  TERRAIN_INPUT,
  VIEWS,
  applyInitialView,
  createBiomesScene,
  createSky,
  createUi,
  jumpView,
  readParams
} from '../shared/terrain-scene'

// threejs-biomes sandbox: every World and terrain option live, flat world or planet, ant to orbit.
// `?embed`: chrome-less live hero mode for the landing page (no UI, slow deterministic orbit, play/pause via postMessage).
// `?surface=plane|sphere`, `?distance=<m>`, `?lat=<deg>`, `?lon=<deg>`, `?sun=<deg>`, `?azimuth=<rad>`,
// `?elevation=<rad>` set initial framing. The scene itself is in ../shared/terrain-scene.ts.
const params = new URLSearchParams(location.search)
applyCleanChromeFromSearch()
const p = readParams(location.search)
const { embed, planet } = p
const demoLoader = getDemoLoader()
const initTask = demoLoader.task('init', 15, 'Initializing WebGPU renderer…')
const tasks = {
  maps: planet ? demoLoader.task('maps', 45, 'Waiting to bake planet textures…') : null,
  water: demoLoader.task('water', 15, 'Waiting to build ocean & rivers…'),
  flora: demoLoader.task('flora', 25, 'Preparing biome flora…')
}

const hasWebGPU = await detectWebGPU(params)
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  alpha: false,
  reversedDepthBuffer: hasWebGPU,
  forceWebGL: params.has('webgl') || !hasWebGPU
})
const loaderDismiss = createShaderWarmupDismiss(demoLoader, renderer, 4)
renderer.toneMapping = THREE.AgXToneMapping
renderer.toneMappingExposure = 1.05
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap
document.body.appendChild(renderer.domElement)
await renderer.init().catch((err) => {
  demoLoader.fail(err)
  throw err
})
// Size after init, so the first presented frame is already at the final resolution.
renderer.setPixelRatio(Math.min(devicePixelRatio, embed ? 1 : 1.5))
renderer.setSize(innerWidth, innerHeight)
initTask.update(0.7, 'Building biome world…')
await yieldToMain()

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(embed ? 48 : 52, innerWidth / innerHeight, 0.1, 1e7)
const world = new World(p.worldInput)

const controls = new SurfaceControls(camera, renderer.domElement, world, {
  distance: p.initialDistance,
  minElevation: 0.05
})

const sky = await createSky({ world, scene, camera, params: p, tasks })
const { sunState, updateSunDir, clouds, atmosphere, weather } = sky
initTask.done('World ready')
await yieldToMain()

applyInitialView(world, controls, sky, p)

// Create streaming terrain after initial view selection so coast/aerial URLs stream the target bay immediately.
const terrain = await WorldTerrain.create({
  world,
  camera,
  scene,
  pool: worldWorkers(),
  origin: controls.origin,
  ...TERRAIN_INPUT
})

const ui = createUi(p)
const biomes = await createBiomesScene({
  renderer,
  scene,
  camera,
  controls,
  world,
  terrain,
  sky,
  params: p,
  ui,
  tasks
})
const { ocean, rivers, prepass } = biomes
addEventListener('beforeunload', () => biomes.dispose())

Object.assign(window, {
  world,
  terrain,
  controls,
  renderer,
  camera,
  scene,
  ocean,
  rivers,
  prepass,
  clouds,
  atmosphere,
  weather
})
installDemoShot({ camera, controls, scene, renderer })

// UI.
const hud = document.getElementById('hud')!
const mapCanvas = document.getElementById('map') as HTMLCanvasElement
const mapCtx = mapCanvas.getContext('2d')!

let pending: ReturnType<typeof setTimeout> | undefined
const worldOptions = structuredClone(world.options) as Record<string, any>
const terrainOptions = structuredClone(terrain.options) as Record<string, any>
delete terrainOptions.origin

const gui = createPanel([
  {
    name: 'threejs-biomes',
    classes: [
      {
        name: 'World',
        target: worldOptions,
        onChange: (path, value) => {
          clearTimeout(pending)
          pending = setTimeout(() => {
            world.set(patch(path, value) as WorldInput)
            biomes.worldChanged()
          }, 180)
        },
        ...PANEL.World
      },
      {
        name: 'WorldTerrain',
        target: terrainOptions,
        onChange: (path, value) => {
          terrain.set(patch(path, value))
          // The trees and rocks on this terrain take the same voxel style.
          if (path[1] === 'voxel' || path[1] === 'voxelSize') setTreeEnvironment({ [path[1]]: value })
        },
        ...PANEL.WorldTerrain
      },
      classOf('SurfaceControls', controls, controls.options, PANEL.SurfaceControls),
      ...(clouds ? [classOf('WeatherClouds', clouds, clouds.options, PANEL.WeatherClouds)] : []),
      classOf('WeatherAtmosphere', atmosphere, atmosphere.options, PANEL.WeatherAtmosphere)
    ]
  }
])
const sandbox = gui.addFolder('sandbox')
sandbox
  .add(ui, 'surface', ['plane', 'sphere'])
  .name('surface (reloads)')
  .onChange((v: string) => {
    location.search = `?surface=${v === 'sphere' ? 'sphere' : 'plane'}`
  })
if (planet)
  sandbox.add(ui, 'view', VIEWS).onChange((name: string) => {
    jumpView(name, world, controls, sky, p)
    for (const c of gui.controllersRecursive()) c.updateDisplay()
  })
sandbox.add(sunState, 'azimuth', 0, 360, 1).name('sun longitude').onChange(updateSunDir)
sandbox.add(sunState, 'elevation', -20, 60, 1).name('sun tilt').onChange(updateSunDir)
sandbox.add(ui, 'map', MAP_MODES).onChange(() => biomes.invalidateMap())
sandbox.add(ui, 'mapSize', 2000, 200_000, 1000).onChange(() => biomes.invalidateMap())
sandbox.add(ui, 'fog')

addEventListener('keydown', (e) => {
  if (e.key === 'm') {
    ui.map = MAP_MODES[(MAP_MODES.indexOf(ui.map) + 1) % MAP_MODES.length]
    biomes.invalidateMap()
    gui.controllersRecursive().forEach((c) => c.updateDisplay())
  }
})

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})

const helpEl = document.getElementById('help')
const isWebGPU = Boolean((renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend)
if (embed) {
  gui.hide()
  hud.style.display = 'none'
  mapCanvas.style.display = 'none'
  if (helpEl) helpEl.style.display = 'none'
  controls.dispose()
}

let lastTick = performance.now()
let readySent = false
let playing = true

const loop = () => {
  const now = performance.now()
  const dt = Math.min(0.1, Math.max(0, (now - lastTick) / 1000))
  lastTick = now
  biomes.update(dt)
  loaderDismiss.beforeRender()
  renderer.render(scene, camera)
  loaderDismiss.afterRender()

  if (embed) {
    if (!readySent && terrain.stats.visible > 0) {
      readySent = true
      parent.postMessage('threejs-biomes:ready', '*')
    }
    return
  }

  hud.textContent = biomes.describe()
  biomes.drawMap(mapCtx)
}

const syncRunning = () => {
  if (embed && !isWebGPU && !params.has('webgl')) {
    renderer.setAnimationLoop(null)
    return
  }
  if (playing && (!embed || !document.hidden)) {
    lastTick = performance.now()
    renderer.setAnimationLoop(loop)
  } else {
    renderer.setAnimationLoop(null)
  }
}

await biomes.warm()
if (demoLoader.visible && !demoLoader.failed) {
  demoLoader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}
syncRunning()
if (!playing || (embed && !isWebGPU && !params.has('webgl')) || (embed && document.hidden)) {
  demoLoader.done()
}

if (embed) {
  addEventListener('message', (e) => {
    if (e.data === 'threejs-biomes:pause') {
      playing = false
      syncRunning()
    }
    if (e.data === 'threejs-biomes:play') {
      playing = true
      syncRunning()
    }
  })
  document.addEventListener('visibilitychange', syncRunning)
}
