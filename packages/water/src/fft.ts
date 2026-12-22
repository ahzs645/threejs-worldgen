import { GRAVITY, createWaves, type WaveOptions } from './waves.ts'

/** Grid size of each FFT cascade (texels per side). */
export const FFT_SIZE = 64
/** Number of FFT cascades (patch sizes) summed. */
export const FFT_CASCADES = 3
/** Each cascade's patch is this many times smaller than the previous one. */
export const FFT_CASCADE_RATIO = 6
/** The largest patch is this many times the longest wavelength, so the peak waves don't visibly tile. */
export const FFT_PATCH_WAVELENGTHS = 3
/** Seconds for a whitecap trail to fall to 1/e. */
export const FFT_FOAM_DECAY = 1.4

/** One cascade: a periodic `size` × `size` metre patch of the sea on an {@link FFT_SIZE}² grid. */
export interface FftCascade {
  /** Patch size, metres. */
  size: number
  /** Wavenumbers this cascade holds, [min, max) in 1/m (the cascades partition the spectrum). */
  band: [min: number, max: number]
  /**
   * Displacement mip chain, RGBA per texel: horizontal x, height, horizontal z (metres), 0. Level 0 is
   * the full grid; each level is the 2×2 box average of the one above it.
   */
  displacement: Float32Array[]
  /** Slope mip chain, RGBA: ∂h/∂x, ∂h/∂z, ∂Dx/∂x, ∂Dz/∂z. */
  slope: Float32Array[]
  /**
   * Second mip chain, RGBA: ∂Dx/∂z, (∂h/∂x)² + (∂h/∂z)², foam trail, 0. Mip filtering averages the squared
   * slope, so `G − |mean slope|²` at a level is the slope variance the level averaged away (LEAN mapping).
   */
  moments: Float32Array[]
}

/** A surface point from {@link FftOcean.sample}. */
export interface FftSample {
  /** Height above the undisturbed level, metres. */
  height: number
  /** Unit surface normal. */
  nx: number
  ny: number
  nz: number
}

/**
 * A Tessendorf FFT ocean on the CPU: a directional Pierson–Moskowitz wind sea split across
 * {@link FFT_CASCADES} patch sizes, re-synthesised every {@link FftOcean.update} by inverse FFTs.
 *
 * Deterministic for a given `seed`. The spectrum peaks at the longest wavelength of `options.wavelength`,
 * is cut below the shortest, and the drawn amplitudes are scaled so the time-averaged height variance equals
 * the Gerstner wave set the same options build (`createWaves`), so switching `model` keeps the sea state. Grids are periodic, so the box-filtered mip
 * chains are exact averages; a shader samples them with mip filtering for distance filtering, and the
 * moments chain gives it the slope variance each mip level averaged away.
 */
export class FftOcean {
  readonly cascades: FftCascade[] = []
  /** Horizontal displacement scale, metres per metre (Tessendorf's |λ|; the sign that sharpens crests is applied in `update`). */
  readonly choppiness: number
  private readonly n = FFT_SIZE
  private readonly spectra: {
    h0: Float64Array
    k: Float64Array
    omega: Float64Array
  }[] = []
  private readonly re = new Float64Array(FFT_SIZE * FFT_SIZE * 4)
  private readonly im = new Float64Array(FFT_SIZE * FFT_SIZE * 4)
  private readonly fft = createFft(FFT_SIZE)
  private lastTime = Number.NaN

