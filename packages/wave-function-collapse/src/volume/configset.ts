/**
 * `configset.json` manifest schema, validation, D4 socket transformation, AssetCatalog conversion,
 * and built-in synthetic 55-configuration architectural configset (used until Blender ticket 45 lands
 * or as a zero-network fallback).
 *
 * Zero three.js imports.
 */
import type { AssetCatalog, PrimitiveAsset, Vec3 } from '../core/base.ts'
import {
  EMPTY_SOCKET,
  FACES,
  isHorizontalFace,
  parseVerticalSocket,
  rotateSockets,
  type Face,
  type LevelBounds,
  type Rotation,
  type TileSockets
} from '../core/contract.ts'
import {
  CANONICAL_BYTES,
  CONFIG_TABLE,
  formatConfigAssetName,
  formatConfigBits,
  parseConfigBits,
  symmetryIdsToMask,
  symmetryMaskToIds,
  type TransformId
} from './config-table.ts'

/** Optional per-face socket declarations for a configuration subtype (omitted faces are unconstrained). */
export type PartialTileSockets = Partial<Record<Face, string>>

/** One subtype variant belonging to a canonical 2×2×2 configuration in `configset.json`. */
export interface ConfigSubtypeDefinition {
  /** Unique asset ID following `cfg_<bits8>__<category>_<index>` (e.g. `cfg_00110011__wall_window_0`). */
  readonly id: string
  /** Semantic category (`'base'` is the default subtype). */
  readonly category: string
  /** Relative GLB/glTF asset path, or `null` for non-rendered configurations (`00000000`, `11111111`). */
  readonly mesh: string | null
  /** Relative sampling weight (positive finite number, defaults to `1.0`). */
  readonly weight?: number
  /** Optional ticket-41 face sockets applied only on faces where detail continuity matters. */
  readonly sockets?: PartialTileSockets
  /** Optional semantic tags (e.g. `'ground'`, `'roof'`, `'street'`, `'window'`). */
  readonly tags?: readonly string[]
  /** Optional inclusive y-level restriction. */
  readonly levels?: LevelBounds
  /**
   * Whether allowed cosmetic transforms from `symmetry` may be applied to orient this subtype (default `true`).
   * Set `false` for symmetric plain subtypes to avoid redundant identical prototypes.
   */
  readonly allowCosmeticTransforms?: boolean
}

/** One canonical configuration entry in `configset.json`. */
export interface ConfigEntryDefinition {
  /** 8-character MSB-first bit string (`b7...b0`), e.g. `'00110011'`. */
  readonly bits: string
  /** Canonical byte integer (`0..255`, equal to `parseConfigBits(bits)`). */
  readonly canonical: number
  /** Transform IDs (`0..7`) in `G = { R^k, M·R^k }` that leave this canonical configuration unchanged. */
  readonly symmetry: readonly TransformId[]
  /** Ordered list of subtype variants for this canonical configuration (at least one, usually `'base'`). */
  readonly subtypes: readonly ConfigSubtypeDefinition[]
}

/** Required volume-point state in a multi-block pattern (`1` = full, `0` = empty, `-1` / `null` = wildcard). */
export type PatternPointState = 0 | 1 | -1 | null

/** Nested volume-pattern shape exported by Blender (ticket 45) inside `configset.json.multiBlocks`. */
export interface MultiBlockVolumePattern {
  /** Volume-point dimensions `[sx + 1, sy + 1, sz + 1]`. */
  readonly dims: Vec3
  /** Flattened occupancy states `x + dims[0] * (z + dims[2] * y)`. */
  readonly points: readonly PatternPointState[]
}

