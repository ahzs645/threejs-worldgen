import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BIOMES, World, createSample, understoryDensity } from 'threejs-biomes'
import {
  createCanopyDensity,
  createCoverReader,
  createFloraDensity,
  createOpenDensity,
  createRiparianDensity,
  createUnderstoryDensity,
  riparianSpecies,
  saplingOf,
  scatterSpecies,
  understorySpecies
} from './shared/cover-density.ts'
import { OPEN_FLORA } from './scatter/shared/veg-rules.ts'

/** The demo world's trees (no beech), and the scatter sandbox's (with beech). */
const DEMO_TREES = ['oak', 'birch', 'cottonwood', 'spruce', 'pinyon', 'juniper', 'scrubOak']
const SANDBOX_TREES = [...DEMO_TREES, 'beech']

/** A sample standing in `biomes` (indices into the world's biomes) with `weights`. */
function at(biomes: number[], weights: number[]) {
  const s = createSample(8)
  s.count = biomes.length
  biomes.forEach((b, k) => {
    s.biomes[k] = b
    s.weights[k] = weights[k]
  })
  return s
}

test('tree densities add up to the cover wherever a biome here grows the page trees, and are 0 elsewhere', () => {
  const world = new World({ seed: 1 })
  const canopy = createCanopyDensity(world, DEMO_TREES, (x, z) => world.coverAt(x, z).cover)
  const s = createSample(8)
  let wooded = 0
  let bare = 0
  for (let z = -20_000; z < 20_000; z += 1_337)
    for (let x = -20_000; x < 20_000; x += 1_337) {
      world.sample(x, z, s)
      const sum = DEMO_TREES.reduce((a, n) => a + canopy.density(n, x, z, s), 0)
      let grows = false
      for (let k = 0; k < s.count; k++)
        grows ||= world.options.biomes[s.biomes[k]].scatter.some((e) => canopy.trees.has(e.species))
      if (grows) {
        assert.ok(Math.abs(sum - world.coverAt(x, z).cover) < 1e-6, `cover at ${x}, ${z}`)
        if (sum > 0) wooded++
      } else {
        assert.equal(sum, 0)
        bare++
      }
    }
  assert.ok(wooded > 50 && bare > 0, `${wooded} wooded, ${bare} bare`)
})

test("a biome's trees share its cover in its scatter-table proportions, missing species drawn as stand-ins", () => {
  const world = new World({ seed: 1 })
  const biomes = world.options.biomes
  const deciduous = biomes.findIndex((b) => b.scatter.some((e) => e.species === 'beech'))
  const savanna = biomes.findIndex((b) => b.scatter.some((e) => e.species === 'acacia'))
  const p = (sp: string) => biomes[deciduous].scatter.find((e) => e.species === sp)?.probability ?? 0
  const total = p('oak') + p('beech') + p('maple') + p('cottonwood') + p('scrubOak')
  const half = () => 0.5

  // The sandbox builds beech, so maple is drawn as beech; the demo world has none, so both are drawn as oak.
  const sandbox = createCanopyDensity(world, SANDBOX_TREES, half)
  const demo = createCanopyDensity(world, DEMO_TREES, half)
  const s = at([deciduous], [1])
  assert.ok(Math.abs(sandbox.density('oak', 0, 0, s) - (0.5 * p('oak')) / total) < 1e-6)
  assert.ok(Math.abs(sandbox.density('beech', 0, 0, s) - (0.5 * (p('beech') + p('maple'))) / total) < 1e-6)
  assert.ok(Math.abs(demo.density('oak', 0, 0, s) - (0.5 * (p('oak') + p('beech') + p('maple'))) / total) < 1e-6)
  assert.ok(Math.abs(demo.density('cottonwood', 0, 0, s) - (0.5 * p('cottonwood')) / total) < 1e-6)
  assert.equal(demo.density('spruce', 0, 0, s), 0)
  assert.equal(demo.density('beech', 0, 0, s), 0)

  // Half in a savanna, whose acacias and baobabs the page does not build: the forest half's trees take all the cover.
  const edge = at([deciduous, savanna], [0.5, 0.5])
  assert.ok(Math.abs(demo.density('oak', 0, 0, edge) - demo.density('oak', 0, 0, s)) < 1e-6)
  assert.equal(demo.density('oak', 0, 0, at([savanna], [1])), 0)
  assert.ok(!demo.trees.has('acacia') && demo.trees.has('oak'))
})

