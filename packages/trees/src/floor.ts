import type { TreeParams } from './species.ts'
import { arch, bezier, pick, segs } from './special.ts'
import {
  addStrip,
  addTube,
  cross,
  linearColor,
  normalize,
  pushVertex,
  type MeshArrays,
  type Vec3
} from './tube-mesh.ts'

// Forest-floor and understory generators (common 125): deadfall logs, stumps, toadstools and leafy herbs. Like the
// other special generators they take `detail` for sides and rings and `counts` for how many stubs, roots, caps or
// leaves grow. Deadwood reads `age` as its decay stage.

const GOLDEN = Math.PI * (3 - Math.sqrt(5))
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const decay = (p: TreeParams) => Math.min(1, Math.max(0, p.age ?? 0.5))

/** Greens the vertices added since `from` that face up (and a little north, −z): moss on deadwood, in blotches. */
function moss(out: MeshArrays, from: number, amount: number, color: Vec3): void {
  if (amount <= 0) return
  const P = out.positions.data
  const N = out.normals.data
  const C = out.colors.data
  for (let i = from * 3; i < out.positions.length; i += 3) {
    const blotch = 0.5 + 0.5 * Math.sin(P[i] * 7.1 + P[i + 2] * 5.3) * Math.sin(P[i + 1] * 6.7 - P[i] * 3.1)
    const m = Math.min(1, amount * smooth(-0.15, 0.6, N[i + 1] - 0.3 * N[i + 2]) * (0.35 + 0.65 * blotch))
    const tone = 0.8 + 0.4 * blotch
    for (let c = 0; c < 3; c++) C[i + c] = C[i + c] * (1 - m) + color[c] * tone * m
  }
}

/**
 * A disc closing a tube end, facing `axis`: a saw cut (`jag` 0) or a splintered break whose rim and centre stick out
 * by up to `jag` × radius. The centre takes `core`, the rim `rim`.
 */
function addCap(
  out: MeshArrays,
  c: Vec3,
  axis: Vec3,
  r: number,
  sides: number,
  core: Vec3,
  rim: Vec3,
  jag: number,
  rand: () => number
): void {
  const n = normalize(axis)
  const t = normalize(Math.abs(n[1]) < 0.9 ? cross(n, [0, 1, 0]) : cross(n, [1, 0, 0]))
  const b = cross(n, t)
  const base = out.positions.length / 3
  const peak = jag * r * (0.4 + 0.8 * rand())
  pushVertex(out, c[0] + n[0] * peak, c[1] + n[1] * peak, c[2] + n[2] * peak, n[0], n[1], n[2], 0.5, 0.5, ...core, -1)
  for (let s = 0; s <= sides; s++) {
    const a = (s / sides) * Math.PI * 2
    const dx = Math.cos(a)
    const dy = Math.sin(a)
    const out_ = s === sides ? 0 : jag * r * 0.7 * rand() ** 2
    pushVertex(
      out,
      c[0] + (t[0] * dx + b[0] * dy) * r + n[0] * out_,
      c[1] + (t[1] * dx + b[1] * dy) * r + n[1] * out_,
      c[2] + (t[2] * dx + b[2] * dy) * r + n[2] * out_,
      n[0],
      n[1],
      n[2],
      0.5 + dx * 0.5,
      0.5 + dy * 0.5,
      ...rim,
      -1
    )
  }
  for (let s = 0; s < sides; s++) out.indices.push3(base, base + 1 + s, base + 2 + s)
}

/** A bracket fungus: a domed half-disc shelf at `at`, sticking out along the horizontal `dir`. */
function addBracket(out: MeshArrays, at: Vec3, dir: Vec3, radius: number, color: Vec3, card: number): void {
  const t = normalize([dir[0], 0, dir[2]])
  const b: Vec3 = [-t[2], 0, t[0]]
  const base = out.positions.length / 3
  pushVertex(out, at[0], at[1] + radius * 0.25, at[2], 0, 1, 0, 0.5, 0.5, color[0], color[1], color[2], card)
  const rimTone = 0.78
  for (let k = 0; k <= 6; k++) {
    const a = -Math.PI / 2 + (k / 6) * Math.PI
    const x = Math.cos(a) * radius
    const z = Math.sin(a) * radius
    const p: Vec3 = [at[0] + t[0] * x + b[0] * z, at[1] - radius * 0.05, at[2] + t[2] * x + b[2] * z]
    const nrm = normalize([t[0] * x + b[0] * z, radius * 1.5, t[2] * x + b[2] * z])
    pushVertex(out, ...p, ...nrm, 0.5 + x / radius / 2, 0.5 + z / radius / 2, ...scale(color, rimTone), card)
  }
  for (let k = 0; k < 6; k++) out.indices.push3(base, base + 1 + k, base + 2 + k)
}

