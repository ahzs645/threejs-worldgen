import { crownExtent, crownProfile, type TreeSkeleton } from './space-colonization.ts'
import type { LeafShape, TreeParams } from './species.ts'
import { addFruit } from './special.ts'
import { cross, dot, linearColor, normalize, pushVertex, type MeshArrays, type Vec3 } from './tube-mesh.ts'

/** Card width / height per leaf shape (cards are taller than wide for needle and cypress sprays). */
const ASPECT: Record<LeafShape, number> = {
  broad: 1,
  oak: 0.96,
  maple: 1.05,
  beech: 0.96,
  birch: 0.92,
  apple: 0.96,
  cypress: 0.8,
  needle: 0.62,
  palm: 1,
  fern: 1,
  blade: 0.12,
  none: 1
}

/**
 * Appends leaf cards clumped on the outer twigs of a skeleton: dense bouquets around twig tips (`tipDistance === 0..1`)
 * while leaving thick structural scaffold limbs bare and clear trunks lifted. Broadleaf cards clump outward around
 * twigs (or drape along pendulous tips); cypress sprays sweep steeply upward in soft overlapping plumes; needle
 * sprays lie along horizontal boughs. Normals blend local twig-clump shading with macro crown lighting so foliage
 * reads as articulated 3D clusters rather than one uniform sphere.
 *
 * @param detail 1 = full; lower values place fewer, larger cards (for simplified levels of detail).
 * @param flat Far-mesh cards: `detail` is the exact share of cards kept (no lower limit), each card is one flat quad
 *   (2 triangles, 4 for crossed needle pairs) grown around its own centre so the total leaf area stays the same.
 */
