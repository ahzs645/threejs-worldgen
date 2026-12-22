/** Envelope that attraction points are sampled in; it gives the crown its silhouette. */
export type CrownShape = 'sphere' | 'ellipsoid' | 'hemisphere' | 'cone' | 'column' | 'flame' | 'umbrella' | 'vase'

/** Pattern drawn on leaf cards (generated procedurally, no image files). `'none'` = no foliage. */
export type LeafShape =
  | 'broad'
  | 'oak'
  | 'maple'
  | 'beech'
  | 'birch'
  | 'apple'
  | 'cypress'
  | 'needle'
  | 'palm'
  | 'fern'
  | 'blade'
  | 'none'

/** Bark surface archetype used for procedural PBR bark texture synthesis. */
export type BarkStyle = 'furrowed' | 'smooth' | 'birch' | 'fibrous' | 'plated' | 'ringed'

/** Species-specific foliage spray style used by {@link drawLeafImage} and leaf materials. */
export type LeafStyle =
  | 'default'
  | 'oak'
  | 'maple'
  | 'birch'
  | 'beech'
  | 'acacia'
  | 'olive'
  | 'spruce'
  | 'pine'
  | 'redwood'

/**
 * Which generator builds the plant: space colonisation for trees and shrubs, or a dedicated simple generator for
 * plants that don't branch like trees.
 */
export type TreeKind =
  | 'colonization'
  | 'palm'
  | 'cactus'
  | 'fern'
  | 'reed'
  | 'flowers'
  | 'tuft'
  | 'succulent'
  | 'bamboo'
  | 'lilyPad'
  | 'log'
  | 'stump'
  | 'fungi'
  | 'herb'

/** Every parameter of a generated tree or plant. All lengths are metres. Plain JSON. */
export interface TreeParams {
  /** Generator; see {@link TreeKind}. */
  kind: TreeKind
  /** Total height (top of the crown). */
  height: number
  /** Height of the clear trunk below the crown (where the crown envelope starts). */
  trunkHeight: number
  /** Crown silhouette. */
  crownShape: CrownShape
  /** Horizontal radius of the crown envelope. */
  crownRadius: number
  /** Vertical extent of the crown envelope, ending at `height`. */
  crownHeight: number
  /** Number of horizontal branch whorl tiers along the crown (0 = continuous, >0 = layered boughs with gaps). */
  crownTiers?: number
  /** Mid-trunk bottle swelling as a fraction of radius (0 = straight taper, >0 = baobab-like bulge). */
  trunkBulge?: number
  /** Per-seed crown asymmetry and radial/vertical lobe perturbation, 0..1. */
  crownIrregularity: number
  /** Number of asymmetric sub-crown foliage lobes/bough clusters sampled inside the envelope (0 = unlobed). */
  crownLobes: number
  /** Strength of sky gaps between lobes and vaulted interior clearance around scaffold limbs, 0..1. */
  crownGaps: number
  /** Number of pre-grown primary scaffold limbs forking from the top of the clear trunk (0 = colonisation only). */
  scaffoldBranches: number
  /** Horizontal reach of primary scaffold limbs as a fraction of `crownRadius`, 0..1. */
  scaffoldSpread: number
  /** Elevation angle of primary scaffold limbs above horizontal, in radians (low = wide oak/apple, high = beech/birch). */
  scaffoldAngle: number
  /** Outer-twig drooping / weeping strength, 0..1 (e.g. silver birch pendulous tips). */
  pendulous: number
  /** How strongly leaf cards clump onto outer twig tips (leaving thick scaffold limbs bare), 0..1. */
  leafClump: number
  /** Attraction points sampled in the crown. More = denser, finer branching (and slower generation). */
  attractionPoints: number
  /** Length of one growth step (branch segment). */
  segmentLength: number
  /** Attraction points this close to a branch are reached and removed. */
  killDistance: number
  /** Attraction points only pull branch nodes within this distance. */
  influenceDistance: number
  /** Maximum growth steps. */
  iterations: number
  /** Added to every growth direction: `[0, -0.3, 0]` makes branches droop (gravity), `[0, 0.3, 0]` reach up (light). */
  tropism: [x: number, y: number, z: number]
  /** Random wobble added to growth directions, 0..1. High values give gnarled, twisting wood. */
  jitter: number
  /** Grow a straight central leader through the whole crown (conifers). */
  leader: boolean
  /** Stems rising from the ground. 1 = a tree; several = a multi-stemmed shrub (cactus: number of arms; reed: stalks). */
  stems: number
  /** Maximum random lean of the trunk, in radians. */
  trunkLean: number
  /** Pipe-model exponent: a parent's radius^e = the sum of its children's. 2 = da Vinci's rule; lower = thicker limbs. */
  radiusExponent: number
  /** Trunk radius at the base (above any flare). */
  baseRadius: number
  /** Radius of the thinnest twigs. */
  tipRadius: number
  /** Extra radius right at the ground, as a fraction of `baseRadius` (0.5 = 50 % wider). */
  rootFlare: number
  /** Lobed buttress roots at the base, 0..1 (bald cypress, rainforest emergents). */
  buttress: number
  /** Arching prop roots from the lower trunk into the ground (mangroves). */
  propRoots: number
  /** Sides of the trunk tube. Branches use fewer, twigs at least 3. */
  radialSegments: number
  /** Pattern on the leaf cards. */
  leafShape: LeafShape
  /** Species-specific spray style (`'oak'`, `'maple'`, `'birch'`, `'spruce'`, `'pine'`, `'redwood'`, …). */
  leafStyle?: LeafStyle
  /** Edge length of one leaf card (a cluster of leaves). For palms and ferns: frond length; for reeds: blade length. */
  leafSize: number
  /** Leaf cards per twig node (fractional values are random). Palms/ferns: fronds; reeds: blades per stalk. */
  leafDensity: number
  /** How many nodes back from each branch tip carry leaves. Conifers: many (needles along branches); broadleaves: few. */
  leafDepth: number
  /** Bark (or stem) base colour, CSS. */
  barkColor: string
  /** Strength of bark furrows and colour noise, 0..1 (birch and beech are smooth, oak and pine deeply furrowed). */
  barkContrast: number
  /** Dark horizontal marks on the bark, 0..1 (birch). */
  barkMarks: number
  /** Bark texture archetype (furrowed oak/maple, smooth beech, lenticel birch, fibrous cypress, plated pine, ringed palm). */
  barkStyle: BarkStyle
  /** Leaf base colour, CSS. */
  leafColor: string
  /** Per-card variation of leaf brightness and hue, 0..1. */
  leafColorVariation: number
  /** Diffuse light transmission / translucency factor of leaf blades, 0..1 (for glTF PBR materials). */
  leafTranslucency: number
  /** Fruit (apples, berries) per leafy twig node, fractional = probability; flower heads per stalk; 0 = none. */
  fruit: number
  /** Fruit or flower-head diameter. */
  fruitSize: number
  /** Colours fruit and petals are picked from (seeded per fruit). CSS. */
  fruitColors: string[]
  /** Suggested minimum distance between two of these when scattered (used by `createVegetationLayers`). */
  spacing: number
  /** Per-instance uniform scale range when scattered. */
  scaleRange: [min: number, max: number]
  /** Per-instance hue shift of foliage (± radians), so scattered copies of one variant don't look cloned. */
  hueVariation: number
  /** Per-instance saturation change of foliage (± fraction). */
  saturationVariation: number
  /** Per-instance random lean when scattered, radians. */
  leanVariation: number
  /** Per-instance crown thinning, 0..1: each instance drops a random share (up to this) of its leaf cards. */
  densityVariation: number
  /**
   * Age, 0..1 (default 1, mature). Space-colonisation trees below 1 grow as saplings and young trees of their
   * species (0.15 is a sapling about a fifth of the mature height); deadfall and stumps read it as their decay stage
   * (0 fresh, with bark and branch stubs; 1 rotten, sunk, mossy and fungus-covered).
   */
  age?: number
}

