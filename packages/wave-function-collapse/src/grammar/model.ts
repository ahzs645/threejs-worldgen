/**
 * Three.js imperative wrapper ({@link GraphGrammarModel}), watertight continuous building shell
 * extrusion, real WFC tileset decoration loader (with transient-error retry + synthetic fallback),
 * and 2D planar graph / Bézier curve debug overlay.
 *
 * Reuses the package's shared {@link AssetLibrary} and {@link InstancedSynthesisView} without
 * modifying `src/core/` or `src/three/`.
 */
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  Path,
  Shape,
  ShapeGeometry,
  type Material
} from 'three/webgpu'
import {
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  fract,
  fwidth,
  hash,
  length,
  max,
  min,
  mix,
  normalMap,
  normalView,
  normalWorld,
  normalize,
  positionLocal,
  positionView,
  positionWorld,
  select,
  smoothstep,
  texture,
  uv,
  vec2,
  vec3
} from 'three/tsl'
import {
  applyContactAO,
  applyPhysicalGlass,
  glassFresnelColorNode,
  specularAARoughnessNode,
  worldMicroReliefNode
} from 'threejs-sky'
import type { SynthesisResult, SynthesisStatus } from '../core/base.ts'
import {
  AssetLibrary,
  loadAssetLibrary,
  loadTilesetManifest,
  mergeBakedGeometries,
  pickMaterialVariantForSeed,
  type AssetMeshPart,
  type LoadAssetLibraryOptions,
  type LoadedAsset
} from '../three/assets.ts'
import { InstancedSynthesisView, type SynthesisBatchMode } from '../three/instancing.ts'
import { createArchitecturalExample } from './examples.ts'
import { DEFAULT_SYNTHETIC_DECORATION_CATALOG, buildDecorationCatalogFromTileset, toWorld3D } from './extrude.ts'
import { DEFAULT_GRAPH_GRAMMAR_OPTIONS, GraphGrammarGenerator } from './generator.ts'
import { buildPrismaticPolyhedron3D } from './grammar-3d.ts'
import { buildGraphGrammar } from './grammar-builder.ts'
import { signedPolygonArea } from './half-edge.ts'
import { createRoofShellMaterials } from './roof-materials.ts'
import type {
  ArchitecturalExamplePreset,
  CompiledGraphGrammar,
  DecorationCatalogMapping,
  EmbeddedPlanarGraph,
  ExtrudedBuildingSpec,
  GrammarBuildOptions,
  GraphGrammarOptions,
  GraphGrammarPayload,
  PlanarGraph,
  Vec2
} from './types.ts'

/** Options for {@link GraphGrammarModel}. */
export interface GraphGrammarModelOptions extends GraphGrammarOptions {
  /** Whether rendered meshes cast shadows (default `true`). */
  castShadow: boolean
  /** Whether rendered meshes receive shadows (default `true`). */
  receiveShadow: boolean
  /** Whether frustum culling is enabled (default `true`). */
  frustumCulled: boolean
  /** Draw-call batching mode for decorative placements (`'merged'` default or `'instanced'`). */
  batchMode: SynthesisBatchMode
  /** `KHR_materials_variants` palette (`'auto'` selects per seed, or `'default' | 'brownstone' | 'limestone' | 'industrial'`). */
  materialVariant: string
  /** Whether to render decorative tile/module placements via `InstancedSynthesisView` (default `true`). */
  showDecorations: boolean
  /** Whether to render the 2D planar graph edges/curves & vertices overlay on the ground plane (default `false`). */
  showGraphOverlay: boolean
}

/** Default options for {@link GraphGrammarModel}. */
export const DEFAULT_GRAPH_GRAMMAR_MODEL_OPTIONS: GraphGrammarModelOptions = {
  ...DEFAULT_GRAPH_GRAMMAR_OPTIONS,
  castShadow: true,
  receiveShadow: true,
  frustumCulled: true,
  batchMode: 'merged',
  materialVariant: 'auto',
  showDecorations: true,
  showGraphOverlay: false
}

/** Summary telemetry reported by {@link GraphGrammarModel.stats}. */
export interface GraphGrammarModelStats {
  readonly status: SynthesisStatus
  readonly solveMs: number
  readonly steps: number
  readonly backtracks: number
  readonly restarts: number
  readonly vertices: number
  readonly halfEdges: number
  readonly boundedFaces: number
  readonly nullSpaceDim: number
  readonly grammarRules: number
  readonly primitives: number
  readonly geometrySamples: number
  readonly placements: number
  readonly drawCalls: number
  readonly instances: number
  readonly materialVariant: string
  readonly usedFallbackAssets: boolean
}

interface PaletteColors {
  readonly masonry: string
  readonly plinth: string
  readonly trim: string
  readonly roof: string
  readonly mansard: string
  readonly courtyard: string
  readonly frame: string
  readonly glass: string
}

const VARIANT_PALETTES: Record<string, PaletteColors> = {
  default: {
    masonry: '#b8947a',
    plinth: '#6e6a64',
    trim: '#cfc6b8',
    roof: '#4b4e52',
    mansard: '#414952',
    courtyard: '#9b968c',
    frame: '#3d3935',
    glass: '#2d3f4d'
  },
  brownstone: {
    masonry: '#875644',
    plinth: '#5e4b42',
    trim: '#a98d78',
    roof: '#464544',
    mansard: '#3c4047',
    courtyard: '#8e867c',
    frame: '#332824',
    glass: '#263643'
  },
  limestone: {
    masonry: '#cfc5b2',
    plinth: '#847e74',
    trim: '#e2dacb',
    roof: '#56595d',
    mansard: '#4d5861',
    courtyard: '#aca69b',
    frame: '#494744',
    glass: '#304352'
  },
  industrial: {
    masonry: '#9a7e6e',
    plinth: '#585c60',
    trim: '#7d8287',
    roof: '#3f4348',
    mansard: '#394048',
    courtyard: '#7e8182',
    frame: '#2b2f33',
    glass: '#253540'
  }
}

function getPaletteColors(variant: string): PaletteColors {
  return VARIANT_PALETTES[variant] ?? VARIANT_PALETTES.default
}

// biome-ignore lint/suspicious/noExplicitAny: TSL node graphs are dynamically typed in three/tsl
type TslNode = any

type GrammarSurfaceKind = 'masonry' | 'plinth' | 'trim' | 'slate' | 'roof' | 'courtyard' | 'metal'

/** Screen-space derivative bump mapping (Mikkelsen 2010), guarded against degenerate triangles. */
function bumpNormalFromHeight(height: TslNode, strength: number): TslNode {
  const sx = dFdx(positionView as TslNode) as TslNode
  const sy = dFdy(positionView as TslNode) as TslNode
  const n = normalView as TslNode
  const r1 = sy.cross(n) as TslNode
  const r2 = n.cross(sx) as TslNode
  const det = sx.dot(r1) as TslNode
  const dh = (vec2(dFdx(height), dFdy(height)) as TslNode).mul(strength) as TslNode
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2))) as TslNode
  const perturbed = det.abs().mul(n).sub(grad) as TslNode
  return normalize(select(dot(perturbed, perturbed).greaterThan(1e-20), perturbed, n) as TslNode)
}

/** Orientation-invariant horizontal world-metre coordinate along arbitrary wall/roof angles. */
function worldWallHorizontalCoord(): TslNode {
  const nHoriz = vec2(normalWorld.x, normalWorld.z) as TslNode
  const horizLen = max(length(nHoriz), float(0.001)) as TslNode
  const tangent = vec3((normalWorld.z as TslNode).negate(), float(0), normalWorld.x) as TslNode
  const wallU = dot(positionWorld as TslNode, tangent).div(horizLen) as TslNode
  const isWall = smoothstep(0.35, 0.7, horizLen) as TslNode
  return mix(positionWorld.x as TslNode, wallU, isWall)
}

