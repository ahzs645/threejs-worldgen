import { Grass } from 'threejs-grass'
import { Scatter, disposeLayers, type ScatterLayer } from 'threejs-scatter'
import { setTreeEnvironment } from 'threejs-trees'
import { createCoverReader } from '../../shared/cover-density'
import { exposeScatterForDebug } from '../../shared/demo-shot'
import { patch } from '../../shared/options-gui'
import { classOf, createPanel, type PanelClass } from '../../shared/panel'
import {
  createDemoWorld,
  getDemoLoader,
  keepAboveGround,
  warmGrassAsync,
  yieldToMain,
  yieldToPaint
} from '../../shared/shared'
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
  worldOptions
} from '../shared/scatter-scene'
import { worldWorkers } from '../../shared/world-workers'

// threejs-scatter + threejs-trees: trees, understory, shrubs and rocks streamed over the globe world (see ../shared/scatter-scene.ts).
const params = new URLSearchParams(location.search)
const lineup = params.has('lineup')
const hud = document.getElementById('hud')!
const demoLoader = getDemoLoader()
const floraTask = demoLoader.task(
  lineup ? 'lineup' : 'flora',
  50,
  lineup ? 'Waiting to build species lineup…' : 'Waiting to build biome flora…'
)
const env = await createDemoWorld({
  ...worldOptions(lineup),
  loading: { taskId: 'world', weight: 50 }
})
const { renderer, scene, camera } = env
const controls = env.controls!
const height = lineup ? () => 0 : env.height
const cam = camOverride(params, lineup, height)

let scatter: Scatter | null = null
let grass: Grass | null = null
let cover: ReturnType<typeof createCoverReader> | null = null
let vegetation: PanelClass | null = null

if (lineup) {
  scene.add(createLineupGround())
  const { group, width } = await buildLineup((f, d) => floraTask.update(f, d))
  scene.add(group)
  floraTask.done('Species lineup ready')
  const view = cam ?? lineupView(width)
  camera.position.set(...view.pos)
  controls.target.set(...view.target)
} else {
  const world = env.world!
  const sightClearance = createSightClearance(cam)
  // Cover tiles build on the worker pool while the layers are made; the first scatter tiles read them.
  cover = createCoverReader(world, worldWorkers())
  const coverReady = cover.follow(
    cam?.pos[0] ?? camera.position.x,
    cam?.pos[2] ?? camera.position.z,
    SCATTER_START.maxDistance
  )
  // Density and terrain as rules: tiles build on the world worker pool (same instances as on this thread).
  const vegData = vegScatter(world, sightClearance, !!cam, cover)
  const veg = vegetationOptions(!params.has('noimpostors'))
  const build = (reportInitial = false) =>
    buildVegetationLayers(
      veg,
      renderer,
      vegData.density,
      reportInitial
        ? (done, total, detail) => floraTask.update((total > 0 ? done / total : 1) * 0.7, detail)
        : undefined
    )
  let layers: ScatterLayer[] = await build(true)
  await coverReady
  scatter = await Scatter.createAsync({
    camera,
    scene,
    ...vegData.settings,
    layers,
    ...SCATTER_START,
    warmupMs: 900,
    onProgress: (f, d) => floraTask.update(0.7 + f * 0.15, d)
  })
  exposeScatterForDebug(scatter)
  if (cam) {
    camera.position.set(...cam.pos)
    controls.target.set(...cam.target)
  } else {
    const view = overlookView(scatter, height, sightClearance)
    scatter.regenerate()
    for (let i = 0; i < 4; i++) {
      scatter.update(16)
      await yieldToMain()
    }
    camera.position.set(...view.pos)
    controls.target.set(...view.target)
  }

  grass = await Grass.create({
    camera,
    scene,
    renderer,
    ...grassOptions(world, env.sun, cover),
    onProgress: (f, d) => floraTask.update(0.85 + f * 0.15, d)
  })
  grass.setOrigin(world.frame.origin, world.frame)
  await warmGrassAsync(grass, 200)
  floraTask.done('Vegetation & scatter ready')

  let queue = Promise.resolve()
  let pending: ReturnType<typeof setTimeout> | undefined
  const rebuild = () => {
    clearTimeout(pending)
    pending = setTimeout(() => {
      queue = queue.then(async () => {
        hud.textContent = 'regenerating trees…'
        const next = await build()
        scatter!.set({ layers: next })
        disposeLayers(layers)
        layers = next
      })
    }, 300)
  }
  vegetation = { name: 'createVegetationLayers', target: veg, onChange: rebuild, ...VEGETATION_PANEL }
  addEventListener('beforeunload', () => {
    grass?.dispose()
    scatter?.dispose()
    cover?.dispose()
    disposeLayers(layers)
  })
}

scatter?.update(14)
grass?.update(14)

const environment = { ...ENVIRONMENT }
setTreeEnvironment(environment)
const classes: PanelClass[] = [
  {
    name: 'TreeEnvironment',
    target: environment,
    onChange: (path, value) => {
      const next = patch(path, value)
      setTreeEnvironment(next)
      if (path[0] === 'wetness' || path[0] === 'snow' || path[0] === 'burn' || path[0] === 'damage') {
        env.setWeather(next)
      }
    },
    ranges: ENVIRONMENT_RANGES
  }
]
if (vegetation) classes.push(vegetation)
const panelPackages = [{ name: 'threejs-trees', classes }]
if (scatter) {
  const { layers: _layers, ...settings } = scatter.settings
  panelPackages.unshift({
    name: 'threejs-scatter',
    classes: [classOf('Scatter', scatter, settings, { ranges: SCATTER_RANGES })]
  })
}
const gui = createPanel(panelPackages)
const sunParams = { ...SUN }
const sandbox = gui.addFolder('sandbox')
sandbox.add(sunParams, 'elevation', 2, 85).onChange(() => env.setSun(sunParams.elevation, sunParams.azimuth))
sandbox.add(sunParams, 'azimuth', 0, 360).onChange(() => env.setSun(sunParams.elevation, sunParams.azimuth))

Object.assign(window, { demo: { scene, camera, controls, scatter, grass, renderer, setTreeEnvironment, env } })
let last = performance.now()
let fps = 60
if (demoLoader.visible && !demoLoader.failed) {
  demoLoader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - last) / 1000)
  fps = fps * 0.95 + (1000 / Math.max(1, now - last)) * 0.05
  last = now
  env.update(dt)
  keepAboveGround(camera, height, 1)
  setTreeEnvironment({ sun: env.sun })
  if (scatter) void cover?.follow(camera.position.x, camera.position.z, scatter.settings.maxDistance)
  scatter?.update()
  grass?.update()
  env.render()
  hud.textContent = describe(fps, scatter?.stats)
})
