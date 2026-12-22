// Six car lookalikes with generic names: proportions and silhouettes of well-known cars, no badges,
// logos or names. Smooth lofted bodies (see body.ts), seeded colours and trims, distinct wheels and
// lamps, and tailpipe vents for the exhaust smoke (none on the electric saloon).
import { FINISH, MeshBuilder, paint, type MeshData, type Paint, type Vec3 } from './mesh.ts'
import {
  AMBER_LENS,
  BODY,
  BRUSHED,
  CHROME,
  CLEAR_GLASS,
  DARK,
  GLASS,
  GRILLE_MESH,
  HEAD_LENS,
  PLASTIC,
  PLATE_WHITE,
  TAIL_LENS,
  TRIM,
  body,
  jitter,
  model,
  pick,
  smoothWheel,
  type Rand,
  type WheelLook
} from './kit.ts'
import {
  archFlares,
  bumperIntake,
  doorHandle,
  doorSeams,
  exhaustTips,
  faceY,
  fogLamps,
  grille,
  headlampPair,
  licensePlate,
  loftBody,
  mirrors,
  onEnd,
  onSide,
  taillampPair,
  wipers,
  type Body
} from './body.ts'
import type { ExhaustVent, ModelPart, PartMount, VehicleModel, VehicleParams } from './models.ts'

/** The lookalike car styles. */
export const LOOKALIKE_STYLES = ['compact', 'retroWagon', 'vintage', 'electricSaloon', 'roadster', 'muscle'] as const
/** A lookalike car style. */
export type LookalikeStyle = (typeof LOOKALIKE_STYLES)[number]

/** Overall size of a reference car, metres (width without mirrors). */
export interface CarDimensions {
  length: number
  width: number
  height: number
  wheelBase: number
}

/**
 * The real cars' published dimensions each lookalike matches (within a few per cent): a city compact
 * with short overhangs, a 2000s retro wagon, a 1910s touring car (top up), a large electric liftback, a
 * front-engined convertible grand tourer (windscreen frame for height) and a full-size muscle sedan.
 */
export const CAR_REFERENCES: Record<LookalikeStyle, CarDimensions> = {
  compact: { length: 3.74, width: 1.71, height: 1.44, wheelBase: 2.52 },
  retroWagon: { length: 4.288, width: 1.705, height: 1.601, wheelBase: 2.616 },
  vintage: { length: 3.416, width: 1.651, height: 1.93, wheelBase: 2.54 },
  electricSaloon: { length: 5.021, width: 1.963, height: 1.431, wheelBase: 2.96 },
  roadster: { length: 4.586, width: 1.938, height: 1.318, wheelBase: 2.67 },
  muscle: { length: 5.04, width: 1.905, height: 1.479, wheelBase: 3.052 }
}

const PALETTES: Record<LookalikeStyle, string[]> = {
  compact: ['#e9ecee', '#1b1b1d', '#7f8a92', '#b9c0c6', '#25384d', '#a8121c', '#2a6fb0', '#3b4048'],
  retroWagon: ['#5a1320', '#1b1b1d', '#c9ccce', '#2a3f66', '#8f1d1d', '#e4dfcf', '#3e5a3a', '#6d6f73'],
  vintage: ['#121212', '#121212', '#121212', '#1d2b22', '#2e1515', '#1a2233'],
  electricSaloon: ['#f2f3f4', '#111214', '#8c939a', '#1e3f7a', '#9e1b22', '#c3c8cc'],
  roadster: ['#b3121c', '#c41a1a', '#f1c40f', '#111214', '#e9ecee', '#2a3a55', '#7d8187'],
  muscle: ['#1b1b1d', '#c41a1a', '#e9ecee', '#5d6168', '#f2a900', '#1f5a2d', '#2a4c9a', '#6c2a8c']
}

/** Wheels: a smooth tyre plus rim mounted at the four corners (left side mirrored, spin reversed). */
function wheels(
  r: number,
  w: number,
  look: WheelLook,
  x: number,
  axles: [front: number, rear: number],
  track: [number, number] = [x, x]
): ModelPart {
  const mounts: PartMount[] = []
  for (const side of [-1, 1])
    for (const [k, z] of axles.entries()) {
      mounts.push({
        position: [side * track[k], r, z],
        rotation: side < 0 ? [0, Math.PI, 0] : undefined,
        spin: { axis: 0, rate: side / r, by: 'distance' },
        steer: k === 0 ? 1 : undefined
      })
    }
  return { name: 'wheel', mesh: smoothWheel(r, w, look), mounts }
}

const tailpipe = (x: number, y: number, z: number, radius = 0.035): ExhaustVent => ({
  position: [x, y, z],
  direction: [0, -0.15, -1],
  kind: 'tailpipe',
  radius
})

/** Lamps in a mirrored pair on the front or rear. */
function lampPair(
  m: MeshBuilder,
  b: Body,
  x: number,
  y: number,
  dir: 1 | -1,
  size: Vec3,
  s: Paint,
  sink = 0.72,
  e = 5
): void {
  for (const side of [-1, 1]) onEnd(m, b, side * x, y, dir, size, s, sink, e)
}

/** Standard everyday car styles (sculpted bodies with seeded trims and proportions). */
export type StandardCarStyle = 'sedan' | 'hatchback' | 'suv' | 'van'

const STANDARD_PALETTE = [
  '#b8282a',
  '#25384d',
  '#e9ecee',
  '#7f8a92',
  '#2a6fb0',
  '#168f78',
  '#e7b416',
  '#6c3c8c',
  '#cf5a12',
  '#1b1b1d',
  '#b9c0c6',
  '#2b8a4b'
]

/** Generates a sculpted everyday car (`sedan`, `hatchback`, `suv`, `van`) with panel gaps, interior and wheels. */
export function standardCar(style: StandardCarStyle, p: VehicleParams, rand: Rand): VehicleModel {
  const k = Number(p.size ?? 1)
  const m = new MeshBuilder()
  const built = STANDARD_BUILDERS[style](m, rand)
  const parts = [
    body(scaleMesh(m.build(), k)),
    ...built.parts.map((pt) => ({
      ...pt,
      mesh: scaleMesh(pt.mesh, k),
      mounts: pt.mounts.map((mt) => ({
        ...mt,
        position: mt.position.map((v) => v * k) as Vec3,
        spin: mt.spin && { ...mt.spin, rate: mt.spin.rate / k }
      }))
    }))
  ]
  const vents = built.vents.map((v) => ({ ...v, position: v.position.map((c) => c * k) as Vec3, radius: v.radius * k }))
  return model('car', style, 'land', parts, {
    wheelBase: built.wheelBase * k,
    palette: STANDARD_PALETTE,
    vents,
    bank: -0.04
  })
}

const STANDARD_BUILDERS: Record<
  StandardCarStyle,
  (m: MeshBuilder, rand: Rand) => { parts: ModelPart[]; vents: ExhaustVent[]; wheelBase: number }
