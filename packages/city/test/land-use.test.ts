import assert from 'node:assert/strict'
import test from 'node:test'
import {
  biomesJobs,
  buildCoverTile,
  COVER_CELLS,
  CoverLattice,
  coverSpacing,
  createLandUseSample,
  farmlandAt,
  setLandUseFactory,
  World,
  WorldWorkers,
  type FarmlandKind,
  type LandUse,
  type WorldInput
} from 'threejs-biomes'
import { channelWorker } from '../../biomes/test/channel-worker.ts'
import {
  cityJobs,
  DEFAULT_FARMING,
  DEFAULT_POPULATION,
  landUseFactory,
  NetworkRegions,
  SettlementLandUse,
  type NetworkType
} from '../src/index.ts'

// The demo globe of `createDemoWorld`: a 120 km planet seen from its north pole.
const globe = (seed: number): WorldInput => ({
  seed,
  surface: 'sphere',
  radius: 120_000,
  origin: [90, 0],
  climate: { poleTemperature: 16, equatorTemperature: 28, hadleyBelts: 0 },
  seaLevel: -12,
  continents: { landBias: 0.22 }
})
const population = { seed: 11 }

// Two copies of one world: wild (no land use) and with the settlement network's land use.
const wild = new World(globe(11))
const world = new World(globe(11))
world.landUse = new SettlementLandUse(world, { population })
const network = new NetworkRegions(world, population)
setLandUseFactory(landUseFactory)

test('coverAt is 0 inside each corridor that opens the canopy and the wild value outside it', () => {
  const widths = DEFAULT_POPULATION.network.widths
  const links = network.linksNear(0, 0, 3000)
  const seen = new Set<NetworkType>()
  let inside = 0
  let outside = 0
  for (const l of links)
    for (let i = 1; i < l.points.length; i += Math.max(1, Math.floor(l.points.length / 12))) {
      const [ax, az] = l.points[i - 1],
        [bx, bz] = l.points[i]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 1 || Math.hypot(ax, az) > 35_000) continue
      // Off the segment's midpoint, square to it: inside the cleared strip, and just past its edge.
      const mx = (ax + bx) / 2,
        mz = (az + bz) / 2,
        nx = -(bz - az) / len,
        nz = (bx - ax) / len
      const w = widths[l.type]
      for (const d of [0, 0.45 * w, w / 2 + 2]) {
        const x = mx + nx * d,
          z = mz + nz * d
        const c = network.corridorAt(x, z)
        const s = world.coverAt(x, z)
        const open = c.kind !== null && c.kind !== 'track' && c.distance < c.width / 2
        if (open) {
          assert.equal(s.cover, 0, `${l.key} at ${d} m`)
          assert.equal(s.cleared, 1)
          if (c.kind === l.type) seen.add(l.type)
          inside++
        } else if (!s.farmland) {
          // Outside every cleared strip (or on a track, under its closed canopy): the wild cover, exactly.
          assert.equal(s.cleared, 0)
          assert.equal(s.cover, wild.coverAt(x, z).cover, `${l.key} at ${d} m`)
          outside++
        }
      }
    }
  assert.deepEqual([...seen].sort(), ['highway', 'powerline', 'rail', 'road'])
  assert.ok(inside > 50 && outside > 50, `${inside} inside, ${outside} outside`)
})

test('farmland lies inside the farming radius of a settlement, and wild land elsewhere keeps its cover', () => {
  const settlements = network.settlementsNear(0, 0, 16_000)
  const reach = (people: number) =>
    Math.min(
      DEFAULT_FARMING.max,
      Math.max(DEFAULT_FARMING.min, Math.sqrt((DEFAULT_FARMING.perPerson * people) / Math.PI))
    )
  const kinds: Record<string, number> = {}
  let wildPoints = 0
  for (let x = -7000; x <= 7000; x += 97)
    for (let z = -7000; z <= 7000; z += 97) {
      const f = farmlandAt(world, x, z)
      if (!f.kind) {
        if (Math.abs(x) < 2000 && Math.abs(z) < 2000 && !world.coverAt(x, z).cleared) {
          assert.equal(world.coverAt(x, z).cover, wild.coverAt(x, z).cover)
          wildPoints++
        }
        continue
      }
      kinds[f.kind] = (kinds[f.kind] ?? 0) + 1
      // The whole parcel is one kind; its centre is within some settlement's farming radius.
      const cx = (f.parcel[0] + f.parcel[2]) / 2,
        cz = (f.parcel[1] + f.parcel[3]) / 2
      assert.equal(farmlandAt(world, f.parcel[0] + 0.01, f.parcel[1] + 0.01).kind, f.kind)
      const near = settlements.some(
        (s) => Math.hypot(s.position[0] - cx, s.position[1] - cz) < s.radius + reach(s.population)
      )
      assert.ok(near, `farmland at ${cx}, ${cz} outside every farming radius`)
      assert.equal(world.coverAt(x, z).farmland, f.kind)
    }
  const total = Object.values(kinds).reduce((a, b) => a + b, 0)
  assert.ok(total > 500, `farmland points: ${total}`)
  assert.ok(kinds.fields > 0 && kinds.pasture > 0, JSON.stringify(kinds))
  assert.ok(wildPoints > 100)
  // Without land use there is none.
  assert.equal(farmlandAt(wild, 0, 0).kind, null)
})

