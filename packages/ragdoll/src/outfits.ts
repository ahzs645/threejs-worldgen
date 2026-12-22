import type { BufferGeometry } from 'three/webgpu'
import { BONE_INDEX, SURFACE_ZONE, resolveAppearance, type ResolvedAppearance } from './appearance.ts'
import type { AppearanceOptions, OutfitPreset } from './options.ts'
import {
  SkinnedMeshBuilder,
  armWeights,
  buildHumanBody,
  legWeights,
  smoothstep,
  spineWeights,
  type SkinEntry,
  type SurfaceProps
} from './body-mesh.ts'

const B = BONE_INDEX

const CLOTH_PRIMARY: SurfaceProps = { roughness: 0.85, metalness: 0, zone: SURFACE_ZONE.primary, detail: 0.7 }
const CLOTH_SECONDARY: SurfaceProps = { roughness: 0.87, metalness: 0, zone: SURFACE_ZONE.secondary, detail: 0.7 }
const LEATHER_SURF: SurfaceProps = { roughness: 0.56, metalness: 0, zone: SURFACE_ZONE.leather, detail: 0.45 }
const TRIM_CLOTH: SurfaceProps = { roughness: 0.72, metalness: 0.12, zone: SURFACE_ZONE.trim, detail: 0.5 }
const TRIM_GOLD: SurfaceProps = { roughness: 0.28, metalness: 0.86, zone: SURFACE_ZONE.trim, detail: 0.2 }
const METAL_PLATE: SurfaceProps = { roughness: 0.26, metalness: 0.86, zone: SURFACE_ZONE.metal, detail: 0.3 }
const METAL_MAIL: SurfaceProps = { roughness: 0.42, metalness: 0.76, zone: SURFACE_ZONE.metal, detail: 0.9 }
const HAIR_SURF: SurfaceProps = { roughness: 0.68, metalness: 0, zone: SURFACE_ZONE.hair, detail: 0.65 }

/**
 * Skin weights for lower hanging garments (skirts, robes, tunic skirts, tabards):
 * blends cleanly from hips to left/right upper leg above mid-thigh, keeping every vertex
 * strictly on mutually adjacent bones.
 */
function lowerGarmentWeights(x: number, y: number): SkinEntry[] {
  if (y >= 0.955) return spineWeights(y)
  const side: 1 | -1 = x >= 0 ? 1 : -1
  if (y >= 0.64) {
    const t = smoothstep(0.955, 0.64, y) * 0.85
    const upper = side > 0 ? B.leftUpperLeg : B.rightUpperLeg
    const ax = Math.abs(x)
    if (ax < 0.095) {
      const sideBias = 0.5 + 0.5 * smoothstep(0, 0.095, ax)
      return [
        [B.hips, 1 - t],
        [upper, t * sideBias],
        [side > 0 ? B.rightUpperLeg : B.leftUpperLeg, t * (1 - sideBias)]
      ]
    }
    return [
      [B.hips, 1 - t],
      [upper, t]
    ]
  }
  return legWeights(side, y)
}

/** Skin weights for a back cloak hanging from shoulders down behind the calves. */
function cloakWeights(x: number, y: number): SkinEntry[] {
  if (y >= 1.24) {
    const t = smoothstep(1.24, 1.38, y)
    return [
      [B.spine, 1 - t],
      [B.chest, t]
    ]
  }
  if (y >= 1.03) {
    const t = smoothstep(1.03, 1.2, y)
    return [
      [B.hips, 1 - t],
      [B.spine, t]
    ]
  }
  if (y >= 0.88) {
    const t = smoothstep(0.88, 1.03, y)
    return [
      [B.hips, 1 - t * 0.4],
      [B.spine, t * 0.4]
    ]
  }
  const t = smoothstep(0.88, 0.46, y) * 0.65
  const ax = Math.abs(x)
  if (ax < 0.05) {
    return [
      [B.hips, 1 - t],
      [B.leftUpperLeg, t * 0.5],
      [B.rightUpperLeg, t * 0.5]
    ]
  }
  return [
    [B.hips, 1 - t],
    [x >= 0 ? B.leftUpperLeg : B.rightUpperLeg, t]
  ]
}

interface TubeRing {
  y: number
  rx: number
  rzFront: number
  rzBack: number
  zOff?: number
  surface?: SurfaceProps
  shade?: number
  pleat?: number
  weightsFn?: (x: number, y: number, z: number) => SkinEntry[]
}

/**
 * Adds a closed lofted garment shell around the torso/hips/legs, automatically splitting vertices
 * at material-zone transitions so trim bands and collars are razor-sharp (never blurry gradients).
 */
function addGarmentTube(
  b: SkinnedMeshBuilder,
  ringsSpec: readonly TubeRing[],
  defaultSurf: SurfaceProps,
  segs = 20,
  options: { halfOffset?: boolean; hemThick?: number; collarThick?: number } = {}
): void {
  const half = options.halfOffset ? 0.5 : 0
  const emitRing = (spec: TubeRing, surf: SurfaceProps, rIdx: number, shadeMul = 1): number[] => {
    const ring: number[] = []
    for (let i = 0; i < segs; i++) {
      const phi = ((i + half) / segs) * Math.PI * 2
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const pleat = spec.pleat ? 1 + spec.pleat * Math.cos(phi * 8) : 1
      const box = Math.pow(Math.abs(sp), 1.65) + Math.pow(Math.abs(cp), 1.65)
      const sq = 1 / Math.pow(Math.max(0.18, box), 1 / 1.65)
      const shape = spec.y > 1.15 && spec.y < 1.44 ? 1 + (sq - 1) * 0.16 : 1
      const x = spec.rx * sp * pleat * shape
      const rz = cp >= 0 ? spec.rzFront : spec.rzBack
      const z = (spec.zOff ?? 0) + rz * cp * pleat * shape
      const pleatShade = spec.pleat ? 1 - 0.08 * (1 - Math.cos(phi * 8)) : 1
      const shade = (spec.shade ?? 1) * pleatShade * shadeMul
      const w = spec.weightsFn ? spec.weightsFn(x, spec.y, z) : lowerGarmentWeights(x, spec.y)
      ring.push(
        b.addVertex(
          x,
          spec.y,
          z,
          i / segs,
          rIdx / Math.max(1, ringsSpec.length - 1),
          b.colorFor(surf.zone, shade),
          w,
          surf
        )
      )
    }
    return ring
  }

  let firstRing: number[] = []
  let prevRing: number[] = []
  let prevSurf: SurfaceProps = ringsSpec[0]?.surface ?? defaultSurf

  for (let r = 0; r < ringsSpec.length; r++) {
    const spec = ringsSpec[r]
    const surf = spec.surface ?? defaultSurf
    if (r === 0) {
      prevRing = emitRing(spec, surf, r)
      firstRing = prevRing
      prevSurf = surf
      continue
    }
    // At a material boundary, close the previous band cleanly on the same ring geometry, then start the new band crisp.
    if (surf.zone !== prevSurf.zone || Math.abs(surf.metalness - prevSurf.metalness) > 0.2) {
      const endPrev = emitRing(spec, prevSurf, r)
      b.stitchRings(prevRing, endPrev, false)
      prevRing = emitRing(spec, surf, r)
      prevSurf = surf
    } else {
      const nextRing = emitRing(spec, surf, r)
      b.stitchRings(prevRing, nextRing, false)
      prevRing = nextRing
    }
  }

  // Turned-in bottom hem lip so skirt/tunic/robe edges have cloth thickness.
  if (options.hemThick && firstRing.length > 0) {
    const bot = ringsSpec[0]
    const surf = bot.surface ?? defaultSurf
    const inset = options.hemThick
    const inner = emitRing(
      {
        ...bot,
        y: bot.y + 0.012,
        rx: Math.max(0.02, bot.rx - inset),
        rzFront: Math.max(0.02, bot.rzFront - inset),
        rzBack: Math.max(0.02, bot.rzBack - inset),
        pleat: 0
      },
      surf,
      0,
      0.62
    )
    b.stitchRings(inner, firstRing, false)
  }

  // Optional tucked-in top collar return so necklines look tailored and solid against the neck.
  if (options.collarThick && prevRing.length > 0) {
    const top = ringsSpec[ringsSpec.length - 1]
    const surf = top.surface ?? defaultSurf
    const inset = options.collarThick
    const inner = emitRing(
      {
        ...top,
        y: top.y - 0.01,
        rx: Math.max(0.04, top.rx - inset),
        rzFront: Math.max(0.04, top.rzFront - inset),
        rzBack: Math.max(0.04, top.rzBack - inset),
        pleat: 0
      },
      surf,
      ringsSpec.length - 1,
      0.58
    )
    b.stitchRings(prevRing, inner, false)
  }
}

/**
 * Adds a vented lower skirt/robe below mid-thigh: two thick, double-sided left and right draped panels
 * that part cleanly at the front and back walking vents so legs stride freely with zero web-stretching
 * and zero poke-through in walk, run, sit or ragdoll poses.
 */
function addSplitSkirtPanels(
  b: SkinnedMeshBuilder,
  rows: readonly {
    y: number
    rx: number
    rzFront: number
    rzBack: number
    zOff?: number
    surf?: SurfaceProps
    shade?: number
    pleat?: number
  }[],
  defaultSurf: SurfaceProps,
  trimSurf: SurfaceProps,
  panelSegs = 10
): void {
  const thickness = 0.011
  for (const side of [1, -1] as const) {
    // Tight front/back vent seam (2°) so standing skirts read as a graceful full-wrap pleated drape.
    const phi0 = side > 0 ? 0.035 : Math.PI + 0.035
    const phi1 = side > 0 ? Math.PI - 0.035 : Math.PI * 2 - 0.035
    const outerStrips: number[][] = []
    const innerStrips: number[][] = []

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]
      const outer: number[] = []
      const inner: number[] = []
      const w = legWeights(side, row.y)
      for (let i = 0; i <= panelSegs; i++) {
        const u = i / panelSegs
        const phi = phi0 + (phi1 - phi0) * u
        const sp = Math.sin(phi)
        const cp = Math.cos(phi)
        const pleat = row.pleat ? 1 + row.pleat * Math.cos(u * Math.PI * 5) : 1
        const rx = row.rx * pleat
        const rz = (cp >= 0 ? row.rzFront : row.rzBack) * pleat
        const x = rx * sp
        const z = (row.zOff ?? 0) + rz * cp
        const isEdge = i === 0 || i === panelSegs
        const surf = isEdge ? trimSurf : (row.surf ?? defaultSurf)
        const fShade = (row.shade ?? 1) * (row.pleat ? 0.94 + 0.06 * Math.cos(u * Math.PI * 5) : 1)
        outer.push(
          b.addVertex(x, row.y, z, u, r / Math.max(1, rows.length - 1), b.colorFor(surf.zone, fShade), w, surf)
        )
        inner.push(
          b.addVertex(
            (rx - thickness) * sp,
            row.y,
            (row.zOff ?? 0) + (rz - thickness) * cp,
            u,
            r / Math.max(1, rows.length - 1),
            b.colorFor(surf.zone, fShade * 0.6),
            w,
            surf
          )
        )
      }
      outerStrips.push(outer)
      innerStrips.push(inner)
    }

    for (let r = 0; r < rows.length - 1; r++) {
      // Split cleanly at horizontal material changes (e.g. gold hem trim band) so hem borders stay crisp.
      const s0 = rows[r].surf ?? defaultSurf
      const s1 = rows[r + 1].surf ?? defaultSurf
      if (s0.zone !== s1.zone) {
        const dupOut: number[] = []
        const dupIn: number[] = []
        const row = rows[r + 1]
        const w = legWeights(side, row.y)
        for (let i = 0; i <= panelSegs; i++) {
          const u = i / panelSegs
          const phi = phi0 + (phi1 - phi0) * u
          const sp = Math.sin(phi)
          const cp = Math.cos(phi)
          const pleat = row.pleat ? 1 + row.pleat * Math.cos(u * Math.PI * 5) : 1
          const rx = row.rx * pleat
          const rz = (cp >= 0 ? row.rzFront : row.rzBack) * pleat
          const surf = i === 0 || i === panelSegs ? trimSurf : s0
          dupOut.push(
            b.addVertex(
              rx * sp,
              row.y,
              (row.zOff ?? 0) + rz * cp,
              u,
              (r + 1) / Math.max(1, rows.length - 1),
              b.colorFor(surf.zone, row.shade ?? 1),
              w,
              surf
            )
          )
          dupIn.push(
            b.addVertex(
              (rx - thickness) * sp,
              row.y,
              (row.zOff ?? 0) + (rz - thickness) * cp,
              u,
              (r + 1) / Math.max(1, rows.length - 1),
              b.colorFor(surf.zone, 0.6),
              w,
              surf
            )
          )
        }
        b.stitchOpen(outerStrips[r], dupOut, false)
        b.stitchOpen(innerStrips[r], dupIn, true)
        b.addQuad(outerStrips[r][0], dupOut[0], dupIn[0], innerStrips[r][0])
        b.addQuad(outerStrips[r][panelSegs], innerStrips[r][panelSegs], dupIn[panelSegs], dupOut[panelSegs])
      } else {
        b.stitchOpen(outerStrips[r], outerStrips[r + 1], false)
        b.stitchOpen(innerStrips[r], innerStrips[r + 1], true)
        b.addQuad(outerStrips[r][0], outerStrips[r + 1][0], innerStrips[r + 1][0], innerStrips[r][0])
        b.addQuad(
          outerStrips[r][panelSegs],
          innerStrips[r][panelSegs],
          innerStrips[r + 1][panelSegs],
          outerStrips[r + 1][panelSegs]
        )
      }
    }
    b.stitchOpen(innerStrips[0], outerStrips[0], false)
  }
}

