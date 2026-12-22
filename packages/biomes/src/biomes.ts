/**
 * The biome table: plain data (JSON-safe), so a world's biomes can be tweaked, saved, replaced or
 * extended without code. Each entry says where the biome appears, how it shapes the ground, what the
 * ground is made of, which `threejs-grass` preset grows there and what gets scattered on it.
 */

/** Ground materials the terrain blends between. */
export type GroundMaterial = 'grass' | 'dryGrass' | 'dirt' | 'sand' | 'rock' | 'snow' | 'mud'

/** Every ground material, in splat-channel order. */
export const GROUND_MATERIALS: readonly GroundMaterial[] = ['grass', 'dryGrass', 'dirt', 'sand', 'rock', 'snow', 'mud']

/**
 * How a biome earns its weight at a position.
 * - `climate`: by distance to (`temperature`, `moisture`) in climate space (a Whittaker diagram).
 * - the rest are overrides that take precedence over climate biomes where their condition holds:
 *   `ocean` (deep water), `coast` (the shore band), `mangrove` (hot, wet shores), `wetland` (low, flat,
 *   wet land), `alpine` (above the treeline), `peaks` (high mountain ridges), `glacier` (below the
 *   glacier temperature), `volcanic` (inside a volcano).
 */
export type BiomePlacement =
  | 'climate'
  | 'ocean'
  | 'coast'
  | 'mangrove'
  | 'wetland'
  | 'alpine'
  | 'peaks'
  | 'glacier'
  | 'volcanic'

/** Extra terrain shaping a biome adds, blended by its weight. */
export type TerrainShape = 'none' | 'dunes' | 'terraces' | 'hummocks' | 'flatten' | 'crevasses'

/**
 * Something scattered over a biome: a tree or plant species from `threejs-trees`, or a rock preset.
 * Placement is blue-noise with `spacing` metres between instances; `probability` thins that out.
 */
export interface ScatterEntry {
  /** Species or rock preset name (e.g. `'oak'`, `'acacia'`, `'boulder'`). */
  species: string
  /** Minimum distance between instances of this entry, metres. */
  spacing: number
  /** Chance (0..1) that each blue-noise point keeps an instance. */
  probability: number
  /** 0 = even spread, 1 = strongly clumped into patches and clearings. */
  cluster: number
}

/**
 * Where an understory plant grows under the canopy (see `understoryDensity`): `shade` plants (ferns, herbs, fungi,
 * deadfall) fill the forest floor even under closed canopy; `shrub`s grow densest at medium cover and thin out under
 * closed canopy; `edge` plants (saplings, bramble, hawthorn) need light, so they crowd the band along stand edges;
 * `clearing` plants (bracken, fireweed, tall grass) fill the open ground of a forest biome: its clearings, corridors
 * and the fringe of its stands.
 */
export type UnderstoryNiche = 'shade' | 'shrub' | 'edge' | 'clearing'

/** A forest understory or floor plant: placed like a {@link ScatterEntry}, thinned by the canopy light of its niche. */
export interface UnderstoryEntry extends ScatterEntry {
  niche: UnderstoryNiche
}

/**
 * Where a waterside plant grows: `bank` plants (willow, alder, sedge) line creeks' riparian strips (`riparianStrip`)
 * and crowd marsh; `water` plants (lily pads) float on still water (ponds, lakes, wetland pools).
 */
export type RiparianZone = 'bank' | 'water'

/** A waterside plant: placed like a {@link ScatterEntry}, by its zone's water instead of by canopy light. */
export interface RiparianEntry extends ScatterEntry {
  zone: RiparianZone
}

/** Grass a biome grows (a `threejs-grass` preset name, or `null` for none). */
export interface BiomeGrass {
  /** `threejs-grass` preset name, or `null` for bare ground. */
  preset: string | null
  /** Coverage 0..1 where the biome is at full weight. */
  coverage: number
  /** Height multiplier (1 = the preset's height). */
  height: number
}

