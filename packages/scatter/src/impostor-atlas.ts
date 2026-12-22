// An impostor's atlases as bytes: read back from the bake's render targets, given coverage mipmaps, and turned back
// into textures. A bake kept this way (`bakeImpostor`'s `keepAtlas`) can be stored (IndexedDB, a file) and made into
// the same impostor again without the renderer drawing anything (`impostorFromAtlas`).
import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  type RenderTarget,
  type Renderer,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType
} from 'three/webgpu'
import { coverageMips, type MipLevel } from './coverage-mips.ts'

/** A baked impostor's atlases and framing, as plain data (structured-cloneable). */
export interface ImpostorAtlas {
  /** Atlas side, pixels. */
  size: number
  /** The colour atlas and its coverage-preserving mip levels (sRGB bytes, rows as the atlas is sampled). */
  albedo: MipLevel[]
  /** The surface atlas (normal, roughness, mask) at full size, one level, rows as sampled. */
  surface: Uint8Array
  /** The object-space sphere the views were framed on: centre x, y, z and radius. */
  bounds: [number, number, number, number]
}

/**
 * A render target's pixels, rows in the order it is sampled: WebGPU reads back the top row first, WebGL the bottom one,
 * so WebGL's are turned over. Null when the read fails.
 */
export async function readAtlas(renderer: Renderer, target: RenderTarget): Promise<Uint8Array | null> {
  const size = target.width
  try {
    // biome-ignore lint/suspicious/noExplicitAny: three's typings lag the async read-back
    const read = (await (renderer as any).readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Uint8Array
    const raw = new Uint8Array(read.buffer, read.byteOffset, size * size * 4)
    // biome-ignore lint/suspicious/noExplicitAny: the backend's flag is not typed
    const webgl = (renderer as any).backend?.isWebGLBackend === true
    const data = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
      const from = (webgl ? size - 1 - y : y) * size * 4
      data.set(raw.subarray(from, from + size * 4), y * size * 4)
    }
    return data
  } catch {
    return null
  }
}

/**
 * The colour atlas's coverage-preserving mip levels (each view cell reduced on its own); null when the cells are not
 * a power of two.
 */
export function colourLevels(data: Uint8Array, size: number, frames: number, alphaTest: number): MipLevel[] | null {
  const cell = size / frames
  if (!Number.isInteger(cell) || (cell & (cell - 1)) !== 0) return null
  return coverageMips({ data, width: size, height: size }, cell, cell, alphaTest, 4)
}

/** The colour atlas as a texture with its own mip levels (sRGB). */
export function colourTexture(levels: readonly MipLevel[]): DataTexture {
  const { width, height } = levels[0]
  const texture = new DataTexture(levels[0].data, width, height, RGBAFormat, UnsignedByteType)
  // biome-ignore lint/suspicious/noExplicitAny: DataTexture's mipmaps are typed as images
  texture.mipmaps = levels.map((l) => ({ data: l.data, width: l.width, height: l.height })) as any
  texture.generateMipmaps = false
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.colorSpace = SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

/** The surface atlas as a texture, sampled as the bake's render target is (linear, plain mipmaps, no colour space). */
export function surfaceTexture(data: Uint8Array, size: number): DataTexture {
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType)
  texture.generateMipmaps = true
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.colorSpace = NoColorSpace
  texture.needsUpdate = true
  return texture
}
