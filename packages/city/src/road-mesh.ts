import { ROAD_SURFACES, type RoadEdge, type RoadGraph, type RoadType } from './graph.ts'
import { MeshBuilder, type MeshData } from './mesh-builder.ts'
import type { Vec2 } from './polygon.ts'
import type { RoadProfile } from './terrain.ts'

/** Vertex attributes of road geometry. `road` = (half carriageway width, class, surface, part). */
export const ROAD_VERTEX = {
  /** Position relative to the settlement centre. */
  position: 3,
  /** Normal. */
  normal: 3,
  /** Metres across from the centreline (or up a vertical face), metres along the road. */
  uv: 2,
  /** Half carriageway width, class 0..2, surface 0..3, part. */
  road: 4
} as const

/** Road part codes (`road.w`). */
export const ROAD_PARTS = {
  /** Driving surface (markings on asphalt). */
  carriageway: 0,
  /** Sidewalk top (paving slabs). */
  sidewalk: 1,
  /** Kerb faces and verges. */
  kerb: 2,
  /** Bridge decks, parapets and piers. */
  concrete: 3,
  /** Junction surfaces (no longitudinal markings). */
  junction: 4
} as const

// Internal asphalt marking sub-parts (treated as `junction` base surface by `RoadSurface`, overlaid in `road-material.ts`).
const PART_CROSSWALK = 5
const PART_STOPBAR_A = 6 // approach towards edge.a (driving b -> a, right lane lat < 0)
const PART_STOPBAR_B = 7 // approach towards edge.b (driving a -> b, right lane lat > 0)

const TYPE_INDEX: Record<RoadType, number> = { primary: 0, secondary: 1, minor: 2 }

/** Road geometry proportions. */
export interface RoadGeometryOptions {
  /** Kerb height (sidewalk above carriageway), metres. */
  kerbHeight: number
  /** Surface height above the graded centreline, metres. */
  offset: number
  /** Bridge deck thickness, metres. */
  deckThickness: number
  /** Distance between bridge piers, metres. */
  pierSpacing: number
}

type P3 = [number, number, number]

interface JunctionArm {
  edge: RoadEdge
  isA: boolean
  theta: number
  ux: number
  uz: number
  rx: number // right-hand normal walking outward from node: (-uz, ux)
  rz: number
  lx: number // left-hand normal walking outward from node: (uz, -ux)
  lz: number
  hw: number
  sw: number
  len: number
  maxTrim: number
  trim: number
}

interface CornerPoint {
  x: number
  y: number
  z: number
  nx: number // outward normal into the sidewalk / block
  nz: number
  sw: number
  hw: number
  s: number // arc distance along the corner
}

interface CornerPlan {
  // Tangent distance along arm k and arm kNext before rounding (<= maxTrim)
  tA: number
  tB: number
  kind: 'fillet' | 'bevel' | 'straight' | 'reflex'
  cx: number
  cz: number
  R: number
  ang0: number
  sweep: number
  dTheta: number
  hasSw: boolean
}

/**
 * Builds every road surface of a graph as one mesh, relative to `origin`: carriageways following
 * their graded profiles with crosswalks and stop bars at urban junctions, raised sidewalks with
 * adaptive kerb/verge skirts down into `ground`, curb-filleted intersections and bends with
 * continuous sidewalks, and bridges as decks with parapets standing on piers down to `ground`.
 * `uv` = (metres across from the centreline, metres along the road), for markings and wear.
 */
