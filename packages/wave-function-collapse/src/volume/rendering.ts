/**
 * Three.js instanced rendering layer for the dual-grid volume pipeline:
 * - Per-instance `aTint` (vec3), `aWear` (float), and `aEmission` (float) via `InstancedBufferAttribute`
 *   read by TSL nodes on `MeshStandardNodeMaterial` (or `onBeforeCompile` on classic `MeshStandardMaterial`),
 *   so buildings vary cleanly with zero per-building material variants.
 * - Mirrored-winding-safe `VolumeInstancedView` (bakes negative-scale X-mirror + reversed triangle winding
 *   into cached mirrored geometries sharing the exact same material, avoiding inside-out normals/shadows).
 * - Chunked (`16×8×16`) live updates and imperative `VolumeBuildingModel` controller.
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
  MeshStandardNodeMaterial,
  Quaternion,
  Sphere,
  Vector3,
  type Material
} from 'three/webgpu'
import { attribute, clamp, float, max, mix, texture, uniform, uv, vec3 } from 'three/tsl'
import { applyContactAO, glassFresnelColorNode, specularAARoughnessNode, worldMicroReliefNode } from 'threejs-sky'
import type { SynthesisPlacement, Vec3 } from '../core/base.ts'
import { pickMaterialVariantForSeed, resolvePartMaterial, type AssetLibrary } from '../three/assets.ts'
import { DEFAULT_INSTANCED_VIEW_OPTIONS, type InstancedSynthesisOptions } from '../three/instancing.ts'
import { buildGreedyColliders, type VolumeColliderBox } from './colliders.ts'
import type { ConfigSetManifest } from './configset.ts'
import {
  DEFAULT_CHUNK_SIZE,
  VolumeDetailSession,
  buildVolumeChunks,
  detailSolutionToPlacements,
  type DetailSolution,
  type DetailSolveOptions,
  type VolumeChunk
} from './detail-wfc.ts'
import {
  createSyntheticConfigSetAssetLibrary,
  loadConfigSetAssetLibrary,
  loadConfigSetManifest
} from './synthetic-meshes.ts'
import type { VolumeBounds, VolumeGrid } from './volume-grid.ts'
import type { VolumeSolverClient } from './worker-protocol.ts'

/** Attribute names bound onto every instanced geometry rendered by {@link VolumeInstancedView}. */
export const VOLUME_INSTANCE_ATTRIBUTES = {
  tint: 'aTint',
  wear: 'aWear',
  emission: 'aEmission'
} as const

/** Options for {@link applyInstanceAttributesToMaterial}. */
export interface InstanceAttributeMaterialOptions {
  /** Whether this material responds to `aEmission` (e.g. glazing / lit windows, default `false`). */
  readonly enableEmission?: boolean
  /** Emissive tint RGB `[r, g, b]` scaled by `aEmission` (default warm tungsten `[1.0, 0.85, 0.6]`). */
  readonly emissiveColor?: Vec3
  /** Emissive intensity multiplier (default `1.2`). */
  readonly emissiveStrength?: number
  /** Maximum roughness increase added by `aWear` (default `0.15`). */
  readonly wearRoughnessBoost?: number
}

// biome-ignore lint/suspicious/noExplicitAny: TSL node graphs are dynamically typed in three/tsl
type TslNode = any

const INSTANCE_ATTR_TAG = '__wfcVolumeInstanceAttrsApplied'
const SKY_COLOR_TAG = '__wfcSkyColorApplied'
const SKY_ROUGH_TAG = '__wfcSkyRoughApplied'
const SKY_AO_TAG = '__wfcSkyAoApplied'
const VERTEX_AO_ATTR = 'aAo'

/**
 * Wire per-instance `aTint` (vec3), `aWear` (float), `aEmission` (float), and baked `aAo` (float)
 * attributes onto a shared material without cloning or branching materials per building.
 *
 * Delegates micro-relief, specular AA, glazing Fresnel, and contact AO to `threejs-sky`, samples
 * `roughnessMap`/`aoMap`/`metalnessMap` explicitly in TSL, enforces dark-variant linear albedo floor,
 * and exposes `material.userData.uEmissionGain` for sun-driven window emission control. Idempotent.
 */
