import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three/webgpu'
import { ColliderSet, RagdollSim, RagdollWorld, createHumanoid } from 'threejs-ragdoll'
import { Character, DEFAULT_CHARACTER, type CharacterOptions } from '../src/index.ts'

const DT = 1 / 60
const run = (c: Character, seconds: number) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) c.update(DT)
}
const runner = (vars: Partial<CharacterOptions['vars']> = {}, terrain = (_x: number, _z: number) => 0) =>
  new Character({ vars: { ...DEFAULT_CHARACTER.vars, speed: 4.5, ...vars } }, { terrain })
const hips = (c: Character) => c.ragdoll.sim.bodies[0]

test('a runner plays the run clip on the ground, moving at the asked speed', () => {
  const c = runner()
  run(c, 2)
  assert.equal(c.state, 'locomotion')
  assert.equal(c.mode, 'animated')
  assert.ok(Math.abs(c.vars.velocity - 4.5) < 1e-9)
  assert.ok(c.position.z > 6, `moved ${c.position.z} m`)
  assert.equal(c.position.y, 0)
  // The ragdoll's bodies follow the animated pose: hips about standing height, feet near the ground.
  const feet = c.ragdoll.sim.bodies.filter((b) => b.name.endsWith('Foot'))
  assert.ok(hips(c).position.y > 0.7 && hips(c).position.y < 1, `hips at ${hips(c).position.y}`)
  for (const f of feet) assert.ok(f.position.y > -0.05 && f.position.y < 0.8, `${f.name} at ${f.position.y}`)
  const low = Math.min(...feet.map((f) => f.position.y))
  assert.ok(low < 0.3, `lowest foot at ${low}`)
  c.dispose()
})

test('a hit at 10 m/s or more knocks a runner into a powered ragdoll that keeps its momentum', () => {
  const c = runner()
  run(c, 2)
  const z0 = hips(c).position.z
  c.hit({ body: 'chest', impulse: new Vector3(3, 0, 0), point: hips(c).position.clone(), speed: 12, tag: 'ball' })
  c.update(DT)
  assert.equal(c.mode, 'ragdoll')
  assert.equal(c.state, 'protect', 'the motors chase the protective curl')
  assert.equal(c.lastTrigger, 'knockdown')
  assert.equal(c.vars.health, 100 - 35 - 5, 'the knockdown and the stagger both took health; only one changed state')
  assert.ok(hips(c).velocity.z > 3.5, `hips carry the run forward at ${hips(c).velocity.z} m/s`)
  run(c, 0.4)
  assert.ok(hips(c).position.z - z0 > 1, `tumbled ${hips(c).position.z - z0} m forward`)
  c.dispose()
})

test('a softer hit makes it flinch without leaving animation, then it runs on', () => {
  const c = runner()
  run(c, 1)
  c.hit({ body: 'chest', impulse: new Vector3(0, 0, -5), speed: 5 })
  c.update(DT)
  assert.equal(c.mode, 'animated')
  assert.equal(c.state, 'flinch')
  assert.equal(c.vars.health, 95)
  run(c, 1)
  assert.equal(c.state, 'locomotion')
  c.dispose()
})

test('a knocked-down ragdoll settles, gets up blending from where it lies, and walks on', () => {
  const c = runner({ speed: 1.4 })
  run(c, 1)
  c.hit({ body: 'chest', impulse: new Vector3(0, 0, -20), speed: 15 })
  const states: string[] = []
  let before: Vector3 | null = null
  let jump = 0
  for (let i = 0; i < 12 / DT; i++) {
    const was = c.mode
    const head = c.ragdoll.sim.bodies.find((b) => b.name === 'head')!.position.clone()
    c.update(DT)
    if (states.at(-1) !== c.state) states.push(c.state)
    if (was === 'ragdoll' && c.mode === 'animated') {
      before = head
      jump = c.ragdoll.sim.bodies.find((b) => b.name === 'head')!.position.distanceTo(head)
    }
  }
  assert.ok(before, 'it got up')
  assert.ok(jump < 0.05, `the head moved ${jump} m in the frame it got up: the get-up blends from the ragdoll pose`)
  assert.deepEqual(states.slice(0, 1), ['protect'])
  assert.ok(
    states.includes('getUpBack') || states.includes('getUpFront'),
    `got up through a get-up clip: ${states.join(' → ')}`
  )
  assert.equal(states.at(-1), 'locomotion')
  assert.equal(c.mode, 'animated')
  assert.ok(c.vars.velocity > 1, 'walking again')
  c.dispose()
})

