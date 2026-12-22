import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
  abs,
  attribute,
  clamp,
  float,
  floor,
  fract,
  fwidth,
  hash,
  max,
  mix,
  mx_noise_float,
  normalGeometry,
  positionGeometry,
  positionWorld,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import { RoadGraph, cloneBlenderTemplate, loadBlenderAssets } from 'threejs-city'
import { Grass } from 'threejs-grass'
import { ParticleLighting, ParticleSystem } from 'threejs-particles'
import { ROAD_PART, RoadSurface } from 'threejs-props'
import { Scatter, disposeLayers } from 'threejs-scatter'
import { createVegetationLayers, setTreeEnvironment, type VegetationSpecies } from 'threejs-trees'
import {
  applyContactAO,
  configureDirectionalShadow,
  createContactShadowDecal,
  glassFresnelColorNode,
  specularAARoughnessNode,
  worldMicroReliefNode
} from 'threejs-sky'
import { DEMO_GLOBE_RADIUS, createGlobeWorld } from '../../shared/globe'
import {
  createDemoWorld,
  createShaderWarmupDismiss,
  getDemoLoader,
  warmGrassAsync,
  yieldToMain
} from '../../shared/shared'
import {
  DEFAULT_VEHICLE,
  Fleet,
  Traffic,
  VEHICLE_KINDS,
  VEHICLE_TYPES,
  Vehicle,
  VehicleExhaust,
  WheelInteractors,
  circlePoints,
  defaultParams,
  fieldRoute,
  type FleetEnvironment,
  type FleetGroup,
  type VehicleType
} from 'threejs-vehicles'
import { Ocean, type WaveOptions } from 'threejs-water'
import {
  StateLook,
  applyMaterialStatesTo,
  createMaterialStateUniforms,
  type MaterialStateUniforms
} from 'threejs-weathering'
import { patch, type Ranges } from '../../shared/options-gui'
import { classOf, createPanel, type PanelClass } from '../../shared/panel'
import {
  FIELD,
  GALLERY_BAYS,
  GALLERY_ROWS,
  JUNCTION,
  SMOKE,
  createPlinthMaterials,
  createStudioTarmac,
  fieldMesh,
  isGallerySurfaceExcluded,
  junctionLoop,
  junctionMesh,
  perturbNormal,
  pullAway,
  rowPosition,
  skyEnvironment,
  smokeGroups,
  smokeMesh,
  threeQuarter
} from '../shared/vehicles-rows'
import { applyCleanChromeFromSearch, installDemoShot } from '../../shared/demo-shot'
import { detectWebGPU } from '../../shared/demo-world-config'

// threejs-vehicles sandbox. Default: a studio tarmac gallery of every vehicle type organized into
// real-scale and comparative scale zones, plus real-scale rows of the car lookalikes, pickups, trucks
// and tractors behind it (`?row=cars&focus=2` frames one exhibit in a ¾ view).
// `?scene`: a live scene with Sky, Ocean synced with Fleet waves, weathered textured ground & roads,
// windowed buildings, collision-avoiding Traffic on a road graph, a train, harbour boats, a carrier
// with parked jets, planes overhead, a rocket launch, and GPU VehicleExhaust, with weather & night toggles.
const params = new URLSearchParams(location.search)
applyCleanChromeFromSearch()
const hud = document.getElementById('hud')!
const loader = getDemoLoader({ title: 'threejs-vehicles' })
const rendererTask = loader.task('renderer', 15, 'Initializing WebGPU / WebGL2 renderer…')
loader.task('world', 45, 'Preparing world & terrain…')
const vehiclesTask = loader.task('vehicles', 40, 'Building vehicle fleet…')

const webgpu = await detectWebGPU(params)
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  alpha: false,
  reversedDepthBuffer: webgpu,
  forceWebGL: !webgpu
})
const pixelBudgetDpr = Math.max(1, Math.min(1.5, Math.sqrt(2_200_000 / Math.max(1, innerWidth * innerHeight))))
renderer.setPixelRatio(Math.min(devicePixelRatio, pixelBudgetDpr))
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 0.86
document.body.appendChild(renderer.domElement)
await renderer.init()
rendererTask.done('Renderer ready')

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.2, 350_000)
const controls = new OrbitControls(camera, renderer.domElement)
controls.enableDamping = true
controls.maxDistance = 350_000
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})

let nightHook: ((n: number) => void) | null = null

/** Day/night: delegates to the active `Sky` atmosphere. */
function setNight(n: number) {
  nightHook?.(n)
}

let frames = 0,
  fps = 0,
  lastFps = performance.now()
function tickFps() {
  frames++
  const now = performance.now()
  if (now - lastFps > 500) {
    fps = (frames * 1000) / (now - lastFps)
    frames = 0
    lastFps = now
  }
}

if (params.has('scene')) await liveScene()
else await gallery()