/** Multi-block architectural feature spanning multiple dual spots (e.g. grand entrance, loading dock, water tower). */
export interface MultiBlockDefinition {
  /** Unique asset ID (e.g. `'mb_grand_entrance'`). */
  readonly id: string
  /** Optional semantic category. */
  readonly category?: string
  /** Relative GLB/glTF path or synthetic URI. */
  readonly mesh: string
  /** Extent in dual spots `[sx, sy, sz]`. */
  readonly spotSize: Vec3
  /**
   * Required volume-point occupancy pattern of dimensions `[sx + 1, sy + 1, sz + 1]`,
   * flattened `x + (sx + 1) * (z + (sz + 1) * y)`.
   */
  readonly pointPattern: readonly PatternPointState[]
  /** Optional Blender ticket-45 alias for {@link spotSize} (normalized by {@link normalizeConfigSetManifest}). */
  readonly size?: Vec3
  /** Optional Blender ticket-45 alias for {@link pointPattern} (normalized by {@link normalizeConfigSetManifest}). */
  readonly pattern?: MultiBlockVolumePattern
  /** Allowed quarter-turn rotations `k ∈ {0, 1, 2, 3}` (default `[0, 1, 2, 3]`). */
  readonly rotations?: readonly Rotation[]
  /** Whether X-mirroring `M` is allowed (default `false`). */
  readonly allowMirror?: boolean
  /** Relative stamping weight (default `1.0`). */
  readonly weight?: number
  /** Minimum Euclidean distance in spots between anchors of this multi-block (default `0`). */
  readonly minSpacing?: number
  /** Optional inclusive y-level restriction on the anchor spot's `y` coordinate. */
  readonly levels?: LevelBounds
  /** Optional semantic tags. */
  readonly tags?: readonly string[]
}

/** One entry of the 256-byte symmetry table exported by Blender (ticket 45) in `configset.json.symmetry`. */
export interface ConfigSetSymmetryEntry {
  /** Input 8-bit corner occupancy byte (`0..255`). */
  readonly byte: number
  /** 8-character MSB-first bit string (`b7...b0`). */
  readonly bits: string
  /** Canonical byte (minimum over D4 group `G`). */
  readonly canonical: number
  /** Optional 8-character bit string for `canonical`. */
  readonly canonicalBits?: string
  /** Quarter-turn count `k ∈ {0, 1, 2, 3}` in `M^mirror · R^k`. */
  readonly k: Rotation
  /** Whether X-mirror `M` is applied after `R^k`. */
  readonly mirror: boolean
  /** 8-bit symmetry bitmask of `byte`. */
  readonly symmetryMask: number
  /** Optional list of transform IDs (`0..7`) matching `symmetryMask`. */
  readonly symmetry?: readonly TransformId[]
}

/** One mismatch reported by {@link diffConfigSetSymmetryTable}. */
export interface SymmetryTableMismatch {
  /** Byte index (`0..255`, or `-1` for table length mismatch). */
  readonly byte: number
  /** Field that disagreed with {@link CONFIG_TABLE}. */
  readonly field:
    | 'length'
    | 'byte'
    | 'bits'
    | 'canonical'
    | 'canonicalBits'
    | 'k'
    | 'mirror'
    | 'symmetryMask'
    | 'symmetry'
  /** Value expected from {@link CONFIG_TABLE}. */
  readonly expected: unknown
  /** Actual value found in the exported table. */
  readonly actual: unknown
}

/** Root schema of `configset.json` shared between Blender (ticket 45) and TypeScript (ticket 46). */
export interface ConfigSetManifest {
  /** Optional configset name. */
  readonly name?: string
  /** Optional schema version (defaults to `1`). */
  readonly version?: number
  /** Volume point pitch / spot dimensions `[sx, sy, sz]` in metres (standard `[3.0, 3.2, 3.0]`). */
  readonly cellSize: Vec3
  /** Canonical configuration entries (up to 55). */
  readonly configurations: readonly ConfigEntryDefinition[]
  /** Optional multi-block architectural features stamped before detail WFC. */
  readonly multiBlocks?: readonly MultiBlockDefinition[]
  /** Optional full 256-entry symmetry table exported by Blender (ticket 45) for cross-language diffing. */
  readonly symmetry?: readonly ConfigSetSymmetryEntry[]
}

/** Validation issue reported by {@link validateConfigSet}. */
export interface ConfigSetValidationIssue {
  /** `'error'` breaks execution; `'warning'` flags incomplete authoring (e.g. missing canonical classes). */
  readonly severity: 'error' | 'warning'
  /** Optional canonical bits or asset ID associated with the issue. */
  readonly target?: string
  /** Human-readable description. */
  readonly message: string
}

/** Result returned by {@link validateConfigSet}. */
export interface ConfigSetValidationResult {
  /** `true` when there are zero `'error'` issues. */
  readonly valid: boolean
  /** All issues (errors and warnings). */
  readonly issues: readonly ConfigSetValidationIssue[]
  /** Only `'error'` issues. */
  readonly errors: readonly ConfigSetValidationIssue[]
  /** Only `'warning'` issues. */
  readonly warnings: readonly ConfigSetValidationIssue[]
}

