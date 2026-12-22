import { Color, type BufferGeometry } from 'three/webgpu'
import { HUMANOID_BODIES, createHumanoid, type HumanoidBody } from './humanoid.ts'
import {
  DEFAULT_APPEARANCE,
  HAIR_STYLES,
  OUTFIT_PRESETS,
  RANDOM_OUTFITS,
  type AppearanceOptions,
  type HairStyle,
  type OutfitPreset
} from './options.ts'

/** Linear RGB triplet `[r, g, b]` in 0..1. */
export type Rgb = [number, number, number]

/** Material zone IDs stored in the vertex `surface.z` attribute for TSL micro-detail and crowd per-instance tinting. */
export const SURFACE_ZONE = {
  skin: 0,
  hair: 1,
  primary: 2,
  secondary: 3,
  leather: 4,
  trim: 5,
  metal: 6,
  detail: 7
} as const

/** Fully resolved, deterministic visual traits derived from {@link AppearanceOptions}. */
export interface ResolvedAppearance {
  /** Resolved outfit preset or `'capsules'`. */
  outfit: OutfitPreset | 'capsules'
  /** Resolved hair shape. */
  hair: HairStyle
  /** Whether the character has a sculpted beard and moustache. */
  beard: boolean
  /** Villager variant: ankle/calf skirt instead of trousers. */
  skirt: boolean
  /** Mage variant: tall pointed wizard hat instead of a soft scholarly cap. */
  pointedHat: boolean
  /** Linear RGB skin base colour. */
  skin: Rgb
  /** Linear RGB lip/blush tint derived from skin tone. */
  lips: Rgb
  /** Linear RGB hair, eyebrow and beard colour. */
  hairColor: Rgb
  /** Linear RGB iris colour. */
  eyeColor: Rgb
  /** Linear RGB primary garment colour (tunic, jerkin, tabard, robe). */
  primary: Rgb
  /** Linear RGB secondary garment colour (trousers, skirt, cloak, gambeson, sash). */
  secondary: Rgb
  /** Linear RGB leather colour (boots, belt, bracers, pouch). */
  leather: Rgb
  /** Linear RGB trim, buckle or embroidery accent colour. */
  trim: Rgb
  /** Linear RGB metal colour (steel pauldrons, chainmail, clasps). */
  metal: Rgb
}

/** Deterministic PRNG (mulberry32) yielding floats in `[0, 1)`. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Integer hash mixing a seed with an index (e.g. crowd agent index). */
export function mixSeed(seed: number, index: number): number {
  let h = (Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 1, 0xc2b2ae35)) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2d) >>> 0
  return (h ^ (h >>> 15)) >>> 0
}

const _c = new Color()

/** Converts an sRGB hex string to linear RGB `[r, g, b]`. */
function hexToLinear(hex: string): Rgb {
  _c.set(hex)
  return [_c.r, _c.g, _c.b]
}

/** Smoothly interpolates an sRGB ramp and converts the result to linear RGB. */
function sampleRamp(ramp: readonly string[], t: number, jitter = 0, rand?: () => number): Rgb {
  const clamped = Math.max(0, Math.min(1, t))
  const pos = clamped * (ramp.length - 1)
  const i = Math.min(ramp.length - 2, Math.floor(pos))
  const f = pos - i
  const a = hexToLinear(ramp[i])
  const b = hexToLinear(ramp[i + 1])
  const j = rand && jitter > 0 ? (rand() - 0.5) * 2 * jitter : 0
  return [
    Math.max(0.005, Math.min(1, a[0] + (b[0] - a[0]) * f + j * 0.6)),
    Math.max(0.005, Math.min(1, a[1] + (b[1] - a[1]) * f + j * 0.45)),
    Math.max(0.005, Math.min(1, a[2] + (b[2] - a[2]) * f + j * 0.35))
  ]
}

/** Picks one entry from a palette and applies subtle brightness/hue warmth jitter. */
function pickColor(palette: readonly string[], rand: () => number, vary = 0.08): Rgb {
  const base = hexToLinear(palette[Math.floor(rand() * palette.length)])
  const scale = 1 + (rand() - 0.5) * 2 * vary
  const warm = (rand() - 0.5) * vary * 0.35
  return [
    Math.max(0.004, Math.min(1, base[0] * (scale + warm))),
    Math.max(0.004, Math.min(1, base[1] * scale)),
    Math.max(0.004, Math.min(1, base[2] * (scale - warm)))
  ]
}

// Realistic human skin ramp from fair porcelain through warm olive and caramel to rich warm umber
// (kept above ACES shadow-crush floor so facial features stay clearly readable in natural outdoor light).
const SKIN_RAMP = ['#f6d6be', '#eabca0', '#d8a27c', '#c28860', '#a46c48', '#845436']

