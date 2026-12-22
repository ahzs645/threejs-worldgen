import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
  SurfaceControls,
  World,
  WorldTerrain,
  bakePlanetMapsAsync,
  createPlanetTextures,
  createSample,
  earthLike,
  seedOf,
  type PlanetTextures
} from 'threejs-biomes'
import { createPlanetNightLightsTexture, generatePlanetPopulationAsync, renderPlanetNightLights } from 'threejs-city'
import { Fauna } from 'threejs-fauna'
import { Grass, presets as grassPresets, type PresetName as GrassPresetName } from 'threejs-grass'
import { Scatter, disposeLayers, type ScatterLayer } from 'threejs-scatter'
import { Sky } from 'threejs-sky'
import { setTreeEnvironment, type VegetationSpecies } from 'threejs-trees'
import { Ocean, Rivers } from 'threejs-water'
import {
  Lightning,
  Precipitation,
  StateField,
  StateLook,
  Weather,
  WeatherAtmosphere,
  WeatherClouds,
  applyMaterialStatesTo
} from 'threejs-weathering'
import {
  DEMO_GLOBE_ATMOSPHERE,
  DEMO_GLOBE_CLOUDS,
  DEMO_GLOBE_PLANET_CENTER,
  DEMO_GLOBE_RADIUS,
  createGlobeWorld,
  globeDrop,
  syncGlobeTerrain,
  updateGlobeClipPlanes
} from '../../shared/globe'
import { installDemoFpsCounter, keepAboveGround } from '../../shared/shared'
import { exposeScatterForDebug, installDemoShot } from '../../shared/demo-shot'
import { worldWorkers } from '../../shared/world-workers'
import { createCanopyDensity, createCoverReader, type CoverReader } from '../../shared/cover-density'
import {
  afterFirstFrame,
  getDemoLoader,
  warmGrassAsync,
  warmRiversAsync,
  warmTerrainAsync,
  yieldToMain
} from '../../shared/loading'

// The combined world showcase, shared by world.ts (three.js) and world-r3f.tsx (React Three Fiber): a globe surface
// (coastal cove, forest valley and river bank views found on the seed's terrain, with sky, weather, clouds, ocean,
// rivers, forests, grass and fauna) and an orbital view of an earthLike planet on the same seed. The pages own the
// renderer, the panel and the input; WorldShowcase owns the runtimes, the view and weather switching, the per-frame
// update and the HUD.

/** What the runtimes need from the page. */
export interface SceneContext {
  renderer: THREE.WebGPURenderer
  isWebGPU: boolean
  /** Octahedral far-tree impostors, baked after the first frame (`?impostors=0` turns them off). */
  impostors: boolean
  /** The view the page opened on: a new surface runtime's camera starts at its framing. */
  initialView: ViewPreset
  /** Writes the HUD. */
  setHud: (text: string) => void
}

export type ViewPreset = 'coastal' | 'forest' | 'river' | 'orbit'
export type WeatherPreset = 'breezy' | 'clear' | 'rain' | 'storm' | 'snow'

export interface ViewFraming {
  position: [number, number, number]
  target: [number, number, number]
  label: string
}

export interface SurfaceSites {
  coastal: ViewFraming
  forest: ViewFraming
  river: ViewFraming
}

export interface SurfaceRuntime {
  world: World
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  terrain: WorldTerrain
  sky: Sky
  weather: Weather
  clouds: WeatherClouds
  field: StateField
  look: StateLook
  ocean: Ocean
  rivers: Rivers
  layers: ScatterLayer[]
  scatter: Scatter
  /** The cover field the scatter's trees follow, read through lattice tiles built on the worker pool. */
  cover: CoverReader
  grass: Grass
  fauna: Fauna
  rain: Precipitation
  lightning: Lightning
  shaderTime: { value: number }
  sites: SurfaceSites
  dispose: () => void
}

export interface OrbitRuntime {
  world: World
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  controls: SurfaceControls | null
  savedState: { focus: [number, number, number]; distance: number; azimuth: number; elevation: number }
  terrain: WorldTerrain
  weather: Weather
  atmosphere: WeatherAtmosphere
  clouds: WeatherClouds
  ocean: Ocean
  sun: THREE.DirectionalLight
  sunDir: THREE.Vector3
  planetTex: PlanetTextures | null
  nightTex: THREE.DataTexture | null
  dispose: () => void
}

export const VIEW_PRESETS: readonly ViewPreset[] = ['coastal', 'forest', 'river', 'orbit']
export const WEATHER_PRESETS: readonly WeatherPreset[] = ['breezy', 'clear', 'rain', 'storm', 'snow']
const GREEN_BIOMES = new Set(['deciduousForest', 'temperateRainforest', 'grassland', 'mediterranean', 'taiga'])
const FOREST_BIOMES = new Set(['deciduousForest', 'temperateRainforest', 'taiga'])
const LUSH_RIVER_BIOMES = new Set(['deciduousForest', 'temperateRainforest', 'grassland', 'taiga'])

export const WEATHER_CONFIGS: Record<WeatherPreset, Parameters<Weather['set']>[0]> = {
  breezy: {
    fronts: { coverage: -0.35 },
    temperatureOffset: 0,
    storms: { chance: 0.25 },
    wind: { speed: 7, gustiness: 0.35 }
  },
  clear: {
    fronts: { coverage: -0.85 },
    temperatureOffset: 2,
    storms: { chance: 0 },
    wind: { speed: 3, gustiness: 0.2 }
  },
  rain: {
    fronts: { coverage: 0.9 },
    temperatureOffset: 0,
    storms: { chance: 0.25 },
    wind: { speed: 12, gustiness: 0.5 }
  },
  storm: {
    fronts: { coverage: 0.85 },
    temperatureOffset: 10,
    storms: { chance: 1 },
    wind: { speed: 22, gustiness: 0.75 }
  },
  snow: {
    fronts: { coverage: 0.9 },
    temperatureOffset: -20,
    storms: { chance: 0.1 },
    wind: { speed: 9, gustiness: 0.45 }
  }
}

// The surface weather's cloud cover is the drawn sky's (weather.setCloudSource), so each preset sets the sky.
// Fair-weather cumulus (low coverage) never rains; the wet presets drop the weather systems' clear gaps for an
// overcast deck, so it rains or snows under it.
export const SKY_CLOUDS: Record<WeatherPreset, { coverage: number; systemSize: number }> = {
  breezy: { coverage: 0.25, systemSize: DEMO_GLOBE_CLOUDS.systemSize ?? 0 },
  clear: { coverage: 0.05, systemSize: DEMO_GLOBE_CLOUDS.systemSize ?? 0 },
  rain: { coverage: 1, systemSize: 0 },
  storm: { coverage: 1, systemSize: 0 },
  snow: { coverage: 1, systemSize: 0 }
}

