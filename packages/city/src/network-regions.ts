import { getHexagonAreaAvg } from 'h3-js'
import type { LocalFrame, World } from 'threejs-biomes'
import { HexGrid } from './hex.ts'
import {
  createSiteSample,
  createWorldSample,
  hash01,
  resolvePopulationOptions,
  sampleSite,
  seedOf,
  type PopulationInput,
  type PopulationOptions,
  type RegionClass,
  type Settlement
} from './population-model.ts'
import { chaikin, polylineLength, proximityPairs, routeCells, type NetworkType } from './population-network.ts'

/** One link of the tile-able network: a road, track, railway or power line between two settlements. */
export interface NetworkLink {
  /** Stable name: kind and both ends (the same from every region and worker). */
  key: string
  /** Kind of link. */
  type: NetworkType
  /** Fine cell (`Settlement.cell`) of one end. */
  from: string
  /** Fine cell of the other end. */
  to: string
  /** Polyline in local `[x, z]`, metres, from `from`'s position to `to`'s. */
  points: [number, number][]
  /** Polyline length, metres. */
  length: number
}

/** What one region (or trunk tile) of the network holds. */
export interface RegionNetwork {
  /** H3 cell of the region. */
  region: string
  /** `'local'`: settlements, roads and tracks of a region; `'trunk'`: highways, rail and power lines of a trunk tile. */
  level: 'local' | 'trunk'
  /** Settlements whose position is in the region (local: every class; trunk: towns and cities). */
  settlements: Settlement[]
  /** Links with an end in the region: a link between two regions is in both, identical. */
  links: NetworkLink[]
}

/** What {@link NetworkRegions.corridorAt} and {@link CorridorHash.at} return. */
export interface CorridorSample {
  /** Kind of the nearest corridor (the one whose cleared strip the point is deepest in), or `null` if none is near. */
  kind: NetworkType | null
  /** Distance from the point to that corridor's centre line, metres (`Infinity` if none). */
  distance: number
  /** Its cleared width, metres (`0` if none): the point is cleared when `distance < width / 2`. */
  width: number
}

const CLASSES: readonly RegionClass[] = ['city', 'town', 'village', 'hamlet', 'farmstead']
const TYPES: readonly NetworkType[] = ['highway', 'road', 'track', 'rail', 'powerline']
/** Trunk nodes are the first tiers: cities and towns. */
const TRUNK_TIERS = 2
/** Seeded spots tried per candidate site (more for rarer, bigger places). */
const TRIES = [9, 9, 7, 5, 3]
/** Region cells are slightly irregular: the disk that surely covers one, in average edges. */
const COVER = 2

/**
 * The settlement network built region by region: settlements, roads, tracks, railways and power lines from local
 * rules only, so any region builds the same anywhere, in any order, on any worker, with no disk-wide pass.
 *
 * - **Settlements:** each class has an average density. Its candidate sites are the cells of the coarsest H3
 *   resolution with at most one site per cell; a cell holds one with the probability that gives the density, at the
 *   most habitable of a few seeded spots inside it, unless that spot is uninhabitable or inside the market area of a
 *   larger place nearby (Christaller). Its people come from its class, seeded per site.
 * - **Plan:** the relative neighbourhood graph ({@link proximityPairs}): local links (roads and tracks) between
 *   neighbouring settlements within `regions.maxLink`, plus a track from each farmstead to its nearest settlement;
 *   trunk links (highways between cities, roads between towns, rail, power lines) within `regions.trunkMaxLink`.
 * - **Routing:** A* over hex cells inside the ellipse around the link's ends, costed by slope² and water; local links
 *   on fine cells (`cellSize`), trunk links on ~2 km cells (`regions.trunkCellSize`). A route depends only on its
 *   ends and the ground in its ellipse, so regions on both sides of a border route a shared link identically.
 *
 * @example
 * ```ts
 * const network = new NetworkRegions(world, { seed: 11 })
 * const here = network.region(network.regionAt(0, 0))   // settlements and links of the region at the origin
 * network.corridorAt(120, -40)                          // { kind: 'road', distance: 6.2, width: 20 }
 * ```
 */
export class NetworkRegions {
  /** Resolved settings. */
  readonly options: PopulationOptions
  /** The hex index (and the frame local positions are in). */
  readonly grid: HexGrid
  /** H3 resolution of the fine (local routing) cells. */
  readonly fineRes: number
  /** H3 resolution of regions. */
  readonly regionRes: number
  /** H3 resolution of the trunk routing cells. */
  readonly trunkRes: number
  /** H3 resolution of trunk tiles (one coarser than regions). */
  readonly trunkRegionRes: number