> = {
  /** Midsize 4-door sedan: classic 3-box profile with flat trunk deck, crisp rear glass, ~1.45 m roofline. */
  sedan(m, rand) {
    const L = 4.6 * jitter(rand, 0.015),
      W = 1.82 * jitter(rand, 0.015),
      H = 1.45 * jitter(rand, 0.012)
    const r = 0.325
    const ax: [number, number] = [L / 2 - 0.89, L / 2 - 0.89 - 2.74]
    const sport = rand() < 0.45
    const trim = sport ? PLASTIC : CHROME
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      belt: [
        [0, 0.8],
        [0.025, 0.94],
        [0.06, 0.96],
        [0.21, 0.96],
        [0.48, 0.94],
        [0.71, 0.91],
        [0.88, 0.86],
        [0.96, 0.79],
        [1, 0.66]
      ],
      bottom: [
        [0, 0.34],
        [0.04, 0.21],
        [0.12, 0.155],
        [0.88, 0.155],
        [0.96, 0.2],
        [1, 0.29]
      ],
      plan: [
        [0, 0.86],
        [0.04, 0.97],
        [0.12, 1],
        [0.87, 1],
        [0.95, 0.94],
        [1, 0.8]
      ],
      split: 0.5,
      eTop: 4.4,
      eBot: 5.5,
      tuck: [0.06, 0.11],
      fillet: [0.11, 0.15],
      roof: [
        [0.185, 0.92],
        [0.24, 1.17],
        [0.3, 1.38],
        [0.35, H],
        [0.54, H],
        [0.6, 1.38],
        [0.66, 1.14],
        [0.73, 0.88]
      ],
      roofSpan: [0.305, 0.575],
      pillars: [0.46],
      cPillar: 0.275,
      topW: 0.74,
      eGlass: 3.0,
      pillarPaint: TRIM,
      doorSeams: [0.67, 0.46, 0.25],
      bonnetSpan: [0.745, 0.945],
      bootSpan: [0.04, 0.172],
      sculpt: 1.0
    })
    // Front fascia: flush multi-element headlights, deep mesh/slat grille, sculpted lower intake, fog pockets, plate.
    headlampPair(m, b, W * 0.315, faceY(b, 1, 0.77), [0.33, 0.105, 0.12])
    grille(m, b, faceY(b, 1, 0.66), W * 0.42, 0.18, sport ? 3 : 4, trim, sport ? PLASTIC : CHROME)
    bumperIntake(m, b, faceY(b, 1, 0.25), W * 0.5, 0.11, 2, PLASTIC)
    fogLamps(m, b, W * 0.35, faceY(b, 1, 0.28), [0.18, 0.095, 0.075], trim)
    licensePlate(m, b, faceY(b, 1, 0.41), 1)
    // Rear fascia: ruby taillights, chrome/trim boot bar, sculpted diffuser valence, optional lip spoiler, plate.
    taillampPair(m, b, W * 0.34, faceY(b, -1, 0.78), [0.38, 0.12, 0.11])
    onEnd(m, b, 0, faceY(b, -1, 0.8), -1, [W * 0.48, 0.022, 0.045], trim, 0.62, 6)
    if (sport) onEnd(m, b, 0, faceY(b, -1, 0.98), -1, [W * 0.76, 0.032, 0.07], BODY, 0.5, 5)
    onEnd(m, b, 0, faceY(b, -1, 0.12), -1, [W * 0.74, 0.105, 0.075], PLASTIC, 0.66, 5)
    licensePlate(m, b, faceY(b, -1, 0.55), -1)
    // Flanks: anchored mirrors, pull handles, rocker trim, subtle beltline trim, wipers, exhaust.
    mirrors(m, b, b.z(0.65), 0.99, sport ? PLASTIC : BODY)
    for (const side of [-1, 1]) {
      for (const u of [0.52, 0.32]) doorHandle(m, b, b.z(u), 0.85, side, sport ? PLASTIC : BODY, 0.16)
      onSide(m, b, b.z(0.47), 0.21, side, [0.024, 0.055, L * 0.42], PLASTIC, 0.68, 6)
      if (!sport) onSide(m, b, b.z(0.46), 0.905, side, [0.014, 0.015, L * 0.4], CHROME, 0.65, 6)
    }
    wipers(m, b, 0.73, W * 0.64)
    const ex = sport ? [-0.52, 0.52] : [0.52]
    exhaustTips(m, ex, 0.24, -L / 2 + 0.08)
    const rimStyle = pick(rand, ['spokes', 'split', 'mesh'] as const)
    const rimHex = pick(rand, ['#c4c9d0', '#8d949d', '#40444b'])
    return {
      parts: [
        wheels(
          r,
          0.225,
          { rim: rimStyle, spokes: 5, ratio: 0.7, color: paint(rimHex, 0, 0, FINISH.brushed) },
          W / 2 - 0.14,
          ax
        )
      ],
      vents: ex.map((x) => tailpipe(x, 0.24, -L / 2 - 0.01)),
      wheelBase: ax[0] - ax[1]
    }
  },

  /** Compact 5-door hatchback: short ~4.0 m length, steep rear tailgate, stubby nose, roof spoiler. */
  hatchback(m, rand) {
    const L = 3.92 * jitter(rand, 0.015),
      W = 1.76 * jitter(rand, 0.015),
      H = 1.49 * jitter(rand, 0.012)
    const r = 0.31
    const ax: [number, number] = [L / 2 - 0.73, L / 2 - 0.73 - 2.52]
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      belt: [
        [0, 0.84],
        [0.025, 0.98],
        [0.12, 1.0],
        [0.45, 0.96],
        [0.7, 0.91],
        [0.84, 0.85],
        [0.95, 0.76],
        [1, 0.64]
      ],
      bottom: [
        [0, 0.35],
        [0.04, 0.21],
        [0.12, 0.15],
        [0.88, 0.15],
        [0.95, 0.2],
        [1, 0.29]
      ],
      plan: [
        [0, 0.88],
        [0.05, 0.97],
        [0.13, 1],
        [0.86, 1],
        [0.95, 0.93],
        [1, 0.79]
      ],
      split: 0.5,
      eTop: 3.8,
      eBot: 5.2,
      tuck: [0.055, 0.11],
      fillet: [0.11, 0.15],
      roof: [
        [0.03, 0.96],
        [0.065, 1.24],
        [0.115, 1.44],
        [0.17, H],
        [0.52, H],
        [0.59, 1.41],
        [0.66, 1.15],
        [0.73, 0.89]
      ],
      roofSpan: [0.12, 0.56],
      pillars: [0.43],
      cPillar: 0.13,
      topW: 0.78,
      eGlass: 3.1,
      pillarPaint: TRIM,
      doorSeams: [0.67, 0.43, 0.19],
      bonnetSpan: [0.745, 0.94],
      sculpt: 0.9
    })
    // Roof hatch spoiler lip seated flush with the steep trailing roof edge.
    const spZ = b.z(0.125)
    m.rounded([0, b.roof(spZ) - 0.02, spZ - 0.025], [W * 0.64, 0.04, 0.12], BODY, 4, 14, 5)
    headlampPair(m, b, W * 0.315, faceY(b, 1, 0.76), [0.29, 0.11, 0.12])
    grille(m, b, faceY(b, 1, 0.58), W * 0.42, 0.17, 3, CHROME, PLASTIC)
    bumperIntake(m, b, faceY(b, 1, 0.24), W * 0.5, 0.105, 2, PLASTIC)
    fogLamps(m, b, W * 0.35, faceY(b, 1, 0.27), [0.16, 0.09, 0.075], CHROME)
    licensePlate(m, b, faceY(b, 1, 0.38), 1)
    taillampPair(m, b, W * 0.35, faceY(b, -1, 0.78), [0.28, 0.16, 0.11])
    onEnd(m, b, 0, faceY(b, -1, 0.12), -1, [W * 0.7, 0.11, 0.08], PLASTIC, 0.66, 5)
    licensePlate(m, b, faceY(b, -1, 0.44), -1)
    // Rear hatch wiper.
    m.beam([0, 1.03, b.z(0.035)], [0.21, 1.1, b.z(0.042)], 0.015, DARK)
    mirrors(m, b, b.z(0.65), 1.0, BODY)
    for (const side of [-1, 1]) {
      for (const u of [0.5, 0.27]) doorHandle(m, b, b.z(u), 0.86, side, BODY, 0.15)
      onSide(m, b, b.z(0.43), 0.2, side, [0.022, 0.05, L * 0.44], PLASTIC, 0.68, 6)
    }
    wipers(m, b, 0.73, W * 0.62)
    exhaustTips(m, [-0.46], 0.23, -L / 2 + 0.08, 0.032)
    const rimHex = pick(rand, ['#c4c9d0', '#969da6', '#40444b'])
    return {
      parts: [
        wheels(
          r,
          0.21,
          {
            rim: pick(rand, ['spokes', 'split'] as const),
            spokes: 5,
            ratio: 0.7,
            color: paint(rimHex, 0, 0, FINISH.brushed)
          },
          W / 2 - 0.135,
          ax
        )
      ],
      vents: [tailpipe(-0.46, 0.23, -L / 2 - 0.01, 0.032)],
      wheelBase: ax[0] - ax[1]
    }
  },

  /** Modern midsize SUV: ~1.77 m upright greenhouse, raised ~0.24 m ground clearance, chunky tyres & arch flares. */
  suv(m, rand) {
    const L = 4.68 * jitter(rand, 0.018),
      W = 1.94 * jitter(rand, 0.015),
      H = 1.77 * jitter(rand, 0.012)
    const r = 0.405
    const ax: [number, number] = [L / 2 - 0.9, L / 2 - 0.9 - 2.8]
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      arch: 1.17,
      belt: [
        [0, 1.06],
        [0.025, 1.19],
        [0.15, 1.2],
        [0.55, 1.19],
        [0.71, 1.17],
        [0.88, 1.15],
        [0.96, 1.1],
        [1, 0.98]
      ],
      bottom: [
        [0, 0.46],
        [0.05, 0.32],
        [0.13, 0.245],
        [0.87, 0.245],
        [0.95, 0.31],
        [1, 0.43]
      ],
      plan: [
        [0, 0.91],
        [0.05, 0.98],
        [0.13, 1],
        [0.87, 1],
        [0.95, 0.96],
        [1, 0.87]
      ],
      split: 0.46,
      eTop: 4.8,
      eBot: 5.8,
      tuck: [0.035, 0.08],
      fillet: [0.11, 0.14],
      roof: [
        [0.02, 1.15],
        [0.05, 1.49],
        [0.085, 1.73],
        [0.13, H],
        [0.57, H],
        [0.62, 1.72],
        [0.67, 1.44],
        [0.72, 1.14]
      ],
      roofSpan: [0.085, 0.59],
      pillars: [0.47, 0.25],
      cPillar: 0.08,
      glassW: 0.94,
      topW: 0.86,
      eGlass: 4.2,
      pillarPaint: TRIM,
      doorSeams: [0.67, 0.47, 0.25],
      bonnetSpan: [0.735, 0.945],
      sculpt: 0.95
    })
    // Protective dark wheel-arch flare cladding around all four raised arches.
    archFlares(m, b, ax, r, 1.17, 0.062, 0.028, PLASTIC)
    // Roof rails firmly seated on the flat roof crown (x = 0.29*W well inside tumblehome, deep stanchion roots).
    for (const side of [-1, 1]) {
      const rx = side * W * 0.29
      m.rounded([rx, H + 0.038, b.z(0.35)], [0.038, 0.03, L * 0.4], BRUSHED, 4, 10, 4)
      for (const u of [0.16, 0.35, 0.54]) {
        const rz = b.z(u),
          ry = b.roof(rz)
        m.beam([rx, ry - 0.14, rz], [rx, H + 0.038, rz], 0.034, PLASTIC)
      }
    }
    const spZ = b.z(0.095)
    m.rounded([0, b.roof(spZ) - 0.02, spZ - 0.04], [W * 0.72, 0.055, 0.15], BODY, 4, 14, 5)
    // Front: bold tall upright mesh/slat grille, flush headlamps, sculpted lower intake + brushed skid plate, fog lamps.
    headlampPair(m, b, W * 0.335, faceY(b, 1, 0.8), [0.32, 0.13, 0.12])
    grille(m, b, faceY(b, 1, 0.67), W * 0.45, 0.29, 4, CHROME, CHROME)
    bumperIntake(m, b, faceY(b, 1, 0.25), W * 0.52, 0.13, 2, PLASTIC)
    onEnd(m, b, 0, faceY(b, 1, 0.11), 1, [W * 0.46, 0.085, 0.1], BRUSHED, 0.62, 5)
    fogLamps(m, b, W * 0.355, faceY(b, 1, 0.34), [0.17, 0.105, 0.08], CHROME)
    licensePlate(m, b, faceY(b, 1, 0.41), 1)
    // Rear: upright wraparound taillights, bumper cladding + silver skid valence, rear wiper, plate.
    taillampPair(m, b, W * 0.37, faceY(b, -1, 0.78), [0.3, 0.2, 0.11])
    onEnd(m, b, 0, faceY(b, -1, 0.16), -1, [W * 0.82, 0.17, 0.09], PLASTIC, 0.66, 5)
    onEnd(m, b, 0, faceY(b, -1, 0.08), -1, [W * 0.48, 0.09, 0.1], BRUSHED, 0.6, 5)
    licensePlate(m, b, faceY(b, -1, 0.48), -1)
    m.beam([0, 1.24, b.z(0.025)], [0.24, 1.3, b.z(0.032)], 0.016, DARK)
    // Lower side cladding, chunky mirrors, pull handles, chrome window sill trim, wipers, twin exhausts.
    mirrors(m, b, b.z(0.65), 1.26, BODY, [0.23, 0.16, 0.11])
    for (const side of [-1, 1]) {
      onSide(m, b, b.z(0.46), 0.35, side, [0.04, 0.125, L * 0.44], PLASTIC, 0.64, 6)
      for (const u of [0.52, 0.32]) doorHandle(m, b, b.z(u), 1.07, side, BODY, 0.17)
      onSide(m, b, b.z(0.42), 1.185, side, [0.014, 0.016, L * 0.56], CHROME, 0.65, 6)
    }
    wipers(m, b, 0.72, W * 0.68)
    exhaustTips(m, [-0.54, 0.54], 0.36, -L / 2 + 0.08, 0.042)
    const rimHex = pick(rand, ['#bcc2ca', '#8a919a', '#3d4148'])
    return {
      parts: [
        wheels(
          r,
          0.275,
          {
            rim: pick(rand, ['spokes', 'split'] as const),
            spokes: 6,
            ratio: 0.58,
            color: paint(rimHex, 0, 0, FINISH.brushed)
          },
          W / 2 - 0.17,
          ax
        )
      ],
      vents: [tailpipe(-0.54, 0.36, -L / 2 - 0.01, 0.042), tailpipe(0.54, 0.36, -L / 2 - 0.01, 0.042)],
      wheelBase: ax[0] - ax[1]
    }
  },

  /** Commercial full-size van: short sloping nose, tall high-roof box body, sliding-door tracks, barn doors. */
  van(m, rand) {
    const L = 5.3 * jitter(rand, 0.015),
      W = 2.02 * jitter(rand, 0.012),
      H = 2.34 * jitter(rand, 0.015)
    const r = 0.39
    const ax: [number, number] = [L / 2 - 0.94, L / 2 - 0.94 - 3.36]
    const passenger = rand() < 0.25
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      arch: 1.15,
      belt: [
        [0, 1.26],
        [0.025, 1.36],
        [0.77, 1.36],
        [0.85, 1.32],
        [0.95, 1.18],
        [1, 1.02]
      ],
      bottom: [
        [0, 0.42],
        [0.04, 0.28],
        [0.12, 0.21],
        [0.88, 0.21],
        [0.95, 0.26],
        [1, 0.38]
      ],
      plan: [
        [0, 0.95],
        [0.035, 0.99],
        [0.11, 1],
        [0.87, 1],
        [0.95, 0.96],
        [1, 0.88]
      ],
      split: 0.45,
      eTop: 6.2,
      eBot: 6.5,
      tuck: [0.025, 0.06],
      fillet: [0.08, 0.15],
      roof: [
        [0.012, 1.34],
        [0.025, 2.24],
        [0.06, H],
        [0.66, H],
        [0.71, 2.24],
        [0.79, 1.68],
        [0.84, 1.31]
      ],
      roofSpan: [0.025, 0.68],
      pillars: passenger ? [0.62, 0.42, 0.22] : [0.62],
      cPillar: passenger ? 0.05 : 0.6,
      glassW: 0.96,
      topW: 0.88,
      eGlass: 4.8,
      pillarPaint: BODY,
      seatRows: passenger ? 2 : 1,
      doorSeams: [0.78, 0.61, 0.37],
      bonnetSpan: [0.85, 0.955],
      cargoSeams: passenger ? [] : [0.61, 0.37],
      sculpt: 0.55
    })
    // Subtle roof reinforcement ribs.
    for (const side of [-0.55, -0.2, 0.2, 0.55])
      m.rounded([side, H - 0.005, b.z(0.35)], [0.04, 0.02, L * 0.58], BODY, 4, 8, 4)
    // Front: sculpted textured black commercial bumper with recessed intake & fog pockets, wide mesh grille, headlamps, plate.
    headlampPair(m, b, W * 0.355, faceY(b, 1, 0.72), [0.3, 0.2, 0.12])
    grille(m, b, faceY(b, 1, 0.68), W * 0.45, 0.3, 4, PLASTIC, PLASTIC)
    onEnd(m, b, 0, faceY(b, 1, 0.22), 1, [W * 0.88, 0.26, 0.1], PLASTIC, 0.66, 6)
    bumperIntake(m, b, faceY(b, 1, 0.18), W * 0.44, 0.11, 2, DARK)
    fogLamps(m, b, W * 0.36, faceY(b, 1, 0.25), [0.16, 0.1, 0.075], TRIM)
    licensePlate(m, b, faceY(b, 1, 0.28), 1)
    // Rear: tall vertical corner taillights, black step bumper, barn-door center seam & handles, plate.
    taillampPair(m, b, W * 0.41, 1.28, [0.14, 0.44, 0.1], 0.72, 5)
    onEnd(m, b, 0, faceY(b, -1, 0.14), -1, [W * 0.88, 0.21, 0.1], PLASTIC, 0.64, 6)
    // Rear barn-door vertical center seam and door handle.
    m.beam([0, 0.46, -L / 2 - 0.002], [0, 2.2, -L / 2 - 0.002], 0.009, DARK)
    onEnd(m, b, -0.14, 1.15, -1, [0.04, 0.16, 0.04], PLASTIC, 0.52, 5)
    licensePlate(m, b, 0.88, -1)
    // Commercial wing mirrors, side protection rub-strips (kept cleanly between the wheel arches), and sliding-door tracks.
    mirrors(m, b, b.z(0.76), 1.48, PLASTIC, [0.17, 0.24, 0.1])
    const rubZ = (ax[0] + ax[1]) / 2
    const rubLen = Math.max(1.2, ax[0] - ax[1] - 2 * (r * 1.15 + 0.08))
    for (const side of [-1, 1]) {
      onSide(m, b, rubZ, 0.44, side, [0.036, 0.15, rubLen], PLASTIC, 0.64, 6)
      // Front cab door handle (recessed cup + grip).
      doorHandle(m, b, b.z(0.65), 1.14, side, PLASTIC, 0.17)
      // Sliding-door mid-waist recessed track channel + brushed steel guide rail + roller carriage bracket.
      onSide(m, b, b.z(0.205), 1.32, side, [0.028, 0.048, L * 0.34], DARK, 0.55, 7)
      onSide(m, b, b.z(0.205), 1.32, side, [0.03, 0.015, L * 0.32], BRUSHED, 0.48, 7)
      onSide(m, b, b.z(0.37), 1.32, side, [0.036, 0.055, 0.085], PLASTIC, 0.48, 5)
      // Lower sill track groove spanning the sliding door opening (u = 0.37..0.61, well clear of wheel arches).
      onSide(m, b, b.z(0.49), 0.27, side, [0.024, 0.022, L * 0.23], DARK, 0.56, 6)
      // Vertical sliding-door pull handle right behind the B-pillar seam.
      onSide(m, b, b.z(0.575), 1.12, side, [0.036, 0.17, 0.044], PLASTIC, 0.48, 5)
    }
    wipers(m, b, 0.84, W * 0.72)
    exhaustTips(m, [-0.55], 0.3, -L / 2 + 0.1, 0.042)
    return {
      parts: [
        wheels(
          r,
          0.235,
          {
            rim: 'steel',
            spokes: 6,
            ratio: 0.58,
            color: paint(pick(rand, ['#b0b5bc', '#888d94', '#c4c8ce']), 0, 0, FINISH.brushed)
          },
          W / 2 - 0.145,
          ax
        )
      ],
      vents: [tailpipe(-0.55, 0.3, -L / 2 - 0.01, 0.042)],
      wheelBase: ax[0] - ax[1]
    }
  }
}
/** Generates one lookalike car. `k` scales everything (the `size` parameter). */
export function lookalikeCar(style: LookalikeStyle, p: VehicleParams, rand: Rand): VehicleModel {
  const k = Number(p.size ?? 1)
  const ref = CAR_REFERENCES[style]
  const m = new MeshBuilder()
  let built: { parts: ModelPart[]; vents: ExhaustVent[]; wheelBase: number }
  if (style === 'vintage') built = vintage(m, rand)
  else built = BUILDERS[style](m, rand, ref)
  const parts = [
    body(scaleMesh(m.build(), k)),
    ...built.parts.map((pt) => ({
      ...pt,
      mesh: scaleMesh(pt.mesh, k),
      mounts: pt.mounts.map((mt) => ({
        ...mt,
        position: mt.position.map((v) => v * k) as Vec3,
        spin: mt.spin && { ...mt.spin, rate: mt.spin.rate / k }
      }))
    }))
  ]
  const vents = built.vents.map((v) => ({ ...v, position: v.position.map((c) => c * k) as Vec3, radius: v.radius * k }))
  return model('car', style, 'land', parts, {
    wheelBase: built.wheelBase * k,
    palette: PALETTES[style],
    vents,
    bank: -0.04
  })
}