// Realistic hair shades (soft black, espresso, chestnut, auburn, golden blonde, ash brown, warm silver).
const HAIR_PALETTE = ['#261f1c', '#3c2a1e', '#62402a', '#8c4b2b', '#b88b50', '#967c5e', '#d2b274', '#aeb2b8', '#6e523e']

const EYE_PALETTE = ['#442c1c', '#5e4026', '#4a7048', '#3c6e92', '#687680', '#7c6236']

const LEATHER_PALETTE = ['#664128', '#52341f', '#7c5030', '#442e20', '#6e472a', '#885a36']

const METAL_PALETTE = ['#c2cad4', '#adb6c4', '#cfd5dc', '#9aa4b2', '#b8c0c8']

interface OutfitPalette {
  primary: readonly string[]
  secondary: readonly string[]
  trim: readonly string[]
}

const OUTFIT_PALETTES: Record<OutfitPreset, OutfitPalette> = {
  courier: {
    primary: ['#a33b50', '#298789', '#40567b', '#cc4a22', '#da982f'],
    secondary: ['#202b3a', '#313944', '#25324a'],
    trim: ['#efedda', '#d2e0df']
  },
  villager: {
    primary: ['#d6c6a8', '#7e9a6c', '#b8684c', '#5a7ea0', '#cca054', '#9c6672', '#dbd0bc', '#628a7a'],
    secondary: ['#5e4c3c', '#48556a', '#6e5a46', '#566848', '#78634e', '#4c525c'],
    trim: ['#c4a062', '#a8543e', '#e2d4b0', '#5e7e54', '#cfa852']
  },
  ranger: {
    primary: ['#7a5638', '#68523a', '#86603e', '#5e4c36', '#725c42', '#64543c'],
    secondary: ['#3a6842', '#446e48', '#4c623e', '#385c48', '#5c6638', '#3a585c'],
    trim: ['#c89e56', '#b08e58', '#d4ae64', '#9e885a']
  },
  knight: {
    primary: ['#325894', '#a63232', '#2f6e48', '#e4decb', '#464e60', '#823664'],
    secondary: ['#4e525c', '#625246', '#424a56', '#6b5a4c', '#555d66'],
    trim: ['#e4b84c', '#d8dee6', '#d8a244', '#cca04c', '#e0c264']
  },
  mage: {
    primary: ['#2e4484', '#663278', '#266c72', '#8a2d3c', '#2f664c', '#45406a', '#ccc0aa'],
    secondary: ['#a83c4c', '#3a629c', '#824694', '#347d7a', '#a87a34', '#5c4a78'],
    trim: ['#ecc458', '#dce2ec', '#e4aa4e', '#d6b256', '#c8d6e6']
  }
}

/** Resolves an {@link AppearanceOptions} (or partial) into concrete seeded traits and linear RGB colours. */
export function resolveAppearance(input: Partial<AppearanceOptions> = {}): ResolvedAppearance {
  const opts: AppearanceOptions = { ...DEFAULT_APPEARANCE, ...input }
  const seed = Math.round(opts.seed) | 0
  const rand = mulberry32(mixSeed(seed, 17))

  const outfit: OutfitPreset | 'capsules' =
    opts.outfit === 'capsules'
      ? 'capsules'
      : opts.outfit === 'random'
        ? RANDOM_OUTFITS[Math.floor(rand() * RANDOM_OUTFITS.length)]
        : OUTFIT_PRESETS.includes(opts.outfit)
          ? opts.outfit
          : OUTFIT_PRESETS[0]

  const hair: HairStyle =
    opts.hair === 'random'
      ? HAIR_STYLES[Math.floor(rand() * HAIR_STYLES.length)]
      : HAIR_STYLES.includes(opts.hair)
        ? opts.hair
        : 'cropped'

  const beardChance = outfit === 'mage' ? 0.5 : outfit === 'knight' ? 0.4 : 0.32
  const beard = rand() < beardChance
  const skirt = rand() < 0.42 && outfit !== 'courier'
  const pointedHat = rand() < 0.72

  const skinT = rand()
  const skin = sampleRamp(SKIN_RAMP, skinT, 0.015, rand)
  // Lips: slightly deeper and warmer/rosier than skin tone.
  const lips: Rgb = [Math.min(1, skin[0] * 0.86 + 0.045), skin[1] * 0.66, skin[2] * 0.66]

  // Mages slightly favour silver/grey hair in addition to natural shades.
  const hairColor =
    outfit === 'mage' && rand() < 0.25
      ? pickColor(['#b8bcc2', '#9ea2aa', '#d2d4d8'], rand, 0.06)
      : pickColor(HAIR_PALETTE, rand, 0.1)
  const eyeColor = pickColor(EYE_PALETTE, rand, 0.08)

  const preset: OutfitPreset = outfit === 'capsules' ? 'villager' : outfit
  const pal = OUTFIT_PALETTES[preset]
  const primary = pickColor(pal.primary, rand, 0.1)
  const secondary = pickColor(pal.secondary, rand, 0.1)
  const leather = pickColor(LEATHER_PALETTE, rand, 0.08)
  const trim = pickColor(pal.trim, rand, 0.07)
  const metal = pickColor(METAL_PALETTE, rand, 0.06)

  return {
    outfit,
    hair,
    beard,
    skirt,
    pointedHat,
    skin,
    lips,
    hairColor,
    eyeColor,
    primary,
    secondary,
    leather,
    trim,
    metal
  }
}