interface SleeveSection {
  x: number
  y: number
  z: number
  rx: number
  rz: number
  dist: number
  surf?: SurfaceProps
  shade?: number
}

/**
 * Adds a tailored set-in sleeve around one arm (`side = +1` left, `-1` right) with a rounded
 * shoulder-cap dome tucked smoothly into the torso (eliminating any flat horizontal shoulder rim
 * or skin gap) and crisp vertex splits at cuff/bracer material changes.
 */
function addSleeve(
  b: SkinnedMeshBuilder,
  side: 1 | -1,
  sections: readonly SleeveSection[],
  defaultSurf: SurfaceProps,
  segs = 12,
  hemInset = 0.01
): void {
  const first = sections[0]
  const capSurf = first.surf ?? defaultSurf
  // Prepend 2 tailored shoulder-cap rings tucking deeply into the upper torso (zero shoulder/armpit pinhole!).
  const all: SleeveSection[] = [
    { x: side * 0.128, y: 1.444, z: 0.002, rx: 0.064, rz: 0.082, dist: 0.0, surf: capSurf, shade: 0.96 },
    { x: side * 0.172, y: 1.422, z: 0.002, rx: 0.074, rz: 0.084, dist: 0.02, surf: capSurf, shade: 1.02 },
    ...sections
  ]

  const emit = (sec: SleeveSection, surf: SurfaceProps, sIdx: number, shadeMul = 1): number[] => {
    const weights = armWeights(side, sec.y, sec.dist)
    const ring: number[] = []
    for (let k = 0; k < segs; k++) {
      const phi = (k / segs) * Math.PI * 2
      ring.push(
        b.addVertex(
          sec.x + sec.rx * Math.sin(phi),
          sec.y,
          sec.z + sec.rz * Math.cos(phi),
          k / segs,
          sIdx / Math.max(1, all.length - 1),
          b.colorFor(surf.zone, (sec.shade ?? 1) * shadeMul),
          weights,
          surf
        )
      )
    }
    return ring
  }

  // Close the tucked shoulder cap inside the torso cleanly.
  let prev = emit(all[0], capSurf, 0)
  const capCenter = b.addVertex(
    side * 0.125,
    1.452,
    0.002,
    0.5,
    0,
    b.colorFor(capSurf.zone, 0.92),
    [[B.chest, 1]],
    capSurf
  )
  b.capRing(prev, capCenter, false)
  let prevSurf = capSurf

  for (let s = 1; s < all.length; s++) {
    const sec = all[s]
    const surf = sec.surf ?? defaultSurf
    if (
      surf.zone !== prevSurf.zone ||
      Math.abs(surf.metalness - prevSurf.metalness) > 0.2 ||
      Math.abs((surf.detail ?? 0) - (prevSurf.detail ?? 0)) > 0.4
    ) {
      const endPrev = emit(sec, prevSurf, s)
      b.stitchRings(prev, endPrev, true)
      prev = emit(sec, surf, s)
      prevSurf = surf
    } else {
      const next = emit(sec, surf, s)
      b.stitchRings(prev, next, true)
      prev = next
    }
  }

  // Turned-in cuff lip at bottom of sleeve.
  if (hemInset > 0 && prev.length > 0) {
    const last = all[all.length - 1]
    const surf = last.surf ?? defaultSurf
    const inner = emit(
      {
        ...last,
        y: last.y + 0.015,
        rx: Math.max(0.02, last.rx - hemInset),
        rz: Math.max(0.02, last.rz - hemInset)
      },
      surf,
      all.length - 1,
      0.6
    )
    b.stitchRings(prev, inner, true)
  }
}

interface LegSection {
  y: number
  rx: number
  rzFront: number
  rzBack: number
  zOff?: number
  surf?: SurfaceProps
  shade?: number
}

/** Adds fitted trousers or armored greaves/boots over one leg with crisp seam splits at material boundaries. */
function addLegLayer(
  b: SkinnedMeshBuilder,
  side: 1 | -1,
  sections: readonly LegSection[],
  defaultSurf: SurfaceProps,
  segs = 12
): void {
  const cx = side * 0.09
  const emit = (sec: LegSection, surf: SurfaceProps, sIdx: number): number[] => {
    const w = legWeights(side, sec.y)
    const ring: number[] = []
    for (let k = 0; k < segs; k++) {
      const phi = (k / segs) * Math.PI * 2
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const rz = cp >= 0 ? sec.rzFront : sec.rzBack
      ring.push(
        b.addVertex(
          cx + sec.rx * sp,
          sec.y,
          (sec.zOff ?? 0) + rz * cp,
          k / segs,
          sIdx / Math.max(1, sections.length - 1),
          b.colorFor(surf.zone, sec.shade ?? 1),
          w,
          surf
        )
      )
    }
    return ring
  }

  let prevSurf = sections[0]?.surf ?? defaultSurf
  let prev = emit(sections[0], prevSurf, 0)
  for (let s = 1; s < sections.length; s++) {
    const sec = sections[s]
    const surf = sec.surf ?? defaultSurf
    if (surf.zone !== prevSurf.zone || Math.abs(surf.metalness - prevSurf.metalness) > 0.2) {
      const endPrev = emit(sec, prevSurf, s)
      b.stitchRings(prev, endPrev, true)
      prev = emit(sec, surf, s)
      prevSurf = surf
    } else {
      const next = emit(sec, surf, s)
      b.stitchRings(prev, next, true)
      prev = next
    }
  }
}

/** Adds a sculpted leather waist belt with metallic front buckle and optional hip pouch. */
function addBelt(
  b: SkinnedMeshBuilder,
  yCenter: number,
  rx: number,
  rz: number,
  options: { width?: number; buckleSurf?: SurfaceProps; pouch?: boolean; beltSurf?: SurfaceProps } = {}
): void {
  const halfH = (options.width ?? 0.058) * 0.5
  const beltSurf = options.beltSurf ?? LEATHER_SURF
  const buckleSurf = options.buckleSurf ?? TRIM_GOLD
  const segs = 20
  const yBot = yCenter - halfH
  const yTop = yCenter + halfH
  const wMid = spineWeights(yCenter)
  const rings: number[][] = []
  const profile = [
    { y: yBot, dr: 0.0, shade: 0.78 },
    { y: yBot + 0.005, dr: 0.013, shade: 0.96 },
    { y: yTop - 0.005, dr: 0.013, shade: 1.03 },
    { y: yTop, dr: 0.0, shade: 0.8 }
  ]
  for (let p = 0; p < profile.length; p++) {
    const ring: number[] = []
    for (let i = 0; i < segs; i++) {
      const phi = (i / segs) * Math.PI * 2
      ring.push(
        b.addVertex(
          (rx + profile[p].dr) * Math.sin(phi),
          profile[p].y,
          0.004 + (rz + profile[p].dr) * Math.cos(phi),
          i / segs,
          p / (profile.length - 1),
          b.colorFor(beltSurf.zone, profile[p].shade),
          wMid,
          beltSurf
        )
      )
    }
    rings.push(ring)
  }
  for (let p = 0; p < rings.length - 1; p++) b.stitchRings(rings[p], rings[p + 1], false)

  b.addEllipsoid(
    0,
    yCenter,
    rz + 0.02,
    0.032,
    halfH * 1.15,
    0.011,
    10,
    5,
    b.colorFor(buckleSurf.zone, 1.06),
    wMid,
    buckleSurf
  )
  if (options.pouch) {
    const pouchW: SkinEntry[] = [[B.hips, 1]]
    b.addEllipsoid(
      -rx - 0.024,
      yCenter - 0.055,
      0.038,
      0.026,
      0.05,
      0.04,
      8,
      6,
      b.colorFor(LEATHER_SURF.zone, 0.88),
      pouchW,
      LEATHER_SURF
    )
    b.addEllipsoid(
      -rx - 0.034,
      yCenter - 0.038,
      0.055,
      0.008,
      0.008,
      0.008,
      6,
      4,
      b.colorFor(buckleSurf.zone, 1.0),
      pouchW,
      buckleSurf
    )
  }
}

/** Adds cuffed leather boots over the lower shins with turned-down cuff lip. */
function addBootCuffs(
  b: SkinnedMeshBuilder,
  topY: number,
  surf: SurfaceProps = LEATHER_SURF,
  trimSurf?: SurfaceProps
): void {
  for (const side of [1, -1] as const) {
    const sections: LegSection[] = [
      { y: topY + 0.018, rx: 0.068, rzFront: 0.064, rzBack: 0.073, zOff: -0.004, surf: trimSurf ?? surf, shade: 1.06 },
      { y: topY - 0.016, rx: 0.066, rzFront: 0.062, rzBack: 0.071, zOff: -0.004, surf: trimSurf ?? surf, shade: 0.94 },
      { y: topY - 0.024, rx: 0.058, rzFront: 0.056, rzBack: 0.065, zOff: -0.004, surf, shade: 0.92 },
      { y: 0.19, rx: 0.052, rzFront: 0.051, rzBack: 0.056, zOff: -0.003, surf, shade: 0.98 },
      { y: 0.095, rx: 0.049, rzFront: 0.057, rzBack: 0.055, zOff: 0.002, surf, shade: 0.92 }
    ]
    addLegLayer(b, side, sections, surf, 12)
  }
}

// ============================================================================
// Hair & Sculpted Continuous Beard
// ============================================================================

