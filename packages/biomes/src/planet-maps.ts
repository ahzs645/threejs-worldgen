import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace
} from 'three/webgpu'
import { GROUND_MATERIALS } from './biomes.ts'
import { meanCoverAt } from './cover.ts'
import { clamp, fbm, lerp, seedOf, smoothstep } from './noise.ts'
import { createSample, hexToRgb, type World } from './world.ts'
import { defaultWorkerCount, jobKind, WorldWorkers } from './world-workers.ts'

/**
 * Version of the {@link bakePlanetMaps} output. Bump it whenever the baked bytes change, so caches keyed on it
 * (the demos' IndexedDB cache) miss; `planet-maps.test.ts` pins a fingerprint of the output to this number.
 * 2: albedo alpha holds canopy cover, and the RGB is the ground under it.
 */
export const PLANET_BAKE_VERSION = 2

/** Options for {@link bakePlanetMaps}. */
export interface PlanetMapOptions {
  /** Equirectangular texture width in pixels (default 1024). */
  width?: number
  /** Equirectangular texture height in pixels (default 512). */
  height?: number
}

/** Baked equirectangular maps for a spherical planet. */
export interface PlanetMapData {
  /** Texture width in pixels. */
  width: number
  /** Texture height in pixels. */
  height: number
  /**
   * Albedo bytes (`RGBA`, `flipY = false`: row 0 = south pole, col 0 = antimeridian `lon = −180°`): sRGB ground
   * colour under the trees, and in `A` (linear) the mean canopy cover over the texel (`meanCoverAt`; 0 at sea).
   */
  albedo: Uint8ClampedArray<ArrayBuffer>
  /**
   * Linear PBR surface mask bytes (`RGBA`, `flipY = false`):
   * - `R`: liquid water specular mask (`1` = open ocean, `0` = land / ice)
   * - `G`: perceptual roughness (`~0.16` ocean, `~0.46` sea ice, `~0.58` snow, `~0.88` land)
   * - `B`: normalised elevation (`0.5` = sea level)
   * - `A`: snow and sea-ice mask (`0..1`)
   */
  surfaceMask: Uint8ClampedArray<ArrayBuffer>
}

/** GPU textures wrapped from {@link PlanetMapData}. */
export interface PlanetTextures {
  /** Equirectangular day/albedo texture (`SRGBColorSpace`). */
  albedoMap: DataTexture
  /** Equirectangular specular/roughness/elevation/snow mask (`NoColorSpace`). */
  surfaceMaskMap: DataTexture
}

const DEEP_OCEAN = hexToRgb('#020a18')
const MID_OCEAN = hexToRgb('#072042')
const SLOPE_OCEAN = hexToRgb('#0e4068')
const SHELF_OCEAN = hexToRgb('#1b7785')
const TROPICAL_REEF = hexToRgb('#30a59f')
const SEA_ICE_COLOR = hexToRgb('#dfeaf4')
const SEA_ICE_CRACK = hexToRgb('#19334d')
const ARID_DUNE = hexToRgb('#c6a472')
const ARID_OCHRE = hexToRgb('#a6784d')
const ROCK_HEX = hexToRgb('#645e57')
const SNOW_HEX = hexToRgb('#edf3f8')

/**
 * Bakes high-detail equirectangular day-albedo and PBR specular/roughness/snow maps from a {@link World}.
 * Matches the spherical convention of `LocalFrame` and `night-lights` (`x = cos(lat)*sin(lon)`,
 * `y = sin(lat)`, `z = cos(lat)*cos(lon)` with `flipY = false`).
 */
