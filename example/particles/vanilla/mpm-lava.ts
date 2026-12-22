import * as THREE from 'three/webgpu'
import { pass } from 'three/tsl'
import { LAVA_PRESETS, MPMLava, MPMSolver, ParticleLighting, ParticleSystem } from 'threejs-particles'
import { createPanel, classOf, specOptions } from '../../shared/panel'
import { createDemoWorld, createShaderWarmupDismiss, getDemoLoader } from '../../shared/shared'
import { panels } from '../shared/mpm-lava.panel'
import { PARTICLES_TERRAIN_SYNC, createParticlesRenderer } from '../shared/webgpu-ready'
import {
  FUME,
  HAZE,
  SPARKS,
  check,
  createVentFissure,
  emitLayer,
  fumeSources,
  lavaConfig,
  lavaInput,
  lavaPost,
  lavaScene,
  lavaStats
} from '../shared/mpm-lava-scene'

// threejs-particles MPM lava sandbox (#74): a vent on the flank of a volcano in a threejs-biomes world pours basalt down
// the slope. The lava cools by radiation, convection and contact with the ground, its viscosity climbs (Arrhenius), a
// crust forms below the solidus, cracks as the molten interior pushes on, and is carried along by it. It glows by
// blackbody colour from its temperature, with heat haze and a few sparks over the hottest lava.
// URL: `?preset=aa` (default pahoehoe), `?night`, `?check` (GPU vs CPU reference, recorded as a test fixture).
const hud = document.getElementById('hud')!
const params = new URLSearchParams(location.search)
const topLoader = getDemoLoader()
const rendererTask = topLoader.task('renderer', 15, 'Initializing WebGPU / WebGL2 renderer…')
topLoader.task('world', 50, 'Building volcanic terrain & sky…')
const simTask = topLoader.task('sim', 35, 'Setting up MPM lava solver…')
const { renderer } = await createParticlesRenderer(params, {
  // Reversed float depth: logarithmic writes frag_depth everywhere and loses early-Z (particles #51, common 83).
  depthBuffer: 'reversed',
  toneMapping: THREE.AgXToneMapping
})
rendererTask.done('Renderer ready')

if (params.has('check')) {
  hud.textContent = await check(renderer)
  topLoader.done()
} else await sandbox()

