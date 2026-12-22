import { test } from 'node:test'
import assert from 'node:assert/strict'
import { globePivot } from './shared/globe-pivot.ts'

const R = 120_000
const C: [number, number, number] = [0, -R, 0]
const v = (x: number, y: number, z: number) => ({ x, y, z })
const near = (a: number, b: number, eps = 1e-6 * R) => Math.abs(a - b) < eps

test('close to the ground the target is left alone', () => {
  const target = globePivot(v(10, 0, 0), v(0, 500, 500), C, R)
  assert.deepEqual(target, v(10, 0, 0))
})

test('from orbit, looking at the centre, the pivot is the planet centre', () => {
  const target = globePivot(v(0, 0, 0), v(0, 3 * R, 0), C, R)
  assert.ok(near(target.x, 0) && near(target.y, -R) && near(target.z, 0), JSON.stringify(target))
})

test('the target only moves along the view ray, so the view never jumps', () => {
  const cam = v(0.4 * R, 0.6 * R, 0.3 * R)
  const before = v(0, 0, 0)
  const after = globePivot({ ...before }, cam, C, R)
  const d0 = [before.x - cam.x, before.y - cam.y, before.z - cam.z]
  const d1 = [after.x - cam.x, after.y - cam.y, after.z - cam.z]
  const l0 = Math.hypot(...d0),
    l1 = Math.hypot(...d1)
  const cos = (d0[0] * d1[0] + d0[1] * d1[1] + d0[2] * d1[2]) / (l0 * l1)
  assert.ok(cos > 1 - 1e-9, `direction kept (cos ${cos})`)
  assert.ok(l1 > l0, 'the pivot slid deeper, towards the centre')
})

test('the pivot depth grows steadily as the camera climbs', () => {
  let previous = 0
  for (let h = 0.25 * R; h <= 2 * R; h += 0.05 * R) {
    const cam = v(0, h, 0)
    const target = globePivot(v(0, 0, 0), cam, C, R)
    const depth = cam.y - target.y
    assert.ok(depth >= previous - 1e-6, `monotonic at ${h}`)
    previous = depth
  }
})
