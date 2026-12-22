import { BoxGeometry, Cache, Group, type Material, Mesh, MeshStandardNodeMaterial, type Object3D } from 'three/webgpu'
import type { AssetDef, PlacementRule } from 'threejs-biomes'
import { createBoundedGltfLoader, getMaterialDedupeKey, type GLTFLoaderLike } from 'threejs-wave-function-collapse'
import { loadGdCatalogBuildingTemplate } from './gd-catalog-buildings.ts'

/** High-level semantic category of an exported Blender asset. */
export type BlenderAssetCategory = 'building' | 'prop' | 'vehicle' | 'fauna' | 'structure' | 'crop'

/** Sub-group matching the generator module in `scripts/blender/`. */
export type BlenderAssetGroup =
  | 'city'
  | 'suburban'
  | 'rural'
  | 'clutter'
  | 'rv'
  | 'suburban-prop'
  | 'livestock'
  | 'farm'
  | 'crop'

/** Metadata entry describing one GLB asset exported by `scripts/blender/export_assets.py`. */
export interface BlenderCatalogEntry {
  readonly id: string
  readonly name: string
  readonly category: BlenderAssetCategory
  readonly group: BlenderAssetGroup
  readonly mesh: string
  /** World-space Y-up extents `[width, height, depth]` in metres. */
  readonly size: readonly [number, number, number]
  /** Ground footprint `[width, depth]` in metres. */
  readonly footprint: readonly [number, number]
  readonly floors?: number
  readonly tags: readonly string[]
  readonly triangles?: number
}

/** Root JSON schema written to `scripts/blender/assets/catalog/catalog.json`. */
export interface BlenderCatalogManifest {
  readonly name: string
  readonly version: number
  readonly assets: readonly BlenderCatalogEntry[]
}

/** Placement transform for one Blender catalog asset instance in city-local coordinates. */
export interface BlenderAssetPlacement {
  readonly id: string
  readonly position: readonly [number, number, number]
  readonly rotationY: number
  readonly scale: readonly [number, number, number]
  readonly buildingId?: number
}

/** Options for resolving and loading exported Blender catalog GLBs. */
export interface LoadBlenderCatalogOptions {
  /** Override URL for `catalog.json` (defaults to auto-detected `/assets/catalog/catalog.json`). */
  readonly catalogUrl?: string
  /** Base directory URL override for relative `.glb` paths. */
  readonly baseUrl?: string
  /** Custom glTF loader override. */
  readonly loader?: GLTFLoaderLike
  /** Whether to synthesize a lightweight tinted box fallback when GLB loading is unavailable (default `true`). */
  readonly fallback?: boolean
  /**
   * Root of the Blender asset folders (`catalog/`, `glb/`, `cfg/`, `wfc/`), resolved against the page. `''` (default)
   * tries the demo layout (`../../assets/` from the page), then `assets/`, then `/assets/`.
   */
  readonly assetBase?: string
  /**
   * Where the 22 catalog buildings come from: `'modules'` (default) assembles them with the TS GD solver from the
   * building module GLBs in `glb/` (no flattened building GLB is fetched while the modules are served; falls back to
   * the catalog GLB when they are not),
   * `'glb'` loads the flattened catalog GLBs (~104 MB, kept for parity).
   */
  readonly buildings?: 'modules' | 'glb'
  /** Directory URL of the module GLB export (defaults to `glb/` next to the catalog folder). */
  readonly modulesBaseUrl?: string
}

const bldg = (
  id: string,
  name: string,
  group: 'city' | 'suburban' | 'rural',
  size: readonly [number, number, number],
  floors: number,
  tags: readonly string[]
): BlenderCatalogEntry => ({
  id,
  name,
  category: 'building',
  group,
  mesh: `meshes/${id}.glb`,
  size,
  footprint: [size[0], size[2]],
  floors,
  tags: [group, 'building', ...tags]
})

const item = (
  id: string,
  name: string,
  category: BlenderAssetCategory,
  group: BlenderAssetGroup,
  size: readonly [number, number, number],
  tags: readonly string[]
): BlenderCatalogEntry => ({
  id,
  name,
  category,
  group,
  mesh: `meshes/${id}.glb`,
  size,
  footprint: [size[0], size[2]],
  tags
})

