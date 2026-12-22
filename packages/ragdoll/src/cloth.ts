import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  MeshStandardNodeMaterial,
  Vector4,
  type ComputeNode,
  type Renderer
} from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  abs,
  clamp,
  cross,
  dot,
  exp,
  float,
  instanceIndex,
  instancedArray,
  int,
  length,
  localId,
  max,
  min,
  negateOnBackSide,
  normalize,
  select,
  sqrt,
  storage,
  tanh,
  transformNormalToView,
  uniform,
  uniformArray,
  varying,
  vec3,
  vec4,
  vertexIndex,
  workgroupArray,
  workgroupBarrier,
  workgroupId,
  atan
} from 'three/tsl'
import {
  CAPSULE_FLOATS,
  DEFAULT_CLOTH_MATERIAL,
  DEFAULT_CLOTH_PHYSICS,
  buildClothModel,
  stretchCoefficients,
  type ClothMaterial,
  type ClothModel,
  type ClothPhysics
} from './nedo/model.ts'
import { INITIAL_LOG_SCALE, MIN_LOG_SCALE, MLP, OFFSET, WIDTH, nedoWeights } from './nedo/network.ts'

/** Most capsules a cloth collides with (the humanoid has 15). */
export const MAX_CLOTH_BODIES = 16
const TINY = 1.1754943508222875e-38
/** Bodies farther than this from a vertex at the start of a step get no contact plane, metres. */
const REACH = 0.25

/**
 * A flat `cols × rows` triangle grid, `width × depth` metres in the XZ plane (row 0 at z = 0, rows toward +Z),
 * diagonals alternating so it bends the same both ways. Vertex `r · cols + c`.
 */
export function clothGrid(cols: number, rows: number, width: number, depth: number) {
  const positions = new Float32Array(cols * rows * 3)
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      positions.set([(c / (cols - 1) - 0.5) * width, 0, (r / (rows - 1)) * depth], 3 * (r * cols + c))
  const faces: number[] = []
  for (let r = 0; r < rows - 1; r++)
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c
      const b = a + 1
      const d = a + cols
      const e = d + 1
      if ((r + c) % 2) faces.push(a, d, b, b, d, e)
      else faces.push(a, d, e, a, e, b)
    }
  return { positions, faces: Int32Array.from(faces) }
}

/** How a {@link NedoCloth} is built: the mesh, its pins and NeDO's physics. */
export interface NedoClothOptions {
  /** Rest positions, xyz per vertex, world space (also the starting shape unless `start` is given). */
  rest: Float32Array
  /** Triangles, 3 indices each. */
  faces: Int32Array
  /**
   * Pins, 4 floats per vertex: the vertex's offset in its body's frame (xyz) and the body index, or −1 for a free
   * vertex. Pinned vertices follow their body exactly.
   */
  pins: Float32Array
  /** Optional long-range stretch constraints, one (pinned vertex index, maximum length) pair per vertex. */
  tethers?: Float32Array
  /** Starting positions (default `rest`). */
  start?: Float32Array
  material?: Partial<ClothMaterial>
  physics?: Partial<ClothPhysics>
  /** Colour of the cloth (default a deep red). */
  color?: number
}

// Quaternion rotation in TSL: v + 2w(q × v) + 2 q × (q × v).
const rotate = (q: any, v: any) => {
  const t = cross(q.xyz, v).mul(2)
  return v.add(t.mul(q.w)).add(cross(q.xyz, t))
}
const silu = (x: any) => x.div(exp(x.negate()).add(1))
// Abramowitz and Stegun 7.1.26 (|error| < 1.5e-7): WGSL has no erf.
const erf = (x: any) => {
  const a = abs(x)
  const t = float(1).div(a.mul(0.3275911).add(1))
  const poly = t
    .mul(1.061405429)
    .sub(1.453152027)
    .mul(t)
    .add(1.421413741)
    .mul(t)
    .sub(0.284496736)
    .mul(t)
    .add(0.254829592)
    .mul(t)
  return select(x.lessThan(0), float(-1), float(1)).mul(float(1).sub(poly.mul(exp(a.mul(a).negate()))))
}
const gelu = (x: any) => x.mul(0.5).mul(erf(x.mul(Math.SQRT1_2)).add(1))
const softClip = (x: any) => tanh(x.div(10)).mul(10)