export function applyInstanceAttributesToMaterial<T extends Material>(
  material: T,
  options: InstanceAttributeMaterialOptions = {}
): T {
  const ud = material.userData as Record<string, unknown>
  if (ud[INSTANCE_ATTR_TAG]) return material
  ud[INSTANCE_ATTR_TAG] = true

  const isGlass = /glass|glaz|window|pane|vitrine/i.test(material.name || '') || Boolean(options.enableEmission)
  const enableEmission = options.enableEmission ?? isGlass
  const emissiveColor = options.emissiveColor ?? [1.0, 0.85, 0.6]
  const emissiveStrength = options.emissiveStrength ?? (isGlass ? 0.42 : 1.2)
  const wearRoughnessBoost = options.wearRoughnessBoost ?? (isGlass ? 0.05 : 0.15)
  const uEmissionGain = uniform(1) as TslNode
  ud.uEmissionGain = uEmissionGain

  if (material instanceof MeshStandardNodeMaterial) {
    const aTint = attribute(VOLUME_INSTANCE_ATTRIBUTES.tint, 'vec3') as TslNode
    const aWear = attribute(VOLUME_INSTANCE_ATTRIBUTES.wear, 'float') as TslNode
    const aEmission = attribute(VOLUME_INSTANCE_ATTRIBUTES.emission, 'float') as TslNode
    const aAo = attribute(VERTEX_AO_ATTR, 'float') as TslNode

    const hasSkyColor = Boolean(ud[SKY_COLOR_TAG])
    const hasSkyRough = Boolean(ud[SKY_ROUGH_TAG])
    const hasSkyAo = Boolean(ud[SKY_AO_TAG])

    const relief =
      !isGlass && (!hasSkyColor || !hasSkyRough)
        ? worldMicroReliefNode({
            macroScale: 0.48,
            grainScale: 8.0,
            albedoContrast: material.map ? 0.06 : 0.12,
            roughnessContrast: material.roughnessMap ? 0.04 : 0.08,
            fadeStart: 18,
            fadeEnd: 130
          })
        : null

    const wearDarken = float(1).sub(aWear.mul(isGlass ? 0.05 : 0.14)) as TslNode
    const baseColor = vec3(material.color.r, material.color.g, material.color.b) as TslNode
    const prevColorNode = material.colorNode as TslNode | null
    const mapColor = material.map ? (texture(material.map).rgb as TslNode).mul(baseColor) : baseColor

    let baseAlbedo: TslNode
    if (prevColorNode) {
      baseAlbedo = prevColorNode
    } else if (isGlass) {
      const lum = material.color.r * 0.2126 + material.color.g * 0.7152 + material.color.b * 0.0722
      const interiorColor = material.map || lum > 0.32 ? '#0e1924' : material.color.getHex()
      const fresnelCol = glassFresnelColorNode({
        interiorColor,
        skyReflectColor: '#8fb4d8',
        f0: 0.06,
        reflectStrength: 1.05
      }) as TslNode
      baseAlbedo = material.map ? (mix(mapColor, fresnelCol, 0.45) as TslNode) : fresnelCol
    } else {
      baseAlbedo = relief ? (mapColor.mul(relief.albedoMod as TslNode) as TslNode) : mapColor
    }

    const minAlbedo = isGlass ? 0.015 : 0.04
    const shadedCol = baseAlbedo.mul(aTint).mul(wearDarken) as TslNode
    material.colorNode = max(shadedCol, vec3(minAlbedo))
    ud[SKY_COLOR_TAG] = true

    const prevAoNode = material.aoNode as TslNode | null
    if (hasSkyAo) {
      const combinedAo = (prevAoNode ?? float(1)).mul(mix(float(1), aAo, 0.5)) as TslNode
      material.aoNode = clamp(combinedAo, 0.36, 1.0)
    } else {
      const aoTex = material.aoMap
        ? mix(
            float(1),
            texture(material.aoMap, material.aoMap.channel === 1 ? uv(1) : uv()).r as TslNode,
            material.aoMapIntensity ?? 1
          )
        : float(1)
      const combinedAo = (aoTex as TslNode).mul(mix(float(1), aAo, 0.55)) as TslNode
      material.aoNode = prevAoNode ? prevAoNode.mul(combinedAo) : combinedAo
      applyContactAO(material, {
        space: 'local',
        height: 1.0,
        strength: isGlass ? 0.12 : 0.28,
        creviceStrength: isGlass ? 0.1 : 0.22,
        floor: 0.42
      })
      material.aoNode = clamp(material.aoNode as TslNode, 0.36, 1.0)
      ud[SKY_AO_TAG] = true
    }

    const minRough = isGlass ? 0.05 : material.metalness > 0.5 ? 0.12 : 0.25
    const prevRoughNode = material.roughnessNode as TslNode | null
    if (hasSkyRough && prevRoughNode) {
      material.roughnessNode = clamp(prevRoughNode.add(aWear.mul(wearRoughnessBoost)), minRough, 0.98)
    } else {
      const baseRough = float(typeof material.roughness === 'number' ? material.roughness : 0.85) as TslNode
      const sampledRough = material.roughnessMap
        ? ((texture(material.roughnessMap).g as TslNode).mul(baseRough) as TslNode)
        : baseRough
      let roughInput = (prevRoughNode ?? sampledRough).add(aWear.mul(wearRoughnessBoost)) as TslNode
      if (relief) {
        roughInput = roughInput.add(relief.roughnessMod as TslNode) as TslNode
      }
      const clampedInput = clamp(roughInput, 0.04, 0.98) as TslNode
      const aaRough = specularAARoughnessNode(clampedInput, isGlass ? 0.35 : 0.42) as TslNode
      material.roughnessNode = clamp(max(aaRough, float(minRough)), minRough, 0.98)
      ud[SKY_ROUGH_TAG] = true
    }

    if (material.metalnessMap && !material.metalnessNode) {
      const baseMetal = float(typeof material.metalness === 'number' ? material.metalness : 1)
      material.metalnessNode = (texture(material.metalnessMap).b as TslNode).mul(baseMetal)
    }

    if (enableEmission) {
      material.envMapIntensity = Math.max(material.envMapIntensity ?? 1, 1.35)
      const glow = vec3(emissiveColor[0], emissiveColor[1], emissiveColor[2]).mul(
        aEmission.mul(emissiveStrength).mul(uEmissionGain)
      )
      const prevEmissive = material.emissiveNode as TslNode | null
      material.emissiveNode = prevEmissive ? prevEmissive.add(glow) : glow
    }
    material.needsUpdate = true
    return material
  }

  // Fallback for classic non-node three.js Shader/Standard materials via onBeforeCompile.
  const prevCompile = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aTint;
attribute float aWear;
attribute float aEmission;
attribute float aAo;
varying vec3 vInstanceTint;
varying float vInstanceWear;
varying float vInstanceEmission;
varying float vInstanceAo;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vInstanceTint = aTint;
vInstanceWear = aWear;
vInstanceEmission = aEmission;
vInstanceAo = aAo;`
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vInstanceTint;
varying float vInstanceWear;
varying float vInstanceEmission;
varying float vInstanceAo;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
diffuseColor.rgb = max(diffuseColor.rgb * vInstanceTint * (1.0 - vInstanceWear * 0.14), vec3(${isGlass ? '0.015' : '0.04'}));`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + vInstanceWear * ${wearRoughnessBoost.toFixed(3)}, ${isGlass ? '0.10' : '0.25'}, 0.98);`
      )
    if (enableEmission) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance += vec3(${emissiveColor[0].toFixed(3)}, ${emissiveColor[1].toFixed(3)}, ${emissiveColor[2].toFixed(3)}) * (vInstanceEmission * ${emissiveStrength.toFixed(3)});`
      )
    }
  }
  material.needsUpdate = true
  return material
}

