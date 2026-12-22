import {
  createFarmlandSample,
  createSample,
  farmlandAt,
  hash4,
  isJobCancelled,
  jobKind,
  smoothstep,
  type LandUse,
  type LandUseSample,
  type SharedWorld,
  type World,
  type WorldWorkers
} from 'threejs-biomes'
import { CROPS, DEFAULT_FARM, type Crop, type Field, type FarmOptions } from './farm.ts'
import { fieldGeometry } from './field-mesh.ts'
import type { MeshData } from './mesh-builder.ts'
import { CorridorHash, networkFor, type CorridorSample, type NetworkRegions } from './network-regions.ts'
import { resolvePopulationOptions, type PopulationInput } from './population-model.ts'
import type { NetworkType } from './population-network.ts'

/** How far each settlement farms (see {@link SettlementLandUse}). */
export interface FarmingOptions {
  /** Farmland each person lives from, m²: sets the farming radius beyond the built-up edge. */
  perPerson: number
  /** Smallest farming radius beyond the built-up edge (farmsteads, hamlets), metres. */
  min: number
  /** Largest farming radius beyond the built-up edge (towns, cities), metres. */
  max: number
}

/** Default farming: 0.25 ha per person, 350 m to 5 km beyond the built-up edge. */
export const DEFAULT_FARMING: FarmingOptions = { perPerson: 2500, min: 350, max: 5000 }

/** Options of {@link SettlementLandUse}. */
export interface SettlementLandUseOptions {
  /** Population settings (seed, densities, network): the same as the page's `NetworkTiles`. */
  population?: PopulationInput
  /** Farming radius settings. */
  farming?: Partial<FarmingOptions>
  /**
   * Corridor kinds whose cleared strip opens the canopy (default all but tracks: tracks clear 6 m of ground under a
   * closed canopy; see {@link SettlementLandUse.corridorAt} for the ground).
   */
  open?: NetworkType[]
  /** The page's worker pool (serving `threejs-city/worker`): {@link SettlementLandUse.request} loads areas on it. */
  pool?: WorldWorkers
}

/** {@link SettlementLandUse.data}: plain settings a worker rebuilds it from. */
export interface SettlementLandUseData {
  population: PopulationInput
  farming: FarmingOptions
  open: NetworkType[]
}

/** One area of land use, plain data (what {@link LAND_USE_JOB} returns). */
export interface LandUseArea {
  /** `[x0, z0, x1, z1]` of every corridor segment that can reach the area. */
  segments: Float64Array
  /** Kind of each segment, as an index into {@link CORRIDOR_KINDS}. */
  kinds: Uint8Array
  /** `[x, z, built-up radius, farming radius]` of every settlement whose farming radius can reach the area. */
  farms: Float64Array
}

/** Corridor kinds in {@link LandUseArea.kinds} order. */
export const CORRIDOR_KINDS: readonly NetworkType[] = ['highway', 'road', 'track', 'rail', 'powerline']

/** Request of {@link LAND_USE_JOB}: one area (`x`, `z` in {@link LAND_USE_AREA} units) of a land use. */
export interface LandUseJob {
  /** Key the world is shared under. */
  world: string
  data: SettlementLandUseData
  x: number
  z: number
}

/** Builds one {@link LandUseArea} in a worker. */
export const LAND_USE_JOB = jobKind<LandUseJob, LandUseArea>('city.landUse')

/** Width of a land use area, metres (one 16 m cover lattice tile). */
export const LAND_USE_AREA = 1024

const CLASSES = ['city', 'town', 'village', 'hamlet', 'farmstead'] as const

interface Area {
  hash: CorridorHash
  farms: Float64Array
}

let shares = 0

/**
 * Land use from the settlement network, for the cover field (`world.landUse = new SettlementLandUse(world, …)`):
 * corridors clear tree crowns across their width (highway 40 m, road 20 m, rail 25 m, power line 40 m; tracks keep a
 * closed canopy), and every settlement farms the land within its farming radius (its built-up radius plus room for
 * `farming.perPerson` m² per person), most near it, fading out at the radius. Which parcels are farmed, and as what,
 * is the cover field's `farmlandAt`.
 *
 * It reads 1 km areas of corridor segments and settlements. On the main thread, {@link request} builds them on the
 * pool (`CoverLattice.request` calls it); an area read before it arrives is built on this thread, to the same values.
 * In a worker the same object is rebuilt from {@link data} and builds its areas in place.
 */
