import type { Box3, BufferGeometry } from 'three/webgpu'
import { hash, mulberry32 } from 'threejs-scatter'
import { generateFungi, generateHerb, generateLog, generateStump } from './floor.ts'
import { addLeafCards, addTreeFruit } from './leaves.ts'
import { growSkeleton, type TreeSkeleton } from './space-colonization.ts'
import { DEFAULT_TREE_PARAMS, type TreeParams } from './species.ts'
import {
  bezier,
  generateBamboo,
  generateCactus,
  generateFern,
  generateFlowers,
  generateLilyPads,
  generatePalm,
  generateReed,
  generateSucculent,
  generateTuft
} from './special.ts'
import { addTube, createArrays, linearColor, toGeometry, type MeshArrays, type Vec3 } from './tube-mesh.ts'

/** Geometry of one generated tree. Both parts carry position, normal, uv and colour (linear rgb) attributes. */
export interface TreeGeometry {
  /** Trunk, branches and roots (bark material). */
  trunk: BufferGeometry
  /** Leaf cards and fronds (leaf material), or `null` for leafless plants. */
  leaves: BufferGeometry | null
  /** Fruit, berries and flower heads (fruit material), or `null` when there are none. */
  fruit: BufferGeometry | null
  /** Bounds of both parts together. */
  bounds: Box3
}

/** Options of {@link generateTree}. */
export interface TreeDetailOptions {
  /**
   * 1 = full detail. Lower values (e.g. 0.4 for a mid-distance level) use fewer sides per branch, drop thin twigs and
   * place fewer, larger leaf cards, while keeping the same skeleton and silhouette.
   */
  detail?: number
  /**
   * Uniformly rescale the generated tree so its above-ground height (`bounds.max.y`) equals this target in metres
   * (e.g. `14` for a mature 14 m street tree). Keeps the trunk base anchored at `y = 0`.
   */
  height?: number
  /** Uniform scale multiplier applied after generation (and after `height`, if both are set). */
  scale?: number
  /**
   * Builds a far mesh of at most this many triangles (e.g. 3000 for the level drawn from 40 to 120 m): one flat quad
   * per leaf card, grown so the crown keeps its leaf area, colour and outline; fewer sides and rings on branches; and
   * thin branches, cards and fruit thinned until the level fits. `detail` (default 1) is then where it starts: the
   * most cards and segments it keeps. Plants that already fit keep every card, frond and blade.
   */
  maxTriangles?: number
}

/** One level of {@link generateTreeLevels}: a {@link TreeDetailOptions.detail}, optionally with a triangle budget. */
export interface TreeLevel {
  /** See {@link TreeDetailOptions.detail}. Default 1. */
  detail?: number
  /** See {@link TreeDetailOptions.maxTriangles}. */
  maxTriangles?: number
}

/** Uniformly scales a {@link TreeGeometry} in place around the origin `(0, 0, 0)` and updates its bounds. */
export function scaleTreeGeometry(tree: TreeGeometry, factor: number): TreeGeometry {
  if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return tree
  for (const g of [tree.trunk, tree.leaves, tree.fruit]) {
    if (!g) continue
    const pos = g.getAttribute('position').array as Float32Array
    for (let i = 0; i < pos.length; i++) pos[i] *= factor
    g.getAttribute('position').needsUpdate = true
    g.computeBoundingBox()
    g.computeBoundingSphere()
  }
  const bounds = tree.trunk.boundingBox!.clone()
  if (tree.leaves) bounds.union(tree.leaves.boundingBox!)
  if (tree.fruit) bounds.union(tree.fruit.boundingBox!)
  tree.bounds.copy(bounds)
  return tree
}

/**
 * Generates a tree (or shrub, palm, cactus, fern, reed) from parameters and a seed. Deterministic: the same params and
 * seed always give the same geometry. Missing params come from {@link DEFAULT_TREE_PARAMS}; start from a preset in
 * `species` for a particular kind of tree.
 *
 * @example
 * ```ts
 * const { trunk, leaves } = generateTree(species.oak, 7)
 * scene.add(new Mesh(trunk, createBarkMaterial(species.oak)), new Mesh(leaves!, createLeafMaterial(species.oak)))
 * ```
 */
export function generateTree(params: Partial<TreeParams>, seed = 1, options: TreeDetailOptions = {}): TreeGeometry {
  return generateTreeLevels(params, seed, [{ detail: options.detail, maxTriangles: options.maxTriangles }], options)[0]
}

