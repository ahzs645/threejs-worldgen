import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ClampToEdgeWrapping,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  Vector3,
  type BufferGeometry,
  type InstancedMesh,
  type Node
} from 'three/webgpu'
import { float, normalLocal, normalViewGeometry, normalWorld, positionGeometry, positionWorld, vec3 } from 'three/tsl'
import { Scatter, mulberry32 } from 'threejs-scatter'
import { BIOMES } from 'threejs-biomes'
import {
  applyImpostorWeather,
  bakeVegetationImpostors,
  createBarkMaterial,
  createFruitMaterial,
  createGLBTreeMaterials,
  createLeafMaterial,
  createRockMaterial,
  createVegetationLayers,
  drawBarkPBRTextures,
  drawLeafImage,
  drawLeafPBRTextures,
  generateRock,
  generateTree,
  generateTreeLevels,
  getLeafTexture,
  getTreePBRMaterialData,
  growSkeleton,
  impostorFoliageMask,
  rocks,
  scaleTreeGeometry,
  species,
  streetTrees,
  treeUniforms,
  type LeafShape,
  type SpeciesName
} from '../src/index.ts'

const NAMES: SpeciesName[] = [
  'oak',
  'beech',
  'maple',
  'birch',
  'spruce',
  'pine',
  'fir',
  'redwood',
  'acacia',
  'baobab',
  'palm',
  'jungleEmergent',
  'olive',
  'cypress',
  'mangrove',
  'deadSnag',
  'cactus',
  'shrub',
  'dwarfShrub',
  'thornShrub',
  'fern',
  'reed',
  'apple',
  'berryBush',
  'flowers',
  'tallGrassTuft',
  'succulent',
  'bamboo',
  'lilyPad',
  'sagebrush',
  'rabbitbrush',
  'creosote',
  'yucca',
  'savannahGrass',
  'bunchgrass',
  'juniper',
  'pinyon',
  'scrubOak',
  'cottonwood',
  'deadfall',
  'stump',
  'fungi',
  'forestHerb',
  'hazel',
  'rhododendron',
  'bilberry',
  'treeFern',
  'tropicalHerb',
  'understoryPalm',
  'bramble',
  'hawthorn',
  'bracken',
  'fireweed',
  'gorse',
  'willow',
  'alder',
  'sedge',
  'maquis',
  'agave',
  'cushionPlant',
  'cottonGrass'
]
const LEAFLESS = ['deadSnag', 'cactus', 'succulent', 'agave', 'lilyPad', 'deadfall', 'stump', 'fungi']
const FRUITING = [
  ...['apple', 'berryBush', 'flowers', 'deadfall', 'stump', 'fungi', 'rhododendron', 'bilberry'],
  ...['bramble', 'hawthorn', 'fireweed', 'gorse', 'alder', 'maquis', 'cushionPlant', 'cottonGrass']
]
const MAYBE_FRUIT = ['lilyPad'] // flowers on some pads, by chance

const positions = (g: BufferGeometry) => g.getAttribute('position').array as Float32Array

/** Max horizontal distance from the trunk axis among vertices with y in [y0, y1]. */
function reach(g: BufferGeometry, y0: number, y1: number) {
  const p = positions(g)
  let r = 0
  for (let i = 0; i < p.length; i += 3)
    if (p[i + 1] >= y0 && p[i + 1] <= y1) r = Math.max(r, Math.hypot(p[i], p[i + 2]))
  return r
}

test('species: exactly the contracted keys, all generate', () => {
  assert.deepEqual(Object.keys(species).sort(), [...NAMES].sort())
  for (const name of NAMES) {
    const p = species[name]
    const tree = generateTree(p, 3)
    assert.ok(positions(tree.trunk).length > 0, `${name} has a trunk`)
    assert.equal(tree.leaves === null, LEAFLESS.includes(name), `${name} leaves`)
    if (!MAYBE_FRUIT.includes(name)) assert.equal(tree.fruit !== null, FRUITING.includes(name), `${name} fruit`)
    const h = tree.bounds.max.y
    assert.ok(
      h > p.height * 0.35 && (name === 'lilyPad' || h < p.height * 1.3),
      `${name} height ${h.toFixed(2)} vs ${p.height}`
    )
    for (const g of [tree.trunk, tree.leaves, tree.fruit])
      if (g) assert.equal(g.getAttribute('cardRandom').count, g.getAttribute('position').count)
    for (const v of positions(tree.trunk)) assert.ok(Number.isFinite(v), `${name} finite`)
  }
})

test('generateTree is deterministic per seed', () => {
  const a = generateTree(species.birch, 11)
  const b = generateTree(species.birch, 11)
  const c = generateTree(species.birch, 12)
  assert.deepEqual(positions(a.trunk), positions(b.trunk))
  assert.deepEqual(positions(a.leaves!), positions(b.leaves!))
  assert.notDeepEqual(positions(a.trunk), positions(c.trunk))
})

test('detail levels share a skeleton and get lighter', () => {
  const [full, simple] = generateTreeLevels(species.oak, 5, [1, 0.35])
  assert.ok(positions(simple.trunk).length < positions(full.trunk).length * 0.6)
  assert.ok(positions(simple.leaves!).length < positions(full.leaves!).length)
  assert.ok(Math.abs(simple.bounds.max.y - full.bounds.max.y) < 1.5, 'same silhouette height')
  assert.deepEqual(positions(generateTree(species.oak, 5).trunk), positions(full.trunk))
})

test('space colonisation: pipe-model radii and a connected tree', () => {
  const p = species.maple
  const sk = growSkeleton(p, mulberry32(9))
  assert.ok(sk.count > 300)
  for (let i = 1; i < sk.count; i++) assert.ok(sk.parent[i] >= 0 && sk.parent[i] < i, 'parents come first')
  const e = p.radiusExponent
  const sums = new Float64Array(sk.count)
  for (let i = 1; i < sk.count; i++) sums[sk.parent[i]] += sk.radius[i] ** e
  let checked = 0
  for (let i = 0; i < sk.count; i++) {
    if (!sums[i] || sk.radius[i] <= p.tipRadius * 3) continue
    assert.ok(Math.abs(sk.radius[i] ** e - sums[i]) / sums[i] < 0.05, `pipe model at ${i}`)
    checked++
  }
  assert.ok(checked > 10)
  assert.ok(Math.abs(sk.radius[0] - p.baseRadius) < 1e-6)
})

test('species features: umbrella acacia, conical spruce, buttressed cypress, mangrove prop roots', () => {
  const acacia = generateTree(species.acacia, 1).bounds
  assert.ok(acacia.max.x - acacia.min.x > (acacia.max.y - acacia.min.y) * 1.1, 'acacia is wider than tall')

  const spruce = generateTree(species.spruce, 1)
  const all = spruce.leaves!
  assert.ok(reach(all, 3, 8) > reach(all, 15, 20) * 1.5, 'spruce narrows towards the top')

  const cypress = generateTree(species.cypress, 1).trunk
  assert.ok(reach(cypress, -0.05, 0.1) > reach(cypress, 2.5, 3) * 1.4, 'cypress base flares')

  const mangrove = generateTree(species.mangrove, 1).trunk
  assert.ok(reach(mangrove, -0.4, 0.2) > species.mangrove.baseRadius * 5, 'mangrove roots reach out')
  const plain = generateTree({ ...species.mangrove, propRoots: 0 }, 1).trunk
  assert.ok(reach(plain, -0.4, 0.2) < species.mangrove.baseRadius * 3)
})

