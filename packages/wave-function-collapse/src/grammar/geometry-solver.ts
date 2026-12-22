/**
 * Continuous grid-free geometry realization for derived 2D planar graphs (Merrell [20:20, 20:53, 21:29]):
 *
 * 1. **Linear cycle-closure system (`A · s = 0`)**: every fundamental cycle of the derived graph
 *    imposes two linear equations `∑ σ_e cos(θ_e) s_e = 0` and `∑ σ_e sin(θ_e) s_e = 0` on the
 *    continuous edge lengths `s ∈ ℝ^E`.
 * 2. **Exact Null Space (`ker(A)`)**: computed via Gauss-Jordan RREF with partial pivoting +
 *    two-pass Modified Gram-Schmidt orthonormalization. Every vector `s ∈ ker(A)` with `s_e > 0`
 *    yields exact continuous vertex coordinates satisfying all edge directions to machine precision.
 * 3. **Feasible interior + continuous sampling + parallel morphs**: alternating projection (POCS)
 *    onto `ker(A) ∩ [minLen, maxLen]^E` finds a strictly positive base length vector `s*`, then
 *    seeded ray sampling draws continuous variations while `applyParallelMorph()` slides parallel
 *    edge groups smoothly along the null-space basis vectors.
 * 4. **Rejection sampling for self-intersections**: rejects any candidate embedding with segment-segment
 *    intersections, clearance violations, or inverted face areas.
 * 5. **Curved-edge option**: bends selected straight edges into smooth quadratic Bézier arcs with
 *    automatic curvature damping whenever a curve would intersect neighboring geometry.
 *
 * Pure TypeScript (zero three.js imports).
 */
import type { SeededRng } from '../core/rng.ts'
import { dist2D, pointInOrOnPolygon, signedPolygonArea } from './half-edge.ts'
import {
  EXTERIOR_FACE_LABEL,
  type CurvedEdgeGeometry,
  type CurvedEdgeOptions,
  type EmbeddedPlanarGraph,
  type GraphValidationIssue,
  type NullSpaceBasis,
  type PlanarGraph,
  type Vec2
} from './types.ts'

const LINEAR_EPS = 1e-9

/**
 * Compute an orthonormal basis for the null space `ker(A)` of a dense `rows × cols` matrix `A`
 * (stored row-major in `matrix`) using Gauss-Jordan RREF with partial pivoting and two-pass
 * Modified Gram-Schmidt orthonormalization.
 */
export function computeNullSpace(matrix: readonly Float64Array[], cols: number, eps = LINEAR_EPS): Float64Array[] {
  const rows = matrix.length
  if (cols <= 0) return []
  if (rows === 0) {
    // Full identity basis when there are no equations.
    const out: Float64Array[] = []
    for (let j = 0; j < cols; j++) {
      const v = new Float64Array(cols)
      v[j] = 1
      out.push(v)
    }
    return out
  }

  // Copy matrix into mutable row array for RREF.
  const m: Float64Array[] = matrix.map((r) => Float64Array.from(r))
  const pivotCols: number[] = []
  const isPivotCol = new Uint8Array(cols)
  let pivotRow = 0

  for (let col = 0; col < cols && pivotRow < rows; col++) {
    // Partial pivot selection.
    let bestRow = pivotRow
    let bestAbs = Math.abs(m[pivotRow][col])
    for (let r = pivotRow + 1; r < rows; r++) {
      const a = Math.abs(m[r][col])
      if (a > bestAbs) {
        bestAbs = a
        bestRow = r
      }
    }
    if (bestAbs <= eps) continue

    if (bestRow !== pivotRow) {
      const tmp = m[pivotRow]
      m[pivotRow] = m[bestRow]
      m[bestRow] = tmp
    }

    const row = m[pivotRow]
    const invPivot = 1 / row[col]
    for (let c = col; c < cols; c++) row[c] *= invPivot
    row[col] = 1

    // Eliminate column in all other rows (full Gauss-Jordan RREF).
    for (let r = 0; r < rows; r++) {
      if (r === pivotRow) continue
      const factor = m[r][col]
      if (Math.abs(factor) <= eps) continue
      const target = m[r]
      for (let c = col; c < cols; c++) {
        target[c] -= factor * row[c]
      }
      target[col] = 0
    }

    pivotCols.push(col)
    isPivotCol[col] = 1
    pivotRow++
  }

  // Extract raw basis vectors, one per free column.
  const rawBasis: Float64Array[] = []
  for (let freeCol = 0; freeCol < cols; freeCol++) {
    if (isPivotCol[freeCol]) continue
    const vec = new Float64Array(cols)
    vec[freeCol] = 1
    for (let r = 0; r < pivotCols.length; r++) {
      vec[pivotCols[r]] = -m[r][freeCol]
    }
    rawBasis.push(vec)
  }

  // Two-pass Modified Gram-Schmidt orthonormalization for numerical stability.
  const ortho: Float64Array[] = []
  for (const raw of rawBasis) {
    const v = Float64Array.from(raw)
    for (let pass = 0; pass < 2; pass++) {
      for (const b of ortho) {
        let dot = 0
        for (let i = 0; i < cols; i++) dot += v[i] * b[i]
        for (let i = 0; i < cols; i++) v[i] -= dot * b[i]
      }
    }
    let norm2 = 0
    for (let i = 0; i < cols; i++) norm2 += v[i] * v[i]
    const norm = Math.sqrt(norm2)
    if (norm > eps) {
      const inv = 1 / norm
      for (let i = 0; i < cols; i++) v[i] *= inv
      ortho.push(v)
    }
  }

  return ortho
}