/** Anti-aliased running-bond stone/slate pattern with distance fade and per-block hash variation. */
function runningBondMask(
  u: TslNode,
  v: TslNode,
  tileW: number,
  tileH: number,
  jointHalf: number
): { readonly joint: TslNode; readonly tone: TslNode; readonly bevel: TslNode } {
  const row = floor(v.div(tileH)) as TslNode
  const xShifted = u.div(tileW).add(row.mod(2).mul(0.5)) as TslNode
  const col = floor(xShifted) as TslNode
  const fu = fract(xShifted).sub(0.5).mul(tileW) as TslNode
  const fv = fract(v.div(tileH)).sub(0.5).mul(tileH) as TslNode
  const distToEdge = min(float(tileW * 0.5).sub(fu.abs()), float(tileH * 0.5).sub(fv.abs())) as TslNode
  const aa = clamp(max(length(fwidth(vec2(u, v))), float(1e-4)), 1e-4, 0.14) as TslNode
  const fade = float(1).sub(
    smoothstep(0.18, 0.58, max((fwidth(u) as TslNode).div(tileW), (fwidth(v) as TslNode).div(tileH)))
  ) as TslNode
  const joint = float(1)
    .sub(smoothstep(float(jointHalf), float(jointHalf).add(aa.mul(1.6)), distToEdge))
    .mul(fade) as TslNode
  const bevel = mix(float(1), smoothstep(float(jointHalf), float(jointHalf + 0.055), distToEdge), fade) as TslNode
  const cellHash = hash(col.add(4096).add(row.add(4096).mul(733))) as TslNode
  const tone = float(1).add(cellHash.sub(0.5).mul(0.13).mul(fade)) as TslNode
  return { joint, tone, bevel }
}

/** Build a procedural `threejs-sky`-backed architectural surface material for graph-grammar shells and tiles. */
function createGrammarSurfaceMaterial(
  kind: GrammarSurfaceKind,
  baseHex: string,
  roughness: number,
  metalness: number
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ color: baseHex, roughness, metalness })
  const baseCol = vec3(mat.color.r, mat.color.g, mat.color.b) as TslNode
  const wallU = worldWallHorizontalCoord()
  const wallV = positionWorld.y as TslNode
  const isSide = smoothstep(0.35, 0.75, length(vec2(normalWorld.x, normalWorld.z))) as TslNode
  const topMask = smoothstep(0.55, 0.85, normalWorld.y as TslNode) as TslNode

  if (kind === 'masonry') {
    const relief = worldMicroReliefNode({
      macroScale: 0.42,
      grainScale: 7.5,
      albedoContrast: 0.14,
      roughnessContrast: 0.09,
      fadeStart: 20,
      fadeEnd: 140
    })
    const bond = runningBondMask(wallU, wallV, 0.95, 0.42, 0.011)
    const wallJoint = bond.joint.mul(isSide) as TslNode
    const blockTone = mix(float(1), bond.tone, isSide) as TslNode
    const blockBevel = mix(float(1), bond.bevel, isSide) as TslNode
    const damp = float(1)
      .sub(smoothstep(0.0, 1.4, positionLocal.y as TslNode))
      .mul(0.14) as TslNode
    const litStone = baseCol
      .mul(relief.albedoMod as TslNode)
      .mul(blockTone)
      .mul(mix(float(0.84), float(1), blockBevel))
      .mul(float(1).sub(damp)) as TslNode
    mat.colorNode = mix(litStone, baseCol.mul(0.56), wallJoint.mul(0.75))
    const roughVal = clamp(
      float(roughness)
        .add(relief.roughnessMod as TslNode)
        .add(wallJoint.mul(0.1))
        .add(damp.mul(0.2)),
      0.35,
      0.98
    ) as TslNode
    mat.roughnessNode = specularAARoughnessNode(roughVal, 0.44)
    const bumpH = (relief.bumpHeight as TslNode)
      .mul(0.7)
      .add(bond.bevel.mul(0.3).mul(isSide))
      .sub(wallJoint.mul(0.55)) as TslNode
    mat.normalNode = bumpNormalFromHeight(bumpH, 0.065)
    applyContactAO(mat, { space: 'local', height: 1.15, strength: 0.36, creviceStrength: 0.24, floor: 0.4 })
    return mat
  }

  if (kind === 'plinth') {
    const relief = worldMicroReliefNode({
      macroScale: 0.52,
      grainScale: 9.2,
      albedoContrast: 0.16,
      roughnessContrast: 0.1,
      fadeStart: 18,
      fadeEnd: 130
    })
    const bond = runningBondMask(wallU, wallV, 0.85, 0.38, 0.015)
    const wallJoint = bond.joint.mul(isSide) as TslNode
    const blockTone = mix(float(1), bond.tone, isSide) as TslNode
    const blockBevel = mix(float(1), bond.bevel, isSide) as TslNode
    const litStone = baseCol
      .mul(relief.albedoMod as TslNode)
      .mul(blockTone)
      .mul(mix(float(0.82), float(1), blockBevel)) as TslNode
    mat.colorNode = mix(litStone, baseCol.mul(0.5), wallJoint.mul(0.82))
    const roughVal = clamp(
      float(roughness)
        .add(relief.roughnessMod as TslNode)
        .add(wallJoint.mul(0.08)),
      0.42,
      0.98
    ) as TslNode
    mat.roughnessNode = specularAARoughnessNode(roughVal, 0.44)
    const bumpH = (relief.bumpHeight as TslNode)
      .mul(0.65)
      .add(bond.bevel.mul(0.35).mul(isSide))
      .sub(wallJoint.mul(0.65)) as TslNode
    mat.normalNode = bumpNormalFromHeight(bumpH, 0.085)
    applyContactAO(mat, { space: 'local', height: 0.85, strength: 0.44, creviceStrength: 0.26, floor: 0.36 })
    return mat
  }

  if (kind === 'trim') {
    const relief = worldMicroReliefNode({
      macroScale: 0.58,
      grainScale: 10.0,
      albedoContrast: 0.11,
      roughnessContrast: 0.07,
      fadeStart: 18,
      fadeEnd: 130
    })
    const bond = runningBondMask(wallU, wallV, 1.2, 0.55, 0.008)
    const litTrim = baseCol.mul(relief.albedoMod as TslNode).mul(bond.tone) as TslNode
    mat.colorNode = mix(litTrim, baseCol.mul(0.65), bond.joint.mul(0.35))
    const roughVal = clamp(float(roughness).add(relief.roughnessMod as TslNode), 0.32, 0.96) as TslNode
    mat.roughnessNode = specularAARoughnessNode(roughVal, 0.42)
    const bumpH = (relief.bumpHeight as TslNode).mul(0.85).sub(bond.joint.mul(0.25)) as TslNode
    mat.normalNode = bumpNormalFromHeight(bumpH, 0.045)
    applyContactAO(mat, { space: 'local', height: 0.75, strength: 0.32, creviceStrength: 0.28, floor: 0.42 })
    return mat
  }

  if (kind === 'slate') {
    const relief = worldMicroReliefNode({
      macroScale: 0.6,
      grainScale: 11.5,
      albedoContrast: 0.15,
      roughnessContrast: 0.12,
      fadeStart: 18,
      fadeEnd: 135
    })
    const slateV = (positionWorld.y as TslNode).mul(1.15) as TslNode
    const bond = runningBondMask(wallU, slateV, 0.42, 0.32, 0.009)
    const shingleGrad = fract(slateV.div(0.32)) as TslNode
    const litSlate = baseCol
      .mul(relief.albedoMod as TslNode)
      .mul(bond.tone)
      .mul(float(0.88).add(shingleGrad.mul(0.16))) as TslNode
    mat.colorNode = mix(litSlate, baseCol.mul(0.46), bond.joint.mul(0.72))
    const roughVal = clamp(
      float(roughness)
        .add(relief.roughnessMod as TslNode)
        .add(bond.joint.mul(0.14)),
      0.28,
      0.95
    ) as TslNode
    mat.roughnessNode = specularAARoughnessNode(roughVal, 0.48)
    const bumpH = (relief.bumpHeight as TslNode)
      .mul(0.45)
      .add(shingleGrad.mul(0.42))
      .sub(bond.joint.mul(0.5)) as TslNode
    mat.normalNode = bumpNormalFromHeight(bumpH, 0.075)
    applyContactAO(mat, { space: 'local', height: 0.5, strength: 0.18, creviceStrength: 0.26, floor: 0.45 })
    return mat
  }

  if (kind === 'courtyard') {
    const relief = worldMicroReliefNode({
      macroScale: 0.46,
      grainScale: 9.0,
      albedoContrast: 0.12,
      roughnessContrast: 0.09,
      fadeStart: 18,
      fadeEnd: 130
    })
    const bond = runningBondMask(positionWorld.x as TslNode, positionWorld.z as TslNode, 0.9, 0.9, 0.014)
    const paverMask = topMask
    const litPaver = baseCol
      .mul(relief.albedoMod as TslNode)
      .mul(mix(float(1), bond.tone, paverMask))
      .mul(mix(float(1), bond.bevel, paverMask)) as TslNode
    mat.colorNode = mix(litPaver, baseCol.mul(0.55), bond.joint.mul(0.78).mul(paverMask))
    const roughVal = clamp(
      float(roughness)
        .add(relief.roughnessMod as TslNode)
        .add(bond.joint.mul(0.1).mul(paverMask)),
      0.45,
      0.98
    ) as TslNode
    mat.roughnessNode = specularAARoughnessNode(roughVal, 0.42)
    const bumpH = (relief.bumpHeight as TslNode)
      .mul(0.6)
      .add(bond.bevel.mul(0.4).mul(paverMask))
      .sub(bond.joint.mul(0.5).mul(paverMask)) as TslNode
    mat.normalNode = bumpNormalFromHeight(bumpH, 0.05)
    applyContactAO(mat, { space: 'local', height: 0.35, strength: 0.2, creviceStrength: 0.18, floor: 0.5 })
    return mat
  }

  if (kind === 'metal') {
    const relief = worldMicroReliefNode({
      macroScale: 0.85,
      grainScale: 16.0,
      albedoContrast: 0.08,
      roughnessContrast: 0.1,
      fadeStart: 14,
      fadeEnd: 100
    })
    mat.colorNode = baseCol.mul(relief.albedoMod as TslNode)
    const roughVal = clamp(float(roughness).add(relief.roughnessMod as TslNode), 0.16, 0.92) as TslNode
    mat.roughnessNode = specularAARoughnessNode(roughVal, 0.46)
    mat.normalNode = bumpNormalFromHeight(relief.bumpHeight as TslNode, 0.025)
    applyContactAO(mat, { space: 'local', height: 0.5, strength: 0.25, creviceStrength: 0.24, floor: 0.42 })
    return mat
  }

  // 'roof' (granular EPDM / gravel ballast)
  const relief = worldMicroReliefNode({
    macroScale: 0.4,
    grainScale: 14.0,
    albedoContrast: 0.14,
    roughnessContrast: 0.1,
    fadeStart: 16,
    fadeEnd: 120
  })
  mat.colorNode = baseCol.mul(relief.albedoMod as TslNode)
  const roughVal = clamp(float(roughness).add(relief.roughnessMod as TslNode), 0.45, 0.98) as TslNode
  mat.roughnessNode = specularAARoughnessNode(roughVal, 0.45)
  mat.normalNode = bumpNormalFromHeight(relief.bumpHeight as TslNode, 0.055)
  applyContactAO(mat, { space: 'local', height: 0.4, strength: 0.16, creviceStrength: 0.24, floor: 0.48 })
  return mat
}

