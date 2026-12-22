// Farm tractors: big lugged rear tyres and smaller front ones, a cab or an open roll-over frame, an
// exhaust stack ahead of the cab, seeded body colours with neutral rims and trim (no liveries), and optional
// implements: a mounted plough or seeder, or a towed tipping trailer that articulates like a truck
// trailer. Plus wheel footprints as plain data for grass and crop interaction, and field-row routes.
import { Object3D } from 'three/webgpu'
import { FINISH, MeshBuilder, paint, type MeshData, type Paint, type Vec3 } from './mesh.ts'
import {
  AMBER_LENS,
  BODY,
  BRUSHED,
  CHROME,
  CLEAR_GLASS,
  DARK,
  GRILLE_MESH,
  GREY,
  HEAD_LENS,
  INTERIOR,
  PLASTIC,
  SEAT_DARK,
  TAIL_LENS,
  TRIM,
  TYRE,
  body,
  model,
  num,
  pick,
  str,
  wheelInto,
  type Rand
} from './kit.ts'
import { faceY, grille, loftBody, onEnd } from './body.ts'
import type { ExhaustVent, ModelPart, PartMount, VehicleModel, VehicleParams } from './models.ts'
import type { FleetSim, RouteSpec } from './sim.ts'
import type { Fleet } from './fleet.ts'

/**
 * Colour families: body paints with neutral (grey or black) rims and trim. Deliberately no maker's
 * signature scheme: no yellow anywhere, no contrasting rims, no white or contrasting roofs.
 */
export const TRACTOR_FAMILIES: Record<string, { body: string[]; rim: string }> = {
  green: { body: ['#2f5a2a', '#3a6431', '#28502a'], rim: '#3a3c3f' },
  red: { body: ['#a32a1f', '#962419', '#ad3324'], rim: '#2b2c30' },
  blue: { body: ['#244a86', '#2d5596', '#20406f'], rim: '#8d9196' },
  orange: { body: ['#c8641a', '#bd5c1e', '#d06e22'], rim: '#2b2c30' }
}

/** Tractor implements. */
export const TRACTOR_IMPLEMENTS = ['none', 'plough', 'seeder', 'trailer'] as const

/** Sizes of the default (mid-size, about 150 hp) tractor, metres. */
export const TRACTOR_SIZE = {
  rearRadius: 0.98,
  frontRadius: 0.775,
  rearWidth: 0.71,
  frontWidth: 0.6,
  wheelBase: 2.8,
  track: 1.95
}

/** An agricultural tyre along x: a lathed carcass with sculpted chevron lugs, dished rim and planetary hub. */
function lugWheel(r: number, w: number, rim: Paint, lugs: number): MeshData {
  const m = new MeshBuilder()
  wheelInto(m, r - 0.042, w, { rim: 'dish', spokes: 8, ratio: 0.5, color: rim, hub: rim })
  const h = w / 2
  const rr = (r - 0.042) * 0.5
  // Heavy cast planetary reduction hub drum + 8 lug bolts on the outer rim face.
  m.lathe(
    'x',
    [0, 0, 0],
    [
      [rr * 0.34, h * 0.42],
      [rr * 0.32, h * 0.72],
      [rr * 0.24, h * 0.78],
      [0.001, h * 0.79]
    ],
    DARK,
    18
  )
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2
    m.lathe(
      'x',
      [0, Math.cos(a) * rr * 0.44, Math.sin(a) * rr * 0.44],
      [
        [rr * 0.042, h * 0.48],
        [rr * 0.038, h * 0.68],
        [0.001, h * 0.69]
      ],
      TRIM,
      8
    )
  }
  for (let k = 0; k < lugs; k++) {
    const a = (k / lugs) * Math.PI * 2
    for (const side of [-1, 1]) {
      // Stagger left/right chevron lugs by half a pitch like real agricultural R-1 tread, with tapered shoulder block.
      const a0 = a + (side > 0 ? Math.PI / lugs : 0)
      const a1 = a0 + 0.165
      const a2 = a0 + 0.21
      const p0: Vec3 = [side * 0.03, Math.cos(a0) * (r - 0.022), Math.sin(a0) * (r - 0.022)]
      const p1: Vec3 = [side * h * 0.74, Math.cos(a1) * (r - 0.026), Math.sin(a1) * (r - 0.026)]
      const p2: Vec3 = [side * h * 0.96, Math.cos(a2) * (r - 0.048), Math.sin(a2) * (r - 0.048)]
      m.beam(p0, p1, 0.072, TYRE)
      m.beam(p1, p2, 0.056, TYRE)
    }
  }
  return m.build()
}

/** A curved mudguard over a wheel at (x, zc), radius R around the axle at height yc, from angle a0 to a1 (0 = front). */
function mudguard(
  m: MeshBuilder,
  x: number,
  zc: number,
  yc: number,
  R: number,
  width: number,
  a0: number,
  a1: number,
  s: Paint
): void {
  const rows: Vec3[][] = []
  const n = 36
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n
    const ring: Vec3[] = []
    for (let j = 0; j < 24; j++) {
      const b = (j / 24) * Math.PI * 2
      const rr = R + Math.sin(b) * 0.016,
        dx = (Math.cos(b) * width) / 2
      ring.push([
        x + dx,
        yc + Math.sin(a) * (rr - 0.04 * Math.cos(b) ** 2),
        zc + Math.cos(a) * (rr - 0.04 * Math.cos(b) ** 2)
      ])
    }
    rows.push(ring)
  }
  m.surface(rows, () => s, true, [s, s])
}