/**
 * Generates the same tree at several detail levels (see {@link TreeDetailOptions.detail}), growing its skeleton only
 * once. Used for levels of detail: `generateTreeLevels(species.oak, 3, [1, { detail: 0.22, maxTriangles: 3000 }])`.
 */
export function generateTreeLevels(
  params: Partial<TreeParams>,
  seed: number,
  details: readonly (number | TreeLevel)[],
  options: Omit<TreeDetailOptions, 'detail' | 'maxTriangles'> = {}
): TreeGeometry[] {
  const p = youngTree({ ...DEFAULT_TREE_PARAMS, ...params })
  const skeleton = p.kind === 'colonization' ? growSkeleton(p, mulberry32(hash(seed, 0x7ee5))) : null
  return details.map((level) => {
    const { detail: d = 1, maxTriangles } = typeof level === 'number' ? { detail: level } : level
    const detail = Math.min(1, Math.max(0.05, d))
    const { trunk, leaves, fruit } =
      maxTriangles !== undefined && maxTriangles > 0
        ? buildFarParts(p, skeleton, seed, detail, maxTriangles)
        : buildParts(p, skeleton, seed, detail)
    const trunkGeometry = toGeometry(trunk)
    const leafGeometry = leaves.positions.length ? toGeometry(leaves) : null
    const fruitGeometry = fruit.positions.length ? toGeometry(fruit) : null
    const bounds = trunkGeometry.boundingBox!.clone()
    if (leafGeometry) bounds.union(leafGeometry.boundingBox!)
    if (fruitGeometry) bounds.union(fruitGeometry.boundingBox!)
    const built: TreeGeometry = { trunk: trunkGeometry, leaves: leafGeometry, fruit: fruitGeometry, bounds }
    let factor = 1
    if (options.height !== undefined && options.height > 0 && bounds.max.y > 1e-4)
      factor *= options.height / bounds.max.y
    if (options.scale !== undefined && options.scale > 0) factor *= options.scale
    return factor === 1 ? built : scaleTreeGeometry(built, factor)
  })
}

/**
 * A space-colonisation tree's params at its `age` (below 1: a sapling or young tree of the species, smaller,
 * thinner, with fewer and coarser branches and a narrower crown), with `age` reset to 1. Other kinds, and mature
 * trees, are returned as they are. {@link generateTree} applies it; use it to size a young tree before growing it.
 */
export function youngTree(params: TreeParams): TreeParams {
  const age = params.age ?? 1
  if (params.kind !== 'colonization' || !(age < 1)) return params
  const f = 0.08 + 0.92 * Math.max(0, age)
  const reach = Math.sqrt(f)
  return {
    ...params,
    age: 1,
    height: params.height * f,
    trunkHeight: params.trunkHeight * f,
    crownRadius: params.crownRadius * f * (0.75 + 0.25 * f),
    crownHeight: params.crownHeight * f,
    baseRadius: params.baseRadius * f ** 1.5,
    tipRadius: params.tipRadius * Math.max(0.5, f),
    rootFlare: params.rootFlare * f,
    buttress: params.buttress * f,
    propRoots: Math.round(params.propRoots * f),
    attractionPoints: Math.max(80, Math.round(params.attractionPoints * f)),
    segmentLength: params.segmentLength * reach,
    killDistance: params.killDistance * reach,
    influenceDistance: params.influenceDistance * reach,
    scaffoldBranches: Math.round(params.scaffoldBranches * f),
    crownTiers: params.crownTiers ? Math.max(2, Math.round(params.crownTiers * f)) : params.crownTiers,
    leafSize: params.leafSize * (0.55 + 0.45 * f),
    radialSegments: Math.max(4, Math.round(params.radialSegments * (0.5 + 0.5 * f))),
    spacing: params.spacing * f
  }
}

interface TreeParts {
  trunk: MeshArrays
  leaves: MeshArrays
  fruit: MeshArrays
}

const triangles = (a: MeshArrays) => a.indices.length / 3

