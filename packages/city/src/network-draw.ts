import type { LocalFrame, World } from 'threejs-biomes'
import { planPowerLine, type PropPlacement } from 'threejs-props'
import {
  crossingReach,
  crossingTop,
  DEFAULT_CROSSINGS,
  pointAlong,
  type Crossing,
  type CrossingOptions,
  type DrawnKind
} from './crossings.ts'
import type { NetworkLink } from './network-regions.ts'
import type { NetworkType } from './population-network.ts'

/** How corridors are drawn: plain data, so a worker can build them. */
export interface CorridorDrawOptions {
  /** Drawn width of each paved or ballasted kind, metres (the cleared corridor is `network.widths`). */
  surface: Record<DrawnKind, number>
  /** Spacing of ribbon stations along a link, metres. */
  step: number
  /** Lift of ribbons above the ground, metres. */
  lift: number
  /** Spacing of pylons along power lines, metres. */
  pylonSpacing: number
  /** Nothing is drawn within `[x, z, radius]` (a demo's stage), or `null`. */
  clear: [number, number, number] | null
  /** Fords, culverts and bridges where links cross creeks (replace the whole object to change any of it). */
  crossings: CrossingOptions
}

/** Default drawing: a 14 m highway, 7 m road, 3.5 m track and 6 m of rail ballast; pylons every 320 m. */
export const DEFAULT_CORRIDOR_DRAW: CorridorDrawOptions = {
  surface: { highway: 14, road: 7, track: 3.5, rail: 6 },
  step: 12,
  lift: 0.12,
  pylonSpacing: 320,
  clear: null,
  crossings: DEFAULT_CROSSINGS
}

/** Ribbon geometry of a set of links, as typed arrays (two vertices per station, triangles between stations). */
export interface CorridorRibbons {
  /** `[x, y, z]` per vertex, local metres. */
  position: Float32Array
  /** Unit normal per vertex. */
  normal: Float32Array
  /** `[across, along]` per vertex: across is −1 (left edge) or 1 (right), along is metres from the link's start. */
  uv: Float32Array
  /**
   * Kind per vertex: 0 highway, 1 road, 2 track, 3 rail, and for crossings 4 earth fill, 5 concrete, 6 culvert pipe.
   * A track vertex in a ford adds up to {@link FORD_WET} for how wet it is.
   */
  kind: Float32Array
  /** Triangle indices. */
  index: Uint32Array
  /** Bounding sphere `[x, y, z, radius]`. */
  bounds: [number, number, number, number]
}

/** Most a track vertex's kind rises in a ford (2 dry … 2 + this in the water). */
export const FORD_WET = 0.45

const KIND: Record<NetworkType, number> = { highway: 0, road: 1, track: 2, rail: 3, powerline: -1 }
const FILL = 4
const CONCRETE = 5
const PIPE = 6
/** Station spacing through a ford (the track follows the channel's banks), metres. */
const DETAIL = 3
/** Raised edges higher than this above the ground get an embankment, metres. */
const SKIRT = 0.12
/** Culvert headwall thickness, and its lip above the road, metres. */
const HEADWALL: [number, number] = [0.25, 0.15]

type P3 = [number, number, number]

/** One station of a drawn link: centre, side direction, ground under both edges and the top of the surface there. */
interface Row {
  x: number
  z: number
  s: number
  sx: number
  sz: number
  gl: number
  gr: number
  yl: number
  yr: number
}

/**
 * Ground-draped ribbons for every link except power lines (each side follows the ground on its own), raised over the
 * creeks they cross: `crossings(link)` gives a link's (see {@link linkCrossings}), asked once per link just before it
 * is drawn, so the creek tiles both read stay cached. Bridges get a deck, parapets and abutments; culverts a headwall
 * with a pipe on each side; raised ramps earth embankments; fords a wet track at the water. `water(x, z)` is the creek
 * water's local y there (−Infinity where dry, see {@link creekWater}): an edge over a creek running beside the link,
 * not under its centre line, lies over the water instead of the channel's bed.
 */
