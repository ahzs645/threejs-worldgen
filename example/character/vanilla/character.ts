import { Vector3 } from 'three/webgpu'
import { Character, DEFAULT_CHARACTER } from 'threejs-character'
import { DEFAULT_RAGDOLL } from 'threejs-ragdoll'
import { createPanel, specOptions } from '../../shared/panel'
import { createGlobeWorld } from '../../shared/globe'
import { createDemoWorld } from '../../shared/shared'
import { findSpot, follow } from '../../ragdoll/shared/ragdoll-scene'
import { panels } from '../shared/character.panel'
import { Balls, DEFAULT_BALLS, START, Thrower, describe, throwOrigin } from '../shared/character-scene'

// threejs-character sandbox: a character running a circle on the streamed terrain, its run a blend tree of idle, walk
// and run clips by ground speed. Balls fly at it; its triggers decide what each one does: 10 m/s and up knocks it into
// a powered ragdoll that tumbles on with the momentum of the run and curls up, slower ones make it flinch, and a
// settled ragdoll gets up (blending from the pose it lies in) and runs on. Every option of the package (states,
// transitions, trigger thresholds) and of its ragdoll is in the shared panel (character.panel.ts), with share-by-URL.
const hud = document.getElementById('hud')!

const world = createGlobeWorld({ seed: 11 })
const [x, z] = findSpot((x, z) => world.height(x, z), world.options.seaLevel)
const ground = world.height(x, z)
const env = await createDemoWorld({
  world,
  omit: ['trees', 'scatter', 'grass', 'props', 'vehicles', 'water'],
  cameraPosition: [x + 6, ground + 3.2, z + 8],
  target: [x, ground + 0.8, z],
  near: 0.05,
  clearCenter: [x, z],
  clearRadius: 16,
  terrain: { minChunkSize: 8 },
  sky: { elevation: 32, azimuth: 225, shadowRange: 14, shadowDistance: 60, shadowMapSize: 2048 }
})
const { renderer, scene, camera } = env
const controls = env.controls!
env.setShadowExtent(10)

const spec = panels['threejs-character']
const options = structuredClone({ ...DEFAULT_CHARACTER, ...START })
const ragdollOptions = structuredClone(DEFAULT_RAGDOLL)
const character = new Character(options, { terrain: env.height })
character.place(new Vector3(x - 3.3, 0, z), 0)
scene.add(character.object)

const balls = new Balls()
scene.add(balls.object)
const settings = { ...DEFAULT_BALLS }
const thrower = new Thrower()
const shoot = (speed: number) => balls.throwAt(character, throwOrigin(camera), speed)

const gui = createPanel(
  [
    {
      name: 'threejs-character',
      classes: [
        {
          name: 'Character',
          target: options,
          onChange: () => character.set(structuredClone(options)),
          ...specOptions(spec.Character)
        }
      ]
    },
    {
      name: 'threejs-ragdoll',
      classes: [
        {
          name: 'Ragdoll',
          target: ragdollOptions,
          onChange: () => {
            const { appearance: _a, ...rest } = ragdollOptions
            character.ragdoll.set(rest)
          },
          ...specOptions(panels['threejs-ragdoll'].Ragdoll)
        }
      ]
    },
    {
      name: 'sandbox',
      classes: [
        {
          name: 'balls',
          target: settings,
          ranges: { hard: [1, 40, 0.1], soft: [1, 40, 0.1], every: [0, 10, 0.1], mass: [0.1, 10, 0.1] },
          onChange: () => {}
        }
      ]
    }
  ],
  { title: 'threejs-character' }
)
gui.add({ 'fast ball (B)': () => shoot(settings.hard) }, 'fast ball (B)')
gui.add({ 'slow ball (V)': () => shoot(settings.soft) }, 'slow ball (V)')

const onKey = (e: KeyboardEvent) => {
  if (e.target instanceof HTMLInputElement) return
  if (e.code === 'KeyB') shoot(settings.hard)
  else if (e.code === 'KeyV') shoot(settings.soft)
}
// A click (not a drag) throws a fast ball along the pointer's ray.
let down: [number, number] | null = null
const onDown = (e: PointerEvent) => void (down = [e.clientX, e.clientY])
const onUp = (e: PointerEvent) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return
  const ray = new Vector3((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1, 0.5)
    .unproject(camera)
    .sub(camera.position)
    .normalize()
  balls.throw(throwOrigin(camera), ray.multiplyScalar(settings.hard).add(new Vector3(0, 1, 0)))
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
  const speed = thrower.tick(dt, settings)
  if (speed) shoot(speed)
  balls.update(dt, character, env.height, settings.mass)
  character.update(dt)
  ms += (performance.now() - t0 - ms) * 0.1
  follow(character.ragdoll, camera, controls.target, dt)
  env.update(dt)
  env.render()
  if (now - hudAt > 250) {
    hudAt = now
    hud.textContent = `threejs-character — ${describe(character, balls)}\nthrows ${thrower.count} · character and balls ${ms.toFixed(2)} ms/frame`
  }
})

addEventListener('pagehide', () => {
  renderer.setAnimationLoop(null)
  removeEventListener('keydown', onKey)
  try {
    renderer.dispose()
    character.dispose()
    balls.dispose()
    env.dispose()
  } catch {
    // The GPU device may already be gone on page unload.
  }
})

Object.assign(globalThis, { character, balls, scene, camera, shoot }) // for poking at it from the console
