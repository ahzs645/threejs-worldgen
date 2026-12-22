import assert from 'node:assert/strict'
import test from 'node:test'
import {
  biomesJobs,
  CreekEnd,
  creekSegments,
  creekTile,
  CreekTiles,
  createSample,
  farmlandAt,
  SEGMENT_STRIDE,
  World,
  WorldWorkers,
  type CreekTile,
  type WorldInput
} from '../src/index.ts'
import { channelWorker } from './channel-worker.ts'

const INPUT: WorldInput = { seed: 11, creeks: { enabled: true } }
const DC = [1, 1, 0, -1, -1, -1, 0, 1]
const DR = [0, 1, 1, 1, 0, -1, -1, -1]

/** Lattice cell (gx, gz) of point `q` of `tile`, and of the next lattice point down its creek. */
function cells(world: World, tile: CreekTile, q: number) {
  const N = Math.round(world.options.creeks.tileSize / world.options.creeks.cellSize)
  const gx = tile.x * N + (tile.cell[q] % N)
  const gz = tile.z * N + Math.floor(tile.cell[q] / N)
  return { N, gx, gz, rx: gx + DC[tile.dir[q]], rz: gz + DR[tile.dir[q]] }
}

/** Every segment of tiles x0…x1 × z0…z1, as arrays of {@link SEGMENT_STRIDE} numbers. */
function segments(world: World, x0: number, x1: number, z0: number, z1: number) {
  const out: Float64Array[] = []
  for (let z = z0; z <= z1; z++)
    for (let x = x0; x <= x1; x++) {
      const s = creekSegments(world, x, z)
      for (let o = 0; o < s.length; o += SEGMENT_STRIDE) out.push(s.subarray(o, o + SEGMENT_STRIDE))
    }
  return out
}

test('creek tiles are the same whichever is built first, and creeks run on across tile edges without seams', () => {
  const a = new World(INPUT)
  const b = new World(INPUT)
  const keys: [number, number][] = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ]
  const first = keys.map(([x, z]) => creekTile(a, x, z))
  const last = [...keys].reverse().map(([x, z]) => creekTile(b, x, z))
  assert.deepEqual(first, last.reverse())
  for (const t of first) assert.ok(t.count > 20, `${t.count} creek points`)

  // Walk across the shared edge (x = 1024 m) along every creek segment that crosses it.
  const edge = 1024
  let crossings = 0
  for (const s of segments(a, 0, 1, 0, 1)) {
    const [ax, az] = [s[0], s[1]]
    const [bx, bz] = [s[8], s[9]]
    // Lattice-straight creeks put points right on the edge (owned by the tile past it).
    if (Math.floor(ax / edge) === Math.floor(bx / edge)) continue
    crossings++
    const z = az + ((bz - az) * (edge - ax)) / (bx - ax)
    const dz = ((bz - az) / (bx - ax)) * 0.01
    const before = a.creekAt(edge - 0.01, z - dz)
    const after = b.creekAt(edge + 0.01, z + dz)
    assert.ok(before.distance < 0.05 && after.distance < 0.05, `on the creek at z ${z}`)
    assert.ok(Math.abs(before.surface - after.surface) < 0.01, `surface ${before.surface} | ${after.surface}`)
    assert.ok(Math.abs(before.width - after.width) < 0.01, `width ${before.width} | ${after.width}`)
    assert.ok(Math.abs(before.depth - after.depth) < 0.01, `depth ${before.depth} | ${after.depth}`)
    // Both worlds (built in opposite orders) answer the same on either side.
    assert.deepEqual(b.creekAt(edge - 0.01, z - dz), before)
    assert.deepEqual(a.creekAt(edge + 0.01, z + dz), after)
  }
  assert.ok(crossings >= 2, `${crossings} creeks cross the tile edge`)
})

test('creek tiles built on the worker pool match tiles built on this thread', async (t) => {
  const pool = new WorldWorkers({ createWorker: () => channelWorker(biomesJobs), count: 2 })
  t.after(() => pool.dispose())
  const world = new World(INPUT)
  const tiles = new CreekTiles({ world, pool })
  t.after(() => tiles.dispose())
  await tiles.request(1024, 512, 600) // tiles (0, 0) and (1, 0), on separate workers
  const here = new World(INPUT)
  for (const [x, z] of [
    [0, 0],
    [1, 0]
  ]) {
    const built = creekTile(world, x, z) // from the pool: already in the cache
    assert.deepEqual(built, creekTile(here, x, z))
  }
  for (const [x, z] of [
    [1000, 300],
    [1030, 700],
    [200, 200]
  ])
    assert.deepEqual(world.creekAt(x, z), here.creekAt(x, z))
})

