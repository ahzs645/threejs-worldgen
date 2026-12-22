/**
 * Multi-block architectural feature matcher and seeded stamping pass.
 *
 * Matches volume-point occupancy patterns against a {@link VolumeGrid} across allowed D4 transforms
 * (`R^k` and optional X-mirror `M`), stamps non-overlapping placements respecting sampling weights
 * and `minSpacing`, and marks covered spots in `reservedSpots` so detail WFC skips them.
 *
 * Zero three.js imports.
 */
import type { SynthesisPlacement, Vec3 } from '../core/base.ts'
import type { Rotation } from '../core/contract.ts'
import { createRng, hashSeed } from '../core/rng.ts'
import { packTransformId, transformToEulerAndScale, type TransformId } from './config-table.ts'
import type { MultiBlockDefinition, PatternPointState } from './configset.ts'
import type { VolumeBounds, VolumeGrid } from './volume-grid.ts'

/** One concrete stamped multi-block instance in spot coordinates. */
export interface MultiBlockPlacement {
  /** Multi-block asset ID matching `MultiBlockDefinition.id`. */
  readonly id: string
  /** Anchor spot `[x, y, z]` (minimum corner of the covered spot box). */
  readonly anchor: Vec3
  /** Rotated spot extent `[sx, sy, sz]` covered by this placement. */
  readonly spotSize: Vec3
  /** Quarter-turn count `k ∈ {0, 1, 2, 3}` in `M^mirror · R^k`. */
  readonly k: Rotation
  /** Whether X-mirror `M` is applied. */
  readonly mirror: boolean
  /** Packed D4 transform ID (`0..7`). */
  readonly transformId: TransformId
  /** Optional semantic tags copied from the definition. */
  readonly tags?: readonly string[]
}

/** Pre-transformed variant of a {@link MultiBlockDefinition} for fast volume matching. */
interface OrientedMultiBlock {
  readonly def: MultiBlockDefinition
  readonly k: Rotation
  readonly mirror: boolean
  readonly transformId: TransformId
  /** Rotated spot dimensions `[rw, rh, rd]`. */
  readonly spotW: number
  readonly spotH: number
  readonly spotD: number
  /** Point check list `(dx, dy, dz, requiredState)` with wildcards stripped out. */
  readonly checks: readonly { readonly dx: number; readonly dy: number; readonly dz: number; readonly state: 0 | 1 }[]
  readonly weight: number
  readonly minSpacingSq: number
}

/** Options for {@link stampMultiBlocks}. */
export interface StampMultiBlocksOptions {
  /** Deterministic seed (default `1`). */
  readonly seed?: number
  /** Optional spot-space search bounds (inclusive). Defaults to the entire spot grid. */
  readonly bounds?: VolumeBounds
  /** Optional pre-existing reserved spot mask (`1 = reserved`); mutated in place if provided. */
  readonly reservedSpots?: Uint8Array
  /** Optional existing placements to enforce `minSpacing` against (e.g. during incremental updates). */
  readonly existingPlacements?: readonly MultiBlockPlacement[]
  /** Optional global minimum spot spacing between any two multi-block anchors (default `0`). */
  readonly globalMinSpacing?: number
  /** Optional candidate filter returning `false` to skip placing a multi-block at `(anchor, spotSize, k, mirror)`. */
  readonly filterCandidate?: (
    def: MultiBlockDefinition,
    anchor: Vec3,
    spotSize: Vec3,
    k: Rotation,
    mirror: boolean
  ) => boolean
}

/** Output returned by {@link stampMultiBlocks}. */
export interface StampMultiBlocksResult {
  /** Newly stamped multi-block placements. */
  readonly placements: readonly MultiBlockPlacement[]
  /** Spot-grid reservation mask (`1 = reserved by a multi-block`, length `sx * sy * sz`). */
  readonly reservedSpots: Uint8Array
}

/** Transform a local pattern point `(lx, ly, lz)` within `[0..sw] × [0..sh] × [0..sd]` by `M^mirror · R^k`. */
export function transformPatternPoint(
  lx: number,
  ly: number,
  lz: number,
  sw: number,
  sd: number,
  k: Rotation,
  mirror: boolean
): [number, number, number] {
  let x = lx
  let z = lz
  let curW = sw
  let curD = sd
  for (let i = 0; i < k; i++) {
    const nx = curD - z
    const nz = x
    x = nx
    z = nz
    const tmp = curW
    curW = curD
    curD = tmp
  }
  if (mirror) {
    x = curW - x
  }
  return [x, ly, z]
}

