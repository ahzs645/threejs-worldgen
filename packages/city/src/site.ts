import type { LocalFrame, WorldSample } from 'threejs-biomes'

const frameFns = new WeakMap<SiteFn, LocalFrame>()

/** Ground under one point: terrain height and the water surface there (`NaN` where dry). */
export interface SitePoint {
  /** Terrain height (local y), metres. */
  height: number
  /** Water surface height, or `NaN` where the ground is dry. */
  waterLevel: number
}

/** Anything that can say how high the ground is and whether it is under water. */
export type SiteFn = (x: number, z: number) => SitePoint

/**
 * The ground under a settlement, sampled once on a regular grid so the whole generator (roads,
 * lots, terrain flattening) reads cheap bilinear lookups instead of the full world noise. Pure data:
 * build it from a world frame with {@link Site.fromFrame}, or from any {@link SiteFn} (tests do).
 */
export class Site {
  /** West edge (min x) of the grid. */
  readonly minX: number
  /** North edge (min z) of the grid. */
  readonly minZ: number
  /** Grid spacing, metres. */
  readonly cell: number
  /** Samples per side. */
  readonly count: number
  /** Heights, row-major (z rows of x samples). */
  readonly heights: Float32Array
  /** Water surface per sample, `NaN` where dry. */
  readonly water: Float32Array

  /** Allocates an unsampled grid of `count × count` samples, `cell` metres apart, from (`minX`, `minZ`). */
  constructor(minX: number, minZ: number, cell: number, count: number) {
    this.minX = minX
    this.minZ = minZ
    this.cell = cell
    this.count = count
    this.heights = new Float32Array(count * count)
    this.water = new Float32Array(count * count)
  }

  /** Samples one grid row (`j`) from `fn`; {@link Site.fill} calls it for every row. */
  fillRow(fn: SiteFn, j: number): void {
    const n = this.count
    const frame = frameFns.get(fn)
    if (frame) {
      if (!this.radialHeights) this.radialHeights = new Float32Array(n * n)
      this.sphereFrame = frame
    } else if (j === 0 && this.radialHeights) {
      this.radialHeights = null
      this.sphereFrame = null
    }
    const radial = this.radialHeights
    const z = this.minZ + j * this.cell
    for (let i = 0; i < n; i++) {
      const x = this.minX + i * this.cell
      const p = fn(x, z)
      const k = j * n + i
      this.heights[k] = p.height
      this.water[k] = p.waterLevel
      if (radial && frame) radial[k] = Site.toRadial(frame, x, z, p.height, this.tmp)
    }
  }

  /** Samples every row. */
  fill(fn: SiteFn): this {
    for (let j = 0; j < this.count; j++) this.fillRow(fn, j)
    return this
  }

  /** A square grid centred on (`cx`, `cz`) reaching `radius` metres out, `cell` metres apart (unsampled). */
  static around(cx: number, cz: number, radius: number, cell: number): Site {
    const count = Math.max(2, Math.ceil((radius * 2) / cell) + 1)
    return new Site(cx - radius, cz - radius, cell, count)
  }

  /** Reads ground height and water from a world frame (`frame.sample`). */
  static frameFn(frame: LocalFrame): SiteFn {
    let s: WorldSample | undefined
    const out: SitePoint = { height: 0, waterLevel: NaN }
    const fn: SiteFn = (x, z) => {
      s = frame.sample(x, z, s)
      out.height = s.elevation
      out.waterLevel = s.waterLevel > s.elevation ? s.waterLevel : NaN
      return out
    }
    const [ox, oy, oz] = frame.origin
    if (Math.hypot(ox, oy, oz) > 0) frameFns.set(fn, frame)
    return fn
  }

  /** Builds and fills a grid from a world frame. */
  static fromFrame(frame: LocalFrame, cx: number, cz: number, radius: number, cell: number): Site {
    return Site.around(cx, cz, radius, cell).fill(Site.frameFn(frame))
  }

  /** Bilinear terrain height (clamped to the grid). */
  height(x: number, z: number): number {
    return this.bilinear(this.heights, x, z)
  }

  /** True where the ground is under water (more than half of the surrounding samples are wet). */
  wet(x: number, z: number): boolean {
    const n = this.count
    const fx = Math.min(n - 1, Math.max(0, (x - this.minX) / this.cell))
    const fz = Math.min(n - 1, Math.max(0, (z - this.minZ) / this.cell))
    const i = Math.min(n - 2, Math.floor(fx)),
      j = Math.min(n - 2, Math.floor(fz))
    const tx = fx - i,
      tz = fz - j
    const w = (k: number) => (this.water[k] === this.water[k] ? 1 : 0)
    const a = w(j * n + i) * (1 - tx) + w(j * n + i + 1) * tx
    const b = w((j + 1) * n + i) * (1 - tx) + w((j + 1) * n + i + 1) * tx
    return a * (1 - tz) + b * tz > 0.5
  }

