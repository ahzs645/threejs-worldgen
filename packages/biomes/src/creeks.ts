/**
 * Creeks: the small channels that form wherever enough ground drains to one place. Flow is routed on a world-anchored
 * lattice (16 m by default) in **creek tiles** of 1 km with a 512 m halo of context (Priority-Flood, D8 and flow
 * accumulation from `threejs-heightfield`), so creeks run downhill on the real terrain, merge, grow with their
 * catchment and end in the sea, in the world's noise rivers or in a pit too deep to cut through.
 *
 * Every tile is a pure function of the world's settings and its key: any thread builds the same bytes. A tile owns the
 * creek points of its core; a creek's values at a point always come from the tile that owns it, so creeks continue
 * across tile edges without seams whichever tiles are built first, and wherever.
 *
 * {@link creekAt} (also `world.creekAt`) answers distance, width, depth, bed, water surface, catchment and flow
 * direction of the nearest creek. With `creeks.enabled`, `World.sampleAt` cuts the channels into the terrain (band
 * limited by the sampling's vertex spacing), reports their water in `waterLevel` and their wet ground in `creek`, and
 * the cover field raises cover along their riparian strips. Tiles build on demand on any thread; {@link CreekTiles}
 * builds them ahead on the shared worker pool instead.
 *
 * On a planet creeks live on the lattice of the world's main frame (`world.frame`, around `origin`), within 60° of it.
 *
 * @module
 */
import { fillDepressions, flowAccumulation, flowReceivers, monotoneBed } from 'threejs-heightfield'
import { clamp, smoothstep } from './noise.ts'
import { createSample, type World, type WorldSample } from './world.ts'
import { isJobCancelled, jobKind, type WorldWorkers } from './world-workers.ts'

/** Creek settings (`world.options.creeks`). */
export interface CreekOptions {
  /** Turn creeks on (routing, carving, cover). Off by default: every tile costs routing work wherever it is sampled. */
  enabled: boolean
  /** Catchment where a creek starts, m². */
  sourceArea: number
  /** Catchment where creek size stops growing, m² (larger catchments need more context than a tile's halo). */
  maxArea: number
  /** Routing lattice spacing, metres. */
  cellSize: number
  /** Creek tile width, metres (rounded to whole cells). */
  tileSize: number
  /** Context routed around each tile, metres: creeks are seamless when this is at least their effect distance. */
  halo: number
  /** Width = `widthFactor · √(catchment / 1 km²)` metres, clamped to `minWidth` … `maxWidth`. */
  widthFactor: number
  /** Narrowest creek, metres. */
  minWidth: number
  /** Widest creek, metres. */
  maxWidth: number
  /** Channel depth = `max(minDepth, depthFactor · width)`, metres. */
  depthFactor: number
  /** Shallowest channel, metres. */
  minDepth: number
  /** Share of the channel depth that holds water (0 = dry wash, 1 = brim full). */
  fill: number
  /** Rise per metre of the gully walls cut into ground higher than the banks. */
  bankSlope: number
  /** Deepest cut below the banks a creek makes to get through a rim; deeper pits end the creek, metres. */
  maxBreach: number
  /** Riparian strip width (both banks together) at `sourceArea` and at `maxArea`, metres. */
  riparian: [number, number]
  /**
   * Moisture below which every creek is a dry wash (a carved bed, no water) and above which every creek runs; in
   * between (semi-arid country) only creeks with a large enough catchment run.
   */
  wash: [number, number]
  /** Moisture where hollows start to turn to marsh, and where they are fully marsh (and can hold ponds). */
  marsh: [number, number]
  /** Shallowest hollow, metres at its deepest, that holds a pond; shallower ones (and any crossing a tile edge) are marsh. */
  pondDepth: number
}

/** Default {@link CreekOptions}. */
export const DEFAULT_CREEKS: CreekOptions = {
  enabled: false,
  sourceArea: 40_000,
  maxArea: 250_000,
  cellSize: 16,
  tileSize: 1024,
  halo: 512,
  widthFactor: 4,
  minWidth: 0.6,
  maxWidth: 3,
  depthFactor: 0.12,
  minDepth: 0.3,
  fill: 0.7,
  bankSlope: 0.6,
  maxBreach: 2,
  riparian: [20, 80],
  wash: [0.22, 0.42],
  marsh: [0.4, 0.7],
  pondDepth: 0.4
}

/** Everything {@link creekAt} knows about the nearest creek. Reuse one object across calls (pass it as `out`). */
export interface CreekSample {
  /** Distance to the creek's centreline, metres; `Infinity` where no creek is within its riparian strip. */
  distance: number
  /** Channel width, metres. */
  width: number
  /** Channel depth below its banks, metres. */
  depth: number
  /** Bed height (raw elevation, as `WorldSample.elevation` before a planet frame's curvature drop). */
  bed: number
  /** Water surface height (same frame as `bed`). */
  surface: number
  /** Catchment draining through here, m², clamped at `maxArea`. */
  area: number
  /** Unit vector pointing downstream, x. */
  flowX: number
  /** Unit vector pointing downstream, z. */
  flowZ: number
  /** Fall of the water surface per metre downstream. */
  slope: number
  /** Half-width of the riparian strip, metres. */
  riparian: number
  /** 1 where the creek runs, 0 in a dry wash (its `surface` is then its `bed`: no water), by climate and catchment. */
  running: number
}

/** Creates an empty {@link CreekSample} (no creek). */
export function createCreekSample(): CreekSample {
  return {
    distance: Infinity,
    width: 0,
    depth: 0,
    bed: NaN,
    surface: NaN,
    area: 0,
    flowX: 0,
    flowZ: 0,
    slope: 0,
    riparian: 0,
    running: 0
  }
}

/** What a creek point's channel does after it (`CreekTile.end`). */
export const CreekEnd = {
  /** Continues to the next creek point downstream. */
  Continues: 0,
  /** Ends here: a pit too deep to breach, or a pond. */
  Sink: 1,
  /** Runs into the sea or a river at its next lattice point. */
  Water: 2
} as const

/**
 * One built creek tile: the creek points it owns (its core lattice points with enough catchment), as plain typed
 * arrays, transferable from a worker.
 */