// Trees draw the cover field (`createCanopyDensity`): `density` 1 keeps as many as the cover asks for, split between
// them in each biome's proportions. They take no `cluster`: the cover field's stands are the clumping.
const VEGETATION_SPECIES: VegetationSpecies[] = [
  { name: 'oak', density: 1, group: 'broadleaf', maxSlope: 0.65 },
  { name: 'maple', density: 1, group: 'broadleaf', maxSlope: 0.65 },
  { name: 'cottonwood', density: 1, group: 'broadleaf', maxSlope: 0.6 },
  { name: 'redwood', density: 1, group: 'conifer', maxSlope: 0.68 },
  { name: 'spruce', density: 1, group: 'conifer', maxSlope: 0.7 },
  { name: 'birch', density: 1, group: 'broadleaf', maxSlope: 0.65 },
  { name: 'palm', density: 1, group: 'broadleaf', maxSlope: 0.55 },
  { name: 'juniper', density: 1, group: 'aridWoodland', spacing: 7.5, maxSlope: 0.74 },
  { name: 'pinyon', density: 1, group: 'aridWoodland', spacing: 8.0, maxSlope: 0.74 },
  { name: 'scrubOak', density: 1, group: 'aridWoodland', spacing: 6.5, maxSlope: 0.76 },
  {
    name: 'sagebrush',
    density: 0.44,
    group: 'shrub',
    spacing: 3.0,
    maxSlope: 0.82,
    cluster: { scale: 42, threshold: 0.38, strength: 0.72 }
  },
  {
    name: 'rabbitbrush',
    density: 0.34,
    group: 'shrub',
    spacing: 3.0,
    maxSlope: 0.82,
    cluster: { scale: 38, threshold: 0.4, strength: 0.7 }
  },
  {
    name: 'creosote',
    density: 0.22,
    group: 'shrub',
    spacing: 3.4,
    maxSlope: 0.8,
    cluster: { scale: 46, threshold: 0.44, strength: 0.68 }
  },
  {
    name: 'yucca',
    density: 0.2,
    group: 'shrub',
    spacing: 3.2,
    maxSlope: 0.8,
    cluster: { scale: 44, threshold: 0.45, strength: 0.7 }
  },
  {
    name: 'shrub',
    density: 0.28,
    group: 'shrub',
    spacing: 3.0,
    maxSlope: 0.8,
    cluster: { scale: 45, threshold: 0.48, strength: 0.7 }
  },
  {
    name: 'savannahGrass',
    density: 0.46,
    group: 'understory',
    spacing: 2.1,
    maxSlope: 0.84,
    cluster: { scale: 28, threshold: 0.36, strength: 0.74 }
  },
  {
    name: 'bunchgrass',
    density: 0.5,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.86,
    cluster: { scale: 24, threshold: 0.34, strength: 0.72 }
  },
  {
    name: 'fern',
    density: 0.42,
    group: 'understory',
    spacing: 2.1,
    maxSlope: 0.8,
    cluster: { scale: 28, threshold: 0.44, strength: 0.8 }
  },
  {
    name: 'reed',
    density: 0.34,
    group: 'understory',
    spacing: 2.2,
    maxSlope: 0.8,
    cluster: { scale: 20, threshold: 0.42, strength: 0.8 }
  },
  { name: 'boulder', density: 0.14 },
  { name: 'rock', density: 0.2 }
]

export function parseViewPreset(raw: string | null): ViewPreset {
  if (!raw) return 'coastal'
  const lower = raw.toLowerCase()
  if (lower === 'coast' || lower === 'coastal') return 'coastal'
  if (lower === 'forest' || lower === 'valley') return 'forest'
  if (lower === 'river' || lower === 'rivers') return 'river'
  if (lower === 'orbit' || lower === 'planet' || lower === 'orbital') return 'orbit'
  return 'coastal'
}

export function parseWeatherPreset(raw: string | null): WeatherPreset {
  if (!raw) return 'breezy'
  const lower = raw.toLowerCase()
  return (WEATHER_PRESETS as readonly string[]).includes(lower) ? (lower as WeatherPreset) : 'breezy'
}

export function parseSeed(raw: string | null): number | string {
  if (!raw) return 7
  const n = Number(raw)
  return Number.isFinite(n) && raw.trim() !== '' ? n : raw
}

function slopeAt(world: World, x: number, z: number, d = 24): number {
  const gx = (world.height(x + d, z) - world.height(x - d, z)) / (2 * d)
  const gz = (world.height(x, z + d) - world.height(x, z - d)) / (2 * d)
  return Math.hypot(gx, gz)
}

function lineClear(
  world: World,
  cam: readonly [number, number, number],
  target: readonly [number, number, number],
  margin = 4
): boolean {
  for (let i = 1; i <= 8; i++) {
    const t = i / 9
    const x = cam[0] + (target[0] - cam[0]) * t
    const y = cam[1] + (target[1] - cam[1]) * t
    const z = cam[2] + (target[2] - cam[2]) * t
    if (y < world.height(x, z) + margin) return false
  }
  return true
}

/** Finds deterministic coastal cove, forested valley, and river bank showcase views on a globe surface. */
function findSurfaceSites(world: World): SurfaceSites {
  const s = createSample(8)
  const ns = createSample(8)
  const seaAt = (x: number, z: number) => world.options.seaLevel - globeDrop(x, z)

  let bestCoast: {
    x: number
    z: number
    cam: [number, number, number]
    tgt: [number, number, number]
    score: number
  } | null = null
  let bestForest: {
    x: number
    z: number
    cam: [number, number, number]
    tgt: [number, number, number]
    score: number
  } | null = null
  let bestRiver: {
    x: number
    z: number
    cam: [number, number, number]
    tgt: [number, number, number]
    score: number
  } | null = null

  const step = 160
  for (let x = -4800; x <= 4800; x += step) {
    for (let z = -4800; z <= 4800; z += step) {
      world.sample(x, z, s)
      const sea = seaAt(x, z)
      const relElev = s.elevation - sea
      const biomeId = world.options.biomes[s.biomes[0]].id
      const distPenalty = Math.hypot(x, z) * 0.00008

      if (
        relElev >= 8 &&
        relElev <= 36 &&
        s.river < 0.02 &&
        s.temperature > 7 &&
        Math.abs(x) <= 3200 &&
        Math.abs(z) <= 3200
      ) {
        for (let a = 0; a < 8; a++) {
          const ang = (a / 8) * Math.PI * 2
          const dx = Math.cos(ang)
          const dz = Math.sin(ang)
          const back = world.height(x - dx * 80, z - dz * 80) - seaAt(x - dx * 80, z - dz * 80)
          const r120 = world.height(x + dx * 120, z + dz * 120) - seaAt(x + dx * 120, z + dz * 120)
          const r280 = world.height(x + dx * 280, z + dz * 280) - seaAt(x + dx * 280, z + dz * 280)
          const r600 = world.height(x + dx * 600, z + dz * 600) - seaAt(x + dx * 600, z + dz * 600)
          const r1200 = world.height(x + dx * 1200, z + dz * 1200) - seaAt(x + dx * 1200, z + dz * 1200)
          if (back <= relElev - 2 || r120 <= 1.5 || r120 >= relElev - 2 || r280 >= -2 || r600 >= -5 || r1200 >= -6)
            continue
          const camX = x - dx * 65
          const camZ = z - dz * 65
          const camH = world.height(camX, camZ)
          const cam: [number, number, number] = [camX, Math.max(camH + 10, s.elevation + 14), camZ]
          const tgtX = x + dx * 240
          const tgtZ = z + dz * 240
          const tgt: [number, number, number] = [
            tgtX,
            Math.max(seaAt(tgtX, tgtZ) + 1.5, world.height(tgtX, tgtZ) + 1.5),
            tgtZ
          ]
          if (slopeAt(world, camX, camZ) < 0.35 && lineClear(world, cam, tgt, 3)) {
            const score =
              (GREEN_BIOMES.has(biomeId) ? 10 : 0) +
              Math.min(18, -r1200) * 0.35 +
              (s.river > 0.005 ? 2 : 0) -
              Math.hypot(x, z) * 0.004
            if (!bestCoast || score > bestCoast.score) bestCoast = { x, z, cam, tgt, score }
          }
        }
      }

      if (
        FOREST_BIOMES.has(biomeId) &&
        relElev > 14 &&
        relElev < 85 &&
        s.temperature > 7 &&
        s.temperature < 19 &&
        s.river < 0.04
      ) {
        const sl = slopeAt(world, x, z, 30)
        if (sl < 0.25) {
          for (let a = 0; a < 8; a++) {
            const ang = (a / 8) * Math.PI * 2
            const dx = Math.cos(ang)
            const dz = Math.sin(ang)
            const camX = x - dx * 55
            const camZ = z - dz * 55
            const camG = world.height(camX, camZ)
            const midS = world.sample(x + dx * 120, z + dz * 120, ns)
            const midB = world.options.biomes[midS.biomes[0]].id
            const farH = world.height(x + dx * 900, z + dz * 900)
            const cam: [number, number, number] = [camX, camG + 8.5, camZ]
            const tgt: [number, number, number] = [x + dx * 165, Math.max(midS.elevation + 18, camG + 13), z + dz * 165]
            if (
              camG >= s.elevation - 4 &&
              camG <= s.elevation + 24 &&
              FOREST_BIOMES.has(midB) &&
              midS.elevation < cam[1] - 2 &&
              farH < camG + 190 &&
              slopeAt(world, camX, camZ) < 0.28 &&
              lineClear(world, cam, tgt, 5)
            ) {
              const score =
                s.weights[0] * 6 +
                (FOREST_BIOMES.has(midB) ? 4 : 0) +
                Math.min(140, Math.max(0, farH - midS.elevation)) * 0.03 +
                (1 - sl) * 4 -
                distPenalty
              if (!bestForest || score > bestForest.score) bestForest = { x, z, cam, tgt, score }
            }
          }
        }
      }

      if (s.river > 0.48 && !Number.isNaN(s.waterLevel) && s.elevation < s.waterLevel - 0.8 && s.temperature > 6) {
        for (let a = 0; a < 8; a++) {
          const ang = (a / 8) * Math.PI * 2
          const dx = Math.cos(ang)
          const dz = Math.sin(ang)
          const r1 = world.sample(x + dx * 90, z + dz * 90, ns).river
          const r2 = world.sample(x + dx * 200, z + dz * 200, ns).river
          if (r1 > 0.25 && r2 > 0.15) {
            const px = -dz
            const pz = dx
            for (const side of [1, -1]) {
              const bx = x + px * 22 * side - dx * 20
              const bz = z + pz * 22 * side - dz * 20
              const bh = world.height(bx, bz)
              if (bh > s.waterLevel + 1 && bh < s.waterLevel + 10) {
                const cam: [number, number, number] = [bx, Math.max(bh + 7, s.waterLevel + 9), bz]
                const tgt: [number, number, number] = [x + dx * 150, s.waterLevel + 1, z + dz * 150]
                if (lineClear(world, cam, tgt, 2.5)) {
                  const score =
                    s.river * 6 +
                    r1 * 5 +
                    r2 * 4 +
                    (LUSH_RIVER_BIOMES.has(biomeId) ? 10 : GREEN_BIOMES.has(biomeId) ? 4 : 0) -
                    distPenalty
                  if (!bestRiver || score > bestRiver.score) bestRiver = { x, z, cam, tgt, score }
                }
              }
            }
          }
        }
      }
    }
  }

  return {
    coastal: bestCoast
      ? { position: bestCoast.cam, target: bestCoast.tgt, label: 'Coastal vista' }
      : {
          position: [-80, world.height(-80, 0) + 16, 0],
          target: [120, Math.max(seaAt(120, 0) + 1.5, world.height(120, 0)), 0],
          label: 'Coastal vista'
        },
    forest: bestForest
      ? { position: bestForest.cam, target: bestForest.tgt, label: 'Forest valley' }
      : {
          position: [540, world.height(540, -400) + 15, -400],
          target: [720, world.height(720, -240) + 8, -240],
          label: 'Forest valley'
        },
    river: bestRiver
      ? { position: bestRiver.cam, target: bestRiver.tgt, label: 'River bank' }
      : {
          position: [-365, world.height(-365, 400) + 10, 400],
          target: [-240, world.height(-240, 460) + 2, 460],
          label: 'River bank'
        }
  }
}