function scaleMesh(d: MeshData, k: number): MeshData {
  if (k === 1) return d
  const position = d.position.map((v) => v * k)
  return { ...d, position, bounds: d.bounds.map((v) => v * k) as MeshData['bounds'] }
}

type Builder = (
  m: MeshBuilder,
  rand: Rand,
  ref: CarDimensions
) => { parts: ModelPart[]; vents: ExhaustVent[]; wheelBase: number }

// Axle positions from the reference's front overhang.
const axlesOf = (ref: CarDimensions, front: number): [number, number] => [
  ref.length / 2 - front,
  ref.length / 2 - front - ref.wheelBase
]

const BUILDERS: Record<Exclude<LookalikeStyle, 'vintage'>, Builder> = {
  /** City compact: short overhangs with wheels pushed to the corners, stubby nose, upright cabin. */
  compact(m, rand, ref) {
    const { length: L, width: W, height: H } = ref
    const r = 0.305,
      ax = axlesOf(ref, 0.62)
    const trimBlack = rand() < 0.5
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      arch: 1.13,
      belt: [
        [0, 0.83],
        [0.03, 0.94],
        [0.12, 0.96],
        [0.5, 0.94],
        [0.74, 0.91],
        [0.88, 0.86],
        [0.96, 0.78],
        [1, 0.65]
      ],
      bottom: [
        [0, 0.33],
        [0.04, 0.21],
        [0.12, 0.15],
        [0.88, 0.15],
        [0.96, 0.2],
        [1, 0.29]
      ],
      plan: [
        [0, 0.88],
        [0.05, 0.97],
        [0.14, 1],
        [0.86, 1],
        [0.95, 0.94],
        [1, 0.82]
      ],
      split: 0.5,
      eTop: 3.6,
      eBot: 5.0,
      tuck: [0.05, 0.11],
      fillet: [0.11, 0.13],
      roof: [
        [0.04, 0.93],
        [0.08, 1.2],
        [0.135, 1.4],
        [0.2, H],
        [0.57, H],
        [0.64, 1.37],
        [0.7, 1.13],
        [0.76, 0.88]
      ],
      roofSpan: [0.14, 0.61],
      pillars: [0.4],
      cPillar: 0.15,
      topW: 0.8,
      eGlass: 3.1,
      pillarPaint: TRIM,
      roofPaint: trimBlack && rand() < 0.4 ? paint('#151618', 0, 0, FINISH.plain) : BODY,
      doorSeams: [0.71, 0.39],
      bonnetSpan: [0.77, 0.94],
      sculpt: 0.85
    })
    // Front: stubby upright city-car fascia with flush headlamps, deep mesh grille, sculpted lower intake, plate.
    headlampPair(m, b, W * 0.325, faceY(b, 1, 0.77), [0.24, 0.14, 0.12], 0.74, 3.0)
    grille(m, b, faceY(b, 1, 0.56), W * 0.41, 0.16, 2, trimBlack ? PLASTIC : CHROME, PLASTIC)
    bumperIntake(m, b, faceY(b, 1, 0.21), W * 0.52, 0.115, 2, PLASTIC)
    fogLamps(m, b, W * 0.36, faceY(b, 1, 0.26), [0.16, 0.09, 0.075], trimBlack ? PLASTIC : CHROME)
    licensePlate(m, b, faceY(b, 1, 0.36), 1)
    // Rear: upright corner taillights, short rear bumper valence, plate.
    taillampPair(m, b, W * 0.36, faceY(b, -1, 0.72), [0.2, 0.24, 0.11], 0.74, 3.6)
    onEnd(m, b, 0, faceY(b, -1, 0.12), -1, [W * 0.68, 0.11, 0.08], PLASTIC, 0.66, 5)
    licensePlate(m, b, faceY(b, -1, 0.44), -1)
    // Mirrors anchored at A-pillar corner, pull handles, wipers, exhaust.
    mirrors(m, b, b.z(0.69), 0.99, trimBlack ? PLASTIC : BODY, [0.18, 0.12, 0.1])
    doorSeams(m, b, [b.z(0.71), b.z(0.39)])
    for (const side of [-1, 1]) {
      doorHandle(m, b, b.z(0.45), 0.85, side, trimBlack ? PLASTIC : BODY, 0.15)
      onSide(m, b, b.z(0.5), 0.2, side, [0.022, 0.048, L * 0.42], PLASTIC, 0.68, 6)
    }
    wipers(m, b, 0.76, W * 0.62)
    exhaustTips(m, [0.38], 0.23, -L / 2 + 0.08, 0.03)
    const rim = pick(rand, ['#3c4047', '#bcc2ca', '#26282e'])
    return {
      parts: [
        wheels(
          r,
          0.205,
          { rim: 'split', spokes: 5, ratio: 0.68, color: paint(rim, 0, 0, FINISH.brushed) },
          W / 2 - 0.13,
          ax
        )
      ],
      vents: [tailpipe(0.38, 0.23, -L / 2 + 0.1, 0.03)],
      wheelBase: ax[0] - ax[1]
    }
  },

  /** Retro wagon: tall upright glasshouse, separate bulging front wings, an upright chrome grille. */
  retroWagon(m, rand, ref) {
    const { length: L, width: W, height: H } = ref
    const r = 0.316,
      ax = axlesOf(ref, 0.83)
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      belt: [
        [0, 0.86],
        [0.03, 0.97],
        [0.1, 1.01],
        [0.5, 1.0],
        [0.68, 0.98],
        [0.82, 0.95],
        [0.94, 0.89],
        [1, 0.76]
      ],
      bottom: [
        [0, 0.42],
        [0.05, 0.26],
        [0.14, 0.2],
        [0.86, 0.2],
        [0.95, 0.26],
        [1, 0.4]
      ],
      plan: [
        [0, 0.86],
        [0.04, 0.96],
        [0.12, 1],
        [0.6, 1],
        [0.72, 0.86],
        [0.86, 0.76],
        [1, 0.62]
      ],
      split: 0.4,
      eTop: 2.8,
      eBot: 4,
      fillet: [0.2, 0.22],
      tuck: [0.05, 0.2],
      roof: [
        [0.035, 0.98],
        [0.06, 1.3],
        [0.1, 1.5],
        [0.17, 1.585],
        [0.4, H],
        [0.52, 1.58],
        [0.6, 1.36],
        [0.69, 0.98]
      ],
      roofSpan: [0.11, 0.53],
      pillars: [0.34],
      cPillar: 0.13,
      topW: 0.84,
      eGlass: 3,
      pillarPaint: BODY,
      doorSeams: [0.63, 0.34, 0.15],
      bonnetSpan: [0.7, 0.935],
      sculpt: 0.55
    })
    // Front wings: smooth pods over the front wheels sweeping back into the doors; rear haunches.
    for (const side of [-1, 1]) {
      wing(m, side * (W / 2 - 0.2), ax[0], r, 0.21, 0.92, -1.05, 0.68)
      wing(m, side * (W / 2 - 0.19), ax[1], r, 0.2, 0.9, -0.45, 0.45)
    }
    // Deep upright chrome grille between the wings with honeycomb backing & horizontal slats.
    grille(m, b, faceY(b, 1, 0.56), 0.56, 0.42, 5, CHROME, CHROME)
    // Headlights seated cleanly in the rounded front face of each wing pod (chrome bezel + projector + crystal lens).
    for (const side of [-1, 1]) {
      const hx = side * (W / 2 - 0.215)
      const hz = ax[0] + 0.55
      m.group([hx, 0.72, hz], [0.08, side * 0.12, 0], () => {
        m.rounded([0, 0, -0.02], [0.22, 0.175, 0.18], CHROME, 3.0, 32, 12)
        m.rounded([0, 0, 0.025], [0.185, 0.14, 0.11], DARK, 2.8, 28, 10)
        m.rounded([0, 0, 0.045], [0.165, 0.125, 0.08], CHROME, 2.6, 24, 10)
        m.rounded([0, 0, 0.068], [0.08, 0.08, 0.04], DARK, 2.2, 22, 8)
        m.rounded([0, 0, 0.078], [0.19, 0.15, 0.05], HEAD_LENS, 2.8, 32, 12)
      })
    }
    // Smooth wrap-around front bumper anchored into the nose valence and curved into the front wing pods.
    const fBumY = faceY(b, 1, 0.16)
    onEnd(m, b, 0, fBumY, 1, [1.08, 0.155, 0.12], BODY, 0.64, 3.6)
    for (const side of [-1, 1]) {
      m.rounded([side * (W / 2 - 0.28), fBumY, L / 2 - 0.24], [0.46, 0.14, 0.4], BODY, 3.2, 14, 6)
    }
    licensePlate(m, b, fBumY + 0.01, 1, 0.4, 0.1)
    // Rear: upright seated ruby lamps at the corners, wrap-around bumper, plate, exhaust.
    taillampPair(m, b, 0.62, faceY(b, -1, 0.68), [0.18, 0.3, 0.11])
    onEnd(m, b, 0, faceY(b, -1, 0.12), -1, [1.38, 0.16, 0.11], BODY, 0.64, 4)
    licensePlate(m, b, faceY(b, -1, 0.48), -1, 0.4, 0.1)
    mirrors(m, b, b.z(0.625), 1.07, BODY)
    for (const side of [-1, 1]) for (const z of [0.25, -0.55]) doorHandle(m, b, z, 0.9, side, CHROME, 0.16)
    wipers(m, b, 0.69, W * 0.6)
    exhaustTips(m, [-0.5], 0.3, -L / 2 + 0.08, 0.03)
    return {
      parts: [wheels(r, 0.205, { rim: 'spokes', spokes: 5, ratio: 0.64, color: CHROME }, W / 2 - 0.16, ax)],
      vents: [tailpipe(-0.5, 0.3, -L / 2 + 0.1, 0.03)],
      wheelBase: ax[0] - ax[1]
    }
  },

  /** Electric liftback: no grille, smooth low nose, glass roof, flush handles, aero wheel covers. */
  electricSaloon(m, rand, ref) {
    const { length: L, width: W, height: H } = ref
    const r = 0.351,
      ax = axlesOf(ref, 0.95)
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      belt: [
        [0, 0.8],
        [0.025, 0.92],
        [0.08, 0.97],
        [0.2, 0.985],
        [0.45, 0.95],
        [0.66, 0.9],
        [0.8, 0.8],
        [0.93, 0.7],
        [1, 0.58]
      ],
      bottom: [
        [0, 0.38],
        [0.05, 0.24],
        [0.13, 0.16],
        [0.87, 0.16],
        [0.95, 0.2],
        [1, 0.3]
      ],
      plan: [
        [0, 0.84],
        [0.05, 0.96],
        [0.15, 1],
        [0.85, 1],
        [0.95, 0.93],
        [1, 0.74]
      ],
      split: 0.5,
      eTop: 2.9,
      eBot: 4.5,
      fillet: [0.2, 0.26],
      roof: [
        [0.09, 0.97],
        [0.15, 1.1],
        [0.25, 1.3],
        [0.35, 1.415],
        [0.45, H],
        [0.53, 1.39],
        [0.6, 1.18],
        [0.66, 0.9]
      ],
      roofSpan: [0.32, 0.53],
      pillars: [0.46],
      cPillar: 0.21,
      topW: 0.7,
      pillarPaint: TRIM,
      roofPaint: GLASS
    })
    // A smooth nose with no grille, only a slim dark intake low down; slim seated lamps.
    headlampPair(m, b, 0.62, faceY(b, 1, 0.78), [0.3, 0.065, 0.1])
    onEnd(m, b, 0, faceY(b, 1, 0.2), 1, [0.9, 0.06, 0.08], PLASTIC, 0.62)
    licensePlate(m, b, faceY(b, 1, 0.4), 1)
    taillampPair(m, b, 0.6, faceY(b, -1, 0.82), [0.4, 0.075, 0.1])
    onEnd(m, b, 0, faceY(b, -1, 0.96), -1, [1.0, 0.02, 0.05], PLASTIC, 0.55) // lip spoiler shut line
    licensePlate(m, b, faceY(b, -1, 0.52), -1)
    mirrors(m, b, b.z(0.61), 0.98, BODY, [0.2, 0.11, 0.1])
    doorSeams(m, b, [b.z(0.63), b.z(0.46), b.z(0.24)])
    for (const side of [-1, 1])
      for (const z of [0.15, -0.75]) onSide(m, b, z, 0.84, side, [0.012, 0.02, 0.2], CHROME, 0.75)
    wipers(m, b, 0.66, W * 0.64)
    const cover = pick(rand, ['#6b7076', '#2b2d31', '#8c9196'])
    return {
      parts: [wheels(r, 0.245, { rim: 'aero', spokes: 5, ratio: 0.69, color: paint(cover) }, W / 2 - 0.15, ax)],
      vents: [],
      wheelBase: ax[0] - ax[1]
    }
  },

  /** Convertible grand tourer: long bonnet, cockpit set back, open top, haunches, twin round tail lamps. */
  roadster(m, rand, ref) {
    const { length: L, width: W } = ref
    const r = 0.343,
      ax = axlesOf(ref, 0.96)
    const leather = pick(rand, [
      paint('#2a1f1a'),
      paint('#7a4a2a'),
      paint('#b8a080'),
      paint('#1a1a1c'),
      paint('#6b1414')
    ])
    const b = loftBody(m, {
      L,
      W,
      H: 1.28,
      r,
      axles: ax,
      belt: [
        [0, 0.84],
        [0.03, 0.94],
        [0.12, 0.98],
        [0.3, 0.97],
        [0.45, 0.92],
        [0.6, 0.89],
        [0.75, 0.84],
        [0.9, 0.74],
        [0.97, 0.63],
        [1, 0.54]
      ],
      bottom: [
        [0, 0.34],
        [0.05, 0.2],
        [0.14, 0.14],
        [0.86, 0.14],
        [0.95, 0.16],
        [1, 0.25]
      ],
      plan: [
        [0, 0.84],
        [0.05, 0.95],
        [0.16, 1],
        [0.84, 1],
        [0.94, 0.9],
        [1, 0.7]
      ],
      split: 0.5,
      eTop: 2.6,
      eBot: 4.5,
      fillet: [0.18, 0.26],
      cockpit: [0.37, 0.59],
      interior: leather
    })
    // Front wings and rear haunches rising above the bonnet and deck.
    for (const side of [-1, 1]) {
      wing(m, side * (W / 2 - 0.25), ax[0], r, 0.26, 0.86, -0.9, 0.8, 2.4)
      wing(m, side * (W / 2 - 0.25), ax[1], r, 0.27, 0.95, -0.75, 0.75, 2.4)
    }
    // Windscreen: a raked, curved pane in a dark frame.
    windscreen(m, b.z(0.595), 0.9, 1.28, 0.42, W * 0.42)
    // Cockpit: two seats, a dash, a wheel and the tonneau humps behind the seats.
    for (const side of [-1, 1]) {
      const x = side * 0.38
      m.rounded([x, 0.78, b.z(0.43)], [0.5, 0.3, 0.55], leather, 3)
      m.rounded([x, 1.03, b.z(0.4)], [0.48, 0.55, 0.16], leather, 3, 14, 6)
      m.rounded([x, 1.15, b.z(0.33)], [0.36, 0.2, 0.5], BODY, 2.6) // humps
    }
    m.rounded([0, 0.86, b.z(0.575)], [W * 0.78, 0.12, 0.3], DARK, 3)
    m.lathe(
      'z',
      [0.38, 0.95, b.z(0.535)],
      [
        [0.17, -0.02],
        [0.17, 0.02],
        [0.14, 0.02],
        [0.14, -0.02]
      ],
      DARK,
      20
    )
    // Swept slim headlamps, a wide low intake, twin round tail lamps a side, quad tailpipes.
    headlampPair(m, b, 0.6, faceY(b, 1, 0.76), [0.36, 0.085, 0.12])
    onEnd(m, b, 0, faceY(b, 1, 0.25), 1, [1.05, 0.16, 0.1], PLASTIC, 0.6, 4)
    for (const x of [0.48, 0.72]) lampPair(m, b, x, faceY(b, -1, 0.72), -1, [0.13, 0.13, 0.08], TAIL_LENS, 0.5, 2.2)
    onEnd(m, b, 0, faceY(b, -1, 0.12), -1, [1.2, 0.12, 0.1], PLASTIC, 0.6)
    licensePlate(m, b, faceY(b, -1, 0.52), -1)
    mirrors(m, b, b.z(0.585), 0.96, BODY, [0.22, 0.1, 0.12])
    doorSeams(m, b, [b.z(0.6), b.z(0.36)])
    const vents: ExhaustVent[] = []
    for (const x of [-0.62, -0.5, 0.5, 0.62]) {
      m.lathe(
        'z',
        [x, 0.3, -L / 2 + 0.06],
        [
          [0.045, -0.06],
          [0.045, 0.06],
          [0.035, 0.06],
          [0.035, -0.02]
        ],
        CHROME,
        14
      )
      vents.push(tailpipe(x, 0.3, -L / 2 - 0.01, 0.04))
    }
    return {
      parts: [
        wheels(
          r,
          0.255,
          { rim: 'split', spokes: 5, ratio: 0.77, color: paint(pick(rand, ['#b9bdc2', '#2a2b2e', '#8a8f95'])) },
          W / 2 - 0.16,
          ax
        )
      ],
      vents,
      wheelBase: ax[0] - ax[1]
    }
  },

  /** Muscle sedan: long, wide and flat-topped, a full-width grille, a thick C pillar, a full-width tail lamp. */
  muscle(m, rand, ref) {
    const { length: L, width: W, height: H } = ref
    const r = 0.364,
      ax = axlesOf(ref, 0.95)
    const b = loftBody(m, {
      L,
      W,
      H,
      r,
      axles: ax,
      belt: [
        [0, 0.92],
        [0.03, 1.0],
        [0.1, 1.035],
        [0.25, 1.035],
        [0.5, 1.0],
        [0.66, 0.98],
        [0.85, 0.96],
        [0.96, 0.93],
        [1, 0.84]
      ],
      bottom: [
        [0, 0.42],
        [0.05, 0.25],
        [0.13, 0.18],
        [0.87, 0.18],
        [0.95, 0.22],
        [1, 0.34]
      ],
      plan: [
        [0, 0.9],
        [0.04, 0.98],
        [0.14, 1],
        [0.86, 1],
        [0.96, 0.97],
        [1, 0.88]
      ],
      split: 0.48,
      eTop: 4.6,
      eBot: 6,
      fillet: [0.12, 0.13],
      tuck: [0.04, 0.1],
      roof: [
        [0.17, 1.03],
        [0.22, 1.18],
        [0.29, 1.37],
        [0.37, 1.46],
        [0.48, H],
        [0.55, 1.44],
        [0.61, 1.22],
        [0.66, 0.98]
      ],
      roofSpan: [0.33, 0.555],
      pillars: [0.47],
      cPillar: 0.31,
      topW: 0.74,
      eGlass: 3.2,
      pillarPaint: TRIM
    })
    // A full-width black grille with slim seated lamps at its ends and a split bar; a bonnet bulge.
    onEnd(m, b, 0, faceY(b, 1, 0.62), 1, [1.62, 0.26, 0.08], PLASTIC, 0.6, 7)
    onEnd(m, b, 0, faceY(b, 1, 0.62), 1, [0.06, 0.24, 0.1], BODY, 0.55, 7)
    headlampPair(m, b, 0.66, faceY(b, 1, 0.66), [0.3, 0.075, 0.1], 0.48)
    onEnd(m, b, 0, faceY(b, 1, 0.15), 1, [1.3, 0.12, 0.1], PLASTIC, 0.6)
    licensePlate(m, b, faceY(b, 1, 0.34), 1)
    m.rounded([0, b.top(b.z(0.82)) - 0.03, b.z(0.82)], [0.7, 0.1, 1.1], BODY, 3)
    // Full-width tail lamp ring, a ducktail lip, twin tailpipes.
    onEnd(m, b, 0, faceY(b, -1, 0.78), -1, [1.74, 0.1, 0.08], DARK, 0.62, 8)
    onEnd(m, b, 0, faceY(b, -1, 0.78), -1, [1.68, 0.08, 0.08], TAIL_LENS, 0.5, 8)
    onEnd(m, b, 0, faceY(b, -1, 0.98), -1, [1.5, 0.03, 0.06], BODY, 0.5)
    onEnd(m, b, 0, faceY(b, -1, 0.12), -1, [1.3, 0.14, 0.1], PLASTIC, 0.6)
    licensePlate(m, b, faceY(b, -1, 0.48), -1)
    mirrors(m, b, b.z(0.625), 1.08, BODY)
    doorSeams(m, b, [b.z(0.64), b.z(0.47), b.z(0.28)])
    for (const side of [-1, 1]) for (const z of [0.1, -0.95]) onSide(m, b, z, 0.92, side, [0.03, 0.03, 0.17], BODY)
    wipers(m, b, 0.66, W * 0.66)
    const vents: ExhaustVent[] = []
    for (const x of [-0.6, 0.6]) {
      m.lathe(
        'z',
        [x, 0.3, -L / 2 + 0.08],
        [
          [0.055, -0.08],
          [0.055, 0.08],
          [0.045, 0.08],
          [0.045, -0.02]
        ],
        CHROME,
        14
      )
      vents.push(tailpipe(x, 0.3, -L / 2 + 0.01, 0.05))
    }
    return {
      parts: [
        wheels(
          r,
          0.245,
          { rim: 'split', spokes: 5, ratio: 0.7, color: paint(pick(rand, ['#2a2b2e', '#5a5e63', '#b4b8bd'])) },
          W / 2 - 0.15,
          ax
        )
      ],
      vents,
      wheelBase: ax[0] - ax[1]
    }
  }
}

