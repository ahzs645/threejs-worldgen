/**
 * Three.js asset loading and procedural synthetic tile geometry library.
 *
 * Shared across tile-based WFC (ticket 42) and future grid-free graph grammars (ticket 44):
 * any {@link AssetCatalog} (including a {@link TilesetManifest} via `tilesetToCatalog`) loads into
 * one {@link AssetLibrary}, with per-material geometry merging so each `(asset, material)` renders
 * in a single `InstancedMesh` draw call.
 */
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Cache,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix3,
  Matrix4,
  type Mesh,
  MeshStandardNodeMaterial,
  Sphere,
  Vector3,
  type Material,
  type Object3D,
  type Texture
} from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import {
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  mix,
  normalView,
  normalize,
  positionView,
  select,
  texture,
  uv,
  vec2,
  vec3
} from 'three/tsl'
import {
  applyContactAO,
  applyPhysicalGlass,
  glassFresnelColorNode,
  specularAARoughnessNode,
  worldMicroReliefNode
} from 'threejs-sky'
import type { AssetCatalog } from '../core/base.ts'
import { tilesetToCatalog, type TilesetManifest } from '../core/contract.ts'
import { hashSeed } from '../core/rng.ts'

/** Canonical `KHR_materials_variants` palette order shared by Blender CFG and WFC tilesets. */
export const DEFAULT_MATERIAL_VARIANTS = ['default', 'brownstone', 'limestone', 'industrial'] as const

/** One `(geometry, material)` renderable sub-part of a loaded primitive asset. */
export interface AssetMeshPart {
  /** Merged or standalone geometry in asset-local space. */
  readonly geometry: BufferGeometry
  /** Default shared three.js material. */
  readonly material: Material
  /** Optional local transform relative to the asset root (identity when already baked). */
  readonly localMatrix: Matrix4
  /** Optional `KHR_materials_variants` material overrides keyed by variant name (e.g. `'brownstone'`, `'limestone'`, `'industrial'`). */
  readonly variantMaterials?: Readonly<Record<string, Material>>
}

/**
 * Resolve the active `Material` for an {@link AssetMeshPart} given an optional `KHR_materials_variants` name.
 * Falls back to `part.material` when `variant` is omitted, `'default'`, or absent on this part.
 */
export function resolvePartMaterial(part: AssetMeshPart, variant?: string): Material {
  if (variant && part.variantMaterials) {
    const override = part.variantMaterials[variant]
    if (override) return override
  }
  return part.material
}

/**
 * Deterministically pick one `KHR_materials_variants` palette name for a building from `seed`.
 * Uses `availableVariants` when non-empty, otherwise {@link DEFAULT_MATERIAL_VARIANTS}.
 */
export function pickMaterialVariantForSeed(seed: number, availableVariants?: readonly string[]): string {
  const pool = availableVariants && availableVariants.length > 0 ? availableVariants : DEFAULT_MATERIAL_VARIANTS
  const h = hashSeed(Math.trunc(seed), 0x56415249, 0x50414c45)
  return pool[h % pool.length]
}

/** Loaded renderable representation of a single primitive asset (`id` matches `PrimitiveAsset.id`). */
export interface LoadedAsset {
  /** Asset identifier. */
  readonly id: string
  /** One entry per distinct material used by this asset. */
  readonly parts: readonly AssetMeshPart[]
  /** Geometries owned by this asset and disposed when the library is disposed. */
  readonly ownedGeometries: readonly BufferGeometry[]
  /** Materials owned by this asset and disposed when the library is disposed. */
  readonly ownedMaterials: readonly Material[]
}

/**
 * Disposable registry mapping asset IDs to renderable `(geometry, material)` parts.
 * Shared between tile-based WFC and graph-grammar instanced renderers.
 */
export class AssetLibrary {
  private readonly assets = new Map<string, LoadedAsset>()
  private readonly sharedMaterials = new Set<Material>()
  private variantNames: string[] = []
  private isDisposed = false

  /** Create an asset library optionally pre-populated with assets, shared owned materials, and `KHR_materials_variants` names. */
  constructor(
    initialAssets?: readonly LoadedAsset[],
    sharedOwnedMaterials?: readonly Material[],
    materialVariants?: readonly string[]
  ) {
    if (initialAssets) {
      for (const asset of initialAssets) this.assets.set(asset.id, asset)
    }
    if (sharedOwnedMaterials) {
      for (const mat of sharedOwnedMaterials) this.sharedMaterials.add(mat)
    }
    if (materialVariants && materialVariants.length > 0) {
      this.setMaterialVariants(materialVariants)
    }
  }

  /** `KHR_materials_variants` palette names discovered across loaded GLBs (e.g. `['default', 'brownstone', 'limestone', 'industrial']`). */
  get materialVariants(): readonly string[] {
    return this.variantNames
  }

  /** Set or replace the ordered list of `KHR_materials_variants` palette names exposed by this library. */
  setMaterialVariants(names: readonly string[]): this {
    const ordered: string[] = []
    const seen = new Set<string>()
    for (const n of DEFAULT_MATERIAL_VARIANTS) {
      if (names.includes(n) && !seen.has(n)) {
        seen.add(n)
        ordered.push(n)
      }
    }
    for (const n of names) {
      if (n && !seen.has(n)) {
        seen.add(n)
        ordered.push(n)
      }
    }
    this.variantNames = ordered
    return this
  }

  /** Whether {@link dispose} has been called on this library. */
  get disposed(): boolean {
    return this.isDisposed
  }

  /** Number of registered assets in this library. */
  get size(): number {
    return this.assets.size
  }

  /** Retrieve a loaded asset by ID, or `undefined` if absent. */
  get(id: string): LoadedAsset | undefined {
    return this.assets.get(id)
  }

  /** Return `true` when `id` is registered in this library. */
  has(id: string): boolean {
    return this.assets.has(id)
  }

  /** Register or replace a {@link LoadedAsset}. */
  set(asset: LoadedAsset): this {
    this.assets.set(asset.id, asset)
    return this
  }

  /** Return all registered asset IDs. */
  ids(): string[] {
    return [...this.assets.keys()]
  }

  /** Dispose every owned geometry and material across all assets (idempotent). */
  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    const disposedGeo = new Set<BufferGeometry>()
    const disposedMat = new Set<Material>()
    for (const asset of this.assets.values()) {
      for (const g of asset.ownedGeometries) {
        if (!disposedGeo.has(g)) {
          disposedGeo.add(g)
          g.dispose()
        }
      }
      for (const m of asset.ownedMaterials) {
        if (!disposedMat.has(m)) {
          disposedMat.add(m)
          m.dispose()
        }
      }
      for (const part of asset.parts) {
        if (part.variantMaterials) {
          for (const vm of Object.values(part.variantMaterials)) {
            if (!disposedMat.has(vm)) {
              disposedMat.add(vm)
              vm.dispose()
            }
          }
        }
      }
    }
    for (const m of this.sharedMaterials) {
      if (!disposedMat.has(m)) {
        disposedMat.add(m)
        m.dispose()
      }
    }
    this.assets.clear()
    this.sharedMaterials.clear()
    this.variantNames = []
  }
}

/** Minimal glTF loader result shape accepted by {@link loadAssetLibrary} and {@link extractGltfMeshPartsWithVariants}. */
export interface GLTFResultLike {
  /** Root `Object3D` scene extracted from the glTF / GLB asset. */
  readonly scene: Object3D
  /** Optional loader `userData` (e.g. `gltfExtensions.KHR_materials_variants` or `variants`). */
  readonly userData?: Record<string, unknown>
  /** Optional glTF parser exposing `json` extension metadata and `getDependency('material', idx)`. */
  readonly parser?: {
    readonly json?: {
      readonly extensions?: {
        readonly KHR_materials_variants?: {
          readonly variants?: readonly { readonly name?: string }[]
        }
      }
    }
    readonly getDependency?: (type: string, index: number) => Promise<unknown>
  }
}

/** Minimal loader contract accepted by {@link loadAssetLibrary} (satisfied by three.js `GLTFLoader`). */
export interface GLTFLoaderLike {
  /** Load a glTF / GLB resource from `url` and resolve with an object containing a `scene` `Object3D`. */
  loadAsync(url: string): Promise<GLTFResultLike>
}

/** Default anisotropic filtering level applied to loaded GLB textures when no renderer cap is provided. */
export const DEFAULT_TEXTURE_ANISOTROPY = 16

/** Minimal renderer shape accepted by texture filtering helpers and {@link loadAssetLibrary}. */
export interface AnisotropyRendererLike {
  /** `WebGPURenderer` / `Renderer` method returning max supported anisotropic filtering level. */
  getMaxAnisotropy?(): number
  /** Classic `WebGLRenderer` capabilities object exposing `getMaxAnisotropy()`. */
  readonly capabilities?: {
    getMaxAnisotropy?(): number
  }
}

