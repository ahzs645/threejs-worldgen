/**
 * Deterministic 32-bit seeded PRNG and weighted selection utilities shared across
 * all procedural synthesis generators (tile-based WFC and future grid-free graph grammars).
 */

/**
 * Mix an integer seed with one or more integer salts into a well-distributed
 * unsigned 32-bit integer using SplitMix32 / Murmur3 finalization.
 */
export function hashSeed(seed: number, ...salts: number[]): number {
  let h = (seed | 0) ^ 0x9e3779b9
  for (let i = 0; i < salts.length; i++) {
    let k = Math.imul(salts[i] | 0, 0xcc9e2d51)
    k = (k << 15) | (k >>> 17)
    k = Math.imul(k, 0x1b873593)
    h ^= k
    h = (h << 13) | (h >>> 19)
    h = Math.imul(h, 5) + 0xe6546b64
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/**
 * Deterministic 32-bit Mulberry32 pseudo-random number generator.
 * Pure TypeScript with zero external dependencies so solvers run identically in Node, Workers and browsers.
 */
export class SeededRng {
  private state: number

  /** Create a new generator initialized from a numeric seed. */
  constructor(seed: number) {
    this.state = hashSeed(seed) || 0x6d2b79f5
  }

  /** Return the current internal 32-bit state (for snapshot / replay). */
  getState(): number {
    return this.state >>> 0
  }

  /** Restore internal 32-bit state from a previous {@link getState} snapshot. */
  setState(state: number): void {
    this.state = state >>> 0
  }

  /** Return a uniform floating-point number in `[0, 1)`. */
  next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /** Return a uniform integer in `[0, max)`. Returns `0` when `max <= 1`. */
  nextInt(max: number): number {
    if (max <= 1) return 0
    return Math.floor(this.next() * max)
  }

  /** Return a uniform floating-point number in `[min, max)`. */
  nextFloat(min: number, max: number): number {
    return min + this.next() * (max - min)
  }

  /** Derive an independent child generator deterministically from the current state and a salt. */
  fork(salt: number): SeededRng {
    return new SeededRng(hashSeed(this.state, salt))
  }

  /**
   * Pick an index in `[0, count)` proportional to non-negative `weights`.
   * Falls back to uniform selection when total weight is zero.
   */
  pickWeighted(weights: ArrayLike<number>, count = weights.length): number {
    return pickWeightedIndex(weights, this.next(), count)
  }

  /** Perform an in-place Fisher–Yates shuffle and return the array. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.nextInt(i + 1)
      const tmp = items[i]
      items[i] = items[j]
      items[j] = tmp
    }
    return items
  }
}

/** Create a {@link SeededRng} from a numeric seed. */
export function createRng(seed: number): SeededRng {
  return new SeededRng(seed)
}

/**
 * Pick an index in `[0, count)` given a uniform sample `u ∈ [0, 1)` and positive weights.
 * Shared helper for both WFC weighted collapse and graph-grammar rule derivation.
 */
export function pickWeightedIndex(weights: ArrayLike<number>, u: number, count = weights.length): number {
  if (count <= 0) return -1
  let total = 0
  for (let i = 0; i < count; i++) {
    const w = weights[i]
    if (w > 0) total += w
  }
  if (total <= 0) {
    return Math.min(count - 1, Math.floor(u * count))
  }
  let target = u * total
  let lastPositive = 0
  for (let i = 0; i < count; i++) {
    const w = weights[i]
    if (w <= 0) continue
    lastPositive = i
    target -= w
    if (target < 0) return i
  }
  return lastPositive
}
