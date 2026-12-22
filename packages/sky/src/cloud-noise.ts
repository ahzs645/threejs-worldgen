import { Data3DTexture, LinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three/webgpu'
import { hash3, mulberry32 } from './util.ts'

/** Side length (texels) of the tileable 3D Perlin–Worley cloud noise volume. */
export const CLOUD_NOISE_SIZE = 128

const GX = new Int8Array([1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0])
const GY = new Int8Array([1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1])
const GZ = new Int8Array([0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1])

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10)
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

interface PerlinPrecomp {
  readonly period: number
  readonly amp: number
  readonly grads: Uint8Array
  readonly i0: Uint16Array
  readonly i1: Uint16Array
  readonly f: Float64Array
  readonly u: Float64Array
}

interface WorleyPrecomp {
  readonly period: number
  readonly pts: Float32Array
  readonly wx0: Uint16Array
  readonly wx1: Uint16Array
  readonly wx2: Uint16Array
  readonly f: Float64Array
}

interface CloudVolumePlan {
  readonly n: number
  readonly pNorm: number
  readonly perlin: readonly PerlinPrecomp[]
  readonly worley: readonly WorleyPrecomp[]
}

function buildPerlinPrecomp(n: number, period: number, amp: number, seed: number): PerlinPrecomp {
  const grads = new Uint8Array(period * period * period)
  for (let iz = 0; iz < period; iz++) {
    const zHash = iz ^ 0x9e37
    const zOff = iz * period * period
    for (let iy = 0; iy < period; iy++) {
      const yHash = iy ^ (period * 131)
      const yOff = zOff + iy * period
      for (let ix = 0; ix < period; ix++) {
        grads[yOff + ix] = hash3(ix ^ seed, yHash, zHash) % 12
      }
    }
  }
  const i0 = new Uint16Array(n)
  const i1 = new Uint16Array(n)
  const f = new Float64Array(n)
  const u = new Float64Array(n)
  for (let x = 0; x < n; x++) {
    const sx = (x * period) / n
    const c0 = Math.floor(sx)
    const fx = sx - c0
    i0[x] = c0 % period
    i1[x] = (c0 + 1) % period
    f[x] = fx
    u[x] = fade(fx)
  }
  return { period, amp, grads, i0, i1, f, u }
}

function buildWorleyPrecomp(n: number, period: number, salt: number, seed: number): WorleyPrecomp {
  const pts = new Float32Array(period * period * period * 3)
  const rand = mulberry32(hash3(seed, period, salt))
  for (let i = 0; i < pts.length; i++) pts[i] = 0.08 + 0.84 * rand()

  const wx0 = new Uint16Array(n)
  const wx1 = new Uint16Array(n)
  const wx2 = new Uint16Array(n)
  const f = new Float64Array(n)
  for (let x = 0; x < n; x++) {
    const sx = ((x + 0.5) * period) / n
    const c = Math.floor(sx)
    f[x] = sx - c
    wx0[x] = (c - 1 + period) % period
    wx1[x] = (c + period) % period
    wx2[x] = (c + 1 + period) % period
  }
  return { period, pts, wx0, wx1, wx2, f }
}

function createCloudVolumePlan(n: number, seed: number): CloudVolumePlan {
  const perlinPeriods = [4, 8, 16, 32].filter((p) => p <= n)
  const perlin: PerlinPrecomp[] = []
  let pAmp = 0.5
  let pNorm = 0
  for (const period of perlinPeriods) {
    perlin.push(buildPerlinPrecomp(n, period, pAmp, seed))
    pNorm += pAmp
    pAmp *= 0.5
  }
  const worley: WorleyPrecomp[] = [
    buildWorleyPrecomp(n, 4, 11, seed),
    buildWorleyPrecomp(n, 8, 23, seed),
    buildWorleyPrecomp(n, 16, 37, seed),
    buildWorleyPrecomp(n, 24, 53, seed)
  ]
  return { n, pNorm, perlin, worley }
}

