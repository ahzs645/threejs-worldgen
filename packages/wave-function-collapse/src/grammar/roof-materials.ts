/**
 * Procedural PBR roof & architectural shell materials for {@link GraphGrammarModel}.
 *
 * Generates seamlessly tileable, strictly band-limited `DataTexture` triplets (sRGB base color,
 * tangent-space OpenGL normal map, and roughness map) in pure TypeScript with zero DOM or network
 * dependencies (works identically in WebGPU/WebGL browsers and Node.js tests).
 *
 * Design targets (MSFS-2020 / aerial photo photorealism bar):
 * - Flat roofs & stepped-tower decks: dark, low-contrast built-up tar-and-gravel / modified-bitumen
 *   membrane matched to the Blender WFC tileset's `rflat_s` (`WFC Roof Gravel Deck`) look, using
 *   8 m × 8 m large-scale detail (subtle roll lap seams + band-limited coarse mineral ballast +
 *   restrained weathering) with zero high-frequency speckle or 30 m shimmer.
 * - Mansard / hip roof slopes: architectural coursed slate shingles (`default`, `brownstone`) or
 *   standing-seam weathered zinc / dark architectural steel (`limestone`, `industrial`), hooked
 *   into the canonical `KHR_materials_variants` palettes.
 * - Courtyard plaza slabs & parapet trim: restrained large-scale stone pavers and brushed stone.
 */
import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshStandardNodeMaterial,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2
} from 'three/webgpu'

/** Architectural roof/shell surface archetype. */
export type RoofMaterialArchetype = 'flat-membrane' | 'slate' | 'standing-seam' | 'courtyard-paver' | 'trim-stone'

/** Palette-resolved roof & shell material specification. */
export interface RoofVariantProfile {
  readonly mansardArchetype: 'slate' | 'standing-seam'
  /** Linear-space RGB base reflectance for flat roof membrane/gravel (matched to `rflat_s`). */
  readonly flatBaseLin: readonly [number, number, number]
  /** Linear-space RGB base reflectance for mansard/hip roof slopes. */
  readonly mansardBaseLin: readonly [number, number, number]
  /** Scalar metalness for mansard/hip slopes. */
  readonly mansardMetalness: number
  /** Linear-space RGB base reflectance for paved courtyard slabs. */
  readonly courtyardBaseLin: readonly [number, number, number]
  /** Linear-space RGB base reflectance for brushed stone parapet/cornice trim. */
  readonly trimBaseLin: readonly [number, number, number]
}

/**
 * Roof material profiles aligned with the 4 canonical `KHR_materials_variants` palettes
 * (`default`, `brownstone`, `limestone`, `industrial`).
 */
export const ROOF_VARIANT_PROFILES: Readonly<Record<string, RoofVariantProfile>> = {
  default: {
    mansardArchetype: 'slate',
    flatBaseLin: [0.068, 0.07, 0.075],
    mansardBaseLin: [0.056, 0.063, 0.075],
    mansardMetalness: 0.04,
    courtyardBaseLin: [0.33, 0.31, 0.275],
    trimBaseLin: [0.64, 0.595, 0.52]
  },
  brownstone: {
    mansardArchetype: 'slate',
    flatBaseLin: [0.065, 0.063, 0.064],
    mansardBaseLin: [0.06, 0.054, 0.058],
    mansardMetalness: 0.04,
    courtyardBaseLin: [0.265, 0.235, 0.205],
    trimBaseLin: [0.38, 0.275, 0.205]
  },
  limestone: {
    mansardArchetype: 'standing-seam',
    flatBaseLin: [0.076, 0.078, 0.084],
    mansardBaseLin: [0.112, 0.128, 0.146],
    mansardMetalness: 0.56,
    courtyardBaseLin: [0.41, 0.385, 0.34],
    trimBaseLin: [0.75, 0.71, 0.63]
  },
  industrial: {
    mansardArchetype: 'standing-seam',
    flatBaseLin: [0.06, 0.063, 0.068],
    mansardBaseLin: [0.068, 0.076, 0.086],
    mansardMetalness: 0.64,
    courtyardBaseLin: [0.225, 0.235, 0.242],
    trimBaseLin: [0.29, 0.305, 0.325]
  }
}

export function getRoofVariantProfile(variant: string): RoofVariantProfile {
  return ROOF_VARIANT_PROFILES[variant] ?? ROOF_VARIANT_PROFILES.default
}

