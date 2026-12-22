import type { TreeParams } from 'threejs-trees'
const SNAG = 'snag'

/**
 * The morphology PGMaps' trees are grown with, spelled out in full. The recipes used to spread the package's species
 * presets, which are showcase trees that upstream restyles: one merge turned `birch` into a weeping silver birch
 * (drooping bare twigs, black furrowed bark, sky gaps), and every aspen, birch and cottonwood here with it. Nothing is
 * taken from the package now, and a parameter upstream adds is a type error here until it is given a value.
 * `pgmaps-tree-recipes.test.ts` holds the drawn crowns to the inventory's size and to a density.
 *
 * Crowns are plain envelopes of the inventory's size: no lobes or sky gaps, which are carved out of that size.
 */
const TREE: TreeParams = {
  kind: 'colonization',
  height: 20,
  trunkHeight: 6,
  crownShape: 'ellipsoid',
  crownRadius: 3,
  crownHeight: 14,
  crownTiers: 0,
  trunkBulge: 0,
  crownIrregularity: 0,
  crownLobes: 0,
  crownGaps: 0,
  scaffoldBranches: 0,
  scaffoldSpread: 0.55,
  scaffoldAngle: 0.72,
  pendulous: 0,
  leafClump: 0,
  attractionPoints: 1000,
  segmentLength: 0.33,
  killDistance: 0.66,
  influenceDistance: 2.2,
  iterations: 140,
  tropism: [0, 0, 0],
  jitter: 0.25,
  leader: false,
  stems: 1,
  trunkLean: 0.06,
  radiusExponent: 2.3,
  baseRadius: 0.2,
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
  spacing: 5,
  scaleRange: [0.8, 1.2],
  hueVariation: 0.08,
  saturationVariation: 0.12,
  leanVariation: 0.03,
  densityVariation: 0.25
}

/**
 * Broadleaves. The generator puts no leaves on branches thicker than 3.5 tip radii (or a share of the base radius). A
 * stem grown to an inventory's narrow crown has few, thick twigs, so with 8 mm tips it stood bare.
 */
const BROADLEAF: TreeParams = { ...TREE, tipRadius: 0.02, radialSegments: 7, leafDepth: 4 }

/** Conifers with a leader to the top and needle sprays along level or drooping boughs. */
const CONIFER: TreeParams = {
  ...TREE,
  crownShape: 'cone',
  leader: true,
  influenceDistance: 1.9,
  radiusExponent: 2.1,
  tipRadius: 0.01,
  radialSegments: 8,
  leafShape: 'needle',
  leafTranslucency: 0.16,
  leafColorVariation: 0.08,
  barkStyle: 'plated'
}
const SPRUCE: TreeParams = {
  ...CONIFER,
  influenceDistance: 2,
  jitter: 0.12,
  leafSize: 1.2,
  leafDepth: 8,
  leafColorVariation: 0.1,
  barkColor: '#4b3a2f'
}
const FIR: TreeParams = {
  ...CONIFER,
  leafSize: 1.1,
  leafDepth: 9,
  barkColor: '#5b5149',
  barkContrast: 0.35
}

