import { mulberry32 } from 'threejs-scatter'
import type { LeafShape, LeafStyle } from './species.ts'

/** RGBA8 pixels of a procedurally drawn leaf card; row 0 is the bottom (v = 0, where the card attaches). */
export interface LeafImage {
  /** RGBA, 4 bytes per pixel. RGB is botanical detail (multiplied by the leaf vertex colour), A is coverage. */
  data: Uint8Array
  /** Tangent-space normal map RGBA8 (`RGB = 0.5 + 0.5 * n`, `A = 255`), dilated across transparent borders. */
  normalData: Uint8Array
  /** Surface map RGBA8: `R` = roughness (0..1), `G` = thickness (0..1), `B` = ridge/height AO (0..1), `A = 255`. */
  surfaceData: Uint8Array
  /** Width and height in pixels. */
  size: number
}

/**
 * Full GLB-ready PBR texture set for a leaf card.
 * - `albedo`: RGBA8 botanical detail + edge-dilated colour (halo-free mipmaps) and soft-ramped alpha mask.
 * - `normal`: RGBA8 OpenGL tangent-space normal map (midrib, lateral veins, blade cupping, rounded twigs).
 * - `metallicRoughness`: RGBA8 glTF ORM map (R = overlap/crevice AO, G = waxy cuticle roughness, B = 0 metallic).
 * - `transmission`: RGBA8 translucency mask (R = G = B = A = thin-lamina transmission weight; 0 on woody stems).
 *   Carries both glTF `KHR_materials_transmission` (reads R) and `KHR_materials_diffuse_transmission` (reads A).
 */
export interface LeafPBRTextures {
  albedo: LeafImage
  normal: LeafImage
  metallicRoughness: LeafImage
  transmission: LeafImage
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0 || 1))
  return t * t * (3 - 2 * t)
}

/** Fast deterministic 2D hash in [0, 1). */
function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth 2D value noise in [0, 1]. */
function noise2(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const tx = x - x0
  const ty = y - y0
  const sx = tx * tx * (3 - 2 * tx)
  const sy = ty * ty * (3 - 2 * ty)
  const n00 = hash2(x0, y0, seed)
  const n10 = hash2(x0 + 1, y0, seed)
  const n01 = hash2(x0, y0 + 1, seed)
  const n11 = hash2(x0 + 1, y0 + 1, seed)
  const nx0 = n00 + (n10 - n00) * sx
  const nx1 = n01 + (n11 - n01) * sx
  return nx0 + (nx1 - nx0) * sy
}

/** Signed distance (negative inside) from p to a capsule a→b of radius r, plus parametric t in [0, 1]. */
function capsuleT(px: number, py: number, ax: number, ay: number, bx: number, by: number, r: number): [number, number] {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy || 1
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
  return [Math.hypot(px - ax - dx * t, py - ay - dy * t) - r, t]
}

type BladeKind = 'broad' | 'oak' | 'maple' | 'beech' | 'birch' | 'apple' | 'cypressScale' | 'fern'

interface Blade {
  kind: BladeKind
  ox: number
  oy: number
  ax: number
  ay: number
  length: number
  width: number
  shade: number
  warmth: number
  seed: number
  minU: number
  maxU: number
  minV: number
  maxV: number
}

interface Stroke {
  ax: number
  ay: number
  bx: number
  by: number
  r0: number
  r1: number
  shade: number
  woody: boolean
  minU: number
  maxU: number
  minV: number
  maxV: number
}

function makeBlade(
  kind: BladeKind,
  ox: number,
  oy: number,
  angle: number,
  length: number,
  width: number,
  shade: number,
  warmth: number,
  seed: number
): Blade {
  const ax = Math.sin(angle)
  const ay = Math.cos(angle)
  const px = ay
  const py = -ax
  const pad = 0.032
  let minU: number
  let maxU: number
  let minV: number
  let maxV: number
  if (kind === 'maple') {
    // Palmate 5-lobed leaf reaches forward ~length, sideways ~0.78*width, and slightly behind petiole.
    const fwd = length * 1.05
    const back = length * 0.35
    const side = width * 0.85
    const xs = [
      ox - ax * back - px * side,
      ox - ax * back + px * side,
      ox + ax * fwd - px * side,
      ox + ax * fwd + px * side
    ]
    const ys = [
      oy - ay * back - py * side,
      oy - ay * back + py * side,
      oy + ay * fwd - py * side,
      oy + ay * fwd + py * side
    ]
    minU = Math.min(...xs) - pad
    maxU = Math.max(...xs) + pad
    minV = Math.min(...ys) - pad
    maxV = Math.max(...ys) + pad
  } else {
    const hw = width * 0.56
    const xs = [ox - px * hw, ox + px * hw, ox + ax * length - px * hw, ox + ax * length + px * hw]
    const ys = [oy - py * hw, oy + py * hw, oy + ay * length - py * hw, oy + ay * length + py * hw]
    minU = Math.min(...xs) - pad
    maxU = Math.max(...xs) + pad
    minV = Math.min(...ys) - pad
    maxV = Math.max(...ys) + pad
  }
  return { kind, ox, oy, ax, ay, length, width, shade, warmth, seed, minU, maxU, minV, maxV }
}

function makeStroke(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r0: number,
  r1: number,
  shade: number,
  woody: boolean
): Stroke {
  const r = Math.max(r0, r1) + 0.03
  return {
    ax,
    ay,
    bx,
    by,
    r0,
    r1,
    shade,
    woody,
    minU: Math.min(ax, bx) - r,
    maxU: Math.max(ax, bx) + r,
    minV: Math.min(ay, by) - r,
    maxV: Math.max(ay, by) + r
  }
}

interface BladeEval {
  d: number
  height: number
  r: number
  g: number
  b: number
  rough: number
  trans: number
}