/** Builds seeded procedural hair (`cropped`, `long`, `tied`, `bald`) and continuous sculpted beard. */
function buildHairAndBeard(b: SkinnedMeshBuilder, headgear: 'none' | 'hood' | 'hat'): void {
  const { hair, beard } = b.appearance
  const headW: SkinEntry[] = [[B.head, 1]]

  if (hair !== 'bald') {
    if (headgear === 'none') {
      buildHairCap(b, hair === 'long' ? 1.05 : 1.01)
      if (hair === 'cropped') {
        // Soft layered hairline bangs across the forehead.
        const bangSegs = 8
        const topRow: number[] = []
        const botRow: number[] = []
        for (let i = 0; i <= bangSegs; i++) {
          const u = i / bangSegs
          const phi = (-52 + 104 * u) * (Math.PI / 180)
          const sp = Math.sin(phi)
          const cp = Math.cos(phi)
          const wave = 0.005 * Math.sin(u * Math.PI * 5)
          topRow.push(
            b.addVertex(
              0.088 * sp,
              1.716,
              0.01 + 0.096 * cp,
              u,
              1,
              b.colorFor(SURFACE_ZONE.hair, 1.04),
              headW,
              HAIR_SURF
            )
          )
          botRow.push(
            b.addVertex(
              0.089 * sp,
              1.69 + wave,
              0.012 + 0.098 * cp,
              u,
              0,
              b.colorFor(SURFACE_ZONE.hair, 0.92),
              headW,
              HAIR_SURF
            )
          )
        }
        b.stitchOpen(botRow, topRow, false)
      } else if (hair === 'long') {
        buildLongHairCurtain(b, false)
      } else if (hair === 'tied') {
        // Snug hair tie + tapered ponytail hugging the nape of the neck (zero floating gap!).
        b.addEllipsoid(
          0,
          1.644,
          -0.09,
          0.022,
          0.018,
          0.016,
          8,
          5,
          b.colorFor(SURFACE_ZONE.trim, 0.95),
          headW,
          TRIM_CLOTH
        )
        const tailRings: number[][] = []
        const tailSteps = [
          { y: 1.644, z: -0.094, rx: 0.024, rz: 0.02, neckW: 0.0 },
          { y: 1.608, z: -0.106, rx: 0.03, rz: 0.024, neckW: 0.18 },
          { y: 1.56, z: -0.108, rx: 0.026, rz: 0.02, neckW: 0.48 },
          { y: 1.51, z: -0.1, rx: 0.017, rz: 0.014, neckW: 0.76 },
          { y: 1.472, z: -0.092, rx: 0.008, rz: 0.008, neckW: 0.88 }
        ]
        for (let s = 0; s < tailSteps.length; s++) {
          const st = tailSteps[s]
          const w: SkinEntry[] =
            st.neckW > 0
              ? [
                  [B.head, 1 - st.neckW],
                  [B.neck, st.neckW]
                ]
              : [[B.head, 1]]
          const ring: number[] = []
          for (let k = 0; k < 10; k++) {
            const phi = (k / 10) * Math.PI * 2
            ring.push(
              b.addVertex(
                st.rx * Math.sin(phi),
                st.y,
                st.z + st.rz * Math.cos(phi),
                k / 10,
                s / (tailSteps.length - 1),
                b.colorFor(SURFACE_ZONE.hair, 0.92 + 0.08 * (1 - s / tailSteps.length)),
                w,
                HAIR_SURF
              )
            )
          }
          tailRings.push(ring)
        }
        for (let s = 0; s < tailRings.length - 1; s++) b.stitchRings(tailRings[s], tailRings[s + 1], true)
        const tailTip = b.addVertex(
          0,
          1.458,
          -0.088,
          0.5,
          1,
          b.colorFor(SURFACE_ZONE.hair, 0.82),
          [
            [B.head, 0.12],
            [B.neck, 0.88]
          ],
          HAIR_SURF
        )
        b.capRing(tailRings[tailRings.length - 1], tailTip, true)
      }
    } else if (headgear === 'hat') {
      // Soft curved back hair tucking smoothly behind the ears under the wizard hat brim.
      buildLongHairCurtain(b, true)
    } else {
      // Under a ranger hood: subtle forehead hairline fringe visible under the front hood edge.
      const bangSegs = 6
      const topRow: number[] = []
      const botRow: number[] = []
      for (let i = 0; i <= bangSegs; i++) {
        const u = i / bangSegs
        const phi = (-42 + 84 * u) * (Math.PI / 180)
        const sp = Math.sin(phi)
        const cp = Math.cos(phi)
        topRow.push(
          b.addVertex(0.082 * sp, 1.712, 0.01 + 0.092 * cp, u, 1, b.colorFor(SURFACE_ZONE.hair, 0.88), headW, HAIR_SURF)
        )
        botRow.push(
          b.addVertex(
            0.084 * sp,
            1.692,
            0.012 + 0.094 * cp,
            u,
            0,
            b.colorFor(SURFACE_ZONE.hair, 0.84),
            headW,
            HAIR_SURF
          )
        )
      }
      b.stitchOpen(botRow, topRow, false)
    }
  }

  // Continuous sculpted lofted beard hugging the jawline, chin and upper lip (no lumpy spheres!).
  if (beard) {
    buildSculptedBeard(b, b.appearance.outfit === 'mage')
  }
}

/** Continuous smooth U-shaped sculpted beard wrapping the lower cheeks, jawline, chin and moustache (100% head). */
function buildSculptedBeard(b: SkinnedMeshBuilder, longWizard: boolean): void {
  const headW: SkinEntry[] = [[B.head, 1]]
  const segs = 12
  const maxPhi = (84 * Math.PI) / 180 // cheek sideburns -> chin -> opposite sideburns
  const rows = longWizard
    ? [
        { yCenter: 1.63, yDip: 0.02, rx: 0.082, rz: 0.104, shade: 0.96 },
        { yCenter: 1.606, yDip: 0.022, rx: 0.084, rz: 0.108, shade: 1.0 },
        { yCenter: 1.576, yDip: 0.036, rx: 0.074, rz: 0.108, shade: 0.98 },
        { yCenter: 1.545, yDip: 0.056, rx: 0.05, rz: 0.106, shade: 0.92 },
        { yCenter: 1.515, yDip: 0.068, rx: 0.024, rz: 0.102, shade: 0.85 }
      ]
    : [
        { yCenter: 1.632, yDip: 0.018, rx: 0.082, rz: 0.103, shade: 0.95 },
        { yCenter: 1.608, yDip: 0.02, rx: 0.083, rz: 0.106, shade: 1.0 },
        { yCenter: 1.582, yDip: 0.026, rx: 0.072, rz: 0.105, shade: 0.96 },
        { yCenter: 1.564, yDip: 0.024, rx: 0.05, rz: 0.094, shade: 0.86 }
      ]

  const strips: number[][] = []
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]
    const strip: number[] = []
    for (let i = 0; i <= segs; i++) {
      const u = i / segs
      const phi = -maxPhi + 2 * maxPhi * u
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const front = Math.max(0, cp)
      const y = row.yCenter - row.yDip * Math.pow(front, 1.4)
      // Tuck outer cheek edges snugly into the face skin so there are zero hard floating flaps.
      const edgeTuck = 1 - 0.08 * Math.pow(Math.abs(u * 2 - 1), 3)
      const x = row.rx * sp * edgeTuck
      const z = 0.01 + row.rz * cp * edgeTuck
      strip.push(
        b.addVertex(x, y, z, u, 1 - r / (rows.length - 1), b.colorFor(SURFACE_ZONE.hair, row.shade), headW, HAIR_SURF)
      )
    }
    strips.push(strip)
  }
  for (let r = 0; r < strips.length - 1; r++) b.stitchOpen(strips[r], strips[r + 1], true)

  // Close the underside of the beard cleanly under the chin.
  const underChin = b.addVertex(
    0,
    longWizard ? 1.468 : 1.548,
    longWizard ? 0.088 : 0.072,
    0.5,
    0,
    b.colorFor(SURFACE_ZONE.hair, 0.78),
    headW,
    HAIR_SURF
  )
  const last = strips[strips.length - 1]
  for (let i = 0; i < last.length - 1; i++) b.addTri(last[i + 1], last[i], underChin)

  // Clean integrated moustache band across the upper lip.
  const mTop: number[] = []
  const mBot: number[] = []
  for (let i = 0; i <= 8; i++) {
    const u = i / 8
    const s = u * 2 - 1
    const arch = 1 - s * s
    const x = 0.036 * s
    const z = 0.098 + 0.012 * arch
    mTop.push(b.addVertex(x, 1.622 + 0.004 * arch, z, u, 1, b.colorFor(SURFACE_ZONE.hair, 0.98), headW, HAIR_SURF))
    mBot.push(
      b.addVertex(x, 1.61 + 0.002 * arch, z + 0.003, u, 0, b.colorFor(SURFACE_ZONE.hair, 0.9), headW, HAIR_SURF)
    )
  }
  b.stitchOpen(mBot, mTop, false)
}

/** Smooth sculpted cranial hair cap hugging the forehead hairline, sides and full back nape (zero scalp clipping). */
function buildHairCap(b: SkinnedMeshBuilder, puff = 1.02): void {
  const headW: SkinEntry[] = [[B.head, 1]]
  const segs = 18
  const layers = [
    // Lower back nape (`yBase = 1.588` at -Z) rising cleanly to hairline (`1.696` at +Z) so rear view looks natural!
    { t: 0.0, yBase: 1.588, yFrontLift: 0.106, rx: 0.094 * puff, rzF: 0.098 * puff, rzB: 0.108 * puff, shade: 0.85 },
    { t: 0.35, yBase: 1.654, yFrontLift: 0.05, rx: 0.098 * puff, rzF: 0.103 * puff, rzB: 0.112 * puff, shade: 0.96 },
    { t: 0.72, yBase: 1.716, yFrontLift: 0.014, rx: 0.09 * puff, rzF: 0.098 * puff, rzB: 0.104 * puff, shade: 1.04 },
    { t: 0.94, yBase: 1.752, yFrontLift: 0.002, rx: 0.054 * puff, rzF: 0.06 * puff, rzB: 0.064 * puff, shade: 1.08 }
  ]
  const rings: number[][] = []
  for (let r = 0; r < layers.length; r++) {
    const l = layers[r]
    const ring: number[] = []
    for (let i = 0; i < segs; i++) {
      const phi = (i / segs) * Math.PI * 2
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const front = Math.max(0, cp)
      // Arch cleanly over the ears while keeping the back of the head covered down to the nape.
      const sideArch = r === 0 ? Math.max(0, 1 - Math.abs(cp) * 1.9) * 0.052 : 0
      const y = l.yBase + l.yFrontLift * Math.pow(front, 1.25) + sideArch
      const rz = cp >= 0 ? l.rzF : l.rzB
      ring.push(
        b.addVertex(
          l.rx * sp,
          y,
          0.008 + rz * cp,
          i / segs,
          l.t,
          b.colorFor(SURFACE_ZONE.hair, l.shade * (0.96 + 0.04 * Math.cos(phi * 6))),
          headW,
          HAIR_SURF
        )
      )
    }
    rings.push(ring)
  }
  for (let r = 0; r < rings.length - 1; r++) b.stitchRings(rings[r], rings[r + 1], false)
  const top = b.addVertex(0, 1.766, 0.005, 0.5, 1, b.colorFor(SURFACE_ZONE.hair, 1.08), headW, HAIR_SURF)
  b.capRing(rings[rings.length - 1], top, false)
}