  private readonly frame: LocalFrame
  private readonly world: World
  private readonly seed: number
  private readonly tierRes: number[] = []
  private readonly tierP: number[] = []
  private readonly avoid: Set<string>
  private readonly sites = new Map<string, Settlement | null>()
  private readonly ground = new Map<string, readonly [number, boolean]>()
  private readonly routes = new Map<string, NetworkLink>()
  private readonly built = new Map<string, RegionNetwork>()
  private readonly hash: CorridorHash
  private readonly s = createWorldSample()
  private readonly site = createSiteSample()
  private readonly c: [number, number] = [0, 0]

  /**
   * @param input Population settings; `seed`, `cellSize`, `habitability`, `minHabitability`, `jitter`,
   *   `urbanDensity`, `thresholds`, `network` and `regions` are used.
   * @param frame Local frame (default: `world.frameAt(...options.location)` or `world.frame`).
   */
  constructor(world: World, input: PopulationInput = {}, frame?: LocalFrame) {
    const o = (this.options = resolvePopulationOptions(input))
    this.world = world
    this.frame = frame ?? (o.location ? world.frameAt(o.location[0], o.location[1]) : world.frame)
    this.grid = new HexGrid(world, this.frame)
    this.seed = seedOf(o.seed)
    this.fineRes = this.grid.resolutionFor(o.cellSize)
    this.regionRes = Math.min(this.fineRes, this.grid.resolutionFor(o.regions.size))
    this.trunkRes = Math.min(this.fineRes, this.grid.resolutionFor(o.regions.trunkCellSize))
    this.trunkRegionRes = Math.max(0, this.regionRes - 1)
    this.avoid = new Set(o.habitability.avoid)
    // Per class: the coarsest resolution with at most one expected site per cell, and the chance a cell holds one,
    // raised for the share of land that larger places' market areas block (so the density is met on average).
    const area2 = this.grid.sizeFactor ** 2
    const rho = CLASSES.map((c) => Math.max(0, o.regions.density[c]) / 1e9) // per m²
    CLASSES.forEach((_, t) => {
      let r = 0
      while (r < this.fineRes && getHexagonAreaAvg(r, 'm2') * area2 * rho[t] > 1) r++
      let blocked = 0
      for (let u = 0; u < t; u++) blocked += rho[u] * Math.PI * (this.maxRadius(u) * 0.7 + this.market(t)) ** 2
      this.tierRes.push(r)
      this.tierP.push(Math.min(1, (getHexagonAreaAvg(r, 'm2') * area2 * rho[t]) / Math.max(0.25, 1 - blocked)))
    })
    this.hash = new CorridorHash(o.network.widths)
  }

  /** The region containing local `[x, z]`. */
  regionAt(x: number, z: number): string {
    return this.grid.cellAtLocal(x, z, this.regionRes)
  }

  /** The trunk tile containing local `[x, z]`. */
  trunkRegionAt(x: number, z: number): string {
    return this.grid.cellAtLocal(x, z, this.trunkRegionRes)
  }

  /**
   * Rings of regions (`'local'`) or trunk tiles around a point's own that hold every link passing within `radius`
   * metres of it.
   */
  reach(level: 'local' | 'trunk', radius = 0): number {
    const r = this.options.regions
    const res = level === 'local' ? this.regionRes : this.trunkRegionRes
    const far = (level === 'local' ? r.maxLink : r.trunkMaxLink) * r.ellipse + radius
    return Math.ceil(far / (1.5 * this.grid.edgeLength(res))) + 1
  }

  /**
   * Every link that can pass within `radius` of local `[x, z]` (and others further away): the links of the regions and
   * trunk tiles around it, built and cached as needed, each once.
   */
  linksNear(x: number, z: number, radius = 0): NetworkLink[] {
    const out = new Map<string, NetworkLink>()
    for (const c of this.grid.disk(this.regionAt(x, z), this.reach('local', radius)))
      if (this.visible(c)) for (const l of this.region(c).links) out.set(l.key, l)
    for (const c of this.grid.disk(this.trunkRegionAt(x, z), this.reach('trunk', radius)))
      if (this.visible(c)) for (const l of this.trunk(c).links) out.set(l.key, l)
    return [...out.values()]
  }