/** One tractor, or (with `piece: 'trailer'`) the farm trailer it tows. */
export function tractor(p: VehicleParams, rand: Rand): VehicleModel {
  if (str(p, 'piece') === 'trailer') return farmTrailer(p, rand)
  const k = num(p, 'size')
  const S = TRACTOR_SIZE
  let family = str(p, 'family')
  if (!(family in TRACTOR_FAMILIES)) family = pick(rand, Object.keys(TRACTOR_FAMILIES))
  const fam = TRACTOR_FAMILIES[family]
  const rimPaint = paint(fam.rim, 0, 0, FINISH.brushed)
  const rops = str(p, 'cab') === 'rops'
  const implement = str(p, 'implement')
  const m = new MeshBuilder()
  const rR = S.rearRadius,
    rF = S.frontRadius
  const zr = -1.2,
    zf = zr + S.wheelBase
  const W = 2.55
  // Engine and bonnet: a narrow loft from the cab to the grille, over the front axle.
  const hoodL = 2.5,
    hoodC = zf + 1.0 - hoodL / 2
  m.group([0, 0, hoodC], [0, 0, 0], () => {
    const b = loftBody(m, {
      L: hoodL,
      W: 0.98,
      H: 2.0,
      r: rF,
      axles: [],
      belt: [
        [0, 2.0],
        [0.4, 1.98],
        [0.85, 1.88],
        [1, 1.78]
      ],
      bottom: [
        [0, 1.0],
        [0.6, 1.02],
        [1, 1.05]
      ],
      plan: [
        [0, 1],
        [0.8, 0.97],
        [1, 0.9]
      ],
      split: 0.5,
      eTop: 3.4,
      eBot: 6,
      tuck: [0.12, 0.04],
      fillet: [0.02, 0.1],
      doorSeams: [0.18, 0.64],
      bonnetSpan: [0.06, 0.9]
    })
    // Deep recessed radiator grille mesh with outer guard frame & horizontal/vertical slats.
    grille(m, b, faceY(b, 1, 0.44), 0.72, 0.52, 6, TRIM, DARK)
    // Recessed nose work-headlight nacelle: dark housing pod, chrome parabolic reflectors, clear flush glass lenses.
    onEnd(m, b, 0, faceY(b, 1, 0.84), 1, [0.76, 0.15, 0.08], PLASTIC, 0.72, 5)
    for (const s of [-1, 1]) {
      onEnd(m, b, s * 0.25, faceY(b, 1, 0.84), 1, [0.22, 0.11, 0.09], DARK, 0.72, 4.5)
      onEnd(m, b, s * 0.25, faceY(b, 1, 0.84), 1, [0.18, 0.082, 0.085], CHROME, 0.58, 3.6)
      onEnd(m, b, s * 0.25, faceY(b, 1, 0.84), 1, [0.195, 0.092, 0.06], HEAD_LENS, 0.44, 4.5)
    }
    // Side engine cooling louvres framed in dark recessed vents + hood access latch handles.
    for (const s of [-1, 1]) {
      m.rounded([s * 0.482, 1.54, hoodL / 2 - 0.64], [0.024, 0.34, 0.56], GRILLE_MESH, 6, 10, 4)
      for (let i = 0; i < 7; i++) m.box([s * 0.494, 1.54, hoodL / 2 - 0.4 - i * 0.076], [0.012, 0.28, 0.022], TRIM)
      m.rounded([s * 0.488, 1.18, hoodL / 2 - 1.15], [0.026, 0.04, 0.14], PLASTIC, 4, 8, 4)
    }
  })
  // Chassis, engine block under-pan, front axle with steering knuckles & hydraulic cylinder, suitcase weights.
  m.box([0, 0.95, (zr + zf) / 2 + 0.4], [0.75, 0.55, S.wheelBase + 0.2], DARK)
  m.lathe(
    'x',
    [0, rF, zf],
    [
      [0.095, -(S.track - 0.28) / 2],
      [0.095, (S.track - 0.28) / 2]
    ],
    DARK,
    14
  )
  m.lathe(
    'x',
    [0, rF, zf],
    [
      [0.14, -0.22],
      [0.18, -0.14],
      [0.18, 0.14],
      [0.14, 0.22]
    ],
    DARK,
    14
  )
  // Front steering tie-rod and hydraulic steering ram.
  m.beam([-(S.track / 2 - 0.25), rF - 0.06, zf - 0.14], [S.track / 2 - 0.25, rF - 0.06, zf - 0.14], 0.032, TRIM)
  m.beam([-0.3, rF - 0.02, zf + 0.14], [0.3, rF - 0.02, zf + 0.14], 0.036, CHROME)
  // Front cast-iron suitcase ballast weights on steel carrier bracket.
  m.box([0, 0.88, zf + 1.15], [0.98, 0.16, 0.56], DARK)
  for (let i = 0; i < 8; i++)
    m.rounded([0, 0.96 + (i % 2) * 0.015, zf + 1.04 + i * 0.072], [0.9, 0.44, 0.062], paint('#3b3d40'), 7, 14, 5)
  // Front mudguards anchored by support stays to the steering knuckles + rubber rear mud-flaps.
  for (const s of [-1, 1]) {
    mudguard(m, (s * S.track) / 2, zf, rF, rF + 0.1, S.frontWidth + 0.08, 0.35, 1.9, BODY)
    m.beam(
      [s * (S.track / 2 - 0.28), rF + 0.04, zf],
      [s * (S.track / 2 - 0.08), rF + rF * 0.85, zf + 0.05],
      0.045,
      DARK
    )
    m.box([s * (S.track / 2), rF + 0.14, zf - (rF + 0.08)], [S.frontWidth + 0.06, 0.26, 0.022], PLASTIC)
  }
  // Rear mudguards: big smooth arcs over the rear wheels, joined to the cab platform + rubber edge extensions & mud-flaps.
  for (const s of [-1, 1]) {
    mudguard(m, (s * S.track) / 2, zr, rR, rR + 0.12, S.rearWidth + 0.12, 0.3, 2.6, BODY)
    m.beam([s * 0.62, 1.38, zr], [s * (S.track / 2 - 0.1), rR + rR * 0.85, zr], 0.06, DARK)
    m.box([s * (S.track / 2), rR + 0.36, zr - (rR + 0.1)], [S.rearWidth + 0.1, 0.36, 0.026], PLASTIC)
  }
  const deck = 1.45
  m.box([0, deck - 0.05, zr + 0.2], [S.track - S.rearWidth - 0.04, 0.1, 1.88], DARK)
  // Cab: four sloped pillars, door frames, clear glass (FINISH.glass) revealing full operator interior, or ROPS frame.
  const c0 = zr - 0.55,
    c1 = zr + 1.25,
    roof = 3.0
  if (!rops) {
    for (const x of [-0.72, 0.72]) {
      for (const z of [c0, c1]) m.beam([x, deck, z], [x * 0.96, roof - 0.06, z], 0.072, DARK)
      // Top and bottom horizontal window rails + vertical door mullion.
      m.beam([x * 0.96, roof - 0.07, c0], [x * 0.96, roof - 0.07, c1], 0.055, DARK)
      m.beam([x, deck + 0.06, c0], [x, deck + 0.06, c1], 0.055, DARK)
      m.beam([x * 0.98, deck + 0.06, zr + 0.15], [x * 0.97, roof - 0.07, zr + 0.15], 0.04, DARK)
      // Exterior cab door handle.
      m.rounded([x + Math.sign(x) * 0.025, deck + 0.68, zr + 0.12], [0.035, 0.14, 0.045], TRIM, 4, 10, 4)
    }
    m.beam([-0.7, roof - 0.07, c1], [0.7, roof - 0.07, c1], 0.055, DARK)
    m.beam([-0.7, roof - 0.07, c0], [0.7, roof - 0.07, c0], 0.055, DARK)
    m.beam([-0.72, deck + 0.24, c1], [0.72, deck + 0.24, c1], 0.055, DARK)
    m.beam([-0.72, deck + 0.42, c0], [0.72, deck + 0.42, c0], 0.055, DARK)
    // Lower solid cab front/rear kick panels below glass.
    m.box([0, deck + 0.12, c1], [1.4, 0.24, 0.04], DARK)
    m.box([0, deck + 0.21, c0], [1.4, 0.42, 0.04], DARK)
    // Clear glazing panels (`FINISH.glass`) all around the cab so the operator station is clearly visible.
    for (const x of [-0.705, 0.705])
      m.box(
        [x, (deck + 0.08 + roof - 0.08) / 2, (c0 + c1) / 2],
        [0.012, roof - deck - 0.18, c1 - c0 - 0.08],
        CLEAR_GLASS
      )
    m.box([0, (deck + 0.26 + roof - 0.08) / 2, c1], [1.36, roof - deck - 0.36, 0.012], CLEAR_GLASS)
    m.box([0, (deck + 0.44 + roof - 0.08) / 2, c0], [1.36, roof - deck - 0.54, 0.012], CLEAR_GLASS)
    // Front windscreen wiper on the cab glass.
    m.beam([0, deck + 0.28, c1 + 0.02], [0.34, deck + 0.72, c1 + 0.02], 0.018, DARK)
    // Crowned cab roof with dark inner headliner and recessed work-light housings.
    m.rounded([0, roof + 0.045, (c0 + c1) / 2], [1.64, 0.17, c1 - c0 + 0.34], BODY, 4, 32, 12)
    m.box([0, roof - 0.035, (c0 + c1) / 2], [1.36, 0.03, c1 - c0 - 0.08], INTERIOR)
    // Roof work lights (dark pod + chrome reflector + clear glass lens, non-glowing in daytime).
    for (const s of [-1, 1])
      for (const z of [c0 - 0.14, c1 + 0.14]) {
        const dz = z > 0 ? 0.022 : -0.022
        m.rounded([s * 0.5, roof + 0.01, z], [0.19, 0.09, 0.065], DARK, 3.6, 24, 8)
        m.rounded([s * 0.5, roof + 0.01, z + dz], [0.15, 0.065, 0.035], HEAD_LENS, 3.6, 24, 8)
      }
    // Roof rotating amber beacon on black rubber stalk (amber glass dome, non-glowing in daytime).
    m.lathe(
      'y',
      [0.42, roof + 0.12, c1 - 0.15],
      [
        [0.035, 0],
        [0.035, 0.07],
        [0.055, 0.08]
      ],
      PLASTIC,
      14
    )
    m.lathe(
      'y',
      [0.42, roof + 0.2, c1 - 0.15],
      [
        [0.055, 0],
        [0.058, 0.09],
        [0.042, 0.135],
        [0.001, 0.145]
      ],
      AMBER_LENS,
      16
    )
    // Wide tractor wing mirrors on tubular double-strut arms.
    for (const s of [-1, 1]) {
      m.beam([s * 0.72, roof - 0.32, c1 - 0.04], [s * 1.06, roof - 0.36, c1 + 0.2], 0.028, TRIM)
      m.beam([s * 0.72, roof - 0.52, c1 - 0.04], [s * 1.06, roof - 0.52, c1 + 0.2], 0.024, TRIM)
      m.rounded([s * 1.08, roof - 0.44, c1 + 0.22], [0.055, 0.32, 0.19], TRIM, 3.4, 24, 10)
      m.box([s * 1.08, roof - 0.44, c1 + 0.13], [0.04, 0.27, 0.012], CLEAR_GLASS)
    }
    // Interior cab rear-view mirror & cab entry grab handle.
    m.rounded([0, roof - 0.15, c1 - 0.12], [0.22, 0.07, 0.04], DARK, 4, 10, 4)
  } else {
    // Two-post ROPS roll bar with cross-beam and sun-canopy top bar.
    m.beam([-0.7, deck, c0], [-0.7, roof - 0.18, c0], 0.09, DARK)
    m.beam([0.7, deck, c0], [0.7, roof - 0.18, c0], 0.09, DARK)
    m.beam([-0.7, roof - 0.18, c0], [0.7, roof - 0.18, c0], 0.09, DARK)
    for (const s of [-1, 1]) m.beam([s * 0.7, deck + 0.5, c0], [s * 0.7, deck, c0 + 0.38], 0.06, DARK)
    // Amber beacon on ROPS top bar.
    m.lathe(
      'y',
      [0.45, roof - 0.14, c0],
      [
        [0.032, 0],
        [0.05, 0.05]
      ],
      PLASTIC,
      12
    )
    m.lathe(
      'y',
      [0.45, roof - 0.09, c0],
      [
        [0.052, 0],
        [0.054, 0.08],
        [0.038, 0.12],
        [0.001, 0.13]
      ],
      AMBER_LENS,
      14
    )
  }
  // Full operator station inside BOTH cab and ROPS: suspension seat, armrests, headrest, dash, steering wheel, levers.
  m.box([0, deck + 0.01, zr + 0.3], [1.26, 0.025, 1.5], PLASTIC) // rubber floor mat
  // Air-suspension seat pedestal + sculpted seat cushion + contoured backrest + armrests + headrest.
  m.rounded([0, deck + 0.22, zr + 0.08], [0.36, 0.42, 0.38], DARK, 5, 12, 5)
  m.rounded([0, deck + 0.47, zr + 0.12], [0.54, 0.16, 0.5], SEAT_DARK, 3.5, 14, 6)
  m.group([0, deck + 0.8, zr - 0.14], [-0.14, 0, 0], () =>
    m.rounded([0, 0, 0], [0.52, 0.56, 0.14], SEAT_DARK, 3.5, 14, 6)
  )
  m.rounded([0, deck + 1.15, zr - 0.18], [0.28, 0.16, 0.1], SEAT_DARK, 3, 12, 4)
  for (const s of [-1, 1]) m.rounded([s * 0.3, deck + 0.68, zr + 0.08], [0.08, 0.06, 0.36], PLASTIC, 4, 10, 4)
  // Right-side hydraulic/gear control console with 3 control levers + neutral knobs.
  m.rounded([-0.48, deck + 0.44, zr + 0.28], [0.26, 0.42, 0.72], INTERIOR, 5, 12, 5)
  for (let i = 0; i < 3; i++) {
    const lz = zr + 0.08 + i * 0.18
    m.beam([-0.46, deck + 0.62, lz], [-0.42, deck + 0.86, lz + 0.06], 0.022, DARK)
    m.rounded([-0.42, deck + 0.88, lz + 0.06], [0.055, 0.055, 0.055], i === 0 ? GREY : TRIM, 2.4, 10, 5)
  }
  // Front steering console, angled instrument cluster hood, tilted steering column & 3-spoke wheel, pedals.
  m.rounded([0, deck + 0.48, c1 - 0.24], [0.58, 0.66, 0.34], INTERIOR, 5, 14, 6)
  m.rounded([0, deck + 0.82, c1 - 0.22], [0.5, 0.16, 0.26], DARK, 4, 12, 5)
  m.beam([0, deck + 0.68, c1 - 0.22], [0, deck + 0.98, c1 - 0.44], 0.065, DARK)
  m.group([0, deck + 0.99, c1 - 0.45], [0.52, 0, 0], () => {
    m.lathe(
      'z',
      [0, 0, 0],
      [
        [0.2, -0.018],
        [0.2, 0.018],
        [0.168, 0.018],
        [0.168, -0.018]
      ],
      DARK,
      22
    )
    m.rounded([0, 0, 0.01], [0.09, 0.09, 0.05], TRIM, 3, 12, 4)
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2 + Math.PI / 6
      m.beam([0, 0, 0], [Math.cos(a) * 0.17, Math.sin(a) * 0.17, 0], 0.024, DARK)
    }
  })
  for (const px of [-0.18, 0.14, 0.24]) m.box([px, deck + 0.14, c1 - 0.42], [0.08, 0.04, 0.12], TRIM)
  // Smooth exhaust stack at front-right corner of cab: muffler, perforated heat shield, curved soot tip, bracket.
  const sx = 0.56,
    sz = c1 + 0.12
  m.lathe(
    'y',
    [sx, (1.85 + roof + 0.26) / 2, sz],
    [
      [0.048, -(roof + 0.26 - 1.85) / 2],
      [0.048, (roof + 0.26 - 1.85) / 2 - 0.08],
      [0.052, (roof + 0.26 - 1.85) / 2],
      [0.044, (roof + 0.26 - 1.85) / 2 + 0.01]
    ],
    DARK,
    18
  )
  m.lathe(
    'y',
    [sx, 2.25, sz],
    [
      [0.048, -0.34],
      [0.105, -0.26],
      [0.105, 0.26],
      [0.048, 0.34]
    ],
    BRUSHED,
    20
  )
  m.beam([sx, 2.55, sz], [sx + 0.14, 2.55, c1], 0.028, DARK) // A-pillar exhaust bracket
  const vents: ExhaustVent[] = [{ position: [sx, roof + 0.27, sz], direction: [0, 1, 0], kind: 'stack', radius: 0.05 }]
  // Smooth fuel tank with steel mounting straps & filler cap, plus boarding ladder with side rails and grab handle.
  m.lathe(
    'z',
    [-0.58, 0.86, zr + 1.45],
    [
      [0.001, -0.38],
      [0.24, -0.35],
      [0.27, -0.26],
      [0.27, 0.26],
      [0.24, 0.35],
      [0.001, 0.38]
    ],
    BODY,
    24
  )
  for (const dz of [-0.18, 0.18])
    m.lathe(
      'z',
      [-0.58, 0.86, zr + 1.45 + dz],
      [
        [0.278, -0.022],
        [0.278, 0.022]
      ],
      DARK,
      24
    )
  m.lathe(
    'y',
    [-0.58, 1.13, zr + 1.62],
    [
      [0.045, 0],
      [0.048, 0.045],
      [0.001, 0.05]
    ],
    DARK,
    14
  )
  // Boarding ladder steps + twin tubular side rails + cab entry handrail (left/right boarding).
  for (const side of [-1, 1]) {
    if (side === -1) continue // left boarding side (+x in three.js)
    const lx = side * 0.82
    m.beam([lx, 0.56, zr + 0.88], [lx - 0.1, deck, zr + 0.88], 0.032, DARK)
    m.beam([lx, 0.56, zr + 1.14], [lx - 0.1, deck, zr + 1.14], 0.032, DARK)
    for (let i = 0; i < 3; i++) m.box([lx - i * 0.03, 0.62 + i * 0.28, zr + 1.01], [0.22, 0.035, 0.28], TRIM)
    if (!rops) m.beam([side * 0.74, deck + 0.2, zr + 1.18], [side * 0.74, deck + 0.95, zr + 1.18], 0.026, DARK)
  }
  // Detailed rear 3-point hydraulic linkage: rockshaft arms, vertical lift rods, lower draft links, top link, PTO & drawbar.
  m.box([0, 1.18, zr - 0.52], [0.68, 0.22, 0.26], DARK) // rear rockshaft housing
  for (const s of [-1, 1]) {
    m.beam([s * 0.3, 0.7, zr - 0.5], [s * 0.44, 0.56, zr - 1.32], 0.072, DARK) // lower draft arm
    m.beam([s * 0.34, 1.24, zr - 0.56], [s * 0.4, 1.16, zr - 0.96], 0.058, DARK) // upper lift arm
    m.beam([s * 0.4, 1.16, zr - 0.96], [s * 0.4, 0.62, zr - 1.02], 0.044, TRIM) // adjustable vertical lift rod
    m.beam([s * 0.32, 0.7, zr - 0.55], [s * 0.42, 0.58, zr - 1.15], 0.026, TRIM) // stabilizer turnbuckle
  }
  m.beam([0, 1.28, zr - 0.56], [0, 1.14, zr - 1.26], 0.056, DARK) // top link
  m.lathe(
    'z',
    [0, 1.21, zr - 0.91],
    [
      [0.042, -0.14],
      [0.042, 0.14]
    ],
    TRIM,
    12
  )
  m.lathe(
    'z',
    [0, 0.76, zr - 0.66],
    [
      [0.06, -0.1],
      [0.06, 0.12],
      [0.032, 0.12],
      [0.032, 0.22]
    ],
    TRIM,
    14
  ) // PTO guard & shaft
  m.box([0, 0.54, zr - 0.96], [0.12, 0.075, 0.84], DARK) // drawbar
  // Rear fender taillights & turn signals (non-glowing glass lenses).
  for (const s of [-1, 1]) {
    const tx = s * (S.track / 2 - 0.12)
    m.rounded([tx, 1.56, zr - 0.98], [0.18, 0.1, 0.055], DARK, 4, 10, 4)
    m.rounded([tx - s * 0.03, 1.56, zr - 1.005], [0.09, 0.07, 0.03], TAIL_LENS, 4, 10, 4)
    m.rounded([tx + s * 0.045, 1.56, zr - 1.005], [0.05, 0.07, 0.03], AMBER_LENS, 4, 10, 4)
  }
  // Mounted implements ride on the linkage, part of the tractor.
  if (implement === 'plough') plough(m, zr - 1.3, rand)
  else if (implement === 'seeder') seeder(m, zr - 1.3, rimPaint)
  const parts: ModelPart[] = [body(scaleMesh(m.build(), k))]
  const wheelPart = (name: string, r: number, w: number, z: number, steer: boolean): ModelPart => ({
    name,
    mesh: scaleMesh(lugWheel(r, w, rimPaint, Math.round(26 * r)), k),
    mounts: [-1, 1].map(
      (s): PartMount => ({
        position: [((s * S.track) / 2) * k, r * k, z * k],
        rotation: s < 0 ? [0, Math.PI, 0] : undefined,
        spin: { axis: 0, rate: s / (r * k), by: 'distance' },
        steer: steer ? 1 : undefined
      })
    )
  })
  parts.push(wheelPart('wheel', rR, S.rearWidth, zr, false), wheelPart('frontWheel', rF, S.frontWidth, zf, true))
  return model(
    'tractor',
    `${family}-${rops ? 'rops' : 'cab'}${implement !== 'none' ? `-${implement}` : ''}`,
    'land',
    parts,
    {
      wheelBase: S.wheelBase * k,
      vents: vents.map((v) => ({ ...v, position: v.position.map((c) => c * k) as Vec3 })),
      bank: -0.02,
      palette: fam.body,
      hitch: implement === 'trailer' ? { coupling: (zr - 1.3) * k } : undefined
    }
  )
}