test('creekAt gives distance, width, depth, bed, surface, catchment and flow of the nearest creek', () => {
  const world = new World(INPUT)
  const o = world.options.creeks
  const tile = creekTile(world, 0, 0)
  let checked = 0
  for (const s of segments(world, 0, 0, 0, 0)) {
    const dx = s[8] - s[0]
    const dz = s[9] - s[1]
    const len = Math.hypot(dx, dz)
    if (len < 8) continue
    // 0.3 m off the middle of the segment, to its left.
    const x = s[0] + dx / 2 - (dz / len) * 0.3
    const z = s[1] + dz / 2 + (dx / len) * 0.3
    const c = world.creekAt(x, z)
    if (Math.abs(c.distance - 0.3) > 1e-6) continue // another creek's segment is nearer (a confluence)
    checked++
    assert.ok(c.width >= o.minWidth - 1e-6 && c.width <= o.maxWidth + 1e-6, `width ${c.width}`)
    assert.ok(c.depth >= o.minDepth - 1e-6, `depth ${c.depth}`)
    assert.ok(Math.abs(c.bed - (c.surface - o.fill * c.depth)) < 1e-9)
    assert.ok(c.area >= o.sourceArea * 0.999 && c.area <= o.maxArea * 1.001, `area ${c.area}`)
    assert.ok(Math.abs(Math.hypot(c.flowX, c.flowZ) - 1) < 1e-9)
    assert.ok((c.flowX * dx + c.flowZ * dz) / len > 0.999, 'flow points downstream')
    assert.ok(c.slope >= 0)
    assert.ok(c.riparian >= o.riparian[0] / 2 - 1e-6 && c.riparian <= o.riparian[1] / 2 + 1e-6)
    assert.ok(c.surface <= Math.max(s[4], s[12]) + 1e-9 && c.surface >= Math.min(s[4], s[12]) - 1e-9)
  }
  assert.ok(checked > tile.count / 2, `${checked} of ${tile.count} segments checked`)

  // Far from every creek there is none; with creeks off there never is.
  let far = 0
  for (let z = 8; z < 1024; z += 64)
    for (let x = 8; x < 1024; x += 64) if (world.creekAt(x, z).distance === Infinity) far++
  assert.ok(far > 50, `${far} points away from creeks`)
  const off = new World({ seed: 11 })
  assert.equal(off.creekAt(tile.px[0], tile.pz[0]).distance, Infinity)
})

test('creek water never rises downstream and ends at or above the river or sea it runs into', () => {
  const world = new World(INPUT)
  const o = world.options.creeks
  const s = createSample(8)
  let links = 0
  let crossTile = 0
  let joinsRiver = 0
  let joinsSea = 0
  for (let tz = -1; tz <= 1; tz++)
    for (let tx = -1; tx <= 1; tx++) {
      const tile = creekTile(world, tx, tz)
      for (let q = 0; q < tile.count; q++) {
        const { N, rx, rz } = cells(world, tile, q)
        if (tile.end[q] === CreekEnd.Water) {
          assert.ok(tile.surface[q] >= tile.joins[q], `surface ${tile.surface[q]} below the water ${tile.joins[q]}`)
          world.sample(rx * o.cellSize, rz * o.cellSize, s)
          assert.ok(!Number.isNaN(s.waterLevel), 'runs into water')
          if (s.river > 0) joinsRiver++
          else joinsSea++
        }
        if (tile.end[q] !== CreekEnd.Continues) continue
        const ox = Math.floor(rx / N)
        const oz = Math.floor(rz / N)
        const owner = creekTile(world, ox, oz)
        const r = owner.index[(rz - oz * N) * N + rx - ox * N]
        if (r < 0) continue
        links++
        if (owner === tile) assert.ok(tile.surface[r] <= tile.surface[q], 'surface rises downstream in a tile')
        else {
          crossTile++
          // ponytail: each tile routes its own 512 m halo, so a creek whose upstream cut lies past the next tile's
          // halo can enter it up to maxBreach higher (~2 % of tile-edge links); `halo` trades build time for fewer.
          assert.ok(owner.surface[r] - tile.surface[q] <= o.maxBreach, 'rise across a tile edge beyond maxBreach')
        }
      }
    }
  assert.ok(links > 300 && crossTile >= 5, `${links} links, ${crossTile} across tile edges`)
  assert.ok(joinsRiver > 0 && joinsSea > 0, `${joinsRiver} creeks join rivers, ${joinsSea} the sea`)

  // What creekAt, carving and drawing read: every segment's water falls from its start to its end.
  for (const seg of segments(world, -1, 1, -1, 1)) assert.ok(seg[12] <= seg[4])
})

