import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Box3, Vector3, type BufferGeometry } from 'three/webgpu'
import {
  floraAssets,
  generateTreeLevels,
  species,
  youngTree,
  type SpeciesName,
  type TreeGeometry
} from '../src/index.ts'

// Forest floor and understory generators (common 125), and edge, waterside and dry flora (common 126): seeded,
// standing on the ground, and within a triangle budget per tier. The full mesh (T0) draws within 40 m × size/15 of
// the camera, the far mesh (T1) to 120 m × size/15. Floor pieces and herbs are scattered in hundreds near the
// camera, so their full mesh stays at a couple of thousand triangles; shrubs are held to what the existing shrubs
// cost (berryBush ≈ 13k), and the waterside willow and alder to a small canopy tree's.
const BUDGET: Record<string, number> = {
  deadfall: 2000,
  stump: 2000,
  fungi: 1000,
  forestHerb: 1000,
  tropicalHerb: 1500,
  treeFern: 2000,
  understoryPalm: 1500,
  bilberry: 8000,
  hazel: 8000,
  rhododendron: 12000,
  bramble: 12000,
  hawthorn: 14000,
  gorse: 12000,
  maquis: 12000,
  bracken: 1000,
  fireweed: 1000,
  sedge: 1000,
  cottonGrass: 1000,
  agave: 1500,
  cushionPlant: 6000,
  willow: 26000,
  alder: 24000
}
const FAR = 3000
const SEEDS = [1, 3, 7, 12]
const triangles = (t: TreeGeometry) =>
  [t.trunk, t.leaves, t.fruit].reduce((n, g) => n + (g ? (g.index?.count ?? 0) / 3 : 0), 0)
const positions = (g: BufferGeometry) => g.getAttribute('position').array as Float32Array

test('floor and understory generators fit their triangle budgets, near and far', () => {
  for (const [name, budget] of Object.entries(BUDGET)) {
    const p = species[name as SpeciesName]
    for (const seed of SEEDS) {
      const [full, far] = generateTreeLevels(p, seed, [1, { maxTriangles: FAR }])
      const n = triangles(full)
      assert.ok(n > 0 && n <= budget, `${name} #${seed}: full mesh ${n} > ${budget} triangles`)
      assert.ok(triangles(far) <= Math.min(FAR, n), `${name} #${seed}: far mesh ${triangles(far)} triangles`)
      // Stands on the ground: nothing sinks deeper than a root or a skirt, and it rises above it.
      assert.ok(full.bounds.min.y > -0.4 && full.bounds.max.y > 0.05, `${name} #${seed}: bounds ${full.bounds.min.y}`)
    }
  }
})

test('floor and understory generators are seeded: the same seed gives the same mesh, another seed another', () => {
  for (const name of Object.keys(BUDGET)) {
    const p = species[name as SpeciesName]
    const a = generateTreeLevels(p, 5, [1])[0]
    const b = generateTreeLevels(p, 5, [1])[0]
    const c = generateTreeLevels(p, 6, [1])[0]
    assert.deepEqual(positions(a.trunk), positions(b.trunk), `${name} repeats`)
    // A succulent rosette (agave) is the same spiral at every seed; its instances vary by scale and turn.
    if (p.kind === 'succulent') continue
    const all = (t: TreeGeometry) => [t.trunk, t.leaves, t.fruit].flatMap((g) => (g ? [...positions(g)] : []))
    assert.notDeepEqual(all(a), all(c), `${name} varies by seed`)
  }
})

