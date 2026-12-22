import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BoxGeometry,
  GLSLNodeBuilder,
  Mesh,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WGSLNodeBuilder,
  WebGPURenderer
} from 'three/webgpu'
import { createVoxelUniforms, voxelSnap, voxelizeMaterial } from '../src/index.ts'

test('voxelSnap: identity at 0, on the grid at 1, a blend between', () => {
  for (const x of [0.37, -2.6, 1e5 + 0.3]) assert.equal(voxelSnap(x, 0, 1), x, 'voxel 0 returns x itself')
  assert.equal(voxelSnap(2.6, 1, 1), 3)
  assert.equal(voxelSnap(-2.6, 1, 0.5), -2.5)
  assert.equal(voxelSnap(2.6, 2, 1), 3, 'amount clamps to 1')
  assert.ok(Math.abs(voxelSnap(2.6, 0.5, 1) - 2.8) < 1e-12, 'half way at 0.5')
  assert.equal(voxelSnap(0.3, 1, Math.PI / 2), 0, 'quarter-turn yaw snaps to 0')
})

test('voxelizeMaterial compiles WGSL and GLSL for solid and card meshes on top of a positionNode', () => {
  const camera = new PerspectiveCamera()
  for (const [kind, geometry] of [
    ['solid', new BoxGeometry()],
    ['card', new PlaneGeometry()]
  ] as const) {
    const material = new MeshStandardNodeMaterial()
    const u = createVoxelUniforms()
    voxelizeMaterial(material, u, kind)
    assert.ok(material.positionNode && material.normalNode)
    const mesh = new Mesh(geometry, material)
    for (const forceWebGL of [false, true]) {
      const canvas = { style: {}, addEventListener() {} } as unknown as HTMLCanvasElement
      const renderer = new WebGPURenderer({ canvas, forceWebGL })
      renderer.hasFeature = () => true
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
      assert.ok(
        builder.vertexShader.includes('floor'),
        `${kind} ${forceWebGL ? 'GLSL' : 'WGSL'} snaps in the vertex stage`
      )
    }
    geometry.dispose()
    material.dispose()
  }
})
