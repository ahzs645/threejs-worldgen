/**
 * Architectural facade coherence constraints for the socket-based 3D WFC solver (ticket 58).
 *
 * Ports ticket 50's dual-grid facade coherence rules directly into {@link WaveFunctionCollapseSolver}:
 * - One wall material family per building (chosen deterministically per seed, e.g. brick / stone / siding).
 * - Floor bands / cornice transitions restricted to matching materials and never creating blank windowless bands.
 * - Per-floor, per-facade-plane unified window style with classical piano-nobile (`y = 1`) vs shaft (`y >= 2`) tiering.
 * - Vertical column stacking across upper floors (window columns, plain piers, balconies, bay windows, fire escapes).
 * - Coherent ground-floor facades per facade plane (continuous storefronts or unified ground windows, no adjacent doors).
 * - Solid footprint envelope enforcement so footprints form one watertight building instead of disconnected 1-cell slivers.
 * - Weight rebalancing so window rhythm and clean roofs dominate.
 *
 * Zero three.js imports.
 */
import type { CompiledTileset, ExpandedPrototype } from './adjacency.ts'
import type { Vec3 } from './base.ts'
import { EMPTY_SOCKET, FACE_INDEX, HORIZONTAL_FACES, RESERVED_TAGS, type HorizontalFace } from './contract.ts'
import { hashSeed } from './rng.ts'

/**
 * Architectural facade coherence options for {@link WaveFunctionCollapseSolver} (ticket 58).
 * All flags default to `true` when `facadeCoherence` is `true` or omitted.
 */
export interface SocketFacadeCoherenceOptions {
  /** Master enable flag (default `true`). */
  readonly enabled?: boolean
  /** Lock all upper facade walls/corners/wings of a building to one wall material family per seed (default `true`). */
  readonly singleWallMaterial?: boolean
  /** Optional explicit upper wall material family override (e.g. `'brick'`, `'stone'`, `'siding'`). */
  readonly wallMaterial?: string
  /** Forbid blank windowless transition/cornice bands between windowed floors (default `true`). */
  readonly forbidWindowlessBands?: boolean
  /** Unify window style per floor of each facade plane with piano-nobile / upper-shaft tiering (default `true`). */
  readonly unifyFloorWindows?: boolean
  /** Stack window columns, plain piers, balconies, bay windows, and fire escapes vertically across upper floors (default `true`). */
  readonly verticalStacking?: boolean
  /** Keep ground-floor facades coherent per facade plane (continuous storefronts or unified ground windows, no adjacent entrances; default `true`). */
  readonly coherentGroundFloor?: boolean
  /** Prevent solid footprint interiors from splitting into disconnected 1-cell slivers along shared solid edges (default `true`). */
  readonly enforceFootprintEnvelope?: boolean
  /** Rebalance weights so window rhythm and clean roof membrane dominate (default `true`). */
  readonly rebalanceWeights?: boolean
}

/** Resolved non-optional socket facade coherence configuration. */
export interface ResolvedSocketFacadeCoherence {
  readonly enabled: boolean
  readonly singleWallMaterial: boolean
  readonly wallMaterial?: string
  readonly forbidWindowlessBands: boolean
  readonly unifyFloorWindows: boolean
  readonly verticalStacking: boolean
  readonly coherentGroundFloor: boolean
  readonly enforceFootprintEnvelope: boolean
  readonly rebalanceWeights: boolean
}

/** Resolve boolean or partial {@link SocketFacadeCoherenceOptions} into explicit flags. */
export function resolveSocketFacadeCoherence(
  opt?: boolean | SocketFacadeCoherenceOptions
): ResolvedSocketFacadeCoherence {
  if (opt === false) {
    return {
      enabled: false,
      singleWallMaterial: false,
      forbidWindowlessBands: false,
      unifyFloorWindows: false,
      verticalStacking: false,
      coherentGroundFloor: false,
      enforceFootprintEnvelope: false,
      rebalanceWeights: false
    }
  }
  if (opt === undefined || opt === true) {
    return {
      enabled: true,
      singleWallMaterial: true,
      forbidWindowlessBands: true,
      unifyFloorWindows: true,
      verticalStacking: true,
      coherentGroundFloor: true,
      enforceFootprintEnvelope: true,
      rebalanceWeights: true
    }
  }
  const enabled = opt.enabled ?? true
  return {
    enabled,
    singleWallMaterial: enabled && (opt.singleWallMaterial ?? true),
    wallMaterial: opt.wallMaterial,
    forbidWindowlessBands: enabled && (opt.forbidWindowlessBands ?? true),
    unifyFloorWindows: enabled && (opt.unifyFloorWindows ?? true),
    verticalStacking: enabled && (opt.verticalStacking ?? true),
    coherentGroundFloor: enabled && (opt.coherentGroundFloor ?? true),
    enforceFootprintEnvelope: enabled && (opt.enforceFootprintEnvelope ?? true),
    rebalanceWeights: enabled && (opt.rebalanceWeights ?? true)
  }
}

/** Semantic architectural role of a straight exterior wall prototype. */
export type SocketWallRole =
  | 'window'
  | 'plain'
  | 'balcony'
  | 'bay'
  | 'fire_escape'
  | 'storefront'
  | 'entrance'
  | 'garage'
  | 'other'

/** Upper wall material family detected in a compiled socket tileset (e.g. `'brick'`, `'stone'`, `'siding'`). */
export interface SocketWallMaterialFamily {
  /** Normalized family name (e.g. `'brick'`, `'stone'`, `'siding'`). */
  readonly name: string
  /** Bitmask of all prototypes belonging to this upper wall material family. */
  readonly protoMask: Uint32Array
  /** Whether this family provides narrow 1-cell wing tiles (`wall_end` / `wall_narrow`). */
  readonly hasWingTiles: boolean
  /** Ordered unique upper straight-wall window tile IDs in this family. */
  readonly windowTileIds: readonly string[]
  /** Whether this family provides plain upper straight-wall tiles. */
  readonly hasPlainWalls: boolean
}

/** Precomputed architectural analysis of a {@link CompiledTileset} (cached in a WeakMap). */
export interface SocketTilesetAnalysis {
  /** Whether this tileset looks like an architectural building tileset with exterior walls. */
  readonly isBuildingTileset: boolean
  /** Per-prototype exterior facing direction (`0=+Z, 1=+X, 2=-Z, 3=-X`, or `-1` if not a single-exterior straight wall). */
  readonly protoFacing: Int8Array
  /** Per-prototype upper-wall classification (`1 = upper exterior straight wall`). */
  readonly protoIsUpperWall: Uint8Array
  /** Per-prototype ground-wall classification (`1 = ground exterior straight wall`). */
  readonly protoIsGroundWall: Uint8Array
  /** Per-prototype semantic wall role. */
  readonly protoRole: readonly SocketWallRole[]
  /** Per-prototype upper wall material family name (`null` for air/ground/roof/fill/unclassified). */
  readonly protoFamily: readonly (string | null)[]
  /** Per-prototype transition-cornice flag (`1 = trans_cornice_*`). */
  readonly protoIsCorniceTransition: Uint8Array
  /** Per-prototype transition-setback flag (`1 = trans_setback_*`). */
  readonly protoIsSetbackTransition: Uint8Array
  /** Detected non-transition upper wall material families. */
  readonly materialFamilies: readonly SocketWallMaterialFamily[]
  /** Ordered unique ground straight-wall storefront tile IDs. */
  readonly groundStorefrontTileIds: readonly string[]
  /** Ordered unique ground straight-wall window tile IDs. */
  readonly groundWindowTileIds: readonly string[]
  /** Ordered unique ground straight-wall entrance tile IDs. */
  readonly groundEntranceTileIds: readonly string[]
  /** Ordered unique ground straight-wall plain tile IDs. */
  readonly groundPlainTileIds: readonly string[]
  /** Ordered unique ground straight-wall garage tile IDs. */
  readonly groundGarageTileIds: readonly string[]
  /** Bitmask of all transition-cornice prototypes. */
  readonly corniceTransitionMask: Uint32Array
  /** Bitmask of all transition-setback prototypes. */
  readonly setbackTransitionMask: Uint32Array
  /** Per-horizontal-face (`0=px, 1=nx, 2=pz, 3=nz`) bitmask of prototypes with a non-empty socket on that face. */
  readonly nonEmptyHorizFaceMasks: readonly Uint32Array[]
  /** Cached coherence-filtered adjacency tables keyed by flag bitmask. */
  readonly compatCache: Map<number, Uint32Array>
  /** Cached rebalanced weights and `w * ln(w)`. */
  readonly rebalancedWeights: Float64Array
  readonly rebalancedWeightLogWeights: Float64Array
}

