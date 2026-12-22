/**
 * Procedural trees, shrubs, palms, cacti, ferns, reeds and rocks for three.js: space-colonisation trees with
 * pipe-model radii, 22 species presets, procedural leaf cards, TSL bark/leaf/rock materials with wind, and
 * `createVegetationLayers` to scatter them (with LODs and impostors) through threejs-scatter.
 *
 * @module threejs-trees
 */
export { generateTree, generateTreeLevels, scaleTreeGeometry, youngTree } from './tree.ts'
export type { TreeDetailOptions, TreeGeometry, TreeLevel } from './tree.ts'
export { DEFAULT_TREE_PARAMS, species, streetTrees } from './species.ts'
export type { BarkStyle, CrownShape, LeafShape, SpeciesName, StreetTreeName, TreeKind, TreeParams } from './species.ts'
export { crownExtent, crownProfile, growSkeleton, sampleCrown } from './space-colonization.ts'
export type { TreeSkeleton } from './space-colonization.ts'
export { DEFAULT_ROCK_PARAMS, generateRock, icosphere, rocks } from './rock.ts'
export type { RockName, RockParams } from './rock.ts'
export {
  applyImpostorWeather,
  createBarkMaterial,
  createFruitMaterial,
  createLeafMaterial,
  createRockMaterial,
  getLeafTexture,
  impostorFoliageMask,
  setTreeEnvironment,
  treeUniforms
} from './materials.ts'
export type {
  ImpostorWeatherOptions,
  LeafMaterialOptions,
  MaterialOptions,
  TreeEnvironment,
  WeatherInputs
} from './materials.ts'
export { drawLeafImage, drawLeafPBRTextures } from './leaf-texture.ts'
export type { LeafImage, LeafPBRTextures } from './leaf-texture.ts'
export { drawBarkPBRTextures, resolveBarkStyle } from './bark-texture.ts'
export type { BarkImage, BarkPBRTextures, BarkTextureOptions } from './bark-texture.ts'
export {
  createGLBTreeMaterials,
  getBarkPBRTextures,
  getLeafPBRTextures,
  getTreePBRMaterialData
} from './glb-materials.ts'
export type {
  DiffuseTransmissionData,
  GLBTreeMaterialOptions,
  GLBTreeMaterials,
  TreePBRMaterialData
} from './glb-materials.ts'
export {
  bakeVegetationImpostors,
  createVegetationLayers,
  mergeTreeGeometry,
  VEGETATION_CACHE_VERSION,
  vegetationLodScale
} from './layers.ts'
export { createPlant, floraAssets } from './assets.ts'
export { geometryData, geometryFromData } from './vegetation-cache.ts'
export type { CachedVariant, GeometryData, VegetationCache } from './vegetation-cache.ts'
export type { VegetationOptions, VegetationSpecies } from './layers.ts'