/** Orthogonal projection of vector `x` onto the span of orthonormal `basis`. */
function projectOntoBasis(x: Float64Array, basis: readonly Float64Array[], out: Float64Array): void {
  out.fill(0)
  const n = x.length
  for (let bIdx = 0; bIdx < basis.length; bIdx++) {
    const b = basis[bIdx]
    let dot = 0
    for (let i = 0; i < n; i++) dot += x[i] * b[i]
    for (let i = 0; i < n; i++) out[i] += dot * b[i]
  }
}

/**
 * Extract undirected edges and spanning-tree fundamental cycles of a planar graph,
 * returning the cycle-closure matrix `A` (`2 * beta1 × E`) and the edge-to-half-edge mapping.
 */
function buildCycleClosureSystem(graph: PlanarGraph): {
  edges: [number, number, number][]
  nominalLengths: Float64Array
  dirCos: Float64Array
  dirSin: Float64Array
  matrix: Float64Array[]
  components: number[][]
  adj: { to: number; edgeIdx: number; sign: number }[][]
} {
  const edges: [number, number, number][] = []
  const nominalList: number[] = []
  const cosList: number[] = []
  const sinList: number[] = []
  const adj: { to: number; edgeIdx: number; sign: number }[][] = graph.vertices.map(() => [])

  for (const he of graph.halfEdges) {
    if (he.id > he.twin) continue
    const tw = graph.halfEdges[he.twin]
    const eIdx = edges.length
    edges.push([he.origin, tw.origin, he.id])
    nominalList.push(Math.max(0.5, he.nominalLength))
    cosList.push(Math.cos(he.angleRad))
    sinList.push(Math.sin(he.angleRad))
    adj[he.origin].push({ to: tw.origin, edgeIdx: eIdx, sign: 1 })
    adj[tw.origin].push({ to: he.origin, edgeIdx: eIdx, sign: -1 })
  }

  const E = edges.length
  const V = graph.vertices.length
  const visited = new Uint8Array(V)
  const parentV = new Int32Array(V).fill(-1)
  const parentEdge = new Int32Array(V).fill(-1)
  const parentSign = new Int8Array(V) // sign of edge going parent -> child
  const depth = new Int32Array(V)
  const isTreeEdge = new Uint8Array(E)
  const components: number[][] = []

  // Build spanning forest via BFS.
  for (let start = 0; start < V; start++) {
    if (visited[start]) continue
    const comp: number[] = []
    const queue: number[] = [start]
    visited[start] = 1
    while (queue.length > 0) {
      const u = queue.shift() as number
      comp.push(u)
      for (const nb of adj[u]) {
        if (!visited[nb.to]) {
          visited[nb.to] = 1
          parentV[nb.to] = u
          parentEdge[nb.to] = nb.edgeIdx
          parentSign[nb.to] = nb.sign
          depth[nb.to] = depth[u] + 1
          isTreeEdge[nb.edgeIdx] = 1
          queue.push(nb.to)
        }
      }
    }
    components.push(comp)
  }

  // Every non-tree chord edge produces one independent fundamental cycle (2 rows in A).
  const matrix: Float64Array[] = []
  for (let eIdx = 0; eIdx < E; eIdx++) {
    if (isTreeEdge[eIdx]) continue
    const [u, v] = edges[eIdx]
    const rowX = new Float64Array(E)
    const rowY = new Float64Array(E)

    // Traverse chord u -> v with sign +1.
    rowX[eIdx] += cosList[eIdx]
    rowY[eIdx] += sinList[eIdx]

    // Close path from v back to u along the spanning tree.
    let a = v
    let b = u
    while (a !== b) {
      if (depth[a] >= depth[b]) {
        // Move a up to parentV[a]: opposite of parentSign[a].
        const pe = parentEdge[a]
        const s = -parentSign[a]
        rowX[pe] += s * cosList[pe]
        rowY[pe] += s * sinList[pe]
        a = parentV[a]
      } else {
        // Move b up to parentV[b] (traversed downward from LCA toward u, so +parentSign[b]).
        const pe = parentEdge[b]
        const s = parentSign[b]
        rowX[pe] += s * cosList[pe]
        rowY[pe] += s * sinList[pe]
        b = parentV[b]
      }
    }

    matrix.push(rowX, rowY)
  }

  return {
    edges,
    nominalLengths: Float64Array.from(nominalList),
    dirCos: Float64Array.from(cosList),
    dirSin: Float64Array.from(sinList),
    matrix,
    components,
    adj
  }
}