/** Facing index convention for single-exterior straight walls: `0=+Z, 1=+X, 2=-Z, 3=-X`. */
const FACING_FACE_ORDER: readonly HorizontalFace[] = ['pz', 'px', 'nz', 'nx']
const OPPOSITE_HORIZ: Readonly<Record<HorizontalFace, HorizontalFace>> = {
  px: 'nx',
  nx: 'px',
  pz: 'nz',
  nz: 'pz'
}
/** Lateral wall-run faces perpendicular to each facing direction `0..3`. */
const LATERAL_FACE_INDICES: readonly (readonly [number, number])[] = [
  [FACE_INDEX.px, FACE_INDEX.nx], // facing +Z -> lateral ±X
  [FACE_INDEX.pz, FACE_INDEX.nz], // facing +X -> lateral ±Z
  [FACE_INDEX.px, FACE_INDEX.nx], // facing -Z -> lateral ±X
  [FACE_INDEX.pz, FACE_INDEX.nz] // facing -X -> lateral ±Z
]

const INTERIOR_SOCKET_RE = /^(?:fill|int|interior|core)(?:_s|s)?$/i

function normalizeWallSocketFamily(socket: string): string | null {
  if (!socket || socket === EMPTY_SOCKET) return null
  if (INTERIOR_SOCKET_RE.test(socket)) return null
  let s = socket.toLowerCase()
  // Strip trailing symmetric/flipped contract suffix.
  if (s.endsWith('_s')) s = s.slice(0, -2)
  else if (s.endsWith('f')) s = s.slice(0, -1)
  else if (s.endsWith('s') && s.length > 2) s = s.slice(0, -1)
  // Normalize common prefixes (`w_brick`, `wing_brick`, `wall_brick`).
  if (s.startsWith('wing_')) s = s.slice(5)
  else if (s.startsWith('w_')) s = s.slice(2)
  else if (s.startsWith('wall_')) s = s.slice(5)
  if (!s || s === 'base' || s === 'gwall' || s === 'cornice' || s === 'setback') return null
  return s
}

/** Detect single exterior facing direction `0=+Z, 1=+X, 2=-Z, 3=-X` for a straight exterior wall prototype (`-1` otherwise). */
function detectStraightWallFacing(proto: ExpandedPrototype): number {
  if (proto.isAir) return -1
  let emptyCount = 0
  let emptyFace: HorizontalFace | null = null
  for (let i = 0; i < HORIZONTAL_FACES.length; i++) {
    const f = HORIZONTAL_FACES[i]
    if (proto.sockets[f] === EMPTY_SOCKET) {
      emptyCount++
      emptyFace = f
    }
  }
  if (emptyCount !== 1 || !emptyFace) return -1
  const opp = OPPOSITE_HORIZ[emptyFace]
  if (proto.sockets[opp] === EMPTY_SOCKET) return -1
  return FACING_FACE_ORDER.indexOf(emptyFace)
}

/** Return whether a straight-wall role provides an architectural window, storefront, or entrance opening. */
function isSocketOpeningRole(role: SocketWallRole, isGround: boolean): boolean {
  if (isGround) {
    return role === 'window' || role === 'entrance' || role === 'storefront'
  }
  return role === 'window' || role === 'balcony' || role === 'bay' || role === 'fire_escape'
}

/** Infer semantic wall role from a prototype's tags and tile ID. */
export function classifySocketWallRole(tileId: string, tags: readonly string[]): SocketWallRole {
  const id = tileId.toLowerCase()
  const has = (t: string) => tags.includes(t)
  if (has('storefront') || id.includes('storefront')) return 'storefront'
  if (has('entrance') || has('door') || id.includes('entrance') || id.includes('door')) return 'entrance'
  if (has('garage') || id.includes('garage')) return 'garage'
  if (has('fire_escape') || id.includes('fire_escape')) return 'fire_escape'
  if (has('balcony') || id.includes('balcony') || id.includes('palladian')) return 'balcony'
  if (has('bay') || id.includes('_bay')) return 'bay'
  if (has('window') || id.includes('window')) return 'window'
  if (has('plain') || id.includes('plain')) return 'plain'
  return 'other'
}

const KNOWN_MATERIAL_TAGS = ['brick', 'stone', 'siding', 'stucco', 'concrete', 'wood', 'timber', 'limestone'] as const

function detectUpperWallFamily(proto: ExpandedPrototype): string | null {
  if (proto.isAir || proto.isGround) return null
  const tags = proto.tags
  if (tags.includes(RESERVED_TAGS.roof) || tags.includes('fill') || tags.includes('interior')) return null
  if (tags.includes('transition') || tags.includes('cornice') || tags.includes('setback')) return null

  // Prefer explicit material tags if present (exact match across walls, corners, and wings).
  for (let i = 0; i < KNOWN_MATERIAL_TAGS.length; i++) {
    if (tags.includes(KNOWN_MATERIAL_TAGS[i])) return KNOWN_MATERIAL_TAGS[i]
  }
  // Fallback: derive material family from horizontal non-empty, non-interior sockets.
  for (let i = 0; i < HORIZONTAL_FACES.length; i++) {
    const f = HORIZONTAL_FACES[i]
    const fam = normalizeWallSocketFamily(proto.sockets[f])
    if (fam) return fam
  }
  return null
}

const analysisCache = new WeakMap<CompiledTileset, SocketTilesetAnalysis>()