  /** Highest water surface among the four surrounding samples, or `NaN` if all are dry. */
  waterLevel(x: number, z: number): number {
    const n = this.count
    const i = Math.min(n - 2, Math.max(0, Math.floor((x - this.minX) / this.cell)))
    const j = Math.min(n - 2, Math.max(0, Math.floor((z - this.minZ) / this.cell)))
    let level = NaN
    for (const k of [j * n + i, j * n + i + 1, (j + 1) * n + i, (j + 1) * n + i + 1]) {
      const w = this.water[k]
      if (w === w && !(level >= w)) level = w
    }
    return level
  }

  /**
   * Height gradient (dh/dx, dh/dz) by central differences over one cell. On spherical frames this
   * differentiates curvature-free radial elevations so planet drop never fakes terrain steepness.
   */
  gradient(x: number, z: number, out: [number, number] = [0, 0]): [number, number] {
    const e = this.cell
    const a = this.radialHeights ?? this.heights
    out[0] = (this.bilinear(a, x + e, z) - this.bilinear(a, x - e, z)) / (2 * e)
    out[1] = (this.bilinear(a, x, z + e) - this.bilinear(a, x, z - e)) / (2 * e)
    return out
  }

  /** Slope (rise / run). */
  slope(x: number, z: number): number {
    const g = this.gradient(x, z, this.g)
    return Math.hypot(g[0], g[1])
  }

  /** Returns a radial-elevation view of this site for curvature-free road grading on spheres (else `this`). */
  radialSite(): Site {
    if (!this.radialHeights || !this.sphereFrame) return this
    const out = new Site(this.minX, this.minZ, this.cell, this.count)
    out.heights.set(this.radialHeights)
    const n = this.count
    for (let j = 0; j < n; j++) {
      const z = this.minZ + j * this.cell
      for (let i = 0; i < n; i++) {
        const k = j * n + i
        const w = this.water[k]
        out.water[k] = w === w ? Site.toRadial(this.sphereFrame, this.minX + i * this.cell, z, w, this.tmp) : NaN
      }
    }
    return out
  }

  /** Converts a radial elevation back to frame-local height `y` (identity on flat worlds). */
  toFrameHeight(x: number, z: number, radialY: number): number {
    if (!this.sphereFrame) return radialY
    return Site.toFrame(this.sphereFrame, x, z, radialY, this.tmp)
  }

  /** True if (x, z) lies inside the sampled area. */
  contains(x: number, z: number): boolean {
    const size = (this.count - 1) * this.cell
    return x >= this.minX && z >= this.minZ && x <= this.minX + size && z <= this.minZ + size
  }

  private g: [number, number] = [0, 0]
  private tmp: [number, number, number] = [0, 0, 0]
  private radialHeights: Float32Array | null = null
  private sphereFrame: LocalFrame | null = null

  private static frameFactors(
    frame: LocalFrame,
    x: number,
    z: number,
    tmp: [number, number, number]
  ): [number, number] | null {
    const [ox, oy, oz] = frame.origin
    const R = Math.hypot(ox, oy, oz)
    if (R <= 0) return null
    const p = frame.basePoint(x, z, tmp)
    const len = Math.hypot(p[0], p[1], p[2]) || 1
    const u = frame.up
    const cos = (p[0] * u[0] + p[1] * u[1] + p[2] * u[2]) / len
    return [cos, R - R * cos]
  }

  private static toRadial(frame: LocalFrame, x: number, z: number, y: number, tmp: [number, number, number]): number {
    const f = Site.frameFactors(frame, x, z, tmp)
    if (!f) return y
    return f[0] > 1e-6 ? (y + f[1]) / f[0] : y
  }

  private static toFrame(
    frame: LocalFrame,
    x: number,
    z: number,
    radialY: number,
    tmp: [number, number, number]
  ): number {
    const f = Site.frameFactors(frame, x, z, tmp)
    if (!f) return radialY
    return radialY * f[0] - f[1]
  }

  private bilinear(a: Float32Array, x: number, z: number): number {
    const n = this.count
    const fx = Math.min(n - 1, Math.max(0, (x - this.minX) / this.cell))
    const fz = Math.min(n - 1, Math.max(0, (z - this.minZ) / this.cell))
    const i = Math.min(n - 2, Math.floor(fx)),
      j = Math.min(n - 2, Math.floor(fz))
    const tx = fx - i,
      tz = fz - j
    const k = j * n + i
    return (a[k] * (1 - tx) + a[k + 1] * tx) * (1 - tz) + (a[k + n] * (1 - tx) + a[k + n + 1] * tx) * tz
  }
}