/** Options for {@link loadAssetLibrary}. */
export interface LoadAssetLibraryOptions {
  /** Base URL used to resolve relative `asset.mesh` paths (e.g. directory containing `tileset.json`). */
  readonly baseUrl?: string
  /** Optional custom GLTF loader instance (defaults to a bounded-concurrency `GLTFLoader`). */
  readonly loader?: GLTFLoaderLike
  /** Whether to merge sub-meshes sharing a material into one geometry per `(asset, material)` (default `true`). */
  readonly mergeByMaterial?: boolean
  /** Maximum simultaneous GLB loads when using the default loader (default `8`). */
  readonly maxConcurrent?: number
  /** Deduplicate identical named PBR materials (matching name, color, and texture identities) across loaded GLBs (default `true`). */
  readonly dedupeMaterials?: boolean
  /** Optional renderer whose max anisotropy (`getMaxAnisotropy()`) is applied to every loaded GLB texture. */
  readonly renderer?: AnisotropyRendererLike
  /** Optional explicit anisotropy level for loaded GLB textures (overrides `renderer`; defaults to `16`). */
  readonly anisotropy?: number
  /** Optional progress callback invoked as GLB meshes load and PBR materials finish upgrading. */
  readonly onProgress?: (loaded: number, total: number, detail?: string) => void
}

/**
 * Return the dev/hosted tileset URL (`/assets/wfc/tileset.json`) served directly by Vite dev middleware.
 */
export function resolveDevTilesetUrl(): string | null {
  return '/assets/wfc/tileset.json'
}

/** Fetch and parse a `tileset.json` manifest from `url`. */
export async function loadTilesetManifest(
  url: string,
  options?: { readonly fetch?: typeof fetch }
): Promise<TilesetManifest> {
  const fetchFn = options?.fetch ?? globalThis.fetch
  const res = await fetchFn(url)
  if (!res.ok) {
    throw new Error(`Failed to fetch tileset manifest from "${url}": HTTP ${res.status}`)
  }
  return (await res.json()) as TilesetManifest
}

function resolveAssetUrl(meshPath: string, baseUrl?: string): string {
  if (/^(?:https?:|data:|blob:|\/)/.test(meshPath) || !baseUrl) return meshPath
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  return `${normalizedBase}${meshPath}`
}

/**
 * Merge a list of transformed geometries into one `BufferGeometry` with `position`, `normal`, and `uv`
 * attributes and explicit bounding box/sphere. Preserves vertex indexing when any input is indexed
 * (cutting vertex buffer size and downstream transform cost by ~3-4x). Returns `null` if any input lacks `position`.
 */
export function mergeBakedGeometries(
  entries: readonly { readonly geometry: BufferGeometry; readonly matrix: Matrix4 }[]
): BufferGeometry | null {
  if (entries.length === 0) return null

  let totalVerts = 0
  let totalIndices = 0
  let anyUv = false
  let anyUv1 = false
  let anyTan = false
  let anyIndexed = false
  for (const { geometry } of entries) {
    const pos = geometry.getAttribute('position')
    if (!pos) return null
    const index = geometry.getIndex()
    totalVerts += pos.count
    totalIndices += index ? index.count : pos.count
    if (index) anyIndexed = true
    if (geometry.getAttribute('uv')) anyUv = true
    if (geometry.getAttribute('uv1')) anyUv1 = true
    if (geometry.getAttribute('tangent')) anyTan = true
  }
  if (totalVerts === 0 || totalIndices === 0) return null

  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const uvs = anyUv ? new Float32Array(totalVerts * 2) : null
  const uv1s = anyUv1 ? new Float32Array(totalVerts * 2) : null
  const tangents = anyTan ? new Float32Array(totalVerts * 4) : null
  const indices = anyIndexed
    ? totalVerts > 65535
      ? new Uint32Array(totalIndices)
      : new Uint16Array(totalIndices)
    : null

  const v = new Vector3()
  const n = new Vector3()
  const t = new Vector3()
  const normalMat = new Matrix3()
  let vertCursor = 0
  let idxCursor = 0

  for (const { geometry, matrix } of entries) {
    const posAttr = geometry.getAttribute('position')
    const normAttr = geometry.getAttribute('normal')
    const uvAttr = geometry.getAttribute('uv')
    const uv1Attr = geometry.getAttribute('uv1')
    const tanAttr = geometry.getAttribute('tangent')
    const index = geometry.getIndex()
    const vCount = posAttr.count
    const baseVert = vertCursor
    normalMat.getNormalMatrix(matrix)
    const flipTangentW = matrix.determinant() < 0 ? -1 : 1

    for (let i = 0; i < vCount; i++) {
      v.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(matrix)
      const o3 = vertCursor * 3
      positions[o3] = v.x
      positions[o3 + 1] = v.y
      positions[o3 + 2] = v.z

      if (normAttr) {
        n.set(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i)).applyMatrix3(normalMat).normalize()
        normals[o3] = n.x
        normals[o3 + 1] = n.y
        normals[o3 + 2] = n.z
      } else {
        normals[o3] = 0
        normals[o3 + 1] = 1
        normals[o3 + 2] = 0
      }

      if (uvs) {
        const o2 = vertCursor * 2
        if (uvAttr) {
          uvs[o2] = uvAttr.getX(i)
          uvs[o2 + 1] = uvAttr.getY(i)
        } else {
          uvs[o2] = 0
          uvs[o2 + 1] = 0
        }
      }
      if (uv1s) {
        const o2 = vertCursor * 2
        if (uv1Attr) {
          uv1s[o2] = uv1Attr.getX(i)
          uv1s[o2 + 1] = uv1Attr.getY(i)
        } else if (uvAttr) {
          uv1s[o2] = uvAttr.getX(i)
          uv1s[o2 + 1] = uvAttr.getY(i)
        } else {
          uv1s[o2] = 0
          uv1s[o2 + 1] = 0
        }
      }
      if (tangents) {
        const o4 = vertCursor * 4
        if (tanAttr) {
          t.set(tanAttr.getX(i), tanAttr.getY(i), tanAttr.getZ(i)).transformDirection(matrix)
          tangents[o4] = t.x
          tangents[o4 + 1] = t.y
          tangents[o4 + 2] = t.z
          tangents[o4 + 3] = tanAttr.getW(i) * flipTangentW
        } else {
          tangents[o4] = 1
          tangents[o4 + 1] = 0
          tangents[o4 + 2] = 0
          tangents[o4 + 3] = flipTangentW
        }
      }
      vertCursor++
    }

    if (indices) {
      if (index) {
        for (let i = 0; i < index.count; i++) {
          indices[idxCursor++] = baseVert + index.getX(i)
        }
      } else {
        for (let i = 0; i < vCount; i++) {
          indices[idxCursor++] = baseVert + i
        }
      }
    }
  }

  const merged = new BufferGeometry()
  merged.setAttribute('position', new BufferAttribute(positions, 3))
  merged.setAttribute('normal', new BufferAttribute(normals, 3))
  if (uvs) merged.setAttribute('uv', new BufferAttribute(uvs, 2))
  if (uv1s) merged.setAttribute('uv1', new BufferAttribute(uv1s, 2))
  if (tangents) merged.setAttribute('tangent', new BufferAttribute(tangents, 4))
  if (indices) merged.setIndex(new BufferAttribute(indices, 1))
  merged.computeBoundingBox()
  merged.computeBoundingSphere()
  return merged
}

/**
 * Extract renderable `(geometry, material)` parts from a loaded glTF scene or `Object3D`.
 * When `mergeByMaterial` is `true` (default), sub-meshes sharing a material are merged with their
 * local transforms baked in so each `(tile, material)` becomes a single `InstancedMesh`.
 */
export function extractMeshParts(
  root: Object3D,
  mergeByMaterial = true
): {
  /** Renderable `(geometry, material, localMatrix)` parts extracted from `root`. */
  readonly parts: AssetMeshPart[]
  /** Geometries owned by this extraction and safe to dispose when released. */
  readonly ownedGeometries: BufferGeometry[]
  /** Materials referenced by this extraction. */
  readonly ownedMaterials: Material[]
} {
  root.updateMatrixWorld(true)
  const invRoot = new Matrix4().copy(root.matrixWorld).invert()
  const byMaterial = new Map<Material, { geometry: BufferGeometry; matrix: Matrix4 }[]>()
  const sourceGeometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()

  root.traverse((obj) => {
    const mesh = obj as Mesh
    if (!mesh.isMesh || !mesh.geometry || !mesh.material) return
    const relMatrix = new Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld)
    const geo = mesh.geometry
    sourceGeometries.add(geo)

    if (Array.isArray(mesh.material)) {
      const groups = geo.groups.length > 0 ? geo.groups : [{ start: 0, count: Infinity, materialIndex: 0 }]
      for (const group of groups) {
        const mat = mesh.material[group.materialIndex ?? 0]
        if (!mat) continue
        materials.add(mat)
        const slice = sliceGeometryGroup(geo, group.start, group.count)
        let bucket = byMaterial.get(mat)
        if (!bucket) {
          bucket = []
          byMaterial.set(mat, bucket)
        }
        bucket.push({ geometry: slice, matrix: relMatrix })
      }
    } else {
      const mat = mesh.material
      materials.add(mat)
      let bucket = byMaterial.get(mat)
      if (!bucket) {
        bucket = []
        byMaterial.set(mat, bucket)
      }
      bucket.push({ geometry: geo, matrix: relMatrix })
    }
  })

  const parts: AssetMeshPart[] = []
  const ownedGeometries: BufferGeometry[] = []
  const identity = new Matrix4()

  for (const [material, entries] of byMaterial) {
    if (mergeByMaterial) {
      const merged = mergeBakedGeometries(entries)
      if (merged) {
        ownedGeometries.push(merged)
        parts.push({ geometry: merged, material, localMatrix: identity.clone() })
        continue
      }
    }
    for (const entry of entries) {
      const cloned = entry.geometry.clone()
      if (!cloned.boundingSphere) cloned.computeBoundingSphere()
      if (!cloned.boundingBox) cloned.computeBoundingBox()
      ownedGeometries.push(cloned)
      parts.push({ geometry: cloned, material, localMatrix: entry.matrix.clone() })
    }
  }

  // Dispose temporary sliced geometries and original unreferenced loader geometries.
  for (const entries of byMaterial.values()) {
    for (const entry of entries) {
      if (!sourceGeometries.has(entry.geometry)) entry.geometry.dispose()
    }
  }
  for (const g of sourceGeometries) {
    if (!ownedGeometries.includes(g)) g.dispose()
  }

  return {
    parts,
    ownedGeometries,
    ownedMaterials: [...materials]
  }
}