/** Analyze a {@link CompiledTileset} once and cache its architectural wall/material/role metadata. */
export function analyzeSocketTileset(compiled: CompiledTileset): SocketTilesetAnalysis {
  const cached = analysisCache.get(compiled)
  if (cached) return cached

  const P = compiled.protoCount
  const W = compiled.wordCount

  const protoFacing = new Int8Array(P).fill(-1)
  const protoIsUpperWall = new Uint8Array(P)
  const protoIsGroundWall = new Uint8Array(P)
  const protoRole: SocketWallRole[] = new Array(P).fill('other')
  const protoFamily: (string | null)[] = new Array(P).fill(null)
  const protoIsCorniceTransition = new Uint8Array(P)
  const protoIsSetbackTransition = new Uint8Array(P)
  const corniceTransitionMask = new Uint32Array(W)
  const setbackTransitionMask = new Uint32Array(W)
  const nonEmptyHorizFaceMasks: Uint32Array[] = [
    new Uint32Array(W),
    new Uint32Array(W),
    new Uint32Array(W),
    new Uint32Array(W)
  ]

  // Skip synthetic detail-WFC internal tilesets (`__detail_neutral__` / `__detail_air__`).
  const isInternalDetailTileset = compiled.prototypes.some((p) => p.tileId === '__detail_neutral__')

  const familyBuilder = new Map<
    string,
    {
      mask: Uint32Array
      hasWingTiles: boolean
      windowSet: Set<string>
      windowTileIds: string[]
      hasPlainWalls: boolean
    }
  >()

  const groundStorefrontSet = new Set<string>()
  const groundWindowSet = new Set<string>()
  const groundEntranceSet = new Set<string>()
  const groundPlainSet = new Set<string>()
  const groundGarageSet = new Set<string>()

  let upperWallCount = 0

  for (let p = 0; p < P; p++) {
    const proto = compiled.prototypes[p]
    const word = p >>> 5
    const bit = 1 << (p & 31)

    for (let fi = 0; fi < 4; fi++) {
      const f = HORIZONTAL_FACES[fi]
      if (proto.sockets[f] !== EMPTY_SOCKET) {
        nonEmptyHorizFaceMasks[fi][word] |= bit
      }
    }

    if (isInternalDetailTileset || proto.isAir) continue

    const tags = proto.tags
    const isRoof = tags.includes(RESERVED_TAGS.roof)
    const isTransition = tags.includes('transition')
    const isCornice = isTransition && (tags.includes('cornice') || proto.tileId.includes('cornice'))
    const isSetback = isTransition && (tags.includes('setback') || proto.tileId.includes('setback'))

    if (isCornice) {
      protoIsCorniceTransition[p] = 1
      corniceTransitionMask[word] |= bit
    }
    if (isSetback) {
      protoIsSetbackTransition[p] = 1
      setbackTransitionMask[word] |= bit
    }

    const facing = detectStraightWallFacing(proto)
    const isWallTagged = tags.includes('wall')
    const role = classifySocketWallRole(proto.tileId, tags)
    protoRole[p] = role

    if (facing >= 0 && isWallTagged && !isRoof && !isTransition) {
      protoFacing[p] = facing
      if (proto.isGround) {
        protoIsGroundWall[p] = 1
        if (role === 'storefront') groundStorefrontSet.add(proto.tileId)
        else if (role === 'window') groundWindowSet.add(proto.tileId)
        else if (role === 'entrance') groundEntranceSet.add(proto.tileId)
        else if (role === 'plain') groundPlainSet.add(proto.tileId)
        else if (role === 'garage') groundGarageSet.add(proto.tileId)
      } else {
        protoIsUpperWall[p] = 1
        upperWallCount++
      }
    }

    const fam = detectUpperWallFamily(proto)
    if (fam) {
      protoFamily[p] = fam
      let entry = familyBuilder.get(fam)
      if (!entry) {
        entry = {
          mask: new Uint32Array(W),
          hasWingTiles: false,
          windowSet: new Set<string>(),
          windowTileIds: [],
          hasPlainWalls: false
        }
        familyBuilder.set(fam, entry)
      }
      entry.mask[word] |= bit
      if (tags.includes('wing') || tags.includes('wall_end')) {
        entry.hasWingTiles = true
      }
      if (protoIsUpperWall[p]) {
        if (role === 'window' && !entry.windowSet.has(proto.tileId)) {
          entry.windowSet.add(proto.tileId)
          entry.windowTileIds.push(proto.tileId)
        } else if (role === 'plain') {
          entry.hasPlainWalls = true
        }
      }
    }
  }

  const materialFamilies: SocketWallMaterialFamily[] = []
  for (const [name, entry] of familyBuilder) {
    materialFamilies.push({
      name,
      protoMask: entry.mask,
      hasWingTiles: entry.hasWingTiles,
      windowTileIds: entry.windowTileIds,
      hasPlainWalls: entry.hasPlainWalls
    })
  }

  // Count how many rotations each base tile expands to (for symmetric vs rotated roof prop balancing).
  const rotCountByTile = new Map<string, number>()
  for (let p = 0; p < P; p++) {
    const id = compiled.prototypes[p].tileId
    rotCountByTile.set(id, (rotCountByTile.get(id) ?? 0) + 1)
  }

  // Precompute rebalanced weights so window rhythm and clean flat roof membrane dominate.
  const rebalancedWeights = new Float64Array(P)
  const rebalancedWeightLogWeights = new Float64Array(P)
  for (let p = 0; p < P; p++) {
    const proto = compiled.prototypes[p]
    let w = compiled.weights[p]
    if (!isInternalDetailTileset && !proto.isAir) {
      const role = protoRole[p]
      if (protoIsUpperWall[p]) {
        if (role === 'window') w = Math.max(w, 6.2)
        else if (role === 'plain') w = Math.min(w, 0.95)
        else if (role === 'balcony') w = Math.min(w, 0.72)
        else if (role === 'bay') w = Math.min(w, 0.62)
        else if (role === 'fire_escape') w = Math.min(w, 0.32)
      } else if (protoIsGroundWall[p]) {
        if (role === 'storefront') w = Math.max(w, 2.8)
        else if (role === 'window') w = Math.max(w, 2.8)
        else if (role === 'plain') w = Math.min(w, 1.1)
        else if (role === 'entrance') w = Math.min(w, 0.8)
        else if (role === 'garage') w = Math.min(w, 0.45)
      } else if (proto.tags.includes(RESERVED_TAGS.roof)) {
        const rots = rotCountByTile.get(proto.tileId) ?? 1
        const isRoofProp =
          proto.tags.includes('mechanical') ||
          proto.tags.includes('skylight') ||
          proto.tags.includes('solar') ||
          proto.tags.includes('chimney') ||
          proto.tags.includes('dormer')
        if (isRoofProp) {
          w = Math.min(w, 0.25) / Math.max(1, rots)
        } else if (proto.tileId.includes('flat_center') || proto.tileId.includes('flat_interior')) {
          w = Math.min(Math.max(w, 1.5), 2.0)
        }
      } else if (proto.tags.includes('fill') || proto.tags.includes('interior')) {
        w = Math.max(w, 3.2)
      }
    }
    if (w <= 0) w = 1e-4
    rebalancedWeights[p] = w
    rebalancedWeightLogWeights[p] = w * Math.log(w)
  }

  const analysis: SocketTilesetAnalysis = {
    isBuildingTileset: !isInternalDetailTileset && upperWallCount > 0,
    protoFacing,
    protoIsUpperWall,
    protoIsGroundWall,
    protoRole,
    protoFamily,
    protoIsCorniceTransition,
    protoIsSetbackTransition,
    materialFamilies,
    groundStorefrontTileIds: [...groundStorefrontSet],
    groundWindowTileIds: [...groundWindowSet],
    groundEntranceTileIds: [...groundEntranceSet],
    groundPlainTileIds: [...groundPlainSet],
    groundGarageTileIds: [...groundGarageSet],
    corniceTransitionMask,
    setbackTransitionMask,
    nonEmptyHorizFaceMasks,
    compatCache: new Map(),
    rebalancedWeights,
    rebalancedWeightLogWeights
  }

  analysisCache.set(compiled, analysis)
  return analysis
}