/** Finds a sunlit coastal continent coordinate on the planetary globe for orbital framing. */
function findOrbitCoast(world: World, sunDir: THREE.Vector3): [number, number] {
  const probe = createSample()
  let fallback: [number, number] = [16, -14]
  let hasFallback = false
  for (let lat = 35; lat >= -35; lat -= 5) {
    for (let lon = -160; lon <= 160; lon += 5) {
      const f = world.frameAt(lat, lon)
      const len = Math.hypot(f.origin[0], f.origin[1], f.origin[2]) || 1
      const ndotl = (f.origin[0] * sunDir.x + f.origin[1] * sunDir.y + f.origin[2] * sunDir.z) / len
      world.sampleAt(f.origin[0], f.origin[1], f.origin[2], probe)
      if (probe.elevation > world.options.seaLevel + 1 && probe.elevation < 60 && probe.continentalness < 0.08) {
        if (ndotl > 0.55) return [lat, lon]
        if (!hasFallback) {
          fallback = [lat, lon]
          hasFallback = true
        }
      }
    }
  }
  return fallback
}

/** Creates the surface world runtime composing terrain, sky, clouds, water, vegetation, grass, fauna, and weather. */
export async function createSurfaceRuntime(
  ctx: SceneContext,
  seed: number | string,
  weatherPreset: WeatherPreset
): Promise<SurfaceRuntime> {
  const { renderer, isWebGPU, initialView, setHud: setHudText } = ctx
  const demoLoader = getDemoLoader()
  const surfaceTask = demoLoader.task('surface', 88, 'Generating temperate region & terrain…')
  setHudText('generating temperate region & terrain…')
  const world = createGlobeWorld({ seed, seaLevel: 0, continents: { landBias: 0.04 } })
  await yieldToMain()
  const sites = findSurfaceSites(world)
  surfaceTask.update(0.08, 'Preparing surface terrain meshes…')
  await yieldToMain()

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 500_000)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.maxDistance = 350_000

  const startFraming = sites[initialView === 'orbit' ? 'coastal' : initialView]
  camera.position.set(...startFraming.position)
  controls.target.set(...startFraming.target)
  controls.update()

  const terrain = await WorldTerrain.create({
    world,
    camera,
    pool: worldWorkers(),
    buildBudget: 14,
    origin: world.frame.origin,
    viewDistance: 240_000,
    receiveShadow: true,
    castShadow: false,
    keepAlive: 120,
    material: { detail: 1.45, detailScale: 1.5, detailDistance: 320, bump: 1.4 }
  })
  await warmTerrainAsync(terrain, 250, (f, d) => surfaceTask.update(0.08 + f * 0.14, d))
  scene.add(terrain.object)

  const sky = await Sky.create({
    renderer,
    scene,
    camera,
    world,
    clock: { date: '2026-07-20T15:30:00Z', dayLength: 600, paused: false },
    observer: { latitude: 44, longitude: 0 },
    shootingStars: { rate: 25, shower: 60 },
    atmosphere: DEMO_GLOBE_ATMOSPHERE,
    lighting: {
      autoExposure: true,
      exposureKey: 0.38,
      exposureRange: [0.35, 3.2],
      fogDensity: 0.00014,
      shadows: true,
      lightDistance: 320,
      environmentIntensity: 0.58,
      sunIntensity: 3.6
    },
    clouds: { ...DEMO_GLOBE_CLOUDS, ...SKY_CLOUDS[weatherPreset] },
    onProgress: (f, d) => surfaceTask.update(0.22 + f * 0.22, d)
  })
  Object.assign(sky.sun.shadow.camera, { left: -170, right: 170, top: 170, bottom: -170, near: 1, far: 700 })
  sky.sun.shadow.camera.updateProjectionMatrix() // centred on the camera (the sky's default), not the orbit target
  sky.update(0)
  syncGlobeTerrain(terrain, world, sky.state.sunDirection)

  const weather = new Weather({ seed, ...WEATHER_CONFIGS[weatherPreset] }, world)
  // Rain, snow, storms and lightning follow the clouds the sky draws (planet-centred point -> render space),
  // scaled by the sky's coverage so scattered fair-weather cumulus stays dry. The surface weather runs on the
  // sky's clock (see the loop), so a past time is the cover of the clouds that drifted over then.
  const [ox, oy, oz] = world.frame.origin
  weather.setCloudSource((x, y, z, time) => sky.cloudCover(x - ox, y - oy, z - oz, time) * sky.settings.clouds.coverage)
  const clouds = await WeatherClouds.create({
    weather,
    camera,
    altitude: 1450,
    coverage: 0.14,
    opacity: 0,
    mapWidth: 512,
    mapHeight: 256,
    budgetMs: 12,
    onProgress: (f, d) => surfaceTask.update(0.44 + f * 0.06, d)
  })
  clouds.object.visible = false
  scene.add(clouds.object)

  const field = new StateField({ center: [camera.position.x, camera.position.z], size: 1024, resolution: 128 })
  const look = new StateLook()
  const shaderTime = uniform(0)
  const fieldNodes = field.node()
  applyMaterialStatesTo(
    terrain.material,
    { wetness: fieldNodes.wetness, snow: fieldNodes.snow },
    { look, time: shaderTime, streaks: false }
  )

  setHudText('building ocean & rivers…')
  surfaceTask.update(0.52, 'Creating ocean & rivers…')
  await yieldToMain()
  const ocean = await Ocean.create({
    camera,
    renderer,
    world,
    sun: sky.sun,
    origin: world.frame.origin,
    environment: scene.environment,
    skyColor: '#8ab7de',
    horizonColor: '#d8e6f2',
    scatterColor: '#0b3247'
  })
  scene.add(ocean.object)

  const rivers = await Rivers.create({
    camera,
    renderer,
    world,
    sun: sky.sun,
    origin: world.frame.origin,
    environment: scene.environment,
    resolution: 64,
    maxDistance: 1200,
    buildBudget: 3,
    onProgress: (f, d) => surfaceTask.update(0.55 + f * 0.1, d)
  })
  scene.add(rivers.object)

  setHudText('growing biome forests & impostors…')
  const bestSpecies: Record<string, number> = {}
  for (const b of world.options.biomes) {
    for (const entry of b.scatter) {
      bestSpecies[entry.species] = Math.max(bestSpecies[entry.species] ?? 0, entry.probability)
    }
  }
  const cameraPositions = [sites.coastal.position, sites.forest.position, sites.river.position]
  const SMALL_FLORA_RE =
    /^(fern|reed|sagebrush|rabbitbrush|creosote|yucca|savannahGrass|bunchgrass|shrub|boulder|rock)$/
  const scatterReach = isWebGPU ? 280 : 220
  // WebGL keeps half the trees the cover asks for: its forest view then draws about the triangles it drew before 133.
  const treeShare = isWebGPU ? 1 : 0.5
  // Cover tiles build on the worker pool while the layers are made; the first scatter tiles read them.
  const cover = createCoverReader(world, worldWorkers())
  const coverReady = cover.follow(camera.position.x, camera.position.z, scatterReach)
  const canopy = createCanopyDensity(
    world,
    VEGETATION_SPECIES.map((sp) => sp.name).filter((n) => !SMALL_FLORA_RE.test(n)),
    cover.at
  )
  const vegSample = createSample(8)
  const vegCheckSample = createSample(8)
  let lastVegX = NaN
  let lastVegZ = NaN
  const sampleRaw = (lx: number, lz: number, out: typeof vegSample) => {
    const bp = world.frame.basePoint(lx, lz)
    world.sampleAt(bp[0], bp[1], bp[2], out)
    return out
  }
  const sampleVegCached = (lx: number, lz: number) => {
    if (lx === lastVegX && lz === lastVegZ) return vegSample
    lastVegX = lx
    lastVegZ = lz
    return sampleRaw(lx, lz, vegSample)
  }
  const isNearWaterFlora = (lx: number, lz: number, margin: number): boolean => {
    const seaElev = world.options.seaLevel
    for (const [dx, dz] of [
      [0, 0],
      [margin, 0],
      [-margin, 0],
      [0, margin],
      [0, -margin]
    ]) {
      const s = dx === 0 && dz === 0 ? sampleVegCached(lx, lz) : sampleRaw(lx + dx, lz + dz, vegCheckSample)
      if (s.elevation < seaElev + 0.85) return true
      if (!Number.isNaN(s.waterLevel) && s.elevation <= s.waterLevel + 0.6) return true
      if (s.river > 0.012) return true
    }
    return false
  }
  const biomeDensity = (name: string, x: number, z: number) => {
    const isSmall = SMALL_FLORA_RE.test(name)
    // Keep tall trees out of the immediate showcase camera lenses while preserving ferns/rocks/scrub.
    if (!isSmall) {
      for (const p of cameraPositions) {
        if (Math.hypot(x - p[0], z - p[2]) < 22) return 0
      }
    }
    let s: typeof vegSample
    if (name === 'reed') {
      s = sampleVegCached(x, z)
      if (Number.isNaN(s.waterLevel) || s.waterLevel > s.elevation + 0.4 || s.elevation > s.waterLevel + 1.3) return 0
    } else if (isNearWaterFlora(x, z, isSmall ? 1.5 : 4.5)) {
      return 0
    } else {
      s = sampleVegCached(x, z)
    }
    const aboveSea = s.elevation - world.options.seaLevel
    if (name !== 'reed' && aboveSea < (isSmall ? 0.9 : 2.1)) return 0
    if (s.temperature < world.options.ground.snowTemperature) return 0
    if (canopy.trees.has(name)) return canopy.density(name, x, z, s) * treeShare
    let density = 0
    for (let k = 0; k < s.count; k++) {
      const entry = world.options.biomes[s.biomes[k]].scatter.find((item) => item.species === name)
      if (entry) density += s.weights[k] * entry.probability
    }
    if (density > 0) return Math.min(1, density / (bestSpecies[name] || 1))
    const shoreFactor = THREE.MathUtils.smoothstep(aboveSea, 1.0, 3.4)
    if (name === 'sagebrush' || name === 'bunchgrass' || name === 'savannahGrass') return 0.34 * shoreFactor
    if (name === 'rabbitbrush' || name === 'creosote' || name === 'yucca') return 0.2 * shoreFactor
    if (name === 'juniper' || name === 'pinyon' || name === 'scrubOak')
      return 0.14 * THREE.MathUtils.smoothstep(aboveSea, 2.4, 8.5)
    if (name === 'cottonwood' && s.valley > 0.15) return 0.2 * THREE.MathUtils.smoothstep(aboveSea, 1.8, 4.0)
    return 0
  }

  const { bakeVegetationImpostors, createVegetationLayers } = await import('threejs-trees')
  const numericSeed = (seedOf(seed) % 99_999) + 1
  const layers = await createVegetationLayers({
    species: VEGETATION_SPECIES,
    variants: 1,
    seed: numericSeed,
    castShadow: true,
    // Full mesh to 40 m, crossfading into the far mesh to 120 m (common 114); `?crossfade=0` switches without it.
    lodDistances: [40, 120, 560],
    crossfade: Number(new URLSearchParams(globalThis.location?.search).get('crossfade') ?? 8),
    impostor: { mode: 'octahedral', frames: 4, size: 128, hemisphere: true, alphaTest: 0.5 },
    density: biomeDensity,
    onProgress: (done, total, d) =>
      demoLoader.task('surface', 88).update(0.65 + (total > 0 ? done / total : 1) * 0.2, d),
    weather: {
      wetness: fieldNodes.wetness,
      snow: fieldNodes.snow,
      damage: fieldNodes.damage
    }
  })

  await coverReady
  const scatter = await Scatter.createAsync({
    camera,
    frame: world.frame,
    origin: world.frame.origin,
    terrain: world.height,
    layers,
    seed: numericSeed,
    maxDistance: scatterReach,
    buildBudget: 2,
    warmupMs: 650,
    onProgress: (f, d) => demoLoader.task('surface', 88).update(0.85 + f * 0.05, d)
  })
  scene.add(scatter.object)
  exposeScatterForDebug(scatter)
  let disposed = false
  if (ctx.impostors)
    afterFirstFrame(async () => {
      if (!disposed && (await bakeVegetationImpostors(layers, renderer, () => disposed)) && !disposed)
        scatter.set({ layers })
    })

  setHudText('seeding coastal & valley grass…')
  const grassSample = createSample(8)
  let lastGrassX = NaN
  let lastGrassZ = NaN
  const sampleGrassCached = (lx: number, lz: number) => {
    if (lx === lastGrassX && lz === lastGrassZ) return grassSample
    lastGrassX = lx
    lastGrassZ = lz
    return sampleRaw(lx, lz, grassSample)
  }
  const biomeTintTable = new Float32Array(world.options.biomes.length * 3)
  {
    const baseStyle = grassPresets.utahSteppe
    const bc0 = new THREE.Color(baseStyle.baseColor)
    const bc1 = new THREE.Color(baseStyle.tipColor)
    const bm = [bc0.r * 0.45 + bc1.r * 0.55, bc0.g * 0.45 + bc1.g * 0.55, bc0.b * 0.45 + bc1.b * 0.55]
    const tc0 = new THREE.Color()
    const tc1 = new THREE.Color()
    const gc = new THREE.Color()
    for (let i = 0; i < world.options.biomes.length; i++) {
      const b = world.options.biomes[i]
      const pName = (
        b.grass.preset && b.grass.preset in grassPresets ? b.grass.preset : 'utahSteppe'
      ) as GrassPresetName
      const st = grassPresets[pName]
      tc0.set(st.baseColor)
      tc1.set(st.tipColor)
      gc.set(b.groundTint)
      const tr = (tc0.r * 0.45 + tc1.r * 0.55) * 0.72 + bm[0] * gc.r * 1.25 * 0.28
      const tg = (tc0.g * 0.45 + tc1.g * 0.55) * 0.72 + bm[1] * gc.g * 1.25 * 0.28
      const tb = (tc0.b * 0.45 + tc1.b * 0.55) * 0.72 + bm[2] * gc.b * 1.25 * 0.28
      biomeTintTable[i * 3] = Math.min(1.45, Math.max(0.85, (tr + 0.04) / (bm[0] + 0.04)))
      biomeTintTable[i * 3 + 1] = Math.min(1.45, Math.max(0.85, (tg + 0.04) / (bm[1] + 0.04)))
      biomeTintTable[i * 3 + 2] = Math.min(1.45, Math.max(0.85, (tb + 0.04) / (bm[2] + 0.04)))
    }
  }
  const grassColorOut: [number, number, number] = [1, 1, 1]
  const grassTerrain = (x: number, z: number): number => {
    const s = sampleGrassCached(x, z)
    if (s.elevation < world.options.seaLevel + 0.9) return NaN
    if (!Number.isNaN(s.waterLevel) && s.elevation <= s.waterLevel + 0.55) return NaN
    if (s.river > 0.012) return NaN
    if (s.temperature < world.options.ground.snowTemperature) return NaN
    return world.height(x, z)
  }
  const grass = await Grass.create({
    camera,
    renderer,
    frame: world.frame,
    origin: world.frame.origin,
    terrain: grassTerrain,
    sun: sky.sun,
    preset: 'utahSteppe',
    type: 'blades',
    detail: 'ambient',
    tileSize: 25,
    maxDistance: isWebGPU ? 105 : 90,
    bladeWidth: 0.045,
    lods: isWebGPU
      ? [
          { distance: 16, density: 1, segments: 2 },
          { distance: 38, density: 0.38, segments: 1 },
          { distance: 72, density: 0.14, segments: 1 },
          { distance: 105, density: 0.04, segments: 1 }
        ]
      : [
          { distance: 14, density: 1, segments: 2 },
          { distance: 34, density: 0.35, segments: 1 },
          { distance: 65, density: 0.12, segments: 1 },
          { distance: 90, density: 0.04, segments: 1 }
        ],
    maxBladeHeight: 0.34,
    cameraClearance: 2.6,
    maxSlope: 0.82,
    buildBudget: 2,
    onProgress: (f, d) => demoLoader.task('surface', 88).update(0.9 + f * 0.05, d),
    density: (x, z) => {
      const s = sampleGrassCached(x, z)
      const aboveSea = s.elevation - world.options.seaLevel
      const aboveWater = Number.isNaN(s.waterLevel) ? Infinity : s.elevation - s.waterLevel
      if (aboveSea < 0.9 || aboveWater < 0.55 || s.river > 0.012) return 0
      const seaFade = THREE.MathUtils.smoothstep(aboveSea, 0.9, 2.2)
      const waterFade = Number.isNaN(s.waterLevel) ? 1 : THREE.MathUtils.smoothstep(aboveWater, 0.55, 1.4)
      const snowFade = THREE.MathUtils.smoothstep(
        s.temperature,
        world.options.ground.snowTemperature,
        world.options.ground.snowTemperature + 3.0
      )
      let cov = 0
      for (let k = 0; k < s.count; k++) {
        const b = world.options.biomes[s.biomes[k]]
        if (b?.grass.preset) cov += s.weights[k] * b.grass.coverage
      }
      const baseCov = cov > 0.02 ? Math.max(cov, 0.78) : 0.72
      return Math.min(1, baseCov * seaFade * waterFade * snowFade)
    },
    sampleColor: (x, z) => {
      const s = sampleGrassCached(x, z)
      let r = 0,
        g = 0,
        b = 0,
        wSum = 0
      for (let k = 0; k < s.count; k++) {
        const idx = s.biomes[k]
        const w = s.weights[k]
        r += biomeTintTable[idx * 3] * w
        g += biomeTintTable[idx * 3 + 1] * w
        b += biomeTintTable[idx * 3 + 2] * w
        wSum += w
      }
      if (wSum > 1e-4) {
        grassColorOut[0] = r / wSum
        grassColorOut[1] = g / wSum
        grassColorOut[2] = b / wSum
      } else {
        grassColorOut[0] = grassColorOut[1] = grassColorOut[2] = 1
      }
      return grassColorOut
    }
  })
  scene.add(grass.object)

  setHudText('spawning fish schools & bird flocks…')
  demoLoader.task('surface', 88).update(0.96, 'Spawning wildlife & fish…')
  const fauna = await Fauna.create({
    camera,
    renderer,
    world,
    origin: world.frame.origin,
    seed,
    predators: [{ object: camera, radius: 3 }],
    fish: { density: 90, maxDistance: 200, castShadow: false },
    birds: { density: 42, maxDistance: 280, castShadow: false }
  })
  scene.add(fauna.object)
  await warmTerrainAsync(terrain, 120)
  await warmRiversAsync(rivers, 300)
  scatter.setOrigin(world.frame.origin, world.frame)
  scatter.update(14)
  grass.setOrigin(world.frame.origin, world.frame)
  await warmGrassAsync(grass, 250)

  // Render space is the planet frame shifted by world.frame.origin; without it they read the weather at the equator.
  const rain = new Precipitation({ weather, camera }).setOrigin(world.frame.origin)
  const lightning = new Lightning({ weather, camera, radius: 4500 }).setOrigin(world.frame.origin)
  scene.add(rain.object, lightning.object)

  return {
    world,
    scene,
    camera,
    controls,
    terrain,
    sky,
    weather,
    clouds,
    field,
    look,
    ocean,
    rivers,
    layers,
    scatter,
    cover,
    grass,
    fauna,
    rain,
    lightning,
    shaderTime,
    sites,
    dispose: () => {
      disposed = true
      rain.dispose()
      lightning.dispose()
      clouds.dispose()
      field.dispose()
      fauna.dispose()
      grass.dispose()
      scatter.dispose()
      cover.dispose()
      disposeLayers(layers)
      rivers.dispose()
      ocean.dispose()
      sky.dispose()
      terrain.dispose()
      controls.dispose()
    }
  }
}