/** Build a physical Schlick Fresnel glazing material (or solar array glazing) backed by `threejs-sky`. */
function createGrammarGlassMaterial(
  interiorHex: string,
  skyReflectHex = '#8fb4d8',
  isSolar = false
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({
    color: interiorHex,
    roughness: isSolar ? 0.12 : 0.06,
    metalness: isSolar ? 0.22 : 0.08
  })
  applyPhysicalGlass(mat, {
    interiorColor: interiorHex,
    skyReflectColor: skyReflectHex,
    f0: isSolar ? 0.08 : 0.06,
    roughness: isSolar ? 0.12 : 0.06,
    metalness: isSolar ? 0.22 : 0.08,
    reflectStrength: isSolar ? 1.05 : 1.18
  })
  if (isSolar) {
    const cellU = fract((positionWorld.x as TslNode).mul(3.0)) as TslNode
    const cellV = fract((positionWorld.z as TslNode).mul(3.0)) as TslNode
    const gridEdge = min(min(cellU, float(1).sub(cellU)), min(cellV, float(1).sub(cellV))) as TslNode
    const gridLine = float(1).sub(smoothstep(0.02, 0.045, gridEdge)) as TslNode
    const fresnel = glassFresnelColorNode({
      interiorColor: interiorHex,
      skyReflectColor: skyReflectHex,
      f0: 0.08,
      reflectStrength: 1.05
    }) as TslNode
    mat.colorNode = mix(fresnel, vec3(0.45, 0.52, 0.6), gridLine.mul(0.55))
  }
  applyContactAO(mat, { space: 'local', height: 0.6, strength: 0.14, creviceStrength: 0.14, floor: 0.55 })
  mat.envMapIntensity = 1.4
  return mat
}

/** Build a procedural corner pilaster asset (`gram_corner_pilaster`) that bridges arbitrary continuous wall angles. */
function buildCornerPilasterAsset(trimMat: Material, variantTrimMats?: Record<string, Material>): LoadedAsset {
  // Subtle octagonal architectural column spanning y ∈ [0, 3.2] with capital and base molding.
  const shaft = new CylinderGeometry(0.24, 0.27, 3.2, 8)
  shaft.translate(0, 1.6, 0)
  const base = new CylinderGeometry(0.32, 0.34, 0.24, 8)
  base.translate(0, 0.12, 0)
  const cap = new CylinderGeometry(0.32, 0.25, 0.22, 8)
  cap.translate(0, 3.09, 0)
  const merged = mergeBakedGeometries([
    { geometry: shaft, matrix: new Matrix4() },
    { geometry: base, matrix: new Matrix4() },
    { geometry: cap, matrix: new Matrix4() }
  ])
  shaft.dispose()
  base.dispose()
  cap.dispose()
  if (!merged) {
    throw new Error('Failed to merge corner pilaster geometry')
  }

  return {
    id: 'gram_corner_pilaster',
    parts: [
      {
        geometry: merged,
        material: trimMat,
        localMatrix: new Matrix4(),
        variantMaterials: variantTrimMats
      }
    ],
    ownedGeometries: [merged],
    ownedMaterials: []
  }
}

/**
 * Create a self-contained procedural architectural {@link AssetLibrary} for graph-grammar facades,
 * balconies, entrances, cornices, corner pilasters, and rooftop equipment (used as zero-network
 * synthetic fallback and in Node tests).
 */
