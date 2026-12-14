import * as THREE from 'three/webgpu'
import { float, texture, vec2 } from 'three/tsl'
import type { Node } from 'three/webgpu'
type Float = Node<'float'>

const SIDE = 128
const CENTRE = SIDE / 2

export type TreeTile = { x: number; y: number; data: Float64Array }
export type TreeTileUpdate = {
  type: 'pgmaps-tree-tiles'
  generation: number
  fields: readonly string[]
  species: readonly string[]
  add: TreeTile[]
  remove: string[]
  /** More tiles for this camera are queued after the acknowledgement. */
  more?: boolean
}

export const tileKey = (x: number, y: number): string => `${x}/${y}`

/** Texture lives for the scene. A cell switches only when its detailed stand can draw. */
export function treeTileMask(size = 0) {
  const pixels = new Uint8Array(SIDE * SIDE)
  const image = new THREE.DataTexture(pixels, SIDE, SIDE, THREE.RedFormat)
  image.needsUpdate = true
  return {
    covers(x: Float, y: Float) {
      const uv = vec2(x, y)
        .div((size || 256) * SIDE)
        .add(0.5)
      const inside = uv.x.greaterThanEqual(0).and(uv.x.lessThan(1)).and(uv.y.greaterThanEqual(0)).and(uv.y.lessThan(1))
      return inside.and(texture(image, uv).level(float(0)).r.greaterThan(0.5))
    },
    set(cells: Iterable<Pick<TreeTile, 'x' | 'y'>>) {
      pixels.fill(0)
      for (const { x, y } of cells) {
        if (x >= -CENTRE && x < CENTRE && y >= -CENTRE && y < CENTRE) pixels[(y + CENTRE) * SIDE + x + CENTRE] = 255
      }
      image.needsUpdate = true
    },
    dispose: () => image.dispose()
  }
}
