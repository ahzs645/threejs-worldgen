import type { TreeParams } from './species.ts'

/** A grown branching structure: nodes connected to their parents, with pipe-model radii. */
export interface TreeSkeleton {
  /** Number of nodes. */
  count: number
  /** xyz per node, metres; the base of the trunk is at the origin. */
  positions: Float32Array
  /** Parent node index, or -1 for the root. Parents always come before their children. */
  parent: Int32Array
  /** Branch radius at each node (pipe model). */
  radius: Float32Array
  /** Steps from each node to its nearest branch tip (0 = a tip). */
  tipDistance: Int32Array
  /** Number of branch tips above each node. */
  tips: Int32Array
  /** Centre of the crown envelope; leaf normals point away from it. */
  crownCenter: [x: number, y: number, z: number]
}

interface CrownLobe {
  x: number
  y: number
  z: number
  rx: number
  ry: number
  rz: number
  az: number
  t: number
  lateral: boolean
  weight: number
}

interface CrownVoid {
  x: number
  y: number
  z: number
  rx: number
  ry: number
  rz: number
}

interface CrownField {
  cx: number
  cz: number
  bottom: number
  height: number
  R: number
  irreg: number
  gaps: number
  ph1: number
  ph2: number
  ph3: number
  ph4: number
  leanX: number
  leanZ: number
  lobes: CrownLobe[]
  voids: CrownVoid[]
  vaultRadius: number
  vaultTopT: number
}

/** Horizontal radius factor (0..1) of a crown envelope at relative height `t` (0 = bottom, 1 = top). */
export function crownProfile(shape: TreeParams['crownShape'], t: number): number {
  if (t < 0 || t > 1) return 0
  switch (shape) {
    case 'cone':
      return Math.min(1, (1 - t) * 1.08)
    case 'hemisphere':
      return Math.sqrt(1 - t * t)
    case 'column':
      return Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 8)) * (1 - 0.35 * t)
    case 'flame': {
      // Continuous Mediterranean cypress flame: soft rounded skirt above clear trunk, full slender column,
      // tapering smoothly into a delicate spire tip without stepped tiers.
      const base = Math.pow(Math.sin(Math.min(1, t / 0.13) * (Math.PI / 2)), 0.65)
      const taper = Math.pow(Math.max(0, 1 - Math.max(0, t - 0.13) / 0.87), 0.56)
      const tip = Math.min(1, Math.max(0, (1 - t) / 0.06))
      return base * (0.12 + 0.88 * taper) * (0.15 + 0.85 * tip)
    }
    case 'umbrella':
      return t ** 0.35
    case 'vase':
      return 0.25 + 0.75 * t ** 0.7
    default:
      return Math.sqrt(Math.max(0, 1 - (2 * t - 1) * (2 * t - 1))) // sphere, ellipsoid
  }
}

/** Bottom y and height of the crown envelope. A `sphere` crown is as tall as it is wide. */
export function crownExtent(params: TreeParams): { bottom: number; height: number } {
  const height = params.crownShape === 'sphere' ? params.crownRadius * 2 : params.crownHeight
  return { bottom: params.height - height, height }
}

/** Evaluates the seed-perturbed horizontal crown radius at azimuth `theta` and relative height `t`. */
function perturbedCrownRadius(params: TreeParams, field: CrownField, theta: number, t: number): number {
  const baseR = field.R * crownProfile(params.crownShape, Math.max(0, Math.min(1, t)))
  if (field.irreg <= 1e-4) return baseR
  if (params.crownShape === 'flame') {
    // Soft vertical fluting along the cypress column; tuck interior cypress branch skeleton well inside the
    // foliage core so woody branch elbows never poke out through deep vertical shadow recesses.
    const innerScale = params.leafShape === 'cypress' ? 0.42 : 1
    const flute =
      0.55 * Math.sin(2 * theta + field.ph1) * Math.sin(Math.PI * (0.2 + 0.7 * t)) +
      0.3 * Math.sin(3 * theta + field.ph3 + 0.6 * t) +
      0.15 * Math.cos(4 * theta - field.ph2)
    return Math.max(0, baseR * innerScale * (1 + field.irreg * 0.24 * flute))
  }
  const wave =
    0.5 * Math.sin(2 * theta + field.ph1) * Math.sin(Math.PI * (0.15 + 0.85 * t) + field.ph2 * 0.35) +
    0.32 * Math.sin(3 * theta + field.ph3) * Math.cos(Math.PI * 1.6 * t + field.ph4) +
    0.18 * Math.cos(5 * theta - field.ph2) * Math.sin(Math.PI * 2.2 * t + field.ph1)
  return Math.max(0, baseR * (1 + field.irreg * 0.44 * wave))
}

