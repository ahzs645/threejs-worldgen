import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ensureCloudVolumeAsync, getCachedCloudVolume } from '../src/cloud-noise.ts'
import { hash3, mulberry32 } from '../src/util.ts'
import {
  CLOUD_NOISE_SIZE,
  Clouds,
  bakeCloudNoiseVolume,
  beerPowder,
  cloudDensity,
  cloudPhase,
  cloudShape,
  cloudWeather,
  coverageThreshold,
  dualCloudPhase,
  sunTransmittance
} from '../src/clouds.ts'

test('cloud shape: flat base that thins into a rounded top', () => {
  assert.equal(cloudShape(0), 0)
  assert.ok(cloudShape(0.03) > 0.5) // sharp base, not a soft fade
  assert.ok(cloudShape(0.5) > cloudShape(0.8))
  assert.ok(cloudShape(0.8) > cloudShape(0.95))
  assert.equal(cloudShape(1), 0)
})

test('cloud density falls with height and rises with coverage', () => {
  const n = 0.6
  const dense = coverageThreshold(0.8) // more coverage = lower threshold
  const sparse = coverageThreshold(0.2)
  assert.ok(dense < sparse)
  assert.ok(cloudDensity(n, dense, 0.2) > cloudDensity(n, sparse, 0.2))
  assert.ok(cloudDensity(n, dense, 0.2) > cloudDensity(n, dense, 0.7))
  assert.ok(cloudDensity(n, dense, 0.7) > cloudDensity(n, dense, 0.95))
  assert.equal(cloudDensity(0.3, dense, 0.2), 0) // clear sky
})

test('cloud phase peaks forward', () => {
  const forward = cloudPhase(1),
    side = cloudPhase(0),
    back = cloudPhase(-1)
  assert.ok(forward > side)
  assert.ok(side > back)
  assert.ok(forward > 10 * side)
})

test('sun transmittance falls from the top of the deck to its base', () => {
  const density = (h: number) => 0.2 + 0.8 * h
  const opts = { density, elevation: 0.6 }
  const low = shadow(0.05, opts)
  const mid = shadow(0.5, opts)
  const high = shadow(0.9, opts)
  assert.ok(high > mid && mid > low, 'higher in the cloud is brighter')
  assert.ok(high / low > 5, 'the base is visibly darker than the top')
})

test('the sun march spans the whole slab above the sample', () => {
  // Four taps from the base must reach the top: transmittance = exp(-extinction * depth).
  const depth = 2800,
    extinction = 0.0035
  const t = sunTransmittance(0, () => 1, { depth, extinction, taps: 4 })
  assert.ok(Math.abs(t - Math.exp(-extinction * depth)) < 1e-9)
})

/** Transmittance from fractional height `f`, normalised so the test reads in one place. */
function shadow(f: number, o: { density: (h: number) => number; elevation: number }): number {
  return sunTransmittance(f, o.density, { depth: 1200, extinction: 0.004, sunUp: o.elevation, taps: 4 })
}

test('3D Perlin–Worley cloud volume is deterministic, seeded and toroidally tileable', () => {
  const N = 32
  const a = bakeCloudNoiseVolume(N, 7)
  const b = bakeCloudNoiseVolume(N, 7)
  const c = bakeCloudNoiseVolume(N, 99)
  assert.equal(a.length, N * N * N * 4)
  assert.deepEqual(a, b)
  assert.notDeepEqual(a, c)
  const idx = (x: number, y: number, z: number) => (((z % N) * N + (y % N)) * N + (x % N)) * 4
  let maxEdgeJump = 0
  let maxInteriorJump = 0
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      maxEdgeJump = Math.max(
        maxEdgeJump,
        Math.abs(a[idx(N - 1, i, j)] - a[idx(0, i, j)]),
        Math.abs(a[idx(i, N - 1, j)] - a[idx(i, 0, j)]),
        Math.abs(a[idx(i, j, N - 1)] - a[idx(i, j, 0)])
      )
      maxInteriorJump = Math.max(
        maxInteriorJump,
        Math.abs(a[idx(8, i, j)] - a[idx(9, i, j)]),
        Math.abs(a[idx(i, 8, j)] - a[idx(i, 9, j)]),
        Math.abs(a[idx(i, j, 8)] - a[idx(i, j, 9)])
      )
    }
  }
  assert.ok(maxEdgeJump <= maxInteriorJump + 8, `boundary jump ${maxEdgeJump} vs interior ${maxInteriorJump}`)
})