test('walking off a 5 m ledge falls, and the fall trigger drops it into a ragdoll', () => {
  const c = runner({ speed: 1.4 }, (_x, z) => (z < 2 ? 0 : -5))
  let airborne = false
  for (let i = 0; i < 4 / DT && c.mode === 'animated'; i++) {
    c.update(DT)
    airborne ||= c.vars.grounded === 0
  }
  assert.ok(airborne)
  assert.equal(c.mode, 'ragdoll')
  assert.equal(c.lastTrigger, 'fall')
  assert.ok(c.position.y < 0 && hips(c).position.y > -4, 'caught mid-fall, above the lower ground')
  c.dispose()
})

test('turn on the spot plays the turn state, and steering back out returns to locomotion', () => {
  const c = runner({ speed: 0, turn: 1.5 })
  run(c, 0.5)
  assert.equal(c.state, 'turn')
  assert.ok(c.heading > 0.5)
  c.setParam('speed', 1.4)
  run(c, 0.5)
  assert.equal(c.state, 'locomotion')
  c.dispose()
})

test('the same inputs give bit-identical bodies', () => {
  const play = () => {
    const c = runner({ turn: 0.4 })
    for (let i = 0; i < 360; i++) {
      if (i === 90) c.hit({ body: 'leftUpperArm', impulse: new Vector3(-8, 2, 1), speed: 14 })
      c.update(DT)
    }
    const out = c.ragdoll.sim.bodies.map((b) => [...b.position.toArray(), ...b.quaternion.toArray()])
    c.dispose()
    return out
  }
  assert.deepEqual(play(), play())
})

test('unposed, a character still steps its triggers, root and graph but leaves its bodies alone', () => {
  const posed = runner({ turn: 0.3 })
  const bare = runner({ turn: 0.3 })
  bare.posed = false
  const before = hips(bare).position.clone()
  run(posed, 1)
  run(bare, 1)
  assert.deepEqual(bare.position.toArray(), posed.position.toArray(), 'the root moves the same')
  assert.equal(bare.heading, posed.heading)
  assert.deepEqual(bare.samples(), posed.samples(), 'the graph plays the same clips at the same phases')
  assert.deepEqual(hips(bare).position.toArray(), before.toArray(), 'no pose, no ragdoll placement')
  bare.posed = true
  const body = (c: Character) => c.ragdoll.sim.bodies.map((b) => [...b.position.toArray(), ...b.quaternion.toArray()])
  assert.deepEqual(body(bare), body(posed), 'posing again puts the body where it would have been, at once')
  // A hit while unposed still knocks it down, from the pose it would be drawn in.
  bare.posed = false
  run(bare, 0.2)
  bare.hit({ body: 'chest', impulse: new Vector3(0, 2, -14), speed: 14 })
  bare.update(DT)
  assert.equal(bare.mode, 'ragdoll')
  assert.ok(hips(bare).position.distanceTo(bare.position) < 1.2, 'the ragdoll starts where the character stands')
  posed.dispose()
  bare.dispose()
})

test('events, nearby objects and live options', () => {
  const c = new Character({
    triggers: [
      {
        name: 'fire',
        once: true,
        when: { near: { tag: 'fire', radius: 3 } },
        do: [{ emit: 'hot' }, { setVar: { name: 'fear', value: 1 } }]
      }
    ]
  })
  let heard = 0
  const off = c.on('hot', () => heard++)
  c.objects.push({ tag: 'fire', position: [2, 0, 0] })
  run(c, 0.2)
  assert.equal(heard, 1)
  assert.equal(c.vars.fear, 1)
  off()
  // set() writes only the variables that changed, and rejects triggers the grammar doesn't know.
  c.vars.health = 50
  c.set({ vars: { speed: 2, turn: 0, health: 100 } })
  assert.equal(c.vars.speed, 2)
  assert.equal(c.vars.health, 50)
  assert.throws(() => c.set({ triggers: [{ name: 'bad', when: { teleport: {} } as never, do: [] }] }), /teleport/)
  assert.throws(
    () =>
      c.set({
        graph: { ...DEFAULT_CHARACTER.graph, states: { ...DEFAULT_CHARACTER.graph.states, x: { clip: 'nope' } } }
      }),
    /nope/
  )
  assert.equal(c.options.triggers[0].name, 'fire', 'a rejected set changes nothing')
  c.dispose()
})

