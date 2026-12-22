import { Quaternion, Vector3 } from 'three/webgpu'

/** A point or size `[x, y, z]`, world space. */
export type Vec3 = [number, number, number]

/** A ball: a boulder, a barrel lying on its side seen end-on, a ball. */
export interface SphereCollider {
  shape: 'sphere'
  /** Centre. */
  center: Vec3
  /** Radius in metres. */
  radius: number
  /** What the ragdoll's contact events report it hit (default `''`). */
  tag?: string
}

/** A capsule: a tree trunk, a post, a log. */
export interface CapsuleCollider {
  shape: 'capsule'
  /** One end of the core segment (a trunk's base). */
  a: Vec3
  /** The other end. */
  b: Vec3
  /** Radius in metres. */
  radius: number
  /** What the ragdoll's contact events report it hit (default `''`). */
  tag?: string
}

/** A box: a crate, a bench, a car body, a wall. */
export interface BoxCollider {
  shape: 'box'
  /** Centre. */
  center: Vec3
  /** Full size along its own X, Y and Z, metres. */
  size: Vec3
  /** Orientation as a quaternion `[x, y, z, w]` (default none). */
  rotation?: [number, number, number, number]
  /** What the ragdoll's contact events report it hit (default `''`). */
  tag?: string
}

/** A static shape ragdolls collide with, as plain JSON. */
export type Collider = SphereCollider | CapsuleCollider | BoxCollider

const _v = new Vector3()
const _w = new Vector3()

/** Closest point to `p` on segment `a`-`b`, as the parameter along it (0 at `a`). */
export function segmentParam(p: Vector3, a: Vector3, b: Vector3): number {
  const d = _w.subVectors(b, a)
  const len2 = d.lengthSq()
  return len2 > 1e-18 ? Math.min(1, Math.max(0, _v.subVectors(p, a).dot(d) / len2)) : 0
}

/** A {@link Collider} with its numbers unpacked once, so a contact query allocates nothing. */
export class Shape {
  readonly collider: Collider
  readonly tag: string
  readonly kind: 0 | 1 | 2
  readonly a = new Vector3()
  readonly b = new Vector3()
  readonly half = new Vector3()
  readonly rotation = new Quaternion()
  readonly inverse = new Quaternion()
  readonly radius: number
  readonly min = new Vector3()
  readonly max = new Vector3()

  constructor(c: Collider) {
    this.collider = c
    this.tag = c.tag ?? ''
    if (c.shape === 'sphere') {
      this.kind = 0
      this.a.fromArray(c.center)
      this.b.copy(this.a)
      this.radius = c.radius
    } else if (c.shape === 'capsule') {
      this.kind = 1
      this.a.fromArray(c.a)
      this.b.fromArray(c.b)
      this.radius = c.radius
    } else {
      this.kind = 2
      this.a.fromArray(c.center)
      this.half.fromArray(c.size).multiplyScalar(0.5)
      if (c.rotation) this.rotation.fromArray(c.rotation).normalize()
      this.inverse.copy(this.rotation).invert()
      this.radius = 0
    }
    if (this.kind === 2) {
      // The box's extent along each world axis: |R| · half.
      const e = this.half
      const m = [0, 1, 2].map((i) =>
        _v
          .set(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0)
          .applyQuaternion(this.inverse)
          .toArray()
      )
      const ext = m.map(([x, y, z]) => Math.abs(x) * e.x + Math.abs(y) * e.y + Math.abs(z) * e.z)
      this.min.set(this.a.x - ext[0], this.a.y - ext[1], this.a.z - ext[2])
      this.max.set(this.a.x + ext[0], this.a.y + ext[1], this.a.z + ext[2])
    } else {
      const r = this.radius
      this.min.copy(this.a).min(this.b).subScalar(r)
      this.max.copy(this.a).max(this.b).addScalar(r)
    }
  }