export function createSyntheticGrammarAssetLibrary(): AssetLibrary {
  const matWall = createGrammarSurfaceMaterial('masonry', '#b79177', 0.88, 0.02)
  const matGround = createGrammarSurfaceMaterial('plinth', '#8f887d', 0.9, 0.02)
  const matTrim = createGrammarSurfaceMaterial('trim', '#d5cdc0', 0.78, 0.03)
  const matFrame = createGrammarSurfaceMaterial('metal', '#393735', 0.45, 0.35)
  const matGlass = createGrammarGlassMaterial('#132230', '#8fb4d8', false)
  const matMetal = createGrammarSurfaceMaterial('metal', '#787e84', 0.44, 0.62)
  const matSolar = createGrammarGlassMaterial('#122038', '#7aa4d2', true)

  const variantWallMats: Record<string, Material> = {}
  const variantTrimMats: Record<string, Material> = {}
  for (const [name, pal] of Object.entries(VARIANT_PALETTES)) {
    variantWallMats[name] = createGrammarSurfaceMaterial('masonry', pal.masonry, 0.88, 0.02)
    variantTrimMats[name] = createGrammarSurfaceMaterial('trim', pal.trim, 0.78, 0.03)
  }

  const sharedMats: Material[] = [
    matWall,
    matGround,
    matTrim,
    matFrame,
    matGlass,
    matMetal,
    matSolar,
    ...Object.values(variantWallMats),
    ...Object.values(variantTrimMats)
  ]

  const makeBox = (w: number, h: number, d: number, x: number, y: number, z: number): BufferGeometry => {
    const g = new BoxGeometry(w, h, d)
    g.translate(x, y, z)
    return g
  }

  const makeAsset = (
    id: string,
    groups: readonly {
      mat: Material
      variantMats?: Record<string, Material>
      boxes: readonly (readonly [number, number, number, number, number, number])[]
    }[]
  ): LoadedAsset => {
    const parts: AssetMeshPart[] = []
    const ownedGeometries: BufferGeometry[] = []
    for (const grp of groups) {
      const geos = grp.boxes.map(([w, h, d, x, y, z]) => makeBox(w, h, d, x, y, z))
      const merged = mergeBakedGeometries(geos.map((g) => ({ geometry: g, matrix: new Matrix4() })))
      for (const g of geos) g.dispose()
      if (!merged) continue
      ownedGeometries.push(merged)
      parts.push({
        geometry: merged,
        material: grp.mat,
        localMatrix: new Matrix4(),
        variantMaterials: grp.variantMats
      })
    }
    return { id, parts, ownedGeometries, ownedMaterials: [] }
  }

  // Facade plane sits at z = +1.32 (matching real WFC tileset convention!).
  const assets: LoadedAsset[] = [
    makeAsset('gram_ground_plain', [
      { mat: matGround, boxes: [[3.0, 3.2, 0.4, 0, 1.6, 1.12]] },
      {
        mat: matTrim,
        variantMats: variantTrimMats,
        boxes: [
          [3.0, 0.24, 0.52, 0, 0.12, 1.16],
          [3.0, 0.16, 0.5, 0, 3.12, 1.16]
        ]
      }
    ]),
    makeAsset('gram_ground_window', [
      { mat: matGround, boxes: [[3.0, 3.2, 0.4, 0, 1.6, 1.12]] },
      {
        mat: matTrim,
        variantMats: variantTrimMats,
        boxes: [
          [3.0, 0.24, 0.52, 0, 0.12, 1.16],
          [1.65, 0.14, 0.22, 0, 0.86, 1.32],
          [1.65, 0.18, 0.22, 0, 2.66, 1.32]
        ]
      },
      { mat: matFrame, boxes: [[1.52, 1.72, 0.14, 0, 1.75, 1.31]] },
      { mat: matGlass, boxes: [[1.32, 1.52, 0.08, 0, 1.75, 1.35]] }
    ]),
    makeAsset('gram_ground_storefront', [
      { mat: matGround, boxes: [[3.0, 3.2, 0.4, 0, 1.6, 1.12]] },
      { mat: matTrim, variantMats: variantTrimMats, boxes: [[3.0, 0.22, 0.52, 0, 3.09, 1.18]] },
      { mat: matFrame, boxes: [[2.42, 2.38, 0.18, 0, 1.42, 1.32]] },
      { mat: matGlass, boxes: [[2.22, 2.12, 0.1, 0, 1.44, 1.37]] }
    ]),
    makeAsset('gram_ground_entrance', [
      { mat: matGround, boxes: [[3.0, 3.2, 0.4, 0, 1.6, 1.12]] },
      {
        mat: matTrim,
        variantMats: variantTrimMats,
        boxes: [
          [2.05, 0.26, 0.42, 0, 2.75, 1.38],
          [0.24, 2.7, 0.34, -0.92, 1.35, 1.34],
          [0.24, 2.7, 0.34, 0.92, 1.35, 1.34]
        ]
      },
      { mat: matFrame, boxes: [[1.48, 2.55, 0.16, 0, 1.28, 1.32]] },
      { mat: matGlass, boxes: [[1.18, 1.85, 0.1, 0, 1.52, 1.36]] }
    ]),
    makeAsset('gram_upper_plain', [
      { mat: matWall, variantMats: variantWallMats, boxes: [[3.0, 3.2, 0.4, 0, 1.6, 1.12]] },
      { mat: matTrim, variantMats: variantTrimMats, boxes: [[3.0, 0.12, 0.46, 0, 0.06, 1.14]] }
    ]),
    makeAsset('gram_upper_window', [
      { mat: matWall, variantMats: variantWallMats, boxes: [[3.0, 3.2, 0.4, 0, 1.6, 1.12]] },
      {
        mat: matTrim,
        variantMats: variantTrimMats,
        boxes: [
          [1.68, 0.14, 0.22, 0, 0.84, 1.34],
          [1.68, 0.18, 0.22, 0, 2.58, 1.34]
        ]
      },
      {
        mat: matFrame,
        boxes: [
          [1.5, 1.64, 0.14, 0, 1.71, 1.31],
          [0.08, 1.56, 0.18, 0, 1.71, 1.34]
        ]
      },
      { mat: matGlass, boxes: [[1.34, 1.48, 0.08, 0, 1.71, 1.34]] }
    ]),
    makeAsset('gram_upper_balcony', [
      { mat: matWall, variantMats: variantWallMats, boxes: [[3.0, 3.2, 0.4, 0, 1.6, 1.12]] },
      {
        mat: matTrim,
        variantMats: variantTrimMats,
        boxes: [
          [2.1, 0.18, 0.9, 0, 0.22, 1.65],
          [1.68, 0.18, 0.22, 0, 2.62, 1.34]
        ]
      },
      {
        mat: matFrame,
        boxes: [
          [1.52, 2.28, 0.14, 0, 1.4, 1.31],
          [2.06, 0.08, 0.08, 0, 1.12, 2.04],
          [0.08, 0.85, 0.08, -0.98, 0.68, 2.04],
          [0.08, 0.85, 0.08, 0.98, 0.68, 2.04],
          [0.06, 0.85, 0.06, -0.48, 0.68, 2.04],
          [0.06, 0.85, 0.06, 0.48, 0.68, 2.04]
        ]
      },
      { mat: matGlass, boxes: [[1.34, 2.1, 0.08, 0, 1.4, 1.34]] }
    ]),
    makeAsset('gram_cornice', [
      {
        mat: matTrim,
        variantMats: variantTrimMats,
        boxes: [
          [3.04, 0.34, 0.65, 0, 0.24, 1.32],
          [3.08, 0.22, 0.86, 0, 0.52, 1.42]
        ]
      }
    ]),
    makeAsset('gram_roof_parapet', [
      { mat: matTrim, variantMats: variantTrimMats, boxes: [[3.02, 0.72, 0.36, 0, 0.36, 1.26]] }
    ]),
    makeAsset('gram_roof_hvac', [
      {
        mat: matMetal,
        boxes: [
          [1.9, 0.95, 1.4, 0, 0.48, 0],
          [0.85, 0.25, 0.85, -0.4, 1.05, 0],
          [0.65, 0.22, 0.65, 0.55, 1.02, 0.15]
        ]
      }
    ]),
    makeAsset('gram_roof_skylight', [
      { mat: matFrame, boxes: [[2.1, 0.34, 1.5, 0, 0.17, 0]] },
      { mat: matGlass, boxes: [[1.88, 0.28, 1.28, 0, 0.26, 0]] }
    ]),
    makeAsset('gram_roof_solar', [
      { mat: matMetal, boxes: [[2.0, 0.28, 1.3, 0, 0.14, 0]] },
      { mat: matSolar, boxes: [[2.2, 0.08, 1.5, 0, 0.34, 0]] }
    ]),
    buildCornerPilasterAsset(matTrim, variantTrimMats)
  ]

  return new AssetLibrary(assets, sharedMats, Object.keys(VARIANT_PALETTES))
}

/**
 * Load a real Blender WFC tileset (`/assets/wfc/tileset.json` + GLBs) for graph-grammar facade
 * decoration with automatic transient retry (safe while Blender assets re-export in dev) and
 * automatic injection of the procedural corner-pilaster asset.
 */