async function gallery() {
  const rowName = params.get('row')
  camera.position.set(8, 26, 36)
  controls.target.set(8, 2, -15)
  const env = await createDemoWorld({
    omit: ['vehicles', 'props', 'water'],
    renderer,
    scene,
    camera,
    controls,
    seed: 11,
    loading: { taskId: 'world', weight: 45, autoDone: false },
    flatPad: { radius: 580, falloff: 260, elevation: -0.65 },
    clearRadius: 0,
    exclude: (x, z) => isGallerySurfaceExcluded(x, z, false),
    grass: {
      detail: 'ambient',
      minAltitude: -10_000,
      maxAltitude: 10_000,
      maxDistance: 140,
      tileSize: 25,
      maxBladeHeight: 0.26
    },
    sky: {
      elevation: 32,
      azimuth: 52,
      shadowRange: rowName ? 80 : 190,
      shadowDistance: 350,
      clock: { date: '2026-06-21T14:30:00Z', paused: true },
      lighting: {
        shadows: true,
        lightDistance: 350,
        environmentIntensity: 0.65,
        environmentFacesPerFrame: 6,
        fogDensity: 0.00018,
        autoExposure: false
      },
      skyFog: true
    }
  })
  env.terrain?.update(48)
  const sky = env.sky!
  configureDirectionalShadow(sky.sun, {
    range: rowName ? 80 : 190,
    mapSize: 2048,
    near: 2,
    far: 850,
    radius: 2
  })
  nightHook = (n: number) => {
    env.setSun(THREE.MathUtils.lerp(32, -14, n), THREE.MathUtils.lerp(52, 220, n))
  }

  const galleryWeather = createMaterialStateUniforms()
  const galleryLook = new StateLook()
  scene.add(createStudioTarmac(galleryWeather, galleryLook))
  renderer.shadowMap.enabled = true
  const shared = structuredClone(DEFAULT_VEHICLE) as Record<string, any>
  shared.speed = 6
  for (const k of ['type', 'params', 'tint', 'heading']) delete shared[k]

  const { plinthMat, plinthTrimMat } = createPlinthMaterials()

  const vehicles = VEHICLE_TYPES.map((type, i) => {
    const v = new Vehicle(
      { ...shared, type, seed: i + 1, params: type === 'train' ? { wagons: 1 } : {} },
      { look: galleryLook }
    )
    v.fleet.set({ wakes: false })
    const bay = GALLERY_BAYS[type]
    const pivot = new THREE.Group()
    const holder = new THREE.Group()
    const plinthH = bay.plinthRadius ? 0.22 : 0
    if (bay.plinthRadius) {
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(bay.plinthRadius, bay.plinthRadius + 0.25, plinthH, 32),
        plinthMat
      )
      base.position.y = plinthH / 2
      base.receiveShadow = base.castShadow = true
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(bay.plinthRadius - 0.14, bay.plinthRadius - 0.02, 48).rotateX(-Math.PI / 2),
        plinthTrimMat
      )
      ring.position.y = plinthH + 0.004
      const plinthShadow = createContactShadowDecal({
        width: (bay.plinthRadius + 0.35) * 2.15,
        depth: (bay.plinthRadius + 0.35) * 2.15,
        opacity: 0.44,
        softness: 0.48,
        yOffset: 0.012
      })
      pivot.add(base, ring, plinthShadow)
    }
    pivot.position.set(bay.x, 0, bay.z)
    v.object.scale.setScalar(bay.scale)
    v.update(0)
    const box = new THREE.Box3().setFromObject(v.object)
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    v.object.position.set(-center.x, plinthH - box.min.y, -center.z)
    if (bay.plinthRadius) {
      const maxSpan = (bay.plinthRadius - 0.18) * 1.9
      const decal = createContactShadowDecal({
        width: Math.min(maxSpan, Math.max(0.6, size.x * 1.15)),
        depth: Math.min(maxSpan, Math.max(0.8, size.z * 1.1)),
        opacity: 0.46,
        softness: 0.56,
        yOffset: plinthH + 0.009
      })
      holder.add(decal)
    } else {
      const decal = createContactShadowDecal({
        width: Math.max(0.6, size.x * 1.18),
        depth: Math.max(0.9, size.z * 1.12),
        opacity: 0.52,
        softness: 0.58,
        yOffset: 0.012
      })
      holder.add(decal)
    }
    if (bay.yaw) holder.rotation.y = bay.yaw
    holder.add(v.object)
    pivot.add(holder)
    scene.add(pivot)
    return { v, pivot }
  })
  camera.position.set(8, 26, 36)
  controls.target.set(8, 2, -15)

  // Real-scale rows, facing the camera's side of the gallery (+z), wheels turning with `speed`.
  const rows = GALLERY_ROWS.map((row, r) =>
    row.items.map((item, i) => {
      const v = new Vehicle(
        { ...shared, type: item.type, params: item.params, seed: 11 + r * 17 + i },
        { look: galleryLook, contactShadow: true }
      )
      const [x, z] = rowPosition(r, i)
      v.object.position.set(x, 0, z)
      v.fleet.object.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.castShadow = o.receiveShadow = true
      })
      scene.add(v.object)
      return { v, item, x, z }
    })
  )
  // A road train on a loop through a large-radius junction: trailers off-track inside the kerb, not over it.
  scene.add(junctionMesh())
  const junction = new Fleet({
    seed: 4,
    groups: [
      {
        type: 'truck',
        count: 1,
        params: { trailers: 3, trailer: 'mixed', cab: 'conventional', sleeper: true },
        speed: [9, 9],
        route: { kind: 'path', points: junctionLoop().points, closed: true, smooth: 1 }
      }
    ]
  })
  scene.add(junction.object)
  // A tractor working a field in rows, its wheel footprints (the grass interactor data) marked on the soil.
  scene.add(fieldMesh())
  const field = new Fleet({
    seed: 2,
    groups: [
      {
        type: 'tractor',
        count: 1,
        params: { family: 'green', implement: 'seeder' },
        speed: [3.5, 3.5],
        route: fieldRoute(FIELD.center, FIELD.rows, FIELD.spacing, FIELD.length)
      }
    ]
  })
  scene.add(field.object)
  const prints = new WheelInteractors(field)
  const marks = new THREE.InstancedMesh(
    new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicNodeMaterial({ color: '#ffd24a', transparent: true, opacity: 0.35, depthWrite: false }),
    16
  )
  marks.frustumCulled = false
  scene.add(marks)
  const showPrints = () => {
    const m = new THREE.Matrix4()
    prints.interactors.forEach((it, i) =>
      marks.setMatrixAt(
        i,
        m
          .makeScale(it.radius, 1, it.radius)
          .setPosition(it.object.position.x, it.object.position.y + 0.06, it.object.position.z)
      )
    )
    marks.count = prints.interactors.length
    marks.instanceMatrix.needsUpdate = true
  }
  // Smoke and exhaust: a steam and a diesel train, a truck pulling away, cars in cold, humid air.
  scene.add(smokeMesh())
  const smoke = new Fleet({ seed: 3, groups: smokeGroups() })
  scene.add(smoke.object)
  const exhaust = new VehicleExhaust(smoke, { temperature: -4, humidity: 0.85 })
  const focus = (r: number, i: number, side = 1) => {
    const { v, x, z } = rows[r][i]
    const m = v.fleet.sim.models[0]
    const view = threeQuarter(x, z, m.size[2], m.size[1], side)
    camera.position.set(...view.position)
    controls.target.set(...view.target)
  }
  if (rowName === 'smoke') {
    camera.position.set(SMOKE.center[0] + 70, 32, SMOKE.center[2] - 95)
    controls.target.set(SMOKE.center[0], 4, SMOKE.center[2] - 20)
  } else if (rowName === 'field') {
    camera.position.set(FIELD.center[0] + 40, 30, FIELD.center[2] - 55)
    controls.target.set(FIELD.center[0], 0, FIELD.center[2] - 10)
  } else if (rowName === 'junction') {
    const [x0, z0] = JUNCTION.min
    camera.position.set(x0 - 45, 38, z0 - 40)
    controls.target.set(x0 + 25, 0, z0 + 25)
  } else if (rowName) {
    const r = Math.max(
      0,
      GALLERY_ROWS.findIndex((row) => row.name === rowName)
    )
    const i = params.has('focus') ? Number(params.get('focus')) : -1
    if (i >= 0) focus(r, i, Number(params.get('side') ?? 1))
    else {
      const [x0, z] = rowPosition(r, 0),
        [x1] = rowPosition(r, GALLERY_ROWS[r].items.length - 1)
      camera.position.set((x0 + x1) / 2 + 4, 6, z + Math.abs(x1 - x0) * 0.9 + 6)
      controls.target.set((x0 + x1) / 2, 0.8, z)
    }
  }
  controls.update()
  for (let i = 0; i < 5; i++) {
    env.scatter?.update(16)
    await yieldToMain()
  }
  await warmGrassAsync(env.grass, 180)
  const all = {
    set: (input: any) => {
      for (const { v } of vehicles) {
        v.set(input)
        v.fleet.set({ wakes: false })
      }
      for (const { v } of rows.flat()) {
        v.set(input)
        v.fleet.set({ wakes: false })
      }
      const st = input?.states
      if (st) {
        if (st.wetness !== undefined) galleryWeather.wetness.value = st.wetness
        if (st.snow !== undefined) galleryWeather.snow.value = st.snow
        if (st.burn !== undefined) galleryWeather.burn.value = st.burn
        if (st.damage !== undefined) galleryWeather.damage.value = st.damage
      }
    }
  }
  const ui = { turntable: !rowName, night: 0 }
  const classes: PanelClass[] = [
    classOf('exhaust (smoke scene)', exhaust, structuredClone(exhaust.settings) as Record<string, any>, {
      ranges: {
        capacity: [1000, 50000, 100],
        maxDistance: [50, 2000, 10],
        maxVents: [8, 1024, 1],
        temperature: [-30, 40, 0.5],
        humidity: [0, 1],
        intensity: [0, 4],
        wind: [-10, 10, 0.1],
        life: [0.5, 15, 0.1],
        rate: [0, 200, 1],
        size: [0.05, 4],
        opacity: [0, 1],
        tint: [0, 1],
        heat: [0, 3],
        speed: [0, 20, 0.1]
      },
      arrays: true
    }),
    classOf('all vehicles', all, shared, {
      ranges: {
        speed: [0, 30],
        lights: [0, 1],
        crumple: [0, 0.5],
        period: [20, 300, 1],
        seed: [1, 100, 1],
        wetness: [0, 1],
        snow: [0, 1],
        burn: [0, 1],
        damage: [0, 1],
        heat: [0, 1]
      }
    }),
    ...VEHICLE_TYPES.map((type, i) => {
      const defs = VEHICLE_KINDS[type].params
      const ranges: Ranges = Object.fromEntries(
        Object.entries(defs).flatMap(([k, d]) =>
          d.type === 'number' ? [[k, [d.min, d.max, d.step ?? 0.01] as [number, number, number]]] : []
        )
      )
      const choices = Object.fromEntries(
        Object.entries(defs).flatMap(([k, d]) => (d.type === 'choice' ? [[k, d.options]] : []))
      )
      return {
        name: type,
        target: { ...defaultParams(type), tint: '' },
        onChange: (path: string[], value: unknown) => {
          vehicles[i].v.set(path[0] === 'tint' ? { tint: String(value) } : { params: patch(path, value) as any })
          vehicles[i].v.fleet.set({ wakes: false })
        },
        ranges,
        choices
      } satisfies PanelClass
    })
  ]
  const gui = createPanel([{ name: 'threejs-vehicles', classes }], { title: 'threejs-vehicles' })
  const sandbox = gui.addFolder('sandbox')
  sandbox.add(ui, 'turntable')
  sandbox.add(ui, 'night', 0, 1, 0.01).onChange((n: number) => {
    setNight(n)
    all.set({ lights: n })
    junction.set({ lights: n })
    field.set({ lights: n })
    smoke.set({ lights: n })
  })
  const goto = { row: GALLERY_ROWS.some((r) => r.name === rowName) ? rowName! : GALLERY_ROWS[0].name, exhibit: 0 }
  const jump = () =>
    focus(
      GALLERY_ROWS.findIndex((r) => r.name === goto.row),
      Math.min(goto.exhibit, GALLERY_ROWS.find((r) => r.name === goto.row)!.items.length - 1)
    )
  sandbox
    .add(
      goto,
      'row',
      GALLERY_ROWS.map((r) => r.name)
    )
    .onChange(jump)
  sandbox.add(goto, 'exhibit', 0, 7, 1).onChange(jump)
  const blenderRvs = new THREE.Group()
  blenderRvs.name = 'BlenderRVs'
  scene.add(blenderRvs)
  const blenderRvIds = ['rv-motorhome-sand', 'rv-motorhome-white', 'rv-travel-trailer', 'rv-aluminium-caravan'] as const
  const blenderRvsReady = loadBlenderAssets(blenderRvIds, { fallback: false }).then((templates) => {
    blenderRvIds.forEach((id, i) => {
      const tpl = templates.get(id)
      if (!tpl) return
      const inst = cloneBlenderTemplate(tpl)
      inst.position.set(-24 + i * 16, 0, -46)
      blenderRvs.add(inst)
      const rvBox = new THREE.Box3().setFromObject(inst)
      const rvSize = rvBox.getSize(new THREE.Vector3())
      const rvCenter = rvBox.getCenter(new THREE.Vector3())
      const rvShadow = createContactShadowDecal({
        width: Math.max(1.2, rvSize.x * 1.14),
        depth: Math.max(2.0, rvSize.z * 1.1),
        opacity: 0.5,
        softness: 0.56,
        yOffset: 0.012
      })
      rvShadow.position.set(rvCenter.x, 0.012, rvCenter.z)
      blenderRvs.add(rvShadow)
    })
  })
  await blenderRvsReady
  await warmGrassAsync(env.grass, 200)
  vehiclesTask.done('Vehicles gallery ready')
  Object.assign(window, {
    vehicles,
    rows,
    junction,
    field,
    prints,
    smoke,
    exhaust,
    scene,
    camera,
    controls,
    renderer,
    focus,
    all
  })
  installDemoShot({ camera, controls, scene, renderer, extras: { focus, blenderRvs } })
  const loaderDismiss = createShaderWarmupDismiss(loader, renderer, 5)
  let last = performance.now()
  renderer.setAnimationLoop(() => {
    const now = performance.now(),
      dt = Math.min(0.1, (now - last) / 1000)
    last = now
    controls.update()
    env.update(dt)
    for (const { v, pivot } of vehicles) {
      if (ui.turntable) pivot.rotation.y += dt * 0.3
      v.update(dt)
    }
    for (const { v } of rows.flat()) v.update(dt)
    junction.update(dt)
    field.update(dt)
    prints.update()
    showPrints()
    pullAway(smoke)
    smoke.update(dt)
    exhaust.update(renderer, dt, camera)
    loaderDismiss.beforeRender()
    env.render()
    loaderDismiss.afterRender()
    tickFps()
    hud.textContent = `${fps.toFixed(0)} fps · ${VEHICLE_TYPES.length} vehicle types · real-scale land bays, scale-model plinths & rows\nstudio tarmac apron · one InstancedMesh per part, shared material`
  })
}