/** Builds per-seed asymmetric crown lobes, sky-gap voids and lower-central scaffold vault. */
function createCrownField(params: TreeParams, rand: () => number, cx: number, cz: number): CrownField {
  const { bottom, height } = crownExtent(params)
  const R = params.crownRadius
  const irreg = Math.max(0, Math.min(1, params.crownIrregularity ?? 0.35))
  const lobeCount = Math.max(0, Math.round(params.crownLobes ?? 5))
  const gaps = Math.max(0, Math.min(1, params.crownGaps ?? 0.28))
  const scaffoldCount = Math.max(0, Math.round(params.scaffoldBranches ?? 0))
  const scaffoldAngle = params.scaffoldAngle ?? 0.72

  const ph1 = rand() * Math.PI * 2
  const ph2 = rand() * Math.PI * 2
  const ph3 = rand() * Math.PI * 2
  const ph4 = rand() * Math.PI * 2
  const leanX = (rand() * 2 - 1) * R * 0.12 * irreg
  const leanZ = (rand() * 2 - 1) * R * 0.12 * irreg

  const lobes: CrownLobe[] = []
  const voids: CrownVoid[] = []

  if (lobeCount > 0 && irreg > 0.05) {
    if (params.leader) {
      // Conifer / cypress: soft overlapping undulating vertical plumes spiralling around the column.
      const baseAz = rand() * Math.PI * 2
      for (let i = 0; i < lobeCount; i++) {
        const t = 0.07 + ((i + 0.25 + 0.5 * rand()) / lobeCount) * 0.86
        const localR = Math.max(R * 0.18, R * crownProfile(params.crownShape, t))
        const az = baseAz + i * 2.39996 + (rand() - 0.5) * 0.7
        const radial = localR * (0.14 + 0.34 * rand()) * irreg
        const rx = localR * (0.62 + 0.34 * rand())
        const ry = height * (0.12 + 0.1 * rand())
        const rz = localR * (0.62 + 0.34 * rand())
        lobes.push({
          x: cx + leanX * t + Math.cos(az) * radial,
          y: bottom + t * height,
          z: cz + leanZ * t + Math.sin(az) * radial,
          rx,
          ry,
          rz,
          az,
          t,
          lateral: true,
          weight: rx * ry * rz
        })
      }
    } else {
      // Broadleaf: separated asymmetric outer bough clouds + 1-2 off-centre upper crown crests.
      const apexCount = lobeCount >= 5 ? (lobeCount >= 7 ? 2 : 1) : 0
      const lateralCount = Math.max(3, lobeCount - apexCount)
      const baseAz = rand() * Math.PI * 2
      const wideSpreading =
        scaffoldAngle < 0.55 || params.crownShape === 'hemisphere' || params.crownShape === 'umbrella'
      const step = (Math.PI * 2) / lateralCount
      const lateralAngles: number[] = []

      for (let i = 0; i < lateralCount; i++) {
        const az = baseAz + i * step + (rand() - 0.5) * step * (0.42 + 0.26 * irreg)
        lateralAngles.push(az)
        // Alternate lower/mid and upper/mid heights with seeded asymmetry so no two sides match.
        const tier = i % 2 === 0 ? 0.28 + 0.24 * rand() : 0.44 + 0.3 * rand()
        const t = wideSpreading ? Math.max(0.2, tier * 0.82) : Math.min(0.8, tier)
        const localR = Math.max(R * 0.32, R * crownProfile(params.crownShape, t))
        const dist = localR * ((wideSpreading ? 0.52 : 0.44) + (0.28 + 0.12 * irreg) * rand())
        const scale = 1 - 0.24 * gaps
        const rx = R * (0.31 + 0.16 * rand()) * scale
        const ry = height * (wideSpreading ? 0.22 + 0.14 * rand() : 0.2 + 0.15 * rand()) * (1 - 0.18 * gaps)
        const rz = R * (0.31 + 0.16 * rand()) * scale
        lobes.push({
          x: cx + leanX + Math.cos(az) * dist,
          y: bottom + t * height,
          z: cz + leanZ + Math.sin(az) * dist,
          rx,
          ry,
          rz,
          az,
          t,
          lateral: true,
          weight: rx * ry * rz
        })
      }

      for (let a = 0; a < apexCount; a++) {
        const az = baseAz + a * Math.PI + (rand() - 0.5) * 1.4
        const t = 0.72 + 0.16 * rand()
        const localR = Math.max(R * 0.22, R * crownProfile(params.crownShape, t))
        const dist = localR * (0.14 + 0.28 * rand()) * (0.5 + 0.5 * irreg)
        const rx = R * (0.28 + 0.14 * rand()) * (1 - 0.2 * gaps)
        const ry = height * (0.18 + 0.1 * rand())
        const rz = R * (0.28 + 0.14 * rand()) * (1 - 0.2 * gaps)
        lobes.push({
          x: cx + leanX + Math.cos(az) * dist,
          y: bottom + t * height,
          z: cz + leanZ + Math.sin(az) * dist,
          rx,
          ry,
          rz,
          az,
          t,
          lateral: false,
          weight: rx * ry * rz
        })
      }

      // When a non-scaffold tree has a vertical gap between trunk top and crown base (e.g. jungleEmergent/baobab/acacia),
      // include a central entry lobe at the crown base so the trunk always connects into the spreading canopy.
      if (scaffoldCount === 0 && bottom > params.trunkHeight - params.segmentLength) {
        const rx = Math.min(R * 0.45, Math.max(params.influenceDistance * 0.7, R * 0.25))
        const ry = height * 0.35
        lobes.push({
          x: cx,
          y: bottom + height * 0.22,
          z: cz,
          rx,
          ry,
          rz: rx,
          az: 0,
          t: 0.22,
          lateral: false,
          weight: rx * ry * rx * 0.45
        })
      }

      // Carve sky-gap voids between adjacent lateral lobes so daylight and scaffold limbs read clearly through the crown.
      if (gaps > 0.08) {
        const sortedAz = [...lateralAngles].sort((a, b) => a - b)
        const gapCount = Math.min(sortedAz.length, Math.max(2, Math.round(2 + gaps * 4.5)))
        const offset = Math.floor(rand() * sortedAz.length)
        for (let g = 0; g < gapCount; g++) {
          const idx = (g + offset) % sortedAz.length
          const a1 = sortedAz[idx]
          const a2 = idx + 1 < sortedAz.length ? sortedAz[idx + 1] : sortedAz[0] + Math.PI * 2
          const midAz = (a1 + a2) * 0.5 + (rand() - 0.5) * 0.2
          const t = 0.28 + 0.48 * rand()
          const localR = Math.max(R * 0.3, R * crownProfile(params.crownShape, t))
          const dist = localR * (0.42 + 0.4 * rand())
          const vRad = R * (0.16 + 0.13 * rand()) * (0.55 + 0.65 * gaps)
          const vH = height * (0.13 + 0.1 * rand()) * (0.6 + 0.55 * gaps)
          voids.push({
            x: cx + leanX + Math.cos(midAz) * dist,
            y: bottom + t * height,
            z: cz + leanZ + Math.sin(midAz) * dist,
            rx: vRad,
            ry: vH,
            rz: vRad
          })
        }
      }
    }
  }

  // Hollow lower-central cathedral vault above the trunk fork so pre-grown primary scaffold limbs stand out bare.
  const vaultRadius = !params.leader && scaffoldCount > 0 ? R * (0.24 + 0.24 * gaps) : 0
  const vaultTopT = !params.leader && scaffoldCount > 0 ? 0.46 : 0.34

  return {
    cx,
    cz,
    bottom,
    height,
    R,
    irreg,
    gaps,
    ph1,
    ph2,
    ph3,
    ph4,
    leanX,
    leanZ,
    lobes,
    voids,
    vaultRadius,
    vaultTopT
  }
}

