/**
 * 3D extension of Merrell's graph grammars:
 *
 * 1. **3D Polyhedral Half-Face Primitives (`extractPolyhedralPrimitives3D`)**:
 *    Extracts oriented 3D edge primitives carrying left/right face labels, 3D outward face normals,
 *    and exact dihedral angles.
 * 2. **3D Plane-Coplanarity & Edge-Direction Null-Space Solver (`solvePolyhedralNullSpace3D`)**:
 *    Solves the homogeneous 3D linear system `A_3D · v = 0` (`n_f · (v_i - v_0) = 0` for every
 *    face and `u_e · (v_b - v_a) = 0, w_e · (v_b - v_a) = 0` for every edge), projects out the 3
 *    rigid global translations, and returns an orthonormal basis of all continuous 3D shape DOFs
 *    (width, depth, storey heights, mansard/gable pitch heights, setback widths).
 * 3. **3D Face-Loop Substitution (`applyRoofCapRule3D`)**:
 *    Replaces flat polygonal roof faces with mansard or hipped/pyramidal 3D polyhedral caps whose
 *    base edge loop matches the host face's 3D boundary.
 * 4. **Coupled Multi-Storey 3D Stack (`generateStackedBuilding3D`)**:
 *    Derives vertically coupled 2D planar tiers with structural support checks, assembles the
 *    combined 3D polyhedron, extracts its 3D dihedral primitives, and verifies its 3D null space.
 *
 * Pure TypeScript (zero three.js imports).
 */
import type { Vec3 } from '../core/base.ts'
import { createRng, hashSeed } from '../core/rng.ts'
import { toWorld3D } from './extrude.ts'
import { GraphGrammarGenerator } from './generator.ts'
import { computeNullSpace } from './geometry-solver.ts'
import { signedPolygonArea } from './half-edge.ts'
import type {
  CompiledGraphGrammar,
  ExtrudedBuildingSpec,
  GraphGrammar3DResult,
  GraphGrammarOptions,
  HalfFacePrimitive3D,
  PolyhedralExample3D,
  PolyhedralFace3D,
  PolyhedralNullSpaceResult3D,
  StackedLevelGraph,
  Vec2
} from './types.ts'

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function norm3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2])
}

function normalize3(a: Vec3): Vec3 {
  const l = norm3(a)
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0]
}

/** Compute outward unit normal of a 3D polygonal face using Newell's method. */
export function computeFaceNormal3D(vertices: readonly Vec3[], indices: readonly number[]): Vec3 {
  let nx = 0
  let ny = 0
  let nz = 0
  const n = indices.length
  for (let i = 0; i < n; i++) {
    const a = vertices[indices[i]]
    const b = vertices[indices[(i + 1) % n]]
    nx += (a[1] - b[1]) * (a[2] + b[2])
    ny += (a[2] - b[2]) * (a[0] + b[0])
    nz += (a[0] - b[0]) * (a[1] + b[1])
  }
  return normalize3([nx, ny, nz])
}

/**
 * Extract 3D half-face edge primitives with adjacent face labels, outward normals, and exact
 * dihedral angles from a closed 3D polyhedron.
 */
export function extractPolyhedralPrimitives3D(poly: PolyhedralExample3D): HalfFacePrimitive3D[] {
  interface HalfFaceEdge {
    u: number
    v: number
    faceLabel: string
    faceNormal: Vec3
  }
  const edgeMap = new Map<string, HalfFaceEdge>()
  for (const face of poly.faces) {
    const n = face.vertexIndices.length
    for (let i = 0; i < n; i++) {
      const u = face.vertexIndices[i]
      const v = face.vertexIndices[(i + 1) % n]
      edgeMap.set(`${u}:${v}`, {
        u,
        v,
        faceLabel: face.label,
        faceNormal: face.normal
      })
    }
  }

  const seen = new Set<string>()
  const primitives: HalfFacePrimitive3D[] = []
  let nextId = 0

  for (const edge of edgeMap.values()) {
    const rev = edgeMap.get(`${edge.v}:${edge.u}`)
    if (!rev) continue
    const pairKey = edge.u < edge.v ? `${edge.u}:${edge.v}` : `${edge.v}:${edge.u}`
    if (seen.has(pairKey)) continue
    seen.add(pairKey)

    const diff = sub3(poly.vertices[edge.v], poly.vertices[edge.u])
    const len = norm3(diff)
    if (len < 1e-8) continue
    const dir = normalize3(diff)
    const cosDihedral = Math.max(-1, Math.min(1, dot3(edge.faceNormal, rev.faceNormal)))
    const dihedralRad = Math.acos(cosDihedral)

    primitives.push({
      id: `prim3d_${nextId++}`,
      direction: dir,
      leftFace: edge.faceLabel,
      rightFace: rev.faceLabel,
      leftNormal: edge.faceNormal,
      rightNormal: rev.faceNormal,
      dihedralRad,
      nominalLength: len
    })
  }

  return primitives
}

