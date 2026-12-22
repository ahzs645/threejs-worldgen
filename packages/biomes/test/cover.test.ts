import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BIOMES,
  biomesJobs,
  buildCoverTile,
  canopyLight,
  COVER_CELLS,
  COVER_JOB,
  CoverLattice,
  coverAt,
  coverSpacing,
  createCreekSample,
  createSample,
  meanCoverAt,
  riparianStrip,
  understoryDensity,
  World,
  WorldWorkers,
  type CoverJob,
  type WorldInput
} from '../src/index.ts'
import { channelWorker } from './channel-worker.ts'

/** Points of a `step`-metre grid over a `size`-metre square centred on the origin. */
function* grid(size: number, step: number): Generator<[number, number]> {
  for (let z = -size / 2; z < size / 2; z += step) for (let x = -size / 2; x < size / 2; x += step) yield [x, z]
}

/** Cover at the same points on the default flat world and on one with `cover` options changed. */
function compare(change: WorldInput['cover'], points: Iterable<[number, number]>) {
  const on = new World({ seed: 1 })
  const off = new World({ seed: 1, cover: change })
  const out: { on: ReturnType<World['coverAt']>; off: number; x: number; z: number }[] = []
  for (const [x, z] of points) out.push({ on: on.coverAt(x, z), off: off.coverAt(x, z).cover, x, z })
  return out
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)

test('coverAt is a pure function of the seed: the same on every world, every call', () => {
  const a = new World({ seed: 5 })
  const b = new World({ seed: 5 })
  const c = new World({ seed: 6 })
  let differs = 0
  for (const [x, z] of grid(8000, 731)) {
    const first = { ...a.coverAt(x, z) }
    assert.deepEqual(a.coverAt(x, z), first)
    assert.deepEqual(b.coverAt(x, z), first)
    assert.ok(first.cover >= 0 && first.cover <= 1)
    if (c.coverAt(x, z).cover !== first.cover) differs++
  }
  assert.ok(differs > 10, 'another seed grows another forest')
})

test('cover lattice tiles hold coverAt at their points and share edge points with their neighbours', () => {
  const world = new World({ seed: 3 })
  const n = COVER_CELLS + 1
  for (const level of [0, 1]) {
    const step = coverSpacing(level)
    const here = buildCoverTile(world, level, 2, -1)
    const east = buildCoverTile(world, level, 3, -1)
    const south = buildCoverTile(world, level, 2, 0)
    for (let k = 0; k < n; k++) {
      assert.equal(here[k * n + COVER_CELLS], east[k * n], `level ${level}: east edge, row ${k}`)
      assert.equal(here[COVER_CELLS * n + k], south[k], `level ${level}: south edge, column ${k}`)
    }
    for (const [i, j] of [
      [0, 0],
      [17, 40],
      [64, 64]
    ])
      assert.equal(
        here[j * n + i],
        Math.fround(world.coverAt((2 * COVER_CELLS + i) * step, (-COVER_CELLS + j) * step).cover)
      )
  }
})

test('CoverLattice builds its tiles on the worker pool and reads back coverAt between lattice points', async (t) => {
  const world = new World({ seed: 2 })
  let jobs = 0
  const pool = new WorldWorkers({
    count: 2,
    createWorker: () =>
      channelWorker({
        ...biomesJobs,
        [COVER_JOB]: (req: CoverJob, shared) => {
          jobs++
          return biomesJobs[COVER_JOB](req, shared)
        }
      })
  })
  const lattice = new CoverLattice({ world, pool })
  t.after(() => {
    lattice.dispose()
    pool.dispose()
  })
  const ready = lattice.request(1024, 1024, 600)
  assert.equal(lattice.size, 0, 'nothing is built on the calling thread')
  assert.ok(Number.isNaN(lattice.at(1024, 1024)), 'no cover before its tile arrives')
  // sample() computes on this thread what the tiles will hold, so reads never depend on when a tile arrives.
  const probes: [number, number][] = [
    [1024, 1024],
    [1023.99, 1030],
    [1500, 1024]
  ]
  for (const [x, z] of grid(1000, 113)) probes.push([x + 1024, z + 1024])
  const early = probes.map(([x, z]) => lattice.sample(x, z))
  await ready
  assert.equal(jobs, 4, 'the four 1 km tiles that meet at (1024, 1024), one job each')
  assert.equal(lattice.size, 4)
  assert.deepEqual(
    probes.map(([x, z]) => lattice.at(x, z)),
    early
  )

  const errors: number[] = []
  for (const [x, z] of grid(1000, 37)) {
    const px = x + 1024
    const pz = z + 1024
    errors.push(Math.abs(lattice.at(px, pz) - world.coverAt(px, pz).cover))
    // On lattice points the tile holds exactly what coverAt gives on this thread.
    const lx = Math.round(px / 16) * 16
    const lz = Math.round(pz / 16) * 16
    assert.equal(lattice.at(lx, lz), Math.fround(world.coverAt(lx, lz).cover))
  }
  const sorted = [...errors].sort((a, b) => a - b)
  assert.ok(mean(errors) < 0.03, `mean bilinear error ${mean(errors)}`)
  assert.ok(sorted[Math.floor(sorted.length * 0.95)] < 0.2, 'large errors only on the odd sharp edge')

  // Moving on drops tiles out of range and builds the new ones.
  await lattice.request(5120, 1024, 600)
  assert.ok(Number.isNaN(lattice.at(1024, 1024)))
  assert.equal(jobs, 8)
})

