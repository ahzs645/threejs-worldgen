import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  Vector3,
  type Camera,
  type MeshBasicNodeMaterial,
  type Node,
  type Object3D
} from 'three/webgpu'
import {
  attribute,
  cameraProjectionMatrix,
  clamp,
  Fn,
  length,
  max,
  min,
  modelViewMatrix,
  positionLocal,
  screenSize,
  uniform,
  varyingProperty,
  vec3,
  vec4
} from 'three/tsl'
import {
  CreekTiles,
  createCreekSample,
  createSample,
  createWetlandSample,
  creekLocal,
  creekSegments,
  hasCreekTile,
  pondSquares,
  SEGMENT_STRIDE,
  type LocalFrame,
  type World,
  type WorldSample,
  type WorldWorkers
} from 'threejs-biomes'
import {
  Clock,
  hookScene,
  mergeInput,
  placeInFrame,
  prepareRenderer,
  worldToFrame,
  type WaterRenderer
} from './common.ts'
import { createWaterSample, type WaterSample } from './hydrology.ts'
import {
  DEFAULT_APPEARANCE,
  applyAppearance,
  createWaterMaterial,
  createWaterUniforms,
  updateSun,
  type WaterAppearance,
  type WaterUniforms
} from './material.ts'
import type { WaterPrepass } from './prepass.ts'

/** How river water moves; shared by {@link Rivers} and {@link waterAt}. */
export interface RiverFlowOptions {
  /** River channel strength (the world's `river`, 0 … 1) where water starts. */
  minStrength: number
  /** Surface speed (m/s) at a 1% slope; speed grows with √slope. */
  flowSpeed: number
  /** Slowest flow, m/s (flat stretches still drift). */
  minFlowSpeed: number
  /** Fastest flow, m/s. */
  maxFlowSpeed: number
}

/** Every setting of {@link Rivers}. All optional on input. */
export interface RiversSettings extends WaterAppearance, RiverFlowOptions {
  /** World position that is (0, 0, 0) in render space (floating origin). */
  origin: [x: number, y: number, z: number]
  /** Edge length of a streaming tile, metres. */
  tileSize: number
  /** Grid cells per tile side. Cell size = tileSize / resolution. */
  resolution: number
  /** Radius around the camera that has river meshes, metres. Nothing is built while the camera is higher than this. */
  maxDistance: number
  /** Milliseconds per frame spent building tiles, nearest first. */
  buildBudget: number
  /** Cells the water surface extends past the wet area, so it tucks under the banks. */
  expand: number
  /** Raises (or lowers) the water surface, metres. */
  surfaceOffset: number
  /** Seconds per flow-map cycle. Longer = less visible reset, more stretching. */
  flowPeriod: number
  /** Flow speed (m/s) where rapids start foaming. */
  rapids: number
  /** Planets: distance (metres) from the tile frame's centre at which a new frame is centred on the camera. */
  reframeDistance: number
  /**
   * Draw the world's creeks (`creeks.enabled` in its options) as flowing ribbons in their channels (not along dry
   * washes), and their ponds, within `maxDistance`.
   */
  creeks: boolean
  /** `foamWidth` of creek water, metres: creeks are a few decimetres deep, so the rivers' band would whiten them. */
  creekFoamWidth: number
  /**
   * Creek ribbons rise this many metres per metre of camera distance (less near the camera), but never more than the
   * creek's uncut ground stands over its water plus a shoreline margin: see {@link creekRibbonLift}. Terrain meshes
   * coarsen with distance, so their creek channels turn into shallow troughs that no longer reach the water; the lift
   * keeps far ribbons above them. 0 draws ribbons at the water surface at every distance.
   */
  creekLift: number
  /**
   * Narrowest on-screen creek ribbon, pixels. A creek thinner than this is drawn this wide and as much more
   * transparent, so a far creek fades out as a whole instead of breaking into dashes between pixels.
   */
  creekMinPixels: number
}

/** Partial settings accepted by {@link Rivers.create}, {@link Rivers.set} and `<Rivers>`. */
export type RiversInput = Partial<RiversSettings>

/** Options for {@link Rivers.create}. */
export interface RiversOptions extends RiversInput {
  /** Camera the tiles stream around. */
  camera: Camera
  /** World whose rivers to draw (its `waterLevel` and `river` fields). Tiles rebuild when it changes. */
  world: World
  /** If given, rivers are added to it and update whenever it renders. */
  scene?: Object3D
  /** A WebGPURenderer; initialised if needed. */
  renderer?: WaterRenderer
  /**
   * Optional scene prepass (see {@link WaterPrepass}) giving the water the scene's depth, view-space
   * normals and colour in the same frame. `null` (default) = the renderer's own depth/colour readback.
   */
  prepass?: WaterPrepass | null
  /** Optional progress callback invoked during initial time-sliced river tile warmup. */
  onProgress?: (fraction: number, detail: string) => void
  /** The page's shared worker pool: creek tiles are routed there. Without one they route on this thread. */
  pool?: WorldWorkers
}

/** Live counters of {@link Rivers}. */
export interface RiversStats {
  /** Tiles in range (with or without water). */
  tiles: number
  /** Tiles with a river mesh. */
  meshes: number
  /** Triangles across all river meshes. */
  triangles: number
  /** Tiles waiting to be (re)built. */
  pending: number
  /** Creek tiles (1 km) with a creek ribbon mesh. */
  creeks: number
}

