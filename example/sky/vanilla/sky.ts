import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Sky, SolarSystem, Stars } from 'threejs-sky'
import { classOf, createPanel, specOptions } from '../../shared/panel'
import { createDemoWorld, getDemoLoader, yieldToPaint } from '../../shared/shared'
import { panels } from '../shared/sky.panel'
import {
  GROUND_CAMERA,
  GROUND_TARGET,
  SKY_DEMO_WORLD,
  SKY_INPUT,
  SOLAR_INPUT,
  SYSTEM_CAMERA,
  VIEWS,
  afterSkyUpdate,
  applyView,
  beforeSkyUpdate,
  bloomPipeline,
  describe,
  prepareSky,
  type SkyView
} from '../shared/sky-scene'

// threejs-sky sandbox: day/night, moon phases, stars, meteors, clouds and labelled altitude shells over
// hills, zoomable from ant scale out past the moon's apogee; plus the same star system from afar.
// Logarithmic depth preserves ant-to-apogee precision while keeping PassNode's depth24plus buffer aligned with Ocean's viewportDepthTexture on WebGPU.
const skyLoader = getDemoLoader()
const skyTask = skyLoader.task('sky', 35, 'Waiting to build atmosphere & clouds…')

const env = await createDemoWorld({
  ...SKY_DEMO_WORLD,
  loading: { taskId: 'world', weight: 65, autoDone: false },
  cameraPosition: GROUND_CAMERA,
  target: GROUND_TARGET,
  depthBuffer: 'logarithmic',
  fov: 55,
  near: 0.5,
  far: 20000,
  minDistance: 0.02, // ant scale
  maxDistance: 2e9 // past the moon's apogee
})
const { renderer, scene } = env
const camera = env.camera as THREE.PerspectiveCamera
const controls = env.controls!

camera.position.set(...GROUND_CAMERA)
controls.target.set(...GROUND_TARGET)
controls.update()

const sky = await Sky.create({
  renderer,
  scene,
  camera,
  world: env.world!,
  ...SKY_INPUT,
  onProgress: (f, d) => skyTask.update(f * 0.7, d)
})
sky.shells.object.visible = false
sky.follow(controls.target)
sky.update(0)
env.syncLighting(sky.sun, sky.state.sunDirection)
await prepareSky(sky, env, skyTask)

const skyFill = new THREE.HemisphereLight('#c4dcff', '#584e3e', 0.28)
scene.add(skyFill)

// ---- System scene: the same star system from afar ----
const systemScene = new THREE.Scene()
systemScene.add(new THREE.AmbientLight(0xffffff, 0.04))
const systemCamera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 1, 1e8)
systemCamera.position.set(...SYSTEM_CAMERA)
const systemControls = new OrbitControls(systemCamera, renderer.domElement)
systemControls.enableDamping = true
systemControls.enabled = false
const solar = new SolarSystem({ model: sky.system, ...SOLAR_INPUT })
const deepSky = new Stars({ seed: 1, magnitudeLimit: 7.5 })
systemScene.add(solar.object, deepSky.object)

// ---- Post: bloom on the sun, the moon and meteors ----
const pipelines = {
  ground: bloomPipeline(renderer, scene, camera),
  system: bloomPipeline(renderer, systemScene, systemCamera)
}

// ---- Panel: every Sky and SolarSystem option, grouped by package then class ----
const ui = { view: 'ground' as SkyView, timeOfDay: 9 }
const spec = panels['threejs-sky']
const gui = createPanel([
  {
    name: 'threejs-sky',
    classes: [
      classOf('Sky', sky, sky.settings, specOptions(spec.Sky)),
      classOf('SolarSystem', solar, solar.settings, specOptions(spec.SolarSystem))
    ]
  }
])
const sandbox = gui.addFolder('sandbox')
sandbox.add(ui, 'view', [...VIEWS]).onChange(setView)
sandbox
  .add(ui, 'timeOfDay', 0, 24, 0.05)
  .name('time of day')
  .onChange((h: number) => sky.setTimeOfDay(h))

function setView(view: SkyView) {
  controls.enabled = view !== 'system'
  systemControls.enabled = view === 'system'
  applyView(view, sky, env, camera, controls.target)
}

addEventListener('resize', () => {
  systemCamera.aspect = innerWidth / innerHeight
  systemCamera.updateProjectionMatrix()
})

const hud = document.getElementById('hud')!
let hudTimer = 0
Object.assign(window, {
  demo: {
    env,
    sky,
    solar,
    scene,
    camera,
    renderer,
    terrain: env.terrain,
    ocean: env.ocean,
    rivers: env.rivers,
    world: env.world,
    setView: (v: SkyView) => {
      ui.view = v
      setView(v)
    }
  }
})

let dismissFrame = 0
const allowSkyAdaptiveDpr = !location.search.includes('shot=')
const pixelBudgetDpr = Math.max(1, Math.min(1.5, Math.sqrt(2_200_000 / Math.max(1, innerWidth * innerHeight))))
if (allowSkyAdaptiveDpr && renderer.getPixelRatio() > pixelBudgetDpr) {
  renderer.setPixelRatio(pixelBudgetDpr)
  renderer.setSize(innerWidth, innerHeight, false)
}
let dprFrames = 0
let dprLastTs = 0
let dprEmaMs = 16
let dprSlowStreak = 0
let dprLastStepTs = 0
if (skyLoader.visible && !skyLoader.failed) {
  skyLoader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}
renderer.setAnimationLoop(() => {
  if (skyLoader.visible && !skyLoader.failed) {
    if (dismissFrame === 0) skyLoader.set(0.98, 'Compiling WebGPU shaders…')
    dismissFrame++
  } else if (allowSkyAdaptiveDpr) {
    const now = performance.now()
    if (dprLastTs > 0) {
      const dtMs = Math.min(200, now - dprLastTs)
      dprEmaMs = dprEmaMs * 0.85 + dtMs * 0.15
      dprFrames++
      if (dprFrames > 20 && now - dprLastStepTs > 1200) {
        if (dprEmaMs > 31) dprSlowStreak++
        else dprSlowStreak = 0
        if (dprSlowStreak >= 15) {
          const curDpr = renderer.getPixelRatio()
          if (curDpr > 0.71) {
            const nextDpr = Math.max(0.7, Math.round(curDpr * 0.85 * 100) / 100)
            renderer.setPixelRatio(nextDpr)
            renderer.setSize(innerWidth, innerHeight, false)
          }
          dprSlowStreak = 0
          dprLastStepTs = now
        }
      }
    }
    dprLastTs = now
  }
  if (ui.view === 'system') {
    systemControls.update()
    sky.update() // keeps time running
    solar.update(sky.clock.time, systemCamera)
    pipelines.system.render()
  } else {
    controls.update()
    beforeSkyUpdate(ui.view, sky, camera)
    sky.update()
    afterSkyUpdate(ui.view, sky, env, skyFill)
    pipelines.ground.render()
  }
  if (skyLoader.visible && !skyLoader.failed && dismissFrame >= 2 && !skyLoader.hasPendingTasks()) {
    skyLoader.done()
  }
  if (performance.now() - hudTimer > 250) {
    hudTimer = performance.now()
    hud.textContent = describe(sky, camera)
  }
})