export function corridorRibbons(
  links: readonly NetworkLink[],
  frame: LocalFrame,
  draw: CorridorDrawOptions = DEFAULT_CORRIDOR_DRAW,
  crossings: (link: NetworkLink, index: number) => readonly Crossing[] = () => [],
  water: (x: number, z: number) => number = () => -Infinity
): CorridorRibbons {
  const m = new Geometry()
  const clear = draw.clear
  const blocked = (x: number, z: number) => clear !== null && Math.hypot(x - clear[0], z - clear[1]) < clear[2]
  for (let li = 0; li < links.length; li++) {
    const l = links[li]
    if (l.type === 'powerline') continue
    const cr = crossings(l, li)
    const hw = draw.surface[l.type] / 2
    const grade = draw.crossings.grade[l.type]
    const st = stations(l.points, draw.step, crossingStations(cr, hw, grade))
    const rows: (Row | null)[] = []
    let prev = -1 // vertex index of the previous station's left vertex in the current strip
    for (let k = 0; k < st.length; k++) {
      const [x, z, s] = st[k]
      if (blocked(x, z)) {
        prev = -1
        rows.push(null)
        continue
      }
      // Side direction: mitred average of the neighbouring segments' normals.
      const [ax, az] = st[Math.max(0, k - 1)],
        [bx, bz] = st[Math.min(st.length - 1, k + 1)]
      const tl = Math.hypot(bx - ax, bz - az) || 1
      const sx = -(bz - az) / tl,
        sz = (bx - ax) / tl
      const lx = x - sx * hw,
        lz = z - sz * hw,
        rx = x + sx * hw,
        rz = z + sz * hw
      const gl = frame.height(lx, lz),
        gr = frame.height(rx, rz)
      let ly = Math.max(gl, water(lx, lz)) + draw.lift,
        ry = Math.max(gr, water(rx, rz)) + draw.lift
      if (cr.length) {
        ly = crossingTop(cr, s, lx, lz, ly, grade)
        ry = crossingTop(cr, s, rx, rz, ry, grade)
      }
      const v = m.count
      const wet = (side: number) => (l.type === 'track' ? FORD_WET * fordWet(cr, s, hw, side) : 0)
      // Normal: across × along, tilted with the cross slope (along is near level for a normal's purpose).
      const nx = -(ry - ly) * sx,
        ny = 2 * hw,
        nz = -(ry - ly) * sz
      const nl = Math.hypot(nx, ny, nz) || 1
      m.vertex(lx, ly, lz, nx / nl, ny / nl, nz / nl, -1, s, KIND[l.type] + wet(-1))
      m.vertex(rx, ry, rz, nx / nl, ny / nl, nz / nl, 1, s, KIND[l.type] + wet(1))
      if (prev >= 0) m.index.push(prev, prev + 1, v, prev + 1, v + 1, v)
      prev = v
      rows.push({ x, z, s, sx, sz, gl, gr, yl: ly, yr: ry })
    }
    if (cr.length) structures(m, draw, hw, cr, rows)
  }
  return m.finish()
}

// Extra stations along a link: exactly at the ends of each crossing's level stretch (a bridge's abutments) and of its
// ramps (straight, so the link's own stations do between), where the channel passes under each edge, and through a
// ford every few metres.
function crossingStations(cr: readonly Crossing[], hw: number, grade: number): number[] {
  const out: number[] = []
  for (const c of cr) {
    const reach = c.half + crossingReach(c, grade)
    if (c.type === 'ford') for (let d = -c.half; d <= c.half; d += DETAIL) out.push(c.along + d)
    out.push(c.along - reach, c.along - c.half, c.along, c.along + c.half, c.along + reach)
    for (const side of [-1, 1]) {
      const [at, ext] = channelUnder(c, hw, side)
      out.push(at - ext, at, at + ext)
    }
  }
  return out
}

/**
 * Where crossing `c`'s channel passes under the edge on `side` (−1 left, 1 right of the link's direction) of a surface
 * `hw` metres either side: `[along, half-extent]` in metres along the link (extent includes 0.5 m of bank).
 */
function channelUnder(c: Crossing, hw: number, side: number): [number, number] {
  const dot = c.dirX * c.flowX + c.dirZ * c.flowZ
  const cross = c.dirX * c.flowZ - c.dirZ * c.flowX
  const sin = Math.max(0.35, Math.abs(cross))
  const at = c.along + (side * hw * dot * (cross < 0 ? -1 : 1)) / sin
  return [Math.min(c.along + c.half, Math.max(c.along - c.half, at)), (c.width / 2 + 0.5) / sin]
}

// 0…1: how far into a ford's water the edge on `side` is at `along` (dry washes stay dry).
function fordWet(cr: readonly Crossing[], along: number, hw: number, side: number): number {
  let wet = 0
  for (const c of cr) {
    if (c.type !== 'ford') continue
    const [at, ext] = channelUnder(c, hw, side)
    const d = Math.abs(along - at) - (ext - 0.5)
    wet = Math.max(wet, (d <= 0 ? 1 : d >= 1.5 ? 0 : 1 - d / 1.5) * c.running)
  }
  return wet
}