export interface CreekTile {
  /** Tile column. */
  x: number
  /** Tile row. */
  z: number
  /** World version it was built from. */
  version: number
  /** Creek points owned. */
  count: number
  /** Per core cell (row-major, `cells²`): index of its creek point, or −1. */
  index: Int32Array
  /** Per point: core cell index. */
  cell: Int32Array
  /** Per point: position (local x, z, metres), smoothed along the creek. */
  px: Float64Array
  pz: Float64Array
  /** Per point: unit downstream tangent (x, z). */
  tx: Float32Array
  tz: Float32Array
  /** Per point: water surface height. */
  surface: Float64Array
  /** Per point: width, depth, catchment (clamped) and riparian half-width. */
  width: Float32Array
  depth: Float32Array
  area: Float32Array
  /** Per point: D8 direction to the next lattice point (0…7, see `DC`/`DR`). */
  dir: Int8Array
  /** Per point: what follows ({@link CreekEnd}). */
  end: Uint8Array
  /**
   * Per point: the water level its creek joins at its mouth, for {@link CreekEnd.Water}; NaN otherwise. The river's
   * or sea's own level where its water begins.
   */
  joins: Float64Array
  /**
   * Per point, for {@link CreekEnd.Water}: share (0…1) of the way to the next lattice point where the river's or sea's
   * water begins (the creek's mouth); 1 otherwise. The creek's last segment ends there, so its water hands off to the
   * river's without a gap or an overlap.
   */
  mouth: Float32Array
  /** Per point: 1 if the creek runs here, 0 if it is a dry wash ({@link CreekSample.running}). */
  running: Float32Array
  /**
   * Per point: 1 if it is a tributary (not the main inflow of the next point down), whose last segment stops at the
   * bank of the creek it joins instead of crossing it.
   */
  side: Uint8Array
  /** Per core cell (`cells²`): marsh 0…255 (wet hollows, the shores of ponds). */
  marsh: Uint8Array
  /** Per core cell: water level of the pond on it, or NaN. A pond lies wholly in one tile's core. */
  pond: Float32Array
  /** Segment hash: per bucket, `bucketStart[b] … bucketStart[b + 1]` indexes `bucketItems` (point indices). */
  bucketStart: Int32Array
  bucketItems: Int32Array
}

// D8 neighbour offsets, as in threejs-heightfield's routing.
const DC = [1, 1, 0, -1, -1, -1, 0, 1]
const DR = [0, 1, 1, 1, 0, -1, -1, -1]
/** Edge of a segment-hash bucket, metres. */
const BUCKET = 64
/** Most a smoothed creek point moves from its lattice point, metres per metre of cell size. */
const SMOOTH_REACH = 0.75
/** Gradient Priority-Flood+ε gives filled flats, metres per cell. */
const EPSILON = 1e-4
/** Depressions shallower than this are flats, not ponds, metres. */
const POND_DEPTH = 0.05
/** Ponds sit this far below their spill level, metres, so their rims stay dry under fine terrain detail. */
const POND_MARGIN = 0.1
/** Planets: creeks reach this far from the main frame's origin (cosine of the angle). */
const FRAME_REACH = 0.5

/** Lattice cells per tile side and halo, and query reach, for creek settings. */
function layout(o: CreekOptions) {
  const cs = Math.max(1, o.cellSize)
  const cells = Math.max(4, Math.round(o.tileSize / cs))
  const halo = Math.max(2, Math.round(o.halo / cs))
  const reach = Math.max(o.riparian[1] / 2, gullyReach(o.maxWidth, Math.max(o.minDepth, o.depthFactor * o.maxWidth), o))
  // Bucket grid margin: a segment from an owned point reaches one cell (plus smoothing) past the core, and queries
  // look `reach` beyond it.
  const margin = Math.ceil((reach + cs * (1.5 + 2 * SMOOTH_REACH)) / BUCKET) * BUCKET
  const buckets = Math.ceil((cells * cs + 2 * margin) / BUCKET)
  return { cs, cells, halo, reach, margin, buckets }
}

// --- per-world cache -------------------------------------------------------------------------------

interface Cache {
  version: number
  l: ReturnType<typeof layout>
  tiles: Map<number, CreekTile>
  /** Lattice blocks of raw elevation, water level and moisture, `BLOCK²` points each, shared by neighbouring tiles' halos. */
  blocks: Map<number, Float32Array>
}

const BLOCK = 32
const MAX_TILES = 256
const MAX_BLOCKS = 2048
const caches = new WeakMap<World, Cache>()
/** Nonzero while a tile builds on this thread: its samples see the terrain before creeks cut it. */
let building = 0

function cacheOf(world: World): Cache {
  let c = caches.get(world)
  if (!c || c.version !== world.version) {
    c = { version: world.version, l: layout(world.options.creeks), tiles: new Map(), blocks: new Map() }
    caches.set(world, c)
  }
  return c
}

const key = (x: number, z: number) => (x + 32768) * 65536 + (z + 32768)

function remember<T>(map: Map<number, T>, k: number, value: T, max: number) {
  // ponytail: drops the oldest entry when full (insertion order); an LRU if tiles near the camera ever get evicted.
  if (map.size >= max) map.delete(map.keys().next().value as number)
  map.set(k, value)
}

/** The creek tile (`x`, `z`) of `world`, built on this thread if no one has built it yet. */
export function creekTile(world: World, x: number, z: number): CreekTile {
  const cache = cacheOf(world)
  const k = key(x, z)
  let tile = cache.tiles.get(k)
  if (!tile) {
    tile = buildCreekTile(world, x, z)
    remember(cache.tiles, k, tile, MAX_TILES)
  }
  return tile
}

/** Adds a tile built elsewhere (e.g. on the worker pool) to `world`'s cache; ignored if the world changed since. */
export function addCreekTile(world: World, tile: CreekTile): void {
  if (tile.version !== world.version) return
  remember(cacheOf(world).tiles, key(tile.x, tile.z), tile, MAX_TILES)
}

