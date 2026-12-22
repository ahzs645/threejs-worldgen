/**
 * The cover field: how much of the ground is under tree crowns, as one seeded function of position
 * ({@link coverAt}, also `world.coverAt(x, z)`), baked into world-anchored lattices on the shared worker pool
 * ({@link COVER_JOB}, {@link CoverLattice}) so every system that places or shades trees reads the same numbers.
 *
 * Each biome has a cover target (`BiomeDef.cover`, e.g. 85% deciduous forest, 15% grassland). A stand-scale noise,
 * mapped to a uniform 0…1 rank, is forest wherever its rank is below the local target, so on average each biome
 * gets its target. Terrain moves forest around without changing that average much: wetter ground, shaded
 * pole-facing slopes and (in open biomes) steep hangers raise the local target, drier and sun-facing ground lowers
 * it. Cliffs, water and the treeline (krummholz band) take cover away.
 *
 * Land use comes from outside the world (`world.landUse`, e.g. threejs-city's `SettlementLandUse`): farmland parcels
 * on the best land inside each settlement's farming radius replace the wild cover with their own ({@link farmlandAt}),
 * and corridors (roads, rail, power lines) clear it across their width. Both have hard edges.
 *
 * @module
 */
import type { UnderstoryNiche } from './biomes.ts'
import {
  createCreekSample,
  createWetlandSample,
  creekAt,
  wetlandAt,
  type CreekSample,
  type WetlandSample
} from './creeks.ts'
import {
  cellular,
  clamp,
  fbm,
  hash01,
  hash4,
  seedOf,
  smoothstep,
  visibleOctaves,
  warp,
  type CellSample,
  type Vec3
} from './noise.ts'
import { createSample, PLANE_Y, type World, type WorldSample } from './world.ts'
import type { SharedWorld } from './worker-jobs.ts'
import { isJobCancelled, jobKind, type WorldWorkers } from './world-workers.ts'

/** Cover field settings (`world.options.cover`). Every term can be turned off with 0. */
export interface CoverOptions {
  /** Scales every biome's cover target (`BiomeDef.cover`); 1 = the table's targets. */
  amount: number
  /** Size of the largest forest patches and clearings, metres (the stand noise's longest wavelength). */
  patchScale: number
  /** Typical stand width, metres: forest is split into stands of one character about this wide. */
  standSize: number
  /** Width of natural edges as a share of the cover rank (0 = hard edges; 0.1 = wide, graded edges). */
  edge: number
  /** Cover gained per unit of moisture above the biome's own climate (lost below it), scaled up in dry biomes. */
  moisture: number
  /** Cover gained on fully shaded, pole-facing slopes (lost on sun-facing ones), halved in closed forest. */
  aspect: number
  /** Cover gained on steep hillsides in open biomes (hangers, too steep to farm). */
  hangers: number
  /** Slope (rise/run) where hangers start; they are fully wooded at twice this. */
  hangerSlope: number
  /** Slope (rise/run) of bare cliffs; cover fades out over the 20% below it. */
  cliffSlope: number
  /** Height of the krummholz band below the treeline, metres: cover fades to 0 across it. */
  krummholz: number
  /**
   * Cover gained along creeks' riparian strips (with `creeks.enabled`), scaled by how open the biome is: gallery
   * forest through grassland and dry country, a third of it along dry washes. The channel itself is bare, and so is
   * a running creek's bank, 4 m either side.
   */
  riparian: number
  /** Cover lost in marsh (with `creeks.enabled`: wet hollows, the shores of ponds); ponds themselves are bare. */
  marsh: number
  /** Corridors of `world.landUse` clear tree crowns across their width (1), or are ignored (0). */
  corridors: number
  /** Farmland around the settlements of `world.landUse` (see {@link farmlandAt}). */
  farmland: FarmlandOptions
}

/** Farmland settings (`world.options.cover.farmland`). */
export interface FarmlandOptions {
  /** Scales every biome's farmland mix (`BiomeDef.farmland`); 0 = no farmland. */
  amount: number
  /** Parcel grid, metres: each square of it is one field or split into two or three strips. */
  parcel: number
  /** Steepest ground farmed (rise/run); the best land is flat, and it gets worse from a third of this. */
  maxSlope: number
  /** Canopy cover of each kind of farmland: none on fields, lone trees on pasture, rows of trees in orchards. */
  cover: Record<FarmlandKind, number>
}

/** Default {@link CoverOptions}. */
export const DEFAULT_COVER: CoverOptions = {
  amount: 1,
  patchScale: 1500,
  standSize: 250,
  edge: 0.06,
  moisture: 0.8,
  aspect: 0.2,
  hangers: 0.3,
  hangerSlope: 0.4,
  cliffSlope: 1,
  krummholz: 150,
  riparian: 0.7,
  marsh: 0.85,
  corridors: 1,
  farmland: { amount: 1, parcel: 160, maxSlope: 0.3, cover: { fields: 0, pasture: 0.04, orchard: 0.4 } }
}