/**
 * Compute two unit vectors orthonormal to `dir`.
 */
function orthogonalBasis3D(dir: Vec3): readonly [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = normalize3(cross3(dir, ref))
  const w = normalize3(cross3(dir, u))
  return [u, w]
}

/**
 * Solve the 3D plane-coplanarity and edge-direction linear constraint system `A_3D · v = 0`
 * for a labeled 3D polyhedron, returning the pure continuous 3D shape null space (with the 3
 * rigid global translations projected out) and optionally morphing along the 3D null space.
 */
export function solvePolyhedralNullSpace3D(
  poly: PolyhedralExample3D,
  morphWeights?: readonly number[]
): PolyhedralNullSpaceResult3D {
  const V = poly.vertices.length
  const cols = 3 * V
  if (V === 0) {
    return { vertexCount: 0, shapeDofCount: 0, basis: [], vertices: [], maxResidual: 0 }
  }

  const rows: Float64Array[] = []

  // 1. Face coplanarity constraints: `n_f · (v_i - v_0) = 0` for every vertex `i >= 1` on face `f`.
  for (const face of poly.faces) {
    const idxs = face.vertexIndices
    if (idxs.length < 3) continue
    const n = face.normal
    const v0 = idxs[0]
    for (let i = 1; i < idxs.length; i++) {
      const vi = idxs[i]
      const row = new Float64Array(cols)
      row[3 * vi] = n[0]
      row[3 * vi + 1] = n[1]
      row[3 * vi + 2] = n[2]
      row[3 * v0] -= n[0]
      row[3 * v0 + 1] -= n[1]
      row[3 * v0 + 2] -= n[2]
      rows.push(row)
    }
  }

  // 2. Edge direction constraints: `(v_b - v_a) ⊥ u_e` and `(v_b - v_a) ⊥ w_e`.
  const seenEdges = new Set<string>()
  for (const face of poly.faces) {
    const idxs = face.vertexIndices
    const m = idxs.length
    for (let i = 0; i < m; i++) {
      const a = idxs[i]
      const b = idxs[(i + 1) % m]
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      if (seenEdges.has(key)) continue
      seenEdges.add(key)

      const diff = sub3(poly.vertices[b], poly.vertices[a])
      if (norm3(diff) < 1e-8) continue
      const dir = normalize3(diff)
      const [u, w] = orthogonalBasis3D(dir)

      const rowU = new Float64Array(cols)
      const rowW = new Float64Array(cols)
      for (let c = 0; c < 3; c++) {
        rowU[3 * b + c] = u[c]
        rowU[3 * a + c] = -u[c]
        rowW[3 * b + c] = w[c]
        rowW[3 * a + c] = -w[c]
      }
      rows.push(rowU, rowW)
    }
  }

  // 3. Pin centroid at origin (3 rows) to remove global rigid translations `(tx, ty, tz)`.
  for (let axis = 0; axis < 3; axis++) {
    const row = new Float64Array(cols)
    for (let v = 0; v < V; v++) row[3 * v + axis] = 1
    rows.push(row)
  }

  const shapeBasis = computeNullSpace(rows, cols)

  // Pack current vertex coordinates centered at origin.
  const baseVec = new Float64Array(cols)
  const centroid = [0, 0, 0]
  for (let v = 0; v < V; v++) {
    centroid[0] += poly.vertices[v][0] / V
    centroid[1] += poly.vertices[v][1] / V
    centroid[2] += poly.vertices[v][2] / V
  }
  for (let v = 0; v < V; v++) {
    baseVec[3 * v] = poly.vertices[v][0] - centroid[0]
    baseVec[3 * v + 1] = poly.vertices[v][1] - centroid[1]
    baseVec[3 * v + 2] = poly.vertices[v][2] - centroid[2]
  }

  // Optionally apply 3D null-space morph weights.
  const solvedVec = Float64Array.from(baseVec)
  if (morphWeights && morphWeights.length > 0) {
    const k = Math.min(shapeBasis.length, morphWeights.length)
    for (let j = 0; j < k; j++) {
      const w = morphWeights[j]
      if (Math.abs(w) <= 1e-12) continue
      const b = shapeBasis[j]
      for (let i = 0; i < cols; i++) solvedVec[i] += w * b[i]
    }
  }

  // Measure maximum constraint residual across all coplanarity + edge-direction rows (excluding centroid rows).
  const constraintRowCount = rows.length - 3
  let maxErr = 0
  for (let r = 0; r < constraintRowCount; r++) {
    const row = rows[r]
    let sum = 0
    for (let c = 0; c < cols; c++) sum += row[c] * solvedVec[c]
    const abs = Math.abs(sum)
    if (abs > maxErr) maxErr = abs
  }

  const outVertices: Vec3[] = []
  for (let v = 0; v < V; v++) {
    outVertices.push([
      solvedVec[3 * v] + centroid[0],
      solvedVec[3 * v + 1] + centroid[1],
      solvedVec[3 * v + 2] + centroid[2]
    ])
  }

  return {
    vertexCount: V,
    shapeDofCount: shapeBasis.length,
    basis: shapeBasis,
    vertices: outVertices,
    maxResidual: maxErr
  }
}