/** Static catalog metadata for all 44 assets exported by `scripts/blender/export_assets.py`. */
export const BLENDER_ASSET_CATALOG: readonly BlenderCatalogEntry[] = [
  // City buildings (10)
  bldg('city-brownstone', 'Brownstone', 'city', [10.722, 13.86, 10.911], 4, ['housing', 'brick', 'stoop']),
  bldg('city-diner', 'Diner', 'city', [16.486, 6.441, 10.835], 1, ['food', 'commercial', 'retro']),
  bldg('city-bakery', 'Bakery', 'city', [10.518, 12.43, 10.518], 3, ['shop', 'mansard', 'awning']),
  bldg('city-fire-station', 'Fire Station', 'city', [13.517, 18.515, 17.717], 2, ['emergency', 'civic', 'garage']),
  bldg('city-library', 'Library', 'city', [18.662, 19.025, 21.139], 3, ['civic', 'culture', 'dome']),
  bldg('city-office-tower', 'Office Tower', 'city', [16.64, 38.1, 17.542], 11, ['tower', 'commerce', 'office']),
  bldg('city-apartments', 'Apartments', 'city', [18.129, 19.15, 18.129], 6, ['housing', 'residential', 'balcony']),
  bldg('city-town-hall', 'Town Hall', 'city', [19.08, 18.519, 16.236], 3, ['civic', 'government', 'clock-tower']),
  bldg('city-cinema', 'Cinema', 'city', [17.51, 10.563, 19.234], 2, ['entertainment', 'art-deco', 'marquee']),
  bldg('city-school', 'School', 'city', [18.674, 13.144, 16.087], 2, ['education', 'civic', 'cupola']),
  // Suburban buildings (8)
  bldg('suburban-ranch-house', 'Ranch House', 'suburban', [17.917, 6.324, 19.377], 1, [
    'house',
    'residential',
    'garage'
  ]),
  bldg('suburban-colonial', 'Colonial', 'suburban', [17.42, 9.838, 18.82], 2, ['house', 'residential', 'shutters']),
  bldg('suburban-craftsman', 'Craftsman', 'suburban', [14.565, 7.723, 19.688], 1, ['house', 'residential', 'porch']),
  bldg('suburban-cape-cod', 'Cape Cod', 'suburban', [10.574, 10.344, 19.06], 1, ['house', 'residential', 'dormer']),
  bldg('suburban-modern-farmhouse', 'Modern Farmhouse', 'suburban', [14.917, 9.846, 19.937], 2, [
    'house',
    'residential'
  ]),
  bldg('suburban-mid-century', 'Mid-Century', 'suburban', [21.384, 4.416, 21.852], 1, [
    'house',
    'residential',
    'modern'
  ]),
  bldg('suburban-supermarket', 'Supermarket', 'suburban', [51.4, 9.36, 42.935], 1, [
    'commercial',
    'groceries',
    'store'
  ]),
  bldg('suburban-rv-park-office', 'RV Park Office', 'suburban', [10.274, 6.975, 15.3], 1, [
    'campground',
    'lodge',
    'log'
  ]),
  // Rural buildings (4)
  bldg('rural-farmhouse', 'Farmhouse', 'rural', [11.117, 11.44, 13.638], 2, ['farm', 'house', 'porch']),
  bldg('rural-barn', 'Barn', 'rural', [13.274, 18.96, 19.524], 2, ['farm', 'livestock', 'hay']),
  bldg('rural-machine-shed', 'Machine Shed', 'rural', [15.674, 8.71, 16.28], 1, ['farm', 'shed', 'metal']),
  bldg('rural-chicken-coop', 'Chicken Coop', 'rural', [6.674, 4.976, 5.73], 1, ['farm', 'coop', 'poultry']),
  // Rooftop clutter (4)
  item(
    'clutter-ac',
    'Rooftop AC Unit',
    'prop',
    'clutter',
    [1.265, 0.759, 0.83],
    ['rooftop', 'hvac', 'ac', 'condenser']
  ),
  item(
    'clutter-dish',
    'Rooftop Satellite Dish',
    'prop',
    'clutter',
    [0.856, 1.073, 0.941],
    ['rooftop', 'dish', 'antenna']
  ),
  item('clutter-skylight', 'Rooftop Skylight', 'prop', 'clutter', [1.36, 0.61, 1.36], ['rooftop', 'skylight', 'glass']),
  item('clutter-vent', 'Rooftop Exhaust Vent', 'prop', 'clutter', [0.52, 1.045, 0.52], ['rooftop', 'vent', 'exhaust']),
  // RVs (4)
  item('rv-motorhome-sand', 'RV Motorhome Sand', 'vehicle', 'rv', [3.07, 3.61, 11.395], ['rv', 'motorhome', 'camper']),
  item(
    'rv-motorhome-white',
    'RV Motorhome White',
    'vehicle',
    'rv',
    [3.07, 3.61, 11.395],
    ['rv', 'motorhome', 'camper']
  ),
  item('rv-travel-trailer', 'RV Travel Trailer', 'vehicle', 'rv', [2.825, 3.33, 8.955], ['rv', 'trailer', 'caravan']),
  item(
    'rv-aluminium-caravan',
    'RV Aluminium Caravan',
    'vehicle',
    'rv',
    [2.672, 3.05, 8.425],
    ['rv', 'caravan', 'airstream']
  ),
  // Suburban props (2)
  item('prop-picnic-table', 'Picnic Table', 'prop', 'suburban-prop', [1.84, 0.76, 1.468], ['picnic', 'table', 'park']),
  item(
    'prop-cart-corral',
    'Shopping Cart Corral',
    'prop',
    'suburban-prop',
    [1.53, 2.408, 5.893],
    ['shopping', 'cart', 'corral', 'supermarket']
  ),
  // Livestock (6)
  item(
    'livestock-cow-holstein',
    'Cow Holstein',
    'fauna',
    'livestock',
    [0.775, 1.527, 2.518],
    ['livestock', 'cow', 'dairy']
  ),
  item('livestock-cow-brown', 'Cow Brown', 'fauna', 'livestock', [0.775, 1.575, 2.517], ['livestock', 'cow', 'cattle']),
  item('livestock-sheep', 'Sheep', 'fauna', 'livestock', [0.62, 0.906, 1.265], ['livestock', 'sheep', 'wool']),
  item('livestock-pig', 'Pig', 'fauna', 'livestock', [0.546, 0.801, 1.632], ['livestock', 'pig', 'hog']),
  item(
    'livestock-chicken-white',
    'Chicken White',
    'fauna',
    'livestock',
    [0.172, 0.344, 0.375],
    ['livestock', 'chicken', 'hen']
  ),
  item(
    'livestock-chicken-brown',
    'Chicken Brown',
    'fauna',
    'livestock',
    [0.172, 0.344, 0.375],
    ['livestock', 'chicken', 'hen']
  ),
  // Farm structures & props (4)
  item('farm-concrete-silo', 'Concrete Silo', 'structure', 'farm', [6.281, 16.18, 6.558], ['farm', 'silo', 'concrete']),
  item('farm-harvestore-silo', 'Harvestore Silo', 'structure', 'farm', [6.281, 16.18, 6.558], ['farm', 'silo', 'blue']),
  item('farm-water-trough', 'Water Trough', 'prop', 'farm', [2.513, 0.668, 0.91], ['farm', 'trough', 'water']),
  item('farm-round-bale', 'Round Hay Bale (Blender)', 'prop', 'farm', [1.63, 1.495, 1.356], ['farm', 'hay', 'bale']),
  // Crops (2)
  item('crop-corn-stalk', 'Corn Stalk', 'crop', 'crop', [1.65, 2.792, 1.648], ['crop', 'corn', 'maize', 'farm']),
  item('crop-wheat-tuft', 'Wheat Tuft', 'crop', 'crop', [0.927, 1.125, 0.887], ['crop', 'wheat', 'grain', 'farm'])
]

