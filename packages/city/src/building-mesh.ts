import { ShapeUtils, Vector2 } from 'three/webgpu'
import { ROOF_MATERIALS, WALL_MATERIALS } from './architecture.ts'
import { BUILDING_STYLES, type Building, type BuildingDetail, type BuildingPart } from './buildings.ts'
import { offsetPolygonEdges } from './lots.ts'
import { MeshBuilder, type MeshData } from './mesh-builder.ts'
import { boxCorners, polygonArea, polygonCentroid, type OrientedBox, type Vec2 } from './polygon.ts'

/** Vertex attributes of building geometry (walls and roofs share them so both fit any BatchedMesh). */
export const BUILDING_VERTEX = {
  /** Position relative to the settlement centre. */
  position: 3,
  /** Flat face normal. */
  normal: 3,
  /** Walls: metres along the wall, metres above the ground floor. Roofs: pattern coordinates in metres. */
  uv: 2,
  /** Wall or roof colour (linear RGB). */
  tint: 3,
  /** Walls: style code (+8 = shops), per-wall seed, wall length (0 = no windows), material. Roofs: part, seed, 0, material. */
  facade: 4,
  /** Building id (per-building weather lookup). */
  bid: 1
} as const

/**
 * Roof-batch part codes (`facade.x` on roof geometry): what a surface is, so the roof shader can
 * colour it. Walls use `facade.x` for the building style instead.
 */
export const ROOF_PARTS = {
  /** Roof surface (patterned by roof material, coloured by `tint`). */
  roof: 0,
  /** Concrete (rooftop plant, balcony slabs). */
  concrete: 1,
  /** Glazing (saw-tooth roofs). */
  glass: 2,
  /** Brick (chimneys). */
  brick: 3,
  /** Metal (tanks, antennas, AC units). */
  metal: 4,
  /** Wood (stilts). */
  wood: 5,
  /** Balcony railings. */
  railing: 6,
  /** Plaza apron paving (downtown, shops, civic forecourts). */
  paving: 7
} as const

/** Colours (linear RGB) and proportions for one building's geometry. */
export interface BuildingLook {
  /** Wall colour. */
  wall: [number, number, number]
  /** Roof colour. */
  roof: [number, number, number]
  /** Eave overhang of pitched roofs, metres. */
  overhang: number
  /** Parapet height on flat roofs, metres. */
  parapet: number
}

/** The four meshes of one building: full detail and simple LOD, walls and roofs (details are instanced separately). */
export interface BuildingMeshes {
  /** Walls (facade shader). */
  walls: MeshData
  /** Roofs (roof shader). */
  roofs: MeshData
  /** Far LOD walls: each part as one extruded prism. */
  simpleWalls: MeshData
  /** Far LOD roofs: flat caps. */
  simpleRoofs: MeshData
}

type P3 = [number, number, number]

/** Adds a quad/triangle, flipping its winding if its normal points away from `hint`. */
function face(m: MeshBuilder, p: P3[], uvs: number[], hint: P3) {
  let n: P3
  if (p.length === 4) {
    const [a, b, c, d] = p
    const e1 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
      e2 = [d[0] - b[0], d[1] - b[1], d[2] - b[2]]
    n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    if (Math.hypot(n[0], n[1], n[2]) < 1e-12) {
      const f1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        f2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      n = [f1[1] * f2[2] - f1[2] * f2[1], f1[2] * f2[0] - f1[0] * f2[2], f1[0] * f2[1] - f1[1] * f2[0]]
    }
  } else {
    const [a, b, c] = p
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
  }
  if (n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] < 0) {
    p = p.slice().reverse()
    const r: number[] = []
    for (let i = p.length - 1; i >= 0; i--) r.push(uvs[i * 2], uvs[i * 2 + 1])
    uvs = r
  }
  if (p.length === 4) m.quad(p, uvs)
  else m.tri(p, uvs)
}

const pool: Vector2[] = []

/** Flat horizontal cap over a polygon at height y (facing up, or down for the underside of an overhang), uv = local xz. */
function cap(m: MeshBuilder, poly: Vec2[], y: number, ox: number, oz: number, down = false) {
  // Reused Vector2s: no per-vertex allocations.
  while (pool.length < poly.length) pool.push(new Vector2())
  const tris = ShapeUtils.triangulateShape(
    poly.map(([x, z], i) => pool[i].set(x, z)),
    []
  )
  m.set('normal', 0, down ? -1 : 1, 0)
  for (const [i, j, k] of tris) {
    const a = poly[i],
      b = poly[j],
      c = poly[k]
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    const order = cross < 0 !== down ? [a, b, c] : [a, c, b]
    const idx = order.map(([x, z]) => m.vertex(x - ox, y, z - oz, x - ox, z - oz))
    m.triangle(idx[0], idx[1], idx[2])
  }
}

