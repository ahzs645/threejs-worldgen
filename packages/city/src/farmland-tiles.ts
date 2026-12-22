import { BufferAttribute, BufferGeometry, Group, Mesh, type Camera, type Object3D } from 'three/webgpu'
import { cameraPosition, length, positionLocal } from 'three/tsl'
import { isJobCancelled, type SharedWorld, type World, type WorldWorkers } from 'threejs-biomes'
import { subscribeScene } from 'threejs-heightfield'
import { createCityUniforms } from './facade-material.ts'
import { createFieldMaterial } from './field-material.ts'
import {
  DEFAULT_FARMLAND_LOOK,
  FARMLAND_JOB,
  farmlandGeometry,
  type FarmlandJob,
  type FarmlandLook
} from './land-use.ts'
import type { MeshData } from './mesh-builder.ts'

/** Options of {@link FarmlandTiles}. */
export interface FarmlandTilesOptions {
  /** The world; its `landUse` (a `SettlementLandUse`) says where farmland is. */
  world: World
  /** Fields load around this camera (its position is in the world's local frame). */
  camera: Camera
  /** The page's shared worker pool (serving `threejs-city/worker`); without one, squares build here, one per update. */
  pool?: WorldWorkers
  /** How fields look. */
  look?: Partial<FarmlandLook>
  /** Fields are drawn within this distance of the camera, metres (default 2500). */
  distance?: number
  /** Side of a square of fields, metres (default 512: one square's mesh stays under ~230 KB, added one per frame). */
  size?: number
  /** Above this height over the ground the fields are hidden and unloaded, metres (default 8000). */
  maxAltitude?: number
  /** Jobs on the pool at once (default 2). */
  jobs?: number
  /** If given, the fields are added to it and update whenever it renders. */
  scene?: Object3D
}

interface Tile {
  key: string
  jobKey: string
  job: FarmlandJob
  priority: number
  wanted: number
  submitted: boolean
  done: boolean
  mesh?: Mesh
}

let shares = 0

/**
 * The farmland of the world's land use drawn around a camera: squares of crop fields, pasture and orchard grass
 * (`farmlandFields`) built as jobs on the shared worker pool, nearest first, and drawn with the farm field material
 * (rows, tramlines, headlands) draped on the ground. At most one square is added per frame.
 *
 * @example
 * ```ts
 * world.landUse = new SettlementLandUse(world, { population: { seed: 11 }, pool })
 * const farmland = new FarmlandTiles({ world, camera, pool, scene })
 * ```
 */
export class FarmlandTiles {
  /** Field meshes of every loaded square. */
  readonly object = new Group()
  /** Shader uniforms of the fields (`roadWeather`: wetness, snow). */
  readonly uniforms = createCityUniforms()
  private readonly world: World
  private readonly camera: Camera
  private readonly pool: WorldWorkers | null
  private readonly look: FarmlandLook
  private readonly distance: number
  private readonly size: number
  private readonly maxAltitude: number
  private readonly jobs: number
  private readonly material
  private readonly tiles = new Map<string, Tile>()
  private readonly ready: [Tile, MeshData][] = []
  private readonly shareKey = `city.farmland#${++shares}`
  private landUse: unknown
  private frame = 0
  private inflight = 0
  private unhook = () => {}
  private unsubscribe: () => void

  constructor(options: FarmlandTilesOptions) {
    this.world = options.world
    this.camera = options.camera
    this.pool = options.pool?.size ? options.pool : null
    this.look = { ...DEFAULT_FARMLAND_LOOK, ...options.look }
    this.distance = options.distance ?? 2500
    this.size = options.size ?? 512
    this.maxAltitude = options.maxAltitude ?? 8000
    this.jobs = options.jobs ?? 2
    this.material = createFieldMaterial(this.uniforms, this.look)
    // Coarse terrain levels sit off the true ground the fields follow: pull each vertex towards the camera by a share of
    // its distance (as the corridor ribbons do).
    const toCamera = cameraPosition.sub(positionLocal)
    this.material.positionNode = positionLocal.add(toCamera.normalize().mul(length(toCamera).mul(0.003).add(0.2)))
    this.object.name = 'FarmlandTiles'
    this.landUse = this.world.landUse
    this.share()
    this.unsubscribe = this.world.onChange(() => this.reset())
    if (options.scene) {
      options.scene.add(this.object)
      this.unhook = subscribeScene(options.scene, () => this.update())
    }
  }

  /** Squares waiting or building. */
  get pending(): number {
    let n = this.ready.length
    for (const t of this.tiles.values()) if (t.submitted && !t.done) n++
    return n
  }