/** True if creek tile (`x`, `z`) of `world` is built on this thread. */
export function hasCreekTile(world: World, x: number, z: number): boolean {
  return cacheOf(world).tiles.has(key(x, z))
}

/** Raw elevation, water level and moisture of lattice block (bx, bz), through the block cache. */
function latticeBlock(world: World, cache: Cache, bx: number, bz: number): Float32Array {
  const k = key(bx, bz)
  let block = cache.blocks.get(k)
  if (block) return block
  const cs = Math.max(1, world.options.creeks.cellSize)
  const sphere = world.options.surface === 'sphere'
  const s = createSample(world.options.rules.maxBiomes)
  const p: [number, number, number] = [0, 0, 0]
  block = new Float32Array(BLOCK * BLOCK * 3)
  for (let j = 0; j < BLOCK; j++)
    for (let i = 0; i < BLOCK; i++) {
      const x = (bx * BLOCK + i) * cs
      const z = (bz * BLOCK + j) * cs
      if (sphere) {
        world.frame.basePoint(x, z, p)
        world.sampleAt(p[0], p[1], p[2], s, 2 * cs)
      } else world.sampleAt(x, 0, z, s, 2 * cs)
      block[(j * BLOCK + i) * 3] = s.elevation
      block[(j * BLOCK + i) * 3 + 1] = s.waterLevel
      block[(j * BLOCK + i) * 3 + 2] = s.moisture
    }
  remember(cache.blocks, k, block, MAX_BLOCKS)
  return block
}

/** World sample (raw elevation) at local (x, z) with full detail, before creeks cut it. */
function fineSample(world: World, x: number, z: number, s: WorldSample, p: [number, number, number]) {
  if (world.options.surface !== 'sphere') return world.sampleAt(x, 0, z, s)
  world.frame.basePoint(x, z, p)
  return world.sampleAt(p[0], p[1], p[2], s)
}

// --- tile build ------------------------------------------------------------------------------------

/**
 * Builds creek tile (`x`, `z`): routes the tile and its halo, and keeps the creek points of its core. A pure function
 * of the world's settings and the key (the same bytes on every thread).
 */
export function buildCreekTile(world: World, x: number, z: number): CreekTile {
  building++
  try {
    return build(world, x, z)
  } finally {
    building--
  }
}