/** Vertical walls around a polygon between y0 and y1 (relative heights for uv from `base`). */
function walls(
  m: MeshBuilder,
  poly: Vec2[],
  y0: number,
  y1: number,
  base: number,
  ox: number,
  oz: number,
  styleCode: number,
  seed: number,
  material: number,
  windows: boolean
) {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len < 1e-3) continue
    const wallSeed = (Math.floor(((seed * 7.31 + i * 0.618) % 1) * 1024) + 0.5) / 1024
    m.set('facade', styleCode, wallSeed, windows ? len : 0, material)
    m.quad(
      [
        [a[0] - ox, y0, a[1] - oz],
        [a[0] - ox, y1, a[1] - oz],
        [b[0] - ox, y1, b[1] - oz],
        [b[0] - ox, y0, b[1] - oz]
      ],
      [0, y0 - base, 0, y1 - base, len, y1 - base, len, y0 - base]
    )
  }
}

/** A box (or an N-sided prism) standing at height y0..y1, optionally closed underneath. */
function box(
  m: MeshBuilder,
  cx: number,
  cz: number,
  w: number,
  d: number,
  angle: number,
  y0: number,
  y1: number,
  ox: number,
  oz: number,
  sides = 4,
  bottom = false
) {
  const ux = Math.cos(angle),
    uz = Math.sin(angle)
  const ring: Vec2[] = []
  if (sides === 4) {
    for (const [s, t] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1]
    ])
      ring.push([cx + (ux * s * w) / 2 - (uz * t * d) / 2, cz + (uz * s * w) / 2 + (ux * t * d) / 2])
  } else {
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2
      const lx = (Math.cos(a) * w) / 2,
        lz = (Math.sin(a) * d) / 2
      ring.push([cx + ux * lx - uz * lz, cz + uz * lx + ux * lz])
    }
  }
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length]
    const mx = (a[0] + b[0]) / 2 - cx,
      mz = (a[1] + b[1]) / 2 - cz
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    face(
      m,
      [
        [a[0] - ox, y0, a[1] - oz],
        [a[0] - ox, y1, a[1] - oz],
        [b[0] - ox, y1, b[1] - oz],
        [b[0] - ox, y0, b[1] - oz]
      ],
      [0, 0, 0, y1 - y0, l, y1 - y0, l, 0],
      [mx, 0, mz]
    )
  }
  cap(m, ring, y1, ox, oz)
  if (bottom) cap(m, ring, y0, ox, oz, true)
}

/** Conical roof cap keeping the caller's current `facade` part code (e.g. metal water-tank cap). */
function coneCap(m: MeshBuilder, cx: number, cz: number, r: number, y: number, rise: number, sides: number) {
  const ring: Vec2[] = []
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2
    ring.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r])
  }
  for (let i = 0; i < sides; i++) {
    const a = ring[i],
      b = ring[(i + 1) % sides]
    const mx = (a[0] + b[0]) / 2 - cx,
      mz = (a[1] + b[1]) / 2 - cz
    const slant = Math.hypot(mx, mz, rise)
    face(
      m,
      [
        [a[0], y, a[1]],
        [b[0], y, b[1]],
        [cx, y + rise, cz]
      ],
      [0, slant, Math.hypot(b[0] - a[0], b[1] - a[1]), slant, 0, 0],
      [mx, Math.hypot(mx, mz) ** 2 / Math.max(rise, 1e-3), mz]
    )
  }
  cap(m, ring, y, 0, 0, true)
}

/** Cone roof: a fan from the outline at `top` to a point `rise` above its centroid. */
function coneRoof(
  roof: MeshBuilder,
  poly: Vec2[],
  top: number,
  rise: number,
  ox: number,
  oz: number,
  seed: number,
  roofMaterial: number
) {
  const [cx, cz] = polygonCentroid(poly)
  roof.set('facade', ROOF_PARTS.roof, seed, 0, roofMaterial)
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length]
    const mx = (a[0] + b[0]) / 2 - cx,
      mz = (a[1] + b[1]) / 2 - cz
    const slant = Math.hypot(mx, mz, rise)
    face(
      roof,
      [
        [a[0] - ox, top, a[1] - oz],
        [b[0] - ox, top, b[1] - oz],
        [cx - ox, top + rise, cz - oz]
      ],
      [0, slant, Math.hypot(b[0] - a[0], b[1] - a[1]), slant, 0, 0],
      [mx, Math.hypot(mx, mz) ** 2 / Math.max(rise, 1e-3), mz]
    )
  }
}

