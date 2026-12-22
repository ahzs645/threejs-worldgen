import type { FlattenPath, LocalFrame } from 'threejs-biomes'
import { fillDepressions, flowAccumulation, flowReceivers, monotoneBed } from 'threejs-heightfield'

// The routing primitives live in heightfield (so biomes can route without depending on water); re-exported here.
export { fillDepressions, flowAccumulation, flowReceivers, monotoneBed }

/**
 * Drainage-basin hydrology for bounded maps: fill depressions, route flow downhill, accumulate it,
 * and read off rivers and lakes. Pure functions on plain arrays (no three.js), so they run in tests,
 * workers and build scripts.
 *
 * Grids are row-major: cell `(col, row)` is index `row * cols + col`, centred at
 * `(x0 + col * cellSize, z0 + row * cellSize)` in the frame the heights were sampled in.
 */

/** A rectangular area of a frame to analyse. All numbers, so it can be saved and sent to a worker. */
export interface HydrologyRegion {
  /** Minimum x (west edge) in the frame, metres. */
  x: number
  /** Minimum z (north edge) in the frame, metres. */
  z: number
  /** Extent along x, metres. */
  width: number
  /** Extent along z, metres. */
  depth: number
  /** Grid spacing, metres. Rivers are traced cell by cell, so this is their finest detail. */
  cellSize: number
}

/** Heights sampled on a regular grid. */
export interface HydrologyGrid {
  /** Cells along x. */
  cols: number
  /** Cells along z. */
  rows: number
  /** Grid spacing, metres. */
  cellSize: number
  /** x of column 0, metres. */
  x0: number
  /** z of row 0, metres. */
  z0: number
  /** Heights, row-major, metres. */
  heights: Float64Array
}

/** Settings of {@link analyzeHydrology}. */
export interface HydrologyOptions {
  /** Height (metres) added per cell across filled flats so every cell drains (Priority-Flood+ε). */
  epsilon: number
  /** Cells at or below this height are sea: they absorb flow and are never filled. `-Infinity` = only the map edges drain. */
  seaLevel: number
  /** Upstream area (m²) at which a channel becomes a river. */
  riverArea: number
  /** River width (metres) where it drains 1 km². */
  widthFactor: number
  /** Width grows as (area / 1 km²)^widthExponent; 0.5 is typical of real rivers. */
  widthExponent: number
  /** Narrowest river, metres. */
  minWidth: number
  /** Widest river, metres. */
  maxWidth: number
  /** Channel depth as a fraction of its width. */
  depthFactor: number
  /** Shallowest channel, metres. */
  minDepth: number
  /** 0 … 1: how full channels are (the water surface sits this far from the bed to the bank top). */
  fill: number
  /** Bank slope width as a multiple of the channel half-width (the carving modifier's falloff). */
  bankFalloff: number
  /** Smallest lake kept, m². */
  minLakeArea: number
  /** Shallowest lake kept (its deepest point), metres. */
  minLakeDepth: number
  /** Smoothing passes over river polylines (removes the D8 zig-zag). */
  smoothing: number
  /**
   * Spherical gravity: still water surfaces are equipotentials of a sphere of this radius about the
   * frame origin. Then `heights` are tangent-plane heights, "downhill" curves toward the planet's
   * centre, and `seaLevel` is an elevation above that equipotential rather than a frame-local height.
   * Omit on a flat world, where gravity is uniform and local y is already level.
   */
  gravity?: { radius: number }
}

/** Default hydrology settings: rivers from 0.25 km² of catchment, lakes from 400 m² and 0.3 m deep. */
export const DEFAULT_HYDROLOGY: HydrologyOptions = {
  epsilon: 1e-4,
  seaLevel: -Infinity,
  riverArea: 250_000,
  widthFactor: 4,
  widthExponent: 0.5,
  minWidth: 1.5,
  maxWidth: 120,
  depthFactor: 0.12,
  minDepth: 0.4,
  fill: 0.75,
  bankFalloff: 1.5,
  minLakeArea: 400,
  minLakeDepth: 0.3,
  smoothing: 2
}

/** A river polyline, from source (or confluence, or lake outlet) downstream to a confluence, lake, sea or map edge. */
export interface RiverPath {
  /** Points [x, z] in the frame, metres. */
  points: [x: number, z: number][]
  /** Water surface height at each point, metres. Never rises downstream. */
  surface: number[]
  /** Channel bed height at each point, metres. Never rises downstream. */
  bed: number[]
  /** Channel width at each point, metres. */
  width: number[]
  /** Upstream area at each point, m². */
  area: number[]
}

