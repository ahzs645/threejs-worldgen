import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Euler, Quaternion, Vector3 } from 'three/webgpu'
import {
  ColliderSet,
  Ragdoll,
  RagdollSim,
  RagdollWorld,
  colliderDistance,
  createHumanoid,
  type Collider,
  type ContactEvent
} from '../src/index.ts'
import { ContactTracker } from '../src/contacts.ts'

const DEG = Math.PI / 180
const DT = 1 / 60
const near = (a: number, b: number, eps: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} is not within ${eps} of ${b}`)

// Seeded numbers for the property tests (an LCG: the package itself never draws random numbers).
function lcg(seed: number) {
  let s = seed >>> 0
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32
}

const run = (sim: RagdollSim | RagdollWorld, seconds: number, each?: (i: number) => void) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    sim.step(DT)
    each?.(i)
  }
}

// ---------- colliders and the broadphase ----------

test('colliderDistance: signed distance and outward normal of spheres, capsules and rotated boxes', () => {
  const n = new Vector3()
  const sphere: Collider = { shape: 'sphere', center: [1, 2, 3], radius: 0.5 }
  near(colliderDistance(sphere, new Vector3(1, 4, 3), n), 1.5, 1e-12)
  assert.deepEqual(n.toArray(), [0, 1, 0])
  near(colliderDistance(sphere, new Vector3(1, 2, 3.2), n), -0.3, 1e-12)
  const trunk: Collider = { shape: 'capsule', a: [0, 0, 0], b: [0, 6, 0], radius: 0.3 }
  near(colliderDistance(trunk, new Vector3(1, 3, 0), n), 0.7, 1e-12)
  assert.deepEqual(n.toArray(), [1, 0, 0])
  near(colliderDistance(trunk, new Vector3(0, 7, 0), n), 0.7, 1e-12)
  // A crate 2 × 1 × 1 m turned 90° about Y: its long side now runs along Z.
  const crate: Collider = {
    shape: 'box',
    center: [0, 0.5, 0],
    size: [2, 1, 1],
    rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 90 * DEG).toArray() as [
      number,
      number,
      number,
      number
    ]
  }
  near(colliderDistance(crate, new Vector3(0, 0.5, 1.5), n), 0.5, 1e-9, 'past the long end')
  near(n.z, 1, 1e-9)
  near(colliderDistance(crate, new Vector3(0.9, 0.5, 0), n), 0.4, 1e-9, 'beside the short side')
  near(n.x, 1, 1e-9)
  near(colliderDistance(crate, new Vector3(0, 0.9, 0.2), n), -0.1, 1e-9, 'inside, nearest the top')
  near(n.y, 1, 1e-9)
  near(colliderDistance(crate, new Vector3(1.5, 2, 1.5), n), Math.hypot(1, 1, 0.5), 1e-9, 'off a corner')
})

test('ColliderSet: a query finds exactly the colliders whose bounds overlap, without scanning the whole set', () => {
  const rand = lcg(7)
  const set = new ColliderSet({ cellSize: 4 })
  const colliders: Collider[] = []
  for (let i = 0; i < 5000; i++) {
    const x = rand() * 1000 - 500
    const z = rand() * 1000 - 500
    const c: Collider =
      i % 3 === 0
        ? { shape: 'sphere', center: [x, 1, z], radius: 0.2 + rand() }
        : i % 3 === 1
          ? { shape: 'capsule', a: [x, 0, z], b: [x + rand() * 3, 5, z], radius: 0.3 }
          : { shape: 'box', center: [x, 0.5, z], size: [1 + rand() * 4, 1, 1], tag: 'crate' }
    colliders.push(c)
    assert.equal(set.add(c), i)
  }
  // Brute force over every collider's bounds (bounds() is checked on its own below).
  const bounds = (c: Collider) => {
    const lo = new Vector3()
    const hi = new Vector3()
    set.bounds(colliders.indexOf(c), lo, hi)
    return { lo, hi }
  }
  for (let q = 0; q < 50; q++) {
    const min = new Vector3(rand() * 900 - 450, -1, rand() * 900 - 450)
    const max = min.clone().add(new Vector3(1 + rand() * 6, 3, 1 + rand() * 6))
    const found = set.query(min, max).sort((a, b) => a - b)
    const expected = colliders
      .map((c, i) => [c, i] as const)
      .filter(([c]) => {
        const { lo, hi } = bounds(c)
        return lo.x <= max.x && hi.x >= min.x && lo.y <= max.y && hi.y >= min.y && lo.z <= max.z && hi.z >= min.z
      })
      .map(([, i]) => i)
    assert.deepEqual(found, expected)
  }
  // The grid keeps a query local: only the colliders in the few cells under it are even looked at.
  set.query(new Vector3(0, 0, 0), new Vector3(2, 2, 2))
  assert.ok(set.lastVisited < 40, `a 2 m query visited ${set.lastVisited} of 5000 colliders`)
  assert.equal(set.remove(3), true)
  assert.equal(set.remove(3), false)
  assert.ok(!set.query(new Vector3(-600, -10, -600), new Vector3(600, 10, 600)).includes(3))
  assert.equal(set.size, 4999)
})

test('ColliderSet: bounds of a rotated box hold all its corners', () => {
  const set = new ColliderSet()
  const q = new Quaternion().setFromEuler(new Euler(0.3, 0.7, -0.2))
  const id = set.add({ shape: 'box', center: [3, 1, -2], size: [2, 1, 0.5], rotation: q.toArray() as never })
  const lo = new Vector3()
  const hi = new Vector3()
  set.bounds(id, lo, hi)
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const c = new Vector3(sx, sy * 0.5, sz * 0.25).applyQuaternion(q).add(new Vector3(3, 1, -2))
        assert.ok(c.x >= lo.x - 1e-9 && c.x <= hi.x + 1e-9 && c.y >= lo.y - 1e-9 && c.y <= hi.y + 1e-9)
        assert.ok(c.z >= lo.z - 1e-9 && c.z <= hi.z + 1e-9)
      }
})

// ---------- ragdolls against props, trunks and each other ----------

/** A limp humanoid dropped from `y`, tipped so it lands on its side, onto flat ground at 0. */
function dropped(y: number, x = 0, z = 0, tilt = 80) {
  const sim = new RagdollSim(createHumanoid(), { strength: 0 }, () => 0)
  sim.place(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0.2).normalize(), tilt * DEG))
  return sim
}

test('a ragdoll dropped onto a crate stops on it and settles there', () => {
  const sim = dropped(2.6)
  const set = (sim.colliders = new ColliderSet())
  set.add({ shape: 'box', center: [0, 0.5, 0], size: [1.4, 1, 1.4], tag: 'crate' })
  run(sim, 6)
  // The pelvis rests on the crate top (1 m), not on the ground beside or through it.
  const hips = sim.bodies[0]
  assert.ok(hips.position.y > 1 + hips.radius * 0.8, `pelvis at ${hips.position.y}`)
  assert.ok(sim.kineticEnergy() < 1, `still moving with ${sim.kineticEnergy()} J`)
  assert.ok(sim.settled)
  for (const b of sim.bodies) {
    const d = colliderDistance(set.get(0)!, b.position, new Vector3())
    assert.ok(d > -0.02, `${b.name} is ${-d} m inside the crate`)
  }
})

test('a ragdoll thrown at a tree trunk stops against it instead of passing through', () => {
  const trunk: Collider = { shape: 'capsule', a: [1.2, -1, 0], b: [1.2, 8, 0], radius: 0.25, tag: 'tree' }
  for (const withTrunk of [true, false]) {
    const sim = new RagdollSim(createHumanoid(), { strength: 0 }, () => 0)
    sim.place(new Vector3(0, 1.0, 0), new Quaternion(), undefined, new Vector3(7, 0, 0))
    if (withTrunk) (sim.colliders = new ColliderSet()).add(trunk)
    let past = -Infinity
    run(sim, 3, () => {
      for (const b of sim.bodies) past = Math.max(past, b.position.x - 1.2)
    })
    if (withTrunk) {
      assert.ok(past < 0, `a body got ${past} m past the trunk axis`)
      assert.ok(sim.bodies[0].position.x < 1.2 - 0.25, `pelvis ended at x ${sim.bodies[0].position.x}`)
    } else assert.ok(past > 1, 'without the trunk it flies on')
  }
})

test('a ragdoll rolling into a boulder (sphere) is stopped by it', () => {
  const sim = new RagdollSim(createHumanoid(), { strength: 0 }, () => 0)
  sim.place(
    new Vector3(0, 0.3, 0),
    new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 90 * DEG),
    undefined,
    new Vector3(0, 0, 4)
  )
  ;(sim.colliders = new ColliderSet()).add({ shape: 'sphere', center: [0, 0.4, 2.2], radius: 0.6, tag: 'rock' })
  run(sim, 3)
  for (const b of sim.bodies)
    assert.ok(b.position.distanceTo(new Vector3(0, 0.4, 2.2)) > 0.6, `${b.name} inside the rock`)
  assert.ok(Math.max(...sim.bodies.map((b) => b.position.z)) < 2.2, 'stayed on the near side')
})

/** Smallest gap between the capsules of two sims (negative: overlap). */
function gap(a: RagdollSim, b: RagdollSim) {
  const set = new ColliderSet()
  const e = new Vector3()
  let min = Infinity
  for (const bb of b.bodies) {
    e.set(0, bb.halfHeight, 0).applyQuaternion(bb.quaternion)
    set.add({
      shape: 'capsule',
      a: bb.position.clone().sub(e).toArray(),
      b: bb.position.clone().add(e).toArray(),
      radius: bb.radius
    })
  }
  for (const ba of a.bodies) {
    e.set(0, ba.halfHeight, 0).applyQuaternion(ba.quaternion)
    for (let i = 0; i < b.bodies.length; i++)
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const p = ba.position.clone().addScaledVector(e, 2 * t - 1)
        min = Math.min(min, colliderDistance(set.get(i)!, p, new Vector3()) - ba.radius)
      }
  }
  return min
}

test('two ragdolls in a world pile up instead of passing through each other', () => {
  const bottom = dropped(0.4)
  const top = dropped(1.6, 0.05, 0.1, 95)
  const world = new RagdollWorld().add(bottom).add(top)
  assert.equal(top.world, world)
  let worst = Infinity
  run(world, 5, () => (worst = Math.min(worst, gap(top, bottom))))
  assert.ok(worst > -0.05, `the capsules overlapped by ${-worst} m`)
  assert.ok(top.bodies[0].position.y > bottom.bodies[0].position.y + 0.1, 'the top one lies on the bottom one')
  for (const b of top.bodies.slice(0, 3))
    assert.ok(b.position.y > b.radius + 0.1, `the top one's ${b.name} is held off the ground (y ${b.position.y})`)
  assert.ok(top.settled && bottom.settled, 'both settle')
  // Without the world they fall through each other onto the ground.
  const a = dropped(0.4)
  const b = dropped(1.6, 0.05, 0.1, 95)
  run(a, 5)
  run(b, 5)
  assert.ok(gap(b, a) < -0.05)
})