/** Pitched, skillion or saw-tooth roof on a part's rectangle (gable ends go into the wall mesh). */
function pitchedRoof(
  roof: MeshBuilder,
  wall: MeshBuilder,
  part: BuildingPart,
  top: number,
  base: number,
  ox: number,
  oz: number,
  overhang: number,
  styleCode: number,
  seed: number,
  material: number,
  roofMaterial: number
) {
  const r = part.rect!
  const [ux, uz] = r.axis
  const vx = -uz,
    vz = ux
  const L = r.halfLength,
    W = r.halfWidth,
    R = part.roofHeight
  const at = (u: number, v: number, y: number): P3 => [
    r.center[0] + ux * u + vx * v - ox,
    y,
    r.center[1] + uz * u + vz * v - oz
  ]
  const nrm = (u: number, v: number, y: number): P3 => [ux * u + vx * v, y, uz * u + vz * v]
  const slope = R / Math.max(W, 1e-3)
  const rawO = part.roof === 'sawtooth' ? 0.2 : overhang
  // Clamp excessive eave drops on steep spires/clock towers while keeping roof slope continuous.
  const maxDrop = slope > 1.35 ? 0.25 : 0.6
  const o = slope > 1e-3 ? Math.min(rawO, maxDrop / slope) : rawO
  const eave = top - o * slope
  const Lo = L + o,
    Wo = W + o
  const gableWall = (u: number, pts: P3[], uvs: number[]) => {
    wall.set('facade', styleCode, seed, 0, material)
    face(wall, pts, uvs, nrm(Math.sign(u), 0, 0))
  }
  roof.set('facade', ROOF_PARTS.roof, seed, 0, roofMaterial)
  const slopeLen = Math.hypot(Wo, R + o * slope)
  if (part.roof === 'gable') {
    for (const s of [-1, 1]) {
      face(
        roof,
        [at(-Lo, s * Wo, eave), at(Lo, s * Wo, eave), at(Lo, 0, top + R), at(-Lo, 0, top + R)],
        [0, slopeLen, 2 * Lo, slopeLen, 2 * Lo, 0, 0, 0],
        nrm(0, s, 1)
      )
      gableWall(
        s,
        [at(s * L, -W, top), at(s * L, W, top), at(s * L, 0, top + R)],
        [0, top - base, 2 * W, top - base, W, top + R - base]
      )
    }
  } else if (part.roof === 'gambrel') {
    // Steep lower slopes to a knee at 60 % of the rise, half-way in; shallow upper slopes to the ridge.
    const kw = W * 0.5,
      kh = top + R * 0.6
    const lower = (kh - top) / Math.max(W - kw, 1e-3)
    const go = lower > 1e-3 ? Math.min(rawO, 0.6 / lower) : rawO
    const gLo = L + go,
      gWo = W + go
    const low = top - go * lower
    for (const s of [-1, 1]) {
      const lowLen = Math.hypot(W + go - kw, kh - low),
        upLen = Math.hypot(kw, R * 0.4)
      face(
        roof,
        [at(-gLo, s * gWo, low), at(gLo, s * gWo, low), at(gLo, s * kw, kh), at(-gLo, s * kw, kh)],
        [0, lowLen + upLen, 2 * gLo, lowLen + upLen, 2 * gLo, upLen, 0, upLen],
        nrm(0, s, 1)
      )
      face(
        roof,
        [at(-gLo, s * kw, kh), at(gLo, s * kw, kh), at(gLo, 0, top + R), at(-gLo, 0, top + R)],
        [0, upLen, 2 * gLo, upLen, 2 * gLo, 0, 0, 0],
        nrm(0, s, 1)
      )
      gableWall(
        s,
        [at(s * L, -W, top), at(s * L, W, top), at(s * L, kw, kh), at(s * L, -kw, kh)],
        [0, top - base, 2 * W, top - base, W + kw, kh - base, W - kw, kh - base]
      )
      gableWall(
        s,
        [at(s * L, -kw, kh), at(s * L, kw, kh), at(s * L, 0, top + R)],
        [W - kw, kh - base, W + kw, kh - base, W, top + R - base]
      )
    }
  } else if (part.roof === 'hip') {
    const rl = Math.max(0, L - W)
    for (const s of [-1, 1]) {
      if (rl < 1e-4) {
        // Square spire / pyramid: emit 3-vertex triangles so the apex never creates a degenerate edge.
        face(
          roof,
          [at(-Lo, s * Wo, eave), at(Lo, s * Wo, eave), at(0, 0, top + R)],
          [0, slopeLen, 2 * Lo, slopeLen, Lo, 0],
          nrm(0, s, 1)
        )
        face(
          roof,
          [at(s * Lo, -Wo, eave), at(s * Lo, Wo, eave), at(0, 0, top + R)],
          [0, slopeLen, 2 * Wo, slopeLen, Wo, 0],
          nrm(s, 0, 1)
        )
      } else {
        face(
          roof,
          [at(-Lo, s * Wo, eave), at(Lo, s * Wo, eave), at(rl, 0, top + R), at(-rl, 0, top + R)],
          [0, slopeLen, 2 * Lo, slopeLen, Lo + rl, 0, Lo - rl, 0],
          nrm(0, s, 1)
        )
        face(
          roof,
          [at(s * Lo, -Wo, eave), at(s * Lo, Wo, eave), at(s * rl, 0, top + R)],
          [0, slopeLen, 2 * Wo, slopeLen, Wo, 0],
          nrm(s, 0, 1)
        )
      }
    }
  } else if (part.roof === 'skillion') {
    // Mono-pitch: high along v = −W, low along v = +W.
    const hi = top + R
    const sSlope = R / Math.max(2 * W, 1e-3)
    const so = sSlope > 1e-3 ? Math.min(rawO, maxDrop / sSlope) : rawO
    const sLo = L + so,
      sWo = W + so
    face(
      roof,
      [
        at(-sLo, -sWo, hi + so * sSlope),
        at(sLo, -sWo, hi + so * sSlope),
        at(sLo, sWo, top - so * sSlope),
        at(-sLo, sWo, top - so * sSlope)
      ],
      [0, 0, 2 * sLo, 0, 2 * sLo, 2 * sWo, 0, 2 * sWo],
      [vx * R, 2 * W, vz * R]
    )
    wall.set('facade', styleCode, seed, 0, material)
    face(
      wall,
      [at(-L, -W, top), at(L, -W, top), at(L, -W, hi), at(-L, -W, hi)],
      [0, top - base, 2 * L, top - base, 2 * L, hi - base, 0, hi - base],
      nrm(0, -1, 0)
    )
    for (const s of [-1, 1])
      gableWall(
        s,
        [at(s * L, -W, top), at(s * L, W, top), at(s * L, -W, hi)],
        [0, top - base, 2 * W, top - base, 0, hi - base]
      )
  } else if (part.roof === 'sawtooth') {
    const n = Math.max(2, Math.round((2 * L) / 7))
    const tw = (2 * L) / n
    for (let i = 0; i < n; i++) {
      const u0 = -L + i * tw,
        u1 = u0 + tw
      roof.set('facade', ROOF_PARTS.roof, seed, 0, ROOF_MATERIALS.indexOf('metal'))
      face(
        roof,
        [at(u0, -W, top), at(u0, W, top), at(u1, W, top + R), at(u1, -W, top + R)],
        [0, 0, 2 * W, 0, 2 * W, tw, 0, tw],
        [-ux * R, tw, -uz * R]
      )
      roof.set('facade', ROOF_PARTS.glass, seed, 0, 0)
      face(
        roof,
        [at(u1, -W, top), at(u1, W, top), at(u1, W, top + R), at(u1, -W, top + R)],
        [0, 0, 2 * W, 0, 2 * W, R, 0, R],
        nrm(1, 0, 0)
      )
      roof.set('facade', ROOF_PARTS.metal, seed, 0, 0)
      for (const s of [-1, 1])
        face(roof, [at(u0, s * W, top), at(u1, s * W, top), at(u1, s * W, top + R)], [0, 0, tw, 0, tw, R], nrm(0, s, 0))
    }
  }
}