/** Tapered, curved back hair locks flowing smoothly behind the ears onto the nape/upper back. */
function buildLongHairCurtain(b: SkinnedMeshBuilder, shortUnderHat: boolean): void {
  const segs = 12
  const rows = shortUnderHat
    ? [
        { y: 1.682, rx: 0.09, rz: 0.1, neckW: 0.0, arcDeg: 108, shade: 0.96 },
        { y: 1.622, rx: 0.092, rz: 0.104, neckW: 0.15, arcDeg: 118, shade: 0.94 },
        { y: 1.56, rx: 0.082, rz: 0.096, neckW: 0.55, arcDeg: 132, shade: 0.86 }
      ]
    : [
        { y: 1.672, rx: 0.094, rz: 0.105, neckW: 0.0, arcDeg: 95, shade: 1.0 },
        { y: 1.61, rx: 0.098, rz: 0.11, neckW: 0.22, arcDeg: 102, shade: 0.96 },
        { y: 1.545, rx: 0.096, rz: 0.112, neckW: 0.56, arcDeg: 112, shade: 0.92 },
        { y: 1.488, rx: 0.084, rz: 0.104, neckW: 0.86, arcDeg: 126, shade: 0.84 }
      ]
  const strips: number[][] = []
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]
    const w: SkinEntry[] =
      row.neckW > 0
        ? [
            [B.head, 1 - row.neckW],
            [B.neck, row.neckW]
          ]
        : [[B.head, 1]]
    const startPhi = (row.arcDeg * Math.PI) / 180
    const endPhi = ((360 - row.arcDeg) * Math.PI) / 180
    const strip: number[] = []
    for (let i = 0; i <= segs; i++) {
      const u = i / segs
      const phi = startPhi + (endPhi - startPhi) * u
      // Taper gently toward the side edges so hair hugs behind the ears (never flat cheek planks).
      const centerWeight = Math.sin(u * Math.PI)
      const radScale = 0.92 + 0.08 * centerWeight
      strip.push(
        b.addVertex(
          row.rx * Math.sin(phi) * radScale,
          row.y - 0.014 * centerWeight,
          0.004 + row.rz * Math.cos(phi) * radScale,
          u,
          r / (rows.length - 1),
          b.colorFor(SURFACE_ZONE.hair, row.shade),
          w,
          HAIR_SURF
        )
      )
    }
    strips.push(strip)
  }
  for (let r = 0; r < strips.length - 1; r++) b.stitchOpen(strips[r], strips[r + 1], true)
}

// ============================================================================
// Fantasy Outfit 1: Villager
// ============================================================================

/** Villager: linen tunic with clean collar & hem trim, leather belt + pouch, trousers or skirt, cuffed leather boots. */
function buildWorkwear(b: SkinnedMeshBuilder): void {
  const courier = b.appearance.outfit === 'courier'
  const { skirt } = b.appearance

  // A shell jacket with a dark hem, reflective yoke and stand collar.
  if (courier)
    addGarmentTube(
      b,
      [
        { y: 0.82, rx: 0.202, rzFront: 0.152, rzBack: 0.149, zOff: 0, surface: CLOTH_SECONDARY, shade: 0.85 },
        { y: 0.87, rx: 0.201, rzFront: 0.15, rzBack: 0.148, zOff: 0, surface: CLOTH_PRIMARY, shade: 0.94 },
        { y: 1.04, rx: 0.173, rzFront: 0.126, rzBack: 0.128, zOff: 0, surface: CLOTH_PRIMARY, shade: 1 },
        { y: 1.24, rx: 0.191, rzFront: 0.139, rzBack: 0.133, zOff: 0, surface: CLOTH_PRIMARY, shade: 1 },
        { y: 1.28, rx: 0.199, rzFront: 0.141, rzBack: 0.134, zOff: 0, surface: TRIM_CLOTH, shade: 1 },
        { y: 1.32, rx: 0.204, rzFront: 0.142, rzBack: 0.134, zOff: 0, surface: TRIM_CLOTH, shade: 1 },
        { y: 1.36, rx: 0.207, rzFront: 0.137, rzBack: 0.13, zOff: 0, surface: CLOTH_PRIMARY, shade: 1 },
        { y: 1.43, rx: 0.193, rzFront: 0.12, rzBack: 0.12, zOff: 0, surface: CLOTH_PRIMARY, shade: 1 },
        { y: 1.46, rx: 0.102, rzFront: 0.094, rzBack: 0.096, zOff: 0, surface: CLOTH_SECONDARY, shade: 1 },
        { y: 1.515, rx: 0.097, rzFront: 0.093, rzBack: 0.092, zOff: 0, surface: CLOTH_SECONDARY, shade: 1 }
      ],
      CLOTH_PRIMARY,
      20,
      { halfOffset: true, hemThick: 0.01, collarThick: 0.01 }
    )
  else
    addGarmentTube(
      b,
      [
        { y: 0.725, rx: 0.214, rzFront: 0.154, rzBack: 0.16, zOff: 0.0, surface: TRIM_CLOTH, shade: 0.98, pleat: 0.02 },
        {
          y: 0.76,
          rx: 0.208,
          rzFront: 0.148,
          rzBack: 0.154,
          zOff: 0.0,
          surface: CLOTH_PRIMARY,
          shade: 0.96,
          pleat: 0.018
        },
        {
          y: 0.875,
          rx: 0.194,
          rzFront: 0.136,
          rzBack: 0.144,
          zOff: 0.0,
          surface: CLOTH_PRIMARY,
          shade: 0.99,
          pleat: 0.012
        },
        { y: 0.995, rx: 0.164, rzFront: 0.116, rzBack: 0.122, zOff: 0.002, surface: CLOTH_PRIMARY, shade: 0.95 },
        { y: 1.095, rx: 0.152, rzFront: 0.114, rzBack: 0.112, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.0 },
        { y: 1.215, rx: 0.172, rzFront: 0.128, rzBack: 0.122, zOff: 0.005, surface: CLOTH_PRIMARY, shade: 1.02 },
        { y: 1.33, rx: 0.196, rzFront: 0.136, rzBack: 0.126, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.04 },
        { y: 1.43, rx: 0.186, rzFront: 0.116, rzBack: 0.112, zOff: 0.002, surface: CLOTH_PRIMARY, shade: 1.01 },
        { y: 1.466, rx: 0.098, rzFront: 0.084, rzBack: 0.088, zOff: 0.003, surface: TRIM_CLOTH, shade: 1.0 },
        { y: 1.484, rx: 0.074, rzFront: 0.072, rzBack: 0.075, zOff: 0.004, surface: TRIM_CLOTH, shade: 1.04 }
      ],
      CLOTH_PRIMARY,
      20,
      { halfOffset: true, hemThick: 0.014, collarThick: 0.01 }
    )

  // Tailored set-in rolled linen sleeves down to mid-forearm.
  for (const side of [1, -1] as const) {
    addSleeve(
      b,
      side,
      [
        { x: side * 0.2, y: 1.375, z: 0.002, rx: 0.068, rz: 0.07, dist: 0.045, shade: 1.02 },
        { x: side * 0.207, y: 1.295, z: 0.0, rx: 0.06, rz: 0.063, dist: 0.11, shade: 1.0 },
        { x: side * 0.213, y: 1.205, z: 0.0, rx: 0.058, rz: 0.06, dist: 0.2, shade: 0.98 },
        { x: side * 0.216, y: 1.125, z: -0.002, rx: 0.056, rz: 0.058, dist: 0.28, shade: 0.96 },
        { x: side * 0.222, y: 1.025, z: 0.003, rx: 0.05, rz: 0.052, dist: 0.38, shade: 0.95 },
        { x: side * 0.225, y: 0.992, z: 0.004, rx: 0.055, rz: 0.057, dist: 0.41, surf: TRIM_CLOTH, shade: 1.02 },
        ...(courier
          ? [
              { x: side * 0.228, y: 0.93, z: 0.007, rx: 0.05, rz: 0.05, dist: 0.47, surf: CLOTH_PRIMARY, shade: 1 },
              { x: side * 0.23, y: 0.86, z: 0.01, rx: 0.044, rz: 0.044, dist: 0.54, surf: CLOTH_SECONDARY, shade: 1 }
            ]
          : [])
      ],
      CLOTH_PRIMARY,
      12,
      0.012
    )
  }

  if (!courier) addBelt(b, 1.015, 0.16, 0.116, { width: 0.056, pouch: true })

  // Fitted trousers (or dark under-hose beneath the skirt).
  for (const side of [1, -1] as const) {
    addLegLayer(
      b,
      side,
      [
        { y: 0.855, rx: 0.094, rzFront: 0.098, rzBack: 0.102, zOff: -0.002, shade: skirt ? 0.72 : 0.98 },
        { y: 0.7, rx: 0.083, rzFront: 0.086, rzBack: 0.088, zOff: 0.0, shade: skirt ? 0.74 : 1.0 },
        { y: 0.545, rx: 0.07, rzFront: 0.072, rzBack: 0.07, zOff: 0.002, shade: skirt ? 0.72 : 0.98 },
        { y: 0.495, rx: 0.067, rzFront: 0.072, rzBack: 0.066, zOff: 0.003, shade: skirt ? 0.7 : 0.96 },
        { y: 0.435, rx: 0.065, rzFront: 0.066, rzBack: 0.068, zOff: 0.0, shade: skirt ? 0.72 : 0.98 },
        { y: 0.34, rx: 0.066, rzFront: 0.061, rzBack: 0.074, zOff: -0.005, shade: skirt ? 0.7 : 0.96 },
        { y: 0.255, rx: 0.056, rzFront: 0.055, rzBack: 0.06, zOff: -0.004, shade: skirt ? 0.68 : 0.92 }
      ],
      CLOTH_SECONDARY,
      12
    )
  }

  if (skirt) {
    // Skirt sits tucked neatly UNDER the tunic hem (zero hip Z-fighting!), flaring cleanly below y = 0.74.
    addSplitSkirtPanels(
      b,
      [
        {
          y: 0.285,
          rx: 0.232,
          rzFront: 0.184,
          rzBack: 0.19,
          zOff: -0.004,
          surf: TRIM_CLOTH,
          shade: 0.98,
          pleat: 0.032
        },
        {
          y: 0.32,
          rx: 0.226,
          rzFront: 0.178,
          rzBack: 0.184,
          zOff: -0.004,
          surf: CLOTH_SECONDARY,
          shade: 0.95,
          pleat: 0.028
        },
        {
          y: 0.46,
          rx: 0.212,
          rzFront: 0.162,
          rzBack: 0.168,
          zOff: -0.002,
          surf: CLOTH_SECONDARY,
          shade: 0.98,
          pleat: 0.022
        },
        {
          y: 0.6,
          rx: 0.198,
          rzFront: 0.146,
          rzBack: 0.152,
          zOff: 0.0,
          surf: CLOTH_SECONDARY,
          shade: 0.99,
          pleat: 0.016
        },
        {
          y: 0.74,
          rx: 0.186,
          rzFront: 0.132,
          rzBack: 0.138,
          zOff: 0.0,
          surf: CLOTH_SECONDARY,
          shade: 0.96,
          pleat: 0.01
        }
      ],
      CLOTH_SECONDARY,
      TRIM_CLOTH
    )
  }

  addBootCuffs(b, 0.275, LEATHER_SURF)
}

// ============================================================================
// Fantasy Outfit 2: Ranger
// ============================================================================