/** Compute `‖A · s‖_∞` residual for cycle-closure verification. */
function maxResidual(matrix: readonly Float64Array[], s: Float64Array): number {
  let maxErr = 0
  for (let r = 0; r < matrix.length; r++) {
    const row = matrix[r]
    let sum = 0
    for (let c = 0; c < s.length; c++) sum += row[c] * s[c]
    const abs = Math.abs(sum)
    if (abs > maxErr) maxErr = abs
  }
  return maxErr
}

/**
 * Find a strictly positive edge-length vector `s ∈ ker(A) ∩ [minLen, maxLen]^E` using
 * alternating projections (POCS) starting from nominal edge lengths.
 * Returns `null` if no strictly positive vector exists in the null space.
 */
function findFeasibleNullSpacePoint(
  basis: readonly Float64Array[],
  nominal: Float64Array,
  minLen: number,
  maxLen: number
): Float64Array | null {
  const E = nominal.length
  if (basis.length === 0) return null

  const margin = Math.min(0.25 * (maxLen - minLen), 0.5)
  const innerMin = minLen + margin
  const innerMax = maxLen - margin

  // Try starting from nominal lengths first, then uniform midpoint if needed.
  const starts: Float64Array[] = [
    Float64Array.from(nominal, (v) => Math.max(innerMin, Math.min(innerMax, v))),
    new Float64Array(E).fill((minLen + maxLen) * 0.5)
  ]

  for (const init of starts) {
    const cur = Float64Array.from(init)
    const proj = new Float64Array(E)

    // Phase 1: aim for strictly interior box `[innerMin, innerMax]` for generous morph slack.
    for (let iter = 0; iter < 120; iter++) {
      projectOntoBasis(cur, basis, proj)
      let allInside = true
      for (let i = 0; i < E; i++) {
        if (proj[i] < innerMin || proj[i] > innerMax) {
          allInside = false
          break
        }
      }
      if (allInside) return proj
      for (let i = 0; i < E; i++) {
        cur[i] = Math.max(innerMin, Math.min(innerMax, proj[i]))
      }
    }

    // Phase 2: relax to exact `[minLen, maxLen]`.
    for (let iter = 0; iter < 180; iter++) {
      projectOntoBasis(cur, basis, proj)
      let allInside = true
      for (let i = 0; i < E; i++) {
        if (proj[i] < minLen - 1e-5 || proj[i] > maxLen + 1e-5) {
          allInside = false
          break
        }
      }
      if (allInside) {
        // Final clean projection onto ker(A).
        let minVal = Infinity
        for (let i = 0; i < E; i++) if (proj[i] < minVal) minVal = proj[i]
        if (minVal >= minLen * 0.99) return proj
      }
      for (let i = 0; i < E; i++) {
        cur[i] = Math.max(minLen, Math.min(maxLen, proj[i]))
      }
    }

    // Check if the final projected point is strictly positive and can be uniformly scaled into range!
    projectOntoBasis(cur, basis, proj)
    let minV = Infinity
    let maxV = -Infinity
    for (let i = 0; i < E; i++) {
      if (proj[i] < minV) minV = proj[i]
      if (proj[i] > maxV) maxV = proj[i]
    }
    if (minV > 1e-4) {
      const scale = minLen / minV
      if (maxV * scale <= maxLen * 1.15) {
        for (let i = 0; i < E; i++) proj[i] *= scale
        return proj
      }
    }
  }

  return null
}

/**
 * Compute the exact null-space basis `ker(A)` and a strictly positive feasible base edge-length
 * vector `s*` for a closed 2D planar graph. Returns `null` if the graph cannot be realized with
 * positive edge lengths in `[minLen, maxLen]`.
 */