interface PlanetBakeContext {
  readonly world: World
  readonly width: number
  readonly height: number
  readonly albedo: Uint8ClampedArray<ArrayBuffer>
  readonly surfaceMask: Uint8ClampedArray<ArrayBuffer>
  readonly R: number
  readonly sea: number
  readonly seed: number
  readonly shelfDepth: number
  readonly slopeDepth: number
  readonly abyssDepth: number
  readonly elevationRange: number
  readonly elev: Float32Array
  readonly temp: Float32Array
  readonly moist: Float32Array
  readonly river: Float32Array
  /** Mean canopy cover over the texel (`meanCoverAt`). */
  readonly cover: Float32Array
  readonly baseR: Float32Array
  readonly baseG: Float32Array
  readonly baseB: Float32Array
  readonly sample: ReturnType<typeof createSample>
  readonly weights: Float32Array
  readonly groundRgb: Float32Array
  readonly rockRgb: readonly number[]
  readonly snowRgb: readonly number[]
  readonly lonStepRad: number
  readonly dyMeters: number
  /** First output row (`albedo`/`surfaceMask` row 0). */
  readonly out0: number
  /** First sampled row (`elev`…`baseB` row 0): one row above `out0` for the slope stencil. */
  readonly sample0: number
}

const planetSize = (options: PlanetMapOptions) => ({
  width: Math.max(16, Math.round(options.width ?? 1024)),
  height: Math.max(8, Math.round(options.height ?? 512))
})

/** Context for output rows `[jStart, jEnd)`; it samples one extra row on each side for the slope stencil. */
function createPlanetBakeContext(
  world: World,
  options: PlanetMapOptions,
  jStart = 0,
  jEnd = Number.POSITIVE_INFINITY
): PlanetBakeContext {
  const { width, height } = planetSize(options)
  const out0 = Math.max(0, jStart)
  const out1 = Math.min(height, jEnd)
  const sample0 = Math.max(0, out0 - 1)
  const sample1 = Math.min(height, out1 + 1)
  const count = width * (sample1 - sample0)
  const albedo = new Uint8ClampedArray(width * (out1 - out0) * 4)
  const surfaceMask = new Uint8ClampedArray(width * (out1 - out0) * 4)

  const o = world.options
  const R = Math.max(100, o.radius)
  const sea = o.seaLevel
  const seed = seedOf(o.seed)
  const s = R / 60_000
  const shelfDepth = Math.max(12, 62 * s)
  const slopeDepth = Math.max(55, 320 * s)
  const abyssDepth = Math.max(220, 1500 * s)
  const elevationRange = Math.max(400, o.mountains.height + 800 * s)

  const sample = createSample()
  const weights = new Float32Array(GROUND_MATERIALS.length)
  const groundRgb = new Float32Array(3)
  const rockRgb = hexToRgb(o.ground.colors.rock || '#645e57')
  const snowRgb = hexToRgb(o.ground.colors.snow || '#edf3f8')

  const lonStepRad = (2 * Math.PI) / width
  const latStepRad = Math.PI / height
  const dyMeters = latStepRad * R

  return {
    world,
    width,
    height,
    albedo,
    surfaceMask,
    R,
    sea,
    seed,
    shelfDepth,
    slopeDepth,
    abyssDepth,
    elevationRange,
    elev: new Float32Array(count),
    temp: new Float32Array(count),
    moist: new Float32Array(count),
    river: new Float32Array(count),
    cover: new Float32Array(count),
    baseR: new Float32Array(count),
    baseG: new Float32Array(count),
    baseB: new Float32Array(count),
    sample,
    weights,
    groundRgb,
    rockRgb,
    snowRgb,
    lonStepRad,
    dyMeters,
    out0,
    sample0
  }
}

