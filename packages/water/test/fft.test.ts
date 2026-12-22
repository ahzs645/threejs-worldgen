import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FFT_CASCADES, FFT_SIZE, FftOcean, createFft, downsample } from '../src/fft.ts'
import { createWaves, type WaveOptions } from '../src/waves.ts'

const SEA: WaveOptions = {
  count: 12,
  seed: 1,
  amplitude: 0.45,
  wavelength: [0.6, 42],
  direction: [1, 0.35],
  spread: 0.55,
  choppiness: 0.75,
  speed: 1
}

test('createFft is the inverse DFT f[x] = Σ F[k] e^{+2πi k·x/n}', () => {
  const n = 8
  const re = new Float64Array(n * n),
    im = new Float64Array(n * n)
  for (let i = 0; i < n * n; i++) {
    re[i] = Math.sin(i * 1.7) + 0.3 * Math.cos(i * 0.31)
    im[i] = Math.cos(i * 2.3)
  }
  const expectRe = new Float64Array(n * n),
    expectIm = new Float64Array(n * n)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let sr = 0,
        si = 0
      for (let ky = 0; ky < n; ky++)
        for (let kx = 0; kx < n; kx++) {
          const a = (2 * Math.PI * (kx * x + ky * y)) / n
          const fr = re[ky * n + kx],
            fi = im[ky * n + kx]
          sr += fr * Math.cos(a) - fi * Math.sin(a)
          si += fr * Math.sin(a) + fi * Math.cos(a)
        }
      expectRe[y * n + x] = sr
      expectIm[y * n + x] = si
    }
  createFft(n)(re, im)
  for (let i = 0; i < n * n; i++) {
    assert.ok(Math.abs(re[i] - expectRe[i]) < 1e-9, `re[${i}]`)
    assert.ok(Math.abs(im[i] - expectIm[i]) < 1e-9, `im[${i}]`)
  }
})

test('FftOcean is deterministic per seed and its cascades partition the spectrum', () => {
  const a = new FftOcean(SEA),
    b = new FftOcean(SEA),
    c = new FftOcean({ ...SEA, seed: 2 })
  a.update(3.2)
  b.update(3.2)
  c.update(3.2)
  assert.deepEqual(a.cascades[0].displacement[0], b.cascades[0].displacement[0])
  assert.notDeepEqual(a.cascades[0].displacement[0], c.cascades[0].displacement[0])
  assert.equal(a.cascades.length, FFT_CASCADES)
  assert.equal(a.cascades[0].band[0], 0)
  for (let i = 1; i < a.cascades.length; i++) {
    assert.equal(a.cascades[i].band[0], a.cascades[i - 1].band[1], 'bands are contiguous: no wave counted twice')
    assert.ok(a.cascades[i].size < a.cascades[i - 1].size)
  }
  assert.equal(a.cascades[0].size, 42 * 3, 'the largest patch holds three peak wavelengths')
})

test('FftOcean height variance matches the Gerstner set the same options build', () => {
  for (const seed of [1, 7, 'storm']) {
    const target = createWaves({ ...SEA, seed }).reduce((s, w) => s + (w.amplitude * w.amplitude) / 2, 0)
    const o = new FftOcean({ ...SEA, seed })
    // The draw is normalised to its time-averaged variance (at one instant ±k interfere), so average
    // over ~10 beat periods of the peak wave.
    let v = 0
    const times = 40
    for (let t = 0; t < times; t++) {
      o.update(t * 0.65)
      for (const c of o.cascades) {
        const d = c.displacement[0]
        let s = 0
        for (let i = 0; i < FFT_SIZE * FFT_SIZE; i++) s += d[i * 4 + 1] ** 2
        v += s / (FFT_SIZE * FFT_SIZE) / times
      }
    }
    assert.ok(Math.abs(v / target - 1) < 0.05, `seed ${seed}: variance ${v.toFixed(4)} vs ${target.toFixed(4)}`)
  }
})