/**
 * Create a lightweight wrapper `BufferGeometry` that shares all vertex attributes with `source`
 * so per-`InstancedMesh` `InstancedBufferAttribute`s can be attached without mutating the library geometry.
 */
function createInstancedGeometryShell(source: BufferGeometry): BufferGeometry {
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

/**
 * Create an X-mirrored copy of `source` with negated `position.x`, negated `normal.x`, and swapped
 * triangle winding `(v1 <-> v2)` so mirrored instances render with positive determinant (`scale = [1, 1, 1]`),
 * outward normals, and accurate `FrontSide` culling/shadows using the exact same shared material.
 */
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

/** Batching strategy used by {@link VolumeInstancedView}. */
export type VolumeBatchMode = 'merged' | 'instanced'

/** Rendering options for {@link VolumeInstancedView}. */
export interface VolumeInstancedViewOptions extends InstancedSynthesisOptions {
  /**
   * Draw-call batching strategy per chunk:
   * - `'merged'` (default): merges all placement sub-parts sharing a `Material` across subtypes and
   *   mirrors into one indexed `Mesh` per material per chunk (draw calls scale strictly with material count).
   * - `'instanced'`: legacy one `InstancedMesh` per `(assetId, mirrored, materialPart)` per chunk.
   */
  batchMode: VolumeBatchMode
  /** Optional `KHR_materials_variants` palette name applied to placements that do not specify `meta.variant`. */
  materialVariant?: string
}

/** Per-placement vertex slice inside a merged per-material chunk `Mesh`. */
export interface PlacementVertexRange {
  readonly mesh: Mesh
  readonly start: number
  readonly count: number
}

/** Metadata exposed for a merged per-material chunk `Mesh` (picking, hover tinting & collapse animation). */
export interface MergedBatchMeta {
  readonly placements: readonly SynthesisPlacement[]
  readonly vertStarts: Uint32Array
  readonly triStarts: Uint32Array
  readonly placementIndices: Int32Array
}

interface ChunkEntry {
  readonly group: Group
  readonly meshes: Mesh[]
  readonly ownedGeometries: BufferGeometry[]
  readonly ownedShells: BufferGeometry[]
  readonly placementMap: Map<Mesh, readonly SynthesisPlacement[]>
  readonly batchMetaMap: Map<Mesh, MergedBatchMeta>
  readonly placementRanges: PlacementVertexRange[][]
  readonly instanceCount: number
}

interface PendingBatchPart {
  readonly placement: SynthesisPlacement
  readonly placementIndex: number
  readonly geometry: BufferGeometry
  readonly matOffset: number
}

/**
 * Chunked three.js view for dual-grid volume placements supporting:
 * - per-material merged chunk batching (`batchMode: 'merged'`, default) so draw calls scale strictly
 *   with distinct material count rather than subtype count, plus optional `'instanced'` mode,
 * - per-placement `aTint`, `aWear`, `aEmission` attributes (zero material variants),
 * - mirrored-winding-safe negative-scale handling,
 * - chunked (`16×8×16`) incremental rebuilds, and
 * - raycast `(mesh, faceIndex | instanceId) -> SynthesisPlacement` lookup.
 */
export class VolumeInstancedView {
  /** Root `Group` to attach to your three.js scene. */
  readonly object: Group
  private viewOptions: VolumeInstancedViewOptions
  private readonly chunks = new Map<string, ChunkEntry>()
  private readonly mirroredGeoCache = new WeakMap<BufferGeometry, BufferGeometry>()
  private readonly ownedMirroredGeos = new Set<BufferGeometry>()
  private isDisposed = false

  /** Create a new volume view with optional batching, shadow, and culling flags. */
  constructor(options?: Partial<VolumeInstancedViewOptions>) {
    this.object = new Group()
    this.object.name = 'VolumeInstancedView'
    this.viewOptions = { ...DEFAULT_INSTANCED_VIEW_OPTIONS, batchMode: 'merged', ...options }
  }

  /** Active batching mode (`'merged'` default or `'instanced'`). */
  get batchMode(): VolumeBatchMode {
    return this.viewOptions.batchMode
  }

  /** Active `KHR_materials_variants` palette override (if set). */
  get materialVariant(): string | undefined {
    return this.viewOptions.materialVariant
  }

  /** All active renderable `Mesh` (merged per-material or `InstancedMesh`) objects across all mounted chunks. */
  get meshes(): Mesh[] {
    const out: Mesh[] = []
    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.meshes.length; i++) out.push(chunk.meshes[i])
    }
    return out
  }

  /** Total draw calls across all chunks (scales with material count per chunk in `'merged'` mode). */
  get drawCallCount(): number {
    let n = 0
    for (const chunk of this.chunks.values()) n += chunk.meshes.length
    return n
  }

  /** Total placement-part instances rendered across all chunks. */
  get instanceCount(): number {
    let n = 0
    for (const chunk of this.chunks.values()) n += chunk.instanceCount
    return n
  }

  /** Number of currently mounted non-empty spatial chunks. */
  get chunkCount(): number {
    return this.chunks.size
  }

  /** Whether {@link dispose} has been called. */
  get disposed(): boolean {
    return this.isDisposed
  }

  /** Rebuild the entire view from a flat list of {@link SynthesisPlacement} items (stored in one chunk `'all'`). */
  setPlacements(placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    if (this.isDisposed) return
    this.clearAllChunks()
    if (placements.length === 0) return
    this.mountChunk('all', placements, library)
  }

  /** Replace all chunks with a chunked list from {@link buildVolumeChunks}. */
  setChunks(chunks: readonly VolumeChunk[], library: AssetLibrary): void {
    if (this.isDisposed) return
    this.clearAllChunks()
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]
      if (c.placements.length > 0) {
        this.mountChunk(c.key, c.placements, library)
      }
    }
  }

  /** Incrementally replace (or remove if empty) a single spatial chunk by `key`. */
  updateChunk(key: string, placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    if (this.isDisposed) return
    this.removeChunk(key)
    if (placements.length > 0) {
      this.mountChunk(key, placements, library)
    }
  }

  /** Resolve a `(mesh, instanceId)` pair back to its originating {@link SynthesisPlacement}. */
  getPlacementForInstance(mesh: Mesh, instanceId: number): SynthesisPlacement | undefined {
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

  /** Return batch metadata for a merged per-material chunk mesh, or `undefined` for legacy `InstancedMesh`es. */
  getBatchMeta(mesh: Mesh): MergedBatchMeta | undefined {
    for (const chunk of this.chunks.values()) {
      const meta = chunk.batchMetaMap.get(mesh)
      if (meta) return meta
    }
    return undefined
  }

  /**
   * Return every `(mesh, start, count)` vertex range across all sibling material meshes in the same chunk
   * belonging to the placement at `(mesh, instanceId)`. Used for zero-material-swap hover highlighting.
   */
  getPlacementVertexRanges(mesh: Mesh, instanceId: number): readonly PlacementVertexRange[] {
    for (const chunk of this.chunks.values()) {
      const meta = chunk.batchMetaMap.get(mesh)
      if (!meta) continue
      const pIdx = meta.placementIndices[instanceId]
      if (pIdx === undefined || pIdx < 0) return []
      return chunk.placementRanges[pIdx] ?? []
    }
    return []
  }

  /** Update shadow / culling flags on all active meshes. */
  setRenderOptions(partial: Partial<InstancedSynthesisOptions>): void {
    this.viewOptions = { ...this.viewOptions, ...partial }
    for (const chunk of this.chunks.values()) {
      for (let i = 0; i < chunk.meshes.length; i++) {
        const m = chunk.meshes[i]
        m.castShadow = this.viewOptions.castShadow
        m.receiveShadow = this.viewOptions.receiveShadow
        m.frustumCulled = this.viewOptions.frustumCulled
      }
    }
  }

  /** Per-frame update hook (no-op for static meshes). */
  update(): void {
    // Static meshes require no per-frame CPU work.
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

  /**
   * Merge all placement sub-parts sharing a `Material` across subtypes and mirrored states into
   * one indexed `Mesh` per unique material in this chunk. Draw calls scale strictly with material count.
   */
  private mountChunkMerged(key: string, placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    const group = new Group()
    group.name = `VolumeChunk(${key})`
    const meshes: Mesh[] = []
    const ownedGeometries: BufferGeometry[] = []
    const placementMap = new Map<Mesh, readonly SynthesisPlacement[]>()
    const batchMetaMap = new Map<Mesh, MergedBatchMeta>()
    const placementRanges: PlacementVertexRange[][] = Array.from({ length: placements.length }, () => [])

    const byMaterial = new Map<Material, PendingBatchPart[]>()
    // Flat storage for 16-float matrices (grows dynamically) to avoid allocating Matrix4 per part.
    let matBuf = new Float32Array(Math.max(256, placements.length * 4) * 16)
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
      const placementVariant = typeof p.meta?.variant === 'string' ? p.meta.variant : defaultVariant

      pos.set(p.position[0], p.position[1], p.position[2])
      euler.set(p.rotation[0], p.rotation[1], p.rotation[2], 'XYZ')
      quat.setFromEuler(euler)
      scale.set(mirrored ? Math.abs(sx) : sx, sy, sz)
      placementMat.compose(pos, quat, scale)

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

      const positions = new Float32Array(totalVerts * 3)
      const normals = new Float32Array(totalVerts * 3)
      const uvs = anyUv ? new Float32Array(totalVerts * 2) : null
      const uv1s = anyUv1 ? new Float32Array(totalVerts * 2) : null
      const tangents = anyTan ? new Float32Array(totalVerts * 4) : null
      const tintArr = new Float32Array(totalVerts * 3)
      const wearArr = new Float32Array(totalVerts)
      const emissionArr = new Float32Array(totalVerts)
      const aoArr = new Float32Array(totalVerts)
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

        const meta = entry.placement.meta
        const tR = typeof meta?.tintR === 'number' ? meta.tintR : 1
        const tG = typeof meta?.tintG === 'number' ? meta.tintG : 1
        const tB = typeof meta?.tintB === 'number' ? meta.tintB : 1
        const wear = typeof meta?.wear === 'number' ? meta.wear : 0
        const emission = typeof meta?.emission === 'number' ? meta.emission : 0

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

          tintArr[d3] = tR
          tintArr[d3 + 1] = tG
          tintArr[d3 + 2] = tB
          wearArr[vertCursor] = wear
          emissionArr[vertCursor] = emission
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

      // Ground-contact plinth + hemisphere overhang AO per vertex.
      const baseY = Number.isFinite(minY) ? minY : 0
      for (let vIdx = 0; vIdx < vertCursor; vIdx++) {
        const wy = positions[vIdx * 3 + 1]
        const ny = normals[vIdx * 3 + 1]
        const hRel = Math.max(0, Math.min(1, (wy - baseY) / 1.25))
        const plinth = 0.62 + 0.38 * (hRel * hRel * (3 - 2 * hRel))
        const hemi = Math.max(0.68, Math.min(1, 0.86 + 0.14 * ny))
        aoArr[vIdx] = plinth * hemi
      }

      const mergedGeo = new BufferGeometry()
      mergedGeo.setAttribute('position', new BufferAttribute(positions, 3))
      mergedGeo.setAttribute('normal', new BufferAttribute(normals, 3))
      if (uvs) mergedGeo.setAttribute('uv', new BufferAttribute(uvs, 2))
      if (uv1s) mergedGeo.setAttribute('uv1', new BufferAttribute(uv1s, 2))
      if (tangents) mergedGeo.setAttribute('tangent', new BufferAttribute(tangents, 4))
      mergedGeo.setAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint, new BufferAttribute(tintArr, 3))
      mergedGeo.setAttribute(VOLUME_INSTANCE_ATTRIBUTES.wear, new BufferAttribute(wearArr, 1))
      mergedGeo.setAttribute(VOLUME_INSTANCE_ATTRIBUTES.emission, new BufferAttribute(emissionArr, 1))
      mergedGeo.setAttribute(VERTEX_AO_ATTR, new BufferAttribute(aoArr, 1))
      mergedGeo.setIndex(new BufferAttribute(indices, 1))

      const box = new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ))
      mergedGeo.boundingBox = box
      const sphere = new Sphere()
      box.getBoundingSphere(sphere)
      mergedGeo.boundingSphere = sphere
      ownedGeometries.push(mergedGeo)

      const mesh = new Mesh(mergedGeo, material)
      mesh.name = `VolumeBatch(${key}:${material.name || batchIdx})`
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
      ownedShells: [],
      placementMap,
      batchMetaMap,
      placementRanges,
      instanceCount: totalInstances
    })
  }

  private mountChunkInstanced(key: string, placements: readonly SynthesisPlacement[], library: AssetLibrary): void {
    // Legacy per-(asset, mirrored, variant, materialPart) InstancedMesh bucketing.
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
    group.name = `VolumeChunk(${key})`
    const meshes: Mesh[] = []
    const ownedShells: BufferGeometry[] = []
    const placementMap = new Map<Mesh, readonly SynthesisPlacement[]>()
    const batchMetaMap = new Map<Mesh, MergedBatchMeta>()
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
      const count = list.length

      const tintArr = new Float32Array(count * 3)
      const wearArr = new Float32Array(count)
      const emissionArr = new Float32Array(count)
      const aoArr = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        const meta = list[i].meta
        tintArr[i * 3] = typeof meta?.tintR === 'number' ? meta.tintR : 1
        tintArr[i * 3 + 1] = typeof meta?.tintG === 'number' ? meta.tintG : 1
        tintArr[i * 3 + 2] = typeof meta?.tintB === 'number' ? meta.tintB : 1
        wearArr[i] = typeof meta?.wear === 'number' ? meta.wear : 0
        emissionArr[i] = typeof meta?.emission === 'number' ? meta.emission : 0
        aoArr[i] = list[i].position[1] < 0.5 ? 0.85 : 1.0
      }

      for (let partIdx = 0; partIdx < loaded.parts.length; partIdx++) {
        const part = loaded.parts[partIdx]
        const baseGeo = bucket.mirrored ? this.getMirroredGeometry(part.geometry) : part.geometry
        const shell = createInstancedGeometryShell(baseGeo)
        shell.setAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint, new InstancedBufferAttribute(tintArr, 3))
        shell.setAttribute(VOLUME_INSTANCE_ATTRIBUTES.wear, new InstancedBufferAttribute(wearArr, 1))
        shell.setAttribute(VOLUME_INSTANCE_ATTRIBUTES.emission, new InstancedBufferAttribute(emissionArr, 1))
        shell.setAttribute(VERTEX_AO_ATTR, new InstancedBufferAttribute(aoArr, 1))
        ownedShells.push(shell)

        const mat = resolvePartMaterial(part, bucket.variant)
        const mesh = new InstancedMesh(shell, mat, count)
        mesh.name = `${bucket.assetId}${bucket.mirrored ? '#M' : ''}#${partIdx}`
        mesh.castShadow = this.viewOptions.castShadow
        mesh.receiveShadow = this.viewOptions.receiveShadow
        mesh.frustumCulled = this.viewOptions.frustumCulled

        const geoBox = shell.boundingBox
        meshBox.makeEmpty()

        for (let i = 0; i < count; i++) {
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
        totalInstances += count
      }
    }

    this.object.add(group)
    this.chunks.set(key, {
      group,
      meshes,
      ownedGeometries: [],
      ownedShells,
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
    for (let i = 0; i < entry.ownedShells.length; i++) {
      // Do not dispose shared vertex buffers owned by library; clear attributes before disposing shell wrapper.
      const shell = entry.ownedShells[i]
      shell.deleteAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint)
      shell.deleteAttribute(VOLUME_INSTANCE_ATTRIBUTES.wear)
      shell.deleteAttribute(VOLUME_INSTANCE_ATTRIBUTES.emission)
      shell.deleteAttribute(VERTEX_AO_ATTR)
      shell.dispose()
    }
    this.chunks.delete(key)
  }

  private clearAllChunks(): void {
    for (const key of [...this.chunks.keys()]) {
      this.removeChunk(key)
    }
  }
}

