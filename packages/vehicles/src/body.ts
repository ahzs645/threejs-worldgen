// Smooth lofted car bodies: a lower body (bonnet, flanks, boot, bumpers with wheel arches cut out of
// it) and a glasshouse (windscreen, side and rear glass with roof and pillars painted onto it), both
// lofted through superellipse cross-sections along the length and smooth-shaded, plus helpers that put
// lamps, grilles and trim onto the surface. Shared by the car lookalikes, pickups and truck cabs.
import type { MeshBuilder, Paint, Vec3 } from './mesh.ts'
import {
  AMBER_LENS,
  BODY,
  CAR_GLASS,
  CHROME,
  DARK,
  DRL_BAR,
  GLASS,
  GRILLE_MESH,
  HEAD_LENS,
  INTERIOR,
  PLATE_WHITE,
  PLASTIC,
  SEAT_DARK,
  TAIL_LENS,
  TRIM,
  curve
} from './kit.ts'

/** A lofted body, in metres; profile keys are `[u, value]` with u = 0 at the rear bumper, 1 at the front. */
export interface BodyProfile {
  /** Length, width (no mirrors), height. */
  L: number
  W: number
  H: number
  /** Wheel centres along z (vehicle space) and tyre radius: arches are cut around them. */
  axles: number[]
  r: number
  /** Arch radius / tyre radius. */
  arch?: number
  /** Top line of the lower body (bonnet, waist, boot), metres. */
  belt: [number, number][]
  /** Bottom line (bumpers, sills), metres. */
  bottom: [number, number][]
  /** Half width / (W / 2). */
  plan: [number, number][]
  /** Where the flanks are widest, 0 (bottom) … 1 (top). Default 0.45. */
  split?: number
  /** Superellipse exponents of the lower body above and below its widest line (2 round … 8 boxy). */
  eTop?: number
  eBot?: number
  /** Taper of the flanks towards the top and the bottom (0 = none). */
  tuck?: [top: number, bottom: number]
  /** Corner radii of the rear and front ends, metres. */
  fillet?: [rear: number, front: number]
  /** Glasshouse top line from the rear glass base to the windscreen base; omit for none. */
  roof?: [number, number][]
  /** Glasshouse half width at its base / lower-body half width. Default 0.92. */
  glassW?: number
  /** Glasshouse half width at the roof / at its base (tumblehome). Default 0.74. */
  topW?: number
  /** Glasshouse squareness. Default 2.6. */
  eGlass?: number
  /** u range of the painted roof panel (outside it the top is windscreen or rear glass). */
  roofSpan?: [number, number]
  /** u of B pillars (and further door pillars). */
  pillars?: number[]
  /** Side glass ends at this u (behind it, the C pillar is painted). */
  cPillar?: number
  /** Side glass starts at this u (in front of it, a painted A pillar root, e.g. a fixed quarter panel). */
  aPillar?: number
  /** Paints. */
  paint?: Paint
  roofPaint?: Paint
  pillarPaint?: Paint
  /** u range of an open cockpit: the top of the lower body there is interior. */
  cockpit?: [number, number]
  interior?: Paint
  /** Number of seat rows inside a closed glasshouse (0 = none, 1 = front only/van, 2 = front + rear). Default 2. */
  seatRows?: 0 | 1 | 2
  /** Vertical door shut-line u positions on both flanks (3D recessed panel grooves). */
  doorSeams?: number[]
  /** Bonnet shut-line u span [rearU, frontU] on upper deck (3D recessed panel groove). */
  bonnetSpan?: [number, number]
  /** Boot/trunk shut-line u span [rearU, frontU] on upper deck (3D recessed panel groove). */
  bootSpan?: [number, number]
  /** Bumper-to-fender fascia split-line u positions (3D recessed lower panel seam). */
  bumperSeams?: number[]
  /** Upper cargo/side-wall vertical seam u positions on the glasshouse (e.g. van sliding door). */
  cargoSeams?: number[]
  /** Stamped sheet-metal flank sculpting strength (0 = none, 1 = crisp beltline shoulder & lower rocker crease). */
  sculpt?: number
}

/** A built body: the profile functions, for placing details on it. */
export interface Body {
  /** z of a u. */
  z(u: number): number
  /** Lower-body cross-section at z. */
  section(z: number): { w: number; top: number; low: number; mid: number; cut: number }
  /** Half width of the lower body at z and height y (−1 outside it). */
  half(z: number, y: number): number
  /** Lower body top at z. */
  top(z: number): number
  /** Roof line at z (lower-body top outside the glasshouse). */
  roof(z: number): number
  /**
   * The body surface at (x, y) seen from the front (`dir` 1) or rear (−1): its z and the outward
   * normal's yaw. Null if (x, y) misses the body.
   */
  end(x: number, y: number, dir: 1 | -1): { z: number; yaw: number } | null
}

const RING = 32
const GLASS_RING = 64
const GLASS_ANGLES = Array.from({ length: GLASS_RING }, (_, k) => (k / GLASS_RING) * Math.PI * 2)
const ARCH_LIP_SIN = -0.45
const ARCH_LIP_ANG = Math.asin(-ARCH_LIP_SIN)

// Non-uniform ring angles for the lower body: 32 base angles plus 4 tight recessed-groove clusters
// (upper-deck bonnet/boot side edges at ~47°/133° and lower-flank door sill creases at ~-24°/204°)
// and exact wheel-arch lip vertices at sin(a) = -0.45 so painted fenders meet arch liners cleanly.
const GROOVE_DECK_R = 0.82
const GROOVE_DECK_L = Math.PI - GROOVE_DECK_R
const GROOVE_SILL_R = Math.PI * 2 - 0.42
const GROOVE_SILL_L = Math.PI + 0.42

interface BodyRingSpec {
  angles: number[]
  deckFloorVerts: Set<number>
  deckFloorCells: Set<number>
  sillFloorVerts: Set<number>
  sillFloorCells: Set<number>
}

const FLANK_EXTRA_ANGLES = [
  Math.PI + 0.04,
  Math.PI + 0.12,
  Math.PI + 0.28,
  Math.PI * 2 - 0.28,
  Math.PI * 2 - 0.12,
  Math.PI * 2 - 0.04
]

const PLAIN_RING_ANGLES: number[] = (() => {
  const special = [Math.PI + ARCH_LIP_ANG, Math.PI * 2 - ARCH_LIP_ANG, ...FLANK_EXTRA_ANGLES]
  const raw: number[] = []
  for (let k = 0; k < RING; k++) {
    const a = (k / RING) * Math.PI * 2
    if (special.some((l) => Math.abs(a - l) < 0.02)) continue
    raw.push(a)
  }
  raw.push(...special)
  raw.sort((p, q) => p - q)
  return raw
})()

