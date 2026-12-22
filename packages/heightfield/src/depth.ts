import {
  DepthFormat,
  DepthStencilFormat,
  FloatType,
  UnsignedInt248Type,
  UnsignedIntType,
  type Node
} from 'three/webgpu'
import { screenUV, viewportDepthTexture } from 'three/tsl'

interface DepthState {
  renderer: any
}

function adapt(node: any, state: DepthState): any {
  const get = node.getTextureForReference.bind(node)
  node.getTextureForReference = (reference: any = null) => {
    const r = state.renderer
    const webgpu = r?.backend?.isWebGPUBackend === true
    // three r186 compileAsync builds outside render(), with no render target bound, while render() draws the scene
    // into the renderer's frame-buffer target (tone mapping, color space): copy that target here too, as three's own
    // copyFramebufferToTexture does with no render context (common 131; upstream three binds it in compileAsync).
    if (webgpu && reference && !reference.isRenderTarget && r.needsFrameBufferTarget && !r.getRenderTarget())
      reference = r._getFrameBufferTarget()
    const tex = get(reference)
    if (!tex?.isDepthTexture || !webgpu) return tex
    // A depth texture without a render target is allocated with the renderer's samples at that moment (0 outside
    // render(), 4 inside an antialiased frame-buffer target), so a copy built in compileAsync and resized in render()
    // swaps between single- and multisampled under one pipeline layout. Take the target's samples instead.
    if (reference?.isRenderTarget) tex.renderTarget = reference
    let format: number = DepthFormat
    let type: number = UnsignedIntType
    if (reference?.isRenderTarget) {
      if (reference.depthTexture) {
        format = reference.depthTexture.format
        type = reference.depthTexture.type
      } else if (reference.stencilBuffer) {
        format = DepthStencilFormat
        type = UnsignedInt248Type
      }
    } else {
      const stencil = r.stencil === true
      format = stencil ? DepthStencilFormat : DepthFormat
      type = r.reversedDepthBuffer === true ? FloatType : stencil ? UnsignedInt248Type : UnsignedIntType
    }
    if (tex.format !== format || tex.type !== type) {
      tex.format = format
      tex.type = type
      tex.needsUpdate = true
    }
    return tex
  }
  for (const method of ['updateReference', 'updateBefore']) {
    const original = node[method].bind(node)
    node[method] = (frame: any) => {
      state.renderer = frame.renderer
      return original(frame)
    }
  }
  const clone = node.clone.bind(node)
  node.clone = () => adapt(clone(), state)
  return node
}

/**
 * `viewportDepthTexture(uv)` whose framebuffer copy takes the depth format of the target being drawn. With
 * `reversedDepthBuffer`, a `RenderPipeline` pass has a `depth32float` depth texture while three's shared copy
 * is `depth24plus`, so the plain node fails to copy every frame on WebGPU. `.sample(uv)` reads share the copy.
 */
export function sceneDepthTexture(uv: Node = screenUV): ReturnType<typeof viewportDepthTexture> {
  return adapt(viewportDepthTexture(uv), { renderer: null })
}
