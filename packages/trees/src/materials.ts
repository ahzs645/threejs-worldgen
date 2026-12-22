import {
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshStandardNodeMaterial,
  RGBAFormat,
  Vector2,
  Vector3,
  type DirectionalLight,
  type Node
} from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  float,
  fract,
  fwidth,
  hue,
  length,
  log2,
  max,
  min,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalize,
  normalLocal,
  normalViewGeometry,
  normalWorld,
  normalWorldGeometry,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  saturation,
  select,
  sign,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor
} from 'three/tsl'
import { scatterFadeMask, scatterParamsNode, type ImpostorSurface } from 'threejs-scatter'
import { createVoxelUniforms, voxelizeMaterial } from 'threejs-heightfield'
import { backlitSSSNode, contactAONode, specularAARoughnessNode, worldMicroReliefNode } from 'threejs-sky'
import { drawLeafImage } from './leaf-texture.ts'
import { DEFAULT_TREE_PARAMS, type LeafShape, type LeafStyle, type TreeParams } from './species.ts'

/**
 * Uniforms shared by every vegetation and rock material: one wind, one sun and one global weather state. Change them
 * through {@link setTreeEnvironment} (or `.value` directly). A material given its own {@link WeatherInputs} ignores
 * the global weather values it overrides.
 */
export const treeUniforms = {
  /** How far trees sway, 0 = still, 1 = strong wind. */
  windStrength: uniform(0.35),
  /** How fast gusts move. */
  windSpeed: uniform(1),
  /** Normalised XZ direction the wind blows towards. */
  windDirection: uniform(new Vector2(1, 0.3).normalize()),
  /** Direction towards the sun (drives leaf back-lighting). */
  sunDirection: uniform(new Vector3(0.4, 0.8, 0.3).normalize()),
  /** Sun colour × intensity. */
  sunColor: uniform(new Color(1, 1, 1)),
  /** Global wetness 0..1: darker albedo, lower roughness. */
  wetness: uniform(0),
  /** Global snow cover 0..1 on upward-facing surfaces. */
  snow: uniform(0),
  /** Global burn 0..1: charred bark, scorched and missing leaves. */
  burn: uniform(0),
  /** Global damage 0..1: broken branches, missing leaf mass. */
  damage: uniform(0),
  /** Voxel style (`voxel` 0 = smooth … 1 = blocks) and voxel edge `voxelSize` in metres. */
  ...createVoxelUniforms()
}

/** Settings for {@link setTreeEnvironment}. Unspecified fields keep their value. */
export interface TreeEnvironment {
  /** Sway amount, 0 = still, ~0.35 = breeze, 1 = strong wind. */
  windStrength?: number
  /** Gust speed. */
  windSpeed?: number
  /** XZ direction the wind blows towards. */
  windDirection?: [x: number, z: number]
  /** Copies direction, colour and intensity from this light for leaf back-lighting. */
  sun?: DirectionalLight | null
  /** Global wetness, 0..1. */
  wetness?: number
  /** Global snow cover, 0..1. */
  snow?: number
  /** Global burn, 0..1. */
  burn?: number
  /** Global damage, 0..1. */
  damage?: number
  /** Voxel style, 0 = smooth … 1 = blocks. */
  voxel?: number
  /** Voxel edge, metres. */
  voxelSize?: number
}

/** Updates the shared wind, sun and global weather of all vegetation materials. */
export function setTreeEnvironment(env: TreeEnvironment): void {
  const u = treeUniforms
  if (env.windStrength !== undefined) u.windStrength.value = env.windStrength
  if (env.windSpeed !== undefined) u.windSpeed.value = env.windSpeed
  if (env.windDirection) u.windDirection.value.set(...env.windDirection).normalize()
  for (const k of ['wetness', 'snow', 'burn', 'damage', 'voxel', 'voxelSize'] as const)
    if (env[k] !== undefined) u[k].value = env[k]!
  if (env.sun) {
    env.sun.updateWorldMatrix(true, false)
    env.sun.target.updateWorldMatrix(true, false)
    u.sunDirection.value
      .setFromMatrixPosition(env.sun.matrixWorld)
      .sub(new Vector3().setFromMatrixPosition(env.sun.target.matrixWorld))
      .normalize()
    u.sunColor.value.copy(env.sun.color).multiplyScalar(env.sun.intensity)
  }
}

