import { DEFAULT_APPEARANCE, type AppearanceOptions } from 'threejs-ragdoll'
import type { GraphOptions } from './graph.ts'
import { CLIPS, type Clip } from './pose.ts'
import type { Trigger } from './triggers.ts'

/**
 * Every setting of a {@link Character}, as plain JSON: the animation graph, the triggers, the clips and the
 * variables it starts with, plus how its root moves. All of it can change at any time through `set()`.
 */
export interface CharacterOptions {
  /** Seed of the `chance` conditions' draws. */
  seed: number
  /** Procedural human body and fantasy outfit appearance (or `'capsules'` debug mode). */
  appearance: AppearanceOptions
  /** How fast the ground speed follows the asked-for `speed` variable, m/s². */
  acceleration: number
  /** Gravity on the root while airborne (off a ledge), m/s² (negative is down). */
  gravity: number
  /** Largest drop in the ground the root steps down without leaving it, metres. */
  stepDown: number
  /** Seconds in ragdoll mode after which it counts as settled even if it still twitches. */
  maxRagdollTime: number
  /**
   * Variables the character starts with. `speed` (m/s) and `turn` (rad/s, positive turns left) steer it; the rest are
   * yours (`health`). It adds `velocity`, `turnRate` and `grounded` itself. Changing one here writes it.
   */
  vars: Record<string, number>
  /** The animation graph: states, transitions and crossfades. */
  graph: GraphOptions
  /** Trigger rules: environmental and personal reasons to change state or go ragdoll. */
  triggers: Trigger[]
  /** Clips by name; the graph's states play them. Default: the built-in {@link CLIPS}. */
  clips: Record<string, Clip>
}

const states = ['locomotion', 'turn', 'flinch']

/**
 * The default {@link CharacterOptions}: a locomotion blend tree (idle, walk, run by ground speed) with turning on the
 * spot, and triggers that make a hit at 10 m/s or more knock the character down into a powered ragdoll curling up to
 * protect itself, a softer hit make it flinch, a 2.5 m fall knock it down too, and a settled ragdoll get up again.
 */
export const DEFAULT_CHARACTER: CharacterOptions = {
  seed: 1,
  appearance: { ...DEFAULT_APPEARANCE },
  acceleration: 6,
  gravity: -9.81,
  stepDown: 0.3,
  maxRagdollTime: 6,
  vars: { speed: 0, turn: 0, health: 100 },
  graph: {
    initial: 'locomotion',
    crossfade: 0.25,
    states: {
      locomotion: {
        blend: {
          param: 'velocity',
          motions: [
            ['idle', 0],
            ['walk', 1.4],
            ['run', 4.5]
          ]
        },
        rate: 1,
        speed: 1,
        turn: 1
      },
      turn: { clip: 'turn', rate: 1, speed: 0, turn: 1 },
      flinch: { clip: 'flinch', rate: 1, speed: 0.5, turn: 0 },
      protect: { clip: 'protect', rate: 1, speed: 0, turn: 0 },
      getUpBack: { clip: 'getUpBack', rate: 1, speed: 0, turn: 0 },
      getUpFront: { clip: 'getUpFront', rate: 1, speed: 0, turn: 0 }
    },
    transitions: [
      {
        from: 'locomotion',
        to: 'turn',
        when: {
          all: [
            { var: { name: 'speed', op: '<', value: 0.3 } },
            { var: { name: 'velocity', op: '<', value: 0.5 } },
            { var: { name: 'turnRate', op: '>', value: 0.8 } }
          ]
        },
        duration: 0.2,
        sync: 'none'
      },
      {
        from: 'turn',
        to: 'locomotion',
        when: {
          any: [{ var: { name: 'speed', op: '>=', value: 0.3 } }, { var: { name: 'turnRate', op: '<', value: 0.4 } }]
        },
        duration: 0.2,
        sync: 'none'
      },
      { from: 'flinch', to: 'locomotion', exitTime: 0.9, duration: 0.2, sync: 'none' },
      { from: 'getUpBack', to: 'locomotion', exitTime: 0.85, duration: 0.3, sync: 'none' },
      { from: 'getUpFront', to: 'locomotion', exitTime: 0.85, duration: 0.3, sync: 'none' }
    ]
  },
  triggers: [
    {
      name: 'knockdown',
      priority: 10,
      cooldown: 0,
      once: false,
      when: { all: [{ state: states }, { impact: { minSpeed: 10, minImpulse: 0, tag: '' } }] },
      do: [
        { ragdoll: { mode: 'powered', strength: 'writhe', target: 'protect' } },
        { addVar: { name: 'health', value: -35 } }
      ]
    },
    {
      name: 'stagger',
      priority: 5,
      cooldown: 0.5,
      once: false,
      when: { all: [{ state: states }, { impact: { minSpeed: 3, minImpulse: 0, tag: '' } }] },
      do: [{ setState: 'flinch' }, { addVar: { name: 'health', value: -5 } }]
    },
    {
      name: 'fall',
      priority: 8,
      cooldown: 0,
      once: false,
      when: { fall: { minHeight: 2.5 } },
      do: [{ ragdoll: { mode: 'powered', strength: 'stunned', target: 'protect' } }]
    },
    {
      name: 'getUp',
      priority: 1,
      cooldown: 0,
      once: false,
      when: {
        all: [{ ragdoll: { settled: true, minTime: 1 } }, { var: { name: 'health', op: '>', value: 0 } }]
      },
      do: [{ getUp: { blend: 0.35, back: 'getUpBack', front: 'getUpFront' } }]
    },
    {
      name: 'recover',
      priority: 0,
      cooldown: 0,
      once: false,
      when: {
        all: [{ ragdoll: { settled: true, minTime: 4 } }, { var: { name: 'health', op: '<=', value: 0 } }]
      },
      do: [{ setVar: { name: 'health', value: 100 } }, { emit: 'recovered' }]
    }
  ],
  clips: CLIPS
}
