import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Ragdoll } from 'threejs-ragdoll'
import { SandboxWalk } from './ragdoll/shared/locomotion.ts'

test('sandbox IK holds idle, blends into a walk and releases the current pose with forward velocity', () => {
  const terrain = (_x: number, z: number) => 0.03 * z
  const player = new Ragdoll({}, { terrain })
  const walk = new SandboxWalk()
  const hips = player.sim.bodies[0]
  walk.start(player)
  walk.update(player, 0.1, 0, 0, terrain, 0)
  const idle = hips.position.clone()
  player.update(0.1)
  assert.deepEqual(hips.position, idle)
  walk.update(player, 0.1, 0, 0, terrain, 0.5)
  assert.ok(Math.abs(hips.velocity.z - 0.65) < 1e-6)
  for (let i = 0; i < 40; i++) walk.update(player, 0.1, 0, 0, terrain, 1)
  assert.equal(player.sim.kinematic, false)
  assert.ok(hips.position.z > 1.9)
  const z = hips.position.z
  player.update(1 / 30)
  assert.ok(hips.position.z > z)
  player.dispose()
})
