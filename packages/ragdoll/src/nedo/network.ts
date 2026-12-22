import { NEDO_WEIGHTS } from './weights.ts'

/**
 * NeDO's learned optimizer (Zhou et al. 2026, "Neural Deformable Optimizer"): a one-block mean-aggregation graph
 * network over the mesh that turns the incremental potential's gradient (and the previous iteration's gradient and
 * update) into each vertex's next update, plus a global per-axis log step scale. Width 96, depth 1, 113,574
 * parameters from the authors' self-supervised checkpoint `2026-12-05.pt`.
 *
 * This file is the CPU reference: it decodes the weights (which {@link NedoCloth} also uploads to the GPU) and runs one
 * forward pass the same way the WebGPU kernels do, for tests and for checking the GPU path.
 */

/** Hidden width. */
export const WIDTH = 96
/** Width of the block's MLP. */
export const MLP = 4 * WIDTH
/** Smallest log step scale. */
export const MIN_LOG_SCALE = -20
/** The log step scale the solver starts from (`log(1e-4)`). */
export const INITIAL_LOG_SCALE = Math.log(1e-4)
const TINY = 1.1754943508222875e-38
const EPS = 1e-5

/** Parameter tensors in packing order, with their element counts; linear weights are stored as `[in][out]`. */
export const LAYOUT = [
  ['w1', 9 * WIDTH],
  ['b1', WIDTH],
  ['w2', WIDTH * WIDTH],
  ['b2', WIDTH],
  ['g1', WIDTH],
  ['be1', WIDTH],
  ['p', WIDTH * WIDTH],
  ['bp', WIDTH],
  ['g2', WIDTH],
  ['be2', WIDTH],
  ['w3', WIDTH * MLP],
  ['b3', MLP],
  ['w4', MLP * WIDTH],
  ['b4', WIDTH],
  ['go', WIDTH],
  ['beo', WIDTH],
  ['d1', WIDTH * WIDTH],
  ['bd1', WIDTH],
  ['d2', WIDTH * 3],
  ['bd2', 3],
  ['s1', WIDTH * WIDTH],
  ['bs1', WIDTH],
  ['s2', WIDTH * 3],
  ['bs2', 3]
] as const

/** A parameter tensor's name. */
export type Param = (typeof LAYOUT)[number][0]

/** Offset of each parameter tensor in the packed weights. */
export const OFFSET = (() => {
  const offset = {} as Record<Param, number>
  let at = 0
  for (const [name, size] of LAYOUT) {
    offset[name] = at
    at += size
  }
  return offset
})()

/** Number of parameters. */
export const PARAMETERS = LAYOUT.reduce((n, [, size]) => n + size, 0)

function half(bits: number): number {
  const exponent = (bits >> 10) & 31
  const fraction = bits & 1023
  const sign = bits & 0x8000 ? -1 : 1
  if (exponent === 0) return sign * fraction * 2 ** -24
  if (exponent === 31) return fraction ? Number.NaN : sign * Number.POSITIVE_INFINITY
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15)
}

let weights: Float32Array | null = null

/** The packed parameters (see {@link LAYOUT}) as float32, decoded once and shared. */
export function nedoWeights(): Float32Array {
  if (weights) return weights
  const binary = atob(NEDO_WEIGHTS)
  const out = new Float32Array(binary.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = half(binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8))
  if (out.length !== PARAMETERS) throw new Error(`NeDO weights hold ${out.length} parameters, expected ${PARAMETERS}`)
  weights = out
  return out
}

/** The error function (Abramowitz and Stegun 7.1.26, absolute error below 1.5e-7), for the exact GELU. */
export function erf(x: number): number {
  const s = Math.sign(x)
  const a = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * a)
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a)
  return s * y
}

const silu = (x: number) => x / (1 + Math.exp(-x))
const gelu = (x: number) => 0.5 * x * (1 + erf(x * Math.SQRT1_2))
const softClip = (x: number) => 10 * Math.tanh(x / 10)

/** The mesh graph the network aggregates over: CSR rows of neighbours, each row including the vertex itself. */
export interface NedoGraph {
  /** `vertices + 1` row starts into `neighbors`. */
  rowStart: Int32Array
  /** Neighbour indices. */
  neighbors: Int32Array
}

/** The optimizer's memory between iterations. */
export interface NedoHistory {
  /** Last iteration's gradient (pinned vertices zero), xyz per vertex. */
  lastGradient: Float32Array
  /** Last iteration's position change, xyz per vertex. */
  lastUpdate: Float32Array
  /** Per-axis log step scale. */
  logScale: Float32Array
}

/** Root mean square of the free vertices' gradient, as NeDO measures it (peak-scaled, floored at the float32 tiny). */
export function gradientRms(gradient: Float32Array, free: number): number {
  let peak = 0
  for (let i = 0; i < gradient.length; i++) peak = Math.max(peak, Math.abs(gradient[i]))
  const scale = peak > 0 ? peak : 1
  let sum = 0
  for (let i = 0; i < gradient.length; i++) sum += (gradient[i] / scale) ** 2
  const meanSquare = sum / Math.max(3 * free, 1)
  return Math.max(peak * Math.sqrt(Math.max(meanSquare, TINY)), TINY)
}

