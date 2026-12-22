/**
 * High-performance 3D tile-based Wave Function Collapse (WFC) solver.
 *
 * Uses contiguous typed-array bitsets, bidirectional bitset AC-3 propagation,
 * a lazy binary min-heap for minimum Shannon entropy selection, and compact
 * undo-trail chronological backtracking with bounded seeded restarts.
 *
 * Zero three.js imports.
 */
import { compileTileset, type CompiledTileset } from './adjacency.ts'
import {
  BaseSynthesisGenerator,
  type BaseSynthesisOptions,
  type SynthesisConstraint,
  type SynthesisPlacement,
  type SynthesisResult,
  type SynthesisStatus,
  type Vec3
} from './base.ts'
import {
  EMPTY_SOCKET,
  FACES,
  FACE_INDEX,
  OPPOSITE_FACE_INDEX,
  RESERVED_TAGS,
  socketsMatch,
  type Face,
  type Rotation,
  type TilesetManifest
} from './contract.ts'
import type { SeededRng } from './rng.ts'
import {
  analyzeSocketTileset,
  applySocketFacadeCoherenceConstraints,
  getCoherentCompatBits,
  resolveSocketFacadeCoherence,
  type SocketFacadeCoherenceOptions
} from './socket-coherence.ts'

/** Contradiction recovery strategy used by {@link WaveFunctionCollapseSolver}. */
export type RecoveryMode = 'hybrid' | 'backtrack' | 'restart'

/** Optional boundary socket per outer grid face (`null` / `undefined` = unconstrained open edge). */
export type BoundarySockets = Partial<Record<Face, string | null>>

/** Pin a single cell to a tile (and optionally an exact quarter-turn rotation). */
export interface FixedCellConstraint {
  /** Cell x coordinate (`0 .. size[0] - 1`). */
  readonly x: number
  /** Cell y coordinate (`0 .. size[1] - 1`). */
  readonly y: number
  /** Cell z coordinate (`0 .. size[2] - 1`). */
  readonly z: number
  /** Tile identifier from the manifest. */
  readonly tileId: string
  /** Optional exact quarter-turn rotation; omit to allow any of the tile's rotations. */
  readonly rotation?: Rotation
}

/** Tag-based restriction applied across a y-level band `[minY, maxY]`. */
export interface LevelTagRule {
  /** Minimum y-level (inclusive, defaults to `0`). */
  readonly minY?: number
  /** Maximum y-level (inclusive, defaults to `size[1] - 1`). */
  readonly maxY?: number
  /** Every listed tag must be present on allowed prototypes. */
  readonly requireTags?: readonly string[]
  /** At least one listed tag must be present on allowed prototypes. */
  readonly requireAnyTag?: readonly string[]
  /** Any prototype carrying any listed tag is forbidden. */
  readonly forbidTags?: readonly string[]
}

/** Tag-based restriction applied to an axis-aligned cell box `[min, max]` (inclusive). */
export interface RegionTagRule {
  /** Minimum cell coordinates `[x, y, z]` (inclusive). */
  readonly min: Vec3
  /** Maximum cell coordinates `[x, y, z]` (inclusive). */
  readonly max: Vec3
  /** Every listed tag must be present on allowed prototypes. */
  readonly requireTags?: readonly string[]
  /** At least one listed tag must be present on allowed prototypes. */
  readonly requireAnyTag?: readonly string[]
  /** Any prototype carrying any listed tag is forbidden. */
  readonly forbidTags?: readonly string[]
}

/**
 * Plain-JSON 2D footprint / height-field mask over `(x, z)`.
 * Each entry in `cells` (length `width * depth`, index `x + z * width`) is either:
 * - `false` or `<= 0`: outside the footprint (forced to air),
 * - `true`: inside the footprint up to full grid height, or
 * - positive integer `h`: inside the footprint up to height `h` cells (`y >= h` forced to air).
 */
export interface FootprintGrid {
  /** Grid extent along X (`size[0]`). */
  readonly width: number
  /** Grid extent along Z (`size[2]`). */
  readonly depth: number
  /** Flat row-major `(x + z * width)` mask values. */
  readonly cells: readonly (boolean | number)[]
}

/** Programmatic 2D footprint / height-field mask queried per `(x, z)` column. */
export type FootprintFunction = (x: number, z: number) => boolean | number

/** Footprint or height-field mask constraining which cells belong to the solid lot outline. */
export type FootprintMask = FootprintGrid | FootprintFunction

/** Options for {@link WaveFunctionCollapseSolver}. Plain JSON except optional function masks / custom constraints. */
export interface WFCSolverOptions extends BaseSynthesisOptions {
  /** Grid dimensions `[nx, ny, nz]` in cells. */
  size: Vec3
  /** Contradiction recovery strategy (`'hybrid'`, `'backtrack'`, or `'restart'`). */
  recovery: RecoveryMode
  /** Maximum chronological backtrack steps per attempt. */
  maxBacktracks: number
  /** Per-axis periodic wrapping `[wrapX, wrapY, wrapZ]`. */
  periodic: readonly [boolean, boolean, boolean]
  /** Optional sockets pinned outside the six outer grid faces. */
  boundary: BoundarySockets
  /** When `true` (default), tiles carrying the reserved `"ground"` tag are restricted to `y = 0` and `"upper"`/`"roof"` tiles are kept off `y = 0` when ground tiles exist. */
  enforceGroundTag: boolean
  /** When `true` (default), forbids non-air tiles with empty bottom sockets (`ny === "-1"`) at `y >= 1` so buildings never have floating pieces. */
  preventFloating: boolean
  /** When `true` (default) and the tileset defines `"roof"`-tagged tiles, forbids non-roof tiles with open top sockets (`py === "-1"`) so every roof closes cleanly. */
  enforceClosedRoofs: boolean
  /** Architectural facade coherence constraints (single wall material per building, per-floor window style, vertical column stacking, no blank windowless bands; default `true`). */
  facadeCoherence: boolean | SocketFacadeCoherenceOptions
  /** When `true`, forbids `"air"` at `y = 0` inside the active footprint so generation does not collapse to empty air. */
  requireSolidGround: boolean
  /** Explicit fixed-cell pins. */
  fixedCells: readonly FixedCellConstraint[]
  /** Additional y-level tag rules. */
  levelRules: readonly LevelTagRule[]
  /** Additional 3D box tag rules. */
  regionRules: readonly RegionTagRule[]
  /** Optional 2D footprint or height-field mask. */
  footprint?: FootprintMask
  /** World-space origin `[x, y, z]` in metres. */
  origin: Vec3
  /** When `true` (default), centers the XZ grid around `origin[0], origin[2]` while placing `y = 0` at `origin[1]`. */
  centerFootprint: boolean
  /** Include empty `"air"` cells in {@link SynthesisResult.placements} (default `false`). */
  includeAirPlacements: boolean
  /** Optional user-supplied pluggable constraints conforming to {@link SynthesisConstraint}. */
  customConstraints?: readonly SynthesisConstraint<WFCConstraintContext>[]
}