/** Creates the spherical earthLike orbital panorama runtime on the same deterministic shared seed. */
export async function createOrbitRuntime(
  ctx: SceneContext,
  seed: number | string,
  weatherPreset: WeatherPreset
): Promise<OrbitRuntime> {
  const { renderer, isWebGPU, setHud: setHudText } = ctx
  const demoLoader = getDemoLoader()
  setHudText('baking planetary globe & atmosphere…')
  const world = new World(earthLike({ seed, radius: DEMO_GLOBE_RADIUS }))
  const sunDir = new THREE.Vector3(
    -Math.sin(Math.PI / 4),
    Math.sin((-5 * Math.PI) / 180),
    Math.cos(Math.PI / 4)
  ).normalize()
  const [cLat, cLon] = findOrbitCoast(world, sunDir)
  world.set({ origin: [cLat, cLon] })

  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#010207')
  const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 1, 1e7)

  const savedState = {
    focus: [...world.frameAt(cLat, cLon).origin] as [number, number, number],
    distance: 265_000,
    azimuth: 0.6,
    elevation: 0.45
  }
  const controls = new SurfaceControls(camera, renderer.domElement, world, {
    focus: savedState.focus,
    distance: savedState.distance,
    minElevation: 0.05
  })
  controls.update()

  const terrain = await WorldTerrain.create({
    world,
    camera,
    pool: worldWorkers(),
    origin: controls.origin
  })
  scene.add(terrain.object)

  const sun = new THREE.DirectionalLight('#fff5e6', 3.1)
  sun.position.copy(sunDir)
  scene.add(sun, new THREE.HemisphereLight('#a9cbff', '#2b241c', 0.55))

  const weather = new Weather({ seed, ...WEATHER_CONFIGS[weatherPreset] }, world)
  const atmosphere = new WeatherAtmosphere({
    weather,
    camera,
    height: 4400,
    stars: 0.85,
    aerialStrength: 0.45
  })
  scene.add(atmosphere.object)

  const orbitTask = demoLoader.task('orbit', 88, 'Baking global planetary clouds & maps…')
  const mapW = isWebGPU ? 2048 : 1024
  const mapH = isWebGPU ? 1024 : 512
  const clouds = await WeatherClouds.create({
    weather,
    camera,
    altitude: 2200,
    coverage: -0.12,
    opacity: 0.84,
    mapWidth: mapW,
    mapHeight: mapH,
    budgetMs: 12,
    onProgress: (f, d) => orbitTask.update(f * 0.3, d)
  })
  scene.add(clouds.object)

  const baked = await bakePlanetMapsAsync(world, {
    width: mapW,
    height: mapH,
    budgetMs: 12,
    pool: worldWorkers(),
    onProgress: (f, d) => orbitTask.update(0.3 + f * 0.4, d)
  })
  const planetTex = createPlanetTextures(baked)
  const pop = await generatePlanetPopulationAsync(world, {
    seed: world.options.seed,
    budgetMs: 12,
    onProgress: (f, d) => orbitTask.update(0.7 + f * 0.25, d)
  })
  const nightPixels = renderPlanetNightLights(pop, { width: mapW, height: mapH })
  const nightTex = createPlanetNightLightsTexture(nightPixels, mapW, mapH)
  orbitTask.done('Orbit view ready')

  terrain.setPlanetMaps({
    albedoMap: planetTex.albedoMap,
    surfaceMaskMap: planetTex.surfaceMaskMap,
    nightLightsMap: nightTex,
    cloudMap: clouds.cloudMap,
    nightLightsIntensity: 3.4,
    cloudShadowStrength: 0.78,
    cloudAltitude: clouds.options.altitude
  })

  const ocean = await Ocean.create({
    camera,
    renderer,
    world,
    sun,
    origin: controls.origin,
    skyColor: '#9ec3e6',
    horizonColor: '#dfeaf2',
    scatterColor: '#0b3247'
  })
  scene.add(ocean.object)

  return {
    world,
    scene,
    camera,
    controls,
    savedState,
    terrain,
    weather,
    atmosphere,
    clouds,
    ocean,
    sun,
    sunDir,
    planetTex,
    nightTex,
    dispose: () => {
      controls?.dispose()
      ocean.dispose()
      clouds.dispose()
      atmosphere.dispose()
      terrain.dispose()
      planetTex.albedoMap.dispose()
      planetTex.surfaceMaskMap.dispose()
      nightTex.dispose()
    }
  }
}