export function addLeafCards(
  out: MeshArrays,
  sk: TreeSkeleton,
  params: TreeParams,
  rand: () => number,
  detail = 1,
  flat = false
): void {
  if (params.leafShape === 'none' || params.leafDensity <= 0) return
  const keep = Math.min(1, Math.max(flat ? 0.002 : 0.2, detail))
  const size = params.leafSize / Math.min(1.8, Math.sqrt(keep))
  const aspect = ASPECT[params.leafShape]
  const needle = params.leafShape === 'needle'
  const cypress = params.leafShape === 'cypress'
  const conifer = needle || cypress
  if (cypress) {
    addCypressFoliage(out, sk, params, rand, detail, flat)
    return
  }
  const clump = Math.max(0, Math.min(1, params.leafClump ?? 0.45))
  const pendulous = Math.max(0, Math.min(1, params.pendulous ?? 0))
  const base = linearColor(params.leafColor)
  const [cx, cy, cz] = sk.crownCenter
  const R = Math.max(params.crownRadius, 0.1)
  const H = Math.max(params.crownShape === 'sphere' ? R : params.crownHeight / 2, 0.1)
  const extent = crownExtent(params)
  const P = sk.positions

  // Enforce lifted clear trunk on mature trees and cypress; keep small shrubs/orchards proportional.
  const liftedTrunk = (!needle && params.trunkHeight >= 2.0) || cypress
  const minNodeY = needle
    ? extent.bottom - params.segmentLength
    : liftedTrunk
      ? params.trunkHeight * 0.98
      : params.trunkHeight * 0.78
  const minCardY = liftedTrunk ? params.trunkHeight * 0.95 : params.trunkHeight * 0.62

  // Skip thick structural scaffold limbs on broadleaf trees so bark limbs stay visible through crown gaps.
  const maxLeafBranchRadius = !conifer
    ? Math.max(params.tipRadius * 3.5, params.baseRadius * (0.17 - 0.065 * clump))
    : Infinity

  for (let i = 1; i < sk.count; i++) {
    const td = sk.tipDistance[i]
    const p: Vec3 = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]
    if (p[1] < minNodeY) continue
    if (sk.radius[i] > maxLeafBranchRadius) continue
    const rel: Vec3 = [(p[0] - cx) / R, (p[1] - cy) / H, (p[2] - cz) / R]
    const depth = Math.min(1, Math.hypot(...rel))
    // Keep thin outer perimeter twigs clothed two steps further back so no bare stick pokes out of the crown edge.
    const isOuterTwig = !conifer && depth > 0.72 && sk.radius[i] < maxLeafBranchRadius * 0.55
    const effectiveDepth = isOuterTwig ? params.leafDepth + 2 : params.leafDepth
    if (td > effectiveDepth) continue

    // Clump foliage onto outer twigs with smooth continuity across td = 0..2 so outer sprays tie into visible twigs.
    let densityMul = 1
    if (!conifer && clump > 0) {
      if (td === 0) densityMul = 1 + 0.55 * clump
      else if (td === 1) densityMul = 1 + 0.36 * clump
      else if (td === 2) densityMul = Math.max(0.5, 0.94 - 0.28 * clump)
      else densityMul = Math.max(isOuterTwig ? 0.38 : 0.14, (0.76 - 0.52 * clump) / (1 + (td - 2) * 0.72))
    }
    let cards = params.leafDensity * keep * densityMul
    const outerFloor = flat ? 1.1 * keep : 1.1
    if (isOuterTwig && cards < outerFloor) cards = outerFloor

    const q = sk.parent[i]
    const along = normalize([p[0] - P[q * 3], p[1] - P[q * 3 + 1], p[2] - P[q * 3 + 2]])
    const outward = normalize(rel)
    const vertGrad = Math.max(0, Math.min(1, (p[1] - extent.bottom) / Math.max(extent.height, 0.1)))
    const horizDist = Math.hypot(p[0] - cx, p[2] - cz)

    // Per-twig bouquet phase so fanned cards form coherent 3D foliage tufts around each twig tip.
    const tuftPhase = rand() * Math.PI * 2
    const weepingTwig = !conifer && pendulous > 0.1 && along[1] < -0.2
    const lowEdge = liftedTrunk && p[1] < params.trunkHeight + size * 1.15
    let kCard = 0
    while (cards > 0) {
      if (cards < 1 && rand() > cards) break
      cards--
      const r3: Vec3 = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]
      const fanAngle = tuftPhase + kCard * 2.39996 + (rand() - 0.5) * 0.5
      kCard++

      let axis: Vec3
      let normal: Vec3
      if (needle) {
        // Needle sprays follow horizontal boughs and face mostly up.
        axis = normalize([along[0] + r3[0] * 0.3, along[1] * 0.6 + r3[1] * 0.2, along[2] + r3[2] * 0.3])
        const up: Vec3 = [r3[0] * 0.5, 1, r3[2] * 0.5]
        normal = normalize(sub(up, scale(axis, dot(up, axis))))
      } else if (cypress) {
        // Fastigiate cypress: fine scale-leaf tufts hug the tapering flame column continuously with no splayed spikes.
        const radX = horizDist > 0.08 ? (p[0] - cx) / horizDist : Math.cos(fanAngle)
        const radZ = horizDist > 0.08 ? (p[2] - cz) / horizDist : Math.sin(fanAngle)
        const tangX = -radZ
        const tangZ = radX
        const slopeTilt = vertGrad > 0.14 ? -0.15 * vertGrad : 0.07 * (1 - vertGrad / 0.14)
        const tangSway = Math.cos(fanAngle) * 0.15
        axis = normalize([
          radX * slopeTilt + tangX * tangSway + r3[0] * 0.07,
          0.96 + r3[1] * 0.06,
          radZ * slopeTilt + tangZ * tangSway + r3[2] * 0.07
        ])
        // Wrap cupped tufts tangentially/obliquely around the column (±35°), never sticking out 90° like radial fins.
        const wrap = (kCard % 2 === 0 ? 1 : -1) * (0.24 + 0.38 * rand())
        const cw = Math.cos(wrap)
        const sw = Math.sin(wrap)
        const rad: Vec3 = [
          radX * cw + tangX * sw + r3[0] * 0.12,
          0.18 + r3[1] * 0.12,
          radZ * cw + tangZ * sw + r3[2] * 0.12
        ]
        normal = normalize(sub(rad, scale(axis, dot(rad, axis))))
      } else if (weepingTwig) {
        // Weeping birch tips drape downward along their pendulous shoot while facing outward toward sky/viewer.
        axis = normalize([
          along[0] * 0.72 + Math.cos(fanAngle) * 0.3 + r3[0] * 0.18,
          Math.min(-0.22, along[1] * 0.78 - 0.22) + r3[1] * 0.16,
          along[2] * 0.72 + Math.sin(fanAngle) * 0.3 + r3[2] * 0.18
        ])
        const r = normalize([
          outward[0] * 0.78 + Math.cos(fanAngle + 1.1) * 0.28 + r3[0] * 0.22,
          0.42 + outward[1] * 0.25 + r3[1] * 0.2,
          outward[2] * 0.78 + Math.sin(fanAngle + 1.1) * 0.28 + r3[2] * 0.22
        ])
        normal = normalize(sub(r, scale(axis, dot(r, axis))))
      } else {
        // Broadleaf twig bouquet: orient the card's broad face (`normal`) FIRST toward the phototropic skyward dome
        // with wide bouquet azimuthal variation, then orthogonalize the shoot `axis` into the dome tangent.
        // Keeping lower/mid outer cards in a skyward-oblique `0.64 <= n.y <= 0.86` band (instead of tilting steeply
        // outward into the ~35° from-below grazing cone) prevents aligned edge-on slivers from both below and side views.
        const fanX = Math.cos(fanAngle)
        const fanZ = Math.sin(fanAngle)
        const fanPerpX = Math.cos(fanAngle + 1.15)
        const fanPerpZ = Math.sin(fanAngle + 1.15)
        const upperWeight = Math.max(0, outward[1])
        const domeOut = 0.38 + 0.3 * depth + 0.16 * upperWeight
        const domeUp = 0.84 + upperWeight * 0.16
        let n = normalize([
          outward[0] * domeOut + fanPerpX * 0.42 + r3[0] * 0.16,
          domeUp + r3[1] * 0.12,
          outward[2] * domeOut + fanPerpZ * 0.42 + r3[2] * 0.16
        ])
        // Enforce safe skyward-oblique band: never steep vertical blade (n.y < 0.62) and never flat wafer at outer rim (n.y > 0.80).
        if (n[1] < 0.62) {
          n = normalize([n[0] * 0.65, 0.72, n[2] * 0.65])
        } else if (depth > 0.52 && n[1] > 0.8) {
          n = normalize([outward[0] * 0.54 + fanPerpX * 0.42, 0.72, outward[2] * 0.54 + fanPerpZ * 0.42])
        }
        normal = n

        const spread = 0.58 - 0.18 * clump
        const yBias = lowEdge ? 0.2 : -0.02
        const rawAxis: Vec3 = [
          along[0] * 0.52 + fanX * spread + r3[0] * 0.24,
          Math.max(-0.22, along[1] * 0.4 + r3[1] * 0.22 + yBias),
          along[2] * 0.52 + fanZ * spread + r3[2] * 0.24
        ]
        const proj = sub(rawAxis, scale(normal, dot(rawAxis, normal)))
        axis = Math.hypot(proj[0], proj[1], proj[2]) > 1e-4 ? normalize(proj) : normalize(cross(normal, [0, 1, 0]))
      }

      const side = normalize(cross(axis, normal))
      const h = size * (0.78 + 0.42 * rand())
      const w = h * aspect
      // Anchor broadleaf cards tightly onto the twig so outer sprays never read as detached floating clumps.
      let startAlong = needle ? -0.15 * h : (-0.32 + 0.1 * rand()) * h
      // A far card stands for 1 / keep full-detail cards: grow it around the centre of the card it replaces.
      if (flat) startAlong = startAlong * Math.sqrt(keep) + 0.5 * h * (Math.sqrt(keep) - 1)
      const jitterRad = !conifer ? h * 0.028 : h * 0.06
      const origin: Vec3 = [
        p[0] + axis[0] * startAlong + Math.cos(fanAngle) * jitterRad,
        p[1] + axis[1] * startAlong + (lowEdge ? Math.abs(r3[1]) * jitterRad : r3[1] * jitterRad * 0.45),
        p[2] + axis[2] * startAlong + Math.sin(fanAngle) * jitterRad
      ]

      // 3D gently cupped+arched saucer dome: enough out-of-plane depth (~14-18 deg facet slope) so cards have
      // genuine 3D volume without bending any tip triangle into a grazing edge-on streak at the outer crown edge.
      const cupScale = (needle ? 0.14 : 0.145) * (0.88 + 0.24 * rand())
      const archScale = (needle ? 0.12 : 0.04) * (0.88 + 0.24 * rand())
      const tipLift = needle ? -0.1 * h * (0.85 + 0.3 * rand()) : 0.055 * h * (0.85 + 0.3 * rand())
      const twist = (rand() * 2 - 1) * 0.025 * w
      const cup = cupScale * w
      const arch = archScale * h

      // 7-vertex cupped+arched dome covering [0,1]x[0,1]: base (0,0),(1,0); mid (0,.5),(0.5,.5),(1,.5); tip (0,1),(1,1).
      // Base corners sit at z=0 so the woody stem (u=0.5, v=0) stays anchored directly on the twig.
      const cardVerts: readonly [number, number, number, number, number][] = [
        // [u, v, zOff, tiltSide, tiltAxis]
        [0, 0, 0, -0.22, -0.14],
        [1, 0, 0, 0.22, -0.14],
        [0, 0.5, arch * 0.3 - twist * 0.4, -0.28, 0.03],
        [0.5, 0.5, arch + cup, 0, 0.05],
        [1, 0.5, arch * 0.3 + twist * 0.4, 0.28, 0.03],
        [0, 1, tipLift + twist, -0.18, 0.12],
        [1, 1, tipLift - twist, 0.18, 0.12]
      ]

      // Lift any low-crown card cleanly above the pedestrian clear-trunk line.
      let liftY = 0
      if (liftedTrunk) {
        let lowestCorner = Infinity
        for (let k = 0; k < cardVerts.length; k++) {
          const [u, v, zOff] = cardVerts[k]
          const x = (u - 0.5) * w
          const y = v * h
          const py = origin[1] + side[1] * x + axis[1] * y + normal[1] * zOff
          if (py < lowestCorner) lowestCorner = py
        }
        if (lowestCorner < minCardY) liftY = minCardY - lowestCorner
      }

      const vary = 1 + (rand() * 2 - 1) * params.leafColorVariation
      const warm = (rand() * 2 - 1) * params.leafColorVariation * 0.6
      // Richer canopy AO: deep shaded interior (especially cypress core) with sunlit outer tufts.
      const ao = cypress
        ? Math.min(1.04, 0.44 + 0.42 * depth ** 1.15 + 0.16 * vertGrad)
        : Math.min(1.06, 0.52 + 0.34 * depth ** 1.25 + 0.16 * vertGrad)
      const card = rand()
      const color: Vec3 = [base[0] * vary * ao * (1 + warm), base[1] * vary * ao, base[2] * vary * ao * (1 - warm)]

      // Needles keep a crossed pair for spruce/pine boughs; broadleaf and cypress use 3D cupped+arched domes
      // (no flat 90° crossed planes that create razor edges in close-ups or radial shark-fins on cypress).
      const planes: readonly [Vec3, Vec3][] = needle
        ? [
            [side, normal],
            [normal, side]
          ]
        : [[side, normal]]

      for (const [cardSide, cardNormal] of planes) {
        const v0 = out.positions.length / 3
        for (const k of flat ? FLAT_CORNERS : DOME_CORNERS) {
          const [u, v, zOff, tiltS, tiltA] = cardVerts[k]
          const x = (u - 0.5) * w
          const y = v * h
          const px = origin[0] + cardSide[0] * x + axis[0] * y + cardNormal[0] * zOff
          const py = origin[1] + liftY + cardSide[1] * x + axis[1] * y + cardNormal[1] * zOff
          const pz = origin[2] + cardSide[2] * x + axis[2] * y + cardNormal[2] * zOff

          // Local cupped-surface normal follows the 3D dome curvature smoothly across the spray.
          const cnx = cardNormal[0] + cardSide[0] * tiltS + axis[0] * tiltA
          const cny = cardNormal[1] + cardSide[1] * tiltS + axis[1] * tiltA
          const cnz = cardNormal[2] + cardSide[2] * tiltS + axis[2] * tiltA
          const cnl = Math.hypot(cnx, cny, cnz) || 1

          // Blend local cupped normal + twig-clump normal + macro crown normal so lobes & tufts shade as 3D masses.
          let lx = px - p[0]
          let ly = py - p[1] + h * 0.25
          let lz = pz - p[2]
          const ll = Math.hypot(lx, ly, lz) || 1
          lx /= ll
          ly /= ll
          lz /= ll

          let sx = (px - cx) / R
          let sy = (py - cy) / H
          let sz = (pz - cz) / R
          const sl = Math.hypot(sx, sy, sz) || 1
          sx /= sl
          sy /= sl
          sz /= sl

          const wCard = cypress ? 0.26 : 0.28
          const wLocal = needle ? 0.28 : cypress ? 0.26 : 0.38
          const wMacro = 1 - wCard - wLocal
          const nx = (cnx / cnl) * wCard + lx * wLocal + sx * wMacro
          const ny = (cny / cnl) * wCard + ly * wLocal + sy * wMacro + (cypress ? 0.08 : 0.14)
          const nz = (cnz / cnl) * wCard + lz * wLocal + sz * wMacro
          const nl = Math.hypot(nx, ny, nz) || 1
          pushVertex(out, px, py, pz, nx / nl, ny / nl, nz / nl, u, v, color[0], color[1], color[2], card)
        }
        // 6 triangles around the central dome vertex v0 + 3.
        pushCardIndices(out, v0, flat)
      }
    }
  }
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
/** Vertices of the 7-vertex cupped card that are emitted: all of them, or the 4 corners of a flat far-mesh card. */
const DOME_CORNERS = [0, 1, 2, 3, 4, 5, 6]
const FLAT_CORNERS = [0, 1, 5, 6]

