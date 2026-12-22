import {
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  REVISION,
  type Material,
  type Renderer
} from 'three/webgpu'
import {
  bakeImpostor,
  hash,
  hashString,
  impostorFromAtlas,
  type Impostor,
  type ImpostorOptions,
  type PlacementRules,
  type RuleSpec,
  type ScatterLayer
} from 'threejs-scatter'
import { float } from 'three/tsl'
import {
  applyImpostorWeather,
  createBarkMaterial,
  createFruitMaterial,
  createLeafMaterial,
  createRockMaterial,
  impostorFoliageMask,
  type WeatherInputs
} from './materials.ts'
import { generateRock, rocks, type RockParams } from './rock.ts'
import { DEFAULT_TREE_PARAMS, species as speciesPresets, type TreeParams } from './species.ts'
import { generateTreeLevels, type TreeGeometry, youngTree } from './tree.ts'
import { geometryData, geometryFromData, type CachedVariant, type VegetationCache } from './vegetation-cache.ts'

/**
 * One kind of plant (or rock) in a vegetation set. Any placement rule left out gets a sensible default for the kind
 * (rocks tilt onto the slope and sink in, trees stand upright and avoid cliffs).
 */
export interface VegetationSpecies extends Partial<Omit<PlacementRules, 'name' | 'density'>> {
  /** A `species` preset (`'oak'`, `'spruce'`, …), a `rocks` preset (`'boulder'`, …), or any name when `params` is given. */
  name: string
  /** Overrides on top of the preset: tree params, or rock params for rock presets. */
  params?: Partial<TreeParams> | Partial<RockParams>
  /** Share (0..1) of the blue-noise points this species takes. */
  density: number
  /** Distinct generated variants (overrides `VegetationOptions.variants`). */
  variants?: number
}

/** Options of {@link createVegetationLayers}. Plain data except `density` and `renderer`. */
export interface VegetationOptions {
  /** What grows. */
  species: VegetationSpecies[]
  /** Generated variants per species (each a different seed; instances pick one at random). */
  variants?: number
  /** Seed for the variants' shapes. */
  seed?: number
  /**
   * Per-position density multiplier for each species, e.g. biome weights:
   * `(name, x, z) => biomes.weights(x, z).forest`. Multiplies the species' own `density`. Or a threejs-scatter
   * `RuleSpec`, so tiles can build in workers: each layer gets it with `species` (the name) and `share` (the species'
   * `density` split between its variants) added to its params, and the rule multiplies the two the same way.
   */
  density?: ((species: string, x: number, z: number) => number) | RuleSpec | null
  /**
   * An initialised WebGPURenderer: when given, far levels are baked octahedral impostors now. Without it the layers
   * start without impostors; bake them later (after the first frame) with {@link bakeVegetationImpostors}.
   */
  renderer?: Renderer | null
  /**
   * End distances of the full mesh (T0), far mesh (T1) and impostor for a 15 m tree. Each species scales them by its
   * size, so ferns switch level sooner than redwoods: the mesh levels by ×0.12…×1 (no tree draws its full mesh past the
   * first distance), the impostor by ×0.12…×3.
   */
  lodDistances?: [full: number, far: number, impostor: number]
  /** Triangle budget of a tree's far mesh (T1); see `TreeDetailOptions.maxTriangles`. Rocks drop two detail steps. */
  farTriangles?: number
  /**
   * Width (metres, for a 15 m tree; scaled like the mesh distances) of the dithered crossfade from the full mesh to
   * the far mesh, ending at the full mesh's distance. 0 switches at that distance.
   */
  crossfade?: number
  /** @deprecated Ignored: a tree's far mesh is sized by {@link VegetationOptions.farTriangles}. */
  simplifiedDetail?: number
  /** Impostor bake settings. */
  impostor?: Partial<ImpostorOptions>
  /** Whether mesh levels cast shadows (impostors never do). */
  castShadow?: boolean
  /** Weather inputs for every generated material (see `WeatherInputs`); defaults follow the global `treeUniforms`. */
  weather?: WeatherInputs
  /**
   * Where grown variants (both mesh levels and the impostor's atlases) are kept between runs: a variant found there is
   * not grown or baked again. Keyed by everything that shapes it (the species' params, seed, far mesh budget, impostor
   * options, three's revision and {@link VEGETATION_CACHE_VERSION}) plus `cacheVersion`: give your build's version
   * there, so a changed generator never reads an old tree.
   */
  cache?: VegetationCache | null
  /** Your build's version, part of every `cache` key. */
  cacheVersion?: string
  /** Optional progress callback invoked between species/variant builds and material texture generation. */
  onProgress?: (done: number, total: number, detail: string) => void
}