function build(world: World, tx: number, tz: number): CreekTile {
  const o = world.options.creeks
  const cache = cacheOf(world)
  const { cs, cells: N, halo: H, buckets: NB, margin, reach } = cache.l
  const n = N + 2 * H
  const gx0 = tx * N - H
  const gz0 = tz * N - H
  const total = n * n

  // Heights, water and moisture on the lattice (sea and river cells are outlets).
  const h = new Float64Array(total)
  const water = new Float64Array(total)
  const moist = new Float32Array(total)
  const outlets = new Uint8Array(total)
  for (let bz = Math.floor(gz0 / BLOCK); bz <= Math.floor((gz0 + n - 1) / BLOCK); bz++)
    for (let bx = Math.floor(gx0 / BLOCK); bx <= Math.floor((gx0 + n - 1) / BLOCK); bx++) {
      const block = latticeBlock(world, cache, bx, bz)
      for (let j = 0; j < BLOCK; j++) {
        const r = bz * BLOCK + j - gz0
        if (r < 0 || r >= n) continue
        for (let i = 0; i < BLOCK; i++) {
          const c = bx * BLOCK + i - gx0
          if (c < 0 || c >= n) continue
          const k = r * n + c
          h[k] = block[(j * BLOCK + i) * 3]
          water[k] = block[(j * BLOCK + i) * 3 + 1]
          moist[k] = block[(j * BLOCK + i) * 3 + 2]
          outlets[k] = Number.isNaN(water[k]) ? 0 : 1
        }
      }
    }

  const filled = fillDepressions(h, n, n, EPSILON, -Infinity, outlets)
  const receivers = flowReceivers(filled, n, n, h, -Infinity, outlets)
  const { accumulation, order } = flowAccumulation(receivers, cs * cs)
  const mask = new Uint8Array(total)
  for (let k = 0; k < total; k++) mask[k] = accumulation[k] >= o.sourceArea && !outlets[k] ? 1 : 0

  // Sizes from the clamped catchment; the main donor of each creek cell (for smoothing and tangents).
  const width = new Float64Array(total)
  const depth = new Float64Array(total)
  const donor = new Int32Array(total).fill(-1)
  for (let k = 0; k < total; k++) {
    if (!mask[k]) continue
    const a = Math.min(accumulation[k], o.maxArea)
    width[k] = clamp(o.widthFactor * Math.sqrt(a / 1e6), o.minWidth, o.maxWidth)
    depth[k] = Math.max(o.minDepth, o.depthFactor * width[k])
    const r = receivers[k]
    if (r >= 0 && mask[r] && (donor[r] < 0 || accumulation[k] > accumulation[donor[r]])) donor[r] = k
  }

  // Smoothed positions, tangents, the full-detail ground under them and whether the creek runs there: semi-arid
  // country runs only creeks with large catchments, arid country has only dry washes.
  const px = new Float64Array(total)
  const pz = new Float64Array(total)
  const tanX = new Float32Array(total)
  const tanZ = new Float32Array(total)
  const levels = new Float64Array(total).fill(NaN)
  const fillDepth = new Float64Array(total)
  const running = new Float32Array(total)
  const s = createSample(world.options.rules.maxBiomes)
  const p: [number, number, number] = [0, 0, 0]
  const fill = clamp(o.fill, 0, 1)
  const [dry, wet] = o.wash
  const span = Math.log(Math.max(1.0001, (4 * o.maxArea) / o.sourceArea))
  for (let k = 0; k < total; k++) {
    fillDepth[k] = filled[k] - h[k] - POND_DEPTH
    if (!mask[k]) continue
    const x = (gx0 + (k % n)) * cs
    const zz = (gz0 + Math.floor(k / n)) * cs
    const r = receivers[k]
    const u = donor[k]
    const dx = r >= 0 ? (gx0 + (r % n)) * cs : x
    const dz = r >= 0 ? (gz0 + Math.floor(r / n)) * cs : zz
    const ux = u >= 0 ? (gx0 + (u % n)) * cs : x
    const uz = u >= 0 ? (gz0 + Math.floor(u / n)) * cs : zz
    px[k] = 0.5 * x + 0.25 * (dx + ux)
    pz[k] = 0.5 * zz + 0.25 * (dz + uz)
    const tl = Math.hypot(dx - ux, dz - uz) || 1
    tanX[k] = (dx - ux) / tl
    tanZ[k] = (dz - uz) / tl
    const ground = fineSample(world, px[k], pz[k], s, p).elevation
    const humid = smoothstep(dry, wet, s.moisture)
    const need = o.sourceArea * Math.exp(span * (1 - humid))
    running[k] = humid > 0 ? smoothstep(0.5 * need, need, accumulation[k]) : 0
    levels[k] = ground - (1 - fill * running[k]) * depth[k]
  }

  // Mouths: where the water of the river or sea a creek runs into begins, between its last point and the outlet.
  const mouth = new Float32Array(total).fill(1)
  const mouthLevel = new Float64Array(total).fill(NaN)
  for (let k = 0; k < total; k++) {
    const r = receivers[k]
    if (!mask[k] || r < 0 || !outlets[r]) continue
    const bx = (gx0 + (r % n)) * cs
    const bz = (gz0 + Math.floor(r / n)) * cs
    const wetAt = (t: number) =>
      !Number.isNaN(fineSample(world, px[k] + (bx - px[k]) * t, pz[k] + (bz - pz[k]) * t, s, p).waterLevel)
    mouthLevel[k] = water[r]
    if (!wetAt(1)) continue // fine detail lifts the outlet point out of the water: end there
    let lo = 0
    let hi = 1
    if (wetAt(0)) hi = 0
    else
      for (let i = 0; i < 10; i++) {
        const m = (lo + hi) / 2
        if (wetAt(m)) hi = m
        else lo = m
      }
    wetAt(hi)
    mouth[k] = hi
    mouthLevel[k] = s.waterLevel
  }

  // Water surface: never rising downstream, through shallow rims, and no lower than the water a creek runs into.
  const { bed: surface, end } = monotoneBed(levels, receivers, order, { mask, maxBreach: o.maxBreach, fillDepth })
  const floor = new Float64Array(total).fill(-Infinity)
  for (let q = order.length - 1; q >= 0; q--) {
    const k = order[q]
    if (Number.isNaN(surface[k]) || end[k]) continue
    const r = receivers[k]
    if (r < 0) continue
    floor[k] = outlets[r] ? mouthLevel[k] : floor[r]
    if (surface[k] < floor[k]) surface[k] = floor[k]
  }

  // Hollows (filled depressions): a pond where one lies wholly inside the core, is deep enough, in wet country and no
  // creek runs on through it (it would drain it); marsh in the other wet hollows and on the shores of ponds.
  const marsh = new Uint8Array(N * N)
  const pond = new Float32Array(N * N).fill(NaN)
  const comp = new Int32Array(total).fill(-1)
  const [m0, m1] = o.marsh
  const hollow = (k: number) => !outlets[k] && filled[k] - h[k] > POND_DEPTH
  const coreCell = (k: number) => {
    const c = (k % n) - H
    const r = Math.floor(k / n) - H
    return c >= 0 && r >= 0 && c < N && r < N ? r * N + c : -1
  }
  const stack: number[] = []
  const members: number[] = []
  for (let k0 = 0; k0 < total; k0++) {
    if (comp[k0] >= 0 || !hollow(k0)) continue
    members.length = 0
    comp[k0] = k0
    stack.push(k0)
    let deepest = 0
    let level = Infinity
    let wetness = 0
    let inside = true
    let drained = false
    while (stack.length) {
      const k = stack.pop() as number
      members.push(k)
      deepest = Math.max(deepest, filled[k] - h[k])
      level = Math.min(level, filled[k])
      wetness += moist[k]
      const c = k % n
      const r = (k - c) / n
      if (c <= H || r <= H || c >= H + N - 1 || r >= H + N - 1) inside = false
      if (mask[k] && !Number.isNaN(surface[k]) && !end[k]) drained = true
      for (let e = 0; e < 8; e++) {
        const cc = c + DC[e]
        const rr = r + DR[e]
        if (cc < 0 || rr < 0 || cc >= n || rr >= n) continue
        const j = rr * n + cc
        if (comp[j] < 0 && hollow(j)) {
          comp[j] = k0
          stack.push(j)
        }
      }
    }
    const isPond = inside && !drained && deepest >= o.pondDepth && wetness / members.length >= m0
    for (const k of members) {
      const i = coreCell(k)
      if (i < 0) continue
      marsh[i] = Math.max(marsh[i], Math.round(255 * (isPond ? 1 : smoothstep(m0, m1, moist[k]))))
      if (isPond) pond[i] = level - POND_MARGIN
      if (!isPond) continue
      for (let e = 0; e < 8; e++) {
        const j = k + DR[e] * n + DC[e]
        if (comp[j] !== k0) marsh[coreCell(j)] = 255 // the shore (inside the core: the pond is)
      }
    }
  }

  // The core's creek points.
  const index = new Int32Array(N * N).fill(-1)
  const own: number[] = []
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const k = (j + H) * n + i + H
      if (Number.isNaN(surface[k])) continue
      index[j * N + i] = own.length
      own.push(k)
    }
  const count = own.length
  const t: CreekTile = {
    x: tx,
    z: tz,
    version: world.version,
    count,
    index,
    marsh,
    pond,
    cell: new Int32Array(count),
    px: new Float64Array(count),
    pz: new Float64Array(count),
    tx: new Float32Array(count),
    tz: new Float32Array(count),
    surface: new Float64Array(count),
    width: new Float32Array(count),
    depth: new Float32Array(count),
    area: new Float32Array(count),
    dir: new Int8Array(count),
    end: new Uint8Array(count),
    joins: new Float64Array(count).fill(NaN),
    mouth: new Float32Array(count).fill(1),
    running: new Float32Array(count),
    side: new Uint8Array(count),
    bucketStart: new Int32Array(NB * NB + 1),
    bucketItems: new Int32Array(0)
  }
  const lists: number[][] = Array.from({ length: NB * NB }, () => [])
  const bx0 = tx * N * cs - margin
  const bz0 = tz * N * cs - margin
  const pad = reach + 2 * SMOOTH_REACH * cs
  own.forEach((k, q) => {
    const c = (k % n) - H
    const rr = Math.floor(k / n) - H
    t.cell[q] = rr * N + c
    t.px[q] = px[k]
    t.pz[q] = pz[k]
    t.tx[q] = tanX[k]
    t.tz[q] = tanZ[k]
    t.surface[q] = surface[k]
    t.width[q] = width[k]
    t.depth[q] = depth[k]
    t.area[q] = Math.min(accumulation[k], o.maxArea)
    t.running[q] = running[k]
    const r = receivers[k]
    let d = -1
    for (let e = 0; e < 8; e++) if (r === k + DR[e] * n + DC[e]) d = e
    t.dir[q] = d
    if (end[k] || r < 0 || (!outlets[r] && Number.isNaN(surface[r]))) t.end[q] = CreekEnd.Sink
    else if (outlets[r]) {
      t.end[q] = CreekEnd.Water
      t.joins[q] = mouthLevel[k]
      t.mouth[q] = mouth[k]
    } else if (donor[r] !== k) t.side[q] = 1
    // Hash the segment's box (lattice ends, padded by smoothing and the query reach).
    const ax = (gx0 + (k % n)) * cs
    const az = (gz0 + Math.floor(k / n)) * cs
    const ex = d >= 0 ? ax + DC[d] * cs : ax
    const ez = d >= 0 ? az + DR[d] * cs : az
    const i0 = Math.max(0, Math.floor((Math.min(ax, ex) - pad - bx0) / BUCKET))
    const i1 = Math.min(NB - 1, Math.floor((Math.max(ax, ex) + pad - bx0) / BUCKET))
    const j0 = Math.max(0, Math.floor((Math.min(az, ez) - pad - bz0) / BUCKET))
    const j1 = Math.min(NB - 1, Math.floor((Math.max(az, ez) + pad - bz0) / BUCKET))
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) lists[j * NB + i].push(q)
  })
  let items = 0
  for (let b = 0; b < lists.length; b++) {
    t.bucketStart[b] = items
    items += lists[b].length
  }
  t.bucketStart[lists.length] = items
  t.bucketItems = new Int32Array(items)
  let at = 0
  for (const list of lists) for (const q of list) t.bucketItems[at++] = q
  return t
}

