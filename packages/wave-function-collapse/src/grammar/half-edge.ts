/**
 * Planar half-edge (DCEL) construction, half-edge primitive extraction, boundary string algebra,
 * branch/loop gluing, and closed-loop turning-angle validation for Merrell's 2D graph grammars.
 *
 * Pure TypeScript (zero three.js imports).
 */
import type { Vec3 } from '../core/base.ts'
import {
  ANGLE_UNITS_PER_DEG,
  EXTERIOR_FACE_LABEL,
  FULL_CIRCLE_UNITS,
  HALF_CIRCLE_UNITS,
  type BoundaryArc,
  type BoundaryCycle,
  type FaceStyleSpec,
  type GraphSubgraph,
  type GraphValidationIssue,
  type HalfEdgeStub,
  type PlanarFace,
  type PlanarGraph,
  type PlanarHalfEdge,
  type PlanarPolygonInput,
  type PlanarVertex,
  type SubgraphClosedCycle,
  type SubgraphInternalEdge,
  type SubgraphSlot,
  type SubgraphVertex,
  type Vec2,
  type VertexPrimitive
} from './types.ts'

/** Normalize quantized angle units into `[0, FULL_CIRCLE_UNITS)`. */
export function normalizeAngleUnits(units: number): number {
  const m = Math.round(units) % FULL_CIRCLE_UNITS
  return m < 0 ? m + FULL_CIRCLE_UNITS : m
}

/** Return the exact opposite quantized direction `(units + 180°) mod 360°`. */
export function oppositeAngleUnits(units: number): number {
  return normalizeAngleUnits(units + HALF_CIRCLE_UNITS)
}

/** Convert radians to quantized angle units in `[0, FULL_CIRCLE_UNITS)`. */
export function radToAngleUnits(rad: number): number {
  const deg = (rad * 180) / Math.PI
  return normalizeAngleUnits(Math.round(deg * ANGLE_UNITS_PER_DEG))
}

/** Convert quantized angle units to radians in `[0, 2π)`. */
export function angleUnitsToRad(units: number): number {
  return ((normalizeAngleUnits(units) / ANGLE_UNITS_PER_DEG) * Math.PI) / 180
}

/**
 * Compute positive CCW angular span from `fromAngle` to `toAngle` in `(0, FULL_CIRCLE_UNITS]`.
 * Equal angles return `FULL_CIRCLE_UNITS` (360°).
 */
export function ccwSectorUnits(fromAngle: number, toAngle: number): number {
  const diff = normalizeAngleUnits(toAngle - fromAngle)
  return diff === 0 ? FULL_CIRCLE_UNITS : diff
}

/**
 * Compute signed turning angle in quantized units at a vertex corner when entering along the
 * incoming half-edge opposite `inOutgoingAngle` and leaving along `outOutgoingAngle`
 * (keeping the sector from `outOutgoingAngle` CCW to `inOutgoingAngle` on the left).
 *
 * Formula: `τ = 180° - α`, where `α = ccwSectorUnits(outOutgoingAngle, inOutgoingAngle) ∈ (0, 360°]`.
 * - 90° interior corner => `α = 90°`, `τ = +90°` (`+9000`)
 * - 270° reflex corner => `α = 270°`, `τ = -90°` (`-9000`)
 * - 180° straight vertex => `α = 180°`, `τ = 0°` (`0`)
 * - 120° hexagon corner => `α = 120°`, `τ = +60°` (`+6000`)
 */
export function cornerTurningUnits(outOutgoingAngle: number, inOutgoingAngle: number): number {
  const alpha = ccwSectorUnits(outOutgoingAngle, inOutgoingAngle)
  return HALF_CIRCLE_UNITS - alpha
}

/** Compute signed area of a 2D polygon (`> 0` for CCW, `< 0` for CW). */
export function signedPolygonArea(points: readonly Vec2[]): number {
  let area2 = 0
  const n = points.length
  for (let i = 0; i < n; i++) {
    const [x0, y0] = points[i]
    const [x1, y1] = points[(i + 1) % n]
    area2 += x0 * y1 - x1 * y0
  }
  return area2 * 0.5
}

/** Compute Euclidean distance between two 2D points. */
export function dist2D(a: Vec2, b: Vec2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1])
}

/**
 * Test whether two open half-edge stubs are complementary and can be glued together.
 * Requires opposite direction, swapped left/right face labels, and matching edge tag.
 */
export function areStubsComplementary(a: HalfEdgeStub, b: HalfEdgeStub): boolean {
  return (
    oppositeAngleUnits(a.angleUnits) === normalizeAngleUnits(b.angleUnits) &&
    a.leftFace === b.rightFace &&
    a.rightFace === b.leftFace &&
    a.edgeTag === b.edgeTag
  )
}

/** Point-on-open-segment test returning parameter `t ∈ (eps, 1 - eps)` if `p` lies strictly on segment `a -> b`. */
function pointOnOpenSegmentT(p: Vec2, a: Vec2, b: Vec2, eps: number): number | null {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  if (len2 < eps * eps) return null
  const px = p[0] - a[0]
  const py = p[1] - a[1]
  const cross = Math.abs(px * dy - py * dx)
  const len = Math.sqrt(len2)
  if (cross / len > eps) return null
  const t = (px * dx + py * dy) / len2
  if (t <= eps / len || t >= 1 - eps / len) return null
  return t
}

/**
 * Build a complete, verified 2D planar half-edge graph (DCEL) from a list of labeled 2D face polygons.
 *
 * Automatically:
 * - normalizes polygon winding to CCW,
 * - merges coincident vertices within `snapTolerance`,
 * - splits polygon edges at any T-junction vertices introduced by adjacent polygons,
 * - creates exterior boundary twin half-edges labeled {@link EXTERIOR_FACE_LABEL},
 * - wires `twin`, `next`, `prev`, `outgoing` (CCW sorted), `turningUnits`, and `faces`.
 */