/** Bumped whenever growing, meshing or baking changes what a given set of params makes. */
export const VEGETATION_CACHE_VERSION = 2

const DEFAULT_IMPOSTOR_SIZE = 1024
const DEFAULT_FAR_TRIANGLES = 3000
const DEFAULT_LOD_DISTANCES: [number, number, number] = [40, 120, 420]

/**
 * The LOD constant `k` of a species `size` metres tall (a tree's height, a rock's size): its levels end at
 * `lodDistances` × `k` (×0.12…×3, 15 m = ×1), the mesh levels at most ×1. Distances only, so every system can pick a
 * species' level from its camera distance alone.
 */
export function vegetationLodScale(size: number): number {
  return Math.min(3, Math.max(0.12, size / 15))
}

/**
 * Builds scatter layers for a set of species: a few generated variants each, with a full mesh, a simplified mesh and
 * (with a renderer) a baked impostor, plus placement rules. Variants of a species share one blue-noise point set, so
 * they never overlap; give several species the same `group` to make them share one too (a mixed canopy).
 *
 * Pass the result as `layers` to a `Scatter`; free it with `disposeLayers` from threejs-scatter.
 *
 * @example
 * ```ts
 * const layers = await createVegetationLayers({
 *   species: [{ name: 'oak', density: 0.5, group: 'canopy' }, { name: 'beech', density: 0.4, group: 'canopy' }, { name: 'fern', density: 0.6 }],
 *   renderer,
 * })
 * Scatter.create({ camera, scene, terrain, layers })
 * ```
 */