  /** Settlements, roads and tracks of a region (see {@link regionAt}). Cached. */
  region(cell: string): RegionNetwork {
    const key = `local:${cell}`
    let out = this.built.get(key)
    if (out) return out
    const r = this.options.regions
    const n = this.options.network
    const [cx, cz] = this.grid.centerLocal(cell)
    const cover = this.grid.edgeLength(this.regionRes) * COVER
    const inside = (s: Settlement) => this.regionAt(s.position[0], s.position[1]) === cell
    const settlements = this.settlementsNear(cx, cz, cover).filter(inside)
    const links: NetworkLink[] = []
    if (n.enabled) {
      const nodes = this.settlementsNear(cx, cz, cover + r.maxLink, 0, CLASSES.length - 2)
      const own = nodes.map(inside)
      for (const [i, j] of proximityPairs(nodes, r.maxLink, (k) => own[k])) {
        const a = nodes[i],
          b = nodes[j]
        if (a.level < TRUNK_TIERS && b.level < TRUNK_TIERS) continue // a trunk link
        const type = Math.min(a.population, b.population) >= n.roadPopulation ? 'road' : 'track'
        links.push(this.route(type, a, b, this.fineRes, n.slopeCost))
      }
      // Each farmstead's track to its nearest settlement.
      for (const f of settlements) {
        if (f.class !== 'farmstead') continue
        let best: Settlement | null = null,
          bd = r.farmLink
        for (const s of nodes) {
          const d = Math.hypot(s.position[0] - f.position[0], s.position[1] - f.position[1])
          if (d < bd) {
            bd = d
            best = s
          }
        }
        if (best) links.push(this.route('track', f, best, this.fineRes, n.slopeCost))
      }
    }
    out = { region: cell, level: 'local', settlements, links }
    this.built.set(key, out)
    return out
  }

  /** Highways, roads between towns, railways and power lines of a trunk tile (see {@link trunkRegionAt}). Cached. */
  trunk(cell: string): RegionNetwork {
    const key = `trunk:${cell}`
    let out = this.built.get(key)
    if (out) return out
    const r = this.options.regions
    const n = this.options.network
    const [cx, cz] = this.grid.centerLocal(cell)
    const cover = this.grid.edgeLength(this.trunkRegionRes) * COVER
    const inside = (s: Settlement) => this.trunkRegionAt(s.position[0], s.position[1]) === cell
    const nodes = this.settlementsNear(cx, cz, cover + r.trunkMaxLink, 0, TRUNK_TIERS - 1)
    const settlements = nodes.filter(inside)
    const links: NetworkLink[] = []
    if (n.enabled) {
      const plan = (min: number) => {
        const sub = nodes.filter((s) => s.population >= min)
        const own = sub.map(inside)
        return proximityPairs(sub, r.trunkMaxLink, (k) => own[k]).map(([i, j]) => [sub[i], sub[j]] as const)
      }
      const highways = new Set<string>()
      for (const [a, b] of plan(n.highwayPopulation)) {
        const link = this.route('highway', a, b, this.trunkRes, n.slopeCost)
        highways.add(pairKey(a, b))
        links.push(link)
      }
      for (const [a, b] of plan(0))
        if (!highways.has(pairKey(a, b))) links.push(this.route('road', a, b, this.trunkRes, n.slopeCost))
      if (n.railPopulation > 0)
        for (const [a, b] of plan(n.railPopulation))
          links.push(this.route('rail', a, b, this.trunkRes, n.railSlopeCost))
      if (n.powerlinePopulation > 0) for (const [a, b] of plan(n.powerlinePopulation)) links.push(this.straight(a, b))
    }
    out = { region: cell, level: 'trunk', settlements, links }
    this.built.set(key, out)
    return out
  }

  /**
   * Every settlement of tiers `minTier…maxTier` (0 city, 1 town, 2 village, 3 hamlet, 4 farmstead) within `radius`
   * of local `[x, z]`, in a fixed order (by tier, then cell).
   */
  settlementsNear(x: number, z: number, radius: number, minTier = 0, maxTier = CLASSES.length - 1): Settlement[] {
    const out: Settlement[] = []
    for (let t = minTier; t <= maxTier; t++) {
      const res = this.tierRes[t]
      const edge = this.grid.edgeLength(res)
      const k = Math.ceil((radius + edge) / (1.5 * edge)) + 1
      const cells = this.grid.disk(this.grid.cellAtLocal(x, z, res), k).sort()
      for (const c of cells) {
        if (!this.visible(c)) continue
        const s = this.siteOf(t, c)
        if (s && Math.hypot(s.position[0] - x, s.position[1] - z) <= radius) out.push(s)
      }
    }
    return out
  }