/** Default rivers: greenish, fairly clear water. */
export const DEFAULT_RIVERS: RiversSettings = {
  ...DEFAULT_APPEARANCE,
  absorption: [0.88, 0.4, 0.24],
  scatterColor: '#1f3d33',
  refraction: 0.03,
  foamWidth: 0.42,
  foam: 0.82,
  detail: 0.45,
  detailScale: 0.9,
  origin: [0, 0, 0],
  tileSize: 128,
  resolution: 48,
  maxDistance: 1000,
  buildBudget: 4,
  expand: 2,
  surfaceOffset: 0,
  flowPeriod: 2,
  rapids: 2.5,
  reframeDistance: 20_000,
  creeks: true,
  creekFoamWidth: 0.05,
  creekLift: 0.01,
  creekMinPixels: 1.5,
  minStrength: 0.02,
  flowSpeed: 1,
  minFlowSpeed: 0.15,
  maxFlowSpeed: 4
}

interface Tile {
  ix: number
  iz: number
  /** Key of the settings/world/frame the current mesh was built for. */
  built: string
  /** Creek tiles: ribbons (group 0) and ponds (group 1), each with its own material. */
  mesh: Mesh<BufferGeometry, MeshBasicNodeMaterial | MeshBasicNodeMaterial[]> | null
  seen: number
  dist: number
}

/**
 * River water surfaces for a world's noise rivers, streamed in camera-centred tiles.
 *
 * Each tile samples the world on a grid; wherever there is river water it builds a surface at the
 * river's level, extended a little so it tucks under the banks. The flow direction comes from the
 * slope of the river surface (with the across-channel part removed), and drives flow-mapped ripples
 * and foam that move downstream. Tiles build within a per-frame time budget, nearest first; most
 * tiles are rejected after a 3×3 probe, and only cells near water are sampled at full resolution. On planets, tiles live in a local frame that is
 * re-centred on the camera every `reframeDistance`.
 *
 * @example
 * ```ts
 * const rivers = await Rivers.create({ camera, scene, renderer, world, maxDistance: 2000 })
 * ```
 */
export class Rivers {
  /** Root of all river tiles (placed in the current frame). */
  readonly object = new Group()
  /** Shader uniforms (for advanced tweaks). */
  readonly uniforms: WaterUniforms = createWaterUniforms()
  /** Live counters, refreshed by {@link Rivers.update}. */
  readonly stats: RiversStats = { tiles: 0, meshes: 0, triangles: 0, pending: 0, creeks: 0 }
  /** Camera the tiles follow. */
  camera: Camera
  /** The world. */
  world: World
  /** Resolved settings. Change them with {@link Rivers.set} / {@link Rivers.reset}. */
  settings!: RiversSettings
  /** Seconds of flow time. */
  time = 0
  /** The frame tiles are built in (the world itself on flat worlds). */
  frame: LocalFrame
  /** The scene prepass in use, or `null` for the renderer's own depth/colour readback. Change it with {@link Rivers.setPrepass}. */
  prepass: WaterPrepass | null

  private input: RiversInput = {}
  private material: MeshBasicNodeMaterial | null = null
  /** Creek ribbons' material: the rivers' uniforms but their own foam band. */
  private creekMaterial: MeshBasicNodeMaterial | null = null
  /** Ponds' material: the creek water as it is (ponds are no ribbons: never widened or lifted). */
  private pondMaterial: MeshBasicNodeMaterial | null = null
  private readonly creekUniforms: WaterUniforms = {
    ...this.uniforms,
    foamWidth: uniform(DEFAULT_RIVERS.creekFoamWidth)
  }
  private readonly creekLift = uniform(DEFAULT_RIVERS.creekLift)
  private readonly creekMinPixels = uniform(DEFAULT_RIVERS.creekMinPixels)
  private environment: unknown = undefined
  private materialPrepass: WaterPrepass | null = null
  private layoutKey = ''
  private frameId = 0
  private frameVersion = -1
  private sphere = false
  private latLon: [number, number] | null = null
  private tiles = new Map<string, Tile>()
  private job: { tile: Tile; key: string; steps: Generator<void, BufferGeometry | null> } | null = null
  private retired: { geometry: BufferGeometry; frame: number }[] = []
  private frameCount = 0
  private clock = new Clock()
  private sunCache = { light: null, searched: false } as Parameters<typeof updateSun>[3]
  private unhook = () => {}
  private pool: WorldWorkers | undefined
  private creekTiles: CreekTiles | null = null
  private creekMeshes = new Map<string, Tile>()