export async function createVegetationLayers(options: VegetationOptions): Promise<ScatterLayer[]> {
  const seed = options.seed ?? 1
  const [nearD, midD, farD] = options.lodDistances ?? DEFAULT_LOD_DISTANCES
  const farTriangles = options.farTriangles ?? DEFAULT_FAR_TRIANGLES
  const impostorOptions = { size: DEFAULT_IMPOSTOR_SIZE, ...options.impostor }
  const cache = options.cache ?? null
  const layers: ScatterLayer[] = []
  let totalVariants = 0
  for (const sp of options.species) {
    totalVariants += Math.max(1, Math.round(sp.variants ?? options.variants ?? 3))
  }
  const total = Math.max(1, totalVariants)
  let completed = 0
  let sliceStart = performance.now()
  const yieldIfNeeded = async (detail: string, count = completed): Promise<void> => {
    options.onProgress?.(Math.min(count, total), total, detail)
    if (performance.now() - sliceStart >= 12 && typeof setTimeout === 'function') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
  }

  for (const sp of options.species) {
    const isRock = sp.name in rocks && !(sp.name in speciesPresets)
    const preset = isRock ? undefined : (speciesPresets as Record<string, TreeParams | undefined>)[sp.name]
    if (!isRock && !preset && !sp.params)
      throw new Error(`createVegetationLayers: unknown species "${sp.name}" (give \`params\` for a custom one)`)
    const variants = Math.max(1, Math.round(sp.variants ?? options.variants ?? 3))
    // At its `age`: a sapling's levels of detail, shadows and spacing are a sapling's, not the mature tree's.
    const tree: TreeParams = youngTree({ ...DEFAULT_TREE_PARAMS, ...preset, ...(sp.params as Partial<TreeParams>) })
    const rock: RockParams = { ...rocks[sp.name as keyof typeof rocks], ...(sp.params as Partial<RockParams>) }
    const size = isRock ? rock.size : tree.height
    const k = vegetationLodScale(size)
    const kMesh = Math.min(1, k)
    const mo = { weather: options.weather }
    await yieldIfNeeded(`Generating ${sp.name} materials…`)
    const materialsFor = (o: typeof mo & { calm?: boolean; cutout?: boolean }): Material | Material[] =>
      isRock
        ? createRockMaterial(o)
        : [createBarkMaterial(tree, o), createLeafMaterial(tree, o), createFruitMaterial(tree, o)]
    const material = materialsFor(mo)
    const toBake: BakeInput[] = []
    const share = sp.density / variants
    const userDensity = options.density
    const density = !userDensity
      ? share
      : typeof userDensity === 'function'
        ? (x: number, z: number) => share * userDensity(sp.name, x, z)
        : { rule: userDensity.rule, params: { ...(userDensity.params as object), species: sp.name, share } }

    for (let v = 0; v < variants; v++) {
      await yieldIfNeeded(`Growing ${sp.name} (${v + 1}/${variants})…`)
      const vSeed = hash(seed, hashString(sp.name), v)
      const key = cache
        ? JSON.stringify([
            VEGETATION_CACHE_VERSION,
            options.cacheVersion ?? '',
            REVISION,
            isRock ? rock : tree,
            vSeed,
            farTriangles,
            impostorOptions
          ])
        : null
      const kept: CachedVariant | null = key ? ((await cache!.get(key).catch(() => null)) ?? null) : null
      let full: BufferGeometry
      let simple: BufferGeometry
      if (kept) {
        full = geometryFromData(kept.full)
        simple = geometryFromData(kept.simple)
      } else if (isRock) {
        full = generateRock(rock, vSeed)
        simple = generateRock({ ...rock, detail: Math.max(1, rock.detail - 2) }, vSeed)
      } else {
        const [a, b] = generateTreeLevels(tree, vSeed, [1, { maxTriangles: farTriangles }])
        full = mergeTreeGeometry(a)
        simple = mergeTreeGeometry(b)
      }
      // The meshes alone: with a renderer they are kept with their impostor, once it is baked below.
      if (key && !kept && !options.renderer) await keepVariant(cache!, key, full, simple, null)
      const layerCastShadow = (options.castShadow ?? true) && (isRock ? size >= 2.0 : size >= 3.5)
      layers.push({
        name: `${sp.name}#${v}`,
        group: sp.group ?? sp.name,
        spacing: sp.spacing ?? (isRock ? rock.spacing : tree.spacing),
        density,
        minSlope: sp.minSlope ?? 0,
        maxSlope: sp.maxSlope ?? (isRock ? Infinity : 1),
        minHeight: sp.minHeight ?? -Infinity,
        maxHeight: sp.maxHeight ?? Infinity,
        cluster: sp.cluster ?? null,
        scale: sp.scale ?? (isRock ? [0.5, 1.6] : tree.scaleRange),
        align: sp.align ?? (isRock ? 1 : 0),
        randomYaw: sp.randomYaw ?? true,
        tilt: sp.tilt ?? (isRock ? 0 : tree.leanVariation),
        sink: sp.sink ?? (isRock ? size * 0.1 : 0.05),
        colorVariation: sp.colorVariation ?? 0.12,
        lods: [
          {
            distance: nearD * kMesh,
            geometry: full,
            material,
            castShadow: layerCastShadow,
            fade: isRock ? 0 : (options.crossfade ?? 8) * kMesh
          },
          // The far mesh casts too (trees 07): the full mesh ends at ~40 m, well inside a sun's shadow range.
          { distance: farD * k, geometry: simple, material, castShadow: layerCastShadow }
        ],
        impostor: null,
        castShadow: layerCastShadow,
        receiveShadow: true
      })
      completed++
      toBake.push({ layer: layers[layers.length - 1], full, simple, key, kept: kept?.impostor ?? null })
      await yieldIfNeeded(`Growing ${sp.name} (${completed}/${total})…`, completed)
    }
    // Bakes this species' impostors; the layers are only changed by the caller, all at once (see bakeVegetationImpostors).
    const bake = async (renderer: Renderer): Promise<BakedLevel[]> => {
      // Baked from clear-weather copies; the live weather is applied on top (applyImpostorWeather), as on the meshes,
      // so it is not baked in twice or frozen at bake time.
      // Bake targets have no MSAA, so the leaves cut out (common 137).
      const clear = {
        calm: true,
        cutout: true,
        weather: { wetness: float(0), snow: float(0), burn: float(0), damage: float(0) }
      }
      // Only when a variant has no kept atlas: an impostor read back from the cache needs no bake.
      const bakeMaterials = toBake.every((b) => b.kept) ? [] : materialsFor(clear)
      const mats = Array.isArray(bakeMaterials) ? bakeMaterials : [bakeMaterials]
      const foliage = new Set(mats.slice(1))
      const apply: BakedLevel[] = []
      try {
        for (const { layer, full, simple, key, kept } of toBake) {
          let baked: Impostor
          if (kept) baked = impostorFromAtlas(kept.atlas, kept.options)
          else {
            const group = new Group().add(new Mesh(full, mats.length > 1 ? mats : mats[0]))
            baked = await bakeImpostor(renderer, group, { ...impostorOptions, keepAtlas: !!key }, (m) =>
              impostorFoliageMask(foliage.has(m))
            )
            if (key && baked.atlas)
              await keepVariant(cache!, key, full, simple, { atlas: baked.atlas, options: baked.options })
          }
          applyImpostorWeather(baked.material, baked.surface, { ...mo, rock: isRock, params: tree })
          apply.push({
            apply: () => {
              // New lods array: a Scatter holds a shallow copy of the layer and must not see half a change.
              layer.lods = [layer.lods[0], { ...layer.lods[1], distance: midD * kMesh }]
              layer.impostor = {
                distance: farD * k,
                geometry: baked.geometry,
                material: baked.material,
                castShadow: false
              }
            },
            dispose: () => {
              baked.geometry.dispose()
              baked.material.dispose() // also frees the atlas render targets
            }
          })
        }
      } finally {
        for (const m of mats) m.dispose() // only ever cloned by the bake (never rendered themselves)
      }
      return apply
    }
    if (options.renderer) for (const b of await bake(options.renderer)) b.apply()
    else for (const { layer } of toBake) pendingBakes.set(layer, bake)
  }
  return layers
}

