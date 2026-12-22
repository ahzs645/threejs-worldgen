/**
 * Flow routing on a height grid: fill depressions, route each cell to its steepest downhill neighbour (D8), and
 * accumulate upstream area. Pure functions on plain arrays (no three.js), so they run in tests, workers and build
 * scripts. Water's drainage-basin hydrology and biomes' creek tiles both build on these.
 *
 * Grids are row-major: cell `(col, row)` is index `row * cols + col`.
 */

const DC = [1, 1, 0, -1, -1, -1, 0, 1]
const DR = [0, 1, 1, 1, 0, -1, -1, -1]
const DIST = [1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2]

/**
 * Priority-Flood depression filling (Barnes, Lehman & Mulla 2014). Every cell is raised to the
 * lowest level water there could spill out at, through the map edge, into the sea or into an `outlets` cell (e.g. a
 * river the routing should end in). With `epsilon > 0` filled flats also get a tiny gradient (Priority-Flood+ε), so
 * every cell has a strictly lower neighbour and flow routing never gets stuck.
 */
export function fillDepressions(
  heights: ArrayLike<number>,
  cols: number,
  rows: number,
  epsilon = 0,
  seaLevel = -Infinity,
  outlets?: ArrayLike<number>
): Float64Array {
  const n = cols * rows
  const filled = Float64Array.from(heights)
  const closed = new Uint8Array(n)
  const open = new MinHeap(n)
  const pit = new Int32Array(n)
  let pitHead = 0,
    pitTail = 0
  for (let i = 0; i < n; i++) {
    const c = i % cols,
      r = (i / cols) | 0
    if (c === 0 || r === 0 || c === cols - 1 || r === rows - 1 || filled[i] <= seaLevel || outlets?.[i]) {
      closed[i] = 1
      open.push(filled[i], i)
    }
  }
  while (pitHead < pitTail || open.size) {
    const i = pitHead < pitTail ? pit[pitHead++] : open.pop()
    const c = i % cols,
      r = (i / cols) | 0
    for (let d = 0; d < 8; d++) {
      const nc = c + DC[d],
        nr = r + DR[d]
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
      const j = nr * cols + nc
      if (closed[j]) continue
      closed[j] = 1
      if (filled[j] <= filled[i]) {
        filled[j] = filled[i] + epsilon
        pit[pitTail++] = j
      } else {
        open.push(filled[j], j)
      }
    }
  }
  return filled
}

/**
 * D8 flow routing: each cell drains to its steepest strictly-lower neighbour, or is an outlet (−1).
 * Sea cells (at or below `seaLevel` in the unfilled `heights`) and `outlets` cells are always outlets.
 */
export function flowReceivers(
  filled: ArrayLike<number>,
  cols: number,
  rows: number,
  heights: ArrayLike<number> = filled,
  seaLevel = -Infinity,
  outlets?: ArrayLike<number>
): Int32Array {
  const receivers = new Int32Array(cols * rows).fill(-1)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      if (heights[i] <= seaLevel || outlets?.[i]) continue
      let best = -1,
        steepest = 0
      for (let d = 0; d < 8; d++) {
        const nc = c + DC[d],
          nr = r + DR[d]
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
        const j = nr * cols + nc
        const slope = (filled[i] - filled[j]) / DIST[d]
        if (slope > steepest) {
          steepest = slope
          best = j
        }
      }
      receivers[i] = best
    }
  }
  return receivers
}

/**
 * Flow accumulation: each cell's own `cellArea` plus everything upstream of it. Also returns the
 * cells in upstream-to-downstream order (a topological order of the drainage tree).
 */