/** Default plain-JSON options for {@link WaveFunctionCollapseSolver}. */
export const DEFAULT_WFC_OPTIONS: WFCSolverOptions = {
  seed: 1,
  size: [8, 5, 8],
  recovery: 'hybrid',
  maxBacktracks: 256,
  maxRestarts: 16,
  maxSteps: 0,
  periodic: [false, false, false],
  boundary: {
    px: EMPTY_SOCKET,
    nx: EMPTY_SOCKET,
    pz: EMPTY_SOCKET,
    nz: EMPTY_SOCKET,
    py: EMPTY_SOCKET
  },
  enforceGroundTag: true,
  preventFloating: true,
  enforceClosedRoofs: true,
  facadeCoherence: true,
  requireSolidGround: true,
  fixedCells: [],
  levelRules: [],
  regionRules: [],
  origin: [0, 0, 0],
  centerFootprint: true,
  includeAirPlacements: false
}

/** Single collapsed cell entry in {@link WFCGridResult.cells}. */
export interface WFCCellResult {
  /** Selected tile identifier from the manifest. */
  readonly tileId: string
  /** Quarter-turn CCW rotation about +Y (`0 | 1 | 2 | 3`). */
  readonly rotation: Rotation
}

/** Plain-array 3D grid result returned as {@link SynthesisResult.payload}. */
export interface WFCGridResult {
  /** Grid dimensions `[nx, ny, nz]`. */
  readonly size: Vec3
  /** Cell dimensions `[sx, sy, sz]` in metres copied from the manifest. */
  readonly cellSize: Vec3
  /** Flat array of length `nx * ny * nz`, indexed by `index(x, y, z) = x + nx * (z + nz * y)`. */
  readonly cells: readonly WFCCellResult[]
  /** Compute flat array index for cell `(x, y, z)`. */
  index(x: number, y: number, z: number): number
  /** Return the cell at `(x, y, z)`, or `undefined` if out of bounds or unsolved. */
  get(x: number, y: number, z: number): WFCCellResult | undefined
}

/**
 * Constraint application context passed to custom {@link SynthesisConstraint} implementations.
 * Provides safe bitset domain restriction primitives without exposing internal solver buffers.
 */
export interface WFCConstraintContext {
  /** Grid dimensions `[nx, ny, nz]`. */
  readonly size: Vec3
  /** Compiled tileset used by this solve. */
  readonly compiled: CompiledTileset
  /** Restrict cell `(x, y, z)` to prototypes present in `mask` (`Uint32Array(wordCount)`). Returns `false` on empty domain. */
  restrictCellMask(x: number, y: number, z: number, mask: Uint32Array): boolean
  /** Pin cell `(x, y, z)` to `tileId` (and optional exact `rotation`). Returns `false` if impossible. */
  pinCell(x: number, y: number, z: number, tileId: string, rotation?: Rotation): boolean
  /** Restrict cell `(x, y, z)` to prototypes carrying `tag`. Returns `false` on empty domain. */
  requireTagAt(x: number, y: number, z: number, tag: string): boolean
  /** Forbid prototypes carrying `tag` at cell `(x, y, z)`. Returns `false` on empty domain. */
  forbidTagAt(x: number, y: number, z: number, tag: string): boolean
}

/** Helper returning a standard air (`"-1"`) boundary on the four sides and top (and optionally bottom). */
export function airBoundary(includeBottom = false): BoundarySockets {
  return includeBottom
    ? {
        px: EMPTY_SOCKET,
        nx: EMPTY_SOCKET,
        pz: EMPTY_SOCKET,
        nz: EMPTY_SOCKET,
        py: EMPTY_SOCKET,
        ny: EMPTY_SOCKET
      }
    : {
        px: EMPTY_SOCKET,
        nx: EMPTY_SOCKET,
        pz: EMPTY_SOCKET,
        nz: EMPTY_SOCKET,
        py: EMPTY_SOCKET
      }
}

/** Convert a {@link WFCGridResult} into generator-agnostic {@link SynthesisPlacement} records. */
export function gridResultToPlacements(
  grid: WFCGridResult,
  compiled: CompiledTileset,
  options?: { readonly origin?: Vec3; readonly centerFootprint?: boolean; readonly includeAir?: boolean }
): SynthesisPlacement[] {
  const [nx, ny, nz] = grid.size
  const [sx, sy, sz] = grid.cellSize
  const origin = options?.origin ?? [0, 0, 0]
  const center = options?.centerFootprint ?? true
  const includeAir = options?.includeAir ?? false
  const offsetX = origin[0] - (center ? ((nx - 1) * sx) / 2 : 0)
  const offsetY = origin[1]
  const offsetZ = origin[2] - (center ? ((nz - 1) * sz) / 2 : 0)
  const placements: SynthesisPlacement[] = []

  const tileById = new Map(compiled.manifest.tiles.map((t) => [t.id, t]))

  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const cell = grid.cells[x + nx * (z + nz * y)]
        if (!cell) continue
        const tile = tileById.get(cell.tileId)
        const tags = tile?.tags ?? []
        if (!includeAir && (tile?.mesh === null || tags.includes(RESERVED_TAGS.air))) continue
        placements.push({
          assetId: cell.tileId,
          position: [offsetX + x * sx, offsetY + y * sy, offsetZ + z * sz],
          rotation: [0, (cell.rotation * Math.PI) / 2, 0],
          scale: [1, 1, 1],
          tags,
          meta: { x, y, z, quarterTurns: cell.rotation }
        })
      }
    }
  }
  return placements
}

/**
 * Verify that every adjacent pair of cells (and every constrained boundary face) in a solved
 * {@link WFCGridResult} satisfies the tileset contract socket-matching rules.
 * Returns an array of violation descriptions (empty when valid).
 */
export function verifyGridAdjacency(
  compiled: CompiledTileset,
  grid: WFCGridResult,
  boundary?: BoundarySockets,
  periodic: readonly [boolean, boolean, boolean] = [false, false, false]
): string[] {
  const [nx, ny, nz] = grid.size
  const errors: string[] = []
  const protoOf = (x: number, y: number, z: number) => {
    const cell = grid.get(x, y, z)
    if (!cell) return null
    const idx = compiled.protoIndex(cell.tileId, cell.rotation)
    return idx >= 0 ? compiled.prototypes[idx] : null
  }

  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const p = protoOf(x, y, z)
        if (!p) {
          errors.push(`Missing or unknown prototype at (${x}, ${y}, ${z}).`)
          continue
        }
        // Check +X, +Y, +Z interior neighbors (covers all interior edges once).
        const checks: readonly [Face, number, number, number, boolean][] = [
          ['px', x + 1 < nx ? x + 1 : periodic[0] ? 0 : -1, y, z, x + 1 < nx || periodic[0]],
          ['pz', x, y, z + 1 < nz ? z + 1 : periodic[2] ? 0 : -1, z + 1 < nz || periodic[2]],
          ['py', x, y + 1 < ny ? y + 1 : periodic[1] ? 0 : -1, z, y + 1 < ny || periodic[1]]
        ]
        for (const [face, ox, oy, oz, hasNeighbor] of checks) {
          if (!hasNeighbor) continue
          const q = protoOf(ox, oy, oz)
          if (!q) continue
          const opp = FACES[OPPOSITE_FACE_INDEX[FACE_INDEX[face]]]
          if (!socketsMatch(face, p.sockets[face], q.sockets[opp])) {
            errors.push(
              `Adjacency mismatch between (${x},${y},${z})[${p.tileId}@r${p.rotation}.${face}=${p.sockets[face]}] and (${ox},${oy},${oz})[${q.tileId}@r${q.rotation}.${opp}=${q.sockets[opp]}].`
            )
          }
        }
        // Check outer boundaries when non-periodic.
        if (boundary) {
          const bChecks: readonly [Face, boolean][] = [
            ['px', !periodic[0] && x === nx - 1],
            ['nx', !periodic[0] && x === 0],
            ['pz', !periodic[2] && z === nz - 1],
            ['nz', !periodic[2] && z === 0],
            ['py', !periodic[1] && y === ny - 1],
            ['ny', !periodic[1] && y === 0]
          ]
          for (const [face, onEdge] of bChecks) {
            if (!onEdge) continue
            const bSock = boundary[face]
            if (bSock == null) continue
            if (!socketsMatch(face, p.sockets[face], bSock)) {
              errors.push(
                `Boundary mismatch at (${x},${y},${z}) face ${face}: tile socket "${p.sockets[face]}" does not match boundary "${bSock}".`
              )
            }
          }
        }
      }
    }
  }
  return errors
}