test('a kinematic ragdoll in the world is an obstacle: it stops the other one and is not moved', () => {
  const wall = new RagdollSim(createHumanoid())
  wall.place(new Vector3(1, 0.95, 0), new Quaternion())
  wall.kinematic = true
  const before = wall.bodies.map((b) => b.position.clone())
  const thrown = new RagdollSim(createHumanoid(), { strength: 0 }, () => 0)
  thrown.place(new Vector3(-0.5, 0.95, 0), new Quaternion(), undefined, new Vector3(6, 0, 0))
  const world = new RagdollWorld().add(wall).add(thrown)
  const hits: ContactEvent[] = []
  run(world, 1, () => hits.push(...wall.drainContacts()))
  for (const [i, b] of wall.bodies.entries()) assert.deepEqual(b.position.toArray(), before[i].toArray())
  assert.ok(Math.max(...thrown.bodies.map((b) => b.position.x)) < 1, 'it did not pass through')
  assert.ok(hits.length > 0, 'the kinematic one hears the hit')
  assert.ok(hits.every((h) => h.tag === 'ragdoll'))
  assert.ok(Math.max(...hits.map((h) => h.speed)) > 4, 'at about the speed it was thrown')
})

// ---------- contact events ----------

test('ContactTracker: one event when a contact starts or grows past the threshold, none while it holds steady', () => {
  const t = new ContactTracker(2)
  const out: ContactEvent[] = []
  const step = (contacts: [key: number, impulse: number, speed: number][]) => {
    t.begin()
    for (const [key, impulse, speed] of contacts) {
      const touch = t.touch(key, `body${key}`, key === 7 ? 'ground' : 'crate')
      touch.add(new Vector3(0, impulse, 0), new Vector3(key, 0, 0), new Vector3(0, 1, 0), speed)
    }
    const n = out.length
    t.end(out)
    return out.slice(n).map((e) => `${e.body}:${e.magnitude}`)
  }
  assert.deepEqual(step([[7, 20, 5]]), ['body7:20'], 'new')
  assert.deepEqual(step([[7, 1.5, 0.1]]), [], 'weaker: resting')
  assert.deepEqual(step([[7, 3, 0.2]]), [], 'grew by 1.5 N·s, under the threshold')
  assert.deepEqual(step([[7, 9, 2]]), ['body7:9'], 'grew by 6 N·s: stronger')
  assert.deepEqual(
    step(
      [
        [7, 9],
        [3, 0.01]
      ].map(([k, i]) => [k, i, 0] as [number, number, number])
    ),
    ['body3:0.01'],
    'a light new touch still counts'
  )
  assert.deepEqual(step([]), [], 'both ended')
  assert.deepEqual(step([[7, 1, 0.1]]), ['body7:1'], 'touching again is new again')
  // An event carries the body, the other tag, the impulse vector and size, the normal speed, the point and the normal.
  const [e] = out.slice(-1)
  assert.equal(e.tag, 'ground')
  assert.deepEqual(e.impulse.toArray(), [0, 1, 0])
  assert.equal(e.speed, 0.1)
  assert.deepEqual(e.point.toArray(), [7, 0, 0])
  assert.deepEqual(e.normal.toArray(), [0, 1, 0])
})