/** Options for {@link VolumeBuildingModel}. */
export interface VolumeBuildingModelOptions extends DetailSolveOptions, Partial<VolumeInstancedViewOptions> {
  /** Optional async worker solver client (when omitted, solves synchronously via {@link VolumeDetailSession}). */
  readonly workerClient?: VolumeSolverClient
  /**
   * `KHR_materials_variants` building palette (`'auto'` selects deterministically per `seed`
   * from the loaded library's variants, or pass `'default' | 'brownstone' | 'limestone' | 'industrial'`).
   */
  readonly materialVariant?: string
}

/**
 * High-level imperative three.js controller uniting {@link VolumeGrid}, {@link VolumeDetailSession},
 * {@link VolumeInstancedView} (`16×8×16` chunking + per-instance attributes), and greedy box colliders.
 */
export class VolumeBuildingModel {
  /** Underlying occupancy lattice. */
  readonly grid: VolumeGrid
  /** Stateful configuration + detail WFC session. */
  readonly session: VolumeDetailSession
  /** Instanced chunked three.js view. */
  readonly view: VolumeInstancedView
  /** Loaded architectural asset library. */
  readonly library: AssetLibrary
  private readonly ownsLibrary: boolean
  private readonly workerClient?: VolumeSolverClient
  private requestedVariant: string
  private isDisposed = false

