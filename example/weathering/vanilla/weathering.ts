import * as THREE from 'three/webgpu'
import { pass } from 'three/tsl'
import {
  Lightning,
  Precipitation,
  StateField,
  StateLook,
  StormDamage,
  Weather,
  WeatherAtmosphere,
  Wildfire
} from 'threejs-weathering'
import { classOf, createPanel } from '../../shared/panel'
import { applyCleanChromeFromSearch, installDemoShot } from '../../shared/demo-shot'
import { createShaderWarmupDismiss, getDemoLoader, yieldToMain, yieldToPaint } from '../../shared/loading'
import { detectWebGPU } from '../../shared/demo-world-config'
import {
  ATMOSPHERE,
  FIELD,
  LIGHTNING,
  LOOK,
  PANEL,
  PRESETS,
  START_TIME,
  cameraSettings,
  createClouds,
  createEnvironment,
  createFlora,
  createFrame,
  createWater,
  createWorld,
  describe,
  fireInput,
  flashBloom,
  igniteAt,
  postOutput,
  strikeLabel,
  warmUp,
  weatherInput,
  weatherTheGround
} from '../shared/weathering-scene'

// threejs-weathering sandbox: seeded weather, clouds, atmosphere, wet/snowy/burnt states, rain, lightning,
// wildfire, and forests — defaults to a spherical globe (`?surface=plane` selects flat plane).
// ?webgl forces WebGL 2 (no GPU particles there); ?notrees skips the forest, ?impostors bakes
// far-tree impostors, ?nowater skips the rivers and sea. The scene is shared with weathering-r3f.tsx (weathering-scene.ts).
const params = new URLSearchParams(location.search)
applyCleanChromeFromSearch()
const planet = params.get('surface') !== 'plane'
const urlDistance = params.has('distance') ? Number(params.get('distance')) : NaN
const hud = document.getElementById('hud')!
const demoLoader = getDemoLoader()
const initTask = demoLoader.task('init', 15, 'Initializing WebGPU renderer…')
const mapsTask = demoLoader.task('maps', 40, 'Preparing weather & maps…')
const floraTask = demoLoader.task('flora', 30, 'Waiting to grow forest & grass…')
const waterTask = demoLoader.task('water', 15, 'Waiting for rivers & ocean…')

const hasWebGPU = await detectWebGPU(params)
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  alpha: false,
  // Reversed float depth: planet-scale precision without logarithmic depth's per-fragment depth writes (common 90).
  reversedDepthBuffer: hasWebGPU,
  forceWebGL: params.has('webgl') || !hasWebGPU
})
const pixelBudgetDpr = Math.max(1, Math.min(1.5, Math.sqrt(2_200_000 / Math.max(1, innerWidth * innerHeight))))
renderer.setPixelRatio(Math.min(devicePixelRatio, pixelBudgetDpr))
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = THREE.AgXToneMapping
renderer.shadowMap.enabled = true
document.body.appendChild(renderer.domElement)
await renderer.init().catch((err) => {
  demoLoader.fail(err)
  throw err
})
initTask.done('WebGPU renderer ready')
await yieldToMain()

const scene = new THREE.Scene()
const cam = cameraSettings(planet)
const camera = new THREE.PerspectiveCamera(cam.fov, innerWidth / innerHeight, cam.near, cam.far)
const world = createWorld(planet)

const weather = new Weather(weatherInput(planet), world)
const field = new StateField(FIELD)
const look = new StateLook(LOOK)
const clock = { time: START_TIME, scale: 60, paused: false }

const env = await createEnvironment({ renderer, scene, camera, world, planet, distance: urlDistance, hud, mapsTask })
const { terrain, sky, sphereControls, orbitControls, isWebGPU, height } = env
if (env.planetSkyEnv) addEventListener('beforeunload', () => env.planetSkyEnv?.dispose())
const atmosphere = planet ? new WeatherAtmosphere({ weather, camera, ...ATMOSPHERE }) : null
if (atmosphere) scene.add(atmosphere.object)
await yieldToMain()

const clouds = await createClouds(env, weather, mapsTask)
scene.add(clouds.object)

const fire = new Wildfire({ world, weather, field, renderer, camera, ...fireInput(isWebGPU) })
scene.add(fire.object)

weatherTheGround(env, field, fire, look)
const flora = await createFlora(env, { field, fire, params, hud, floraTask })
addEventListener('beforeunload', () => flora.dispose())
const { scatter, grass } = flora
const water = await createWater(env, params, waterTask)
const storms = new StormDamage(weather, { field })

