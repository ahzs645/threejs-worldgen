import { INITIAL_LOG_SCALE, nedoForward, type NedoGraph, type NedoHistory } from './network.ts'

/**
 * The cloth NeDO optimizes: rest geometry, topology and the incremental potential's gradient (inertia, gravity,
 * Neo-Hookean-style membrane stretching, dihedral bending, penalty contact with friction against capsules and a ground
 * plane), transcribed from NeDO's Warp kernels (nedo/energy/kernels.py). Everything here also runs on the GPU in
 * {@link NedoCloth}; this CPU version is the reference the tests check.
 */

/** Cloth material, NeDO's units: N/m stiffnesses (thickness included) and kg/m² density. */
export interface ClothMaterial {
  /** Areal density in kg/m². */
  density: number
  /** Shear (first Lamé) stiffness in N/m. */
  stretch: number
  /** Area stiffness in N/m (added to `stretch` for the bulk term). */
  area: number
  /** Bending stiffness: `0.5 · bend · restLength · angle²` per hinge. */
  bend: number
  /** Coulomb friction against bodies and the ground. */
  friction: number
}

/** NeDO's `jump` example material: a light dress fabric. */
export const DEFAULT_CLOTH_MATERIAL: ClothMaterial = { density: 0.2, stretch: 12, area: 20, bend: 3e-4, friction: 0.3 }

/** Contact and time-step settings, NeDO's `config.yaml` with the `jump` example's overrides. */
export interface ClothPhysics {
  /** Time step in seconds; the network was trained at 1/300. */
  dt: number
  /** Gravity in m/s² (along −Y). */
  gravity: number
  /** Distance from a body or the ground at which contact starts, metres. */
  contactRadius: number
  /** Contact penalty stiffness. */
  contactStiffness: number
  /** Friction smoothing distance per second (`friction_eps`; times `dt` it is the slip length). */
  frictionEps: number
  /** Optimizer iterations per step. */
  iterations: number
  /** Largest per-iteration step the optimizer remembers: the cap NeDO's DAT puts on its log scale, metres. */
  maxStep: number
}

/** NeDO's defaults for garments on a moving body. */
export const DEFAULT_CLOTH_PHYSICS: ClothPhysics = {
  dt: 1 / 300,
  gravity: 9.81,
  contactRadius: 0.008,
  contactStiffness: 2000,
  frictionEps: 0.01,
  iterations: 5,
  // 0.5 · DAT gamma (0.85) · query radius (0.01), as in the jump example.
  maxStep: 0.5 * 0.85 * 0.01
}

/** Floats per capsule in a collider block (see {@link ClothColliders}). */
export const CAPSULE_FLOATS = 16

/**
 * What the cloth collides with during one step. Capsules are 16 floats each: the pose at the end of the step
 * (`x, y, z, radius`, then quaternion `x, y, z, w`) and at its start (`x, y, z, halfHeight`, quaternion); the core
 * segment runs along local ±Y by `halfHeight`. The ground is a plane (point and unit normal); `null` for none.
 */
export interface ClothColliders {
  capsules: Float32Array
  count: number
  ground: [number, number, number, number, number, number] | null
}

/** Rest geometry, topology and per-vertex adjacency of a triangle cloth. */
export interface ClothModel {
  vertices: number
  rest: Float32Array
  faces: Int32Array
  /** Inverse rest shape matrix per face: `dm00, dm10, dm01, dm11` (NeDO's naming). */
  dmInverse: Float32Array
  area: Float32Array
  mass: Float32Array
  /** Hinges: opposite vertex of each face, then the shared edge, 4 per interior edge. */
  hinges: Int32Array
  hingeWeight: Float32Array
  /** Vertex → face corners (`face · 3 + corner`), CSR. */
  faceStart: Int32Array
  faceCorner: Int32Array
  /** Vertex → hinge slots (`hinge · 4 + slot`), CSR. */
  hingeStart: Int32Array
  hingeSlot: Int32Array
  /** The network's graph: mesh edges both ways plus a self loop. */
  graph: NedoGraph
  pinned: Uint8Array
}

function csr(n: number, pairs: [number, number][]): { start: Int32Array; items: Int32Array } {
  const start = new Int32Array(n + 1)
  for (const [v] of pairs) start[v + 1]++
  for (let i = 0; i < n; i++) start[i + 1] += start[i]
  const fill = start.slice(0, n)
  const items = new Int32Array(pairs.length)
  for (const [v, item] of pairs) items[fill[v]++] = item
  return { start, items }
}