/** Everything {@link coverAt} knows about one point. Reuse one object across calls (pass it as `out`). */
export interface CoverSample {
  /** Canopy cover 0…1: the share of the ground under tree crowns here. */
  cover: number
  /** The biomes' blended cover target here (0…1), before terrain moves forest around. */
  target: number
  /** Moisture 0…1 (as in `WorldSample.moisture`). */
  moisture: number
  /** −1 sun-facing … 1 shaded, pole-facing slope, scaled by steepness (0 on flat ground). */
  aspect: number
  /** Slope, rise/run, measured over 16 m. */
  slope: number
  /** Id of the stand this point belongs to (an unsigned 32-bit integer; one stand ≈ `standSize` across). */
  stand: number
  /** 1 below the treeline's krummholz band, falling to 0 at the treeline. */
  treeline: number
  /** 0…1 riparian strip: 1 at a creek, falling to 0 at the edge of its strip (0 while creeks are off). */
  riparian: number
  /** The farmland parcel this point is in, or null (wild land, or no `world.landUse`). */
  farmland: FarmlandKind | null
  /** 1 inside a corridor strip of `world.landUse` that is cleared of tree crowns, else 0. */
  cleared: number
}

/** Creates an empty {@link CoverSample}. */
export function createCoverSample(): CoverSample {
  return {
    cover: 0,
    target: 0,
    moisture: 0,
    aspect: 0,
    slope: 0,
    stand: 0,
    treeline: 1,
    riparian: 0,
    farmland: null,
    cleared: 0
  }
}

// --- land use ---------------------------------------------------------------------------------

/** What a {@link LandUse} says about one point. */
export interface LandUseSample {
  /** 1 inside a corridor strip cleared of tree crowns (a hard edge), else 0. */
  cleared: number
  /** Farming pressure 0…1: how much of the best land is farmed here (1 by a settlement, 0 past every farming radius). */
  farming: number
}

/** Creates an empty {@link LandUseSample}. */
export function createLandUseSample(): LandUseSample {
  return { cleared: 0, farming: 0 }
}

/**
 * Corridors and settlements from outside the world (threejs-city's `SettlementLandUse`), read by the cover field
 * through `world.landUse`. Set it on the main thread; world jobs on the pool rebuild it in their worker from `data`
 * with the factory that worker registered ({@link setLandUseFactory}).
 */
export interface LandUse {
  /** What the land use says at local (x, z). Pure: the same on every thread. */
  at(x: number, z: number, out: LandUseSample): LandUseSample
  /** Plain data a worker rebuilds this land use from. */
  readonly data: unknown
  /** Loads what `at` reads around local (x, z) off this thread (`CoverLattice.request` calls it). */
  request?(x: number, z: number, radius: number): Promise<void>
}

let landUseFactory: ((world: World, data: unknown) => LandUse) | null = null

/** Registers how this thread (a worker) rebuilds a {@link LandUse} from its `data`; `threejs-city/worker` does. */
export function setLandUseFactory(factory: (world: World, data: unknown) => LandUse): void {
  landUseFactory = factory
}

/** Rebuilds a {@link LandUse} from its `data` with the registered factory (for world job handlers). */
export function landUseFrom(world: World, data: unknown): LandUse {
  if (!landUseFactory)
    throw new Error('threejs-biomes: land use needs a worker that registers it (threejs-city/worker)')
  return landUseFactory(world, data)
}

/** A kind of farmland. */
export type FarmlandKind = 'fields' | 'pasture' | 'orchard'

/** Every kind of farmland. */
export const FARMLAND_KINDS: readonly FarmlandKind[] = ['fields', 'pasture', 'orchard']

/** One farmland parcel (see {@link farmlandAt}). */
export interface FarmlandSample {
  /** What it is farmed as, or null (wild land). */
  kind: FarmlandKind | null
  /** Its rectangle `[x0, z0, x1, z1]`, local metres. */
  parcel: [number, number, number, number]
  /** Seeded 0…1 of the parcel (for crops, colours, row directions). */
  random: number
}

/** Creates an empty {@link FarmlandSample}. */
export function createFarmlandSample(): FarmlandSample {
  return { kind: null, parcel: [0, 0, 0, 0], random: 0 }
}

// Per world: parcel key → kind index + 1 (0 = wild), for the land use and world version it was found with.
const farmMemo = new WeakMap<World, { landUse: LandUse; version: number; kinds: Map<number, number> }>()
let farmScratch: { s: WorldSample; n: WorldSample; use: LandUseSample; wet: WetlandSample } | undefined