test("orchard parcels give their biome's share of the cover to its orchard tree", () => {
  const world = new World({ seed: 1 })
  const biomes = world.options.biomes
  const deciduous = biomes.findIndex((b) => b.id === 'deciduousForest')
  const savanna = biomes.findIndex((b) => b.id === 'savanna')
  const trees = [...SANDBOX_TREES, 'apple']
  const half = () => 0.5
  const plain = createCanopyDensity(world, trees, half)
  const orchard = createCanopyDensity(world, trees, half, (x) => x > 0)
  const s = at([deciduous], [1])

  assert.equal(biomes[deciduous].orchard, 'apple')
  assert.ok(orchard.trees.has('apple') && !plain.trees.has('apple'))
  assert.ok(Math.abs(orchard.density('apple', 1, 0, s) - 0.5) < 1e-6)
  assert.equal(orchard.density('oak', 1, 0, s), 0)
  // Outside the parcel the stand is as before, with no apples.
  assert.equal(orchard.density('apple', -1, 0, s), 0)
  assert.equal(orchard.density('oak', -1, 0, s), plain.density('oak', -1, 0, s))
  // A savanna has no orchard: its half of a mixed sample keeps no apples.
  assert.ok(Math.abs(orchard.density('apple', 1, 0, at([deciduous, savanna], [0.5, 0.5])) - 0.5) < 1e-6)
  assert.equal(orchard.density('apple', 1, 0, at([savanna], [1])), 0)
})

test('the cover reader reads the cover lattice, built in place without a worker pool', async () => {
  const world = new World({ seed: 2 })
  const cover = createCoverReader(world)
  await cover.follow(300, -200, 300)
  // Lattice points (16 m apart) hold coverAt exactly; `at` is NaN where no tile is built.
  for (const [x, z] of [
    [304, -208],
    [-112, 48],
    [704, 304]
  ])
    assert.ok(Math.abs(cover.at(x, z) - world.coverAt(x, z).cover) < 1e-6, `${x}, ${z}`)
  cover.dispose()
})