/** Belfry louver openings on all four sides of a church tower's upper stage. */
function addBelfryLouvers(roof: MeshBuilder, r: OrientedBox, towerTop: number, ox: number, oz: number, seed: number) {
  const [ux, uz] = r.axis
  const vx = -uz,
    vz = ux
  const y0 = towerTop - 3.3,
    y1 = towerTop - 0.9
  const faces: { nx: number; nz: number; tx: number; tz: number; dist: number; span: number }[] = [
    { nx: ux, nz: uz, tx: vx, tz: vz, dist: r.halfLength, span: r.halfWidth },
    { nx: -ux, nz: -uz, tx: vx, tz: vz, dist: r.halfLength, span: r.halfWidth },
    { nx: vx, nz: vz, tx: ux, tz: uz, dist: r.halfWidth, span: r.halfLength },
    { nx: -vx, nz: -vz, tx: ux, tz: uz, dist: r.halfWidth, span: r.halfLength }
  ]
  for (const f of faces) {
    const openW = Math.min(f.span * 1.15, 2.2)
    if (openW < 0.7) continue
    const cx = r.center[0] + f.nx * f.dist,
      cz = r.center[1] + f.nz * f.dist
    const tang = Math.atan2(f.tz, f.tx)
    // Dark recessed louver backing box.
    roof.set('facade', ROOF_PARTS.railing, seed, 0, 0)
    box(roof, cx + f.nx * 0.035, cz + f.nz * 0.035, openW - 0.14, 0.05, tang, y0 + 0.08, y1 - 0.08, ox, oz, 4, true)
    // Stone frame jambs, sill, and lintel.
    roof.set('facade', ROOF_PARTS.concrete, seed, 0, 0)
    const fw = 0.13
    for (const s of [-1, 1]) {
      const jx = cx + f.nx * 0.06 + f.tx * s * (openW / 2 - fw / 2)
      const jz = cz + f.nz * 0.06 + f.tz * s * (openW / 2 - fw / 2)
      box(roof, jx, jz, fw, 0.12, tang, y0, y1, ox, oz, 4, true)
    }
    box(roof, cx + f.nx * 0.06, cz + f.nz * 0.06, openW, 0.12, tang, y0, y0 + fw, ox, oz, 4, true)
    box(roof, cx + f.nx * 0.06, cz + f.nz * 0.06, openW, 0.12, tang, y1 - fw, y1, ox, oz, 4, true)
    // Slanted wooden louver blades.
    roof.set('facade', ROOF_PARTS.wood, seed, 0, 0)
    const slatW = openW - fw * 2
    const at = (t: number, out: number, y: number): P3 => [
      cx + f.tx * t + f.nx * out - ox,
      y,
      cz + f.tz * t + f.nz * out - oz
    ]
    for (let k = 0; k < 5; k++) {
      const sy = y0 + 0.34 + k * 0.38
      const p0 = at(-slatW / 2, 0.04, sy + 0.14)
      const p1 = at(slatW / 2, 0.04, sy + 0.14)
      const p2 = at(slatW / 2, 0.125, sy)
      const p3 = at(-slatW / 2, 0.125, sy)
      face(roof, [p0, p1, p2, p3], [0, 0, slatW, 0, slatW, 0.16, 0, 0.16], [f.nx, 0.6, f.nz])
      const u2 = at(slatW / 2, 0.125, sy - 0.035)
      const u3 = at(-slatW / 2, 0.125, sy - 0.035)
      face(roof, [p3, p2, u2, u3], [0, 0, slatW, 0, slatW, 0.04, 0, 0.04], [f.nx, 0, f.nz])
      const b0 = at(-slatW / 2, 0.04, sy + 0.105)
      const b1 = at(slatW / 2, 0.04, sy + 0.105)
      face(roof, [u3, u2, b1, b0], [0, 0, slatW, 0, slatW, 0.16, 0, 0.16], [-f.nx, -0.6, -f.nz])
    }
  }
}