test('every biome averages its cover target over a large sample of dry land', () => {
  const world = new World({ seed: 1 })
  const s = createSample(8)
  const stats = new Map<string, { cover: number[]; target: number[] }>()
  for (const [x, z] of grid(120_000, 400)) {
    world.sample(x, z, s)
    if (s.weights[0] < 0.7 || s.waterLevel > s.elevation || s.river > 0.02) continue
    const c = world.coverAt(x, z)
    if (c.slope > 0.8) continue // cliffs stay bare
    const b = world.options.biomes[s.biomes[0]].id
    const st = stats.get(b) ?? { cover: [], target: [] }
    st.cover.push(c.cover)
    st.target.push(c.target)
    stats.set(b, st)
  }
  const report: string[] = []
  let checked = 0
  for (const [id, st] of stats) {
    if (st.cover.length < 1000 || id === 'alpineMeadow') continue // alpine meadows are above the treeline
    checked++
    const cover = mean(st.cover)
    const target = mean(st.target)
    report.push(`${id} ${cover.toFixed(3)} / ${target.toFixed(3)} (${st.cover.length})`)
    assert.ok(Math.abs(cover - target) < 0.06, `${id}: cover ${cover} vs target ${target}`)
  }
  assert.ok(checked >= 10, report.join(', '))
  const forest = mean(stats.get('deciduousForest')!.cover)
  assert.ok(forest > 0.7 && forest < 0.95, 'deciduous forest is near-continuous, with 5–30% clearings')
  assert.ok(mean(stats.get('grassland')!.cover) < 0.3, 'grassland stays mostly open')
})

test('cover follows the biome targets: no trees where no biome grows them, none with amount 0', () => {
  const bare = new World({ seed: 1, biomes: new World().options.biomes.map((b) => ({ ...b, cover: 0 })) })
  const none = new World({ seed: 1, cover: { amount: 0 } })
  for (const [x, z] of grid(20_000, 977)) {
    assert.equal(bare.coverAt(x, z).cover, 0)
    assert.equal(none.coverAt(x, z).cover, 0)
  }
})

test('wetter ground than the biome climate gets more cover, drier less', () => {
  const world = new World({ seed: 1 })
  const s = createSample(8)
  const wet: { on: number; off: number }[] = []
  const dry: { on: number; off: number }[] = []
  for (const r of compare({ moisture: 0 }, grid(40_000, 211))) {
    world.sample(r.x, r.z, s)
    let climate = 0
    let wetter = 0
    for (let i = 0; i < s.count; i++) {
      const b = world.options.biomes[s.biomes[i]]
      if (b.placement !== 'climate') continue
      climate += s.weights[i]
      wetter += s.weights[i] * (s.moisture - b.moisture)
    }
    if (climate > 0) wetter /= climate
    if (wetter > 0.02) wet.push({ on: r.on.cover, off: r.off })
    if (wetter < -0.02) dry.push({ on: r.on.cover, off: r.off })
  }
  assert.ok(wet.length > 500 && dry.length > 500)
  for (const p of wet) assert.ok(p.on >= p.off - 1e-9)
  for (const p of dry) assert.ok(p.on <= p.off + 1e-9)
  assert.ok(mean(wet.map((p) => p.on - p.off)) > 0.01)
  assert.ok(mean(dry.map((p) => p.on - p.off)) < -0.01)
})