  /** Creates rivers and builds the tiles nearest the camera so the first frame has water. */
  static async create(options: RiversOptions): Promise<Rivers> {
    await prepareRenderer(options.renderer, 'Rivers')
    const rivers = new Rivers(options)
    let spent = 0
    let initialPending = -1
    let step = 0
    while (spent < 250 && step < 30) {
      const t0 = performance.now()
      rivers.update(0, Math.min(12, Math.max(4, 250 - spent)))
      const dt = performance.now() - t0
      spent += Math.max(1, dt)
      step++
      const pending = rivers.stats.pending
      if (initialPending < 0) initialPending = pending
      const frac =
        pending === 0 ? 1 : initialPending > 0 ? Math.max(spent / 250, 1 - pending / initialPending) : spent / 250
      options.onProgress?.(Math.min(1, frac), 'Streaming river channels…')
      if (pending === 0) break
      if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    return rivers
  }

  /** Prefer {@link Rivers.create}. */
  constructor({
    camera,
    world,
    scene,
    renderer: _renderer,
    prepass = null,
    onProgress: _onProgress,
    pool,
    ...input
  }: RiversOptions) {
    this.camera = camera
    this.world = world
    this.pool = pool
    this.frame = world.frame
    this.prepass = prepass
    this.object.name = 'Rivers'
    this.object.matrixAutoUpdate = false
    this.set(input)
    if (scene) {
      scene.add(this.object)
      this.unhook = hookScene(scene, () => this.update())
    }
  }

  /** Changes settings, merging into earlier ones. Look settings apply instantly; layout and flow settings rebuild tiles (old ones stay until replaced). */
  set(input: RiversInput): this {
    mergeInput(this.input, input)
    const s = mergeInput(structuredClone(DEFAULT_RIVERS), this.input) as RiversSettings
    this.settings = s
    applyAppearance(this.uniforms, s)
    this.uniforms.flowPeriod.value = Math.max(0.1, s.flowPeriod)
    this.uniforms.rapids.value = s.rapids
    this.creekUniforms.foamWidth.value = Math.max(1e-4, s.creekFoamWidth)
    this.creekLift.value = Math.max(0, s.creekLift)
    this.creekMinPixels.value = Math.max(0, s.creekMinPixels)
    this.layoutKey = JSON.stringify([
      s.tileSize,
      s.resolution,
      s.expand,
      s.surfaceOffset,
      s.minStrength,
      s.flowSpeed,
      s.minFlowSpeed,
      s.maxFlowSpeed
    ])
    if (s.environment !== this.environment || this.prepass !== this.materialPrepass) {
      const envNode = this.material?.userData?.environmentNode as { value?: unknown } | null | undefined
      const creekEnvNode = this.creekMaterial?.userData?.environmentNode as { value?: unknown } | null | undefined
      const pondEnvNode = this.pondMaterial?.userData?.environmentNode as { value?: unknown } | null | undefined
      if (
        this.prepass === this.materialPrepass &&
        this.environment &&
        s.environment &&
        envNode &&
        creekEnvNode &&
        pondEnvNode
      ) {
        this.environment = s.environment
        envNode.value = s.environment
        creekEnvNode.value = s.environment
        pondEnvNode.value = s.environment
      } else {
        this.environment = s.environment
        this.materialPrepass = this.prepass
        this.material?.dispose()
        this.creekMaterial?.dispose()
        this.pondMaterial?.dispose()
        this.material = createWaterMaterial(this.uniforms, 'flow', s.environment, this.prepass)
        this.creekMaterial = creekRibbon(
          createWaterMaterial(this.creekUniforms, 'flow', s.environment, this.prepass),
          this.creekLift,
          this.creekMinPixels
        )
        this.pondMaterial = createWaterMaterial(this.creekUniforms, 'flow', s.environment, this.prepass)
        for (const t of this.tiles.values()) if (t.mesh) t.mesh.material = this.material
        for (const t of this.creekMeshes.values()) if (t.mesh) t.mesh.material = [this.creekMaterial, this.pondMaterial]
      }
    }
    return this
  }

  /** Uses (or drops, with `null`) a scene prepass, rebuilding the material. Dropping it restores the renderer's own readback. */
  setPrepass(prepass: WaterPrepass | null): this {
    if (prepass === this.prepass) return this
    this.prepass = prepass
    return this.set({})
  }

  /** Replaces all settings: anything not in `input` goes back to the defaults. */
  reset(input: RiversInput = {}): this {
    this.input = {}
    return this.set(input)
  }

  /** Moves the floating origin. Same as `set({ origin })`. */
  setOrigin(origin: readonly number[]): this {
    return this.set({ origin: [origin[0], origin[1], origin[2]] })
  }

  /**
   * Streams tiles around the camera, builds within the time budget and advances the flow. Called
   * automatically when a `scene` was given (and by `<Rivers>`); otherwise call it once per frame.
   * @param delta Seconds since the last frame; measured if omitted.
   * @param budget Milliseconds for tile building this frame. Defaults to `settings.buildBudget`.
   */
  update(delta: number = this.clock.tick(), budget: number = this.settings.buildBudget): void {
    const s = this.settings
    const frameNo = ++this.frameCount
    this.time += delta
    this.uniforms.time.value = this.time
    const [ox, oy, oz] = s.origin
    const cam = this.camera.getWorldPosition(_v)
    const px = cam.x + ox,
      py = cam.y + oy,
      pz = cam.z + oz

    // Frame: the world itself on flat worlds; a camera-centred tangent frame on planets.
    const sphere = this.world.options.surface === 'sphere'
    if (sphere !== this.sphere) {
      this.sphere = sphere
      this.setFrame(this.world.frame)
      this.latLon = null
    }
    if (!sphere)
      this.frame = this.world.frame // replaced on every world change; same axes
    else if (!this.latLon || Math.hypot(...pick(worldToFrame(this.frame, px, py, pz, _l))) > s.reframeDistance) {
      const len = Math.hypot(px, py, pz) || 1
      this.latLon = [(Math.asin(py / len) * 180) / Math.PI, (Math.atan2(px, pz) * 180) / Math.PI]
      this.setFrame(this.world.frameAt(...this.latLon))
    } else if (this.frameVersion !== this.world.version) {
      this.frame = this.world.frameAt(...this.latLon) // e.g. a new radius; tiles rebuild in place
    }
    this.frameVersion = this.world.version
    placeInFrame(this.object, this.frame, s.origin)
    const [cx, cy, cz] = worldToFrame(this.frame, px, py, pz, _l)

    // Tiles in range.
    const ts = s.tileSize
    const key = `${this.layoutKey}|${this.world.version}|${this.frameId}`
    const pending: Tile[] = []
    if (Math.abs(cy) < s.maxDistance) {
      const r = Math.ceil(s.maxDistance / ts)
      const ci = Math.floor(cx / ts),
        cj = Math.floor(cz / ts)
      for (let i = ci - r; i <= ci + r; i++) {
        for (let j = cj - r; j <= cj + r; j++) {
          const dx = Math.max(i * ts - cx, 0, cx - (i + 1) * ts)
          const dz = Math.max(j * ts - cz, 0, cz - (j + 1) * ts)
          const dist = Math.hypot(dx, dz)
          if (dist >= s.maxDistance) continue
          const id = `${i},${j}`
          let tile = this.tiles.get(id)
          if (!tile) this.tiles.set(id, (tile = { ix: i, iz: j, built: '', mesh: null, seen: 0, dist: 0 }))
          tile.seen = frameNo
          tile.dist = dist
          if (tile.built !== key) pending.push(tile)
        }
      }
    }
    for (const [id, tile] of this.tiles) {
      if (tile.seen === frameNo) continue
      this.removeMesh(tile)
      this.tiles.delete(id)
      if (this.job?.tile === tile) this.job = null
    }
    while (this.retired.length && frameNo - this.retired[0].frame > 60) this.retired.shift()!.geometry.dispose()

    // Build nearest first, resuming the tile in progress, until the budget is spent.
    pending.sort((a, b) => a.dist - b.dist)
    const start = performance.now()
    let next = 0
    while (performance.now() - start < budget) {
      if (!this.job || this.job.key !== key) {
        let tile = pending[next++]
        while (tile && tile.built === key) tile = pending[next++]
        if (!tile) break
        this.job = { tile, key, steps: this.buildTile(tile) }
      }
      const step = this.job.steps.next()
      if (step.done) {
        this.finish(this.job.tile, step.value)
        this.job.tile.built = key
        this.job = null
      }
    }

    this.updateCreeks(px, py, pz, cy, key, frameNo, performance.now() + Math.max(1, budget / 2))

    updateSun(this.uniforms, s.sun, this.object, this.sunCache)
    let meshes = 0,
      triangles = 0
    for (const t of [...this.tiles.values(), ...this.creekMeshes.values()])
      if (t.mesh) {
        meshes++
        triangles += (t.mesh.geometry.index?.count ?? 0) / 3
      }
    this.stats.tiles = this.tiles.size
    this.stats.meshes = meshes
    this.stats.triangles = triangles
    this.stats.pending = pending.filter((t) => t.built !== key).length
    this.stats.creeks = [...this.creekMeshes.values()].filter((t) => t.mesh).length
  }

  /**
   * Creek ribbons: one mesh per creek tile within `maxDistance`, built once the tile and its neighbours (where its
   * creeks run on) are routed, on the pool if there is one, until `deadline`.
   */
  private updateCreeks(px: number, py: number, pz: number, cy: number, key: string, frameNo: number, deadline: number) {
    const s = this.settings
    const world = this.world
    const on = s.creeks && world.options.creeks?.enabled && Math.abs(cy) < s.maxDistance
    if (!on || !creekLocal(world, px, py, pz, _c)) {
      for (const t of this.creekMeshes.values()) this.removeMesh(t)
      this.creekMeshes.clear()
      return
    }
    if (!this.creekTiles || this.creekTiles.world !== world) {
      this.creekTiles?.dispose()
      this.creekTiles = new CreekTiles({ world, pool: this.pool })
    }
    const [x, z] = _c
    const ts = this.creekTiles.tileSize
    this.creekTiles.request(x, z, s.maxDistance + ts).catch((err) => console.error(err))
    for (let tz = Math.floor((z - s.maxDistance) / ts); tz <= Math.floor((z + s.maxDistance) / ts); tz++)
      for (let tx = Math.floor((x - s.maxDistance) / ts); tx <= Math.floor((x + s.maxDistance) / ts); tx++) {
        const id = `${tx},${tz}`
        let tile = this.creekMeshes.get(id)
        if (!tile) this.creekMeshes.set(id, (tile = { ix: tx, iz: tz, built: '', mesh: null, seen: 0, dist: 0 }))
        tile.seen = frameNo
        if (tile.built === key || performance.now() > deadline) continue
        let ready = true
        for (let k = 0; k < 9 && ready; k++) ready = hasCreekTile(world, tx + (k % 3) - 1, tz + Math.floor(k / 3) - 1)
        if (!ready) continue
        this.removeMesh(tile)
        const geometry = this.creekGeometry(tx, tz)
        tile.built = key
        if (!geometry) continue
        const mesh = new Mesh(geometry, [this.creekMaterial!, this.pondMaterial!])
        mesh.name = `Creek tile ${id}`
        mesh.renderOrder = 1
        const [ax, ay, az] = geometry.userData.anchor as [number, number, number]
        mesh.position.set(ax, ay, az)
        mesh.updateMatrix()
        mesh.matrixAutoUpdate = false
        this.object.add(mesh)
        tile.mesh = mesh
      }
    for (const [id, tile] of this.creekMeshes) {
      if (tile.seen === frameNo) continue
      this.removeMesh(tile)
      this.creekMeshes.delete(id)
    }
  }

  /**
   * Ribbon of every running creek segment starting in creek tile (tx, tz): channel-wide quads at the creek's water
   * surface (it tucks under the banks), in this.frame, with flow along the creek at the river speed for its slope.
   * Then the tile's ponds: still, flat water on the lattice squares that touch them.
   */
  private creekGeometry(tx: number, tz: number): BufferGeometry | null {
    const s = this.settings
    const world = this.world
    const seg = creekSegments(world, tx, tz)
    const ponds = pondSquares(world, tx, tz)
    if (!seg.length && !ponds.length) return null
    const sphere = world.options.surface === 'sphere'
    const R = world.options.radius
    const place = (x: number, z: number, h: number, out: [number, number, number]) => {
      if (!sphere) {
        out[0] = x
        out[1] = h
        out[2] = z
        return out
      }
      const p = world.frame.basePoint(x, z, _p)
      const k = (R + h) / Math.hypot(p[0], p[1], p[2])
      return worldToFrame(this.frame, p[0] * k, p[1] * k, p[2] * k, out)
    }
    const pos: number[] = []
    const flows: number[] = []
    const local: number[] = []
    const across: number[] = []
    const rise: number[] = []
    // How far the uncut ground (no channel: the coarsest mesh's) stands over the water drawn at local (x, z).
    const over = (x: number, z: number, h: number) => {
      const p = sphere ? world.frame.basePoint(x, z, _p) : null
      return Math.max(0, world.sampleAt(p ? p[0] : x, p ? p[1] : 0, p ? p[2] : z, _g, 0, Infinity).elevation - h)
    }
    const tris: number[] = []
    let anchor: [number, number, number] | null = null
    for (let o = 0; o < seg.length; o += SEGMENT_STRIDE) {
      const len = Math.hypot(seg[o + 8] - seg[o], seg[o + 9] - seg[o + 1])
      if (len < 1e-6) continue // a creek ending in a pit
      if (!(seg[o + 16] > 0 || seg[o + 17] > 0)) continue // a dry wash
      // Flow: down the segment, at the river speed for its slope (never quite still).
      const a = place(seg[o], seg[o + 1], seg[o + 4], _a)
      const b = place(seg[o + 8], seg[o + 9], seg[o + 12], _b)
      const slope = Math.max(1e-6, (seg[o + 4] - seg[o + 12]) / len)
      const dl = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1
      const [fx, fz] = riverFlow(((a[0] - b[0]) / dl) * slope, ((a[2] - b[2]) / dl) * slope, 0, 0, 1, s)
      const base = pos.length / 3
      for (let e = 0; e < 2; e++) {
        const j = o + 8 * e
        const half = seg[j + 5] / 2
        const c = place(seg[j], seg[j + 1], seg[j + 4] + s.surfaceOffset, _b)
        const up = over(seg[j], seg[j + 1], seg[j + 4] + s.surfaceOffset)
        for (const side of [-1, 1]) {
          const v = place(
            seg[j] - seg[j + 3] * half * side,
            seg[j + 1] + seg[j + 2] * half * side,
            seg[j + 4] + s.surfaceOffset,
            _a
          )
          anchor ??= [v[0], v[1], v[2]]
          pos.push(v[0] - anchor[0], v[1] - anchor[1], v[2] - anchor[2])
          flows.push(fx, fz)
          local.push(v[0], v[2])
          across.push(v[0] - c[0], v[1] - c[1], v[2] - c[2])
          rise.push(up)
        }
      }
      tris.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
    }
    const ribbons = tris.length
    for (let o = 0; o < ponds.length; o += 5) {
      const base = pos.length / 3
      for (const [x, z] of [
        [ponds[o], ponds[o + 1]],
        [ponds[o + 2], ponds[o + 1]],
        [ponds[o], ponds[o + 3]],
        [ponds[o + 2], ponds[o + 3]]
      ]) {
        const v = place(x, z, ponds[o + 4] + s.surfaceOffset, _a)
        anchor ??= [v[0], v[1], v[2]]
        pos.push(v[0] - anchor[0], v[1] - anchor[1], v[2] - anchor[2])
        flows.push(0, 0)
        local.push(v[0], v[2])
        across.push(0, 0, 0)
        rise.push(0)
      }
      tris.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
    }
    if (!anchor) return null
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(pos, 3))
    geometry.setAttribute('aFlow', new Float32BufferAttribute(flows, 2))
    geometry.setAttribute('aLocal', new Float32BufferAttribute(local, 2))
    geometry.setAttribute('aAcross', new Float32BufferAttribute(across, 3))
    geometry.setAttribute('aRise', new Float32BufferAttribute(rise, 1))
    geometry.setIndex(tris)
    // Ribbons draw with the ribbon material (0), ponds with the plain creek water (1); no group is empty (WebGPU
    // warns on a draw of no indices).
    if (ribbons > 0) geometry.addGroup(0, ribbons, 0)
    if (tris.length > ribbons) geometry.addGroup(ribbons, tris.length - ribbons, 1)
    geometry.computeBoundingSphere()
    geometry.userData.anchor = anchor
    return geometry
  }