function scaleMesh(d: MeshData, k: number): MeshData {
  return k === 1
    ? d
    : { ...d, position: d.position.map((v) => v * k), bounds: d.bounds.map((v) => v * k) as MeshData['bounds'] }
}

/** A smooth curved mouldboard sheet twisting outward to turn the furrow slice. */
function mouldboard(m: MeshBuilder, x: number, z: number): void {
  const rows: Vec3[][] = []
  const nu = 10,
    nv = 8
  for (let i = 0; i <= nu; i++) {
    const u = i / nu // 0 = front share tip, 1 = rear wing tail
    const ring: Vec3[] = []
    for (let j = 0; j < nv * 2; j++) {
      const side = j < nv ? 0 : 1
      const v = side === 0 ? j / (nv - 1) : (nv * 2 - 1 - j) / (nv - 1) // 0 bottom share .. 1 top crest
      // Mouldboard sweeps backward (-z), curves outward (-x) and curls over at top.
      const pz = z - u * 0.72 - v * 0.1
      const px = x - u * 0.38 - (u * u * 0.14 + v * v * 0.18 * (0.3 + 0.7 * u))
      const py = 0.08 + v * 0.44 + Math.sin(u * Math.PI * 0.8) * v * 0.08
      const thick = (side === 0 ? 0.014 : -0.014) * (1 - 0.3 * u)
      ring.push([px + thick, py, pz + thick * 0.5])
    }
    rows.push(ring)
  }
  m.surface(rows, () => BRUSHED, true, [BRUSHED, BRUSHED])
}

