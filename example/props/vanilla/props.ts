import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'
import { cloneBlenderTemplate, loadBlenderAssets } from 'threejs-city'
import { PROP_KIND_IDS, Props, ROAD_PART, RoadPath, type DecorateOptions } from 'threejs-props'
import { applyDamage } from 'threejs-weathering'
import { classOf, createPanel, specOptions } from '../../shared/panel'
import { panels } from '../shared/props.panel'
import { createGlobeWorld } from '../../shared/globe'
import { createDemoWorld, getDemoLoader } from '../../shared/shared'
import {
  BLENDER_PROP_IDS,
  C,
  G,
  avenue,
  buildPropsScenePlan,
  createDirtJunctionApron,
  createJunctionCornerSidewalks,
  createMaterialStateUniforms,
  createPropsFoliage,
  createPropsLandscape,
  createPropsTerrainMesh,
  createStreetLampPool,
  dirtPts,
  eastCtrl,
  jx,
  jz,
  northPts,
  rural,
  setMaterialStateUniforms,
  setTreeEnvironment,
  southPts,
  street,
  westPts
} from '../shared/props-scene'

// threejs-props sandbox: a gallery of every prop and variant with seed variation, a decorated town
// junction, a rural gravel road with a power line, fences and hay, and a pylon line across the fields.
// Everything sits on a threejs-biomes world under threejs-sky with roadside grass/trees and weathered ground.
// Every option is in the panel (props.panel.ts lists the few left out, and why), with share-by-URL.

const params = new URLSearchParams(location.search)
const world = createGlobeWorld({ seed: 7 })
const landscape = createPropsLandscape(world)
const { H, urbanH, juncGround } = landscape
const plan = buildPropsScenePlan(world, landscape)
const { ruralWell, net, placementsFor } = plan

const demoLoader = getDemoLoader()
demoLoader.task('world', 55, 'Initializing terrain, sky & roads…')
const foliageTask = demoLoader.task('foliage', 45, 'Waiting to build roadside grass & trees…')

const env = await createDemoWorld({
  omit: ['terrain', 'props', 'water', 'grass', 'trees', 'scatter', 'vehicles'],
  world,
  depthBuffer: 'standard',
  toneMapping: THREE.AgXToneMapping,
  exposure: 1,
  near: 0.3,
  loading: { taskId: 'world', weight: 55 },
  cameraPosition: [C[0] + 18, H(C[0], C[1]) + 9.5, C[1] + 22],
  target: [C[0] + 2, H(C[0], C[1]) + 2.2, C[1] - 2],
  sky: {
    elevation: 34,
    azimuth: 140,
    shadowRange: 90,
    shadowDistance: 220,
    clock: { date: '2026-09-22T15:30:00Z', paused: true },
    observer: { frame: 'local', latitude: 42, longitude: 0 },
    lighting: {
      shadows: true,
      lightDistance: 220,
      environmentIntensity: 0.4,
      environmentFacesPerFrame: 6,
      fogDensity: 0.00045,
      autoExposure: false
    },
    skyFog: true
  }
})
const { renderer, scene, camera } = env
const controls = env.controls!
const sky = env.sky!
// Restore equinox clock and Earth axial tilt after createDemoWorld's initial globe sun placement.
sky.set({
  clock: { date: '2026-09-22T15:30:00Z', paused: true },
  system: { home: { axialTilt: 23.4393 } }
})

const terrainStates = createMaterialStateUniforms()
const terrain = createPropsTerrainMesh(landscape, terrainStates)
scene.add(terrain)

const blenderPropsGroup = new THREE.Group()
blenderPropsGroup.name = 'BlenderPropsShowcase'
scene.add(blenderPropsGroup)
void loadBlenderAssets(BLENDER_PROP_IDS, { fallback: false }).then((templates) => {
  BLENDER_PROP_IDS.forEach((id, i) => {
    const tpl = templates.get(id)
    if (!tpl) return
    const x = G[0] + i * 7.5
    const z = G[1] - 12
    const inst = cloneBlenderTemplate(tpl)
    inst.position.set(x, H(x, z), z)
    blenderPropsGroup.add(inst)
  })
})