/**
 * Build (and cache) coherence-constrained adjacency bitsets derived from `compiled.compatBits`:
 * - Upper exterior straight walls vertically stack matching roles (`window`/`plain`/`balcony`/`bay`/`fire_escape`,
 *   with exact `tileId` match for balconies, bay windows, and fire escapes).
 * - Upper `plain` piers never sit horizontally adjacent when window tiles exist in that material family,
 *   guaranteeing no multi-bay windowless bands.
 * - Ground storefronts run continuously along a facade without mixing doors/windows/garages, and entrances never sit adjacent.
 */
export function getCoherentCompatBits(
  compiled: CompiledTileset,
  analysis: SocketTilesetAnalysis,
  coherence: ResolvedSocketFacadeCoherence
): Uint32Array {
  if (!analysis.isBuildingTileset || !coherence.enabled) return compiled.compatBits

  const cacheKey =
    (coherence.verticalStacking ? 1 : 0) |
    (coherence.forbidWindowlessBands ? 2 : 0) |
    (coherence.coherentGroundFloor ? 4 : 0)
  if (cacheKey === 0) return compiled.compatBits

  const cached = analysis.compatCache.get(cacheKey)
  if (cached) return cached

  const P = compiled.protoCount
  const W = compiled.wordCount
  const bits = new Uint32Array(compiled.compatBits)

  const clearPair = (faceIdx: number, oppIdx: number, p: number, q: number): void => {
    bits[(faceIdx * P + p) * W + (q >>> 5)] &= ~(1 << (q & 31))
    bits[(oppIdx * P + q) * W + (p >>> 5)] &= ~(1 << (p & 31))
  }

  const familyHasWindows = new Map<string, boolean>()
  for (const fam of analysis.materialFamilies) {
    familyHasWindows.set(fam.name, fam.windowTileIds.length > 0)
  }

  const pyIdx = FACE_INDEX.py
  const nyIdx = FACE_INDEX.ny

  // 1. Vertical column stacking between upper exterior straight walls facing the same direction.
  if (coherence.verticalStacking) {
    for (let p = 0; p < P; p++) {
      if (!analysis.protoIsUpperWall[p]) continue
      const pFace = analysis.protoFacing[p]
      const pRole = analysis.protoRole[p]
      const pTile = compiled.prototypes[p].tileId
      const pyOff = (pyIdx * P + p) * W
      for (let q = 0; q < P; q++) {
        if (!analysis.protoIsUpperWall[q]) continue
        if ((bits[pyOff + (q >>> 5)] & (1 << (q & 31))) === 0) continue
        if (analysis.protoFacing[q] !== pFace) continue
        const qRole = analysis.protoRole[q]
        const sameRole = pRole === qRole
        const needsExactTile = pRole === 'balcony' || pRole === 'bay' || pRole === 'fire_escape'
        if (!sameRole || (needsExactTile && pTile !== compiled.prototypes[q].tileId)) {
          clearPair(pyIdx, nyIdx, p, q)
        }
      }
    }
  }

  // 2. Prevent consecutive blank plain piers on upper facades (and ground facades) when windows/entrances exist.
  if (coherence.forbidWindowlessBands) {
    for (let p = 0; p < P; p++) {
      if (!analysis.protoIsUpperWall[p] || analysis.protoRole[p] !== 'plain') continue
      const fam = analysis.protoFamily[p]
      if (!fam || !familyHasWindows.get(fam)) continue
      const pFace = analysis.protoFacing[p]
      const [latA, latB] = LATERAL_FACE_INDICES[pFace]
      for (let q = 0; q < P; q++) {
        if (!analysis.protoIsUpperWall[q] || analysis.protoRole[q] !== 'plain') continue
        if (analysis.protoFacing[q] !== pFace) continue
        clearPair(latA, latB, p, q)
        clearPair(latB, latA, p, q)
      }
    }

    // Also prevent consecutive non-opening ground walls (plain/garage) when ground windows/entrances/storefronts exist.
    if (
      analysis.groundWindowTileIds.length > 0 ||
      analysis.groundEntranceTileIds.length > 0 ||
      analysis.groundStorefrontTileIds.length > 0
    ) {
      for (let p = 0; p < P; p++) {
        if (!analysis.protoIsGroundWall[p] || isSocketOpeningRole(analysis.protoRole[p], true)) continue
        const pFace = analysis.protoFacing[p]
        const [latA, latB] = LATERAL_FACE_INDICES[pFace]
        for (let q = 0; q < P; q++) {
          if (!analysis.protoIsGroundWall[q] || isSocketOpeningRole(analysis.protoRole[q], true)) continue
          if (analysis.protoFacing[q] !== pFace) continue
          clearPair(latA, latB, p, q)
          clearPair(latB, latA, p, q)
        }
      }
    }

    // Prevent sawtooth chains of side-by-side miniature gable peaks (`roof_gable_peak` <-> `roof_gable_peak`).
    for (let p = 0; p < P; p++) {
      if (!compiled.prototypes[p].tileId.includes('gable_peak')) continue
      for (let q = p; q < P; q++) {
        if (!compiled.prototypes[q].tileId.includes('gable_peak')) continue
        for (let fi = 0; fi < 4; fi++) {
          const oppIdx = FACE_INDEX[OPPOSITE_HORIZ[HORIZONTAL_FACES[fi]]]
          clearPair(fi, oppIdx, p, q)
        }
      }
    }
  }

  // 3. Ground-floor horizontal continuity: continuous storefronts, non-adjacent entrances, isolated garages.
  if (coherence.coherentGroundFloor) {
    for (let p = 0; p < P; p++) {
      if (!analysis.protoIsGroundWall[p]) continue
      const pFace = analysis.protoFacing[p]
      const pRole = analysis.protoRole[p]
      const [latA, latB] = LATERAL_FACE_INDICES[pFace]
      for (let q = 0; q < P; q++) {
        if (!analysis.protoIsGroundWall[q] || analysis.protoFacing[q] !== pFace) continue
        const qRole = analysis.protoRole[q]
        let forbid = false
        if (pRole === 'storefront' && qRole !== 'storefront') forbid = true
        else if (qRole === 'storefront' && pRole !== 'storefront') forbid = true
        else if (pRole === 'entrance' && qRole === 'entrance') forbid = true
        if (forbid) {
          clearPair(latA, latB, p, q)
          clearPair(latB, latA, p, q)
        }
      }
    }
  }

  analysis.compatCache.set(cacheKey, bits)
  return bits
}

/** Pick the single upper wall material family for a building deterministically from `seed` and footprint needs. */
export function chooseBuildingWallMaterial(
  analysis: SocketTilesetAnalysis,
  seed: number,
  options?: {
    readonly preferredMaterial?: string
    readonly needsWingSupport?: boolean
    readonly pinnedFamily?: string | null
  }
): SocketWallMaterialFamily | null {
  const families = analysis.materialFamilies
  if (families.length === 0) return null
  if (families.length === 1) return families[0]

  if (options?.pinnedFamily) {
    const pinned = families.find((f) => f.name === options.pinnedFamily)
    if (pinned) return pinned
  }

  if (options?.preferredMaterial) {
    const pref = options.preferredMaterial.trim().toLowerCase()
    const match = families.find((f) => f.name === pref)
    if (match) return match
  }

  const wingEligible = options?.needsWingSupport ? families.filter((f) => f.hasWingTiles) : families
  const pool = wingEligible.length > 0 ? wingEligible : families
  const h = hashSeed(Math.trunc(seed), 0x57414c4c, 0x4d415431)
  return pool[h % pool.length]
}

