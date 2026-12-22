/**
 * Detail WFC domain-builder adapter, 16×8×16 chunking, and incremental local re-solve.
 *
 * Reuses ticket 42's {@link WaveFunctionCollapseSolver} directly by compiling a {@link ConfigSetManifest}
 * into a compact {@link CompiledTileset} over subtypes × allowed cosmetic transforms, pre-collapsing
 * single-candidate spots, enforcing sockets/tags/weights/region rules, and performing fast local
 * incremental re-solves (affected spots + 1-spot margin, neighbors pinned, widening on contradiction).
 *
 * Zero three.js imports.
 */
import type { CompiledTileset, ExpandedPrototype } from '../core/adjacency.ts'
import type { SynthesisConstraint, SynthesisPlacement, SynthesisStatus, Vec3 } from '../core/base.ts'
import {
  EMPTY_SOCKET,
  FACES,
  OPPOSITE_FACE,
  RESERVED_TAGS,
  parseVerticalSocket,
  socketsMatch,
  type Face,
  type HorizontalFace,
  type TileDefinition,
  type TileSockets,
  type TilesetManifest
} from '../core/contract.ts'
import { hashSeed } from '../core/rng.ts'
import {
  WaveFunctionCollapseSolver,
  type LevelTagRule,
  type RegionTagRule,
  type WFCConstraintContext
} from '../core/wfc-solver.ts'
import { ConfigurationLayer } from './config-layer.ts'
import {
  CONFIG_TABLE,
  composeTransform,
  transformIdToEulerAndScale,
  unpackTransformId,
  type TransformId
} from './config-table.ts'
import {
  EMPTY_CONFIG_BYTE,
  INNER_CORNER_CONFIG_BYTE,
  OPEN_DETAIL_SOCKET,
  OUTER_CORNER_CONFIG_BYTE,
  ROOF_CONFIG_BYTE,
  WALL_CONFIG_BYTE,
  normalizeConfigSetManifest,
  normalizeSubtypeSockets,
  transformDetailSockets,
  type ConfigSetManifest,
  type ConfigSubtypeDefinition
} from './configset.ts'
import { multiBlockToSynthesisPlacement, stampMultiBlocks, type MultiBlockPlacement } from './multiblock.ts'
import type { VolumeBounds, VolumeGrid } from './volume-grid.ts'

/** Default spot chunk dimensions `[16, 8, 16]` for large volumes / cities. */
export const DEFAULT_CHUNK_SIZE: Vec3 = [16, 8, 16]

/**
 * Extended region rule for detail WFC supporting optional bounding boxes, exterior facing directions
 * (e.g. `facing: ['pz']` for a street-facing storefront band), category filters, and custom predicates.
 */
export interface DetailRegionRule extends Partial<RegionTagRule> {
  /** Restrict the rule to spots whose exposed exterior faces include at least one of these directions. */
  readonly facing?: readonly HorizontalFace[]
  /** Restrict allowed subtypes to these `category` values. */
  readonly categories?: readonly string[]
  /** Optional custom predicate receiving `(spotX, spotY, spotZ, configByte)`. */
  readonly predicate?: (x: number, y: number, z: number, byte: number) => boolean
  /**
   * `'matching-only'` (default) applies the rule only to spots whose configuration actually offers at least
   * one matching subtype (e.g. a street-facing storefront rule affects walls without failing on corners/air).
   * `'strict'` fails the solve if a targeted spot has no matching subtype.
   */
  readonly filterMode?: 'matching-only' | 'strict'
}

/**
 * Architectural facade coherence constraints applied at the detail WFC layer (ticket 50).
 * All flags default to `true` when `facadeCoherence` is omitted or `true`.
 */
export interface FacadeCoherenceOptions {
  /** Master enable flag (default `true`). */
  readonly enabled?: boolean
  /** Share one window subtype & sill height per floor of each facade run with floor-to-floor rhythm (default `true`). */
  readonly unifyFloorWindows?: boolean
  /** Stack balconies, bay windows, fire escapes, ladders, corners, and window columns vertically (default `true`). */
  readonly verticalStacking?: boolean
  /** Keep doors/entrances on `y === 0`, balconies/bays on `y >= 1`, and roofs off ground decks (default `true`). */
  readonly enforceLevelRoles?: boolean
  /** Keep storefront bands continuous along ground-floor wall runs and avoid mixing doors/storefronts (default `true`). */
  readonly continuousStorefronts?: boolean
  /** Suppress louvered vents / mechanical grilles on primary facades unless explicitly requested by a rule (default `true`). */
  readonly suppressMixedLouvers?: boolean
  /** Rebalance subtype weights so plain wall and window rhythm dominate (default `true`). */
  readonly rebalanceWeights?: boolean
  /**
   * Maximum adjacent plain-wall columns allowed in a row along a facade plane when a window or feature
   * variant is placeable (default `2`; set `0` to disable).
   */
  readonly maxPlainRun?: number
}

/** Resolved non-optional facade coherence configuration. */
interface ResolvedFacadeCoherence {
  readonly enabled: boolean
  readonly unifyFloorWindows: boolean
  readonly verticalStacking: boolean
  readonly enforceLevelRoles: boolean
  readonly continuousStorefronts: boolean
  readonly suppressMixedLouvers: boolean
  readonly rebalanceWeights: boolean
  readonly maxPlainRun: number
}

function resolveFacadeCoherence(opt?: boolean | FacadeCoherenceOptions): ResolvedFacadeCoherence {
  if (opt === false) {
    return {
      enabled: false,
      unifyFloorWindows: false,
      verticalStacking: false,
      enforceLevelRoles: false,
      continuousStorefronts: false,
      suppressMixedLouvers: false,
      rebalanceWeights: false,
      maxPlainRun: 0
    }
  }
  if (opt === undefined || opt === true) {
    return {
      enabled: true,
      unifyFloorWindows: true,
      verticalStacking: true,
      enforceLevelRoles: true,
      continuousStorefronts: true,
      suppressMixedLouvers: true,
      rebalanceWeights: true,
      maxPlainRun: 2
    }
  }
  const enabled = opt.enabled ?? true
  return {
    enabled,
    unifyFloorWindows: enabled && (opt.unifyFloorWindows ?? true),
    verticalStacking: enabled && (opt.verticalStacking ?? true),
    enforceLevelRoles: enabled && (opt.enforceLevelRoles ?? true),
    continuousStorefronts: enabled && (opt.continuousStorefronts ?? true),
    suppressMixedLouvers: enabled && (opt.suppressMixedLouvers ?? true),
    rebalanceWeights: enabled && (opt.rebalanceWeights ?? true),
    maxPlainRun: enabled ? Math.max(0, Math.floor(opt.maxPlainRun ?? 2)) : 0
  }
}

/** Options controlling {@link compileConfigSet}. */
export interface CompileConfigSetOptions {
  /** Compile architectural facade coherence sockets, level roles, and balanced weights (default `true`). */
  readonly facadeCoherence?: boolean | FacadeCoherenceOptions
}

/** Options controlling detail WFC solving and placement generation. */
export interface DetailSolveOptions {
  /** Deterministic seed (default `1`). */
  readonly seed?: number
  /** World-space origin `[x, y, z]` in metres (default `[0, 0, 0]`). */
  readonly origin?: Vec3
  /** Center XZ footprint around `origin` while keeping `y = 0` at `origin[1]` (default `true`). */
  readonly centerFootprint?: boolean
  /** Restrict subtypes tagged `'ground'` to `y === 0` unless `levels.max` is set (default `true`). */
  readonly enforceGroundTag?: boolean
  /** Facade coherence constraints (per-floor window style, vertical stacking, storefront continuity; default `true`). */
  readonly facadeCoherence?: boolean | FacadeCoherenceOptions
  /** Additional y-level tag rules. */
  readonly levelRules?: readonly LevelTagRule[]
  /** Additional 3D box / street-facing / category region rules. */
  readonly regionRules?: readonly DetailRegionRule[]
  /** Whether to stamp `configSet.multiBlocks` before running detail WFC (default `true`). */
  readonly enableMultiBlocks?: boolean
  /** Optional global minimum spot spacing between any two multi-block placements (default `0`). */
  readonly multiBlockGlobalMinSpacing?: number
  /** Chunk size `[cx, cy, cz]` in spots for chunked solving and rendering (default `[16, 8, 16]`). */
  readonly chunkSize?: Vec3
  /** Maximum WFC backtrack steps per chunk/subgrid (default `128`). */
  readonly maxBacktracks?: number
  /** Maximum WFC restarts per chunk/subgrid (default `8`). */
  readonly maxRestarts?: number
  /** Whether to include per-instance `tint`, `wear`, `emission` metadata in emitted placements (default `true`). */
  readonly includeInstanceAttributes?: boolean
  /** Deterministic probability (`0..1`) that a windowed spot has interior emission lit (default `0.35`). */
  readonly litWindowRatio?: number
}

/** Execution telemetry for a full or incremental detail solve. */
export interface DetailSolveStats {
  /** Wall-clock duration in milliseconds. */
  readonly elapsedMs: number
  /** Total WFC collapse steps executed across solved regions/chunks. */
  readonly steps: number
  /** Total WFC backtracks executed. */
  readonly backtracks: number
  /** Total WFC restarts executed. */
  readonly restarts: number
  /** Number of spots pre-collapsed (1 candidate) without WFC search. */
  readonly preCollapsedSpots: number
  /** Number of spots solved by WFC search (`> 1` candidate). */
  readonly wfcSpots: number
  /** Number of chunks solved via WFC (vs skipped as purely pre-collapsed). */
  readonly activeChunks: number
  /** Number of multi-block features stamped. */
  readonly multiBlocksPlaced: number
  /** Local re-solve margin used (`0` for full solve, `>= 1` for incremental re-solve). */
  readonly localMarginUsed: number
}

/** One flattened subtype entry inside a {@link CompiledConfigSet}. */
export interface CompiledConfigSubtype {
  /** Global index `0..subtypes.length - 1`. */
  readonly globalIndex: number
  /** Canonical byte (`0..255`) this subtype belongs to. */
  readonly canonical: number
  /** Source definition. */
  readonly def: ConfigSubtypeDefinition
  /** Whether any of the 6 faces declares an explicit socket constraint. */
  readonly hasSockets: boolean
  /** Normalized 6-face sockets (unspecified faces use {@link OPEN_DETAIL_SOCKET}). */
  readonly sockets: TileSockets
  /** Positive sampling weight. */
  readonly weight: number
  /** Tag set for fast lookup. */
  readonly tagSet: ReadonlySet<string>
  /** Whether this subtype carries `'ground'`. */
  readonly isGround: boolean
}

/** Semantic level restriction for a compiled detail prototype. */
type PrototypeLevelMode = 'any' | 'ground-only' | 'upper-only'

/** Semantic facade role inferred for wall subtypes across synthetic and Blender configsets. */
type WallSubtypeRole =
  | 'storefront'
  | 'door'
  | 'balcony'
  | 'bay'
  | 'fire_escape'
  | 'ladder'
  | 'mechanical'
  | 'ground_plinth'
  | 'upper_window'
  | 'plain'
  | 'other'

/** Mapping from a `WaveFunctionCollapseSolver` prototype index back to subtype + transform semantics. */
interface DetailPrototypeMeta {
  readonly protoIndex: number
  readonly kind: 'air' | 'neutral' | 'subtype'
  readonly canonical: number
  readonly subtypeGlobalIndex: number
  readonly cosmeticTransform: TransformId
  readonly isWorldOriented: boolean
  readonly worldTransform: TransformId
  readonly levelMode: PrototypeLevelMode
  /** Plain-wall horizontal run step (`1..maxPlainRun`), or `0` for non-plain / fallback prototypes. */
  readonly plainRunStep: number
}

/**
 * Precompiled {@link ConfigSetManifest} ready for fast repeated full and incremental detail WFC solves
 * via {@link WaveFunctionCollapseSolver}.
 */
export interface CompiledConfigSet {
  /** Source manifest (normalized so multi-blocks always expose `spotSize` and `pointPattern`). */
  readonly manifest: ConfigSetManifest
  /** Flat list of all subtypes across all declared canonical configurations. */
  readonly subtypes: readonly CompiledConfigSubtype[]
  /** Map from `canonical` byte (`0..255`) to its subtype global indices. */
  readonly subtypesByCanonical: ReadonlyMap<number, readonly number[]>
  /** Default/fallback subtype global index per canonical byte (`-1` if absent). */
  readonly defaultSubtypeByCanonical: Int16Array
  /** Compact `CompiledTileset` passed into {@link WaveFunctionCollapseSolver}. */
  readonly wfcTileset: CompiledTileset
  /** Prototype metadata indexed by `protoIndex` (`0..wfcTileset.protoCount - 1`). */
  readonly protoMeta: readonly DetailPrototypeMeta[]
  /** Prototype index representing empty `0x00` air spots (`0`). */
  readonly airProtoIndex: number
  /** Prototype index representing unconstrained single-candidate / reserved spots (`1`). */
  readonly neutralProtoIndex: number
  /**
   * Precomputed candidate bitmask per 8-bit spot byte (`byte -> Uint32Array(wordCount)`).
   * Single-candidate non-socketed bytes map directly to `[neutralProtoIndex]`.
   */
  readonly byteMasks: readonly Uint32Array[]
  /** Whether a byte maps to the neutral/air fast-path (no WFC choice and no restrictive sockets). */
  readonly byteIsTrivial: Uint8Array
  /** Reusable `WaveFunctionCollapseSolver` bound to {@link wfcTileset}. */
  readonly solver: WaveFunctionCollapseSolver
  /** Ordered global subtype indices of upper-floor window variants for straight wall `00110011`. */
  readonly wallUpperWindowSubtypes: readonly number[]
  /** Prototype bitmask per upper-floor wall window subtype index. */
  readonly wallWindowProtoMasksBySub: ReadonlyMap<number, Uint32Array>
  /** Union prototype bitmask of all upper-floor wall window variants. */
  readonly wallAllUpperWindowProtoMask: Uint32Array
  /** Prototype bitmask of mechanical / louvered vent / ladder wall variants. */
  readonly wallMechanicalProtoMask: Uint32Array
  /** Union prototype bitmask of all upper-floor plain wall prototypes (run-bounded + fallback). */
  readonly wallUpperPlainAllProtoMask: Uint32Array
  /** Prototype bitmask of unconstrained upper-floor plain wall fallback prototypes (used only if no feature is placeable). */
  readonly wallUpperPlainFreeProtoMask: Uint32Array
  /** Union prototype bitmask of all ground-floor plain/plinth wall prototypes (run-bounded + fallback). */
  readonly wallGroundPlainAllProtoMask: Uint32Array
  /** Prototype bitmask of unconstrained ground-floor plain/plinth fallback prototypes (used only if no feature is placeable). */
  readonly wallGroundPlainFreeProtoMask: Uint32Array
  /** Prototype bitmask of ground-floor storefront prototypes (kept off rear service/loading-dock facade runs). */
  readonly wallStorefrontProtoMask: Uint32Array
  /** Whether this compiled configset includes architectural facade coherence sockets and roles. */
  readonly coherenceCompiled: boolean
  /** Max adjacent plain-wall column run length compiled into this configset (`0` if disabled). */
  readonly maxPlainRunCompiled: number
}

/** Concrete collapsed detail state across all dual spots of a volume. */
export interface DetailSolution {
  /** Spot grid dimensions `[sx, sy, sz]`. */
  readonly spotDims: Vec3
  /** Configuration byte per spot (`Uint8Array`, length `sx * sy * sz`). */
  readonly spotBytes: Uint8Array
  /**
   * Selected subtype global index into `compiled.subtypes` per spot (`Int16Array`, length `sx * sy * sz`).
   * `-1` for empty (`0x00`), interior (`mesh === null`), or multi-block-reserved spots.
   */
  readonly subtypeIndices: Int16Array
  /** Selected final world D4 transform ID (`0..7`) per spot (`Uint8Array`, length `sx * sy * sz`). */
  readonly transformIds: Uint8Array
  /** Multi-block reservation mask (`1 = reserved`, `0 = normal spot`). */
  readonly reservedSpots: Uint8Array
  /** Stamped multi-block placements. */
  readonly multiBlockPlacements: readonly MultiBlockPlacement[]
  /** Solve outcome. */
  readonly status: SynthesisStatus
  /** Solve timing and counters. */
  readonly stats: DetailSolveStats
}

/** One spatial chunk of placements in a chunked volume (`16×8×16` spots by default). */
export interface VolumeChunk {
  /** Chunk coordinates `[cx, cy, cz]`. */
  readonly coords: Vec3
  /** Stable string key `"cx,cy,cz"`. */
  readonly key: string
  /** Inclusive spot bounds `[min, max]` owned by this chunk. */
  readonly spotBounds: VolumeBounds
  /** Placements belonging to this chunk (spots whose coordinates fall in `spotBounds`, plus multi-blocks anchored here). */
  readonly placements: readonly SynthesisPlacement[]
}

