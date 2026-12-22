import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Object3D, Vector3 } from 'three/webgpu'
import { ColliderSet } from 'threejs-ragdoll'
import { Crowd, type RoadNetwork } from '../src/index.ts'

const xz = (c: Crowd) => c.agents.map((a) => [a.character.position.x, a.character.position.z])

/** Closest pair of agents (root to root, on X and Z), animated ones only. */
function closest(c: Crowd) {
  let best = Infinity
  const live = c.agents.filter((a) => a.character.mode === 'animated')
  for (let i = 0; i < live.length; i++)
    for (let k = i + 1; k < live.length; k++) {
      const p = live[i].character.position
      const q = live[k].character.position
      best = Math.min(best, Math.hypot(p.x - q.x, p.z - q.z))
    }
  return best
}

function run(c: Crowd, seconds: number, each?: (c: Crowd) => void) {
  for (let i = 0; i < Math.round(seconds * 60); i++) {
    c.update(1 / 60)
    each?.(c)
  }
}

test('Crowd: seeded spawning is deterministic, inside the area and spread out', () => {
  const a = new Crowd({ count: 40, seed: 3, center: [10, -5], radius: 12 })
  const b = new Crowd({ count: 40, seed: 3, center: [10, -5], radius: 12 })
  const c = new Crowd({ count: 40, seed: 4, center: [10, -5], radius: 12 })
  assert.equal(a.agents.length, 40)
  assert.deepEqual(xz(a), xz(b))
  assert.notDeepEqual(xz(a), xz(c))
  for (const [x, z] of xz(a)) assert.ok(Math.hypot(x - 10, z + 5) <= 12 + 1e-9)
  assert.ok(closest(a) >= 2 * a.options.agentRadius, `closest spawn ${closest(a)}`)
  const h = a.agents.map((g) => g.height)
  assert.ok(Math.min(...h) >= 1.6 && Math.max(...h) <= 1.9 && Math.max(...h) - Math.min(...h) > 0.1, 'heights vary')
  assert.deepEqual(
    a.agents.map((g) => g.character.ragdoll.options.height),
    h,
    'each ragdoll is built at its height'
  )
})

test('Crowd: spawns clear of colliders and only where walkable', () => {
  const colliders = new ColliderSet()
  colliders.add({ shape: 'sphere', center: [0, 0, 0], radius: 4 })
  const crowd = new Crowd({ count: 30, radius: 10 }, { colliders, walkable: (x) => x > -6 })
  for (const [x, z] of xz(crowd)) {
    assert.ok(Math.hypot(x, z) > 4 + crowd.options.agentRadius, 'not inside the boulder')
    assert.ok(x > -6, 'walkable')
  }
})

test('Crowd: agents run to their goals and steer around each other', () => {
  const crowd = new Crowd({ count: 30, radius: 8, seed: 2 })
  let last = xz(crowd)
  const travelled = last.map(() => 0)
  let tightest = Infinity
  run(crowd, 6, (c) => {
    tightest = Math.min(tightest, closest(c))
    const now = xz(c)
    now.forEach(([x, z], i) => {
      travelled[i] += Math.hypot(x - last[i][0], z - last[i][1])
    })
    last = now
  })
  assert.ok(Math.min(...travelled) > 6, `every agent runs about (least ${Math.min(...travelled).toFixed(1)} m)`)
  assert.ok(Math.max(...crowd.agents.map((a) => a.character.vars.velocity)) > 2, 'they run')
  // Root to root: two agents of radius 0.35 touch at 0.7 m; the characters turn and speed up with some lag.
  assert.ok(tightest > 0.45, `closest approach ${tightest.toFixed(2)} m`)
  for (const [x, z] of xz(crowd)) assert.ok(Math.hypot(x, z) < 8 + 2, 'they stay in the area')
})

test('Crowd: steers around props', () => {
  const colliders = new ColliderSet()
  for (let i = -2; i <= 2; i++) colliders.add({ shape: 'capsule', a: [i * 3, 0, 0], b: [i * 3, 6, 0], radius: 0.5 })
  const crowd = new Crowd({ count: 20, radius: 9, seed: 5 }, { colliders })
  let worst = Infinity
  run(crowd, 6, (c) => {
    for (const a of c.agents) {
      const p = a.character.position
      for (let i = -2; i <= 2; i++) worst = Math.min(worst, Math.hypot(p.x - i * 3, p.z) - 0.5)
    }
  })
  assert.ok(worst > 0.1, `an agent ran into a trunk (${worst.toFixed(2)} m)`)
})

