import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { DEFAULT_VOXEL, voxelSnap, type HeightFn, type VoxelOptions } from 'threejs-heightfield'
import { poissonDisk } from './poisson.ts'
import { fbm2, hash, hashString, mulberry32 } from './random.ts'

/** Clumping noise: instances gather in patches with clearings between them. */
export interface ScatterCluster {
  /** Size of the patches, in metres (noise wavelength). */
  scale: number
  /** 0..1: the share of land that is clearing. 0.5 = about half the ground is in a patch. */
  threshold: number
  /** 0 = no clumping, 1 = nothing at all in clearings. Values between thin clearings out partially. */
  strength: number
}

/** A density as a constant or a function of world position (for example a biome weight). */
export type DensityFn = (x: number, z: number) => number

/**
 * A function as plain data, so a worker can rebuild it: the name of a rule that both the main thread and the workers
 * know (see `ScatterRules`) and the rule's parameters (anything `structuredClone` copies).
 */
export interface RuleSpec {
  /** Name of the rule in `ScatterRules.density` (layer densities) or `ScatterRules.height` (terrain). */
  rule: string
  /** The rule's parameters. */
  params?: unknown
}

/** The placement rules of one layer: where its instances go, and how each is scaled and turned. */
export interface PlacementRules {
  /** Layer name. Also seeds the layer's clumping noise, so renaming a layer moves its patches. */
  name: string
  /**
   * Layers with the same `group` share one blue-noise point set and never overlap: each point goes to at most one
   * layer, chosen by comparing a per-point random number against the layers' densities (in layer order). The group's
   * `spacing` is the first layer's. Defaults to the layer's own `name` (its own point set).
   */
  group?: string
  /** Minimum distance between instances, in metres (Poisson-disk radius). */
  spacing: number
  /**
   * Probability (0..1) of keeping each blue-noise point, constant or per world position. The function form lets
   * biome weights drive it; the {@link RuleSpec} form does too and also lets tiles build on worker threads.
   * Within a group, densities that add up to more than 1 are normalised.
   */
  density: number | DensityFn | RuleSpec
  /** Lowest terrain slope (rise / run) that gets instances. */
  minSlope: number
  /** Steepest terrain slope (rise / run) that gets instances. `Infinity` = no limit. */
  maxSlope: number
  /** Lowest terrain height, in metres. */
  minHeight: number
  /** Highest terrain height, in metres. */
  maxHeight: number
  /** Clumping into patches and clearings, or `null` for an even spread. */
  cluster: ScatterCluster | null
  /** Uniform scale range `[min, max]`; each instance picks a random value in it. */
  scale: [min: number, max: number]
  /** 0 = stand upright, 1 = tilt fully onto the terrain normal (rocks), anything between blends. */
  align: number
  /** Turn each instance by a random angle around its up axis. */
  randomYaw: boolean
  /** Maximum random lean of each instance away from vertical, in radians (applied before `align`). */
  tilt: number
  /** How far each instance is pushed into the ground, in metres (hides the base on slopes). */
  sink: number
  /**
   * Per-instance brightness variation, 0..1, sent as `scatterParams.y`: multiply it into your material's `colorNode`
   * (`scatterParamsNode().y`) before any weather, so snow and ash stay untinted. Not sent as `instanceColor`, which
   * three.js multiplies in after `colorNode`.
   */
  colorVariation: number
  /**
   * Fixed placements instead of blue-noise points: {@link FIXED_INSTANCE_STRIDE} floats per instance —
   * `x, z, yaw, widthScale, heightScale` — each stood on the terrain at (x, z). For drawing an inventory or any
   * other existing list of objects (survey trees, mapped boulders) with the scatter's streaming, levels of detail
   * and impostors. A layer with instances takes no blue-noise points, and its density, slope, height, cluster,
   * scale and yaw rules and the voxel style do not apply; `sink` and `colorVariation` still do. `null` (the default)
   * scatters as usual.
   */
  instances?: Float32Array | null
}

/** Floats per fixed instance in {@link PlacementRules.instances}: x, z, yaw, width scale, height scale. */
export const FIXED_INSTANCE_STRIDE = 5

/** Defaults for every {@link PlacementRules} field except `name`. */
export const DEFAULT_PLACEMENT: Omit<PlacementRules, 'name'> = {
  spacing: 4,
  density: 1,
  minSlope: 0,
  maxSlope: Infinity,
  minHeight: -Infinity,
  maxHeight: Infinity,
  cluster: null,
  scale: [1, 1],
  align: 0,
  randomYaw: true,
  tilt: 0,
  sink: 0,
  colorVariation: 0,
  instances: null
}