/** A smooth wing (fender) pod over a wheel: sweeps from `back` to `front` metres around the axle. */
function wing(
  m: MeshBuilder,
  x: number,
  zc: number,
  r: number,
  hw: number,
  top: number,
  back: number,
  front: number,
  e = 2.8
): void {
  const R = r * 1.14 + 0.03
  const rows: Vec3[][] = []
  const n = 28
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      z = zc + back + (front - back) * t
    // Asymmetric rounded envelope: smooth full front dome right up to `front`, gentle tapering tail.
    const env = Math.sin(Math.PI * t) ** 0.36
    const d = Math.abs(z - zc)
    const cut = d < R ? r + Math.sqrt(R * R - d * d) : r * 0.88
    const tp = cut + (top - cut) * 0.45 + (top - (cut + (top - cut) * 0.45)) * env
    const lo = Math.min(tp - 0.01, cut)
    const w = Math.max(0.01, hw * env)
    const ring: Vec3[] = []
    for (let j = 0; j < 32; j++) {
      const a = (j / 32) * Math.PI * 2,
        c = Math.cos(a),
        s = Math.sin(a)
      const p = 2 / e
      ring.push([
        x + w * Math.sign(c) * Math.abs(c) ** p,
        lo + (tp - lo) * (0.5 + 0.5 * Math.sign(s) * Math.abs(s) ** p),
        z
      ])
    }
    rows.push(ring)
  }
  m.surface(rows, (i, j) => (Math.sin(((j + 0.5) / 32) * Math.PI * 2) < -0.5 ? PLASTIC : BODY))
}