  /**
   * The corridor at local `[x, z]`: kind, distance to its centre line and cleared width. Builds (and caches) the
   * regions and trunk tiles whose links can pass there, so it works in a worker with nothing loaded beforehand.
   */
  corridorAt(x: number, z: number, out?: CorridorSample): CorridorSample {
    for (const c of this.grid.disk(this.regionAt(x, z), this.reach('local')))
      if (this.visible(c)) this.addToHash(this.region(c))
    for (const c of this.grid.disk(this.trunkRegionAt(x, z), this.reach('trunk')))
      if (this.visible(c)) this.addToHash(this.trunk(c))
    return this.hash.at(x, z, out)
  }

  // False for cells whose centre is not on the frame's side of a planet (no local position there).
  private visible(cell: string): boolean {
    return Number.isFinite(this.grid.centerLocal(cell, this.c)[0])
  }

  /** Drops cached sites, ground samples, routes and regions (they rebuild identically on demand). */
  clear(): void {
    this.sites.clear()
    this.ground.clear()
    this.routes.clear()
    this.built.clear()
    this.hash.clear()
  }

  private addToHash(r: RegionNetwork) {
    if (!this.hash.regions.has(`${r.level}:${r.region}`)) {
      this.hash.regions.add(`${r.level}:${r.region}`)
      this.hash.add(r.links)
    }
  }

  // The settlement of tier `t` in its candidate cell, or null.
  private siteOf(t: number, cell: string): Settlement | null {
    const key = `${t}:${cell}`
    const hit = this.sites.get(key)
    if (hit !== undefined) return hit
    const s = this.placeSite(t, cell)
    this.sites.set(key, s)
    return s
  }

  private placeSite(t: number, cell: string): Settlement | null {
    const o = this.options
    const seed = this.seed
    if (hash01(seed, cell, 100 + t) >= this.tierP[t]) return null
    const res = this.tierRes[t]
    const edge = this.grid.edgeLength(res)
    const [cx, cz] = this.grid.centerLocal(cell)
    const fineEdge = this.grid.edgeLength(this.fineRes)
    const h = o.habitability
    let best = -1,
      bx = 0,
      bz = 0
    for (let k = 0; k < TRIES[t]; k++) {
      const a = hash01(seed, cell, 200 + k) * Math.PI * 2
      const r = Math.sqrt(hash01(seed, cell, 220 + k)) * edge * 0.45
      const x = cx + Math.cos(a) * r,
        z = cz + Math.sin(a) * r
      const p = sampleSite(
        this.frame,
        x,
        z,
        fineEdge * 0.6,
        fineEdge * 0.5,
        h,
        this.avoid,
        this.world.options.biomes,
        this.s,
        this.site
      )
      if (p.wet) continue
      const hab = p.base * (1 - h.water + h.water * p.fresh)
      if (hab < o.minHabitability) continue
      const score = hab * (1 + o.jitter * (hash01(seed, cell, 240 + k) * 2 - 1))
      if (score > best) {
        best = score
        bx = x
        bz = z
      }
    }
    if (best < 0) return null
    const cls = CLASSES[t]
    const people =
      cls === 'farmstead'
        ? 2 + Math.floor(hash01(seed, cell, 260) * 9)
        : Math.round(o.regions.people[cls] * Math.exp(0.5 * (hash01(seed, cell, 260) * 2 - 1)))
    // Not inside the market area of a larger place: its built-up radius plus a quarter of this class's spacing.
    const market = this.market(t)
    for (let u = 0; u < t; u++)
      for (const s of this.settlementsNear(bx, bz, this.maxRadius(u) + market, u, u))
        if (Math.hypot(s.position[0] - bx, s.position[1] - bz) < s.radius + market) return null
    return {
      id: 0,
      cell: this.grid.cellAtLocal(bx, bz, this.fineRes),
      position: [bx, bz],
      population: people,
      class: cls,
      radius: Math.sqrt(people / (Math.PI * (Math.max(1e-6, o.urbanDensity) / 1e6))),
      level: t,
      rank: 0
    }
  }