function compileOrientedMultiBlocks(defs: readonly MultiBlockDefinition[]): OrientedMultiBlock[] {
  const out: OrientedMultiBlock[] = []
  for (const def of defs) {
    const [sw, sh, sd] = def.spotSize
    const pw = sw + 1
    const ph = sh + 1
    const pd = sd + 1
    const rotations = def.rotations && def.rotations.length > 0 ? def.rotations : ([0, 1, 2, 3] as readonly Rotation[])
    const mirrors = def.allowMirror ? [false, true] : [false]
    const seen = new Set<string>()
    const weight = def.weight !== undefined && def.weight > 0 ? def.weight : 1
    const spacing = def.minSpacing ?? 0
    const minSpacingSq = spacing > 0 ? spacing * spacing : 0

    for (const mirror of mirrors) {
      for (const k of rotations) {
        const spotW = k === 1 || k === 3 ? sd : sw
        const spotD = k === 1 || k === 3 ? sw : sd
        const checks: { dx: number; dy: number; dz: number; state: 0 | 1 }[] = []

        for (let y = 0; y < ph; y++) {
          for (let z = 0; z < pd; z++) {
            for (let x = 0; x < pw; x++) {
              const req: PatternPointState = def.pointPattern[x + pw * (z + pd * y)]
              if (req !== 0 && req !== 1) continue
              const [tx, ty, tz] = transformPatternPoint(x, y, z, sw, sd, k, mirror)
              checks.push({ dx: tx, dy: ty, dz: tz, state: req })
            }
          }
        }

        // Deduplicate symmetric pattern orientations so identical transforms aren't double-counted.
        checks.sort((a, b) => a.dy - b.dy || a.dz - b.dz || a.dx - b.dx)
        const key = `${def.id}:${k}:${mirror ? 1 : 0}:${checks.map((c) => `${c.dx},${c.dy},${c.dz}=${c.state}`).join(';')}`
        if (seen.has(key)) continue
        seen.add(key)

        out.push({
          def,
          k,
          mirror,
          transformId: packTransformId(k, mirror),
          spotW,
          spotH: sh,
          spotD,
          checks,
          weight,
          minSpacingSq
        })
      }
    }
  }
  return out
}

/**
 * Test whether a single multi-block definition matches `grid` at anchor spot `(ax, ay, az)`
 * under transform `(k, mirror)`.
 */
export function matchMultiBlockAt(
  grid: VolumeGrid,
  def: MultiBlockDefinition,
  ax: number,
  ay: number,
  az: number,
  k: Rotation = 0,
  mirror = false
): boolean {
  const [sw, sh, sd] = def.spotSize
  const spotW = k === 1 || k === 3 ? sd : sw
  const spotD = k === 1 || k === 3 ? sw : sd
  const [nx, ny, nz] = grid.dims
  if (ax < 0 || ay < 0 || az < 0 || ax + spotW >= nx || ay + sh >= ny || az + spotD >= nz) {
    return false
  }
  if (def.levels) {
    if (def.levels.min !== undefined && ay < def.levels.min) return false
    if (def.levels.max !== undefined && ay > def.levels.max) return false
  }
  const pw = sw + 1
  const ph = sh + 1
  const pd = sd + 1
  for (let y = 0; y < ph; y++) {
    for (let z = 0; z < pd; z++) {
      for (let x = 0; x < pw; x++) {
        const req = def.pointPattern[x + pw * (z + pd * y)]
        if (req !== 0 && req !== 1) continue
        const [tx, ty, tz] = transformPatternPoint(x, y, z, sw, sd, k, mirror)
        const occ = grid.isOccupied(ax + tx, ay + ty, az + tz) ? 1 : 0
        if (occ !== req) return false
      }
    }
  }
  return true
}

interface CandidateMatch {
  readonly oriented: OrientedMultiBlock
  readonly ax: number
  readonly ay: number
  readonly az: number
  readonly priority: number
}

/**
 * Find and stamp non-overlapping multi-block patterns into a {@link VolumeGrid}.
 *
 * Uses seeded exponential-race priority (`-Math.log(u) / weight`) so selection is weighted,
 * greedy, fast, and 100% deterministic for a given seed.
 */
