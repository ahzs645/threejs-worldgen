import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { SurfaceControls, World, earthLike } from 'threejs-biomes'
import { installDemoShot } from './shared/demo-shot.ts'

// Common 142: `__DEMO_SHOT__.setCamera` / `?cam=` on SurfaceControls pages (biomes terrain, vanilla and R3F).

type V3 = [number, number, number]
type Shot = {
  setCamera(pos: V3, target?: V3): void
  getCamera(): { position: V3; target: V3 | null } | null
}

const noop = () => {}
const page = { search: '' }
Object.assign(globalThis, { window: globalThis, location: page, addEventListener: noop, removeEventListener: noop })
const dom = {
  clientHeight: 720,
  addEventListener: noop,
  removeEventListener: noop,
  setPointerCapture: noop,
  releasePointerCapture: noop
} as unknown as HTMLElement

const WORLDS = {
  sphere: new World(earthLike({ seed: 7, radius: 60_000 })),
  plane: new World({ seed: 7 })
}

/** A page load: controls opened on the start view, then the demo-shot API installed with `search` as the URL. */
function load(world: World, search = '') {
  page.search = search
  const camera = new PerspectiveCamera(52, 16 / 9, 0.1, 1e7)
  const controls = new SurfaceControls(camera, dom, world, { distance: 175, minElevation: 0.05 })
  const start = world.options.surface === 'sphere' ? world.frameAt(16, -14).origin : ([300, 0, -200] as V3)
  controls.lookAt(start, 175, { azimuth: 1.1, elevation: 0.22 }).update()
  installDemoShot({ camera, scene: new Scene(), controls })
  const shot = (globalThis as unknown as { __DEMO_SHOT__: Shot }).__DEMO_SHOT__
  return { camera, controls, shot }
}

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const len = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2])
const unit = (a: readonly number[]): V3 => {
  const l = len(a)
  return [a[0] / l, a[1] / l, a[2] / l]
}
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

for (const [kind, world] of Object.entries(WORLDS)) {
  test(`${kind}: setCamera(pos, target) puts the camera at pos looking at a target away from the focus`, () => {
    const { camera, controls, shot } = load(world)
    const origin = [...controls.origin] as V3
    const up: V3 = kind === 'sphere' ? unit(origin) : [0, 1, 0]
    const east = unit(
      sub(
        [1, 0, 0],
        up.map((u) => u * up[0])
      )
    )
    const north: V3 = [
      up[1] * east[2] - up[2] * east[1],
      up[2] * east[0] - up[0] * east[2],
      up[0] * east[1] - up[1] * east[0]
    ]
    // 96 m from the start focus (the common 137 case that went under the sea), viewed from 40 m south-west, 50 m up.
    const target = east.map((e) => e * 96) as V3
    const pos = target.map((t, i) => t + up[i] * 50 - north[i] * 30 - east[i] * 25) as V3

    shot.setCamera(pos, target)

    // The focus moved to the target (planet-centred = render + old origin), only snapped onto the ground.
    const want: V3 = [target[0] + origin[0], target[1] + origin[1], target[2] + origin[2]]
    const snap = sub(controls.origin, want)
    const upAt: V3 = kind === 'sphere' ? unit(want) : up
    assert.ok(
      len(
        sub(
          snap,
          upAt.map((u) => u * dot(snap, upAt))
        )
      ) < 1e-6,
      `focus only snaps along the up: ${snap}`
    )
    assert.ok(Math.abs(dot(snap, upAt)) < 200, `focus stays near the target: ${dot(snap, upAt)} m`)
    // So the camera sits at pos relative to the target (shifted by that same snap), and looks at the target.
    assert.ok(len(sub(camera.position.toArray(), sub(pos, target))) < 1e-6, `camera at ${camera.position.toArray()}`)
    const forward = camera.getWorldDirection(new Vector3()).toArray()
    assert.ok(dot(forward, unit(sub(target, pos))) > 1 - 1e-9, `looks at the target: ${forward}`)
  })

  test(`${kind}: ?cam= from getCamera() on a fresh load reproduces the view`, () => {
    const a = load(world)
    // Orbit and zoom (no pan, so the focus and with it render space stay the start view's).
    a.controls.lookAt(a.controls.origin, 62, { azimuth: 2.4, elevation: 0.5 }).update()
    const s = a.shot.getCamera()
    assert.ok(s?.target, 'getCamera reports the focus as the target')
    assert.deepEqual(s.target, [0, 0, 0])

    const b = load(world, `?clean&cam=${[...s.position, ...s.target].join(',')}`)
    assert.ok(len(sub(b.controls.origin, a.controls.origin)) < 1e-6, 'same focus')
    assert.ok(len(sub(b.camera.position.toArray(), a.camera.position.toArray())) < 1e-6, 'same camera position')
    assert.ok(b.camera.quaternion.angleTo(a.camera.quaternion) < 1e-6, 'same camera rotation')
    assert.ok(Math.abs(b.controls.distance - 62) < 1e-6 && Math.abs(b.controls.azimuth - 2.4) < 1e-9)

    // And feeding getCamera() back in the same session changes nothing.
    b.shot.setCamera(s.position, s.target)
    assert.ok(len(sub(b.camera.position.toArray(), a.camera.position.toArray())) < 1e-6)
  })
}