/** Check whether a spot byte has an exposed exterior facing horizontal direction `face`. */
export function spotByteFacesDirection(byte: number, face: HorizontalFace): boolean {
  const b = byte & 0xff
  if (b === 0 || b === 0xff) return false
  // Bottom/top masks for each side of the 2×2×2 corner cube:
  // x=0: bits 0,2,4,6 (0x55), x=1: bits 1,3,5,7 (0xAA)
  // z=0: bits 0,1,4,5 (0x33), z=1: bits 2,3,6,7 (0xCC)
  switch (face) {
    case 'px': {
      // Interior on x=0 side (0x55) with empty opening on x=1 side (0xAA)
      const left = b & 0x55
      const right = (b >>> 1) & 0x55
      return (left & ~right) !== 0
    }
    case 'nx': {
      const left = b & 0x55
      const right = (b >>> 1) & 0x55
      return (right & ~left) !== 0
    }
    case 'pz': {
      const back = b & 0x33
      const front = (b >>> 2) & 0x33
      return (back & ~front) !== 0
    }
    case 'nz': {
      const back = b & 0x33
      const front = (b >>> 2) & 0x33
      return (front & ~back) !== 0
    }
  }
}

/** Internal sentinel socket on `py` of ground-floor wall/corner prototypes allowing uncapped upper columns to start. */
const OPEN_GROUND_TOP = '__ground_top__'
/** Internal sentinel socket on `py` of a vertical cap subtype (e.g. fire escape top) meeting upper windows/plain walls. */
const OPEN_CAP_TOP = '__cap_top__'
/** Horizontal ground-floor socket for continuous storefront bands. */
const STOREFRONT_SOCKET = 'storefront_s'
/** Horizontal ground-floor socket for non-storefront masonry/plinth ground runs. */
const GWALL_SOCKET = 'gwall_s'
/** Horizontal ground-floor socket for entrance doors (matches `gwall_s`, never adjacent doors or storefronts). */
const GDOOR_SOCKET = 'gdoor_s'
/** Horizontal upper-floor socket for non-plain feature walls (windows, balconies, bays, fire escapes, etc.). */
const UFEAT_SOCKET = '__ufeat__'
/** Horizontal upper-floor socket on the left (`nx`) of the first plain column in a bounded plain run. */
const UPLAIN_START = '__uplain_start__'
/** Horizontal upper-floor socket on the right (`px`) of the final allowed plain column in a bounded plain run. */
const UPLAIN_END = '__uplain_end__'
/** Horizontal upper-floor socket prefix emitted on `px` of plain run step `k < maxPlainRun`. */
const UPLAIN_OUT_PREFIX = '__uplain_out_'
/** Horizontal upper-floor socket prefix emitted on `nx` of plain run step `k + 1`. */
const UPLAIN_IN_PREFIX = '__uplain_in_'
/** Unconstrained upper-floor plain fallback socket (kept only when rules leave no feature variant placeable). */
const UPLAIN_FALLBACK = '__uplain_free__'
/** Horizontal ground-floor plain-run sockets (parallel to upper plain runs; never match `storefront_s`). */
const GPLAIN_START = '__gplain_start__'
const GPLAIN_END = '__gplain_end__'
const GPLAIN_OUT_PREFIX = '__gplain_out_'
const GPLAIN_IN_PREFIX = '__gplain_in_'
const GPLAIN_FALLBACK = '__gplain_free__'

function isUpperRunSocket(s: string): boolean {
  return (
    s === UFEAT_SOCKET ||
    s === UPLAIN_START ||
    s === UPLAIN_END ||
    s === UPLAIN_FALLBACK ||
    s.startsWith(UPLAIN_OUT_PREFIX) ||
    s.startsWith(UPLAIN_IN_PREFIX)
  )
}

function isGroundRunSocket(s: string): boolean {
  return (
    s === GPLAIN_START ||
    s === GPLAIN_END ||
    s === GPLAIN_FALLBACK ||
    s.startsWith(GPLAIN_OUT_PREFIX) ||
    s.startsWith(GPLAIN_IN_PREFIX)
  )
}

function matchRunPair(
  sA: string,
  sB: string,
  startSock: string,
  endSock: string,
  outPrefix: string,
  inPrefix: string,
  isFeature: (s: string) => boolean
): boolean {
  if (isFeature(sA) && isFeature(sB)) return true
  if (isFeature(sA) && (sB === startSock || sB === endSock || sB.startsWith(outPrefix))) return true
  if (isFeature(sB) && (sA === startSock || sA === endSock || sA.startsWith(outPrefix))) return true
  if (sA.startsWith(outPrefix) && sB.startsWith(inPrefix)) {
    return sA.slice(outPrefix.length) === sB.slice(inPrefix.length)
  }
  if (sB.startsWith(outPrefix) && sA.startsWith(inPrefix)) {
    return sB.slice(outPrefix.length) === sA.slice(inPrefix.length)
  }
  return false
}

/** Infer the architectural facade role of a straight-wall (`00110011`) subtype from its tags and category. */
function classifyWallSubtypeRole(sub: CompiledConfigSubtype): WallSubtypeRole {
  const tags = sub.tagSet
  const cat = sub.def.category.toLowerCase()
  if (tags.has('storefront') || cat.includes('storefront')) return 'storefront'
  if (tags.has('entrance') || tags.has('door') || cat.includes('door')) return 'door'
  if (tags.has('balcony') || cat.includes('balcony')) return 'balcony'
  if (tags.has('bay') || cat.includes('bay')) return 'bay'
  if (tags.has('fire_escape') || cat.includes('fire_escape')) return 'fire_escape'
  if (tags.has('ladder') || cat.includes('ladder')) return 'ladder'
  if (tags.has('mechanical') || tags.has('industrial') || tags.has('vent') || cat.includes('vent')) return 'mechanical'
  if (tags.has('ground')) return 'ground_plinth'
  if (tags.has('window')) return 'upper_window'
  if (cat === 'base' || tags.has('plain')) return 'plain'
  return 'other'
}

function canSocketTerminateAtForeign(
  face: Face,
  s: string,
  upCappedSockets: ReadonlySet<string>,
  downCappedSockets: ReadonlySet<string>
): boolean {
  if (s === OPEN_DETAIL_SOCKET || s === EMPTY_SOCKET || s === OPEN_GROUND_TOP || s === OPEN_CAP_TOP) return true
  if (s.startsWith(UPLAIN_IN_PREFIX) || s.startsWith(GPLAIN_IN_PREFIX)) return false
  if (face === 'py') {
    const pv = parseVerticalSocket(s)
    return !pv || pv.kind === 'empty' || !upCappedSockets.has(pv.name)
  }
  if (face === 'ny') {
    const pv = parseVerticalSocket(s)
    return !pv || pv.kind === 'empty' || !downCappedSockets.has(pv.name)
  }
  return true
}

/**
 * Symmetric detail socket compatibility between prototype `p` (face `face`) and `q` (opposite face).
 *
 * Distinguishes same-configuration continuity (e.g. wall-to-wall storefront bands, stacked balconies/fire escapes)
 * from foreign-configuration boundaries (e.g. wall meeting outer corner, parapet, setback, or air).
 */
function detailSocketsMatch(
  face: Face,
  p: ExpandedPrototype,
  pMeta: DetailPrototypeMeta,
  q: ExpandedPrototype,
  qMeta: DetailPrototypeMeta,
  upCappedSockets: ReadonlySet<string>,
  downCappedSockets: ReadonlySet<string>
): boolean {
  if (p.isAir && q.isAir) return true
  const opp = OPPOSITE_FACE[face]
  const sA = p.sockets[face]
  const sB = q.sockets[opp]

  if (p.isAir || q.isAir || pMeta.canonical !== qMeta.canonical) {
    return (
      canSocketTerminateAtForeign(face, sA, upCappedSockets, downCappedSockets) &&
      canSocketTerminateAtForeign(opp, sB, upCappedSockets, downCappedSockets)
    )
  }

  // Same canonical configuration: enforce strict vertical/horizontal continuity rules.
  if (face === 'py' || face === 'ny') {
    const botS = face === 'py' ? sA : sB
    const topS = face === 'py' ? sB : sA
    if (botS === OPEN_GROUND_TOP) {
      if (topS === OPEN_DETAIL_SOCKET || topS === EMPTY_SOCKET) return true
      const pv = parseVerticalSocket(topS)
      return pv !== null && (pv.kind === 'empty' || !downCappedSockets.has(pv.name))
    }
    if (botS === OPEN_CAP_TOP) {
      return topS === OPEN_DETAIL_SOCKET || topS.startsWith('vwin_col_') || topS.startsWith('vplain_col_')
    }
    if (botS === OPEN_DETAIL_SOCKET && topS === OPEN_DETAIL_SOCKET) return true
    if (
      botS === OPEN_DETAIL_SOCKET ||
      topS === OPEN_DETAIL_SOCKET ||
      topS === OPEN_GROUND_TOP ||
      topS === OPEN_CAP_TOP
    ) {
      return false
    }
    return socketsMatch('py', botS, topS)
  }

  // Horizontal same-canonical faces:
  if (sA === OPEN_DETAIL_SOCKET && sB === OPEN_DETAIL_SOCKET) return true
  if (isUpperRunSocket(sA) || isUpperRunSocket(sB)) {
    if (sA === UPLAIN_FALLBACK || sB === UPLAIN_FALLBACK) {
      return (isUpperRunSocket(sA) || sA === OPEN_DETAIL_SOCKET) && (isUpperRunSocket(sB) || sB === OPEN_DETAIL_SOCKET)
    }
    return matchRunPair(
      sA,
      sB,
      UPLAIN_START,
      UPLAIN_END,
      UPLAIN_OUT_PREFIX,
      UPLAIN_IN_PREFIX,
      (s) => s === UFEAT_SOCKET
    )
  }
  if (isGroundRunSocket(sA) || isGroundRunSocket(sB)) {
    if (sA === STOREFRONT_SOCKET || sB === STOREFRONT_SOCKET) return false
    if (sA === GPLAIN_FALLBACK || sB === GPLAIN_FALLBACK) {
      const okA = isGroundRunSocket(sA) || sA === GDOOR_SOCKET || sA === GWALL_SOCKET
      const okB = isGroundRunSocket(sB) || sB === GDOOR_SOCKET || sB === GWALL_SOCKET
      return okA && okB
    }
    return matchRunPair(
      sA,
      sB,
      GPLAIN_START,
      GPLAIN_END,
      GPLAIN_OUT_PREFIX,
      GPLAIN_IN_PREFIX,
      (s) => s === GDOOR_SOCKET || s === GWALL_SOCKET
    )
  }
  if (sA === OPEN_DETAIL_SOCKET || sB === OPEN_DETAIL_SOCKET) return false
  if ((sA === GDOOR_SOCKET && sB === GWALL_SOCKET) || (sA === GWALL_SOCKET && sB === GDOOR_SOCKET)) return true
  if (sA === GDOOR_SOCKET && sB === GDOOR_SOCKET) return false
  return socketsMatch(face, sA, sB)
}

const ALL_OPEN_SOCKETS: TileSockets = {
  px: OPEN_DETAIL_SOCKET,
  nx: OPEN_DETAIL_SOCKET,
  pz: OPEN_DETAIL_SOCKET,
  nz: OPEN_DETAIL_SOCKET,
  py: OPEN_DETAIL_SOCKET,
  ny: OPEN_DETAIL_SOCKET
}

const ALL_AIR_SOCKETS: TileSockets = {
  px: EMPTY_SOCKET,
  nx: EMPTY_SOCKET,
  pz: EMPTY_SOCKET,
  nz: EMPTY_SOCKET,
  py: EMPTY_SOCKET,
  ny: EMPTY_SOCKET
}

const compiledCoherentCache = new WeakMap<ConfigSetManifest, CompiledConfigSet>()
const compiledRawCache = new WeakMap<ConfigSetManifest, CompiledConfigSet>()

/** Emit specification for one logical prototype variant before D4 orientation expansion. */
interface SubtypeEmitVariant {
  readonly suffix: string
  readonly sockets: TileSockets
  readonly weight: number
  readonly levelMode: PrototypeLevelMode
  readonly hasEffectiveSockets: boolean
  readonly allowCosmetic: boolean
  readonly rotationsOnlyCosmetic: boolean
  readonly isUpperWindow: boolean
  readonly isMechanical: boolean
  readonly isUpperPlain?: boolean
  readonly isUpperPlainFree?: boolean
  readonly isGroundPlain?: boolean
  readonly isGroundPlainFree?: boolean
  readonly isStorefront?: boolean
  readonly plainRunStep?: number
}

/**
 * Compile a {@link ConfigSetManifest} into a compact {@link CompiledConfigSet} (cached per manifest object)
 * that drives ticket 42's {@link WaveFunctionCollapseSolver}.
 */
