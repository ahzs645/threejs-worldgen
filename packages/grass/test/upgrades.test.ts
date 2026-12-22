import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GLSLNodeBuilder,
  type InstancedBufferGeometry,
  Matrix4,
  type Mesh,
  PerspectiveCamera,
  Scene,
  Vector3,
  WGSLNodeBuilder,
  WebGPURenderer
} from 'three/webgpu'
import { Grass, presets, type GrassFrame } from '../src/index.ts'
import { resolveSettings } from '../src/grass-settings.ts'

interface SphereFrame extends GrassFrame {
  toWorld(x: number, y: number, z: number): [number, number, number]
  height(x: number, z: number): number
}

function makeSphereFrame(latDeg: number, lonDeg: number, radius: number, elevation = 0): SphereFrame {
  const la = (latDeg * Math.PI) / 180
  const lo = (lonDeg * Math.PI) / 180
  const up: [number, number, number] = [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)]
  const east: [number, number, number] = [Math.cos(lo), 0, -Math.sin(lo)]
  const north: [number, number, number] = [
    up[1] * east[2] - up[2] * east[1],
    up[2] * east[0] - up[0] * east[2],
    up[0] * east[1] - up[1] * east[0]
  ]
  const origin: [number, number, number] = [up[0] * radius, up[1] * radius, up[2] * radius]
  return {
    origin,
    east,
    north,
    up,
    toWorld(x: number, y: number, z: number) {
      return [
        origin[0] + east[0] * x + up[0] * y - north[0] * z,
        origin[1] + east[1] * x + up[1] * y - north[1] * z,
        origin[2] + east[2] * x + up[2] * y - north[2] * z
      ]
    },
    height(x: number, z: number) {
      const px = origin[0] + east[0] * x - north[0] * z
      const py = origin[1] + east[1] * x - north[1] * z
      const pz = origin[2] + east[2] * x - north[2] * z
      const len = Math.hypot(px, py, pz)
      const cos = (px * up[0] + py * up[1] + pz * up[2]) / len
      const drop = radius * (1 - cos)
      return elevation * cos - drop
    }
  }
}

function buildShader(mesh: Mesh, camera: PerspectiveCamera, forceWebGL: boolean) {
  const canvas = {
    width: 640,
    height: 480,
    style: {},
    addEventListener: () => {},
    removeEventListener: () => {}
  } as unknown as HTMLCanvasElement
  const renderer = new WebGPURenderer({ canvas, forceWebGL })
  renderer.hasFeature = () => true
  renderer.hasCompatibility = () => true
  renderer.getMaxAnisotropy = () => 16
  const builder = (forceWebGL
    ? new GLSLNodeBuilder(mesh, renderer)
    : new WGSLNodeBuilder(mesh, renderer)) as unknown as {
    scene: Scene
    camera: PerspectiveCamera
    vertexShader: string
    fragmentShader: string
    build(): void
  }
  builder.scene = new Scene()
  builder.camera = camera
  builder.build()
  return builder
}

test('presets: utahSteppe, plainsPrairie, and groundCover are registered and calibrated', () => {
  for (const name of ['utahSteppe', 'plainsPrairie', 'groundCover'] as const) {
    const p = presets[name]
    assert.ok(p, `preset ${name} exists`)
    assert.ok(p.roughness !== undefined && p.roughness >= 0.35 && p.roughness <= 0.65)
  }
  assert.ok(presets.utahSteppe.clumping >= 0.7 && presets.utahSteppe.density < presets.kentuckyBluegrass.density)
  assert.ok(presets.plainsPrairie.bladeHeight > presets.utahSteppe.bladeHeight)
  assert.ok(presets.groundCover.bladeHeight <= 0.2 && presets.groundCover.colorVariation <= 0.12)

  const grass = new Grass({ camera: new PerspectiveCamera(), preset: 'utahSteppe', maxDistance: 30 })
  grass.update(Infinity)
  const mat = (grass.object.children[0] as Mesh).material
  grass.set({ preset: 'plainsPrairie' })
  assert.equal((grass.object.children[0] as Mesh).material, mat, 'preset swap reuses material')
  grass.set({ preset: 'groundCover' })
  assert.equal(grass.settings.bladeHeight, presets.groundCover.bladeHeight)
  grass.dispose()
})