/**
 * The farmland parcel at local (x, z). Parcels are a world-anchored grid of `farmland.parcel` metres, each square one
 * field or split into two or three strips. A parcel is farmed when its seeded random is below the farming pressure
 * of `world.landUse` at its centre times how good the land is there (flat, dry land; nothing on water or marsh)
 * times the biomes' farmland mix (`BiomeDef.farmland`), so the best land near settlements is farmed first; its kind is
 * drawn from that mix. Everything is decided at the parcel's centre, so a parcel is all one kind, with hard edges.
 */
export function farmlandAt(
  world: World,
  x: number,
  z: number,
  out: FarmlandSample = createFarmlandSample()
): FarmlandSample {
  const o = world.options
  const f = o.cover.farmland
  const seed = seedOf(o.seed)
  const size = Math.max(1, f.parcel)
  const i = Math.floor(x / size)
  const j = Math.floor(z / size)
  const h = hash4(i, j, seed + 43, 0)
  const strips = 1 + (h % 3)
  const alongX = (h >>> 2) & 1
  const s = Math.min(strips - 1, Math.floor((alongX ? x / size - i : z / size - j) * strips))
  const p = out.parcel
  p[0] = (i + (alongX ? s / strips : 0)) * size
  p[1] = (j + (alongX ? 0 : s / strips)) * size
  p[2] = (i + (alongX ? (s + 1) / strips : 1)) * size
  p[3] = (j + (alongX ? 1 : (s + 1) / strips)) * size
  out.random = hash01(i, j, s, seed + 44)
  out.kind = null
  const landUse = world.landUse
  if (!landUse || f.amount <= 0) return out

  let memo = farmMemo.get(world)
  if (!memo || memo.landUse !== landUse || memo.version !== world.version) {
    memo = { landUse, version: world.version, kinds: new Map() }
    farmMemo.set(world, memo)
  }
  const key = ((i + 0x100000) * 0x200000 + (j + 0x100000)) * 4 + s
  let k = memo.kinds.get(key)
  if (k === undefined) {
    // ponytail: whole-memo reset when full; an LRU if misses ever thrash it.
    if (memo.kinds.size >= 65536) memo.kinds.clear()
    k = farmKind(world, (p[0] + p[2]) / 2, (p[1] + p[3]) / 2, out.random, hash01(i, j, s, seed + 45))
    memo.kinds.set(key, k)
  }
  out.kind = k > 0 ? FARMLAND_KINDS[k - 1] : null
  return out
}

// Kind index + 1 of the parcel centred at local (cx, cz), or 0 if it stays wild.
function farmKind(world: World, cx: number, cz: number, r: number, pick: number): number {
  farmScratch ??= { s: createSample(32), n: createSample(32), use: createLandUseSample(), wet: createWetlandSample() }
  const { s, n, use, wet } = farmScratch
  const o = world.options
  const f = o.cover.farmland
  const farming = (world.landUse as LandUse).at(cx, cz, use).farming
  if (!(farming > 0)) return 0
  rawSample(world, cx, cz, s)
  if (s.waterLevel > s.elevation || s.river > 0.2) return 0
  // Marsh and ponds stay wild (the 16 m sample above is too coarse to see them).
  if (wetlandAt(world, cx, cz, wet).marsh > 0.5) return 0
  const dx =
    (rawSample(world, cx + SLOPE_STEP, cz, n).elevation - rawSample(world, cx - SLOPE_STEP, cz, n).elevation) / 16
  const dz =
    (rawSample(world, cx, cz + SLOPE_STEP, n).elevation - rawSample(world, cx, cz - SLOPE_STEP, n).elevation) / 16
  const good = smoothstep(f.maxSlope, f.maxSlope / 3, Math.hypot(dx, dz))
  const mix = [0, 0, 0]
  for (let k = 0; k < s.count; k++) {
    const m = o.biomes[s.biomes[k]].farmland
    if (!m) continue
    mix[0] += s.weights[k] * m.fields
    mix[1] += s.weights[k] * m.pasture
    mix[2] += s.weights[k] * m.orchard
  }
  const total = mix[0] + mix[1] + mix[2]
  if (!(r < farming * good * Math.min(1, total * f.amount))) return 0
  let acc = 0
  for (let k = 0; k < 3; k++) if (pick * total < (acc += mix[k])) return k + 1
  return 3
}

/** Half the baseline of the slope's central differences, metres. */
const SLOPE_STEP = 8
/** Noise detail finer than this is skipped (it is below the slope baseline). */
const MIN_WAVELENGTH = 2 * SLOPE_STEP
const PATCH_OCTAVES = 5
/** Open bank either side of a running creek's channel, metres: no canopy over its water (a dry wash's is 1 m). */
const CREEK_BANK = 4
/** Standard deviation of 5-octave fBm (lacunarity 2, gain 0.5); maps the stand noise to a uniform rank. */
const PATCH_SIGMA = 0.1414