/** The parts of one level at `detail` (`counts`: see the special generators). */
function buildParts(
  p: TreeParams,
  skeleton: TreeSkeleton | null,
  seed: number,
  detail: number,
  counts = detail
): TreeParts {
  // Separate streams so leaves never change the branch structure and vice versa.
  const rand = mulberry32(hash(seed, 0x7ee5))
  const leafRand = mulberry32(hash(seed, 0x1eaf))
  const trunk = createArrays()
  const leaves = createArrays()
  const fruit = createArrays()
  switch (p.kind) {
    case 'palm':
      generatePalm(p, rand, detail, trunk, leaves, counts)
      break
    case 'cactus':
      generateCactus(p, rand, detail, trunk)
      break
    case 'fern':
      generateFern(p, rand, detail, trunk, leaves, counts)
      break
    case 'reed':
      generateReed(p, rand, detail, trunk, leaves, counts)
      break
    case 'flowers':
      generateFlowers(p, rand, detail, trunk, leaves, fruit, counts)
      break
    case 'tuft':
      generateTuft(p, rand, detail, trunk, leaves, counts)
      break
    case 'succulent':
      generateSucculent(p, rand, detail, trunk, counts)
      break
    case 'bamboo':
      generateBamboo(p, rand, detail, trunk, leaves, counts)
      break
    case 'lilyPad':
      generateLilyPads(p, rand, detail, trunk, fruit)
      break
    case 'log':
      generateLog(p, rand, detail, trunk, fruit, counts)
      break
    case 'stump':
      generateStump(p, rand, detail, trunk, fruit, counts)
      break
    case 'fungi':
      generateFungi(p, rand, detail, trunk, fruit, counts)
      break
    case 'herb':
      generateHerb(p, rand, detail, trunk, leaves, counts)
      break
    default: {
      addBranches(trunk, skeleton!, p, detail)
      if (p.propRoots > 0) addPropRoots(trunk, skeleton!, p, mulberry32(hash(seed, 0x9007)), detail)
      addLeafCards(leaves, skeleton!, p, leafRand, detail)
      addTreeFruit(fruit, skeleton!, p, mulberry32(hash(seed, 0xf401)), detail)
    }
  }
  return { trunk, leaves, fruit }
}

/**
 * The parts of a far mesh of at most `budget` triangles (see {@link TreeDetailOptions.maxTriangles}). Plants other
 * than space-colonisation trees keep every frond, stalk and blade and lower their segments until they fit. Trees fit
 * fruit into 10 % of the budget, leaf cards into what is left of 70 %, and branches into the rest by skipping rings
 * and pruning thin branches.
 */
function buildFarParts(
  p: TreeParams,
  skeleton: TreeSkeleton | null,
  seed: number,
  detail: number,
  budget: number
): TreeParts {
  if (!skeleton) {
    for (let d = detail, counts = 1; ; ) {
      const parts = buildParts(p, null, seed, d, counts)
      const n = triangles(parts.trunk) + triangles(parts.leaves) + triangles(parts.fruit)
      if (n <= budget || counts <= 0.05) return parts
      // Fewer segments first, then (only if that is not enough) fewer fronds, stalks and blades.
      if (d > 0.05) d = Math.max(0.05, d * Math.min(0.9, budget / n))
      else counts = Math.max(0.05, counts * Math.min(0.9, budget / n))
    }
  }
  const fruit = fitCards(budget * 0.1, detail, (out, keep) =>
    addTreeFruit(out, skeleton, p, mulberry32(hash(seed, 0xf401)), keep, true)
  )
  const leaves = fitCards(budget * 0.7 - triangles(fruit), detail, (out, keep) =>
    addLeafCards(out, skeleton, p, mulberry32(hash(seed, 0x1eaf)), keep, true)
  )
  const trunkBudget = budget - triangles(leaves) - triangles(fruit)
  const minPrune = p.tipRadius * (1 + (1 - detail) * 5)
  let trunk = createArrays()
  let all: MeshArrays | null = null
  // Every branch first, then every 2nd and 3rd ring of the twigs-pruned tree, then ever thicker pruning.
  for (let i = 0; i < 40; i++) {
    trunk = createArrays()
    const prune = i === 0 ? 0 : minPrune * 1.4 ** Math.max(0, i - 3)
    addBranches(trunk, skeleton, p, detail, { prune, stride: Math.min(3, Math.max(1, i)) })
    if (p.propRoots > 0) addPropRoots(trunk, skeleton, p, mulberry32(hash(seed, 0x9007)), Math.min(detail, 0.4))
    all ??= trunk
    if (triangles(trunk) <= trunkBudget) break
  }
  foldBark(leaves, all!, trunk)
  return { trunk, leaves, fruit }
}