export function createExampleFromPolygons(
  polygons: readonly PlanarPolygonInput[],
  faceStyles?: Readonly<Record<string, FaceStyleSpec>>,
  snapTolerance = 1e-4
): PlanarGraph {
  if (polygons.length === 0) {
    throw new Error('createExampleFromPolygons requires at least one polygon')
  }

  // 1. Collect unique snapped vertices across all polygons.
  const vertexCoords: Vec2[] = []
  const getOrAddVertex = (p: Vec2): number => {
    for (let i = 0; i < vertexCoords.length; i++) {
      if (Math.hypot(vertexCoords[i][0] - p[0], vertexCoords[i][1] - p[1]) <= snapTolerance) {
        return i
      }
    }
    const id = vertexCoords.length
    vertexCoords.push([p[0], p[1]])
    return id
  }

  const normalizedPolys: {
    label: string
    verts: number[]
    edgeTags: string[]
  }[] = []

  for (const poly of polygons) {
    if (poly.vertices.length < 3) {
      throw new Error(`Polygon "${poly.label}" must have at least 3 vertices`)
    }
    const isCCW = signedPolygonArea(poly.vertices) >= 0
    const rawPts = isCCW ? [...poly.vertices] : [...poly.vertices].reverse()
    const rawTags = poly.edgeTags
      ? isCCW
        ? [...poly.edgeTags]
        : [...poly.edgeTags].reverse()
      : rawPts.map(() => 'default')
    const verts: number[] = []
    const tags: string[] = []
    for (let i = 0; i < rawPts.length; i++) {
      const vid = getOrAddVertex(rawPts[i])
      if (verts.length === 0 || verts[verts.length - 1] !== vid) {
        verts.push(vid)
        tags.push(rawTags[i] ?? 'default')
      }
    }
    if (verts.length >= 2 && verts[0] === verts[verts.length - 1]) {
      verts.pop()
      tags.pop()
    }
    if (verts.length < 3) {
      throw new Error(`Polygon "${poly.label}" degenerated to < 3 distinct vertices`)
    }
    normalizedPolys.push({ label: poly.label, verts, edgeTags: tags })
  }

  // 2. Split any polygon edge that passes through another polygon's vertex (T-junction handling).
  const splitPolys = normalizedPolys.map((poly) => {
    const nextVerts: number[] = []
    const nextTags: string[] = []
    const n = poly.verts.length
    for (let i = 0; i < n; i++) {
      const u = poly.verts[i]
      const v = poly.verts[(i + 1) % n]
      const tag = poly.edgeTags[i] ?? 'default'
      const a = vertexCoords[u]
      const b = vertexCoords[v]
      const splits: { vid: number; t: number }[] = []
      for (let vid = 0; vid < vertexCoords.length; vid++) {
        if (vid === u || vid === v) continue
        const t = pointOnOpenSegmentT(vertexCoords[vid], a, b, snapTolerance)
        if (t !== null) splits.push({ vid, t })
      }
      splits.sort((s1, s2) => s1.t - s2.t)
      nextVerts.push(u)
      nextTags.push(tag)
      for (const s of splits) {
        nextVerts.push(s.vid)
        nextTags.push(tag)
      }
    }
    return { label: poly.label, verts: nextVerts, edgeTags: nextTags }
  })

  // 3. Build directed edge map `(u, v) -> { leftFace, edgeTag }`.
  interface RawEdge {
    u: number
    v: number
    leftFace: string
    edgeTag: string
  }
  const edgeKey = (u: number, v: number): string => `${u}:${v}`
  const directedMap = new Map<string, RawEdge>()
  for (const poly of splitPolys) {
    const n = poly.verts.length
    for (let i = 0; i < n; i++) {
      const u = poly.verts[i]
      const v = poly.verts[(i + 1) % n]
      const key = edgeKey(u, v)
      if (directedMap.has(key)) {
        throw new Error(`Overlapping same-direction edge ${u}->${v} in polygon "${poly.label}"`)
      }
      directedMap.set(key, { u, v, leftFace: poly.label, edgeTag: poly.edgeTags[i] ?? 'default' })
    }
  }

  // Create exterior twin half-edges wherever `(v, u)` is missing.
  const allRaw: RawEdge[] = [...directedMap.values()]
  for (const e of [...allRaw]) {
    const revKey = edgeKey(e.v, e.u)
    if (!directedMap.has(revKey)) {
      const extEdge: RawEdge = {
        u: e.v,
        v: e.u,
        leftFace: EXTERIOR_FACE_LABEL,
        edgeTag: e.edgeTag
      }
      directedMap.set(revKey, extEdge)
      allRaw.push(extEdge)
    }
  }

  // Assign stable IDs to directed half-edges.
  const idByKey = new Map<string, number>()
  for (let i = 0; i < allRaw.length; i++) {
    idByKey.set(edgeKey(allRaw[i].u, allRaw[i].v), i)
  }

  // Group outgoing half-edges by vertex and sort strictly CCW by direction angle.
  const outgoingByVertex: number[][] = vertexCoords.map(() => [])
  const angleUnitsArr = new Int32Array(allRaw.length)
  const nominalLengths = new Float64Array(allRaw.length)
  for (let i = 0; i < allRaw.length; i++) {
    const e = allRaw[i]
    const a = vertexCoords[e.u]
    const b = vertexCoords[e.v]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy)
    angleUnitsArr[i] = radToAngleUnits(Math.atan2(dy, dx))
    nominalLengths[i] = len
    outgoingByVertex[e.u].push(i)
  }

  for (let vid = 0; vid < outgoingByVertex.length; vid++) {
    outgoingByVertex[vid].sort((a, b) => angleUnitsArr[a] - angleUnitsArr[b])
  }

  // Wire `twin`, `next`, `prev`, and `turningUnits`.
  const twinArr = new Int32Array(allRaw.length)
  const nextArr = new Int32Array(allRaw.length).fill(-1)
  const prevArr = new Int32Array(allRaw.length).fill(-1)
  const turnArr = new Int32Array(allRaw.length)

  for (let i = 0; i < allRaw.length; i++) {
    const e = allRaw[i]
    const tw = idByKey.get(edgeKey(e.v, e.u))
    if (tw === undefined) throw new Error(`Missing twin for half-edge ${e.u}->${e.v}`)
    twinArr[i] = tw
  }

  // For each half-edge `h = (u -> v)`, its `next` around `h.leftFace` leaves `v` at the
  // CW-previous outgoing half-edge from `twin(h)` around `v`.
  for (let h = 0; h < allRaw.length; h++) {
    const v = allRaw[h].v
    const tw = twinArr[h]
    const outs = outgoingByVertex[v]
    const twIdx = outs.indexOf(tw)
    if (twIdx < 0) throw new Error(`Internal DCEL error: twin ${tw} not in outgoing of vertex ${v}`)
    const nextH = outs[(twIdx - 1 + outs.length) % outs.length]
    nextArr[h] = nextH
    prevArr[nextH] = h
    turnArr[nextH] = cornerTurningUnits(angleUnitsArr[nextH], angleUnitsArr[tw])
  }

  // Extract face cycles.
  const visited = new Uint8Array(allRaw.length)
  const faceIdByHalfEdge = new Int32Array(allRaw.length).fill(-1)
  const cycleList: { label: string; edges: number[]; turnSum: number; area: number }[] = []

  for (let h = 0; h < allRaw.length; h++) {
    if (visited[h]) continue
    const cycle: number[] = []
    let cur = h
    let turnSum = 0
    while (!visited[cur]) {
      visited[cur] = 1
      cycle.push(cur)
      turnSum += turnArr[cur]
      cur = nextArr[cur]
    }
    const pts = cycle.map((id) => vertexCoords[allRaw[id].u])
    cycleList.push({
      label: allRaw[h].leftFace,
      edges: cycle,
      turnSum,
      area: signedPolygonArea(pts)
    })
  }

  // Group cycles into PlanarFace entries:
  // - All EXTERIOR cycles go into one exterior face.
  // - Positive-area bounded cycles become bounded faces; negative-area non-exterior cycles
  //   (courtyard holes inside a room) attach as inner hole cycles to their enclosing face.
  const faces: PlanarFace[] = []
  const boundedFaces: {
    id: number
    label: string
    outerPts: Vec2[]
    cycles: number[][]
  }[] = []
  const holeCycles: typeof cycleList = []
  const extCycles: number[][] = []

  for (const cyc of cycleList) {
    if (cyc.label === EXTERIOR_FACE_LABEL) {
      extCycles.push(cyc.edges)
    } else if (cyc.turnSum > 0) {
      const fid = boundedFaces.length
      boundedFaces.push({
        id: fid,
        label: cyc.label,
        outerPts: cyc.edges.map((id) => vertexCoords[allRaw[id].u]),
        cycles: [cyc.edges]
      })
    } else {
      holeCycles.push(cyc)
    }
  }

  for (const hole of holeCycles) {
    const samplePt = vertexCoords[allRaw[hole.edges[0]].u]
    let parent = boundedFaces.find((bf) => bf.label === hole.label && pointInOrOnPolygon(samplePt, bf.outerPts))
    if (!parent) parent = boundedFaces.find((bf) => bf.label === hole.label)
    if (parent) {
      parent.cycles.push(hole.edges)
    } else {
      const fid = boundedFaces.length
      boundedFaces.push({
        id: fid,
        label: hole.label,
        outerPts: hole.edges.map((id) => vertexCoords[allRaw[id].u]),
        cycles: [hole.edges]
      })
    }
  }

  for (const bf of boundedFaces) {
    for (const cyc of bf.cycles) {
      for (const hid of cyc) faceIdByHalfEdge[hid] = bf.id
    }
    faces.push({
      id: bf.id,
      label: bf.label,
      isExterior: false,
      cycles: bf.cycles
    })
  }

  const extFaceId = faces.length
  if (extCycles.length > 0) {
    for (const cyc of extCycles) {
      for (const hid of cyc) faceIdByHalfEdge[hid] = extFaceId
    }
    faces.push({
      id: extFaceId,
      label: EXTERIOR_FACE_LABEL,
      isExterior: true,
      cycles: extCycles
    })
  }

  const vertices: PlanarVertex[] = vertexCoords.map((pos, id) => ({
    id,
    position: pos,
    outgoing: outgoingByVertex[id]
  }))

  const halfEdges: PlanarHalfEdge[] = allRaw.map((e, id) => {
    const tw = twinArr[id]
    return {
      id,
      origin: e.u,
      twin: tw,
      next: nextArr[id],
      prev: prevArr[id],
      face: faceIdByHalfEdge[id],
      leftFace: e.leftFace,
      rightFace: allRaw[tw].leftFace,
      angleUnits: angleUnitsArr[id],
      angleRad: angleUnitsToRad(angleUnitsArr[id]),
      turningUnits: turnArr[id],
      nominalLength: nominalLengths[id],
      edgeTag: e.edgeTag
    }
  })

  return { vertices, halfEdges, faces, faceStyles }
}

