/**
 * Generator-agnostic batched three.js renderer shared by tile-based WFC (tickets 42 & 58)
 * and grid-free graph grammars (ticket 44).
 *
 * Defaults to per-material indexed chunk merging (`batchMode: 'merged'`) so draw calls scale
 * strictly with distinct material count per spatial chunk (rather than `(tile, material)` count),
 * while preserving `O(log N)` raycast face/instance picking, `KHR_materials_variants` selection,
 * mirrored-winding safety, and an opt-in legacy `'instanced'` mode.
 */
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Euler,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix3,
  Matrix4,
  Mesh,
  Quaternion,
  Sphere,
  Vector3,
  type Material,
  type Object3D
} from 'three/webgpu'
import type { SynthesisPlacement, Vec3 } from '../core/base.ts'
import { resolvePartMaterial, type AssetLibrary } from './assets.ts'

/** Draw-call batching strategy used by {@link InstancedSynthesisView}. */
export type SynthesisBatchMode = 'merged' | 'instanced'

/** Default world-space chunk dimensions `[48, 25.6, 48]` m (`16×8×16` cells at `[3.0, 3.2, 3.0]` m). */
export const DEFAULT_SYNTHESIS_CHUNK_SIZE: Vec3 = [48, 25.6, 48]

/** Shadow, culling, batching, chunking, and material variant options for {@link InstancedSynthesisView}. */
export interface InstancedSynthesisOptions {
  /** Whether rendered meshes cast shadows (default `true`). */
  castShadow: boolean
  /** Whether rendered meshes receive shadows (default `true`). */
  receiveShadow: boolean
  /** Whether frustum culling is enabled using explicit computed bounding spheres (default `true`). */
  frustumCulled: boolean
  /**
   * Draw-call batching strategy per spatial chunk:
   * - `'merged'` (default): merges all placement sub-parts sharing a resolved `Material` into one
   *   indexed `Mesh` per material per chunk (draw calls scale strictly with material count).
   * - `'instanced'`: legacy one `InstancedMesh` per `(assetId, mirrored, materialPart)` per chunk.
   */
  batchMode?: SynthesisBatchMode
  /** World-space spatial chunk size `[cx, cy, cz]` in metres (`null` disables chunking; default `[48, 25.6, 48]`). */
  worldChunkSize?: Vec3 | null
  /** Optional `KHR_materials_variants` palette name applied to placements that do not specify `meta.variant`. */
  materialVariant?: string
}

/** Default rendering options for {@link InstancedSynthesisView}. */
export const DEFAULT_INSTANCED_VIEW_OPTIONS: InstancedSynthesisOptions = {
  castShadow: true,
  receiveShadow: true,
  frustumCulled: true
}

/** Per-placement vertex slice inside a merged per-material chunk `Mesh`. */
export interface SynthesisPlacementVertexRange {
  readonly mesh: Mesh
  readonly start: number
  readonly count: number
}

/** Metadata exposed for a merged per-material chunk `Mesh` (picking and vertex-range lookup). */
export interface SynthesisMergedBatchMeta {
  readonly placements: readonly SynthesisPlacement[]
  readonly vertStarts: Uint32Array
  readonly triStarts: Uint32Array
  readonly placementIndices: Int32Array
}

/** Minimal raycast intersection shape accepted by {@link InstancedSynthesisView.resolveHit}. */
export interface SynthesisRaycastHitLike {
  readonly object: Object3D
  readonly faceIndex?: number | null
  readonly instanceId?: number | null
}

interface PendingPart {
  readonly placement: SynthesisPlacement
  readonly placementIndex: number
  readonly geometry: BufferGeometry
  readonly matOffset: number
}

interface SynthesisChunkEntry {
  readonly group: Group
  readonly meshes: Mesh[]
  readonly ownedGeometries: BufferGeometry[]
  readonly placementMap: Map<Mesh, readonly SynthesisPlacement[]>
  readonly batchMetaMap: Map<Mesh, SynthesisMergedBatchMeta>
  readonly placementRanges: SynthesisPlacementVertexRange[][]
  readonly instanceCount: number
}

const VOLUME_ATTR_TAG = '__wfcVolumeInstanceAttrsApplied'
const VERTEX_AO_ATTR = 'aAo'

function createInstancedShell(source: BufferGeometry): BufferGeometry {
  const shell = new BufferGeometry()
  const index = source.getIndex()
  if (index) shell.setIndex(index)
  for (const name of Object.keys(source.attributes)) {
    shell.setAttribute(name, source.attributes[name])
  }
  shell.groups = source.groups.map((g) => ({ ...g }))
  if (!source.boundingBox) source.computeBoundingBox()
  if (!source.boundingSphere) source.computeBoundingSphere()
  shell.boundingBox = source.boundingBox ? source.boundingBox.clone() : null
  shell.boundingSphere = source.boundingSphere ? source.boundingSphere.clone() : null
  return shell
}