/** Triangles of a card starting at vertex `v0`: 6 around the dome centre, or 2 for a flat quad. */
function pushCardIndices(out: MeshArrays, v0: number, flat: boolean): void {
  if (flat) {
    out.indices.push3(v0, v0 + 1, v0 + 3)
    out.indices.push3(v0, v0 + 3, v0 + 2)
    return
  }
  out.indices.push3(v0, v0 + 1, v0 + 3)
  out.indices.push3(v0, v0 + 3, v0 + 2)
  out.indices.push3(v0 + 1, v0 + 4, v0 + 3)
  out.indices.push3(v0 + 2, v0 + 3, v0 + 5)
  out.indices.push3(v0 + 3, v0 + 4, v0 + 6)
  out.indices.push3(v0 + 3, v0 + 6, v0 + 5)
}
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]

/**
 * Generates an organic Mediterranean Italian-cypress foliage column built from irregular, overlapping vertical
 * flame-like foliage masses (ascending fastigiate sub-boughs) with deep dark shadowed recesses between them,
 * seeded variation in mass size/depth/warmth, a few delicate protruding sprays breaking the silhouette, and
 * slightly lighter yellow-green sunlit tips baked into GLB-native vertex colours.
 */
function addCypressFoliage(
  out: MeshArrays,
  sk: TreeSkeleton,
  params: TreeParams,
  rand: () => number,
  detail: number,
  flat: boolean
): void {
  const keep = Math.min(1, Math.max(flat ? 0.002 : 0.2, detail))
  const base = linearColor(params.leafColor)
  const extent = crownExtent(params)
  const yBot = Math.max(params.trunkHeight * 0.99, extent.bottom)
  const yTop = extent.bottom + extent.height
  const H = Math.max(yTop - yBot, 0.5)
  const R = Math.max(params.crownRadius, 0.2)
  const [cx, cy, cz] = sk.crownCenter
  const aspect = ASPECT.cypress
  const baseSize = params.leafSize / Math.min(1.6, Math.sqrt(keep))
  const minCardY = params.trunkHeight * 0.96

  // Low-frequency asymmetric warp phases so the overall column bends and swells organically without regular ripples.
  const ph1 = rand() * Math.PI * 2
  const ph2 = rand() * Math.PI * 2
  const ph3 = rand() * Math.PI * 2
  const irreg = Math.max(0, Math.min(0.4, params.crownIrregularity ?? 0.14))

  const baseFlameR = (t: number, theta: number) => {
    const tc = Math.max(0, Math.min(1, t))
    const tProf = tc < 0.1 ? 0.045 + tc * 0.55 : tc
    const prof = crownProfile(params.crownShape, tProf)
    const warp =
      0.52 * Math.sin(2 * theta + ph1 + 0.4 * tc) +
      0.3 * Math.sin(3 * theta + ph2 - 0.7 * tc) +
      0.18 * Math.cos(theta + ph3 + 1.1 * tc)
    return R * prof * (1 + (0.09 + irreg * 0.28) * warp * Math.sin(Math.PI * tc))
  }

  const axisAt = (y: number): [number, number] => {
    const frac = Math.max(0, Math.min(1, (y - yBot) / H))
    return [cx * (0.4 + 0.6 * frac), cz * (0.4 + 0.6 * frac)]
  }

  // Helper emitting one gently cupped 7-vertex feathery cypress plume with per-vertex recess-to-tip colour &
  // local flame-mass normal sculpting (100% GLB-retainable geometry, normals, UVs, and COLOR_0).
  const emitPlume = (
    px: number,
    py: number,
    pz: number,
    radX: number,
    radZ: number,
    slopeRad: number,
    wrapAngle: number,
    w: number,
    h: number,
    aoBase: number,
    aoTip: number,
    tipSunGlow: number,
    coolRecess: number,
    massWarmth: number,
    cupMul: number,
    edgeTilt: number,
    tangLean: number,
    massCx: number,
    massCy: number,
    massCz: number,
    massNormWeight: number
  ) => {
    const tangX = -radZ
    const tangZ = radX
    const r3: Vec3 = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]
    const axis = normalize([
      radX * (slopeRad + edgeTilt) + tangX * (tangLean + r3[0] * 0.16),
      0.95 + r3[1] * 0.06,
      radZ * (slopeRad + edgeTilt) + tangZ * (tangLean + r3[2] * 0.16)
    ])
    const cw = Math.cos(wrapAngle)
    const sw = Math.sin(wrapAngle)
    const rad: Vec3 = [radX * cw + tangX * sw + r3[0] * 0.12, 0.16 + r3[1] * 0.1, radZ * cw + tangZ * sw + r3[2] * 0.12]
    const normal = normalize(sub(rad, scale(axis, dot(rad, axis))))
    const side = normalize(cross(axis, normal))

    // Far plumes grow around the centre of the full-detail plume they replace (see addLeafCards `flat`).
    const startAlong = flat ? -0.34 * h * Math.sqrt(keep) + 0.5 * h * (Math.sqrt(keep) - 1) : -0.34 * h
    const ox = px + axis[0] * startAlong
    const oy = py + axis[1] * startAlong
    const oz = pz + axis[2] * startAlong

    const cup = 0.13 * cupMul * w * (0.82 + 0.36 * rand())
    const arch = 0.075 * h * (0.82 + 0.36 * rand())
    const droop = 0.03 * h * (0.82 + 0.36 * rand())
    const twist = (rand() * 2 - 1) * 0.028 * w

    const cardVerts: readonly [number, number, number, number, number][] = [
      [0, 0, -cup * 0.22, -0.24, -0.14],
      [1, 0, -cup * 0.22, 0.24, -0.14],
      [0, 0.5, arch * 0.3 - cup * 0.18 - twist * 0.4, -0.32, 0.03],
      [0.5, 0.5, arch + cup * 0.62, 0, 0.06],
      [1, 0.5, arch * 0.3 - cup * 0.18 + twist * 0.4, 0.32, 0.03],
      [0, 1, -droop - cup * 0.15 + twist, -0.22, 0.2],
      [1, 1, -droop - cup * 0.15 - twist, 0.22, 0.2]
    ]

    let liftY = 0
    let lowest = Infinity
    for (let k = 0; k < cardVerts.length; k++) {
      const [u, v, zOff] = cardVerts[k]
      const vy = oy + side[1] * ((u - 0.5) * w) + axis[1] * (v * h) + normal[1] * zOff
      if (vy < lowest) lowest = vy
    }
    if (lowest < minCardY) liftY = minCardY - lowest

    const vary = 1 + (rand() * 2 - 1) * params.leafColorVariation * 0.9
    const warm = massWarmth + (rand() * 2 - 1) * params.leafColorVariation * 0.45
    const flipU = rand() < 0.5
    const card = rand()

    const v0 = out.positions.length / 3
    for (const k of flat ? FLAT_CORNERS : DOME_CORNERS) {
      const [uRaw, v, zOff, tiltS, tiltA] = cardVerts[k]
      const x = (uRaw - 0.5) * w
      const y = v * h
      const vx = ox + side[0] * x + axis[0] * y + normal[0] * zOff
      const vy = oy + liftY + side[1] * x + axis[1] * y + normal[1] * zOff
      const vz = oz + side[2] * x + axis[2] * y + normal[2] * zOff
      const u = flipU ? 1 - uRaw : uRaw

      // Local plume normal + per-flame-mass 3D lobe normal + macro column normal.
      const cnx = normal[0] + side[0] * tiltS + axis[0] * tiltA
      const cny = normal[1] + side[1] * tiltS + axis[1] * tiltA
      const cnz = normal[2] + side[2] * tiltS + axis[2] * tiltA
      const cnl = Math.hypot(cnx, cny, cnz) || 1

      let mx = vx - massCx
      let my = (vy - massCy) * 0.42
      let mz = vz - massCz
      const ml = Math.hypot(mx, my, mz) || 1
      mx /= ml
      my /= ml
      mz /= ml

      let sx = (vx - cx) / R
      let sy = ((vy - cy) / (H * 0.5)) * 0.3
      let sz = (vz - cz) / R
      const sl = Math.hypot(sx, sy, sz) || 1
      sx /= sl
      sy /= sl
      sz /= sl

      const wCard = 0.3
      const wMass = massNormWeight
      const wMacro = Math.max(0.1, 1 - wCard - wMass)
      const nx = (cnx / cnl) * wCard + mx * wMass + sx * wMacro
      const ny = (cny / cnl) * wCard + my * wMass + sy * wMacro + 0.14
      const nz = (cnz / cnl) * wCard + mz * wMass + sz * wMacro
      const nl = Math.hypot(nx, ny, nz) || 1

      // Per-vertex colour: deeper cool dark-green in tucked bases/recesses, warming to slightly lighter
      // sunlit yellow-green on outer exposed flame crests & spray tips (v -> 1).
      const aoV = aoBase + (aoTip - aoBase) * v ** 0.8
      const glow = tipSunGlow * v ** 1.05
      const rTint = (1 + warm + 0.34 * glow - 0.18 * coolRecess) * vary * aoV
      const gTint = (1 + 0.05 * warm + 0.22 * glow - 0.05 * coolRecess) * vary * aoV
      const bTint = (1 - warm * 0.9 - 0.32 * glow + 0.1 * coolRecess) * vary * aoV
      pushVertex(
        out,
        vx,
        vy,
        vz,
        nx / nl,
        ny / nl,
        nz / nl,
        u,
        v,
        Math.max(0, base[0] * rTint),
        Math.max(0, base[1] * gTint),
        Math.max(0, base[2] * bTint),
        card
      )
    }
    pushCardIndices(out, v0, flat)
  }

  const densityScale = (params.leafDensity / 4.2) * keep

  // Build cumulative surface-area CDF along t in [0, 1] for uniform vertical sampling of core & recess backdrop.
  const steps = 128
  const cdf = new Float64Array(steps + 1)
  for (let i = 1; i <= steps; i++) {
    const tMid = (i - 0.5) / steps
    cdf[i] = cdf[i - 1] + Math.max(0.14, crownProfile(params.crownShape, tMid))
  }
  const totalArea = cdf[steps] || 1
  const sampleT = (u: number) => {
    const target = Math.max(0, Math.min(1, u)) * totalArea
    let lo = 0
    let hi = steps
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (cdf[mid] <= target) lo = mid
      else hi = mid
    }
    const span = cdf[hi] - cdf[lo] || 1
    return (lo + (target - cdf[lo]) / span) / steps
  }

  // 1) Deep-shadowed inner core cloak (hides the central leader completely, zero sky holes, creates dark backdrop
  //    visible inside the vertical shadow clefts between outer flame masses).
  const totalCore = Math.round(520 * densityScale)
  for (let i = 0; i < totalCore; i++) {
    const t = Math.min(0.95, Math.max(0.015, sampleT((i + rand()) / totalCore)))
    const theta = rand() * Math.PI * 2
    const y = yBot + t * H
    const [ax, az] = axisAt(y)
    const outerR = baseFlameR(t, theta)
    const rad = outerR * (0.24 + 0.36 * rand())
    const radX = Math.cos(theta)
    const radZ = Math.sin(theta)
    const sizeTap = 0.62 + 0.44 * (1 - 0.5 * t)
    const h = baseSize * sizeTap * (1.0 + 0.4 * rand())
    const w = h * aspect * (1.05 + 0.2 * rand())
    const ao = 0.2 + 0.1 * t + 0.06 * rand()
    emitPlume(
      ax + radX * rad,
      y,
      az + radZ * rad,
      radX,
      radZ,
      -0.05,
      (rand() - 0.5) * 0.7,
      w,
      h,
      ao * 0.85,
      ao * 1.15,
      0,
      0.85,
      -0.06,
      0.8,
      0,
      (rand() - 0.5) * 0.14,
      ax,
      y,
      az,
      0.15
    )
  }

  // 2) Recessed shadowed valley floor between flame masses: keeps the column body 100% opaque (zero sky gaps
  //    behind protruding lobes) while carving deep dark cool-green recesses between vertical flame masses.
  const totalRecess = Math.round(520 * densityScale)
  for (let i = 0; i < totalRecess; i++) {
    const t = Math.min(0.955, Math.max(0.012, sampleT((i + rand()) / totalRecess)))
    const theta = rand() * Math.PI * 2
    const y = yBot + t * H
    const [ax, az] = axisAt(y)
    const outerR = baseFlameR(t, theta)
    const rad = outerR * (0.64 + 0.2 * rand())
    const radX = Math.cos(theta)
    const radZ = Math.sin(theta)
    const sizeTap = 0.56 + 0.44 * (1 - 0.48 * t)
    const h = baseSize * sizeTap * (0.94 + 0.42 * rand())
    const w = h * aspect * (1.02 + 0.24 * rand())
    const ao = 0.24 + 0.12 * t + 0.06 * rand()
    emitPlume(
      ax + radX * rad,
      y,
      az + radZ * rad,
      radX,
      radZ,
      -0.04,
      (rand() - 0.5) * 0.65,
      w,
      h,
      ao * 0.78,
      ao * 1.12,
      0.02,
      0.78,
      -0.05,
      0.8,
      0.01,
      (rand() - 0.5) * 0.14,
      ax,
      y,
      az,
      0.22
    )
  }

  // 3) Irregular vertical flame-like foliage masses (ascending fastigiate sub-boughs of widely varying heights,
  //    widths, radial depths, and colour warmth — breaking up any regular scalloped grid into sculpted vertical flames).
  interface FlameMass {
    t0: number
    span: number
    theta: number
    angHalf: number
    depthMul: number
    leanAz: number
    warmth: number
    sizeScale: number
    weight: number
    isProud: boolean
  }
  const masses: FlameMass[] = []
  const tierZones = 8
  const massesPerZone = [6, 6, 6, 6, 5, 5, 4, 4]
  for (let z = 0; z < tierZones; z++) {
    const zBaseT = (z / tierZones) * 0.85
    const nInZone = massesPerZone[z]
    const zoneAzOffset = rand() * Math.PI * 2
    // Distribute azimuths irregularly (clustered flame ridges + wider shadowed clefts between them).
    const azSteps: number[] = []
    let sumW = 0
    for (let m = 0; m < nInZone; m++) {
      const gapW = 0.42 + rand() ** 1.45 * 1.5
      azSteps.push(gapW)
      sumW += gapW
    }
    let accAz = zoneAzOffset
    for (let m = 0; m < nInZone; m++) {
      const theta = accAz + (rand() - 0.5) * 0.22
      accAz += (azSteps[m] / sumW) * Math.PI * 2
      const t0 = z === 0 ? 0.005 * rand() : Math.max(0.0, Math.min(0.84, zBaseT + (rand() - 0.35) * 0.12))
      // Wide vertical scale contrast: tall dramatic 2.5-4.5 m vertical flames mixed with shorter tucked ribs.
      const isTall = rand() < 0.45
      const rawSpan = isTall ? 0.2 + 0.16 * rand() : 0.11 + 0.11 * rand()
      const span = Math.min(0.975 - t0, rawSpan * (1.06 - 0.32 * t0))
      if (span < 0.07) continue
      const angHalf = (0.24 + 0.3 * rand()) * (1.04 - 0.22 * t0)
      // Mix deeply tucked masses (0.76..0.90) with proud bulging vertical flame tongues (0.99..1.14).
      const isProud = rand() < 0.56
      const depthMul = isProud ? 0.99 + 0.15 * rand() : 0.76 + 0.14 * rand()
      const leanAz = (rand() * 2 - 1) * 0.2
      const warmth = (rand() * 2 - 1) * 0.1 + (isProud ? 0.06 : -0.05)
      const sizeScale = 0.74 + 0.56 * rand()
      const tMid = t0 + span * 0.5
      const localProf = Math.max(0.18, crownProfile(params.crownShape, tMid))
      masses.push({
        t0,
        span,
        theta,
        angHalf,
        depthMul,
        leanAz,
        warmth,
        sizeScale,
        weight: span * angHalf * localProf * (0.78 + 0.44 * depthMul),
        isProud
      })
    }
  }

  let massWeightSum = 0
  for (let i = 0; i < masses.length; i++) massWeightSum += masses[i].weight
  const totalMassPlumes = Math.round(1840 * densityScale)

  for (let mi = 0; mi < masses.length; mi++) {
    const mass = masses[mi]
    const nPlumes = Math.max(10, Math.round((mass.weight / Math.max(massWeightSum, 1e-4)) * totalMassPlumes))
    const tMid = Math.min(0.96, mass.t0 + mass.span * 0.44)
    const yMid = yBot + tMid * H
    const [mAx, mAz] = axisAt(yMid)
    const mOuterR = baseFlameR(tMid, mass.theta)
    const spineRad = mOuterR * (mass.depthMul * 0.66)
    const massCx = mAx + Math.cos(mass.theta) * spineRad
    const massCz = mAz + Math.sin(mass.theta) * spineRad

    for (let k = 0; k < nPlumes; k++) {
      const u = Math.max(0.01, Math.min(0.99, (k + rand()) / nPlumes))
      const flameEnv = Math.sin(Math.PI * u ** 0.72) ** 0.6
      const t = Math.min(0.985, Math.max(0.008, mass.t0 + u * mass.span))
      const y = yBot + t * H
      const [ax, az] = axisAt(y)

      const latSigned = (rand() + rand() - 1) * 1.12
      const latAbs = Math.min(1, Math.abs(latSigned))
      const theta = mass.theta + mass.leanAz * u + latSigned * mass.angHalf * (0.28 + 0.72 * flameEnv)
      const outerR = baseFlameR(t, theta)

      const ridgeCrest = Math.cos(latAbs * Math.PI * 0.5)
      const skirtFull = t < 0.14 ? Math.max(flameEnv, 0.86) : flameEnv
      const surfaceDepth = 0.72 + (mass.depthMul - 0.72) * skirtFull * (0.36 + 0.64 * ridgeCrest)
      // Fill the radial thickness from the column body out to the sculpted flame surface so proud flame masses
      // are solid 3D cushions with zero hollow sky gaps behind them when viewed in profile.
      const rawFill = 0.25 + 0.75 * rand() ** 0.42
      const radialFill = t < 0.12 ? 0.55 + 0.45 * rawFill : rawFill
      const depthHere = 0.7 + (surfaceDepth - 0.7) * radialFill
      const rad = outerR * (depthHere + (rand() - 0.5) * 0.055)
      const radX = Math.cos(theta)
      const radZ = Math.sin(theta)

      const rPrev = crownProfile(params.crownShape, Math.max(0, t - 0.025))
      const rNext = crownProfile(params.crownShape, Math.min(1, t + 0.025))
      const slopeRad = Math.max(-0.34, Math.min(0.32, ((rNext - rPrev) / 0.05) * (R / H)))

      const sizeTap = 0.52 + 0.48 * (1 - 0.5 * t)
      const tipTaper = 1.08 - 0.34 * u ** 1.25
      const h = baseSize * sizeTap * mass.sizeScale * tipTaper * (0.68 + 0.58 * rand())
      const w = h * aspect * (0.82 + 0.38 * rand())

      const proudness = Math.max(0, Math.min(1, (depthHere - 0.74) / 0.38))
      const crestExposure = proudness * (0.45 + 0.55 * ridgeCrest) * (0.35 + 0.65 * u)
      const aoBase = Math.max(0.24, 0.32 + 0.28 * proudness + 0.1 * t - 0.14 * latAbs)
      const aoTip = Math.min(1.24, 0.54 + 0.46 * proudness + 0.2 * u + 0.12 * t - 0.14 * latAbs)
      const tipSunGlow = Math.max(0, Math.min(1, crestExposure * (0.6 + 0.4 * t)))
      const coolRecess = Math.max(0, (1 - proudness) * 0.55 + latAbs * 0.3)

      // Keep outer silhouettes soft and full: moderate tangential wrap so no card turns razor edge-on.
      const wrap = latSigned * 0.42 + (rand() - 0.5) * 0.36
      const edgeTilt = 0.02 + 0.09 * proudness * (0.35 + 0.65 * u) + (rand() - 0.5) * 0.04
      const tangLean = -latSigned * 0.12 * (1 - u * 0.5) + mass.leanAz * 0.28

      emitPlume(
        ax + radX * rad,
        y,
        az + radZ * rad,
        radX,
        radZ,
        slopeRad,
        wrap,
        w,
        h,
        aoBase,
        aoTip,
        tipSunGlow,
        coolRecess,
        mass.warmth,
        0.72 + 0.3 * proudness,
        edgeTilt,
        tangLean,
        massCx,
        yMid,
        massCz,
        0.48
      )
    }
  }

  // 4) Attached protruding fastigiate sprays: paired soft upward-reaching terminal shoots rooted directly inside
  //    the actual belly surface of proud vertical flame masses (so bases never detach with sky gaps behind them).
  const proudMasses = masses.filter((m) => m.isProud && m.t0 + m.span * 0.65 < 0.92)
  const sprayCount = Math.min(proudMasses.length, Math.max(12, Math.round(20 * keep)))
  for (let i = 0; i < sprayCount; i++) {
    const mass = proudMasses[Math.floor((i / Math.max(1, sprayCount)) * proudMasses.length)]
    const u = 0.36 + 0.34 * rand()
    const flameEnv = Math.sin(Math.PI * u ** 0.72) ** 0.6
    const t = Math.min(0.92, Math.max(0.08, mass.t0 + u * mass.span))
    const y = yBot + t * H
    const [ax, az] = axisAt(y)
    const theta = mass.theta + mass.leanAz * u + (rand() - 0.5) * mass.angHalf * 0.3
    const outerR = baseFlameR(t, theta)
    // Root the spray base inside the actual tapered surface of the parent flame mass at height `u` so only the
    // soft feathered upper tip emerges smoothly beyond the silhouette with zero detached sky gap.
    const parentDepth = 0.72 + (mass.depthMul - 0.72) * flameEnv
    const rad = outerR * (parentDepth * (0.8 + 0.1 * rand()))
    const radX = Math.cos(theta)
    const radZ = Math.sin(theta)
    const rPrev = crownProfile(params.crownShape, Math.max(0, t - 0.025))
    const rNext = crownProfile(params.crownShape, Math.min(1, t + 0.025))
    const slopeRad = Math.max(-0.32, Math.min(0.3, ((rNext - rPrev) / 0.05) * (R / H)))
    const sizeTap = 0.5 + 0.44 * (1 - 0.5 * t)
    const h = baseSize * sizeTap * (0.56 + 0.32 * rand())
    const w = h * aspect * (0.76 + 0.22 * rand())
    const aoBase = 0.54 + 0.16 * t
    const aoTip = Math.min(1.26, 1.06 + 0.16 * t + 0.06 * rand())
    const edgeTilt = 0.16 + 0.14 * rand()
    const baseWrap = (rand() - 0.5) * 0.22
    // Emit a tight 3D pair (~36 deg apart around the shoot) so the protruding spray stays full and connected from all angles.
    for (const pairSign of [-1, 1]) {
      emitPlume(
        ax + radX * rad,
        y,
        az + radZ * rad,
        radX,
        radZ,
        slopeRad,
        baseWrap + pairSign * 0.32,
        w,
        h * (pairSign > 0 ? 1 : 0.88),
        aoBase,
        aoTip,
        0.9 + 0.1 * rand(),
        0,
        0.08 + 0.06 * rand(),
        0.7,
        edgeTilt,
        pairSign * 0.07,
        ax + radX * outerR * 0.65,
        y - h * 0.25,
        az + radZ * outerR * 0.65,
        0.38
      )
    }
  }

  // 5) Organic irregular spire apex: one slender dominant tip + 2-3 slightly shorter staggered side-spires.
  const apexCount = Math.max(12, Math.round(22 * keep))
  const [topX, topZ] = axisAt(yTop)
  for (let i = 0; i < apexCount; i++) {
    const isSubSpire = i < 4
    const theta = isSubSpire ? (i / 4) * Math.PI * 2 + rand() * 0.7 : rand() * Math.PI * 2
    const t = isSubSpire ? 0.89 + 0.06 * rand() : 0.92 + 0.072 * (i / apexCount)
    const y = yBot + t * H
    const rad =
      R * Math.max(0.025, crownProfile(params.crownShape, t)) * (isSubSpire ? 0.78 + 0.35 * rand() : 0.3 + 0.5 * rand())
    const radX = Math.cos(theta)
    const radZ = Math.sin(theta)
    const h = baseSize * (0.48 - 0.12 * Math.max(0, (t - 0.92) / 0.08)) * (0.78 + 0.38 * rand())
    const w = h * aspect * (isSubSpire ? 0.66 : 0.76)
    const aoBase = 0.72 + 0.12 * rand()
    const aoTip = Math.min(1.22, 1.04 + 0.16 * rand())
    emitPlume(
      topX + radX * rad,
      y,
      topZ + radZ * rad,
      radX,
      radZ,
      -0.1,
      (rand() - 0.5) * 0.55,
      w,
      h,
      aoBase,
      aoTip,
      0.75 + 0.25 * rand(),
      0,
      0.06,
      0.72,
      isSubSpire ? 0.12 + 0.08 * rand() : 0.03,
      (rand() - 0.5) * 0.16,
      topX,
      y - h * 0.3,
      topZ,
      0.3
    )
  }
}