interface CachedTextureSet {
  readonly map: DataTexture
  readonly normalMap: DataTexture
  readonly roughnessMap: DataTexture
  readonly tileMetres: number
}

const TEXTURE_CACHE = new Map<string, CachedTextureSet>()
const TEX_SIZE = 512

// ---------------------------------------------------------------------------
// Deterministic periodic noise & height-to-normal helpers (band-limited!)
// ---------------------------------------------------------------------------

function hash2D(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0
  h = (h ^ (h >>> 16)) >>> 0
  return h / 4294967296
}

function quintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function linearToSrgbByte(lin: number): number {
  const c = clamp(lin, 0, 1)
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
  return Math.round(clamp(s, 0, 1) * 255)
}

/** Periodically tileable quintic-interpolated value noise (`period` cells across `[0, 1)`). */
function periodicNoise(u: number, v: number, period: number, seed: number): number {
  const gx = u * period
  const gy = v * period
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const fx = quintic(gx - x0)
  const fy = quintic(gy - y0)
  const ix0 = ((x0 % period) + period) % period
  const iy0 = ((y0 % period) + period) % period
  const ix1 = (ix0 + 1) % period
  const iy1 = (iy0 + 1) % period

  const v00 = hash2D(ix0, iy0, seed)
  const v10 = hash2D(ix1, iy0, seed)
  const v01 = hash2D(ix0, iy1, seed)
  const v11 = hash2D(ix1, iy1, seed)

  const a = v00 + (v10 - v00) * fx
  const b = v01 + (v11 - v01) * fx
  return a + (b - a) * fy
}

/** Band-limited tileable FBM (strictly capped at low/medium frequencies to prevent 30 m sparkle). */
function periodicFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let period = basePeriod
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicNoise(u, v, period, seed + o * 97)
    norm += amp
    amp *= 0.5
    period *= 2
  }
  return norm > 0 ? sum / norm : 0.5
}

/** Convert a periodic metric height field (`size × size` in metres) into a tangent-space OpenGL normal RGBA buffer. */
function heightToNormalRgba(height: Float32Array, size: number, tileMetres: number, strength: number): Uint8Array {
  const out = new Uint8Array(size * size * 4)
  const cellMetres = tileMetres / size
  const inv2Step = strength / (2 * cellMetres)

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size
    const yp = (y + 1) % size
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size
      const xp = (x + 1) % size

      const hL = height[y * size + xm]
      const hR = height[y * size + xp]
      const hD = height[ym * size + x]
      const hU = height[yp * size + x]

      // OpenGL tangent-space normal: +X right (U), +Y up (V), +Z outward.
      const dx = (hR - hL) * inv2Step
      const dy = (hU - hD) * inv2Step
      let nx = -dx
      let ny = -dy
      let nz = 1
      const invLen = 1 / Math.hypot(nx, ny, nz)
      nx *= invLen
      ny *= invLen
      nz *= invLen

      const idx = (y * size + x) * 4
      out[idx] = Math.round(clamp(nx * 0.5 + 0.5, 0, 1) * 255)
      out[idx + 1] = Math.round(clamp(ny * 0.5 + 0.5, 0, 1) * 255)
      out[idx + 2] = Math.round(clamp(nz * 0.5 + 0.5, 0, 1) * 255)
      out[idx + 3] = 255
    }
  }
  return out
}

function makeTiledDataTexture(data: Uint8Array, size: number, tileMetres: number, srgb: boolean): DataTexture {
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType)
  tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace
  tex.wrapS = RepeatWrapping
  tex.wrapT = RepeatWrapping
  tex.repeat.set(1 / tileMetres, 1 / tileMetres)
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 8
  tex.needsUpdate = true
  return tex
}

// ---------------------------------------------------------------------------
// Archetype texture generators
// ---------------------------------------------------------------------------

/**
 * Dark, low-contrast modified-bitumen / mineral-granule cap-sheet roof membrane matched to
 * `rflat_s` (`WFC Roof Gravel Deck`). Physical patch: `8.0 m × 8.0 m` (zero visible repeat,
 * zero oversized cobblestone scales at 5 m, zero high-frequency sparkle at 30 m).
 */
