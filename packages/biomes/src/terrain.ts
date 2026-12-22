import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  Sphere,
  Vector2,
  Vector3,
  type Camera,
  type Color,
  type MeshStandardNodeMaterial,
  type Object3D,
  type Renderer,
  type Texture
} from 'three/webgpu'
import { subscribeScene } from 'threejs-heightfield'
import { CanopyCover, DEFAULT_CANOPY, type CanopyOptions } from './canopy.ts'
import { buildChunk, chunkId, chunkIndex, type ChunkData, type ChunkKey, type ChunkSettings } from './chunk.ts'
import { selectChunks, type ChunkBounds, type LodHistory, type LodSettings } from './lod.ts'
import {
  createTerrainMaterial,
  DEFAULT_TERRAIN_MATERIAL,
  type TerrainMaterialOptions,
  type TerrainUniforms
} from './terrain-material.ts'
import type { Vec3 } from './noise.ts'
import { detailOffset, farDetailOffset } from './detail.ts'
import type { World, WorldRegion } from './world.ts'
import { CHUNK_JOB, type ChunkJob, type ChunkJobResult, type SharedWorld } from './worker-jobs.ts'
import { isJobCancelled, WorldWorkers } from './world-workers.ts'

/** Every terrain setting (plain data). Change at runtime with {@link WorldTerrain.set}. */
export interface TerrainOptions extends LodSettings, ChunkSettings {
  /** Milliseconds per frame spent building chunks on the main thread (when there are no workers). */
  buildBudget: number
  /** Chunk jobs in flight per worker of the terrain's own pool (`createWorker`), fixed at creation; a shared `pool` keeps its own. */
  jobsPerWorker: number
  /** Frames an unused chunk stays cached before it is freed. */
  keepAlive: number
  /** Terrain casts shadows. */
  castShadow: boolean
  /** Terrain receives shadows. */
  receiveShadow: boolean
  /**
   * Floating origin: the world position that sits at render-space (0, 0, 0). Keep it near the camera
   * (see `FloatingOrigin`) so float32 GPU precision holds from orbit down to ant scale.
   */
  origin: Vec3
  /** Surface look (see `TerrainMaterialOptions`). */
  material: TerrainMaterialOptions
  /** Distant forest drawn as canopy shading where tree instances end (see `CanopyOptions`). */
  canopy: CanopyOptions
}

/** Recursive partial input for {@link WorldTerrain.set}. */
export type TerrainInput = Partial<Omit<TerrainOptions, 'material' | 'canopy'>> & {
  material?: Partial<TerrainMaterialOptions>
  canopy?: Partial<CanopyOptions>
}

/** Default terrain settings: 33² vertex chunks, 4 km roots, metre-scale detail at the camera. */
export const DEFAULT_TERRAIN: TerrainOptions = {
  resolution: 33,
  rootSize: 4096,
  skirt: 0.03,
  lodFactor: 2,
  lodMargin: 0.1,
  minChunkSize: 1,
  viewDistance: 24_000,
  buildBudget: 6,
  jobsPerWorker: 2,
  keepAlive: 240,
  castShadow: false,
  receiveShadow: true,
  origin: [0, 0, 0],
  material: { ...DEFAULT_TERRAIN_MATERIAL },
  canopy: { ...DEFAULT_CANOPY }
}

/** Options for {@link WorldTerrain.create}. */
export interface TerrainCreateOptions extends TerrainInput {
  /** The world to render. */
  world: World
  /** Camera that drives the level of detail. */
  camera: Camera
  /** Optional scene: the terrain adds itself and updates before each render. */
  scene?: Object3D
  /**
   * The page's shared worker pool: chunks build there, nearest first, and jobs for chunks the camera left are dropped
   * before they run. Without it (or `createWorker`), chunks build on the main thread within `buildBudget`.
   */
  pool?: WorldWorkers
  /**
   * Like `pool`, on a pool of the terrain's own (e.g. `() => new TerrainWorker()` with Vite's `?worker` import of
   * `threejs-biomes/worker`), closed with the terrain. Prefer one shared `pool` per page.
   */
  createWorker?: () => Worker
  /** How many workers the terrain's own pool starts when `createWorker` is given. Default: cores − 1, at most 4. */
  workers?: number
  /** Optional progress callback invoked during initial main-thread terrain warmup. */
  onProgress?: (fraction: number, detail: string) => void
}