async function sandbox() {
  const { world, DX, RES, origin, vent: v, camera: view0 } = lavaScene(params.has('close'))

  const env = await createDemoWorld({
    omit: ['water', 'trees', 'grass', 'scatter', 'props', 'vehicles'],
    renderer,
    world,
    fov: 45,
    near: 0.05,
    cameraPosition: view0.position,
    target: view0.target,
    loading: { taskId: 'world', weight: 50, autoDone: false },
    terrainWarmupMs: 250,
    terrain: PARTICLES_TERRAIN_SYNC,
    sky: {
      elevation: params.has('night') ? -14 : 32,
      azimuth: 135,
      clouds: { coverage: 0.34 },
      lighting: { autoExposure: true, exposureRange: [0.25, 0.7], fogDensity: 0.003 },
      skyFog: true
    }
  })
  const { scene } = env
  const camera = env.camera as THREE.PerspectiveCamera
  const controls = env.controls!
  const sky = env.sky!
  const terrain = env.terrain!
  // The lava as a light source: a few point lights over the brightest clusters of glowing surface (from the read-back).
  const glows = Array.from({ length: 4 }, () => {
    const light = new THREE.PointLight('#ff8a3c', 0, 0, 2)
    return light
  })
  scene.add(...glows)

  const presetName = (params.get('preset') === 'aa' ? 'aa' : 'pahoehoe') as keyof typeof LAVA_PRESETS
  const mpm = new MPMSolver(renderer, { ...lavaConfig(RES, DX, origin, presetName), height: world.height })
  mpm.object.visible = false
  const lighting = new ParticleLighting()
  const lava = new MPMLava(mpm, { ...lavaInput(presetName), lighting, envMap: scene.environment })
  scene.add(lava.object)
  if (params.has('nolava')) lava.object.visible = false // debug: the scene without the lava surface

  // Grounded basalt breakout fissure around the vent mouth, plus wispy backlit volcanic fume, heat haze and sparks.
  const fissure = createVentFissure(world, v)
  scene.add(fissure.group)
  const fume = new ParticleSystem({ ...FUME, lighting })
  const haze = new ParticleSystem({ ...HAZE, lighting })
  const sparks = new ParticleSystem({ ...SPARKS, lighting })
  fume.object.renderOrder = 1001
  sparks.object.renderOrder = 1002
  haze.object.renderOrder = 1003
  fume.setSources(fumeSources(v, undefined, true))
  scene.add(fume.object, haze.object, sparks.object)

  // The vent: near the uphill edge of the domain, pouring downhill.
  const view = {
    night: params.has('night'),
    preset: presetName,
    vent: true,
    ventSpeed: 0.5,
    ventRadius: 0.6,
    follow: false
  }
  let layerClock = 0
  const reset = () => {
    mpm.clear()
    layerClock = 0
  }

  // Bloom + scoped saturation lift: keeps HDR lava incandescence orange into AgX without oversaturating sky or basalt.
  const pipeline = new THREE.RenderPipeline(renderer)
  const color = pass(scene, camera).getTextureNode('output')
  pipeline.outputNode = lavaPost(color)

  // Day: late morning; night: a low sun below the horizon (the lava is the light).
  const setDayNight = () => env.setSun(view.night ? -14 : 32, 135)
  env.follow(controls.target, 0)
  if (camera.near > 0.05) {
    camera.near = 0.05
    camera.updateProjectionMatrix()
  }

  const gui = createPanel(
    [
      {
        name: 'threejs-particles',
        classes: [
          classOf('MPMSolver', mpm, mpm.options, specOptions(panels['threejs-particles'].MPMSolver)),
          classOf('MPMLava', lava, lava.options, specOptions(panels['threejs-particles'].MPMLava))
        ]
      }
    ],
    { title: 'threejs-particles · MPM lava' }
  )
  const demo = gui.addFolder('demo')
  demo
    .add(view, 'preset', ['pahoehoe', 'aa'])
    .name('preset (pāhoehoe / ʻaʻā)')
    .onChange((k: keyof typeof LAVA_PRESETS) => {
      mpm.set({ materials: { lava: LAVA_PRESETS[k].material } })
      lava.set(LAVA_PRESETS[k].lava)
    })
  demo.add(view, 'night').name('night').onChange(setDayNight)
  demo.add(view, 'vent').name('vent erupting')
  demo.add(view, 'ventSpeed', 0.1, 2, 0.05).name('vent speed (m/s)')
  demo.add(view, 'ventRadius', 0.2, 1.2, 0.01).name('vent radius (m)')
  demo.add(view, 'follow').name('domain follows camera target')
  demo.add({ reset }, 'reset').name('clear the lava')

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth, innerHeight)
  })

  // Read-back every 1.5 s: fume/haze/spark sources and smooth per-frame glow light targets, plus flow statistics for the HUD.
  const {
    stats,
    measure,
    updateLights,
    hud: status
  } = lavaStats(renderer, mpm, lava, haze, sparks, glows, v, fume, () => view.vent)
  let reading = false,
    lastRead = performance.now()
  Object.assign(window, {
    mpm,
    lava,
    world,
    camera,
    controls,
    renderer,
    scene,
    sky,
    terrain,
    fissure,
    fume,
    lavaStats: stats,
    view,
    setDayNight,
    vent: v
  })

  const demoLoader = getDemoLoader()
  simTask.done('Simulation ready')
  const loaderDismiss = createShaderWarmupDismiss(demoLoader, renderer, 4)
  let last = performance.now(),
    fps = 60
  renderer.setAnimationLoop(() => {
    const now = performance.now()
    const dt = Math.min(0.1, (now - last) / 1000)
    last = now
    fps = fps * 0.95 + (1 / Math.max(1e-3, dt)) * 0.05
    controls.update()
    if (view.follow) mpm.center(controls.target.x, controls.target.y, controls.target.z)
    const step = 1 / 60 // fixed step: deterministic, and slow motion rather than instability when frames drop
    if (mpm.supported && view.vent && mpm.count + 200 < mpm.capacity) {
      layerClock += step * view.ventSpeed
      while (layerClock >= DX / 2) {
        emitLayer(lava, world, v, view.ventRadius, view.ventSpeed)
        layerClock -= DX / 2
      } // one particle layer per spacing of outflow
    }
    env.follow(controls.target, dt)
    // The terrain's aerial perspective (when its material has one) follows the sky's sun and horizon colour.
    const aerial = terrain.uniforms as { sunDirection?: { value: THREE.Vector3 }; hazeColor?: { value: THREE.Color } }
    aerial.sunDirection?.value.set(...sky.state.sunDirection)
    const fog = sky.lighting?.fogColor
    if (fog) aerial.hazeColor?.value.setRGB(fog[0], fog[1], fog[2])
    lava.setEnvironment(scene.environment)
    lighting.fromScene(scene)
    lava.uniforms.environmentIntensity.value = scene.environmentIntensity
    updateLights(dt)
    fissure.update(mpm.time, view.vent && mpm.supported)
    const passes = [
      ...lava.prepare(step),
      ...fume.prepare(renderer, step, camera),
      ...haze.prepare(renderer, step, camera),
      ...sparks.prepare(renderer, step, camera)
    ]
    if (passes.length) renderer.compute(passes)
    if (mpm.supported) fume.sort(renderer)
    loaderDismiss.beforeRender()
    lava.render(renderer, camera)
    pipeline.render()
    loaderDismiss.afterRender()
    if (!reading && mpm.time > 0.5 && now - lastRead > 3500) {
      lastRead = now
      reading = true
      void measure().finally(() => (reading = false))
    }
    hud.textContent = status(fps, `${view.preset}${view.night ? ' · night' : ''}`)
  })
}