test('shaded pole-facing slopes get more cover, sun-facing slopes less', () => {
  const rows = compare({ aspect: 0 }, grid(30_000, 127))
  const shaded = rows.filter((r) => r.on.aspect > 0.2)
  const sunny = rows.filter((r) => r.on.aspect < -0.2)
  assert.ok(shaded.length > 300 && sunny.length > 300)
  for (const r of shaded) assert.ok(r.on.cover >= r.off - 1e-9)
  for (const r of sunny) assert.ok(r.on.cover <= r.off + 1e-9)
  assert.ok(mean(shaded.map((r) => r.on.cover - r.off)) > 0.005)
  assert.ok(mean(sunny.map((r) => r.on.cover - r.off)) < -0.005)
})

test('steep hillsides in open biomes stay wooded (hangers); cliffs stay bare', () => {
  const rows = compare({ hangers: 0 }, grid(30_000, 127))
  const hangers = rows.filter((r) => r.on.slope > 0.5 && r.on.slope < 0.8 && r.on.target < 0.3 && r.on.target > 0.1)
  assert.ok(hangers.length > 200, `${hangers.length} open, steep points`)
  for (const r of rows) assert.ok(r.on.cover >= r.off - 1e-9)
  assert.ok(mean(hangers.map((r) => r.on.cover - r.off)) > 0.05)
  const flat = rows.filter((r) => r.on.slope < 0.3)
  assert.ok(
    flat.every((r) => r.on.cover === r.off),
    'hangers leave gentle ground alone'
  )
  const cliffs = rows.filter((r) => r.on.slope >= 1)
  assert.ok(cliffs.length > 50)
  for (const r of cliffs) assert.equal(r.on.cover, 0)
})

test('cover fades through a krummholz band below the treeline and stops above it', () => {
  const world = new World({ seed: 1 })
  const noBand = new World({ seed: 1, cover: { krummholz: 0 } })
  let above = 0
  const lost: number[] = []
  for (const [x, z] of grid(120_000, 293)) {
    const c = world.coverAt(x, z)
    const sharp = noBand.coverAt(x, z).cover
    assert.ok(c.cover <= sharp + 1e-9)
    if (c.treeline === 0) {
      above++
      assert.equal(c.cover, 0)
      assert.equal(sharp, 0)
    } else if (c.treeline < 1) lost.push(sharp - c.cover)
  }
  assert.ok(above > 50 && lost.length > 20, `${above} points above the treeline, ${lost.length} in the krummholz band`)
  assert.ok(mean(lost) > 0)
})

test('stands are 0.5 to 200 hectares', () => {
  const world = new World({ seed: 4 })
  const size = 4000
  const ids = new Set<number>()
  for (const [x, z] of grid(size, 20)) ids.add(world.coverAt(x, z).stand)
  const hectares = (size * size) / ids.size / 10_000
  assert.ok(hectares > 0.5 && hectares < 200, `${hectares} ha per stand`)
})

test('understory follows canopy light: shade plants under closed canopy, shrubs and pioneers where light gets in', () => {
  for (let c = 0; c < 1; c += 0.05) assert.ok(canopyLight(c + 0.05) < canopyLight(c), 'more cover, less light')
  assert.equal(canopyLight(0), 1)
  // Open land is grassland's: no understory away from the forest (clearing plants are below).
  for (const niche of ['shade', 'shrub', 'edge'] as const) assert.equal(understoryDensity(0, niche), 0, niche)
  // Closed canopy: a full shade layer, sparse shrubs, almost no pioneers.
  assert.ok(understoryDensity(1, 'shade') > 0.99)
  assert.ok(understoryDensity(1, 'shrub') < 0.2)
  assert.ok(understoryDensity(1, 'edge') < 0.1)
  // Medium cover (stand edges, open woodland): shrubs at their densest.
  assert.ok(understoryDensity(0.5, 'shrub') > 0.95)
  // Edges and clearings (light gets in, forest around): pioneers many times denser than under closed canopy.
  for (const c of [0.15, 0.3]) assert.ok(understoryDensity(c, 'edge') > 10 * understoryDensity(1, 'edge'), `${c}`)
  // Every forest biome names its understory species with a niche.
  for (const b of BIOMES.filter((b) => (b.cover ?? 0) >= 0.6 && b.id !== 'mangrove')) {
    assert.ok(
      b.understory?.some((e) => e.niche === 'shade'),
      `${b.id} has a forest floor`
    )
    assert.ok(
      b.understory?.some((e) => e.niche === 'edge'),
      `${b.id} regenerates at its edges`
    )
  }
})

