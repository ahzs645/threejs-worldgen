/**
 * Precomputed 256-entry corner-configuration lookup table and D4 dihedral group utilities.
 *
 * Binding conventions (shared with Blender ticket 45):
 * - Axes: three.js / glTF, metres, +Y up.
 * - Corner bit index: `b = x + 2*z + 4*y` for `(x, y, z) ∈ {0, 1}³` relative to the spot's min corner.
 * - Bit strings are MSB-first (`b7...b0`), e.g. `00001111` (bottom slab), `00110011` (wall facing +Z).
 * - `R`: quarter-turn `(x, z) -> (1 - z, x)` (`rotation.y = -π/2` in three.js).
 * - `M`: mirror X `(x, z) -> (1 - x, z)` (`scale.x = -1`).
 * - Group `G = { R^k, M · R^k }`, `k ∈ {0, 1, 2, 3}` (8 elements, IDs `0..7` where `id = k + (mirror ? 4 : 0)`).
 * - Canonical byte = minimum byte over `G` (55 canonical classes; 70 under rotations only).
 * - Lookup stores `{ canonical, k, mirror }` such that `transformByte(canonical, k, mirror) === byte`.
 *
 * Zero three.js imports.
 */
import type { Vec3 } from '../core/base.ts'
import type { Rotation } from '../core/contract.ts'

/** Index `0..7` encoding a D4 transform `M^mirror · R^k` via `id = k + (mirror ? 4 : 0)`. */
export type TransformId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7

/** One precomputed entry of {@link CONFIG_TABLE} for a 2×2×2 corner occupancy byte (`0..255`). */
export interface ConfigTableEntry {
  /** Input 8-bit corner occupancy byte (`0..255`). */
  readonly byte: number
  /** Canonical byte (minimum over the 8-element D4 group `G`). */
  readonly canonical: number
  /** Quarter-turn count `k ∈ {0, 1, 2, 3}` in `transform = M^mirror · R^k`. */
  readonly k: Rotation
  /** Whether X-mirror `M` is applied after `R^k`. */
  readonly mirror: boolean
  /** Compact transform ID `k + (mirror ? 4 : 0)` in `0..7`. */
  readonly transformId: TransformId
  /**
   * 8-bit symmetry bitmask of `byte`: bit `t` (`1 << t`) is set iff `transformByteById(byte, t) === byte`.
   * For canonical bytes, this equals {@link canonicalSymmetryMask}.
   */
  readonly symmetryMask: number
  /**
   * 8-bit symmetry bitmask of `canonical`: bit `c` (`1 << c`) is set iff
   * `transformByteById(canonical, c) === canonical`. Every bit `c` represents a cosmetic transform
   * applicable in canonical space prior to `transformId` without changing corner occupancy.
   */
  readonly canonicalSymmetryMask: number
  /** Contiguous canonical class index `0..54` into {@link CANONICAL_BYTES}. */
  readonly canonicalIndex: number
}

/** Parsed components of a `cfg_<bits8>__<category>_<index>` asset name. */
export interface ParsedConfigAssetName {
  /** 8-character MSB-first bit string (`b7...b0`). */
  readonly bits: string
  /** Integer occupancy byte (`0..255`). */
  readonly byte: number
  /** Subtype category (e.g. `'base'`, `'wall_window'`, `'roof_hatch'`). */
  readonly category: string
  /** Non-negative subtype variant index. */
  readonly index: number
}

/** Compute corner bit index `b = x + 2*z + 4*y` for `(x, y, z) ∈ {0, 1}³`. */
export function cornerBitIndex(x: 0 | 1, y: 0 | 1, z: 0 | 1): number {
  return x + (z << 1) + (y << 2)
}

/** Unpack bit index `b ∈ 0..7` back into `[x, y, z] ∈ {0, 1}³`. */
export function bitIndexToCorner(bit: number): readonly [0 | 1, 0 | 1, 0 | 1] {
  return [(bit & 1) as 0 | 1, ((bit >>> 2) & 1) as 0 | 1, ((bit >>> 1) & 1) as 0 | 1]
}

