/**
 * Binding 3D WFC Tileset Contract: axes, face directions, quarter-turn Y rotations,
 * horizontal symmetric/flipped socket matching, vertical rotation-indexed socket matching,
 * manifest schema and validation.
 *
 * Zero three.js imports.
 */
import type { AssetCatalog, PrimitiveAsset, Vec3 } from './base.ts'

/** The six faces of a 3D cell in three.js / glTF coordinates (+Y up). */
export type Face = 'px' | 'nx' | 'pz' | 'nz' | 'py' | 'ny'

/** The four horizontal faces around the +Y axis. */
export type HorizontalFace = 'px' | 'nx' | 'pz' | 'nz'

/** The two vertical faces along the +Y axis. */
export type VerticalFace = 'py' | 'ny'

/** Counter-clockwise quarter-turns about +Y seen from above (`rotation.y = r * Math.PI / 2`). */
export type Rotation = 0 | 1 | 2 | 3

/** Canonical ordered list of all six cell faces. */
export const FACES: readonly Face[] = ['px', 'nx', 'pz', 'nz', 'py', 'ny']

/** Horizontal faces in CCW rotation order about +Y (`px → nz → nx → pz → px`). */
export const HORIZONTAL_CYCLE: readonly HorizontalFace[] = ['px', 'nz', 'nx', 'pz']

/** Canonical list of horizontal faces. */
export const HORIZONTAL_FACES: readonly HorizontalFace[] = ['px', 'nx', 'pz', 'nz']

/** Canonical list of vertical faces. */
export const VERTICAL_FACES: readonly VerticalFace[] = ['py', 'ny']

/** Opposite face for each of the six directions. */
export const OPPOSITE_FACE: Readonly<Record<Face, Face>> = {
  px: 'nx',
  nx: 'px',
  pz: 'nz',
  nz: 'pz',
  py: 'ny',
  ny: 'py'
}

/** Integer index `0..5` corresponding to {@link FACES}. */
export const FACE_INDEX: Readonly<Record<Face, number>> = {
  px: 0,
  nx: 1,
  pz: 2,
  nz: 3,
  py: 4,
  ny: 5
}

/** Grid step offsets `[dx, dy, dz]` for each face in {@link FACES} order. */
export const FACE_OFFSETS: readonly Vec3[] = [
  [1, 0, 0], // px
  [-1, 0, 0], // nx
  [0, 0, 1], // pz
  [0, 0, -1], // nz
  [0, 1, 0], // py
  [0, -1, 0] // ny
]

/** Opposite face index in {@link FACES} order (`0↔1, 2↔3, 4↔5`). */
export const OPPOSITE_FACE_INDEX: readonly number[] = [1, 0, 3, 2, 5, 4]

/** Socket label representing empty space (air). */
export const EMPTY_SOCKET = '-1'

/** Reserved semantic tile tags defined by the tileset contract. */
export const RESERVED_TAGS = {
  /** The empty tile (`mesh: null`, all sockets `"-1"`). */
  air: 'air',
  /** Ground-level tile (restricted to `y = 0` by default). */
  ground: 'ground',
  /** Roof tile. */
  roof: 'roof'
} as const

/** Socket labels on all six faces of a tile. */
export type TileSockets = Readonly<Record<Face, string>>

/** Optional inclusive y-level range restriction for a tile. */
export interface LevelBounds {
  /** Minimum allowed y-level (inclusive, 0-indexed from bottom). */
  readonly min?: number
  /** Maximum allowed y-level (inclusive). */
  readonly max?: number
}

/**
 * One tile entry in `tileset.json`, conforming to the shared tileset contract
 * and extending {@link PrimitiveAsset} for shared asset loading and instancing.
 */
export interface TileDefinition extends PrimitiveAsset {
  /** Allowed quarter-turn rotations about +Y (`[0]` means fixed; defaults to `[0]`). */
  readonly rotations?: readonly Rotation[]
  /** Socket identifiers on all six cell faces. */
  readonly sockets: TileSockets
  /** Optional y-level restriction (`min` and/or `max`, inclusive). */
  readonly levels?: LevelBounds
}

/** Root manifest schema of `tileset.json`. */
export interface TilesetManifest {
  /** Tileset identifier. */
  readonly name: string
  /** Manifest schema version (currently `1`). */
  readonly version: number
  /** Cell dimensions `[sx, sy, sz]` in metres (e.g. `[3.0, 3.2, 3.0]`). */
  readonly cellSize: Vec3
  /** Base tile definitions before rotation expansion. */
  readonly tiles: readonly TileDefinition[]
}