/** Internal sentinel socket label denoting an unconstrained / unspecified subtype face. */
export const OPEN_DETAIL_SOCKET = '__open__'

/** Flip an asymmetric horizontal socket label under X-mirroring (`"a"` <-> `"af"`, symmetric/empty/open unchanged). */
export function mirrorHorizontalSocket(socket: string): string {
  if (socket === EMPTY_SOCKET || socket === OPEN_DETAIL_SOCKET || socket.endsWith('s')) return socket
  return socket.endsWith('f') ? socket.slice(0, -1) : `${socket}f`
}

/** Mirror a vertical socket label under X-mirroring (`r -> (4 - r) & 3` preserves +Z/-Z walls and swaps +X/-X). */
export function mirrorVerticalSocket(socket: string): string {
  if (socket === EMPTY_SOCKET || socket === OPEN_DETAIL_SOCKET) return socket
  const parsed = parseVerticalSocket(socket)
  if (!parsed || parsed.kind !== 'oriented') return socket
  const nextRot = ((4 - parsed.rotation) & 3) as Rotation
  return `v${parsed.name}_${nextRot}`
}

/**
 * Transform a full 6-face socket record by D4 transform `M^mirror · R^k`.
 *
 * Note: `R` maps `(x, z) -> (1 - z, x)` (`rotation.y = -π/2`), which equals ticket 42's
 * CCW `rotateSockets` by `contractRot = (4 - k) & 3`. Then `M` swaps `px <-> nx` and flips
 * horizontal asymmetric labels and vertical oriented indices.
 */
export function transformDetailSockets(sockets: TileSockets, k: Rotation, mirror: boolean): TileSockets {
  const contractRot = ((4 - k) & 3) as Rotation
  const rotated = rotateSockets(sockets, contractRot)
  if (!mirror) return rotated
  return {
    px: mirrorHorizontalSocket(rotated.nx),
    nx: mirrorHorizontalSocket(rotated.px),
    pz: mirrorHorizontalSocket(rotated.pz),
    nz: mirrorHorizontalSocket(rotated.nz),
    py: mirrorVerticalSocket(rotated.py),
    ny: mirrorVerticalSocket(rotated.ny)
  }
}

/** Expand an optional {@link PartialTileSockets} into a full 6-face record using {@link OPEN_DETAIL_SOCKET}. */
export function normalizeSubtypeSockets(partial?: PartialTileSockets): TileSockets {
  return {
    px: partial?.px ?? OPEN_DETAIL_SOCKET,
    nx: partial?.nx ?? OPEN_DETAIL_SOCKET,
    pz: partial?.pz ?? OPEN_DETAIL_SOCKET,
    nz: partial?.nz ?? OPEN_DETAIL_SOCKET,
    py: partial?.py ?? OPEN_DETAIL_SOCKET,
    ny: partial?.ny ?? OPEN_DETAIL_SOCKET
  }
}

/** Convert a {@link ConfigSetManifest} into an {@link AssetCatalog} for the shared {@link AssetLibrary} loader. */
export function configSetToCatalog(manifest: ConfigSetManifest): AssetCatalog<PrimitiveAsset> {
  const assets: PrimitiveAsset[] = []
  for (const cfg of manifest.configurations) {
    for (const sub of cfg.subtypes) {
      assets.push({
        id: sub.id,
        mesh: sub.mesh,
        weight: sub.weight ?? 1,
        tags: sub.tags,
        kind: 'tile'
      })
    }
  }
  if (manifest.multiBlocks) {
    for (const mb of manifest.multiBlocks) {
      assets.push({
        id: mb.id,
        mesh: mb.mesh,
        weight: mb.weight ?? 1,
        tags: mb.tags,
        kind: 'tile'
      })
    }
  }
  return {
    name: manifest.name ?? 'configset',
    version: manifest.version ?? 1,
    assets
  }
}

/**
 * Diff an exported 256-entry `configset.json.symmetry` table (from Blender ticket 45) against
 * TypeScript's precomputed {@link CONFIG_TABLE}. Returns an empty array when every byte matches identically.
 */
