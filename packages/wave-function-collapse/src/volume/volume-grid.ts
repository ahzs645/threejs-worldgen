/**
 * 3D occupancy lattice (`VolumeGrid`) of volume points (`Uint8Array`, 0 = empty, 1 = solid,
 * values 2..255 reserved for future material IDs) with box CSG helpers, scalar field import,
 * 2D polygon footprint extrusion, and an incremental dirty-region tracker.
 *
 * Indexing matches `WFCGridResult`: `index(x, y, z) = x + nx * (z + nz * y)`.
 *
 * Zero three.js imports.
 */
import type { Vec3 } from '../core/base.ts'

/** Inclusive integer 3D bounding box in volume-point or spot coordinates. */
export interface VolumeBounds {
  /** Inclusive minimum `[x, y, z]`. */
  readonly min: Vec3
  /** Inclusive maximum `[x, y, z]`. */
  readonly max: Vec3
}

/** Snapshot returned by {@link VolumeGrid.consumeDirty}. */
export interface VolumeDirtyRegion {
  /** Inclusive bounding box of all modified volume points since the last consume. */
  readonly bounds: VolumeBounds
  /**
   * Exact flat indices of modified points when the edit count stayed compact (`<= 256`),
   * or `null` when a large bulk edit occurred (callers should iterate `bounds`).
   */
  readonly points: readonly number[] | null
}

/** Options for {@link VolumeGrid.fromField}. */
export interface FromFieldOptions {
  /** Flat index layout of `field`: `'xzy'` (`x + nx*(z + nz*y)`, default) or `'xyz'` (`x + nx*(y + ny*z)`). */
  readonly layout?: 'xzy' | 'xyz'
  /** Occupancy byte written for points `>= threshold` (default `1`). */
  readonly value?: number
}

/** Height specification accepted by {@link VolumeGrid.fromFootprint}. */
export type FootprintHeightSpec = number | ((x: number, z: number) => number) | ArrayLike<number>

/** Options for {@link VolumeGrid.fromFootprint}. */
export interface FromFootprintOptions {
  /**
   * Optional `[cellX, cellZ]` scale when `polygon` vertices are given in world metres rather than grid indices.
   * When omitted, polygon vertices are interpreted directly in volume-point `(x, z)` coordinates.
   */
  readonly cellSize?: readonly [number, number] | Vec3
  /** Optional world-space `[originX, originZ]` offset corresponding to grid `(0, 0)`. */
  readonly origin?: readonly [number, number] | Vec3
  /** Occupancy byte written inside the extruded footprint (default `1`). */
  readonly value?: number
}

const MAX_EXACT_DIRTY_POINTS = 256

/** Test whether 2D point `(px, pz)` lies inside (or on an edge of) a simple polygon via ray casting. */
function pointInPolygon2D(px: number, pz: number, polygon: readonly (readonly [number, number])[]): boolean {
  const n = polygon.length
  if (n < 3) return false
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i][0]
    const zi = polygon[i][1]
    const xj = polygon[j][0]
    const zj = polygon[j][1]
    const intersects = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

/**
 * 3D volume-point occupancy grid backing the dual-grid configuration layer.
 *
 * Points sit at integer coordinates `(x, y, z) ∈ [0, nx) × [0, ny) × [0, nz)`.
 * A grid of dimensions `[nx, ny, nz]` induces `[nx - 1, ny - 1, nz - 1]` dual spots.
 */
export class VolumeGrid {
  /** Grid dimensions `[nx, ny, nz]` in volume points. */
  readonly dims: Vec3
  /** Underlying flat occupancy array (`0` = empty, non-zero = solid / material ID). */
  readonly data: Uint8Array

  private dirtyMinX = 0
  private dirtyMinY = 0
  private dirtyMinZ = 0
  private dirtyMaxX = -1
  private dirtyMaxY = -1
  private dirtyMaxZ = -1
  private dirtyPointList: number[] | null = []

  /** Create a new empty `VolumeGrid` (or wrap an existing `Uint8Array` of length `nx * ny * nz`). */
  constructor(dims: Vec3, initialData?: Uint8Array) {
    const nx = Math.max(1, Math.floor(dims[0]))
    const ny = Math.max(1, Math.floor(dims[1]))
    const nz = Math.max(1, Math.floor(dims[2]))
    this.dims = [nx, ny, nz]
    const total = nx * ny * nz
    if (initialData) {
      if (initialData.length !== total) {
        throw new Error(
          `VolumeGrid initialData length ${initialData.length} does not match ${nx}×${ny}×${nz} = ${total}.`
        )
      }
      this.data = initialData
    } else {
      this.data = new Uint8Array(total)
    }
  }