export function compileConfigSet(
  rawManifest: ConfigSetManifest,
  compileOptions?: CompileConfigSetOptions
): CompiledConfigSet {
  const coherence = resolveFacadeCoherence(compileOptions?.facadeCoherence)
  const useCoherenceCache =
    coherence.enabled &&
    coherence.verticalStacking &&
    coherence.enforceLevelRoles &&
    coherence.continuousStorefronts &&
    coherence.rebalanceWeights &&
    coherence.maxPlainRun === 2
  const useRawCache = !coherence.enabled

  const manifest = normalizeConfigSetManifest(rawManifest)
  if (useCoherenceCache) {
    const cached = compiledCoherentCache.get(rawManifest) ?? compiledCoherentCache.get(manifest)
    if (cached) return cached
  } else if (useRawCache) {
    const cached = compiledRawCache.get(rawManifest) ?? compiledRawCache.get(manifest)
    if (cached) return cached
  }

  const subtypes: CompiledConfigSubtype[] = []
  const subtypesByCanonical = new Map<number, number[]>()
  const defaultSubtypeByCanonical = new Int16Array(256).fill(-1)

  for (const cfg of manifest.configurations) {
    const list: number[] = []
    for (const sub of cfg.subtypes) {
      const globalIndex = subtypes.length
      const hasSockets =
        sub.sockets !== undefined && FACES.some((f) => sub.sockets?.[f] !== undefined && sub.sockets[f] !== '')
      const tags = sub.tags ?? []
      const compiledSub: CompiledConfigSubtype = {
        globalIndex,
        canonical: cfg.canonical,
        def: sub,
        hasSockets,
        sockets: normalizeSubtypeSockets(sub.sockets),
        weight: sub.weight !== undefined && sub.weight > 0 ? sub.weight : 1,
        tagSet: new Set(tags),
        isGround: tags.includes(RESERVED_TAGS.ground)
      }
      subtypes.push(compiledSub)
      list.push(globalIndex)
      if (defaultSubtypeByCanonical[cfg.canonical] < 0 || sub.category === 'base') {
        if (defaultSubtypeByCanonical[cfg.canonical] < 0) {
          defaultSubtypeByCanonical[cfg.canonical] = globalIndex
        }
      }
    }
    subtypesByCanonical.set(cfg.canonical, list)
  }

  // Detect explicitly capped vertical sockets in the manifest (e.g. synthetic `vfire_0` with `_base` and `_top`).
  const upCappedSockets = new Set<string>()
  const downCappedSockets = new Set<string>()
  for (const sub of subtypes) {
    const py = sub.sockets.py
    const ny = sub.sockets.ny
    if (py === OPEN_DETAIL_SOCKET && ny !== OPEN_DETAIL_SOCKET) {
      const pv = parseVerticalSocket(ny)
      if (pv && pv.kind !== 'empty') upCappedSockets.add(pv.name)
    }
    if (ny === OPEN_DETAIL_SOCKET && py !== OPEN_DETAIL_SOCKET) {
      const pv = parseVerticalSocket(py)
      if (pv && pv.kind !== 'empty') downCappedSockets.add(pv.name)
    }
  }

  // Build compact prototype list for WaveFunctionCollapseSolver:
  // 0 = __air__, 1 = __neutral__, followed only by subtypes that participate in choices or carry sockets.
  const prototypes: ExpandedPrototype[] = []
  const protoMeta: DetailPrototypeMeta[] = []
  const tileDefs: TileDefinition[] = []
  const protoLookup = new Map<string, number>()

  const addProto = (
    tileId: string,
    weight: number,
    sockets: TileSockets,
    tags: readonly string[],
    isAir: boolean,
    isGround: boolean,
    meta: Omit<DetailPrototypeMeta, 'protoIndex'>
  ): number => {
    const index = prototypes.length
    tileDefs.push({
      id: tileId,
      mesh: isAir ? null : tileId,
      weight,
      rotations: [0],
      sockets,
      tags
    })
    prototypes.push({
      index,
      tileIndex: index,
      tileId,
      rotation: 0,
      weight,
      sockets,
      tags,
      // Levels and ground tag are applied in global Y coordinates by our domain-builder constraint
      // so chunked and incremental subgrids work at arbitrary Y offsets.
      levels: undefined,
      isAir,
      isGround
    })
    protoMeta.push({ protoIndex: index, ...meta })
    protoLookup.set(`${tileId}#0`, index)
    return index
  }

  const airProtoIndex = addProto('__detail_air__', 1, ALL_AIR_SOCKETS, ['air'], true, false, {
    kind: 'air',
    canonical: EMPTY_CONFIG_BYTE,
    subtypeGlobalIndex: -1,
    cosmeticTransform: 0,
    isWorldOriented: false,
    worldTransform: 0,
    levelMode: 'any',
    plainRunStep: 0
  })

  const neutralProtoIndex = addProto('__detail_neutral__', 1, ALL_OPEN_SOCKETS, [], false, false, {
    kind: 'neutral',
    canonical: -1,
    subtypeGlobalIndex: -1,
    cosmeticTransform: 0,
    isWorldOriented: false,
    worldTransform: 0,
    levelMode: 'any',
    plainRunStep: 0
  })

  const byteProtoLists: number[][] = Array.from({ length: 256 }, () => [])
  const byteIsTrivial = new Uint8Array(256)

  // Determine which canonical classes need dedicated WFC prototypes.
  const canonicalNeedsWfc = new Uint8Array(256)
  for (const [canonical, subIndices] of subtypesByCanonical) {
    if (canonical === EMPTY_CONFIG_BYTE) continue
    if (subIndices.length === 0) continue
    const entry = CONFIG_TABLE[canonical]
    const symCount = popcount8(entry.canonicalSymmetryMask)
    const anySocket = subIndices.some((i) => subtypes[i].hasSockets)
    const anyCosmeticChoice =
      symCount > 1 &&
      subIndices.some((i) => {
        const sub = subtypes[i]
        if (sub.def.mesh === null) return false
        if (sub.def.allowCosmeticTransforms !== undefined) return sub.def.allowCosmeticTransforms
        return canonical === ROOF_CONFIG_BYTE && sub.def.category !== 'base'
      })
    if (subIndices.length > 1 || anySocket || anyCosmeticChoice) {
      canonicalNeedsWfc[canonical] = 1
    }
  }

  // Track wall window, mechanical, and plain-run prototype indices for fast per-floor facade coherence filtering.
  const wallUpperWindowSubtypes: number[] = []
  const wallWindowProtoIndicesBySub = new Map<number, number[]>()
  const wallMechanicalProtoIndices: number[] = []
  const wallUpperPlainAllProtoIndices: number[] = []
  const wallUpperPlainFreeProtoIndices: number[] = []
  const wallGroundPlainAllProtoIndices: number[] = []
  const wallGroundPlainFreeProtoIndices: number[] = []
  const wallStorefrontProtoIndices: number[] = []

  // Per-subtype variant emitters (handles wall coherence roles, corner vertical stacking, and roof/deck level roles).
  const buildEmitVariants = (canonical: number, subIdx: number, siblings: readonly number[]): SubtypeEmitVariant[] => {
    const sub = subtypes[subIdx]
    const defaultCosmetic =
      sub.def.allowCosmeticTransforms !== undefined
        ? sub.def.allowCosmeticTransforms
        : canonical === ROOF_CONFIG_BYTE && sub.def.category !== 'base'
    const rotationsOnlyCosmetic = sub.def.allowCosmeticTransforms === undefined && canonical === ROOF_CONFIG_BYTE

    if (!coherence.enabled) {
      return [
        {
          suffix: '',
          sockets: sub.sockets,
          weight: sub.weight,
          levelMode: 'any',
          hasEffectiveSockets: sub.hasSockets,
          allowCosmetic: defaultCosmetic,
          rotationsOnlyCosmetic,
          isUpperWindow: false,
          isMechanical: false
        }
      ]
    }

    // 1. Straight vertical walls (`00110011`): full architectural facade coherence sockets, level roles, & balanced weights.
    if (canonical === WALL_CONFIG_BYTE) {
      const role = classifyWallSubtypeRole(sub)
      const stack = coherence.verticalStacking
      const roles = coherence.enforceLevelRoles
      const contSf = coherence.continuousStorefronts
      const rebal = coherence.rebalanceWeights
      const maxRun = coherence.maxPlainRun
      const hasUpperFeature = siblings.some((i) => {
        const r = classifyWallSubtypeRole(subtypes[i])
        return r === 'upper_window' || r === 'balcony' || r === 'bay' || r === 'fire_escape'
      })
      const boundUpperPlain = maxRun > 0 && hasUpperFeature
      const hasGroundDoor = siblings.some((i) => classifyWallSubtypeRole(subtypes[i]) === 'door')
      const boundGroundPlain = maxRun > 0 && contSf && hasGroundDoor
      const upperPlainSubCount = Math.max(
        1,
        siblings.filter((i) => classifyWallSubtypeRole(subtypes[i]) === 'plain').length
      )
      const groundPlainSubCount = Math.max(
        1,
        siblings.filter((i) => {
          const r = classifyWallSubtypeRole(subtypes[i])
          return r === 'ground_plinth' || r === 'plain'
        }).length
      )

      const emitBoundedGroundPlain = (baseWeight: number, suffixPrefix: string): SubtypeEmitVariant[] => {
        if (!boundGroundPlain) {
          return [
            {
              suffix: suffixPrefix,
              sockets: {
                ...sub.sockets,
                px: contSf ? GWALL_SOCKET : sub.sockets.px,
                nx: contSf ? GWALL_SOCKET : sub.sockets.nx,
                py: stack ? OPEN_GROUND_TOP : sub.sockets.py
              },
              weight: baseWeight,
              levelMode: roles ? 'ground-only' : 'any',
              hasEffectiveSockets: sub.hasSockets || contSf || stack,
              allowCosmetic: false,
              rotationsOnlyCosmetic: false,
              isUpperWindow: false,
              isMechanical: false,
              isGroundPlain: true
            }
          ]
        }
        const out: SubtypeEmitVariant[] = []
        for (let step = 1; step <= maxRun; step++) {
          const nxSock = step === 1 ? GPLAIN_START : `${GPLAIN_IN_PREFIX}${step - 1}`
          const pxSock = step === maxRun ? GPLAIN_END : `${GPLAIN_OUT_PREFIX}${step}`
          const stepWeight = rebal
            ? (step === 1 ? Math.max(baseWeight, 2.2) : Math.max(baseWeight * 0.5, 0.9) / step) / groundPlainSubCount
            : baseWeight / maxRun
          out.push({
            suffix: `${suffixPrefix}_r${step}`,
            sockets: {
              ...sub.sockets,
              px: pxSock,
              nx: nxSock,
              py: stack ? OPEN_GROUND_TOP : sub.sockets.py
            },
            weight: stepWeight,
            levelMode: roles ? 'ground-only' : 'any',
            hasEffectiveSockets: true,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false,
            isGroundPlain: true,
            plainRunStep: step
          })
        }
        out.push({
          suffix: `${suffixPrefix}_free`,
          sockets: {
            ...sub.sockets,
            px: GPLAIN_FALLBACK,
            nx: GPLAIN_FALLBACK,
            py: stack ? OPEN_GROUND_TOP : sub.sockets.py
          },
          weight: 0.01,
          levelMode: roles ? 'ground-only' : 'any',
          hasEffectiveSockets: true,
          allowCosmetic: false,
          rotationsOnlyCosmetic: false,
          isUpperWindow: false,
          isMechanical: false,
          isGroundPlain: true,
          isGroundPlainFree: true,
          plainRunStep: 0
        })
        return out
      }

      if (role === 'plain') {
        const hasGroundPlinth = siblings.some((i) => classifyWallSubtypeRole(subtypes[i]) === 'ground_plinth')
        if (roles || stack || contSf || boundUpperPlain) {
          const out: SubtypeEmitVariant[] = []
          // When dedicated ground-floor plinth subtypes exist, keep un-plinthed upper plain wall off y = 0.
          if (!(roles && hasGroundPlinth)) {
            out.push(...emitBoundedGroundPlain(rebal ? Math.max(sub.weight, 2.2) : sub.weight, '__g'))
          }
          if (boundUpperPlain) {
            for (let step = 1; step <= maxRun; step++) {
              const nxSock = step === 1 ? UPLAIN_START : `${UPLAIN_IN_PREFIX}${step - 1}`
              const pxSock = step === maxRun ? UPLAIN_END : `${UPLAIN_OUT_PREFIX}${step}`
              const stepWeight = rebal ? (step === 1 ? 1.5 : 0.65 / step) / upperPlainSubCount : sub.weight / maxRun
              out.push({
                suffix: `__u_r${step}`,
                sockets: {
                  ...ALL_OPEN_SOCKETS,
                  px: pxSock,
                  nx: nxSock,
                  py: stack ? 'vplain_col_0' : OPEN_DETAIL_SOCKET,
                  ny: stack ? 'vplain_col_0' : OPEN_DETAIL_SOCKET
                },
                weight: stepWeight,
                levelMode: 'upper-only',
                hasEffectiveSockets: true,
                allowCosmetic: false,
                rotationsOnlyCosmetic: false,
                isUpperWindow: false,
                isMechanical: false,
                isUpperPlain: true,
                plainRunStep: step
              })
            }
            out.push({
              suffix: '__u_free',
              sockets: {
                ...ALL_OPEN_SOCKETS,
                px: UPLAIN_FALLBACK,
                nx: UPLAIN_FALLBACK,
                py: stack ? 'vplain_col_0' : OPEN_DETAIL_SOCKET,
                ny: stack ? 'vplain_col_0' : OPEN_DETAIL_SOCKET
              },
              weight: 0.01,
              levelMode: 'upper-only',
              hasEffectiveSockets: true,
              allowCosmetic: false,
              rotationsOnlyCosmetic: false,
              isUpperWindow: false,
              isMechanical: false,
              isUpperPlain: true,
              isUpperPlainFree: true,
              plainRunStep: 0
            })
          } else {
            out.push({
              suffix: '__u',
              sockets: {
                ...ALL_OPEN_SOCKETS,
                py: stack ? 'vplain_col_0' : OPEN_DETAIL_SOCKET,
                ny: stack ? 'vplain_col_0' : OPEN_DETAIL_SOCKET
              },
              weight: rebal ? Math.max(sub.weight, 1.8) / upperPlainSubCount : sub.weight,
              levelMode: 'upper-only',
              hasEffectiveSockets: stack,
              allowCosmetic: false,
              rotationsOnlyCosmetic: false,
              isUpperWindow: false,
              isMechanical: false,
              isUpperPlain: true
            })
          }
          return out
        }
      }

      if (role === 'storefront') {
        const sfPx = sub.sockets.px !== OPEN_DETAIL_SOCKET ? sub.sockets.px : STOREFRONT_SOCKET
        const sfNx = sub.sockets.nx !== OPEN_DETAIL_SOCKET ? sub.sockets.nx : STOREFRONT_SOCKET
        const sockets: TileSockets = {
          ...sub.sockets,
          px: contSf ? sfPx : sub.sockets.px,
          nx: contSf ? sfNx : sub.sockets.nx,
          py: stack ? OPEN_GROUND_TOP : sub.sockets.py
        }
        return [
          {
            suffix: '',
            sockets,
            weight: rebal ? Math.min(Math.max(sub.weight, 1.5), 2.0) : sub.weight,
            levelMode: roles ? 'ground-only' : 'any',
            hasEffectiveSockets: sub.hasSockets || contSf || stack,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false,
            isStorefront: true
          }
        ]
      }

      if (role === 'door') {
        const sockets: TileSockets = {
          ...sub.sockets,
          px: contSf ? GDOOR_SOCKET : sub.sockets.px,
          nx: contSf ? GDOOR_SOCKET : sub.sockets.nx,
          py: stack ? OPEN_GROUND_TOP : sub.sockets.py
        }
        return [
          {
            suffix: '',
            sockets,
            weight: rebal ? Math.min(sub.weight, 0.9) : sub.weight,
            levelMode: roles ? 'ground-only' : 'any',
            hasEffectiveSockets: sub.hasSockets || contSf || stack,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false
          }
        ]
      }

      if (role === 'ground_plinth') {
        return emitBoundedGroundPlain(rebal ? Math.max(sub.weight, 2.4) : sub.weight, '')
      }

      const upperFeatPx = boundUpperPlain && sub.sockets.px === OPEN_DETAIL_SOCKET ? UFEAT_SOCKET : sub.sockets.px
      const upperFeatNx = boundUpperPlain && sub.sockets.nx === OPEN_DETAIL_SOCKET ? UFEAT_SOCKET : sub.sockets.nx

      if (role === 'upper_window') {
        const sockets: TileSockets = {
          ...sub.sockets,
          px: upperFeatPx,
          nx: upperFeatNx,
          py: stack && sub.sockets.py === OPEN_DETAIL_SOCKET ? 'vwin_col_0' : sub.sockets.py,
          ny: stack && sub.sockets.ny === OPEN_DETAIL_SOCKET ? 'vwin_col_0' : sub.sockets.ny
        }
        return [
          {
            suffix: '',
            sockets,
            weight: rebal ? Math.max(sub.weight, 6.2) : sub.weight,
            levelMode: roles ? 'upper-only' : 'any',
            hasEffectiveSockets: sub.hasSockets || stack || boundUpperPlain,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: true,
            isMechanical: false
          }
        ]
      }

      if (role === 'balcony') {
        const sockets: TileSockets = {
          ...sub.sockets,
          px: upperFeatPx,
          nx: upperFeatNx,
          py: stack && sub.sockets.py === OPEN_DETAIL_SOCKET ? 'vbalcony_0' : sub.sockets.py,
          ny: stack && sub.sockets.ny === OPEN_DETAIL_SOCKET ? 'vbalcony_0' : sub.sockets.ny
        }
        return [
          {
            suffix: '',
            sockets,
            weight: rebal ? Math.min(sub.weight, 0.8) : sub.weight,
            levelMode: roles ? 'upper-only' : 'any',
            hasEffectiveSockets: sub.hasSockets || stack || boundUpperPlain,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false
          }
        ]
      }

      if (role === 'bay') {
        const sockets: TileSockets = {
          ...sub.sockets,
          px: upperFeatPx,
          nx: upperFeatNx,
          py: stack && sub.sockets.py === OPEN_DETAIL_SOCKET ? 'vbay_0' : sub.sockets.py,
          ny: stack && sub.sockets.ny === OPEN_DETAIL_SOCKET ? 'vbay_0' : sub.sockets.ny
        }
        return [
          {
            suffix: '',
            sockets,
            weight: rebal ? Math.min(sub.weight, 0.55) : sub.weight,
            levelMode: roles ? 'upper-only' : 'any',
            hasEffectiveSockets: sub.hasSockets || stack || boundUpperPlain,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false
          }
        ]
      }

      if (role === 'fire_escape') {
        const isGroundFe = sub.isGround || sub.def.levels?.max === 0
        const isTopCap = !isGroundFe && sub.sockets.py === OPEN_DETAIL_SOCKET && sub.sockets.ny !== OPEN_DETAIL_SOCKET
        const sockets: TileSockets = {
          ...sub.sockets,
          px: isGroundFe ? (contSf ? GWALL_SOCKET : sub.sockets.px) : upperFeatPx,
          nx: isGroundFe ? (contSf ? GWALL_SOCKET : sub.sockets.nx) : upperFeatNx,
          py: isTopCap && stack ? OPEN_CAP_TOP : sub.sockets.py
        }
        return [
          {
            suffix: '',
            sockets,
            weight: rebal ? Math.min(sub.weight, isGroundFe ? 0.35 : 0.45) : sub.weight,
            levelMode: roles ? (isGroundFe ? 'ground-only' : 'upper-only') : 'any',
            hasEffectiveSockets:
              sub.hasSockets || (isGroundFe && contSf) || (!isGroundFe && boundUpperPlain) || (isTopCap && stack),
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false
          }
        ]
      }

      if (role === 'ladder') {
        return [
          {
            suffix: '',
            sockets: { ...sub.sockets, px: upperFeatPx, nx: upperFeatNx },
            weight: rebal ? Math.min(sub.weight, 0.2) : sub.weight,
            levelMode: roles ? 'upper-only' : 'any',
            hasEffectiveSockets: sub.hasSockets || boundUpperPlain,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: true
          }
        ]
      }

      if (role === 'mechanical') {
        const sockets: TileSockets = {
          ...sub.sockets,
          px: upperFeatPx,
          nx: upperFeatNx,
          py: stack && sub.sockets.py === OPEN_DETAIL_SOCKET ? 'vmech_col_0' : sub.sockets.py,
          ny: stack && sub.sockets.ny === OPEN_DETAIL_SOCKET ? 'vmech_col_0' : sub.sockets.ny
        }
        return [
          {
            suffix: '',
            sockets,
            weight: rebal ? Math.min(sub.weight, 0.15) : sub.weight,
            levelMode: roles ? 'upper-only' : 'any',
            hasEffectiveSockets: sub.hasSockets || stack || boundUpperPlain,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: true
          }
        ]
      }

      if (boundUpperPlain) {
        return [
          {
            suffix: '',
            sockets: { ...sub.sockets, px: upperFeatPx, nx: upperFeatNx },
            weight: sub.weight,
            levelMode: 'any',
            hasEffectiveSockets: true,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false
          }
        ]
      }
    }

    // 2. Outer & inner vertical corners (`00010001`, `01110111`): stack quoins & downspouts vertically.
    if (
      coherence.verticalStacking &&
      (canonical === OUTER_CORNER_CONFIG_BYTE || canonical === INNER_CORNER_CONFIG_BYTE)
    ) {
      const hasGroundCorner = siblings.some((i) => subtypes[i].isGround || subtypes[i].def.levels?.max === 0)
      const isGroundCorner = sub.isGround || sub.def.levels?.max === 0
      if (isGroundCorner) {
        return [
          {
            suffix: '',
            sockets: { ...sub.sockets, py: OPEN_GROUND_TOP },
            weight: sub.weight,
            levelMode: coherence.enforceLevelRoles ? 'ground-only' : 'any',
            hasEffectiveSockets: true,
            allowCosmetic: false,
            rotationsOnlyCosmetic: false,
            isUpperWindow: false,
            isMechanical: false
          }
        ]
      }
      const sock = `vcor_${canonical}_${subIdx}_0`
      return [
        {
          suffix: '',
          sockets: {
            ...sub.sockets,
            py: sub.sockets.py === OPEN_DETAIL_SOCKET ? sock : sub.sockets.py,
            ny: sub.sockets.ny === OPEN_DETAIL_SOCKET ? sock : sub.sockets.ny
          },
          weight: sub.weight,
          levelMode: hasGroundCorner && coherence.enforceLevelRoles ? 'upper-only' : 'any',
          hasEffectiveSockets: true,
          allowCosmetic: false,
          rotationsOnlyCosmetic: false,
          isUpperWindow: false,
          isMechanical: false
        }
      ]
    }

    // 3. Flat roofs & ground decks (`00001111`): keep roof membrane/equipment off ground decks and let plain membrane dominate.
    if (canonical === ROOF_CONFIG_BYTE) {
      const hasGroundDeck = siblings.some((i) => subtypes[i].tagSet.has('ground_deck'))
      const isGroundDeck = sub.tagSet.has('ground_deck') || sub.isGround
      const isPlainRoof = sub.def.category === 'base'
      const weight =
        coherence.rebalanceWeights && isPlainRoof
          ? Math.max(sub.weight, 7.5)
          : coherence.rebalanceWeights && !isGroundDeck
            ? Math.min(sub.weight, 0.75)
            : sub.weight
      return [
        {
          suffix: '',
          sockets: sub.sockets,
          weight,
          levelMode:
            coherence.enforceLevelRoles && hasGroundDeck && !isGroundDeck
              ? 'upper-only'
              : coherence.enforceLevelRoles && isGroundDeck
                ? 'ground-only'
                : 'any',
          hasEffectiveSockets: sub.hasSockets,
          allowCosmetic: defaultCosmetic,
          rotationsOnlyCosmetic,
          isUpperWindow: false,
          isMechanical: false
        }
      ]
    }

    return [
      {
        suffix: '',
        sockets: sub.sockets,
        weight: sub.weight,
        levelMode: 'any',
        hasEffectiveSockets: sub.hasSockets,
        allowCosmetic: defaultCosmetic,
        rotationsOnlyCosmetic,
        isUpperWindow: false,
        isMechanical: false
      }
    ]
  }

  // Create prototypes per (subtype, variant, transform) for canonical classes needing WFC.
  const byteProtoSetByByte: Set<number>[] = Array.from({ length: 256 }, () => new Set<number>())

  for (const [canonical, subIndices] of subtypesByCanonical) {
    if (!canonicalNeedsWfc[canonical]) continue
    const entry = CONFIG_TABLE[canonical]
    const symMask = entry.canonicalSymmetryMask
    const orbitBytes: number[] = []
    for (let b = 0; b < 256; b++) {
      if (CONFIG_TABLE[b].canonical === canonical) orbitBytes.push(b)
    }

    for (const subIdx of subIndices) {
      const sub = subtypes[subIdx]
      const tags = sub.def.tags ?? []
      const variants = buildEmitVariants(canonical, subIdx, subIndices)

      for (const variant of variants) {
        if (variant.isUpperWindow && !wallUpperWindowSubtypes.includes(subIdx)) {
          wallUpperWindowSubtypes.push(subIdx)
        }

        if (!variant.hasEffectiveSockets) {
          const created: number[] = []
          if (variant.allowCosmetic) {
            const cosmeticIds: number[] = []
            for (let c = 0; c < 8; c++) {
              if ((symMask & (1 << c)) === 0) continue
              if (variant.rotationsOnlyCosmetic && c >= 4) continue
              cosmeticIds.push(c)
            }
            // Split subtype weight evenly across cosmetic transforms so symmetric roof/deck props
            // do not inflate 4x-8x against non-cosmetic plain roof slabs.
            const perTransformWeight = variant.weight / Math.max(1, cosmeticIds.length)
            for (let ci = 0; ci < cosmeticIds.length; ci++) {
              const c = cosmeticIds[ci]
              const p = addProto(
                `${sub.def.id}${variant.suffix}__c${c}`,
                perTransformWeight,
                ALL_OPEN_SOCKETS,
                tags,
                false,
                sub.isGround || variant.levelMode === 'ground-only',
                {
                  kind: 'subtype',
                  canonical,
                  subtypeGlobalIndex: subIdx,
                  cosmeticTransform: c as TransformId,
                  isWorldOriented: false,
                  worldTransform: 0,
                  levelMode: variant.levelMode,
                  plainRunStep: variant.plainRunStep ?? 0
                }
              )
              created.push(p)
            }
          } else {
            const p = addProto(
              `${sub.def.id}${variant.suffix}__c0`,
              variant.weight,
              ALL_OPEN_SOCKETS,
              tags,
              false,
              sub.isGround || variant.levelMode === 'ground-only',
              {
                kind: 'subtype',
                canonical,
                subtypeGlobalIndex: subIdx,
                cosmeticTransform: 0,
                isWorldOriented: false,
                worldTransform: 0,
                levelMode: variant.levelMode,
                plainRunStep: variant.plainRunStep ?? 0
              }
            )
            created.push(p)
          }

          for (const b of orbitBytes) {
            const target = byteProtoSetByByte[b]
            for (let i = 0; i < created.length; i++) target.add(created[i])
          }
          if (variant.isUpperWindow) {
            let list = wallWindowProtoIndicesBySub.get(subIdx)
            if (!list) {
              list = []
              wallWindowProtoIndicesBySub.set(subIdx, list)
            }
            for (let i = 0; i < created.length; i++) list.push(created[i])
          }
          if (variant.isMechanical) {
            for (let i = 0; i < created.length; i++) wallMechanicalProtoIndices.push(created[i])
          }
          if (variant.isUpperPlain) {
            for (let i = 0; i < created.length; i++) wallUpperPlainAllProtoIndices.push(created[i])
          }
          if (variant.isUpperPlainFree) {
            for (let i = 0; i < created.length; i++) wallUpperPlainFreeProtoIndices.push(created[i])
          }
          if (variant.isGroundPlain) {
            for (let i = 0; i < created.length; i++) wallGroundPlainAllProtoIndices.push(created[i])
          }
          if (variant.isGroundPlainFree) {
            for (let i = 0; i < created.length; i++) wallGroundPlainFreeProtoIndices.push(created[i])
          }
          if (variant.isStorefront) {
            for (let i = 0; i < created.length; i++) wallStorefrontProtoIndices.push(created[i])
          }
        } else {
          // Emit prototypes for every reachable world TransformId h for bytes in this canonical orbit.
          const protoByWorldT = new Map<TransformId, number>()
          const getOrCreateWorldProto = (worldT: TransformId): number => {
            const existing = protoByWorldT.get(worldT)
            if (existing !== undefined) return existing
            const { k, mirror } = unpackTransformId(worldT)
            const tSockets = transformDetailSockets(variant.sockets, k, mirror)
            const p = addProto(
              `${sub.def.id}${variant.suffix}__t${worldT}`,
              variant.weight,
              tSockets,
              tags,
              false,
              sub.isGround || variant.levelMode === 'ground-only',
              {
                kind: 'subtype',
                canonical,
                subtypeGlobalIndex: subIdx,
                cosmeticTransform: 0,
                isWorldOriented: true,
                worldTransform: worldT,
                levelMode: variant.levelMode,
                plainRunStep: variant.plainRunStep ?? 0
              }
            )
            protoByWorldT.set(worldT, p)
            if (variant.isUpperWindow) {
              let list = wallWindowProtoIndicesBySub.get(subIdx)
              if (!list) {
                list = []
                wallWindowProtoIndicesBySub.set(subIdx, list)
              }
              list.push(p)
            }
            if (variant.isMechanical) {
              wallMechanicalProtoIndices.push(p)
            }
            if (variant.isUpperPlain) {
              wallUpperPlainAllProtoIndices.push(p)
            }
            if (variant.isUpperPlainFree) {
              wallUpperPlainFreeProtoIndices.push(p)
            }
            if (variant.isGroundPlain) {
              wallGroundPlainAllProtoIndices.push(p)
            }
            if (variant.isGroundPlainFree) {
              wallGroundPlainFreeProtoIndices.push(p)
            }
            if (variant.isStorefront) {
              wallStorefrontProtoIndices.push(p)
            }
            return p
          }

          for (const b of orbitBytes) {
            const be = CONFIG_TABLE[b]
            const target = byteProtoSetByByte[b]
            if (variant.allowCosmetic) {
              for (let c = 0; c < 8; c++) {
                if ((symMask & (1 << c)) === 0) continue
                if (variant.rotationsOnlyCosmetic && c >= 4) continue
                target.add(getOrCreateWorldProto(composeTransform(be.transformId, c as TransformId)))
              }
            } else {
              target.add(getOrCreateWorldProto(be.transformId))
            }
          }
        }
      }
    }
  }

  // Map every byte 0..255 to its candidate prototype indices.
  for (let byte = 0; byte < 256; byte++) {
    if (byte === EMPTY_CONFIG_BYTE) {
      byteProtoLists[byte] = [airProtoIndex]
      byteIsTrivial[byte] = 1
      continue
    }
    const entry = CONFIG_TABLE[byte]
    const subIndices = subtypesByCanonical.get(entry.canonical)
    if (!subIndices || subIndices.length === 0 || !canonicalNeedsWfc[entry.canonical]) {
      byteProtoLists[byte] = [neutralProtoIndex]
      byteIsTrivial[byte] = 1
      continue
    }
    const list = [...byteProtoSetByByte[byte]]
    if (list.length === 0) {
      byteProtoLists[byte] = [neutralProtoIndex]
      byteIsTrivial[byte] = 1
    } else {
      byteProtoLists[byte] = list
      byteIsTrivial[byte] = 0
    }
  }

  // Build CompiledTileset bitset tables for WaveFunctionCollapseSolver.
  const protoCount = prototypes.length
  const wordCount = Math.max(1, Math.ceil(protoCount / 32))
  const compatBits = new Uint32Array(6 * protoCount * wordCount)
  const weights = new Float64Array(protoCount)
  const weightLogWeights = new Float64Array(protoCount)
  const fullMask = new Uint32Array(wordCount)
  const airMask = new Uint32Array(wordCount)
  const tagMasks = new Map<string, Uint32Array>()
  const tileMasks = new Map<string, Uint32Array>()

  for (let p = 0; p < protoCount; p++) {
    const proto = prototypes[p]
    weights[p] = proto.weight
    weightLogWeights[p] = proto.weight * Math.log(proto.weight)
    const w = p >>> 5
    const bit = 1 << (p & 31)
    fullMask[w] |= bit
    if (proto.isAir) airMask[w] |= bit

    const tm = new Uint32Array(wordCount)
    tm[w] = bit
    tileMasks.set(proto.tileId, tm)

    for (let ti = 0; ti < proto.tags.length; ti++) {
      const tag = proto.tags[ti]
      let mask = tagMasks.get(tag)
      if (!mask) {
        mask = new Uint32Array(wordCount)
        tagMasks.set(tag, mask)
      }
      mask[w] |= bit
    }
  }

  for (let faceIdx = 0; faceIdx < 6; faceIdx++) {
    const face = FACES[faceIdx]
    const faceOffset = faceIdx * protoCount * wordCount
    for (let p = 0; p < protoCount; p++) {
      const pp = prototypes[p]
      const pm = protoMeta[p]
      const dst = faceOffset + p * wordCount
      for (let q = 0; q < protoCount; q++) {
        if (detailSocketsMatch(face, pp, pm, prototypes[q], protoMeta[q], upCappedSockets, downCappedSockets)) {
          compatBits[dst + (q >>> 5)] |= 1 << (q & 31)
        }
      }
    }
  }

  const wfcManifest: TilesetManifest = {
    name: `${manifest.name ?? 'configset'}-detail`,
    version: manifest.version ?? 1,
    cellSize: manifest.cellSize,
    tiles: tileDefs
  }

  const wfcTileset: CompiledTileset = {
    manifest: wfcManifest,
    prototypes,
    protoCount,
    wordCount,
    compatBits,
    weights,
    weightLogWeights,
    fullMask,
    airMask,
    tagMasks,
    tileMasks,
    protoIndex(tileId: string, rotation): number {
      return protoLookup.get(`${tileId}#${rotation}`) ?? -1
    }
  }

  const byteMasks: Uint32Array[] = new Array(256)
  for (let byte = 0; byte < 256; byte++) {
    const mask = new Uint32Array(wordCount)
    const list = byteProtoLists[byte]
    for (let i = 0; i < list.length; i++) {
      const p = list[i]
      mask[p >>> 5] |= 1 << (p & 31)
    }
    byteMasks[byte] = mask
  }

  const wallWindowProtoMasksBySub = new Map<number, Uint32Array>()
  const wallAllUpperWindowProtoMask = new Uint32Array(wordCount)
  for (const [subIdx, pList] of wallWindowProtoIndicesBySub) {
    const mask = new Uint32Array(wordCount)
    for (let i = 0; i < pList.length; i++) {
      const p = pList[i]
      mask[p >>> 5] |= 1 << (p & 31)
      wallAllUpperWindowProtoMask[p >>> 5] |= 1 << (p & 31)
    }
    wallWindowProtoMasksBySub.set(subIdx, mask)
  }

  const wallMechanicalProtoMask = new Uint32Array(wordCount)
  for (let i = 0; i < wallMechanicalProtoIndices.length; i++) {
    const p = wallMechanicalProtoIndices[i]
    wallMechanicalProtoMask[p >>> 5] |= 1 << (p & 31)
  }

  const wallUpperPlainAllProtoMask = new Uint32Array(wordCount)
  for (let i = 0; i < wallUpperPlainAllProtoIndices.length; i++) {
    const p = wallUpperPlainAllProtoIndices[i]
    wallUpperPlainAllProtoMask[p >>> 5] |= 1 << (p & 31)
  }
  const wallUpperPlainFreeProtoMask = new Uint32Array(wordCount)
  for (let i = 0; i < wallUpperPlainFreeProtoIndices.length; i++) {
    const p = wallUpperPlainFreeProtoIndices[i]
    wallUpperPlainFreeProtoMask[p >>> 5] |= 1 << (p & 31)
  }
  const wallGroundPlainAllProtoMask = new Uint32Array(wordCount)
  for (let i = 0; i < wallGroundPlainAllProtoIndices.length; i++) {
    const p = wallGroundPlainAllProtoIndices[i]
    wallGroundPlainAllProtoMask[p >>> 5] |= 1 << (p & 31)
  }
  const wallGroundPlainFreeProtoMask = new Uint32Array(wordCount)
  for (let i = 0; i < wallGroundPlainFreeProtoIndices.length; i++) {
    const p = wallGroundPlainFreeProtoIndices[i]
    wallGroundPlainFreeProtoMask[p >>> 5] |= 1 << (p & 31)
  }
  const wallStorefrontProtoMask = new Uint32Array(wordCount)
  for (let i = 0; i < wallStorefrontProtoIndices.length; i++) {
    const p = wallStorefrontProtoIndices[i]
    wallStorefrontProtoMask[p >>> 5] |= 1 << (p & 31)
  }

  const solver = new WaveFunctionCollapseSolver(wfcTileset, {
    boundary: {},
    enforceGroundTag: false,
    facadeCoherence: false,
    requireSolidGround: false,
    periodic: [false, false, false]
  })

  const compiled: CompiledConfigSet = {
    manifest,
    subtypes,
    subtypesByCanonical,
    defaultSubtypeByCanonical,
    wfcTileset,
    protoMeta,
    airProtoIndex,
    neutralProtoIndex,
    byteMasks,
    byteIsTrivial,
    solver,
    wallUpperWindowSubtypes,
    wallWindowProtoMasksBySub,
    wallAllUpperWindowProtoMask,
    wallMechanicalProtoMask,
    wallUpperPlainAllProtoMask,
    wallUpperPlainFreeProtoMask,
    wallGroundPlainAllProtoMask,
    wallGroundPlainFreeProtoMask,
    wallStorefrontProtoMask,
    coherenceCompiled: coherence.enabled,
    maxPlainRunCompiled: coherence.maxPlainRun
  }
  if (useCoherenceCache) {
    compiledCoherentCache.set(rawManifest, compiled)
    compiledCoherentCache.set(manifest, compiled)
  } else if (useRawCache) {
    compiledRawCache.set(rawManifest, compiled)
    compiledRawCache.set(manifest, compiled)
  }
  return compiled
}

