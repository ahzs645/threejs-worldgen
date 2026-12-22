import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Sphere,
  Vector3,
  type Camera,
  type Object3D
} from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  float,
  fract,
  fwidth,
  length,
  max,
  mix,
  positionLocal,
  smoothstep,
  step,
  uv,
  vec3
} from 'three/tsl'
import { isJobCancelled, type SharedWorld, type World, type WorldWorkers } from 'threejs-biomes'
import { subscribeScene } from 'threejs-heightfield'
import { Props, type PropPlacement, type PropsCreateOptions } from 'threejs-props'
import type { Crossing } from './crossings.ts'
import { DEFAULT_CORRIDOR_DRAW, FORD_WET, type CorridorDrawOptions } from './network-draw.ts'
import { NETWORK_JOB, runNetworkJob, type NetworkJob, type NetworkJobResult } from './network-jobs.ts'
import { CorridorHash, NetworkRegions, type CorridorSample } from './network-regions.ts'
import type { PopulationInput } from './population-model.ts'

/** Options of {@link NetworkTiles}. */
export interface NetworkTilesOptions {
  /** The world. */
  world: World
  /** Regions load around this camera (its position is in the world's local frame). */
  camera: Camera
  /** The page's shared worker pool (its workers must serve `threejs-city/worker`); without one, regions build on the main thread, one per `update`. */
  pool?: WorldWorkers
  /** Population settings (seed, densities, network). */
  population?: PopulationInput
  /** How corridors are drawn. */
  draw?: Partial<CorridorDrawOptions>
  /** Rings of regions and of trunk tiles loaded around the camera's own (default 1 and 1). */
  rings?: { local?: number; trunk?: number }
  /** Above this height over the ground the network is hidden and unloaded (roads are below a pixel), metres (default 20 000). */
  maxAltitude?: number
  /** Network jobs on the pool at once (default 2), so terrain and other systems keep the rest of the workers. */
  jobs?: number
  /** Pylons are placed within this distance of the camera, metres (default 6000; cables are thin past that). */
  pylonDistance?: number
  /** Pylon and cable settings (weather, night, look) for the `Props` that draws them. */
  props?: Omit<PropsCreateOptions, 'placements' | 'scene'>
  /** If given, the network is added to it and updates whenever it renders. */
  scene?: Object3D
}

interface Tile {
  key: string
  /** Pool key: includes the world version, so a job of an older world is never reused. */
  jobKey: string
  job: NetworkJob
  priority: number
  wanted: number
  pending: boolean
  submitted: boolean
  result?: NetworkJobResult
  mesh?: Mesh
}

let shares = 0

/**
 * The settlement network drawn around a camera: regions and trunk tiles of {@link NetworkRegions} build as jobs on the
 * shared worker pool (nearest first; jobs for tiles the camera left are cancelled), each comes back with its
 * ground-draped road, track and rail ribbons, and power lines get pylons. {@link corridorAt} reads the loaded links.
 *
 * @example
 * ```ts
 * const network = new NetworkTiles({ world, camera, pool, scene, population: { seed: 11 } })
 * network.corridorAt(x, z)   // { kind: 'road', distance: 4.1, width: 20 } once that region has loaded
 * ```
 */
export class NetworkTiles {
  /** Ribbons of every loaded tile. */
  readonly object = new Group()
  /** The region engine (on the main thread it builds only without a pool). */
  readonly network: NetworkRegions
  /** Every loaded link, for {@link corridorAt}. */
  readonly corridors: CorridorHash
  /** Pylons and cables of the power lines near the camera. */
  readonly pylons: Props
  /** Corridor drawing settings. */
  readonly draw: CorridorDrawOptions