/** A curved windscreen pane between `y0` (base, at z0) and `y1`, raked back by `rake` metres. */
function windscreen(m: MeshBuilder, z0: number, y0: number, y1: number, rake: number, hw: number): void {
  const rows: Vec3[][] = []
  const n = 10
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      y = y0 + (y1 - y0) * t,
      z = z0 - rake * t,
      w = hw * (1 - 0.12 * t)
    const ring: Vec3[] = []
    for (let j = 0; j < 24; j++) {
      const a = (j / 24) * Math.PI * 2
      const xn = Math.cos(a),
        thick = Math.sin(a) * 0.012
      ring.push([w * xn, y, z + thick - 0.1 * xn * xn]) // edges curve back
    }
    rows.push(ring)
  }
  m.surface(
    rows,
    (i, j) => {
      const xn = Math.abs(Math.cos(((j + 0.5) / 24) * Math.PI * 2))
      return i >= n - 1 || xn > 0.93 ? DARK : GLASS
    },
    true,
    [DARK, DARK]
  )
}

// ---------------------------------------------------------------- vintage

/**
 * A 1910s touring car: ladder frame, upright radiator and flat-sided bonnet, an open tub with two bench
 * seats under a folding fabric top, separate wings over tall wooden-spoked wheels, running boards and
 * bucket lamps.
 */