export function diffConfigSetSymmetryTable(entries: readonly ConfigSetSymmetryEntry[]): SymmetryTableMismatch[] {
  const mismatches: SymmetryTableMismatch[] = []
  if (entries.length !== 256) {
    mismatches.push({ byte: -1, field: 'length', expected: 256, actual: entries.length })
  }
  const limit = Math.min(256, entries.length)
  for (let byte = 0; byte < limit; byte++) {
    const actual = entries[byte]
    const expected = CONFIG_TABLE[byte]
    if (actual.byte !== expected.byte) {
      mismatches.push({ byte, field: 'byte', expected: expected.byte, actual: actual.byte })
    }
    const expectedBits = formatConfigBits(byte)
    if (actual.bits !== expectedBits) {
      mismatches.push({ byte, field: 'bits', expected: expectedBits, actual: actual.bits })
    }
    if (actual.canonical !== expected.canonical) {
      mismatches.push({ byte, field: 'canonical', expected: expected.canonical, actual: actual.canonical })
    }
    const expectedCanonicalBits = formatConfigBits(expected.canonical)
    if (actual.canonicalBits !== undefined && actual.canonicalBits !== expectedCanonicalBits) {
      mismatches.push({
        byte,
        field: 'canonicalBits',
        expected: expectedCanonicalBits,
        actual: actual.canonicalBits
      })
    }
    if (actual.k !== expected.k) {
      mismatches.push({ byte, field: 'k', expected: expected.k, actual: actual.k })
    }
    if (actual.mirror !== expected.mirror) {
      mismatches.push({ byte, field: 'mirror', expected: expected.mirror, actual: actual.mirror })
    }
    if (actual.symmetryMask !== expected.symmetryMask) {
      mismatches.push({ byte, field: 'symmetryMask', expected: expected.symmetryMask, actual: actual.symmetryMask })
    }
    if (actual.symmetry !== undefined) {
      const actualMask = symmetryIdsToMask(actual.symmetry)
      if (actualMask !== expected.symmetryMask) {
        mismatches.push({
          byte,
          field: 'symmetry',
          expected: symmetryMaskToIds(expected.symmetryMask),
          actual: actual.symmetry
        })
      }
    }
  }
  return mismatches
}

/**
 * Normalize a parsed `configset.json` manifest so both TS-native multi-blocks (`spotSize` / `pointPattern`)
 * and Blender ticket-45 multi-blocks (`size` / `pattern: { dims, points }`) share one canonical shape.
 * Returns the original object reference untouched when already normalized.
 */
export function normalizeConfigSetManifest(manifest: ConfigSetManifest): ConfigSetManifest {
  const mbs = manifest.multiBlocks
  if (!mbs || mbs.length === 0) return manifest

  let changed = false
  const normalizedMbs: MultiBlockDefinition[] = new Array(mbs.length)
  for (let i = 0; i < mbs.length; i++) {
    const mb = mbs[i] as MultiBlockDefinition & {
      readonly size?: Vec3
      readonly pattern?: MultiBlockVolumePattern
    }
    const hasSpotSize = Array.isArray(mb.spotSize) && mb.spotSize.length === 3
    const hasPointPattern = Array.isArray(mb.pointPattern)
    if (hasSpotSize && hasPointPattern) {
      normalizedMbs[i] = mb
      continue
    }
    const spotSize = hasSpotSize ? mb.spotSize : mb.size
    const pointPattern = hasPointPattern ? mb.pointPattern : mb.pattern?.points
    if (spotSize && pointPattern) {
      changed = true
      normalizedMbs[i] = {
        ...mb,
        spotSize,
        pointPattern
      }
    } else {
      normalizedMbs[i] = mb
    }
  }

  return changed ? { ...manifest, multiBlocks: normalizedMbs } : manifest
}

/**
 * Validate a {@link ConfigSetManifest} against the binding conventions in section 2 of the guide:
 * cell dimensions, canonical bytes, symmetry table parity with {@link CONFIG_TABLE}, unique IDs,
 * valid weights/sockets, and multi-block pattern dimensions.
 */