test('edges and clearings: an edge band of shrubs along stands, clearing plants in the open of forest biomes', () => {
  const edge = (c: number) => understoryDensity(c, 'edge')
  const clearing = (c: number) => understoryDensity(c, 'clearing')
  // The edge band peaks where stands thin out (cover ~0.2), well above both the open and the closed canopy.
  const peak = [0.15, 0.2, 0.25].map(edge)
  assert.ok(Math.min(...peak) > 0.6, `${peak}`)
  assert.ok(Math.max(...peak) > 10 * edge(1) && edge(0) === 0)
  // Clearing plants fill open ground and the fringe, and are gone under half cover and in closed forest.
  assert.equal(clearing(0), 1)
  assert.ok(clearing(0.1) > 0.95 && clearing(0.25) > 0.3, `${clearing(0.25)}`)
  assert.equal(clearing(0.5), 0)
  assert.equal(clearing(1), 0)
  // Only forest biomes (and grassland's woodlots) list clearing plants: their open ground is clearings and corridors.
  for (const b of BIOMES)
    if (b.understory?.some((e) => e.niche === 'clearing'))
      assert.ok((b.cover ?? 0) >= 0.15 && b.placement === 'climate', `${b.id} lists clearing plants`)
})

test('riparian strip: 1 along a creek, 0 at the edge of its strip and away from creeks; waterside plants listed', () => {
  const creek = createCreekSample()
  assert.equal(riparianStrip(creek), 0, 'no creek near')
  creek.riparian = 20
  for (const [d, want] of [
    [0, 1],
    [8, 1],
    [20, 0],
    [30, 0]
  ])
    assert.equal(riparianStrip({ ...creek, distance: d }), want, `${d} m`)
  const mid = riparianStrip({ ...creek, distance: 14 })
  assert.ok(mid > 0 && mid < 1)
  // A real creek: the strip is 1 at its centreline and matches the cover sample's riparian term.
  const world = new World({ seed: 11, creeks: { enabled: true } })
  let found = 0
  for (const [x, z] of grid(4000, 37)) {
    const c = world.creekAt(x, z)
    if (c.distance > 2) continue
    found++
    assert.equal(riparianStrip(c), 1)
    assert.equal(world.coverAt(x, z).riparian, 1)
    if (found > 5) break
  }
  assert.ok(found > 0, 'a creek within 4 km')
  // Every temperate forest and grassland biome lines its creeks; lily pads only float.
  for (const id of ['grassland', 'deciduousForest', 'temperateRainforest', 'taiga', 'wetland']) {
    const b = BIOMES.find((b) => b.id === id)!
    assert.ok(
      b.riparian?.some((e) => e.zone === 'bank'),
      id
    )
  }
  for (const e of BIOMES.flatMap((b) => b.riparian ?? []))
    assert.equal(e.zone === 'water', e.species === 'lilyPad', `${e.species} ${e.zone}`)
})

/** The demo globe (seed 11) with creeks: forest along its creeks, so open banks are what clear them. */
function creekGlobe(): World {
  return new World({
    seed: 11,
    surface: 'sphere',
    radius: 120_000,
    origin: [90, 0],
    climate: { poleTemperature: 16, equatorTemperature: 28, hadleyBelts: 0 },
    seaLevel: -12,
    continents: { landBias: 0.22 },
    creeks: { enabled: true }
  })
}

test('running creeks keep open banks: no canopy within 4 m of the channel, however creek channels are band-limited', () => {
  // Cover samples the ground at 8 m, where creek channels are averaged into shallow troughs that seldom reach the
  // water: the bank must not depend on it.
  const world = creekGlobe()
  let open = 0
  let wooded = 0
  for (let z = 0; z <= 400; z += 16)
    for (let x = -160; x <= 240; x += 16) {
      const c = world.creekAt(x, z)
      if (!(c.running > 0)) continue
      const cover = world.coverAt(x, z)
      const edge = c.distance - c.width / 2
      if (edge < 4) {
        assert.equal(cover.cover, 0, `(${x}, ${z}): ${edge.toFixed(1)} m from a running creek`)
        open++
      } else if (edge < 12 && cover.cover > 0.5) wooded++
    }
  assert.ok(open >= 10, `${open} lattice points by running creeks`)
  assert.ok(wooded >= 5, `${wooded} wooded points just beyond the banks`)
})