function buildFlatMembraneTextures(baseLin: readonly [number, number, number], seed: number): CachedTextureSet {
  const size = TEX_SIZE
  const tileMetres = 8.0
  const albedo = new Uint8Array(size * size * 4)
  const rough = new Uint8Array(size * size * 4)
  const height = new Float32Array(size * size)

  const rolls = 5 // 1.60 m architectural rolled-membrane sheet width
  const crossSteps = 2 // 4.00 m staggered transverse end-lap interval

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size

      // Broad drainage/weathering tonal drift (4 m & 2 m wavelengths, smooth & restrained — no camo).
      const macro = periodicFbm(u, v, 2, 2, seed + 11) - 0.5
      // Mid-scale mineral aggregate bed variation (1.3 m & 0.67 m wavelengths).
      const broad = periodicFbm(u, v, 6, 2, seed + 37) - 0.5
      // Band-limited mineral-granule cap-sheet texture (24 & 48 cycles / 8 m + 84-cycle smooth mineral grit,
      // >= 6 texels/cycle -> crisp felt/gravel membrane at 5 m, zero 30 m sparkle).
      const meso = periodicFbm(u, v, 24, 2, seed + 101) - 0.5
      const granule = periodicNoise(u, v, 84, seed + 211) - 0.5

      // Architectural rolled-membrane longitudinal lap seams every 1.6 m.
      const ru = u * rolls
      const rollIdx = Math.floor(ru) % rolls
      const fu = ru - Math.floor(ru)
      const distLap = Math.min(fu, 1 - fu)
      const lapRidge = clamp((0.02 - distLap) / 0.012, 0, 1)
      const lapShadow = Math.exp(-(((distLap - 0.025) / 0.017) ** 2))

      // Subtle staggered cross-lap seam every 4.0 m along V.
      const rv = v * crossSteps + (rollIdx % 2) * 0.5
      const fv = rv - Math.floor(rv)
      const distCross = Math.min(fv, 1 - fv)
      const crossSeam = clamp((0.007 - distCross) / 0.005, 0, 1)

      // Subtle per-roll batch tone (±2.5% so adjacent rolls read subtly distinct without striping).
      const rollTone = 0.975 + 0.05 * hash2D(rollIdx, 0, seed + 313)

      const mod =
        rollTone *
        (1 + 0.1 * macro + 0.07 * broad + 0.055 * meso + 0.04 * granule) *
        (1 - 0.1 * lapShadow - 0.06 * lapRidge - 0.05 * crossSeam)

      const warm = 1 + 0.03 * meso
      const cool = 1 - 0.03 * meso

      const rLin = clamp(baseLin[0] * mod * warm, 0.03, 0.18)
      const gLin = clamp(baseLin[1] * mod, 0.03, 0.18)
      const bLin = clamp(baseLin[2] * mod * cool, 0.032, 0.19)

      const idx = (y * size + x) * 4
      albedo[idx] = linearToSrgbByte(rLin)
      albedo[idx + 1] = linearToSrgbByte(gLin)
      albedo[idx + 2] = linearToSrgbByte(bLin)
      albedo[idx + 3] = 255

      // Matte mineral-surfaced bitumen (0.89..0.97), slightly smoother tarred sheen right on weld laps.
      const roughVal = clamp(
        0.93 + 0.035 * macro + 0.025 * broad - 0.02 * granule - 0.1 * lapRidge - 0.05 * crossSeam,
        0.78,
        0.98
      )
      const rByte = Math.round(roughVal * 255)
      rough[idx] = rByte
      rough[idx + 1] = rByte
      rough[idx + 2] = rByte
      rough[idx + 3] = 255

      // Restrained physical relief (3.2 mm roll weld + 1.4 mm cross-lap + 1.1 mm cap-sheet micro-contour).
      height[y * size + x] = 0.0032 * lapRidge + 0.0014 * crossSeam + 0.0011 * broad + 0.0007 * meso + 0.00045 * granule
    }
  }

  const normalRgba = heightToNormalRgba(height, size, tileMetres, 0.85)
  return {
    map: makeTiledDataTexture(albedo, size, tileMetres, true),
    normalMap: makeTiledDataTexture(normalRgba, size, tileMetres, false),
    roughnessMap: makeTiledDataTexture(rough, size, tileMetres, false),
    tileMetres
  }
}

/**
 * Staggered architectural slate roof shingles for mansard & hip roof slopes (`default` & `brownstone`).
 * Physical patch: `4.0 m × 4.0 m` (16 courses × 10 slates/row = 0.40 m × 0.25 m dressed slates).
 */