  // How far beyond a larger place's built-up edge a place of tier `t` keeps: a quarter of its class's spacing.
  private market(t: number): number {
    return 0.25 * Math.sqrt(1e9 / Math.max(1e-9, this.options.regions.density[CLASSES[t]]))
  }

  // Built-up radius of the most populous place tier `t` can have.
  private maxRadius(t: number): number {
    const o = this.options
    const people = CLASSES[t] === 'farmstead' ? 10 : o.regions.people[CLASSES[t]] * Math.exp(0.5)
    return Math.sqrt(people / (Math.PI * (Math.max(1e-6, o.urbanDensity) / 1e6)))
  }

  // Ground height of a routing cell and whether it is under water. Cached.
  private groundOf(cell: string, x: number, z: number, res: number): readonly [number, boolean] {
    let g = this.ground.get(cell)
    if (!g) {
      this.frame.sample(x, z, this.s, this.grid.edgeLength(res) * 0.5)
      g = [this.s.elevation, this.s.waterLevel > this.s.elevation]
      this.ground.set(cell, g)
    }
    return g
  }

  // A* between two settlements over the cells of `res` inside the ellipse around them. Cached by link.
  private route(type: NetworkType, a: Settlement, b: Settlement, res: number, slopeCost: number): NetworkLink {
    const [p, q] = a.cell < b.cell ? [a, b] : [b, a]
    const key = `${type}:${p.cell}|${q.cell}`
    const hit = this.routes.get(key)
    if (hit) return hit
    const o = this.options
    const edge = this.grid.edgeLength(res)
    const [ax, az] = p.position,
      [bx, bz] = q.position
    const d = Math.hypot(bx - ax, bz - az)
    const sum = d * o.regions.ellipse + 2 * edge
    const k = Math.ceil(sum / 2 / (1.5 * edge)) + 1
    const mid = this.grid.cellAtLocal((ax + bx) / 2, (az + bz) / 2, res)
    const ids: string[] = []
    const xs: number[] = [],
      zs: number[] = [],
      es: number[] = [],
      wet: boolean[] = []
    const index = new Map<string, number>()
    for (const c of this.grid.disk(mid, k)) {
      const [x, z] = this.grid.centerLocal(c)
      if (!(Math.hypot(x - ax, z - az) + Math.hypot(x - bx, z - bz) <= sum)) continue
      index.set(c, ids.length)
      ids.push(c)
      xs.push(x)
      zs.push(z)
      const [e, w] = this.groundOf(c, x, z, res)
      es.push(e)
      wet.push(w)
    }
    const start = index.get(this.grid.cellAtLocal(ax, az, res))
    const goal = index.get(this.grid.cellAtLocal(bx, bz, res))
    let path: number[] = []
    if (start !== undefined && goal !== undefined && start !== goal) {
      const near = ids.map((c) =>
        this.grid
          .disk(c, 1)
          .map((q) => index.get(q) ?? -1)
          .filter((j) => j >= 0 && ids[j] !== c)
      )
      const n = o.network
      path = routeCells(
        {
          neighbours: (i) => near[i],
          x: (i) => xs[i],
          z: (i) => zs[i],
          elevation: (i) => es[i],
          cost: (i) => (wet[i] ? n.waterCost : 1)
        },
        ids.length,
        start,
        goal,
        slopeCost
      )
      if (path[0] !== start) path = []
    }
    const pts: [number, number][] = [
      p.position,
      ...path.slice(1, -1).map((i) => [xs[i], zs[i]] as [number, number]),
      q.position
    ]
    const points = chaikin(pts, o.network.smoothing)
    const link: NetworkLink = { key, type, from: p.cell, to: q.cell, points, length: polylineLength(points) }
    this.routes.set(key, link)
    return link
  }

  private straight(a: Settlement, b: Settlement): NetworkLink {
    const [p, q] = a.cell < b.cell ? [a, b] : [b, a]
    const points: [number, number][] = [p.position, q.position]
    return {
      key: `powerline:${p.cell}|${q.cell}`,
      type: 'powerline',
      from: p.cell,
      to: q.cell,
      points,
      length: polylineLength(points)
    }
  }
}

// One engine per world settings and population, shared by every world object with those settings (network, cover,
// land use and farmland jobs each share their own): its caches (sites, ground, routes) serve every job after the first.
const engines = new Map<string, NetworkRegions>()
const optionKeys = new WeakMap<object, string>()