export async function loadGrammarDecorationLibrary(
  tilesetUrl: string,
  options?: LoadAssetLibraryOptions & {
    readonly fetch?: typeof fetch
    readonly retries?: number
    readonly materialFamily?: 'brick' | 'stone' | 'siding'
  }
): Promise<{
  readonly library: AssetLibrary
  readonly catalog: DecorationCatalogMapping
  readonly manifestName: string
}> {
  const retries = Math.max(1, options?.retries ?? 3)
  let lastError: unknown = null

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const manifest = await loadTilesetManifest(tilesetUrl, { fetch: options?.fetch })
      const catalog = buildDecorationCatalogFromTileset(manifest, options?.materialFamily ?? 'brick')

      // Load ONLY the tiles referenced by the decoration catalog (fast, lean memory!).
      const neededIds = new Set<string>([
        ...catalog.groundPlain,
        ...catalog.groundWindow,
        ...catalog.groundStorefront,
        ...catalog.groundEntrance,
        ...catalog.upperPlain,
        ...catalog.upperWindow,
        ...catalog.upperBalcony,
        ...catalog.cornice,
        ...catalog.roofEdge,
        ...catalog.roofProps
      ])
      const subsetManifest = {
        ...manifest,
        tiles: manifest.tiles.filter((t) => neededIds.has(t.id))
      }
      const defaultBase = tilesetUrl.includes('/') ? tilesetUrl.slice(0, tilesetUrl.lastIndexOf('/') + 1) : ''
      const library = await loadAssetLibrary(subsetManifest, {
        ...options,
        baseUrl: options?.baseUrl ?? defaultBase
      })

      // Add procedural corner pilaster matching each KHR_materials_variants palette.
      const variantTrimMats: Record<string, Material> = {}
      for (const [name, pal] of Object.entries(VARIANT_PALETTES)) {
        variantTrimMats[name] = createGrammarSurfaceMaterial('trim', pal.trim, 0.8, 0.03)
      }
      const baseTrimMat = variantTrimMats.default
      const pilaster = buildCornerPilasterAsset(baseTrimMat, variantTrimMats)
      library.set({
        ...pilaster,
        ownedMaterials: Object.values(variantTrimMats)
      })

      return { library, catalog, manifestName: manifest.name }
    } catch (err) {
      lastError = err
      if (attempt + 1 < retries) {
        const delayMs = 250 * 2 ** attempt
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

// ---------------------------------------------------------------------------
// Watertight Continuous Extruded Shell & 2D Graph Overlay
// ---------------------------------------------------------------------------

/** Build a `THREE.Shape` in the 2D synthesis plane `(x, y)` (rotated into XZ when mounted). */
function contourToShape(outer: readonly Vec2[], holes: readonly (readonly Vec2[])[]): Shape {
  const ccw = signedPolygonArea(outer) >= 0 ? outer : [...outer].reverse()
  const shape = new Shape()
  shape.moveTo(ccw[0][0], ccw[0][1])
  for (let i = 1; i < ccw.length; i++) {
    shape.lineTo(ccw[i][0], ccw[i][1])
  }
  shape.closePath()

  for (const hole of holes) {
    if (hole.length < 3) continue
    const cw = signedPolygonArea(hole) <= 0 ? hole : [...hole].reverse()
    const path = new Path()
    path.moveTo(cw[0][0], cw[0][1])
    for (let i = 1; i < cw.length; i++) {
      path.lineTo(cw[i][0], cw[i][1])
    }
    path.closePath()
    shape.holes.push(path)
  }
  return shape
}

/**
 * Build sloped (`roof_slope`) and optional flat crown (`roof_flat`) `BufferGeometry` meshes from a
 * 3D `PolyhedralExample3D` for mansard or hipped roof caps, with exact world-metre slope-aligned
 * UVs (`U` horizontal along each eave, `V` up-slope from `topY`) so slate courses and standing-seam
 * metal ribs wrap cleanly around arbitrary 45°/60°/90°/120° hip angles.
 */
function buildRoofPolyhedronGeometries(
  contour: readonly Vec2[],
  topY: number,
  roofRule: 'mansard' | 'hip',
  capHeight: number
): {
  readonly slopeGeometry: BufferGeometry
  readonly crownGeometry: BufferGeometry | null
} {
  const poly = buildPrismaticPolyhedron3D(contour, 0, topY, roofRule, capHeight)
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  let crownPts2D: Vec2[] | null = null

  for (const face of poly.faces) {
    if (face.label === 'roof_flat') {
      // Triangulate non-convex flat crown deck via earcut (`ShapeGeometry`) to avoid diagonal creases.
      crownPts2D = face.vertexIndices.map((idx) => {
        const p = poly.vertices[idx]
        return [p[0], -p[2]] as Vec2
      })
      continue
    }
    if (face.label !== 'roof_slope') continue
    const idxs = face.vertexIndices
    if (idxs.length < 3) continue
    const [nx, ny, nz] = face.normal
    const hLen = Math.hypot(nx, nz)
    // Right-handed slope basis `(uDir, vDir, n)`: `uDir` horizontal along eave, `vDir` pointing up-slope.
    const ux = hLen > 1e-5 ? nz / hLen : 1
    const uz = hLen > 1e-5 ? -nx / hLen : 0
    // `vDir = n × uDir`: y component is `nz * ux - nx * uz = hLen`.
    const vSlopeY = Math.max(0.25, hLen)

    const p0 = poly.vertices[idxs[0]]
    const u0 = p0[0] * ux + p0[2] * uz
    const v0 = (p0[1] - topY) / vSlopeY

    for (let i = 1; i < idxs.length - 1; i++) {
      const p1 = poly.vertices[idxs[i]]
      const p2 = poly.vertices[idxs[i + 1]]
      const u1 = p1[0] * ux + p1[2] * uz
      const v1 = (p1[1] - topY) / vSlopeY
      const u2 = p2[0] * ux + p2[2] * uz
      const v2 = (p2[1] - topY) / vSlopeY

      positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2])
      normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
      uvs.push(u0, v0, u1, v1, u2, v2)
    }
  }

  const slopeGeometry = new BufferGeometry()
  slopeGeometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  slopeGeometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  slopeGeometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  slopeGeometry.computeBoundingBox()
  slopeGeometry.computeBoundingSphere()

  let crownGeometry: BufferGeometry | null = null
  if (crownPts2D && crownPts2D.length >= 3) {
    const crownShape = contourToShape(crownPts2D, [])
    const crownGeo = new ShapeGeometry(crownShape, 1)
    crownGeo.rotateX(-Math.PI / 2)
    crownGeo.translate(0, topY + capHeight, 0)
    crownGeo.computeVertexNormals()
    crownGeo.computeBoundingBox()
    crownGeo.computeBoundingSphere()
    crownGeometry = crownGeo
  }

  return { slopeGeometry, crownGeometry }
}

/** Apply exact world-metre box-projected UVs to a local-space `BoxGeometry` before placement. */
function applyMetricBoxUVs(geo: BufferGeometry): void {
  const pos = geo.getAttribute('position')
  const norm = geo.getAttribute('normal')
  const uv = geo.getAttribute('uv')
  if (!pos || !norm || !uv) return
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const ax = Math.abs(norm.getX(i))
    const ay = Math.abs(norm.getY(i))
    const az = Math.abs(norm.getZ(i))
    if (ay >= ax && ay >= az) {
      uv.setXY(i, x, z)
    } else if (az >= ax) {
      uv.setXY(i, x, y)
    } else {
      uv.setXY(i, z, y)
    }
  }
  uv.needsUpdate = true
}