interface PrimitiveVariantMapping {
  readonly material?: number
  readonly variants?: readonly number[]
}

/** Read top-level `KHR_materials_variants` variant names from a `GLTFLoader` result. */
function readGltfVariantNames(gltf: GLTFResultLike): string[] {
  const parserVariants = gltf.parser?.json?.extensions?.KHR_materials_variants?.variants
  const udExt = gltf.userData as
    | {
        readonly variants?: readonly (string | { readonly name?: string })[]
        readonly gltfExtensions?: {
          readonly KHR_materials_variants?: { readonly variants?: readonly { readonly name?: string }[] }
        }
      }
    | undefined
  const raw = parserVariants ?? udExt?.gltfExtensions?.KHR_materials_variants?.variants ?? udExt?.variants
  if (!Array.isArray(raw) || raw.length === 0) return []
  return raw.map((entry, idx) => {
    if (typeof entry === 'string' && entry.length > 0) return entry
    if (entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name.length > 0) {
      return entry.name
    }
    return `variant_${idx}`
  })
}

/**
 * Extract renderable `(geometry, material, variantMaterials)` parts from a loaded glTF result,
 * resolving all `KHR_materials_variants` material dependencies via `gltf.parser.getDependency('material', idx)`.
 * Primitives sharing both default material and resolved variant mappings are merged into one indexed geometry.
 */
export async function extractGltfMeshPartsWithVariants(
  gltf: GLTFResultLike,
  mergeByMaterial = true
): Promise<{
  readonly parts: AssetMeshPart[]
  readonly ownedGeometries: BufferGeometry[]
  readonly ownedMaterials: Material[]
  readonly variantNames: readonly string[]
}> {
  const variantNames = readGltfVariantNames(gltf)
  const root = gltf.scene
  root.updateMatrixWorld(true)

  // Collect and resolve every glTF material index referenced by KHR_materials_variants across all meshes.
  const neededMatIndices = new Set<number>()
  const meshVariantMappings = new Map<Mesh, readonly PrimitiveVariantMapping[]>()
  const directVariantMaterials = new Map<Mesh, Readonly<Record<string, Material>>>()
  const extraVariantNames = new Set<string>(variantNames)

  root.traverse((obj) => {
    const mesh = obj as Mesh
    if (!mesh.isMesh) return
    const ud = mesh.userData as {
      readonly variantMaterials?: Readonly<Record<string, Material>>
      readonly gltfExtensions?: {
        readonly KHR_materials_variants?: { readonly mappings?: readonly PrimitiveVariantMapping[] }
      }
    }
    if (ud?.variantMaterials && typeof ud.variantMaterials === 'object') {
      directVariantMaterials.set(mesh, ud.variantMaterials)
      for (const k of Object.keys(ud.variantMaterials)) extraVariantNames.add(k)
    }
    const mappings = ud?.gltfExtensions?.KHR_materials_variants?.mappings
    if (Array.isArray(mappings) && mappings.length > 0) {
      meshVariantMappings.set(mesh, mappings)
      for (let i = 0; i < mappings.length; i++) {
        const m = mappings[i]
        if (typeof m.material === 'number') neededMatIndices.add(m.material)
      }
    }
  })

  if (meshVariantMappings.size === 0 && directVariantMaterials.size === 0) {
    const extracted = extractMeshParts(root, mergeByMaterial)
    return { ...extracted, variantNames: [...extraVariantNames] }
  }

  const resolvedByMatIdx = new Map<number, Material>()
  if (neededMatIndices.size > 0 && gltf.parser?.getDependency) {
    await Promise.all(
      [...neededMatIndices].map(async (matIdx) => {
        try {
          const mat = (await gltf.parser!.getDependency!('material', matIdx)) as Material | undefined
          if (mat) resolvedByMatIdx.set(matIdx, mat)
        } catch {
          // Ignore unavailable optional variant material dependencies.
        }
      })
    )
  }

  const invRoot = new Matrix4().copy(root.matrixWorld).invert()
  const buckets = new Map<
    string,
    {
      readonly material: Material
      readonly variantMaterials?: Record<string, Material>
      readonly entries: { geometry: BufferGeometry; matrix: Matrix4 }[]
    }
  >()
  const matIds = new WeakMap<Material, number>()
  let nextMatId = 1
  const getMatId = (m: Material): number => {
    let id = matIds.get(m)
    if (id === undefined) {
      id = nextMatId++
      matIds.set(m, id)
    }
    return id
  }

  const sourceGeometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()

  const resolveMeshVariants = (mesh: Mesh): Record<string, Material> | undefined => {
    const out: Record<string, Material> = {}
    let hasAny = false
    const direct = directVariantMaterials.get(mesh)
    if (direct) {
      for (const [k, v] of Object.entries(direct)) {
        if (v) {
          out[k] = v
          materials.add(v)
          hasAny = true
        }
      }
    }
    const mappings = meshVariantMappings.get(mesh)
    if (mappings) {
      for (let i = 0; i < mappings.length; i++) {
        const entry = mappings[i]
        if (typeof entry.material !== 'number' || !Array.isArray(entry.variants)) continue
        const mat = resolvedByMatIdx.get(entry.material)
        if (!mat) continue
        for (let j = 0; j < entry.variants.length; j++) {
          const vName = variantNames[entry.variants[j]]
          if (!vName) continue
          out[vName] = mat
          materials.add(mat)
          hasAny = true
        }
      }
    }
    return hasAny ? out : undefined
  }

  const pushEntry = (
    mat: Material,
    vMats: Record<string, Material> | undefined,
    geometry: BufferGeometry,
    matrix: Matrix4
  ): void => {
    materials.add(mat)
    let key = String(getMatId(mat))
    if (vMats) {
      const pairs = Object.keys(vMats)
        .sort()
        .map((k) => `${k}=${getMatId(vMats[k])}`)
      key += `|${pairs.join(',')}`
    }
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { material: mat, variantMaterials: vMats, entries: [] }
      buckets.set(key, bucket)
    }
    bucket.entries.push({ geometry, matrix })
  }

  root.traverse((obj) => {
    const mesh = obj as Mesh
    if (!mesh.isMesh || !mesh.geometry || !mesh.material) return
    const relMatrix = new Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld)
    const geo = mesh.geometry
    sourceGeometries.add(geo)
    const vMats = resolveMeshVariants(mesh)

    if (Array.isArray(mesh.material)) {
      const groups = geo.groups.length > 0 ? geo.groups : [{ start: 0, count: Infinity, materialIndex: 0 }]
      for (const group of groups) {
        const mat = mesh.material[group.materialIndex ?? 0]
        if (!mat) continue
        const slice = sliceGeometryGroup(geo, group.start, group.count)
        pushEntry(mat, vMats, slice, relMatrix)
      }
    } else {
      pushEntry(mesh.material, vMats, geo, relMatrix)
    }
  })

  const parts: AssetMeshPart[] = []
  const ownedGeometries: BufferGeometry[] = []
  const identity = new Matrix4()

  for (const bucket of buckets.values()) {
    if (mergeByMaterial) {
      const merged = mergeBakedGeometries(bucket.entries)
      if (merged) {
        ownedGeometries.push(merged)
        parts.push({
          geometry: merged,
          material: bucket.material,
          localMatrix: identity.clone(),
          ...(bucket.variantMaterials ? { variantMaterials: bucket.variantMaterials } : {})
        })
        continue
      }
    }
    for (const entry of bucket.entries) {
      const cloned = entry.geometry.clone()
      if (!cloned.boundingSphere) cloned.computeBoundingSphere()
      if (!cloned.boundingBox) cloned.computeBoundingBox()
      ownedGeometries.push(cloned)
      parts.push({
        geometry: cloned,
        material: bucket.material,
        localMatrix: entry.matrix.clone(),
        ...(bucket.variantMaterials ? { variantMaterials: bucket.variantMaterials } : {})
      })
    }
  }

  for (const bucket of buckets.values()) {
    for (const entry of bucket.entries) {
      if (!sourceGeometries.has(entry.geometry)) entry.geometry.dispose()
    }
  }
  for (const g of sourceGeometries) {
    if (!ownedGeometries.includes(g)) g.dispose()
  }

  return {
    parts,
    ownedGeometries,
    ownedMaterials: [...materials],
    variantNames: [...extraVariantNames]
  }
}