function buildSlateRoofTextures(baseLin: readonly [number, number, number], seed: number): CachedTextureSet {
  const size = TEX_SIZE
  const tileMetres = 4.0
  const albedo = new Uint8Array(size * size * 4)
  const rough = new Uint8Array(size * size * 4)
  const height = new Float32Array(size * size)

  const courses = 16 // 0.25 m vertical reveal per slate course
  const tabs = 10 // 0.40 m slate width

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size

      const rv = v * courses
      const iy = Math.floor(rv) % courses
      const fv = rv - Math.floor(rv) // 0 at bottom lip (eave edge of slate), 1 at top under next course

      const ru = u * tabs + (iy % 2) * 0.5
      const ix = ((Math.floor(ru) % tabs) + tabs) % tabs
      const fu = ru - Math.floor(ru)

      // Per-slate mineral cleavage tone & subtle warm/cool geological tint.
      const hTone = hash2D(ix, iy, seed + 19)
      const hTint = hash2D(ix, iy, seed + 53)
      const hOffset = (hash2D(ix, iy, seed + 137) - 0.5) * 0.045
      const macro = periodicFbm(u, v, 2, 2, seed + 7) - 0.5
      // Layered horizontal natural slate cleavage grain (strictly band-limited).
      const cleavageA = periodicNoise(u * 0.5, v * 2.0, 16, seed + 89) - 0.5
      const cleavageB = periodicNoise(u, v * 1.5, 32, seed + 173) - 0.5

      const fvAdj = clamp(fv + hOffset, 0, 1)
      // Smooth vertical keyway slot (~1.4 cm) and crisp horizontal bottom-course shadow lip (~3.5 cm).
      const edgeDistU = Math.min(fu, 1 - fu)
      const keyway = clamp((0.03 - edgeDistU) / 0.017, 0, 1)
      const courseLip = clamp((0.16 - fvAdj) / 0.16, 0, 1)
      const topShadow = clamp((fvAdj - 0.9) / 0.1, 0, 1)

      const slateMod =
        (0.84 + 0.3 * hTone) *
        (1 + 0.09 * macro + 0.07 * cleavageA + 0.04 * cleavageB) *
        (1 - 0.28 * courseLip - 0.24 * keyway - 0.12 * topShadow)

      const warm = 1 + 0.06 * (hTint - 0.5)
      const cool = 1 - 0.06 * (hTint - 0.5)

      const rLin = clamp(baseLin[0] * slateMod * warm, 0.02, 0.22)
      const gLin = clamp(baseLin[1] * slateMod, 0.02, 0.22)
      const bLin = clamp(baseLin[2] * slateMod * cool, 0.024, 0.25)

      const idx = (y * size + x) * 4
      albedo[idx] = linearToSrgbByte(rLin)
      albedo[idx + 1] = linearToSrgbByte(gLin)
      albedo[idx + 2] = linearToSrgbByte(bLin)
      albedo[idx + 3] = 255

      // Split slate is satin-matte (0.64..0.78 on faces, 0.84..0.92 in course shadows & keyways).
      const roughVal = clamp(
        0.72 + 0.07 * (hTone - 0.5) + 0.05 * macro + 0.04 * cleavageA + 0.13 * Math.max(courseLip, keyway),
        0.6,
        0.93
      )
      const rByte = Math.round(roughVal * 255)
      rough[idx] = rByte
      rough[idx + 1] = rByte
      rough[idx + 2] = rByte
      rough[idx + 3] = 255

      // Sloped shingle overlap: bottom lip is thick (raised 7 mm), tapering slightly up into upper course.
      const tiltH = 0.002 + (1 - fvAdj) * 0.0068
      const lipBevel = clamp(fvAdj / 0.06, 0, 1)
      height[y * size + x] = tiltH * lipBevel * (1 - 0.82 * keyway) + 0.0012 * cleavageA + 0.0005 * cleavageB
    }
  }

  const normalRgba = heightToNormalRgba(height, size, tileMetres, 1.2)
  return {
    map: makeTiledDataTexture(albedo, size, tileMetres, true),
    normalMap: makeTiledDataTexture(normalRgba, size, tileMetres, false),
    roughnessMap: makeTiledDataTexture(rough, size, tileMetres, false),
    tileMetres
  }
}