/** One biome. All fields are plain data. */
export interface BiomeDef {
  /** Unique key, e.g. `'savanna'`. */
  id: string
  /** Display name. */
  name: string
  /** How the biome earns weight; see {@link BiomePlacement}. */
  placement: BiomePlacement
  /** Mean annual temperature (°C) at the biome's centre in climate space (used by `climate` placement). */
  temperature: number
  /** Moisture 0 (arid) … 1 (saturated) at the biome's centre in climate space (used by `climate` placement). */
  moisture: number
  /** Colour on the biome debug map (`#rrggbb`). */
  color: string
  /** Ground material mix (relative weights; normalised). */
  ground: Partial<Record<GroundMaterial, number>>
  /** Tint multiplied into this biome's ground colour (`#rrggbb`). */
  groundTint: string
  /** Extra terrain shaping. */
  shape: TerrainShape
  /** Strength of the shaping, metres. */
  shapeAmount: number
  /** Grass grown here. */
  grass: BiomeGrass
  /** Trees, plants and rocks scattered here. */
  scatter: ScatterEntry[]
  /**
   * Cover target: the share of ground (0…1) under tree crowns, averaged over a few kilometres of this biome
   * (see `coverAt`). Default 0 (no trees).
   */
  cover?: number
  /**
   * Farmland mix: the share of the best land around settlements farmed as fields (arable), pasture (rangeland, hay
   * meadows) and orchards (olive groves, vineyards, plantations). Their sum is how much of it is farmed at all (see
   * `farmlandAt`). Default none (no farmland).
   */
  farmland?: { fields: number; pasture: number; orchard: number }
  /**
   * The tree of this biome's orchards (its `farmland` orchard parcels), from `threejs-trees`: apple, olive, palm.
   * Default none: orchards grow the biome's own canopy mix.
   */
  orchard?: string
  /**
   * Forest-floor colour under canopy (`#rrggbb`): leaf litter, needle duff or moss. The terrain blends it in where
   * the cover field puts trees, near the camera (see `ChunkData.floor`). Default {@link DEFAULT_FLOOR}.
   */
  floor?: string
  /**
   * Understory and forest-floor plants growing under this biome's trees, from `threejs-trees` (`'sapling'`: young
   * trees of the biome's canopy species). Their density follows the canopy light (`understoryDensity`). Default none.
   */
  understory?: UnderstoryEntry[]
  /** Waterside plants along this biome's creeks, in its marsh and on its still water, from `threejs-trees`. Default none. */
  riparian?: RiparianEntry[]
  /**
   * Mean crown colour of the biome's canopy trees (`#rrggbb`), seen from far away: the leaf colours of its scatter
   * table's trees, weighted by their probability. Terrain shades distant forest with it. Default {@link DEFAULT_CANOPY_COLOR}.
   */
  canopy?: string
}

/** Forest floor of biomes that set no `floor`: broadleaf leaf litter. */
export const DEFAULT_FLOOR = '#5a4936'
/** Moss on wet forest floor: the floor turns to it as moisture rises past 0.6. */
export const FLOOR_MOSS = '#4d6331'

/** Canopy colour of a biome that sets none (the default tree's leaf colour). */
export const DEFAULT_CANOPY_COLOR = '#4a6b2a'

const s = (species: string, spacing: number, probability: number, cluster = 0.3): ScatterEntry => ({
  species,
  spacing,
  probability,
  cluster
})
const g = (preset: string | null, coverage = 1, height = 1): BiomeGrass => ({ preset, coverage, height })
const u = (
  species: string,
  spacing: number,
  probability: number,
  niche: UnderstoryNiche,
  cluster = 0.5
): UnderstoryEntry => ({ species, spacing, probability, cluster, niche })
const r = (species: string, spacing: number, probability: number, zone: RiparianZone = 'bank', cluster = 0.5) => ({
  species,
  spacing,
  probability,
  cluster,
  zone
})
/** Temperate creeks: willow and alder over sedge tussocks, lily pads on still water. */
const TEMPERATE_RIPARIAN: RiparianEntry[] = [
  r('willow', 8, 0.45, 'bank', 0.6),
  r('alder', 7, 0.5, 'bank', 0.6),
  r('sedge', 1.2, 0.4, 'bank', 0.7),
  r('lilyPad', 1.5, 0.5, 'water', 0.7)
]

