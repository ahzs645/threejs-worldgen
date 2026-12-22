/**
 * Instance-ID raycast picking (mapping `(InstancedMesh, instanceId, hitPoint, faceNormal)` back to
 * dual-grid `spot` and occupancy `point`) and per-instance `aTint` hover highlighting with zero material swaps.
 */
import { Matrix3, Vector3, type BufferAttribute, type InstancedBufferAttribute, type Mesh } from 'three/webgpu'
import type { SynthesisPlacement, Vec3 } from '../core/base.ts'
import { bitIndexToCorner } from '../volume/config-table.ts'
import { VOLUME_INSTANCE_ATTRIBUTES, type PlacementVertexRange, type VolumeInstancedView } from '../volume/rendering.ts'
import { worldToVolumePoint } from './volume.ts'

/** How pointer picking resolves a clicked face to a volume point. */
export type VolumePickMode = 'auto' | 'add' | 'remove' | 'spot'

/** Spatial mapping metadata describing a volume's grid coordinates in world space. */
export interface VolumePickSpace {
  readonly dims: Vec3
  readonly cell: Vec3
  readonly origin: Vec3
  readonly centerFootprint: boolean
}

/** Minimal pointer event shape satisfied by R3F `ThreeEvent<PointerEvent>` and unit-test mocks. */
export interface VolumePointerLikeEvent {
  readonly object: unknown
  readonly instanceId?: number
  readonly faceIndex?: number
  readonly point?: { readonly x: number; readonly y: number; readonly z: number }
  readonly face?: { readonly normal: { readonly x: number; readonly y: number; readonly z: number } } | null
  readonly delta?: number
  readonly shiftKey?: boolean
  readonly nativeEvent?: { readonly shiftKey?: boolean }
  readonly stopPropagation?: () => void
}

/** Mapped dual-grid hit details delivered by `<WFCBuilding>` pointer handlers. */
export interface VolumePickInfo {
  /** Dual spot coordinates `[sx, sy, sz]` of the hit tile (or multi-block anchor). */
  readonly spot: Vec3
  /** Resolved target volume point `[px, py, pz]` according to `pickMode` (and `shiftKey` when `'auto'`). */
  readonly point: Vec3
  /** Adjacent empty point outside the hit face (for adding volume). */
  readonly addPoint: Vec3
  /** Occupied corner point inside the hit face (for carving/removing volume). */
  readonly removePoint: Vec3
  /** Originating {@link SynthesisPlacement} resolved from `(mesh, instanceId)`. */
  readonly placement: SynthesisPlacement
  /** Hit `InstancedMesh` instance index. */
  readonly instanceId: number
  /** World-space hit position `[x, y, z]`. */
  readonly worldPoint: Vec3
  /** World-space outward face normal `[nx, ny, nz]`, or `null` when unavailable. */
  readonly faceNormal: Vec3 | null
  /** Original R3F pointer event. */
  readonly event: VolumePointerLikeEvent
}

function clampPoint(p: Vec3, dims: Vec3): Vec3 {
  return [
    Math.max(0, Math.min(dims[0] - 1, p[0])),
    Math.max(0, Math.min(dims[1] - 1, p[1])),
    Math.max(0, Math.min(dims[2] - 1, p[2]))
  ]
}

function inDims(p: Vec3, dims: Vec3): boolean {
  return p[0] >= 0 && p[0] < dims[0] && p[1] >= 0 && p[1] < dims[1] && p[2] >= 0 && p[2] < dims[2]
}

function extractSpotFromPlacement(placement: SynthesisPlacement, space: VolumePickSpace): Vec3 {
  const meta = placement.meta
  if (typeof meta?.spotX === 'number' && typeof meta?.spotY === 'number' && typeof meta?.spotZ === 'number') {
    return [meta.spotX, meta.spotY, meta.spotZ]
  }
  if (typeof meta?.anchorX === 'number' && typeof meta?.anchorY === 'number' && typeof meta?.anchorZ === 'number') {
    return [meta.anchorX, meta.anchorY, meta.anchorZ]
  }
  const pt = worldToVolumePoint(placement.position, space.dims, space.cell, space.origin, space.centerFootprint)
  return [
    Math.max(0, Math.min(space.dims[0] - 2, pt[0])),
    Math.max(0, Math.min(space.dims[1] - 2, pt[1])),
    Math.max(0, Math.min(space.dims[2] - 2, pt[2]))
  ]
}

function deriveFallbackCorners(spot: Vec3, byte: number | undefined, dims: Vec3): { add: Vec3; remove: Vec3 } {
  let remove: Vec3 | null = null
  let add: Vec3 | null = null
  if (typeof byte === 'number') {
    for (let b = 0; b < 8; b++) {
      const [dx, dy, dz] = bitIndexToCorner(b)
      const pt: Vec3 = [spot[0] + dx, spot[1] + dy, spot[2] + dz]
      if (!inDims(pt, dims)) continue
      if (((byte >>> b) & 1) !== 0) {
        if (!remove) remove = pt
      } else {
        if (!add) add = pt
      }
    }
  }
  const fallback = clampPoint(spot, dims)
  return {
    remove: remove ?? fallback,
    add: add ?? remove ?? fallback
  }
}