// --- queries ---------------------------------------------------------------------------------------

/**
 * Values of one creek segment, from point `a` to the next point downstream `b`, each read from the tile that owns it.
 * Layout (18 numbers): `[ax, az, atx, atz, aSurface, aWidth, aDepth, aArea, bx, bz, btx, btz, bSurface, bWidth, bDepth,
 * bArea, aRunning, bRunning]`. A creek that ends in a pit ends at `a` (b = a); one that runs into a river or the sea
 * ends at its mouth, where that water begins, at its level; a tributary ends at the bank of the creek it joins, with
 * its own width and heading.
 */
export const SEGMENT_STRIDE = 18

function segment(world: World, tile: CreekTile, q: number, out: Float64Array, o = 0): void {
  const { cs, cells: N } = cacheOf(world).l
  out[o] = tile.px[q]
  out[o + 1] = tile.pz[q]
  out[o + 2] = tile.tx[q]
  out[o + 3] = tile.tz[q]
  out[o + 4] = tile.surface[q]
  out[o + 5] = tile.width[q]
  out[o + 6] = tile.depth[q]
  out[o + 7] = tile.area[q]
  for (let k = 0; k < 8; k++) out[o + 8 + k] = out[o + k]
  out[o + 16] = out[o + 17] = tile.running[q]
  const end = tile.end[q]
  if (end === CreekEnd.Sink) return
  const cell = tile.cell[q]
  const gx = tile.x * N + (cell % N) + DC[tile.dir[q]]
  const gz = tile.z * N + Math.floor(cell / N) + DR[tile.dir[q]]
  if (end === CreekEnd.Water) {
    const m = tile.mouth[q]
    out[o + 8] = out[o] + (gx * cs - out[o]) * m
    out[o + 9] = out[o + 1] + (gz * cs - out[o + 1]) * m
    out[o + 12] = Math.min(tile.surface[q], tile.joins[q])
    return
  }
  const ox = Math.floor(gx / N)
  const oz = Math.floor(gz / N)
  const owner = ox === tile.x && oz === tile.z ? tile : creekTile(world, ox, oz)
  const r = owner.index[(gz - oz * N) * N + (gx - ox * N)]
  if (r < 0) {
    // The owner does not continue this creek (its context differs): end at the lattice point, level.
    out[o + 8] = gx * cs
    out[o + 9] = gz * cs
    return
  }
  out[o + 12] = Math.min(tile.surface[q], owner.surface[r])
  if (tile.side[q]) {
    // A tributary stops at the bank of the creek it joins, so their water does not overlap.
    const len = Math.hypot(owner.px[r] - out[o], owner.pz[r] - out[o + 1])
    const keep = len > 0 ? Math.max(0, 1 - owner.width[r] / 2 / len) : 0
    out[o + 8] = out[o] + (owner.px[r] - out[o]) * keep
    out[o + 9] = out[o + 1] + (owner.pz[r] - out[o + 1]) * keep
    return
  }
  out[o + 8] = owner.px[r]
  out[o + 9] = owner.pz[r]
  out[o + 10] = owner.tx[r]
  out[o + 11] = owner.tz[r]
  out[o + 13] = owner.width[r]
  out[o + 14] = owner.depth[r]
  out[o + 15] = owner.area[r]
  out[o + 17] = owner.running[r]
}

/**
 * Every creek segment starting in tile (`x`, `z`), {@link SEGMENT_STRIDE} numbers each (see the layout there). For
 * drawing creeks; builds the tile (and the neighbours its creeks run into) on this thread if needed.
 */