const BODY_RING: BodyRingSpec = (() => {
  const clusters: { center: number; kind: 'deck' | 'sill' }[] = [
    { center: GROOVE_DECK_R, kind: 'deck' },
    { center: GROOVE_DECK_L, kind: 'deck' },
    { center: GROOVE_SILL_L, kind: 'sill' },
    { center: GROOVE_SILL_R, kind: 'sill' }
  ]
  const special = [Math.PI + ARCH_LIP_ANG, Math.PI * 2 - ARCH_LIP_ANG, ...FLANK_EXTRA_ANGLES]
  const raw: { a: number; tag?: 'deck' | 'sill'; role?: 'in0' | 'in1' | 'out' }[] = []
  for (let k = 0; k < RING; k++) {
    const a = (k / RING) * Math.PI * 2
    if (clusters.some((cl) => Math.abs(a - cl.center) < 0.032)) continue
    if (special.some((l) => Math.abs(a - l) < 0.02)) continue
    raw.push({ a })
  }
  for (const cl of clusters) {
    raw.push(
      { a: cl.center - 0.01, tag: cl.kind, role: 'out' },
      { a: cl.center - 0.0045, tag: cl.kind, role: 'in0' },
      { a: cl.center + 0.0045, tag: cl.kind, role: 'in1' },
      { a: cl.center + 0.01, tag: cl.kind, role: 'out' }
    )
  }
  for (const l of special) raw.push({ a: l })
  raw.sort((p, q) => p.a - q.a)
  const angles = raw.map((r) => r.a)
  const deckFloorVerts = new Set<number>()
  const deckFloorCells = new Set<number>()
  const sillFloorVerts = new Set<number>()
  const sillFloorCells = new Set<number>()
  for (let j = 0; j < raw.length; j++) {
    const r = raw[j]
    if (r.tag === 'deck' && (r.role === 'in0' || r.role === 'in1')) {
      deckFloorVerts.add(j)
      if (r.role === 'in0') deckFloorCells.add(j)
    }
    if (r.tag === 'sill' && (r.role === 'in0' || r.role === 'in1')) {
      sillFloorVerts.add(j)
      if (r.role === 'in0') sillFloorCells.add(j)
    }
  }
  return { angles, deckFloorVerts, deckFloorCells, sillFloorVerts, sillFloorCells }
})()

/** Points of a body cross-section ring at z (see {@link BodyProfile}). */
function ring(
  z: number,
  w: number,
  top: number,
  low: number,
  mid: number,
  cut: number,
  eT: number,
  eB: number,
  tT: number,
  tB: number,
  angles?: number[],
  sculpt = 0,
  sill = low,
  archFade = 1
): Vec3[] {
  const flankX = (yVal: number) => {
    const ynU = Math.min(1, Math.max(0, (mid - yVal) / Math.max(1e-6, mid - sill)))
    return w * (1 - ynU ** eB) ** (1 / eB) * (1 - tB * ynU * ynU)
  }
  const n = angles ? angles.length : RING
  const pts: Vec3[] = []
  for (let j = 0; j < n; j++) {
    const a = angles ? angles[j] : (j / RING) * Math.PI * 2,
      c = Math.cos(a),
      s = Math.sin(a)
    const up = s >= 0
    let x: number, y: number
    if (up) {
      const p = 2 / eT
      const yn = Math.abs(s) ** p
      y = mid + yn * (top - mid)
      x = w * Math.sign(c) * Math.abs(c) ** p * (1 - tT * yn * yn)
      if (sculpt > 0 && Math.abs(c) > 0.35) {
        const sideMask = Math.min(1, (Math.abs(c) - 0.35) / 0.4)
        const shoulder = Math.exp(-(((s - 0.36) / 0.13) ** 2)) * 0.0085
        x += Math.sign(c) * shoulder * sculpt * sideMask
      }
    } else if (cut > -Infinity) {
      // Over a wheel arch: keep every painted flank vertex (s >= ARCH_LIP_SIN) strictly on the
      // smooth uncut fender surface x = ±flankX(y) down to y = max(yLipUncut, low), then turn cleanly
      // inward at y = low for the dark wheel-arch liner (s < ARCH_LIP_SIN) so normals never smear.
      const yLipUncut = mid - (mid - sill) * (-ARCH_LIP_SIN) ** (2 / eB)
      const yLip = Math.max(yLipUncut, low)
      if (s >= ARCH_LIP_SIN - 1e-4) {
        const t = Math.min(1, -s / -ARCH_LIP_SIN)
        y = mid - (mid - yLip) * t ** (2 / eB)
        x = Math.sign(c) * flankX(y)
      } else {
        const uIn = Math.min(1, (-s - -ARCH_LIP_SIN) / (1 - -ARCH_LIP_SIN))
        y = yLip
        x = Math.sign(c) * flankX(yLip) * (1 - uIn)
      }
    } else {
      const p = 2 / eB
      const yn = -(Math.abs(s) ** p)
      y = mid + yn * (mid - low)
      x = w * Math.sign(c) * Math.abs(c) ** p * (1 - tB * yn * yn)
      if (sculpt > 0 && archFade > 0 && Math.abs(c) > 0.35) {
        // Lower door rocker scallop evaluated in physical height fraction and faded smoothly before wheel arches.
        const sideMask = Math.min(1, (Math.abs(c) - 0.35) / 0.4)
        const ynU = Math.min(1, Math.max(0, (mid - y) / Math.max(1e-6, mid - sill)))
        const rocker = -Math.exp(-(((ynU - 0.56) / 0.22) ** 2)) * 0.011
        x += Math.sign(c) * rocker * sculpt * sideMask * archFade
      }
    }
    pts.push([x, y, z])
  }
  return pts
}

/** Sorted, de-duplicated stations along z. */
function stations(z0: number, z1: number, step: number, extra: number[], minGap = 0.004): number[] {
  const out: number[] = []
  for (let z = z0; z < z1; z += step) out.push(z)
  out.push(z1, ...extra.filter((z) => z > z0 && z < z1))
  out.sort((a, b) => a - b)
  return out.filter((z, i) => i === 0 || z - out[i - 1] > minGap)
}

