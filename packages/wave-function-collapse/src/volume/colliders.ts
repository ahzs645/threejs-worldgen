/**
 * Greedy 3D box collider builder over full {@link VolumeGrid} points.
 *
 * Merges maximal axis-aligned runs of occupied volume points along X, Z, and Y into minimal
 * non-overlapping axis-aligned bounding boxes whose union matches the occupied octant envelope.
 *
 * Zero three.js imports.
 */
import type { Vec3 } from '../core/base.ts'
import { DEFAULT_SPOT_SIZE } from './configset.ts'
import type { VolumeBounds, VolumeGrid } from './volume-grid.ts'

/** One greedy-merged axis-aligned box collider in both point-grid and world coordinates. */
export interface VolumeColliderBox {
  /** Inclusive minimum volume point `[x, y, z]`. */
  readonly minPoint: Vec3
  /** Inclusive maximum volume point `[x, y, z]`. */
  readonly maxPoint: Vec3
  /** World-space minimum corner `[x, y, z]` in metres. */
  readonly min: Vec3
  /** World-space maximum corner `[x, y, z]` in metres. */
  readonly max: Vec3
  /** World-space box center `[cx, cy, cz]` in metres (ready for Rapier `<CuboidCollider position={center} />`). */
  readonly center: Vec3
  /** World-space half-extents `[hx, hy, hz]` in metres (ready for Rapier `<CuboidCollider args={halfExtents} />`). */
  readonly halfExtents: Vec3
}

/** Options for {@link buildGreedyColliders}. */
export interface GreedyColliderOptions {
  /** Volume point pitch / spot size `[sx, sy, sz]` in metres (default `[3.0, 3.2, 3.0]`). */
  readonly cellSize?: Vec3
  /** World-space origin `[x, y, z]` in metres (default `[0, 0, 0]`). */
  readonly origin?: Vec3
  /** Center XZ footprint around `origin` (matching `detailSolutionToPlacements`, default `true`). */
  readonly centerFootprint?: boolean
  /**
   * Clamp outer boundary point boxes to the dual spot-grid envelope `[0, (nx-1)*sx] × [0, (ny-1)*sy] × [0, (nz-1)*sz]`
   * so colliders align flush with rendered octants (default `true`).
   */
  readonly clampToSpotEnvelope?: boolean
  /** Optional point-space bounding box to restrict collider generation to a sub-region / chunk. */
  readonly pointBounds?: VolumeBounds
}

/**
 * Merge occupied points of `grid` into a compact list of non-overlapping 3D {@link VolumeColliderBox}es
 * using greedy X -> Z -> Y run merging.
 */
