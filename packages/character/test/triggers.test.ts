import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chance,
  createMemory,
  evaluate,
  runTriggers,
  validateTriggers,
  type Condition,
  type Trigger,
  type TriggerContext
} from '../src/triggers.ts'

/** A context where nothing is happening: standing idle on flat ground. */
function ctx(over: Partial<TriggerContext> = {}): TriggerContext {
  return {
    vars: { health: 100 },
    state: 'locomotion',
    timeInState: 1,
    mode: 'animated',
    ragdollTime: 0,
    settledFor: 0,
    fallHeight: 0,
    slope: 0,
    position: { x: 0, y: 0, z: 0 },
    objects: [],
    hits: [],
    seed: 1,
    tick: 0,
    ...over
  }
}

const hit = (body: string, impulse: number, speed: number, tag = '') => ({ body, impulse, speed, tag })

test('impact: thresholds on impulse and speed, filtered by body and tag', () => {
  const hits = [hit('chest', 50, 12, 'ball')]
  assert.equal(evaluate({ impact: { minSpeed: 10 } }, ctx({ hits })), true)
  assert.equal(evaluate({ impact: { minSpeed: 13 } }, ctx({ hits })), false)
  assert.equal(evaluate({ impact: { minImpulse: 40 } }, ctx({ hits })), true)
  assert.equal(evaluate({ impact: { minImpulse: 60 } }, ctx({ hits })), false)
  assert.equal(evaluate({ impact: { minSpeed: 10, bones: ['head', 'chest'] } }, ctx({ hits })), true)
  assert.equal(evaluate({ impact: { minSpeed: 10, bones: ['leftFoot'] } }, ctx({ hits })), false)
  assert.equal(evaluate({ impact: { minSpeed: 10, tag: 'ball' } }, ctx({ hits })), true)
  assert.equal(evaluate({ impact: { minSpeed: 10, tag: 'car' } }, ctx({ hits })), false)
  assert.equal(evaluate({ impact: { minSpeed: 1 } }, ctx()), false, 'no hits this tick')
  // Both thresholds must hold on the same hit.
  const two = [hit('chest', 100, 2), hit('head', 5, 20)]
  assert.equal(evaluate({ impact: { minImpulse: 50, minSpeed: 10 } }, ctx({ hits: two })), false)
})

test('contact: any hit from a tag on the listed bodies, whatever its size', () => {
  const hits = [hit('leftFoot', 0, 0, 'water')]
  assert.equal(evaluate({ contact: { tag: 'water' } }, ctx({ hits })), true)
  assert.equal(evaluate({ contact: { tag: 'lava' } }, ctx({ hits })), false)
  assert.equal(evaluate({ contact: { tag: 'water', bones: ['rightFoot'] } }, ctx({ hits })), false)
})

test('fall, slope, near, timeInState, state, var', () => {
  assert.equal(evaluate({ fall: { minHeight: 2 } }, ctx({ fallHeight: 2.5 })), true)
  assert.equal(evaluate({ fall: { minHeight: 2 } }, ctx({ fallHeight: 1 })), false)
  assert.equal(evaluate({ slope: { minDeg: 30 } }, ctx({ slope: 35 })), true)
  assert.equal(evaluate({ slope: { minDeg: 30 } }, ctx({ slope: 10 })), false)
  const objects = [{ tag: 'fire', position: [3, 0, 4] as [number, number, number] }]
  assert.equal(evaluate({ near: { tag: 'fire', radius: 5 } }, ctx({ objects })), true)
  assert.equal(evaluate({ near: { tag: 'fire', radius: 4.9 } }, ctx({ objects })), false)
  assert.equal(evaluate({ near: { tag: 'ice', radius: 50 } }, ctx({ objects })), false)
  assert.equal(evaluate({ timeInState: { min: 0.5 } }, ctx({ timeInState: 1 })), true)
  assert.equal(evaluate({ timeInState: { min: 0.5, max: 0.8 } }, ctx({ timeInState: 1 })), false)
  assert.equal(evaluate({ state: ['turn', 'locomotion'] }, ctx()), true)
  assert.equal(evaluate({ state: ['turn'] }, ctx()), false)
  for (const [op, value, want] of [
    ['<', 101, true],
    ['<', 100, false],
    ['<=', 100, true],
    ['>', 99, true],
    ['>=', 100, true],
    ['==', 100, true],
    ['!=', 100, false]
  ] as const)
    assert.equal(evaluate({ var: { name: 'health', op, value } }, ctx()), want, `health ${op} ${value}`)
  assert.equal(evaluate({ var: { name: 'fear', op: '==', value: 0 } }, ctx()), true, 'unset variables read 0')
})