// Bridges, culverts and embankments of one link's crossings, from its stations.
function structures(
  m: Geometry,
  draw: CorridorDrawOptions,
  hw: number,
  cr: readonly Crossing[],
  rows: readonly (Row | null)[]
) {
  const o = draw.crossings
  const [ph, pt] = o.parapet
  const ow = hw + pt // a bridge deck's half-width
  const edge = (r: Row, side: number, off: number, y: number): P3 => [
    r.x + side * r.sx * off,
    y,
    r.z + side * r.sz * off
  ]
  const nearest = (s: number) => {
    let best = cr[0]
    for (const c of cr) if (Math.abs(s - c.along) < Math.abs(s - best.along)) best = c
    return best
  }
  for (let k = 1; k < rows.length; k++) {
    const a = rows[k - 1],
      b = rows[k]
    if (!a || !b) continue
    const sm = (a.s + b.s) / 2
    const c = nearest(sm)
    const span = c.type === 'bridge' && Math.abs(sm - c.along) < c.half
    if (span)
      m.quad(
        edge(a, -1, ow, a.yl - o.deck),
        edge(a, 1, ow, a.yr - o.deck),
        edge(b, 1, ow, b.yr - o.deck),
        edge(b, -1, ow, b.yl - o.deck),
        CONCRETE
      )
    for (const side of [-1, 1]) {
      const ya = side < 0 ? a.yl : a.yr,
        yb = side < 0 ? b.yl : b.yr
      if (span) {
        // Parapet (inner face, top, outer face down to the deck's underside).
        m.quad(
          edge(a, side, hw, ya),
          edge(b, side, hw, yb),
          edge(b, side, hw, yb + ph),
          edge(a, side, hw, ya + ph),
          CONCRETE
        )
        m.quad(
          edge(a, side, hw, ya + ph),
          edge(b, side, hw, yb + ph),
          edge(b, side, ow, yb + ph),
          edge(a, side, ow, ya + ph),
          CONCRETE
        )
        m.quad(
          edge(a, side, ow, ya + ph),
          edge(b, side, ow, yb + ph),
          edge(b, side, ow, yb - o.deck),
          edge(a, side, ow, ya - o.deck),
          CONCRETE
        )
        continue
      }
      const [at, ext] = channelUnder(c, hw, side)
      if (c.type === 'culvert' && Math.abs(sm - at) <= ext) {
        // Headwall over the channel: a lip above the road, its cap, and the face down past the bed.
        const [t, lip] = HEADWALL
        const low = c.bed - 0.25
        m.quad(
          edge(a, side, hw, ya),
          edge(b, side, hw, yb),
          edge(b, side, hw, yb + lip),
          edge(a, side, hw, ya + lip),
          CONCRETE
        )
        m.quad(
          edge(a, side, hw, ya + lip),
          edge(b, side, hw, yb + lip),
          edge(b, side, hw + t, yb + lip),
          edge(a, side, hw + t, ya + lip),
          CONCRETE
        )
        m.quad(
          edge(a, side, hw + t, ya + lip),
          edge(b, side, hw + t, yb + lip),
          edge(b, side, hw + t, low),
          edge(a, side, hw + t, low),
          CONCRETE
        )
        for (const [r, y, end] of [[a, ya, sm - (b.s - a.s)] as const, [b, yb, sm + (b.s - a.s)] as const])
          if (Math.abs(end - at) > ext)
            // the wall's end: close it
            m.quad(
              edge(r, side, hw, y + lip),
              edge(r, side, hw + t, y + lip),
              edge(r, side, hw + t, low),
              edge(r, side, hw, low),
              CONCRETE
            )
      }
    }
  }
  // Embankments: from each raised edge down a 1 : 1.5 slope to the ground, one strip per side and stretch.
  const fill = (a: Row, b: Row, side: number) => {
    const sm = (a.s + b.s) / 2
    const c = nearest(sm)
    if (c.type === 'bridge' && Math.abs(sm - c.along) < c.half) return false
    const [at, ext] = channelUnder(c, hw, side)
    if (c.type !== 'bridge' && Math.abs(sm - at) <= ext) return false
    return Math.max(raise(a, side), raise(b, side)) > SKIRT
  }
  const raise = (r: Row, side: number) => (side < 0 ? r.yl - r.gl : r.yr - r.gr) - draw.lift
  const pair = (r: Row, side: number) => {
    const v = m.count
    const top = edge(r, side, hw, side < 0 ? r.yl : r.yr)
    const out = 0.1 + 1.5 * Math.max(0, raise(r, side))
    const toe = edge(r, side, hw + out, 0)
    // The ground at the toe, carried on from the edge at the station's cross slope, and sunk a little into it.
    toe[1] = Math.min(top[1], (side < 0 ? r.gl : r.gr) + (side * (r.gr - r.gl) * out) / (2 * hw) - 0.15)
    // Normal of a 1 : 1.5 slope facing out.
    const nx = side * r.sx * 0.55,
      nz = side * r.sz * 0.55,
      ny = 0.83
    m.vertex(top[0], top[1], top[2], nx, ny, nz, 0, 0, FILL)
    m.vertex(toe[0], toe[1], toe[2], nx, ny, nz, 0, 0, FILL)
    return v
  }
  for (const side of [-1, 1]) {
    let prev = -1
    for (let k = 1; k < rows.length; k++) {
      const a = rows[k - 1],
        b = rows[k]
      if (!a || !b || !fill(a, b, side)) {
        prev = -1
        continue
      }
      if (prev < 0) prev = pair(a, side)
      const v = pair(b, side)
      m.index.push(prev, prev + 1, v, prev + 1, v + 1, v)
      prev = v
    }
  }
  for (const c of cr) {
    if (c.type === 'bridge') {
      // Abutments at both ends of the span: a face towards the creek and two sides back under the ramp.
      for (const e of [-1, 1]) {
        const r = closestRow(rows, c.along + e * c.half)
        if (!r) continue
        const back: Row = { ...r, x: r.x + r.sz * e * 1.5, z: r.z - r.sx * e * 1.5 }
        // Feet below the ground under the deck's ends (the bank only rises towards the ramp).
        const foot = (p: P3) => {
          p[1] = Math.min(r.gl, r.gr) - 0.5
          return p
        }
        m.quad(
          edge(r, -1, ow, r.yl - o.deck),
          edge(r, 1, ow, r.yr - o.deck),
          foot(edge(r, 1, ow, 0)),
          foot(edge(r, -1, ow, 0)),
          CONCRETE
        )
        for (const side of [-1, 1]) {
          const y = (side < 0 ? r.yl : r.yr) - o.deck
          m.quad(
            edge(r, side, ow, y),
            edge(back, side, ow, y),
            foot(edge(back, side, ow, 0)),
            foot(edge(r, side, ow, 0)),
            CONCRETE
          )
          // Parapet end.
          const yt = y + o.deck + ph
          m.quad(
            edge(r, side, hw, yt),
            edge(r, side, ow, yt),
            edge(r, side, ow, y),
            edge(r, side, hw, y + o.deck),
            CONCRETE
          )
        }
      }
    }
    if (c.type === 'culvert')
      for (const side of [-1, 1]) {
        const r = closestRow(rows, channelUnder(c, hw, side)[0])
        if (r)
          pipeEnd(m, edge(r, side, hw + HEADWALL[0], c.bed + c.pipe * 0.42), [side * r.sx, 0, side * r.sz], c.pipe / 2)
      }
  }
}