function bakePlanetSampleRows(ctx: PlanetBakeContext, jStart: number, jEnd: number): void {
  const {
    world,
    width,
    height,
    R,
    sample,
    weights,
    groundRgb,
    lonStepRad,
    elev,
    temp,
    moist,
    river,
    cover,
    baseR,
    baseG,
    baseB,
    dyMeters,
    sample0
  } = ctx
  for (let j = jStart; j < jEnd; j++) {
    const lat = ((j + 0.5) / height - 0.5) * Math.PI
    const sinLat = Math.sin(lat)
    const cosLat = Math.cos(lat)
    const minWavelength = Math.min(20, Math.max(2, lonStepRad * R * Math.max(0.25, cosLat) * 0.25))
    for (let i = 0; i < width; i++) {
      const lon = ((i + 0.5) / width - 0.5) * 2 * Math.PI
      const nx = cosLat * Math.sin(lon)
      const ny = sinLat
      const nz = cosLat * Math.cos(lon)
      const idx = (j - sample0) * width + i

      world.sampleAt(nx * R, ny * R, nz * R, sample, minWavelength)
      elev[idx] = sample.elevation
      temp[idx] = sample.temperature
      moist[idx] = sample.moisture
      river[idx] = sample.river
      // One footprint for every texel (the row height), so the cover's detail does not band with latitude.
      cover[idx] = meanCoverAt(world, sample, nx * R, ny * R, nz * R, dyMeters)

      // Sample base biome ground mix without `overrides` so `sandBand` never draws artificial
      // shoreline outlines from orbit; slope rock, riverbanks and snow are added in pass 2.
      world.ground(sample, 0, weights, groundRgb, false)
      baseR[idx] = groundRgb[0]
      baseG[idx] = groundRgb[1]
      baseB[idx] = groundRgb[2]
    }
  }
}