export function flowAccumulation(
  receivers: Int32Array,
  cellArea = 1
): { accumulation: Float64Array; order: Int32Array } {
  const n = receivers.length
  const inflow = new Int32Array(n)
  for (let i = 0; i < n; i++) if (receivers[i] >= 0) inflow[receivers[i]]++
  const order = new Int32Array(n)
  let head = 0,
    tail = 0
  for (let i = 0; i < n; i++) if (inflow[i] === 0) order[tail++] = i
  const acc = new Float64Array(n).fill(cellArea)
  while (head < tail) {
    const i = order[head++]
    const j = receivers[i]
    if (j < 0) continue
    acc[j] += acc[i]
    if (--inflow[j] === 0) order[tail++] = j
  }
  return { accumulation: acc, order }
}

/** Options for {@link monotoneBed}. */
export interface MonotoneBedOptions {
  /** Channel cells (non-zero); others get no bed. Default: every cell. */
  mask?: ArrayLike<number>
  /** Deepest cut below a cell's own level a channel may make to get through a rim, metres. Default: no limit. */
  maxBreach?: number
  /**
   * How far each cell lies below the spill level of its depression (filled minus raw height, ≤ 0 outside
   * depressions). Where a channel ends at a rim, the cells after it that are still under the spill level are left
   * out of the channel (the water stays in the depression), and a new channel starts past the spill point.
   */
  fillDepth?: ArrayLike<number>
}

/**
 * A channel bed that never rises downstream: walking the drainage tree from upstream to downstream (`order` from
 * {@link flowAccumulation}), each channel cell's bed is the lower of its own `levels` value and the lowest bed arriving
 * from upstream, so channels cut through shallow rims instead of climbing over them (selective breaching, Lindsay
 * 2016). Where getting through a rim would cut more than `maxBreach` below a cell's own level, the channel ends
 * instead, and `end` marks its last cell.
 *
 * Returns the bed per cell (NaN off the channel) and the end flags. Along every link from a channel cell `i` to its
 * receiver that is not an end, `bed[receiver] ≤ bed[i]`.
 */
export function monotoneBed(
  levels: ArrayLike<number>,
  receivers: Int32Array,
  order: Int32Array,
  { mask, maxBreach = Infinity, fillDepth }: MonotoneBedOptions = {}
): { bed: Float64Array; end: Uint8Array } {
  const n = levels.length
  const bed = new Float64Array(n).fill(NaN)
  const end = new Uint8Array(n)
  const inflow = new Float64Array(n).fill(Infinity)
  const pond = new Uint8Array(n)
  for (let k = 0; k < order.length; k++) {
    const i = order[k]
    const r = receivers[i]
    if (pond[i] && fillDepth && fillDepth[i] > 0) {
      if (r >= 0) pond[r] = 1
      continue
    }
    if (mask && !mask[i]) continue
    const b = Math.min(levels[i], inflow[i])
    bed[i] = b
    if (r < 0) continue
    if (levels[r] - b > maxBreach) {
      end[i] = 1
      pond[r] = 1
    } else if (b < inflow[r]) inflow[r] = b
  }
  return { bed, end }
}

/** Binary min-heap of (key, index) pairs in typed arrays. */
class MinHeap {
  size = 0
  private keys: Float64Array
  private items: Int32Array
  constructor(capacity: number) {
    this.keys = new Float64Array(Math.max(1, capacity))
    this.items = new Int32Array(Math.max(1, capacity))
  }
  push(key: number, item: number) {
    let i = this.size++
    const k = this.keys,
      it = this.items
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (k[parent] <= key) break
      k[i] = k[parent]
      it[i] = it[parent]
      i = parent
    }
    k[i] = key
    it[i] = item
  }
  pop(): number {
    const k = this.keys,
      it = this.items
    const top = it[0]
    const n = --this.size
    const key = k[n],
      item = it[n]
    let i = 0
    while (true) {
      let c = 2 * i + 1
      if (c >= n) break
      if (c + 1 < n && k[c + 1] < k[c]) c++
      if (k[c] >= key) break
      k[i] = k[c]
      it[i] = it[c]
      i = c
    }
    k[i] = key
    it[i] = item
    return top
  }
}