/** Ranger: continuous cowl-to-hood cloak, leather jerkin, forearm bracers, rugged trousers and tall boots. */
function buildRangerOutfit(b: SkinnedMeshBuilder): void {
  // Fitted leather jerkin with clean collar and generous chest clearance (zero poke-through).
  addGarmentTube(
    b,
    [
      { y: 0.775, rx: 0.196, rzFront: 0.134, rzBack: 0.14, zOff: 0.0, surface: LEATHER_SURF, shade: 0.94 },
      { y: 0.895, rx: 0.182, rzFront: 0.124, rzBack: 0.132, zOff: 0.0, surface: CLOTH_PRIMARY, shade: 0.97 },
      { y: 0.995, rx: 0.164, rzFront: 0.116, rzBack: 0.12, zOff: 0.002, surface: CLOTH_PRIMARY, shade: 0.98 },
      { y: 1.095, rx: 0.154, rzFront: 0.114, rzBack: 0.114, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.02 },
      { y: 1.215, rx: 0.174, rzFront: 0.13, rzBack: 0.124, zOff: 0.005, surface: CLOTH_PRIMARY, shade: 1.04 },
      { y: 1.335, rx: 0.196, rzFront: 0.138, rzBack: 0.128, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.04 },
      { y: 1.43, rx: 0.186, rzFront: 0.118, rzBack: 0.114, zOff: 0.002, surface: CLOTH_PRIMARY, shade: 1.0 },
      { y: 1.474, rx: 0.088, rzFront: 0.078, rzBack: 0.082, zOff: 0.003, surface: LEATHER_SURF, shade: 0.95 }
    ],
    CLOTH_PRIMARY,
    20,
    { halfOffset: true, hemThick: 0.012, collarThick: 0.01 }
  )

  // Tailored set-in forest sleeves + crisp leather archery bracers with gold wrist bands.
  for (const side of [1, -1] as const) {
    addSleeve(
      b,
      side,
      [
        { x: side * 0.2, y: 1.375, z: 0.002, rx: 0.068, rz: 0.07, dist: 0.045, surf: CLOTH_SECONDARY, shade: 0.98 },
        { x: side * 0.207, y: 1.295, z: 0.0, rx: 0.06, rz: 0.062, dist: 0.11, surf: CLOTH_SECONDARY, shade: 1.0 },
        { x: side * 0.213, y: 1.2, z: 0.0, rx: 0.055, rz: 0.057, dist: 0.2, surf: CLOTH_SECONDARY, shade: 0.98 },
        { x: side * 0.216, y: 1.125, z: -0.002, rx: 0.052, rz: 0.053, dist: 0.28, surf: CLOTH_SECONDARY, shade: 0.95 },
        { x: side * 0.22, y: 1.065, z: 0.002, rx: 0.054, rz: 0.056, dist: 0.34, surf: LEATHER_SURF, shade: 1.02 },
        { x: side * 0.224, y: 0.995, z: 0.004, rx: 0.05, rz: 0.052, dist: 0.41, surf: LEATHER_SURF, shade: 1.05 },
        { x: side * 0.229, y: 0.915, z: 0.005, rx: 0.043, rz: 0.047, dist: 0.49, surf: TRIM_GOLD, shade: 1.0 }
      ],
      CLOTH_SECONDARY,
      12,
      0.008
    )
  }

  addBelt(b, 1.015, 0.162, 0.118, { width: 0.062, pouch: true })

  // Shoulder mantle / cowl strictly outside the jerkin (+18 mm clearance -> zero shoulder clipping!).
  addGarmentTube(
    b,
    [
      {
        y: 1.285,
        rx: 0.236,
        rzFront: 0.158,
        rzBack: 0.16,
        zOff: -0.004,
        surface: TRIM_CLOTH,
        shade: 0.96,
        weightsFn: () => [[B.chest, 1]]
      },
      {
        y: 1.318,
        rx: 0.232,
        rzFront: 0.154,
        rzBack: 0.156,
        zOff: -0.004,
        surface: CLOTH_SECONDARY,
        shade: 0.98,
        weightsFn: () => [[B.chest, 1]]
      },
      {
        y: 1.41,
        rx: 0.216,
        rzFront: 0.136,
        rzBack: 0.14,
        zOff: -0.002,
        surface: CLOTH_SECONDARY,
        shade: 1.04,
        weightsFn: () => [[B.chest, 1]]
      },
      {
        y: 1.482,
        rx: 0.106,
        rzFront: 0.094,
        rzBack: 0.104,
        zOff: -0.002,
        surface: CLOTH_SECONDARY,
        shade: 1.0,
        weightsFn: () => [
          [B.chest, 0.5],
          [B.neck, 0.5]
        ]
      }
    ],
    CLOTH_SECONDARY,
    20,
    { halfOffset: true, hemThick: 0.012 }
  )
  // Metallic cloak brooch at upper chest.
  b.addEllipsoid(
    0,
    1.392,
    0.152,
    0.025,
    0.022,
    0.014,
    10,
    5,
    b.colorFor(TRIM_GOLD.zone, 1.08),
    [[B.chest, 1]],
    TRIM_GOLD
  )

  // Snug, continuous ranger hood anchored directly into the neck cowl (ZERO floating sky gap!).
  buildRangerHood(b)

  // Trailing woodland cloak hanging behind the shoulders and legs.
  buildBackCloak(b, CLOTH_SECONDARY, TRIM_CLOTH)

  // Rugged trousers + tall cuffed ranger boots.
  for (const side of [1, -1] as const) {
    addLegLayer(
      b,
      side,
      [
        { y: 0.855, rx: 0.093, rzFront: 0.097, rzBack: 0.101, zOff: -0.002, shade: 0.96 },
        { y: 0.7, rx: 0.082, rzFront: 0.085, rzBack: 0.087, zOff: 0.0, shade: 1.0 },
        { y: 0.545, rx: 0.069, rzFront: 0.071, rzBack: 0.069, zOff: 0.002, shade: 0.98 },
        { y: 0.495, rx: 0.066, rzFront: 0.071, rzBack: 0.065, zOff: 0.003, shade: 0.95 },
        { y: 0.435, rx: 0.064, rzFront: 0.065, rzBack: 0.067, zOff: 0.0, shade: 0.96 },
        { y: 0.365, rx: 0.064, rzFront: 0.06, rzBack: 0.072, zOff: -0.005, shade: 0.92 }
      ],
      CLOTH_PRIMARY,
      12
    )
  }
  addBootCuffs(b, 0.375, LEATHER_SURF, LEATHER_SURF)
}

/**
 * Snug, continuous medieval ranger hood rising directly out of the neck cowl (`y = 1.475`) up over the
 * crown (`y = 1.766`), framing the face closely with a dark lined interior so zero sky gap ever shows.
 */
function buildRangerHood(b: SkinnedMeshBuilder): void {
  const segs = 16
  // Lofted upward from the neck cowl ring (`y = 1.475`) into a sculpted hood hugging the skull,
  // opening cleanly across the front face (`|phi| < 52°` above the chin!).
  const cowlRings = [
    {
      y: 1.475,
      rx: 0.106,
      rzF: 0.094,
      rzB: 0.105,
      zOff: -0.002,
      w: [
        [B.chest, 0.45],
        [B.neck, 0.55]
      ] as SkinEntry[],
      shade: 0.96
    },
    { y: 1.525, rx: 0.098, rzF: 0.09, rzB: 0.104, zOff: -0.001, w: [[B.neck, 1]] as SkinEntry[], shade: 0.98 },
    {
      y: 1.568,
      rx: 0.098,
      rzF: 0.096,
      rzB: 0.108,
      zOff: 0.002,
      w: [
        [B.neck, 0.45],
        [B.head, 0.55]
      ] as SkinEntry[],
      shade: 1.0
    }
  ]
  const baseRings: number[][] = []
  for (let r = 0; r < cowlRings.length; r++) {
    const cr = cowlRings[r]
    const ring: number[] = []
    for (let i = 0; i < segs; i++) {
      const phi = (i / segs) * Math.PI * 2
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const rz = cp >= 0 ? cr.rzF : cr.rzB
      ring.push(
        b.addVertex(
          cr.rx * sp,
          cr.y,
          cr.zOff + rz * cp,
          i / segs,
          r / 4,
          b.colorFor(CLOTH_SECONDARY.zone, cr.shade),
          cr.w,
          CLOTH_SECONDARY
        )
      )
    }
    baseRings.push(ring)
  }
  b.stitchRings(baseRings[0], baseRings[1], false)
  b.stitchRings(baseRings[1], baseRings[2], false)

  // Upper hood shell wrapping the sides, back and crown snugly (only ~12 mm outside the skull — zero sky gaps!)
  // from right cheek (+56°) around back (180°) to left cheek (304°), closing cleanly over the forehead/crown.
  const hoodSegs = 14
  const startPhi = (54 * Math.PI) / 180
  const endPhi = (306 * Math.PI) / 180
  const layers = [
    {
      y: 1.568,
      yFrontDrop: 0.0,
      rx: 0.098,
      rzF: 0.098,
      rzB: 0.112,
      zOff: 0.002,
      w: [
        [B.neck, 0.4],
        [B.head, 0.6]
      ] as SkinEntry[],
      shade: 0.98
    },
    {
      y: 1.62,
      yFrontDrop: 0.0,
      rx: 0.102,
      rzF: 0.102,
      rzB: 0.12,
      zOff: 0.002,
      w: [[B.head, 1]] as SkinEntry[],
      shade: 1.02
    },
    {
      y: 1.682,
      yFrontDrop: 0.0,
      rx: 0.1,
      rzF: 0.108,
      rzB: 0.124,
      zOff: 0.002,
      w: [[B.head, 1]] as SkinEntry[],
      shade: 1.04
    },
    {
      y: 1.732,
      yFrontDrop: -0.004,
      rx: 0.088,
      rzF: 0.108,
      rzB: 0.118,
      zOff: 0.002,
      w: [[B.head, 1]] as SkinEntry[],
      shade: 1.04
    },
    {
      y: 1.762,
      yFrontDrop: -0.008,
      rx: 0.052,
      rzF: 0.092,
      rzB: 0.102,
      zOff: -0.002,
      w: [[B.head, 1]] as SkinEntry[],
      shade: 1.02
    }
  ]
  const outStrips: number[][] = []
  const inStrips: number[][] = []
  for (let r = 0; r < layers.length; r++) {
    const l = layers[r]
    const oStrip: number[] = []
    const iStrip: number[] = []
    for (let i = 0; i <= hoodSegs; i++) {
      const u = i / hoodSegs
      const phi = startPhi + (endPhi - startPhi) * u
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const isTrim = i === 0 || i === hoodSegs
      const surf = isTrim ? TRIM_CLOTH : CLOTH_SECONDARY
      const rz = cp >= 0 ? l.rzF : l.rzB
      // Slight pointed hood peak at back (cp < -0.6).
      const tailPull = cp < -0.5 && r >= 1 && r <= 3 ? 0.032 * (-cp - 0.5) * 2 : 0
      const x = l.rx * sp
      const z = l.zOff + rz * cp - tailPull
      const y = l.y + (cp > 0 ? l.yFrontDrop * cp : 0)
      oStrip.push(b.addVertex(x, y, z, u, r / (layers.length - 1), b.colorFor(surf.zone, l.shade), l.w, surf))
      iStrip.push(
        b.addVertex(
          x * 0.9,
          y - 0.006,
          l.zOff + (rz - 0.012) * cp - tailPull * 0.7,
          u,
          r / (layers.length - 1),
          b.colorFor(CLOTH_SECONDARY.zone, 0.45),
          l.w,
          CLOTH_SECONDARY
        )
      )
    }
    outStrips.push(oStrip)
    inStrips.push(iStrip)
  }
  for (let r = 0; r < layers.length - 1; r++) {
    b.stitchOpen(outStrips[r], outStrips[r + 1], false)
    b.stitchOpen(inStrips[r], inStrips[r + 1], true)
    // Stitch front face-frame rim thickness cleanly on both cheeks.
    b.addQuad(outStrips[r][0], outStrips[r + 1][0], inStrips[r + 1][0], inStrips[r][0])
    b.addQuad(outStrips[r][hoodSegs], inStrips[r][hoodSegs], inStrips[r + 1][hoodSegs], outStrips[r + 1][hoodSegs])
  }
  // Close top crown of the hood seamlessly over the forehead brow!
  const browTop = b.addVertex(
    0,
    1.766,
    0.02,
    0.5,
    1,
    b.colorFor(CLOTH_SECONDARY.zone, 1.02),
    [[B.head, 1]],
    CLOTH_SECONDARY
  )
  const topOut = outStrips[outStrips.length - 1]
  for (let i = 0; i < hoodSegs; i++) b.addTri(topOut[i], topOut[i + 1], browTop)
  // Front brow visor lip joining left and right cheek rims cleanly across the forehead.
  const visorCenter = b.addVertex(0, 1.734, 0.114, 0.5, 0, b.colorFor(TRIM_CLOTH.zone, 1.0), [[B.head, 1]], TRIM_CLOTH)
  b.addTri(topOut[0], browTop, visorCenter)
  b.addTri(browTop, topOut[hoodSegs], visorCenter)
  b.addTri(outStrips[3][0], topOut[0], visorCenter)
  b.addTri(topOut[hoodSegs], outStrips[3][hoodSegs], visorCenter)
}