/** The showcase folder's values (both pages' panels edit this object). */
export interface ShowcaseUi {
  view: ViewPreset
  weather: WeatherPreset
  timeOfDay: number
  timeScale: number
  paused: boolean
  sunLongitude: number
  sunTilt: number
  seed: string
  voxel: number
  voxelSize: number
}

/** One class of the options panel: the live instance, and the options the panel starts from. */
export interface PanelTarget {
  pkg: string
  name: string
  // biome-ignore lint/suspicious/noExplicitAny: each class's own set() input, as panel.ts's classOf takes it
  instance: { set: (input: any) => unknown }
  // biome-ignore lint/suspicious/noExplicitAny: each class's own options interface
  options: Record<string, any>
}

/** The combined world showcase: the surface and orbit runtimes, the active view and weather, and the frame loop. */
export class WorldShowcase {
  surface: SurfaceRuntime | null = null
  orbit: OrbitRuntime | null = null
  activeView: ViewPreset
  activeWeather: WeatherPreset
  currentSeed: number | string
  readonly ui: ShowcaseUi
  /** Called when the view or weather changes, so the page can refresh its controls and buttons. */
  onChange: () => void = () => {}

  private readonly embed: boolean
  private switchingView = false
  private readonly backendLabel: string
  private readonly hudSample = createSample(8)
  private readonly tmpColor = new THREE.Color()
  private readonly skyBlueTint = new THREE.Color('#275d9b')
  private weatherTime = 15.5 * 3600
  private lastTick = performance.now()
  // The HUD reads the page's frame meter, so both show the same number (the meter skips >1 s stalls, which a
  // per-loop counter averaged in and read as ~1 fps after every hitch).
  private readonly fpsMeter = installDemoFpsCounter()
  private slowSyncTick = 0
  private windSyncTick = 0
  private skyFogSynced = -1
  private sunCloud = 1
  private surfaceEnvSynced: THREE.Texture | null = null
  private lastWindSpeed = -1
  private readyPosted = false