export function roadGeometry(
  graph: RoadGraph,
  profiles: RoadProfile[],
  origin: Vec2,
  ground: (x: number, z: number) => number,
  o: RoadGeometryOptions
): MeshData {
  const m = new MeshBuilder(ROAD_VERTEX)
  const [ox, oz] = origin
  const { nodes, edges } = graph

  const yEdgeAt = (e: RoadEdge, s: number): number => {
    const pts = profiles[e.id].points
    const len = Math.max(1e-6, graph.length(e.id))
    const f = Math.min(1, Math.max(0, s / len)) * (pts.length - 1)
    const i = Math.min(pts.length - 2, Math.floor(f))
    return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * (f - i)
  }

  const skirtFloor = (wx: number, wz: number, yy: number): number => {
    const g = ground(wx, wz)
    const minG = Number.isFinite(g) ? Math.max(yy - 8, g - 0.5) : yy - 0.65
    return Math.min(yy - 0.55, minG)
  }

  // Per-edge trim distances at node a (`trimA[e.id]`) and node b (`trimB[e.id]`).
  const trimA = new Float64Array(edges.length)
  const trimB = new Float64Array(edges.length)

  interface NodePlan {
    arms: JunctionArm[]
    corners: CornerPlan[]
  }
  const nodePlans: (NodePlan | null)[] = new Array(nodes.length).fill(null)

  for (const n of nodes) {
    if (n.edges.length < 2) continue
    if (n.edges.length === 2) {
      const [e1, e2] = n.edges.map((id) => edges[id])
      const a = nodes[graph.other(e1.id, n.id)]
      const b = nodes[graph.other(e2.id, n.id)]
      const l1 = Math.hypot(a.x - n.x, a.z - n.z) || 1
      const l2 = Math.hypot(b.x - n.x, b.z - n.z) || 1
      const cos = ((a.x - n.x) * (b.x - n.x) + (a.z - n.z) * (b.z - n.z)) / (l1 * l2)
      const bridgePair = e1.bridge || e2.bridge
      if (
        (cos < -0.996 && e1.width === e2.width && e1.sidewalk === e2.sidewalk && e1.surface === e2.surface) ||
        (bridgePair && cos < -0.94 && e1.width === e2.width)
      ) {
        continue
      }
    }

    const arms: JunctionArm[] = n.edges
      .map((eid) => {
        const edge = edges[eid]
        const isA = edge.a === n.id
        const far = nodes[isA ? edge.b : edge.a]
        const len = Math.max(1e-3, Math.hypot(far.x - n.x, far.z - n.z))
        const ux = (far.x - n.x) / len
        const uz = (far.z - n.z) / len
        const hw = edge.width / 2
        const sw = edge.sidewalk
        const maxTrim = edge.bridge ? Math.min(len * 0.25, hw * 0.8) : len * 0.42
        return {
          edge,
          isA,
          theta: Math.atan2(uz, ux),
          ux,
          uz,
          rx: -uz,
          rz: ux,
          lx: uz,
          lz: -ux,
          hw,
          sw,
          len,
          maxTrim,
          trim: 0
        }
      })
      .sort((p, q) => p.theta - q.theta)

    const deg = arms.length
    const corners: CornerPlan[] = []
    for (let k = 0; k < deg; k++) {
      const a0 = arms[k]
      const a1 = arms[(k + 1) % deg]
      let dTheta = a1.theta - a0.theta
      if (dTheta <= 0) dTheta += Math.PI * 2
      const hasSw = a0.sw > 0 || a1.sw > 0

      if (dTheta < Math.PI - 0.08) {
        const sinD = Math.sin(dTheta)
        const cosD = Math.cos(dTheta)
        const maxSw = Math.max(a0.sw, a1.sw)
        const rBase = hasSw ? Math.max(maxSw + 0.45, Math.min(a0.hw, a1.hw) * 0.55) : 1.5
        const rDes = Math.min(4.5, Math.max(deg === 2 ? 1.5 : 1.8, deg === 2 ? Math.min(2.6, rBase) : rBase))

        const t0Base = (a1.hw + a0.hw * cosD) / sinD
        const t1Base = (a0.hw + a1.hw * cosD) / sinD
        const factor = (1 + cosD) / sinD
        const rMax0 = factor > 1e-6 ? (a0.maxTrim - t0Base) / factor : rDes
        const rMax1 = factor > 1e-6 ? (a1.maxTrim - t1Base) / factor : rDes
        const rEff = Math.min(rDes, rMax0, rMax1)

        if (rEff >= 0.4) {
          const tA = Math.max(0, t0Base + rEff * factor)
          const tB = Math.max(0, t1Base + rEff * factor)
          const cx = n.x + (a0.hw + rEff) * a0.rx + tA * a0.ux
          const cz = n.z + (a0.hw + rEff) * a0.rz + tA * a0.uz
          const ang0 = Math.atan2(-a0.rz, -a0.rx)
          const sweep = -(Math.PI - dTheta)
          corners.push({ tA, tB, kind: 'fillet', cx, cz, R: rEff, ang0, sweep, dTheta, hasSw })
        } else {
          const tA = Math.min(a0.maxTrim, Math.max(0, t0Base))
          const tB = Math.min(a1.maxTrim, Math.max(0, t1Base))
          corners.push({ tA, tB, kind: 'bevel', cx: 0, cz: 0, R: 0, ang0: 0, sweep: 0, dTheta, hasSw })
        }
      } else if (dTheta <= Math.PI + 0.08) {
        corners.push({ tA: 0, tB: 0, kind: 'straight', cx: 0, cz: 0, R: 0, ang0: 0, sweep: 0, dTheta, hasSw })
      } else {
        const ang0 = Math.atan2(a0.rz, a0.rx)
        const sweep = dTheta - Math.PI
        corners.push({ tA: 0, tB: 0, kind: 'reflex', cx: n.x, cz: n.z, R: 0, ang0, sweep, dTheta, hasSw })
      }
    }

    for (let k = 0; k < deg; k++) {
      const cRight = corners[k]
      const cLeft = corners[(k - 1 + deg) % deg]
      const arm = arms[k]
      arm.trim = Math.min(arm.maxTrim, Math.max(cRight.tA, cLeft.tB))
      if (arm.isA) trimA[arm.edge.id] = arm.trim
      else trimB[arm.edge.id] = arm.trim
    }

    nodePlans[n.id] = { arms, corners }
  }

  // 1. Straight road spans between node trims.
  for (const e of edges) {
    const pts = profiles[e.id].points
    const a = nodes[e.a],
      b = nodes[e.b]
    const len = graph.length(e.id)
    if (len < 1e-3) continue
    const ta = trimA[e.id],
      tb = trimB[e.id]
    const usable = len - ta - tb
    if (usable <= 0.05) continue
    const ux = (b.x - a.x) / len,
      uz = (b.z - a.z) / len
    const lx = -uz,
      lz = ux

    const stationsAt = (s0: number, s1: number) => {
      const out: { s: number; y: number }[] = [{ s: s0, y: yEdgeAt(e, s0) }]
      for (let i = 1; i < pts.length - 1; i++) {
        const s = (i / (pts.length - 1)) * len
        if (s > s0 + 0.35 && s < s1 - 0.35) out.push({ s, y: pts[i][1] })
      }
      out.push({ s: s1, y: yEdgeAt(e, s1) })
      return out
    }

    const hw = e.width / 2,
      sw = e.sidewalk
    const kerb = sw > 0 ? o.kerbHeight : 0
    const ti = TYPE_INDEX[e.type],
      si = ROAD_SURFACES.indexOf(e.surface)
    const W = hw + sw

    // Determine crosswalk & stop-bar spans at urban paved intersections (degree >= 3).
    const urbanPaved = !e.bridge && e.surface === 'asphalt' && sw > 0
    const jA = urbanPaved && a.edges.length >= 3
    const jB = urbanPaved && b.edges.length >= 3
    const cwGap = 0.35
    const cwLen = 2.5
    const stopGap = 0.9
    const stopLen = 0.5
    const wantCwA = jA && usable >= (jB ? 8.2 : 4.2)
    const wantCwB = jB && usable >= (wantCwA ? 8.2 : 4.2)
    const wantStopA = wantCwA && usable >= (wantCwB ? 11.2 : 5.6)
    const wantStopB = wantCwB && usable >= (wantStopA ? 11.2 : 5.6)

    const cwSpans: [number, number, number][] = []
    let cursor = ta
    if (wantCwA) {
      const cw0 = ta + cwGap,
        cw1 = cw0 + cwLen
      cwSpans.push([cursor, cw0, ROAD_PARTS.carriageway])
      cwSpans.push([cw0, cw1, PART_CROSSWALK])
      cursor = cw1
      if (wantStopA) {
        const sb0 = cw1 + stopGap,
          sb1 = sb0 + stopLen
        cwSpans.push([cursor, sb0, ROAD_PARTS.carriageway])
        cwSpans.push([sb0, sb1, PART_STOPBAR_A])
        cursor = sb1
      }
    }
    const endStart = wantCwB ? len - tb - cwGap - cwLen - (wantStopB ? stopGap + stopLen : 0) : len - tb
    if (endStart > cursor + 1e-3) cwSpans.push([cursor, endStart, ROAD_PARTS.carriageway])
    if (wantCwB) {
      let cB = endStart
      if (wantStopB) {
        const sb0 = cB,
          sb1 = sb0 + stopLen
        cwSpans.push([sb0, sb1, PART_STOPBAR_B])
        cB = sb1 + stopGap
        cwSpans.push([sb1, cB, ROAD_PARTS.carriageway])
      }
      const cw0 = cB,
        cw1 = cw0 + cwLen
      cwSpans.push([cw0, cw1, PART_CROSSWALK])
      cwSpans.push([cw1, len - tb, ROAD_PARTS.carriageway])
    }

    for (const [s0, s1, part] of cwSpans) {
      if (s1 - s0 <= 1e-3) continue
      const stSpan = stationsAt(s0, s1)
      emitStrip(m, stSpan, a.x, a.z, ux, uz, lx, lz, ox, oz, o.offset, hw, ti, si, -hw, 0, hw, 0, 0, part)
    }

    // Sidewalks, kerbs, parapets, and adaptive ground skirts along the full trimmed span.
    const st = stationsAt(ta, len - tb)
    for (const side of [-1, 1]) {
      if (sw > 0) {
        emitStrip(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          0,
          side * hw,
          0,
          side * hw,
          kerb,
          -side,
          ROAD_PARTS.kerb
        )
        emitStrip(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          0,
          side * hw,
          kerb,
          side * W,
          kerb,
          0,
          ROAD_PARTS.sidewalk
        )
      }
      if (e.bridge) {
        emitStrip(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          0,
          side * W,
          kerb - o.deckThickness,
          side * W,
          kerb,
          side,
          ROAD_PARTS.concrete
        )
        const inner = side * (W - 0.3)
        emitStrip(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          0,
          side * W,
          kerb,
          side * W,
          kerb + 1,
          side,
          ROAD_PARTS.concrete
        )
        emitStrip(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          0,
          inner,
          kerb,
          inner,
          kerb + 1,
          -side,
          ROAD_PARTS.concrete
        )
        emitStrip(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          0,
          inner,
          kerb + 1,
          side * W,
          kerb + 1,
          0,
          ROAD_PARTS.concrete
        )
      } else if (sw > 0) {
        // Adaptive vertical kerb skirt reaching into terrain.
        emitAdaptiveSkirt(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          0,
          side * W,
          kerb,
          side * W,
          side,
          ROAD_PARTS.kerb,
          skirtFloor
        )
      } else {
        // Rural verge skirt sloping outward into the terrain with the road's own surface.
        emitAdaptiveSkirt(
          m,
          st,
          a.x,
          a.z,
          ux,
          uz,
          lx,
          lz,
          ox,
          oz,
          o.offset,
          hw,
          ti,
          si,
          side * hw,
          0,
          side * (hw + 0.55),
          0,
          ROAD_PARTS.carriageway,
          skirtFloor
        )
      }
    }
    if (e.bridge) {
      emitStrip(
        m,
        st,
        a.x,
        a.z,
        ux,
        uz,
        lx,
        lz,
        ox,
        oz,
        o.offset,
        hw,
        ti,
        0,
        -W,
        -o.deckThickness,
        W,
        -o.deckThickness,
        2,
        ROAD_PARTS.concrete
      )
      const piers = Math.floor(len / o.pierSpacing)
      for (let i = 1; i <= piers; i++) {
        const s = (i / (piers + 1)) * len
        const y = yEdgeAt(e, s) + o.offset - o.deckThickness
        const cx = a.x + ux * s,
          cz = a.z + uz * s
        const g = ground(cx, cz) - 1
        if (y - g < 1) continue
        m.set('road', hw, ti, 0, ROAD_PARTS.concrete)
        pier(m, cx - ox, cz - oz, ux, uz, 1.4, W * 1.2, g, y)
      }
    }
  }

  // 2. Curb-filleted junctions, continuous corner sidewalks, and bends.
  for (const n of nodes) {
    const plan = nodePlans[n.id]
    if (!plan) continue
    const { arms, corners } = plan
    const deg = arms.length

    let bestSurf = ROAD_SURFACES.length - 1,
      maxHw = 0,
      bestType = 2
    for (const arm of arms) {
      bestSurf = Math.min(bestSurf, ROAD_SURFACES.indexOf(arm.edge.surface))
      maxHw = Math.max(maxHw, arm.hw)
      bestType = Math.min(bestType, TYPE_INDEX[arm.edge.type])
    }

    const armY = arms.map((arm) => yEdgeAt(arm.edge, arm.isA ? arm.trim : arm.len - arm.trim) + o.offset)
    const centerY = n.y + o.offset
    // Road surface of an arm beside (x, z): its profile at the point's distance along the arm, clamped to the
    // junction. Corner kerbs blend the two arms' surfaces, so a crest or a dip at the node is not cut by a chord
    // between the arms' trim heights (which would sag the corner below the ground flattened under the roads).
    const armSurfaceAt = (arm: JunctionArm, x: number, z: number) => {
      const along = Math.min(arm.trim, Math.max(0, (x - n.x) * arm.ux + (z - n.z) * arm.uz))
      return yEdgeAt(arm.edge, arm.isA ? along : arm.len - along) + o.offset
    }
    const cornerY = (a0: JunctionArm, a1: JunctionArm, x: number, z: number, t: number) =>
      armSurfaceAt(a0, x, z) * (1 - t) + armSurfaceAt(a1, x, z) * t
    const ringPts: [number, number, number][] = []

    for (let k = 0; k < deg; k++) {
      const a0 = arms[k]
      const a1 = arms[(k + 1) % deg]
      const c = corners[k]
      const y0 = armY[k]
      const y1 = armY[(k + 1) % deg]

      // Cross-section across arm k at its trim line: left kerb -> right kerb.
      if (k === 0) {
        ringPts.push([n.x + a0.ux * a0.trim + a0.lx * a0.hw, y0, n.z + a0.uz * a0.trim + a0.lz * a0.hw])
      }
      ringPts.push([n.x + a0.ux * a0.trim + a0.rx * a0.hw, y0, n.z + a0.uz * a0.trim + a0.rz * a0.hw])

      // Build inner kerb curve points for sector k (right side of a0 -> left side of a1).
      const kerbCurve: CornerPoint[] = []
      const pushKerb = (x: number, y: number, z: number, nx: number, nz: number, sw: number, hw: number) => {
        const last = kerbCurve[kerbCurve.length - 1]
        if (last && Math.hypot(x - last.x, z - last.z) < 1e-4) return
        const s = last ? last.s + Math.hypot(x - last.x, z - last.z) : 0
        kerbCurve.push({ x, y, z, nx, nz, sw, hw, s })
      }

      const startX = n.x + a0.ux * a0.trim + a0.rx * a0.hw
      const startZ = n.z + a0.uz * a0.trim + a0.rz * a0.hw
      const endX = n.x + a1.ux * a1.trim + a1.lx * a1.hw
      const endZ = n.z + a1.uz * a1.trim + a1.lz * a1.hw

      pushKerb(startX, y0, startZ, a0.rx, a0.rz, a0.sw, a0.hw)

      if (c.kind === 'fillet') {
        const segs = deg === 2 ? 4 : 6
        for (let i = 0; i <= segs; i++) {
          const t = i / segs
          const ang = c.ang0 + c.sweep * t
          const px = c.cx + Math.cos(ang) * c.R
          const pz = c.cz + Math.sin(ang) * c.R
          const y = cornerY(a0, a1, px, pz, t)
          pushKerb(px, y, pz, -Math.cos(ang), -Math.sin(ang), a0.sw + (a1.sw - a0.sw) * t, a0.hw + (a1.hw - a0.hw) * t)
        }
      } else if (c.kind === 'bevel') {
        const tx0 = n.x + a0.ux * c.tA + a0.rx * a0.hw
        const tz0 = n.z + a0.uz * c.tA + a0.rz * a0.hw
        const tx1 = n.x + a1.ux * c.tB + a1.lx * a1.hw
        const tz1 = n.z + a1.uz * c.tB + a1.lz * a1.hw
        const bx = tx1 - tx0,
          bz = tz1 - tz0
        const bl = Math.hypot(bx, bz) || 1
        // Outward normal of chord (tx0 -> tx1) away from junction center n:
        let bnx = bz / bl,
          bnz = -bx / bl
        if ((tx0 - n.x) * bnx + (tz0 - n.z) * bnz < 0) {
          bnx = -bnx
          bnz = -bnz
        }
        pushKerb(tx0, cornerY(a0, a1, tx0, tz0, 0.25), tz0, bnx, bnz, a0.sw, a0.hw)
        pushKerb(tx1, cornerY(a0, a1, tx1, tz1, 0.75), tz1, bnx, bnz, a1.sw, a1.hw)
      } else if (c.kind === 'straight') {
        const midX = n.x + (a0.rx * a0.hw + a1.lx * a1.hw) * 0.5
        const midZ = n.z + (a0.rz * a0.hw + a1.lz * a1.hw) * 0.5
        const mnx = (a0.rx + a1.lx) * 0.5,
          mnz = (a0.rz + a1.lz) * 0.5
        const ml = Math.hypot(mnx, mnz) || 1
        pushKerb(
          midX,
          cornerY(a0, a1, midX, midZ, 0.5),
          midZ,
          mnx / ml,
          mnz / ml,
          (a0.sw + a1.sw) * 0.5,
          (a0.hw + a1.hw) * 0.5
        )
      } else {
        // Reflex outside corner: wrap cleanly around node n.
        const segs = Math.max(2, Math.ceil((c.sweep / Math.PI) * 6))
        for (let i = 0; i <= segs; i++) {
          const t = i / segs
          const ang = c.ang0 + c.sweep * t
          const r = a0.hw + (a1.hw - a0.hw) * t
          const px = n.x + Math.cos(ang) * r
          const pz = n.z + Math.sin(ang) * r
          const y = cornerY(a0, a1, px, pz, t)
          pushKerb(px, y, pz, Math.cos(ang), Math.sin(ang), a0.sw + (a1.sw - a0.sw) * t, r)
        }
      }

      pushKerb(endX, y1, endZ, a1.lx, a1.lz, a1.sw, a1.hw)

      // Add interior corner points to junction asphalt polygon, then step across arm k+1's entrance.
      for (let i = 1; i < kerbCurve.length - 1; i++) ringPts.push([kerbCurve[i].x, kerbCurve[i].y, kerbCurve[i].z])
      ringPts.push([endX, y1, endZ])

      // Emit corner kerbs, continuous curved sidewalks, and adaptive skirts along kerbCurve.
      if (kerbCurve.length >= 2 && !(a0.edge.bridge && a1.edge.bridge)) {
        const tiCorner = Math.min(TYPE_INDEX[a0.edge.type], TYPE_INDEX[a1.edge.type])
        const siCorner = Math.min(ROAD_SURFACES.indexOf(a0.edge.surface), ROAD_SURFACES.indexOf(a1.edge.surface))
        if (c.hasSw) {
          emitCornerSidewalk(m, kerbCurve, c, a0, a1, n.x, n.z, ox, oz, o.kerbHeight, tiCorner, skirtFloor)
        } else {
          emitCornerVerge(m, kerbCurve, ox, oz, tiCorner, siCorner, skirtFloor)
        }
      }
    }

    // Fan junction asphalt polygon from node center (guaranteed star-shaped in polar order).
    if (ringPts.length >= 3) {
      m.set('road', maxHw, bestType, bestSurf, ROAD_PARTS.junction)
      m.set('normal', 0, 1, 0)
      const cIdx = m.vertex(n.x - ox, centerY, n.z - oz, 0, 0)
      const rIdx = ringPts.map(([px, py, pz]) => m.vertex(px - ox, py, pz - oz, px - n.x, pz - n.z))
      for (let i = 0; i < ringPts.length; i++) {
        const j = (i + 1) % ringPts.length
        const p = ringPts[i],
          q = ringPts[j]
        // Up component of (p - n) × (q - n): wind each fan triangle counter-clockwise seen from above (front face up).
        const ny = (p[2] - n.z) * (q[0] - n.x) - (p[0] - n.x) * (q[2] - n.z)
        if (ny >= 0) m.triangle(cIdx, rIdx[i], rIdx[j])
        else m.triangle(cIdx, rIdx[j], rIdx[i])
      }
    }
  }

  return m.build()
}