/**
 * Build a 2D planar example graph by projecting a 3D mesh's vertices onto the XZ horizontal plane
 * (`(x, y, z) -> (x, -z)` so CCW in 2D matches standard +Y-up top-down orientation).
 */
export function createExampleFromMesh(
  vertices3D: readonly Vec3[],
  faceVertexIndices: readonly (readonly number[])[],
  faceLabels: readonly string[],
  faceStyles?: Readonly<Record<string, FaceStyleSpec>>,
  snapTolerance = 1e-4
): PlanarGraph {
  const polygons: PlanarPolygonInput[] = faceVertexIndices.map((indices, i) => ({
    label: faceLabels[i] ?? 'main',
    vertices: indices.map((idx) => {
      const [x, , z] = vertices3D[idx]
      return [x, -z] as Vec2
    })
  }))
  return createExampleFromPolygons(polygons, faceStyles, snapTolerance)
}

/** Simple ray-casting point-in-polygon check (inclusive of boundary within epsilon). */
export function pointInOrOnPolygon(pt: Vec2, poly: readonly Vec2[], eps = 1e-6): boolean {
  const [px, py] = pt
  const n = poly.length
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    // Check if on segment.
    const dx = xi - xj
    const dy = yi - yj
    const len2 = dx * dx + dy * dy
    if (len2 > 0) {
      const t = Math.max(0, Math.min(1, ((px - xj) * dx + (py - yj) * dy) / len2))
      const cx = xj + t * dx
      const cy = yj + t * dy
      if (Math.hypot(px - cx, py - cy) <= eps) return true
    }
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * Strictly validate all topological and turning-angle invariants of a closed 2D planar graph.
 * Returns an empty array when the graph is completely closed and valid.
 */
export function validatePlanarGraph(graph: PlanarGraph): GraphValidationIssue[] {
  const issues: GraphValidationIssue[] = []
  const heCount = graph.halfEdges.length
  const vCount = graph.vertices.length

  if (vCount === 0 || heCount === 0) {
    issues.push({ code: 'broken-cycle', message: 'Planar graph has no vertices or half-edges' })
    return issues
  }

  for (const v of graph.vertices) {
    if (v.outgoing.length < 2) {
      issues.push({
        code: 'dangling-vertex',
        message: `Vertex ${v.id} has degree ${v.outgoing.length} (< 2)`
      })
    }
    for (let i = 1; i < v.outgoing.length; i++) {
      const a = graph.halfEdges[v.outgoing[i - 1]]?.angleUnits ?? -1
      const b = graph.halfEdges[v.outgoing[i]]?.angleUnits ?? -1
      if (b <= a) {
        issues.push({
          code: 'angle-mismatch',
          message: `Vertex ${v.id} outgoing edges not strictly CCW sorted (${a} vs ${b})`
        })
      }
    }
  }

  for (const he of graph.halfEdges) {
    if (he.twin < 0 || he.twin >= heCount) {
      issues.push({ code: 'missing-twin', message: `Half-edge ${he.id} has invalid twin ${he.twin}` })
      continue
    }
    const tw = graph.halfEdges[he.twin]
    if (tw.twin !== he.id) {
      issues.push({ code: 'asymmetric-twin', message: `Half-edge ${he.id} twin ${tw.id} does not point back` })
    }
    if (oppositeAngleUnits(he.angleUnits) !== normalizeAngleUnits(tw.angleUnits)) {
      issues.push({
        code: 'angle-mismatch',
        message: `Half-edge ${he.id} (${he.angleUnits}) and twin ${tw.id} (${tw.angleUnits}) are not opposite`
      })
    }
    if (he.leftFace !== tw.rightFace || he.rightFace !== tw.leftFace) {
      issues.push({
        code: 'label-mismatch',
        message: `Half-edge ${he.id} (${he.leftFace}/${he.rightFace}) mismatches twin ${tw.id} (${tw.leftFace}/${tw.rightFace})`
      })
    }
    if (he.next < 0 || he.next >= heCount || graph.halfEdges[he.next].prev !== he.id) {
      issues.push({ code: 'broken-cycle', message: `Half-edge ${he.id} has broken next/prev link` })
    }
  }

  // Verify every half-edge lies on a closed cycle with uniform face label and exact ±360° turning sum.
  const visited = new Uint8Array(heCount)
  for (let h = 0; h < heCount; h++) {
    if (visited[h]) continue
    let cur = h
    let steps = 0
    let turnSum = 0
    const faceLabel = graph.halfEdges[h].leftFace
    while (!visited[cur]) {
      visited[cur] = 1
      const edge = graph.halfEdges[cur]
      if (edge.leftFace !== faceLabel) {
        issues.push({
          code: 'label-mismatch',
          message: `Face cycle starting at ${h} mixed labels "${faceLabel}" and "${edge.leftFace}"`
        })
      }
      turnSum += edge.turningUnits
      cur = edge.next
      steps++
      if (steps > heCount + 1) {
        issues.push({ code: 'broken-cycle', message: `Cycle starting at ${h} did not close` })
        break
      }
    }
    if (cur !== h) {
      issues.push({ code: 'broken-cycle', message: `Cycle starting at ${h} closed at ${cur} instead of ${h}` })
    }
    if (steps < 3) {
      issues.push({ code: 'broken-cycle', message: `Face cycle starting at ${h} has only ${steps} edges (< 3)` })
    }
    if (Math.abs(turnSum) !== FULL_CIRCLE_UNITS) {
      issues.push({
        code: 'invalid-turning-sum',
        message: `Face cycle (${faceLabel}, start ${h}) has turning sum ${turnSum / ANGLE_UNITS_PER_DEG}° (expected ±360°)`
      })
    } else if (faceLabel === EXTERIOR_FACE_LABEL && turnSum !== -FULL_CIRCLE_UNITS) {
      issues.push({
        code: 'invalid-turning-sum',
        message: `Exterior face cycle starting at ${h} has turning sum +360° (expected -360°)`
      })
    }
  }

  return issues
}

// ---------------------------------------------------------------------------
// Half-Edge Primitive Extraction & Rotational Symmetry
// ---------------------------------------------------------------------------

/** Compute GCD of two positive integers. */
function gcdInt(a: number, b: number): number {
  let x = Math.abs(Math.round(a))
  let y = Math.abs(Math.round(b))
  while (y !== 0) {
    const t = x % y
    x = y
    y = t
  }
  return x
}

/** Infer the rotational symmetry fold (`1`, `2`, `4`, `6`, `8`, or `12`) from a set of example graphs. */
export function inferRotationSymmetry(graphs: readonly PlanarGraph[]): number {
  let stepGcd = FULL_CIRCLE_UNITS
  for (const g of graphs) {
    for (const he of g.halfEdges) {
      if (he.angleUnits > 0) stepGcd = gcdInt(stepGcd, he.angleUnits)
      if (he.turningUnits !== 0) stepGcd = gcdInt(stepGcd, Math.abs(he.turningUnits))
    }
  }
  if (stepGcd <= 0) return 4
  const fold = Math.round(FULL_CIRCLE_UNITS / stepGcd)
  if (fold === 12) return 12
  if (fold === 8) return 8
  if (fold === 6) return 6
  if (fold === 4) return 4
  if (fold === 2) return 2
  if (fold % 8 === 0) return 8
  if (fold % 6 === 0) return 6
  if (fold % 4 === 0) return 4
  return 1
}

/** Serialize a vertex primitive's stubs into a canonical deterministic key. */
function primitiveSignature(stubs: readonly HalfEdgeStub[]): string {
  return stubs.map((s) => `${s.angleUnits}:${s.leftFace}:${s.rightFace}:${s.edgeTag}`).join('|')
}

/**
 * Slice one or more example planar graphs along their edges into vertex-centered half-edge
 * primitives (Merrell [12:03, 15:25]), optionally expanding under `rotationSymmetry`.
 */
export function extractVertexPrimitives(
  graphs: readonly PlanarGraph[],
  rotationSymmetry: number | 'auto' = 'auto'
): { readonly primitives: readonly VertexPrimitive[]; readonly rotationSymmetry: number } {
  const fold = rotationSymmetry === 'auto' ? inferRotationSymmetry(graphs) : Math.max(1, Math.round(rotationSymmetry))
  const stepUnits = Math.round(FULL_CIRCLE_UNITS / fold)
  const bySig = new Map<
    string,
    {
      stubs: HalfEdgeStub[]
      sectorTurningUnits: number[]
      weight: number
      rotationUnits: number
      lengthSums: number[]
      count: number
    }
  >()

  for (const g of graphs) {
    for (const v of g.vertices) {
      if (v.outgoing.length < 2) continue
      const baseEdges = v.outgoing.map((hid) => g.halfEdges[hid])

      for (let r = 0; r < fold; r++) {
        const rotUnits = normalizeAngleUnits(r * stepUnits)
        const rotated = baseEdges
          .map((he) => ({
            angleUnits: normalizeAngleUnits(he.angleUnits + rotUnits),
            leftFace: he.leftFace,
            rightFace: he.rightFace,
            nominalLength: he.nominalLength,
            edgeTag: he.edgeTag
          }))
          .sort((a, b) => a.angleUnits - b.angleUnits)

        const stubs: HalfEdgeStub[] = rotated.map((item, idx) => ({
          stubIndex: idx,
          vertexIndex: 0,
          angleUnits: item.angleUnits,
          leftFace: item.leftFace,
          rightFace: item.rightFace,
          nominalLength: item.nominalLength,
          edgeTag: item.edgeTag
        }))

        const d = stubs.length
        const sectorTurningUnits: number[] = []
        for (let i = 0; i < d; i++) {
          const cur = stubs[i]
          const next = stubs[(i + 1) % d]
          sectorTurningUnits.push(cornerTurningUnits(cur.angleUnits, next.angleUnits))
        }

        const sig = primitiveSignature(stubs)
        const existing = bySig.get(sig)
        if (existing) {
          existing.weight += 1
          existing.count += 1
          for (let i = 0; i < d; i++) existing.lengthSums[i] += stubs[i].nominalLength
        } else {
          bySig.set(sig, {
            stubs,
            sectorTurningUnits,
            weight: 1,
            rotationUnits: rotUnits,
            lengthSums: stubs.map((s) => s.nominalLength),
            count: 1
          })
        }
      }
    }
  }

  const primitives: VertexPrimitive[] = []
  let idx = 0
  for (const entry of bySig.values()) {
    const averagedStubs: HalfEdgeStub[] = entry.stubs.map((s, i) => ({
      ...s,
      nominalLength: entry.lengthSums[i] / entry.count
    }))
    primitives.push({
      id: `prim_${idx++}`,
      stubs: averagedStubs,
      sectorTurningUnits: entry.sectorTurningUnits,
      weight: entry.weight,
      rotationUnits: entry.rotationUnits
    })
  }

  return { primitives, rotationSymmetry: fold }
}

// ---------------------------------------------------------------------------
// Open Subgraph Representation, Boundary Strings & Gluing Algebra
// ---------------------------------------------------------------------------

/** Serialize a single boundary arc token for exact boundary string matching. */
function serializeBoundaryToken(stub: HalfEdgeStub, arc: BoundaryArc): string {
  return `${stub.angleUnits},${stub.leftFace},${stub.rightFace},${stub.edgeTag}>${arc.face}:${arc.turningUnits}`
}

/**
 * Compute canonical lexicographically-minimal cyclic boundary string for one boundary cycle,
 * returning both `canonicalKey` and the starting index `canonicalStart`.
 */
function canonicalizeBoundaryCycle(
  arcs: readonly BoundaryArc[],
  stubs: readonly HalfEdgeStub[]
): { canonicalKey: string; canonicalStart: number } {
  const n = arcs.length
  const tokens = arcs.map((arc) => serializeBoundaryToken(stubs[arc.fromStub], arc))
  let bestKey = ''
  let bestStart = 0
  for (let start = 0; start < n; start++) {
    let key = ''
    for (let k = 0; k < n; k++) {
      if (k > 0) key += ';'
      key += tokens[(start + k) % n]
    }
    if (start === 0 || key < bestKey) {
      bestKey = key
      bestStart = start
    }
  }
  return { canonicalKey: bestKey, canonicalStart: bestStart }
}

/**
 * Compute a deterministic structural fingerprint for a subgraph (vertices + internal edges + stubs)
 * used to deduplicate isomorphic patches while preserving distinct internal topologies that share
 * the same boundary string.
 */
function computeSubgraphStructureKey(
  vertices: readonly SubgraphVertex[],
  internalEdges: readonly SubgraphInternalEdge[],
  stubs: readonly HalfEdgeStub[],
  boundaryKey: string | null,
  closedCycles: readonly SubgraphClosedCycle[]
): string {
  if (vertices.length === 0) {
    return `BARE|${boundaryKey ?? ''}`
  }
  const primCounts = new Map<string, number>()
  for (const v of vertices) {
    primCounts.set(v.primitiveId, (primCounts.get(v.primitiveId) ?? 0) + 1)
  }
  const primPart = [...primCounts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([p, c]) => `${p}*${c}`)
    .join(',')

  const edgeSigs = internalEdges
    .map((e) => {
      const a = `${vertices[e.fromVertex].primitiveId}@${e.angleUnits}:${e.leftFace}:${e.rightFace}:${e.edgeTag}`
      const b = `${vertices[e.toVertex].primitiveId}@${oppositeAngleUnits(e.angleUnits)}:${e.rightFace}:${e.leftFace}:${e.edgeTag}`
      return a < b ? `${a}<->${b}` : `${b}<->${a}`
    })
    .sort()
    .join('|')

  const cycleSigs = closedCycles
    .map((c) => `${c.face}:${c.turningUnits}:${c.edgeCount}`)
    .sort()
    .join(',')

  return `V${vertices.length}|E${internalEdges.length}|S${stubs.length}|P[${primPart}]|C[${cycleSigs}]|B[${boundaryKey ?? 'MULTI'}]|I[${edgeSigs}]`
}

/**
 * Trace all open boundary cycles and all closed internal face cycles of a subgraph.
 * Returns `null` if any closed internal cycle violates the ±360° turning-angle invariant
 * or has `< 3` edges or inconsistent face labels.
 */
export function analyzeSubgraphTopology(
  vertices: readonly SubgraphVertex[],
  internalEdges: readonly SubgraphInternalEdge[],
  stubs: readonly HalfEdgeStub[]
): {
  readonly boundaryCycles: readonly BoundaryCycle[]
  readonly closedCycles: readonly SubgraphClosedCycle[]
  readonly boundaryKey: string | null
} | null {
  // Special case: 0-vertex bare edge primitive (2 complementary open stubs).
  if (vertices.length === 0) {
    if (stubs.length !== 2) return null
    const s0 = stubs[0]
    const s1 = stubs[1]
    const arcs: BoundaryArc[] = [
      { fromStub: 0, toStub: 1, face: s0.rightFace, turningUnits: 0 },
      { fromStub: 1, toStub: 0, face: s1.rightFace, turningUnits: 0 }
    ]
    const { canonicalKey, canonicalStart } = canonicalizeBoundaryCycle(arcs, stubs)
    return {
      boundaryCycles: [{ arcs, canonicalKey, canonicalStart }],
      closedCycles: [],
      boundaryKey: canonicalKey
    }
  }

  // Helper: given an arrival at `(vertexIdx, slotIdx)` along an incoming half-edge,
  // turn CW-previous around `vertexIdx` and return the outgoing slot + signed corner turn.
  const turnAtVertex = (vIdx: number, inSlotIdx: number): { outSlotIdx: number; turn: number } => {
    const slots = vertices[vIdx].slots
    const d = slots.length
    const outSlotIdx = (inSlotIdx - 1 + d) % d
    const turn = cornerTurningUnits(slots[outSlotIdx].angleUnits, slots[inSlotIdx].angleUnits)
    return { outSlotIdx, turn }
  }

  // Helper: map directed internal step `(vertexIdx, slotIdx)` -> destination `(nextV, nextInSlot)`.
  const internalLookup = new Map<string, { v: number; slot: number; face: string }>()
  for (const e of internalEdges) {
    internalLookup.set(`${e.fromVertex}:${e.fromSlot}`, { v: e.toVertex, slot: e.toSlot, face: e.leftFace })
    internalLookup.set(`${e.toVertex}:${e.toSlot}`, { v: e.fromVertex, slot: e.fromSlot, face: e.rightFace })
  }

  // Track which directed internal half-edges `(v:slot)` are visited by open boundary arcs.
  const visitedDirected = new Set<string>()
  const arcFromStub = new Map<number, BoundaryArc>()

  // Locate each stub's `(vertexIndex, slotIndex)`.
  const stubSlotIndex = new Int32Array(stubs.length).fill(-1)
  for (let vIdx = 0; vIdx < vertices.length; vIdx++) {
    const slots = vertices[vIdx].slots
    for (let sIdx = 0; sIdx < slots.length; sIdx++) {
      if (slots[sIdx].kind === 'stub') {
        stubSlotIndex[slots[sIdx].ref] = sIdx
      }
    }
  }

  const maxWalk = internalEdges.length * 2 + vertices.length * 4 + 8
  for (let s = 0; s < stubs.length; s++) {
    const startStub = stubs[s]
    let curV = startStub.vertexIndex
    let curInSlot = stubSlotIndex[s]
    if (curInSlot < 0) return null

    let totalTurn = 0
    const expectedFace = startStub.rightFace
    let steps = 0
    let targetStub = -1

    while (steps < maxWalk) {
      steps++
      const { outSlotIdx, turn } = turnAtVertex(curV, curInSlot)
      totalTurn += turn
      const outSlot = vertices[curV].slots[outSlotIdx]
      if (outSlot.leftFace !== expectedFace) return null

      if (outSlot.kind === 'stub') {
        targetStub = outSlot.ref
        break
      }

      const dirKey = `${curV}:${outSlotIdx}`
      visitedDirected.add(dirKey)
      const dest = internalLookup.get(dirKey)
      if (!dest) return null
      curV = dest.v
      curInSlot = dest.slot
    }

    if (targetStub < 0) return null
    arcFromStub.set(s, {
      fromStub: s,
      toStub: targetStub,
      face: expectedFace,
      turningUnits: totalTurn
    })
  }

  // Chain arcs into cyclic boundary components.
  const stubVisited = new Uint8Array(stubs.length)
  const boundaryCycles: BoundaryCycle[] = []
  for (let s = 0; s < stubs.length; s++) {
    if (stubVisited[s]) continue
    const arcs: BoundaryArc[] = []
    let cur = s
    while (!stubVisited[cur]) {
      stubVisited[cur] = 1
      const arc = arcFromStub.get(cur)
      if (!arc) return null
      arcs.push(arc)
      cur = arc.toStub
    }
    if (cur !== s) return null
    const { canonicalKey, canonicalStart } = canonicalizeBoundaryCycle(arcs, stubs)
    boundaryCycles.push({ arcs, canonicalKey, canonicalStart })
  }

  // Trace all remaining unvisited directed internal half-edges -> closed internal face cycles.
  const closedCycles: SubgraphClosedCycle[] = []
  for (const [startKey, startDest] of internalLookup.entries()) {
    if (visitedDirected.has(startKey)) continue
    let curKey = startKey
    let curDest = startDest
    const faceLabel = startDest.face
    let turnSum = 0
    let edgeCount = 0

    while (!visitedDirected.has(curKey)) {
      visitedDirected.add(curKey)
      edgeCount++
      if (curDest.face !== faceLabel) return null
      const { outSlotIdx, turn } = turnAtVertex(curDest.v, curDest.slot)
      turnSum += turn
      const outSlot = vertices[curDest.v].slots[outSlotIdx]
      if (outSlot.kind !== 'internal') return null
      curKey = `${curDest.v}:${outSlotIdx}`
      const nextDest = internalLookup.get(curKey)
      if (!nextDest) return null
      curDest = nextDest
      if (edgeCount > maxWalk) return null
    }

    if (curKey !== startKey) return null
    // Enforce Merrell's closed-loop condition [13:07, 26:42]:
    // Every closed loop must have >= 3 edges and cumulative turning angle exactly ±360°.
    if (edgeCount < 3 || Math.abs(turnSum) !== FULL_CIRCLE_UNITS) return null
    if (faceLabel === EXTERIOR_FACE_LABEL && turnSum !== -FULL_CIRCLE_UNITS) return null

    closedCycles.push({ face: faceLabel, turningUnits: turnSum, edgeCount })
  }

  // Boundary key: '' for 0-stub complete closed graphs, canonicalKey for single-boundary patches,
  // null for multi-boundary subgraphs (non-simply-connected open patches).
  const boundaryKey = stubs.length === 0 ? '' : boundaryCycles.length === 1 ? boundaryCycles[0].canonicalKey : null

  return { boundaryCycles, closedCycles, boundaryKey }
}

/** Construct a 1-vertex open subgraph from a {@link VertexPrimitive}. */
export function subgraphFromPrimitive(primitive: VertexPrimitive, id: string): GraphSubgraph {
  const slots: SubgraphSlot[] = primitive.stubs.map((s, idx) => ({
    kind: 'stub',
    ref: idx,
    angleUnits: s.angleUnits,
    leftFace: s.leftFace,
    rightFace: s.rightFace,
    nominalLength: s.nominalLength,
    edgeTag: s.edgeTag
  }))
  const vertices: SubgraphVertex[] = [{ index: 0, primitiveId: primitive.id, slots }]
  const stubs: HalfEdgeStub[] = primitive.stubs.map((s, idx) => ({ ...s, stubIndex: idx, vertexIndex: 0 }))
  const topo = analyzeSubgraphTopology(vertices, [], stubs)
  if (!topo) {
    throw new Error(`Invalid vertex primitive "${primitive.id}"`)
  }
  const structureKey = computeSubgraphStructureKey(vertices, [], stubs, topo.boundaryKey, topo.closedCycles)
  return {
    id,
    generation: 0,
    isBareEdge: false,
    vertices,
    internalEdges: [],
    stubs,
    boundaryCycles: topo.boundaryCycles,
    closedCycles: topo.closedCycles,
    boundaryKey: topo.boundaryKey,
    structureKey,
    weight: primitive.weight
  }
}

/**
 * Construct a 0-vertex bare-edge open subgraph representing a single split edge
 * (`angleUnits`, `leftFace`, `rightFace`, `edgeTag`).
 * Allows automatic rule discovery of wall bump-outs, bays, notches, and extensions (`bare_edge -> patch`).
 */
export function subgraphFromBareEdge(
  id: string,
  angleUnits: number,
  leftFace: string,
  rightFace: string,
  nominalLength: number,
  edgeTag: string,
  weight = 1
): GraphSubgraph {
  const a0 = normalizeAngleUnits(angleUnits)
  const a1 = oppositeAngleUnits(a0)
  const stubs: HalfEdgeStub[] = [
    {
      stubIndex: 0,
      vertexIndex: -1,
      angleUnits: a0,
      leftFace,
      rightFace,
      nominalLength,
      edgeTag
    },
    {
      stubIndex: 1,
      vertexIndex: -1,
      angleUnits: a1,
      leftFace: rightFace,
      rightFace: leftFace,
      nominalLength,
      edgeTag
    }
  ]
  const topo = analyzeSubgraphTopology([], [], stubs)
  if (!topo) {
    throw new Error(`Failed to build bare-edge subgraph ${id}`)
  }
  const structureKey = computeSubgraphStructureKey([], [], stubs, topo.boundaryKey, topo.closedCycles)
  return {
    id,
    generation: 0,
    isBareEdge: true,
    vertices: [],
    internalEdges: [],
    stubs,
    boundaryCycles: topo.boundaryCycles,
    closedCycles: topo.closedCycles,
    boundaryKey: topo.boundaryKey,
    structureKey,
    weight
  }
}

/**
 * Branch-glue two disconnected open subgraphs `a` and `b` along complementary stubs `stubIndexA` and `stubIndexB`.
 * Returns `null` if the stubs are incompatible or if the glued topology fails closed-loop checks.
 */
export function branchGlueSubgraphs(
  a: GraphSubgraph,
  stubIndexA: number,
  b: GraphSubgraph,
  stubIndexB: number,
  nextId: string,
  generation: number
): GraphSubgraph | null {
  if (a.isBareEdge || b.isBareEdge) return null
  const sa = a.stubs[stubIndexA]
  const sb = b.stubs[stubIndexB]
  if (!sa || !sb || !areStubsComplementary(sa, sb)) return null

  const vOffset = a.vertices.length
  const eOffset = a.internalEdges.length

  // Build new stub list (all stubs of `a` except `stubIndexA`, then all stubs of `b` except `stubIndexB`).
  const newStubs: HalfEdgeStub[] = []
  const mapStubA = new Int32Array(a.stubs.length).fill(-1)
  const mapStubB = new Int32Array(b.stubs.length).fill(-1)

  for (let i = 0; i < a.stubs.length; i++) {
    if (i === stubIndexA) continue
    mapStubA[i] = newStubs.length
    newStubs.push({ ...a.stubs[i], stubIndex: newStubs.length })
  }
  for (let i = 0; i < b.stubs.length; i++) {
    if (i === stubIndexB) continue
    mapStubB[i] = newStubs.length
    newStubs.push({ ...b.stubs[i], stubIndex: newStubs.length, vertexIndex: b.stubs[i].vertexIndex + vOffset })
  }

  const newEdgeId = eOffset + b.internalEdges.length
  let fromSlot = -1
  let toSlot = -1

  // Remap vertices of `a`.
  const newVertices: SubgraphVertex[] = a.vertices.map((v) => ({
    index: v.index,
    primitiveId: v.primitiveId,
    slots: v.slots.map((slot, sIdx) => {
      if (slot.kind === 'internal') return slot
      if (slot.ref === stubIndexA) {
        fromSlot = sIdx
        return { ...slot, kind: 'internal' as const, ref: newEdgeId }
      }
      return { ...slot, ref: mapStubA[slot.ref] }
    })
  }))

  // Remap vertices of `b`.
  for (const v of b.vertices) {
    newVertices.push({
      index: v.index + vOffset,
      primitiveId: v.primitiveId,
      slots: v.slots.map((slot, sIdx) => {
        if (slot.kind === 'internal') return { ...slot, ref: slot.ref + eOffset }
        if (slot.ref === stubIndexB) {
          toSlot = sIdx
          return { ...slot, kind: 'internal' as const, ref: newEdgeId }
        }
        return { ...slot, ref: mapStubB[slot.ref] }
      })
    })
  }

  if (fromSlot < 0 || toSlot < 0) return null

  const newEdges: SubgraphInternalEdge[] = [
    ...a.internalEdges,
    ...b.internalEdges.map((e) => ({
      ...e,
      id: e.id + eOffset,
      fromVertex: e.fromVertex + vOffset,
      toVertex: e.toVertex + vOffset
    })),
    {
      id: newEdgeId,
      fromVertex: sa.vertexIndex,
      toVertex: sb.vertexIndex + vOffset,
      fromSlot,
      toSlot,
      angleUnits: sa.angleUnits,
      leftFace: sa.leftFace,
      rightFace: sa.rightFace,
      nominalLength: (sa.nominalLength + sb.nominalLength) * 0.5,
      edgeTag: sa.edgeTag
    }
  ]

  const topo = analyzeSubgraphTopology(newVertices, newEdges, newStubs)
  if (!topo) return null

  const structureKey = computeSubgraphStructureKey(newVertices, newEdges, newStubs, topo.boundaryKey, topo.closedCycles)

  return {
    id: nextId,
    generation,
    isBareEdge: false,
    vertices: newVertices,
    internalEdges: newEdges,
    stubs: newStubs,
    boundaryCycles: topo.boundaryCycles,
    closedCycles: topo.closedCycles,
    boundaryKey: topo.boundaryKey,
    structureKey,
    weight: Math.sqrt(a.weight * b.weight)
  }
}

/**
 * Loop-glue two complementary open stubs `stubIndexA` and `stubIndexB` belonging to the **same**
 * subgraph `g` (forming a closed loop or closing the entire graph).
 * Rejects self-loops on the same vertex, duplicate parallel edges, non-planar cross-boundary
 * gluings, and any closed face whose cumulative turning angle is not `±360°`.
 */
export function loopGlueSubgraph(
  g: GraphSubgraph,
  stubIndexA: number,
  stubIndexB: number,
  nextId: string,
  generation: number
): GraphSubgraph | null {
  if (g.isBareEdge || stubIndexA === stubIndexB) return null
  const sa = g.stubs[stubIndexA]
  const sb = g.stubs[stubIndexB]
  if (!sa || !sb || !areStubsComplementary(sa, sb)) return null
  // Reject self-loop (vertex glued to itself).
  if (sa.vertexIndex === sb.vertexIndex) return null
  // Reject duplicate parallel edge between the same pair of vertices.
  for (const e of g.internalEdges) {
    if (
      (e.fromVertex === sa.vertexIndex && e.toVertex === sb.vertexIndex) ||
      (e.fromVertex === sb.vertexIndex && e.toVertex === sa.vertexIndex)
    ) {
      return null
    }
  }
  // Planarity requirement: both stubs must lie on the same open boundary cycle!
  let sameCycle = false
  for (const cyc of g.boundaryCycles) {
    let hasA = false
    let hasB = false
    for (const arc of cyc.arcs) {
      if (arc.fromStub === stubIndexA) hasA = true
      if (arc.fromStub === stubIndexB) hasB = true
    }
    if (hasA && hasB) {
      sameCycle = true
      break
    }
  }
  if (!sameCycle) return null

  const newStubs: HalfEdgeStub[] = []
  const mapStub = new Int32Array(g.stubs.length).fill(-1)
  for (let i = 0; i < g.stubs.length; i++) {
    if (i === stubIndexA || i === stubIndexB) continue
    mapStub[i] = newStubs.length
    newStubs.push({ ...g.stubs[i], stubIndex: newStubs.length })
  }

  const newEdgeId = g.internalEdges.length
  let fromSlot = -1
  let toSlot = -1

  const newVertices: SubgraphVertex[] = g.vertices.map((v) => ({
    index: v.index,
    primitiveId: v.primitiveId,
    slots: v.slots.map((slot, sIdx) => {
      if (slot.kind === 'internal') return slot
      if (slot.ref === stubIndexA) {
        fromSlot = sIdx
        return { ...slot, kind: 'internal' as const, ref: newEdgeId }
      }
      if (slot.ref === stubIndexB) {
        toSlot = sIdx
        return { ...slot, kind: 'internal' as const, ref: newEdgeId }
      }
      return { ...slot, ref: mapStub[slot.ref] }
    })
  }))

  if (fromSlot < 0 || toSlot < 0) return null

  const newEdges: SubgraphInternalEdge[] = [
    ...g.internalEdges,
    {
      id: newEdgeId,
      fromVertex: sa.vertexIndex,
      toVertex: sb.vertexIndex,
      fromSlot,
      toSlot,
      angleUnits: sa.angleUnits,
      leftFace: sa.leftFace,
      rightFace: sa.rightFace,
      nominalLength: (sa.nominalLength + sb.nominalLength) * 0.5,
      edgeTag: sa.edgeTag
    }
  ]

  const topo = analyzeSubgraphTopology(newVertices, newEdges, newStubs)
  if (!topo) return null

  // If complete closed graph (0 stubs), verify it has at least one bounded face and one exterior cycle.
  if (newStubs.length === 0) {
    const hasExt = topo.closedCycles.some(
      (c) => c.face === EXTERIOR_FACE_LABEL && c.turningUnits === -FULL_CIRCLE_UNITS
    )
    const hasInterior = topo.closedCycles.some(
      (c) => c.face !== EXTERIOR_FACE_LABEL && c.turningUnits === FULL_CIRCLE_UNITS
    )
    if (!hasExt || !hasInterior) return null
  }

  const structureKey = computeSubgraphStructureKey(newVertices, newEdges, newStubs, topo.boundaryKey, topo.closedCycles)

  return {
    id: nextId,
    generation,
    isBareEdge: false,
    vertices: newVertices,
    internalEdges: newEdges,
    stubs: newStubs,
    boundaryCycles: topo.boundaryCycles,
    closedCycles: topo.closedCycles,
    boundaryKey: topo.boundaryKey,
    structureKey,
    weight: g.weight
  }
}

/**
 * Convert a complete closed 0-stub {@link GraphSubgraph} into a full {@link PlanarGraph} DCEL
 * (with initial placeholder vertex coordinates `[0, 0]` ready for the continuous null-space solver).
 */
export function subgraphToPlanarGraph(
  sub: GraphSubgraph,
  faceStyles?: Readonly<Record<string, FaceStyleSpec>>
): PlanarGraph {
  if (sub.stubs.length !== 0) {
    throw new Error(`subgraphToPlanarGraph requires a closed 0-stub subgraph, got ${sub.stubs.length} open stubs`)
  }
  const rawEdges: {
    u: number
    v: number
    angleUnits: number
    leftFace: string
    rightFace: string
    nominalLength: number
    edgeTag: string
  }[] = []

  // Emit 2 directed half-edges per undirected internal edge.
  for (const e of sub.internalEdges) {
    rawEdges.push({
      u: e.fromVertex,
      v: e.toVertex,
      angleUnits: normalizeAngleUnits(e.angleUnits),
      leftFace: e.leftFace,
      rightFace: e.rightFace,
      nominalLength: e.nominalLength,
      edgeTag: e.edgeTag
    })
    rawEdges.push({
      u: e.toVertex,
      v: e.fromVertex,
      angleUnits: oppositeAngleUnits(e.angleUnits),
      leftFace: e.rightFace,
      rightFace: e.leftFace,
      nominalLength: e.nominalLength,
      edgeTag: e.edgeTag
    })
  }

  return buildPlanarGraphFromDirectedEdges(
    sub.vertices.map((v) => ({
      position: [0, 0] as Vec2,
      primitiveId: v.primitiveId
    })),
    rawEdges,
    faceStyles
  )
}

/**
 * Rebuild a complete {@link PlanarGraph} DCEL from vertex descriptors and paired directed half-edges
 * (where edge `2k` and `2k+1` are twins). Used by both `subgraphToPlanarGraph` and rule substitution.
 */
export function buildPlanarGraphFromDirectedEdges(
  vertexSpecs: readonly { readonly position: Vec2; readonly primitiveId?: string }[],
  directedPairs: readonly {
    readonly u: number
    readonly v: number
    readonly angleUnits: number
    readonly leftFace: string
    readonly rightFace: string
    readonly nominalLength: number
    readonly edgeTag: string
  }[],
  faceStyles?: Readonly<Record<string, FaceStyleSpec>>
): PlanarGraph {
  const heCount = directedPairs.length
  const outgoingByVertex: number[][] = vertexSpecs.map(() => [])

  for (let i = 0; i < heCount; i++) {
    outgoingByVertex[directedPairs[i].u].push(i)
  }
  for (let vid = 0; vid < outgoingByVertex.length; vid++) {
    outgoingByVertex[vid].sort((a, b) => directedPairs[a].angleUnits - directedPairs[b].angleUnits)
  }

  const nextArr = new Int32Array(heCount).fill(-1)
  const prevArr = new Int32Array(heCount).fill(-1)
  const turnArr = new Int32Array(heCount)

  for (let h = 0; h < heCount; h++) {
    const tw = h ^ 1
    const v = directedPairs[h].v
    const outs = outgoingByVertex[v]
    const twIdx = outs.indexOf(tw)
    if (twIdx < 0) {
      throw new Error(`DCEL rebuild error: twin ${tw} missing from vertex ${v}`)
    }
    const nextH = outs[(twIdx - 1 + outs.length) % outs.length]
    nextArr[h] = nextH
    prevArr[nextH] = h
    turnArr[nextH] = cornerTurningUnits(directedPairs[nextH].angleUnits, directedPairs[tw].angleUnits)
  }

  const visited = new Uint8Array(heCount)
  const faceIdByHe = new Int32Array(heCount).fill(-1)
  const faces: PlanarFace[] = []
  const extCycles: number[][] = []
  const boundedByLabel: { id: number; label: string; cycles: number[][] }[] = []
  const innerHoleCycles: { label: string; edges: number[] }[] = []

  for (let h = 0; h < heCount; h++) {
    if (visited[h]) continue
    const cyc: number[] = []
    let cur = h
    let turnSum = 0
    while (!visited[cur]) {
      visited[cur] = 1
      cyc.push(cur)
      turnSum += turnArr[cur]
      cur = nextArr[cur]
    }
    const label = directedPairs[h].leftFace
    if (label === EXTERIOR_FACE_LABEL) {
      extCycles.push(cyc)
    } else if (turnSum > 0) {
      boundedByLabel.push({ id: boundedByLabel.length, label, cycles: [cyc] })
    } else {
      innerHoleCycles.push({ label, edges: cyc })
    }
  }

  for (const hole of innerHoleCycles) {
    const host = boundedByLabel.find((f) => f.label === hole.label)
    if (host) {
      host.cycles.push(hole.edges)
    } else {
      boundedByLabel.push({ id: boundedByLabel.length, label: hole.label, cycles: [hole.edges] })
    }
  }

  for (const bf of boundedByLabel) {
    for (const cyc of bf.cycles) {
      for (const hid of cyc) faceIdByHe[hid] = bf.id
    }
    faces.push({
      id: bf.id,
      label: bf.label,
      isExterior: false,
      cycles: bf.cycles
    })
  }

  const extId = faces.length
  if (extCycles.length > 0) {
    for (const cyc of extCycles) {
      for (const hid of cyc) faceIdByHe[hid] = extId
    }
    faces.push({
      id: extId,
      label: EXTERIOR_FACE_LABEL,
      isExterior: true,
      cycles: extCycles
    })
  }

  const vertices: PlanarVertex[] = vertexSpecs.map((spec, id) => ({
    id,
    position: spec.position,
    outgoing: outgoingByVertex[id],
    primitiveId: spec.primitiveId
  }))

  const halfEdges: PlanarHalfEdge[] = directedPairs.map((e, id) => ({
    id,
    origin: e.u,
    twin: id ^ 1,
    next: nextArr[id],
    prev: prevArr[id],
    face: faceIdByHe[id],
    leftFace: e.leftFace,
    rightFace: e.rightFace,
    angleUnits: e.angleUnits,
    angleRad: angleUnitsToRad(e.angleUnits),
    turningUnits: turnArr[id],
    nominalLength: e.nominalLength,
    edgeTag: e.edgeTag
  }))

  return { vertices, halfEdges, faces, faceStyles }
}

/**
 * Convert an existing closed {@link PlanarGraph} into a closed 0-stub {@link GraphSubgraph}
 * so the example graph itself can serve as a guaranteed valid start rule (`∅ -> G_example`).
 */
export function planarGraphToClosedSubgraph(
  graph: PlanarGraph,
  id: string,
  primitives: readonly VertexPrimitive[]
): GraphSubgraph {
  // Match each vertex's outgoing signature to its extracted primitive ID.
  const primBySig = new Map<string, string>()
  for (const p of primitives) {
    primBySig.set(primitiveSignature(p.stubs), p.id)
  }

  // Deduplicate undirected edges `(min(he.id, he.twin))`.
  const edgeIdMap = new Map<number, number>()
  const internalEdges: SubgraphInternalEdge[] = []
  const slotByHe = new Map<number, number>()

  for (const v of graph.vertices) {
    for (let sIdx = 0; sIdx < v.outgoing.length; sIdx++) {
      slotByHe.set(v.outgoing[sIdx], sIdx)
    }
  }

  for (const he of graph.halfEdges) {
    if (he.id > he.twin) continue
    const tw = graph.halfEdges[he.twin]
    const eid = internalEdges.length
    edgeIdMap.set(he.id, eid)
    edgeIdMap.set(he.twin, eid)
    internalEdges.push({
      id: eid,
      fromVertex: he.origin,
      toVertex: tw.origin,
      fromSlot: slotByHe.get(he.id) ?? 0,
      toSlot: slotByHe.get(he.twin) ?? 0,
      angleUnits: he.angleUnits,
      leftFace: he.leftFace,
      rightFace: he.rightFace,
      nominalLength: he.nominalLength,
      edgeTag: he.edgeTag
    })
  }

  const vertices: SubgraphVertex[] = graph.vertices.map((v, idx) => {
    const stubsForSig: HalfEdgeStub[] = v.outgoing.map((hid, sIdx) => {
      const he = graph.halfEdges[hid]
      return {
        stubIndex: sIdx,
        vertexIndex: idx,
        angleUnits: he.angleUnits,
        leftFace: he.leftFace,
        rightFace: he.rightFace,
        nominalLength: he.nominalLength,
        edgeTag: he.edgeTag
      }
    })
    const primId = v.primitiveId ?? primBySig.get(primitiveSignature(stubsForSig)) ?? `ex_prim_${idx}`
    const slots: SubgraphSlot[] = v.outgoing.map((hid) => {
      const he = graph.halfEdges[hid]
      return {
        kind: 'internal',
        ref: edgeIdMap.get(hid) ?? 0,
        angleUnits: he.angleUnits,
        leftFace: he.leftFace,
        rightFace: he.rightFace,
        nominalLength: he.nominalLength,
        edgeTag: he.edgeTag
      }
    })
    return { index: idx, primitiveId: primId, slots }
  })

  const topo = analyzeSubgraphTopology(vertices, internalEdges, [])
  if (!topo) {
    throw new Error(`Example graph "${id}" failed closed subgraph topology analysis`)
  }
  const structureKey = computeSubgraphStructureKey(vertices, internalEdges, [], topo.boundaryKey, topo.closedCycles)
  return {
    id,
    generation: 0,
    isBareEdge: false,
    vertices,
    internalEdges,
    stubs: [],
    boundaryCycles: [],
    closedCycles: topo.closedCycles,
    boundaryKey: '',
    structureKey,
    weight: 1
  }
}