/**
 * Optional TSL inputs (each a 0..1 float node) that override the global weather uniforms of `treeUniforms` for one
 * material. Pass a `uniform()` to drive it live, or any node: e.g. one sampling a world-space burn mask at
 * `positionWorld`, or one derived from `scatterParamsNode()` (threejs-scatter) for per-instance values.
 */
export interface WeatherInputs {
  /** Rain wetness: darker albedo, lower roughness. */
  wetness?: Node
  /** Snow cover on upward-facing surfaces. */
  snow?: Node
  /** Fire: bark chars black, leaves scorch brown and drop out. */
  burn?: Node
  /** Storm or age damage: side branches break off, leaf mass and fruit thin out. */
  damage?: Node
}

/** Options shared by the bark, leaf, fruit and rock materials. */
export interface MaterialOptions {
  /** Per-material weather inputs; anything left out follows the global `treeUniforms`. */
  weather?: WeatherInputs
  /** No wind sway. Impostor bakes use it, so they never have to zero the shared wind uniform. */
  calm?: boolean
}

type Weather = Record<keyof WeatherInputs, any>
function weatherOf(o: MaterialOptions): Weather {
  const u = treeUniforms
  const w = o.weather ?? {}
  return {
    wetness: w.wetness ?? u.wetness,
    snow: w.snow ?? u.snow,
    burn: w.burn ?? u.burn,
    damage: w.damage ?? u.damage
  }
}

function defaultSnowGrain() {
  return mx_fractal_noise_float(positionWorld.mul(2.4), 2, 2, 0.5)
    .mul(0.32)
    .add(mx_noise_float(positionWorld.mul(13)).mul(0.1))
}

function defaultSnowSparkle() {
  const glint = smoothstep(0.8, 0.94, mx_noise_float(positionWorld.mul(34).add(cameraPosition.mul(0.04))))
  const fade = float(1).div(float(1).add(length(cameraPosition.sub(positionWorld)).mul(0.04)))
  return glint.mul(fade).mul(0.45)
}

/**
 * TSL: albedo and roughness after wetness and clumped, sparkling snow on upward ridges (leaves pass a ridge-biased
 * `grain` so foliage keeps shaded green gaps rather than turning whole cards flat white; impostors pass per-instance
 * `grain` and `sparkle = float(0)` so snow noise stays locked to the tree, not the quad).
 */
function weathered(
  albedo: any,
  roughness: number | any,
  w: Weather,
  normal: any = normalWorld,
  grain: any = defaultSnowGrain(),
  sparkle: any = defaultSnowSparkle()
) {
  const rNode = typeof roughness === 'number' ? float(roughness) : roughness
  const wet = albedo.mul(mix(float(1), float(0.55), w.wetness))
  const snowGate = smoothstep(0.0, 0.12, w.snow)
  const thresh = float(1.0).sub(w.snow.mul(0.72))
  const up = normal.y.add(grain)
  const cover = smoothstep(thresh.sub(0.12), thresh.add(0.14), up).mul(snowGate).clamp(0, 1)
  const snowTint = mix(vec3(0.76, 0.84, 0.94), vec3(0.96, 0.98, 1.0), normal.y.mul(0.5).add(0.5))
  const glint = sparkle.mul(cover)
  return {
    color: mix(wet, snowTint, cover).add(vec3(glint)),
    roughness: mix(mix(rNode, float(0.3), w.wetness), float(0.72), cover)
      .sub(glint.mul(0.45))
      .clamp(0.05, 1),
    cover
  }
}

/**
 * TSL: `color` times the scatter's per-instance brightness tint (`colorVariation`; 1 on a lone mesh). Applied to the
 * base colour, before burn and weather, so char and snow stay untinted (three.js would multiply `instanceColor` in
 * after `colorNode`).
 */
function tinted(color: any): any {
  return color.mul(scatterParamsNode().y)
}

/** TSL: three independent per-instance randoms (stable per scattered instance; constant on a lone mesh). */
function instanceRandoms() {
  const r = scatterParamsNode().z
  return { a: fract(r.mul(91.7).add(0.13)), b: fract(r.mul(37.3).add(0.71)), c: fract(r.mul(53.9).add(0.37)) }
}