async function liveScene() {
  const SHORE = 350
  const SEA_LEVEL = -1.0
  const X0 = -820,
    Z0 = -260,
    N = 7,
    S = 75
  const pad: [number, number, number] = [-200, 0, 700]

  // Shared weathering state look & uniforms across terrain, roads, buildings and vehicles.
  const look = new StateLook()
  const groundWeather = createMaterialStateUniforms()

  const world = createGlobeWorld({ seaLevel: SEA_LEVEL, flatPad: { radius: 950, falloff: 400, elevation: -3 } })
  const origin = world.frame.origin

  const demoWorld = await createDemoWorld({
    omit: ['terrain', 'vehicles', 'water', 'props', 'trees', 'scatter', 'grass'],
    renderer,
    scene,
    camera,
    controls,
    world,
    loading: { taskId: 'world', weight: 45, autoDone: false },
    sky: {
      elevation: 34,
      azimuth: 145,
      shadowRange: 450,
      shadowDistance: 450,
      shadowMapSize: 2048,
      clock: { date: '2026-06-21T14:30:00Z', paused: true },
      lighting: {
        shadows: true,
        lightDistance: 450,
        environmentIntensity: 0.65,
        environmentFacesPerFrame: 6,
        fogDensity: 0.00018,
        autoExposure: false
      },
      skyFog: true
    }
  })
  const sky = demoWorld.sky!
  const calibrateLiveShadows = (viewName: string) => {
    const mapSize = demoWorld.isWebGPU ? 4096 : 2048
    if (viewName === 'carrier') {
      configureDirectionalShadow(sky.sun, {
        range: 210,
        mapSize,
        near: 10,
        far: 950,
        radius: 2,
        bias: -0.0014,
        normalBias: 0.05
      })
    } else if (viewName === 'car park') {
      configureDirectionalShadow(sky.sun, { range: 95, mapSize, near: 10, far: 900, radius: 2 })
    } else if (viewName === 'train' || viewName === 'launch pad' || viewName === 'rocket') {
      configureDirectionalShadow(sky.sun, { range: 185, mapSize, near: 10, far: 950, radius: 2 })
    } else {
      configureDirectionalShadow(sky.sun, { range: 320, mapSize, near: 10, far: 1100, radius: 2 })
    }
  }
  calibrateLiveShadows('town')

  // --- Weathered coastal terrain: flat under town/rail/pad, rolling inland hills, sloping beach into Ocean.
  const terrainHeight = (x: number, z: number) => {
    // Keep town, car park, railway oval and rocket pad strictly level at y = 0.
    const inTown = x > -1060 && x < -150 && z > -390 && z < 320
    const nearPad = Math.hypot(x - pad[0], z - pad[2]) < 115
    const shoreDrop = Math.max(0, Math.min(1, (x - (SHORE - 20)) / 95))
    if (shoreDrop > 0) {
      const beach = shoreDrop * shoreDrop * (3 - 2 * shoreDrop) * -5.5
      const shelf = Math.max(0, Math.min(1, (x - (SHORE + 50)) / 350))
      return beach - shelf * shelf * (3 - 2 * shelf) * 16.5
    }
    if (inTown || nearPad) return 0
    const fadeTown = Math.min(1, Math.max(0, (Math.max(-1060 - x, x + 150, -390 - z, z - 320) || 0) / 160))
    const fadePad = Math.min(1, Math.max(0, (Math.hypot(x - pad[0], z - pad[2]) - 115) / 140))
    const fadeShore = Math.min(1, Math.max(0, (SHORE - 20 - x) / 140))
    const farDist = Math.max(0, -1060 - x, x + 150, -450 - z, z - 850)
    const farScale = Math.min(1, farDist / 1800)
    const distantRidge =
      farScale *
      (22 + Math.sin(x * 0.0009 + 0.7) * Math.cos(z * 0.0008 - 0.4) * 18 + Math.cos(x * 0.0021 - z * 0.0017) * 9)
    const hills =
      (Math.sin(x * 0.0028) * Math.cos(z * 0.0024) * 7 + Math.sin(x * 0.007 + z * 0.005) * 2.5 + 3.5 + distantRidge) *
      fadeTown *
      fadePad *
      fadeShore
    return Math.max(0, hills)
  }
  const terrain = coastalTerrain(terrainHeight, SHORE, pad, [X0 - 60, Z0 + 120], groundWeather, look)
  scene.add(terrain)

  // Shared wave spectrum synced between threejs-water Ocean and threejs-vehicles Fleet.
  const waves: WaveOptions = {
    count: 12,
    seed: 3,
    amplitude: 0.4,
    wavelength: [1.8, 36],
    direction: [1, 0.4],
    spread: 0.85,
    choppiness: 0.6,
    speed: 1
  }
  const ocean = await Ocean.create({
    camera,
    renderer,
    sun: sky.sun,
    seaLevel: SEA_LEVEL,
    origin,
    radius: DEMO_GLOBE_RADIUS,
    waves,
    range: 20000,
    whitecaps: 0.35,
    environment: scene.environment
  })
  scene.add(ocean.object)

  // Town: a 7 x 7 orthogonal RoadGraph with non-overlapping RoadSurface intersections & sidewalks.
  const graph = new RoadGraph(70)
  const ids: number[] = []
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) ids.push(graph.addNode(X0 + i * S, Z0 + j * S))
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const main = i === 3 || j === 3
      if (i < N - 1) graph.addEdge(ids[j * N + i], ids[j * N + i + 1], main ? 'primary' : 'minor', main ? 12 : 8, 2)
      if (j < N - 1) graph.addEdge(ids[j * N + i], ids[(j + 1) * N + i], main ? 'primary' : 'minor', main ? 12 : 8, 2)
    }
  const roadSurface = new RoadSurface(
    { wear: 0.45, cracks: 0.35, patches: 0.3 },
    {
      halfWidth: attribute('roadData', 'vec4').x,
      lanes: attribute('roadData', 'vec4').y,
      centreLine: attribute('roadData', 'vec4').z,
      states: {
        wetness: groundWeather.wetness,
        snow: groundWeather.snow,
        burn: groundWeather.burn,
        damage: groundWeather.damage
      },
      look
    }
  )
  scene.add(roadMesh(graph, roadSurface))

  const buildingNight = uniform(0)
  scene.add(blocks(X0, Z0, S, N, buildingNight, groundWeather, look))

  // Paved car park & launchpad concrete aprons so vehicles stand on real tarmac/concrete.
  const apronRelief = worldMicroReliefNode({
    macroScale: 0.22,
    grainScale: 6.0,
    albedoContrast: 0.14,
    roughnessContrast: 0.1,
    fadeStart: 18,
    fadeEnd: 160
  })
  const apronBase = new THREE.Color('#3b3e42')
  const apronMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 })
  apronMat.colorNode = vec3(apronBase.r, apronBase.g, apronBase.b).mul(apronRelief.albedoMod)
  apronMat.roughnessNode = specularAARoughnessNode(clamp(float(0.9).add(apronRelief.roughnessMod), 0.25, 0.98), 0.3)
  apronMat.normalNode = perturbNormal(apronRelief.bumpHeight, 0.016)
  applyMaterialStatesTo(
    apronMat,
    {
      wetness: groundWeather.wetness,
      snow: groundWeather.snow,
      burn: groundWeather.burn,
      damage: groundWeather.damage
    },
    { look }
  )
  const carParkPad = new THREE.Mesh(new THREE.PlaneGeometry(58, 24).rotateX(-Math.PI / 2), apronMat)
  carParkPad.position.set(X0 - 38, 0.02, Z0 + 120)
  carParkPad.receiveShadow = true
  const padMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0.02 })
  {
    const wp = positionWorld
    const padRelief = worldMicroReliefNode({
      macroScale: 0.16,
      grainScale: 4.5,
      albedoContrast: 0.14,
      roughnessContrast: 0.1,
      fadeStart: 22,
      fadeEnd: 220
    })
    const dx = wp.x.sub(pad[0]),
      dz = wp.z.sub(pad[2])
    const dist = dx.mul(dx).add(dz.mul(dz)).sqrt()
    const scorch = smoothstep(32, 4, dist)
    const rim = smoothstep(45.2, 45.7, dist)
    const joints = max(
      float(1).sub(smoothstep(0.03, 0.09, abs(fract(dx.div(6).add(0.5)).sub(0.5)).mul(6))),
      float(1).sub(smoothstep(0.03, 0.09, abs(fract(dz.div(6).add(0.5)).sub(0.5)).mul(6)))
    )
    const grain = mx_noise_float(wp.mul(0.8)).mul(0.05)
    const innerCol = mix(vec3(0.32, 0.34, 0.36), vec3(0.14, 0.145, 0.15), scorch)
      .add(grain)
      .mul(float(1).sub(joints.mul(0.22)))
    padMat.colorNode = mix(innerCol, vec3(0.52, 0.53, 0.54).add(grain.mul(0.6)), rim).mul(padRelief.albedoMod)
    padMat.roughnessNode = specularAARoughnessNode(
      clamp(float(0.88).add(joints.mul(0.06)).add(padRelief.roughnessMod), 0.2, 0.98),
      0.32
    )
    padMat.normalNode = perturbNormal(padRelief.bumpHeight, 0.015)
  }
  applyMaterialStatesTo(
    padMat,
    {
      wetness: groundWeather.wetness,
      snow: groundWeather.snow,
      burn: groundWeather.burn,
      damage: groundWeather.damage
    },
    { look }
  )
  const launchApron = new THREE.Mesh(new THREE.CylinderGeometry(48, 50, 0.36, 64), padMat)
  launchApron.position.set(pad[0], -0.15, pad[2])
  launchApron.receiveShadow = true
  scene.add(carParkPad, launchApron)

  // Railway: an oval round the town.
  const rail = circlePoints([X0 + (S * (N - 1)) / 2, 0.14, Z0 + (S * (N - 1)) / 2], 1, 64).map(([x, y, z]) => {
    const cx = X0 + (S * (N - 1)) / 2,
      cz = Z0 + (S * (N - 1)) / 2
    return [cx + (x - cx) * 420, y, cz + (z - cz) * 330] as [number, number, number]
  })
  scene.add(railMesh(rail))

  // Ambient grass + Plains/Utah outskirts scatter strictly clear of roads, sidewalks, buildings, pads, rail & ocean.
  const bldgBoxes: [number, number, number, number][] = []
  for (let j = 0; j < N - 1; j++) {
    for (let i = 0; i < N - 1; i++) {
      for (let q = 0; q < 4; q++) {
        const seed = i * 17 + j * 31 + q * 7
        const w = S * (0.24 + (seed % 5) * 0.012)
        const d = S * (0.24 + ((seed + 2) % 5) * 0.012)
        const cx = X0 + (i + 0.5) * S + ((q % 2) - 0.5) * S * 0.4
        const cz = Z0 + (j + 0.5) * S + (Math.floor(q / 2) - 0.5) * S * 0.4
        bldgBoxes.push([cx - w / 2, cx + w / 2, cz - d / 2, cz + d / 2])
      }
    }
  }
  const edgeSegs = graph.edges.map((e) => {
    const a = graph.nodes[e.a],
      b = graph.nodes[e.b]
    const dx = b.x - a.x,
      dz = b.z - a.z
    return { ax: a.x, az: a.z, dx, dz, invL2: 1 / (dx * dx + dz * dz || 1), hw: e.width / 2 + 2.0 }
  })
  const railSegs = rail.map((p, idx) => {
    const q = rail[(idx + 1) % rail.length]
    const dx = q[0] - p[0],
      dz = q[2] - p[2]
    return { ax: p[0], az: p[2], dx, dz, invL2: 1 / (dx * dx + dz * dz || 1) }
  })
  const isLiveExcluded = (x: number, z: number, isTall: boolean) => {
    if (x > SHORE - 26 || terrainHeight(x, z) < -0.05) return true
    if (x >= X0 - 74 && x <= X0 - 5 && z >= Z0 + 104 && z <= Z0 + 136) return true
    if (Math.hypot(x - pad[0], z - pad[2]) < 56) return true
    const bPad = isTall ? 3.5 : 1.6
    for (const [x0, x1, z0, z1] of bldgBoxes) {
      if (x >= x0 - bPad && x <= x1 + bPad && z >= z0 - bPad && z <= z1 + bPad) return true
    }
    const rPad = isTall ? 2.8 : 1.1
    for (const s of edgeSegs) {
      const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) * s.invL2))
      if (Math.hypot(x - (s.ax + s.dx * t), z - (s.az + s.dz * t)) < s.hw + rPad) return true
    }
    const railPad = isTall ? 6.5 : 4.2
    for (const s of railSegs) {
      const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) * s.invL2))
      if (Math.hypot(x - (s.ax + s.dx * t), z - (s.az + s.dz * t)) < railPad) return true
    }
    if (isTall && x >= X0 - 18 && x <= X0 + (N - 1) * S + 18 && z >= Z0 - 18 && z <= Z0 + (N - 1) * S + 18) {
      return true
    }
    return false
  }

  const liveGrass = await Grass.create({
    camera,
    scene,
    renderer,
    terrain: (x, z) => (isLiveExcluded(x, z, false) ? NaN : terrainHeight(x, z)),
    density: (x, z) => (isLiveExcluded(x, z, false) ? 0 : 0.75),
    detail: 'ambient',
    preset: 'kentuckyBluegrass',
    tileSize: 25,
    maxDistance: 165,
    maxBladeHeight: 0.24,
    cameraClearance: 2.5,
    castShadow: false,
    receiveShadow: true,
    sun: sky.sun
  })
  const baseLiveGrassColor = new THREE.Color(liveGrass.settings.baseColor)
  const tipLiveGrassColor = new THREE.Color(liveGrass.settings.tipColor)
  const baseLiveGrassHeight = liveGrass.settings.bladeHeight

  const liveVegSpecies: VegetationSpecies[] = [
    {
      name: 'sagebrush',
      density: 0.42,
      group: 'shrub',
      spacing: 3.0,
      cluster: { scale: 45, threshold: 0.38, strength: 0.72 }
    },
    {
      name: 'rabbitbrush',
      density: 0.34,
      group: 'shrub',
      spacing: 3.0,
      cluster: { scale: 40, threshold: 0.42, strength: 0.7 }
    },
    {
      name: 'bunchgrass',
      density: 0.48,
      group: 'understory',
      spacing: 2.2,
      cluster: { scale: 28, threshold: 0.36, strength: 0.72 }
    },
    {
      name: 'savannahGrass',
      density: 0.4,
      group: 'understory',
      spacing: 2.2,
      cluster: { scale: 30, threshold: 0.4, strength: 0.7 }
    },
    {
      name: 'juniper',
      density: 0.28,
      group: 'aridWoodland',
      spacing: 7.5,
      cluster: { scale: 76, threshold: 0.44, strength: 0.76 }
    },
    {
      name: 'scrubOak',
      density: 0.3,
      group: 'aridWoodland',
      spacing: 6.5,
      cluster: { scale: 68, threshold: 0.42, strength: 0.74 }
    },
    {
      name: 'oak',
      density: 0.24,
      group: 'broadleaf',
      spacing: 11.0,
      cluster: { scale: 95, threshold: 0.44, strength: 0.78 }
    },
    {
      name: 'cottonwood',
      density: 0.2,
      group: 'broadleaf',
      spacing: 11.0,
      cluster: { scale: 95, threshold: 0.46, strength: 0.78 }
    },
    { name: 'boulder', density: 0.1 },
    { name: 'rock', density: 0.16 }
  ]
  const liveVegLayers = await createVegetationLayers({
    species: liveVegSpecies,
    variants: 1,
    seed: 5,
    simplifiedDetail: 0.35,
    castShadow: true,
    renderer: null,
    lodDistances: [160, 400, 900],
    density: (name, x, z) => {
      if (x < -1900 || x > SHORE - 26 || z < -1100 || z > 1200) return 0
      const isTall = name === 'juniper' || name === 'scrubOak' || name === 'oak' || name === 'cottonwood'
      if (isLiveExcluded(x, z, isTall)) return 0
      if (isTall) {
        const dTownCam = Math.hypot(x - (X0 + S * 3 + 78), z - (Z0 + S * 4 + 124))
        const dPadCam = Math.hypot(x - (pad[0] - 135), z - (pad[2] + 150))
        if (dTownCam < 22 || dPadCam < 22) return 0
        return terrainHeight(x, z) > 0.6 ? 0.52 : 0.34
      }
      const inGrid = x >= X0 - 12 && x <= X0 + (N - 1) * S + 12 && z >= Z0 - 12 && z <= Z0 + (N - 1) * S + 12
      if (inGrid) return name === 'bunchgrass' || name === 'savannahGrass' ? 0.38 : name === 'sagebrush' ? 0.16 : 0
      return 0.6
    }
  })
  const liveScatter = Scatter.create({
    camera,
    scene,
    terrain: terrainHeight,
    layers: liveVegLayers,
    seed: 5,
    maxDistance: 900
  })
  addEventListener('beforeunload', () => {
    liveGrass.dispose()
    liveScatter.dispose()
    disposeLayers(liveVegLayers)
  })

  // Collision-avoiding ambient Traffic on the town road network.
  const traffic = new Traffic(
    {
      seed: 1,
      max: Number(params.get('cars') ?? 160),
      innerRadius: 0,
      outerRadius: 550,
      spawnRate: 240,
      population: 0.9,
      parked: 0.14
    },
    { roads: graph, height: () => 0.05, look }
  )
  // Warm up traffic with camera looking straight up so all town streets sit out of frustum and fill densely.
  const warmupCam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 3000)
  warmupCam.position.set(X0 + S * 3, 20, Z0 + S * 3)
  warmupCam.lookAt(X0 + S * 3, 1000, Z0 + S * 3)
  warmupCam.updateMatrixWorld()
  warmupCam.updateProjectionMatrix()
  for (let i = 0; i < 180; i++) traffic.update(1 / 30, warmupCam)
  traffic.set({ innerRadius: 15, outerRadius: 2500, spawnRate: 55 })
  scene.add(traffic.object)

  // Named group indices for rail, sea, air, space and parked cars in the non-road Fleet.
  const TRAIN_GROUP = 0
  const CARRIER_GROUP = 5
  const ROCKET_GROUP = 10
  const groups: FleetGroup[] = [
    { type: 'train', count: 1, params: { wagons: 8, cargo: 'mixed' }, route: { kind: 'path', points: rail } },
    { type: 'fishing-boat', count: 5, route: { kind: 'circle', center: [SHORE + 260, SEA_LEVEL, -300], radius: 170 } },
    {
      type: 'speedboat',
      count: 6,
      route: { kind: 'circle', center: [SHORE + 420, SEA_LEVEL, 150], radius: 260, clockwise: true }
    },
    {
      type: 'hovercraft',
      count: 2,
      route: {
        kind: 'path',
        points: [
          [SHORE + 60, SEA_LEVEL, -900],
          [SHORE + 60, SEA_LEVEL, 900]
        ],
        closed: false
      }
    },
    {
      type: 'cruise-liner',
      count: 1,
      route: { kind: 'circle', center: [SHORE + 1450, SEA_LEVEL, -900], radius: 650 }
    },
    {
      type: 'aircraft-carrier',
      count: 1,
      route: { kind: 'circle', center: [SHORE + 2400, SEA_LEVEL, 1400], radius: 1300, clockwise: true }
    },
    { type: 'fighter-jet', count: 6, route: { kind: 'host', group: CARRIER_GROUP } },
    { type: 'airplane', count: 3, route: { kind: 'circle', center: [0, 650, 0], radius: 2600 } },
    {
      type: 'airplane',
      count: 2,
      params: { style: 'light' },
      route: { kind: 'circle', center: [-500, 220, 200], radius: 700, clockwise: true }
    },
    { type: 'fighter-jet', count: 3, route: { kind: 'circle', center: [1500, 420, 500], radius: 1300 } },
    {
      type: 'rocket',
      count: 1,
      route: { kind: 'pad', position: pad, heading: Math.PI / 2, period: 90, delay: -21.6, countdown: 20 }
    },
    // A car park west of town: parked cars collect snow that moving traffic sheds.
    {
      type: 'car',
      count: 14,
      variants: 6,
      speed: [0, 0],
      route: { kind: 'static', position: [X0 - 60, 0.05, Z0 + 120], heading: Math.PI / 2, spacing: 3.4 }
    }
  ]
  const fleet = new Fleet(
    {
      seed: 1,
      groups,
      waves,
      rocket: { accel: 6, turn: 3500, separation: [28, 55], fallTime: 35 }
    },
    { roads: graph, height: () => 0.05, look }
  )
  scene.add(fleet.object)

  // GPU particle exhaust for both road traffic and trains/ships.
  const trafficExhaust = new VehicleExhaust(traffic.fleet, {
    temperature: 6,
    humidity: 0.72,
    maxVents: 192,
    maxDistance: 450
  })
  const fleetExhaust = new VehicleExhaust(fleet, {
    temperature: 6,
    humidity: 0.72,
    maxVents: 64,
    maxDistance: 700
  })

  // Billowing sunlit launchpad deluge/exhaust steam cloud via threejs-particles.
  const padLighting = new ParticleLighting().fromScene(scene)
  const padSteam = new ParticleSystem({
    seed: 17,
    capacity: 320,
    rate: 95,
    maxPerFrame: 32,
    life: [2.2, 4.2],
    lighting: padLighting,
    emitter: {
      shape: 'disc',
      position: [pad[0], 1.6, pad[2]],
      size: [9, 1.5, 9],
      velocity: [0, 3.2, 0],
      spread: 15,
      temperature: [380, 560]
    },
    forces: {
      gravity: 0,
      buoyancy: 0.55,
      ambientTemperature: 280,
      cooling: 0.4,
      wind: [1.5, 0, 0.8],
      windShear: 0.15,
      drag: 1.25,
      turbulence: 2.2,
      turbulenceScale: 5,
      turbulenceSpeed: 0.5
    },
    curves: {
      size: [0.55, 1.1, 1.65, 2.1],
      opacity: [0, 0.55, 0.42, 0],
      color: ['#fff6ea', '#ebe6de', '#dcdad6', '#cfd2d6']
    },
    render: {
      shading: 'smoke',
      blending: 'alpha',
      size: 11,
      sizeRandom: [0.75, 1.3],
      sort: true,
      softness: 0.7,
      detail: 0.75,
      detailDistance: 350,
      absorption: 1.4,
      anisotropy: 0.45,
      silverLining: 0.65,
      albedo: ['#f4f2ee', '#66635e']
    }
  })
  padSteam.object.renderOrder = 1
  scene.add(padSteam.object)
  for (let i = 0; i < 40; i++) padSteam.update(renderer, 1 / 20, camera)

  // Shadows centre on the camera automatically (the sky ignores orbit targets, common 105).
  renderer.shadowMap.enabled = true

  // Weather toggles: rain and snow exposure, a wildfire across the main street, a storm-damage zone.
  const ui = {
    view: 'town',
    rain: false,
    snowfall: false,
    wildfire: false,
    storm: false,
    night: 0,
    wet: false,
    snowy: false,
    burnt: false,
    damaged: false,
    onFire: false
  }
  const fireAt = [X0 + S * 3, Z0 + S * 3.5] as const
  const fireMarker = new THREE.Mesh(
    new THREE.CircleGeometry(45, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicNodeMaterial({ color: '#2a160c', transparent: true, opacity: 0.6, depthWrite: false })
  )
  fireMarker.position.set(fireAt[0], 0.12, fireAt[1])
  fireMarker.visible = false
  scene.add(fireMarker)
  const stormAt = [X0 + S * 5, Z0 + S * 1] as const
  const env: FleetEnvironment = {}
  const syncEnv = () => {
    env.fire = ui.wildfire ? { heatAt: (x, z) => (Math.hypot(x - fireAt[0], z - fireAt[1]) < 45 ? 1 : 0) } : undefined
    env.field = ui.storm
      ? {
          sample: (x, z) => ({
            wetness: 0,
            snow: 0,
            burn: 0,
            damage: Math.hypot(x - stormAt[0], z - stormAt[1]) < 80 ? 0.85 : 0
          })
        }
      : undefined
    fireMarker.visible = ui.wildfire
    const exposure = { rain: ui.rain ? 1 : 0, snowfall: ui.snowfall ? 1 : 0 }
    fleet.set({ exposure })
    traffic.fleet.set({ exposure })
  }
  const tmpGrassBase = new THREE.Color()
  const tmpGrassTip = new THREE.Color()
  const charGrassColor = new THREE.Color('#1b1612')
  const snowGrassColor = new THREE.Color('#e2e9f2')
  const syncLiveGrassWeather = (wet: number, snow: number, burn: number) => {
    tmpGrassBase.copy(baseLiveGrassColor)
    tmpGrassTip.copy(tipLiveGrassColor)
    if (wet > 0) {
      tmpGrassBase.multiplyScalar(1 - 0.35 * wet)
      tmpGrassTip.multiplyScalar(1 - 0.35 * wet)
    }
    if (burn > 0) {
      tmpGrassBase.lerp(charGrassColor, burn * 0.9)
      tmpGrassTip.lerp(charGrassColor, burn * 0.9)
    }
    if (snow > 0) {
      const sAmt = Math.min(1, snow * 1.1)
      tmpGrassBase.lerp(snowGrassColor, sAmt)
      tmpGrassTip.lerp(snowGrassColor, sAmt)
    }
    liveGrass.set({
      baseColor: `#${tmpGrassBase.getHexString()}`,
      tipColor: `#${tmpGrassTip.getHexString()}`,
      bladeHeight: baseLiveGrassHeight * (1 - snow * 0.55)
    })
  }

  const setStates = () => {
    const states = {
      wetness: ui.wet ? 1 : 0,
      snow: ui.snowy ? 0.9 : 0,
      burn: ui.burnt ? 0.8 : 0,
      damage: ui.damaged ? 0.7 : 0,
      heat: ui.onFire ? 1 : 0
    }
    fleet.set({ states })
    traffic.fleet.set({ states })
    groundWeather.wetness.value = states.wetness
    groundWeather.snow.value = states.snow
    groundWeather.burn.value = states.burn
    groundWeather.damage.value = states.damage
    setTreeEnvironment({ sun: sky.sun, ...states })
    syncLiveGrassWeather(states.wetness, states.snow, states.burn)
  }

  nightHook = (n: number) => {
    ui.night = n
    fleet.set({ lights: n })
    traffic.fleet.set({ lights: n })
    demoWorld.setSun(THREE.MathUtils.lerp(34, -14, n), THREE.MathUtils.lerp(145, 225, n))
    sky.set({ clouds: { coverage: 0.36 * (1 - n * 0.7) } })
    sky.update(0)
    buildingNight.value = n
    ocean.set({
      environment: scene.environment,
      skyColor: new THREE.Color('#6e9fd6').lerp(new THREE.Color('#040914'), n).getStyle(),
      horizonColor: new THREE.Color('#cfe0ee').lerp(new THREE.Color('#060c18'), n).getStyle(),
      scatterColor: new THREE.Color('#0b3247').lerp(new THREE.Color('#02070f'), n).getStyle(),
      environmentIntensity: 0.85 * (1 - 0.94 * n)
    })
  }
  setNight(0)

  // Views: [camera offset from target, target, vehicle to follow (group) or none].
  const views: Record<string, [number[], number[], number?]> = {
    town: [
      [78, 58, 124],
      [X0 + S * 3, 2, Z0 + S * 4]
    ],
    'car park': [
      [-14, 9, 26],
      [X0 - 60, 0, Z0 + 100]
    ],
    harbour: [
      [-420, 140, -380],
      [SHORE + 300, SEA_LEVEL, -150]
    ],
    carrier: [[250, 72, 195], [0, 8, 0], CARRIER_GROUP],
    train: [[-40, 25, 50], [0, 0, 0], TRAIN_GROUP],
    'launch pad': [
      [-135, 42, 150],
      [pad[0], 34, pad[2]]
    ],
    rocket: [[-200, 15, 180], [0, 0, 0], ROCKET_GROUP],
    sky: [
      [-1200, -300, 1800],
      [0, 600, 0]
    ]
  }
  let follow = -1
  const target = () => {
    const [, t, g] = views[ui.view]
    if (g === undefined) return new THREE.Vector3(t[0], t[1], t[2])
    const v = fleet.sim.vehiclesOf(g)[0],
      p = fleet.sim.pose
    return new THREE.Vector3(p[v * 8], p[v * 8 + 1], p[v * 8 + 2])
  }
  const goTo = (name: string) => {
    ui.view = name
    const [o, , g] = views[name]
    follow = g ?? -1
    calibrateLiveShadows(name)
    controls.target.copy(target())
    camera.position.copy(controls.target).add(new THREE.Vector3(o[0], o[1], o[2]))
    controls.update()
    liveGrass.update(14)
    liveScatter.update(14)
  }
  goTo('town')
  await warmGrassAsync(liveGrass, 200)
  liveScatter.update(14)
  await yieldToMain()
  vehiclesTask.done('Live traffic & fleet ready')

  const fleetSync = {
    set(input: Record<string, unknown>) {
      fleet.set(input)
      traffic.fleet.set(input)
    }
  }
  const fleetOptions = structuredClone(fleet.settings) as Record<string, any>
  const gui = createPanel(
    [
      {
        name: 'threejs-vehicles',
        classes: [
          classOf('Fleet', fleetSync, fleetOptions, {
            skip: ['groups', 'waves', 'separation', 'seed'],
            ranges: {
              timeScale: [0, 5],
              lights: [0, 1],
              crumple: [0, 0.5],
              tilt: [0, 1],
              wetness: [0, 1],
              snow: [0, 1],
              burn: [0, 1],
              damage: [0, 1],
              heat: [0, 1],
              rain: [0, 1],
              snowfall: [0, 1],
              budget: [10, 2000, 1],
              accel: [2, 20],
              turn: [500, 20000, 100]
            }
          })
        ]
      }
    ],
    { title: 'threejs-vehicles' }
  )
  const sandbox = gui.addFolder('sandbox')
  sandbox.add(ui, 'view', Object.keys(views)).onChange(goTo)
  const weather = sandbox.addFolder('weather (exposure)')
  weather.add(ui, 'rain').onChange(syncEnv)
  weather.add(ui, 'snowfall').name('snowfall (moving vehicles shed it)').onChange(syncEnv)
  weather.add(ui, 'wildfire').name('wildfire on the main street').onChange(syncEnv)
  weather.add(ui, 'storm').name('storm damage zone').onChange(syncEnv)
  sandbox.add(ui, 'night', 0, 1, 0.01).onChange((n: number) => {
    setNight(n)
    fleet.set({ lights: n })
    traffic.fleet.set({ lights: n })
  })
  const states = sandbox.addFolder('states (every vehicle)')
  for (const k of ['wet', 'snowy', 'burnt', 'damaged', 'onFire'] as const) states.add(ui, k).onChange(setStates)
  let ignited = 0
  sandbox
    .add({ ignite: () => traffic.fleet.ignite((++ignited * 7919) % Math.max(1, traffic.fleet.count)) }, 'ignite')
    .name('set a vehicle on fire')
  Object.assign(window, {
    fleet,
    traffic,
    sky,
    ocean,
    trafficExhaust,
    fleetExhaust,
    graph,
    scene,
    camera,
    renderer,
    goTo,
    ui,
    syncEnv,
    setStates,
    setNight
  }) // for the console
  installDemoShot({ camera, controls, scene, renderer, extras: { goTo, setStates, setNight } })

  const loaderDismiss = createShaderWarmupDismiss(loader, renderer, 5)
  let last = performance.now()
  renderer.setAnimationLoop(() => {
    const now = performance.now(),
      dt = Math.min(0.1, (now - last) / 1000)
    last = now

    // Sync unified ground/road/building weather with exposure toggles.
    const wetTarget = ui.wet || ui.rain ? 1 : 0
    const snowTarget = ui.snowy ? 0.9 : ui.snowfall ? 1 : 0
    const gWet = groundWeather.wetness.value
    groundWeather.wetness.value =
      wetTarget > gWet ? gWet + (wetTarget - gWet) * (1 - Math.exp(-0.4 * dt)) : Math.max(wetTarget, gWet - dt / 120)
    const gSnow = groundWeather.snow.value
    groundWeather.snow.value =
      snowTarget > gSnow
        ? gSnow + (snowTarget - gSnow) * (1 - Math.exp(-(1 / 40) * dt))
        : Math.max(snowTarget, gSnow - dt / 180)

    traffic.update(dt, camera, env)
    fleet.update(dt, env)
    ocean.time = fleet.sim.time
    ocean.update(0)
    liveGrass.update()
    liveScatter.update()
    demoWorld.update(dt)
    if (scene.environment && ocean.settings.environment !== scene.environment)
      ocean.set({ environment: scene.environment })
    if (follow >= 0) {
      // Keep the followed vehicle centred: move camera and target with it.
      const t = target(),
        d = t.clone().sub(controls.target)
      controls.target.add(d)
      camera.position.add(d)
    }
    controls.update()
    trafficExhaust.update(renderer, dt, camera)
    fleetExhaust.update(renderer, dt, camera)
    const rvSteam = fleet.sim.vehiclesOf(ROCKET_GROUP)[0]
    const rAlt = fleet.sim.pose[rvSteam * 8 + 1] - pad[1]
    const rThr = fleet.sim.pose[rvSteam * 8 + 7]
    padSteam.set({ rate: rAlt < 85 && rThr > 0.05 ? 95 : 0 })
    padLighting.fromScene(scene)
    padSteam.update(renderer, dt, camera)
    loaderDismiss.beforeRender()
    demoWorld.render()
    loaderDismiss.afterRender()
    tickFps()
    let burning = 0
    for (let i = 0; i < fleet.count; i++) if (fleet.sim.heat[i] > 0) burning++
    for (let i = 0; i < traffic.fleet.count; i++) if (traffic.fleet.sim.heat[i] > 0) burning++
    const rv = fleet.sim.vehiclesOf(ROCKET_GROUP)[0]
    const r = fleet.sim.flightTime[rv]
    const totalVehicles = traffic.count + fleet.count
    const totalDrawCalls = traffic.fleet.drawCalls + fleet.drawCalls
    hud.textContent = `${fps.toFixed(0)} fps · ${totalVehicles} vehicles · ${totalDrawCalls} draw calls
rocket: ${r < 0 ? `T−${(-r).toFixed(0)} s` : `T+${r.toFixed(0)} s, stage ${fleet.sim.activeStage(rv) + 1}`} · burning: ${burning}`
  })
}