/** A heavy 3-furrow mounted mouldboard plough behind the 3-point linkage at z. */
function plough(m: MeshBuilder, z: number, rand: Rand): void {
  const steel = paint(pick(rand, ['#b3261e', '#1f4f9a', '#2f6a34', '#c25216']))
  // 3-point hitch A-frame headstock tower pinned to lower draft arms and top link.
  m.box([0, 0.56, z + 0.02], [0.96, 0.1, 0.1], steel) // lower cross-shaft bar
  m.beam([-0.44, 0.56, z + 0.02], [0, 1.48, z + 0.02], 0.1, steel)
  m.beam([0.44, 0.56, z + 0.02], [0, 1.48, z + 0.02], 0.1, steel)
  m.beam([-0.24, 0.98, z + 0.02], [0.24, 0.98, z + 0.02], 0.08, steel)
  // Turnover housing & hydraulic offset ram.
  m.lathe(
    'z',
    [0, 0.84, z - 0.18],
    [
      [0.12, -0.22],
      [0.12, 0.22]
    ],
    steel,
    16
  )
  m.beam([0.16, 1.24, z - 0.04], [-0.2, 0.88, z - 0.44], 0.075, DARK) // cylinder barrel
  m.beam([-0.14, 0.94, z - 0.38], [-0.36, 0.78, z - 0.62], 0.04, CHROME) // piston rod
  // Heavy angled main spine beam sweeping back and outward toward -x.
  const b0: Vec3 = [0.15, 0.8, z - 0.22]
  const b1: Vec3 = [-1.08, 0.74, z - 2.68]
  m.beam(b0, b1, 0.15, steel)
  m.beam([-0.38, 0.62, z + 0.02], [-0.26, 0.78, z - 0.96], 0.09, steel) // diagonal brace
  // Three full plough bodies: leg shank, curved mouldboard, share blade, landside, disc coulter.
  for (let i = 0; i < 3; i++) {
    const t = (i + 0.32) / 2.9
    const bx = b0[0] + (b1[0] - b0[0]) * t
    const by = b0[1] + (b1[1] - b0[1]) * t
    const bz = b0[2] + (b1[2] - b0[2]) * t
    // Mounting saddle & curved frog leg.
    m.box([bx, by, bz], [0.2, 0.2, 0.22], DARK)
    m.beam([bx, by - 0.04, bz], [bx + 0.04, 0.24, bz - 0.16], 0.085, steel)
    // Landside bar stabilizing against the furrow wall.
    m.box([bx + 0.07, 0.16, bz - 0.42], [0.035, 0.16, 0.62], DARK)
    // Polished curved mouldboard + leading share blade.
    mouldboard(m, bx + 0.06, bz - 0.08)
    m.beam([bx + 0.06, 0.09, bz - 0.08], [bx - 0.34, 0.09, bz - 0.48], 0.045, CHROME)
    // Disc coulter mounted on an arched arm ahead of each plough body.
    const cx = bx + 0.08,
      cz = bz + 0.2
    m.beam([bx, by, bz + 0.12], [cx, 0.34, cz], 0.036, DARK)
    m.lathe(
      'x',
      [cx, 0.28, cz],
      [
        [0.001, -0.012],
        [0.21, -0.012],
        [0.22, 0],
        [0.21, 0.012],
        [0.001, 0.012]
      ],
      BRUSHED,
      20
    )
    m.lathe(
      'x',
      [cx, 0.28, cz],
      [
        [0.05, -0.03],
        [0.05, 0.03]
      ],
      DARK,
      12
    )
  }
  // Rear depth-control gauge wheel with rubber tyre on adjustable support arm.
  const wx = b1[0] - 0.16,
    wz = b1[2] - 0.18
  m.beam(b1, [wx + 0.08, 0.66, wz], 0.07, steel)
  m.beam([wx + 0.08, 0.66, wz], [wx + 0.08, 0.28, wz], 0.055, DARK)
  m.group([wx, 0.26, wz], [0, 0, 0], () =>
    wheelInto(m, 0.24, 0.14, { rim: 'steel', spokes: 5, ratio: 0.52, color: GREY })
  )
}