  /** Create a `VolumeBuildingModel` synchronously and run the initial full solve. */
  constructor(
    grid: VolumeGrid,
    configSet: ConfigSetManifest,
    library: AssetLibrary,
    options: VolumeBuildingModelOptions = {},
    ownsLibrary = false
  ) {
    this.grid = grid
    this.library = library
    this.ownsLibrary = ownsLibrary
    this.workerClient = options.workerClient
    this.requestedVariant = options.materialVariant ?? 'auto'
    this.session = new VolumeDetailSession(grid, configSet, options)
    this.view = new VolumeInstancedView({
      castShadow: options.castShadow,
      receiveShadow: options.receiveShadow,
      frustumCulled: options.frustumCulled,
      ...(options.batchMode ? { batchMode: options.batchMode } : {}),
      materialVariant: this.resolveMaterialVariant()
    })
    this.view.object.name = `VolumeBuildingModel(${configSet.name ?? 'configset'})`
    this.solveFull()
  }

  /** Resolved `KHR_materials_variants` palette currently applied to this building. */
  get activeMaterialVariant(): string {
    return this.resolveMaterialVariant()
  }

  /** Change the building's `KHR_materials_variants` palette (`'auto'` picks deterministically from `seed`) and rebuild chunks. */
  setMaterialVariant(variant: string): void {
    this.requestedVariant = variant
    const resolved = this.resolveMaterialVariant()
    this.view.setRenderOptions({ materialVariant: resolved })
    const sol = this.session.solution
    if (sol) {
      const chunks = buildVolumeChunks(sol, this.session.compiled, this.session.options)
      this.view.setChunks(chunks, this.library)
    }
  }