const spec = panels['threejs-props']
const decorate = structuredClone(spec.decorateRoads.target) as DecorateOptions
const props = await Props.create({
  scene,
  placements: placementsFor(decorate),
  nightNode: sky.uniforms.night
})

const roads = [
  new RoadPath({
    scene,
    height: urbanH,
    offset: 0.059,
    part: float(ROAD_PART.junction),
    points: [
      [C[0] - (jx + 0.08), C[1]],
      [C[0] + (jx + 0.08), C[1]]
    ],
    width: (jz + 0.08) * 2,
    verge: 0,
    surface: { centreLine: 'none', edgeLines: false, laneLines: false }
  }),
  new RoadPath({
    scene,
    height: urbanH,
    points: westPts,
    ...avenue,
    surface: { lanes: 2, centreLine: 'double', crosswalk: true, stopBar: true }
  }),
  new RoadPath({
    scene,
    height: urbanH,
    points: eastCtrl,
    ...avenue,
    surface: { lanes: 2, centreLine: 'double', crosswalk: true, stopBar: true }
  }),
  new RoadPath({
    scene,
    height: urbanH,
    points: northPts,
    ...street,
    surface: { centreLine: 'dashed', crosswalk: true, stopBar: true }
  }),
  new RoadPath({
    scene,
    height: urbanH,
    points: southPts,
    ...street,
    surface: { centreLine: 'dashed', wear: 0.8, cracks: 0.7, crosswalk: true, stopBar: true }
  }),
  new RoadPath({
    scene,
    height: H,
    offset: 0.09,
    verge: 1.5,
    points: rural,
    width: 5,
    surface: { surface: 'gravel', centreLine: 'none', edgeLines: false }
  }),
  new RoadPath({
    scene,
    height: H,
    offset: 0.09,
    verge: 1.4,
    points: dirtPts,
    width: 3.2,
    surface: { surface: 'dirt', width: 3.2, centreLine: 'none', edgeLines: false }
  })
]
const asphalt = roads[1].surface
const dirt = roads[6].surface

scene.add(createJunctionCornerSidewalks(juncGround, asphalt.material))
scene.add(createDirtJunctionApron(H, roads[5].object, roads[6].object, dirt.material))

const foliage = await createPropsFoliage({
  world,
  landscape,
  ruralWell,
  renderer,
  scene,
  camera,
  sun: sky.sun,
  initialPlacements: props.options.placements,
  impostors: false,
  onProgress: (f, d) => foliageTask.update(f, d)
})
foliageTask.done('Roadside foliage ready')
const { grass, scatter } = foliage
addEventListener('beforeunload', () => foliage.dispose())

const lampPool = createStreetLampPool(scene, props.options.placements)

const weather = { wetness: 0, snow: 0, burn: 0, damage: 0, night: 0 }
const applyWeather = () => {
  const states = { wetness: weather.wetness, snow: weather.snow, burn: weather.burn, damage: weather.damage }
  const n = weather.night
  sky.set({ lighting: { environmentIntensity: 0.06 + 0.34 * (1 - n) } })
  sky.setTimeOfDay(n <= 0 ? 15.5 : 18.0 + n * 5.0)
  sky.update(0)
  props.set({ states, night: sky.night })
  for (const r of roads) r.surface.set({ states })
  setMaterialStateUniforms(terrainStates, states)
  foliage.syncWeather(states, sky.sun)
  lampPool.update(sky.night, props.states.attribute, weather, camera, controls.target, true)
}
const damage = { instances: () => props.states, positions: () => props.positions }

const gui = createPanel([
  {
    name: 'threejs-props',
    classes: [
      classOf('Props', props, { ...props.options, placements: undefined }, specOptions(spec.Props)),
      classOf(
        'RoadSurface (avenue)',
        {
          set: (i: object) => {
            for (const r of roads.slice(0, 5)) r.surface.set(i)
          }
        },
        asphalt.options,
        specOptions(spec['RoadSurface (avenue)'])
      ),
      classOf('RoadSurface (dirt lane)', dirt, dirt.options, specOptions(spec['RoadSurface (dirt lane)'])),
      {
        name: 'decorateRoads',
        target: decorate as Record<string, any>,
        onChange: () => {
          const nextPlacements = placementsFor(decorate)
          props.set({ placements: nextPlacements })
          foliage.rebuildPropCells(nextPlacements)
          lampPool.rebuild(nextPlacements)
          lampPool.update(sky.night, props.states.attribute, weather, camera, controls.target, true)
        },
        ...specOptions(spec.decorateRoads)
      }
    ]
  }
])
const sandbox = gui.addFolder('weather')
for (const k of ['wetness', 'snow', 'burn', 'damage', 'night'] as const)
  sandbox.add(weather, k, 0, 1, 0.01).onChange(applyWeather)