/** The species preset names. Other packages (biomes, worldgen) refer to these keys. */
export type SpeciesName =
  | 'oak'
  | 'beech'
  | 'maple'
  | 'birch'
  | 'spruce'
  | 'pine'
  | 'fir'
  | 'redwood'
  | 'acacia'
  | 'baobab'
  | 'palm'
  | 'jungleEmergent'
  | 'olive'
  | 'cypress'
  | 'mangrove'
  | 'deadSnag'
  | 'cactus'
  | 'shrub'
  | 'dwarfShrub'
  | 'thornShrub'
  | 'fern'
  | 'reed'
  | 'apple'
  | 'berryBush'
  | 'flowers'
  | 'tallGrassTuft'
  | 'succulent'
  | 'bamboo'
  | 'lilyPad'
  | 'sagebrush'
  | 'rabbitbrush'
  | 'creosote'
  | 'yucca'
  | 'savannahGrass'
  | 'bunchgrass'
  | 'juniper'
  | 'pinyon'
  | 'scrubOak'
  | 'cottonwood'
  | 'deadfall'
  | 'stump'
  | 'fungi'
  | 'forestHerb'
  | 'hazel'
  | 'rhododendron'
  | 'bilberry'
  | 'treeFern'
  | 'tropicalHerb'
  | 'understoryPalm'
  | 'bramble'
  | 'hawthorn'
  | 'bracken'
  | 'fireweed'
  | 'gorse'
  | 'willow'
  | 'alder'
  | 'sedge'
  | 'maquis'
  | 'agave'
  | 'cushionPlant'
  | 'cottonGrass'

/** Parameters every species starts from (a generic broadleaf tree). */
export const DEFAULT_TREE_PARAMS: TreeParams = {
  kind: 'colonization',
  height: 14,
  trunkHeight: 3.5,
  crownShape: 'ellipsoid',
  crownRadius: 6,
  crownHeight: 10.5,
  crownTiers: 0,
  trunkBulge: 0,
  crownIrregularity: 0.35,
  crownLobes: 5,
  crownGaps: 0.28,
  scaffoldBranches: 0,
  scaffoldSpread: 0.55,
  scaffoldAngle: 0.72,
  pendulous: 0,
  leafClump: 0.45,
  attractionPoints: 2200,
  segmentLength: 0.35,
  killDistance: 0.7,
  influenceDistance: 2.8,
  iterations: 140,
  tropism: [0, 0.04, 0],
  jitter: 0.25,
  leader: false,
  stems: 1,
  trunkLean: 0.06,
  radiusExponent: 2.3,
  baseRadius: 0.4,
  tipRadius: 0.012,
  rootFlare: 0.35,
  buttress: 0,
  propRoots: 0,
  radialSegments: 9,
  leafShape: 'broad',
  leafStyle: 'default',
  leafSize: 0.75,
  leafDensity: 2,
  leafDepth: 3,
  barkColor: '#5a4a3c',
  barkContrast: 0.6,
  barkMarks: 0,
  barkStyle: 'furrowed',
  leafColor: '#4a6b2a',
  leafColorVariation: 0.15,
  leafTranslucency: 0.26,
  fruit: 0,
  fruitSize: 0.08,
  fruitColors: ['#b3261e'],
  spacing: 9,
  scaleRange: [0.8, 1.2],
  hueVariation: 0.08,
  saturationVariation: 0.12,
  leanVariation: 0.03,
  densityVariation: 0.25
}

const p = (overrides: Partial<TreeParams>): TreeParams => ({ ...DEFAULT_TREE_PARAMS, ...overrides })

