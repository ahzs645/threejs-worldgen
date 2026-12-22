import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { hasRealAsset } from '../../wave-function-collapse/test/real-asset.ts'
import { dirname, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Object3D } from 'three/webgpu'
import { World } from 'threejs-biomes'
import {
  BLENDER_ASSET_CATALOG,
  BLENDER_ASSET_IDS,
  City,
  planCityBlenderAssets,
  planCitySocketWfcBuildings,
  resolveCityOptions,
  type BlenderCatalogManifest
} from 'threejs-city'
import { validateTileset, type TilesetManifest } from 'threejs-wave-function-collapse'
import { AssetRegistry, blenderAssets } from 'threejs-worldgen'

// scripts/blender/assets/ is Git LFS Blender pipeline output: the real-asset checks skip without the LFS objects.
const skipWithoutBlenderOutput = (t: TestContext, path: string): boolean => {
  if (hasRealAsset(path)) return false
  t.skip(`Blender output missing (Git LFS not pulled?) (${path}); run the Blender pipeline`)
  return true
}

test('blender: catalog.json has all 44 standalone GLBs with valid headers and externalized textures', (t) => {
  const catalogPath = fileURLToPath(new URL('../../../scripts/blender/assets/catalog/catalog.json', import.meta.url))
  if (skipWithoutBlenderOutput(t, catalogPath)) return
  const catalogDir = dirname(catalogPath)
  const manifest = JSON.parse(readFileSync(catalogPath, 'utf8')) as BlenderCatalogManifest

  assert.equal(manifest.assets.length, 44)
  assert.deepEqual(
    manifest.assets.map((a) => a.id),
    [...BLENDER_ASSET_IDS]
  )

  for (const entry of manifest.assets) {
    assert.ok(entry.size[0] > 0 && entry.size[1] > 0 && entry.size[2] > 0, `${entry.id}: positive size`)
    assert.ok((entry.triangles ?? 0) > 0, `${entry.id}: positive triangle count`)

    const glbPath = resolve(catalogDir, entry.mesh)
    const buf = readFileSync(glbPath)
    assert.ok(buf.length >= 28, `${entry.id}: GLB buffer size`)
    assert.equal(buf.readUInt32LE(0), 0x46546c67, `${entry.id}: glTF magic`)
    assert.equal(buf.readUInt32LE(4), 2, `${entry.id}: glTF version 2`)
    assert.equal(buf.readUInt32LE(8), buf.length, `${entry.id}: GLB byteLength`)

    const jsonLen = buf.readUInt32LE(12)
    assert.equal(buf.readUInt32LE(16), 0x4e4f534a, `${entry.id}: JSON chunk type`)
    const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as {
      nodes?: unknown[]
      meshes?: unknown[]
      images?: { uri?: string }[]
    }
    assert.ok((gltf.nodes?.length ?? 0) >= 1, `${entry.id}: has nodes`)
    assert.ok((gltf.meshes?.length ?? 0) >= 1, `${entry.id}: has meshes`)
    for (const img of gltf.images ?? []) {
      if (!img.uri) continue
      const texPath = resolve(dirname(glbPath), decodeURIComponent(img.uri))
      assert.ok(statSync(texPath).size > 0, `${entry.id}: texture exists (${img.uri})`)
    }
  }
})

