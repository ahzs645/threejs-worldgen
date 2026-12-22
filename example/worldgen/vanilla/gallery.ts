import * as THREE from 'three/webgpu'
import GUI from 'three/addons/libs/lil-gui.module.min.js'
import { addOptions } from '../../shared/options-gui'
import {
  createDemoWorld,
  getDemoLoader,
  warmRiversAsync,
  warmTerrainAsync,
  yieldToMain,
  yieldToPaint
} from '../../shared/shared'
import {
  GALLERY_OMIT,
  GALLERY_SKY,
  GALLERY_TERRAIN,
  GALLERY_WATER,
  Gallery,
  bindGalleryPanel,
  createGalleryWorld,
  paramSchema
} from '../shared/gallery-scene'

// threejs-worldgen gallery: every registered asset (props and vehicles) in a fuzzy-searchable list,
// filtered by category, kind and package, with its JSON parameters editable. Click the ground (or sea)
// to place the selected asset, snapped and seeded; "spawn" scatters the current matches around the view
// (omitting isolated road slabs unless explicitly searched/filtered). Use "Focus asset" (or F) for an
// unobstructed eye-level inspection view and "Overview" (or O) to step back. It stands in the shared world of
// createDemoWorld; each exhibit clears its patch of the vegetation. The gallery itself lives in gallery-scene.ts,
// shared with gallery-r3f.tsx.
const url = new URLSearchParams(location.search)
const seed = Number(url.get('seed') ?? 7)
const params = document.getElementById('params') as HTMLDivElement

const demoLoader = getDemoLoader()
const exhibitsTask = demoLoader.task('exhibits', 30, 'Waiting for world to place exhibits…')

const { world, surfaceHeight, position, target } = createGalleryWorld(seed)
let gallery: Gallery | undefined
const env = await createDemoWorld({
  omit: GALLERY_OMIT,
  world,
  seed,
  toneMapping: THREE.AgXToneMapping,
  exposure: 1.0,
  near: 0.25,
  minDistance: 0.8,
  exclude: (x, z, tall) => gallery?.clears(x, z, tall) ?? false,
  loading: { taskId: 'world', weight: 45 },
  terrainWarmupMs: 250,
  terrain: GALLERY_TERRAIN,
  sky: GALLERY_SKY,
  water: GALLERY_WATER
})
const { renderer, scene } = env
const camera = env.camera as THREE.PerspectiveCamera
const controls = env.controls!
const terrain = env.terrain!
const sky = env.sky!
const ocean = env.ocean!
const rivers = env.rivers!
camera.position.set(...position)
controls.target.set(...target)
controls.update()
env.follow(controls.target, 0)

gallery = new Gallery(env, controls, seed, surfaceHeight, exhibitsTask)
let paramsGui: GUI | undefined
gallery.onSelect = (asset) => {
  paramsGui?.destroy()
  params.replaceChildren()
  if (Object.keys(asset.params).length) {
    paramsGui = new GUI({ container: params, width: 284, title: `${asset.name} parameters` })
    addOptions(paramsGui, gallery.overrides, () => {}, paramSchema(asset))
  } else paramsGui = undefined
}
bindGalleryPanel(gallery)
gallery.attachPointer(renderer.domElement)
addEventListener('beforeunload', () => env.dispose())

await gallery.start(url.get('focus'))
await yieldToMain()
await warmTerrainAsync(terrain, 400)
await warmRiversAsync(rivers, 300)

Object.assign(window, {
  env,
  world,
  terrain,
  sky,
  ocean,
  rivers,
  scene,
  camera,
  controls,
  gallery,
  registry: gallery.registry,
  placed: gallery.placed,
  entries: gallery.entries,
  focusAsset: (...args: Parameters<Gallery['focusAsset']>) => gallery.focusAsset(...args),
  frameOverview: (instant?: boolean) => gallery.frameOverview(instant)
})

let lastTick = performance.now()
if (demoLoader.visible && !demoLoader.failed) {
  demoLoader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}

renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, Math.max(0, (now - lastTick) / 1000))
  lastTick = now

  gallery.tick(dt)
  env.render()
})