test('creeks cut channels into the terrain, hold water in them and are band limited by vertex spacing', () => {
  const world = new World(INPUT)
  const plain = new World({ seed: 11 })
  const tile = creekTile(world, 0, 0)
  const s = createSample(8)
  const p = createSample(8)
  let cut = 0
  let wet = 0
  for (let q = 0; q < tile.count; q++) {
    const [x, z] = [tile.px[q], tile.pz[q]]
    world.sampleAt(x, 0, z, s, 0, 0.1)
    plain.sampleAt(x, 0, z, p, 0, 0.1)
    const c = world.creekAt(x, z)
    if (c.distance > 0.01) continue
    cut += p.elevation - s.elevation
    assert.ok(s.elevation <= c.surface + 1e-9, 'channel floor under the water')
    assert.ok(s.waterLevel >= s.elevation)
    if (s.creek === 1) wet++
    // Vertices 20 m apart cannot draw a 0.6–3 m creek: the terrain is left as it is.
    world.sampleAt(x, 0, z, s, 0, 20)
    plain.sampleAt(x, 0, z, p, 0, 20)
    assert.equal(s.elevation, p.elevation)
    assert.equal(s.creek, 0)
  }
  assert.ok(cut / tile.count > 0.2, `mean cut ${cut / tile.count} m`)
  assert.ok(wet > tile.count * 0.9, `${wet} of ${tile.count} creek points wet`)

  // Away from creeks the terrain is untouched.
  for (const [x, z] of [
    [8, 8],
    [520, 40],
    [1000, 1000]
  ]) {
    if (world.creekAt(x, z).distance !== Infinity) continue
    assert.equal(world.sampleAt(x, 0, z, s, 0, 0.5).elevation, plain.sampleAt(x, 0, z, p, 0, 0.5).elevation)
  }
})

test('band-limited channels: coarse meshes keep the ground plants stand on, with no sawtooth along the vertex grid', () => {
  // A terrain mesh with vertices metres apart (twice that where it geomorphs) cannot draw a 0.6–3 m channel; the cut is
  // averaged across the creek instead. Between vertices too, such a mesh must stay on the full-resolution ground plants
  // are placed on (outside the channel), and close to the smooth surface it samples: no teeth where it crosses a creek.
  const world = new World(INPUT)
  const s = createSample(8)
  const heights = new Map<string, number>()
  const vertex = (i: number, j: number, grid: number, carve: number) => {
    const key = `${grid},${carve},${i},${j}`
    let h = heights.get(key)
    if (h === undefined) heights.set(key, (h = world.sampleAt(i * grid, 0, j * grid, s, 0, carve).elevation))
    return h
  }
  // Triangles split as the terrain's `chunkIndex` splits them, vertices `grid` apart, carved for `carve`.
  const mesh = (x: number, z: number, grid: number, carve: number) => {
    const i = Math.floor(x / grid)
    const j = Math.floor(z / grid)
    const u = x / grid - i
    const v = z / grid - j
    if (u + v <= 1) {
      const a = vertex(i, j, grid, carve)
      return a + u * (vertex(i + 1, j, grid, carve) - a) + v * (vertex(i, j + 1, grid, carve) - a)
    }
    const d = vertex(i + 1, j + 1, grid, carve)
    return d + (1 - u) * (vertex(i, j + 1, grid, carve) - d) + (1 - v) * (vertex(i + 1, j, grid, carve) - d)
  }
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const plants: [x: number, z: number, ground: number][] = []
  const creek: [x: number, z: number][] = []
  while (plants.length < 1500 || creek.length < 1500) {
    const [x, z] = [1024 * random(), 1024 * random()]
    const d = world.creekAt(x, z).distance
    if (d < 8 && creek.length < 1500) creek.push([x, z])
    if (!(d < 15) || plants.length >= 1500) continue
    world.sampleAt(x, 0, z, s, 0, 0)
    if (s.creek > 0.5 || s.wash > 0.5 || s.waterLevel >= s.elevation) continue // plants skip these
    plants.push([x, z, s.elevation])
  }
  const p99 = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(0.99 * v.length)]
  for (const spacing of [2, 4, 6]) {
    const gaps = plants.map(([x, z, y]) => mesh(x, z, spacing, spacing) - y)
    const floating = gaps.filter((g) => g < -0.1).length / gaps.length
    assert.ok(
      floating < 0.01,
      `spacing ${spacing}: ${(100 * floating).toFixed(1)}% of plants over 10 cm above the mesh`
    )
    const gap = p99(gaps.map(Math.abs))
    assert.ok(gap < 0.1, `spacing ${spacing}: 99% of plants within 10 cm of the mesh, not ${gap.toFixed(2)} m`)
    for (const grid of [spacing, 2 * spacing]) {
      const teeth = p99(
        creek.map(([x, z]) => Math.abs(mesh(x, z, grid, spacing) - world.sampleAt(x, 0, z, s, 0, spacing).elevation))
      )
      const most = grid === spacing ? 0.07 : 0.12
      assert.ok(
        teeth < most,
        `spacing ${spacing}, vertices ${grid} m apart: sawtooth ${teeth.toFixed(3)} m by creeks (p99)`
      )
    }
  }
})