  /** Signed distance from `p` to the surface (negative inside), with the outward normal there in `normal`. */
  distance(p: Vector3, normal: Vector3): number {
    if (this.kind !== 2) {
      const t = this.kind === 0 ? 0 : segmentParam(p, this.a, this.b)
      normal.subVectors(p, _v.copy(this.a).lerp(this.b, t))
      const len = normal.length()
      if (len < 1e-12) normal.set(0, 1, 0)
      else normal.divideScalar(len)
      return len - this.radius
    }
    const l = _v.subVectors(p, this.a).applyQuaternion(this.inverse)
    const h = this.half
    const qx = Math.abs(l.x) - h.x
    const qy = Math.abs(l.y) - h.y
    const qz = Math.abs(l.z) - h.z
    const ox = Math.max(qx, 0)
    const oy = Math.max(qy, 0)
    const oz = Math.max(qz, 0)
    const out = Math.sqrt(ox * ox + oy * oy + oz * oz)
    if (out > 0) normal.set(Math.sign(l.x) * ox, Math.sign(l.y) * oy, Math.sign(l.z) * oz).divideScalar(out)
    else if (qx >= qy && qx >= qz) normal.set(l.x < 0 ? -1 : 1, 0, 0)
    else if (qy >= qz) normal.set(0, l.y < 0 ? -1 : 1, 0)
    else normal.set(0, 0, l.z < 0 ? -1 : 1)
    normal.applyQuaternion(this.rotation)
    return out > 0 ? out : Math.max(qx, qy, qz)
  }

  /**
   * Where along segment `p0`-`p1` it comes deepest into this shape (the minimum of the signed distance, 0 to 1):
   * exact for spheres and capsules, a golden-section search for boxes (the distance along a segment is convex there).
   */
  deepest(p0: Vector3, p1: Vector3): number {
    if (this.kind === 0) return segmentParam(this.a, p0, p1)
    if (this.kind === 1) return segmentParams(p0, p1, this.a, this.b)
    let lo = 0
    let hi = 1
    const g = 0.6180339887498949
    let x1 = hi - g * (hi - lo)
    let x2 = lo + g * (hi - lo)
    let f1 = this.distance(_p.copy(p0).lerp(p1, x1), _n)
    let f2 = this.distance(_p.copy(p0).lerp(p1, x2), _n)
    for (let i = 0; i < 16; i++) {
      if (f1 <= f2) {
        hi = x2
        x2 = x1
        f2 = f1
        x1 = hi - g * (hi - lo)
        f1 = this.distance(_p.copy(p0).lerp(p1, x1), _n)
      } else {
        lo = x1
        x1 = x2
        f1 = f2
        x2 = lo + g * (hi - lo)
        f2 = this.distance(_p.copy(p0).lerp(p1, x2), _n)
      }
    }
    return (lo + hi) / 2
  }
}

const _p = new Vector3()
const _n = new Vector3()
const _d1 = new Vector3()
const _d2 = new Vector3()
const _r = new Vector3()

/** Parameter on segment p0-p1 of its closest point to segment q0-q1. */
function segmentParams(p0: Vector3, p1: Vector3, q0: Vector3, q1: Vector3): number {
  const d1 = _d1.subVectors(p1, p0)
  const d2 = _d2.subVectors(q1, q0)
  const r = _r.subVectors(p0, q0)
  const a = d1.dot(d1)
  const e = d2.dot(d2)
  const f = d2.dot(r)
  if (a <= 1e-12) return 0
  const c = d1.dot(r)
  if (e <= 1e-12) return Math.min(1, Math.max(0, -c / a))
  const b = d1.dot(d2)
  const den = a * e - b * b
  let s = den > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0
  const t = (b * s + f) / e
  if (t < 0) s = Math.min(1, Math.max(0, -c / a))
  else if (t > 1) s = Math.min(1, Math.max(0, (b - c) / a))
  return s
}

/** Signed distance from `p` to a collider's surface (negative inside), with the outward normal in `normal`. */
export function colliderDistance(c: Collider, p: Vector3, normal: Vector3): number {
  return new Shape(c).distance(p, normal)
}

