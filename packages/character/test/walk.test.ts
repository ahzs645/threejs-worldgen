import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vector3 } from 'three/webgpu'
import { BONE_INDEX, RagdollSim, createHumanoid } from 'threejs-ragdoll'
import { WalkCycle } from '../src/index.ts'

const stairs = (_x: number, z: number) => Math.max(0, Math.min(20, Math.floor(z / 0.3 + 0.5))) * 0.18

test('walk IK plants one foot per tread and lifts both soles past each riser and the roof lip', () => {
  for (const height of [1.63, 1.75, 1.84]) {
    const gait = new WalkCycle(height)
    const sim = new RagdollSim(createHumanoid({ height }))
    const axis = new Vector3()
    let lastY = 0
    for (let i = -100; i <= 2100; i++) {
      const z = i * 0.003
      const { hips, rotation, pose } = gait.sample(0, z, 0, z, 0.3, stairs)
      sim.place(hips, rotation, pose)
      if (i > -100) assert.ok(Math.abs(hips.y - lastY) < 0.015, 'pelvis discontinuity')
      lastY = hips.y
      const step = Math.floor(z / 0.3 + 0.5)
      const support = sim.bodies[step % 2 === 0 ? BONE_INDEX.leftFoot : BONE_INDEX.rightFoot]
      assert.ok(Math.abs(support.position.z - step * 0.3) < 1e-6, 'support foot slid')
      assert.ok(Math.abs(support.position.y - support.radius - stairs(0, support.position.z)) < 1e-6)
      for (const foot of [sim.bodies[BONE_INDEX.leftFoot], sim.bodies[BONE_INDEX.rightFoot]]) {
        axis.set(0, 1, 0).applyQuaternion(foot.quaternion)
        const toe = foot.position.z + Math.abs(axis.z * foot.halfHeight) + foot.radius
        assert.ok(foot.position.y - foot.radius >= stairs(0, toe) - 1e-6, 'toe intersects riser')
      }
    }
  }
})

test('walk blend holds both feet at rest and turns the planted foot with the heading', () => {
  const gait = new WalkCycle()
  const sim = new RagdollSim(createHumanoid())
  const flat = () => 4
  const sample = (weight: number) => {
    const { hips, rotation, pose } = gait.sample(3, -2, Math.PI / 2, 0.1, 0.5, flat, weight)
    sim.place(hips, rotation, pose)
    return pose.slice()
  }
  const still = sample(0)
  for (const name of ['leftFoot', 'rightFoot'] as const) {
    const foot = sim.bodies[BONE_INDEX[name]]
    assert.ok(Math.abs(foot.position.x - 3) < 1e-6)
    assert.ok(Math.abs(foot.position.y - foot.radius - 4) < 1e-6)
  }
  const mixed = sample(0.5)
  const walking = sample(1)
  assert.notDeepEqual(mixed, still)
  assert.notDeepEqual(mixed, walking)
  assert.deepEqual(sample(0.5), mixed)
  assert.throws(() => gait.sample(0, 0, 0, 0, 0, flat), RangeError)
  assert.throws(() => gait.sample(0, 0, 0, 0, 0.3, () => NaN), RangeError)
})