/** Ordered IDs of all 44 Blender-exported catalog assets. */
export const BLENDER_ASSET_IDS: readonly string[] = BLENDER_ASSET_CATALOG.map((e) => e.id)

const CATALOG_BY_ID = new Map<string, BlenderCatalogEntry>(BLENDER_ASSET_CATALOG.map((e) => [e.id, e]))
const GROUP_TINTS: Record<BlenderAssetGroup, string> = {
  city: '#9c8f80',
  suburban: '#c9bba6',
  rural: '#9f4739',
  clutter: '#7f878f',
  rv: '#dbd6ca',
  'suburban-prop': '#8d6c4d',
  livestock: '#d8d0c4',
  farm: '#4a6b8c',
  crop: '#7b993d'
}

function directoryOf(url: string): string {
  const clean = url.split('?')[0].split('#')[0]
  const slash = clean.lastIndexOf('/')
  return slash >= 0 ? clean.slice(0, slash + 1) : './'
}

/**
 * Resolves the local Vite dev-server `/@fs/` URL for `scripts/blender/assets/catalog/catalog.json`
 * when running monorepo demos directly from source; returns `null` outside Vite dev mode.
 */
export function resolveDevBlenderCatalogUrl(): string | null {
  const url = typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' ? import.meta.url : ''
  const marker = '/packages/city/'
  const idx = url.indexOf(marker)
  if (idx < 0 || !url.includes('/@fs/')) return null
  return `${url.slice(0, idx)}/scripts/blender/assets/catalog/catalog.json`
}