export class SettlementLandUse implements LandUse {
  /** Plain settings a worker rebuilds this from. */
  readonly data: SettlementLandUseData
  private readonly world: World
  private readonly pool: WorldWorkers | null
  private readonly open: Set<string>
  private readonly widths: Record<NetworkType, number>
  private areas = new Map<string, Area>()
  private waiting = new Map<string, Promise<void>>()
  private readonly shareKey = `city.landUse#${++shares}`
  private readonly corridor: CorridorSample = { kind: null, distance: Infinity, width: 0 }
  private readonly farm = createFarmlandSample()
  private gen = 0
  private unsubscribe = () => {}

  constructor(world: World, options: SettlementLandUseOptions = {}) {
    this.world = world
    this.data = {
      population: options.population ?? {},
      farming: { ...DEFAULT_FARMING, ...options.farming },
      open: options.open ?? ['highway', 'road', 'rail', 'powerline']
    }
    this.open = new Set(this.data.open)
    this.widths = resolvePopulationOptions(this.data.population).network.widths
    this.pool = options.pool?.size ? options.pool : null
    if (this.pool) {
      this.share()
      this.unsubscribe = world.onChange(() => {
        this.clear()
        this.share()
      })
    }
  }

  /** Cleared corridor strips and farming pressure at local (x, z). */
  at(x: number, z: number, out: LandUseSample): LandUseSample {
    const a = this.area(x, z)
    const c = a.hash.at(x, z, this.corridor)
    out.cleared = c.kind && c.distance < c.width / 2 && this.open.has(c.kind) ? 1 : 0
    out.farming = farming(a.farms, x, z)
    return out
  }

  /** The corridor at local (x, z): kind, distance to its centre line and cleared width (as `NetworkRegions`). */
  corridorAt(x: number, z: number, out: CorridorSample = { kind: null, distance: Infinity, width: 0 }): CorridorSample {
    return this.area(x, z).hash.at(x, z, out)
  }

  /**
   * Whether a scattered plant at local (x, z) stands in a clearing: a tall one (a tree) on any corridor's cleared
   * strip (a track's too: the canopy closes over it from trunks either side) or on arable fields; a small one (shrubs,
   * understory, rocks) on any strip but a power line's (grass and low scrub grow there) and on any farmland.
   */
  clears(x: number, z: number, tall: boolean): boolean {
    const c = this.area(x, z).hash.at(x, z, this.corridor)
    if (c.kind && c.distance < c.width / 2 && (tall || c.kind !== 'powerline')) return true
    const kind = farmlandAt(this.world, x, z, this.farm).kind
    return tall ? kind === 'fields' : kind !== null
  }