test('ragdoll: in ragdoll mode, optionally settled for a while', () => {
  assert.equal(evaluate({ ragdoll: {} }, ctx()), false)
  assert.equal(evaluate({ ragdoll: {} }, ctx({ mode: 'ragdoll' })), true)
  assert.equal(evaluate({ ragdoll: { settled: true } }, ctx({ mode: 'ragdoll' })), false)
  assert.equal(evaluate({ ragdoll: { settled: true, minTime: 1 } }, ctx({ mode: 'ragdoll', settledFor: 0.5 })), false)
  assert.equal(evaluate({ ragdoll: { settled: true, minTime: 1 } }, ctx({ mode: 'ragdoll', settledFor: 1.2 })), true)
  assert.equal(evaluate({ ragdoll: { settled: false } }, ctx({ mode: 'ragdoll', settledFor: 1 })), false)
  assert.equal(evaluate({ ragdoll: { minTime: 2 } }, ctx({ mode: 'ragdoll', ragdollTime: 2.5 })), true)
})

test('all, any and not combine', () => {
  const yes: Condition = { state: ['locomotion'] }
  const no: Condition = { state: ['turn'] }
  assert.equal(evaluate({ all: [yes, yes] }, ctx()), true)
  assert.equal(evaluate({ all: [yes, no] }, ctx()), false)
  assert.equal(evaluate({ any: [no, yes] }, ctx()), true)
  assert.equal(evaluate({ any: [no, no] }, ctx()), false)
  assert.equal(evaluate({ not: no }, ctx()), true)
  assert.equal(evaluate({ all: [] }, ctx()), true)
  assert.equal(evaluate({ any: [] }, ctx()), false)
})

test('chance: seeded, the same draws for the same seed and tick, near the asked rate', () => {
  assert.equal(chance(7, 3, 100), chance(7, 3, 100))
  assert.notEqual(chance(7, 3, 100), chance(8, 3, 100))
  assert.notEqual(chance(7, 3, 100), chance(7, 4, 100))
  assert.notEqual(chance(7, 3, 100), chance(7, 3, 101))
  let n = 0
  for (let tick = 0; tick < 20000; tick++) {
    const u = chance(1, 0, tick)
    assert.ok(u >= 0 && u < 1)
    if (evaluate({ chance: 0.25 }, ctx({ tick }))) n++
  }
  assert.ok(Math.abs(n / 20000 - 0.25) < 0.015, `fired ${n / 200}% of ticks`)
  // Two chance conditions in one rule draw independently.
  let both = 0
  for (let tick = 0; tick < 20000; tick++)
    if (evaluate({ all: [{ chance: 0.5 }, { chance: 0.5 }] }, ctx({ tick }))) both++
  assert.ok(Math.abs(both / 20000 - 0.25) < 0.015, `both fired ${both / 200}% of ticks`)
})

const T = (name: string, when: Condition, actions: Trigger['do'], extra: Partial<Trigger> = {}): Trigger => ({
  name,
  when,
  do: actions,
  ...extra
})