  private setFrame(frame: LocalFrame) {
    this.frame = frame
    this.frameId++
    for (const t of [...this.tiles.values(), ...this.creekMeshes.values()]) this.removeMesh(t)
    this.tiles.clear()
    this.creekMeshes.clear()
    this.job = null
  }

  /**
   * Builds one tile's water mesh, yielding often so the budget is respected. World samples are
   * costly, so it refines in passes: a 3×3 valley probe (river valleys are far wider than its
   * spacing), a coarse grid every 4 cells, then full resolution only in coarse cells next to water.
   */
  private *buildTile(tile: Tile): Generator<void, BufferGeometry | null> {
    const s = this.settings
    const frame = this.frame
    const ts = s.tileSize
    const res = Math.max(2, Math.floor(s.resolution))
    const cs = ts / res
    const x0 = tile.ix * ts,
      z0 = tile.iz * ts
    const sample = this.scratch

    let valley = false
    for (let k = 0; k < 9 && !valley; k++) {
      const v = frame.sample(x0 + ((k % 3) / 2) * ts, z0 + (Math.floor(k / 3) / 2) * ts, sample, ts / 4)
      valley = v.valley > 0 || v.river > 0
    }
    if (!valley) return null
    yield

    const n = res + 1
    const level = new Float32Array(n * n).fill(NaN)
    const flowLevel = new Float32Array(n * n).fill(NaN)
    const strength = new Float32Array(n * n)
    const terrain = new Float32Array(n * n).fill(NaN)
    const rawWater = new Float32Array(n * n).fill(NaN)
    const seaGrid = new Float32Array(n * n)
    const origWet = new Uint8Array(n * n)
    const done = new Uint8Array(n * n)
    const sea = this.world.options.seaLevel
    const sphere = this.world.options.surface === 'sphere' && typeof frame.basePoint === 'function' && Boolean(frame.up)
    const localSea = (wx: number, wz: number): number => {
      if (!sphere) return sea
      const p = frame.basePoint(wx, wz, _p)
      const len = Math.hypot(p[0], p[1], p[2]) || 1
      const cos = (p[0] * frame.up[0] + p[1] * frame.up[1] + p[2] * frame.up[2]) / len
      const drop = this.world.options.radius - this.world.options.radius * cos
      return sea * cos - drop
    }
    let wet = 0
    const visit = (a: number, b: number) => {
      const i = b * n + a
      if (done[i]) return origWet[i] === 1 || strength[i] > 0
      done[i] = 1
      const wx = x0 + a * cs,
        wz = z0 + b * cs
      const v = frame.sample(wx, wz, sample, cs * 2)
      const sl = localSea(wx, wz)
      strength[i] = v.river
      terrain[i] = v.elevation
      rawWater[i] = v.waterLevel
      seaGrid[i] = sl
      const riverSurface = v.waterLevel + s.surfaceOffset
      if (v.river >= s.minStrength && !Number.isNaN(v.waterLevel) && riverSurface > sl + SEA_CLEARANCE) {
        level[i] = riverSurface
        flowLevel[i] = riverSurface
        origWet[i] = 1
        wet++
      }
      return v.river > 0
    }

    const step = 4
    const m = Math.ceil(res / step) + 1 // coarse nodes per side
    const node = (k: number) => Math.min(res, k * step)
    const coarse = new Uint8Array(m * m)
    for (let b = 0; b < m; b++) {
      for (let a = 0; a < m; a++) coarse[b * m + a] = visit(node(a), node(b)) ? 1 : 0
      yield
    }
    for (let cb = 0; cb < m - 1; cb++) {
      for (let ca = 0; ca < m - 1; ca++) {
        let near = false
        for (let db = -1; db <= 2 && !near; db++)
          for (let da = -1; da <= 2; da++) {
            const a = ca + da,
              b = cb + db
            if (a >= 0 && b >= 0 && a < m && b < m && coarse[b * m + a]) {
              near = true
              break
            }
          }
        if (!near) continue
        for (let b = node(cb); b <= node(cb + 1); b++) for (let a = node(ca); a <= node(ca + 1); a++) visit(a, b)
      }
      yield
    }
    if (!wet) return null
    dilate(level, flowLevel, terrain, rawWater, seaGrid, origWet, n, s.expand, s.surfaceOffset, visit)
    return buildSurface(level, flowLevel, strength, origWet, n, cs, x0, z0, s)
  }