/** Subdivided coastal terrain mesh with TSL procedural grass, loam, beach sand, gravel and unified weathering. */
function coastalTerrain(
  heightAt: (x: number, z: number) => number,
  shoreX: number,
  pad: [number, number, number],
  carPark: [number, number],
  weather: MaterialStateUniforms,
  look: StateLook
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(2, 2, 180, 180).rotateX(-Math.PI / 2)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i),
      v = pos.getZ(i)
    const x =
      u >= -0.25
        ? -1500 + ((u + 0.25) / 1.25) * 2600
        : -1500 - 1560 * ((-0.25 - u) / 0.75) - 11940 * ((-0.25 - u) / 0.75) ** 3
    const z = 1600 * v + 12400 * v * v * v
    pos.setXYZ(i, x, heightAt(x, z), z)
  }
  geo.computeVertexNormals()

  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.94 })
  const p = positionWorld
  const macro = mx_noise_float(p.mul(0.012)).mul(0.5).add(0.5)
  const med = mx_noise_float(p.mul(0.08)).mul(0.5).add(0.5)
  const fine = mx_noise_float(p.mul(0.65)).mul(0.5).add(0.5)

  const meadow = mix(vec3(0.18, 0.31, 0.11), vec3(0.32, 0.42, 0.16), macro)
  const soil = vec3(0.32, 0.25, 0.16)
  const grass = mix(meadow, soil, smoothstep(0.58, 0.88, med).mul(0.38)).mul(fine.mul(0.24).add(0.88))

  // Coastal sand band approaching SHORE & below y = 0.7 m.
  const sandZone = smoothstep(shoreX - 38, shoreX - 4, p.x.add(med.mul(10)))
  const sand = vec3(0.69, 0.61, 0.43).mul(fine.mul(0.16).add(0.92))
  let col = mix(grass, sand, sandZone)

  // Subtle compacted gravel/soil pad around the launch complex and car park.
  const dPad = positionWorld.xz.distance(vec2(pad[0], pad[2]))
  const dPark = positionWorld.xz.distance(vec2(carPark[0], carPark[1]))
  const urbanGravel = max(smoothstep(75, 42, dPad), smoothstep(65, 35, dPark))
  col = mix(col, vec3(0.34, 0.33, 0.31).mul(fine.mul(0.2).add(0.9)), urbanGravel.mul(0.65))

  mat.colorNode = col
  mat.roughnessNode = mix(float(0.94), float(0.86), sandZone)
  applyMaterialStatesTo(
    mat,
    { wetness: weather.wetness, snow: weather.snow, burn: weather.burn, damage: weather.damage },
    { look }
  )
  const mesh = new THREE.Mesh(geo, mat)
  mesh.receiveShadow = true
  return mesh
}