/**
 * Architectural standing-seam weathered zinc / dark steel for mansard & hip roof slopes
 * (`limestone` Parisian zinc & `industrial` gunmetal steel).
 * Physical patch: `4.0 m × 4.0 m` (8 vertical pans × 0.50 m pan width + staggered 2.0 m cross-locks).
 */
function buildStandingSeamTextures(baseLin: readonly [number, number, number], seed: number): CachedTextureSet {
  const size = TEX_SIZE
  const tileMetres = 4.0
  const albedo = new Uint8Array(size * size * 4)
  const rough = new Uint8Array(size * size * 4)
  const height = new Float32Array(size * size)

  const pans = 8 // 0.50 m pan width (64 texels/pan -> crisp at 5 m, clean mipmaps at 35 m)
  const crossRows = 2 // 2.00 m staggered horizontal cross-lock seams

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size

      const ru = u * pans
      const panIdx = Math.floor(ru) % pans
      const fu = ru - Math.floor(ru) // 0..1 across one 0.50 m pan

      // Raised standing-seam rib centered at pan boundaries (`fu ≈ 0` / `fu ≈ 1`).
      const distRib = Math.min(fu, 1 - fu)
      const rib = clamp((0.034 - distRib) / 0.015, 0, 1)
      const crease = Math.exp(-(((distRib - 0.044) / 0.022) ** 2))

      // Staggered horizontal cross-lock seam every 2.0 m along the slope.
      const rv = v * crossRows + (panIdx % 2) * 0.5
      const rowIdx = Math.floor(rv) % crossRows
      const fv = rv - Math.floor(rv)
      const distCross = Math.min(fv, 1 - fv)
      const crossLock = clamp((0.008 - distCross) / 0.005, 0, 1)
      const crossCrease = Math.exp(-(((distCross - 0.012) / 0.009) ** 2))

      // Subtle per-sheet rolling-mill variation + soft rainwater oxidation patina & brushed zinc streaks.
      const sheetTone = 0.935 + 0.13 * hash2D(panIdx, rowIdx, seed + 29)
      const patina = periodicFbm(u, v, 2, 2, seed + 61) - 0.5
      const rainStreak = periodicNoise(u, v * 0.25, 16, seed + 131) - 0.5
      const finePatina = periodicNoise(u, v, 24, seed + 199) - 0.5

      const mod =
        sheetTone *
        (1 + 0.11 * patina + 0.06 * rainStreak + 0.035 * finePatina) *
        (1 - 0.2 * crease - 0.1 * crossCrease + 0.05 * rib)

      const rLin = clamp(baseLin[0] * mod, 0.03, 0.38)
      const gLin = clamp(baseLin[1] * mod, 0.03, 0.38)
      const bLin = clamp(baseLin[2] * mod, 0.035, 0.42)

      const idx = (y * size + x) * 4
      albedo[idx] = linearToSrgbByte(rLin)
      albedo[idx + 1] = linearToSrgbByte(gLin)
      albedo[idx + 2] = linearToSrgbByte(bLin)
      albedo[idx + 3] = 255

      // Weathered architectural zinc/steel: soft satin pans (0.42..0.54), brighter rib crest, rougher crease.
      const roughVal = clamp(
        0.46 + 0.09 * patina + 0.05 * rainStreak + 0.03 * finePatina + 0.14 * crease + 0.07 * crossCrease - 0.07 * rib,
        0.32,
        0.72
      )
      const rByte = Math.round(roughVal * 255)
      rough[idx] = rByte
      rough[idx + 1] = rByte
      rough[idx + 2] = rByte
      rough[idx + 3] = 255

      // 1.6 cm raised standing-seam rib + 4 mm cross-lock + 0.8 mm gentle oil-canning across the flat pan.
      const oilCan = 0.0008 * Math.sin(fu * Math.PI) * Math.sin(v * Math.PI * 4)
      height[y * size + x] = 0.016 * rib + 0.004 * crossLock + oilCan + 0.0003 * finePatina
    }
  }

  const normalRgba = heightToNormalRgba(height, size, tileMetres, 1.05)
  return {
    map: makeTiledDataTexture(albedo, size, tileMetres, true),
    normalMap: makeTiledDataTexture(normalRgba, size, tileMetres, false),
    roughnessMap: makeTiledDataTexture(rough, size, tileMetres, false),
    tileMetres
  }
}

/**
 * Large-scale dressed limestone/granite courtyard plaza pavers (`6.0 m × 6.0 m`, 1.0 m × 1.0 m flagstones).
 */