/** TSL: per-instance hue / saturation shift (`hueVariation`, `saturationVariation`), scaled by `amount`. */
function varied(color: any, p: TreeParams, amount: any = 1): any {
  const r = instanceRandoms()
  return saturation(
    hue(
      color,
      r.a
        .sub(0.5)
        .mul(2 * p.hueVariation)
        .mul(amount)
    ),
    r.b
      .sub(0.5)
      .mul(2 * p.saturationVariation)
      .mul(amount)
      .add(1)
  )
}

/**
 * TSL: collapses every vertex of a card / frond / branch whose `cardRandom` (mixed with the instance random) falls
 * below `drop` to one point, so the whole part disappears without alpha testing. Parts with `cardRandom` < 0 (the
 * trunk) never drop.
 */
function dropped(position: any, drop: any): any {
  const card = attribute('cardRandom', 'float')
  const gone = step(0, card).mul(step(fract(card.add(instanceRandoms().c.mul(7.13))), drop))
  return select(gone.greaterThan(0.5), vec3(0, 0, 0), position)
}

/**
 * TSL: wind displacement for a vertex of a plant `height` metres tall. Bends quadratically with height, so the base
 * stays put; phase comes from the (instanced) world position, so whole trees sway coherently and bark and leaves move
 * together. `flutter` adds fast small motion (leaves).
 */
function windOffset(height: number, flutter: number, calm = false): any {
  if (calm) return vec3(0, 0, 0)
  const u = treeUniforms
  const h = positionGeometry.y.div(Math.max(height, 0.1)).clamp(0, 1.5)
  const bend = h.mul(h)
  const t = time.mul(u.windSpeed)
  const xz = positionLocal.xz
  const gust = mx_noise_float(vec3(xz.mul(0.015).sub(u.windDirection.mul(t.mul(0.25))), 0))
    .mul(0.5)
    .add(0.5)
  const wave = sin(t.mul(1.3).sub(dot(xz, u.windDirection).mul(0.2))).mul(0.3)
  const amount = u.windStrength
    .mul(bend)
    .mul(gust.add(wave))
    .mul(0.05 * height)
  let offset: any = vec3(u.windDirection.x, 0, u.windDirection.y).mul(amount)
  if (flutter > 0) {
    const g = positionGeometry
    const phase = g.x.mul(7.3).add(g.y.mul(5.1)).add(g.z.mul(6.7))
    offset = offset.add(
      vec3(sin(t.mul(6.1).add(phase)), sin(t.mul(7.7).add(phase.mul(1.3))).mul(0.6), cos(t.mul(5.3).add(phase))).mul(
        u.windStrength.mul(flutter).mul(h.min(1))
      )
    )
  }
  return offset
}

/** TSL: view-space normal perturbed by the screen-space slope of `height` (bump mapping without a texture). */
function bumpedNormal(height: any, strength: number): any {
  const dpdx = positionView.dFdx()
  const dpdy = positionView.dFdy()
  const n = normalViewGeometry
  const r1 = cross(dpdy, n)
  const r2 = cross(n, dpdx)
  const det = dot(dpdx, r1)
  const grad = sign(det).mul(r1.mul(height.dFdx()).add(r2.mul(height.dFdy())))
  return normalize(abs(det).mul(n).sub(grad.mul(strength)))
}

/** TSL: perturbs the unflipped spherical crown normal `normalViewGeometry` by a tangent-space normal map. */
function leafNormalNode(normalTex: DataTexture, strength = 0.5): any {
  const N = normalize(normalViewGeometry)
  const q0 = positionView.dFdx()
  const q1 = positionView.dFdy()
  const uvNode = uv()
  const st0 = uvNode.dFdx()
  const st1 = uvNode.dFdy()
  const q1perp = cross(q1, N)
  const q0perp = cross(N, q0)
  const det = dot(q0, q1perp)
  const flip = select(det.lessThan(0), float(-1), float(1))
  const T = q1perp.mul(st0.x).add(q0perp.mul(st1.x)).mul(flip)
  const B = q1perp.mul(st0.y).add(q0perp.mul(st1.y)).mul(flip)
  const maxLen2 = max(dot(T, T), dot(B, B))
  const invMax = select(maxLen2.greaterThan(1e-10), float(1).div(sqrt(maxLen2)), float(0))
  const mapN = texture(normalTex, uvNode).xyz.mul(2).sub(1)
  const texelRate = max(fwidth(uvNode.x), fwidth(uvNode.y)).mul(512)
  const distAtten = float(1).sub(clamp(texelRate.sub(1.5).mul(0.08), 0, 0.7))
  const s = distAtten.mul(strength)
  return normalize(N.add(T.mul(invMax).mul(mapN.x).mul(s)).add(B.mul(invMax).mul(mapN.y).mul(s)))
}