test('detail tiers: ambient reduces density, caps height, enables cameraClearance, and tightens LODs', () => {
  const cam = new PerspectiveCamera()
  const full = new Grass({ camera: cam, preset: 'tallFescue', maxDistance: 50, tileSize: 25 })
  full.update(Infinity)

  const balanced = new Grass({
    camera: cam,
    preset: 'tallFescue',
    detail: 'balanced',
    maxDistance: 50,
    tileSize: 25
  })
  balanced.update(Infinity)

  const defaultFull = new Grass({ camera: cam, preset: 'tallFescue' })
  const ambient = new Grass({ camera: cam, preset: 'tallFescue', detail: 'ambient', tileSize: 25 })
  assert.ok(ambient.settings.maxBladeHeight <= 0.28 + 1e-9, 'ambient caps maxBladeHeight by default')
  assert.ok(ambient.settings.cameraClearance > 0, 'ambient enables cameraClearance by default')
  assert.ok(ambient.settings.maxDistance < defaultFull.settings.maxDistance, 'ambient uses tighter maxDistance')
  assert.equal(ambient.settings.castShadow, false, 'ambient avoids shadow pass cost by default')
  defaultFull.dispose()

  const ambientSameRange = new Grass({
    camera: cam,
    preset: 'tallFescue',
    detail: 'ambient',
    maxDistance: 50,
    tileSize: 25
  })
  ambientSameRange.update(Infinity)

  assert.ok(balanced.stats.instances < full.stats.instances, 'balanced reduces blade count vs full')
  assert.ok(
    ambientSameRange.stats.instances < balanced.stats.instances * 0.75,
    'ambient substantially reduces blade count vs balanced'
  )

  const resolved = resolveSettings({
    preset: 'tallFescue',
    detail: 'ambient',
    maxBladeHeight: 0.4,
    cameraClearance: 2.5
  })
  assert.equal(resolved.maxBladeHeight, 0.4)
  assert.equal(resolved.cameraClearance, 2.5)

  full.dispose()
  balanced.dispose()
  ambient.dispose()
  ambientSameRange.dispose()
})

test('maxBladeHeight and cameraClearance propagate to tile attributes, bounds, uniforms, and shaders', () => {
  const cam = new PerspectiveCamera()
  const grass = new Grass({
    camera: cam,
    preset: 'tallFescue',
    bladeHeight: 1.0,
    heightVariation: 0.5,
    maxBladeHeight: 0.25,
    cameraClearance: 2.2,
    maxDistance: 25
  })
  grass.update(Infinity)

  assert.equal(grass.uniforms.maxBladeHeight.value, 0.25)
  assert.equal(grass.uniforms.cameraClearance.value, 2.2)

  let checked = 0
  for (const child of grass.object.children) {
    const mesh = child as Mesh<InstancedBufferGeometry>
    if (!mesh.visible) continue
    const params = mesh.geometry.getAttribute('aParams')
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
      const actualHeight = params.getX(i) * grass.settings.bladeHeight
      assert.ok(actualHeight <= 0.25 + 1e-6, `blade ${i} height ${actualHeight} <= 0.25`)
      checked++
    }
  }
  assert.ok(checked > 0)

  const visibleMesh = grass.object.children.find((c) => c.visible) as Mesh
  for (const forceWebGL of [false, true]) {
    const built = buildShader(visibleMesh, cam, forceWebGL)
    assert.ok(built.vertexShader.length > 0 && built.fragmentShader.length > 0)
  }

  grass.dispose()
})