/** Parsed representation of a vertical socket string (`"-1"`, `"v<name>_i"`, or `"v<name>_<0..3>"`). */
export type ParsedVerticalSocket =
  | {
      /** Discriminant indicating an empty `"-1"` vertical socket. */
      readonly kind: 'empty'
    }
  | {
      /** Discriminant indicating a rotation-invariant `"v<name>_i"` vertical socket. */
      readonly kind: 'invariant'
      /** Socket base name between `"v"` and `"_i"`. */
      readonly name: string
    }
  | {
      /** Discriminant indicating an oriented `"v<name>_<0..3>"` vertical socket. */
      readonly kind: 'oriented'
      /** Socket base name between `"v"` and `"_<r>"`. */
      readonly name: string
      /** Quarter-turn orientation index `0..3`. */
      readonly rotation: Rotation
    }

const VERTICAL_SOCKET_RE = /^v(.+)_(i|[0-3])$/

/** Return `true` when `face` is one of `px`, `nx`, `pz`, `nz`. */
export function isHorizontalFace(face: Face): face is HorizontalFace {
  return face === 'px' || face === 'nx' || face === 'pz' || face === 'nz'
}

/**
 * Parse a vertical (`py` / `ny`) socket label according to the contract:
 * `"-1"` for empty, `"v<name>_i"` for rotation-invariant, or `"v<name>_<0..3>"` for oriented.
 * Returns `null` if the string does not match the contract format.
 */
export function parseVerticalSocket(socket: string): ParsedVerticalSocket | null {
  if (socket === EMPTY_SOCKET) return { kind: 'empty' }
  const match = VERTICAL_SOCKET_RE.exec(socket)
  if (!match) return null
  const name = match[1]
  const suffix = match[2]
  if (suffix === 'i') return { kind: 'invariant', name }
  return { kind: 'oriented', name, rotation: Number(suffix) as Rotation }
}

/**
 * Return the face that `sourceFace` moves to after `rotation` CCW quarter-turns about +Y
 * (`px → nz → nx → pz → px`). Vertical faces are unchanged.
 */
export function rotateDestinationFace(sourceFace: Face, rotation: Rotation): Face {
  if (!isHorizontalFace(sourceFace)) return sourceFace
  const idx = HORIZONTAL_CYCLE.indexOf(sourceFace)
  return HORIZONTAL_CYCLE[(idx + rotation) & 3]
}

/**
 * Return the source tile face whose socket lands on `destFace` after `rotation` CCW quarter-turns about +Y.
 * Vertical faces are unchanged.
 */
export function rotateSourceFace(destFace: Face, rotation: Rotation): Face {
  if (!isHorizontalFace(destFace)) return destFace
  const idx = HORIZONTAL_CYCLE.indexOf(destFace)
  return HORIZONTAL_CYCLE[(idx - rotation + 4) & 3]
}

/**
 * Rotate a vertical socket label by `rotation` quarter-turns CCW about +Y.
 * `"-1"` and invariant `"v<name>_i"` sockets are unchanged; oriented `"v<name>_<r>"` becomes `"v<name>_<(r+k)%4>"`.
 */
export function rotateVerticalSocket(socket: string, rotation: Rotation): string {
  const parsed = parseVerticalSocket(socket)
  if (parsed?.kind !== 'oriented') return socket
  const nextRot = ((parsed.rotation + rotation) & 3) as Rotation
  return `v${parsed.name}_${nextRot}`
}

/**
 * Compute all six sockets of a tile rotated by `rotation` CCW quarter-turns about +Y.
 * Horizontal faces cycle `px → nz → nx → pz → px`; vertical oriented sockets advance by `rotation (mod 4)`.
 */
export function rotateSockets(sockets: TileSockets, rotation: Rotation): TileSockets {
  if (rotation === 0) {
    return {
      px: sockets.px,
      nx: sockets.nx,
      pz: sockets.pz,
      nz: sockets.nz,
      py: sockets.py,
      ny: sockets.ny
    }
  }
  return {
    px: sockets[rotateSourceFace('px', rotation)],
    nx: sockets[rotateSourceFace('nx', rotation)],
    pz: sockets[rotateSourceFace('pz', rotation)],
    nz: sockets[rotateSourceFace('nz', rotation)],
    py: rotateVerticalSocket(sockets.py, rotation),
    ny: rotateVerticalSocket(sockets.ny, rotation)
  }
}

/**
 * Test whether two horizontal sockets (`px`/`nx`/`pz`/`nz`) on opposing faces match:
 * - `"-1"` matches only `"-1"`.
 * - A socket ending in `"s"` is symmetric and matches only itself (`"wall0s" ↔ "wall0s"`).
 * - Otherwise an asymmetric socket `"N"` matches its mirror `"Nf"` (`"wall1" ↔ "wall1f"`).
 */