export function stampMultiBlocks(
  grid: VolumeGrid,
  definitions: readonly MultiBlockDefinition[],
  options: StampMultiBlocksOptions = {}
): StampMultiBlocksResult {
  const sx = Math.max(0, grid.dims[0] - 1)
  const sy = Math.max(0, grid.dims[1] - 1)
  const sz = Math.max(0, grid.dims[2] - 1)
  const totalSpots = sx * sy * sz
  const reserved = options.reservedSpots ?? new Uint8Array(totalSpots)

  if (definitions.length === 0 || totalSpots === 0) {
    return { placements: [], reservedSpots: reserved }
  }

  const orientedList = compileOrientedMultiBlocks(definitions)
  if (orientedList.length === 0) {
    return { placements: [], reservedSpots: reserved }
  }

  const [nx, , nz] = grid.dims
  const layerStride = nx * nz
  const data = grid.data

  const minX = options.bounds ? Math.max(0, Math.floor(options.bounds.min[0])) : 0
  const minY = options.bounds ? Math.max(0, Math.floor(options.bounds.min[1])) : 0
  const minZ = options.bounds ? Math.max(0, Math.floor(options.bounds.min[2])) : 0
  const maxX = options.bounds ? Math.min(sx - 1, Math.floor(options.bounds.max[0])) : sx - 1
  const maxY = options.bounds ? Math.min(sy - 1, Math.floor(options.bounds.max[1])) : sy - 1
  const maxZ = options.bounds ? Math.min(sz - 1, Math.floor(options.bounds.max[2])) : sz - 1

  const rng = createRng(hashSeed(options.seed ?? 1, 0x4d424c4b))
  const candidates: CandidateMatch[] = []

  for (let oi = 0; oi < orientedList.length; oi++) {
    const omb = orientedList[oi]
    const yStart = omb.def.levels?.min !== undefined ? Math.max(minY, omb.def.levels.min) : minY
    const yEnd = omb.def.levels?.max !== undefined ? Math.min(maxY, omb.def.levels.max) : maxY
    const xEnd = Math.min(maxX, sx - omb.spotW)
    const zEnd = Math.min(maxZ, sz - omb.spotD)
    const yMax = Math.min(yEnd, sy - omb.spotH)
    if (minX > xEnd || yStart > yMax || minZ > zEnd) continue

    const checks = omb.checks
    const checkCount = checks.length
    if (checkCount === 0) continue

    for (let ay = yStart; ay <= yMax; ay++) {
      for (let az = minZ; az <= zEnd; az++) {
        for (let ax = minX; ax <= xEnd; ax++) {
          // Quick check: skip if anchor spot is already reserved.
          if (reserved[ax + sx * (az + sz * ay)] !== 0) continue

          let matched = true
          const baseIdx = ax + nx * (az + nz * ay)
          for (let ci = 0; ci < checkCount; ci++) {
            const c = checks[ci]
            const occ = data[baseIdx + c.dx + c.dz * nx + c.dy * layerStride] !== 0 ? 1 : 0
            if (occ !== c.state) {
              matched = false
              break
            }
          }
          if (!matched) continue

          // Verify all covered spots are free.
          let overlap = false
          for (let dy = 0; dy < omb.spotH && !overlap; dy++) {
            for (let dz = 0; dz < omb.spotD && !overlap; dz++) {
              const rowBase = ax + sx * (az + dz + sz * (ay + dy))
              for (let dx = 0; dx < omb.spotW; dx++) {
                if (reserved[rowBase + dx] !== 0) {
                  overlap = true
                  break
                }
              }
            }
          }
          if (overlap) continue
          if (
            options.filterCandidate &&
            !options.filterCandidate(omb.def, [ax, ay, az], [omb.spotW, omb.spotH, omb.spotD], omb.k, omb.mirror)
          ) {
            continue
          }

          // Weighted exponential-race key (smaller priority wins first).
          const u = Math.max(1e-9, rng.next())
          const priority = -Math.log(u) / omb.weight
          candidates.push({ oriented: omb, ax, ay, az, priority })
        }
      }
    }
  }

  // Deterministic order by weighted priority, breaking ties by coordinates and ID.
  candidates.sort(
    (a, b) =>
      a.priority - b.priority ||
      a.ay - b.ay ||
      a.az - b.az ||
      a.ax - b.ax ||
      a.oriented.def.id.localeCompare(b.oriented.def.id)
  )

  const globalMinSpacing = options.globalMinSpacing ?? 0
  const globalMinSpacingSq = globalMinSpacing > 0 ? globalMinSpacing * globalMinSpacing : 0
  const placed: MultiBlockPlacement[] = []
  const allPlaced: MultiBlockPlacement[] = options.existingPlacements ? [...options.existingPlacements] : []

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i]
    const omb = cand.oriented

    // Re-check reservation overlap.
    let overlap = false
    for (let dy = 0; dy < omb.spotH && !overlap; dy++) {
      for (let dz = 0; dz < omb.spotD && !overlap; dz++) {
        const rowBase = cand.ax + sx * (cand.az + dz + sz * (cand.ay + dy))
        for (let dx = 0; dx < omb.spotW; dx++) {
          if (reserved[rowBase + dx] !== 0) {
            overlap = true
            break
          }
        }
      }
    }
    if (overlap) continue

    // Check per-type and global minSpacing against already placed multi-blocks.
    let tooClose = false
    if (omb.minSpacingSq > 0 || globalMinSpacingSq > 0) {
      const cx = cand.ax + omb.spotW * 0.5
      const cy = cand.ay + omb.spotH * 0.5
      const cz = cand.az + omb.spotD * 0.5
      for (let j = 0; j < allPlaced.length; j++) {
        const other = allPlaced[j]
        const ox = other.anchor[0] + other.spotSize[0] * 0.5
        const oy = other.anchor[1] + other.spotSize[1] * 0.5
        const oz = other.anchor[2] + other.spotSize[2] * 0.5
        const ddx = cx - ox
        const ddy = cy - oy
        const ddz = cz - oz
        const distSq = ddx * ddx + ddy * ddy + ddz * ddz
        if (globalMinSpacingSq > 0 && distSq < globalMinSpacingSq) {
          tooClose = true
          break
        }
        if (omb.minSpacingSq > 0 && other.id === omb.def.id && distSq < omb.minSpacingSq) {
          tooClose = true
          break
        }
      }
    }
    if (tooClose) continue

    // Reserve covered spots.
    for (let dy = 0; dy < omb.spotH; dy++) {
      for (let dz = 0; dz < omb.spotD; dz++) {
        const rowBase = cand.ax + sx * (cand.az + dz + sz * (cand.ay + dy))
        for (let dx = 0; dx < omb.spotW; dx++) {
          reserved[rowBase + dx] = 1
        }
      }
    }

    const placement: MultiBlockPlacement = {
      id: omb.def.id,
      anchor: [cand.ax, cand.ay, cand.az],
      spotSize: [omb.spotW, omb.spotH, omb.spotD],
      k: omb.k,
      mirror: omb.mirror,
      transformId: omb.transformId,
      tags: omb.def.tags
    }
    placed.push(placement)
    allPlaced.push(placement)
  }

  return { placements: placed, reservedSpots: reserved }
}