// One scratch set per thread; coverAt is not re-entrant.
let scratch:
  | {
      s: WorldSample
      n: WorldSample
      p: Vec3
      q: Vec3
      cell: CellSample
      creek: CreekSample
      wetland: WetlandSample
      use: LandUseSample
      farm: FarmlandSample
    }
  | undefined

/**
 * Canopy cover and its inputs at local (x, z) (the flat world, or the world's `origin` frame on a planet). A pure
 * function of the world's settings: the same on every worker and every call.
 * @param level Lattice level asking (see {@link coverSpacing}). Creeks are routed on level 0 only for now, so the
 *   riparian term is left out above it, and the running channel the sample marks stands in for the open banks.
 *   Land use is read on levels no coarser than a farmland parcel.
 */
export function coverAt(
  world: World,
  x: number,
  z: number,
  out: CoverSample = createCoverSample(),
  level = 0
): CoverSample {
  scratch ??= {
    s: createSample(32),
    n: createSample(32),
    p: [0, 0, 0],
    q: [0, 0, 0],
    cell: { distance: 0, point: [0, 0, 0], random: 0 },
    creek: createCreekSample(),
    wetland: createWetlandSample(),
    use: createLandUseSample(),
    farm: createFarmlandSample()
  }
  const { s, n, p, q, cell, creek } = scratch
  const o = world.options
  const c = o.cover
  const sphere = o.surface === 'sphere'
  const seed = seedOf(o.seed)

  rawSample(world, x, z, s, p)
  const h = s.elevation
  // Slope from raw elevation (above the base surface): on a planet the frame's curvature drop is not slope.
  const dx = (rawSample(world, x + SLOPE_STEP, z, n).elevation - rawSample(world, x - SLOPE_STEP, z, n).elevation) / 16
  const dz = (rawSample(world, x, z + SLOPE_STEP, n).elevation - rawSample(world, x, z - SLOPE_STEP, n).elevation) / 16
  const slope = Math.hypot(dx, dz)
  // The slope faces down its gradient; local −z is north. Pole-facing is north on a flat world and in the north.
  const pole = sphere && p[1] < 0 ? -1 : 1
  const aspect = slope > 0 ? ((pole * dz) / slope) * smoothstep(0.05, 0.35, slope) : 0

  const { target, wetter } = climateTerms(world, s)

  // Terrain moves the target around. Moisture and aspect are symmetric, scaled by 4T(1 − T) so they move clearings
  // and woodlots without pushing the local target past 0 or 1 (which would change the biome's average); hangers
  // and riparian strips only add, in open biomes (riparian strips also where nothing else grows: gallery forest).
  const open = 1 - target
  // Ponds: their water, and the wet shore within 25 cm of it, are bare.
  let pond = NaN
  if (level === 0) {
    creekAt(world, x, z, creek)
    pond = wetlandAt(world, x, z, scratch.wetland).pond
  } else creek.distance = Infinity
  const riparian = riparianStrip(creek)
  const local =
    target +
    4 * target * open * (c.moisture * wetter * (0.5 + open) + c.aspect * aspect * (1 - target / 2)) +
    c.hangers * smoothstep(0.02, 0.1, target) * smoothstep(c.hangerSlope, 2 * c.hangerSlope, slope) * open * open +
    c.riparian * riparian * open * (0.35 + 0.65 * creek.running)

  // Uniform rank of the stand noise (Gaussian CDF of the fBm): forest where it is below the local target. On a planet
  // the noise lives on the sphere, not on the frame's tangent plane, so cover does not depend on where the frame is
  // and the planet bake (`meanCoverAt`) reads the same stands.
  const k = sphere ? o.radius / Math.hypot(p[0], p[1], p[2]) : 1
  const nx = sphere ? p[0] * k : x
  const ny = sphere ? p[1] * k : PLANE_Y
  const nz = sphere ? p[2] * k : z
  const noise = fbm(seed + 40, nx, ny, nz, standNoise(c))
  const rank = 0.5 * (1 + erf(noise / PATCH_SIGMA / Math.SQRT2))
  const edge = Math.max(1e-4, c.edge)
  // The edge is symmetric, so a biome still averages its target; the last factor keeps target-0 land bare.
  let cover = smoothstep(-edge, edge, local - rank) * smoothstep(0, edge, local)

  const treeline = treelineAt(world, s)
  // Land use: farmland parcels replace the wild cover, corridors clear it (hard edges both). Only on lattices no
  // coarser than a parcel: a coarser cell resolves neither parcels nor corridors, and reading land use there builds
  // the settlement network out to the far canopy's ~185 km, in every worker at once (common 140: a level-5 tile took
  // ten times the time and twenty times the heap, and the gallery's renderer ran out of memory).
  const landUse = coverSpacing(level) <= c.farmland.parcel ? world.landUse : null
  let farmland: FarmlandKind | null = null
  let cleared = 0
  if (landUse) {
    farmland = farmlandAt(world, x, z, scratch.farm).kind
    if (farmland) cover = c.farmland.cover[farmland]
    cleared = c.corridors > 0 ? landUse.at(x, z, scratch.use).cleared : 0
  }
  cover *=
    treeline *
    smoothstep(c.cliffSlope, 0.8 * c.cliffSlope, slope) *
    (1 - s.river) *
    (1 - cleared) *
    (1 - c.marsh * s.marsh)
  // Creeks: the channel is bare, and a running creek's banks stay open (CREEK_BANK) over its water. Coarser levels
  // route no creeks: there the running channel the sample marks at cover's 8 m spacing (about 13 m either side) is
  // bare instead, so the canopy layers keep the clearings along creeks that the trees near the camera have.
  const bank = creek.running > 0 ? CREEK_BANK : 1
  if (s.waterLevel > h || pond > h - 0.25 || creek.distance < creek.width / 2 + bank || (level > 0 && s.creek > 0))
    cover = 0

  // Stands: warped cells, so their borders are irregular.
  const size = Math.max(1, c.standSize)
  warp(seed + 41, nx, ny, nz, 1 / (size * 2), size * 0.35, q)
  cellular(seed + 42, q[0] / size, q[1] / size, q[2] / size, 1, cell)
  const stand = Math.floor(cell.random * 4294967296)

  out.cover = cover
  out.target = target
  out.moisture = s.moisture
  out.aspect = aspect
  out.slope = slope
  out.stand = stand
  out.treeline = treeline
  out.riparian = riparian
  out.farmland = farmland
  out.cleared = cleared
  return out
}