test('contacts: a fall reports each body landing once, with the ground tag, its speed and an upward impulse', () => {
  const sim = new RagdollSim(createHumanoid(), { strength: 0 }, () => 0)
  sim.place(new Vector3(0, 0.95, 0), new Quaternion(), undefined, new Vector3(0, -4, 0))
  const events: (readonly ContactEvent[])[] = []
  run(sim, 3, () => events.push(sim.drainContacts()))
  const first = events.findIndex((e) => e.length)
  const landing = events[first]
  assert.ok(first >= 0 && first < 3, `first contact on step ${first}`)
  const feet = landing.filter((e) => e.body.endsWith('Foot'))
  assert.equal(feet.length, 2, `landing events: ${landing.map((e) => e.body)}`)
  for (const e of feet) {
    assert.equal(e.tag, 'ground')
    assert.ok(e.speed > 3.5 && e.speed < 4.5, `${e.body} landed at ${e.speed} m/s`)
    assert.ok(e.impulse.y > 0 && e.impulse.y >= Math.abs(e.impulse.x) && e.impulse.y >= Math.abs(e.impulse.z))
    near(e.magnitude, e.impulse.length(), 1e-12)
    near(e.point.y, 0, 0.03, 'point on the ground')
    near(e.normal.y, 1, 1e-9)
  }
  // Lying still, the steady contacts report nothing.
  const late = events.slice(-60).flat()
  assert.ok(late.length <= 2, `${late.length} events while at rest: ${late.map((e) => `${e.body} ${e.magnitude}`)}`)
})

