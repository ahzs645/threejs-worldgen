/**
 * Procedural pitched-roof geometry builder for the gradient-descent building generator
 * (`scripts/blender/gd_building.py`: hip, gable, and mansard-cap roofs).
 *
 * Builds exact 5x5 diagonal-split roof surfaces from the Chebyshev L-infinity eave distance field,
 * mitered eave overhangs, soffits, fascias, U-channel gutters, rake overhangs, sloped bargeboards,
 * closed gable-end walls, convex ridge/hip caps, flashing landmark curbs, and metre-scale
 * slope-aligned UVs. Emits flat-shaded Three.js `BufferGeometry` in glTF +Y-up metres.
 */
import * as THREE from 'three'
import {
  capSplitS,
  evaluateRoofDistance,
  GD_FACES,
  remap5,
  riseFromRoofDistance,
  type GdBuildingLayout
} from './gd-building-solver.ts'

/** Bounding box of the landmark module in Blender unit-cell coordinates (`x, y in [-0.5, 0.5]`, `z` in storeys). */
export interface GdUnitBounds {
  min: readonly [number, number, number]
  max: readonly [number, number, number]
}

/** Optional extra parameters for {@link buildGdRoofGeometries}. */
export interface GdRoofBuildOptions {
  /** Landmark mesh bounds in Blender unit-cell coordinates (used to add a flashing curb plinth on pitched roofs). */
  landmarkUnitBounds?: GdUnitBounds | null
}

/** Material-grouped roof geometries produced by {@link buildGdRoofGeometries}. Null when empty (e.g. flat roofs). */
export interface GdRoofGeometries {
  /** Main extruded pitched roof shell (interior 5x5 grid + eave overhangs + rake overhangs). */
  roof: THREE.BufferGeometry | null
  /** Convex ridge and hip cap sweeps along interior creases. */
  ridge: THREE.BufferGeometry | null
  /** Closed solid gable-end walls matching the exact 5-point roof profile. */
  gable: THREE.BufferGeometry | null
  /** Mitered soffits, fascias, sloped bargeboards, and pitched-roof landmark flashing curbs. */
  trim: THREE.BufferGeometry | null
  /** Extruded 6-point U-channel gutters along exterior eaves. */
  gutter: THREE.BufferGeometry | null
}

/** Dispose all non-null geometries in a {@link GdRoofGeometries} bundle. */
export function disposeGdRoofGeometries(geoms: GdRoofGeometries): void {
  geoms.roof?.dispose()
  geoms.ridge?.dispose()
  geoms.gable?.dispose()
  geoms.trim?.dispose()
  geoms.gutter?.dispose()
}

// ---- Internal lightweight Blender-space triangle mesh helpers ------------------------------------------------

type Vec3 = [number, number, number]

interface TriList {
  /** Flat list of Blender-space triangle vertices `[ax,ay,az, bx,by,bz, cx,cy,cz, ...]`. */
  tris: number[]
}

const createTriList = (): TriList => ({ tris: [] })

function pushTri(list: TriList, a: Vec3, b: Vec3, c: Vec3): void {
  list.tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
}

function pushQuad(list: TriList, a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
  list.tris.push(
    a[0],
    a[1],
    a[2],
    b[0],
    b[1],
    b[2],
    c[0],
    c[1],
    c[2],
    a[0],
    a[1],
    a[2],
    c[0],
    c[1],
    c[2],
    d[0],
    d[1],
    d[2]
  )
}

/** Push a closed 8-corner hexahedron (`b0..b3` bottom CCW from below / CW from above; `t0..t3` top CCW from above). */
function pushHexahedron(
  list: TriList,
  b0: Vec3,
  b1: Vec3,
  b2: Vec3,
  b3: Vec3,
  t0: Vec3,
  t1: Vec3,
  t2: Vec3,
  t3: Vec3
): void {
  // Top (+Z outward)
  pushQuad(list, t0, t1, t2, t3)
  // Bottom (-Z outward)
  pushQuad(list, b3, b2, b1, b0)
  // 4 sides
  pushQuad(list, b0, b1, t1, t0)
  pushQuad(list, b1, b2, t2, t1)
  pushQuad(list, b2, b3, t3, t2)
  pushQuad(list, b3, b0, t0, t3)
}

/**
 * Weld vertices of a triangle list within `mergeDist` metres using a quantized spatial hash,
 * returning deduplicated Blender-space positions and triangle vertex index triples.
 */