function resolvePlacementVariation(p: SynthesisPlacement) {
  const meta = p.meta
  if (typeof meta?.tintR === 'number') {
    return {
      tR: meta.tintR,
      tG: typeof meta.tintG === 'number' ? meta.tintG : 1,
      tB: typeof meta.tintB === 'number' ? meta.tintB : 1,
      wear: typeof meta.wear === 'number' ? meta.wear : 0,
      emission: typeof meta.emission === 'number' ? meta.emission : 0
    }
  }
  const hx = Math.imul(Math.round(p.position[0] * 10 + 37), 73856093)
  const hy = Math.imul(Math.round(p.position[1] * 10 + 13), 19349663)
  const hz = Math.imul(Math.round(p.position[2] * 10 + 53), 83492791)
  const h0 = (hx ^ hy ^ hz) >>> 0
  const nTint = (h0 & 0xffff) / 65535 - 0.5
  const nWear = ((h0 >>> 16) & 0xff) / 255
  const groundWear = Math.max(0, 1 - Math.abs(p.position[1]) / 3.5) * 0.14
  return {
    tR: 1 + nTint * 0.06,
    tG: 1 + nTint * 0.05,
    tB: 1 - nTint * 0.03,
    wear: typeof meta?.wear === 'number' ? meta.wear : 0.08 + nWear * 0.22 + groundWear,
    emission: typeof meta?.emission === 'number' ? meta.emission : 0.35 + 0.65 * nWear
  }
}

function buildMirroredGeometry(source: BufferGeometry): BufferGeometry {
  const posAttr = source.getAttribute('position')
  const normAttr = source.getAttribute('normal')
  const uvAttr = source.getAttribute('uv')
  const uv1Attr = source.getAttribute('uv1')
  const tanAttr = source.getAttribute('tangent')
  const index = source.getIndex()
  const out = new BufferGeometry()

  if (index) {
    const posArr = new Float32Array(posAttr.count * 3)
    for (let i = 0; i < posAttr.count; i++) {
      posArr[i * 3] = -posAttr.getX(i)
      posArr[i * 3 + 1] = posAttr.getY(i)
      posArr[i * 3 + 2] = posAttr.getZ(i)
    }
    out.setAttribute('position', new BufferAttribute(posArr, 3))
    if (normAttr) {
      const normArr = new Float32Array(normAttr.count * 3)
      for (let i = 0; i < normAttr.count; i++) {
        normArr[i * 3] = -normAttr.getX(i)
        normArr[i * 3 + 1] = normAttr.getY(i)
        normArr[i * 3 + 2] = normAttr.getZ(i)
      }
      out.setAttribute('normal', new BufferAttribute(normArr, 3))
    }
    if (uvAttr) out.setAttribute('uv', uvAttr)
    if (uv1Attr) out.setAttribute('uv1', uv1Attr)
    if (tanAttr) {
      const tanArr = new Float32Array(tanAttr.count * 4)
      for (let i = 0; i < tanAttr.count; i++) {
        tanArr[i * 4] = -tanAttr.getX(i)
        tanArr[i * 4 + 1] = tanAttr.getY(i)
        tanArr[i * 4 + 2] = tanAttr.getZ(i)
        tanArr[i * 4 + 3] = -tanAttr.getW(i)
      }
      out.setAttribute('tangent', new BufferAttribute(tanArr, 4))
    }

    const idxCount = index.count
    const nextIdx = posAttr.count > 65535 ? new Uint32Array(idxCount) : new Uint16Array(idxCount)
    for (let i = 0; i + 2 < idxCount; i += 3) {
      nextIdx[i] = index.getX(i)
      nextIdx[i + 1] = index.getX(i + 2)
      nextIdx[i + 2] = index.getX(i + 1)
    }
    out.setIndex(new BufferAttribute(nextIdx, 1))
  } else {
    const count = posAttr.count
    const posArr = new Float32Array(count * 3)
    const normArr = normAttr ? new Float32Array(count * 3) : null
    const uvArr = uvAttr ? new Float32Array(count * 2) : null
    const uv1Arr = uv1Attr ? new Float32Array(count * 2) : null
    const tanArr = tanAttr ? new Float32Array(count * 4) : null

    for (let i = 0; i + 2 < count; i += 3) {
      const order = [i, i + 2, i + 1]
      for (let k = 0; k < 3; k++) {
        const dst = i + k
        const src = order[k]
        posArr[dst * 3] = -posAttr.getX(src)
        posArr[dst * 3 + 1] = posAttr.getY(src)
        posArr[dst * 3 + 2] = posAttr.getZ(src)
        if (normArr && normAttr) {
          normArr[dst * 3] = -normAttr.getX(src)
          normArr[dst * 3 + 1] = normAttr.getY(src)
          normArr[dst * 3 + 2] = normAttr.getZ(src)
        }
        if (uvArr && uvAttr) {
          uvArr[dst * 2] = uvAttr.getX(src)
          uvArr[dst * 2 + 1] = uvAttr.getY(src)
        }
        if (uv1Arr && uv1Attr) {
          uv1Arr[dst * 2] = uv1Attr.getX(src)
          uv1Arr[dst * 2 + 1] = uv1Attr.getY(src)
        }
        if (tanArr && tanAttr) {
          tanArr[dst * 4] = -tanAttr.getX(src)
          tanArr[dst * 4 + 1] = tanAttr.getY(src)
          tanArr[dst * 4 + 2] = tanAttr.getZ(src)
          tanArr[dst * 4 + 3] = -tanAttr.getW(src)
        }
      }
    }
    out.setAttribute('position', new BufferAttribute(posArr, 3))
    if (normArr) out.setAttribute('normal', new BufferAttribute(normArr, 3))
    if (uvArr) out.setAttribute('uv', new BufferAttribute(uvArr, 2))
    if (uv1Arr) out.setAttribute('uv1', new BufferAttribute(uv1Arr, 2))
    if (tanArr) out.setAttribute('tangent', new BufferAttribute(tanArr, 4))
  }

  out.computeBoundingBox()
  out.computeBoundingSphere()
  return out
}

