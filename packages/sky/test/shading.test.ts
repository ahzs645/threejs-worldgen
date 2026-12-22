import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { vec3 } from 'three/tsl'
import {
  applyPhysicalGlass,
  backlitSSSNode,
  glassFresnelColorNode,
  specularAARoughnessNode,
  worldMicroReliefNode
} from '../src/shading.ts'

test('specularAARoughnessNode and worldMicroReliefNode build valid TSL nodes', () => {
  const r = specularAARoughnessNode(0.15, 0.5)
  assert.ok(r !== null)
  const relief = worldMicroReliefNode({ macroScale: 0.5, grainScale: 9, fadeStart: 12, fadeEnd: 80 })
  assert.ok(relief.albedoMod !== null)
  assert.ok(relief.roughnessMod !== null)
  assert.ok(relief.bumpHeight !== null)
})

test('applyPhysicalGlass wires Fresnel glazing color and AA roughness cleanly', () => {
  const mat = new MeshStandardNodeMaterial({ color: '#ffffff' })
  applyPhysicalGlass(mat, { interiorColor: '#0a1420', skyReflectColor: '#90b4d8', roughness: 0.05 })
  assert.ok(mat.colorNode !== null)
  assert.ok(mat.roughnessNode !== null)
  assert.equal(mat.metalness, 0.08)
  assert.ok(glassFresnelColorNode({ f0: 0.06 }) !== null)
})

test('backlitSSSNode creates a valid scatter contribution node', () => {
  const sss = backlitSSSNode({ sunDir: vec3(0.4, 0.25, 0.88), strength: 0.8, power: 3.5, tint: '#d4e26c' })
  assert.ok(sss !== null)
})