  constructor(options: WaveOptions) {
    const n = this.n
    const lo = Math.max(1e-3, Math.min(options.wavelength[0], options.wavelength[1]))
    const hi = Math.max(lo, options.wavelength[0], options.wavelength[1])
    const kPeak = (2 * Math.PI) / hi
    const kCut = (2 * Math.PI) / lo
    const wind = Math.atan2(options.direction[1], options.direction[0]) || 0
    // Directional spreading cos^2s(Δθ/2): spread 1 → s = 1 (nearly isotropic), spread 0 → s = 24 (one direction).
    const s = 1 + (1 - Math.max(0, Math.min(1, options.spread))) * 23
    const speed = options.speed
    this.choppiness = Math.max(0, Math.min(1, options.choppiness)) * 1.2
    const rand = gaussian(options.seed)
    const target = createWaves(options).reduce((sum, w) => sum + (w.amplitude * w.amplitude) / 2, 0)

    let variance = 0
    let size = hi * FFT_PATCH_WAVELENGTHS
    let kLow = 0
    for (let c = 0; c < FFT_CASCADES; c++) {
      // Each cascade keeps wavelengths of at least 4 texels; the last one runs to its Nyquist limit.
      const kHigh = c === FFT_CASCADES - 1 ? (Math.PI * n) / size : (Math.PI * n) / (2 * size)
      const dk = (2 * Math.PI) / size
      const h0 = new Float64Array(n * n * 2)
      const kArr = new Float64Array(n * n * 3)
      const omega = new Float64Array(n * n)
      for (let j = 0; j < n; j++) {
        const mz = j < n / 2 ? j : j - n
        for (let i = 0; i < n; i++) {
          const mx = i < n / 2 ? i : i - n
          const idx = j * n + i
          const kx = mx * dk,
            kz = mz * dk
          const k = Math.hypot(kx, kz)
          kArr[idx * 3] = kx
          kArr[idx * 3 + 1] = kz
          kArr[idx * 3 + 2] = k
          omega[idx] = Math.sqrt(GRAVITY * k) * speed
          // Draw the Gaussians for every texel (in grid order) so the sea doesn't depend on band edges.
          const g1 = rand(),
            g2 = rand()
          if (k === 0 || k < kLow || k >= kHigh || k > kCut * 1.5) continue
          // Pierson–Moskowitz in wavenumber, per unit area of the k-plane (÷ k), with a soft short-wave cut.
          const spectrum = (Math.exp(-1.25 * (kPeak / k) ** 2) / k ** 4) * Math.exp(-((k / kCut) ** 2))
          const dir = Math.abs(Math.cos((Math.atan2(kz, kx) - wind) / 2)) ** (2 * s)
          const amp = Math.sqrt((spectrum * dir * dk * dk) / 2)
          h0[idx * 2] = g1 * amp
          h0[idx * 2 + 1] = g2 * amp
          // Time-averaged variance this draw adds: |h̃(k,t)|² averages |h̃0(k)|² + |h̃0(−k)|² over the cycle.
          variance += 2 * (h0[idx * 2] ** 2 + h0[idx * 2 + 1] ** 2)
        }
      }
      this.spectra.push({ h0, k: kArr, omega })
      this.cascades.push({
        size,
        band: [kLow, kHigh],
        displacement: mipChain(n),
        slope: mipChain(n),
        moments: mipChain(n)
      })
      kLow = kHigh
      size /= FFT_CASCADE_RATIO
    }
    const scale = variance > 0 ? Math.sqrt(target / variance) : 0
    for (const sp of this.spectra) for (let i = 0; i < sp.h0.length; i++) sp.h0[i] *= scale
  }

