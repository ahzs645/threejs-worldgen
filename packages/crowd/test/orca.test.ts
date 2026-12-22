import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orcaVelocity, type OrcaAgent, type OrcaObstacle } from '../src/orca.ts'

/** Point agents with instant velocity changes, stepped with ORCA toward their goals; returns the closest approach. */
function run(agents: (OrcaAgent & { gx: number; gz: number })[], obstacles: OrcaObstacle[] = [], seconds = 20) {
  const dt = 1 / 60
  const out = { x: 0, z: 0 }
  const next: [number, number][] = []
  let closest = Infinity
  for (let t = 0; t < seconds; t += dt) {
    for (const a of agents) {
      const dx = a.gx - a.x
      const dz = a.gz - a.z
      const d = Math.hypot(dx, dz)
      const s = Math.min(a.maxSpeed, d / dt) / (d || 1)
      a.px = dx * s
      a.pz = dz * s
    }
    agents.forEach((a, i) => {
      orcaVelocity(
        a,
        agents.filter((b) => b !== a),
        obstacles,
        2,
        dt,
        out
      )
      next[i] = [out.x, out.z]
    })
    agents.forEach((a, i) => {
      ;[a.vx, a.vz] = next[i]
      a.x += a.vx * dt
      a.z += a.vz * dt
    })
    for (let i = 0; i < agents.length; i++) {
      for (let k = i + 1; k < agents.length; k++) {
        const a = agents[i]
        const b = agents[k]
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.z - b.z) - a.radius - b.radius)
      }
      for (const o of obstacles)
        closest = Math.min(closest, Math.hypot(agents[i].x - o.x, agents[i].z - o.z) - agents[i].radius - o.radius)
    }
  }
  return closest
}

const agent = (x: number, z: number, gx: number, gz: number): OrcaAgent & { gx: number; gz: number } => ({
  x,
  z,
  vx: 0,
  vz: 0,
  px: 0,
  pz: 0,
  radius: 0.35,
  maxSpeed: 3,
  gx,
  gz
})

test('orcaVelocity: no neighbours gives the preferred velocity, capped at the top speed', () => {
  const out = { x: 0, z: 0 }
  orcaVelocity({ ...agent(0, 0, 0, 0), px: 1, pz: 2 }, [], [], 2, 1 / 60, out)
  assert.deepEqual(out, { x: 1, z: 2 })
  orcaVelocity({ ...agent(0, 0, 0, 0), px: 30, pz: 40 }, [], [], 2, 1 / 60, out)
  assert.ok(Math.abs(out.x - 1.8) < 1e-9 && Math.abs(out.z - 2.4) < 1e-9)
})

// Exactly symmetric set-ups deadlock ORCA (each slows down for the other forever); a centimetre breaks it, as any real
// crowd does (the crowd also jitters what its agents want a little).
test('orcaVelocity: two agents swapping head-on pass without touching and arrive', () => {
  const a = agent(-5, 0.01, 5, 0)
  const b = agent(5, 0, -5, 0)
  const closest = run([a, b])
  assert.ok(closest > -1e-3, `overlap ${closest}`)
  assert.ok(Math.hypot(a.x - 5, a.z) < 0.05 && Math.hypot(b.x + 5, b.z) < 0.05, 'both reach their goals')
})

test('orcaVelocity: twelve agents crossing a circle to the opposite side never overlap', () => {
  const agents = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2
    return agent(Math.cos(a) * 8 + i * 0.003, Math.sin(a) * 8, -Math.cos(a) * 8, -Math.sin(a) * 8)
  })
  const closest = run(agents, [], 30)
  assert.ok(closest > -0.02, `overlap ${closest}`)
  for (const a of agents) assert.ok(Math.hypot(a.x - a.gx, a.z - a.gz) < 0.1, 'every agent arrives')
})

test('orcaVelocity: an agent walks around a static obstacle in its way', () => {
  const a = agent(-6, 0.01, 6, 0)
  const closest = run([a], [{ x: 0, z: 0, radius: 1 }])
  assert.ok(closest > -1e-3, `went through the obstacle by ${-closest}`)
  assert.ok(Math.hypot(a.x - 6, a.z) < 0.05)
})

test('orcaVelocity: deterministic', () => {
  const make = () => Array.from({ length: 6 }, (_, i) => agent(i * 0.9 - 2, (i % 2) * 0.8, -i, 4 - i))
  const a = make()
  const b = make()
  run(a, [], 5)
  run(b, [], 5)
  assert.deepEqual(
    a.map((x) => [x.x, x.z]),
    b.map((x) => [x.x, x.z])
  )
})