/** Plausibility audit report returned by {@link verifyGridPlausibility}. */
export interface GridPlausibilityReport {
  readonly plausible: boolean
  readonly floatingCells: readonly Vec3[]
  readonly groundViolations: readonly string[]
  readonly openRoofCells: readonly Vec3[]
  readonly hasGroundFloor: boolean
}

/**
 * Audit a solved {@link WFCGridResult} for architectural plausibility:
 * - no floating pieces (every non-air cell at `y > 0` rests on non-air and connects to `y = 0`),
 * - ground floor sits on `y = 0` (no `ground` tiles above `y = 0`; no `roof`/`upper` tiles at `y = 0` when `ground` tiles exist),
 * - roofs closed (every non-air cell exposed to air/top above is tagged `roof` when the tileset defines `roof` tiles).
 */
export function verifyGridPlausibility(compiled: CompiledTileset, grid: WFCGridResult): GridPlausibilityReport {
  const [nx, ny, nz] = grid.size
  const tileMap = new Map(compiled.manifest.tiles.map((t) => [t.id, t]))
  const hasGroundTiles = compiled.manifest.tiles.some((t) => t.tags?.includes(RESERVED_TAGS.ground))
  const hasRoofTiles = compiled.manifest.tiles.some((t) => t.tags?.includes(RESERVED_TAGS.roof))

  const isAirAt = (x: number, y: number, z: number): boolean => {
    const c = grid.get(x, y, z)
    if (!c) return true
    const t = tileMap.get(c.tileId)
    return !t || t.mesh === null || Boolean(t.tags?.includes(RESERVED_TAGS.air))
  }

  // BFS 6-connectivity from solid cells at y = 0 to detect disconnected floating islands.
  const total = nx * ny * nz
  const grounded = new Uint8Array(total)
  const queue = new Int32Array(total)
  let qHead = 0
  let qTail = 0
  let hasGroundFloor = false

  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      if (!isAirAt(x, 0, z)) {
        hasGroundFloor = true
        const idx = x + nx * z
        grounded[idx] = 1
        queue[qTail++] = idx
      }
    }
  }

  const layerStride = nx * nz
  while (qHead < qTail) {
    const cur = queue[qHead++]
    const y = (cur / layerStride) | 0
    const rem = cur - y * layerStride
    const z = (rem / nx) | 0
    const x = rem - z * nx
    const nbrs: readonly [number, number, number][] = [
      [x + 1, y, z],
      [x - 1, y, z],
      [x, y, z + 1],
      [x, y, z - 1],
      [x, y + 1, z],
      [x, y - 1, z]
    ]
    for (let i = 0; i < nbrs.length; i++) {
      const [ox, oy, oz] = nbrs[i]
      if (ox < 0 || ox >= nx || oy < 0 || oy >= ny || oz < 0 || oz >= nz) continue
      const nIdx = ox + nx * (oz + nz * oy)
      if (grounded[nIdx] || isAirAt(ox, oy, oz)) continue
      grounded[nIdx] = 1
      queue[qTail++] = nIdx
    }
  }

  const floatingCells: Vec3[] = []
  const groundViolations: string[] = []
  const openRoofCells: Vec3[] = []

  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        if (isAirAt(x, y, z)) continue
        const c = grid.get(x, y, z)!
        const t = tileMap.get(c.tileId)!
        const tags = t.tags ?? []
        const idx = x + nx * (z + nz * y)

        if (y > 0 && (isAirAt(x, y - 1, z) || !grounded[idx])) {
          floatingCells.push([x, y, z])
        }
        if (hasGroundTiles) {
          if (y > 0 && tags.includes(RESERVED_TAGS.ground)) {
            groundViolations.push(`ground tile "${t.id}" placed at y=${y} (${x},${y},${z})`)
          }
          if (y === 0 && ny >= 2 && (tags.includes(RESERVED_TAGS.roof) || tags.includes('upper'))) {
            groundViolations.push(`upper/roof tile "${t.id}" placed on ground at (${x},0,${z})`)
          }
        }
        if (hasRoofTiles) {
          const exposedTop = y === ny - 1 || isAirAt(x, y + 1, z)
          if (exposedTop && !tags.includes(RESERVED_TAGS.roof)) {
            openRoofCells.push([x, y, z])
          }
        }
      }
    }
  }

  return {
    plausible:
      hasGroundFloor && floatingCells.length === 0 && groundViolations.length === 0 && openRoofCells.length === 0,
    floatingCells,
    groundViolations,
    openRoofCells,
    hasGroundFloor
  }
}

function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555)
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

function computeEntropy(sumW: number, sumWLogW: number): number {
  if (sumW <= 0) return 0
  const h = Math.log(sumW) - sumWLogW / sumW
  return h > 0 ? h : 0
}

function makeEmptyGrid(size: Vec3, cellSize: Vec3): WFCGridResult {
  const [nx, ny, nz] = size
  const cells: WFCCellResult[] = []
  return {
    size,
    cellSize,
    cells,
    index(x: number, y: number, z: number): number {
      return x + nx * (z + nz * y)
    },
    get(x: number, y: number, z: number): WFCCellResult | undefined {
      if (x < 0 || x >= nx || y < 0 || y >= ny || z < 0 || z >= nz) return undefined
      return cells[x + nx * (z + nz * y)]
    }
  }
}

/**
 * Tile-based 3D Wave Function Collapse solver built on {@link BaseSynthesisGenerator}.
 *
 * Accepts either a raw {@link TilesetManifest} or a precompiled {@link CompiledTileset}.
 */
export class WaveFunctionCollapseSolver extends BaseSynthesisGenerator<WFCSolverOptions, WFCGridResult> {
  /** Compiled tileset with expanded rotations and bitset adjacency tables. */
  readonly compiled: CompiledTileset

  /** Construct a WFC solver from a manifest or precompiled tileset and optional initial options. */
  constructor(tileset: TilesetManifest | CompiledTileset, options?: Partial<WFCSolverOptions>) {
    super(DEFAULT_WFC_OPTIONS, options)
    this.compiled = 'compatBits' in tileset ? tileset : compileTileset(tileset)
  }