function evalWorleyVoxel(w: WorleyPrecomp, x: number, y: number, z: number): number {
  const p = w.period
  const pts = w.pts
  const fx = w.f[x]
  const fy = w.f[y]
  const fz = w.f[z]
  const wx0 = w.wx0[x]
  const wx1 = w.wx1[x]
  const wx2 = w.wx2[x]
  const wy0 = w.wx0[y]
  const wy1 = w.wx1[y]
  const wy2 = w.wx2[y]
  const wz0 = w.wx0[z]
  const wz1 = w.wx1[z]
  const wz2 = w.wx2[z]

  let minD2 = 10
  for (let dz = -1; dz <= 1; dz++) {
    const wzBase = (dz < 0 ? wz0 : dz === 0 ? wz1 : wz2) * p
    for (let dy = -1; dy <= 1; dy++) {
      const wyBase = (wzBase + (dy < 0 ? wy0 : dy === 0 ? wy1 : wy2)) * p
      // dx = -1
      {
        const idx = (wyBase + wx0) * 3
        const px = -1 + pts[idx] - fx
        const py = dy + pts[idx + 1] - fy
        const pz = dz + pts[idx + 2] - fz
        const d2 = px * px + py * py + pz * pz
        if (d2 < minD2) minD2 = d2
      }
      // dx = 0
      {
        const idx = (wyBase + wx1) * 3
        const px = pts[idx] - fx
        const py = dy + pts[idx + 1] - fy
        const pz = dz + pts[idx + 2] - fz
        const d2 = px * px + py * py + pz * pz
        if (d2 < minD2) minD2 = d2
      }
      // dx = 1
      {
        const idx = (wyBase + wx2) * 3
        const px = 1 + pts[idx] - fx
        const py = dy + pts[idx + 1] - fy
        const pz = dz + pts[idx + 2] - fz
        const d2 = px * px + py * py + pz * pz
        if (d2 < minD2) minD2 = d2
      }
    }
  }
  return 1 - Math.min(1, Math.sqrt(minD2) / 0.95)
}

/** Bakes slices `[zStart, zEnd)` into `out`, whose first slice is `zBase`. */
function bakeCloudNoiseSlices(out: Uint8Array, plan: CloudVolumePlan, zStart: number, zEnd: number, zBase = 0): void {
  const { n, pNorm, perlin, worley } = plan
  const wP0 = worley[0]
  const wP1 = worley[1]
  const wP2 = worley[2]
  const wP3 = worley[3]
  const perlinLen = perlin.length

  for (let z = zStart; z < zEnd; z++) {
    const zSliceOff = (z - zBase) * n
    for (let y = 0; y < n; y++) {
      const rowOff = (zSliceOff + y) * n
      for (let x = 0; x < n; x++) {
        let pSum = 0
        for (let oi = 0; oi < perlinLen; oi++) {
          const oct = perlin[oi]
          const P = oct.period
          const grads = oct.grads
          const fx = oct.f[x]
          const fy = oct.f[y]
          const fz = oct.f[z]
          const fx1 = fx - 1
          const fy1 = fy - 1
          const fz1 = fz - 1
          const u = oct.u[x]
          const v = oct.u[y]
          const w = oct.u[z]

          const ix0 = oct.i0[x]
          const ix1 = oct.i1[x]
          const iy0 = oct.i0[y] * P
          const iy1 = oct.i1[y] * P
          const iz0 = oct.i0[z] * P * P
          const iz1 = oct.i1[z] * P * P

          const g000 = grads[iz0 + iy0 + ix0]
          const g100 = grads[iz0 + iy0 + ix1]
          const g010 = grads[iz0 + iy1 + ix0]
          const g110 = grads[iz0 + iy1 + ix1]
          const g001 = grads[iz1 + iy0 + ix0]
          const g101 = grads[iz1 + iy0 + ix1]
          const g011 = grads[iz1 + iy1 + ix0]
          const g111 = grads[iz1 + iy1 + ix1]

          const d000 = GX[g000] * fx + GY[g000] * fy + GZ[g000] * fz
          const d100 = GX[g100] * fx1 + GY[g100] * fy + GZ[g100] * fz
          const d010 = GX[g010] * fx + GY[g010] * fy1 + GZ[g010] * fz
          const d110 = GX[g110] * fx1 + GY[g110] * fy1 + GZ[g110] * fz
          const d001 = GX[g001] * fx + GY[g001] * fy + GZ[g001] * fz1
          const d101 = GX[g101] * fx1 + GY[g101] * fy + GZ[g101] * fz1
          const d011 = GX[g011] * fx + GY[g011] * fy1 + GZ[g011] * fz1
          const d111 = GX[g111] * fx1 + GY[g111] * fy1 + GZ[g111] * fz1

          const val = lerp(
            lerp(lerp(d000, d100, u), lerp(d010, d110, u), v),
            lerp(lerp(d001, d101, u), lerp(d011, d111, u), v),
            w
          )
          pSum += oct.amp * (0.5 + 0.5 * val)
        }

        const perlinFbm = pSum / pNorm
        const w0 = evalWorleyVoxel(wP0, x, y, z)
        const w1 = evalWorleyVoxel(wP1, x, y, z)
        const w2 = evalWorleyVoxel(wP2, x, y, z)
        const w3 = evalWorleyVoxel(wP3, x, y, z)
        const worleyFbm = 0.625 * w0 + 0.25 * w1 + 0.125 * w2
        const pw = Math.max(0, Math.min(1, (perlinFbm - (1 - worleyFbm) * 0.25) / 0.75 + 0.025))
        const g = Math.max(0, Math.min(1, 0.625 * w1 + 0.25 * w2 + 0.125 * w3))
        const b = Math.max(0, Math.min(1, 0.65 * w2 + 0.35 * w3))
        const a = Math.max(0, Math.min(1, w3))
        const k = (rowOff + x) * 4
        out[k] = Math.round(pw * 255)
        out[k + 1] = Math.round(g * 255)
        out[k + 2] = Math.round(b * 255)
        out[k + 3] = Math.round(a * 255)
      }
    }
  }
}