  /** Re-synthesises every cascade at `time` seconds (a no-op for the time it already holds). The foam trail decays by the time since the last update. */
  update(time: number): void {
    if (time === this.lastTime) return
    const n = this.n
    const nn = n * n
    const dt = Number.isNaN(this.lastTime) ? 0 : Math.max(0, time - this.lastTime)
    this.lastTime = time
    const decay = Math.exp(-dt / FFT_FOAM_DECAY)
    // Negative: Tessendorf's D = −i(k/|k|)h̃ points away from crests, so λ < 0 pulls water into them.
    const lambda = -this.choppiness
    const { re, im } = this
    for (let c = 0; c < this.cascades.length; c++) {
      const { h0, k: kArr, omega } = this.spectra[c]
      re.fill(0)
      im.fill(0)
      for (let j = 0; j < n; j++) {
        const jn = ((n - j) % n) * n
        for (let i = 0; i < n; i++) {
          const idx = j * n + i
          const k = kArr[idx * 3 + 2]
          if (k === 0) continue
          const neg = jn + ((n - i) % n)
          const ph = omega[idx] * time
          const cs = Math.cos(ph),
            sn = Math.sin(ph)
          // h̃(k, t) = h̃0(k) e^{iωt} + conj(h̃0(−k)) e^{−iωt}: Hermitian, so every field below is real.
          const ar = h0[idx * 2],
            ai = h0[idx * 2 + 1]
          const br = h0[neg * 2],
            bi = -h0[neg * 2 + 1]
          const hr = ar * cs - ai * sn + (br * cs + bi * sn)
          const hi = ar * sn + ai * cs + (bi * cs - br * sn)
          const kx = kArr[idx * 3],
            kz = kArr[idx * 3 + 1]
          const ux = kx / k,
            uz = kz / k
          // Four complex fields, each packing two real ones as A + iB:
          // (h, Dx) with D̃x = −iλ(kx/k)h̃; (Dz, ∂h/∂x) with ∂h/∂x = i kx h̃;
          // (∂h/∂z, ∂Dx/∂x) with ∂Dx/∂x = λ kx²/k h̃; (∂Dz/∂z, ∂Dx/∂z).
          const dxr = lambda * ux * hi,
            dxi = -lambda * ux * hr
          const dzr = lambda * uz * hi,
            dzi = -lambda * uz * hr
          const sxr = -kx * hi,
            sxi = kx * hr
          const szr = -kz * hi,
            szi = kz * hr
          const jxx = lambda * kx * ux,
            jzz = lambda * kz * uz,
            jxz = lambda * kx * uz
          set(re, im, idx, hr - dxi, hi + dxr)
          set(re, im, nn + idx, dzr - sxi, dzi + sxr)
          set(re, im, 2 * nn + idx, szr - jxx * hi, szi + jxx * hr)
          set(re, im, 3 * nn + idx, jzz * hr - jxz * hi, jzz * hi + jxz * hr)
        }
      }
      for (let f = 0; f < 4; f++) this.fft(re, im, f * nn)
      const cas = this.cascades[c]
      const d = cas.displacement[0],
        sl = cas.slope[0],
        mo = cas.moments[0]
      for (let i = 0; i < nn; i++) {
        const o = i * 4
        const sx = im[nn + i],
          sz = re[2 * nn + i]
        const jx = im[2 * nn + i],
          jz = re[3 * nn + i],
          jc = im[3 * nn + i]
        d[o] = im[i]
        d[o + 1] = re[i]
        d[o + 2] = re[nn + i]
        sl[o] = sx
        sl[o + 1] = sz
        sl[o + 2] = jx
        sl[o + 3] = jz
        mo[o] = jc
        mo[o + 1] = sx * sx + sz * sz
        // This cascade's own fold (1 − Jacobian determinant), held and decayed: the trail behind a whitecap.
        const fold = 1 - ((1 + jx) * (1 + jz) - jc * jc)
        mo[o + 2] = Math.max(fold, mo[o + 2] * decay)
      }
      downsample(cas.displacement, n)
      downsample(cas.slope, n)
      downsample(cas.moments, n)
    }
  }

  /**
   * Height and normal at tangent-plane metres (x, z), for buoyancy. The surface moves sideways, so the
   * rest point that ends up above (x, z) is found by fixed-point iteration. `offset[c]` is added to the
   * coordinates of cascade `c` (the ocean's float64 grid origin, reduced modulo the patch size).
   */
  sample(
    x: number,
    z: number,
    offset: ArrayLike<number> | null = null,
    out: FftSample = { height: 0, nx: 0, ny: 1, nz: 0 }
  ): FftSample {
    let px = x,
      pz = z
    for (let iter = 0; iter < 4; iter++) {
      let dx = 0,
        dz = 0
      for (let c = 0; c < this.cascades.length; c++) {
        bilinear(this.cascades[c].displacement[0], this.n, this.uv(c, px, pz, offset), _t)
        dx += _t[0]
        dz += _t[2]
      }
      px = x - dx
      pz = z - dz
    }
    let h = 0,
      sx = 0,
      sz = 0
    for (let c = 0; c < this.cascades.length; c++) {
      const uv = this.uv(c, px, pz, offset)
      bilinear(this.cascades[c].displacement[0], this.n, uv, _t)
      h += _t[1]
      bilinear(this.cascades[c].slope[0], this.n, uv, _t)
      sx += _t[0]
      sz += _t[1]
    }
    const len = Math.hypot(sx, 1, sz)
    out.height = h
    out.nx = -sx / len
    out.ny = 1 / len
    out.nz = -sz / len
    return out
  }

  private uv(c: number, x: number, z: number, offset: ArrayLike<number> | null): [number, number] {
    const size = this.cascades[c].size
    _uv[0] = (x + (offset?.[c * 2] ?? 0)) / size
    _uv[1] = (z + (offset?.[c * 2 + 1] ?? 0)) / size
    return _uv
  }
}

const _t = new Float32Array(4)
const _uv: [number, number] = [0, 0]

function set(re: Float64Array, im: Float64Array, i: number, r: number, m: number) {
  re[i] = r
  im[i] = m
}

/** Mip chain of RGBA float levels for an n × n grid (n a power of two), down to 1 × 1. */
function mipChain(n: number): Float32Array[] {
  const levels: Float32Array[] = []
  for (let s = n; s >= 1; s >>= 1) levels.push(new Float32Array(s * s * 4))
  return levels
}