/** Live counters, refreshed by {@link WorldTerrain.update}. */
export interface TerrainStats {
  /** Chunks drawn this frame. */
  visible: number
  /** Chunks kept in memory. */
  cached: number
  /** Chunks waiting to be built. */
  queued: number
  /** Chunk builds handed to the worker pool (waiting there or running). */
  building: number
  /** Triangles drawn this frame. */
  triangles: number
  /** Deepest quadtree level drawn. */
  deepest: number
}

interface Entry {
  key: ChunkKey
  data?: ChunkData
  mesh?: Mesh<BufferGeometry, MeshStandardNodeMaterial>
  stale: boolean
  building: boolean
  lastSeen: number
  /** Its pool job, made on first submission (a `clear()` drops the entry, so the key's generation stays valid). */
  job?: { key: string; request: ChunkJob }
}

/**
 * Streaming level-of-detail terrain for a {@link World}: a grid of quadtrees on flat worlds, a cube-sphere
 * of quadtrees on planets. Chunks split as the camera approaches (down to `minChunkSize`), build in Web
 * Workers or within a main-thread budget, never leave holes while they swap, and rebuild only the
 * region a world change touched. Levels morph into each other over a distance band (no geometric pop) and
 * skirts hide the cracks between neighbouring levels. Geometry is stored relative to each chunk's centre
 * and placed relative to a floating `origin`, so it stays precise from orbit to ant scale.
 *
 * @example
 * ```ts
 * const world = new World({ surface: 'sphere', radius: 60_000 })
 * const terrain = await WorldTerrain.create({ world, camera, scene })
 * terrain.set({ material: { debug: 'biomes' } })
 * ```
 */
export class WorldTerrain {
  /** Root of all chunk meshes. */
  readonly object = new Group()
  /** Live counters. */
  readonly stats: TerrainStats = { visible: 0, cached: 0, queued: 0, building: 0, triangles: 0, deepest: 0 }
  /** Shader uniforms of the shared terrain material. */
  readonly uniforms: TerrainUniforms
  /** The shared terrain material. */
  readonly material: MeshStandardNodeMaterial
  /** Resolved settings. */
  options: TerrainOptions
  /** Camera that drives the level of detail. */
  camera: Camera
  /** The world being rendered. */
  readonly world: World

  private entries = new Map<string, Entry>()
  private frame = 0
  private lastUpdateMs = -Infinity
  private lodHistory: LodHistory = { split: new Set() }
  private pool: WorldWorkers | null = null
  private ownsPool = false
  private pending = new Set<Entry>()
  // The pool sees this terrain's world under `shareKey`; `gen` keeps jobs from before a `clear()` apart.
  private readonly shareKey = `biomes.world#${++terrains}`
  private gen = 0
  private warned = false
  private unsubscribe: () => void
  private unhook = () => {}
  private camPos = new Vector3()
  private input: TerrainInput
  private setDebug: (debug: TerrainMaterialOptions['debug']) => void
  private readonly blankMap: Texture
  private readonly blankCanopy: Texture
  private canopy: CanopyCover | null = null