const _tmpNormal = new Vector3()
const _tmpNormalMat = new Matrix3()

/**
 * Resolve an R3F `InstancedMesh` pointer event into exact dual-grid `spot` and volume `point` coordinates.
 * Returns `null` when the hit object is not a tracked instance in `view`.
 */
export function resolveVolumePick(
  view: VolumeInstancedView,
  event: VolumePointerLikeEvent,
  space: VolumePickSpace,
  pickMode: VolumePickMode = 'auto'
): VolumePickInfo | null {
  const mesh = event.object as Mesh | null
  if (!mesh || !mesh.isMesh) return null

  let placement: SynthesisPlacement | undefined
  let resolvedInstanceId = -1

  if (typeof event.instanceId === 'number' && event.instanceId >= 0) {
    placement = view.getPlacementForInstance(mesh, event.instanceId)
    resolvedInstanceId = event.instanceId
  } else if (typeof event.faceIndex === 'number' && event.faceIndex >= 0) {
    const hit = view.getPlacementForFace(mesh, event.faceIndex)
    if (hit) {
      placement = hit.placement
      resolvedInstanceId = hit.instanceId
    }
  }
  if (!placement || resolvedInstanceId < 0) return null
  const instanceId = resolvedInstanceId

  const spot = extractSpotFromPlacement(placement, space)
  const worldPoint: Vec3 = event.point ? [event.point.x, event.point.y, event.point.z] : [...placement.position]

  let faceNormal: Vec3 | null = null
  if (event.face?.normal) {
    _tmpNormal.set(event.face.normal.x, event.face.normal.y, event.face.normal.z)
    if (mesh.matrixWorld) {
      _tmpNormalMat.getNormalMatrix(mesh.matrixWorld)
      _tmpNormal.applyMatrix3(_tmpNormalMat).normalize()
    }
    if (_tmpNormal.lengthSq() > 1e-6) {
      faceNormal = [_tmpNormal.x, _tmpNormal.y, _tmpNormal.z]
    }
  }

  let addPoint: Vec3
  let removePoint: Vec3
  if (faceNormal && event.point) {
    const step = Math.min(space.cell[0], space.cell[1], space.cell[2])
    const addWorld: Vec3 = [
      worldPoint[0] + faceNormal[0] * step * 0.42,
      Math.max(space.origin[1], worldPoint[1] + faceNormal[1] * step * 0.42),
      worldPoint[2] + faceNormal[2] * step * 0.42
    ]
    const removeWorld: Vec3 = [
      worldPoint[0] - faceNormal[0] * step * 0.32,
      Math.max(space.origin[1], worldPoint[1] - faceNormal[1] * step * 0.32),
      worldPoint[2] - faceNormal[2] * step * 0.32
    ]
    const rawAdd = worldToVolumePoint(addWorld, space.dims, space.cell, space.origin, space.centerFootprint)
    const rawRemove = worldToVolumePoint(removeWorld, space.dims, space.cell, space.origin, space.centerFootprint)
    removePoint = clampPoint(rawRemove, space.dims)
    addPoint = inDims(rawAdd, space.dims) ? rawAdd : removePoint
  } else {
    const byte = typeof placement.meta?.byte === 'number' ? placement.meta.byte : undefined
    const fb = deriveFallbackCorners(spot, byte, space.dims)
    addPoint = fb.add
    removePoint = fb.remove
  }

  const shiftKey = Boolean(event.shiftKey ?? event.nativeEvent?.shiftKey)
  let point: Vec3
  if (pickMode === 'spot') {
    point = spot
  } else if (pickMode === 'remove') {
    point = removePoint
  } else if (pickMode === 'add') {
    point = addPoint
  } else {
    point = shiftKey ? removePoint : addPoint
  }

  return {
    spot,
    point,
    addPoint,
    removePoint,
    placement,
    instanceId,
    worldPoint,
    faceNormal,
    event
  }
}

interface InstancedHighlightRecord {
  readonly kind: 'instanced'
  readonly mesh: Mesh
  readonly instanceId: number
  readonly array: Float32Array
  readonly siblings: readonly InstancedBufferAttribute[]
  readonly origR: number
  readonly origG: number
  readonly origB: number
}

interface MergedRangeRestore {
  readonly attr: BufferAttribute
  readonly start: number
  readonly count: number
  readonly origR: number
  readonly origG: number
  readonly origB: number
}

interface MergedHighlightRecord {
  readonly kind: 'merged'
  readonly mesh: Mesh
  readonly instanceId: number
  readonly ranges: readonly MergedRangeRestore[]
}