export function computeGraphNullSpace(graph: PlanarGraph, minLen = 3.0, maxLen = 16.0): NullSpaceBasis | null {
  const sys = buildCycleClosureSystem(graph)
  const basis = computeNullSpace(sys.matrix, sys.edges.length)
  if (basis.length === 0) return null

  const baseLengths = findFeasibleNullSpacePoint(basis, sys.nominalLengths, minLen, maxLen)
  if (!baseLengths) return null

  return {
    edgeCount: sys.edges.length,
    edges: sys.edges,
    dimension: basis.length,
    basis,
    baseLengths,
    maxClosureResidual: maxResidual(sys.matrix, baseLengths)
  }
}

/**
 * Compute continuous 2D vertex positions from a valid edge-length vector `edgeLengths ∈ ker(A)`
 * via spanning-tree integration per connected component, centering the bounding box at `(0, 0)`.
 */
export function integrateVertexPositions(
  graph: PlanarGraph,
  edges: readonly (readonly [number, number, number])[],
  edgeLengths: Float64Array,
  componentOffsets?: ReadonlyMap<number, Vec2>
): { readonly positions: Vec2[]; readonly bounds: readonly [number, number, number, number] } {
  const V = graph.vertices.length
  const adj: { to: number; dx: number; dy: number }[][] = graph.vertices.map(() => [])
  for (let i = 0; i < edges.length; i++) {
    const [u, v, heId] = edges[i]
    const he = graph.halfEdges[heId]
    const len = edgeLengths[i]
    const dx = Math.cos(he.angleRad) * len
    const dy = Math.sin(he.angleRad) * len
    adj[u].push({ to: v, dx, dy })
    adj[v].push({ to: u, dx: -dx, dy: -dy })
  }

  const visited = new Uint8Array(V)
  const xs = new Float64Array(V)
  const ys = new Float64Array(V)
  let compIndex = 0

  for (let start = 0; start < V; start++) {
    if (visited[start]) continue
    const offset = componentOffsets?.get(compIndex) ?? [0, 0]
    xs[start] = offset[0]
    ys[start] = offset[1]
    visited[start] = 1
    const queue: number[] = [start]
    while (queue.length > 0) {
      const u = queue.shift() as number
      for (const nb of adj[u]) {
        if (!visited[nb.to]) {
          visited[nb.to] = 1
          xs[nb.to] = xs[u] + nb.dx
          ys[nb.to] = ys[u] + nb.dy
          queue.push(nb.to)
        }
      }
    }
    compIndex++
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < V; i++) {
    if (xs[i] < minX) minX = xs[i]
    if (ys[i] < minY) minY = ys[i]
    if (xs[i] > maxX) maxX = xs[i]
    if (ys[i] > maxY) maxY = ys[i]
  }
  const cx = (minX + maxX) * 0.5
  const cy = (minY + maxY) * 0.5
  const positions: Vec2[] = new Array(V)
  for (let i = 0; i < V; i++) {
    positions[i] = [xs[i] - cx, ys[i] - cy]
  }
  return {
    positions,
    bounds: [minX - cx, minY - cy, maxX - cx, maxY - cy]
  }
}

// ---------------------------------------------------------------------------
// 2D Geometric Self-Intersection & Clearance Checks (Rejection Sampling)
// ---------------------------------------------------------------------------

/** Exact shortest Euclidean distance between 2D point `p` and segment `a -> b`. */
export function pointToSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  if (len2 <= 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1])
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2))
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

/** 2D cross product `(b - a) × (c - a)`. */
function orient2D(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/** Test whether two closed 2D line segments `[a, b]` and `[c, d]` intersect (proper or touching). */
export function segmentsIntersect2D(a: Vec2, b: Vec2, c: Vec2, d: Vec2, eps = 1e-7): boolean {
  const maxAx = Math.max(a[0], b[0]) + eps
  const minAx = Math.min(a[0], b[0]) - eps
  const maxCx = Math.max(c[0], d[0]) + eps
  const minCx = Math.min(c[0], d[0]) - eps
  if (maxAx < minCx || maxCx < minAx) return false

  const maxAy = Math.max(a[1], b[1]) + eps
  const minAy = Math.min(a[1], b[1]) - eps
  const maxCy = Math.max(c[1], d[1]) + eps
  const minCy = Math.min(c[1], d[1]) - eps
  if (maxAy < minCy || maxCy < minAy) return false

  const o1 = orient2D(a, b, c)
  const o2 = orient2D(a, b, d)
  const o3 = orient2D(c, d, a)
  const o4 = orient2D(c, d, b)

  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) {
    return true
  }
  if (Math.abs(o1) <= eps && pointToSegmentDistance(c, a, b) <= eps) return true
  if (Math.abs(o2) <= eps && pointToSegmentDistance(d, a, b) <= eps) return true
  if (Math.abs(o3) <= eps && pointToSegmentDistance(a, c, d) <= eps) return true
  if (Math.abs(o4) <= eps && pointToSegmentDistance(b, c, d) <= eps) return true
  return false
}