const climateOut = { target: 0, wetter: 0 }

// The biomes' blended cover target (× `cover.amount`), and how much wetter the ground is than the climate biomes'
// own moisture (override biomes such as coast or peaks have none). Returns a shared object.
function climateTerms(world: World, s: WorldSample): { target: number; wetter: number } {
  const o = world.options
  let target = 0
  let climate = 0
  let wetter = 0
  for (let i = 0; i < s.count; i++) {
    const b = o.biomes[s.biomes[i]]
    target += s.weights[i] * (b.cover ?? 0)
    if (b.placement !== 'climate') continue
    climate += s.weights[i]
    wetter += s.weights[i] * (s.moisture - b.moisture)
  }
  climateOut.target = clamp(target * o.cover.amount, 0, 1)
  climateOut.wetter = climate > 0 ? wetter / climate : 0
  return climateOut
}

// Treeline: metres below the altitude where it is `treelineTemperature`, on high ground only (as the alpine biome;
// cold lowlands are taiga or tundra, whose targets already say how much grows there). `s` has raw elevation.
function treelineAt(world: World, s: WorldSample): number {
  const o = world.options
  const r = o.rules
  const kr = o.cover.krummholz
  const lapse = Math.max(1e-3, o.climate.lapseRate)
  const below = ((s.temperature - r.treelineTemperature) / lapse) * 1000
  const high = smoothstep(r.alpineMinHeight * 0.7, r.alpineMinHeight, s.elevation - o.seaLevel)
  return 1 - high * (1 - (kr > 0 ? smoothstep(0, kr, below) : below > 0 ? 1 : 0))
}

const standNoise = (c: CoverOptions) => ({
  frequency: 1 / c.patchScale,
  octaves: PATCH_OCTAVES,
  lacunarity: 2,
  gain: 0.5
})

/**
 * Mean canopy cover over ground about `footprint` metres across, for maps whose texels are too coarse to resolve
 * stands (the planet bake, `bakePlanetMaps`). `s` is the world sample at planet-centred point (x, y, z) (raw
 * elevation). It is {@link coverAt}'s cover with the stand noise's octaves finer than the footprint averaged out:
 * forest where the noise is below the rank threshold, so the mean is the chance that the unresolved octaves (Gaussian)
 * keep it there. Over a texel much larger than a stand it is the local target; over a fine one, `coverAt`'s stands.
 *
 * ponytail: leaves out what varies below a map texel and needs more samples (the slope terms: aspect, hangers and
 * cliffs; creeks; land use, which would need every settlement on the planet). Add them if a bake ever resolves them.
 */