/** Layer `threejs-sky` micro-relief, specular AA roughness, and contact AO onto a textured roof/shell material while preserving its PBR `DataTexture` maps. */
function enhanceTexturedShellMaterial(
  mat: MeshStandardNodeMaterial,
  aoOpts: { height: number; strength: number; creviceStrength: number; floor: number }
): MeshStandardNodeMaterial {
  const relief = worldMicroReliefNode({
    macroScale: 0.45,
    grainScale: 10.5,
    albedoContrast: 0.08,
    roughnessContrast: 0.07,
    fadeStart: 18,
    fadeEnd: 130
  })
  const uvScaled = (uv() as TslNode).mul(vec2(mat.map?.repeat.x ?? 1, mat.map?.repeat.y ?? 1)) as TslNode
  const texCol = mat.map ? (texture(mat.map, uvScaled).rgb as TslNode) : vec3(mat.color.r, mat.color.g, mat.color.b)
  mat.colorNode = texCol.mul(relief.albedoMod as TslNode)
  const roughBase = mat.roughnessMap
    ? (texture(mat.roughnessMap, uvScaled).g as TslNode).mul(mat.roughness)
    : float(mat.roughness)
  mat.roughnessNode = specularAARoughnessNode(
    clamp(roughBase.add(relief.roughnessMod as TslNode), 0.25, 0.98) as TslNode,
    0.45
  )
  mat.normalNode = mat.normalMap
    ? (normalMap(texture(mat.normalMap, uvScaled), vec2(mat.normalScale.x, mat.normalScale.y)) as TslNode)
    : bumpNormalFromHeight(relief.bumpHeight as TslNode, 0.03)
  applyContactAO(mat, { space: 'local', ...aoOpts })
  return mat
}

/**
 * Build the watertight continuous extruded architectural shell for an {@link ExtrudedBuildingSpec}
 * (ground plinth, continuous masonry volume, textured flat roof decks, brushed-stone parapets,
 * paved courtyards, and textured slate / standing-seam mansard or hip roof caps). Returns the
 * group plus all owned geometries/materials for disposal.
 */
export function buildExtrudedShellGroup(
  building: ExtrudedBuildingSpec,
  variant: string,
  shadowOpts: { castShadow: boolean; receiveShadow: boolean }
): {
  readonly group: Group
  readonly geometries: readonly BufferGeometry[]
  readonly materials: readonly Material[]
} {
  const pal = getPaletteColors(variant)
  const group = new Group()
  group.name = 'ExtrudedBuildingShell'
  const geometries: BufferGeometry[] = []

  const roofMats = createRoofShellMaterials(variant)
  const matMasonry = createGrammarSurfaceMaterial('masonry', pal.masonry, 0.88, 0.02)
  const matPlinth = createGrammarSurfaceMaterial('plinth', pal.plinth, 0.9, 0.03)
  const matTrim = enhanceTexturedShellMaterial(roofMats.trim, {
    height: 0.75,
    strength: 0.3,
    creviceStrength: 0.25,
    floor: 0.42
  })
  const matRoof = enhanceTexturedShellMaterial(roofMats.flatRoof, {
    height: 0.4,
    strength: 0.16,
    creviceStrength: 0.22,
    floor: 0.48
  })
  const matMansard = enhanceTexturedShellMaterial(roofMats.mansardRoof, {
    height: 0.5,
    strength: 0.18,
    creviceStrength: 0.24,
    floor: 0.45
  })
  const matCourtyard = enhanceTexturedShellMaterial(roofMats.courtyard, {
    height: 0.35,
    strength: 0.2,
    creviceStrength: 0.18,
    floor: 0.5
  })
  const materials: Material[] = [matMasonry, matPlinth, matTrim, matRoof, matMansard, matCourtyard]

  const addExtruded = (
    shape: Shape,
    baseY: number,
    depth: number,
    material: Material,
    bevel = false,
    bevelSize = 0.06
  ): void => {
    const geo = new ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: bevel,
      bevelThickness: bevel ? bevelSize : 0,
      bevelSize: bevel ? bevelSize : 0,
      bevelSegments: 1,
      curveSegments: 1
    })
    // Rotate Shape XY (+Z extrusion) into Three.js XZ (+Y extrusion):
    // `(x, y, z)` -> `(x, z, -y)` via `rotateX(-PI/2)`.
    geo.rotateX(-Math.PI / 2)
    geo.translate(0, baseY, 0)
    geo.computeVertexNormals()
    geometries.push(geo)
    const mesh = new Mesh(geo, material)
    mesh.castShadow = shadowOpts.castShadow
    mesh.receiveShadow = shadowOpts.receiveShadow
    group.add(mesh)
  }

  for (const vol of building.volumes) {
    if (vol.outerContour.length < 3) continue
    const shape = contourToShape(vol.outerContour, vol.holeContours)

    if (vol.isOpen || vol.floors <= 0) {
      // Paved courtyard / plaza slab.
      addExtruded(shape, 0.01, 0.14, matCourtyard, false)
      continue
    }

    // 1. Chamfered ground stone plinth (water-table ledge).
    const plinthBevel = Math.min(0.04, Math.max(0.01, building.plinthHeight * 0.12))
    addExtruded(
      shape,
      plinthBevel,
      Math.max(0.12, building.plinthHeight - plinthBevel * 2),
      matPlinth,
      true,
      plinthBevel
    )

    // 2. Main watertight masonry core.
    const bodyHeight = Math.max(0.5, vol.height - building.plinthHeight)
    addExtruded(shape, building.plinthHeight, bodyHeight, matMasonry, false)

    // 3. Roof crown & textured built-up flat roof deck:
    //    Ensure the cornice band sits strictly below the roof membrane top so the dark textured
    //    flat roof deck is always cleanly exposed (never buried by the cornice bevel).
    if (vol.roofStyle === 'mansard' || vol.roofStyle === 'hip') {
      addExtruded(shape, vol.height - 0.16, 0.14, matTrim, true)
      addExtruded(shape, vol.height - 0.02, 0.1, matRoof, false)

      const { slopeGeometry, crownGeometry } = buildRoofPolyhedronGeometries(
        vol.outerContour,
        vol.height + 0.08,
        vol.roofStyle,
        Math.min(2.1, building.floorHeight * 0.62)
      )
      geometries.push(slopeGeometry)
      const slopeMesh = new Mesh(slopeGeometry, matMansard)
      slopeMesh.castShadow = shadowOpts.castShadow
      slopeMesh.receiveShadow = shadowOpts.receiveShadow
      group.add(slopeMesh)

      if (crownGeometry) {
        geometries.push(crownGeometry)
        const crownMesh = new Mesh(crownGeometry, matRoof)
        crownMesh.castShadow = shadowOpts.castShadow
        crownMesh.receiveShadow = shadowOpts.receiveShadow
        group.add(crownMesh)
      }
    } else {
      // Subtle cornice band strictly below roof membrane top (`[height - 0.27, height - 0.02]`).
      addExtruded(shape, vol.height - 0.22, 0.15, matTrim, true)
      // Dark textured built-up membrane / gravel roof deck cleanly exposed at `height + 0.12`.
      addExtruded(shape, vol.height - 0.02, 0.14, matRoof, false)
    }
  }

  // 5. Continuous parapet walls + overhanging coping caps merged into a single draw call across
  //    every top roof perimeter segment (straight AND curved, mitering cleanly at 45°/60°/120°).
  const parapetThick = 0.3
  const copingH = 0.1
  const copingThick = parapetThick + 0.12
  const parapetEntries: { geometry: BufferGeometry; matrix: Matrix4 }[] = []
  const tempParts: BufferGeometry[] = []
  for (const seg of building.facadeSegments) {
    const topY = seg.endFloor * building.floorHeight
    const n3x = seg.outwardNormal[0]
    const n3z = -seg.outwardNormal[1]
    const ry = Math.atan2(n3x, n3z)
    const midX = (seg.start[0] + seg.end[0]) * 0.5 - n3x * (parapetThick * 0.25)
    const midZ = -((seg.start[1] + seg.end[1]) * 0.5) - n3z * (parapetThick * 0.25)

    const wallH = Math.max(0.12, building.parapetHeight - copingH)
    const wallGeo = new BoxGeometry(seg.length + 0.34, wallH, parapetThick)
    applyMetricBoxUVs(wallGeo)
    wallGeo.rotateY(ry)
    wallGeo.translate(midX, topY + wallH * 0.5, midZ)
    tempParts.push(wallGeo)
    parapetEntries.push({ geometry: wallGeo, matrix: new Matrix4() })

    const copingGeo = new BoxGeometry(seg.length + 0.44, copingH, copingThick)
    applyMetricBoxUVs(copingGeo)
    copingGeo.rotateY(ry)
    copingGeo.translate(midX, topY + wallH + copingH * 0.5, midZ)
    tempParts.push(copingGeo)
    parapetEntries.push({ geometry: copingGeo, matrix: new Matrix4() })
  }
  const mergedParapets = mergeBakedGeometries(parapetEntries)
  for (const g of tempParts) g.dispose()
  if (mergedParapets) {
    geometries.push(mergedParapets)
    const mesh = new Mesh(mergedParapets, matTrim)
    mesh.castShadow = shadowOpts.castShadow
    mesh.receiveShadow = shadowOpts.receiveShadow
    group.add(mesh)
  }

  return { group, geometries, materials }
}

