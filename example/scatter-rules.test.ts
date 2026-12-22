import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CoverLattice, setLandUseFactory, type World } from 'threejs-biomes'
import { SettlementLandUse, landUseFactory } from 'threejs-city'
import { DEFAULT_PLACEMENT, INSTANCE_STRIDE, buildScatterTile, type ScatterTileJob } from 'threejs-scatter'
import { createGlobeWorld } from './shared/globe-world.ts'
import { VEG_COVER, VEG_RULES, VEG_WORLD } from './scatter/shared/veg-rules.ts'

const sight = {
  camX: 87,
  camZ: 21,
  corridorEndX: 63,
  corridorEndZ: 45,
  tallRadius: 15,
  smallRadius: 5,
  corridorRadius: 9.5
}
const veg = (species: string, share: number) => ({
  rule: 'veg',
  params: { sight, camOverride: false, trees: ['oak', 'beech', 'spruce'], saplings: ['oak', 'spruce'], species, share }
})
const tileJob = (x0: number, z0: number): ScatterTileJob => ({
  x0,
  z0,
  size: 64,
  seed: 3,
  terrain: { rule: 'world' },
  voxel: { voxel: 0, voxelSize: 1 },
  heightCells: 16,
  maxDeviation: 0.05,
  groups: [
    {
      key: 'canopy',
      layers: [
        { ...DEFAULT_PLACEMENT, name: 'oak#0', group: 'canopy', spacing: 6, density: veg('oak', 0.5) },
        { ...DEFAULT_PLACEMENT, name: 'spruce#0', group: 'canopy', spacing: 6, density: veg('spruce', 0.5) }
      ]
    },
    { key: 'fern', layers: [{ ...DEFAULT_PLACEMENT, name: 'fern#0', spacing: 2, density: veg('fern', 0.4) }] },
    {
      key: 'herb',
      layers: [{ ...DEFAULT_PLACEMENT, name: 'forestHerb#0', spacing: 1.6, density: veg('forestHerb', 1) }]
    },
    {
      key: 'sapling',
      layers: [
        { ...DEFAULT_PLACEMENT, name: 'sapling:oak#0', group: 'sapling', spacing: 5, density: veg('sapling:oak', 1) },
        {
          ...DEFAULT_PLACEMENT,
          name: 'sapling:spruce#0',
          group: 'sapling',
          spacing: 5,
          density: veg('sapling:spruce', 1)
        }
      ]
    }
  ]
})

/**
 * Builds each tile as the page does (live World, its cover reader) and as a worker does (cloned share); both agree.
 * Returns the instances placed, and those of the understory herb.
 */
function buildBoth(world: World, tiles: number[][]): [placed: number, herbs: number] {
  const lattice = new CoverLattice({ world })
  const main = new Map<string, unknown>([
    [VEG_WORLD, world],
    [VEG_COVER, (x: number, z: number) => lattice.sample(x, z)]
  ])
  const share = { options: world.options, version: world.version, landUse: world.landUse?.data }
  const worker = new Map<string, unknown>([[VEG_WORLD, structuredClone(share)]])
  let placed = 0
  let herbs = 0
  for (const [x0, z0] of tiles) {
    const a = buildScatterTile(tileJob(x0, z0), VEG_RULES, main)
    assert.deepEqual(buildScatterTile(tileJob(x0, z0), VEG_RULES, worker), a, `tile ${x0},${z0}`)
    placed += a.flat().reduce((n, d) => n + d.length, 0)
    herbs += a[2][0].length
  }
  return [placed, herbs]
}

test('scatter sandbox rules build the same tiles in a worker (world from its options) as on the main thread', () => {
  const [placed, herbs] = buildBoth(createGlobeWorld(), [
    [64, 0],
    [-128, 192],
    [320, -256],
    [0, 512] // under the deciduous forest's closed canopy
  ])
  assert.ok(placed > 0, 'the tiles hold instances')
  assert.ok(herbs > 0, 'the understory grows under the canopy')
})

test('worker tiles clear the land-use corridors the main thread clears', () => {
  setLandUseFactory(landUseFactory) // what the demos' world worker registers
  const tiles = [
    [-896, -640],
    [-960, -704]
  ]
  const [wild] = buildBoth(createGlobeWorld(), tiles)
  const world = createGlobeWorld()
  world.landUse = new SettlementLandUse(world, { population: { seed: 11 } })
  const [settled] = buildBoth(world, tiles)
  assert.ok(settled < wild, `land use clears instances (${settled} of ${wild})`)
})