export function creekSegments(world: World, x: number, z: number): Float64Array {
  const tile = creekTile(world, x, z)
  const out = new Float64Array(tile.count * SEGMENT_STRIDE)
  for (let q = 0; q < tile.count; q++) segment(world, tile, q, out, q * SEGMENT_STRIDE)
  return out
}

/**
 * The ponds of creek tile (`x`, `z`) as squares of the lattice that touch them, flat at the pond's water level:
 * `[x0, z0, x1, z1, level]` per square, in local metres. Drawn there, a pond's water meets its shore wherever the
 * ground rises above it (every square lies inside the tile's core, so no two tiles draw the same water).
 */
export function pondSquares(world: World, x: number, z: number): Float64Array {
  const tile = creekTile(world, x, z)
  const { cs, cells: N } = cacheOf(world).l
  const level = new Map<number, number>()
  for (let i = 0; i < N * N; i++) {
    const l = tile.pond[i]
    if (Number.isNaN(l)) continue
    const c = i % N
    const r = (i - c) / N
    // The four squares round the pond point (cells are inside the core, so is every square).
    for (const sq of [(r - 1) * N + c - 1, (r - 1) * N + c, r * N + c - 1, r * N + c])
      level.set(sq, Math.max(level.get(sq) ?? -Infinity, l))
  }
  const out = new Float64Array(level.size * 5)
  let o = 0
  for (const [sq, l] of [...level].sort((a, b) => a[0] - b[0])) {
    const c = sq % N
    const r = (sq - c) / N
    out[o++] = (x * N + c) * cs
    out[o++] = (z * N + r) * cs
    out[o++] = (x * N + c + 1) * cs
    out[o++] = (z * N + r + 1) * cs
    out[o++] = l
  }
  return out
}

const seg = new Float64Array(SEGMENT_STRIDE)
const best = new Float64Array(SEGMENT_STRIDE)

/**
 * The nearest creek to local (x, z) (the flat world, or the world's `origin` frame on a planet): its distance, size,
 * bed, water surface, catchment and flow direction. `distance` is `Infinity` where no creek's riparian strip reaches,
 * or when creeks are off. Builds the creek tiles it needs on this thread if no one has built them yet.
 */
export function creekAt(world: World, x: number, z: number, out: CreekSample = createCreekSample()): CreekSample {
  out.distance = Infinity
  out.width = 0
  out.depth = 0
  out.bed = NaN
  out.surface = NaN
  out.area = 0
  out.flowX = 0
  out.flowZ = 0
  out.slope = 0
  out.riparian = 0
  out.running = 0
  const o = world.options.creeks
  if (!o.enabled) return out
  const { cs, cells: N, margin, buckets: NB, reach } = cacheOf(world).l
  const size = N * cs
  let nearest = reach
  let t = 0
  for (let tz = Math.floor((z - margin) / size); tz <= Math.floor((z + margin) / size); tz++)
    for (let tx = Math.floor((x - margin) / size); tx <= Math.floor((x + margin) / size); tx++) {
      const bi = Math.floor((x - (tx * size - margin)) / BUCKET)
      const bj = Math.floor((z - (tz * size - margin)) / BUCKET)
      if (bi < 0 || bj < 0 || bi >= NB || bj >= NB) continue
      const tile = creekTile(world, tx, tz)
      const b = bj * NB + bi
      for (let m = tile.bucketStart[b]; m < tile.bucketStart[b + 1]; m++) {
        const q = tile.bucketItems[m]
        // Cheap reject before resolving the segment's far end.
        if (Math.abs(tile.px[q] - x) > nearest + 3 * cs || Math.abs(tile.pz[q] - z) > nearest + 3 * cs) continue
        segment(world, tile, q, seg)
        const abx = seg[8] - seg[0]
        const abz = seg[9] - seg[1]
        const len2 = abx * abx + abz * abz
        const u = len2 > 0 ? clamp(((x - seg[0]) * abx + (z - seg[1]) * abz) / len2, 0, 1) : 0
        const d = Math.hypot(x - seg[0] - abx * u, z - seg[1] - abz * u)
        if (d >= nearest) continue
        nearest = d
        t = u
        best.set(seg)
      }
    }
  if (nearest >= reach) return out
  const mix = (k: number) => best[k] + (best[k + 8] - best[k]) * t
  out.distance = nearest
  out.width = mix(5)
  out.depth = mix(6)
  out.surface = mix(4)
  out.running = best[16] + (best[17] - best[16]) * t
  out.bed = out.surface - clamp(o.fill, 0, 1) * out.running * out.depth
  out.area = mix(7)
  const fx = best[8] - best[0]
  const fz = best[9] - best[1]
  const len = Math.hypot(fx, fz)
  if (len > 0) {
    out.flowX = fx / len
    out.flowZ = fz / len
    out.slope = Math.max(0, (best[4] - best[12]) / len)
  } else {
    const tl = Math.hypot(best[2], best[3]) || 1
    out.flowX = best[2] / tl
    out.flowZ = best[3] / tl
  }
  const [narrow, wide] = o.riparian
  const span = Math.log(Math.max(1.0001, o.maxArea / o.sourceArea))
  out.riparian = (narrow + (wide - narrow) * clamp(Math.log(out.area / o.sourceArea) / span, 0, 1)) / 2
  if (nearest >= Math.max(out.riparian, gullyReach(out.width, out.depth, o))) Object.assign(out, NONE)
  return out
}

const NONE = createCreekSample()

/** How far from a creek's centreline its gully walls can cut: up to where the deepest allowed cut meets the ground. */
function gullyReach(width: number, depth: number, o: CreekOptions): number {
  return width / 2 + (depth + o.maxBreach + 1) / Math.max(0.05, o.bankSlope)
}

/** What {@link carveCreek} did to one sample. */
export interface CreekCarve {
  /** Ground height after the cut. */
  height: number
  /** Creek water surface here, or NaN outside the channel. */
  surface: number
  /** 0…1 wet ground: 1 in a running creek's channel, fading out over its banks. */
  wet: number
  /** 0…1 dry wash bed: 1 in a dry channel, fading out over its banks. */
  wash: number
}

const carve: CreekCarve = { height: 0, surface: NaN, wet: 0, wash: 0 }
const near = createCreekSample()
const local: [number, number] = [0, 0]

