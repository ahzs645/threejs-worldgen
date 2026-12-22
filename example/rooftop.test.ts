import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RooftopSimulation, floorAt, PIVOT, LENGTH, STEP } from './ragdoll/shared/rooftop-sim.ts'

test('the crowd climbs real treads and only a swinging ball sends the player over the edge', () => {
  const sim = new RooftopSimulation()
  for (let i = 0; i < 20; i++) assert.ok(Math.abs(floorAt(0, -6.85 + i * 0.3) - (-3.6 + (i + 1) * 0.18)) < 1e-6)
  assert.ok(Number.isNaN(floorAt(0, 6.1)))
  for (const swing of [false, true, true]) {
    sim.reset()
    for (let i = 0; i < 15 / STEP; i++) {
      sim.step(swing)
      assert.ok(Math.abs(sim.sphere.position.distanceTo(PIVOT) - LENGTH) < 1e-6)
      if (i === 9 / STEP) assert.ok(sim.hero.bodies[0].position.y > 0.8 && sim.impactTime === null)
    }
    const p = sim.hero.bodies[0].position
    if (swing) {
      assert.ok(sim.impactSpeed > 5 && sim.impactTime !== null)
      assert.ok(p.z > 6 && p.y < -3)
    } else assert.ok(sim.impactTime === null && p.y > 0.8 && p.z < 6)
    assert.ok(sim.crowd.some((w) => w.bodies[0].position.z > -1))
    if (!swing) {
      assert.ok(sim.crowd.every((w) => w.bodies[0].position.z > -1))
      assert.ok(sim.crowd[0].bodies[0].position.x < -2 && sim.crowd[1].bodies[0].position.x > 2)
    }
  }
})