const STILL: TreeParams['kind'][] = ['cactus', 'succulent', 'lilyPad']
const GREEN: TreeParams['kind'][] = ['cactus', 'succulent', 'bamboo', 'lilyPad']

/** TSL: leaves scorch brown, then black, as `burn` rises. */
const scorched = (c: any, w: Weather) =>
  mix(mix(c, vec3(0.22, 0.1, 0.03), smoothstep(0, 0.5, w.burn)), vec3(0.02, 0.018, 0.015), smoothstep(0.5, 1, w.burn))
/** TSL: share of leaf cards the weather removes (on top of the per-instance `densityVariation`). */
const leafLoss = (w: Weather) => w.damage.add(w.burn.mul(0.8))
const CHAR = vec3(0.025, 0.022, 0.02)

/**
 * Bark (and the solid parts of cacti, succulents, bamboo and lily pads): vertex colours from the generator, sharp
 * multi-scale cylindrical fissures with world-space micro-relief, crevice bump and trunk-base contact AO, basal moss
 * near root flares, optional dark birch marks, per-instance colour variation, anti-aliased specular roughness, and wind
 * sway. Weather: wet bark darkens and shines, snow settles on top, burn chars it black along the fissures first, damage
 * breaks off side branches.
 */
export function createBarkMaterial(
  params: Partial<TreeParams> = {},
  options: MaterialOptions = {}
): MeshStandardNodeMaterial {
  const p = { ...DEFAULT_TREE_PARAMS, ...params }
  const w = weatherOf(options)
  const m = new MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
  m.name = 'bark'
  const contrast = Math.min(1, Math.max(0, p.barkContrast))
  // Noise on the tube's cylinder (cos/sin of u) has no seam where u wraps from 1 to 0.
  const a = uv().x.mul(Math.PI * 2)
  const ring = vec2(cos(a), sin(a))
  const v = uv().y
  const plates = mx_fractal_noise_float(vec3(ring.mul(3.6), v.mul(1.35)), 4, 2.1, 0.52)
    .mul(0.5)
    .add(0.5)
  const crevice = abs(mx_fractal_noise_float(vec3(ring.mul(4.2), v.mul(1.2)), 4, 2.1, 0.55))
  const micro = mx_fractal_noise_float(vec3(ring.mul(10.5), v.mul(5.2)), 3, 2, 0.5)
    .mul(0.5)
    .add(0.5)
  const ridges = smoothstep(0.05, 0.44, crevice)
    .mul(mix(float(0.78), float(1.06), plates))
    .mul(mix(float(0.9), float(1.08), micro))
    .clamp(0, 1)
  const detailLo = p.height <= 2.5 ? Math.max(0.68, 1 - contrast * 0.35) : Math.max(0.48, 1 - contrast * 0.55)
  let detail: any = mix(float(detailLo), float(1.04), ridges)
  if (p.barkMarks > 0) {
    const marks = smoothstep(
      0.52,
      0.66,
      mx_noise_float(vec3(ring.mul(1.6), v.mul(19)))
        .mul(0.5)
        .add(0.5)
    )
    const basalRough = float(1)
      .sub(smoothstep(0.1, 1.35, positionGeometry.y))
      .mul(0.45 * p.barkMarks)
    detail = detail
      .mul(float(1).sub(marks.mul(p.barkMarks * 0.78)))
      .mul(float(1).sub(basalRough.mul(float(1).sub(ridges))))
  }
  // Green plants vary like foliage; wood only a little.
  let color: any = tinted(varied(vertexColor().rgb.mul(detail), p, GREEN.includes(p.kind) ? 1 : 0.3))
  let rough: any = mix(float(0.96), float(0.84), ridges)
  if (!GREEN.includes(p.kind) && p.height > 2.2) {
    const mossH = Math.min(1.4, Math.max(0.32, p.height * 0.07))
    const dryBark =
      p.leafStyle === 'acacia' ||
      p.leafStyle === 'oak' ||
      p.leafShape === 'none' ||
      p.barkStyle === 'plated' ||
      p.barkStyle === 'fibrous'
    const mossWeight = dryBark ? 0.12 : 0.48
    const heightFade = float(1).sub(smoothstep(float(0.05), float(mossH), positionGeometry.y))
    const mossNoise = mx_fractal_noise_float(positionGeometry.mul(2.8).add(vec3(0, 0.4, 0)), 3, 2, 0.5)
      .mul(0.5)
      .add(0.5)
    const creviceBias = float(1).sub(ridges).mul(0.28).add(max(normalLocal.y, 0).mul(0.25))
    const mossCover = smoothstep(0.45, 0.72, mossNoise.add(creviceBias))
      .mul(heightFade)
      .mul(float(mossWeight).add(w.wetness.mul(0.18)).min(0.72))
    const mossColor = mix(vec3(0.13, 0.175, 0.055), vec3(0.19, 0.235, 0.085), micro)
    color = mix(color, mossColor, mossCover)
    rough = mix(rough, float(0.88), mossCover)
  }
  const relief = worldMicroReliefNode({
    macroScale: 0.75,
    grainScale: 14,
    albedoContrast: 0.08 + contrast * 0.08,
    roughnessContrast: 0.06,
    fadeStart: 14,
    fadeEnd: 95
  })
  color = color.mul(relief.albedoMod)
  rough = rough.add(relief.roughnessMod).clamp(0.4, 0.98)
  color = mix(color, CHAR, smoothstep(ridges.sub(0.3), ridges.add(0.1), w.burn.mul(1.4)))
  const look = weathered(color, rough, w)
  m.colorNode = look.color
  m.roughnessNode = specularAARoughnessNode(look.roughness, 0.38)
  const barkHeight = ridges.add(relief.bumpHeight.sub(0.5).mul(0.35))
  m.normalNode = bumpedNormal(barkHeight, 0.85 * contrast + 0.12)
  const aoFloor = p.height <= 2.5 ? 0.68 : 0.56
  const contactAO = contactAONode({
    height: p.kind === 'lilyPad' ? 0.02 : Math.min(1.35, Math.max(0.25, p.height * 0.085)),
    strength: p.kind === 'lilyPad' ? 0.1 : 0.4,
    creviceStrength: p.kind === 'lilyPad' ? 0.1 : 0.22,
    baseY: 0,
    heightNode: positionGeometry.y,
    floor: aoFloor
  })
  const furrowAO = mix(float(1 - contrast * (p.height <= 2.5 ? 0.16 : 0.24)), float(1), ridges)
  m.aoNode = clamp(contactAO.mul(furrowAO), p.height <= 2.5 ? 0.64 : 0.52, 1)
  const swaying = STILL.includes(p.kind) ? positionLocal : positionLocal.add(windOffset(p.height, 0, options.calm))
  m.positionNode = dropped(swaying, w.damage.mul(0.45))
  m.maskNode = scatterFadeMask() // full ↔ far mesh crossfade in a Scatter
  return voxelizeMaterial(m, treeUniforms)
}