test('canopy lattice levels keep running creeks open as well, with no creek routing there', () => {
  // Levels above 0 route no creeks: the running channel the sample marks at cover's 8 m spacing is bare instead, so
  // the canopy layers keep the clearings along creeks that the trees near the camera have.
  const world = creekGlobe()
  const tile = buildCoverTile(world, 1, 0, 0)
  const step = coverSpacing(1)
  const n = COVER_CELLS + 1
  const s = createSample(32)
  let open = 0
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const b = world.frame.basePoint(i * step, j * step)
      if (!(world.sampleAt(b[0], b[1], b[2], s, 16).creek > 0)) continue
      assert.equal(tile[j * n + i], 0, `(${i * step}, ${j * step}) by a running creek`)
      open++
    }
  assert.ok(open >= 20, `${open} level-1 points by running creeks`)
})

// Planet bake (common 128): `meanCoverAt` is the cover a map texel holds. Slope terms, creeks and land use are left
// out of it (sub-texel), so they are off here.
const noSlopeTerms = { aspect: 0, hangers: 0, cliffSlope: 1e9, riparian: 0 }

/** A planet world, and its sample and sphere point under local (x, z) as the planet bake takes them. */
function planetAt(R: number) {
  const world = new World({ seed: 11, surface: 'sphere', radius: R, origin: [20, 30], cover: noSlopeTerms })
  const s = createSample(8)
  const at = (x: number, z: number) => {
    const p = world.frame.basePoint(x, z)
    const k = R / Math.hypot(p[0], p[1], p[2])
    world.sampleAt(p[0] * k, p[1] * k, p[2] * k, s, 16)
    return [p[0] * k, p[1] * k, p[2] * k] as const
  }
  return { world, s, at }
}

test('meanCoverAt over a footprint finer than the stands is coverAt: planet cover is anchored to the sphere', () => {
  const { world, s, at } = planetAt(50_000)
  let forest = 0
  for (const [x, z] of grid(12_000, 397)) {
    const [px, py, pz] = at(x, z)
    const c = coverAt(world, x, z, undefined, 1).cover
    assert.ok(Math.abs(meanCoverAt(world, s, px, py, pz, 1) - c) < 1e-9, `at ${x}, ${z}`)
    if (c > 0.5) forest++
  }
  assert.ok(forest > 50, `expected forest in this corner of seed 11, got ${forest}`)
  // Another frame origin reads the same stands at the same place on the planet.
  const other = new World({ seed: 11, surface: 'sphere', radius: 50_000, origin: [20.02, 30.03], cover: noSlopeTerms })
  const f = other.frame
  let partial = 0
  for (const [x, z] of grid(3000, 173)) {
    const [lx, lz] = f.localOf(world.frame.basePoint(x, z))
    const c = coverAt(world, x, z, undefined, 1).cover
    assert.ok(Math.abs(coverAt(other, lx, lz, undefined, 1).cover - c) < 1e-6, `at ${x}, ${z}`)
    if (c > 0.05 && c < 0.95) partial++
  }
  assert.ok(partial > 5, `expected stand edges here, got ${partial}`)
})

test('meanCoverAt over a map texel follows the mean of coverAt under it', () => {
  const { world, s, at } = planetAt(50_000)
  const F = 400
  const pairs: [number, number][] = []
  for (const [cx, cz] of grid(60_000, 5000)) {
    const [px, py, pz] = at(cx, cz)
    let g = 0
    for (const [x, z] of grid(F, F / 10)) g += coverAt(world, cx + x + F / 20, cz + z + F / 20, undefined, 1).cover
    pairs.push([meanCoverAt(world, s, px, py, pz, F), g / 100])
  }
  const bake = mean(pairs.map((p) => p[0]))
  const ground = mean(pairs.map((p) => p[1]))
  let xy = 0
  let xx = 0
  let yy = 0
  for (const [a, b] of pairs) {
    xy += (a - bake) * (b - ground)
    xx += (a - bake) ** 2
    yy += (b - ground) ** 2
  }
  const corr = xy / Math.sqrt(xx * yy)
  assert.ok(Math.abs(bake - ground) < 0.03, `mean cover ${bake} baked vs ${ground} on the ground`)
  assert.ok(corr > 0.8, `texel cover should follow the ground's, correlation ${corr}`)
})