/** Shortest Euclidean distance between two 2D segments `[a, b]` and `[c, d]`. */
export function segmentToSegmentDistance(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  if (segmentsIntersect2D(a, b, c, d)) return 0
  return Math.min(
    pointToSegmentDistance(a, c, d),
    pointToSegmentDistance(b, c, d),
    pointToSegmentDistance(c, a, b),
    pointToSegmentDistance(d, a, b)
  )
}

/**
 * Validate geometric planarity of an embedded {@link PlanarGraph}:
 * - zero non-adjacent edge intersections,
 * - minimum clearance `minClearance` between non-adjacent edges,
 * - strictly positive area for every bounded face outer cycle (and negative for holes/exterior),
 * - positive edge lengths.
 */
export function checkEmbeddingValidity(
  graph: PlanarGraph,
  minClearance = 0.5,
  minEdgeLength = 0.5
): GraphValidationIssue[] {
  const issues: GraphValidationIssue[] = []
  const undirected: { u: number; v: number; a: Vec2; b: Vec2; id: number }[] = []

  for (const he of graph.halfEdges) {
    if (he.id > he.twin) continue
    const tw = graph.halfEdges[he.twin]
    const a = graph.vertices[he.origin].position
    const b = graph.vertices[tw.origin].position
    const len = dist2D(a, b)
    if (len < minEdgeLength - 1e-4) {
      issues.push({
        code: 'zero-length-edge',
        message: `Edge ${he.id} (${he.origin}-${tw.origin}) length ${len.toFixed(3)} < ${minEdgeLength}`
      })
    }
    undirected.push({ u: he.origin, v: tw.origin, a, b, id: he.id })
  }

  // Pairwise non-adjacent segment intersection & clearance checks.
  for (let i = 0; i < undirected.length; i++) {
    const e1 = undirected[i]
    for (let j = i + 1; j < undirected.length; j++) {
      const e2 = undirected[j]
      if (e1.u === e2.u || e1.u === e2.v || e1.v === e2.u || e1.v === e2.v) continue
      const d = segmentToSegmentDistance(e1.a, e1.b, e2.a, e2.b)
      if (d <= 1e-6) {
        issues.push({
          code: 'self-intersection',
          message: `Edges ${e1.id} and ${e2.id} intersect`
        })
        return issues
      }
      if (d < minClearance) {
        issues.push({
          code: 'self-intersection',
          message: `Edges ${e1.id} and ${e2.id} clearance ${d.toFixed(3)} < ${minClearance}`
        })
        return issues
      }
    }
  }

  // Face signed area & orientation checks.
  for (const face of graph.faces) {
    for (let cIdx = 0; cIdx < face.cycles.length; cIdx++) {
      const cyc = face.cycles[cIdx]
      const pts = cyc.map((hid) => graph.vertices[graph.halfEdges[hid].origin].position)
      const area = signedPolygonArea(pts)
      if (face.isExterior) {
        if (area >= -0.05) {
          issues.push({
            code: 'inverted-face',
            message: `Exterior cycle ${cIdx} has non-negative area ${area.toFixed(3)}`
          })
        }
      } else if (cIdx === 0) {
        if (area <= 0.05) {
          issues.push({
            code: 'inverted-face',
            message: `Bounded face ${face.id} ("${face.label}") has non-positive area ${area.toFixed(3)}`
          })
        }
      } else {
        // Inner hole cycle must be CW (negative area) and lie inside outer cycle.
        if (area >= -0.05) {
          issues.push({
            code: 'inverted-face',
            message: `Inner hole cycle ${cIdx} on face ${face.id} has non-negative area ${area.toFixed(3)}`
          })
        } else {
          const outerPts = face.cycles[0].map((hid) => graph.vertices[graph.halfEdges[hid].origin].position)
          if (!pointInOrOnPolygon(pts[0], outerPts)) {
            issues.push({
              code: 'hole-outside-parent',
              message: `Inner hole cycle ${cIdx} lies outside parent face ${face.id}`
            })
          }
        }
      }
    }
  }

  return issues
}

/** Return `true` when any non-adjacent pair of edges in `graph` intersects. */
export function hasSelfIntersection(graph: PlanarGraph, minClearance = 1e-6): boolean {
  return checkEmbeddingValidity(graph, minClearance, 1e-4).some((i) => i.code === 'self-intersection')
}

// ---------------------------------------------------------------------------
// Curved-Edge Option (Quadratic Bézier Arcs with Non-Intersection Damping)
// ---------------------------------------------------------------------------