/**
 * Keeps a far tree's average colour when pruning dropped bark (a birch's white twigs): blends the leaf cards toward the
 * mean colour of the dropped bark by its share of what shows from the side. Twigs barely overlap, so they show about
 * their surface / pi, about half of it in front of the leaves; overlapping leaf cards show about the crown's outline.
 * `all` is every branch, `kept` what the far mesh keeps.
 */
function foldBark(leaves: MeshArrays, all: MeshArrays, kept: MeshArrays): void {
  const a = surface(all)
  const k = surface(kept)
  const lost = a.area - k.area
  if (lost <= 0 || leaves.positions.length === 0) return
  const P = leaves.positions.data
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < leaves.positions.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], P[i])
    hi[i % 3] = Math.max(hi[i % 3], P[i])
  }
  const crown = (Math.PI / 4) * (hi[1] - lo[1]) * Math.max(hi[0] - lo[0], hi[2] - lo[2])
  const twigs = lost / Math.PI
  const t = (0.5 * twigs) / (twigs + crown)
  const bark = [0, 1, 2].map((c) => (a.color[c] * a.area - k.color[c] * k.area) / lost)
  const col = leaves.colors.data
  for (let i = 0; i < leaves.colors.length; i += 3)
    for (let c = 0; c < 3; c++) col[i + c] = col[i + c] * (1 - t) + Math.max(0, bark[c]) * t
}

/** Area and area-weighted mean vertex colour of a mesh. */
function surface(m: MeshArrays): { area: number; color: number[] } {
  const P = m.positions.data
  const C = m.colors.data
  const I = m.indices.data
  let area = 0
  const color = [0, 0, 0]
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = I[t] * 3
    const b = I[t + 1] * 3
    const c = I[t + 2] * 3
    const ux = P[b] - P[a]
    const uy = P[b + 1] - P[a + 1]
    const uz = P[b + 2] - P[a + 2]
    const vx = P[c] - P[a]
    const vy = P[c + 1] - P[a + 1]
    const vz = P[c + 2] - P[a + 2]
    const s = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
    area += s
    for (let ch = 0; ch < 3; ch++) color[ch] += ((C[a + ch] + C[b + ch] + C[c + ch]) / 3) * s
  }
  return { area, color: color.map((x) => (area > 0 ? x / area : 0)) }
}

/** Runs `add` with the largest share `keep` (at most `detail`) of cards it finds that fits `budget` triangles. */
function fitCards(budget: number, detail: number, add: (out: MeshArrays, keep: number) => void): MeshArrays {
  for (let keep = detail; keep > 1e-4; ) {
    const out = createArrays()
    add(out, keep)
    const n = triangles(out)
    if (n <= budget) return out
    keep *= Math.min(0.95, (budget / n) * 0.97)
  }
  return createArrays()
}

/**
 * Turns a skeleton into tapered tubes. Each node continues into its heaviest child; other children start new tubes
 * from inside the parent at their own radius. The trunk gets a root flare and optional buttress lobes.
 */
