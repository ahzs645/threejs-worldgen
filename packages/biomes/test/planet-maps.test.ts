import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  PLANET_BAKE_VERSION,
  World,
  bakePlanetMaps,
  bakePlanetMapsAsync,
  createPlanetTextures,
  createSample,
  earthLike,
  meanCoverAt,
  WorldWorkers
} from '../src/index.ts'
import { biomesJobs } from '../src/worker-jobs.ts'
import { channelWorker } from './channel-worker.ts'

test('earthLike creates balanced ocean/land ratios, Hadley climate belts, and symmetric polar cold', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const s = createSample()
  let land = 0
  let deep = 0
  const total = 18 * 36
  for (let j = 0; j < 18; j++) {
    const lat = ((j + 0.5) / 18 - 0.5) * Math.PI
    const cl = Math.cos(lat)
    const sl = Math.sin(lat)
    for (let i = 0; i < 36; i++) {
      const lon = (i / 36 - 0.5) * 2 * Math.PI
      world.sampleAt(cl * Math.sin(lon) * 60_000, sl * 60_000, cl * Math.cos(lon) * 60_000, s)
      if (s.elevation > world.options.seaLevel) land++
      if (s.elevation < -200) deep++
    }
  }
  const landFrac = land / total
  assert.ok(landFrac > 0.14 && landFrac < 0.6, `expected balanced land fraction, got ${landFrac}`)
  assert.ok(deep > total * 0.25, `expected deep abyssal basins, got ${deep}/${total}`)

  // Hadley belts: equator should on average be wetter than the ~28 deg subtropical belt.
  let eqMoist = 0
  let subMoist = 0
  for (let i = 0; i < 24; i++) {
    const lon = (i / 24) * Math.PI * 2
    world.sampleAt(Math.sin(lon) * 60_000, 0, Math.cos(lon) * 60_000, s)
    eqMoist += s.moisture
    const la = 0.48
    world.sampleAt(
      Math.cos(la) * Math.sin(lon) * 60_000,
      Math.sin(la) * 60_000,
      Math.cos(la) * Math.cos(lon) * 60_000,
      s
    )
    subMoist += s.moisture
  }
  assert.ok(
    eqMoist / 24 > subMoist / 24,
    `expected equatorial moisture > subtropical (${eqMoist / 24} vs ${subMoist / 24})`
  )

  // Polar symmetry in sea-level temperature range.
  world.sampleAt(0, 60_000, 0, s)
  const northTemp = s.temperature
  world.sampleAt(0, -60_000, 0, s)
  const southTemp = s.temperature
  assert.ok(northTemp < -5 && southTemp < -5, `expected cold poles, got N=${northTemp}, S=${southTemp}`)

  const opts = world.options.hills
  assert.ok((opts.ridgeHeight ?? 0) >= 70 && (opts.ridgeHeight ?? 0) <= 150, 'meso ridge amplitude in 70-150 m')
  assert.ok((opts.ridgeScale ?? 0) >= 450 && (opts.ridgeScale ?? 0) <= 1200, 'meso ridge scale in 450-1200 m')
})

test('bakePlanetMaps is deterministic and encodes ocean specular, land roughness, and polar ice masks', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const a = bakePlanetMaps(world, { width: 64, height: 32 })
  const b = bakePlanetMaps(world, { width: 64, height: 32 })

  const { width, height, albedo, surfaceMask } = a
  assert.equal(width, 64)
  assert.equal(height, 32)
  assert.equal(albedo.length, 64 * 32 * 4)
  assert.equal(surfaceMask.length, 64 * 32 * 4)
  assert.deepEqual(albedo, b.albedo)
  assert.deepEqual(surfaceMask, b.surfaceMask)

  let oceanPixels = 0
  let landPixels = 0
  let polarIcePixels = 0
  const s = createSample()
  for (let j = 0; j < height; j++) {
    const lat = ((j + 0.5) / height - 0.5) * Math.PI
    const cl = Math.cos(lat)
    const sl = Math.sin(lat)
    for (let i = 0; i < width; i++) {
      const lon = ((i + 0.5) / width - 0.5) * 2 * Math.PI
      const offset: number = (j * width + i) * 4
      const waterMask: number = surfaceMask[offset]
      const rough: number = surfaceMask[offset + 1]
      const snowIce: number = surfaceMask[offset + 3]
      world.sampleAt(cl * Math.sin(lon) * 60_000, sl * 60_000, cl * Math.cos(lon) * 60_000, s)
      if (s.elevation < -20 && Math.abs(lat) < 0.7 && waterMask > 200) {
        oceanPixels++
        assert.ok(rough < 80, `open ocean should have low roughness, got ${rough}`)
      }
      if (s.elevation > 40 && Math.abs(lat) < 0.8 && s.river < 0.05) {
        landPixels++
        assert.ok(waterMask < 40, `dry land should have low water mask, got ${waterMask}`)
        assert.ok(rough > 130, `land should have matte roughness, got ${rough}`)
      }
      if (Math.abs(lat) > 1.35 && snowIce > 150) polarIcePixels++
    }
  }
  assert.ok(oceanPixels > 50, `expected equatorial/mid-lat open ocean samples, got ${oceanPixels}`)
  assert.ok(landPixels > 30, `expected mid-lat dry land samples, got ${landPixels}`)
  assert.ok(polarIcePixels > 20, `expected polar snow/ice samples, got ${polarIcePixels}`)

  const tex = createPlanetTextures(a)
  assert.equal(tex.albedoMap.generateMipmaps, true)
  assert.equal(tex.albedoMap.flipY, false)
  assert.equal(tex.surfaceMaskMap.flipY, false)
})