/** Convert a {@link MultiBlockPlacement} into a render-ready {@link SynthesisPlacement}. */
export function multiBlockToSynthesisPlacement(
  mb: MultiBlockPlacement,
  spotDims: Vec3,
  cellSize: Vec3,
  options?: { readonly origin?: Vec3; readonly centerFootprint?: boolean }
): SynthesisPlacement {
  const [sx, sy, sz] = cellSize
  const origin = options?.origin ?? [0, 0, 0]
  const center = options?.centerFootprint ?? true
  const offsetX = origin[0] - (center ? ((spotDims[0] - 1) * sx) / 2 : 0)
  const offsetY = origin[1]
  const offsetZ = origin[2] - (center ? ((spotDims[2] - 1) * sz) / 2 : 0)
  const { rotation, scale } = transformToEulerAndScale(mb.k, mb.mirror)

  const cx = mb.anchor[0] + (mb.spotSize[0] - 1) * 0.5
  const cy = mb.anchor[1]
  const cz = mb.anchor[2] + (mb.spotSize[2] - 1) * 0.5

  return {
    assetId: mb.id,
    position: [offsetX + cx * sx, offsetY + cy * sy, offsetZ + cz * sz],
    rotation,
    scale,
    tags: mb.tags,
    meta: {
      spotX: mb.anchor[0],
      spotY: mb.anchor[1],
      spotZ: mb.anchor[2],
      spanX: mb.spotSize[0],
      spanY: mb.spotSize[1],
      spanZ: mb.spotSize[2],
      k: mb.k,
      mirror: mb.mirror ? 1 : 0,
      transformId: mb.transformId,
      multiBlock: 1
    }
  }
}