/**
 * Non-overlapping road surfaces of a RoadGraph as one merged mesh: edges are trimmed clear of
 * intersections (`ta`/`tb`) so carriageway quads never overlap at `y = 0.03`, convex junction polygons
 * fill each intersection flush edge-to-edge, and raised sidewalks + curbs frame every street.
 */
function roadMesh(graph: RoadGraph, roadSurface: RoadSurface): THREE.Mesh {
  const pos: number[] = []
  const uvs: number[] = []
  const parts: number[] = []
  const data: number[] = [] // (halfWidth, lanes, centreLineCode, 0)
  const idx: number[] = []

  const sw = 2.0
  const kerbH = 0.12
  const baseY = 0.03

  // Compute junction trim radius at every node with >= 2 edges.
  const trim = new Float64Array(graph.nodes.length)
  for (let ni = 0; ni < graph.nodes.length; ni++) {
    const n = graph.nodes[ni]
    if (n.edges.length < 2) continue
    let r = 0
    for (const ei of n.edges) r = Math.max(r, graph.edges[ei].width / 2 + sw)
    trim[ni] = r
  }

  const pushVert = (
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    part: number,
    hw: number,
    lanes: number,
    centre: number
  ) => {
    const id = pos.length / 3
    pos.push(x, y, z)
    uvs.push(u, v)
    parts.push(part)
    data.push(hw, lanes, centre, 0)
    return id
  }

  const pushQuad = (
    p0: [number, number, number, number, number],
    p1: [number, number, number, number, number],
    p2: [number, number, number, number, number],
    p3: [number, number, number, number, number],
    part: number,
    hw: number,
    lanes: number,
    centre: number
  ) => {
    const a = pushVert(...p0, part, hw, lanes, centre)
    const b = pushVert(...p1, part, hw, lanes, centre)
    const c = pushVert(...p2, part, hw, lanes, centre)
    const d = pushVert(...p3, part, hw, lanes, centre)
    idx.push(a, b, c, a, c, d)
  }

  // Per-node orthogonal corner intersection geometry so 12 m primary and 8 m minor sidewalks join without diagonal gaps or foldbacks.
  const intersect = (
    p1x: number,
    p1z: number,
    d1x: number,
    d1z: number,
    p2x: number,
    p2z: number,
    d2x: number,
    d2z: number
  ): [number, number, number, number] | null => {
    const det = d1x * d2z - d1z * d2x
    if (Math.abs(det) < 0.2) return null
    const dx = p2x - p1x,
      dz = p2z - p1z
    const t = (dx * d2z - dz * d2x) / det
    const s = (dx * d1z - dz * d1x) / det
    return [p1x + d1x * t, p1z + d1z * t, t, s]
  }
  const edgeTrim = (ei: number, ni: number) => {
    const n = graph.nodes[ni]
    if (n.edges.length < 2) return 0
    const e = graph.edges[ei]
    const other = graph.nodes[e.a === ni ? e.b : e.a]
    const l = Math.hypot(other.x - n.x, other.z - n.z) || 1
    const ux = (other.x - n.x) / l,
      uz = (other.z - n.z) / l
    const lx = -uz,
      lz = ux
    const hw = e.width / 2
    let maxSpan = 0
    for (const oei of n.edges) {
      if (oei === ei) continue
      const oe = graph.edges[oei]
      const on = graph.nodes[oe.a === ni ? oe.b : oe.a]
      const ol = Math.hypot(on.x - n.x, on.z - n.z) || 1
      const oux = (on.x - n.x) / ol,
        ouz = (on.z - n.z) / ol
      const olx = -ouz,
        olz = oux
      const ohw = oe.width / 2
      const sin = Math.abs(ux * ouz - uz * oux)
      if (sin > 0.25) {
        maxSpan = Math.max(maxSpan, (ohw + sw) / sin)
        for (const s0 of [-1, 1]) {
          for (const s1 of [-1, 1]) {
            const hit = intersect(
              n.x + lx * s0 * hw,
              n.z + lz * s0 * hw,
              ux,
              uz,
              n.x + olx * s1 * ohw,
              n.z + olz * s1 * ohw,
              oux,
              ouz
            )
            if (hit && hit[2] >= 0 && hit[2] < 24 && hit[3] >= 0 && hit[3] < 24) {
              maxSpan = Math.max(maxSpan, hit[2] + sw * 0.25)
            }
          }
        }
      }
    }
    return maxSpan || trim[ni]
  }

  for (const e of graph.edges) {
    const a = graph.nodes[e.a],
      b = graph.nodes[e.b]
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
    const ta = edgeTrim(graph.edges.indexOf(e), e.a),
      tb = edgeTrim(graph.edges.indexOf(e), e.b)
    if (ta + tb >= len - 0.5) continue
    const ux = (b.x - a.x) / len,
      uz = (b.z - a.z) / len
    const lx = -uz,
      lz = ux
    const hw = e.width / 2
    const lanes = e.width >= 11 ? 2 : 1
    const centre = e.width >= 11 ? 3 : 1 // double yellow vs dashed yellow
    const ax = a.x + ux * ta,
      az = a.z + uz * ta
    const bx = b.x - ux * tb,
      bz = b.z - uz * tb
    const segLen = len - ta - tb

    // Carriageway (non-overlapping between ta and len - tb).
    pushQuad(
      [ax - lx * hw, baseY, az - lz * hw, -hw, 0],
      [ax + lx * hw, baseY, az + lz * hw, hw, 0],
      [bx + lx * hw, baseY, bz + lz * hw, hw, segLen],
      [bx - lx * hw, baseY, bz - lz * hw, -hw, segLen],
      ROAD_PART.carriageway,
      hw,
      lanes,
      centre
    )
    // Raised sidewalks & curbs on both sides.
    for (const s of [-1, 1]) {
      const i0 = s * hw,
        i1 = s * (hw + sw)
      // Curb face.
      if (s > 0)
        pushQuad(
          [ax + lx * i0, baseY, az + lz * i0, 0, 0],
          [ax + lx * i0, baseY + kerbH, az + lz * i0, kerbH, 0],
          [bx + lx * i0, baseY + kerbH, bz + lz * i0, kerbH, segLen],
          [bx + lx * i0, baseY, bz + lz * i0, 0, segLen],
          ROAD_PART.curb,
          hw,
          lanes,
          centre
        )
      else
        pushQuad(
          [ax + lx * i0, baseY + kerbH, az + lz * i0, kerbH, 0],
          [ax + lx * i0, baseY, az + lz * i0, 0, 0],
          [bx + lx * i0, baseY, bz + lz * i0, 0, segLen],
          [bx + lx * i0, baseY + kerbH, bz + lz * i0, kerbH, segLen],
          ROAD_PART.curb,
          hw,
          lanes,
          centre
        )
      // Sidewalk top.
      const q0: [number, number, number, number, number] = [ax + lx * i0, baseY + kerbH, az + lz * i0, i0, 0]
      const q1: [number, number, number, number, number] = [ax + lx * i1, baseY + kerbH, az + lz * i1, i1, 0]
      const q2: [number, number, number, number, number] = [bx + lx * i1, baseY + kerbH, bz + lz * i1, i1, segLen]
      const q3: [number, number, number, number, number] = [bx + lx * i0, baseY + kerbH, bz + lz * i0, i0, segLen]
      if (s > 0) pushQuad(q0, q1, q2, q3, ROAD_PART.sidewalk, hw, lanes, centre)
      else pushQuad(q1, q0, q3, q2, ROAD_PART.sidewalk, hw, lanes, centre)
    }
  }

  // Watertight non-overlapping junction polygons + orthogonal sidewalk/curb corners at every intersection node.
  for (let ni = 0; ni < graph.nodes.length; ni++) {
    const n = graph.nodes[ni]
    if (n.edges.length < 2) continue
    let maxHw = 4
    const arms: { ux: number; uz: number; lx: number; lz: number; hw: number; r: number; ang: number }[] = []
    for (const ei of n.edges) {
      const e = graph.edges[ei]
      const other = graph.nodes[e.a === ni ? e.b : e.a]
      const l = Math.hypot(other.x - n.x, other.z - n.z) || 1
      const ux = (other.x - n.x) / l,
        uz = (other.z - n.z) / l
      const hw = e.width / 2
      maxHw = Math.max(maxHw, hw)
      arms.push({ ux, uz, lx: -uz, lz: ux, hw, r: edgeTrim(ei, ni), ang: Math.atan2(uz, ux) })
    }
    arms.sort((p, q) => p.ang - q.ang)
    const cId = pushVert(n.x, baseY, n.z, 0, 0, ROAD_PART.junction, maxHw, 1, 0)
    const poly: [number, number][] = []
    for (let k = 0; k < arms.length; k++) {
      const a0 = arms[k],
        a1 = arms[(k + 1) % arms.length]
      // Right-hand side of arm k (`-l`) meets left-hand side of next CCW arm k+1 (`+l`).
      const p0x = n.x + a0.ux * a0.r - a0.lx * a0.hw,
        p0z = n.z + a0.uz * a0.r - a0.lz * a0.hw
      const p1x = n.x + a0.ux * a0.r + a0.lx * a0.hw,
        p1z = n.z + a0.uz * a0.r + a0.lz * a0.hw
      poly.push([p0x, p0z], [p1x, p1z])
      const nextRightX = n.x + a1.ux * a1.r - a1.lx * a1.hw,
        nextRightZ = n.z + a1.uz * a1.r - a1.lz * a1.hw
      const inner = intersect(p1x, p1z, a0.ux, a0.uz, nextRightX, nextRightZ, a1.ux, a1.uz)
      const outer = intersect(
        p1x + a0.lx * sw,
        p1z + a0.lz * sw,
        a0.ux,
        a0.uz,
        nextRightX - a1.lx * sw,
        nextRightZ - a1.lz * sw,
        a1.ux,
        a1.uz
      )
      if (inner && inner[2] <= 0.5 && inner[3] <= 0.5 && Math.hypot(inner[0] - n.x, inner[1] - n.z) < 20) {
        poly.push([inner[0], inner[1]])
        if (outer && outer[2] <= 0.5 && outer[3] <= 0.5 && Math.hypot(outer[0] - n.x, outer[1] - n.z) < 24) {
          const s1x = p1x + a0.lx * sw,
            s1z = p1z + a0.lz * sw
          const s2x = nextRightX - a1.lx * sw,
            s2z = nextRightZ - a1.lz * sw
          pushQuad(
            [p1x, baseY + kerbH, p1z, p1x, p1z],
            [inner[0], baseY + kerbH, inner[1], inner[0], inner[1]],
            [outer[0], baseY + kerbH, outer[1], outer[0], outer[1]],
            [s1x, baseY + kerbH, s1z, s1x, s1z],
            ROAD_PART.sidewalk,
            maxHw,
            1,
            0
          )
          pushQuad(
            [inner[0], baseY + kerbH, inner[1], inner[0], inner[1]],
            [nextRightX, baseY + kerbH, nextRightZ, nextRightX, nextRightZ],
            [s2x, baseY + kerbH, s2z, s2x, s2z],
            [outer[0], baseY + kerbH, outer[1], outer[0], outer[1]],
            ROAD_PART.sidewalk,
            maxHw,
            1,
            0
          )
          pushQuad(
            [p1x, baseY, p1z, 0, 0],
            [inner[0], baseY, inner[1], 0, sw],
            [inner[0], baseY + kerbH, inner[1], kerbH, sw],
            [p1x, baseY + kerbH, p1z, kerbH, 0],
            ROAD_PART.curb,
            maxHw,
            1,
            0
          )
          pushQuad(
            [inner[0], baseY, inner[1], 0, sw],
            [nextRightX, baseY, nextRightZ, 0, 0],
            [nextRightX, baseY + kerbH, nextRightZ, kerbH, 0],
            [inner[0], baseY + kerbH, inner[1], kerbH, sw],
            ROAD_PART.curb,
            maxHw,
            1,
            0
          )
        }
      }
    }
    const ring = poly.map(([px, pz]) => pushVert(px, baseY, pz, px - n.x, pz - n.z, ROAD_PART.junction, maxHw, 1, 0))
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k],
        b = ring[(k + 1) % ring.length]
      // Triangle (cId, b, a) winds counter-clockwise looking down from +Y.
      idx.push(cId, b, a)
    }
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  g.setAttribute('roadPart', new THREE.Float32BufferAttribute(parts, 1))
  g.setAttribute('roadData', new THREE.Float32BufferAttribute(data, 4))
  g.setIndex(idx)
  g.computeVertexNormals()
  const m = new THREE.Mesh(g, roadSurface.material)
  m.receiveShadow = true
  return m
}