test('runTriggers: highest priority wins state changes, every trigger runs its variables and events', () => {
  const triggers = [
    T('stagger', { impact: { minSpeed: 3 } }, [{ setState: 'flinch' }, { addVar: { name: 'health', value: -10 } }], {
      priority: 5
    }),
    T(
      'knockdown',
      { impact: { minSpeed: 10 } },
      [{ ragdoll: { mode: 'powered', strength: 'writhe', target: 'protect' } }, { emit: 'down' }],
      { priority: 10 }
    )
  ]
  const memory = createMemory(triggers)
  const soft = runTriggers(triggers, ctx({ hits: [hit('chest', 6, 6)] }), memory, 0)
  assert.deepEqual(soft.fired, ['stagger'])
  assert.deepEqual(soft.actions, [{ setState: 'flinch' }, { addVar: { name: 'health', value: -10 } }])
  const hard = runTriggers(triggers, ctx({ hits: [hit('chest', 16, 16)] }), memory, 1)
  assert.deepEqual(hard.fired, ['knockdown', 'stagger'])
  assert.deepEqual(hard.actions, [
    { ragdoll: { mode: 'powered', strength: 'writhe', target: 'protect' } },
    { emit: 'down' },
    { addVar: { name: 'health', value: -10 } }
  ])
})

test('runTriggers: equal priorities keep list order; cooldown and once hold triggers back', () => {
  const triggers = [
    T('a', { state: ['locomotion'] }, [{ setState: 'a' }], { cooldown: 1 }),
    T('b', { state: ['locomotion'] }, [{ setState: 'b' }, { setVar: { name: 'x', value: 1 } }], { once: true })
  ]
  const memory = createMemory(triggers)
  const first = runTriggers(triggers, ctx(), memory, 0)
  assert.deepEqual(first.fired, ['a', 'b'])
  assert.deepEqual(first.actions, [{ setState: 'a' }, { setVar: { name: 'x', value: 1 } }])
  assert.deepEqual(runTriggers(triggers, ctx(), memory, 0.5).fired, [], 'a cools down, b fired once')
  assert.deepEqual(runTriggers(triggers, ctx(), memory, 1).fired, ['a'])
})

test('validateTriggers: rejects unknown conditions and actions, accepts the grammar', () => {
  const good: Trigger[] = [
    T(
      'all',
      {
        all: [
          { any: [{ impact: { minImpulse: 1 } }, { contact: { tag: 'x' } }, { fall: { minHeight: 1 } }] },
          { not: { slope: { minDeg: 30 } } },
          { near: { tag: 'x', radius: 1 } },
          { timeInState: { min: 1 } },
          { state: ['a'] },
          { ragdoll: { settled: true } },
          { var: { name: 'x', op: '<', value: 1 } },
          { chance: 0.5 }
        ]
      },
      [
        { setState: 'a' },
        { ragdoll: { mode: 'limp' } },
        { motorStrength: { curve: 'brace', bones: ['chest'] } },
        { getUp: { blend: 0.3 } },
        { setVar: { name: 'x', value: 1 } },
        { addVar: { name: 'x', value: 1 } },
        { emit: 'e' }
      ]
    )
  ]
  assert.doesNotThrow(() => validateTriggers(good, ['a', 'getUpBack', 'getUpFront']))
  assert.throws(() => validateTriggers([T('x', { balanceLost: {} } as unknown as Condition, [])]), /balanceLost/)
  assert.throws(() => validateTriggers([T('x', { all: [{ nope: 1 } as unknown as Condition] }, [])]), /nope/)
  assert.throws(
    () => validateTriggers([T('x', { state: ['a'], chance: 1 } as unknown as Condition, [])]),
    /one condition/
  )
  assert.throws(() => validateTriggers([T('x', { state: ['a'] }, [{ explode: 1 } as never])]), /explode/)
  assert.throws(() => validateTriggers([T('x', { state: ['a'] }, [{ setState: 'missing' }])], ['a']), /missing/)
  assert.throws(
    () => validateTriggers([T('x', { state: ['a'] }, [{ ragdoll: { mode: 'floppy' as 'limp' } }])], ['a']),
    /floppy/
  )
})