/** A seed drill: a wide bar with a hopper and disc coulters, behind the linkage at z. */
function seeder(m: MeshBuilder, z: number, s: Paint): void {
  m.box([0, 0.6, z - 0.2], [3.0, 0.12, 0.14], DARK)
  m.rounded([0, 1.15, z - 0.55], [2.8, 0.8, 0.9], s, 6)
  m.box([0, 1.58, z - 0.55], [2.75, 0.04, 0.85], PLASTIC)
  for (let i = 0; i < 16; i++) {
    const x = -1.35 + (i * 2.7) / 15
    m.beam([x, 0.6, z - 0.2], [x, 0.25, z - 0.6], 0.04, DARK)
    m.cylinder('x', [x, 0.2, z - 0.62], 0.2, 0.02, BRUSHED, 12)
  }
}

/** A single-axle agricultural trailer on a V-drawbar (kingpin = the drawbar eye): hay bale flatbed or tipping tub. */
function farmTrailer(p: VehicleParams, rand: Rand): VehicleModel {
  const m = new MeshBuilder()
  const L = 5.2,
    W = 2.26,
    r = 0.58,
    axle = -0.4
  const tub = pick(rand, [paint('#2f6b2a'), paint('#a82820'), paint('#355884'), paint('#5d6166')])
  const load = str(p, 'load')
  const isHay = load === 'hay' || load === 'mixed'
  // Heavy steel chassis rails, crossmembers, rear axle beam, leaf springs, and under-bed hydraulic tipping ram.
  for (const s of [-1, 1]) {
    m.box([s * 0.62, 1.06, -0.05], [0.1, 0.18, L - 0.15], DARK)
    m.box([s * 0.62, 0.78, axle], [0.09, 0.1, 1.0], TRIM) // leaf spring pack
  }
  for (let i = 0; i < 6; i++) m.box([0, 1.15, -L / 2 + 0.3 + i * ((L - 0.6) / 5)], [W - 0.12, 0.08, 0.08], DARK)
  m.lathe(
    'x',
    [0, r, axle],
    [
      [0.085, -1.16],
      [0.085, 1.16]
    ],
    DARK,
    14
  )
  // Hydraulic tipping cylinder beneath the deck.
  m.lathe(
    'y',
    [0, 0.92, 0.65],
    [
      [0.08, -0.24],
      [0.08, 0.22]
    ],
    DARK,
    14
  )
  m.lathe(
    'y',
    [0, 1.12, 0.65],
    [
      [0.048, -0.14],
      [0.048, 0.16]
    ],
    CHROME,
    12
  )
  // Steel bed frame + weathered oak plank floor.
  m.box([0, 1.24, 0], [W, 0.11, L], tub)
  for (let i = 0; i < 9; i++) {
    const px = -W / 2 + 0.16 + i * ((W - 0.32) / 8)
    m.box([px, 1.31, 0], [0.22, 0.035, L - 0.12], i % 2 ? paint('#6d5439') : paint('#5f4931'))
  }
  // Curved mudguards over the trailer wheels.
  for (const s of [-1, 1]) mudguard(m, s * 1.22, axle, r, r + 0.09, 0.48, 0.45, 2.65, DARK)
  if (isHay) {
    // Classic flatbed hay wagon: front & rear tubular bale-retaining ladders, side rub rails, stacked round bales.
    for (const s of [-1, 1]) m.box([s * (W / 2 + 0.02), 1.32, 0], [0.04, 0.08, L + 0.04], tub)
    for (const end of [-L / 2 + 0.04, L / 2 - 0.04]) {
      for (const x of [-W / 2 + 0.12, -0.42, 0.42, W / 2 - 0.12]) m.beam([x, 1.3, end], [x, 2.55, end], 0.055, tub)
      for (const y of [1.65, 2.05, 2.45]) m.beam([-W / 2 + 0.1, y, end], [W / 2 - 0.1, y, end], 0.048, tub)
    }
    // Five large round hay bales (3 bottom + 2 top saddle) with natural straw tones and dark sisal twine bands.
    const hayTones = [paint('#c5a352'), paint('#b89446'), paint('#cfb062'), paint('#be9c4c'), paint('#c9a858')]
    const br = 0.68,
      bw = 1.98
    const bale = (y: number, z: number, tone: Paint) => {
      m.lathe(
        'x',
        [0, y, z],
        [
          [0.001, -bw / 2],
          [br * 0.88, -bw / 2],
          [br, -bw / 2 + 0.08],
          [br * 1.015, 0],
          [br, bw / 2 - 0.08],
          [br * 0.88, bw / 2],
          [0.001, bw / 2]
        ],
        tone,
        24
      )
      for (const tx of [-0.66, -0.22, 0.22, 0.66])
        m.lathe(
          'x',
          [tx, y, z],
          [
            [br * 1.022, -0.015],
            [br * 1.022, 0.015]
          ],
          paint('#4a3c28'),
          24
        )
    }
    for (let i = 0; i < 3; i++) bale(1.32 + br, -L / 2 + 1.05 + i * 1.55, hayTones[i])
    for (let i = 0; i < 2; i++) bale(1.32 + br * 2.66, -L / 2 + 1.82 + i * 1.55, hayTones[3 + i])
  } else {
    // High drop-side steel tipping tub with vertical stiffening ribs and rear tailgate latches.
    for (const s of [-1, 1]) {
      m.box([s * (W / 2 - 0.03), 1.76, 0], [0.06, 0.94, L], tub)
      m.box([s * (W / 2 - 0.02), 2.24, 0], [0.09, 0.06, L + 0.04], tub) // top rail
      for (let i = 0; i < 6; i++)
        m.box([s * (W / 2 + 0.015), 1.76, -L / 2 + 0.1 + i * ((L - 0.2) / 5)], [0.04, 0.94, 0.07], tub)
    }
    m.box([0, 1.76, L / 2 - 0.03], [W, 0.94, 0.06], tub)
    m.box([0, 1.76, -L / 2 + 0.03], [W, 0.94, 0.06], tub)
    for (const x of [-0.65, 0.65]) m.box([x, 1.76, -L / 2 - 0.015], [0.06, 0.92, 0.04], DARK)
    if (load === 'gravel') m.rounded([0, 1.55, 0], [2.05, 0.85, L * 0.88], paint('#8a867e'), 2.4, 20, 8)
  }
  // Heavy A-frame V-drawbar to towing ring, screw-crank jockey leg with footplate, hydraulic hose loop.
  m.beam([-0.55, 1.12, L / 2 - 0.1], [0, 0.64, L / 2 + 1.55], 0.11, DARK)
  m.beam([0.55, 1.12, L / 2 - 0.1], [0, 0.64, L / 2 + 1.55], 0.11, DARK)
  m.lathe(
    'y',
    [0, 0.64, L / 2 + 1.6],
    [
      [0.085, -0.025],
      [0.085, 0.025],
      [0.05, 0.025],
      [0.05, -0.025]
    ],
    TRIM,
    16
  ) // forged drawbar towing eye
  m.box([0, 0.82, L / 2 + 0.25], [0.09, 0.68, 0.09], DARK) // jack leg
  m.box([0, 0.48, L / 2 + 0.25], [0.22, 0.03, 0.22], TRIM) // jack footplate
  // Rear light bar with seated ruby/amber lenses.
  m.box([0, 1.06, -L / 2 - 0.02], [W - 0.14, 0.14, 0.06], DARK)
  for (const s of [-1, 1]) {
    m.rounded([s * 0.88, 1.06, -L / 2 - 0.055], [0.16, 0.08, 0.035], TAIL_LENS, 4, 10, 4)
    m.rounded([s * 1.01, 1.06, -L / 2 - 0.055], [0.07, 0.08, 0.035], AMBER_LENS, 4, 10, 4)
  }
  const wheel = (s: number): PartMount => ({
    position: [s * 1.24, r, axle],
    rotation: s < 0 ? [0, Math.PI, 0] : undefined,
    spin: { axis: 0, rate: s / r, by: 'distance' }
  })
  const wm = new MeshBuilder()
  wheelInto(wm, r, 0.44, { rim: 'steel', spokes: 6, ratio: 0.55, color: paint('#c4c8ce') })
  return model(
    'tractor',
    'trailer',
    'land',
    [body(m.build()), { name: 'wheel', mesh: wm.build(), mounts: [wheel(-1), wheel(1)] }],
    {
      wheelBase: L / 2 + 1.6 - axle,
      palette: ['#ffffff'],
      hitch: { kingpin: L / 2 + 1.6, axle }
    }
  )
}