function popcount8(v: number): number {
  let x = v & 0xff
  let c = 0
  while (x !== 0) {
    x &= x - 1
    c++
  }
  return c
}

function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555)
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

function firstBitIndex(mask: Uint32Array): number {
  for (let w = 0; w < mask.length; w++) {
    const word = mask[w]
    if (word !== 0) return (w << 5) + (31 - Math.clz32(word & -word))
  }
  return -1
}

function countBits(mask: Uint32Array): number {
  let total = 0
  for (let w = 0; w < mask.length; w++) total += popcount32(mask[w])
  return total
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
}

/** Precompute a mask of prototypes matching a tag/category rule. */
function buildRuleFilterMask(
  compiled: CompiledConfigSet,
  rule: {
    readonly requireTags?: readonly string[]
    readonly requireAnyTag?: readonly string[]
    readonly forbidTags?: readonly string[]
    readonly categories?: readonly string[]
  }
): Uint32Array {
  const W = compiled.wfcTileset.wordCount
  const P = compiled.wfcTileset.protoCount
  const mask = new Uint32Array(W)
  const catSet = rule.categories && rule.categories.length > 0 ? new Set(rule.categories) : null

  for (let p = 0; p < P; p++) {
    const meta = compiled.protoMeta[p]
    if (meta.kind !== 'subtype') continue
    const sub = compiled.subtypes[meta.subtypeGlobalIndex]
    if (catSet && !catSet.has(sub.def.category)) continue
    if (rule.requireTags) {
      let ok = true
      for (let i = 0; i < rule.requireTags.length; i++) {
        if (!sub.tagSet.has(rule.requireTags[i])) {
          ok = false
          break
        }
      }
      if (!ok) continue
    }
    if (rule.requireAnyTag && rule.requireAnyTag.length > 0) {
      let any = false
      for (let i = 0; i < rule.requireAnyTag.length; i++) {
        if (sub.tagSet.has(rule.requireAnyTag[i])) {
          any = true
          break
        }
      }
      if (!any) continue
    }
    if (rule.forbidTags) {
      let bad = false
      for (let i = 0; i < rule.forbidTags.length; i++) {
        if (sub.tagSet.has(rule.forbidTags[i])) {
          bad = true
          break
        }
      }
      if (bad) continue
    }
    mask[p >>> 5] |= 1 << (p & 31)
  }
  return mask
}