/** Options of {@link createLeafMaterial} beyond the tree params. */
export interface LeafMaterialOptions extends MaterialOptions {
  /** Back-lit glow when looking towards the sun through the leaves, 0..1. */
  translucency?: number
  /** Leaf flutter amplitude in metres at full wind. */
  flutter?: number
  /**
   * Cut the leaves out at their anti-aliased edge's midpoint, for targets without MSAA such as impostor bakes. By default
   * the alpha is the coverage itself, which only an MSAA target turns into partial cover.
   */
  cutout?: boolean
}

interface LeafTextureSet {
  albedo: DataTexture
  normal: DataTexture
  surface: DataTexture
}

const leafTextureSets = new Map<string, LeafTextureSet>()

function makeDataTexture(data: Uint8Array, size: number): DataTexture {
  const tex = new DataTexture(data, size, size, RGBAFormat)
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

function getLeafTextureSet(shape: LeafShape | LeafStyle, style?: LeafStyle): LeafTextureSet {
  const effectiveStyle = style && style !== 'default' ? style : 'default'
  const key = `${shape}:${effectiveStyle}`
  let set = leafTextureSets.get(key)
  if (!set) {
    const img = drawLeafImage(shape, 512, style)
    set = {
      albedo: makeDataTexture(img.data, img.size),
      normal: makeDataTexture(img.normalData, img.size),
      surface: makeDataTexture(img.surfaceData, img.size)
    }
    leafTextureSets.set(key, set)
  }
  return set
}

/**
 * The procedurally drawn card texture for a leaf shape (cached; shared by all leaf materials, never disposed).
 * Alpha is coverage, RGB is dilated botanical detail multiplied by the leaf colour.
 */
export function getLeafTexture(shape: LeafShape | LeafStyle, style?: LeafStyle): DataTexture {
  return getLeafTextureSet(shape, style).albedo
}

/**
 * Leaves: alpha-to-coverage cards (species-specific 512px sprays with RGB border dilation + companion normal and
 * thickness/roughness maps), vertex colours with per-card variation, per-instance hue/saturation shift and crown
 * thinning, per-leaf normal relief blended with spherical crown normals, anti-aliased leaf roughness, backlit
 * chlorophyll SSS, and wind sway plus flutter. Weather: wet leaves darken, sparkly snow clumps along upper ridges,
 * burn scorches brown then black and drops cards, damage drops leaf mass.
 */
export function createLeafMaterial(
  params: Partial<TreeParams> = {},
  options: LeafMaterialOptions = {}
): MeshStandardNodeMaterial {
  const p = { ...DEFAULT_TREE_PARAMS, ...params }
  const u = treeUniforms
  const w = weatherOf(options)
  const m = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 0.48, metalness: 0 })
  m.name = 'leaves'
  m.alphaToCoverage = true
  const uvNode = uv()
  const texSet = getLeafTextureSet(p.leafShape === 'none' ? 'broad' : p.leafShape, p.leafStyle)
  const sample = texture(texSet.albedo, uvNode)
  const surf = texture(texSet.surface, uvNode)
  // Alpha -> coverage (common 137): an anti-aliased cutout edge, at 0.45 where the texture is magnified and, once the
  // mips blur it, at a random threshold per card. On average a card then covers its leaf fraction (the mip's mean
  // alpha), and since each card is cut out on its own, overlapping cards add up. Alpha-to-coverage alone gives all the
  // cards over a pixel the same sample mask, so a far crown covered no more than one card (bare far junipers), and a
  // plain cutoff drops whole cards once the mips blur below it. Impostor bakes and shadow maps cut at the same edge.
  const texelRate = max(fwidth(uvNode.x), fwidth(uvNode.y)).mul(512)
  const cardCut = fract(attribute('cardRandom', 'float').mul(7.31).add(instanceRandoms().a.mul(3.7)))
  const cut = mix(float(0.45), cardCut, log2(texelRate).clamp(0, 1))
  const coverage = sample.a
    .sub(cut)
    .div(max(fwidth(sample.a), 1e-4))
    .add(0.5)
    .clamp(0, 1)

  const base = varied(vertexColor().rgb.mul(sample.rgb), p)
  const albedo = scorched(base, w) // untinted: the back-lit glow below never had the instance tint
  const leafRough = mix(float(0.38), float(0.84), surf.r)
  const ridgeWorld = normalize(normalWorldGeometry).y.mul(0.22).add(surf.b.sub(0.6).mul(0.55)).sub(0.14)
  const leafGrain = mx_fractal_noise_float(positionWorld.mul(2.5), 2, 2, 0.5)
    .mul(0.34)
    .add(mx_noise_float(positionWorld.mul(12)).mul(0.14))
    .add(ridgeWorld)
  const look = weathered(scorched(tinted(base), w), leafRough, w, normalWorld, leafGrain)
  m.colorNode = vec4(look.color, coverage)
  m.roughnessNode = specularAARoughnessNode(look.roughness, 0.45)
  m.normalNode = leafNormalNode(texSet.normal, 0.5)

  const thinness = float(1).sub(surf.g).clamp(0.05, 1)
  const sssTint = mix(albedo, albedo.mul(vec3(1.38, 1.48, 0.52)), float(0.65))
  const sssStrength = float((options.translucency ?? 0.5) * 0.72)
    .mul(thinness)
    .mul(float(1).sub(w.burn))
    .mul(float(1).sub(look.cover.mul(0.9)))
  m.emissiveNode = backlitSSSNode({
    sunDir: u.sunDirection,
    power: 2.8,
    tint: sssTint,
    strength: sssStrength
  }).mul(u.sunColor)
  const thin = min(instanceRandoms().b.mul(p.densityVariation).add(leafLoss(w)), 1.01)
  m.positionNode = dropped(
    positionLocal.add(windOffset(p.height, options.flutter ?? Math.min(0.05, p.leafSize * 0.06), options.calm)),
    thin
  )
  const fade = scatterFadeMask()
  m.maskShadowNode = fade.and(coverage.greaterThan(0.5)) // shadow maps have no MSAA
  if (options.cutout) {
    m.alphaTest = 0.5 // with alphaToCoverage, three keeps coverage > 0.5
    m.maskNode = fade
  } else m.maskNode = fade.and(coverage.greaterThan(0))
  return voxelizeMaterial(m, treeUniforms, 'card')
}