  private resolveMaterialVariant(): string {
    if (this.requestedVariant && this.requestedVariant !== 'auto') return this.requestedVariant
    if (this.library.materialVariants.length > 0) {
      return pickMaterialVariantForSeed(this.session.options.seed ?? 1, this.library.materialVariants)
    }
    return 'default'
  }

  /**
   * Async factory: fetch `configSetUrl` (or try each candidate URL in order) and load GLB assets,
   * falling back automatically to `fallbackConfigSet` + synthetic architectural grey meshes if absent or failing.
   */
  static async createWithFallback(
    grid: VolumeGrid,
    configSetUrl: string | readonly string[] | null,
    fallbackConfigSet: ConfigSetManifest,
    options: VolumeBuildingModelOptions = {},
    loaderOptions: { readonly onProgress?: (loaded: number, total: number, detail?: string) => void } = {}
  ): Promise<{
    readonly model: VolumeBuildingModel
    readonly usedFallback: boolean
    readonly loadedUrl: string | null
  }> {
    const candidates =
      typeof configSetUrl === 'string'
        ? [configSetUrl]
        : Array.isArray(configSetUrl)
          ? configSetUrl.filter((u): u is string => typeof u === 'string' && u.length > 0)
          : []
    for (const url of candidates) {
      try {
        const manifest = await loadConfigSetManifest(url)
        const baseUrl = url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : ''
        const library = await loadConfigSetAssetLibrary(manifest, { ...loaderOptions, baseUrl })
        if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
        return {
          model: new VolumeBuildingModel(grid, manifest, library, options, true),
          usedFallback: false,
          loadedUrl: url
        }
      } catch {
        // Try next candidate URL or fall through to synthetic architectural grey fallback.
      }
    }
    const library = createSyntheticConfigSetAssetLibrary(fallbackConfigSet)
    if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
    return {
      model: new VolumeBuildingModel(grid, fallbackConfigSet, library, options, true),
      usedFallback: true,
      loadedUrl: null
    }
  }

