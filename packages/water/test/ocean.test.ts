import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
// world.ts directly: the threejs-biomes barrel also exports DOM/terrain code.
import { World } from '../../biomes/src/world.ts'
import { DEFAULT_OCEAN, Ocean, createRingGeometry } from '../src/ocean.ts'
import { FftOcean } from '../src/fft.ts'
import { createWaves, sampleWaves } from '../src/waves.ts'
import { Lakes } from '../src/lakes.ts'
import { computeHydrology } from '../src/hydrology.ts'

function planetOcean() {
  const world = new World({ surface: 'sphere', radius: 6.4e6 })
  const frame = world.frameAt(30, 40)
  const camera = new PerspectiveCamera()
  // Floating origin at the camera's foot, 6.4 million metres from the planet centre.
  const ocean = new Ocean({ camera, world, origin: frame.toWorld(0, 0, 0) })
  const up = new Vector3(...frame.up),
    east = new Vector3(...frame.east)
  const place = (along: number, height: number) => {
    camera.position.copy(east).multiplyScalar(along).addScaledVector(up, height)
    camera.updateMatrixWorld()
  }
  return { ocean, place }
}

test('planet ocean: surface under a camera 3 m up, millions of metres from the planet centre', () => {
  const { ocean, place } = planetOcean()
  place(0, 3)
  ocean.update(0)
  assert.ok(Math.abs(ocean.stats.altitude - 3) < 1e-6)
  assert.ok(ocean.object.position.length() < 1e-6, 'grid sits at the render origin')
  assert.ok(ocean.stats.extent > 6000 && ocean.stats.extent < 12_000, 'clamped near the ~6 km horizon')
  const w = ocean.waterAt(0, 0, 0)
  assert.ok(Math.abs(w.depth - w.height) < 1e-6)
  assert.ok(Math.abs(w.height) < 3)
  assert.ok(w.normal[1] > 0.5)
})

test('planet ocean: waves under the camera stay continuous while re-anchoring over 30 km of travel', () => {
  const { ocean, place } = planetOcean()
  let jump = 0,
    reanchors = 0
  const anchorOf = () => JSON.stringify((ocean as any).anchor.point)
  for (let k = 0; k <= 300; k++) {
    place(k * 100, 3)
    const p = ocean.camera.position
    const before = k ? ocean.waterAt(p.x, 0, p.z).height : 0
    const anchor = anchorOf()
    ocean.update(0)
    if (k && anchor !== anchorOf()) reanchors++
    if (k) jump = Math.max(jump, Math.abs(ocean.waterAt(p.x, 0, p.z).height - before))
  }
  assert.ok(reanchors >= 2, 'travelled through re-anchors')
  assert.ok(jump < 1e-4, `wave under the camera jumped ${jump} m`)
})

test('ocean: the first frame is the steady state — no time-sliced wave or normal build', async () => {
  const world = new World({ surface: 'sphere', radius: 6.4e6 })
  const frame = world.frameAt(30, 40)
  const camera = new PerspectiveCamera()
  const up = new Vector3(...frame.up)
  camera.position.copy(up).multiplyScalar(3)
  camera.updateMatrixWorld()
  const ocean = await Ocean.create({ camera, world, origin: frame.toWorld(0, 0, 0) })
  const u = ocean.uniforms
  // Nothing is left for a later frame: the wave set, the grid scale and the horizon are already set.
  assert.equal(u.waveCount.value, 12)
  assert.ok(u.gridScale.value > 0 && u.gridMinSpacing.value > 0, 'the ring grid is sized for frame one')
  assert.ok(u.radius.value > 1e6 && u.maxArc.value > 0, 'the planet and its horizon are set')
  assert.equal(u.time.value, 0)
  const a = u.waveA.array as any[]
  for (let i = 0; i < 12; i++) assert.ok(a[i].z > 0 && a[i].w > 0, `wave ${i} is uploaded`)
  const snapshot = () =>
    JSON.stringify({
      count: u.waveCount.value,
      crest: u.crest.value,
      grid: [u.gridScale.value, u.gridAngle.value, u.gridMinSpacing.value],
      sphere: [u.radius.value, u.maxArc.value],
      phases: (u.waveB.array as any[]).slice(0, 12).map((b) => b.y)
    })
  const first = snapshot()
  ocean.update(0)
  assert.equal(snapshot(), first, 'a later frame at the same time is identical: there is no build-up')
  ocean.dispose()
})