/** 3D metal finial cross crowning a church spire apex. */
function addFinialCross(roof: MeshBuilder, r: OrientedBox, apexY: number, ox: number, oz: number, seed: number) {
  const [cx, cz] = r.center
  const ang = Math.atan2(r.axis[1], r.axis[0])
  const crossH = Math.max(1.5, Math.min(r.halfLength, r.halfWidth) * 0.65)
  const crossW = crossH * 0.62
  roof.set('facade', ROOF_PARTS.metal, seed, 0, 0)
  box(roof, cx, cz, 0.28, 0.28, ang, apexY - 0.15, apexY + 0.18, ox, oz, 8, true)
  box(roof, cx, cz, 0.12, 0.12, ang, apexY + 0.1, apexY + crossH, ox, oz, 4, true)
  box(roof, cx, cz, crossW, 0.11, ang, apexY + crossH * 0.62, apexY + crossH * 0.62 + 0.12, ox, oz, 4, true)
}

/** Emits a ground-level stone/paver plaza apron with perimeter step skirt into the roof/paving batch. */
function emitPlazaApron(roof: MeshBuilder, b: Building, ox: number, oz: number) {
  if (b.stilts > 0 || !b.parts.length || !b.parts[0].tiers.length) return
  const isCivic = b.use === 'church' || b.use === 'townHall'
  if (b.district !== 'downtown' && !b.shops && !isCivic) return

  const frontExt = isCivic ? 4.0 : b.district === 'downtown' ? 1.45 : 2.2
  const sideExt = isCivic ? 1.2 : 1.05
  let apron: Vec2[] | null = null
  if (b.use === 'church' && b.parts.length >= 2 && b.parts[0].rect) {
    // Unified rectangular parvis covering nave and front tower along the nave axis.
    const r = b.parts[0].rect
    const [ux, uz] = r.axis
    const vx = -uz,
      vz = ux
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity
    for (const part of b.parts) {
      for (const [x, z] of part.tiers[0].polygon) {
        const dx = x - r.center[0],
          dz = z - r.center[1]
        const u = dx * ux + dz * uz,
          v = dx * vx + dz * vz
        minU = Math.min(minU, u)
        maxU = Math.max(maxU, u)
        minV = Math.min(minV, v)
        maxV = Math.max(maxV, v)
      }
    }
    const pad = (nx: number, nz: number) => (nx * b.entrance.nx + nz * b.entrance.nz > 0.45 ? frontExt : sideExt)
    minU -= pad(-ux, -uz)
    maxU += pad(ux, uz)
    minV -= pad(-vx, -vz)
    maxV += pad(vx, vz)
    const box: OrientedBox = {
      center: [
        r.center[0] + ux * ((minU + maxU) / 2) + vx * ((minV + maxV) / 2),
        r.center[1] + uz * ((minU + maxU) / 2) + vz * ((minV + maxV) / 2)
      ],
      axis: [ux, uz],
      halfLength: (maxU - minU) / 2,
      halfWidth: (maxV - minV) / 2
    }
    apron = boxCorners(box)
  } else {
    const poly = b.parts[0].tiers[0].polygon
    const offsets = poly.map((a, i) => {
      const c = poly[(i + 1) % poly.length]
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1
      const enx = (c[1] - a[1]) / l,
        enz = -(c[0] - a[0]) / l
      return enx * b.entrance.nx + enz * b.entrance.nz > 0.45 ? frontExt : sideExt
    })
    apron = offsetPolygonEdges(poly, offsets)
  }
  if (!apron || polygonArea(apron) <= 1e-3) return
  const topY = b.base + 0.24,
    botY = b.base - 0.65
  roof.set('facade', ROOF_PARTS.paving, b.seed, 0, ROOF_MATERIALS.indexOf('concrete'))
  cap(roof, apron, topY, ox, oz)
  for (let i = 0; i < apron.length; i++) {
    const a = apron[i],
      c = apron[(i + 1) % apron.length]
    const l = Math.hypot(c[0] - a[0], c[1] - a[1])
    if (l < 1e-3) continue
    roof.quad(
      [
        [a[0] - ox, botY, a[1] - oz],
        [a[0] - ox, topY, a[1] - oz],
        [c[0] - ox, topY, c[1] - oz],
        [c[0] - ox, botY, c[1] - oz]
      ],
      [0, 0, 0, topY - botY, l, topY - botY, l, 0]
    )
  }
}

