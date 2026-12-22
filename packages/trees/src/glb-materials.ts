import {
  Color,
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshPhysicalMaterial,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  Vector2
} from 'three/webgpu'
import { drawBarkPBRTextures, resolveBarkStyle, type BarkImage, type BarkPBRTextures } from './bark-texture.ts'
import { drawLeafPBRTextures, type LeafImage, type LeafPBRTextures } from './leaf-texture.ts'
import { DEFAULT_TREE_PARAMS, type LeafShape, type TreeParams } from './species.ts'
import { linearColor } from './tube-mesh.ts'

/** Khronos `KHR_materials_diffuse_transmission` payload carried on leaf materials for glTF/GLB exporters. */
export interface DiffuseTransmissionData {
  /** Share of incident diffuse light transmitted through the leaf blade, 0..1. */
  diffuseTransmissionFactor: number
  /** Linear RGB tint of light transmitted through the leaf (warm backlit yellow-green). */
  diffuseTransmissionColorFactor: [r: number, g: number, b: number]
}

/**
 * Pure-data glTF 2.0 PBR descriptor for a tree's bark, leaf and fruit materials (zero GPU/DOM dependency).
 * Every texture and scalar field survives a standard GLB export/import round trip.
 */
export interface TreePBRMaterialData {
  bark: {
    textures: BarkPBRTextures
    roughnessFactor: number
    metallicFactor: number
    normalScale: number
    occlusionStrength: number
    doubleSided: false
  }
  leaves: {
    textures: LeafPBRTextures
    leafShape: LeafShape
    alphaMode: 'MASK'
    alphaCutoff: number
    doubleSided: true
    roughnessFactor: number
    metallicFactor: number
    normalScale: number
    occlusionStrength: number
    ior: number
    specularFactor: number
    sheen: {
      colorFactor: [r: number, g: number, b: number]
      roughnessFactor: number
    }
    /** `KHR_materials_transmission` + `KHR_materials_volume` fallback supported by Three.js GLTFExporter and Blender. */
    transmission: {
      factor: number
      thickness: number
      attenuationColor: [r: number, g: number, b: number]
      attenuationDistance: number
    }
    /** `KHR_materials_diffuse_transmission` spec fields for exporters that support diffuse transmission directly. */
    diffuseTransmission: DiffuseTransmissionData
  }
  fruit: {
    roughnessFactor: number
    metallicFactor: number
    clearcoatFactor: number
    clearcoatRoughnessFactor: number
    ior: number
  }
}

/** Options of {@link getTreePBRMaterialData} and {@link createGLBTreeMaterials}. */
export interface GLBTreeMaterialOptions {
  /** Pixel resolution of leaf PBR maps (default 512). */
  leafSize?: number
  /** Pixel resolution of tileable bark PBR maps (default 512). */
  barkSize?: number
  /** Bake `params.barkColor` into bark albedo (default `false`: normalised detail multiplied by `COLOR_0`). */
  bakedBarkColor?: boolean
}

/** Standard Three.js `MeshPhysicalMaterial` trio wired exclusively with GLB-exportable PBR textures & extensions. */
export interface GLBTreeMaterials {
  bark: MeshPhysicalMaterial
  leaves: MeshPhysicalMaterial
  fruit: MeshPhysicalMaterial
  data: TreePBRMaterialData
  /** Disposes the created material instances (shared cached textures remain reusable). */
  dispose(): void
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)

/** Derives a physically plausible warm yellow-green backlit foliage transmission colour from `leafColor`. */
function backlitLeafColor(css: string): [number, number, number] {
  const [r, g, b] = linearColor(css)
  // Chlorophyll absorbs blue and red while transmitting yellow-green wavelengths.
  return [
    clamp01(Math.min(0.65, r * 1.9 + g * 0.45 + 0.06)),
    clamp01(Math.min(0.78, g * 1.75 + 0.08)),
    clamp01(Math.min(0.18, b * 0.65 + 0.015))
  ]
}

/**
 * Returns the deterministic, pure-data glTF 2.0 PBR texture buffers and material parameters for a tree species
 * (bark albedo/normal/ORM, alpha-masked leaf albedo/normal/ORM/transmission, diffuse transmission metadata, and
 * waxy fruit parameters). Runs cleanly in Node with no DOM or GPU.
 */