test('rocks: deterministic, sit on y = 0 with a flat base, roughly the requested size', () => {
  for (const [name, p] of Object.entries(rocks)) {
    const a = generateRock(p, 4)
    assert.deepEqual(positions(a), positions(generateRock(p, 4)), name)
    a.computeBoundingBox()
    const box = a.boundingBox!
    assert.ok(box.min.y > -0.15 * p.size && box.min.y <= 0.001, `${name} base ${box.min.y}`)
    const width = Math.max(box.max.x - box.min.x, box.max.z - box.min.z)
    assert.ok(width > p.size * 0.6 && width < p.size * 1.6, `${name} width ${width} vs ${p.size}`)
    assert.ok(box.max.y < width, `${name} is not taller than wide`)
  }
  assert.notDeepEqual(positions(generateRock(rocks.boulder, 1)), positions(generateRock(rocks.boulder, 2)))
})

test('leaf images: soft-edged coverage, transparent corners', () => {
  for (const shape of ['broad', 'needle', 'palm', 'fern', 'blade'] as const) {
    const { data, size } = drawLeafImage(shape, 64)
    let covered = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] >= 128) covered++
    const share = covered / (size * size)
    assert.ok(share > 0.08 && share < 0.8, `${shape} coverage ${share}`)
    assert.equal(data[3], 0, `${shape} bottom-left corner is clear`)
    assert.equal(data[(size * size - 1) * 4 + 3], 0, `${shape} top-right corner is clear`)
  }
})

test('createVegetationLayers: variants share a group, LODs scale with size, densities split', async () => {
  const layers = await createVegetationLayers({
    species: [
      { name: 'oak', density: 0.6, group: 'canopy' },
      { name: 'fern', density: 0.9 },
      { name: 'boulder', density: 0.3 }
    ],
    variants: 2,
    density: (name, x) => (name === 'oak' && x < 0 ? 0 : 1)
  })
  assert.deepEqual(
    layers.map((l) => l.name),
    ['oak#0', 'oak#1', 'fern#0', 'fern#1', 'boulder#0', 'boulder#1']
  )
  assert.deepEqual(
    layers.map((l) => l.group),
    ['canopy', 'canopy', 'fern', 'fern', 'boulder', 'boulder']
  )
  const oak = layers[0]
  const fern = layers[2]
  assert.equal(oak.lods.length, 2)
  assert.ok(
    Array.isArray(oak.lods[0].material) && oak.lods[0].geometry.groups.length === 2,
    'bark + leaves in one geometry'
  )
  assert.deepEqual(oak.scale, species.oak.scaleRange)
  assert.equal(oak.tilt, species.oak.leanVariation)
  assert.ok(fern.lods[1].distance < oak.lods[1].distance, 'small plants switch LOD sooner')
  assert.equal(layers[4].align, 1, 'rocks follow the slope')
  assert.equal(oak.lods[1].castShadow, true, 'the far mesh casts, so shadows last past the full mesh (trees 07)')
  assert.equal(fern.lods[1].castShadow, false, 'small plants cast at no level')
  const d = oak.density as (x: number, z: number) => number
  assert.equal(d(-5, 0), 0)
  assert.ok(Math.abs(d(5, 0) - 0.3) < 1e-9)
  await assert.rejects(createVegetationLayers({ species: [{ name: 'notATree', density: 1 }] }))
})

test('apple fruit hangs below the crown and merges as material group 2', async () => {
  const tree = generateTree(species.apple, 2)
  assert.ok(tree.fruit && positions(tree.fruit).length > 0)
  const [layer] = await createVegetationLayers({ species: [{ name: 'apple', density: 1 }], variants: 1 })
  assert.deepEqual(
    layer.lods[0].geometry.groups.map((g) => g.materialIndex),
    [0, 1, 2]
  )
  assert.equal((layer.lods[0].material as unknown[]).length, 3)
})

test('every biome scatter table entry (threejs-biomes BIOMES) is a species or rock preset', () => {
  const names = BIOMES.flatMap((b) => b.scatter.map((e) => e.species))
  assert.ok(names.length > 20)
  for (const name of names) assert.ok(name in species || name in rocks, `${name} has a preset`)
})

/** Every node in the TSL graph under `root`. */
function nodes(root: unknown): Node[] {
  const seen = new Set<unknown>()
  const out: Node[] = []
  const stack = [root as Node]
  while (stack.length) {
    const n = stack.pop()!
    if (!n || seen.has(n)) continue
    seen.add(n)
    out.push(n)
    for (const c of n.getChildren()) stack.push(c as Node)
  }
  return out
}

/** Whether `target` is anywhere in the TSL graph under `node`. */
function dependsOn(node: unknown, target: unknown): boolean {
  return nodes(node).includes(target as Node)
}

test('impostors get the same weather as the mesh LODs: snow by the baked normal, wet, burn, damage leaf loss', () => {
  const surface = {
    color: vec3(0.2, 0.4, 0.1),
    alpha: float(1),
    normal: vec3(0, 1, 0),
    mask: float(0.5),
    roughness: float(0.6)
  }
  const m = new MeshStandardNodeMaterial()
  applyImpostorWeather(m, surface)
  const u = treeUniforms
  for (const k of ['snow', 'wetness', 'burn', 'damage'] as const)
    assert.ok(dependsOn(m.colorNode, u[k]), `colour reacts to ${k}`)
  assert.ok(dependsOn(m.colorNode, surface.normal), 'snow settles by the baked normal')
  assert.ok(dependsOn(m.colorNode, surface.color), 'keeps the tinted baked colour')
  assert.ok(dependsOn(m.colorNode, surface.mask), 'foliage mask splits leaves from bark')
  assert.ok(dependsOn(m.roughnessNode, u.wetness) && dependsOn(m.roughnessNode, u.snow), 'wet gloss, snow roughness')

  const snow = float(0.7)
  const own = new MeshStandardNodeMaterial()
  applyImpostorWeather(own, surface, { weather: { snow }, rock: true })
  assert.ok(
    dependsOn(own.colorNode, snow) && !dependsOn(own.colorNode, u.snow),
    'per-material weather inputs win, like on the meshes'
  )
  assert.ok(!dependsOn(own.colorNode, surface.mask), 'rocks have no foliage')
})

test('impostor parity: per-instance colour and thinning, leaf back-light, per-instance snow, damage', () => {
  const surface = {
    color: vec3(0.2, 0.4, 0.1),
    alpha: float(1),
    normal: vec3(0, 1, 0),
    mask: float(0.5),
    roughness: float(0.6)
  }
  const m = new MeshStandardNodeMaterial()
  const params = { hueVariation: 0.123, saturationVariation: 0.321, densityVariation: 0.456 }
  applyImpostorWeather(m, surface, { params })
  // The bake has no instances, so the variant's own variation is folded in at shade time, from the same per-instance
  // random the meshes read.
  const constants = nodes(m.colorNode)
    .filter((n) => (n as any).constructor.name === 'ConstNode')
    .map((n) => (n as any).value)
  assert.ok(
    constants.includes(2 * params.hueVariation) && constants.includes(2 * params.saturationVariation),
    'per-instance hue / saturation'
  )
  assert.ok(constants.includes(params.densityVariation), 'densityVariation joins the leaf loss, as on the meshes')
  assert.ok(
    !dependsOn(m.colorNode, positionWorld),
    'the snow noise is per instance, not painted onto the camera-facing quad'
  )
  // The leaf material's emissive translucency: glow towards the sun, from the leaf colour, killed by burn.
  assert.ok(
    dependsOn(m.emissiveNode, treeUniforms.sunDirection) && dependsOn(m.emissiveNode, treeUniforms.sunColor),
    'back-light towards the sun'
  )
  assert.ok(
    dependsOn(m.emissiveNode, surface.color) && dependsOn(m.emissiveNode, treeUniforms.burn),
    'glow from the leaf colour, no glow when burnt'
  )
  // Damage breaks branches per pixel as well as dropping leaves, so a damaged tree reads damaged at distance.
  assert.ok(
    dependsOn(m.colorNode, treeUniforms.damage) && dependsOn(m.colorNode, surface.mask),
    'damage drops leaves and branches'
  )
  assert.ok(typeof impostorFoliageMask(false) !== 'number', 'bark bakes its card random, so damage can break branches')

  const rock = new MeshStandardNodeMaterial()
  applyImpostorWeather(rock, surface, { rock: true })
  assert.ok(!rock.emissiveNode, 'rocks do not glow')
  assert.equal(m.alphaToCoverage, true, 'tree impostors smooth coverage edges without Swiss-cheese holes')
})

