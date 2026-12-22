/**
 * Three.js asset loader, cornice/landmark profiler, and `InstancedMesh` renderer for the
 * gradient-descent building generator (`scripts/blender/gd_building.py`).
 *
 * Loads per-asset GLBs exported by `scripts/blender/export_glb.py` (`/assets/glb/manifest.json`),
 * applies mipmap + anisotropic texture filtering, infers Blender's exact cornice overhang / eave lift
 * and landmark flashing-curb parameters from module geometry, and renders all placed building modules
 * and rooftop clutter with one `THREE.InstancedMesh` per unique `(module, mesh, material)` alongside
 * procedural hip / gable / mansard-cap roof meshes.
 */
import * as THREE from 'three'
import { type GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import {
  buildGdRoofGeometries,
  disposeGdRoofGeometries,
  type GdRoofGeometries,
  type GdUnitBounds
} from './gd-building-roof.ts'
import {
  GD_BUILDING_WING_RANGES,
  GD_MODULE_SLOTS,
  resolveGdBuildingOptions,
  selectGdBuildingForm,
  solveGdBuilding,
  type GdBuildingInput,
  type GdBuildingLayout,
  type GdBuildingOptions,
  type GdFootprint,
  type GdModuleSlot,
  type GdRoofStyle
} from './gd-building-solver.ts'

// ---- Manifest schemas (matching scripts/blender/assets/glb/manifest.json) ------------------------------------

/** Axis-aligned bounding box stored in `manifest.json` (glTF +Y-up metres). */
export interface GdAssetBounds {
  min: readonly [number, number, number]
  max: readonly [number, number, number]
  size: readonly [number, number, number]
}

/** One asset entry in `scripts/blender/assets/glb/manifest.json`. */
export interface GdManifestAsset {
  id: string
  name: string
  category: string
  subcategory?: string
  file: string
  fileSize?: number
  bounds: GdAssetBounds
  triangles?: number
  materials: readonly string[]
  textures?: readonly string[]
  groundOffsetY?: number
  cellOffsetY?: number
  cellSize?: readonly [number, number, number]
  slot?: string
  buildingType?: string
  buildingSlug?: string
}

/** One building-type index entry under `manifest.buildingTypes[slug]`. */
export interface GdBuildingTypeSpec {
  name: string
  group: string
  role: string
  motif: string
  sourceScript?: string
  /** `[cellWidth, floorHeight]` in metres. */
  cell: readonly [number, number]
  /** `[cellWidth, floorHeight, cellWidth]` in glTF metres. */
  cellSize: readonly [number, number, number]
  /** Representative `[sizeX, sizeY, sizeZ]` lot dimensions in cells. */
  representativeSize: readonly [number, number, number]
  /** Representative seed used when exporting the reference building GLB. */
  representativeSeed: number
  /** Asset ID of the full representative building GLB (e.g. `'city-brownstone'`). */
  buildingAsset: string
  footprints: readonly GdFootprint[]
  roofs: readonly GdRoofStyle[]
  roofPitch: number
  roofMaxRise: number
  roofHeight: number
  setback: number
  heightNoise: number
  clutterDensity: number
  roofMaterial: string | null
  gableMaterial: string | null
  modules: Readonly<Record<GdModuleSlot, string | null>>
  clutter: readonly string[]
}

/** Top-level schema of `scripts/blender/assets/glb/manifest.json`. */
export interface GdAssetManifest {
  name: string
  version: number
  seed?: number
  buildingTypes: Readonly<Record<string, GdBuildingTypeSpec>>
  assets: readonly GdManifestAsset[]
}

// ---- Texture anisotropy & wrapping hygiene -------------------------------------------------------------------

/** Renderer-like object exposing maximum anisotropic filtering level. */
export interface GdAnisotropyRendererLike {
  getMaxAnisotropy?: () => number
  capabilities?: { getMaxAnisotropy?: () => number }
}

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'bumpMap',
  'alphaMap',
  'displacementMap',
  'specularMap',
  'specularColorMap',
  'specularIntensityMap',
  'clearcoatMap',
  'clearcoatRoughnessMap',
  'clearcoatNormalMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'transmissionMap',
  'thicknessMap'
] as const