/**
 * A cloth simulated on the GPU by NeDO, the Neural Deformable Optimizer (Zhou, Zhou, Cao, Macklin and Chen 2026):
 * each time step minimizes the cloth's incremental potential (inertia, gravity, membrane stretching, bending, contact
 * with friction) by running the authors' pretrained graph network as the optimizer for a few iterations, instead of
 * Newton or projective-dynamics solves. Everything runs in WebGPU compute (TSL); the network's 113,574 weights live in
 * one storage buffer, and each of its layers runs as one workgroup per vertex.
 *
 * It collides with up to {@link MAX_CLOTH_BODIES} moving capsules (posed by {@link NedoCloth.setBodies}) and a ground
 * plane; it does not collide with itself (NeDO's cloth-cloth contact is left out), and it does not push back on the
 * bodies.
 */
export class NedoCloth {
  /** Add this to the scene: the cloth, drawn straight from the simulation's position buffer. */
  readonly mesh: Mesh
  readonly model: ClothModel
  readonly material: ClothMaterial
  readonly physics: ClothPhysics
  private readonly renderer: Renderer
  private readonly n: number
  private readonly bodyData: Vector4[]
  private readonly u = {
    dt: uniform(1 / 300),
    bodyCount: uniform(0, 'int'),
    ground: uniform(new Vector4(0, -1e9, 0, 0)),
    groundNormal: uniform(new Vector4(0, 1, 0, 0))
  }
  private readonly bodies: any
  private readonly buf: Record<string, any>
  private readonly passes: ComputeNode[] = []
  private readonly step: ComputeNode[]
  private readonly iterate: ComputeNode[]
  private readonly finish: ComputeNode[]
  private readonly reset: ComputeNode
  private started = false

