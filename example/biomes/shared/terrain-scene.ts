import * as THREE from 'three/webgpu'
import { dot, float, max, mix, normalize, positionLocal, pow, smoothstep, uniform, vec3 } from 'three/tsl'
import {
  DEFAULT_TERRAIN,
  createSample,
  earthLike,
  renderWorldMap,
  type LocalFrame,
  type MapMode,
  type PlanetTextures,
  type SurfaceControls,
  type TerrainInput,
  type World,
  type WorldInput,
  type WorldTerrain
} from 'threejs-biomes'
import { generatePlanetPopulationAsync, renderPlanetNightLights, createPlanetNightLightsTexture } from 'threejs-city'
import { Weather, WeatherAtmosphere, WeatherClouds } from 'threejs-weathering'
import {
  bakeVegetationImpostors,
  createVegetationLayers,
  setTreeEnvironment,
  type VegetationSpecies
} from 'threejs-trees'
import { Scatter, disposeLayers } from 'threejs-scatter'
import { Grass, presets as grassPresets, type PresetName as GrassPresetName } from 'threejs-grass'
import { Lakes, Ocean, Rivers, WaterPrepass, computeHydrology } from 'threejs-water'
import { exposeScatterForDebug } from '../../shared/demo-shot'
import { DEMO_GLOBE_RADIUS } from '../../shared/globe'
import { afterFirstFrame, warmGrassAsync, warmTerrainAsync, yieldToMain, type LoaderTask } from '../../shared/loading'
import { bakePlanetTextures } from '../../shared/planet-bake'

// The threejs-biomes sandbox scene, shared by terrain.ts (three.js) and terrain-r3f.tsx (React Three Fiber): every
// World and terrain option live, flat world or planet, ant to orbit, with baked planet maps, night lights, weather
// clouds and atmosphere, ocean, rivers, lakes, flora and grass. Each variant makes the renderer, camera,
// SurfaceControls and WorldTerrain itself, then: createSky → applyInitialView → (terrain) → createBiomesScene, and
// calls `update(dt)` once a frame before rendering.

/** The page's URL settings. */
export interface TerrainParams {
  /** `?embed`: chrome-less live hero mode for the landing page. */
  embed: boolean
  /** `?surface=plane` gives the flat world; anything else the planet. */
  planet: boolean
  urlDistance: number
  urlSun: number
  urlView: string | null
  urlAzimuth?: number
  urlElevation?: number
  originLat: number
  originLon: number
  worldInput: WorldInput
  initialDistance: number
  /** Octahedral far-flora impostors, baked after the first frame (`?impostors=0` turns them off). */
  impostors: boolean
}

/**
 * `?surface=plane|sphere`, `?distance=<m>`, `?lat=<deg>`, `?lon=<deg>`, `?sun=<deg>`, `?azimuth=<rad>`,
 * `?elevation=<rad>`, `?view=<name>` set initial framing.
 */
export function readParams(search: string): TerrainParams {
  const params = new URLSearchParams(search)
  const num = (k: string) => (params.has(k) ? Number(params.get(k)) : NaN)
  const embed = params.has('embed')
  const planet = params.get('surface') !== 'plane'
  const urlDistance = num('distance')
  const urlLat = num('lat')
  const urlLon = num('lon')
  const originLat = Number.isFinite(urlLat) ? urlLat : 16
  const originLon = Number.isFinite(urlLon) ? urlLon : -14
  return {
    embed,
    planet,
    urlDistance,
    urlSun: num('sun'),
    urlView: params.get('view'),
    urlAzimuth: params.has('azimuth') ? Number(params.get('azimuth')) : undefined,
    urlElevation: params.has('elevation') ? Number(params.get('elevation')) : undefined,
    originLat,
    originLon,
    worldInput: planet
      ? earthLike({ seed: 7, radius: DEMO_GLOBE_RADIUS, origin: [originLat, originLon] })
      : { seed: 7 },
    initialDistance:
      Number.isFinite(urlDistance) && urlDistance > 0 ? urlDistance : planet ? (embed ? 264_000 : 550) : 2500,
    impostors: params.get('impostors') !== '0'
  }
}

/** The sandbox's terrain settings (the rest are the package defaults). */
export const TERRAIN_INPUT = {
  lodFactor: 1.45,
  buildBudget: 12,
  jobsPerWorker: 8,
  castShadow: false,
  material: { detail: 1.2, detailScale: 1.25, detailDistance: 420, bump: 1.1 }
} satisfies TerrainInput

/** What the WorldTerrain panel edits: the resolved terrain options, less the floating origin. */
export function terrainPanelTarget(): Record<string, any> {
  const { origin: _, ...rest } = structuredClone({
    ...DEFAULT_TERRAIN,
    ...TERRAIN_INPUT,
    material: { ...DEFAULT_TERRAIN.material, ...TERRAIN_INPUT.material }
  })
  return rest
}

/** Panel settings per class (lil-gui in terrain.ts, leva in terrain-r3f.tsx). */
export const PANEL = {
  World: {
    skip: ['biomes', 'modifiers', 'curve', 'colors', 'windDirection', 'surface', 'origin'],
    ranges: {
      radius: [5000, 6_371_000, 1000],
      seaLevel: [-200, 200, 1],
      threshold: [0, 1, 0.01],
      landBias: [-0.6, 0.6, 0.01],
      hadleyBelts: [0, 2, 0.05],
      latitudeExponent: [0.5, 4, 0.05],
      chance: [0, 1, 0.01],
      warp: [0, 1, 0.01],
      sharpness: [0.5, 4, 0.1],
      blend: [0.05, 0.6, 0.01],
      maxBiomes: [1, 8, 1]
    }
  },
  WorldTerrain: {
    ranges: {
      resolution: [9, 65, 8],
      lodFactor: [0.5, 6, 0.1],
      lodMargin: [0, 0.4, 0.01],
      minChunkSize: [0.25, 64, 0.25],
      viewDistance: [1000, 100_000, 500],
      buildBudget: [1, 30, 1],
      skirt: [0, 0.2, 0.005],
      voxel: [0, 1, 0.01],
      voxelSize: [0.25, 8, 0.25]
    },
    choices: { debug: ['none', 'biomes', 'lod', 'splat'] },
    skip: ['jobsPerWorker', 'keepAlive']
  },
  SurfaceControls: {
    ranges: { minDistance: [0.005, 10, 0.005], maxElevation: [0.1, 1.57, 0.01], minElevation: [0, 1, 0.01] }
  },
  WeatherClouds: { skip: ['surface', 'radius', 'mapWidth', 'mapHeight'] },
  WeatherAtmosphere: {
    skip: ['surface', 'radius', 'spaceColor'],
    ranges: {
      height: [1000, 30_000, 100],
      mieG: [0, 0.95, 0.01],
      stars: [0, 2, 0.05],
      aerialStrength: [0, 2, 0.05]
    }
  }
} satisfies Record<
  string,
  { skip?: string[]; ranges?: Record<string, [number, number, number]>; choices?: Record<string, string[]> }
