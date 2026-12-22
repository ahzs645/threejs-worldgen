/**
 * Shared procedural TSL shading helpers (specular anti-aliasing, distance-faded world micro-relief,
 * Schlick Fresnel glazing, and backlit subsurface scattering) for reuse across packages.
 *
 * @module threejs-sky
 */
import { Color, type MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import {
  cameraPosition,
  clamp,
  distance,
  dot,
  float,
  fwidth,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalWorld,
  normalize,
  positionViewDirection,
  positionWorld,
  pow,
  smoothstep,
  vec3
} from 'three/tsl'

/** Output nodes produced by {@link worldMicroReliefNode}. */
export interface WorldMicroRelief {
  /** Multiplicative albedo modulation factor around `1.0`. */
  albedoMod: Node<'float'>
  /** Additive roughness perturbation centered around `0.0`. */
  roughnessMod: Node<'float'>
  /** Distance-faded scalar bump height in `[0, 1]` suitable for surface normal perturbation. */
  bumpHeight: Node<'float'>
}

/** Options for {@link worldMicroReliefNode}. */
export interface WorldMicroReliefOptions {
  /** World-space frequency in cycles per metre for coarse blotches. Default `0.45`. */
  macroScale?: number
  /** World-space frequency in cycles per metre for grain/aggregate relief. Default `8.5`. */
  grainScale?: number
  /** Albedo contrast amplitude around `1.0`. Default `0.12`. */
  albedoContrast?: number
  /** Roughness variation amplitude. Default `0.08`. */
  roughnessContrast?: number
  /** Distance in metres where micro-grain starts fading out. Default `18`. */
  fadeStart?: number
  /** Distance in metres where micro-grain completely fades out to avoid moire. Default `140`. */
  fadeEnd?: number
}

/**
 * Widens surface roughness at grazing angles and high curvature using screen-space normal
 * derivatives (`fwidth(normalWorld)`), eliminating single-pixel sparkle/crawl on trim, glass,
 * metallic roofs, and wet asphalt without changing close-up roughness.
 *
 * @param baseRoughness Scalar roughness number or TSL float node in `[0, 1]`.
 * @param strength Smoothing factor scaling derivative variance into roughness. Default `0.42`.
 * @returns Anti-aliased roughness node clamped to `[0.04, 0.98]`.
 */
export function specularAARoughnessNode(baseRoughness: number | Node<'float'>, strength = 0.42): Node<'float'> {
  const base: Node<'float'> = typeof baseRoughness === 'number' ? float(baseRoughness) : baseRoughness
  const dn = length(fwidth(normalWorld))
  const variance = max(float(0), clamp(dn.mul(dn).mul(strength), 0, 0.45))
  // Pair roughness widening so planar regions keep crisp speculars while grazing edges soften.
  return clamp(max(base, base.add(variance)), 0.04, 0.98)
}

/**
 * Generates seamless, distance-attenuated world-space multi-scale grain and weathering relief
 * (`albedoMod`, `roughnessMod`, `bumpHeight`) to break up uniform plastic/CG surfaces across
 * concrete, stone, soil, asphalt, and bark.
 *
 * @param options Scale, contrast, and distance-attenuation settings.
 * @returns Object of TSL nodes (`albedoMod`, `roughnessMod`, `bumpHeight`).
 */
export function worldMicroReliefNode(options: WorldMicroReliefOptions = {}): WorldMicroRelief {
  const macroScale = options.macroScale ?? 0.45
  const grainScale = options.grainScale ?? 8.5
  const albedoContrast = options.albedoContrast ?? 0.12
  const roughnessContrast = options.roughnessContrast ?? 0.08
  const fadeStart = options.fadeStart ?? 18
  const fadeEnd = Math.max(fadeStart + 1, options.fadeEnd ?? 140)

  const dist = distance(positionWorld, cameraPosition)
  const distAtten = float(1).sub(smoothstep(fadeStart, fadeEnd, dist))
  const pxSize = max(length(fwidth(positionWorld)), 1e-5)
  const grainAA = float(1).sub(smoothstep(0.06, 0.32, pxSize))

  const macro = mx_fractal_noise_float(positionWorld.mul(macroScale), 3, 2.05, 0.52)
  const grain = mx_noise_float(positionWorld.mul(grainScale)).mul(grainAA)

  const combined = macro.mul(0.55).add(grain.mul(0.45).mul(distAtten))
  const albedoMod = clamp(float(1).add(combined.mul(albedoContrast)), 0.72, 1.28)
  const roughnessMod = combined.negate().mul(roughnessContrast)
  const bumpHeight = clamp(float(0.5).add(grain.mul(0.35).add(macro.mul(0.15)).mul(distAtten)), 0, 1)

  return { albedoMod, roughnessMod, bumpHeight }
}

/** Options for {@link glassFresnelColorNode} and {@link applyPhysicalGlass}. */
export interface PhysicalGlassOptions {
  /** Deep interior absorption tint viewed straight-on. Default `'#0b1520'`. */
  interiorColor?: string | number
  /** Grazing sky/environment reflection tint. Default `'#8cb0d4'`. */
  skyReflectColor?: string | number
  /** Base normal-incidence reflectance (`F0`). Default `0.05`. */
  f0?: number
  /** Base glazing roughness in `[0.02, 0.25]`. Default `0.05`. */
  roughness?: number
  /** Metalness hint to blend physical reflection. Default `0.08`. */
  metalness?: number
  /** Optional sky reflection intensity multiplier. Default `1.15`. */
  reflectStrength?: number
}

/**
 * Builds a physical Schlick Fresnel glazing `colorNode` shifting from dark recessed interior
 * depth at normal incidence to bright sky reflections at grazing angles, preventing chalk-white
 * opaque panes or pitch-black glass.
 *
 * @param options Interior color, sky tint, and Fresnel reflectance parameters.
 * @returns RGB `vec3` TSL color node for window/windshield materials.
 */
export function glassFresnelColorNode(options: PhysicalGlassOptions = {}): Node<'vec3'> {
  const interior = new Color(options.interiorColor ?? '#0b1520')
  const skyTint = new Color(options.skyReflectColor ?? '#8cb0d4')
  const f0 = Math.max(0.01, Math.min(0.25, options.f0 ?? 0.05))
  const reflectStrength = options.reflectStrength ?? 1.15

  const N = normalize(normalWorld)
  const V = normalize(positionViewDirection)
  const ndotv = clamp(dot(N, V), 0, 1)
  const fresnel = float(f0).add(float(1 - f0).mul(pow(float(1).sub(ndotv), 5)))

  // Subtle vertical sky gradient cues upper reflections toward zenith blue and lower toward horizon haze.
  const skyGrad = smoothstep(-0.2, 0.75, N.y)
  const skyVec = vec3(skyTint.r, skyTint.g, skyTint.b)
  const intVec = vec3(interior.r, interior.g, interior.b)
  const skyBounce = mix(skyVec.mul(0.85), skyVec.mul(1.15), skyGrad).mul(reflectStrength)
  return mix(intVec, skyBounce, clamp(fresnel, 0, 0.92))
}

/**
 * Configures a `MeshStandardNodeMaterial` as physical automotive/architectural glazing using
 * {@link glassFresnelColorNode} and {@link specularAARoughnessNode}.
 *
 * @param material Target node material to configure as physical glazing.
 * @param options Glazing tint, Fresnel, and roughness configuration.
 * @returns The mutated `material` for chaining.
 */
export function applyPhysicalGlass<T extends MeshStandardNodeMaterial>(
  material: T,
  options: PhysicalGlassOptions = {}
): T {
  const baseRoughness = options.roughness ?? 0.05
  material.colorNode = glassFresnelColorNode(options) as unknown as Node<'color'>
  material.roughnessNode = specularAARoughnessNode(baseRoughness, 0.35)
  material.metalness = options.metalness ?? 0.08
  material.roughness = baseRoughness
  material.needsUpdate = true
  return material
}

/** Options for {@link backlitSSSNode}. */
export interface BacklitSSSOptions {
  /** Sun direction TSL node pointing from surface toward sun (`vec3`). */
  sunDir: Node<'vec3'>
  /** Translucency strength scalar or TSL float node (`0..2`). Default `0.75`. */
  strength?: number | Node<'float'>
  /** Backscatter lobe exponent controlling tightness around the solar disk. Default `3.2`. */
  power?: number
  /** Warm wrap-scatter tint color. Default `'#c8d86b'`. */
  tint?: string | number | Node<'vec3'>
}

/**
 * Computes a view/sun-aligned backlit subsurface scattering RGB glow (`vec3`) for thin
 * botanical foliage, savanna grass, corn leaves, or snow crests lit at low sun angles.
 *
 * @param options Sun direction, scatter strength, lobe tightness, and scatter tint.
 * @returns Additive `vec3` TSL radiance node representing transmitted light.
 */
export function backlitSSSNode(options: BacklitSSSOptions): Node<'vec3'> {
  const sun = normalize(options.sunDir)
  const viewDir = normalize(positionViewDirection)
  const strengthNode: Node<'float'> =
    options.strength === undefined
      ? float(0.75)
      : typeof options.strength === 'number'
        ? float(options.strength)
        : options.strength
  const powerVal = options.power ?? 3.2
  const tintVec: Node<'vec3'> =
    options.tint === undefined
      ? vec3(0.78, 0.85, 0.42)
      : typeof options.tint === 'string' || typeof options.tint === 'number'
        ? (() => {
            const c = new Color(options.tint)
            return vec3(c.r, c.g, c.b)
          })()
        : options.tint

  // View looks into sun when V ≈ -sun; dot(viewDir, -sun) + wrap term from normal/sun grazing.
  const backAlign = max(dot(viewDir, sun.negate()), 0)
  const wrapScatter = smoothstep(-0.35, 0.85, dot(normalize(normalWorld), sun).negate())
  const lobe = pow(backAlign, powerVal).mul(0.78).add(wrapScatter.mul(0.22))
  return tintVec.mul(lobe).mul(strengthNode)
}