/** Builds the model of a triangle mesh at rest (`rest`, xyz per vertex), with `pinned` vertices driven from outside. */
export function buildClothModel(
  rest: Float32Array,
  faces: Int32Array,
  pinned: Uint8Array,
  material: ClothMaterial = DEFAULT_CLOTH_MATERIAL
): ClothModel {
  const n = rest.length / 3
  const f = faces.length / 3
  const dmInverse = new Float32Array(4 * f)
  const area = new Float32Array(f)
  const mass = new Float32Array(n)
  const p = (i: number) => [rest[3 * i], rest[3 * i + 1], rest[3 * i + 2]]
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a: number[], b: number[]) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ]
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const unit = (a: number[]) => {
    const l = Math.hypot(a[0], a[1], a[2])
    return [a[0] / l, a[1] / l, a[2] / l]
  }
  for (let t = 0; t < f; t++) {
    const x0 = p(faces[3 * t])
    const first = sub(p(faces[3 * t + 1]), x0)
    const second = sub(p(faces[3 * t + 2]), x0)
    const normal = cross(first, second)
    const a = 0.5 * Math.hypot(normal[0], normal[1], normal[2])
    if (!(a > 1e-12)) throw new Error(`cloth face ${t} has no area`)
    const basis0 = unit(first)
    const basis1 = unit(cross(unit(normal), basis0))
    // dm[i][j] = basis_i · edge_j; NeDO stores its inverse.
    const m00 = dot(basis0, first)
    const m01 = dot(basis0, second)
    const m10 = dot(basis1, first)
    const m11 = dot(basis1, second)
    const det = m00 * m11 - m01 * m10
    const i00 = m11 / det
    const i01 = -m01 / det
    const i10 = -m10 / det
    const i11 = m00 / det
    dmInverse.set([i00, i10, i01, i11], 4 * t)
    area[t] = a
    for (let c = 0; c < 3; c++) mass[faces[3 * t + c]] += (a / 3) * material.density
  }

  // Edges, and the two faces on each interior edge.
  const edgeFaces = new Map<number, number[]>()
  for (let t = 0; t < f; t++)
    for (let c = 0; c < 3; c++) {
      const a = faces[3 * t + c]
      const b = faces[3 * t + ((c + 1) % 3)]
      const key = Math.min(a, b) * n + Math.max(a, b)
      const list = edgeFaces.get(key)
      if (list) list.push(t)
      else edgeFaces.set(key, [t])
    }
  const hinges: number[] = []
  const hingeWeight: number[] = []
  const neighborPairs: [number, number][] = []
  for (let i = 0; i < n; i++) neighborPairs.push([i, i])
  for (const [key, list] of edgeFaces) {
    const a = Math.floor(key / n)
    const b = key % n
    neighborPairs.push([a, b], [b, a])
    if (list.length !== 2) continue
    const opposite = list.map((t) => {
      for (let c = 0; c < 3; c++) {
        const v = faces[3 * t + c]
        if (v !== a && v !== b) return v
      }
      return -1
    })
    hinges.push(opposite[0], opposite[1], a, b)
    hingeWeight.push(material.bend * Math.hypot(...sub(p(b), p(a))))
  }
  const facePairs: [number, number][] = []
  for (let t = 0; t < f; t++) for (let c = 0; c < 3; c++) facePairs.push([faces[3 * t + c], 3 * t + c])
  const hingePairs: [number, number][] = []
  for (let h = 0; h < hinges.length / 4; h++)
    for (let s = 0; s < 4; s++) hingePairs.push([hinges[4 * h + s], 4 * h + s])
  const faceCsr = csr(n, facePairs)
  const hingeCsr = csr(n, hingePairs)
  const graphCsr = csr(n, neighborPairs)
  return {
    vertices: n,
    rest,
    faces,
    dmInverse,
    area,
    mass,
    hinges: Int32Array.from(hinges),
    hingeWeight: Float32Array.from(hingeWeight),
    faceStart: faceCsr.start,
    faceCorner: faceCsr.items,
    hingeStart: hingeCsr.start,
    hingeSlot: hingeCsr.items,
    graph: { rowStart: graphCsr.start, neighbors: graphCsr.items },
    pinned
  }
}

