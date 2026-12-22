import * as THREE from 'three/webgpu'
import { cameraPosition, distance, float, mx_noise_float, positionWorld, smoothstep } from 'three/tsl'
import { City, mergeOptions, SETTLEMENT_SIZES, type CityInput } from 'threejs-city'
import { Props } from 'threejs-props'
import { classOf, createPanel, specOptions, type PanelClass } from '../../shared/panel'
import { createGlobeWorld, setGlobeSkySun } from '../../shared/globe'
import {
  createDemoWorld,
  createShaderWarmupDismiss,
  getDemoLoader,
  warmGrassAsync,
  warmRiversAsync,
  warmTerrainAsync,
  yieldToMain,
  yieldToPaint
} from '../../shared/shared'
import {
  DEFAULT_PLANNER_MAP,
  demoSitesAsync,
  drawPlannerMap,
  drawPlannerMapAsync,
  panels,
  PLANNER_MODES,
  plannerPopulationAsync,
  siteInput,
  type PlannerMapOptions
} from '../shared/city.panel'
import {
  cameraHeight,
  cityGlobeSunAngles,
  createCityTrafficController,
  createCityTreeSystemAsync,
  isExcludedByCity,
  setTreeEnvironment,
  shadowHalfExtent,
  syncCityGrassWeather
} from '../shared/city-scenery'

// threejs-city demo: a settlement placed by the settlement planner (generatePopulation, then planCities) on a
// DemoWorld (`omit: ['trees', 'scatter', 'props', 'vehicles', 'city']` because city renders its own street trees, farm props,
// Plains/Utah outskirts scatter, and ambient traffic) with weather-synced WorldTerrain, ambient grass, Sky + clouds + Ocean & Rivers.
// Keys (they drive the panel): 1–6 class · R new seed · N night · W wet · S snow · B burn · D damage · G layout

const hud = document.getElementById('hud')
const loader = getDemoLoader()
const plannerTask = loader.task('planner', 20, 'Sampling regional population…')
loader.task('world', 40, 'Waiting for settlement planner…')
loader.task('trees', 15, 'Preparing urban trees…')
loader.task('city', 15, 'Waiting for world & trees…')
loader.task('scenery', 10, 'Preparing rivers & terrain…')

const world = createGlobeWorld({ seed: 11 })
const origin = world.frame.origin
let best!: Awaited<ReturnType<typeof demoSitesAsync>>
let planner!: Awaited<ReturnType<typeof plannerPopulationAsync>>
try {
  best = await demoSitesAsync(world, (f, d) => plannerTask.update(f, d))
  planner = await plannerPopulationAsync(world)
  plannerTask.done('Regional sites planned')
  await yieldToMain()
} catch (err) {
  loader.fail(err)
  throw err
}
let site = best('town')
let city: City | undefined
const siteY = world.height(site.x, site.z)
const siteR = site.radius || 500

const env = await createDemoWorld({
  omit: ['trees', 'scatter', 'props', 'vehicles', 'city'],
  world,
  exposure: 0.85,
  near: 0.5,
  maxPolarAngle: Math.PI * 0.495,
  minDistance: 4,
  cameraPosition: [site.x + siteR * 0.9, siteY + siteR * 0.7, site.z + siteR * 1.1],
  target: [site.x, siteY, site.z],
  loading: { taskId: 'world', weight: 40, autoDone: false },
  terrainWarmupMs: 250,
  exclude: (x, z) => isExcludedByCity(city, world, x, z, false),
  grass: {
    detail: 'ambient',
    minAltitude: -10_000,
    maxAltitude: 10_000,
    maxDistance: 140,
    tileSize: 25,
    maxBladeHeight: 0.24
  },
  water: { prepass: false, riverMaxDistance: 1200 },
  onTerrainMaterial: (mat) => {
    const microGrain = mx_noise_float(positionWorld.mul(3.8))
      .mul(0.08)
      .add(mx_noise_float(positionWorld.mul(14)).mul(0.04))
    const microFade = float(1).sub(smoothstep(12, 75, distance(positionWorld, cameraPosition)))
    if (mat.colorNode) {
      mat.colorNode = mat.colorNode.mul(float(1).add(microGrain.mul(microFade)))
    }
  },
  sky: {
    clock: { date: '2026-06-21T15:30:00Z', paused: true },
    shadowRange: 180,
    shadowDistance: 1200,
    lighting: {
      fog: true,
      fogDensity: 0.00018,
      environment: true,
      environmentIntensity: 0.55,
      environmentThreshold: 2,
      lightDistance: 1200,
      autoExposure: false,
      nightAmbient: 0.18
    },
    skyFog: false
  }
})
const { renderer, scene, camera } = env
const controls = env.controls!
const sky = env.sky!
const terrain = env.terrain!
const prepass = env.waterPrepass
// Null under ?nowater (or ?nobiomes).
const ocean = env.ocean
const rivers = env.rivers