// ---------------------------------------------------------------- footprints and field routes

/**
 * Where a vehicle's tyres touch the ground: one entry per wheel, fleet-local position at ground
 * level, an influence `radius` (half the tyre's width plus a margin) and a `strength` (heavier
 * vehicles press harder; 1 for a tractor's rear wheels). Plain data, ready for grass or crop
 * interaction (threejs-grass bends blades within `radius` of an interactor's position).
 */
export interface WheelFootprint {
  /** Contact point, fleet-local metres (y on the ground). */
  position: [x: number, y: number, z: number]
  /** Influence radius, metres. */
  radius: number
  /** How hard it presses, 0…1. */
  strength: number
}

/** Wheel parts the footprints come from. */
const WHEEL_PARTS = new Set(['wheel', 'frontWheel', 'dual'])

/**
 * The wheel footprints of vehicle `v` of a fleet simulation this frame (see {@link WheelFootprint}),
 * written into `out` (grown as needed) and returned.
 */
export function wheelFootprints(sim: FleetSim, v: number, out: WheelFootprint[] = []): WheelFootprint[] {
  const model = sim.models[sim.model[v]]
  const p = sim.pose,
    o = v * 8
  const yaw = p[o + 3],
    c = Math.cos(yaw),
    s = Math.sin(yaw)
  const heavy = model.type === 'tractor' || model.type === 'truck' ? 1 : 0.6
  let n = 0
  let maxR = 0
  for (const part of model.parts) if (WHEEL_PARTS.has(part.name)) maxR = Math.max(maxR, part.mesh.bounds[4])
  for (const part of model.parts) {
    if (!WHEEL_PARTS.has(part.name)) continue
    const b = part.mesh.bounds,
      width = b[3] - b[0],
      r = b[4]
    for (const mt of part.mounts) {
      const [x, , z] = mt.position
      const f = (out[n] ??= { position: [0, 0, 0], radius: 0, strength: 0 })
      f.position[0] = p[o] + c * x + s * z
      f.position[1] = p[o + 1]
      f.position[2] = p[o + 2] - s * x + c * z
      f.radius = (width / 2) * 1.15
      f.strength = heavy * Math.min(1, r / Math.max(1e-6, maxR))
      n++
    }
  }
  out.length = n
  return out
}

