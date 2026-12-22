import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, type Mesh } from 'three/webgpu'
import { World, createSample, type WorldSample } from '../../biomes/src/world.ts'
import { Rivers } from '../src/rivers.ts'

interface SampleResult {
  elevation: number
  waterLevel: number
  river: number
  valley: number
}

function mockFlatWorld(seaLevel: number, fn: (x: number, z: number) => SampleResult): World {
  const sample = (x: number, z: number, out: WorldSample = createSample(8)): WorldSample => {
    const r = fn(x, z)
    out.elevation = r.elevation
    out.waterLevel = r.waterLevel
    out.river = r.river
    out.valley = r.valley
    return out
  }
  return {
    version: 1,
    options: { seaLevel, surface: 'plane', radius: 120_000 },
    frame: {
      origin: [0, 0, 0],
      east: [1, 0, 0],
      north: [0, 0, -1],
      up: [0, 1, 0],
      sample
    }
  } as unknown as World
}

test('Rivers: skips tiles/geometry where riverSurface <= seaLevel + 0.04 and renders above seaLevel', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(32, 10, 32)
  camera.updateMatrixWorld()

  // Channel across x in [20, 44] with surface exactly at seaLevel + 0.03 (<= seaLevel + 0.04).
  const atSeaWorld = mockFlatWorld(5, (x) => {
    const inChannel = Math.abs(x - 32) <= 12
    return {
      valley: 1,
      river: inChannel ? 0.6 : 0,
      elevation: inChannel ? 3.5 : 8,
      waterLevel: inChannel ? 5.03 : NaN
    }
  })
  const atSea = new Rivers({ camera, world: atSeaWorld, tileSize: 64, resolution: 16, maxDistance: 64 })
  atSea.update(0, 5000)
  assert.equal(atSea.stats.meshes, 0, 'skips river geometry at/below seaLevel + 0.04')
  atSea.dispose()

  // Same channel raised to seaLevel + 0.25 (> seaLevel + 0.04) produces a valid mesh.
  const aboveSeaWorld = mockFlatWorld(5, (x) => {
    const inChannel = Math.abs(x - 32) <= 12
    return {
      valley: 1,
      river: inChannel ? 0.6 : 0,
      elevation: inChannel ? 3.5 : 8,
      waterLevel: inChannel ? 5.25 : NaN
    }
  })
  const aboveSea = new Rivers({ camera, world: aboveSeaWorld, tileSize: 64, resolution: 16, maxDistance: 64 })
  aboveSea.update(0, 5000)
  assert.ok(aboveSea.stats.meshes > 0 && aboveSea.stats.triangles > 0, 'emits river mesh above seaLevel + 0.04')
  const mesh = aboveSea.object.children[0] as Mesh
  assert.equal(mesh.renderOrder, 1, 'river tiles render after ocean')
  assert.equal((mesh.material as { depthWrite: boolean }).depthWrite, false, 'river material disables depthWrite')
  aboveSea.dispose()
})

test('Rivers: ocean mouths do not dilate +40 cm shelves over sea cells', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(32, 12, 32)
  camera.updateMatrixWorld()

  // River flows in +z for z <= 32 at +0.42 m above seaLevel (0); z > 32 is open ocean at 0 m.
  const mouthWorld = mockFlatWorld(0, (x, z) => {
    const inChannel = Math.abs(x - 32) <= 8
    if (z > 32) {
      return { valley: 0, river: 0, elevation: -1.2, waterLevel: 0 }
    }
    return {
      valley: 1,
      river: inChannel ? 0.5 : 0,
      elevation: inChannel ? -0.4 : 2.5,
      waterLevel: inChannel ? 0.42 : NaN
    }
  })

  const rivers = new Rivers({ camera, world: mouthWorld, tileSize: 64, resolution: 16, maxDistance: 64, expand: 2 })
  rivers.update(0, 5000)
  assert.ok(rivers.stats.meshes > 0)

  const mesh = rivers.object.children[0] as Mesh
  const pos = mesh.geometry.attributes.position
  const yBase = mesh.position.y
  for (let i = 0; i < pos.count; i++) {
    const wz = mesh.position.z + pos.getZ(i)
    const wy = yBase + pos.getY(i)
    assert.ok(wz <= 32 + 1e-5, `no river vertex (${wz}) extends out over the ocean mouth`)
    assert.ok(wy > 0.04, `emitted vertex (${wy}) stays above seaLevel + 0.04`)
  }
  rivers.dispose()
})