/**
 * Apply per-cell socket facade coherence domain restrictions during `applyInitialConstraints`:
 * - Single upper wall material per building
 * - No blank windowless cornice bands (and material-matched setbacks)
 * - Solid footprint envelope (no disconnected internal 1-cell slivers)
 * - Unified per-floor, per-facade-plane window style (piano nobile + upper shaft tiering)
 * - Coherent ground-floor facade style per facade plane
 */
export function applySocketFacadeCoherenceConstraints(params: {
  readonly compiled: CompiledTileset
  readonly analysis: SocketTilesetAnalysis
  readonly coherence: ResolvedSocketFacadeCoherence
  readonly size: Vec3
  readonly seed: number
  readonly footprintHeights: Int16Array | null
  readonly fixedCellSet: ReadonlySet<number>
  readonly fixedTileIds: readonly string[]
  readonly fixedGroundPlanes: ReadonlySet<string>
  readonly restrictCell: (cell: number, mask: Uint32Array) => boolean
}): boolean {
  const {
    compiled,
    analysis,
    coherence,
    size,
    seed,
    footprintHeights,
    fixedCellSet,
    fixedTileIds,
    fixedGroundPlanes,
    restrictCell
  } = params

  if (!analysis.isBuildingTileset || !coherence.enabled) return true

  const [nx, ny, nz] = size
  const W = compiled.wordCount
  const P = compiled.protoCount
  const idx = (x: number, y: number, z: number) => x + nx * (z + nz * y)

  // Check if any fixedCell pins an upper wall material family or cornice transition.
  let pinnedFamily: string | null = null
  let fixedRequestsCornice = false
  for (let i = 0; i < fixedTileIds.length; i++) {
    const tid = fixedTileIds[i]
    for (let p = 0; p < P; p++) {
      if (compiled.prototypes[p].tileId !== tid) continue
      if (analysis.protoFamily[p] && !pinnedFamily) pinnedFamily = analysis.protoFamily[p]
      if (analysis.protoIsCorniceTransition[p]) fixedRequestsCornice = true
      break
    }
  }

  // Detect whether the footprint contains 1-cell narrow wings requiring wing tiles (`wall_end`/`wall_narrow`).
  let needsWingSupport = false
  if (footprintHeights) {
    const solidAt = (x: number, z: number): boolean =>
      x >= 0 && x < nx && z >= 0 && z < nz && footprintHeights[x + z * nx] > 0
    for (let z = 0; z < nz && !needsWingSupport; z++) {
      for (let x = 0; x < nx; x++) {
        if (!solidAt(x, z)) continue
        const px = solidAt(x + 1, z)
        const nxS = solidAt(x - 1, z)
        const pz = solidAt(x, z + 1)
        const nzS = solidAt(x, z - 1)
        if ((!px && !nxS) || (!pz && !nzS)) {
          needsWingSupport = true
          break
        }
      }
    }
  }

  // 1. Solid footprint envelope at y = 0: prevent internal shared solid edges from breaking open with "-1" faces.
  if (coherence.enforceFootprintEnvelope && footprintHeights) {
    const solidAt = (x: number, z: number): boolean =>
      x >= 0 && x < nx && z >= 0 && z < nz && footprintHeights[x + z * nx] > 0
    const mask = new Uint32Array(W)
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        if (!solidAt(x, z)) continue
        const c = idx(x, 0, z)
        if (fixedCellSet.has(c)) continue
        mask.set(compiled.fullMask)
        let changed = false
        if (solidAt(x + 1, z)) {
          for (let w = 0; w < W; w++) mask[w] &= analysis.nonEmptyHorizFaceMasks[0][w]
          changed = true
        }
        if (solidAt(x - 1, z)) {
          for (let w = 0; w < W; w++) mask[w] &= analysis.nonEmptyHorizFaceMasks[1][w]
          changed = true
        }
        if (solidAt(x, z + 1)) {
          for (let w = 0; w < W; w++) mask[w] &= analysis.nonEmptyHorizFaceMasks[2][w]
          changed = true
        }
        if (solidAt(x, z - 1)) {
          for (let w = 0; w < W; w++) mask[w] &= analysis.nonEmptyHorizFaceMasks[3][w]
          changed = true
        }
        if (changed && !restrictCell(c, mask)) return false
      }
    }
  }

  // 2. Single upper wall material per building + forbid windowless cornice bands.
  const chosenFamily = coherence.singleWallMaterial
    ? chooseBuildingWallMaterial(analysis, seed, {
        preferredMaterial: coherence.wallMaterial,
        needsWingSupport,
        pinnedFamily
      })
    : null

  const upperGlobalMask = new Uint32Array(compiled.fullMask)
  let upperGlobalRestricted = false

  if (chosenFamily && analysis.materialFamilies.length > 1) {
    for (const fam of analysis.materialFamilies) {
      if (fam.name === chosenFamily.name) continue
      for (let w = 0; w < W; w++) {
        if ((upperGlobalMask[w] & fam.protoMask[w]) !== 0) {
          upperGlobalMask[w] &= ~fam.protoMask[w]
          upperGlobalRestricted = true
        }
      }
    }
    // Brick-only transition setbacks must not appear on stone/siding buildings.
    if (chosenFamily.name !== 'brick') {
      for (let w = 0; w < W; w++) {
        if ((upperGlobalMask[w] & analysis.setbackTransitionMask[w]) !== 0) {
          upperGlobalMask[w] &= ~analysis.setbackTransitionMask[w]
          upperGlobalRestricted = true
        }
      }
    }
  }

  if (coherence.forbidWindowlessBands && !fixedRequestsCornice) {
    for (let w = 0; w < W; w++) {
      if ((upperGlobalMask[w] & analysis.corniceTransitionMask[w]) !== 0) {
        upperGlobalMask[w] &= ~analysis.corniceTransitionMask[w]
        upperGlobalRestricted = true
      }
    }
  }

  if (upperGlobalRestricted) {
    for (let y = 1; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const c = idx(x, y, z)
          if (fixedCellSet.has(c)) continue
          if (!restrictCell(c, upperGlobalMask)) return false
        }
      }
    }
  }

  // 2b. Ensure multi-storey footprints (maxH >= 4) rise to at least 2 upper facade floors before capping with a roof,
  // so buildings showcase multi-floor window stacking rather than collapsing into 1-storey sheds.
  if (footprintHeights && ny >= 4) {
    const roofMask = compiled.tagMasks.get(RESERVED_TAGS.roof)
    if (roofMask) {
      const noRoofMask = new Uint32Array(W)
      for (let w = 0; w < W; w++) noRoofMask[w] = compiled.fullMask[w] & ~roofMask[w]
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const maxH = footprintHeights[x + z * nx]
          if (maxH < 4) continue
          const minUpperFloors = maxH >= 5 ? 2 : 1
          for (let y = 1; y <= minUpperFloors && y < ny - 1; y++) {
            const c = idx(x, y, z)
            if (fixedCellSet.has(c)) continue
            if (!restrictCell(c, noRoofMask)) return false
          }
        }
      }
    }
  }

  // 3. Per-floor, per-facade-plane unified window style (piano-nobile y=1 + upper-shaft y>=2).
  if (coherence.unifyFloorWindows) {
    const activeFamilies = chosenFamily ? [chosenFamily] : analysis.materialFamilies
    const multiWindowFamilies = activeFamilies.filter((f) => f.windowTileIds.length > 1)
    if (multiWindowFamilies.length > 0) {
      // Precompute bitmask of upper window prototypes per (facing, tileId) and union per facing.
      const allWinByFacing: Uint32Array[] = Array.from({ length: 4 }, () => new Uint32Array(W))
      const winByFacingAndTile: Map<string, Uint32Array>[] = Array.from({ length: 4 }, () => new Map())

      for (let p = 0; p < P; p++) {
        if (!analysis.protoIsUpperWall[p] || analysis.protoRole[p] !== 'window') continue
        const f = analysis.protoFacing[p]
        if (f < 0) continue
        const w = p >>> 5
        const bit = 1 << (p & 31)
        allWinByFacing[f][w] |= bit
        const tid = compiled.prototypes[p].tileId
        let tm = winByFacingAndTile[f].get(tid)
        if (!tm) {
          tm = new Uint32Array(W)
          winByFacingAndTile[f].set(tid, tm)
        }
        tm[w] |= bit
      }

      const cellMask = new Uint32Array(W)
      for (let y = 1; y < ny; y++) {
        for (let z = 0; z < nz; z++) {
          for (let x = 0; x < nx; x++) {
            const c = idx(x, y, z)
            if (fixedCellSet.has(c)) continue
            cellMask.set(compiled.fullMask)
            let changed = false

            for (let f = 0; f < 4; f++) {
              const plane = f === 0 || f === 2 ? z : x
              // Clear all multi-window-family upper windows for facing `f`, then add back the 1 chosen window per family.
              for (let fi = 0; fi < multiWindowFamilies.length; fi++) {
                const fam = multiWindowFamilies[fi]
                const wins = fam.windowTileIds
                const h = hashSeed(Math.trunc(seed), f, plane, 0x46414341)
                const primaryIdx = h % wins.length
                const tierIdx = (h + 1) % wins.length
                const chosenWinId = wins[y === 1 ? tierIdx : primaryIdx]
                const keepMask = winByFacingAndTile[f].get(chosenWinId)
                for (let w = 0; w < W; w++) {
                  const famWins = allWinByFacing[f][w] & fam.protoMask[w]
                  if (famWins === 0) continue
                  const drop = famWins & ~(keepMask ? keepMask[w] : 0)
                  if (drop !== 0) {
                    cellMask[w] &= ~drop
                    changed = true
                  }
                }
              }
            }

            if (changed && !restrictCell(c, cellMask)) return false
          }
        }
      }
    }
  }

  // 4. Coherent ground floor per facade plane (y = 0).
  if (coherence.coherentGroundFloor) {
    const hasStorefronts = analysis.groundStorefrontTileIds.length > 0
    const hasGroundWindows = analysis.groundWindowTileIds.length > 0
    const hasGroundPlain = analysis.groundPlainTileIds.length > 0
    if (hasStorefronts || hasGroundWindows || analysis.groundEntranceTileIds.length > 0) {
      // Precompute ground wall prototype masks per facing and per (facing, tileId) / (facing, role).
      const allGroundByFacing: Uint32Array[] = Array.from({ length: 4 }, () => new Uint32Array(W))
      const groundByFacingTile: Map<string, Uint32Array>[] = Array.from({ length: 4 }, () => new Map())
      const groundByFacingRole: Map<SocketWallRole, Uint32Array>[] = Array.from({ length: 4 }, () => new Map())

      for (let p = 0; p < P; p++) {
        if (!analysis.protoIsGroundWall[p]) continue
        const f = analysis.protoFacing[p]
        if (f < 0) continue
        const w = p >>> 5
        const bit = 1 << (p & 31)
        allGroundByFacing[f][w] |= bit
        const tid = compiled.prototypes[p].tileId
        let tm = groundByFacingTile[f].get(tid)
        if (!tm) {
          tm = new Uint32Array(W)
          groundByFacingTile[f].set(tid, tm)
        }
        tm[w] |= bit
        const role = analysis.protoRole[p]
        let rm = groundByFacingRole[f].get(role)
        if (!rm) {
          rm = new Uint32Array(W)
          groundByFacingRole[f].set(role, rm)
        }
        rm[w] |= bit
      }

      const cellMask = new Uint32Array(W)
      const allowMask = new Uint32Array(W)
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const c = idx(x, 0, z)
          if (fixedCellSet.has(c)) continue
          cellMask.set(compiled.fullMask)
          let changed = false

          for (let f = 0; f < 4; f++) {
            const plane = f === 0 || f === 2 ? z : x
            if (fixedGroundPlanes.has(`${f}:${plane}`)) continue

            allowMask.fill(0)
            const h = hashSeed(Math.trunc(seed), f, plane, 0x47524e44)
            const isPrimaryStreet = f === 0 || f === 1 // +Z or +X primary visible fronts
            const isSiding = chosenFamily?.name === 'siding'
            const useStorefront = hasStorefronts && !isSiding && (f === 0 || (isPrimaryStreet && (h & 1) === 0))

            if (useStorefront) {
              const sfId = analysis.groundStorefrontTileIds[h % analysis.groundStorefrontTileIds.length]
              const m = groundByFacingTile[f].get(sfId)
              if (m) {
                for (let w = 0; w < W; w++) allowMask[w] |= m[w]
              }
            } else {
              // Unified residential/civic ground facade: 1 ground window style + plain + 1 entrance style (no storefronts; no garages on primary street).
              if (hasGroundWindows) {
                const gwId = analysis.groundWindowTileIds[h % analysis.groundWindowTileIds.length]
                const m = groundByFacingTile[f].get(gwId)
                if (m) {
                  for (let w = 0; w < W; w++) allowMask[w] |= m[w]
                }
              }
              if (hasGroundPlain) {
                const pm = groundByFacingRole[f].get('plain')
                if (pm) {
                  for (let w = 0; w < W; w++) allowMask[w] |= pm[w]
                }
              }
              if (analysis.groundEntranceTileIds.length > 0) {
                const entId = analysis.groundEntranceTileIds[h % analysis.groundEntranceTileIds.length]
                const em = groundByFacingTile[f].get(entId)
                if (em) {
                  for (let w = 0; w < W; w++) allowMask[w] |= em[w]
                }
              }
              if (!isPrimaryStreet && analysis.groundGarageTileIds.length > 0 && (h & 3) === 0) {
                const gId = analysis.groundGarageTileIds[h % analysis.groundGarageTileIds.length]
                const gm = groundByFacingTile[f].get(gId)
                if (gm) {
                  for (let w = 0; w < W; w++) allowMask[w] |= gm[w]
                }
              }
            }

            // Only restrict if allowMask actually leaves at least one valid ground wall candidate for facing `f`.
            let anyAllowed = 0
            for (let w = 0; w < W; w++) anyAllowed |= allowMask[w]
            if (anyAllowed !== 0) {
              for (let w = 0; w < W; w++) {
                const drop = allGroundByFacing[f][w] & ~allowMask[w]
                if (drop !== 0) {
                  cellMask[w] &= ~drop
                  changed = true
                }
              }
            }
          }

          if (changed && !restrictCell(c, cellMask)) return false
        }
      }
    }
  }

  // 5. Guarantee every exterior facade of 2+ bays gets at least one window or entrance per floor
  // by forbidding non-opening straight walls on 1-straight-wall facade segments (e.g. 3-cell wing ends
  // [corner, wall, corner] or 2-cell L-returns [corner, wall, icorner]). Runs of 2+ straight walls are
  // already protected by pairwise non-opening exclusion in getCoherentCompatBits().
  if (coherence.forbidWindowlessBands && footprintHeights) {
    const familyHasWindows = new Map<string, boolean>()
    for (const fam of analysis.materialFamilies) {
      familyHasWindows.set(fam.name, fam.windowTileIds.length > 0)
    }
    const hasGroundOpenings =
      analysis.groundWindowTileIds.length > 0 ||
      analysis.groundEntranceTileIds.length > 0 ||
      analysis.groundStorefrontTileIds.length > 0

    const nonOpeningUpperByFacing: Uint32Array[] = Array.from({ length: 4 }, () => new Uint32Array(W))
    const nonOpeningGroundByFacing: Uint32Array[] = Array.from({ length: 4 }, () => new Uint32Array(W))
    for (let p = 0; p < P; p++) {
      const f = analysis.protoFacing[p]
      if (f < 0) continue
      const w = p >>> 5
      const bit = 1 << (p & 31)
      if (analysis.protoIsUpperWall[p] && !isSocketOpeningRole(analysis.protoRole[p], false)) {
        const fam = analysis.protoFamily[p]
        if (fam && familyHasWindows.get(fam)) {
          nonOpeningUpperByFacing[f][w] |= bit
        }
      } else if (
        analysis.protoIsGroundWall[p] &&
        hasGroundOpenings &&
        !isSocketOpeningRole(analysis.protoRole[p], true)
      ) {
        nonOpeningGroundByFacing[f][w] |= bit
      }
    }

    const solidAtLevel = (x: number, z: number, y: number): boolean =>
      x >= 0 && x < nx && z >= 0 && z < nz && footprintHeights[x + z * nx] > y
    const faceDeltas: readonly (readonly [number, number])[] = [
      [0, 1], // 0: +Z
      [1, 0], // 1: +X
      [0, -1], // 2: -Z
      [-1, 0] // 3: -X
    ]
    const cellMask = new Uint32Array(W)

    for (let y = 0; y < ny; y++) {
      const dropByFacing = y === 0 ? nonOpeningGroundByFacing : nonOpeningUpperByFacing
      for (let f = 0; f < 4; f++) {
        const dropMask = dropByFacing[f]
        let anyDrop = 0
        for (let w = 0; w < W; w++) anyDrop |= dropMask[w]
        if (anyDrop === 0) continue

        const [fdx, fdz] = faceDeltas[f]
        const alongX = f === 0 || f === 2
        const outerMax = alongX ? nz : nx
        const innerMax = alongX ? nx : nz

        for (let o = 0; o < outerMax; o++) {
          let runTotal = 0
          const straightCells: number[] = []

          const flushRun = (): boolean => {
            if (runTotal >= 2 && straightCells.length === 1) {
              const c = straightCells[0]
              if (!fixedCellSet.has(c)) {
                for (let w = 0; w < W; w++) cellMask[w] = compiled.fullMask[w] & ~dropMask[w]
                if (!restrictCell(c, cellMask)) return false
              }
            }
            runTotal = 0
            straightCells.length = 0
            return true
          }

          for (let i = 0; i < innerMax; i++) {
            const x = alongX ? i : o
            const z = alongX ? o : i
            if (solidAtLevel(x, z, y) && !solidAtLevel(x + fdx, z + fdz, y)) {
              runTotal++
              // Straight wall facing `f`: interior behind it AND solid on both lateral neighbors.
              const latA = alongX ? solidAtLevel(x - 1, z, y) : solidAtLevel(x, z - 1, y)
              const latB = alongX ? solidAtLevel(x + 1, z, y) : solidAtLevel(x, z + 1, y)
              const backSolid = solidAtLevel(x - fdx, z - fdz, y)
              if (latA && latB && backSolid) {
                straightCells.push(idx(x, y, z))
              }
            } else if (!flushRun()) {
              return false
            }
          }
          if (!flushRun()) return false
        }
      }
    }
  }

  return true
}