test('marsh and dry washes shape the sandbox scatter, the same in a worker as on the main thread', () => {
  // Positions (x, z) of one species' instances in a tile.
  const count = (world: World, x0: number, z0: number, species: string) => {
    const job = tileJob(x0, z0)
    job.groups = [
      { key: 'k', layers: [{ ...DEFAULT_PLACEMENT, name: `${species}#0`, spacing: 2, density: veg(species, 1) }] }
    ]
    const [[data]] = buildScatterTile(job, VEG_RULES, new Map<string, unknown>([[VEG_WORLD, world]]))
    const out: { x: number; y: number; z: number }[] = []
    for (let o = 0; o < data.length; o += INSTANCE_STRIDE)
      out.push({ x: data[o + 12], y: data[o + 13], z: data[o + 14] })
    return out
  }
  const wet = createGlobeWorld({ creeks: { enabled: true } })
  const dry = createGlobeWorld()
  // A pond with a marsh shore at about (728, -440), and dry washes in the badlands at about (3264, 2272).
  assert.ok(
    buildBoth(wet, [
      [704, -480],
      [3232, 2240]
    ])[0] > 0
  )
  // Marsh: sedge tussocks, fewer rocks than the same ground without creeks.
  const tussocks = [count(wet, 704, -480, 'sedge').length, count(dry, 704, -480, 'sedge').length]
  const rocks = [count(wet, 704, -480, 'rock').length, count(dry, 704, -480, 'rock').length]
  assert.ok(tussocks[0] > tussocks[1], `tussocks ${tussocks[0]} in marsh vs ${tussocks[1]}`)
  assert.ok(rocks[0] < rocks[1], `rocks ${rocks[0]} in marsh vs ${rocks[1]}`)
  // A dry wash bed keeps its rocks and nothing else.
  let bed = 0
  for (const species of ['rock', 'sagebrush', 'creosote']) {
    const instances = count(wet, 3232, 2240, species)
    for (const d of instances) {
      const s = wet.sample(d.x, d.z)
      if (s.wash <= 0.5) continue
      assert.equal(species, 'rock', `${species} in a dry wash bed`)
      bed++
    }
  }
  assert.ok(bed > 0, `${bed} rocks in dry wash beds`)

  // Lily pads float on the pond's surface (the height rule's water level there), and nowhere on dry ground.
  const pads = count(wet, 704, -480, 'lilyPad')
  assert.ok(pads.length > 0, 'lily pads on the pond')
  for (const d of pads) {
    const s = wet.sample(d.x, d.z)
    assert.ok(s.waterLevel > s.elevation && Math.abs(d.y - s.waterLevel) < 0.05, `pad at ${d.y} on ${s.waterLevel}`)
  }
  assert.equal(count(dry, 704, -480, 'lilyPad').length, 0, 'no pond without creeks')
})

test('on worker tiles waterside plants line the creeks, brambles crowd stand edges and bracken fills clearings', () => {
  const world = createGlobeWorld({ creeks: { enabled: true } })
  const lattice = new CoverLattice({ world })
  const shared = new Map<string, unknown>([
    [VEG_WORLD, world],
    [VEG_COVER, (x: number, z: number) => lattice.sample(x, z)]
  ])
  const instances = (x0: number, z0: number, species: string, spacing: number) => {
    const job = tileJob(x0, z0)
    job.groups = [
      { key: 'k', layers: [{ ...DEFAULT_PLACEMENT, name: `${species}#0`, spacing, density: veg(species, 1) }] }
    ]
    const [[data]] = buildScatterTile(job, VEG_RULES, shared)
    const out: { x: number; z: number }[] = []
    for (let o = 0; o < data.length; o += INSTANCE_STRIDE) out.push({ x: data[o + 12], z: data[o + 14] })
    return out
  }
  // Sedge and willow stand within their creek's riparian strip (or marsh), never away from water.
  let near = 0
  for (const [x0, z0] of [
    [704, -480],
    [640, -448],
    [768, -512]
  ])
    for (const species of ['sedge', 'willow']) {
      for (const d of instances(x0, z0, species, species === 'sedge' ? 1.2 : 8)) {
        const creek = world.creekAt(d.x, d.z)
        const wet = creek.distance < creek.riparian || world.sample(d.x, d.z).marsh > 0
        assert.ok(wet, `${species} at ${d.x}, ${d.z} is by water`)
        near++
      }
    }
  assert.ok(near > 0, 'waterside plants grow')

  // Brambles stand in or by a stand and crowd its edge (a 0.2-cover margin) over its deep shade; bracken keeps to
  // clearings, where half the light or more reaches the ground.
  const edge = instances(1280, 128, 'bramble', 3)
  const deep = instances(0, 512, 'bramble', 3)
  for (const d of [...edge, ...deep]) assert.ok(lattice.sample(d.x, d.z) > 0.02, `bramble at ${d.x}, ${d.z} by a stand`)
  assert.ok(edge.length > 2 * deep.length, `${edge.length} brambles at the edge, ${deep.length} deep in`)
  const bracken = instances(1280, 128, 'bracken', 1.8)
  assert.ok(bracken.length > 0, 'bracken grows in the clearing')
  for (const d of bracken) assert.ok(lattice.sample(d.x, d.z) < 0.5, `bracken at ${d.x}, ${d.z} in the open`)
})