/** Adapter-specific species and bounded mature/young/shrub morphology. */
export function recipe(
  name: string,
  h: number,
  w: number,
  crownBase: number,
  trunkRatio?: number,
  form = 0
): TreeParams {
  const r = Math.max(0.6, w / 2)
  const crownHeight = h * (1 - crownBase)
  // Growth steps of about a fiftieth of the height: tall stems get fewer, longer segments (half the tube rings of
  // the presets' 0.33 m), with leaf cards scaled up to keep the crowns as full.
  const step = Math.min(0.55, Math.max(0.32, h / 55))
  const sized = (base: TreeParams, extra: Partial<TreeParams>, shape: TreeParams['crownShape']): TreeParams => {
    // Points sampled in the crown: about five per cubic metre of crown, so narrow crowns still branch finely.
    const volume =
      shape === 'cone' ? (Math.PI * r * r * crownHeight) / 3 : (4 / 3) * Math.PI * r * r * (crownHeight / 2)
    const p: TreeParams = {
      ...base,
      height: h,
      trunkHeight: h * crownBase,
      crownHeight,
      crownRadius: r,
      crownShape: shape,
      attractionPoints: Math.round(Math.min(2000, Math.max(600, volume * 5))),
      influenceDistance: Math.min(base.influenceDistance, Math.max(1.2, r * 0.9)),
      baseRadius:
        trunkRatio === undefined ? Math.min(0.55, Math.max(0.12, h * 0.012)) : Math.max(0.025, h * trunkRatio),
      ...extra,
      ...(form === 2 ? { leader: false, trunkHeight: h * crownBase, leafDensity: Math.max(2.5, base.leafDensity) } : {})
    }
    const k = step / 0.33
    const grown = {
      ...p,
      segmentLength: step,
      killDistance: step * 2,
      iterations: Math.max(140, Math.round(h / step) + 40)
    }
    // Broadleaves carry their leaves on the outer twigs only, whose number a tall crown's points don't keep up with:
    // sprays and twigs grow with the step, or a 31 m aspen drew half the leaf cover of a 22 m one.
    if (base === BROADLEAF) return { ...grown, leafSize: p.leafSize * k, tipRadius: p.tipRadius * k }
    return {
      ...grown,
      leafDensity: p.leafDensity * Math.min(1.8, k),
      leafSize: p.leafSize * Math.min(1.25, Math.sqrt(k)),
      leafDepth: Math.max(2, Math.round(p.leafDepth / Math.min(1.6, k)))
    }
  }
  switch (name) {
    case 'pine': // lodgepole: a tall clean stem, a short rounded crown at the top, yellow-green needles
      return sized(
        TREE,
        {
          leader: true,
          influenceDistance: 2.4,
          leafShape: 'needle',
          leafTranslucency: 0.16,
          barkStyle: 'plated',
          barkContrast: 0.8,
          tropism: [0, 0.05, 0],
          jitter: 0.22,
          leafColor: '#46602c',
          barkColor: '#6b4a33',
          leafSize: 0.85,
          leafDensity: 2.6,
          leafDepth: 5
        },
        'ellipsoid'
      )
    case 'spruce': // interior spruce: long dense cone, drooping branches, blue-green
      return sized(
        SPRUCE,
        { tropism: [0, -0.3, 0], leafColor: '#2f4a38', leafSize: 0.95, leafDensity: 2.5, leafDepth: 8 },
        'cone'
      )
    case 'hemlock':
      return sized(FIR, { tropism: [0, -0.42, 0], jitter: 0.15, leafColor: '#354f32', leafDensity: 2.8 }, 'cone')
    case 'blackSpruce':
      return sized(SPRUCE, { tropism: [0, -0.22, 0], jitter: 0.12, leafColor: '#30483c', leafDensity: 2.7 }, 'cone')
    case 'cottonwood': // black cottonwood: big glossy leaves, a broad open crown, grey furrowed bark
      return sized(
        BROADLEAF,
        {
          tropism: [0, 0.08, 0],
          barkColor: '#716c53',
          leafColor: '#647d42',
          leafSize: 0.72,
          leafDensity: 1.8
        },
        'ellipsoid'
      )
    case 'fir': // subalpine fir: a narrow spire, level branches, dark
      return sized(
        FIR,
        { tropism: [0, -0.1, 0], jitter: 0.06, leafColor: '#284438', leafSize: 0.9, leafDensity: 2.6, leafDepth: 9 },
        'cone'
      )
    case 'douglasFir': // interior Douglas-fir: broader and less regular, deeply furrowed bark
      return sized(
        FIR,
        {
          tropism: [0, -0.18, 0],
          jitter: 0.2,
          leafColor: '#34512f',
          barkColor: '#5a4232',
          barkContrast: 0.85,
          leafSize: 1,
          leafDensity: 2.4,
          leafDepth: 7
        },
        'cone'
      )
    // The package draws bark marks both in the texture and in the material: these figures are a third of what gave the
    // same pale trunks when they were drawn once.
    case 'aspen': // trembling aspen: pale green-white bark, small rounded crown, bright round leaves
      return sized(
        BROADLEAF,
        {
          tropism: [0, 0.06, 0],
          barkStyle: 'smooth',
          barkColor: '#c6cab5',
          barkMarks: 0.15,
          barkContrast: 0.1,
          leafShape: 'apple',
          leafColor: '#6d8e41',
          leafSize: 0.52,
          leafDensity: 2
        },
        'ellipsoid'
      )
    case 'birch': // paper birch: white bark with dark marks, toothed oval leaves
      return sized(
        BROADLEAF,
        {
          tropism: [0, -0.08, 0],
          barkStyle: 'birch',
          barkColor: '#e0dbd0',
          barkMarks: 0.28,
          barkContrast: 0.12,
          leafShape: 'beech',
          leafStyle: 'beech',
          leafColor: '#64833e',
          leafSize: 0.58,
          leafDensity: 2
        },
        'ellipsoid'
      )
    case SNAG: // a fire-killed stem: a bare charred trunk, a few dead branch stubs, no foliage
      return sized(
        TREE,
        {
          leader: true,
          tropism: [0, -0.25, 0],
          jitter: 0.45,
          attractionPoints: Math.round(Math.min(300, Math.max(80, h * 8))),
          influenceDistance: 3,
          leafShape: 'none',
          leafDensity: 0,
          barkStyle: 'fibrous',
          barkColor: '#463c44',
          barkContrast: 0.5,
          barkMarks: 0,
          baseRadius: Math.min(0.32, Math.max(0.08, h * 0.0095)),
          tipRadius: 0.025
        },
        'cone'
      )
    default:
      return sized(SPRUCE, { leafDensity: 2.2 }, 'cone')
  }
}