/** Facade coherence audit report for a solved socket-WFC grid. */
export interface GridCoherenceReport {
  /** `true` when all architectural facade coherence invariants hold. */
  readonly coherent: boolean
  /** Distinct upper wall material families present across the solved grid. */
  readonly wallMaterials: readonly string[]
  /** Blank windowless cornice/transition bands detected between windowed floors. */
  readonly windowlessBands: readonly string[]
  /** Facade floors that mixed multiple upper window styles (`"facing:plane@y: tileA, tileB"`). */
  readonly mixedFloorWindows: readonly string[]
  /** Upper facade cells whose vertical column role broke between `y` and `y + 1`. */
  readonly verticalStackViolations: readonly string[]
  /** Ground-floor facade runs that broke storefront continuity or placed adjacent entrances. */
  readonly groundViolations: readonly string[]
  /** Facade runs with more than 2 adjacent plain-wall columns in a row (`"facing:plane@y: len=N"`). */
  readonly plainRunViolations: readonly string[]
  /** Exterior facade runs of 2+ bays with zero windows, storefronts, or entrances (`"facing=F plane=P@y=Y: N-bay blank facade"`). */
  readonly blankFacades: readonly string[]
}

/**
 * Audit a solved socket-WFC grid for ticket 58's architectural facade coherence invariants:
 * - At most one upper wall material family per building.
 * - No blank windowless cornice bands or all-plain upper floors between windowed floors.
 * - At most one upper window style per `(facing, plane, floorY)`.
 * - Vertical stacking of upper wall column roles (`window`/`plain`/`balcony`/`bay`/`fire_escape`).
 * - Continuous ground-floor storefronts and non-adjacent entrances.
 */
