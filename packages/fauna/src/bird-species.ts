/**
 * Bird species: plain JSON for a low-poly body with flapping wings, colours, flight style, the biomes
 * each lives over and how it flocks. Same placement and boids as fish, with an air band above the
 * ground instead of a water band.
 */
import type { WorldSample } from 'threejs-biomes'
import type { Band } from './boids.ts'
import { loftBody, MeshBuilder, PART, type MeshData } from './fish-geometry.ts'
import type { Habitat } from './placement.ts'

/** Bird body shape; lengths are fractions of the body length (beak to tail tip = 1). */
export interface BirdShape {
  /** Wingspan. */
  span: number
  /** Wing chord at the root. */
  chord: number
  /** Tip chord as a fraction of the root chord. */
  taper: number
  /** How far back the wing tips sit. */
  sweep: number
  /** Where the wing root's leading edge is, from the beak. */
  wingAt: number
  /** Body depth. */
  depth: number
  /** Body width. */
  width: number
  /** Tail length. */
  tail: number
  /** Tail spread (width at the tip). */
  tailWidth: number
}

/** A bird species. All plain JSON. */
export interface BirdSpecies {
  /** Display name. */
  name: string
  /** Body length (beak to tail tip), metres. */
  length: number
  /** ± fraction of length varied per bird. */
  lengthVariation: number
  /** Shape. */
  shape: BirdShape
  /** Colours (`#rrggbb`). */
  colors: {
    /** Back and upper wing. */
    back: string
    /** Belly and under wing. */
    belly: string
    /** Wing tips. */
    tip: string
    /** Share of the span (from the tip) coloured `tip`. */
    tipLength: number
  }
  /** Flight style. */
  flight: {
    /** Cruising speed, m/s. */
    speed: number
    /** Wing beats per second. */
    flapRate: number
    /** Wing beat amplitude, radians. */
    flapAmplitude: number
    /** 0…1 share of time spent gliding. */
    glide: number
    /** Height band above the ground (or water), metres. */
    altitude: [number, number]
    /** Whether it flies over water. */
    overWater: boolean
  }
  /** Biome ids it lives over, with weights (e.g. `{ coast: 1, deepOcean: 0.3 }`). */
  biomes: Record<string, number>
  /** Flocking. */
  flock: {
    /** Birds per flock, [min, max]. */
    size: [number, number]
    /** Distance kept between neighbours, metres. */
    spacing: number
    /** How far (metres) a flock roams from home. */
    roam: number
  }
}

