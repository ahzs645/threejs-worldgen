import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World, createSample, isPlausible, type LocalFrame, type PlacementRule } from '../src/index.ts'

function findSpot(world: World, wet: boolean): [number, number] {
  for (let x = -5000; x <= 5000; x += 250) {
    for (let z = -5000; z <= 5000; z += 250) {
      const s = world.frame.sample(x, z)
      const isWet = !Number.isNaN(s.waterLevel) && s.waterLevel > s.elevation
      if (isWet === wet) return [x, z]
    }
  }
  throw new Error(`No ${wet ? 'wet' : 'dry'} spot found in world grid`)
}

function syntheticFrame(
  base: LocalFrame,
  overrides: {
    elevation?: number
    waterLevel?: number
    temperature?: number
    river?: number
    heightAt?: (x: number, z: number) => number
    wetAt?: (x: number, z: number) => boolean
  }
): LocalFrame {
  const f = Object.create(base) as LocalFrame
  const elev = overrides.elevation ?? 20
  f.height = overrides.heightAt ?? (() => elev)
  f.sample = (x, z, out = createSample()) => {
    base.sample(x, z, out)
    out.elevation = overrides.heightAt ? overrides.heightAt(x, z) : elev
    const isWet = overrides.wetAt ? overrides.wetAt(x, z) : false
    out.waterLevel = isWet ? (overrides.waterLevel ?? elev + 5) : (overrides.waterLevel ?? Number.NaN)
    if (overrides.temperature !== undefined) out.temperature = overrides.temperature
    out.river = overrides.river ?? 0
    return out
  }
  return f
}

test('isPlausible checks surface, depth, height, temperature and biome weights directly in biomes', () => {
  const world = new World({ seed: 4 })
  const [dx, dz] = findSpot(world, false)
  const [wx, wz] = findSpot(world, true)

  assert.equal(isPlausible(world, world.frame, dx, dz, { surface: 'ground' }), true)
  assert.equal(isPlausible(world, world.frame, wx, wz, { surface: 'ground' }), false)
  assert.equal(isPlausible(world, world.frame, wx, wz, { surface: 'water' }), true)
  assert.equal(isPlausible(world, world.frame, wx, wz, { surface: 'underwater' }), true)
  assert.equal(isPlausible(world, world.frame, dx, dz, { surface: 'water' }), false)
  assert.equal(isPlausible(world, world.frame, dx, dz, { surface: 'air' }), true)
  assert.equal(isPlausible(world, world.frame, wx, wz, { surface: 'air' }), true)

  const drySample = world.frame.sample(dx, dz)
  const primaryBiome = world.options.biomes[drySample.biomes[0]].id
  assert.equal(isPlausible(world, world.frame, dx, dz, { surface: 'ground', biomes: [primaryBiome] }), true)
  assert.equal(
    isPlausible(world, world.frame, dx, dz, { surface: 'ground', biomes: ['nonexistent-biome'], minBiomeWeight: 0.1 }),
    false
  )
  assert.equal(
    isPlausible(world, world.frame, dx, dz, {
      surface: 'ground',
      temperature: [drySample.temperature - 1, drySample.temperature + 1]
    }),
    true
  )
  assert.equal(
    isPlausible(world, world.frame, dx, dz, {
      surface: 'ground',
      temperature: [drySample.temperature + 10, drySample.temperature + 20]
    }),
    false
  )

  const wetSample = world.frame.sample(wx, wz)
  const depth = wetSample.waterLevel - wetSample.elevation
  assert.equal(isPlausible(world, world.frame, wx, wz, { surface: 'water', depth: [depth - 0.5, depth + 0.5] }), true)
  assert.equal(isPlausible(world, world.frame, wx, wz, { surface: 'water', depth: [depth + 5, depth + 50] }), false)
})

test('isPlausible honours shore, slope, ground vs air height, and nearWater rules', () => {
  const world = new World({ seed: 4 })
  const sea = world.options.seaLevel

  const shoreNear = syntheticFrame(world.frame, { elevation: sea + 2, waterLevel: Number.NaN })
  const shoreHigh = syntheticFrame(world.frame, { elevation: sea + 6, waterLevel: Number.NaN })
  const shoreWet = syntheticFrame(world.frame, { elevation: sea - 1, waterLevel: sea })
  assert.equal(isPlausible(world, shoreNear, 0, 0, { surface: 'shore' }), true)
  assert.equal(isPlausible(world, shoreHigh, 0, 0, { surface: 'shore' }), false)
  assert.equal(isPlausible(world, shoreWet, 0, 0, { surface: 'shore' }), false)

  const sloped = syntheticFrame(world.frame, {
    heightAt: (x) => sea + 20 + x * 0.5,
    wetAt: () => false
  })
  assert.equal(isPlausible(world, sloped, 0, 0, { surface: 'ground', slope: [0.4, 0.6] }, 1), true)
  assert.equal(isPlausible(world, sloped, 0, 0, { surface: 'ground', slope: [0, 0.2] }, 1), false)

  const highRule: PlacementRule = { surface: 'ground', height: [5, 15] }
  const airRule: PlacementRule = { surface: 'air', height: [5, 15] }
  assert.equal(isPlausible(world, sloped, 0, 0, highRule), false)
  assert.equal(isPlausible(world, sloped, 0, 0, airRule), true)

  const dryInland = syntheticFrame(world.frame, { elevation: sea + 10, waterLevel: Number.NaN, river: 0 })
  assert.equal(isPlausible(world, dryInland, 0, 0, { surface: 'ground', nearWater: 10 }), false)

  const besideRiver = syntheticFrame(world.frame, { elevation: sea + 10, waterLevel: Number.NaN, river: 0.2 })
  assert.equal(isPlausible(world, besideRiver, 0, 0, { surface: 'ground', nearWater: 10 }), true)

  const besideSea = syntheticFrame(world.frame, {
    elevation: sea + 1,
    wetAt: (x) => x >= 8
  })
  assert.equal(isPlausible(world, besideSea, 0, 0, { surface: 'ground', nearWater: 10 }), true)
  assert.equal(isPlausible(world, besideSea, 0, 0, { surface: 'ground', nearWater: 5 }), false)
})