/**
 * Imperative three.js view rendering any list of {@link SynthesisPlacement} items against an
 * {@link AssetLibrary}. Defaults to per-material indexed chunk merging (`batchMode: 'merged'`)
 * so draw calls scale strictly with material count while preserving raycast picking and
 * `KHR_materials_variants` palette selection.
 */
export class InstancedSynthesisView {
  /** Root `Group` to add to your three.js scene. */
  readonly object: Group
  private readonly chunks = new Map<string, SynthesisChunkEntry>()
  private readonly mirroredGeoCache = new WeakMap<BufferGeometry, BufferGeometry>()
  private readonly ownedMirroredGeos = new Set<BufferGeometry>()
  private viewOptions: {
    castShadow: boolean
    receiveShadow: boolean
    frustumCulled: boolean
    batchMode: SynthesisBatchMode
    worldChunkSize: Vec3 | null
    materialVariant?: string
  }
  private isDisposed = false

  /** Create a new synthesis view with optional batching, chunking, variant, shadow, and culling flags. */
  constructor(options?: Partial<InstancedSynthesisOptions>) {
    this.object = new Group()
    this.object.name = 'InstancedSynthesisView'
    this.viewOptions = {
      castShadow: options?.castShadow ?? DEFAULT_INSTANCED_VIEW_OPTIONS.castShadow,
      receiveShadow: options?.receiveShadow ?? DEFAULT_INSTANCED_VIEW_OPTIONS.receiveShadow,
      frustumCulled: options?.frustumCulled ?? DEFAULT_INSTANCED_VIEW_OPTIONS.frustumCulled,
      batchMode: options?.batchMode ?? 'merged',
      worldChunkSize: options?.worldChunkSize === undefined ? DEFAULT_SYNTHESIS_CHUNK_SIZE : options.worldChunkSize,
      materialVariant: options?.materialVariant
    }
  }

  /** Active batching mode (`'merged'` default or `'instanced'`). */
  get batchMode(): SynthesisBatchMode {
    return this.viewOptions.batchMode
  }

  /** Active `KHR_materials_variants` palette override (if set). */
  get materialVariant(): string | undefined {
    return this.viewOptions.materialVariant
  }