/** Windowed, weathered city buildings with procedural facades, night-lit windows and rooftop penthouses. */
function blocks(
  x0: number,
  z0: number,
  s: number,
  n: number,
  nightUniform: THREE.UniformNode<'float', number>,
  weather: MaterialStateUniforms,
  look: StateLook
): THREE.Group {
  const count = (n - 1) * (n - 1) * 4
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
  const bSize = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4)
  const bTint = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3)
  box.setAttribute('bldgSize', bSize)
  box.setAttribute('bldgTint', bTint)

  const szAttr = attribute('bldgSize', 'vec4')
  const tintAttr = attribute('bldgTint', 'vec3')
  const isRoof = smoothstep(0.5, 0.85, normalGeometry.y)
  const wallLen = abs(normalGeometry.z).mul(szAttr.x).add(abs(normalGeometry.x).mul(szAttr.z))
  const wallX = abs(normalGeometry.z)
    .mul(positionGeometry.x.add(0.5).mul(szAttr.x))
    .add(abs(normalGeometry.x).mul(positionGeometry.z.add(0.5).mul(szAttr.z)))
  const wallY = positionGeometry.y.mul(szAttr.y)
  const bayW = float(3.2)
  const floorH = float(3.3)
  const bayIdx = floor(wallX.div(bayW))
  const floorIdx = floor(wallY.div(floorH))
  const fu = abs(fract(wallX.div(bayW)).sub(0.5)).mul(bayW)
  const fv = fract(wallY.div(floorH)).mul(floorH)
  const aaX = max(fwidth(wallX), 0.025)
  const aaY = max(fwidth(wallY), 0.025)
  const maxFloors = floor(szAttr.y.sub(0.65).div(floorH))
  const inWall = step(0.85, wallX)
    .mul(step(wallX, wallLen.sub(0.85)))
    .mul(step(1, floorIdx))
    .mul(step(floorIdx.add(0.5), maxFloors))
  const winX = float(1).sub(smoothstep(float(0.82).sub(aaX), float(0.82).add(aaX), fu))
  const winY = smoothstep(float(0.85).sub(aaY), float(0.85).add(aaY), fv).mul(
    float(1).sub(smoothstep(float(2.55).sub(aaY), float(2.55).add(aaY), fv))
  )
  const winMask = winX.mul(winY).mul(inWall)
  const frmX = float(1).sub(smoothstep(float(0.96).sub(aaX), float(0.96).add(aaX), fu))
  const frmY = smoothstep(float(0.75).sub(aaY), float(0.75).add(aaY), fv).mul(
    float(1).sub(smoothstep(float(2.65).sub(aaY), float(2.65).add(aaY), fv))
  )
  const frameMask = frmX.mul(frmY).mul(inWall).sub(winMask).max(0)

  const winSeed = hash(bayIdx.add(1024).mul(131).add(floorIdx.mul(37)).add(szAttr.w.mul(19)))
  const lit = step(0.45, winSeed).mul(winMask).mul(nightUniform)
  const brick = mx_noise_float(vec3(wallX.mul(1.8), wallY.mul(4.5), szAttr.w)).mul(0.06)
  const wallCol = tintAttr.mul(float(1).add(brick))
  const glassCol = glassFresnelColorNode({
    interiorColor: '#0b1520',
    skyReflectColor: '#8cb0d4',
    f0: 0.06,
    reflectStrength: 1.15
  })
  const frameCol = vec3(0.24, 0.25, 0.27)
  const roofCol = vec3(0.24, 0.25, 0.27).add(mx_noise_float(positionWorld.mul(0.35)).mul(0.04))

  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 })
  let col = mix(wallCol, frameCol, frameMask)
  col = mix(col, glassCol, winMask)
  col = mix(col, roofCol, isRoof)
  mat.colorNode = col
  mat.roughnessNode = specularAARoughnessNode(mix(mix(float(0.84), float(0.08), winMask), float(0.92), isRoof), 0.35)
  mat.metalnessNode = mix(float(0.04), float(0.15), winMask)
  mat.emissiveNode = vec3(1.0, 0.82, 0.5).mul(lit).mul(2.4)
  applyContactAO(mat, { height: 1.8, strength: 0.45, creviceStrength: 0.22, baseY: 0, space: 'world', floor: 0.4 })
  applyMaterialStatesTo(
    mat,
    { wetness: weather.wetness, snow: weather.snow, burn: weather.burn, damage: weather.damage },
    { look }
  )

  const mesh = new THREE.InstancedMesh(box, mat, count)
  const roofBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
  const roofMat = new THREE.MeshStandardNodeMaterial({ color: '#585c62', roughness: 0.85 })
  applyMaterialStatesTo(
    roofMat,
    { wetness: weather.wetness, snow: weather.snow, burn: weather.burn, damage: weather.damage },
    { look }
  )
  const penthouses = new THREE.InstancedMesh(roofBox, roofMat, count)

  const palettes = [
    new THREE.Color('#9c5b48'),
    new THREE.Color('#c8bfb0'),
    new THREE.Color('#777c84'),
    new THREE.Color('#cfc3ac'),
    new THREE.Color('#5c6e7f'),
    new THREE.Color('#a6785e')
  ]
  const m = new THREE.Matrix4()
  let k = 0
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++)
      for (let q = 0; q < 4; q++) {
        const seed = i * 17 + j * 31 + q * 7
        const h = 6.8 + ((i * 7 + j * 13 + q * 5) % 9) * (i === 3 || j === 3 ? 2.4 : 1.15)
        const w = s * (0.24 + (seed % 5) * 0.012),
          d = s * (0.24 + ((seed + 2) % 5) * 0.012)
        const cx = x0 + (i + 0.5) * s + ((q % 2) - 0.5) * s * 0.4,
          cz = z0 + (j + 0.5) * s + (Math.floor(q / 2) - 0.5) * s * 0.4
        mesh.setMatrixAt(k, m.makeScale(w, h, d).setPosition(cx, 0, cz))
        bSize.setXYZW(k, w, h, d, seed)
        const pc = palettes[seed % palettes.length]
        bTint.setXYZ(k, pc.r, pc.g, pc.b)
        const ph = 1.4 + (seed % 3) * 0.8
        penthouses.setMatrixAt(k, m.makeScale(w * 0.36, ph, d * 0.36).setPosition(cx, h - 0.15, cz))
        k++
      }
  mesh.castShadow = mesh.receiveShadow = true
  penthouses.castShadow = penthouses.receiveShadow = true
  const group = new THREE.Group()
  group.add(mesh, penthouses)
  return group
}

