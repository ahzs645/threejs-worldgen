import * as THREE from 'three/webgpu'
import { Corn, Grass } from 'threejs-grass'
import { classOf, createPanel, specOptions } from '../../shared/panel'
import { panels } from '../shared/corn.panel'
import {
  FIELDS,
  SUN,
  TRACTOR_RADIUS,
  createFarmVergeScatter,
  createTractor,
  driveTractor,
  farm,
  farmGeometry,
  farmGrassMap,
  predrive,
  view
} from '../shared/corn-shared'
import { createDemoWorld, createGroundMaterial, getDemoLoader, keepAboveGround } from '../../shared/shared'

// Sandbox for threejs-grass corn: three fields (mature, harvested, young) in a grass meadow, and a box tractor
// driving laps through the mature field, flattening a track. `?view=2|20|200|path` picks a camera; `?t=` the
// tractor's start time in seconds (its track so far is flattened on load).
const params = new URLSearchParams(location.search)
const hud = document.getElementById('hud')!
const start = view(params.get('view') ?? '20')
const demoLoader = getDemoLoader()
const meadowTask = demoLoader.task('meadow', 20, 'Waiting to grow farm meadow…')
const cornTask = demoLoader.task('corn', 35, 'Waiting to plant corn fields…')
const env = await createDemoWorld({
  omit: ['grass', 'water', 'terrain', 'trees', 'scatter', 'props'],
  cameraPosition: start.position,
  target: start.target,
  bloom: true,
  loading: { taskId: 'world', weight: 45 },
  sky: { elevation: SUN[0], azimuth: SUN[1], fogDensity: 0.0011 }
})
const { renderer, scene, camera } = env
const controls = env.controls!

const terrain = new THREE.Mesh(farmGeometry(), new THREE.MeshStandardNodeMaterial())
terrain.receiveShadow = true
scene.add(terrain)

const tractor = createTractor()
scene.add(tractor)
const t0 = Number(params.get('t') ?? 50)
driveTractor(tractor, t0)

const grass = await Grass.create({
  camera,
  scene,
  renderer,
  terrain: farm,
  grassMap: farmGrassMap(),
  maxDistance: 165,
  preset: 'perennialRyegrass',
  bladeHeight: 0.35,
  patchiness: 0.12,
  onProgress: (f, d) => meadowTask.update(f * 0.7, d)
})
terrain.material = createGroundMaterial(grass)
meadowTask.update(0.75, 'Scattering farm verge shrubs…')
const verge = await createFarmVergeScatter(camera, scene)
addEventListener('beforeunload', () => verge.dispose())
meadowTask.done('Farm meadow ready')

let cornDone = 0
const corns = await Promise.all(
  FIELDS.map(({ field, input, name }, i) =>
    Corn.create({
      camera,
      scene,
      renderer,
      terrain: farm,
      fields: [field],
      ...input,
      interactors: i === 0 ? [{ object: tractor, radius: TRACTOR_RADIUS }] : [],
      onProgress: (f, d) => cornTask.update((cornDone + f) / Math.max(1, FIELDS.length), `${name}: ${d}`)
    }).then((res) => {
      cornDone++
      return res
    })
  )
)
cornTask.done('Corn fields ready')
predrive(corns[0], t0)

// Panel: every Corn option per field, plus the field's row direction and spacing (the farm planner's input).
const spec = panels['threejs-grass']
const json = (c: Corn) => {
  const { fields: _f, interactors: _i, sun: _s, ...rest } = c.settings
  return rest
}
const tractorParams = { speed: 1, radius: TRACTOR_RADIUS }
createPanel(
  [
    {
      name: 'threejs-grass',
      classes: [
        ...corns.map((c, i) => classOf(`Corn: ${FIELDS[i].name}`, c, json(c), specOptions(spec.Corn))),
        ...corns.map((c, i) =>
          classOf(
            `Field: ${FIELDS[i].name}`,
            { set: (p: object) => c.set({ fields: [{ ...c.settings.fields[0], ...p }] }) },
            { rowDirection: FIELDS[i].field.rowDirection, rowSpacing: FIELDS[i].field.rowSpacing },
            { ranges: { rowDirection: [-Math.PI, Math.PI, 0.01], rowSpacing: [0.4, 1.5, 0.01] } }
          )
        ),
        classOf(
          'Tractor',
          {
            set: (p: Partial<typeof tractorParams>) => {
              Object.assign(tractorParams, p)
              corns[0].set({ interactors: [{ object: tractor, radius: tractorParams.radius }] })
            }
          },
          { ...tractorParams },
          { ranges: { speed: [0, 5], radius: [0.3, 3] } }
        ),
        classOf('Flattened', { set: () => corns.forEach((c) => c.clearFlattened()) }, { clear: false })
      ]
    }
  ],
  { title: 'threejs-grass · corn' }
)

const setView = (name: string) => {
  const v = view(name)
  camera.position.set(...v.position)
  controls.target.set(...v.target)
}
Object.assign(window, {
  demo: { scene, camera, controls, corns, grass, tractor, env, renderer, setView, ready: false }
})
const backend = (renderer.backend as any).isWebGPUBackend ? 'WebGPU' : 'WebGL2 fallback'
let frames = 0
let total = 0
let last = performance.now()
let time = t0
let prev = performance.now()
renderer.setAnimationLoop((now: number) => {
  const dt = Math.min(0.1, (now - prev) / 1000)
  prev = now
  time += dt * tractorParams.speed
  driveTractor(tractor, time)
  env.update(dt)
  keepAboveGround(camera, farm, 0.5)
  env.render()
  frames++
  if (++total === 30) (window as any).demo.ready = true
  if (total === 1 || now - last > 500) {
    const plants = corns.reduce((n, c) => n + c.stats.plants, 0)
    hud.innerHTML = `${backend} · ${Math.round((frames * 1000) / (now - last))} fps · ${plants.toLocaleString()} corn plants · ${grass.stats.instances.toLocaleString()} grass blades · <a href="../react/corn-r3f.html">R3F demo →</a>`
    frames = 0
    last = now
  }
})