  private readonly world: World
  private readonly camera: Camera
  private readonly pool: WorldWorkers | null
  private readonly population: PopulationInput
  private readonly rings: { local: number; trunk: number }
  private readonly maxAltitude: number
  private readonly jobs: number
  private readonly pylonDistance: number
  private readonly material = corridorMaterial()
  private readonly tiles = new Map<string, Tile>()
  private readonly shareKey = `city.world#${++shares}`
  private frame = 0
  private inflight = 0
  private rehash = false
  private pylonAt = new Vector3(Number.NaN, 0, 0)
  private pylonFrame = -Infinity
  private unhook = () => {}
  private unsubscribe: () => void

  constructor(options: NetworkTilesOptions) {
    this.world = options.world
    this.camera = options.camera
    this.pool = options.pool?.size ? options.pool : null
    this.population = options.population ?? {}
    this.network = new NetworkRegions(this.world, this.population)
    this.corridors = new CorridorHash(this.network.options.network.widths)
    this.draw = { ...DEFAULT_CORRIDOR_DRAW, ...options.draw }
    this.rings = { local: options.rings?.local ?? 1, trunk: options.rings?.trunk ?? 1 }
    this.maxAltitude = options.maxAltitude ?? 20_000
    this.jobs = options.jobs ?? 2
    this.pylonDistance = options.pylonDistance ?? 6000
    this.object.name = 'NetworkTiles'
    this.pylons = new Props({ ...options.props, placements: [] })
    this.pylons.object.name = 'NetworkPylons'
    this.object.add(this.pylons.object)
    this.share()
    this.unsubscribe = this.world.onChange(() => {
      this.clear()
      this.share()
    })
    if (options.scene) {
      options.scene.add(this.object)
      this.unhook = subscribeScene(options.scene, () => this.update())
    }
  }

  /** Jobs waiting or running. */
  get pending(): number {
    let n = 0
    for (const t of this.tiles.values()) if (t.pending) n++
    return n
  }

  /** Loads the tiles around the camera, drops the rest, and places pylons near it. Call once per frame. */
  update(): void {
    this.frame++
    const p = this.camera.position
    const high = p.y - this.network.grid.frame.height(p.x, p.z) > this.maxAltitude
    this.object.visible = !high
    if (!high) {
      const n = this.network
      const want = (level: 'local' | 'trunk', center: string, ring: number) => {
        for (const cell of n.grid.disk(center, ring)) {
          const c = n.grid.centerLocal(cell)
          if (!Number.isFinite(c[0])) continue
          this.want(level, cell, Math.hypot(c[0] - p.x, c[1] - p.z))
        }
      }
      want('local', n.regionAt(p.x, p.z), this.rings.local)
      want('trunk', n.trunkRegionAt(p.x, p.z), this.rings.trunk)
    }
    // Keep what the camera just left for a second, then drop it (cancelling its job if it has not started).
    for (const [key, t] of this.tiles)
      if (this.frame - t.wanted > 60) {
        if (t.submitted) this.pool?.cancel(t.jobKey)
        this.drop(key, t)
      }
    if (this.pool) this.submitNearest()
    else if (!high) this.buildOne()
    if (this.rehash) {
      this.rehash = false
      this.corridors.clear()
      for (const t of this.tiles.values()) if (t.result) this.corridors.add(t.result.links)
    }
    // Pylons follow the camera, and new tiles, at most twice a second (each change rebuilds the props).
    const moved = !(Math.hypot(p.x - this.pylonAt.x, p.z - this.pylonAt.z) < this.pylonDistance * 0.25)
    if (moved && this.frame - this.pylonFrame >= 30) this.placePylons(p)
  }

  /** Fords, culverts and bridges of the loaded tiles' drawn links. */
  get crossings(): Crossing[] {
    const out: Crossing[] = []
    for (const t of this.tiles.values()) if (t.result?.crossings) out.push(...t.result.crossings)
    return out
  }

  /** The corridor at local `[x, z]` among the loaded links (see {@link CorridorSample}). */
  corridorAt(x: number, z: number, out?: CorridorSample): CorridorSample {
    return this.corridors.at(x, z, out)
  }