test('riparian strips raise cover along creeks; the channel itself is bare', () => {
  const world = new World(INPUT)
  const without = new World({ ...INPUT, cover: { riparian: 0 } })
  const tile = creekTile(world, 0, 0)
  let strip = 0
  let gained = 0
  let raised = 0
  for (let q = 0; q < tile.count; q++) {
    const [x, z] = [tile.px[q], tile.pz[q]]
    assert.equal(world.coverAt(x, z).cover, 0, 'no trees in the channel')
    // 6 m off the creek, across its flow.
    const c = world.coverAt(x - tile.tz[q] * 6, z + tile.tx[q] * 6)
    const w = without.coverAt(x - tile.tz[q] * 6, z + tile.tx[q] * 6)
    if (c.riparian === 0) continue
    strip++
    gained += c.cover - w.cover
    if (c.cover > w.cover) raised++
    assert.ok(c.cover >= w.cover, 'riparian cover only adds')
  }
  assert.ok(strip > tile.count / 2, `${strip} of ${tile.count} bank points in a strip`)
  assert.ok(raised > strip / 4 && gained / strip > 0.05, `${raised} of ${strip} raised, mean +${gained / strip}`)
})

/** Seed 11 with its climate shifted: wetter (ponds, marsh), drier (dry washes). */
const WET: WorldInput = { ...INPUT, climate: { moistureBias: 0.35 } }
const ARID: WorldInput = { ...INPUT, climate: { moistureBias: -0.45 } }

test('arid country has dry washes, semi-arid country runs only its larger creeks', () => {
  for (const [input, label] of [
    [INPUT, 'seed 11'],
    [ARID, 'arid']
  ] as const) {
    const world = new World(input)
    const plain = new World({ ...input, creeks: { enabled: false } })
    const [dry, wet] = world.options.creeks.wash
    const s = createSample(8)
    const p = createSample(8)
    let washes = 0
    let carved = 0
    const semi = { running: [0, 0], dry: [0, 0] }
    for (let tz = -1; tz <= 1; tz++)
      for (let tx = -1; tx <= 1; tx++) {
        const tile = creekTile(world, tx, tz)
        for (let q = 0; q < tile.count; q++) {
          const [x, z] = [tile.px[q], tile.pz[q]]
          const m = plain.sample(x, z, p).moisture
          if (m < dry) assert.equal(tile.running[q], 0, `a creek runs at moisture ${m}`)
          if (m > wet) assert.equal(tile.running[q], 1, `a dry wash at moisture ${m}`)
          if (m > dry && m < wet) {
            const k = tile.running[q] > 0.5 ? semi.running : semi.dry
            k[0]++
            k[1] += tile.area[q]
          }
          if (tile.running[q] > 0) continue
          // A dry wash: carved like a creek, no water in it and no wet ground, its bed marked instead.
          const c = world.creekAt(x, z)
          if (c.distance > 0.01) continue
          washes++
          assert.equal(c.running, 0)
          assert.equal(c.surface, c.bed, 'no water above the bed')
          world.sampleAt(x, 0, z, s, 0, 0.1)
          assert.ok(Number.isNaN(s.waterLevel), 'no water')
          assert.equal(s.creek, 0)
          assert.ok(s.wash > 0.9, `wash ${s.wash}`)
          if (s.elevation < plain.sampleAt(x, 0, z, p, 0, 0.1).elevation - 0.1) carved++
        }
      }
    assert.ok(washes > 20 && carved > washes * 0.8, `${label}: ${carved} of ${washes} dry washes carved`)
    // Between the two moistures, the creeks that run drain more than the dry ones.
    const [nr, ar] = semi.running
    const [nd, ad] = semi.dry
    if (nr > 5 && nd > 5) assert.ok(ar / nr > ad / nd, `${label}: running ${ar / nr} m², dry ${ad / nd} m²`)
  }
  // The arid world is mostly washes.
  const arid = new World(ARID)
  let points = 0
  let running = 0
  for (let tz = -1; tz <= 1; tz++)
    for (let tx = -1; tx <= 1; tx++) {
      const tile = creekTile(arid, tx, tz)
      points += tile.count
      for (let q = 0; q < tile.count; q++) running += tile.running[q] > 0.5 ? 1 : 0
    }
  assert.ok(running < points * 0.1, `${running} of ${points} arid creek points run`)
})