function weldTriangles(list: TriList, mergeDist: number): { verts: Vec3[]; faces: [number, number, number][] } {
  const cellSize = Math.max(mergeDist, 1e-5)
  const invCell = 1.0 / cellSize
  const buckets = new Map<string, number[]>()
  const verts: Vec3[] = []
  const dist2 = mergeDist * mergeDist

  const getOrAdd = (x: number, y: number, z: number): number => {
    const gx = Math.floor(x * invCell)
    const gy = Math.floor(y * invCell)
    const gz = Math.floor(z * invCell)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = buckets.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (!bucket) continue
          for (let bi = 0; bi < bucket.length; bi++) {
            const idx = bucket[bi]
            const v = verts[idx]
            const ex = v[0] - x
            const ey = v[1] - y
            const ez = v[2] - z
            if (ex * ex + ey * ey + ez * ez <= dist2) return idx
          }
        }
      }
    }
    const idx = verts.length
    verts.push([x, y, z])
    const key = `${gx},${gy},${gz}`
    const bucket = buckets.get(key)
    if (bucket) bucket.push(idx)
    else buckets.set(key, [idx])
    return idx
  }

  const faces: [number, number, number][] = []
  const arr = list.tris
  for (let i = 0; i < arr.length; i += 9) {
    const ia = getOrAdd(arr[i], arr[i + 1], arr[i + 2])
    const ib = getOrAdd(arr[i + 3], arr[i + 4], arr[i + 5])
    const ic = getOrAdd(arr[i + 6], arr[i + 7], arr[i + 8])
    if (ia !== ib && ib !== ic && ic !== ia) {
      faces.push([ia, ib, ic])
    }
  }
  return { verts, faces }
}

/**
 * Extrude an open triangle sheet by a constant vector `offset` into a watertight solid:
 * top faces shifted by `offset`, bottom faces flipped, and open boundary edges bridged.
 */
function extrudeSheetSolid(
  verts: readonly Vec3[],
  faces: readonly [number, number, number][],
  offset: Vec3,
  out: TriList
): void {
  const [ox, oy, oz] = offset
  const shifted: Vec3[] = verts.map((v) => [v[0] + ox, v[1] + oy, v[2] + oz])

  // Directed edge count to detect open boundary edges
  const directedEdges = new Map<string, [number, number, number]>()
  const addDirEdge = (u: number, v: number): void => {
    const rev = `${v},${u}`
    const revEntry = directedEdges.get(rev)
    if (revEntry && revEntry[2] > 0) {
      revEntry[2]--
      if (revEntry[2] === 0) directedEdges.delete(rev)
    } else {
      const fwd = `${u},${v}`
      const cur = directedEdges.get(fwd)
      if (cur) cur[2]++
      else directedEdges.set(fwd, [u, v, 1])
    }
  }

  for (let i = 0; i < faces.length; i++) {
    const [a, b, c] = faces[i]
    // Top extruded face
    pushTri(out, shifted[a], shifted[b], shifted[c])
    // Flipped bottom face
    pushTri(out, verts[c], verts[b], verts[a])
    addDirEdge(a, b)
    addDirEdge(b, c)
    addDirEdge(c, a)
  }

  // Side walls along boundary edges (matching Blender ExtrudeMesh outward winding)
  for (const [u, v, cnt] of directedEdges.values()) {
    if (cnt <= 0) continue
    pushQuad(out, verts[u], verts[v], shifted[v], shifted[u])
  }
}

/**
 * Extrude an open sheet along per-vertex unit normals by `scale` into a watertight solid
 * (used for the U-channel gutter strip where Blender uses `ExtrudeMesh(Offset Scale=0.015)` along face/vertex normals).
 */
function extrudeSheetAlongNormals(
  verts: readonly Vec3[],
  faces: readonly [number, number, number][],
  scale: number,
  out: TriList
): void {
  const nAcc = new Float64Array(verts.length * 3)
  for (let i = 0; i < faces.length; i++) {
    const [a, b, c] = faces[i]
    const va = verts[a]
    const vb = verts[b]
    const vc = verts[c]
    const e1x = vb[0] - va[0]
    const e1y = vb[1] - va[1]
    const e1z = vb[2] - va[2]
    const e2x = vc[0] - va[0]
    const e2y = vc[1] - va[1]
    const e2z = vc[2] - va[2]
    const nx = e1y * e2z - e1z * e2y
    const ny = e1z * e2x - e1x * e2z
    const nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-10) continue
    const inv = 1.0 / len
    const ux = nx * inv
    const uy = ny * inv
    const uz = nz * inv
    nAcc[a * 3] += ux
    nAcc[a * 3 + 1] += uy
    nAcc[a * 3 + 2] += uz
    nAcc[b * 3] += ux
    nAcc[b * 3 + 1] += uy
    nAcc[b * 3 + 2] += uz
    nAcc[c * 3] += ux
    nAcc[c * 3 + 1] += uy
    nAcc[c * 3 + 2] += uz
  }

  const shifted: Vec3[] = verts.map((v, idx) => {
    const nx = nAcc[idx * 3]
    const ny = nAcc[idx * 3 + 1]
    const nz = nAcc[idx * 3 + 2]
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-10) return [v[0], v[1], v[2] + scale]
    const s = scale / len
    return [v[0] + nx * s, v[1] + ny * s, v[2] + nz * s]
  })

  const directedEdges = new Map<string, [number, number, number]>()
  const addDirEdge = (u: number, v: number): void => {
    const rev = `${v},${u}`
    const revEntry = directedEdges.get(rev)
    if (revEntry && revEntry[2] > 0) {
      revEntry[2]--
      if (revEntry[2] === 0) directedEdges.delete(rev)
    } else {
      const fwd = `${u},${v}`
      const cur = directedEdges.get(fwd)
      if (cur) cur[2]++
      else directedEdges.set(fwd, [u, v, 1])
    }
  }

  for (let i = 0; i < faces.length; i++) {
    const [a, b, c] = faces[i]
    pushTri(out, shifted[a], shifted[b], shifted[c])
    pushTri(out, verts[c], verts[b], verts[a])
    addDirEdge(a, b)
    addDirEdge(b, c)
    addDirEdge(c, a)
  }

  for (const [u, v, cnt] of directedEdges.values()) {
    if (cnt <= 0) continue
    pushQuad(out, verts[u], verts[v], shifted[v], shifted[u])
  }
}