test('dual-lobe HG phase and Beer–Powder multiple-scattering curves behave physically', () => {
  const fwd = dualCloudPhase(1, 0.78, -0.25)
  const side = dualCloudPhase(0, 0.78, -0.25)
  const back = dualCloudPhase(-1, 0.78, -0.25)
  assert.ok(fwd > side * 10, `strong forward silver lining ${fwd} vs ${side}`)
  assert.ok(back > side, `secondary backscatter lobe ${back} > ${side}`)
  // Beer–Powder starts at 0, peaks at intermediate optical depth (~0.55 / extinction), then decays.
  assert.equal(beerPowder(0, 1), 0)
  assert.ok(beerPowder(0.55, 1) > beerPowder(0.05, 1))
  assert.ok(beerPowder(0.55, 1) > beerPowder(5, 1))
})

test('Clouds constructs cleanly in Node and exposes 3D noise texture & transmittance', () => {
  const clouds = new Clouds({ coverage: 0.99, seed: 3 })
  assert.ok(clouds.noiseTexture.isData3DTexture)
  assert.equal(clouds.noiseTexture.generateMipmaps, false)
  assert.ok(CLOUD_NOISE_SIZE >= 128)
  assert.ok(clouds.transmittanceAt(0, 0, 0, 1) < 1, 'high coverage dims direct sunlight')
  clouds.set({ enabled: false })
  assert.equal(clouds.transmittanceAt(0, 0, 0, 1), 1)
  clouds.dispose()
})

test('Clouds wraps J2000 wind UVs modulo 50 and toggles orbital renderOrder above deck', () => {
  const clouds = new Clouds({ coverage: 0.4, wind: [6, 1.5] })
  const light = {
    sun: [1, 1, 1] as [number, number, number],
    moon: [0, 0, 0] as [number, number, number],
    ambient: [0.3, 0.4, 0.5] as [number, number, number],
    haze: [0.6, 0.7, 0.8] as [number, number, number],
    hazeFade: 1
  }
  const identityMat: [number, number, number, number, number, number, number, number, number] = [
    1, 0, 0, 0, 1, 0, 0, 0, 1
  ]
  clouds.update(
    {
      frame: 'local',
      time: 8.4e8,
      planetRadius: 120_000,
      cameraToPlanet: [0, 120_050, 0],
      sunDirection: [0, 1, 0],
      bodyMatrix: identityMat,
      latitude: 90,
      longitude: 0
    } as never,
    [0, 50, 0],
    light,
    1
  )
  const w = clouds.uniforms.wind.value
  const cw = clouds.uniforms.cirrusWind.value
  const off = clouds.uniforms.offset.value
  assert.ok(w.x >= 0 && w.x < 50 && w.z >= 0 && w.z < 50, `wrapped wind ${w.x}, ${w.z}`)
  assert.ok(cw.x >= 0 && cw.x < 50 && cw.z >= 0 && cw.z < 50, `wrapped cirrusWind ${cw.x}, ${cw.z}`)
  assert.ok(off.x >= 0 && off.x < 50 && off.y >= 0 && off.y < 50 && off.z >= 0 && off.z < 50)
  assert.equal(clouds.object.renderOrder, -999)
  assert.equal((clouds.object.material as { depthTest: boolean }).depthTest, true)

  clouds.update(
    {
      frame: 'local',
      time: 8.4e8,
      planetRadius: 120_000,
      cameraToPlanet: [0, 200_000, 0],
      sunDirection: [0, 1, 0],
      bodyMatrix: identityMat,
      latitude: 90,
      longitude: 0
    } as never,
    [0, 80_000, 0],
    light,
    1
  )
  assert.equal(clouds.object.renderOrder, 2)
  assert.equal((clouds.object.material as { depthTest: boolean }).depthTest, false)
  clouds.dispose()
})