/** Evaluate a quadratic Bézier curve `(1-t)^2 P0 + 2(1-t)t P1 + t^2 P2`. */
function evalQuadBezier(p0: Vec2, p1: Vec2, p2: Vec2, t: number): Vec2 {
  const u = 1 - t
  return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]
}

/** Sample a quadratic Bézier curve into `segments + 1` points inclusive of endpoints. */
function sampleQuadBezier(start: Vec2, control: Vec2, end: Vec2, segments: number): Vec2[] {
  const n = Math.max(1, Math.round(segments))
  const pts: Vec2[] = [start]
  for (let i = 1; i < n; i++) {
    pts.push(evalQuadBezier(start, control, end, i / n))
  }
  pts.push(end)
  return pts
}

/**
 * Bend selected straight edges of an embedded planar graph into smooth quadratic Bézier curves
 * (Merrell [21:29]) while verifying that curved polylines never intersect neighboring edges.
 */
export function buildCurvedEdges(
  graph: PlanarGraph,
  options: CurvedEdgeOptions,
  rng?: SeededRng,
  minClearance = 0.25
): Map<number, CurvedEdgeGeometry> {
  const result = new Map<number, CurvedEdgeGeometry>()
  const edgeEntries: {
    heId: number
    u: number
    v: number
    start: Vec2
    end: Vec2
    shouldBend: boolean
    outNormal: Vec2
    length: number
  }[] = []

  for (const he of graph.halfEdges) {
    if (he.id > he.twin) continue
    const tw = graph.halfEdges[he.twin]
    const start = graph.vertices[he.origin].position
    const end = graph.vertices[tw.origin].position
    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const length = Math.hypot(dx, dy)
    const isExt = he.leftFace === EXTERIOR_FACE_LABEL || he.rightFace === EXTERIOR_FACE_LABEL
    // Outward normal points toward EXTERIOR_FACE_LABEL if exterior edge, else right normal.
    const leftNorm: Vec2 = length > 1e-8 ? [-dy / length, dx / length] : [0, 1]
    const outNormal: Vec2 = he.leftFace === EXTERIOR_FACE_LABEL ? leftNorm : ([-leftNorm[0], -leftNorm[1]] as Vec2)
    const shouldBend = options.mode === 'all' || (options.mode === 'exterior' && isExt)

    edgeEntries.push({
      heId: he.id,
      u: he.origin,
      v: tw.origin,
      start,
      end,
      shouldBend,
      outNormal,
      length
    })
  }

  // Build straight entries first as baseline reference for intersection testing.
  const currentPolylines: Vec2[][] = edgeEntries.map((e) => [e.start, e.end])
  const baseCurvature = Math.max(0, Math.min(0.4, options.curvature))
  const segs = Math.max(2, Math.round(options.segments))

  for (let i = 0; i < edgeEntries.length; i++) {
    const e = edgeEntries[i]
    const mid: Vec2 = [(e.start[0] + e.end[0]) * 0.5, (e.start[1] + e.end[1]) * 0.5]

    if (!e.shouldBend || baseCurvature <= 1e-5 || e.length <= 1e-5) {
      result.set(e.heId, {
        halfEdgeId: e.heId,
        start: e.start,
        control: mid,
        end: e.end,
        bulge: 0,
        points: [e.start, e.end]
      })
      continue
    }

    const bias = options.directionBias ?? 1
    const sign = bias > 0 ? 1 : bias < 0 ? -1 : rng && rng.next() < 0.5 ? -1 : 1
    let bulge = sign * baseCurvature * e.length
    let acceptedControl: Vec2 = mid
    let acceptedPts: Vec2[] = [e.start, e.end]
    let acceptedBulge = 0

    // Try desired curvature, damping by 0.5× if any curved subsegment gets too close to another edge.
    for (let damp = 0; damp < 5; damp++) {
      const ctrl: Vec2 = [mid[0] + e.outNormal[0] * bulge, mid[1] + e.outNormal[1] * bulge]
      const pts = sampleQuadBezier(e.start, ctrl, e.end, segs)

      let collision = false
      for (let j = 0; j < edgeEntries.length && !collision; j++) {
        if (i === j) continue
        const other = edgeEntries[j]
        const shareEndpoint = e.u === other.u || e.u === other.v || e.v === other.u || e.v === other.v
        const otherPts = currentPolylines[j]

        for (let a = 0; a < pts.length - 1 && !collision; a++) {
          for (let b = 0; b < otherPts.length - 1; b++) {
            // Skip subsegments that meet at a shared vertex.
            if (shareEndpoint) {
              const pA0 = pts[a]
              const pA1 = pts[a + 1]
              const pB0 = otherPts[b]
              const pB1 = otherPts[b + 1]
              if (
                dist2D(pA0, pB0) < 1e-5 ||
                dist2D(pA0, pB1) < 1e-5 ||
                dist2D(pA1, pB0) < 1e-5 ||
                dist2D(pA1, pB1) < 1e-5
              ) {
                continue
              }
            }
            const d = segmentToSegmentDistance(pts[a], pts[a + 1], otherPts[b], otherPts[b + 1])
            if (d < minClearance) {
              collision = true
              break
            }
          }
        }
      }

      if (!collision) {
        acceptedControl = ctrl
        acceptedPts = pts
        acceptedBulge = bulge
        break
      }
      bulge *= 0.5
    }

    currentPolylines[i] = acceptedPts
    result.set(e.heId, {
      halfEdgeId: e.heId,
      start: e.start,
      control: acceptedControl,
      end: e.end,
      bulge: acceptedBulge,
      points: acceptedPts
    })
  }

  return result
}

