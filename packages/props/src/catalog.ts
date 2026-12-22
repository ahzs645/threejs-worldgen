import { hash4, mulberry32, seedOf } from 'threejs-biomes'
import type { ShapeId } from './geometry.ts'

/** Every prop kind. */
export type PropKind =
  | 'mailbox-us'
  | 'mailbox-eu'
  | 'power-pole'
  | 'pylon'
  | 'street-light'
  | 'fence'
  | 'sign'
  | 'bench'
  | 'bin'
  | 'hydrant'
  | 'traffic-light'
  | 'bus-stop'
  | 'hay-bale'
  | 'well'
  | 'storm-drain'
  | 'manhole'
  | 'street-name-sign'
  | 'speed-limit-sign'
  | 'curbside-bin'
  | 'hedge-block'
  | 'garden-bed'

/** Materials parts are drawn with (one shared TSL material each, tinted per instance). */
export type PropMaterialId =
  | 'paint'
  | 'steel'
  | 'wood'
  | 'concrete'
  | 'stone'
  | 'adobe'
  | 'hay'
  | 'glass'
  | 'lamp'
  | 'plastic'
  | 'cable'
  | 'foliage'
  | 'soil'

/** Every material id. */
export const PROP_MATERIALS: readonly PropMaterialId[] = [
  'paint',
  'steel',
  'wood',
  'concrete',
  'stone',
  'adobe',
  'hay',
  'glass',
  'lamp',
  'plastic',
  'cable',
  'foliage',
  'soil'
]

/** Lamp glow kinds (`Part.glow[0]`): street lamp (night only), then traffic red, amber, green. */
export const GLOW = { none: 0, street: 1, red: 2, amber: 3, green: 4 } as const

/** One prop instance. Plain JSON. Local axes: +y up, +z front (towards the road), fences run along x. */
export interface PropPlacement {
  /** What it is. */
  kind: PropKind
  /** Position (frame-local), metres. */
  x: number
  /** Ground height (local y), metres. */
  y: number
  /** Position (frame-local), metres. */
  z: number
  /** Rotation about up, radians (0: front faces +z). */
  yaw: number
  /** Per-instance seed: size, colour and detail variety. */
  seed: number
  /** One of the kind's {@link PROP_KINDS} variants (default: the first). */
  variant?: string
  /** Segment length, metres (fences, hedge blocks, garden beds; default 2.5). */
  length?: number
  /** Power line id: poles and pylons with the same id are strung together, in placement order. */
  line?: number
}

/** Catalogue entry of a kind. */
export interface PropKindInfo {
  /** Display name. */
  name: string
  /** Variants (styles); the first is the default. */
  variants: readonly string[]
  /** How far it leans when damaged, 0 (never) … 1 (fully). */
  lean: number
  /** Search tags. */
  tags: readonly string[]
}

/** The catalogue: names, variants, lean and tags of every kind. */
export const PROP_KINDS: Readonly<Record<PropKind, PropKindInfo>> = {
  'mailbox-us': {
    name: 'Mailbox (US)',
    variants: ['post', 'pedestal'],
    lean: 1,
    tags: ['mail', 'letterbox', 'rural', 'house', 'american']
  },
  'mailbox-eu': {
    name: 'Mailbox (EU)',
    variants: ['post', 'pillar'],
    lean: 0.7,
    tags: ['mail', 'letterbox', 'post box', 'european', 'british']
  },
  'power-pole': {
    name: 'Power pole',
    variants: ['wood', 'concrete', 'transformer'],
    lean: 1,
    tags: ['utility pole', 'electricity', 'telegraph', 'wire', 'cable', 'transformer']
  },
  pylon: {
    name: 'Transmission pylon',
    variants: ['lattice'],
    lean: 0.15,
    tags: ['tower', 'electricity', 'high voltage', 'power line', 'cable']
  },
  'street-light': {
    name: 'Street light',
    variants: ['cobra', 'post'],
    lean: 1,
    tags: ['lamp', 'lamppost', 'night', 'lighting', 'urban']
  },
  fence: {
    name: 'Fence',
    variants: ['picket', 'rail', 'adobe', 'stone'],
    lean: 0.5,
    tags: ['wall', 'boundary', 'farm', 'garden', 'wooden', 'adobe', 'stone wall']
  },
  sign: {
    name: 'Road sign',
    variants: ['stop', 'yield', 'speed', 'warning', 'name'],
    lean: 1,
    tags: ['traffic sign', 'street sign', 'stop sign']
  },
  bench: { name: 'Bench', variants: ['wood', 'concrete'], lean: 0, tags: ['seat', 'park', 'street furniture'] },
  bin: {
    name: 'Bin',
    variants: ['metal', 'wheelie'],
    lean: 0,
    tags: ['trash', 'litter', 'garbage', 'rubbish', 'street furniture']
  },
  hydrant: {
    name: 'Fire hydrant',
    variants: ['us', 'pillar'],
    lean: 0.2,
    tags: ['fire', 'water', 'urban', 'sidewalk']
  },
  'traffic-light': {
    name: 'Traffic light',
    variants: ['post', 'mast'],
    lean: 0.6,
    tags: ['signal', 'stoplight', 'junction', 'intersection']
  },
  'bus-stop': {
    name: 'Bus stop',
    variants: ['shelter', 'pole'],
    lean: 0.1,
    tags: ['shelter', 'transit', 'street furniture']
  },
  'hay-bale': {
    name: 'Hay bale',
    variants: ['round', 'square'],
    lean: 0,
    tags: ['farm', 'straw', 'field', 'rural', 'agriculture']
  },
  well: { name: 'Well', variants: ['stone', 'adobe'], lean: 0, tags: ['water', 'farm', 'village', 'rural'] },
  'storm-drain': {
    name: 'Storm drain',
    variants: ['curb', 'grate'],
    lean: 0,
    tags: ['drain', 'catch basin', 'gutter', 'grate', 'curb', 'road', 'street clutter']
  },
  manhole: {
    name: 'Manhole cover',
    variants: ['iron', 'utility'],
    lean: 0,
    tags: ['manhole', 'sewer', 'cover', 'vault', 'road', 'street clutter']
  },
  'street-name-sign': {
    name: 'Street-name sign',
    variants: ['cross', 'single'],
    lean: 0.9,
    tags: ['street sign', 'sign', 'intersection', 'name', 'street clutter']
  },
  'speed-limit-sign': {
    name: 'Speed-limit sign',
    variants: ['25', '35', '45', '55'],
    lean: 0.9,
    tags: ['speed sign', 'traffic sign', 'sign', 'regulatory', 'street clutter']
  },
  'curbside-bin': {
    name: 'Curbside wheeled bin',
    variants: ['trash', 'recycling', 'compost'],
    lean: 0.15,
    tags: ['wheelie bin', 'trash', 'recycling', 'garbage', 'curbside', 'street clutter']
  },
  'hedge-block': {
    name: 'Hedge block',
    variants: ['trimmed', 'natural'],
    lean: 0.1,
    tags: ['hedge', 'shrub', 'boundary', 'yard', 'suburban', 'street clutter']
  },
  'garden-bed': {
    name: 'Garden bed',
    variants: ['timber', 'stone', 'brick'],
    lean: 0,
    tags: ['garden', 'planter', 'flowerbed', 'yard', 'suburban', 'street clutter']
  }
}

/** Every kind. */
export const PROP_KIND_IDS = Object.keys(PROP_KINDS) as PropKind[]

/** One primitive of a prop: a unit shape scaled, rotated and moved in the prop's local frame (pivot at the shape's base). */
export interface Part {
  /** Unit shape. */
  shape: ShapeId
  /** Material. */
  material: PropMaterialId
  /** Base position. */
  p: [number, number, number]
  /** Rotation quaternion (x, y, z, w). */
  q: [number, number, number, number]
  /** Size (width, height, depth). */
  s: [number, number, number]
  /** Tint, sRGB 0…1. */
  color: [number, number, number]
  /** Lamp glow: kind ({@link GLOW}) and phase 0…1. */
  glow?: [number, number]
}

/** A built prop: parts plus wire attachment points (power poles and pylons). */
export interface PropModel {
  /** Primitives. */
  parts: Part[]
  /** Local points cables hang from, in a fixed order (the same index on the next pole is strung to). */
  attach: [number, number, number][]
}

type V3 = [number, number, number]
type Q = [number, number, number, number]

function hex(c: string): V3 {
  const n = parseInt(c.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

/** Gently shifts an sRGB colour by a brightness multiplier and warmth offset, clamped to [0, 1]. */
function shade(c: V3 | string, mul: number, warm = 0): V3 {
  const [r, g, b] = typeof c === 'string' ? hex(c) : c
  return [
    Math.min(1, Math.max(0, r * mul + warm)),
    Math.min(1, Math.max(0, g * mul + warm * 0.4)),
    Math.min(1, Math.max(0, b * mul - warm * 0.6))
  ]
}

/** Quaternion of Euler angles in three.js 'XYZ' order. */
export function quatFromEuler(x: number, y: number, z: number): Q {
  const c1 = Math.cos(x / 2),
    c2 = Math.cos(y / 2),
    c3 = Math.cos(z / 2)
  const s1 = Math.sin(x / 2),
    s2 = Math.sin(y / 2),
    s3 = Math.sin(z / 2)
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3
  ]
}

/** Rotates v by unit quaternion q. */
export function rotate(q: Q, v: V3): V3 {
  const [x, y, z, w] = q
  const ix = w * v[0] + y * v[2] - z * v[1],
    iy = w * v[1] + z * v[0] - x * v[2],
    iz = w * v[2] + x * v[1] - y * v[0],
    iw = -x * v[0] - y * v[1] - z * v[2]
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x
  ]
}

/** Quaternion turning +y onto unit vector d. */
export function quatFromUp(dx: number, dy: number, dz: number): Q {
  if (dy < -0.999999) return [1, 0, 0, 0]
  // q = (up × d, 1 + up·d), normalised.
  const x = dz,
    y = 0,
    z = -dx,
    w = 1 + dy
  const l = Math.hypot(x, y, z, w)
  return [x / l, y / l, z / l, w / l]
}

class Kit {
  parts: Part[] = []
  attach: V3[] = []
  /** A part with its base at `p`, rotated by Euler angles. */
  add(
    shape: ShapeId,
    material: PropMaterialId,
    color: V3 | string,
    p: V3,
    s: V3,
    rx = 0,
    ry = 0,
    rz = 0,
    glow?: [number, number]
  ): this {
    this.parts.push({
      shape,
      material,
      p,
      q: quatFromEuler(rx, ry, rz),
      s,
      color: typeof color === 'string' ? hex(color) : color,
      glow
    })
    return this
  }
  /** A part centred at `c` (rotation about its centre). */
  centred(
    shape: ShapeId,
    material: PropMaterialId,
    color: V3 | string,
    c: V3,
    s: V3,
    rx = 0,
    ry = 0,
    rz = 0,
    glow?: [number, number]
  ): this {
    const q = quatFromEuler(rx, ry, rz)
    const o = rotate(q, [0, s[1] / 2, 0])
    this.parts.push({
      shape,
      material,
      p: [c[0] - o[0], c[1] - o[1], c[2] - o[2]],
      q,
      s,
      color: typeof color === 'string' ? hex(color) : color,
      glow
    })
    return this
  }
  /** A beam of `shape` from a to b, `w` thick. */
  beam(shape: ShapeId, material: PropMaterialId, color: V3 | string, a: V3, b: V3, w: number, d = w): this {
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2]
    const l = Math.hypot(dx, dy, dz) || 1e-6
    this.parts.push({
      shape,
      material,
      p: a,
      q: quatFromUp(dx / l, dy / l, dz / l),
      s: [w, l, d],
      color: typeof color === 'string' ? hex(color) : color
    })
    return this
  }
  /** A cylinder lying along x, centred at c. */
  lying(
    material: PropMaterialId,
    color: V3 | string,
    c: V3,
    length: number,
    diameter: number,
    shape: ShapeId = 'cylinder'
  ): this {
    return this.centred(shape, material, color, c, [diameter, length, diameter], 0, 0, Math.PI / 2)
  }
}

const pick = <T>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length) % a.length]
const jit = (r: () => number, v: number, amount = 0.1) => v * (1 + (r() * 2 - 1) * amount)

const WOOD = ['#6e5339', '#7a5d42', '#5e4733', '#7f6246']
const GREY_WOOD = ['#736a5d', '#807668', '#665e53', '#7c7163']
const DARK_PAINT = ['#24282d', '#1e362c', '#353a40', '#182430', '#2b2926']
const STEEL = ['#878d93', '#7a8086', '#91979c']
const SIGN_WHITE = '#e4e2dc'
const SIGN_BLACK = '#1a1c1e'
const FOLIAGE_GREENS = ['#2d4521', '#354f26', '#263c1c', '#3c562a', '#304923', '#425c2f']