/** Resolve a safe maximum anisotropy level (`>= 1`, default `16`). */
export function resolveGdMaxAnisotropy(
  rendererOrAnisotropy?: number | GdAnisotropyRendererLike,
  fallback = 16
): number {
  const safeFallback = Math.max(1, fallback)
  if (typeof rendererOrAnisotropy === 'number' && Number.isFinite(rendererOrAnisotropy) && rendererOrAnisotropy >= 1) {
    return rendererOrAnisotropy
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

function isFilterable2DTexture(value: unknown): value is THREE.Texture {
  if (!value || typeof value !== 'object') return false
  const t = value as THREE.Texture & {
    readonly isTexture?: boolean
    readonly isCubeTexture?: boolean
    readonly isRenderTargetTexture?: boolean
    readonly isDepthTexture?: boolean
    readonly isData3DTexture?: boolean
  }
  return t.isTexture === true && !t.isCubeTexture && !t.isRenderTargetTexture && !t.isDepthTexture && !t.isData3DTexture
}

/**
 * Enable mipmaps (`LinearMipmapLinearFilter` / `LinearFilter`) and anisotropic filtering on every 2D texture
 * attached to `material` (matching `applyTextureFilteringToMaterial` in `threejs-wave-function-collapse`).
 * Optionally forces `RepeatWrapping` for tiled procedural roof/gable surfaces.
 */
export function applyGdTextureFilteringToMaterial(
  material: THREE.Material,
  rendererOrAnisotropy?: number | GdAnisotropyRendererLike,
  forceRepeatWrapping = false,
  visitedTextures?: Set<THREE.Texture>
): number {
  const anisotropy = resolveGdMaxAnisotropy(rendererOrAnisotropy)
  const record = material as unknown as Record<string, unknown>
  const seen = visitedTextures ?? new Set<THREE.Texture>()
  let updated = 0

  const configure = (candidate: unknown): void => {
    if (!isFilterable2DTexture(candidate) || seen.has(candidate)) return
    seen.add(candidate)
    const compressed = (candidate as { readonly isCompressedTexture?: boolean }).isCompressedTexture === true
    if (!compressed) {
      candidate.generateMipmaps = true
    }
    candidate.minFilter = THREE.LinearMipmapLinearFilter
    candidate.magFilter = THREE.LinearFilter
    candidate.anisotropy = anisotropy
    if (forceRepeatWrapping) {
      candidate.wrapS = THREE.RepeatWrapping
      candidate.wrapT = THREE.RepeatWrapping
    }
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

// ---- Loaded module & building asset library types ------------------------------------------------------------

/** One mesh/material primitive inside a loaded module GLB. */
export interface GdModuleMeshPart {
  geometry: THREE.BufferGeometry
  material: THREE.Material
  /** Local transform of this mesh relative to the GLB root. */
  localMatrix: THREE.Matrix4
}

/** A loaded GLB module ready for `InstancedMesh` rendering. */
export interface GdLoadedModule {
  id: string
  parts: readonly GdModuleMeshPart[]
  /** Original Blender Z min in metres subtracted when grounding the GLB (`cellOffsetY` / `groundOffsetY`). */
  cellOffsetY: number
  /** Exported cell width in metres (for unit-cell building modules; `1` for clutter). */
  exportCellWidth: number
  /** Exported floor height in metres (for unit-cell building modules; `1` for clutter). */
  exportFloorHeight: number
  /** Ordered list of unique material names in this module. */
  materials: readonly THREE.Material[]
}

/** Resolved roof material set for generated hip / gable / mansard-cap roofs. */
export interface GdRoofMaterials {
  roof: THREE.Material
  ridge: THREE.Material
  gable: THREE.Material
  trim: THREE.Material
  gutter: THREE.Material
}

/** Inferred cornice & overhang profile matching `_cornice_profile` in `scripts/blender/gd_building.py`. */
export interface GdCorniceProfile {
  eaveOverhang: number
  rakeOverhang: number
  eaveLift: number
}

/** Complete loaded asset bundle for one building type (modules, clutter, roof materials, bounds). */
export interface GdBuildingAssets {
  slug: string
  typeSpec: GdBuildingTypeSpec
  /** Map from slot name to loaded module (`null` if slot has no geometry for this building type). */
  modules: Readonly<Record<GdModuleSlot, GdLoadedModule | null>>
  /** Loaded rooftop clutter variants in manifest order. */
  clutter: readonly GdLoadedModule[]
  /** Resolved PBR materials for generated pitched roofs. */
  roofMaterials: GdRoofMaterials
  /** Landmark bounds in Blender unit-cell coordinates (for pitched-roof flashing curb plinth). */
  landmarkUnitBounds: GdUnitBounds | null
  /** Dispose geometries and materials owned exclusively by this bundle (skip if sharing a cache). */
  dispose: () => void
}

/** Shared cache across multiple {@link loadGdBuildingAssets} calls so clutter, modules and textures never load twice. */
export interface GdAssetCache {
  modules: Map<string, Promise<GdLoadedModule>>
  extraMaterials: Map<string, Promise<Map<string, THREE.Material>>>
  /** One texture per image file, sampler and transform, shared by every module that uses it. */
  textures?: Map<string, THREE.Texture>
}

/** Create a reusable asset cache for loading multiple building types efficiently. */
export function createGdAssetCache(): GdAssetCache {
  return {
    modules: new Map(),
    extraMaterials: new Map(),
    textures: new Map()
  }
}

/** Options for {@link loadGdBuildingAssets}. */
export interface LoadGdBuildingAssetsOptions {
  /** Base URL where `manifest.json` lives (e.g. `'/assets/glb/'`). */
  baseUrl?: string
  /** Optional shared cache across building types. */
  cache?: GdAssetCache
  /** Optional custom `GLTFLoader` instance. */
  loader?: GLTFLoader
  /** Renderer or explicit max anisotropy level for texture filtering (default `16`). */
  anisotropy?: number | GdAnisotropyRendererLike
  /** Load missing roof/gable materials from `typeSpec.buildingAsset` if absent from module GLBs (default `true`). */
  fetchFallbackRoofMaterials?: boolean
  /** Optional progress callback invoked as module & clutter GLBs finish loading. */
  onProgress?: (loaded: number, total: number, detail?: string) => void
}

function joinAssetUrl(baseUrl: string, relPath: string): string {
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const cleanRel = relPath.startsWith('/') ? relPath.slice(1) : relPath
  return `${cleanBase}${cleanRel}`
}

/**
 * Points a loaded module's materials at one shared texture per image file, sampler and transform. Module GLBs share
 * their texture files (4309 references to 552 files), and GLTFLoader makes a new texture, so a new GPU upload, per GLB:
 * the city demo's module buildings ran an 8 GB GPU out of memory.
 */
function shareModuleTextures(gltf: GLTF, url: string, shared: Map<string, THREE.Texture>): void {
  const { json, associations } = gltf.parser
  const base = new URL(url, 'file:///')
  gltf.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const slots = mat as unknown as Record<string, unknown>
      for (const key in slots) {
        const tex = slots[key] as THREE.Texture | null
        if (!tex?.isTexture) continue
        const index = associations.get(tex)?.textures
        const def = index === undefined ? undefined : json.textures?.[index]
        const uri = json.images?.[def?.source ?? def?.extensions?.EXT_texture_webp?.source]?.uri
        if (typeof uri !== 'string') continue
        const { offset: o, repeat: r } = tex
        const id = `${new URL(uri, base).href}|${def.sampler}|${tex.colorSpace}|${tex.channel}|${o.x},${o.y},${r.x},${r.y},${tex.rotation}`
        const kept = shared.get(id)
        if (!kept) shared.set(id, tex)
        else if (kept !== tex) {
          slots[key] = kept
          tex.dispose()
        }
      }
    }
  })
}

/** Fetch and parse `scripts/blender/assets/glb/manifest.json` (served at `/assets/glb/manifest.json`). */
export async function loadGdAssetManifest(url = '/assets/glb/manifest.json'): Promise<GdAssetManifest> {
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Failed to fetch GD building manifest at ${url}: HTTP ${res.status}`)
  }
  return (await res.json()) as GdAssetManifest
}

/** List all building-type slugs in a manifest, grouped in manifest order. */
export function listGdBuildingTypes(manifest: GdAssetManifest): string[] {
  return Object.keys(manifest.buildingTypes)
}

function extractModulePartsFromScene(
  root: THREE.Object3D,
  anisotropy?: number | GdAnisotropyRendererLike
): { parts: GdModuleMeshPart[]; materials: THREE.Material[] } {
  root.updateMatrixWorld(true)
  const rootInv = root.matrixWorld.clone().invert()
  const parts: GdModuleMeshPart[] = []
  const mats: THREE.Material[] = []
  const seenMats = new Set<THREE.Material>()

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry) return
    const localMatrix = rootInv.clone().multiply(mesh.matrixWorld)
    const matList = Array.isArray(mesh.material) ? mesh.material : [mesh.material]

    if (matList.length === 1) {
      const mat = matList[0]
      if (!seenMats.has(mat)) {
        seenMats.add(mat)
        mats.push(mat)
        applyGdTextureFilteringToMaterial(mat, anisotropy)
      }
      parts.push({ geometry: mesh.geometry, material: mat, localMatrix })
    } else if (mesh.geometry.groups.length > 0) {
      // Multi-material geometry: split into per-material BufferGeometries for clean InstancedMesh rendering
      const groups = mesh.geometry.groups
      for (let gi = 0; gi < groups.length; gi++) {
        const grp = groups[gi]
        const mat = matList[grp.materialIndex ?? 0] ?? matList[0]
        if (!mat) continue
        if (!seenMats.has(mat)) {
          seenMats.add(mat)
          mats.push(mat)
          applyGdTextureFilteringToMaterial(mat, anisotropy)
        }
        const subGeo = sliceGeometryGroup(mesh.geometry, grp.start, grp.count)
        if (subGeo) {
          parts.push({ geometry: subGeo, material: mat, localMatrix })
        }
      }
    } else {
      const mat = matList[0]
      if (mat) {
        if (!seenMats.has(mat)) {
          seenMats.add(mat)
          mats.push(mat)
          applyGdTextureFilteringToMaterial(mat, anisotropy)
        }
        parts.push({ geometry: mesh.geometry, material: mat, localMatrix })
      }
    }
  })

  return { parts, materials: mats }
}

function sliceGeometryGroup(geo: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry | null {
  if (count <= 0) return null
  const out = new THREE.BufferGeometry()
  const idx = geo.index
  if (idx) {
    const subIdx = idx.array.slice(start, start + count)
    out.setIndex(new THREE.BufferAttribute(subIdx, 1))
    for (const [name, attr] of Object.entries(geo.attributes)) {
      out.setAttribute(name, attr)
    }
  } else {
    for (const [name, attr] of Object.entries(geo.attributes)) {
      const itemSize = attr.itemSize
      const sliced = (attr.array as Float32Array).slice(start * itemSize, (start + count) * itemSize)
      out.setAttribute(name, new THREE.BufferAttribute(sliced, itemSize, attr.normalized))
    }
  }
  out.computeBoundingBox()
  out.computeBoundingSphere()
  return out
}

// ---- Blender-parity cornice & landmark unit-cell geometry inspection -----------------------------------------

/** Iterate every vertex of `mod` transformed back into Blender unit-cell coordinates `(ux, uy, uz)`. */
function forEachModuleUnitVertex(mod: GdLoadedModule, cb: (ux: number, uy: number, uz: number) => void): void {
  const invW = 1.0 / Math.max(mod.exportCellWidth, 1e-4)
  const invH = 1.0 / Math.max(mod.exportFloorHeight, 1e-4)
  const offY = mod.cellOffsetY
  const v = new THREE.Vector3()

  for (let pi = 0; pi < mod.parts.length; pi++) {
    const part = mod.parts[pi]
    const pos = part.geometry.getAttribute('position')
    if (!pos) continue
    const mtx = part.localMatrix
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mtx)
      // glTF (+X, +Y up, +Z front) -> Blender (+X, -Y front, +Z up) in unit cell
      const ux = v.x * invW
      const uy = -v.z * invW
      const uz = (v.y + offY) * invH
      cb(ux, uy, uz)
    }
  }
}

/**
 * Inspect loaded `cornice`, `feature`, and `entrance` modules to infer eave/rake overhangs and heel lift,
 * matching `_cornice_profile()` in `scripts/blender/gd_building.py` verbatim.
 */
export function inferGdCorniceProfile(
  modules: Readonly<Partial<Record<GdModuleSlot, GdLoadedModule | null>>>,
  cellWidth: number,
  floorHeight: number,
  sizeZ: number,
  roofPitch: number,
  roofThickness: number
): GdCorniceProfile {
  const cornice = modules.cornice
  if (!cornice || cornice.parts.length === 0) {
    return { eaveOverhang: 0.42, rakeOverhang: 0.3, eaveLift: 0.0 }
  }

  let parapetZ = -Infinity
  let hasParapetVert = false
  let outCells = -Infinity
  let hasOutVert = false

  forEachModuleUnitVertex(cornice, (_ux, uy, uz) => {
    if (uy < -0.42) {
      hasParapetVert = true
      if (uz > parapetZ) parapetZ = uz
    }
    if (uz > 0.94) {
      hasOutVert = true
      const oc = -0.5 - uy
      if (oc > outCells) outCells = oc
    }
  })

  if ((hasParapetVert ? parapetZ : 1.0) > 1.03) {
    return { eaveOverhang: 0.0, rakeOverhang: 0.0, eaveLift: 0.0 }
  }

  const outM = Math.max(0.0, (hasOutVert ? outCells : 0.0) * cellWidth)
  let eaveOut = Math.max(0.42, outM + 0.08)
  const rakeOut = 0.3
  const slopeM = (roofPitch * floorHeight) / Math.max(cellWidth, 1e-4)
  let eaveLift = Math.min(0.22, Math.max(0.0, outM * slopeM - roofThickness + 0.02))

  // Clear upper-floor projecting features right below the eave (e.g., barn hayloft hoist beam).
  if (sizeZ >= 2 && modules.feature && modules.feature.parts.length > 0) {
    let featZ = 0.0
    forEachModuleUnitVertex(modules.feature, (_ux, uy, uz) => {
      if (uy < -0.62 && uz > 0.88 && uz > featZ) featZ = uz
    })
    if (featZ > 0.9) {
      eaveOut = Math.min(eaveOut, 0.38)
      const reqLift = (featZ - 1.0) * floorHeight + eaveOut * slopeM + 0.06
      eaveLift = Math.max(eaveLift, Math.min(0.36, reqLift))
    }
  }

  // Clear 1-storey entry porch gable roofs that rise to/above the wall plate right under the eave/rake.
  if (sizeZ === 1 && modules.entrance && modules.entrance.parts.length > 0) {
    let entZ = 0.0
    forEachModuleUnitVertex(modules.entrance, (_ux, uy, uz) => {
      if (uy < -0.62 && uz > 0.95 && uz > entZ) entZ = uz
    })
    if (entZ > 0.98) {
      eaveLift = Math.max(eaveLift, Math.min(0.28, (entZ - 1.0) * floorHeight + 0.14))
    }
  }

  return { eaveOverhang: eaveOut, rakeOverhang: rakeOut, eaveLift }
}

/** Extract Blender unit-cell bounding box of the `landmark` module (for pitched-roof flashing curb detection). */
export function extractGdLandmarkUnitBounds(landmark: GdLoadedModule | null | undefined): GdUnitBounds | null {
  if (!landmark || landmark.parts.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let any = false

  forEachModuleUnitVertex(landmark, (ux, uy, uz) => {
    any = true
    if (ux < minX) minX = ux
    if (uy < minY) minY = uy
    if (uz < minZ) minZ = uz
    if (ux > maxX) maxX = ux
    if (uy > maxY) maxY = uy
    if (uz > maxZ) maxZ = uz
  })

  return any ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null
}

/**
 * Load all unique module GLBs, clutter GLBs, and roof materials needed to render one building type
 * from `manifest.json`.
 */
export async function loadGdBuildingAssets(
  manifest: GdAssetManifest,
  typeSlug: string,
  options: LoadGdBuildingAssetsOptions = {}
): Promise<GdBuildingAssets> {
  const typeSpec = manifest.buildingTypes[typeSlug]
  if (!typeSpec) {
    throw new Error(
      `Unknown GD building type "${typeSlug}". Available: ${Object.keys(manifest.buildingTypes).join(', ')}`
    )
  }

  const baseUrl = options.baseUrl ?? '/assets/glb/'
  const loader = options.loader ?? new GLTFLoader()
  const cache = options.cache ?? createGdAssetCache()
  const anisotropy = options.anisotropy
  const fetchFallbackRoofMaterials = options.fetchFallbackRoofMaterials ?? true

  const assetsById = new Map<string, GdManifestAsset>()
  for (let i = 0; i < manifest.assets.length; i++) {
    assetsById.set(manifest.assets[i].id, manifest.assets[i])
  }

  const loadOneModule = (assetId: string, isClutter: boolean): Promise<GdLoadedModule> => {
    const cached = cache.modules.get(assetId)
    if (cached) return cached

    const entry = assetsById.get(assetId)
    if (!entry) {
      return Promise.reject(new Error(`GD manifest missing asset "${assetId}"`))
    }
    const url = joinAssetUrl(baseUrl, entry.file)
    const promise = loader.loadAsync(url).then((gltf) => {
      cache.textures ??= new Map()
      shareModuleTextures(gltf, url, cache.textures)
      const { parts, materials } = extractModulePartsFromScene(gltf.scene, anisotropy)
      const exportCellWidth = isClutter ? 1.0 : (entry.cellSize?.[0] ?? typeSpec.cell[0])
      const exportFloorHeight = isClutter ? 1.0 : (entry.cellSize?.[1] ?? typeSpec.cell[1])
      const cellOffsetY = isClutter ? (entry.groundOffsetY ?? 0.0) : (entry.cellOffsetY ?? entry.groundOffsetY ?? 0.0)
      return {
        id: assetId,
        parts,
        cellOffsetY,
        exportCellWidth,
        exportFloorHeight,
        materials
      }
    })
    cache.modules.set(assetId, promise)
    return promise
  }

  // Deduplicate module asset IDs across the 12 slots
  const uniqueModIds = new Set<string>()
  for (let i = 0; i < GD_MODULE_SLOTS.length; i++) {
    const id = typeSpec.modules[GD_MODULE_SLOTS[i]]
    if (id) uniqueModIds.add(id)
  }

  const totalToLoad = Math.max(1, uniqueModIds.size + typeSpec.clutter.length)
  let loadedCount = 0
  let sliceStart = performance.now()
  const onAssetReady = async (id: string) => {
    loadedCount++
    options.onProgress?.(loadedCount, totalToLoad, `Loading ${id} (${loadedCount}/${totalToLoad})…`)
    if (performance.now() - sliceStart >= 12 && typeof setTimeout === 'function') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
  }

  const [loadedModsArr, loadedClutter] = await Promise.all([
    Promise.all(
      Array.from(uniqueModIds).map(async (id) => {
        const mod = await loadOneModule(id, false)
        await onAssetReady(id)
        return [id, mod] as const
      })
    ),
    Promise.all(
      typeSpec.clutter.map(async (cid) => {
        const mod = await loadOneModule(cid, true)
        await onAssetReady(cid)
        return mod
      })
    )
  ])

  const loadedById = new Map<string, GdLoadedModule>(loadedModsArr)
  const modules = {} as Record<GdModuleSlot, GdLoadedModule | null>
  const materialsByName = new Map<string, THREE.Material>()

  for (let i = 0; i < GD_MODULE_SLOTS.length; i++) {
    const slot = GD_MODULE_SLOTS[i]
    const id = typeSpec.modules[slot]
    const mod = id ? (loadedById.get(id) ?? null) : null
    modules[slot] = mod
    if (mod) {
      for (let mi = 0; mi < mod.materials.length; mi++) {
        const m = mod.materials[mi]
        if (m.name && !materialsByName.has(m.name)) {
          materialsByName.set(m.name, m)
        }
      }
    }
  }

  // If roofMaterial or gableMaterial isn't present in the module GLBs (4 pitched types in manifest),
  // extract only the missing PBR material(s) from the representative building GLB once (cached).
  const needsRoofMat = typeSpec.roofMaterial !== null && !materialsByName.has(typeSpec.roofMaterial)
  const needsGableMat = typeSpec.gableMaterial !== null && !materialsByName.has(typeSpec.gableMaterial)
  if (fetchFallbackRoofMaterials && (needsRoofMat || needsGableMat) && typeSpec.buildingAsset) {
    const bldgEntry = assetsById.get(typeSpec.buildingAsset)
    if (bldgEntry) {
      let extraPromise = cache.extraMaterials.get(typeSpec.buildingAsset)
      if (!extraPromise) {
        const url = joinAssetUrl(baseUrl, bldgEntry.file)
        extraPromise = loader.loadAsync(url).then((gltf) => {
          const found = new Map<string, THREE.Material>()
          gltf.scene.traverse((obj) => {
            const mesh = obj as THREE.Mesh
            if (!mesh.isMesh) return
            const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
            for (let i = 0; i < list.length; i++) {
              const m = list[i]
              if (m?.name && !found.has(m.name)) {
                applyGdTextureFilteringToMaterial(m, anisotropy, true)
                found.set(m.name, m)
              }
            }
            // Dispose temporary building geometries immediately — we only keep the PBR materials
            mesh.geometry?.dispose()
          })
          return found
        })
        cache.extraMaterials.set(typeSpec.buildingAsset, extraPromise)
      }
      try {
        const extra = await extraPromise
        for (const [name, mat] of extra.entries()) {
          if (!materialsByName.has(name)) materialsByName.set(name, mat)
        }
      } catch {
        // Fall back to procedural PBR materials below if building GLB is unavailable
      }
    }
  }

  // Resolve roof, ridge, gable, trim, and gutter materials matching gd_building.py lines 1015-1017 & 1074-1078
  const ownedFallbackMaterials: THREE.Material[] = []
  const makeFallback = (color: number, roughness: number): THREE.MeshStandardMaterial => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05 })
    ownedFallbackMaterials.push(m)
    return m
  }

  const corniceEntry = typeSpec.modules.cornice ? assetsById.get(typeSpec.modules.cornice) : undefined
  const corniceMatNames = corniceEntry?.materials ?? []
  const corniceMats = modules.cornice?.materials ?? []

  const resolveByName = (name: string | null | undefined): THREE.Material | undefined =>
    name ? materialsByName.get(name) : undefined

  const gableMat = resolveByName(typeSpec.gableMaterial) ?? modules.wall?.materials[0] ?? makeFallback(0xb8a898, 0.85)
  const roofMat = resolveByName(typeSpec.roofMaterial) ?? modules.roof?.materials[0] ?? makeFallback(0x4a4d52, 0.82)
  const trimMat = resolveByName(corniceMatNames[0]) ?? corniceMats[0] ?? gableMat
  const gutterMat = resolveByName(corniceMatNames[1]) ?? corniceMats[1] ?? trimMat

  // Ensure repeat wrapping + anisotropy on all materials used by procedural slope-UV roof geometry
  for (const m of [roofMat, gableMat, trimMat, gutterMat]) {
    applyGdTextureFilteringToMaterial(m, anisotropy, true)
  }

  const landmarkUnitBounds = extractGdLandmarkUnitBounds(modules.landmark)

  return {
    slug: typeSlug,
    typeSpec,
    modules,
    clutter: loadedClutter,
    roofMaterials: {
      roof: roofMat,
      ridge: roofMat,
      gable: gableMat,
      trim: trimMat,
      gutter: gutterMat
    },
    landmarkUnitBounds,
    dispose: () => {
      for (let i = 0; i < ownedFallbackMaterials.length; i++) {
        ownedFallbackMaterials[i].dispose()
      }
    }
  }
}

/**
 * Derive default {@link GdBuildingOptions} for a manifest building type and seed (matching Blender's
 * `make_building`), optionally inferring cornice overhangs / eave lift from loaded `assets`, then
 * applying any explicit `overrides`.
 */
export function resolveGdBuildingTypeOptions(
  typeSpec: GdBuildingTypeSpec,
  overrides: GdBuildingInput = {},
  assets?: Pick<GdBuildingAssets, 'slug' | 'modules'>
): GdBuildingOptions {
  const seed = overrides.seed !== undefined ? Math.round(overrides.seed) : typeSpec.representativeSeed
  const slug =
    assets?.slug ??
    typeSpec.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  const wingRange = GD_BUILDING_WING_RANGES[slug] ?? ([0, 0] as const)
  const form = selectGdBuildingForm(seed, typeSpec.footprints, typeSpec.roofs, wingRange)

  const cellWidth = overrides.cellWidth ?? typeSpec.cell[0]
  const floorHeight = overrides.floorHeight ?? typeSpec.cell[1]
  const sizeX = overrides.sizeX ?? typeSpec.representativeSize[0]
  const sizeY = overrides.sizeY ?? typeSpec.representativeSize[1]
  const sizeZ = overrides.sizeZ ?? typeSpec.representativeSize[2]
  const roofPitch = overrides.roofPitch ?? typeSpec.roofPitch
  const roofThickness = overrides.roofThickness ?? 0.2

  const cornice = assets
    ? inferGdCorniceProfile(assets.modules, cellWidth, floorHeight, sizeZ, roofPitch, roofThickness)
    : undefined

  return resolveGdBuildingOptions({
    seed,
    sizeX,
    sizeY,
    sizeZ,
    cellWidth,
    floorHeight,
    roofHeight: typeSpec.roofHeight,
    setback: typeSpec.setback,
    heightNoise: typeSpec.heightNoise,
    footprint: form.footprint,
    wingDrop: form.wingDrop,
    roofStyle: form.roofStyle,
    roofPitch,
    roofMaxRise: typeSpec.roofMaxRise,
    roofThickness,
    clutterDensity: typeSpec.clutterDensity,
    clutterCount: typeSpec.clutter.length,
    ...(cornice ?? {}),
    ...overrides
  })
}

// ---- Plain three.js InstancedMesh building class -------------------------------------------------------------

/** Rendering options for {@link GdBuilding}. */
export interface GdBuildingRenderOptions {
  /** Cast shadows from module instances and generated roofs (default `true`). */
  castShadow?: boolean
  /** Receive shadows on module instances and generated roofs (default `true`). */
  receiveShadow?: boolean
}

/** Diagnostic stats exposed by {@link GdBuilding.stats}. */
export interface GdBuildingStats {
  solidCells: number
  moduleInstances: number
  clutterInstances: number
  instancedMeshCount: number
  roofMeshCount: number
  roofTriangles: number
  totalTriangles: number
  bounds: THREE.Box3
}

/**
 * Plain three.js gradient-descent building: solves the occupancy grid, builds pitched roof geometry
 * (hip / gable / mansard cap), and draws every placed module and rooftop clutter item using one
 * `THREE.InstancedMesh` per unique `(module, mesh, material)`.
 */
export class GdBuilding {
  /** Root `THREE.Group` containing all `InstancedMesh`es and generated roof `Mesh`es. */
  readonly object = new THREE.Group()

  private _assets: GdBuildingAssets
  private _options: GdBuildingOptions
  private _layout!: GdBuildingLayout
  private _renderOptions: Required<GdBuildingRenderOptions>
  private _instancedMeshes: THREE.InstancedMesh[] = []
  private _roofMeshes: THREE.Mesh[] = []
  private _roofGeoms: GdRoofGeometries | null = null
  private _stats: GdBuildingStats = {
    solidCells: 0,
    moduleInstances: 0,
    clutterInstances: 0,
    instancedMeshCount: 0,
    roofMeshCount: 0,
    roofTriangles: 0,
    totalTriangles: 0,
    bounds: new THREE.Box3()
  }

  constructor(assets: GdBuildingAssets, input: GdBuildingInput = {}, renderOptions: GdBuildingRenderOptions = {}) {
    this._assets = assets
    this._renderOptions = {
      castShadow: renderOptions.castShadow ?? true,
      receiveShadow: renderOptions.receiveShadow ?? true
    }
    this.object.name = `GdBuilding(${assets.typeSpec.name})`
    this._options = resolveGdBuildingTypeOptions(assets.typeSpec, input, assets)
    this.rebuild()
  }

  /** Convenience factory: fetch `manifest.json`, load module GLBs for `type`, and construct a `GdBuilding`. */
  static async create(config: {
    type: string
    manifestUrl?: string
    baseUrl?: string
    options?: GdBuildingInput
    renderOptions?: GdBuildingRenderOptions
    cache?: GdAssetCache
    anisotropy?: number | GdAnisotropyRendererLike
  }): Promise<{ building: GdBuilding; assets: GdBuildingAssets; manifest: GdAssetManifest }> {
    const manifestUrl = config.manifestUrl ?? '/assets/glb/manifest.json'
    const baseUrl = config.baseUrl ?? manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1)
    const manifest = await loadGdAssetManifest(manifestUrl)
    const assets = await loadGdBuildingAssets(manifest, config.type, {
      baseUrl,
      cache: config.cache,
      anisotropy: config.anisotropy
    })
    const building = new GdBuilding(assets, config.options, config.renderOptions)
    return { building, assets, manifest }
  }

  /** Current resolved options. */
  get options(): GdBuildingOptions {
    return this._options
  }

  /** Current solved layout (occupancy field, solid cells, module & clutter placements, eave segments). */
  get layout(): GdBuildingLayout {
    return this._layout
  }

  /** Current loaded building assets. */
  get assets(): GdBuildingAssets {
    return this._assets
  }

  /** Rendering and geometry statistics. */
  get stats(): GdBuildingStats {
    return this._stats
  }

  /** Merge partial option changes and rebuild the building in place. */
  set(partial: GdBuildingInput): void {
    this._options = resolveGdBuildingOptions({ ...this._options, ...partial })
    this.rebuild()
  }

  /** Reset options to the current building type's defaults plus `input` (re-deriving seeded form & cornice profile). */
  reset(input: GdBuildingInput = {}): void {
    this._options = resolveGdBuildingTypeOptions(this._assets.typeSpec, input, this._assets)
    this.rebuild()
  }

  /** Swap to another building type's loaded assets and rebuild. */
  setAssets(assets: GdBuildingAssets, input: GdBuildingInput = {}): void {
    this._assets = assets
    this.object.name = `GdBuilding(${assets.typeSpec.name})`
    this._options = resolveGdBuildingTypeOptions(assets.typeSpec, input, assets)
    this.rebuild()
  }

  private clearSceneObjects(): void {
    for (let i = 0; i < this._instancedMeshes.length; i++) {
      const im = this._instancedMeshes[i]
      this.object.remove(im)
      im.dispose()
    }
    this._instancedMeshes = []

    for (let i = 0; i < this._roofMeshes.length; i++) {
      this.object.remove(this._roofMeshes[i])
    }
    this._roofMeshes = []

    if (this._roofGeoms) {
      disposeGdRoofGeometries(this._roofGeoms)
      this._roofGeoms = null
    }
  }

  private rebuild(): void {
    this.clearSceneObjects()

    const layout = solveGdBuilding(this._options)
    this._layout = layout

    const { cellWidth: W, floorHeight: H } = layout.options
    const { castShadow, receiveShadow } = this._renderOptions

    // Group placements by unique loaded module instance (multiple slots may alias the same GLB)
    interface BatchEntry {
      mod: GdLoadedModule
      isClutter: boolean
      transforms: { px: number; py: number; pz: number; rotY: number }[]
    }
    const batches = new Map<string, BatchEntry>()

    const addToBatch = (
      mod: GdLoadedModule,
      isClutter: boolean,
      px: number,
      py: number,
      pz: number,
      rotY: number
    ): void => {
      if (mod.parts.length === 0) return
      let batch = batches.get(mod.id)
      if (!batch) {
        batch = { mod, isClutter, transforms: [] }
        batches.set(mod.id, batch)
      }
      batch.transforms.push({ px, py, pz, rotY })
    }

    let moduleInstances = 0
    for (let i = 0; i < layout.modules.length; i++) {
      const m = layout.modules[i]
      const mod = this._assets.modules[m.slot]
      if (!mod) continue
      moduleInstances++
      addToBatch(mod, false, m.position[0], m.position[1], m.position[2], m.rotationY)
    }

    let clutterInstances = 0
    for (let i = 0; i < layout.clutter.length; i++) {
      const c = layout.clutter[i]
      const mod = this._assets.clutter[c.variantIndex]
      if (!mod) continue
      clutterInstances++
      addToBatch(mod, true, c.position[0], c.position[1], c.position[2], c.rotationY)
    }

    // Build one InstancedMesh per unique (module, mesh part / material)
    const tmpPos = new THREE.Vector3()
    const tmpQuat = new THREE.Quaternion()
    const tmpScale = new THREE.Vector3()
    const tmpUp = new THREE.Vector3(0, 1, 0)
    const instMtx = new THREE.Matrix4()
    const finalMtx = new THREE.Matrix4()

    let totalTriangles = 0
    for (const batch of batches.values()) {
      const { mod, isClutter, transforms } = batch
      const count = transforms.length
      if (count === 0) continue

      const sx = isClutter ? 1.0 : W / Math.max(mod.exportCellWidth, 1e-4)
      const sy = isClutter ? 1.0 : H / Math.max(mod.exportFloorHeight, 1e-4)
      const sz = sx
      const yOffset = mod.cellOffsetY * sy
      tmpScale.set(sx, sy, sz)

      for (let pi = 0; pi < mod.parts.length; pi++) {
        const part = mod.parts[pi]
        const im = new THREE.InstancedMesh(part.geometry, part.material, count)
        im.name = `${mod.id}#${pi}`
        im.castShadow = castShadow
        im.receiveShadow = receiveShadow

        for (let ti = 0; ti < count; ti++) {
          const tr = transforms[ti]
          tmpPos.set(tr.px, tr.py + yOffset, tr.pz)
          tmpQuat.setFromAxisAngle(tmpUp, tr.rotY)
          instMtx.compose(tmpPos, tmpQuat, tmpScale)
          finalMtx.multiplyMatrices(instMtx, part.localMatrix)
          im.setMatrixAt(ti, finalMtx)
        }
        im.instanceMatrix.needsUpdate = true
        im.computeBoundingBox()
        im.computeBoundingSphere()

        const partTris = part.geometry.index
          ? part.geometry.index.count / 3
          : (part.geometry.getAttribute('position')?.count ?? 0) / 3
        totalTriangles += partTris * count

        this.object.add(im)
        this._instancedMeshes.push(im)
      }
    }

    // Build generated pitched roof meshes (gable, hip, mansard cap)
    const roofGeoms = buildGdRoofGeometries(layout, {
      landmarkUnitBounds: this._assets.landmarkUnitBounds
    })
    this._roofGeoms = roofGeoms

    const roofEntries: readonly [keyof GdRoofGeometries, THREE.BufferGeometry | null, THREE.Material][] = [
      ['roof', roofGeoms.roof, this._assets.roofMaterials.roof],
      ['ridge', roofGeoms.ridge, this._assets.roofMaterials.ridge],
      ['gable', roofGeoms.gable, this._assets.roofMaterials.gable],
      ['trim', roofGeoms.trim, this._assets.roofMaterials.trim],
      ['gutter', roofGeoms.gutter, this._assets.roofMaterials.gutter]
    ]

    let roofTriangles = 0
    for (let i = 0; i < roofEntries.length; i++) {
      const [partName, geo, mat] = roofEntries[i]
      if (!geo) continue
      const mesh = new THREE.Mesh(geo, mat)
      mesh.name = `gd-roof-${partName}`
      mesh.castShadow = castShadow
      mesh.receiveShadow = receiveShadow
      this.object.add(mesh)
      this._roofMeshes.push(mesh)
      const tris = (geo.getAttribute('position')?.count ?? 0) / 3
      roofTriangles += tris
      totalTriangles += tris
    }

    this.object.updateMatrixWorld(true)
    const bounds = new THREE.Box3().setFromObject(this.object)

    this._stats = {
      solidCells: layout.solidCount,
      moduleInstances,
      clutterInstances,
      instancedMeshCount: this._instancedMeshes.length,
      roofMeshCount: this._roofMeshes.length,
      roofTriangles: Math.round(roofTriangles),
      totalTriangles: Math.round(totalTriangles),
      bounds
    }
  }

  /** Dispose owned roof geometries and `InstancedMesh` buffers (shared module assets stay reusable). */
  dispose(): void {
    this.clearSceneObjects()
  }
}
