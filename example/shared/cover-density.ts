import {
  CoverLattice,
  canopyLight,
  createCreekSample,
  riparianStrip,
  understoryDensity,
  type BiomeDef,
  type RiparianZone,
  type ScatterEntry,
  type UnderstoryNiche,
  type World,
  type WorldSample,
  type WorldWorkers
} from 'threejs-biomes'

/** Cover tiles are kept this far beyond the scatter's reach around the camera (they are 1 km wide). */
const COVER_MARGIN = 400

/**
 * The world's cover field around the camera: 16 m lattice tiles built on `pool` (the page's `worldWorkers()`; in place
 * without one), read bilinearly (computed on this thread, to the same values, only where a tile has not arrived yet).
 */
export function createCoverReader(world: World, pool?: WorldWorkers) {
  const lattice = new CoverLattice({ world, pool })
  let lastX = NaN
  let lastZ = NaN
  let last = Promise.resolve()
  return {
    at: (x: number, z: number): number => lattice.sample(x, z),
    /** Keeps the tiles within `reach` (+ a margin) of (x, z) built; cheap every frame. Resolves once they are. */
    follow(x: number, z: number, reach: number): Promise<void> {
      if (Math.hypot(x - lastX, z - lastZ) < 64) return last
      lastX = x
      lastZ = z
      last = lattice.request(x, z, reach + COVER_MARGIN)
      return last
    },
    dispose: () => lattice.dispose()
  }
}
export type CoverReader = ReturnType<typeof createCoverReader>

/** Biome trees a page may not build, drawn as the first of these it does. */
const STAND_IN: Record<string, readonly string[]> = {
  maple: ['beech', 'oak'],
  beech: ['oak'],
  fir: ['spruce'],
  pine: ['spruce'],
  redwood: ['spruce'],
  olive: ['scrubOak'],
  cypress: ['juniper']
}

/** `name`, or the stand-in drawing it, if the page builds either (`trees`). */
const builtAs = (name: string | undefined, trees: ReadonlySet<string>): string | undefined =>
  name && (trees.has(name) ? name : STAND_IN[name]?.find((t) => trees.has(t)))

/** Per biome: each of the page's `trees` share of that biome's trees (its scatter-table probabilities, as ratios). */
function canopyMix(world: World, trees: ReadonlySet<string>): Map<string, number>[] {
  return world.options.biomes.map((b) => {
    const mix = new Map<string, number>()
    let total = 0
    for (const e of b.scatter) {
      const name = builtAs(e.species, trees)
      if (!name) continue
      mix.set(name, (mix.get(name) ?? 0) + e.probability)
      total += e.probability
    }
    for (const [k, v] of mix) mix.set(k, v / total)
    return mix
  })
}

/**
 * Tree density from the cover field: `cover(x, z)` split between the page's `trees` in the proportions of the biomes
 * at a point, so a scatter group whose species have `density` 1 places as many trees as the cover asks for. Biomes
 * whose trees the page does not build (palms, acacias, …) leave their share to the others at that point. Where
 * `orchard(x, z)` is true (a farmland orchard parcel), a biome with an orchard tree (`BiomeDef.orchard`, or its stand-in)
 * that the page builds grows only that (apple rows). `trees` (returned) holds the trees some biome grows; give the rest
 * (shrubs, understory, rocks) their own rules.
 */
export function createCanopyDensity(
  world: World,
  trees: Iterable<string>,
  cover: (x: number, z: number) => number,
  orchard?: (x: number, z: number) => boolean
) {
  const built = new Set(trees)
  const mixes = canopyMix(world, built)
  const orchards = world.options.biomes.map((b) => (orchard ? builtAs(b.orchard, built) : undefined))
  return {
    trees: new Set([
      ...mixes.flatMap((m) => [...m.keys()]),
      ...orchards.filter((t) => t !== undefined)
    ]) as ReadonlySet<string>,
    /** `name`'s density at (x, z), where `sample` is the world's sample there. */
    density(name: string, x: number, z: number, sample: WorldSample): number {
      let share = 0
      let wooded = 0
      let inOrchard: boolean | undefined
      for (let k = 0; k < sample.count; k++) {
        const w = sample.weights[k]
        const rows = orchards[sample.biomes[k]]
        if (rows && (inOrchard ??= orchard!(x, z))) {
          wooded += w
          if (name === rows) share += w
          continue
        }
        const mix = mixes[sample.biomes[k]]
        if (!mix?.size) continue
        wooded += w
        share += w * (mix.get(name) ?? 0)
      }
      return share > 0 ? (cover(x, z) * share) / wooded : 0
    }
  }
}

