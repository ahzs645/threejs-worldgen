import type { FlattenPath, LocalFrame, World } from 'threejs-biomes'
import type { Building } from './buildings.ts'
import type { RoadGraph } from './graph.ts'
import type { CityPlan } from './plan.ts'
import type { Site } from './site.ts'

/** How the settlement shapes the ground under it. */
export interface TerrainOptions {
  /** Register flatten modifiers on the world (roads and building pads). */
  flatten: boolean
  /** Also flatten a pad under every building. */
  flattenLots: boolean
  /** Steepest road grade after smoothing (rise / run). */
  maxGrade: number
  /** Spacing of road profile points, metres. */
  step: number
  /** Blend distance beyond a road's edge, metres. */
  roadFalloff: number
  /** Blend distance beyond a building pad, metres. */
  lotFalloff: number
  /** Bridge decks clear the water by at least this much, metres. */
  bridgeClearance: number
  /** Walls reach this far below the lowest ground under a building, metres. */
  foundation: number
  /** Road surfaces sit this far above the flattened ground (hides terrain mesh facets), metres. */
  roadOffset: number
}

/** Default terrain shaping. */
export const DEFAULT_TERRAIN: TerrainOptions = {
  flatten: true,
  flattenLots: true,
  maxGrade: 0.1,
  step: 6,
  roadFalloff: 7,
  lotFalloff: 5,
  bridgeClearance: 4,
  foundation: 1.5,
  roadOffset: 0.18
}

/** The graded centreline of one road edge: points from node `a` to node `b` with surface heights. */
export interface RoadProfile {
  /** Edge id. */
  edge: number
  /** [x, y, z] points (frame-local), first at node `a`, last at node `b`. */
  points: [number, number, number][]
}

/**
 * Grades every road: node heights relaxed so no edge is steeper than `maxGrade`, then each edge
 * sampled every `step` metres, clamped to the grade limit from both ends and smoothed. Bridges arch
 * over the water instead. Writes `node.y` and returns one profile per edge (by edge id).
 */
export function gradeRoads(graph: RoadGraph, site: Site, o: TerrainOptions): RoadProfile[] {
  const { nodes, edges } = graph
  for (const n of nodes) n.y = site.height(n.x, n.z)
  // Relax node heights towards each other where an edge is too steep (bridges included: no ramps to the sky).
  for (let it = 0; it < 24; it++) {
    let moved = false
    for (const e of edges) {
      const a = nodes[e.a],
        b = nodes[e.b]
      const max = o.maxGrade * graph.length(e.id)
      const d = b.y - a.y
      if (Math.abs(d) <= max + 1e-6) continue
      const fix = ((Math.abs(d) - max) / 2) * Math.sign(d)
      a.y += fix
      b.y -= fix
      moved = true
    }
    if (!moved) break
  }
  return edges.map((e) => {
    const a = nodes[e.a],
      b = nodes[e.b]
    const len = graph.length(e.id) || 1
    const n = Math.max(1, Math.ceil(len / o.step))
    const ux = (b.x - a.x) / len,
      uz = (b.z - a.z) / len
    const lx = -uz,
      lz = ux
    const W = e.width / 2 + e.sidewalk
    const pts: [number, number, number][] = []
    if (e.bridge) {
      // Arch: at least `bridgeClearance` above the highest water under the deck, and clear of dry
      // bank approaches across the full deck width so riverbanks never pierce bridge approaches.
      let water = -Infinity
      const dryFloor = new Float64Array(n + 1).fill(NaN)
      for (let i = 0; i <= n; i++) {
        const t = i / n
        const px = a.x + (b.x - a.x) * t,
          pz = a.z + (b.z - a.z) * t
        const w = site.waterLevel(px, pz)
        if (w === w && w > water) water = w
        if (!site.wet(px, pz)) {
          let h = site.height(px, pz)
          for (const side of [-1, 1]) {
            const sx = px + lx * side * W,
              sz = pz + lz * side * W
            if (!site.wet(sx, sz)) h = Math.max(h, site.height(sx, sz))
          }
          dryFloor[i] = h + 0.06
        }
      }
      let rise = Math.max(0, water + o.bridgeClearance - Math.max(a.y, b.y))
      for (let i = 1; i < n; i++) {
        if (!Number.isFinite(dryFloor[i])) continue
        const t = i / n
        const base = a.y + (b.y - a.y) * t
        if (dryFloor[i] > base + rise * Math.sin(Math.PI * t)) {
          rise = Math.max(rise, (dryFloor[i] - base) / Math.max(0.28, Math.sin(Math.PI * t)))
        }
      }
      const by = new Float64Array(n + 1)
      for (let i = 0; i <= n; i++) {
        const t = i / n
        const arch = a.y + (b.y - a.y) * t + rise * Math.sin(Math.PI * t)
        by[i] = i > 0 && i < n && Number.isFinite(dryFloor[i]) ? Math.max(arch, dryFloor[i]) : arch
      }
      for (let i = 1; i < n; i++) {
        const smooth = by[i - 1] * 0.25 + by[i] * 0.5 + by[i + 1] * 0.25
        by[i] = Math.max(by[i], smooth)
      }
      for (let i = 0; i <= n; i++) {
        const t = i / n
        pts.push([a.x + (b.x - a.x) * t, by[i], a.z + (b.z - a.z) * t])
      }
      return { edge: e.id, points: pts }
    }
    const ys = new Float64Array(n + 1)
    for (let i = 0; i <= n; i++) {
      const px = a.x + ((b.x - a.x) * i) / n,
        pz = a.z + ((b.z - a.z) * i) / n
      let h = site.height(px, pz)
      if (!o.flatten) {
        h = Math.max(h, site.height(px + lx * W, pz + lz * W), site.height(px - lx * W, pz - lz * W))
      }
      ys[i] = h
    }
    ys[0] = a.y
    ys[n] = b.y
    const g = o.maxGrade * (len / n)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < n; i++) ys[i] = Math.min(ys[i - 1] + g, Math.max(ys[i - 1] - g, ys[i]))
      for (let i = n - 1; i > 0; i--) ys[i] = Math.min(ys[i + 1] + g, Math.max(ys[i + 1] - g, ys[i]))
      for (let i = 1; i < n; i++) ys[i] = ys[i - 1] * 0.25 + ys[i] * 0.5 + ys[i + 1] * 0.25
    }
    for (let i = 0; i <= n; i++) pts.push([a.x + ((b.x - a.x) * i) / n, ys[i], a.z + ((b.z - a.z) * i) / n])
    return { edge: e.id, points: pts }
  })
}