// The settlement planner's hex map, in the page: same world, same population that picked `site` (marked on it).
const mapCanvas = document.getElementById('map') as HTMLCanvasElement
const mapOptions: PlannerMapOptions = { ...DEFAULT_PLANNER_MAP }
const mapPanel: PanelClass = {
  name: 'Map',
  target: mapOptions,
  ranges: { hexResolution: [-1, 10, 1] },
  choices: { mode: PLANNER_MODES },
  onChange: () => drawMap()
}
function drawMap() {
  drawPlannerMap(mapCanvas, world, planner, mapOptions, [site.x, site.z])
}

function syncGlobeSun(hour: number, nightBlend = 0) {
  const { elevation, azimuth } = cityGlobeSunAngles(hour, nightBlend)
  setGlobeSkySun(sky, elevation, azimuth)
}
syncGlobeSun(15.5, 0)
env.follow(controls.target)
let lastShadowHalf = 180
const shadowFocus = new THREE.Vector3()
const viewDir = new THREE.Vector3()

// Gentle sky/ground ambient fill during day so shadow sides stay readable on WebGL2 and WebGPU alike.
const dayFill = new THREE.HemisphereLight('#c4dcff', '#5e5545', 0.25)
scene.add(dayFill)

const treesTask = loader.task('trees', 15, 'Generating urban trees & scrub…')
const treeSystem = await createCityTreeSystemAsync(world, scene, (f, d) => treesTask.update(f, d)).catch((err) => {
  loader.fail(err)
  throw err
})
treesTask.done('Urban vegetation ready')
const trafficCtrl = createCityTrafficController(scene)
const { traffic } = trafficCtrl

let input: CityInput = {} // everything changed in the panel, kept when a new size moves the city to another site
const loaderDismiss = createShaderWarmupDismiss(loader, renderer, 4)

// Only ever called from `queue` (or before it exists), so regenerations never overlap.
async function place(showOverlay = false) {
  const cTask = loader.task('city', showOverlay ? 60 : 15, `Generating ${input.size ?? 'settlement'}…`)
  const sTask = loader.task('scenery', showOverlay ? 40 : 10, 'Preparing rivers & terrain…')
  try {
    city?.dispose()
    city = await City.create({
      world,
      origin,
      camera,
      scene,
      size: 'town',
      buildBudget: 14,
      onProgress: (f, d) => cTask.update(f * 0.85, d),
      ...mergeOptions(siteInput(site), { lod: { simple: 240 }, wfc: { maxBuildings: 14 } }, input)
    })
    // Procedural buildings stand in on every lot; the WFC and Blender buildings swap in as they arrive (common 103).
    cTask.done('City geometry ready')
    const r = city.plan?.radius ?? 500
    const y = world.height(site.x, site.z)
    controls.target.set(site.x, y, site.z)
    camera.position.set(site.x + r * 0.9, y + r * 0.7, site.z + r * 1.1)
    camera.updateMatrixWorld()
    rivers?.set({ maxDistance: Math.min(1800, Math.max(1000, r * 1.8)) })
    await warmRiversAsync(rivers, 400, (f, d) => sTask.update(f * 0.45, d))
    await warmTerrainAsync(terrain, 250, (f, d) => sTask.update(0.45 + f * 0.25, d))
    await warmGrassAsync(env.grass, 200, (f, d) => sTask.update(0.7 + f * 0.2, d))
    sTask.update(0.95, 'Drawing regional settlement map…')
    await drawPlannerMapAsync(mapCanvas, world, planner, mapOptions, [site.x, site.z])
    sTask.done('City scenery ready')
    Object.assign(globalThis, {
      city,
      scene,
      renderer,
      camera,
      controls,
      world,
      sky,
      terrain,
      ocean,
      rivers,
      traffic,
      disposeScene
    })
  } catch (err) {
    loader.fail(err)
    throw err
  }
}
await place(false)

