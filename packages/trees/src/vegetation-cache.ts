// Grown trees and baked impostors as plain data, so a page (or a worker) can keep them between visits: the same
// geometry, bounds and atlases, turned back into the same layer without growing or baking anything. The store itself
// (IndexedDB, a file, a Map) is the caller's: `VegetationOptions.cache`.
import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three/webgpu'
import type { ImpostorAtlas, ImpostorOptions } from 'threejs-scatter'

/** A geometry's attributes, index, groups and bounds, structured-cloneable. */
type Numbers = Float32Array | Uint8Array | Uint16Array | Uint32Array | Int8Array | Int16Array | Int32Array

export interface GeometryData {
  attributes: Record<string, { array: Numbers; itemSize: number; normalized: boolean }>
  index: Uint16Array | Uint32Array | null
  groups: Array<{ start: number; count: number; materialIndex?: number }>
  /** min x, y, z, max x, y, z (null when the geometry had none). */
  box: [number, number, number, number, number, number] | null
  /** centre x, y, z and radius (null when the geometry had none). */
  sphere: [number, number, number, number] | null
}

/** One grown variant of a species: its two mesh levels and, when it was baked, its impostor's atlases. */
export interface CachedVariant {
  full: GeometryData
  simple: GeometryData
  impostor: { atlas: ImpostorAtlas; options: ImpostorOptions } | null
}

/** Where grown variants are kept (`VegetationOptions.cache`). Either call may fail: the variant is then grown. */
export interface VegetationCache {
  get(key: string): Promise<CachedVariant | null | undefined>
  put(key: string, value: CachedVariant): Promise<void>
}

/** A copy of a geometry's data (its arrays are copied, so the store never shares the drawn buffers). */
export function geometryData(g: BufferGeometry): GeometryData {
  const attributes: GeometryData['attributes'] = {}
  for (const [name, a] of Object.entries(g.attributes)) {
    const attr = a as BufferAttribute
    attributes[name] = {
      array: (attr.array as Numbers).slice(),
      itemSize: attr.itemSize,
      normalized: attr.normalized
    }
  }
  const index = g.index ? (g.index.array as Uint16Array | Uint32Array).slice() : null
  const b = g.boundingBox
  const s = g.boundingSphere
  return {
    attributes,
    index,
    groups: g.groups.map(({ start, count, materialIndex }) => ({ start, count, materialIndex })),
    box: b ? [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z] : null,
    sphere: s ? [s.center.x, s.center.y, s.center.z, s.radius] : null
  }
}

/** The geometry {@link geometryData} was taken from. */
export function geometryFromData(d: GeometryData): BufferGeometry {
  const g = new BufferGeometry()
  for (const [name, a] of Object.entries(d.attributes))
    g.setAttribute(name, new BufferAttribute(a.array, a.itemSize, a.normalized))
  if (d.index) g.setIndex(new BufferAttribute(d.index, 1))
  for (const { start, count, materialIndex } of d.groups) g.addGroup(start, count, materialIndex)
  if (d.box)
    g.boundingBox = new Box3(new Vector3(d.box[0], d.box[1], d.box[2]), new Vector3(d.box[3], d.box[4], d.box[5]))
  if (d.sphere) g.boundingSphere = new Sphere(new Vector3(d.sphere[0], d.sphere[1], d.sphere[2]), d.sphere[3])
  return g
}