test('ensureCloudVolumeAsync matches reference and synchronous bakeCloudNoiseVolume byte-for-byte', async () => {
  const n = 32
  const seed = 7
  const refOut = new Uint8Array(n * n * n * 4)
  const grads: readonly [number, number, number][] = [
    [1, 1, 0],
    [-1, 1, 0],
    [1, -1, 0],
    [-1, -1, 0],
    [1, 0, 1],
    [-1, 0, 1],
    [1, 0, -1],
    [-1, 0, -1],
    [0, 1, 1],
    [0, -1, 1],
    [0, 1, -1],
    [0, -1, -1]
  ]
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  const perlinOctave = (period: number, x: number, y: number, z: number): number => {
    const sx = (x * period) / n
    const sy = (y * period) / n
    const sz = (z * period) / n
    const x0 = Math.floor(sx),
      y0 = Math.floor(sy),
      z0 = Math.floor(sz)
    const fx = sx - x0,
      fy = sy - y0,
      fz = sz - z0
    const u = fade(fx),
      v = fade(fy),
      w = fade(fz)
    const gradDot = (dx: number, dy: number, dz: number) => {
      const ix = (x0 + dx) % period
      const iy = (y0 + dy) % period
      const iz = (z0 + dz) % period
      const g = grads[hash3(ix ^ seed, iy ^ (period * 131), iz ^ 0x9e37) % 12]
      return g[0] * (fx - dx) + g[1] * (fy - dy) + g[2] * (fz - dz)
    }
    const val = lerp(
      lerp(lerp(gradDot(0, 0, 0), gradDot(1, 0, 0), u), lerp(gradDot(0, 1, 0), gradDot(1, 1, 0), u), v),
      lerp(lerp(gradDot(0, 0, 1), gradDot(1, 0, 1), u), lerp(gradDot(0, 1, 1), gradDot(1, 1, 1), u), v),
      w
    )
    return 0.5 + 0.5 * val
  }
  const makeWorleyPoints = (period: number, salt: number): Float32Array => {
    const pts = new Float32Array(period * period * period * 3)
    const rand = mulberry32(hash3(seed, period, salt))
    for (let i = 0; i < pts.length; i++) pts[i] = 0.08 + 0.84 * rand()
    return pts
  }
  const worleyAt = (period: number, pts: Float32Array, x: number, y: number, z: number): number => {
    const sx = ((x + 0.5) * period) / n
    const sy = ((y + 0.5) * period) / n
    const sz = ((z + 0.5) * period) / n
    const cx = Math.floor(sx),
      cy = Math.floor(sy),
      cz = Math.floor(sz)
    const fx = sx - cx,
      fy = sy - cy,
      fz = sz - cz
    let minD2 = 10
    for (let dz = -1; dz <= 1; dz++) {
      const wz = (cz + dz + period) % period
      for (let dy = -1; dy <= 1; dy++) {
        const wy = (cy + dy + period) % period
        for (let dx = -1; dx <= 1; dx++) {
          const wx = (cx + dx + period) % period
          const idx = ((wz * period + wy) * period + wx) * 3
          const px = dx + pts[idx] - fx
          const py = dy + pts[idx + 1] - fy
          const pz = dz + pts[idx + 2] - fz
          const d2 = px * px + py * py + pz * pz
          if (d2 < minD2) minD2 = d2
        }
      }
    }
    return 1 - Math.min(1, Math.sqrt(minD2) / 0.95)
  }
  const perlinPeriods = [4, 8, 16, 32].filter((p) => p <= n)
  const wPts0 = makeWorleyPoints(4, 11)
  const wPts1 = makeWorleyPoints(8, 23)
  const wPts2 = makeWorleyPoints(16, 37)
  const wPts3 = makeWorleyPoints(24, 53)
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let pSum = 0,
          pAmp = 0.5,
          pNorm = 0
        for (const p of perlinPeriods) {
          pSum += pAmp * perlinOctave(p, x, y, z)
          pNorm += pAmp
          pAmp *= 0.5
        }
        const perlinFbm = pSum / pNorm
        const w0 = worleyAt(4, wPts0, x, y, z)
        const w1 = worleyAt(8, wPts1, x, y, z)
        const w2 = worleyAt(16, wPts2, x, y, z)
        const w3 = worleyAt(24, wPts3, x, y, z)
        const worleyFbm = 0.625 * w0 + 0.25 * w1 + 0.125 * w2
        const pw = Math.max(0, Math.min(1, (perlinFbm - (1 - worleyFbm) * 0.25) / 0.75 + 0.025))
        const g = Math.max(0, Math.min(1, 0.625 * w1 + 0.25 * w2 + 0.125 * w3))
        const b = Math.max(0, Math.min(1, 0.65 * w2 + 0.35 * w3))
        const a = Math.max(0, Math.min(1, w3))
        const k = ((z * n + y) * n + x) * 4
        refOut[k] = Math.round(pw * 255)
        refOut[k + 1] = Math.round(g * 255)
        refOut[k + 2] = Math.round(b * 255)
        refOut[k + 3] = Math.round(a * 255)
      }
    }
  }

  const syncOut = bakeCloudNoiseVolume(n, seed)
  assert.deepEqual(syncOut, refOut)

  const progress: number[] = []
  const asyncOut = await ensureCloudVolumeAsync(n, seed, {
    budgetMs: 4,
    onProgress: (f) => progress.push(f)
  })
  assert.deepEqual(asyncOut, syncOut)
  assert.ok(progress.length >= 1)
  assert.equal(progress[progress.length - 1], 1)
  for (let i = 1; i < progress.length; i++) {
    assert.ok(progress[i] >= progress[i - 1])
  }
})