function layerNorm(x: Float64Array, w: Float32Array, gamma: number, beta: number): Float64Array {
  let mean = 0
  for (let c = 0; c < WIDTH; c++) mean += x[c]
  mean /= WIDTH
  let variance = 0
  for (let c = 0; c < WIDTH; c++) variance += (x[c] - mean) ** 2
  const inv = 1 / Math.sqrt(variance / WIDTH + EPS)
  const out = new Float64Array(WIDTH)
  for (let c = 0; c < WIDTH; c++) out[c] = (x[c] - mean) * inv * w[gamma + c] + w[beta + c]
  return out
}

/** `out[o] = bias[o] + Σ_k x[k] · W[k][o]`, with W packed `[in][out]`. */
function linear(x: ArrayLike<number>, w: Float32Array, weight: number, bias: number, inputs: number, outputs: number) {
  const out = new Float64Array(outputs)
  for (let o = 0; o < outputs; o++) out[o] = w[bias + o]
  for (let k = 0; k < inputs; k++) {
    const xk = x[k]
    const row = weight + k * outputs
    for (let o = 0; o < outputs; o++) out[o] += xk * w[row + o]
  }
  return out
}

/**
 * One forward pass. `gradient` must already be zero at pinned vertices. Returns the update (xyz per vertex) and the
 * new log step scale; the caller keeps `gradient` as the next `lastGradient`.
 */
export function nedoForward(
  gradient: Float32Array,
  history: NedoHistory,
  pinned: Uint8Array,
  graph: NedoGraph
): { update: Float32Array; logScale: Float32Array } {
  const w = nedoWeights()
  const O = OFFSET
  const n = pinned.length
  let free = 0
  for (let i = 0; i < n; i++) if (!pinned[i]) free++
  const rms = gradientRms(gradient, free)
  const step = [0, 1, 2].map((a) => Math.max(Math.exp(history.logScale[a]), TINY))

  const h0 = new Float64Array(n * WIDTH)
  const v = new Float64Array(n * WIDTH)
  const feature = new Float64Array(9)
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      const keep = pinned[i] ? 0 : 1
      feature[a] = softClip(gradient[3 * i + a] / rms)
      feature[3 + a] = softClip((keep * history.lastGradient[3 * i + a]) / rms)
      feature[6 + a] = softClip((keep * history.lastUpdate[3 * i + a]) / step[a])
    }
    const hidden = linear(feature, w, O.w1, O.b1, 9, WIDTH).map(silu)
    const h = linear(hidden, w, O.w2, O.b2, WIDTH, WIDTH)
    h0.set(h, i * WIDTH)
    v.set(layerNorm(h, w, O.g1, O.be1), i * WIDTH)
  }

  const normalized = new Float64Array(n * WIDTH)
  const direction = new Float64Array(n * 3)
  const mean = new Float64Array(WIDTH)
  for (let i = 0; i < n; i++) {
    mean.fill(0)
    const start = graph.rowStart[i]
    const end = graph.rowStart[i + 1]
    for (let e = start; e < end; e++) {
      const j = graph.neighbors[e]
      for (let c = 0; c < WIDTH; c++) mean[c] += v[j * WIDTH + c]
    }
    for (let c = 0; c < WIDTH; c++) mean[c] /= Math.max(end - start, 1)
    const r = linear(mean, w, O.p, O.bp, WIDTH, WIDTH)
    for (let c = 0; c < WIDTH; c++) r[c] += h0[i * WIDTH + c]
    const t = linear(layerNorm(r, w, O.g2, O.be2), w, O.w3, O.b3, WIDTH, MLP).map(gelu)
    const x = linear(t, w, O.w4, O.b4, MLP, WIDTH)
    for (let c = 0; c < WIDTH; c++) x[c] += r[c]
    const out = layerNorm(x, w, O.go, O.beo)
    normalized.set(out, i * WIDTH)
    const d = linear(linear(out, w, O.d1, O.bd1, WIDTH, WIDTH).map(silu), w, O.d2, O.bd2, WIDTH, 3)
    for (let a = 0; a < 3; a++) direction[3 * i + a] = Math.tanh(d[a])
  }

  const pooled = new Float64Array(WIDTH)
  for (let i = 0; i < n; i++) for (let c = 0; c < WIDTH; c++) pooled[c] += normalized[i * WIDTH + c]
  for (let c = 0; c < WIDTH; c++) pooled[c] /= n
  const z = linear(linear(pooled, w, O.s1, O.bs1, WIDTH, WIDTH).map(silu), w, O.s2, O.bs2, WIDTH, 3)
  const logScale = new Float32Array(3)
  for (let a = 0; a < 3; a++) logScale[a] = Math.max(history.logScale[a] + (2 * Math.tanh(z[a] / 2) - 1), MIN_LOG_SCALE)
  const update = new Float32Array(n * 3)
  for (let i = 0; i < n; i++)
    for (let a = 0; a < 3; a++) update[3 * i + a] = Math.exp(logScale[a]) * direction[3 * i + a]
  return { update, logScale }
}