/** Precompute allowed prototype mask for a given global Y level (`levels` + `enforceGroundTag` + `levelMode`). */
function buildGlobalYMask(
  compiled: CompiledConfigSet,
  globalY: number,
  enforceGroundTag: boolean,
  enforceLevelRoles: boolean
): Uint32Array {
  const W = compiled.wfcTileset.wordCount
  const P = compiled.wfcTileset.protoCount
  const mask = new Uint32Array(W)
  for (let p = 0; p < P; p++) {
    const meta = compiled.protoMeta[p]
    if (meta.kind !== 'subtype') {
      mask[p >>> 5] |= 1 << (p & 31)
      continue
    }
    if (enforceLevelRoles) {
      if (meta.levelMode === 'ground-only' && globalY > 0) continue
      if (meta.levelMode === 'upper-only' && globalY === 0) continue
    }
    const sub = compiled.subtypes[meta.subtypeGlobalIndex]
    const levels = sub.def.levels
    if (levels) {
      if (levels.min !== undefined && globalY < levels.min) continue
      if (levels.max !== undefined && globalY > levels.max) continue
    }
    if (enforceGroundTag && sub.isGround && levels?.max === undefined && globalY > 0) continue
    mask[p >>> 5] |= 1 << (p & 31)
  }
  return mask
}

/** Return world `[dx, dz]` step pointing toward the local `nx` (preceding) face of a straight wall byte. */
function wallLocalNxStep(byte: number): readonly [number, number] {
  const { k, mirror } = CONFIG_TABLE[byte]
  const probe = transformDetailSockets({ px: 'P', nx: 'N', pz: 'O', nz: 'O', py: 'O', ny: 'O' }, k, mirror)
  if (probe.nx === 'N') return [-1, 0]
  if (probe.px === 'N') return [1, 0]
  if (probe.nz === 'N') return [0, -1]
  return [0, 1]
}

/** Find the prototype index matching an existing solved spot `(byte, subtypeIdx, transformId, globalY)` for pinning neighbors. */
function findPrototypeForSolvedSpot(
  compiled: CompiledConfigSet,
  byte: number,
  subtypeIdx: number,
  transformId: TransformId,
  globalY: number,
  isReserved: boolean,
  preferredRunStep = 0
): number {
  if (isReserved) return compiled.neutralProtoIndex
  if (byte === EMPTY_CONFIG_BYTE) return compiled.airProtoIndex
  if (compiled.byteIsTrivial[byte] === 1 || subtypeIdx < 0) return compiled.neutralProtoIndex

  const mask = compiled.byteMasks[byte]
  const entry = CONFIG_TABLE[byte]
  const levelMatches = (mode: PrototypeLevelMode): boolean =>
    mode === 'any' || (mode === 'ground-only' ? globalY === 0 : globalY > 0)

  let fallbackExactNoStep = -1
  let fallbackTransformMatch = -1
  let fallbackSubtypeMatch = -1

  for (let w = 0; w < mask.length; w++) {
    let v = mask[w]
    const base = w << 5
    while (v !== 0) {
      const lsb = v & -v
      const bit = 31 - Math.clz32(lsb)
      v ^= lsb
      const p = base + bit
      const meta = compiled.protoMeta[p]
      if (meta.kind !== 'subtype' || meta.subtypeGlobalIndex !== subtypeIdx) continue
      const resolvedT = meta.isWorldOriented
        ? meta.worldTransform
        : composeTransform(entry.transformId, meta.cosmeticTransform)
      const lvlOk = levelMatches(meta.levelMode)
      if (resolvedT === transformId && lvlOk) {
        if (preferredRunStep === 0 || meta.plainRunStep === preferredRunStep) return p
        if (fallbackExactNoStep < 0) fallbackExactNoStep = p
      }
      if (resolvedT === transformId && fallbackTransformMatch < 0) fallbackTransformMatch = p
      if (lvlOk && fallbackSubtypeMatch < 0) fallbackSubtypeMatch = p
    }
  }
  if (fallbackExactNoStep >= 0) return fallbackExactNoStep
  if (fallbackTransformMatch >= 0) return fallbackTransformMatch
  if (fallbackSubtypeMatch >= 0) return fallbackSubtypeMatch
  return compiled.neutralProtoIndex
}

/** Resolve a collapsed prototype index at spot `byte` into `(subtypeGlobalIndex, worldTransformId)`. */
function resolvePrototypeToSpot(
  compiled: CompiledConfigSet,
  byte: number,
  protoIdx: number,
  isReserved: boolean
): { readonly subtypeIdx: number; readonly transformId: TransformId } {
  if (isReserved || byte === EMPTY_CONFIG_BYTE) {
    return { subtypeIdx: -1, transformId: 0 }
  }
  const entry = CONFIG_TABLE[byte]
  const meta = compiled.protoMeta[protoIdx]
  if (!meta || meta.kind !== 'subtype') {
    const defIdx = compiled.defaultSubtypeByCanonical[entry.canonical]
    if (defIdx < 0 || compiled.subtypes[defIdx].def.mesh === null) {
      return { subtypeIdx: -1, transformId: entry.transformId }
    }
    return { subtypeIdx: defIdx, transformId: entry.transformId }
  }
  const sub = compiled.subtypes[meta.subtypeGlobalIndex]
  const transformId = meta.isWorldOriented
    ? meta.worldTransform
    : composeTransform(entry.transformId, meta.cosmeticTransform)
  if (sub.def.mesh === null) {
    return { subtypeIdx: -1, transformId }
  }
  return { subtypeIdx: meta.subtypeGlobalIndex, transformId }
}

interface PreparedRule {
  readonly mask: Uint32Array
  readonly minX: number
  readonly minY: number
  readonly minZ: number
  readonly maxX: number
  readonly maxY: number
  readonly maxZ: number
  readonly facing?: readonly HorizontalFace[]
  readonly predicate?: (x: number, y: number, z: number, byte: number) => boolean
  readonly strict: boolean
}

function prepareRules(compiled: CompiledConfigSet, spotDims: Vec3, options: DetailSolveOptions): PreparedRule[] {
  const [sx, sy, sz] = spotDims
  const out: PreparedRule[] = []

  if (options.levelRules) {
    for (const rule of options.levelRules) {
      out.push({
        mask: buildRuleFilterMask(compiled, rule),
        minX: 0,
        minY: Math.max(0, rule.minY ?? 0),
        minZ: 0,
        maxX: sx - 1,
        maxY: Math.min(sy - 1, rule.maxY ?? sy - 1),
        maxZ: sz - 1,
        strict: false
      })
    }
  }

  if (options.regionRules) {
    for (const rule of options.regionRules) {
      out.push({
        mask: buildRuleFilterMask(compiled, rule),
        minX: rule.min ? Math.max(0, Math.floor(rule.min[0])) : 0,
        minY: rule.min ? Math.max(0, Math.floor(rule.min[1])) : 0,
        minZ: rule.min ? Math.max(0, Math.floor(rule.min[2])) : 0,
        maxX: rule.max ? Math.min(sx - 1, Math.floor(rule.max[0])) : sx - 1,
        maxY: rule.max ? Math.min(sy - 1, Math.floor(rule.max[1])) : sy - 1,
        maxZ: rule.max ? Math.min(sz - 1, Math.floor(rule.max[2])) : sz - 1,
        facing: rule.facing,
        predicate: rule.predicate,
        strict: rule.filterMode === 'strict'
      })
    }
  }

  return out
}

interface SubgridSolveOutcome {
  readonly status: SynthesisStatus
  readonly steps: number
  readonly backtracks: number
  readonly restarts: number
  readonly preCollapsedSpots: number
  readonly wfcSpots: number
}

/** Pick the single unified upper-floor window subtype index for a facade plane `(byte, plane)` and floor `gy`. */
function chooseFacadeFloorWindowSubtype(
  compiled: CompiledConfigSet,
  globalSeed: number,
  byte: number,
  gx: number,
  gy: number,
  gz: number
): number {
  const wins = compiled.wallUpperWindowSubtypes
  const count = wins.length
  if (count === 0) return -1
  if (count === 1) return wins[0]
  // Facade plane coordinate: constant Z for +Z/-Z walls (0x33/0xCC), constant X for +X/-X walls (0x55/0xAA).
  const plane = byte === 0x33 || byte === 0xcc ? gz : gx
  const facadeHash = hashSeed(globalSeed, byte, plane, 0x46414341)
  const primaryPos = facadeHash % count
  const tierPos = (facadeHash + 1) % count
  // Classical elevation tiering: piano nobile (y === 1) gets `tierPos`, upper shaft (y >= 2) shares `primaryPos`.
  return wins[gy === 1 ? tierPos : primaryPos]
}

/**
 * Solve detail WFC over `solveBounds` (inclusive) with an optional 1-spot pinned neighbor halo.
 * Reads bytes from `spotBytes` and `reservedSpots`, reads pinned neighbors from `subtypeIndices`/`transformIds`,
 * and writes solved spots inside `solveBounds` back into `subtypeIndices`/`transformIds`.
 */
function isLoadingDockMultiBlock(def: { readonly id: string; readonly tags?: readonly string[] }): boolean {
  const tags = def.tags ?? []
  return tags.includes('industrial') || tags.includes('loading') || def.id.toLowerCase().includes('loading_dock')
}

function collectLoadingDockFacadeKeys(
  placements: readonly MultiBlockPlacement[],
  spotDims: Vec3,
  spotBytes: Uint8Array
): Set<string> {
  const keys = new Set<string>()
  const [sx, , sz] = spotDims
  for (let i = 0; i < placements.length; i++) {
    const mb = placements[i]
    if (!isLoadingDockMultiBlock(mb)) continue
    for (let dy = 0; dy < mb.spotSize[1]; dy++) {
      const y = mb.anchor[1] + dy
      if (y !== 0) continue
      for (let dz = 0; dz < mb.spotSize[2]; dz++) {
        const z = mb.anchor[2] + dz
        for (let dx = 0; dx < mb.spotSize[0]; dx++) {
          const x = mb.anchor[0] + dx
          const byte = spotBytes[x + sx * (z + sz * y)]
          if (byte === 0x33 || byte === 0xcc) {
            keys.add(`${byte}:${z}`)
          } else if (byte === 0x55 || byte === 0xaa) {
            keys.add(`${byte}:${x}`)
          }
        }
      }
    }
  }
  return keys
}