/**
 * Bakes a seamless tileable `size³` 3D Perlin–Worley volume (`RGBA`, `Uint8Array`):
 * - `R`: Perlin–Worley base cloud shape (median ≈ 0.51, aligned with `coverageThreshold`).
 * - `G`, `B`, `A`: 3 octaves of tileable Worley `1 - F1` cauliflower erosion noise.
 * Pure (no GPU) and deterministic in `seed`.
 */
export function bakeCloudNoiseVolume(size = CLOUD_NOISE_SIZE, seed = 1): Uint8Array {
  const n = Math.max(8, Math.floor(size))
  const out = new Uint8Array(n * n * n * 4)
  const plan = createCloudVolumePlan(n, seed)
  bakeCloudNoiseSlices(out, plan, 0, n)
  return out
}

/** Slices `[zStart, zEnd)` of {@link bakeCloudNoiseVolume}, byte for byte (what each cloud-noise worker bakes). */
export function bakeCloudNoiseSlab(size: number, seed: number, zStart: number, zEnd: number): Uint8Array {
  const n = Math.max(8, Math.floor(size))
  const out = new Uint8Array(n * n * (zEnd - zStart) * 4)
  bakeCloudNoiseSlices(out, createCloudVolumePlan(n, seed), zStart, zEnd, zStart)
  return out
}

const volumeCache = new Map<string, Uint8Array>()
const inFlight = new Map<string, Promise<Uint8Array>>()

function cacheCloudVolume(key: string, buf: Uint8Array): void {
  if (volumeCache.size >= 4 && !volumeCache.has(key)) {
    const oldest = volumeCache.keys().next().value
    if (oldest !== undefined) volumeCache.delete(oldest)
  }
  volumeCache.set(key, buf)
}

/** Synchronously retrieve or bake and cache a cloud volume buffer. */
export function getCachedCloudVolume(size: number, seed: number): Uint8Array {
  const key = `${seed}|${size}`
  let buf = volumeCache.get(key)
  if (!buf) {
    buf = bakeCloudNoiseVolume(size, seed)
    cacheCloudVolume(key, buf)
  }
  return buf
}

/** Options for {@link ensureCloudVolumeAsync}. */
export interface CloudVolumeAsyncOptions {
  /** Main-thread time slice before yielding (default `24` ms), used when no worker can run. */
  budgetMs?: number
  /** Progress `0..1`. */
  onProgress?: (fraction: number) => void
  /**
   * Worker factory. Defaults to the package's `cloud-noise-worker.ts` wherever `Worker` exists, which resolves when the
   * source is bundled (Vite). From the published `dist`, pass one built from the `threejs-sky/cloud-noise-worker`
   * export (e.g. Vite's `?worker`). Node and failed workers bake time-sliced on the main thread instead, same bytes.
   */
  createWorker?: () => Worker
  /** Worker count (default `hardwareConcurrency - 1`, at most 4). */
  workers?: number
}