// A farm's hay bales and pasture fences, through threejs-props (rebuilt whenever the plan changes).
let props: Props | null = null
let propsPlan: unknown = null
function syncFarmProps() {
  if (!city || city.plan === propsPlan) return
  propsPlan = city.plan
  props?.dispose()
  props = null
  const farm = city.plan?.farm
  if (!farm?.props.length) return
  props = new Props({ placements: farm.props, states: city.options.weather.roads })
  city.local.add(props.object)
}

// Panel changes are batched (a layout change regenerates the city); a new size picks that size's best site.
let pending: CityInput = {}
let timer: ReturnType<typeof setTimeout> | undefined
let queue = Promise.resolve()
function flush() {
  queue = queue
    .then(async () => {
      const p = pending
      pending = {}
      if (!Object.keys(p).length) return
      if (p.size) {
        site = best(p.size)
        loaderDismiss.reset()
        loader.show(`Relocating to ${p.size}…`)
        await place(true)
      } else city?.set(p)
    })
    .catch((e) => console.error(e))
}
const cityInput = {
  set(change: CityInput) {
    input = mergeOptions(input, change)
    pending = mergeOptions(pending, change)
    clearTimeout(timer)
    timer = setTimeout(flush, 100)
  }
}
const cityClass = classOf('City', cityInput, city!.options, specOptions(panels['threejs-city'].City))
const gui = createPanel([{ name: 'threejs-city', classes: [cityClass, mapPanel] }], { title: 'threejs-city' })
const ui = {
  timeOfDay: 15.5,
  trees: true,
  traffic: true,
  water: true,
  streetView: () => {
    const y = world.height(site.x, site.z)
    controls.target.set(site.x, y + 2, site.z)
    camera.position.set(site.x + 28, y + 12, site.z + 36)
  }
}
const sandbox = gui.addFolder('sandbox')
sandbox
  .add(ui, 'timeOfDay', 0, 24, 0.1)
  .name('time of day')
  .onChange((h: number) => syncGlobeSun(h, city!.options.facade.night))
sandbox.add(ui, 'trees').onChange((v: boolean) => (treeSystem.group.visible = v))
sandbox.add(ui, 'traffic').onChange((v: boolean) => (traffic.object.visible = v))
sandbox.add(ui, 'water').onChange((v: boolean) => {
  if (ocean) ocean.object.visible = v
  if (rivers) rivers.object.visible = v
})
sandbox.add(ui, 'streetView').name('street-level view')

// Sets an option through its panel control, so keys update the panel and the shared URL too.
function setOption(path: string[], value: unknown) {
  const parent = path.slice(0, -1).reduce((o, k) => o[k], cityClass.target)
  gui
    .controllersRecursive()
    .find((c) => c.object === parent && c.property === path.at(-1))
    ?.setValue(value)
}

const styles = ['auto', 'grid', 'radial', 'organic']
let fade: number | null = null // N: night fades towards this, then lands in the panel
const onKeyDown = (e: KeyboardEvent) => {
  if (e.target instanceof Element && e.target.closest('input, textarea, select')) return
  const k = e.key.toLowerCase()
  const t = cityClass.target
  const size = SETTLEMENT_SIZES[Number(k) - 1]
  if (size) setOption(['size'], size)
  if (k === 'r') setOption(['seed'], (Number(t.seed) || 0) + 1)
  if (k === 'g') setOption(['style'], styles[(styles.indexOf(t.style) + 1) % styles.length])
  if (k === 'n') fade = (fade ?? city!.options.facade.night) > 0.5 ? 0 : 1
  const toggle = { w: 'wetness', s: 'snow', b: 'burn', d: 'damage' } as const
  if (k in toggle) {
    const key = toggle[k as keyof typeof toggle]
    const v = t.weather.walls[key] ? 0 : key === 'burn' || key === 'damage' ? 0.6 : 1
    for (const group of ['walls', 'roofs', 'roads']) setOption(['weather', group, key], v)
  }
}
addEventListener('keydown', onKeyDown)

function disposeScene() {
  renderer.setAnimationLoop(null)
  removeEventListener('keydown', onKeyDown)
  clearTimeout(timer)
  city?.dispose()
  props?.dispose()
  trafficCtrl.dispose()
  treeSystem.dispose()
  dayFill.dispose()
  env.dispose()
  gui.destroy()
}
addEventListener('beforeunload', disposeScene)

