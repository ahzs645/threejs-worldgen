// Lander data for threejs-crowd. Schema and conventions: see landing/build.mjs and landing/packages/grass.mjs.
export default {
  short: 'crowd',
  name: 'threejs-crowd',
  status: 'live',
  accent: '#a3324f',
  icon: '<circle cx="8" cy="8" r="3.3" fill="currentColor"/><circle cx="24" cy="8" r="3.3" fill="currentColor"/><path d="M2 25c0-6 2.7-10 6-10s6 4 6 10zM18 25c0-6 2.7-10 6-10s6 4 6 10z" fill="currentColor" opacity=".72"/><circle cx="16" cy="12" r="3.8" fill="currentColor"/><path d="M8.5 30c0-7 3.4-11.5 7.5-11.5s7.5 4.5 7.5 11.5z" fill="currentColor"/>',
  title: 'threejs-crowd · Crowds of animated agents with ORCA avoidance for three.js and React Three Fiber',
  description:
    'Crowds for three.js and React Three Fiber: seeded threejs-character agents with ORCA avoidance, road routes, a cap on simultaneous ragdolls, animation LOD and 15 instanced draw calls.',
  pitch: 'Crowds of animated agents: ORCA avoidance, road routes, ragdoll knock-downs, LOD and instanced drawing.',
  label: 'WebGPU · three.js · React Three Fiber',
  headline: 'A hundred runners, <em>one bowling ball.</em>',
  lede: 'Every agent is a <a href="../character/">threejs-character</a> with its own state machine, triggers and powered ragdoll. The crowd spawns them from a seed, gives them goals, steers them around each other and the props, and steps all their ragdolls in one world, so a knocked-down agent tumbles into its neighbours.',
  hero: {
    img: 'crowd/hero.jpg',
    alt: 'A crowd of agents in coloured shirts running about a grassy clearing among crates, posts and boulders'
  },
  thumb: 'crowd/thumb.jpg',
  thumbAlt: 'A heavy red ball in the middle of a running crowd, among crates, posts and boulders',
  demos: [
    { label: 'three.js demo', href: 'crowd/vanilla/crowd.html' },
    { label: 'React Three Fiber demo', href: 'crowd/react/crowd-r3f.html' }
  ],
  stats: [
    ['120', 'agents in the demo'],
    ['15', 'draw calls for any crowd size'],
    ['8', 'ragdolls at once by default'],
    ['1', 'seed per crowd']
  ],
  install: 'npm i threejs-crowd threejs-character threejs-ragdoll three',
  code: {
    heading: 'A crowd in <em>one object.</em>',
    intro:
      'Give it the ground, the props it should steer around and a count. Move <code>focus</code> with the camera: agents near it animate at full rate. Hit them with <code>hitSphere</code> and their triggers decide what happens.',
    three: {
      src: `
import { ColliderSet } from 'threejs-ragdoll'
import { Crowd } from 'threejs-crowd'

const props = new ColliderSet()
props.add({ shape: 'capsule', a: [4, 0, 2], b: [4, 3, 2], radius: 0.3, tag: 'post' })

const crowd = new Crowd({ count: 150, center: [0, 0], radius: 40, maxRagdolls: 6 }, { terrain: heightFn, colliders: props })
scene.add(crowd.object)

renderer.setAnimationLoop(() => {
  crowd.focus.copy(camera.position) // full-rate animation near here
  crowd.update(clock.getDelta())
  renderer.render(scene, camera)
})

// A ball checked every frame: each agent it touches is hit once (knock-down or stagger).
crowd.hitSphere(ball.position, 0.4, ball.velocity, 10, 'ball', touched)
grass.set({ interactors: crowd.interactors }) // threejs-grass bends around the nearest agents`
    },
    r3f: {
      src: `
import { Crowd, type CrowdImpl } from 'threejs-crowd/react'

function Plaza({ heightFn, props }) {
  const [crowd, setCrowd] = useState<CrowdImpl | null>(null)
  return (
    <Crowd
      ref={setCrowd}
      terrain={heightFn}
      colliders={props}
      count={150}
      radius={40}
      character={{ acceleration: 4 }}
    />
  )
}`
    }
  },
  features: {
    heading: 'Crowds that <em>fall over.</em>',
    intro:
      'Everything below is in the package and in the sandbox: 120 agents run about a clearing while heavy balls are bowled into the thick of them, and every option of the crowd, its characters and their ragdolls is in the panel.',
    rows: [
      {
        title: 'ORCA steering',
        sub: 'Around each other and the props.',
        wide: true,
        body: "Each agent picks the velocity closest to the one it wants that keeps it clear of its nearest neighbours for <code>timeHorizon</code> seconds. Spheres, trunks and boxes are static obstacles, and so are ragdolls on the ground. The velocity becomes the character's <code>speed</code> and <code>turn</code>, so its blend tree runs, walks and turns as it moves.",
        chips: ['agentRadius', 'neighborDistance', 'maxNeighbors', 'timeHorizon', 'maxTurn'],
        media: {
          img: 'crowd/top.jpg',
          alt: 'A crowd from above, spreading around crates, posts and boulders on a grassy clearing'
        }
      },
      {
        title: 'Knock-downs with a cap',
        sub: 'At most maxRagdolls at once.',
        body: 'Every agent a fast ball touches is hit once, and its triggers decide: a knock-down into a writhing ragdoll that tumbles into its neighbours, or a stagger. At most <code>maxRagdolls</code> agents are physical at once; any further hit falls through to a stagger, and settled ragdolls get up and run on.',
        media: {
          img: 'crowd/pile.jpg',
          alt: 'Agents running past an agent knocked flat on the grass, crates and posts behind'
        }
      },
      {
        title: 'LOD and instanced drawing',
        sub: '15 draw calls, however many agents.',
        body: 'Agents further than <code>lodDistance</code> from <code>focus</code> step at <code>farHz</code>, taking turns so the work is spread over the frames; ragdolls always step at full rate. The whole crowd draws in one <code>InstancedMesh</code> per body part, each agent scaled to its height and tinted.',
        media: {
          img: 'crowd/hero.jpg',
          alt: 'A wide view of a crowd of agents running about a grassy clearing'
        }
      },
      {
        title: 'Seeded spawns, goals and routes',
        sub: 'Open ground or a road network.',
        body: 'Agents spawn by rejection sampling from the seed: walkable, clear of the props and apart from each other, each with its own height, speed, looks and goals. Without roads they wander to random points in an area; pass any road graph (such as a <a href="../city/">threejs-city</a> one) and they walk shortest routes along the streets.',
        media: {
          img: 'crowd/thumb.jpg',
          alt: 'A red ball in the middle of a seeded crowd among crates, posts and boulders'
        }
      },
      {
        title: 'Thousands of GPU-animated agents',
        sub: 'Baked bone-matrix textures.',
        planned: true,
        body: 'Today every agent poses its 15 bodies on the CPU, at a lower rate when far. Next: a far LOD from baked bone-matrix textures, animated on the GPU with no CPU pose, for crowds in the thousands, and navigation meshes for goals off the roads.'
      }
    ]
  },
  final: {
    heading: 'Bowl <em>a strike.</em>',
    text: 'Roll balls into the crowd in the live sandbox, tune its avoidance, ragdoll cap and LOD as it runs, or read the API reference.'
  }
}