/** Evaluates a single botanical leaf blade's SDF, heightfield relief, albedo detail, roughness and translucency. */
function evalBlade(u: number, v: number, l: Blade, currentBestD: number): BladeEval | null {
  const rx = u - l.ox
  const ry = v - l.oy
  const y = rx * l.ax + ry * l.ay
  const x = rx * l.ay - ry * l.ax
  const L = l.length
  const W = l.width

  if (l.kind === 'maple') {
    // Palmate 5-lobed maple leaf: 5 pointed, coarsed-serrated lobes radiating from (0, 0.14*L).
    const cx = 0
    const cy = 0.15 * L
    const px = x - cx
    const py = y - cy
    // [angleRad, lobeLenFrac, lobeHalfWidthFrac]
    const lobes: readonly [number, number, number][] = [
      [0, 0.86, 0.28],
      [0.82, 0.72, 0.25],
      [-0.82, 0.72, 0.25],
      [1.68, 0.42, 0.19],
      [-1.68, 0.42, 0.19]
    ]
    let d = Infinity
    let vein = 0
    let subVein = 0
    let bestT = 0
    let bestEdge = 1
    for (let k = 0; k < lobes.length; k++) {
      const [ang, lf, wf] = lobes[k]
      const sa = Math.sin(ang)
      const ca = Math.cos(ang)
      const ly = px * sa + py * ca
      const lx = px * ca - py * sa
      const len = L * lf
      const t = ly / len
      const tc = clamp01(t)
      // Pointed maple lobe envelope with coarse pointed marginal teeth.
      const env = Math.sin(Math.PI * tc ** 0.78) ** 0.72
      const teeth =
        k < 3
          ? 0.86 + 0.16 * Math.abs(Math.sin(tc * Math.PI * 4.5 + 0.3)) * smoothstep(0.18, 0.4, tc)
          : 0.92 + 0.08 * Math.sin(tc * Math.PI * 3)
      const hw = W * wf * env * teeth
      const ld = Math.max(Math.abs(lx) - hw, -ly - 0.04 * L, ly - len)
      // Smooth union blends lobe bases seamlessly without pinching the palm.
      if (d === Infinity) {
        d = ld
      } else {
        const kSmooth = 0.032 * L
        const h = clamp01(0.5 + (0.5 * (d - ld)) / kSmooth)
        d = d * (1 - h) + ld * h - kSmooth * h * (1 - h)
      }
      if (t > -0.05 && t < 0.96) {
        const distMain = Math.abs(lx) / Math.max(0.004, L * 0.022 * (1 - 0.6 * tc))
        vein = Math.max(vein, 1 - smoothstep(0.3, 1.35, distMain))
        if (Math.abs(lx) < hw * 1.15) {
          const lateral = Math.cos((ly - Math.abs(lx) * 1.15) * (62 / L))
          subVein = Math.max(subVein, smoothstep(0.68, 0.98, lateral) * (1 - tc * 0.35))
        }
      }
      if (ld < d + 0.02 * L) {
        bestT = tc
        bestEdge = clamp01(Math.abs(lx) / Math.max(hw, 1e-4))
      }
    }
    // Slight palm union disc around the petiole attachment.
    const palmD = Math.hypot(px, py - 0.04 * L) - 0.17 * L
    d = Math.min(d, palmD)
    if (d >= 0 && d >= currentBestD && !(currentBestD < 0 && d < 0.022)) return null

    const cell = noise2(u * 42 + l.seed, v * 42 + l.seed * 1.7, 17)
    const mottle = noise2(u * 11 + l.seed * 0.3, v * 11 + l.seed * 0.9, 31)
    const cup = 1 - 0.35 * bestEdge * bestEdge
    const height = 0.45 + 0.25 * cup + 0.22 * vein + 0.08 * subVein + (cell - 0.5) * 0.06
    const tone = l.shade * (0.82 + 0.16 * (1 - bestEdge * 0.65) + (mottle - 0.5) * 0.14 + (cell - 0.5) * 0.06)
    const r = tone * (1 + l.warmth * 0.08 + vein * 0.12 + subVein * 0.03)
    const g = tone * (1 + vein * 0.14 + subVein * 0.04)
    const b = tone * (0.94 - l.warmth * 0.08 + vein * 0.02)
    const rough = 0.56 + 0.08 * bestEdge + 0.1 * vein + (cell - 0.5) * 0.06
    const trans = clamp01(0.9 - vein * 0.62 - subVein * 0.18 - bestT * 0.08)
    return { d, height, r, g, b, rough, trans }
  }

  // Fast local-frame reject before expensive trig / noise.
  const maxReach = 0.03
  if (y < -maxReach || y > L + maxReach || Math.abs(x) > W * 0.58 + maxReach) return null

  const t = y / L
  const tc = clamp01(t)
  let hw = 0
  let vein = 0
  let subVein = 0
  let pleat = 0

  if (l.kind === 'oak') {
    // Pinnately deeply lobed oak leaf: narrow wedge base, widest at t ~ 0.64, rounded lobes & sinuses.
    const env = Math.sin(Math.PI * tc ** 0.72) ** 0.65 * (0.72 + 0.38 * tc)
    const asym = x >= 0 ? 0 : 0.45
    const lobeWave = Math.sin(tc * Math.PI * 5.2 - 0.55 + asym)
    const lobeAmp = smoothstep(0.08, 0.26, tc) * (1 - smoothstep(0.86, 0.99, tc))
    const lobes = 1 - lobeAmp * 0.38 * (0.5 - 0.5 * lobeWave)
    hw = W * 0.5 * env * lobes
  } else if (l.kind === 'beech') {
    // Pointed elliptic-ovate beech leaf with crisp marginal teeth and strongly parallel pleated lateral veins.
    const env = Math.sin(Math.PI * tc ** 0.88) ** 0.75
    const teeth = 0.92 + 0.08 * Math.sin(tc * Math.PI * 18) * smoothstep(0.12, 0.25, tc) * (1 - smoothstep(0.88, 1, tc))
    hw = W * 0.5 * env * teeth
  } else if (l.kind === 'birch') {
    // Deltoid / rhombic-ovate birch leaf: broad wedge base (widest around t = 0.32), acuminate tip, doubly serrated.
    const baseRise = smoothstep(0, 0.3, tc)
    const tipTaper = Math.max(0, 1 - Math.max(0, (tc - 0.26) / 0.74)) ** 1.25
    const env = (0.15 + 0.85 * baseRise) * tipTaper * (tc < 0.3 ? Math.sin((tc / 0.3) * (Math.PI * 0.5)) ** 0.75 : 1)
    const dblSerr =
      0.9 +
      (0.065 * Math.sin(tc * Math.PI * 16) + 0.035 * Math.sin(tc * Math.PI * 32)) *
        smoothstep(0.14, 0.28, tc) *
        (1 - smoothstep(0.86, 0.98, tc))
    hw = W * 0.5 * Math.max(0, env) * dblSerr
  } else if (l.kind === 'apple') {
    // Broad elliptic-ovate orchard apple leaf with rounded base, fine crenate-serrate teeth, soft textured veins.
    const env = Math.sin(Math.PI * tc ** 0.82) ** 0.68
    const teeth = 0.94 + 0.06 * Math.abs(Math.sin(tc * Math.PI * 14)) * smoothstep(0.1, 0.25, tc)
    hw = W * 0.5 * env * teeth
  } else if (l.kind === 'cypressScale') {
    // Soft rounded-tip Cupressus scale-leaf frondlet with fine imbricated scale texture (never sharp spiky needles).
    const env = Math.sin(Math.PI * tc ** 0.5) ** 0.42 * (0.82 + 0.18 * (1 - tc))
    const scales = 0.86 + 0.14 * Math.abs(Math.sin(tc * Math.PI * 11 + (x >= 0 ? 0 : 0.8)))
    hw = W * 0.5 * env * scales
  } else if (l.kind === 'fern') {
    const env = Math.sin(Math.PI * tc) ** 0.7
    const lobes = 0.62 + 0.38 * Math.abs(Math.sin(tc * 22))
    hw = W * 0.5 * env * lobes
  } else {
    // Generic broadleaf with subtle organic teeth and pinnate veins.
    const env = Math.sin(Math.PI * tc ** 0.84) ** 0.7
    const teeth = 0.94 + 0.06 * Math.sin(tc * Math.PI * 15) * smoothstep(0.12, 0.28, tc)
    hw = W * 0.5 * env * teeth
  }

  const d = Math.max(Math.abs(x) - hw, -y, y - L)
  if (d >= 0 && d >= currentBestD && !(currentBestD < 0 && d < 0.022)) return null

  if (l.kind === 'oak') {
    const asym = x >= 0 ? 0 : 0.45
    const midW = 0.018 * L * (1 - 0.55 * tc)
    vein = 1 - smoothstep(0.4, 1.4, Math.abs(x) / Math.max(0.0025, midW))
    const vPhase = Math.sin((tc * 5.2 - (Math.abs(x) / Math.max(W * 0.48, 1e-4)) * 0.9 - 0.2 + asym) * Math.PI)
    subVein = smoothstep(0.75, 0.99, vPhase) * smoothstep(0.06, 0.2, tc) * (1 - smoothstep(0.85, 0.98, tc))
  } else if (l.kind === 'beech') {
    const midW = 0.015 * L * (1 - 0.5 * tc)
    vein = 1 - smoothstep(0.4, 1.35, Math.abs(x) / Math.max(0.002, midW))
    const herring = Math.cos((y - Math.abs(x) * 1.35) * (58 / L))
    pleat = herring * 0.14 * smoothstep(0.05, 0.2, tc) * (1 - smoothstep(0.85, 0.98, tc))
    subVein = smoothstep(0.74, 0.98, herring) * smoothstep(0.06, 0.18, tc)
  } else if (l.kind === 'birch') {
    const midW = 0.016 * L * (1 - 0.6 * tc)
    vein = 1 - smoothstep(0.35, 1.3, Math.abs(x) / Math.max(0.002, midW))
    subVein = smoothstep(0.76, 0.98, Math.cos((y - Math.abs(x) * 1.1) * (46 / L)))
  } else if (l.kind === 'apple') {
    const midW = 0.017 * L * (1 - 0.5 * tc)
    vein = 1 - smoothstep(0.4, 1.4, Math.abs(x) / Math.max(0.002, midW))
    subVein = smoothstep(0.72, 0.98, Math.cos((y - Math.abs(x) * 1.25) * (50 / L)))
  } else if (l.kind === 'cypressScale') {
    vein = 1 - smoothstep(0.3, 1.2, Math.abs(x) / Math.max(0.003, W * 0.14))
    subVein = smoothstep(0.5, 0.95, Math.sin(tc * Math.PI * 18 - Math.abs(x) * 40)) * 0.5
  } else if (l.kind === 'fern') {
    vein = 1 - smoothstep(0.3, 1.2, Math.abs(x) / Math.max(0.002, W * 0.09))
  } else {
    const midW = 0.016 * L * (1 - 0.55 * tc)
    vein = 1 - smoothstep(0.4, 1.35, Math.abs(x) / Math.max(0.002, midW))
    subVein = smoothstep(0.75, 0.98, Math.cos((y - Math.abs(x) * 1.2) * (54 / L)))
  }

  const edge = clamp01(Math.abs(x) / Math.max(hw, 1e-4))
  const cell = noise2(u * 44 + l.seed, v * 44 + l.seed * 1.3, 23)
  const mottle = noise2(u * 12 + l.seed * 0.4, v * 12 + l.seed * 0.7, 41)

  const cup = 1 - 0.42 * edge * edge
  const arch = Math.sin(Math.PI * tc) * 0.16
  const height = 0.4 + 0.24 * cup + arch + 0.2 * vein + 0.09 * subVein + pleat + (cell - 0.5) * 0.06

  // Natural botanical shading: slightly brighter towards midrib & tip, subtle chlorophyll mottling.
  const tipGlow = 0.94 + 0.08 * tc
  const tone =
    l.shade * tipGlow * (0.8 + 0.19 * (1 - edge * 0.6) + (mottle - 0.5) * 0.14 + (cell - 0.5) * 0.06 + pleat * 0.35)
  const r = tone * (1 + l.warmth * 0.09 + vein * 0.13 + subVein * 0.04)
  const g = tone * (1 + vein * 0.15 + subVein * 0.05)
  const b = tone * (0.93 - l.warmth * 0.09 + vein * 0.02)
  const baseRough =
    l.kind === 'oak'
      ? 0.54
      : l.kind === 'beech'
        ? 0.55
        : l.kind === 'birch'
          ? 0.58
          : l.kind === 'apple'
            ? 0.6
            : l.kind === 'cypressScale'
              ? 0.64
              : 0.56
  const rough = clamp01(baseRough + 0.08 * edge + 0.1 * vein + (cell - 0.5) * 0.08)
  const baseTrans = l.kind === 'cypressScale' ? 0.65 : l.kind === 'oak' ? 0.8 : 0.92
  const trans = clamp01(baseTrans - vein * 0.65 - subVein * 0.18 - (1 - tc) * 0.08)
  return { d, height, r, g, b, rough, trans }
}

