/**
 * Dual-grid `ConfigurationLayer`: converts a `VolumeGrid` of occupancy points into a flat `Uint8Array`
 * of 2×2×2 corner-configuration bytes (`spotDims = [nx - 1, ny - 1, nz - 1]`), supporting exact
 * incremental updates where a single point edit recomputes at most 8 spots.
 *
 * Zero three.js imports.
 */
import type { Vec3 } from '../core/base.ts'
import { CONFIG_TABLE, type ConfigTableEntry } from './config-table.ts'
import type { VolumeBounds, VolumeGrid } from './volume-grid.ts'

/** Diagnostic summary returned by {@link ConfigurationLayer.syncFromGrid} and {@link ConfigurationLayer.updatePoint}. */
export interface ConfigurationUpdateResult {
  /** Number of dual spots whose corner bytes were recomputed (always `<= 8` for a 1-point edit). */
  readonly recomputedCount: number
  /** Flat spot indices whose byte value actually changed. */
  readonly changedSpots: readonly number[]
  /** Inclusive bounding box in spot coordinates covering all changed spots, or `null` if none changed. */
  readonly changedBounds: VolumeBounds | null
}

/**
 * Dual-grid configuration byte layer over a {@link VolumeGrid}.
 *
 * Each spot `(sx, sy, sz)` spans the 8 volume points `(sx + dx, sy + dy, sz + dz)` for `dx, dy, dz ∈ {0, 1}`,
 * packed with `bit = dx + 2*dz + 4*dy`.
 */
export class ConfigurationLayer {
  /** Source volume grid. */
  readonly grid: VolumeGrid
  /** Spot grid dimensions `[nx - 1, ny - 1, nz - 1]`. */
  readonly spotDims: Vec3
  /** Flat array of corner-configuration bytes (`length = sx * sy * sz`, indexed `x + sx * (z + sz * y)`). */
  readonly spots: Uint8Array

  /** Create a `ConfigurationLayer` bound to `grid` and perform the initial full computation. */
  constructor(grid: VolumeGrid) {
    this.grid = grid
    const sx = Math.max(0, grid.dims[0] - 1)
    const sy = Math.max(0, grid.dims[1] - 1)
    const sz = Math.max(0, grid.dims[2] - 1)
    this.spotDims = [sx, sy, sz]
    this.spots = new Uint8Array(sx * sy * sz)
    this.recomputeAll()
    grid.clearDirty()
  }

  /** Total number of dual spots (`sx * sy * sz`). */
  get length(): number {
    return this.spots.length
  }

  /** Compute flat spot index `x + sx * (z + sz * y)`. */
  index(x: number, y: number, z: number): number {
    return x + this.spotDims[0] * (z + this.spotDims[2] * y)
  }

  /** Unpack flat spot index into `[x, y, z]`. */
  coords(idx: number): [number, number, number] {
    const sx = this.spotDims[0]
    const sz = this.spotDims[2]
    const layer = sx * sz
    const y = (idx / layer) | 0
    const rem = idx - y * layer
    const z = (rem / sx) | 0
    const x = rem - z * sx
    return [x, y, z]
  }

  /** Return `true` iff `(x, y, z)` lies within spot grid bounds. */
  inBounds(x: number, y: number, z: number): boolean {
    return x >= 0 && x < this.spotDims[0] && y >= 0 && y < this.spotDims[1] && z >= 0 && z < this.spotDims[2]
  }

  /** Read the 8-bit corner configuration byte at spot `(x, y, z)` (returns `0` if out of bounds). */
  getByte(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return 0
    return this.spots[this.index(x, y, z)]
  }

  /** Read the {@link ConfigTableEntry} for spot `(x, y, z)`. */
  getEntry(x: number, y: number, z: number): ConfigTableEntry {
    return CONFIG_TABLE[this.getByte(x, y, z)]
  }

  /** Compute the exact 8-bit configuration byte for spot `(sx, sy, sz)` directly from `grid.data`. */
  computeSpotByte(sx: number, sy: number, sz: number): number {
    const [nx, , nz] = this.grid.dims
    const p = this.grid.data
    const layerStride = nx * nz
    const i000 = sx + nx * (sz + nz * sy)
    const i001 = i000 + nx
    const i010 = i000 + layerStride
    const i011 = i001 + layerStride

    return (
      (p[i000] !== 0 ? 1 : 0) |
      (p[i000 + 1] !== 0 ? 2 : 0) |
      (p[i001] !== 0 ? 4 : 0) |
      (p[i001 + 1] !== 0 ? 8 : 0) |
      (p[i010] !== 0 ? 16 : 0) |
      (p[i010 + 1] !== 0 ? 32 : 0) |
      (p[i011] !== 0 ? 64 : 0) |
      (p[i011 + 1] !== 0 ? 128 : 0)
    )
  }