  /** Total number of volume points (`nx * ny * nz`). */
  get length(): number {
    return this.data.length
  }

  /** Compute flat index `x + nx * (z + nz * y)`. */
  index(x: number, y: number, z: number): number {
    return x + this.dims[0] * (z + this.dims[2] * y)
  }

  /** Unpack flat point index back into `[x, y, z]`. */
  coords(idx: number): [number, number, number] {
    const nx = this.dims[0]
    const nz = this.dims[2]
    const layer = nx * nz
    const y = (idx / layer) | 0
    const rem = idx - y * layer
    const z = (rem / nx) | 0
    const x = rem - z * nx
    return [x, y, z]
  }

  /** Return `true` iff `(x, y, z)` lies within grid bounds. */
  inBounds(x: number, y: number, z: number): boolean {
    return x >= 0 && x < this.dims[0] && y >= 0 && y < this.dims[1] && z >= 0 && z < this.dims[2]
  }

  /** Read the occupancy value at `(x, y, z)`, returning `0` when out of bounds. */
  get(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return 0
    return this.data[this.index(x, y, z)]
  }

  /** Return `true` iff `(x, y, z)` is in bounds and occupied (`value !== 0`). */
  isOccupied(x: number, y: number, z: number): boolean {
    return this.get(x, y, z) !== 0
  }

  /**
   * Set the occupancy byte at `(x, y, z)` (`boolean` maps to `1` / `0`).
   * Returns `true` if the stored value changed and records the edit in the dirty tracker.
   */
  set(x: number, y: number, z: number, value: number | boolean): boolean {
    if (!this.inBounds(x, y, z)) return false
    const next = typeof value === 'boolean' ? (value ? 1 : 0) : value & 0xff
    const idx = this.index(x, y, z)
    if (this.data[idx] === next) return false
    this.data[idx] = next
    this.recordDirtyPoint(x, y, z, idx)
    return true
  }

  /** Toggle occupancy at `(x, y, z)` between `0` and `fillValue` (default `1`), returning the new value. */
  toggle(x: number, y: number, z: number, fillValue = 1): number {
    if (!this.inBounds(x, y, z)) return 0
    const next = this.get(x, y, z) !== 0 ? 0 : fillValue & 0xff
    this.set(x, y, z, next)
    return next
  }

  /**
   * Fill an inclusive axis-aligned box `[min, max]` with `value` (default `1`).
   * Returns the number of points whose values actually changed.
   */
  fillBox(min: Vec3, max: Vec3, value: number | boolean = 1): number {
    const [nx, ny, nz] = this.dims
    const x0 = Math.max(0, Math.floor(Math.min(min[0], max[0])))
    const y0 = Math.max(0, Math.floor(Math.min(min[1], max[1])))
    const z0 = Math.max(0, Math.floor(Math.min(min[2], max[2])))
    const x1 = Math.min(nx - 1, Math.floor(Math.max(min[0], max[0])))
    const y1 = Math.min(ny - 1, Math.floor(Math.max(min[1], max[1])))
    const z1 = Math.min(nz - 1, Math.floor(Math.max(min[2], max[2])))
    if (x0 > x1 || y0 > y1 || z0 > z1) return 0

    const next = typeof value === 'boolean' ? (value ? 1 : 0) : value & 0xff
    const boxCount = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1)
    const trackExact = this.dirtyPointList !== null && this.dirtyPointList.length + boxCount <= MAX_EXACT_DIRTY_POINTS
    if (!trackExact) this.dirtyPointList = null

    let changed = 0
    let cMinX = x1
    let cMinY = y1
    let cMinZ = z1
    let cMaxX = x0
    let cMaxY = y0
    let cMaxZ = z0

    for (let y = y0; y <= y1; y++) {
      const yOff = y * nz
      for (let z = z0; z <= z1; z++) {
        let idx = x0 + nx * (z + yOff)
        for (let x = x0; x <= x1; x++, idx++) {
          if (this.data[idx] !== next) {
            this.data[idx] = next
            changed++
            if (x < cMinX) cMinX = x
            if (y < cMinY) cMinY = y
            if (z < cMinZ) cMinZ = z
            if (x > cMaxX) cMaxX = x
            if (y > cMaxY) cMaxY = y
            if (z > cMaxZ) cMaxZ = z
            if (this.dirtyPointList !== null) this.dirtyPointList.push(idx)
          }
        }
      }
    }

