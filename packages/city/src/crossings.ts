import { createCreekSample, creekAt, creekLocal, type CreekSample, type LocalFrame, type World } from 'threejs-biomes'
import type { NetworkLink } from './network-regions.ts'
import type { NetworkType } from './population-network.ts'

/** Corridor kinds that are drawn on the ground (power lines span creeks on their cables). */
export type DrawnKind = Exclude<NetworkType, 'powerline'>

/** How a corridor gets over a creek: through it, over a pipe under it, or on a deck above it. */
export type CrossingType = 'ford' | 'culvert' | 'bridge'

/** How crossings are chosen and shaped (plain data, part of `CorridorDrawOptions`). */
export interface CrossingOptions {
  /** Creeks at least this wide get a bridge, whatever crosses them; narrower ones a ford (tracks) or a culvert (roads, highways, rail), metres. */
  bridgeWidth: number
  /** Steepest ramp onto or off a crossing per kind, rise per metre. */
  grade: Record<DrawnKind, number>
  /** Culvert pipe diameter = this share of the creek's width, clamped to `pipe[1]`…`pipe[2]` metres. */
  pipe: [number, number, number]
  /** Fill between a culvert pipe's crown and the road surface, metres. */
  cover: number
  /** Gap between a bridge deck's underside and the water, metres. */
  clearance: number
  /** Bridge deck thickness, metres. */
  deck: number
  /** Bridge parapet height above the deck and thickness, metres. */
  parapet: [number, number]
}

/** Default {@link CrossingOptions}: bridges over creeks 1.8 m and wider; ramps of 4 % (highway) to 12 % (track). */
export const DEFAULT_CROSSINGS: CrossingOptions = {
  bridgeWidth: 1.8,
  grade: { highway: 0.04, road: 0.06, track: 0.12, rail: 0.02 },
  pipe: [0.6, 0.5, 1.2],
  cover: 0.35,
  clearance: 0.5,
  deck: 0.45,
  parapet: [0.9, 0.3]
}

/** One place where a link's centre line crosses a creek, and the crossing built there. */
export interface Crossing {
  /** Key of the link. */
  link: string
  /** Kind of the link. */
  kind: DrawnKind
  /** What gets it over the creek. */
  type: CrossingType
  /** Where the centre line crosses the creek, local metres. */
  x: number
  z: number
  /** Metres along the link from its first point. */
  along: number
  /** Unit direction of the link there. */
  dirX: number
  dirZ: number
  /** Unit downstream direction of the creek. */
  flowX: number
  flowZ: number
  /** Creek width, metres. */
  width: number
  /** 1 where the creek runs, 0 in a dry wash (no water; its surface is its bed). */
  running: number
  /** Highest creek water under the crossing, and the creek's bed where the centre line crosses it, local y. */
  surface: number
  bed: number
  /**
   * Top of the drawn surface on the crossing, local y: a bridge's deck and the road over a culvert are level; a ford's
   * track is at the water, `height` where the centre line crosses and falling `slope` per metre downstream with it.
   */
  height: number
  /** Fall of the creek's water per metre downstream under the crossing (what a ford's track follows). */
  slope: number
  /** Half-length of the level stretch along the link (the creek's footprint under the whole drawn width), metres. */
  half: number
  /** Culvert pipe diameter, metres (0 for fords and bridges). */
  pipe: number
}

/** The crossing a kind of corridor gets over a creek of this width (the one rule every crossing follows). */
export function crossingType(kind: DrawnKind, width: number, o: CrossingOptions = DEFAULT_CROSSINGS): CrossingType {
  if (width >= o.bridgeWidth) return 'bridge'
  return kind === 'track' ? 'ford' : 'culvert'
}

/** Spacing of the first pass along a link, metres: under any creek's riparian half-width, so none is missed. */
const SCAN = 6
/** Steps of the search for the nearest approach to a creek between two scan points. */
const SEARCH = 16
/** Shallowest crossing angle used for footprints (sine): a link running along a creek gets a long, not endless, crossing. */
const MIN_SIN = 0.35

const sample = createCreekSample()
const probe = createCreekSample()
const base: [number, number, number] = [0, 0, 0]
const loc: [number, number] = [0, 0]

/** The creek nearest local `[x, z]` of `frame` (distance `Infinity` if none, or beyond creek reach on a planet). */
export function creekNear(world: World, frame: LocalFrame, x: number, z: number, out: CreekSample): CreekSample {
  frame.basePoint(x, z, base)
  if (creekLocal(world, base[0], base[1], base[2], loc)) return creekAt(world, loc[0], loc[1], out)
  out.distance = Infinity
  return out
}

const wet = createCreekSample()

/** Local y of the creek water over local `[x, z]` of `frame`, or −Infinity outside every creek's channel. */
export function creekWater(world: World, frame: LocalFrame, x: number, z: number): number {
  const c = creekNear(world, frame, x, z, wet)
  return c.distance < c.width / 2 ? frame.localHeight(x, z, c.surface) : -Infinity
}

