import { Vector3 } from 'three/webgpu'
import { DEFAULT_CHARACTER } from 'threejs-character'
import { Crowd, DEFAULT_CROWD } from 'threejs-crowd'
import { DEFAULT_RAGDOLL } from 'threejs-ragdoll'
import { createPanel, specOptions } from '../../shared/panel'
import { createGlobeWorld } from '../../shared/globe'
import { createDemoWorld } from '../../shared/shared'
import { findSpot } from '../../ragdoll/shared/ragdoll-scene'
import { panels } from '../shared/crowd.panel'
import {
  Boulders,
  DEFAULT_BOULDERS,
  START,
  Thrower,
  createProps,
  describe,
  throwOrigin,
  walkableOn
} from '../shared/crowd-scene'

// threejs-crowd sandbox: 120 threejs-character agents run about a clearing on the streamed terrain, steering around
// each other (ORCA) and around crates, posts and boulders. Heavy balls are bowled into the thick of them: each agent a
// fast ball touches is knocked into a writhing ragdoll (at most `maxRagdolls` at once; the rest stagger), tumbles into
// its neighbours and gets up again. Agents far from the camera animate at a lower rate. Every option of the crowd,
// and of the character and ragdoll every agent shares, is in the shared panel (crowd.panel.ts), with share-by-URL.
const hud = document.getElementById('hud')!

const world = createGlobeWorld({ seed: 11 })
const height = (x: number, z: number) => world.height(x, z)
const [x, z] = findSpot(height, world.options.seaLevel)
const ground = height(x, z)
const env = await createDemoWorld({
  world,
  omit: ['trees', 'scatter', 'grass', 'props', 'vehicles', 'water'],
  cameraPosition: [x + 24, ground + 14, z + 24],
  target: [x, ground + 1, z],
  clearCenter: [x, z],
  clearRadius: 34,
  terrain: { minChunkSize: 8 },
  sky: { elevation: 34, azimuth: 225, shadowRange: 40, shadowDistance: 120, shadowMapSize: 2048 }
})
const { renderer, scene, camera } = env
env.setShadowExtent(32)

const props = createProps(x, z, 24, env.height)
scene.add(props.object)

const options = structuredClone({ ...DEFAULT_CROWD, ...START, center: [x, z] as [number, number] })
const characterOptions = structuredClone(DEFAULT_CHARACTER)
const ragdollOptions = structuredClone(DEFAULT_RAGDOLL)
const crowd = new Crowd(options, {
  terrain: env.height,
  colliders: props.colliders,
  walkable: walkableOn(env.height, world.options.seaLevel),
  camera
})
scene.add(crowd.object)

const boulders = new Boulders()
scene.add(boulders.object)
const settings = { ...DEFAULT_BOULDERS }
const thrower = new Thrower()
const bowl = () => boulders.throwAtCrowd(crowd, throwOrigin(camera), settings.speed)

const gui = createPanel(
  [
    {
      name: 'threejs-crowd',
      classes: [
        {
          name: 'Crowd',
          target: options,
          onChange: () => crowd.set(structuredClone(options)),
          ...specOptions(panels['threejs-crowd'].Crowd)
        }
      ]
    },
    {
      name: 'threejs-character',
      classes: [
        {
          name: 'Character',
          target: characterOptions,
          onChange: () => crowd.set({ character: structuredClone(characterOptions) }),
          ...specOptions(panels['threejs-character'].Character)
        }
      ]
    },
    {
      name: 'threejs-ragdoll',
      classes: [
        {
          name: 'Ragdoll',
          target: ragdollOptions,
          onChange: () => crowd.set({ ragdoll: { ...ragdollOptions } }),
          ...specOptions(panels['threejs-ragdoll'].Ragdoll)
        }
      ]
    },
    {
      name: 'sandbox',
      classes: [
        {
          name: 'boulders',
          target: settings,
          ranges: { speed: [1, 40, 0.1], every: [0, 10, 0.1], mass: [1, 60, 0.5], radius: [0.1, 1.5, 0.01] },
          onChange: () => {}
        }
      ]
    }
  ],
  { title: 'threejs-crowd' }
)
gui.add({ 'bowl a ball (B)': bowl }, 'bowl a ball (B)')

const onKey = (e: KeyboardEvent) => {
  if (e.target instanceof HTMLInputElement) return
  if (e.code === 'KeyB') bowl()
}
// A click (not a drag) bowls a ball along the pointer's ray.
let down: [number, number] | null = null
const onDown = (e: PointerEvent) => void (down = [e.clientX, e.clientY])
const onUp = (e: PointerEvent) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return
  const ray = new Vector3((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1, 0.5)
    .unproject(camera)
    .sub(camera.position)
    .normalize()
  boulders.throw(throwOrigin(camera), ray.multiplyScalar(settings.speed).add(new Vector3(0, 2, 0)))
}
addEventListener('keydown', onKey)
renderer.domElement.addEventListener('pointerdown', onDown)
renderer.domElement.addEventListener('pointerup', onUp)

let last = performance.now()
let hudAt = 0
let ms = 0
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - last) / 1000)
  last = now
  const t0 = performance.now()
  if (thrower.tick(dt, settings)) bowl()
  boulders.update(dt, crowd, env.height, settings)
  crowd.update(dt)
  ms += (performance.now() - t0 - ms) * 0.1
  env.update(dt)
  env.render()
  if (now - hudAt > 250) {
    hudAt = now
    hud.textContent = `threejs-crowd — ${describe(crowd, boulders)}\nthrows ${thrower.count} · crowd ${ms.toFixed(2)} ms/frame`
  }
})

addEventListener('pagehide', () => {
  renderer.setAnimationLoop(null)
  removeEventListener('keydown', onKey)
  try {
    renderer.dispose()
    crowd.dispose()
    boulders.dispose()
    props.dispose()
    env.dispose()
  } catch {
    // The GPU device may already be gone on page unload.
  }
})

Object.assign(globalThis, { crowd, boulders, scene, camera, bowl }) // for poking at it from the console