// ---- Bold Highway-Gothic-inspired geometric stroke glyphs (each box is [x0, y0, x1, y1] in [0..1]×[0..1]) ----
const T = 0.21
type Stroke = readonly [number, number, number, number]
const GLYPHS: Readonly<Record<string, readonly Stroke[]>> = {
  A: [
    [0, 0, T, 0.85],
    [1 - T, 0, 1, 0.85],
    [0.08, 1 - T, 0.92, 1],
    [T, 0.38, 1 - T, 0.38 + T]
  ],
  B: [
    [0, 0, T, 1],
    [T, 1 - T, 0.88, 1],
    [T, 0.5 - T / 2, 0.9, 0.5 + T / 2],
    [T, 0, 0.9, T],
    [1 - T, 0.54, 1, 0.92],
    [1 - T, 0.08, 1, 0.46]
  ],
  C: [
    [0, 0.08, T, 0.92],
    [0.08, 1 - T, 0.96, 1],
    [0.08, 0, 0.96, T]
  ],
  D: [
    [0, 0, T, 1],
    [T, 1 - T, 0.84, 1],
    [T, 0, 0.84, T],
    [1 - T, 0.1, 1, 0.9]
  ],
  E: [
    [0, 0, T, 1],
    [T, 1 - T, 1, 1],
    [T, 0.5 - T / 2, 0.85, 0.5 + T / 2],
    [T, 0, 1, T]
  ],
  F: [
    [0, 0, T, 1],
    [T, 1 - T, 1, 1],
    [T, 0.5 - T / 2, 0.84, 0.5 + T / 2]
  ],
  G: [
    [0, 0.08, T, 0.92],
    [0.08, 1 - T, 0.96, 1],
    [0.08, 0, 0.96, T],
    [1 - T, 0.08, 1, 0.52],
    [0.5, 0.42, 1, 0.42 + T * 0.85]
  ],
  H: [
    [0, 0, T, 1],
    [1 - T, 0, 1, 1],
    [T, 0.5 - T / 2, 1 - T, 0.5 + T / 2]
  ],
  I: [
    [0.5 - T / 2, 0, 0.5 + T / 2, 1],
    [0.15, 1 - T * 0.75, 0.85, 1],
    [0.15, 0, 0.85, T * 0.75]
  ],
  K: [
    [0, 0, T, 1],
    [T, 0.45, 0.6, 0.65],
    [0.55, 0.62, 1, 1],
    [0.55, 0, 1, 0.45]
  ],
  L: [
    [0, 0, T, 1],
    [T, 0, 1, T]
  ],
  M: [
    [0, 0, T, 1],
    [1 - T, 0, 1, 1],
    [T, 0.55, 0.5, 0.86],
    [0.5, 0.55, 1 - T, 0.86],
    [0.5 - T * 0.45, 0.35, 0.5 + T * 0.45, 0.72]
  ],
  N: [
    [0, 0, T, 1],
    [1 - T, 0, 1, 1],
    [T, 0.55, 0.55, 0.86],
    [0.45, 0.14, 1 - T, 0.58]
  ],
  O: [
    [0.08, 1 - T, 0.92, 1],
    [0.08, 0, 0.92, T],
    [0, 0.08, T, 0.92],
    [1 - T, 0.08, 1, 0.92]
  ],
  P: [
    [0, 0, T, 1],
    [T, 1 - T, 0.9, 1],
    [T, 0.45, 0.9, 0.45 + T],
    [1 - T, 0.52, 1, 0.92]
  ],
  R: [
    [0, 0, T, 1],
    [T, 1 - T, 0.9, 1],
    [T, 0.46, 0.9, 0.46 + T],
    [1 - T, 0.52, 1, 0.92],
    [0.58, 0, 0.86, 0.48],
    [0.74, 0, 1, 0.24]
  ],
  S: [
    [0.08, 1 - T, 0.92, 1],
    [0, 0.48, T, 0.92],
    [0.08, 0.5 - T / 2, 0.92, 0.5 + T / 2],
    [1 - T, 0.08, 1, 0.52],
    [0.08, 0, 0.92, T],
    [1 - T, 0.78, 1, 0.92],
    [0, 0.08, T, 0.22]
  ],
  T: [
    [0, 1 - T, 1, 1],
    [0.5 - T / 2, 0, 0.5 + T / 2, 1 - T]
  ],
  U: [
    [0, 0.08, T, 1],
    [1 - T, 0.08, 1, 1],
    [0.08, 0, 0.92, T]
  ],
  V: [
    [0, 0.35, T, 1],
    [1 - T, 0.35, 1, 1],
    [0.14, 0.14, 0.46, 0.42],
    [0.54, 0.14, 0.86, 0.42],
    [0.34, 0, 0.66, 0.2]
  ],
  W: [
    [0, 0.1, T, 1],
    [1 - T, 0.1, 1, 1],
    [0.5 - T * 0.45, 0.18, 0.5 + T * 0.45, 0.62],
    [0.14, 0, 0.48, T],
    [0.52, 0, 0.86, T]
  ],
  Y: [
    [0, 0.55, T, 1],
    [1 - T, 0.55, 1, 1],
    [0.14, 0.42, 0.86, 0.62],
    [0.5 - T / 2, 0, 0.5 + T / 2, 0.5]
  ],
  '0': [
    [0.08, 1 - T, 0.92, 1],
    [0.08, 0, 0.92, T],
    [0, 0.08, T, 0.92],
    [1 - T, 0.08, 1, 0.92]
  ],
  '1': [
    [0.5 - T / 2, 0, 0.5 + T / 2, 1],
    [0.18, 0.74, 0.5, 0.94],
    [0.16, 0, 0.84, T * 0.8]
  ],
  '2': [
    [0.06, 1 - T, 0.94, 1],
    [1 - T, 0.5, 1, 0.92],
    [0.06, 0.46, 0.94, 0.46 + T],
    [0, 0, T, 0.54],
    [0, 0, 1, T]
  ],
  '3': [
    [0.06, 1 - T, 0.94, 1],
    [0.18, 0.5 - T / 2, 0.94, 0.5 + T / 2],
    [0.06, 0, 0.94, T],
    [1 - T, 0.08, 1, 0.92]
  ],
  '4': [
    [0, 0.42, T, 1],
    [0, 0.36, 1, 0.36 + T],
    [0.64, 0, 0.64 + T, 1]
  ],
  '5': [
    [0, 1 - T, 1, 1],
    [0, 0.48, T, 1],
    [0, 0.48, 0.92, 0.48 + T],
    [1 - T, 0.08, 1, 0.56],
    [0.06, 0, 0.92, T]
  ],
  '6': [
    [0.08, 1 - T, 0.94, 1],
    [0, 0.08, T, 0.92],
    [T, 0.46, 0.92, 0.46 + T],
    [1 - T, 0.08, 1, 0.54],
    [0.08, 0, 0.92, T]
  ],
  '7': [
    [0, 1 - T, 1, 1],
    [1 - T, 0.52, 1, 1],
    [0.44, 0, 0.44 + T, 0.62],
    [0.54, 0.48, 0.94, 0.7]
  ],
  '8': [
    [0.08, 1 - T, 0.92, 1],
    [0.08, 0.5 - T / 2, 0.92, 0.5 + T / 2],
    [0.08, 0, 0.92, T],
    [0, 0.08, T, 0.92],
    [1 - T, 0.08, 1, 0.92]
  ],
  '9': [
    [0.08, 1 - T, 0.92, 1],
    [0, 0.46, T, 0.92],
    [0.08, 0.44, 0.92, 0.44 + T],
    [1 - T, 0.08, 1, 0.92],
    [0.08, 0, 0.92, T]
  ]
}

/**
 * Adds crisp raised geometric lettering centred on a local plane at `(cx, cy, cz)`, rotated by `yaw`
 * around `(cx, cy, cz)`. Reads left-to-right when viewed from local `+z`.
 */
function addSignText(
  k: Kit,
  text: string,
  center: V3,
  charH: number,
  charW: number,
  gap: number,
  depth: number,
  color: V3 | string,
  yaw = 0
) {
  const s = Math.sin(yaw),
    c = Math.cos(yaw)
  const chars = [...text.toUpperCase()]
  const widths = chars.map((ch) => (ch === ' ' ? charW * 0.55 : ch === 'I' || ch === '1' ? charW * 0.62 : charW))
  const total = widths.reduce((a, b) => a + b, 0) + Math.max(0, chars.length - 1) * gap
  let cursor = -total / 2
  for (let idx = 0; idx < chars.length; idx++) {
    const ch = chars[idx]
    const w = widths[idx]
    const strokes = GLYPHS[ch]
    if (strokes) {
      for (const [x0, y0, x1, y1] of strokes) {
        const lx = cursor + (x0 + x1) * 0.5 * w
        const ly = ((y0 + y1) * 0.5 - 0.5) * charH
        const sw = Math.max(0.004, (x1 - x0) * w)
        const sh = Math.max(0.004, (y1 - y0) * charH)
        k.centred(
          'box',
          'paint',
          color,
          [center[0] + lx * c, center[1] + ly, center[2] - lx * s],
          [sw, sh, depth],
          0,
          yaw
        )
      }
    }
    cursor += w + gap
  }
}

/** Shared perforated galvanized steel U-channel sign post with footing collar and hex mounting bolts. */
function addUChannelPost(k: Kit, r: () => number, height: number, boltYs: readonly number[], frontZ = 0.022) {
  const steel = pick(r, STEEL)
  // Concrete footing collar at ground level.
  k.add('cylinder', 'concrete', '#9a9790', [0, 0, 0], [0.15, 0.045, 0.15])
  // Galvanized steel U-channel shaft.
  k.add('u-channel', 'steel', steel, [0, 0, 0], [0.078, height, 0.044])
  // Perforated channel punch-hole marks along the recessed front web.
  for (let y = 0.35; y < height - 0.25; y += 0.16)
    k.centred('box', 'steel', '#32363a', [0, y, -0.009], [0.014, 0.018, 0.006])
  // Hex mounting bolts + washers on front and nuts behind the web.
  for (const by of boltYs) {
    k.centred('cylinder', 'steel', '#adb3b8', [0, by, frontZ + 0.002], [0.024, 0.004, 0.024], Math.PI / 2)
    k.centred('cylinder6', 'steel', '#9ea4aa', [0, by, frontZ + 0.007], [0.018, 0.009, 0.018], Math.PI / 2)
    k.centred('cylinder6', 'steel', '#6a7076', [0, by, -0.026], [0.018, 0.01, 0.018], Math.PI / 2)
  }
}

/** Shared MUTCD R2-1 Speed Limit sign builder (used by both `speed-limit-sign` and `sign/speed`). */
function buildSpeedLimitSign(k: Kit, r: () => number, speedLabel: string) {
  const h = jit(r, 2.15, 0.03)
  const cy = h + 0.2
  // Mounting bolts sit cleanly in the top/bottom white margins above SPEED and below the speed numeral.
  addUChannelPost(k, r, h + 0.56, [cy + 0.305, cy - 0.305], 0.036)
  // Brushed aluminum backplate (24" × 30" MUTCD proportions: 0.61 m × 0.76 m).
  k.centred('bevel-box', 'steel', '#adb2b8', [0, cy, 0.024], [0.61, 0.76, 0.008])
  // Retroreflective white front face.
  k.centred('bevel-box', 'paint', SIGN_WHITE, [0, cy, 0.03], [0.605, 0.755, 0.006])
  // Inset black perimeter border frame (4 strips proud by 2 mm).
  const bw = 0.018,
    bz = 0.034
  k.centred('box', 'paint', SIGN_BLACK, [0, cy + 0.34, bz], [0.545, bw, 0.003])
  k.centred('box', 'paint', SIGN_BLACK, [0, cy - 0.34, bz], [0.545, bw, 0.003])
  k.centred('box', 'paint', SIGN_BLACK, [-0.264, cy, bz], [bw, 0.695, 0.003])
  k.centred('box', 'paint', SIGN_BLACK, [0.264, cy, bz], [bw, 0.695, 0.003])
  // Bold MUTCD legend: SPEED / LIMIT / <number>.
  addSignText(k, 'SPEED', [0, cy + 0.22, 0.0345], 0.095, 0.068, 0.022, 0.003, SIGN_BLACK)
  addSignText(k, 'LIMIT', [0, cy + 0.085, 0.0345], 0.095, 0.068, 0.022, 0.003, SIGN_BLACK)
  addSignText(k, speedLabel, [0, cy - 0.155, 0.0345], 0.245, 0.165, 0.045, 0.0035, SIGN_BLACK)
}

const STREET_NAMES = ['MAIN ST', 'OAK AVE', 'ELM RD', 'PARK ST', 'PINE AVE', 'CEDAR RD', 'MAPLE LN', '1ST AVE'] as const

/** Shared double-sided extruded-blade street-name sign builder (used by `street-name-sign` and `sign/name`). */
function buildStreetNameSign(k: Kit, r: () => number, cross: boolean) {
  const h = jit(r, 2.75, 0.03)
  const steel = pick(r, STEEL)
  const plateColor = pick(r, ['#1a5c35', '#1b477a', '#1d6138', '#4f3827'])
  const nameA = pick(r, STREET_NAMES)
  let nameB = pick(r, STREET_NAMES)
  if (nameB === nameA) nameB = STREET_NAMES[(STREET_NAMES.indexOf(nameA) + 1) % STREET_NAMES.length]

  // Concrete footing collar + tubular/fluted galvanized sign post + top finial cap.
  k.add('cylinder', 'concrete', '#9a9790', [0, 0, 0], [0.16, 0.05, 0.16])
  k.add('cylinder', 'steel', steel, [0, 0, 0], [0.068, h, 0.068])
  k.add('cylinder', 'steel', '#6c7278', [0, h - 0.02, 0], [0.082, 0.05, 0.082])
  k.add('dome', 'steel', '#6c7278', [0, h + 0.03, 0], [0.082, 0.04, 0.082])

  const blade = (label: string, y: number, yaw: number) => {
    const s = Math.sin(yaw),
      c = Math.cos(yaw)
    const len = Math.max(0.76, label.length * 0.115 + 0.14)
    const bh = 0.21
    // Cast-aluminum slot saddle clamp + hex bolts.
    k.centred('box', 'steel', '#737980', [0, y - bh / 2 - 0.018, 0], [0.16, 0.036, 0.055], 0, yaw)
    k.centred('cylinder', 'steel', '#6d7379', [0, y - bh / 2 - 0.02, 0], [0.09, 0.055, 0.09])
    // Extruded aluminum blade core + white retroreflective border strips.
    k.centred('bevel-box', 'paint', plateColor, [0, y, 0], [len, bh, 0.024], 0, yaw)
    for (const side of [-1, 1]) {
      const bz = side * 0.013
      // Top & bottom border bars.
      k.centred('box', 'paint', SIGN_WHITE, [bz * s, y + bh * 0.42, bz * c], [len - 0.035, 0.012, 0.002], 0, yaw)
      k.centred('box', 'paint', SIGN_WHITE, [bz * s, y - bh * 0.42, bz * c], [len - 0.035, 0.012, 0.002], 0, yaw)
      // Left & right end border bars.
      for (const sx of [-1, 1]) {
        const ex = sx * (len * 0.5 - 0.022)
        k.centred('box', 'paint', SIGN_WHITE, [ex * c + bz * s, y, -ex * s + bz * c], [0.012, bh * 0.86, 0.002], 0, yaw)
      }
      // Raised white lettering on both sides of the blade.
      const faceYaw = side > 0 ? yaw : yaw + Math.PI
      const zOff = side * 0.0135
      addSignText(k, label, [zOff * s, y, zOff * c], 0.105, 0.066, 0.018, 0.0025, SIGN_WHITE, faceYaw)
    }
  }

  blade(nameA, h + 0.14, 0)
  if (cross) blade(nameB, h + 0.37, Math.PI / 2)
}