/** An interactor in the shape threejs-grass expects (`object` whose world position is read every frame, `radius`), plus a `strength`. */
export interface FootprintInteractor {
  object: Object3D
  radius: number
  strength: number
}

/**
 * Grass interactors that follow the wheels of a fleet's vehicles: one `Object3D` per tyre, parented to
 * the fleet so world positions are right wherever the fleet is. Pass `interactors` to
 * threejs-grass (`grass.set({ interactors })`) and call `update()` after `fleet.update()`.
 *
 * @example
 * ```ts
 * const prints = new WheelInteractors(fleet, { types: ['tractor'] })
 * grass.set({ interactors: prints.interactors })
 * // every frame
 * fleet.update(dt); prints.update()
 * ```
 */
export class WheelInteractors {
  /** The interactors (up to `max`). */
  readonly interactors: FootprintInteractor[] = []
  private readonly fleet: Fleet
  private readonly types: Set<string>
  private readonly max: number
  private prints: WheelFootprint[] = []

  constructor(fleet: Fleet, { types = ['tractor'], max = 16 }: { types?: string[]; max?: number } = {}) {
    this.fleet = fleet
    this.types = new Set(types)
    this.max = max
    this.update()
  }

  /** Moves the interactors onto this frame's wheel footprints. */
  update(): this {
    const sim = this.fleet.sim
    let n = 0
    for (let v = 0; v < sim.count && n < this.max; v++) {
      if (!this.types.has(sim.models[sim.model[v]].type)) continue
      wheelFootprints(sim, v, this.prints)
      for (const f of this.prints) {
        if (n >= this.max) break
        let it = this.interactors[n]
        if (!it) {
          it = this.interactors[n] = { object: new Object3D(), radius: 0, strength: 0 }
          it.object.name = 'wheel-footprint'
          this.fleet.object.add(it.object)
        }
        it.object.position.set(f.position[0], f.position[1], f.position[2])
        it.radius = f.radius
        it.strength = f.strength
        n++
      }
    }
    for (let i = n; i < this.interactors.length; i++) this.interactors[i].object.removeFromParent()
    this.interactors.length = n
    return this
  }