>

export const MAP_MODES: MapMode[] = [
  'biomes',
  'height',
  'temperature',
  'moisture',
  'continentalness',
  'erosion',
  'rivers',
  'ground'
]
export const VIEWS = ['orbit', 'terminator', 'aerial', 'coast', 'night']

/** The sandbox folder's settings. */
export interface SandboxUi {
  surface: 'plane' | 'sphere'
  map: MapMode
  mapSize: number
  fog: boolean
  view: string
}

export function createUi({ planet, urlView, embed }: TerrainParams): SandboxUi {
  return {
    surface: planet ? 'sphere' : 'plane',
    map: 'biomes',
    mapSize: 40_000,
    fog: true,
    view: planet ? (urlView && VIEWS.includes(urlView) ? urlView : embed ? 'orbit' : 'coast') : 'aerial'
  }
}

/** The sun's longitude and tilt (degrees) before any view changes them. */
export function initialSun({ urlSun, planet }: TerrainParams) {
  return { azimuth: Number.isFinite(urlSun) ? urlSun : -45, elevation: planet ? -5 : 32 }
}

/** Loader tasks the scene reports to. */
export interface SceneTasks {
  maps: LoaderTask | null
  water: LoaderTask
  flora: LoaderTask
}

/** The local frame centred on a planet focus point (lat/lon of the focus's base point). */
export function frameAtFocus(world: World, focus: readonly number[]): LocalFrame {
  const len = Math.hypot(focus[0], focus[1], focus[2]) || 1
  const deg = 180 / Math.PI
  return world.frameAt(Math.asin(focus[1] / len) * deg, Math.atan2(focus[0], focus[2]) * deg)
}

export type Sky = Awaited<ReturnType<typeof createSky>>

/** Sun, hemisphere light, background and fog, weather, atmosphere and (on the planet) clouds. */
export async function createSky({
  world,
  scene,
  camera,
  params,
  tasks
}: {
  world: World
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  params: TerrainParams
  tasks: SceneTasks
}) {
  const { planet } = params
  // Sunlight placed ~94 deg from the camera meridian so ~60% of the globe shows sunlit continents,
  // turquoise continental shelves, specular ocean glint and clouds, while ~40% transitions across a
  // warm terminator into night-side city light constellations.
  const sunState = initialSun(params)
  const sunDir = new THREE.Vector3()
  const updateSunDir = () => {
    const az = THREE.MathUtils.degToRad(sunState.azimuth)
    const el = THREE.MathUtils.degToRad(sunState.elevation)
    const ce = Math.cos(el)
    sunDir.set(ce * Math.sin(az), Math.sin(el), ce * Math.cos(az)).normalize()
  }
  updateSunDir()

  const sun = new THREE.DirectionalLight('#fff5e6', 3.1)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.08
  Object.assign(sun.shadow.camera, { left: -400, right: 400, top: 400, bottom: -400, near: 50, far: 6000 })
  sun.position.copy(sunDir).multiplyScalar(2000)
  const hemi = new THREE.HemisphereLight('#a9cbff', '#2b241c', 0.25)
  scene.add(sun, sun.target, hemi)
  const skyDay = new THREE.Color('#8bb8e8'),
    skyTwilight = new THREE.Color('#db8956'),
    skyNight = new THREE.Color('#070d1c'),
    space = new THREE.Color('#010207')
  scene.background = space.clone()
  scene.fog = new THREE.FogExp2(skyDay.getHex(), 0)

  // Global weather clouds and atmosphere.
  const weather = new Weather({ seed: world.options.seed, fronts: { coverage: -0.12 } }, world)
  const atmosphere = new WeatherAtmosphere({
    weather,
    camera,
    height: planet ? 4400 : 12_000,
    stars: planet ? 0.85 : 0.4,
    aerialStrength: planet ? 0.45 : 0.6
  })
  scene.add(atmosphere.object)

  const clouds = planet
    ? await WeatherClouds.create({
        weather,
        camera,
        altitude: 2400,
        coverage: -0.06,
        opacity: 0.8,
        mapWidth: 2048,
        mapHeight: 1024,
        budgetMs: 12,
        onProgress: (f, d) => tasks.maps?.update(f * 0.3, d)
      })
    : null
  if (clouds) scene.add(clouds.object)

  return {
    sunState,
    sunDir,
    updateSunDir,
    sun,
    colors: { skyDay, skyTwilight, skyNight, space },
    weather,
    atmosphere,
    clouds,
    dispose() {
      scene.remove(sun, sun.target, hemi, atmosphere.object)
      sun.dispose()
      hemi.dispose()
      if (clouds) {
        scene.remove(clouds.object)
        clouds.dispose?.()
      }
      atmosphere.dispose?.()
      scene.background = null
      scene.fog = null
    }
  }
}

function sampleCloudAt(sky: Sky, latDeg: number, lonDeg: number): number {
  const { clouds } = sky
  if (!clouds) return 0
  const w = clouds.cloudMap.image.width
  const h = clouds.cloudMap.image.height
  const u = ((((lonDeg + 180) / 360) % 1) + 1) % 1
  const v = THREE.MathUtils.clamp((latDeg + 90) / 180, 0, 0.9999)
  const i = Math.floor(u * w) % w
  const j = Math.floor(v * h)
  return clouds.cloudData[(j * w + i) * 4] / 255
}

