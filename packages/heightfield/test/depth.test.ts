import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RenderTarget } from 'three/webgpu'
import { sceneDepthTexture } from '../src/depth.ts'

/** The ViewportTextureNode surface the renderer calls each frame. */
type DepthNode = { updateReference(frame: { renderer: object }): { renderTarget: unknown; type: number } }
const depthNode = () => sceneDepthTexture() as unknown as DepthNode

/** A WebGPU renderer that draws the scene through its 4x MSAA frame-buffer target (tone mapping on). */
function fakeRenderer() {
  const canvasTarget = { getDrawingBufferSize: (v: { set(w: number, h: number): unknown }) => v.set(1280, 720) }
  const frameBufferTarget = new RenderTarget(1280, 720, { samples: 4 })
  let bound: RenderTarget | null = null
  return {
    backend: { isWebGPUBackend: true },
    reversedDepthBuffer: true,
    stencil: false,
    needsFrameBufferTarget: true,
    frameBufferTarget,
    getCanvasTarget: () => canvasTarget,
    getRenderTarget: () => bound,
    setRenderTarget: (rt: RenderTarget | null) => {
      bound = rt
    },
    _getFrameBufferTarget: () => frameBufferTarget
  }
}

test('sceneDepthTexture copies the frame-buffer target in compileAsync and render alike (common 131)', () => {
  const renderer = fakeRenderer()
  const node = depthNode()

  // three r186 compileAsync builds with no render target bound; render() binds its frame-buffer target.
  const compiled = node.updateReference({ renderer })
  renderer.setRenderTarget(renderer.frameBufferTarget)
  const rendered = node.updateReference({ renderer })

  assert.equal(compiled, rendered, 'compile and render must bind the same depth copy')
  assert.equal(rendered.renderTarget, renderer.frameBufferTarget, 'the copy takes its sample count from the target')
  assert.equal(rendered.type, 1014 /* UnsignedIntType: the frame-buffer target's depth24plus */)
})

test('sceneDepthTexture keeps the canvas copy when the scene draws straight to the canvas', () => {
  const renderer = { ...fakeRenderer(), needsFrameBufferTarget: false }
  const node = depthNode()
  const tex = node.updateReference({ renderer })
  assert.equal(tex.renderTarget, null)
  assert.equal(tex.type, 1015 /* FloatType: reversed canvas depth */)
})