  constructor(
    readonly ctx: SceneContext,
    {
      seed,
      weather,
      voxel = 0,
      voxelSize = 1,
      embed = false
    }: { seed: number | string; weather: WeatherPreset; voxel?: number; voxelSize?: number; embed?: boolean }
  ) {
    this.activeView = ctx.initialView
    this.activeWeather = weather
    this.currentSeed = seed
    this.embed = embed
    this.backendLabel = ctx.isWebGPU ? 'WebGPU' : 'WebGL2'
    this.ui = {
      view: ctx.initialView,
      weather,
      timeOfDay: 15.5,
      timeScale: 30,
      paused: false,
      sunLongitude: -45,
      sunTilt: -5,
      seed: String(seed),
      voxel,
      voxelSize
    }
  }

  /** Builds the runtime of the initial view. */
  async init(): Promise<void> {
    const demoLoader = getDemoLoader()
    try {
      if (this.activeView === 'orbit') {
        this.orbit = await createOrbitRuntime(this.ctx, this.currentSeed, this.activeWeather)
      } else {
        this.surface = await createSurfaceRuntime(this.ctx, this.currentSeed, this.activeWeather)
        demoLoader.task('surface', 88).done('Surface view ready')
      }
    } catch (err) {
      demoLoader.fail(err)
      throw err
    }
  }

  /** The active view's scene, camera and controls (null while it builds). */
  get active(): { scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: unknown } | null {
    return (this.activeView === 'orbit' ? this.orbit : this.surface) ?? null
  }

  private attachOrbitControls(rt: OrbitRuntime): void {
    if (rt.controls) return
    const ctrl = new SurfaceControls(rt.camera, this.ctx.renderer.domElement, rt.world, {
      focus: rt.savedState.focus,
      distance: rt.savedState.distance,
      minElevation: 0.05
    })
    ctrl.azimuth = rt.savedState.azimuth
    ctrl.elevation = rt.savedState.elevation
    ctrl.update()
    rt.controls = ctrl
  }

  private detachOrbitControls(rt: OrbitRuntime): void {
    if (!rt.controls) return
    rt.savedState = {
      focus: [...rt.controls.focus] as [number, number, number],
      distance: rt.controls.distance,
      azimuth: rt.controls.azimuth,
      elevation: rt.controls.elevation
    }
    rt.controls.dispose()
    rt.controls = null
  }