  /** Execute WFC synthesis for the effective options. */
  protected execute(options: WFCSolverOptions): SynthesisResult<WFCGridResult> {
    const startMs = this.nowMs()
    const compiled = this.compiled
    const nx = Math.max(1, Math.floor(options.size[0]))
    const ny = Math.max(1, Math.floor(options.size[1]))
    const nz = Math.max(1, Math.floor(options.size[2]))
    const size: Vec3 = [nx, ny, nz]
    const numCells = nx * ny * nz
    const W = compiled.wordCount
    const P = compiled.protoCount
    const coherence = resolveSocketFacadeCoherence(options.facadeCoherence)
    const analysis = coherence.enabled ? analyzeSocketTileset(compiled) : null
    const useCoherence = Boolean(analysis && analysis.isBuildingTileset && coherence.enabled)
    const compatBits = useCoherence ? getCoherentCompatBits(compiled, analysis!, coherence) : compiled.compatBits
    const weights = useCoherence && coherence.rebalanceWeights ? analysis!.rebalancedWeights : compiled.weights
    const weightLogWeights =
      useCoherence && coherence.rebalanceWeights ? analysis!.rebalancedWeightLogWeights : compiled.weightLogWeights

    if (P === 0) {
      return {
        status: 'contradiction',
        seed: options.seed,
        stats: { elapsedMs: this.nowMs() - startMs, steps: 0, backtracks: 0, restarts: 0, seed: options.seed },
        placements: [],
        payload: makeEmptyGrid(size, compiled.manifest.cellSize)
      }
    }

    // Precompute neighbor indices for all 6 faces per cell (-1 when out of bounds and non-periodic).
    const neighbors = new Int32Array(numCells * 6)
    const [wrapX, wrapY, wrapZ] = options.periodic
    const layerStride = nx * nz
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const c = x + nx * (z + nz * y)
          const b = c * 6
          neighbors[b + 0] = x + 1 < nx ? c + 1 : wrapX ? c - (nx - 1) : -1
          neighbors[b + 1] = x > 0 ? c - 1 : wrapX ? c + (nx - 1) : -1
          neighbors[b + 2] = z + 1 < nz ? c + nx : wrapZ ? c - nx * (nz - 1) : -1
          neighbors[b + 3] = z > 0 ? c - nx : wrapZ ? c + nx * (nz - 1) : -1
          neighbors[b + 4] = y + 1 < ny ? c + layerStride : wrapY ? c - layerStride * (ny - 1) : -1
          neighbors[b + 5] = y > 0 ? c - layerStride : wrapY ? c + layerStride * (ny - 1) : -1
        }
      }
    }

    // Allocate reusable solver working buffers.
    const domains = new Uint32Array(numCells * W)
    const counts = new Uint16Array(numCells)
    const sumW = new Float64Array(numCells)
    const sumWLogW = new Float64Array(numCells)
    const cellKeys = new Float64Array(numCells)
    const cellJitter = new Float64Array(numCells)

    // BFS propagation queue (ring buffer of size numCells; inQueue bounds occupancy to <= numCells).
    const queue = new Int32Array(numCells)
    const inQueue = new Uint8Array(numCells)
    let qHead = 0
    let qTail = 0
    let qCount = 0
    const remScratch = new Uint32Array(W)

    // Undo trail for chronological backtracking (grows automatically if needed).
    let trailCap = Math.max(256, numCells * W * 2)
    let trailWordIdx = new Int32Array(trailCap)
    let trailOldWord = new Uint32Array(trailCap)
    let trailLen = 0
    let recordTrail = false

    const pushTrail = (wordIdx: number, oldWord: number): void => {
      if (trailLen >= trailCap) {
        const nextCap = trailCap * 2
        const nextIdx = new Int32Array(nextCap)
        const nextOld = new Uint32Array(nextCap)
        nextIdx.set(trailWordIdx)
        nextOld.set(trailOldWord)
        trailWordIdx = nextIdx
        trailOldWord = nextOld
        trailCap = nextCap
      }
      trailWordIdx[trailLen] = wordIdx
      trailOldWord[trailLen] = oldWord
      trailLen++
    }

    // Lazy binary min-heap keyed by (entropy + jitter, cellIdx).
    let heapCap = Math.max(256, numCells * 4)
    let heapKeys = new Float64Array(heapCap)
    let heapCells = new Int32Array(heapCap)
    let heapSize = 0

    const heapPush = (key: number, cell: number): void => {
      if (heapSize >= heapCap) {
        const nextCap = heapCap * 2
        const nextKeys = new Float64Array(nextCap)
        const nextCells = new Int32Array(nextCap)
        nextKeys.set(heapKeys)
        nextCells.set(heapCells)
        heapKeys = nextKeys
        heapCells = nextCells
        heapCap = nextCap
      }
      let i = heapSize++
      while (i > 0) {
        const parent = (i - 1) >>> 1
        const pk = heapKeys[parent]
        const pc = heapCells[parent]
        if (pk < key || (pk === key && pc < cell)) break
        heapKeys[i] = pk
        heapCells[i] = pc
        i = parent
      }
      heapKeys[i] = key
      heapCells[i] = cell
    }

    const heapPopCell = (): number => {
      while (heapSize > 0) {
        const topKey = heapKeys[0]
        const topCell = heapCells[0]
        heapSize--
        if (heapSize > 0) {
          const lastKey = heapKeys[heapSize]
          const lastCell = heapCells[heapSize]
          let i = 0
          const half = heapSize >>> 1
          while (i < half) {
            let child = (i << 1) + 1
            const right = child + 1
            if (
              right < heapSize &&
              (heapKeys[right] < heapKeys[child] ||
                (heapKeys[right] === heapKeys[child] && heapCells[right] < heapCells[child]))
            ) {
              child = right
            }
            if (lastKey < heapKeys[child] || (lastKey === heapKeys[child] && lastCell < heapCells[child])) {
              break
            }
            heapKeys[i] = heapKeys[child]
            heapCells[i] = heapCells[child]
            i = child
          }
          heapKeys[i] = lastKey
          heapCells[i] = lastCell
        }
        if (counts[topCell] > 1 && topKey === cellKeys[topCell]) {
          return topCell
        }
      }
      return -1
    }

    const rebuildHeap = (): void => {
      heapSize = 0
      for (let c = 0; c < numCells; c++) {
        if (counts[c] > 1) {
          const k = computeEntropy(sumW[c], sumWLogW[c]) + cellJitter[c]
          cellKeys[c] = k
          heapPush(k, c)
        } else {
          cellKeys[c] = Number.POSITIVE_INFINITY
        }
      }
    }

    const enqueue = (cell: number): void => {
      if (inQueue[cell]) return
      inQueue[cell] = 1
      queue[qTail] = cell
      qTail++
      if (qTail === numCells) qTail = 0
      qCount++
    }

    const clearQueue = (): void => {
      while (qCount > 0) {
        inQueue[queue[qHead]] = 0
        qHead++
        if (qHead === numCells) qHead = 0
        qCount--
      }
    }

    // Apply removal mask `removeBits` to cell `c` (caller guarantees at least one bit removed).
    const applyRemoval = (cell: number, removeMask: Uint32Array, pushToHeap: boolean): boolean => {
      const off = cell * W
      let changed = false
      let cCount = counts[cell]
      let cSumW = sumW[cell]
      let cSumWLogW = sumWLogW[cell]

      for (let w = 0; w < W; w++) {
        const oldWord = domains[off + w]
        const rem = oldWord & removeMask[w]
        if (rem === 0) continue
        changed = true
        if (recordTrail) pushTrail(off + w, oldWord)
        domains[off + w] = oldWord ^ rem
        let v = rem
        const base = w << 5
        while (v !== 0) {
          const lsb = v & -v
          const bit = 31 - Math.clz32(lsb)
          v ^= lsb
          const p = base + bit
          cCount--
          cSumW -= weights[p]
          cSumWLogW -= weightLogWeights[p]
        }
      }

      if (!changed) return true
      counts[cell] = cCount
      sumW[cell] = cSumW
      sumWLogW[cell] = cSumWLogW
      if (cCount === 0) return false
      if (pushToHeap) {
        if (cCount === 1) {
          cellKeys[cell] = Number.POSITIVE_INFINITY
        } else {
          const k = computeEntropy(cSumW, cSumWLogW) + cellJitter[cell]
          cellKeys[cell] = k
          heapPush(k, cell)
        }
      }
      enqueue(cell)
      return true
    }

    // Restrict cell `c` to `allowedMask` (`domains[c] &= allowedMask`).
    const restrictCell = (cell: number, allowedMask: Uint32Array, pushToHeap: boolean): boolean => {
      const off = cell * W
      let anyRemoved = 0
      for (let w = 0; w < W; w++) {
        const rem = domains[off + w] & ~allowedMask[w]
        remScratch[w] = rem
        anyRemoved |= rem
      }
      if (anyRemoved === 0) return true
      return applyRemoval(cell, remScratch, pushToHeap)
    }

    // Collapse cell `c` to single prototype `proto`.
    const collapseCellTo = (cell: number, proto: number, pushToHeap: boolean): boolean => {
      const off = cell * W
      const pWord = proto >>> 5
      const pBit = 1 << (proto & 31)
      if ((domains[off + pWord] & pBit) === 0) return false
      if (counts[cell] === 1) return true
      for (let w = 0; w < W; w++) {
        const oldWord = domains[off + w]
        const target = w === pWord ? pBit : 0
        if (oldWord !== target) {
          if (recordTrail) pushTrail(off + w, oldWord)
          domains[off + w] = target
        }
      }
      counts[cell] = 1
      sumW[cell] = weights[proto]
      sumWLogW[cell] = weightLogWeights[proto]
      if (pushToHeap) cellKeys[cell] = Number.POSITIVE_INFINITY
      enqueue(cell)
      return true
    }

    // Ban single prototype `proto` from cell `c`.
    const banProto = (cell: number, proto: number, pushToHeap: boolean): boolean => {
      const off = cell * W
      const pWord = proto >>> 5
      const pBit = 1 << (proto & 31)
      const oldWord = domains[off + pWord]
      if ((oldWord & pBit) === 0) return counts[cell] > 0
      if (recordTrail) pushTrail(off + pWord, oldWord)
      domains[off + pWord] = oldWord ^ pBit
      const nextCount = counts[cell] - 1
      counts[cell] = nextCount
      const nextSumW = sumW[cell] - weights[proto]
      const nextSumWLogW = sumWLogW[cell] - weightLogWeights[proto]
      sumW[cell] = nextSumW
      sumWLogW[cell] = nextSumWLogW
      if (nextCount === 0) return false
      if (pushToHeap) {
        if (nextCount === 1) {
          cellKeys[cell] = Number.POSITIVE_INFINITY
        } else {
          const k = computeEntropy(nextSumW, nextSumWLogW) + cellJitter[cell]
          cellKeys[cell] = k
          heapPush(k, cell)
        }
      }
      enqueue(cell)
      return true
    }

    // Bidirectional bitset AC-3 propagation.
    const propagate = (pushToHeap: boolean): boolean => {
      while (qCount > 0) {
        const c = queue[qHead]
        inQueue[c] = 0
        qHead++
        if (qHead === numCells) qHead = 0
        qCount--

        const cCount = counts[c]
        if (cCount === 0) return false
        const cOff = c * W
        const nBase = c * 6

        if (cCount === 1) {
          // Fast path: collapsed cell — direct single-prototype compatibility AND.
          let p = 0
          for (let w = 0; w < W; w++) {
            const word = domains[cOff + w]
            if (word !== 0) {
              p = (w << 5) + (31 - Math.clz32(word))
              break
            }
          }
          for (let faceIdx = 0; faceIdx < 6; faceIdx++) {
            const n = neighbors[nBase + faceIdx]
            if (n < 0) continue
            const nOff = n * W
            const compatOff = (faceIdx * P + p) * W
            let anyRem = 0
            for (let w = 0; w < W; w++) {
              const rem = domains[nOff + w] & ~compatBits[compatOff + w]
              remScratch[w] = rem
              anyRem |= rem
            }
            if (anyRem !== 0) {
              if (!applyRemoval(n, remScratch, pushToHeap)) return false
            }
          }
        } else {
          // General path: pick the cheaper side (min(|c|, |n|)) with early exit.
          for (let faceIdx = 0; faceIdx < 6; faceIdx++) {
            const n = neighbors[nBase + faceIdx]
            if (n < 0) continue
            const nCount = counts[n]
            const nOff = n * W

            if (nCount < cCount) {
              // Test each prototype q in neighbor n against domain(c) via opposite face.
              const oppFaceBase = OPPOSITE_FACE_INDEX[faceIdx] * P * W
              let anyRem = 0
              for (let w = 0; w < W; w++) remScratch[w] = 0
              for (let w = 0; w < W; w++) {
                let v = domains[nOff + w]
                const base = w << 5
                while (v !== 0) {
                  const lsb = v & -v
                  const bit = 31 - Math.clz32(lsb)
                  v ^= lsb
                  const q = base + bit
                  const qCompatOff = oppFaceBase + q * W
                  let supported = false
                  for (let kw = 0; kw < W; kw++) {
                    if ((domains[cOff + kw] & compatBits[qCompatOff + kw]) !== 0) {
                      supported = true
                      break
                    }
                  }
                  if (!supported) {
                    remScratch[w] |= lsb
                    anyRem = 1
                  }
                }
              }
              if (anyRem !== 0) {
                if (!applyRemoval(n, remScratch, pushToHeap)) return false
              }
            } else {
              // Start with all prototypes of n as "unproven" and clear supported bits as we scan c.
              const faceBase = faceIdx * P * W
              let anyRem = 0
              for (let w = 0; w < W; w++) {
                const nw = domains[nOff + w]
                remScratch[w] = nw
                anyRem |= nw
              }
              if (anyRem === 0) continue

              for (let w = 0; w < W && anyRem !== 0; w++) {
                let v = domains[cOff + w]
                const base = w << 5
                while (v !== 0 && anyRem !== 0) {
                  const lsb = v & -v
                  const bit = 31 - Math.clz32(lsb)
                  v ^= lsb
                  const p = base + bit
                  const pCompatOff = faceBase + p * W
                  let nextAny = 0
                  for (let kw = 0; kw < W; kw++) {
                    const nextRem = remScratch[kw] & ~compatBits[pCompatOff + kw]
                    remScratch[kw] = nextRem
                    nextAny |= nextRem
                  }
                  anyRem = nextAny
                }
              }
              if (anyRem !== 0) {
                if (!applyRemoval(n, remScratch, pushToHeap)) return false
              }
            }
          }
        }
      }
      return true
    }

    // Initialize every cell to full domain.
    let fullSumW = 0
    let fullSumWLogW = 0
    for (let p = 0; p < P; p++) {
      fullSumW += weights[p]
      fullSumWLogW += weightLogWeights[p]
    }
    for (let c = 0; c < numCells; c++) {
      const off = c * W
      for (let w = 0; w < W; w++) domains[off + w] = compiled.fullMask[w]
      counts[c] = P
      sumW[c] = fullSumW
      sumWLogW[c] = fullSumWLogW
    }

    // ---- Apply static initial constraints once into the base state ----
    const initialOk = this.applyInitialConstraints(options, size, compiled, {
      restrictCell: (c, mask) => restrictCell(c, mask, false),
      pinCell: (c, proto) => collapseCellTo(c, proto, false),
      enqueueAllModified: () => propagate(false)
    })

    if (!initialOk || !propagate(false)) {
      return {
        status: 'contradiction',
        seed: options.seed,
        stats: { elapsedMs: this.nowMs() - startMs, steps: 0, backtracks: 0, restarts: 0, seed: options.seed },
        placements: [],
        payload: makeEmptyGrid(size, compiled.manifest.cellSize)
      }
    }

    // Snapshot the arc-consistent base state for fast restarts.
    const baseDomains = new Uint32Array(domains)
    const baseCounts = new Uint16Array(counts)
    const baseSumW = new Float64Array(sumW)
    const baseSumWLogW = new Float64Array(sumWLogW)

    const maxRestarts = options.recovery === 'backtrack' ? 0 : Math.max(0, Math.floor(options.maxRestarts))
    const maxBacktracks = options.recovery === 'restart' ? 0 : Math.max(0, Math.floor(options.maxBacktracks))
    const maxSteps = options.maxSteps > 0 ? Math.floor(options.maxSteps) : numCells * 16

    // Track dirty cells when rewinding the undo trail.
    const dirtyFlag = new Uint8Array(numCells)
    const dirtyList = new Int32Array(numCells)

    const rewindTo = (targetTrailLen: number): void => {
      let dirtyCount = 0
      while (trailLen > targetTrailLen) {
        trailLen--
        const wordIdx = trailWordIdx[trailLen]
        domains[wordIdx] = trailOldWord[trailLen]
        const cell = (wordIdx / W) | 0
        if (!dirtyFlag[cell]) {
          dirtyFlag[cell] = 1
          dirtyList[dirtyCount++] = cell
        }
      }
      for (let i = 0; i < dirtyCount; i++) {
        const cell = dirtyList[i]
        dirtyFlag[cell] = 0
        const off = cell * W
        let cCount = 0
        let cSumW = 0
        let cSumWLogW = 0
        for (let w = 0; w < W; w++) {
          let v = domains[off + w]
          cCount += popcount32(v)
          const base = w << 5
          while (v !== 0) {
            const lsb = v & -v
            const bit = 31 - Math.clz32(lsb)
            v ^= lsb
            const p = base + bit
            cSumW += weights[p]
            cSumWLogW += weightLogWeights[p]
          }
        }
        counts[cell] = cCount
        sumW[cell] = cSumW
        sumWLogW[cell] = cSumWLogW
        if (cCount > 1) {
          const k = computeEntropy(cSumW, cSumWLogW) + cellJitter[cell]
          cellKeys[cell] = k
          heapPush(k, cell)
        } else {
          cellKeys[cell] = Number.POSITIVE_INFINITY
        }
      }
      clearQueue()
      if (heapSize > numCells * 8) rebuildHeap()
    }

    const pickWeightedProto = (cell: number, rng: SeededRng): number => {
      const off = cell * W
      let total = 0
      for (let w = 0; w < W; w++) {
        let v = domains[off + w]
        const base = w << 5
        while (v !== 0) {
          const lsb = v & -v
          const bit = 31 - Math.clz32(lsb)
          v ^= lsb
          total += weights[base + bit]
        }
      }
      let target = rng.next() * total
      let last = -1
      for (let w = 0; w < W; w++) {
        let v = domains[off + w]
        const base = w << 5
        while (v !== 0) {
          const lsb = v & -v
          const bit = 31 - Math.clz32(lsb)
          v ^= lsb
          const p = base + bit
          last = p
          target -= weights[p]
          if (target < 0) return p
        }
      }
      return last
    }

    let totalSteps = 0
    let totalBacktracks = 0
    let finalSeed = options.seed
    let finalStatus: SynthesisStatus = 'contradiction'
    let restartsUsed = 0

    // Decision stack for chronological backtracking.
    const decTrailLen: number[] = []
    const decCell: number[] = []
    const decProto: number[] = []

    for (let attempt = 0; attempt <= maxRestarts; attempt++) {
      if (attempt > 0) {
        restartsUsed++
        domains.set(baseDomains)
        counts.set(baseCounts)
        sumW.set(baseSumW)
        sumWLogW.set(baseSumWLogW)
        clearQueue()
      }

      const { rng, attemptSeed } = this.createAttemptRng(options.seed, attempt)
      finalSeed = attemptSeed
      for (let c = 0; c < numCells; c++) {
        cellJitter[c] = rng.next() * 1e-6
      }
      rebuildHeap()

      trailLen = 0
      decTrailLen.length = 0
      decCell.length = 0
      decProto.length = 0
      recordTrail = maxBacktracks > 0

      let attemptBacktracks = 0
      let attemptSteps = 0
      let attemptOutcome: SynthesisStatus | null = null

      while (attemptOutcome === null) {
        const cell = heapPopCell()
        if (cell < 0) {
          // Verify all cells are collapsed.
          let uncollapsed = -1
          for (let c = 0; c < numCells; c++) {
            if (counts[c] === 0) {
              attemptOutcome = 'contradiction'
              break
            }
            if (counts[c] > 1) {
              uncollapsed = c
              break
            }
          }
          if (attemptOutcome !== null) break
          if (uncollapsed < 0) {
            attemptOutcome = 'solved'
            break
          }
          rebuildHeap()
          continue
        }

        if (attemptSteps >= maxSteps) {
          attemptOutcome = 'budget-exceeded'
          break
        }
        attemptSteps++
        totalSteps++

        const chosen = pickWeightedProto(cell, rng)
        if (recordTrail) {
          decTrailLen.push(trailLen)
          decCell.push(cell)
          decProto.push(chosen)
        }

        let ok = collapseCellTo(cell, chosen, true) && propagate(true)

        while (!ok) {
          if (!recordTrail || decTrailLen.length === 0) {
            attemptOutcome = 'contradiction'
            break
          }
          if (attemptBacktracks >= maxBacktracks) {
            attemptOutcome = 'budget-exceeded'
            break
          }
          attemptBacktracks++
          totalBacktracks++

          const cpTrail = decTrailLen.pop()!
          const cpCell = decCell.pop()!
          const cpProto = decProto.pop()!

          rewindTo(cpTrail)
          ok = banProto(cpCell, cpProto, true) && propagate(true)
        }
      }

      if (attemptOutcome === 'solved') {
        finalStatus = 'solved'
        break
      }
      finalStatus = attemptOutcome ?? 'contradiction'
    }

    if (finalStatus !== 'solved') {
      return {
        status: finalStatus,
        seed: options.seed,
        stats: {
          elapsedMs: this.nowMs() - startMs,
          steps: totalSteps,
          backtracks: totalBacktracks,
          restarts: restartsUsed,
          seed: finalSeed
        },
        placements: [],
        payload: makeEmptyGrid(size, compiled.manifest.cellSize)
      }
    }

    // Extract collapsed grid cells.
    const cells: WFCCellResult[] = new Array(numCells)
    for (let c = 0; c < numCells; c++) {
      const off = c * W
      let p = 0
      for (let w = 0; w < W; w++) {
        const word = domains[off + w]
        if (word !== 0) {
          p = (w << 5) + (31 - Math.clz32(word))
          break
        }
      }
      const proto = compiled.prototypes[p]
      cells[c] = { tileId: proto.tileId, rotation: proto.rotation }
    }

    const grid: WFCGridResult = {
      size,
      cellSize: compiled.manifest.cellSize,
      cells,
      index(x: number, y: number, z: number): number {
        return x + nx * (z + nz * y)
      },
      get(x: number, y: number, z: number): WFCCellResult | undefined {
        if (x < 0 || x >= nx || y < 0 || y >= ny || z < 0 || z >= nz) return undefined
        return cells[x + nx * (z + nz * y)]
      }
    }

    const placements = gridResultToPlacements(grid, compiled, {
      origin: options.origin,
      centerFootprint: options.centerFootprint,
      includeAir: options.includeAirPlacements
    })

    return {
      status: 'solved',
      seed: options.seed,
      stats: {
        elapsedMs: this.nowMs() - startMs,
        steps: totalSteps,
        backtracks: totalBacktracks,
        restarts: restartsUsed,
        seed: finalSeed
      },
      placements,
      payload: grid
    }
  }

  private applyInitialConstraints(
    options: WFCSolverOptions,
    size: Vec3,
    compiled: CompiledTileset,
    ops: {
      restrictCell: (cell: number, mask: Uint32Array) => boolean
      pinCell: (cell: number, proto: number) => boolean
      enqueueAllModified: () => boolean
    }
  ): boolean {
    const [nx, ny, nz] = size
    const W = compiled.wordCount
    const P = compiled.protoCount
    const idx = (x: number, y: number, z: number) => x + nx * (z + nz * y)
    const inBounds = (x: number, y: number, z: number) => x >= 0 && x < nx && y >= 0 && y < ny && z >= 0 && z < nz

    // 1. Per-level manifest constraints (`levels`, reserved `ground`/`roof` tags, and anti-floating).
    const hasGroundTiles = compiled.prototypes.some((p) => p.isGround)
    const hasRoofTiles = compiled.prototypes.some((p) => p.tags.includes(RESERVED_TAGS.roof))
    for (let y = 0; y < ny; y++) {
      const levelMask = new Uint32Array(W)
      let restricted = false
      for (let p = 0; p < P; p++) {
        const proto = compiled.prototypes[p]
        let allowed = true
        if (proto.levels) {
          if (proto.levels.min !== undefined && y < proto.levels.min) allowed = false
          if (proto.levels.max !== undefined && y > proto.levels.max) allowed = false
        }
        if (options.enforceGroundTag && proto.isGround && proto.levels?.max === undefined && y > 0) {
          allowed = false
        }
        // Keep roof and upper-only tiles off y = 0 when the tileset provides dedicated ground-floor tiles.
        if (
          options.enforceGroundTag &&
          hasGroundTiles &&
          ny >= 2 &&
          y === 0 &&
          !proto.isAir &&
          !proto.isGround &&
          proto.levels?.min === undefined &&
          (proto.tags.includes(RESERVED_TAGS.roof) || proto.tags.includes('upper'))
        ) {
          allowed = false
        }
        // Prevent floating pieces: non-air tiles with empty bottom socket (`ny === "-1"`) cannot sit at y >= 1.
        if (options.preventFloating && ny >= 2 && y >= 1 && !proto.isAir && proto.sockets.ny === EMPTY_SOCKET) {
          allowed = false
        }
        // Enforce closed roofs: when roof tiles exist, non-roof non-air tiles cannot expose an open `py === "-1"` top.
        if (
          options.enforceClosedRoofs &&
          hasRoofTiles &&
          ny >= 2 &&
          !proto.isAir &&
          proto.sockets.py === EMPTY_SOCKET &&
          !proto.tags.includes(RESERVED_TAGS.roof)
        ) {
          allowed = false
        }
        if (allowed) {
          levelMask[p >>> 5] |= 1 << (p & 31)
        } else {
          restricted = true
        }
      }
      if (restricted) {
        for (let z = 0; z < nz; z++) {
          for (let x = 0; x < nx; x++) {
            if (!ops.restrictCell(idx(x, y, z), levelMask)) return false
          }
        }
      }
    }

    // 2. Boundary socket constraints on non-periodic outer faces.
    const [wrapX, wrapY, wrapZ] = options.periodic
    const boundaryFaces: readonly [Face, boolean][] = [
      ['px', !wrapX],
      ['nx', !wrapX],
      ['pz', !wrapZ],
      ['nz', !wrapZ],
      ['py', !wrapY],
      ['ny', !wrapY]
    ]
    for (const [face, active] of boundaryFaces) {
      if (!active) continue
      const bSock = options.boundary?.[face]
      if (bSock == null) continue
      const mask = new Uint32Array(W)
      for (let p = 0; p < P; p++) {
        if (socketsMatch(face, compiled.prototypes[p].sockets[face], bSock)) {
          mask[p >>> 5] |= 1 << (p & 31)
        }
      }
      if (face === 'px' || face === 'nx') {
        const x = face === 'px' ? nx - 1 : 0
        for (let y = 0; y < ny; y++) {
          for (let z = 0; z < nz; z++) {
            if (!ops.restrictCell(idx(x, y, z), mask)) return false
          }
        }
      } else if (face === 'pz' || face === 'nz') {
        const z = face === 'pz' ? nz - 1 : 0
        for (let y = 0; y < ny; y++) {
          for (let x = 0; x < nx; x++) {
            if (!ops.restrictCell(idx(x, y, z), mask)) return false
          }
        }
      } else {
        const y = face === 'py' ? ny - 1 : 0
        for (let z = 0; z < nz; z++) {
          for (let x = 0; x < nx; x++) {
            if (!ops.restrictCell(idx(x, y, z), mask)) return false
          }
        }
      }
    }

    // 3. Tag rules helper.
    const buildTagRuleMask = (rule: {
      readonly requireTags?: readonly string[]
      readonly requireAnyTag?: readonly string[]
      readonly forbidTags?: readonly string[]
    }): Uint32Array => {
      const mask = new Uint32Array(compiled.fullMask)
      if (rule.requireTags) {
        for (const tag of rule.requireTags) {
          const tm = compiled.tagMasks.get(tag)
          for (let w = 0; w < W; w++) mask[w] &= tm ? tm[w] : 0
        }
      }
      if (rule.requireAnyTag && rule.requireAnyTag.length > 0) {
        const anyMask = new Uint32Array(W)
        for (const tag of rule.requireAnyTag) {
          const tm = compiled.tagMasks.get(tag)
          if (tm) {
            for (let w = 0; w < W; w++) anyMask[w] |= tm[w]
          }
        }
        for (let w = 0; w < W; w++) mask[w] &= anyMask[w]
      }
      if (rule.forbidTags) {
        for (const tag of rule.forbidTags) {
          const tm = compiled.tagMasks.get(tag)
          if (tm) {
            for (let w = 0; w < W; w++) mask[w] &= ~tm[w]
          }
        }
      }
      return mask
    }

    for (const rule of options.levelRules) {
      const mask = buildTagRuleMask(rule)
      const minY = Math.max(0, rule.minY ?? 0)
      const maxY = Math.min(ny - 1, rule.maxY ?? ny - 1)
      for (let y = minY; y <= maxY; y++) {
        for (let z = 0; z < nz; z++) {
          for (let x = 0; x < nx; x++) {
            if (!ops.restrictCell(idx(x, y, z), mask)) return false
          }
        }
      }
    }

    for (const rule of options.regionRules) {
      const mask = buildTagRuleMask(rule)
      const x0 = Math.max(0, Math.floor(rule.min[0]))
      const y0 = Math.max(0, Math.floor(rule.min[1]))
      const z0 = Math.max(0, Math.floor(rule.min[2]))
      const x1 = Math.min(nx - 1, Math.floor(rule.max[0]))
      const y1 = Math.min(ny - 1, Math.floor(rule.max[1]))
      const z1 = Math.min(nz - 1, Math.floor(rule.max[2]))
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          for (let x = x0; x <= x1; x++) {
            if (!ops.restrictCell(idx(x, y, z), mask)) return false
          }
        }
      }
    }

    // 4. Footprint / height-field mask and optional solid ground enforcement.
    const nonAirMask = new Uint32Array(W)
    for (let w = 0; w < W; w++) nonAirMask[w] = compiled.fullMask[w] & ~compiled.airMask[w]

    let footprintHeights: Int16Array | null = null
    if (options.footprint) {
      footprintHeights = new Int16Array(nx * nz)
      const evalFootprint =
        typeof options.footprint === 'function'
          ? options.footprint
          : (x: number, z: number): boolean | number => {
              const g = options.footprint as FootprintGrid
              if (x < 0 || x >= g.width || z < 0 || z >= g.depth) return false
              return g.cells[x + z * g.width] ?? false
            }

      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const val = evalFootprint(x, z)
          const maxH = typeof val === 'boolean' ? (val ? ny : 0) : Math.max(0, Math.floor(val))
          footprintHeights[x + z * nx] = maxH
          if (maxH <= 0) {
            for (let y = 0; y < ny; y++) {
              if (!ops.restrictCell(idx(x, y, z), compiled.airMask)) return false
            }
          } else {
            if (options.requireSolidGround) {
              if (!ops.restrictCell(idx(x, 0, z), nonAirMask)) return false
            }
            for (let y = maxH; y < ny; y++) {
              if (!ops.restrictCell(idx(x, y, z), compiled.airMask)) return false
            }
          }
        }
      }
    } else if (options.requireSolidGround) {
      // Pin a single central ground cell non-air when no explicit footprint is given so buildings actually appear.
      const cx = nx >>> 1
      const cz = nz >>> 1
      if (!ops.restrictCell(idx(cx, 0, cz), nonAirMask)) return false
    }

    // 5. Fixed cells.
    const fixedCellSet = new Set<number>()
    const fixedTileIds: string[] = []
    const fixedGroundPlanes = new Set<string>()
    for (const fc of options.fixedCells) {
      if (!inBounds(fc.x, fc.y, fc.z)) continue
      const c = idx(fc.x, fc.y, fc.z)
      fixedCellSet.add(c)
      fixedTileIds.push(fc.tileId)
      if (fc.y === 0) {
        fixedGroundPlanes.add(`0:${fc.z}`)
        fixedGroundPlanes.add(`2:${fc.z}`)
        fixedGroundPlanes.add(`1:${fc.x}`)
        fixedGroundPlanes.add(`3:${fc.x}`)
      }
      if (fc.rotation !== undefined) {
        const p = compiled.protoIndex(fc.tileId, fc.rotation)
        if (p < 0) return false
        if (!ops.pinCell(c, p)) return false
      } else {
        const mask = compiled.tileMasks.get(fc.tileId)
        if (!mask) return false
        if (!ops.restrictCell(c, mask)) return false
      }
    }

    // 5b. Architectural facade coherence constraints (single wall material, floor window alignment,
    // no windowless cornice bands, solid footprint envelope, coherent ground floor).
    const coherence = resolveSocketFacadeCoherence(options.facadeCoherence)
    if (coherence.enabled) {
      const analysis = analyzeSocketTileset(compiled)
      if (
        analysis.isBuildingTileset &&
        !applySocketFacadeCoherenceConstraints({
          compiled,
          analysis,
          coherence,
          size,
          seed: options.seed,
          footprintHeights,
          fixedCellSet,
          fixedTileIds,
          fixedGroundPlanes,
          restrictCell: ops.restrictCell
        })
      ) {
        return false
      }
    }

    // 6. User-supplied custom constraints (shared SynthesisConstraint<TContext> extension point).
    if (options.customConstraints && options.customConstraints.length > 0) {
      const ctx: WFCConstraintContext = {
        size,
        compiled,
        restrictCellMask: (x, y, z, mask) => (inBounds(x, y, z) ? ops.restrictCell(idx(x, y, z), mask) : true),
        pinCell: (x, y, z, tileId, rotation) => {
          if (!inBounds(x, y, z)) return true
          if (rotation !== undefined) {
            const p = compiled.protoIndex(tileId, rotation)
            return p >= 0 && ops.pinCell(idx(x, y, z), p)
          }
          const mask = compiled.tileMasks.get(tileId)
          return mask ? ops.restrictCell(idx(x, y, z), mask) : false
        },
        requireTagAt: (x, y, z, tag) => {
          if (!inBounds(x, y, z)) return true
          const mask = compiled.tagMasks.get(tag)
          return mask ? ops.restrictCell(idx(x, y, z), mask) : false
        },
        forbidTagAt: (x, y, z, tag) => {
          if (!inBounds(x, y, z)) return true
          const tm = compiled.tagMasks.get(tag)
          if (!tm) return true
          const allowed = new Uint32Array(W)
          for (let w = 0; w < W; w++) allowed[w] = compiled.fullMask[w] & ~tm[w]
          return ops.restrictCell(idx(x, y, z), allowed)
        }
      }
      for (const constraint of options.customConstraints) {
        if (!constraint.apply(ctx)) return false
      }
    }

    return true
  }
}