function emitStrip(
  m: MeshBuilder,
  st: { s: number; y: number }[],
  ax: number,
  az: number,
  ux: number,
  uz: number,
  lx: number,
  lz: number,
  ox: number,
  oz: number,
  offset: number,
  hw: number,
  ti: number,
  si: number,
  l0: number,
  d0: number,
  l1: number,
  d1: number,
  facing: number,
  part: number
) {
  m.set('road', hw, ti, si, part)
  const vertical = facing === 1 || facing === -1
  const rows: number[] = []
  for (let i = 0; i < st.length; i++) {
    const { s: sa, y } = st[i]
    const yy = y + offset
    if (vertical) m.set('normal', lx * facing, 0, lz * facing)
    else {
      const j = Math.min(st.length - 1, i + 1),
        k = Math.max(0, i - 1)
      const g = (st[j].y - st[k].y) / Math.max(1e-3, st[j].s - st[k].s)
      const sg = facing === 2 ? -1 : 1
      const l = Math.hypot(g, 1)
      m.set('normal', (-ux * g * sg) / l, sg / l, (-uz * g * sg) / l)
    }
    const u0 = vertical ? d0 : l0,
      u1 = vertical ? d1 : l1
    rows.push(m.vertex(ax + ux * sa + lx * l0 - ox, yy + d0, az + uz * sa + lz * l0 - oz, u0, sa))
    m.vertex(ax + ux * sa + lx * l1 - ox, yy + d1, az + uz * sa + lz * l1 - oz, u1, sa)
  }
  const want: P3 = vertical ? [lx * facing, 0, lz * facing] : facing === 2 ? [0, -1, 0] : [0, 1, 0]
  const e1: P3 = [lx * (l1 - l0), d1 - d0, lz * (l1 - l0)],
    e2: P3 = [ux, 0, uz]
  const n: P3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
  const flip = n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0
  for (let i = 0; i < rows.length - 1; i++) {
    const p0 = rows[i],
      p1 = rows[i] + 1,
      q0 = rows[i + 1],
      q1 = rows[i + 1] + 1
    if (flip) m.triangle(p0, q0, p1).triangle(p1, q0, q1)
    else m.triangle(p0, p1, q0).triangle(p1, q1, q0)
  }
}