/** Lofts a {@link BodyProfile} into `m` and returns its profile functions. */
export function loftBody(m: MeshBuilder, P: BodyProfile): Body {
  const { L, W, r } = P
  const belt = curve(P.belt),
    bottom = curve(P.bottom),
    plan = curve(P.plan)
  const roofLine = P.roof ? curve(P.roof) : null
  const eT = P.eTop ?? 3.2,
    eB = P.eBot ?? 6,
    [tT, tB] = P.tuck ?? [0.06, 0.12],
    split = P.split ?? 0.45
  const [fr, ff] = P.fillet ?? [0.15, 0.15]
  const R = r * (P.arch ?? 1.14) + 0.02
  const uOf = (z: number) => z / L + 0.5
  const zOf = (u: number) => (u - 0.5) * L
  const shrink = (z: number) => {
    const df = L / 2 - z,
      dr = z + L / 2
    let k = 0
    if (df < ff) {
      const t = 1 - df / ff
      k = Math.max(k, ff * (1 - Math.sqrt(Math.max(0, 1 - t * t))))
    }
    if (dr < fr) {
      const t = 1 - dr / fr
      k = Math.max(k, fr * (1 - Math.sqrt(Math.max(0, 1 - t * t))))
    }
    return k
  }
  const archAt = (z: number, yLipUncut: number) => {
    let y = -Infinity
    const yBase = Math.min(r, yLipUncut)
    const archTop = r + R
    for (const zc of P.axles) {
      const d = Math.abs(z - zc)
      if (d < R) y = Math.max(y, yBase + (Math.sqrt(R * R - d * d) / R) * (archTop - yBase))
    }
    return y
  }
  const section = (z: number) => {
    const u = uOf(z),
      k = shrink(z)
    const w = Math.max(0.05, (W / 2) * plan(u) - k)
    const top = belt(u) - k * 0.3
    const sill = Math.min(top - 0.05, bottom(u) + k * 0.45)
    // The widest line stays above the arches; over an arch, painted flank vertices stay on the uncut
    // surface x = flankX(z, y) down to the arch lip, while inner vertices roll cleanly into the arch.
    const mid = Math.min(top - 0.04, Math.max(sill + (top - sill) * split, P.axles.length ? r + R + 0.03 : -Infinity))
    const yLipUncut = mid - (mid - sill) * (-ARCH_LIP_SIN) ** (2 / eB)
    const arch = archAt(z, yLipUncut)
    const low = Math.min(mid - 0.02, Math.max(sill, arch))
    return { w, top, low, mid, sill, cut: arch > sill ? low : -Infinity }
  }
  const half = (z: number, y: number) => {
    const s = section(z)
    if (y > s.top || y < Math.max(s.low, s.cut)) return -1
    const up = y >= s.mid
    const yn = Math.min(
      1,
      up ? (y - s.mid) / Math.max(1e-6, s.top - s.mid) : (s.mid - y) / Math.max(1e-6, s.mid - s.sill)
    )
    const e = up ? eT : eB
    return s.w * (1 - yn ** e) ** (1 / e) * (1 - (up ? tT : tB) * yn * yn)
  }

  // Lower body: dense stations at the rounded ends, the arch edges and recessed panel shut lines.
  const extra: number[] = []
  for (let k = 0; k <= 8; k++) {
    const a = ((k / 8) * Math.PI) / 2
    extra.push(L / 2 - ff + ff * Math.sin(a), -L / 2 + fr - fr * Math.sin(a))
  }
  // Arches: smooth arc sampling around the curve, with clean guard stations just outside ±R.
  for (const zc of P.axles) {
    for (let k = -11; k <= 11; k++) extra.push(zc + R * Math.sin(((k / 11) * Math.PI) / 2))
    extra.push(zc - R - 0.012, zc + R + 0.012)
  }
  const hasSeams = Boolean(
    (P.doorSeams && P.doorSeams.length) || P.bonnetSpan || P.bootSpan || (P.bumperSeams && P.bumperSeams.length)
  )
  const doorZs = (P.doorSeams ?? []).map(zOf)
  const bumperZs = (P.bumperSeams ?? []).map(zOf)
  const bonnetZs: [number, number] | null = P.bonnetSpan ? [zOf(P.bonnetSpan[0]), zOf(P.bonnetSpan[1])] : null
  const bootZs: [number, number] | null = P.bootSpan ? [zOf(P.bootSpan[0]), zOf(P.bootSpan[1])] : null
  const deckTransverseZs: number[] = [
    ...(bonnetZs ? [bonnetZs[0], bonnetZs[1]] : []),
    ...(bootZs ? [bootZs[0], bootZs[1]] : [])
  ]
  const addSeamCluster = (zc: number) => {
    extra.push(zc - 0.0075, zc - 0.0032, zc + 0.0032, zc + 0.0075)
  }
  for (const zc of doorZs) addSeamCluster(zc)
  for (const zc of bumperZs) addSeamCluster(zc)
  for (const zc of deckTransverseZs) addSeamCluster(zc)

  const zs = stations(-L / 2, L / 2, 0.065, extra, hasSeams ? 0.0022 : 0.003)
  const secs = zs.map(section)
  const ringAngles = hasSeams ? BODY_RING.angles : PLAIN_RING_ANGLES
  const nRing = ringAngles.length
  const sculpt = P.sculpt ?? 0
  const doorZMin = doorZs.length >= 2 ? Math.min(...doorZs) : Infinity
  const doorZMax = doorZs.length >= 2 ? Math.max(...doorZs) : -Infinity
  const inDeckZ = (z: number) =>
    (bonnetZs !== null && z >= bonnetZs[0] - 0.0036 && z <= bonnetZs[1] + 0.0036) ||
    (bootZs !== null && z >= bootZs[0] - 0.0036 && z <= bootZs[1] + 0.0036)
  const inSillZ = (z: number) => z >= doorZMin + 0.003 && z <= doorZMax - 0.003
  const archFadeAt = (z: number) => {
    let minEdge = Infinity
    for (const zc of P.axles) minEdge = Math.min(minEdge, Math.abs(z - zc) - R)
    return Math.min(1, Math.max(0, (minEdge - 0.06) / 0.16))
  }

  const rows = zs.map((z, i) => {
    const s = secs[i]
    const kShrink = shrink(z)
    const endFade = Math.max(0, 1 - kShrink / Math.max(0.05, Math.max(ff, fr) * 0.55))
    const pts = ring(
      z,
      s.w,
      s.top,
      s.low,
      s.mid,
      s.cut,
      eT,
      eB,
      tT,
      tB,
      ringAngles,
      sculpt * endFade,
      s.sill,
      archFadeAt(z)
    )
    if (!hasSeams) return pts
    const isDoorFloor = doorZs.some((zc) => Math.abs(z - zc) <= 0.0036)
    const isBumperFloor = bumperZs.some((zc) => Math.abs(z - zc) <= 0.0036)
    const isDeckTransFloor = deckTransverseZs.some((zc) => Math.abs(z - zc) <= 0.0036)
    const onDeckLong = inDeckZ(z)
    const onSillLong = inSillZ(z) && s.cut === -Infinity
    for (let j = 0; j < nRing; j++) {
      const a = ringAngles[j]
      const sa = Math.sin(a)
      const p = pts[j]
      // Vertical door shut line recessed into the flank between sill crease and beltline shoulder.
      if (isDoorFloor && s.cut === -Infinity && sa >= -0.42 && sa <= 0.68 && Math.abs(p[0]) > s.w * 0.45) {
        p[0] -= Math.sign(p[0]) * 0.0072
      }
      // Bumper fascia split seam recessed smoothly into lower flank/valence below wheel-arch crown.
      if (isBumperFloor && sa >= -0.6 && sa <= 0.26 && Math.abs(p[0]) > s.w * 0.35) {
        const taper = Math.min(1, Math.max(0, (0.26 - sa) / 0.14))
        p[0] -= Math.sign(p[0]) * 0.006 * taper
      }
      // Bonnet/boot shut lines (unified recess depth so transverse & longitudinal corners never double-dip).
      const onDeckTrans = isDeckTransFloor && a >= GROOVE_DECK_R - 0.005 && a <= GROOVE_DECK_L + 0.005
      const onDeckSide = onDeckLong && BODY_RING.deckFloorVerts.has(j)
      if (onDeckTrans || onDeckSide) {
        p[1] -= 0.0068
        if (onDeckSide && !onDeckTrans) p[0] -= Math.sign(p[0]) * 0.0022
      }
      // Longitudinal lower door sill shut line recessed inward along the bottom of the doors.
      if (onSillLong && BODY_RING.sillFloorVerts.has(j)) {
        p[0] -= Math.sign(p[0]) * 0.0068
      }
    }
    return pts
  })
  const paintBody = P.paint ?? BODY
  const cockpit = P.cockpit
  const glassSpan: [number, number] | null =
    P.roof && P.roof.length >= 2 ? [P.roof[0][0] + 0.015, P.roof[P.roof.length - 1][0] - 0.015] : null
  m.surface(
    rows,
    (i, j) => {
      const a = rows[i][j],
        b = rows[i + 1][(j + 1) % nRing]
      const z = (a[2] + b[2]) / 2,
        x = Math.abs(a[0] + b[0]) / 2
      const ang0 = ringAngles ? ringAngles[j] : (j / RING) * Math.PI * 2
      const ang1 = ringAngles
        ? j + 1 < nRing
          ? ringAngles[j + 1]
          : ringAngles[0] + Math.PI * 2
        : ((j + 1) / RING) * Math.PI * 2
      const sMid = Math.sin((ang0 + ang1) * 0.5)
      const sec = section(z)
      if (sMid < -0.45 && (secs[i].cut > -Infinity || secs[i + 1].cut > -Infinity)) return PLASTIC // arch liner
      if (sMid < -0.85) return DARK // underbody
      if (hasSeams) {
        const dz = Math.abs(zs[i + 1] - zs[i])
        if (dz < 0.009) {
          if (
            doorZs.some((zc) => Math.abs(z - zc) < 0.003) &&
            secs[i].cut === -Infinity &&
            secs[i + 1].cut === -Infinity &&
            sMid >= -0.42 &&
            sMid <= 0.68 &&
            x > sec.w * 0.45
          ) {
            return DARK
          }
          if (bumperZs.some((zc) => Math.abs(z - zc) < 0.003) && sMid >= -0.6 && sMid <= 0.18 && x > sec.w * 0.35) {
            return DARK
          }
          if (deckTransverseZs.some((zc) => Math.abs(z - zc) < 0.003) && sMid > Math.sin(GROOVE_DECK_R) + 0.005) {
            return DARK
          }
        }
        if (inDeckZ(z) && BODY_RING.deckFloorCells.has(j)) return DARK
        if (
          inSillZ(z) &&
          secs[i].cut === -Infinity &&
          secs[i + 1].cut === -Infinity &&
          BODY_RING.sillFloorCells.has(j)
        ) {
          return DARK
        }
      }
      if (cockpit && sMid > 0.3 && x < sec.w * 0.84) {
        const u = uOf(z)
        if (u > cockpit[0] && u < cockpit[1]) return P.interior ?? DARK
      }
      if (glassSpan && sMid > 0.45 && x < sec.w * 0.84) {
        const u = uOf(z)
        if (u > glassSpan[0] && u < glassSpan[1]) return P.interior ?? INTERIOR
      }
      return paintBody
    },
    true,
    [paintBody, paintBody]
  )
  // Wheel wells: the inner walls behind the arches, kept under the bonnet and boot lid and above the sill.
  for (const zc of P.axles) {
    const top = Math.min(r + R, Math.min(section(zc - R).top, section(zc + R).top, section(zc).top) - 0.08)
    const floor = Math.max(r * 0.45, bottom(uOf(zc)) + 0.01)
    if (top > floor + 0.04) m.box([0, (floor + top) / 2, zc], [W * 0.62, top - floor, R * 2], PLASTIC)
  }

  // Glasshouse.
  if (P.roof && roofLine) {
    const u0 = P.roof[0][0],
      u3 = P.roof[P.roof.length - 1][0]
    const span = P.roofSpan ?? [u0, u3]
    const cargoZs = (P.cargoSeams ?? []).map(zOf)
    const gx: number[] = [
      ...span,
      span[0] - 0.012,
      span[1] + 0.012,
      ...(P.pillars ?? []).flatMap((u) => [u - 0.013, u + 0.013])
    ]
    if (P.cPillar !== undefined) gx.push(P.cPillar)
    if (P.aPillar !== undefined) gx.push(P.aPillar)
    for (const [u] of P.roof) gx.push(u)
    const gExtra = gx.map(zOf)
    for (const zc of cargoZs) gExtra.push(zc - 0.0075, zc - 0.0032, zc + 0.0032, zc + 0.0075)
    const gz = stations(zOf(u0), zOf(u3), 0.025, gExtra, cargoZs.length ? 0.0022 : 0.003)
    const glassW = P.glassW ?? 0.92,
      topW = P.topW ?? 0.74,
      eG = P.eGlass ?? 2.6
    const grows = gz.map((z) => {
      const u = uOf(z),
        s = section(z),
        w = (W / 2) * plan(u) * glassW
      // Sit the base below the shoulders under the glass's own edge, so no edge shows above the bonnet.
      const xn = Math.min(0.999, w / Math.max(1e-6, s.w))
      const shoulder = s.mid + (s.top - s.mid) * (1 - xn ** eT) ** (1 / eT)
      const base = Math.min(belt(u) - 0.07, shoulder - 0.03)
      const pts = ring(
        z,
        w,
        Math.max(base + 0.002, roofLine(u)),
        base,
        base,
        -Infinity,
        eG,
        8,
        1 - topW,
        0,
        GLASS_ANGLES
      )
      if (cargoZs.length && cargoZs.some((zc) => Math.abs(z - zc) <= 0.0036)) {
        for (let j = 0; j < GLASS_RING; j++) {
          const sa = Math.sin(GLASS_ANGLES[j])
          if (sa >= 0.02 && sa <= 0.62) pts[j][0] -= Math.sign(pts[j][0]) * 0.007
        }
      }
      return pts
    })
    const roofPaint = P.roofPaint ?? paintBody,
      pillar = P.pillarPaint ?? paintBody
    m.surface(
      grows,
      (i, j) => {
        const z = (grows[i][0][2] + grows[i + 1][0][2]) / 2
        const u = uOf(z)
        const s = Math.sin(((j + 0.5) / GLASS_RING) * Math.PI * 2)
        if (s < 0) return DARK
        if (
          cargoZs.length &&
          Math.abs(gz[i + 1] - gz[i]) < 0.009 &&
          cargoZs.some((zc) => Math.abs(z - zc) < 0.003) &&
          s >= 0.02 &&
          s <= 0.62
        ) {
          return DARK
        }
        const inRoof = u > span[0] && u < span[1]
        if (s >= 0.7) {
          if (inRoof) return roofPaint
          // Crisp dark rubber/ceramic-frit header seal where windscreen and rear glass meet the roof.
          if (Math.abs(u - span[0]) < 0.012 || Math.abs(u - span[1]) < 0.012) return DARK
          return CAR_GLASS
        }
        if (s >= 0.55) return inRoof || u < span[0] || (P.cPillar !== undefined && u < P.cPillar) ? roofPaint : pillar
        if (P.cPillar !== undefined && u < P.cPillar) return roofPaint
        if (P.aPillar !== undefined && u > P.aPillar) return roofPaint
        if ((P.pillars ?? []).some((p) => Math.abs(u - p) < 0.013)) return pillar
        // Uniform thin rubber window beltline weatherstrip (~3-4 cm regardless of eGlass).
        if (Math.abs(s) ** (2 / eG) < 0.12) return PLASTIC
        return CAR_GLASS
      },
      true,
      [DARK, DARK]
    )

    // Simple cabin interior visible through transmissive glass: dash, steering wheel, seats, headrests, console, mirror.
    const seatRows = P.seatRows ?? (P.cockpit ? 0 : 2)
    if (seatRows > 0 && u3 - u0 > 0.16) {
      const innerHalf = (u: number) => (W / 2) * plan(u) * glassW * topW * 0.84
      const headH = (u: number) => roofLine(u) - belt(u)
      const dashU = u3 - Math.min(0.06, (u3 - u0) * 0.14)
      const dashZ = zOf(dashU)
      const dashY = belt(dashU)
      const dashHW = Math.max(0.28, innerHalf(dashU))
      if (headH(dashU) > 0.12) {
        // Dashboard + instrument binnacle.
        m.rounded([0, dashY + 0.03, dashZ], [dashHW * 1.9, 0.15, 0.26], INTERIOR, 3.5, 14, 6)
        const drvX = -dashHW * 0.46
        m.rounded([drvX, dashY + 0.11, dashZ + 0.02], [0.36, 0.09, 0.18], DARK, 3, 12, 4)
        // Steering wheel and column.
        const swZ = dashZ - 0.18
        const swY = Math.min(dashY + 0.18, roofLine(uOf(swZ)) - 0.16)
        if (swY > dashY + 0.04) {
          m.group([drvX, swY, swZ], [0.32, 0, 0], () => {
            m.lathe(
              'z',
              [0, 0, 0],
              [
                [0.165, -0.016],
                [0.165, 0.016],
                [0.135, 0.016],
                [0.135, -0.016]
              ],
              DARK,
              18
            )
            m.rounded([0, 0, 0.01], [0.1, 0.09, 0.04], INTERIOR, 3, 10, 4)
          })
          m.beam([drvX, swY, swZ + 0.02], [drvX, dashY + 0.04, dashZ + 0.04], 0.04, DARK)
        }
        // Center console.
        const frontU = Math.max(u0 + 0.08, span[1] - (span[1] - span[0]) * 0.28)
        m.rounded(
          [0, dashY + 0.01, (dashZ + zOf(frontU)) / 2],
          [0.22, 0.14, Math.abs(dashZ - zOf(frontU)) + 0.2],
          INTERIOR,
          4,
          10,
          4
        )
        // Front bucket seats (cushion + reclined backrest + headrest).
        const seatU = Math.min(dashU - 0.09, frontU)
        const seatZ = zOf(seatU)
        const seatHW = Math.max(0.28, innerHalf(seatU))
        const seatTop = Math.min(belt(seatU) + 0.36, roofLine(seatU) - 0.12)
        const seatY = belt(seatU)
        if (seatTop - seatY > 0.12) {
          const seatPaint = P.interior ?? SEAT_DARK
          const sx = Math.min(seatHW * 0.5, 0.42)
          const sw = Math.min(seatHW * 0.78, 0.46)
          const backH = Math.max(0.18, (seatTop - seatY) * 0.78)
          for (const side of [-1, 1]) {
            m.rounded([side * sx, seatY + 0.02, seatZ + 0.12], [sw, 0.12, 0.42], seatPaint, 3.5, 12, 5)
            m.group([side * sx, seatY + backH * 0.52, seatZ - 0.08], [-0.22, 0, 0], () =>
              m.rounded([0, 0, 0], [sw * 0.96, backH, 0.12], seatPaint, 3.5, 12, 5)
            )
            const hrY = Math.min(seatTop + 0.02, roofLine(seatU) - 0.08)
            if (hrY > seatY + backH * 0.85)
              m.rounded([side * sx, hrY, seatZ - 0.13], [sw * 0.48, 0.13, 0.09], seatPaint, 3, 10, 4)
          }
        }
        // Rear bench seat (when cabin is long enough and 2 rows requested).
        const rearU = span[0] + (span[1] - span[0]) * 0.25
        if (seatRows >= 2 && seatU - rearU > 0.13 && rearU > u0 + 0.05) {
          const rz = zOf(rearU)
          const rHW = Math.max(0.26, innerHalf(rearU))
          const rTop = Math.min(belt(rearU) + 0.34, roofLine(rearU) - 0.12)
          const rY = belt(rearU)
          if (rTop - rY > 0.12) {
            const seatPaint = P.interior ?? SEAT_DARK
            const backH = Math.max(0.16, (rTop - rY) * 0.76)
            m.rounded([0, rY + 0.02, rz + 0.1], [rHW * 1.85, 0.12, 0.4], seatPaint, 4, 12, 5)
            m.group([0, rY + backH * 0.5, rz - 0.08], [-0.2, 0, 0], () =>
              m.rounded([0, 0, 0], [rHW * 1.8, backH, 0.12], seatPaint, 4, 12, 5)
            )
            const hrY = Math.min(rTop + 0.02, roofLine(rearU) - 0.08)
            for (const side of [-1, 1])
              if (hrY > rY + backH * 0.85)
                m.rounded([side * rHW * 0.52, hrY, rz - 0.12], [0.22, 0.12, 0.08], seatPaint, 3, 10, 4)
          }
        } else if (seatRows === 1 && seatU - u0 > 0.08) {
          // Cargo van / single-cab bulkhead partition behind the front seats.
          const bz = seatZ - 0.26
          const bu = uOf(bz)
          const bHW = Math.max(0.3, innerHalf(bu))
          const bH = Math.max(0.2, roofLine(bu) - belt(bu) - 0.08)
          m.rounded([0, belt(bu) + bH / 2, bz], [bHW * 1.9, bH, 0.06], INTERIOR, 6, 10, 4)
        }
        // Interior rearview mirror near top center of windscreen.
        const mirU = Math.min(u3 - 0.02, span[1] + (u3 - span[1]) * 0.18)
        const mirY = roofLine(mirU) - 0.09
        if (mirY > dashY + 0.15) m.rounded([0, mirY, zOf(mirU)], [0.18, 0.055, 0.04], DARK, 4, 10, 4)
      }
    }
  }

  const roofAt = (z: number) => {
    const u = uOf(z)
    if (!P.roof || !roofLine || u < P.roof[0][0] || u > P.roof[P.roof.length - 1][0]) return belt(u)
    return Math.max(belt(u), roofLine(u))
  }
  const end = (x: number, y: number, dir: 1 | -1) => {
    const endZ = (ax: number): number | null => {
      const target = Math.max(0, ax)
      let prevZ = dir * (L / 2)
      if (half(prevZ, y) >= target) return prevZ
      const steps = 40
      for (let k = 1; k <= steps; k++) {
        const z = dir * (L / 2 - (k / steps) * L * 0.4)
        if (half(z, y) >= target) {
          let lo = prevZ,
            hi = z
          for (let b = 0; b < 8; b++) {
            const mid = (lo + hi) / 2
            if (half(mid, y) >= target) hi = mid
            else lo = mid
          }
          return hi
        }
        prevZ = z
      }
      return null
    }
    const found = endZ(Math.abs(x))
    if (found === null) return null
    const d = 0.03
    const za = endZ(Math.abs(x) - d),
      zb = endZ(Math.abs(x) + d)
    const slope = za !== null && zb !== null ? (zb - za) / (2 * d) : 0
    // Outward normal in (x, z): front (−f′·sx, 1), rear (f′·sx, −1) with f′ the slope of z over |x|.
    const sx = Math.sign(x) || 1
    const yaw = dir > 0 ? Math.atan2(-slope * sx, 1) : Math.atan2(slope * sx, -1)
    return { z: found, yaw }
  }
  return { z: zOf, section, half, top: (z) => belt(uOf(z)), roof: roofAt, end }
}