/** Builds the deterministic twig + leaf layout for `shape`. */
function buildLayout(shape: LeafShape | LeafStyle): { blades: Blade[]; strokes: Stroke[] } {
  const key = shape === 'default' ? 'broad' : shape
  const rand = mulberry32(0x1eaf + key.length * 37 + key.charCodeAt(0) * 13)
  const blades: Blade[] = []
  const strokes: Stroke[] = []

  if (key === 'maple') {
    // Multi-branched woody maple spray with 15 realistic-scale 5-lobed palmate maple leaves.
    strokes.push(makeStroke(0.5, 0.02, 0.5, 0.72, 0.0085, 0.004, 0.48, true))
    strokes.push(makeStroke(0.5, 0.22, 0.24, 0.48, 0.0055, 0.003, 0.48, true))
    strokes.push(makeStroke(0.5, 0.26, 0.76, 0.52, 0.0055, 0.003, 0.48, true))
    strokes.push(makeStroke(0.5, 0.46, 0.29, 0.72, 0.0045, 0.0025, 0.48, true))
    strokes.push(makeStroke(0.5, 0.48, 0.71, 0.74, 0.0045, 0.0025, 0.48, true))
    const specs: readonly [number, number, number, number, number][] = [
      [0.42, 0.18, -1.18, 0.19, 0.78],
      [0.58, 0.2, 1.15, 0.19, 0.8],
      [0.34, 0.34, -1.25, 0.2, 0.83],
      [0.66, 0.36, 1.22, 0.2, 0.84],
      [0.24, 0.46, -0.72, 0.21, 0.88],
      [0.76, 0.5, 0.74, 0.21, 0.89],
      [0.46, 0.35, -0.22, 0.19, 0.85],
      [0.54, 0.42, 0.3, 0.2, 0.87],
      [0.36, 0.58, -0.95, 0.2, 0.9],
      [0.64, 0.6, 0.92, 0.2, 0.91],
      [0.29, 0.7, -0.45, 0.19, 0.94],
      [0.71, 0.72, 0.46, 0.19, 0.95],
      [0.45, 0.64, -0.18, 0.21, 0.96],
      [0.56, 0.67, 0.22, 0.2, 0.97],
      [0.5, 0.72, 0.03, 0.21, 1.02]
    ]
    for (let k = 0; k < specs.length; k++) {
      const [ox, oy, ang, len, sh] = specs[k]
      const a = ang + (rand() - 0.5) * 0.16
      const px = ox + Math.sin(a) * 0.03
      const py = oy + Math.cos(a) * 0.03
      strokes.push(makeStroke(ox, oy, px, py, 0.0038, 0.0024, 0.5, true))
      blades.push(
        makeBlade('maple', px, py, a, len, len * 0.98, sh + (rand() - 0.5) * 0.08, rand() * 2 - 1, k * 19 + 7)
      )
    }
  } else if (key === 'oak') {
    // Multi-forked oak twig spray with 21 realistic-scale deeply pinnately-lobed oak leaves anchored right to v = 0.
    strokes.push(makeStroke(0.5, 0.0, 0.49, 0.42, 0.011, 0.0065, 0.48, true))
    strokes.push(makeStroke(0.49, 0.42, 0.51, 0.78, 0.0065, 0.0038, 0.48, true))
    strokes.push(makeStroke(0.49, 0.2, 0.24, 0.48, 0.0062, 0.0032, 0.48, true))
    strokes.push(makeStroke(0.5, 0.26, 0.76, 0.54, 0.0062, 0.0032, 0.48, true))
    strokes.push(makeStroke(0.5, 0.5, 0.3, 0.74, 0.0046, 0.0028, 0.48, true))
    strokes.push(makeStroke(0.5, 0.54, 0.7, 0.76, 0.0046, 0.0028, 0.48, true))
    const specs: readonly [number, number, number, number, number][] = [
      [0.49, 0.08, -1.08, 0.2, 0.76],
      [0.5, 0.1, 1.06, 0.2, 0.78],
      [0.49, 0.17, -1.18, 0.21, 0.8],
      [0.5, 0.2, 1.14, 0.21, 0.82],
      [0.37, 0.34, -1.24, 0.22, 0.84],
      [0.63, 0.38, 1.2, 0.22, 0.86],
      [0.29, 0.44, -0.84, 0.22, 0.87],
      [0.24, 0.49, -0.32, 0.2, 0.9],
      [0.71, 0.48, 0.86, 0.22, 0.88],
      [0.76, 0.54, 0.34, 0.2, 0.91],
      [0.48, 0.34, -0.38, 0.22, 0.86],
      [0.52, 0.4, 0.44, 0.22, 0.89],
      [0.4, 0.58, -1.04, 0.21, 0.91],
      [0.6, 0.62, 1.0, 0.21, 0.92],
      [0.33, 0.68, -0.62, 0.21, 0.94],
      [0.3, 0.73, -0.14, 0.19, 0.96],
      [0.67, 0.7, 0.64, 0.21, 0.95],
      [0.7, 0.75, 0.16, 0.19, 0.97],
      [0.49, 0.6, -0.26, 0.22, 0.96],
      [0.52, 0.68, 0.28, 0.21, 0.99],
      [0.51, 0.75, -0.04, 0.2, 1.04]
    ]
    for (let k = 0; k < specs.length; k++) {
      const [ox, oy, ang, len, sh] = specs[k]
      const a = ang + (rand() - 0.5) * 0.16
      strokes.push(makeStroke(ox, oy, ox + Math.sin(a) * 0.028, oy + Math.cos(a) * 0.028, 0.0038, 0.0024, 0.52, true))
      blades.push(
        makeBlade(
          'oak',
          ox + Math.sin(a) * 0.02,
          oy + Math.cos(a) * 0.02,
          a,
          len,
          len * 0.62,
          sh + (rand() - 0.5) * 0.09,
          rand() * 2 - 1,
          k * 23 + 3
        )
      )
    }
  } else if (key === 'beech') {
    // Forked zig-zag beech branchlet with 22 realistic-scale alternating pleated oval leaves.
    const twigs: readonly [number, number, number, number, number][] = [
      [0.5, 0.04, 0.5, 0.84, 9],
      [0.49, 0.22, 0.23, 0.58, 5],
      [0.51, 0.28, 0.77, 0.62, 5],
      [0.49, 0.5, 0.32, 0.78, 3]
    ]
    strokes.push(makeStroke(0.5, 0.02, 0.49, 0.44, 0.008, 0.005, 0.5, true))
    strokes.push(makeStroke(0.49, 0.44, 0.51, 0.84, 0.005, 0.0028, 0.5, true))
    strokes.push(makeStroke(0.49, 0.22, 0.23, 0.58, 0.0048, 0.0025, 0.5, true))
    strokes.push(makeStroke(0.51, 0.28, 0.77, 0.62, 0.0048, 0.0025, 0.5, true))
    strokes.push(makeStroke(0.49, 0.5, 0.32, 0.78, 0.0038, 0.0022, 0.5, true))
    let idxB = 0
    for (const [x0, y0, x1, y1, n] of twigs) {
      const baseA = Math.atan2(x1 - x0, y1 - y0)
      for (let k = 0; k < n; k++) {
        const t = (k + 0.3) / n
        const ox = x0 + (x1 - x0) * t
        const oy = y0 + (y1 - y0) * t
        const side = k % 2 ? 1 : -1
        const a = baseA + side * (0.88 - t * 0.36) + (rand() - 0.5) * 0.16
        const len = (0.19 - t * 0.03) * (0.9 + rand() * 0.18)
        strokes.push(makeStroke(ox, oy, ox + Math.sin(a) * 0.022, oy + Math.cos(a) * 0.022, 0.003, 0.002, 0.52, true))
        blades.push(
          makeBlade(
            'beech',
            ox + Math.sin(a) * 0.016,
            oy + Math.cos(a) * 0.016,
            a,
            len,
            len * 0.58,
            0.82 + t * 0.2 + (rand() - 0.5) * 0.09,
            rand() * 2 - 1,
            ++idxB * 17 + 11
          )
        )
      }
    }
    blades.push(makeBlade('beech', 0.51, 0.8, 0.04, 0.16, 0.095, 1.04, 0.2, 199))
  } else if (shape === 'birch') {
    // Graceful multi-forked dark-brown birch spray with 29 fine small deltoid doubly-serrated leaves.
    strokes.push(makeStroke(0.5, 0.02, 0.49, 0.46, 0.0068, 0.0042, 0.42, true))
    strokes.push(makeStroke(0.49, 0.46, 0.51, 0.86, 0.0042, 0.0024, 0.42, true))
    strokes.push(makeStroke(0.49, 0.18, 0.22, 0.52, 0.0042, 0.0022, 0.42, true))
    strokes.push(makeStroke(0.5, 0.24, 0.78, 0.58, 0.0042, 0.0022, 0.42, true))
    strokes.push(makeStroke(0.49, 0.48, 0.26, 0.76, 0.0036, 0.002, 0.42, true))
    strokes.push(makeStroke(0.5, 0.52, 0.74, 0.78, 0.0036, 0.002, 0.42, true))
    const twigs: readonly [number, number, number, number, number][] = [
      [0.5, 0.08, 0.51, 0.84, 8],
      [0.49, 0.2, 0.22, 0.52, 6],
      [0.5, 0.26, 0.78, 0.58, 6],
      [0.49, 0.48, 0.26, 0.76, 4],
      [0.5, 0.52, 0.74, 0.78, 4]
    ]
    let seedIdx = 0
    for (const [x0, y0, x1, y1, n] of twigs) {
      const baseAngle = Math.atan2(x1 - x0, y1 - y0)
      for (let k = 0; k < n; k++) {
        const t = (k + 0.3) / n
        const ox = x0 + (x1 - x0) * t
        const oy = y0 + (y1 - y0) * t
        const side = k % 2 ? 1 : -1
        const a = baseAngle + side * (0.82 - t * 0.34) + (rand() - 0.5) * 0.24
        const len = (0.165 - t * 0.03) * (0.86 + rand() * 0.24)
        strokes.push(makeStroke(ox, oy, ox + Math.sin(a) * 0.022, oy + Math.cos(a) * 0.022, 0.0025, 0.0017, 0.46, true))
        blades.push(
          makeBlade(
            'birch',
            ox + Math.sin(a) * 0.016,
            oy + Math.cos(a) * 0.016,
            a,
            len,
            len * 0.82,
            0.82 + t * 0.18 + (rand() - 0.5) * 0.1,
            rand() * 2 - 1,
            ++seedIdx * 29
          )
        )
      }
    }
    blades.push(makeBlade('birch', 0.51, 0.81, 0.04, 0.145, 0.115, 1.04, 0.3, 401))
  } else if (key === 'apple') {
    // Forked orchard apple fruiting spur with 20 realistic-scale elliptic-ovate serrated leaves.
    strokes.push(makeStroke(0.5, 0.02, 0.5, 0.78, 0.0085, 0.0042, 0.46, true))
    strokes.push(makeStroke(0.5, 0.2, 0.24, 0.48, 0.0052, 0.0028, 0.46, true))
    strokes.push(makeStroke(0.5, 0.26, 0.76, 0.54, 0.0052, 0.0028, 0.46, true))
    strokes.push(makeStroke(0.5, 0.48, 0.29, 0.72, 0.0044, 0.0025, 0.46, true))
    strokes.push(makeStroke(0.5, 0.52, 0.71, 0.74, 0.0044, 0.0025, 0.46, true))
    const spurs: readonly [number, number, number, number, number][] = [
      [0.49, 0.12, -1.12, 0.19, 0.78],
      [0.51, 0.15, 1.08, 0.19, 0.81],
      [0.37, 0.32, -1.16, 0.2, 0.84],
      [0.63, 0.36, 1.14, 0.2, 0.86],
      [0.28, 0.42, -0.78, 0.2, 0.88],
      [0.24, 0.48, -0.26, 0.19, 0.91],
      [0.72, 0.48, 0.78, 0.2, 0.89],
      [0.76, 0.54, 0.28, 0.19, 0.92],
      [0.47, 0.32, -0.45, 0.21, 0.87],
      [0.53, 0.38, 0.48, 0.21, 0.9],
      [0.39, 0.58, -0.96, 0.2, 0.92],
      [0.61, 0.6, 0.94, 0.2, 0.93],
      [0.32, 0.68, -0.58, 0.19, 0.95],
      [0.29, 0.72, -0.1, 0.18, 0.97],
      [0.68, 0.7, 0.6, 0.19, 0.96],
      [0.71, 0.74, 0.14, 0.18, 0.98],
      [0.48, 0.54, -0.28, 0.21, 0.95],
      [0.52, 0.62, 0.34, 0.2, 0.98],
      [0.49, 0.72, -0.22, 0.19, 1.0],
      [0.5, 0.76, 0.12, 0.18, 1.04]
    ]
    for (let k = 0; k < spurs.length; k++) {
      const [ox, oy, ang, len, sh] = spurs[k]
      const a = ang + (rand() - 0.5) * 0.16
      strokes.push(makeStroke(ox, oy, ox + Math.sin(a) * 0.024, oy + Math.cos(a) * 0.024, 0.0036, 0.0022, 0.5, true))
      blades.push(
        makeBlade(
          'apple',
          ox + Math.sin(a) * 0.017,
          oy + Math.cos(a) * 0.017,
          a,
          len,
          len * 0.64,
          sh + (rand() - 0.5) * 0.09,
          rand() * 2 - 1,
          k * 31 + 5
        )
      )
    }
  } else if (key === 'cypress') {
    // Asymmetric, flame-tapered Cupressus sempervirens ascending foliage tuft: irregularly staggered vertical
    // scale-leaf shoots (avoiding a symmetric scalloped fan arc) with darker shaded base and fresh sunlit tips.
    strokes.push(makeStroke(0.5, 0.03, 0.49, 0.72, 0.0055, 0.002, 0.44, true))
    const plumes: readonly [number, number, number, number, number, number][] = [
      // [x0, y0, x1, y1, pairs, scale] — deliberately staggered heights & slight lean to break scallop symmetry
      [0.5, 0.06, 0.47, 0.91, 9, 0.96],
      [0.49, 0.16, 0.62, 0.84, 7, 0.86],
      [0.48, 0.14, 0.32, 0.76, 7, 0.84],
      [0.52, 0.24, 0.74, 0.67, 6, 0.78],
      [0.46, 0.2, 0.22, 0.58, 5, 0.72],
      [0.53, 0.36, 0.66, 0.9, 5, 0.74],
      [0.47, 0.32, 0.37, 0.83, 5, 0.76],
      [0.51, 0.1, 0.78, 0.48, 4, 0.66]
    ]
    let seedIdx = 0
    for (const [x0, y0, x1, y1, pairs, sc] of plumes) {
      const baseAng = Math.atan2(x1 - x0, y1 - y0)
      for (let k = 0; k < pairs; k++) {
        const t = (k + 0.08) / pairs
        const ox = x0 + (x1 - x0) * t
        const oy = y0 + (y1 - y0) * t
        const env = (0.46 + 0.54 * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.82))) * sc
        for (const side of [-1, 1]) {
          const ang = baseAng + side * (0.2 + (1 - t) * 0.28) + (rand() - 0.5) * 0.16
          const len = (0.135 * env + 0.042) * (0.84 + rand() * 0.28)
          const ex = ox + Math.sin(ang) * len
          const ey = oy + Math.cos(ang) * len
          // Deeper shaded base transitioning smoothly to fresher brighter upper shoot tips.
          const sh = 0.7 + oy * 0.36 + (rand() - 0.5) * 0.12
          const warmBias = (oy - 0.45) * 0.5 + (rand() * 2 - 1) * 0.45
          blades.push(makeBlade('cypressScale', ox, oy, ang, len, 0.036 + 0.015 * env, sh, warmBias, ++seedIdx * 17))
          const subAng = ang + side * (0.2 + rand() * 0.16)
          const sx = ox + (ex - ox) * 0.44
          const sy = oy + (ey - oy) * 0.44
          blades.push(
            makeBlade(
              'cypressScale',
              sx,
              sy,
              subAng,
              len * 0.62,
              0.028 + 0.01 * env,
              sh + 0.06,
              warmBias + 0.15,
              ++seedIdx * 23
            )
          )
        }
      }
      // Slender ascending feathery tip shoot.
      blades.push(
        makeBlade(
          'cypressScale',
          x1,
          y1 - 0.02,
          baseAng + (rand() - 0.5) * 0.12,
          0.125 * sc,
          0.033 * sc,
          1.06 + (rand() - 0.5) * 0.08,
          0.42,
          ++seedIdx * 31
        )
      )
    }
    // Irregular shaded basal foliage tufts so overlapping flames never expose horizontal seams.
    for (const [bx, by, ang, len, wid] of [
      [0.49, 0.05, -0.5, 0.16, 0.044],
      [0.52, 0.07, 0.56, 0.15, 0.042],
      [0.48, 0.08, -0.18, 0.17, 0.046],
      [0.51, 0.09, 0.24, 0.16, 0.045]
    ] as const) {
      blades.push(makeBlade('cypressScale', bx, by, ang, len, wid, 0.74, -0.15, ++seedIdx * 37))
    }
  } else if (key === 'broad' || key === 'olive' || key === 'acacia') {
    strokes.push(makeStroke(0.5, 0.0, 0.5, key === 'acacia' ? 0.88 : 0.78, 0.011, 0.005, 0.5, true))
    if (key === 'acacia') {
      // Feathery pinnate acacia spray: branching pinnae lined with tiny oblong leaflets.
      for (let b = 0; b < 5; b++) {
        const y0 = 0.14 + b * 0.16
        for (const side of [-1, 1]) {
          const ang = side * (0.98 - b * 0.08) + (rand() - 0.5) * 0.12
          const span = (0.34 - b * 0.03) * (0.9 + rand() * 0.15)
          const x1 = 0.5 + Math.sin(ang) * span
          const y1 = y0 + Math.cos(ang) * span
          strokes.push(makeStroke(0.5, y0, x1, y1, 0.005, 0.0025, 0.54, true))
          for (let l = 0; l < 6; l++) {
            const t = 0.18 + (l / 5) * 0.75
            const lx = 0.5 + (x1 - 0.5) * t
            const ly = y0 + (y1 - y0) * t
            for (const sub of [-1, 1]) {
              const la = ang + sub * 0.75
              blades.push(
                makeBlade(
                  'beech',
                  lx,
                  ly,
                  la,
                  0.085,
                  0.038,
                  0.88 + rand() * 0.16,
                  rand() * 2 - 1,
                  (b * 12 + l) * 7 + sub + 3
                )
              )
            }
          }
        }
      }
      blades.push(makeBlade('beech', 0.5, 0.78, 0.02, 0.14, 0.06, 1.0, 0.1, 307))
    } else if (key === 'olive') {
      // Narrow silvery-lanceolate opposite leaves along a woody twig.
      for (let k = 0; k < 10; k++) {
        const side = k % 2 ? 1 : -1
        const angle = side * (0.88 - k * 0.05) + (rand() - 0.5) * 0.14
        const length = 0.34 - k * 0.012
        const y = 0.07 + k * 0.074
        strokes.push(
          makeStroke(0.5, y, 0.5 + Math.sin(angle) * 0.03, y + Math.cos(angle) * 0.03, 0.004, 0.0028, 0.58, true)
        )
        blades.push(
          makeBlade(
            'beech',
            0.5 + Math.sin(angle) * 0.022,
            y + Math.cos(angle) * 0.022,
            angle,
            length,
            length * 0.28,
            0.9 + rand() * 0.18,
            rand() * 1.4 - 0.8,
            k * 23 + 9
          )
        )
      }
      blades.push(makeBlade('beech', 0.5, 0.75, 0, 0.25, 0.075, 1.04, 0, 293))
    } else {
      for (let k = 0; k < 8; k++) {
        const side = k % 2 ? 1 : -1
        const angle = side * (0.96 - k * 0.062) + (rand() - 0.5) * 0.18
        const length = 0.36 - k * 0.016
        const y = 0.07 + k * 0.086
        strokes.push(
          makeStroke(0.5, y, 0.5 + Math.sin(angle) * 0.035, y + Math.cos(angle) * 0.035, 0.0045, 0.003, 0.54, true)
        )
        blades.push(
          makeBlade(
            'broad',
            0.5 + Math.sin(angle) * 0.025,
            y + Math.cos(angle) * 0.025,
            angle,
            length,
            length * 0.5,
            0.84 + rand() * 0.2,
            rand() * 2 - 1,
            k * 19 + 5
          )
        )
      }
      blades.push(makeBlade('broad', 0.5, 0.72, 0, 0.27, 0.135, 1.02, 0.15, 211))
    }
  } else if (key === 'needle' || key === 'spruce' || key === 'pine' || key === 'redwood') {
    if (key === 'spruce') {
      // Woody spruce shoot with short sharp radial needle whorls.
      strokes.push(makeStroke(0.5, 0.0, 0.5, 0.92, 0.015, 0.007, 0.44, true))
      strokes.push(makeStroke(0.5, 0.28, 0.24, 0.58, 0.008, 0.004, 0.44, true))
      strokes.push(makeStroke(0.5, 0.34, 0.76, 0.64, 0.008, 0.004, 0.44, true))
      for (let k = 0; k < 34; k++) {
        const y = 0.06 + k * 0.025
        for (const side of [-1, 1]) {
          const angle = side * (0.44 + rand() * 0.58)
          const length = 0.26 * (1 - 0.42 * y) * (0.8 + rand() * 0.35)
          strokes.push(
            makeStroke(
              0.5,
              y,
              0.5 + Math.sin(angle) * length,
              y + Math.cos(angle) * length,
              0.011,
              0.0045,
              0.72 + rand() * 0.32,
              false
            )
          )
        }
      }
    } else if (key === 'pine') {
      // Stout woody twig emitting fascicle tufts of long slender pine needles.
      strokes.push(makeStroke(0.5, 0.0, 0.5, 0.56, 0.018, 0.01, 0.46, true))
      for (let f = 0; f < 10; f++) {
        const y = 0.1 + f * 0.046
        const side = f % 2 ? 1 : -1
        const baseA = side * (0.45 + rand() * 0.35)
        strokes.push(
          makeStroke(0.5, y, 0.5 + Math.sin(baseA) * 0.04, y + Math.cos(baseA) * 0.04, 0.009, 0.007, 0.52, true)
        )
        for (let n = -1; n <= 1; n++) {
          const a = baseA + n * 0.16 + (rand() - 0.5) * 0.06
          const len = 0.38 * (0.85 + rand() * 0.25)
          strokes.push(
            makeStroke(
              0.5,
              y,
              0.5 + Math.sin(a) * len,
              y + Math.cos(a) * len,
              0.0075,
              0.0035,
              0.78 + rand() * 0.26,
              false
            )
          )
        }
      }
    } else if (key === 'redwood') {
      // Flat two-ranked herringbone redwood spray along a reddish stem.
      strokes.push(makeStroke(0.5, 0.0, 0.5, 0.94, 0.015, 0.006, 0.42, true))
      for (let k = 0; k < 28; k++) {
        const y = 0.06 + k * 0.031
        const env = Math.sin(Math.PI * Math.min(1, y * 0.92 + 0.06)) ** 0.55
        for (const side of [-1, 1]) {
          const angle = side * 1.12 + (rand() - 0.5) * 0.08
          const length = 0.36 * env * (0.88 + rand() * 0.18)
          if (length < 0.04) continue
          strokes.push(
            makeStroke(
              0.5,
              y,
              0.5 + Math.sin(angle) * length,
              y + Math.cos(angle) * length,
              0.012,
              0.006,
              0.76 + rand() * 0.24,
              false
            )
          )
        }
      }
    } else {
      // Dense conifer needle spray on a woody reddish-brown shoot.
      strokes.push(makeStroke(0.5, 0.0, 0.5, 0.96, 0.016, 0.008, 0.45, true))
      for (let k = 0; k < 38; k++) {
        const y = 0.02 + k * 0.025
        for (const side of [-1, 1]) {
          const angle = side * (0.52 + rand() * 0.48)
          const length = 0.42 * (1 - 0.48 * y) * (0.82 + rand() * 0.32)
          strokes.push(
            makeStroke(
              0.5,
              y,
              0.5 + Math.sin(angle) * length,
              y + Math.cos(angle) * length,
              0.013,
              0.0085,
              0.76 + rand() * 0.3,
              false
            )
          )
        }
      }
    }
  } else if (key === 'palm' || key === 'fern') {
    const fern = key === 'fern'
    strokes.push(makeStroke(0.5, 0.0, 0.5, 0.98, 0.013, 0.005, 0.56, true))
    const count = fern ? 26 : 36
    for (let k = 0; k < count; k++) {
      const y = 0.03 + (k / count) * 0.94
      const env = Math.sin(Math.PI * Math.min(1, y * (fern ? 1 : 0.92) + (fern ? 0 : 0.06))) ** (fern ? 0.9 : 0.55)
      for (const side of [-1, 1]) {
        const reach = 0.47 * env * (0.9 + rand() * 0.1)
        if (reach < 0.03) continue
        const rise = fern ? 0.03 : 0.07
        if (fern) {
          blades.push(
            makeBlade(
              'fern',
              0.5,
              y,
              side * (Math.PI * 0.5 - 0.25),
              reach,
              0.048,
              0.85 + rand() * 0.2,
              rand() * 2 - 1,
              k * 13 + (side > 0 ? 1 : 2)
            )
          )
        } else {
          strokes.push(makeStroke(0.5, y, 0.5 + side * reach, y + rise, 0.012, 0.007, 0.8 + rand() * 0.25, false))
        }
      }
    }
  }

  return { blades, strokes }
}