  /** Active renderable `Mesh` (merged per-material or `InstancedMesh`) children across all mounted chunks. */
  get meshes(): readonly Mesh[] {
    const out: Mesh[] = []
    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.meshes.length; i++) out.push(chunk.meshes[i])
    }
    return out
  }

  /** Number of draw calls currently built across all chunks. */
  get drawCallCount(): number {
    let n = 0
    for (const chunk of this.chunks.values()) n += chunk.meshes.length
    return n
  }

  /** Total number of rendered placement sub-part instances across all chunks. */
  get instanceCount(): number {
    let n = 0
    for (const chunk of this.chunks.values()) n += chunk.instanceCount
    return n
  }

  /** Number of currently mounted non-empty spatial chunks. */
  get chunkCount(): number {
    return this.chunks.size
  }

  /** Whether {@link dispose} has been called on this view. */
  get disposed(): boolean {
    return this.isDisposed
  }

  /**
   * Rebuild all chunk meshes from `placements` and `library`.
   * Disposes previous chunk meshes/geometries while leaving `library` intact.
   */
  setPlacements(
    placements: readonly SynthesisPlacement[],
    library: AssetLibrary,
    options?: { readonly materialVariant?: string }
  ): void {
    if (this.isDisposed) return
    if (options && 'materialVariant' in options) {
      this.viewOptions.materialVariant = options.materialVariant
    }
    this.clearAllChunks()
    if (placements.length === 0) return

    const cs = this.viewOptions.worldChunkSize
    if (!cs || cs[0] <= 0 || cs[1] <= 0 || cs[2] <= 0) {
      this.mountChunk('all', placements, library)
      return
    }

    // Compute bounds so a single centered building smaller than `worldChunkSize` stays in 1 chunk
    // instead of straddling the origin across 4 chunks.
    let minX = placements[0].position[0]
    let minY = placements[0].position[1]
    let minZ = placements[0].position[2]
    let maxX = minX
    let maxY = minY
    let maxZ = minZ
    for (let i = 1; i < placements.length; i++) {
      const [px, py, pz] = placements[i].position
      if (px < minX) minX = px
      if (py < minY) minY = py
      if (pz < minZ) minZ = pz
      if (px > maxX) maxX = px
      if (py > maxY) maxY = py
      if (pz > maxZ) maxZ = pz
    }

    const [cx, cy, cz] = cs
    if (maxX - minX < cx && maxY - minY < cy && maxZ - minZ < cz) {
      this.mountChunk('0,0,0', placements, library)
      return
    }

    // Partition placements into spatial chunks relative to min bounds so large worlds cull cleanly.
    const byChunk = new Map<string, SynthesisPlacement[]>()
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i]
      const key = `${Math.floor((p.position[0] - minX) / cx)},${Math.floor((p.position[1] - minY) / cy)},${Math.floor((p.position[2] - minZ) / cz)}`
      let list = byChunk.get(key)
      if (!list) {
        list = []
        byChunk.set(key, list)
      }
      list.push(p)
    }

    for (const [key, list] of byChunk) {
      this.mountChunk(key, list, library)
    }
  }

  /** Replace a single spatial chunk by `key` (or remove it if `placements` is empty). */
  updateChunk(key: string, placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    if (this.isDisposed) return
    this.removeChunk(key)
    if (placements.length > 0) {
      this.mountChunk(key, placements, library)
    }
  }

  /** Resolve a `(mesh, instanceId)` pair back to its originating {@link SynthesisPlacement}. */
  getPlacementForInstance(mesh: Mesh, instanceId: number): SynthesisPlacement | undefined {
    if (instanceId < 0) return undefined
    for (const chunk of this.chunks.values()) {
      const list = chunk.placementMap.get(mesh)
      if (list) return list[instanceId]
    }
    return undefined
  }

  /**
   * Resolve a raycast `(mesh, faceIndex)` hit on a merged per-material chunk mesh back to its
   * originating {@link SynthesisPlacement} and batch-local `instanceId` in `O(log N)`.
   */
  getPlacementForFace(
    mesh: Mesh,
    faceIndex: number
  ): { readonly placement: SynthesisPlacement; readonly instanceId: number } | undefined {
    if (faceIndex < 0) return undefined
    for (const chunk of this.chunks.values()) {
      const meta = chunk.batchMetaMap.get(mesh)
      if (!meta) continue
      const n = meta.placements.length
      if (n === 0 || faceIndex >= meta.triStarts[n]) return undefined
      let lo = 0
      let hi = n - 1
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        if (faceIndex < meta.triStarts[mid]) {
          hi = mid - 1
        } else if (faceIndex >= meta.triStarts[mid + 1]) {
          lo = mid + 1
        } else {
          return { placement: meta.placements[mid], instanceId: mid }
        }
      }
      return undefined
    }
    return undefined
  }

  /**
   * Resolve a three.js `Raycaster` intersection (`{ object, faceIndex, instanceId }`) back to its
   * originating {@link SynthesisPlacement} in both `'merged'` and `'instanced'` batch modes.
   */
  resolveHit(
    hit: SynthesisRaycastHitLike
  ): { readonly placement: SynthesisPlacement; readonly instanceId: number } | undefined {
    const mesh = hit.object as Mesh | null
    if (!mesh || !mesh.isMesh) return undefined
    if (typeof hit.instanceId === 'number' && hit.instanceId >= 0) {
      const placement = this.getPlacementForInstance(mesh, hit.instanceId)
      return placement ? { placement, instanceId: hit.instanceId } : undefined
    }
    if (typeof hit.faceIndex === 'number' && hit.faceIndex >= 0) {
      return this.getPlacementForFace(mesh, hit.faceIndex)
    }
    return undefined
  }

  /** Return batch metadata for a merged per-material chunk mesh, or `undefined` for legacy `InstancedMesh`es. */
  getBatchMeta(mesh: Mesh): SynthesisMergedBatchMeta | undefined {
    for (const chunk of this.chunks.values()) {
      const meta = chunk.batchMetaMap.get(mesh)
      if (meta) return meta
    }
    return undefined
  }

  /** Return every `(mesh, start, count)` vertex range across sibling material meshes for one placement. */
  getPlacementVertexRanges(mesh: Mesh, instanceId: number): readonly SynthesisPlacementVertexRange[] {
    for (const chunk of this.chunks.values()) {
      const meta = chunk.batchMetaMap.get(mesh)
      if (!meta) continue
      const pIdx = meta.placementIndices[instanceId]
      if (pIdx === undefined || pIdx < 0) return []
      return chunk.placementRanges[pIdx] ?? []
    }
    return []
  }

  /** Update shadow, culling, batching, chunking, or material-variant flags on existing meshes. */
  setRenderOptions(partial: Partial<InstancedSynthesisOptions>): void {
    if (partial.castShadow !== undefined) this.viewOptions.castShadow = partial.castShadow
    if (partial.receiveShadow !== undefined) this.viewOptions.receiveShadow = partial.receiveShadow
    if (partial.frustumCulled !== undefined) this.viewOptions.frustumCulled = partial.frustumCulled
    if (partial.batchMode !== undefined) this.viewOptions.batchMode = partial.batchMode
    if (partial.worldChunkSize !== undefined) this.viewOptions.worldChunkSize = partial.worldChunkSize
    if ('materialVariant' in partial) this.viewOptions.materialVariant = partial.materialVariant

    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.meshes.length; i++) {
        const mesh = chunk.meshes[i]
        mesh.castShadow = this.viewOptions.castShadow
        mesh.receiveShadow = this.viewOptions.receiveShadow
        mesh.frustumCulled = this.viewOptions.frustumCulled
      }
    }
  }

  /** Per-frame update hook (no-op for static geometry; present for repo convention parity). */
  update(): void {
    // Static batched meshes require no per-frame CPU work.
  }

  /** Dispose all chunk meshes, merged geometries, and cached mirrored geometries without touching `library` (idempotent). */
  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    this.clearAllChunks()
    for (const g of this.ownedMirroredGeos) g.dispose()
    this.ownedMirroredGeos.clear()
  }

  private getMirroredGeometry(source: BufferGeometry): BufferGeometry {
    let cached = this.mirroredGeoCache.get(source)
    if (!cached) {
      cached = buildMirroredGeometry(source)
      this.mirroredGeoCache.set(source, cached)
      this.ownedMirroredGeos.add(cached)
    }
    return cached
  }

  private mountChunk(key: string, placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    if (this.viewOptions.batchMode === 'instanced') {
      this.mountChunkInstanced(key, placements, library)
      return
    }
    this.mountChunkMerged(key, placements, library)
  }

  private mountChunkMerged(key: string, placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    const group = new Group()
    group.name = `SynthesisChunk(${key})`
    const meshes: Mesh[] = []
    const ownedGeometries: BufferGeometry[] = []
    const placementMap = new Map<Mesh, readonly SynthesisPlacement[]>()
    const batchMetaMap = new Map<Mesh, SynthesisMergedBatchMeta>()
    const placementRanges: SynthesisPlacementVertexRange[][] = Array.from({ length: placements.length }, () => [])

    const byMaterial = new Map<Material, PendingPart[]>()
    let matBuf = new Float32Array(Math.max(128, placements.length * 4) * 16)
    let matCursor = 0

    const pos = new Vector3()
    const euler = new Euler(0, 0, 0, 'XYZ')
    const quat = new Quaternion()
    const scale = new Vector3()
    const placementMat = new Matrix4()
    const finalMat = new Matrix4()
    const normalMat = new Matrix3()
    const tmpMat4 = new Matrix4()

    let totalInstances = 0
    const defaultVariant = this.viewOptions.materialVariant

    for (let pIdx = 0; pIdx < placements.length; pIdx++) {
      const p = placements[pIdx]
      const loaded = library.get(p.assetId)
      if (!loaded || loaded.parts.length === 0) continue

      const sx = p.scale ? p.scale[0] : 1
      const sy = p.scale ? p.scale[1] : 1
      const sz = p.scale ? p.scale[2] : 1
      const mirrored = sx * sy * sz < 0

      pos.set(p.position[0], p.position[1], p.position[2])
      euler.set(p.rotation[0], p.rotation[1], p.rotation[2], 'XYZ')
      quat.setFromEuler(euler)
      scale.set(mirrored ? Math.abs(sx) : sx, sy, sz)
      placementMat.compose(pos, quat, scale)

      const placementVariant = typeof p.meta?.variant === 'string' ? p.meta.variant : defaultVariant

      for (let partIdx = 0; partIdx < loaded.parts.length; partIdx++) {
        const part = loaded.parts[partIdx]
        const baseGeo = mirrored ? this.getMirroredGeometry(part.geometry) : part.geometry
        const posAttr = baseGeo.getAttribute('position')
        if (!posAttr || posAttr.count === 0) continue

        finalMat.multiplyMatrices(placementMat, part.localMatrix)
        if (matCursor + 16 > matBuf.length) {
          const grown = new Float32Array(matBuf.length * 2)
          grown.set(matBuf)
          matBuf = grown
        }
        matBuf.set(finalMat.elements, matCursor)
        const matOffset = matCursor
        matCursor += 16

        const mat = resolvePartMaterial(part, placementVariant)
        let bucket = byMaterial.get(mat)
        if (!bucket) {
          bucket = []
          byMaterial.set(mat, bucket)
        }
        bucket.push({ placement: p, placementIndex: pIdx, geometry: baseGeo, matOffset })
        totalInstances++
      }
    }

    let batchIdx = 0
    for (const [material, entries] of byMaterial) {
      const entryCount = entries.length
      let totalVerts = 0
      let totalIndices = 0
      let anyUv = false
      let anyUv1 = false
      let anyTan = false

      for (let i = 0; i < entryCount; i++) {
        const geo = entries[i].geometry
        const posAttr = geo.getAttribute('position')
        const idxAttr = geo.getIndex()
        totalVerts += posAttr.count
        totalIndices += idxAttr ? idxAttr.count : posAttr.count
        if (geo.getAttribute('uv')) anyUv = true
        if (geo.getAttribute('uv1')) anyUv1 = true
        if (geo.getAttribute('tangent')) anyTan = true
      }
      if (totalVerts === 0 || totalIndices === 0) continue

      const needsVolumeAttrs = Boolean((material.userData as Record<string, unknown>)[VOLUME_ATTR_TAG])
      const positions = new Float32Array(totalVerts * 3)
      const normals = new Float32Array(totalVerts * 3)
      const uvs = anyUv ? new Float32Array(totalVerts * 2) : null
      const uv1s = anyUv1 ? new Float32Array(totalVerts * 2) : null
      const tangents = anyTan ? new Float32Array(totalVerts * 4) : null
      const tintArr = needsVolumeAttrs ? new Float32Array(totalVerts * 3) : null
      const wearArr = needsVolumeAttrs ? new Float32Array(totalVerts) : null
      const emissionArr = needsVolumeAttrs ? new Float32Array(totalVerts) : null
      const aoArr = needsVolumeAttrs ? new Float32Array(totalVerts) : null
      const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices)

      const batchPlacements: SynthesisPlacement[] = new Array(entryCount)
      const vertStarts = new Uint32Array(entryCount + 1)
      const triStarts = new Uint32Array(entryCount + 1)
      const batchPlacementIndices = new Int32Array(entryCount)

      let minX = Number.POSITIVE_INFINITY
      let minY = Number.POSITIVE_INFINITY
      let minZ = Number.POSITIVE_INFINITY
      let maxX = Number.NEGATIVE_INFINITY
      let maxY = Number.NEGATIVE_INFINITY
      let maxZ = Number.NEGATIVE_INFINITY

      let vertCursor = 0
      let idxCursor = 0

      for (let eIdx = 0; eIdx < entryCount; eIdx++) {
        const entry = entries[eIdx]
        const geo = entry.geometry
        const posAttr = geo.getAttribute('position')
        const normAttr = geo.getAttribute('normal')
        const uvAttr = geo.getAttribute('uv')
        const uv1Attr = geo.getAttribute('uv1')
        const tanAttr = geo.getAttribute('tangent')
        const idxAttr = geo.getIndex()
        const vCount = posAttr.count
        const iCount = idxAttr ? idxAttr.count : vCount

        batchPlacements[eIdx] = entry.placement
        batchPlacementIndices[eIdx] = entry.placementIndex
        vertStarts[eIdx] = vertCursor
        triStarts[eIdx] = (idxCursor / 3) | 0

        const { tR, tG, tB, wear, emission } = resolvePlacementVariation(entry.placement)

        const mo = entry.matOffset
        const m0 = matBuf[mo]
        const m1 = matBuf[mo + 1]
        const m2 = matBuf[mo + 2]
        const m4 = matBuf[mo + 4]
        const m5 = matBuf[mo + 5]
        const m6 = matBuf[mo + 6]
        const m8 = matBuf[mo + 8]
        const m9 = matBuf[mo + 9]
        const m10 = matBuf[mo + 10]
        const m12 = matBuf[mo + 12]
        const m13 = matBuf[mo + 13]
        const m14 = matBuf[mo + 14]

        tmpMat4.fromArray(matBuf, mo)
        normalMat.getNormalMatrix(tmpMat4)
        const ne = normalMat.elements
        const n0 = ne[0]
        const n1 = ne[1]
        const n2 = ne[2]
        const n3 = ne[3]
        const n4 = ne[4]
        const n5 = ne[5]
        const n6 = ne[6]
        const n7 = ne[7]
        const n8 = ne[8]

        const baseVert = vertCursor
        const posArr = posAttr.array
        const normArr = normAttr?.array
        const uvSrcArr = uvAttr?.array
        const uv1SrcArr = uv1Attr?.array
        const tanSrcArr = tanAttr?.array
        const flipTangentW = tmpMat4.determinant() < 0 ? -1 : 1

        for (let i = 0; i < vCount; i++) {
          const s3 = i * 3
          const px = posArr[s3]
          const py = posArr[s3 + 1]
          const pz = posArr[s3 + 2]

          const wx = m0 * px + m4 * py + m8 * pz + m12
          const wy = m1 * px + m5 * py + m9 * pz + m13
          const wz = m2 * px + m6 * py + m10 * pz + m14

          const d3 = vertCursor * 3
          positions[d3] = wx
          positions[d3 + 1] = wy
          positions[d3 + 2] = wz

          if (wx < minX) minX = wx
          if (wy < minY) minY = wy
          if (wz < minZ) minZ = wz
          if (wx > maxX) maxX = wx
          if (wy > maxY) maxY = wy
          if (wz > maxZ) maxZ = wz

          if (normArr) {
            const nx = normArr[s3]
            const ny = normArr[s3 + 1]
            const nz = normArr[s3 + 2]
            const rnx = n0 * nx + n3 * ny + n6 * nz
            const rny = n1 * nx + n4 * ny + n7 * nz
            const rnz = n2 * nx + n5 * ny + n8 * nz
            const len = Math.hypot(rnx, rny, rnz)
            if (len > 1e-8) {
              const inv = 1 / len
              normals[d3] = rnx * inv
              normals[d3 + 1] = rny * inv
              normals[d3 + 2] = rnz * inv
            } else {
              normals[d3] = 0
              normals[d3 + 1] = 1
              normals[d3 + 2] = 0
            }
          } else {
            normals[d3] = 0
            normals[d3 + 1] = 1
            normals[d3 + 2] = 0
          }

          if (uvs) {
            const d2 = vertCursor * 2
            if (uvSrcArr) {
              const s2 = i * 2
              uvs[d2] = uvSrcArr[s2]
              uvs[d2 + 1] = uvSrcArr[s2 + 1]
            } else {
              uvs[d2] = 0
              uvs[d2 + 1] = 0
            }
          }
          if (uv1s) {
            const d2 = vertCursor * 2
            const s2 = i * 2
            if (uv1SrcArr) {
              uv1s[d2] = uv1SrcArr[s2]
              uv1s[d2 + 1] = uv1SrcArr[s2 + 1]
            } else if (uvSrcArr) {
              uv1s[d2] = uvSrcArr[s2]
              uv1s[d2 + 1] = uvSrcArr[s2 + 1]
            } else {
              uv1s[d2] = 0
              uv1s[d2 + 1] = 0
            }
          }
          if (tangents) {
            const d4 = vertCursor * 4
            if (tanSrcArr) {
              const s4 = i * 4
              const tx = tanSrcArr[s4]
              const ty = tanSrcArr[s4 + 1]
              const tz = tanSrcArr[s4 + 2]
              const rtx = m0 * tx + m4 * ty + m8 * tz
              const rty = m1 * tx + m5 * ty + m9 * tz
              const rtz = m2 * tx + m6 * ty + m10 * tz
              const tlen = Math.hypot(rtx, rty, rtz)
              const tinv = tlen > 1e-8 ? 1 / tlen : 1
              tangents[d4] = rtx * tinv
              tangents[d4 + 1] = rty * tinv
              tangents[d4 + 2] = rtz * tinv
              tangents[d4 + 3] = tanSrcArr[s4 + 3] * flipTangentW
            } else {
              tangents[d4] = 1
              tangents[d4 + 1] = 0
              tangents[d4 + 2] = 0
              tangents[d4 + 3] = flipTangentW
            }
          }

          if (tintArr && wearArr && emissionArr) {
            tintArr[d3] = tR
            tintArr[d3 + 1] = tG
            tintArr[d3 + 2] = tB
            wearArr[vertCursor] = wear
            emissionArr[vertCursor] = emission
          }
          vertCursor++
        }

        if (idxAttr) {
          const srcIdx = idxAttr.array
          for (let i = 0; i < iCount; i++) {
            indices[idxCursor++] = baseVert + srcIdx[i]
          }
        } else {
          for (let i = 0; i < vCount; i++) {
            indices[idxCursor++] = baseVert + i
          }
        }
      }

      vertStarts[entryCount] = vertCursor
      triStarts[entryCount] = (idxCursor / 3) | 0

      if (aoArr) {
        const baseY = Number.isFinite(minY) ? minY : 0
        for (let vIdx = 0; vIdx < vertCursor; vIdx++) {
          const wy = positions[vIdx * 3 + 1]
          const ny = normals[vIdx * 3 + 1]
          const hRel = Math.max(0, Math.min(1, (wy - baseY) / 1.25))
          const plinth = 0.62 + 0.38 * (hRel * hRel * (3 - 2 * hRel))
          const hemi = Math.max(0.68, Math.min(1, 0.86 + 0.14 * ny))
          aoArr[vIdx] = plinth * hemi
        }
      }

      const mergedGeo = new BufferGeometry()
      mergedGeo.setAttribute('position', new BufferAttribute(positions, 3))
      mergedGeo.setAttribute('normal', new BufferAttribute(normals, 3))
      if (uvs) mergedGeo.setAttribute('uv', new BufferAttribute(uvs, 2))
      if (uv1s) mergedGeo.setAttribute('uv1', new BufferAttribute(uv1s, 2))
      if (tangents) mergedGeo.setAttribute('tangent', new BufferAttribute(tangents, 4))
      if (tintArr && wearArr && emissionArr) {
        mergedGeo.setAttribute('aTint', new BufferAttribute(tintArr, 3))
        mergedGeo.setAttribute('aWear', new BufferAttribute(wearArr, 1))
        mergedGeo.setAttribute('aEmission', new BufferAttribute(emissionArr, 1))
        if (aoArr) mergedGeo.setAttribute(VERTEX_AO_ATTR, new BufferAttribute(aoArr, 1))
      }
      mergedGeo.setIndex(new BufferAttribute(indices, 1))

      const box = new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ))
      mergedGeo.boundingBox = box
      const sphere = new Sphere()
      box.getBoundingSphere(sphere)
      mergedGeo.boundingSphere = sphere
      ownedGeometries.push(mergedGeo)

      const mesh = new Mesh(mergedGeo, material)
      mesh.name = `SynthesisBatch(${key}:${material.name || batchIdx})`
      mesh.castShadow = this.viewOptions.castShadow
      mesh.receiveShadow = this.viewOptions.receiveShadow
      mesh.frustumCulled = this.viewOptions.frustumCulled

      for (let eIdx = 0; eIdx < entryCount; eIdx++) {
        const pIdx = batchPlacementIndices[eIdx]
        placementRanges[pIdx].push({
          mesh,
          start: vertStarts[eIdx],
          count: vertStarts[eIdx + 1] - vertStarts[eIdx]
        })
      }

      group.add(mesh)
      meshes.push(mesh)
      placementMap.set(mesh, batchPlacements)
      batchMetaMap.set(mesh, {
        placements: batchPlacements,
        vertStarts,
        triStarts,
        placementIndices: batchPlacementIndices
      })
      batchIdx++
    }

    this.object.add(group)
    this.chunks.set(key, {
      group,
      meshes,
      ownedGeometries,
      placementMap,
      batchMetaMap,
      placementRanges,
      instanceCount: totalInstances
    })
  }

  private mountChunkInstanced(key: string, placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    const defaultVariant = this.viewOptions.materialVariant
    const buckets = new Map<
      string,
      {
        readonly assetId: string
        readonly mirrored: boolean
        readonly variant?: string
        readonly items: SynthesisPlacement[]
      }
    >()

    for (let i = 0; i < placements.length; i++) {
      const p = placements[i]
      const sx = p.scale ? p.scale[0] : 1
      const sy = p.scale ? p.scale[1] : 1
      const sz = p.scale ? p.scale[2] : 1
      const mirrored = sx * sy * sz < 0
      const variant = typeof p.meta?.variant === 'string' ? p.meta.variant : defaultVariant
      const bKey = `${p.assetId}${mirrored ? '#M' : ''}${variant ? `@${variant}` : ''}`
      let bucket = buckets.get(bKey)
      if (!bucket) {
        bucket = { assetId: p.assetId, mirrored, variant, items: [] }
        buckets.set(bKey, bucket)
      }
      bucket.items.push(p)
    }

    const group = new Group()
    group.name = `SynthesisChunk(${key})`
    const meshes: Mesh[] = []
    const ownedGeometries: BufferGeometry[] = []
    const placementMap = new Map<Mesh, readonly SynthesisPlacement[]>()
    const batchMetaMap = new Map<Mesh, SynthesisMergedBatchMeta>()
    let totalInstances = 0

    const pos = new Vector3()
    const euler = new Euler(0, 0, 0, 'XYZ')
    const quat = new Quaternion()
    const scale = new Vector3()
    const placementMat = new Matrix4()
    const finalMat = new Matrix4()
    const partBox = new Box3()
    const meshBox = new Box3()

    for (const bucket of buckets.values()) {
      const loaded = library.get(bucket.assetId)
      if (!loaded || loaded.parts.length === 0) continue
      const list = bucket.items

      for (let partIdx = 0; partIdx < loaded.parts.length; partIdx++) {
        const part = loaded.parts[partIdx]
        const baseGeo = bucket.mirrored ? this.getMirroredGeometry(part.geometry) : part.geometry
        const mat = resolvePartMaterial(part, bucket.variant)
        const needsVolumeAttrs = Boolean((mat.userData as Record<string, unknown>)[VOLUME_ATTR_TAG])
        let instGeo = baseGeo
        if (needsVolumeAttrs) {
          const shell = createInstancedShell(baseGeo)
          const tintArr = new Float32Array(list.length * 3)
          const wearArr = new Float32Array(list.length)
          const emissionArr = new Float32Array(list.length)
          const aoArr = new Float32Array(list.length)
          for (let i = 0; i < list.length; i++) {
            const v = resolvePlacementVariation(list[i])
            tintArr[i * 3] = v.tR
            tintArr[i * 3 + 1] = v.tG
            tintArr[i * 3 + 2] = v.tB
            wearArr[i] = v.wear
            emissionArr[i] = v.emission
            aoArr[i] = list[i].position[1] < 0.5 ? 0.85 : 1.0
          }
          shell.setAttribute('aTint', new InstancedBufferAttribute(tintArr, 3))
          shell.setAttribute('aWear', new InstancedBufferAttribute(wearArr, 1))
          shell.setAttribute('aEmission', new InstancedBufferAttribute(emissionArr, 1))
          shell.setAttribute(VERTEX_AO_ATTR, new InstancedBufferAttribute(aoArr, 1))
          ownedGeometries.push(shell)
          instGeo = shell
        }
        const mesh = new InstancedMesh(instGeo, mat, list.length)
        mesh.name = `${bucket.assetId}${bucket.mirrored ? '#M' : ''}#${partIdx}`
        mesh.castShadow = this.viewOptions.castShadow
        mesh.receiveShadow = this.viewOptions.receiveShadow
        mesh.frustumCulled = this.viewOptions.frustumCulled

        if (!baseGeo.boundingBox) baseGeo.computeBoundingBox()
        const geoBox = baseGeo.boundingBox
        meshBox.makeEmpty()

        for (let i = 0; i < list.length; i++) {
          const item = list[i]
          pos.set(item.position[0], item.position[1], item.position[2])
          euler.set(item.rotation[0], item.rotation[1], item.rotation[2], 'XYZ')
          quat.setFromEuler(euler)
          if (item.scale) {
            scale.set(bucket.mirrored ? Math.abs(item.scale[0]) : item.scale[0], item.scale[1], item.scale[2])
          } else {
            scale.set(1, 1, 1)
          }
          placementMat.compose(pos, quat, scale)
          finalMat.multiplyMatrices(placementMat, part.localMatrix)
          mesh.setMatrixAt(i, finalMat)

          if (geoBox) {
            partBox.copy(geoBox).applyMatrix4(finalMat)
            meshBox.union(partBox)
          }
        }

        mesh.instanceMatrix.needsUpdate = true
        if (!meshBox.isEmpty()) {
          mesh.boundingBox = meshBox.clone()
          const sphere = new Sphere()
          meshBox.getBoundingSphere(sphere)
          mesh.boundingSphere = sphere
        }

        group.add(mesh)
        meshes.push(mesh)
        placementMap.set(mesh, list)
        totalInstances += list.length
      }
    }

    this.object.add(group)
    this.chunks.set(key, {
      group,
      meshes,
      ownedGeometries,
      placementMap,
      batchMetaMap,
      placementRanges: [],
      instanceCount: totalInstances
    })
  }

  private removeChunk(key: string): void {
    const entry = this.chunks.get(key)
    if (!entry) return
    this.object.remove(entry.group)
    for (let i = 0; i < entry.meshes.length; i++) {
      const mesh = entry.meshes[i]
      if (mesh instanceof InstancedMesh) mesh.dispose()
    }
    for (let i = 0; i < entry.ownedGeometries.length; i++) {
      entry.ownedGeometries[i].dispose()
    }
    this.chunks.delete(key)
  }

  private clearAllChunks(): void {
    for (const key of [...this.chunks.keys()]) {
      this.removeChunk(key)
    }
  }
}