test('maxAltitude and minAltitude suppress grass outside the elevation band', () => {
  const cam = new PerspectiveCamera()
  const slope = (x: number) => x
  const grass = new Grass({
    camera: cam,
    terrain: slope,
    tileSize: 20,
    maxDistance: 25,
    maxSlope: Infinity,
    minAltitude: -2,
    maxAltitude: 5
  })
  grass.update(Infinity)

  let count = 0
  for (const child of grass.object.children) {
    const mesh = child as Mesh<InstancedBufferGeometry>
    const offsets = mesh.geometry.getAttribute('aOffset')
    if (!offsets) continue
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
      const y = offsets.getY(i)
      assert.ok(y >= -2 - 1e-5 && y <= 5 + 1e-5, `blade y ${y} within [-2, 5]`)
      count++
    }
  }
  assert.ok(count > 0)

  grass.set({ maxAltitude: 1 })
  grass.update(Infinity)
  for (const child of grass.object.children) {
    const mesh = child as Mesh<InstancedBufferGeometry>
    const offsets = mesh.geometry.getAttribute('aOffset')
    if (!offsets) continue
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
      assert.ok(offsets.getY(i) <= 1 + 1e-5, 'updated maxAltitude clamps existing tiles')
    }
  }
  grass.dispose()
})

test('density function filters placements in local XZ coordinates and preserves preset base density', () => {
  const cam = new PerspectiveCamera()
  const eastOnly = (x: number) => (x > 2 ? 1 : 0)
  const grass = new Grass({
    camera: cam,
    preset: 'kentuckyBluegrass',
    tileSize: 20,
    maxDistance: 25,
    clumping: 0,
    density: eastOnly
  })
  assert.equal(grass.settings.density, presets.kentuckyBluegrass.density)
  grass.update(Infinity)

  let total = 0
  for (const child of grass.object.children) {
    const mesh = child as Mesh<InstancedBufferGeometry>
    const offsets = mesh.geometry.getAttribute('aOffset')
    if (!offsets) continue
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
      const worldX = mesh.position.x + offsets.getX(i)
      assert.ok(worldX > 2, `blade local x ${worldX} passes density filter`)
      total++
    }
  }
  assert.ok(total > 0)

  const half = new Grass({
    camera: cam,
    preset: 'kentuckyBluegrass',
    tileSize: 20,
    maxDistance: 25,
    clumping: 0,
    density: () => 0.5
  })
  half.update(Infinity)
  const full = new Grass({
    camera: cam,
    preset: 'kentuckyBluegrass',
    tileSize: 20,
    maxDistance: 25,
    clumping: 0
  })
  full.update(Infinity)
  const ratio = half.stats.instances / full.stats.instances
  assert.ok(ratio > 0.35 && ratio < 0.65, `0.5 density ratio ${ratio}`)

  // Swapping density function triggers rebuild without recreating material.
  const mat = (grass.object.children[0] as Mesh).material
  grass.set({ density: () => 0 })
  grass.update(Infinity)
  assert.equal(grass.stats.instances, 0)
  assert.equal((grass.object.children[0] as Mesh).material, mat)

  grass.dispose()
  half.dispose()
  full.dispose()
})

test('regenerate rebuilds the tiles once a density function returns something else there', () => {
  // A page clearing grass round something it places (common 127) keeps its density function and changes its answer.
  let open = true
  const grass = new Grass({
    camera: new PerspectiveCamera(),
    preset: 'kentuckyBluegrass',
    tileSize: 20,
    maxDistance: 25,
    clumping: 0,
    density: () => (open ? 1 : 0)
  })
  grass.update(Infinity)
  const built = grass.stats.instances
  assert.ok(built > 0)
  open = false
  grass.update(Infinity)
  assert.equal(grass.stats.instances, built, 'built tiles keep their blades')
  grass.regenerate()
  grass.update(Infinity)
  assert.equal(grass.stats.instances, 0)
  grass.dispose()
})