  private finish(tile: Tile, geometry: BufferGeometry | null) {
    this.removeMesh(tile)
    if (!geometry) return
    const mesh = new Mesh(geometry, this.material!)
    mesh.name = `River tile ${tile.ix},${tile.iz}`
    mesh.renderOrder = 1
    mesh.position.set(tile.ix * this.settings.tileSize, geometry.userData.y as number, tile.iz * this.settings.tileSize)
    mesh.updateMatrix()
    mesh.matrixAutoUpdate = false
    this.object.add(mesh)
    tile.mesh = mesh
  }

  /** Detaches a tile's mesh; its geometry is freed a while later (WebGPU may still be building a pipeline that reads it). */
  private removeMesh(tile: Tile) {
    if (!tile.mesh) return
    tile.mesh.removeFromParent()
    this.retired.push({ geometry: tile.mesh.geometry, frame: this.frameCount })
    tile.mesh = null
  }

  private scratch: WorldSample = createSample(8)

  /** Removes the rivers from the scene and frees their GPU resources. */
  dispose(): void {
    this.unhook()
    for (const t of [...this.tiles.values(), ...this.creekMeshes.values()]) if (t.mesh) t.mesh.geometry.dispose()
    this.tiles.clear()
    this.creekMeshes.clear()
    this.creekTiles?.dispose()
    for (const r of this.retired) r.geometry.dispose()
    this.retired = []
    this.material?.dispose()
    this.creekMaterial?.dispose()
    this.pondMaterial?.dispose()
    this.object.removeFromParent()
  }
}