test('understory grows at biome weight x entry probability x canopy light; saplings are young canopy trees', () => {
  const world = new World({ seed: 1 })
  const biomes = world.options.biomes
  const id = (name: string) => biomes.findIndex((b) => b.id === name)
  const [deciduous, taiga, dry, grassland] = ['deciduousForest', 'taiga', 'dryForest', 'grassland'].map(id)
  const entry = (b: number, sp: string) => biomes[b].understory!.find((e) => e.species === sp)!
  const saplings = ['oak', 'beech', 'spruce', 'birch']
  let c = 1
  const u = createUnderstoryDensity(world, saplings, () => c)
  const close = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`)
  const s = at([deciduous], [1])

  // Closed canopy: the full shade layer, a few shrubs and fewer saplings; open land: none of them.
  close(u.density('forestHerb', 0, 0, s), entry(deciduous, 'forestHerb').probability, 'herb, closed')
  close(u.density('hazel', 0, 0, s), entry(deciduous, 'hazel').probability * understoryDensity(1, 'shrub'), 'hazel')
  c = 0.45
  assert.ok(u.density('hazel', 0, 0, s) > 3 * entry(deciduous, 'hazel').probability * understoryDensity(1, 'shrub'))
  c = 0
  const clearing = new Set(
    biomes
      .flatMap((b) => b.understory ?? [])
      .filter((e) => e.niche === 'clearing')
      .map((e) => e.species)
  )
  for (const sp of u.species) if (!clearing.has(sp)) assert.equal(u.density(sp, 0, 0, s), 0, `${sp} on open land`)
  c = 1

  // Saplings: the biome's sapling density split between the page's canopy trees like its canopy (maple as beech).
  const sapling = entry(deciduous, 'sapling').probability * understoryDensity(1, 'edge')
  const total = saplings.reduce((a, t) => a + u.density(saplingOf(t), 0, 0, s), 0)
  close(total, sapling, 'saplings sum')
  const p = (sp: string) => biomes[deciduous].scatter.find((e) => e.species === sp)!.probability
  close(u.density(saplingOf('oak'), 0, 0, s), (sapling * p('oak')) / (p('oak') + p('beech') + p('maple')), 'oak')
  assert.equal(u.density(saplingOf('spruce'), 0, 0, s), 0)
  assert.ok(u.density(saplingOf('spruce'), 0, 0, at([taiga], [1])) > 0)

  // Taiga floor is bilberry; grassland grows no understory but its woodlots' edges; a forest at half weight grows
  // half of it.
  const grasslandUnderstory = new Set(biomes[grassland].understory!.map((e) => e.species))
  for (const sp of grasslandUnderstory) assert.ok(['edge', 'clearing'].includes(entry(grassland, sp).niche), sp)
  close(u.density('bilberry', 0, 0, at([taiga], [1])), entry(taiga, 'bilberry').probability, 'bilberry')
  assert.equal(u.density('bilberry', 0, 0, s), 0)
  for (const sp of u.species)
    if (!grasslandUnderstory.has(sp)) assert.equal(u.density(sp, 0, 0, at([grassland], [1])), 0, `${sp} in grassland`)
  close(
    u.density('forestHerb', 0, 0, at([deciduous, grassland], [0.5, 0.5])),
    u.density('forestHerb', 0, 0, s) / 2,
    'half'
  )

  // A species is placed at its closest table spacing, so a biome that spaces it wider gets fewer per point.
  const deadfall = understorySpecies(biomes).get('deadfall')!
  assert.equal(
    deadfall.spacing,
    Math.min(
      ...biomes
        .flatMap((b) => b.understory ?? [])
        .filter((e) => e.species === 'deadfall')
        .map((e) => e.spacing)
    )
  )
  close(
    u.density('deadfall', 0, 0, at([dry], [1])),
    entry(dry, 'deadfall').probability * (deadfall.spacing / entry(dry, 'deadfall').spacing) ** 2,
    'dry-forest deadfall'
  )
  assert.ok(u.species.has('treeFern') && u.species.has(saplingOf('birch')) && !u.species.has('sapling'))
})

test('edge band and clearings: shrubs crowd stand edges, clearing plants fill the open ground of forest biomes', () => {
  const world = new World({ seed: 1 })
  const biomes = world.options.biomes
  const id = (name: string) => biomes.findIndex((b) => b.id === name)
  const [deciduous, grassland, desert] = ['deciduousForest', 'grassland', 'desert'].map(id)
  let c = 0
  const u = createUnderstoryDensity(world, ['oak'], () => c)
  const d = (sp: string, b: number, cover: number) => {
    c = cover
    return u.density(sp, 0, 0, at([b], [1]))
  }
  // The edge band (bramble, hawthorn, berries, wild apple): densest where stands thin out, none in the open.
  for (const sp of ['bramble', 'hawthorn', 'berryBush', 'apple']) {
    assert.ok(d(sp, deciduous, 0.2) > 10 * d(sp, deciduous, 1), `${sp} at the edge`)
    assert.equal(d(sp, deciduous, 0), 0, `${sp} in the open`)
  }
  // Hedgerows: grassland woodlots get an edge band too.
  assert.ok(d('hawthorn', grassland, 0.2) > 0 && d('hawthorn', grassland, 0) === 0)
  // Clearing plants (bracken, fireweed, tall grass, flowers): full in a forest biome's clearings, none under canopy,
  // none in biomes that do not list them.
  for (const sp of ['bracken', 'fireweed', 'tallGrassTuft', 'flowers']) {
    const e = biomes[deciduous].understory!.find((e) => e.species === sp)!
    const perPoint = e.probability * (understorySpecies(biomes).get(sp)!.spacing / e.spacing) ** 2
    assert.ok(Math.abs(d(sp, deciduous, 0) - perPoint) < 1e-9, `${sp} in a clearing`)
    assert.equal(d(sp, deciduous, 1), 0, `${sp} under the canopy`)
    assert.equal(d(sp, desert, 0), 0, `${sp} in the desert`)
  }
})

test('waterside plants line creeks and crowd marsh; lily pads float on shallow still water only', () => {
  const world = new World({ seed: 11, creeks: { enabled: true } })
  const biomes = world.options.biomes
  const deciduous = biomes.findIndex((b) => b.id === 'deciduousForest')
  const riparian = createRiparianDensity(world)
  const p = (sp: string) => biomes[deciduous].riparian!.find((e) => e.species === sp)!.probability
  const s = at([deciduous], [1])
  // A running creek's centreline: willow, alder and sedge at their table probability; none 200 m from any creek.
  let found = false
  for (let z = -3000; z < 3000 && !found; z += 23)
    for (let x = -3000; x < 3000 && !found; x += 23) {
      const creek = world.creekAt(x, z)
      if (creek.distance > 1 || creek.running < 1) continue
      found = true
      for (const sp of ['willow', 'alder', 'sedge'])
        assert.ok(Math.abs(riparian.density(sp, x, z, s) - p(sp)) < 1e-9, `${sp} at the creek`)
    }
  assert.ok(found, 'a running creek')
  let away = 0
  for (let z = -3000; z < 3000 && away < 20; z += 97)
    for (let x = -3000; x < 3000 && away < 20; x += 97)
      if (world.creekAt(x, z).distance === Infinity) {
        away++
        assert.equal(riparian.density('willow', x, z, s), 0, `willow at ${x}, ${z}`)
      }
  // Marsh is as good as a creek bank; deeper marsh more.
  const marsh = at([deciduous], [1])
  marsh.marsh = 0.5
  assert.ok(Math.abs(riparian.density('sedge', 1e6, 1e6, marsh) - 0.5 * p('sedge')) < 1e-9)
  // Lily pads: on a pond up to 2 m deep, not on dry land, deep water, rivers or the sea.
  assert.ok(riparian.floats.has('lilyPad') && !riparian.floats.has('sedge'))
  const water = (elevation: number, level: number, river = 0) => {
    const w = at([deciduous], [1])
    w.elevation = elevation
    w.waterLevel = level
    w.river = river
    return riparian.density('lilyPad', 0, 0, w)
  }
  assert.ok(Math.abs(water(9.2, 10) - p('lilyPad')) < 1e-9, 'shallow pond')
  assert.equal(water(10.5, Number.NaN), 0, 'dry land')
  assert.equal(water(6, 10), 0, 'deep water')
  assert.equal(water(9.2, 10, 0.5), 0, 'river')
  assert.equal(createRiparianDensity(world, () => 10).density('lilyPad', 0, 0, at([deciduous], [1])), 0)
  const sea = at([deciduous], [1])
  sea.elevation = 9.2
  sea.waterLevel = 10
  assert.equal(createRiparianDensity(world, () => 10).density('lilyPad', 0, 0, sea), 0, 'the sea')
})

test('open-ground and dry flora follow their biomes and give way under the canopy; marsh favours waterside plants', () => {
  const world = new World({ seed: 1 })
  const biomes = world.options.biomes
  const id = (name: string) => biomes.findIndex((b) => b.id === name)
  const [desert, mesa, alpine, tundra, mediterranean, deciduous] = [
    'desert',
    'badlands',
    'alpineMeadow',
    'tundra',
    'mediterranean',
    'deciduousForest'
  ].map(id)
  let c = 0
  const open = createOpenDensity(world, OPEN_FLORA, () => c)
  const d = (sp: string, b: number) => open.density(sp, 0, 0, at([b], [1]))
  // Dry and high plants sit in arid biomes and above the treeline, not in the forest.
  for (const [sp, b] of [
    ['agave', desert],
    ['agave', mesa],
    ['succulent', mesa],
    ['maquis', mediterranean],
    ['cushionPlant', alpine],
    ['cushionPlant', tundra],
    ['cottonGrass', tundra],
    ['flowers', alpine]
  ] as const)
    assert.ok(d(sp, b) > 0, `${sp} in ${biomes[b].id}`)
  for (const sp of ['agave', 'maquis', 'cushionPlant']) assert.equal(d(sp, deciduous), 0, `${sp} in the forest`)
  const sunny = d('agave', mesa)
  c = 1
  assert.ok(Math.abs(d('agave', mesa) - 0.1 * sunny) < 1e-9, 'a tenth under closed canopy')

  // The combined density: marsh drowns dry-ground flora and raises waterside plants.
  const flora = createFloraDensity(world, ['oak'], OPEN_FLORA, () => 0)
  const dry = at([deciduous], [1])
  const wet = at([deciduous], [1])
  wet.marsh = 1
  assert.ok(flora.density('bracken', 1e6, 1e6, dry) > 0)
  assert.equal(flora.density('bracken', 1e6, 1e6, wet), 0)
  assert.ok(flora.density('sedge', 1e6, 1e6, wet) > flora.density('sedge', 1e6, 1e6, dry))
})

test('every generator of the spec flora list is in a biome table and placed by the scatter pages', () => {
  const FLORA = [
    // Forest floor and understory (common 125), with saplings.
    ...['deadfall', 'stump', 'fungi', 'forestHerb', 'hazel', 'rhododendron', 'bilberry', 'treeFern', 'tropicalHerb'],
    ...['understoryPalm', 'sapling'],
    // Edge and hedgerow, clearings and corridors, riparian, dry and high (common 126).
    ...['bramble', 'hawthorn', 'bracken', 'fireweed', 'gorse', 'willow', 'alder', 'sedge', 'maquis', 'agave'],
    ...['cushionPlant', 'cottonGrass'],
    // The seven species no biome placed before (common 70).
    ...['apple', 'berryBush', 'flowers', 'tallGrassTuft', 'succulent', 'bamboo', 'lilyPad']
  ]
  const placed = new Set([
    ...understorySpecies(BIOMES).keys(),
    ...riparianSpecies(BIOMES).keys(),
    ...scatterSpecies(BIOMES, OPEN_FLORA).keys()
  ])
  for (const sp of FLORA) assert.ok(placed.has(sp), `${sp} is placed`)
})