/**
 * Converts a frame-local point and target height into a modifier point: the base-surface position
 * the world compares against and the elevation it flattens to. Identity on flat worlds; on planets
 * the tangent-plane point is projected onto the sphere and the local height turned into elevation.
 */
export function modifierPoint(
  world: World,
  frame: LocalFrame,
  x: number,
  z: number,
  y: number
): [number, number, number, number] {
  if (world.options.surface !== 'sphere') return [x, 0, z, y]
  const p = frame.basePoint(x, z)
  const len = Math.hypot(p[0], p[1], p[2])
  const R = world.options.radius
  const u = frame.up
  const cos = (p[0] * u[0] + p[1] * u[1] + p[2] * u[2]) / len
  const drop = R - R * cos
  return [(p[0] * R) / len, (p[1] * R) / len, (p[2] * R) / len, (y + drop) / cos]
}

/** Ground under a roadbed sits this far below the road profile (plus `roadOffset` to the surface), metres. */
const BED_CLEARANCE = 0.14

/** Converts a frame-local point and target height into a modifier point (see {@link modifierPoint}). */
type ToModifier = (x: number, z: number, y: number) => [number, number, number, number]

/**
 * Every terrain modifier of a planned settlement, in the order the world applies them (later ones win where they
 * overlap): road verges ({@link roadModifiers}), then building pads, highest floor first, then every paved strip
 * again ({@link pavedModifiers}). Lower pads and lower roads come last, so neither a pad's nor a neighbouring road's
 * falloff can lift the ground above a floor or a road surface. `ground` is the natural height (frame-local), for
 * bridge decks that run close to it.
 */
export function cityModifiers(
  plan: Pick<CityPlan, 'graph' | 'profiles' | 'buildings'>,
  toModifier: ToModifier,
  o: TerrainOptions,
  ground?: (x: number, z: number) => number
): FlattenPath[] {
  if (!o.flatten) return []
  const pads = o.flattenLots
    ? plan.buildings
        .filter((b) => b.stilts === 0)
        .sort((a, b) => b.base - a.base)
        .map((b) => padModifier(b, toModifier, o))
    : []
  return [
    ...roadModifiers(plan.graph, plan.profiles, toModifier, o),
    ...pads,
    ...pavedModifiers(plan.graph, plan.profiles, toModifier, ground)
  ]
}

/**
 * Flatten modifiers for the roads: one path per run of edges between junctions (bridges skipped,
 * so rivers stay open), split into short pieces so the world's bounding-box culling stays effective.
 * Minor/narrow roads are emitted before wider arterials so arterial intersections take priority.
 * Ground under the roadbed is recessed slightly below the profile height so terrain triangles stay clear.
 * These shape the verges; {@link pavedModifiers} then pins the paved strips themselves.
 */