test('Crowd: a projectile knocks agents down, at most maxRagdolls at once, and they all get up', () => {
  const crowd = new Crowd({ count: 12, radius: 4, maxRagdolls: 3, seed: 7 })
  run(crowd, 0.5)
  let most = 0
  const hit = new Set<string>()
  for (const a of crowd.agents)
    for (const h of crowd.hitSphere(a.character.position.clone().setY(1.2), 0.6, new Vector3(16, 1, 0), 12, 'boulder'))
      hit.add(String(h.index))
  assert.ok(hit.size >= 8, `the sweep hits most agents (${hit.size})`)
  run(crowd, 0.2, (c) => void (most = Math.max(most, c.ragdolls)))
  assert.equal(most, 3, 'exactly the cap went down')
  assert.ok(
    crowd.agents.some((a) => a.character.lastTrigger === 'stagger'),
    'the others stagger instead'
  )
  run(crowd, 14, (c) => void (most = Math.max(most, c.ragdolls)))
  assert.equal(most, 3)
  assert.equal(crowd.ragdolls, 0, 'every ragdoll got up')
  assert.ok(crowd.agents.every((a) => a.character.mode === 'animated'))
})

test('Crowd: the same seed and hits give the same crowd, step for step', () => {
  const play = (seed: number) => {
    const c = new Crowd({ count: 16, radius: 5, seed })
    run(c, 1)
    c.hitSphere(c.agents[0].character.position.clone().setY(1), 1, new Vector3(0, 0, 20), 20)
    run(c, 2)
    return c.agents.flatMap((a) => a.character.ragdoll.sim.bodies.map((b) => b.position.toArray()))
  }
  assert.deepEqual(play(9), play(9))
  assert.notDeepEqual(play(9), play(10))
})

test('Crowd: with a road network, agents spawn on the roads and follow them', () => {
  // A 3 × 3 grid of streets 20 m apart.
  const roads: RoadNetwork = { nodes: [], edges: [] }
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) roads.nodes.push({ id: i * 3 + k, x: i * 20, z: k * 20 })
  for (let i = 0; i < 3; i++)
    for (let k = 0; k < 3; k++) {
      if (i < 2) roads.edges.push({ a: i * 3 + k, b: (i + 1) * 3 + k })
      if (k < 2) roads.edges.push({ a: i * 3 + k, b: i * 3 + k + 1 })
    }
  const off = (x: number, z: number) => {
    let best = Infinity
    for (const { a, b } of roads.edges) {
      const p = roads.nodes[a]
      const q = roads.nodes[b]
      const t = Math.max(0, Math.min(1, ((x - p.x) * (q.x - p.x) + (z - p.z) * (q.z - p.z)) / 400))
      best = Math.min(best, Math.hypot(x - p.x - t * (q.x - p.x), z - p.z - t * (q.z - p.z)))
    }
    return best
  }
  const crowd = new Crowd({ count: 24, seed: 4 }, { roads })
  for (const [x, z] of xz(crowd)) assert.ok(off(x, z) < 1.5, 'spawned on a street')
  let worst = 0
  run(crowd, 10, (c) => {
    for (const [x, z] of xz(c)) worst = Math.max(worst, off(x, z))
  })
  assert.ok(worst < 4, `strayed ${worst.toFixed(1)} m off the streets`)
  assert.ok(
    crowd.agents.some((a) => a.route.length > 0),
    'agents have routes'
  )
})

test('Crowd: far agents animate at farHz, near ones and ragdolls at physicsHz', () => {
  const crowd = new Crowd({ count: 20, radius: 20, lodDistance: 12, farHz: 15 })
  crowd.focus.set(0, 0, 0)
  run(crowd, 4 / 60) // an agent changes tier on the tick after its far tick: within 60 / 15 ticks
  for (const a of crowd.agents) {
    const d = Math.hypot(a.character.position.x, a.character.position.z)
    if (d < 11) assert.equal(a.character.ragdoll.options.physicsHz, 60)
    if (d > 13) assert.equal(a.character.ragdoll.options.physicsHz, 15)
  }
  assert.ok(crowd.agents.some((a) => a.far) && crowd.agents.some((a) => !a.far))
})

