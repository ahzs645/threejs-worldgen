import { Vector3 } from 'three/webgpu'
import { Ragdoll, RagdollCloth } from 'threejs-ragdoll'
import { createPanel, specOptions } from '../../shared/panel'
import { createGlobeWorld } from '../../shared/globe'
import { createDemoWorld } from '../../shared/shared'
import { SandboxWalk } from '../shared/locomotion'
import { panels, playerDefaults, coatDefaults } from '../shared/ragdoll.panel'
import {
  CURVES,
  DEFAULT_DROP,
  FREEZE,
  GARMENTS,
  POSES,
  describe,
  drop,
  findSpot,
  follow,
  poseOf
} from '../shared/ragdoll-scene'

// threejs-ragdoll sandbox: a powered humanoid ragdoll dropped onto the streamed terrain, tumbling, landing and
// settling. Its motors chase a target pose (the `pose` choice); `strength` (and the strength curve, restarted at each
// drop) decides how much of it they reach against gravity and the ground; `limitScale` narrows the joint limits.
// Every option of the package is in the shared panel (ragdoll.panel.ts), with share-by-URL.
const hud = document.getElementById('hud')!

const world = createGlobeWorld({ seed: 11 })
const [x, z] = findSpot((x, z) => world.height(x, z), world.options.seaLevel)
const ground = world.height(x, z)
const env = await createDemoWorld({
  world,
  omit: ['trees', 'scatter', 'grass', 'props', 'vehicles', 'water'],
  cameraPosition: [x + 3.5, ground + 2.4, z + 5],
  target: [x, ground + 0.8, z],
  near: 0.05,
  clearCenter: [x, z],
  clearRadius: 14,
  // The camera sits 2 m off the ground: 8 m terrain chunks are detail enough there, 1 m ones cost the frame rate.
  terrain: { minChunkSize: 8 },
  sky: { elevation: 32, azimuth: 225, shadowRange: 12, shadowDistance: 60, shadowMapSize: 2048 }
})
const { renderer, scene, camera } = env
const controls = env.controls!
env.setShadowExtent(8)

const spec = panels['threejs-ragdoll']
const options = structuredClone(playerDefaults)
const ragdoll = new Ragdoll(options, { terrain: env.height })
scene.add(ragdoll.object)

const settings = { ...DEFAULT_DROP }
// NeDO cloth (learned-optimizer garment simulation) runs in WebGPU compute: none on the WebGL fallback.
const webgpu = (renderer as any).backend?.isWebGPUBackend === true
const clothOptions = structuredClone(coatDefaults)
let cloth: RagdollCloth | null = null
const dress = () => {
  if (cloth) {
    scene.remove(cloth.object)
    cloth.dispose()
    cloth = null
  }
  if (!webgpu || settings.garment === 'none') return
  cloth = new RagdollCloth(renderer, ragdoll, { ...clothOptions, garment: settings.garment })
  scene.add(cloth.object)
}
const walk = new SandboxWalk()
let drops = 0
let rest = 0
const again = () => {
  drop(ragdoll, drops++, settings, env.height, x, z)
  rest = 0
}
const shove = () => {
  ragdoll.sim.kinematic = false
  ragdoll.applyImpulse(
    'chest',
    new Vector3(0, 60, 0).addScaledVector(camera.getWorldDirection(new Vector3()).setY(0).normalize(), 160),
    ragdoll.sim.bodies[2].position
  )
}
again()
dress()

const gui = createPanel(
  [
    {
      name: 'threejs-ragdoll',
      classes: [
        {
          name: 'Ragdoll',
          target: options,
          onChange: ([key]) => {
            ragdoll.set({ ...options })
            if (key === 'height') dress()
          },
          ...specOptions(spec.Ragdoll)
        },
        { name: 'RagdollCloth', target: clothOptions, onChange: () => dress(), ...specOptions(spec.RagdollCloth) }
      ]
    },
    {
      name: 'sandbox',
      classes: [
        {
          name: 'drop',
          target: settings,
          choices: { pose: Object.keys(POSES), garment: [...GARMENTS], curve: [...CURVES] },
          ranges: { walkBlend: [0, 1, 0.01], dropHeight: [0.2, 12, 0.1], redrop: [0, 10, 0.1] },
          onChange: ([key]) => {
            if (key === 'pose') ragdoll.setTarget(poseOf(settings.pose))
            if (key === 'garment') dress()
            if (key === 'curve') ragdoll.setStrength(settings.curve === 'constant' ? 1 : settings.curve)
          }
        }
      ]
    }
  ],
  { title: 'threejs-ragdoll' }
)
gui.add({ 'drop again (space)': again }, 'drop again (space)')
gui.add({ 'walk (W)': () => walk.start(ragdoll) }, 'walk (W)')
gui.add({ 'shove (H)': shove }, 'shove (H)')
const onKey = (e: KeyboardEvent) => {
  if (e.target instanceof HTMLInputElement) return
  if (e.code === 'Space') again()
  else if (e.code === 'KeyW') walk.start(ragdoll)
  else if (e.code === 'KeyH') shove()
}
addEventListener('keydown', onKey)

let last = performance.now()
let hudAt = 0
let physicsMs = 0
let clothMs = 0
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - last) / 1000)
  last = now
  const t0 = performance.now()
  const frozen = ragdoll.sim.time >= FREEZE
  if (!frozen) {
    walk.update(ragdoll, dt, x, z, env.height, settings.walkBlend)
    ragdoll.update(dt)
  }
  physicsMs += (performance.now() - t0 - physicsMs) * 0.1
  const t1 = performance.now()
  if (!frozen) cloth?.update(dt)
  clothMs += (performance.now() - t1 - clothMs) * 0.1
  rest = ragdoll.sim.settled ? rest + dt : 0
  if (settings.redrop > 0 && rest > settings.redrop && !(FREEZE >= 0)) again()
  follow(ragdoll, camera, controls.target, dt)
  env.update(dt)
  env.render()
  if (now - hudAt > 250) {
    hudAt = now
    hud.textContent = `threejs-ragdoll — drop ${drops} · pose ${settings.pose} · curve ${settings.curve} · physics ${physicsMs.toFixed(2)} ms/frame · cloth ${cloth ? `${settings.garment} ${cloth.cloth.vertices} verts (NeDO, encode ${clothMs.toFixed(2)} ms)` : webgpu ? 'none' : 'needs WebGPU'}\n${describe(ragdoll)}`
  }
})

addEventListener('pagehide', () => {
  renderer.setAnimationLoop(null)
  removeEventListener('keydown', onKey)
  try {
    renderer.dispose()
    ragdoll.dispose()
    cloth?.dispose()
    env.dispose()
  } catch {
    // The GPU device may already be gone on page unload.
  }
})

Object.assign(globalThis, { ragdoll, scene, camera, again, shove, cloth: () => cloth }) // for poking at it from the console