function emitAdaptiveSkirt(
  m: MeshBuilder,
  st: { s: number; y: number }[],
  ax: number,
  az: number,
  ux: number,
  uz: number,
  lx: number,
  lz: number,
  ox: number,
  oz: number,
  offset: number,
  hw: number,
  ti: number,
  si: number,
  lTop: number,
  dTop: number,
  lBot: number,
  facing: number,
  part: number,
  skirtFloor: (wx: number, wz: number, yy: number) => number
) {
  m.set('road', hw, ti, si, part)
  const vertical = facing === 1 || facing === -1
  for (let i = 0; i < st.length - 1; i++) {
    const sa = st[i].s,
      sb = st[i + 1].s
    const yya = st[i].y + offset,
      yyb = st[i + 1].y + offset
    const xta = ax + ux * sa + lx * lTop,
      zta = az + uz * sa + lz * lTop
    const xtb = ax + ux * sb + lx * lTop,
      ztb = az + uz * sb + lz * lTop
    const xba = ax + ux * sa + lx * lBot,
      zba = az + uz * sa + lz * lBot
    const xbb = ax + ux * sb + lx * lBot,
      zbb = az + uz * sb + lz * lBot
    const fba = skirtFloor(xba, zba, yya)
    const fbb = skirtFloor(xbb, zbb, yyb)
    const hint: P3 = vertical
      ? [lx * facing, 0, lz * facing]
      : [lx * Math.sign(lBot) * 0.45, 0.89, lz * Math.sign(lBot) * 0.45]
    const p: P3[] = [
      [xta - ox, yya + dTop, zta - oz],
      [xba - ox, fba, zba - oz],
      [xbb - ox, fbb, zbb - oz],
      [xtb - ox, yyb + dTop, ztb - oz]
    ]
    const uvs = vertical ? [dTop, sa, fba - yya, sa, fbb - yyb, sb, dTop, sb] : [lTop, sa, lBot, sa, lBot, sb, lTop, sb]
    quad(m, p, uvs, hint)
  }
}