test('Crowd: the tier follows the camera (3D), not the centre or focus', () => {
  const camera = new Object3D()
  camera.position.set(0, 2, 0)
  const crowd = new Crowd({ count: 1, radius: 0.1, lodDistance: 10, farHz: 15 }, { camera })
  const tier = () => {
    run(crowd, 8 / 60)
    return crowd.agents[0].far
  }
  assert.equal(tier(), false, 'camera beside the agent: near')
  camera.position.y = 50 // straight up: XZ unchanged, only height
  assert.equal(tier(), true, 'camera 50 m up: far')
  crowd.focus.set(0, 0, 0) // the old override, camera fixed
  assert.equal(tier(), true, 'focus does not pull it near')
  camera.position.y = 2
  assert.equal(tier(), false, 'camera back down: near')
})

test('Crowd: grass interactors sit on the agents nearest the focus', () => {
  const crowd = new Crowd({ count: 20, radius: 10, interactors: 4, interactorRadius: 0.7 })
  crowd.focus.set(3, 0, 3)
  crowd.update(1 / 60)
  assert.equal(crowd.interactors.length, 4)
  const near = crowd.agents
    .map((a) => a.character.position)
    .sort((p, q) => p.distanceTo(crowd.focus) - q.distanceTo(crowd.focus))
    .slice(0, 4)
  for (const it of crowd.interactors) {
    assert.equal(it.radius, 0.7)
    assert.ok(near.some((p) => Math.hypot(p.x - it.object.position.x, p.z - it.object.position.z) < 1e-9))
  }
  crowd.set({ interactors: 2 })
  assert.equal(crowd.interactors.length, 2)
})

test('Crowd: options are live; count and seed respawn, the rest apply in place', () => {
  const crowd = new Crowd({ count: 10, radius: 6 })
  const first = crowd.agents[0]
  crowd.set({ maxRagdolls: 1, character: { acceleration: 3 }, ragdoll: { friction: 0.5 } })
  assert.equal(crowd.agents[0], first, 'no respawn')
  assert.equal(first.character.options.acceleration, 3)
  assert.equal(first.character.ragdoll.options.friction, 0.5)
  const knockdown = first.character.options.triggers.find((t) => t.name === 'knockdown')!
  assert.match(JSON.stringify(knockdown.when), /ragdollSlots/, 'the cap is in the triggers')
  crowd.set({ physicsHz: 30 })
  assert.equal(first.character.ragdoll.options.physicsHz, 30, 'the tick rate reaches the agents')
  crowd.set({ count: 14 })
  assert.equal(crowd.agents.length, 14)
  assert.equal(crowd.world.sims.length, 14)
  crowd.dispose()
  assert.equal(crowd.world.sims.length, 0)
})

test('Crowd: a threejs-city road graph works as the road network', async () => {
  const { RoadGraph } = await import('threejs-city')
  const graph = new RoadGraph()
  const hub = graph.addNode(0, 0)
  for (const [x, z] of [
    [30, 0],
    [-30, 0],
    [0, 30],
    [0, -30]
  ])
    graph.addEdge(hub, graph.addNode(x, z), 'primary', 8, 2)
  for (const roads of [graph, graph.toJSON()]) {
    const crowd = new Crowd({ count: 10, seed: 3 }, { roads })
    run(crowd, 4)
    for (const a of crowd.agents) {
      const { x, z } = a.character.position
      assert.ok(Math.min(Math.abs(x), Math.abs(z)) < 4, `on the cross of streets (${x.toFixed(1)}, ${z.toFixed(1)})`)
    }
    crowd.dispose()
  }
})

test('Crowd: draws GPU-skinned instanced humanoids in few draw calls and switches to capsules without respawning', () => {
  const crowd = new Crowd({ count: 32, radius: 10, seed: 5 })
  const first = crowd.agents[0]
  assert.equal(crowd.object.children.length, 1, 'single CrowdHumanoids group')
  const humanGroup = crowd.object.children[0]
  assert.ok(
    humanGroup.children.length >= 1 && humanGroup.children.length <= 10,
    `few instanced draw calls (${humanGroup.children.length})`
  )
  // Switching outfit preset or capsules keeps existing agents in place.
  crowd.set({ appearance: { outfit: 'mage', seed: 9, hair: 'long' } })
  assert.equal(crowd.agents[0], first, 'outfit change does not respawn agents')
  assert.ok(crowd.object.children[0].children.length <= 3, 'single outfit uses <=3 draw calls')
  crowd.set({ appearance: { outfit: 'capsules', seed: 9, hair: 'long' } })
  assert.equal(crowd.agents[0], first, 'capsules toggle does not respawn agents')
  assert.equal(
    crowd.object.children.length,
    16,
    'capsules debug mode draws 15 near instanced body parts + 1 baked Crowd.far'
  )
  crowd.dispose()
})