/** Double-sided flowing back cloak draping from shoulders down behind the calves. */
function buildBackCloak(b: SkinnedMeshBuilder, mainSurf: SurfaceProps, hemSurf: SurfaceProps): void {
  const segs = 12
  const rows = [
    { y: 1.43, halfW: 0.2, zMid: -0.132, zEdge: -0.068, surf: mainSurf, shade: 1.0 },
    { y: 1.29, halfW: 0.232, zMid: -0.152, zEdge: -0.1, surf: mainSurf, shade: 0.98 },
    { y: 1.12, halfW: 0.25, zMid: -0.16, zEdge: -0.115, surf: mainSurf, shade: 0.96 },
    { y: 0.94, halfW: 0.27, zMid: -0.175, zEdge: -0.13, surf: mainSurf, shade: 0.95 },
    { y: 0.72, halfW: 0.296, zMid: -0.198, zEdge: -0.152, surf: mainSurf, shade: 0.93 },
    { y: 0.48, halfW: 0.322, zMid: -0.225, zEdge: -0.176, surf: mainSurf, shade: 0.9 },
    { y: 0.42, halfW: 0.33, zMid: -0.232, zEdge: -0.184, surf: hemSurf, shade: 0.95 }
  ]

  const outerStrips: number[][] = []
  const innerStrips: number[][] = []
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]
    const outer: number[] = []
    const inner: number[] = []
    const foldAmp = 0.012 * (r / (rows.length - 1))
    for (let i = 0; i <= segs; i++) {
      const u = i / segs
      const s = u * 2 - 1
      const x = s * row.halfW
      const arch = 1 - s * s
      const fold = foldAmp * Math.cos(s * Math.PI * 3)
      const z = row.zEdge + (row.zMid - row.zEdge) * arch - fold
      const w = cloakWeights(x, row.y)
      const fShade = row.shade * (0.95 + 0.05 * Math.cos(s * Math.PI * 3))
      outer.push(b.addVertex(x, row.y, z, u, r / (rows.length - 1), b.colorFor(row.surf.zone, fShade), w, row.surf))
      inner.push(
        b.addVertex(
          x * 0.985,
          row.y,
          z + 0.011,
          u,
          r / (rows.length - 1),
          b.colorFor(row.surf.zone, fShade * 0.62),
          w,
          row.surf
        )
      )
    }
    outerStrips.push(outer)
    innerStrips.push(inner)
  }
  for (let r = 0; r < rows.length - 1; r++) {
    b.stitchOpen(outerStrips[r], outerStrips[r + 1], false)
    b.stitchOpen(innerStrips[r], innerStrips[r + 1], true)
    b.addQuad(outerStrips[r][0], innerStrips[r][0], innerStrips[r + 1][0], outerStrips[r + 1][0])
    b.addQuad(outerStrips[r][segs], outerStrips[r + 1][segs], innerStrips[r + 1][segs], innerStrips[r][segs])
  }
  b.stitchOpen(outerStrips[rows.length - 1], innerStrips[rows.length - 1], false)
}

// ============================================================================
// Fantasy Outfit 3: Knight
// ============================================================================

/** Knight: chainmail hauberk & padded gambeson, heraldic tabard, solid curved steel pauldrons, vambraces & greaves. */
function buildKnightOutfit(b: SkinnedMeshBuilder): void {
  // Padded gambeson & steel gorget collar under the tabard.
  addGarmentTube(
    b,
    [
      { y: 0.77, rx: 0.184, rzFront: 0.124, rzBack: 0.13, zOff: 0.0, surface: METAL_MAIL, shade: 0.9 },
      { y: 0.9, rx: 0.17, rzFront: 0.114, rzBack: 0.122, zOff: 0.0, surface: CLOTH_SECONDARY, shade: 0.94 },
      { y: 1.015, rx: 0.156, rzFront: 0.108, rzBack: 0.112, zOff: 0.002, surface: CLOTH_SECONDARY, shade: 0.96 },
      { y: 1.15, rx: 0.164, rzFront: 0.118, rzBack: 0.114, zOff: 0.005, surface: CLOTH_SECONDARY, shade: 0.98 },
      { y: 1.32, rx: 0.19, rzFront: 0.13, rzBack: 0.12, zOff: 0.004, surface: CLOTH_SECONDARY, shade: 1.0 },
      { y: 1.43, rx: 0.184, rzFront: 0.112, rzBack: 0.108, zOff: 0.003, surface: METAL_PLATE, shade: 1.06 },
      { y: 1.475, rx: 0.088, rzFront: 0.078, rzBack: 0.082, zOff: 0.003, surface: METAL_PLATE, shade: 1.08 }
    ],
    CLOTH_SECONDARY,
    20,
    { halfOffset: true, collarThick: 0.01 }
  )

  // Heraldic surcoat / tabard strictly outside the gambeson (+15 mm clearance -> zero side clipping!).
  buildKnightTabard(b)

  // Tailored chainmail upper sleeves + crisp steel vambraces + gold cuff band.
  for (const side of [1, -1] as const) {
    addSleeve(
      b,
      side,
      [
        { x: side * 0.2, y: 1.375, z: 0.002, rx: 0.068, rz: 0.07, dist: 0.045, surf: METAL_MAIL, shade: 0.96 },
        { x: side * 0.207, y: 1.29, z: 0.0, rx: 0.06, rz: 0.062, dist: 0.11, surf: METAL_MAIL, shade: 0.98 },
        { x: side * 0.213, y: 1.19, z: 0.0, rx: 0.055, rz: 0.056, dist: 0.21, surf: METAL_MAIL, shade: 0.94 },
        { x: side * 0.216, y: 1.125, z: -0.002, rx: 0.055, rz: 0.056, dist: 0.28, surf: METAL_PLATE, shade: 1.04 },
        { x: side * 0.22, y: 1.065, z: 0.002, rx: 0.055, rz: 0.056, dist: 0.34, surf: METAL_PLATE, shade: 1.06 },
        { x: side * 0.225, y: 0.985, z: 0.004, rx: 0.05, rz: 0.051, dist: 0.42, surf: METAL_PLATE, shade: 1.02 },
        { x: side * 0.23, y: 0.905, z: 0.005, rx: 0.043, rz: 0.047, dist: 0.5, surf: TRIM_GOLD, shade: 1.04 }
      ],
      METAL_MAIL,
      12,
      0.008
    )

    // Solid thick curved steel pauldrons hugging the shoulder deltoid (zero floating sky gap!).
    buildPauldron(b, side)
  }

  addBelt(b, 1.015, 0.172, 0.128, { width: 0.064, buckleSurf: TRIM_GOLD, pouch: false })

  // Fitted mail/hose thighs + crisp steel knee cops & armored greaves.
  for (const side of [1, -1] as const) {
    addLegLayer(
      b,
      side,
      [
        { y: 0.855, rx: 0.092, rzFront: 0.096, rzBack: 0.1, zOff: -0.002, surf: CLOTH_SECONDARY, shade: 0.94 },
        { y: 0.695, rx: 0.082, rzFront: 0.085, rzBack: 0.086, zOff: 0.0, surf: CLOTH_SECONDARY, shade: 0.96 },
        { y: 0.548, rx: 0.072, rzFront: 0.076, rzBack: 0.07, zOff: 0.004, surf: METAL_PLATE, shade: 1.05 },
        { y: 0.5, rx: 0.074, rzFront: 0.082, rzBack: 0.068, zOff: 0.008, surf: TRIM_GOLD, shade: 1.04 },
        { y: 0.44, rx: 0.069, rzFront: 0.072, rzBack: 0.07, zOff: 0.002, surf: METAL_PLATE, shade: 1.02 },
        { y: 0.34, rx: 0.069, rzFront: 0.066, rzBack: 0.076, zOff: -0.004, surf: METAL_PLATE, shade: 1.04 },
        { y: 0.215, rx: 0.056, rzFront: 0.056, rzBack: 0.059, zOff: -0.002, surf: METAL_PLATE, shade: 1.0 },
        { y: 0.1, rx: 0.05, rzFront: 0.06, rzBack: 0.056, zOff: 0.003, surf: METAL_PLATE, shade: 0.96 }
      ],
      METAL_PLATE,
      12
    )
  }

  // Subtle gold/steel circlet around the forehead.
  const headW: SkinEntry[] = [[B.head, 1]]
  const cTop: number[] = []
  const cBot: number[] = []
  for (let i = 0; i < 16; i++) {
    const phi = (i / 16) * Math.PI * 2
    const sp = Math.sin(phi)
    const cp = Math.cos(phi)
    const x = 0.092 * sp
    const z = 0.008 + (cp >= 0 ? 0.101 : 0.105) * cp
    const peak = cp > 0.7 ? 0.009 * Math.pow((cp - 0.7) / 0.3, 1.5) : 0
    cBot.push(b.addVertex(x, 1.688, z, i / 16, 0, b.colorFor(TRIM_GOLD.zone, 0.96), headW, TRIM_GOLD))
    cTop.push(b.addVertex(x, 1.705 + peak, z, i / 16, 1, b.colorFor(TRIM_GOLD.zone, 1.08), headW, TRIM_GOLD))
  }
  b.stitchRings(cBot, cTop, false)
}

