import * as THREE from 'three/webgpu'
import {
  Discard,
  Fn,
  If,
  abs,
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  fog,
  length,
  max,
  min,
  mix,
  pass,
  PCFShadowFilter,
  positionWorld,
  pow,
  renderGroup,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createSample, type TerrainInput, type World, type WorldInput, type WorldTerrain } from 'threejs-biomes'
import { Grass, presets as grassPresets, type GrassInput, type PresetName } from 'threejs-grass'
import {
  FarmlandTiles,
  NetworkTiles,
  SettlementLandUse,
  type CorridorDrawOptions,
  type PopulationInput
} from 'threejs-city'
import type { Props } from 'threejs-props'
import { Scatter, disposeLayers, type ScatterLayer } from 'threejs-scatter'
import { Sky, shadowFocus, type SkyInput } from 'threejs-sky'
import {
  bakeVegetationImpostors,
  createVegetationLayers,
  setTreeEnvironment,
  type VegetationSpecies
} from 'threejs-trees'
import { Fleet, circlePoints, type VehicleType } from 'threejs-vehicles'
import { Ocean, Rivers, WaterPrepass } from 'threejs-water'
import {
  StateLook,
  Weather,
  applyMaterialStatesTo,
  createMaterialStateUniforms,
  setMaterialStateUniforms,
  type MaterialStateUniforms,
  type MaterialStates
} from 'threejs-weathering'
import {
  DEMO_PACKAGES,
  createExclusionPredicate,
  detectWebGPU,
  resolveDepthBufferMode,
  resolveDemoPackages,
  type DemoPackage,
  type DepthBufferMode
} from './demo-world-config'
import {
  DEMO_GLOBE_ATMOSPHERE,
  DEMO_GLOBE_CLOUDS,
  DEMO_GLOBE_RADIUS,
  createGlobeTerrain,
  createGlobeWorld,
  globeDrop,
  setGlobeSkySun,
  syncGlobeTerrain,
  updateGlobeClipPlanes,
  type GlobeFlatPadOptions
} from './globe'
import { createCanopyDensity, createCoverReader, type CoverReader } from './cover-density'
import { EQUINOX_DATE, HAZE, equinoxSunLongitude, keepAboveGround, setSkySunAngles } from './shared'
import { applyCleanChromeFromSearch, exposeScatterForDebug, installDemoShot } from './demo-shot'
import { globePivot } from './globe-pivot'
import { worldWorkers } from './world-workers'
import { createStageGate } from './stage-gate'
import {
  afterFirstFrame,
  createShaderWarmupDismiss,
  getDemoLoader,
  warmTerrainAsync,
  yieldToMain,
  yieldToPaint,
  type LoaderTask
} from './loading'

/** Scratch for the shadow-box centre; module-level because `setNight` runs before the helpers below are declared. */
const sunFocus = new THREE.Vector3()

export {
  DEMO_PACKAGES,
  createExclusionPredicate,
  detectWebGPU,
  resolveDepthBufferMode,
  resolveDemoPackages,
  type DemoPackage,
  type DepthBufferMode
}

/** Bloom post-processing configuration for {@link DemoWorldOptions.bloom}. */
export interface DemoBloomOptions {
  /** Bloom strength (default `0.08`). */
  strength?: number
  /** Bloom radius (default `0.25`). */
  radius?: number
  /** HDR bloom luminance threshold (default `3.2`). */
  threshold?: number
}

/** Sky configuration overrides for {@link DemoWorldOptions.sky}. */
export interface DemoSkyOptions extends SkyInput {
  /** Sun elevation in degrees (default `28`). */
  elevation?: number
  /** Sun azimuth in degrees (default `50`). */
  azimuth?: number
  /** Directional shadow orthographic half-extent, metres (default `110`). */
  shadowRange?: number
  /** Shadow distance from target, metres (default `250`). */
  shadowDistance?: number
  /** Shadow map resolution, px (default `2048` on WebGL2 / `4096` when bloom or high detail). */
  shadowMapSize?: number
  /** Exponential aerial haze density (default `0.0014`). */
  fogDensity?: number
  /** Let `threejs-sky` manage built-in exponential fog instead of altitude-faded aerial scattering. */
  skyFog?: boolean
}

/** Water configuration overrides for {@link DemoWorldOptions.water}. */
export interface DemoWaterOptions {
  /** Enable `Ocean` (default `true`). */
  ocean?: boolean
  /** Enable `Rivers` (default `true`). */
  rivers?: boolean
  /** Enable `WaterPrepass` on WebGPU (default `false`). */
  prepass?: boolean
  /** River streaming radius, metres (default `1800`). */
  riverMaxDistance?: number
}

/** Background tree + scatter configuration overrides for {@link DemoWorldOptions.trees}. */
export interface DemoTreesOptions {
  /** Custom species distribution (defaults to temperate woodland + understory + rocks). */
  species?: VegetationSpecies[]
  /** Variants per species (default `1` for fast startup). */
  variants?: number
  /** Octahedral impostors for far LODs, baked after the first frame (default `true`; `?impostors=0` turns them off). */
  impostors?: boolean
  /** Maximum scatter radius, metres (default `550`). */
  maxDistance?: number
  /** Per-frame tile build budget, ms (default `3`). */
  buildBudget?: number
  /** Cast shadows from scattered tree meshes (default `true`). */
  castShadow?: boolean
}

/** Background grass configuration overrides for {@link DemoWorldOptions.grass}. */
export interface DemoGrassOptions extends Partial<GrassInput> {
  /** Grass preset name (default `'groundCover'`). */
  preset?: PresetName
}

/** Settlement network for {@link DemoWorldOptions.props}: roads, tracks, rail and power lines around the camera. */
export interface DemoPropsOptions {
  /** Population and network settings (default seed: the demo's `seed`). */
  population?: PopulationInput
  /** How corridors are drawn (they skip `clearRadius` around `clearCenter`). */
  draw?: Partial<CorridorDrawOptions>
  /** Pylons are placed within this distance of the camera, metres (default 6000). */
  pylonDistance?: number
}

/** Ambient vehicle configuration for {@link DemoWorldOptions.vehicles}. */
export interface DemoVehiclesOptions {
  /** Orbit center `[x, z]` (default `clearCenter`). */
  center?: readonly [number, number]
  /** Flight radius around `center`, metres (default `Math.max(480, clearRadius + 300)`). */
  radius?: number
  /** Cruise altitude above terrain at `center`, metres (default `220`). */
  altitude?: number
  /** Vehicle type (default `'airplane'`). */
  type?: VehicleType
  /** Cruise speed, m/s (default `48`). */
  speed?: number
}