/** Shared residential 240 L wheeled curbside cart builder (used by `curbside-bin` and `bin/wheelie`). */
function buildCurbsideBin(k: Kit, r: () => number, palette: readonly string[], lidTint?: string) {
  const body = pick(r, palette)
  const lid = lidTint ?? shade(body, 0.94)
  const dark = '#1d1f22'
  const metal = '#7c8288'

  // Smoothly tapered molded HDPE tub with rounded vertical corners, recessed rear wheel well, subtle molded flutes & flared rim collar.
  k.add('bin-body', 'plastic', body, [0, 0.022, 0], [0.58, 0.953, 0.68])

  // Low molded front wear skids tucked neatly beneath the rounded front base, resting on y = 0.
  for (const sx of [-1, 1]) {
    k.add('bevel-box', 'plastic', shade(body, 0.84), [sx * 0.115, 0, 0.105], [0.048, 0.028, 0.085])
  }

  // Clean horizontal galvanized steel lifter catch bar seated inside the shallow recessed front pocket.
  k.lying('steel', metal, [0, 0.54, 0.282], 0.19, 0.018)
  for (const sx of [-1, 1]) {
    k.centred('bevel-box', 'plastic', shade(body, 0.86), [sx * 0.096, 0.54, 0.272], [0.016, 0.095, 0.026])
  }

  // Thin flush-fitting molded HDPE lid with small clean overhang, rounded corners & subtle rain-shedding crown.
  k.add('bin-lid', 'plastic', lid, [0, 0.952, 0.004], [0.6, 0.066, 0.7])
  // Subtle integrated front finger-lift lip under the lid edge.
  k.centred('bevel-box', 'plastic', shade(lid, 0.92), [0, 0.96, 0.356], [0.18, 0.013, 0.022])

  // Compact molded rear handle brackets, rounded hinge knuckles & ergonomic push-handle bar.
  for (const sx of [-1, 1]) {
    k.centred('bevel-box', 'plastic', shade(body, 0.9), [sx * 0.195, 0.95, -0.362], [0.028, 0.032, 0.064])
    k.lying('plastic', shade(lid, 0.9), [sx * 0.14, 0.958, -0.362], 0.046, 0.028)
  }
  k.lying('plastic', shade(body, 0.82), [0, 0.952, -0.39], 0.44, 0.026)

  // Galvanized steel rear axle & 200 mm rubber-tired wheels tucked snugly into the lower rear wheel-well, resting on y = 0.
  k.lying('steel', metal, [0, 0.1, -0.215], 0.48, 0.018)
  for (const sx of [-1, 1]) {
    k.lying('plastic', dark, [sx * 0.23, 0.1, -0.215], 0.048, 0.2)
    k.lying('plastic', '#3d4146', [sx * 0.242, 0.1, -0.215], 0.026, 0.128)
    k.lying('plastic', '#2b2e32', [sx * 0.251, 0.1, -0.215], 0.016, 0.046)
    k.lying('steel', metal, [sx * 0.258, 0.1, -0.215], 0.008, 0.022)
  }
}

/** Builds a prop from its placement (seeded: the same placement always gives the same prop). */
export function buildProp(p: Pick<PropPlacement, 'kind' | 'seed' | 'variant' | 'length'>): PropModel {
  const info = PROP_KINDS[p.kind]
  const variant = p.variant && info.variants.includes(p.variant) ? p.variant : info.variants[0]
  const r = mulberry32(hash4(seedOf(p.seed), PROP_KIND_IDS.indexOf(p.kind), 0x51ed, 7))
  const k = new Kit()
  BUILDERS[p.kind](k, r, variant, p)
  return { parts: k.parts, attach: k.attach }
}

type BuildFn = (k: Kit, r: () => number, variant: string, p: Pick<PropPlacement, 'length'>) => void