/** Height at fraction `f` (0 bottom … 1 top) of the body's front (`dir` 1) or rear (−1) face, `depth` metres in from the end. */
export function faceY(b: Body, dir: 1 | -1, f: number, depth = 0.12): number {
  const s = b.section(dir * (b.z(1) - depth))
  const lo = Math.max(s.low, s.cut)
  return lo + (s.top - lo) * f
}

/**
 * A lamp, grille or badge-free panel on the body's front (`dir` 1) or rear (−1) at (x, y): a smooth
 * rounded box `size` (width, height, depth) facing out of the surface, sunk to `sink` of its depth.
 */
export function onEnd(
  m: MeshBuilder,
  b: Body,
  x: number,
  y: number,
  dir: 1 | -1,
  size: Vec3,
  s: Paint,
  sink = 0.55,
  e = 5
): boolean {
  // Above the nose or tail the search would land on the bonnet or boot lid: step down onto the end face.
  let at = b.end(x, y, dir)
  for (let k = 0; k < 20 && at && Math.abs(at.z - b.z(dir > 0 ? 1 : 0)) > 0.45; k++) at = b.end(x, (y -= 0.02), dir)
  if (!at) return false
  const nx = Math.sin(at.yaw),
    nz = Math.cos(at.yaw)
  const d = size[2] * (0.5 - sink)
  m.group([x + nx * d, y, at.z + nz * d], [0, at.yaw, 0], () => m.rounded([0, 0, 0], size, s, e, 24, 8))
  return true
}