/** A lake: a filled depression. */
export interface Lake {
  /** Water surface height (the spill level of the depression), metres. */
  level: number
  /** Surface area, m². */
  area: number
  /** Deepest point below `level`, metres. */
  maxDepth: number
  /** Bounding box in grid cells: first column, first row, columns, rows. */
  bounds: [col: number, row: number, cols: number, rows: number]
  /** 1 where the lake covers a cell of `bounds` (row-major within the box). */
  mask: Uint8Array
}

/** Everything {@link analyzeHydrology} finds. */
export interface HydrologyResult {
  /** The analysed grid. */
  grid: HydrologyGrid
  /** Settings used. */
  options: HydrologyOptions
  /** Heights with depressions filled (+ε gradients), metres. */
  filled: Float64Array
  /** Index of the cell each cell drains to, or −1 for outlets (sea, map edge sinks). */
  receivers: Int32Array
  /** Upstream area of each cell including itself, m². */
  accumulation: Float64Array
  /** Lake index of each cell, or −1. */
  lakeIndex: Int32Array
  /** Rivers. */
  rivers: RiverPath[]
  /** Lakes. */
  lakes: Lake[]
  /**
   * Per-cell geoid offset (metres) when `gravity` is set: the sphere's surface lies this far below the
   * tangent plane at the cell. `heights[i] + geoid[i]` is the cell's elevation above the equipotential.
   */
  geoid?: Float64Array
}

/** Height of the equipotential sphere below the tangent plane at (x, z): `R − √(R² − d²)`. */
function gravityDrop(x: number, z: number, radius: number): number {
  const d2 = x * x + z * z
  const r2 = radius * radius
  return d2 >= r2 ? radius : radius - Math.sqrt(r2 - d2)
}

/** Geoid offset per cell, or `null` when there is no spherical gravity (the flat-world path). */
function geoidOffsets(grid: HydrologyGrid, gravity: { radius: number } | undefined): Float64Array | null {
  const R = gravity?.radius
  if (R === undefined || !Number.isFinite(R) || R <= 0) return null
  const { cols, rows, cellSize: cs, x0, z0 } = grid
  const out = new Float64Array(cols * rows)
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) out[r * cols + c] = gravityDrop(x0 + c * cs, z0 + r * cs, R)
  return out
}

/** Samples `height(x, z)` on a grid covering `region` (both edges included). */
export function sampleGrid(height: (x: number, z: number) => number, region: HydrologyRegion): HydrologyGrid {
  const cs = region.cellSize
  const cols = Math.max(2, Math.floor(region.width / cs) + 1)
  const rows = Math.max(2, Math.floor(region.depth / cs) + 1)
  const heights = new Float64Array(cols * rows)
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) heights[r * cols + c] = height(region.x + c * cs, region.z + r * cs)
  return { cols, rows, cellSize: cs, x0: region.x, z0: region.z, heights }
}

const DC = [1, 1, 0, -1, -1, -1, 0, 1]
const DR = [0, 1, 1, 1, 0, -1, -1, -1]

