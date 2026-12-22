import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera } from 'three/webgpu'
import { SurfaceControls, globeStep, pivotBlend, surfaceLift } from '../src/controls.ts'
import { World, earthLike } from '../src/world.ts'

const R = 60_000

test('pivot blends from the surface focus to the planet centre as the camera rises', () => {
  assert.equal(pivotBlend(0, R), 0)
  assert.equal(pivotBlend(0, 0), 0, 'flat worlds never move the pivot')
  assert.equal(pivotBlend(R * 6, R), 1, 'orbital distance pivots on the centre')
  let previous = 0
  for (let d = 1; d <= R * 3; d *= 1.5) {
    const t = pivotBlend(d, R)
    assert.ok(t >= previous && t <= 1, `monotonic at ${d} m`)
    previous = t
  }
})

test('surface clamp lifts a camera only when it would be below the ground', () => {
  const lift = (height: number, ground: number, clearance: number) => {
    const v = surfaceLift(height, ground, clearance)
    return Math.abs(v - Math.round(v * 1e9) / 1e9) < 1e-9 ? Math.round(v * 1e9) / 1e9 : v
  }
  assert.equal(lift(100, 12, 0.3), 0)
  assert.equal(lift(20, 12, 0.3), 0)
  assert.equal(lift(10, 12, 0.3), 2.3)
  assert.equal(lift(41, 0, 0), 0)
  assert.equal(lift(0, -41, 1), 0, 'above a valley floor: nothing to lift')
  assert.equal(lift(-50, -41, 1), 10, 'below the ground under a valley')
})

test('SurfaceControls accepts azimuth and elevation in constructor, setAngles, and lookAt without damping drift', () => {
  const noop = () => {}
  const g = globalThis as unknown as { addEventListener?: unknown; removeEventListener?: unknown }
  const prevAdd = g.addEventListener
  const prevRem = g.removeEventListener
  g.addEventListener ??= noop
  g.removeEventListener ??= noop
  try {
    const dom = {
      clientHeight: 720,
      addEventListener: noop,
      removeEventListener: noop,
      setPointerCapture: noop,
      releasePointerCapture: noop
    } as unknown as HTMLElement
    const camera = new PerspectiveCamera(52, 16 / 9, 0.1, 1e6)
    const world = new World(earthLike({ seed: 7, radius: 60_000 }))

    const controls = new SurfaceControls(camera, dom, world, {
      distance: 90,
      azimuth: 2.1,
      elevation: 0.16,
      minElevation: 0.05
    })
    controls.update()
    assert.ok(Math.abs(controls.azimuth - 2.1) < 1e-6, 'constructor azimuth persists across update')
    assert.ok(Math.abs(controls.elevation - 0.16) < 1e-6, 'constructor elevation persists across update')

    const focus = world.frameAt(10, -20).origin
    controls.lookAt(focus, 82, { azimuth: -1.35, elevation: 0.18 })
    controls.update()
    assert.ok(Math.abs(controls.azimuth - -1.35) < 1e-6, 'lookAt azimuth snaps target too')
    assert.ok(Math.abs(controls.elevation - 0.18) < 1e-6, 'lookAt elevation snaps target too')
    assert.ok(Math.abs(controls.distance - 82) < 1e-9)

    controls.setAngles(0.75, 0.01)
    controls.update()
    assert.ok(Math.abs(controls.azimuth - 0.75) < 1e-6)
    assert.ok(Math.abs(controls.elevation - 0.05) < 1e-6, 'elevation clamps to minElevation')

    controls.dispose()
  } finally {
    if (prevAdd === undefined) delete g.addEventListener
    if (prevRem === undefined) delete g.removeEventListener
  }
})

test('globeStep travels the great circle on a sphere and adds on flat worlds', () => {
  const p = globeStep([0, R, 0], [(Math.PI / 2) * R, 0, 0], true)
  assert.ok(Math.abs(p[0] - R) < 1e-6 && Math.abs(p[1]) < 1e-6, `quarter turn lands on the equator: ${p}`)
  assert.ok(Math.abs(Math.hypot(...p) - R) < 1e-6, 'stays on the sphere')
  assert.deepEqual(globeStep([1, 2, 3], [1, 0, -1], false), [2, 2, 2])
})