  /** Removes everything and stops loading. */
  dispose(): void {
    this.unhook()
    this.unsubscribe()
    this.clear()
    this.pool?.share(this.shareKey, undefined)
    this.pylons.dispose()
    this.material.dispose()
    this.object.removeFromParent()
  }

  private want(level: 'local' | 'trunk', region: string, distance: number) {
    const key = `${level}:${region}`
    const t = this.tiles.get(key)
    if (t) {
      t.wanted = this.frame
      t.priority = distance * (level === 'trunk' ? 0.25 : 1) // trunk tiles first: they are few and cover far
      return
    }
    this.tiles.set(key, {
      key,
      jobKey: `${this.shareKey}@${this.world.version}:${key}`,
      job: { world: this.shareKey, population: this.population, level, region, draw: this.draw },
      priority: distance * (level === 'trunk' ? 0.25 : 1),
      wanted: this.frame,
      pending: true,
      submitted: false
    })
  }

  // Up to `jobs` at once, nearest first, behind whatever else waits on the pool (its priorities are ranks or metres).
  private submitNearest() {
    while (this.inflight < this.jobs) {
      let best: Tile | null = null
      for (const t of this.tiles.values())
        if (t.pending && !t.submitted && (!best || t.priority < best.priority)) best = t
      if (!best) return
      this.submit(best)
    }
  }

  private submit(t: Tile) {
    t.submitted = true
    this.inflight++
    ;(this.pool as WorldWorkers).run(NETWORK_JOB, t.job, { key: t.jobKey, priority: 1e6 + t.priority }).then(
      (r) => {
        this.inflight--
        if (this.tiles.get(t.key) === t && t.pending) this.loaded(t, r)
      },
      (err) => {
        this.inflight--
        if (this.tiles.get(t.key) !== t) return
        t.submitted = false
        if (!isJobCancelled(err)) {
          t.pending = false
          console.warn('NetworkTiles: region build failed', err)
        }
      }
    )
  }

  // Without a pool: the nearest pending tile, on this thread.
  private buildOne() {
    let best: Tile | null = null
    for (const t of this.tiles.values()) if (t.pending && (!best || t.priority < best.priority)) best = t
    if (best) this.loaded(best, runNetworkJob(this.world, best.job))
  }

  private loaded(t: Tile, r: NetworkJobResult) {
    t.pending = false
    t.result = r
    this.corridors.add(r.links)
    this.pylonAt.set(Number.NaN, 0, 0)
    const rb = r.ribbons
    if (!rb?.index.length) return
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(rb.position, 3))
    g.setAttribute('normal', new BufferAttribute(rb.normal, 3))
    g.setAttribute('uv', new BufferAttribute(rb.uv, 2))
    g.setAttribute('corridorKind', new BufferAttribute(rb.kind, 1))
    g.setIndex(new BufferAttribute(rb.index, 1))
    g.boundingSphere = new Sphere(new Vector3(rb.bounds[0], rb.bounds[1], rb.bounds[2]), rb.bounds[3])
    const mesh = new Mesh(g, this.material)
    mesh.name = `network-${t.key}`
    mesh.receiveShadow = true
    this.object.add(mesh)
    t.mesh = mesh
  }

  private drop(key: string, t: Tile) {
    if (t.mesh) {
      t.mesh.geometry.dispose()
      t.mesh.removeFromParent()
    }
    if (t.result) this.rehash = true
    this.tiles.delete(key)
  }

  private placePylons(p: Vector3) {
    this.pylonAt.copy(p)
    this.pylonFrame = this.frame
    const r2 = this.pylonDistance ** 2
    const near: PropPlacement[] = []
    for (const t of this.tiles.values())
      for (const q of t.result?.pylons ?? []) if ((q.x - p.x) ** 2 + (q.z - p.z) ** 2 <= r2) near.push(q)
    if (near.length || this.pylons.count) this.pylons.set({ placements: near })
  }

  private share() {
    const world: SharedWorld = { options: this.world.options, version: this.world.version }
    this.pool?.share(this.shareKey, world)
  }

  private clear() {
    for (const [key, t] of this.tiles) {
      if (t.pending) this.pool?.cancel(t.jobKey)
      this.drop(key, t)
    }
    this.network.clear()
    this.corridors.clear()
  }
}