test('FftOcean slopes are the derivatives of its heights, and the mean height is zero', () => {
  const o = new FftOcean(SEA)
  o.update(5)
  const c = o.cascades[0]
  const d = c.displacement[0],
    sl = c.slope[0]
  const n = FFT_SIZE,
    dx = c.size / n
  let dot = 0,
    aa = 0,
    bb = 0
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const fd = (d[(j * n + ((i + 1) % n)) * 4 + 1] - d[(j * n + ((i + n - 1) % n)) * 4 + 1]) / (2 * dx)
      const s = sl[(j * n + i) * 4]
      dot += fd * s
      aa += fd * fd
      bb += s * s
    }
  assert.ok(dot / Math.sqrt(aa * bb) > 0.95, 'central differences of h correlate with ∂h/∂x')
  const top = c.displacement[c.displacement.length - 1]
  assert.ok(Math.abs(top[1]) < 1e-6, `1×1 mip (the mean) is ${top[1]}`)
})

test('FftOcean choppiness pulls water towards the crests (they sharpen and squeeze, troughs widen)', () => {
  const o = new FftOcean(SEA)
  o.update(4)
  for (const c of o.cascades) {
    const d = c.displacement[0],
      s = c.slope[0]
    let hh = 0,
      jj = 0,
      hj = 0
    for (let i = 0; i < FFT_SIZE * FFT_SIZE; i++) {
      const h = d[i * 4 + 1],
        div = s[i * 4 + 2] + s[i * 4 + 3]
      hh += h * h
      jj += div * div
      hj += h * div
    }
    assert.ok(hj / Math.sqrt(hh * jj) < -0.5, `patch ${c.size} m: ∇·D must be negative under crests`)
  }
})

test('FftOcean.sample finds the displaced surface over a point', () => {
  const o = new FftOcean(SEA)
  o.update(2)
  // A rest point p is carried to p + D(p); sampling there must return h(p).
  for (const [px, pz] of [
    [3.1, 7.4],
    [40.2, -11.9],
    [-5.5, 22.25]
  ]) {
    let dx = 0,
      h = 0,
      dz = 0
    for (const c of o.cascades) {
      const t = lookup(c.displacement[0], c.size, px, pz)
      dx += t[0]
      h += t[1]
      dz += t[2]
    }
    const s = o.sample(px + dx, pz + dz)
    assert.ok(Math.abs(s.height - h) < 0.02, `height ${s.height.toFixed(3)} vs ${h.toFixed(3)}`)
    assert.ok(s.ny > 0.5 && Math.abs(Math.hypot(s.nx, s.ny, s.nz) - 1) < 1e-9)
  }
})

test('downsample box-filters each level from the one above', () => {
  const levels = [new Float32Array(4 * 4 * 4), new Float32Array(2 * 2 * 4), new Float32Array(4)]
  for (let i = 0; i < 16; i++) levels[0].set([i, 2 * i, 1, 0], i * 4)
  downsample(levels, 4)
  assert.deepEqual([...levels[1].slice(0, 4)], [2.5, 5, 1, 0]) // texels 0, 1, 4, 5
  assert.deepEqual([...levels[2]], [7.5, 15, 1, 0])
})

function lookup(data: Float32Array, size: number, x: number, z: number): number[] {
  const n = FFT_SIZE
  const fx = (x / size) * n - 0.5,
    fz = (z / size) * n - 0.5
  const x0 = Math.floor(fx),
    z0 = Math.floor(fz)
  const tx = fx - x0,
    tz = fz - z0
  const at = (i: number, j: number, ch: number) => data[((((j % n) + n) % n) * n + (((i % n) + n) % n)) * 4 + ch]
  return [0, 1, 2].map(
    (ch) =>
      (at(x0, z0, ch) * (1 - tx) + at(x0 + 1, z0, ch) * tx) * (1 - tz) +
      (at(x0, z0 + 1, ch) * (1 - tx) + at(x0 + 1, z0 + 1, ch) * tx) * tz
  )
}