function addBranches(
  out: MeshArrays,
  sk: TreeSkeleton,
  p: TreeParams,
  detail: number,
  far?: { prune: number; stride: number }
) {
  const P = sk.positions
  const children: number[][] = Array.from({ length: sk.count }, () => [])
  for (let i = 1; i < sk.count; i++) children[sk.parent[i]].push(i)
  const main = children.map((c) => (c.length ? c.reduce((a, b) => (sk.tips[b] > sk.tips[a] ? b : a)) : -1))
  // Simplified levels drop twigs thinner than this; keep all outer twigs at high detail (>= 0.8) so foliage stays attached.
  // Far meshes prune harder, keep every `stride`-th ring and use few sides (trunk below, 3 on branches).
  const prune = far ? far.prune : detail >= 0.8 ? 0 : p.tipRadius * (1 + (1 - detail) * 5)
  const bark = linearColor(p.barkColor)
  const at = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]
  // Far trunks keep 10 sides under buttresses, so every one of the five lobes stays.
  const trunkSegs = far
    ? p.buttress > 0
      ? 10
      : 6
    : p.buttress > 0
      ? Math.max(20, Math.round(Math.max(p.radialSegments, 24) * (0.65 + 0.35 * detail)))
      : p.rootFlare > 0
        ? Math.max(10, Math.round(Math.max(p.radialSegments, 12) * (0.6 + 0.4 * detail)))
        : Math.max(3, Math.round(p.radialSegments * (0.45 + 0.55 * detail)))
  const lobePhase = (P[3] * 7.1 + P[5] * 3.3) % (Math.PI * 2)

  const queue: [from: number, first: number][] = [[-1, 0]]
  let chainIndex = 0
  while (queue.length) {
    const [from, first] = queue.pop()!
    if (from >= 0 && sk.radius[first] < prune) continue
    const nodes = from >= 0 ? [from, first] : [first]
    let cur = first
    for (;;) {
      for (const c of children[cur]) if (c !== main[cur]) queue.push([cur, c])
      const next = main[cur]
      if (next < 0 || sk.radius[next] < prune) break
      nodes.push(next)
      cur = next
    }
    if (far && far.stride > 1) {
      const all = nodes.splice(0)
      for (let k = 0; k < all.length; k++)
        if (k === 0 || k === all.length - 1 || k % far.stride === 0) nodes.push(all[k])
    }
    if (nodes.length < 2) continue
    const pts = nodes.map(at)
    const radii = nodes.map((n, k) => (k === 0 && from >= 0 ? sk.radius[nodes[1]] : sk.radius[n]))
    const isTrunk = chainIndex++ === 0
    let collarWeight = 0
    let collarRings = 0
    const base = sk.radius[0]
    if (isTrunk) {
      // Reach below the ground (hides the base on slopes) and smoothly subdivide the entire root-flare zone so
      // exponential trunk flares and buttress flutes have silky vertical curvature with no abrupt knee.
      const flareSpan = Math.max(1.2, base * 4.5 + 0.4)
      const subPts: Vec3[] = [[pts[0][0], pts[0][1] - 0.35, pts[0][2]], pts[0]]
      const subRadii: number[] = [radii[0], radii[0]]
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]
        const b = pts[i + 1]
        const ra = radii[i]
        const rb = radii[i + 1]
        const subs = far ? 1 : a[1] < flareSpan * 0.45 ? 4 : a[1] < flareSpan ? 2 : 1
        for (let step = 1; step <= subs; step++) {
          const t = step / subs
          subPts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t])
          subRadii.push(ra + (rb - ra) * t)
        }
      }
      pts.length = 0
      pts.push(...subPts)
      radii.length = 0
      radii.push(...subRadii)
    } else {
      // Flared trunk-to-limb branch collar where child tubes meet parent stems, plus gentle terminal twig taper.
      const rParent = sk.radius[from]
      const rChild = radii[1]
      collarWeight = Math.min(1, rChild / Math.max(p.tipRadius * 3, 1e-4))
      if (collarWeight > 0) {
        const a0 = pts[0]
        const a1 = pts[1]
        const segLen = Math.hypot(a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2])
        radii[0] = Math.min(rParent * 0.96, rChild * (1 + 0.55 * collarWeight))
        if (detail >= 0.6 && rChild > p.tipRadius * 2.2 && segLen > 1e-4) {
          const tCollar = Math.min(0.45, Math.max(0.22, (rParent * 0.8 + rChild * 0.9) / segLen))
          pts.splice(1, 0, [
            a0[0] + (a1[0] - a0[0]) * tCollar,
            a0[1] + (a1[1] - a0[1]) * tCollar,
            a0[2] + (a1[2] - a0[2]) * tCollar
          ])
          radii.splice(1, 0, Math.min(rParent * 0.94, rChild * (1 + 0.34 * collarWeight)))
          radii[2] = Math.min(rParent * 0.92, rChild * (1 + 0.08 * collarWeight))
          collarRings = 2
        } else {
          collarRings = 1
        }
      }
      if (radii.length >= 3) radii[radii.length - 2] = Math.max(p.tipRadius * 0.7, radii[radii.length - 2] * 0.85)
    }
    const segments = isTrunk
      ? trunkSegs
      : far
        ? 3
        : Math.max(
            3,
            Math.round(p.radialSegments * Math.sqrt(radii[0] / Math.max(base, 1e-4)) * (0.45 + 0.55 * detail))
          )
    const shade = 0.88 + 0.12 * ((nodes[0] * 0.6180339) % 1)
    const flareH = base * 1.45 + 0.14
    const buttressH = base * 2.4 + 0.25
    addTube(out, pts, radii, {
      segments,
      // Side branches carry a random number so materials can break some off per instance; the trunk never breaks.
      card: isTrunk ? -1 : hash(first, 0xb4a7) / 4294967296,
      color: [bark[0] * shade, bark[1] * shade, bark[2] * shade],
      closeEnd: true,
      shape: isTrunk
        ? (_k, theta, q) => {
            const y = Math.max(0, q[1])
            const flare = 1 + p.rootFlare * Math.exp(-y / flareH)
            const shoulder =
              p.rootFlare > 0
                ? 1 +
                  0.14 *
                    p.rootFlare *
                    (0.5 + 0.5 * Math.cos(theta * 4 + lobePhase + 0.4 * Math.sin(theta * 2 - lobePhase))) *
                    Math.exp(-y / (flareH * 0.85))
                : 1
            const lobes =
              p.buttress > 0
                ? 1 +
                  p.buttress *
                    1.35 *
                    (0.86 + 0.14 * Math.sin(theta * 2 + lobePhase * 1.7)) *
                    (0.5 + 0.5 * Math.cos(theta * 5 + lobePhase + 0.25 * Math.sin(theta * 2))) ** 2.4 *
                    Math.exp(-y / buttressH)
                : 1
            const bulge =
              (p.trunkBulge ?? 0) > 0
                ? 1 + p.trunkBulge! * Math.sin(Math.PI * Math.min(1, y / Math.max(p.trunkHeight, 0.5))) ** 1.3
                : 1
            return flare * shoulder * lobes * bulge
          }
        : collarRings > 0
          ? (k, theta) =>
              k <= collarRings
                ? 1 + 0.12 * collarWeight * (1 - k / (collarRings + 1)) * (0.5 + 0.5 * Math.cos(theta * 2))
                : 1
          : undefined,
      shade: isTrunk
        ? (_k, q) => {
            const y = Math.max(0, q[1])
            // Root-collar soil-splash & ground AO darkening near y = 0, plus dark fissured basal collar on birches.
            const collar = 0.56 + 0.44 * Math.min(1, y / 1.55)
            const birchBase = p.barkMarks > 0 ? 1 - p.barkMarks * 0.42 * Math.exp(-y / 0.6) : 1
            return collar * birchBase
          }
        : collarRings > 0
          ? (k) => (k === 0 ? 0.82 : k === 1 ? 0.92 : 1)
          : undefined,
      vertexShade:
        isTrunk && (p.buttress > 0 || p.rootFlare > 0.25)
          ? (_k, theta, q) => {
              const y = Math.max(0, q[1])
              const nearGround = Math.exp(-y / (buttressH * 0.7))
              if (nearGround < 0.02) return 1
              const crest =
                p.buttress > 0
                  ? 0.5 + 0.5 * Math.cos(theta * 5 + lobePhase + 0.25 * Math.sin(theta * 2))
                  : 0.5 + 0.5 * Math.cos(theta * 4 + lobePhase + 0.4 * Math.sin(theta * 2 - lobePhase))
              // Subtle ambient occlusion darkening in the concave valleys between root flares.
              return 1 - (1 - crest) * nearGround * (0.08 + 0.14 * p.buttress)
            }
          : undefined
    })
  }
}