test('wet hollows hold ponds and marsh; arid hollows stay dry', () => {
  const count = (input: WorldInput) => {
    const world = new World(input)
    const s = createSample(8)
    let pondCells = 0
    let marsh = 0
    let water = 0
    let deepest = 0
    for (let tz = -1; tz <= 1; tz++)
      for (let tx = -1; tx <= 1; tx++) {
        const tile = creekTile(world, tx, tz)
        const N = Math.sqrt(tile.marsh.length)
        for (let i = 0; i < N * N; i++) {
          marsh += tile.marsh[i] / 255
          const level = tile.pond[i]
          if (Number.isNaN(level)) continue
          pondCells++
          const x = (tx * N + (i % N)) * 16
          const z = (tz * N + Math.floor(i / N)) * 16
          // The pond's water on its lattice point, its marsh shore, and what wetlandAt and sampleAt say there.
          const w = world.wetlandAt(x, z)
          assert.equal(w.pond, level)
          assert.equal(w.marsh, 1)
          world.sampleAt(x, 0, z, s, 0, 0.5)
          if (s.elevation < level) {
            water++
            deepest = Math.max(deepest, level - s.elevation)
            assert.equal(s.waterLevel, level)
            assert.equal(world.coverAt(x, z).cover, 0, 'no trees in a pond')
          }
        }
      }
    return { pondCells, marsh, water, deepest }
  }
  const wet = count(WET)
  assert.ok(wet.pondCells >= 10 && wet.water >= wet.pondCells * 0.8, `${wet.water} of ${wet.pondCells} pond cells`)
  assert.ok(wet.marsh > 300, `marsh ${wet.marsh} cells`)
  assert.ok(wet.deepest > 0.5, `ponds reach ${wet.deepest.toFixed(2)} m deep`)
  const arid = count(ARID)
  assert.equal(arid.pondCells, 0)
  assert.ok(arid.marsh < wet.marsh / 50, `arid marsh ${arid.marsh} cells`)
})