function insideVoidOrVault(x: number, y: number, z: number, field: CrownField): boolean {
  const t = (y - field.bottom) / Math.max(field.height, 1e-4)
  if (field.vaultRadius > 0 && t < field.vaultTopT) {
    const rLimit = field.vaultRadius * (1 - t / (field.vaultTopT * 1.12))
    const dx = x - (field.cx + field.leanX * 0.35)
    const dz = z - (field.cz + field.leanZ * 0.35)
    if (dx * dx + dz * dz < rLimit * rLimit) return true
  }
  for (let i = 0; i < field.voids.length; i++) {
    const v = field.voids[i]
    const dx = (x - v.x) / v.rx
    const dy = (y - v.y) / v.ry
    const dz = (z - v.z) / v.rz
    if (dx * dx + dy * dy + dz * dz < 1) return true
  }
  return false
}

function sampleFromField(params: TreeParams, field: CrownField, rand: () => number): Float32Array {
  const { bottom, height, R, cx, cz, lobes, irreg, gaps } = field
  const out = new Float32Array(params.attractionPoints * 3)
  let n = 0

  if (lobes.length === 0 || irreg <= 0.05) {
    for (let tries = 0; n < params.attractionPoints && tries < params.attractionPoints * 50; tries++) {
      const x = (rand() * 2 - 1) * R
      const z = (rand() * 2 - 1) * R
      const t = rand()
      const theta = Math.atan2(z, x)
      if (Math.hypot(x, z) > perturbedCrownRadius(params, field, theta, t)) continue
      const px = cx + x
      const py = bottom + t * height
      const pz = cz + z
      if (insideVoidOrVault(px, py, pz, field)) continue
      out[n * 3] = px
      out[n * 3 + 1] = py
      out[n * 3 + 2] = pz
      n++
    }
    return out.subarray(0, n * 3)
  }

  let totalWeight = 0
  for (let i = 0; i < lobes.length; i++) totalWeight += lobes[i].weight
  const lobeShare = params.leader ? 0.72 : Math.min(0.95, 0.62 + 0.35 * gaps)
  const maxTries = params.attractionPoints * 65

  for (let tries = 0; n < params.attractionPoints && tries < maxTries; tries++) {
    let px: number
    let py: number
    let pz: number
    if (rand() < lobeShare) {
      let pick = rand() * totalWeight
      let lobe = lobes[lobes.length - 1]
      for (let i = 0; i < lobes.length; i++) {
        pick -= lobes[i].weight
        if (pick <= 0) {
          lobe = lobes[i]
          break
        }
      }
      // Sample inside the lobe ellipsoid, biased slightly toward its outer surface for billowy lobes.
      const u = rand() * 2 - 1
      const phi = rand() * Math.PI * 2
      const s = Math.sqrt(Math.max(0, 1 - u * u))
      const rad = Math.pow(rand(), params.leader ? 0.35 : 0.27)
      px = lobe.x + Math.cos(phi) * s * rad * lobe.rx
      py = lobe.y + u * rad * lobe.ry
      pz = lobe.z + Math.sin(phi) * s * rad * lobe.rz
      if (py < bottom + height * 0.02 || py > bottom + height * 1.03) continue
      const t = Math.max(0, Math.min(1, (py - bottom) / Math.max(height, 1e-4)))
      const rx = px - (cx + field.leanX * (params.leader ? t : 1))
      const rz = pz - (cz + field.leanZ * (params.leader ? t : 1))
      const maxR = perturbedCrownRadius(params, field, Math.atan2(rz, rx), t) * (params.leader ? 1.06 : 1.08)
      if (Math.hypot(rx, rz) > maxR) continue
    } else {
      const x = (rand() * 2 - 1) * R * (1 + 0.35 * irreg)
      const z = (rand() * 2 - 1) * R * (1 + 0.35 * irreg)
      const t = rand()
      const theta = Math.atan2(z, x)
      if (Math.hypot(x, z) > perturbedCrownRadius(params, field, theta, t)) continue
      px = cx + field.leanX * (params.leader ? t : 1) + x
      py = bottom + t * height
      pz = cz + field.leanZ * (params.leader ? t : 1) + z
    }
    if (insideVoidOrVault(px, py, pz, field)) continue
    out[n * 3] = px
    out[n * 3 + 1] = py
    out[n * 3 + 2] = pz
    n++
  }
  return out.subarray(0, n * 3)
}