test('sampleColor writes per-blade linear RGB tint to aColor attribute without rebuilding material', () => {
  const cam = new PerspectiveCamera()
  const tintFn = (x: number, z: number): [number, number, number] => [x >= 0 ? 1.2 : 0.6, 0.9, z >= 0 ? 0.8 : 0.4]
  const grass = new Grass({
    camera: cam,
    tileSize: 20,
    maxDistance: 22,
    sampleColor: tintFn
  })
  grass.update(Infinity)

  const mat = (grass.object.children[0] as Mesh).material
  let verified = 0
  for (const child of grass.object.children) {
    const mesh = child as Mesh<InstancedBufferGeometry>
    if (!mesh.visible) continue
    const offsets = mesh.geometry.getAttribute('aOffset')
    const colors = mesh.geometry.getAttribute('aColor')
    assert.ok(colors, 'aColor attribute exists')
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
      const wx = mesh.position.x + offsets.getX(i)
      const wz = mesh.position.z + offsets.getZ(i)
      const expected = tintFn(wx, wz)
      assert.ok(Math.abs(colors.getX(i) - expected[0]) < 1e-5)
      assert.ok(Math.abs(colors.getY(i) - expected[1]) < 1e-5)
      assert.ok(Math.abs(colors.getZ(i) - expected[2]) < 1e-5)
      verified++
    }
  }
  assert.ok(verified > 0)

  // Compiles cleanly in both WGSL and GLSL with aColor attribute bound.
  const visibleMesh = grass.object.children.find((c) => c.visible) as Mesh
  for (const forceWebGL of [false, true]) {
    const built = buildShader(visibleMesh, cam, forceWebGL)
    assert.ok(built.fragmentShader.includes('vGrassColor'), 'fragment shader uses vGrassColor tint')
  }

  // Clearing sampleColor reverts attribute to neutral [1, 1, 1] while keeping the material.
  grass.set({ sampleColor: null })
  grass.update(Infinity)
  assert.equal((grass.object.children[0] as Mesh).material, mat)
  const resetMesh = grass.object.children.find((c) => c.visible) as Mesh<InstancedBufferGeometry>
  const resetColors = resetMesh.geometry.getAttribute('aColor')
  assert.ok(Math.abs(resetColors.getX(0) - 1) < 1e-6)
  assert.ok(Math.abs(resetColors.getY(0) - 1) < 1e-6)
  assert.ok(Math.abs(resetColors.getZ(0) - 1) < 1e-6)
  grass.dispose()
})