/**
 * Apply one quarter-turn `R: (x, z) -> (1 - z, x)` to a corner bit index `b ∈ 0..7`.
 * Bottom cycle: `0 -> 1 -> 3 -> 2 -> 0`; top cycle: `4 -> 5 -> 7 -> 6 -> 4`.
 */
export function rotateCornerBitOnce(bit: number): number {
  const x = bit & 1
  const z = (bit >>> 1) & 1
  const y = (bit >>> 2) & 1
  const nx = 1 - z
  const nz = x
  return nx + (nz << 1) + (y << 2)
}

/** Apply X-mirror `M: (x, z) -> (1 - x, z)` to a corner bit index `b ∈ 0..7` (flips bit 0). */
export function mirrorCornerBit(bit: number): number {
  return bit ^ 1
}

/** Apply transform `M^mirror · R^k` to a single corner bit index `b ∈ 0..7`. */
export function transformCornerBit(bit: number, k: Rotation, mirror: boolean): number {
  let b = bit
  for (let i = 0; i < k; i++) {
    b = rotateCornerBitOnce(b)
  }
  return mirror ? b ^ 1 : b
}

/** Pack `(k, mirror)` into a compact `TransformId` (`0..7`). */
export function packTransformId(k: Rotation, mirror: boolean): TransformId {
  return ((k & 3) + (mirror ? 4 : 0)) as TransformId
}

/** Unpack a `TransformId` (`0..7`) into `{ k, mirror }`. */
export function unpackTransformId(id: TransformId): { readonly k: Rotation; readonly mirror: boolean } {
  return { k: (id & 3) as Rotation, mirror: id >= 4 }
}

/**
 * Compose two D4 transforms `a ∘ b` (apply `b` first, then `a`):
 * `(M^{ma} · R^{ka}) ∘ (M^{mb} · R^{kb})`.
 */
export function composeTransform(a: TransformId, b: TransformId): TransformId {
  const ka = a & 3
  const ma = a >= 4 ? 1 : 0
  const kb = b & 3
  const mb = b >= 4 ? 1 : 0
  if (mb === 0) {
    const k = ((ka + kb) & 3) as Rotation
    return packTransformId(k, ma === 1)
  }
  // R^{ka} · M = M · R^{-ka}
  const k = ((kb - ka + 4) & 3) as Rotation
  return packTransformId(k, (ma ^ 1) === 1)
}

/** Return the inverse transform `t^{-1}` in D4 so `composeTransform(t, invertTransform(t)) === 0`. */
export function invertTransform(t: TransformId): TransformId {
  const k = t & 3
  if (t >= 4) {
    // (M · R^k) is an involution: (M · R^k)^2 = M · (M · R^{-k}) · R^k = I.
    return t
  }
  return ((4 - k) & 3) as TransformId
}

/**
 * Apply `M^mirror · R^k` to an 8-bit corner occupancy byte (`0..255`).
 * Bit `P(b)` of the result equals bit `b` of `byte`.
 */
export function transformByte(byte: number, k: Rotation, mirror: boolean): number {
  const src = byte & 0xff
  let out = 0
  for (let b = 0; b < 8; b++) {
    if (((src >>> b) & 1) !== 0) {
      out |= 1 << transformCornerBit(b, k, mirror)
    }
  }
  return out
}

/** Apply transform `id ∈ 0..7` (`M^mirror · R^k`) to an 8-bit occupancy byte (`0..255`). */
export function transformByteById(byte: number, id: TransformId): number {
  return transformByte(byte, (id & 3) as Rotation, id >= 4)
}

/** Format an occupancy byte (`0..255`) as an 8-character MSB-first bit string (`b7...b0`). */
export function formatConfigBits(byte: number): string {
  return (byte & 0xff).toString(2).padStart(8, '0')
}