export function horizontalSocketsMatch(a: string, b: string): boolean {
  if (a === EMPTY_SOCKET || b === EMPTY_SOCKET) {
    return a === EMPTY_SOCKET && b === EMPTY_SOCKET
  }
  const aSym = a.endsWith('s')
  const bSym = b.endsWith('s')
  if (aSym || bSym) {
    return aSym && bSym && a === b
  }
  return `${a}f` === b || `${b}f` === a
}

/**
 * Test whether two vertical sockets (`py` of lower tile vs `ny` of upper tile) match:
 * - `"-1"` matches only `"-1"`.
 * - Names must be equal and either both are invariant (`_i`) or both have the same rotation index (`0..3`).
 */
export function verticalSocketsMatch(a: string, b: string): boolean {
  if (a === EMPTY_SOCKET || b === EMPTY_SOCKET) {
    return a === EMPTY_SOCKET && b === EMPTY_SOCKET
  }
  const pa = parseVerticalSocket(a)
  const pb = parseVerticalSocket(b)
  if (!pa || !pb || pa.kind === 'empty' || pb.kind === 'empty') return false
  if (pa.name !== pb.name) return false
  if (pa.kind === 'invariant' || pb.kind === 'invariant') {
    return pa.kind === 'invariant' && pb.kind === 'invariant'
  }
  return pa.rotation === pb.rotation
}

/**
 * Test whether `socketA` on `face` of tile A matches `socketB` on the opposite face of tile B.
 */
export function socketsMatch(face: Face, socketA: string, socketB: string): boolean {
  return isHorizontalFace(face) ? horizontalSocketsMatch(socketA, socketB) : verticalSocketsMatch(socketA, socketB)
}

/** Convert a {@link TilesetManifest} into a generic {@link AssetCatalog} for the shared asset loader. */
export function tilesetToCatalog(manifest: TilesetManifest): AssetCatalog<TileDefinition> {
  return {
    name: manifest.name,
    version: manifest.version,
    assets: manifest.tiles.map((tile) => ({
      ...tile,
      kind: tile.kind ?? 'tile'
    }))
  }
}

/** Severity of a manifest validation issue. */
export type ValidationSeverity = 'error' | 'warning'

/** One diagnostic emitted by {@link validateTileset}. */
export interface ValidationIssue {
  /** Whether the issue breaks the contract (`'error'`) or flags a likely authoring mistake (`'warning'`). */
  readonly severity: ValidationSeverity
  /** Optional tile ID that triggered the issue. */
  readonly tileId?: string
  /** Optional face associated with the issue. */
  readonly face?: Face
  /** Human-readable description of the problem. */
  readonly message: string
}

/** Result returned by {@link validateTileset}. */
export interface TilesetValidationResult {
  /** `true` when there are zero `'error'` issues. */
  readonly valid: boolean
  /** All validation diagnostics (errors and warnings). */
  readonly issues: readonly ValidationIssue[]
  /** Convenience slice containing only `'error'` issues. */
  readonly errors: readonly ValidationIssue[]
  /** Convenience slice containing only `'warning'` issues. */
  readonly warnings: readonly ValidationIssue[]
}

/**
 * Validate a {@link TilesetManifest} against the binding tileset contract:
 * cell dimensions, unique IDs, required `air` tile, valid weights/rotations/levels,
 * valid vertical socket syntax, and adjacency reachability (every face has at least one match).
 */