test('leaf atlases: 512px default, species-specific sprays, companion normal/surface maps & RGB dilation', () => {
  const oakFull = drawLeafImage('broad', undefined, 'oak')
  assert.equal(oakFull.size, 512)
  assert.equal(oakFull.data.length, 512 * 512 * 4)
  assert.equal(oakFull.normalData.length, 512 * 512 * 4)
  assert.equal(oakFull.surfaceData.length, 512 * 512 * 4)

  const styles = [
    'broad',
    'oak',
    'maple',
    'birch',
    'beech',
    'acacia',
    'olive',
    'needle',
    'spruce',
    'pine',
    'redwood'
  ] as const
  const imgs = new Map<string, ReturnType<typeof drawLeafImage>>()
  for (const style of styles) {
    const img = drawLeafImage(style, 64)
    imgs.set(style, img)
    let covered = 0
    let nonZeroTransparent = 0
    let zeroTransparent = 0
    let minThick = 255
    let maxThick = 0
    for (let i = 0; i < img.size * img.size; i++) {
      const o = i * 4
      const a = img.data[o + 3]
      if (a >= 128) {
        covered++
        minThick = Math.min(minThick, img.surfaceData[o + 1])
        maxThick = Math.max(maxThick, img.surfaceData[o + 1])
      } else if (a === 0) {
        if (img.data[o] > 0 || img.data[o + 1] > 0 || img.data[o + 2] > 0) nonZeroTransparent++
        else zeroTransparent++
      }
      const nx = (img.normalData[o] / 255) * 2 - 1
      const ny = (img.normalData[o + 1] / 255) * 2 - 1
      const nz = (img.normalData[o + 2] / 255) * 2 - 1
      const nLen = Math.hypot(nx, ny, nz)
      assert.ok(nLen > 0.92 && nLen < 1.08, `${style} unit-length normal at ${i}: ${nLen}`)
    }
    const share = covered / (img.size * img.size)
    assert.ok(share > 0.08 && share < 0.8, `${style} coverage ${share}`)
    assert.equal(img.data[3], 0, `${style} bottom-left corner clear`)
    assert.equal(img.data[(img.size * img.size - 1) * 4 + 3], 0, `${style} top-right corner clear`)
    assert.equal(zeroTransparent, 0, `${style} has zero undilated black RGB in transparent pixels`)
    assert.ok(nonZeroTransparent > 0, `${style} dilates leaf RGB into transparent pixels`)
    assert.ok(maxThick > minThick + 30, `${style} surface map differentiates thick twigs from thin lamina`)
  }
  assert.notDeepEqual(imgs.get('oak')!.data, imgs.get('maple')!.data, 'oak and maple have distinct sprays')
  assert.notDeepEqual(imgs.get('birch')!.data, imgs.get('beech')!.data, 'birch and beech have distinct sprays')
  assert.notDeepEqual(imgs.get('spruce')!.data, imgs.get('pine')!.data, 'spruce and pine have distinct boughs')
  assert.notDeepEqual(imgs.get('spruce')!.data, imgs.get('redwood')!.data, 'spruce and redwood have distinct boughs')
})

test('leaf and bark materials: alphaToCoverage, clamped textures, leaf normals + SSS, fissured bark + basal moss', () => {
  const leafTex = getLeafTexture('broad', 'oak')
  assert.equal(leafTex.wrapS, ClampToEdgeWrapping)
  assert.equal(leafTex.wrapT, ClampToEdgeWrapping)

  const leaf = createLeafMaterial(species.oak)
  assert.equal(leaf.alphaToCoverage, true)
  assert.equal(leaf.alphaTest, 0, 'on screen the alpha is the coverage: no cutoff to thin far leaves (common 137)')
  assert.ok(leaf.maskShadowNode, 'shadow maps have no MSAA: the leaves cut out there')
  const cut = createLeafMaterial(species.oak, { cutout: true })
  assert.equal(cut.alphaTest, 0.5, 'impostor bakes cut out at the middle of the same coverage edge')
  assert.ok(cut.maskShadowNode)
  assert.ok(dependsOn(leaf.normalNode, normalViewGeometry), 'leaf normal blends spherical crown normal')
  assert.ok(dependsOn(leaf.colorNode, normalWorld), 'snow localizes using leaf normalWorld')
  assert.ok(dependsOn(leaf.emissiveNode, treeUniforms.sunDirection), 'leaf SSS responds to sun direction')

  const bark = createBarkMaterial(species.oak)
  assert.ok(
    dependsOn(bark.colorNode, positionGeometry) && dependsOn(bark.colorNode, normalLocal),
    'basal moss uses local height and normal'
  )
  assert.ok(dependsOn(bark.normalNode, normalViewGeometry), 'bark relief perturbs normal')
})

test('crown fullness, multi-tier/lobe silhouettes, baobab bulge and flared branch collars', () => {
  const birch = generateTree(species.birch, 1)
  assert.ok(birch.leaves!.getAttribute('position').count / 4 >= 1200, 'birch crown has fuller leaf density')

  const baobabBulge = generateTree(species.baobab, 1).trunk
  const baobabPlain = generateTree({ ...species.baobab, trunkBulge: 0 }, 1).trunk
  const trunkRingRadius = (g: BufferGeometry, y0: number, y1: number) => {
    const p = positions(g)
    const c = g.getAttribute('cardRandom').array as Float32Array
    let xs = 0
    let zs = 0
    let count = 0
    for (let i = 0; i < c.length; i++) {
      if (c[i] < 0 && p[i * 3 + 1] >= y0 && p[i * 3 + 1] <= y1) {
        xs += p[i * 3]
        zs += p[i * 3 + 2]
        count++
      }
    }
    if (!count) return 0
    xs /= count
    zs /= count
    let r = 0
    for (let i = 0; i < c.length; i++) {
      if (c[i] < 0 && p[i * 3 + 1] >= y0 && p[i * 3 + 1] <= y1) {
        r = Math.max(r, Math.hypot(p[i * 3] - xs, p[i * 3 + 2] - zs))
      }
    }
    return r
  }
  assert.ok(
    trunkRingRadius(baobabBulge, 4, 5) > trunkRingRadius(baobabPlain, 4, 5) * 1.2,
    'baobab trunkBulge swells mid-trunk'
  )

  const redwood = generateTree(species.redwood, 1)
  assert.ok(
    reach(redwood.leaves!, 18, 28) > reach(redwood.leaves!, 42, 47) * 1.25,
    'redwood tapers towards an organic upper spire instead of a blunt cylinder'
  )

  // Verify flared branch collars exist where major child limbs meet parent stems.
  const oak = generateTree(species.oak, 1).trunk
  const [fullOak, simpleOak] = generateTreeLevels(species.oak, 1, [1, 0.35])
  assert.ok(positions(oak).length > positions(simpleOak.trunk).length, 'full detail keeps collar rings and fine twigs')
  assert.equal(positions(fullOak.trunk).length, positions(oak).length)
})