export function validateConfigSet(rawManifest: ConfigSetManifest): ConfigSetValidationResult {
  const manifest = normalizeConfigSetManifest(rawManifest)
  const issues: ConfigSetValidationIssue[] = []
  const error = (message: string, target?: string) => issues.push({ severity: 'error', target, message })
  const warn = (message: string, target?: string) => issues.push({ severity: 'warning', target, message })

  if (
    !Array.isArray(manifest.cellSize) ||
    manifest.cellSize.length !== 3 ||
    manifest.cellSize.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n <= 0)
  ) {
    error('Manifest cellSize must be three positive finite numbers [sx, sy, sz].')
  }

  const seenCanonical = new Set<number>()
  const seenIds = new Set<string>()

  for (const cfg of manifest.configurations) {
    const parsed = parseConfigBits(cfg.bits)
    if (parsed < 0) {
      error(`Configuration bits "${cfg.bits}" must be an 8-character binary string.`, cfg.bits)
      continue
    }
    if (parsed !== cfg.canonical) {
      error(`Configuration bits "${cfg.bits}" (${parsed}) does not match canonical ${cfg.canonical}.`, cfg.bits)
    }
    const tableEntry = CONFIG_TABLE[parsed]
    if (tableEntry.canonical !== parsed) {
      error(
        `Configuration "${cfg.bits}" (${parsed}) is not canonical (expected ${formatConfigBits(tableEntry.canonical)}).`,
        cfg.bits
      )
    }
    if (seenCanonical.has(parsed)) {
      error(`Duplicate canonical configuration "${cfg.bits}".`, cfg.bits)
    }
    seenCanonical.add(parsed)

    const declaredMask = symmetryIdsToMask(cfg.symmetry)
    if (declaredMask !== tableEntry.canonicalSymmetryMask) {
      error(
        `Symmetry list for "${cfg.bits}" (${JSON.stringify(cfg.symmetry)}) disagrees with CONFIG_TABLE (${JSON.stringify(symmetryMaskToIds(tableEntry.canonicalSymmetryMask))}).`,
        cfg.bits
      )
    }

    if (!Array.isArray(cfg.subtypes) || cfg.subtypes.length === 0) {
      error(`Configuration "${cfg.bits}" must declare at least one subtype.`, cfg.bits)
      continue
    }

    for (const sub of cfg.subtypes) {
      if (!sub.id || typeof sub.id !== 'string') {
        error(`Subtype in "${cfg.bits}" is missing a non-empty string id.`, cfg.bits)
        continue
      }
      if (seenIds.has(sub.id)) {
        error(`Duplicate subtype id "${sub.id}".`, sub.id)
      }
      seenIds.add(sub.id)
      const weight = sub.weight ?? 1
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
        error(`Subtype "${sub.id}" has invalid weight ${String(sub.weight)}.`, sub.id)
      }
      if (sub.sockets) {
        for (const face of FACES) {
          const s = sub.sockets[face]
          if (s === undefined) continue
          if (typeof s !== 'string' || s.length === 0) {
            error(`Subtype "${sub.id}" has invalid socket on face "${face}".`, sub.id)
          } else if (!isHorizontalFace(face) && parseVerticalSocket(s) === null) {
            error(`Subtype "${sub.id}" vertical socket "${s}" on face "${face}" is invalid.`, sub.id)
          }
        }
      }
    }
  }

  for (const canonical of CANONICAL_BYTES) {
    if (!seenCanonical.has(canonical)) {
      warn(
        `Missing canonical configuration ${formatConfigBits(canonical)} (${canonical}).`,
        formatConfigBits(canonical)
      )
    }
  }

  if (manifest.multiBlocks) {
    for (const mb of manifest.multiBlocks) {
      if (!mb.id || typeof mb.id !== 'string') {
        error('Multi-block is missing a non-empty string id.')
        continue
      }
      if (seenIds.has(mb.id)) {
        error(`Duplicate asset id "${mb.id}" in multiBlocks.`, mb.id)
      }
      seenIds.add(mb.id)
      const [sx, sy, sz] = mb.spotSize
      if (!Number.isInteger(sx) || sx < 1 || !Number.isInteger(sy) || sy < 1 || !Number.isInteger(sz) || sz < 1) {
        error(`Multi-block "${mb.id}" spotSize must be positive integers.`, mb.id)
        continue
      }
      const expectedLen = (sx + 1) * (sy + 1) * (sz + 1)
      if (!Array.isArray(mb.pointPattern) || mb.pointPattern.length !== expectedLen) {
        error(
          `Multi-block "${mb.id}" pointPattern length ${mb.pointPattern?.length ?? 0} != expected ${expectedLen} for spotSize [${sx},${sy},${sz}].`,
          mb.id
        )
      }
    }
  }

  if (manifest.symmetry) {
    const symDiffs = diffConfigSetSymmetryTable(manifest.symmetry)
    for (const d of symDiffs) {
      error(
        `Exported symmetry table mismatch at byte ${d.byte} (${d.field}): expected ${JSON.stringify(d.expected)}, got ${JSON.stringify(d.actual)}.`,
        d.byte >= 0 ? formatConfigBits(d.byte) : 'symmetry'
      )
    }
  }

  const errors = issues.filter((i) => i.severity === 'error')
  const warnings = issues.filter((i) => i.severity === 'warning')
  return { valid: errors.length === 0, issues, errors, warnings }
}