const rain = new Precipitation({ weather, camera })
const lightning = new Lightning({ weather, camera, ...LIGHTNING })
lightning.onStrike((s) => {
  const label = strikeLabel(s)
  if (label) hud.dataset.strike = label
})
scene.add(rain.object, lightning.object)

// Post: unified HDR bloom on the scene pass for both plane and sphere views (keeps lightning bloom active if fire bloom is toggled off).
const pipeline = new THREE.RenderPipeline(renderer)
let lightningBloom: ReturnType<typeof postOutput>['lightningBloom'] = null
const buildPipeline = () => {
  const post = postOutput(fire, pass(scene, camera).getTextureNode('output'))
  lightningBloom = post.lightningBloom
  pipeline.outputNode = post.output
  pipeline.needsUpdate = true
}
buildPipeline()
Object.assign(window, {
  world,
  weather,
  field,
  fire,
  rain,
  lightning,
  storms,
  clock,
  scene,
  camera,
  controls: sphereControls ?? orbitControls,
  renderer,
  pipeline,
  sky,
  clouds,
  atmosphere,
  terrain,
  scatter,
  grass
}) // for the console
installDemoShot({ camera, controls: sphereControls ?? orbitControls, scene, renderer })

renderer.domElement.addEventListener('pointerdown', (e) => igniteAt(e, camera, height, fire))

// Panel: every option of every class, plus time and a few presets.
const gui = createPanel([
  {
    name: 'threejs-weathering',
    classes: [
      classOf('Weather', weather, weather.options, PANEL.Weather),
      classOf('Precipitation', rain, rain.options, PANEL.Precipitation),
      classOf('Lightning', lightning, lightning.options, PANEL.Lightning),
      {
        ...classOf('Wildfire', fire, { ...fire.options, look: fire.look }, PANEL.Wildfire),
        onChange: (path, value) => {
          fire.set(path.reduceRight<any>((v, k) => ({ [k]: v }), value))
          if (path.join('.') === 'look.bloom.enabled') buildPipeline()
        }
      },
      classOf('WeatherClouds', clouds, clouds.options, PANEL.WeatherClouds),
      ...(atmosphere ? [classOf('WeatherAtmosphere', atmosphere, atmosphere.options, PANEL.WeatherAtmosphere)] : []),
      classOf('StateLook', look, look.options, PANEL.StateLook),
      classOf('StormDamage', storms, storms.options, PANEL.StormDamage)
    ]
  }
])
const ui = { surface: planet ? 'sphere' : 'plane' }
const sandbox = gui.addFolder('sandbox')
sandbox
  .add(ui, 'surface', ['plane', 'sphere'])
  .name('surface (reloads)')
  .onChange((v: string) => {
    location.search = `?surface=${v === 'sphere' ? 'sphere' : 'plane'}`
  })
sandbox.add(clock, 'scale', 0, 3600, 1).name('time scale (s per s)')
sandbox.add(clock, 'paused')
sandbox
  .add(clock, 'time', 0, 30 * 86400, 60)
  .name('time (scrub)')
  .listen()
for (const [name, input] of Object.entries(PRESETS)) sandbox.add({ [name]: () => weather.set(input) }, name)
sandbox.add({ 'ignite centre': () => fire.ignite(0, 0, 10) }, 'ignite centre')

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})

const frame = createFrame({ env, weather, field, rain, lightning, fire, storms, clouds, atmosphere, flora, water })
let last = performance.now()
let fps = 60
await warmUp({ env, weather, field, rain, lightning, fire, storms, clouds, atmosphere, flora, water })
if (demoLoader.visible && !demoLoader.failed) {
  demoLoader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}
const loaderDismiss = createShaderWarmupDismiss(demoLoader, renderer, 4)
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - last) / 1000)
  fps = fps * 0.95 + (1 / Math.max(1e-3, dt)) * 0.05
  last = now
  if (!clock.paused) clock.time += dt * clock.scale
  env.shaderTime.value = clock.time % 3600
  frame.follow()

  field.updateFromWeather(weather, clock.time, 1)
  field.update()
  // Drops and splashes move in real seconds; at `clock.scale` every splash would respawn each frame (weathering 03).
  rain.update(clock.time, now / 1000)
  lightning.update(clock.time)
  frame.light(clock.time, dt, now, true)

  if (lightningBloom) lightningBloom.strength.value = flashBloom(lightning.flash)
  loaderDismiss.beforeRender()
  pipeline.render()
  loaderDismiss.afterRender()

  hud.textContent = describe({ rain, fire }, { fps, time: clock.time, scale: clock.scale, strike: hud.dataset.strike })
})