function buildCourtyardPaverTextures(baseLin: readonly [number, number, number], seed: number): CachedTextureSet {
  const size = TEX_SIZE
  const tileMetres = 6.0
  const albedo = new Uint8Array(size * size * 4)
  const rough = new Uint8Array(size * size * 4)
  const height = new Float32Array(size * size)

  const rows = 6 // 1.0 m courses
  const cols = 6 // 1.0 m flagstones, running bond

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size

      const rv = v * rows
      const iy = Math.floor(rv) % rows
      const fv = rv - Math.floor(rv)
      const ru = u * cols + (iy % 2) * 0.5
      const ix = ((Math.floor(ru) % cols) + cols) % cols
      const fu = ru - Math.floor(ru)

      const distU = Math.min(fu, 1 - fu)
      const distV = Math.min(fv, 1 - fv)
      const joint = clamp((0.022 - Math.min(distU, distV)) / 0.012, 0, 1)

      const slabTone = 0.93 + 0.14 * hash2D(ix, iy, seed + 71)
      const grain = periodicFbm(u, v, 4, 2, seed + 97) - 0.5

      const mod = slabTone * (1 + 0.07 * grain) * (1 - 0.24 * joint)
      const rLin = clamp(baseLin[0] * mod, 0.08, 0.72)
      const gLin = clamp(baseLin[1] * mod, 0.08, 0.72)
      const bLin = clamp(baseLin[2] * mod, 0.08, 0.72)

      const idx = (y * size + x) * 4
      albedo[idx] = linearToSrgbByte(rLin)
      albedo[idx + 1] = linearToSrgbByte(gLin)
      albedo[idx + 2] = linearToSrgbByte(bLin)
      albedo[idx + 3] = 255

      const roughVal = clamp(0.88 + 0.04 * grain + 0.06 * joint, 0.8, 0.97)
      const rByte = Math.round(roughVal * 255)
      rough[idx] = rByte
      rough[idx + 1] = rByte
      rough[idx + 2] = rByte
      rough[idx + 3] = 255

      height[y * size + x] = 0.004 * (1 - joint) + 0.0008 * grain
    }
  }

  const normalRgba = heightToNormalRgba(height, size, tileMetres, 0.85)
  return {
    map: makeTiledDataTexture(albedo, size, tileMetres, true),
    normalMap: makeTiledDataTexture(normalRgba, size, tileMetres, false),
    roughnessMap: makeTiledDataTexture(rough, size, tileMetres, false),
    tileMetres
  }
}

/**
 * Restrained brushed cast-stone / limestone parapet & cornice trim (`4.0 m × 4.0 m`).
 */
function buildTrimStoneTextures(baseLin: readonly [number, number, number], seed: number): CachedTextureSet {
  const size = 256
  const tileMetres = 4.0
  const albedo = new Uint8Array(size * size * 4)
  const rough = new Uint8Array(size * size * 4)
  const height = new Float32Array(size * size)

  const blocks = 4 // 1.0 m subtle stone coping expansion joints
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size

      const ru = u * blocks
      const ix = Math.floor(ru) % blocks
      const fu = ru - Math.floor(ru)
      const joint = clamp((0.016 - Math.min(fu, 1 - fu)) / 0.01, 0, 1)

      const blockTone = 0.96 + 0.08 * hash2D(ix, 0, seed + 43)
      const grain = periodicFbm(u, v, 4, 2, seed + 151) - 0.5
      const mod = blockTone * (1 + 0.06 * grain) * (1 - 0.16 * joint)

      const idx = (y * size + x) * 4
      albedo[idx] = linearToSrgbByte(clamp(baseLin[0] * mod, 0.08, 0.85))
      albedo[idx + 1] = linearToSrgbByte(clamp(baseLin[1] * mod, 0.08, 0.85))
      albedo[idx + 2] = linearToSrgbByte(clamp(baseLin[2] * mod, 0.08, 0.85))
      albedo[idx + 3] = 255

      const roughVal = clamp(0.8 + 0.05 * grain + 0.06 * joint, 0.72, 0.94)
      const rByte = Math.round(roughVal * 255)
      rough[idx] = rByte
      rough[idx + 1] = rByte
      rough[idx + 2] = rByte
      rough[idx + 3] = 255

      height[y * size + x] = 0.0025 * (1 - joint) + 0.0007 * grain
    }
  }

  const normalRgba = heightToNormalRgba(height, size, tileMetres, 0.7)
  return {
    map: makeTiledDataTexture(albedo, size, tileMetres, true),
    normalMap: makeTiledDataTexture(normalRgba, size, tileMetres, false),
    roughnessMap: makeTiledDataTexture(rough, size, tileMetres, false),
    tileMetres
  }
}