type V = [number, number, number]
const vsub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const vadd = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const vscale = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s]
const vdot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const vcross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const vlen = (a: V) => Math.sqrt(vdot(a, a))

/** NeDO's C¹ extension of the stretching density below `det = 1e-20`. */
export function stretchCoefficients(material: ClothMaterial): { mu: number; bulk: number; slope: number } {
  const bulk = material.area + material.stretch
  return { mu: material.stretch, bulk, slope: (bulk * (1e-10 - 1) - material.stretch) / 2e-10 }
}

/** Stretching energy of one face and its gradient on the 2nd and 3rd corners (the 1st gets `−g1 − g2`). */
export function stretching(a: V, b: V, dm: ArrayLike<number>, area: number, mu: number, bulk: number, slope: number) {
  const [dm00, dm10, dm01, dm11] = [dm[0], dm[1], dm[2], dm[3]]
  const f0 = vadd(vscale(a, dm00), vscale(b, dm10))
  const f1 = vadd(vscale(a, dm01), vscale(b, dm11))
  const cross = vcross(f0, f1)
  const det = vdot(cross, cross)
  const ratio = Math.sqrt(Math.max(det, 1e-20))
  let density = 0.5 * mu * (vdot(f0, f0) + vdot(f1, f1) - 2 * ratio) + 0.5 * bulk * (ratio - 1) ** 2
  if (det < 1e-20) density += slope * (det - 1e-20)
  const derivative = det < 1e-20 ? slope : (bulk * (ratio - 1) - mu) / (2 * ratio)
  const p0 = vscale(vadd(vscale(f0, mu), vscale(vcross(f1, cross), 2 * derivative)), area)
  const p1 = vscale(vadd(vscale(f1, mu), vscale(vcross(cross, f0), 2 * derivative)), area)
  return {
    value: area * density,
    g1: vadd(vscale(p0, dm00), vscale(p1, dm01)),
    g2: vadd(vscale(p0, dm10), vscale(p1, dm11))
  }
}

/** Bending energy of one hinge (opposite vertices x0, x1; shared edge x2–x3) and its gradient per vertex. */
export function bending(x0: V, x1: V, x2: V, x3: V, weight: number) {
  const zero: V = [0, 0, 0]
  const a = vsub(x2, x0)
  const b = vsub(x3, x0)
  const c = vsub(x3, x1)
  const d = vsub(x2, x1)
  const first = vcross(a, b)
  const second = vcross(c, d)
  const edge = vsub(x3, x2)
  const al = vlen(first)
  const bl = vlen(second)
  const el = vlen(edge)
  if (al < 1e-6 || bl < 1e-6 || el < 1e-6) return { value: 0, g: [zero, zero, zero, zero] }
  const n1 = vscale(first, 1 / al)
  const n2 = vscale(second, 1 / bl)
  const tangent = vscale(edge, 1 / el)
  const cross = vcross(n1, n2)
  const cosine = vdot(n1, n2)
  const sine = vdot(tangent, cross)
  const angle = Math.atan2(sine, cosine)
  const scale = (weight * angle) / (cosine * cosine + sine * sine)
  const dc = -sine * scale
  const ds = cosine * scale
  const nd = (n: V, l: number, g: V) => vscale(vsub(g, vscale(n, vdot(n, g))), 1 / l)
  const g1 = nd(n1, al, vadd(vscale(n2, dc), vscale(vcross(n2, tangent), ds)))
  const g2 = nd(n2, bl, vadd(vscale(n1, dc), vscale(vcross(tangent, n1), ds)))
  const ge = nd(tangent, el, vscale(cross, ds))
  const ga = vcross(b, g1)
  const gb = vcross(g1, a)
  const gc = vcross(d, g2)
  const gd = vcross(g2, c)
  return {
    value: 0.5 * weight * angle * angle,
    g: [vscale(vadd(ga, gb), -1), vscale(vadd(gc, gd), -1), vsub(vadd(ga, gd), ge), vadd(vadd(gb, gc), ge)] as V[]
  }
}

function rotate(q: ArrayLike<number>, o: number, v: V): V {
  // v + 2w(q × v) + 2 q × (q × v)
  const qv: V = [q[o], q[o + 1], q[o + 2]]
  const w = q[o + 3]
  const t = vscale(vcross(qv, v), 2)
  return vadd(vadd(v, vscale(t, w)), vcross(qv, t))
}