/** Knight's heraldic tabard strictly outside the gambeson + crisp separate gold heraldic cross & borders. */
function buildKnightTabard(b: SkinnedMeshBuilder): void {
  // Solid primary cloth torso surcoat (no blurry vertex-colour bleed!).
  addGarmentTube(
    b,
    [
      { y: 0.985, rx: 0.174, rzFront: 0.128, rzBack: 0.13, zOff: 0.002, surface: CLOTH_PRIMARY, shade: 0.98 },
      { y: 1.115, rx: 0.168, rzFront: 0.128, rzBack: 0.126, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.0 },
      { y: 1.245, rx: 0.188, rzFront: 0.142, rzBack: 0.134, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.02 },
      { y: 1.365, rx: 0.204, rzFront: 0.146, rzBack: 0.136, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.03 },
      { y: 1.434, rx: 0.184, rzFront: 0.126, rzBack: 0.12, zOff: 0.002, surface: TRIM_GOLD, shade: 1.06 }
    ],
    CLOTH_PRIMARY,
    20,
    { halfOffset: true }
  )

  // Crisp raised golden heraldic vertical & horizontal chest cross bands (own vertices -> razor-sharp edges!).
  for (const dir of [1, -1] as const) {
    const vRows = [
      { y: 1.02, z: dir * 0.134 },
      { y: 1.14, z: dir * 0.137 },
      { y: 1.26, z: dir * 0.149 },
      { y: 1.38, z: dir * 0.151 },
      { y: 1.42, z: dir * 0.137 }
    ]
    const vStrip: number[][] = []
    for (let r = 0; r < vRows.length; r++) {
      const w = spineWeights(vRows[r].y)
      vStrip.push([
        b.addVertex(-0.022, vRows[r].y, vRows[r].z, 0, r / 4, b.colorFor(TRIM_GOLD.zone, 1.06), w, TRIM_GOLD),
        b.addVertex(0.022, vRows[r].y, vRows[r].z, 1, r / 4, b.colorFor(TRIM_GOLD.zone, 1.06), w, TRIM_GOLD)
      ])
    }
    for (let r = 0; r < vStrip.length - 1; r++) b.stitchOpen(vStrip[r], vStrip[r + 1], dir < 0)
    // Horizontal heraldic crossbar across upper chest.
    const cw = [[B.chest, 1]] as SkinEntry[]
    const cz = dir * 0.152
    const cBot = [
      b.addVertex(-0.082, 1.275, cz * 0.96, 0, 0, b.colorFor(TRIM_GOLD.zone, 1.05), cw, TRIM_GOLD),
      b.addVertex(0, 1.275, cz, 0.5, 0, b.colorFor(TRIM_GOLD.zone, 1.08), cw, TRIM_GOLD),
      b.addVertex(0.082, 1.275, cz * 0.96, 1, 0, b.colorFor(TRIM_GOLD.zone, 1.05), cw, TRIM_GOLD)
    ]
    const cTop = [
      b.addVertex(-0.082, 1.312, cz * 0.96, 0, 1, b.colorFor(TRIM_GOLD.zone, 1.05), cw, TRIM_GOLD),
      b.addVertex(0, 1.312, cz, 0.5, 1, b.colorFor(TRIM_GOLD.zone, 1.08), cw, TRIM_GOLD),
      b.addVertex(0.082, 1.312, cz * 0.96, 1, 1, b.colorFor(TRIM_GOLD.zone, 1.05), cw, TRIM_GOLD)
    ]
    b.stitchOpen(cBot, cTop, dir < 0)
  }

  // Front and back hanging tabard panels in crisp solid primary cloth + separate sharp gold bottom border strip.
  for (const dir of [1, -1] as const) {
    const pRows = [
      { y: 0.99, halfW: 0.132, z: dir * 0.132 },
      { y: 0.87, halfW: 0.142, z: dir * 0.144 },
      { y: 0.73, halfW: 0.152, z: dir * 0.152 },
      { y: 0.618, halfW: 0.156, z: dir * 0.157 },
      { y: 0.585, halfW: 0.158, z: dir * 0.158 }
    ]
    const cols = 6
    const emitRow = (
      row: (typeof pRows)[number],
      rIdx: number,
      surf: SurfaceProps,
      outArr: number[][],
      inArr: number[][]
    ) => {
      const outer: number[] = []
      const inner: number[] = []
      for (let i = 0; i <= cols; i++) {
        const u = i / cols
        const s = u * 2 - 1
        const x = s * row.halfW
        const curve = 1 - 0.14 * s * s
        const z = row.z * curve
        const w = lowerGarmentWeights(x, Math.max(0.66, row.y))
        outer.push(b.addVertex(x, row.y, z, u, rIdx / (pRows.length - 1), b.colorFor(surf.zone, 1.02), w, surf))
        inner.push(
          b.addVertex(x, row.y, z - dir * 0.01, u, rIdx / (pRows.length - 1), b.colorFor(surf.zone, 0.65), w, surf)
        )
      }
      outArr.push(outer)
      inArr.push(inner)
    }
    const clothOut: number[][] = []
    const clothIn: number[][] = []
    for (let r = 0; r <= 3; r++) emitRow(pRows[r], r, CLOTH_PRIMARY, clothOut, clothIn)
    const trimOut: number[][] = []
    const trimIn: number[][] = []
    emitRow(pRows[3], 3, TRIM_GOLD, trimOut, trimIn)
    emitRow(pRows[4], 4, TRIM_GOLD, trimOut, trimIn)

    const flipOuter = dir > 0
    for (let r = 0; r < 3; r++) {
      b.stitchOpen(clothOut[r], clothOut[r + 1], flipOuter)
      b.stitchOpen(clothIn[r], clothIn[r + 1], !flipOuter)
    }
    b.stitchOpen(trimOut[0], trimOut[1], flipOuter)
    b.stitchOpen(trimIn[0], trimIn[1], !flipOuter)
    b.stitchOpen(trimOut[1], trimIn[1], flipOuter)
  }
}

/** Solid, double-sided curved steel shoulder pauldron hugging the deltoid snugly (zero floating gap!). */
function buildPauldron(b: SkinnedMeshBuilder, side: 1 | -1): void {
  const armBone = side > 0 ? B.leftUpperArm : B.rightUpperArm
  const uSegs = 8
  const vSegs = 5
  const outerGrid: number[][] = []
  const innerGrid: number[][] = []
  for (let v = 0; v <= vSegs; v++) {
    const tv = v / vSegs
    const oRow: number[] = []
    const iRow: number[] = []
    const wArm = smoothstep(0.0, 0.65, tv)
    const w: SkinEntry[] =
      wArm <= 0.02
        ? [[B.chest, 1]]
        : wArm >= 0.98
          ? [[armBone, 1]]
          : [
              [B.chest, 1 - wArm],
              [armBone, wArm]
            ]
    const surf = v === vSegs || v === 0 ? TRIM_GOLD : METAL_PLATE
    const arch = Math.sin(tv * Math.PI * 0.9)
    for (let u = 0; u <= uSegs; u++) {
      const tu = u / uSegs
      const a = (tu - 0.5) * Math.PI * 1.15
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      // Sits snugly directly over the shoulder dome (y = 1.45 -> 1.30, x = 0.145 -> 0.272).
      const x = side * (0.145 + 0.118 * tv + 0.012 * ca)
      const y = 1.454 - 0.155 * tv * tv + 0.014 * arch * ca
      const z = (0.088 + 0.012 * arch) * sa
      oRow.push(b.addVertex(x, y, z, tu, tv, b.colorFor(surf.zone, 0.96 + 0.12 * ca), w, surf))
      iRow.push(
        b.addVertex(x - side * 0.012, y - 0.01, z * 0.88, tu, tv, b.colorFor(METAL_PLATE.zone, 0.55), w, METAL_PLATE)
      )
    }
    outerGrid.push(oRow)
    innerGrid.push(iRow)
  }
  for (let v = 0; v < vSegs; v++) {
    b.stitchOpen(outerGrid[v], outerGrid[v + 1], side < 0)
    b.stitchOpen(innerGrid[v], innerGrid[v + 1], side > 0)
  }
  // Close outer rim thickness of the pauldron.
  b.stitchOpen(outerGrid[vSegs], innerGrid[vSegs], side < 0)
}

// ============================================================================
// Fantasy Outfit 4: Mage
// ============================================================================

/** Mage: full-length sweeping robe with wide bell sleeves, waist sash with tails, shoulder mantle & wizard hat. */
function buildMageOutfit(b: SkinnedMeshBuilder): void {
  // Dark arcane under-hose beneath the vented robe.
  for (const side of [1, -1] as const) {
    addLegLayer(
      b,
      side,
      [
        { y: 0.855, rx: 0.091, rzFront: 0.095, rzBack: 0.099, zOff: -0.002, surf: CLOTH_SECONDARY, shade: 0.65 },
        { y: 0.7, rx: 0.08, rzFront: 0.083, rzBack: 0.085, zOff: 0.0, surf: CLOTH_SECONDARY, shade: 0.68 },
        { y: 0.545, rx: 0.067, rzFront: 0.069, rzBack: 0.067, zOff: 0.002, surf: CLOTH_SECONDARY, shade: 0.66 },
        { y: 0.495, rx: 0.064, rzFront: 0.069, rzBack: 0.063, zOff: 0.003, surf: CLOTH_SECONDARY, shade: 0.64 },
        { y: 0.34, rx: 0.064, rzFront: 0.059, rzBack: 0.072, zOff: -0.005, surf: CLOTH_SECONDARY, shade: 0.64 },
        { y: 0.145, rx: 0.048, rzFront: 0.05, rzBack: 0.052, zOff: -0.002, surf: LEATHER_SURF, shade: 0.9 }
      ],
      CLOTH_SECONDARY,
      12
    )
  }

  // Upper robe bodice with crisp gold collar & generous chest clearance.
  addGarmentTube(
    b,
    [
      {
        y: 0.675,
        rx: 0.204,
        rzFront: 0.148,
        rzBack: 0.155,
        zOff: 0.0,
        surface: CLOTH_PRIMARY,
        shade: 1.0,
        pleat: 0.018
      },
      {
        y: 0.84,
        rx: 0.186,
        rzFront: 0.13,
        rzBack: 0.138,
        zOff: 0.0,
        surface: CLOTH_PRIMARY,
        shade: 0.98,
        pleat: 0.012
      },
      { y: 0.995, rx: 0.164, rzFront: 0.116, rzBack: 0.12, zOff: 0.002, surface: CLOTH_PRIMARY, shade: 0.96 },
      { y: 1.115, rx: 0.156, rzFront: 0.114, rzBack: 0.114, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.0 },
      { y: 1.245, rx: 0.178, rzFront: 0.132, rzBack: 0.124, zOff: 0.005, surface: CLOTH_PRIMARY, shade: 1.03 },
      { y: 1.365, rx: 0.198, rzFront: 0.136, rzBack: 0.126, zOff: 0.004, surface: CLOTH_PRIMARY, shade: 1.03 },
      { y: 1.438, rx: 0.184, rzFront: 0.114, rzBack: 0.11, zOff: 0.002, surface: CLOTH_PRIMARY, shade: 1.0 },
      { y: 1.478, rx: 0.088, rzFront: 0.078, rzBack: 0.082, zOff: 0.003, surface: TRIM_GOLD, shade: 1.06 }
    ],
    CLOTH_PRIMARY,
    20,
    { halfOffset: true, collarThick: 0.01 }
  )

  // Sweeping lower mage robe panels with narrow pleated vents edged in gold trim.
  addSplitSkirtPanels(
    b,
    [
      { y: 0.165, rx: 0.254, rzFront: 0.2, rzBack: 0.206, zOff: -0.004, surf: TRIM_GOLD, shade: 1.04, pleat: 0.032 },
      { y: 0.205, rx: 0.248, rzFront: 0.194, rzBack: 0.2, zOff: -0.004, surf: CLOTH_PRIMARY, shade: 0.95, pleat: 0.03 },
      {
        y: 0.355,
        rx: 0.233,
        rzFront: 0.176,
        rzBack: 0.184,
        zOff: -0.003,
        surf: CLOTH_PRIMARY,
        shade: 0.97,
        pleat: 0.024
      },
      {
        y: 0.505,
        rx: 0.218,
        rzFront: 0.162,
        rzBack: 0.168,
        zOff: -0.002,
        surf: CLOTH_PRIMARY,
        shade: 0.99,
        pleat: 0.02
      },
      { y: 0.695, rx: 0.201, rzFront: 0.145, rzBack: 0.152, zOff: 0.0, surf: CLOTH_PRIMARY, shade: 1.0, pleat: 0.014 }
    ],
    CLOTH_PRIMARY,
    TRIM_GOLD
  )

  // Arcane shoulder mantle strictly outside the robe bodice (+18 mm clearance).
  addGarmentTube(
    b,
    [
      {
        y: 1.26,
        rx: 0.24,
        rzFront: 0.158,
        rzBack: 0.16,
        zOff: -0.002,
        surface: TRIM_GOLD,
        shade: 1.04,
        weightsFn: () => [[B.chest, 1]]
      },
      {
        y: 1.292,
        rx: 0.236,
        rzFront: 0.154,
        rzBack: 0.156,
        zOff: -0.002,
        surface: CLOTH_SECONDARY,
        shade: 0.99,
        weightsFn: () => [[B.chest, 1]]
      },
      {
        y: 1.4,
        rx: 0.218,
        rzFront: 0.136,
        rzBack: 0.138,
        zOff: 0.0,
        surface: CLOTH_SECONDARY,
        shade: 1.05,
        weightsFn: () => [[B.chest, 1]]
      },
      {
        y: 1.474,
        rx: 0.104,
        rzFront: 0.09,
        rzBack: 0.094,
        zOff: 0.001,
        surface: CLOTH_SECONDARY,
        shade: 1.02,
        weightsFn: () => [
          [B.chest, 0.55],
          [B.neck, 0.45]
        ]
      }
    ],
    CLOTH_SECONDARY,
    20,
    { halfOffset: true, hemThick: 0.012 }
  )
  b.addEllipsoid(
    0,
    1.412,
    0.146,
    0.024,
    0.022,
    0.014,
    10,
    5,
    b.colorFor(TRIM_GOLD.zone, 1.08),
    [[B.chest, 1]],
    TRIM_GOLD
  )

  // Tailored set-in wide bell wizard sleeves with crisp embroidered cuffs.
  for (const side of [1, -1] as const) {
    addSleeve(
      b,
      side,
      [
        { x: side * 0.2, y: 1.375, z: 0.002, rx: 0.068, rz: 0.07, dist: 0.045, surf: CLOTH_PRIMARY, shade: 1.0 },
        { x: side * 0.207, y: 1.29, z: 0.0, rx: 0.063, rz: 0.066, dist: 0.11, surf: CLOTH_PRIMARY, shade: 0.98 },
        { x: side * 0.213, y: 1.195, z: 0.0, rx: 0.063, rz: 0.067, dist: 0.2, surf: CLOTH_PRIMARY, shade: 0.97 },
        { x: side * 0.216, y: 1.125, z: -0.002, rx: 0.067, rz: 0.071, dist: 0.28, surf: CLOTH_PRIMARY, shade: 0.96 },
        { x: side * 0.223, y: 1.02, z: 0.002, rx: 0.077, rz: 0.083, dist: 0.39, surf: CLOTH_PRIMARY, shade: 0.95 },
        { x: side * 0.229, y: 0.945, z: 0.004, rx: 0.086, rz: 0.094, dist: 0.46, surf: CLOTH_SECONDARY, shade: 0.98 },
        { x: side * 0.231, y: 0.915, z: 0.004, rx: 0.09, rz: 0.098, dist: 0.49, surf: TRIM_GOLD, shade: 1.06 }
      ],
      CLOTH_PRIMARY,
      12,
      0.018
    )
  }

  addBelt(b, 1.015, 0.162, 0.118, { width: 0.088, beltSurf: CLOTH_SECONDARY, buckleSurf: TRIM_GOLD, pouch: false })
  buildMageSashTails(b)

  if (b.appearance.pointedHat) buildPointedWizardHat(b)
  else buildSoftMageCap(b)
}