const SEA_CLEARANCE = 0.04
const BANK_OFFSET = 0.1

/**
 * Grows the wet area by `steps` cells so river edges tuck under banks without spilling into the ocean
 * or hovering above dry terrain. New cells take the mean hydraulic level of wet neighbours for flow,
 * clamped strictly below `terrain[i] - BANK_OFFSET` for vertex Y.
 */
function dilate(
  level: Float32Array,
  flowLevel: Float32Array,
  terrain: Float32Array,
  rawWater: Float32Array,
  seaGrid: Float32Array,
  origWet: Uint8Array,
  n: number,
  steps: number,
  surfaceOffset: number,
  ensureCell: (a: number, b: number) => void
) {
  for (let k = 0; k < steps; k++) {
    const prevLevel = level.slice()
    const prevFlow = flowLevel.slice()
    for (let b = 0; b < n; b++) {
      for (let a = 0; a < n; a++) {
        const i = b * n + a
        if (!Number.isNaN(prevLevel[i])) continue
        let sum = 0,
          count = 0
        for (let db = -1; db <= 1; db++) {
          for (let da = -1; da <= 1; da++) {
            const aa = a + da,
              bb = b + db
            if (aa < 0 || bb < 0 || aa >= n || bb >= n) continue
            const ni = bb * n + aa
            const fv = prevFlow[ni]
            if (Number.isNaN(fv)) continue
            // Stop expanding past bank vertices already well underground so ridges are never tunnelled.
            if (!origWet[ni] && terrain[ni] - prevLevel[ni] >= 0.25) continue
            sum += fv
            count++
          }
        }
        if (!count) continue
        ensureCell(a, b)
        if (!Number.isNaN(rawWater[i]) && rawWater[i] + surfaceOffset <= seaGrid[i] + SEA_CLEARANCE) continue
        const mean = sum / count
        if (mean <= seaGrid[i] + SEA_CLEARANCE) continue
        flowLevel[i] = mean
        level[i] = Math.min(mean, terrain[i] - BANK_OFFSET)
      }
    }
  }
}

