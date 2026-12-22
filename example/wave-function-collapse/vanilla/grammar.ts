import * as THREE from 'three/webgpu'
import {
  applyCleanChromeFromSearch,
  createDemoWorld,
  createShaderWarmupDismiss,
  getDemoLoader,
  installDemoShot,
  yieldToMain,
  yieldToPaint
} from '../../shared/shared'
import {
  WFC_AMBIENT_GRASS,
  WFC_PAD_OFFSET,
  WFC_TERRAIN_CONFIG,
  WFC_TREES_CONFIG,
  trimWfcWorld
} from '../shared/site-scenery'
import {
  GRAMMAR_CAMERA,
  GRAMMAR_CLEAR_RADIUS,
  GRAMMAR_EXPOSURE,
  GRAMMAR_SKY,
  GRAMMAR_TERRAIN_WARMUP_MS,
  applyGrammarShadowRange,
  bindGrammarToolbar,
  createGrammarSite,
  formatGrammarHud,
  frameGrammarCamera,
  getGrammar,
  grammarModelOptions,
  grammarSiteClearBox,
  readGrammarUrlState
} from '../shared/grammar-scene'
import { GraphGrammarModel } from 'threejs-wave-function-collapse'

/**
 * Grid-free procedural modeling with Paul Merrell's example-based graph grammars (ticket 44).
 *
 * Extracts half-edge primitives and cyclic boundary strings from planar architectural examples
 * (including 45° chamfered manors and 60°/120° hexagonal pavilions impossible on square WFC grids),
 * derives closed valid graphs, solves continuous vertex positions in the null space of the
 * edge-direction constraints with rejection sampling, supports live parallel morphs and curved
 * edges, extrudes watertight 3D buildings, and mounts real Blender WFC tileset decorations via
 * `InstancedSynthesisView` (with automatic synthetic fallback).
 *
 * The React Three Fiber version is `../react/grammar-r3f.tsx`; both share `../shared/grammar-scene.ts`.
 */

const isClean = applyCleanChromeFromSearch()
const { state, variant, closeup, tilesetUrls } = readGrammarUrlState()

const loader = getDemoLoader()
const grammarTask = loader.task('grammar', 45, 'Loading architectural grammar assets…')
loader.task('world', 55, 'Waiting for grammar model…')

// Create initial model first so dynamic plaza apron & vegetation exclusions fit any preset cleanly.
let model!: GraphGrammarModel
let usedFallback = false
try {
  ;({ model, usedFallback } = await GraphGrammarModel.createWithFallback(
    getGrammar(state.preset),
    tilesetUrls,
    grammarModelOptions(state, variant),
    undefined,
    {
      onProgress: (loaded, total, detail) => {
        grammarTask.update(total > 0 ? loaded / total : 1, detail ?? `Loading grammar tileset (${loaded}/${total})…`)
      }
    }
  ))
  grammarTask.done('Graph grammar synthesized')
} catch (err) {
  loader.fail(err)
  throw err
}

const siteClearBox = grammarSiteClearBox(model)

const env = await createDemoWorld({
  omit: [],
  fov: GRAMMAR_CAMERA.fov,
  near: GRAMMAR_CAMERA.near,
  cameraPosition: [...GRAMMAR_CAMERA.position],
  target: [...GRAMMAR_CAMERA.target],
  toneMapping: THREE.ACESFilmicToneMapping,
  exposure: GRAMMAR_EXPOSURE,
  bloom: false,
  loading: { taskId: 'world', weight: 55, autoDone: false },
  terrainWarmupMs: GRAMMAR_TERRAIN_WARMUP_MS,
  flatPad: { radius: 48, falloff: 115, elevation: WFC_PAD_OFFSET },
  clearRadius: GRAMMAR_CLEAR_RADIUS,
  exclude: (x, z) =>
    x >= siteClearBox.minX && x <= siteClearBox.maxX && z >= siteClearBox.minZ && z <= siteClearBox.maxZ,
  trees: WFC_TREES_CONFIG,
  grass: WFC_AMBIENT_GRASS,
  terrain: WFC_TERRAIN_CONFIG,
  sky: GRAMMAR_SKY
})
const { renderer, scene } = env
trimWfcWorld(env)
const camera = env.camera as THREE.PerspectiveCamera
const controls = env.controls!
const sky = env.sky!

const site = createGrammarSite(isClean)
scene.add(site.object)
scene.add(model.object)

const rebuildSiteGrounding = () => {
  const range = site.rebuild(model, siteClearBox)
  if (range !== null) applyGrammarShadowRange(env, range)
}

const frameCameraToModel = () => {
  if (!frameGrammarCamera(model, closeup, camera, controls)) return
  rebuildSiteGrounding()
  sky.follow(controls.target)
  sky.update(0)
}
await yieldToMain()
frameCameraToModel()

const hud = document.getElementById('hud') as HTMLElement
const refreshHud = () => {
  hud.textContent = formatGrammarHud(model, state, usedFallback)
}
refreshHud()

const switchPreset = () => {
  const prevLibrary = model.library
  const prevCatalog = model.options.decorationCatalog
  scene.remove(model.object)
  // Reuse already-loaded AssetLibrary across preset switches (instant, zero re-fetching!).
  const nextModel = new GraphGrammarModel(
    getGrammar(state.preset),
    prevLibrary,
    { ...grammarModelOptions(state, variant), decorationCatalog: prevCatalog },
    undefined,
    false,
    usedFallback
  )
  // Dispose previous shell/view without disposing shared library by temporarily replacing model.
  model.object.clear()
  model.view.dispose()
  model = nextModel
  scene.add(model.object)
  frameCameraToModel()
}

bindGrammarToolbar(state, (partial, change) => {
  if (change === 'preset') switchPreset()
  else {
    model.set(partial)
    if (change === 'site') rebuildSiteGrounding()
    else if (change === 'frame') frameCameraToModel()
  }
  refreshHud()
})

addEventListener('beforeunload', () => {
  site.dispose()
  model.dispose()
  env.dispose()
})

installDemoShot(() => ({
  camera,
  controls,
  scene,
  renderer,
  setSun: env.setSun,
  setNight: env.setNight,
  setWeather: env.setWeather,
  follow: env.follow,
  extras: { model, sky }
}))

let lastTime = performance.now()
const loaderDismiss = createShaderWarmupDismiss(loader, renderer, 4)
if (loader.visible && !loader.failed) {
  loader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - lastTime) / 1000)
  lastTime = now
  model.update()
  env.update(dt)
  loaderDismiss.beforeRender()
  env.render()
  loaderDismiss.afterRender()
})