/**
 * Fruit, berries and flower heads: vertex colours with per-instance hue variation, anti-aliased glossy skin, wind
 * sway. Weather: wet, snow, burn darkens, damage (and burn) drop fruit.
 */
export function createFruitMaterial(
  params: Partial<TreeParams> = {},
  options: MaterialOptions = {}
): MeshStandardNodeMaterial {
  const p = { ...DEFAULT_TREE_PARAMS, ...params }
  const w = weatherOf(options)
  const m = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 0.45, metalness: 0 })
  m.name = 'fruit'
  const look = weathered(mix(tinted(varied(vertexColor().rgb, p)), vec3(0.03, 0.025, 0.02), w.burn), 0.45, w)
  m.colorNode = look.color
  m.roughnessNode = specularAARoughnessNode(look.roughness, 0.4)
  m.positionNode = dropped(positionLocal.add(windOffset(p.height, 0.01, options.calm)), w.damage.add(w.burn.mul(0.5)))
  m.maskNode = scatterFadeMask()
  return voxelizeMaterial(m, treeUniforms)
}

/**
 * Rocks: vertex colours with object-space detail, world-space mineral micro-relief, specular AA roughness, bump, and
 * ground-contact/crevice AO. Weather: wet, snow on top, burn leaves soot; `damage` has no effect on rock.
 */