function getOrBuildTextureSet(archetype: RoofMaterialArchetype, variant: string): CachedTextureSet {
  const canonicalVariant = variant in ROOF_VARIANT_PROFILES ? variant : 'default'
  const key = `${archetype}:${canonicalVariant}`
  const existing = TEXTURE_CACHE.get(key)
  if (existing) return existing

  const profile = getRoofVariantProfile(canonicalVariant)
  let seed = 0x524f4f46
  for (let i = 0; i < key.length; i++) {
    seed = (Math.imul(seed, 31) + key.charCodeAt(i)) | 0
  }

  let built: CachedTextureSet
  switch (archetype) {
    case 'flat-membrane':
      built = buildFlatMembraneTextures(profile.flatBaseLin, seed)
      break
    case 'slate':
      built = buildSlateRoofTextures(profile.mansardBaseLin, seed)
      break
    case 'standing-seam':
      built = buildStandingSeamTextures(profile.mansardBaseLin, seed)
      break
    case 'courtyard-paver':
      built = buildCourtyardPaverTextures(profile.courtyardBaseLin, seed)
      break
    case 'trim-stone':
      built = buildTrimStoneTextures(profile.trimBaseLin, seed)
      break
  }

  TEXTURE_CACHE.set(key, built)
  return built
}

/**
 * Create textured PBR roof & shell materials (`flatRoof`, `mansardRoof`, `courtyard`, `trim`)
 * calibrated to the active `KHR_materials_variants` palette (`default`, `brownstone`, `limestone`, `industrial`).
 *
 * Textures are cached and shared across rebuilds so calling `dispose()` on the returned materials
 * frees only material state without invalidating the shared texture cache.
 */
export function createRoofShellMaterials(variant: string): {
  readonly flatRoof: MeshStandardNodeMaterial
  readonly mansardRoof: MeshStandardNodeMaterial
  readonly courtyard: MeshStandardNodeMaterial
  readonly trim: MeshStandardNodeMaterial
  readonly mansardArchetype: 'slate' | 'standing-seam'
} {
  const profile = getRoofVariantProfile(variant)
  const flatTex = getOrBuildTextureSet('flat-membrane', variant)
  const mansardTex = getOrBuildTextureSet(profile.mansardArchetype, variant)
  const courtyardTex = getOrBuildTextureSet('courtyard-paver', variant)
  const trimTex = getOrBuildTextureSet('trim-stone', variant)

  const flatRoof = new MeshStandardNodeMaterial({
    color: '#ffffff',
    map: flatTex.map,
    normalMap: flatTex.normalMap,
    normalScale: new Vector2(0.75, 0.75),
    roughnessMap: flatTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.02
  })
  flatRoof.name = `GrammarFlatRoof(${variant})`

  const mansardRoof = new MeshStandardNodeMaterial({
    color: '#ffffff',
    map: mansardTex.map,
    normalMap: mansardTex.normalMap,
    normalScale: profile.mansardArchetype === 'standing-seam' ? new Vector2(0.95, 0.95) : new Vector2(0.85, 0.85),
    roughnessMap: mansardTex.roughnessMap,
    roughness: 1.0,
    metalness: profile.mansardMetalness
  })
  mansardRoof.name = `GrammarMansardRoof(${variant}:${profile.mansardArchetype})`

  const courtyard = new MeshStandardNodeMaterial({
    color: '#ffffff',
    map: courtyardTex.map,
    normalMap: courtyardTex.normalMap,
    normalScale: new Vector2(0.6, 0.6),
    roughnessMap: courtyardTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.02
  })
  courtyard.name = `GrammarCourtyard(${variant})`

  const trim = new MeshStandardNodeMaterial({
    color: '#ffffff',
    map: trimTex.map,
    normalMap: trimTex.normalMap,
    normalScale: new Vector2(0.5, 0.5),
    roughnessMap: trimTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.03
  })
  trim.name = `GrammarTrim(${variant})`

  return {
    flatRoof,
    mansardRoof,
    courtyard,
    trim,
    mansardArchetype: profile.mansardArchetype
  }
}