/** Standard architectural spot size `[3.0, 3.2, 3.0]` (metres). */
export const DEFAULT_SPOT_SIZE: Vec3 = [3.0, 3.2, 3.0]

/** Canonical byte for empty space (`00000000`). */
export const EMPTY_CONFIG_BYTE = 0x00

/** Canonical byte for fully solid interior (`11111111`). */
export const FULL_CONFIG_BYTE = 0xff

/** Canonical byte for flat floor/roof slab (`00001111`). */
export const ROOF_CONFIG_BYTE = 0x0f

/** Canonical byte for straight vertical wall facing +Z (`00110011`). */
export const WALL_CONFIG_BYTE = 0x33

/** Canonical byte for outer vertical corner column (`00010001`). */
export const OUTER_CORNER_CONFIG_BYTE = 0x11

/** Canonical byte for inner vertical corner (`01110111`). */
export const INNER_CORNER_CONFIG_BYTE = 0x77

/** Canonical byte for roof parapet edge (`00000011`). */
export const PARAPET_EDGE_CONFIG_BYTE = 0x03

/**
 * Helper to build a flattened multi-block volume-point pattern from `[y][z][x]` layers.
 * Point dims are `[sx + 1, sy + 1, sz + 1]`.
 */
function buildPointPattern(layers: readonly (readonly (readonly PatternPointState[])[])[]): PatternPointState[] {
  const out: PatternPointState[] = []
  for (let y = 0; y < layers.length; y++) {
    for (let z = 0; z < layers[y].length; z++) {
      for (let x = 0; x < layers[y][z].length; x++) {
        out.push(layers[y][z][x])
      }
    }
  }
  return out
}

/**
 * Create a complete, valid synthetic 55-configuration {@link ConfigSetManifest} with rich architectural
 * subtypes (walls, roofs, corners, parapets, fire escapes with vertical sockets, street-facing storefronts)
 * and 4 multi-block stamps (grand entrance, loading dock, rooftop water tower, rooftop mechanical penthouse).
 *
 * Used by tests, benchmarks, and the volume-editor demo whenever external Blender GLBs are absent.
 */