/** A variant waiting for its impostor: its layer and meshes, and its cache key and kept atlas, if any. */
interface BakeInput {
  layer: ScatterLayer
  full: BufferGeometry
  simple: BufferGeometry
  key: string | null
  kept: CachedVariant['impostor']
}

/** Puts a variant in the cache; a store that fails (quota, private browsing) only costs the next run its time. */
async function keepVariant(
  cache: VegetationCache,
  key: string,
  full: BufferGeometry,
  simple: BufferGeometry,
  impostor: CachedVariant['impostor']
): Promise<void> {
  await cache.put(key, { full: geometryData(full), simple: geometryData(simple), impostor }).catch(() => undefined)
}

interface BakedLevel {
  apply(): void
  dispose(): void
}
const pendingBakes = new WeakMap<ScatterLayer, (renderer: Renderer) => Promise<BakedLevel[]>>()

/**
 * Bakes the far impostor level of layers made by {@link createVegetationLayers} without a `renderer`, so the bake can
 * wait until after the first frame. The layers are updated in place, all at once when every bake is done; pass them
 * to the scatter again (`scatter.set({ layers })`) to use the impostors. Returns whether anything was baked.
 * `cancelled` is checked between species: once it returns true (the layers were disposed), the bake stops, frees what
 * it made and leaves the layers alone.
 */
export async function bakeVegetationImpostors(
  layers: readonly ScatterLayer[],
  renderer: Renderer,
  cancelled: () => boolean = () => false
): Promise<boolean> {
  const bakes = new Set(layers.map((l) => pendingBakes.get(l)).filter((f) => !!f))
  for (const l of layers) pendingBakes.delete(l)
  const done: BakedLevel[] = []
  for (const bake of bakes) {
    if (cancelled()) break
    done.push(...(await bake(renderer)))
  }
  if (cancelled()) {
    for (const b of done) b.dispose()
    return false
  }
  for (const b of done) b.apply()
  return done.length > 0
}

/**
 * Merges a tree's parts into one geometry with groups by material index (0 = bark, 1 = leaves, 2 = fruit), ready for a
 * `[bark, leaves, fruit]` material array and a single instanced draw per level of detail. Disposes the parts.
 */
export function mergeTreeGeometry(tree: TreeGeometry): BufferGeometry {
  const parts = (
    [
      [tree.trunk, 0],
      [tree.leaves, 1],
      [tree.fruit, 2]
    ] as const
  ).filter((p): p is readonly [BufferGeometry, 0 | 1 | 2] => !!p[0])
  const out = new BufferGeometry()
  for (const name of ['position', 'normal', 'uv', 'color', 'cardRandom']) {
    const size = tree.trunk.getAttribute(name).itemSize
    const arrays = parts.map(([g]) => g.getAttribute(name).array as Float32Array)
    const merged = new Float32Array(arrays.reduce((n, a) => n + a.length, 0))
    let o = 0
    for (const a of arrays) {
      merged.set(a, o)
      o += a.length
    }
    out.setAttribute(name, new Float32BufferAttribute(merged, size))
  }
  const vertexCount = out.getAttribute('position').count
  const indices =
    vertexCount <= 65536
      ? new Uint16Array(parts.reduce((n, [g]) => n + g.index!.count, 0))
      : new Uint32Array(parts.reduce((n, [g]) => n + g.index!.count, 0))
  let start = 0
  let offset = 0
  for (const [g, materialIndex] of parts) {
    const index = g.index!.array
    if (index.length) out.addGroup(start, index.length, materialIndex) // empty parts (a twig-less simplified shrub) are skipped
    for (let k = 0; k < index.length; k++) indices[start + k] = index[k] + offset
    start += index.length
    offset += g.getAttribute('position').count
  }
  out.setIndex(new BufferAttribute(indices, 1))
  out.boundingBox = tree.bounds.clone()
  out.computeBoundingSphere()
  for (const [g] of parts) g.dispose()
  return out
}