export function buildGreedyColliders(grid: VolumeGrid, options: GreedyColliderOptions = {}): VolumeColliderBox[] {
  const [nx, ny, nz] = grid.dims
  const [sx, sy, sz] = options.cellSize ?? DEFAULT_SPOT_SIZE
  const origin = options.origin ?? [0, 0, 0]
  const center = options.centerFootprint ?? true
  const clamp = options.clampToSpotEnvelope ?? true

  // Spot (0,0,0) center is at offsetX, offsetZ; its min corner (point 0) sits at offsetX - sx/2, offsetZ - sz/2.
  const spotCountX = Math.max(0, nx - 1)
  const spotCountY = Math.max(0, ny - 1)
  const spotCountZ = Math.max(0, nz - 1)
  const spotOffsetX = origin[0] - (center ? ((spotCountX - 1) * sx) / 2 : 0)
  const spotOffsetY = origin[1]
  const spotOffsetZ = origin[2] - (center ? ((spotCountZ - 1) * sz) / 2 : 0)
  const pointOriginX = spotOffsetX - sx * 0.5
  const pointOriginY = spotOffsetY
  const pointOriginZ = spotOffsetZ - sz * 0.5

  const envMinX = pointOriginX
  const envMaxX = pointOriginX + spotCountX * sx
  const envMinY = pointOriginY
  const envMaxY = pointOriginY + spotCountY * sy
  const envMinZ = pointOriginZ
  const envMaxZ = pointOriginZ + spotCountZ * sz

  const xStart = options.pointBounds ? Math.max(0, Math.floor(options.pointBounds.min[0])) : 0
  const yStart = options.pointBounds ? Math.max(0, Math.floor(options.pointBounds.min[1])) : 0
  const zStart = options.pointBounds ? Math.max(0, Math.floor(options.pointBounds.min[2])) : 0
  const xEnd = options.pointBounds ? Math.min(nx - 1, Math.floor(options.pointBounds.max[0])) : nx - 1
  const yEnd = options.pointBounds ? Math.min(ny - 1, Math.floor(options.pointBounds.max[1])) : ny - 1
  const zEnd = options.pointBounds ? Math.min(nz - 1, Math.floor(options.pointBounds.max[2])) : nz - 1

  if (xStart > xEnd || yStart > yEnd || zStart > zEnd) return []

  const visited = new Uint8Array(grid.length)
  const data = grid.data
  const layerStride = nx * nz
  const boxes: VolumeColliderBox[] = []

  const isFreeOccupied = (x: number, y: number, z: number): boolean => {
    const idx = x + z * nx + y * layerStride
    return data[idx] !== 0 && visited[idx] === 0
  }

  for (let y = yStart; y <= yEnd; y++) {
    for (let z = zStart; z <= zEnd; z++) {
      for (let x = xStart; x <= xEnd; x++) {
        if (!isFreeOccupied(x, y, z)) continue

        // 1. Expand along +X.
        let w = 1
        while (x + w <= xEnd && isFreeOccupied(x + w, y, z)) {
          w++
        }

        // 2. Expand along +Z while the full X-run is occupied and unvisited.
        let d = 1
        while (z + d <= zEnd) {
          let rowOk = true
          const zNext = z + d
          for (let dx = 0; dx < w; dx++) {
            if (!isFreeOccupied(x + dx, y, zNext)) {
              rowOk = false
              break
            }
          }
          if (!rowOk) break
          d++
        }

        // 3. Expand along +Y while the full X×Z slab is occupied and unvisited.
        let h = 1
        while (y + h <= yEnd) {
          let slabOk = true
          const yNext = y + h
          for (let dz = 0; dz < d && slabOk; dz++) {
            const rowBase = x + (z + dz) * nx + yNext * layerStride
            for (let dx = 0; dx < w; dx++) {
              const idx = rowBase + dx
              if (data[idx] === 0 || visited[idx] !== 0) {
                slabOk = false
                break
              }
            }
          }
          if (!slabOk) break
          h++
        }

        // Mark w × h × d block visited.
        for (let dy = 0; dy < h; dy++) {
          const yOff = (y + dy) * layerStride
          for (let dz = 0; dz < d; dz++) {
            const rowBase = x + (z + dz) * nx + yOff
            for (let dx = 0; dx < w; dx++) {
              visited[rowBase + dx] = 1
            }
          }
        }

        const x1 = x + w - 1
        const y1 = y + h - 1
        const z1 = z + d - 1

        let wx0 = pointOriginX + (x - 0.5) * sx
        let wx1 = pointOriginX + (x1 + 0.5) * sx
        let wy0 = pointOriginY + (y - 0.5) * sy
        let wy1 = pointOriginY + (y1 + 0.5) * sy
        let wz0 = pointOriginZ + (z - 0.5) * sz
        let wz1 = pointOriginZ + (z1 + 0.5) * sz

        if (clamp && spotCountX > 0 && spotCountY > 0 && spotCountZ > 0) {
          wx0 = Math.max(envMinX, wx0)
          wx1 = Math.min(envMaxX, wx1)
          wy0 = Math.max(envMinY, wy0)
          wy1 = Math.min(envMaxY, wy1)
          wz0 = Math.max(envMinZ, wz0)
          wz1 = Math.min(envMaxZ, wz1)
        }

        if (wx1 <= wx0 || wy1 <= wy0 || wz1 <= wz0) continue

        const cx = (wx0 + wx1) * 0.5
        const cy = (wy0 + wy1) * 0.5
        const cz = (wz0 + wz1) * 0.5
        const hx = (wx1 - wx0) * 0.5
        const hy = (wy1 - wy0) * 0.5
        const hz = (wz1 - wz0) * 0.5

        boxes.push({
          minPoint: [x, y, z],
          maxPoint: [x1, y1, z1],
          min: [wx0, wy0, wz0],
          max: [wx1, wy1, wz1],
          center: [cx, cy, cz],
          halfExtents: [hx, hy, hz]
        })
      }
    }
  }

  return boxes
}