function solveDetailRegion(
  compiled: CompiledConfigSet,
  spotDims: Vec3,
  spotBytes: Uint8Array,
  reservedSpots: Uint8Array,
  subtypeIndices: Int16Array,
  transformIds: Uint8Array,
  solvedMask: Uint8Array,
  solveBounds: VolumeBounds,
  yMasks: readonly Uint32Array[],
  preparedRules: readonly PreparedRule[],
  coherence: ResolvedFacadeCoherence,
  globalSeed: number,
  seed: number,
  maxBacktracks: number,
  maxRestarts: number,
  pinSolvedHalo: boolean,
  loadingDockFacadeKeys?: ReadonlySet<string>
): SubgridSolveOutcome {
  const [sx, sy, sz] = spotDims
  const W = compiled.wfcTileset.wordCount

  const sMinX = Math.max(0, solveBounds.min[0])
  const sMinY = Math.max(0, solveBounds.min[1])
  const sMinZ = Math.max(0, solveBounds.min[2])
  const sMaxX = Math.min(sx - 1, solveBounds.max[0])
  const sMaxY = Math.min(sy - 1, solveBounds.max[1])
  const sMaxZ = Math.min(sz - 1, solveBounds.max[2])

  if (sMinX > sMaxX || sMinY > sMaxY || sMinZ > sMaxZ) {
    return { status: 'solved', steps: 0, backtracks: 0, restarts: 0, preCollapsedSpots: 0, wfcSpots: 0 }
  }

  const hMinX = pinSolvedHalo ? Math.max(0, sMinX - 1) : sMinX
  const hMinY = pinSolvedHalo ? Math.max(0, sMinY - 1) : sMinY
  const hMinZ = pinSolvedHalo ? Math.max(0, sMinZ - 1) : sMinZ
  const hMaxX = pinSolvedHalo ? Math.min(sx - 1, sMaxX + 1) : sMaxX
  const hMaxY = pinSolvedHalo ? Math.min(sy - 1, sMaxY + 1) : sMaxY
  const hMaxZ = pinSolvedHalo ? Math.min(sz - 1, sMaxZ + 1) : sMaxZ

  const lxSize = hMaxX - hMinX + 1
  const lySize = hMaxY - hMinY + 1
  const lzSize = hMaxZ - hMinZ + 1
  const subCellCount = lxSize * lySize * lzSize

  // Build candidate masks for every cell in the halo subgrid first so we can:
  // 1) detect all-pre-collapsed chunks and skip WaveFunctionCollapseSolver completely,
  // 2) pass a zero-allocation domain-builder constraint into WaveFunctionCollapseSolver.
  const cellMasks = new Uint32Array(subCellCount * W)
  const cellSingleProto = new Int32Array(subCellCount).fill(-1)
  const scratch = new Uint32Array(W)
  let choiceCount = 0
  let preCollapsedCount = 0

  for (let ly = 0; ly < lySize; ly++) {
    const gy = hMinY + ly
    const yMask = yMasks[gy]
    for (let lz = 0; lz < lzSize; lz++) {
      const gz = hMinZ + lz
      const rowBase = sx * (gz + sz * gy)
      for (let lx = 0; lx < lxSize; lx++) {
        const gx = hMinX + lx
        const gIdx = gx + rowBase
        const lIdx = lx + lxSize * (lz + lzSize * ly)
        const off = lIdx * W
        const byte = spotBytes[gIdx]
        const isRes = reservedSpots[gIdx] !== 0
        const isHalo = gx < sMinX || gx > sMaxX || gy < sMinY || gy > sMaxY || gz < sMinZ || gz > sMaxZ

        if (isHalo) {
          if (solvedMask[gIdx] !== 0) {
            let runStep = 0
            if (
              compiled.maxPlainRunCompiled > 0 &&
              !isRes &&
              CONFIG_TABLE[byte].canonical === WALL_CONFIG_BYTE &&
              subtypeIndices[gIdx] >= 0
            ) {
              const role = classifyWallSubtypeRole(compiled.subtypes[subtypeIndices[gIdx]])
              const isPlainHere = gy >= 1 ? role === 'plain' : role === 'ground_plinth' || role === 'plain'
              if (isPlainHere) {
                const [ndx, ndz] = wallLocalNxStep(byte)
                let step = 1
                let px = gx + ndx
                let pz = gz + ndz
                while (step < compiled.maxPlainRunCompiled && px >= 0 && px < sx && pz >= 0 && pz < sz) {
                  const pIdx = px + sx * (pz + sz * gy)
                  if (
                    solvedMask[pIdx] === 0 ||
                    reservedSpots[pIdx] !== 0 ||
                    spotBytes[pIdx] !== byte ||
                    subtypeIndices[pIdx] < 0
                  ) {
                    break
                  }
                  const pRole = classifyWallSubtypeRole(compiled.subtypes[subtypeIndices[pIdx]])
                  const prevPlain = gy >= 1 ? pRole === 'plain' : pRole === 'ground_plinth' || pRole === 'plain'
                  if (!prevPlain) break
                  step++
                  px += ndx
                  pz += ndz
                }
                runStep = step
              }
            }
            const p = findPrototypeForSolvedSpot(
              compiled,
              byte,
              subtypeIndices[gIdx],
              transformIds[gIdx] as TransformId,
              gy,
              isRes,
              runStep
            )
            cellSingleProto[lIdx] = p
            cellMasks[off + (p >>> 5)] = 1 << (p & 31)
          } else {
            // Unsolved outer neighbor (e.g. future chunk): leave unconstrained by neutral/byte mask.
            if (isRes) {
              const p = compiled.neutralProtoIndex
              cellSingleProto[lIdx] = p
              cellMasks[off + (p >>> 5)] = 1 << (p & 31)
            } else {
              const bm = compiled.byteMasks[byte]
              for (let w = 0; w < W; w++) cellMasks[off + w] = bm[w] & yMask[w]
              const c = countBits(cellMasks.subarray(off, off + W))
              if (c === 1) cellSingleProto[lIdx] = firstBitIndex(cellMasks.subarray(off, off + W))
              else if (c === 0) {
                for (let w = 0; w < W; w++) cellMasks[off + w] = bm[w]
              }
            }
          }
          continue
        }

        if (isRes) {
          const p = compiled.neutralProtoIndex
          cellSingleProto[lIdx] = p
          cellMasks[off + (p >>> 5)] = 1 << (p & 31)
          preCollapsedCount++
          continue
        }

        if (byte === EMPTY_CONFIG_BYTE) {
          const p = compiled.airProtoIndex
          cellSingleProto[lIdx] = p
          cellMasks[off + (p >>> 5)] = 1 << (p & 31)
          preCollapsedCount++
          continue
        }

        if (compiled.byteIsTrivial[byte] === 1) {
          const p = compiled.neutralProtoIndex
          cellSingleProto[lIdx] = p
          cellMasks[off + (p >>> 5)] = 1 << (p & 31)
          preCollapsedCount++
          continue
        }

        const bm = compiled.byteMasks[byte]
        let any = 0
        for (let w = 0; w < W; w++) {
          const m = bm[w] & yMask[w]
          cellMasks[off + w] = m
          any |= m
        }

        // Apply active level/region rules.
        for (let ri = 0; ri < preparedRules.length && any !== 0; ri++) {
          const rule = preparedRules[ri]
          if (
            gx < rule.minX ||
            gx > rule.maxX ||
            gy < rule.minY ||
            gy > rule.maxY ||
            gz < rule.minZ ||
            gz > rule.maxZ
          ) {
            continue
          }
          if (rule.facing && !rule.facing.some((f) => spotByteFacesDirection(byte, f))) continue
          if (rule.predicate && !rule.predicate(gx, gy, gz, byte)) continue

          let nextAny = 0
          for (let w = 0; w < W; w++) {
            const m = cellMasks[off + w] & rule.mask[w]
            scratch[w] = m
            nextAny |= m
          }
          if (nextAny !== 0) {
            for (let w = 0; w < W; w++) cellMasks[off + w] = scratch[w]
            any = nextAny
          } else if (rule.strict) {
            return {
              status: 'contradiction',
              steps: 0,
              backtracks: 0,
              restarts: 0,
              preCollapsedSpots: preCollapsedCount,
              wfcSpots: choiceCount
            }
          }
        }

        // Apply architectural facade coherence domain restrictions on straight walls (`00110011` orbit):
        // 1) Unify upper-floor window subtype (and sill height) across every floor of each facade run.
        // 2) Keep louvered mechanical vents / service ladders off primary street facades (+Z / +X) unless requested.
        // 3) Strip unconstrained plain-wall fallback whenever a window/feature variant is placeable at this spot.
        if (coherence.enabled && any !== 0 && CONFIG_TABLE[byte].canonical === WALL_CONFIG_BYTE) {
          if (gy >= 1) {
            if (coherence.unifyFloorWindows && compiled.wallUpperWindowSubtypes.length > 1) {
              const chosenWinSub = chooseFacadeFloorWindowSubtype(compiled, globalSeed, byte, gx, gy, gz)
              const keepWinMask = compiled.wallWindowProtoMasksBySub.get(chosenWinSub)
              if (keepWinMask) {
                const allWin = compiled.wallAllUpperWindowProtoMask
                let nextAny = 0
                for (let w = 0; w < W; w++) {
                  const m = cellMasks[off + w] & (~allWin[w] | keepWinMask[w])
                  scratch[w] = m
                  nextAny |= m
                }
                if (nextAny !== 0) {
                  for (let w = 0; w < W; w++) cellMasks[off + w] = scratch[w]
                  any = nextAny
                }
              }
            }

            if (coherence.suppressMixedLouvers && (byte === 0x33 || byte === 0x55)) {
              const mechMask = compiled.wallMechanicalProtoMask
              let nextAny = 0
              for (let w = 0; w < W; w++) {
                const m = cellMasks[off + w] & ~mechMask[w]
                scratch[w] = m
                nextAny |= m
              }
              if (nextAny !== 0) {
                for (let w = 0; w < W; w++) cellMasks[off + w] = scratch[w]
                any = nextAny
              }
            }

            if (coherence.maxPlainRun > 0) {
              let hasNonPlain = 0
              for (let w = 0; w < W; w++) {
                hasNonPlain |= cellMasks[off + w] & ~compiled.wallUpperPlainAllProtoMask[w]
              }
              if (hasNonPlain !== 0) {
                let nextAny = 0
                for (let w = 0; w < W; w++) {
                  const m = cellMasks[off + w] & ~compiled.wallUpperPlainFreeProtoMask[w]
                  scratch[w] = m
                  nextAny |= m
                }
                if (nextAny !== 0) {
                  for (let w = 0; w < W; w++) cellMasks[off + w] = scratch[w]
                  any = nextAny
                }
              }
            }
          } else {
            if (coherence.continuousStorefronts && loadingDockFacadeKeys && loadingDockFacadeKeys.size > 0) {
              const plane = byte === 0x33 || byte === 0xcc ? gz : gx
              if (loadingDockFacadeKeys.has(`${byte}:${plane}`)) {
                let nextAny = 0
                for (let w = 0; w < W; w++) {
                  const m = cellMasks[off + w] & ~compiled.wallStorefrontProtoMask[w]
                  scratch[w] = m
                  nextAny |= m
                }
                if (nextAny !== 0) {
                  for (let w = 0; w < W; w++) cellMasks[off + w] = scratch[w]
                  any = nextAny
                }
              }
            }
            if (coherence.maxPlainRun > 0) {
              let hasNonPlain = 0
              for (let w = 0; w < W; w++) {
                hasNonPlain |= cellMasks[off + w] & ~compiled.wallGroundPlainAllProtoMask[w]
              }
              if (hasNonPlain !== 0) {
                let nextAny = 0
                for (let w = 0; w < W; w++) {
                  const m = cellMasks[off + w] & ~compiled.wallGroundPlainFreeProtoMask[w]
                  scratch[w] = m
                  nextAny |= m
                }
                if (nextAny !== 0) {
                  for (let w = 0; w < W; w++) cellMasks[off + w] = scratch[w]
                  any = nextAny
                }
              }
            }
          }
        }

        if (any === 0) {
          return {
            status: 'contradiction',
            steps: 0,
            backtracks: 0,
            restarts: 0,
            preCollapsedSpots: preCollapsedCount,
            wfcSpots: choiceCount
          }
        }

        const slice = cellMasks.subarray(off, off + W)
        const c = countBits(slice)
        if (c === 1) {
          cellSingleProto[lIdx] = firstBitIndex(slice)
          preCollapsedCount++
        } else {
          choiceCount++
        }
      }
    }
  }

  // Guarantee every unreserved straight-wall exterior facade run (including 1-bay and 2-bay runs)
  // gets at least one genuine window, storefront, or entrance per floor, picking the same coordinate-invariant
  // column across upper floors so vertical column stacking stays aligned without contradictions.
  if (coherence.enabled && coherence.maxPlainRun > 0) {
    const wallBytes: readonly number[] = [0x33, 0xcc, 0x55, 0xaa]
    for (let gy = sMinY; gy <= sMaxY; gy++) {
      const ly = gy - hMinY
      const plainAllMask = gy >= 1 ? compiled.wallUpperPlainAllProtoMask : compiled.wallGroundPlainAllProtoMask
      const mechMask = compiled.wallMechanicalProtoMask
      for (let bi = 0; bi < wallBytes.length; bi++) {
        const byte = wallBytes[bi]
        const alongX = byte === 0x33 || byte === 0xcc
        const oMin = alongX ? sMinZ : sMinX
        const oMax = alongX ? sMaxZ : sMaxX
        const innerMax = alongX ? sx : sz

        for (let plane = oMin; plane <= oMax; plane++) {
          let i = 0
          while (i < innerMax) {
            const x0 = alongX ? i : plane
            const z0 = alongX ? plane : i
            if (spotBytes[x0 + sx * (z0 + sz * gy)] !== byte) {
              i++
              continue
            }
            const runStart = i
            let hasReserved = false
            while (i < innerMax) {
              const cx = alongX ? i : plane
              const cz = alongX ? plane : i
              const gIdx = cx + sx * (cz + sz * gy)
              if (spotBytes[gIdx] !== byte) break
              if (reservedSpots[gIdx] !== 0) hasReserved = true
              i++
            }
            const runEnd = i - 1
            if (hasReserved || runEnd < runStart) continue

            // Pick the column with minimum deterministic hash (independent of gy for upper vertical stacking).
            let bestCol = runStart
            let bestHash = 0xffffffff
            for (let col = runStart; col <= runEnd; col++) {
              const h = hashSeed(globalSeed, byte, plane, col, gy === 0 ? 0x474f5045 : 0x554f5045)
              if (h < bestHash) {
                bestHash = h
                bestCol = col
              }
            }

            const gx = alongX ? bestCol : plane
            const gz = alongX ? plane : bestCol
            if (gx < sMinX || gx > sMaxX || gz < sMinZ || gz > sMaxZ) continue
            const lx = gx - hMinX
            const lz = gz - hMinZ
            const lIdx = lx + lxSize * (lz + lzSize * ly)
            const off = lIdx * W
            const wasSingle = cellSingleProto[lIdx] >= 0

            let nextAny = 0
            for (let w = 0; w < W; w++) {
              const m = cellMasks[off + w] & ~(plainAllMask[w] | mechMask[w])
              scratch[w] = m
              nextAny |= m
            }
            if (nextAny !== 0) {
              for (let w = 0; w < W; w++) cellMasks[off + w] = scratch[w]
              const c = countBits(cellMasks.subarray(off, off + W))
              if (c === 1 && !wasSingle) {
                cellSingleProto[lIdx] = firstBitIndex(cellMasks.subarray(off, off + W))
                choiceCount--
                preCollapsedCount++
              } else if (c === 1 && wasSingle) {
                cellSingleProto[lIdx] = firstBitIndex(cellMasks.subarray(off, off + W))
              }
            }
          }
        }
      }
    }
  }

  // Fast path: every interior spot is already pre-collapsed (0 WFC choices needed!).
  if (choiceCount === 0) {
    for (let gy = sMinY; gy <= sMaxY; gy++) {
      const ly = gy - hMinY
      for (let gz = sMinZ; gz <= sMaxZ; gz++) {
        const lz = gz - hMinZ
        const gRow = sx * (gz + sz * gy)
        const lRow = lxSize * (lz + lzSize * ly)
        for (let gx = sMinX; gx <= sMaxX; gx++) {
          const gIdx = gx + gRow
          const lIdx = gx - hMinX + lRow
          const p = cellSingleProto[lIdx]
          const resolved = resolvePrototypeToSpot(compiled, spotBytes[gIdx], p, reservedSpots[gIdx] !== 0)
          subtypeIndices[gIdx] = resolved.subtypeIdx
          transformIds[gIdx] = resolved.transformId
          solvedMask[gIdx] = 1
        }
      }
    }
    return {
      status: 'solved',
      steps: 0,
      backtracks: 0,
      restarts: 0,
      preCollapsedSpots: preCollapsedCount,
      wfcSpots: 0
    }
  }

  // Domain-builder adapter constraint feeding ticket 42's WaveFunctionCollapseSolver.
  const domainAdapter: SynthesisConstraint<WFCConstraintContext> = {
    name: 'volume-detail-domain-builder',
    apply(ctx: WFCConstraintContext): boolean {
      const tempMask = new Uint32Array(W)
      for (let ly = 0; ly < lySize; ly++) {
        for (let lz = 0; lz < lzSize; lz++) {
          for (let lx = 0; lx < lxSize; lx++) {
            const lIdx = lx + lxSize * (lz + lzSize * ly)
            const single = cellSingleProto[lIdx]
            if (single >= 0) {
              const proto = compiled.wfcTileset.prototypes[single]
              if (!ctx.pinCell(lx, ly, lz, proto.tileId, 0)) return false
            } else {
              const off = lIdx * W
              for (let w = 0; w < W; w++) tempMask[w] = cellMasks[off + w]
              if (!ctx.restrictCellMask(lx, ly, lz, tempMask)) return false
            }
          }
        }
      }
      return true
    }
  }

  const res = compiled.solver.solve({
    seed,
    size: [lxSize, lySize, lzSize],
    recovery: 'hybrid',
    maxBacktracks,
    maxRestarts,
    boundary: {},
    enforceGroundTag: false,
    requireSolidGround: false,
    periodic: [false, false, false],
    fixedCells: [],
    levelRules: [],
    regionRules: [],
    footprint: undefined,
    includeAirPlacements: false,
    customConstraints: [domainAdapter]
  })

  if (res.status !== 'solved') {
    return {
      status: res.status,
      steps: res.stats.steps,
      backtracks: res.stats.backtracks,
      restarts: res.stats.restarts,
      preCollapsedSpots: preCollapsedCount,
      wfcSpots: choiceCount
    }
  }

  // Write collapsed interior spots back into the solution buffers.
  const grid = res.payload
  for (let gy = sMinY; gy <= sMaxY; gy++) {
    const ly = gy - hMinY
    for (let gz = sMinZ; gz <= sMaxZ; gz++) {
      const lz = gz - hMinZ
      const gRow = sx * (gz + sz * gy)
      for (let gx = sMinX; gx <= sMaxX; gx++) {
        const gIdx = gx + gRow
        const cell = grid.get(gx - hMinX, ly, gz - hMinZ)
        const p = cell ? compiled.wfcTileset.protoIndex(cell.tileId, cell.rotation) : compiled.neutralProtoIndex
        const resolved = resolvePrototypeToSpot(compiled, spotBytes[gIdx], p, reservedSpots[gIdx] !== 0)
        subtypeIndices[gIdx] = resolved.subtypeIdx
        transformIds[gIdx] = resolved.transformId
        solvedMask[gIdx] = 1
      }
    }
  }

  return {
    status: 'solved',
    steps: res.stats.steps,
    backtracks: res.stats.backtracks,
    restarts: res.stats.restarts,
    preCollapsedSpots: preCollapsedCount,
    wfcSpots: choiceCount
  }
}