    if (changed > 0) {
      this.expandDirtyBounds(cMinX, cMinY, cMinZ, cMaxX, cMaxY, cMaxZ)
    }
    return changed
  }

  /** Carve (clear to `0`) an inclusive axis-aligned box `[min, max]`. Returns the number of changed points. */
  carve(min: Vec3, max: Vec3): number {
    return this.fillBox(min, max, 0)
  }

  /** Clear all occupied points to `0` and mark the grid dirty if anything changed. */
  clear(): number {
    return this.fillBox([0, 0, 0], [this.dims[0] - 1, this.dims[1] - 1, this.dims[2] - 1], 0)
  }

  /** Return total number of occupied (`!== 0`) volume points. */
  countOccupied(): number {
    let count = 0
    for (let i = 0; i < this.data.length; i++) {
      if (this.data[i] !== 0) count++
    }
    return count
  }

  /** Whether any point has been modified since the last {@link consumeDirty} / {@link clearDirty}. */
  get hasDirty(): boolean {
    return this.dirtyMaxX >= this.dirtyMinX
  }

  /** Current inclusive dirty point bounding box, or `null` when clean. */
  get dirtyBounds(): VolumeBounds | null {
    if (!this.hasDirty) return null
    return {
      min: [this.dirtyMinX, this.dirtyMinY, this.dirtyMinZ],
      max: [this.dirtyMaxX, this.dirtyMaxY, this.dirtyMaxZ]
    }
  }

  /** Mark the entire volume grid as dirty (e.g. after bulk external mutation). */
  markAllDirty(): void {
    this.dirtyMinX = 0
    this.dirtyMinY = 0
    this.dirtyMinZ = 0
    this.dirtyMaxX = this.dims[0] - 1
    this.dirtyMaxY = this.dims[1] - 1
    this.dirtyMaxZ = this.dims[2] - 1
    this.dirtyPointList = null
  }

  /** Clear the dirty tracker without returning a region. */
  clearDirty(): void {
    this.dirtyMinX = 0
    this.dirtyMinY = 0
    this.dirtyMinZ = 0
    this.dirtyMaxX = -1
    this.dirtyMaxY = -1
    this.dirtyMaxZ = -1
    this.dirtyPointList = []
  }

  /** Return the accumulated dirty region and reset the dirty tracker to clean. */
  consumeDirty(): VolumeDirtyRegion | null {
    if (!this.hasDirty) return null
    const region: VolumeDirtyRegion = {
      bounds: {
        min: [this.dirtyMinX, this.dirtyMinY, this.dirtyMinZ],
        max: [this.dirtyMaxX, this.dirtyMaxY, this.dirtyMaxZ]
      },
      points: this.dirtyPointList ? [...this.dirtyPointList] : null
    }
    this.clearDirty()
    return region
  }

  /** Deep copy of this `VolumeGrid` (starts with a clean dirty tracker). */
  clone(): VolumeGrid {
    return new VolumeGrid(this.dims, new Uint8Array(this.data))
  }

  /**
   * Remove any occupied points that are not 6-connected to the ground plane (`y = 0`),
   * eliminating disconnected floating pieces. Returns the number of pruned points.
   */
  pruneFloatingPoints(): number {
    const [nx, ny, nz] = this.dims
    const total = this.data.length
    const grounded = new Uint8Array(total)
    const queue = new Int32Array(total)
    let qHead = 0
    let qTail = 0

    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const idx = x + nx * z
        if (this.data[idx] !== 0) {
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
      if (x + 1 < nx) {
        const ni = cur + 1
        if (!grounded[ni] && this.data[ni] !== 0) {
          grounded[ni] = 1
          queue[qTail++] = ni
        }
      }
      if (x > 0) {
        const ni = cur - 1
        if (!grounded[ni] && this.data[ni] !== 0) {
          grounded[ni] = 1
          queue[qTail++] = ni
        }
      }
      if (z + 1 < nz) {
        const ni = cur + nx
        if (!grounded[ni] && this.data[ni] !== 0) {
          grounded[ni] = 1
          queue[qTail++] = ni
        }
      }
      if (z > 0) {
        const ni = cur - nx
        if (!grounded[ni] && this.data[ni] !== 0) {
          grounded[ni] = 1
          queue[qTail++] = ni
        }
      }
      if (y + 1 < ny) {
        const ni = cur + layer
        if (!grounded[ni] && this.data[ni] !== 0) {
          grounded[ni] = 1
          queue[qTail++] = ni
        }
      }
      if (y > 0) {
        const ni = cur - layer
        if (!grounded[ni] && this.data[ni] !== 0) {
          grounded[ni] = 1
          queue[qTail++] = ni
        }
      }
    }

    let pruned = 0
    for (let i = 0; i < total; i++) {
      if (this.data[i] !== 0 && !grounded[i]) {
        const [px, py, pz] = this.coords(i)
        this.set(px, py, pz, 0)
        pruned++
      }
    }
    return pruned
  }

  /**
   * Ensure the top lattice layer (`y = dims[1] - 1`) is empty so dual-grid roof spots close cleanly
   * over every occupied column. Returns the number of cleared points.
   */
  ensureClosedRoof(): number {
    const [nx, ny, nz] = this.dims
    if (ny < 2) return 0
    return this.carve([0, ny - 1, 0], [nx - 1, ny - 1, nz - 1])
  }

  /**
   * Import a 3D scalar field (such as a gradient-descent massing `"solid"` field) by thresholding
   * values `>= threshold` to `value` (default `1`).
   */
  static fromField(
    field: Float32Array | ArrayLike<number>,
    dims: Vec3,
    threshold = 0.5,
    options?: FromFieldOptions
  ): VolumeGrid {
    const grid = new VolumeGrid(dims)
    const [nx, ny, nz] = grid.dims
    const expected = nx * ny * nz
    if (field.length < expected) {
      throw new Error(`VolumeGrid.fromField: field length ${field.length} < ${nx}×${ny}×${nz} = ${expected}.`)
    }
    const layout = options?.layout ?? 'xzy'
    const fill = (options?.value ?? 1) & 0xff
    const dst = grid.data

    if (layout === 'xzy') {
      for (let i = 0; i < expected; i++) {
        if (field[i] >= threshold) dst[i] = fill
      }
    } else {
      for (let y = 0; y < ny; y++) {
        for (let z = 0; z < nz; z++) {
          for (let x = 0; x < nx; x++) {
            const srcIdx = x + nx * (y + ny * z)
            if (field[srcIdx] >= threshold) {
              dst[x + nx * (z + nz * y)] = fill
            }
          }
        }
      }
    }
    grid.markAllDirty()
    return grid
  }

  /**
   * Rasterize a 2D polygon footprint with per-column height rules into a `VolumeGrid`.
   *
   * `heights` may be a uniform height (in volume points), a callback `(x, z) => height`,
   * or a flat `nx * nz` height array indexed `x + z * nx`.
   */
  static fromFootprint(
    polygon: readonly (readonly [number, number])[],
    heights: FootprintHeightSpec,
    dims: Vec3,
    options?: FromFootprintOptions
  ): VolumeGrid {
    const grid = new VolumeGrid(dims)
    const [nx, ny, nz] = grid.dims
    const cellX = options?.cellSize ? options.cellSize[0] : 1
    const cellZ = options?.cellSize ? (options.cellSize.length === 3 ? options.cellSize[2] : options.cellSize[1]) : 1
    const origX = options?.origin ? options.origin[0] : 0
    const origZ = options?.origin ? (options.origin.length === 3 ? options.origin[2] : options.origin[1]) : 0
    const fill = (options?.value ?? 1) & 0xff

    const getHeight =
      typeof heights === 'number'
        ? () => heights
        : typeof heights === 'function'
          ? heights
          : (x: number, z: number) => heights[x + z * nx] ?? 0

    for (let z = 0; z < nz; z++) {
      const wz = origZ + z * cellZ
      for (let x = 0; x < nx; x++) {
        const wx = origX + x * cellX
        if (!pointInPolygon2D(wx, wz, polygon)) continue
        const h = Math.min(ny, Math.max(0, Math.floor(getHeight(x, z))))
        for (let y = 0; y < h; y++) {
          grid.data[x + nx * (z + nz * y)] = fill
        }
      }
    }
    grid.markAllDirty()
    return grid
  }

  private recordDirtyPoint(x: number, y: number, z: number, idx: number): void {
    this.expandDirtyBounds(x, y, z, x, y, z)
    if (this.dirtyPointList !== null) {
      if (this.dirtyPointList.length >= MAX_EXACT_DIRTY_POINTS) {
        this.dirtyPointList = null
      } else {
        this.dirtyPointList.push(idx)
      }
    }
  }

  private expandDirtyBounds(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    if (!this.hasDirty) {
      this.dirtyMinX = x0
      this.dirtyMinY = y0
      this.dirtyMinZ = z0
      this.dirtyMaxX = x1
      this.dirtyMaxY = y1
      this.dirtyMaxZ = z1
    } else {
      if (x0 < this.dirtyMinX) this.dirtyMinX = x0
      if (y0 < this.dirtyMinY) this.dirtyMinY = y0
      if (z0 < this.dirtyMinZ) this.dirtyMinZ = z0
      if (x1 > this.dirtyMaxX) this.dirtyMaxX = x1
      if (y1 > this.dirtyMaxY) this.dirtyMaxY = y1
      if (z1 > this.dirtyMaxZ) this.dirtyMaxZ = z1
    }
  }
}