test('the physics feeds the triggers: a knocked-down ragdoll hears the ground and the crate it lands on', () => {
  const colliders = new ColliderSet()
  colliders.add({ shape: 'box', center: [0, 0.3, 3.6], size: [3, 0.6, 1], tag: 'crate' })
  const c = new Character(
    {
      vars: { ...DEFAULT_CHARACTER.vars, speed: 4.5 },
      triggers: [
        ...DEFAULT_CHARACTER.triggers,
        { name: 'ground', when: { contact: { tag: 'ground' } }, do: [{ addVar: { name: 'ground', value: 1 } }] },
        {
          name: 'crate',
          when: { impact: { tag: 'crate', minSpeed: 1 } },
          do: [{ addVar: { name: 'crate', value: 1 } }]
        }
      ]
    },
    { terrain: () => 0, colliders }
  )
  run(c, 0.8)
  assert.ok(c.position.z < 2.5, `ran to ${c.position.z} m`)
  c.hit({ body: 'chest', impulse: new Vector3(0, 0, 10), speed: 12 })
  run(c, 2)
  assert.equal(c.mode, 'ragdoll')
  assert.ok(c.vars.ground > 0, 'contact with the ground')
  assert.ok(c.vars.crate > 0, 'an impact on the crate')
  assert.ok(Math.max(...c.ragdoll.sim.bodies.map((b) => b.position.z)) < 4.1, 'it did not pass through the crate')
  c.dispose()
})

test('in a world, a ragdoll thrown into a standing character knocks it down through its triggers', () => {
  const world = new RagdollWorld()
  const c = new Character({}, { terrain: () => 0 })
  c.ragdoll.sim.tag = 'hero'
  world.add(c.ragdoll.sim)
  const thrown = new RagdollSim(createHumanoid(), { strength: 0 }, () => 0)
  thrown.tag = 'body'
  thrown.place(
    new Vector3(-1.2, 1.1, 0),
    new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -1.2),
    undefined,
    new Vector3(13, 0, 0)
  )
  world.add(thrown)
  assert.equal(c.ragdoll.sim.kinematic, true, 'an animated character is a kinematic obstacle')
  const heard: string[] = []
  for (let i = 0; i < 60 && c.mode === 'animated'; i++) {
    c.update(DT)
    world.step(DT)
    for (const e of thrown.drainContacts()) heard.push(e.tag)
  }
  assert.equal(c.mode, 'ragdoll')
  assert.equal(c.lastTrigger, 'knockdown')
  assert.equal(c.ragdoll.sim.kinematic, false, 'a ragdolled character is simulated')
  assert.ok(heard.includes('hero'), `the thrown one heard ${[...new Set(heard)]}`)
  // In the world, the world steps the physics; the character only reads it.
  const t = c.ragdoll.sim.time
  c.update(DT)
  assert.equal(c.ragdoll.sim.time, t)
  world.step(DT)
  assert.ok(c.ragdoll.sim.time > t)
  c.dispose()
})

test('hit() stays a manual path next to the physics contacts', () => {
  const c = runner()
  run(c, 0.5)
  c.hit({ body: 'head', speed: 4, tag: 'snowball' })
  c.update(DT)
  assert.equal(c.state, 'flinch', 'a manual hit with no impulse still triggers')
  c.dispose()
})

test('Character forwards appearance options to its owned ragdoll live', () => {
  const c = new Character({ appearance: { outfit: 'knight', seed: 12, hair: 'cropped' } })
  assert.equal(c.ragdoll.options.appearance.outfit, 'knight')
  assert.equal(c.ragdoll.options.appearance.seed, 12)
  c.set({ appearance: { outfit: 'capsules', seed: 12, hair: 'cropped' } })
  assert.equal(c.ragdoll.options.appearance.outfit, 'capsules')
  c.dispose()
})