/** Compute deterministic per-instance visual attributes (subtle architectural tint, wear, emission) for a spot. */
function computeInstanceAttributes(
  seed: number,
  x: number,
  y: number,
  z: number,
  tags: readonly string[] | undefined,
  litWindowRatio: number
): {
  readonly tintR: number
  readonly tintG: number
  readonly tintB: number
  readonly wear: number
  readonly emission: number
} {
  const h = hashSeed(seed, x, y, z)
  const u1 = ((h & 0xffff) / 0xffff) * 2 - 1 // [-1, 1]
  const u2 = ((h >>> 16) & 0xff) / 0xff // [0, 1]
  const u3 = ((h >>> 24) & 0xff) / 0xff // [0, 1]

  // Tight neutral limestone/concrete variation (zero cartoon colour shifts).
  const tone = 0.98 + u1 * 0.045
  const warmShift = (u2 - 0.5) * 0.025
  const tintR = Math.round((tone + warmShift) * 1000) / 1000
  const tintG = Math.round(tone * 1000) / 1000
  const tintB = Math.round((tone - warmShift) * 1000) / 1000

  // Slightly higher weathering near ground level and exposed upper rooflines.
  const groundBoost = y === 0 ? 0.16 : 0
  const wear = Math.round(Math.min(1, 0.08 + u2 * 0.28 + groundBoost) * 1000) / 1000

  const isWindowed =
    tags !== undefined &&
    (tags.includes('window') || tags.includes('storefront') || tags.includes('balcony') || tags.includes('skylight'))
  const emission =
    isWindowed && u3 < litWindowRatio
      ? Math.round((0.35 + (u3 / Math.max(0.01, litWindowRatio)) * 0.45) * 1000) / 1000
      : 0

  return { tintR, tintG, tintB, wear, emission }
}

/**
 * Convert a {@link DetailSolution} into generator-agnostic {@link SynthesisPlacement} items ready for
 * {@link InstancedSynthesisView} or {@link VolumeInstancedView}.
 */
export function detailSolutionToPlacements(
  solution: DetailSolution,
  compiled: CompiledConfigSet,
  options: DetailSolveOptions = {},
  spotBounds?: VolumeBounds
): SynthesisPlacement[] {
  const [sx, sy, sz] = solution.spotDims
  const [cellX, cellY, cellZ] = compiled.manifest.cellSize
  const origin = options.origin ?? [0, 0, 0]
  const center = options.centerFootprint ?? true
  const seed = options.seed ?? 1
  const includeAttrs = options.includeInstanceAttributes ?? true
  const litRatio = options.litWindowRatio ?? 0.35
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE

  const offsetX = origin[0] - (center ? ((sx - 1) * cellX) / 2 : 0)
  const offsetY = origin[1]
  const offsetZ = origin[2] - (center ? ((sz - 1) * cellZ) / 2 : 0)

  const x0 = spotBounds ? Math.max(0, spotBounds.min[0]) : 0
  const y0 = spotBounds ? Math.max(0, spotBounds.min[1]) : 0
  const z0 = spotBounds ? Math.max(0, spotBounds.min[2]) : 0
  const x1 = spotBounds ? Math.min(sx - 1, spotBounds.max[0]) : sx - 1
  const y1 = spotBounds ? Math.min(sy - 1, spotBounds.max[1]) : sy - 1
  const z1 = spotBounds ? Math.min(sz - 1, spotBounds.max[2]) : sz - 1

  const placements: SynthesisPlacement[] = []

  for (let y = y0; y <= y1; y++) {
    const cy = Math.floor(y / chunkSize[1])
    for (let z = z0; z <= z1; z++) {
      const cz = Math.floor(z / chunkSize[2])
      const rowBase = sx * (z + sz * y)
      for (let x = x0; x <= x1; x++) {
        const idx = x + rowBase
        if (solution.reservedSpots[idx] !== 0) continue
        const subIdx = solution.subtypeIndices[idx]
        if (subIdx < 0) continue
        const sub = compiled.subtypes[subIdx]
        if (sub.def.mesh === null) continue

        const tId = solution.transformIds[idx] as TransformId
        const { k, mirror } = unpackTransformId(tId)
        const { rotation, scale } = transformIdToEulerAndScale(tId)
        const byte = solution.spotBytes[idx]
        const cx = Math.floor(x / chunkSize[0])

        const meta: Record<string, number | string> = {
          spotX: x,
          spotY: y,
          spotZ: z,
          byte,
          canonical: sub.canonical,
          transformId: tId,
          k,
          mirror: mirror ? 1 : 0,
          chunkX: cx,
          chunkY: cy,
          chunkZ: cz
        }
        if (includeAttrs) {
          const attrs = computeInstanceAttributes(seed, x, y, z, sub.def.tags, litRatio)
          meta.tintR = attrs.tintR
          meta.tintG = attrs.tintG
          meta.tintB = attrs.tintB
          meta.wear = attrs.wear
          meta.emission = attrs.emission
        }

        placements.push({
          assetId: sub.def.id,
          position: [offsetX + x * cellX, offsetY + y * cellY, offsetZ + z * cellZ],
          rotation,
          scale,
          tags: sub.def.tags,
          meta
        })
      }
    }
  }

  for (let i = 0; i < solution.multiBlockPlacements.length; i++) {
    const mb = solution.multiBlockPlacements[i]
    const [ax, ay, az] = mb.anchor
    if (ax < x0 || ax > x1 || ay < y0 || ay > y1 || az < z0 || az > z1) continue
    const basePlacement = multiBlockToSynthesisPlacement(mb, solution.spotDims, compiled.manifest.cellSize, {
      origin,
      centerFootprint: center
    })
    if (includeAttrs) {
      const attrs = computeInstanceAttributes(seed, ax, ay, az, mb.tags, litRatio)
      placements.push({
        ...basePlacement,
        meta: {
          ...basePlacement.meta,
          chunkX: Math.floor(ax / chunkSize[0]),
          chunkY: Math.floor(ay / chunkSize[1]),
          chunkZ: Math.floor(az / chunkSize[2]),
          tintR: attrs.tintR,
          tintG: attrs.tintG,
          tintB: attrs.tintB,
          wear: attrs.wear,
          emission: attrs.emission
        }
      })
    } else {
      placements.push(basePlacement)
    }
  }

  return placements
}

/**
 * Partition a solved {@link DetailSolution} into `chunkSize` (default `16×8×16`) spatial {@link VolumeChunk}s.
 * Empty chunks (zero placements) are omitted.
 */
export function buildVolumeChunks(
  solution: DetailSolution,
  compiled: CompiledConfigSet,
  options: DetailSolveOptions = {}
): VolumeChunk[] {
  const [sx, sy, sz] = solution.spotDims
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE
  const [cw, ch, cd] = chunkSize
  const chunksX = Math.ceil(sx / cw)
  const chunksY = Math.ceil(sy / ch)
  const chunksZ = Math.ceil(sz / cd)

  const chunks: VolumeChunk[] = []
  for (let cy = 0; cy < chunksY; cy++) {
    const y0 = cy * ch
    const y1 = Math.min(sy - 1, y0 + ch - 1)
    for (let cz = 0; cz < chunksZ; cz++) {
      const z0 = cz * cd
      const z1 = Math.min(sz - 1, z0 + cd - 1)
      for (let cx = 0; cx < chunksX; cx++) {
        const x0 = cx * cw
        const x1 = Math.min(sx - 1, x0 + cw - 1)
        const spotBounds: VolumeBounds = { min: [x0, y0, z0], max: [x1, y1, z1] }
        const placements = detailSolutionToPlacements(solution, compiled, options, spotBounds)
        if (placements.length === 0) continue
        chunks.push({
          coords: [cx, cy, cz],
          key: `${cx},${cy},${cz}`,
          spotBounds,
          placements
        })
      }
    }
  }
  return chunks
}

/**
 * Run a complete dual-grid pipeline solve (configuration layer -> multi-block stamping -> chunked detail WFC)
 * for a {@link VolumeGrid} and {@link ConfigSetManifest}.
 */
export function solveVolumeDetail(
  grid: VolumeGrid,
  configSet: ConfigSetManifest | CompiledConfigSet,
  options: DetailSolveOptions = {}
): DetailSolution {
  const session = new VolumeDetailSession(grid, configSet, options)
  return session.solveFull()
}

/**
 * Stateful dual-grid building synthesis session combining {@link VolumeGrid}, {@link ConfigurationLayer},
 * multi-block stamping, chunked detail WFC, and fast incremental local re-solve.
 */
export class VolumeDetailSession {
  /** Underlying occupancy lattice. */
  readonly grid: VolumeGrid
  /** Precompiled configuration set and shared WFC solver. */
  compiled: CompiledConfigSet
  /** Incremental corner-configuration layer synced to {@link grid}. */
  readonly configLayer: ConfigurationLayer

  private currentOptions: DetailSolveOptions
  private resolvedCoherence: ResolvedFacadeCoherence
  private subtypeIndices: Int16Array
  private transformIds: Uint8Array
  private reservedSpots: Uint8Array
  private solvedMask: Uint8Array
  private multiBlockPlacements: MultiBlockPlacement[] = []
  private lastSolution: DetailSolution | null = null
  private yMasks: Uint32Array[] = []
  private preparedRules: PreparedRule[] = []

  /** Create a new synthesis session for `grid` and `configSet`. Call {@link solveFull} to initialize. */
  constructor(grid: VolumeGrid, configSet: ConfigSetManifest | CompiledConfigSet, options: DetailSolveOptions = {}) {
    this.grid = grid
    this.currentOptions = { ...options }
    this.resolvedCoherence = resolveFacadeCoherence(options.facadeCoherence)
    this.compiled =
      'wfcTileset' in configSet ? configSet : compileConfigSet(configSet, { facadeCoherence: options.facadeCoherence })
    this.configLayer = new ConfigurationLayer(grid)
    const total = this.configLayer.length
    this.subtypeIndices = new Int16Array(total).fill(-1)
    this.transformIds = new Uint8Array(total)
    this.reservedSpots = new Uint8Array(total)
    this.solvedMask = new Uint8Array(total)
    this.rebuildRuleCaches()
  }

  /** Current solve options snapshot. */
  get options(): Readonly<DetailSolveOptions> {
    return this.currentOptions
  }

  /** Most recent {@link DetailSolution}, or `null` before first solve. */
  get solution(): DetailSolution | null {
    return this.lastSolution
  }

  /** Update solve options (call {@link solveFull} afterwards if seed/rules changed). */
  setOptions(partial: Partial<DetailSolveOptions>): this {
    this.currentOptions = { ...this.currentOptions, ...partial }
    const nextCoherence = resolveFacadeCoherence(this.currentOptions.facadeCoherence)
    if (
      partial.facadeCoherence !== undefined &&
      (nextCoherence.enabled !== this.compiled.coherenceCompiled ||
        nextCoherence.maxPlainRun !== this.compiled.maxPlainRunCompiled)
    ) {
      this.compiled = compileConfigSet(this.compiled.manifest, { facadeCoherence: this.currentOptions.facadeCoherence })
    }
    this.resolvedCoherence = nextCoherence
    this.rebuildRuleCaches()
    return this
  }

  private rebuildRuleCaches(): void {
    const sy = this.configLayer.spotDims[1]
    const enforceGround = this.currentOptions.enforceGroundTag ?? true
    const enforceRoles = this.resolvedCoherence.enforceLevelRoles
    this.yMasks = new Array(sy)
    for (let y = 0; y < sy; y++) {
      this.yMasks[y] = buildGlobalYMask(this.compiled, y, enforceGround, enforceRoles)
    }
    this.preparedRules = prepareRules(this.compiled, this.configLayer.spotDims, this.currentOptions)
  }

  /**
   * Build a candidate filter keeping industrial / loading-dock multi-blocks (`mb_loading_dock`)
   * strictly on rear/service facades (`-Z` / `-X`), never on primary street facades (`+Z` / `+X`)
   * and never on any facade plane targeted by a storefront rule.
   */
  private buildMultiBlockFilter():
    | ((def: NonNullable<ConfigSetManifest['multiBlocks']>[number], anchor: Vec3, spotSize: Vec3) => boolean)
    | undefined {
    if (!this.resolvedCoherence.enabled) return undefined
    if (!this.resolvedCoherence.continuousStorefronts && !this.resolvedCoherence.suppressMixedLouvers) {
      return undefined
    }
    const storefrontRules = (this.currentOptions.regionRules ?? []).filter(
      (r) =>
        (r.requireTags?.includes('storefront') || r.requireAnyTag?.includes('storefront')) &&
        r.facing &&
        r.facing.length > 0
    )
    const [sx, , sz] = this.configLayer.spotDims
    const spots = this.configLayer.spots

    const spotMatchesStorefrontRule = (x: number, y: number, z: number, byte: number): boolean => {
      for (let ri = 0; ri < storefrontRules.length; ri++) {
        const r = storefrontRules[ri]
        if (r.min && (x < r.min[0] || y < r.min[1] || z < r.min[2])) continue
        if (r.max && (x > r.max[0] || y > r.max[1] || z > r.max[2])) continue
        if (r.facing?.some((f) => spotByteFacesDirection(byte, f))) {
          return true
        }
      }
      return false
    }

    return (def, anchor, spotSize) => {
      if (!isLoadingDockMultiBlock(def)) return true
      for (let dy = 0; dy < spotSize[1]; dy++) {
        const y = anchor[1] + dy
        for (let dz = 0; dz < spotSize[2]; dz++) {
          const z = anchor[2] + dz
          for (let dx = 0; dx < spotSize[0]; dx++) {
            const x = anchor[0] + dx
            const byte = spots[x + sx * (z + sz * y)]
            // Keep loading docks strictly on rear/service facades (-Z / -X), never on +Z / +X primary fronts.
            if (spotByteFacesDirection(byte, 'pz') || spotByteFacesDirection(byte, 'px')) {
              return false
            }
            if (storefrontRules.length > 0 && spotMatchesStorefrontRule(x, y, z, byte)) {
              return false
            }
            // Reject if any spot on the same contiguous straight-wall run matches a storefront rule.
            if (storefrontRules.length > 0 && (byte === 0xcc || byte === 0xaa)) {
              const alongX = byte === 0xcc
              const stepMax = alongX ? sx : sz
              for (const dir of [-1, 1]) {
                let c = (alongX ? x : z) + dir
                while (c >= 0 && c < stepMax) {
                  const nx = alongX ? c : x
                  const nz = alongX ? z : c
                  const nb = spots[nx + sx * (nz + sz * y)]
                  if (nb !== byte) break
                  if (spotMatchesStorefrontRule(nx, y, nz, nb)) return false
                  c += dir
                }
              }
            }
          }
        }
      }
      return true
    }
  }

  /** Apply architectural landmark spacing to rooftop water towers / corner caps when weight rebalancing is active. */
  private getEffectiveMultiBlocks(): readonly NonNullable<ConfigSetManifest['multiBlocks']>[number][] {
    const mbDefs = this.compiled.manifest.multiBlocks ?? []
    if (!this.resolvedCoherence.rebalanceWeights || mbDefs.length === 0) return mbDefs
    return mbDefs.map((def) => {
      const tags = def.tags ?? []
      const isRoofLandmark =
        tags.includes('water_tower') ||
        tags.includes('tower_cap') ||
        (tags.includes('roof') && tags.includes('landmark'))
      if (isRoofLandmark) {
        return { ...def, minSpacing: Math.max(def.minSpacing ?? 0, 11) }
      }
      if (tags.includes('entrance') && tags.includes('civic')) {
        return { ...def, minSpacing: Math.max(def.minSpacing ?? 0, 7) }
      }
      return def
    })
  }