/** Built-in birds: gulls over coasts, crows over forests and fields, swallows over meadows and wetlands, vultures soaring over savanna and desert. */
export const BIRD_SPECIES: Readonly<Record<string, BirdSpecies>> = {
  gull: {
    name: 'Gull',
    length: 0.6,
    lengthVariation: 0.12,
    shape: {
      span: 2.3,
      chord: 0.3,
      taper: 0.45,
      sweep: 0.18,
      wingAt: 0.28,
      depth: 0.16,
      width: 0.15,
      tail: 0.25,
      tailWidth: 0.2
    },
    colors: { back: '#9aa4ae', belly: '#f4f4f2', tip: '#1a1a1a', tipLength: 0.18 },
    flight: { speed: 9, flapRate: 2.6, flapAmplitude: 0.55, glide: 0.5, altitude: [6, 35], overWater: true },
    biomes: { coast: 1, deepOcean: 0.35, wetland: 0.4, mangrove: 0.3 },
    flock: { size: [3, 10], spacing: 4, roam: 120 }
  },
  crow: {
    name: 'Crow',
    length: 0.45,
    lengthVariation: 0.1,
    shape: {
      span: 2.1,
      chord: 0.34,
      taper: 0.7,
      sweep: 0.06,
      wingAt: 0.28,
      depth: 0.18,
      width: 0.16,
      tail: 0.3,
      tailWidth: 0.22
    },
    colors: { back: '#16161c', belly: '#22222a', tip: '#101014', tipLength: 0.1 },
    flight: { speed: 11, flapRate: 3.5, flapAmplitude: 0.6, glide: 0.15, altitude: [8, 40], overWater: false },
    biomes: {
      deciduousForest: 0.8,
      grassland: 0.7,
      taiga: 0.5,
      temperateRainforest: 0.4,
      steppe: 0.3,
      mediterranean: 0.3
    },
    flock: { size: [4, 12], spacing: 3, roam: 120 }
  },
  swallow: {
    name: 'Swallow',
    length: 0.18,
    lengthVariation: 0.1,
    shape: {
      span: 1.9,
      chord: 0.22,
      taper: 0.3,
      sweep: 0.3,
      wingAt: 0.3,
      depth: 0.14,
      width: 0.14,
      tail: 0.35,
      tailWidth: 0.3
    },
    colors: { back: '#1a2a5a', belly: '#e8d8c8', tip: '#101830', tipLength: 0.15 },
    flight: { speed: 12, flapRate: 7, flapAmplitude: 0.7, glide: 0.35, altitude: [2, 20], overWater: true },
    biomes: { grassland: 1, wetland: 1, savanna: 0.4, mediterranean: 0.5, alpineMeadow: 0.4, dryForest: 0.3 },
    flock: { size: [8, 24], spacing: 1.5, roam: 80 }
  },
  vulture: {
    name: 'Vulture',
    length: 0.95,
    lengthVariation: 0.1,
    shape: {
      span: 2.6,
      chord: 0.5,
      taper: 0.8,
      sweep: 0.02,
      wingAt: 0.25,
      depth: 0.2,
      width: 0.2,
      tail: 0.22,
      tailWidth: 0.25
    },
    colors: { back: '#4a3a2a', belly: '#6a5a40', tip: '#1a1410', tipLength: 0.2 },
    flight: { speed: 10, flapRate: 1.4, flapAmplitude: 0.35, glide: 0.9, altitude: [40, 120], overWater: false },
    biomes: { savanna: 1, badlands: 0.6, desert: 0.35, mediterranean: 0.3, dryForest: 0.3 },
    flock: { size: [2, 6], spacing: 10, roam: 200 }
  }
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/**
 * Adds a triangle wound so its face normal points along `(0, targetNy, 0)`. Skips zero-area
 * triangles so degenerate grid corners never poison smooth normals.
 */
function pushWoundTri(b: MeshBuilder, a: number, bi: number, c: number, targetNy: number): void {
  const p = b.position
  const ux = p[bi * 3] - p[a * 3],
    uy = p[bi * 3 + 1] - p[a * 3 + 1],
    uz = p[bi * 3 + 2] - p[a * 3 + 2]
  const vx = p[c * 3] - p[a * 3],
    vy = p[c * 3 + 1] - p[a * 3 + 1],
    vz = p[c * 3 + 2] - p[a * 3 + 2]
  const fx = uy * vz - uz * vy,
    fy = uz * vx - ux * vz,
    fz = ux * vy - uy * vx
  if (Math.hypot(fx, fy, fz) < 1e-12) return
  if (fy * targetNy >= 0) b.tri(a, bi, c)
  else b.tri(a, c, bi)
}

/**
 * Adds a curved, smooth-shaded two-sided grid sheet (separate upper and lower surfaces, each with
 * area-weighted smooth normals) and `(s, h, part, w)` attributes from `vertex(r, c, sheetSide)`.
 */
function buildCurvedSheet(
  b: MeshBuilder,
  rows: number,
  cols: number,
  part: number,
  vertex: (r: number, c: number, sheetSide: 1 | -1) => { x: number; y: number; z: number; s: number; w: number }
): void {
  for (const sheetSide of [1, -1] as const) {
    const v0 = b.position.length / 3
    const i0 = b.index.length
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const q = vertex(r, c, sheetSide)
        b.vertex(q.x, q.y, q.z, clamp01(q.s), sheetSide, part, clamp01(q.w), 0, sheetSide, 0)
      }
    }
    const at = (r: number, c: number) => v0 + r * cols + c
    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c + 1 < cols; c++) {
        pushWoundTri(b, at(r, c), at(r + 1, c), at(r + 1, c + 1), sheetSide)
        pushWoundTri(b, at(r, c), at(r + 1, c + 1), at(r, c + 1), sheetSide)
      }
    }
    b.smoothNormals(v0, b.position.length / 3, i0, b.index.length)
  }
}

/**
 * Builds a bird mesh (beak tip at z = 0.5, tail tip at z = −0.5, wings along x): lofted body
 * with sculpted beak, head dome, tapered neck and deep chest keel; cambered airfoil wings with
 * gull-wing arch; and a feathered tail fan.
 */