/**
 * Extract convex ridge/hip edges from the welded roof surface (`faceCount === 2` and convex dihedral
 * angle `> 0.08 rad`) and sweep the 6-vertex scaled hexagon cap profile (`radius = 0.12`, scale `(0.45, 1)`),
 * matching `build_roof_shell_group` in `gd_building.py`.
 */
function buildRidgeAndHipCaps(
  verts: readonly Vec3[],
  faces: readonly [number, number, number][],
  zOffset: number,
  out: TriList
): void {
  interface AdjFace {
    n: Vec3
    oppVert: number
  }
  const edgeFaces = new Map<string, { u: number; v: number; adj: AdjFace[] }>()

  for (let i = 0; i < faces.length; i++) {
    const [a, b, c] = faces[i]
    const va = verts[a]
    const vb = verts[b]
    const vc = verts[c]
    const e1x = vb[0] - va[0]
    const e1y = vb[1] - va[1]
    const e1z = vb[2] - va[2]
    const e2x = vc[0] - va[0]
    const e2y = vc[1] - va[1]
    const e2z = vc[2] - va[2]
    const nx = e1y * e2z - e1z * e2y
    const ny = e1z * e2x - e1x * e2z
    const nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-10) continue
    const n: Vec3 = [nx / len, ny / len, nz / len]

    const triEdges: readonly [number, number, number][] = [
      [a, b, c],
      [b, c, a],
      [c, a, b]
    ]
    for (let ei = 0; ei < 3; ei++) {
      const [p, q, opp] = triEdges[ei]
      const u = p < q ? p : q
      const v = p < q ? q : p
      const key = `${u},${v}`
      const rec = edgeFaces.get(key)
      if (rec) rec.adj.push({ n, oppVert: opp })
      else edgeFaces.set(key, { u, v, adj: [{ n, oppVert: opp }] })
    }
  }

  // Filter interior convex edges with dihedral angle > 0.08 rad
  const ridgeEdges: [number, number][] = []
  for (const rec of edgeFaces.values()) {
    if (rec.adj.length !== 2) continue
    const [f1, f2] = rec.adj
    const dotN = Math.max(-1.0, Math.min(1.0, f1.n[0] * f2.n[0] + f1.n[1] * f2.n[1] + f1.n[2] * f2.n[2]))
    const angle = Math.acos(dotN)
    if (angle <= 0.08) continue
    // Convex ridge/hip check: opposite vertex of face 2 lies below plane of face 1
    const va = verts[rec.u]
    const vOpp = verts[f2.oppVert]
    const signedDist = f1.n[0] * (vOpp[0] - va[0]) + f1.n[1] * (vOpp[1] - va[1]) + f1.n[2] * (vOpp[2] - va[2])
    if (signedDist >= -1e-6) continue
    ridgeEdges.push([rec.u, rec.v])
  }

  if (ridgeEdges.length === 0) return

  // Chain connected ridge edges into maximal polylines (breaking at valence != 2 junctions)
  const vertAdj = new Map<number, number[]>()
  for (let i = 0; i < ridgeEdges.length; i++) {
    const [u, v] = ridgeEdges[i]
    const lu = vertAdj.get(u)
    if (lu) lu.push(i)
    else vertAdj.set(u, [i])
    const lv = vertAdj.get(v)
    if (lv) lv.push(i)
    else vertAdj.set(v, [i])
  }

  const visited = new Uint8Array(ridgeEdges.length)
  const chains: { pts: Vec3[]; closed: boolean }[] = []

  const otherEnd = (ei: number, v: number): number => {
    const [a, b] = ridgeEdges[ei]
    return a === v ? b : a
  }

  // First walk from every degree != 2 vertex (endpoints and junctions)
  for (const [startV, eList] of vertAdj.entries()) {
    if (eList.length === 2) continue
    for (let li = 0; li < eList.length; li++) {
      const firstEdge = eList[li]
      if (visited[firstEdge]) continue
      visited[firstEdge] = 1
      const chain: number[] = [startV]
      let cur = otherEnd(firstEdge, startV)
      chain.push(cur)
      while (true) {
        const nextEdges = vertAdj.get(cur)
        if (!nextEdges || nextEdges.length !== 2) break
        const ne = visited[nextEdges[0]] ? (visited[nextEdges[1]] ? -1 : nextEdges[1]) : nextEdges[0]
        if (ne < 0) break
        visited[ne] = 1
        cur = otherEnd(ne, cur)
        chain.push(cur)
      }
      chains.push({
        pts: chain.map((vi) => [verts[vi][0], verts[vi][1], verts[vi][2] + zOffset]),
        closed: false
      })
    }
  }

  // Remaining unvisited edges form closed loops (e.g. mansard cap top perimeter!)
  for (let i = 0; i < ridgeEdges.length; i++) {
    if (visited[i]) continue
    visited[i] = 1
    const [startV, secondV] = ridgeEdges[i]
    const chain: number[] = [startV, secondV]
    let cur = secondV
    let closed = false
    while (true) {
      const nextEdges = vertAdj.get(cur)
      if (!nextEdges) break
      let nextEdge = -1
      for (let j = 0; j < nextEdges.length; j++) {
        if (!visited[nextEdges[j]]) {
          nextEdge = nextEdges[j]
          break
        }
      }
      if (nextEdge < 0) {
        if (cur === startV && chain.length > 2) {
          chain.pop()
          closed = true
        }
        break
      }
      visited[nextEdge] = 1
      cur = otherEnd(nextEdge, cur)
      if (cur === startV) {
        closed = true
        break
      }
      chain.push(cur)
    }
    chains.push({
      pts: chain.map((vi) => [verts[vi][0], verts[vi][1], verts[vi][2] + zOffset]),
      closed
    })
  }

  // 6-point scaled hexagon profile (matching CurvePrimitiveCircle(Resolution=6, Radius=0.12) scaled (0.45, 1, 1))
  const RES = 6
  const RADIUS = 0.12
  const profB: number[] = []
  const profN: number[] = []
  for (let k = 0; k < RES; k++) {
    const a = (k * Math.PI * 2) / RES
    profB.push(Math.cos(a) * RADIUS * 0.45)
    profN.push(Math.sin(a) * RADIUS)
  }

  const computeFrame = (t: Vec3): { b: Vec3; n: Vec3 } => {
    // Z-up curve frame: B = normalize((0,0,1) x T), N = T x B
    let bx = -t[1]
    let by = t[0]
    let bz = 0.0
    const bLen = Math.hypot(bx, by)
    if (bLen < 1e-6) {
      bx = 1.0
      by = 0.0
      bz = 0.0
    } else {
      bx /= bLen
      by /= bLen
    }
    const nx = t[1] * bz - t[2] * by
    const ny = t[2] * bx - t[0] * bz
    const nz = t[0] * by - t[1] * bx
    const nLen = Math.hypot(nx, ny, nz) || 1.0
    return { b: [bx, by, bz], n: [nx / nLen, ny / nLen, nz / nLen] }
  }

  for (let ci = 0; ci < chains.length; ci++) {
    const { pts, closed } = chains[ci]
    const m = pts.length
    if (m < 2) continue

    const rings: Vec3[][] = []
    for (let pi = 0; pi < m; pi++) {
      const p = pts[pi]
      let tx = 0
      let ty = 0
      let tz = 0
      const hasPrev = closed || pi > 0
      const hasNext = closed || pi < m - 1
      let prevT: Vec3 | null = null
      let nextT: Vec3 | null = null

      if (hasPrev) {
        const pp = pts[(pi - 1 + m) % m]
        const dx = p[0] - pp[0]
        const dy = p[1] - pp[1]
        const dz = p[2] - pp[2]
        const dl = Math.hypot(dx, dy, dz)
        if (dl > 1e-7) prevT = [dx / dl, dy / dl, dz / dl]
      }
      if (hasNext) {
        const np = pts[(pi + 1) % m]
        const dx = np[0] - p[0]
        const dy = np[1] - p[1]
        const dz = np[2] - p[2]
        const dl = Math.hypot(dx, dy, dz)
        if (dl > 1e-7) nextT = [dx / dl, dy / dl, dz / dl]
      }

      if (prevT && nextT) {
        tx = prevT[0] + nextT[0]
        ty = prevT[1] + nextT[1]
        tz = prevT[2] + nextT[2]
      } else if (nextT) {
        tx = nextT[0]
        ty = nextT[1]
        tz = nextT[2]
      } else if (prevT) {
        tx = prevT[0]
        ty = prevT[1]
        tz = prevT[2]
      }
      const tl = Math.hypot(tx, ty, tz)
      const tVec: Vec3 = tl > 1e-7 ? [tx / tl, ty / tl, tz / tl] : (nextT ?? prevT ?? [1, 0, 0])
      const { b, n } = computeFrame(tVec)

      // Miter scale at sharp corners (capped to 1.8 so acute junctions never spike)
      let miter = 1.0
      if (prevT && nextT) {
        const cosHalf = Math.hypot(prevT[0] + nextT[0], prevT[1] + nextT[1], prevT[2] + nextT[2]) * 0.5
        if (cosHalf > 0.35) miter = Math.min(1.8, 1.0 / cosHalf)
      }

      const ring: Vec3[] = []
      for (let k = 0; k < RES; k++) {
        const sb = profB[k] * miter
        const sn = profN[k]
        ring.push([p[0] + b[0] * sb + n[0] * sn, p[1] + b[1] * sb + n[1] * sn, p[2] + b[2] * sb + n[2] * sn])
      }
      rings.push(ring)
    }

    const segCount = closed ? m : m - 1
    for (let si = 0; si < segCount; si++) {
      const r0 = rings[si]
      const r1 = rings[(si + 1) % m]
      for (let k = 0; k < RES; k++) {
        const kn = (k + 1) % RES
        pushQuad(out, r0[k], r0[kn], r1[kn], r1[k])
      }
    }

    // Fill end caps for open chains
    if (!closed) {
      const rStart = rings[0]
      const rEnd = rings[m - 1]
      for (let k = 1; k < RES - 1; k++) {
        pushTri(out, rStart[0], rStart[k + 1], rStart[k])
        pushTri(out, rEnd[0], rEnd[k], rEnd[k + 1])
      }
    }
  }
}