export function validateTileset(manifest: TilesetManifest): TilesetValidationResult {
  const issues: ValidationIssue[] = []
  const error = (message: string, tileId?: string, face?: Face): void => {
    issues.push({ severity: 'error', message, tileId, face })
  }
  const warn = (message: string, tileId?: string, face?: Face): void => {
    issues.push({ severity: 'warning', message, tileId, face })
  }

  if (!manifest.name || typeof manifest.name !== 'string') {
    error('Manifest must have a non-empty string name.')
  }
  if (!Number.isInteger(manifest.version) || manifest.version < 1) {
    error(`Manifest version must be a positive integer (got ${String(manifest.version)}).`)
  }
  if (
    !Array.isArray(manifest.cellSize) ||
    manifest.cellSize.length !== 3 ||
    manifest.cellSize.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n <= 0)
  ) {
    error('Manifest cellSize must be three positive finite numbers [sx, sy, sz].')
  } else if (Math.abs(manifest.cellSize[0] - manifest.cellSize[2]) > 1e-6) {
    const hasRotated = manifest.tiles.some((t) => (t.rotations ?? [0]).some((r) => r !== 0))
    if (hasRotated) {
      error('Non-square horizontal cellSize cannot be used with rotated tiles.')
    } else {
      warn('Horizontal cellSize is not square (cellSize[0] !== cellSize[2]).')
    }
  }

  if (!Array.isArray(manifest.tiles) || manifest.tiles.length === 0) {
    error('Manifest must declare at least one tile.')
    return finalizeValidation(issues)
  }

  const seenIds = new Set<string>()
  let hasValidAirTile = false
  const expanded: { tileId: string; sockets: TileSockets }[] = []

  for (const tile of manifest.tiles) {
    if (!tile.id || typeof tile.id !== 'string') {
      error('Tile is missing a non-empty string id.')
      continue
    }
    if (seenIds.has(tile.id)) {
      error(`Duplicate tile id "${tile.id}".`, tile.id)
    }
    seenIds.add(tile.id)

    const weight = tile.weight ?? 1
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
      error(`Tile "${tile.id}" has invalid weight ${String(tile.weight)}; must be > 0.`, tile.id)
    }

    const rotations = tile.rotations ?? [0]
    if (!Array.isArray(rotations) || rotations.length === 0) {
      error(`Tile "${tile.id}" must allow at least one rotation.`, tile.id)
    }
    const uniqueRots: Rotation[] = []
    for (const r of rotations) {
      if (r !== 0 && r !== 1 && r !== 2 && r !== 3) {
        error(`Tile "${tile.id}" has invalid rotation ${String(r)}; expected 0, 1, 2, or 3.`, tile.id)
      } else if (!uniqueRots.includes(r)) {
        uniqueRots.push(r)
      }
    }

    if (tile.levels) {
      const { min, max } = tile.levels
      if (min !== undefined && (!Number.isInteger(min) || min < 0)) {
        error(`Tile "${tile.id}" levels.min must be a non-negative integer.`, tile.id)
      }
      if (max !== undefined && (!Number.isInteger(max) || max < 0)) {
        error(`Tile "${tile.id}" levels.max must be a non-negative integer.`, tile.id)
      }
      if (min !== undefined && max !== undefined && min > max) {
        error(`Tile "${tile.id}" levels.min (${min}) exceeds levels.max (${max}).`, tile.id)
      }
    }

    let socketsOk = true
    for (const face of FACES) {
      const s = tile.sockets?.[face]
      if (typeof s !== 'string' || s.length === 0) {
        error(`Tile "${tile.id}" is missing socket for face "${face}".`, tile.id, face)
        socketsOk = false
      } else if (!isHorizontalFace(face) && parseVerticalSocket(s) === null) {
        error(
          `Tile "${tile.id}" vertical socket "${s}" on face "${face}" does not match "-1", "v<name>_i", or "v<name>_<0..3>".`,
          tile.id,
          face
        )
        socketsOk = false
      }
    }

    const tags = tile.tags ?? []
    if (
      tile.mesh === null &&
      tags.includes(RESERVED_TAGS.air) &&
      socketsOk &&
      FACES.every((f) => tile.sockets[f] === EMPTY_SOCKET)
    ) {
      hasValidAirTile = true
    }

    if (socketsOk) {
      for (const r of uniqueRots) {
        expanded.push({ tileId: tile.id, sockets: rotateSockets(tile.sockets, r) })
      }
    }
  }

  if (!hasValidAirTile) {
    error('Manifest must include an empty air tile (mesh: null, all sockets "-1", tags including "air").')
  }

  // Check socket matchability across expanded prototypes so no tile face is dead/unplaceable.
  for (const tile of manifest.tiles) {
    const firstProto = expanded.find((e) => e.tileId === tile.id)
    if (!firstProto) continue
    for (const face of FACES) {
      const opp = OPPOSITE_FACE[face]
      const mySocket = firstProto.sockets[face]
      const hasMatch = expanded.some((other) => socketsMatch(face, mySocket, other.sockets[opp]))
      if (!hasMatch) {
        error(
          `Tile "${tile.id}" socket "${mySocket}" on face "${face}" has no compatible neighbor on face "${opp}".`,
          tile.id,
          face
        )
      }
    }
  }

  return finalizeValidation(issues)
}

function finalizeValidation(issues: ValidationIssue[]): TilesetValidationResult {
  const errors = issues.filter((i) => i.severity === 'error')
  const warnings = issues.filter((i) => i.severity === 'warning')
  return { valid: errors.length === 0, issues, errors, warnings }
}