function sliceGeometryGroup(geo: BufferGeometry, start: number, count: number): BufferGeometry {
  const index = geo.getIndex()
  const pos = geo.getAttribute('position')
  const total = index ? index.count : pos.count
  const end = Math.min(total, start + count)
  const sliceLen = Math.max(0, end - start)
  const out = new BufferGeometry()
  const positions = new Float32Array(sliceLen * 3)
  const norm = geo.getAttribute('normal')
  const normals = norm ? new Float32Array(sliceLen * 3) : null
  const uv = geo.getAttribute('uv')
  const uvs = uv ? new Float32Array(sliceLen * 2) : null
  const uv1 = geo.getAttribute('uv1')
  const uv1s = uv1 ? new Float32Array(sliceLen * 2) : null
  const tan = geo.getAttribute('tangent')
  const tangents = tan ? new Float32Array(sliceLen * 4) : null

  for (let i = 0; i < sliceLen; i++) {
    const vi = index ? index.getX(start + i) : start + i
    const o3 = i * 3
    positions[o3] = pos.getX(vi)
    positions[o3 + 1] = pos.getY(vi)
    positions[o3 + 2] = pos.getZ(vi)
    if (normals && norm) {
      normals[o3] = norm.getX(vi)
      normals[o3 + 1] = norm.getY(vi)
      normals[o3 + 2] = norm.getZ(vi)
    }
    if (uvs && uv) {
      const o2 = i * 2
      uvs[o2] = uv.getX(vi)
      uvs[o2 + 1] = uv.getY(vi)
    }
    if (uv1s && uv1) {
      const o2 = i * 2
      uv1s[o2] = uv1.getX(vi)
      uv1s[o2 + 1] = uv1.getY(vi)
    }
    if (tangents && tan) {
      const o4 = i * 4
      tangents[o4] = tan.getX(vi)
      tangents[o4 + 1] = tan.getY(vi)
      tangents[o4 + 2] = tan.getZ(vi)
      tangents[o4 + 3] = tan.getW(vi)
    }
  }
  out.setAttribute('position', new BufferAttribute(positions, 3))
  if (normals) out.setAttribute('normal', new BufferAttribute(normals, 3))
  if (uvs) out.setAttribute('uv', new BufferAttribute(uvs, 2))
  if (uv1s) out.setAttribute('uv1', new BufferAttribute(uv1s, 2))
  if (tangents) out.setAttribute('tangent', new BufferAttribute(tangents, 4))
  return out
}

/**
 * Wrap a {@link GLTFLoaderLike} with bounded concurrency so loading dozens of GLBs sharing external
 * textures never saturates browser per-origin fetch limits (`ERR_INSUFFICIENT_RESOURCES`).
 */
export function createBoundedGltfLoader(maxConcurrent = 8, inner: GLTFLoaderLike = new GLTFLoader()): GLTFLoaderLike {
  const limit = Math.max(1, Math.floor(maxConcurrent))
  let active = 0
  const queue: (() => void)[] = []

  const acquire = (): Promise<void> =>
    active < limit
      ? ((active += 1), Promise.resolve())
      : new Promise<void>((resolve) => {
          queue.push(() => {
            active += 1
            resolve()
          })
        })

  const release = (): void => {
    active -= 1
    const next = queue.shift()
    if (next) next()
  }

  return {
    async loadAsync(url: string) {
      await acquire()
      try {
        return await inner.loadAsync(url)
      } finally {
        release()
      }
    }
  }
}

const TEXTURE_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap'] as const
const textureDataIds = new WeakMap<object, number>()
let nextTextureDataId = 1

function textureIdentity(tex: unknown): string {
  if (!tex || typeof tex !== 'object') return ''
  const t = tex as Texture & {
    readonly source?: { readonly data?: unknown }
    readonly userData?: { readonly uri?: string }
  }
  const data = t.source?.data
  const dataObj =
    data && typeof data === 'object' ? (data as { readonly src?: string; readonly currentSrc?: string }) : null
  const src = dataObj?.currentSrc || dataObj?.src || t.userData?.uri || ''
  if (t.name && src) return `${t.name}@${src}`
  if (t.name) return t.name
  if (src) return src
  // When THREE.Cache is enabled, GLTFLoader shares the exact same ImageBitmap/source object across GLBs.
  if (dataObj) {
    let id = textureDataIds.get(dataObj)
    if (id === undefined) {
      id = nextTextureDataId++
      textureDataIds.set(dataObj, id)
    }
    return `img#${id}`
  }
  return `tex:${t.uuid}`
}

/**
 * Compute a deterministic deduplication key for a named PBR material based on its type, name,
 * base color, roughness/metalness/opacity scalars, and attached texture identities.
 * Returns `null` for unnamed materials so anonymous materials are never falsely merged.
 */
export function getMaterialDedupeKey(mat: Material): string | null {
  if (!mat.name) return null
  const m = mat as Material & {
    readonly color?: { getHex?: () => number }
    readonly roughness?: number
    readonly metalness?: number
    readonly [k: string]: unknown
  }
  const colorHex = typeof m.color?.getHex === 'function' ? m.color.getHex() : 0
  const rough = typeof m.roughness === 'number' ? Math.round(m.roughness * 1000) : -1
  const metal = typeof m.metalness === 'number' ? Math.round(m.metalness * 1000) : -1
  const opacity = Math.round((mat.opacity ?? 1) * 1000)
  const transp = mat.transparent ? 1 : 0
  const texParts: string[] = []
  for (let i = 0; i < TEXTURE_SLOTS.length; i++) {
    const slot = TEXTURE_SLOTS[i]
    const id = textureIdentity(m[slot])
    if (id) texParts.push(`${slot}=${id}`)
  }
  return `${mat.type}::${mat.name}::${colorHex}::${rough}::${metal}::${opacity}::${transp}::${texParts.join('|')}`
}

/**
 * Deduplicate identical named PBR materials across all assets in `library`, disposing redundant
 * material shells while preserving shared texture sources.
 */
export function deduplicateLibraryMaterials(library: AssetLibrary): Material[] {
  const canonicalByKey = new Map<string, Material>()
  const replacedMaterials = new Set<Material>()
  const uniqueMaterials = new Set<Material>()

  const dedupeMat = (mat: Material): { readonly canonical: Material; readonly replaced: boolean } => {
    const key = getMaterialDedupeKey(mat)
    if (!key) {
      uniqueMaterials.add(mat)
      return { canonical: mat, replaced: false }
    }
    let canonical = canonicalByKey.get(key)
    if (!canonical) {
      canonical = mat
      canonicalByKey.set(key, canonical)
      uniqueMaterials.add(canonical)
      return { canonical, replaced: false }
    }
    uniqueMaterials.add(canonical)
    if (canonical !== mat) {
      replacedMaterials.add(mat)
      return { canonical, replaced: true }
    }
    return { canonical, replaced: false }
  }

  for (const id of library.ids()) {
    const asset = library.get(id)
    if (!asset) continue
    let assetChanged = false
    const nextParts: AssetMeshPart[] = []
    const nextOwnedMats = new Set<Material>()

    for (const part of asset.parts) {
      const baseRes = dedupeMat(part.material)
      nextOwnedMats.add(baseRes.canonical)
      let partChanged = baseRes.replaced

      let nextVariants: Record<string, Material> | undefined
      if (part.variantMaterials) {
        nextVariants = {}
        for (const [vName, vMat] of Object.entries(part.variantMaterials)) {
          const vRes = dedupeMat(vMat)
          nextVariants[vName] = vRes.canonical
          nextOwnedMats.add(vRes.canonical)
          if (vRes.replaced) partChanged = true
        }
      }

      if (partChanged) {
        assetChanged = true
        nextParts.push({
          ...part,
          material: baseRes.canonical,
          ...(nextVariants ? { variantMaterials: nextVariants } : {})
        })
      } else {
        nextParts.push(part)
      }
    }

    if (assetChanged) {
      library.set({
        id: asset.id,
        parts: nextParts,
        ownedGeometries: asset.ownedGeometries,
        ownedMaterials: [...nextOwnedMats]
      })
    }
  }

  for (const dup of replacedMaterials) {
    if (!uniqueMaterials.has(dup)) dup.dispose()
  }

  return [...uniqueMaterials]
}

// biome-ignore lint/suspicious/noExplicitAny: TSL node graphs are dynamically typed in three/tsl
type TslNode = any

const SKY_COLOR_TAG = '__wfcSkyColorApplied'
const SKY_ROUGH_TAG = '__wfcSkyRoughApplied'
const SKY_AO_TAG = '__wfcSkyAoApplied'

