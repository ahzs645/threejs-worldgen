import {
  CoverLattice,
  canopyLight,
  createFarmlandSample,
  createSample,
  farmlandAt,
  sharedWorld,
  World
} from 'threejs-biomes'
import { SettlementLandUse } from 'threejs-city'
import type { DensityFn, ScatterRules } from 'threejs-scatter'
import { createCanopyDensity, createFloraDensity, stillWater } from '../../shared/cover-density.ts'
import { globeDrop } from '../../shared/globe-world.ts'

// The scatter sandbox's vegetation density and terrain as threejs-scatter rules, so its tiles build on the world
// worker pool (example/shared/world-worker.ts serves them) and on the main thread to the same instances. No three.js
// here: workers import this file.

/**
 * Low flora and rocks (cleared close to the camera only, and left in power-line corridors); trees, tall shrubs and
 * saplings are cleared wider.
 */
export const SMALL_FLORA_RE =
  /^(?:fern|shrub|sagebrush|rabbitbrush|creosote|yucca|savannahGrass|bunchgrass|rock|boulder|forestHerb|tropicalHerb|bilberry|fungi|deadfall|stump|bramble|berryBush|gorse|maquis|bracken|fireweed|flowers|tallGrassTuft|sedge|cottonGrass|cushionPlant|succulent|agave|lilyPad)(?:#|$)/
const ROCK_RE = /^(?:rock|boulder)(?:#|$)/
/** Ferns crowd marsh with the waterside plants (sedge, willow, alder: `BiomeDef.riparian`). */
const MARSH_RE = /^fern(?:#|$)/

/**
 * Open-ground flora placed by the biomes' scatter tables alone (no fallbacks): flowers, heath and dry-country plants,
 * cushion plants and bog cotton.
 */
export const OPEN_FLORA = ['flowers', 'gorse', 'maquis', 'succulent', 'agave', 'cushionPlant', 'cottonGrass', 'sedge']

function distToSegmentXZ(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax
  const abz = bz - az
  const len2 = abx * abx + abz * abz
  if (len2 < 1e-6) return Math.hypot(px - ax, pz - az)
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / len2))
  return Math.hypot(px - (ax + t * abx), pz - (az + t * abz))
}

/** Where tall trees (and, closer in, everything) are kept away from: around the camera and along its first sightline. */
export interface SightClearance {
  camX: number
  camZ: number
  corridorEndX: number
  corridorEndZ: number
  tallRadius: number
  smallRadius: number
  corridorRadius: number
}

/**
 * Per-species density: trees follow the cover field (`cover`, which marsh thins), split by the biome mix; the biomes'
 * understory, edge and clearing plants by the light under that cover (young `saplings` for their saplings), their
 * open-ground flora (`OPEN_FLORA`) by that light too, their waterside plants along creeks and in marsh, lily pads on
 * still water (`createFloraDensity`); shrubs, ferns and rocks by biome weights with moisture/aridity/elevation
 * fallbacks, steppe plants also by that light; ferns crowd marsh, where dry-country plants, understory and rocks thin
 * out; dry wash beds keep only their rocks; nothing else on water, in the sight clearance or in the world's land-use
 * clearings (corridors, farmland).
 */
export function createVegDensity(
  world: World,
  sightClearance: SightClearance,
  hasCamOverride: boolean,
  cover: (x: number, z: number) => number,
  trees: readonly string[],
  saplings: readonly string[]
): (name: string, x: number, z: number) => number {
  const bestSpecies: Record<string, number> = {}
  for (const b of world.options.biomes) {
    for (const entry of b.scatter) {
      bestSpecies[entry.species] = Math.max(bestSpecies[entry.species] ?? 0, entry.probability)
    }
  }
  // Orchard parcels grow their biome's orchard tree (apples), at the parcel's exact edges.
  const farm = createFarmlandSample()
  let orchardX = Number.NaN
  let orchardZ = Number.NaN
  let inOrchard = false
  const orchard = (x: number, z: number) => {
    if (x !== orchardX || z !== orchardZ) {
      orchardX = x
      orchardZ = z
      inOrchard = farmlandAt(world, x, z, farm).kind === 'orchard'
    }
    return inOrchard
  }
  const canopy = createCanopyDensity(world, trees, cover, world.landUse ? orchard : undefined)
  const flora = createFloraDensity(
    world,
    saplings,
    OPEN_FLORA,
    cover,
    (x, z) => world.options.seaLevel - globeDrop(x, z)
  )
  // Corridor strips and farmland at their exact edges (the 16 m cover lattice blurs them).
  const landUse = world.landUse instanceof SettlementLandUse ? world.landUse : null

  const vegSample = createSample(8)
  const checkSample = createSample(8)
  let lastVegX = NaN
  let lastVegZ = NaN
  const sampleVegPoint = (x: number, z: number) => {
    if (x !== lastVegX || z !== lastVegZ) {
      lastVegX = x
      lastVegZ = z
      world.sample(x, z, vegSample)
    }
    return vegSample
  }
  const isWaterSafe = (
    x: number,
    z: number,
    bufferM: number,
    minAboveSea: number,
    minAboveWater: number,
    allowWash: boolean
  ): boolean => {
    sampleVegPoint(x, z)
    const localSea = world.options.seaLevel - globeDrop(x, z)
    if (vegSample.elevation < localSea + minAboveSea) return false
    if (!Number.isNaN(vegSample.waterLevel) && vegSample.elevation <= vegSample.waterLevel + minAboveWater) return false
    if (vegSample.river > 0.22 || vegSample.creek > 0.5) return false // creek channels stay bare
    if (vegSample.wash > 0.5 && !allowWash) return false // and dry wash beds, but for their rocks
    if (vegSample.temperature < world.options.ground.snowTemperature) return false
    if (vegSample.elevation > localSea + 4.5 && Number.isNaN(vegSample.waterLevel) && vegSample.river < 0.02) {
      return true
    }
    if (bufferM > 0) {
      for (const [ox, oz] of [
        [bufferM, 0],
        [-bufferM, 0],
        [0, bufferM],
        [0, -bufferM]
      ]) {
        world.sample(x + ox, z + oz, checkSample)
        const nSea = world.options.seaLevel - globeDrop(x + ox, z + oz)
        if (checkSample.elevation < nSea + minAboveSea * 0.8) return false
        if (!Number.isNaN(checkSample.waterLevel) && checkSample.elevation <= checkSample.waterLevel + minAboveWater)
          return false
        if (checkSample.river > 0.25) return false
      }
    }
    return true
  }

  // Small flora's density from the biome mix, with moisture and aridity fallbacks (reads `vegSample`).
  const small = (name: string, x: number, z: number): number => {
    let biomeW = 0
    for (let k = 0; k < vegSample.count; k++) {
      const entry = world.options.biomes[vegSample.biomes[k]]?.scatter.find((item) => item.species === name)
      if (entry) biomeW += vegSample.weights[k] * entry.probability
    }
    const baseBiome = biomeW > 0 ? Math.min(1, biomeW / (bestSpecies[name] || 1)) : 0
    const moist = Math.min(1, Math.max(0, (vegSample.moisture - 0.15) / 0.65))
    const arid = 1 - moist

    // Open-ground steppe plants thin out under the canopy, as the grass does, leaving the floor to the shade layer.
    if (name === 'sagebrush' || name === 'rabbitbrush' || name === 'bunchgrass' || name === 'savannahGrass') {
      return Math.max(baseBiome, 0.26 + 0.44 * arid) * canopyLight(cover(x, z))
    }
    if (name === 'creosote' || name === 'yucca') {
      return (
        Math.max(baseBiome, 0.12 + 0.34 * arid * smoothstep(vegSample.temperature, 11, 22)) * canopyLight(cover(x, z))
      )
    }
    if (name === 'fern' || name === 'shrub') {
      return Math.max(baseBiome, 0.24 + 0.36 * moist)
    }
    return Math.max(baseBiome, 0.35)
  }

  return (name: string, x: number, z: number): number => {
    const isSmall = SMALL_FLORA_RE.test(name)
    const distCam = Math.hypot(x - sightClearance.camX, z - sightClearance.camZ)
    if (distCam < sightClearance.smallRadius) return 0
    if (!isSmall && distCam < sightClearance.tallRadius) return 0
    const distCorridor = distToSegmentXZ(
      x,
      z,
      sightClearance.camX,
      sightClearance.camZ,
      sightClearance.corridorEndX,
      sightClearance.corridorEndZ
    )
    if (!isSmall && distCorridor < sightClearance.corridorRadius) return 0
    if (hasCamOverride && isSmall && distCorridor < 2.1) return 0
    if (landUse?.clears(x, z, !isSmall)) return 0
    if (flora.floats.has(name)) return flora.density(name, x, z, sampleVegPoint(x, z))

    if (!isWaterSafe(x, z, isSmall ? 1.0 : 2.2, isSmall ? 0.65 : 1.0, isSmall ? 0.5 : 0.7, ROCK_RE.test(name))) return 0

    // `isWaterSafe` already filled `vegSample` for `(x, z)`
    if (flora.species.has(name)) {
      if (vegSample.wash > 0.5) return 0
      const rows = canopy.trees.has(name) ? canopy.density(name, x, z, vegSample) : 0 // orchard apples
      return flora.density(name, x, z, vegSample) + rows
    }
    if (!isSmall) return canopy.density(name, x, z, vegSample)
    if (vegSample.wash > 0.5) return 0.7 // cobbles and boulders in a dry wash bed
    const base = small(name, x, z)
    return MARSH_RE.test(name) ? Math.min(1, base + vegSample.marsh) : base * (1 - vegSample.marsh)
  }
}

const smoothstep = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Key the rules read the world under: the `World` on the main thread, a `SharedWorld` in workers. */
export const VEG_WORLD = 'scatter.world'
/** Optional key of a cover reader `(x, z) => cover` on the main thread (workers sample their own lattice). */
export const VEG_COVER = 'scatter.cover'

/** Params of the `veg` density rule; `createVegetationLayers` adds each layer's `species` and `share`. */
export interface VegParams {
  sight: SightClearance
  camOverride: boolean
  /** The species drawn as trees (by the cover field). */
  trees: string[]
  /** The canopy species whose young trees (`saplingOf`) draw the biomes' saplings. */
  saplings: string[]
  species: string
  share: number
}

function worldOf(shared: ReadonlyMap<string, unknown>): World {
  const w = shared.get(VEG_WORLD)
  return w instanceof World ? w : sharedWorld(shared, VEG_WORLD)
}

// Per world: a cover lattice where no reader is shared, and the density of each clearance / species set.
const covers = new WeakMap<World, CoverLattice>()
const densities = new WeakMap<World, Map<string, ReturnType<typeof createVegDensity>>>()

/** Rules of the sandbox scatter: `veg` density per species, `world` terrain height (water height under lily pads). */
export const VEG_RULES: ScatterRules = {
  density: {
    veg: ({ sight, camOverride, trees, saplings, species, share }: VegParams, shared): DensityFn => {
      const world = worldOf(shared)
      let byKey = densities.get(world)
      if (!byKey) densities.set(world, (byKey = new Map()))
      const key = JSON.stringify([sight, camOverride, trees, saplings])
      let veg = byKey.get(key)
      if (!veg) {
        let cover = shared.get(VEG_COVER) as ((x: number, z: number) => number) | undefined
        if (!cover) {
          let lattice = covers.get(world)
          if (!lattice) covers.set(world, (lattice = new CoverLattice({ world })))
          cover = (x, z) => lattice!.sample(x, z)
        }
        veg = createVegDensity(world, sight, camOverride, cover, trees, saplings)
        byKey.set(key, veg)
      }
      const density = veg
      return (x, z) => share * density(species, x, z)
    }
  },
  // Ground height, or the surface of still water, where only floating plants grow (lily pads).
  height: {
    world: (_params, shared) => {
      const world = worldOf(shared)
      const s = createSample(8)
      return (x, z) => {
        world.sample(x, z, s)
        return stillWater(s, world.options.seaLevel - globeDrop(x, z)) > 0 ? s.waterLevel : s.elevation
      }
    }
  }
}
