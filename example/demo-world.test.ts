import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEMO_PACKAGES,
  createExclusionPredicate,
  resolveDepthBufferMode,
  resolveDemoPackages
} from './shared/demo-world-config.ts'

test('resolveDemoPackages enables all packages by default and respects omit', () => {
  const all = resolveDemoPackages()
  for (const pkg of DEMO_PACKAGES) {
    assert.equal(all[pkg], true, `expected ${pkg} enabled by default`)
  }

  const grassDemo = resolveDemoPackages({ omit: ['grass'] })
  assert.equal(grassDemo.grass, false)
  assert.equal(grassDemo.sky, true)
  assert.equal(grassDemo.terrain, true)
  assert.equal(grassDemo.trees, true)
  assert.equal(grassDemo.scatter, true)
  assert.equal(grassDemo.water, true)

  const propsDemo = resolveDemoPackages({ omit: ['props'] })
  assert.equal(propsDemo.props, false)
  assert.equal(propsDemo.vehicles, true)
})

test('resolveDemoPackages handles URL escape hatches and dependency propagation', () => {
  const urlFiltered = resolveDemoPackages({ search: '?nowater&novehicles' })
  assert.equal(urlFiltered.water, false)
  assert.equal(urlFiltered.vehicles, false)
  assert.equal(urlFiltered.sky, true)

  // Omitting scatter automatically disables tree scattering (and vice versa).
  const noScatter = resolveDemoPackages({ omit: ['scatter'] })
  assert.equal(noScatter.scatter, false)
  assert.equal(noScatter.trees, false)

  // Without biomes (and without an external World), world-dependent layers turn off cleanly.
  const noWorld = resolveDemoPackages({ omit: ['biomes'] })
  assert.equal(noWorld.biomes, false)
  assert.equal(noWorld.terrain, false)
  assert.equal(noWorld.water, false)
  assert.equal(noWorld.grass, false)
  assert.equal(noWorld.trees, false)
  assert.equal(noWorld.props, false)
  assert.equal(noWorld.city, false)
  assert.equal(noWorld.sky, true)
  assert.equal(noWorld.vehicles, true)

  // When an external World is provided alongside omit: ['biomes'], world layers remain active.
  const externalWorld = resolveDemoPackages({ omit: ['biomes'], hasExternalWorld: true })
  assert.equal(externalWorld.biomes, false)
  assert.equal(externalWorld.terrain, true)
  assert.equal(externalWorld.water, true)
  assert.equal(externalWorld.grass, true)
})

test('createExclusionPredicate guards focus stage, custom mask, and camera lens', () => {
  const excluded = createExclusionPredicate({
    clearCenter: [100, -50],
    clearRadius: 40,
    cameraPos: [200, 12, 200],
    cameraClearance: 10,
    exclude: (x, z) => x < -500 && z < -500
  })

  // Inside focus stage circle
  assert.equal(excluded(110, -40, false), true)
  // Outside focus stage circle
  assert.equal(excluded(160, -50, false), false)
  // Custom mask hit
  assert.equal(excluded(-600, -600, false), true)
  // Camera lens only blocks tall trees
  assert.equal(excluded(205, 202, false), false)
  assert.equal(excluded(205, 202, true), true)
})

test('resolveDepthBufferMode picks reversed depth on WebGPU, water and bloom included', () => {
  assert.deepEqual(resolveDepthBufferMode({ webgpu: true, hasWater: true, hasBloom: true }), {
    reversedDepthBuffer: true,
    logarithmicDepthBuffer: false
  })
  assert.deepEqual(
    resolveDepthBufferMode({ depthBuffer: 'logarithmic', webgpu: true, hasWater: true, hasBloom: true }),
    { reversedDepthBuffer: false, logarithmicDepthBuffer: true }
  )
  assert.deepEqual(resolveDepthBufferMode({ webgpu: true, hasWater: false, hasBloom: true }), {
    reversedDepthBuffer: true,
    logarithmicDepthBuffer: false
  })
  assert.deepEqual(resolveDepthBufferMode({ webgpu: false, hasWater: true, hasBloom: true }), {
    reversedDepthBuffer: false,
    logarithmicDepthBuffer: false
  })
  assert.deepEqual(resolveDepthBufferMode({ depthBuffer: 'reversed', webgpu: true, hasWater: true, hasBloom: true }), {
    reversedDepthBuffer: true,
    logarithmicDepthBuffer: false
  })
})