  /** Loads the areas within `radius` of local (x, z) on the pool (nearest first) and drops those far beyond it. */
  request(x: number, z: number, radius: number): Promise<void> {
    const pool = this.pool
    if (!pool) return Promise.resolve()
    const A = LAND_USE_AREA
    for (const key of [...this.areas.keys(), ...this.waiting.keys()]) {
      const [ax, az] = key.split(',').map(Number)
      if (Math.hypot((ax + 0.5) * A - x, (az + 0.5) * A - z) <= radius + 2 * A) continue
      this.areas.delete(key)
      if (this.waiting.delete(key)) pool.cancel(this.jobKey(key))
    }
    const jobs: Promise<void>[] = []
    for (let az = Math.floor((z - radius) / A); az <= Math.floor((z + radius) / A); az++)
      for (let ax = Math.floor((x - radius) / A); ax <= Math.floor((x + radius) / A); ax++) {
        const key = `${ax},${az}`
        const d = Math.hypot((ax + 0.5) * A - x, (az + 0.5) * A - z)
        if (d > radius + A || this.areas.has(key)) continue
        let job = this.waiting.get(key)
        if (!job) {
          const gen = this.gen
          job = pool
            .run(
              LAND_USE_JOB,
              { world: this.shareKey, data: this.data, x: ax, z: az },
              { key: this.jobKey(key), priority: d }
            )
            .then(
              (area) => {
                if (gen !== this.gen || this.waiting.get(key) !== job) return
                this.waiting.delete(key)
                if (!this.areas.has(key)) this.areas.set(key, toArea(area, this.widths))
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
    return Promise.all(jobs).then(() => {})
  }

  /** Drops every area and stops following the world. */
  dispose(): void {
    this.unsubscribe()
    this.clear()
    this.pool?.share(this.shareKey, undefined)
  }

  private area(x: number, z: number): Area {
    const ax = Math.floor(x / LAND_USE_AREA)
    const az = Math.floor(z / LAND_USE_AREA)
    const key = `${ax},${az}`
    let a = this.areas.get(key)
    if (!a) {
      // ponytail: whole-cache reset when full (workers); main-thread areas are trimmed by `request`.
      if (this.areas.size >= 256) this.areas.clear()
      a = toArea(buildLandUseArea(networkFor(this.world, this.data.population), this.data, ax, az), this.widths)
      this.areas.set(key, a)
    }
    return a
  }

  private clear() {
    for (const key of this.waiting.keys()) this.pool?.cancel(this.jobKey(key))
    this.waiting.clear()
    this.areas.clear()
    this.gen++
  }

  private share() {
    const shared: SharedWorld = { options: this.world.options, version: this.world.version }
    this.pool?.share(this.shareKey, shared)
  }

  private jobKey(area: string): string {
    return `${this.shareKey}@${this.gen}:${area}`
  }
}

/** Rebuilds a {@link SettlementLandUse} from its `data` in a worker (`setLandUseFactory(landUseFactory)`). */
export function landUseFactory(world: World, data: unknown): SettlementLandUse {
  return new SettlementLandUse(world, data as SettlementLandUseData)
}

/**
 * The corridor segments and farming settlements of area (`ax`, `az`) ({@link LAND_USE_AREA} units): what
 * {@link LAND_USE_JOB} runs, and what a {@link SettlementLandUse} builds in place.
 */
export function buildLandUseArea(
  engine: NetworkRegions,
  data: SettlementLandUseData,
  ax: number,
  az: number
): LandUseArea {
  const A = LAND_USE_AREA
  const x0 = ax * A,
    z0 = az * A
  const cx = x0 + A / 2,
    cz = z0 + A / 2
  const o = engine.options
  const pad = Math.max(...CORRIDOR_KINDS.map((k) => o.network.widths[k]))
  const segments: number[] = []
  const kinds: number[] = []
  for (const l of engine.linksNear(cx, cz, A * Math.SQRT1_2 + pad)) {
    const kind = CORRIDOR_KINDS.indexOf(l.type)
    for (let i = 1; i < l.points.length; i++) {
      const [px, pz] = l.points[i - 1],
        [qx, qz] = l.points[i]
      if (Math.max(px, qx) < x0 - pad || Math.min(px, qx) > x0 + A + pad) continue
      if (Math.max(pz, qz) < z0 - pad || Math.min(pz, qz) > z0 + A + pad) continue
      segments.push(px, pz, qx, qz)
      kinds.push(kind)
    }
  }
  const farms: number[] = []
  const f = data.farming
  const density = Math.max(1e-6, o.urbanDensity) / 1e6
  CLASSES.forEach((cls, t) => {
    // The largest place of this class: its built-up radius plus its farming radius.
    const people = cls === 'farmstead' ? 10 : o.regions.people[cls] * Math.exp(0.5)
    const far = Math.sqrt(people / (Math.PI * density)) + farmRadius(people, f)
    for (const s of engine.settlementsNear(cx, cz, A * Math.SQRT1_2 + far, t, t)) {
      const reach = s.radius + farmRadius(s.population, f)
      if (Math.hypot(s.position[0] - cx, s.position[1] - cz) < A * Math.SQRT1_2 + reach)
        farms.push(s.position[0], s.position[1], s.radius, reach)
    }
  })
  return { segments: new Float64Array(segments), kinds: new Uint8Array(kinds), farms: new Float64Array(farms) }
}

// Farming radius beyond the built-up edge, metres.
function farmRadius(people: number, f: FarmingOptions): number {
  return Math.min(f.max, Math.max(f.min, Math.sqrt((f.perPerson * people) / Math.PI)))
}

// Farming pressure: 1 inside a settlement's built-up radius, easing to 0 at its farming radius; the strongest counts.
function farming(farms: Float64Array, x: number, z: number): number {
  let p = 0
  for (let i = 0; i < farms.length; i += 4) {
    const d = Math.hypot(x - farms[i], z - farms[i + 1])
    if (d < farms[i + 3]) p = Math.max(p, 1 - smoothstep(farms[i + 2], farms[i + 3], d))
  }
  return p
}

function toArea(a: LandUseArea, widths: Record<NetworkType, number>): Area {
  const hash = new CorridorHash(widths)
  const s = a.segments
  hash.add(
    Array.from(a.kinds, (k, i) => ({
      key: `${i}`,
      type: CORRIDOR_KINDS[k],
      from: '',
      to: '',
      points: [
        [s[i * 4], s[i * 4 + 1]],
        [s[i * 4 + 2], s[i * 4 + 3]]
      ] as [number, number][],
      length: 0
    }))
  )
  return { hash, farms: a.farms }
}

// --- drawing farmland ---------------------------------------------------------------------------

/** How farmland is drawn: the farm settings of its fields (crops by climate, colours, rows, gaps), plain data. */
export type FarmlandLook = Pick<
  FarmOptions,
  | 'crops'
  | 'cropMargin'
  | 'rowSpacing'
  | 'rowContrast'
  | 'tramlines'
  | 'colors'
  | 'yardColor'
  | 'fieldGap'
  | 'fieldOffset'
  | 'variation'
  | 'streaks'
  | 'headland'
> & {
  /** Field mesh grid step, metres. */
  step: number
}

/** Default {@link FarmlandLook}: `DEFAULT_FARM`'s fields on a 20 m grid. */
export const DEFAULT_FARMLAND_LOOK: FarmlandLook = { ...DEFAULT_FARM, step: 20 }

/** Request of {@link FARMLAND_JOB}: the fields of one square of farmland (`x`, `z` in `size` units). */
export interface FarmlandJob {
  /** Key the world is shared under, with its land use (`SharedWorld.landUse`). */
  world: string
  x: number
  z: number
  size: number
  look: FarmlandLook
}

/** Builds the field mesh of one square of farmland in a worker ({@link farmlandGeometry}). */
export const FARMLAND_JOB = jobKind<FarmlandJob, MeshData>('city.farmland')

/**
 * The farmland parcels (`farmlandAt` of the world's land use) whose centre is in the square at local (x0, z0) of
 * width `size`, as farm fields: arable parcels grow a crop that suits the climate, pasture and orchards are grass
 * (orchard trees come from the cover field). Each is inset by half `look.fieldGap` for its margin.
 */
export function farmlandFields(world: World, x0: number, z0: number, size: number, look: FarmlandLook): Field[] {
  const P = world.options.cover.farmland.parcel
  const fields: Field[] = []
  const seen = new Set<string>()
  const s = createSample(8)
  const gap = look.fieldGap / 2
  for (let i = Math.floor(x0 / P); i * P < x0 + size; i++)
    for (let j = Math.floor(z0 / P); j * P < z0 + size; j++)
      // A cell is one parcel or two or three strips: probing its thirds finds them all.
      for (let a = 0; a < 3; a++)
        for (let b = 0; b < 3; b++) {
          const f = farmlandAt(world, (i + (a + 0.5) / 3) * P, (j + (b + 0.5) / 3) * P)
          const [px0, pz0, px1, pz1] = f.parcel
          const key = `${px0},${pz0}`
          if (seen.has(key)) continue
          seen.add(key)
          const cx = (px0 + px1) / 2,
            cz = (pz0 + pz1) / 2
          if (!f.kind || cx < x0 || cx >= x0 + size || cz < z0 || cz >= z0 + size) continue
          let crop: Crop = 'pasture'
          if (f.kind === 'fields') {
            world.sample(cx, cz, s)
            const weights = CROPS.map((c) => (c === 'pasture' ? 0 : cropWeight(look, c, s.temperature, s.moisture)))
            const total = weights.reduce((x, y) => x + y, 0)
            let r = f.random * total
            crop = total > 0 ? (CROPS.find((_, k) => (r -= weights[k]) < 0) ?? 'fallow') : 'fallow'
          }
          const colors = look.colors[crop]
          const pick = hash4(px0 | 0, pz0 | 0, 7, 0)
          const wide = px1 - px0 >= pz1 - pz0
          fields.push({
            id: fields.length,
            polygon: [
              [px0 + gap, pz0 + gap],
              [px1 - gap, pz0 + gap],
              [px1 - gap, pz1 - gap],
              [px0 + gap, pz1 - gap]
            ],
            crop,
            rows: wide ? [1, 0] : [0, 1],
            rowSpacing: look.rowSpacing[crop],
            contour: false,
            color: colors[pick % colors.length]
          })
        }
  return fields
}

/** Ground-hugging field mesh of {@link farmlandFields} (positions in local metres; see `fieldGeometry`). */
export function farmlandGeometry(world: World, x0: number, z0: number, size: number, look: FarmlandLook): MeshData {
  const fields = farmlandFields(world, x0, z0, size, look)
  const ground = (x: number, z: number) => world.frame.height(x, z)
  return fieldGeometry({ fields, apron: [] }, [0, 0], ground, { ...look, offset: look.fieldOffset })
}

// A crop's weight in this climate (as farmsteads choose theirs).
function cropWeight(look: FarmlandLook, crop: Crop, t: number, m: number): number {
  const r = look.crops[crop]
  const fit = (x: number, [lo, hi]: [number, number], margin: number) =>
    Math.max(0, 1 - Math.max(lo - x, x - hi, 0) / Math.max(1e-6, margin))
  return r.weight * fit(t, r.temperature, look.cropMargin[0]) * fit(m, r.moisture, look.cropMargin[1])
}