test('contacts: a body pressed harder into what it rests on reports again; a prop reports with its tag', () => {
  const sim = dropped(2.4)
  ;(sim.colliders = new ColliderSet()).add({ shape: 'box', center: [0, 0.5, 0], size: [1.4, 1, 1.4], tag: 'crate' })
  run(sim, 5)
  sim.drainContacts()
  run(sim, 0.5)
  assert.ok(sim.drainContacts().length <= 2, 'quiet at rest')
  const chest = sim.bodies[2]
  sim.applyImpulse('chest', new Vector3(0, -60, 0), chest.position)
  sim.step(DT)
  const pushed = sim.drainContacts()
  const crate = pushed.find((e) => e.tag === 'crate' && e.magnitude > 20)
  assert.ok(crate, `pressed into the crate: ${pushed.map((e) => `${e.body}/${e.tag} ${e.magnitude.toFixed(1)}`)}`)
  assert.ok(crate!.normal.y > 0.9, 'the crate top pushes up')
})

test('contacts: two ragdolls in a world hear each other with the other one’s tag', () => {
  const bottom = dropped(0.4)
  const top = dropped(1.6, 0.05, 0.1, 95)
  bottom.tag = 'alice'
  top.tag = 'bob'
  const world = new RagdollWorld().add(bottom).add(top)
  const heard = { top: new Set<string>(), bottom: new Set<string>() }
  run(world, 2, () => {
    for (const e of top.drainContacts()) heard.top.add(e.tag)
    for (const e of bottom.drainContacts()) heard.bottom.add(e.tag)
  })
  assert.ok(heard.top.has('alice'), `top heard ${[...heard.top]}`)
  assert.ok(heard.bottom.has('bob'), `bottom heard ${[...heard.bottom]}`)
  assert.ok(heard.bottom.has('ground'))
})