test('species leaf PBR textures: distinct species shapes, coverage, clear corners, normal/ORM/transmission & edge dilation', () => {
  const shapes: LeafShape[] = ['oak', 'maple', 'beech', 'birch', 'apple', 'cypress']
  const albedos: Uint8Array[] = []
  for (const shape of shapes) {
    const pbr = drawLeafPBRTextures(shape, 64)
    const { data, size } = pbr.albedo
    albedos.push(data)
    let covered = 0
    let dilatedNonBlack = 0
    let transparentCount = 0
    let normalZOk = 0
    let transInBlade = 0
    for (let i = 0; i < size * size; i++) {
      const o = i * 4
      const a = data[o + 3]
      if (a >= 128) {
        covered++
        if (pbr.transmission.data[o] > 80) transInBlade++
      } else if (a === 0) {
        transparentCount++
        if (data[o] + data[o + 1] + data[o + 2] > 60) dilatedNonBlack++
      }
      if (pbr.normal.data[o + 2] >= 128) normalZOk++
      // Metallic channel in glTF ORM must stay 0 for foliage.
      assert.equal(pbr.metallicRoughness.data[o + 2], 0, `${shape} non-metallic`)
    }
    const share = covered / (size * size)
    assert.ok(share > 0.14 && share < 0.78, `${shape} coverage ${share.toFixed(3)}`)
    assert.equal(data[3], 0, `${shape} bottom-left corner is clear`)
    assert.equal(data[(size * size - 1) * 4 + 3], 0, `${shape} top-right corner is clear`)
    assert.ok(dilatedNonBlack > transparentCount * 0.8, `${shape} edge-dilated RGB prevents black mip halos`)
    assert.equal(normalZOk, size * size, `${shape} tangent-space normal Z is positive`)
    assert.ok(transInBlade > covered * 0.5, `${shape} leaf lamina transmits light`)
    // Deterministic repeat call.
    assert.deepEqual(drawLeafImage(shape, 64).data, data)
  }
  // Species leaf cards must actually differ from one another.
  for (let i = 0; i < albedos.length; i++) {
    for (let j = i + 1; j < albedos.length; j++) {
      assert.notDeepEqual(albedos[i], albedos[j], `${shapes[i]} differs from ${shapes[j]}`)
    }
  }
})

test('species bark PBR textures: seamless tiling, birch lenticels, normal relief and physical roughness', () => {
  for (const name of ['oak', 'beech', 'birch', 'cypress', 'pine', 'palm'] as const) {
    const tex = drawBarkPBRTextures(species[name], 64)
    const { size } = tex.albedo
    let minRough = 255
    let maxRough = 0
    let darkPixels = 0
    let brightPixels = 0
    for (let i = 0; i < size * size; i++) {
      const o = i * 4
      const r = tex.metallicRoughness.data[o + 1]
      if (r < minRough) minRough = r
      if (r > maxRough) maxRough = r
      assert.equal(tex.metallicRoughness.data[o + 2], 0, `${name} bark metallic is 0`)
      assert.ok(tex.normal.data[o + 2] >= 128, `${name} bark normal Z positive`)
      const lum = (tex.albedo.data[o] + tex.albedo.data[o + 1] + tex.albedo.data[o + 2]) / 3
      if (lum < 110) darkPixels++
      if (lum > 210) brightPixels++
    }
    assert.ok(minRough / 255 >= 0.65 && maxRough / 255 <= 0.99, `${name} roughness range ${minRough}-${maxRough}`)
    // Horizontal & vertical tiling continuity: border wrap difference must match average interior 1-pixel step.
    let seamDiffU = 0
    let interiorDiffU = 0
    let seamDiffV = 0
    let interiorDiffV = 0
    for (let k = 0; k < size; k++) {
      seamDiffU += Math.abs(tex.albedo.data[k * size * 4] - tex.albedo.data[(k * size + size - 1) * 4])
      seamDiffV += Math.abs(tex.albedo.data[k * 4] - tex.albedo.data[((size - 1) * size + k) * 4])
      for (let m = 1; m < size; m++) {
        interiorDiffU += Math.abs(tex.albedo.data[(k * size + m) * 4] - tex.albedo.data[(k * size + m - 1) * 4])
        interiorDiffV += Math.abs(tex.albedo.data[(m * size + k) * 4] - tex.albedo.data[((m - 1) * size + k) * 4])
      }
    }
    const avgSeamU = seamDiffU / size
    const avgIntU = interiorDiffU / (size * (size - 1))
    const avgSeamV = seamDiffV / size
    const avgIntV = interiorDiffV / (size * (size - 1))
    assert.ok(
      avgSeamU <= avgIntU * 1.4 + 4,
      `${name} seamless U border (${avgSeamU.toFixed(1)} vs avg interior ${avgIntU.toFixed(1)})`
    )
    assert.ok(
      avgSeamV <= avgIntV * 1.4 + 4,
      `${name} seamless V border (${avgSeamV.toFixed(1)} vs avg interior ${avgIntV.toFixed(1)})`
    )
    if (name === 'birch') {
      assert.equal(tex.style, 'birch')
      assert.ok(brightPixels > size * size * 0.5, 'birch has chalky bright base')
      assert.ok(darkPixels > size * size * 0.02, 'birch has dark horizontal lenticels')
    }
  }
  assert.deepEqual(
    drawBarkPBRTextures(species.birch, 64).albedo.data,
    drawBarkPBRTextures(species.birch, 64).albedo.data
  )
})

test('fuller birch & apple crowns, clear apple lower trunk, smooth trunk flares', () => {
  const birch = generateTree(species.birch, 2, { detail: 0.6 })
  const apple = generateTree(species.apple, 5, { detail: 0.6 })
  assert.ok(positions(birch.leaves!).length / 12 > 500, 'birch has dense leaf cards even at detail 0.6')
  assert.ok(positions(apple.leaves!).length / 12 > 500, 'apple has dense leaf cards even at detail 0.6')
  // Apple foliage stays clear of the ground (no sidewalk-dragging lower branches).
  const appleLeafY = positions(apple.leaves!)
  let minLeafY = Infinity
  for (let i = 1; i < appleLeafY.length; i += 3) if (appleLeafY[i] < minLeafY) minLeafY = appleLeafY[i]
  assert.ok(minLeafY > 0.9, `apple lowest leaf ${minLeafY.toFixed(2)} m clears the ground`)

  // Smooth trunk flares on broadleaf & cypress trees (flared base wider than mid-trunk, measured about slice centroid
  // so trunk lean never skews the comparison).
  const sliceRadius = (g: BufferGeometry, y0: number, y1: number) => {
    const p = positions(g)
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (let i = 0; i < p.length; i += 3) {
      if (p[i + 1] < y0 || p[i + 1] > y1) continue
      if (p[i] < minX) minX = p[i]
      if (p[i] > maxX) maxX = p[i]
      if (p[i + 2] < minZ) minZ = p[i + 2]
      if (p[i + 2] > maxZ) maxZ = p[i + 2]
    }
    return Math.max(maxX - minX, maxZ - minZ) * 0.5
  }
  for (const name of ['oak', 'maple', 'beech', 'birch', 'apple', 'cypress'] as const) {
    const p = species[name]
    const t = generateTree(p, 3, { detail: 0.6 }).trunk
    const midLo = Math.min(1.3, p.trunkHeight * 0.45)
    const midHi = Math.min(1.8, p.trunkHeight * 0.65)
    assert.ok(
      sliceRadius(t, -0.05, 0.15) > sliceRadius(t, midLo, midHi) * 1.15,
      `${name} trunk flares smoothly towards y = 0`
    )
  }
})