/** Arching prop roots from the lower trunk into the ground (mangroves). */
function addPropRoots(out: MeshArrays, sk: TreeSkeleton, p: TreeParams, rand: () => number, detail: number) {
  const color = linearColor(p.barkColor).map((c) => c * 0.8) as Vec3
  const steps = Math.max(4, Math.round(10 * detail))
  for (let k = 0; k < p.propRoots; k++) {
    const a = (k / p.propRoots) * Math.PI * 2 + rand() * 0.5
    const y0 = p.trunkHeight * (0.25 + 0.5 * rand())
    // Start on the trunk: the first skeleton node at or above y0 on the root's main chain.
    let n = 0
    while (n + 1 < sk.count && sk.parent[n + 1] === n && sk.positions[n * 3 + 1] < y0) n++
    const start: Vec3 = [sk.positions[n * 3], sk.positions[n * 3 + 1], sk.positions[n * 3 + 2]]
    const reach = p.crownRadius * (0.35 + 0.35 * rand()) + y0 * 0.3
    const end: Vec3 = [start[0] + Math.cos(a) * reach, -0.4, start[2] + Math.sin(a) * reach]
    const ctrl: Vec3 = [start[0] + Math.cos(a) * reach * 0.45, start[1] + 0.35, start[2] + Math.sin(a) * reach * 0.45]
    const pts = bezier(start, ctrl, end, steps)
    const r0 = p.baseRadius * 0.32
    addTube(
      out,
      pts,
      pts.map((_, i) => r0 * (1 - 0.35 * (i / steps))),
      { segments: Math.max(3, Math.round(6 * detail)), color }
    )
  }
}