test('determinism: the same seeded scene gives the same contact stream, bit for bit', () => {
  const scene = (seed: number) => {
    const rand = lcg(seed)
    const colliders = new ColliderSet()
    colliders.add({ shape: 'box', center: [0.6, 0.4, 0], size: [1, 0.8, 2], tag: 'crate' })
    colliders.add({ shape: 'capsule', a: [-1, 0, 0.4], b: [-1, 5, 0.4], radius: 0.2, tag: 'tree' })
    colliders.add({ shape: 'sphere', center: [0, 0.2, -1.2], radius: 0.5, tag: 'rock' })
    const world = new RagdollWorld()
    const sims = Array.from({ length: 3 }, (_, i) => {
      const sim = new RagdollSim(createHumanoid(), { strength: rand() * 0.3 }, () => 0)
      sim.colliders = colliders
      sim.tag = `r${i}`
      const axis = new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize()
      sim.place(
        new Vector3(rand() - 0.5, 1.5 + i * 0.9, rand() - 0.5),
        new Quaternion().setFromAxisAngle(axis, rand() * 3),
        undefined,
        new Vector3(rand() * 2 - 1, 0, rand() * 2 - 1)
      )
      world.add(sim)
      return sim
    })
    const stream: string[] = []
    run(world, 3, (i) => {
      for (const sim of sims)
        for (const e of sim.drainContacts())
          stream.push(
            `${i} ${sim.tag} ${e.body} ${e.tag} ${e.impulse.toArray()} ${e.magnitude} ${e.speed} ${e.point.toArray()} ${e.normal.toArray()}`
          )
    })
    return stream
  }
  const a = scene(42)
  assert.ok(a.length > 20, `only ${a.length} events`)
  assert.deepEqual(scene(42), a)
  assert.notDeepEqual(scene(43), a)
})

test('stability: a pile of four ragdolls on a crate never gains energy and comes to rest', () => {
  const colliders = new ColliderSet()
  colliders.add({ shape: 'box', center: [0, 0.3, 0], size: [2, 0.6, 2], tag: 'crate' })
  const world = new RagdollWorld()
  const sims = [0, 1, 2, 3].map((i) => {
    const sim = dropped(1.3 + i * 0.7, (i % 2) * 0.2, i * 0.1, 80 + i * 10)
    sim.colliders = colliders
    world.add(sim)
    return sim
  })
  const energy = () => sims.reduce((e, s) => e + s.kineticEnergy() + s.potentialEnergy(), 0)
  const e0 = energy()
  let max = e0
  run(world, 8, () => (max = Math.max(max, energy())))
  assert.ok(max <= e0 + 5, `energy rose from ${e0} to ${max} J`)
  for (const s of sims) {
    for (const b of s.bodies) assert.ok(b.position.toArray().every(Number.isFinite))
    assert.ok(s.kineticEnergy() < 3, `still moving with ${s.kineticEnergy()} J`)
  }
})

test('Ragdoll: colliders, tag and world membership survive a rebuild', () => {
  const colliders = new ColliderSet()
  const world = new RagdollWorld()
  const ragdoll = new Ragdoll({}, { terrain: () => 0, colliders })
  ragdoll.sim.tag = 'hero'
  world.add(ragdoll.sim)
  ragdoll.set({ height: 1.6 })
  assert.equal(ragdoll.sim.colliders, colliders)
  assert.equal(ragdoll.sim.tag, 'hero')
  assert.equal(ragdoll.sim.world, world)
  assert.deepEqual(world.sims, [ragdoll.sim])
  // In a world, update() leaves the stepping to the world.
  const t = ragdoll.sim.time
  ragdoll.update(DT)
  assert.equal(ragdoll.sim.time, t)
  world.step(DT)
  assert.equal(ragdoll.sim.time, t + DT)
  ragdoll.dispose()
})