  /** Root `Group` to attach to your three.js scene. */
  get object(): Group {
    return this.view.object
  }

  /** Most recent solved state. */
  get solution(): DetailSolution | null {
    return this.session.solution
  }

  /** Whether {@link dispose} has been called. */
  get disposed(): boolean {
    return this.isDisposed
  }

  /** Run a full solve and rebuild all non-empty chunks. */
  solveFull(): DetailSolution {
    const sol = this.session.solveFull()
    const chunks = buildVolumeChunks(sol, this.session.compiled, this.session.options)
    this.view.setChunks(chunks, this.library)
    return sol
  }

  /** Run an async full solve via {@link VolumeSolverClient} (falls back to sync when no worker is attached). */
  async solveFullAsync(): Promise<DetailSolution> {
    if (!this.workerClient) return this.solveFull()
    const sol = await this.workerClient.solve(this.grid, this.session.compiled.manifest, this.session.options)
    if (this.isDisposed) return sol
    this.session.adoptSolution(sol)
    this.grid.clearDirty()
    const chunks = buildVolumeChunks(sol, this.session.compiled, this.session.options)
    this.view.setChunks(chunks, this.library)
    return sol
  }

  /** Apply pending `grid` edits incrementally and rebuild ONLY the affected `16×8×16` chunks. */
  applyIncremental(): {
    readonly solution: DetailSolution
    readonly recomputedConfigSpots: number
    readonly updatedChunkKeys: readonly string[]
  } {
    const res = this.session.solveIncremental()
    if (!res.invalidatedBounds) {
      return { solution: res.solution, recomputedConfigSpots: res.recomputedConfigSpots, updatedChunkKeys: [] }
    }
    const updatedChunkKeys = this.rebuildDirtyChunks(res.solution, res.invalidatedBounds)
    return { solution: res.solution, recomputedConfigSpots: res.recomputedConfigSpots, updatedChunkKeys }
  }