  /** Switches to a view, building its runtime first if needed. */
  async setView(next: ViewPreset): Promise<void> {
    if (this.switchingView) return
    this.switchingView = true
    const demoLoader = getDemoLoader()
    try {
      this.activeView = next
      this.ui.view = next
      this.onChange()

      if (next === 'orbit') {
        if (this.surface) this.surface.controls.enabled = false
        if (!this.orbit) {
          demoLoader.show('Preparing orbital globe view…')
          this.orbit = await createOrbitRuntime(this.ctx, this.currentSeed, this.activeWeather)
        } else this.attachOrbitControls(this.orbit)
        const orbit = this.orbit
        this.ctx.renderer.toneMappingExposure = 1.05
        orbit.terrain.setOrigin(orbit.controls?.origin ?? orbit.savedState.focus)
        orbit.ocean.setOrigin(orbit.controls?.origin ?? orbit.savedState.focus)
        orbit.terrain.update()
        orbit.ocean.update(0)
      } else {
        if (this.orbit) this.detachOrbitControls(this.orbit)
        if (!this.surface) {
          demoLoader.show('Preparing surface view…')
          this.surface = await createSurfaceRuntime(this.ctx, this.currentSeed, this.activeWeather)
          demoLoader.task('surface', 88).done('Surface view ready')
        }
        const surface = this.surface
        surface.controls.enabled = true
        const framing = surface.sites[next]
        surface.camera.position.set(...framing.position)
        surface.controls.target.set(...framing.target)
        surface.controls.update()
        surface.field.set({ center: [surface.camera.position.x, surface.camera.position.z] })
        surface.sky.update(0)
        surface.terrain.update()
        surface.ocean.update(0)
        surface.rivers.update(0, 14)
        surface.scatter.update(14)
        surface.grass.update(14)
        surface.fauna.update(0)
        this.applyVoxel()
      }
      this.onChange()
    } finally {
      this.switchingView = false
    }
  }

  setWeather(preset: WeatherPreset): void {
    this.activeWeather = preset
    this.ui.weather = preset
    const cfg = WEATHER_CONFIGS[preset]
    this.surface?.weather.set(cfg)
    this.surface?.sky.set({ clouds: SKY_CLOUDS[preset] })
    if (this.orbit) {
      this.orbit.weather.set(cfg)
      this.orbit.clouds.rebake(0)
    }
    this.onChange()
  }

  /** The next weather preset (the W key). */
  cycleWeather(): void {
    this.setWeather(WEATHER_PRESETS[(WEATHER_PRESETS.indexOf(this.activeWeather) + 1) % WEATHER_PRESETS.length])
  }

  /** Rebuilds the active view's runtime on another seed (the other view is rebuilt when next shown). */
  async rebuildForSeed(nextSeed: number | string): Promise<void> {
    this.currentSeed = nextSeed
    const prevSurface = this.surface
    const prevOrbit = this.orbit
    this.surface = null
    this.orbit = null
    prevSurface?.dispose()
    prevOrbit?.dispose()
    if (this.activeView === 'orbit') this.orbit = await createOrbitRuntime(this.ctx, nextSeed, this.activeWeather)
    else this.surface = await createSurfaceRuntime(this.ctx, nextSeed, this.activeWeather)
    await this.setView(this.activeView)
  }

  /** One voxel style for the whole world: terrain, trees and rocks, scatter placement and water. */
  applyVoxel(): void {
    const v = { voxel: this.ui.voxel, voxelSize: this.ui.voxelSize }
    setTreeEnvironment(v)
    if (!this.surface) return
    this.surface.terrain.set({ material: v })
    this.surface.scatter.set(v)
    this.surface.ocean.set(v)
    this.surface.rivers.set(v)
  }

  /** Points the orbit view's sun at `ui.sunLongitude` / `ui.sunTilt`. */
  updateOrbitSun(): void {
    if (!this.orbit) return
    const az = THREE.MathUtils.degToRad(this.ui.sunLongitude)
    const el = THREE.MathUtils.degToRad(this.ui.sunTilt)
    const ce = Math.cos(el)
    this.orbit.sunDir.set(ce * Math.sin(az), Math.sin(el), ce * Math.cos(az)).normalize()
  }

  setTimeOfDay(hours: number): void {
    this.surface?.sky.setTimeOfDay(hours)
  }

  setAspect(aspect: number): void {
    for (const rt of [this.surface, this.orbit]) {
      if (!rt) continue
      rt.camera.aspect = aspect
      rt.camera.updateProjectionMatrix()
    }
  }

  /** The classes the options panel edits (the surface's packages; none before the surface view is built). */
  panelTargets(): PanelTarget[] {
    const s = this.surface
    if (!s) return []
    const { layers: _layers, frame: _frame, ...scatterSettings } = s.scatter.settings
    const fish = s.fauna.layers.fish
    const birds = s.fauna.layers.birds
    return [
      { pkg: 'threejs-biomes', name: 'WorldTerrain', instance: s.terrain, options: s.terrain.options },
      { pkg: 'threejs-sky', name: 'Sky', instance: s.sky, options: s.sky.settings },
      { pkg: 'threejs-weathering', name: 'Weather', instance: s.weather, options: s.weather.options },
      { pkg: 'threejs-weathering', name: 'WeatherClouds', instance: s.clouds, options: s.clouds.options },
      { pkg: 'threejs-weathering', name: 'Precipitation', instance: s.rain, options: s.rain.options },
      { pkg: 'threejs-weathering', name: 'Lightning', instance: s.lightning, options: s.lightning.options },
      { pkg: 'threejs-weathering', name: 'StateLook', instance: s.look, options: s.look.options },
      {
        pkg: 'threejs-water',
        name: 'Ocean',
        instance: s.ocean,
        options: { ...s.ocean.settings, sun: null, environment: null }
      },
      {
        pkg: 'threejs-water',
        name: 'Rivers',
        instance: s.rivers,
        options: { ...s.rivers.settings, sun: null, environment: null }
      },
      {
        pkg: 'threejs-grass',
        name: 'Grass',
        instance: s.grass,
        options: {
          ...s.grass.settings,
          sun: null,
          grassMap: null,
          interactors: [],
          densityFn: null,
          sampleColor: null,
          frame: null
        }
      },
      { pkg: 'threejs-scatter', name: 'Scatter', instance: s.scatter, options: scatterSettings },
      ...(fish
        ? [
            {
              pkg: 'threejs-fauna',
              name: 'FishSchools',
              instance: { set: (input: object) => s.fauna.set({ fish: input }) },
              options: { ...fish.settings, predators: [] }
            }
          ]
        : []),
      ...(birds
        ? [
            {
              pkg: 'threejs-fauna',
              name: 'BirdFlocks',
              instance: { set: (input: object) => s.fauna.set({ birds: input }) },
              options: { ...birds.settings, predators: [] }
            }
          ]
        : [])
    ]
  }

  /** `window.setView` / `setWeather` / `getState` for the console and captures, and `window.__DEMO_SHOT__`. */
  expose(): void {
    const setView = (v: ViewPreset) => this.setView(v)
    const setWeather = (w: WeatherPreset) => this.setWeather(w)
    Object.assign(window, {
      renderer: this.ctx.renderer,
      setView,
      setWeather,
      getState: () => ({
        view: this.activeView,
        weather: this.activeWeather,
        seed: this.currentSeed,
        backend: this.backendLabel,
        surface: this.surface,
        orbit: this.orbit
      })
    })
    installDemoShot(() => {
      const rt = this.active
      if (!rt) return null
      return {
        camera: rt.camera,
        controls: rt.controls as never,
        scene: rt.scene,
        renderer: this.ctx.renderer,
        extras: { setView, setWeather }
      }
    })
  }