export function getTreePBRMaterialData(
  params: Partial<TreeParams> = {},
  options: GLBTreeMaterialOptions = {}
): TreePBRMaterialData {
  const p = { ...DEFAULT_TREE_PARAMS, ...params, barkStyle: resolveBarkStyle(params) }
  const leafShape: LeafShape = p.leafShape === 'none' ? 'broad' : p.leafShape
  const leafSize = options.leafSize ?? 512
  const barkSize = options.barkSize ?? 512

  const barkTextures = drawBarkPBRTextures(p, barkSize, { bakedColor: options.bakedBarkColor ?? false })
  const leafTextures = drawLeafPBRTextures(leafShape, leafSize)
  const backlit = backlitLeafColor(p.leafColor)
  const factor = clamp01(p.leafTranslucency)

  return {
    bark: {
      textures: barkTextures,
      roughnessFactor: 1.0,
      metallicFactor: 0.0,
      normalScale: barkTextures.style === 'birch' || barkTextures.style === 'smooth' ? 0.85 : 1.15,
      occlusionStrength: 1.0,
      doubleSided: false
    },
    leaves: {
      textures: leafTextures,
      leafShape,
      alphaMode: 'MASK',
      alphaCutoff: 0.5,
      doubleSided: true,
      roughnessFactor: 1.0,
      metallicFactor: 0.0,
      normalScale: 0.75,
      occlusionStrength: 1.0,
      ior: 1.45,
      specularFactor: 0.28,
      sheen: {
        colorFactor: [backlit[0] * 0.55, backlit[1] * 0.65, backlit[2] * 0.5],
        roughnessFactor: 0.65
      },
      transmission: {
        factor,
        thickness: 0.002,
        attenuationColor: backlit,
        attenuationDistance: 0.018
      },
      diffuseTransmission: {
        diffuseTransmissionFactor: factor,
        diffuseTransmissionColorFactor: backlit
      }
    },
    fruit: {
      roughnessFactor: 0.38,
      metallicFactor: 0.0,
      clearcoatFactor: 0.35,
      clearcoatRoughnessFactor: 0.25,
      ior: 1.45
    }
  }
}