  /** Removes the interactor objects. */
  dispose(): void {
    for (const it of this.interactors) it.object.removeFromParent()
    this.interactors.length = 0
  }
}

/**
 * A closed route working a field in rows (boustrophedon): `rows` passes `spacing` metres apart and
 * `length` long, turned round at the headlands, then back along the headland to the start. Centred at
 * `center` (x, y, z), rows along `heading` (radians, 0 = +z).
 */
export function fieldRoute(
  center: [number, number, number],
  rows: number,
  spacing: number,
  length: number,
  heading = 0
): RouteSpec {
  const pts: [number, number, number][] = []
  const n = Math.max(2, Math.round(rows))
  const width = (n - 1) * spacing
  const turn = Math.max(spacing / 2, 4)
  const local: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const x = -width / 2 + i * spacing,
      dir = i % 2 ? -1 : 1
    local.push([x, (-dir * length) / 2], [x, (dir * length) / 2])
    if (i < n - 1)
      for (let k = 1; k < 6; k++) {
        const a = (k / 6) * Math.PI
        local.push([x + spacing / 2 - (Math.cos(a) * spacing) / 2, dir * (length / 2 + Math.sin(a) * turn)])
      }
  }
  // Back along the outside headland to the first row.
  const last = local[local.length - 1]
  const back = (n % 2 ? 1 : -1) * (length / 2 + turn * 2)
  local.push(
    [last[0] + turn, last[1] + Math.sign(back) * turn],
    [width / 2 + turn, back],
    [-width / 2 - turn, back],
    [-width / 2 - turn, -back * 0.98]
  )
  const c = Math.cos(heading),
    s = Math.sin(heading)
  for (const [x, z] of local) pts.push([center[0] + c * x + s * z, center[1], center[2] - s * x + c * z])
  return { kind: 'path', points: pts, closed: true, smooth: 4 }
}