function emitCornerSidewalk(
  m: MeshBuilder,
  pts: CornerPoint[],
  c: CornerPlan,
  a0: JunctionArm,
  a1: JunctionArm,
  nx: number,
  nz: number,
  ox: number,
  oz: number,
  kerbH: number,
  ti: number,
  skirtFloor: (wx: number, wz: number, yy: number) => number
) {
  // Compute outer sidewalk coordinates for each inner kerb point.
  // When a convex fillet radius is smaller than sidewalk width, converge smoothly to the outer miter point.
  let miterX = 0,
    miterZ = 0,
    useMiter = false
  if (c.kind === 'fillet' && c.R <= Math.max(a0.sw, a1.sw) + 0.1) {
    const sinD = Math.sin(c.dTheta)
    const cosD = Math.cos(c.dTheta)
    if (Math.abs(sinD) > 0.08) {
      const tM = (a1.hw + a1.sw + (a0.hw + a0.sw) * cosD) / sinD
      if (tM >= -0.5 && tM <= a0.maxTrim + 2) {
        miterX = nx + (a0.hw + a0.sw) * a0.rx + tM * a0.ux
        miterZ = nz + (a0.hw + a0.sw) * a0.rz + tM * a0.uz
        useMiter = true
      }
    }
  }

  const outPts: [number, number, number][] = pts.map((pt, idx) => {
    if (useMiter && idx > 0 && idx < pts.length - 1 && c.R <= pt.sw + 0.05) {
      return [miterX, pt.y + kerbH, miterZ]
    }
    return [pt.x + pt.nx * pt.sw, pt.y + kerbH, pt.z + pt.nz * pt.sw]
  })

  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i],
      q = pts[i + 1]
    const op = outPts[i],
      oq = outPts[i + 1]
    const avgHw = (p.hw + q.hw) * 0.5
    const inNx = -(p.nx + q.nx) * 0.5,
      inNz = -(p.nz + q.nz) * 0.5
    const inL = Math.hypot(inNx, inNz) || 1
    const inward: P3 = [inNx / inL, 0, inNz / inL]

    // 1. Inner kerb wall (facing into carriageway).
    m.set('road', avgHw, ti, 0, ROAD_PARTS.kerb)
    quad(
      m,
      [
        [p.x - ox, p.y, p.z - oz],
        [p.x - ox, p.y + kerbH, p.z - oz],
        [q.x - ox, q.y + kerbH, q.z - oz],
        [q.x - ox, q.y, q.z - oz]
      ],
      [0, p.s, kerbH, p.s, kerbH, q.s, 0, q.s],
      inward
    )

    // 2. Sidewalk top surface (continuous around the corner).
    m.set('road', avgHw, ti, 0, ROAD_PARTS.sidewalk)
    const oSame = Math.hypot(oq[0] - op[0], oq[2] - op[2]) < 1e-4
    if (oSame) {
      triOriented(
        m,
        [p.x - ox, p.y + kerbH, p.z - oz],
        [op[0] - ox, op[1], op[2] - oz],
        [q.x - ox, q.y + kerbH, q.z - oz],
        [p.hw, p.s, p.hw + p.sw, (p.s + q.s) * 0.5, q.hw, q.s],
        [0, 1, 0]
      )
    } else {
      quad(
        m,
        [
          [p.x - ox, p.y + kerbH, p.z - oz],
          [op[0] - ox, op[1], op[2] - oz],
          [oq[0] - ox, oq[1], oq[2] - oz],
          [q.x - ox, q.y + kerbH, q.z - oz]
        ],
        [p.hw, p.s, p.hw + p.sw, p.s, q.hw + q.sw, q.s, q.hw, q.s],
        [0, 1, 0]
      )

      // 3. Adaptive outer kerb skirt down into terrain.
      m.set('road', avgHw, ti, 0, ROAD_PARTS.kerb)
      const fb0 = skirtFloor(op[0], op[2], p.y)
      const fb1 = skirtFloor(oq[0], oq[2], q.y)
      quad(
        m,
        [
          [op[0] - ox, fb0, op[2] - oz],
          [op[0] - ox, op[1], op[2] - oz],
          [oq[0] - ox, oq[1], oq[2] - oz],
          [oq[0] - ox, fb1, oq[2] - oz]
        ],
        [fb0 - p.y, p.s, kerbH, p.s, kerbH, q.s, fb1 - q.y, q.s],
        [-inward[0], 0, -inward[2]]
      )
    }
  }
}