export function createRockMaterial(options: MaterialOptions = {}): MeshStandardNodeMaterial {
  const w = weatherOf(options)
  const m = new MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 })
  m.name = 'rock'
  const grain = mx_fractal_noise_float(positionGeometry.mul(3.5), 4, 2, 0.5).mul(0.5).add(0.5)
  const relief = worldMicroReliefNode({
    macroScale: 0.55,
    grainScale: 10,
    albedoContrast: 0.14,
    roughnessContrast: 0.08,
    fadeStart: 16,
    fadeEnd: 120
  })
  const color = tinted(
    vertexColor()
      .rgb.mul(mix(float(0.8), float(1.12), grain))
      .mul(relief.albedoMod)
  ).mul(float(1).sub(w.burn.mul(0.75)))
  const rough = float(0.92).add(relief.roughnessMod).clamp(0.55, 0.98)
  const look = weathered(color, rough, w)
  m.colorNode = look.color
  m.roughnessNode = specularAARoughnessNode(look.roughness, 0.4)
  const rockHeight = grain.add(relief.bumpHeight.sub(0.5).mul(0.45))
  m.normalNode = bumpedNormal(rockHeight, 0.34)
  m.aoNode = contactAONode({
    height: 0.45,
    strength: 0.46,
    creviceStrength: 0.3,
    baseY: 0,
    heightNode: positionGeometry.y,
    floor: 0.36
  })
  return voxelizeMaterial(m, treeUniforms)
}

/**
 * `bakeImpostor` mask for {@link applyImpostorWeather}. One 8-bit channel carries two things: foliage pixels get
 * `0.52 + cardRandom · 0.47` (0.52..0.99), and bark gets `cardRandom · 0.49 + 0.005` (0.005..0.495), so `damage` can
 * break branches per pixel the way the bark material drops them on the mesh. A trunk's `cardRandom` is negative
 * (never removed) and bakes as 0. Rocks (no cards) bake as 0 too.
 */
export function impostorFoliageMask(foliage: boolean): Node<'float'> | number {
  const card = attribute('cardRandom', 'float')
  if (foliage) return card.clamp(0, 1).mul(0.47).add(0.52) as any
  return select(card.lessThan(0), float(0), card.mul(0.49).add(0.005)) as any
}