/** Share of its camera distance a ribbon vertex is drawn nearer (see `positionNode` in {@link corridorMaterial}). */
const DEPTH_PULL = 0.004

/**
 * Asphalt with lane paint, gravel tracks and ballast with sleepers and rails, from the ribbons' `corridorKind`; and at
 * crossings earth embankments, concrete (bridges, headwalls, pipe ends), dark culvert bores and wet fords.
 */
function corridorMaterial(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({
    side: DoubleSide,
    roughness: 0.9,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4
  })
  const kind = attribute<'float'>('corridorKind', 'float')
  const a = abs(uv().x)
  const along = uv().y
  const aa = max(fwidth(a), 0.002)
  const line = (center: number, half: number) => float(1).sub(smoothstep(half, aa.add(half), abs(a.sub(center))))
  const dash = step(fract(along.div(12)), 0.45)
  // One of each per kind: 0 highway, 1 road, 2 track (wetter up to 2 + FORD_WET in a ford), 3 rail, 4 fill, 5 concrete,
  // 6 pipe.
  const band = (k: number) => step(k - 0.5, kind).mul(float(1).sub(step(k + 0.5, kind)))
  const highway = float(1).sub(step(0.5, kind))
  const road = band(1)
  const track = band(2)
  const rail = band(3)
  const fill = band(4)
  const concrete = band(5)
  const pipe = step(5.5, kind)
  const wet = track.mul(clamp(kind.sub(2).div(FORD_WET), 0, 1))
  const asphalt = vec3(0.045, 0.046, 0.05)
  const gravel = vec3(0.21, 0.17, 0.11)
  const ballast = vec3(0.15, 0.135, 0.12)
  const paint = vec3(0.72, 0.7, 0.62)
  const base = asphalt
    .mul(highway.add(road))
    .add(gravel.mul(track).mul(float(1).sub(line(0.45, 0.14).mul(0.35))))
    .add(ballast.mul(rail))
    .add(vec3(0.12, 0.11, 0.065).mul(fill))
    .add(vec3(0.34, 0.32, 0.29).mul(concrete))
    .add(vec3(0.012, 0.012, 0.012).mul(pipe))
  const roadPaint = road.mul(line(0, 0.03).mul(dash))
  const highwayPaint = highway.mul(max(line(0, 0.015), max(line(0.5, 0.012).mul(dash), line(0.93, 0.012))))
  const sleepers = rail.mul(step(a, 0.42)).mul(step(fract(along.div(0.65)), 0.32))
  const rails = rail.mul(line(0.24, 0.022))
  const color = mix(
    mix(
      mix(mix(base, paint, max(roadPaint, highwayPaint)), vec3(0.24, 0.23, 0.21), sleepers),
      vec3(0.32, 0.33, 0.35),
      rails
    ),
    vec3(0.035, 0.045, 0.045),
    wet.mul(0.85)
  )
  // Coarse terrain levels far away sit metres off the true ground the ribbons follow: pull each vertex along its view
  // ray towards the camera (same pixel, nearer depth) by a share of its distance. ponytail: a fixed share; a hill
  // crest closer than that to a ribbon behind it will not hide it.
  const toCamera = cameraPosition.sub(positionLocal) // the meshes are untransformed: local = world
  m.positionNode = positionLocal.add(toCamera.normalize().mul(length(toCamera).mul(DEPTH_PULL).add(0.25)))
  m.colorNode = color
  m.metalnessNode = rails.mul(0.6)
  m.roughnessNode = float(0.92).sub(rails.mul(0.5)).sub(wet.mul(0.8))
  return m
}