/**
 * Samples `params.attractionPoints` points inside the seed-perturbed, lobed crown envelope, centred above `(cx, cz)`.
 * @returns Interleaved xyz.
 */
export function sampleCrown(params: TreeParams, rand: () => number, cx = 0, cz = 0): Float32Array {
  const field = createCrownField(params, rand, cx, cz)
  return sampleFromField(params, field, rand)
}

/**
 * Grows a tree skeleton by space colonisation (Runions, Lane & Prusinkiewicz 2007): attraction points fill the
 * irregular lobed crown, optional primary scaffold limbs bridge the clear trunk into the lobes, nodes grow one
 * `segmentLength` step towards the average pull (plus tropism and jitter), and points within `killDistance` of a
 * branch are removed. Radii then follow the pipe model with `radiusExponent`.
 *
 * Each point remembers its nearest node; since nodes never move, only nodes added in the last step need checking,
 * which keeps a few thousand nodes well under a few milliseconds.
 */
export function growSkeleton(params: TreeParams, rand: () => number): TreeSkeleton {
  const seg = params.segmentLength
  const px: number[] = []
  const py: number[] = []
  const pz: number[] = []
  const parent: number[] = []
  const lastDir: number[] = []
  const colonizable: number[] = []
  const add = (x: number, y: number, z: number, p: number, dx = 0, dy = 0, dz = 0, canColonize = true) => {
    px.push(x)
    py.push(y)
    pz.push(z)
    parent.push(p)
    lastDir.push(dx, dy, dz)
    colonizable.push(canColonize ? 1 : 0)
    return px.length - 1
  }
  const jitterDir = (dx: number, dy: number, dz: number, amount: number) => {
    const x = dx + (rand() * 2 - 1) * amount
    const y = dy + (rand() * 2 - 1) * amount
    const z = dz + (rand() * 2 - 1) * amount
    const l = Math.hypot(x, y, z) || 1
    return [x / l, y / l, z / l]
  }

  const extent = crownExtent(params)
  const stems = Math.max(1, Math.round(params.stems))
  const scaffoldCount = !params.leader && stems === 1 ? Math.max(0, Math.round(params.scaffoldBranches ?? 0)) : 0
  const scaffoldSpread = params.scaffoldSpread ?? 0.55
  const scaffoldAngle = params.scaffoldAngle ?? 0.72
  const pendulous = Math.max(0, Math.min(1, params.pendulous ?? 0))

  // Trunk (or stems), grown straight up with a lean before colonisation starts.
  add(0, 0, 0, -1, 0, 1, 0, false)
  const collarSpan = scaffoldCount > 0 ? Math.min(1.4, extent.height * 0.14) : 0
  const trunkTop = params.leader ? params.height * 0.97 : params.trunkHeight + collarSpan
  const clearFloor = params.leader
    ? extent.bottom - seg * 0.4
    : params.trunkHeight >= 2.0
      ? params.trunkHeight * 0.96
      : params.trunkHeight * 0.85
  let topX = 0
  let topZ = 0
  const collarNodes: number[] = []
  const stemTips: number[] = []

  for (let s = 0; s < stems; s++) {
    const azimuth = (s / stems) * Math.PI * 2 + rand() * 1.2
    const lean = params.trunkLean * (stems > 1 ? 0.6 + 0.4 * rand() : rand())
    let dir = [Math.sin(lean) * Math.cos(azimuth), Math.cos(lean), Math.sin(lean) * Math.sin(azimuth)]
    const length = stems > 1 ? Math.max(seg, trunkTop * (0.7 + 0.3 * rand())) : trunkTop
    const steps = Math.max(1, Math.round(length / seg))
    let node = 0
    for (let k = 0; k < steps; k++) {
      const wobble = params.leader ? params.jitter * (0.12 + 0.1 * (k / steps)) : params.jitter * 0.15
      dir = jitterDir(dir[0], dir[1] + (params.leader ? 0.28 : 0), dir[2], wobble)
      const step = length / steps
      const nx = px[node] + dir[0] * step
      const ny = py[node] + dir[1] * step
      const nz = pz[node] + dir[2] * step
      const isCrownZone = params.leader
        ? ny >= clearFloor
        : scaffoldCount > 0
          ? k === steps - 1
          : ny >= clearFloor || k === steps - 1
      node = add(nx, ny, nz, node, dir[0], dir[1], dir[2], isCrownZone)
      if (s === 0 && ny >= params.trunkHeight * 0.97) collarNodes.push(node)
    }
    stemTips.push(node)
    if (s === 0) {
      topX = px[node]
      topZ = pz[node]
    }
  }

  // Generate the seed-perturbed lobed crown field once so scaffold limbs and attraction points align.
  const crownCx = stems > 1 ? 0 : topX
  const crownCz = stems > 1 ? 0 : topZ
  const field = createCrownField(params, rand, crownCx, crownCz)

  // Pre-grow primary structural scaffold limbs from the trunk collar out into the major crown lobes.
  if (scaffoldCount > 0 && collarNodes.length > 0 && field.lobes.length > 0) {
    const lateralLobes = field.lobes.filter((l) => l.lateral)
    const pool = lateralLobes.length ? lateralLobes : field.lobes
    const limbCount = Math.min(scaffoldCount, pool.length)
    // Order target lobes by height so lower/wider boughs fork lower on the collar and steep limbs fork higher.
    const targets = [...pool].sort((a, b) => a.t - b.t).slice(0, limbCount)
    const growLimb = (
      startNode: number,
      az: number,
      reachH: number,
      riseY: number,
      bareFraction: number,
      allowFork: boolean
    ) => {
      const totalLen = Math.hypot(reachH, riseY)
      const steps = Math.max(2, Math.round(totalLen / seg))
      const stepLen = totalLen / steps
      let cur = startNode
      let forkNode = -1
      let forkDir: [number, number, number] = [Math.cos(az), 0.3, Math.sin(az)]
      const baseElev = Math.atan2(riseY, Math.max(reachH, 1e-3))

      for (let k = 0; k < steps; k++) {
        const frac = (k + 0.5) / steps
        // Low-angle limbs arch slightly upward then spread horizontally; steep limbs sweep smoothly up and out.
        const elev = baseElev + (scaffoldAngle < 0.55 ? (0.35 - frac) * 0.32 : (0.45 - frac) * 0.18)
        const clampedElev = Math.max(0.08, Math.min(1.38, elev))
        const tx = Math.cos(az) * Math.cos(clampedElev)
        const ty = Math.sin(clampedElev)
        const tz = Math.sin(az) * Math.cos(clampedElev)
        const [dx, dy, dz] = jitterDir(tx, ty, tz, params.jitter * 0.38)
        const nx = px[cur] + dx * stepLen
        const ny = Math.max(params.trunkHeight * 0.96, py[cur] + dy * stepLen)
        const nz = pz[cur] + dz * stepLen
        const canCol = frac >= bareFraction
        cur = add(nx, ny, nz, cur, dx, dy, dz, canCol)
        if (allowFork && steps >= 5 && k === Math.floor(steps * 0.52)) {
          forkNode = cur
          forkDir = [dx, dy, dz]
        }
      }

      // Secondary structural fork halfway along a primary scaffold limb for authentic branching Y-silhouettes.
      if (forkNode >= 0) {
        const sideSign = rand() < 0.5 ? -1 : 1
        const forkAz = Math.atan2(forkDir[2], forkDir[0]) + sideSign * (0.48 + 0.32 * rand())
        growLimb(forkNode, forkAz, reachH * (0.38 + 0.16 * rand()), riseY * (0.42 + 0.18 * rand()), 0.35, false)
      }
    }

    for (let m = 0; m < targets.length; m++) {
      const lobe = targets[m]
      const cIdx = Math.min(
        collarNodes.length - 1,
        Math.floor((m / Math.max(1, targets.length - 1)) * (collarNodes.length - 1))
      )
      const startNode = collarNodes[cIdx]
      const dx = lobe.x - px[startNode]
      const dz = lobe.z - pz[startNode]
      const horiz = Math.hypot(dx, dz)
      const az = horiz > 1e-3 ? Math.atan2(dz, dx) : lobe.az
      const reachH = Math.max(
        seg * 2,
        Math.min(horiz * 0.95, params.crownRadius * scaffoldSpread * (0.76 + 0.36 * rand()))
      )
      const elev = scaffoldAngle * (0.82 + 0.36 * rand())
      const desiredRise = reachH * Math.tan(Math.min(1.26, elev))
      const lobeRise = Math.max(seg, lobe.y - py[startNode])
      const riseY = Math.max(seg, desiredRise * 0.65 + lobeRise * 0.35)
      growLimb(startNode, az, reachH, riseY, 0.42, true)
    }
  }

  // Attraction points, each tracking its nearest colonizable node.
  const pts = sampleFromField(params, field, rand)
  const np = pts.length / 3
  const alive = new Uint8Array(np).fill(1)
  const nearest = new Int32Array(np).fill(-1)
  const nearestD2 = new Float64Array(np).fill(Infinity)
  const influence2 = params.influenceDistance * params.influenceDistance
  const kill2 = params.killDistance * params.killDistance

  // Static grid over the points so new nodes only look at points near them.
  const cell = Math.max(params.influenceDistance, 1e-3)
  const grid = new Map<number, number[]>()
  // Numeric cell keys (cells are within ±512 of the origin for any sane tree).
  const cellKey = (cx: number, cy: number, cz: number) => ((cx + 512) * 1024 + (cy + 512)) * 1024 + (cz + 512)
  const key = (x: number, y: number, z: number) =>
    cellKey(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell))
  for (let i = 0; i < np; i++) {
    const k = key(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2])
    const list = grid.get(k)
    if (list) list.push(i)
    else grid.set(k, [i])
  }
  const visit = (n: number) => {
    const cx = Math.floor(px[n] / cell)
    const cy = Math.floor(py[n] / cell)
    const cz = Math.floor(pz[n] / cell)
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        for (let c = -1; c <= 1; c++) {
          const list = grid.get(cellKey(cx + a, cy + b, cz + c))
          if (!list) continue
          // Compact dead points out of the cell as we go; later visits get cheaper as the crown fills.
          const nx = px[n]
          const ny = py[n]
          const nz = pz[n]
          let w = 0
          for (let r = 0; r < list.length; r++) {
            const i = list[r]
            if (!alive[i]) continue
            const dx = pts[i * 3] - nx
            const dy = pts[i * 3 + 1] - ny
            const dz = pts[i * 3 + 2] - nz
            const d2 = dx * dx + dy * dy + dz * dz
            if (d2 < kill2) {
              alive[i] = 0
              continue
            }
            if (d2 < nearestD2[i]) {
              nearestD2[i] = d2
              nearest[i] = n
            }
            list[w++] = i
          }
          list.length = w
        }
      }
    }
  }
  for (let n = 0; n < px.length; n++) if (colonizable[n]) visit(n)

  // Safety net: if sparse custom params left no attraction points within reach of colonizable nodes, also seed stem tips.
  let anyReached = false
  for (let i = 0; i < np; i++) {
    if (alive[i] && nearestD2[i] <= influence2) {
      anyReached = true
      break
    }
  }
  if (!anyReached) {
    for (const tip of stemTips) visit(tip)
  }

  const [tx, ty, tz] = params.tropism
  const pull = new Map<number, [number, number, number]>()
  const branchMinY = !params.leader && params.trunkHeight >= 2.0 ? params.trunkHeight * 0.94 : -Infinity

  for (let iter = 0; iter < params.iterations; iter++) {
    pull.clear()
    for (let i = 0; i < np; i++) {
      if (!alive[i] || nearestD2[i] > influence2) continue
      const n = nearest[i]
      const d = Math.sqrt(nearestD2[i])
      const v = pull.get(n) ?? [0, 0, 0]
      v[0] += (pts[i * 3] - px[n]) / d
      v[1] += (pts[i * 3 + 1] - py[n]) / d
      v[2] += (pts[i * 3 + 2] - pz[n]) / d
      pull.set(n, v)
    }
    if (!pull.size) break
    const first = px.length
    for (const [n, v] of pull) {
      const l = Math.hypot(v[0], v[1], v[2]) || 1
      const [dx, dy, dz] = jitterDir(v[0] / l + tx, v[1] / l + ty, v[2] / l + tz, params.jitter * 0.5)
      // A node pulled the same way twice in a row would stack duplicate children; skip it instead.
      const o = n * 3
      if (dx * lastDir[o] + dy * lastDir[o + 1] + dz * lastDir[o + 2] > 0.9995 && hasChild(parent, n, first)) continue
      const ny = py[n] + dy * seg
      if (ny < branchMinY) continue
      add(px[n] + dx * seg, ny, pz[n] + dz * seg, n, dx, dy, dz, true)
      lastDir[o] = dx
      lastDir[o + 1] = dy
      lastDir[o + 2] = dz
    }
    if (px.length === first) break
    for (let n = first; n < px.length; n++) visit(n)
  }

  // Graceful weeping / pendulous terminal shoots (e.g. silver birch).
  if (pendulous > 0.05) {
    const baseCount = px.length
    const childCount = new Int32Array(baseCount)
    for (let i = 1; i < baseCount; i++) childCount[parent[i]]++
    const weepFloor = params.trunkHeight + Math.max(0.55, seg * 2)
    for (let i = 1; i < baseCount; i++) {
      if (childCount[i] !== 0) continue
      if (py[i] < weepFloor + seg * 1.5) continue
      const rx = px[i] - crownCx
      const rz = pz[i] - crownCz
      const hr = Math.hypot(rx, rz)
      if (hr < params.crownRadius * 0.24) continue
      if (rand() > 0.35 + 0.55 * pendulous) continue
      const droopSteps = 2 + Math.floor(rand() * (1 + Math.round(pendulous * 3.5)))
      const outX = rx / (hr || 1)
      const outZ = rz / (hr || 1)
      let dx = lastDir[i * 3] || outX
      let dy = lastDir[i * 3 + 1] || 0
      let dz = lastDir[i * 3 + 2] || outZ
      let cur = i
      for (let s = 0; s < droopSteps; s++) {
        const w = (s + 1) / droopSteps
        const bend = jitterDir(
          dx * (1 - 0.5 * w) + outX * 0.22,
          dy * (1 - 0.65 * w) - (0.55 + 0.65 * pendulous) * w,
          dz * (1 - 0.5 * w) + outZ * 0.22,
          params.jitter * 0.28
        )
        dx = bend[0]
        dy = bend[1]
        dz = bend[2]
        const stepLen = seg * 0.82
        const ny = py[cur] + dy * stepLen
        if (ny < weepFloor) break
        cur = add(px[cur] + dx * stepLen, ny, pz[cur] + dz * stepLen, cur, dx, dy, dz, false)
      }
    }
  }

  return finish(px, py, pz, parent, params, [
    crownCx + field.leanX * 0.5,
    extent.bottom + extent.height * 0.5,
    crownCz + field.leanZ * 0.5
  ])
}