/**
 * Builds the geometry of one building, relative to `origin` (the settlement centre) so vertex
 * coordinates stay small. Walls carry wall coordinates in `uv` (metres along the wall, metres
 * above the ground floor) for the facade shader.
 */
export function buildingGeometry(b: Building, origin: Vec2, look: BuildingLook): BuildingMeshes {
  const [ox, oz] = origin
  const make = () => new MeshBuilder(BUILDING_VERTEX)
  const w = make(),
    r = make(),
    sw = make(),
    sr = make()
  const styleCode = BUILDING_STYLES.indexOf(b.style) + (b.shops ? 8 : 0)
  const isChurch = b.use === 'church'
  const material = WALL_MATERIALS.indexOf(b.material)
  const roofMaterial = ROOF_MATERIALS.indexOf(b.roofMaterial)
  for (const m of [w, sw]) m.set('tint', ...look.wall).set('bid', b.id)
  for (const m of [r, sr]) m.set('tint', ...look.roof).set('bid', b.id)
  const base = b.base
  const flatMaterial = ROOF_MATERIALS.indexOf('concrete')

  for (let partIdx = 0; partIdx < b.parts.length; partIdx++) {
    const part = b.parts[partIdx]
    const partCode = isChurch ? styleCode + (partIdx === 1 ? 32 : 16) : styleCode
    let below = b.bottom
    let widest = part.tiers[0].polygon
    const windows = !part.blank
    for (let t = 0; t < part.tiers.length; t++) {
      const tier = part.tiers[t]
      const top = base + tier.top
      const isChurchTower = isChurch && partIdx === 1 && part.tiers.length === 1 && top - below >= 12
      const belfryBase = isChurchTower ? Math.floor((top - base - 3.8) / 4.6) * 4.6 + base : -Infinity
      if (isChurchTower && belfryBase > below + 2 && top - belfryBase >= 3.2) {
        walls(w, tier.polygon, below, belfryBase, base, ox, oz, partCode, b.seed, material, windows)
        walls(w, tier.polygon, belfryBase, top, base, ox, oz, partCode, b.seed, material, false)
        if (part.rect) {
          r.set('facade', ROOF_PARTS.concrete, b.seed, 0, 0)
          box(
            r,
            part.rect.center[0],
            part.rect.center[1],
            part.rect.halfLength * 2 + 0.16,
            part.rect.halfWidth * 2 + 0.16,
            Math.atan2(part.rect.axis[1], part.rect.axis[0]),
            belfryBase - 0.08,
            belfryBase + 0.08,
            ox,
            oz,
            4,
            true
          )
        }
      } else {
        walls(w, tier.polygon, below, top, base, ox, oz, partCode, b.seed, material, windows)
      }
      const last = t === part.tiers.length - 1
      if (!last || part.roof === 'flat') {
        r.set('facade', ROOF_PARTS.roof, b.seed, 0, flatMaterial)
        cap(r, tier.polygon, top, ox, oz)
        if (last && look.parapet > 0 && b.style !== 'house')
          walls(w, tier.polygon, top, top + look.parapet, base, ox, oz, partCode, b.seed, material, false)
      }
      // A tier wider than the one below (a water tower's tank) needs an underside.
      if (t > 0 && polygonArea(tier.polygon) > polygonArea(part.tiers[t - 1].polygon)) {
        r.set('facade', ROOF_PARTS.metal, b.seed, 0, 0)
        cap(r, tier.polygon, below, ox, oz, true)
      }
      if (polygonArea(tier.polygon) > polygonArea(widest)) widest = tier.polygon
      below = top
    }
    const top = base + part.tiers[part.tiers.length - 1].top
    if (part.roof === 'cone')
      coneRoof(r, part.tiers[part.tiers.length - 1].polygon, top, part.roofHeight, ox, oz, b.seed, roofMaterial)
    else if (part.roof !== 'flat' && part.rect) {
      pitchedRoof(r, w, part, top, base, ox, oz, look.overhang, partCode, b.seed, material, roofMaterial)
    }
    if (isChurch && partIdx === 1 && part.rect) {
      if (top - base >= 8) addBelfryLouvers(r, part.rect, top, ox, oz, b.seed)
      if (part.roof === 'hip' && part.roofHeight > 0)
        addFinialCross(r, part.rect, top + part.roofHeight, ox, oz, b.seed)
    } else if (b.use === 'townHall' && partIdx === 1 && part.rect && part.roof === 'hip' && part.roofHeight > 0) {
      r.set('facade', ROOF_PARTS.metal, b.seed, 0, 0)
      box(
        r,
        part.rect.center[0],
        part.rect.center[1],
        0.14,
        0.14,
        Math.atan2(part.rect.axis[1], part.rect.axis[0]),
        top + part.roofHeight - 0.1,
        top + part.roofHeight + 1.35,
        ox,
        oz,
        8,
        true
      )
    }
    // Far LOD: one prism per part (its widest tier), capped halfway up the roof.
    walls(sw, widest, b.bottom, top + part.roofHeight * 0.5, base, ox, oz, partCode, b.seed, material, windows)
    sr.set('facade', ROOF_PARTS.roof, b.seed, 0, part.roof === 'flat' ? flatMaterial : roofMaterial)
    cap(sr, widest, top + part.roofHeight * 0.5, ox, oz)
  }

  emitPlazaApron(r, b, ox, oz)

  return { walls: w.build(), roofs: r.build(), simpleWalls: sw.build(), simpleRoofs: sr.build() }
}