test('deadwood decays with age: fresh logs keep stubs and bark, rotten ones sink, grow moss and fungi', () => {
  const fresh = generateTreeLevels({ ...species.deadfall, age: 0 }, 4, [1])[0]
  const rotten = generateTreeLevels({ ...species.deadfall, age: 1 }, 4, [1])[0]
  assert.ok(fresh.bounds.max.y > rotten.bounds.max.y, 'a rotten log lies lower')
  const wood = (t: TreeGeometry) => (t.trunk.index?.count ?? 0) / 3
  assert.ok(wood(fresh) > wood(rotten), 'branch stubs on fresh wood')
  assert.equal(fresh.fruit, null, 'no fungi on fresh wood')
  assert.ok(rotten.fruit, 'bracket fungi on rotten wood')
  // Moss greens the top of rotten wood: its mean colour leans green.
  const green = (g: BufferGeometry) => {
    const c = g.getAttribute('color').array as Float32Array
    let d = 0
    for (let i = 0; i < c.length; i += 3) d += c[i + 1] - c[i]
    return d / (c.length / 3)
  }
  assert.ok(green(rotten.trunk) > green(fresh.trunk), 'moss on rotten wood')
  // Broken pieces and a snapped stump.
  const broken = generateTreeLevels({ ...species.deadfall, stems: 3 }, 4, [1])[0]
  assert.ok(
    Math.abs(broken.bounds.max.x - broken.bounds.min.x - species.deadfall.trunkHeight) < 1,
    'pieces keep the length'
  )
  const cut = generateTreeLevels({ ...species.stump, jitter: 0 }, 4, [1])[0]
  const snapped = generateTreeLevels({ ...species.stump, jitter: 1 }, 4, [1])[0]
  assert.ok(Math.abs(cut.bounds.max.y - species.stump.height) < 0.1, `cut stump ${cut.bounds.max.y}`)
  assert.ok(snapped.bounds.max.y <= species.stump.height * 1.25, `snapped stump ${snapped.bounds.max.y}`)
})

test('saplings: age grows a smaller, lighter tree of the same species', () => {
  for (const name of ['oak', 'beech', 'spruce', 'birch'] as const) {
    const mature = generateTreeLevels(species[name], 3, [1])[0]
    const sapling = generateTreeLevels({ ...species[name], age: 0.15 }, 3, [1])[0]
    const young = youngTree({ ...species[name], age: 0.15 })
    assert.equal(young.age, 1, 'youngTree is applied once')
    assert.deepEqual(youngTree(young), young)
    const h = sapling.bounds.max.y
    assert.ok(h > young.height * 0.8 && h < young.height * 1.3, `${name} sapling ${h.toFixed(2)} m vs ${young.height}`)
    assert.ok(h < mature.bounds.max.y * 0.35, `${name} sapling is small`)
    assert.ok(triangles(sapling) < triangles(mature) / 3, `${name} sapling is light: ${triangles(sapling)}`)
    assert.ok(triangles(sapling) <= 12000, `${name} sapling within the shrub budget`)
    const [, far] = generateTreeLevels({ ...species[name], age: 0.15 }, 3, [1, { maxTriangles: FAR }])
    assert.ok(triangles(far) <= FAR)
  }
  // Other kinds ignore it.
  assert.deepEqual(youngTree({ ...species.fern, age: 0.2 }), { ...species.fern, age: 0.2 })
})

test('every floor and understory generator, and saplings, has a gallery entry that builds it', async () => {
  const defs = floraAssets()
  const ids = defs.map((d) => d.id)
  assert.equal(new Set(ids).size, ids.length, 'unique ids')
  for (const name of [...Object.keys(BUDGET), 'sapling']) assert.ok(ids.includes(`trees/${name}`), `trees/${name}`)
  for (const def of defs) {
    const params = Object.fromEntries(Object.entries(def.params).map(([k, p]) => [k, p.default]))
    const object = await def.create(params, 3)
    let meshes = 0
    object.traverse((o) => {
      if ((o as { isMesh?: boolean }).isMesh) meshes++
    })
    assert.ok(meshes > 0, `${def.id} builds meshes`)
    assert.equal(def.package, 'threejs-trees')
  }
  // A param drives its field: a longer log is longer.
  const log = defs.find((d) => d.id === 'trees/deadfall')!
  const long = await log.create({ length: 12 }, 3)
  long.updateMatrixWorld(true)
  assert.ok(new Box3().setFromObject(long).getSize(new Vector3()).x > 11)
})
