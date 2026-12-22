import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BoxGeometry,
  Matrix4,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  Vector3,
  type InstancedMesh
} from 'three/webgpu'
import { Scatter, type ScatterFrame } from '../src/scatter.ts'

interface SphereFrame extends ScatterFrame {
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

test('Scatter places and orients instances cleanly on a tilted spherical tangent frame and supports setOrigin', () => {
  const R = 120_000
  const frame = makeSphereFrame(35, -110, R, 8)
  const origin = frame.origin
  const camera = new PerspectiveCamera()
  const [cx, cy, cz] = frame.toWorld(120, frame.height(120, -60) + 4, -60)
  camera.position.set(cx - origin[0], cy - origin[1], cz - origin[2])
  camera.updateMatrixWorld()

  const geometry = new BoxGeometry()
  const material = new MeshBasicNodeMaterial()
  const scatter = Scatter.create({
    camera,
    frame,
    origin,
    terrain: frame.height,
    tileSize: 32,
    maxDistance: 80,
    layers: [
      {
        name: 'pillar',
        spacing: 6,
        scale: [1, 1],
        align: 0,
        tilt: 0,
        sink: 0.2,
        lods: [{ distance: 60, geometry, material }]
      }
    ]
  })

  assert.ok(scatter.stats.visible > 0, 'places visible instances in tangent frame')
  assert.ok(scatter.object.position.length() < 1e-6, 'object sits at render origin when origin === frame.origin')

  const worldUp = new Vector3(0, 1, 0).applyQuaternion(scatter.object.quaternion)
  assert.ok(worldUp.distanceTo(new Vector3(...frame.up)) < 1e-6, 'scatter object +Y matches frame.up')

  const mesh = scatter.object.children[0] as InstancedMesh
  const instMat = new Matrix4()
  const worldMat = new Matrix4()
  const pos = new Vector3()
  const upAxis = new Vector3()
  const localPos = new Vector3()
  const expectedFrameUp = new Vector3(...frame.up)
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, instMat)
    localPos.setFromMatrixPosition(instMat)
    assert.ok(Math.hypot(localPos.x - 120, localPos.z + 60) <= 65, 'instances stream around tangent camera (120, -60)')

    worldMat.multiplyMatrices(scatter.object.matrixWorld, instMat)
    pos.setFromMatrixPosition(worldMat)
    const expected = frame.toWorld(localPos.x, frame.height(localPos.x, localPos.z) - 0.2, localPos.z)
    assert.ok(
      Math.hypot(
        pos.x - (expected[0] - origin[0]),
        pos.y - (expected[1] - origin[1]),
        pos.z - (expected[2] - origin[2])
      ) < 1e-2,
      'world position matches spherical WorldTerrain + sink'
    )
    upAxis.set(worldMat.elements[4], worldMat.elements[5], worldMat.elements[6]).normalize()
    assert.ok(upAxis.distanceTo(expectedFrameUp) < 1e-5, 'instance world up matches frame.up')
  }

  // Shifting floating origin moves scatter.object without regenerating tiles; query stays frame-local.
  const before = scatter.query(120, -60, 20)
  assert.ok(before.length > 0)
  const shiftedOrigin = new Vector3(origin[0] + 75, origin[1] - 25, origin[2] + 50)
  scatter.setOrigin(shiftedOrigin)
  assert.ok(Math.abs(scatter.object.position.x + 75) < 1e-6)
  assert.ok(Math.abs(scatter.object.position.y - 25) < 1e-6)
  assert.ok(Math.abs(scatter.object.position.z + 50) < 1e-6)
  assert.deepEqual(scatter.query(120, -60, 20), before, 'query stays invariant under floating origin shift')

  // Switching frame updates orientation and clears/rebuilds tiles cleanly; null restores planar Y-up.
  const equator = makeSphereFrame(0, 0, R, 0)
  const [ex, ey, ez] = equator.toWorld(0, 4, 0)
  camera.position.set(ex - equator.origin[0], ey - equator.origin[1], ez - equator.origin[2])
  camera.updateMatrixWorld()
  scatter.setOrigin(equator.origin, equator)
  scatter.setTerrain(equator.height)
  scatter.update(Infinity)
  assert.ok(scatter.stats.visible > 0)
  const eqUp = new Vector3(0, 1, 0).applyQuaternion(scatter.object.quaternion)
  assert.ok(eqUp.distanceTo(new Vector3(0, 0, 1)) < 1e-6, 'equator frame aligns +Y to +Z')

  scatter.set({ frame: null, origin: [10, 0, 20] })
  assert.ok(
    Math.hypot(
      scatter.object.quaternion.x,
      scatter.object.quaternion.y,
      scatter.object.quaternion.z,
      scatter.object.quaternion.w - 1
    ) < 1e-6,
    'null frame resets quaternion to identity'
  )
  assert.deepEqual(scatter.object.position.toArray(), [-10, 0, -20])

  // align = 1 on spherical terrain tilts instances radially away from tangent up as distance grows.
  const curved = Scatter.create({
    camera,
    frame,
    origin,
    terrain: frame.height,
    tileSize: 32,
    maxDistance: 250,
    layers: [
      {
        name: 'boulder',
        spacing: 20,
        scale: [1, 1],
        align: 1,
        randomYaw: false,
        lods: [{ distance: 220, geometry, material }]
      }
    ]
  })
  const [c0x, c0y, c0z] = frame.toWorld(150, frame.height(150, 0) + 2, 0)
  camera.position.set(c0x - origin[0], c0y - origin[1], c0z - origin[2])
  camera.updateMatrixWorld()
  curved.update(Infinity)
  const bMesh = curved.object.children[0] as InstancedMesh
  assert.ok(bMesh.count > 0)
  let checkedRadial = false
  for (let i = 0; i < bMesh.count; i++) {
    bMesh.getMatrixAt(i, instMat)
    localPos.setFromMatrixPosition(instMat)
    if (Math.hypot(localPos.x, localPos.z) < 80) continue
    worldMat.multiplyMatrices(curved.object.matrixWorld, instMat)
    pos.setFromMatrixPosition(worldMat)
    const radial = new Vector3(pos.x + origin[0], pos.y + origin[1], pos.z + origin[2]).normalize()
    upAxis.set(worldMat.elements[4], worldMat.elements[5], worldMat.elements[6]).normalize()
    assert.ok(upAxis.distanceTo(radial) < 1e-3, 'aligned instance matches true radial sphere normal')
    checkedRadial = true
  }
  assert.ok(checkedRadial)

  curved.dispose()
  scatter.dispose()
})