test('weather systems: a smooth zero-mean field with stormy and clear regions (common #02)', () => {
  const vol = getCachedCloudVolume(CLOUD_NOISE_SIZE, 1)
  const S = 45_000
  assert.equal(cloudWeather(vol, [1e5, 2e4, -3e4], 0), 0, 'systemSize 0 turns weather off')
  assert.equal(cloudWeather(vol, [1e5, 2e4, -3e4], S), cloudWeather(vol, [1e5, 2e4, -3e4], S), 'deterministic')
  const rand = mulberry32(hash3(5, 0xa1))
  const w: number[] = []
  let step = 0
  for (let i = 0; i < 3000; i++) {
    const p: [number, number, number] = [(rand() - 0.5) * 8 * S, (rand() - 0.5) * 8 * S, (rand() - 0.5) * 8 * S]
    w.push(cloudWeather(vol, p, S))
    step += Math.abs(cloudWeather(vol, [p[0] + S / 20, p[1], p[2]], S) - w[i])
  }
  const mean = w.reduce((a, b) => a + b, 0) / w.length
  const sd = Math.sqrt(w.reduce((a, b) => a + (b - mean) ** 2, 0) / w.length)
  assert.ok(Math.abs(mean) < 0.05, `zero mean: ${mean}`)
  assert.ok(sd > 0.15 && sd < 0.4, `strong enough to empty or fill a region: sd ${sd}`)
  assert.ok(Math.min(...w) < -0.3 && Math.max(...w) > 0.3, 'both clear gaps and storm cores exist')
  assert.ok(step / w.length < 0.5 * sd, `smooth: a twentieth of a system moves it ${step / w.length} (sd ${sd})`)
})

test('cover groups into weather systems with clear gaps between them, not uniform dots (common #02)', () => {
  // Mean cover of 30 km boxes across a 300 km region: without weather every box looks alike.
  const boxes = (systemSize: number) => {
    const clouds = new Clouds({ seed: 1, coverage: 0.35, featureSize: 9000, systemSize })
    const means: number[] = []
    for (let bx = 0; bx < 10; bx++)
      for (let bz = 0; bz < 10; bz++) {
        let sum = 0
        for (let i = 0; i < 6; i++)
          for (let j = 0; j < 6; j++) sum += clouds.coverAt(bx * 30_000 + i * 5000, 0, bz * 30_000 + j * 5000)
        means.push(sum / 36)
      }
    clouds.dispose()
    const m = means.reduce((a, b) => a + b, 0) / means.length
    return { means, sd: Math.sqrt(means.reduce((a, b) => a + (b - m) ** 2, 0) / means.length) }
  }
  const flat = boxes(0)
  const weather = boxes(45_000)
  assert.ok(weather.sd > 2 * flat.sd, `systems: box sd ${weather.sd.toFixed(3)} vs ${flat.sd.toFixed(3)}`)
  assert.ok(Math.min(...weather.means) < 0.05, 'a clear gap between systems')
  assert.ok(Math.max(...weather.means) > 0.6, 'an overcast storm core')
})

test('coverAt(x, y, z, time) is the cover the clouds show at that sky time (rain history follows the drift)', () => {
  const light = { sun: [1, 1, 1], moon: [0, 0, 0], ambient: [0.3, 0.4, 0.5], haze: [0.6, 0.7, 0.8], hazeFade: 1 }
  const at = (time: number) => {
    const clouds = new Clouds({ seed: 2, coverage: 0.5, featureSize: 9000, systemSize: 45_000, wind: [6, 1.5] })
    const state = {
      frame: 'local',
      time,
      planetRadius: 120_000,
      cameraToPlanet: [0, 120_050, 0],
      sunDirection: [0, 1, 0]
    }
    clouds.update(
      { ...state, bodyMatrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], latitude: 90, longitude: 0 } as never,
      [0, 50, 0],
      light as never,
      1
    )
    return clouds
  }
  const now = at(8.4e8)
  const later = at(8.4e8 + 3 * 3600)
  let moved = 0
  for (let i = 0; i < 40; i++) {
    const [x, z] = [(i % 8) * 1500 - 6000, Math.floor(i / 8) * 1500 - 3000]
    assert.equal(now.coverAt(x, 0, z, 8.4e8), now.coverAt(x, 0, z))
    assert.equal(now.coverAt(x, 0, z, 8.4e8 + 3 * 3600), later.coverAt(x, 0, z))
    moved += Math.abs(now.coverAt(x, 0, z) - later.coverAt(x, 0, z))
  }
  assert.ok(moved > 1, `three hours of wind move the field (${moved.toFixed(2)})`)
  now.dispose()
  later.dispose()
})