/** Fills levels 1… of a mip chain by 2×2 box averages of the level above. */
export function downsample(levels: Float32Array[], n: number): void {
  for (let l = 1, s = n >> 1; l < levels.length; l++, s >>= 1) {
    const src = levels[l - 1],
      dst = levels[l]
    const w = s * 2
    for (let j = 0; j < s; j++)
      for (let i = 0; i < s; i++) {
        const a = (j * 2 * w + i * 2) * 4,
          b = a + 4,
          c = a + w * 4,
          d = c + 4
        const o = (j * s + i) * 4
        for (let ch = 0; ch < 4; ch++) dst[o + ch] = (src[a + ch] + src[b + ch] + src[c + ch] + src[d + ch]) * 0.25
      }
  }
}

/** Periodic bilinear lookup of an RGBA n × n grid at uv (1 = one patch), texel centres at (i + 0.5) / n. */
function bilinear(data: Float32Array, n: number, uv: readonly number[], out: Float32Array): Float32Array {
  const fx = uv[0] * n - 0.5,
    fz = uv[1] * n - 0.5
  const x0 = Math.floor(fx),
    z0 = Math.floor(fz)
  const tx = fx - x0,
    tz = fz - z0
  const i0 = ((x0 % n) + n) % n,
    i1 = (i0 + 1) % n
  const j0 = ((z0 % n) + n) % n,
    j1 = (j0 + 1) % n
  for (let ch = 0; ch < 4; ch++) {
    const a = data[(j0 * n + i0) * 4 + ch],
      b = data[(j0 * n + i1) * 4 + ch]
    const c = data[(j1 * n + i0) * 4 + ch],
      d = data[(j1 * n + i1) * 4 + ch]
    out[ch] = (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz
  }
  return out
}

/**
 * In-place 2-D inverse DFT (f[x] = Σ F[k] e^{+2πi k·x / n}, no 1/n² factor) of an n × n complex grid
 * stored at `offset` in `re`/`im`, row-major. n must be a power of two. Radix-2, iterative.
 */
export function createFft(n: number): (re: Float64Array, im: Float64Array, offset?: number) => void {
  const bits = Math.log2(n)
  if (!Number.isInteger(bits)) throw new Error(`FFT size ${n} is not a power of two`)
  const rev = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    rev[i] = r
  }
  const cosT = new Float64Array(n / 2),
    sinT = new Float64Array(n / 2)
  for (let i = 0; i < n / 2; i++) {
    cosT[i] = Math.cos((2 * Math.PI * i) / n)
    sinT[i] = Math.sin((2 * Math.PI * i) / n)
  }
  const lr = new Float64Array(n),
    li = new Float64Array(n)
  const line = (re: Float64Array, im: Float64Array, start: number, stride: number) => {
    for (let i = 0; i < n; i++) {
      const s = start + rev[i] * stride
      lr[i] = re[s]
      li[i] = im[s]
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1,
        step = n / size
      for (let i = 0; i < n; i += size)
        for (let j = 0; j < half; j++) {
          const wr = cosT[j * step],
            wi = sinT[j * step]
          const a = i + j,
            b = a + half
          const tr = lr[b] * wr - li[b] * wi,
            ti = lr[b] * wi + li[b] * wr
          lr[b] = lr[a] - tr
          li[b] = li[a] - ti
          lr[a] += tr
          li[a] += ti
        }
    }
    for (let i = 0; i < n; i++) {
      const s = start + i * stride
      re[s] = lr[i]
      im[s] = li[i]
    }
  }
  return (re, im, offset = 0) => {
    for (let r = 0; r < n; r++) line(re, im, offset + r * n, 1)
    for (let c = 0; c < n; c++) line(re, im, offset + c, n)
  }
}

/** Seeded standard-normal generator (Box–Muller over a mulberry32 stream of an FNV-1a hash of the seed). */
function gaussian(seed: number | string): () => number {
  let a = 0x9e3779b9
  for (const ch of `fft:${seed}`) a = Math.imul(a ^ ch.charCodeAt(0), 16777619)
  const next = () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  let spare: number | null = null
  return () => {
    if (spare !== null) {
      const v = spare
      spare = null
      return v
    }
    const u = Math.max(next(), 1e-12),
      v = next()
    const r = Math.sqrt(-2 * Math.log(u))
    spare = r * Math.sin(2 * Math.PI * v)
    return r * Math.cos(2 * Math.PI * v)
  }
}