/** Parse an 8-character MSB-first bit string (`b7...b0`) into an occupancy byte (`0..255`), or `-1` if invalid. */
export function parseConfigBits(bits: string): number {
  if (!/^[01]{8}$/.test(bits)) return -1
  return Number.parseInt(bits, 2)
}

const CONFIG_ASSET_NAME_RE = /^cfg_([01]{8})__([a-z0-9]+(?:_[a-z0-9]+)*)_(\d+)$/

/** Parse a `cfg_<bits8>__<category>_<index>` configuration asset name, or return `null` if invalid. */
export function parseConfigAssetName(name: string): ParsedConfigAssetName | null {
  const match = CONFIG_ASSET_NAME_RE.exec(name)
  if (!match) return null
  const bits = match[1]
  const byte = Number.parseInt(bits, 2)
  return {
    bits,
    byte,
    category: match[2],
    index: Number.parseInt(match[3], 10)
  }
}

/** Format a canonical configuration asset name `cfg_<bits8>__<category>_<index>`. */
export function formatConfigAssetName(byte: number, category: string, index: number): string {
  return `cfg_${formatConfigBits(byte)}__${category}_${index}`
}

/** List the transform IDs (`0..7`) present in an 8-bit symmetry bitmask. */
export function symmetryMaskToIds(mask: number): TransformId[] {
  const ids: TransformId[] = []
  for (let t = 0; t < 8; t++) {
    if ((mask & (1 << t)) !== 0) ids.push(t as TransformId)
  }
  return ids
}

/** Convert a list of transform IDs (`0..7`) into an 8-bit symmetry bitmask. */
export function symmetryIdsToMask(ids: readonly TransformId[]): number {
  let mask = 0
  for (let i = 0; i < ids.length; i++) {
    mask |= 1 << (ids[i] & 7)
  }
  return mask
}

/**
 * Convert a D4 transform `M^mirror · R^k` into three.js Euler `[0, ry, 0]` and scale `[sx, 1, 1]`
 * for `Matrix4.compose(position, quaternion, scale)` (`T * R_y * S`):
 * - `R`: `(X, Z) -> (-Z, X)` corresponds to `rotation.y = -π/2`.
 * - `M · R^k = R^{-k} · M`, so applying `scale = [-1, 1, 1]` first followed by `rotation.y = +k * π/2`
 *   reproduces `M · R^k` identically.
 */
export function transformToEulerAndScale(
  k: Rotation,
  mirror: boolean
): { readonly rotation: Vec3; readonly scale: Vec3 } {
  const halfPi = Math.PI / 2
  if (!mirror) {
    const ry = k === 0 ? 0 : -k * halfPi
    return { rotation: [0, ry, 0], scale: [1, 1, 1] }
  }
  const ry = k === 0 ? 0 : k * halfPi
  return { rotation: [0, ry, 0], scale: [-1, 1, 1] }
}

/**
 * Convert a `TransformId` (`0..7`) into three.js Euler `[0, ry, 0]` and scale `[sx, 1, 1]`.
 */
export function transformIdToEulerAndScale(id: TransformId): { readonly rotation: Vec3; readonly scale: Vec3 } {
  return transformToEulerAndScale((id & 3) as Rotation, id >= 4)
}