/** Instanced detail shapes: the building details plus balcony slabs and railings. */
export type DetailShape = BuildingDetail['kind'] | 'slab' | 'railing'

/** Every instanced detail shape, in geometry order. */
export const DETAIL_SHAPES: readonly DetailShape[] = [
  'plant',
  'tank',
  'antenna',
  'chimney',
  'ac',
  'post',
  'slab',
  'railing'
]

const DETAIL_PART: Record<DetailShape, number> = {
  plant: ROOF_PARTS.concrete,
  tank: ROOF_PARTS.metal,
  antenna: ROOF_PARTS.metal,
  chimney: ROOF_PARTS.brick,
  ac: ROOF_PARTS.metal,
  post: ROOF_PARTS.wood,
  slab: ROOF_PARTS.concrete,
  railing: ROOF_PARTS.railing
}

/**
 * The unit geometry of a detail shape (x and z in −0.5…0.5, y in 0…1), shared by every instance
 * and scaled per instance. Same vertex format as buildings.
 */
export function detailGeometry(shape: DetailShape): MeshData {
  const m = new MeshBuilder(BUILDING_VERTEX)
  m.set('tint', 1, 1, 1).set('bid', 0).set('facade', DETAIL_PART[shape], 0, 0, 0)
  if (shape === 'plant') {
    // Rooftop HVAC mechanical unit: concrete curb plinth, metal housing, side louver grilles, twin fan cowls.
    m.set('facade', ROOF_PARTS.concrete, 0, 0, 0)
    box(m, 0, 0, 1, 1, 0, 0, 0.12, 0, 0, 4, false)
    m.set('facade', ROOF_PARTS.metal, 0, 0, 0)
    box(m, 0, 0, 0.92, 0.92, 0, 0.12, 0.8, 0, 0, 4, false)
    m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
    for (const ly of [0.28, 0.44, 0.6]) {
      for (const s of [-1, 1]) {
        box(m, 0, s * 0.47, 0.68, 0.04, 0, ly, ly + 0.06, 0, 0, 4, true)
        box(m, s * 0.47, 0, 0.04, 0.68, 0, ly, ly + 0.06, 0, 0, 4, true)
      }
    }
    for (const fx of [-0.22, 0.22]) {
      m.set('facade', ROOF_PARTS.metal, 0, 0, 0)
      box(m, fx, 0, 0.34, 0.34, 0, 0.8, 0.98, 0, 0, 8, false)
      m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
      box(m, fx, 0, 0.24, 0.24, 0, 0.98, 1.0, 0, 0, 8, false)
    }
  } else if (shape === 'tank') {
    // Elevated water tank: 4 steel legs, cross-collar, 12-sided barrel with iron hoops, conical metal cap.
    m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
    for (const sx of [-0.28, 0.28])
      for (const sz of [-0.28, 0.28]) box(m, sx, sz, 0.09, 0.09, 0, 0, 0.34, 0, 0, 4, false)
    box(m, 0, 0, 0.82, 0.82, 0, 0.31, 0.36, 0, 0, 4, true)
    m.set('facade', ROOF_PARTS.wood, 0, 0, 0)
    box(m, 0, 0, 0.9, 0.9, 0, 0.36, 0.84, 0, 0, 12, true)
    m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
    for (const hy of [0.46, 0.6, 0.74]) box(m, 0, 0, 0.93, 0.93, 0, hy, hy + 0.03, 0, 0, 12, true)
    m.set('facade', ROOF_PARTS.metal, 0, 0, 0)
    coneCap(m, 0, 0, 0.48, 0.84, 0.16, 12)
  } else if (shape === 'chimney') {
    // Brick shaft, corbelled concrete crown, and flue pot with dark rim.
    m.set('facade', ROOF_PARTS.brick, 0, 0, 0)
    box(m, 0, 0, 0.86, 0.86, 0, 0, 0.84, 0, 0, 4, false)
    m.set('facade', ROOF_PARTS.concrete, 0, 0, 0)
    box(m, 0, 0, 1.0, 1.0, 0, 0.84, 0.91, 0, 0, 4, true)
    m.set('facade', ROOF_PARTS.brick, 0, 0, 0)
    box(m, 0, 0, 0.4, 0.4, 0, 0.91, 0.99, 0, 0, 8, false)
    m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
    box(m, 0, 0, 0.28, 0.28, 0, 0.99, 1.0, 0, 0, 8, false)
  } else if (shape === 'ac') {
    // Condenser unit: mounting rails, sheet-metal casing, fan grille cowls on ±z faces, top grille cap.
    m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
    for (const sx of [-0.34, 0.34]) box(m, sx, 0, 0.14, 0.92, 0, 0, 0.06, 0, 0, 4, false)
    m.set('facade', ROOF_PARTS.metal, 0, 0, 0)
    box(m, 0, 0, 0.96, 0.86, 0, 0.06, 0.96, 0, 0, 4, true)
    m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
    for (const sz of [-0.46, 0.46]) box(m, -0.1, sz, 0.54, 0.08, 0, 0.22, 0.82, 0, 0, 4, true)
    box(m, 0, 0, 0.88, 0.78, 0, 0.96, 1.0, 0, 0, 4, false)
  } else if (shape === 'antenna') {
    // Stepped mast with base plinth and orthogonal crossbars.
    m.set('facade', ROOF_PARTS.concrete, 0, 0, 0)
    box(m, 0, 0, 1.0, 1.0, 0, 0, 0.08, 0, 0, 4, false)
    m.set('facade', ROOF_PARTS.metal, 0, 0, 0)
    box(m, 0, 0, 0.48, 0.48, 0, 0.08, 0.55, 0, 0, 4, false)
    box(m, 0, 0, 0.22, 0.22, 0, 0.55, 1.0, 0, 0, 4, false)
    m.set('facade', ROOF_PARTS.railing, 0, 0, 0)
    box(m, 0, 0, 1.0, 0.16, 0, 0.64, 0.68, 0, 0, 4, true)
    box(m, 0, 0, 0.16, 1.0, 0, 0.8, 0.84, 0, 0, 4, true)
  } else if (shape === 'railing') {
    // Open balustrade: top/mid/bottom rails and vertical balusters.
    box(m, 0, 0, 1.0, 1.0, 0, 0.91, 1.0, 0, 0, 4, true)
    box(m, 0, 0, 1.0, 0.75, 0, 0.46, 0.52, 0, 0, 4, true)
    box(m, 0, 0, 1.0, 0.75, 0, 0.05, 0.11, 0, 0, 4, true)
    for (const bx of [-0.46, -0.23, 0, 0.23, 0.46]) box(m, bx, 0, 0.06, 0.75, 0, 0, 0.91, 0, 0, 4, false)
  } else if (shape === 'slab') {
    box(m, 0, 0, 1, 1, 0, 0, 1, 0, 0, 4, true)
  } else {
    box(m, 0, 0, 1, 1, 0, 0, 1, 0, 0, 4, false)
  }
  return m.build()
}