export function verifyGridCoherence(
  compiled: CompiledTileset,
  grid: {
    readonly size: Vec3
    get(x: number, y: number, z: number): { readonly tileId: string; readonly rotation: 0 | 1 | 2 | 3 } | undefined
  }
): GridCoherenceReport {
  const analysis = analyzeSocketTileset(compiled)
  const [nx, ny, nz] = grid.size

  const wallMaterialsSet = new Set<string>()
  const windowlessBands: string[] = []
  const mixedFloorWindows: string[] = []
  const verticalStackViolations: string[] = []
  const groundViolations: string[] = []
  const plainRunViolations: string[] = []
  const blankFacades: string[] = []

  const protoAt = (x: number, y: number, z: number): number => {
    const c = grid.get(x, y, z)
    if (!c) return -1
    return compiled.protoIndex(c.tileId, c.rotation)
  }

  // Track window styles per `(facing, plane, y)` and windowed/total upper wall counts per floor `y`.
  const winStylesByFacadeFloor = new Map<string, Set<string>>()
  const floorWindowCount = new Int32Array(ny)
  const floorCorniceCount = new Int32Array(ny)
  const floorUpperWallCount = new Int32Array(ny)

  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const p = protoAt(x, y, z)
        if (p < 0) continue
        const proto = compiled.prototypes[p]
        if (proto.isAir) continue

        if (y >= 1) {
          const fam = analysis.protoFamily[p]
          if (fam) wallMaterialsSet.add(fam)
          if (analysis.protoIsCorniceTransition[p]) {
            floorCorniceCount[y]++
          }
        }

        if (analysis.protoIsUpperWall[p]) {
          floorUpperWallCount[y]++
          const f = analysis.protoFacing[p]
          const role = analysis.protoRole[p]
          if (role === 'window') {
            floorWindowCount[y]++
            const plane = f === 0 || f === 2 ? z : x
            const key = `${f}:${plane}@y=${y}`
            let set = winStylesByFacadeFloor.get(key)
            if (!set) {
              set = new Set()
              winStylesByFacadeFloor.set(key, set)
            }
            set.add(proto.tileId)
          }

          // Vertical stacking check with cell directly above at (x, y + 1, z).
          if (y + 1 < ny) {
            const q = protoAt(x, y + 1, z)
            if (q >= 0 && analysis.protoIsUpperWall[q] && analysis.protoFacing[q] === f) {
              const qRole = analysis.protoRole[q]
              const needsExact = role === 'balcony' || role === 'bay' || role === 'fire_escape'
              if (role !== qRole || (needsExact && proto.tileId !== compiled.prototypes[q].tileId)) {
                verticalStackViolations.push(
                  `(${x},${y},${z})[${proto.tileId}:${role}] -> (${x},${y + 1},${z})[${compiled.prototypes[q].tileId}:${qRole}]`
                )
              }
            }
          }
        }

        if (y === 0 && analysis.protoIsGroundWall[p]) {
          const f = analysis.protoFacing[p]
          const role = analysis.protoRole[p]
          const dx = f === 0 || f === 2 ? 1 : 0
          const dz = f === 1 || f === 3 ? 1 : 0
          const q = protoAt(x + dx, 0, z + dz)
          if (q >= 0 && analysis.protoIsGroundWall[q] && analysis.protoFacing[q] === f) {
            const qRole = analysis.protoRole[q]
            if ((role === 'storefront') !== (qRole === 'storefront')) {
              groundViolations.push(
                `broken storefront run at (${x},0,${z})[${proto.tileId}] <-> (${x + dx},0,${z + dz})[${compiled.prototypes[q].tileId}]`
              )
            }
            if (role === 'entrance' && qRole === 'entrance') {
              groundViolations.push(
                `adjacent entrances at (${x},0,${z})[${proto.tileId}] <-> (${x + dx},0,${z + dz})[${compiled.prototypes[q].tileId}]`
              )
            }
          }
        }
      }
    }
  }

  // Detect any windowless floor (cornice band or all-plain floor) sitting below or between windowed floors.
  for (let y = 1; y < ny; y++) {
    if (floorCorniceCount[y] > 0) {
      windowlessBands.push(`transition cornice band at y=${y} (${floorCorniceCount[y]} cells)`)
    } else if (floorUpperWallCount[y] >= 2 && floorWindowCount[y] === 0) {
      const hasWindowBelow = floorWindowCount.slice(1, y).some((n) => n > 0)
      const hasWindowAbove = floorWindowCount.slice(y + 1).some((n) => n > 0)
      if (hasWindowBelow && hasWindowAbove) {
        windowlessBands.push(`blank windowless upper floor at y=${y} (${floorUpperWallCount[y]} walls, 0 windows)`)
      }
    }
  }

  for (const [key, styles] of winStylesByFacadeFloor) {
    if (styles.size > 1) {
      mixedFloorWindows.push(`${key}: ${[...styles].join(', ')}`)
    }
  }

  // Detect any horizontal run of > 2 adjacent plain-wall columns along a facade plane (upper or ground).
  for (let y = 0; y < ny; y++) {
    for (let f = 0; f < 4; f++) {
      const alongX = f === 0 || f === 2
      const outerMax = alongX ? nz : nx
      const innerMax = alongX ? nx : nz
      for (let o = 0; o < outerMax; o++) {
        let run = 0
        for (let i = 0; i <= innerMax; i++) {
          let isPlain = false
          if (i < innerMax) {
            const x = alongX ? i : o
            const z = alongX ? o : i
            const p = protoAt(x, y, z)
            if (p >= 0 && analysis.protoFacing[p] === f && analysis.protoRole[p] === 'plain') {
              if ((y >= 1 && analysis.protoIsUpperWall[p]) || (y === 0 && analysis.protoIsGroundWall[p])) {
                isPlain = true
              }
            }
          }
          if (isPlain) {
            run++
          } else {
            if (run > 2) {
              plainRunViolations.push(`facing=${f} plane=${o}@y=${y}: ${run} adjacent plain walls`)
            }
            run = 0
          }
        }
      }
    }
  }

  // Detect any exterior facade run of 2+ bays on a floor with zero windows, storefronts, or entrances.
  const faceDeltas: readonly (readonly [number, number])[] = [
    [0, 1], // 0: +Z
    [1, 0], // 1: +X
    [0, -1], // 2: -Z
    [-1, 0] // 3: -X
  ]
  for (let y = 0; y < ny; y++) {
    for (let f = 0; f < 4; f++) {
      const [fdx, fdz] = faceDeltas[f]
      const alongX = f === 0 || f === 2
      const outerMax = alongX ? nz : nx
      const innerMax = alongX ? nx : nz
      for (let o = 0; o < outerMax; o++) {
        let runLen = 0
        let hasOpening = false
        for (let i = 0; i <= innerMax; i++) {
          let isExtWallCell = false
          let cellHasOpening = false
          if (i < innerMax) {
            const x = alongX ? i : o
            const z = alongX ? o : i
            const p = protoAt(x, y, z)
            if (p >= 0) {
              const proto = compiled.prototypes[p]
              if (!proto.isAir && !proto.tags.includes(RESERVED_TAGS.roof)) {
                const ox = x + fdx
                const oz = z + fdz
                const op = ox >= 0 && ox < nx && oz >= 0 && oz < nz ? protoAt(ox, y, oz) : -1
                const extAir = op < 0 || compiled.prototypes[op].isAir
                if (extAir) {
                  isExtWallCell = true
                  if (analysis.protoFacing[p] === f) {
                    if (y === 0 && analysis.protoIsGroundWall[p] && isSocketOpeningRole(analysis.protoRole[p], true)) {
                      cellHasOpening = true
                    } else if (
                      y >= 1 &&
                      analysis.protoIsUpperWall[p] &&
                      isSocketOpeningRole(analysis.protoRole[p], false)
                    ) {
                      cellHasOpening = true
                    }
                  }
                }
              }
            }
          }
          if (isExtWallCell) {
            runLen++
            if (cellHasOpening) hasOpening = true
          } else {
            if (runLen >= 2 && !hasOpening) {
              blankFacades.push(`facing=${f} plane=${o}@y=${y}: ${runLen}-bay blank facade (0 windows/entrances)`)
            }
            runLen = 0
            hasOpening = false
          }
        }
      }
    }
  }

  const wallMaterials = [...wallMaterialsSet]
  return {
    coherent:
      wallMaterials.length <= 1 &&
      windowlessBands.length === 0 &&
      mixedFloorWindows.length === 0 &&
      verticalStackViolations.length === 0 &&
      groundViolations.length === 0 &&
      plainRunViolations.length === 0 &&
      blankFacades.length === 0,
    wallMaterials,
    windowlessBands,
    mixedFloorWindows,
    verticalStackViolations,
    groundViolations,
    plainRunViolations,
    blankFacades
  }
}