  /** Recompute every spot in the layer from `grid.data`. */
  recomputeAll(): void {
    const [sx, sy, sz] = this.spotDims
    if (sx === 0 || sy === 0 || sz === 0) return
    const [nx, , nz] = this.grid.dims
    const p = this.grid.data
    const dst = this.spots
    const layerStride = nx * nz

    let spotIdx = 0
    for (let y = 0; y < sy; y++) {
      const yBase = y * layerStride
      const yTopBase = yBase + layerStride
      for (let z = 0; z < sz; z++) {
        const zBase = yBase + z * nx
        const zNext = zBase + nx
        const zTopBase = yTopBase + z * nx
        const zTopNext = zTopBase + nx
        for (let x = 0; x < sx; x++, spotIdx++) {
          dst[spotIdx] =
            (p[zBase + x] !== 0 ? 1 : 0) |
            (p[zBase + x + 1] !== 0 ? 2 : 0) |
            (p[zNext + x] !== 0 ? 4 : 0) |
            (p[zNext + x + 1] !== 0 ? 8 : 0) |
            (p[zTopBase + x] !== 0 ? 16 : 0) |
            (p[zTopBase + x + 1] !== 0 ? 32 : 0) |
            (p[zTopNext + x] !== 0 ? 64 : 0) |
            (p[zTopNext + x + 1] !== 0 ? 128 : 0)
        }
      }
    }
  }

  /**
   * Recompute ONLY the `<= 8` spots adjacent to a single modified volume point `(px, py, pz)`.
   */
  updatePoint(px: number, py: number, pz: number): ConfigurationUpdateResult {
    const [sx, sy, sz] = this.spotDims
    const x0 = Math.max(0, px - 1)
    const x1 = Math.min(sx - 1, px)
    const y0 = Math.max(0, py - 1)
    const y1 = Math.min(sy - 1, py)
    const z0 = Math.max(0, pz - 1)
    const z1 = Math.min(sz - 1, pz)
    return this.recomputeSpotBox(x0, y0, z0, x1, y1, z1)
  }

  /**
   * Consume the dirty region from `this.grid` and incrementally recompute ONLY the affected spots.
   * For a single-point edit, this recomputes at most 8 spots.
   */
  syncFromGrid(): ConfigurationUpdateResult {
    const dirty = this.grid.consumeDirty()
    if (!dirty) {
      return { recomputedCount: 0, changedSpots: [], changedBounds: null }
    }
    const [sx, sy, sz] = this.spotDims
    if (sx === 0 || sy === 0 || sz === 0) {
      return { recomputedCount: 0, changedSpots: [], changedBounds: null }
    }

    // Fast exact path when a small set of discrete points changed (e.g. single click / brush dab).
    if (dirty.points && dirty.points.length <= 16) {
      const visited = new Set<number>()
      const changedSpots: number[] = []
      let minX = sx
      let minY = sy
      let minZ = sz
      let maxX = -1
      let maxY = -1
      let maxZ = -1
      let recomputedCount = 0

      for (let i = 0; i < dirty.points.length; i++) {
        const [px, py, pz] = this.grid.coords(dirty.points[i])
        const x0 = Math.max(0, px - 1)
        const x1 = Math.min(sx - 1, px)
        const y0 = Math.max(0, py - 1)
        const y1 = Math.min(sy - 1, py)
        const z0 = Math.max(0, pz - 1)
        const z1 = Math.min(sz - 1, pz)
        for (let y = y0; y <= y1; y++) {
          for (let z = z0; z <= z1; z++) {
            for (let x = x0; x <= x1; x++) {
              const sIdx = x + sx * (z + sz * y)
              if (visited.has(sIdx)) continue
              visited.add(sIdx)
              recomputedCount++
              const nextByte = this.computeSpotByte(x, y, z)
              if (this.spots[sIdx] !== nextByte) {
                this.spots[sIdx] = nextByte
                changedSpots.push(sIdx)
                if (x < minX) minX = x
                if (y < minY) minY = y
                if (z < minZ) minZ = z
                if (x > maxX) maxX = x
                if (y > maxY) maxY = y
                if (z > maxZ) maxZ = z
              }
            }
          }
        }
      }

      return {
        recomputedCount,
        changedSpots,
        changedBounds: maxX >= minX ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null
      }
    }

    // Box path for larger edits (fillBox, carve, footprint).
    const { min, max } = dirty.bounds
    const x0 = Math.max(0, min[0] - 1)
    const y0 = Math.max(0, min[1] - 1)
    const z0 = Math.max(0, min[2] - 1)
    const x1 = Math.min(sx - 1, max[0])
    const y1 = Math.min(sy - 1, max[1])
    const z1 = Math.min(sz - 1, max[2])
    return this.recomputeSpotBox(x0, y0, z0, x1, y1, z1)
  }

  private recomputeSpotBox(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number
  ): ConfigurationUpdateResult {
    if (x0 > x1 || y0 > y1 || z0 > z1) {
      return { recomputedCount: 0, changedSpots: [], changedBounds: null }
    }
    const [sx, sy, sz] = this.spotDims
    const changedSpots: number[] = []
    let minX = sx
    let minY = sy
    let minZ = sz
    let maxX = -1
    let maxY = -1
    let maxZ = -1
    let recomputedCount = 0

    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        let sIdx = x0 + sx * (z + sz * y)
        for (let x = x0; x <= x1; x++, sIdx++) {
          recomputedCount++
          const nextByte = this.computeSpotByte(x, y, z)
          if (this.spots[sIdx] !== nextByte) {
            this.spots[sIdx] = nextByte
            changedSpots.push(sIdx)
            if (x < minX) minX = x
            if (y < minY) minY = y
            if (z < minZ) minZ = z
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
            if (z > maxZ) maxZ = z
          }
        }
      }
    }

    return {
      recomputedCount,
      changedSpots,
      changedBounds: maxX >= minX ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null
    }
  }
}