function bakePlanetShadeRows(ctx: PlanetBakeContext, jStart: number, jEnd: number): void {
  const {
    world,
    width,
    height,
    albedo,
    surfaceMask,
    R,
    sea,
    seed,
    shelfDepth,
    slopeDepth,
    abyssDepth,
    elevationRange,
    elev,
    temp,
    moist,
    river,
    cover,
    baseR,
    baseG,
    baseB,
    rockRgb,
    snowRgb,
    lonStepRad,
    dyMeters,
    out0,
    sample0
  } = ctx
  const o = world.options

  for (let j = jStart; j < jEnd; j++) {
    const lat = ((j + 0.5) / height - 0.5) * Math.PI
    const sinLat = Math.sin(lat)
    const cosLat = Math.cos(lat)
    const dxMeters = Math.max(1, lonStepRad * R * Math.max(0.18, cosLat))
    const row = (j - sample0) * width
    const rowDown = (Math.max(0, j - 1) - sample0) * width
    const rowUp = (Math.min(height - 1, j + 1) - sample0) * width

    for (let i = 0; i < width; i++) {
      const lon = ((i + 0.5) / width - 0.5) * 2 * Math.PI
      const nx = cosLat * Math.sin(lon)
      const ny = sinLat
      const nz = cosLat * Math.cos(lon)
      const idx = row + i

      const iLeft = (i - 1 + width) % width
      const iRight = (i + 1) % width
      const h = elev[idx]
      const t = temp[idx]
      const m = moist[idx]
      const rv = river[idx]

      const dhdx = (elev[row + iRight] - elev[row + iLeft]) / (2 * dxMeters)
      const dhdy = (elev[rowUp + i] - elev[rowDown + i]) / (2 * dyMeters)
      const rawSlope = Math.hypot(dhdx, dhdy)
      const macroSlope = rawSlope * clamp(dxMeters / 220, 1, 1.7)

      // Macro 3D spherical noise for subtle cloud-free satellite biome richness & sea wind streaks.
      const patch = fbm(seed + 41, nx, ny, nz, { frequency: 14, octaves: 4, lacunarity: 2.1, gain: 0.5 })
      const fine = fbm(seed + 42, nx, ny, nz, { frequency: 48, octaves: 3, lacunarity: 2.2, gain: 0.5 })
      const landFactor = smoothstep(sea - 1.2, sea + 1.2, h)
      const waterFactor = 1 - landFactor

      // --- Ocean bathymetry & polar sea-ice ---
      const depth = Math.max(0, sea - h)
      const wShelf = smoothstep(shelfDepth, 0, depth)
      const wSlope = smoothstep(slopeDepth, shelfDepth * 0.4, depth) * (1 - wShelf)
      const wMid = smoothstep(abyssDepth, slopeDepth * 0.6, depth) * (1 - wShelf - wSlope)
      const ridge = 0.5 + 0.5 * clamp(patch * 2.2, -1, 1)
      const abyssR = lerp(DEEP_OCEAN[0], MID_OCEAN[0], ridge * 0.45)
      const abyssG = lerp(DEEP_OCEAN[1], MID_OCEAN[1], ridge * 0.45)
      const abyssB = lerp(DEEP_OCEAN[2], MID_OCEAN[2], ridge * 0.45)
      const warmShallow = smoothstep(19, 27, t) * wShelf * smoothstep(shelfDepth * 0.7, 0, depth)
      let ocR =
        abyssR +
        (MID_OCEAN[0] - abyssR) * wMid +
        (SLOPE_OCEAN[0] - abyssR) * wSlope +
        (SHELF_OCEAN[0] - abyssR) * wShelf
      let ocG =
        abyssG +
        (MID_OCEAN[1] - abyssG) * wMid +
        (SLOPE_OCEAN[1] - abyssG) * wSlope +
        (SHELF_OCEAN[1] - abyssG) * wShelf
      let ocB =
        abyssB +
        (MID_OCEAN[2] - abyssB) * wMid +
        (SLOPE_OCEAN[2] - abyssB) * wSlope +
        (SHELF_OCEAN[2] - abyssB) * wShelf
      ocR = lerp(ocR, TROPICAL_REEF[0], warmShallow * 0.85)
      ocG = lerp(ocG, TROPICAL_REEF[1], warmShallow * 0.85)
      ocB = lerp(ocB, TROPICAL_REEF[2], warmShallow * 0.85)

      // Sea ice breaks at marginal polar temperatures along pack-ice leads without marginal speckles.
      const iceTemp = o.rules.glacierTemperature + 4
      const iceMargin = smoothstep(iceTemp + 3.0, iceTemp - 4.5, t + patch * 4.2)
      const packField = 0.52 + patch * 0.36 + fine * 0.14 - (1 - iceMargin) * 0.48
      const crack = smoothstep(0.26, 0.44, packField)
      const seaIce = iceMargin * crack
      const iceCrackMask = iceMargin * smoothstep(0.15, 0.35, iceMargin) * (1 - crack) * 0.55
      ocR = lerp(ocR, SEA_ICE_CRACK[0], iceCrackMask)
      ocG = lerp(ocG, SEA_ICE_CRACK[1], iceCrackMask)
      ocB = lerp(ocB, SEA_ICE_CRACK[2], iceCrackMask)
      ocR = lerp(ocR, SEA_ICE_COLOR[0], seaIce)
      ocG = lerp(ocG, SEA_ICE_COLOR[1], seaIce)
      ocB = lerp(ocB, SEA_ICE_COLOR[2], seaIce)

      // --- Land satellite albedo & micro-relief ---
      let lr = baseR[idx]
      let lg = baseG[idx]
      let lb = baseB[idx]

      // Arid subtropical dune fields. Forest is not in the RGB: alpha holds its cover, and the terrain material lays
      // its canopy colour over this ground (as it does near the camera), so the two match from orbit to the ground.
      const desertBelt = smoothstep(0.34, 0.14, m) * smoothstep(6, 22, t)
      const duneTone = clamp(0.5 + fine * 1.9, 0, 1)
      lr = lerp(lr, lerp(ARID_DUNE[0], ARID_OCHRE[0], duneTone), desertBelt * 0.52)
      lg = lerp(lg, lerp(ARID_DUNE[1], ARID_OCHRE[1], duneTone), desertBelt * 0.52)
      lb = lerp(lb, lerp(ARID_DUNE[2], ARID_OCHRE[2], duneTone), desertBelt * 0.52)

      // Riparian greening along valleys & rivers, subtle organic biome mottling.
      const tonal = 1 + clamp(patch * 0.14 + fine * 0.12, -0.2, 0.2)
      lr = clamp(lr * tonal, 0, 1)
      lg = clamp(lg * tonal, 0, 1)
      lb = clamp(lb * tonal, 0, 1)

      const rockWeight = smoothstep(o.ground.rockSlope * 0.95, o.ground.rockSlope * 1.45, macroSlope + patch * 0.16)
      const snowWeight =
        smoothstep(o.ground.snowTemperature + 1.5, o.ground.snowTemperature - 2.5, t + patch * 2.8) *
        (1 - smoothstep(1.3, 2.2, macroSlope))

      lr = lerp(lr, rockRgb[0] ?? ROCK_HEX[0], rockWeight)
      lg = lerp(lg, rockRgb[1] ?? ROCK_HEX[1], rockWeight)
      lb = lerp(lb, rockRgb[2] ?? ROCK_HEX[2], rockWeight)

      lr = lerp(lr, snowRgb[0] ?? SNOW_HEX[0], snowWeight)
      lg = lerp(lg, snowRgb[1] ?? SNOW_HEX[1], snowWeight)
      lb = lerp(lb, snowRgb[2] ?? SNOW_HEX[2], snowWeight)

      // River water glint tint inside wide floodplain channels.
      const riverWater = clamp(rv * 0.8, 0, 1)
      lr = lerp(lr, SLOPE_OCEAN[0], riverWater * 0.28)
      lg = lerp(lg, SLOPE_OCEAN[1], riverWater * 0.28)
      lb = lerp(lb, SLOPE_OCEAN[2], riverWater * 0.28)

      // Crisp orbital ridge shading (only slightly modulates albedo; 3D normals carry main light).
      const shade = clamp(0.95 + (-dhdx * 0.52 - dhdy * 0.42) * 0.42, 0.68, 1.18)
      lr = clamp(lr * shade, 0, 1)
      lg = clamp(lg * shade, 0, 1)
      lb = clamp(lb * shade, 0, 1)

      const outR = lerp(ocR, lr, landFactor)
      const outG = lerp(ocG, lg, landFactor)
      const outB = lerp(ocB, lb, landFactor)

      const p = ((j - out0) * width + i) * 4
      albedo[p] = clamp(Math.round(outR * 255), 0, 255)
      albedo[p + 1] = clamp(Math.round(outG * 255), 0, 255)
      albedo[p + 2] = clamp(Math.round(outB * 255), 0, 255)
      // Canopy cover; none on the bake's own rock (its stand-in for the cliffs that clear forest on the ground).
      albedo[p + 3] = clamp(Math.round(cover[idx] * landFactor * (1 - rockWeight) * 255), 0, 255)

      // PBR Surface Mask: R=water specular mask, G=roughness, B=elevNorm, A=snow/ice.
      const liquidWater = clamp(waterFactor * (1 - seaIce) + landFactor * riverWater * 0.75, 0, 1)
      const oceanRough = clamp(0.16 + patch * 0.08 + fine * 0.04, 0.1, 0.25)
      const iceRough = 0.46
      const landRough = lerp(clamp(0.91 - m * 0.08, 0.78, 0.95), 0.58, snowWeight)
      const roughOceanOrIce = lerp(oceanRough, iceRough, seaIce)
      const rough = lerp(roughOceanOrIce, lerp(landRough, oceanRough, riverWater * 0.7), landFactor)
      const elevNorm = clamp(0.5 + (h - sea) / (2 * elevationRange), 0, 1)
      const snowIceMask = clamp(Math.max(waterFactor * seaIce, landFactor * snowWeight), 0, 1)

      surfaceMask[p] = clamp(Math.round(liquidWater * 255), 0, 255)
      surfaceMask[p + 1] = clamp(Math.round(rough * 255), 0, 255)
      surfaceMask[p + 2] = clamp(Math.round(elevNorm * 255), 0, 255)
      surfaceMask[p + 3] = clamp(Math.round(snowIceMask * 255), 0, 255)
    }
  }
}