sandbox.add(
  {
    'storm hits the rural road': () =>
      applyDamage({ instances: damage.instances(), positions: damage.positions() }, C[0] + 330, C[1] + 10, 90, 0.9)
  },
  'storm hits the rural road'
)
sandbox.add(
  {
    'fire at the junction': () =>
      applyDamage({ instances: damage.instances(), positions: damage.positions() }, C[0] + 20, C[1] - 20, 35, 1, 'burn')
  },
  'fire at the junction'
)
sandbox.add(
  {
    'flood the gallery': () =>
      applyDamage(
        { instances: damage.instances(), positions: damage.positions() },
        G[0] + 30,
        G[1] + 40,
        60,
        1,
        'wetness'
      )
  },
  'flood the gallery'
)
sandbox.add(
  { 'clear per-prop states': () => props.states.setAll({ wetness: 0, snow: 0, burn: 0, damage: 0 }) },
  'clear per-prop states'
)
sandbox.open()

const spots: Record<string, [number[], number[]]> = {
  street: [
    [C[0] + 18, H(C[0], C[1]) + 9.5, C[1] + 22],
    [C[0] + 2, H(C[0], C[1]) + 2.2, C[1] - 2]
  ],
  gallery: [
    [G[0] + 13, H(G[0] + 13, G[1] + 101) + 4.2, G[1] + 101],
    [G[0] + 8, H(G[0] + 8, G[1] + 85) + 1.4, G[1] + 85]
  ],
  rural: [
    [C[0] + 300, H(C[0] + 300, C[1] + 34) + 8.5, C[1] + 34],
    [C[0] + 328, H(C[0] + 328, C[1] + 9) + 1.8, C[1] + 9]
  ],
  pylons: [
    [C[0] - 10, H(C[0] - 10, C[1] + 320) + 22, C[1] + 320],
    [C[0] + 25, H(C[0] + 25, C[1] + 375) + 15, C[1] + 375]
  ]
}
const go = (name: string) => {
  const [p, t] = spots[name]
  camera.position.set(p[0], p[1], p[2])
  controls.target.set(t[0], t[1], t[2])
  controls.update()
  sky.update(0)
  foliage.update(true)
  setTreeEnvironment({ sun: sky.sun })
  lampPool.update(sky.night, props.states.attribute, weather, camera, controls.target, true)
}
document.querySelectorAll<HTMLElement>('[data-go]').forEach((a) => {
  a.onclick = () => go(a.dataset.go!)
})
Object.assign(window, {
  world,
  props,
  roads,
  scene,
  camera,
  sky,
  grass,
  scatter,
  go,
  weather,
  applyWeather,
  spots,
  G,
  C
})
applyWeather()
go('street')

const hud = document.getElementById('hud')!
let frames = 0,
  lastTick = performance.now(),
  last = lastTick
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - lastTick) / 1000)
  lastTick = now
  env.update(dt)
  foliage.update()
  setTreeEnvironment({ sun: sky.sun })
  lampPool.update(sky.night, props.states.attribute, weather, camera, controls.target)
  env.render()
  frames++
  if (now - last > 500) {
    const counts = new Map<string, number>()
    for (const p of props.options.placements) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1)
    let instances = 0
    for (const m of props.meshes.values()) instances += m.count
    hud.textContent = `${((frames * 1000) / (now - last)).toFixed(0)} fps · ${props.count} props · ${props.meshes.size} instanced meshes · ${instances} instances
${[...counts].map(([k, n]) => `${k} ${n}`).join(' · ')}
gallery rows (north → south): ${PROP_KIND_IDS.filter((k) => k !== 'pylon' && k !== 'power-pole').join(', ')}`
    frames = 0
    last = now
  }
})