/** Triangulates every grid cell whose four corners have water (at least one originally wet), with per-vertex flow. */
function buildSurface(
  level: Float32Array,
  flowLevel: Float32Array,
  strength: Float32Array,
  origWet: Uint8Array,
  n: number,
  cs: number,
  x0: number,
  z0: number,
  flow: RiverFlowOptions
): BufferGeometry | null {
  const index = new Int32Array(n * n).fill(-1)
  let y = 0,
    count = 0
  for (let i = 0; i < level.length; i++)
    if (!Number.isNaN(level[i])) {
      y += level[i]
      count++
    }
  y /= count || 1
  const pos: number[] = [],
    flows: number[] = [],
    local: number[] = []
  const at = (a: number, b: number) => {
    const i = b * n + a
    if (index[i] >= 0) return index[i]
    const l = level[i]
    // Central differences where both neighbours are wet, one-sided otherwise.
    const g = (da: number, db: number, f: Float32Array) => {
      const a1 = a + da,
        b1 = b + db,
        a0 = a - da,
        b0 = b - db
      const ok1 = a1 < n && b1 < n && !Number.isNaN(f[b1 * n + a1])
      const ok0 = a0 >= 0 && b0 >= 0 && !Number.isNaN(f[b0 * n + a0])
      const span = (Number(ok1) + Number(ok0)) * cs
      return span ? ((ok1 ? f[b1 * n + a1] : f[i]) - (ok0 ? f[b0 * n + a0] : f[i])) / span : 0
    }
    const [fx, fz] = riverFlow(
      g(1, 0, flowLevel),
      g(0, 1, flowLevel),
      g(1, 0, strength),
      g(0, 1, strength),
      strength[i],
      flow
    )
    index[i] = pos.length / 3
    pos.push(a * cs, l - y, b * cs)
    flows.push(fx, fz)
    local.push(x0 + a * cs, z0 + b * cs)
    return index[i]
  }
  const tris: number[] = []
  for (let b = 0; b < n - 1; b++) {
    for (let a = 0; a < n - 1; a++) {
      const i = b * n + a
      if (
        Number.isNaN(level[i]) ||
        Number.isNaN(level[i + 1]) ||
        Number.isNaN(level[i + n]) ||
        Number.isNaN(level[i + n + 1])
      )
        continue
      if (!origWet[i] && !origWet[i + 1] && !origWet[i + n] && !origWet[i + n + 1]) continue
      const p00 = at(a, b),
        p10 = at(a + 1, b),
        p01 = at(a, b + 1),
        p11 = at(a + 1, b + 1)
      tris.push(p00, p01, p10, p10, p01, p11)
    }
  }
  if (!tris.length) return null
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geometry.setAttribute('aFlow', new Float32BufferAttribute(flows, 2))
  geometry.setAttribute('aLocal', new Float32BufferAttribute(local, 2))
  geometry.setIndex(tris)
  geometry.computeBoundingSphere()
  geometry.userData.y = y
  return geometry
}

/**
 * Surface velocity (m/s, x and z) of a river from the gradients of its water level and of the
 * channel strength: downhill along the level, with the across-channel part removed (water runs
 * along the channel), at `flowSpeed·√(slope / 1%)`, faster mid-channel.
 */
export function riverFlow(
  levelDx: number,
  levelDz: number,
  riverDx: number,
  riverDz: number,
  strength: number,
  o: RiverFlowOptions
): [number, number] {
  let fx = -levelDx,
    fz = -levelDz
  const g = Math.hypot(riverDx, riverDz)
  if (g > 1e-9) {
    const nx = riverDx / g,
      nz = riverDz / g
    const d = fx * nx + fz * nz
    fx -= d * nx
    fz -= d * nz
  }
  const slope = Math.hypot(fx, fz)
  if (slope < 1e-9) return [0, 0]
  const speed =
    Math.min(o.maxFlowSpeed, Math.max(o.minFlowSpeed, o.flowSpeed * Math.sqrt(slope / 0.01))) *
    (0.6 + 0.4 * Math.min(1, strength))
  return [(fx / slope) * speed, (fz / slope) * speed]
}

/** Anything that samples a world at local (x, z): a `World` (its main frame) or a `LocalFrame`. */
export interface WaterSource {
  /** Samples the world at local (x, z). */
  sample(x: number, z: number, out?: WorldSample): WorldSample
}

const _s = createSample(8)
const _n = createSample(8)
/**
 * Water at local (x, z) of a world or frame: sea or river level, depth and (for rivers) surface flow
 * velocity — for gameplay, buoyancy and particles. Waves are not included (see `Ocean.waterAt`).
 */