  /** Edit a single volume point and update incrementally in one call. */
  setPoint(
    x: number,
    y: number,
    z: number,
    value: number | boolean
  ): {
    readonly changed: boolean
    readonly solution: DetailSolution | null
    readonly recomputedConfigSpots: number
  } {
    const changed = this.grid.set(x, y, z, value)
    if (!changed) {
      return { changed: false, solution: this.session.solution, recomputedConfigSpots: 0 }
    }
    const res = this.applyIncremental()
    return { changed: true, solution: res.solution, recomputedConfigSpots: res.recomputedConfigSpots }
  }

  /** Update solve options (e.g. seed, rules, materialVariant) and re-solve. */
  setOptions(partial: Partial<DetailSolveOptions> & { readonly materialVariant?: string }): DetailSolution {
    if (partial.materialVariant !== undefined) {
      this.requestedVariant = partial.materialVariant
    }
    this.session.setOptions(partial)
    this.view.setRenderOptions({ materialVariant: this.resolveMaterialVariant() })
    return this.solveFull()
  }

  /** Build greedy-merged 3D box colliders aligned with the rendered volume. */
  getColliders(): VolumeColliderBox[] {
    return buildGreedyColliders(this.grid, {
      cellSize: this.session.compiled.manifest.cellSize,
      origin: this.session.options.origin,
      centerFootprint: this.session.options.centerFootprint
    })
  }

  /** Per-frame update hook. */
  update(): void {
    this.view.update()
  }

  /** Dispose all instanced meshes and (if owned) the underlying {@link AssetLibrary} (idempotent). */
  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    this.view.dispose()
    if (this.ownsLibrary) {
      this.library.dispose()
    }
  }

  private rebuildDirtyChunks(solution: DetailSolution, dirtySpotBounds: VolumeBounds): string[] {
    const chunkSize = this.session.options.chunkSize ?? DEFAULT_CHUNK_SIZE
    const [cw, ch, cd] = chunkSize
    const [sx, sy, sz] = solution.spotDims
    const cx0 = Math.max(0, Math.floor(dirtySpotBounds.min[0] / cw))
    const cy0 = Math.max(0, Math.floor(dirtySpotBounds.min[1] / ch))
    const cz0 = Math.max(0, Math.floor(dirtySpotBounds.min[2] / cd))
    const cx1 = Math.min(Math.ceil(sx / cw) - 1, Math.floor(dirtySpotBounds.max[0] / cw))
    const cy1 = Math.min(Math.ceil(sy / ch) - 1, Math.floor(dirtySpotBounds.max[1] / ch))
    const cz1 = Math.min(Math.ceil(sz / cd) - 1, Math.floor(dirtySpotBounds.max[2] / cd))

    const updated: string[] = []
    for (let cy = cy0; cy <= cy1; cy++) {
      const y0 = cy * ch
      const y1 = Math.min(sy - 1, y0 + ch - 1)
      for (let cz = cz0; cz <= cz1; cz++) {
        const z0 = cz * cd
        const z1 = Math.min(sz - 1, z0 + cd - 1)
        for (let cx = cx0; cx <= cx1; cx++) {
          const x0 = cx * cw
          const x1 = Math.min(sx - 1, x0 + cw - 1)
          const key = `${cx},${cy},${cz}`
          const placements = detailSolutionToPlacements(solution, this.session.compiled, this.session.options, {
            min: [x0, y0, z0],
            max: [x1, y1, z1]
          })
          this.view.updateChunk(key, placements, this.library)
          updated.push(key)
        }
      }
    }
    return updated
  }
}