/** Settings of a {@link ColliderSet}. */
export interface ColliderSetOptions {
  /** Side of the broadphase grid's cells in metres (on X and Z); about the size of a typical collider. */
  cellSize: number
}

/**
 * The static colliders ragdolls hit besides the ground (props, tree trunks, rocks), in a uniform grid on X and Z, so
 * a query costs the same with ten colliders or ten thousand. Give one set to many ragdolls (`sim.colliders`,
 * `RagdollDeps.colliders`); add and remove colliders at any time.
 */
export class ColliderSet {
  /** Grid cell size in metres. */
  readonly cellSize: number
  /** How many colliders the last {@link ColliderSet.query} looked at (for tests and profiling). */
  lastVisited = 0
  private readonly shapes: (Shape | undefined)[] = []
  private readonly cells = new Map<number, number[]>()
  private readonly stamps: number[] = []
  private stamp = 0
  private count = 0

  constructor({ cellSize = 4 }: Partial<ColliderSetOptions> = {}) {
    this.cellSize = cellSize
  }

  /** Number of colliders in the set. */
  get size(): number {
    return this.count
  }

  /** Adds a collider; returns its id (ids count up from 0 and are never reused). */
  add(collider: Collider): number {
    const id = this.shapes.length
    const s = new Shape(collider)
    this.shapes.push(s)
    this.stamps.push(0)
    this.count++
    this.each(s.min, s.max, (key) => {
      const list = this.cells.get(key)
      if (list) list.push(id)
      else this.cells.set(key, [id])
    })
    return id
  }

  /** Removes a collider by id; false if there was none. */
  remove(id: number): boolean {
    const s = this.shapes[id]
    if (!s) return false
    this.each(s.min, s.max, (key) => {
      const list = this.cells.get(key)!
      list.splice(list.indexOf(id), 1)
      if (!list.length) this.cells.delete(key)
    })
    this.shapes[id] = undefined
    this.count--
    return true
  }

  /** Removes every collider. */
  clear(): void {
    this.shapes.length = this.stamps.length = 0
    this.cells.clear()
    this.count = 0
  }

  /** The collider with this id. */
  get(id: number): Collider | undefined {
    return this.shapes[id]?.collider
  }

  /** @internal Its unpacked shape. */
  shape(id: number): Shape | undefined {
    return this.shapes[id]
  }

  /** World-space bounds of collider `id` into `min` and `max`. */
  bounds(id: number, min: Vector3, max: Vector3): void {
    const s = this.shapes[id]
    if (s) {
      min.copy(s.min)
      max.copy(s.max)
    }
  }

  /** Ids of the colliders whose bounds overlap the box `min`-`max`, in id order of discovery, into `out`. */
  query(min: Vector3, max: Vector3, out: number[] = []): number[] {
    const stamp = ++this.stamp
    let visited = 0
    this.each(min, max, (key) => {
      const list = this.cells.get(key)
      if (!list) return
      for (const id of list) {
        if (this.stamps[id] === stamp) continue
        this.stamps[id] = stamp
        visited++
        const s = this.shapes[id]!
        if (
          s.min.x <= max.x &&
          s.max.x >= min.x &&
          s.min.y <= max.y &&
          s.max.y >= min.y &&
          s.min.z <= max.z &&
          s.max.z >= min.z
        )
          out.push(id)
      }
    })
    this.lastVisited = visited
    return out
  }

  /** Calls `fn` with the packed key of every grid cell under the box. */
  private each(min: Vector3, max: Vector3, fn: (key: number) => void) {
    const c = this.cellSize
    const x0 = Math.floor(min.x / c)
    const x1 = Math.floor(max.x / c)
    const z0 = Math.floor(min.z / c)
    const z1 = Math.floor(max.z / c)
    // Packed index: exact for |cell| < 2^24.
    for (let ix = x0; ix <= x1; ix++)
      for (let iz = z0; iz <= z1; iz++) fn((ix + 0x1000000) * 0x2000000 + (iz + 0x1000000))
  }
}