/**
 * Convert a Blender-space flat triangle list into a flat-shaded Three.js `BufferGeometry` in glTF +Y-up
 * coordinates `(x_t = x_b, y_t = z_b, z_t = -y_b)` with metre-scale slope-aligned UVs (`apply_slope_uvs`).
 */
function buildBufferGeometryFromBlenderTris(list: TriList): THREE.BufferGeometry | null {
  const src = list.tris
  if (src.length === 0) return null

  const vertCount = src.length / 3
  const positions = new Float32Array(vertCount * 3)
  const normals = new Float32Array(vertCount * 3)
  const uvs = new Float32Array(vertCount * 2)

  let outV = 0
  for (let i = 0; i < src.length; i += 9) {
    const ax = src[i]
    const ay = src[i + 1]
    const az = src[i + 2]
    const bx = src[i + 3]
    const by = src[i + 4]
    const bz = src[i + 5]
    const cx = src[i + 6]
    const cy = src[i + 7]
    const cz = src[i + 8]

    // True face normal in Blender space
    const e1x = bx - ax
    const e1y = by - ay
    const e1z = bz - az
    const e2x = cx - ax
    const e2y = cy - ay
    const e2z = cz - az
    const fnx = e1y * e2z - e1z * e2y
    const fny = e1z * e2x - e1x * e2z
    const fnz = e1x * e2y - e1y * e2x
    const len = Math.hypot(fnx, fny, fnz)
    if (len < 1e-10) continue

    const invLen = 1.0 / len
    const nx = fnx * invLen
    const ny = fny * invLen
    const nz = fnz * invLen

    // Slope-aligned UVs in Blender space (Tree.apply_slope_uvs): U along eave/horizontal, V up slope/vertical
    const h = Math.sqrt(Math.max(nx * nx + ny * ny, 1e-12))
    let ux: number
    let uy: number
    let uz: number
    let vx: number
    let vy: number
    let vz: number
    if (h > 1e-3) {
      const hs = Math.max(h, 1e-4)
      ux = -ny / hs
      uy = nx / hs
      uz = 0.0
      vx = (-nx * nz) / hs
      vy = (-ny * nz) / hs
      vz = h
    } else {
      ux = 1.0
      uy = 0.0
      uz = 0.0
      vx = 0.0
      vy = 1.0
      vz = 0.0
    }

    // Three.js normal: (nx_b, nz_b, -ny_b) — right-handed +Y-up preserves CCW winding!
    const tnx = nx
    const tny = nz
    const tnz = -ny

    const triPts: readonly [number, number, number][] = [
      [ax, ay, az],
      [bx, by, bz],
      [cx, cy, cz]
    ]
    for (let k = 0; k < 3; k++) {
      const [px, py, pz] = triPts[k]
      const pOff = outV * 3
      positions[pOff] = px
      positions[pOff + 1] = pz
      positions[pOff + 2] = -py

      normals[pOff] = tnx
      normals[pOff + 1] = tny
      normals[pOff + 2] = tnz

      const uOff = outV * 2
      uvs[uOff] = px * ux + py * uy + pz * uz
      uvs[uOff + 1] = 1.0 - (px * vx + py * vy + pz * vz)
      outV++
    }
  }

  if (outV === 0) return null

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, outV * 3), 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normals.subarray(0, outV * 3), 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs.subarray(0, outV * 2), 2))
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