function emitCornerVerge(
  m: MeshBuilder,
  pts: CornerPoint[],
  ox: number,
  oz: number,
  ti: number,
  si: number,
  skirtFloor: (wx: number, wz: number, yy: number) => number
) {
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i],
      q = pts[i + 1]
    const avgHw = (p.hw + q.hw) * 0.5
    m.set('road', avgHw, ti, si, ROAD_PARTS.carriageway)
    const opx = p.x + p.nx * 0.55,
      opz = p.z + p.nz * 0.55
    const oqx = q.x + q.nx * 0.55,
      oqz = q.z + q.nz * 0.55
    const fb0 = skirtFloor(opx, opz, p.y)
    const fb1 = skirtFloor(oqx, oqz, q.y)
    const outX = (p.nx + q.nx) * 0.5,
      outZ = (p.nz + q.nz) * 0.5
    const outL = Math.hypot(outX, outZ) || 1
    quad(
      m,
      [
        [p.x - ox, p.y, p.z - oz],
        [opx - ox, fb0, opz - oz],
        [oqx - ox, fb1, oqz - oz],
        [q.x - ox, q.y, q.z - oz]
      ],
      [p.hw, p.s, p.hw + 0.55, p.s, q.hw + 0.55, q.s, q.hw, q.s],
      [(outX / outL) * 0.45, 0.89, (outZ / outL) * 0.45]
    )
  }
}