/** Hangs fruit (apples, berries) under the outer twigs: `fruit` per node within two steps of a tip. */
export function addTreeFruit(
  out: MeshArrays,
  sk: TreeSkeleton,
  params: TreeParams,
  rand: () => number,
  detail = 1,
  flat = false
): void {
  if (params.fruit <= 0) return
  const P = sk.positions
  // Far meshes keep exactly `detail` of the fruit as larger low-poly spheres of the same total area.
  const keep = Math.min(1, Math.max(flat ? 0.002 : 0.3, detail))
  const grow = flat ? 1 / Math.sqrt(keep) : 1
  const minFruitY = params.trunkHeight >= 2.0 ? params.trunkHeight * 0.96 : params.trunkHeight * 0.72
  for (let i = 1; i < sk.count; i++) {
    if (sk.tipDistance[i] > Math.min(2, params.leafDepth)) continue
    if (P[i * 3 + 1] < minFruitY) continue
    if (rand() > params.fruit * keep) continue
    const r = (params.fruitSize / 2) * (0.8 + 0.4 * rand()) * grow
    const center: Vec3 = [
      P[i * 3] + (rand() - 0.5) * params.leafSize * 0.4,
      P[i * 3 + 1] - r * 1.6,
      P[i * 3 + 2] + (rand() - 0.5) * params.leafSize * 0.4
    ]
    const palette = params.fruitColors.length ? params.fruitColors : ['#b3261e']
    const c = linearColor(palette[Math.floor(rand() * palette.length) % palette.length])
    const v = 0.85 + 0.3 * rand()
    addFruit(out, center, r, [c[0] * v, c[1] * v, c[2] * v], rand(), flat)
  }
}