/** Screen-space derivative bump mapping (Mikkelsen 2010), guarded against degenerate triangles. */
function bumpNormalFromHeight(height: TslNode, strength: number): TslNode {
  const sx = dFdx(positionView as TslNode) as TslNode
  const sy = dFdy(positionView as TslNode) as TslNode
  const n = normalView as TslNode
  const r1 = sy.cross(n) as TslNode
  const r2 = n.cross(sx) as TslNode
  const det = sx.dot(r1) as TslNode
  const dh = (vec2(dFdx(height), dFdy(height)) as TslNode).mul(strength) as TslNode
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2))) as TslNode
  const perturbed = det.abs().mul(n).sub(grad) as TslNode
  return normalize(select(dot(perturbed, perturbed).greaterThan(1e-20), perturbed, n) as TslNode)
}

interface SkyMaterialReliefOptions {
  readonly macroScale?: number
  readonly grainScale?: number
  readonly albedoContrast?: number
  readonly roughnessContrast?: number
  readonly bumpStrength?: number
}

function applySharedSkyShadingToNodeMaterial(
  mat: MeshStandardNodeMaterial,
  opts: SkyMaterialReliefOptions = {}
): MeshStandardNodeMaterial {
  const ud = mat.userData as Record<string, unknown>
  if (ud[SKY_COLOR_TAG] && ud[SKY_ROUGH_TAG] && ud[SKY_AO_TAG]) return mat

  const isGlass = /glass|glaz|window|pane|vitrine/i.test(mat.name || '')
  const baseColor = vec3(mat.color.r, mat.color.g, mat.color.b) as TslNode
  const mapColor = mat.map ? ((texture(mat.map).rgb as TslNode).mul(baseColor) as TslNode) : baseColor
  const baseRough = float(typeof mat.roughness === 'number' ? mat.roughness : 0.85) as TslNode
  const sampledRough = mat.roughnessMap
    ? ((texture(mat.roughnessMap).g as TslNode).mul(baseRough) as TslNode)
    : baseRough

  if (isGlass) {
    if (!ud[SKY_COLOR_TAG]) {
      const lum = mat.color.r * 0.2126 + mat.color.g * 0.7152 + mat.color.b * 0.0722
      const interiorColor = mat.map || lum > 0.32 ? '#0e1924' : mat.color.getHex()
      const fresnelCol = glassFresnelColorNode({
        interiorColor,
        skyReflectColor: '#8fb4d8',
        f0: 0.06,
        reflectStrength: 1.08
      }) as TslNode
      mat.colorNode = mat.map ? (mix(mapColor, fresnelCol, 0.45) as TslNode) : fresnelCol
      ud[SKY_COLOR_TAG] = true
    }
    if (!ud[SKY_ROUGH_TAG]) {
      mat.roughnessNode = specularAARoughnessNode(clamp(sampledRough, 0.04, 0.98), 0.35)
      ud[SKY_ROUGH_TAG] = true
    }
    mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 1.3)
    if (!ud[SKY_AO_TAG]) {
      const aoTex = mat.aoMap
        ? mix(
            float(1),
            texture(mat.aoMap, mat.aoMap.channel === 1 ? uv(1) : uv()).r as TslNode,
            mat.aoMapIntensity ?? 1
          )
        : float(1)
      const prevAo = mat.aoNode as TslNode | null
      mat.aoNode = prevAo ? prevAo.mul(aoTex) : aoTex
      applyContactAO(mat, { space: 'local', height: 0.85, strength: 0.14, creviceStrength: 0.12, floor: 0.5 })
      ud[SKY_AO_TAG] = true
    }
    mat.needsUpdate = true
    return mat
  }

  const relief = worldMicroReliefNode({
    macroScale: opts.macroScale ?? 0.48,
    grainScale: opts.grainScale ?? 8.2,
    albedoContrast: opts.albedoContrast ?? (mat.map ? 0.05 : 0.12),
    roughnessContrast: opts.roughnessContrast ?? (mat.roughnessMap ? 0.03 : 0.08),
    fadeStart: 18,
    fadeEnd: 130
  })

  if (!ud[SKY_COLOR_TAG]) {
    mat.colorNode = mapColor.mul(relief.albedoMod as TslNode)
    ud[SKY_COLOR_TAG] = true
  }
  if (!ud[SKY_ROUGH_TAG]) {
    const roughInput = clamp(sampledRough.add(relief.roughnessMod as TslNode), 0.06, 0.98)
    mat.roughnessNode = specularAARoughnessNode(roughInput, 0.42)
    ud[SKY_ROUGH_TAG] = true
  }
  if (mat.metalnessMap && !mat.metalnessNode) {
    const baseMetal = float(typeof mat.metalness === 'number' ? mat.metalness : 1)
    mat.metalnessNode = (texture(mat.metalnessMap).b as TslNode).mul(baseMetal)
  }
  const bumpStrength = opts.bumpStrength ?? 0
  if (!mat.normalMap && !mat.normalNode && bumpStrength > 0) {
    mat.normalNode = bumpNormalFromHeight(relief.bumpHeight as TslNode, bumpStrength)
  }
  if (!ud[SKY_AO_TAG]) {
    const aoTex = mat.aoMap
      ? mix(float(1), texture(mat.aoMap, mat.aoMap.channel === 1 ? uv(1) : uv()).r as TslNode, mat.aoMapIntensity ?? 1)
      : float(1)
    const prevAo = mat.aoNode as TslNode | null
    mat.aoNode = prevAo ? prevAo.mul(aoTex) : aoTex
    applyContactAO(mat, { space: 'local', height: 0.95, strength: 0.3, creviceStrength: 0.22, floor: 0.42 })
    ud[SKY_AO_TAG] = true
  }
  mat.needsUpdate = true
  return mat
}

function enhanceLibraryMaterialsWithSkyShading(library: AssetLibrary): void {
  const seen = new Set<Material>()
  const visit = (mat: Material): void => {
    if (seen.has(mat)) return
    seen.add(mat)
    if (mat instanceof MeshStandardNodeMaterial) {
      applySharedSkyShadingToNodeMaterial(mat, { bumpStrength: mat.normalMap ? 0 : 0.03 })
    }
  }
  for (const id of library.ids()) {
    const asset = library.get(id)
    if (!asset) continue
    for (const part of asset.parts) {
      visit(part.material)
      if (part.variantMaterials) {
        for (const vMat of Object.values(part.variantMaterials)) visit(vMat)
      }
    }
  }
}

function upgradeMaterialToNodeMaterial(mat: Material): Material {
  if (mat instanceof MeshStandardNodeMaterial) return mat
  const src = mat as Material & {
    readonly isMeshStandardMaterial?: boolean
    readonly color?: { r?: number }
    readonly roughness?: number
    readonly metalness?: number
    readonly emissive?: { r?: number }
    readonly emissiveIntensity?: number
    readonly map?: Texture | null
    readonly normalMap?: Texture | null
    readonly normalScale?: { x?: number }
    readonly roughnessMap?: Texture | null
    readonly metalnessMap?: Texture | null
    readonly aoMap?: Texture | null
    readonly aoMapIntensity?: number
    readonly emissiveMap?: Texture | null
    readonly alphaMap?: Texture | null
    readonly envMapIntensity?: number
    readonly flatShading?: boolean
  }
  if (!src.isMeshStandardMaterial) return mat
  const nodeMat = new MeshStandardNodeMaterial()
  nodeMat.name = src.name
  if (src.color && typeof src.color.r === 'number') nodeMat.color.copy(src.color as never)
  if (typeof src.roughness === 'number') nodeMat.roughness = src.roughness
  if (typeof src.metalness === 'number') nodeMat.metalness = src.metalness
  if (src.emissive && typeof src.emissive.r === 'number') nodeMat.emissive.copy(src.emissive as never)
  if (typeof src.emissiveIntensity === 'number') nodeMat.emissiveIntensity = src.emissiveIntensity
  nodeMat.map = src.map ?? null
  nodeMat.normalMap = src.normalMap ?? null
  if (src.normalScale && typeof src.normalScale.x === 'number') {
    nodeMat.normalScale.copy(src.normalScale as never)
  }
  nodeMat.roughnessMap = src.roughnessMap ?? null
  nodeMat.metalnessMap = src.metalnessMap ?? null
  nodeMat.aoMap = src.aoMap ?? null
  if (typeof src.aoMapIntensity === 'number') nodeMat.aoMapIntensity = src.aoMapIntensity
  nodeMat.emissiveMap = src.emissiveMap ?? null
  nodeMat.alphaMap = src.alphaMap ?? null
  if (typeof src.envMapIntensity === 'number') nodeMat.envMapIntensity = src.envMapIntensity
  if (typeof src.flatShading === 'boolean') nodeMat.flatShading = src.flatShading
  nodeMat.opacity = src.opacity
  nodeMat.transparent = src.transparent
  nodeMat.alphaTest = src.alphaTest
  nodeMat.depthWrite = src.depthWrite
  nodeMat.depthTest = src.depthTest
  nodeMat.side = src.side
  nodeMat.userData = { ...src.userData }
  return nodeMat
}