function vintage(m: MeshBuilder, rand: Rand): { parts: ModelPart[]; vents: ExhaustVent[]; wheelBase: number } {
  const ref = CAR_REFERENCES.vintage
  const L = ref.length,
    W = ref.width
  const r = 0.381,
    ax: [number, number] = [L / 2 - 0.36, L / 2 - 0.36 - ref.wheelBase]
  const brass = rand() < 0.35
  const shell = brass ? paint('#b8893a', 0, 0, FINISH.chrome) : BODY
  const leather = pick(rand, [paint('#1a1714'), paint('#3a2418'), paint('#2a2a2a')])
  const fabric = pick(rand, [paint('#141414', 0, 0, FINISH.rubber), paint('#5b5040', 0, 0, FINISH.rubber)])
  const nickel = paint('#c9c2b0', 0, 0, FINISH.chrome)
  // Ladder frame and axles.
  for (const s of [-1, 1]) m.box([s * 0.42, 0.55, -0.05], [0.07, 0.14, L - 0.3], DARK)
  m.box([0, 0.5, ax[0]], [1.3, 0.08, 0.08], DARK)
  m.box([0, 0.48, ax[1]], [1.3, 0.1, 0.1], DARK)
  m.lathe(
    'z',
    [0, 0.48, ax[1] + 0.9],
    [
      [0.001, -0.9],
      [0.12, -0.7],
      [0.08, 0.2],
      [0.05, 0.9],
      [0.001, 0.9]
    ],
    DARK,
    12
  )
  // Radiator, bonnet, scuttle, starting crank and front license plate.
  const zR = ax[0] + 0.06
  m.rounded([0, 1.0, zR], [0.56, 0.66, 0.14], shell, 6, 20, 10)
  m.box([0, 1.0, zR + 0.062], [0.44, 0.52, 0.035], GRILLE_MESH)
  for (let i = 0; i < 9; i++) m.box([0, 0.77 + i * 0.056, zR + 0.075], [0.42, 0.011, 0.015], TRIM)
  m.lathe(
    'y',
    [0, 1.35, zR],
    [
      [0.045, 0],
      [0.055, 0.04],
      [0.045, 0.065],
      [0.001, 0.07]
    ],
    nickel,
    16
  )
  // Hand-crank starter under the radiator + front license plate.
  m.beam([0, 0.56, zR + 0.02], [0, 0.56, zR + 0.16], 0.024, DARK)
  m.beam([0, 0.56, zR + 0.16], [0.06, 0.44, zR + 0.16], 0.02, DARK)
  m.box([0, 0.62, zR + 0.08], [0.32, 0.1, 0.016], PLATE_WHITE)
  const hoodL = 0.86
  m.rounded([0, 1.0, zR - 0.07 - hoodL / 2], [0.58, 0.54, hoodL], BODY, 5.5, 20, 10)
  for (const s of [-1, 1])
    for (let i = 0; i < 6; i++) m.box([s * 0.292, 0.9, zR - 0.25 - i * 0.1], [0.012, 0.18, 0.025], PLASTIC)
  const zCowl = zR - 0.07 - hoodL
  m.rounded([0, 1.02, zCowl - 0.12], [1.0, 0.62, 0.3], BODY, 4.5, 20, 10)
  // Tub: front and rear seats in one body, open sides above the doors, door shut seams and brass handles.
  const tubF = zCowl - 0.2,
    tubB = ax[1] - 0.3,
    tubW = 1.26
  m.rounded([0, 0.92, (tubF + tubB) / 2], [tubW, 0.6, tubF - tubB], BODY, 6.5, 24, 12)
  m.rounded([0, 1.15, (tubF + tubB) / 2 + 0.05], [tubW - 0.12, 0.16, tubF - tubB - 0.2], DARK, 8, 16, 8) // inside
  for (const s of [-1, 1]) {
    for (const zd of [tubF - 0.15, tubF - 0.72, tubB + 0.55])
      m.beam([s * (tubW / 2 + 0.004), 0.68, zd], [s * (tubW / 2 + 0.004), 1.2, zd], 0.01, DARK)
    for (const zh of [tubF - 0.64, tubB + 0.62])
      m.rounded([s * (tubW / 2 + 0.015), 1.1, zh], [0.03, 0.025, 0.09], nickel, 3, 10, 4)
  }
  for (const zs of [tubF - 0.55, tubB + 0.4]) {
    m.rounded([0, 1.18, zs], [tubW - 0.18, 0.18, 0.5], leather, 3.6, 18, 8)
    m.rounded([0, 1.42, zs - 0.26], [tubW - 0.2, 0.5, 0.14], leather, 3.6, 18, 8)
  }
  m.rounded([0, 1.12, tubB - 0.02], [tubW, 0.66, 0.2], BODY, 5.5, 20, 10) // rounded rear
  // Upright split-pane clear windscreen in a brass/black frame with diagonal cowl support rods.
  const zW = zCowl - 0.2
  const wFrame = brass ? shell : PLASTIC
  m.box([0, 1.56, zW], [0.98, 0.52, 0.01], CLEAR_GLASS)
  for (const s of [-1, 1]) {
    m.box([s * 0.505, 1.54, zW], [0.032, 0.62, 0.032], wFrame)
    m.beam([s * 0.49, 1.76, zW], [s * 0.44, 1.25, zCowl + 0.04], 0.02, wFrame)
  }
  m.box([0, 1.84, zW], [1.04, 0.032, 0.032], wFrame) // top rail
  m.box([0, 1.56, zW], [1.0, 0.024, 0.028], wFrame) // classic horizontal folding split bar
  m.box([0, 1.26, zW], [1.02, 0.034, 0.034], wFrame) // lower frame seated on cowl
  m.beam([-0.24, 1.82, zW + 0.015], [-0.14, 1.59, zW + 0.015], 0.012, DARK) // manual wiper
  m.lathe(
    'y',
    [-0.3, 1.42, zW - 0.32],
    [
      [0.2, -0.015],
      [0.2, 0.015],
      [0.17, 0.015],
      [0.17, -0.015]
    ],
    DARK,
    22
  )
  m.beam([-0.3, 1.42, zW - 0.32], [-0.3, 0.95, zW + 0.05], 0.035, DARK)
  // Folding top: smooth fabric canopy on bows from the screen to behind the rear seat.
  const topF = zW - 0.05,
    topB = tubB - 0.1,
    topY = ref.height
  const rows: Vec3[][] = []
  for (let i = 0; i <= 18; i++) {
    const t = i / 18,
      z = topF + (topB - topF) * t
    const sag = 0.018 * Math.sin(t * Math.PI * 5) ** 2
    const y = topY - sag - ((0.12 * Math.max(0, t - 0.75)) / 0.25) * (t > 0.75 ? 1 : 0)
    const w = 0.62
    const ring: Vec3[] = []
    for (let j = 0; j < 24; j++) {
      const a = (j / 24) * Math.PI * 2,
        c = Math.cos(a),
        s = Math.sin(a)
      ring.push([w * Math.sign(c) * Math.abs(c) ** 0.4, y - 0.11 + 0.11 * Math.sign(s) * Math.abs(s) ** 0.4, z])
    }
    rows.push(ring)
  }
  m.surface(rows, () => fabric, true, [fabric, fabric])
  // Rear canvas curtain with small clear glass window.
  m.box([0, 1.58, topB + 0.06], [1.14, 0.44, 0.025], fabric)
  m.box([0, 1.62, topB + 0.055], [0.46, 0.2, 0.032], CLEAR_GLASS)
  for (const s of [-1, 1]) {
    m.beam([s * 0.6, topY - 0.15, topB + 0.2], [s * 0.6, 1.2, tubB + 0.1], 0.03, PLASTIC)
    m.beam([s * 0.6, topY - 0.12, topF - 0.6], [s * 0.6, 1.2, tubB + 0.25], 0.025, PLASTIC)
    m.beam([s * 0.6, topY - 0.1, topF - 0.08], [s * 0.5, 1.82, zW], 0.02, PLASTIC)
  }
  // Wings and running boards: smooth curved sheets over the wheels joined by flat boards.
  for (const s of [-1, 1]) {
    const x = s * (W / 2 - 0.165)
    fender(m, x, ax[0], r, 0.155, -0.95, 0.3)
    fender(m, x, ax[1], r, 0.155, -0.45, 0.4)
    m.box([x, 0.46, (ax[0] + ax[1]) / 2 + 0.05], [0.26, 0.03, ax[0] - ax[1] - 1.05], PLASTIC)
    m.box([x * 0.9, 0.5, (ax[0] + ax[1]) / 2 + 0.05], [0.04, 0.1, ax[0] - ax[1] - 1.05], DARK)
    // Bucket headlamps on sturdy fork stalks either side of the radiator: reflector dish + clear glass lens.
    const hx = s * 0.42
    m.beam([hx, 0.55, zR + 0.04], [hx, 1.08, zR + 0.04], 0.034, DARK)
    m.beam([s * 0.26, 0.88, zR + 0.02], [hx, 1.02, zR + 0.04], 0.022, DARK)
    const bucket = shell === BODY ? nickel : shell
    m.lathe(
      'z',
      [hx, 1.14, zR + 0.06],
      [
        [0.001, -0.13],
        [0.085, -0.11],
        [0.125, 0.03],
        [0.125, 0.07],
        [0.105, 0.07],
        [0.08, -0.02],
        [0.001, -0.03]
      ],
      (k) => (k >= 4 ? CHROME : bucket),
      32
    )
    m.lathe(
      'z',
      [hx, 1.14, zR + 0.125],
      [
        [0.112, -0.005],
        [0.112, 0.015],
        [0.07, 0.028],
        [0.001, 0.032]
      ],
      HEAD_LENS,
      32
    )
    // Side cowl lanterns with glass lens.
    m.lathe(
      'z',
      [s * 0.53, 1.18, zCowl - 0.1],
      [
        [0.001, -0.08],
        [0.06, -0.06],
        [0.065, 0.04],
        [0.058, 0.055],
        [0.001, 0.06]
      ],
      (k) => (k >= 3 ? AMBER_LENS : nickel),
      16
    )
  }
  // Rear ruby tail lantern and rear license plate.
  m.rounded([0.36, 0.94, tubB - 0.11], [0.09, 0.11, 0.06], DARK, 3, 12, 5)
  m.rounded([0.36, 0.94, tubB - 0.13], [0.07, 0.09, 0.04], TAIL_LENS, 3, 12, 5)
  m.box([0, 0.92, tubB - 0.12], [0.32, 0.1, 0.018], PLATE_WHITE)
  const wood = pick(rand, [paint('#8a6238'), paint('#a77b4c'), paint('#2a1a12')])
  const look: WheelLook = { rim: 'artillery', spokes: 12, ratio: 0.8, color: wood, hub: paint('#16171a') }
  const parts = [wheels(r, 0.09, look, W / 2 - 0.2, ax, [W / 2 - 0.24, W / 2 - 0.2])]
  return {
    parts,
    vents: [{ position: [-0.32, 0.42, -L / 2 + 0.25], direction: [0, -0.1, -1], kind: 'tailpipe', radius: 0.03 }],
    wheelBase: ref.wheelBase
  }
}

/** A thin vintage wing over a wheel, flowing down to the running board at `back`. */
function fender(m: MeshBuilder, x: number, zc: number, r: number, hw: number, back: number, front: number): void {
  const R = r + 0.09
  const rows: Vec3[][] = []
  const n = 28
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      a = Math.PI * (0.05 + 0.95 * t) // around the wheel from the front to the top and back
    let y = r + Math.sin(a) * R,
      z = zc + Math.cos(a) * R * (front / 0.42)
    if (Math.cos(a) < 0) {
      // Behind the wheel the wing flattens into the running board.
      const k = -Math.cos(a)
      z = zc - k * Math.abs(back)
      y = r + Math.sin(a) * R * (1 - k * 0.35) + (0.46 - r) * k * k
    }
    const ring: Vec3[] = []
    for (let j = 0; j < 24; j++) {
      const b = (j / 24) * Math.PI * 2
      ring.push([x + Math.cos(b) * hw, y + Math.sin(b) * 0.012 - 0.05 * Math.cos(b) ** 2, z])
    }
    rows.push(ring)
  }
  m.surface(rows, (i, j) => (Math.sin(((j + 0.5) / 24) * Math.PI * 2) < 0 ? DARK : BODY), true, [BODY, BODY])
}
