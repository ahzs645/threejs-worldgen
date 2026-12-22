import { Group, Mesh } from 'three/webgpu'
import type { AssetDef, AssetParam, PlacementRule } from 'threejs-biomes'
import { createBarkMaterial, createFruitMaterial, createLeafMaterial } from './materials.ts'
import { species, type SpeciesName, type TreeParams } from './species.ts'
import { generateTree } from './tree.ts'

const num = (value: number, min: number, max: number, step = 0.01): AssetParam => ({
  type: 'number',
  default: value,
  min,
  max,
  step
})

/** A floor or understory generator in the asset gallery: its editable params, each driving one `TreeParams` field. */
interface FloraEntry {
  species: SpeciesName
  name: string
  category: string
  tags: string[]
  aliases?: string[]
  placement: PlacementRule
  params: Record<string, [field: keyof TreeParams, param: AssetParam]>
}

const FOREST: PlacementRule = { surface: 'ground', slope: [0, 0.7], temperature: [-6, 30] }
const TROPICAL: PlacementRule = { surface: 'ground', slope: [0, 0.7], temperature: [16, 40] }

const FLORA: FloraEntry[] = [
  {
    species: 'deadfall',
    name: 'Deadfall log',
    category: 'deadwood',
    tags: ['forest floor', 'fallen', 'log', 'trunk', 'deadwood', 'moss', 'fungi'],
    aliases: ['fallen tree', 'windthrow', 'coarse woody debris'],
    placement: FOREST,
    params: {
      decay: ['age', num(0.55, 0, 1)],
      length: ['trunkHeight', num(7, 2, 16, 0.1)],
      radius: ['baseRadius', num(0.3, 0.08, 0.8)],
      pieces: ['stems', num(1, 1, 4, 1)]
    }
  },
  {
    species: 'stump',
    name: 'Stump',
    category: 'deadwood',
    tags: ['forest floor', 'stump', 'cut', 'snapped', 'deadwood', 'moss', 'fungi'],
    aliases: ['tree stump'],
    placement: FOREST,
    params: {
      decay: ['age', num(0.4, 0, 1)],
      height: ['height', num(0.6, 0.2, 2, 0.05)],
      radius: ['baseRadius', num(0.3, 0.08, 0.9)],
      snapped: ['jitter', num(0.5, 0, 1)]
    }
  },
  {
    species: 'fungi',
    name: 'Toadstools',
    category: 'fungus',
    tags: ['forest floor', 'fungi', 'mushroom', 'toadstool'],
    aliases: ['mushrooms'],
    placement: FOREST,
    params: { count: ['stems', num(6, 1, 16, 1)], capSize: ['fruitSize', num(0.08, 0.02, 0.25)] }
  },
  {
    species: 'forestHerb',
    name: 'Forest herb',
    category: 'plant',
    tags: ['forest floor', 'herb', 'ground cover', 'wild garlic'],
    aliases: ['ramsons', 'wood sorrel'],
    placement: FOREST,
    params: { leaves: ['leafDensity', num(9, 3, 20, 1)], leafSize: ['leafSize', num(0.22, 0.08, 0.5)] }
  },
  {
    species: 'hazel',
    name: 'Hazel',
    category: 'shrub',
    tags: ['understory', 'shrub', 'coppice', 'deciduous'],
    aliases: ['corylus'],
    placement: FOREST,
    params: { height: ['height', num(4.5, 2, 7, 0.1)], stems: ['stems', num(7, 2, 14, 1)] }
  },
  {
    species: 'rhododendron',
    name: 'Rhododendron',
    category: 'shrub',
    tags: ['understory', 'shrub', 'evergreen', 'flowering', 'alpine rose'],
    aliases: ['azalea', 'alpenrose'],
    placement: { surface: 'ground', slope: [0, 0.8], temperature: [-8, 26] },
    params: { height: ['height', num(2.6, 0.6, 5, 0.1)], flowers: ['fruit', num(0.3, 0, 1)] }
  },
  {
    species: 'bilberry',
    name: 'Bilberry',
    category: 'shrub',
    tags: ['understory', 'dwarf shrub', 'berries', 'taiga', 'heath'],
    aliases: ['blueberry', 'whortleberry', 'vaccinium'],
    placement: { surface: 'ground', slope: [0, 0.8], temperature: [-12, 22] },
    params: { height: ['height', num(0.35, 0.15, 0.7)], berries: ['fruit', num(0.5, 0, 1)] }
  },
  {
    species: 'treeFern',
    name: 'Tree fern',
    category: 'plant',
    tags: ['understory', 'fern', 'rainforest', 'tropical'],
    aliases: ['dicksonia', 'cyathea'],
    placement: { surface: 'ground', slope: [0, 0.8], temperature: [8, 40] },
    params: { height: ['height', num(4.2, 1.5, 8, 0.1)], fronds: ['leafDensity', num(14, 6, 24, 1)] }
  },
  {
    species: 'tropicalHerb',
    name: 'Big-leaf herb',
    category: 'plant',
    tags: ['understory', 'herb', 'tropical', 'rainforest', 'big leaf'],
    aliases: ['elephant ear', 'alocasia', 'tropical herb'],
    placement: TROPICAL,
    params: { leaves: ['leafDensity', num(7, 3, 14, 1)], leafSize: ['leafSize', num(0.9, 0.3, 1.8)] }
  },
  {
    species: 'understoryPalm',
    name: 'Understory palm',
    category: 'plant',
    tags: ['understory', 'palm', 'tropical', 'rainforest'],
    aliases: ['parlour palm', 'chamaedorea'],
    placement: TROPICAL,
    params: { height: ['height', num(2.2, 0.8, 4, 0.1)], fronds: ['leafDensity', num(9, 4, 16, 1)] }
  },
  {
    species: 'bramble',
    name: 'Bramble',
    category: 'shrub',
    tags: ['edge', 'hedgerow', 'shrub', 'blackberry', 'thicket'],
    aliases: ['blackberry', 'rubus'],
    placement: FOREST,
    params: { height: ['height', num(1.3, 0.5, 2.5, 0.1)], berries: ['fruit', num(0.35, 0, 1)] }
  },
  {
    species: 'hawthorn',
    name: 'Hawthorn',
    category: 'shrub',
    tags: ['edge', 'hedgerow', 'small tree', 'haws', 'deciduous'],
    aliases: ['may', 'whitethorn', 'crataegus'],
    placement: FOREST,
    params: { height: ['height', num(5, 2, 9, 0.1)], haws: ['fruit', num(0.08, 0, 0.5)] }
  },
  {
    species: 'bracken',
    name: 'Bracken',
    category: 'plant',
    tags: ['clearing', 'corridor', 'fern', 'heath'],
    aliases: ['brake', 'pteridium'],
    placement: FOREST,
    params: { height: ['height', num(1.4, 0.6, 2.2, 0.05)], fronds: ['leafDensity', num(7, 3, 14, 1)] }
  },
  {
    species: 'fireweed',
    name: 'Fireweed',
    category: 'plant',
    tags: ['clearing', 'corridor', 'flowers', 'pioneer'],
    aliases: ['rosebay willowherb', 'chamerion'],
    placement: { surface: 'ground', slope: [0, 0.7], temperature: [-10, 24] },
    params: { height: ['height', num(1.2, 0.5, 2, 0.05)], stalks: ['stems', num(6, 2, 14, 1)] }
  },
  {
    species: 'gorse',
    name: 'Gorse',
    category: 'shrub',
    tags: ['clearing', 'heath', 'shrub', 'spiny', 'flowering'],
    aliases: ['furze', 'whin', 'ulex'],
    placement: { surface: 'ground', slope: [0, 0.8], temperature: [2, 24] },
    params: { height: ['height', num(1.5, 0.6, 2.5, 0.1)], bloom: ['fruit', num(0.15, 0, 0.6)] }
  },
  {
    species: 'willow',
    name: 'Willow',
    category: 'tree',
    tags: ['riparian', 'creek', 'river', 'tree', 'weeping'],
    aliases: ['salix', 'osier'],
    placement: { surface: 'ground', slope: [0, 0.5], temperature: [-8, 28] },
    params: {
      height: ['height', num(9, 3, 16, 0.1)],
      weeping: ['pendulous', num(0.75, 0, 1)],
      stems: ['stems', num(2, 1, 6, 1)]
    }
  },
  {
    species: 'alder',
    name: 'Alder',
    category: 'tree',
    tags: ['riparian', 'creek', 'river', 'tree', 'wet woodland'],
    aliases: ['alnus'],
    placement: { surface: 'ground', slope: [0, 0.5], temperature: [-8, 26] },
    params: { height: ['height', num(14, 6, 22, 0.1)] }
  },
  {
    species: 'sedge',
    name: 'Sedge',
    category: 'plant',
    tags: ['riparian', 'marsh', 'bank', 'tussock', 'wetland'],
    aliases: ['carex', 'tussock sedge'],
    placement: { surface: 'ground', slope: [0, 0.5], temperature: [-14, 32] },
    params: { height: ['height', num(0.6, 0.2, 1.2, 0.05)], blades: ['leafDensity', num(26, 8, 48, 1)] }
  },
  {
    species: 'maquis',
    name: 'Maquis shrub',
    category: 'shrub',
    tags: ['dry', 'mediterranean', 'shrub', 'evergreen', 'scrub'],
    aliases: ['garrigue', 'mastic', 'myrtle', 'lentisk'],
    placement: { surface: 'ground', slope: [0, 0.9], temperature: [10, 32] },
    params: { height: ['height', num(2, 0.8, 3.5, 0.1)] }
  },
  {
    species: 'agave',
    name: 'Agave',
    category: 'plant',
    tags: ['dry', 'desert', 'succulent', 'rosette'],
    aliases: ['century plant', 'maguey'],
    placement: { surface: 'ground', slope: [0, 0.9], temperature: [12, 45] },
    params: { size: ['height', num(1, 0.4, 2, 0.05)], leaves: ['leafDensity', num(22, 10, 36, 1)] }
  },
  {
    species: 'cushionPlant',
    name: 'Cushion plant',
    category: 'plant',
    tags: ['high', 'alpine', 'tundra', 'cushion', 'flowering'],
    aliases: ['moss campion', 'silene acaulis', 'cushion pink'],
    placement: { surface: 'ground', slope: [0, 1], temperature: [-20, 12] },
    params: { flowers: ['fruit', num(0.2, 0, 0.6)] }
  },
  {
    species: 'cottonGrass',
    name: 'Cotton grass',
    category: 'plant',
    tags: ['high', 'bog', 'tundra', 'wetland', 'sedge'],
    aliases: ['bog cotton', 'eriophorum'],
    placement: { surface: 'ground', slope: [0, 0.5], temperature: [-20, 16] },
    params: { height: ['height', num(0.4, 0.2, 0.7, 0.05)], stalks: ['stems', num(8, 3, 16, 1)] }
  }
]