test('ocean: waveModel picks the FFT spectrum or the Gerstner sum, and the FFT maps are ready for frame one', async () => {
  const camera = new PerspectiveCamera()
  camera.position.set(0, 3, 0)
  camera.updateMatrixWorld()
  const ocean = await Ocean.create({ camera })
  assert.equal(ocean.settings.waveModel, 'fft')
  const maps = (ocean as any).fftMaps
  for (const t of [...maps.displacement, ...maps.slope, ...maps.moments]) {
    assert.equal(t.mipmaps.length, 7, 'the whole 64² mip chain is built on the CPU')
    assert.ok(t.version > 0, 'and queued for upload before the first frame renders')
  }
  ocean.time = 2
  ocean.update(0)
  const fft = new FftOcean(DEFAULT_OCEAN.waves)
  fft.update(2)
  assert.ok(Math.abs(ocean.waterAt(5, 0, 7).height - fft.sample(5, 7).height) < 1e-9)

  const fftMaterial = ocean.object.material
  ocean.set({ waveModel: 'gerstner' })
  assert.notEqual(ocean.object.material, fftMaterial, 'the material is rebuilt for the other model')
  const g = sampleWaves(createWaves(DEFAULT_OCEAN.waves), 5, 7, 2)
  assert.ok(Math.abs(ocean.waterAt(5, 0, 7).height - g.height) < 1e-9)
  ocean.dispose()
})

test('ring grid: rings map onto rings under ×2 scaling', () => {
  const g = createRingGeometry(128, 1e4)
  const pos = g.attributes.position
  const radii: number[] = []
  for (let i = 1; i < pos.count; i += 128) radii.push(Math.hypot(pos.getX(i), pos.getZ(i)))
  let matched = 0
  for (const r of radii) if (radii.some((q) => Math.abs(q - 2 * r) < 1e-5 * r)) matched++
  assert.ok(matched >= radii.length - 15, 'all but the outermost octave of rings reappear at twice the radius')
})

test('lakes: one lake mesh at the spill level of a basin', () => {
  const bowl = (x: number, z: number) => 5 + Math.hypot(x, z) * 0.05 - (Math.hypot(x, z) < 50 ? 4 : 0)
  const hydrology = computeHydrology(
    bowl,
    { x: -200, z: -200, width: 400, depth: 400, cellSize: 4 },
    { minLakeArea: 10 }
  )
  assert.equal(hydrology.lakes.length, 1)
  const lakes = new Lakes({ hydrology })
  lakes.update(0.016)
  const mesh = lakes.object.children[0] as any
  const y = mesh.geometry.attributes.position.getY(0)
  assert.ok(Math.abs(y - hydrology.lakes[0].level) < 1e-4)
  lakes.dispose()
})

test('lakes: river ribbons stop at the lake, so no two water surfaces overlap there', () => {
  // A valley draining into a bowl: the river runs into the lake.
  const h = (x: number, z: number) => 20 + x * 0.03 - 6 * Math.exp(-((x + 60) ** 2 + z * z) / 3000)
  const hydrology = computeHydrology(
    h,
    { x: -200, z: -200, width: 400, depth: 400, cellSize: 4 },
    { riverArea: 2000, minLakeArea: 50 }
  )
  const { x0, z0, cellSize: cs, cols, rows } = hydrology.grid
  const inLake = (x: number, z: number) => {
    const c = Math.round((x - x0) / cs),
      r = Math.round((z - z0) / cs)
    return c >= 0 && r >= 0 && c < cols && r < rows && hydrology.lakeIndex[r * cols + c] >= 0
  }
  const points = hydrology.rivers.flatMap((v) => v.points)
  assert.ok(
    points.some(([x, z]) => inLake(x, z)),
    'the fixture has river points inside the lake'
  )
  const lakes = new Lakes({ hydrology })
  const river = lakes.object.children.find((m) => m.name === 'Hydrology rivers') as any
  const pos = river.geometry.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + x0,
      z = pos.getZ(i) + z0
    // Each ribbon vertex is offset from its own river point; that point must not be in the lake.
    const nearest = points.reduce((best, p) =>
      Math.hypot(p[0] - x, p[1] - z) < Math.hypot(best[0] - x, best[1] - z) ? p : best
    )
    assert.ok(!inLake(nearest[0], nearest[1]), `river vertex ${i} comes from a point inside the lake`)
  }
  lakes.dispose()
})

test('visual FFT follows elapsed time, skips hidden frames and keeps patch offsets current', () => {
  const camera = new PerspectiveCamera()
  const ocean = new Ocean({ camera })
  const maps = ocean['fftMaps']!
  const displacement = maps.displacement[0]
  const initial = displacement.version
  camera.position.x = 1
  ocean.update(1 / 120)
  assert.equal(displacement.version, initial)
  assert.equal(maps.patch[0].value.x, 1)
  for (let i = 1; i < 120; i++) ocean.update(1 / 120)
  assert.equal(displacement.version - initial, 30)
  ocean.object.visible = false
  ocean.update(2)
  assert.equal(displacement.version - initial, 30)
  ocean.object.visible = true
  ocean.update(0)
  assert.equal(displacement.version - initial, 31)
  ocean.set({ fftRate: 0 })
  ocean.update(1 / 120)
  assert.equal(displacement.version - initial, 32)
  ocean.dispose()
})