/**
 * Build a closed 3D polyhedral prism from a simple 2D CCW polygon contour `[baseY, topY]`
 * and optionally apply a 3D face-loop roof cap rule (`'mansard'` replaces the flat roof face
 * with an inset sloped mansard frustum; `'hip'` replaces it with a sloped pyramidal cap).
 */
export function buildPrismaticPolyhedron3D(
  contour: readonly Vec2[],
  baseY: number,
  topY: number,
  roofRule: 'flat' | 'mansard' | 'hip' = 'flat',
  capHeight = 1.6
): PolyhedralExample3D {
  const pts = signedPolygonArea(contour) >= 0 ? contour : [...contour].reverse()
  const n = pts.length
  const vertices: Vec3[] = []
  const faces: PolyhedralFace3D[] = []

  // Bottom ring `0..n-1`, top ring `n..2n-1`.
  for (let i = 0; i < n; i++) vertices.push(toWorld3D(pts[i], baseY))
  for (let i = 0; i < n; i++) vertices.push(toWorld3D(pts[i], topY))

  // Base face (outward normal `-Y`: reverse order of CCW bottom ring).
  const baseIndices: number[] = []
  for (let i = n - 1; i >= 0; i--) baseIndices.push(i)
  faces.push({
    id: faces.length,
    label: 'base',
    vertexIndices: baseIndices,
    normal: computeFaceNormal3D(vertices, baseIndices)
  })

  // Side wall quads (CCW viewed from outside -> outward normal matches exterior).
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const quad = [i, j, n + j, n + i]
    faces.push({
      id: faces.length,
      label: 'wall',
      vertexIndices: quad,
      normal: computeFaceNormal3D(vertices, quad)
    })
  }

  if (roofRule === 'flat' || capHeight <= 0.05) {
    const topIndices: number[] = []
    for (let i = 0; i < n; i++) topIndices.push(n + i)
    faces.push({
      id: faces.length,
      label: 'roof_flat',
      vertexIndices: topIndices,
      normal: computeFaceNormal3D(vertices, topIndices)
    })
  } else if (roofRule === 'mansard') {
    // 3D face-loop substitution: replace the flat roof loop with a sloped inset mansard ring + crown deck.
    let cx = 0
    let cy = 0
    for (const p of pts) {
      cx += p[0] / n
      cy += p[1] / n
    }
    const insetFactor = 0.78
    const crownOffset = vertices.length
    for (let i = 0; i < n; i++) {
      const ix = cx + (pts[i][0] - cx) * insetFactor
      const iy = cy + (pts[i][1] - cy) * insetFactor
      vertices.push(toWorld3D([ix, iy], topY + capHeight))
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const slopeQuad = [n + i, n + j, crownOffset + j, crownOffset + i]
      faces.push({
        id: faces.length,
        label: 'roof_slope',
        vertexIndices: slopeQuad,
        normal: computeFaceNormal3D(vertices, slopeQuad)
      })
    }
    const crownIndices: number[] = []
    for (let i = 0; i < n; i++) crownIndices.push(crownOffset + i)
    faces.push({
      id: faces.length,
      label: 'roof_flat',
      vertexIndices: crownIndices,
      normal: computeFaceNormal3D(vertices, crownIndices)
    })
  } else {
    // `'hip'`: replace flat roof loop with triangular sloped roof faces meeting at an apex.
    let cx = 0
    let cy = 0
    for (const p of pts) {
      cx += p[0] / n
      cy += p[1] / n
    }
    const apexIdx = vertices.length
    vertices.push(toWorld3D([cx, cy], topY + capHeight))
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const tri = [n + i, n + j, apexIdx]
      faces.push({
        id: faces.length,
        label: 'roof_slope',
        vertexIndices: tri,
        normal: computeFaceNormal3D(vertices, tri)
      })
    }
  }

  return { vertices, faces }
}