let lastTick = performance.now()
let lastSkySync = -1
let lastWeatherKey = ''

syncFarmProps()
if (treeSystem.sync(city!)) env.grass?.update(14)
await yieldToMain()
trafficCtrl.sync(city!, world)
await yieldToMain()
if (loader.visible && !loader.failed) {
  loader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}

renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.05, Math.max(0, (now - lastTick) / 1000))
  lastTick = now
  const activeCity = city!

  controls.update()
  syncFarmProps()
  if (treeSystem.sync(activeCity)) env.grass?.update(14)
  if (trafficCtrl.sync(activeCity, world)) lastWeatherKey = ''

  if (fade !== null) {
    const n = activeCity.options.facade.night,
      next = n + (fade - n) * 0.06
    if (Math.abs(fade - next) < 0.004) {
      setOption(['facade', 'night'], fade)
      fade = null
    } else activeCity.set({ facade: { night: next } })
  }

  const panelNight = activeCity.options.facade.night
  if (Math.abs(panelNight - lastSkySync) > 0.015) {
    lastSkySync = panelNight
    ui.timeOfDay = THREE.MathUtils.lerp(15.5, 22.0, panelNight)
    syncGlobeSun(ui.timeOfDay, panelNight)
  }

  // Shadow frustum sized by camera height and centred `half` metres along the view ray (not on the orbit target).
  const camHeight = cameraHeight(camera, world)
  const half = shadowHalfExtent(camHeight)
  if (half !== lastShadowHalf) {
    lastShadowHalf = half
    env.setShadowExtent(half)
  }

  env.follow(shadowFocus.copy(camera.position).addScaledVector(camera.getWorldDirection(viewDir), half))

  const nightLevel = Math.max(panelNight, sky.night)
  activeCity.uniforms.night.value = nightLevel
  dayFill.intensity = 0.25 * (1 - sky.night * 0.85)
  renderer.toneMappingExposure = THREE.MathUtils.lerp(0.85, 1.15, sky.night)

  // Sync weather states across terrain, grass, farm props, trees, and traffic.
  const roadW = activeCity.options.weather.roads
  const wKey = `${roadW.wetness}|${roadW.snow}|${roadW.burn}|${roadW.damage}|${nightLevel.toFixed(2)}`
  if (wKey !== lastWeatherKey) {
    lastWeatherKey = wKey
    env.setWeather(roadW)
    syncCityGrassWeather(env.grass, roadW)
    props?.set({ states: roadW })
    traffic.fleet.set({ lights: nightLevel, states: roadW, castShadow: false })
  }
  setTreeEnvironment({
    sun: sky.sun,
    wetness: roadW.wetness,
    snow: roadW.snow,
    burn: roadW.burn,
    damage: roadW.damage
  })

  if (ui.traffic) trafficCtrl.update(dt, camera, activeCity, camHeight)

  const s = activeCity.stats
  const farm = activeCity.plan?.farm
  const crops = farm
    ? farm.fields.reduce<Record<string, number>>((m, f) => {
        m[f.crop] = (m[f.crop] ?? 0) + 1
        return m
      }, {})
    : null
  if (hud) {
    hud.textContent = `threejs-city — ${activeCity.options.size} (${activeCity.plan?.architecture ?? '…'}, ${activeCity.plan?.style ?? '…'})
${s.buildings} buildings (${s.wfcBuildings} WFC${s.blenderBuildings ? `, ${s.blenderBuildings} Blender` : ''}${s.blenderProps ? ` · ${s.blenderProps} Blender props` : ''}) · ${s.roadKm.toFixed(1)} km roads · ${s.bridges} bridges · pop ≈ ${s.population.toLocaleString()}
${
  crops
    ? `${Object.entries(crops)
        .map(([k, n]) => `${n} ${k}`)
        .join(' · ')} · tractor ${farm?.vehicleSpots[0]?.working ? 'working' : 'parked'}\n`
    : ''
}${s.detailed} at full detail · ${traffic.count} vehicles · generated in ${s.generationMs.toFixed(0)} ms
1–6 class · R seed · G layout · N night · W wet · S snow · B burn · D damage${
      s.modularReady ? '' : '\nStreaming modular & Blender buildings…'
    }`
  }

  loaderDismiss.beforeRender()
  env.render()
  loaderDismiss.afterRender()
})