function upgradeLibraryMaterialsToNodeMaterials(library: AssetLibrary): void {
  const upgradedMap = new Map<Material, Material>()
  const replaced = new Set<Material>()
  const active = new Set<Material>()

  const getUpgraded = (mat: Material): Material => {
    let next = upgradedMap.get(mat)
    if (!next) {
      next = upgradeMaterialToNodeMaterial(mat)
      upgradedMap.set(mat, next)
    }
    if (next !== mat) replaced.add(mat)
    active.add(next)
    return next
  }

  for (const id of library.ids()) {
    const asset = library.get(id)
    if (!asset) continue
    let changed = false
    const nextOwned = new Set<Material>()
    const nextParts: AssetMeshPart[] = []
    for (const part of asset.parts) {
      const nextMat = getUpgraded(part.material)
      nextOwned.add(nextMat)
      if (nextMat !== part.material) changed = true
      let nextVariants: Record<string, Material> | undefined
      if (part.variantMaterials) {
        nextVariants = {}
        for (const [vName, vMat] of Object.entries(part.variantMaterials)) {
          const nextV = getUpgraded(vMat)
          nextVariants[vName] = nextV
          nextOwned.add(nextV)
          if (nextV !== vMat) changed = true
        }
      }
      nextParts.push(
        changed ? { ...part, material: nextMat, ...(nextVariants ? { variantMaterials: nextVariants } : {}) } : part
      )
    }
    if (changed) {
      library.set({
        id: asset.id,
        parts: nextParts,
        ownedGeometries: asset.ownedGeometries,
        ownedMaterials: [...nextOwned]
      })
    }
  }
  for (const oldMat of replaced) {
    if (!active.has(oldMat)) oldMat.dispose()
  }
}

/**
 * Resolve the effective anisotropic filtering level (`>= 1`) from an explicit number, a three.js
 * renderer (`WebGPURenderer` / `WebGLRenderer`), or {@link DEFAULT_TEXTURE_ANISOTROPY}.
 */
export function resolveMaxAnisotropy(
  rendererOrAnisotropy?: number | AnisotropyRendererLike,
  fallback = DEFAULT_TEXTURE_ANISOTROPY
): number {
  const safeFallback = Number.isFinite(fallback) ? Math.max(1, fallback) : DEFAULT_TEXTURE_ANISOTROPY
  if (typeof rendererOrAnisotropy === 'number') {
    return Number.isFinite(rendererOrAnisotropy) ? Math.max(1, rendererOrAnisotropy) : safeFallback
  }
  if (rendererOrAnisotropy && typeof rendererOrAnisotropy === 'object') {
    const raw =
      typeof rendererOrAnisotropy.getMaxAnisotropy === 'function'
        ? rendererOrAnisotropy.getMaxAnisotropy()
        : typeof rendererOrAnisotropy.capabilities?.getMaxAnisotropy === 'function'
          ? rendererOrAnisotropy.capabilities.getMaxAnisotropy()
          : undefined
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return Math.max(1, raw)
    }
  }
  return safeFallback
}

function isFilterable2DTexture(value: unknown): value is Texture {
  if (!value || typeof value !== 'object') return false
  const t = value as Texture & {
    readonly isTexture?: boolean
    readonly isCubeTexture?: boolean
    readonly isRenderTargetTexture?: boolean
    readonly isDepthTexture?: boolean
    readonly isData3DTexture?: boolean
  }
  return t.isTexture === true && !t.isCubeTexture && !t.isRenderTargetTexture && !t.isDepthTexture && !t.isData3DTexture
}

/**
 * Enable mipmaps (`generateMipmaps = true`, `LinearMipmapLinearFilter`, `LinearFilter`) and set
 * anisotropic filtering on every 2D texture attached to `material`. Returns the number of textures updated.
 */
export function applyTextureFilteringToMaterial(
  material: Material,
  rendererOrAnisotropy?: number | AnisotropyRendererLike,
  visitedTextures?: Set<Texture>
): number {
  const anisotropy = resolveMaxAnisotropy(rendererOrAnisotropy)
  const record = material as unknown as Record<string, unknown>
  const seen = visitedTextures ?? new Set<Texture>()
  let updated = 0

  const configure = (candidate: unknown): void => {
    if (!isFilterable2DTexture(candidate) || seen.has(candidate)) return
    seen.add(candidate)
    const compressed = (candidate as { readonly isCompressedTexture?: boolean }).isCompressedTexture === true
    if (!compressed) {
      candidate.generateMipmaps = true
    }
    candidate.minFilter = LinearMipmapLinearFilter
    candidate.magFilter = LinearFilter
    candidate.anisotropy = anisotropy
    candidate.needsUpdate = true
    updated++
  }

  for (let i = 0; i < TEXTURE_SLOTS.length; i++) {
    configure(record[TEXTURE_SLOTS[i]])
  }
  for (const key of Object.keys(record)) {
    if (key === 'envMap') continue
    configure(record[key])
  }
  return updated
}

/**
 * Enable mipmaps and anisotropic filtering on every 2D texture across all materials (default and
 * `KHR_materials_variants`) in `library`. Returns the number of unique textures updated.
 */
export function applyTextureFilteringToLibrary(
  library: AssetLibrary,
  rendererOrAnisotropy?: number | AnisotropyRendererLike
): number {
  const anisotropy = resolveMaxAnisotropy(rendererOrAnisotropy)
  const visitedMaterials = new Set<Material>()
  const visitedTextures = new Set<Texture>()
  let updated = 0

  const visitMaterial = (mat: Material | undefined): void => {
    if (!mat || visitedMaterials.has(mat)) return
    visitedMaterials.add(mat)
    updated += applyTextureFilteringToMaterial(mat, anisotropy, visitedTextures)
  }

  for (const id of library.ids()) {
    const asset = library.get(id)
    if (!asset) continue
    for (let i = 0; i < asset.parts.length; i++) {
      const part = asset.parts[i]
      visitMaterial(part.material)
      if (part.variantMaterials) {
        for (const vm of Object.values(part.variantMaterials)) {
          visitMaterial(vm)
        }
      }
    }
    for (let i = 0; i < asset.ownedMaterials.length; i++) {
      visitMaterial(asset.ownedMaterials[i])
    }
  }
  return updated
}

/**
 * Load all non-null GLB/glTF assets from an {@link AssetCatalog} (or a {@link TilesetManifest} via
 * {@link tilesetToCatalog}) into an {@link AssetLibrary}, using bounded concurrency, temporary
 * in-flight `THREE.Cache`, `KHR_materials_variants` extraction, optional shared PBR material deduplication,
 * and automatic mipmap + anisotropic texture filtering.
 */
export async function loadAssetLibrary(
  catalogOrManifest: AssetCatalog | TilesetManifest,
  options: LoadAssetLibraryOptions = {}
): Promise<AssetLibrary> {
  const catalog: AssetCatalog = 'assets' in catalogOrManifest ? catalogOrManifest : tilesetToCatalog(catalogOrManifest)
  const maxConcurrent = options.maxConcurrent ?? 8
  const loader: GLTFLoaderLike = options.loader
    ? options.maxConcurrent !== undefined
      ? createBoundedGltfLoader(maxConcurrent, options.loader)
      : options.loader
    : createBoundedGltfLoader(maxConcurrent)
  const mergeByMaterial = options.mergeByMaterial ?? true
  const dedupeMaterials = options.dedupeMaterials ?? true
  const onProgress = options.onProgress
  const yieldNow = () =>
    typeof setTimeout === 'function' ? new Promise<void>((resolve) => setTimeout(resolve, 0)) : Promise.resolve()

  const nonNullAssets = catalog.assets.filter((a) => a.mesh !== null)
  const uniqueUrls = new Set(nonNullAssets.map((a) => resolveAssetUrl(a.mesh!, options.baseUrl)))
  const urlCount = uniqueUrls.size
  const postSteps = dedupeMaterials ? 4 : 3
  const totalSteps = Math.max(1, urlCount + postSteps)
  let extractedCount = 0
  let lastYield = performance.now()

  // Cache loaded scenes by resolved URL so tiles sharing a GLB do not fetch twice.
  const urlCache = new Map<string, Promise<Awaited<ReturnType<typeof extractGltfMeshPartsWithVariants>>>>()
  const loadedAssets: LoadedAsset[] = []
  const discoveredVariants = new Set<string>()

  const loadUrl = (url: string) => {
    let promise = urlCache.get(url)
    if (!promise) {
      promise = loader.loadAsync(url).then(async (gltf) => {
        if (performance.now() - lastYield >= 12) {
          await yieldNow()
          lastYield = performance.now()
        }
        const extracted = await extractGltfMeshPartsWithVariants(gltf, mergeByMaterial)
        extractedCount++
        onProgress?.(
          Math.min(urlCount, extractedCount),
          totalSteps,
          `Loading tileset GLBs (${extractedCount}/${Math.max(1, urlCount)})…`
        )
        return extracted
      })
      urlCache.set(url, promise)
    }
    return promise
  }

  onProgress?.(0, totalSteps, `Fetching ${urlCount} tileset GLBs…`)
  const prevCacheEnabled = Cache.enabled
  Cache.enabled = true
  try {
    await Promise.all(
      nonNullAssets.map(async (asset) => {
        const url = resolveAssetUrl(asset.mesh!, options.baseUrl)
        const extracted = await loadUrl(url)
        for (let i = 0; i < extracted.variantNames.length; i++) {
          discoveredVariants.add(extracted.variantNames[i])
        }
        loadedAssets.push({
          id: asset.id,
          parts: extracted.parts,
          ownedGeometries: extracted.ownedGeometries,
          ownedMaterials: extracted.ownedMaterials
        })
      })
    )
  } finally {
    Cache.enabled = prevCacheEnabled
  }

  let step = urlCount
  const library = new AssetLibrary(loadedAssets, undefined, [...discoveredVariants])
  onProgress?.(step, totalSteps, 'Upgrading PBR node materials…')
  await yieldNow()
  upgradeLibraryMaterialsToNodeMaterials(library)
  step++
  if (dedupeMaterials) {
    onProgress?.(step, totalSteps, 'Deduplicating shared materials…')
    await yieldNow()
    deduplicateLibraryMaterials(library)
    step++
  }
  onProgress?.(step, totalSteps, 'Applying sky contact AO & relief…')
  await yieldNow()
  enhanceLibraryMaterialsWithSkyShading(library)
  step++
  onProgress?.(step, totalSteps, 'Configuring anisotropic filtering…')
  await yieldNow()
  const maxAnisotropy =
    options.anisotropy !== undefined ? resolveMaxAnisotropy(options.anisotropy) : resolveMaxAnisotropy(options.renderer)
  applyTextureFilteringToLibrary(library, maxAnisotropy)
  onProgress?.(totalSteps, totalSteps, 'Tileset library ready…')
  return library
}