/** A sunlit, cloud-free bay with relief behind it, and the azimuth that looks along the coast. */
function findCoast(world: World, sky: Sky, params: TerrainParams): { lat: number; lon: number; azimuth: number } {
  const { sunDir } = sky
  const probe = createSample()
  let best = { lat: params.originLat, lon: params.originLon, azimuth: 0.6 }
  let bestScore = -Infinity
  const sea = world.options.seaLevel
  for (let lat = 35; lat >= -35; lat -= 3) {
    for (let lon = -160; lon <= 160; lon += 3) {
      const f = world.frameAt(lat, lon)
      const len = Math.hypot(f.origin[0], f.origin[1], f.origin[2]) || 1
      const ndotl = (f.origin[0] * sunDir.x + f.origin[1] * sunDir.y + f.origin[2] * sunDir.z) / len
      if (ndotl < 0.35) continue
      world.sampleAt(f.origin[0], f.origin[1], f.origin[2], probe)
      if (probe.elevation <= sea + 1 || probe.elevation >= 55 || probe.continentalness >= 0.08) continue

      const cloud = sampleCloudAt(sky, lat, lon)
      const cloudNeighbors =
        (sampleCloudAt(sky, lat + 2.5, lon) +
          sampleCloudAt(sky, lat - 2.5, lon) +
          sampleCloudAt(sky, lat, lon + 2.5) +
          sampleCloudAt(sky, lat, lon - 2.5)) *
        0.25
      let hasSea = false
      let nearSea = false
      let seaAngle = 0
      let minSeaH = Infinity
      let peakNear = probe.elevation
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2
        const hNear = f.height(Math.cos(ang) * 450, Math.sin(ang) * 450)
        const hFar = f.height(Math.cos(ang) * 1500, Math.sin(ang) * 1500)
        if (hNear < sea - 3) nearSea = true
        if (hFar < sea - 6) hasSea = true
        const combined = Math.min(hNear, hFar)
        if (combined < minSeaH) {
          minSeaH = combined
          seaAngle = ang
        }
        if (hFar > peakNear) peakNear = hFar
      }
      const relief = THREE.MathUtils.clamp((peakNear - sea) / 250, 0, 1)
      const score =
        ndotl * 1.4 - cloud * 2.5 - cloudNeighbors * 1.8 + (hasSea ? 1.2 : 0) + (nearSea ? 0.8 : 0) + relief * 0.9
      if (score > bestScore) {
        bestScore = score
        // Position camera on landward side angled diagonally along the coast & bay.
        best = { lat, lon, azimuth: Math.PI - seaAngle + 0.55 }
      }
    }
  }
  return best
}

/** Moves the camera (and for some views the sun) to one of {@link VIEWS}. */
export function jumpView(name: string, world: World, controls: SurfaceControls, sky: Sky, params: TerrainParams) {
  const { sunState, updateSunDir } = sky
  if (!params.planet) {
    if (name === 'orbit' || name === 'aerial') controls.lookAt([0, 0, 0], 2500)
    else controls.lookAt([0, 0, 0], 350)
    return
  }
  switch (name) {
    case 'orbit':
      controls.lookAt(world.frameAt(16, -14).origin, 270_000)
      break
    case 'terminator':
      sunState.azimuth = -50
      sunState.elevation = -8
      updateSunDir()
      controls.lookAt(world.frameAt(14, -4).origin, 270_000)
      break
    case 'aerial': {
      const coast = findCoast(world, sky, params)
      controls.lookAt(world.frameAt(coast.lat, coast.lon).origin, 9000)
      break
    }
    case 'coast': {
      const coast = findCoast(world, sky, params)
      controls.lookAt(world.frameAt(coast.lat, coast.lon).origin, 175, {
        azimuth: coast.azimuth,
        elevation: 0.22
      })
      break
    }
    case 'night':
      sunState.azimuth = 215
      updateSunDir()
      controls.lookAt(world.frameAt(18, -14).origin, 260_000)
      break
  }
}

/** The URL's view (or the coast, on the planet), then its angles. Call before making the terrain, so it streams there. */
export function applyInitialView(world: World, controls: SurfaceControls, sky: Sky, params: TerrainParams) {
  if (params.urlView) jumpView(params.urlView, world, controls, sky, params)
  else if (!params.embed && params.planet && !Number.isFinite(params.urlDistance))
    jumpView('coast', world, controls, sky, params)
  controls.setAngles(params.urlAzimuth, params.urlElevation)
  controls.update()
}

// Live procedural sky PMREM shared by `scene.environment` (IBL on terrain) and `Ocean`/`Rivers`/`Lakes`.
function createSkyEnvironment(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  sunDir: THREE.Vector3,
  upInit: THREE.Vector3
) {
  const pmrem = new THREE.PMREMGenerator(renderer)
  const envScene = new THREE.Scene()
  const uUp = uniform(new THREE.Vector3(0, 1, 0))
  const uSun = uniform(sunDir.clone())
  const uDay = uniform(1)
  const uTwilight = uniform(0)

  const dir = normalize(positionLocal)
  const upDot = dot(dir, uUp)
  const sunDot = dot(dir, uSun)

  const dayZenith = vec3(0.03, 0.16, 0.58)
  const dayHorizon = vec3(0.32, 0.5, 0.72)
  const nightSky = vec3(0.012, 0.02, 0.045)
  const twilightHorizon = mix(vec3(0.55, 0.36, 0.42), vec3(0.95, 0.52, 0.24), pow(max(sunDot, 1e-4), 3))

  const zenith = mix(nightSky, dayZenith, uDay)
  const horizon = mix(
    nightSky.mul(1.3),
    mix(dayHorizon, twilightHorizon, uTwilight.mul(0.65)),
    max(uDay, uTwilight.mul(0.8))
  )
  const sky = mix(horizon, zenith, pow(max(smoothstep(float(-0.02), float(0.68), upDot), 1e-4), float(0.75)))
  const ground = mix(vec3(0.01, 0.014, 0.022), vec3(0.08, 0.13, 0.17), uDay)
  const solarGlow = vec3(1.0, 0.88, 0.72)
    .mul(pow(max(sunDot, 1e-4), 18))
    .mul(0.55)
    .mul(uDay)
    .mul(smoothstep(float(-0.08), float(0.12), upDot))

  const envMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false })
  envMat.colorNode = mix(ground, sky.add(solarGlow), smoothstep(float(-0.12), float(0.02), upDot))
  const dome = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), envMat)
  envScene.add(dome)

  let target: THREE.RenderTarget | null = null
  const lastUp = new THREE.Vector3()
  const lastSun = new THREE.Vector3()

  const bake = (up: THREE.Vector3, sunDirection: THREE.Vector3): THREE.RenderTarget => {
    lastUp.copy(up)
    lastSun.copy(sunDirection)
    const ndotl = up.dot(sunDirection)
    uUp.value.copy(up)
    uSun.value.copy(sunDirection)
    uDay.value = THREE.MathUtils.smoothstep(ndotl, -0.08, 0.28)
    uTwilight.value =
      THREE.MathUtils.smoothstep(ndotl, -0.14, 0.0) * (1 - THREE.MathUtils.smoothstep(ndotl, 0.04, 0.26))
    target = pmrem.fromScene(envScene, 0, 0.1, 200, { size: 128, renderTarget: target })
    target.texture.pmremVersion++
    scene.environment = target.texture
    return target
  }

  const update = (up: THREE.Vector3, sunDirection: THREE.Vector3) => {
    if (target && lastUp.angleTo(up) < 0.07 && lastSun.angleTo(sunDirection) < 0.035) return
    bake(up, sunDirection)
  }

  const initialTarget = bake(upInit, sunDir)

  return {
    texture: initialTarget.texture,
    update,
    dispose: () => {
      dome.geometry.dispose()
      envMat.dispose()
      target?.dispose()
      pmrem.dispose()
    }
  }
}