/** Runs the whole analysis on a sampled grid: filling, routing, accumulation, lakes and rivers. */
export function analyzeHydrology(grid: HydrologyGrid, input: Partial<HydrologyOptions> = {}): HydrologyResult {
  const o: HydrologyOptions = { ...DEFAULT_HYDROLOGY, ...stripUndefined(input) }
  const { cols, rows, cellSize: cs, heights } = grid
  const n = cols * rows
  const cellArea = cs * cs
  // Solve on hydraulic head (height above the equipotential), not frame-local y, so on a planet the
  // sea follows the sphere and flow curves toward its centre. Outputs are converted back to local y.
  const geoid = geoidOffsets(grid, o.gravity)
  const head = geoid ? Float64Array.from(heights, (h, i) => h + geoid[i]) : heights
  const filledHead = fillDepressions(head, cols, rows, Math.max(0, o.epsilon), o.seaLevel)
  const filled = geoid ? Float64Array.from(filledHead, (h, i) => h - geoid[i]) : filledHead
  const receivers = flowReceivers(filledHead, cols, rows, head, o.seaLevel)
  const { accumulation, order } = flowAccumulation(receivers, cellArea)

  // Lakes from an exact (ε = 0) fill, so each lake is flat at its true spill level.
  const level = o.epsilon > 0 ? fillDepressions(head, cols, rows, 0, o.seaLevel) : filledHead
  const lakeIndex = new Int32Array(n).fill(-1)
  const lakes: Lake[] = []
  const stack: number[] = []
  const members: number[] = []
  const tol = 1e-9
  for (let s = 0; s < n; s++) {
    if (lakeIndex[s] !== -1 || !(level[s] - head[s] > tol)) continue
    // Flood the connected set of filled cells.
    members.length = 0
    stack.push(s)
    lakeIndex[s] = -2
    let maxDepth = 0,
      top = -Infinity
    let c0 = cols,
      r0 = rows,
      c1 = 0,
      r1 = 0
    while (stack.length) {
      const i = stack.pop()!
      members.push(i)
      const c = i % cols,
        r = (i / cols) | 0
      maxDepth = Math.max(maxDepth, level[i] - head[i])
      top = Math.max(top, level[i])
      c0 = Math.min(c0, c)
      r0 = Math.min(r0, r)
      c1 = Math.max(c1, c)
      r1 = Math.max(r1, r)
      for (let d = 0; d < 8; d++) {
        const nc = c + DC[d],
          nr = r + DR[d]
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
        const j = nr * cols + nc
        if (lakeIndex[j] === -1 && level[j] - head[j] > tol) {
          lakeIndex[j] = -2
          stack.push(j)
        }
      }
    }
    const keep = members.length * cellArea >= o.minLakeArea && maxDepth >= o.minLakeDepth
    const id = keep ? lakes.length : -3 // -3: visited, too small
    for (const i of members) lakeIndex[i] = id
    if (!keep) continue
    const bw = c1 - c0 + 1,
      bh = r1 - r0 + 1
    const mask = new Uint8Array(bw * bh)
    for (const i of members) mask[(((i / cols) | 0) - r0) * bw + (i % cols) - c0] = 1
    // The surface is one equipotential (constant head). Report the local y at the lake's centre: the
    // renderer draws it as a disc, and over a lake's extent the sphere is flat to a few centimetres.
    const centre = (r0 + ((bh - 1) >> 1)) * cols + c0 + ((bw - 1) >> 1)
    lakes.push({
      level: geoid ? top - geoid[centre] : top,
      area: members.length * cellArea,
      maxDepth,
      bounds: [c0, r0, bw, bh],
      mask
    })
  }
  for (let i = 0; i < n; i++) if (lakeIndex[i] < -1) lakeIndex[i] = -1

  // Rivers: cells draining at least `riverArea`, outside lakes. Bed and surface never rise downstream.
  const isRiver = new Uint8Array(n)
  const bed = new Float64Array(n)
  const surface = new Float64Array(n)
  const width = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    if (accumulation[i] < o.riverArea || lakeIndex[i] >= 0 || head[i] <= o.seaLevel) continue
    isRiver[i] = 1
    const w = Math.min(o.maxWidth, Math.max(o.minWidth, o.widthFactor * (accumulation[i] / 1e6) ** o.widthExponent))
    const depth = Math.max(o.minDepth, w * o.depthFactor)
    width[i] = w
    bed[i] = filledHead[i] - depth
    surface[i] = bed[i] + depth * o.fill
  }
  // Each river cell continues the upstream branch that drains the most; other branches end there (confluences).
  const mainParent = new Int32Array(n).fill(-1)
  for (let k = 0; k < n; k++) {
    const i = order[k],
      j = receivers[i]
    if (!isRiver[i] || j < 0 || !isRiver[j]) continue
    if (mainParent[j] < 0 || accumulation[i] > accumulation[mainParent[j]]) mainParent[j] = i
    bed[j] = Math.min(bed[j], bed[i])
    surface[j] = Math.min(surface[j], surface[i])
  }

  const rivers: RiverPath[] = []
  const point = (path: RiverPath, i: number, s: number, b: number, w: number) => {
    path.points.push([grid.x0 + (i % cols) * cs, grid.z0 + ((i / cols) | 0) * cs])
    // River heights are head while solving; public polylines are frame-local y, like `heights`.
    path.surface.push(geoid ? s - geoid[i] : s)
    path.bed.push(geoid ? b - geoid[i] : b)
    path.width.push(w)
    path.area.push(accumulation[i])
  }
  // Walk down from every head (a river cell no river flows into) until a confluence, lake, the sea or an outlet.
  for (let i0 = 0; i0 < n; i0++) {
    if (!isRiver[i0] || mainParent[i0] >= 0) continue // only sources and lake outlets start a path
    const path: RiverPath = { points: [], surface: [], bed: [], width: [], area: [] }
    let i = i0
    while (true) {
      point(path, i, surface[i], bed[i], width[i])
      const j = receivers[i]
      if (j < 0) break
      if (isRiver[j]) {
        if (mainParent[j] === i) {
          i = j
          continue
        }
        point(path, j, surface[j], bed[j], width[j]) // joins a bigger river
        break
      }
      point(path, j, surface[i], bed[i], width[i]) // into a lake or the sea, at this river's level
      break
    }
    if (path.points.length >= 2) rivers.push(smoothPath(path, o.smoothing))
  }
  return { grid, options: o, filled, receivers, accumulation, lakeIndex, rivers, lakes, geoid: geoid ?? undefined }
}