/** A panel on the flank at (z, y) on side `side` (±1): door handles, side markers, trim strips. */
export function onSide(
  m: MeshBuilder,
  b: Body,
  z: number,
  y: number,
  side: number,
  size: Vec3,
  s: Paint,
  sink = 0.6,
  e = 5
): void {
  const x = b.half(z, y)
  if (x <= 0) return
  const d = 0.04
  const slope = (b.half(z + d, y) - b.half(z - d, y)) / (2 * d)
  // size = (depth out of the flank, height, length); turned to follow the flank's plan curve.
  m.group([side * (x + size[0] * (0.5 - sink)), y, z], [0, Math.atan2(slope * side, 1), 0], () =>
    m.rounded([0, 0, 0], size, s, e, 20, 8)
  )
}

/** Smooth cylindrical/elliptical strut between two 3D points (mirror stalks, trim arms). */
function smoothArm(m: MeshBuilder, a: Vec3, b: Vec3, rx: number, ry: number, s: Paint, segs = 16): void {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    dz = b[2] - a[2]
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-5) return
  const tx = dx / len,
    ty = dy / len,
    tz = dz / len
  // Build orthonormal frame (u, v) perpendicular to axis t.
  const ref: Vec3 = Math.abs(ty) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  let ux = ty * ref[2] - tz * ref[1],
    uy = tz * ref[0] - tx * ref[2],
    uz = tx * ref[1] - ty * ref[0]
  const ul = Math.hypot(ux, uy, uz) || 1
  ux /= ul
  uy /= ul
  uz /= ul
  const vx = ty * uz - tz * uy,
    vy = tz * ux - tx * uz,
    vz = tx * uy - ty * ux
  const rows: Vec3[][] = []
  for (let i = 0; i <= 4; i++) {
    const f = i / 4
    const taper = 1 - 0.16 * f
    const cx = a[0] + dx * f,
      cy = a[1] + dy * f,
      cz = a[2] + dz * f
    const ringPts: Vec3[] = []
    for (let j = 0; j < segs; j++) {
      const ang = (j / segs) * Math.PI * 2
      const ca = Math.cos(ang) * rx * taper,
        sa = Math.sin(ang) * ry * taper
      ringPts.push([cx + ux * ca + vx * sa, cy + uy * ca + vy * sa, cz + uz * ca + vz * sa])
    }
    rows.push(ringPts)
  }
  m.surface(rows, () => s, true, [s, s])
}