/** Space-colonisation tree species a sapling can be grown from. */
const SAPLING_SPECIES = (Object.keys(species) as SpeciesName[]).filter(
  (k) => species[k].kind === 'colonization' && species[k].height >= 6
)

/** One generated plant as an object: a mesh per part (bark, leaves, fruit), casting and receiving shadows. */
export function createPlant(params: TreeParams, seed: number): Group {
  const tree = generateTree(params, seed)
  const group = new Group()
  const makers = [createBarkMaterial, createLeafMaterial, createFruitMaterial]
  ;[tree.trunk, tree.leaves, tree.fruit].forEach((geometry, i) => {
    if (!geometry) return
    const mesh = new Mesh(geometry, makers[i](params))
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
  })
  return group
}

const numbers = (values: Record<string, unknown>, keys: FloraEntry['params']): Partial<TreeParams> => {
  const out: Record<string, number> = {}
  for (const [key, [field, param]] of Object.entries(keys)) {
    const v = Number(values[key] ?? (param.type === 'number' ? param.default : Number.NaN))
    if (Number.isFinite(v)) out[field] = v
  }
  return out as Partial<TreeParams>
}

/**
 * The forest-floor, understory, edge, clearing, riparian and dry/high generators (deadfall, stumps, toadstools, herbs,
 * understory shrubs, tree ferns, understory palms, bramble, hawthorn, bracken, fireweed, gorse, willow, alder, sedge,
 * maquis, agave, cushion plants, cotton grass) and saplings as asset definitions for threejs-worldgen's `AssetRegistry`
 * (`registry.register(...floraAssets())`): fuzzy-searchable, with a few JSON parameters each and a seeded generator.
 */
export function floraAssets(): AssetDef[] {
  const defs: AssetDef[] = FLORA.map((e) => ({
    id: `trees/${e.species}`,
    name: e.name,
    package: 'threejs-trees',
    category: e.category,
    tags: e.tags,
    aliases: e.aliases,
    params: Object.fromEntries(Object.entries(e.params).map(([k, [, param]]) => [k, param])),
    placement: e.placement,
    create: (params, seed) => createPlant({ ...species[e.species], ...numbers(params, e.params) }, seed)
  }))
  defs.push({
    id: 'trees/sapling',
    name: 'Sapling',
    package: 'threejs-trees',
    category: 'tree',
    tags: ['young tree', 'regrowth', 'clearing', 'edge', 'understory'],
    aliases: ['seedling', 'young tree'],
    params: {
      species: { type: 'choice', default: 'beech', options: SAPLING_SPECIES },
      age: num(0.15, 0.02, 0.6)
    },
    placement: FOREST,
    create: (params, seed) => {
      const name = SAPLING_SPECIES.includes(params.species as SpeciesName) ? (params.species as SpeciesName) : 'beech'
      return createPlant({ ...species[name], age: Number(params.age ?? 0.15) }, seed)
    }
  })
  return defs
}