/** Draped cloth sash tails hanging naturally over the front-left hip with crisp gold fringe tips. */
function buildMageSashTails(b: SkinnedMeshBuilder): void {
  for (const offset of [0, 1]) {
    const xBase = 0.068 + offset * 0.04
    const yEnd = 0.585 - offset * 0.045
    const rows = [
      { y: 0.975, w: 0.022, z: 0.132 },
      { y: 0.84, w: 0.027, z: 0.148 },
      { y: 0.7, w: 0.031, z: 0.164 },
      { y: yEnd + 0.032, w: 0.033, z: 0.17 },
      { y: yEnd, w: 0.034, z: 0.172 }
    ]
    const emit = (
      row: (typeof rows)[number],
      rIdx: number,
      surf: SurfaceProps,
      outArr: number[][],
      inArr: number[][]
    ) => {
      const weight = lowerGarmentWeights(xBase, Math.max(0.66, row.y))
      const oRow: number[] = []
      const iRow: number[] = []
      for (let i = 0; i <= 2; i++) {
        const s = i - 1
        const x = xBase + s * row.w
        const curve = 1 - 0.12 * s * s
        oRow.push(b.addVertex(x, row.y, row.z * curve, i / 2, rIdx / 4, b.colorFor(surf.zone, 1.02), weight, surf))
        iRow.push(
          b.addVertex(x, row.y, row.z * curve - 0.008, i / 2, rIdx / 4, b.colorFor(surf.zone, 0.65), weight, surf)
        )
      }
      outArr.push(oRow)
      inArr.push(iRow)
    }
    const cOut: number[][] = []
    const cIn: number[][] = []
    for (let r = 0; r <= 3; r++) emit(rows[r], r, CLOTH_SECONDARY, cOut, cIn)
    const tOut: number[][] = []
    const tIn: number[][] = []
    emit(rows[3], 3, TRIM_GOLD, tOut, tIn)
    emit(rows[4], 4, TRIM_GOLD, tOut, tIn)
    for (let r = 0; r < 3; r++) {
      b.stitchOpen(cOut[r], cOut[r + 1], true)
      b.stitchOpen(cIn[r], cIn[r + 1], false)
    }
    b.stitchOpen(tOut[0], tOut[1], true)
    b.stitchOpen(tIn[0], tIn[1], false)
    b.stitchOpen(tOut[1], tIn[1], true)
  }
}

/** Iconic wide-brimmed pointed wizard hat with crisp hatband and expressive tilted tip (100% head bone). */
function buildPointedWizardHat(b: SkinnedMeshBuilder): void {
  const headW: SkinEntry[] = [[B.head, 1]]
  const segs = 18
  const profile = [
    { y: 1.696, r: 0.092, xOff: 0.0, zOff: 0.006, surf: CLOTH_PRIMARY, shade: 0.58, wave: 0.0 },
    { y: 1.688, r: 0.236, xOff: 0.0, zOff: 0.01, surf: TRIM_GOLD, shade: 0.98, wave: 0.015 },
    { y: 1.696, r: 0.232, xOff: 0.0, zOff: 0.01, surf: CLOTH_PRIMARY, shade: 1.0, wave: 0.015 },
    { y: 1.714, r: 0.104, xOff: 0.0, zOff: 0.004, surf: CLOTH_SECONDARY, shade: 1.02, wave: 0.0 },
    { y: 1.746, r: 0.096, xOff: 0.0, zOff: 0.002, surf: TRIM_GOLD, shade: 1.08, wave: 0.0 },
    { y: 1.812, r: 0.08, xOff: 0.006, zOff: -0.01, surf: CLOTH_PRIMARY, shade: 1.02, wave: 0.0 },
    { y: 1.898, r: 0.054, xOff: 0.022, zOff: -0.036, surf: CLOTH_PRIMARY, shade: 0.98, wave: 0.0 },
    { y: 1.972, r: 0.024, xOff: 0.05, zOff: -0.076, surf: CLOTH_PRIMARY, shade: 0.94, wave: 0.0 }
  ]
  const rings: number[][] = []
  for (let p = 0; p < profile.length; p++) {
    const pr = profile[p]
    const ring: number[] = []
    for (let i = 0; i < segs; i++) {
      const phi = (i / segs) * Math.PI * 2
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const dy = pr.wave * Math.cos(phi * 2 + 0.4)
      ring.push(
        b.addVertex(
          pr.xOff + pr.r * sp,
          pr.y + dy,
          pr.zOff + pr.r * 1.05 * cp,
          i / segs,
          p / (profile.length - 1),
          b.colorFor(pr.surf.zone, pr.shade),
          headW,
          pr.surf
        )
      )
    }
    rings.push(ring)
  }
  for (let p = 0; p < rings.length - 1; p++) b.stitchRings(rings[p], rings[p + 1], false)
  const tip = b.addVertex(0.068, 2.004, -0.1, 0.5, 1, b.colorFor(CLOTH_PRIMARY.zone, 0.92), headW, CLOTH_PRIMARY)
  b.capRing(rings[rings.length - 1], tip, false)
}

/** Soft puffed scholarly mage hat/beret with decorative band (100% head bone). */
function buildSoftMageCap(b: SkinnedMeshBuilder): void {
  const headW: SkinEntry[] = [[B.head, 1]]
  const segs = 16
  const profile = [
    { y: 1.692, r: 0.094, zOff: 0.008, surf: TRIM_GOLD, shade: 0.98 },
    { y: 1.72, r: 0.114, zOff: 0.004, surf: CLOTH_SECONDARY, shade: 1.02 },
    { y: 1.758, r: 0.144, zOff: -0.006, surf: CLOTH_PRIMARY, shade: 1.04 },
    { y: 1.792, r: 0.132, zOff: -0.012, surf: CLOTH_PRIMARY, shade: 1.0 },
    { y: 1.812, r: 0.075, zOff: -0.01, surf: CLOTH_PRIMARY, shade: 0.96 }
  ]
  const rings: number[][] = []
  for (let p = 0; p < profile.length; p++) {
    const pr = profile[p]
    const ring: number[] = []
    for (let i = 0; i < segs; i++) {
      const phi = (i / segs) * Math.PI * 2
      ring.push(
        b.addVertex(
          pr.r * Math.sin(phi),
          pr.y,
          pr.zOff + pr.r * 1.06 * Math.cos(phi),
          i / segs,
          p / (profile.length - 1),
          b.colorFor(pr.surf.zone, pr.shade),
          headW,
          pr.surf
        )
      )
    }
    rings.push(ring)
  }
  for (let p = 0; p < rings.length - 1; p++) b.stitchRings(rings[p], rings[p + 1], false)
  const capTop = b.addVertex(0, 1.82, -0.008, 0.5, 1, b.colorFor(TRIM_GOLD.zone, 1.08), headW, TRIM_GOLD)
  b.capRing(rings[rings.length - 1], capTop, false)
}

// ============================================================================
// Public Builder
// ============================================================================

/** Options for {@link buildHumanoidGeometry}. */
export interface BuildHumanoidOptions {
  /** Height in metres (geometry scales uniformly from the 1.75 m reference humanoid). Default: 1.75. */
  height?: number
  /** When true, tintable zones emit shading multipliers so crowd per-instance attributes colour each agent. */
  forInstancing?: boolean
}

/**
 * Builds one continuous, linear-blend skinned procedural humanoid body with hair, beard and fantasy outfit
 * ready for a `SkinnedMesh` (1 draw call) or GPU-skinned `InstancedMesh` crowd.
 */
export function buildHumanoidGeometry(
  appearance: Partial<AppearanceOptions> | ResolvedAppearance = {},
  options: BuildHumanoidOptions = {}
): BufferGeometry {
  const resolved: ResolvedAppearance =
    'skin' in appearance && Array.isArray(appearance.skin) ? appearance : resolveAppearance(appearance)

  const builder = new SkinnedMeshBuilder(resolved, options.forInstancing ?? false)
  buildHumanBody(builder)

  const preset: OutfitPreset = resolved.outfit === 'capsules' ? 'villager' : resolved.outfit
  const headgear = preset === 'ranger' ? 'hood' : preset === 'mage' ? 'hat' : 'none'
  buildHairAndBeard(builder, headgear)

  if (preset === 'villager' || preset === 'courier') buildWorkwear(builder)
  else if (preset === 'ranger') buildRangerOutfit(builder)
  else if (preset === 'knight') buildKnightOutfit(builder)
  else buildMageOutfit(builder)

  const scale = (options.height ?? 1.75) / 1.75
  return builder.toGeometry(scale)
}