/**
 * Bakes high-detail equirectangular day-albedo and PBR specular/roughness/snow maps from a {@link World}.
 * Matches the spherical convention of `LocalFrame` and `night-lights` (`x = cos(lat)*sin(lon)`,
 * `y = sin(lat)`, `z = cos(lat)*cos(lon)` with `flipY = false`).
 */
export function bakePlanetMaps(world: World, options: PlanetMapOptions = {}): PlanetMapData {
  const ctx = createPlanetBakeContext(world, options)
  bakePlanetSampleRows(ctx, 0, ctx.height)
  bakePlanetShadeRows(ctx, 0, ctx.height)
  return { width: ctx.width, height: ctx.height, albedo: ctx.albedo, surfaceMask: ctx.surfaceMask }
}

/**
 * Bakes only output rows `[jStart, jEnd)` of {@link bakePlanetMaps} (byte-identical to the same rows of the full
 * bake). This is what `threejs-biomes/worker` runs for each band of a worker bake.
 */
export function bakePlanetMapRows(
  world: World,
  options: PlanetMapOptions,
  jStart: number,
  jEnd: number
): Pick<PlanetMapData, 'albedo' | 'surfaceMask'> {
  const ctx = createPlanetBakeContext(world, options, jStart, jEnd)
  const end = Math.min(ctx.height, jEnd)
  bakePlanetSampleRows(ctx, ctx.sample0, Math.min(ctx.height, end + 1))
  bakePlanetShadeRows(ctx, ctx.out0, end)
  return { albedo: ctx.albedo, surfaceMask: ctx.surfaceMask }
}