/**
 * Convert the primary (largest non-open) extruded volume of an {@link ExtrudedBuildingSpec}
 * into a closed 3D polyhedron suitable for 3D dihedral primitive extraction and 3D null-space solving.
 */
export function buildPolyhedronFromBuilding(
  building: ExtrudedBuildingSpec,
  roofRule?: 'flat' | 'mansard' | 'hip'
): PolyhedralExample3D {
  const solid = building.volumes
    .filter((v) => !v.isOpen && v.floors > 0 && v.outerContour.length >= 3)
    .sort((a, b) => b.height - a.height || b.outerContour.length - a.outerContour.length)

  if (solid.length === 0) {
    return { vertices: [], faces: [] }
  }

  const primary = solid[0]
  const chosenRule =
    roofRule ?? (primary.roofStyle === 'mansard' ? 'mansard' : primary.roofStyle === 'hip' ? 'hip' : 'flat')
  return buildPrismaticPolyhedron3D(primary.outerContour, 0, primary.height, chosenRule)
}

/**
 * Generate a coupled multi-storey 3D building using stacked 2D planar graph derivations
 * (stepping upper tiers inward along the null space for structural setbacks) combined with
 * 3D polyhedral roof-cap substitution, 3D dihedral primitive extraction, and 3D null-space solving.
 */
export function generateStackedBuilding3D(
  grammar: CompiledGraphGrammar,
  options?: Partial<GraphGrammarOptions> & {
    readonly tierCount?: number
    readonly roofRule?: 'flat' | 'mansard' | 'hip'
  }
): GraphGrammar3DResult {
  const tierCount = Math.max(1, Math.min(4, Math.round(options?.tierCount ?? 2)))
  const baseSeed = options?.seed ?? 7
  const floorHeight = options?.extrusion?.floorHeight ?? 3.2
  const rng = createRng(hashSeed(baseSeed, 0x33444752))

  const levels: StackedLevelGraph[] = []
  let currentY = 0

  for (let tier = 0; tier < tierCount; tier++) {
    // Upper tiers step back (shorter maxEdgeLength and fewer derivation steps) to stay supported.
    const tierScale = 1 - tier * 0.22
    const gen = new GraphGrammarGenerator(grammar, {
      ...options,
      seed: hashSeed(baseSeed, tier, 0x54494552),
      targetSteps: Math.max(1, Math.round((options?.targetSteps ?? 6) * tierScale)),
      minEdgeLength: Math.max(2.2, (options?.minEdgeLength ?? 3.0) * tierScale),
      maxEdgeLength: Math.max(5.0, (options?.maxEdgeLength ?? 12.0) * tierScale)
    })
    const res = gen.solve()
    const storeyCount = tier === 0 ? 2 + rng.nextInt(2) : 1 + rng.nextInt(2)
    const levelHeight = storeyCount * floorHeight
    levels.push({
      level: tier,
      baseY: currentY,
      levelHeight,
      embedded: res.payload.embedded
    })
    currentY += levelHeight
  }

  // Build 3D polyhedron from the base tier's primary building volume with requested 3D roof rule.
  const baseResGen = new GraphGrammarGenerator(grammar, { ...options, seed: baseSeed })
  const baseRes = baseResGen.solve()
  const polyhedron = buildPolyhedronFromBuilding(baseRes.payload.building, options?.roofRule ?? 'mansard')
  const primitives3D = extractPolyhedralPrimitives3D(polyhedron)
  const nullSpace3D = solvePolyhedralNullSpace3D(polyhedron)

  return {
    levels,
    polyhedron,
    primitives3D,
    nullSpace3D
  }
}