test('marsh thins cover; ponds and marsh are the same whichever tile is built first, and on the worker pool', async (t) => {
  const keys: [number, number][] = [
    [0, -1],
    [1, -1],
    [0, 0],
    [1, 0]
  ]
  const a = new World(WET)
  const b = new World(WET)
  const first = keys.map(([x, z]) => creekTile(a, x, z))
  const last = [...keys].reverse().map(([x, z]) => creekTile(b, x, z))
  assert.deepEqual(first, last.reverse())
  assert.ok(
    first.some((tile) => tile.pond.some((l) => !Number.isNaN(l))) && first.some((tile) => tile.marsh.some(Boolean))
  )

  const pool = new WorldWorkers({ createWorker: () => channelWorker(biomesJobs), count: 2 })
  t.after(() => pool.dispose())
  const pooled = new World(WET)
  const tiles = new CreekTiles({ world: pooled, pool })
  t.after(() => tiles.dispose())
  await tiles.request(1024, 0, 900)
  for (const [x, z] of keys) assert.deepEqual(creekTile(pooled, x, z), creekTile(a, x, z))

  // Marsh is continuous across tile edges (each lattice point is read from the tile that owns it).
  for (let z = -1020; z < 1020; z += 4) {
    assert.deepEqual(a.wetlandAt(1024 - 1e-6, z), b.wetlandAt(1024 - 1e-6, z))
    assert.ok(Math.abs(a.wetlandAt(1024 - 0.01, z).marsh - a.wetlandAt(1024 + 0.01, z).marsh) < 0.01)
  }

  // Cover: marsh takes most of it (cover.marsh), never adds.
  const open = new World({ ...WET, cover: { marsh: 0 } })
  let marshy = 0
  let thinned = 0
  for (let z = -1024; z < 1024; z += 8)
    for (let x = 0; x < 2048; x += 8) {
      const m = a.wetlandAt(x, z).marsh
      if (m < 0.5) continue
      marshy++
      const c = a.coverAt(x, z).cover
      const o = open.coverAt(x, z).cover
      assert.ok(c <= o + 1e-9, `marsh adds cover at ${x}, ${z}`)
      if (c < o) thinned++
    }
  assert.ok(marshy > 50, `${marshy} marsh points`)
  assert.ok(thinned > 0, `${thinned} of ${marshy} marsh points thinned`)

  // Land use farms everywhere it can, but never a parcel whose centre is marsh.
  const farmed = new World(WET)
  farmed.landUse = {
    data: null,
    at: (_x, _z, out) => ((out.farming = 1), (out.cleared = 0), out),
    request: async () => {}
  }
  let fields = 0
  let marshCentres = 0
  for (let z = -1024; z < 1024; z += 32)
    for (let x = 0; x < 2048; x += 32) {
      const f = farmlandAt(farmed, x, z)
      if (f.kind) fields++
      const [x0, z0, x1, z1] = f.parcel
      if (farmed.wetlandAt((x0 + x1) / 2, (z0 + z1) / 2).marsh <= 0.5) continue
      marshCentres++
      assert.equal(f.kind, null, `farmland on marsh at ${x}, ${z}`)
    }
  assert.ok(fields > 100 && marshCentres > 0, `${fields} farmed points, ${marshCentres} on marsh parcels`)
})

test('creeks hand off to rivers where their water begins, at its level; tributaries stop at the bank they join', () => {
  const world = new World(INPUT)
  const plain = new World({ seed: 11 })
  const o = world.options.creeks
  const p = createSample(8)
  let mouths = 0
  let tributaries = 0
  for (let tz = -1; tz <= 1; tz++)
    for (let tx = -1; tx <= 1; tx++) {
      const tile = creekTile(world, tx, tz)
      const segs = creekSegments(world, tx, tz)
      for (let q = 0; q < tile.count; q++) {
        const s = segs.subarray(q * SEGMENT_STRIDE, (q + 1) * SEGMENT_STRIDE)
        const len = Math.hypot(s[8] - s[0], s[9] - s[1])
        if (tile.end[q] === CreekEnd.Water && len > 1) {
          const { rx, rz } = cells(world, tile, q)
          if (plain.sample(rx * o.cellSize, rz * o.cellSize, p).river < 0.02) continue // runs into the sea
          // Half a metre before the mouth the river's water has not begun; half a metre after it has, at the
          // level the creek's water ends at.
          const [dx, dz] = [(s[8] - s[0]) / len, (s[9] - s[1]) / len]
          const before = plain.sample(s[8] - dx * 0.5, s[9] - dz * 0.5, p).waterLevel
          assert.ok(Number.isNaN(before), `river water ${before} before the mouth`)
          const after = plain.sample(s[8] + dx * 0.5, s[9] + dz * 0.5, p).waterLevel
          assert.ok(Math.abs(after - s[12]) < 0.02, `creek ends at ${s[12]}, river at ${after}`)
          mouths++
        }
        if (tile.side[q] && len > 0) {
          const { N, rx, rz } = cells(world, tile, q)
          const owner = creekTile(world, Math.floor(rx / N), Math.floor(rz / N))
          const r = owner.index[(rz - Math.floor(rz / N) * N) * N + rx - Math.floor(rx / N) * N]
          const gap = Math.hypot(owner.px[r] - s[8], owner.pz[r] - s[9])
          assert.ok(Math.abs(gap - owner.width[r] / 2) < 1e-6, `tributary ends ${gap} m from the creek it joins`)
          tributaries++
        }
      }
    }
  assert.ok(mouths >= 5, `${mouths} creek mouths on rivers`)
  assert.ok(tributaries >= 5, `${tributaries} tributaries`)
})