/** Ground at height `h`, `d` metres from creek `c`'s centreline, after its channel is cut in at full resolution. */
function channelCut(c: CreekSample, o: CreekOptions, d: number, h: number): number {
  const half = c.width / 2
  const bank = c.bed + c.depth
  // Gully walls rise from the banks into higher ground, up to where the deepest allowed cut meets the terrain.
  const reach = gullyReach(c.width, c.depth, o)
  if (d >= reach) return h
  const cut = Math.min(
    h,
    d < half ? c.bed + c.depth * smoothstep(0, half, d) : bank + (d - half) * Math.max(0.05, o.bankSlope)
  )
  // Inside the channel the floor also fills dips below the bed (the water sits on it), fading out by the banks.
  const fillIn = Math.max(0, c.bed - h) * (1 - smoothstep(half * 0.5, half, d))
  return h + (cut - h) * smoothstep(reach, reach * 0.7, d) + fillIn
}

/**
 * Tent-weighted mean, over [d − k, d + k] across creek `c`, of what {@link channelCut} takes out of level ground at `h`
 * (negative where it fills). Only the channel and its gully walls cut: 32 midpoint steps over their part of the window.
 */
function meanCut(c: CreekSample, o: CreekOptions, d: number, h: number, k: number, reach: number): number {
  const lo = Math.max(-k, -reach - d)
  const hi = Math.min(k, reach - d)
  if (hi <= lo) return 0
  const dt = (hi - lo) / 32
  let cut = 0
  for (let i = 0; i < 32; i++) {
    const t = lo + (i + 0.5) * dt
    cut += (1 - Math.abs(t) / k) * (h - channelCut(c, o, Math.abs(d + t), h))
  }
  return (cut * dt) / k
}

/**
 * Cuts the creek channel at a base-surface point (planet-centred on a planet) into raw elevation `h`, for
 * `World.sampleAt`. Band limited: the full-resolution cut is averaged across the creek over `3 · spacing − width / 2`
 * metres either side, so a channel the mesh's vertices cannot draw becomes a shallow trough about six vertex `spacing`s
 * wide (three of a geomorphed mesh's) that takes out the same cross-section, with no crease for the vertex grid to
 * break into a sawtooth; a channel already that wide stays as cut. The trough may not reach the water surface: `Rivers`
 * lifts far creek ribbons over it. Returns null where no channel reaches.
 */
export function carveCreek(
  world: World,
  px: number,
  py: number,
  pz: number,
  h: number,
  spacing: number
): CreekCarve | null {
  const o = world.options.creeks
  if (building || !o.enabled || spacing > 4 * o.maxWidth || !creekLocal(world, px, py, pz, local)) return null
  const c = creekAt(world, local[0], local[1], near)
  if (c.distance === Infinity) return null
  const d = c.distance
  const reach = gullyReach(c.width, c.depth, o)
  const k = Math.max(0, 3 * spacing - c.width / 2)
  const w = Math.max(c.width, 3 * spacing)
  const half = w / 2
  if (d >= Math.max(half + 1.5, reach + k)) return null
  carve.height = k > 0 ? h - meanCut(c, o, d, h, k, reach) : channelCut(c, o, d, h)
  carve.surface = d < half && c.running > 0 ? c.surface : NaN
  // Widened channels are less wet (about the same wet area across the creek at every level of detail).
  const channel = smoothstep(half + 1.5, half, d) * Math.min(1, (c.width + 3) / (w + 3))
  carve.wet = channel * c.running
  carve.wash = channel * (1 - c.running)
  return carve
}

/** What {@link wetlandAt} knows about one point. */
export interface WetlandSample {
  /** 0…1 marsh: wet hollows in wet country, and the shores of ponds (0 while creeks are off). */
  marsh: number
  /** Water level of a pond here, or NaN; its water lies wherever the ground is below it. */
  pond: number
}

/** Creates an empty {@link WetlandSample}. */
export function createWetlandSample(): WetlandSample {
  return { marsh: 0, pond: NaN }
}

/**
 * Marsh and ponds at local (x, z), from the creek tiles' 16 m lattice (bilinear marsh; a pond's level on every
 * lattice square touching it). Hollows in wet country are marsh; one deep enough, wholly inside one tile's core and
 * not drained by a creek holds a pond with a marsh shore. Arid hollows stay dry. Builds the creek tiles it needs on
 * this thread if no one has built them yet.
 */
export function wetlandAt(
  world: World,
  x: number,
  z: number,
  out: WetlandSample = createWetlandSample()
): WetlandSample {
  out.marsh = 0
  out.pond = NaN
  if (building || !world.options.creeks.enabled) return out
  const { cs, cells: N } = cacheOf(world).l
  const fx = x / cs
  const fz = z / cs
  const gx = Math.floor(fx)
  const gz = Math.floor(fz)
  const u = fx - gx
  const v = fz - gz
  for (let k = 0; k < 4; k++) {
    const cx = gx + (k & 1)
    const cz = gz + (k >> 1)
    const tx = Math.floor(cx / N)
    const tz = Math.floor(cz / N)
    const tile = creekTile(world, tx, tz)
    const i = (cz - tz * N) * N + (cx - tx * N)
    out.marsh += ((k & 1 ? u : 1 - u) * (k >> 1 ? v : 1 - v) * tile.marsh[i]) / 255
    const level = tile.pond[i]
    if (!Number.isNaN(level) && !(out.pond >= level)) out.pond = level
  }
  return out
}

const wl = createWetlandSample()

/**
 * {@link wetlandAt} at a base-surface point (planet-centred on a planet), for `World.sampleAt`; null where it is not
 * sampled (creeks off, beyond a planet's creek frame, or a mesh too coarse for creeks: the same band limit as
 * {@link carveCreek}).
 */
export function wetlandAtPoint(
  world: World,
  px: number,
  py: number,
  pz: number,
  spacing: number
): WetlandSample | null {
  const o = world.options.creeks
  if (building || !o.enabled || spacing > 4 * o.maxWidth || !creekLocal(world, px, py, pz, local)) return null
  return wetlandAt(world, local[0], local[1], wl)
}