const BUILDERS: Record<PropKind, BuildFn> = {
  // R42: Mailbox with smooth barrel, recessed hinged door/handle, red L-flag, diagonal post brace, house-number plaque.
  'mailbox-us'(k, r, v) {
    const body = pick(r, ['#25282c', '#8b9196', '#1e3554', '#24452e', '#6e2320', '#2b2e33'])
    const h = jit(r, 1.04, 0.05)
    const len = jit(r, 0.5, 0.06)
    const zc = 0.09
    if (v === 'pedestal') {
      const st = '#36393d'
      k.add('cylinder8', 'steel', st, [0, 0, 0], [0.22, 0.03, 0.22])
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4
        k.add('cylinder6', 'steel', '#7f858b', [Math.cos(a) * 0.08, 0.03, Math.sin(a) * 0.08], [0.022, 0.015, 0.022])
      }
      k.add('cylinder', 'steel', st, [0, 0.03, 0], [0.082, h - 0.05, 0.082])
        .add('bevel-box', 'steel', st, [0, h - 0.025, zc], [0.24, 0.025, 0.44])
        .beam('bevel-box', 'steel', st, [0, h - 0.28, 0.04], [0, h - 0.02, zc + 0.16], 0.035)
    } else {
      const painted = r() < 0.35
      const postMat: PropMaterialId = painted ? 'paint' : 'wood'
      const postCol = painted ? '#ccc7bc' : pick(r, WOOD)
      // Continuous chamfered 4×4 cedar/painted timber post (base grime/moisture weathered organically in vertex/PBR colour).
      k.add('bevel-box', postMat, postCol, [0, 0, 0], [0.105, h - 0.01, 0.105])
      // Horizontal mounting support board + galvanized mounting bracket under the mailbox.
      k.add('bevel-box', postMat, shade(postCol, 0.94), [0, h - 0.032, zc], [0.24, 0.032, len * 0.9])
      // Diagonal 45° wooden support knee brace + galvanized carriage bolts.
      k.beam('bevel-box', postMat, shade(postCol, 0.92), [0, h - 0.3, 0.045], [0, h - 0.028, zc + 0.17], 0.052, 0.048)
      k.centred('cylinder', 'steel', '#757b80', [0, h - 0.25, 0.072], [0.018, 0.01, 0.018], Math.PI / 2)
      k.centred('cylinder', 'steel', '#757b80', [0, h - 0.075, zc + 0.13], [0.018, 0.01, 0.018], Math.PI / 2)
      // Small galvanized steel U-bracket & rivets securing box bottom flange to board.
      for (const sz of [-0.14, 0.14])
        k.centred('bevel-box', 'steel', '#696f75', [0, h - 0.002, zc + sz], [0.23, 0.012, 0.026])
    }

    // Smooth arched sheet-metal body (bevelled lower box + 32-seg smooth arch top + rolled rear seam rim).
    const w = 0.22,
      bh = 0.135,
      ah = 0.105
    k.add('bevel-box', 'paint', body, [0, h, zc], [w, bh, len])
    k.add('arch', 'paint', body, [0, h + bh - 0.004, zc], [w, ah, len])
    k.add('arch', 'paint', shade(body, 0.88), [0, h + bh - 0.004, zc - len / 2 + 0.006], [w * 1.02, ah * 1.02, 0.014])

    // Recessed hinged front door at +z with rolled perimeter lip, bottom hinge pin, and top pull handle.
    const frontZ = zc + len / 2
    k.add('bevel-box', 'paint', shade(body, 0.85), [0, h + 0.006, frontZ + 0.004], [w * 0.96, bh * 0.94, 0.016])
    k.add('arch', 'paint', shade(body, 0.85), [0, h + bh - 0.004, frontZ + 0.004], [w * 0.96, ah * 0.95, 0.016])
    // Bottom door hinge barrel + upper latch catch + front pull tab.
    k.lying('steel', '#696e73', [0, h + 0.012, frontZ + 0.014], w * 0.86, 0.014)
    k.centred('bevel-box', 'steel', '#878d93', [0, h + bh + ah - 0.022, frontZ + 0.02], [0.055, 0.018, 0.026])
    k.centred('box', 'steel', '#5c6166', [0, h + bh + ah - 0.005, frontZ + 0.008], [0.032, 0.014, 0.018])

    // Subtle brushed house-number plaque on left side (-x).
    k.centred('bevel-box', 'paint', '#1c1e21', [-w / 2 - 0.004, h + 0.075, zc + 0.02], [0.006, 0.058, 0.14])
    const num = String(100 + Math.floor(r() * 799))
    addSignText(k, num, [-w / 2 - 0.008, h + 0.075, zc + 0.02], 0.038, 0.024, 0.008, 0.002, '#d8d2c0', -Math.PI / 2)

    // Iconic red outgoing-mail L-shaped flag on right side (+x) with steel pivot rivet.
    const up = r() < 0.45
    const pivot: V3 = [w / 2 + 0.01, h + 0.11, zc + 0.08]
    k.lying('steel', '#8b9196', pivot, 0.02, 0.022)
    const flagCol = '#b8251e'
    if (up) {
      k.add('box', 'paint', flagCol, [pivot[0] + 0.004, pivot[1] - 0.01, pivot[2]], [0.008, 0.21, 0.024])
      k.add('box', 'paint', flagCol, [pivot[0] + 0.004, pivot[1] + 0.125, pivot[2] - 0.038], [0.008, 0.075, 0.065])
    } else {
      k.centred(
        'box',
        'paint',
        flagCol,
        [pivot[0] + 0.004, pivot[1] + 0.006, pivot[2] - 0.095],
        [0.008, 0.024, 0.21],
        0.06
      )
      k.centred(
        'box',
        'paint',
        flagCol,
        [pivot[0] + 0.004, pivot[1] + 0.042, pivot[2] - 0.165],
        [0.008, 0.065, 0.075],
        0.06
      )
    }
  },

  'mailbox-eu'(k, r, v) {
    const body = pick(r, ['#d4a814', '#ab1b2b', '#1d477d', '#2b6632', '#d8b218'])
    if (v === 'pillar') {
      const red = '#a81c28'
      k.add('cylinder', 'paint', '#242628', [0, 0, 0], [0.54, 0.12, 0.54])
        .add('cylinder', 'paint', red, [0, 0.12, 0], [0.48, 1.18, 0.48])
        .add('cylinder', 'paint', shade(red, 0.9), [0, 1.28, 0], [0.56, 0.06, 0.56])
        .add('dome', 'paint', red, [0, 1.34, 0], [0.5, 0.18, 0.5])
        .add('bevel-box', 'paint', '#181a1c', [0, 1.03, 0.225], [0.27, 0.055, 0.045])
        .add('bevel-box', 'paint', '#e2dfd7', [0, 0.82, 0.235], [0.16, 0.18, 0.015])
      return
    }
    const h = jit(r, 0.96, 0.05)
    k.add('cylinder', 'steel', pick(r, STEEL), [0, 0, 0], [0.075, h, 0.075])
      .add('bevel-box', 'paint', body, [0, h - 0.05, 0.02], [0.35, 0.43, 0.18])
      .add('arch', 'paint', shade(body, 0.92), [0, h + 0.37, 0.02], [0.37, 0.065, 0.2])
      .add('bevel-box', 'paint', '#1a1c1e', [0, h + 0.25, 0.112], [0.22, 0.028, 0.016])
  },

  // Ticket 02: Utility pole with dual crossarms, insulators, braces, conduit, and transformer (extends power-pole).
  'power-pole'(k, r, v) {
    const h = jit(r, 10.6, 0.08)
    const concrete = v === 'concrete'
    const hasTransformer = v === 'transformer' || r() < 0.35
    const poleWood = pick(r, GREY_WOOD)
    const armMat: PropMaterialId = concrete ? 'steel' : 'wood'
    const armCol = concrete ? '#7a8086' : shade(poleWood, 0.92)
    const steelCol = '#6c7278'

    // Main shaft: keep exact single (cylinder, wood) instance on wooden variants for test compatibility!
    if (concrete) {
      k.add('cylinder8', 'concrete', '#9e9b95', [0, 0, 0], [0.32, h, 0.32])
    } else {
      k.add('cylinder', 'wood', poleWood, [0, 0, 0], [jit(r, 0.29, 0.06), h, 0.29])
    }
    // Protective galvanized pole cap + ground butt steel band.
    k.add('dome', 'steel', steelCol, [0, h, 0], [0.28, 0.055, 0.28])
    k.add('cylinder', 'steel', '#5a5f64', [0, 0.04, 0], [0.31, 0.06, 0.31])

    // Primary upper crossarm (2.5 m) with saddle bracket, bolts, V-braces, and tiered porcelain insulators.
    const arm1 = h - 0.65
    k.centred('bevel-box', armMat, armCol, [0, arm1, 0.15], [2.5, 0.12, 0.12])
    k.centred('bevel-box', 'steel', steelCol, [0, arm1, 0.02], [0.26, 0.16, 0.24])
    for (const s of [-1, 1]) {
      k.beam('box', 'steel', '#5e6368', [0, arm1 - 0.62, 0.16], [s * 0.68, arm1 - 0.04, 0.16], 0.042, 0.02)
      k.centred('cylinder6', 'steel', '#8a9096', [s * 0.68, arm1 - 0.04, 0.22], [0.028, 0.02, 0.028], Math.PI / 2)
    }

    const insCol = r() < 0.5 ? '#879d92' : '#c9c5ba'
    const addInsulator = (x: number, y: number, z: number) => {
      k.add('cylinder', 'steel', steelCol, [x, y, z], [0.028, 0.09, 0.028])
      k.add('cylinder', 'glass', insCol, [x, y + 0.07, z], [0.115, 0.032, 0.115])
      k.add('cylinder', 'glass', insCol, [x, y + 0.11, z], [0.105, 0.032, 0.105])
      k.add('dome', 'glass', insCol, [x, y + 0.145, z], [0.092, 0.055, 0.092])
    }
    // Keep exactly 3 primary attach points so power-line spans & tests match cleanly.
    for (const x of [-1.1, 1.1]) {
      addInsulator(x, arm1 + 0.06, 0.15)
      k.attach.push([x, arm1 + 0.26, 0.15])
    }
    addInsulator(0, h + 0.04, 0)
    k.attach.push([0, h + 0.24, 0])

    // Secondary lower crossarm (1.85 m) for secondary distribution / telecom lines.
    const arm2 = h - 1.75
    k.centred('bevel-box', armMat, armCol, [0, arm2, 0.15], [1.85, 0.1, 0.1])
    k.centred('bevel-box', 'steel', steelCol, [0, arm2, 0.02], [0.24, 0.14, 0.22])
    for (const s of [-1, 1]) {
      k.beam('box', 'steel', '#5e6368', [0, arm2 - 0.48, 0.16], [s * 0.52, arm2 - 0.03, 0.16], 0.035, 0.018)
      addInsulator(s * 0.78, arm2 + 0.05, 0.15)
    }

    // Pole-mounted cylindrical distribution transformer with hanger brackets, cooling fins, HV bushings & jumper wires.
    if (hasTransformer) {
      const ty = h - 3.05,
        tz = -0.44
      // Dual steel wrap-around mounting hanger straps.
      for (const dy of [0.16, 0.72]) {
        k.add('cylinder', 'steel', '#5a5f64', [0, ty + dy, 0], [0.32, 0.045, 0.32])
        k.centred('bevel-box', 'steel', '#5a5f64', [0, ty + dy + 0.02, -0.2], [0.14, 0.08, 0.32])
      }
      // Main cylindrical steel transformer tank + bolted lid collar.
      k.add('cylinder', 'steel', '#787e84', [0, ty, tz], [0.54, 0.94, 0.54])
      k.add('cylinder', 'steel', '#61666b', [0, ty + 0.93, tz], [0.58, 0.055, 0.58])
      k.add('dome', 'steel', '#6b7075', [0, ty + 0.98, tz], [0.54, 0.06, 0.54])
      // 4 vertical radiator cooling fins on tank sides.
      for (const sx of [-1, 1])
        for (const dz of [-0.08, 0.08])
          k.add('bevel-box', 'steel', '#6b7177', [sx * 0.285, ty + 0.1, tz + dz], [0.065, 0.74, 0.025])
      // 2 tall ribbed ceramic high-voltage bushings rising from transformer lid + jumper drop cables.
      for (const sx of [-0.14, 0.14]) {
        const bx = sx,
          bz = tz + 0.04
        k.add('taper', 'paint', '#9b8d7c', [bx, ty + 1.0, bz], [0.075, 0.34, 0.075])
        for (const ry of [1.08, 1.16, 1.24])
          k.add('cylinder', 'paint', '#b0a394', [bx, ty + ry, bz], [0.095, 0.028, 0.095])
        k.add('cylinder', 'steel', '#8a9096', [bx, ty + 1.34, bz], [0.026, 0.05, 0.026])
        k.beam('wire', 'cable', '#1d1f22', [bx, ty + 1.38, bz], [sx * 4.5, arm2 + 0.15, 0.15], 0.022)
      }
      // Fuse cutout & surge arrestor bracket on lower crossarm.
      k.add('bevel-box', 'steel', steelCol, [0.35, arm2 - 0.16, -0.1], [0.04, 0.26, 0.18])
      k.add('cylinder', 'paint', '#b5ada0', [0.35, arm2 - 0.28, -0.18], [0.055, 0.24, 0.055], 0.35)
    }

    // Galvanized vertical ground riser conduit pipe + clamping straps + climbing rungs on upper half.
    k.add('cylinder', 'steel', '#737980', [0.165, 0, -0.02], [0.042, h - 1.8, 0.042])
    for (let y = 1.2; y < h - 2.0; y += 2.2) k.add('cylinder', 'steel', '#5a5f64', [0, y, 0], [0.33, 0.032, 0.33])
    for (let y = 3.2; y < h - 2.4; y += 0.85) {
      const side = Math.round(y * 10) % 2 === 0 ? 1 : -1
      k.lying('steel', '#696f75', [side * 0.2, y, 0], 0.14, 0.018)
    }
  },

  pylon(k, r) {
    const H = jit(r, 30, 0.1),
      b = jit(r, 3.6, 0.1),
      t = 0.75,
      top = H * 0.86
    const steel = pick(r, STEEL)
    const hw = (y: number) => b + ((t - b) * y) / top
    const corners: [number, number][] = [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1]
    ]
    for (const [sx, sz] of corners) {
      k.beam('box', 'steel', steel, [sx * b, 0, sz * b], [sx * t, top, sz * t], 0.2)
      k.beam('box', 'steel', steel, [sx * t, top, sz * t], [0, H, 0], 0.12)
    }
    const levels = [0, 0.18, 0.36, 0.52, 0.66, 0.78, 1].map((f) => f * top)
    for (let i = 1; i < levels.length; i++) {
      const y0 = levels[i - 1],
        y1 = levels[i],
        w0 = hw(y0),
        w1 = hw(y1)
      for (let c = 0; c < 4; c++) {
        const [ax, az] = corners[c],
          [bx, bz] = corners[(c + 1) % 4]
        k.beam('box', 'steel', steel, [ax * w1, y1, az * w1], [bx * w1, y1, bz * w1], 0.08)
        k.beam('box', 'steel', steel, [ax * w0, y0, az * w0], [bx * w1, y1, bz * w1], 0.06)
        k.beam('box', 'steel', steel, [bx * w0, y0, bz * w0], [ax * w1, y1, az * w1], 0.06)
      }
    }
    // Cross arms with hanging insulator strings; an earth wire on the peak.
    for (const [f, reach] of [
      [0.66, 5.6],
      [0.78, 4.4]
    ] as const) {
      const y = f * top,
        w = hw(y)
      for (const s of [-1, 1]) {
        for (const z of [-w, w]) k.beam('box', 'steel', steel, [s * w, y, z], [s * reach, y, 0], 0.1)
        k.beam('box', 'steel', steel, [s * reach, y, 0], [s * hw(y + 2.2), y + 2.2, 0], 0.07)
        k.add('cylinder', 'glass', '#9fb0a8', [s * (reach - 0.25), y - 1.9, 0], [0.16, 1.9, 0.16])
        k.attach.push([s * (reach - 0.25), y - 1.9, 0])
      }
    }
    k.attach.push([0, H, 0])
  },

  // R41: Street lamp with bolted transformer base, tapered pole, curved mast arm, sculpted cobra head, cooling fins, photocell, and prismatic glass refractor (off in daytime).
  'street-light'(k, r, v) {
    if (v === 'post') {
      const h = jit(r, 4.1, 0.05),
        c = pick(r, ['#1d2923', '#1c1e21', '#242e38'])
      // Cast-iron decorative base plinth + anchor bolts + tapered fluted shaft.
      k.add('cylinder8', 'paint', c, [0, 0, 0], [0.42, 0.08, 0.42])
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4
        k.add('cylinder6', 'steel', '#6e7378', [Math.cos(a) * 0.16, 0.08, Math.sin(a) * 0.16], [0.028, 0.02, 0.028])
      }
      k.add('taper', 'paint', c, [0, 0.08, 0], [0.34, 0.72, 0.34])
        .add('cylinder8', 'paint', c, [0, 0.78, 0], [0.24, 0.05, 0.24])
        .add('taper', 'paint', c, [0, 0.82, 0], [0.16, h - 0.82, 0.16])
        .add('cylinder8', 'paint', c, [0, h - 0.04, 0], [0.28, 0.06, 0.28])
      // Glazed lantern cage (4 corner struts + clear glass enclosure + recessed bulb off in daytime).
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4
        k.beam(
          'box',
          'paint',
          c,
          [Math.cos(a) * 0.12, h + 0.02, Math.sin(a) * 0.12],
          [Math.cos(a) * 0.19, h + 0.48, Math.sin(a) * 0.19],
          0.022
        )
      }
      k.add('cylinder', 'glass', '#cfd8de', [0, h + 0.04, 0], [0.32, 0.42, 0.32])
        .add('sphere', 'lamp', '#e8dcc4', [0, h + 0.14, 0], [0.14, 0.2, 0.14], 0, 0, 0, [GLOW.street, 0])
        .add('cylinder8', 'paint', c, [0, h + 0.46, 0], [0.46, 0.055, 0.46])
        .add('taper', 'paint', c, [0, h + 0.51, 0], [0.38, 0.18, 0.38])
        .add('dome', 'paint', c, [0, h + 0.68, 0], [0.14, 0.08, 0.14])
        .add('cylinder', 'paint', c, [0, h + 0.74, 0], [0.03, 0.11, 0.03])
      return
    }

    const h = jit(r, 8.2, 0.08),
      reach = jit(r, 2.05, 0.1),
      c = pick(r, STEEL),
      dark = '#4e5358'

    // Concrete foundation pedestal + bolted steel base plate + 4 hex anchor bolts + tapered transformer base + handhole door.
    k.add('cylinder', 'concrete', '#9a9790', [0, 0, 0], [0.46, 0.06, 0.46])
    k.add('cylinder8', 'steel', dark, [0, 0.06, 0], [0.4, 0.038, 0.4])
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4
      k.add('cylinder6', 'steel', '#9ea4aa', [Math.cos(a) * 0.155, 0.098, Math.sin(a) * 0.155], [0.034, 0.028, 0.034])
    }
    k.add('taper', 'steel', c, [0, 0.095, 0], [0.34, 0.48, 0.34])
    k.add('cylinder', 'steel', dark, [0, 0.56, 0], [0.24, 0.035, 0.24])
    // Electrical handhole access cover + bolts on lower shaft.
    k.centred('bevel-box', 'steel', dark, [0, 0.92, -0.105], [0.11, 0.22, 0.022])
    k.centred('cylinder6', 'steel', '#9ea4aa', [0, 0.99, -0.118], [0.016, 0.01, 0.016], Math.PI / 2)
    k.centred('cylinder6', 'steel', '#9ea4aa', [0, 0.85, -0.118], [0.016, 0.01, 0.016], Math.PI / 2)

    // Two-section tapered galvanized steel shaft + pole top finial cap.
    const midY = 0.58 + (h - 0.58) * 0.52
    k.add('taper', 'steel', c, [0, 0.58, 0], [0.22, midY - 0.58, 0.22])
    k.add('taper', 'steel', c, [0, midY - 0.02, 0], [0.155, h - midY + 0.02, 0.155])
    k.add('dome', 'steel', dark, [0, h, 0], [0.115, 0.05, 0.115])

    // Pole-mount clamp collar & smoothly sweeping 10-segment curved davit mast arm.
    const armY = h - 0.38
    k.add('cylinder', 'steel', dark, [0, armY - 0.08, 0], [0.17, 0.18, 0.17])
    k.centred('bevel-box', 'steel', dark, [0, armY, 0.12], [0.09, 0.16, 0.14])
    const armSegs = 10
    const armPt = (t: number): V3 => {
      const z = 0.06 + t * (reach + 0.02)
      const y = armY + 0.64 * (1 - (1 - t) ** 2.2)
      return [0, y, z]
    }
    for (let i = 0; i < armSegs; i++) {
      const t0 = i / armSegs
      const t1 = (i + 1) / armSegs
      const w = 0.092 - t0 * 0.036
      k.beam('cylinder', 'steel', shade(c, 0.98 + (i % 2) * 0.02), armPt(t0), armPt(t1), w)
    }

    // Sculpted cobra-head luminaire housing: slip-fitter collar, aerodynamic shell, cooling fins, photocell, bezel & glass lens.
    const ly = armY + 0.64,
      lz = reach + 0.36
    k.centred('cylinder', 'steel', dark, [0, ly, reach + 0.08], [0.105, 0.14, 0.105], Math.PI / 2)
    // Lower housing body + domed upper aerodynamic cap.
    k.centred('bevel-box', 'steel', c, [0, ly, lz], [0.32, 0.1, 0.68], -0.05)
    k.add('dome', 'steel', shade(c, 0.94), [0, ly + 0.04, lz + 0.03], [0.33, 0.095, 0.68], -0.05)
    // 5 longitudinal die-cast aluminum cooling fins along dorsal housing.
    for (const fx of [-0.1, -0.05, 0, 0.05, 0.1])
      k.centred('box', 'steel', dark, [fx, ly + 0.095, lz - 0.04], [0.014, 0.03, 0.36], -0.05)
    // Dusk-to-dawn photocell sensor node on top rear of cobra head.
    k.add('cylinder', 'paint', '#2d4057', [0, ly + 0.11, lz - 0.18], [0.068, 0.065, 0.068])
    k.add('dome', 'glass', '#7c93a8', [0, ly + 0.17, lz - 0.18], [0.064, 0.025, 0.064])
    // Dark recessed optical bezel frame + brushed aluminum reflector tray + night emitter (off in daytime) + prismatic glass refractor.
    k.centred('bevel-box', 'steel', '#2b2e33', [0, ly - 0.052, lz + 0.04], [0.28, 0.028, 0.5], -0.05)
    k.centred('bevel-box', 'steel', '#b8bec4', [0, ly - 0.044, lz + 0.05], [0.21, 0.012, 0.38], -0.05)
    k.centred('box', 'lamp', '#e2d6be', [0, ly - 0.052, lz + 0.05], [0.16, 0.014, 0.3], -0.05, 0, 0, [GLOW.street, 0])
    // Inverted prismatic glass refractor cover dome below bezel.
    k.add('dome', 'glass', '#cfd9e0', [0, ly - 0.058, lz + 0.05], [0.24, 0.048, 0.44], Math.PI - 0.05)
  },

  // R46: Weathered rail and picket fences with organic per-board tint/tilt variation, dog-eared pickets, post caps, base dirt.
  fence(k, r, v, p) {
    const L = Math.max(0.5, p.length ?? 2.5),
      half = L / 2
    if (v === 'adobe' || v === 'stone') {
      const adobe = v === 'adobe'
      const mat = adobe ? 'adobe' : 'stone'
      const c = adobe ? pick(r, ['#bf9870', '#b0865e', '#c7a47c']) : pick(r, ['#85807a', '#948e86', '#75706a'])
      const h = jit(r, adobe ? 1.3 : 0.85, 0.08),
        d = adobe ? 0.32 : 0.5
      k.centred('bevel-box', mat, c, [0, h / 2, 0], [L, h, d]).centred(
        'bevel-box',
        mat,
        shade(c, 0.94),
        [0, h + 0.04, 0],
        [L + 0.02, 0.08, d + 0.06]
      )
      return
    }
    if (v === 'rail') {
      const baseWood = pick(r, GREY_WOOD)
      for (const x of [-half, half]) {
        const ph = jit(r, 1.28, 0.05)
        const pc = shade(baseWood, 0.92 + r() * 0.16, (r() - 0.5) * 0.03)
        const leanX = (r() - 0.5) * 0.04,
          leanZ = (r() - 0.5) * 0.04,
          ry = (r() - 0.5) * 0.18
        // Continuous weathered split timber post + chamfered square rain cap (organic base grime via vertex/PBR weathering).
        k.add('bevel-box', 'wood', pc, [x, 0, 0], [0.145, ph, 0.145], leanX, ry, leanZ)
        k.add('bevel-box', 'wood', shade(pc, 0.9), [x, ph - 0.008, 0], [0.162, 0.026, 0.162], leanX, ry, leanZ)
        k.add('bevel-box', 'wood', shade(pc, 0.86), [x, ph + 0.014, 0], [0.12, 0.02, 0.12], leanX, ry, leanZ)
      }
      // 3 split rails with natural per-rail weathered tint, slight height/tilt organic jitter, and galvanized joint plates.
      for (const y of [0.38, 0.74, 1.09]) {
        const rc = shade(baseWood, 0.88 + r() * 0.22, (r() - 0.5) * 0.04)
        const ry = jit(r, y, 0.035)
        const tilt = (r() - 0.5) * 0.025
        k.centred(
          'bevel-box',
          'wood',
          rc,
          [0, ry, 0.085],
          [L + 0.16, jit(r, 0.095, 0.1), jit(r, 0.055, 0.12)],
          0,
          0,
          tilt
        )
        for (const x of [-half, half])
          k.centred('cylinder', 'steel', '#696f75', [x, ry, 0.118], [0.016, 0.01, 0.016], Math.PI / 2)
      }
      return
    }
    // Picket fence: calibrated weathered paint or natural cedar, chamfered posts with caps, dog-eared pickets, base dirt splash.
    const white = r() < 0.6
    const baseCol = white ? pick(r, ['#cac6bc', '#c2beb4', '#d1cdc3']) : pick(r, WOOD)
    const mat: PropMaterialId = white ? 'paint' : 'wood'
    for (const x of [-half, half]) {
      const pc = shade(baseCol, 0.96 + r() * 0.07)
      // Continuous chamfered post + stepped square molded cap (base splash weathered organically via vertex/PBR).
      k.add('bevel-box', mat, pc, [x, 0, 0], [0.105, 1.16, 0.105])
      k.add('bevel-box', mat, shade(pc, 0.94), [x, 1.15, 0], [0.138, 0.026, 0.138])
      k.add('bevel-box', mat, shade(pc, 0.97), [x, 1.174, 0], [0.112, 0.022, 0.112])
    }
    // Back horizontal stringer rails + steel corner brackets.
    for (const y of [0.28, 0.86]) {
      k.centred('bevel-box', mat, shade(baseCol, 0.94), [0, y, -0.045], [L, 0.072, 0.036])
      for (const x of [-half + 0.06, half - 0.06])
        k.centred('box', 'steel', '#737980', [x, y, -0.065], [0.035, 0.055, 0.01])
    }
    // Dog-eared pickets with organic height/tilt/tint variation and galvanized nail heads.
    const n = Math.max(2, Math.floor(L / 0.145))
    for (let i = 0; i < n; i++) {
      const px = -half + ((i + 0.5) / n) * L
      const ph = jit(r, 1.02, 0.018)
      const col = shade(baseCol, 0.95 + r() * 0.09, (r() - 0.5) * 0.015)
      const tilt = (r() - 0.5) * 0.02
      k.add('picket', mat, col, [px, 0.06, -0.01], [0.088, ph, 0.022], 0, 0, tilt)
      for (const ny of [0.28, 0.86])
        k.centred('cylinder', 'steel', '#7a8086', [px, ny, 0.004], [0.01, 0.006, 0.01], Math.PI / 2)
    }
  },

  // R39: Stop sign with white inset octagonal border, bold geometric MUTCD "STOP" lettering, aluminum backplate, and U-channel post.
  sign(k, r, v) {
    if (v === 'name') {
      buildStreetNameSign(k, r, true)
      return
    }
    if (v === 'speed') {
      buildSpeedLimitSign(k, r, pick(r, ['25', '35', '45', '55']))
      return
    }
    const h = jit(r, 2.1, 0.04)
    const y = h + 0.18
    switch (v) {
      case 'stop': {
        const D = 0.825 // 30" MUTCD R1-1 flat-to-flat 0.762 m → circumdiameter 0.825 m
        addUChannelPost(k, r, h + 0.52, [y + 0.24, y - 0.24], 0.036)
        // Brushed aluminum backplate (rear of sign).
        k.add('cylinder8', 'steel', '#adb2b8', [0, y, 0.021], [D, 0.006, D], Math.PI / 2, Math.PI / 8)
        // Retroreflective red MUTCD front face.
        k.add('cylinder8', 'paint', '#b8181f', [0, y, 0.027], [D, 0.005, D], Math.PI / 2, Math.PI / 8)
        // Crisp inset white octagonal border proud of the red face (outer = 0.96 * D).
        k.add('ring8', 'paint', SIGN_WHITE, [0, y, 0.032], [D * 0.96, 0.003, D * 0.96], Math.PI / 2, Math.PI / 8)
        // Bold MUTCD Series-C/D "STOP" lettering as raised 3D geometry.
        addSignText(k, 'STOP', [0, y, 0.034], 0.245, 0.135, 0.032, 0.004, SIGN_WHITE)
        break
      }
      case 'yield':
        addUChannelPost(k, r, h + 0.45, [y + 0.2, y - 0.14], 0.036)
        k.add('cylinder3', 'steel', '#adb2b8', [0, y + 0.1, 0.021], [0.92, 0.006, 0.92], Math.PI / 2)
          .add('cylinder3', 'paint', '#b8181f', [0, y + 0.1, 0.027], [0.92, 0.006, 0.92], Math.PI / 2)
          .add('cylinder3', 'paint', SIGN_WHITE, [0, y + 0.1, 0.033], [0.6, 0.004, 0.6], Math.PI / 2)
        break
      case 'warning':
        addUChannelPost(k, r, h + 0.45, [y + 0.2, y - 0.2], 0.036)
        k.centred('bevel-box', 'steel', '#adb2b8', [0, y, 0.024], [0.62, 0.62, 0.007], 0, 0, Math.PI / 4)
          .centred('bevel-box', 'paint', '#d8a614', [0, y, 0.03], [0.615, 0.615, 0.006], 0, 0, Math.PI / 4)
          .centred('box', 'paint', SIGN_BLACK, [0, y, 0.034], [0.555, 0.555, 0.002], 0, 0, Math.PI / 4)
          .centred('box', 'paint', '#d8a614', [0, y, 0.0355], [0.515, 0.515, 0.002], 0, 0, Math.PI / 4)
        break
    }
  },

  // R43: Bench with contoured cast-iron side frames, armrests, anchor feet, bevelled wood slats & carriage bolts.
  bench(k, r, v) {
    const L = jit(r, 1.78, 0.08)
    if (v === 'concrete') {
      const c = pick(r, ['#a29f99', '#aeaba4', '#96928b'])
      k.centred('bevel-box', 'concrete', c, [0, 0.41, 0], [L, 0.09, 0.52])
      for (const s of [-1, 1]) {
        k.add('bevel-box', 'concrete', shade(c, 0.92), [s * (L / 2 - 0.24), 0, 0], [0.16, 0.37, 0.44])
        k.add('bevel-box', 'concrete', shade(c, 0.85), [s * (L / 2 - 0.24), 0, 0], [0.22, 0.04, 0.48])
      }
      return
    }
    const frame = pick(r, DARK_PAINT),
      wood = pick(r, WOOD)
    const endX = L / 2 - 0.18
    const frameXs = L > 1.65 ? [-endX, 0, endX] : [-endX, endX]

    for (const fx of frameXs) {
      const isEnd = Math.abs(fx) > 0.01
      // Splayed front & rear cast-iron legs with bolted ground anchor foot plates.
      for (const [zBot, zTop] of [
        [0.24, 0.19],
        [-0.24, -0.2]
      ]) {
        k.beam('bevel-box', 'paint', frame, [fx, 0.02, zBot], [fx, 0.43, zTop], 0.042, 0.046)
        k.add('bevel-box', 'paint', frame, [fx, 0, zBot], [0.085, 0.022, 0.095])
        k.add('cylinder6', 'steel', '#6e7378', [fx, 0.022, zBot + Math.sign(zBot) * 0.022], [0.018, 0.012, 0.018])
      }
      // Curved seat-support saddle rail & lower cross-strut.
      k.beam('bevel-box', 'paint', frame, [fx, 0.41, -0.22], [fx, 0.43, 0.22], 0.038, 0.042)
      k.beam('box', 'paint', frame, [fx, 0.21, -0.22], [fx, 0.21, 0.22], 0.028, 0.028)
      // Ergonomically angled backrest upright spine (behind the backrest slats).
      k.beam('bevel-box', 'paint', frame, [fx, 0.41, -0.245], [fx, 0.91, -0.35], 0.036, 0.038)
      // Contoured armrests on both end frames.
      if (isEnd) {
        k.beam('bevel-box', 'paint', frame, [fx, 0.42, 0.19], [fx, 0.62, 0.2], 0.034, 0.036)
        k.beam('bevel-box', 'paint', frame, [fx, 0.62, 0.21], [fx, 0.63, -0.28], 0.042, 0.034)
        k.centred('cylinder', 'paint', frame, [fx, 0.615, 0.21], [0.044, 0.044, 0.044], 0, 0, Math.PI / 2)
      }
    }
    // Under-seat diagonal stiffening tie-bars between end frames.
    k.beam('box', 'paint', frame, [-endX, 0.21, -0.14], [endX, 0.21, -0.14], 0.025, 0.025)
    k.beam('box', 'paint', frame, [-endX, 0.21, -0.14], [0, 0.41, 0.05], 0.02, 0.02)
    k.beam('box', 'paint', frame, [endX, 0.21, -0.14], [0, 0.41, 0.05], 0.02, 0.02)

    // 5 bevelled cedar/teak seat slats with subtle per-slat natural wood variation + galvanized carriage bolt heads.
    const seatZs = [-0.18, -0.09, 0, 0.09, 0.18]
    for (let i = 0; i < seatZs.length; i++) {
      const z = seatZs[i]
      const pitch = i === seatZs.length - 1 ? 0.14 : i === 0 ? -0.06 : 0
      const sy = i === seatZs.length - 1 ? 0.44 : 0.452
      const slatCol = shade(wood, 0.93 + r() * 0.14, (r() - 0.5) * 0.02)
      k.centred('bevel-box', 'wood', slatCol, [0, sy, z], [L, 0.034, 0.078], pitch)
      for (const fx of frameXs) k.add('cylinder8', 'steel', '#878d93', [fx, sy + 0.017, z], [0.016, 0.007, 0.016])
    }
    // 4 bevelled backrest slats with carriage bolts.
    const backYs = [0.58, 0.68, 0.78, 0.88]
    for (const by of backYs) {
      const bz = -0.23 - (by - 0.48) * 0.21
      const slatCol = shade(wood, 0.93 + r() * 0.14, (r() - 0.5) * 0.02)
      k.centred('bevel-box', 'wood', slatCol, [0, by, bz], [L, 0.076, 0.03], -0.2)
      for (const fx of frameXs)
        k.centred('cylinder8', 'steel', '#878d93', [fx, by, bz + 0.017], [0.016, 0.007, 0.016], Math.PI / 2 - 0.2)
    }
  },

  // R44: Municipal slatted-steel litter bin with hooded rain dome & open trash chute (plus detailed wheelie variant).
  bin(k, r, v) {
    if (v === 'wheelie') {
      buildCurbsideBin(k, r, ['#324938', '#3c4045', '#3c5468', '#484c50'])
      return
    }
    const c = pick(r, ['#233a2c', '#2b2e33', '#1f334a', '#3a322b'])
    const trim = shade(c, 0.82)
    const h = jit(r, 0.72, 0.04)

    // 3 short leveling feet + heavy circular base ring.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2
      k.add('cylinder', 'steel', '#32363a', [Math.cos(a) * 0.21, 0, Math.sin(a) * 0.21], [0.055, 0.025, 0.055])
    }
    k.add('cylinder', 'paint', trim, [0, 0.02, 0], [0.52, 0.04, 0.52])

    // Dark recessed interior liner drum visible through the vertical outer slats.
    k.add('cylinder', 'paint', '#191b1e', [0, 0.055, 0], [0.43, h - 0.02, 0.43])

    // 16 vertical bevelled steel slats encircling the liner, held by upper & lower steel hoop bands.
    const slats = 16
    for (let i = 0; i < slats; i++) {
      const a = (i / slats) * Math.PI * 2
      k.add(
        'bevel-box',
        'paint',
        shade(c, 0.96 + (i % 2) * 0.05),
        [Math.sin(a) * 0.245, 0.055, Math.cos(a) * 0.245],
        [0.058, h - 0.03, 0.022],
        0,
        a
      )
    }
    k.add('ring', 'steel', '#464b50', [0, 0.14, 0], [0.54, 0.038, 0.54])
    k.add('ring', 'steel', '#464b50', [0, h - 0.02, 0], [0.55, 0.048, 0.55])

    // Open trash-deposit chute throat (y = h .. h + 0.22) framed by twin side hood pillars & recessed dark lip.
    const chuteH = 0.21
    k.add('ring', 'paint', '#16181a', [0, h + 0.01, 0], [0.46, 0.03, 0.46])
    for (const sx of [-1, 1]) {
      k.add('bevel-box', 'paint', trim, [sx * 0.24, h + 0.01, 0], [0.048, chuteH, 0.16])
      k.centred('cylinder6', 'steel', '#878d93', [sx * 0.268, h + 0.11, 0], [0.016, 0.01, 0.016], 0, 0, Math.PI / 2)
    }
    // Curved hooded rain dome cap with top finial/ashtray ring.
    k.add('cylinder', 'paint', trim, [0, h + chuteH - 0.01, 0], [0.57, 0.038, 0.57])
    k.add('dome', 'paint', c, [0, h + chuteH + 0.02, 0], [0.56, 0.165, 0.56])
    k.add('cylinder', 'steel', '#63686e', [0, h + chuteH + 0.175, 0], [0.14, 0.025, 0.14])
  },

  // R40: Cast-iron fire hydrant with bolted flanges, smooth dome bonnet, pentagonal nuts on top & all 3 nozzle caps, and hanging retaining chains.
  hydrant(k, r, v) {
    const c = r() < 0.68 ? '#a8221c' : r() < 0.7 ? '#c29218' : '#b2b5b8'
    const darkMetal = '#4d5257'
    const capCol = r() < 0.35 ? '#b4b8bc' : c
    if (v === 'pillar') {
      k.add('cylinder', 'paint', '#2c2f33', [0, 0, 0], [0.28, 0.045, 0.28])
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2
        k.add('cylinder6', 'steel', '#7a8086', [Math.cos(a) * 0.11, 0.045, Math.sin(a) * 0.11], [0.022, 0.015, 0.022])
      }
      k.add('cylinder', 'paint', '#a8221c', [0, 0.045, 0], [0.21, 0.76, 0.21])
        .add('cylinder', 'paint', '#dfdcd4', [0, 0.52, 0], [0.216, 0.09, 0.216])
        .add('cylinder', 'paint', '#8c1b16', [0, 0.79, 0], [0.24, 0.03, 0.24])
        .add('dome', 'paint', '#a8221c', [0, 0.82, 0], [0.23, 0.11, 0.23])
        .add('cylinder5', 'steel', darkMetal, [0, 0.925, 0], [0.045, 0.032, 0.045])
      return
    }

    // Cast-iron base flange + stepped collar + tapered ground skirt + 6 hex flange bolts with washers.
    k.add('cylinder', 'paint', shade(c, 0.84), [0, 0, 0], [0.365, 0.042, 0.365])
    k.add('taper', 'paint', shade(c, 0.9), [0, 0.038, 0], [0.32, 0.068, 0.32])
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2
      k.add('cylinder', 'steel', '#5b6065', [Math.cos(a) * 0.152, 0.042, Math.sin(a) * 0.152], [0.032, 0.006, 0.032])
      k.add('cylinder6', 'steel', darkMetal, [Math.cos(a) * 0.152, 0.048, Math.sin(a) * 0.152], [0.024, 0.02, 0.024])
    }

    // Smooth 36-seg lower barrel + mid stiffening collar bead + 6 cast vertical strengthening ribs + upper throat bead.
    k.add('cylinder', 'paint', c, [0, 0.09, 0], [0.242, 0.45, 0.242])
    k.add('cylinder', 'paint', shade(c, 0.92), [0, 0.235, 0], [0.268, 0.028, 0.268])
    k.add('cylinder', 'paint', shade(c, 0.94), [0, 0.263, 0], [0.252, 0.012, 0.252])
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6
      k.add(
        'bevel-box',
        'paint',
        shade(c, 0.94),
        [Math.cos(a) * 0.118, 0.1, Math.sin(a) * 0.118],
        [0.02, 0.135, 0.022],
        0,
        -a
      )
    }

    // Bolted bonnet flange + stepped bevel collar + 8 hex bonnet bolts with washers.
    k.add('cylinder', 'paint', shade(c, 0.87), [0, 0.532, 0], [0.298, 0.036, 0.298])
    k.add('cylinder', 'paint', shade(c, 0.92), [0, 0.566, 0], [0.276, 0.012, 0.276])
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2
      k.add('cylinder', 'steel', '#5b6065', [Math.cos(a) * 0.13, 0.568, Math.sin(a) * 0.13], [0.026, 0.005, 0.026])
      k.add('cylinder6', 'steel', darkMetal, [Math.cos(a) * 0.13, 0.573, Math.sin(a) * 0.13], [0.02, 0.018, 0.02])
    }

    // Smooth 36-seg dome bonnet (flush with bonnet flange) + stepped operating collar + pentagonal operating nut.
    k.add('dome', 'paint', capCol, [0, 0.574, 0], [0.262, 0.145, 0.262])
    k.add('cylinder', 'paint', shade(capCol, 0.88), [0, 0.704, 0], [0.108, 0.026, 0.108])
    k.add('cylinder', 'steel', '#5b6065', [0, 0.728, 0], [0.082, 0.008, 0.082])
    k.add('cylinder5', 'steel', darkMetal, [0, 0.734, 0], [0.062, 0.046, 0.062])

    // Helper for smooth catenary-draped cast steel retaining chain with oval chain links clearing nozzle barrels cleanly.
    const addChain = (a: V3, b: V3, sag: number, bow: V3, segs = 8) => {
      const pts: V3[] = []
      for (let i = 0; i <= segs; i++) {
        const t = i / segs
        const droop = 4 * t * (1 - t)
        pts.push([
          a[0] + (b[0] - a[0]) * t + bow[0] * droop,
          a[1] + (b[1] - a[1]) * t - sag * droop,
          a[2] + (b[2] - a[2]) * t + bow[2] * droop
        ])
      }
      for (let i = 0; i < segs; i++) {
        const p0 = pts[i],
          p1 = pts[i + 1]
        const dx = p1[0] - p0[0],
          dy = p1[1] - p0[1],
          dz = p1[2] - p0[2]
        const dl = Math.hypot(dx, dy, dz) || 1
        const ext = 0.003 / dl
        k.beam(
          'cylinder',
          'steel',
          '#575c62',
          [p0[0] - dx * ext, p0[1] - dy * ext, p0[2] - dz * ext],
          [p1[0] + dx * ext, p1[1] + dy * ext, p1[2] + dz * ext],
          0.012
        )
      }
    }

    // Two side 2.5" hose nozzles (+x, -x) with smooth round cast caps (36-seg), stepped rims, pentagonal nuts & draped chains.
    for (const sx of [-1, 1]) {
      k.lying('paint', shade(c, 0.94), [sx * 0.145, 0.41, 0], 0.075, 0.096)
      // Smooth round stepped cast nozzle cap (replaces faceted octagon).
      k.lying('paint', shade(capCol, 0.88), [sx * 0.178, 0.41, 0], 0.018, 0.122)
      k.lying('paint', shade(capCol, 0.92), [sx * 0.194, 0.41, 0], 0.026, 0.114)
      k.centred(
        'dome',
        'paint',
        shade(capCol, 0.94),
        [sx * 0.212, 0.41, 0],
        [0.106, 0.018, 0.106],
        0,
        0,
        -sx * (Math.PI / 2)
      )
      k.centred(
        'cylinder5',
        'steel',
        darkMetal,
        [sx * 0.224, 0.41, 0],
        [0.042, 0.032, 0.042],
        0,
        0,
        -sx * (Math.PI / 2)
      )
      // Swivel chain ring on underside of cap + smooth catenary chain from bonnet lug clearing nozzle barrel cleanly.
      k.centred('cylinder', 'steel', '#52575c', [sx * 0.186, 0.348, 0.012], [0.018, 0.014, 0.018])
      addChain([sx * 0.132, 0.528, 0.044], [sx * 0.186, 0.348, 0.018], 0.036, [sx * 0.072, 0, 0.048])
    }

    // Front 4.5" steamer/pumper nozzle (+z) with smooth round cast cap (36-seg), stepped collar, pentagonal nut & draped chain.
    k.centred('cylinder', 'paint', shade(c, 0.94), [0, 0.39, 0.145], [0.146, 0.075, 0.146], Math.PI / 2)
    k.centred('cylinder', 'paint', shade(capCol, 0.88), [0, 0.39, 0.178], [0.176, 0.02, 0.176], Math.PI / 2)
    k.centred('cylinder', 'paint', shade(capCol, 0.92), [0, 0.39, 0.197], [0.164, 0.026, 0.164], Math.PI / 2)
    k.add('dome', 'paint', shade(capCol, 0.94), [0, 0.39, 0.209], [0.156, 0.022, 0.156], Math.PI / 2)
    k.centred('cylinder5', 'steel', darkMetal, [0, 0.39, 0.236], [0.052, 0.034, 0.052], Math.PI / 2)
    k.centred('cylinder', 'steel', '#52575c', [0.042, 0.308, 0.194], [0.02, 0.014, 0.02])
    addChain([0.076, 0.528, 0.118], [0.042, 0.308, 0.194], 0.06, [0.058, 0, 0.048])
  },

  // R38: Traffic light with ONE lit lens per head, tunnel visors, mounting clamp hardware, tapered pole & bolted flange base.
  'traffic-light'(k, r, v) {
    const pole = pick(r, ['#2a2e33', '#7f858b', '#2e3b32'])
    const housing = r() < 0.45 ? '#b88918' : '#1d2024'
    const phase = r()
    // Exactly one active signal state shared by all heads on this pole (matching materials.ts phase cutoffs).
    const activeIdx = phase < 0.5 ? 0 : phase < 0.9 ? 2 : 1 // 0=red, 1=amber, 2=green

    const head = (x: number, y: number, z: number, yaw: number, withMastClamp: boolean) => {
      const s = Math.sin(yaw),
        c = Math.cos(yaw)
      const at = (lx: number, ly: number, lz: number): V3 => [x + lx * c + lz * s, y + ly, z - lx * s + lz * c]
      // Louvered matte-black backplate with thin MUTCD high-visibility yellow perimeter strip.
      k.centred('bevel-box', 'paint', '#c89e18', at(0, 0, -0.142), [0.54, 1.18, 0.014], 0, yaw)
      k.centred('bevel-box', 'paint', '#15171a', at(0, 0, -0.132), [0.5, 1.14, 0.018], 0, yaw)
      // 3 stacked modular signal housing compartments with bevelled seams.
      for (const dy of [0.31, 0, -0.31])
        k.centred('bevel-box', 'paint', housing, at(0, dy, 0), [0.33, 0.31, 0.27], 0, yaw)
      // Rear conduit stub & mounting hardware (mast-arm hanger clamp or post slip-fitter collar).
      if (withMastClamp) {
        k.add('cylinder', 'steel', '#52575c', at(0, 0.46, -0.02), [0.06, 0.38, 0.06])
        k.centred('bevel-box', 'steel', '#464b50', at(0, 0.84, -0.02), [0.16, 0.19, 0.22], 0, yaw)
        k.centred('cylinder6', 'steel', '#8b9196', at(-0.06, 0.84, 0.1), [0.024, 0.02, 0.024], Math.PI / 2, yaw)
        k.centred('cylinder6', 'steel', '#8b9196', at(0.06, 0.84, 0.1), [0.024, 0.02, 0.024], Math.PI / 2, yaw)
      } else {
        k.add('cylinder', 'steel', '#4a4f54', at(0, -0.58, 0), [0.145, 0.12, 0.145])
        k.add('dome', 'steel', '#4a4f54', at(0, 0.465, 0), [0.12, 0.045, 0.12])
      }

      const specs = [
        { dy: 0.31, lit: '#d91a14', dark: '#2c0f10', glow: GLOW.red },
        { dy: 0, lit: '#e08908', dark: '#2e200c', glow: GLOW.amber },
        { dy: -0.31, lit: '#14b85a', dark: '#0e2819', glow: GLOW.green }
      ] as const
      specs.forEach((sp, idx) => {
        // Recessed matte-black optical cavity backing behind the lens.
        k.centred('cylinder', 'paint', '#0d0f11', at(0, sp.dy, 0.13), [0.21, 0.014, 0.21], Math.PI / 2, yaw)
        // Stepped circular dark lens bezel collar ring (36-seg).
        k.centred('ring', 'paint', '#141619', at(0, sp.dy, 0.14), [0.228, 0.022, 0.228], Math.PI / 2, yaw)
        // 250° MUTCD cutaway tunnel sun visor projecting 0.22 m forward around the lens bezel.
        k.centred('visor', 'paint', '#16181b', at(0, sp.dy, 0.242), [0.236, 0.236, 0.225], 0, yaw)
        // Real domed Fresnel lens seated cleanly inside the bezel and behind the visor:
        // ONLY ONE lit lens per head carries material 'lamp' + glow; the other two are dark tinted unlit glass domes!
        if (idx === activeIdx) {
          k.add('dome', 'lamp', sp.lit, at(0, sp.dy, 0.136), [0.192, 0.036, 0.192], Math.PI / 2, yaw, 0, [
            sp.glow,
            phase
          ])
        } else {
          k.add('dome', 'glass', sp.dark, at(0, sp.dy, 0.135), [0.192, 0.034, 0.192], Math.PI / 2, yaw)
        }
      })
    }

    if (v === 'mast') {
      const h = jit(r, 6.25, 0.04),
        reach = jit(r, 5.5, 0.08)
      // Concrete pedestal + heavy octagonal steel base flange + 8 hex anchor bolts + handhole plate.
      k.add('cylinder', 'concrete', '#9a9790', [0, 0, 0], [0.64, 0.08, 0.64])
      k.add('cylinder8', 'steel', '#464b50', [0, 0.08, 0], [0.56, 0.045, 0.56])
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2
        k.add('cylinder6', 'steel', '#9ba1a7', [Math.cos(a) * 0.225, 0.125, Math.sin(a) * 0.225], [0.036, 0.035, 0.036])
      }
      // Tapered vertical mast pole + handhole access cover + pole finial cap.
      k.add('taper', 'steel', pole, [0, 0.12, 0], [0.32, h - 0.12, 0.32])
      k.add('dome', 'steel', '#464b50', [0, h, 0], [0.22, 0.08, 0.22])
      k.centred('bevel-box', 'steel', '#464b50', [0, 0.72, -0.15], [0.14, 0.28, 0.025])
      k.centred('cylinder6', 'steel', '#9ba1a7', [0, 0.82, -0.165], [0.018, 0.012, 0.018], Math.PI / 2)
      k.centred('cylinder6', 'steel', '#9ba1a7', [0, 0.62, -0.165], [0.018, 0.012, 0.018], Math.PI / 2)

      // Flanged bolted collar bracket at mast-arm junction + tapered horizontal cantilevered arm + end cap.
      const armBaseY = h - 0.45,
        armTipY = h - 0.22
      k.add('cylinder', 'steel', '#464b50', [0, armBaseY - 0.16, 0], [0.28, 0.36, 0.28])
      k.centred('bevel-box', 'steel', '#464b50', [-0.18, armBaseY, 0], [0.06, 0.34, 0.28])
      for (const dy of [-0.11, 0.11])
        for (const dz of [-0.09, 0.09])
          k.centred(
            'cylinder6',
            'steel',
            '#9ba1a7',
            [-0.215, armBaseY + dy, dz],
            [0.028, 0.022, 0.028],
            0,
            0,
            Math.PI / 2
          )
      k.beam('taper', 'steel', pole, [-0.18, armBaseY, 0], [-reach, armTipY, 0], 0.21)
      k.centred('dome', 'steel', '#464b50', [-reach - 0.02, armTipY, 0], [0.145, 0.05, 0.145], 0, 0, Math.PI / 2)

      // 2 signal heads suspended from the mast arm (sharing exact same active signal phase).
      const armYAt = (x: number) => armBaseY + ((armTipY - armBaseY) * (-x - 0.18)) / (reach - 0.18)
      const x1 = -reach + 0.45,
        x2 = -reach * 0.46
      head(x1, armYAt(x1) - 0.84, 0, 0, true)
      head(x2, armYAt(x2) - 0.84, 0, 0, true)
      return
    }

    // Post-mounted pedestal traffic signal.
    k.add('cylinder', 'concrete', '#9a9790', [0, 0, 0], [0.42, 0.06, 0.42])
    k.add('cylinder8', 'steel', '#464b50', [0, 0.06, 0], [0.36, 0.036, 0.36])
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4
      k.add('cylinder6', 'steel', '#9ba1a7', [Math.cos(a) * 0.14, 0.095, Math.sin(a) * 0.14], [0.028, 0.024, 0.028])
    }
    k.add('taper', 'steel', pole, [0, 0.095, 0], [0.26, 0.44, 0.26])
    k.add('taper', 'steel', pole, [0, 0.52, 0], [0.16, 2.38, 0.16])
    k.centred('bevel-box', 'steel', '#464b50', [0, 0.32, -0.115], [0.1, 0.18, 0.02])
    head(0, 3.38, 0, 0, false)
  },

  // R45: Bus stop with clear architectural glass panels, mullions, route-map vitrine, roof fascia/canopy light, slatted bench, and detailed BUS route sign.
  'bus-stop'(k, r, v) {
    const accent = pick(r, ['#1d4b82', '#1d5e37', '#a82224', '#2e4a66'])
    const routeNum = pick(r, ['14', '22', '42', '7'])
    const px = v === 'pole' ? 0 : 2.05,
      pz = v === 'pole' ? 0 : 0.48

    // Bus stop sign pole with bolted base flange, reflective double-sided BUS route blade, and eye-level schedule box.
    k.add('cylinder', 'concrete', '#9a9790', [px, 0, pz], [0.18, 0.04, 0.18])
    k.add('cylinder8', 'steel', '#52575c', [px, 0.04, pz], [0.15, 0.02, 0.15])
    k.add('cylinder', 'steel', '#878d93', [px, 0.05, pz], [0.068, 2.78, 0.068])
    k.add('dome', 'steel', '#5a6066', [px, 2.82, pz], [0.072, 0.03, 0.072])
    // Reflective BUS route sign blade (white frame + coloured header + BUS lettering + route number).
    const sy = 2.48
    k.centred('bevel-box', 'steel', '#adb2b8', [px, sy, pz + 0.042], [0.46, 0.56, 0.01])
    k.centred('bevel-box', 'paint', SIGN_WHITE, [px, sy, pz + 0.05], [0.44, 0.54, 0.008])
    k.centred('box', 'paint', accent, [px, sy + 0.125, pz + 0.056], [0.4, 0.22, 0.004])
    addSignText(k, 'BUS', [px, sy + 0.125, pz + 0.06], 0.125, 0.085, 0.025, 0.003, SIGN_WHITE)
    addSignText(k, routeNum, [px, sy - 0.12, pz + 0.058], 0.15, 0.105, 0.028, 0.003, SIGN_BLACK)
    // Eye-level timetable / schedule frame on pole.
    k.centred('bevel-box', 'steel', '#3d4247', [px, 1.48, pz + 0.048], [0.26, 0.36, 0.032])
    k.centred('box', 'paint', '#e6e2d8', [px, 1.48, pz + 0.064], [0.22, 0.31, 0.004])
    for (const dy of [0.1, 0.04, -0.02, -0.08])
      k.centred('box', 'paint', '#464b50', [px, 1.48 + dy, pz + 0.068], [0.16, 0.018, 0.003])
    if (v === 'pole') return

    const frameCol = pick(r, ['#2b3036', '#21362c', '#363b42', '#3b2b2b'])
    const trimCol = '#666c73'

    // Concrete shelter pad apron.
    k.add('bevel-box', 'concrete', '#9e9b95', [0, 0, 0], [3.6, 0.045, 1.72])

    // 4 bolted structural steel columns + 2 intermediate rear glazing mullions.
    for (const x of [-1.52, 1.52]) {
      for (const z of [-0.62, 0.52]) {
        k.add('bevel-box', 'steel', frameCol, [x, 0.045, z], [0.16, 0.025, 0.16])
        for (const [bx, bz] of [
          [-0.055, -0.055],
          [0.055, -0.055],
          [-0.055, 0.055],
          [0.055, 0.055]
        ])
          k.add('cylinder6', 'steel', '#8b9196', [x + bx, 0.07, z + bz], [0.018, 0.014, 0.018])
        k.add('cylinder', 'steel', frameCol, [x, 0.06, z], [0.088, 2.38, 0.088])
      }
    }
    for (const x of [-0.5, 0.5]) k.add('bevel-box', 'steel', trimCol, [x, 0.16, -0.62], [0.045, 2.24, 0.052])

    // Top & bottom aluminum glazing rails + glass spider clamps.
    k.centred('bevel-box', 'steel', trimCol, [0, 0.2, -0.62], [3.04, 0.045, 0.055])
    k.centred('bevel-box', 'steel', trimCol, [0, 2.32, -0.62], [3.04, 0.045, 0.055])
    k.centred('bevel-box', 'steel', trimCol, [-1.52, 0.2, -0.05], [0.055, 0.045, 1.14])
    k.centred('bevel-box', 'steel', trimCol, [-1.52, 2.32, -0.05], [0.055, 0.045, 1.14])

    // Clear tempered architectural glass panels (3 framed rear panes + 1 left side pane).
    const glassCol = '#c4d8dc'
    for (const x of [-1.01, 0, 1.01]) k.add('box', 'glass', glassCol, [x, 0.22, -0.62], [0.95, 2.08, 0.016])
    k.add('box', 'glass', glassCol, [-1.52, 0.22, -0.05], [0.016, 2.08, 1.04])

    // Right side: double-sided framed transit route-map / ad vitrine lightbox!
    const vx = 1.52
    k.centred('bevel-box', 'paint', frameCol, [vx, 1.24, -0.05], [0.13, 1.88, 1.06])
    k.centred('box', 'paint', '#e0dbd0', [vx, 1.24, -0.05], [0.138, 1.72, 0.92])
    // Stylized transit map graphic (header band + 3 coloured transit lines + station dots) on both sides.
    for (const sx of [-1, 1]) {
      const mx = vx + sx * 0.072
      k.centred('box', 'paint', accent, [mx, 1.98, -0.05], [0.004, 0.16, 0.88])
      k.centred('box', 'paint', '#b82a24', [mx, 1.52, -0.05], [0.004, 0.032, 0.72], 0.32)
      k.centred('box', 'paint', '#1e5c8a', [mx, 1.18, -0.05], [0.004, 0.032, 0.74], -0.22)
      k.centred('box', 'paint', '#276b3a', [mx, 0.86, -0.05], [0.004, 0.032, 0.68], 0.15)
      k.centred('box', 'glass', glassCol, [vx + sx * 0.078, 1.24, -0.05], [0.008, 1.76, 0.96])
    }

    // Cantilevered dark steel roof canopy with perimeter fascia, rafters, recessed gutter, skylight glazing & under-canopy night LED.
    k.centred('bevel-box', 'paint', frameCol, [0, 2.48, 0], [3.55, 0.11, 1.62], -0.03)
    k.centred('box', 'glass', '#7c8e96', [0, 2.52, 0], [3.26, 0.025, 1.32], -0.03)
    for (const x of [-1.52, -0.5, 0.5, 1.52])
      k.centred('box', 'steel', trimCol, [x, 2.43, 0], [0.055, 0.06, 1.48], -0.03)
    // Recessed under-canopy linear LED luminaire (off in daytime).
    k.centred('bevel-box', 'steel', '#2b2f33', [0, 2.415, -0.05], [1.4, 0.028, 0.14])
    k.centred('box', 'lamp', '#e2d8c5', [0, 2.404, -0.05], [1.28, 0.012, 0.09], 0, 0, 0, [GLOW.street, 0])

    // Integrated slatted cedar-and-steel passenger bench inside the shelter.
    const slatWood = pick(r, WOOD)
    for (const x of [-0.95, 0, 0.95]) {
      k.add('bevel-box', 'steel', frameCol, [x, 0.045, -0.38], [0.055, 0.41, 0.34])
      k.beam('box', 'steel', frameCol, [x, 0.45, -0.54], [x, 0.78, -0.58], 0.035)
    }
    for (const z of [-0.48, -0.38, -0.28]) k.centred('bevel-box', 'wood', slatWood, [0, 0.47, z], [2.15, 0.035, 0.082])
    for (const y of [0.62, 0.74]) k.centred('bevel-box', 'wood', slatWood, [0, y, -0.56], [2.15, 0.082, 0.028], -0.12)
  },

  'hay-bale'(k, r, v) {
    const hay = pick(r, ['#cbb068', '#c2a45a', '#b89a56', '#b59a60'])
    if (v === 'square') {
      const w = jit(r, 1.0, 0.08),
        h = jit(r, 0.45, 0.06),
        d = jit(r, 0.5, 0.06)
      k.add('bevel-box', 'hay', hay, [0, 0, 0], [w, h, d])
      if (r() < 0.4)
        k.add(
          'bevel-box',
          'hay',
          shade(hay, 0.96),
          [jit(r, 0.05, 1), h, jit(r, 0.03, 1)],
          [w, h, d],
          0,
          (r() - 0.5) * 0.4
        )
      return
    }
    const d = jit(r, 1.5, 0.08),
      w = jit(r, 1.2, 0.06)
    const wrapped = r() < 0.25
    k.lying(
      wrapped ? 'plastic' : 'hay',
      wrapped ? pick(r, ['#d8dcd4', '#2a2a2a', '#70905e']) : hay,
      [0, d / 2, 0],
      w,
      d
    )
  },

  well(k, r, v) {
    const adobe = v === 'adobe'
    const wall = adobe ? pick(r, ['#bf9870', '#b0865e']) : pick(r, ['#85807a', '#948e86', '#75706a'])
    const d = jit(r, 1.5, 0.08),
      h = jit(r, 0.8, 0.08)
    k.add('ring', adobe ? 'adobe' : 'stone', wall, [0, 0, 0], [d, h, d])
      .add('cylinder', 'stone', '#12161a', [0, h - 0.4, 0], [d * 0.78, 0.03, d * 0.78])
      .add('cylinder', 'glass', '#1d3240', [0, h - 0.35, 0], [d * 0.78, 0.02, d * 0.78])
    const wood = pick(r, adobe ? GREY_WOOD : WOOD)
    for (const s of [-1, 1]) k.add('bevel-box', 'wood', wood, [s * d * 0.45, 0, 0], [0.12, adobe ? 1.95 : 2.3, 0.12])
    k.lying('wood', wood, [0, 1.65, 0], d * 1.05, 0.1)
    k.add('cylinder', 'steel', '#6d7277', [0, 1.0, 0], [0.24, 0.24, 0.24]).add(
      'wire',
      'cable',
      '#6b5a40',
      [0, 1.24, 0],
      [0.015, 0.36, 0.015]
    )
    if (!adobe)
      for (const s of [-1, 1])
        k.centred('bevel-box', 'wood', wood, [0, 2.12, s * 0.32], [d + 0.4, 0.04, 0.82], s * 0.68)
  },

  // ---- Ticket 02: New street-clutter prop kinds (R65) ---------------------------------------------------------------

  'storm-drain'(k, r, v) {
    const iron = pick(r, ['#54565a', '#5d5b58', '#4f5256'])
    const conc = pick(r, ['#918e87', '#9c9992', '#87847d'])
    if (v === 'grate') {
      const s = jit(r, 0.76, 0.04)
      // Precast concrete collar apron + heavy cast-iron frame + recessed dark catch-basin pit.
      k.add('bevel-box', 'concrete', conc, [0, 0, 0], [s + 0.16, 0.022, s + 0.16])
      k.add('bevel-box', 'steel', iron, [0, 0.008, 0], [s, 0.026, s])
      k.add('box', 'paint', '#111315', [0, 0.016, 0], [s - 0.11, 0.018, s - 0.11])
      // 9 parallel cast-iron drainage bars + central cross divider + 4 corner lock bolts.
      const bars = 9
      for (let i = 0; i < bars; i++) {
        const bx = -((s - 0.16) / 2) + (i / (bars - 1)) * (s - 0.16)
        k.add('bevel-box', 'steel', shade(iron, 1.08), [bx, 0.022, 0], [0.026, 0.018, s - 0.12])
      }
      k.add('bevel-box', 'steel', shade(iron, 1.04), [0, 0.022, 0], [s - 0.1, 0.018, 0.04])
      for (const sx of [-1, 1])
        for (const sz of [-1, 1])
          k.add(
            'cylinder6',
            'steel',
            '#5b6066',
            [sx * (s / 2 - 0.03), 0.034, sz * (s / 2 - 0.03)],
            [0.022, 0.008, 0.022]
          )
      return
    }
    // Curb-throat combined gutter grate inlet (local +z faces roadway, -z backs into the sidewalk curb).
    const w = jit(r, 0.96, 0.04),
      d = 0.56
    // Gutter concrete apron + cast-iron gutter frame + dark interior basin cavity.
    k.add('bevel-box', 'concrete', conc, [0, 0, 0.04], [w + 0.16, 0.018, d + 0.1])
    k.add('bevel-box', 'steel', iron, [0, 0.008, 0.04], [w, 0.024, d])
    k.add('box', 'paint', '#101214', [0, 0.014, 0.04], [w - 0.12, 0.018, d - 0.12])
    // 10 parallel grate bars oriented perpendicular to gutter flow + 2 stiffening cross-bars.
    const bars = 10
    for (let i = 0; i < bars; i++) {
      const bx = -((w - 0.18) / 2) + (i / (bars - 1)) * (w - 0.18)
      k.add('bevel-box', 'steel', shade(iron, 1.08), [bx, 0.02, 0.04], [0.028, 0.016, d - 0.12])
    }
    for (const bz of [-0.08, 0.16])
      k.add('bevel-box', 'steel', shade(iron, 1.04), [0, 0.02, bz], [w - 0.1, 0.015, 0.032])

    // Raised concrete curb-throat hood behind the grate (-z side, 0.16 m curb height) with recessed open intake slot.
    k.add('bevel-box', 'concrete', conc, [0, 0, -0.34], [w + 0.24, 0.165, 0.24])
    // Side cheek walls flanking the dark curb throat opening + cast-iron lintel hood lip.
    for (const sx of [-1, 1])
      k.add('bevel-box', 'concrete', shade(conc, 0.94), [sx * (w * 0.48), 0.02, -0.24], [0.14, 0.145, 0.12])
    k.add('bevel-box', 'steel', iron, [0, 0.132, -0.22], [w + 0.04, 0.035, 0.12])
    k.add('box', 'paint', '#0f1113', [0, 0.02, -0.23], [w - 0.14, 0.115, 0.06])
    // Curbside cast-iron inspection cover plate atop the curb hood.
    k.add('bevel-box', 'steel', shade(iron, 1.05), [0, 0.165, -0.34], [0.46, 0.014, 0.16])
  },

  manhole(k, r, v) {
    const iron = pick(r, ['#595551', '#525558', '#605a54', '#4f5256'])
    if (v === 'utility') {
      // Rectangular sidewalk telecom/electric steel access vault with twin diamond-ribbed leaves.
      const w = jit(r, 0.92, 0.05),
        d = jit(r, 0.62, 0.05)
      k.add('bevel-box', 'concrete', '#928f88', [0, 0, 0], [w + 0.14, 0.018, d + 0.14])
      k.add('bevel-box', 'steel', shade(iron, 0.88), [0, 0.012, 0], [w + 0.04, 0.018, d + 0.04])
      for (const sx of [-1, 1]) {
        const lx = sx * (w * 0.25 + 0.004)
        k.add('bevel-box', 'steel', iron, [lx, 0.022, 0], [w * 0.48, 0.014, d - 0.04])
        // Raised anti-slip waffle cross-ribs on each leaf.
        for (const rz of [-0.16, 0, 0.16])
          k.add('box', 'steel', shade(iron, 1.12), [lx, 0.036, rz], [w * 0.4, 0.005, 0.022])
        // Recessed lifting handle pocket.
        k.add('box', 'paint', '#16181a', [lx, 0.032, 0], [0.06, 0.008, 0.028])
      }
      for (const sx of [-1, 1])
        for (const sz of [-1, 1])
          k.add(
            'cylinder6',
            'steel',
            '#696e74',
            [sx * (w / 2 - 0.035), 0.036, sz * (d / 2 - 0.035)],
            [0.022, 0.008, 0.022]
          )
      return
    }
    // Classic round cast-iron municipal sewer/storm manhole cover with concentric rings, radial lugs, and pick holes.
    const D = jit(r, 0.74, 0.04)
    // Subtle dark asphalt/mortar collar halo around frame.
    k.add('cylinder', 'concrete', '#545659', [0, 0, 0], [D + 0.14, 0.008, D + 0.14])
    // Cast-iron outer seating frame ring.
    k.add('ring', 'steel', shade(iron, 0.85), [0, 0.006, 0], [D + 0.05, 0.02, D + 0.05])
    // Cast-iron circular lid.
    k.add('cylinder', 'steel', iron, [0, 0.008, 0], [D - 0.04, 0.022, D - 0.04])
    // Concentric raised anti-slip tread rings + center medallion boss.
    k.add('ring', 'steel', shade(iron, 1.12), [0, 0.028, 0], [D * 0.82, 0.006, D * 0.82])
    k.add('ring', 'steel', shade(iron, 1.12), [0, 0.028, 0], [D * 0.54, 0.006, D * 0.54])
    k.add('cylinder', 'steel', shade(iron, 1.08), [0, 0.028, 0], [D * 0.24, 0.007, D * 0.24])
    // 8 radial cast tread ribs + 16 outer anti-slip cast checker lugs.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2
      k.centred(
        'box',
        'steel',
        shade(iron, 1.12),
        [Math.cos(a) * D * 0.34, 0.031, Math.sin(a) * D * 0.34],
        [D * 0.16, 0.006, 0.022],
        0,
        -a
      )
    }
    for (let i = 0; i < 16; i++) {
      const a = ((i + 0.5) / 16) * Math.PI * 2
      k.centred(
        'box',
        'steel',
        shade(iron, 1.14),
        [Math.cos(a) * D * 0.345, 0.031, Math.sin(a) * D * 0.345],
        [0.026, 0.005, 0.026],
        0,
        -a + Math.PI / 4
      )
    }
    // 2 recessed dark keyhole pick slots at opposite rim edges.
    for (const sx of [-1, 1]) k.add('box', 'paint', '#121416', [sx * D * 0.36, 0.027, 0], [0.045, 0.007, 0.022])
  },

  'street-name-sign'(k, r, v) {
    buildStreetNameSign(k, r, v !== 'single')
  },

  'speed-limit-sign'(k, r, v) {
    buildSpeedLimitSign(k, r, v)
  },

  'curbside-bin'(k, r, v) {
    if (v === 'recycling') {
      buildCurbsideBin(k, r, ['#3c5468', '#425b70', '#374d60'], '#384f62')
      return
    }
    if (v === 'compost') {
      buildCurbsideBin(k, r, ['#324938', '#38513e', '#2d4232'], '#2e4434')
      return
    }
    buildCurbsideBin(k, r, ['#3c4045', '#363a3f', '#43474c'], '#34383d')
  },

  'hedge-block'(k, r, v, p) {
    const L = Math.max(0.8, p.length ?? 2.5)
    const natural = v === 'natural'
    const h = jit(r, natural ? 1.32 : 1.12, 0.07)
    const d = jit(r, natural ? 0.92 : 0.72, 0.06)
    const baseGreen = pick(r, FOLIAGE_GREENS)

    // Recessed woody basal stem core + narrow interior shadow volume completely enclosed by outer leafy foliage clusters.
    k.add('bevel-box', 'wood', '#2d241c', [0, 0, 0], [L * 0.78, 0.11, d * 0.32])
    k.add('bevel-box', 'foliage', shade(baseGreen, 0.58), [0, 0.08, 0], [L * 0.84, h * 0.78, d * 0.54])

    // Densely packed organic bumpy foliage clusters forming a continuous leafy hedge wall, ends, and crown.
    const cols = Math.max(4, Math.round(L / (natural ? 0.32 : 0.28)))
    const rows = 3
    for (let ix = 0; ix < cols; ix++) {
      const fx = -L * 0.45 + ((ix + 0.5) / cols) * (L * 0.9)
      for (let iy = 0; iy < rows; iy++) {
        for (const sz of [-1, 1]) {
          const yBase = 0.08 + (iy / rows) * (h * 0.66)
          const cw = jit(r, natural ? 0.64 : 0.56, 0.16)
          const ch = jit(r, natural ? 0.54 : 0.46, 0.15)
          const cd = jit(r, natural ? 0.56 : 0.46, 0.14)
          const col = shade(pick(r, FOLIAGE_GREENS), 0.84 + (iy / rows) * 0.22 + r() * 0.12, (r() - 0.5) * 0.025)
          k.add(
            'foliage',
            'foliage',
            col,
            [fx + (r() - 0.5) * 0.08, yBase + (r() - 0.5) * 0.05, sz * (d * 0.24) + (r() - 0.5) * 0.05],
            [cw, ch, cd],
            (r() - 0.5) * 0.35,
            r() * Math.PI * 2,
            (r() - 0.5) * 0.35
          )
        }
      }
      // Top crown clusters along ridge.
      const topCol = shade(pick(r, FOLIAGE_GREENS), 1.0 + r() * 0.14, (r() - 0.5) * 0.03)
      k.add(
        'foliage',
        'foliage',
        topCol,
        [
          fx + (r() - 0.5) * 0.08,
          h - (natural ? 0.34 : 0.28) + (r() - 0.5) * (natural ? 0.09 : 0.025),
          (r() - 0.5) * 0.1
        ],
        [jit(r, natural ? 0.66 : 0.58, 0.14), jit(r, natural ? 0.44 : 0.34, 0.14), jit(r, d * 0.9, 0.1)],
        (r() - 0.5) * 0.25,
        r() * Math.PI * 2,
        (r() - 0.5) * 0.25
      )
    }
    // End-cap clusters so the left/right hedge ends are equally lush and leafy.
    for (const sx of [-1, 1])
      for (let iy = 0; iy < 2; iy++)
        k.add(
          'foliage',
          'foliage',
          shade(pick(r, FOLIAGE_GREENS), 0.9 + iy * 0.12),
          [sx * (L * 0.44), 0.14 + iy * (h * 0.38), (r() - 0.5) * 0.08],
          [0.44, h * 0.48, d * 0.82],
          0,
          r() * Math.PI * 2,
          0
        )
  },

  'garden-bed'(k, r, v, p) {
    const L = Math.max(1.2, p.length ?? 2.4)
    const D = jit(r, 1.08, 0.08)
    const wallH = v === 'timber' ? 0.28 : v === 'stone' ? 0.26 : 0.24

    // Raised perimeter edging border (timber sleepers, dry-stack stone blocks, or running-bond clay bricks).
    if (v === 'timber') {
      const timber = pick(r, WOOD)
      const th = wallH / 2
      for (let tier = 0; tier < 2; tier++) {
        const y = tier * th
        for (const sz of [-1, 1]) {
          const tc = shade(timber, 0.9 + r() * 0.18)
          k.add('bevel-box', 'wood', tc, [0, y, sz * (D / 2 - 0.055)], [L, th, 0.11])
        }
        for (const sx of [-1, 1]) {
          const tc = shade(timber, 0.88 + r() * 0.18)
          k.add('bevel-box', 'wood', tc, [sx * (L / 2 - 0.055), y, 0], [0.11, th, D - 0.22])
        }
      }
      // Corner galvanized landscape spikes.
      for (const sx of [-1, 1])
        for (const sz of [-1, 1])
          k.add(
            'cylinder',
            'steel',
            '#737980',
            [sx * (L / 2 - 0.055), wallH, sz * (D / 2 - 0.055)],
            [0.022, 0.012, 0.022]
          )
    } else {
      const isBrick = v === 'brick'
      const mat: PropMaterialId = isBrick ? 'adobe' : 'stone'
      const palette = isBrick
        ? ['#7d3d2d', '#6e3426', '#8a4533', '#75392a']
        : ['#87837b', '#79756e', '#948f87', '#6f6c66']
      const courseH = wallH / 2
      const unitL = isBrick ? 0.22 : 0.34
      for (let tier = 0; tier < 2; tier++) {
        const y = tier * courseH
        const stagger = tier * unitL * 0.45
        const nx = Math.max(3, Math.round(L / unitL))
        const bw = L / nx
        for (const sz of [-1, 1]) {
          for (let i = 0; i < nx; i++) {
            const bx = -L / 2 + (i + 0.5) * bw + (i > 0 && i < nx - 1 ? stagger % (bw * 0.35) : 0)
            k.add(
              'bevel-box',
              mat,
              shade(pick(r, palette), 0.9 + r() * 0.2),
              [bx, y, sz * (D / 2 - 0.065) + (r() - 0.5) * 0.008],
              [bw * 0.96, courseH * (0.95 + r() * 0.05), 0.13 + (r() - 0.5) * 0.01]
            )
          }
        }
        const nz = Math.max(2, Math.round((D - 0.24) / unitL))
        const bd = (D - 0.26) / nz
        for (const sx of [-1, 1]) {
          for (let i = 0; i < nz; i++) {
            const bz = -(D - 0.26) / 2 + (i + 0.5) * bd
            k.add(
              'bevel-box',
              mat,
              shade(pick(r, palette), 0.9 + r() * 0.2),
              [sx * (L / 2 - 0.065) + (r() - 0.5) * 0.008, y, bz],
              [0.13 + (r() - 0.5) * 0.01, courseH * (0.95 + r() * 0.05), bd * 0.96]
            )
          }
        }
      }
    }

    // Mounded dark loamy mulch / topsoil bed inside the border.
    const soilCol = pick(r, ['#2e2219', '#36291e', '#291e16'])
    k.add('bevel-box', 'soil', soilCol, [0, 0.02, 0], [L - 0.2, wallH - 0.03, D - 0.2])
    k.add('dome', 'soil', shade(soilCol, 1.08), [0, wallH - 0.04, 0], [L - 0.26, 0.1, D - 0.26])

    // Layered ornamental shrubs, perennials, and muted realistic flower clusters.
    const flowerPalette = pick(r, [
      ['#6e5a8c', '#826da0', '#c9c2b2'], // lavender & cream
      ['#b05a26', '#bf9c34', '#c9c2b2'], // marigold & gold
      ['#994858', '#b56e7c', '#d0c8b8'] // dusty rose & white
    ])
    const plants = Math.max(7, Math.round(L * 4.2))
    for (let i = 0; i < plants; i++) {
      const px = -L * 0.38 + ((i + 0.5) / plants) * (L * 0.76) + (r() - 0.5) * 0.12
      const pz = (i % 2 === 0 ? 1 : -1) * (0.1 + r() * (D * 0.2))
      const isShrub = i % 3 === 1
      const pw = jit(r, isShrub ? 0.52 : 0.38, 0.18)
      const ph = jit(r, isShrub ? 0.44 : 0.28, 0.2)
      const leafCol = shade(pick(r, FOLIAGE_GREENS), 0.92 + r() * 0.22, (r() - 0.5) * 0.03)
      k.add(
        'foliage',
        'foliage',
        leafCol,
        [px, wallH - 0.04, pz],
        [pw, ph, jit(r, pw, 0.15)],
        (r() - 0.5) * 0.25,
        r() * Math.PI * 2,
        (r() - 0.5) * 0.25
      )
      // Muted blossom tufts perched organically on non-shrub perennials.
      if (!isShrub && r() < 0.85) {
        const blooms = 3 + Math.floor(r() * 3)
        for (let b = 0; b < blooms; b++) {
          const a = (b / blooms) * Math.PI * 2 + r() * 0.8
          const rad = pw * (0.14 + r() * 0.18)
          k.add(
            'foliage',
            'foliage',
            pick(r, flowerPalette),
            [px + Math.cos(a) * rad, wallH + ph * 0.58 + r() * 0.05, pz + Math.sin(a) * rad],
            [0.088, 0.078, 0.088],
            0,
            r() * Math.PI * 2,
            0
          )
        }
      }
    }
  }
}