test('bakePlanetMapsAsync matches bakePlanetMaps byte-for-byte with progress updates', async () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const sync = bakePlanetMaps(world, { width: 32, height: 16 })
  const seen: number[] = []
  const asyncRes = await bakePlanetMapsAsync(world, {
    width: 32,
    height: 16,
    budgetMs: 4,
    onProgress: (f) => seen.push(f)
  })
  assert.deepEqual(asyncRes.albedo, sync.albedo)
  assert.deepEqual(asyncRes.surfaceMask, sync.surfaceMask)
  assert.ok(seen.length >= 1)
  assert.equal(seen[seen.length - 1], 1)
})

/** In-process stand-in for `threejs-biomes/worker`: the real job handlers over a `MessageChannel`. */
const fakePlanetWorker = () => channelWorker(biomesJobs) as unknown as Worker

test('bakePlanetMapsAsync with createWorker matches bakePlanetMaps byte-for-byte across row bands', async () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const sync = bakePlanetMaps(world, { width: 48, height: 80 })
  let made = 0
  const seen: number[] = []
  const res = await bakePlanetMapsAsync(world, {
    width: 48,
    height: 80,
    workers: 3,
    createWorker: () => (made++, fakePlanetWorker()),
    onProgress: (f) => seen.push(f)
  })
  assert.equal(made, 3)
  // The bands agree on the canopy cover too (albedo alpha), and there is some to agree on.
  const cover = new Set(Array.from({ length: 48 * 80 }, (_, p) => res.albedo[p * 4 + 3]))
  assert.ok(cover.size > 20, `expected varied cover, got ${cover.size} levels`)
  assert.deepEqual(res.albedo, sync.albedo)
  assert.deepEqual(res.surfaceMask, sync.surfaceMask)
  assert.equal(seen[seen.length - 1], 1)
})

test('bakePlanetMapsAsync on a shared pool matches bakePlanetMaps and leaves the pool running', async () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const sync = bakePlanetMaps(world, { width: 48, height: 80 })
  const pool = new WorldWorkers({ createWorker: () => channelWorker(biomesJobs), count: 2 })
  const res = await bakePlanetMapsAsync(world, { width: 48, height: 80, pool })
  assert.deepEqual(res.albedo, sync.albedo)
  assert.deepEqual(res.surfaceMask, sync.surfaceMask)
  assert.equal(pool.size, 2)
  assert.equal(pool.pending, 0)
  pool.dispose()
})

test('bakePlanetMapsAsync falls back to the main thread when the worker fails', async () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const sync = bakePlanetMaps(world, { width: 32, height: 16 })
  const res = await bakePlanetMapsAsync(world, {
    width: 32,
    height: 16,
    createWorker: () => {
      throw new Error('no workers here')
    }
  })
  assert.deepEqual(res.albedo, sync.albedo)
})

test('PLANET_BAKE_VERSION is bumped whenever the baked bytes change', () => {
  const { albedo, surfaceMask } = bakePlanetMaps(new World(earthLike({ seed: 7, radius: 60_000 })), {
    width: 64,
    height: 32
  })
  const hash = createHash('sha256').update(albedo).update(surfaceMask).digest('hex').slice(0, 16)
  // If this fails because you changed the bake on purpose: bump PLANET_BAKE_VERSION and update both values here.
  assert.deepEqual({ version: PLANET_BAKE_VERSION, hash }, { version: 2, hash: '14c89b1171833954' })
})

test('albedo alpha is the canopy cover over each texel: meanCoverAt at its centre, none at sea', () => {
  const R = 60_000
  const world = new World(earthLike({ seed: 7, radius: R }))
  const width = 96
  const height = 48
  const { albedo, surfaceMask } = bakePlanetMaps(world, { width, height })
  const s = createSample()
  let land = 0
  let same = 0
  let forest = 0
  for (let j = 0; j < height; j++) {
    const lat = ((j + 0.5) / height - 0.5) * Math.PI
    for (let i = 0; i < width; i++) {
      const lon = ((i + 0.5) / width - 0.5) * 2 * Math.PI
      const p = [Math.cos(lat) * Math.sin(lon) * R, Math.sin(lat) * R, Math.cos(lat) * Math.cos(lon) * R] as const
      const a = albedo[(j * width + i) * 4 + 3]
      if (surfaceMask[(j * width + i) * 4] > 250) {
        assert.equal(a, 0, 'no forest at sea')
        continue
      }
      world.sampleAt(
        p[0],
        p[1],
        p[2],
        s,
        Math.min(20, Math.max(2, ((2 * Math.PI) / width) * R * Math.max(0.25, Math.cos(lat)) * 0.25))
      )
      const c = Math.round(meanCoverAt(world, s, p[0], p[1], p[2], (Math.PI / height) * R) * 255)
      // Never more than the field's cover (coasts blend it out, and the bake's rock takes it away).
      assert.ok(a <= c + 1, `texel ${i}, ${j}: alpha ${a} > cover ${c}`)
      land++
      if (Math.abs(a - c) <= 1) same++
      if (a > 160) forest++
    }
  }
  assert.ok(same > 0.7 * land, `${same} of ${land} land texels hold meanCoverAt`)
  assert.ok(forest > 0.05 * land, `expected forests from orbit, got ${forest} of ${land} land texels`)
})