export function buildBirdMesh(shape: BirdShape, rings = 16, sides = 12): MeshData {
  const b = new MeshBuilder()
  const bodyLen = Math.max(0.3, 1 - shape.tail)
  const bodyIndexCount = loftBody(
    b,
    (u) => {
      // Beak (0..0.10) -> rounded head dome (~0.175) -> neck saddle (~0.29) -> deep breast & rump taper.
      const beakCone = clamp01(u / 0.1) ** 0.72
      const beakMask = 1 - smooth(0.075, 0.15, u)
      const headDome = 0.68 * Math.exp(-(((u - 0.175) / 0.068) ** 2)) * smooth(0.05, 0.12, u)
      const neckPinch = 1 - 0.38 * Math.exp(-(((u - 0.295) / 0.062) ** 2))
      const bodyU = clamp01((u - 0.21) / 0.82)
      const torso = Math.sin(Math.PI * (0.04 + 0.92 * bodyU)) ** 0.75 * smooth(0.14, 0.32, u)
      const keelBulge = 1 + 0.18 * Math.exp(-(((u - 0.46) / 0.14) ** 2))
      const backArch = 1 + 0.06 * Math.exp(-(((u - 0.52) / 0.18) ** 2))

      const y =
        shape.depth *
        (0.055 * (1 - smooth(0, 0.11, u)) +
          0.195 * Math.exp(-(((u - 0.17) / 0.085) ** 2)) -
          0.035 * Math.exp(-(((u - 0.3) / 0.065) ** 2)) +
          0.03 * smooth(0.7, 1, u))

      const topScale = 0.2 * beakCone * beakMask + (torso * backArch + headDome * 0.95) * neckPinch
      const bottomScale = 0.13 * beakCone * beakMask + (torso * keelBulge + headDome * 0.82) * neckPinch
      const widthScale =
        0.14 * beakCone * beakMask + (torso * (1 - 0.12 * smooth(0.72, 1, u)) + headDome * 0.85) * neckPinch

      return {
        z: 0.5 - u * bodyLen,
        y,
        top: shape.depth * 0.5 * topScale,
        bottom: shape.depth * 0.5 * bottomScale,
        halfWidth: shape.width * 0.5 * widthScale,
        s: u * bodyLen
      }
    },
    Math.max(8, rings),
    Math.max(6, sides),
    2.1
  )

  const half = shape.span * 0.5
  const rootX = shape.width * 0.1
  const z0 = 0.5 - shape.wingAt
  const spanRows = 14
  const chordCols = 7
  for (const side of [1, -1] as const) {
    buildCurvedSheet(b, spanRows, chordCols, PART.wing, (r, cIdx, sheetSide) => {
      const t = r / (spanRows - 1)
      // Cluster chord stations near the curved leading edge while storing linear c in `s`.
      const c = (cIdx / (chordCols - 1)) ** 1.2
      const wristBow = 0.05 * shape.chord * Math.sin(Math.PI * Math.min(1, t / 0.45))
      const sweepBack = shape.sweep * t ** 1.45
      const lead = z0 + wristBow - sweepBack
      const chord =
        shape.chord * (1 - (1 - shape.taper) * t ** 1.1) * (1 + 0.08 * Math.sin(Math.PI * Math.min(1, t / 0.55)))

      const yRoot = 0.08 * shape.depth
      const yArch = 0.036 * half * Math.sin(Math.PI * Math.min(1, t * 0.9)) - 0.01 * half * Math.max(0, t - 0.5)
      const camber = chord * (0.095 - 0.045 * t) * Math.sin(Math.PI * c ** 0.72) * (1 - 0.12 * c)
      const twist = 0.055 * (1 - t) * chord * (0.3 - c)
      // Taper airfoil thickness to zero before the slotted primary tip (t >= 0.70) so alpha cutouts leave no wall gap.
      const armFade = 1 - smooth(0.45, 0.7, t)
      const thick = 0.06 * chord * Math.sin(Math.PI * c) ** 0.65 * (1 - 0.5 * c) * armFade

      return {
        x: side * (rootX + t * (half - rootX)),
        y: yRoot + yArch + camber + twist + (sheetSide > 0 ? 0.68 * thick : -0.32 * thick),
        z: lead - chord * c,
        s: c,
        w: t
      }
    })
  }

  const zt = 0.5 - bodyLen + 0.03
  const tailRows = 4
  const tailCols = 9
  const fork = clamp01((shape.tail - 0.31) / 0.04)
  const yTailBase = 0.03 * shape.depth
  buildCurvedSheet(b, tailRows, tailCols, PART.birdTail, (rIdx, cIdx) => {
    const r = rIdx / (tailRows - 1)
    const v = (cIdx / (tailCols - 1)) * 2 - 1
    const halfW = shape.width * 0.22 * (1 - r) + shape.tailWidth * 0.5 * r ** 0.85
    const roundZ = -0.5 + 0.055 * shape.tail * v * v
    const forkZ = -0.5 + 0.32 * shape.tail * (1 - Math.abs(v)) ** 1.3
    const edgeZ = roundZ * (1 - fork) + forkZ * fork
    return {
      x: v * halfW,
      y: yTailBase + 0.015 * shape.depth * (1 - v * v) * r,
      z: zt + (edgeZ - zt) * r,
      s: (v + 1) * 0.5,
      w: r
    }
  })

  return b.build(bodyIndexCount)
}

/**
 * Bird placement rules: biome weights from the world's biome mix (pass `world.options.biomes` ids),
 * and an air band between the species' altitudes above the ground (or water, if it flies over water).
 */
export function birdHabitat(biomeIds: readonly string[]): Habitat<BirdSpecies> {
  return {
    suitability(sp, sample: WorldSample) {
      if (sample.waterLevel === sample.waterLevel && !sp.flight.overWater) return 0
      let w = 0
      for (let i = 0; i < sample.count; i++) w += sample.weights[i] * (sp.biomes[biomeIds[sample.biomes[i]]] ?? 0)
      return w
    },
    band(sp, sample: WorldSample, out: Band) {
      const wet = sample.waterLevel === sample.waterLevel
      if (wet && !sp.flight.overWater) return false
      const ground = wet ? Math.max(sample.elevation, sample.waterLevel) : sample.elevation
      out.floor = ground + sp.flight.altitude[0]
      out.top = ground + sp.flight.altitude[1]
      return true
    },
    minThickness: (sp) => Math.min(4, (sp.flight.altitude[1] - sp.flight.altitude[0]) * 0.5),
    groupSize: (sp) => sp.flock.size,
    roam: (sp) => sp.flock.roam
  }
}