test('mature streetTrees presets (10-18 m) and height/scale options are deterministic', () => {
  for (const [name, params] of Object.entries(streetTrees)) {
    assert.ok(params.height >= 10 && params.height <= 18, `streetTrees.${name} height ${params.height} in 10..18 m`)
    assert.ok(params.trunkHeight >= 2.4, `streetTrees.${name} pedestrian clearance ${params.trunkHeight} m`)
    const tree = generateTree(params, 7, { detail: 0.6, height: params.height })
    assert.ok(
      Math.abs(tree.bounds.max.y - params.height) < 1e-4,
      `streetTrees.${name} exact target height ${tree.bounds.max.y}`
    )
  }
  const scaledA = generateTree(species.oak, 4, { detail: 0.6, height: 15 })
  const scaledB = generateTree(species.oak, 4, { detail: 0.6, height: 15 })
  assert.deepEqual(positions(scaledA.trunk), positions(scaledB.trunk))
  assert.ok(Math.abs(scaledA.bounds.max.y - 15) < 1e-4)

  const doubled = scaleTreeGeometry(generateTree(species.apple, 5, { detail: 0.5 }), 2)
  const base = generateTree(species.apple, 5, { detail: 0.5 })
  assert.ok(Math.abs(doubled.bounds.max.y - base.bounds.max.y * 2) < 1e-4)
})

test('GLB PBR materials carry alpha mask, normal/ORM maps, bark detail and diffuse transmission metadata', () => {
  const data = getTreePBRMaterialData(species.birch, { leafSize: 64, barkSize: 64 })
  assert.equal(data.bark.textures.style, 'birch')
  assert.equal(data.leaves.alphaMode, 'MASK')
  assert.equal(data.leaves.alphaCutoff, 0.5)
  assert.equal(data.leaves.doubleSided, true)
  assert.ok(data.leaves.diffuseTransmission.diffuseTransmissionFactor > 0.15)
  assert.ok(data.leaves.transmission.factor > 0.15)

  const mats = createGLBTreeMaterials(species.maple, { leafSize: 64, barkSize: 64 })
  try {
    assert.ok(mats.bark.map && mats.bark.normalMap && mats.bark.roughnessMap && mats.bark.aoMap)
    assert.ok(mats.leaves.map && mats.leaves.normalMap && mats.leaves.roughnessMap && mats.leaves.transmissionMap)
    assert.equal(mats.leaves.alphaTest, 0.5)
    assert.ok(mats.leaves.transmission > 0.15)
    assert.ok(mats.leaves.userData.gltfExtensions?.KHR_materials_diffuse_transmission?.diffuseTransmissionFactor > 0.15)
  } finally {
    mats.dispose()
  }
})

test('irregular lobed crowns: seed-perturbed asymmetry, measurable sky gaps, and exposed scaffold limbs', () => {
  const sectorReaches = (tree: ReturnType<typeof generateTree>, bins = 16) => {
    const p = positions(tree.leaves!)
    const out = new Float64Array(bins)
    for (let i = 0; i < p.length; i += 3) {
      const r = Math.hypot(p[i], p[i + 2])
      const bin = Math.floor(((Math.atan2(p[i + 2], p[i]) + Math.PI) / (Math.PI * 2)) * bins) % bins
      if (r > out[bin]) out[bin] = r
    }
    return out
  }

  for (const name of ['oak', 'maple', 'beech', 'birch', 'apple'] as const) {
    const a = generateTree(streetTrees[name], 4, { detail: 0.85, height: streetTrees[name].height })
    const b = generateTree(streetTrees[name], 19, { detail: 0.85, height: streetTrees[name].height })
    const rA = sectorReaches(a)
    const rB = sectorReaches(b)
    const minA = Math.min(...rA)
    const maxA = Math.max(...rA)
    assert.ok(
      minA / maxA < 0.88,
      `${name} crown is lobed/irregular rather than a smooth sphere (min/max reach ${(minA / maxA).toFixed(2)})`
    )
    // Different seeds perturb the lobe directions differently.
    let maxDelta = 0
    for (let i = 0; i < rA.length; i++) maxDelta = Math.max(maxDelta, Math.abs(rA[i] - rB[i]))
    assert.ok(maxDelta > 0.4, `${name} crown lobes vary across seeds (maxDelta=${maxDelta.toFixed(2)}m)`)

    // Measurable sky gaps: project each 7-vertex cupped leaf-card centre (vertex 3 of 7) onto a 40x40 side-view grid
    // inside the inscribed crown ellipse so real gaps let daylight and scaffold branches read through.
    const lp = positions(a.leaves!)
    const box = a.leaves!.boundingBox!
    const gridN = 40
    const hit = new Uint8Array(gridN * gridN)
    const spanX = Math.max(box.max.x - box.min.x, 1e-4)
    const spanY = Math.max(box.max.y - box.min.y, 1e-4)
    for (let i = 9; i < lp.length; i += 21) {
      const qx = lp[i]
      const qy = lp[i + 1]
      const gx = Math.floor(((qx - box.min.x) / spanX) * gridN)
      const gy = Math.floor(((qy - box.min.y) / spanY) * gridN)
      if (gx >= 0 && gx < gridN && gy >= 0 && gy < gridN) hit[gy * gridN + gx] = 1
    }
    let inEllipse = 0
    let emptyCells = 0
    for (let gy = 0; gy < gridN; gy++) {
      for (let gx = 0; gx < gridN; gx++) {
        const ux = ((gx + 0.5) / gridN) * 2 - 1
        const uy = ((gy + 0.5) / gridN) * 2 - 1
        if (ux * ux + uy * uy <= 0.78 * 0.78) {
          inEllipse++
          if (!hit[gy * gridN + gx]) emptyCells++
        }
      }
    }
    const gapShare = emptyCells / Math.max(1, inEllipse)
    assert.ok(gapShare > 0.12 && gapShare < 0.85, `${name} mid-crown sky-gap share ${(gapShare * 100).toFixed(1)}%`)
  }

  // Scaffold limbs: broadleaf street trees have substantial structural branches above trunkHeight.
  for (const name of ['oak', 'maple', 'beech', 'apple'] as const) {
    const p = streetTrees[name]
    const sk = growSkeleton(p, mulberry32(42))
    let thickCrownNodes = 0
    for (let i = 1; i < sk.count; i++) {
      if (sk.positions[i * 3 + 1] > p.trunkHeight + 0.5 && sk.radius[i] > p.baseRadius * 0.16) thickCrownNodes++
    }
    assert.ok(thickCrownNodes >= 10, `${name} grows visible thick scaffold limbs (${thickCrownNodes} nodes)`)
  }

  // Backward compatibility: disabling irregularity/scaffolds still works deterministically.
  const smooth = generateTree(
    { ...species.maple, crownIrregularity: 0, crownLobes: 0, crownGaps: 0, scaffoldBranches: 0 },
    3
  )
  assert.ok(smooth.leaves && positions(smooth.leaves).length > 0)
})