/**
 * Generates the full GLB-ready PBR texture set (`albedo`, `normal`, `metallicRoughness`, `transmission`) for `shape`.
 * Deterministic, edge-dilated (zero dark mipmap halos), with soft alpha coverage ramps.
 */
export function drawLeafPBRTextures(shape: LeafShape | LeafStyle, size = 512): LeafPBRTextures {
  const count = size * size
  const albedo = new Uint8Array(count * 4)
  const normal = new Uint8Array(count * 4)
  const orm = new Uint8Array(count * 4)
  const trans = new Uint8Array(count * 4)
  const surfaceData = new Uint8Array(count * 4)
  const heightField = new Float32Array(count)

  if (shape === 'none') {
    for (let i = 0; i < count; i++) {
      const o = i * 4
      normal[o] = 128
      normal[o + 1] = 128
      normal[o + 2] = 255
      normal[o + 3] = 255
      orm[o] = 255
      orm[o + 1] = 128
      orm[o + 2] = 0
      orm[o + 3] = 255
      surfaceData[o] = 128
      surfaceData[o + 1] = 128
      surfaceData[o + 2] = 255
      surfaceData[o + 3] = 255
    }
    return {
      albedo: { data: albedo, normalData: normal, surfaceData, size },
      normal: { data: normal, normalData: normal, surfaceData, size },
      metallicRoughness: { data: orm, normalData: normal, surfaceData, size },
      transmission: { data: trans, normalData: normal, surfaceData, size }
    }
  }

  const { blades, strokes } = buildLayout(shape)
  const px = 1 / size
  const ramp = 1.6 * px

  for (let j = 0; j < size; j++) {
    const v = (j + 0.5) * px
    for (let i = 0; i < size; i++) {
      const u = (i + 0.5) * px
      const idx = j * size + i

      let bestD = Infinity
      let bestR = 0.82
      let bestG = 0.88
      let bestB = 0.78
      let bestH = 0.5
      let bestRough = 0.45
      let bestTrans = 0.82
      let overlapAO = 1.0

      if (shape === 'blade') {
        const half = 0.46 * Math.sqrt(Math.max(0, 1 - v * v)) * (1 - v) ** 0.25
        bestD = Math.max(Math.abs(u - 0.5) - half, -v)
        const edge = clamp01(Math.abs(u - 0.5) / Math.max(half, 1e-3))
        const mid = 1 - smoothstep(0.015, 0.05, Math.abs(u - 0.5))
        const stripes = 0.04 * Math.sin(u * 90)
        const shade = 0.82 + 0.18 * (1 - edge) + mid * 0.08 + stripes
        bestR = shade * 1.0
        bestG = shade * 1.02
        bestB = shade * 0.94
        bestH = 0.45 + 0.35 * (1 - edge * edge) - mid * 0.15
        bestRough = 0.42 + 0.1 * edge
        bestTrans = clamp01(0.85 - mid * 0.35)
      }

      // Evaluate strokes (woody twigs & conifer needles / palm leaflets).
      for (let k = 0; k < strokes.length; k++) {
        const s = strokes[k]
        if (u < s.minU || u > s.maxU || v < s.minV || v > s.maxV) continue
        const [dBase, t] = capsuleT(u, v, s.ax, s.ay, s.bx, s.by, 0)
        const rRad = s.r0 + (s.r1 - s.r0) * t
        const sd = dBase - rRad
        if (sd < bestD) {
          // Subtle overlap darkening when a needle crosses another needle.
          if (bestD < 0.012 && !s.woody) overlapAO = Math.min(overlapAO, 0.86)
          bestD = sd
          const across = clamp01(dBase / Math.max(rRad, 1e-4))
          const cyl = Math.sqrt(Math.max(0, 1 - across * across))
          if (s.woody) {
            const barkGrain = 0.9 + 0.2 * noise2(u * 60, v * 28, 7)
            const sh = s.shade * (0.72 + 0.28 * cyl) * barkGrain
            // Warm woody brown tint so vertexColor * stem reads woody brown-olive rather than green.
            bestR = sh * 1.18
            bestG = sh * 0.88
            bestB = sh * 0.64
            bestH = 0.35 + 0.38 * cyl
            bestRough = 0.8
            bestTrans = 0.0
          } else {
            const sh = s.shade * (0.78 + 0.26 * t) * (0.82 + 0.18 * cyl)
            bestR = sh * 0.98
            bestG = sh * 1.02
            bestB = sh * 0.94
            bestH = 0.4 + 0.42 * cyl
            bestRough = 0.44 + 0.12 * across
            bestTrans = 0.68 * (0.7 + 0.3 * t)
          }
        }
      }

      // Evaluate botanical leaf blades in back-to-front order (layered cluster depth + soft overlap AO).
      for (let k = 0; k < blades.length; k++) {
        const b = blades[k]
        if (u < b.minU || u > b.maxU || v < b.minV || v > b.maxV) continue
        const ev = evalBlade(u, v, b, bestD)
        if (!ev) continue
        if (ev.d < 0) {
          // Inside this blade: if an earlier lower blade was already covered here, darken slightly at overlap edge.
          if (bestD < 0) {
            const edgeFade = smoothstep(-0.045, 0, ev.d)
            overlapAO = Math.min(overlapAO, 0.78 + 0.22 * (1 - edgeFade))
          }
          bestD = Math.min(bestD, ev.d)
          bestR = ev.r
          bestG = ev.g
          bestB = ev.b
          bestH = ev.height + (k / Math.max(1, blades.length)) * 0.08
          bestRough = ev.rough
          bestTrans = ev.trans
        } else {
          // Soft drop shadow cast by upper blade onto an already-covered lower blade.
          if (bestD < 0 && ev.d < 0.022) {
            overlapAO = Math.min(overlapAO, 0.72 + 0.28 * (ev.d / 0.022))
          }
          // Edge dilation: track closest blade even outside the silhouette so mipmaps never get dark halos!
          if (ev.d < bestD) {
            bestD = ev.d
            bestR = ev.r
            bestG = ev.g
            bestB = ev.b
            bestH = ev.height
            bestRough = ev.rough
            bestTrans = ev.trans
          }
        }
      }

      const alpha = clamp01(0.5 - bestD / ramp)
      const o = idx * 4
      heightField[idx] = bestH
      // Keep alpha-dilated RGB bright and clean outside edges (never black!).
      albedo[o] = Math.round(clamp01(bestR * (0.35 + 0.65 * overlapAO)) * 255)
      albedo[o + 1] = Math.round(clamp01(bestG * (0.35 + 0.65 * overlapAO)) * 255)
      albedo[o + 2] = Math.round(clamp01(bestB * (0.35 + 0.65 * overlapAO)) * 255)
      albedo[o + 3] = Math.round(alpha * 255)

      orm[o] = Math.round(clamp01(overlapAO) * 255)
      orm[o + 1] = Math.round(clamp01(bestRough) * 255)
      orm[o + 2] = 0
      orm[o + 3] = 255

      const tByte = Math.round(clamp01(bestTrans) * 255)
      trans[o] = tByte
      trans[o + 1] = tByte
      trans[o + 2] = tByte
      trans[o + 3] = tByte

      surfaceData[o] = orm[o + 1]
      surfaceData[o + 1] = 255 - tByte
      surfaceData[o + 2] = orm[o]
      surfaceData[o + 3] = 255
    }
  }

  // Tangent-space OpenGL normal map from the leaf heightfield (clamped at card borders).
  const nStrength = 1.8 * (size / 256)
  for (let j = 0; j < size; j++) {
    const jm = Math.max(0, j - 1) * size
    const j0 = j * size
    const jp = Math.min(size - 1, j + 1) * size
    for (let i = 0; i < size; i++) {
      const im = Math.max(0, i - 1)
      const ip = Math.min(size - 1, i + 1)
      const dx = (heightField[j0 + ip] - heightField[j0 + im]) * 0.5 * nStrength
      const dy = (heightField[jp + i] - heightField[jm + i]) * 0.5 * nStrength
      const nx = -dx
      const ny = -dy
      const nz = 1
      const len = Math.hypot(nx, ny, nz) || 1
      const o = (j0 + i) * 4
      normal[o] = Math.round(clamp01((nx / len) * 0.5 + 0.5) * 255)
      normal[o + 1] = Math.round(clamp01((ny / len) * 0.5 + 0.5) * 255)
      normal[o + 2] = Math.round(clamp01((nz / len) * 0.5 + 0.5) * 255)
      normal[o + 3] = 255
    }
  }

  return {
    albedo: { data: albedo, normalData: normal, surfaceData, size },
    normal: { data: normal, normalData: normal, surfaceData, size },
    metallicRoughness: { data: orm, normalData: normal, surfaceData, size },
    transmission: { data: trans, normalData: normal, surfaceData, size }
  }
}

/**
 * Draws a leaf card for `shape` (optionally overridden by a species `style`) into an RGBA buffer, with no image
 * files: shapes are evaluated as botanical distance fields with venation, woody twigs, chlorophyll variation,
 * overlap AO and halo-free edge colour dilation.
 */
export function drawLeafImage(shape: LeafShape | LeafStyle, size = 512, style?: LeafStyle): LeafImage {
  const resolved = style && style !== 'default' ? style : shape === 'default' ? 'broad' : shape
  return drawLeafPBRTextures(resolved, size).albedo
}