// The row nearest `s` along the link (a station is placed exactly there).
function closestRow(rows: readonly (Row | null)[], s: number): Row | null {
  let best: Row | null = null
  for (const r of rows) if (r && (!best || Math.abs(r.s - s) < Math.abs(best.s - s))) best = r
  return best
}

// A culvert pipe's end sticking out of a headwall at `at`, pointing along `out` (horizontal, unit): a concrete barrel
// and the dark bore.
function pipeEnd(m: Geometry, at: P3, out: P3, radius: number) {
  const n = 8
  const len = 0.15
  const wall = radius + 0.06
  // In the wall's plane: along it (horizontal) and up.
  const ax = -out[2],
    az = out[0]
  const ring = (r: number, d: number, i: number): P3 => {
    const t = (i / n) * Math.PI * 2
    return [
      at[0] + ax * Math.cos(t) * r + out[0] * d,
      at[1] + Math.sin(t) * r,
      at[2] + az * Math.cos(t) * r + out[2] * d
    ]
  }
  // Shared rings: the barrel (normals out from the axis), the end face (normal along `out`), the bore (a dark fan).
  const v = m.count
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2
    const nx = ax * Math.cos(t),
      ny = Math.sin(t),
      nz = az * Math.cos(t)
    for (const [r, d, normal, kind] of [
      [wall, 0, [nx, ny, nz], CONCRETE],
      [wall, len, [nx, ny, nz], CONCRETE],
      [wall, len, out, CONCRETE],
      [radius, len, out, CONCRETE],
      [radius, len, out, PIPE]
    ] as const) {
      const p = ring(r, d, i)
      m.vertex(p[0], p[1], p[2], normal[0], normal[1], normal[2], 0, 0, kind)
    }
  }
  m.vertex(at[0] + out[0] * (len + 0.01), at[1], at[2] + out[2] * (len + 0.01), out[0], out[1], out[2], 0, 0, PIPE)
  for (let i = 0; i < n; i++) {
    const a = v + i * 5,
      b = v + ((i + 1) % n) * 5
    m.index.push(a, b, b + 1, a, b + 1, a + 1, a + 2, b + 2, b + 3, a + 2, b + 3, a + 3, a + 4, b + 4, v + n * 5)
  }
}