// ---------------------------------------------------------------------------
// Continuous Null-Space Solver + Rejection Sampling + Parallel Morphs
// ---------------------------------------------------------------------------

/** Compute feasible scalar step interval `[tMin, tMax]` keeping `base + t * dir ∈ [minLen, maxLen]^E`. */
function feasibleRayInterval(
  base: Float64Array,
  dir: Float64Array,
  minLen: number,
  maxLen: number
): readonly [number, number] {
  let tMin = -Infinity
  let tMax = Infinity
  for (let i = 0; i < base.length; i++) {
    const d = dir[i]
    if (Math.abs(d) <= 1e-12) continue
    const lo = (minLen - base[i]) / d
    const hi = (maxLen - base[i]) / d
    const a = Math.min(lo, hi)
    const b = Math.max(lo, hi)
    if (a > tMin) tMin = a
    if (b < tMax) tMax = b
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMin > tMax) return [0, 0]
  return [tMin, tMax]
}

/** Options for {@link solveContinuousPositions}. */
export interface ContinuousSolveOptions {
  /** Minimum edge length in metres. */
  readonly minEdgeLength: number
  /** Maximum edge length in metres. */
  readonly maxEdgeLength: number
  /** Continuous sampling amplitude inside the null space (`0..1`). */
  readonly lengthVariation: number
  /** Deterministic morph scalar along the primary null-space mode (`-1..1`). */
  readonly parallelMorph: number
  /** Minimum clearance in metres between non-adjacent edges. */
  readonly minClearance: number
  /** Maximum rejection-sampling trials before declaring the topology unembeddable. */
  readonly maxGeometrySamples: number
  /** Curved-edge configuration. */
  readonly curvedEdges: CurvedEdgeOptions
}

/**
 * Solve continuous vertex coordinates in the null space `ker(A)` of the edge-direction constraints
 * using seeded hit-and-run sampling and rejection sampling for self-intersections.
 * Returns `null` if no valid non-self-intersecting embedding is found within `maxGeometrySamples`.
 */
export function solveContinuousPositions(
  graph: PlanarGraph,
  rng: SeededRng,
  options: ContinuousSolveOptions
): EmbeddedPlanarGraph | null {
  const nullSpace = computeGraphNullSpace(graph, options.minEdgeLength, options.maxEdgeLength)
  if (!nullSpace) return null

  const E = nullSpace.edgeCount
  const k = nullSpace.dimension
  const variation = Math.max(0, Math.min(1, options.lengthVariation))
  const morphScalar = Math.max(-1, Math.min(1, options.parallelMorph))
  const maxSamples = Math.max(1, options.maxGeometrySamples)

  for (let trial = 0; trial < maxSamples; trial++) {
    const lengths = Float64Array.from(nullSpace.baseLengths)
    const coeffs = new Float64Array(k)

    // Sample continuous variation inside ker(A) on all trials except the final safe-center fallback.
    const useRandomSample = variation > 0 && k > 0 && (maxSamples === 1 || trial < maxSamples - 1)
    if (useRandomSample) {
      // Hit-and-run step in the null space: pick a random unit direction in ℝ^k.
      const dir = new Float64Array(E)
      const rawWeights = new Float64Array(k)
      let norm2 = 0
      for (let j = 0; j < k; j++) {
        const w = rng.next() * 2 - 1
        rawWeights[j] = w
        norm2 += w * w
      }
      if (norm2 > 1e-12) {
        const inv = 1 / Math.sqrt(norm2)
        for (let j = 0; j < k; j++) {
          const w = rawWeights[j] * inv
          rawWeights[j] = w
          const b = nullSpace.basis[j]
          for (let i = 0; i < E; i++) dir[i] += w * b[i]
        }
        const [tMin, tMax] = feasibleRayInterval(lengths, dir, options.minEdgeLength, options.maxEdgeLength)
        const lo = tMin * variation
        const hi = tMax * variation
        const t = lo + rng.next() * (hi - lo)
        for (let i = 0; i < E; i++) lengths[i] += t * dir[i]
        for (let j = 0; j < k; j++) coeffs[j] += t * rawWeights[j]
      }
    }

    // Apply optional deterministic parallel morph along the primary null-space mode(s).
    if (Math.abs(morphScalar) > 1e-6 && k > 0) {
      const modeIdx = Math.min(k - 1, k > 1 ? 1 : 0)
      const modeVec = nullSpace.basis[modeIdx]
      const [tMin, tMax] = feasibleRayInterval(lengths, modeVec, options.minEdgeLength, options.maxEdgeLength)
      const t = morphScalar >= 0 ? morphScalar * tMax * 0.8 : -morphScalar * tMin * 0.8
      for (let i = 0; i < E; i++) lengths[i] += t * modeVec[i]
      coeffs[modeIdx] += t
    }

    const { positions, bounds } = integrateVertexPositions(graph, nullSpace.edges, lengths)
    const embeddedGraph: PlanarGraph = {
      ...graph,
      vertices: graph.vertices.map((v, idx) => ({ ...v, position: positions[idx] }))
    }

    const issues = checkEmbeddingValidity(embeddedGraph, options.minClearance, options.minEdgeLength * 0.95)
    if (issues.length === 0) {
      const edgeCurves = buildCurvedEdges(
        embeddedGraph,
        options.curvedEdges,
        rng,
        Math.max(0.2, options.minClearance * 0.35)
      )
      return {
        graph: embeddedGraph,
        nullSpace,
        edgeLengths: lengths,
        morphCoefficients: coeffs,
        edgeCurves,
        geometrySamples: trial + 1,
        bounds2D: bounds
      }
    }
  }

  return null
}