/** Side mirrors anchored to the door shoulder / A-pillar corner with a sculpted stalk and sail plate. */
export function mirrors(m: MeshBuilder, b: Body, z: number, y: number, s: Paint, size: Vec3 = [0.2, 0.13, 0.1]): void {
  const topY = b.top(z)
  const anchorY = Math.min(y - 0.03, topY - 0.045)
  const headY = Math.min(y, topY + 0.15)
  for (const side of [-1, 1]) {
    const xDoor = Math.max(0.3, b.half(z, anchorY))
    const xHead = xDoor + size[0] * 0.44
    // Smooth aerodynamic mounting sail rooted into the door shoulder so there is never a gap.
    m.rounded([side * (xDoor - 0.015), anchorY + 0.025, z + 0.02], [0.065, 0.075, 0.1], PLASTIC, 3.2, 20, 8)
    // Smooth elliptical mirror arm from inside the door shoulder directly into the mirror housing.
    smoothArm(
      m,
      [side * (xDoor - 0.025), anchorY + 0.015, z + 0.015],
      [side * (xHead - size[0] * 0.16), headY - size[1] * 0.08, z],
      0.018,
      0.022,
      PLASTIC,
      16
    )
    // Smooth high-segment aerodynamic mirror housing cap, dark lower housing bezel, and reflective mirror glass.
    m.rounded([side * xHead, headY, z], size, s, 2.8, 32, 14)
    m.rounded(
      [side * xHead, headY - size[1] * 0.12, z - size[2] * 0.02],
      [size[0] * 0.96, size[1] * 0.68, size[2] * 0.94],
      PLASTIC,
      3.0,
      24,
      10
    )
    m.rounded([side * xHead, headY, z - size[2] * 0.43], [size[0] * 0.82, size[1] * 0.74, 0.016], GLASS, 4.0, 20, 6)
  }
}

/**
 * Flush recessed multi-element headlight pair on the front face: smooth dark bezel housing, sculpted chrome
 * parabolic reflector dish, dual circular projector lenses, subtle DRL accent bar, amber corner signal,
 * and flush crystal-clear glass lens (`FINISH.glass`, non-glowing in daytime).
 */
export function headlampPair(m: MeshBuilder, b: Body, x: number, y: number, size: Vec3, sink = 0.78, e = 4.5): void {
  const eSmooth = Math.min(e, 3.6)
  for (const side of [-1, 1]) {
    let yy = y
    let at = b.end(side * x, yy, 1)
    for (let k = 0; k < 20 && at && Math.abs(at.z - b.z(1)) > 0.45; k++) at = b.end(side * x, (yy -= 0.02), 1)
    if (!at) continue
    const nx = Math.sin(at.yaw),
      nz = Math.cos(at.yaw)
    const d = size[2] * (0.5 - sink)
    const [w, h, dep] = size
    const pr = Math.min(h * 0.34, w * 0.16)
    m.group([side * x + nx * d, yy, at.z + nz * d], [0, at.yaw, 0], () => {
      // Smooth high-segment dark outer housing bezel kept cleanly recessed around the reflector bowl.
      m.rounded([0, 0, -dep * 0.16], [w * 1.03, h * 1.06, dep * 0.62], DARK, eSmooth, 36, 12)
      // Bright sculpted chrome parabolic reflector bowl sitting proud of the dark bezel.
      m.rounded([0, 0, dep * 0.08], [w * 0.92, h * 0.86, dep * 0.52], CHROME, 3.2, 32, 10)
      // Twin circular projector shrouds (chrome outer ring + dark glass optic pupil) in front of the reflector.
      for (const ox of [-w * 0.16, w * 0.12]) {
        m.lathe(
          'z',
          [side * ox, h * 0.04, dep * 0.28],
          [
            [pr * 1.15, -dep * 0.12],
            [pr * 1.15, dep * 0.1],
            [pr * 0.8, dep * 0.12],
            [pr * 0.72, -dep * 0.04]
          ],
          CHROME,
          28
        )
        m.rounded([side * ox, h * 0.04, dep * 0.34], [pr * 1.38, pr * 1.38, dep * 0.12], DARK, 2.2, 22, 8)
      }
      // Crisp lower DRL light-guide bar & outer amber turn-signal corner reflector.
      m.rounded(
        [-side * w * 0.06, -h * 0.27, dep * 0.36],
        [w * 0.64, Math.max(0.013, h * 0.13), dep * 0.1],
        DRL_BAR,
        3.5,
        20,
        8
      )
      m.rounded([side * w * 0.36, 0, dep * 0.31], [w * 0.15, h * 0.68, dep * 0.14], AMBER_LENS, 3.0, 20, 8)
      // Flush outer crystal polycarbonate lens cover enclosing the optics cleanly.
      m.rounded([0, 0, dep * 0.38], [w * 1.0, h * 0.98, dep * 0.26], HEAD_LENS, eSmooth, 36, 12)
    })
  }
}