  /** Creates the terrain, starts workers and builds the first view so the first frame has ground. */
  static async create(options: TerrainCreateOptions): Promise<WorldTerrain> {
    const t = new WorldTerrain(options)
    if (options.pool || options.createWorker) {
      t.update(0)
      options.onProgress?.(1, 'Terrain workers ready…')
      return t
    }
    let spent = 0
    let step = 0
    while (spent < 250 && step < 30) {
      const t0 = performance.now()
      t.update(Math.min(12, Math.max(4, 250 - spent)))
      const dt = performance.now() - t0
      spent += Math.max(1, dt)
      step++
      options.onProgress?.(Math.min(1, spent / 250), 'Streaming terrain meshes…')
      if (t.stats.queued === 0 && dt < 10) break
      if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    return t
  }

  /** Prefer {@link WorldTerrain.create}. */
  constructor({
    world,
    camera,
    scene,
    pool,
    createWorker,
    workers,
    onProgress: _onProgress,
    ...input
  }: TerrainCreateOptions) {
    this.world = world
    this.camera = camera
    this.input = input
    this.options = resolve(input)
    const { material, uniforms, setDebug } = createTerrainMaterial(this.options.material)
    this.material = material
    this.uniforms = uniforms
    this.setDebug = setDebug
    this.blankMap = uniforms.albedoMap.value
    this.blankCanopy = uniforms.canopyCover.value
    this.object.name = 'WorldTerrain'
    if (pool || createWorker) {
      this.pool =
        pool ??
        new WorldWorkers({
          createWorker: createWorker!,
          count: workers ?? Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1)),
          jobsPerWorker: this.options.jobsPerWorker
        })
      this.ownsPool = !pool
      this.sendWorld()
    }
    this.syncGround()
    this.apply() // the look uniforms and the canopy clipmap
    this.unsubscribe = world.onChange((_, region) => {
      this.syncGround()
      this.invalidate(region)
    })
    if (scene) {
      scene.add(this.object)
      this.unhook = subscribeScene(scene, (renderer) => {
        if (performance.now() - this.lastUpdateMs < 4) return
        this.update(undefined, renderer as unknown as Renderer)
      })
    }
  }

  /** Merges settings (nested `material` merges too). Geometry settings rebuild chunks; look settings apply instantly. */
  set(input: TerrainInput): this {
    this.input = {
      ...this.input,
      ...input,
      material: { ...this.input.material, ...input.material },
      canopy: { ...this.input.canopy, ...input.canopy }
    }
    return this.apply()
  }

  /** Replaces all settings; anything not given goes back to {@link DEFAULT_TERRAIN}. */
  reset(input: TerrainInput = {}): this {
    this.input = input
    return this.apply()
  }

  private apply(): this {
    this.lastUpdateMs = -Infinity
    const before = this.options
    this.options = resolve(this.input)
    const o = this.options
    const m = o.material
    if (before.material.debug !== m.debug) this.setDebug(m.debug)
    this.uniforms.detail.value = m.detail
    this.uniforms.detailScale.value = m.detailScale
    this.uniforms.detailDistance.value = m.detailDistance
    this.uniforms.bump.value = m.bump
    this.uniforms.brightness.value = m.brightness
    this.uniforms.saturation.value = m.saturation
    this.uniforms.voxel.value = m.voxel
    this.uniforms.voxelSize.value = m.voxelSize
    if (this.material.wireframe !== m.wireframe) {
      this.material.wireframe = m.wireframe
      this.material.needsUpdate = true
    }
    const c = o.canopy
    this.uniforms.canopyStart.value = c.start
    this.uniforms.canopyEnd.value = Math.max(c.end, c.start + 1)
    this.uniforms.canopyRelief.value = c.relief
    this.uniforms.canopyHeight.value = c.height
    this.uniforms.canopyFloor.value = c.floor
    this.uniforms.canopyOn.value = c.enabled ? 1 : 0
    this.uniforms.canopyMapStart.value = c.mapStart
    this.uniforms.canopyMapEnd.value = c.mapEnd
    if (c.enabled !== !!this.canopy) this.setCanopy(c.enabled)
    if (before.resolution !== o.resolution || before.rootSize !== o.rootSize || before.skirt !== o.skirt) this.clear()
    if (before.origin.join() !== o.origin.join()) this.placeMeshes()
    for (const e of this.entries.values())
      if (e.mesh) {
        e.mesh.castShadow = o.castShadow
        e.mesh.receiveShadow = o.receiveShadow
        if (e.data)
          (e.mesh.userData.morphRange as Vector2).set(...morphBand(o.lodFactor, o.lodMargin ?? 0.1, e.data.size))
      }
    return this
  }

  /** Moves the floating origin (planet-centred position that maps to render-space zero). */
  setOrigin(origin: Vec3): this {
    const cur = this.options.origin
    if (cur[0] === origin[0] && cur[1] === origin[1] && cur[2] === origin[2]) return this
    return this.set({ origin: [origin[0], origin[1], origin[2]] })
  }

  /**
   * Attaches baked equirectangular planet maps (day albedo, surface specular/roughness mask,
   * city night lights, and cloud cover shadows) to the orbital terrain shader.
   */
  setPlanetMaps(maps: {
    albedoMap?: Texture | null
    surfaceMaskMap?: Texture | null
    nightLightsMap?: Texture | null
    cloudMap?: Texture | null
    nightLightsIntensity?: number
    nightLightsColor?: Color | string
    cloudShadowStrength?: number
    cloudAltitude?: number
    cloudOffset?: number
  }): this {
    const u = this.uniforms
    const widthOf = (tex: Texture | null | undefined, fallback: number) =>
      (tex?.image as { width?: number } | undefined)?.width ?? fallback
    if (maps.albedoMap !== undefined) {
      u.albedoMap.value = maps.albedoMap ?? this.blankMap
      if (maps.albedoMap) u.planetMapWidth.value = widthOf(maps.albedoMap, 1024)
    }
    if (maps.surfaceMaskMap !== undefined) {
      u.surfaceMaskMap.value = maps.surfaceMaskMap ?? this.blankMap
    }
    u.usePlanetMaps.value = u.albedoMap.value !== this.blankMap && u.surfaceMaskMap.value !== this.blankMap ? 1 : 0

    if (maps.nightLightsMap !== undefined) {
      u.nightLightsMap.value = maps.nightLightsMap ?? this.blankMap
      u.useNightLights.value = maps.nightLightsMap ? 1 : 0
      if (maps.nightLightsMap) u.nightLightsWidth.value = widthOf(maps.nightLightsMap, 2048)
    }
    if (maps.cloudMap !== undefined) {
      u.cloudMap.value = maps.cloudMap ?? this.blankMap
      u.useClouds.value = maps.cloudMap ? 1 : 0
      if (maps.cloudMap) u.cloudMapWidth.value = widthOf(maps.cloudMap, 1024)
    }
    if (maps.nightLightsIntensity !== undefined) u.nightLightsIntensity.value = maps.nightLightsIntensity
    if (maps.nightLightsColor !== undefined) {
      if (typeof maps.nightLightsColor === 'string') u.nightLightsColor.value.set(maps.nightLightsColor)
      else u.nightLightsColor.value.copy(maps.nightLightsColor)
    }
    if (maps.cloudShadowStrength !== undefined) u.cloudShadowStrength.value = maps.cloudShadowStrength
    if (maps.cloudAltitude !== undefined) u.cloudAltitude.value = maps.cloudAltitude
    if (maps.cloudOffset !== undefined) u.cloudOffset.value = maps.cloudOffset
    return this
  }

  /** Updates the planetary sphere frame and sunlight vector used by orbital maps, shadows, and night lights. */
  setPlanetFrame(center: Vec3, radius: number, sunDirection?: Vec3, sunColor?: Color | string): this {
    const u = this.uniforms
    u.planetCenter.value.set(center[0], center[1], center[2])
    u.planetRadius.value = radius
    if (sunDirection) u.sunDirection.value.set(sunDirection[0], sunDirection[1], sunDirection[2]).normalize()
    if (sunColor !== undefined) {
      if (typeof sunColor === 'string') u.sunColor.value.set(sunColor)
      else u.sunColor.value.copy(sunColor)
    }
    return this
  }

  /**
   * Picks chunks for the camera, schedules builds and swaps meshes. Call once per frame (done for you
   * when a `scene` was passed). `budgetMs` overrides `buildBudget` for main-thread builds. With a `renderer`, also
   * writes the distant canopy's newly built cover tiles to the GPU (the scene hook passes it).
   */
  update(budgetMs = this.options.buildBudget, renderer?: Renderer): void {
    this.lastUpdateMs = performance.now()
    this.frame++
    const o = this.options
    this.camera.getWorldPosition(this.camPos)
    const cam: Vec3 = [this.camPos.x + o.origin[0], this.camPos.y + o.origin[1], this.camPos.z + o.origin[2]]
    if (this.canopy) this.followCanopy(this.canopy, cam, renderer)
    const maxElevation = this.maxElevation()
    const bounds = (k: ChunkKey): ChunkBounds | undefined => {
      const e = this.entries.get(chunkId(k))
      const d = e?.data
      if (!d) return undefined
      // The LOD walk still relies on this chunk (e.g. a split ancestor of drawn chunks): keep it cached, or
      // evicting it makes the next frames fall back to coarse parents while it rebuilds.
      e.lastSeen = this.frame
      return { center: d.center, radius: d.radius, maxElevation: d.maxElevation }
    }
    const { show, need, priority } = selectChunks(this.world, cam, o, bounds, maxElevation, this.lodHistory)

    // Stale chunks keep drawing until their rebuild lands; queue them behind missing ones.
    const queue = need.map((k) => this.entry(k))
    for (const k of show) {
      const e = this.entry(k)
      e.lastSeen = this.frame
      if (e.stale) queue.push(e)
    }
    for (const e of queue) e.lastSeen = this.frame

    // Visibility.
    const shown = new Set(show.map(chunkId))
    let triangles = 0,
      deepest = 0
    for (const [id, e] of this.entries) {
      const visible = shown.has(id)
      if (e.mesh) e.mesh.visible = visible
      if (visible && e.data) {
        triangles += e.data.index.length / 3
        deepest = Math.max(deepest, e.key.level)
      }
    }

    // Build.
    const todo = queue.filter((e) => !e.building)
    if (this.pool?.size) {
      // Chunks the camera left (not needed, drawn or used by the LOD walk this frame): drop their jobs before they
      // run. Running ones finish and stay cached.
      for (const e of this.pending) if (e.lastSeen !== this.frame) this.pool.cancel(e.job!.key)
      // Missing chunks by urgency, then stale rebuilds; a job already waiting only takes its new priority. At most
      // twice what the pool runs at once wait per terrain: enough to refill workers between frames, the rest stays
      // queued here so a frame never re-prioritises hundreds of jobs.
      const after = (priority[priority.length - 1] ?? 0) + 1
      const depth = 2 * this.pool.size * this.pool.jobsPerWorker
      for (let i = 0; i < queue.length; i++) {
        if (!queue[i].building && this.pending.size >= depth) continue
        this.submit(queue[i], i < priority.length ? priority[i] : after + i)
      }
    } else {
      const start = performance.now()
      for (const e of todo) {
        this.finish(e, buildChunk(this.world, e.key, o))
        if (performance.now() - start > budgetMs) break
      }
    }

    // Free chunks nobody has needed for a while.
    for (const [id, e] of this.entries) {
      if (!e.building && !shown.has(id) && this.frame - e.lastSeen > o.keepAlive) this.drop(id, e)
    }

    const s = this.stats
    s.visible = show.length
    s.cached = this.entries.size
    s.queued = todo.length
    s.building = this.pending.size
    s.triangles = triangles
    s.deepest = deepest
  }

  /**
   * Metres from the camera to the nearest drawn chunk that reaches below `elevation` (its bounding sphere; 0 inside
   * one), or Infinity when every drawn chunk stays above it: a lower bound on how far away anything lower, such as
   * the sea, can show through the terrain. 0 while nothing is drawn. As of the last {@link WorldTerrain.update}.
   */
  distanceBelow(elevation: number): number {
    if (!this.object.visible || this.stats.visible === 0) return 0
    const o = this.options.origin
    const x = this.camPos.x + o[0],
      y = this.camPos.y + o[1],
      z = this.camPos.z + o[2]
    let best = Infinity
    for (const e of this.entries.values()) {
      const d = e.data
      if (!d || !e.mesh?.visible || d.minElevation >= elevation) continue
      best = Math.min(best, Math.hypot(d.center[0] - x, d.center[1] - y, d.center[2] - z) - d.radius)
    }
    return Math.max(0, best)
  }

  /** Frees all GPU resources, drops its worker jobs (and its own pool) and detaches from the scene and world. */
  dispose(): void {
    this.unhook()
    this.unsubscribe()
    this.setCanopy(false)
    this.clear()
    this.pool?.share(this.shareKey, undefined)
    if (this.ownsPool) this.pool?.dispose()
    this.pool = null
    this.material.dispose()
    this.object.removeFromParent()
  }

  // --- internals ------------------------------------------------------------------------------------

  // The canopy's cover clipmap needs the worker pool: its lattice tiles take ~0.15 s each to build.
  private setCanopy(on: boolean) {
    const u = this.uniforms
    this.canopy?.dispose()
    this.canopy = null
    u.canopyCover.value = this.blankCanopy
    u.canopyFar.value = 0
    if (!on || !this.pool?.size) return
    const c = this.options.canopy
    const canopy = new CanopyCover(this.world, this.pool, c.levels, c.size)
    this.canopy = canopy
    u.canopyCover.value = canopy.texture
    u.canopySize.value = canopy.size
    const f = this.world.frame
    u.canopyEast.value.set(...f.east)
    u.canopyNorth.value.set(...f.north)
    u.canopyUp.value.set(...f.up)
    u.canopyRadius.value = this.world.options.surface === 'sphere' ? this.world.options.radius : 0
    u.canopyFar.value = canopy.reach() * canopy.spacing(2)
  }

  // Camera in the cover field's local frame (as the shader maps fragments), the clipmap windows around it, and the
  // tiles that have arrived written within the upload budget.
  private followCanopy(canopy: CanopyCover, cam: Vec3, renderer?: Renderer) {
    const u = this.uniforms
    const f = this.world.frame
    const o = this.options.origin
    const [x, z] = f.localOf(cam)
    canopy.follow(x, z)
    const reach = canopy.reach()
    ;[u.canopyLevel0, u.canopyLevel1, u.canopyLevel2].forEach((l, k) => {
      const inv = 1 / canopy.spacing(k)
      l.value.set(inv, x * inv, z * inv, reach)
    })
    u.canopyFrame.value.set(f.origin[0] - o[0], f.origin[1] - o[1], f.origin[2] - o[2])
    if (renderer) canopy.upload(renderer, this.options.canopy.uploadKB * 1024)
  }

  /** Bytes of canopy cover written to the GPU by the last update (0 without a canopy). */
  get canopyUpload(): number {
    return this.canopy?.uploaded ?? 0
  }

  // The shader's ground overrides follow the world's ground settings.
  private syncGround() {
    const g = this.world.options.ground
    const u = this.uniforms
    u.rockSlope.value = g.rockSlope
    u.snowTemperature.value = g.snowTemperature
    u.sandBand.value = g.sandBand
    u.rockColor.value.set(g.colors.rock)
    u.snowColor.value.set(g.colors.snow)
    u.sandColor.value.set(g.colors.sand)
    u.mudColor.value.set(g.colors.mud)
    if (this.world.options.surface === 'sphere') {
      const o = this.options.origin
      u.planetCenter.value.set(-o[0], -o[1], -o[2])
      u.planetRadius.value = this.world.options.radius
    }
  }

  private entry(k: ChunkKey): Entry {
    const id = chunkId(k)
    let e = this.entries.get(id)
    if (!e) {
      e = { key: k, stale: false, building: false, lastSeen: this.frame }
      this.entries.set(id, e)
    }
    return e
  }

  private maxElevation(): number {
    const w = this.world.options
    return (
      w.mountains.height +
      w.volcanoes.height +
      w.hills.height +
      w.continents.curve.reduce((m, p) => Math.max(m, p[1]), 0)
    )
  }

  private submit(e: Entry, priority: number) {
    const o = this.options
    e.job ??= {
      key: `${this.shareKey}/${this.gen}/${chunkId(e.key)}`,
      request: {
        world: this.shareKey,
        key: e.key,
        settings: { resolution: o.resolution, rootSize: o.rootSize, skirt: o.skirt }
      }
    }
    // A job already waiting only takes its new priority (same promise).
    const job = this.pool!.run(CHUNK_JOB, e.job.request, { key: e.job.key, priority })
    if (e.building) return
    e.building = true
    e.stale = false
    this.pending.add(e)
    job.then(
      (result) => this.onBuilt(e, result),
      (err) => this.onFailed(e, err)
    )
  }

  private onBuilt(e: Entry, result: ChunkJobResult) {
    this.pending.delete(e)
    e.building = false
    const data: ChunkData = { ...result, index: chunkIndex(this.options.resolution, result.index) }
    if (data.version !== this.world.version && this.staleSince(e, data.version)) e.stale = true
    if (this.entries.get(chunkId(e.key)) === e) this.finish(e, data, false)
  }

  private onFailed(e: Entry, err: unknown) {
    this.pending.delete(e)
    e.building = false
    // A rebuild that never landed: the cached data is still out of date.
    if (e.data) e.stale = true
    if (isJobCancelled(err) || this.warned) return
    this.warned = true
    console.warn('threejs-biomes: a terrain chunk failed to build in a worker; retrying.', err)
  }

  // Region changes only stale what they touch; full changes stale everything (tracked via versions).
  private regionVersions: { version: number; region?: WorldRegion }[] = []
  private staleSince(e: Entry, version: number): boolean {
    for (const c of this.regionVersions)
      if (c.version > version && (!c.region || this.touches(e, c.region))) return true
    return false
  }

  private finish(e: Entry, data: ChunkData, clearStale = true) {
    e.data = data
    e.building = false
    if (clearStale) e.stale = false
    const geometry = new BufferGeometry()
    // Eight vertex buffers: WebGPU's default maxVertexBuffers. Pack into an existing one before adding a ninth.
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3))
    geometry.setAttribute('morphPosition', new BufferAttribute(data.morph, 3))
    geometry.setAttribute('normal', new BufferAttribute(data.normals, 3))
    geometry.setAttribute('color', new BufferAttribute(data.colors, 3))
    geometry.setAttribute('climate', new BufferAttribute(data.climate, 4))
    geometry.setAttribute('biomeColor', new BufferAttribute(data.biomeColors, 3))
    geometry.setAttribute('forestFloor', new BufferAttribute(data.floor, 4))
    geometry.setAttribute('canopy', new BufferAttribute(data.canopy, 4, true))
    geometry.setIndex(new BufferAttribute(data.index, 1))
    geometry.boundingSphere = new Sphere(new Vector3(), data.radius)
    const old = e.mesh
    const mesh = new Mesh(geometry, this.material)
    mesh.name = `chunk ${chunkId(e.key)}`
    mesh.castShadow = this.options.castShadow
    mesh.receiveShadow = this.options.receiveShadow
    mesh.matrixAutoUpdate = true
    mesh.userData.level = e.key.level
    mesh.userData.center = data.center
    mesh.userData.detailOffset = new Vector3(
      detailOffset(data.center[0]),
      detailOffset(data.center[1]),
      detailOffset(data.center[2])
    )
    // Far detail uses the same trick over a much longer period so kilometre-scale noise has no seam.
    mesh.userData.farOffset = new Vector3(
      farDetailOffset(data.center[0]),
      farDetailOffset(data.center[1]),
      farDetailOffset(data.center[2])
    )
    mesh.userData.morphRange = new Vector2(
      ...morphBand(this.options.lodFactor, this.options.lodMargin ?? 0.1, data.size)
    )
    mesh.visible = old?.visible ?? false
    this.place(mesh, data)
    e.mesh = mesh
    this.object.add(mesh)
    if (old) {
      old.removeFromParent()
      old.geometry.dispose()
    }
  }

  private place(mesh: Mesh, data: ChunkData) {
    const o = this.options.origin
    mesh.position.set(data.center[0] - o[0], data.center[1] - o[1], data.center[2] - o[2])
  }

  private placeMeshes() {
    for (const e of this.entries.values()) if (e.mesh && e.data) this.place(e.mesh, e.data)
    if (this.world.options.surface === 'sphere') {
      const o = this.options.origin
      this.uniforms.planetCenter.value.set(-o[0], -o[1], -o[2])
      this.uniforms.planetRadius.value = this.world.options.radius
    }
  }

  private drop(id: string, e: Entry) {
    if (e.mesh) {
      e.mesh.removeFromParent()
      e.mesh.geometry.dispose()
    }
    this.entries.delete(id)
  }

  private clear() {
    for (const e of this.pending) this.pool?.cancel(e.job!.key)
    this.pending.clear()
    this.gen++
    for (const [id, e] of this.entries) this.drop(id, e)
  }

  private sendWorld() {
    const world: SharedWorld = { options: this.world.options, version: this.world.version }
    this.pool?.share(this.shareKey, world)
  }

  private invalidate(region?: WorldRegion) {
    this.regionVersions.push({ version: this.world.version, region })
    if (this.regionVersions.length > 64) this.regionVersions.shift()
    this.sendWorld()
    for (const e of this.entries.values()) if (!region || this.touches(e, region)) e.stale = true
  }

  private touches(e: Entry, r: WorldRegion): boolean {
    const d = e.data
    if (!d) return true
    const sphere = this.world.options.surface === 'sphere'
    // Flat worlds compare x/z only (modifier heights live in y); planets compare the full 3D box.
    const [cx, cy, cz] = d.center
    const rad = d.radius
    if (cx + rad < r.min[0] || cx - rad > r.max[0] || cz + rad < r.min[2] || cz - rad > r.max[2]) return false
    if (sphere && (cy + rad < r.min[1] || cy - rad > r.max[1])) return false
    return true
  }
}

let terrains = 0

/**
 * Geomorph band `[near, far]` for a chunk, metres, per vertex. Fully fine by the moment this chunk splits
 * (its split distance plus its own reach, so even its far border is refined) and fully on its parent level by
 * the moment the parent split (the parent's split distance less the parent's reach, i.e. the nearest child
 * vertex), so neither a split nor a merge snaps.
 */
function morphBand(lodFactor: number, margin: number, size: number): [number, number] {
  const split = size * (lodFactor * (1 - margin) + 0.5)
  const near = split + size * 0.71
  // Clamped so a small lodFactor still gets a band instead of an inverted one.
  const far = Math.max(near * 1.05, split * 2 - size * 1.42)
  return [near, far]
}

function resolve(input: TerrainInput): TerrainOptions {
  const o = {
    ...DEFAULT_TERRAIN,
    ...input,
    material: { ...DEFAULT_TERRAIN.material, ...input.material },
    canopy: { ...DEFAULT_TERRAIN.canopy, ...input.canopy }
  } as TerrainOptions
  for (const k of Object.keys(o) as (keyof TerrainOptions)[]) if (o[k] === undefined) (o as any)[k] = DEFAULT_TERRAIN[k]
  return o
}