/**
 * Every place where `link`'s centre line crosses a creek, in order along it, with the crossing {@link crossingType}
 * picks and the heights that keep its surface out of the water. A pure function of the link and the world (the same on
 * every thread). Empty for power lines and while the world's creeks are off.
 *
 * @param surface Drawn width of the link, metres (sets how long the level stretch is on a skewed crossing).
 */
export function linkCrossings(
  link: NetworkLink,
  world: World,
  frame: LocalFrame,
  surface: number,
  o: CrossingOptions = DEFAULT_CROSSINGS
): Crossing[] {
  if (link.type === 'powerline' || !world.options.creeks.enabled || link.points.length < 2) return []
  const kind = link.type
  const pts = link.points
  const cum = [0]
  for (let i = 1; i < pts.length; i++)
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  const length = cum[cum.length - 1]
  const at = (s: number, out: number[]) => pointAlong(pts, cum, s, out)
  const p = [0, 0, 0, 0]
  const distance = (s: number) => {
    at(s, p)
    return creekNear(world, frame, p[0], p[1], sample).distance
  }
  const n = Math.max(1, Math.ceil(length / SCAN))
  const ds = new Float64Array(n + 1)
  for (let i = 0; i <= n; i++) ds[i] = distance((i / n) * length)
  const out: Crossing[] = []
  const overFord: number[] = [] // the road height each ford would have over a culvert, in order
  const step = length / n
  for (let i = 0; i < n; i++) {
    // The distance to the nearest creek changes by at most a metre per metre, so between two scan points it stays above
    // (d₀ + d₁ − step) / 2: search every gap that could reach a channel. (Only searching around the scan points nearer
    // than both neighbours missed one of two creeks a few metres apart, where the distance dips twice between them.)
    if (!((ds[i] + ds[i + 1] - step) / 2 < SCAN)) continue
    // Nearest approach between the two scan points (the distance is V-shaped across a creek).
    let a = i * step,
      b = (i + 1) * step
    for (let k = 0; k < SEARCH; k++) {
      const m1 = a + (b - a) / 3,
        m2 = b - (b - a) / 3
      if (distance(m1) <= distance(m2)) b = m2
      else a = m1
    }
    const s = (a + b) / 2
    // A nearest approach on the gap's end belongs to the next gap when the distance still falls past it.
    const end = s - i * step < 0.01 ? -1 : (i + 1) * step - s < 0.01 ? 1 : 0
    if (end && distance(s + end * 0.05) < distance(s)) continue
    const prev = out[out.length - 1]
    if (prev && s - prev.along < prev.half) continue // the same creek found from the next scan point
    at(s, p)
    const c = creekNear(world, frame, p[0], p[1], sample)
    if (!(c.distance < Math.max(0.25, c.width / 2))) continue // passes beside the channel, not over it
    const [x, z, dirX, dirZ] = p
    const toLocal = (raw: number) => frame.localHeight(x, z, raw)
    const bed = toLocal(c.bed)
    const width = c.width
    const flowX = c.flowX,
      flowZ = c.flowZ
    const type = crossingType(kind, width, o)
    const pipe = Math.min(o.pipe[2], Math.max(o.pipe[1], o.pipe[0] * width))
    // Level over the channel (plus seats for a bridge's abutments) under the whole drawn width, however skewed.
    const sin = Math.max(MIN_SIN, Math.abs(dirX * flowZ - dirZ * flowX))
    const cos = Math.abs(dirX * flowX + dirZ * flowZ)
    const margin = type === 'bridge' ? 1.5 : type === 'culvert' ? 0.6 : 1
    const half = (width / 2 + margin + (surface / 2) * cos) / sin
    // The highest water and bank under that footprint (a steep creek's water is higher upstream), and the water there
    // by distance downstream, for a ford's surface.
    let water = toLocal(c.surface)
    let bank = toLocal(c.bed + c.depth)
    const ts = [0],
      ws = [water]
    const q = [0, 0, 0, 0]
    for (let d = -half; d <= half; d += 0.5) {
      at(s + d, q)
      for (const side of [-1, 0, 1]) {
        const qx = q[0] - q[3] * side * (surface / 2),
          qz = q[1] + q[2] * side * (surface / 2)
        const w = creekNear(world, frame, qx, qz, probe)
        if (!(w.distance < w.width / 2 + 0.5)) continue
        const wq = frame.localHeight(qx, qz, w.surface)
        water = Math.max(water, wq)
        bank = Math.max(bank, frame.localHeight(qx, qz, w.bed + w.depth))
        ts.push((qx - x) * flowX + (qz - z) * flowZ)
        ws.push(wq)
      }
    }
    // A ford's surface: the plane falling downstream that fits that water best, raised to clear all of it.
    // ponytail: one plane per ford; a creek that steps down under the track lifts it up to ~0.8 m over the step's foot
    // (a per-ford water profile along the flow if that shows).
    const [level, slope] = fitFall(ts, ws, c.slope)
    let rise = 0
    for (let k = 0; k < ts.length; k++) rise = Math.max(rise, ws[k] - (level - slope * ts[k]))
    const culvert = Math.max(bed + pipe + o.cover, bank + 0.1, water + 0.3)
    if (type === 'ford') overFord.push(culvert)
    const height =
      type === 'bridge'
        ? Math.max(bank, water + o.clearance) + o.deck
        : type === 'culvert'
          ? culvert
          : level + rise + 0.03
    out.push({
      link: link.key,
      kind,
      type,
      x,
      z,
      along: s,
      dirX,
      dirZ,
      flowX,
      flowZ,
      width,
      running: c.running,
      surface: water,
      bed,
      height,
      slope,
      half,
      pipe: type === 'culvert' ? pipe : 0
    })
  }
  // A ford that a neighbouring crossing's ramp already carries the track over gets a culvert under it instead.
  const grade = o.grade[kind]
  for (let changed = true; changed; ) {
    changed = false
    let k = 0
    for (const f of out) {
      if (f.type !== 'ford') continue
      const culvert = overFord[k++]
      if (raisedOver(out, f, grade) <= f.height + 0.3) continue
      f.type = 'culvert'
      f.pipe = Math.min(o.pipe[2], Math.max(o.pipe[1], o.pipe[0] * f.width))
      f.height = culvert
      f.slope = 0
      overFord.splice(--k, 1)
      changed = true
    }
  }
  return out
}