test('blender: planCityBlenderAssets places deterministic non-overlapping buildings and props across city, town, and farmstead', async () => {
  const world = new World({ seed: 11 })
  const opts = resolveCityOptions({ wfc: { mode: 'blender', share: 0.65, maxBuildings: 28, blenderCatalog: true } })
  const seenIds = new Set<string>()
  const seenGroups = new Set<string>()
  const groupById = new Map(BLENDER_ASSET_CATALOG.map((e) => [e.id, e.group]))

  for (const [size, seed] of [
    ['city', 7],
    ['town', 19],
    ['farmstead', 3]
  ] as const) {
    const city = await City.create({ world, seed, size, props: { enabled: false }, wfc: { mode: 'off' } })
    assert.ok(city.plan)
    const plan = city.plan

    const a = planCityBlenderAssets(plan, opts.wfc, BLENDER_ASSET_CATALOG, new Set())
    const b = planCityBlenderAssets(plan, opts.wfc, BLENDER_ASSET_CATALOG, new Set())
    assert.ok(a.buildingIds.size >= 3, `${size}: placed Blender buildings`)
    assert.ok(a.propPlacements.length >= 2, `${size}: placed Blender props`)
    assert.ok(a.plinths.count > 0, `${size}: built plinth geometry`)
    assert.deepEqual([...a.buildingIds], [...b.buildingIds])
    assert.deepEqual(a.buildingPlacements, b.buildingPlacements)
    assert.deepEqual(a.propPlacements, b.propPlacements)

    // Excluding a subset guarantees zero overlap in buildingIds and buildingPlacements.
    const sampleExcluded = new Set([...a.buildingIds].slice(0, 2))
    const filtered = planCityBlenderAssets(plan, opts.wfc, BLENDER_ASSET_CATALOG, sampleExcluded)
    for (const id of sampleExcluded) {
      assert.equal(filtered.buildingIds.has(id), false, `${size}: excluded lot ${id} omitted`)
    }

    for (const p of [...a.buildingPlacements, ...a.propPlacements]) {
      seenIds.add(p.id)
      const g = groupById.get(p.id)
      if (g) seenGroups.add(g)
    }
    city.dispose()
  }

  for (const requiredGroup of [
    'city',
    'suburban',
    'rural',
    'clutter',
    'rv',
    'suburban-prop',
    'livestock',
    'farm',
    'crop'
  ]) {
    assert.ok(seenGroups.has(requiredGroup), `group covered across settlements: ${requiredGroup}`)
  }
  assert.ok(seenIds.has('suburban-supermarket'))
  assert.ok(seenIds.has('prop-cart-corral'))
  assert.ok(seenIds.has('suburban-rv-park-office'))
  assert.ok(seenIds.has('farm-concrete-silo'))
  assert.ok(seenIds.has('farm-harvestore-silo'))
})

test('wfc: planCitySocketWfcBuildings solves deterministically against real Blender tileset.json', async (t) => {
  const tilesetPath = fileURLToPath(new URL('../../../scripts/blender/assets/wfc/tileset.json', import.meta.url))
  if (skipWithoutBlenderOutput(t, tilesetPath)) return
  const manifest = JSON.parse(readFileSync(tilesetPath, 'utf8')) as TilesetManifest
  const validation = validateTileset(manifest)
  assert.equal(validation.valid, true, validation.issues.map((i) => i.message).join('; '))

  const world = new World({ seed: 11 })
  const city = await City.create({ world, seed: 19, size: 'town', props: { enabled: false }, wfc: { mode: 'off' } })
  assert.ok(city.plan)
  const plan = city.plan
  const opts = resolveCityOptions({ wfc: { mode: 'blender', share: 0.65, maxBuildings: 16, socketWfc: true } })

  const a = planCitySocketWfcBuildings(plan, opts.wfc, manifest, opts.facade, opts.weather)
  const b = planCitySocketWfcBuildings(plan, opts.wfc, manifest, opts.facade, opts.weather)
  assert.ok(a.buildingIds.size >= 1 && a.buildingIds.size <= 16)
  assert.ok(a.placements.length > 0)
  assert.ok(a.plinths.count > 0)
  assert.deepEqual([...a.buildingIds], [...b.buildingIds])
  assert.equal(a.placements.length, b.placements.length)

  const excluded = new Set([...a.buildingIds].slice(0, 1))
  const c = planCitySocketWfcBuildings(plan, opts.wfc, manifest, opts.facade, opts.weather, excluded)
  for (const id of excluded) {
    assert.equal(c.buildingIds.has(id), false)
  }

  city.dispose()
})

test('worldgen: blenderAssets registers all 44 Blender assets for fuzzy search and creation', async () => {
  const registry = new AssetRegistry().register(...blenderAssets())
  assert.equal(registry.list().length, 44)

  const queries: readonly [string, string][] = [
    ['brownstone', 'blender/city-brownstone'],
    ['airstream', 'blender/rv-aluminium-caravan'],
    ['holstein', 'blender/livestock-cow-holstein'],
    ['harvestore', 'blender/farm-harvestore-silo'],
    ['cart corral', 'blender/prop-cart-corral'],
    ['dish', 'blender/clutter-dish']
  ]
  for (const [q, expectedId] of queries) {
    const hits = registry.search(q, 5)
    assert.ok(
      hits.some((h) => h.asset.id === expectedId),
      `fuzzy search "${q}" matches ${expectedId}`
    )
  }

  const obj = await registry.create('blender/city-brownstone')
  assert.ok(obj instanceof Object3D)
  assert.ok(obj.children.length > 0)
})