test('the farmland mix follows the biome', () => {
  // Everywhere farmed as hard as it can be: the mix is the biome's own.
  const everywhere: LandUse = {
    data: null,
    at: (_x, _z, out) => Object.assign(out, { cleared: 0, farming: 1 })
  }
  const w = new World(globe(11))
  w.landUse = everywhere
  const byBiome: Record<string, Record<FarmlandKind, number>> = {}
  for (let x = -60_000; x <= 60_000; x += 1700)
    for (let z = -60_000; z <= 60_000; z += 1700) {
      const kind = farmlandAt(w, x, z).kind
      if (!kind) continue
      const id = w.biomeAt(x, z).id
      byBiome[id] ??= { fields: 0, pasture: 0, orchard: 0 }
      byBiome[id][kind]++
    }
  const share = (id: string, k: FarmlandKind) => {
    const b = byBiome[id]
    return b[k] / (b.fields + b.pasture + b.orchard)
  }
  for (const id of ['grassland', 'savanna', 'mediterranean', 'jungle']) assert.ok(byBiome[id], `no farmland in ${id}`)
  const all = JSON.stringify(byBiome)
  assert.ok(share('grassland', 'fields') > 0.5, `grassland is arable ${all}`)
  assert.ok(share('savanna', 'pasture') > share('grassland', 'pasture') + 0.1, `savanna is rangeland ${all}`)
  assert.ok(share('mediterranean', 'orchard') > share('grassland', 'orchard') + 0.15, `mediterranean groves ${all}`)
  assert.ok(share('jungle', 'orchard') > share('deciduousForest', 'orchard') + 0.15, `jungle plantations ${all}`)
})

test('cover tiles with land use match between pool workers and this thread', async () => {
  const pool = new WorldWorkers({ createWorker: () => channelWorker({ ...biomesJobs, ...cityJobs }), count: 2 })
  const main = new SettlementLandUse(world, { population, pool })
  const w = new World(globe(11))
  w.landUse = main
  const lattice = new CoverLattice({ world: w, pool })
  try {
    // The tile under a road near the start: corridors and (most likely) farmland, through the pool.
    const [rx, rz] = network
      .linksNear(0, 0)
      .filter((l) => l.type === 'road')
      .flatMap((l) => l.points)
      .reduce((a, b) => (Math.hypot(b[0], b[1]) < Math.hypot(a[0], a[1]) ? b : a))
    const step = coverSpacing(0)
    const size = COVER_CELLS * step
    const tx = Math.floor(rx / size),
      tz = Math.floor(rz / size)
    await lattice.request((tx + 0.5) * size, (tz + 0.5) * size, 10)
    const want = buildCoverTile(world, 0, tx, tz)
    let differ = 0
    for (let j = 0; j < COVER_CELLS; j++)
      for (let i = 0; i < COVER_CELLS; i++)
        if (
          lattice.at((tx * COVER_CELLS + i) * step, (tz * COVER_CELLS + j) * step) !== want[j * (COVER_CELLS + 1) + i]
        )
          differ++
    assert.equal(differ, 0)
    let cleared = 0
    for (let j = 0; j < COVER_CELLS; j++)
      for (let i = 0; i < COVER_CELLS; i++)
        cleared += world.coverAt((tx * COVER_CELLS + i) * step, (tz * COVER_CELLS + j) * step).cleared
    assert.ok(cleared > 0)
    // The areas loaded on the pool read the same as areas built here.
    const a = createLandUseSample(),
      b = createLandUseSample()
    for (let x = tx * size; x < (tx + 1) * size; x += 7)
      for (let z = tz * size; z < (tz + 1) * size; z += 11) {
        main.at(x, z, a)
        ;(world.landUse as SettlementLandUse).at(x, z, b)
        assert.deepEqual(a, b)
      }
  } finally {
    lattice.dispose()
    main.dispose()
    pool.dispose()
  }
})