/** Precompute the 256-entry configuration table and canonical byte lists at module load. */
function buildConfigTables(): {
  readonly table: readonly ConfigTableEntry[]
  readonly canonicalBytes: readonly number[]
  readonly rotationOnlyCanonicalBytes: readonly number[]
} {
  // First pass: find canonical byte and symmetry mask for each byte.
  const canonicalOf = new Uint8Array(256)
  const kOf = new Uint8Array(256)
  const mirrorOf = new Uint8Array(256)
  const symMaskOf = new Uint8Array(256)
  const canonicalSet = new Set<number>()
  const rotOnlySet = new Set<number>()

  for (let byte = 0; byte < 256; byte++) {
    // Symmetry mask of `byte`: which transforms t in 0..7 satisfy transformByteById(byte, t) === byte.
    let symMask = 0
    for (let t = 0; t < 8; t++) {
      if (transformByteById(byte, t as TransformId) === byte) {
        symMask |= 1 << t
      }
    }
    symMaskOf[byte] = symMask

    // Rotation-only canonical (for diagnostic / verification count = 70).
    let minRot = 256
    for (let k = 0; k < 4; k++) {
      const candidate = transformByte(byte, k as Rotation, false)
      if (candidate < minRot) minRot = candidate
    }
    rotOnlySet.add(minRot)

    // Full D4 canonical = min over { R^k, M·R^k }.
    let minByte = 256
    for (let t = 0; t < 8; t++) {
      const candidate = transformByteById(byte, t as TransformId)
      if (candidate < minByte) minByte = candidate
    }
    canonicalOf[byte] = minByte
    canonicalSet.add(minByte)

    // Find the first (smallest TransformId) transform t such that transformByteById(canonical, t) === byte.
    let chosenT: TransformId = 0
    for (let t = 0; t < 8; t++) {
      if (transformByteById(minByte, t as TransformId) === byte) {
        chosenT = t as TransformId
        break
      }
    }
    kOf[byte] = chosenT & 3
    mirrorOf[byte] = chosenT >= 4 ? 1 : 0
  }

  const canonicalBytes = [...canonicalSet].sort((a, b) => a - b)
  const rotationOnlyCanonicalBytes = [...rotOnlySet].sort((a, b) => a - b)
  const canonicalIndexMap = new Map<number, number>()
  for (let i = 0; i < canonicalBytes.length; i++) {
    canonicalIndexMap.set(canonicalBytes[i], i)
  }

  const entries: ConfigTableEntry[] = new Array(256)
  for (let byte = 0; byte < 256; byte++) {
    const canonical = canonicalOf[byte]
    const k = kOf[byte] as Rotation
    const mirror = mirrorOf[byte] === 1
    entries[byte] = Object.freeze({
      byte,
      canonical,
      k,
      mirror,
      transformId: packTransformId(k, mirror),
      symmetryMask: symMaskOf[byte],
      canonicalSymmetryMask: symMaskOf[canonical],
      canonicalIndex: canonicalIndexMap.get(canonical) ?? 0
    })
  }

  return {
    table: Object.freeze(entries),
    canonicalBytes: Object.freeze(canonicalBytes),
    rotationOnlyCanonicalBytes: Object.freeze(rotationOnlyCanonicalBytes)
  }
}

const PRECOMPUTED = buildConfigTables()

/** Precomputed 256-entry lookup table mapping every 2×2×2 corner byte to its canonical class, transform and symmetries. */
export const CONFIG_TABLE: readonly ConfigTableEntry[] = PRECOMPUTED.table

/** Sorted list of all 55 canonical corner-configuration bytes under `{ R^k, M · R^k }`. */
export const CANONICAL_BYTES: readonly number[] = PRECOMPUTED.canonicalBytes

/** Sorted list of all 70 canonical corner-configuration bytes under quarter-turn rotations `{ R^k }` only. */
export const ROTATION_ONLY_CANONICAL_BYTES: readonly number[] = PRECOMPUTED.rotationOnlyCanonicalBytes

/**
 * Return all D4 transform IDs `h ∈ 0..7` satisfying `transformByteById(entry.canonical, h) === byte`.
 * Each `h` is `composeTransform(entry.transformId, c)` for a cosmetic symmetry `c` of `canonical`.
 */
export function getCosmeticTransformsForByte(byte: number): TransformId[] {
  const entry = CONFIG_TABLE[byte & 0xff]
  const out: TransformId[] = []
  const mask = entry.canonicalSymmetryMask
  for (let c = 0; c < 8; c++) {
    if ((mask & (1 << c)) !== 0) {
      out.push(composeTransform(entry.transformId, c as TransformId))
    }
  }
  return out
}