/**
 * Floats per placed instance in the arrays returned by {@link placeTile}:
 * `[0..15]` world matrix (column-major), `16` yaw (radians), `17` scale, `18` brightness tint, `19` random in [0, 1).
 */
export const INSTANCE_STRIDE = 20

const _m = new Matrix4()
const _q = new Quaternion()
const _qa = new Quaternion()
const _qt = new Quaternion()
const _n = new Vector3()
const _p = new Vector3()
const _s = new Vector3()
const UP = new Vector3(0, 1, 0)
const IDENTITY = new Quaternion()

/** Seed of a group's point set: derived from the scatter seed and the group name. */
export function groupSeed(seed: number, group: string): number {
  return hash(seed, hashString(group))
}

/**
 * One height lattice over a tile, shared by every group of layers placed on it: `cells`² cells plus a one-cell ring
 * (for slopes at the edges), built with {@link buildTileHeights}. Where the lattice is smooth and not steep, points
 * read heights and slopes from it instead of sampling the terrain; elsewhere they take the exact height.
 */
export interface TileHeights {
  x0: number
  z0: number
  size: number
  /** Cells per side. */
  cells: number
  /** Heights at `(cells + 3)²` nodes, row by row, from `(x0 - step, z0 - step)`. */
  heights: Float64Array
  /** Slope (dh/dx, dh/dz) at the `(cells + 1)²` nodes inside the tile; NaN where a neighbour has no terrain. */
  dx: Float32Array
  dz: Float32Array
  /** 1 for cells where bilinear heights are trusted (curvature below `maxDeviation`, every corner on terrain). */
  smooth: Uint8Array
}

/** Slope (rise/run) above which a base takes the exact terrain height even inside a smooth lattice cell. */
export const EXACT_SLOPE = 0.45

/**
 * Samples the terrain once per lattice node of a tile, for {@link placeTile}.
 * @param cells Cells per side (16 = 4 m cells on a 64 m tile).
 * @param maxDeviation Largest curvature (metres off the bilinear plane, per cell) at which a cell counts as smooth.
 */
export function buildTileHeights(
  x0: number,
  z0: number,
  size: number,
  height: HeightFn,
  cells = 16,
  maxDeviation = 0.05
): TileHeights {
  const g = Math.max(1, Math.round(cells))
  const step = size / g
  const hCols = g + 3
  const cCols = g + 1
  const heights = new Float64Array(hCols * hCols)
  for (let hz = 0; hz < hCols; hz++) {
    const wz = z0 + (hz - 1) * step
    for (let hx = 0; hx < hCols; hx++) heights[hz * hCols + hx] = height(x0 + (hx - 1) * step, wz)
  }
  const dx = new Float32Array(cCols * cCols)
  const dz = new Float32Array(cCols * cCols)
  const dev = new Float32Array(cCols * cCols)
  const inv2Step = 0.5 / step
  for (let cz = 0; cz < cCols; cz++) {
    for (let cx = 0; cx < cCols; cx++) {
      const c = (cz + 1) * hCols + cx + 1
      const hc = heights[c]
      const hl = heights[c - 1]
      const hr = heights[c + 1]
      const hd = heights[c - hCols]
      const hu = heights[c + hCols]
      const ci = cz * cCols + cx
      dx[ci] = (hr - hl) * inv2Step
      dz[ci] = (hu - hd) * inv2Step
      dev[ci] = Math.max(Math.abs(hl - 2 * hc + hr), Math.abs(hd - 2 * hc + hu)) * 0.25
      if (dev[ci] !== dev[ci]) dev[ci] = Infinity
    }
  }
  const smooth = new Uint8Array(g * g)
  for (let j = 0; j < g; j++) {
    for (let i = 0; i < g; i++) {
      const c = j * cCols + i
      if (Math.max(dev[c], dev[c + 1], dev[c + cCols], dev[c + cCols + 1]) <= maxDeviation) smooth[j * g + i] = 1
    }
  }
  return { x0, z0, size, cells: g, heights, dx, dz, smooth }
}