// ---------- Procedural synthetic building geometry (BufferGeometry built straight into typed arrays) ----------

interface BoxDef {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
  readonly minZ: number
  readonly maxZ: number
}

function buildBoxesGeometry(boxes: readonly BoxDef[]): BufferGeometry {
  const vertsPerBox = 36
  const totalVerts = boxes.length * vertsPerBox
  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const uvs = new Float32Array(totalVerts * 2)
  let vi = 0

  const pushQuad = (
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
    nx: number,
    ny: number,
    nz: number,
    uScale: number,
    vScale: number
  ): void => {
    const tri: readonly (readonly [readonly [number, number, number], number, number])[] = [
      [p0, 0, 0],
      [p1, uScale, 0],
      [p2, uScale, vScale],
      [p0, 0, 0],
      [p2, uScale, vScale],
      [p3, 0, vScale]
    ]
    for (let i = 0; i < 6; i++) {
      const [p, u, v] = tri[i]
      const o3 = vi * 3
      positions[o3] = p[0]
      positions[o3 + 1] = p[1]
      positions[o3 + 2] = p[2]
      normals[o3] = nx
      normals[o3 + 1] = ny
      normals[o3 + 2] = nz
      const o2 = vi * 2
      uvs[o2] = u
      uvs[o2 + 1] = v
      vi++
    }
  }

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY

  for (const b of boxes) {
    const { minX: x0, maxX: x1, minY: y0, maxY: y1, minZ: z0, maxZ: z1 } = b
    if (x0 < minX) minX = x0
    if (y0 < minY) minY = y0
    if (z0 < minZ) minZ = z0
    if (x1 > maxX) maxX = x1
    if (y1 > maxY) maxY = y1
    if (z1 > maxZ) maxZ = z1
    const dx = x1 - x0
    const dy = y1 - y0
    const dz = z1 - z0
    // +Z
    pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, dx, dy)
    // -Z
    pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, dx, dy)
    // +X
    pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, dz, dy)
    // -X
    pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0, dz, dy)
    // +Y
    pushQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], 0, 1, 0, dx, dz)
    // -Y
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0, -1, 0, dx, dz)
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(positions, 3))
  geo.setAttribute('normal', new BufferAttribute(normals, 3))
  geo.setAttribute('uv', new BufferAttribute(uvs, 2))
  const box = new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ))
  geo.boundingBox = box
  const sphere = new Sphere()
  box.getBoundingSphere(sphere)
  geo.boundingSphere = sphere
  return geo
}

/**
 * Create a procedural three.js {@link AssetLibrary} matching {@link createSyntheticBuildingTileset}.
 * Every tile obeys the contract bounds `x ∈ [-sx/2, sx/2], y ∈ [0, sy], z ∈ [-sz/2, sz/2]` and
 * merges boxes per material so each `(tile, material)` renders in one `InstancedMesh`.
 */
