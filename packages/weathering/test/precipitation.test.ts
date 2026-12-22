import assert from 'node:assert/strict'
import test from 'node:test'
import { Color, Mesh, PerspectiveCamera } from 'three/webgpu'
import { World, earthLike } from 'threejs-biomes'
import { Precipitation, Weather } from '../src/index.ts'

test('setLighting scales lightFactor with scene color, clamps night floor, and surges on flash', () => {
  const weather = new Weather({ seed: 4 })
  const camera = new PerspectiveCamera(55, 1, 0.5, 5000)
  const rain = new Precipitation({ weather, camera })

  // Default lightFactor is pure white.
  assert.equal(rain.uniforms.lightFactor.value.r, 1)
  assert.equal(rain.uniforms.lightFactor.value.g, 1)
  assert.equal(rain.uniforms.lightFactor.value.b, 1)

  // Midnight dimming clamps below floor (>= 0.02) instead of going zero-black.
  rain.setLighting('#ffffff', 0)
  assert.ok(rain.uniforms.lightFactor.value.r > 0 && rain.uniforms.lightFactor.value.r <= 0.05)

  // Colored midnight tint + flash pulse preserves hue and scales above 1.0 HDR.
  const blueFlash = new Color('#80a8ff')
  rain.setLighting(blueFlash, 2.5)
  assert.ok(rain.uniforms.lightFactor.value.b > rain.uniforms.lightFactor.value.r)
  assert.ok(rain.uniforms.lightFactor.value.b > 1.5)

  rain.dispose()
})

test('spherical radial precipitation orients tangent frame (up, east, south) and applies setLighting', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const weather = new Weather({ seed: 7, fronts: { coverage: 1 }, climate: { temperature: 12, moisture: 1 } }, world)
  const camera = new PerspectiveCamera(50, 16 / 9, 0.5, 2_000_000)
  // Place floating origin at a mid-latitude point on the sphere and camera 40 m above surface.
  const frame = world.frameAt(35, 42)
  const len = Math.hypot(frame.origin[0], frame.origin[1], frame.origin[2])
  const ux = frame.origin[0] / len
  const uy = frame.origin[1] / len
  const uz = frame.origin[2] / len
  camera.position.set(ux * 40, uy * 40, uz * 40)
  camera.updateMatrixWorld()

  const rain = new Precipitation({
    weather,
    camera,
    override: { precipitation: 14, snowFraction: 0.25, wind: [8, -4] }
  })
  rain.setOrigin(frame.origin)
  rain.setLighting('#cfd9ff', 1.8)
  rain.update(10)

  const up = rain.uniforms.up.value
  const east = rain.uniforms.east.value
  const south = rain.uniforms.south.value
  assert.ok(Math.abs(up.length() - 1) < 1e-4)
  assert.ok(Math.abs(east.length() - 1) < 1e-4)
  assert.ok(Math.abs(south.length() - 1) < 1e-4)
  assert.ok(Math.abs(up.dot(east)) < 1e-4)
  assert.ok(Math.abs(up.dot(south)) < 1e-4)
  assert.ok(Math.abs(east.dot(south)) < 1e-4)
  // Radial up points outward from the planet centre.
  assert.ok(up.x * ux + up.y * uy + up.z * uz > 0.999)

  // Every precipitation mesh (rain, snow, splashes, curtains) exists and inherits lighting.
  const meshes = rain.object.children.filter((c): c is Mesh => (c as Mesh).isMesh)
  assert.equal(meshes.length, 4)
  assert.ok(rain.uniforms.lightFactor.value.b > 1.2)
  assert.ok(rain.uniforms.curtainIntensity.value > 0.5)
  assert.equal(rain.uniforms.snowShare.value, 0.25)

  // Orbital altitude (> 4.2 km without override) smoothly suppresses surface rain in space.
  rain.set({ override: null })
  camera.position.set(ux * 70_000, uy * 70_000, uz * 70_000)
  camera.updateMatrixWorld()
  rain.update(11)
  assert.equal(rain.uniforms.curtainIntensity.value, 0)
  const curtain = meshes.find((m) => m.name === '' || (m.material as any).name === 'PrecipitationCurtains')
  assert.ok(curtain)
  assert.equal(curtain.visible, false)

  rain.dispose()
})

test('curtain shells fade smoothly with precipitation rate and snow/wind conditions', () => {
  const weather = new Weather({ seed: 2 })
  const camera = new PerspectiveCamera(55, 1, 0.5, 5000)
  const rain = new Precipitation({
    weather,
    camera,
    override: { precipitation: 0, snowFraction: 0, wind: [0, 0] }
  })

  rain.update(0)
  assert.equal(rain.uniforms.curtainIntensity.value, 0)

  rain.set({ override: { precipitation: 12, snowFraction: 1, wind: [18, 4] } })
  rain.update(1)
  assert.ok(rain.uniforms.curtainIntensity.value > 0.7)
  assert.equal(rain.uniforms.snowShare.value, 1)

  const curtain = rain.object.children.find((c) => (c as any).material?.name === 'PrecipitationCurtains') as Mesh
  assert.ok(curtain)
  assert.equal(curtain.visible, true)
  const layers = curtain.geometry.getAttribute('aLayer')
  assert.ok(layers && layers.count > 0)
  // Verify all 3 concentric shell radii sit beyond the 40 m near-particle box (radiusScale > 1).
  const scales = new Set<number>()
  for (let i = 0; i < layers.count; i++) scales.add(Math.round(layers.getX(i) * 100) / 100)
  assert.equal(scales.size, 3)
  for (const s of scales) assert.ok(s > 1, `expected curtain shell scale > 1, got ${s}`)

  rain.dispose()
})

test('update animates by its own clock, so a sped-up weather clock does not respawn every splash each frame (weathering 03)', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const weather = new Weather({ seed: 7 }, world)
  const camera = new PerspectiveCamera(50, 16 / 9, 0.5, 2_000_000)
  const frame = world.frameAt(35, 42)
  const len = Math.hypot(...frame.origin)
  camera.position.set((frame.origin[0] / len) * 2, (frame.origin[1] / len) * 2, (frame.origin[2] / len) * 2)
  camera.updateMatrixWorld()
  const rain = new Precipitation({ weather, camera, override: { precipitation: 40, snowFraction: 0, wind: [6, 0] } })
  rain.setOrigin(frame.origin)
  let samples = 0
  const sampleAt = world.sampleAt.bind(world)
  world.sampleAt = ((...a: Parameters<typeof sampleAt>) => (samples++, sampleAt(...a))) as typeof world.sampleAt
  rain.update(1000, 10)
  const count = rain.options.splashes.count
  samples = 0
  // A sky clock at 144x real time (2.4 s per frame) with 60 fps animation: one real second.
  for (let f = 1; f <= 60; f++) rain.update(1000 + f * 2.4, 10 + f / 60)
  // Splashes live 0.28-0.42 s, so in one second each respawns about 3 times, not 60.
  assert.ok(samples < count * 4, `${samples} ground samples for ${count} splashes`)
  assert.ok(Math.abs(rain.uniforms.cycle.value - 11) < 1e-6)
  // Wind drift integrates the animation clock: 1 s of 6 m/s.
  assert.ok(Math.abs(rain.uniforms.drift.value.x - 6) < 1e-6, `drift ${rain.uniforms.drift.value.x}`)
  rain.dispose()
})
