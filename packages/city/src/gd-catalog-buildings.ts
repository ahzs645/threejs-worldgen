/**
 * Catalog buildings (`city-*`, `suburban-*`, `rural-*`) assembled at runtime from the TS GD solver plus building
 * module GLBs, instead of loading the ~104 MB of flattened catalog GLBs (common 104 step 0). The flattened GLBs stay
 * available through `LoadBlenderCatalogOptions.buildings: 'glb'` for parity.
 */
import type { BufferGeometry, Material } from 'three/webgpu'
import { Box3, Group, InstancedMesh, Matrix4, Mesh, type Object3D } from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import {
  type GdAssetCache,
  type GdAssetManifest,
  GdBuilding,
  createGdAssetCache,
  loadGdBuildingAssets
} from './gd-building-three.ts'
import { GD_BUILDING_MANIFEST } from './gd-building-types.ts'

export { GD_BUILDING_MANIFEST }

const SLUG_BY_CATALOG_ID = new Map(
  Object.entries(GD_BUILDING_MANIFEST.buildingTypes).map(([slug, t]) => [t.buildingAsset, slug])
)

/** GD building type slug (`'brownstone'`) for a catalog building id (`'city-brownstone'`), or `null`. */
export function gdBuildingTypeForCatalogId(id: string): string | null {
  return SLUG_BY_CATALOG_ID.get(id) ?? null
}

/**
 * Flattens a {@link GdBuilding} into one static mesh per material (instances baked in), with the same frame as the
 * flattened catalog GLB, so it can stand in for that GLB as a template.
 */
export function gdBuildingTemplate(building: GdBuilding): Object3D {
  building.object.updateMatrixWorld(true)
  const byMaterial = new Map<Material, BufferGeometry[]>()
  const m = new Matrix4()
  const add = (geometry: BufferGeometry, material: Material, matrix: Matrix4) => {
    const g = geometry.clone().applyMatrix4(matrix)
    const list = byMaterial.get(material)
    if (list) list.push(g)
    else byMaterial.set(material, [g])
  }
  for (const child of building.object.children) {
    const mesh = child as Mesh
    if (!mesh.isMesh || Array.isArray(mesh.material)) continue
    if ((mesh as InstancedMesh).isInstancedMesh) {
      const im = mesh as InstancedMesh
      for (let i = 0; i < im.count; i++) {
        im.getMatrixAt(i, m)
        add(im.geometry, im.material as Material, m.premultiply(im.matrixWorld))
      }
    } else {
      add(mesh.geometry, mesh.material, mesh.matrixWorld)
    }
  }
  const root = new Group()
  root.name = building.assets.typeSpec.buildingAsset
  for (const [material, geoms] of byMaterial) {
    const merged = mergeCompatible(geoms)
    for (const g of geoms) g.dispose()
    if (!merged) continue
    const mesh = new Mesh(merged, material)
    mesh.castShadow = true
    mesh.receiveShadow = true
    root.add(mesh)
  }
  // The catalog export grounds each building (min y = 0) and centres its footprint on the origin.
  const box = new Box3().setFromObject(root)
  const shift = new Matrix4().makeTranslation(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2)
  for (const child of root.children) (child as Mesh).geometry.applyMatrix4(shift)
  return root
}

/** `mergeGeometries` after reducing every geometry to the attributes they all share (and one index mode). */
function mergeCompatible(geoms: BufferGeometry[]): BufferGeometry | null {
  const shared = Object.keys(geoms[0].attributes).filter((k) => geoms.every((g) => g.getAttribute(k)))
  const allIndexed = geoms.every((g) => g.index)
  const ready = geoms.map((g) => {
    const out = allIndexed || !g.index ? g : g.toNonIndexed()
    for (const k of Object.keys(out.attributes)) if (!shared.includes(k)) out.deleteAttribute(k)
    out.morphAttributes = {}
    return out
  })
  return mergeGeometries(ready, false)
}

/** Options for {@link loadGdCatalogBuildingTemplate}. */
export interface LoadGdCatalogBuildingOptions {
  /** Directory URL of the GLB export holding `modules/` (the Blender `assets/glb/` folder). */
  readonly baseUrl: string
  /** Shared module cache (defaults to one per `baseUrl`). */
  readonly cache?: GdAssetCache
}

const moduleCaches = new Map<string, GdAssetCache>()
const availability = new Map<string, Promise<boolean>>()

/** One HEAD request per base URL: are the module GLBs served there? Saves ~200 404s when they are not. */
function modulesAvailable(baseUrl: string): Promise<boolean> {
  let p = availability.get(baseUrl)
  if (!p) {
    const probe = `${baseUrl}${GD_BUILDING_MANIFEST.assets[0].file}`
    p = fetch(probe, { method: 'HEAD' })
      .then((r) => r.ok && !(r.headers.get('content-type') ?? '').includes('text/html'))
      .catch(() => false)
    availability.set(baseUrl, p)
  }
  return p
}

/**
 * Builds the template for one catalog building id from the TS solver at the type's representative seed and size,
 * with module GLBs from `options.baseUrl`. Resolves `null` (the caller keeps its procedural building) when the
 * id is not a catalog building or the modules are not served.
 */
export async function loadGdCatalogBuildingTemplate(
  id: string,
  options: LoadGdCatalogBuildingOptions
): Promise<Object3D | null> {
  const slug = gdBuildingTypeForCatalogId(id)
  if (!slug || typeof fetch !== 'function') return null
  const baseUrl = options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`
  if (!(await modulesAvailable(baseUrl))) return null
  let cache = options.cache ?? moduleCaches.get(baseUrl)
  if (!cache) {
    cache = createGdAssetCache()
    moduleCaches.set(baseUrl, cache)
  }
  try {
    const assets = await loadGdBuildingAssets(GD_BUILDING_MANIFEST as GdAssetManifest, slug, {
      baseUrl,
      cache,
      // The fallback would fetch the flattened building GLB for its roof material; use the module materials.
      fetchFallbackRoofMaterials: false
    })
    const building = new GdBuilding(assets)
    const template = gdBuildingTemplate(building)
    building.dispose()
    template.name = id
    return template
  } catch {
    return null
  }
}
