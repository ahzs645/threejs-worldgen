import assert from 'node:assert/strict'
import test from 'node:test'
import { biomesJobs, World, WorldWorkers, type WorldInput } from 'threejs-biomes'
import { channelWorker } from '../../biomes/test/channel-worker.ts'
import {
  CorridorHash,
  cityJobs,
  DEFAULT_CORRIDOR_DRAW,
  DEFAULT_POPULATION,
  NETWORK_JOB,
  NetworkRegions,
  runNetworkJob,
  type NetworkLink,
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

const world = new World(globe(11))
const population = { seed: 11 }

// The start's region and its ring, and the start's trunk tile and its ring.
function around(n: NetworkRegions) {
  return {
    local: n.grid.disk(n.regionAt(0, 0), 1).sort(),
    trunk: n.grid.disk(n.trunkRegionAt(0, 0), 1).sort()
  }
}

test('NetworkRegions builds the same network in any order, from fresh engines', () => {
  const a = new NetworkRegions(world, population)
  const { local, trunk } = around(a)
  const forward = [...local.map((c) => a.region(c)), ...trunk.map((c) => a.trunk(c))]
  // Fresh world and engine, tiles built in the reverse order (then read back from its cache).
  const b = new NetworkRegions(new World(globe(11)), population)
  for (const c of [...trunk].reverse()) b.trunk(c)
  for (const c of [...local].reverse()) b.region(c)
  assert.deepEqual([...local.map((c) => b.region(c)), ...trunk.map((c) => b.trunk(c))], forward)
  // ...and is not empty: every kind of link shows up around the start.
  const kinds = new Set(forward.flatMap((r) => r.links.map((l) => l.type)))
  assert.deepEqual([...kinds].sort(), ['highway', 'powerline', 'rail', 'road', 'track'])
  // Another seed gives another network.
  const c = new NetworkRegions(world, { seed: 12 })
  assert.notDeepEqual(c.region(local[0]), forward[0])
})

test('a link crossing a region border is built identically from both sides', () => {
  const n = new NetworkRegions(world, population)
  const { local, trunk } = around(n)
  let crossing = 0
  for (const level of ['local', 'trunk'] as const) {
    const build = (e: NetworkRegions, cell: string) => (level === 'local' ? e.region(cell) : e.trunk(cell))
    const regionOf = (x: number, z: number) => (level === 'local' ? n.regionAt(x, z) : n.trunkRegionAt(x, z))
    for (const cell of level === 'local' ? local : trunk) {
      let found = 0
      for (const link of build(n, cell).links) {
        const ends = [link.points[0], link.points[link.points.length - 1]].map(([x, z]) => regionOf(x, z))
        const other = ends.find((e) => e !== cell)
        if (!other || !ends.includes(cell)) continue
        // Built by a fresh engine that never saw this side.
        const there = build(new NetworkRegions(world, population), other).links.find((l) => l.key === link.key)
        assert.deepEqual(there, link, `${link.key} differs between ${cell} and ${other}`)
        crossing++
        if (++found === 2) break // a couple per tile keep this quick
      }
    }
  }
  assert.ok(crossing >= 6, `expected border-crossing links, found ${crossing}`)
})

test('regions built on two pool workers in either order match the main thread', async () => {
  const n = new NetworkRegions(world, population)
  const { local, trunk } = around(n)
  const jobs = [
    ...local.map((region) => ({ level: 'local' as const, region })),
    ...trunk.map((region) => ({ level: 'trunk' as const, region }))
  ].map((j) => ({ ...j, world: 'w', population, draw: DEFAULT_CORRIDOR_DRAW }))
  const expected = jobs.map((j) => runNetworkJob(world, j))
  const results = []
  for (const order of [jobs, [...jobs].reverse()]) {
    const pool = new WorldWorkers({ createWorker: () => channelWorker({ ...biomesJobs, ...cityJobs }), count: 2 })
    pool.share('w', { options: world.options, version: world.version })
    const got = await Promise.all(order.map((j) => pool.run(NETWORK_JOB, j)))
    pool.dispose()
    results.push(order === jobs ? got : got.reverse())
  }
  for (const got of results)
    for (let i = 0; i < jobs.length; i++) {
      const { ribbons, ...rest } = got[i]
      const { ribbons: want, ...wantRest } = expected[i]
      assert.deepEqual(rest, wantRest, `${jobs[i].level}:${jobs[i].region}`)
      assert.deepEqual(ribbons?.position, want?.position)
      assert.deepEqual(ribbons?.index, want?.index)
    }
  // Ribbons and pylons come back for what the regions draw.
  assert.ok(expected.some((r) => (r.ribbons?.index.length ?? 0) > 0))
  assert.ok(expected.some((r) => (r.pylons?.length ?? 0) > 0))
})

test('corridorAt returns the kind, distance and cleared width of the nearest corridor', () => {
  const widths = DEFAULT_POPULATION.network.widths
  assert.deepEqual(widths, { highway: 40, road: 20, track: 6, rail: 25, powerline: 40 })

  // Exact on a known segment, with custom widths.
  const hash = new CorridorHash({ ...widths, road: 33 })
  const link = (type: NetworkType, points: [number, number][]): NetworkLink => ({
    key: type,
    type,
    from: 'a',
    to: 'b',
    points,
    length: 0
  })
  hash.add([
    link('road', [
      [0, 0],
      [100, 0]
    ]),
    link('highway', [
      [0, 300],
      [100, 300]
    ])
  ])
  assert.deepEqual(hash.at(50, 7), { kind: 'road', distance: 7, width: 33 })
  assert.deepEqual(hash.at(50, 290), { kind: 'highway', distance: 10, width: 40 })
  assert.deepEqual(hash.at(50, 150), { kind: null, distance: Infinity, width: 0 })

  // On the real network: points of each link read its own kind, or a corridor alongside whose edge reaches as far.
  const n = new NetworkRegions(world, population)
  const { local, trunk } = around(n)
  const links = [...local.map((c) => n.region(c)), ...trunk.map((c) => n.trunk(c))].flatMap((r) => r.links)
  const seen = new Set<NetworkType>()
  for (const l of links)
    for (let i = 0; i < l.points.length; i += 8) {
      const [x, z] = l.points[i]
      const s = n.corridorAt(x, z) // loads the regions around the point first
      assert.ok(s.kind, `no corridor on ${l.key}`)
      assert.equal(s.width, widths[s.kind])
      assert.ok(s.distance - s.width / 2 <= 1e-6 - widths[l.type] / 2, l.key)
      if (s.kind === l.type) seen.add(l.type)
    }
  assert.deepEqual([...seen].sort(), ['highway', 'powerline', 'rail', 'road', 'track'])
  // Somewhere near the start is open country.
  let open = 0
  for (let x = -6000; x <= 6000; x += 1000) for (let z = -6000; z <= 6000; z += 1000) open += +!n.corridorAt(x, z).kind
  assert.ok(open > 0)
})

test('settlement densities average the spec near the start (±25 %)', () => {
  const want = { city: 1, town: 2, village: 20, hamlet: 150, farmstead: 450 }
  const seeds = [11, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16]
  const sum: Record<string, number> = {}
  for (const seed of seeds) {
    const n = new NetworkRegions(new World(globe(seed)), { seed })
    for (const s of n.settlementsNear(0, 0, 24_000)) sum[s.class] = (sum[s.class] ?? 0) + 1 / seeds.length
  }
  for (const [k, v] of Object.entries(want))
    assert.ok(Math.abs((sum[k] ?? 0) / v - 1) <= 0.25, `${k}: ${sum[k]?.toFixed(2)} vs ${v}`)
})