  constructor(renderer: Renderer, options: NedoClothOptions) {
    this.renderer = renderer
    this.material = { ...DEFAULT_CLOTH_MATERIAL, ...options.material }
    this.physics = { ...DEFAULT_CLOTH_PHYSICS, ...options.physics }
    const n = options.rest.length / 3
    // The network kernels run one workgroup per vertex and read the vertex from workgroupId.x, which WebGPU caps at
    // 65535 per dispatch dimension.
    if (n > 65535) throw new Error(`NedoCloth takes at most 65535 vertices, got ${n}`)
    this.n = n
    const pinned = new Uint8Array(n)
    for (let i = 0; i < n; i++) pinned[i] = options.pins[4 * i + 3] >= 0 ? 1 : 0
    const model = buildClothModel(options.rest, options.faces, pinned, this.material)
    this.model = model
    this.bodyData = Array.from({ length: 4 * MAX_CLOTH_BODIES }, () => new Vector4())
    this.bodies = uniformArray(this.bodyData, 'vec4')

    // Packed static data, to stay within WebGPU's 8 storage buffers per kernel.
    const f = model.faces.length / 3
    const h = model.hinges.length / 4
    const topoParts = {
      faceStart: model.faceStart,
      faceCorner: model.faceCorner,
      hingeStart: model.hingeStart,
      hingeSlot: model.hingeSlot,
      faces: model.faces,
      hinges: model.hinges,
      rowStart: model.graph.rowStart,
      neighbors: model.graph.neighbors
    }
    const T: Record<keyof typeof topoParts, number> = {} as any
    let size = 0
    for (const [k, v] of Object.entries(topoParts)) {
      T[k as keyof typeof topoParts] = size
      size += v.length
    }
    const topo = new Int32Array(size)
    for (const [k, v] of Object.entries(topoParts)) topo.set(v, T[k as keyof typeof topoParts])
    const G = { mass: 0, dm: n, area: n + 4 * f, hingeWeight: n + 5 * f }
    const geo = new Float32Array(n + 5 * f + h)
    geo.set(model.mass, G.mass)
    geo.set(model.dmInverse, G.dm)
    geo.set(model.area, G.area)
    geo.set(model.hingeWeight, G.hingeWeight)
    let degree = 0
    for (let i = 0; i < n; i++) degree = Math.max(degree, model.graph.rowStart[i + 1] - model.graph.rowStart[i])

    const vec4s = (data?: Float32Array) => {
      const a = new Float32Array(4 * n)
      if (data) for (let i = 0; i < n; i++) a.set(data.subarray(3 * i, 3 * i + 3), 4 * i)
      return a
    }
    const startPositions = options.start ?? options.rest
    this.buf = {
      topo: instancedArray(topo, 'int').toReadOnly(),
      geo: instancedArray(geo, 'float').toReadOnly(),
      weights: instancedArray(nedoWeights(), 'float').toReadOnly(),
      pins: instancedArray(Float32Array.from(options.pins), 'vec4').toReadOnly(),
      x: instancedArray(vec4s(startPositions), 'vec4'),
      vel: instancedArray(2 * n, 'vec4'), // velocity, then previous velocity
      inertial: instancedArray(n, 'vec4'),
      cand: instancedArray(vec4s(startPositions), 'vec4'),
      grad: instancedArray(n, 'vec4'),
      hist: instancedArray(2 * n, 'vec4'), // last gradient, then last update
      // rms, log scale xyz (clamped, the history), this iteration's log scale xyz (unclamped)
      scal: instancedArray(Float32Array.from([1, ...Array(6).fill(INITIAL_LOG_SCALE), 0]), 'float'),
      h0: instancedArray(n * WIDTH, 'float'),
      v: instancedArray(n * WIDTH, 'float'),
      hn: instancedArray(n * WIDTH, 'float'),
      dir: instancedArray(4 * n, 'float'),
      normal: instancedArray(n, 'vec4')
    }
    if (options.tethers) this.buf.tethers = instancedArray(options.tethers, 'vec2').toReadOnly()
    const b = this.buf
    const top = (k: keyof typeof T, i: any) => b.topo.element(int(i).add(T[k]))
    const W = (offset: number, i: any) => b.weights.element(int(i).add(offset))
    const pinBody = (i: any) => int(b.pins.element(i).w)
    const pinTarget = (i: any) => {
      const p = b.pins.element(i)
      const k = int(p.w).mul(4)
      return this.bodies.element(k).xyz.add(rotate(this.bodies.element(k.add(1)), p.xyz))
    }
    const { mu, bulk, slope } = stretchCoefficients(this.material)
    const mat = this.material
    const phys = this.physics
    const u = this.u
    const maxLog = Math.log(phys.maxStep)

    // Predict: inertial position, and NeDO's adaptive start (fall by as much of a gravity step as the vertex was
    // slowing by). Pinned vertices go to their body.
    const predict = Fn(() => {
      const i = int(instanceIndex)
      const p = b.x.element(i).xyz
      const v = b.vel.element(i).xyz
      const pv = b.vel.element(int(n).add(i)).xyz
      const inert = p.add(v.mul(u.dt)).toVar()
      const dy = clamp(pv.y.sub(v.y).mul(u.dt), 0, u.dt.mul(u.dt).mul(phys.gravity))
      const target = inert.sub(vec3(0, dy, 0)).toVar()
      If(pinBody(i).greaterThanEqual(0), () => {
        inert.assign(pinTarget(i))
        target.assign(inert)
      })
      b.inertial.element(i).assign(vec4(inert, 0))
      b.cand.element(i).assign(vec4(target, 0))
    })().compute(n, [64])

    // Gradient of the incremental potential at the candidate, gathered per vertex (no float atomics in WGSL).
    const gradient = Fn(() => {
      const i = int(instanceIndex)
      const g = vec3(0).toVar()
      If(pinBody(i).lessThan(0), () => {
        const xi = b.cand.element(i).xyz.toVar()
        const start = b.x.element(i).xyz.toVar()
        const m = b.geo.element(i.add(G.mass))
        g.assign(xi.sub(b.inertial.element(i).xyz).mul(m.div(u.dt.mul(u.dt))))
        g.y.addAssign(m.mul(phys.gravity))
        const epsilon = u.dt.mul(phys.frictionEps)
        const contact = (point: any, normal: any, moved: any) => {
          const gap = dot(xi.sub(point), normal)
          const pen = max(float(phys.contactRadius).sub(gap), 0)
          const load = pen
            .mul(pen)
            .mul(phys.contactStiffness / phys.contactRadius)
            .toVar()
          If(load.greaterThan(0), () => {
            g.subAssign(normal.mul(load))
            const rel = xi.sub(start).sub(moved)
            const tangent = rel.sub(normal.mul(dot(rel, normal))).toVar()
            const dist = length(tangent).toVar()
            If(dist.greaterThan(0), () => {
              const ratio = min(dist.div(epsilon), 1)
              const mload = load.mul(mat.friction)
              const derivative = select(dist.lessThan(epsilon), mload.mul(ratio).mul(ratio.oneMinus().add(1)), mload)
              const fg = tangent.mul(derivative.div(dist)).toVar()
              g.addAssign(fg.sub(normal.mul(dot(fg, normal))))
            })
          })
        }
        Loop(MAX_CLOTH_BODIES, ({ i: k }: any) => {
          If(int(k).lessThan(u.bodyCount), () => {
            const o = int(k).mul(4)
            const end = this.bodies.element(o)
            const qEnd = this.bodies.element(o.add(1))
            const begin = this.bodies.element(o.add(2))
            const qBegin = this.bodies.element(o.add(3))
            const axis = rotate(qEnd, vec3(0, 1, 0))
            const along = clamp(dot(start.sub(end.xyz), axis), begin.w.negate(), begin.w)
            const core = end.xyz.add(axis.mul(along))
            const away = start.sub(core).toVar()
            const dist = length(away)
            If(dist.sub(end.w).lessThan(REACH), () => {
              const normal = select(dist.greaterThan(1e-9), away.div(dist), rotate(qEnd, vec3(0, 0, -1))).toVar()
              const point = core.add(normal.mul(end.w)).toVar()
              const local = rotate(vec4(qEnd.xyz.negate(), qEnd.w), point.sub(end.xyz))
              contact(point, normal, point.sub(begin.xyz.add(rotate(qBegin, local))))
            })
          })
        })
        contact(u.ground.xyz, u.groundNormal.xyz, vec3(0))

        const at = (v: any) => b.cand.element(v).xyz
        Loop({ start: top('faceStart', i), end: top('faceStart', i.add(1)), type: 'int' }, ({ i: e }: any) => {
          const entry = top('faceCorner', e)
          const face = entry.div(3)
          const corner = entry.mod(3)
          const x0 = at(top('faces', face.mul(3)))
          const a = at(top('faces', face.mul(3).add(1))).sub(x0)
          const c = at(top('faces', face.mul(3).add(2))).sub(x0)
          const dmBase = face.mul(4).add(G.dm)
          const dm00 = b.geo.element(dmBase)
          const dm10 = b.geo.element(dmBase.add(1))
          const dm01 = b.geo.element(dmBase.add(2))
          const dm11 = b.geo.element(dmBase.add(3))
          const area = b.geo.element(face.add(G.area))
          const f0 = a.mul(dm00).add(c.mul(dm10)).toVar()
          const f1 = a.mul(dm01).add(c.mul(dm11)).toVar()
          const cr = cross(f0, f1).toVar()
          const det = dot(cr, cr)
          const ratio = sqrt(max(det, 1e-20))
          const derivative = select(det.lessThan(1e-20), float(slope), ratio.sub(1).mul(bulk).sub(mu).div(ratio.mul(2)))
          const p0 = f0
            .mul(mu)
            .add(cross(f1, cr).mul(derivative.mul(2)))
            .mul(area)
            .toVar()
          const p1 = f1
            .mul(mu)
            .add(cross(cr, f0).mul(derivative.mul(2)))
            .mul(area)
            .toVar()
          const g1 = p0.mul(dm00).add(p1.mul(dm01))
          const g2 = p0.mul(dm10).add(p1.mul(dm11))
          g.addAssign(select(corner.equal(0), g1.add(g2).negate(), select(corner.equal(1), g1, g2)))
        })
        Loop({ start: top('hingeStart', i), end: top('hingeStart', i.add(1)), type: 'int' }, ({ i: e }: any) => {
          const entry = top('hingeSlot', e)
          const hinge = entry.div(4)
          const slot = entry.mod(4)
          const x0 = at(top('hinges', hinge.mul(4)))
          const x1 = at(top('hinges', hinge.mul(4).add(1)))
          const x2 = at(top('hinges', hinge.mul(4).add(2)))
          const x3 = at(top('hinges', hinge.mul(4).add(3)))
          const a = x2.sub(x0).toVar()
          const bb = x3.sub(x0).toVar()
          const c = x3.sub(x1).toVar()
          const d = x2.sub(x1).toVar()
          const first = cross(a, bb).toVar()
          const second = cross(c, d).toVar()
          const edge = x3.sub(x2).toVar()
          const al = length(first).toVar()
          const bl = length(second).toVar()
          const el = length(edge).toVar()
          If(al.greaterThanEqual(1e-6).and(bl.greaterThanEqual(1e-6)).and(el.greaterThanEqual(1e-6)), () => {
            const n1 = first.div(al).toVar()
            const n2 = second.div(bl).toVar()
            const tangent = edge.div(el).toVar()
            const cr = cross(n1, n2).toVar()
            const cosine = dot(n1, n2).toVar()
            const sine = dot(tangent, cr).toVar()
            const angle = atan(sine, cosine)
            const weight = b.geo.element(hinge.add(G.hingeWeight))
            const scale = weight
              .mul(angle)
              .div(cosine.mul(cosine).add(sine.mul(sine)))
              .toVar()
            const dc = sine.negate().mul(scale)
            const ds = cosine.mul(scale)
            const nd = (nn: any, l: any, gg: any) => gg.sub(nn.mul(dot(nn, gg))).div(l)
            const g1 = nd(n1, al, n2.mul(dc).add(cross(n2, tangent).mul(ds))).toVar()
            const g2 = nd(n2, bl, n1.mul(dc).add(cross(tangent, n1).mul(ds))).toVar()
            const ge = nd(tangent, el, cr.mul(ds)).toVar()
            const ga = cross(bb, g1).toVar()
            const gb = cross(g1, a).toVar()
            const gc = cross(d, g2).toVar()
            const gd = cross(g2, c).toVar()
            const pick = select(
              slot.equal(0),
              ga.add(gb).negate(),
              select(slot.equal(1), gc.add(gd).negate(), select(slot.equal(2), ga.add(gd).sub(ge), gb.add(gc).add(ge)))
            )
            g.addAssign(pick)
          })
        })
      })
      b.grad.element(i).assign(vec4(g, 0))
    })().compute(n, [64])

    // Peak and RMS of the gradient over the free vertices, in one workgroup (fixed trip counts keep the barriers in
    // uniform control flow).
    let free = 0
    for (let i = 0; i < n; i++) if (!pinned[i]) free++
    const share = workgroupArray('float', 64) as any
    const stats = Fn(() => {
      const t = int(localId.x)
      const trips = Math.ceil(n / 64)
      const peak = float(0).toVar()
      Loop(trips, ({ i: k }: any) => {
        const idx = int(k).mul(64).add(t)
        If(idx.lessThan(n), () => {
          const gv = abs(b.grad.element(idx).xyz) as any
          peak.assign(max(peak, max(gv.x, max(gv.y, gv.z))))
        })
      })
      share.element(t).assign(peak)
      workgroupBarrier()
      const peakAll = float(0).toVar()
      Loop(64, ({ i: k }: any) => {
        peakAll.assign(max(peakAll, share.element(k)))
      })
      workgroupBarrier()
      const scale = select(peakAll.greaterThan(0), peakAll, float(1)).toVar()
      const sum = float(0).toVar()
      Loop(trips, ({ i: k }: any) => {
        const idx = int(k).mul(64).add(t)
        If(idx.lessThan(n), () => {
          const gv = b.grad.element(idx).xyz.div(scale)
          sum.addAssign(dot(gv, gv))
        })
      })
      share.element(t).assign(sum)
      workgroupBarrier()
      If(t.equal(0), () => {
        const total = float(0).toVar()
        Loop(64, ({ i: k }: any) => {
          total.addAssign(share.element(k))
        })
        const meanSquare = max(total.div(Math.max(3 * free, 1)), TINY)
        b.scal.element(0).assign(max(peakAll.mul(sqrt(meanSquare)), TINY))
      })
    })().compute(64, [64])

    // LayerNorm of the 96 values in `arr`, for this thread's channel `c`.
    const layerNorm = (arr: any, c: any, value: any, gamma: number, beta: number) => {
      const mean = float(0).toVar()
      Loop(WIDTH, ({ i: k }: any) => {
        mean.addAssign(arr.element(k))
      })
      mean.divAssign(WIDTH)
      const variance = float(0).toVar()
      Loop(WIDTH, ({ i: k }: any) => {
        const d = arr.element(k).sub(mean)
        variance.addAssign(d.mul(d))
      })
      return value
        .sub(mean)
        .div(sqrt(variance.div(WIDTH).add(1e-5)))
        .mul(W(gamma, c))
        .add(W(beta, c))
    }
    // Σ_k arr[k] · W[k][c] for a [inputs][outputs] weight block.
    const matVec = (arr: any, offset: number, inputs: number, outputs: number, c: any) => {
      const acc = float(0).toVar()
      Loop(inputs, ({ i: k }: any) => {
        acc.addAssign(arr.element(k).mul(W(offset, int(k).mul(outputs).add(c))))
      })
      return acc
    }

    // Encoder: 9 features → 96 (SiLU) → 96, then the block's first LayerNorm. One workgroup per vertex, one thread
    // per channel.
    const sA = workgroupArray('float', WIDTH) as any
    const sB = workgroupArray('float', WIDTH) as any
    const encode = Fn(() => {
      const i = int(workgroupId.x)
      const c = int(localId.x)
      const rms = b.scal.element(0)
      const keep = select(pinBody(i).greaterThanEqual(0), float(0), float(1))
      const gv = b.grad.element(i).xyz.div(rms)
      const lg = b.hist.element(i).xyz.mul(keep).div(rms)
      const lu = b.hist.element(int(n).add(i)).xyz.mul(keep)
      const step = (a: number) => max(exp(b.scal.element(1 + a)), TINY)
      const features = [
        softClip(gv.x),
        softClip(gv.y),
        softClip(gv.z),
        softClip(lg.x),
        softClip(lg.y),
        softClip(lg.z),
        softClip(lu.x.div(step(0))),
        softClip(lu.y.div(step(1))),
        softClip(lu.z.div(step(2)))
      ]
      const acc = W(OFFSET.b1, c).toVar()
      features.forEach((feature, k) => acc.addAssign(feature.mul(W(OFFSET.w1 + k * WIDTH, c))))
      sA.element(c).assign(silu(acc))
      workgroupBarrier()
      const hidden = matVec(sA, OFFSET.w2, WIDTH, WIDTH, c).add(W(OFFSET.b2, c)).toVar()
      b.h0.element(i.mul(WIDTH).add(c)).assign(hidden)
      sB.element(c).assign(hidden)
      workgroupBarrier()
      b.v.element(i.mul(WIDTH).add(c)).assign(layerNorm(sB, c, hidden, OFFSET.g1, OFFSET.be1))
    })().compute(n * WIDTH, [WIDTH])

    // Graph block (neighbour mean, projection, LayerNorm, 96 → 384 GELU → 96 MLP), output LayerNorm, direction head.
    const sMean = workgroupArray('float', WIDTH) as any
    const sR = workgroupArray('float', WIDTH) as any
    const sX = workgroupArray('float', WIDTH) as any
    const sT = workgroupArray('float', MLP) as any
    const sO = workgroupArray('float', WIDTH) as any
    const sN = workgroupArray('float', WIDTH) as any
    const sD = workgroupArray('float', WIDTH) as any
    const update = Fn(() => {
      const i = int(workgroupId.x)
      const c = int(localId.x)
      const rowStart = top('rowStart', i).toVar()
      const count = top('rowStart', i.add(1)).sub(rowStart).toVar()
      const mean = float(0).toVar()
      Loop(degree, ({ i: k }: any) => {
        If(int(k).lessThan(count), () => {
          mean.addAssign(b.v.element(top('neighbors', rowStart.add(k)).mul(WIDTH).add(c)))
        })
      })
      sMean.element(c).assign(mean.div(float(max(count, 1))))
      workgroupBarrier()
      const r = b.h0
        .element(i.mul(WIDTH).add(c))
        .add(W(OFFSET.bp, c))
        .add(matVec(sMean, OFFSET.p, WIDTH, WIDTH, c))
        .toVar()
      sR.element(c).assign(r)
      workgroupBarrier()
      sX.element(c).assign(layerNorm(sR, c, r, OFFSET.g2, OFFSET.be2))
      workgroupBarrier()
      for (let q = 0; q < MLP / WIDTH; q++) {
        const unit = c.add(q * WIDTH)
        const acc = W(OFFSET.b3, unit).toVar()
        Loop(WIDTH, ({ i: k }: any) => {
          acc.addAssign(sX.element(k).mul(W(OFFSET.w3, int(k).mul(MLP).add(unit))))
        })
        sT.element(unit).assign(gelu(acc))
      }
      workgroupBarrier()
      const out = r
        .add(W(OFFSET.b4, c))
        .add(matVec(sT, OFFSET.w4, MLP, WIDTH, c))
        .toVar()
      sO.element(c).assign(out)
      workgroupBarrier()
      const normed = layerNorm(sO, c, out, OFFSET.go, OFFSET.beo).toVar()
      b.hn.element(i.mul(WIDTH).add(c)).assign(normed)
      sN.element(c).assign(normed)
      workgroupBarrier()
      sD.element(c).assign(silu(matVec(sN, OFFSET.d1, WIDTH, WIDTH, c).add(W(OFFSET.bd1, c))))
      workgroupBarrier()
      If(c.lessThan(3), () => {
        const d = tanh(matVec(sD, OFFSET.d2, WIDTH, 3, c).add(W(OFFSET.bd2, c)))
        b.dir.element(i.mul(4).add(c)).assign(d)
      })
    })().compute(n * WIDTH, [WIDTH])

    // Mean-pooled features → scale head → per-axis log step scale.
    const sP = workgroupArray('float', WIDTH) as any
    const sY = workgroupArray('float', WIDTH) as any
    const pool = Fn(() => {
      const c = int(localId.x)
      const sum = float(0).toVar()
      Loop(n, ({ i: k }: any) => {
        sum.addAssign(b.hn.element(int(k).mul(WIDTH).add(c)))
      })
      sP.element(c).assign(sum.div(n))
      workgroupBarrier()
      sY.element(c).assign(silu(matVec(sP, OFFSET.s1, WIDTH, WIDTH, c).add(W(OFFSET.bs1, c))))
      workgroupBarrier()
      If(c.lessThan(3), () => {
        const z = matVec(sY, OFFSET.s2, WIDTH, 3, c).add(W(OFFSET.bs2, c))
        const control = tanh(z.mul(0.5)).mul(2).sub(1)
        const next = max(b.scal.element(c.add(1)).add(control), MIN_LOG_SCALE).toVar()
        b.scal.element(c.add(4)).assign(next)
        b.scal.element(c.add(1)).assign(min(next, maxLog))
      })
    })().compute(WIDTH, [WIDTH])

    // Apply the update; pinned vertices back on their body. Keeps the gradient and the step for the next features.
    const apply = Fn(() => {
      const i = int(instanceIndex)
      const current = b.cand.element(i).xyz.toVar()
      const scale = vec3(exp(b.scal.element(4)), exp(b.scal.element(5)), exp(b.scal.element(6)))
      const d = vec3(b.dir.element(i.mul(4)), b.dir.element(i.mul(4).add(1)), b.dir.element(i.mul(4).add(2)))
      const next = current.add(d.mul(scale)).toVar()
      If(pinBody(i).greaterThanEqual(0), () => {
        next.assign(pinTarget(i))
      })
      b.hist.element(i).assign(b.grad.element(i))
      b.hist.element(int(n).add(i)).assign(vec4(next.sub(current), 0))
      b.cand.element(i).assign(vec4(next, 0))
    })().compute(n, [64])

    const end = Fn(() => {
      const i = int(instanceIndex)
      const c = b.cand.element(i).xyz.toVar()
      // Long-range attachment constraint. Use the moving pin directly so all threads can
      // project independently, without reading a neighbour being written by this dispatch.
      if (options.tethers) {
        const tether = b.tethers.element(i)
        const anchor = pinTarget(int(tether.x)).toVar()
        const delta = c.sub(anchor).toVar()
        c.assign(anchor.add(delta.mul(min(1, tether.y.div(max(length(delta), 1e-7))))))
      }
      const p = b.x.element(i).xyz
      b.vel.element(int(n).add(i)).assign(b.vel.element(i))
      b.vel.element(i).assign(vec4(c.sub(p).div(u.dt), 0))
      b.x.element(i).assign(vec4(c, 0))
    })().compute(n, [64])

    const normals = Fn(() => {
      const i = int(instanceIndex)
      const sum = vec3(0).toVar()
      const at = (v: any) => b.x.element(v).xyz
      Loop({ start: top('faceStart', i), end: top('faceStart', i.add(1)), type: 'int' }, ({ i: e }: any) => {
        const face = top('faceCorner', e).div(3).mul(3)
        const a = at(top('faces', face))
        sum.addAssign(cross(at(top('faces', face.add(1))).sub(a), at(top('faces', face.add(2))).sub(a)))
      })
      b.normal.element(i).assign(vec4(normalize(sum), 0))
    })().compute(n, [64])

    // At rest where it is, with an empty optimizer history.
    this.reset = Fn(() => {
      const i = int(instanceIndex)
      b.vel.element(i).assign(vec4(0))
      b.vel.element(int(n).add(i)).assign(vec4(0))
      b.hist.element(i).assign(vec4(0))
      b.hist.element(int(n).add(i)).assign(vec4(0))
      If(i.lessThan(3), () => {
        b.scal.element(i.add(1)).assign(INITIAL_LOG_SCALE)
      })
    })().compute(n, [64])

    this.step = [predict]
    this.iterate = [gradient, stats, encode, update, pool, apply]
    this.finish = [end, normals]

    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(options.rest.slice(), 3))
    // Unused (normalNode reads the simulated normals) but some passes look the attribute up.
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(3 * n), 3))
    geometry.setIndex(new BufferAttribute(Uint32Array.from(options.faces), 1))
    const material = new MeshStandardNodeMaterial({
      color: options.color ?? 0x7a1f2b,
      roughness: 0.82,
      side: DoubleSide
    })
    // Vertex shaders may only read storage: separate read-only views of the same buffers.
    const shownPosition = storage(b.x.value, 'vec4', n).toReadOnly()
    const shownNormal = storage(b.normal.value, 'vec4', n).toReadOnly()
    material.positionNode = shownPosition.element(vertexIndex).xyz
    material.normalNode = negateOnBackSide(
      normalize(varying(transformNormalToView(shownNormal.element(vertexIndex).xyz)))
    )
    this.mesh = new Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.castShadow = true
    this.mesh.receiveShadow = true
    this.mesh.name = 'NedoCloth'
  }

  /** Vertices. */
  get vertices(): number {
    return this.n
  }

  /**
   * Poses the bodies for the next {@link NedoCloth.advance}: 16 floats per capsule, as in `ClothColliders.capsules`
   * (end-of-step centre, radius, quaternion; start-of-step centre, half height, quaternion). Pins follow the end pose.
   * `ground` is a plane (point, unit normal) or null.
   */
  setBodies(capsules: Float32Array, count: number, ground: ArrayLike<number> | null): void {
    const c = Math.min(count, MAX_CLOTH_BODIES)
    for (let k = 0; k < c; k++)
      for (let j = 0; j < 4; j++) {
        const o = k * CAPSULE_FLOATS + 4 * j
        this.bodyData[4 * k + j].set(capsules[o], capsules[o + 1], capsules[o + 2], capsules[o + 3])
      }
    this.u.bodyCount.value = c
    if (ground) {
      this.u.ground.value.set(ground[0], ground[1], ground[2], 0)
      this.u.groundNormal.value.set(ground[3], ground[4], ground[5], 0)
    } else this.u.ground.value.set(0, -1e9, 0, 0)
  }

  /** One NeDO time step of `dt` seconds against the bodies last set. Render the mesh after the last substep. */
  advance(dt = this.physics.dt, updateNormals = true): void {
    this.u.dt.value = dt
    const passes = this.passes
    passes.length = 0
    passes.push(...this.step)
    for (let i = 0; i < this.physics.iterations; i++) passes.push(...this.iterate)
    passes.push(this.finish[0])
    if (updateNormals) passes.push(this.finish[1])
    this.renderer.compute(passes)
    this.started = true
  }

  /**
   * Moves every vertex to `positions` (xyz per vertex), at rest, with a fresh optimizer: call it after teleporting the
   * bodies, with the garment placed on them.
   */
  restart(positions: Float32Array): void {
    for (const buffer of [this.buf.x.value, this.buf.cand.value]) {
      for (let i = 0; i < this.n; i++) buffer.array.set(positions.subarray(3 * i, 3 * i + 3), 4 * i)
      buffer.needsUpdate = true
    }
    this.renderer.compute([this.reset, this.finish[1]]) // normals must follow the redressed mesh immediately
  }

  /** Whether {@link NedoCloth.advance} has run since it was built. */
  get running(): boolean {
    return this.started
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    ;(this.mesh.material as MeshStandardNodeMaterial).dispose()
    for (const node of Object.values(this.buf)) node.value?.dispose?.()
  }
}