export function meanCoverAt(world: World, s: WorldSample, x: number, y: number, z: number, footprint: number): number {
  const o = world.options
  const c = o.cover
  const { target, wetter } = climateTerms(world, s)
  const open = 1 - target
  const local = target + 4 * target * open * c.moisture * wetter * (0.5 + open)
  const edge = Math.max(1e-4, c.edge)
  const k = o.radius / (Math.hypot(x, y, z) || 1)
  const opts = standNoise(c)
  const minWavelength = 2 * footprint
  const noise = fbm(seedOf(o.seed) + 40, x * k, y * k, z * k, opts, minWavelength)
  // Variance share of the octaves the footprint drops (each octave's amplitude is `gain` times the last's).
  const kept = visibleOctaves(opts, minWavelength)
  let all = 0
  let dropped = 0
  for (let i = 0, v = 1; i < PATCH_OCTAVES; i++, v *= opts.gain * opts.gain) {
    all += v
    if (i >= kept) dropped += v
  }
  const sigma = PATCH_SIGMA * Math.sqrt(dropped / all)
  let cover: number
  if (sigma < 1e-4) cover = smoothstep(-edge, edge, local - 0.5 * (1 + erf(noise / PATCH_SIGMA / Math.SQRT2)))
  else {
    // rank < local ⇔ noise < σ·Φ⁻¹(local); Φ⁻¹ by Tukey's lambda approximation (|error| < 0.01).
    const p = clamp(local, 1e-4, 1 - 1e-4)
    const threshold = PATCH_SIGMA * 4.91 * (p ** 0.14 - (1 - p) ** 0.14)
    cover = 0.5 * (1 + erf((threshold - noise) / sigma / Math.SQRT2))
  }
  cover *= smoothstep(0, edge, local) * treelineAt(world, s) * (1 - s.river) * (1 - c.marsh * s.marsh)
  return s.waterLevel > s.elevation ? 0 : cover
}

// World sample at local (x, z) with raw elevation (above the base surface, no frame curvature); `point` gets the
// base-surface point on a planet.
function rawSample(world: World, x: number, z: number, out: WorldSample, point?: Vec3) {
  if (world.options.surface !== 'sphere') return world.sampleAt(x, 0, z, out, MIN_WAVELENGTH)
  const b = world.frame.basePoint(x, z, point)
  return world.sampleAt(b[0], b[1], b[2], out, MIN_WAVELENGTH)
}

// Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7).
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * ax)
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax)
  return sign * y
}

// --- lattices ---------------------------------------------------------------------------------

/**
 * 0…1 riparian strip of the creek `creek` (from `creekAt`): 1 within 40 % of its strip's half-width of the centreline,
 * falling to 0 at the strip's edge; 0 where no creek is near. Cover rises along it (`CoverOptions.riparian`) and
 * waterside plants line it (`BiomeDef.riparian`).
 */
export function riparianStrip(creek: CreekSample): number {
  return creek.distance < Infinity ? smoothstep(creek.riparian, 0.4 * creek.riparian, creek.distance) : 0
}

/**
 * Light reaching the forest floor through canopy cover `cover` (0 open … 1 closed), as a share of full sun: a closed
 * canopy lets about a tenth through.
 */
export function canopyLight(cover: number): number {
  return 1 - 0.9 * clamp(cover, 0, 1)
}

/**
 * How densely (0…1) understory of a niche grows under canopy cover `cover`, from the light the canopy lets through
 * ({@link canopyLight}); scale it by the entry's own probability (`BiomeDef.understory`). Open ground, with no forest
 * around, grows none of the first three: it is grassland's.
 *
 * - `shade` (ferns, herbs, fungi, deadfall): wherever there is forest, at full density under closed canopy.
 * - `shrub` (hazel, rhododendron): densest at medium cover and stand edges, ~15 % of that under closed canopy.
 * - `edge` (saplings, bramble, hawthorn): densest in the band along stand edges (cover ~0.15–0.25), ~5 % under closed
 *   canopy, none in the open.
 * - `clearing` (bracken, fireweed, tall grass): full on open ground and at the fringe of stands, gone under half cover.
 *   It grows on any open ground, so only forest biomes list it: their open ground is clearings and corridors.
 */
export function understoryDensity(cover: number, niche: UnderstoryNiche): number {
  const light = canopyLight(cover)
  if (niche === 'shade') return smoothstep(0.75, 0.45, light)
  if (niche === 'clearing') return smoothstep(0.55, 0.9, light)
  const wooded = smoothstep(0.98, 0.85, light)
  return niche === 'shrub'
    ? wooded * (0.15 + 0.85 * smoothstep(0.1, 0.45, light))
    : wooded * (0.05 + 0.95 * smoothstep(0.35, 0.8, light))
}

/** Cells per side of a cover lattice tile; a tile holds `(COVER_CELLS + 1)²` values, edges shared with neighbours. */
export const COVER_CELLS = 64

/** Lattice spacing of a level, metres: level 0 (L0) is 16 m, level 1 (L1) 32 m. */
export function coverSpacing(level: number): number {
  return 16 * 2 ** level
}