/** The engine for a world's settings and a population, made once per worker. */
export function networkFor(world: World, population: PopulationInput): NetworkRegions {
  let options = optionKeys.get(world.options)
  if (options === undefined) optionKeys.set(world.options, (options = JSON.stringify(world.options)))
  const key = `${options}|${JSON.stringify(population)}`
  let engine = engines.get(key)
  if (!engine) {
    // ponytail: keeps the last four settings; enough while one page edits its world now and then.
    if (engines.size >= 4) engines.delete(engines.keys().next().value as string)
    engines.set(key, (engine = new NetworkRegions(world, population)))
  }
  return engine
}

function pairKey(a: Settlement, b: Settlement): string {
  return a.cell < b.cell ? `${a.cell}|${b.cell}` : `${b.cell}|${a.cell}`
}

/**
 * A spatial hash of corridor segments: what {@link NetworkRegions.corridorAt} reads, and plain data a worker can build
 * from any set of links. Distances are exact within `reach` (the widest corridor) of a centre line.
 */
export class CorridorHash {
  /** Region keys whose links were added (for callers that add region by region). */
  readonly regions = new Set<string>()
  private readonly bucket: number
  private readonly reach: number
  private readonly segs: number[] = []
  private readonly kinds: number[] = []
  private readonly buckets = new Map<number, number[]>()
  private readonly keys = new Set<string>()

  /** Cleared width per kind, metres. */
  readonly widths: Record<NetworkType, number>

  /**
   * @param widths Cleared width per kind, metres.
   * @param bucket Hash cell size, metres.
   */
  constructor(widths: Record<NetworkType, number>, bucket = 256) {
    this.widths = widths
    this.bucket = bucket
    this.reach = Math.max(...TYPES.map((t) => widths[t]))
  }

  /** Adds links (a link already added, by key, is skipped). */
  add(links: readonly NetworkLink[]): void {
    const b = this.bucket,
      pad = this.reach
    for (const l of links) {
      if (this.keys.has(l.key)) continue
      this.keys.add(l.key)
      const kind = TYPES.indexOf(l.type)
      for (let i = 1; i < l.points.length; i++) {
        const [x0, z0] = l.points[i - 1],
          [x1, z1] = l.points[i]
        const id = this.kinds.length
        this.segs.push(x0, z0, x1, z1)
        this.kinds.push(kind)
        const i0 = Math.floor((Math.min(x0, x1) - pad) / b),
          i1 = Math.floor((Math.max(x0, x1) + pad) / b)
        const j0 = Math.floor((Math.min(z0, z1) - pad) / b),
          j1 = Math.floor((Math.max(z0, z1) + pad) / b)
        for (let ix = i0; ix <= i1; ix++)
          for (let iz = j0; iz <= j1; iz++) {
            const k = bucketKey(ix, iz)
            const list = this.buckets.get(k)
            if (list) list.push(id)
            else this.buckets.set(k, [id])
          }
      }
    }
  }

  /** Removes everything. */
  clear(): void {
    this.regions.clear()
    this.keys.clear()
    this.segs.length = 0
    this.kinds.length = 0
    this.buckets.clear()
  }

  /** The corridor at local `[x, z]` (see {@link CorridorSample}). */
  at(x: number, z: number, out: CorridorSample = { kind: null, distance: Infinity, width: 0 }): CorridorSample {
    out.kind = null
    out.distance = Infinity
    out.width = 0
    const list = this.buckets.get(bucketKey(Math.floor(x / this.bucket), Math.floor(z / this.bucket)))
    if (!list) return out
    let best = Infinity
    const s = this.segs
    for (const id of list) {
      const x0 = s[id * 4],
        z0 = s[id * 4 + 1],
        dx = s[id * 4 + 2] - x0,
        dz = s[id * 4 + 3] - z0
      const len2 = dx * dx + dz * dz
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / len2)) : 0
      const d = Math.hypot(x - x0 - t * dx, z - z0 - t * dz)
      const kind = TYPES[this.kinds[id]]
      const w = this.widths[kind]
      if (d > this.reach || d - w / 2 >= best) continue
      best = d - w / 2
      out.kind = kind
      out.distance = d
      out.width = w
    }
    return out
  }
}

// ±2²⁰ buckets each way (±268 000 km at 256 m).
function bucketKey(ix: number, iz: number): number {
  return (ix + 0x100000) * 0x200000 + (iz + 0x100000)
}