/** Options accepted by {@link createDemoWorld}. */
export interface DemoWorldOptions {
  /** Packages to skip so the caller demo can construct or highlight them directly. */
  omit?: readonly DemoPackage[]
  /** Reuse an existing `WebGPURenderer` instead of creating and appending one. */
  renderer?: THREE.WebGPURenderer
  /** Reuse an existing `Scene`. */
  scene?: THREE.Scene
  /** Reuse an existing `PerspectiveCamera` (or `Camera`). */
  camera?: THREE.Camera
  /** Reuse existing `OrbitControls`, or pass `null` to skip creating `OrbitControls` (e.g. R3F). */
  controls?: OrbitControls | null
  /** Initial camera position `[x, y, z]`. */
  cameraPosition?: readonly [number, number, number]
  /** Initial camera orbit target `[x, y, z]`. Shadows follow the camera, not this. */
  target?: readonly [number, number, number]
  /** Field of view in degrees when creating the camera (default `50`). */
  fov?: number
  /** Minimum near clip plane in metres (default `0.2`). */
  near?: number
  /** Maximum far clip plane in metres (default `350_000`). */
  far?: number
  /** Maximum orbit distance when creating `OrbitControls` (default `350_000`). */
  maxDistance?: number
  /** Minimum orbit distance when creating `OrbitControls`. */
  minDistance?: number
  /** Maximum polar angle when creating `OrbitControls`. */
  maxPolarAngle?: number
  /** Minimum height clearance above `world.height(cam.x, cam.z)` enforced in `update()`, if finite. */
  groundClearance?: number
  /** Embed mode: caps pixelRatio at `1`, leaves controls free for caller override. */
  embed?: boolean
  /** Depth buffer mode (`'auto'`, `'reversed'`, `'logarithmic'`, `'standard'`). */
  depthBuffer?: DepthBufferMode
  /** Renderer tone mapping (default `THREE.ACESFilmicToneMapping`). */
  toneMapping?: THREE.ToneMapping
  /** Renderer tone mapping exposure (default `0.86`). */
  exposure?: number
  /** Optional bloom `RenderPipeline` (`true` uses gentle outdoor defaults; `false` uses `renderer.render`). */
  bloom?: boolean | DemoBloomOptions
  /** Reuse an existing `World` instead of creating the default `R = 120 km` north-pole globe. */
  world?: World
  /** World seed when creating a globe world (default `11`). */
  seed?: number | string
  /** Flat circular stage pad baked into the globe world around the origin. */
  flatPad?: GlobeFlatPadOptions
  /** Extra `WorldInput` options forwarded to `createGlobeWorld`. */
  worldOptions?: WorldInput
  /** Use full `earthLike` climate belts instead of local north-pole defaults. */
  planetScale?: boolean
  /** Center `[x, z]` of the demo's protected focus area (default `[0, 0]`). */
  clearCenter?: readonly [number, number]
  /** Radius (m) around `clearCenter` kept free of background vegetation & props (default: derived from `flatPad`). */
  clearRadius?: number
  /** Planar exclusion predicate returning `true` wherever background scenery should not spawn (`tall`: trees). */
  exclude?: (x: number, z: number, tall: boolean) => boolean
  /** Overrides for streaming `WorldTerrain`. */
  terrain?: TerrainInput
  /** Optional hook to adjust `terrain.material` (e.g. micro-texture) before `weathering` wraps it. */
  onTerrainMaterial?: (material: THREE.MeshStandardNodeMaterial) => void
  /** Overrides for `threejs-sky` atmosphere, clouds, sun & lighting. */
  sky?: DemoSkyOptions
  /** Night blend `0..1` (default `0`). */
  night?: number
  /** Initial weather state channels (`wetness`, `snow`, `burn`, `damage`) + optional `Weather` seed. */
  weather?: Partial<MaterialStates> & { seed?: number | string }
  /** Water overrides (`Ocean`, `Rivers`, optional `WaterPrepass`). */
  water?: DemoWaterOptions
  /** Background `createVegetationLayers` + `Scatter` overrides. */
  trees?: DemoTreesOptions
  /** Background `Grass` overrides. */
  grass?: DemoGrassOptions
  /** Settlement network overrides (roads, tracks, rail, and pylons along power lines; package `'city'`). */
  props?: DemoPropsOptions
  /** Contextual `Fleet` overrides. */
  vehicles?: DemoVehiclesOptions
  /** Query string override (defaults to `location.search` in browsers). */
  search?: string
  /** Loading overlay coordinator options, or `false` to opt out (default: enabled). */
  loading?: boolean | DemoWorldLoadingOptions
  /** Time-sliced pre-first-frame terrain warmup budget in ms (default `24`). */
  terrainWarmupMs?: number
  /** Progress callback in `0..1` with status detail string during world initialization. */
  onProgress?: (fraction: number, detail: string) => void
  /** Optional abort signal to cancel initialization cleanly across React remounts. */
  signal?: AbortSignal
  /**
   * Called once sky and terrain are built, while the rest of the world is still streaming in. `frame` updates the
   * world and draws a preview (at most ~15 fps), hiding the objects of stages that are still building. Use it when
   * passing your own `renderer` (`<DemoWorld>` does); with an owned renderer the preview loop runs by itself until
   * `createDemoWorld` resolves.
   */
  onPreview?: (frame: (dt: number, target?: THREE.Vector3) => void) => void
}

/** Minimum time between progressive preview frames while the world builds (they share the main thread with it). */
const PREVIEW_FRAME_MS = 66

/** Configuration for `#demo-loader` integration inside {@link createDemoWorld}. */
export interface DemoWorldLoadingOptions {
  /** Override the `DemoLoader` task ID (defaults to `'world'`). */
  taskId?: string
  /** Relative weight of the `DemoWorld` stage in multi-task `DemoLoader` coordinators (defaults to `60`). */
  weight?: number
  /** Dismiss `getDemoLoader()` once initial frames render via `env.render()` (defaults to `true`). */
  autoDone?: boolean
  /** Optional card title shown by `#demo-loader`. */
  title?: string
}

/** Handles returned by {@link createDemoWorld}. */
export interface DemoWorld {
  readonly enabled: Record<DemoPackage, boolean>
  readonly renderer: THREE.WebGPURenderer
  readonly scene: THREE.Scene
  readonly camera: THREE.Camera
  readonly controls: OrbitControls | null
  /** The planet's centre (render space) and radius, or `null` on a flat world. */
  readonly planet: { readonly center: readonly [number, number, number]; readonly radius: number } | null
  readonly isWebGPU: boolean
  readonly world: World | null
  readonly terrain: WorldTerrain | null
  readonly sky: Sky | null
  readonly sun: THREE.DirectionalLight | null
  readonly weather: Weather | null
  readonly weatherUniforms: MaterialStateUniforms | null
  readonly weatherLook: StateLook | null
  readonly ocean: Ocean | null
  readonly rivers: Rivers | null
  readonly waterPrepass: WaterPrepass | null
  readonly scatter: Scatter | null
  readonly scatterLayers: ScatterLayer[]
  readonly grass: Grass | null
  /** Pylons and cables of the settlement network's power lines. */
  readonly props: Props | null
  /** Roads, tracks, rail and power lines built around the camera on the page's worker pool (`corridorAt` reads them). */
  readonly network: NetworkTiles | null
  readonly vehicles: Fleet | null
  readonly pipeline: THREE.RenderPipeline | null
  readonly bloomPass: ReturnType<typeof bloom> | null
  /** Safe ground height sampler at `(x, z)` (`world.height`, or `0` if `biomes` is omitted). */
  readonly height: (x: number, z: number) => number
  /** Updates sun elevation & azimuth and syncs sky, globe terrain, fog, water and vegetation. */
  setSun(elevationDeg: number, azimuthDeg: number): void
  /** Sets night blend `0..1` across sun elevation, props, and vehicles. */
  setNight(night: number): void
  /** Sets shadow camera orthographic half-extent, metres. */
  setShadowExtent(extent: number): void
  /** Updates global weather channels (`wetness`, `snow`, `burn`, `damage`, `heat`). */
  setWeather(states: Partial<MaterialStates & { heat?: number }>): void
  /** Synchronizes external `Sky`/sun lighting into terrain, water, grass and vegetation when `omit` contains `'sky'`. */
  syncLighting(
    sunLight?: THREE.DirectionalLight | null,
    sunDirection?: THREE.Vector3 | readonly [number, number, number]
  ): void
  /**
   * Updates globe clip planes, sun shadows (centred on the camera; `target` is ignored), terrain chunks, water colors
   * and vehicles.
   */
  follow(target?: THREE.Vector3, dt?: number): void
  /** Advances one frame (`controls`, ground clearance, `follow`, `sky`, `terrain`, `vehicles`, optional `waterPrepass`). */
  update(dt?: number, target?: THREE.Vector3, options?: { updatePrepass?: boolean }): void
  /** Renders via `pipeline` (when `bloom` enabled) or `renderer.render(scene, camera)`. */
  render(): void
  /** Disposes every package resource owned by this `DemoWorld` without tearing down caller-provided renderer/scene/camera. */
  dispose(): void
}

// Trees draw the cover field (`createCanopyDensity`): `density` 1 keeps as many as the cover asks for, split between
// them in each biome's proportions. They take no `cluster`: the cover field's stands are the clumping.
const DEFAULT_BG_SPECIES: VegetationSpecies[] = [
  // Temperate & riparian canopy (shared broadleaf & conifer blue-noise disks)
  { name: 'oak', density: 1, group: 'broadleaf', maxSlope: 0.65 },
  { name: 'birch', density: 1, group: 'broadleaf', maxSlope: 0.65 },
  { name: 'cottonwood', density: 1, group: 'broadleaf', maxSlope: 0.6 },
  { name: 'spruce', density: 1, group: 'conifer', maxSlope: 0.7 },
  // Utah / semi-arid pinyon-juniper & scrub-oak woodland
  { name: 'pinyon', density: 1, group: 'aridWoodland', maxSlope: 0.75 },
  { name: 'juniper', density: 1, group: 'aridWoodland', maxSlope: 0.75 },
  { name: 'scrubOak', density: 1, group: 'aridWoodland', maxSlope: 0.75 },
  // Plains & Utah steppe brush
  {
    name: 'sagebrush',
    density: 0.45,
    group: 'shrub',
    spacing: 2.8,
    maxSlope: 0.8,
    cluster: { scale: 55, threshold: 0.4, strength: 0.72 }
  },
  {
    name: 'rabbitbrush',
    density: 0.34,
    group: 'shrub',
    spacing: 2.8,
    maxSlope: 0.8,
    cluster: { scale: 45, threshold: 0.42, strength: 0.7 }
  },
  {
    name: 'shrub',
    density: 0.24,
    group: 'shrub',
    spacing: 2.8,
    maxSlope: 0.8,
    cluster: { scale: 45, threshold: 0.45, strength: 0.7 }
  },
  // Ground tufts & ferns (bounded spacing keeps tile streaming fast)
  {
    name: 'savannahGrass',
    density: 0.42,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.8,
    cluster: { scale: 35, threshold: 0.4, strength: 0.72 }
  },
  {
    name: 'bunchgrass',
    density: 0.46,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.85,
    cluster: { scale: 30, threshold: 0.38, strength: 0.7 }
  },
  {
    name: 'fern',
    density: 0.34,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.8,
    cluster: { scale: 28, threshold: 0.45, strength: 0.75 }
  },
  // Rocks
  { name: 'boulder', density: 0.09 },
  { name: 'rock', density: 0.14 }
]