/**
 * Generate all pitched-roof geometries (gable, hip, or mansard cap) from a solved {@link GdBuildingLayout}.
 * Returns all-null geometries when `layout.options.roofStyle === 'flat'` or there are no pitched roof cells.
 */
export function buildGdRoofGeometries(
  layout: GdBuildingLayout,
  roofOptions: GdRoofBuildOptions = {}
): GdRoofGeometries {
  const { options: opts, pitchedRoof, eaveEdges, gableEdges, eaveSegments, landmarks } = layout
  if (opts.roofStyle === 'flat' || eaveSegments.length === 0) {
    return { roof: null, ridge: null, gable: null, trim: null, gutter: null }
  }

  const {
    sizeX: NX,
    sizeY: NY,
    sizeZ: NZ,
    cellWidth: W,
    floorHeight: H,
    roofPitch: pitch,
    roofMaxRise: maxRise,
    roofThickness: thickness,
    eaveOverhang: eaveOut,
    rakeOverhang: rakeOut,
    eaveLift
  } = opts

  const nxny = NX * NY
  const hx = (NX - 1) * 0.5
  const halfW = W * 0.5
  const negHw = -halfW
  const slopeM = (pitch * H) / Math.max(W, 1e-4)
  const hasEave = eaveOut > 0.005
  const hasRake = rakeOut > 0.005
  const effRo = hasRake ? rakeOut : 0.0
  const zWallOff = H + eaveLift
  const zEaveOff = zWallOff - eaveOut * slopeM
  const yOut = negHw - eaveOut
  const sVal = capSplitS(pitch, maxRise)
  const coords5 = [-0.5, -0.25, 0.0, 0.25, 0.5].map((c) => remap5(c, sVal))
  const cosK = [1, 0, -1, 0]
  const sinK = [0, 1, 0, -1]

  const roofSurfTris = createTriList()
  const ridgeTris = createTriList()
  const gableTris = createTriList()
  const trimTris = createTriList()
  const gutterSheetTris = createTriList()

  const prAt = (cx: number, cy: number, cz: number): number => {
    if (cx < 0 || cx >= NX || cy < 0 || cy >= NY || cz < 0 || cz >= NZ) return 0
    return pitchedRoof[cx + cy * NX + cz * nxny]
  }

  const riseAt = (wx: number, wy: number, cz: number): number => {
    const rd = evaluateRoofDistance(wx, wy, cz, eaveSegments)
    return riseFromRoofDistance(rd, W, H, pitch, maxRise)
  }

  // ---- 1. Interior 5x5 diagonal-split roof surface (matching build_roof_shell_group) -------------------------
  const gridPts: Vec3[][] = Array.from({ length: 5 }, () => Array<Vec3>(5))

  for (let cz = 0; cz < NZ; cz++) {
    const zOff = cz * nxny
    const zBase = cz * H + H + eaveLift
    for (let cy = 0; cy < NY; cy++) {
      const yOff = zOff + cy * NX
      const cellY = (cy + 0.5) * W
      for (let cx = 0; cx < NX; cx++) {
        if (!pitchedRoof[yOff + cx]) continue
        const cellX = (cx - hx) * W

        for (let iy = 0; iy < 5; iy++) {
          const wy = cellY + coords5[iy] * W
          for (let ix = 0; ix < 5; ix++) {
            const wx = cellX + coords5[ix] * W
            gridPts[iy][ix] = [wx, wy, zBase + riseAt(wx, wy, cz)]
          }
        }

        for (let iy = 0; iy < 4; iy++) {
          const fcY = 0.5 * (coords5[iy] + coords5[iy + 1])
          for (let ix = 0; ix < 4; ix++) {
            const fcX = 0.5 * (coords5[ix] + coords5[ix + 1])
            const v00 = gridPts[iy][ix]
            const v10 = gridPts[iy][ix + 1]
            const v11 = gridPts[iy + 1][ix + 1]
            const v01 = gridPts[iy + 1][ix]
            if (fcX * fcY > 0.0) {
              // Fixed diagonal (v00 - v11)
              pushTri(roofSurfTris, v00, v10, v11)
              pushTri(roofSurfTris, v00, v11, v01)
            } else {
              // Fixed Alternate diagonal (v10 - v01)
              pushTri(roofSurfTris, v00, v10, v01)
              pushTri(roofSurfTris, v10, v11, v01)
            }
          }
        }
      }
    }
  }

  // ---- 2. Eave overhangs, soffits, fascias, and gutters (matching build_eave_side_group) ---------------------
  const gutProfOut = [0.0, 0.0, 0.025, 0.085, 0.11, 0.11]
  const gutProfZ = [0.095, 0.015, 0.0, 0.0, 0.025, 0.095]

  if (hasEave) {
    for (let k = 0; k < 4; k++) {
      const kL = (k + 3) % 4
      const kR = (k + 1) % 4
      const [dxK, dyK] = GD_FACES[k]
      const [dxL, dyL] = GD_FACES[kL]
      const [dxR, dyR] = GD_FACES[kR]
      const cK = cosK[k]
      const sK = sinK[k]

      for (let cz = 0; cz < NZ; cz++) {
        const zOff = cz * nxny
        const cellZ = cz * H
        for (let cy = 0; cy < NY; cy++) {
          const yOff = zOff + cy * NX
          const cellY = (cy + 0.5) * W
          for (let cx = 0; cx < NX; cx++) {
            const i = yOff + cx
            if (!eaveEdges[k][i]) continue
            const cellX = (cx - hx) * W

            const lEave = eaveEdges[kL][i]
            const rEave = eaveEdges[kR][i]
            const lGable = gableEdges[kL][i]
            const rGable = gableEdges[kR][i]
            const lReen = prAt(cx + dxL, cy + dyL, cz) * prAt(cx + dxK + dxL, cy + dyK + dyL, cz)
            const rReen = prAt(cx + dxR, cy + dyR, cz) * prAt(cx + dxK + dxR, cy + dyK + dyR, cz)

            const uwL = -halfW - lGable * effRo
            const uwR = halfW + rGable * effRo
            const uoL = uwL - lEave * eaveOut + lReen * eaveOut
            const uoR = uwR + rEave * eaveOut - rReen * eaveOut
            const mL = lReen - lEave
            const mR = rEave - rReen

            const mapPt = (lx: number, ly: number, lz: number): Vec3 => [
              cellX + lx * cK - ly * sK,
              cellY + lx * sK + ly * cK,
              cellZ + lz
            ]

            // Eave surface quad (+Z outward)
            pushQuad(
              roofSurfTris,
              mapPt(uoL, yOut, zEaveOff),
              mapPt(uoR, yOut, zEaveOff),
              mapPt(uwR, negHw, zWallOff),
              mapPt(uwL, negHw, zWallOff)
            )

            // Soffit box
            const sofYIn = negHw + 0.02
            const sofZBot = zEaveOff - 0.025
            const sofZTop = zEaveOff + 0.01
            pushHexahedron(
              trimTris,
              mapPt(uoL, yOut, sofZBot),
              mapPt(uoR, yOut, sofZBot),
              mapPt(uwR, sofYIn, sofZBot),
              mapPt(uwL, sofYIn, sofZBot),
              mapPt(uoL, yOut, sofZTop),
              mapPt(uoR, yOut, sofZTop),
              mapPt(uwR, sofYIn, sofZTop),
              mapPt(uwL, sofYIn, sofZTop)
            )

            // Fascia box
            const fZBot = zEaveOff - 0.045
            const fZTop = zEaveOff + thickness + 0.015
            const dIn = -0.025
            const dOut = 0.035
            const fLxInL = mL * dIn + uoL - lGable * 0.035
            const fLxInR = mR * dIn + uoR + rGable * 0.035
            const fLxOutL = mL * dOut + uoL - lGable * 0.035
            const fLxOutR = mR * dOut + uoR + rGable * 0.035
            const fYIn = yOut - dIn
            const fYOut = yOut - dOut
            pushHexahedron(
              trimTris,
              mapPt(fLxOutL, fYOut, fZBot),
              mapPt(fLxOutR, fYOut, fZBot),
              mapPt(fLxInR, fYIn, fZBot),
              mapPt(fLxInL, fYIn, fZBot),
              mapPt(fLxOutL, fYOut, fZTop),
              mapPt(fLxOutR, fYOut, fZTop),
              mapPt(fLxInR, fYIn, fZTop),
              mapPt(fLxInL, fYIn, fZTop)
            )

            // Gutter U-channel sheet (6 profile points -> 5 quads, later extruded by 0.015m)
            const gRingL: Vec3[] = []
            const gRingR: Vec3[] = []
            for (let p = 0; p < 6; p++) {
              const gd = 0.035 + gutProfOut[p]
              const glxL = mL * gd + uoL
              const glxR = mR * gd + uoR
              const gly = yOut - gd
              const glz = zEaveOff - 0.015 + gutProfZ[p]
              gRingL.push(mapPt(glxL, gly, glz))
              gRingR.push(mapPt(glxR, gly, glz))
            }
            for (let p = 0; p < 5; p++) {
              pushQuad(gutterSheetTris, gRingL[p], gRingR[p], gRingR[p + 1], gRingL[p + 1])
            }
          }
        }
      }
    }
  }

  // ---- 3. Rake overhangs, sloped bargeboards, and closed gable-end walls (build_rake_gable_group) ------------
  const tuck = Math.min(0.04, thickness * 0.35)
  const bargeSheetTris = createTriList()
  const gableSheetTris = createTriList()

  for (let k = 0; k < 4; k++) {
    const kL = (k + 3) % 4
    const kR = (k + 1) % 4
    const [dxK, dyK] = GD_FACES[k]
    const cK = cosK[k]
    const sK = sinK[k]

    // Collect barge & gable sheets per direction so extrusion direction `bnrm` / `gnrm` is exact
    const dirBargeTris = createTriList()
    const dirGableTris = createTriList()

    for (let cz = 0; cz < NZ; cz++) {
      const zOff = cz * nxny
      const zFloorTop = cz * H + H
      for (let cy = 0; cy < NY; cy++) {
        const yOff = zOff + cy * NX
        const cellY = (cy + 0.5) * W
        for (let cx = 0; cx < NX; cx++) {
          const i = yOff + cx
          if (!gableEdges[k][i]) continue
          const cellX = (cx - hx) * W

          const ble = eaveEdges[kL][i]
          const bre = eaveEdges[kR][i]

          // Evaluate 5 wall-line points and their roof rise
          const wallXY: [number, number][] = []
          const rises: number[] = []
          for (let ui = 0; ui < 5; ui++) {
            const u = coords5[ui]
            const lx = u * W
            const ly = -0.5 * W
            const wx = cellX + lx * cK - ly * sK
            const wy = cellY + lx * sK + ly * cK
            wallXY.push([wx, wy])
            rises.push(riseAt(wx, wy, cz))
          }

          // Rake overhang strip (+Z outward) & sloped bargeboard
          if (hasRake) {
            const innerPts: Vec3[] = []
            const outerPts: Vec3[] = []
            const bargeBot: Vec3[] = []
            const bargeTop: Vec3[] = []

            for (let ui = 0; ui < 5; ui++) {
              const [wx, wy] = wallXY[ui]
              const rz = zFloorTop + rises[ui] + eaveLift
              innerPts.push([wx, wy, rz])
              outerPts.push([wx + dxK * rakeOut, wy + dyK * rakeOut, rz])

              const bu = coords5[ui]
              const extL = bu < -0.49 && ble && hasEave ? 1.0 : 0.0
              const extR = bu > 0.49 && bre && hasEave ? 1.0 : 0.0
              const extTan = (extR - extL) * (eaveOut + 0.035)
              const extDrop = (extL + extR) * (eaveOut + 0.035) * slopeM
              const bzBase = rz - extDrop
              const bx = wx + dxK * (rakeOut + 0.002) + cK * extTan
              const by = wy + dyK * (rakeOut + 0.002) + sK * extTan
              bargeBot.push([bx, by, bzBase - 0.045])
              bargeTop.push([bx, by, bzBase + thickness + 0.015])
            }

            for (let ui = 0; ui < 4; ui++) {
              pushQuad(roofSurfTris, outerPts[ui], outerPts[ui + 1], innerPts[ui + 1], innerPts[ui])
              // Bargeboard sheet faces outward along (dxK, dyK)
              pushQuad(dirBargeTris, bargeBot[ui], bargeBot[ui + 1], bargeTop[ui + 1], bargeTop[ui])
            }
          }

          // Closed gable-end wall sheet (wall line, bottom z = zFloorTop - 0.02, top z = zFloorTop + rise + eaveLift + tuck)
          const gBot: Vec3[] = []
          const gTop: Vec3[] = []
          for (let ui = 0; ui < 5; ui++) {
            const [wx, wy] = wallXY[ui]
            gBot.push([wx, wy, zFloorTop - 0.02])
            gTop.push([wx, wy, zFloorTop + rises[ui] + eaveLift + tuck])
          }
          for (let ui = 0; ui < 4; ui++) {
            // Inward-facing sheet (normal points along gnrm = (-dxK, -dyK) so extruding along gnrm creates solid!)
            pushQuad(dirGableTris, gBot[ui + 1], gBot[ui], gTop[ui], gTop[ui + 1])
          }
        }
      }
    }

    if (dirBargeTris.tris.length > 0) {
      const welded = weldTriangles(dirBargeTris, 0.001)
      extrudeSheetSolid(welded.verts, welded.faces, [dxK * 0.035, dyK * 0.035, 0.0], bargeSheetTris)
    }
    if (dirGableTris.tris.length > 0) {
      const welded = weldTriangles(dirGableTris, 0.002)
      extrudeSheetSolid(welded.verts, welded.faces, [-dxK * 0.14, -dyK * 0.14, 0.0], gableSheetTris)
    }
  }

  // Merge bargeboards into trimTris and gables into gableTris
  for (let i = 0; i < bargeSheetTris.tris.length; i++) trimTris.tris.push(bargeSheetTris.tris[i])
  for (let i = 0; i < gableSheetTris.tris.length; i++) gableTris.tris.push(gableSheetTris.tris[i])

  // ---- 4. Flashing curb plinth under surface-mounted pitched-roof landmarks (build_landmark_group) -----------
  const lmBounds = roofOptions.landmarkUnitBounds
  if (lmBounds && landmarks.length > 0) {
    const curbHx = Math.min(Math.abs(lmBounds.min[0]), Math.abs(lmBounds.max[0]), 0.3)
    const curbHy = Math.min(Math.abs(lmBounds.min[1]), Math.abs(lmBounds.max[1]), 0.3)
    const needsCurb = lmBounds.min[2] > 0.9 && Math.min(curbHx, curbHy) > 0.08
    if (needsCurb) {
      const curbDrop = Math.max(Math.max(curbHx, curbHy) * 1.4 * (pitch * H), 0.22)
      const halfSx = curbHx * 0.9 * W
      const halfSy = curbHy * 0.9 * W
      for (let li = 0; li < landmarks.length; li++) {
        const lm = landmarks[li]
        const [bx, by, bz] = lm.blenderPosition
        const zTop = bz + H + 0.02
        const zBot = zTop - curbDrop
        pushHexahedron(
          trimTris,
          [bx - halfSx, by - halfSy, zBot],
          [bx + halfSx, by - halfSy, zBot],
          [bx + halfSx, by + halfSy, zBot],
          [bx - halfSx, by + halfSy, zBot],
          [bx - halfSx, by - halfSy, zTop],
          [bx + halfSx, by - halfSy, zTop],
          [bx + halfSx, by + halfSy, zTop],
          [bx - halfSx, by + halfSy, zTop]
        )
      }
    }
  }

  // ---- 5. Weld roof surface, build ridge/hip caps, extrude roof slab & gutters -------------------------------
  const roofSolidTris = createTriList()
  if (roofSurfTris.tris.length > 0) {
    const weldedSurf = weldTriangles(roofSurfTris, 0.004)
    buildRidgeAndHipCaps(weldedSurf.verts, weldedSurf.faces, thickness + 0.01, ridgeTris)
    extrudeSheetSolid(weldedSurf.verts, weldedSurf.faces, [0.0, 0.0, thickness], roofSolidTris)
  }

  const gutterSolidTris = createTriList()
  if (gutterSheetTris.tris.length > 0) {
    const weldedGut = weldTriangles(gutterSheetTris, 0.002)
    extrudeSheetAlongNormals(weldedGut.verts, weldedGut.faces, 0.015, gutterSolidTris)
  }

  return {
    roof: buildBufferGeometryFromBlenderTris(roofSolidTris),
    ridge: buildBufferGeometryFromBlenderTris(ridgeTris),
    gable: buildBufferGeometryFromBlenderTris(gableTris),
    trim: buildBufferGeometryFromBlenderTris(trimTris),
    gutter: buildBufferGeometryFromBlenderTris(gutterSolidTris)
  }
}