/**
 * Flush recessed multi-element taillight pair on the rear face: dark housing, chrome inner reflector,
 * ruby glass cover (`FINISH.glass`), amber turn-signal band and clear reverse bar.
 */
export function taillampPair(
  m: MeshBuilder,
  b: Body,
  x: number,
  y: number,
  size: Vec3,
  sink = 0.78,
  e = 4.5,
  amber = true
): void {
  const eSmooth = Math.min(e, 3.8)
  for (const side of [-1, 1]) {
    let yy = y
    let at = b.end(side * x, yy, -1)
    for (let k = 0; k < 20 && at && Math.abs(at.z - b.z(0)) > 0.45; k++) at = b.end(side * x, (yy -= 0.02), -1)
    if (!at) continue
    const nx = Math.sin(at.yaw),
      nz = Math.cos(at.yaw)
    const d = size[2] * (0.5 - sink)
    const [w, h, dep] = size
    m.group([side * x + nx * d, yy, at.z + nz * d], [0, at.yaw, 0], () => {
      m.rounded([0, 0, -dep * 0.16], [w * 1.03, h * 1.06, dep * 0.6], DARK, eSmooth, 32, 10)
      m.rounded([0, 0, dep * 0.06], [w * 0.88, h * 0.82, dep * 0.48], CHROME, 3.2, 24, 8)
      m.rounded([0, 0, dep * 0.32], [w * 0.98, h * 0.95, dep * 0.3], TAIL_LENS, eSmooth, 32, 10)
      if (amber) {
        m.rounded([side * w * 0.24, -h * 0.2, dep * 0.38], [w * 0.34, h * 0.22, dep * 0.22], AMBER_LENS, 3.5, 20, 8)
        m.rounded([-side * w * 0.2, -h * 0.2, dep * 0.38], [w * 0.26, h * 0.2, dep * 0.2], HEAD_LENS, 3.5, 20, 8)
      }
    })
  }
}

/**
 * Deeply recessed front grille with true hollow perimeter surround frame, dark honeycomb mesh cavity
 * sitting cleanly proud of the nose body curve, vertical support ribs and finely pitched horizontal depth slats.
 */
export function grille(
  m: MeshBuilder,
  b: Body,
  y: number,
  width: number,
  height: number,
  bars = 3,
  surround: Paint = CHROME,
  barPaint: Paint = TRIM
): void {
  let yy = y
  let at = b.end(0, yy, 1)
  for (let k = 0; k < 20 && at && Math.abs(at.z - b.z(1)) > 0.45; k++) at = b.end(0, (yy -= 0.02), 1)
  if (!at) return
  const dep = 0.095
  const frameT = Math.max(0.018, Math.min(0.026, height * 0.115))
  const sink = 0.56
  const d = dep * (0.5 - sink)
  m.group([0, yy, at.z + d], [0, at.yaw, 0], () => {
    // Deep dark honeycomb grille backing sitting cleanly in front of the curved body nose so paint never bleeds through.
    m.rounded([0, 0, dep * 0.02], [width, height, dep * 0.48], GRILLE_MESH, 6, 24, 8)
    // Recessed vertical depth fins sitting in front of the honeycomb backing.
    const vCount = Math.max(5, Math.round(width / 0.1))
    for (let i = 0; i < vCount; i++) {
      const vx = ((i + 0.5) / vCount - 0.5) * (width - frameT)
      m.box([vx, 0, dep * 0.18], [0.008, height - frameT * 0.5, dep * 0.28], DARK)
    }
    // Thin sharp horizontal front louvers recessed slightly behind the outer surround bezel.
    const slatCount = Math.max(2, bars)
    const slatH = Math.min(0.013, (height / (slatCount + 1)) * 0.36)
    for (let i = 0; i < slatCount; i++) {
      const sy = ((i + 1) / (slatCount + 1) - 0.5) * (height - frameT * 0.5)
      m.rounded([0, sy, dep * 0.24], [width - frameT * 0.4, slatH, dep * 0.28], barPaint, 6, 16, 6)
    }
    // True 4-sided hollow perimeter surround bezel framing the grille aperture.
    const fw = width + frameT * 1.4
    const fh = height + frameT * 1.4
    m.rounded([0, fh / 2 - frameT * 0.4, dep * 0.28], [fw, frameT, dep * 0.38], surround, 4.5, 20, 6)
    m.rounded([0, -fh / 2 + frameT * 0.4, dep * 0.28], [fw, frameT, dep * 0.38], surround, 4.5, 20, 6)
    for (const side of [-1, 1]) {
      m.rounded([side * (fw / 2 - frameT * 0.4), 0, dep * 0.28], [frameT, fh, dep * 0.38], surround, 4.5, 20, 6)
    }
  })
}

/** Sculpted recessed lower bumper air intake with textured plastic surround, honeycomb mesh & horizontal vanes. */
export function bumperIntake(
  m: MeshBuilder,
  b: Body,
  y: number,
  width: number,
  height: number,
  vanes = 2,
  lipPaint: Paint = PLASTIC
): void {
  let yy = y
  let at = b.end(0, yy, 1)
  for (let k = 0; k < 20 && at && Math.abs(at.z - b.z(1)) > 0.45; k++) at = b.end(0, (yy -= 0.02), 1)
  if (!at) return
  const dep = 0.085
  const frameT = Math.max(0.015, height * 0.14)
  const d = dep * (0.5 - 0.58)
  m.group([0, yy, at.z + d], [0, at.yaw, 0], () => {
    m.rounded([0, 0, dep * 0.02], [width, height, dep * 0.48], GRILLE_MESH, 6, 20, 8)
    // Lower chin splitter lip + upper intake surround edge.
    m.rounded(
      [0, -height / 2 - frameT * 0.1, dep * 0.24],
      [width + frameT * 2.0, frameT, dep * 0.4],
      lipPaint,
      4.5,
      20,
      6
    )
    m.rounded(
      [0, height / 2 + frameT * 0.05, dep * 0.2],
      [width + frameT * 1.4, frameT * 0.7, dep * 0.34],
      lipPaint,
      4.5,
      20,
      6
    )
    for (const side of [-1, 1]) {
      m.rounded(
        [side * (width / 2 + frameT * 0.3), 0, dep * 0.22],
        [frameT * 0.85, height + frameT * 0.8, dep * 0.36],
        lipPaint,
        4.5,
        16,
        6
      )
    }
    for (let i = 0; i < vanes; i++) {
      const sy = ((i + 1) / (vanes + 1) - 0.5) * height * 0.82
      m.rounded([0, sy, dep * 0.2], [width * 0.95, 0.011, dep * 0.3], lipPaint, 6, 16, 6)
    }
  })
}