export function roadModifiers(
  graph: RoadGraph,
  profiles: RoadProfile[],
  toModifier: ToModifier,
  o: TerrainOptions,
  maxPoints = 24
): FlattenPath[] {
  const out: FlattenPath[] = []
  const bedClearance = BED_CLEARANCE
  const ordered = graph.edges
    .slice()
    .sort((a, b) => a.width + a.sidewalk * 2 - (b.width + b.sidewalk * 2) || a.id - b.id)
  for (const e of ordered) {
    const pts = profiles[e.id].points
    const width = e.width / 2 + e.sidewalk + 1.0
    if (e.bridge) {
      // Ensure isolated bridge abutments still flatten dry ground right under their ends.
      for (const [nid, pt] of [
        [e.a, pts[0]],
        [e.b, pts[pts.length - 1]]
      ] as const) {
        if (graph.nodes[nid].edges.every((eid) => graph.edges[eid].bridge)) {
          const p = toModifier(pt[0], pt[2], pt[1] - bedClearance)
          out.push({ type: 'path', points: [p, p], width, falloff: Math.min(o.roadFalloff, 3) })
        }
      }
      continue
    }
    for (let s = 0; s < pts.length - 1; s += maxPoints - 1) {
      const piece = pts.slice(s, s + maxPoints)
      out.push({
        type: 'path',
        points: piece.map(([x, y, z]) => toModifier(x, z, y - bedClearance)),
        width,
        falloff: o.roadFalloff
      })
    }
  }
  return out
}

/**
 * Pins the ground under every paved strip (carriageway, sidewalks and half a metre beyond) to its roadbed, in pieces
 * at most `pieceLength` metres long sorted highest first. Applied after the verges and pads, and later modifiers win,
 * so where strips overlap (junctions) the lowest bed wins: the ground stays below every road surface whatever falloff
 * of a pad, a verge or a steeper neighbouring road reached it before. Bridges are skipped except where their deck
 * comes within 1.5 m of the natural `ground` (frame-local height, optional) or ends on no other road.
 */
export function pavedModifiers(
  graph: RoadGraph,
  profiles: RoadProfile[],
  toModifier: ToModifier,
  ground?: (x: number, z: number) => number,
  pieceLength = 3
): FlattenPath[] {
  // Junction corners (filleted kerbs and sidewalks, up to ~4.5 m radius) blend between two arms: near a junction
  // every arm's strip is widened to reach across them, so the lower arm's bed wins there too.
  const junction = graph.nodes.map((n) =>
    n.edges.length < 2 ? 0 : Math.max(...n.edges.map((id) => graph.edges[id].width / 2 + graph.edges[id].sidewalk)) + 5
  )
  const pieces: { top: number; path: FlattenPath }[] = []
  for (const e of graph.edges) {
    const width = e.width / 2 + e.sidewalk + 0.5
    const pts = profiles[e.id].points
    if (e.bridge) {
      // Bridges keep the water open: only an abutment with no road beyond it, and (given the natural `ground`) deck
      // spans within 1.5 m of it, such as approaches up a steep bank the planning grid smoothed over, are pinned.
      for (const [nid, [x, y, z]] of [
        [e.a, pts[0]],
        [e.b, pts[pts.length - 1]]
      ] as const) {
        if (graph.nodes[nid].edges.every((id) => graph.edges[id].bridge)) {
          const p = toModifier(x, z, y - BED_CLEARANCE)
          pieces.push({ top: y, path: { type: 'path', points: [p, p], width, falloff: 0.5 } })
        }
      }
      if (!ground) continue
      const a = graph.nodes[e.a],
        b = graph.nodes[e.b]
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
      const lx = (a.z - b.z) / len,
        lz = (b.x - a.x) / len
      // Within 1.5 m of the ground anywhere across the deck (water lies at least `bridgeClearance` below it).
      const low = ([x, y, z]: [number, number, number]) =>
        [-1, -0.5, 0, 0.5, 1].some((k) => ground(x + lx * width * k, z + lz * width * k) > y - 1.5)
      // A pin holds the lowest deck within its reach, so its round end never rises through a deck sloping away.
      const bed = pts.map(
        ([x, , z]) =>
          Math.min(...pts.filter((q) => Math.hypot(q[0] - x, q[2] - z) <= width + 1.5).map((q) => q[1])) - BED_CLEARANCE
      )
      for (let i = 1; i < pts.length; i++) {
        if (!low(pts[i - 1]) && !low(pts[i])) continue
        const [ax, ay, az] = pts[i - 1],
          [bx, by, bz] = pts[i]
        const path: FlattenPath = {
          type: 'path',
          points: [toModifier(ax, az, bed[i - 1]), toModifier(bx, bz, bed[i])],
          width,
          falloff: 1.5
        }
        pieces.push({ top: Math.max(ay, by), path })
      }
      continue
    }
    const len = graph.length(e.id)
    let s = 0
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay, az] = pts[i - 1],
        [bx, by, bz] = pts[i]
      const seg = Math.hypot(bx - ax, bz - az)
      const n = Math.max(1, Math.ceil(seg / pieceLength))
      for (let k = 0; k < n; k++) {
        const t0 = k / n,
          t1 = (k + 1) / n
        const y0 = ay + (by - ay) * t0,
          y1 = ay + (by - ay) * t1
        const p0 = toModifier(ax + (bx - ax) * t0, az + (bz - az) * t0, y0 - BED_CLEARANCE)
        const p1 = toModifier(ax + (bx - ax) * t1, az + (bz - az) * t1, y1 - BED_CLEARANCE)
        const near = s + seg * t0 < junction[e.a] || len - s - seg * t1 < junction[e.b]
        pieces.push({
          top: Math.max(y0, y1),
          path: { type: 'path', points: [p0, p1], width: near ? width + 1.5 : width, falloff: 0.5 }
        })
      }
      s += seg
    }
  }
  return pieces.sort((p, q) => q.top - p.top).map((p) => p.path)
}