/** A ballast bed with two rails along a closed loop. */
function railMesh(points: [number, number, number][]): THREE.Group {
  const group = new THREE.Group()
  const strip = (offsets: [number, number][], y: number, color: string) => {
    const pos: number[] = []
    for (let i = 0; i < points.length; i++) {
      const a = points[i],
        b = points[(i + 1) % points.length]
      const l = Math.hypot(b[0] - a[0], b[2] - a[2]),
        nx = -(b[2] - a[2]) / l,
        nz = (b[0] - a[0]) / l
      for (const [o0, o1] of offsets) {
        const q = [
          [a[0] + nx * o0, a[2] + nz * o0],
          [b[0] + nx * o0, b[2] + nz * o0],
          [b[0] + nx * o1, b[2] + nz * o1],
          [a[0] + nx * o1, a[2] + nz * o1]
        ]
        for (const k of [0, 1, 2, 0, 2, 3]) pos.push(q[k][0], y, q[k][1])
      }
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.computeVertexNormals()
    const mesh = new THREE.Mesh(
      g,
      new THREE.MeshStandardNodeMaterial({ color, roughness: 0.8, side: THREE.DoubleSide })
    )
    mesh.receiveShadow = true
    group.add(mesh)
  }
  strip([[-2.2, 2.2]], 0.06, '#6f6a62')
  strip(
    [
      [-0.8, -0.65],
      [0.65, 0.8]
    ],
    0.14,
    '#9a9fa6'
  )
  return group
}