test('the visual FFT slows with the distance to the nearest sea in view and stops behind terrain above it', () => {
  const camera = new PerspectiveCamera(50, 1.5, 0.1, 1e6)
  const ocean = new Ocean({ camera })
  const displacement = ocean['fftMaps']!.displacement[0]
  const run = (seconds: number) => {
    const before = displacement.version
    for (let i = 0; i < seconds * 60; i++) ocean.update(1 / 60)
    return (displacement.version - before) / seconds
  }
  const look = (height: number) => {
    camera.position.set(0, height, 0)
    camera.lookAt(0, 0, -height)
    camera.updateMatrixWorld()
  }
  look(10)
  assert.equal(run(2), 30, 'near the sea: fftRate')
  // From 5 km up a 42 m crest (8 m/s) crosses a 4K pixel (2.2 m there) in about 0.27 s.
  look(5000)
  ocean.update(0)
  const pixel = (2 * Math.tan((25 * Math.PI) / 180)) / 2160
  const expected = Math.sqrt((9.81 * 42) / (2 * Math.PI)) / ((5000 - ocean['waveRoom']()) * pixel)
  assert.ok(Math.abs(ocean.stats.fftRate - expected) < 1e-9, `${ocean.stats.fftRate} updates/s at 5 km`)
  assert.ok(Math.abs(run(4) - expected) <= 0.5)
  // Inland, terrain drawn over the sea keeps it away: 30 km off is as slow as 30 km up; none drawn below it, none.
  look(10)
  ocean.terrain = { distanceBelow: () => 30_000 }
  ocean.update(0)
  assert.ok(ocean.stats.fftRate > 0 && ocean.stats.fftRate < 1, `${ocean.stats.fftRate} updates/s`)
  ocean.terrain = { distanceBelow: () => Infinity }
  assert.equal(run(1), 0)
  assert.equal(ocean.stats.fftRate, 0)
  ocean.terrain = { distanceBelow: () => 0 }
  ocean.update(1 / 60) // catches up at once
  assert.equal(run(1), 30)
  ocean.dispose()
})

test('the visual FFT pauses while every draw of the sea is hidden', () => {
  const camera = new PerspectiveCamera(50, 1.5, 0.1, 1e6)
  camera.position.set(0, 10, 0)
  camera.lookAt(0, 0, -10)
  camera.updateMatrixWorld()
  const ocean = new Ocean({ camera })
  const displacement = ocean['fftMaps']!.displacement[0]
  // What WebGPURenderer does per draw: the mesh's onBeforeRender, where isOccluded holds that pass's last query.
  const draw = (hidden: boolean) =>
    ocean.object.onBeforeRender({ isOccluded: () => hidden } as any, null!, camera, null!, null!, null!)
  const run = (...hidden: boolean[]) => {
    const before = displacement.version
    for (let i = 0; i < 60; i++) {
      ocean.update(1 / 60)
      for (const h of hidden) draw(h)
    }
    return displacement.version - before
  }
  assert.equal(run(false), 30)
  assert.ok(run(true) <= 1, 'stops once a frame drew nothing')
  assert.equal(ocean.stats.occluded, true)
  assert.equal(run(true, false), 30, 'any pass that drew some of it counts')
  run(true)
  assert.equal(run(), 0, 'no draws since: the last answer stands')
  assert.equal(run(false), 30)
  ocean.dispose()
})

test('the FFT is not re-synthesised while the whole view is above the horizon', () => {
  const camera = new PerspectiveCamera(50, 1.5, 0.1, 1000)
  camera.position.y = 40
  const ocean = new Ocean({ camera })
  const displacement = ocean['fftMaps']!.displacement[0]
  camera.lookAt(0, 140, -100)
  ocean.update(1)
  const before = displacement.version
  assert.equal(ocean.stats.inView, false)
  ocean.update(1)
  assert.equal(displacement.version, before)
  // Buoyancy still follows the clock.
  const fft = new FftOcean(DEFAULT_OCEAN.waves)
  fft.update(2)
  assert.ok(Math.abs(ocean.waterAt(5, 0, 7).height - fft.sample(5, 7).height) < 1e-9)
  camera.lookAt(0, 30, -100)
  ocean.update(1)
  assert.equal(ocean.stats.inView, true)
  assert.equal(displacement.version, before + 1)
  // From under water looking down there is no surface to see; looking up there is.
  camera.position.y = -40
  camera.lookAt(0, -140, -100)
  ocean.update(1)
  assert.equal(ocean.stats.inView, false)
  camera.lookAt(0, 0, -100)
  ocean.update(1)
  assert.equal(ocean.stats.inView, true)
  // On a planet the horizon dips about 20° at 400 km: a level view (bottom edge 25° down) still holds sea.
  const planet = new Ocean({ camera, radius: 6371000 })
  camera.position.set(0, 6371000 + 400000, 0)
  camera.lookAt(0, 6371000 + 400000, -100000)
  planet.update(1)
  assert.equal(planet.stats.inView, true)
  camera.lookAt(0, 6371000 + 400000 + 100000, -100000)
  planet.update(1)
  assert.equal(planet.stats.inView, false)
  ocean.dispose()
  planet.dispose()
})