export function createSyntheticConfigSet(cellSize: Vec3 = DEFAULT_SPOT_SIZE): ConfigSetManifest {
  const configurations: ConfigEntryDefinition[] = CANONICAL_BYTES.map((canonical) => {
    const bits = formatConfigBits(canonical)
    const entry = CONFIG_TABLE[canonical]
    const symmetry = symmetryMaskToIds(entry.canonicalSymmetryMask)

    if (canonical === EMPTY_CONFIG_BYTE) {
      return {
        bits,
        canonical,
        symmetry,
        subtypes: [
          {
            id: formatConfigAssetName(canonical, 'base', 0),
            category: 'base',
            mesh: null,
            weight: 1,
            tags: ['air'],
            allowCosmeticTransforms: false
          }
        ]
      }
    }

    if (canonical === FULL_CONFIG_BYTE) {
      return {
        bits,
        canonical,
        symmetry,
        subtypes: [
          {
            id: formatConfigAssetName(canonical, 'base', 0),
            category: 'base',
            mesh: null,
            weight: 1,
            tags: ['interior'],
            allowCosmeticTransforms: false
          }
        ]
      }
    }

    if (canonical === WALL_CONFIG_BYTE) {
      return {
        bits,
        canonical,
        symmetry,
        subtypes: [
          {
            id: formatConfigAssetName(canonical, 'base', 0),
            category: 'base',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'base', 0)}`,
            weight: 2.2,
            tags: ['wall', 'plain'],
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_window', 0),
            category: 'wall_window',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_window', 0)}`,
            weight: 5.0,
            tags: ['wall', 'window'],
            levels: { min: 1 },
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_paired', 0),
            category: 'wall_paired',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_paired', 0)}`,
            weight: 4.2,
            tags: ['wall', 'window'],
            levels: { min: 1 },
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_balcony', 0),
            category: 'wall_balcony',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_balcony', 0)}`,
            weight: 0.85,
            tags: ['wall', 'balcony'],
            levels: { min: 1 },
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_storefront', 0),
            category: 'wall_storefront',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_storefront', 0)}`,
            weight: 4.5,
            sockets: { px: 'storefront_s', nx: 'storefront_s' },
            tags: ['wall', 'ground', 'storefront', 'street'],
            levels: { min: 0, max: 0 },
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_door', 0),
            category: 'wall_door',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_door', 0)}`,
            weight: 1.0,
            tags: ['wall', 'ground', 'entrance'],
            levels: { min: 0, max: 0 },
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_vent', 0),
            category: 'wall_vent',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_vent', 0)}`,
            weight: 0.25,
            tags: ['wall', 'industrial'],
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_fire_escape_base', 0),
            category: 'wall_fire_escape',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_fire_escape_base', 0)}`,
            weight: 0.35,
            sockets: { py: 'vfire_0' },
            tags: ['wall', 'ground', 'fire_escape'],
            levels: { min: 0, max: 0 },
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_fire_escape_mid', 0),
            category: 'wall_fire_escape',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_fire_escape_mid', 0)}`,
            weight: 0.65,
            sockets: { py: 'vfire_0', ny: 'vfire_0' },
            tags: ['wall', 'fire_escape'],
            levels: { min: 1 },
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'wall_fire_escape_top', 0),
            category: 'wall_fire_escape',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'wall_fire_escape_top', 0)}`,
            weight: 0.65,
            sockets: { ny: 'vfire_0' },
            tags: ['wall', 'fire_escape'],
            levels: { min: 1 },
            allowCosmeticTransforms: false
          }
        ]
      }
    }

    if (canonical === ROOF_CONFIG_BYTE) {
      return {
        bits,
        canonical,
        symmetry,
        subtypes: [
          {
            id: formatConfigAssetName(canonical, 'base', 0),
            category: 'base',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'base', 0)}`,
            weight: 8.0,
            tags: ['roof', 'plain'],
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'roof_hatch', 0),
            category: 'roof_hatch',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'roof_hatch', 0)}`,
            weight: 0.7,
            tags: ['roof', 'access'],
            allowCosmeticTransforms: true
          },
          {
            id: formatConfigAssetName(canonical, 'roof_hvac', 0),
            category: 'roof_hvac',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'roof_hvac', 0)}`,
            weight: 1.1,
            tags: ['roof', 'mechanical'],
            allowCosmeticTransforms: true
          },
          {
            id: formatConfigAssetName(canonical, 'roof_skylight', 0),
            category: 'roof_skylight',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'roof_skylight', 0)}`,
            weight: 1.0,
            tags: ['roof', 'skylight'],
            allowCosmeticTransforms: true
          },
          {
            id: formatConfigAssetName(canonical, 'roof_vent', 0),
            category: 'roof_vent',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'roof_vent', 0)}`,
            weight: 0.9,
            tags: ['roof', 'mechanical'],
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'roof_solar', 0),
            category: 'roof_solar',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'roof_solar', 0)}`,
            weight: 1.0,
            tags: ['roof', 'solar'],
            allowCosmeticTransforms: false
          }
        ]
      }
    }

    if (canonical === OUTER_CORNER_CONFIG_BYTE) {
      return {
        bits,
        canonical,
        symmetry,
        subtypes: [
          {
            id: formatConfigAssetName(canonical, 'base', 0),
            category: 'base',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'base', 0)}`,
            weight: 2.5,
            tags: ['corner', 'outer'],
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'corner_quoins', 0),
            category: 'corner_quoins',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'corner_quoins', 0)}`,
            weight: 1.5,
            tags: ['corner', 'outer', 'quoins'],
            allowCosmeticTransforms: false
          }
        ]
      }
    }

    if (canonical === INNER_CORNER_CONFIG_BYTE) {
      return {
        bits,
        canonical,
        symmetry,
        subtypes: [
          {
            id: formatConfigAssetName(canonical, 'base', 0),
            category: 'base',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'base', 0)}`,
            weight: 2.5,
            tags: ['corner', 'inner'],
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'corner_downspout', 0),
            category: 'corner_downspout',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'corner_downspout', 0)}`,
            weight: 1.2,
            tags: ['corner', 'inner', 'drainage'],
            allowCosmeticTransforms: false
          }
        ]
      }
    }

    if (canonical === PARAPET_EDGE_CONFIG_BYTE) {
      return {
        bits,
        canonical,
        symmetry,
        subtypes: [
          {
            id: formatConfigAssetName(canonical, 'base', 0),
            category: 'base',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'base', 0)}`,
            weight: 3.0,
            tags: ['roof', 'parapet'],
            allowCosmeticTransforms: false
          },
          {
            id: formatConfigAssetName(canonical, 'parapet_railing', 0),
            category: 'parapet_railing',
            mesh: `synthetic://${formatConfigAssetName(canonical, 'parapet_railing', 0)}`,
            weight: 1.1,
            tags: ['roof', 'parapet', 'railing'],
            allowCosmeticTransforms: false
          }
        ]
      }
    }

    const id = formatConfigAssetName(canonical, 'base', 0)
    return {
      bits,
      canonical,
      symmetry,
      subtypes: [
        {
          id,
          category: 'base',
          mesh: `synthetic://${id}`,
          weight: 1,
          tags: ['structural'],
          allowCosmeticTransforms: false
        }
      ]
    }
  })

  // 4 multi-block architectural stamps:
  // 1. Grand entrance (2×1×1 wall spots along a flat +Z ground facade)
  const grandEntrance: MultiBlockDefinition = {
    id: 'mb_grand_entrance',
    category: 'entrance',
    mesh: 'synthetic://mb_grand_entrance',
    spotSize: [2, 1, 1],
    pointPattern: buildPointPattern([
      // y = 0: back row (z=0) full, front row (z=1) empty
      [
        [1, 1, 1],
        [0, 0, 0]
      ],
      // y = 1: back row (z=0) full, front row (z=1) empty
      [
        [1, 1, 1],
        [0, 0, 0]
      ]
    ]),
    rotations: [0, 1, 2, 3],
    weight: 1.5,
    minSpacing: 5,
    levels: { min: 0, max: 0 },
    tags: ['ground', 'entrance', 'multiblock']
  }

  // 2. Loading dock (3×1×1 wall spots along a flat +Z ground facade)
  const loadingDock: MultiBlockDefinition = {
    id: 'mb_loading_dock',
    category: 'industrial',
    mesh: 'synthetic://mb_loading_dock',
    spotSize: [3, 1, 1],
    pointPattern: buildPointPattern([
      [
        [1, 1, 1, 1],
        [0, 0, 0, 0]
      ],
      [
        [1, 1, 1, 1],
        [0, 0, 0, 0]
      ]
    ]),
    rotations: [0, 1, 2, 3],
    weight: 0.9,
    minSpacing: 7,
    levels: { min: 0, max: 0 },
    tags: ['ground', 'industrial', 'multiblock']
  }

  // 3. Rooftop water tower (1×2×1 spots: flat roof slab below, empty air above)
  const waterTower: MultiBlockDefinition = {
    id: 'mb_water_tower',
    category: 'rooftop',
    mesh: 'synthetic://mb_water_tower',
    spotSize: [1, 2, 1],
    pointPattern: buildPointPattern([
      // y = 0: full roof deck corners
      [
        [1, 1],
        [1, 1]
      ],
      // y = 1: empty above roof
      [
        [0, 0],
        [0, 0]
      ],
      // y = 2: empty clearance above tank
      [
        [0, 0],
        [0, 0]
      ]
    ]),
    rotations: [0, 1, 2, 3],
    weight: 0.8,
    minSpacing: 6,
    levels: { min: 1 },
    tags: ['roof', 'multiblock']
  }

  // 4. Rooftop mechanical penthouse (2×1×2 flat roof spots)
  const roofPenthouse: MultiBlockDefinition = {
    id: 'mb_roof_penthouse',
    category: 'rooftop',
    mesh: 'synthetic://mb_roof_penthouse',
    spotSize: [2, 1, 2],
    pointPattern: buildPointPattern([
      // y = 0: 3×3 full roof deck points
      [
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1]
      ],
      // y = 1: 3×3 empty points above roof
      [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0]
      ]
    ]),
    rotations: [0, 1, 2, 3],
    weight: 0.7,
    minSpacing: 7,
    levels: { min: 1 },
    tags: ['roof', 'mechanical', 'multiblock']
  }

  return {
    name: 'synthetic-architectural-configset',
    version: 1,
    cellSize,
    configurations,
    multiBlocks: [grandEntrance, loadingDock, waterTower, roofPenthouse]
  }
}