/** The 20 built-in biomes (see WORLDGEN.md). Copy and edit, or pass your own to the world. */
export const BIOMES: readonly BiomeDef[] = [
  {
    id: 'deepOcean',
    name: 'Deep ocean',
    placement: 'ocean',
    temperature: 15,
    moisture: 1,
    color: '#1d3f73',
    ground: { sand: 0.6, rock: 0.4 },
    groundTint: '#7f8a8c',
    shape: 'none',
    shapeAmount: 0,
    grass: g(null, 0),
    cover: 0,
    scatter: []
  },
  {
    id: 'coast',
    name: 'Beach and coast',
    placement: 'coast',
    temperature: 15,
    moisture: 0.5,
    color: '#e8d9a0',
    ground: { sand: 1 },
    groundTint: '#f2e3bd',
    shape: 'none',
    shapeAmount: 0,
    grass: g('bermudaGrass', 0.25, 0.7),
    cover: 0.1,
    canopy: '#4f7a2a',
    farmland: { fields: 0.15, pasture: 0.25, orchard: 0.05 },
    scatter: [s('palm', 14, 0.25, 0.5), s('pebble', 3, 0.15), s('succulent', 2.5, 0.2, 0.6)]
  },
  {
    id: 'grassland',
    name: 'Temperate grassland',
    placement: 'climate',
    temperature: 12,
    moisture: 0.4,
    color: '#9bc25b',
    ground: { grass: 0.85, dirt: 0.15 },
    groundTint: '#ffffff',
    floor: '#5e5040',
    shape: 'none',
    shapeAmount: 0,
    grass: g('kentuckyBluegrass', 1, 1.1),
    cover: 0.15,
    canopy: '#5b7c2a',
    farmland: { fields: 0.6, pasture: 0.3, orchard: 0.05 },
    orchard: 'apple',
    scatter: [
      s('oak', 45, 0.22, 0.7),
      s('cottonwood', 45, 0.22, 0.75),
      s('scrubOak', 26, 0.2, 0.7),
      s('rabbitbrush', 10, 0.25, 0.6),
      s('shrub', 12, 0.15, 0.6),
      s('savannahGrass', 2.8, 0.45, 0.7),
      s('bunchgrass', 3.5, 0.35, 0.6),
      s('flowers', 1.6, 0.3, 0.7),
      s('gorse', 8, 0.12, 0.75),
      s('rock', 18, 0.15, 0.5)
    ],
    // Hedgerow and woodlot edges; tall grass where the woods open up.
    understory: [
      u('hawthorn', 6, 0.45, 'edge', 0.6),
      u('bramble', 3, 0.45, 'edge', 0.7),
      u('tallGrassTuft', 1.4, 0.3, 'clearing', 0.6)
    ],
    riparian: TEMPERATE_RIPARIAN
  },
  {
    id: 'deciduousForest',
    name: 'Temperate deciduous forest',
    placement: 'climate',
    temperature: 12,
    moisture: 0.68,
    color: '#3f8a3a',
    ground: { grass: 0.4, dirt: 0.5, mud: 0.1 },
    groundTint: '#c9b58a',
    floor: '#5a4936',
    shape: 'none',
    shapeAmount: 0,
    grass: g('fineFescue', 0.55, 0.8),
    cover: 0.85,
    canopy: '#4d7028',
    farmland: { fields: 0.55, pasture: 0.3, orchard: 0.1 },
    orchard: 'apple',
    scatter: [
      s('oak', 7, 0.8, 0.6),
      s('beech', 7, 0.7, 0.6),
      s('maple', 8, 0.6, 0.6),
      s('cottonwood', 22, 0.25, 0.65),
      s('scrubOak', 16, 0.2, 0.7),
      s('fern', 3, 0.35, 0.7),
      s('boulder', 25, 0.2, 0.5)
    ],
    understory: [
      u('forestHerb', 1.6, 0.5, 'shade', 0.7),
      u('fungi', 7, 0.25, 'shade', 0.8),
      u('deadfall', 14, 0.35, 'shade'),
      u('stump', 16, 0.25, 'shade'),
      u('hazel', 5, 0.55, 'shrub', 0.6),
      u('sapling', 5, 0.5, 'edge', 0.6),
      u('bramble', 3, 0.55, 'edge', 0.7),
      u('hawthorn', 6, 0.5, 'edge', 0.6),
      u('berryBush', 3.5, 0.4, 'edge', 0.6),
      u('apple', 9, 0.07, 'edge', 0.4),
      u('bracken', 1.8, 0.55, 'clearing', 0.75),
      u('fireweed', 1.6, 0.3, 'clearing', 0.7),
      u('flowers', 1.4, 0.3, 'clearing', 0.6),
      u('tallGrassTuft', 1.4, 0.45, 'clearing', 0.6),
      u('gorse', 4, 0.12, 'clearing', 0.75)
    ],
    riparian: TEMPERATE_RIPARIAN
  },
  {
    id: 'temperateRainforest',
    name: 'Temperate rainforest',
    placement: 'climate',
    temperature: 10,
    moisture: 0.93,
    color: '#1f5e3d',
    ground: { mud: 0.4, grass: 0.4, dirt: 0.2 },
    groundTint: '#7f9a6a',
    floor: '#4d6331',
    shape: 'none',
    shapeAmount: 0,
    grass: g('perennialRyegrass', 0.6, 0.7),
    cover: 0.9,
    canopy: '#2e4a32',
    farmland: { fields: 0.15, pasture: 0.5, orchard: 0.1 },
    orchard: 'apple',
    scatter: [s('redwood', 10, 0.8, 0.5), s('fir', 8, 0.6, 0.5), s('fern', 2.5, 0.6, 0.6), s('boulder', 15, 0.35, 0.5)],
    understory: [
      u('forestHerb', 1.6, 0.4, 'shade', 0.7),
      u('treeFern', 7, 0.3, 'shade', 0.6),
      u('fungi', 6, 0.35, 'shade', 0.8),
      u('deadfall', 12, 0.5, 'shade'),
      u('stump', 16, 0.3, 'shade'),
      u('rhododendron', 6, 0.45, 'shrub', 0.7),
      u('sapling', 5, 0.4, 'edge', 0.6),
      u('berryBush', 3.5, 0.4, 'edge', 0.6),
      u('bracken', 1.8, 0.6, 'clearing', 0.75),
      u('fireweed', 1.6, 0.25, 'clearing', 0.7)
    ],
    riparian: TEMPERATE_RIPARIAN
  },
  {
    id: 'taiga',
    name: 'Boreal forest (taiga)',
    placement: 'climate',
    temperature: 0,
    moisture: 0.55,
    color: '#2f5f4f',
    ground: { grass: 0.3, dirt: 0.5, snow: 0.2 },
    groundTint: '#a6a483',
    floor: '#4a3b2e',
    shape: 'none',
    shapeAmount: 0,
    grass: g('fineFescue', 0.45, 0.7),
    cover: 0.75,
    canopy: '#3c5b2c',
    farmland: { fields: 0.15, pasture: 0.25, orchard: 0 },
    scatter: [s('spruce', 6, 0.85, 0.5), s('pine', 7, 0.5, 0.5), s('birch', 10, 0.3, 0.7), s('rock', 14, 0.2, 0.4)],
    understory: [
      u('bilberry', 1.4, 0.6, 'shade', 0.7),
      u('fungi', 7, 0.3, 'shade', 0.8),
      u('deadfall', 12, 0.45, 'shade'),
      u('stump', 14, 0.3, 'shade'),
      u('sapling', 5, 0.5, 'edge', 0.6),
      u('berryBush', 3.5, 0.4, 'edge', 0.6),
      u('fireweed', 1.4, 0.55, 'clearing', 0.7),
      u('bracken', 2, 0.25, 'clearing', 0.75),
      u('tallGrassTuft', 1.4, 0.3, 'clearing', 0.6)
    ],
    riparian: [
      r('willow', 8, 0.4, 'bank', 0.6),
      r('alder', 7, 0.4, 'bank', 0.6),
      r('sedge', 1.2, 0.4, 'bank', 0.7),
      r('cottonGrass', 0.9, 0.5, 'bank', 0.7)
    ]
  },
  {
    id: 'tundra',
    name: 'Tundra',
    placement: 'climate',
    temperature: -8,
    moisture: 0.35,
    color: '#93a59a',
    ground: { dryGrass: 0.4, dirt: 0.3, rock: 0.15, snow: 0.15 },
    groundTint: '#b7b39a',
    floor: '#62644a',
    shape: 'hummocks',
    shapeAmount: 0.6,
    grass: g('frostbite', 0.7, 0.45),
    cover: 0.01,
    farmland: { fields: 0, pasture: 0.15, orchard: 0 },
    scatter: [
      s('dwarfShrub', 4, 0.5, 0.6),
      s('bunchgrass', 4.5, 0.25, 0.6),
      s('cushionPlant', 2, 0.35, 0.6),
      s('cottonGrass', 1.2, 0.3, 0.75),
      s('rock', 9, 0.35, 0.4),
      s('pebble', 3, 0.3, 0.3)
    ],
    riparian: [r('sedge', 1.2, 0.4, 'bank', 0.7), r('cottonGrass', 0.9, 0.6, 'bank', 0.7)]
  },
  {
    id: 'glacier',
    name: 'Glacier and ice sheet',
    placement: 'glacier',
    temperature: -20,
    moisture: 0.4,
    color: '#e9f4fb',
    ground: { snow: 1 },
    groundTint: '#f4f8ff',
    shape: 'crevasses',
    shapeAmount: 2.5,
    grass: g(null, 0),
    cover: 0,
    scatter: []
  },
  {
    id: 'alpineMeadow',
    name: 'Alpine meadow',
    placement: 'alpine',
    temperature: 2,
    moisture: 0.5,
    color: '#a9c47f',
    ground: { grass: 0.6, rock: 0.3, dirt: 0.1 },
    groundTint: '#d6dcb0',
    floor: '#585638',
    shape: 'none',
    shapeAmount: 0,
    grass: g('fineFescue', 0.85, 0.5),
    cover: 0.05,
    farmland: { fields: 0, pasture: 0.5, orchard: 0 },
    scatter: [
      s('boulder', 12, 0.35, 0.5),
      s('rock', 6, 0.35, 0.4),
      s('dwarfShrub', 5, 0.25, 0.6),
      s('bunchgrass', 3.5, 0.35, 0.6),
      s('juniper', 20, 0.15, 0.6),
      s('cushionPlant', 1.8, 0.4, 0.6),
      s('flowers', 1.2, 0.4, 0.7)
    ],
    riparian: [r('sedge', 1.2, 0.4, 'bank', 0.7), r('cottonGrass', 0.9, 0.6, 'bank', 0.7)]
  },
  {
    id: 'mountainPeaks',
    name: 'Mountain peaks',
    placement: 'peaks',
    temperature: -5,
    moisture: 0.4,
    color: '#8c8a88',
    ground: { rock: 0.8, snow: 0.2 },
    groundTint: '#9a958e',
    shape: 'none',
    shapeAmount: 0,
    grass: g(null, 0),
    cover: 0,
    // Cushion plants in the scree, above the treeline.
    scatter: [s('cliffChunk', 14, 0.35, 0.4), s('scree', 4, 0.3, 0.5), s('cushionPlant', 2.5, 0.25, 0.6)]
  },
  {
    id: 'desert',
    name: 'Hot desert (erg)',
    placement: 'climate',
    temperature: 27,
    moisture: 0.04,
    color: '#efcf86',
    ground: { sand: 1 },
    groundTint: '#f0cc8c',
    shape: 'dunes',
    shapeAmount: 9,
    grass: g(null, 0),
    cover: 0,
    farmland: { fields: 0.03, pasture: 0.02, orchard: 0.05 },
    orchard: 'palm',
    scatter: [
      s('creosote', 14, 0.28, 0.55),
      s('yucca', 22, 0.2, 0.5),
      s('sagebrush', 12, 0.2, 0.6),
      s('bunchgrass', 6, 0.2, 0.6),
      s('deadSnag', 90, 0.15, 0.3),
      s('agave', 16, 0.2, 0.5),
      s('succulent', 6, 0.2, 0.6),
      s('rock', 26, 0.18, 0.5)
    ]
  },
  {
    id: 'badlands',
    name: 'Rocky desert and badlands (mesa)',
    placement: 'climate',
    temperature: 21,
    moisture: 0.14,
    color: '#c46a3f',
    ground: { rock: 0.55, dirt: 0.3, sand: 0.15 },
    groundTint: '#c9744a',
    shape: 'terraces',
    shapeAmount: 14,
    grass: g('goldenSavanna', 0.12, 0.6),
    cover: 0.12,
    canopy: '#4f6a3a',
    farmland: { fields: 0.02, pasture: 0.2, orchard: 0 },
    scatter: [
      s('pinyon', 16, 0.38, 0.65),
      s('juniper', 13, 0.45, 0.6),
      s('scrubOak', 15, 0.25, 0.7),
      s('sagebrush', 5.5, 0.5, 0.65),
      s('rabbitbrush', 7, 0.32, 0.6),
      s('creosote', 12, 0.22, 0.5),
      s('yucca', 11, 0.3, 0.5),
      s('bunchgrass', 3.5, 0.4, 0.6),
      s('cactus', 18, 0.25, 0.4),
      s('thornShrub', 14, 0.2, 0.5),
      s('agave', 10, 0.3, 0.55),
      s('succulent', 4, 0.3, 0.6),
      s('boulder', 14, 0.3, 0.5),
      s('scree', 6, 0.25, 0.5)
    ]
  },
  {
    id: 'savanna',
    name: 'Savanna',
    placement: 'climate',
    temperature: 26,
    moisture: 0.36,
    color: '#c8b45a',
    ground: { dryGrass: 0.75, dirt: 0.25 },
    groundTint: '#d7a96a',
    floor: '#7d6a4e',
    shape: 'none',
    shapeAmount: 0,
    grass: g('goldenSavanna', 1, 1.2),
    cover: 0.15,
    canopy: '#667f37',
    farmland: { fields: 0.2, pasture: 0.55, orchard: 0.05 },
    scatter: [
      s('acacia', 45, 0.45, 0.2),
      s('baobab', 160, 0.15, 0.1),
      s('thornShrub', 16, 0.2, 0.6),
      s('savannahGrass', 2.2, 0.65, 0.65),
      s('bunchgrass', 4.0, 0.3, 0.6),
      s('yucca', 22, 0.18, 0.5),
      s('creosote', 16, 0.15, 0.5),
      s('rock', 30, 0.1, 0.5)
    ],
    riparian: [r('sedge', 1.2, 0.35, 'bank', 0.7)]
  },
  {
    id: 'jungle',
    name: 'Tropical rainforest (jungle)',
    placement: 'climate',
    temperature: 26,
    moisture: 0.92,
    color: '#1d7a2a',
    ground: { mud: 0.45, grass: 0.35, dirt: 0.2 },
    groundTint: '#6f8a4a',
    floor: '#463a2a',
    shape: 'none',
    shapeAmount: 0,
    grass: g('stAugustineGrass', 0.7, 1),
    cover: 0.95,
    canopy: '#477228',
    farmland: { fields: 0.2, pasture: 0.15, orchard: 0.4 },
    orchard: 'palm',
    scatter: [
      s('jungleEmergent', 16, 0.6, 0.4),
      s('palm', 7, 0.6, 0.5),
      s('fern', 2.2, 0.7, 0.5),
      s('shrub', 4, 0.5, 0.5)
    ],
    understory: [
      u('tropicalHerb', 2, 0.6, 'shade', 0.6),
      u('understoryPalm', 4, 0.5, 'shade', 0.6),
      u('treeFern', 6, 0.3, 'shrub', 0.6),
      u('fungi', 8, 0.2, 'shade', 0.8),
      u('deadfall', 14, 0.3, 'shade'),
      u('sapling', 5, 0.4, 'edge', 0.6)
    ],
    riparian: [
      r('bamboo', 7, 0.5, 'bank', 0.7),
      r('sedge', 1.2, 0.35, 'bank', 0.7),
      r('lilyPad', 1.5, 0.6, 'water', 0.7)
    ]
  },
  {
    id: 'dryForest',
    name: 'Tropical dry forest',
    placement: 'climate',
    temperature: 25,
    moisture: 0.62,
    color: '#7f9a3a',
    ground: { dirt: 0.5, dryGrass: 0.4, grass: 0.1 },
    groundTint: '#b59a64',
    floor: '#7a644a',
    shape: 'none',
    shapeAmount: 0,
    grass: g('zoysiaGrass', 0.6, 0.8),
    cover: 0.6,
    canopy: '#5e7630',
    farmland: { fields: 0.35, pasture: 0.3, orchard: 0.2 },
    scatter: [
      s('maple', 9, 0.55, 0.5),
      s('scrubOak', 14, 0.25, 0.6),
      s('thornShrub', 6, 0.4, 0.5),
      s('savannahGrass', 3.2, 0.4, 0.6),
      s('baobab', 120, 0.2, 0.2),
      s('rock', 20, 0.15, 0.5)
    ],
    understory: [
      u('deadfall', 18, 0.3, 'shade'),
      u('stump', 20, 0.2, 'shade'),
      u('sapling', 6, 0.4, 'edge', 0.6),
      // Bamboo thickets where the canopy opens.
      u('bamboo', 9, 0.3, 'shrub', 0.8)
    ],
    riparian: [r('bamboo', 7, 0.5, 'bank', 0.7), r('sedge', 1.2, 0.35, 'bank', 0.7)]
  },
  {
    id: 'mediterranean',
    name: 'Mediterranean shrubland',
    placement: 'climate',
    temperature: 17,
    moisture: 0.3,
    color: '#a8a45a',
    ground: { dryGrass: 0.5, dirt: 0.3, rock: 0.2 },
    groundTint: '#c9b483',
    floor: '#6e5a44',
    shape: 'none',
    shapeAmount: 0,
    grass: g('buffaloGrass', 0.7, 0.8),
    cover: 0.3,
    canopy: '#708153',
    farmland: { fields: 0.3, pasture: 0.15, orchard: 0.45 },
    orchard: 'olive',
    scatter: [
      s('olive', 14, 0.5, 0.5),
      s('scrubOak', 10, 0.45, 0.65),
      s('juniper', 14, 0.3, 0.6),
      s('pinyon', 18, 0.22, 0.6),
      s('sagebrush', 6, 0.35, 0.6),
      s('yucca', 14, 0.22, 0.5),
      s('shrub', 3.5, 0.55, 0.6),
      s('cypress', 30, 0.15, 0.6),
      s('bunchgrass', 3.5, 0.45, 0.6),
      s('maquis', 4, 0.45, 0.65),
      s('succulent', 5, 0.15, 0.6),
      s('rock', 10, 0.3, 0.5)
    ],
    understory: [u('bramble', 3, 0.4, 'edge', 0.7), u('hawthorn', 7, 0.25, 'edge', 0.6)],
    riparian: [r('willow', 8, 0.35, 'bank', 0.6), r('sedge', 1.2, 0.35, 'bank', 0.7)]
  },
  {
    id: 'steppe',
    name: 'Cold steppe',
    placement: 'climate',
    temperature: 5,
    moisture: 0.2,
    color: '#b8b07a',
    ground: { dryGrass: 0.7, dirt: 0.3 },
    groundTint: '#c4b88c',
    shape: 'none',
    shapeAmount: 0,
    grass: g('autumnHaze', 0.9, 0.7),
    cover: 0.05,
    canopy: '#6d8f2d',
    farmland: { fields: 0.35, pasture: 0.5, orchard: 0 },
    scatter: [
      s('sagebrush', 4.5, 0.65, 0.65),
      s('rabbitbrush', 5.5, 0.45, 0.6),
      s('bunchgrass', 2.8, 0.6, 0.6),
      s('savannahGrass', 4.0, 0.35, 0.6),
      s('juniper', 18, 0.28, 0.65),
      s('pinyon', 22, 0.2, 0.65),
      s('scrubOak', 18, 0.2, 0.7),
      s('cottonwood', 65, 0.15, 0.8),
      s('dwarfShrub', 8, 0.25, 0.5),
      s('rock', 16, 0.25, 0.5)
    ],
    riparian: [r('willow', 9, 0.35, 'bank', 0.6), r('sedge', 1.2, 0.35, 'bank', 0.7)]
  },
  {
    id: 'wetland',
    name: 'Wetland (marsh and swamp)',
    placement: 'wetland',
    temperature: 14,
    moisture: 0.9,
    color: '#4f7a5c',
    ground: { mud: 0.6, grass: 0.4 },
    groundTint: '#7d8a62',
    floor: '#6b7440',
    shape: 'flatten',
    shapeAmount: 1,
    grass: g('tallFescue', 0.8, 1.3),
    cover: 0.35,
    canopy: '#5a7b2e',
    farmland: { fields: 0.1, pasture: 0.4, orchard: 0 },
    scatter: [
      s('reed', 1.6, 0.7, 0.7),
      s('cottonwood', 14, 0.45, 0.65),
      s('cypress', 12, 0.4, 0.6),
      s('savannahGrass', 3.2, 0.35, 0.6),
      s('sedge', 1.4, 0.5, 0.7),
      s('cottonGrass', 1.2, 0.25, 0.75),
      s('deadSnag', 40, 0.2, 0.4)
    ],
    riparian: TEMPERATE_RIPARIAN
  },
  {
    id: 'mangrove',
    name: 'Mangrove',
    placement: 'mangrove',
    temperature: 27,
    moisture: 0.95,
    color: '#2f6b55',
    ground: { mud: 0.8, sand: 0.2 },
    groundTint: '#6e6a52',
    floor: '#463b30',
    shape: 'flatten',
    shapeAmount: 0.5,
    grass: g(null, 0),
    cover: 0.85,
    canopy: '#3d5f2a',
    scatter: [s('mangrove', 6, 0.75, 0.5)]
  },
  {
    id: 'volcanic',
    name: 'Volcanic',
    placement: 'volcanic',
    temperature: 20,
    moisture: 0.3,
    color: '#3b2f2f',
    ground: { rock: 0.7, dirt: 0.3 },
    groundTint: '#3c3633',
    shape: 'none',
    shapeAmount: 0,
    grass: g(null, 0),
    cover: 0.02,
    farmland: { fields: 0.1, pasture: 0.1, orchard: 0.25 },
    scatter: [s('deadSnag', 25, 0.25, 0.5), s('boulder', 10, 0.4, 0.5), s('scree', 4, 0.3, 0.5)]
  }
]

/** Default colours of the ground materials (`#rrggbb`), multiplied by each biome's `groundTint`. */
export const GROUND_COLORS: Readonly<Record<GroundMaterial, string>> = {
  grass: '#4f7a2c',
  dryGrass: '#a99a5a',
  dirt: '#6b5138',
  sand: '#d8c393',
  rock: '#7a756e',
  snow: '#f2f5f8',
  mud: '#3f3a2c'
}