/**
 * Contact planes of a vertex at `start` against the colliders, as NeDO linearizes body contact once per step: the
 * closest surface point at the end-of-step pose, its outward normal, and how far that material point moved over the
 * step (for friction). Capsules farther than `reach` are skipped.
 */
export function contactPlanes(start: V, colliders: ClothColliders, reach = 0.25): { point: V; normal: V; moved: V }[] {
  const out: { point: V; normal: V; moved: V }[] = []
  const c = colliders.capsules
  for (let k = 0; k < colliders.count; k++) {
    const o = k * CAPSULE_FLOATS
    const center: V = [c[o], c[o + 1], c[o + 2]]
    const radius = c[o + 3]
    const half = c[o + 11]
    const axis = rotate(c, o + 4, [0, 1, 0])
    const along = Math.max(-half, Math.min(half, vdot(vsub(start, center), axis)))
    const core = vadd(center, vscale(axis, along))
    const away = vsub(start, core)
    const distance = vlen(away)
    if (distance - radius > reach) continue
    const normal = distance > 1e-9 ? vscale(away, 1 / distance) : rotate(c, o + 4, [0, 0, -1])
    const point = vadd(core, vscale(normal, radius))
    // Same material point at the start pose: into the body frame at the end pose, back out at the start pose.
    const local = vsub(point, center)
    const qEnd = [-c[o + 4], -c[o + 5], -c[o + 6], c[o + 7]]
    const body = rotate(qEnd, 0, local)
    const before = vadd([c[o + 8], c[o + 9], c[o + 10]], rotate(c, o + 12, body))
    out.push({ point, normal, moved: vsub(point, before) })
  }
  if (colliders.ground) {
    const g = colliders.ground
    out.push({ point: [g[0], g[1], g[2]], normal: [g[3], g[4], g[5]], moved: [0, 0, 0] })
  }
  return out
}

/** NeDO's contact potential load: `k · p² / r` for penetration `p` into the contact radius `r`. */
export function contactLoad(gap: number, radius: number, stiffness: number): number {
  const penetration = Math.max(radius - gap, 0)
  return (stiffness * penetration * penetration) / radius
}

/** Gradient of NeDO's smoothed friction work for slip `relative` across `normal` under `load` (already × μ). */
export function frictionGradient(relative: V, normal: V, load: number, epsilon: number): V {
  const tangent = vsub(relative, vscale(normal, vdot(relative, normal)))
  const distance = vlen(tangent)
  if (!(distance > 0)) return [0, 0, 0]
  const ratio = Math.min(distance / epsilon, 1)
  const derivative = distance < epsilon ? load * ratio * (2 - ratio) : load
  const g = vscale(tangent, derivative / distance)
  return vsub(g, vscale(normal, vdot(g, normal)))
}

/**
 * Gradient of the incremental potential at `x`: inertia toward `inertial`, gravity, stretching, bending, and body
 * contact with friction through `planes` (per vertex, from {@link contactPlanes} at the step's start `current`).
 * Pinned vertices get zero.
 */
export function clothGradient(
  model: ClothModel,
  material: ClothMaterial,
  physics: ClothPhysics,
  x: Float32Array,
  inertial: Float32Array,
  current: Float32Array,
  planes: { point: V; normal: V; moved: V }[][],
  out = new Float32Array(x.length)
): Float32Array {
  const { mu, bulk, slope } = stretchCoefficients(material)
  const dt = physics.dt
  const at = (i: number): V => [x[3 * i], x[3 * i + 1], x[3 * i + 2]]
  const epsilon = physics.frictionEps * dt
  for (let i = 0; i < model.vertices; i++) {
    if (model.pinned[i]) {
      out.fill(0, 3 * i, 3 * i + 3)
      continue
    }
    const xi = at(i)
    const m = model.mass[i]
    let g = vscale(vsub(xi, [inertial[3 * i], inertial[3 * i + 1], inertial[3 * i + 2]]), m / (dt * dt))
    g[1] += physics.gravity * m
    for (const plane of planes[i]) {
      const load = contactLoad(
        vdot(vsub(xi, plane.point), plane.normal),
        physics.contactRadius,
        physics.contactStiffness
      )
      if (!(load > 0)) continue
      g = vsub(g, vscale(plane.normal, load))
      const relative = vsub(vsub(xi, [current[3 * i], current[3 * i + 1], current[3 * i + 2]]), plane.moved)
      g = vadd(g, frictionGradient(relative, plane.normal, material.friction * load, epsilon))
    }
    for (let e = model.faceStart[i]; e < model.faceStart[i + 1]; e++) {
      const face = Math.floor(model.faceCorner[e] / 3)
      const corner = model.faceCorner[e] % 3
      const x0 = at(model.faces[3 * face])
      const s = stretching(
        vsub(at(model.faces[3 * face + 1]), x0),
        vsub(at(model.faces[3 * face + 2]), x0),
        model.dmInverse.subarray(4 * face, 4 * face + 4),
        model.area[face],
        mu,
        bulk,
        slope
      )
      g = vadd(g, corner === 0 ? vscale(vadd(s.g1, s.g2), -1) : corner === 1 ? s.g1 : s.g2)
    }
    for (let e = model.hingeStart[i]; e < model.hingeStart[i + 1]; e++) {
      const h = Math.floor(model.hingeSlot[e] / 4)
      const slot = model.hingeSlot[e] % 4
      const ids = model.hinges.subarray(4 * h, 4 * h + 4)
      g = vadd(g, bending(at(ids[0]), at(ids[1]), at(ids[2]), at(ids[3]), model.hingeWeight[h]).g[slot])
    }
    out.set(g, 3 * i)
  }
  return out
}