/** Samples `height` over `region` and analyses it: the one-call version of {@link sampleGrid} + {@link analyzeHydrology}. */
export function computeHydrology(
  height: (x: number, z: number) => number,
  region: HydrologyRegion,
  options: Partial<HydrologyOptions> = {}
): HydrologyResult {
  return analyzeHydrology(sampleGrid(height, region), options)
}

/** What {@link riverModifiers} needs of a frame: a flat frame has `origin` at [0, 0, 0]. */
export type ModifierFrame = Pick<LocalFrame, 'origin' | 'up' | 'basePoint'>

/**
 * Height modifiers that depress shallow lake basins below their water level so terrain mesh
 * interpolation and ground detail never poke through or z-fight with the lake surface.
 * Interior basin cells get at least `clearance` metres of depth (default `0.25 m`) while dry rim
 * cells outside the lake mask stay untouched.
 */
export function lakeModifiers(result: HydrologyResult, frame?: ModifierFrame, clearance = 0.45): FlattenPath[] {
  const { cols, rows, cellSize: cs, x0, z0, heights } = result.grid
  const cSafe = Math.max(0.15, clearance)
  const depthCutoff = Math.max(1.0, cSafe * 3)
  const out: FlattenPath[] = []

  const emitRuns = (
    bw: number,
    bh: number,
    c0: number,
    r0: number,
    selected: Uint8Array,
    target: number,
    width: number,
    falloff: number
  ) => {
    const pushRun = (pts: [number, number, number, number][]) => {
      if (pts.length === 1) {
        const p = pts[0]
        // FlattenPath requires at least two points to form a segment.
        const eps = cs * 0.01
        const pA = toModifierPoint(frame, p[0] - eps, p[2], p[3])
        const pB = toModifierPoint(frame, p[0] + eps, p[2], p[3])
        out.push({ type: 'path', points: [pA, pB], width, falloff })
      } else if (pts.length >= 2) {
        out.push({ type: 'path', points: pts, width, falloff })
      }
    }
    // Horizontal runs
    for (let r = 0; r < bh; r++) {
      let c = 0
      while (c < bw) {
        while (c < bw && !selected[r * bw + c]) c++
        if (c >= bw) break
        const pts: [number, number, number, number][] = []
        const z = z0 + (r0 + r) * cs
        while (c < bw && selected[r * bw + c]) {
          const x = x0 + (c0 + c) * cs
          pts.push([x, 0, z, target])
          c++
        }
        if (pts.length === 1) {
          pushRun(pts)
        } else {
          out.push({
            type: 'path',
            points: pts.map((p) => toModifierPoint(frame, p[0], p[2], p[3])),
            width,
            falloff
          })
        }
      }
    }
    // Vertical runs (bridges consecutive rows across cell midpoints; skip 1-cell runs already emitted horizontally)
    for (let c = 0; c < bw; c++) {
      let r = 0
      while (r < bh) {
        while (r < bh && !selected[r * bw + c]) r++
        if (r >= bh) break
        const rStart = r
        while (r < bh && selected[r * bw + c]) r++
        if (r - rStart < 2) continue
        const x = x0 + (c0 + c) * cs
        const pts: [number, number, number, number][] = []
        for (let rr = rStart; rr < r; rr++) {
          pts.push(toModifierPoint(frame, x, z0 + (r0 + rr) * cs, target))
        }
        out.push({ type: 'path', points: pts, width, falloff })
      }
    }
  }

  for (const lake of result.lakes) {
    const [c0, r0, bw, bh] = lake.bounds
    const centre = (r0 + ((bh - 1) >> 1)) * cols + c0 + ((bw - 1) >> 1)
    const topHead = result.geoid ? lake.level + result.geoid[centre] : lake.level
    const interior = new Uint8Array(bw * bh)
    for (let r = 0; r < bh; r++) {
      for (let c = 0; c < bw; c++) {
        if (!lake.mask[r * bw + c]) continue
        const gc = c0 + c,
          gr = r0 + r
        if (gc < 0 || gr < 0 || gc >= cols || gr >= rows) continue
        const gi = gr * cols + gc
        const cellLevel = result.geoid ? Math.min(lake.level, topHead - result.geoid[gi]) : lake.level
        if (heights[gi] <= cellLevel - depthCutoff) continue
        let allNeighbors = true
        for (let dr = -1; dr <= 1 && allNeighbors; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr,
              cc = c + dc
            if (rr < 0 || cc < 0 || rr >= bh || cc >= bw || !lake.mask[rr * bw + cc]) {
              allNeighbors = false
              break
            }
          }
        }
        if (allNeighbors) interior[r * bw + c] = 1
      }
    }
    const outerRing = new Uint8Array(bw * bh)
    const deepCore = new Uint8Array(bw * bh)
    for (let r = 0; r < bh; r++) {
      for (let c = 0; c < bw; c++) {
        if (!interior[r * bw + c]) continue
        let allInterior = true
        for (let dr = -1; dr <= 1 && allInterior; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr,
              cc = c + dc
            if (rr < 0 || cc < 0 || rr >= bh || cc >= bw || !interior[rr * bw + cc]) {
              allInterior = false
              break
            }
          }
        }
        if (allInterior) deepCore[r * bw + c] = 1
        else outerRing[r * bw + c] = 1
      }
    }
    emitRuns(bw, bh, c0, r0, outerRing, lake.level - Math.max(0.2, cSafe * 0.48), cs * 0.48, cs * 2.4)
    emitRuns(bw, bh, c0, r0, deepCore, lake.level - cSafe, cs * 0.55, cs * 2.4)
  }
  return out
}