const bilerpGrid = (arr: ArrayLike<number>, cols: number, i0: number, j0: number, tx: number, tz: number): number => {
  const i00 = j0 * cols + i0
  const a = arr[i00] + (arr[i00 + 1] - arr[i00]) * tx
  const b = arr[i00 + cols] + (arr[i00 + cols + 1] - arr[i00 + cols]) * tx
  return a + (b - a) * tz
}

/** The fixed instances ({@link PlacementRules.instances}) that stand inside one tile. */
export function fixedInstancesIn(list: Float32Array, x0: number, z0: number, size: number): Float32Array {
  const out: number[] = []
  for (let k = 0; k + FIXED_INSTANCE_STRIDE <= list.length; k += FIXED_INSTANCE_STRIDE) {
    const x = list[k]
    const z = list[k + 1]
    if (x < x0 || x >= x0 + size || z < z0 || z >= z0 + size) continue
    for (let e = 0; e < FIXED_INSTANCE_STRIDE; e++) out.push(list[k + e])
  }
  return new Float32Array(out)
}

/**
 * Places the instances of one group of layers (layers sharing a point set) inside one tile. Pure and deterministic:
 * the result depends only on the arguments, so tiles stitch and can be generated in any order (or in a worker).
 *
 * @param layers The group's layers, in priority order. `layers[0].spacing` sets the point spacing.
 * @param seed Usually {@link groupSeed}`(scatterSeed, groupName)`.
 * @param height Terrain height; points where it returns NaN are skipped.
 * @param voxel Voxel style: `voxel` > 0 pulls each base toward the centre of its `voxelSize` voxel column and its yaw
 *   toward a quarter turn, by that amount.
 * @param heights A lattice over this tile ({@link buildTileHeights}) to read heights and slopes from, shared by every
 *   group placed on the tile. Without one, tiles with many points build their own.
 * @returns One array per layer of {@link INSTANCE_STRIDE} floats per instance.
 */