/** One placed detail: shape, position (relative to the settlement centre), yaw and size. */
export interface DetailInstance {
  /** Index into {@link DETAIL_SHAPES}. */
  shape: number
  /** Base centre. */
  x: number
  /** Bottom height. */
  y: number
  /** Base centre. */
  z: number
  /** Yaw, radians from +x. */
  angle: number
  /** Size along `angle`. */
  width: number
  /** Height. */
  height: number
  /** Size across `angle`. */
  depth: number
}

/** Every instanced detail of a building (rooftop plant, tanks, chimneys, AC units, stilts, balconies), relative to `origin`. */
export function detailInstances(b: Building, origin: Vec2): DetailInstance[] {
  const [ox, oz] = origin
  const out: DetailInstance[] = []
  for (const d of b.details) {
    out.push({
      shape: DETAIL_SHAPES.indexOf(d.kind),
      x: d.x - ox,
      y: b.base + d.bottom,
      z: d.z - oz,
      angle: d.angle,
      width: d.width,
      height: d.top - d.bottom,
      depth: d.depth
    })
  }
  for (const bal of b.balconies) {
    const nx = Math.sin(bal.angle),
      nz = -Math.cos(bal.angle) // outward
    const y = b.base + bal.y
    out.push({
      shape: 6,
      x: bal.x + (nx * bal.depth) / 2 - ox,
      y: y - 0.18,
      z: bal.z + (nz * bal.depth) / 2 - oz,
      angle: bal.angle,
      width: bal.width,
      height: 0.18,
      depth: bal.depth
    })
    out.push({
      shape: 7,
      x: bal.x + nx * (bal.depth - 0.03) - ox,
      y,
      z: bal.z + nz * (bal.depth - 0.03) - oz,
      angle: bal.angle,
      width: bal.width,
      height: 1,
      depth: 0.06
    })
  }
  return out
}
