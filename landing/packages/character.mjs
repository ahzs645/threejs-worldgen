// Lander data for threejs-character. Schema and conventions: see landing/build.mjs and landing/packages/grass.mjs.
export default {
  short: 'character',
  name: 'threejs-character',
  status: 'live',
  accent: '#5b3a8a',
  icon: '<circle cx="19.5" cy="5" r="3.4" fill="currentColor"/><path d="M17.5 10.5 14.5 19l5 4v6.5M14.5 19l-6 7M16.5 12.5l6.5 4M16.5 12.5 10 14" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>',
  title: 'threejs-character · Animation states, triggers and ragdoll blending for three.js and React Three Fiber',
  description:
    'Animated characters for three.js and React Three Fiber: a state machine with crossfades and a speed blend tree, JSON triggers, and powered-ragdoll knock-downs that get up again.',
  pitch:
    'Animated characters: a state machine and blend tree, JSON triggers, and ragdoll knock-downs that get up again.',
  label: 'WebGPU · three.js · React Three Fiber',
  headline: 'Knock it down, <em>it gets up.</em>',
  lede: 'Clips are the states of a graph that crossfade when their conditions hold, and a blend tree mixes idle, walk and run by ground speed. JSON triggers change state or hand the body to a <a href="../ragdoll/">threejs-ragdoll</a> powered ragdoll, which keeps the momentum of the run and gets up again from the pose it lies in.',
  hero: {
    img: 'character/hero.jpg',
    alt: 'A wooden-mannequin character striding across a grassy plain under a blue sky'
  },
  thumb: 'character/thumb.jpg',
  thumbAlt: 'A running character knocked off its feet by a red ball, mid-tumble',
  demos: [
    { label: 'three.js demo', href: 'character/vanilla/character.html' },
    { label: 'React Three Fiber demo', href: 'character/react/character-r3f.html' }
  ],
  stats: [
    ['8', 'procedural clips'],
    ['10', 'trigger conditions'],
    ['7', 'trigger actions'],
    ['1', 'draw call per character']
  ],
  install: 'npm i threejs-character threejs-ragdoll three',
  code: {
    heading: 'Steer it with <em>two numbers.</em>',
    intro:
      'Set <code>speed</code> and <code>turn</code> and the blend tree runs, walks and turns. Hits come from the physics or from <code>hit()</code>, and the triggers decide what each one does. Every option is plain JSON and live.',
    three: {
      src: `
import { Vector3 } from 'three/webgpu'
import { Character } from 'threejs-character'

const hero = new Character({ vars: { speed: 3, turn: 0.4, health: 100 } }, { terrain: heightFn })
scene.add(hero.object)
hero.place(new Vector3(0, 0, 0), 0)

renderer.setAnimationLoop(() => {
  hero.update(clock.getDelta()) // triggers, then the graph (animated) or the ragdoll
  renderer.render(scene, camera)
})

hero.setParam('speed', 1.4) // walk; the blend tree follows the ground speed
hero.hit({ body: 'chest', impulse: new Vector3(0, 0, -40), speed: 14, tag: 'ball' }) // knock-down
hero.on('recovered', () => console.log('back on its feet'))`
    },
    r3f: {
      src: `
import { Character, type CharacterImpl } from 'threejs-character/react'

function Runner({ heightFn }) {
  const [hero, setHero] = useState<CharacterImpl | null>(null)
  return (
    <Character
      ref={setHero}
      terrain={heightFn}
      vars={{ speed: 3, turn: 0.4, health: 100 }}
      ragdoll={{ height: 1.8 }}
    />
  )
}`
    }
  },
  features: {
    heading: 'Animation that <em>takes a hit.</em>',
    intro:
      'Everything below is in the package and in the sandbox, where balls fly at a character running a circle: fast ones knock it down, slow ones make it flinch, and every state, transition and trigger threshold is in the panel.',
    rows: [
      {
        title: 'A state machine with a blend tree',
        sub: 'Crossfades, exit times and phase sync.',
        wide: true,
        body: 'States play a clip or a blend tree at a rate, with a root speed and turn. Transitions fire on conditions, after an exit time, with interruptible crossfades, and keep walk and run on one shared phase so the feet never skip. The clips are procedural keyframes of joint angles, sampled into ragdoll poses.',
        chips: ['idle', 'walk', 'run', 'turn', 'flinch', 'protect', 'getUpBack', 'getUpFront'],
        media: {
          img: 'character/walk.jpg',
          alt: 'A character mid-stride, arms swinging, its shadow long on the grass'
        }
      },
      {
        title: 'JSON triggers',
        sub: 'When this, do that.',
        body: 'A trigger is <code>{ name, when, do, priority?, cooldown?, once? }</code>. Conditions (<code>impact</code>, <code>contact</code>, <code>fall</code>, <code>slope</code>, <code>near</code>, <code>timeInState</code>, <code>state</code>, <code>ragdoll</code>, <code>var</code>, <code>chance</code>) combine with <code>all</code>, <code>any</code> and <code>not</code>; actions set a state, drop it into a ragdoll, change motor strength, get up, set variables or emit events.',
        media: {
          img: 'character/thumb.jpg',
          alt: 'A red ball hitting a running character, which tips over into a ragdoll'
        }
      },
      {
        title: 'Knock-downs keep their momentum',
        sub: 'From animation to powered ragdoll.',
        body: 'A hit at 10 m/s or more hands the body to the ragdoll with the velocity of the run. Its motors chase a protective curl on the <code>writhe</code> strength curve, so it tumbles on and covers up instead of going limp. Softer hits make it flinch, and a 2.5 m fall knocks it down too.',
        media: {
          img: 'character/protect.jpg',
          alt: 'A knocked-down character curled on the grass, arms over its head'
        }
      },
      {
        title: 'Getting up again',
        sub: 'Blended from the pose it lies in.',
        body: 'Once the ragdoll has settled for a second, the character picks the get-up for the side it lies on (back or front), lines the clip up with the body, and blends out of the frozen ragdoll pose into it. Then it runs on.',
        media: {
          img: 'character/getup.jpg',
          alt: 'A character pushing itself up off the grass after being knocked down, balls lying nearby'
        }
      },
      {
        title: 'Deterministic, one draw call',
        sub: 'Seeded chance, bit-identical bodies.',
        body: "No <code>Math.random</code>: <code>chance</code> draws come from the seed, the trigger and the step, so the same inputs give bit-identical bodies. The ragdoll's 15 capsules draw the character in both modes, in one draw call.",
        media: {
          img: 'character/hero.jpg',
          alt: 'A character striding across a grassy plain'
        }
      },
      {
        title: 'Skinned meshes and partial ragdolls',
        sub: 'Retargeting, foot IK, one limp arm.',
        planned: true,
        body: 'Today the clips drive the 15 ragdoll bodies. Next: a bone map to skinned (Mixamo) skeletons with foot IK and retargeting, and partial ragdolls (one arm limp while the legs run), which need a per-body kinematic mode in threejs-ragdoll.'
      }
    ]
  },
  final: {
    heading: 'Throw <em>the first ball.</em>',
    text: 'Knock the character down in the live sandbox, tune its triggers and get-ups as it runs, or read the API reference.'
  }
}