test('streetTrees clear trunk heights (2.5-3 m) and species-distinct silhouettes', () => {
  const seeds = { maple: 11, oak: 4, beech: 9, birch: 2, apple: 5, cypress: 3 } as const
  const aspect: Record<string, number> = {}

  for (const [name, params] of Object.entries(streetTrees) as [
    keyof typeof streetTrees,
    (typeof streetTrees)['oak']
  ][]) {
    assert.ok(
      params.trunkHeight >= 2.5 && params.trunkHeight <= 3.1,
      `streetTrees.${name} trunkHeight ${params.trunkHeight} in 2.5..3.1 m`
    )
    const tree = generateTree(params, seeds[name], { detail: 0.85, height: params.height })
    const lp = positions(tree.leaves!)
    let minLeafY = Infinity
    for (let i = 1; i < lp.length; i += 3) if (lp[i] < minLeafY) minLeafY = lp[i]
    assert.ok(
      minLeafY >= 2.48 && minLeafY <= 3.6,
      `streetTrees.${name} lowest foliage ${minLeafY.toFixed(2)} m clears pedestrian/vehicle zone`
    )
    const width = Math.max(tree.bounds.max.x - tree.bounds.min.x, tree.bounds.max.z - tree.bounds.min.z)
    aspect[name] = width / tree.bounds.max.y
  }

  // Distinct species proportions: broad oak & apple > upright maple & beech > narrow birch > columnar cypress.
  assert.ok(aspect.oak > 0.95, `oak is broad-spreading (W/H=${aspect.oak.toFixed(2)})`)
  assert.ok(aspect.apple > 0.95, `apple is low and wide (W/H=${aspect.apple.toFixed(2)})`)
  assert.ok(aspect.maple > 0.6 && aspect.maple < 0.92, `maple is oval/rounded (W/H=${aspect.maple.toFixed(2)})`)
  assert.ok(aspect.beech > 0.55 && aspect.beech < 0.92, `beech is tall upright (W/H=${aspect.beech.toFixed(2)})`)
  assert.ok(aspect.birch < 0.68, `birch is narrow (W/H=${aspect.birch.toFixed(2)})`)
  assert.ok(aspect.cypress < 0.35, `cypress is narrow columnar/flame (W/H=${aspect.cypress.toFixed(2)})`)
  assert.ok(aspect.oak > aspect.maple + 0.15, 'oak spreads distinctly wider than maple')
  assert.ok(aspect.birch < aspect.maple - 0.1, 'birch is distinctly narrower than maple')
  assert.ok(aspect.cypress < aspect.birch - 0.15, 'cypress is distinctly narrower than birch')

  // Birch exhibits pendulous downward-pointing outer tips.
  const birchSk = growSkeleton(streetTrees.birch, mulberry32(2))
  const children = new Int32Array(birchSk.count)
  for (let i = 1; i < birchSk.count; i++) children[birchSk.parent[i]]++
  let weepingTips = 0
  for (let i = 1; i < birchSk.count; i++) {
    if (children[i] !== 0) continue
    const p = birchSk.parent[i]
    if (birchSk.positions[i * 3 + 1] < birchSk.positions[p * 3 + 1] - 0.05) weepingTips++
  }
  assert.ok(weepingTips >= 15, `birch has pendulous weeping tips (${weepingTips})`)
})

test('shared threejs-sky shading & contact AO primitives wire into leaf, bark, fruit, rock, and impostor materials', () => {
  const leaf = createLeafMaterial(species.oak)
  assert.ok(dependsOn(leaf.roughnessNode, normalWorld), 'leaf roughness uses specularAARoughnessNode (normalWorld)')
  assert.ok(
    dependsOn(leaf.emissiveNode, treeUniforms.sunDirection) &&
      dependsOn(leaf.emissiveNode, treeUniforms.sunColor) &&
      dependsOn(leaf.emissiveNode, treeUniforms.burn) &&
      dependsOn(leaf.emissiveNode, normalWorld),
    'leaf SSS uses backlitSSSNode with sunDirection, sunColor, burn gating, and normalWorld'
  )

  for (const barkMat of [createBarkMaterial(species.oak), createBarkMaterial(species.lilyPad)]) {
    assert.ok(barkMat.aoNode !== null, `${barkMat.name} has contact/crevice AO`)
    assert.ok(
      dependsOn(barkMat.aoNode, positionGeometry) && dependsOn(barkMat.aoNode, normalWorld),
      'bark AO uses local positionGeometry.y contact height and normalWorld crevices'
    )
    assert.ok(
      dependsOn(barkMat.colorNode, positionWorld) &&
        dependsOn(barkMat.roughnessNode, positionWorld) &&
        dependsOn(barkMat.normalNode, positionWorld),
      'bark integrates distance-faded worldMicroReliefNode across albedo, roughness, and bump'
    )
    assert.ok(dependsOn(barkMat.roughnessNode, normalWorld), 'bark roughness uses specularAARoughnessNode')
  }

  const rock = createRockMaterial()
  assert.ok(rock.aoNode !== null, 'rock has contact/crevice AO')
  assert.ok(
    dependsOn(rock.aoNode, positionGeometry) && dependsOn(rock.aoNode, normalWorld),
    'rock AO uses local positionGeometry.y contact height and normalWorld crevices'
  )
  assert.ok(
    dependsOn(rock.colorNode, positionWorld) &&
      dependsOn(rock.roughnessNode, positionWorld) &&
      dependsOn(rock.normalNode, positionWorld),
    'rock integrates worldMicroReliefNode across albedo, roughness, and bump'
  )
  assert.ok(dependsOn(rock.roughnessNode, normalWorld), 'rock roughness uses specularAARoughnessNode')

  const fruit = createFruitMaterial(species.apple)
  assert.ok(dependsOn(fruit.roughnessNode, normalWorld), 'fruit roughness uses specularAARoughnessNode')

  const surface = {
    color: vec3(0.2, 0.4, 0.1),
    alpha: float(1),
    normal: vec3(0, 1, 0),
    mask: float(0.75),
    roughness: float(0.6)
  }
  const imp = new MeshStandardNodeMaterial()
  applyImpostorWeather(imp, surface)
  assert.ok(dependsOn(imp.roughnessNode, normalWorld), 'impostor roughness uses specularAARoughnessNode')
  assert.ok(
    dependsOn(imp.emissiveNode, treeUniforms.sunDirection) &&
      dependsOn(imp.emissiveNode, treeUniforms.sunColor) &&
      dependsOn(imp.emissiveNode, normalWorld),
    'impostor foliage emissive uses backlitSSSNode'
  )
  assert.ok(!dependsOn(imp.colorNode, positionWorld), 'impostor color stays locked to instance, not world coords')
})