/**
 * Cover at every lattice point of tile (`tx`, `tz`) of `level`: `(COVER_CELLS + 1)²` values, row by row (z rows of x),
 * at local `((tx·COVER_CELLS + i)·spacing, (tz·COVER_CELLS + j)·spacing)`. Neighbouring tiles share their edge points.
 */
export function buildCoverTile(world: World, level: number, tx: number, tz: number): Float32Array {
  const n = COVER_CELLS + 1
  const step = coverSpacing(level)
  const out = new Float32Array(n * n)
  const c = createCoverSample()
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      out[j * n + i] = coverAt(world, (tx * COVER_CELLS + i) * step, (tz * COVER_CELLS + j) * step, c, level).cover
  return out
}

/** Request of {@link COVER_JOB}: one lattice tile of the world shared under `world` (see `SharedWorld`). */
export interface CoverJob {
  world: string
  level: number
  x: number
  z: number
}

/** Builds one cover lattice tile in a worker ({@link buildCoverTile}); the values come back transferred. */
export const COVER_JOB = jobKind<CoverJob, Float32Array>('biomes.cover')

/** Options for {@link CoverLattice}. */
export interface CoverLatticeOptions {
  /** The world to read cover from. */
  world: World
  /** The page's shared worker pool, whose workers serve `threejs-biomes/worker`. Without one, tiles build in place. */
  pool?: WorldWorkers
  /** 0 = 16 m lattice in 1 km tiles (default), 1 = 32 m lattice in 2 km tiles. */
  level?: number
  /**
   * Whether {@link CoverLattice.sample} is read: `request` then also loads `world.landUse` over its radius, for the
   * cover computed here. Default true; false for a lattice read only from its tiles (the canopy's, whose coarse levels
   * span hundreds of kilometres).
   */
  sampled?: boolean
}

let lattices = 0

/**
 * A main-thread cache of cover lattice tiles built on the worker pool. Ask for the tiles around the camera with
 * {@link CoverLattice.request} and read cover with {@link CoverLattice.at} (bilinear between lattice points), or with
 * {@link CoverLattice.sample}, which gives the same values before the tiles arrive.
 *
 * @example
 * ```ts
 * const cover = new CoverLattice({ world, pool })
 * await cover.request(camera.position.x, camera.position.z, 600)
 * const c = cover.sample(x, z) // computed here where no tile is built yet; cover.at(x, z) gives NaN there
 * ```
 */
export class CoverLattice {
  /** Lattice level (0 = 16 m, 1 = 32 m). */
  readonly level: number
  /** Lattice spacing, metres. */
  readonly spacing: number
  /** Tile width, metres. */
  readonly tileSize: number
  private readonly world: World
  private readonly pool: WorldWorkers | null
  private readonly shareKey = `biomes.cover#${++lattices}`
  private tiles = new Map<string, Float32Array>()
  private waiting = new Map<string, Promise<void>>()
  private points = new Map<string, number>()
  private readonly scratch = createCoverSample()
  private gen = 0
  private landUse: LandUse | null
  private readonly sampled: boolean
  private unsubscribe: () => void

  constructor({ world, pool, level = 0, sampled = true }: CoverLatticeOptions) {
    this.world = world
    this.sampled = sampled
    this.pool = pool?.size ? pool : null
    this.level = level
    this.spacing = coverSpacing(level)
    this.tileSize = COVER_CELLS * this.spacing
    this.landUse = world.landUse
    this.share()
    // ponytail: any world change drops every tile; rebuild only `region` once edits are frequent.
    this.unsubscribe = world.onChange(() => this.reset())
  }

  private reset() {
    for (const key of this.waiting.keys()) this.pool?.cancel(this.jobKey(key))
    this.waiting.clear()
    this.tiles.clear()
    this.points.clear()
    this.gen++
    this.landUse = this.world.landUse
    this.share()
  }

  /** Built tiles in the cache. */
  get size(): number {
    return this.tiles.size
  }