const defaultCloudWorker =
  typeof Worker === 'function'
    ? () => new Worker(new URL('./cloud-noise-worker.ts', import.meta.url), { type: 'module' })
    : undefined

/**
 * Bakes and caches the cloud volume, in workers where possible (z-slabs in parallel) and otherwise in short
 * time-sliced chunks on the main thread. Concurrent calls for the same `(size, seed)` share one bake, so call it
 * early (before `renderer.init()`) to have the volume ready when `Sky.create` asks for it.
 */
export function ensureCloudVolumeAsync(
  size = CLOUD_NOISE_SIZE,
  seed = 1,
  options: CloudVolumeAsyncOptions = {}
): Promise<Uint8Array> {
  const n = Math.max(8, Math.floor(size))
  const key = `${seed}|${n}`
  const existing = volumeCache.get(key)
  if (existing) {
    options.onProgress?.(1)
    return Promise.resolve(existing)
  }
  let job = inFlight.get(key)
  if (!job) {
    job = bakeCloudVolume(n, seed, options).then((out) => {
      cacheCloudVolume(key, out)
      return out
    })
    job.finally(() => inFlight.delete(key)).catch(() => {})
    inFlight.set(key, job)
  }
  return job.then((out) => {
    options.onProgress?.(1)
    return out
  })
}

async function bakeCloudVolumeInWorkers(
  n: number,
  seed: number,
  createWorker: () => Worker,
  options: CloudVolumeAsyncOptions
): Promise<Uint8Array> {
  const count = Math.max(
    1,
    Math.min(n, options.workers ?? Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1))
  )
  const out = new Uint8Array(n * n * n * 4)
  const slice = n * n * 4
  const pool: Worker[] = []
  try {
    for (let i = 0; i < count; i++) pool.push(createWorker())
    let done = 0
    await Promise.all(
      pool.map(
        (w, i) =>
          new Promise<void>((resolve, reject) => {
            const z0 = Math.floor((i * n) / count)
            const z1 = Math.floor(((i + 1) * n) / count)
            w.onerror = (e) => reject(e instanceof ErrorEvent ? (e.error ?? new Error(e.message)) : e)
            w.onmessage = (e: MessageEvent) => {
              out.set(e.data.data as Uint8Array, e.data.zStart * slice)
              done += z1 - z0
              options.onProgress?.(done / n)
              resolve()
            }
            w.postMessage({ size: n, seed, zStart: z0, zEnd: z1 })
          })
      )
    )
  } finally {
    for (const w of pool) w.terminate()
  }
  return out
}

async function bakeCloudVolume(n: number, seed: number, options: CloudVolumeAsyncOptions): Promise<Uint8Array> {
  const createWorker = options.createWorker ?? defaultCloudWorker
  if (createWorker) {
    try {
      return await bakeCloudVolumeInWorkers(n, seed, createWorker, options)
    } catch (err) {
      console.warn('threejs-sky: worker cloud-noise bake failed; baking on the main thread instead.', err)
    }
  }
  const budgetMs = Math.max(4, options.budgetMs ?? 24)
  const out = new Uint8Array(n * n * n * 4)
  const plan = createCloudVolumePlan(n, seed)
  let sliceStart = performance.now()
  for (let z = 0; z < n; z++) {
    bakeCloudNoiseSlices(out, plan, z, z + 1)
    const elapsed = performance.now() - sliceStart
    if (elapsed >= budgetMs && z + 1 < n) {
      options.onProgress?.((z + 1) / n)
      if (typeof setTimeout === 'function') {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      sliceStart = performance.now()
    }
  }
  return out
}

/** Creates a linear-filtered, tileable 3D Perlin–Worley `Data3DTexture` for `cloudColorNode`. */
export function createCloudNoiseTexture(seed = 1, size = CLOUD_NOISE_SIZE): Data3DTexture {
  const data = new Uint8Array(getCachedCloudVolume(size, seed))
  const tex = new Data3DTexture(data, size, size, size)
  tex.format = RGBAFormat
  tex.type = UnsignedByteType
  tex.minFilter = tex.magFilter = LinearFilter
  tex.generateMipmaps = false
  tex.wrapS = tex.wrapT = tex.wrapR = RepeatWrapping
  tex.unpackAlignment = 1
  tex.needsUpdate = true
  return tex
}