/**
 * Build a crisp 2D schematic overlay of the solved planar graph (edges/curves + vertex markers)
 * suspended cleanly above the building roofline plus a ground-plane perimeter frame so the
 * underlying half-edge graph and Bézier curves stay unobstructed in demos and screenshots.
 */
export function buildPlanarGraphOverlay(
  embedded: EmbeddedPlanarGraph,
  roofElevation = 0
): {
  readonly group: Group
  readonly geometries: readonly BufferGeometry[]
  readonly materials: readonly Material[]
} {
  const group = new Group()
  group.name = 'PlanarGraphOverlay'
  const geometries: BufferGeometry[] = []
  const matEdge = new LineBasicMaterial({ color: new Color('#19c2ff') })
  const matCurve = new LineBasicMaterial({ color: new Color('#ffb833') })
  const matDrop = new LineBasicMaterial({ color: new Color('#4f8fa8') })
  const matVertex = new MeshStandardNodeMaterial({ color: '#ff5252', roughness: 0.35, metalness: 0.1 })
  const materials: Material[] = [matEdge, matCurve, matDrop, matVertex]

  const yLift = roofElevation > 0.5 ? roofElevation + 1.9 : 0.12
  for (const curve of embedded.edgeCurves.values()) {
    const pts: number[] = []
    for (const p of curve.points) {
      const w = toWorld3D(p, yLift)
      pts.push(w[0], w[1], w[2])
    }
    const geo = new BufferGeometry()
    geo.setAttribute('position', new Float32BufferAttribute(pts, 3))
    geometries.push(geo)
    const line = new Line(geo, Math.abs(curve.bulge) > 1e-4 ? matCurve : matEdge)
    group.add(line)
  }

  // Vertex pins at graph vertices on the floating schematic plane + thin vertical plumb lines.
  const pinGeo = new CylinderGeometry(0.24, 0.24, 0.36, 12)
  geometries.push(pinGeo)
  for (const v of embedded.graph.vertices) {
    const m = new Mesh(pinGeo, matVertex)
    const [wx, wy, wz] = toWorld3D(v.position, yLift)
    m.position.set(wx, wy, wz)
    group.add(m)

    if (roofElevation > 0.5) {
      const plumbGeo = new BufferGeometry()
      plumbGeo.setAttribute('position', new Float32BufferAttribute([wx, 0.05, wz, wx, yLift - 0.18, wz], 3))
      geometries.push(plumbGeo)
      group.add(new Line(plumbGeo, matDrop))
    }
  }

  // Outer footprint bounding highlight loop on the ground plane (closed `Line` for WebGPURenderer).
  const [minX, minY, maxX, maxY] = embedded.bounds2D
  const pad = 1.2
  const boxPts = [
    ...toWorld3D([minX - pad, minY - pad], 0.05),
    ...toWorld3D([maxX + pad, minY - pad], 0.05),
    ...toWorld3D([maxX + pad, maxY + pad], 0.05),
    ...toWorld3D([minX - pad, maxY + pad], 0.05),
    ...toWorld3D([minX - pad, minY - pad], 0.05)
  ]
  const boxGeo = new BufferGeometry()
  boxGeo.setAttribute('position', new Float32BufferAttribute(boxPts, 3))
  geometries.push(boxGeo)
  group.add(new Line(boxGeo, matEdge))

  return { group, geometries, materials }
}

/**
 * Imperative three.js wrapper combining {@link GraphGrammarGenerator}, watertight continuous
 * extrusion, and shared {@link InstancedSynthesisView} tile/module decoration.
 *
 * Follows repo conventions: parametric JSON options, `set`/`reset`, `.object`, `update()`,
 * `dispose()`, `stats()`, and `static createWithFallback()`.
 */
export class GraphGrammarModel {
  /** Root `Group` to add to your three.js scene. */
  readonly object: Group
  /** Pure-TS grid-free graph grammar generator. */
  readonly generator: GraphGrammarGenerator
  /** Shared per-material batched view rendering decorative facade/roof modules. */
  readonly view: InstancedSynthesisView
  /** Active asset library (real Blender tileset GLBs or synthetic architectural library). */
  readonly library: AssetLibrary
  /** Whether synthetic fallback assets were used instead of real GLBs. */
  readonly usedFallbackAssets: boolean

  private readonly ownsLibrary: boolean
  private readonly shellContainer: Group
  private readonly overlayContainer: Group
  private shellGeos: BufferGeometry[] = []
  private shellMats: Material[] = []
  private overlayGeos: BufferGeometry[] = []
  private overlayMats: Material[] = []
  private currentOptions: GraphGrammarModelOptions
  private lastResult: SynthesisResult<GraphGrammarPayload> | null = null
  private isDisposed = false

  constructor(
    source: CompiledGraphGrammar | PlanarGraph | readonly PlanarGraph[] | ArchitecturalExamplePreset,
    library: AssetLibrary,
    options?: Partial<GraphGrammarModelOptions>,
    buildOptions?: GrammarBuildOptions,
    ownsLibrary = false,
    usedFallbackAssets = false
  ) {
    this.library = library
    this.ownsLibrary = ownsLibrary
    this.usedFallbackAssets = usedFallbackAssets
    this.currentOptions = {
      ...DEFAULT_GRAPH_GRAMMAR_MODEL_OPTIONS,
      ...options,
      curvedEdges: {
        ...DEFAULT_GRAPH_GRAMMAR_MODEL_OPTIONS.curvedEdges,
        ...options?.curvedEdges
      },
      extrusion: {
        ...DEFAULT_GRAPH_GRAMMAR_MODEL_OPTIONS.extrusion,
        ...options?.extrusion
      }
    }

    this.generator = new GraphGrammarGenerator(source, this.currentOptions, buildOptions)
    this.object = new Group()
    this.object.name = `GraphGrammarModel(${this.generator.grammar.name})`

    this.shellContainer = new Group()
    this.shellContainer.name = 'ShellContainer'
    this.overlayContainer = new Group()
    this.overlayContainer.name = 'OverlayContainer'

    this.view = new InstancedSynthesisView({
      castShadow: this.currentOptions.castShadow,
      receiveShadow: this.currentOptions.receiveShadow,
      frustumCulled: this.currentOptions.frustumCulled,
      batchMode: this.currentOptions.batchMode,
      materialVariant: this.resolveMaterialVariant()
    })

    this.object.add(this.shellContainer, this.view.object, this.overlayContainer)
    this.solve()
  }

  /**
   * Async factory that attempts to load real Blender WFC tileset GLBs (with retry) and
   * automatically falls back to {@link createSyntheticGrammarAssetLibrary} when unavailable.
   */
  static async createWithFallback(
    source: CompiledGraphGrammar | PlanarGraph | readonly PlanarGraph[] | ArchitecturalExamplePreset,
    tilesetUrls: readonly string[] | null,
    options?: Partial<GraphGrammarModelOptions>,
    buildOptions?: GrammarBuildOptions,
    loaderOptions?: LoadAssetLibraryOptions & { readonly fetch?: typeof fetch; readonly retries?: number }
  ): Promise<{ readonly model: GraphGrammarModel; readonly usedFallback: boolean }> {
    if (tilesetUrls && tilesetUrls.length > 0) {
      for (const url of tilesetUrls) {
        try {
          const { library, catalog } = await loadGrammarDecorationLibrary(url, loaderOptions)
          if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
          const model = new GraphGrammarModel(
            source,
            library,
            { ...options, decorationCatalog: options?.decorationCatalog ?? catalog },
            buildOptions,
            true,
            false
          )
          return { model, usedFallback: false }
        } catch {
          // Try next URL or fall back cleanly to synthetic library.
        }
      }
    }

    const library = createSyntheticGrammarAssetLibrary()
    const model = new GraphGrammarModel(
      source,
      library,
      { ...options, decorationCatalog: options?.decorationCatalog ?? DEFAULT_SYNTHETIC_DECORATION_CATALOG },
      buildOptions,
      true,
      true
    )
    return { model, usedFallback: true }
  }