export function placeTile(
  layers: readonly PlacementRules[],
  x0: number,
  z0: number,
  size: number,
  seed: number,
  height: HeightFn,
  voxel: VoxelOptions = DEFAULT_VOXEL,
  heights: TileHeights | null = null
): Float32Array[] {
  const out = layers.map(() => [] as number[])
  if (!layers.length) return out.map(() => new Float32Array(0))
  for (const l of layers)
    if (typeof l.density === 'object')
      throw new Error(`placeTile: density rule '${l.density.rule}' of layer '${l.name}' is not resolved`)
  // Fixed instances first: the ones inside this tile, stood on the terrain's exact height.
  layers.forEach((l, i) => {
    if (!l.instances) return
    const list = fixedInstancesIn(l.instances, x0, z0, size)
    const o = out[i]
    for (let k = 0; k < list.length; k += FIXED_INSTANCE_STRIDE) {
      const x = list[k]
      const z = list[k + 1]
      const y = height(x, z)
      if (y !== y) continue
      const yaw = list[k + 2]
      const width = list[k + 3]
      const tall = list[k + 4]
      const u = hash(Math.floor(x * 1000), Math.floor(z * 1000), seed) / 4294967296
      const tint = 1 + (u * 2 - 1) * l.colorVariation
      _q.setFromAxisAngle(UP, yaw)
      _m.compose(_p.set(x, y - l.sink, z), _q, _s.set(width, tall, width))
      for (let e = 0; e < 16; e++) o.push(_m.elements[e])
      // The scale is the height's; an impostor reads the width from the matrix.
      o.push(yaw, tall, tint, u)
    }
  })
  if (layers.every((l) => l.instances)) return out.map((a) => new Float32Array(a))
  const points = poissonDisk(x0, z0, size, layers[0].spacing, seed)
  const needNormal = layers.some((l) => l.minSlope > 0 || Number.isFinite(l.maxSlope) || l.align > 0)
  const clusterSeeds = layers.map((l) => hash(seed, hashString(l.name), 7))
  const probs = new Float64Array(layers.length)
  const pointCount = points.length / 3
  const grid =
    heights ??
    (pointCount >= 96
      ? buildTileHeights(x0, z0, size, height, Math.max(5, Math.min(12, Math.ceil(Math.sqrt(pointCount) / 2.5))))
      : null)
  const cols = grid ? grid.cells + 3 : 0
  const inv = grid ? grid.cells / grid.size : 0

  for (let p = 0; p < points.length; p += 3) {
    const x = points[p]
    const z = points[p + 1]
    const u = points[p + 2]
    let y = NaN
    let dx = 0
    let dz = 0
    let fromGrid = false
    if (grid) {
      const fx = (x - grid.x0) * inv
      const fz = (z - grid.z0) * inv
      if (fx >= 0 && fx < grid.cells && fz >= 0 && fz < grid.cells) {
        const gi = Math.floor(fx)
        const gj = Math.floor(fz)
        if (grid.smooth[gj * grid.cells + gi]) {
          const tx = fx - gi
          const tz = fz - gj
          dx = bilerpGrid(grid.dx, grid.cells + 1, gi, gj, tx, tz)
          dz = bilerpGrid(grid.dz, grid.cells + 1, gi, gj, tx, tz)
          fromGrid = true
          // Steep ground takes the exact height, so trunks on slopes neither float nor sink.
          if (dx * dx + dz * dz <= EXACT_SLOPE * EXACT_SLOPE) y = bilerpGrid(grid.heights, cols, gi + 1, gj + 1, tx, tz)
        }
      }
    }
    if (y !== y) y = height(x, z)
    if (y !== y) continue
    let slope = 0
    if (needNormal) {
      if (!fromGrid) {
        const e = 0.5
        dx = (height(x + e, z) - height(x - e, z)) / (2 * e)
        dz = (height(x, z + e) - height(x, z - e)) / (2 * e)
        if (dx !== dx || dz !== dz) continue
      }
      slope = Math.hypot(dx, dz)
      _n.set(-dx, 1, -dz).normalize()
    }

    let total = 0
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i]
      let d = 0
      if (!l.instances && slope >= l.minSlope && slope <= l.maxSlope && y >= l.minHeight && y <= l.maxHeight) {
        d = typeof l.density === 'number' ? l.density : (l.density as DensityFn)(x, z)
        if (d > 0 && l.cluster && l.cluster.strength > 0) d *= clusterFactor(l.cluster, x, z, clusterSeeds[i])
      }
      probs[i] = d > 0 ? d : 0
      total += probs[i]
    }
    if (total <= 0) continue
    const norm = total > 1 ? total : 1
    let pick = -1
    let acc = 0
    for (let i = 0; i < layers.length; i++) {
      acc += probs[i] / norm
      if (u < acc) {
        pick = i
        break
      }
    }
    if (pick < 0) continue

    const l = layers[pick]
    const rand = mulberry32(hash(Math.floor(u * 4294967296), seed, pick))
    const yaw = voxelSnap(l.randomYaw ? rand() * Math.PI * 2 : 0, voxel.voxel, Math.PI / 2)
    const s = l.scale[0] + (l.scale[1] - l.scale[0]) * rand()
    const tint = 1 + (rand() * 2 - 1) * l.colorVariation
    _q.setFromAxisAngle(UP, yaw)
    if (l.tilt > 0) {
      const dir = rand() * Math.PI * 2
      _q.premultiply(_qt.setFromAxisAngle(_p.set(Math.cos(dir), 0, Math.sin(dir)), rand() * l.tilt))
    }
    if (l.align > 0 && needNormal) {
      _qa.setFromUnitVectors(UP, _n)
      _q.premultiply(_qt.slerpQuaternions(IDENTITY, _qa, Math.min(1, l.align)))
    }
    _p.set(x, y - l.sink, z)
    if (voxel.voxel > 0) {
      const { voxel: a, voxelSize: vs } = voxel
      _p.set(voxelSnap(x - vs / 2, a, vs) + vs / 2, voxelSnap(_p.y, a, vs), voxelSnap(z - vs / 2, a, vs) + vs / 2)
    }
    _m.compose(_p, _q, _s.set(s, s, s))
    const o = out[pick]
    for (let k = 0; k < 16; k++) o.push(_m.elements[k])
    o.push(yaw, s, tint, u)
  }
  return out.map((a) => new Float32Array(a))
}

/** 0..1 clumping multiplier of a {@link ScatterCluster} at (x, z). */
export function clusterFactor(c: ScatterCluster, x: number, z: number, seed: number): number {
  const n = fbm2(x / Math.max(c.scale, 1e-3), z / Math.max(c.scale, 1e-3), seed, 3)
  const t = Math.min(1, Math.max(0, (n - (c.threshold - 0.08)) / 0.16))
  const patch = t * t * (3 - 2 * t)
  return 1 - Math.min(1, c.strength) * (1 - patch)
}