test('trees 03: cupped 3D leaf cards, continuous cypress column, and oak sprays tied to visible twigs', () => {
  // 1) Broadleaf cards are non-planar 3D cupped+arched domes (7 vertices, 6 triangles per card, nonzero out-of-plane depth).
  const oak = generateTree(streetTrees.oak, 4, { detail: 0.85, height: streetTrees.oak.height })
  const lp = positions(oak.leaves!)
  const nVerts = lp.length / 3
  assert.equal(nVerts % 7, 0, 'oak leaf geometry emits 7-vertex cupped domes')
  let nonPlanar = 0
  const cards = nVerts / 7
  for (let c = 0; c < cards; c++) {
    const o = c * 21
    // Base edge v0 -> v1 and left-mid v0 -> v2 define a plane; central dome v3 must sit significantly out of that plane.
    const ax = lp[o + 3] - lp[o],
      ay = lp[o + 4] - lp[o + 1],
      az = lp[o + 5] - lp[o + 2]
    const bx = lp[o + 6] - lp[o],
      by = lp[o + 7] - lp[o + 1],
      bz = lp[o + 8] - lp[o + 2]
    const nx = ay * bz - az * by,
      ny = az * bx - ax * bz,
      nz = ax * by - ay * bx
    const nl = Math.hypot(nx, ny, nz) || 1
    const dx = lp[o + 9] - lp[o],
      dy = lp[o + 10] - lp[o + 1],
      dz = lp[o + 11] - lp[o + 2]
    const dist = Math.abs(dx * nx + dy * ny + dz * nz) / nl
    if (dist > 0.08) nonPlanar++
  }
  assert.ok(nonPlanar > cards * 0.95, `oak cards are 3D cupped/arched (${nonPlanar}/${cards})`)

  // 2) Cypress forms a continuous columnar foliage mass from trunkHeight up to the apex with no vertical gaps.
  const cyp = generateTree(streetTrees.cypress, 3, { detail: 0.85, height: streetTrees.cypress.height })
  const cp = positions(cyp.leaves!)
  const bands = 24
  const y0 = streetTrees.cypress.trunkHeight + 0.4
  const y1 = streetTrees.cypress.height - 0.6
  const bandMaxR = new Float64Array(bands)
  const bandCount = new Int32Array(bands)
  for (let i = 9; i < cp.length; i += 21) {
    const y = cp[i + 1]
    if (y < y0 || y > y1) continue
    const b = Math.min(bands - 1, Math.floor(((y - y0) / (y1 - y0)) * bands))
    const r = Math.hypot(cp[i], cp[i + 2])
    if (r > bandMaxR[b]) bandMaxR[b] = r
    bandCount[b]++
  }
  for (let b = 0; b < bands; b++) {
    assert.ok(bandCount[b] >= 12, `cypress vertical band ${b} has continuous dense foliage (${bandCount[b]} plumes)`)
  }
  // Smooth continuous taper: no abrupt sawtooth radius jumps between adjacent vertical slices.
  let maxJump = 0
  for (let b = 1; b < bands; b++) {
    const jump = Math.abs(bandMaxR[b] - bandMaxR[b - 1])
    if (jump > maxJump) maxJump = jump
  }
  assert.ok(maxJump < 0.45, `cypress outline is smooth and continuous (max slice jump ${maxJump.toFixed(2)} m)`)

  // 3) Oak outer leaf-card stem bases attach directly to visible trunk/twig mesh vertices (no floating detached clumps).
  const tp = positions(oak.trunk)
  const sampleStep = Math.max(1, Math.floor(cards / 200))
  let attached = 0
  let sampled = 0
  for (let c = 0; c < cards; c += sampleStep) {
    const o = c * 21
    // Card base midpoint (u=0.5, v=0) = average of v0 and v1.
    const bx = (lp[o] + lp[o + 3]) * 0.5
    const by = (lp[o + 1] + lp[o + 4]) * 0.5
    const bz = (lp[o + 2] + lp[o + 5]) * 0.5
    let bestD2 = Infinity
    for (let j = 0; j < tp.length; j += 3) {
      const dx = tp[j] - bx,
        dy = tp[j + 1] - by,
        dz = tp[j + 2] - bz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 < bestD2) bestD2 = d2
    }
    sampled++
    if (bestD2 <= 0.45 * 0.45) attached++
  }
  assert.ok(attached >= sampled * 0.95, `oak sprays attach tightly to visible twigs (${attached}/${sampled})`)
})

test('trees 04: irregular cypress vertical flame masses with recesses/tips and oak without edge-on slivers', () => {
  // 1) Cypress exhibits seeded irregular vertical flame masses (varied radial depth, deep dark recesses and
  //    warmer lighter yellow-green outer tips via vertex colour), with interior branches tucked inside foliage.
  const cyp = generateTree(streetTrees.cypress, 3, { detail: 0.85, height: streetTrees.cypress.height })
  const cypB = generateTree(streetTrees.cypress, 17, { detail: 0.85, height: streetTrees.cypress.height })
  const cp = positions(cyp.leaves!)
  const cc = cyp.leaves!.getAttribute('color').array as Float32Array
  const cpB = positions(cypB.leaves!)
  assert.notDeepEqual(cp, cpB, 'cypress flame masses vary across seeds')

  // Measure azimuthal reach irregularity in the mid column (y in 6..12 m) and vertex-colour recess-to-tip contrast.
  const bins = 16
  const maxR = new Float64Array(bins)
  let darkRecessVerts = 0
  let warmTipVerts = 0
  let totalMid = 0
  for (let i = 0; i < cp.length; i += 3) {
    const y = cp[i + 1]
    if (y < 6 || y > 12) continue
    const r = Math.hypot(cp[i], cp[i + 2])
    const bin = Math.floor(((Math.atan2(cp[i + 2], cp[i]) + Math.PI) / (Math.PI * 2)) * bins) % bins
    if (r > maxR[bin]) maxR[bin] = r
    const cr = cc[i],
      cg = cc[i + 1],
      cb = cc[i + 2]
    const lum = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb
    totalMid++
    if (lum < 0.045) darkRecessVerts++
    if (lum > 0.105 && cr > cb * 1.65) warmTipVerts++
  }
  const minBinR = Math.min(...maxR)
  const maxBinR = Math.max(...maxR)
  assert.ok(
    minBinR / maxBinR < 0.9,
    `cypress mid-column has irregular radial depth variation (min/max ${(minBinR / maxBinR).toFixed(2)})`
  )
  assert.ok(darkRecessVerts > totalMid * 0.08, `cypress has deep dark recesses (${darkRecessVerts}/${totalMid})`)
  assert.ok(warmTipVerts > totalMid * 0.015, `cypress has lighter warm yellow-green tips (${warmTipVerts}/${totalMid})`)

  // Interior cypress branches stay tucked inside the foliage column so bare woody elbows never poke out of recesses.
  const cypTrunkR = reach(cyp.trunk, streetTrees.cypress.trunkHeight + 1.0, streetTrees.cypress.height - 1.0)
  assert.ok(
    cypTrunkR < maxBinR * 0.65,
    `cypress interior branches stay tucked inside foliage (${cypTrunkR.toFixed(2)} m vs ${maxBinR.toFixed(2)} m)`
  )

  // 2) Oak leaf cards avoid steep tip-droop curtains and steep near-vertical knife-blade orientations.
  const oak = generateTree(streetTrees.oak, 4, { detail: 0.85, height: streetTrees.oak.height })
  const lp = positions(oak.leaves!)
  const cards = lp.length / 21
  let steepTipCurtains = 0
  let verticalBlades = 0
  for (let c = 0; c < cards; c++) {
    const o = c * 21
    const e1x = lp[o + 3] - lp[o],
      e1y = lp[o + 4] - lp[o + 1],
      e1z = lp[o + 5] - lp[o + 2]
    const e2x = lp[o + 15] - lp[o],
      e2y = lp[o + 16] - lp[o + 1],
      e2z = lp[o + 17] - lp[o + 2]
    const nx = e1y * e2z - e1z * e2y,
      ny = e1z * e2x - e1x * e2z,
      nz = e1x * e2y - e1y * e2x
    const nl = Math.hypot(nx, ny, nz) || 1
    if (Math.abs(ny) / nl < 0.52) verticalBlades++
    // Check tip triangle (v3, v6, v5) inclination relative to the card chord plane (must not fold into a 50-deg curtain).
    const t1x = lp[o + 18] - lp[o + 9],
      t1y = lp[o + 19] - lp[o + 10],
      t1z = lp[o + 20] - lp[o + 11]
    const t2x = lp[o + 15] - lp[o + 9],
      t2y = lp[o + 16] - lp[o + 10],
      t2z = lp[o + 17] - lp[o + 11]
    const tnx = t1y * t2z - t1z * t2y,
      tny = t1z * t2x - t1x * t2z,
      tnz = t1x * t2y - t1y * t2x
    const tnl = Math.hypot(tnx, tny, tnz) || 1
    const tipCos = Math.abs((nx * tnx + ny * tny + nz * tnz) / (nl * tnl))
    if (tipCos < 0.85) steepTipCurtains++
  }
  assert.equal(steepTipCurtains, 0, `no oak leaf cards fold into steep tip curtains (${steepTipCurtains}/${cards})`)
  assert.equal(verticalBlades, 0, `no oak leaf cards stand as steep vertical blades (${verticalBlades}/${cards})`)
})