  /**
   * Builds every tile within `radius` of local (x, z), nearest first, and drops tiles (built or waiting) farther than
   * `radius` plus one tile. Also loads the world's land use there (`LandUse.request`; a new `world.landUse` drops every
   * tile). Resolves once all of them are built.
   */
  request(x: number, z: number, radius: number): Promise<void> {
    if (this.world.landUse !== this.landUse) this.reset()
    const ts = this.tileSize
    const keep = radius + ts
    for (const key of [...this.tiles.keys(), ...this.waiting.keys()]) {
      const [tx, tz] = key.split(',').map(Number)
      if (tileDistance(tx, tz, ts, x, z) <= keep) continue
      this.tiles.delete(key)
      if (this.waiting.delete(key)) this.pool?.cancel(this.jobKey(key))
    }
    const jobs: Promise<void>[] = []
    for (let tz = Math.floor((z - radius) / ts); tz <= Math.floor((z + radius) / ts); tz++)
      for (let tx = Math.floor((x - radius) / ts); tx <= Math.floor((x + radius) / ts); tx++) {
        const key = `${tx},${tz}`
        const d = tileDistance(tx, tz, ts, x, z)
        if (d > radius || this.tiles.has(key)) continue
        if (!this.pool) {
          this.tiles.set(key, buildCoverTile(this.world, this.level, tx, tz))
          continue
        }
        let job = this.waiting.get(key)
        if (!job) {
          const gen = this.gen
          job = this.pool
            .run(
              COVER_JOB,
              { world: this.shareKey, level: this.level, x: tx, z: tz },
              { key: this.jobKey(key), priority: d }
            )
            .then(
              (values) => {
                if (gen !== this.gen || this.waiting.get(key) !== job) return
                this.waiting.delete(key)
                this.tiles.set(key, values)
              },
              (err) => {
                if (this.waiting.get(key) === job) this.waiting.delete(key)
                if (!isJobCancelled(err)) throw err
              }
            )
          this.waiting.set(key, job)
        }
        jobs.push(job)
      }
    const landUse = this.sampled ? this.landUse?.request?.(x, z, radius) : undefined
    if (landUse) jobs.push(landUse)
    return Promise.all(jobs).then(() => {})
  }

  /** Built tile (`tx`, `tz`) as {@link buildCoverTile} returns it, or `undefined` while it is not built. */
  tile(tx: number, tz: number): Float32Array | undefined {
    return this.tiles.get(`${tx},${tz}`)
  }

  /** Cover at local (x, z), bilinear between lattice points; NaN where its tile is not built yet. */
  at(x: number, z: number): number {
    return this.read(x, z, false)
  }

  /**
   * {@link CoverLattice.at}, and where its tile is not built yet the same value computed on this thread from `coverAt`
   * at the four lattice points around (x, z), so a read never depends on when a tile arrives.
   */
  sample(x: number, z: number): number {
    return this.read(x, z, true)
  }

  private read(x: number, z: number, compute: boolean): number {
    const ts = this.tileSize
    const tx = Math.floor(x / ts)
    const tz = Math.floor(z / ts)
    const tile = this.tiles.get(`${tx},${tz}`)
    if (!tile && !compute) return NaN
    const n = COVER_CELLS + 1
    const fx = Math.min(COVER_CELLS, (x - tx * ts) / this.spacing)
    const fz = Math.min(COVER_CELLS, (z - tz * ts) / this.spacing)
    const i = Math.min(COVER_CELLS - 1, Math.floor(fx))
    const j = Math.min(COVER_CELLS - 1, Math.floor(fz))
    const u = fx - i
    const v = fz - j
    let a: number
    let b: number
    let c: number
    let d: number
    if (tile) {
      const k = j * n + i
      a = tile[k]
      b = tile[k + 1]
      c = tile[k + n]
      d = tile[k + n + 1]
    } else {
      const gx = tx * COVER_CELLS + i
      const gz = tz * COVER_CELLS + j
      a = this.point(gx, gz)
      b = this.point(gx + 1, gz)
      c = this.point(gx, gz + 1)
      d = this.point(gx + 1, gz + 1)
    }
    const top = a + (b - a) * u
    const bottom = c + (d - c) * u
    return top + (bottom - top) * v
  }

  /** Lattice point (gx, gz) as a tile would hold it (float32), memoised. */
  private point(gx: number, gz: number): number {
    const key = `${gx},${gz}`
    let value = this.points.get(key)
    if (value === undefined) {
      // ponytail: whole-memo reset when full; an LRU if misses ever thrash it.
      if (this.points.size >= 65536) this.points.clear()
      value = Math.fround(coverAt(this.world, gx * this.spacing, gz * this.spacing, this.scratch, this.level).cover)
      this.points.set(key, value)
    }
    return value
  }

  /** Drops every tile and waiting job and stops following the world. */
  dispose(): void {
    this.unsubscribe()
    for (const key of this.waiting.keys()) this.pool?.cancel(this.jobKey(key))
    this.waiting.clear()
    this.tiles.clear()
    this.gen++
    this.pool?.share(this.shareKey, undefined)
  }

  private share() {
    const shared: SharedWorld = { options: this.world.options, version: this.world.version }
    if (this.landUse) shared.landUse = this.landUse.data
    this.pool?.share(this.shareKey, shared)
  }

  private jobKey(tile: string): string {
    return `${this.shareKey}@${this.gen}:${this.level}:${tile}`
  }
}

function tileDistance(tx: number, tz: number, ts: number, x: number, z: number): number {
  return Math.hypot(Math.max(tx * ts - x, 0, x - (tx + 1) * ts), Math.max(tz * ts - z, 0, z - (tz + 1) * ts))
}