  /** Loads the squares around the camera, drops the rest and adds at most one finished square. Call once per frame. */
  update(): void {
    this.frame++
    if (this.world.landUse !== this.landUse) this.reset()
    const p = this.camera.position
    const high = !this.world.landUse || p.y - this.world.frame.height(p.x, p.z) > this.maxAltitude
    this.object.visible = !high
    const S = this.size
    if (!high) {
      const r = this.distance
      for (let tz = Math.floor((p.z - r) / S); tz <= Math.floor((p.z + r) / S); tz++)
        for (let tx = Math.floor((p.x - r) / S); tx <= Math.floor((p.x + r) / S); tx++) {
          const d = Math.hypot(
            Math.max(tx * S - p.x, 0, p.x - (tx + 1) * S),
            Math.max(tz * S - p.z, 0, p.z - (tz + 1) * S)
          )
          if (d <= r) this.want(tx, tz, d)
        }
    }
    for (const [key, t] of this.tiles)
      if (this.frame - t.wanted > 60) {
        if (t.submitted && !t.done) this.pool?.cancel(t.jobKey)
        this.drop(key, t)
      }
    if (this.pool) this.submitNearest()
    else if (!high) this.buildOne()
    const next = this.ready.shift()
    if (next && this.tiles.get(next[0].key) === next[0]) this.add(next[0], next[1])
  }

  /** Removes everything and stops loading. */
  dispose(): void {
    this.unhook()
    this.unsubscribe()
    this.clear()
    this.pool?.share(this.shareKey, undefined)
    this.material.dispose()
    this.object.removeFromParent()
  }

  private want(tx: number, tz: number, d: number) {
    const key = `${tx},${tz}`
    const t = this.tiles.get(key)
    if (t) {
      t.wanted = this.frame
      t.priority = d
      return
    }
    this.tiles.set(key, {
      key,
      jobKey: `${this.shareKey}@${this.world.version}:${key}`,
      job: { world: this.shareKey, x: tx, z: tz, size: this.size, look: this.look },
      priority: d,
      wanted: this.frame,
      submitted: false,
      done: false
    })
  }

  private submitNearest() {
    while (this.inflight < this.jobs) {
      let best: Tile | null = null
      for (const t of this.tiles.values()) if (!t.submitted && (!best || t.priority < best.priority)) best = t
      if (!best) return
      const t = best
      t.submitted = true
      this.inflight++
      ;(this.pool as WorldWorkers).run(FARMLAND_JOB, t.job, { key: t.jobKey, priority: 1e6 + t.priority }).then(
        (mesh) => {
          this.inflight--
          if (this.tiles.get(t.key) === t) this.ready.push([t, mesh])
        },
        (err) => {
          this.inflight--
          if (this.tiles.get(t.key) === t) t.submitted = false
          if (!isJobCancelled(err)) console.warn('FarmlandTiles: square build failed', err)
        }
      )
    }
  }

  // Without a pool: the nearest square, on this thread.
  private buildOne() {
    let best: Tile | null = null
    for (const t of this.tiles.values()) if (!t.submitted && (!best || t.priority < best.priority)) best = t
    if (!best) return
    best.submitted = true
    const { x, z, size, look } = best.job
    this.ready.push([best, farmlandGeometry(this.world, x * size, z * size, size, look)])
  }

  private add(t: Tile, d: MeshData) {
    t.done = true
    if (!d.count) return
    const g = new BufferGeometry()
    for (const name in d.attributes) g.setAttribute(name, new BufferAttribute(d.attributes[name], d.itemSizes[name]))
    g.setIndex(new BufferAttribute(d.index, 1))
    g.computeBoundingSphere()
    const mesh = new Mesh(g, this.material)
    mesh.name = `farmland-${t.key}`
    mesh.receiveShadow = true
    this.object.add(mesh)
    t.mesh = mesh
  }

  private drop(key: string, t: Tile) {
    if (t.mesh) {
      t.mesh.geometry.dispose()
      t.mesh.removeFromParent()
    }
    this.tiles.delete(key)
  }

  private reset() {
    this.clear()
    this.landUse = this.world.landUse
    this.share()
  }

  private share() {
    const shared: SharedWorld = { options: this.world.options, version: this.world.version }
    const landUse = this.world.landUse
    if (landUse) shared.landUse = landUse.data
    this.pool?.share(this.shareKey, shared)
  }

  private clear() {
    for (const [key, t] of this.tiles) {
      if (t.submitted && !t.done) this.pool?.cancel(t.jobKey)
      this.drop(key, t)
    }
    this.ready.length = 0
  }
}