/**
 * Prioritized candidate URLs for one file under the Blender asset root (`rel` like `'catalog/catalog.json'`).
 * An explicit `overrideUrl` comes first. A non-empty `assetBase` is then the only other candidate. Otherwise the
 * demo layout comes first (pages sit two folders below the root, so this also works under a `/demo/` base), then
 * page-relative `assets/`, then root-absolute `/assets/` (common 103: that one 404s under a sub-path base).
 */
export function candidateBlenderAssetUrls(
  rel: string,
  assetBase = '',
  overrideUrl = '',
  devUrl: string | null = null
): string[] {
  const urls: string[] = []
  if (overrideUrl.trim()) urls.push(overrideUrl.trim())
  const href = typeof location !== 'undefined' && typeof location.href === 'string' ? location.href : null
  const resolve = (u: string, base: string | null) => {
    try {
      return new URL(u, base ?? undefined).href
    } catch {
      return null
    }
  }
  if (assetBase.trim()) {
    const base = assetBase.trim().endsWith('/') ? assetBase.trim() : `${assetBase.trim()}/`
    urls.push(resolve(rel, resolve(base, href)) ?? `${base}${rel}`)
    return [...new Set(urls)]
  }
  if (href) {
    for (const u of [`../../assets/${rel}`, `assets/${rel}`]) {
      const r = resolve(u, href)
      if (r) urls.push(r)
    }
    urls.push(`/assets/${rel}`)
  }
  if (devUrl) urls.push(devUrl)
  return [...new Set(urls)]
}

/** Builds prioritized candidate URLs for `catalog.json` (see {@link candidateBlenderAssetUrls}). */
export function candidateBlenderCatalogUrls(overrideUrl = '', assetBase = ''): string[] {
  return candidateBlenderAssetUrls('catalog/catalog.json', assetBase, overrideUrl, resolveDevBlenderCatalogUrl())
}

export interface LoadedBlenderCatalog {
  readonly manifestUrl: string
  readonly baseUrl: string
  readonly manifest: BlenderCatalogManifest
  readonly byId: ReadonlyMap<string, BlenderCatalogEntry>
}

const catalogCache = new Map<string, Promise<LoadedBlenderCatalog | null>>()
// Template promises per loader (the shared loader by default), so concurrent and repeated callers share one fetch.
const templateCaches = new WeakMap<object, Map<string, Promise<Object3D | null>>>()
const canonicalMaterials = new Map<string, Material>()
let sharedGltfLoader: GLTFLoaderLike | null = null

function getSharedLoader(override?: GLTFLoaderLike): GLTFLoaderLike {
  if (override) return override
  if (!sharedGltfLoader) sharedGltfLoader = createBoundedGltfLoader(8)
  return sharedGltfLoader
}

let cacheHolds = 0
let cacheEnabledBefore = false
/**
 * Keeps `THREE.Cache` on until every overlapping load has released it. GLTFLoader's image loads dedupe the textures
 * that GLBs share only through `THREE.Cache`; saving and restoring it per load let one finished load switch it off
 * under the others, so shared WebP textures were fetched again (common 103: ~970 requests for <=580 files).
 */
export function holdThreeCache(): () => void {
  if (cacheHolds++ === 0) {
    cacheEnabledBefore = Cache.enabled
    Cache.enabled = true
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--cacheHolds === 0) Cache.enabled = cacheEnabledBefore
  }
}

