// Lander data for threejs-worldgen, the umbrella package. Schema and conventions: see landing/build.mjs and
// landing/packages/grass.mjs. The homepage links it from its umbrella note rather than a package card.
export default {
  short: 'worldgen',
  name: 'threejs-worldgen',
  status: 'dev',
  accent: '#24566b',
  icon: '<circle cx="16" cy="16" r="11" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M6 19c4-3 7 1 10-2s6-6 10-3M9 9c3 2 6 1 8-1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="27" cy="6" r="2.2" fill="currentColor"/>',
  title: 'threejs-worldgen · Every package in one procedural world for three.js',
  description:
    'The threejs-worldgen umbrella package: terrain, water, forests, grass, wildlife, weather and sky in one WebGPU world on one seed and clock, plus a searchable asset registry with seeded, plausible placement.',
  pitch:
    'Every package in one world: one seed, one clock and one camera from the grass to orbit, plus a searchable asset registry.',
  label: 'WebGPU · three.js · React Three Fiber',
  headline: 'All of it, <em>in one world.</em>',
  lede: 'The combined world runs terrain, water, forests, grass, wildlife, weather and sky together on one seed, one clock and one camera. The package itself is the glue: one catalogue of every generator, fuzzy-searchable, and seeded placement that only puts things where they make sense.',
  hero: {
    img: 'worldgen/thumb.jpg',
    alt: 'A grassy headland with oaks and shrubs above a calm sea, distant mountains under a few clouds'
  },
  thumb: 'worldgen/thumb.jpg',
  demos: [
    { label: 'Combined world demo', href: 'world.html' },
    { label: 'Asset gallery', href: 'worldgen/vanilla/gallery.html' }
  ],
  stats: [
    ['9', 'packages in one scene'],
    ['1', 'seed, clock and camera'],
    ['4', 'views, coast to orbit'],
    ['5', 'weather presets']
  ],
  install: 'npm i threejs-worldgen three',
  code: {
    heading: 'Compose it <em>your way.</em>',
    intro:
      "Every package takes the same <code>World</code>, so composing them is passing one object around. <code>threejs-worldgen</code> adds the shared <code>AssetRegistry</code>: register any generators, search them with typos, and plan seeded spawns that respect each asset's placement rule. A one-call <code>&lt;World&gt;</code> is still in development.",
    three: {
      src: `
import { World, WorldTerrain } from 'threejs-biomes'
import { propAssets } from 'threejs-props'
import { vehicleAssets } from 'threejs-vehicles'
import { AssetRegistry, planSpawns } from 'threejs-worldgen'

const world = new World({ seed: 'harbour' })
const terrain = await WorldTerrain.create({ world, camera, scene })

// One catalogue of every generator, typo-tolerant.
const registry = new AssetRegistry()
  .register(...propAssets(), ...vehicleAssets())
registry.search('tractr')[0]?.asset.name // 'Tractor'

// 24 seeded spawns within 200 m: boats on water, cars on land.
const plans = planSpawns(registry, world, world.frame, 0, 0, 200, 24)
for (const plan of plans) {
  const object = await registry.create(plan.id, {}, plan.seed)
  object.position.set(plan.x, plan.y, plan.z)
  object.rotation.y = plan.yaw
  scene.add(object)
}`
    },
    r3f: {
      file: 'React Three Fiber packages',
      src: `
import { useWorld, WorldTerrain } from 'threejs-biomes/react'
import { Fauna } from 'threejs-fauna/react'
import { Grass } from 'threejs-grass/react'
import { Sky } from 'threejs-sky/react'
import { Ocean, Rivers } from 'threejs-water/react'
import { Precipitation, Weather } from 'threejs-weathering/react'

function Scene() {
  const world = useWorld({ seed: 7 })
  return (
    <Sky world={world}>
      <WorldTerrain world={world} />
      <Ocean world={world} />
      <Rivers world={world} />
      <Grass terrain={(x, z) => world.height(x, z)} />
      <Fauna world={world} />
      <Weather world={world} timeScale={30}>
        <Precipitation />
      </Weather>
    </Sky>
  )
}`
    }
  },
  features: {
    heading: 'One world, <em>every layer.</em>',
    intro:
      'The combined world demo is the sandbox: every package on one panel, sharing the ground, the clock and the weather. Everything below is live in it.',
    rows: [
      {
        title: 'Composition',
        sub: 'Nine packages, one scene.',
        body: "Biomes and streaming terrain, ocean and rivers, a seeded forest with grass beneath, fish and birds, weather and sky: each package reads the same <code>World</code>, so the forest stops at the shore, grass follows the biome and rivers cut the same valleys everywhere. One options panel holds every package's settings, with search and share-by-URL.",
        media: {
          img: 'worldgen/forest.jpg',
          alt: 'Oaks and birches on a grassy slope below a bare hill',
          tag: 'view: forest'
        }
      },
      {
        title: 'One clock, one weather',
        sub: 'Snow on everything at once.',
        body: 'One <code>Weather</code> drives fronts, wind, rain, snow and lightning, and its state field wets and whitens the terrain, trees and grass together. The sky runs on the same clock, so time of day, sun and shadows move as one. Five presets switch it from a breeze to a storm.',
        media: {
          stack: [
            { img: 'worldgen/thumb.jpg', alt: 'The coast on a breezy summer afternoon', tag: "weather: 'breezy'" },
            {
              img: 'worldgen/snow.jpg',
              alt: 'The same coast after snowfall, trees and ground white',
              tag: "weather: 'snow'"
            }
          ]
        }
      },
      {
        title: 'Asset gallery',
        sub: 'Search it, spawn it, place it.',
        body: "<code>AssetRegistry</code> holds every generator from props, vehicles and city in one catalogue. Search is typo-tolerant, <code>planSpawns</code> picks only spots that suit each asset's rule (water for boats, gentle slopes for cars), and the same seed always gives the same layout.",
        media: {
          img: 'worldgen/gallery-thumb.jpg',
          alt: 'Houses, trucks, a tractor and caravans placed on a grassy plain below hills',
          tag: 'asset gallery'
        }
      },
      {
        title: 'From the grass to orbit',
        sub: 'One camera, every scale.',
        body: 'Four views from the coast, the forest and the river up to orbit, on one world. Up close you see blades of grass; from orbit, the same continents, oceans and weather wrap a planet with an atmosphere and stars.',
        media: {
          stack: [
            { img: 'worldgen/forest.jpg', alt: 'Trees and grass at ground level', tag: "view: 'forest'" },
            {
              img: 'worldgen/orbit.jpg',
              alt: 'The whole planet from orbit, with clouds over its oceans',
              tag: "view: 'orbit'"
            }
          ]
        }
      },
      {
        title: 'One-call <code>&lt;World&gt;</code>',
        sub: 'Everything above, in one component.',
        planned: true,
        body: 'A single <code>World</code> class and <code>&lt;World&gt;</code> component that wires every package with biome-driven defaults, so a whole world is one line in three.js or React Three Fiber.'
      }
    ]
  },
  final: {
    heading: 'Go see <em>the world.</em>',
    text: 'Fly from the grass to orbit in the live demo, browse the asset gallery, or go straight to the API reference.'
  }
}