  /** Run a full solve across all 16×8×16 chunks of the volume. */
  solveFull(): DetailSolution {
    const t0 = nowMs()
    this.configLayer.recomputeAll()
    this.grid.clearDirty()

    const spotDims = this.configLayer.spotDims
    const [sx, sy, sz] = spotDims
    const total = sx * sy * sz
    this.subtypeIndices.fill(-1)
    this.transformIds.fill(0)
    this.reservedSpots.fill(0)
    this.solvedMask.fill(0)

    const seed = this.currentOptions.seed ?? 1
    const enableMb = this.currentOptions.enableMultiBlocks ?? true
    const mbDefs = this.getEffectiveMultiBlocks()
    if (enableMb && mbDefs.length > 0 && total > 0) {
      const mbRes = stampMultiBlocks(this.grid, mbDefs, {
        seed,
        reservedSpots: this.reservedSpots,
        globalMinSpacing: this.currentOptions.multiBlockGlobalMinSpacing ?? 0,
        filterCandidate: this.buildMultiBlockFilter()
      })
      this.multiBlockPlacements = [...mbRes.placements]
    } else {
      this.multiBlockPlacements = []
    }

    const loadingDockFacadeKeys = collectLoadingDockFacadeKeys(
      this.multiBlockPlacements,
      spotDims,
      this.configLayer.spots
    )

    const chunkSize = this.currentOptions.chunkSize ?? DEFAULT_CHUNK_SIZE
    const [cw, ch, cd] = chunkSize
    const chunksX = Math.ceil(sx / cw)
    const chunksY = Math.ceil(sy / ch)
    const chunksZ = Math.ceil(sz / cd)
    const maxBacktracks = this.currentOptions.maxBacktracks ?? 128
    const maxRestarts = this.currentOptions.maxRestarts ?? 8

    let totalSteps = 0
    let totalBacktracks = 0
    let totalRestarts = 0
    let totalPreCollapsed = 0
    let totalWfc = 0
    let activeChunks = 0
    let finalStatus: SynthesisStatus = 'solved'

    for (let cy = 0; cy < chunksY && finalStatus === 'solved'; cy++) {
      const y0 = cy * ch
      const y1 = Math.min(sy - 1, y0 + ch - 1)
      for (let cz = 0; cz < chunksZ && finalStatus === 'solved'; cz++) {
        const z0 = cz * cd
        const z1 = Math.min(sz - 1, z0 + cd - 1)
        for (let cx = 0; cx < chunksX && finalStatus === 'solved'; cx++) {
          const x0 = cx * cw
          const x1 = Math.min(sx - 1, x0 + cw - 1)
          const chunkSeed = hashSeed(seed, cx, cy, cz)
          const bounds: VolumeBounds = { min: [x0, y0, z0], max: [x1, y1, z1] }

          let outcome = solveDetailRegion(
            this.compiled,
            spotDims,
            this.configLayer.spots,
            this.reservedSpots,
            this.subtypeIndices,
            this.transformIds,
            this.solvedMask,
            bounds,
            this.yMasks,
            this.preparedRules,
            this.resolvedCoherence,
            seed,
            chunkSeed,
            maxBacktracks,
            maxRestarts,
            true,
            loadingDockFacadeKeys
          )

          // If pinned neighbor border caused a contradiction on a chunk edge, retry unpinned on this chunk.
          if (outcome.status !== 'solved') {
            outcome = solveDetailRegion(
              this.compiled,
              spotDims,
              this.configLayer.spots,
              this.reservedSpots,
              this.subtypeIndices,
              this.transformIds,
              this.solvedMask,
              bounds,
              this.yMasks,
              this.preparedRules,
              this.resolvedCoherence,
              seed,
              hashSeed(chunkSeed, 1),
              maxBacktracks,
              maxRestarts,
              false,
              loadingDockFacadeKeys
            )
          }

          totalSteps += outcome.steps
          totalBacktracks += outcome.backtracks
          totalRestarts += outcome.restarts
          totalPreCollapsed += outcome.preCollapsedSpots
          totalWfc += outcome.wfcSpots
          if (outcome.wfcSpots > 0) activeChunks++
          if (outcome.status !== 'solved') {
            finalStatus = outcome.status
          }
        }
      }
    }

    const solution: DetailSolution = {
      spotDims,
      spotBytes: this.configLayer.spots,
      subtypeIndices: this.subtypeIndices,
      transformIds: this.transformIds,
      reservedSpots: this.reservedSpots,
      multiBlockPlacements: this.multiBlockPlacements,
      status: finalStatus,
      stats: {
        elapsedMs: nowMs() - t0,
        steps: totalSteps,
        backtracks: totalBacktracks,
        restarts: totalRestarts,
        preCollapsedSpots: totalPreCollapsed,
        wfcSpots: totalWfc,
        activeChunks,
        multiBlocksPlaced: this.multiBlockPlacements.length,
        localMarginUsed: 0
      }
    }
    this.lastSolution = solution
    return solution
  }

  /**
   * Synchronize pending edits from `this.grid` and perform an incremental local re-solve:
   * - Recomputes only affected configuration spots (`<= 8` for a 1-point edit).
   * - Invalidates affected spots + 1-spot margin (and any overlapping multi-blocks).
   * - Re-runs local WFC with outer neighbors pinned, widening the margin (`1 -> 2 -> 4 -> 8 -> full`) on contradiction.
   */
  solveIncremental(explicitDirtySpotBounds?: VolumeBounds): {
    readonly solution: DetailSolution
    readonly recomputedConfigSpots: number
    readonly invalidatedBounds: VolumeBounds | null
  } {
    if (!this.lastSolution) {
      const solution = this.solveFull()
      return {
        solution,
        recomputedConfigSpots: this.configLayer.length,
        invalidatedBounds:
          this.configLayer.length > 0
            ? {
                min: [0, 0, 0],
                max: [
                  this.configLayer.spotDims[0] - 1,
                  this.configLayer.spotDims[1] - 1,
                  this.configLayer.spotDims[2] - 1
                ]
              }
            : null
      }
    }

    const t0 = nowMs()
    const cfgUpdate = this.configLayer.syncFromGrid()
    let dirtyBounds = explicitDirtySpotBounds ?? cfgUpdate.changedBounds
    if (!dirtyBounds) {
      return {
        solution: this.lastSolution,
        recomputedConfigSpots: cfgUpdate.recomputedCount,
        invalidatedBounds: null
      }
    }

    const spotDims = this.configLayer.spotDims
    const [sx, sy, sz] = spotDims
    const seed = this.currentOptions.seed ?? 1
    const enableMb = this.currentOptions.enableMultiBlocks ?? true
    const mbDefs = this.getEffectiveMultiBlocks()

    // Unreserve any existing multi-blocks whose footprint intersects dirtyBounds.
    if (enableMb && mbDefs.length > 0) {
      const surviving: MultiBlockPlacement[] = []
      let minX = dirtyBounds.min[0]
      let minY = dirtyBounds.min[1]
      let minZ = dirtyBounds.min[2]
      let maxX = dirtyBounds.max[0]
      let maxY = dirtyBounds.max[1]
      let maxZ = dirtyBounds.max[2]

      for (let i = 0; i < this.multiBlockPlacements.length; i++) {
        const mb = this.multiBlockPlacements[i]
        const mx0 = mb.anchor[0]
        const my0 = mb.anchor[1]
        const mz0 = mb.anchor[2]
        const mx1 = mx0 + mb.spotSize[0] - 1
        const my1 = my0 + mb.spotSize[1] - 1
        const mz1 = mz0 + mb.spotSize[2] - 1
        const overlaps = mx0 <= maxX && mx1 >= minX && my0 <= maxY && my1 >= minY && mz0 <= maxZ && mz1 >= minZ
        if (!overlaps) {
          surviving.push(mb)
          continue
        }
        // Clear reservation and expand dirtyBounds to cover the removed multi-block.
        for (let y = my0; y <= my1; y++) {
          for (let z = mz0; z <= mz1; z++) {
            const rowBase = sx * (z + sz * y)
            for (let x = mx0; x <= mx1; x++) {
              this.reservedSpots[x + rowBase] = 0
            }
          }
        }
        if (mx0 < minX) minX = mx0
        if (my0 < minY) minY = my0
        if (mz0 < minZ) minZ = mz0
        if (mx1 > maxX) maxX = mx1
        if (my1 > maxY) maxY = my1
        if (mz1 > maxZ) maxZ = mz1
      }

      // Locally re-stamp multi-blocks around the dirty region.
      const pad = 2
      const mbSearchBounds: VolumeBounds = {
        min: [Math.max(0, minX - pad), Math.max(0, minY - pad), Math.max(0, minZ - pad)],
        max: [Math.min(sx - 1, maxX + pad), Math.min(sy - 1, maxY + pad), Math.min(sz - 1, maxZ + pad)]
      }
      const mbRes = stampMultiBlocks(this.grid, mbDefs, {
        seed: hashSeed(seed, minX, minY, minZ),
        bounds: mbSearchBounds,
        reservedSpots: this.reservedSpots,
        existingPlacements: surviving,
        globalMinSpacing: this.currentOptions.multiBlockGlobalMinSpacing ?? 0,
        filterCandidate: this.buildMultiBlockFilter()
      })
      for (const np of mbRes.placements) {
        surviving.push(np)
        const nx0 = np.anchor[0]
        const ny0 = np.anchor[1]
        const nz0 = np.anchor[2]
        const nx1 = nx0 + np.spotSize[0] - 1
        const ny1 = ny0 + np.spotSize[1] - 1
        const nz1 = nz0 + np.spotSize[2] - 1
        if (nx0 < minX) minX = nx0
        if (ny0 < minY) minY = ny0
        if (nz0 < minZ) minZ = nz0
        if (nx1 > maxX) maxX = nx1
        if (ny1 > maxY) maxY = ny1
        if (nz1 > maxZ) maxZ = nz1
      }
      this.multiBlockPlacements = surviving
      dirtyBounds = { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
    }

    const maxBacktracks = this.currentOptions.maxBacktracks ?? 128
    const maxRestarts = this.currentOptions.maxRestarts ?? 8
    const loadingDockFacadeKeys = collectLoadingDockFacadeKeys(
      this.multiBlockPlacements,
      spotDims,
      this.configLayer.spots
    )

    // Try widening local margins (1 -> 2 -> 4 -> 8) with outer neighbors fixed; fall back to full solve if needed.
    const margins = [1, 2, 4, 8]
    let outcome: SubgridSolveOutcome | null = null
    let usedMargin = 1
    let solvedBounds: VolumeBounds = dirtyBounds

    for (let mi = 0; mi < margins.length; mi++) {
      const m = margins[mi]
      usedMargin = m
      solvedBounds = {
        min: [
          Math.max(0, dirtyBounds.min[0] - m),
          Math.max(0, dirtyBounds.min[1] - m),
          Math.max(0, dirtyBounds.min[2] - m)
        ],
        max: [
          Math.min(sx - 1, dirtyBounds.max[0] + m),
          Math.min(sy - 1, dirtyBounds.max[1] + m),
          Math.min(sz - 1, dirtyBounds.max[2] + m)
        ]
      }
      const localSeed = hashSeed(seed, solvedBounds.min[0], solvedBounds.min[1], solvedBounds.min[2], m)
      outcome = solveDetailRegion(
        this.compiled,
        spotDims,
        this.configLayer.spots,
        this.reservedSpots,
        this.subtypeIndices,
        this.transformIds,
        this.solvedMask,
        solvedBounds,
        this.yMasks,
        this.preparedRules,
        this.resolvedCoherence,
        seed,
        localSeed,
        maxBacktracks,
        maxRestarts,
        true,
        loadingDockFacadeKeys
      )
      if (outcome.status === 'solved') break
    }

    if (!outcome || outcome.status !== 'solved') {
      const full = this.solveFull()
      return {
        solution: full,
        recomputedConfigSpots: cfgUpdate.recomputedCount,
        invalidatedBounds: { min: [0, 0, 0], max: [sx - 1, sy - 1, sz - 1] }
      }
    }

    const solution: DetailSolution = {
      spotDims,
      spotBytes: this.configLayer.spots,
      subtypeIndices: this.subtypeIndices,
      transformIds: this.transformIds,
      reservedSpots: this.reservedSpots,
      multiBlockPlacements: this.multiBlockPlacements,
      status: outcome.status,
      stats: {
        elapsedMs: nowMs() - t0,
        steps: outcome.steps,
        backtracks: outcome.backtracks,
        restarts: outcome.restarts,
        preCollapsedSpots: outcome.preCollapsedSpots,
        wfcSpots: outcome.wfcSpots,
        activeChunks: outcome.wfcSpots > 0 ? 1 : 0,
        multiBlocksPlaced: this.multiBlockPlacements.length,
        localMarginUsed: usedMargin
      }
    }
    this.lastSolution = solution
    return {
      solution,
      recomputedConfigSpots: cfgUpdate.recomputedCount,
      invalidatedBounds: solvedBounds
    }
  }

  /** Hydrate internal solved state from an external (e.g. Web Worker) {@link DetailSolution}. */
  adoptSolution(solution: DetailSolution): void {
    this.configLayer.spots.set(solution.spotBytes)
    this.subtypeIndices.set(solution.subtypeIndices)
    this.transformIds.set(solution.transformIds)
    this.reservedSpots.set(solution.reservedSpots)
    this.solvedMask.fill(1)
    this.multiBlockPlacements = [...solution.multiBlockPlacements]
    this.lastSolution = {
      ...solution,
      spotBytes: this.configLayer.spots,
      subtypeIndices: this.subtypeIndices,
      transformIds: this.transformIds,
      reservedSpots: this.reservedSpots
    }
  }

  /** Emit all placements for the current solution (or for an optional spot sub-box). */
  toPlacements(spotBounds?: VolumeBounds): SynthesisPlacement[] {
    if (!this.lastSolution) return []
    return detailSolutionToPlacements(this.lastSolution, this.compiled, this.currentOptions, spotBounds)
  }

  /** Partition the current solution into `16×8×16` spatial {@link VolumeChunk}s. */
  toChunks(): VolumeChunk[] {
    if (!this.lastSolution) return []
    return buildVolumeChunks(this.lastSolution, this.compiled, this.currentOptions)
  }
}

/** Architectural plausibility audit report for a dual-grid volume + detail WFC solution. */
export interface VolumePlausibilityReport {
  readonly plausible: boolean
  readonly hasGroundFloor: boolean
  readonly floatingPoints: readonly Vec3[]
  readonly openRoofPoints: readonly Vec3[]
  readonly groundFloorViolations: readonly string[]
  readonly roofClosedRatio: number
}

/**
 * Audit a {@link VolumeGrid} and solved {@link DetailSolution} for architectural plausibility:
 * - no floating pieces (every occupied point is 6-connected to `y = 0`),
 * - ground floor sits on `y = 0` (non-empty `y = 0`, zero `ground` subtypes at `y >= 1`,
 *   zero `upper-only` subtypes at `y = 0`, and dedicated ground-plinth walls at `y = 0` when defined),
 * - roofs closed (top lattice layer `y = dims[1] - 1` empty so every roof spot closes cleanly).
 */
export function verifyVolumePlausibility(
  grid: VolumeGrid,
  compiled: CompiledConfigSet,
  solution: DetailSolution
): VolumePlausibilityReport {
  const [nx, ny, nz] = grid.dims
  const total = grid.data.length
  const grounded = new Uint8Array(total)
  const queue = new Int32Array(total)
  let qHead = 0
  let qTail = 0
  let hasGroundFloor = false

  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const idx = x + nx * z
      if (grid.data[idx] !== 0) {
        hasGroundFloor = true
        grounded[idx] = 1
        queue[qTail++] = idx
      }
    }
  }

  const layer = nx * nz
  while (qHead < qTail) {
    const cur = queue[qHead++]
    const y = (cur / layer) | 0
    const rem = cur - y * layer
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
      const ni = ox + nx * (oz + nz * oy)
      if (grounded[ni] || grid.data[ni] === 0) continue
      grounded[ni] = 1
      queue[qTail++] = ni
    }
  }

  const floatingPoints: Vec3[] = []
  const openRoofPoints: Vec3[] = []
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const idx = x + nx * (z + nz * y)
        if (grid.data[idx] === 0) continue
        if (!grounded[idx]) floatingPoints.push([x, y, z])
        if (ny >= 2 && y === ny - 1) openRoofPoints.push([x, y, z])
      }
    }
  }

  const [sx, sy, sz] = solution.spotDims
  const groundFloorViolations: string[] = []
  const wallSubs = compiled.subtypesByCanonical.get(WALL_CONFIG_BYTE) ?? []
  const hasDedicatedGroundPlinth = wallSubs.some(
    (i) => classifyWallSubtypeRole(compiled.subtypes[i]) === 'ground_plinth'
  )

  let exposedTopCols = 0
  let closedTopCols = 0
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      let topY = -1
      for (let y = ny - 1; y >= 0; y--) {
        if (grid.isOccupied(x, y, z)) {
          topY = y
          break
        }
      }
      if (topY < 0) continue
      exposedTopCols++
      if (topY < ny - 1) closedTopCols++
    }
  }

  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const idx = x + sx * (z + sz * y)
        if (solution.reservedSpots[idx] !== 0) continue
        const si = solution.subtypeIndices[idx]
        if (si < 0) continue
        const sub = compiled.subtypes[si]
        if (y > 0 && (sub.isGround || sub.def.levels?.max === 0)) {
          groundFloorViolations.push(`ground subtype ${sub.def.id} at y=${y} (${x},${y},${z})`)
        }
        if (y === 0 && CONFIG_TABLE[solution.spotBytes[idx]].canonical === WALL_CONFIG_BYTE) {
          const role = classifyWallSubtypeRole(sub)
          if (role === 'balcony' || role === 'bay' || role === 'upper_window' || role === 'ladder') {
            groundFloorViolations.push(`upper-only wall ${sub.def.id} on ground at (${x},0,${z})`)
          }
          if (hasDedicatedGroundPlinth && role === 'plain') {
            groundFloorViolations.push(`un-plinthed plain wall ${sub.def.id} on ground at (${x},0,${z})`)
          }
        }
      }
    }
  }

  const roofClosedRatio = exposedTopCols > 0 ? closedTopCols / exposedTopCols : 1
  return {
    plausible:
      hasGroundFloor &&
      floatingPoints.length === 0 &&
      openRoofPoints.length === 0 &&
      groundFloorViolations.length === 0,
    hasGroundFloor,
    floatingPoints,
    openRoofPoints,
    groundFloorViolations,
    roofClosedRatio
  }
}