/** Fetches and caches Blender `catalog.json` in browser environments (`null` in Node / if absent). */
export function loadBlenderCatalog(overrideUrl = '', assetBase = ''): Promise<LoadedBlenderCatalog | null> {
  const canFetchBrowser = typeof window !== 'undefined' && typeof fetch === 'function'
  if (!canFetchBrowser) return Promise.resolve(null)
  const key = `${overrideUrl.trim()}|${assetBase.trim()}`
  const existing = catalogCache.get(key)
  if (existing) return existing

  const promise = (async (): Promise<LoadedBlenderCatalog | null> => {
    for (const url of candidateBlenderCatalogUrls(overrideUrl, assetBase)) {
      try {
        const res = await fetch(url)
        if (!res.ok) continue
        const manifest = (await res.json()) as BlenderCatalogManifest
        if (!manifest || !Array.isArray(manifest.assets)) continue
        const byId = new Map<string, BlenderCatalogEntry>()
        for (const a of manifest.assets) byId.set(a.id, a)
        return { manifestUrl: url, baseUrl: directoryOf(url), manifest, byId }
      } catch {
        // Try next candidate catalog URL.
      }
    }
    return null
  })()

  catalogCache.set(key, promise)
  return promise
}

function deduplicateObjectMaterials(root: Object3D): void {
  root.traverse((node) => {
    const mesh = node as Mesh
    if (!mesh.isMesh) return
    mesh.castShadow = true
    mesh.receiveShadow = true
    const dedupe = (mat: Material): Material => {
      const key = getMaterialDedupeKey(mat)
      if (!key) return mat
      const canonical = canonicalMaterials.get(key)
      if (!canonical) {
        canonicalMaterials.set(key, mat)
        return mat
      }
      if (canonical !== mat) mat.dispose()
      return canonical
    }
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(dedupe)
    } else if (mesh.material) {
      mesh.material = dedupe(mesh.material)
    }
  })
}

function createFallbackMesh(entry: BlenderCatalogEntry): Object3D {
  const [w, h, d] = entry.size
  const geo = new BoxGeometry(w, h, d)
  geo.translate(0, h * 0.5, 0)
  const mat = new MeshStandardNodeMaterial({ color: GROUP_TINTS[entry.group], roughness: 0.78, metalness: 0.05 })
  const mesh = new Mesh(geo, mat)
  mesh.name = `BlenderFallback_${entry.id}`
  mesh.castShadow = true
  mesh.receiveShadow = true
  const g = new Group()
  g.name = entry.id
  g.add(mesh)
  return g
}

/** Clones a loaded template scene hierarchy while sharing immutable GPU geometries and materials. */
export function cloneBlenderTemplate(template: Object3D): Object3D {
  const clone = template.clone(true)
  clone.traverse((node) => {
    const mesh = node as Mesh
    if (mesh.isMesh) {
      mesh.castShadow = true
      mesh.receiveShadow = true
    }
  })
  return clone
}

/**
 * Loads (and caches) the master `Object3D` template for one Blender catalog asset ID (`null` when unavailable).
 * Cloned copies returned via {@link cloneBlenderTemplate} share immutable geometries and materials.
 */
export function loadBlenderAssetTemplate(
  id: string,
  options: LoadBlenderCatalogOptions = {}
): Promise<Object3D | null> {
  const canFetchBrowser = typeof window !== 'undefined' && typeof fetch === 'function'
  if (!canFetchBrowser && !options.loader) return Promise.resolve(null)

  const buildings = options.buildings ?? 'modules'
  const cacheKey = `${options.catalogUrl ?? ''}|${options.assetBase ?? ''}|${options.baseUrl ?? ''}|${buildings}|${id}`
  const loader = getSharedLoader(options.loader)
  let cache = templateCaches.get(loader)
  if (!cache) templateCaches.set(loader, (cache = new Map()))
  const existing = cache.get(cacheKey)
  if (existing) return existing

  const promise = (async (): Promise<Object3D | null> => {
    const release = holdThreeCache()
    try {
      const catalog = options.baseUrl
        ? null
        : await loadBlenderCatalog(options.catalogUrl ?? '', options.assetBase ?? '')
      const entry = catalog?.byId.get(id) ?? CATALOG_BY_ID.get(id)
      if (!entry) return null
      const base =
        options.baseUrl ??
        catalog?.baseUrl ??
        resolveDevBlenderCatalogUrl()?.replace(/catalog\.json$/, '') ??
        candidateBlenderAssetUrls('catalog/', options.assetBase ?? '')[0] ??
        '/assets/catalog/'
      const dir = base.endsWith('/') ? base : `${base}/`
      if (entry.category === 'building' && buildings === 'modules') {
        const href = typeof location !== 'undefined' ? location.href : undefined
        const modulesBaseUrl = options.modulesBaseUrl ?? new URL('../glb/', new URL(dir, href)).href
        const built = await loadGdCatalogBuildingTemplate(id, { baseUrl: modulesBaseUrl }).catch(() => null)
        if (built) return built
        // Module GLBs (assets/glb) aren't served everywhere; the catalog GLB is, so use it rather than a box.
      }
      const gltf = await loader.loadAsync(`${dir}${entry.mesh}`)
      deduplicateObjectMaterials(gltf.scene)
      gltf.scene.name = id
      return gltf.scene
    } catch {
      return null
    } finally {
      release()
    }
  })()

  cache.set(cacheKey, promise)
  return promise
}

