/**
 * Shared directional shadow-map calibration, TSL contact/crevice ambient occlusion, and
 * soft contact shadow decals for reuse across packages.
 *
 * @module threejs-sky
 */
import {
  Color,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  type DirectionalLight,
  type MeshStandardNodeMaterial,
  type Node
} from 'three/webgpu'
import {
  clamp,
  color,
  dot,
  float,
  length,
  max,
  normalWorld,
  positionLocal,
  positionWorld,
  smoothstep,
  uv,
  vec2,
  vec3
} from 'three/tsl'

/** Options for {@link configureDirectionalShadow}. */
export interface DirectionalShadowOptions {
  /** Half-extent of the orthographic shadow frustum in metres (left/right/top/bottom = ±range). Default `60`. */
  range?: number
  /** Shadow map width and height in texels. Default `2048`. */
  mapSize?: number
  /** Near plane of the shadow camera in metres. Default `1`. */
  near?: number
  /** Far plane of the shadow camera in metres. Default `400`. */
  far?: number
  /** PCF softness radius (only applied if provided). */
  radius?: number
  /** Explicit depth bias override (auto-calibrated from texel size when omitted). */
  bias?: number
  /** Explicit normal bias override in world units (auto-calibrated from texel size when omitted). */
  normalBias?: number
}

/** Calibrated metrics returned by {@link configureDirectionalShadow}. */
export interface DirectionalShadowCalibration {
  /** Half-extent used on the orthographic shadow camera, metres. */
  range: number
  /** Shadow map dimension used on X and Y, texels. */
  mapSize: number
  /** World-space width of one shadow texel (`(2 * range) / mapSize`), metres. */
  texelSize: number
  /** Depth bias applied to the shadow light. */
  bias: number
  /** Normal bias applied to the shadow light, metres. */
  normalBias: number
}

const clampNumber = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/**
 * Calibrates a `DirectionalLight` shadow frustum and scales `bias` and `normalBias`
 * from world texel size to prevent both shadow acne on large flat surfaces and peter-panning
 * on thin props.
 *
 * @param light Directional light whose shadow camera and biases should be calibrated.
 * @param options Shadow frustum and bias configuration.
 * @returns Resolved calibration values including world-space texel size.
 */
export function configureDirectionalShadow(
  light: DirectionalLight,
  options: DirectionalShadowOptions = {}
): DirectionalShadowCalibration {
  const range = Math.max(1, options.range ?? 60)
  const mapSize = Math.max(64, Math.round(options.mapSize ?? 2048))
  const near = options.near ?? 1
  const far = Math.max(near + 1, options.far ?? 400)
  const texelSize = (2 * range) / mapSize
  const bias = options.bias ?? -Number(clampNumber(0.00025 + texelSize * 0.0025, 0.0002, 0.0012).toFixed(6))
  const normalBias = options.normalBias ?? Number(clampNumber(texelSize * 0.52, 0.01, 0.08).toFixed(4))

  light.shadow.mapSize.set(mapSize, mapSize)
  light.shadow.bias = bias
  light.shadow.normalBias = normalBias
  if (options.radius !== undefined) light.shadow.radius = options.radius
  Object.assign(light.shadow.camera, {
    left: -range,
    right: range,
    top: range,
    bottom: -range,
    near,
    far
  })
  light.shadow.camera.updateProjectionMatrix()

  return { range, mapSize, texelSize, bias, normalBias }
}

/** Options for {@link contactAONode} and {@link applyContactAO}. */
export interface ContactAOOptions {
  /** World or local height extent above `baseY` over which ground contact darkening fades. Default `0.45`. */
  height?: number
  /** Ground-contact darkening intensity (0 = none, 1 = full down to `floor`). Default `0.42`. */
  strength?: number
  /** Downward-facing crevice darkening intensity (`normalWorld.y < 0.25`). Default `0.24`. */
  creviceStrength?: number
  /** Reference Y coordinate for ground contact AO. Default `0`. */
  baseY?: number
  /** Coordinate space for height sampling: `'local'` uses `positionLocal.y`, `'world'` uses `positionWorld.y`. Default `'local'`. */
  space?: 'local' | 'world'
  /** Optional custom TSL scalar height node overriding `positionLocal.y` / `positionWorld.y`. */
  heightNode?: Node<'float'>
  /** Minimum AO multiplier floor so cavities never crush pitch-black. Default `0.38`. */
  floor?: number
}