/**
 * Stands a planned building on the ground: sets `base` (ground-floor level) and `bottom` (foundation or stilt foot).
 * Stilt houses stand clear of the highest ground (or water) and leave it alone; with `flattenLots` the floor is the
 * ground at the centre (a pad is flattened there); otherwise the highest ground under the footprint.
 */
export function settleBuilding(b: Building, site: Site, t: TerrainOptions): void {
  let lo = Infinity,
    hi = -Infinity
  for (const part of b.parts)
    for (const [x, z] of part.tiers[0].polygon) {
      const h = site.height(x, z)
      lo = Math.min(lo, h)
      hi = Math.max(hi, h)
    }
  if (b.stilts > 0) {
    const w = site.waterLevel(b.center[0], b.center[1])
    b.base = Math.max(hi, w === w ? w : -Infinity) + b.stilts
    b.bottom = b.base - 0.3
  } else if (t.flatten && t.flattenLots) {
    b.base = site.height(b.center[0], b.center[1])
    b.bottom = Math.min(lo, b.base) - t.foundation
  } else {
    b.base = hi
    b.bottom = lo - t.foundation
  }
}

/**
 * Stands a building on the ground as finally shaped (after the world applies {@link cityModifiers}, `ground` reading
 * it): the floor rises to any road bed that reaches the footprint, so a frontage building never sinks below its
 * street, and the walls reach `foundation` below the lowest ground along them, so a lower neighbour's pad or road
 * never opens a gap underneath. Stilt houses stand clear of the ground and are left alone.
 */
export function resettleBuilding(b: Building, ground: (x: number, z: number) => number, t: TerrainOptions): void {
  if (b.stilts > 0) return
  let lo = Infinity,
    hi = -Infinity
  for (const part of b.parts) {
    const p = part.tiers[0].polygon
    for (let i = 0; i < p.length; i++) {
      const [ax, az] = p[i],
        [bx, bz] = p[(i + 1) % p.length]
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 2))
      for (let k = 0; k < n; k++) {
        const h = ground(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n)
        lo = Math.min(lo, h)
        hi = Math.max(hi, h)
      }
    }
  }
  if (hi > b.base) b.base = hi
  b.bottom = Math.min(b.bottom, lo - t.foundation)
}

/** A flat pad under a building: a path along its long axis whose flat strip covers the whole footprint. */
export function padModifier(b: Building, toModifier: ToModifier, o: TerrainOptions): FlattenPath {
  // Fit the footprint's long axis.
  const p = b.parts[0].tiers[0].polygon
  let best = 0,
    ax = 1,
    az = 0
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length]
    const l = Math.hypot(q[0] - p[i][0], q[1] - p[i][1])
    if (l > best) {
      best = l
      ax = (q[0] - p[i][0]) / l
      az = (q[1] - p[i][1]) / l
    }
  }
  let minU = Infinity,
    maxU = -Infinity,
    maxV = 0
  for (const [x, z] of b.parts.flatMap((part) => part.tiers[0].polygon)) {
    const u = (x - b.center[0]) * ax + (z - b.center[1]) * az
    const v = Math.abs(-(x - b.center[0]) * az + (z - b.center[1]) * ax)
    minU = Math.min(minU, u)
    maxU = Math.max(maxU, u)
    maxV = Math.max(maxV, v)
  }
  const a = toModifier(b.center[0] + ax * minU, b.center[1] + az * minU, b.base)
  const c = toModifier(b.center[0] + ax * maxU, b.center[1] + az * maxU, b.base)
  return { type: 'path', points: [a, c], width: maxV + 0.5, falloff: o.lotFalloff }
}