  /** Advances the active view one frame and returns what to render (null while nothing is built). */
  update(): { scene: THREE.Scene; camera: THREE.PerspectiveCamera } | null {
    const now = performance.now()
    const dt = Math.min(0.1, Math.max(0, (now - this.lastTick) / 1000))
    this.lastTick = now
    const ui = this.ui

    if (!ui.paused) this.weatherTime += dt * ui.timeScale

    const orbit = this.orbit
    if (this.activeView === 'orbit' && orbit) {
      orbit.controls?.update()
      const origin = orbit.controls?.origin ?? orbit.savedState.focus
      orbit.terrain.setOrigin(origin)
      orbit.ocean.setOrigin(origin)
      orbit.sun.position.copy(orbit.sunDir)
      orbit.clouds.setOrigin(origin).setSunDirection(orbit.sunDir).update(this.weatherTime)
      orbit.atmosphere.setOrigin(origin).setSunDirection(orbit.sunDir).update()
      orbit.terrain.setPlanetFrame([-origin[0], -origin[1], -origin[2]], orbit.world.options.radius, [
        orbit.sunDir.x,
        orbit.sunDir.y,
        orbit.sunDir.z
      ])
      orbit.terrain.uniforms.cloudOffset.value = orbit.clouds.driftOffset

      const alt = orbit.controls?.altitude ?? 78_000
      const oceanOpacity = 1 - THREE.MathUtils.smoothstep(alt, 10_000, 20_000)
      orbit.ocean.uniforms.opacity.value = oceanOpacity
      orbit.ocean.object.visible = oceanOpacity > 0.005

      orbit.terrain.update()
      if (orbit.ocean.object.visible) orbit.ocean.update(dt)
      return orbit
    }

    if (!this.surface) return null
    const s = this.surface
    s.controls.update()
    keepAboveGround(s.camera, s.world.height, 1.5)
    updateGlobeClipPlanes(
      s.camera,
      DEMO_GLOBE_PLANET_CENTER,
      DEMO_GLOBE_RADIUS,
      0.5,
      undefined,
      s.world.height(s.camera.position.x, s.camera.position.z)
    )
    s.shaderTime.value = this.weatherTime % 3600

    // Keep the 1 km StateField centred near the camera (common 105).
    s.field.follow(s.camera.position)

    s.sky.update(ui.paused ? 0 : dt)
    // Overcast dims the direct sun (and with it the hard shadows); sky.update re-sets the intensity every frame.
    // Eased over ~1.5 s: at the sky's time-lapse rate single clouds cross the sun in about a second.
    const { sunDirection: sd, up } = s.sky.state
    const sunUp = Math.max(0, sd[0] * up[0] + sd[1] * up[1] + sd[2] * up[2])
    const cp = s.camera.position
    this.sunCloud += (s.sky.clouds.transmittanceAt(cp.x, cp.y, cp.z, sunUp) - this.sunCloud) * Math.min(1, dt / 1.5)
    s.sky.sun.intensity *= this.sunCloud
    syncGlobeTerrain(s.terrain, s.world, s.sky.state.sunDirection)
    const alt = Math.max(0, s.sky.state.altitude)
    s.ocean.object.visible = alt < 20_000
    s.rivers.object.visible = alt < 8_000
    if (s.scene.environment && s.scene.environment !== this.surfaceEnvSynced) {
      this.surfaceEnvSynced = s.scene.environment
      s.ocean.set({ environment: this.surfaceEnvSynced })
      s.rivers.set({ environment: this.surfaceEnvSynced })
    }
    ui.timeOfDay = s.sky.state.solarTime

    // One clock: the surface weather reads the sky's (the clouds drift with it), not the orbit view's weatherTime.
    const skyTime = s.sky.state.time
    s.field.updateFromWeather(s.weather, skyTime, 1)
    s.field.update()
    // The drops and splashes move in real seconds: at the sky's time-lapse rate they would jump seconds per frame,
    // and every splash would respawn (and resample the ground) each frame (weathering 03).
    s.rain.update(skyTime, now / 1000)
    s.lightning.update(skyTime)
    const w = s.rain.sample
    s.rain.setLighting(s.sky.sun.color, Math.max(0.28, s.sky.sun.intensity * 0.38 + s.lightning.flash * 1.4))
    s.clouds.setSunDirection(s.sky.sun.position).setLightningFlash(s.lightning.flash).update(skyTime)

    // Periodically sync atmospheric fog, wind sway, and water reflections.
    if (now - this.slowSyncTick > 1500) {
      this.slowSyncTick = now
      const fog = Math.round((0.00012 + w.fog * 0.0045 + Math.min(1, w.precipitation / 12) * 0.0018) * 1e5) / 1e5
      if (fog !== this.skyFogSynced) {
        this.skyFogSynced = fog
        s.sky.set({ lighting: { fogDensity: fog } })
      }
    }

    if (now - this.windSyncTick > 600) {
      this.windSyncTick = now
      const windStrength = Math.min(1.4, 0.22 + w.windSpeed / 11)
      const windSpeed = 0.65 + w.windSpeed / 12
      const wx = w.windX || 1
      const wz = w.windZ || 0.25
      setTreeEnvironment({ sun: s.sky.sun, windStrength, windSpeed, windDirection: [wx, wz] })
      if (Math.abs(w.windSpeed - this.lastWindSpeed) > 0.8) {
        this.lastWindSpeed = w.windSpeed
        s.grass.set({ wind: { strength: Math.min(1.15, windStrength), speed: windSpeed, direction: [wx, wz] } })
      }
    } else {
      setTreeEnvironment({ sun: s.sky.sun })
    }

    if (s.sky.lighting) {
      const fc = s.sky.lighting.fogColor
      this.tmpColor.setRGB(fc[0], fc[1], fc[2])
      s.ocean.uniforms.horizonColor.value.copy(this.tmpColor)
      s.rivers.uniforms.horizonColor.value.copy(this.tmpColor)
      s.ocean.uniforms.skyColor.value.copy(this.tmpColor).lerp(this.skyBlueTint, 0.45)
      s.rivers.uniforms.skyColor.value.copy(s.ocean.uniforms.skyColor.value)
    }

    s.terrain.update()
    s.ocean.update(dt)
    s.rivers.update(dt)
    s.scatter.setOrigin(s.world.frame.origin, s.world.frame)
    void s.cover.follow(s.camera.position.x, s.camera.position.z, s.scatter.settings.maxDistance)
    s.scatter.update()
    s.grass.setOrigin(s.world.frame.origin, s.world.frame)
    s.grass.update()
    s.fauna.update(dt)
    return s
  }

  /** After the frame is rendered: the HUD, and the embed's ready message once the terrain shows. */
  afterRender(): void {
    const fps = this.fpsMeter?.getStats().fps ?? 0
    const fpsText = fps < 10 ? fps.toFixed(1) : fps.toFixed(0)
    const { backendLabel, hudSample, activeView, activeWeather, currentSeed } = this
    const orbit = this.orbit
    const rt = activeView === 'orbit' && orbit ? orbit : this.surface
    if (!rt) return

    if (rt === orbit) {
      if (!this.embed) {
        const alt = orbit.controls?.altitude ?? 78_000
        const f = orbit.controls?.focus ?? orbit.savedState.focus
        orbit.world.sampleAt(f[0], f[1], f[2], hudSample)
        const biome = orbit.world.options.biomes[hudSample.biomes[0]].name
        const ts = orbit.terrain.stats
        this.ctx.setHud(
          `${backendLabel} · ${fpsText} fps · orbit · seed ${currentSeed}\n` +
            `planet R ${(orbit.world.options.radius / 1000).toFixed(0)} km · alt ${(alt / 1000).toFixed(1)} km · ${biome}\n` +
            `chunks ${ts.visible}/${ts.cached} · ${(ts.triangles / 1e6).toFixed(2)} M tris · weather ${activeWeather}`
        )
      }
    } else if (!this.embed) {
      const s = rt as SurfaceRuntime
      const w = s.rain.sample
      s.world.sample(s.camera.position.x, s.camera.position.z, hudSample)
      const biome = s.world.options.biomes[hudSample.biomes[0]].name
      const ts = s.terrain.stats
      const sc = s.scatter.stats
      const gs = s.grass.stats
      const fishCount = s.fauna.layers.fish?.stats.animals ?? 0
      const birdCount = s.fauna.layers.birds?.stats.animals ?? 0
      const hh = Math.floor(s.sky.state.solarTime)
      const mm = Math.floor((s.sky.state.solarTime - hh) * 60)
      this.ctx.setHud(
        `${backendLabel} · ${fpsText} fps · ${s.sites[activeView === 'orbit' ? 'coastal' : activeView].label} · seed ${currentSeed}\n` +
          `${biome} · ${s.world.height(s.camera.position.x, s.camera.position.z).toFixed(1)} m ground · ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} · cloud ${Math.round(w.cloudCover * 100)}% · ${w.type} ${w.precipitation.toFixed(1)} mm/h\n` +
          `terrain ${ts.visible}/${ts.cached} chunks · rivers ${s.rivers.stats.meshes} · trees ${sc.visible} · grass ${gs.instances.toLocaleString()} · fauna ${fishCount}🐟 ${birdCount}🐦`
      )
    }

    if (this.embed && !this.readyPosted && rt.terrain.stats.visible > 0) {
      this.readyPosted = true
      parent.postMessage('threejs-worldgen:ready', '*')
    }
  }

  dispose(): void {
    this.surface?.dispose()
    this.orbit?.dispose()
  }
}