function hasChild(parent: number[], n: number, before: number) {
  for (let i = before - 1; i > n; i--) if (parent[i] === n) return true
  return false
}

/** Smooths kinks, then computes tip counts, pipe-model radii and distance to tips. */
function finish(
  px: number[],
  py: number[],
  pz: number[],
  parentList: number[],
  params: TreeParams,
  crownCenter: [number, number, number]
): TreeSkeleton {
  const count = px.length
  const parent = Int32Array.from(parentList)
  const children = new Int32Array(count)
  for (let i = 1; i < count; i++) children[parent[i]]++

  // One Laplacian pass on simple chain nodes takes the zig-zag out of segment-length steps.
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    positions[i * 3] = px[i]
    positions[i * 3 + 1] = py[i]
    positions[i * 3 + 2] = pz[i]
  }
  const onlyChild = new Int32Array(count).fill(-1)
  for (let i = 1; i < count; i++) if (children[parent[i]] === 1) onlyChild[parent[i]] = i
  for (let i = 1; i < count; i++) {
    const c = onlyChild[i]
    if (c < 0) continue
    const p = parent[i]
    positions[i * 3] = (px[p] + 2 * px[i] + px[c]) / 4
    positions[i * 3 + 1] = (py[p] + 2 * py[i] + py[c]) / 4
    positions[i * 3 + 2] = (pz[p] + 2 * pz[i] + pz[c]) / 4
  }

  const tips = new Int32Array(count)
  const tipDistance = new Int32Array(count).fill(1 << 30)
  for (let i = count - 1; i >= 0; i--) {
    if (children[i] === 0) {
      tips[i] = 1
      tipDistance[i] = 0
    }
    const p = parent[i]
    if (p >= 0) {
      tips[p] += tips[i]
      tipDistance[p] = Math.min(tipDistance[p], tipDistance[i] + 1)
    }
  }
  const radius = new Float32Array(count)
  const total = Math.max(1, tips[0])
  const inv = 1 / Math.max(0.5, params.radiusExponent)
  for (let i = 0; i < count; i++) radius[i] = Math.max(params.tipRadius, params.baseRadius * (tips[i] / total) ** inv)
  return { count, positions, parent, radius, tipDistance, tips, crownCenter }
}