/** Sculpted corner fog-lamp pockets with textured plastic housing, chrome trim ring and clear glass fog lens. */
export function fogLamps(
  m: MeshBuilder,
  b: Body,
  x: number,
  y: number,
  size: Vec3 = [0.19, 0.1, 0.075],
  accent: Paint = CHROME
): void {
  for (const side of [-1, 1]) {
    let yy = y
    let at = b.end(side * x, yy, 1)
    for (let k = 0; k < 20 && at && Math.abs(at.z - b.z(1)) > 0.45; k++) at = b.end(side * x, (yy -= 0.02), 1)
    if (!at) continue
    const nx = Math.sin(at.yaw),
      nz = Math.cos(at.yaw)
    const [w, h, dep] = size
    const d = dep * (0.5 - 0.62)
    const lr = Math.min(h * 0.34, w * 0.24)
    m.group([side * x + nx * d, yy, at.z + nz * d], [0, at.yaw, 0], () => {
      m.rounded([0, 0, -dep * 0.08], [w, h, dep * 0.65], PLASTIC, 3.6, 28, 10)
      m.rounded([0, 0, dep * 0.12], [w * 0.84, h * 0.74, dep * 0.38], GRILLE_MESH, 3.6, 24, 8)
      m.lathe(
        'z',
        [side * w * 0.12, 0, dep * 0.24],
        [
          [lr * 1.18, -dep * 0.1],
          [lr * 1.18, dep * 0.12],
          [lr * 0.86, dep * 0.14],
          [lr * 0.82, -dep * 0.04]
        ],
        accent,
        28
      )
      m.rounded([side * w * 0.12, 0, dep * 0.29], [lr * 1.68, lr * 1.68, dep * 0.14], HEAD_LENS, 2.4, 24, 10)
    })
  }
}

/** Pull-style exterior door handle with dark recessed finger cup and contoured grip bar. */
export function doorHandle(m: MeshBuilder, b: Body, z: number, y: number, side: number, s: Paint, len = 0.16): void {
  onSide(m, b, z, y, side, [0.016, 0.044, len * 0.86], DARK, 0.72, 4)
  onSide(m, b, z, y + 0.004, side, [0.032, 0.022, len], s, 0.44, 4.5)
}

/** License plate seated cleanly on the front (`dir` 1) or rear (−1) end. */
export function licensePlate(m: MeshBuilder, b: Body, y: number, dir: 1 | -1, width = 0.44, height = 0.11): void {
  onEnd(m, b, 0, y, dir, [width + 0.025, height + 0.02, 0.03], PLASTIC, 0.6, 8)
  onEnd(m, b, 0, y, dir, [width, height, 0.036], PLATE_WHITE, 0.45, 8)
}

/** Vertical door shut lines and lower sill crease hugging both flanks of `b`. */
export function doorSeams(m: MeshBuilder, b: Body, zs: number[], sillRatio = 0.16): void {
  const steps = 8
  for (const side of [-1, 1]) {
    for (const z of zs) {
      const s = b.section(z)
      const y0 = Math.max(s.low, s.cut) + (s.top - Math.max(s.low, s.cut)) * sillRatio
      const y1 = s.top - 0.035
      if (y1 - y0 < 0.15) continue
      let prev: Vec3 | null = null
      for (let i = 0; i <= steps; i++) {
        const y = y0 + ((y1 - y0) * i) / steps
        const x = b.half(z, y)
        if (x <= 0.1) continue
        const cur: Vec3 = [side * (x + 0.002), y, z]
        if (prev) m.beam(prev, cur, 0.009, DARK)
        prev = cur
      }
    }
    // Lower door shut line connecting the bottom of the first and last vertical seam.
    if (zs.length >= 2) {
      const zMin = Math.min(...zs),
        zMax = Math.max(...zs)
      const n = 10
      let prev: Vec3 | null = null
      for (let i = 0; i <= n; i++) {
        const z = zMin + ((zMax - zMin) * i) / n
        const s = b.section(z)
        const y = Math.max(s.low, s.cut) + (s.top - Math.max(s.low, s.cut)) * sillRatio
        const x = b.half(z, y)
        if (x <= 0.1) continue
        const cur: Vec3 = [side * (x + 0.002), y, z]
        if (prev) m.beam(prev, cur, 0.009, DARK)
        prev = cur
      }
    }
  }
}

/** Pair of dark windscreen wipers resting at the base of the windscreen. */
export function wipers(m: MeshBuilder, b: Body, u: number, width: number): void {
  const z = b.z(u)
  const y = b.top(z) + 0.015
  for (const ox of [-width * 0.28, width * 0.08]) {
    m.beam([ox, y, z + 0.02], [ox + width * 0.34, y + 0.04, z - 0.04], 0.014, DARK)
  }
}

/** Smooth chrome exhaust tailpipe tips at the rear valence. */
export function exhaustTips(m: MeshBuilder, xs: number[], y: number, z: number, radius = 0.038): void {
  for (const x of xs) {
    m.lathe(
      'z',
      [x, y, z],
      [
        [radius, -0.06],
        [radius, 0.06],
        [radius * 0.82, 0.06],
        [radius * 0.82, -0.02]
      ],
      CHROME,
      14
    )
    m.lathe(
      'z',
      [x, y, z - 0.01],
      [
        [0.001, -0.01],
        [radius * 0.78, -0.01],
        [radius * 0.78, 0.02]
      ],
      DARK,
      12
    )
  }
}

/** Smooth protective fender-flare cladding hugging each wheel arch (SUVs and off-road trims). */
export function archFlares(
  m: MeshBuilder,
  b: Body,
  axles: number[],
  r: number,
  arch = 1.16,
  thickness = 0.058,
  out = 0.026,
  s: Paint = PLASTIC
): void {
  const R = r * arch + 0.02
  const segs = 32
  const cross = 16
  for (const side of [-1, 1]) {
    for (const zc of axles) {
      const frontLow = b.section(zc + R + 0.05).low
      const rearLow = b.section(zc - R - 0.05).low
      const a0 = Math.asin(Math.max(-0.35, Math.min(0.45, (frontLow + 0.06 - r) / R)))
      const a1 = Math.PI - Math.asin(Math.max(-0.35, Math.min(0.45, (rearLow + 0.06 - r) / R)))
      const rows: Vec3[][] = []
      for (let i = 0; i <= segs; i++) {
        const a = a0 + ((a1 - a0) * i) / segs
        const ca = Math.cos(a),
          sa = Math.sin(a)
        const rMid = R + thickness * 0.45
        const z = zc + rMid * ca
        const y = r + rMid * sa
        const hx = b.half(z, Math.min(b.top(z) - 0.03, y + thickness * 0.35))
        const xBase = hx > 0.2 ? hx : b.section(z).w * 0.95
        const ringPts: Vec3[] = []
        for (let j = 0; j < cross; j++) {
          const ph = (j / cross) * Math.PI * 2
          const dr = Math.cos(ph) * (thickness * 0.55)
          const dx = Math.sin(ph) * out
          ringPts.push([side * (xBase + out * 0.25 + dx), y + dr * sa, z + dr * ca])
        }
        rows.push(ringPts)
      }
      m.surface(rows, () => s, true, [s, s])
    }
  }
}

/** Horizontal panel shut lines on the bonnet or trunk deck (`u0..u1` along the vehicle). */
export function deckSeams(m: MeshBuilder, b: Body, u0: number, u1: number, widthFrac = 0.78): void {
  const steps = 8
  for (const side of [-1, 1]) {
    let prev: Vec3 | null = null
    for (let i = 0; i <= steps; i++) {
      const u = u0 + ((u1 - u0) * i) / steps
      const z = b.z(u)
      const s = b.section(z)
      const y = s.top + 0.001
      const x = side * s.w * widthFrac
      const cur: Vec3 = [x, y, z]
      if (prev) m.beam(prev, cur, 0.0045, DARK)
      prev = cur
    }
  }
  // Transverse shut line at u0 and u1.
  for (const u of [u0, u1]) {
    const z = b.z(u)
    const s = b.section(z)
    const hw = s.w * widthFrac
    m.beam([-hw, s.top + 0.001, z], [hw, s.top + 0.001, z], 0.0045, DARK)
  }
}