/**
 * Loads one cloned Blender catalog asset `Object3D`, falling back to a properly sized box placeholder
 * unless `options.fallback === false`.
 */
export async function loadBlenderAssetObject(id: string, options: LoadBlenderCatalogOptions = {}): Promise<Object3D> {
  const entry = CATALOG_BY_ID.get(id)
  if (!entry) throw new Error(`Unknown Blender asset "${id}"`)
  const template = await loadBlenderAssetTemplate(id, options)
  if (template) return cloneBlenderTemplate(template)
  if (options.fallback === false) throw new Error(`Failed to load Blender asset GLB "${id}"`)
  return createFallbackMesh(entry)
}

/**
 * Concurrently preloads a set of Blender asset IDs and returns a map of template `Object3D`s ready for
 * {@link cloneBlenderTemplate}. Missing GLBs are omitted unless `options.fallback === true`.
 */
export async function loadBlenderAssets(
  ids: readonly string[] = BLENDER_ASSET_IDS,
  options: LoadBlenderCatalogOptions = {}
): Promise<Map<string, Object3D>> {
  const unique = [...new Set(ids)]
  const out = new Map<string, Object3D>()
  if (unique.length === 0) return out
  const yieldTick = () =>
    typeof setTimeout === 'function' ? new Promise<void>((resolve) => setTimeout(resolve, 0)) : Promise.resolve()
  let nextIdx = 0
  let lastYield = performance.now()
  const concurrency = Math.min(6, unique.length)
  const worker = async () => {
    while (nextIdx < unique.length) {
      const id = unique[nextIdx++]
      if (performance.now() - lastYield >= 12) {
        await yieldTick()
        lastYield = performance.now()
      }
      const tpl = await loadBlenderAssetTemplate(id, options)
      if (tpl) {
        out.set(id, tpl)
      } else if (options.fallback === true) {
        const entry = CATALOG_BY_ID.get(id)
        if (entry) out.set(id, createFallbackMesh(entry))
      }
      if (performance.now() - lastYield >= 12) {
        await yieldTick()
        lastYield = performance.now()
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return out
}

function placementRuleFor(entry: BlenderCatalogEntry): PlacementRule {
  switch (entry.category) {
    case 'building':
    case 'structure':
      return { surface: 'ground', slope: [0, 0.16] }
    case 'vehicle':
      return { surface: 'ground', slope: [0, 0.15] }
    case 'fauna':
    case 'crop':
      return { surface: 'ground', slope: [0, 0.25] }
    default:
      return { surface: 'ground', slope: [0, 0.24] }
  }
}

/**
 * Builds `threejs-biomes` `AssetDef` entries for all 44 Blender-generated assets so `threejs-worldgen`'s
 * `AssetRegistry` can search, inspect parameters, spawn, and place every Blender model.
 */
export function blenderAssetDefs(options: LoadBlenderCatalogOptions = {}): AssetDef[] {
  return BLENDER_ASSET_CATALOG.map((entry) => ({
    id: `blender/${entry.id}`,
    name: `${entry.name} (Blender)`,
    package: 'threejs-blender',
    category: entry.category,
    tags: ['blender', 'glb', entry.group, ...entry.tags],
    aliases: [entry.id, entry.name.toLowerCase()],
    params: {
      scale: { type: 'number', default: 1, min: 0.25, max: 3, step: 0.05 }
    },
    placement: placementRuleFor(entry),
    create: async (params) => {
      const obj = await loadBlenderAssetObject(entry.id, options)
      const s = Number(params.scale ?? 1)
      if (Number.isFinite(s) && s > 0) obj.scale.multiplyScalar(s)
      return obj
    }
  }))
}