/** Bone name → index in {@link HUMANOID_BODIES}. */
export const BONE_INDEX: Record<HumanoidBody, number> = Object.fromEntries(
  HUMANOID_BODIES.map((name, i) => [name, i])
) as Record<HumanoidBody, number>

/** Adjacent bone indices for each humanoid bone (itself plus direct parent and child bones across {@link HUMANOID_JOINTS}). */
export const BONE_NEIGHBORS: readonly ReadonlySet<number>[] = (() => {
  const desc = createHumanoid()
  const sets = desc.bodies.map((_, i) => new Set<number>([i]))
  for (const j of desc.joints) {
    sets[j.parent].add(j.child)
    sets[j.child].add(j.parent)
  }
  return sets
})()

/**
 * Checks whether a set of bone indices with non-zero weights all lie within one bone's joint neighbourhood
 * (`{b} ∪ neighbours(b)` for some bone `b`).
 */
export function areAdjacentBones(bones: readonly number[]): boolean {
  if (bones.length <= 1) return true
  for (let b = 0; b < BONE_NEIGHBORS.length; b++) {
    const allowed = BONE_NEIGHBORS[b]
    let ok = true
    for (let i = 0; i < bones.length; i++) {
      if (!allowed.has(bones[i])) {
        ok = false
        break
      }
    }
    if (ok) return true
  }
  return false
}

/** Validation summary for a skinned humanoid geometry's vertex weights. */
export interface SkinValidationResult {
  valid: boolean
  vertexCount: number
  badSumCount: number
  badAdjacencyCount: number
  badIndexCount: number
  firstError: string | null
}

/** Verifies every vertex has non-negative skin weights summing to 1 on valid, mutually adjacent bones. */
export function validateSkinWeights(geometry: BufferGeometry, eps = 1e-4): SkinValidationResult {
  const idx = geometry.getAttribute('skinIndex')
  const wgt = geometry.getAttribute('skinWeight')
  if (!idx || !wgt) {
    return {
      valid: false,
      vertexCount: 0,
      badSumCount: 0,
      badAdjacencyCount: 0,
      badIndexCount: 0,
      firstError: 'missing skinIndex or skinWeight attribute'
    }
  }
  const n = idx.count
  let badSumCount = 0
  let badAdjacencyCount = 0
  let badIndexCount = 0
  let firstError: string | null = null
  const active: number[] = []
  for (let i = 0; i < n; i++) {
    const i0 = idx.getX(i),
      i1 = idx.getY(i),
      i2 = idx.getZ(i),
      i3 = idx.getW(i)
    const w0 = wgt.getX(i),
      w1 = wgt.getY(i),
      w2 = wgt.getZ(i),
      w3 = wgt.getW(i)
    const sum = w0 + w1 + w2 + w3
    if (!Number.isFinite(sum) || w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6 || w3 < -1e-6 || Math.abs(sum - 1) > eps) {
      badSumCount++
      firstError ??= `vertex ${i}: weights [${w0}, ${w1}, ${w2}, ${w3}] sum to ${sum}`
    }
    const ids = [i0, i1, i2, i3]
    const ws = [w0, w1, w2, w3]
    active.length = 0
    for (let k = 0; k < 4; k++) {
      if (ws[k] <= 1e-6) continue
      const b = ids[k]
      if (!Number.isInteger(b) || b < 0 || b >= HUMANOID_BODIES.length) {
        badIndexCount++
        firstError ??= `vertex ${i}: invalid bone index ${b}`
      } else if (!active.includes(b)) {
        active.push(b)
      }
    }
    if (!areAdjacentBones(active)) {
      badAdjacencyCount++
      firstError ??= `vertex ${i}: non-adjacent bones [${active.map((b) => HUMANOID_BODIES[b]).join(', ')}]`
    }
  }
  return {
    valid: badSumCount === 0 && badAdjacencyCount === 0 && badIndexCount === 0 && n > 0,
    vertexCount: n,
    badSumCount,
    badAdjacencyCount,
    badIndexCount,
    firstError
  }
}
