import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DirectionalLight, MeshStandardNodeMaterial } from 'three/webgpu'
import { applyContactAO, configureDirectionalShadow, contactAONode, createContactShadowDecal } from '../src/shadows.ts'

test('configureDirectionalShadow scales bias and normalBias proportionally to frustum texel size', () => {
  const tight = new DirectionalLight()
  const calTight = configureDirectionalShadow(tight, { range: 30, mapSize: 2048, radius: 3 })
  assert.equal(calTight.range, 30)
  assert.equal(calTight.mapSize, 2048)
  assert.equal(tight.shadow.camera.left, -30)
  assert.equal(tight.shadow.camera.right, 30)
  assert.equal(tight.shadow.radius, 3)

  const wide = new DirectionalLight()
  const calWide = configureDirectionalShadow(wide, { range: 140, mapSize: 1024 })
  assert.ok(calWide.texelSize > calTight.texelSize)
  assert.ok(calWide.normalBias > calTight.normalBias)
  assert.ok(calWide.bias < calTight.bias)
})

test('contactAONode and applyContactAO preserve existing aoNode multiplicatively', () => {
  const mat = new MeshStandardNodeMaterial({ color: '#cccccc' })
  applyContactAO(mat, { height: 0.5, strength: 0.4, floor: 0.45 })
  assert.ok(mat.aoNode !== null)
  const firstNode = mat.aoNode
  applyContactAO(mat, { space: 'world', strength: 0.3 })
  assert.notEqual(mat.aoNode, firstNode)
  assert.ok(contactAONode({ baseY: 0.1 }) !== null)
})

test('createContactShadowDecal constructs a flat non-casting shadow decal mesh', () => {
  const decal = createContactShadowDecal({ width: 2.4, depth: 5.0, opacity: 0.5, yOffset: 0.015 })
  assert.equal(decal.name, 'ContactShadowDecal')
  assert.equal(decal.castShadow, false)
  assert.equal(decal.receiveShadow, false)
  assert.ok(Math.abs(decal.position.y - 0.015) < 1e-6)
  assert.equal((decal.material as { transparent: boolean }).transparent, true)
  assert.equal((decal.material as { depthWrite: boolean }).depthWrite, false)
})