/** Tuned parameters per species. Spread one and override fields to make your own: `{ ...species.oak, height: 20 }`. */
export const species: Record<SpeciesName, TreeParams> = {
  oak: p({
    height: 14.5,
    trunkHeight: 3.0,
    crownShape: 'ellipsoid',
    crownRadius: 7.5,
    crownHeight: 11.4,
    crownIrregularity: 0.46,
    crownLobes: 6,
    crownGaps: 0.4,
    scaffoldBranches: 5,
    scaffoldSpread: 0.72,
    scaffoldAngle: 0.36,
    leafClump: 0.45,
    attractionPoints: 2900,
    killDistance: 0.64,
    influenceDistance: 2.55,
    jitter: 0.3,
    radiusExponent: 1.98,
    baseRadius: 0.48,
    tipRadius: 0.016,
    rootFlare: 0.55,
    buttress: 0.22,
    radialSegments: 12,
    leafShape: 'oak',
    leafStyle: 'oak',
    leafSize: 0.9,
    leafDensity: 2.9,
    leafDepth: 4,
    leafColor: '#436427',
    leafColorVariation: 0.22,
    leafTranslucency: 0.22,
    barkColor: '#54463a',
    barkContrast: 0.78,
    barkStyle: 'furrowed'
  }),
  beech: p({
    height: 19,
    trunkHeight: 5,
    crownShape: 'ellipsoid',
    crownRadius: 6.2,
    crownHeight: 13.8,
    crownIrregularity: 0.48,
    crownLobes: 6,
    crownGaps: 0.32,
    scaffoldBranches: 5,
    scaffoldSpread: 0.48,
    scaffoldAngle: 0.92,
    leafClump: 0.5,
    radiusExponent: 2.1,
    baseRadius: 0.44,
    rootFlare: 0.5,
    buttress: 0.18,
    radialSegments: 12,
    barkColor: '#86847c',
    barkContrast: 0.22,
    barkStyle: 'smooth',
    leafShape: 'beech',
    leafStyle: 'beech',
    leafColor: '#4d702a',
    leafColorVariation: 0.2,
    leafSize: 0.9,
    leafDensity: 4.0,
    leafDepth: 4,
    leafTranslucency: 0.28,
    jitter: 0.18,
    tropism: [0, 0.08, 0],
    attractionPoints: 2900
  }),
  maple: p({
    height: 15,
    trunkHeight: 3.1,
    crownShape: 'ellipsoid',
    crownRadius: 5.3,
    crownHeight: 11.4,
    crownIrregularity: 0.48,
    crownLobes: 7,
    crownGaps: 0.32,
    scaffoldBranches: 5,
    scaffoldSpread: 0.48,
    scaffoldAngle: 0.82,
    leafClump: 0.55,
    radiusExponent: 2.15,
    baseRadius: 0.42,
    rootFlare: 0.48,
    buttress: 0.14,
    radialSegments: 11,
    barkColor: '#5d544c',
    barkContrast: 0.55,
    barkStyle: 'furrowed',
    leafShape: 'maple',
    leafStyle: 'maple',
    leafColor: '#487025',
    leafColorVariation: 0.22,
    leafSize: 0.86,
    leafDensity: 3.0,
    leafDepth: 4,
    leafTranslucency: 0.3,
    attractionPoints: 2350
  }),
  birch: p({
    height: 15.5,
    trunkHeight: 3.4,
    crownShape: 'ellipsoid',
    crownRadius: 3.3,
    crownHeight: 11.8,
    crownIrregularity: 0.48,
    crownLobes: 6,
    crownGaps: 0.26,
    scaffoldBranches: 4,
    scaffoldSpread: 0.34,
    scaffoldAngle: 1.08,
    pendulous: 0.78,
    leafClump: 0.4,
    baseRadius: 0.23,
    tipRadius: 0.008,
    rootFlare: 0.45,
    buttress: 0.1,
    radialSegments: 11,
    tropism: [0, 0.02, 0],
    attractionPoints: 2350,
    influenceDistance: 2.4,
    barkColor: '#dedad0',
    barkContrast: 0.3,
    barkMarks: 0.9,
    barkStyle: 'birch',
    leafShape: 'birch',
    leafStyle: 'birch',
    leafColor: '#5c7e2f',
    leafColorVariation: 0.22,
    leafSize: 0.84,
    leafDensity: 5.0,
    leafDepth: 6,
    leafTranslucency: 0.34,
    spacing: 6,
    segmentLength: 0.3,
    killDistance: 0.6
  }),
  spruce: p({
    height: 22,
    trunkHeight: 1.5,
    crownShape: 'cone',
    crownRadius: 4,
    crownHeight: 20.5,
    crownTiers: 5,
    crownIrregularity: 0.18,
    crownLobes: 0,
    crownGaps: 0.08,
    leafClump: 0.2,
    leader: true,
    attractionPoints: 1400,
    segmentLength: 0.35,
    killDistance: 0.7,
    influenceDistance: 2.0,
    tropism: [0, -0.28, 0],
    jitter: 0.12,
    radiusExponent: 2.1,
    baseRadius: 0.36,
    tipRadius: 0.01,
    radialSegments: 9,
    leafShape: 'needle',
    leafStyle: 'spruce',
    leafSize: 1.2,
    leafDensity: 2.4,
    leafDepth: 8,
    leafTranslucency: 0.16,
    barkColor: '#4b3a2f',
    barkStyle: 'plated',
    leafColor: '#2b4a2b',
    leafColorVariation: 0.1,
    spacing: 5
  }),
  pine: p({
    height: 19,
    trunkHeight: 8.5,
    crownShape: 'umbrella',
    crownRadius: 4.8,
    crownHeight: 10.5,
    crownLobes: 4,
    crownTiers: 3,
    attractionPoints: 1400,
    tropism: [0, 0.12, 0],
    jitter: 0.34,
    trunkLean: 0.14,
    baseRadius: 0.38,
    leafShape: 'needle',
    leafStyle: 'pine',
    leafSize: 1.15,
    leafDensity: 2.6,
    leafDepth: 5,
    leafTranslucency: 0.16,
    barkColor: '#7a4f35',
    barkContrast: 0.8,
    barkStyle: 'plated',
    leafColor: '#3c5a2c',
    spacing: 7,
    segmentLength: 0.35,
    killDistance: 0.7,
    influenceDistance: 2.5
  }),
  fir: p({
    height: 20,
    trunkHeight: 1.2,
    crownShape: 'cone',
    crownRadius: 3.4,
    crownHeight: 18.8,
    crownTiers: 5,
    leader: true,
    attractionPoints: 1300,
    segmentLength: 0.33,
    killDistance: 0.66,
    influenceDistance: 1.9,
    tropism: [0, -0.1, 0],
    jitter: 0.08,
    radiusExponent: 2.1,
    baseRadius: 0.32,
    tipRadius: 0.01,
    radialSegments: 9,
    leafShape: 'needle',
    leafStyle: 'spruce',
    leafSize: 1.1,
    leafDensity: 2.5,
    leafDepth: 9,
    leafTranslucency: 0.16,
    barkColor: '#5b5149',
    barkContrast: 0.35,
    barkStyle: 'plated',
    leafColor: '#264238',
    leafColorVariation: 0.08,
    spacing: 4.5
  }),
  redwood: p({
    height: 48,
    trunkHeight: 13,
    crownShape: 'column',
    crownRadius: 5.2,
    crownHeight: 35,
    crownLobes: 3,
    crownTiers: 7,
    leader: true,
    attractionPoints: 2800,
    segmentLength: 0.6,
    killDistance: 1.2,
    influenceDistance: 3.2,
    tropism: [0, -0.18, 0],
    jitter: 0.18,
    radiusExponent: 2,
    baseRadius: 1.5,
    tipRadius: 0.015,
    rootFlare: 0.55,
    radialSegments: 14,
    leafShape: 'needle',
    leafStyle: 'redwood',
    leafSize: 1.75,
    leafDensity: 2.4,
    leafDepth: 6,
    leafTranslucency: 0.18,
    barkColor: '#7b3f2a',
    barkContrast: 0.9,
    barkStyle: 'fibrous',
    leafColor: '#33502d',
    spacing: 14
  }),
  acacia: p({
    height: 8,
    trunkHeight: 3,
    crownShape: 'umbrella',
    crownRadius: 6.5,
    crownHeight: 2.4,
    crownLobes: 4,
    crownTiers: 2,
    attractionPoints: 1200,
    segmentLength: 0.35,
    killDistance: 0.7,
    influenceDistance: 3.5,
    tropism: [0, 0.1, 0],
    jitter: 0.35,
    trunkLean: 0.15,
    baseRadius: 0.27,
    radiusExponent: 2.1,
    leafStyle: 'acacia',
    leafSize: 0.72,
    leafDensity: 3.0,
    leafDepth: 3,
    barkColor: '#4a3e33',
    leafColor: '#69803a',
    spacing: 22
  }),
  baobab: p({
    height: 16,
    trunkHeight: 9.5,
    crownShape: 'umbrella',
    crownRadius: 7.2,
    crownHeight: 6.2,
    crownLobes: 4,
    crownTiers: 2,
    trunkBulge: 0.38,
    attractionPoints: 450,
    segmentLength: 0.6,
    killDistance: 1.2,
    influenceDistance: 5,
    tropism: [0, 0.22, 0],
    jitter: 0.36,
    trunkLean: 0.08,
    radiusExponent: 1.55,
    baseRadius: 1.7,
    tipRadius: 0.06,
    rootFlare: 0.25,
    radialSegments: 12,
    leafStyle: 'acacia',
    leafSize: 0.85,
    leafDensity: 2.3,
    leafDepth: 3,
    barkColor: '#9a8b7a',
    barkContrast: 0.3,
    barkStyle: 'smooth',
    leafColor: '#5d7a2f',
    spacing: 30
  }),
  palm: p({
    kind: 'palm',
    height: 10,
    baseRadius: 0.2,
    trunkLean: 0.3,
    radialSegments: 8,
    leafShape: 'palm',
    leafSize: 4.6,
    leafDensity: 14,
    barkColor: '#8a7560',
    barkContrast: 0.5,
    barkStyle: 'ringed',
    leafColor: '#4f7a2a',
    spacing: 7
  }),
  jungleEmergent: p({
    height: 42,
    trunkHeight: 27,
    crownShape: 'umbrella',
    crownRadius: 11.5,
    crownHeight: 14,
    crownLobes: 5,
    crownTiers: 2,
    attractionPoints: 2800,
    segmentLength: 0.6,
    killDistance: 1.2,
    influenceDistance: 5.2,
    tropism: [0, 0.12, 0],
    jitter: 0.28,
    baseRadius: 1.0,
    rootFlare: 0.5,
    buttress: 0.9,
    radialSegments: 14,
    leafSize: 1.1,
    leafDensity: 1.6,
    leafDepth: 2,
    barkColor: '#8d8270',
    barkContrast: 0.35,
    barkStyle: 'smooth',
    leafColor: '#3e6a25',
    spacing: 18
  }),
  olive: p({
    height: 6,
    trunkHeight: 1.3,
    crownRadius: 3.6,
    crownHeight: 4.5,
    crownLobes: 3,
    attractionPoints: 900,
    segmentLength: 0.25,
    killDistance: 0.5,
    influenceDistance: 1.8,
    jitter: 0.65,
    trunkLean: 0.35,
    stems: 2,
    radiusExponent: 2.1,
    baseRadius: 0.32,
    leafStyle: 'olive',
    leafSize: 0.45,
    leafDensity: 2.3,
    barkColor: '#6b6359',
    barkContrast: 0.85,
    leafColor: '#7b8a5b',
    leafColorVariation: 0.1,
    spacing: 8
  }),
  cypress: p({
    height: 22,
    trunkHeight: 4.2,
    crownShape: 'flame',
    crownRadius: 1.85,
    crownHeight: 17.8,
    crownIrregularity: 0.14,
    crownLobes: 0,
    crownGaps: 0.0,
    leafClump: 0.15,
    leader: true,
    attractionPoints: 1100,
    segmentLength: 0.3,
    killDistance: 0.52,
    influenceDistance: 1.3,
    tropism: [0, 0.68, 0],
    jitter: 0.14,
    radiusExponent: 2.7,
    baseRadius: 0.52,
    tipRadius: 0.008,
    rootFlare: 0.78,
    buttress: 0.65,
    radialSegments: 16,
    leafShape: 'cypress',
    leafSize: 0.82,
    leafDensity: 4.2,
    leafDepth: 8,
    leafTranslucency: 0.18,
    barkColor: '#736457',
    barkContrast: 0.65,
    barkStyle: 'fibrous',
    leafColor: '#3d5d2f',
    leafColorVariation: 0.14,
    spacing: 8
  }),
  mangrove: p({
    height: 7,
    trunkHeight: 2.6,
    crownShape: 'hemisphere',
    crownRadius: 4,
    crownHeight: 4.4,
    attractionPoints: 900,
    segmentLength: 0.3,
    killDistance: 0.6,
    influenceDistance: 2.2,
    jitter: 0.35,
    baseRadius: 0.2,
    propRoots: 11,
    leafSize: 0.5,
    leafDensity: 1.8,
    barkColor: '#5e5248',
    leafColor: '#3d5f2a',
    spacing: 6
  }),
  deadSnag: p({
    height: 12,
    trunkHeight: 5,
    crownRadius: 3,
    crownHeight: 7,
    attractionPoints: 90,
    segmentLength: 0.55,
    killDistance: 1.1,
    influenceDistance: 3,
    jitter: 0.55,
    baseRadius: 0.35,
    tipRadius: 0.035,
    leafShape: 'none',
    leafDensity: 0,
    barkColor: '#8f877c',
    barkContrast: 0.7,
    spacing: 25
  }),
  cactus: p({
    kind: 'cactus',
    height: 6,
    baseRadius: 0.28,
    stems: 3,
    radialSegments: 20,
    leafShape: 'none',
    leafDensity: 0,
    barkColor: '#4f6b3a',
    barkContrast: 0.3,
    spacing: 10
  }),
  shrub: p({
    height: 1.8,
    trunkHeight: 0.15,
    crownShape: 'hemisphere',
    crownRadius: 1.4,
    crownHeight: 1.65,
    attractionPoints: 500,
    segmentLength: 0.12,
    killDistance: 0.24,
    influenceDistance: 0.7,
    stems: 4,
    trunkLean: 0.5,
    baseRadius: 0.05,
    tipRadius: 0.005,
    rootFlare: 0,
    radialSegments: 5,
    leafSize: 0.38,
    leafDensity: 2.2,
    leafDepth: 3,
    leafColor: '#4d6b2a',
    spacing: 3
  }),
  dwarfShrub: p({
    height: 0.5,
    trunkHeight: 0.04,
    crownShape: 'hemisphere',
    crownRadius: 0.6,
    crownHeight: 0.46,
    attractionPoints: 300,
    segmentLength: 0.05,
    killDistance: 0.1,
    influenceDistance: 0.3,
    stems: 5,
    trunkLean: 0.8,
    jitter: 0.4,
    baseRadius: 0.02,
    tipRadius: 0.003,
    rootFlare: 0,
    radialSegments: 4,
    leafSize: 0.16,
    leafDensity: 2.2,
    leafDepth: 3,
    leafColor: '#5e6e35',
    barkColor: '#4a3a30',
    spacing: 1.2
  }),
  thornShrub: p({
    height: 2.2,
    trunkHeight: 0.3,
    crownShape: 'vase',
    crownRadius: 1.6,
    crownHeight: 1.9,
    attractionPoints: 400,
    segmentLength: 0.14,
    killDistance: 0.28,
    influenceDistance: 0.9,
    stems: 3,
    trunkLean: 0.4,
    jitter: 0.6,
    baseRadius: 0.06,
    tipRadius: 0.006,
    rootFlare: 0,
    radialSegments: 5,
    leafSize: 0.26,
    leafDensity: 0.9,
    leafDepth: 2,
    barkColor: '#5b4a3d',
    leafColor: '#6b7a3a',
    spacing: 4
  }),
  fern: p({
    kind: 'fern',
    height: 0.9,
    baseRadius: 0.012,
    radialSegments: 4,
    leafShape: 'fern',
    leafSize: 1.0,
    leafDensity: 9,
    barkColor: '#4a5a2a',
    leafColor: '#4a7a2c',
    spacing: 1.6
  }),
  reed: p({
    kind: 'reed',
    height: 2.2,
    baseRadius: 0.01,
    stems: 12,
    radialSegments: 4,
    leafShape: 'blade',
    leafSize: 1.4,
    leafDensity: 2,
    barkColor: '#8a7a50',
    leafColor: '#7a8a45',
    spacing: 0.9,
    leanVariation: 0.15
  }),
  apple: p({
    height: 5.8,
    trunkHeight: 1.65,
    crownShape: 'hemisphere',
    crownRadius: 3.4,
    crownHeight: 3.9,
    crownIrregularity: 0.58,
    crownLobes: 6,
    crownGaps: 0.42,
    scaffoldBranches: 5,
    scaffoldSpread: 0.7,
    scaffoldAngle: 0.3,
    leafClump: 0.62,
    attractionPoints: 1750,
    segmentLength: 0.22,
    killDistance: 0.44,
    influenceDistance: 1.85,
    jitter: 0.54,
    trunkLean: 0.16,
    tropism: [0, 0.02, 0],
    radiusExponent: 1.98,
    baseRadius: 0.24,
    tipRadius: 0.007,
    rootFlare: 0.45,
    buttress: 0.14,
    radialSegments: 10,
    leafShape: 'apple',
    leafSize: 0.6,
    leafDensity: 3.5,
    leafDepth: 4,
    leafTranslucency: 0.26,
    barkColor: '#5c493a',
    barkContrast: 0.74,
    barkStyle: 'furrowed',
    leafColor: '#4a7029',
    leafColorVariation: 0.22,
    fruit: 0.48,
    fruitSize: 0.095,
    fruitColors: ['#b3261e', '#c8412a', '#a51d2d', '#d9a23a', '#9fb33a'],
    spacing: 6,
    scaleRange: [0.85, 1.15]
  }),
  berryBush: p({
    height: 1.4,
    trunkHeight: 0.1,
    crownShape: 'hemisphere',
    crownRadius: 1.1,
    crownHeight: 1.3,
    attractionPoints: 420,
    segmentLength: 0.1,
    killDistance: 0.2,
    influenceDistance: 0.6,
    stems: 5,
    trunkLean: 0.5,
    jitter: 0.35,
    baseRadius: 0.035,
    tipRadius: 0.004,
    rootFlare: 0,
    radialSegments: 4,
    leafSize: 0.3,
    leafDensity: 2.4,
    leafDepth: 3,
    barkColor: '#4e3d33',
    leafColor: '#3f6a2a',
    fruit: 0.7,
    fruitSize: 0.03,
    fruitColors: ['#c0182a', '#a3142a', '#2a1f5c'],
    spacing: 2.2,
    scaleRange: [0.7, 1.3]
  }),
  flowers: p({
    kind: 'flowers',
    height: 0.45,
    stems: 7,
    baseRadius: 0.004,
    radialSegments: 3,
    leafShape: 'blade',
    leafSize: 0.25,
    leafDensity: 2,
    barkColor: '#4d7a2e',
    leafColor: '#4d7a2e',
    fruit: 0.9,
    fruitSize: 0.06,
    fruitColors: ['#f2d43a', '#ecebf2', '#d9467a', '#8a5cd6', '#f08a2c', '#e23b3b'],
    spacing: 0.6,
    scaleRange: [0.7, 1.3],
    hueVariation: 0.15,
    leanVariation: 0.1
  }),
  tallGrassTuft: p({
    kind: 'tuft',
    height: 0.9,
    baseRadius: 0.01,
    leafShape: 'blade',
    leafSize: 0.9,
    leafDensity: 22,
    barkColor: '#6d7a3a',
    leafColor: '#7d8f45',
    leafColorVariation: 0.2,
    spacing: 0.7,
    scaleRange: [0.6, 1.3],
    hueVariation: 0.12,
    leanVariation: 0.1
  }),
  succulent: p({
    kind: 'succulent',
    height: 0.3,
    baseRadius: 0.03,
    radialSegments: 6,
    leafShape: 'none',
    leafSize: 0.24,
    leafDensity: 18,
    barkColor: '#6f9a7a',
    barkContrast: 0.15,
    spacing: 0.8,
    scaleRange: [0.6, 1.4],
    hueVariation: 0.15
  }),
  bamboo: p({
    kind: 'bamboo',
    height: 9,
    stems: 14,
    baseRadius: 0.05,
    radialSegments: 7,
    leafShape: 'blade',
    leafSize: 0.32,
    leafDensity: 5,
    barkColor: '#7f9a3e',
    barkContrast: 0.2,
    barkStyle: 'ringed',
    leafColor: '#5f8a35',
    spacing: 4,
    scaleRange: [0.75, 1.15],
    leanVariation: 0.05
  }),
  lilyPad: p({
    kind: 'lilyPad',
    height: 0.05,
    leafShape: 'none',
    leafSize: 0.35,
    leafDensity: 5,
    barkColor: '#3f6b2a',
    barkContrast: 0.15,
    fruit: 0.3,
    fruitSize: 0.12,
    fruitColors: ['#f4f1ee', '#f2b6c8', '#f7e27a'],
    spacing: 1.2,
    scaleRange: [0.7, 1.4],
    leanVariation: 0
  }),
  sagebrush: p({
    height: 0.95,
    trunkHeight: 0.14,
    crownShape: 'hemisphere',
    crownRadius: 0.72,
    crownHeight: 0.82,
    crownIrregularity: 0.55,
    crownLobes: 5,
    crownGaps: 0.35,
    leafClump: 0.55,
    attractionPoints: 360,
    segmentLength: 0.075,
    killDistance: 0.15,
    influenceDistance: 0.52,
    iterations: 120,
    tropism: [0, 0.06, 0],
    jitter: 0.62,
    stems: 3,
    trunkLean: 0.55,
    radiusExponent: 2.0,
    baseRadius: 0.042,
    tipRadius: 0.004,
    rootFlare: 0.25,
    radialSegments: 6,
    leafShape: 'broad',
    leafStyle: 'olive',
    leafSize: 0.22,
    leafDensity: 2.6,
    leafDepth: 3,
    barkColor: '#8b8378',
    barkContrast: 0.38,
    barkStyle: 'fibrous',
    leafColor: '#8d9e85',
    leafColorVariation: 0.14,
    leafTranslucency: 0.18,
    spacing: 1.8,
    scaleRange: [0.75, 1.25],
    hueVariation: 0.06,
    saturationVariation: 0.1,
    leanVariation: 0.08
  }),
  rabbitbrush: p({
    height: 1.05,
    trunkHeight: 0.1,
    crownShape: 'hemisphere',
    crownRadius: 0.78,
    crownHeight: 0.95,
    crownIrregularity: 0.38,
    crownLobes: 6,
    crownGaps: 0.2,
    leafClump: 0.4,
    attractionPoints: 420,
    segmentLength: 0.08,
    killDistance: 0.16,
    influenceDistance: 0.55,
    iterations: 120,
    tropism: [0, 0.14, 0],
    jitter: 0.34,
    stems: 5,
    trunkLean: 0.45,
    radiusExponent: 2.1,
    baseRadius: 0.044,
    tipRadius: 0.003,
    rootFlare: 0,
    radialSegments: 5,
    leafShape: 'broad',
    leafStyle: 'acacia',
    leafSize: 0.24,
    leafDensity: 2.8,
    leafDepth: 3,
    barkColor: '#787363',
    barkContrast: 0.45,
    barkStyle: 'fibrous',
    leafColor: '#9ea550',
    leafColorVariation: 0.24,
    leafTranslucency: 0.2,
    spacing: 2.0,
    scaleRange: [0.75, 1.25],
    hueVariation: 0.12,
    saturationVariation: 0.14,
    leanVariation: 0.06
  }),
  creosote: p({
    height: 1.45,
    trunkHeight: 0.18,
    crownShape: 'vase',
    crownRadius: 1.05,
    crownHeight: 1.28,
    crownIrregularity: 0.48,
    crownLobes: 5,
    crownGaps: 0.55,
    leafClump: 0.62,
    attractionPoints: 300,
    segmentLength: 0.12,
    killDistance: 0.24,
    influenceDistance: 0.85,
    iterations: 120,
    tropism: [0, 0.28, 0],
    jitter: 0.36,
    stems: 6,
    trunkLean: 0.52,
    radiusExponent: 2.15,
    baseRadius: 0.036,
    tipRadius: 0.004,
    rootFlare: 0,
    radialSegments: 5,
    leafShape: 'broad',
    leafStyle: 'acacia',
    leafSize: 0.24,
    leafDensity: 1.35,
    leafDepth: 2,
    barkColor: '#786e60',
    barkContrast: 0.36,
    barkStyle: 'furrowed',
    leafColor: '#5a6b2c',
    leafColorVariation: 0.16,
    leafTranslucency: 0.16,
    spacing: 3.5,
    scaleRange: [0.78, 1.24],
    hueVariation: 0.08,
    saturationVariation: 0.1,
    leanVariation: 0.07
  }),
  yucca: p({
    kind: 'palm',
    height: 0.98,
    trunkHeight: 0.25,
    baseRadius: 0.055,
    trunkLean: 0.14,
    radialSegments: 8,
    leafShape: 'blade',
    leafSize: 0.65,
    leafDensity: 34,
    barkColor: '#8d7f6a',
    barkContrast: 0.35,
    barkStyle: 'fibrous',
    leafColor: '#7a9440',
    leafColorVariation: 0.18,
    leafTranslucency: 0.16,
    spacing: 2.4,
    scaleRange: [0.78, 1.25],
    hueVariation: 0.08,
    saturationVariation: 0.12,
    leanVariation: 0.06
  }),
  savannahGrass: p({
    kind: 'tuft',
    height: 0.96,
    baseRadius: 0.012,
    leafShape: 'blade',
    leafSize: 1.04,
    leafDensity: 26,
    barkColor: '#8d7c46',
    leafColor: '#9e9346',
    leafColorVariation: 0.22,
    leafTranslucency: 0.32,
    spacing: 0.8,
    scaleRange: [0.75, 1.2],
    hueVariation: 0.12,
    saturationVariation: 0.14,
    leanVariation: 0.1
  }),
  bunchgrass: p({
    kind: 'tuft',
    height: 0.58,
    baseRadius: 0.008,
    leafShape: 'blade',
    leafSize: 1.05,
    leafDensity: 18,
    barkColor: '#7d7b58',
    leafColor: '#94996b',
    leafColorVariation: 0.22,
    leafTranslucency: 0.24,
    spacing: 0.65,
    scaleRange: [0.7, 1.25],
    hueVariation: 0.1,
    saturationVariation: 0.12,
    leanVariation: 0.1
  }),
  juniper: p({
    height: 4.1,
    trunkHeight: 0.95,
    crownShape: 'hemisphere',
    crownRadius: 2.2,
    crownHeight: 3.2,
    crownIrregularity: 0.6,
    crownLobes: 6,
    crownGaps: 0.38,
    scaffoldBranches: 4,
    scaffoldSpread: 0.65,
    scaffoldAngle: 0.55,
    leafClump: 0.6,
    attractionPoints: 950,
    segmentLength: 0.18,
    killDistance: 0.36,
    influenceDistance: 1.35,
    tropism: [0, 0.08, 0],
    jitter: 0.56,
    trunkLean: 0.28,
    radiusExponent: 2.0,
    baseRadius: 0.21,
    tipRadius: 0.008,
    rootFlare: 0.45,
    radialSegments: 9,
    leafShape: 'broad',
    leafStyle: 'redwood',
    leafSize: 0.52,
    leafDensity: 3.0,
    leafDepth: 3,
    barkColor: '#8a7364',
    barkContrast: 0.45,
    barkStyle: 'fibrous',
    leafColor: '#4c6d5c',
    leafColorVariation: 0.18,
    leafTranslucency: 0.16,
    spacing: 6,
    scaleRange: [0.78, 1.22],
    hueVariation: 0.08,
    saturationVariation: 0.1,
    leanVariation: 0.06
  }),
  pinyon: p({
    height: 4.8,
    trunkHeight: 1.3,
    crownShape: 'hemisphere',
    crownRadius: 2.7,
    crownHeight: 3.5,
    crownTiers: 2,
    crownIrregularity: 0.52,
    crownLobes: 5,
    crownGaps: 0.34,
    scaffoldBranches: 4,
    scaffoldSpread: 0.68,
    scaffoldAngle: 0.48,
    leafClump: 0.5,
    attractionPoints: 850,
    segmentLength: 0.2,
    killDistance: 0.4,
    influenceDistance: 1.6,
    tropism: [0, 0.1, 0],
    jitter: 0.42,
    trunkLean: 0.18,
    radiusExponent: 2.05,
    baseRadius: 0.23,
    tipRadius: 0.009,
    rootFlare: 0.4,
    radialSegments: 9,
    leafShape: 'needle',
    leafStyle: 'pine',
    leafSize: 0.72,
    leafDensity: 2.1,
    leafDepth: 3,
    barkColor: '#7a6454',
    barkContrast: 0.45,
    barkStyle: 'plated',
    leafColor: '#3f5f34',
    leafColorVariation: 0.16,
    leafTranslucency: 0.16,
    spacing: 6.5,
    scaleRange: [0.78, 1.22],
    hueVariation: 0.07,
    saturationVariation: 0.1,
    leanVariation: 0.04
  }),
  scrubOak: p({
    height: 3.5,
    trunkHeight: 0.65,
    crownShape: 'hemisphere',
    crownRadius: 2.3,
    crownHeight: 2.85,
    crownIrregularity: 0.55,
    crownLobes: 6,
    crownGaps: 0.36,
    leafClump: 0.5,
    attractionPoints: 1100,
    segmentLength: 0.17,
    killDistance: 0.34,
    influenceDistance: 1.3,
    tropism: [0, 0.08, 0],
    jitter: 0.46,
    stems: 3,
    trunkLean: 0.38,
    radiusExponent: 2.0,
    baseRadius: 0.13,
    tipRadius: 0.007,
    rootFlare: 0.25,
    radialSegments: 8,
    leafShape: 'oak',
    leafStyle: 'oak',
    leafSize: 0.55,
    leafDensity: 2.8,
    leafDepth: 4,
    barkColor: '#736c63',
    barkContrast: 0.72,
    barkStyle: 'furrowed',
    leafColor: '#5d742b',
    leafColorVariation: 0.24,
    leafTranslucency: 0.24,
    spacing: 4.5,
    scaleRange: [0.75, 1.25],
    hueVariation: 0.1,
    saturationVariation: 0.14,
    leanVariation: 0.06
  }),
  cottonwood: p({
    height: 10.5,
    trunkHeight: 2.6,
    crownShape: 'ellipsoid',
    crownRadius: 5.0,
    crownHeight: 7.9,
    crownIrregularity: 0.48,
    crownLobes: 6,
    crownGaps: 0.34,
    scaffoldBranches: 5,
    scaffoldSpread: 0.66,
    scaffoldAngle: 0.52,
    leafClump: 0.48,
    attractionPoints: 1750,
    segmentLength: 0.28,
    killDistance: 0.56,
    influenceDistance: 2.2,
    tropism: [0, 0.06, 0],
    jitter: 0.3,
    trunkLean: 0.12,
    radiusExponent: 2.05,
    baseRadius: 0.38,
    tipRadius: 0.011,
    rootFlare: 0.5,
    buttress: 0.15,
    radialSegments: 11,
    leafShape: 'birch',
    leafStyle: 'birch',
    leafSize: 0.78,
    leafDensity: 3.2,
    leafDepth: 4,
    barkColor: '#847d73',
    barkContrast: 0.85,
    barkStyle: 'furrowed',
    leafColor: '#6d8f2d',
    leafColorVariation: 0.25,
    leafTranslucency: 0.32,
    spacing: 9,
    scaleRange: [0.78, 1.24],
    hueVariation: 0.1,
    saturationVariation: 0.14,
    leanVariation: 0.04
  }),
  // Forest floor and understory (common 125). Deadwood: `trunkHeight` is the log's length, `age` its decay.
  deadfall: p({
    kind: 'log',
    height: 0.55,
    trunkHeight: 7,
    baseRadius: 0.3,
    stems: 1,
    age: 0.55,
    radialSegments: 9,
    leafShape: 'none',
    leafDensity: 0,
    leafColor: '#55702c',
    barkColor: '#5b4b3d',
    barkContrast: 0.7,
    fruit: 0.5,
    fruitSize: 0.16,
    fruitColors: ['#c9a46b', '#8a5a32', '#ddd0b0'],
    spacing: 9,
    scaleRange: [0.6, 1.3],
    hueVariation: 0.03,
    leanVariation: 0,
    densityVariation: 0
  }),
  stump: p({
    kind: 'stump',
    height: 0.6,
    baseRadius: 0.3,
    rootFlare: 0.55,
    jitter: 0.5,
    age: 0.4,
    radialSegments: 10,
    leafShape: 'none',
    leafDensity: 0,
    leafColor: '#55702c',
    barkColor: '#54463a',
    barkContrast: 0.75,
    fruit: 0.7,
    fruitSize: 0.14,
    fruitColors: ['#c9a46b', '#8a5a32', '#ddd0b0'],
    spacing: 8,
    scaleRange: [0.7, 1.4],
    hueVariation: 0.03,
    leanVariation: 0,
    densityVariation: 0
  }),
  fungi: p({
    kind: 'fungi',
    height: 0.12,
    crownRadius: 0.12,
    stems: 6,
    leafShape: 'none',
    leafDensity: 0,
    barkColor: '#e3d8c2',
    barkContrast: 0.15,
    barkStyle: 'smooth',
    fruit: 1,
    fruitSize: 0.08,
    fruitColors: ['#a8642c', '#8b5a2b', '#c49a62', '#b0291d'],
    spacing: 1.5,
    scaleRange: [0.6, 1.4],
    hueVariation: 0.04,
    leanVariation: 0.05,
    densityVariation: 0
  }),
  forestHerb: p({
    kind: 'herb',
    height: 0.15,
    trunkHeight: 0.13,
    baseRadius: 0.004,
    radialSegments: 3,
    leafShape: 'blade',
    leafSize: 0.22,
    leafDensity: 9,
    leafColor: '#4c7a2c',
    leafColorVariation: 0.12,
    barkColor: '#5f7d36',
    spacing: 0.9,
    scaleRange: [0.7, 1.3],
    leanVariation: 0.05
  }),
  hazel: p({
    height: 4.5,
    trunkHeight: 0.5,
    crownShape: 'vase',
    crownRadius: 2.3,
    crownHeight: 4.1,
    crownLobes: 4,
    stems: 7,
    trunkLean: 0.32,
    attractionPoints: 900,
    segmentLength: 0.22,
    killDistance: 0.42,
    influenceDistance: 1.3,
    tropism: [0, 0.14, 0],
    jitter: 0.25,
    baseRadius: 0.05,
    tipRadius: 0.006,
    rootFlare: 0,
    radialSegments: 5,
    leafSize: 0.45,
    leafDensity: 2.2,
    leafDepth: 3,
    leafColor: '#4e7330',
    barkColor: '#7a6552',
    barkContrast: 0.25,
    barkStyle: 'smooth',
    spacing: 4,
    scaleRange: [0.7, 1.2]
  }),
  rhododendron: p({
    height: 2.6,
    trunkHeight: 0.25,
    crownShape: 'hemisphere',
    crownRadius: 1.8,
    crownHeight: 2.35,
    stems: 5,
    trunkLean: 0.5,
    attractionPoints: 520,
    segmentLength: 0.16,
    killDistance: 0.3,
    influenceDistance: 0.9,
    jitter: 0.35,
    baseRadius: 0.05,
    tipRadius: 0.006,
    rootFlare: 0,
    radialSegments: 5,
    leafSize: 0.4,
    leafDensity: 2.6,
    leafDepth: 3,
    leafColor: '#2f5424',
    leafColorVariation: 0.1,
    barkColor: '#5a4a3f',
    fruit: 0.3,
    fruitSize: 0.13,
    fruitColors: ['#c2417a', '#a33d8f', '#d96aa0'],
    spacing: 3.2,
    scaleRange: [0.7, 1.25]
  }),
  bilberry: p({
    height: 0.35,
    trunkHeight: 0.02,
    crownShape: 'hemisphere',
    crownRadius: 0.45,
    crownHeight: 0.33,
    stems: 6,
    trunkLean: 0.6,
    attractionPoints: 140,
    segmentLength: 0.035,
    killDistance: 0.07,
    influenceDistance: 0.22,
    jitter: 0.35,
    baseRadius: 0.012,
    tipRadius: 0.002,
    rootFlare: 0,
    radialSegments: 3,
    leafSize: 0.1,
    leafDensity: 2.4,
    leafDepth: 3,
    leafColor: '#4f7a2c',
    barkColor: '#4b6a2f',
    fruit: 0.5,
    fruitSize: 0.012,
    fruitColors: ['#24264f', '#2c2f63', '#1c1d3a'],
    spacing: 0.9,
    scaleRange: [0.7, 1.3]
  }),
  treeFern: p({
    kind: 'palm',
    height: 4.2,
    baseRadius: 0.13,
    trunkLean: 0.12,
    radialSegments: 8,
    leafShape: 'fern',
    leafSize: 2.4,
    leafDensity: 14,
    leafColor: '#3f7a2a',
    barkColor: '#4a3a2c',
    barkContrast: 0.8,
    barkStyle: 'fibrous',
    spacing: 4.5,
    scaleRange: [0.7, 1.3]
  }),
  tropicalHerb: p({
    kind: 'herb',
    height: 1.0,
    trunkHeight: 1.1,
    baseRadius: 0.018,
    radialSegments: 3,
    leafShape: 'blade',
    leafSize: 0.9,
    leafDensity: 7,
    leafColor: '#2f6b24',
    leafColorVariation: 0.1,
    barkColor: '#4d7a2e',
    spacing: 2.2,
    scaleRange: [0.7, 1.3],
    leanVariation: 0.05
  }),
  understoryPalm: p({
    kind: 'palm',
    height: 2.2,
    baseRadius: 0.035,
    trunkLean: 0.25,
    radialSegments: 6,
    leafShape: 'palm',
    leafSize: 1.3,
    leafDensity: 9,
    leafColor: '#2f6a26',
    barkColor: '#5a6b3a',
    barkStyle: 'ringed',
    spacing: 2.6,
    scaleRange: [0.7, 1.3]
  }),
  // Edge and hedgerow (common 126): arching bramble canes with blackberries; hawthorn, a gnarled small tree with haws.
  bramble: p({
    height: 1.3,
    trunkHeight: 0.05,
    crownShape: 'hemisphere',
    crownRadius: 1.5,
    crownHeight: 1.25,
    stems: 7,
    trunkLean: 0.9,
    tropism: [0, -0.18, 0],
    pendulous: 0.6,
    attractionPoints: 420,
    segmentLength: 0.12,
    killDistance: 0.24,
    influenceDistance: 0.7,
    jitter: 0.4,
    baseRadius: 0.02,
    tipRadius: 0.004,
    rootFlare: 0,
    radialSegments: 4,
    leafSize: 0.28,
    leafDensity: 2.2,
    leafDepth: 3,
    leafColor: '#3d5f2a',
    barkColor: '#6a3f3a',
    barkContrast: 0.2,
    barkStyle: 'smooth',
    fruit: 0.35,
    fruitSize: 0.022,
    fruitColors: ['#1c1424', '#2a1424', '#8a1a2a'],
    spacing: 2.4,
    scaleRange: [0.7, 1.3]
  }),
  hawthorn: p({
    height: 5,
    trunkHeight: 1,
    crownShape: 'sphere',
    crownRadius: 2.4,
    crownHeight: 3.8,
    crownIrregularity: 0.55,
    crownLobes: 4,
    scaffoldBranches: 4,
    scaffoldSpread: 0.6,
    scaffoldAngle: 0.5,
    stems: 2,
    trunkLean: 0.25,
    attractionPoints: 1000,
    segmentLength: 0.18,
    killDistance: 0.34,
    influenceDistance: 1.3,
    jitter: 0.55,
    baseRadius: 0.12,
    tipRadius: 0.005,
    rootFlare: 0.2,
    radialSegments: 6,
    leafShape: 'oak',
    leafSize: 0.32,
    leafDensity: 2.6,
    leafDepth: 3,
    leafColor: '#3f6526',
    barkColor: '#5d544b',
    barkContrast: 0.5,
    fruit: 0.08,
    fruitSize: 0.02,
    fruitColors: ['#a8161c', '#c0262a', '#8c1418'],
    spacing: 4.5,
    scaleRange: [0.75, 1.2]
  }),
  // Clearings and corridors: bracken (a tall, upright fern), fireweed (magenta spikes), gorse (spiny, yellow-flowered).
  bracken: p({
    kind: 'fern',
    height: 1.4,
    baseRadius: 0.012,
    radialSegments: 4,
    leafShape: 'fern',
    leafSize: 1.15,
    leafDensity: 7,
    barkColor: '#5a5a2a',
    leafColor: '#5b7f2e',
    leafColorVariation: 0.18,
    spacing: 1.4,
    scaleRange: [0.7, 1.3]
  }),
  fireweed: p({
    kind: 'flowers',
    height: 1.2,
    stems: 6,
    baseRadius: 0.006,
    radialSegments: 3,
    leafShape: 'blade',
    leafSize: 0.3,
    leafDensity: 3,
    barkColor: '#6a4a3a',
    leafColor: '#3f6a2a',
    fruit: 1,
    fruitSize: 0.07,
    fruitColors: ['#c2337a', '#d9479a', '#b0306e'],
    spacing: 0.9,
    scaleRange: [0.75, 1.25],
    leanVariation: 0.06
  }),
  gorse: p({
    height: 1.5,
    trunkHeight: 0.05,
    crownShape: 'hemisphere',
    crownRadius: 1.1,
    crownHeight: 1.4,
    stems: 6,
    trunkLean: 0.4,
    attractionPoints: 460,
    segmentLength: 0.1,
    killDistance: 0.2,
    influenceDistance: 0.6,
    jitter: 0.45,
    baseRadius: 0.03,
    tipRadius: 0.004,
    rootFlare: 0,
    radialSegments: 4,
    leafShape: 'needle',
    leafSize: 0.2,
    leafDensity: 2.6,
    leafDepth: 4,
    leafColor: '#3c5a22',
    barkColor: '#5a4a35',
    fruit: 0.15,
    fruitSize: 0.018,
    fruitColors: ['#f2c418', '#e8b310', '#f7d43a'],
    spacing: 2.2,
    scaleRange: [0.7, 1.3]
  }),
  // Riparian: willow (multi-stemmed, weeping tips, silvery leaves), alder (dark, with a leader), sedge tussocks.
  willow: p({
    height: 9,
    trunkHeight: 1.6,
    crownShape: 'sphere',
    crownRadius: 4.2,
    crownHeight: 7,
    crownIrregularity: 0.5,
    scaffoldBranches: 5,
    scaffoldSpread: 0.65,
    scaffoldAngle: 0.75,
    pendulous: 0.75,
    stems: 2,
    trunkLean: 0.22,
    attractionPoints: 1900,
    segmentLength: 0.3,
    killDistance: 0.55,
    influenceDistance: 2.1,
    tropism: [0, 0.02, 0],
    jitter: 0.3,
    baseRadius: 0.3,
    tipRadius: 0.01,
    rootFlare: 0.4,
    radialSegments: 9,
    leafShape: 'birch',
    leafStyle: 'birch',
    leafSize: 0.6,
    leafDensity: 2.6,
    leafDepth: 4,
    leafColor: '#6c8a45',
    leafColorVariation: 0.15,
    barkColor: '#5e5246',
    barkContrast: 0.7,
    spacing: 7,
    scaleRange: [0.7, 1.15]
  }),
  alder: p({
    height: 14,
    trunkHeight: 3,
    crownShape: 'ellipsoid',
    crownRadius: 3.6,
    crownHeight: 11,
    crownLobes: 5,
    leader: true,
    attractionPoints: 1900,
    segmentLength: 0.32,
    killDistance: 0.6,
    influenceDistance: 2.3,
    tropism: [0, 0.05, 0],
    baseRadius: 0.28,
    radiusExponent: 2.2,
    tipRadius: 0.01,
    rootFlare: 0.3,
    radialSegments: 9,
    leafShape: 'beech',
    leafStyle: 'beech',
    leafSize: 0.65,
    leafDensity: 2.6,
    leafDepth: 3,
    leafColor: '#2f4d22',
    barkColor: '#4f4a46',
    barkContrast: 0.45,
    barkStyle: 'smooth',
    fruit: 0.1,
    fruitSize: 0.025,
    fruitColors: ['#3a2a20'],
    spacing: 6,
    scaleRange: [0.75, 1.15]
  }),
  sedge: p({
    kind: 'tuft',
    height: 0.6,
    baseRadius: 0.012,
    leafShape: 'blade',
    leafSize: 0.65,
    leafDensity: 26,
    barkColor: '#4f5f2a',
    leafColor: '#58702f',
    leafColorVariation: 0.12,
    spacing: 0.6,
    scaleRange: [0.7, 1.3],
    hueVariation: 0.06,
    leanVariation: 0.08
  }),
  // Dry and high: maquis (dense evergreen scrub), agave rosettes, cushion plants (alpine domes), cotton grass (bogs).
  maquis: p({
    height: 2,
    trunkHeight: 0.15,
    crownShape: 'hemisphere',
    crownRadius: 1.5,
    crownHeight: 1.85,
    crownIrregularity: 0.5,
    stems: 5,
    trunkLean: 0.45,
    attractionPoints: 480,
    segmentLength: 0.13,
    killDistance: 0.26,
    influenceDistance: 0.8,
    jitter: 0.45,
    baseRadius: 0.05,
    tipRadius: 0.005,
    rootFlare: 0,
    radialSegments: 5,
    leafStyle: 'olive',
    leafSize: 0.24,
    leafDensity: 2.6,
    leafDepth: 3,
    leafColor: '#45572f',
    leafColorVariation: 0.18,
    barkColor: '#5a4c40',
    fruit: 0.06,
    fruitSize: 0.02,
    fruitColors: ['#7a1a2a', '#3a2a4a'],
    spacing: 3,
    scaleRange: [0.7, 1.3]
  }),
  agave: p({
    kind: 'succulent',
    height: 1,
    baseRadius: 0.035,
    radialSegments: 6,
    leafShape: 'none',
    leafSize: 0.32,
    leafDensity: 22,
    barkColor: '#7f9e95',
    barkContrast: 0.15,
    spacing: 2.4,
    scaleRange: [0.6, 1.3],
    hueVariation: 0.08
  }),
  cushionPlant: p({
    height: 0.12,
    trunkHeight: 0.01,
    crownShape: 'hemisphere',
    crownRadius: 0.3,
    crownHeight: 0.11,
    stems: 8,
    trunkLean: 0.9,
    attractionPoints: 150,
    segmentLength: 0.02,
    killDistance: 0.04,
    influenceDistance: 0.12,
    jitter: 0.3,
    baseRadius: 0.006,
    tipRadius: 0.0015,
    rootFlare: 0,
    radialSegments: 3,
    leafSize: 0.05,
    leafDensity: 3,
    leafDepth: 4,
    leafColor: '#4d6b2c',
    barkColor: '#4b5a2f',
    fruit: 0.2,
    fruitSize: 0.012,
    fruitColors: ['#d9579a', '#e07ab0', '#f2f0f0'],
    spacing: 0.8,
    scaleRange: [0.7, 1.5]
  }),
  cottonGrass: p({
    kind: 'flowers',
    height: 0.4,
    stems: 8,
    baseRadius: 0.003,
    radialSegments: 3,
    leafShape: 'blade',
    leafSize: 0.25,
    leafDensity: 2,
    barkColor: '#6b7a3a',
    leafColor: '#6d7f3a',
    fruit: 1,
    fruitSize: 0.03,
    fruitColors: ['#f4f3ee', '#eceae2'],
    spacing: 0.5,
    scaleRange: [0.7, 1.3],
    leanVariation: 0.08
  })
}

