import * as THREE from 'three/webgpu'
import { classOf, createPanel, specOptions, type PanelPackage } from '../../shared/panel'
import { panels } from '../shared/world.panel'
import {
  VIEW_PRESETS,
  WEATHER_PRESETS,
  WorldShowcase,
  parseSeed,
  parseViewPreset,
  parseWeatherPreset,
  type ViewPreset,
  type WeatherPreset
} from '../shared/world-scene'
import { applyCleanChromeFromSearch } from '../../shared/demo-shot'
import { getDemoLoader, yieldToMain, yieldToPaint } from '../../shared/loading'
import { detectWebGPU } from '../../shared/demo-world-config'

// The combined world showcase in three.js; the scene, views, weather and HUD are in ../shared/world-scene.ts (shared
// with world-r3f.tsx).
applyCleanChromeFromSearch()

const params = new URLSearchParams(location.search)
const embed = params.has('embed')
const hudEl = document.getElementById('hud')
const viewsEl = document.getElementById('views')
const controlsBarEl = document.getElementById('controls-bar')

const initialSeed = parseSeed(params.get('seed'))
const initialView = parseViewPreset(params.get('view') ?? params.get('preset'))
const initialWeather = parseWeatherPreset(params.get('weather'))

// Reversed float depth keeps orbital precision without logarithmic depth's per-fragment depth writes, which
// disable early-Z for every material and shadow pass (1.6-3x the GPU time on the gallery and forest views, common 79).
const demoLoader = getDemoLoader()
const rendererTask = demoLoader.task('renderer', 12, 'Initializing WebGPU renderer…')

const webgpu = await detectWebGPU(params)
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  alpha: false,
  reversedDepthBuffer: webgpu,
  forceWebGL: !webgpu
})
renderer.toneMapping = THREE.AgXToneMapping
renderer.toneMappingExposure = 1.0
renderer.shadowMap.enabled = true
document.body.appendChild(renderer.domElement)
await renderer.init().catch((err) => {
  demoLoader.fail(err)
  throw err
})
const pixelBudgetDpr = Math.max(1, Math.min(1.5, Math.sqrt(2_200_000 / Math.max(1, innerWidth * innerHeight))))
renderer.setPixelRatio(Math.min(devicePixelRatio, embed ? 1 : pixelBudgetDpr))
renderer.setSize(innerWidth, innerHeight)
const isWebGPU = Boolean((renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend)
demoLoader.task(
  initialView === 'orbit' ? 'orbit' : 'surface',
  88,
  initialView === 'orbit' ? 'Baking planetary globe & atmosphere…' : 'Generating temperate region & terrain…'
)
rendererTask.done('Renderer ready')
await yieldToMain()

const showcase = new WorldShowcase(
  {
    renderer,
    isWebGPU,
    impostors: params.get('impostors') !== '0',
    initialView,
    setHud: (text) => {
      if (hudEl) hudEl.textContent = text
    }
  },
  {
    seed: initialSeed,
    weather: initialWeather,
    voxel: params.has('voxel') ? Number(params.get('voxel')) : 0,
    voxelSize: params.has('voxelSize') ? Number(params.get('voxelSize')) : 1,
    embed
  }
)
await showcase.init()
const ui = showcase.ui

const viewButtons = viewsEl ? Array.from(viewsEl.querySelectorAll<HTMLButtonElement>('button[data-view]')) : []
const syncViewButtons = () => {
  for (const btn of viewButtons) {
    const on = btn.dataset.view === showcase.activeView
    btn.classList.toggle('active', on)
    btn.setAttribute('aria-pressed', String(on))
  }
}
for (const btn of viewButtons) {
  btn.addEventListener('click', () => {
    const target = btn.dataset.view as ViewPreset | undefined
    if (target) void showcase.setView(target)
  })
}
syncViewButtons()

// GUI panel covering showcase controls and live package options. What each class skips, and why, is in
// world.panel.ts (checked by `npm run check:options`).
const panelPackages: PanelPackage[] = []
for (const t of showcase.panelTargets()) {
  let pkg = panelPackages.find((p) => p.name === t.pkg)
  if (!pkg) panelPackages.push((pkg = { name: t.pkg, classes: [] }))
  pkg.classes.push(classOf(t.name, t.instance, t.options, specOptions(panels[t.pkg][t.name])))
}

const gui = createPanel(panelPackages, { title: 'threejs-worldgen' })
const showcaseFolder = gui.addFolder('showcase')
showcaseFolder
  .add(ui, 'view', [...VIEW_PRESETS])
  .name('view preset')
  .onChange((v: ViewPreset) => void showcase.setView(v))
showcaseFolder
  .add(ui, 'weather', [...WEATHER_PRESETS])
  .name('weather preset')
  .onChange((w: WeatherPreset) => showcase.setWeather(w))
showcaseFolder
  .add(ui, 'timeOfDay', 0, 24, 0.05)
  .name('time of day')
  .onChange((h: number) => showcase.setTimeOfDay(h))
showcaseFolder.add(ui, 'timeScale', 0, 3600, 1).name('orbit weather speed')
showcaseFolder.add(ui, 'paused')
showcaseFolder
  .add(ui, 'sunLongitude', -180, 180, 1)
  .name('orbit sun lon')
  .onChange(() => showcase.updateOrbitSun())
showcaseFolder
  .add(ui, 'sunTilt', -20, 60, 1)
  .name('orbit sun tilt')
  .onChange(() => showcase.updateOrbitSun())
showcaseFolder
  .add(ui, 'seed')
  .name('seed (enter)')
  .onFinishChange((raw: string) => void showcase.rebuildForSeed(parseSeed(raw)))
showcaseFolder
  .add(ui, 'voxel', 0, 1, 0.01)
  .name('voxel (all)')
  .onChange(() => showcase.applyVoxel())
showcaseFolder
  .add(ui, 'voxelSize', 0.25, 8, 0.25)
  .name('voxel size (all)')
  .onChange(() => showcase.applyVoxel())
showcase.applyVoxel()

showcase.onChange = () => {
  syncViewButtons()
  for (const c of gui.controllersRecursive()) c.updateDisplay()
}

addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
  if (e.key === '1') void showcase.setView('coastal')
  else if (e.key === '2') void showcase.setView('forest')
  else if (e.key === '3') void showcase.setView('river')
  else if (e.key === '4') void showcase.setView('orbit')
  else if (e.key.toLowerCase() === 'w') showcase.cycleWeather()
})

addEventListener('resize', () => {
  showcase.setAspect(innerWidth / innerHeight)
  renderer.setSize(innerWidth, innerHeight)
})

if (embed) {
  gui.hide()
  if (hudEl) hudEl.style.display = 'none'
  if (controlsBarEl) controlsBarEl.style.display = 'none'
}

addEventListener('beforeunload', () => showcase.dispose())
showcase.expose()

// Frames drawn since the loader last showed: it closes once two frames are drawn and every loading task is done.
let dismissFrame = 0
const loop = () => {
  if (!demoLoader.visible) dismissFrame = 0
  const rt = showcase.update()
  if (!rt) return
  if (demoLoader.visible && !demoLoader.failed) {
    if (dismissFrame === 0) demoLoader.set(0.98, 'Compiling WebGPU shaders…')
    dismissFrame++
  }
  renderer.render(rt.scene, rt.camera)
  if (demoLoader.visible && !demoLoader.failed && dismissFrame >= 2 && !demoLoader.hasPendingTasks()) {
    demoLoader.done()
  }
  showcase.afterRender()
}

if (demoLoader.visible && !demoLoader.failed) {
  demoLoader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}
renderer.setAnimationLoop(loop)