/**
 * Height modifiers that carve the rivers and shallow lake basins into a world: `path` modifiers
 * along each lakebed and river with descending bed heights. Add them with `world.addModifier(m)`
 * (or `world.set({ modifiers })`). Pass the frame the heights were sampled in; on a planet, points
 * are projected onto the sphere and heights converted to elevations, as the world expects.
 * @param chunk Points per modifier. Each modifier has one width, so rivers are split to widen downstream.
 */
export function riverModifiers(result: HydrologyResult, frame?: ModifierFrame, chunk = 8): FlattenPath[] {
  const o = result.options
  const cs = result.grid.cellSize
  const out: FlattenPath[] = lakeModifiers(result, frame)
  const step = Math.max(2, Math.floor(chunk))
  for (const river of result.rivers) {
    for (let a = 0; a < river.points.length - 1; a += step - 1) {
      const b = Math.min(river.points.length, a + step)
      let w = 0
      const points: [number, number, number, number][] = []
      for (let i = a; i < b; i++) {
        const [x, z] = river.points[i]
        points.push(toModifierPoint(frame, x, z, river.bed[i]))
        w += river.width[i]
      }
      const half = w / (b - a) / 2
      out.push({ type: 'path', points, width: half, falloff: Math.max(cs, half * o.bankFalloff) })
    }
  }
  return out
}

const _p: [number, number, number] = [0, 0, 0]
/** Frame-local (x, z) and local height → modifier point [x, y, z, elevation] on the world's base surface. */
function toModifierPoint(
  frame: ModifierFrame | undefined,
  x: number,
  z: number,
  y: number
): [number, number, number, number] {
  const o = frame?.origin
  const R = o ? Math.hypot(o[0], o[1], o[2]) : 0
  if (!frame || R === 0) return [x, 0, z, y]
  const p = frame.basePoint(x, z, _p)
  const len = Math.hypot(p[0], p[1], p[2])
  const u = frame.up
  const cos = (p[0] * u[0] + p[1] * u[1] + p[2] * u[2]) / len
  // Local y = elevation·cos − drop (see LocalFrame.sample), drop = R(1 − cos).
  const elevation = (y + R * (1 - cos)) / cos
  const k = R / len
  return [p[0] * k, p[1] * k, p[2] * k, elevation]
}