/** Street-tree species names that have curated mature 10–18 m presets in {@link streetTrees}. */
export type StreetTreeName = 'maple' | 'oak' | 'beech' | 'birch' | 'apple' | 'cypress'

/**
 * Mature urban/street-tree presets scaled to real-world 10–18 m heights with clear pedestrian trunks
 * (`trunkHeight >= 2.4 m`) and smooth flared root collars, ready for GLB street exports.
 */
export const streetTrees: Record<StreetTreeName, TreeParams> = {
  maple: {
    ...species.maple,
    height: 14.0,
    trunkHeight: 2.9,
    crownRadius: 4.9,
    crownHeight: 10.8,
    baseRadius: 0.42
  },
  oak: {
    ...species.oak,
    height: 15.5,
    trunkHeight: 2.9,
    crownRadius: 7.9,
    crownHeight: 12.5,
    baseRadius: 0.54
  },
  beech: {
    ...species.beech,
    height: 17.5,
    trunkHeight: 3.0,
    crownRadius: 5.9,
    crownHeight: 14.3,
    baseRadius: 0.46
  },
  birch: {
    ...species.birch,
    height: 13.5,
    trunkHeight: 2.8,
    crownRadius: 3.25,
    crownHeight: 10.4,
    baseRadius: 0.23
  },
  apple: {
    ...species.apple,
    height: 10.2,
    trunkHeight: 2.75,
    crownRadius: 5.5,
    crownHeight: 7.2,
    baseRadius: 0.34,
    segmentLength: 0.28,
    killDistance: 0.56,
    influenceDistance: 2.3,
    leafColor: '#4e752c',
    leafSize: 0.72,
    fruitSize: 0.115
  },
  cypress: {
    ...species.cypress,
    height: 16.0,
    trunkHeight: 2.75,
    crownRadius: 1.55,
    crownHeight: 13.2,
    crownIrregularity: 0.12,
    crownLobes: 0,
    crownGaps: 0.0,
    baseRadius: 0.36,
    tipRadius: 0.008,
    radiusExponent: 2.7,
    rootFlare: 0.55,
    buttress: 0.32,
    attractionPoints: 1050,
    segmentLength: 0.28,
    killDistance: 0.48,
    influenceDistance: 1.2,
    tropism: [0, 0.68, 0],
    jitter: 0.12,
    leafColor: '#436433',
    leafSize: 0.76,
    leafDensity: 4.3,
    leafDepth: 8
  }
}