export function createSyntheticBuildingAssetLibrary(manifest: TilesetManifest): AssetLibrary {
  const [sx, sy, sz] = manifest.cellSize
  const hx = sx / 2
  const hz = sz / 2

  const matBrick = applySharedSkyShadingToNodeMaterial(
    new MeshStandardNodeMaterial({ name: 'SyntheticBrick', color: '#9c5240', roughness: 0.88, metalness: 0.02 }),
    { macroScale: 0.55, grainScale: 9.5, albedoContrast: 0.14, roughnessContrast: 0.09, bumpStrength: 0.055 }
  )
  const matStucco = applySharedSkyShadingToNodeMaterial(
    new MeshStandardNodeMaterial({ name: 'SyntheticStucco', color: '#dcd2c0', roughness: 0.82, metalness: 0.02 }),
    { macroScale: 0.45, grainScale: 8.5, albedoContrast: 0.1, roughnessContrast: 0.08, bumpStrength: 0.04 }
  )
  const matTrim = applySharedSkyShadingToNodeMaterial(
    new MeshStandardNodeMaterial({ name: 'SyntheticTrim', color: '#6b655e', roughness: 0.72, metalness: 0.05 }),
    { macroScale: 0.5, grainScale: 8.0, albedoContrast: 0.11, roughnessContrast: 0.08, bumpStrength: 0.045 }
  )
  const matGlass = applyPhysicalGlass(
    new MeshStandardNodeMaterial({ name: 'SyntheticGlass', color: '#2b4459', roughness: 0.07, metalness: 0.1 }),
    {
      interiorColor: '#122230',
      skyReflectColor: '#92b6da',
      f0: 0.06,
      roughness: 0.07,
      metalness: 0.1,
      reflectStrength: 1.15
    }
  )
  applyContactAO(matGlass, { space: 'local', height: 0.8, strength: 0.14, creviceStrength: 0.12, floor: 0.52 })
  matGlass.envMapIntensity = 1.35
  Object.assign(matGlass.userData, {
    [SKY_COLOR_TAG]: true,
    [SKY_ROUGH_TAG]: true,
    [SKY_AO_TAG]: true
  })
  const matWood = applySharedSkyShadingToNodeMaterial(
    new MeshStandardNodeMaterial({ name: 'SyntheticWood', color: '#5c3c28', roughness: 0.78, metalness: 0.02 }),
    { macroScale: 0.65, grainScale: 11.0, albedoContrast: 0.13, roughnessContrast: 0.09, bumpStrength: 0.05 }
  )
  const matRoof = applySharedSkyShadingToNodeMaterial(
    new MeshStandardNodeMaterial({ name: 'SyntheticRoof', color: '#45484d', roughness: 0.9, metalness: 0.04 }),
    { macroScale: 0.45, grainScale: 10.5, albedoContrast: 0.12, roughnessContrast: 0.08, bumpStrength: 0.05 }
  )
  const matInterior = applySharedSkyShadingToNodeMaterial(
    new MeshStandardNodeMaterial({ name: 'SyntheticInterior', color: '#78726a', roughness: 0.92, metalness: 0.0 }),
    { macroScale: 0.45, grainScale: 7.5, albedoContrast: 0.09, roughnessContrast: 0.06, bumpStrength: 0.03 }
  )
  const allMaterials = [matBrick, matStucco, matTrim, matGlass, matWood, matRoof, matInterior]

  const identity = new Matrix4()

  const makeAsset = (
    id: string,
    groups: readonly { readonly material: Material; readonly boxes: readonly BoxDef[] }[]
  ): LoadedAsset => {
    const parts: AssetMeshPart[] = []
    const ownedGeometries: BufferGeometry[] = []
    for (const g of groups) {
      if (g.boxes.length === 0) continue
      const geometry = buildBoxesGeometry(g.boxes)
      ownedGeometries.push(geometry)
      parts.push({ geometry, material: g.material, localMatrix: identity.clone() })
    }
    return { id, parts, ownedGeometries, ownedMaterials: [] }
  }

  const assets: LoadedAsset[] = []
  const wallDepth = hz - 0.12 // slight facade setback for crisp architectural depth

  for (const tile of manifest.tiles) {
    if (tile.mesh === null) continue
    switch (tile.id) {
      case 'interior_fill':
        assets.push(
          makeAsset(tile.id, [
            { material: matInterior, boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: sy, minZ: -hz, maxZ: hz }] }
          ])
        )
        break

      case 'ground_wall_plain':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matBrick,
              boxes: [{ minX: -hx, maxX: hx, minY: 0.28, maxY: sy - 0.18, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: 0, maxY: 0.28, minZ: -hz, maxZ: wallDepth + 0.06 },
                { minX: -hx, maxX: hx, minY: sy - 0.18, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.08 }
              ]
            }
          ])
        )
        break

      case 'ground_wall_door':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matBrick,
              boxes: [{ minX: -hx, maxX: hx, minY: 0.28, maxY: sy - 0.18, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: 0, maxY: 0.28, minZ: -hz, maxZ: wallDepth + 0.06 },
                { minX: -hx, maxX: hx, minY: sy - 0.18, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.08 },
                { minX: -0.68, maxX: 0.68, minY: 2.28, maxY: 2.46, minZ: wallDepth, maxZ: wallDepth + 0.12 }
              ]
            },
            {
              material: matWood,
              boxes: [
                { minX: -0.55, maxX: 0.55, minY: 0.08, maxY: 2.28, minZ: wallDepth - 0.02, maxZ: wallDepth + 0.06 }
              ]
            }
          ])
        )
        break

      case 'ground_wall_storefront':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matBrick,
              boxes: [{ minX: -hx, maxX: hx, minY: 0.28, maxY: sy - 0.18, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: 0, maxY: 0.28, minZ: -hz, maxZ: wallDepth + 0.06 },
                { minX: -hx, maxX: hx, minY: sy - 0.18, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.08 },
                { minX: -1.25, maxX: 1.25, minY: 2.38, maxY: 2.6, minZ: wallDepth, maxZ: wallDepth + 0.16 }
              ]
            },
            {
              material: matGlass,
              boxes: [
                { minX: -1.12, maxX: 1.12, minY: 0.42, maxY: 2.35, minZ: wallDepth - 0.02, maxZ: wallDepth + 0.05 }
              ]
            }
          ])
        )
        break

      case 'ground_corner_outer':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matBrick,
              boxes: [{ minX: -hx, maxX: wallDepth, minY: 0.28, maxY: sy - 0.18, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: wallDepth + 0.06, minY: 0, maxY: 0.28, minZ: -hz, maxZ: wallDepth + 0.06 },
                { minX: -hx, maxX: wallDepth + 0.08, minY: sy - 0.18, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.08 },
                {
                  minX: wallDepth - 0.22,
                  maxX: wallDepth + 0.04,
                  minY: 0.28,
                  maxY: sy - 0.18,
                  minZ: wallDepth - 0.22,
                  maxZ: wallDepth + 0.04
                }
              ]
            }
          ])
        )
        break

      case 'ground_corner_inner':
        assets.push(
          makeAsset(tile.id, [
            { material: matBrick, boxes: [{ minX: -hx, maxX: hx, minY: 0.28, maxY: sy - 0.18, minZ: -hz, maxZ: hz }] },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: 0, maxY: 0.28, minZ: -hz, maxZ: hz },
                { minX: -hx, maxX: hx, minY: sy - 0.18, maxY: sy, minZ: -hz, maxZ: hz }
              ]
            }
          ])
        )
        break

      case 'upper_wall_window':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matStucco,
              boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: sy - 0.12, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: sy - 0.12, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.06 },
                { minX: -0.95, maxX: -0.18, minY: 0.85, maxY: 0.96, minZ: wallDepth, maxZ: wallDepth + 0.1 },
                { minX: 0.18, maxX: 0.95, minY: 0.85, maxY: 0.96, minZ: wallDepth, maxZ: wallDepth + 0.1 }
              ]
            },
            {
              material: matGlass,
              boxes: [
                { minX: -0.88, maxX: -0.25, minY: 0.96, maxY: 2.35, minZ: wallDepth - 0.02, maxZ: wallDepth + 0.05 },
                { minX: 0.25, maxX: 0.88, minY: 0.96, maxY: 2.35, minZ: wallDepth - 0.02, maxZ: wallDepth + 0.05 }
              ]
            }
          ])
        )
        break

      case 'upper_wall_balcony':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matStucco,
              boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: sy - 0.12, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: sy - 0.12, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.06 },
                { minX: -1.15, maxX: 1.15, minY: 0.05, maxY: 0.22, minZ: wallDepth, maxZ: hz },
                { minX: -1.15, maxX: 1.15, minY: 0.95, maxY: 1.05, minZ: hz - 0.08, maxZ: hz },
                { minX: -1.15, maxX: -1.07, minY: 0.22, maxY: 1.05, minZ: wallDepth, maxZ: hz },
                { minX: 1.07, maxX: 1.15, minY: 0.22, maxY: 1.05, minZ: wallDepth, maxZ: hz }
              ]
            },
            {
              material: matGlass,
              boxes: [
                { minX: -0.75, maxX: 0.75, minY: 0.22, maxY: 2.4, minZ: wallDepth - 0.02, maxZ: wallDepth + 0.05 }
              ]
            }
          ])
        )
        break

      case 'upper_wall_bay':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matStucco,
              boxes: [
                { minX: -hx, maxX: hx, minY: 0, maxY: sy - 0.12, minZ: -hz, maxZ: wallDepth },
                { minX: -1.05, maxX: 1.05, minY: 0.35, maxY: sy - 0.22, minZ: wallDepth, maxZ: hz }
              ]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: sy - 0.12, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.06 },
                { minX: -1.1, maxX: 1.1, minY: sy - 0.24, maxY: sy - 0.12, minZ: wallDepth, maxZ: hz },
                { minX: -1.1, maxX: 1.1, minY: 0.25, maxY: 0.38, minZ: wallDepth, maxZ: hz }
              ]
            },
            {
              material: matGlass,
              boxes: [{ minX: -0.82, maxX: 0.82, minY: 0.92, maxY: 2.38, minZ: hz - 0.05, maxZ: hz + 0.01 }]
            }
          ])
        )
        break

      case 'upper_wall_plain':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matStucco,
              boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: sy - 0.12, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [{ minX: -hx, maxX: hx, minY: sy - 0.12, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.06 }]
            }
          ])
        )
        break

      case 'upper_corner_outer':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matStucco,
              boxes: [{ minX: -hx, maxX: wallDepth, minY: 0, maxY: sy - 0.12, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: wallDepth + 0.06, minY: sy - 0.12, maxY: sy, minZ: -hz, maxZ: wallDepth + 0.06 },
                {
                  minX: wallDepth - 0.2,
                  maxX: wallDepth + 0.04,
                  minY: 0,
                  maxY: sy - 0.12,
                  minZ: wallDepth - 0.2,
                  maxZ: wallDepth + 0.04
                }
              ]
            }
          ])
        )
        break

      case 'upper_corner_inner':
        assets.push(
          makeAsset(tile.id, [
            { material: matStucco, boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: sy - 0.12, minZ: -hz, maxZ: hz }] },
            { material: matTrim, boxes: [{ minX: -hx, maxX: hx, minY: sy - 0.12, maxY: sy, minZ: -hz, maxZ: hz }] }
          ])
        )
        break

      case 'roof_flat_interior':
        assets.push(
          makeAsset(tile.id, [
            { material: matRoof, boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: 0.35, minZ: -hz, maxZ: hz }] }
          ])
        )
        break

      case 'roof_parapet_edge':
        assets.push(
          makeAsset(tile.id, [
            { material: matRoof, boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: 0.35, minZ: -hz, maxZ: wallDepth }] },
            {
              material: matTrim,
              boxes: [
                { minX: -hx, maxX: hx, minY: 0, maxY: 0.92, minZ: wallDepth - 0.28, maxZ: wallDepth + 0.06 },
                { minX: -hx, maxX: hx, minY: 0.92, maxY: 1.04, minZ: wallDepth - 0.32, maxZ: wallDepth + 0.1 }
              ]
            }
          ])
        )
        break

      case 'roof_parapet_corner_outer':
        assets.push(
          makeAsset(tile.id, [
            {
              material: matRoof,
              boxes: [{ minX: -hx, maxX: wallDepth, minY: 0, maxY: 0.35, minZ: -hz, maxZ: wallDepth }]
            },
            {
              material: matTrim,
              boxes: [
                {
                  minX: -hx,
                  maxX: wallDepth + 0.06,
                  minY: 0,
                  maxY: 0.92,
                  minZ: wallDepth - 0.28,
                  maxZ: wallDepth + 0.06
                },
                {
                  minX: wallDepth - 0.28,
                  maxX: wallDepth + 0.06,
                  minY: 0,
                  maxY: 0.92,
                  minZ: -hz,
                  maxZ: wallDepth + 0.06
                },
                {
                  minX: -hx,
                  maxX: wallDepth + 0.1,
                  minY: 0.92,
                  maxY: 1.04,
                  minZ: wallDepth - 0.32,
                  maxZ: wallDepth + 0.1
                },
                {
                  minX: wallDepth - 0.32,
                  maxX: wallDepth + 0.1,
                  minY: 0.92,
                  maxY: 1.04,
                  minZ: -hz,
                  maxZ: wallDepth + 0.1
                }
              ]
            }
          ])
        )
        break

      case 'roof_parapet_corner_inner':
        assets.push(
          makeAsset(tile.id, [
            { material: matRoof, boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: 0.35, minZ: -hz, maxZ: hz }] },
            {
              material: matTrim,
              boxes: [{ minX: wallDepth - 0.28, maxX: hx, minY: 0, maxY: 1.04, minZ: wallDepth - 0.28, maxZ: hz }]
            }
          ])
        )
        break

      default:
        assets.push(
          makeAsset(tile.id, [
            { material: matStucco, boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: sy, minZ: -hz, maxZ: hz }] }
          ])
        )
        break
    }
  }

  return new AssetLibrary(assets, allMaterials)
}
