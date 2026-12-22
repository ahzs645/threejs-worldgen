import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, PlaneGeometry, Vector3 } from 'three/webgpu'
import { bakeHeightfield, raycastHeight, slopeAt } from '../src/index.ts'

const surface = (x: number, z: number) => Math.sin(x * 0.1) * 3 + z * 0.2

function terrainMesh() {
  const geo = new PlaneGeometry(100, 100, 100, 100).rotateX(-Math.PI / 2)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) pos.setY(i, surface(pos.getX(i), pos.getZ(i)))
  const mesh = new Mesh(geo)
  mesh.position.set(10, 0, -5) // world transform must be honoured
  return mesh
}

test('baked mesh heights match the surface, NaN outside', () => {
  const h = bakeHeightfield(terrainMesh(), 512)
  for (const [x, z] of [
    [10, -5],
    [40, 20],
    [-30, -40],
    [55, 40]
  ]) {
    assert.ok(Math.abs(h(x, z) - surface(x - 10, z + 5)) < 0.05, `height at ${x},${z}`)
  }
  assert.ok(Number.isNaN(h(200, 0)))
  assert.ok(Math.abs(slopeAt(h, 10, 0) - Math.hypot(0.3, 0.2)) < 0.02)
})

test('ray-march lands on the terrain', () => {
  const h = bakeHeightfield(terrainMesh(), 512)
  const origin = new Vector3(0, 50, 0)
  const dir = new Vector3(0.3, -1, 0.2).normalize()
  const p = raycastHeight(h, origin, dir)!
  assert.ok(p, 'hit')
  assert.ok(Math.abs(p.y - surface(p.x - 10, p.z + 5)) < 0.05)
  assert.equal(raycastHeight(h, origin, new Vector3(0, 1, 0)), null)
})

test('exact grid edges ignore NaN padding, points beyond them still miss', () => {
  const mesh = new Mesh(new PlaneGeometry(2, 2).rotateX(-Math.PI / 2))
  const h = bakeHeightfield(mesh, 3)
  for (const [x, z] of [
    [1, 1],
    [1, 0.5],
    [0.5, 1]
  ])
    assert.ok(Math.abs(h(x, z)) < 1e-6)
  assert.ok(Number.isNaN(h(1.001, 0)))
})

test('vertical picks cost one sample and short final ray intervals still hit', () => {
  let samples = 0
  const ground = () => {
    samples++
    return 0
  }
  const origin = new Vector3(0, 100, 0)
  const down = new Vector3(0, -1, 0)
  assert.deepEqual(raycastHeight(ground, origin, down, 100), new Vector3())
  assert.equal(samples, 1)
  assert.equal(raycastHeight(ground, origin, down, 99), null)
  assert.equal(raycastHeight(ground, origin, down, 100, 0), null)
  assert.ok(raycastHeight(ground, new Vector3(0, 0.1, 0), new Vector3(0.6, -0.8, 0), 0.2, 0.5))
})