type HighlightRecord = InstancedHighlightRecord | MergedHighlightRecord

/** Default architectural highlight multiplier applied to per-instance `aTint` on hover (no material swap). */
export const DEFAULT_HOVER_TINT_MULTIPLIER: Vec3 = [1.28, 1.32, 1.38]

/**
 * Stateful hover highlighter operating exclusively on the `aTint` vertex/instance attribute.
 * Works identically on merged per-material chunk `Mesh`es and legacy `InstancedMesh`es,
 * guaranteeing zero material swaps, zero material clones, and clean restore on unhover or chunk rebuild.
 */
export class InstanceHoverHighlighter {
  private active: HighlightRecord | null = null

  /** Currently highlighted `(mesh, instanceId)`, or `null`. */
  get current(): { readonly mesh: Mesh; readonly instanceId: number } | null {
    return this.active ? { mesh: this.active.mesh, instanceId: this.active.instanceId } : null
  }

  /** Highlight `(mesh, instanceId)` by modulating its `aTint` attribute (restores previous highlight). */
  highlight(
    view: VolumeInstancedView,
    mesh: Mesh,
    instanceId: number,
    multiplier: Vec3 = DEFAULT_HOVER_TINT_MULTIPLIER
  ): boolean {
    if (this.active && this.active.mesh === mesh && this.active.instanceId === instanceId) {
      return true
    }
    this.clear()

    const mergedRanges: readonly PlacementVertexRange[] = view.getPlacementVertexRanges(mesh, instanceId)
    if (mergedRanges.length > 0) {
      const restores: MergedRangeRestore[] = []
      for (let r = 0; r < mergedRanges.length; r++) {
        const range = mergedRanges[r]
        const attr = range.mesh.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint) as BufferAttribute | undefined
        if (!attr || !(attr.array instanceof Float32Array) || range.count <= 0) continue
        const arr = attr.array
        const firstOff = range.start * 3
        if (firstOff < 0 || (range.start + range.count) * 3 > arr.length) continue
        const origR = arr[firstOff]
        const origG = arr[firstOff + 1]
        const origB = arr[firstOff + 2]
        const nextR = origR * multiplier[0]
        const nextG = origG * multiplier[1]
        const nextB = origB * multiplier[2]
        const end = range.start + range.count
        for (let v = range.start; v < end; v++) {
          const o = v * 3
          arr[o] = nextR
          arr[o + 1] = nextG
          arr[o + 2] = nextB
        }
        attr.needsUpdate = true
        restores.push({ attr, start: range.start, count: range.count, origR, origG, origB })
      }
      if (restores.length === 0) return false
      this.active = { kind: 'merged', mesh, instanceId, ranges: restores }
      return true
    }

    const attr = mesh.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint) as InstancedBufferAttribute | undefined
    if (!attr || !(attr.array instanceof Float32Array)) return false
    const offset = instanceId * 3
    if (offset < 0 || offset + 2 >= attr.array.length) return false

    const arr = attr.array
    const origR = arr[offset]
    const origG = arr[offset + 1]
    const origB = arr[offset + 2]

    arr[offset] = origR * multiplier[0]
    arr[offset + 1] = origG * multiplier[1]
    arr[offset + 2] = origB * multiplier[2]

    // Mark every material-part InstancedMesh sharing this bucket's `aTint` backing buffer dirty.
    const siblings: InstancedBufferAttribute[] = []
    for (const m of view.meshes) {
      const mAttr = m.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint) as InstancedBufferAttribute | undefined
      if (mAttr && mAttr.array === arr) {
        mAttr.needsUpdate = true
        siblings.push(mAttr)
      }
    }

    this.active = { kind: 'instanced', mesh, instanceId, array: arr, siblings, origR, origG, origB }
    return true
  }

  /** Restore the previously highlighted placement's original `aTint` values. */
  clear(): void {
    const rec = this.active
    if (!rec) return
    this.active = null
    if (rec.kind === 'merged') {
      for (let r = 0; r < rec.ranges.length; r++) {
        const range = rec.ranges[r]
        const arr = range.attr.array as Float32Array
        const end = range.start + range.count
        if (end * 3 > arr.length) continue
        for (let v = range.start; v < end; v++) {
          const o = v * 3
          arr[o] = range.origR
          arr[o + 1] = range.origG
          arr[o + 2] = range.origB
        }
        range.attr.needsUpdate = true
      }
      return
    }
    const offset = rec.instanceId * 3
    if (offset + 2 < rec.array.length) {
      rec.array[offset] = rec.origR
      rec.array[offset + 1] = rec.origG
      rec.array[offset + 2] = rec.origB
      for (let i = 0; i < rec.siblings.length; i++) {
        rec.siblings[i].needsUpdate = true
      }
    }
  }
}