  /** Current effective options snapshot. */
  get options(): Readonly<GraphGrammarModelOptions> {
    return this.currentOptions
  }

  /** Last synthesis result. */
  get result(): SynthesisResult<GraphGrammarPayload> | null {
    return this.lastResult
  }

  /** Active resolved `KHR_materials_variants` palette name. */
  get activeMaterialVariant(): string {
    return this.resolveMaterialVariant()
  }

  private resolveMaterialVariant(): string {
    const req = this.currentOptions.materialVariant
    if (req && req !== 'auto') return req
    if (this.library.materialVariants.length > 0) {
      return pickMaterialVariantForSeed(this.currentOptions.seed, this.library.materialVariants)
    }
    return pickMaterialVariantForSeed(this.currentOptions.seed, Object.keys(VARIANT_PALETTES))
  }

  /** Re-run synthesis and rebuild the 3D shell, decorative placements, and overlay. */
  solve(override?: Partial<GraphGrammarModelOptions>): SynthesisResult<GraphGrammarPayload> {
    if (override) {
      this.currentOptions = {
        ...this.currentOptions,
        ...override,
        curvedEdges: override.curvedEdges
          ? { ...this.currentOptions.curvedEdges, ...override.curvedEdges }
          : this.currentOptions.curvedEdges,
        extrusion: override.extrusion
          ? { ...this.currentOptions.extrusion, ...override.extrusion }
          : this.currentOptions.extrusion
      }
    }
    this.generator.set(this.currentOptions)
    const res = this.generator.solve()
    this.lastResult = res
    this.rebuildVisuals(res)
    return res
  }

  /**
   * Perform a live continuous **parallel morph** along the solved graph's null-space basis
   * without changing topology or re-deriving rules.
   */
  morph(modeWeights: readonly number[]): boolean {
    if (this.lastResult?.status !== 'solved') return false
    const morphed = this.generator.morph(this.lastResult.payload, modeWeights, this.currentOptions.seed)
    if (!morphed) return false
    this.lastResult = morphed
    this.rebuildVisuals(morphed)
    return true
  }

  /** Update options and regenerate (or rebuild visuals only when display toggles change). */
  set(partial: Partial<GraphGrammarModelOptions>): this {
    const prev = this.currentOptions
    this.currentOptions = {
      ...prev,
      ...partial,
      curvedEdges: partial.curvedEdges ? { ...prev.curvedEdges, ...partial.curvedEdges } : prev.curvedEdges,
      extrusion: partial.extrusion ? { ...prev.extrusion, ...partial.extrusion } : prev.extrusion
    }

    const keys = Object.keys(partial)
    const visualOnly =
      keys.length > 0 &&
      keys.every(
        (k) =>
          k === 'showDecorations' ||
          k === 'showGraphOverlay' ||
          k === 'materialVariant' ||
          k === 'castShadow' ||
          k === 'receiveShadow' ||
          k === 'frustumCulled' ||
          k === 'batchMode'
      )

    if (visualOnly && this.lastResult) {
      this.rebuildVisuals(this.lastResult)
    } else {
      this.solve()
    }
    return this
  }

  /** Reset options back to defaults with optional overrides. */
  reset(options?: Partial<GraphGrammarModelOptions>): this {
    this.currentOptions = {
      ...DEFAULT_GRAPH_GRAMMAR_MODEL_OPTIONS,
      decorationCatalog: this.currentOptions.decorationCatalog,
      ...options
    }
    this.solve()
    return this
  }

  /** Per-frame update hook (no-op; reserved for repo model interface parity). */
  update(_dt?: number): void {
    // Static geometry until `set()` / `morph()` / `solve()` is called.
  }

  /** Return summary telemetry for HUDs and diagnostics. */
  stats(): GraphGrammarModelStats {
    const res = this.lastResult
    const emb = res?.payload.embedded
    return {
      status: res?.status ?? 'contradiction',
      solveMs: res?.stats.elapsedMs ?? 0,
      steps: res?.stats.steps ?? 0,
      backtracks: res?.stats.backtracks ?? 0,
      restarts: res?.stats.restarts ?? 0,
      vertices: emb?.graph.vertices.length ?? 0,
      halfEdges: emb?.graph.halfEdges.length ?? 0,
      boundedFaces: emb ? emb.graph.faces.filter((f) => !f.isExterior).length : 0,
      nullSpaceDim: emb?.nullSpace.dimension ?? 0,
      grammarRules: res?.payload.grammarRuleCount ?? this.generator.grammar.rules.length,
      primitives: res?.payload.primitiveCount ?? this.generator.grammar.primitives.length,
      geometrySamples: emb?.geometrySamples ?? 0,
      placements: res?.placements.length ?? 0,
      drawCalls: this.view.drawCallCount + this.shellContainer.children.length,
      instances: this.view.instanceCount,
      materialVariant: this.resolveMaterialVariant(),
      usedFallbackAssets: this.usedFallbackAssets
    }
  }

  private clearShell(): void {
    this.shellContainer.clear()
    for (const g of this.shellGeos) g.dispose()
    for (const m of this.shellMats) m.dispose()
    this.shellGeos = []
    this.shellMats = []
  }

  private clearOverlay(): void {
    this.overlayContainer.clear()
    for (const g of this.overlayGeos) g.dispose()
    for (const m of this.overlayMats) m.dispose()
    this.overlayGeos = []
    this.overlayMats = []
  }

  private rebuildVisuals(res: SynthesisResult<GraphGrammarPayload>): void {
    this.clearShell()
    this.clearOverlay()

    const variant = this.resolveMaterialVariant()
    const shell = buildExtrudedShellGroup(res.payload.building, variant, {
      castShadow: this.currentOptions.castShadow,
      receiveShadow: this.currentOptions.receiveShadow
    })
    this.shellContainer.add(shell.group)
    this.shellGeos = [...shell.geometries]
    this.shellMats = [...shell.materials]

    this.view.setRenderOptions({
      castShadow: this.currentOptions.castShadow,
      receiveShadow: this.currentOptions.receiveShadow,
      frustumCulled: this.currentOptions.frustumCulled,
      batchMode: this.currentOptions.batchMode,
      materialVariant: variant
    })

    if (this.currentOptions.showDecorations) {
      this.view.setPlacements(res.placements, this.library, { materialVariant: variant })
    } else {
      this.view.setPlacements([], this.library, { materialVariant: variant })
    }

    if (this.currentOptions.showGraphOverlay) {
      const maxH = res.payload.building.volumes.reduce((m, v) => Math.max(m, v.height), 0)
      const overlay = buildPlanarGraphOverlay(res.payload.embedded, maxH)
      this.overlayContainer.add(overlay.group)
      this.overlayGeos = [...overlay.geometries]
      this.overlayMats = [...overlay.materials]
    }
  }

  /** Dispose all GPU resources owned by this model (idempotent). */
  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    this.clearShell()
    this.clearOverlay()
    this.view.dispose()
    if (this.ownsLibrary) {
      this.library.dispose()
    }
  }
}

/**
 * Convenience helper to compile an architectural preset into a {@link CompiledGraphGrammar}.
 */
export function compileArchitecturalGrammar(
  preset: ArchitecturalExamplePreset,
  buildOptions?: GrammarBuildOptions
): CompiledGraphGrammar {
  return buildGraphGrammar(createArchitecturalExample(preset), buildOptions, preset)
}