/** Live state of a cloth on the CPU reference solver. */
export interface ClothState {
  positions: Float32Array
  velocity: Float32Array
  previousVelocity: Float32Array
  history: NedoHistory
}

/** A cloth at rest with an empty optimizer history. */
export function clothState(model: ClothModel, positions = model.rest): ClothState {
  const n = model.vertices
  return {
    positions: positions.slice(),
    velocity: new Float32Array(3 * n),
    previousVelocity: new Float32Array(3 * n),
    history: {
      lastGradient: new Float32Array(3 * n),
      lastUpdate: new Float32Array(3 * n),
      logScale: new Float32Array(3).fill(INITIAL_LOG_SCALE)
    }
  }
}

/**
 * One time step of NeDO's solver on the CPU: the adaptive inertial prediction, then `physics.iterations` learned
 * optimizer updates, pinned vertices held at `pins` (xyz per vertex; read only where pinned).
 */
export function stepCloth(
  model: ClothModel,
  material: ClothMaterial,
  physics: ClothPhysics,
  state: ClothState,
  colliders: ClothColliders,
  pins?: Float32Array
): void {
  const n = model.vertices
  const { dt, gravity } = physics
  const x = state.positions
  const inertial = new Float32Array(3 * n)
  const candidate = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) inertial[3 * i + a] = x[3 * i + a] + dt * state.velocity[3 * i + a]
    candidate.set(inertial.subarray(3 * i, 3 * i + 3), 3 * i)
    // Adaptive start: fall by as much of a gravity step as the vertex was slowing down by.
    const dy = Math.min(
      Math.max((state.previousVelocity[3 * i + 1] - state.velocity[3 * i + 1]) * dt, 0),
      gravity * dt * dt
    )
    candidate[3 * i + 1] -= dy
    if (model.pinned[i] && pins) {
      inertial.set(pins.subarray(3 * i, 3 * i + 3), 3 * i)
      candidate.set(pins.subarray(3 * i, 3 * i + 3), 3 * i)
    }
  }
  const planes = Array.from({ length: n }, (_, i) => contactPlanes([x[3 * i], x[3 * i + 1], x[3 * i + 2]], colliders))
  const gradient = new Float32Array(3 * n)
  const maxLog = Math.log(physics.maxStep)
  for (let it = 0; it < physics.iterations; it++) {
    clothGradient(model, material, physics, candidate, inertial, x, planes, gradient)
    const { update, logScale } = nedoForward(gradient, state.history, model.pinned, model.graph)
    for (let i = 0; i < n; i++)
      for (let a = 0; a < 3; a++) {
        const k = 3 * i + a
        const next = model.pinned[i] && pins ? pins[k] : candidate[k] + update[k]
        state.history.lastUpdate[k] = next - candidate[k]
        candidate[k] = next
      }
    state.history.lastGradient.set(gradient)
    for (let a = 0; a < 3; a++) state.history.logScale[a] = Math.min(logScale[a], maxLog)
  }
  for (let k = 0; k < 3 * n; k++) {
    state.previousVelocity[k] = state.velocity[k]
    state.velocity[k] = (candidate[k] - x[k]) / dt
    x[k] = candidate[k]
  }
}