const BIOME_SPECIES: VegetationSpecies[] = [
  {
    name: 'sagebrush',
    density: 0.45,
    group: 'shrub',
    spacing: 2.9,
    maxSlope: 0.82,
    cluster: { scale: 42, threshold: 0.36, strength: 0.72 }
  },
  {
    name: 'rabbitbrush',
    density: 0.35,
    group: 'shrub',
    spacing: 2.9,
    maxSlope: 0.82,
    cluster: { scale: 38, threshold: 0.4, strength: 0.7 }
  },
  {
    name: 'creosote',
    density: 0.25,
    group: 'shrub',
    spacing: 3.4,
    maxSlope: 0.8,
    cluster: { scale: 48, threshold: 0.44, strength: 0.68 }
  },
  {
    name: 'yucca',
    density: 0.22,
    group: 'shrub',
    spacing: 3.2,
    maxSlope: 0.8,
    cluster: { scale: 44, threshold: 0.45, strength: 0.7 }
  },
  {
    name: 'savannahGrass',
    density: 0.5,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.84,
    cluster: { scale: 28, threshold: 0.35, strength: 0.74 }
  },
  {
    name: 'bunchgrass',
    density: 0.55,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.86,
    cluster: { scale: 24, threshold: 0.34, strength: 0.72 }
  },
  {
    name: 'juniper',
    density: 0.28,
    group: 'aridWoodland',
    spacing: 7.5,
    maxSlope: 0.75,
    cluster: { scale: 72, threshold: 0.42, strength: 0.76 }
  },
  {
    name: 'pinyon',
    density: 0.26,
    group: 'aridWoodland',
    spacing: 8.0,
    maxSlope: 0.75,
    cluster: { scale: 78, threshold: 0.44, strength: 0.76 }
  },
  {
    name: 'scrubOak',
    density: 0.28,
    group: 'aridWoodland',
    spacing: 6.5,
    maxSlope: 0.76,
    cluster: { scale: 68, threshold: 0.42, strength: 0.74 }
  },
  {
    name: 'cottonwood',
    density: 0.22,
    group: 'broadleaf',
    spacing: 10.5,
    maxSlope: 0.6,
    cluster: { scale: 88, threshold: 0.46, strength: 0.78 }
  },
  {
    name: 'oak',
    density: 0.24,
    group: 'broadleaf',
    spacing: 10.5,
    maxSlope: 0.65,
    cluster: { scale: 95, threshold: 0.44, strength: 0.76 }
  },
  {
    name: 'spruce',
    density: 0.26,
    group: 'conifer',
    spacing: 9.5,
    maxSlope: 0.72,
    cluster: { scale: 110, threshold: 0.45, strength: 0.8 }
  },
  {
    name: 'palm',
    density: 0.2,
    group: 'broadleaf',
    spacing: 12.0,
    maxSlope: 0.55,
    cluster: { scale: 80, threshold: 0.5, strength: 0.72 }
  },
  { name: 'rock', density: 0.22 }
]

const SMALL_FLORA_RE = /^(sagebrush|rabbitbrush|creosote|yucca|savannahGrass|bunchgrass|fern|boulder|rock)$/

// Lakes come from drainage-basin hydrology on a patch around the focus.
const LAKE_REGION = 2048
const LAKE_CELL = 8

export type BiomesScene = Awaited<ReturnType<typeof createBiomesScene>>

/**
 * Planet maps, sky environment, water, lakes, flora and grass on `terrain`, and the per-frame update that ties them
 * to the camera, the sun and the fog. `ui` is read live (fog, map mode and size).
 */