export function waterAt(
  source: WaterSource,
  x: number,
  z: number,
  out: WaterSample = createWaterSample(),
  flow: Partial<RiverFlowOptions> = {}
): WaterSample {
  const o = { ...DEFAULT_RIVERS, ...flow }
  const s = source.sample(x, z, _s)
  out.flowX = 0
  out.flowZ = 0
  if (Number.isNaN(s.waterLevel)) {
    out.kind = 'none'
    out.level = NaN
    out.depth = 0
    return out
  }
  const level = s.waterLevel,
    river = s.river
  out.level = level
  out.depth = Math.max(0, level - s.elevation)
  if (river < o.minStrength && s.creek > 0 && 'creekAt' in source) {
    // A creek channel (worlds only: their creeks live in the world's own coordinates).
    const c = (source as World).creekAt(x, z, _c2)
    if (c.distance < c.width / 2) {
      out.kind = 'creek'
      const slope = Math.max(1e-6, c.slope)
      ;[out.flowX, out.flowZ] = riverFlow(-c.flowX * slope, -c.flowZ * slope, 0, 0, 1, o)
      return out
    }
  }
  if (river < o.minStrength && 'wetlandAt' in source && level === (source as World).wetlandAt(x, z, _w).pond) {
    out.kind = 'pond' // still water in a hollow (worlds only)
    return out
  }
  if (river < o.minStrength) {
    out.kind = 'sea'
    return out
  }
  out.kind = 'river'
  const e = 1
  const probe = (px: number, pz: number) => {
    const n = source.sample(px, pz, _n)
    return [Number.isNaN(n.waterLevel) ? level : n.waterLevel, n.river]
  }
  const [lx1, rx1] = probe(x + e, z),
    [lx0, rx0] = probe(x - e, z)
  const [lz1, rz1] = probe(x, z + e),
    [lz0, rz0] = probe(x, z - e)
  const [fx, fz] = riverFlow(
    (lx1 - lx0) / (2 * e),
    (lz1 - lz0) / (2 * e),
    (rx1 - rx0) / (2 * e),
    (rz1 - rz0) / (2 * e),
    river,
    o
  )
  out.flowX = fx
  out.flowZ = fz
  return out
}

const _v = new Vector3()
const _l: [number, number, number] = [0, 0, 0]
/** Distance (metres) below which {@link creekRibbonLift} grows with its square: ground views keep their creeks as they are. */
const LIFT_NEAR = 30

/**
 * How far {@link Rivers} lifts a creek ribbon `distance` metres from the camera, metres: `creekLift · d² / (d + 30)`,
 * about `creekLift · d` far away and much less near (23 cm at 40 m for 0.01), but at most `over` (how far the creek's
 * uncut ground stands over its water: the most a coarse terrain mesh can rise there) plus a shoreline margin of
 * `0.05 + 0.0005 · d`. Mirrors the creek ribbon shader.
 */
export function creekRibbonLift(distance: number, creekLift: number, over = Infinity): number {
  const d = Math.max(0, distance)
  return Math.min((Math.max(0, creekLift) * d * d) / (d + LIFT_NEAR), over + 0.05 + 0.0005 * d)
}

/**
 * Turns the creek water material into a ribbon one: each ribbon vertex rises by {@link creekRibbonLift} (`lift` per
 * metre, at most its `aRise` attribute plus the margin) along the mesh's up axis, and a ribbon narrower on screen than
 * `minPixels` (the `aAcross` attribute: centreline to vertex) is widened to it, its alpha cut by the same share. Ponds
 * keep the plain creek water (their basins stay in coarse meshes, and under this material they were not drawn at all).
 */
function creekRibbon(
  material: MeshBasicNodeMaterial,
  lift: Node<'float'>,
  minPixels: Node<'float'>
): MeshBasicNodeMaterial {
  const ink = varyingProperty('float', 'vCreekInk')
  const inner = (material.positionNode as Node<'vec3'> | null) ?? positionLocal
  material.positionNode = Fn(() => {
    const across = attribute('aAcross', 'vec3')
    const centre = positionLocal.sub(across)
    const view = modelViewMatrix.mul(vec4(centre, 1))
    const d = length(view.xyz)
    const cap = attribute('aRise', 'float').add(0.05).add(d.mul(0.0005))
    // Half the ribbon's on-screen width, pixels: its centre and this edge projected.
    const a = cameraProjectionMatrix.mul(view)
    const b = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(positionLocal, 1)))
    const ndc = b.xy.div(max(b.w, 1e-6)).sub(a.xy.div(max(a.w, 1e-6)))
    const halfPx = length(ndc.mul(screenSize).mul(0.5))
    const want = max(minPixels.mul(0.5), 1e-6)
    const grow = clamp(want.div(max(halfPx, 1e-6)), 1, 32)
    const rise = min(lift.mul(d).mul(d).div(d.add(LIFT_NEAR)), cap)
    ink.assign(min(halfPx.div(want), 1))
    return inner.add(across.mul(grow.sub(1))).add(vec3(0, rise, 0))
  })()
  const color = material.colorNode as Node<'vec4'>
  material.colorNode = Fn(() => {
    const c = color.toVar()
    return vec4(c.rgb, c.a.mul(ink))
  })()
  return material
}

const _p: [number, number, number] = [0, 0, 0]
const _a: [number, number, number] = [0, 0, 0]
const _b: [number, number, number] = [0, 0, 0]
const _c: [number, number] = [0, 0]
const _g = createSample(8)
const _c2 = createCreekSample()
const _w = createWetlandSample()
const pick = (p: [number, number, number]): [number, number] => [p[0], p[2]]