const TALL_TREE_REGEX =
  /^(fern|shrub|dwarfShrub|sagebrush|rabbitbrush|creosote|yucca|savannahGrass|bunchgrass|tallGrassTuft|flowers|succulent|reed|rock|boulder|pebble|scree)$/
/** Water plants: placed by their biome rules, on water, not by the cover field. */
const AQUATIC = new Set(['reed', 'mangrove', 'lilyPad'])

function smoothRange(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function buildBiomeGrassTints(world: World, basePreset: PresetName): Float32Array {
  const baseStyle = grassPresets[basePreset]
  const c0 = new THREE.Color(baseStyle.baseColor)
  const c1 = new THREE.Color(baseStyle.tipColor)
  const baseMid: [number, number, number] = [
    c0.r * 0.45 + c1.r * 0.55,
    c0.g * 0.45 + c1.g * 0.55,
    c0.b * 0.45 + c1.b * 0.55
  ]
  const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b
  const baseLum = lum(baseMid[0], baseMid[1], baseMid[2])
  const tints = new Float32Array(world.options.biomes.length * 3)
  const t0 = new THREE.Color()
  const t1 = new THREE.Color()
  const gTint = new THREE.Color()
  for (let i = 0; i < world.options.biomes.length; i++) {
    const b = world.options.biomes[i]
    const presetName = b.grass.preset
    if (!presetName || !(presetName in grassPresets)) {
      tints[i * 3] = 1
      tints[i * 3 + 1] = 1
      tints[i * 3 + 2] = 1
      continue
    }
    const targetStyle = grassPresets[presetName as PresetName]
    t0.set(targetStyle.baseColor)
    t1.set(targetStyle.tipColor)
    gTint.set(b.groundTint)
    const tr = t0.r * 0.45 + t1.r * 0.55
    const tg = t0.g * 0.45 + t1.g * 0.55
    const tb = t0.b * 0.45 + t1.b * 0.55
    const br = tr * 0.75 + baseMid[0] * gTint.r * 1.4 * 0.25
    const bg = tg * 0.75 + baseMid[1] * gTint.g * 1.4 * 0.25
    const bb = tb * 0.75 + baseMid[2] * gTint.b * 1.4 * 0.25
    const rr = (br + 0.025) / (baseMid[0] + 0.025)
    const rg = (bg + 0.025) / (baseMid[1] + 0.025)
    const rb = (bb + 0.025) / (baseMid[2] + 0.025)
    const rawLum = lum(baseMid[0] * rr, baseMid[1] * rg, baseMid[2] * rb)
    const desiredLum = Math.min(0.24, Math.max(Math.max(0.08, baseLum * 0.75), lum(br, bg, bb)))
    const gain = desiredLum / Math.max(rawLum, 1e-4)
    tints[i * 3] = Math.min(2.2, Math.max(0.45, rr * gain))
    tints[i * 3 + 1] = Math.min(2.2, Math.max(0.45, rg * gain))
    tints[i * 3 + 2] = Math.min(2.2, Math.max(0.45, rb * gain))
  }
  return tints
}

/**
 * Instantiates the shared spherical-globe outdoor world (`biomes`, `terrain`, `sky`, `weathering`,
 * `water`, `trees`, `grass`, `scatter`, `props`, `vehicles`, `city`) with any showcased package(s) excluded via `omit`.
 */
export async function createDemoWorld(options: DemoWorldOptions = {}): Promise<DemoWorld> {
  const search = options.search ?? (typeof location !== 'undefined' ? location.search : '')
  applyCleanChromeFromSearch(search)
  // `?worldseed=` pins the globe seed in a URL (forest gate reference views, common 110).
  const urlSeed = new URLSearchParams(search).get('worldseed')
  if (urlSeed) options = { ...options, seed: Number.isFinite(Number(urlSeed)) ? Number(urlSeed) : urlSeed }
  const enabled = resolveDemoPackages({
    omit: options.omit,
    search,
    hasExternalWorld: Boolean(options.world)
  })
  const hasBloom = Boolean(options.bloom)
  const embed = options.embed ?? false

  const loadingCfg = options.loading
  const loadingEnabled = loadingCfg !== false
  const loadingObj = typeof loadingCfg === 'object' ? loadingCfg : {}
  const loader = loadingEnabled ? getDemoLoader(loadingObj.title ? { title: loadingObj.title } : undefined) : null
  const worldTask: LoaderTask | null = loader
    ? loader.task(loadingObj.taskId ?? 'world', loadingObj.weight ?? 60, 'Initializing WebGPU renderer…')
    : null
  const autoDone = loadingEnabled && (loadingObj.autoDone ?? true)

  const report = (fraction: number, detail: string) => {
    worldTask?.update(fraction, detail)
    options.onProgress?.(fraction, detail)
  }
  const checkAborted = () => {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
  }

  // ---- Core Renderer / Scene / Camera / OrbitControls ----
  let ownedRenderer = false
  let renderer = options.renderer
  let isWebGPU = false
  const scene = options.scene ?? new THREE.Scene()
  let ownedControls = false
  let controls: OrbitControls | null = null
  let terrain: WorldTerrain | null = null
  let waterPrepass: WaterPrepass | null = null
  let ocean: Ocean | null = null
  let rivers: Rivers | null = null
  let scatter: Scatter | null = null
  let scatterLayers: ScatterLayer[] = []
  let cover: CoverReader | null = null
  let grass: Grass | null = null
  let props: Props | null = null
  let network: NetworkTiles | null = null
  let landUse: SettlementLandUse | null = null
  let farmland: FarmlandTiles | null = null
  let vehicles: Fleet | null = null
  let pipeline: THREE.RenderPipeline | null = null
  let bloomPass: ReturnType<typeof bloom> | null = null
  let sky: Sky | null = null
  let resizeHandler: (() => void) | null = null

  let previewStopped = false
  const cleanupPartial = () => {
    previewStopped = true
    if (ownedRenderer && resizeHandler) {
      removeEventListener('resize', resizeHandler)
      resizeHandler = null
    }
    if (ownedRenderer && renderer) {
      renderer.setAnimationLoop(null)
    }
    pipeline?.dispose()
    bloomPass?.dispose()
    if (vehicles) {
      vehicles.dispose()
      vehicles.object.removeFromParent()
    }
    network?.dispose() // and its pylons, `props`
    farmland?.dispose()
    landUse?.dispose()
    grass?.dispose()
    scatter?.dispose()
    cover?.dispose()
    if (scatterLayers.length) disposeLayers(scatterLayers)
    rivers?.dispose()
    ocean?.dispose()
    waterPrepass?.dispose()
    terrain?.dispose()
    if (sky) {
      ;(scene as THREE.Scene & { fogNode?: THREE.Node | null }).fogNode = null
      scene.fog = null
      scene.environment = null
      sky.dispose()
    }
    if (ownedControls) controls?.dispose()
    if (ownedRenderer && renderer) renderer.domElement.remove()
  }

  let activeRenderer!: THREE.WebGPURenderer
  let camera!: THREE.Camera
  let world: World | null = null
  let sphere = true
  let origin: [number, number, number] = [0, DEMO_GLOBE_RADIUS, 0]
  let planetCenter: [number, number, number] = [0, -DEMO_GLOBE_RADIUS, 0]
  let radius = DEMO_GLOBE_RADIUS
  const height = (x: number, z: number) => (world ? world.height(x, z) : 0)
  let weather: Weather | null = null
  let weatherUniforms: MaterialStateUniforms | null = null
  let weatherLook: StateLook | null = null
  const weatherState: MaterialStates & { heat: number } = {
    wetness: options.weather?.wetness ?? 0,
    snow: options.weather?.snow ?? 0,
    burn: options.weather?.burn ?? 0,
    damage: options.weather?.damage ?? 0,
    heat: 0
  }
  const skyOpts = options.sky ?? {}
  let baseElevation = skyOpts.elevation ?? 28
  let baseAzimuth = skyOpts.azimuth ?? 50
  let currentNight = Math.max(0, Math.min(1, options.night ?? 0))
  const shadowDistance = skyOpts.shadowDistance ?? 250
  let shadowHalf = skyOpts.shadowRange ?? 110
  let sun: THREE.DirectionalLight | null = null
  let sceneFog: THREE.FogExp2 | null = null
  const uSunDir = uniform(new THREE.Vector3(0.4, 0.5, 0.3).normalize())
  const sunDir = new THREE.Vector3(0.4, 0.5, 0.3).normalize()
  let skySunLon = 0
  const camX = new THREE.Vector3()
  const camYVec = new THREE.Vector3()
  const worldUp = new THREE.Vector3(0, 1, 0)
  const altUp = new THREE.Vector3(0, 0, 1)
  const baseMinNear =
    options.near ??
    (options.camera instanceof THREE.PerspectiveCamera && options.camera.near > 0 && options.camera.near < 0.2
      ? options.camera.near
      : 0.2)
  const clearCenter: [number, number] = [options.clearCenter?.[0] ?? 0, options.clearCenter?.[1] ?? 0]
  const clearRadius = options.clearRadius ?? (options.flatPad ? options.flatPad.radius + 8 : 0)
  const applyWaterClearMask = (mat: THREE.Material | null | undefined) => {
    if (!mat || clearRadius <= 0) return
    const nm = mat as THREE.NodeMaterial
    if (nm.userData.__clearMasked) return
    nm.userData.__clearMasked = true
    const distClear = length(positionWorld.xz.sub(vec2(clearCenter[0], clearCenter[1])))
    const outsideClear = smoothstep(Math.max(0, clearRadius - 4), clearRadius + 8, distClear)
    const prevColor = nm.colorNode as unknown as THREE.Node<'vec4'> | null
    if (prevColor) {
      nm.colorNode = Fn(() => {
        const col = prevColor.toVar()
        If(distClear.lessThan(Math.max(0, clearRadius - 4)), () => {
          Discard()
        })
        return vec4(col.xyz, col.w.mul(outsideClear))
      })()
    }
    nm.needsUpdate = true
  }
  let lastRiverClearCount = -1
  const syncWaterClearMasks = (force = false) => {
    if (clearRadius <= 0) return
    const curCount = (ocean ? 1 : 0) + (rivers?.object.children.length ?? 0)
    if (!force && curCount === lastRiverClearCount) return
    lastRiverClearCount = curCount
    if (ocean) applyWaterClearMask(ocean.object.material)
    if (rivers) {
      rivers.object.traverse((child) => {
        if (child instanceof THREE.Mesh) applyWaterClearMask(child.material as THREE.Material)
      })
    }
  }

  // State read by follow()/update(), which progressive preview frames call before the build finishes.
  let lastEnv: THREE.Texture | null = scene.environment ?? null
  let lastSyncedSunObj: THREE.DirectionalLight | null = null
  const lastSyncedSunDir = new THREE.Vector3(NaN, NaN, NaN)
  let lastFollowNight = -1
  let lastEmissionSunY = NaN
  let lastEmissionSync = 0

  // Progressive first frame: preview frames start after sky + terrain; each later stage is compiled
  // (renderer.compileAsync) and only then shown, so no single first render compiles every pipeline at once.
  const gate = createStageGate(scene)
  let lastPreviewMs = 0
  const previewFrame = (dt: number, target?: THREE.Vector3) => {
    const now = performance.now()
    if (previewStopped || now - lastPreviewMs < PREVIEW_FRAME_MS) return
    lastPreviewMs = now
    update(Math.min(0.1, dt), target)
    gate.hide()
    try {
      if (pipeline) pipeline.render()
      else activeRenderer.render(scene, camera)
    } finally {
      gate.restore()
    }
  }
  const compileStage = async () => {
    // With bloom the scene renders into the pipeline's pass target, whose pipelines differ from the canvas ones.
    if (!hasBloom) {
      try {
        await activeRenderer.compileAsync(scene, camera)
      } catch (err) {
        console.warn('createDemoWorld: compileAsync failed; pipelines will compile at first render', err)
      }
    }
    await yieldToMain()
    checkAborted()
    gate.commit()
  }

  try {
    checkAborted()
    if (!renderer) {
      ownedRenderer = true
      const params = new URLSearchParams(search)
      const hasGpu = await detectWebGPU(params)
      const depth = resolveDepthBufferMode({
        depthBuffer: options.depthBuffer,
        webgpu: hasGpu,
        hasWater: enabled.water && (options.water?.ocean !== false || options.water?.rivers !== false),
        hasBloom
      })
      renderer = new THREE.WebGPURenderer({
        antialias: true,
        alpha: false,
        ...depth,
        forceWebGL: params.has('webgl') || !hasGpu
      })
      const pixelBudgetDpr = Math.max(1, Math.min(1.5, Math.sqrt(2_200_000 / Math.max(1, innerWidth * innerHeight))))
      const targetDpr = search.includes('shot=')
        ? Math.min(devicePixelRatio, 1.5)
        : Math.min(devicePixelRatio, pixelBudgetDpr)
      renderer.setPixelRatio(embed ? 1 : targetDpr)
      renderer.setSize(innerWidth, innerHeight)
      renderer.toneMapping = options.toneMapping ?? THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure = options.exposure ?? 0.86
      renderer.shadowMap.enabled = true
      renderer.shadowMap.type = THREE.PCFShadowMap
      document.body.appendChild(renderer.domElement)
      await renderer.init()
    } else {
      if (renderer.hasInitialized?.() === false) await renderer.init()
      if (options.toneMapping !== undefined) renderer.toneMapping = options.toneMapping
      if (options.exposure !== undefined) renderer.toneMappingExposure = options.exposure
      renderer.shadowMap.enabled = true
      renderer.shadowMap.type = THREE.PCFShadowMap
    }
    checkAborted()
    activeRenderer = renderer
    isWebGPU = (activeRenderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true
    report(0.12, 'Building procedural world…')
    await yieldToMain()
    checkAborted()

    camera =
      options.camera ??
      new THREE.PerspectiveCamera(options.fov ?? 50, innerWidth / innerHeight, baseMinNear, options.far ?? 350_000)

    ownedControls = options.controls === undefined
    controls =
      options.controls === null
        ? null
        : (options.controls ??
          (() => {
            const c = new OrbitControls(camera, activeRenderer.domElement)
            c.enableDamping = true
            c.maxDistance = options.maxDistance ?? 350_000
            if (options.minDistance !== undefined) c.minDistance = options.minDistance
            if (options.maxPolarAngle !== undefined) c.maxPolarAngle = options.maxPolarAngle
            return c
          })())

    if (options.cameraPosition) {
      camera.position.set(options.cameraPosition[0], options.cameraPosition[1], options.cameraPosition[2])
    }
    if (options.target && controls) {
      controls.target.set(options.target[0], options.target[1], options.target[2])
      controls.update()
    } else {
      controls?.update()
    }

    resizeHandler = () => {
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.aspect = innerWidth / innerHeight
        camera.updateProjectionMatrix()
      }
      activeRenderer.setSize(innerWidth, innerHeight)
    }
    if (ownedRenderer) addEventListener('resize', resizeHandler)

    // ---- 1. Biomes World ----
    world =
      options.world ??
      (enabled.biomes
        ? createGlobeWorld({
            seed: options.seed ?? 11,
            flatPad: options.flatPad,
            planetScale: options.planetScale,
            ...options.worldOptions
          })
        : null)
    sphere = world ? world.options.surface === 'sphere' : true
    origin = world ? world.frame.origin : ([0, DEMO_GLOBE_RADIUS, 0] as [number, number, number])
    planetCenter = sphere ? [-origin[0], -origin[1], -origin[2]] : [0, -6.371e6, 0]
    radius = world && sphere ? world.options.radius || DEMO_GLOBE_RADIUS : DEMO_GLOBE_RADIUS
    // Land use of the settlement network drawn in stage 8: its corridors clear the cover field, farmland replaces it.
    const population = { seed: options.seed ?? 11, ...options.props?.population }
    if (enabled.city && enabled.terrain && world) {
      landUse = new SettlementLandUse(world, { population, pool: worldWorkers() })
      world.landUse = landUse
    }

    // ---- 2. Weathering ----
    if (enabled.weathering) {
      if (world) {
        weather = new Weather({ seed: options.weather?.seed ?? options.seed ?? 11 }, world)
      }
      weatherUniforms = createMaterialStateUniforms(weatherState)
      weatherLook = new StateLook()
      setTreeEnvironment(weatherState)
    }
    report(0.18, 'Baking sky & cloud volume…')
    await yieldToMain()
    checkAborted()

    // ---- 3. Sky, Atmosphere, Clouds & Shadows ----
    if (enabled.sky) {
      const useSkyFog = skyOpts.skyFog === true
      const skyShadows = skyOpts.lighting?.shadows ?? true
      sky = await Sky.create({
        renderer,
        scene,
        camera,
        world: world ?? undefined,
        clock: skyOpts.clock ?? { date: EQUINOX_DATE, paused: true },
        observer: skyOpts.observer ?? (sphere ? { frame: 'planet', planetCenter } : { latitude: 0, longitude: 0 }),
        atmosphere: skyOpts.atmosphere ?? (sphere ? DEMO_GLOBE_ATMOSPHERE : undefined),
        clouds: { ...DEMO_GLOBE_CLOUDS, ...skyOpts.clouds },
        shootingStars: skyOpts.shootingStars,
        shells: skyOpts.shells,
        nightLights: skyOpts.nightLights,
        sun: skyOpts.sun,
        moon: skyOpts.moon,
        stars: skyOpts.stars,
        lighting: {
          shadows: skyShadows,
          lightDistance: shadowDistance,
          sunIntensity: 3.2,
          environmentIntensity: 0.54,
          environmentFacesPerFrame: 6,
          fog: useSkyFog,
          fogDensity: useSkyFog ? (skyOpts.fogDensity ?? 0.00028) : 0,
          autoExposure: false,
          nightAmbient: 0.16,
          ...skyOpts.lighting
        },
        onProgress: (f, d) => report(0.18 + f * 0.27, d)
      })
      checkAborted()
      skySunLon = sphere ? 0 : equinoxSunLongitude(sky)
      sun = sky.sun
      const mapSize = skyOpts.shadowMapSize ?? 2048
      sun.shadow.mapSize.set(mapSize, mapSize)
      sun.shadow.radius = 2
      sun.shadow.bias = -0.00035
      sun.shadow.normalBias = 0.04
      Object.assign(sun.shadow.camera, {
        left: -shadowHalf,
        right: shadowHalf,
        top: shadowHalf,
        bottom: -shadowHalf,
        near: 1,
        far: Math.max(600, shadowHalf * 6)
      })
      sun.shadow.camera.updateProjectionMatrix()

      const pcfFilter = PCFShadowFilter as unknown as (inputs: Record<string, unknown>) => THREE.Node<'float'>
      ;(sun.shadow as THREE.DirectionalLightShadow & { filterNode?: unknown }).filterNode = (inputs: {
        depthTexture: THREE.DepthTexture
        shadowCoord: THREE.Node
        shadow: THREE.DirectionalLightShadow
        depthLayer: number
      }) => {
        const pcf = pcfFilter(inputs)
        const coord = inputs.shadowCoord as unknown as {
          x: THREE.Node<'float'>
          y: THREE.Node<'float'>
        }
        const edgeX = min(coord.x, float(1).sub(coord.x))
        const edgeY = min(coord.y, float(1).sub(coord.y))
        const edgeFade = smoothstep(0.0, 0.12, min(edgeX, edgeY))
        return mix(float(1), pcf, edgeFade)
      }

      if (!useSkyFog) {
        sceneFog = new THREE.FogExp2(HAZE, skyOpts.fogDensity ?? 0.0014)
        scene.fog = sceneFog
        const fogDensity = uniform(sceneFog.density)
          .setGroup(renderGroup)
          .onRenderUpdate(() => sceneFog!.density)
        const toFrag = positionWorld.sub(cameraPosition)
        const dist = length(toFrag)
        const viewDir = toFrag.div(max(dist, 1e-4))
        const mu = dot(viewDir, uSunDir)

        const scaleHeight = 200
        const camAlt = sphere
          ? max(
              float(0),
              length(cameraPosition.sub(vec3(planetCenter[0], planetCenter[1], planetCenter[2]))).sub(radius)
            )
          : max(float(0), cameraPosition.y)
        const fragAlt = sphere
          ? length(positionWorld.sub(vec3(planetCenter[0], planetCenter[1], planetCenter[2]))).sub(radius)
          : positionWorld.y
        const camY = clamp(camAlt, -40, 2000)
        const dy = fragAlt.sub(camAlt).div(scaleHeight)
        const startDens = exp(camY.div(scaleHeight).negate())
        const heightFactor = select(
          abs(dy).lessThan(1e-3),
          float(1).sub(dy.mul(0.5)),
          float(1).sub(exp(dy.negate())).div(dy)
        )
        const opticalDepth = fogDensity.mul(dist).mul(startDens).mul(heightFactor)
        const orbitFade = float(1).sub(smoothstep(1800, 9500, camAlt))
        const fogFactor = float(1)
          .sub(exp(opticalDepth.mul(opticalDepth).negate()))
          .mul(orbitFade)

        const sunElev = clamp(uSunDir.y, 0, 1)
        const lowSun = float(1).sub(smoothstep(0.03, 0.35, sunElev))
        const daylight = smoothstep(-0.08, 0.22, uSunDir.y)
        const rayleighCool = mix(vec3(0.3, 0.44, 0.72), vec3(0.22, 0.3, 0.52), lowSun)
        const mieWarm = mix(vec3(0.76, 0.6, 0.4), vec3(0.88, 0.5, 0.24), lowSun)
        const forwardBroad = pow(clamp(mu.mul(0.5).add(0.5), 0, 1), 2.4).mul(0.42)
        const forwardAureole = pow(max(mu, 0), 6).mul(0.58)
        const mieWeight = clamp(forwardBroad.add(forwardAureole), 0, 1)
        const horizonLift = smoothstep(-0.35, 0.15, viewDir.y).mul(0.22).add(0.84)
        const aerialColor = mix(rayleighCool, mieWarm, mieWeight).mul(horizonLift).mul(daylight)
        ;(scene as THREE.Scene & { fogNode?: THREE.Node | null }).fogNode = fog(aerialColor, fogFactor)
      }
    }

    report(0.45, 'Preparing terrain stream…')
    await compileStage()

    // ---- 4. Streaming Spherical Terrain ----
    terrain = enabled.terrain && world ? await createGlobeTerrain(world, camera, scene, options.terrain) : null
    if (terrain) {
      const warmupMs = options.terrainWarmupMs ?? 24
      if (warmupMs > 0) {
        await warmTerrainAsync(terrain, warmupMs, (f, d) => report(0.48 + f * 0.08, d))
        checkAborted()
      } else {
        terrain.update(12)
      }
      options.onTerrainMaterial?.(terrain.material)
      if (weatherUniforms) {
        applyMaterialStatesTo(terrain.material, weatherUniforms, {
          look: weatherLook ?? undefined,
          cutout: false
        })
      }
    }
    // ---- Optional Bloom Pipeline ----
    if (hasBloom) {
      const bloomCfg = typeof options.bloom === 'object' ? options.bloom : {}
      pipeline = new THREE.RenderPipeline(renderer)
      const color = pass(scene, camera).getTextureNode('output')
      bloomPass = bloom(color, bloomCfg.strength ?? 0.08, bloomCfg.radius ?? 0.25, bloomCfg.threshold ?? 3.2)
      pipeline.outputNode = color.add(bloomPass)
    }

    // Light the sky and terrain for real (not the equinox twilight Sky.create starts at) before any frame shows.
    setNight(currentNight)
    report(0.56, 'Creating ocean & rivers…')
    await compileStage()
    if (ownedRenderer) {
      let last = performance.now()
      activeRenderer.setAnimationLoop(() => {
        const now = performance.now()
        previewFrame((now - last) / 1000)
        last = now
      })
    }
    options.onPreview?.(previewFrame)

    // ---- 5. Water (Ocean + Rivers + Optional Prepass) ----
    const waterOpts = options.water ?? {}
    if (enabled.water && world) {
      if (waterOpts.prepass && isWebGPU) {
        waterPrepass = new WaterPrepass({ camera, resolutionScale: 0.5 })
      }
      if (waterOpts.ocean !== false) {
        ocean = await Ocean.create({
          camera,
          scene,
          renderer,
          world,
          terrain,
          origin,
          sun,
          prepass: waterPrepass,
          environment: scene.environment ?? null,
          skyColor: '#8ab7de',
          horizonColor: '#d8e6f2',
          scatterColor: '#0b3247'
        })
        checkAborted()
      }
      if (waterOpts.rivers !== false) {
        report(0.62, 'Generating river network…')
        await yieldToMain()
        checkAborted()
        rivers = await Rivers.create({
          camera,
          scene,
          renderer,
          world,
          origin,
          sun,
          prepass: waterPrepass,
          environment: scene.environment ?? null,
          resolution: 48,
          maxDistance: waterOpts.riverMaxDistance ?? 1800,
          buildBudget: 3,
          pool: worldWorkers(),
          onProgress: (f, d) => report(0.62 + f * 0.1, d)
        })
        checkAborted()
      }
    }

    syncWaterClearMasks()
    const isExcluded = createExclusionPredicate({
      clearCenter,
      clearRadius,
      exclude: options.exclude,
      cameraPos: camera.position.toArray(),
      cameraClearance: 12
    })

    report(0.72, 'Growing vegetation & trees…')
    await compileStage()

    // ---- 6. Trees & Scatter ----
    if (enabled.trees && enabled.scatter && world) {
      const activeWorld = world
      const treesOpts = options.trees ?? {}
      const speciesList = treesOpts.species ?? DEFAULT_BG_SPECIES
      const bestSpecies: Record<string, number> = {}
      for (const b of activeWorld.options.biomes) {
        for (const entry of b.scatter) {
          bestSpecies[entry.species] = Math.max(bestSpecies[entry.species] ?? 0, entry.probability)
        }
      }
      const maxDistance = treesOpts.maxDistance ?? 360
      // Cover tiles build on the worker pool while the layers are made; the first scatter tiles read them. The lattice
      // also loads the world's land-use areas there, which `clears` reads.
      const coverReader = createCoverReader(activeWorld, worldWorkers())
      cover = coverReader
      const coverReady = coverReader.follow(camera.position.x, camera.position.z, maxDistance)
      const canopy = createCanopyDensity(
        activeWorld,
        speciesList.map((s) => s.name).filter((n) => !TALL_TREE_REGEX.test(n) && !AQUATIC.has(n)),
        coverReader.at
      )
      const vegSample = createSample(8)
      let lastVegX = NaN
      let lastVegZ = NaN
      const sampleVegAt = (x: number, z: number) => {
        if (x !== lastVegX || z !== lastVegZ) {
          lastVegX = x
          lastVegZ = z
          activeWorld.sample(x, z, vegSample)
        }
        return vegSample
      }
      const vegLandUse = landUse
      const density = (name: string, x: number, z: number): number => {
        const isTall = !TALL_TREE_REGEX.test(name)
        if (isExcluded(x, z, isTall) || vegLandUse?.clears(x, z, isTall)) return 0
        sampleVegAt(x, z)
        const isAquatic = AQUATIC.has(name)
        if (!isAquatic) {
          if (!Number.isNaN(vegSample.waterLevel) && vegSample.elevation <= vegSample.waterLevel + 0.35) return 0
          const localSea = sphere
            ? activeWorld.options.seaLevel - globeDrop(x, z, radius)
            : activeWorld.options.seaLevel
          if (vegSample.elevation < localSea + 0.6) return 0
        }
        if (canopy.trees.has(name)) return canopy.density(name, x, z, vegSample)
        let d = 0
        for (let k = 0; k < vegSample.count; k++) {
          const entry = activeWorld.options.biomes[vegSample.biomes[k]]?.scatter.find((item) => item.species === name)
          if (entry) d += vegSample.weights[k] * entry.probability
        }
        if (d > 0) return Math.min(1, d / (bestSpecies[name] || 1))
        // Fallback only for caller-supplied species absent from the world's biome scatter tables.
        if (!(name in bestSpecies)) {
          const topBiome = activeWorld.options.biomes[vegSample.biomes[0]]
          if (topBiome && topBiome.scatter.length > 0) return isTall ? 0.14 : 0.22
        }
        return 0
      }
      const numSeed = typeof options.seed === 'number' ? Math.max(1, Math.round(options.seed)) : 11
      scatterLayers = await createVegetationLayers({
        species: speciesList,
        variants: treesOpts.variants ?? 1,
        seed: numSeed,
        castShadow: treesOpts.castShadow ?? true,
        density,
        weather: weatherUniforms ?? undefined,
        onProgress: (done, total, d) => report(0.72 + (total > 0 ? done / total : 1) * 0.09, d)
      })
      checkAborted()
      await coverReady
      checkAborted()
      scatter = await Scatter.createAsync({
        camera,
        scene,
        terrain: world.height,
        layers: scatterLayers,
        seed: numSeed,
        maxDistance,
        buildBudget: treesOpts.buildBudget ?? 3,
        warmupMs: 900,
        onProgress: (f, d) => report(0.81 + f * 0.05, d)
      })
      exposeScatterForDebug(scatter)
      checkAborted()
      // Impostors are baked after the first frame so they don't add to load time (common 103/105).
      if (treesOpts.impostors ?? new URLSearchParams(search).get('impostors') !== '0') {
        const bakeLayers = scatterLayers
        const bakeScatter = scatter
        afterFirstFrame(async () => {
          if (previewStopped) return
          if ((await bakeVegetationImpostors(bakeLayers, activeRenderer, () => previewStopped)) && !previewStopped)
            bakeScatter.set({ layers: bakeLayers })
        })
      }
    }
    report(0.86, 'Growing ground grass…')
    await compileStage()

    // ---- 7. Background Grass ----
    if (enabled.grass && world) {
      const activeWorld = world
      const grassOpts = options.grass ?? {}
      const cleanedGrassOpts = Object.fromEntries(
        Object.entries(grassOpts).filter(([, v]) => v !== undefined)
      ) as DemoGrassOptions
      const basePreset: PresetName = grassOpts.preset ?? 'groundCover'
      const grassSample = createSample(8)
      let lastGrassX = NaN
      let lastGrassZ = NaN
      const sampleGrassAt = (x: number, z: number) => {
        if (x !== lastGrassX || z !== lastGrassZ) {
          lastGrassX = x
          lastGrassZ = z
          activeWorld.sample(x, z, grassSample)
        }
        return grassSample
      }
      const biomeTints = buildBiomeGrassTints(activeWorld, basePreset)
      const grassRgb: [number, number, number] = [1, 1, 1]

      activeWorld.sample(clearCenter[0], clearCenter[1], grassSample)
      const lapse = Math.max(1, activeWorld.options.climate.lapseRate)
      const stageSeaTemp =
        grassSample.temperature + (Math.max(0, grassSample.elevation - activeWorld.options.seaLevel) * lapse) / 1000
      const snowlineAlt =
        activeWorld.options.seaLevel +
        Math.max(
          120,
          ((stageSeaTemp +
            activeWorld.options.climate.temperatureRange * 0.5 -
            activeWorld.options.ground.snowTemperature) /
            lapse) *
            1000
        )
      const treelineAlt = activeWorld.options.seaLevel + Math.max(220, activeWorld.options.rules.alpineMinHeight + 120)
      const minAltitude = grassOpts.minAltitude ?? activeWorld.options.seaLevel + 0.4
      const maxAltitude = grassOpts.maxAltitude ?? Math.min(snowlineAlt, treelineAlt)

      const grassTerrain = (x: number, z: number): number => {
        if (isExcluded(x, z, false)) return NaN
        const s = sampleGrassAt(x, z)
        if (!Number.isNaN(s.waterLevel) && s.elevation <= s.waterLevel + 0.38) return NaN
        const localSea = sphere ? activeWorld.options.seaLevel - globeDrop(x, z, radius) : activeWorld.options.seaLevel
        // The altitude band is height over the sphere: on the globe local y (what Grass would compare) is below sea
        // level everywhere past ~1.5 km from the origin, and Grass's own band culled all grass there (common 140).
        const altitude = s.elevation - localSea + activeWorld.options.seaLevel
        if (altitude < minAltitude || altitude > maxAltitude) return NaN
        if (s.temperature < activeWorld.options.ground.snowTemperature) return NaN
        let cov = 0
        for (let k = 0; k < s.count; k++) {
          const b = activeWorld.options.biomes[s.biomes[k]]
          if (b?.grass.preset) cov += s.weights[k] * b.grass.coverage
        }
        if (cov <= 0.02) return NaN
        return s.elevation
      }

      const grassDensity = (x: number, z: number): number => {
        if (isExcluded(x, z, false)) return 0
        const s = sampleGrassAt(x, z)
        const localSea = sphere ? activeWorld.options.seaLevel - globeDrop(x, z, radius) : activeWorld.options.seaLevel
        if (s.elevation <= localSea + 0.4) return 0
        if (!Number.isNaN(s.waterLevel) && s.elevation <= s.waterLevel + 0.38) return 0
        let cov = 0
        for (let k = 0; k < s.count; k++) {
          const b = activeWorld.options.biomes[s.biomes[k]]
          if (b?.grass.preset) cov += s.weights[k] * b.grass.coverage
        }
        if (cov <= 0.02) return 0
        const seaFade = smoothRange(localSea + 0.4, localSea + 1.15, s.elevation)
        const waterFade = Number.isNaN(s.waterLevel)
          ? 1
          : smoothRange(s.waterLevel + 0.38, s.waterLevel + 1.0, s.elevation)
        const snowTemp = activeWorld.options.ground.snowTemperature
        const snowFade = smoothRange(snowTemp, snowTemp + 3.0, s.temperature)
        const clearFade =
          clearRadius > 0
            ? smoothRange(clearRadius, clearRadius + 5, Math.hypot(x - clearCenter[0], z - clearCenter[1]))
            : 1
        return Math.min(1, cov * seaFade * waterFade * snowFade * clearFade)
      }

      const grassColor = (x: number, z: number): [number, number, number] => {
        const s = sampleGrassAt(x, z)
        let r = 0,
          g = 0,
          b = 0,
          wSum = 0
        for (let k = 0; k < s.count; k++) {
          const idx = s.biomes[k]
          const w = s.weights[k]
          if (!activeWorld.options.biomes[idx]?.grass.preset) continue
          r += biomeTints[idx * 3] * w
          g += biomeTints[idx * 3 + 1] * w
          b += biomeTints[idx * 3 + 2] * w
          wSum += w
        }
        if (wSum <= 1e-4) {
          grassRgb[0] = 1
          grassRgb[1] = 1
          grassRgb[2] = 1
        } else {
          grassRgb[0] = r / wSum
          grassRgb[1] = g / wSum
          grassRgb[2] = b / wSum
        }
        return grassRgb
      }

      grass = await Grass.create({
        camera,
        scene,
        renderer,
        terrain: grassTerrain,
        sun,
        preset: basePreset,
        detail: grassOpts.detail ?? 'ambient',
        tileSize: grassOpts.tileSize ?? 25,
        maxDistance: grassOpts.maxDistance ?? 110,
        maxBladeHeight: grassOpts.maxBladeHeight ?? 0.24,
        cameraClearance: grassOpts.cameraClearance ?? 2.0,
        maxSlope: grassOpts.maxSlope ?? 0.85,
        density: grassOpts.density ?? grassDensity,
        sampleColor: grassOpts.sampleColor ?? grassColor,
        buildBudget: grassOpts.buildBudget ?? 3,
        ...cleanedGrassOpts,
        // `grassTerrain` applies the altitude band over the sphere; Grass's own would compare local y.
        minAltitude: -Infinity,
        maxAltitude: Infinity,
        onProgress: (f, d) => report(0.86 + f * 0.09, d)
      })
      checkAborted()
    }
    report(0.95, 'Placing horizon details…')
    await compileStage()

    // ---- 8. Settlement network: roads, tracks, rail, and pylons along power lines ----
    // Draped on the terrain, so pages without it (their own ground) go without.
    if (enabled.city && enabled.terrain && world) {
      const netOpts = options.props ?? {}
      network = new NetworkTiles({
        world,
        camera,
        pool: worldWorkers(),
        population,
        draw: { clear: clearRadius > 0 ? [clearCenter[0], clearCenter[1], clearRadius + 12] : null, ...netOpts.draw },
        pylonDistance: netOpts.pylonDistance,
        props: {
          states: weatherState,
          night: currentNight,
          cables: { thickness: 0.085, segments: 24, color: '#242628' },
          look: weatherLook ?? undefined
        },
        scene
      })
      props = network.pylons
      ;(globalThis as { __DEMO_NETWORK__?: NetworkTiles }).__DEMO_NETWORK__ = network // for captures
      farmland = new FarmlandTiles({ world, camera, pool: worldWorkers(), scene })
      ;(globalThis as { __DEMO_FARMLAND__?: FarmlandTiles }).__DEMO_FARMLAND__ = farmland // for captures
    }
    await yieldToMain()
    checkAborted()

    // ---- 9. Contextual Overhead Vehicles ----
    if (enabled.vehicles) {
      const vehOpts = options.vehicles ?? {}
      const [vcx, vcz] = vehOpts.center ?? clearCenter
      const vRad = vehOpts.radius ?? Math.max(480, clearRadius + 300)
      const vAlt = (world ? Math.max(0, world.height(vcx, vcz)) : 0) + (vehOpts.altitude ?? 220)
      const vSpeed = vehOpts.speed ?? 48
      vehicles = new Fleet(
        {
          seed: options.seed ?? 11,
          wakes: false,
          lights: currentNight,
          states: weatherState,
          groups: [
            {
              type: vehOpts.type ?? 'airplane',
              count: 1,
              speed: [vSpeed, vSpeed + 4],
              route: {
                kind: 'path',
                points: circlePoints([vcx, vAlt, vcz], vRad, 16),
                closed: true,
                smooth: 4
              }
            }
          ]
        },
        { look: weatherLook ?? undefined }
      )
      scene.add(vehicles.object)
    }
    await compileStage()
    // The page starts its own loop once this resolves; until then the canvas keeps the last preview frame.
    if (ownedRenderer) activeRenderer.setAnimationLoop(null)
  } catch (err) {
    cleanupPartial()
    if (!(err instanceof DOMException && err.name === 'AbortError')) {
      loader?.fail(err)
    }
    throw err
  }

  worldTask?.done('World ready')
  options.onProgress?.(1, 'World ready')
  await yieldToPaint()

  // ---- Synchronization Helpers ----

  function placeSun(target: THREE.Vector3) {
    if (!sun) return
    const cam = sun.shadow.camera
    const texel = (cam.right - cam.left) / sun.shadow.mapSize.x
    const upRef = Math.abs(sunDir.y) > 0.99 ? altUp : worldUp
    camX.crossVectors(upRef, sunDir).normalize()
    camYVec.crossVectors(sunDir, camX)
    const tx = Math.round(target.dot(camX) / texel) * texel
    const ty = Math.round(target.dot(camYVec) / texel) * texel
    const tz = target.dot(sunDir)
    sun.target.position.set(0, 0, 0).addScaledVector(camX, tx).addScaledVector(camYVec, ty).addScaledVector(sunDir, tz)
    sun.position.copy(sun.target.position).addScaledVector(sunDir, shadowDistance)
    sun.target.updateMatrixWorld()
    sun.updateMatrixWorld()
  }

  function applyEffectiveSun(elevationDeg: number, azimuthDeg: number) {
    if (sky) {
      const d = sphere
        ? setGlobeSkySun(sky, elevationDeg, azimuthDeg)
        : setSkySunAngles(sky, elevationDeg, azimuthDeg, skySunLon)
      sunDir.copy(d)
    } else {
      const phi = THREE.MathUtils.degToRad(90 - elevationDeg)
      const theta = THREE.MathUtils.degToRad(azimuthDeg)
      sunDir.setFromSphericalCoords(1, phi, theta).normalize()
    }
    uSunDir.value.copy(sunDir)
    if (sceneFog) {
      const low = 1 - THREE.MathUtils.smoothstep(sunDir.y, 0.02, 0.35)
      sceneFog.color.setRGB(0.45 + 0.25 * low, 0.62 - 0.05 * low, 0.86 - 0.32 * low)
    }
    if (terrain && world && sphere) syncGlobeTerrain(terrain, world, sunDir)
    if (sun) placeSun(shadowFocus(camera, sun.shadow.camera, sunFocus))
    grass?.set({ sun: sky?.sun ?? sun })
    setTreeEnvironment({ sun: sky?.sun ?? sun })
  }

  function setSun(elevationDeg: number, azimuthDeg: number) {
    baseElevation = elevationDeg
    baseAzimuth = azimuthDeg
    const effElev = currentNight > 0.01 ? THREE.MathUtils.lerp(baseElevation, -14, currentNight) : baseElevation
    applyEffectiveSun(effElev, baseAzimuth)
  }

  function setNight(night: number) {
    currentNight = Math.max(0, Math.min(1, night))
    const effElev = currentNight > 0.01 ? THREE.MathUtils.lerp(baseElevation, -14, currentNight) : baseElevation
    applyEffectiveSun(effElev, baseAzimuth)
    const activeNight = Math.max(currentNight, sky?.night ?? 0)
    props?.set({ night: activeNight })
    vehicles?.set({ lights: activeNight })
  }

  function setShadowExtent(extent: number) {
    const next = Math.max(20, extent)
    if (next === shadowHalf) return
    shadowHalf = next
    if (!sun) return
    Object.assign(sun.shadow.camera, {
      left: -next,
      right: next,
      top: next,
      bottom: -next,
      far: Math.max(600, next * 6)
    })
    sun.shadow.camera.updateProjectionMatrix()
  }

  function setWeather(states: Partial<MaterialStates & { heat?: number }>) {
    Object.assign(weatherState, states)
    if (weatherUniforms) setMaterialStateUniforms(weatherUniforms, weatherState)
    setTreeEnvironment(weatherState)
    props?.set({ states: weatherState })
    vehicles?.set({ states: weatherState })
  }

  function syncLighting(
    sunLight: THREE.DirectionalLight | null = sky?.sun ?? sun,
    sunDirection: THREE.Vector3 | readonly [number, number, number] = sky?.state.sunDirection ?? sunDir
  ) {
    const dirVec = Array.isArray(sunDirection)
      ? sunDir.set(sunDirection[0], sunDirection[1], sunDirection[2]).normalize()
      : sunDir.copy(sunDirection as THREE.Vector3).normalize()
    uSunDir.value.copy(dirVec)
    const dirChanged = !Number.isFinite(lastSyncedSunDir.x) || dirVec.distanceToSquared(lastSyncedSunDir) > 1e-8
    if (dirChanged) {
      lastSyncedSunDir.copy(dirVec)
      if (terrain && world && sphere) syncGlobeTerrain(terrain, world, dirVec)
    }
    if (sunLight && sunLight !== lastSyncedSunObj) {
      lastSyncedSunObj = sunLight
      ocean?.set({ sun: sunLight })
      rivers?.set({ sun: sunLight })
      grass?.set({ sun: sunLight })
      setTreeEnvironment({ sun: sunLight })
    }
    if (lastEnv !== scene.environment) {
      lastEnv = scene.environment ?? null
      ocean?.set({ environment: lastEnv })
      rivers?.set({ environment: lastEnv })
    }
    syncWaterClearMasks()
  }

  setNight(currentNight)

  // Re-sync at least once a second even with a still sun: buildings streamed in after the first frame (city WFC,
  // Blender templates) start at uEmissionGain = 1. ponytail: periodic traverse; mark-dirty on add if it shows in profiles.
  function syncWindowEmissionGain(sunY: number) {
    const now = performance.now()
    if (Math.abs(sunY - lastEmissionSunY) < 0.002 && now - lastEmissionSync < 1000) return
    lastEmissionSunY = sunY
    lastEmissionSync = now
    const t = Math.max(0, Math.min(1, (-sunY + 0.22) / 0.3))
    const smooth = t * t * (3 - 2 * t)
    const gain = 0.06 + 0.94 * smooth
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      for (const mat of mats) {
        const uGain = mat?.userData?.uEmissionGain as { value?: number } | undefined
        if (uGain && typeof uGain.value === 'number' && Math.abs(uGain.value - gain) > 0.002) {
          uGain.value = gain
        }
      }
    })
  }

  // Shadows centre on the camera (the sky's default), never the orbit target: common 105.
  function follow(_target?: THREE.Vector3, dt = 0) {
    // Cover tiles (and the land-use areas the trees' clearing mask reads) follow the camera on the pool.
    if (scatter) void cover?.follow(camera.position.x, camera.position.z, scatter.settings.maxDistance)
    if (sphere && camera instanceof THREE.PerspectiveCamera) {
      const groundElevation = world ? world.height(camera.position.x, camera.position.z) : undefined
      updateGlobeClipPlanes(camera, planetCenter, radius, baseMinNear, undefined, groundElevation)
    }
    if (sky) {
      sky.update(dt)
      sunDir.set(...sky.state.sunDirection).normalize()
      uSunDir.value.copy(sunDir)
    }
    if (
      terrain &&
      world &&
      sphere &&
      (!Number.isFinite(lastSyncedSunDir.x) || sunDir.distanceToSquared(lastSyncedSunDir) > 1e-8)
    ) {
      lastSyncedSunDir.copy(sunDir)
      syncGlobeTerrain(terrain, world, sunDir)
    }
    if (sun) placeSun(shadowFocus(camera, sun.shadow.camera, sunFocus))

    if (sky?.lighting) {
      const fc = sky.lighting.fogColor
      for (const w of [ocean?.uniforms, rivers?.uniforms]) {
        if (!w) continue
        w.horizonColor.value.setRGB(fc[0], fc[1], fc[2])
        w.skyColor.value.setRGB(fc[0] * 0.55, fc[1] * 0.72, Math.min(1, fc[2] * 1.15))
      }
    }
    if (lastEnv !== scene.environment) {
      lastEnv = scene.environment ?? null
      ocean?.set({ environment: lastEnv })
      rivers?.set({ environment: lastEnv })
    }
    syncWaterClearMasks()
    const activeNight = Math.max(currentNight, sky?.night ?? 0)
    if (Math.abs(activeNight - lastFollowNight) > 0.002) {
      lastFollowNight = activeNight
      props?.set({ night: activeNight })
      vehicles?.set({ lights: activeNight })
    }
    const activeSun = sky?.sun ?? sun
    if (activeSun && activeSun !== lastSyncedSunObj) {
      lastSyncedSunObj = activeSun
      setTreeEnvironment({ sun: activeSun })
    }
    syncWindowEmissionGain(sunDir.y)
  }

  function update(dt = 0.016, target?: THREE.Vector3, updateOpts?: { updatePrepass?: boolean }) {
    if (ownedControls && controls) {
      controls.update()
      // Far out, orbit the planet centre rather than a spot on the ground (see globe-pivot.ts).
      if (sphere) globePivot(controls.target, camera.position, planetCenter, radius)
    }
    if (options.groundClearance !== undefined && world) {
      keepAboveGround(camera, height, options.groundClearance)
    }
    follow(target, dt)
    vehicles?.update(dt)
    if (updateOpts?.updatePrepass && waterPrepass) {
      waterPrepass.update(activeRenderer, scene)
    }
  }

  const autoDismiss = autoDone && loader ? createShaderWarmupDismiss(loader, activeRenderer, 4) : null
  const allowAdaptiveDpr = ownedRenderer && !search.includes('shot=')
  let dprFrames = 0
  let dprLastTs = 0
  let dprEmaMs = 16
  let dprSlowStreak = 0
  let dprLastStepTs = 0
  function render() {
    if (allowAdaptiveDpr && !(loader && loader.visible)) {
      const now = performance.now()
      if (dprLastTs > 0) {
        const dtMs = Math.min(200, now - dprLastTs)
        dprEmaMs = dprEmaMs * 0.85 + dtMs * 0.15
        dprFrames++
        if (dprFrames > 20 && now - dprLastStepTs > 1200) {
          if (dprEmaMs > 31) dprSlowStreak++
          else dprSlowStreak = 0
          if (dprSlowStreak >= 15) {
            const curDpr = activeRenderer.getPixelRatio()
            if (curDpr > 0.71) {
              const nextDpr = Math.max(0.7, Math.round(curDpr * 0.85 * 100) / 100)
              activeRenderer.setPixelRatio(nextDpr)
              activeRenderer.setSize(innerWidth, innerHeight, false)
            }
            dprSlowStreak = 0
            dprLastStepTs = now
          }
        }
      }
      dprLastTs = now
    } else if (allowAdaptiveDpr) {
      dprLastTs = 0
    }
    autoDismiss?.beforeRender()
    if (waterPrepass) waterPrepass.update(activeRenderer, scene)
    if (pipeline) pipeline.render()
    else activeRenderer.render(scene, camera)
    autoDismiss?.afterRender()
  }

  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    cleanupPartial()
  }

  installDemoShot({
    camera,
    controls,
    scene,
    renderer: activeRenderer,
    follow,
    setSun,
    setNight,
    setWeather,
    // For captures (creek and river stats, canopy uploads).
    extras: {
      world,
      rivers,
      get terrain() {
        return terrain
      }
    }
  })

  return {
    enabled,
    renderer: activeRenderer,
    scene,
    camera,
    controls,
    planet: sphere ? { center: planetCenter, radius } : null,
    isWebGPU,
    world,
    terrain,
    sky,
    sun,
    weather,
    weatherUniforms,
    weatherLook,
    ocean,
    rivers,
    waterPrepass,
    scatter,
    scatterLayers,
    grass,
    props,
    network,
    vehicles,
    pipeline,
    bloomPass,
    height,
    setSun,
    setNight,
    setShadowExtent,
    setWeather,
    syncLighting,
    follow,
    update,
    render,
    dispose
  }
}