/** Options for {@link bakePlanetMapsAsync}. */
export interface PlanetMapAsyncOptions extends PlanetMapOptions {
  /** Main-thread time slice before yielding (default `12` ms). Ignored when workers bake. */
  budgetMs?: number
  /** Progress `0..1` with a status line. */
  onProgress?: (fraction: number, detail: string) => void
  /**
   * Bakes row bands on this shared pool instead of the main thread (same bytes). Bands wait behind every other job
   * (terrain first). If a band fails, the bake falls back to the main thread.
   */
  pool?: WorldWorkers
  /**
   * Like `pool`, on a pool of its own that closes when the bake ends. Pass the terrain worker, e.g.
   * `() => new TerrainWorker()` from `threejs-biomes/worker?worker`. Prefer one shared `pool` per page.
   */
  createWorker?: () => Worker
  /** Worker count with `createWorker` (default `hardwareConcurrency - 1`, at most 8). */
  workers?: number
}

/** Request of {@link PLANET_ROWS_JOB}: output rows `[rows[0], rows[1])` of a `width × height` bake. */
export interface PlanetRowsJob {
  options: World['options']
  width: number
  height: number
  rows: [number, number]
}

/** Bakes one row band of the planet maps in a worker ({@link bakePlanetMapRows}). */
export const PLANET_ROWS_JOB = jobKind<PlanetRowsJob, Pick<PlanetMapData, 'albedo' | 'surfaceMask'>>(
  'biomes.planetRows'
)

/** Rows per worker job: small enough to balance and report progress, large enough to amortise messages. */
const WORKER_BAND = 32

let bakes = 0

async function bakePlanetMapsInWorkers(
  world: World,
  pool: WorldWorkers,
  options: PlanetMapAsyncOptions
): Promise<PlanetMapData> {
  const { width, height } = planetSize(options)
  const albedo = new Uint8ClampedArray(width * height * 4)
  const surfaceMask = new Uint8ClampedArray(width * height * 4)
  const bake = `biomes.planetRows#${++bakes}`
  const keys: string[] = []
  let done = 0
  const bands: Promise<void>[] = []
  for (let j = 0; j < height; j += WORKER_BAND) {
    const rows: [number, number] = [j, Math.min(height, j + WORKER_BAND)]
    const key = `${bake}:${j}`
    keys.push(key)
    const band = pool.run(
      PLANET_ROWS_JOB,
      { options: world.options, width, height, rows },
      { key, priority: Number.POSITIVE_INFINITY }
    )
    bands.push(
      band.then((out) => {
        albedo.set(out.albedo, j * width * 4)
        surfaceMask.set(out.surfaceMask, j * width * 4)
        done += rows[1] - rows[0]
        options.onProgress?.(done / height, `Baking planet maps in workers (${Math.round((done / height) * 100)}%)…`)
      })
    )
  }
  try {
    await Promise.all(bands)
  } catch (err) {
    for (const k of keys) pool.cancel(k)
    throw err
  }
  return { width, height, albedo, surfaceMask }
}