test('spherical tangent frame and setOrigin align Grass tiles, normals, and floating origin on a globe', () => {
  const R = 120_000
  const frame = makeSphereFrame(35, -110, R, 12)
  const origin = frame.origin
  const cam = new PerspectiveCamera()
  // Place camera 2 m above tangent point (40 m east, -30 m north) in render space.
  const [cx, cy, cz] = frame.toWorld(40, frame.height(40, 30) + 2, 30)
  cam.position.set(cx - origin[0], cy - origin[1], cz - origin[2])
  cam.updateMatrixWorld()

  const grass = new Grass({
    camera: cam,
    frame,
    origin,
    terrain: frame.height,
    tileSize: 25,
    maxDistance: 45,
    maxSlope: Infinity
  })
  grass.update(Infinity)

  assert.ok(grass.object.position.length() < 1e-6, 'object sits at render origin when origin === frame.origin')
  const upWorld = new Vector3(0, 1, 0).applyQuaternion(grass.object.quaternion)
  assert.ok(
    upWorld.distanceTo(new Vector3(...frame.up)) < 1e-6,
    `local +Y aligns to frame.up (${upWorld.toArray()} vs ${frame.up})`
  )
  assert.ok(grass.uniforms.frameUp.value.distanceTo(new Vector3(...frame.up)) < 1e-6)
  assert.ok(grass.uniforms.frameEast.value.distanceTo(new Vector3(...frame.east)) < 1e-6)

  // Every placed blade sits flush on frame.toWorld(lx, frame.height(lx, lz), lz) - origin.
  const tmp = new Vector3()
  const matWorld = new Matrix4()
  let checked = 0
  for (const child of grass.object.children) {
    const mesh = child as Mesh<InstancedBufferGeometry>
    if (!mesh.visible) continue
    const offsets = mesh.geometry.getAttribute('aOffset')
    matWorld.multiplyMatrices(grass.object.matrixWorld, mesh.matrix)
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
      const lx = mesh.position.x + offsets.getX(i)
      const ly = offsets.getY(i)
      const lz = mesh.position.z + offsets.getZ(i)
      tmp.set(offsets.getX(i), ly, offsets.getZ(i)).applyMatrix4(matWorld)
      const expected = frame.toWorld(lx, frame.height(lx, lz), lz)
      assert.ok(
        Math.hypot(
          tmp.x - (expected[0] - origin[0]),
          tmp.y - (expected[1] - origin[1]),
          tmp.z - (expected[2] - origin[2])
        ) < 1e-3,
        'blade base matches spherical WorldTerrain position'
      )
      checked++
    }
  }
  assert.ok(checked > 0)

  // Shifting floating origin moves Grass.object without rebuilding tiles.
  const initialMeshes = [...grass.object.children]
  const shiftedOrigin: [number, number, number] = [origin[0] + 100, origin[1] - 40, origin[2] + 25]
  grass.setOrigin(shiftedOrigin)
  assert.deepEqual([...grass.object.children], initialMeshes, 'setOrigin keeps cached tiles when frame is unchanged')
  assert.ok(Math.abs(grass.object.position.x + 100) < 1e-6)
  assert.ok(Math.abs(grass.object.position.y - 40) < 1e-6)
  assert.ok(Math.abs(grass.object.position.z + 25) < 1e-6)
  assert.ok(grass.uniforms.frameOrigin.value.distanceTo(grass.object.position) < 1e-6)

  // Switching to a new spherical frame updates orientation and rebuilds tiles.
  const frame2 = makeSphereFrame(0, 0, R, 0)
  const [c2x, c2y, c2z] = frame2.toWorld(0, 2, 0)
  cam.position.set(c2x - frame2.origin[0], c2y - frame2.origin[1], c2z - frame2.origin[2])
  cam.updateMatrixWorld()
  grass.setOrigin(new Vector3(...frame2.origin), frame2)
  grass.setTerrain(frame2.height)
  grass.update(Infinity)
  const up2 = new Vector3(0, 1, 0).applyQuaternion(grass.object.quaternion)
  assert.ok(up2.distanceTo(new Vector3(0, 0, 1)) < 1e-6, 'equator frame aligns local +Y to +Z')
  assert.ok(grass.stats.instances > 0)

  // Billboards with ambient detail, cameraClearance, maxBladeHeight, sampleColor, and frame compile cleanly.
  grass.set({
    type: 'billboards',
    detail: 'ambient',
    maxBladeHeight: 0.24,
    cameraClearance: 1.5,
    sampleColor: () => [0.85, 0.95, 0.75]
  })
  grass.update(Infinity)
  const billMesh = grass.object.children.find((c) => c.visible) as Mesh
  assert.ok(billMesh, 'billboard ambient mesh builds')
  for (const forceWebGL of [false, true]) {
    const built = buildShader(billMesh, cam, forceWebGL)
    assert.ok(built.vertexShader.length > 0 && built.fragmentShader.length > 0)
  }

  // Flat floating origin (no frame) shifts Grass.object by -origin and streams around local camera.
  grass.setTerrain(() => 0)
  grass.set({ frame: null, origin: [50, 0, -25], maxDistance: 25 })
  cam.position.set(0, 2, 0)
  cam.updateMatrixWorld()
  grass.update(Infinity)
  assert.deepEqual(grass.object.position.toArray(), [-50, 0, 25])
  assert.ok(grass.stats.instances > 0)

  grass.dispose()
})