/** Each species of `entries`: its closest spacing and strongest clumping. */
function closest(entries: readonly ScatterEntry[]): Map<string, { spacing: number; cluster: number }> {
  const out = new Map<string, { spacing: number; cluster: number }>()
  for (const e of entries) {
    const o = out.get(e.species)
    out.set(e.species, {
      spacing: Math.min(o?.spacing ?? e.spacing, e.spacing),
      cluster: Math.max(o?.cluster ?? 0, e.cluster)
    })
  }
  return out
}

/** Each understory species of `biomes` (`BiomeDef.understory`, `'sapling'` included): its closest spacing and clumping. */
export function understorySpecies(biomes: readonly BiomeDef[]): Map<string, { spacing: number; cluster: number }> {
  return closest(biomes.flatMap((b) => b.understory ?? []))
}

/** Each waterside species of `biomes` (`BiomeDef.riparian`): its closest spacing and clumping. */
export function riparianSpecies(biomes: readonly BiomeDef[]): Map<string, { spacing: number; cluster: number }> {
  return closest(biomes.flatMap((b) => b.riparian ?? []))
}

/** `names`' entries in the biomes' scatter tables: each one's closest spacing and clumping. */
export function scatterSpecies(
  biomes: readonly BiomeDef[],
  names: readonly string[]
): Map<string, { spacing: number; cluster: number }> {
  return closest(biomes.flatMap((b) => b.scatter.filter((e) => names.includes(e.species))))
}

/**
 * Per biome, each listed species' probability at the closest spacing of all biomes' entries (a biome that spaces it
 * wider gets `(closest / spacing)²` of it per point).
 */
function perPoint<E extends ScatterEntry>(biomes: readonly BiomeDef[], list: (b: BiomeDef) => readonly E[]) {
  const near = closest(biomes.flatMap(list))
  return biomes.map((b) => {
    const table = new Map<string, E & { p: number }>()
    for (const e of list(b))
      table.set(e.species, { ...e, p: e.probability * (near.get(e.species)!.spacing / e.spacing) ** 2 })
    return table
  })
}

/** Depth of still water (ponds, lakes, wetland pools: not the sea below `sea`, rivers or creeks) at a sample, or 0. */
export function stillWater(s: WorldSample, sea: number): number {
  const depth = s.waterLevel - s.elevation
  return depth > 0 && s.river < 0.02 && s.creek < 0.5 && s.waterLevel > sea + 0.25 ? depth : 0
}

/** Floating plants keep to still water this shallow, metres. */
const FLOAT_DEPTH = 2

/** Name of the layer that draws the biomes' `'sapling'` understory as young `tree`s. */
export const saplingOf = (tree: string): string => `sapling:${tree}`

/**
 * Understory density from canopy light (common 138): each `BiomeDef.understory` species at biome weight × entry
 * probability × `understoryDensity(cover, niche)`, for a layer placed at the species' closest table spacing
 * ({@link understorySpecies}; a biome that spaces it wider gets fewer per point). `'sapling'` entries are drawn as
 * young trees of the page's `saplings` ({@link saplingOf}), split between them like the canopy, stand-ins included.
 * `species` (returned) holds every layer name that grows somewhere.
 */
export function createUnderstoryDensity(
  world: World,
  saplings: Iterable<string>,
  cover: (x: number, z: number) => number
) {
  const mixes = canopyMix(world, new Set(saplings))
  const tables = perPoint(world.options.biomes, (b) => b.understory ?? []).map((entries, i) => {
    const table = new Map<string, { p: number; niche: UnderstoryNiche }>()
    for (const { species, p, niche } of entries.values()) {
      if (species !== 'sapling') table.set(species, { p, niche })
      else for (const [tree, share] of mixes[i]) table.set(saplingOf(tree), { p: p * share, niche })
    }
    return table
  })
  return {
    species: new Set(tables.flatMap((t) => [...t.keys()])) as ReadonlySet<string>,
    /** `name`'s density at (x, z), where `sample` is the world's sample there. */
    density(name: string, x: number, z: number, sample: WorldSample): number {
      let d = 0
      let c = Number.NaN
      for (let k = 0; k < sample.count; k++) {
        const e = tables[sample.biomes[k]]?.get(name)
        if (!e) continue
        if (Number.isNaN(c)) c = cover(x, z)
        d += sample.weights[k] * e.p * understoryDensity(c, e.niche)
      }
      return d
    }
  }
}