test('Plains and Utah flora species: deterministic non-empty trunk & foliage within expected height ranges', () => {
  const ranges: Readonly<Record<string, readonly [number, number]>> = {
    sagebrush: [0.7, 1.2],
    rabbitbrush: [0.8, 1.3],
    creosote: [1.1, 1.8],
    yucca: [0.9, 1.5],
    savannahGrass: [0.65, 1.05],
    bunchgrass: [0.35, 0.6],
    juniper: [3.2, 5.0],
    pinyon: [3.8, 5.8],
    scrubOak: [2.6, 4.5],
    cottonwood: [8.0, 13.0]
  }
  for (const [name, [minH, maxH]] of Object.entries(ranges)) {
    const params = species[name as SpeciesName]
    assert.ok(params, `species.${name} is defined`)
    for (const seed of [1, 5, 11]) {
      const [full, simple] = generateTreeLevels(params, seed, [1, 0.35])
      const repeat = generateTree(params, seed)
      assert.ok(positions(full.trunk).length > 0, `${name} seed=${seed} has non-empty trunk`)
      assert.ok(full.leaves && positions(full.leaves).length > 0, `${name} seed=${seed} has non-empty foliage`)
      assert.ok(positions(simple.trunk).length > 0, `${name} seed=${seed} simplified LOD keeps trunk`)
      assert.ok(
        simple.leaves && positions(simple.leaves).length > 0,
        `${name} seed=${seed} simplified LOD keeps foliage`
      )
      assert.ok(repeat.leaves, `${name} seed=${seed} repeat has leaves`)
      assert.deepEqual(positions(full.trunk), positions(repeat.trunk), `${name} trunk deterministic for seed=${seed}`)
      assert.deepEqual(
        positions(full.leaves),
        positions(repeat.leaves),
        `${name} foliage deterministic for seed=${seed}`
      )
      const h = full.bounds.max.y
      assert.ok(h >= minH && h <= maxH, `${name} seed=${seed} height ${h.toFixed(3)} m in [${minH}, ${maxH}]`)
      for (const v of positions(full.trunk)) assert.ok(Number.isFinite(v), `${name} trunk finite`)
      for (const v of positions(full.leaves)) assert.ok(Number.isFinite(v), `${name} leaves finite`)
    }
    const a = generateTree(params, 1)
    const b = generateTree(params, 7)
    assert.ok(a.leaves && b.leaves, `${name} generates leaves across seeds`)
    assert.notDeepEqual(positions(a.leaves), positions(b.leaves), `${name} varies across seeds`)
  }
})

test('vegetation layers of young trees (age < 1) are sized like the young tree: LOD distances and shadows (common 138)', async () => {
  const [mature, young] = await createVegetationLayers({
    species: [
      { name: 'oak', density: 1 },
      { name: 'oakSapling', params: { ...species.oak, age: 0.2 }, density: 1 }
    ],
    variants: 1,
    lodDistances: [40, 120, 340]
  })
  const height = species.oak.height * (0.08 + 0.92 * 0.2)
  const k = Math.min(3, Math.max(0.12, height / 15))
  assert.ok(Math.abs(young.lods[1].distance - 340 * k) < 1e-9, `${young.lods[1].distance} vs ${340 * k}`)
  assert.ok(young.lods[1].distance < mature.lods[1].distance / 3)
  assert.equal(young.castShadow, height >= 3.5)
})

test('vegetation LOD comes from camera distance only; impostors wait for bakeVegetationImpostors (common 105)', async () => {
  const layers = await createVegetationLayers({
    species: [{ name: 'oak', density: 0.8 }],
    variants: 1,
    lodDistances: [28, 85, 420]
  })
  const k = Math.min(3, Math.max(0.12, species.oak.height / 15))
  // Before the (deferred) bake the simplified mesh reaches the far band; the bake is recorded, not run.
  assert.equal(layers[0].impostor, null)
  assert.ok(Math.abs(layers[0].lods[1].distance - 420 * k) < 1e-9)
  assert.equal(await bakeVegetationImpostors([], {} as never), false, 'nothing to bake')

  const camera = new PerspectiveCamera()
  const orbitTarget = new Vector3(0, 0, 0)
  camera.position.set(0, 2, 0)
  const scatter = Scatter.create({ camera, tileSize: 32, maxDistance: 200, layers })
  const levels = () =>
    (scatter.object.children as InstancedMesh[]).map((m) => `${m.name}=${m.visible ? m.count : 0}`).join(' ')
  scatter.update(1e9)
  const near = levels()
  assert.match(near, /lod0:bark=[1-9]/, 'trees near the camera use the full mesh')
  orbitTarget.set(150, 0, 150) // only the orbit target moves
  scatter.update(1e9)
  assert.equal(levels(), near, 'target moved, camera fixed: same levels')
  camera.position.set(0, 120, 0) // only the camera moves
  scatter.update(1e9)
  assert.notEqual(levels(), near, 'camera moved: levels change')
  scatter.dispose()
})

test('createVegetationLayers: a cached variant is the grown one, without growing it again', async () => {
  const store = new Map<string, unknown>()
  let gets = 0
  let puts = 0
  const cache = {
    get: async (key: string) => {
      gets++
      return structuredClone(store.get(key) ?? null) as never
    },
    put: async (key: string, value: unknown) => {
      puts++
      store.set(key, structuredClone(value))
    }
  }
  const options = { species: [{ name: 'spruce', density: 1 }], variants: 2, cache, cacheVersion: 'test' }
  const grown = await createVegetationLayers(options)
  assert.equal(puts, 2, 'both variants kept')
  const read = await createVegetationLayers(options)
  assert.equal(gets, 4)
  assert.equal(puts, 2, 'nothing grown or kept again')
  for (let v = 0; v < 2; v++)
    for (let level = 0; level < 2; level++) {
      const a = grown[v].lods[level].geometry
      const b = read[v].lods[level].geometry
      for (const name of Object.keys(a.attributes))
        assert.deepEqual(b.getAttribute(name).array, a.getAttribute(name).array, `${v}/${level} ${name}`)
      assert.deepEqual(b.index?.array, a.index?.array)
      assert.deepEqual(b.groups, a.groups)
      assert.deepEqual(b.boundingBox, a.boundingBox)
    }
  // Another version, other params or another seed is another tree.
  await createVegetationLayers({ ...options, cacheVersion: 'other' })
  await createVegetationLayers({ ...options, seed: 2 })
  assert.equal(puts, 6)
})
