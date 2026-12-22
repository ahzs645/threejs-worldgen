// Lander data for threejs-ragdoll. Schema and conventions: see landing/build.mjs and landing/packages/grass.mjs.
export default {
  short: 'ragdoll',
  name: 'threejs-ragdoll',
  status: 'live',
  accent: '#8a5a24',
  icon: '<circle cx="16" cy="5" r="3.4" fill="currentColor"/><path d="M16 10.5v8.5M16 12.5 8.5 7M16 12.5l7.5-3.5M16 19l-6.5 8.5M16 19l7 7" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/>',
  title: 'threejs-ragdoll · Powered ragdolls with joint limits for three.js and React Three Fiber',
  description:
    'Powered ragdolls for three.js and React Three Fiber: a 15-capsule humanoid on 14 anatomical swing-twist joints, motors that chase a pose, contacts and piles, in one draw call.',
  pitch: 'Powered ragdolls: anatomical joint limits, and motors whose strength decides how much of a pose they reach.',
  label: 'WebGPU · three.js · React Three Fiber',
  headline: 'Fall down, <em>get a grip.</em>',
  lede: 'A humanoid of 15 capsules on 14 joints with anatomical limits. Every joint has a motor that chases a target pose, and <code>strength</code> decides how much of it they reach: 0 is a limp ragdoll, 1 plays the pose through physics, anything between gives in part of the way.',
  hero: {
    img: 'ragdoll/hero.jpg',
    alt: 'A wooden-mannequin ragdoll lying curled up on its side on a grassy plain after a fall'
  },
  thumb: 'ragdoll/thumb.jpg',
  thumbAlt: 'A ragdoll tumbling through the air in a tuck, knees up and arms over its head',
  demos: [
    { label: 'three.js demo', href: 'ragdoll/vanilla/ragdoll.html' },
    { label: 'React Three Fiber demo', href: 'ragdoll/react/ragdoll-r3f.html' }
  ],
  stats: [
    ['15', 'capsule bodies'],
    ['14', 'joints with anatomical limits'],
    ['1', 'draw call'],
    ['0', 'dependencies beyond three.js']
  ],
  install: 'npm i threejs-ragdoll three',
  code: {
    heading: 'Drop it, <em>hit it, tune it.</em>',
    intro:
      'Give it the ground as a height function or a mesh, pick a target pose and a strength, and call <code>update</code> every frame. It steps a small deterministic XPBD solver at a fixed rate on the CPU.',
    three: {
      src: `
import { Quaternion, Vector3 } from 'three/webgpu'
import { Ragdoll, poseFromAngles } from 'threejs-ragdoll'

const ragdoll = new Ragdoll({ strength: 0.6 }, { terrain: heightFn }) // or a terrain mesh
scene.add(ragdoll.object)

// Drop it from 3 m, tumbling, curled up: knees and hips bent, arms over the head.
const tuck = poseFromAngles(ragdoll.sim.desc, {
  leftHip: [-95, 0, 0], rightHip: [-95, 0, 0], leftKnee: [120, 0, 0], rightKnee: [120, 0, 0],
})
ragdoll.setTarget(tuck)
ragdoll.setStrength('brace') // 0.3, rising to 0.8 within 0.15 s
ragdoll.place(new Vector3(0, 3, 0), new Quaternion(), tuck)

renderer.setAnimationLoop(() => {
  ragdoll.update(clock.getDelta()) // fixed physics steps, then the capsules move
  renderer.render(scene, camera)
})
ragdoll.applyImpulse('chest', new Vector3(0, 60, 160), chestPosition) // hit it`
    },
    r3f: {
      src: `
import { Ragdoll, type RagdollImpl } from 'threejs-ragdoll/react'

function Faller({ heightFn, tuck }) {
  const [ragdoll, setRagdoll] = useState<RagdollImpl | null>(null)
  return (
    <Ragdoll
      ref={setRagdoll}
      terrain={heightFn}  // a mesh, a ref to one or (x, z) => y
      strength={0.4}
      target={tuck}
    />
  )
}`
    }
  },
  features: {
    heading: 'Physics that <em>holds a pose.</em>',
    intro:
      'Everything below is in the package and in the sandbox: drop it in any pose and strength curve, shove its chest, narrow its joints, and watch which ones hit their limits.',
    rows: [
      {
        title: 'Anatomical joint limits',
        sub: 'Swing-twist cones and hinges.',
        wide: true,
        body: 'Each joint swings inside an elliptical cone whose centre may sit off zero, so a hip can flex 110° and extend 20°, and twists on its own range. Knees and elbows are hinges. Ranges of motion follow AAOS tables and segment masses follow Winter; <code>limitScale</code> narrows every range at once, and <code>debugLimits</code> paints a body red while its joint is on a limit.',
        chips: ['Lumbar', 'Thoracic', 'Lower neck', 'Upper neck', 'Shoulders', 'Elbows', 'Hips', 'Knees', 'Ankles'],
        media: {
          img: 'ragdoll/limits.jpg',
          alt: 'A ragdoll lying spread-eagled with half-range joints, its forearms and shins drawn red where they sit on their limits'
        }
      },
      {
        title: 'Motors with a strength',
        sub: 'From limp to fully posed.',
        body: "A motor pulls each body towards its target, stiff as <code>strength · (2π · motorFrequency)² · I</code>, and never pushes harder than the joint's peak torque. A weak one holds part of a pose against gravity; a blocked one keeps pushing on what blocks it instead of passing through. Strength curves (<code>limp</code>, <code>stunned</code>, <code>writhe</code>, <code>brace</code>, <code>full</code>) change it over time.",
        media: {
          img: 'ragdoll/land.jpg',
          alt: 'A ragdoll sitting up just after landing, knees drawn in and hands over its head'
        }
      },
      {
        title: 'Falls that tumble',
        sub: 'Seeded drops, real momentum.',
        body: '<code>place</code> puts it anywhere, in any pose, with any velocity, and <code>applyImpulse</code> hits one body. It tumbles, lands, slides to a stop on ground friction and settles; <code>settled</code> says when it has come to rest, and <code>kineticEnergy</code> how hard it is still moving.',
        media: {
          img: 'ragdoll/thumb.jpg',
          alt: 'A ragdoll in mid-air, curled into a tuck as it falls towards the grass'
        }
      },
      {
        title: 'Contacts, colliders and piles',
        sub: 'Props, trees and other ragdolls.',
        body: 'A <code>ColliderSet</code> of spheres, capsules and boxes in a grid broadphase adds rocks, trunks and props; a <code>RagdollWorld</code> steps several ragdolls together so they pile up, with animated characters as moving obstacles. Every step reports its contacts: body, tag, impulse, speed and point.',
        media: {
          img: 'crowd/pile.jpg',
          alt: 'A threejs-crowd agent knocked flat in a running crowd, among crates and posts'
        }
      },
      {
        title: 'Deterministic and cheap',
        sub: 'One draw call, well under a millisecond.',
        body: 'The same inputs give bit-identical bodies. A 60 Hz step takes well under a millisecond on a desktop CPU, and all 15 capsules draw in one <code>BatchedMesh</code>, so a crowd can afford a few active ragdolls at once.',
        media: {
          img: 'ragdoll/hero.jpg',
          alt: 'A ragdoll at rest, curled on its side on a grassy plain'
        }
      },
      {
        title: 'Under characters and crowds',
        sub: 'Poses in, poses out.',
        body: 'A pose is a <code>Float32Array</code> of one quaternion per body, so an animation clip drives <code>setTarget</code> every frame and <code>readPose</code> gives the pose back for blending out. <a href="../character/">threejs-character</a> and <a href="../crowd/">threejs-crowd</a> are built on it.',
        media: {
          img: 'character/thumb.jpg',
          alt: 'A threejs-character runner knocked off its feet by a red ball, mid-tumble'
        }
      }
    ]
  },
  final: {
    heading: 'Let it <em>fall.</em>',
    text: 'Drop the ragdoll in the live sandbox, tune its strength and limits as it tumbles, or read the API reference.'
  }
}