/** Options of {@link applyImpostorWeather}: the material's weather inputs and the tree it was baked from. */
export interface ImpostorWeatherOptions extends MaterialOptions {
  /** The impostor is a rock (no foliage, no branches, no per-instance tree colour). */
  rock?: boolean
  /** The tree params of the baked variant: per-instance hue / saturation and crown thinning. */
  params?: Partial<TreeParams>
  /** Leaf back-light strength, as on `createLeafMaterial`. */
  translucency?: number
}

/**
 * Applies the same weather as the mesh materials to a baked impostor's material (threejs-scatter `bakeImpostor`),
 * in the same order: per-instance hue / saturation and brightness tint, then burn, then wetness and snow, from the
 * same `treeUniforms` (or `weather` inputs), so nothing pops at the mesh-to-impostor switch. Everything per instance
 * (the colour shift, the crown thinning, the snow noise) is read from `scatterParams`, because the bake has no
 * instances to vary. Snow settles by the baked normal; with a foliage mask ({@link impostorFoliageMask}) burn scorches
 * leaves and chars bark separately, and burn and damage smoothly modulate foliage/branch coverage instead of
 * hard-thresholding linearly filtered `mask` borders into Swiss-cheese holes.
 */
export function applyImpostorWeather(
  material: MeshStandardNodeMaterial,
  surface: ImpostorSurface,
  options: ImpostorWeatherOptions = {}
): void {
  const p = { ...DEFAULT_TREE_PARAMS, ...options.params }
  const w = weatherOf(options)
  const s = surface as Record<keyof ImpostorSurface, any>
  const r = instanceRandoms()
  let color: any
  let glow: any = float(0)
  let foliage: Node<'float'> = float(0)
  let alpha: any = s.alpha
  if (options.rock) color = s.color.mul(float(1).sub(w.burn.mul(0.75)))
  else {
    material.alphaToCoverage = true
    foliage = smoothstep(0.45, 0.56, surface.mask)
    const branch = smoothstep(0.01, 0.08, s.mask)
      .mul(float(1).sub(foliage))
      .mul(smoothstep(0.65, 0.9, s.alpha))
    const shade = varied(s.color, p, mix(float(GREEN.includes(p.kind) ? 1 : 0.3), float(1), foliage))
    // Bark chars along its furrows (~0.5 on average, see the bark material).
    color = mix(mix(shade, CHAR, smoothstep(0.2, 0.6, w.burn.mul(1.4))), scorched(shade, w), foliage)
    const thin = min(r.b.mul(p.densityVariation).add(leafLoss(w)), 1.0)
    const keepFoliage = float(1).sub(thin).clamp(0, 1)
    const keepBranch = float(1).sub(w.damage.mul(0.45)).clamp(0, 1)
    const affected = max(foliage, branch)
    const keep = mix(float(1), mix(keepBranch, keepFoliage, foliage), affected)
    const loss = float(1).sub(keep)
    const cardWave = sin(s.mask.mul(Math.PI * 2).add(r.c.mul(6.283)))
      .mul(0.5)
      .add(0.5)
    const retain = smoothstep(loss.sub(0.35), loss.add(0.15), cardWave.mul(0.32).add(s.alpha.mul(0.68)))
    const fadeKeep = smoothstep(0.0, 0.15, keep)
      .mul(0.85)
      .add(0.15)
      .mul(pow(keep.max(1e-4), 0.15))
    alpha = s.alpha.mul(mix(float(1), retain.mul(fadeKeep), affected))
    glow = mix(scorched(shade, w), scorched(shade, w).mul(vec3(1.38, 1.48, 0.52)), float(0.65))
  }
  // The quad is camera-facing, so world-position noise would paint the snow line onto the quad instead of the tree.
  const look = weathered(color, 0.85, w, s.normal, r.b.sub(0.5).mul(0.5), float(0))
  material.colorNode = vec4(look.color, alpha)
  material.roughnessNode = specularAARoughnessNode(look.roughness, 0.35)
  if (!options.rock) {
    const sssStrength = float((options.translucency ?? 0.5) * 0.72)
      .mul(float(1).sub(w.burn))
      .mul(float(1).sub(look.cover.mul(0.9)))
      .mul(foliage)
    material.emissiveNode = backlitSSSNode({
      sunDir: treeUniforms.sunDirection,
      power: 2.8,
      tint: glow,
      strength: sssStrength
    }).mul(treeUniforms.sunColor)
  }
}