test('Rivers: keeps dilated outer bank vertices strictly below terrain height across steep and low banks', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(32, 12, 32)
  camera.updateMatrixWorld()

  // Asymmetric canyon / levee: wet river at y = 4.0 (x in [24, 36]), west bank rises high (6.0),
  // east bank drops below river surface to dry ground (3.2) — dilated east vertices must tuck below 3.2.
  const sampleFn = (x: number): SampleResult => {
    if (x >= 24 && x <= 36) {
      return { valley: 1, river: 0.7, elevation: 2.5, waterLevel: 4.0 }
    }
    if (x < 24) {
      return { valley: 0.5, river: 0, elevation: 6.0, waterLevel: NaN }
    }
    return { valley: 0.5, river: 0, elevation: 3.2, waterLevel: NaN }
  }
  const world = mockFlatWorld(0, sampleFn)

  const rivers = new Rivers({ camera, world, tileSize: 64, resolution: 16, maxDistance: 64, expand: 2 })
  rivers.update(0, 5000)
  assert.ok(rivers.stats.meshes > 0)

  let checkedDilated = 0
  for (const child of rivers.object.children) {
    const mesh = child as Mesh
    const pos = mesh.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) {
      const wx = mesh.position.x + pos.getX(i)
      const wy = mesh.position.y + pos.getY(i)
      const s = sampleFn(wx)
      if (Number.isNaN(s.waterLevel)) {
        checkedDilated++
        assert.ok(wy < s.elevation - 0.05, `dilated bank vertex at x=${wx} (${wy}) must be < terrain (${s.elevation})`)
      }
    }
  }
  assert.ok(checkedDilated > 0, 'verified dilated outer bank vertices')
  rivers.dispose()
})

test('Rivers: spherical and flat World rivers keep every non-wet dilated bank vertex below terrain', () => {
  const flatWorld = new World({ seed: 1 })
  const cam = new PerspectiveCamera()
  cam.position.set(360, 20, 2180) // real river mouth + banks in seed 1
  cam.updateMatrixWorld()

  const flatRivers = new Rivers({ camera: cam, world: flatWorld, tileSize: 128, resolution: 48, maxDistance: 200 })
  flatRivers.update(0, 5000)
  assert.ok(flatRivers.stats.meshes > 0)

  const probe = createSample(8)
  let nonWetChecked = 0
  for (const child of flatRivers.object.children) {
    const mesh = child as Mesh
    const pos = mesh.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) {
      const wx = mesh.position.x + pos.getX(i)
      const wz = mesh.position.z + pos.getZ(i)
      const wy = mesh.position.y + pos.getY(i)
      flatWorld.frame.sample(wx, wz, probe, (128 / 48) * 2)
      if (probe.river < flatRivers.settings.minStrength || Number.isNaN(probe.waterLevel)) {
        nonWetChecked++
        assert.ok(
          wy < probe.elevation - 0.05,
          `seed 1 dilated vertex at (${wx.toFixed(1)}, ${wz.toFixed(1)}) y=${wy.toFixed(3)} < elev=${probe.elevation.toFixed(3)}`
        )
      } else {
        assert.ok(wy > flatWorld.options.seaLevel + 0.04, `wet river vertex y=${wy.toFixed(3)} > seaLevel + 0.04`)
      }
    }
  }
  assert.ok(nonWetChecked > 0, 'checked real seed 1 dilated bank vertices')
  flatRivers.dispose()

  // Spherical globe check near the glacier/canyon river found at (-1418, -796)
  const sphereWorld = new World({
    seed: 11,
    surface: 'sphere',
    radius: 120_000,
    origin: [90, 0],
    seaLevel: -12,
    continents: { landBias: 0.22 }
  })
  cam.position.set(-1420, 20, -800)
  cam.updateMatrixWorld()
  const sphereRivers = new Rivers({
    camera: cam,
    world: sphereWorld,
    origin: sphereWorld.frame.origin,
    tileSize: 128,
    resolution: 48,
    maxDistance: 200
  })
  sphereRivers.update(0, 5000)
  assert.ok(sphereRivers.stats.meshes > 0, 'spherical world builds river meshes away from origin')

  let sphereNonWet = 0
  for (const child of sphereRivers.object.children) {
    const mesh = child as Mesh
    const pos = mesh.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) {
      const wx = mesh.position.x + pos.getX(i)
      const wz = mesh.position.z + pos.getZ(i)
      const wy = mesh.position.y + pos.getY(i)
      sphereWorld.frame.sample(wx, wz, probe, (128 / 48) * 2)
      if (probe.river < sphereRivers.settings.minStrength || Number.isNaN(probe.waterLevel)) {
        sphereNonWet++
        assert.ok(
          wy < probe.elevation - 0.05,
          `spherical dilated vertex (${wx.toFixed(1)}, ${wz.toFixed(1)}) y=${wy.toFixed(3)} < elev=${probe.elevation.toFixed(3)}`
        )
      }
    }
  }
  assert.ok(sphereNonWet > 0, 'checked spherical dilated bank vertices')
  sphereRivers.dispose()
})