async function bakeInOwnPool(
  world: World,
  options: PlanetMapAsyncOptions & { createWorker: () => Worker }
): Promise<PlanetMapData> {
  const bands = Math.ceil(planetSize(options).height / WORKER_BAND)
  const count = Math.max(1, Math.min(bands, options.workers ?? defaultWorkerCount()))
  const pool = new WorldWorkers({ createWorker: options.createWorker, count, jobsPerWorker: 1 })
  try {
    return await bakePlanetMapsInWorkers(world, pool, options)
  } finally {
    pool.dispose()
  }
}

/**
 * Asynchronous variant of {@link bakePlanetMaps} with the same bytes. With `pool` (or `createWorker`) it splits the
 * rows across workers; otherwise it time-slices the main thread, yielding every `budgetMs` (`12 ms`).
 */
export async function bakePlanetMapsAsync(world: World, options: PlanetMapAsyncOptions = {}): Promise<PlanetMapData> {
  if (options.pool?.size || options.createWorker) {
    try {
      return options.pool?.size
        ? await bakePlanetMapsInWorkers(world, options.pool, options)
        : await bakeInOwnPool(world, { ...options, createWorker: options.createWorker! })
    } catch (err) {
      console.warn('threejs-biomes: worker planet bake failed; baking on the main thread instead.', err)
    }
  }
  const ctx = createPlanetBakeContext(world, options)
  const budgetMs = Math.max(4, options.budgetMs ?? 12)
  const H = ctx.height
  const yieldNow = () =>
    typeof setTimeout === 'function' ? new Promise<void>((resolve) => setTimeout(resolve, 0)) : Promise.resolve()

  let sliceStart = performance.now()
  for (let j = 0; j < H; j += 8) {
    const jEnd = Math.min(H, j + 8)
    bakePlanetSampleRows(ctx, j, jEnd)
    if (performance.now() - sliceStart >= budgetMs && jEnd < H) {
      options.onProgress?.((jEnd / H) * 0.65, `Sampling planetary terrain (${Math.round((jEnd / H) * 100)}%)…`)
      await yieldNow()
      sliceStart = performance.now()
    }
  }

  for (let j = 0; j < H; j += 8) {
    const jEnd = Math.min(H, j + 8)
    bakePlanetShadeRows(ctx, j, jEnd)
    if (performance.now() - sliceStart >= budgetMs && jEnd < H) {
      options.onProgress?.(0.65 + (jEnd / H) * 0.35, `Shading planetary bathymetry (${Math.round((jEnd / H) * 100)}%)…`)
      await yieldNow()
      sliceStart = performance.now()
    }
  }

  options.onProgress?.(1, 'Planetary maps ready…')
  return { width: ctx.width, height: ctx.height, albedo: ctx.albedo, surfaceMask: ctx.surfaceMask }
}

/**
 * Wraps baked {@link PlanetMapData} into GPU `DataTexture`s ready for {@link WorldTerrain.setPlanetMaps}.
 */
export function createPlanetTextures(data: PlanetMapData): PlanetTextures {
  const albedoMap = new DataTexture(data.albedo, data.width, data.height, RGBAFormat)
  albedoMap.colorSpace = SRGBColorSpace
  albedoMap.wrapS = RepeatWrapping
  albedoMap.wrapT = ClampToEdgeWrapping
  albedoMap.minFilter = LinearMipmapLinearFilter
  albedoMap.magFilter = LinearFilter
  albedoMap.generateMipmaps = true
  albedoMap.flipY = false
  albedoMap.needsUpdate = true

  const surfaceMaskMap = new DataTexture(data.surfaceMask, data.width, data.height, RGBAFormat)
  surfaceMaskMap.colorSpace = NoColorSpace
  surfaceMaskMap.wrapS = RepeatWrapping
  surfaceMaskMap.wrapT = ClampToEdgeWrapping
  surfaceMaskMap.minFilter = LinearMipmapLinearFilter
  surfaceMaskMap.magFilter = LinearFilter
  surfaceMaskMap.generateMipmaps = true
  surfaceMaskMap.flipY = false
  surfaceMaskMap.needsUpdate = true

  return { albedoMap, surfaceMaskMap }
}