/** How far triangle (a, b, c), wound as given, faces along `hint` (its doubled area times the cosine). */
function facing(a: P3, b: P3, c: P3, hint: P3): number {
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
  return n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2]
}

function triOriented(m: MeshBuilder, a: P3, b: P3, c: P3, uvs: number[], hint: P3) {
  if (facing(a, b, c, hint) < 0) {
    m.tri([a, c, b], [uvs[0], uvs[1], uvs[4], uvs[5], uvs[2], uvs[3]])
  } else m.tri([a, b, c], uvs)
}

function quad(m: MeshBuilder, p: P3[], uvs: number[], hint: P3) {
  const [a, b, c, d] = p
  // A quad folded over itself (outer corner points crossing at a tight fillet) has halves facing opposite ways: orient
  // each half on its own so neither is wound away from the hint and culled.
  // (Judged by both halves, not one corner: a concave corner's own normal can point the other way.)
  const f0 = facing(a, b, c, hint),
    f1 = facing(a, c, d, hint)
  if (f0 * f1 < 0) {
    triOriented(m, a, b, c, uvs.slice(0, 6), hint)
    triOriented(m, a, c, d, [uvs[0], uvs[1], uvs[4], uvs[5], uvs[6], uvs[7]], hint)
    return
  }
  // Reversed from `a`, so the split keeps the a–c diagonal the halves were judged on.
  if (f0 + f1 < 0) m.quad([a, d, c, b], [uvs[0], uvs[1], uvs[6], uvs[7], uvs[4], uvs[5], uvs[2], uvs[3]])
  else m.quad(p, uvs)
}

function pier(
  m: MeshBuilder,
  cx: number,
  cz: number,
  ux: number,
  uz: number,
  along: number,
  across: number,
  y0: number,
  y1: number
) {
  const lx = -uz,
    lz = ux
  const c = (s: number, t: number, y: number): P3 => [
    cx + (ux * s * along) / 2 + (lx * t * across) / 2,
    y,
    cz + (uz * s * along) / 2 + (lz * t * across) / 2
  ]
  const sides: [number, number, number, number][] = [
    [-1, -1, 1, -1],
    [1, -1, 1, 1],
    [1, 1, -1, 1],
    [-1, 1, -1, -1]
  ]
  for (const [s0, t0, s1, t1] of sides) {
    const out: P3 = [ux * (s0 + s1) + lx * (t0 + t1), 0, uz * (s0 + s1) + lz * (t0 + t1)]
    quad(
      m,
      [c(s0, t0, y0), c(s1, t1, y0), c(s1, t1, y1), c(s0, t0, y1)],
      [0, 0, along, 0, along, y1 - y0, 0, y1 - y0],
      out
    )
  }
}