function makeDataTexture(img: LeafImage | BarkImage, srgb: boolean, repeat: boolean): DataTexture {
  const tex = new DataTexture(img.data, img.size, img.size, RGBAFormat)
  tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace
  tex.wrapS = tex.wrapT = repeat ? RepeatWrapping : RepeatWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

interface LeafDataTextureSet {
  albedo: DataTexture
  normal: DataTexture
  metallicRoughness: DataTexture
  transmission: DataTexture
}

interface BarkDataTextureSet {
  albedo: DataTexture
  normal: DataTexture
  metallicRoughness: DataTexture
}

const leafPBRCache = new Map<string, LeafDataTextureSet>()
const barkPBRCache = new Map<string, BarkDataTextureSet>()

/** Cached Three.js `DataTexture` set (albedo, normal, ORM metallic-roughness, transmission) for a `LeafShape`. */
export function getLeafPBRTextures(shape: LeafShape, size = 512): LeafDataTextureSet {
  const key = `${shape}:${size}`
  let set = leafPBRCache.get(key)
  if (!set) {
    const raw = drawLeafPBRTextures(shape, size)
    set = {
      albedo: makeDataTexture(raw.albedo, true, false),
      normal: makeDataTexture(raw.normal, false, false),
      metallicRoughness: makeDataTexture(raw.metallicRoughness, false, false),
      transmission: makeDataTexture(raw.transmission, false, false)
    }
    leafPBRCache.set(key, set)
  }
  return set
}

/** Cached Three.js `DataTexture` set (albedo detail, normal, ORM metallic-roughness) for a species' bark. */
export function getBarkPBRTextures(
  params: Partial<TreeParams> = {},
  size = 512,
  bakedColor = false
): BarkDataTextureSet {
  const p = { ...DEFAULT_TREE_PARAMS, ...params, barkStyle: resolveBarkStyle(params) }
  const style = p.barkStyle
  const key = `${style}:${p.barkContrast.toFixed(2)}:${p.barkMarks.toFixed(2)}:${bakedColor ? p.barkColor : 'detail'}:${size}`
  let set = barkPBRCache.get(key)
  if (!set) {
    const raw = drawBarkPBRTextures(p, size, { bakedColor })
    set = {
      albedo: makeDataTexture(raw.albedo, true, true),
      normal: makeDataTexture(raw.normal, false, true),
      metallicRoughness: makeDataTexture(raw.metallicRoughness, false, true)
    }
    barkPBRCache.set(key, set)
  }
  return set
}

/**
 * Builds standard Three.js `MeshPhysicalMaterial`s (`bark`, `leaves`, `fruit`) using only textures and PBR extensions
 * that survive glTF/GLB export (`GLTFExporter` / Blender):
 * - Bark: tileable species albedo detail (including birch lenticels), tangent-space normal map, ORM roughness/AO.
 * - Leaves: alpha-masked photographic leaf card, vein normal map, waxy cuticle ORM, `KHR_materials_transmission` +
 *   `KHR_materials_volume` + `KHR_materials_ior` + `KHR_materials_sheen`, and `KHR_materials_diffuse_transmission`
 *   metadata in `userData.gltfExtensions`.
 * - Fruit: smooth glossy skin with clearcoat.
 */
export function createGLBTreeMaterials(
  params: Partial<TreeParams> = {},
  options: GLBTreeMaterialOptions = {}
): GLBTreeMaterials {
  const p = { ...DEFAULT_TREE_PARAMS, ...params, barkStyle: resolveBarkStyle(params) }
  const leafSize = options.leafSize ?? 512
  const barkSize = options.barkSize ?? 512
  const bakedBarkColor = options.bakedBarkColor ?? false
  const data = getTreePBRMaterialData(p, { leafSize, barkSize, bakedBarkColor })
  const barkTex = getBarkPBRTextures(p, barkSize, bakedBarkColor)
  const leafTex = getLeafPBRTextures(data.leaves.leafShape, leafSize)

  const bark = new MeshPhysicalMaterial({
    name: `bark_${data.bark.textures.style}`,
    vertexColors: !bakedBarkColor,
    map: barkTex.albedo,
    normalMap: barkTex.normal,
    normalScale: new Vector2(data.bark.normalScale, data.bark.normalScale),
    roughnessMap: barkTex.metallicRoughness,
    aoMap: barkTex.metallicRoughness,
    aoMapIntensity: data.bark.occlusionStrength,
    roughness: data.bark.roughnessFactor,
    metalness: data.bark.metallicFactor
  })

  const [tr, tg, tb] = data.leaves.transmission.attenuationColor
  const [sr, sg, sb] = data.leaves.sheen.colorFactor
  const leaves = new MeshPhysicalMaterial({
    name: `leaves_${data.leaves.leafShape}`,
    vertexColors: true,
    side: DoubleSide,
    map: leafTex.albedo,
    alphaTest: data.leaves.alphaCutoff,
    normalMap: leafTex.normal,
    normalScale: new Vector2(data.leaves.normalScale, data.leaves.normalScale),
    roughnessMap: leafTex.metallicRoughness,
    aoMap: leafTex.metallicRoughness,
    aoMapIntensity: data.leaves.occlusionStrength,
    roughness: data.leaves.roughnessFactor,
    metalness: data.leaves.metallicFactor,
    ior: data.leaves.ior,
    specularIntensity: data.leaves.specularFactor,
    sheen: 0.16,
    sheenColor: new Color(sr, sg, sb),
    sheenRoughness: data.leaves.sheen.roughnessFactor,
    transmission: data.leaves.transmission.factor,
    transmissionMap: leafTex.transmission,
    thickness: data.leaves.transmission.thickness,
    attenuationColor: new Color(tr, tg, tb),
    attenuationDistance: data.leaves.transmission.attenuationDistance
  })
  leaves.userData.gltfExtensions = {
    KHR_materials_diffuse_transmission: { ...data.leaves.diffuseTransmission }
  }

  const fruit = new MeshPhysicalMaterial({
    name: 'fruit',
    vertexColors: true,
    side: DoubleSide,
    roughness: data.fruit.roughnessFactor,
    metalness: data.fruit.metallicFactor,
    clearcoat: data.fruit.clearcoatFactor,
    clearcoatRoughness: data.fruit.clearcoatRoughnessFactor,
    ior: data.fruit.ior
  })

  return {
    bark,
    leaves,
    fruit,
    data,
    dispose() {
      bark.dispose()
      leaves.dispose()
      fruit.dispose()
    }
  }
}