export async function createBiomesScene({
  renderer,
  scene,
  camera,
  controls,
  world,
  terrain,
  sky,
  params,
  ui,
  tasks
}: {
  renderer: THREE.WebGPURenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  controls: SurfaceControls
  world: World
  terrain: WorldTerrain
  sky: Sky
  params: TerrainParams
  ui: SandboxUi
  tasks: SceneTasks
}) {
  const { planet, embed } = params
  const { sun, sunDir, weather, atmosphere, clouds } = sky
  const { skyDay, skyTwilight, skyNight, space } = sky.colors
  let disposed = false

  // Spherical planetary textures and global population night lights.
  let planetTex: PlanetTextures | null = null
  let nightLightsTex: THREE.DataTexture | null = null
  let planetBakes = 0
  const buildPlanetSurfaceMapsAsync = async () => {
    if (!planet) return
    const bake = ++planetBakes
    const stale = () => disposed || bake !== planetBakes
    const oldNightTex = nightLightsTex

    // A 512×256 preview from the terrain workers first; the 2048×1024 maps replace it when they land.
    const { final: fullMaps } = await bakePlanetTextures(world, {
      stale,
      onProgress: (f, d) => tasks.maps?.update(0.3 + f * 0.4, d),
      apply: (tex) => {
        const old = planetTex
        planetTex = tex
        terrain.setPlanetMaps({ albedoMap: tex.albedoMap, surfaceMaskMap: tex.surfaceMaskMap })
        old?.albedoMap.dispose()
        old?.surfaceMaskMap.dispose()
      }
    })
    if (stale()) return

    const pop = await generatePlanetPopulationAsync(world, {
      seed: world.options.seed,
      budgetMs: 12,
      onProgress: (f, d) => tasks.maps?.update(0.7 + f * 0.25, d)
    })
    if (stale()) return
    const nightPixels = renderPlanetNightLights(pop, { width: 2048, height: 1024 })
    nightLightsTex = createPlanetNightLightsTexture(nightPixels, 2048, 1024)
    tasks.maps?.update(0.98, 'Uploading planet GPU textures…')

    terrain.setPlanetMaps({
      nightLightsMap: nightLightsTex,
      cloudMap: clouds?.cloudMap ?? null,
      nightLightsIntensity: 3.4,
      cloudShadowStrength: 0.78,
      cloudAltitude: clouds?.options.altitude ?? 1800
    })
    oldNightTex?.dispose()
    await fullMaps
    if (stale()) return
    tasks.maps?.done('Planetary textures ready')
  }

  if (planet) await buildPlanetSurfaceMapsAsync()
  await yieldToMain()

  const upInit = new THREE.Vector3(0, 1, 0)
  if (planet) {
    const len = Math.hypot(controls.origin[0], controls.origin[1], controls.origin[2])
    if (len > 0) upInit.set(controls.origin[0] / len, controls.origin[1] / len, controls.origin[2] / len)
  }
  const skyEnv = createSkyEnvironment(renderer, scene, sunDir, upInit)
  scene.environmentIntensity = planet
    ? THREE.MathUtils.lerp(0.45, 0.03, THREE.MathUtils.smoothstep(controls.altitude, 8_000, 22_000))
    : 0.45

  // The sea, from the water package: it reads sea level and radius from the world every frame and follows
  // the camera, so it works on the flat world and on the 60 km planet alike.
  const prepass = new WaterPrepass({ camera, resolutionScale: 0.5 })
  const ocean = await Ocean.create({
    camera,
    scene,
    renderer,
    world,
    sun,
    origin: controls.origin,
    skyColor: '#5c93cf',
    horizonColor: '#accceb',
    scatterColor: '#0b3247',
    environmentIntensity: 0.75,
    foam: 0.02,
    foamWidth: 0.25,
    environment: skyEnv.texture,
    prepass
  })

  const rivers = await Rivers.create({
    camera,
    scene,
    renderer,
    world,
    sun,
    origin: controls.origin,
    maxDistance: 3000,
    environment: skyEnv.texture,
    prepass,
    onProgress: (f, d) => tasks.water.update(f, d)
  })
  tasks.water.done('Water systems ready')
  await yieldToMain()

  let lakes: Lakes | null = null
  const lakePatch = { focus: null as number[] | null, version: -1, pending: false }
  let lakeTimer: ReturnType<typeof setTimeout> | undefined
  function requestLakes(focus: readonly number[]) {
    lakePatch.pending = true
    lakePatch.focus = [focus[0], focus[1], focus[2]]
    lakeTimer = setTimeout(() => {
      lakePatch.pending = false
      lakePatch.version = world.version
      const frame = planet ? frameAtFocus(world, focus) : world.frame
      const half = LAKE_REGION / 2
      const x = planet ? -half : focus[0] - half
      const z = planet ? -half : focus[2] - half
      const gravity = planet ? { radius: world.options.radius } : undefined
      const hydrology = computeHydrology(
        frame.height,
        { x, z, width: LAKE_REGION, depth: LAKE_REGION, cellSize: LAKE_CELL },
        { seaLevel: world.options.seaLevel, gravity }
      )
      if (lakes) lakes.setHydrology(hydrology, frame)
      else
        lakes = new Lakes({
          hydrology,
          frame,
          camera,
          scene,
          sun,
          origin: controls.origin,
          environment: skyEnv.texture,
          prepass,
          rivers: false
        })
      Object.assign(window, { lakes })
    }, 50)
  }

  // Plains & Utah flora scatter + view-safe ambient Grass anchored in the active local frame.
  let floraFrame: LocalFrame = planet ? frameAtFocus(world, controls.origin) : world.frame
  const floraSample = createSample(8)
  const grassSample = createSample(8)
  const grassColorSample = createSample(8)
  const rawCacheSample = createSample(8)
  let lastRawX = NaN
  let lastRawZ = NaN
  let lastRawFrame: LocalFrame | null = null
  const copyWorldSample = (src: typeof rawCacheSample, dst: typeof rawCacheSample) => {
    dst.elevation = src.elevation
    dst.continentalness = src.continentalness
    dst.erosion = src.erosion
    dst.mountain = src.mountain
    dst.temperature = src.temperature
    dst.moisture = src.moisture
    dst.valley = src.valley
    dst.river = src.river
    dst.waterLevel = src.waterLevel
    dst.count = src.count
    for (let i = 0; i < src.count; i++) {
      dst.biomes[i] = src.biomes[i]
      dst.weights[i] = src.weights[i]
    }
    return dst
  }
  const sampleRaw = (lx: number, lz: number, out: typeof floraSample) => {
    if (lx !== lastRawX || lz !== lastRawZ || lastRawFrame !== floraFrame) {
      lastRawX = lx
      lastRawZ = lz
      lastRawFrame = floraFrame
      if (planet) {
        const bp = floraFrame.basePoint(lx, lz)
        world.sampleAt(bp[0], bp[1], bp[2], rawCacheSample)
      } else {
        floraFrame.sample(lx, lz, rawCacheSample)
      }
    }
    return copyWorldSample(rawCacheSample, out)
  }

  const isNearWaterFlora = (lx: number, lz: number, margin: number): boolean => {
    const seaElev = world.options.seaLevel
    sampleRaw(lx, lz, floraSample)
    if (floraSample.elevation < seaElev + 0.85) return true
    if (!Number.isNaN(floraSample.waterLevel) && floraSample.elevation <= floraSample.waterLevel + 0.6) return true
    if (floraSample.river > 0.012) return true
    if (floraSample.elevation > seaElev + 4.5 && Number.isNaN(floraSample.waterLevel) && floraSample.river < 0.002) {
      return false
    }
    for (const [dx, dz] of [
      [margin, 0],
      [-margin, 0],
      [0, margin],
      [0, -margin]
    ]) {
      sampleRaw(lx + dx, lz + dz, floraSample)
      if (floraSample.elevation < seaElev + 0.85) return true
      if (!Number.isNaN(floraSample.waterLevel) && floraSample.elevation <= floraSample.waterLevel + 0.6) return true
      if (floraSample.river > 0.012) return true
    }
    return false
  }

  const floraSeed = typeof world.options.seed === 'number' ? world.options.seed : 7
  const scatterLayers = await createVegetationLayers({
    species: BIOME_SPECIES,
    variants: 1,
    seed: floraSeed,
    simplifiedDetail: 0.35,
    castShadow: true,
    lodDistances: [65, 165, 420],
    impostor: { mode: 'octahedral', frames: 4, size: 128, hemisphere: true, alphaTest: 0.5 },
    onProgress: (done, total, d) => tasks.flora.update((total > 0 ? done / total : 1) * 0.55, d),
    density: (name, lx, lz) => {
      const isSmall = SMALL_FLORA_RE.test(name)
      if (isNearWaterFlora(lx, lz, isSmall ? 1.5 : 6.0)) return 0
      sampleRaw(lx, lz, floraSample)
      const seaElev = world.options.seaLevel
      const aboveSea = floraSample.elevation - seaElev
      const aboveWater = Number.isNaN(floraSample.waterLevel)
        ? Infinity
        : floraSample.elevation - floraSample.waterLevel
      if (aboveSea < (isSmall ? 0.9 : 2.5)) return 0
      if (floraSample.temperature < world.options.ground.snowTemperature) return 0
      let w = 0
      for (let k = 0; k < floraSample.count; k++) {
        const b = world.options.biomes[floraSample.biomes[k]]
        const entry = b?.scatter.find((e) => e.species === name)
        if (entry) w += floraSample.weights[k] * entry.probability
      }
      if (w > 0) return Math.min(1, w * (isSmall ? 1.45 : 0.95))
      const shoreFactor = THREE.MathUtils.smoothstep(aboveSea, 1.0, 3.5)
      if (name === 'sagebrush' || name === 'bunchgrass' || name === 'savannahGrass') return 0.48 * shoreFactor
      if (name === 'rabbitbrush' || name === 'creosote' || name === 'yucca') return 0.34 * shoreFactor
      if (name === 'rock' || name === 'boulder') return 0.18
      if (name === 'juniper' || name === 'scrubOak' || name === 'pinyon')
        return 0.18 * THREE.MathUtils.smoothstep(aboveSea, 2.5, 9.0)
      if (name === 'cottonwood' && floraSample.valley > 0.15)
        return 0.22 * THREE.MathUtils.smoothstep(aboveWater, 0.6, 2.8)
      return 0
    }
  })

  const floraScatter = await Scatter.createAsync({
    camera,
    scene,
    frame: floraFrame,
    origin: controls.origin,
    terrain: (lx, lz) => floraFrame.height(lx, lz),
    layers: scatterLayers,
    seed: floraSeed,
    maxDistance: 300,
    buildBudget: 8,
    warmupMs: 900,
    onProgress: (f, d) => tasks.flora.update(0.55 + f * 0.2, d)
  })
  exposeScatterForDebug(floraScatter)
  if (params.impostors)
    afterFirstFrame(async () => {
      if (!disposed && (await bakeVegetationImpostors(scatterLayers, renderer, () => disposed)) && !disposed)
        floraScatter.set({ layers: scatterLayers })
    })

  const biomeTintTable = new Float32Array(world.options.biomes.length * 3)
  {
    const baseStyle = grassPresets.plainsPrairie
    const bc0 = new THREE.Color(baseStyle.baseColor)
    const bc1 = new THREE.Color(baseStyle.tipColor)
    const bm = [bc0.r * 0.45 + bc1.r * 0.55, bc0.g * 0.45 + bc1.g * 0.55, bc0.b * 0.45 + bc1.b * 0.55]
    const tc0 = new THREE.Color()
    const tc1 = new THREE.Color()
    const gc = new THREE.Color()
    for (let i = 0; i < world.options.biomes.length; i++) {
      const b = world.options.biomes[i]
      const pName = (
        b.grass.preset && b.grass.preset in grassPresets ? b.grass.preset : 'plainsPrairie'
      ) as GrassPresetName
      const st = grassPresets[pName]
      tc0.set(st.baseColor)
      tc1.set(st.tipColor)
      gc.set(b.groundTint)
      const tr = (tc0.r * 0.45 + tc1.r * 0.55) * 0.72 + bm[0] * gc.r * 1.25 * 0.28
      const tg = (tc0.g * 0.45 + tc1.g * 0.55) * 0.72 + bm[1] * gc.g * 1.25 * 0.28
      const tb = (tc0.b * 0.45 + tc1.b * 0.55) * 0.72 + bm[2] * gc.b * 1.25 * 0.28
      biomeTintTable[i * 3] = Math.min(1.45, Math.max(0.88, (tr + 0.04) / (bm[0] + 0.04)))
      biomeTintTable[i * 3 + 1] = Math.min(1.45, Math.max(0.88, (tg + 0.04) / (bm[1] + 0.04)))
      biomeTintTable[i * 3 + 2] = Math.min(1.45, Math.max(0.88, (tb + 0.04) / (bm[2] + 0.04)))
    }
  }
  let lastFloraGrassSun: THREE.DirectionalLight | null = sun
  const grassColorOut: [number, number, number] = [1, 1, 1]
  const floraGrass = await Grass.create({
    camera,
    scene,
    renderer,
    frame: floraFrame,
    origin: controls.origin,
    terrain: (lx, lz) => {
      sampleRaw(lx, lz, grassSample)
      const seaElev = world.options.seaLevel
      const aboveSea = grassSample.elevation - seaElev
      const aboveWater = Number.isNaN(grassSample.waterLevel)
        ? Infinity
        : grassSample.elevation - grassSample.waterLevel
      if (aboveSea < 0.9 || aboveWater < 0.55 || grassSample.river > 0.012) return NaN
      if (grassSample.temperature < world.options.ground.snowTemperature) return NaN
      return floraFrame.localHeight(lx, lz, grassSample.elevation)
    },
    sun,
    preset: 'plainsPrairie',
    type: 'blades',
    detail: 'ambient',
    tileSize: 25,
    maxDistance: 155,
    bladeWidth: 0.048,
    lods: [
      { distance: 22, density: 1, segments: 3 },
      { distance: 58, density: 0.48, segments: 2 },
      { distance: 120, density: 0.2, segments: 1 },
      { distance: 205, density: 0.06, segments: 1 }
    ],
    maxBladeHeight: 0.34,
    cameraClearance: 2.6,
    maxSlope: 0.82,
    buildBudget: 4,
    onProgress: (f, d) => tasks.flora.update(0.75 + f * 0.15, d),
    density: (lx, lz) => {
      sampleRaw(lx, lz, floraSample)
      const seaElev = world.options.seaLevel
      const aboveSea = floraSample.elevation - seaElev
      const aboveWater = Number.isNaN(floraSample.waterLevel)
        ? Infinity
        : floraSample.elevation - floraSample.waterLevel
      if (aboveSea < 0.9 || aboveWater < 0.55 || floraSample.river > 0.012) return 0
      const seaFade = THREE.MathUtils.smoothstep(aboveSea, 0.9, 2.4)
      const waterFade = Number.isNaN(floraSample.waterLevel) ? 1 : THREE.MathUtils.smoothstep(aboveWater, 0.55, 1.5)
      const snowFade = THREE.MathUtils.smoothstep(
        floraSample.temperature,
        world.options.ground.snowTemperature,
        world.options.ground.snowTemperature + 3.0
      )
      let cov = 0
      for (let k = 0; k < floraSample.count; k++) {
        const b = world.options.biomes[floraSample.biomes[k]]
        if (b?.grass.preset) cov += floraSample.weights[k] * b.grass.coverage
      }
      const baseCov = cov > 0.02 ? Math.max(cov, 0.78) : 0.72
      return Math.min(1, baseCov * seaFade * waterFade * snowFade)
    },
    sampleColor: (lx, lz) => {
      sampleRaw(lx, lz, grassColorSample)
      let r = 0,
        g = 0,
        b = 0,
        wSum = 0
      for (let k = 0; k < grassColorSample.count; k++) {
        const idx = grassColorSample.biomes[k]
        const w = grassColorSample.weights[k]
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

  // Per-frame state.
  let embedTime = 0
  let weatherTime = 0
  let frames = 0,
    fps = 0,
    lastFps = performance.now()
  const focusUp = new THREE.Vector3(0, 1, 0)
  const fogDayColor = new THREE.Color()
  const sample = createSample()
  let mapDirty = true
  let lastMapFocus = [Infinity, Infinity, Infinity]

  /** Everything a frame needs before rendering: camera, floating origins, flora, sun, shadows, sky, water, fog. */
  function update(dt: number) {
    weatherTime += dt * 40
    if (embed) {
      embedTime += dt
      if (planet) {
        const lon = params.originLon + embedTime * 1.1
        const lat = params.originLat + Math.sin(embedTime * 0.08) * 6
        controls.lookAt(world.frameAt(lat, lon).origin, params.initialDistance)
      } else {
        const r = 1200
        const a = embedTime * 0.06
        controls.lookAt([Math.cos(a) * r, 0, Math.sin(a) * r], 2500)
      }
    }
    controls.update()
    terrain.setOrigin(controls.origin)
    ocean.setOrigin(controls.origin)
    rivers.setOrigin(controls.origin)
    lakes?.setOrigin(controls.origin)

    const nearCoast = !planet || controls.distance < 3200
    floraScatter.object.visible = nearCoast
    floraGrass.object.visible = nearCoast
    if (nearCoast) {
      if (
        planet &&
        Math.hypot(
          controls.origin[0] - floraFrame.origin[0],
          controls.origin[1] - floraFrame.origin[1],
          controls.origin[2] - floraFrame.origin[2]
        ) > 2200
      ) {
        floraFrame = frameAtFocus(world, controls.origin)
      } else if (!planet) {
        floraFrame = world.frame
      }
      setTreeEnvironment({ sun })
      floraScatter.setOrigin(controls.origin, floraFrame)
      floraGrass.setOrigin(controls.origin, floraFrame)
      if (sun !== lastFloraGrassSun) {
        lastFloraGrassSun = sun
        floraGrass.set({ sun })
      }
    }

    if (planet) {
      const len = Math.hypot(controls.origin[0], controls.origin[1], controls.origin[2])
      if (len > 0) focusUp.set(controls.origin[0] / len, controls.origin[1] / len, controls.origin[2] / len)
    } else {
      focusUp.set(0, 1, 0)
    }

    const alt = controls.altitude
    const focusNdotL = focusUp.dot(sunDir)
    sun.intensity = planet ? 3.1 : 3.1 * THREE.MathUtils.smoothstep(focusNdotL, -0.08, 0.05)
    const castLocalShadows = terrain.options.castShadow && controls.distance < 12_000 && focusNdotL > 0.02
    const shadowRadius = THREE.MathUtils.clamp(controls.distance * 1.4, 80, 2400)
    sun.castShadow = castLocalShadows
    if (castLocalShadows) {
      const sc = sun.shadow.camera
      if (Math.abs(sc.right - shadowRadius) > shadowRadius * 0.05) {
        sc.left = -shadowRadius
        sc.right = shadowRadius
        sc.top = shadowRadius
        sc.bottom = -shadowRadius
        sc.near = 50
        sc.far = shadowRadius * 5 + 6000
        sc.updateProjectionMatrix()
      }
      sun.shadow.normalBias = Math.max(0.04, shadowRadius * 0.0003)
      sun.target.position.set(0, 0, 0)
      sun.target.updateMatrixWorld()
      sun.position.copy(sunDir).multiplyScalar(shadowRadius * 2.5 + 3000)
    } else {
      sun.position.copy(sunDir).multiplyScalar(2000)
    }

    const maxShadowDist = shadowRadius * 2.4
    for (const child of terrain.object.children) {
      const mesh = child as THREE.Mesh
      const r = mesh.geometry?.boundingSphere?.radius ?? 0
      mesh.castShadow = castLocalShadows && mesh.position.length() - r <= maxShadowDist
    }

    skyEnv.update(focusUp, sunDir)
    scene.environmentIntensity = planet
      ? THREE.MathUtils.lerp(0.45, 0.03, THREE.MathUtils.smoothstep(alt, 8_000, 22_000))
      : 0.45

    clouds?.setOrigin(controls.origin).setSunDirection(sunDir).update(weatherTime)
    atmosphere.setOrigin(controls.origin).setSunDirection(sunDir).update()
    terrain.uniforms.sunDirection.value.copy(sunDir)
    if (planet) {
      terrain.setPlanetFrame([-controls.origin[0], -controls.origin[1], -controls.origin[2]], world.options.radius, [
        sunDir.x,
        sunDir.y,
        sunDir.z
      ])
      if (clouds) terrain.uniforms.cloudOffset.value = clouds.driftOffset
    }

    // Smoothly crossfade live 3D Ocean into orbital bathymetric + specular planet maps above 10-20 km altitude,
    // avoiding sub-pixel horizon wave aliasing & far-distance prepass depth quantization flicker.
    const oceanOpacity = planet ? 1 - THREE.MathUtils.smoothstep(alt, 10_000, 20_000) : 1
    ocean.uniforms.opacity.value = oceanOpacity
    ocean.object.visible = oceanOpacity > 0.005
    rivers.object.visible = controls.distance < 8000

    if (!embed && controls.distance < LAKE_REGION * 1.5 && !lakePatch.pending) {
      const [fx, fy, fz] = controls.focus
      if (
        lakePatch.version !== world.version ||
        !lakePatch.focus ||
        Math.hypot(fx - lakePatch.focus[0], fy - lakePatch.focus[1], fz - lakePatch.focus[2]) > LAKE_REGION * 0.25
      )
        requestLakes(controls.focus)
    }

    // Bridge Rayleigh-tinted ground fog smoothly across 0 -> H * 1.1 as WeatherAtmosphere.aerialVeil
    // fades in (H * 0.55 -> H * 1.35), eliminating the 0-1.2 km low-altitude haze dead zone.
    const atmoHeight = Math.max(100, atmosphere.options.height)
    const veilBridge = planet && atmosphere.options.enabled ? THREE.MathUtils.smoothstep(alt, 0, atmoHeight * 1.1) : 0
    const thin = THREE.MathUtils.smoothstep(Math.log10(alt + 1), 3.1, 4.1)
    const day = THREE.MathUtils.smoothstep(focusNdotL, -0.08, 0.28)
    const twilight =
      THREE.MathUtils.smoothstep(focusNdotL, -0.14, 0.0) * (1 - THREE.MathUtils.smoothstep(focusNdotL, 0.04, 0.26))
    fogDayColor
      .copy(skyNight)
      .lerp(skyDay, day)
      .lerp(skyTwilight, twilight * 0.55)
    const fog = scene.fog as THREE.FogExp2
    fog.color.copy(fogDayColor).lerp(space, thin)
    const baseFogDensity = Math.min(0.00016, 0.45 / Math.max(2800, controls.distance * 8))
    fog.density = ui.fog ? (1 - veilBridge) * (1 - thin) * baseFogDensity : 0

    if (oceanOpacity > 0.005 || controls.distance < 3500) prepass.update(renderer, scene)

    frames++
    const now = performance.now()
    if (now - lastFps > 500) {
      fps = (frames * 1000) / (now - lastFps)
      frames = 0
      lastFps = now
    }
  }

  const fmt = (m: number) =>
    m < 1 ? `${(m * 100).toFixed(1)} cm` : m < 1000 ? `${m.toFixed(1)} m` : `${(m / 1000).toFixed(2)} km`

  /** The HUD text. */
  function describe(): string {
    const f = controls.focus
    world.sampleAt(f[0], f[1], f[2], sample)
    const biome = world.options.biomes[sample.biomes[0]].name
    const s = terrain.stats
    const sea = ocean.waterAt(0, 0, 0)
    return `${fps.toFixed(0)} fps · camera ${fmt(controls.distance)} from focus, ${fmt(controls.altitude)} above ground
${biome} · ${sample.temperature.toFixed(1)} °C · moisture ${sample.moisture.toFixed(2)} · elevation ${sample.elevation.toFixed(1)} m
chunks ${s.visible} drawn / ${s.cached} cached · ${s.building} building · ${s.queued} queued · depth ${s.deepest} · ${(s.triangles / 1e6).toFixed(2)} M tris
sea ${sea.depth >= 0 ? `${fmt(sea.depth)} deep` : `${fmt(-sea.depth)} above the waterline`} at the focus · camera ${fmt(ocean.stats.altitude)} above sea level
rivers ${rivers.stats.meshes}/${rivers.stats.tiles} tiles · ${lakes ? `${lakes.hydrology.lakes.length} lakes` : controls.distance < LAKE_REGION * 1.5 ? 'lakes…' : 'lakes off at this range'}`
  }

  /** Redraws the 2D world map into `ctx` (256²) when the map settings changed or the focus moved. */
  function drawMap(ctx: CanvasRenderingContext2D) {
    const f = controls.focus
    const moved = Math.hypot(f[0] - lastMapFocus[0], f[1] - lastMapFocus[1], f[2] - lastMapFocus[2]) > ui.mapSize * 0.05
    if (!mapDirty && !moved) return
    mapDirty = false
    lastMapFocus = [...f]
    const deg = 180 / Math.PI
    const frame = planet
      ? world.frameAt(Math.asin(f[1] / Math.hypot(...f)) * deg, Math.atan2(f[0], f[2]) * deg)
      : world.frame
    const px = renderWorldMap(
      world,
      { mode: ui.map, center: planet ? [0, 0] : [f[0], f[2]], size: ui.mapSize, resolution: 128 },
      frame
    )
    const img = new ImageData(px, 128)
    createImageBitmap(img).then((bmp) => {
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(bmp, 0, 0, 256, 256)
    })
  }

  /** Streams the first view of terrain, flora and grass. */
  async function warm() {
    await warmTerrainAsync(terrain, 64, (f, d) => tasks.flora.update(0.9 + f * 0.05, d))
    floraScatter.setOrigin(controls.origin, floraFrame)
    floraScatter.update(14)
    await yieldToMain()
    floraGrass.setOrigin(controls.origin, floraFrame)
    await warmGrassAsync(floraGrass, 120, (f, d) => tasks.flora.update(0.95 + f * 0.05, d))
    tasks.flora.done('Scene ready')
  }

  return {
    ocean,
    rivers,
    prepass,
    floraScatter,
    floraGrass,
    weather,
    get lakes() {
      return lakes
    },
    update,
    describe,
    drawMap,
    warm,
    /** Redraw the map on the next `drawMap`. */
    invalidateMap() {
      mapDirty = true
    },
    /** After a World setting changed: re-bake clouds and planet maps, redraw the map. */
    worldChanged() {
      clouds?.rebake(0)
      void buildPlanetSurfaceMapsAsync()
      mapDirty = true
    },
    dispose() {
      disposed = true
      clearTimeout(lakeTimer)
      floraGrass.dispose()
      floraScatter.dispose()
      disposeLayers(scatterLayers)
      lakes?.dispose?.()
      rivers.dispose?.()
      ocean.dispose?.()
      prepass.dispose?.()
      skyEnv.dispose()
      scene.environment = null
      planetTex?.albedoMap.dispose()
      planetTex?.surfaceMaskMap.dispose()
      nightLightsTex?.dispose()
    }
  }
}