/**
 * Waterside plants (common 126): each `BiomeDef.riparian` species at biome weight × entry probability (at its closest
 * table spacing) × the water of its zone. `bank`: the larger of the nearest creek's riparian strip (`riparianStrip`,
 * a third of it along dry washes, as for cover) and the marsh. `water`: still water up to 2 m deep ({@link stillWater};
 * `sea(x, z)` is the sea surface there). A species grows in one zone in every biome. `species` (returned) holds every
 * species that grows somewhere, `floats` those of the `water` zone.
 */
export function createRiparianDensity(
  world: World,
  sea: (x: number, z: number) => number = () => world.options.seaLevel
) {
  const tables = perPoint(world.options.biomes, (b) => b.riparian ?? [])
  const zones = new Map<string, RiparianZone>(tables.flatMap((t) => [...t.values()].map((e) => [e.species, e.zone])))
  const creek = createCreekSample()
  let lastX = Number.NaN
  let lastZ = Number.NaN
  let strip = 0
  return {
    species: new Set(zones.keys()) as ReadonlySet<string>,
    floats: new Set([...zones].filter(([, z]) => z === 'water').map(([n]) => n)) as ReadonlySet<string>,
    /** `name`'s density at (x, z), where `sample` is the world's sample there. */
    density(name: string, x: number, z: number, sample: WorldSample): number {
      let d = 0
      let water = Number.NaN
      for (let k = 0; k < sample.count; k++) {
        const e = tables[sample.biomes[k]]?.get(name)
        if (!e) continue
        if (Number.isNaN(water)) {
          if (e.zone === 'water') {
            const depth = stillWater(sample, sea(x, z))
            water = depth > 0 && depth < FLOAT_DEPTH ? 1 : 0
          } else {
            if (x !== lastX || z !== lastZ) {
              lastX = x
              lastZ = z
              world.creekAt(x, z, creek)
              strip = riparianStrip(creek) * (0.35 + 0.65 * creek.running)
            }
            water = Math.max(strip, sample.marsh)
          }
        }
        d += sample.weights[k] * e.p * water
      }
      return d
    }
  }
}

/**
 * Open-ground flora from the biomes' scatter tables (`names`: flowers, gorse, agave, cushion plants, …): biome weight
 * × entry probability (at its closest table spacing) × the light under the canopy (`canopyLight`), so it gives way to
 * the forest floor under trees.
 */
export function createOpenDensity(world: World, names: readonly string[], cover: (x: number, z: number) => number) {
  const tables = perPoint(world.options.biomes, (b) => b.scatter.filter((e) => names.includes(e.species)))
  return {
    species: new Set(tables.flatMap((t) => [...t.keys()])) as ReadonlySet<string>,
    /** `name`'s density at (x, z), where `sample` is the world's sample there. */
    density(name: string, x: number, z: number, sample: WorldSample): number {
      let d = 0
      for (let k = 0; k < sample.count; k++) d += sample.weights[k] * (tables[sample.biomes[k]]?.get(name)?.p ?? 0)
      return d > 0 ? d * canopyLight(cover(x, z)) : 0
    }
  }
}

/**
 * Every flora layer of a page by the biome tables (common 126): the understory and forest floor by canopy light
 * ({@link createUnderstoryDensity}, young `saplings` for the saplings), open-ground flora (`open`, from the scatter
 * tables) by the light under the canopy ({@link createOpenDensity}), both thinned by marsh, and waterside plants
 * ({@link createRiparianDensity}), which crowd it. A species in several tables gets the sum. `species` (returned)
 * holds every layer name that grows somewhere, `floats` those on still water.
 */
export function createFloraDensity(
  world: World,
  saplings: Iterable<string>,
  open: readonly string[],
  cover: (x: number, z: number) => number,
  sea?: (x: number, z: number) => number
) {
  const understory = createUnderstoryDensity(world, saplings, cover)
  const ground = createOpenDensity(world, open, cover)
  const riparian = createRiparianDensity(world, sea)
  return {
    species: new Set([...understory.species, ...ground.species, ...riparian.species]) as ReadonlySet<string>,
    floats: riparian.floats,
    /** `name`'s density at (x, z), where `sample` is the world's sample there. */
    density(name: string, x: number, z: number, sample: WorldSample): number {
      let dry = 0
      if (understory.species.has(name)) dry += understory.density(name, x, z, sample)
      if (ground.species.has(name)) dry += ground.density(name, x, z, sample)
      const wet = riparian.species.has(name) ? riparian.density(name, x, z, sample) : 0
      return dry * (1 - sample.marsh) + wet
    }
  }
}