/**
 * Highest the ramps of a link's other raised crossings (bridges, culverts) carry its surface over crossing `f`'s level
 * stretch, local y (`-Infinity` if none reaches it).
 */
export function raisedOver(crossings: readonly Crossing[], f: Crossing, grade: number): number {
  let y = -Infinity
  for (const c of crossings) {
    if (c === f || c.type === 'ford') continue
    const d = Math.max(0, Math.abs(f.along - c.along) - c.half - f.half)
    if (d <= crossingReach(c, grade)) y = Math.max(y, c.height - grade * d)
  }
  return y
}

/**
 * Top of a link's drawn surface at local `[x, z]`, `along` metres from its start, given its crossings and what the top
 * would be without them (`top`). A bridge or culvert holds it at the crossing's height over its footprint and ramps back
 * down at the kind's `grade` as far as {@link crossingReach}; a ford keeps it on the ground but never below the water,
 * which falls downstream. It only ever lifts the surface, so nothing is cut into the terrain. The one place crossing
 * heights are decided: ribbons, skirts and structures all read it.
 */
export function crossingTop(
  crossings: readonly Crossing[],
  along: number,
  x: number,
  z: number,
  top: number,
  grade: number
): number {
  let y = top
  for (const c of crossings) {
    const d = Math.abs(along - c.along) - c.half
    if (c.type === 'ford') {
      if (d <= 0) y = Math.max(y, c.height - c.slope * ((x - c.x) * c.flowX + (z - c.z) * c.flowZ))
    } else if (d <= crossingReach(c, grade)) y = Math.max(y, c.height - grade * Math.max(0, d))
  }
  return y
}

/** How far a crossing's ramps reach beyond its level stretch, metres (0 for a ford, which has none). */
export function crossingReach(c: Crossing, grade: number): number {
  if (c.type === 'ford') return 0
  // A raised crossing climbs from its channel's bed at most.
  return Math.min(80, Math.max(3, (c.height - c.bed) / Math.max(1e-3, grade)))
}

// Least-squares `[w at t = 0, fall per unit t]` of samples `w` at `t`; `fallback` fall if the t barely spread.
function fitFall(t: readonly number[], w: readonly number[], fallback: number): [number, number] {
  const n = t.length
  let st = 0,
    sw = 0
  for (let k = 0; k < n; k++) {
    st += t[k]
    sw += w[k]
  }
  const mt = st / n,
    mw = sw / n
  let tt = 0,
    tw = 0
  for (let k = 0; k < n; k++) {
    tt += (t[k] - mt) ** 2
    tw += (t[k] - mt) * (w[k] - mw)
  }
  const fall = tt > 0.25 * n ? -tw / tt : fallback
  return [mw + fall * mt, fall]
}

/** `[x, z, dirX, dirZ]` at `s` metres along a polyline with cumulative lengths `cum`, into `out`. */
export function pointAlong(
  pts: readonly (readonly [number, number])[],
  cum: readonly number[],
  s: number,
  out: number[]
): number[] {
  let lo = 0,
    hi = cum.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= s) lo = mid
    else hi = mid
  }
  const [ax, az] = pts[lo],
    [bx, bz] = pts[hi]
  const len = cum[hi] - cum[lo] || 1
  const t = Math.min(1, Math.max(0, (s - cum[lo]) / len))
  out[0] = ax + (bx - ax) * t
  out[1] = az + (bz - az) * t
  out[2] = (bx - ax) / len
  out[3] = (bz - az) / len
  return out
}