/**
 * Builds a reusable TSL ambient occlusion scalar node combining ground-contact gradient AO
 * near `baseY` and underside/overhang normal AO, clamped safely above `floor`.
 *
 * @param options Contact and crevice AO tuning parameters.
 * @returns Scalar TSL AO node in `[floor, 1]`.
 */
export function contactAONode(options: ContactAOOptions = {}): Node<'float'> {
  const height = Math.max(0.01, options.height ?? 0.45)
  const strength = clampNumber(options.strength ?? 0.42, 0, 1)
  const creviceStrength = clampNumber(options.creviceStrength ?? 0.24, 0, 1)
  const baseY = options.baseY ?? 0
  const floor = clampNumber(options.floor ?? 0.38, 0.05, 1)

  const yPos: Node<'float'> = options.heightNode ?? (options.space === 'world' ? positionWorld.y : positionLocal.y)
  const above = max(yPos.sub(float(baseY)), float(0))
  const groundMask = float(1).sub(smoothstep(0, height, above))
  const groundAO = float(1).sub(groundMask.mul(strength))

  // Smoothly darken soffits, wheel arches, overhangs, and inward wall crevices.
  const upN = dot(normalWorld, vec3(0, 1, 0))
  const overhangMask = smoothstep(0.25, -0.55, upN)
  const creviceAO = float(1).sub(overhangMask.mul(creviceStrength))

  return clamp(groundAO.mul(creviceAO), floor, 1)
}

/**
 * Applies {@link contactAONode} to a `MeshStandardNodeMaterial`, composing multiplicatively
 * with any pre-existing `material.aoNode` (such as baked AO maps).
 *
 * @param material Target node material to augment.
 * @param options Contact and crevice AO tuning parameters.
 * @returns The mutated `material` for chaining.
 */
export function applyContactAO<T extends MeshStandardNodeMaterial>(material: T, options: ContactAOOptions = {}): T {
  const ao = contactAONode(options)
  const prev = material.aoNode as Node<'float'> | null
  material.aoNode = prev ? prev.mul(ao) : ao
  material.needsUpdate = true
  return material
}

/** Options for {@link createContactShadowDecal}. */
export interface ContactShadowDecalOptions {
  /** Decal width along X in metres. Default `2.2`. */
  width?: number
  /** Decal depth along Z in metres. Default `4.4`. */
  depth?: number
  /** Peak opacity at the center of the contact shadow (0..1). Default `0.48`. */
  opacity?: number
  /** Softness of the outer elliptical falloff (higher = softer feather). Default `0.55`. */
  softness?: number
  /** Y offset above `y = 0` in metres to prevent Z-fighting with ground planes. Default `0.012`. */
  yOffset?: number
  /** Shadow tint color (dark cool slate avoids pure pitch-black inkiness). Default `'#0b0e14'`. */
  shadowColor?: string | number
}

/**
 * Creates a lightweight procedural soft-elliptical contact shadow decal mesh on the XZ plane
 * for grounding vehicles, props, and standalone architecture even in diffuse ambient lighting.
 *
 * @param options Dimensions, softness, opacity, and tint of the shadow decal.
 * @returns Configured `Mesh` laid flat on `XZ` at `y = yOffset`.
 */
export function createContactShadowDecal(options: ContactShadowDecalOptions = {}): Mesh {
  const width = Math.max(0.05, options.width ?? 2.2)
  const depth = Math.max(0.05, options.depth ?? 4.4)
  const opacity = clampNumber(options.opacity ?? 0.48, 0, 1)
  const softness = clampNumber(options.softness ?? 0.55, 0.05, 0.95)
  const yOffset = options.yOffset ?? 0.012
  const shadowColor = new Color(options.shadowColor ?? '#0b0e14')

  const geo = new PlaneGeometry(width, depth, 1, 1)
  geo.rotateX(-Math.PI / 2)

  // Radial distance in normalized decal UV space: 0 at center, 1 at inscribed ellipse edge.
  const centered = uv().sub(vec2(0.5, 0.5)).mul(2)
  const r = length(centered)
  const innerEdge = float(Math.max(0, 1 - softness))
  const alpha = float(1)
    .sub(smoothstep(innerEdge, 1.0, r))
    .mul(opacity)

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  })
  mat.colorNode = color(shadowColor)
  mat.opacityNode = alpha

  const mesh = new Mesh(geo, mat)
  mesh.name = 'ContactShadowDecal'
  mesh.position.y = yOffset
  mesh.receiveShadow = false
  mesh.castShadow = false
  mesh.renderOrder = 1
  return mesh
}