const _p: [number, number, number] = [0, 0, 0]

/**
 * Creek coordinates (local x, z, as {@link creekAt} takes them) of a point (planet-centred on a planet; any height),
 * into `out`. On a planet they are the world's main frame's (`LocalFrame.localOf`), within 60° of `origin`: false
 * beyond. The way back is `world.frame.basePoint(x, z)`, scaled to the radius plus a height.
 */
export function creekLocal(world: World, px: number, py: number, pz: number, out: [number, number]): boolean {
  if (world.options.surface !== 'sphere') {
    out[0] = px
    out[1] = pz
    return true
  }
  const f = world.frame
  const up = px * f.up[0] + py * f.up[1] + pz * f.up[2]
  if (up < FRAME_REACH * Math.hypot(px, py, pz)) return false
  _p[0] = px
  _p[1] = py
  _p[2] = pz
  f.localOf(_p, out)
  return true
}

// --- worker pool -----------------------------------------------------------------------------------

/** Request of {@link CREEK_JOB}: one creek tile of the world shared under `world` (see `SharedWorld`). */
export interface CreekJob {
  world: string
  x: number
  z: number
}

/** Builds one creek tile in a worker ({@link buildCreekTile}); its arrays come back transferred. */
export const CREEK_JOB = jobKind<CreekJob, CreekTile>('biomes.creek')

/** The buffers of a tile, for a transfer list. */
export function creekTileBuffers(t: CreekTile): ArrayBuffer[] {
  return [
    t.index,
    t.cell,
    t.px,
    t.pz,
    t.tx,
    t.tz,
    t.surface,
    t.width,
    t.depth,
    t.area,
    t.dir,
    t.end,
    t.joins,
    t.mouth,
    t.running,
    t.side,
    t.marsh,
    t.pond,
    t.bucketStart,
    t.bucketItems
  ].map((a) => a.buffer as ArrayBuffer)
}

/** Options for {@link CreekTiles}. */
export interface CreekTilesOptions {
  /** The world whose creeks to build. */
  world: World
  /** The page's shared worker pool, whose workers serve `threejs-biomes/worker`. Without one, tiles build in place. */
  pool?: WorldWorkers
}

let creekShares = 0

/**
 * Builds a world's creek tiles ahead on the shared worker pool and adds them to the world's cache on this thread, so
 * `creekAt`, `sampleAt` and the cover field read them instead of routing here. Results are the same either way; this
 * only moves the work off the main thread.
 *
 * @example
 * ```ts
 * const creeks = new CreekTiles({ world, pool })
 * await creeks.request(camera.position.x, camera.position.z, 1500)
 * ```
 */
export class CreekTiles {
  /** The world whose creeks it builds. */
  readonly world: World
  private readonly pool: WorldWorkers | null
  private readonly shareKey = `biomes.creeks#${++creekShares}`
  private waiting = new Map<number, Promise<void>>()
  private gen = 0
  private unsubscribe: () => void

  constructor({ world, pool }: CreekTilesOptions) {
    this.world = world
    this.pool = pool?.size ? pool : null
    this.share()
    this.unsubscribe = world.onChange(() => {
      for (const k of this.waiting.keys()) this.pool?.cancel(this.jobKey(k))
      this.waiting.clear()
      this.gen++
      this.share()
    })
  }

  /** Tile width, metres. */
  get tileSize(): number {
    const { cs, cells } = layout(this.world.options.creeks)
    return cs * cells
  }

  /**
   * Builds every creek tile within `radius` of local (x, z), nearest first, and cancels waiting ones farther than
   * `radius` plus a tile. Resolves once all of them are in the world's cache. Does nothing while creeks are off.
   */
  request(x: number, z: number, radius: number): Promise<void> {
    const world = this.world
    if (!world.options.creeks.enabled) return Promise.resolve()
    const ts = this.tileSize
    for (const k of [...this.waiting.keys()]) {
      const tx = Math.floor(k / 65536) - 32768
      const tz = (k % 65536) - 32768
      if (tileDistance(tx, tz, ts, x, z) <= radius + ts) continue
      this.waiting.delete(k)
      this.pool?.cancel(this.jobKey(k))
    }
    const jobs: Promise<void>[] = []
    for (let tz = Math.floor((z - radius) / ts); tz <= Math.floor((z + radius) / ts); tz++)
      for (let tx = Math.floor((x - radius) / ts); tx <= Math.floor((x + radius) / ts); tx++) {
        const d = tileDistance(tx, tz, ts, x, z)
        if (d > radius || hasCreekTile(world, tx, tz)) continue
        if (!this.pool) {
          creekTile(world, tx, tz)
          continue
        }
        const k = key(tx, tz)
        let job = this.waiting.get(k)
        if (!job) {
          const gen = this.gen
          job = this.pool
            .run(CREEK_JOB, { world: this.shareKey, x: tx, z: tz }, { key: this.jobKey(k), priority: d })
            .then(
              (tile) => {
                if (this.waiting.get(k) === job) this.waiting.delete(k)
                if (gen === this.gen) addCreekTile(world, tile)
              },
              (err) => {
                if (this.waiting.get(k) === job) this.waiting.delete(k)
                if (!isJobCancelled(err)) throw err
              }
            )
          this.waiting.set(k, job)
        }
        jobs.push(job)
      }
    return Promise.all(jobs).then(() => {})
  }

  /** Cancels waiting jobs and stops following the world (built tiles stay in its cache). */
  dispose(): void {
    this.unsubscribe()
    for (const k of this.waiting.keys()) this.pool?.cancel(this.jobKey(k))
    this.waiting.clear()
    this.gen++
    this.pool?.share(this.shareKey, undefined)
  }

  private share() {
    this.pool?.share(this.shareKey, { options: this.world.options, version: this.world.version })
  }

  private jobKey(k: number): string {
    return `${this.shareKey}@${this.gen}:${k}`
  }
}

function tileDistance(tx: number, tz: number, ts: number, x: number, z: number): number {
  return Math.hypot(Math.max(tx * ts - x, 0, x - (tx + 1) * ts), Math.max(tz * ts - z, 0, z - (tz + 1) * ts))
}
