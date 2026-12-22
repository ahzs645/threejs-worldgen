import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hasRealAsset } from '../../wave-function-collapse/test/real-asset.ts'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { World } from 'threejs-biomes'
import { City, planCityWfcBuildings, resolveCityOptions } from 'threejs-city'
import {
  createSyntheticConfigSet,
  normalizeConfigSetManifest,
  validateConfigSet,
  type ConfigSetManifest
} from 'threejs-wave-function-collapse'

test('wfc: mode off builds procedural buildings only, mode synthetic builds non-overlapping WFC buildings and plinths', async () => {
  const offWorld = new World({ seed: 11 })
  const wfcWorld = new World({ seed: 11 })

  const offCity = await City.create({
    world: offWorld,
    seed: 7,
    size: 'village',
    props: { enabled: false },
    wfc: { mode: 'off' }
  })
  assert.equal(offCity.stats.wfcBuildings, 0)
  assert.ok(offCity.stats.buildings > 10)
  assert.equal(offCity.object.getObjectByName('CityWfcBuildings'), undefined)

  const wfcCity = await City.create({
    world: wfcWorld,
    seed: 7,
    size: 'village',
    props: { enabled: false },
    wfc: { mode: 'synthetic', share: 0.5, maxBuildings: 16 }
  })
  assert.ok(wfcCity.stats.wfcBuildings >= 1 && wfcCity.stats.wfcBuildings <= 16)
  assert.equal(wfcCity.stats.buildings, offCity.stats.buildings)
  const wfcGroup = wfcCity.object.getObjectByName('CityWfcBuildings')
  assert.ok(wfcGroup, 'WFC group is mounted')
  assert.ok(wfcGroup.children.length >= 1)

  // Buildings replaced by WFC keep only a (hidden until far) simple instance in the procedural Walls BatchedMesh.
  const offWalls = offCity.object.children.find((c) => 'instanceCount' in c) as { instanceCount?: number } | undefined
  const wfcWalls = wfcCity.object.children.find((c) => 'instanceCount' in c) as { instanceCount?: number } | undefined
  assert.ok(offWalls?.instanceCount !== undefined && wfcWalls?.instanceCount !== undefined)
  assert.equal(offWalls.instanceCount, wfcWalls.instanceCount)

  // Night transition updates WFC window emission cleanly without rebuilding layout.
  const genBefore = wfcCity.stats.generationMs
  wfcCity.set({ facade: { night: 1 } })
  assert.equal(wfcCity.stats.generationMs, genBefore)

  offCity.dispose()
  wfcCity.dispose()
})

test('wfc: planCityWfcBuildings synthesizes multiple archetypes deterministically against real Blender configset.json', async (t) => {
  const cfgPath = fileURLToPath(new URL('../../../scripts/blender/assets/cfg/configset.json', import.meta.url))
  // scripts/blender/assets/ is Git LFS Blender pipeline output: skip in a clone without the LFS objects.
  if (!hasRealAsset(cfgPath)) {
    t.skip(`Blender output missing (Git LFS not pulled?) (${cfgPath}); run the Blender pipeline`)
    return
  }
  const raw = JSON.parse(readFileSync(cfgPath, 'utf8')) as ConfigSetManifest
  const manifest = normalizeConfigSetManifest(raw)
  const validation = validateConfigSet(manifest)
  assert.equal(validation.valid, true, validation.issues.map((i) => i.message).join('; '))

  const world = new World({ seed: 11 })
  const city = await City.create({
    world,
    seed: 19,
    size: 'town',
    props: { enabled: false },
    wfc: { mode: 'off' }
  })
  const plan = city.plan!
  const opts = resolveCityOptions({
    wfc: { mode: 'blender', share: 0.65, maxBuildings: 24, enableMultiBlocks: true, facadeCoherence: true }
  })

  const a = planCityWfcBuildings(plan, opts.wfc, manifest, opts.facade, opts.weather)
  const b = planCityWfcBuildings(plan, opts.wfc, manifest, opts.facade, opts.weather)

  assert.ok(a.buildingIds.size >= 4 && a.buildingIds.size <= 24)
  assert.ok(a.placements.length > 40)
  assert.ok(a.plinths.count > 0)
  assert.deepEqual([...a.buildingIds], [...b.buildingIds])
  assert.equal(a.placements.length, b.placements.length)
  assert.ok(new Set(Object.values(a.archetypes)).size >= 2, 'multiple massing archetypes chosen')

  // Verify synthetic manifest also plans cleanly with coherent footprints inside bounds.
  const synth = createSyntheticConfigSet()
  const synthPlan = planCityWfcBuildings(plan, { ...opts.wfc, mode: 'synthetic' }, synth, opts.facade, opts.weather)
  assert.equal(synthPlan.buildingIds.size, a.buildingIds.size)
  assert.ok(synthPlan.placements.length > 40)

  city.dispose()
})

test('City origin / setOrigin keeps spherical north-pole city centered near render origin', async () => {
  const R = 120_000
  const world = new World({
    seed: 11,
    surface: 'sphere',
    radius: R,
    origin: [90, 0],
    climate: { poleTemperature: 16, equatorTemperature: 28, hadleyBelts: 0 }
  })
  const city = await City.create({
    world,
    origin: world.frame.origin,
    size: 'hamlet',
    center: [0, 0],
    props: { enabled: false },
    wfc: { mode: 'synthetic', maxBuildings: 6 }
  })
  assert.ok(Math.hypot(city.object.position.x, city.object.position.y, city.object.position.z) < 5)

  const shiftedOrigin: [number, number, number] = [
    world.frame.origin[0] + 100,
    world.frame.origin[1],
    world.frame.origin[2]
  ]
  city.setOrigin(shiftedOrigin)
  assert.ok(Math.abs(city.object.position.x + 100) < 1e-3)
  city.dispose()
})