const scale = (c: Vec3, k: number): Vec3 => [c[0] * k, c[1] * k, c[2] * k]

/** Bracket fungi on the sides of a log or stump: `count` shelves at points `at(rand)` facing out along `dir`. */
function addBrackets(
  fruit: MeshArrays,
  p: TreeParams,
  rand: () => number,
  count: number,
  at: (rand: () => number) => [point: Vec3, dir: Vec3]
): void {
  for (let k = 0; k < count; k++) {
    const [point, dir] = at(rand)
    addBracket(fruit, point, dir, (p.fruitSize / 2) * (0.6 + 0.8 * rand()), pick(p.fruitColors, rand), rand())
  }
}

/**
 * Deadfall: a fallen trunk `trunkHeight` long and `baseRadius` thick at the butt, lying along x on y = 0, in `stems`
 * broken pieces. Fresh wood (`age` 0) keeps its bark round and its branch stubs; with age it sinks in, sags, loses
 * its stubs, flutes, and grows moss (`leafColor`) and bracket fungi (`fruit` per metre, `fruitColors`).
 */
export function generateLog(
  p: TreeParams,
  rand: () => number,
  detail: number,
  trunk: MeshArrays,
  fruit: MeshArrays,
  counts = detail
): void {
  const age = decay(p)
  const L = p.trunkHeight
  const r0 = p.baseRadius
  const bark = linearColor(p.barkColor)
  const wood = scale(linearColor('#a8845a'), 1 - 0.45 * age)
  const mossColor = linearColor(p.leafColor)
  const pieces = Math.max(1, Math.round(p.stems))
  const gap = pieces > 1 ? L * 0.05 : 0
  const pieceLen = (L - gap * (pieces - 1)) / pieces
  const sides = segs(p.radialSegments, detail, 5)
  const rings = Math.max(2, Math.round((pieceLen / (r0 * 2.2)) * (0.4 + 0.6 * detail)))
  const bow = (rand() - 0.5) * 0.06 * L
  const phase = rand() * Math.PI * 2
  const radiusAt = (t: number) => r0 * (1 - 0.4 * t)
  // Where the log's axis is at t (0 = butt, 1 = top end): sunk and sagging with age, bowed a little sideways.
  const axisAt = (t: number, piece: number): Vec3 => {
    const r = radiusAt(t)
    const kink = pieces > 1 ? (piece - (pieces - 1) / 2) * 0.12 * r : 0
    return [
      (t - 0.5) * L,
      r * (1 - 0.15 - 0.35 * age) - 0.3 * age * r * Math.sin(Math.PI * t),
      bow * Math.sin(Math.PI * t) + kink
    ]
  }
  for (let k = 0; k < pieces; k++) {
    const t0 = (k * (pieceLen + gap)) / L
    const t1 = t0 + pieceLen / L
    const pts: Vec3[] = []
    const radii: number[] = []
    for (let i = 0; i <= rings; i++) {
      const t = t0 + (t1 - t0) * (i / rings)
      pts.push(axisAt(t, k))
      radii.push(radiusAt(t))
    }
    const from = trunk.positions.length / 3
    addTube(trunk, pts, radii, {
      segments: sides,
      color: bark,
      // Rot flutes the wood and flattens it a little where it lies.
      shape: (_ring, theta) => 1 - 0.12 * age * (0.5 + 0.5 * Math.cos(3 * theta + phase)),
      shade: (_ring, q) => 0.7 + 0.3 * Math.min(1, Math.max(0, q[1] / (2 * r0)))
    })
    const ends: [Vec3, Vec3, number, boolean][] = [
      [pts[0], sub(pts[0], pts[1]), radii[0], k > 0],
      [pts[rings], sub(pts[rings], pts[rings - 1]), radii[rings], k < pieces - 1 || age < 0.3]
    ]
    for (const [c, axis, r, broken] of ends)
      addCap(trunk, c, axis, r * (1 - 0.12 * age) * 0.97, sides, wood, scale(wood, 0.8), broken ? 0.6 : 0.08, rand)
    moss(trunk, from, age * 1.3, mossColor)
  }
  // Branch stubs on fresh wood, pointing up and sideways (never into the ground).
  const stubs = Math.round(L * 1.4 * (1 - age) * (0.5 + 0.5 * counts))
  for (let s = 0; s < stubs; s++) {
    const t = 0.25 + 0.7 * rand()
    const c = axisAt(t, Math.min(pieces - 1, Math.floor(t * pieces)))
    const r = radiusAt(t)
    const a = (rand() - 0.5) * 2.2
    const d = normalize([0.35, Math.cos(a), Math.sin(a)])
    const len = r * (0.5 + 0.9 * rand())
    addTube(
      trunk,
      [
        [c[0] + d[0] * r * 0.6, c[1] + d[1] * r * 0.6, c[2] + d[2] * r * 0.6],
        [c[0] + d[0] * (r + len), c[1] + d[1] * (r + len), c[2] + d[2] * (r + len)]
      ],
      [r * 0.16, r * 0.09],
      { segments: 4, color: scale(bark, 0.9), closeEnd: true, card: rand() }
    )
  }
  addBrackets(fruit, p, rand, Math.round(p.fruit * L * age * (0.5 + 0.5 * counts)), (rnd) => {
    const t = 0.1 + 0.8 * rnd()
    const c = axisAt(t, Math.min(pieces - 1, Math.floor(t * pieces)))
    const side = rnd() < 0.5 ? -1 : 1
    const r = radiusAt(t) * (1 - 0.12 * age)
    return [
      [c[0], c[1] + r * (rnd() - 0.4) * 0.8, c[2] + side * r * 0.95],
      [0, 0, side]
    ]
  })
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/**
 * A stump `height` tall and `baseRadius` thick, flaring into `rootFlare` and a few surface roots. `jitter` 0 is a flat
 * saw cut; up to 1 a splintered break whose spikes reach `height`. With `age` it rots: darker heartwood, moss
 * (`leafColor`) and bracket fungi (`fruit`, `fruitColors`).
 */
export function generateStump(
  p: TreeParams,
  rand: () => number,
  detail: number,
  trunk: MeshArrays,
  fruit: MeshArrays,
  counts = detail
): void {
  const age = decay(p)
  const r = p.baseRadius
  const jag = Math.min(1, Math.max(0, p.jitter))
  const top = Math.max(r * 0.3, p.height - jag * r * 0.9)
  const bark = linearColor(p.barkColor)
  const sap = scale(linearColor('#c9a77a'), 1 - 0.35 * age)
  const heart = scale(linearColor('#9a6f45'), 1 - 0.6 * age)
  const mossColor = linearColor(p.leafColor)
  const sides = segs(p.radialSegments, detail, 6)
  const steps = Math.max(3, Math.round(5 * (0.4 + 0.6 * detail)))
  const flareH = r * 1.2
  const phase = rand() * Math.PI * 2
  const pts: Vec3[] = []
  for (let i = 0; i <= steps; i++) pts.push([0, -0.25 + (i / steps) * (top + 0.25), 0])
  const from = trunk.positions.length / 3
  addTube(
    trunk,
    pts,
    pts.map(() => r),
    {
      segments: sides,
      color: bark,
      shape: (_k, theta, q) =>
        (1 + p.rootFlare * Math.exp(-Math.max(0, q[1]) / flareH) * (0.75 + 0.25 * Math.cos(4 * theta + phase))) *
        (1 - 0.1 * age * (0.5 + 0.5 * Math.cos(5 * theta - phase))),
      shade: (_k, q) => 0.6 + 0.4 * Math.min(1, Math.max(0, (q[1] + 0.1) / 0.6))
    }
  )
  addCap(trunk, pts[steps], [0, 1, 0], r * (1 - 0.1 * age) * 0.97, sides, heart, sap, jag, rand)
  // Surface roots running out and down into the soil.
  const roots = Math.max(2, Math.round((3 + rand() * 3) * (0.5 + 0.5 * counts)))
  for (let k = 0; k < roots; k++) {
    const a = (k / roots) * Math.PI * 2 + phase + (rand() - 0.5) * 0.6
    const reach = r * (2 + 1.4 * rand())
    const c = Math.cos(a)
    const s = Math.sin(a)
    const curve = bezier(
      [c * r * 0.5, r * 0.5, s * r * 0.5],
      [c * r * 1.5, 0.04, s * r * 1.5],
      [c * reach, -0.12, s * reach],
      4
    )
    addTube(
      trunk,
      curve,
      curve.map((_, i) => r * (0.34 - 0.06 * i)),
      { segments: Math.max(4, sides - 3), color: scale(bark, 0.85), closeEnd: true }
    )
  }
  moss(trunk, from, age * 1.2, mossColor)
  addBrackets(fruit, p, rand, Math.round(p.fruit * 3 * age * (0.5 + 0.5 * counts)), (rnd) => {
    const a = rnd() * Math.PI * 2
    const y = top * (0.25 + 0.6 * rnd())
    const rr = r * (1 + p.rootFlare * Math.exp(-y / flareH)) * 0.95
    return [
      [Math.cos(a) * rr, y, Math.sin(a) * rr],
      [Math.cos(a), 0, Math.sin(a)]
    ]
  })
}

/**
 * A cluster of `stems` toadstools within `crownRadius`: stems in `barkColor`, domed caps `fruitSize` across in
 * `fruitColors` (fruit material) with pale gills underneath, the tallest `height` high.
 */
export function generateFungi(
  p: TreeParams,
  rand: () => number,
  detail: number,
  trunk: MeshArrays,
  fruit: MeshArrays,
  counts = detail
): void {
  const stem = linearColor(p.barkColor)
  const gills = scale(stem, 0.85)
  const n = Math.max(1, Math.round(p.stems * (0.5 + 0.5 * counts)))
  const sides = segs(8, detail, 5)
  for (let i = 0; i < n; i++) {
    const a = i * GOLDEN + rand() * 0.5
    const d = i === 0 ? 0 : Math.sqrt(rand()) * p.crownRadius
    const x = Math.cos(a) * d
    const z = Math.sin(a) * d
    const h = p.height * (i === 0 ? 1 : 0.45 + 0.5 * rand())
    const capR = (p.fruitSize / 2) * (0.7 + 0.4 * rand()) * Math.sqrt(h / p.height)
    const lean: Vec3 = [Math.cos(a) * 0.12 * h, 0, Math.sin(a) * 0.12 * h]
    const tip: Vec3 = [x + lean[0], h - capR * 0.45, z + lean[2]]
    const stemR = capR * 0.24
    addTube(
      trunk,
      [[x, -0.02, z], [x + lean[0] * 0.4, h * 0.5, z + lean[2] * 0.4], tip],
      [stemR * 1.25, stemR, stemR * 0.9],
      { segments: Math.max(4, sides - 2), color: stem, card: rand() }
    )
    // Cap: a dome from the rim up to the crown, then the gills closing it underneath.
    const color = pick(p.fruitColors, rand)
    const card = rand()
    const dome: Vec3[] = [0, 0.2, 0.34, 0.45].map((y) => [tip[0], tip[1] + y * capR, tip[2]])
    addTube(fruit, dome, [capR, capR * 0.86, capR * 0.58, capR * 0.2], {
      segments: sides,
      color,
      closeEnd: true,
      card,
      shape: () => 1, // recomputes the normals across the dome
      shade: (k) => 0.85 + 0.05 * k
    })
    addCap(fruit, tip, [0, -1, 0], capR * 0.98, sides, scale(gills, 0.8), gills, 0, rand)
  }
}

/**
 * A leafy herb: `leafDensity` blades `leafSize` long on petioles `trunkHeight` long, arching out of a rosette.
 * Low and fine for forest herbs (wild garlic, wood sorrel), tall and broad for tropical big-leaf herbs.
 */
export function generateHerb(
  p: TreeParams,
  rand: () => number,
  detail: number,
  trunk: MeshArrays,
  leaves: MeshArrays,
  counts = detail
): void {
  const stem = linearColor(p.barkColor)
  const color = linearColor(p.leafColor)
  const n = Math.max(2, Math.round(p.leafDensity * (0.5 + 0.5 * counts)))
  const steps = Math.max(3, Math.round(6 * detail))
  for (let f = 0; f < n; f++) {
    const a = f * GOLDEN + rand() * 0.4
    const out = 0.25 + 0.45 * rand()
    const petiole = arch(
      [Math.cos(a) * p.baseRadius, 0, Math.sin(a) * p.baseRadius],
      [Math.cos(a) * out, 1, Math.sin(a) * out],
      p.trunkHeight * (0.65 + 0.35 * rand()),
      0.25,
      3
    )
    addTube(
      trunk,
      [[petiole[0][0], -0.02, petiole[0][2]], ...petiole],
      [p.baseRadius, p.baseRadius, p.baseRadius * 0.9, p.baseRadius * 0.75, p.baseRadius * 0.6],
      { segments: 3, color: stem, card: rand() }
    )
    const length = p.leafSize * (0.75 + 0.25 * rand())
    const rise = 0.15 + 0.35 * rand()
    const vary = 1 + (rand() * 2 - 1) * p.leafColorVariation
    addStrip(leaves, arch(petiole[petiole.length - 1], [Math.cos(a), rise, Math.sin(a)], length, 0.55, steps), {
      // Ovate: widest about a third of the way along.
      width: (v) => length * 0.5 * Math.sin(Math.PI * Math.min(1, 0.12 + 0.88 * v) ** 0.75),
      color: [color[0] * vary, color[1] * vary, color[2] * vary],
      fold: 0.18,
      card: rand()
    })
  }
}