/**
 * Perform a continuous **parallel morph** (sliding parallel edge groups along the null-space basis
 * without changing topology or edge angles; Merrell [20:53]).
 * Returns a new {@link EmbeddedPlanarGraph} if the morphed coordinates remain intersection-free,
 * or `null` if the requested morph causes a self-intersection or violates `[minLen, maxLen]`.
 */
export function applyParallelMorph(
  embedded: EmbeddedPlanarGraph,
  modeWeights: readonly number[],
  options: {
    readonly minEdgeLength?: number
    readonly maxEdgeLength?: number
    readonly minClearance?: number
    readonly curvedEdges?: CurvedEdgeOptions
  } = {}
): EmbeddedPlanarGraph | null {
  const { nullSpace } = embedded
  const E = nullSpace.edgeCount
  const k = nullSpace.dimension
  const minLen = options.minEdgeLength ?? 1.5
  const maxLen = options.maxEdgeLength ?? 24.0
  const minClearance = options.minClearance ?? 0.5

  const dir = new Float64Array(E)
  const coeffs = Float64Array.from(embedded.morphCoefficients)
  const usedCount = Math.min(k, modeWeights.length)
  for (let j = 0; j < usedCount; j++) {
    const w = modeWeights[j]
    const b = nullSpace.basis[j]
    for (let i = 0; i < E; i++) dir[i] += w * b[i]
  }

  const [tMin, tMax] = feasibleRayInterval(nullSpace.baseLengths, dir, minLen, maxLen)
  // Clamp requested step cleanly within feasible interval `[tMin, tMax]`.
  const scale = tMax >= 1 && tMin <= 1 ? 1 : tMax > 0 ? Math.min(1, tMax * 0.95) : 0
  const nextLengths = Float64Array.from(nullSpace.baseLengths)
  for (let i = 0; i < E; i++) nextLengths[i] += scale * dir[i]
  for (let j = 0; j < usedCount; j++) coeffs[j] = scale * modeWeights[j]

  const { positions, bounds } = integrateVertexPositions(embedded.graph, nullSpace.edges, nextLengths)
  const nextGraph: PlanarGraph = {
    ...embedded.graph,
    vertices: embedded.graph.vertices.map((v, idx) => ({ ...v, position: positions[idx] }))
  }

  if (checkEmbeddingValidity(nextGraph, minClearance, minLen * 0.95).length > 0) {
    return null
  }

  const curveOpts: CurvedEdgeOptions = options.curvedEdges ?? { mode: 'none', curvature: 0, segments: 6 }
  const edgeCurves = buildCurvedEdges(nextGraph, curveOpts, undefined, Math.max(0.2, minClearance * 0.35))

  return {
    graph: nextGraph,
    nullSpace,
    edgeLengths: nextLengths,
    morphCoefficients: coeffs,
    edgeCurves,
    geometrySamples: 1,
    bounds2D: bounds
  }
}