/** Water at a point, from {@link waterAt} or {@link hydrologyWaterAt}. */
export interface WaterSample {
  /**
   * What kind of water is here (`creek`: a `threejs-biomes` creek channel, see `World.creekAt`; `pond`: a pond in a
   * hollow, see `World.wetlandAt`).
   */
  kind: 'none' | 'sea' | 'lake' | 'river' | 'creek' | 'pond'
  /** Water surface height (frame-local y), or NaN where dry. */
  level: number
  /** Water depth (surface minus ground), metres; 0 where dry. */
  depth: number
  /** Surface flow velocity along x, m/s. */
  flowX: number
  /** Surface flow velocity along z, m/s. */
  flowZ: number
}

/** Creates an empty {@link WaterSample}. */
export function createWaterSample(): WaterSample {
  return { kind: 'none', level: NaN, depth: 0, flowX: 0, flowZ: 0 }
}

/**
 * Water at frame position (x, z) according to a hydrology result (nearest cell): lake level, or
 * river surface with a flow velocity downstream. Speeds follow `√slope` (1 m/s at a 1% slope).
 */
export function hydrologyWaterAt(
  result: HydrologyResult,
  x: number,
  z: number,
  out: WaterSample = createWaterSample()
): WaterSample {
  const { cols, rows, cellSize: cs, x0, z0, heights } = result.grid
  out.kind = 'none'
  out.level = NaN
  out.depth = 0
  out.flowX = 0
  out.flowZ = 0
  const c = Math.round((x - x0) / cs),
    r = Math.round((z - z0) / cs)
  if (c < 0 || r < 0 || c >= cols || r >= rows) return out
  const i = r * cols + c
  const o = result.options
  const lake = result.lakeIndex[i]
  if (lake >= 0) {
    const l = result.lakes[lake].level
    out.kind = 'lake'
    out.level = l
    out.depth = Math.max(0, l - heights[i])
    return out
  }
  // Gravity: `seaLevel` is an elevation above the equipotential, so compare head and report the
  // sea surface as the frame-local y it has at this cell.
  const drop = result.geoid?.[i] ?? 0
  const seaLevel = result.geoid ? o.seaLevel - drop : o.seaLevel
  if (heights[i] + drop <= o.seaLevel) {
    out.kind = 'sea'
    out.level = seaLevel
    out.depth = seaLevel - heights[i]
    return out
  }
  if (result.accumulation[i] < o.riverArea) return out
  const w = Math.min(
    o.maxWidth,
    Math.max(o.minWidth, o.widthFactor * (result.accumulation[i] / 1e6) ** o.widthExponent)
  )
  const depth = Math.max(o.minDepth, w * o.depthFactor)
  out.kind = 'river'
  out.level = result.filled[i] - depth * (1 - o.fill)
  out.depth = depth * o.fill
  const j = result.receivers[i]
  if (j >= 0) {
    const dx = ((j % cols) - c) * cs,
      dz = (((j / cols) | 0) - r) * cs
    const dist = Math.hypot(dx, dz)
    // Head difference, not local-y difference: on a curved world the two differ by the geoid slope.
    const dropJ = result.geoid?.[j] ?? 0
    const headI = result.filled[i] + drop,
      headJ = result.filled[j] + dropJ
    const speed = Math.min(4, Math.max(0.1, Math.sqrt(Math.max(0, headI - headJ) / dist / 0.01)))
    out.flowX = (dx / dist) * speed
    out.flowZ = (dz / dist) * speed
  }
  return out
}

function smoothPath(path: RiverPath, passes: number): RiverPath {
  const p = path.points
  for (let k = 0; k < passes; k++) {
    let prev = p[0]
    for (let i = 1; i < p.length - 1; i++) {
      const cur = p[i]
      const next = p[i + 1]
      const sx = prev[0] * 0.25 + cur[0] * 0.5 + next[0] * 0.25
      const sz = prev[1] * 0.25 + cur[1] * 0.5 + next[1] * 0.25
      prev = [cur[0], cur[1]]
      cur[0] = sx
      cur[1] = sz
    }
  }
  return path
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}