/** Growing vertex and index lists. */
class Geometry {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly uv: number[] = []
  readonly kind: number[] = []
  readonly index: number[] = []

  get count(): number {
    return this.pos.length / 3
  }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, kind: number) {
    this.pos.push(x, y, z)
    this.nor.push(nx, ny, nz)
    this.uv.push(u, v)
    this.kind.push(kind)
  }

  /** A flat quad `a b c d` (in order round it) of one kind. */
  quad(a: P3, b: P3, c: P3, d: P3, kind: number) {
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2]
    const vx = d[0] - a[0],
      vy = d[1] - a[1],
      vz = d[2] - a[2]
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l
    ny /= l
    nz /= l
    const v = this.count
    for (const p of [a, b, c, d]) this.vertex(p[0], p[1], p[2], nx, ny, nz, 0, 0, kind)
    this.index.push(v, v + 1, v + 2, v, v + 2, v + 3)
  }

  finish(): CorridorRibbons {
    const pos = this.pos
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity
    for (let i = 0; i < pos.length; i += 3) {
      minX = Math.min(minX, pos[i])
      maxX = Math.max(maxX, pos[i])
      minY = Math.min(minY, pos[i + 1])
      maxY = Math.max(maxY, pos[i + 1])
      minZ = Math.min(minZ, pos[i + 2])
      maxZ = Math.max(maxZ, pos[i + 2])
    }
    const bounds: [number, number, number, number] = pos.length
      ? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2]
      : [0, 0, 0, 0]
    return {
      position: new Float32Array(pos),
      normal: new Float32Array(this.nor),
      uv: new Float32Array(this.uv),
      kind: new Float32Array(this.kind),
      index: new Uint32Array(this.index),
      bounds
    }
  }
}

/** Pylons along every power line (`threejs-props` placements; each line wired on its own). */
export function corridorPylons(
  links: readonly NetworkLink[],
  world: World,
  frame: LocalFrame,
  seed: number,
  draw: CorridorDrawOptions = DEFAULT_CORRIDOR_DRAW
): PropPlacement[] {
  const out: PropPlacement[] = []
  const clear = draw.clear
  for (const l of links) {
    if (l.type !== 'powerline') continue
    const line = keyHash(l.key)
    for (const p of planPowerLine(l.points, world, { seed, spacing: draw.pylonSpacing, kind: 'pylon', line }, frame))
      if (!clear || Math.hypot(p.x - clear[0], p.z - clear[1]) >= clear[2]) out.push(p)
  }
  return out
}

// A 20-bit line id from a link key (threejs-props wires consecutive pylons that share one).
function keyHash(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return (h >>> 0) & 0xfffff
}

// Stations `[x, z, along]` every `step` metres or less along each segment (every point kept), plus one at each of
// `extra` (metres along the link) not within 0.3 m of another.
function stations(
  points: readonly (readonly [number, number])[],
  step: number,
  extra: number[]
): [number, number, number][] {
  const out: [number, number, number][] = [[points[0][0], points[0][1], 0]]
  let along = 0
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1],
      [bx, bz] = points[i]
    const len = Math.hypot(bx - ax, bz - az)
    const n = Math.max(1, Math.ceil(len / step))
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, along + (len * k) / n])
    along += len
  }
  if (!extra.length) return out
  const cum = [0]
  for (let i = 1; i < points.length; i++)
    cum.push(cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]))
  const p = [0, 0, 0, 0]
  const merged: [number, number, number][] = []
  const adds = extra.filter((s) => s > 0 && s < along).sort((a, b) => a - b)
  let j = 0
  for (const st of out) {
    for (; j < adds.length && adds[j] < st[2]; j++) {
      const s = adds[j]
      const last = merged[merged.length - 1]
      if (st[2] - s < 0.3 || (last && s - last[2] < 0.3)) continue
      pointAlong(points, cum, s, p)
      merged.push([p[0], p[1], s])
    }
    merged.push(st)
  }
  return merged
}
