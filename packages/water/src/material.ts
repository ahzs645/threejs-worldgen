import {
  Color,
  DataTexture,
  FloatType,
  FrontSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshBasicNodeMaterial,
  NodeUpdateType,
  RGBAFormat,
  RepeatWrapping,
  Vector2,
  Vector3,
  Vector4,
  type DirectionalLight,
  type Object3D,
  type Texture
} from 'three/webgpu'
import {
  Break,
  Discard,
  Fn,
  If,
  Loop,
  abs,
  attribute,
  bool,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraProjectionMatrix,
  cameraProjectionMatrixInverse,
  cameraViewMatrix,
  cameraWorldMatrix,
  clamp,
  cos,
  cross,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  floor,
  fract,
  fwidth,
  getScreenPosition,
  getViewPosition,
  int,
  length,
  log2,
  logarithmicDepthToViewZ,
  max,
  min,
  mix,
  modelWorldMatrix,
  mx_noise_float,
  mx_noise_vec3,
  mx_worley_noise_vec2,
  normalize,
  perspectiveDepthToViewZ,
  pmremTexture,
  positionGeometry,
  positionView,
  positionWorld,
  pow,
  reflect,
  screenSize,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uniformArray,
  varying,
  varyingProperty,
  vec2,
  vec3,
  vec4,
  viewportSharedTexture
} from 'three/tsl'
import { FFT_CASCADES, FFT_SIZE, type FftOcean } from './fft.ts'
import type { WaterPrepass } from './prepass.ts'
import { MAX_WAVES, crestSharpness, type Wave } from './waves.ts'
import { createVoxelUniforms, sceneDepthTexture, voxelNormal, voxelizeMaterial } from 'threejs-heightfield'

/** How water looks: colour, clarity, reflections, foam and ripples. Shared by oceans, lakes and rivers. */
export interface WaterAppearance {
  /**
   * Per-channel absorption coefficients, 1/m, in R, G, B order: how fast each channel of the light
   * behind the surface is absorbed per metre of water. Red goes first, so a shallow bed reads turquoise
   * and deep water keeps only the `scatterColor`. `1 / absorption[c]` is the depth (m) at which that
   * channel is down to 37%.
   */
  absorption: [red: number, green: number, blue: number]
  /** Colour of the light scattered back out of the water body: what deep water looks like where the bottom is out of sight. */
  scatterColor: string
  /** Screen-space refraction strength (0 = none). */
  refraction: number
  /** Surface roughness 0 … 1 (blurs reflections and widens the sun glint). Grows by itself with distance. */
  roughness: number
  /** Reflectance looking straight down (Fresnel F0); water is 0.02. */
  reflectivity: number
  /** Sky colour reflected near the zenith when there is no `environment`. */
  skyColor: string
  /** Sky colour reflected near the horizon when there is no `environment`. */
  horizonColor: string
  /** Multiplier on `environment` reflections. */
  environmentIntensity: number
  /** Multiplier on the sun's glint. */
  specular: number
  /** Foam colour. */
  foamColor: string
  /** Water depth (metres) by which shoreline foam has faded out: full at the waterline, 0 here. */
  foamWidth: number
  /** 0 … 1 overall foam amount (shoreline, whitecaps, rapids and around obstacles). */
  foam: number
  /** Strength of the procedural ripple normals added on top of the waves. */
  detail: number
  /** Ripple wavelength, metres. */
  detailScale: number
  /** Ripple drift speed, m/s. */
  detailSpeed: number
  /** Light for the sun glint and daylight. `null` = the first DirectionalLight found in the scene. Object input. */
  sun: DirectionalLight | null
  /** Environment reflected (an equirect or cube texture, prefiltered for you). `null` = the sky colours. Object input. */
  environment: Texture | null
  /** Voxel style, 0 = smooth … 1 = blocks: the surface snaps to the voxel grid and shades flat. */
  voxel: number
  /** Voxel edge, metres. */
  voxelSize: number
}

/** Default look: clear tropical-ish sea water. */
export const DEFAULT_APPEARANCE: WaterAppearance = {
  absorption: [0.37, 0.17, 0.1],
  scatterColor: '#0b3247',
  refraction: 0.035,
  roughness: 0.06,
  reflectivity: 0.02,
  skyColor: '#6e9fd6',
  horizonColor: '#cfe0ee',
  environmentIntensity: 1,
  specular: 1,
  foamColor: '#f3f7f8',
  foamWidth: 0.6,
  foam: 1,
  detail: 0.25,
  detailScale: 1.4,
  detailSpeed: 0.4,
  sun: null,
  environment: null,
  voxel: 0,
  voxelSize: 1
}

/**
 * Creates the uniforms of one water material. Each Ocean, Rivers and Lakes owns a set and drives
 * it from its settings; exported so the {@link WaterUniforms} type is documented in full.
 */
export function createWaterUniforms() {
  return {
    /** `voxel` and `voxelSize`. */
    ...createVoxelUniforms(),
    /** `absorption`, per-channel 1/m (R, G, B). */
    absorption: uniform(new Vector3(...DEFAULT_APPEARANCE.absorption)),
    /** `scatterColor`. */
    scatterColor: uniform(new Color(DEFAULT_APPEARANCE.scatterColor)),
    /** `refraction`. */
    refraction: uniform(DEFAULT_APPEARANCE.refraction),
    /** `roughness`. */
    roughness: uniform(DEFAULT_APPEARANCE.roughness),
    /** `reflectivity` (F0). */
    reflectivity: uniform(DEFAULT_APPEARANCE.reflectivity),
    /** `skyColor`. */
    skyColor: uniform(new Color(DEFAULT_APPEARANCE.skyColor)),
    /** `horizonColor`. */
    horizonColor: uniform(new Color(DEFAULT_APPEARANCE.horizonColor)),
    /** `environmentIntensity`. */
    environmentIntensity: uniform(1),
    /**
     * Metres a screen-space reflection ray travels before it falls back to the environment (default 250). Raise it
     * for a lake seen across kilometres, so its far shore is reflected rather than the sky in its place.
     */
    reflectionReach: uniform(REFLECTION_REACH),
    /**
     * Planar reflection (`createWaterMaterial`'s `planar`): the surface height it mirrors about (m, world y), and how
     * much of the reflection it gives where the surface stands at that height (0 … 1; elsewhere the screen-space one).
     */
    planarHeight: uniform(0),
    planarStrength: uniform(1),
    /** How far the surface's normal bends the planar reflection (screen fraction per unit of normal tilt). */
    planarDistortion: uniform(0.02),
    /**
     * Blur of the planar reflection, pixels: x across, y up and down (the stretched shoreline streaks of rippled water;
     * `reflectionBlurPx` of the wind's slope variance). 0, 0 is a mirror.
     */
    reflectionBlur: uniform(new Vector2(0, 0)),
    /** A colour the reflection is pulled toward (by `reflectionTintAmount`) and a multiplier on it: a stylised lake. */
    reflectionTint: uniform(new Color(0x41505e)),
    reflectionTintAmount: uniform(0),
    reflectionDarken: uniform(1),
    /**
     * Per-channel scale on the reflection after its tint and darkening, and linear light added to it with the
     * distance from the eye, ramping in between `distantReflectionRamp` (x → y metres): far water reads lighter and
     * bluer than near water (a photo's grazing sky). The defaults (1, 0) leave the reflection as it is.
     */
    reflectionScale: uniform(new Vector3(1, 1, 1)),
    distantReflectionLight: uniform(new Color(0, 0, 0)),
    distantReflectionRamp: uniform(new Vector2(45, 185)),
    /**
     * The least share of `planarDistortion` far water keeps: the bend falls off as 30 m / distance, and with a floor the
     * far surface still breaks its mirror image up. 0 (the default): no floor.
     */
    planarDistortionFloor: uniform(0),
    /** A band of `shoreBandColor` at the waterline, `shoreBandPixels` wide on screen (0 strength: none). */
    shoreBand: uniform(0),
    shoreBandColor: uniform(new Color(0x9c8a68)),
    shoreBandPixels: uniform(2),
    /** Darkens the water within a few metres of depth of the shore (0 … 1). */
    shoreDarkening: uniform(0),
    /** `specular`. */
    specular: uniform(1),
    /** `foamColor`. */
    foamColor: uniform(new Color(DEFAULT_APPEARANCE.foamColor)),
    /** `foamWidth`, metres. */
    foamWidth: uniform(DEFAULT_APPEARANCE.foamWidth),
    /** `foam`, 0 … 1. */
    foam: uniform(1),
    /** Whitecap amount 0 … 1 (oceans and lakes). */
    whitecaps: uniform(0),
    /** Flow speed (m/s) where river rapids start foaming. */
    rapids: uniform(2.5),
    /** `detail`. */
    detail: uniform(DEFAULT_APPEARANCE.detail),
    /** `detailScale`, metres. */
    detailScale: uniform(DEFAULT_APPEARANCE.detailScale),
    /** `detailSpeed`, m/s. */
    detailSpeed: uniform(DEFAULT_APPEARANCE.detailSpeed),
    /** Unit drift direction of the ripples (x, z). */
    detailDirection: uniform(new Vector2(1, 0)),
    /** Direction *towards* the sun, world space. */
    sunDirection: uniform(new Vector3(0.3, 0.8, 0.2).normalize()),
    /** Sun colour × intensity. */
    sunColor: uniform(new Color(1, 1, 1)),
    /** Seconds, advanced by the owner's `update()`. */
    time: uniform(0),
    /** Active entries in `waveA`/`waveB`. */
    waveCount: uniform(0, 'int'),
    /** Per wave: direction x, direction z, wavenumber k, amplitude. */
    waveA: uniformArray(
      Array.from({ length: MAX_WAVES }, () => new Vector4()),
      'vec4'
    ),
    /** Per wave: horizontal amplitude (chop), phase (radians, includes −ωt), angular frequency ω (rad/s), unused. */
    waveB: uniformArray(
      Array.from({ length: MAX_WAVES }, () => new Vector4()),
      'vec4'
    ),
    /** Σ k·chop of the waves: surface steepness (1 = folding), which gates whitecap foam. */
    crest: uniform(1),
    /** Multiplier from geometry x/z to tangent-plane metres (the ocean's ring scale). */
    gridScale: uniform(1),
    /** Vertex spacing per metre of distance (2π / segments for the ocean rings; 0 = uniform grid). */
    gridAngle: uniform(0),
    /** Smallest vertex spacing, metres. Waves shorter than ~3 spacings fade out in the vertex stage. */
    gridMinSpacing: uniform(1),
    /** Sphere radius the surface bends to (sea radius on planets; huge = flat). */
    radius: uniform(1e15),
    /** Surface distance beyond which vertices are clamped (the horizon on planets). */
    maxArc: uniform(1e30),
    /** Seconds per flow-map cycle (rivers). */
    flowPeriod: uniform(2),
    /** Master surface opacity multiplier (1 = full; fade out smoothly at orbital altitude). */
    opacity: uniform(1)
  }
}

/** Shader uniforms of a water material. Each entry is a TSL uniform node. */
export type WaterUniforms = ReturnType<typeof createWaterUniforms>

/** `absorption` as a plain triple, clamped to ≥ 0. */
export function absorptionCoefficients(a: Pick<WaterAppearance, 'absorption'>): [number, number, number] {
  return [Math.max(0, a.absorption[0]), Math.max(0, a.absorption[1]), Math.max(0, a.absorption[2])]
}

/**
 * Beer–Lambert transmittance exp(−σ·path) per channel: the fraction of the light behind the surface
 * that survives `path` metres of water. 1 = clear, 0 = fully absorbed.
 */
export function transmittance(absorption: readonly number[], path: number): [number, number, number] {
  return [Math.exp(-absorption[0] * path), Math.exp(-absorption[1] * path), Math.exp(-absorption[2] * path)]
}

/** What a water pixel reads behind itself, and how much water lies along that ray. */
export interface BehindSample {
  /** `'refracted'` = the offset sample, `'self'` = the pixel's own sample, `'none'` = no sample behind (the bed at the waterline). */
  uv: 'refracted' | 'self' | 'none'
  /** Metres of water along the view ray; 0 when the depth read sits at or in front of the surface (the waterline). */
  path: number
}

/**
 * Picks the sample behind a water fragment, rejecting foreground geometry: view-space z is negative in
 * front of the camera, so a sample is behind the surface only when it is more negative. The refracted
 * offset is used when it lands on the background, otherwise the pixel's own sample — so an object in
 * front never leaks through the surface.
 *
 * A depth read in front of the surface cannot be a real occluder (the depth test already dropped those
 * pixels): it is the bed at the waterline, read a fraction of a pixel off. The water there has no
 * thickness, so the path is 0, not a deep-water stand-in: the thickness then crosses zero continuously
 * with the depth read, instead of jumping per pixel where the surface meets the bed.
 */
export function behindSample(viewZ: number, refractedZ: number, ownZ: number, dist: number): BehindSample {
  // The thickness always comes from the pixel's own depth. The refracted sample is a different world
  // point, so its depth steps by whatever the bed does across the refraction bend, and whether it is
  // behind the surface flips from pixel to pixel along the waterline: taking the thickness from it
  // made the water alternate between 0 and its full depth, a dashed outline round every shallow patch.
  const path = Math.max(0, dist * (Math.min(ownZ, viewZ) / viewZ - 1))
  if (refractedZ < viewZ) return { uv: 'refracted', path }
  if (ownZ < viewZ) return { uv: 'self', path }
  return { uv: 'none', path: 0 }
}

/**
 * Schlick Fresnel reflectance of water: `reflectivity` (F0, 0.02 for water) looking straight down,
 * rising to 1 at grazing incidence. The shader's reflection mix mirrors this exactly.
 */
export function fresnel(nDotV: number, reflectivity: number): number {
  const c = 1 - Math.min(1, Math.max(0, nDotV))
  return reflectivity + (1 - reflectivity) * c ** 5
}

/**
 * How much of a reflection is traced in screen space rather than read from the environment/sky:
 * 1 for calm water (a sharp mirror), 0 for rough water, which blurs into the environment.
 */
export function screenReflectionWeight(roughness: number): number {
  const t = Math.min(1, Math.max(0, (roughness - 0.08) / 0.37))
  return 1 - t * t * (3 - 2 * t)
}

/** Minimum rise (R·U) of the reflected direction: sky lookups and the screen-space march both use it. */
const HORIZON_LIFT = 0.03
/** Metres above the reflecting point over which a screen-space hit fades in; below it is the bed. */
const SURFACE_HIT_FADE = 0.08

/**
 * Direction a reflection is looked up and traced along: the mirrored ray `r`, lifted just above the
 * horizon (`up`) when a grazing wave back-slope sends it level or downwards. The sky lookup and the
 * screen-space march share it, so such a ray meets the hull or bank at the waterline instead of
 * falling back to the sky only where it is steep enough. The shader mirrors this exactly.
 */
export function reflectionDirection(
  r: readonly [number, number, number],
  up: readonly [number, number, number]
): [number, number, number] {
  const lift = Math.max(HORIZON_LIFT - (r[0] * up[0] + r[1] * up[1] + r[2] * up[2]), 0)
  const d = [r[0] + up[0] * lift, r[1] + up[1] * lift, r[2] + up[2] * lift]
  const l = Math.hypot(d[0], d[1], d[2])
  return [d[0] / l, d[1] / l, d[2] / l]
}

/**
 * Reflection weight of a screen-space hit by its height above the reflecting point (metres): a
 * reflected ray only rises, so a hit below the point is the bed seen through the water, not a
 * reflection. Fades in over a few centimetres for depth-texel error. The shader mirrors this.
 */
export function surfaceHitWeight(above: number): number {
  const t = Math.min(1, Math.max(0, above / SURFACE_HIT_FADE))
  return t * t * (3 - 2 * t)
}

/**
 * Reflection weight of a screen-space hit by the water depth (m) behind the surface and by `rise`, the
 * vertical share of the hit's offset from the point behind the surface ((hit − behind)·up / |hit − behind|).
 * Over a shallow bed half-resolution prepass texels trace dark contours, so the trace fades out below
 * ~0.5 m. Next to a hull or a pier post the point behind is the submerged wall a few centimetres down
 * and the hit is its mirror image on the same wall, nearly straight above it (`rise` ≈ 1): depth says
 * nothing there, so the trace is kept and the reflection reaches the waterline. A hit on a bank or bed
 * lies off to the side of the point behind (`rise` ≈ 0.1–0.3). The shader mirrors this.
 */
export function shallowReflectionWeight(depth: number, rise: number): number {
  const shallow = ease((depth - 0.12) / (0.5 - 0.12))
  const wall = ease((rise - 0.75) / (0.9 - 0.75))
  return wall + (1 - wall) * shallow
}

/**
 * Reflection weight of a screen-space hit by its distance from the frame's border (UV): 1 inside,
 * fading to 0 over `width` so a traced hit blends into the environment without a visible seam.
 */
export function screenEdgeFade(u: number, v: number, width = 0.08): number {
  const edge = Math.max(0, Math.min(u, 1 - u, v, 1 - v))
  const t = Math.min(1, edge / Math.max(width, 1e-6))
  return t * t * (3 - 2 * t)
}

/**
 * Half-width (or width) of an anti-aliased transition: the mask never changes over less than `pixels`
 * pixels of its own screen-space change (`step`, e.g. `fwidth` of the mask). A value that is already
 * smooth on screen keeps the `base` width, so near-camera detail stays crisp; a threshold that is
 * sub-pixel at a grazing angle or with distance widens until it spans a few pixels instead of aliasing.
 * The shader mirrors this as `aa(base, fwidth(signal))`.
 */
export function antiAlias(base: number, step: number, pixels = 2): number {
  return Math.max(base, Math.max(0, step) * pixels)
}

/**
 * Pixels a smoothstep-faded mask must span. A smoothstep's peak slope is 1.5 / width, so a 2-pixel
 * band still steps by 0.75 of its range between adjacent pixels — a visible edge — while 4 caps it at
 * 0.375. The shoreline coverage uses this; {@link antiAlias}'s 2-pixel default suits the other masks.
 */
export const COVERAGE_AA_PIXELS = 4

/**
 * Contact-foam attenuation at aerial and orbital altitudes: 1 near the camera, easing to 0 once
 * a single screen pixel spans more than ~4× `foamWidth` (where 2–3.5 px screen-space depth taps
 * would read tens of metres across open water and turn shallow shelves into white sheets).
 */
export function contactFoamFactor(footprint: number, foamWidth: number): number {
  const w = Math.max(foamWidth, 1e-4)
  return 1 - ease((footprint - w * 1.2) / (w * 2.8))
}

/** Width of the shore-foam ramp in units of `depth / foamWidth`: full at level 0.15, gone by 1. */
const FOAM_SPAN = 0.85

/**
 * Water-surface coverage over the shoreline depth band: 0 at the waterline, 1 at `band` metres of
 * depth. Fading alpha over this band is what makes the depth-test crossing with the bed — which MSAA
 * does not anti-alias — blend smoothly into the land instead of stair-stepping.
 */
export function shoreCoverage(depth: number, band: number): number {
  const t = Math.min(1, Math.max(0, depth / Math.max(band, 1e-9)))
  return t * t * (3 - 2 * t)
}

/**
 * Depth (m) over which the shoreline {@link shoreCoverage} ramps: `0.15 × foamWidth` (at least 6 cm),
 * widened to span {@link COVERAGE_AA_PIXELS} pixels of the depth's screen-space change `depthStep`
 * (`fwidth`, per 2×2 quad). The widening is capped at half the `foamWidth`, or a quarter of the pixel `footprint`
 * (m) at range: `fwidth` is constant per quad, so a quad straddling a steeper bit of bank several
 * pixels from the waterline got a band of metres and turned half a metre of water translucent while
 * its neighbours stayed opaque — a dashed outline along the shore at grazing angles (#22).
 */
export function shoreBand(foamWidth: number, depthStep: number, footprint: number): number {
  const widened = Math.max(antiAlias(foamWidth * 0.15, depthStep, COVERAGE_AA_PIXELS), 0.06)
  return Math.min(widened, Math.max(foamWidth * 0.5, footprint * 0.25, 0.06))
}

/** Hermite ease of `x` clamped to 0 … 1. */
function ease(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

/**
 * Pixels a wave must span to be drawn at full strength, and the span at which it is fully filtered
 * out: kept above 7 px, gone below 3 px. Both the shader's `keep` and {@link detailFilter} use these
 * numbers, so the CPU tests pin what the GPU does.
 */
export const FILTER_KEEP_PIXELS = [3, 7] as const

/**
 * LEAN-style detail weight for a wave (or noise layer) of `wavelength` metres seen at `footprint`
 * metres per pixel: 1 while it spans ≥ 7 px, easing to 0 by 3 px, where it would alias into
 * speckle. Only the ratio matters, so distance alone never blurs near detail — a wave that covers
 * many pixels keeps its full amplitude at any range. The energy the filter removes is not lost: the
 * shader adds the same wave's slope variance to roughness ({@link roughnessFromVariance}), which is
 * what turns the far sea into a wide, smooth sky reflection instead of a flat mirror with per-pixel
 * glints.
 */
export function detailFilter(wavelength: number, footprint: number): number {
  const span = wavelength / Math.max(footprint, 1e-6)
  return ease((span - FILTER_KEEP_PIXELS[0]) / (FILTER_KEEP_PIXELS[1] - FILTER_KEEP_PIXELS[0]))
}

/** How much of a filtered-out slope variance (σ²) joins roughness²: α² = roughness² + scale·σ². */
export const SLOPE_VARIANCE_SCALE = 0.5

/**
 * Roughness for the specular lobe once the slopes too small to draw are folded in: the base roughness
 * and the lost slope variance add in quadrature (`α² = roughness² + 0.5·σ²`), the Beckmann/GGX NDF
 * convolution LEAN and Toksvig use. This widens the sun glint instead of letting sub-pixel normals
 * flicker it on and off, without touching any slope the pixel can resolve.
 */
export function roughnessFromVariance(roughness: number, slopeVariance: number): number {
  const r = Math.max(0, roughness)
  return Math.min(1, Math.sqrt(r * r + Math.max(0, slopeVariance) * SLOPE_VARIANCE_SCALE))
}

/** Fold at which the mildest whitecap threshold starts, and how far `whitecaps` 0 moves it. */
export const WHITECAP_THRESHOLD = { base: 0.08, range: 0.28 } as const

/**
 * Fold (`1 − det J`) at which whitecaps start for a `whitecaps` setting 0 … 1: higher settings break
 * at progressively milder crests. The shader's threshold uses this exact ramp.
 */
export function whitecapThreshold(whitecaps: number): number {
  const amount = Math.min(1, Math.max(0, whitecaps))
  return WHITECAP_THRESHOLD.base + (1 - amount) * WHITECAP_THRESHOLD.range
}

/**
 * Whitecap coverage from the wave Jacobian: 0 on open water, rising on squeezed (steep) crests.
 *
 * `fold` is `1 − det J` (0 on flat water, → 1 as the surface folds over). `steepness` is the summed
 * `chop × k` of the sea (1 = folding): calm water cannot foam however high `whitecaps` is, and a
 * steeper sea breaks earlier. `whitecaps` moves the threshold into progressively milder crests.
 * `width` is the screen-space-widened ramp above the threshold; mirrors `antiAlias` in the shader.
 */
export function whitecapFoam(fold: number, whitecaps: number, steepness: number, width = 0.16): number {
  const amount = Math.min(1, Math.max(0, whitecaps))
  const cut = whitecapThreshold(amount)
  return ease((fold - cut) / Math.max(width, 1e-6)) * ease((steepness - 0.12) / 0.28) * ease(amount / 0.02)
}

/**
 * Foam that outlives the crest that made it: the stronger of the coverage now and a faded amount of
 * the coverage one lifetime ago. A breaking crest leaves a trail that decays instead of blinking off
 * in the frame the Jacobian relaxes.
 */
export function foamTrail(now: number, older: number, decay = 0.5): number {
  return Math.max(now, older * decay)
}

/**
 * Shoreline foam over the shallow depth band: full at the waterline, easing to 0 by `foamWidth` (m).
 * `noise` (0 … 1) breaks up the band into lacy filaments allowing 0 alpha in open gaps away from the
 * immediate swash rim, without moving the outer edge. `slope` (m of depth per m across the surface,
 * default ∞) gates the foam to a real bank: over near-flat ground the whole shelf is shallow, and
 * foam there would read as a white sheet instead of a shoreline. `levelsPerPixel` (`fwidth` of the
 * level) widens the outer edge by its own screen-space change and, where the whole band is thinner
 * than a pixel, dims it rather than letting the edge alias into a hard ring.
 */
export function shoreFoam(
  depth: number,
  foamWidth: number,
  noise = 1,
  wobble = 0,
  slope = Infinity,
  levelsPerPixel = 0
): number {
  if (depth < 0) return 0
  const levels = depth / Math.max(foamWidth, 1e-4) + wobble
  const bank = Math.min(1, Math.max(0, (slope - 0.005) / 0.025))
  const levelAA = Math.min(antiAlias(0.1, levelsPerPixel), 0.5)
  const levelSpan = FOAM_SPAN + 2 * levelAA
  const bandPixels = levelSpan / Math.max(levelsPerPixel, 1e-6)
  const swashFloor = 0.55 * (1 - ease(levels / 0.25))
  const pattern = swashFloor + (1 - swashFloor) * Math.min(1, Math.max(0, noise))
  return (
    (1 - ease((levels - (0.15 - levelAA)) / levelSpan)) * pattern * ease(bandPixels) * (bank * bank * (3 - 2 * bank))
  )
}

/**
 * Smooth taper for shallow refraction and wave-height jitter as vertical depth approaches zero:
 * 0 at or below 5 cm, rising smoothly to 1 by 1.2 m so ultra-shallow zones never show blocky
 * refraction jumps or diagonal surf striping.
 */
export function shallowDepthTaper(depth: number): number {
  return ease((depth - 0.05) / (1.2 - 0.05))
}

/**
 * Depth and solar-elevation envelope for underwater Voronoi caustics projected onto shallow beds:
 * fades in smoothly past the 3 cm waterline, decays exponentially with water depth, and disappears
 * when the sun drops below the horizon.
 */
export function causticAttenuation(depth: number, sunUp: number): number {
  if (depth <= 0.03 || sunUp <= 0) return 0
  return ease((depth - 0.03) / 0.22) * Math.exp(-depth * 0.45) * ease(sunUp / 0.22)
}

/** Copies the appearance settings into uniforms. */
export function applyAppearance(u: WaterUniforms, a: WaterAppearance): void {
  const [r, g, b] = absorptionCoefficients(a)
  u.absorption.value.set(r, g, b)
  u.scatterColor.value.set(a.scatterColor)
  u.refraction.value = a.refraction
  u.roughness.value = Math.min(1, Math.max(0.01, a.roughness))
  u.reflectivity.value = a.reflectivity
  u.skyColor.value.set(a.skyColor)
  u.horizonColor.value.set(a.horizonColor)
  u.environmentIntensity.value = a.environmentIntensity
  u.specular.value = a.specular
  u.foamColor.value.set(a.foamColor)
  u.foamWidth.value = Math.max(1e-4, a.foamWidth)
  u.foam.value = a.foam
  u.detail.value = a.detail
  u.detailScale.value = Math.max(1e-4, a.detailScale)
  u.detailSpeed.value = a.detailSpeed
  u.voxel.value = a.voxel
  u.voxelSize.value = a.voxelSize
}

/** Uploads waves (directions, wavenumbers, amplitudes); phases are set every frame with {@link setWavePhases}. */
export function applyWaves(u: WaterUniforms, waves: readonly Wave[], windX: number, windZ: number): void {
  const a = u.waveA.array as unknown as Vector4[]
  const b = u.waveB.array as unknown as Vector4[]
  for (let i = 0; i < MAX_WAVES; i++) {
    const w = waves[i]
    if (w) {
      a[i].set(w.dirX, w.dirZ, w.k, w.amplitude)
      b[i].set(w.chop, 0, w.omega, 0)
    } else {
      a[i].set(1, 0, 1, 0)
      b[i].set(0, 0, 0, 0)
    }
  }
  u.waveCount.value = Math.min(MAX_WAVES, waves.length)
  u.crest.value = Math.max(1e-4, crestSharpness(waves))
  const l = Math.hypot(windX, windZ) || 1
  u.detailDirection.value.set(windX / l, windZ / l)
}

/** Sets each wave's phase (radians); `phase[i]` already includes −ωt and the grid origin's offset. */
export function setWavePhases(u: WaterUniforms, phase: ArrayLike<number>): void {
  const b = u.waveB.array as unknown as Vector4[]
  for (let i = 0; i < phase.length && i < MAX_WAVES; i++) b[i].y = phase[i]
}

const _a = new Vector3()
const _b = new Vector3()
/**
 * Reads the sun into uniforms. Without an explicit light, the first DirectionalLight in the scene
 * that `object` belongs to is used (searched once, once `object` is in a scene). Returns the light used.
 */
export function updateSun(
  u: WaterUniforms,
  light: DirectionalLight | null,
  object: Object3D,
  cache: { light: DirectionalLight | null; searched: boolean }
): DirectionalLight | null {
  let sun = light
  if (!sun && !cache.searched && object.parent) {
    cache.searched = true
    let root: Object3D = object
    while (root.parent) root = root.parent
    root.traverse((o) => {
      if (!cache.light && (o as DirectionalLight).isDirectionalLight) cache.light = o as DirectionalLight
    })
  }
  sun ??= cache.light
  if (!sun) return null
  sun.updateWorldMatrix(true, false)
  sun.target.updateWorldMatrix(true, false)
  u.sunDirection.value.copy(
    _a.setFromMatrixPosition(sun.matrixWorld).sub(_b.setFromMatrixPosition(sun.target.matrixWorld)).normalize()
  )
  u.sunColor.value.copy(sun.color).multiplyScalar(sun.intensity)
  return sun
}

/**
 * GPU side of an {@link FftOcean}: per cascade, its displacement (read by the vertex stage), slope and
 * moments maps (fragment stage) with their CPU-built mip chains, and a `patch` uniform (x, z: the grid
 * origin's offset within the patch, z: patch size in metres). Filled by {@link uploadFft}.
 */
export function createFftMaps() {
  const maps = (name: string, anisotropy: number) =>
    Array.from({ length: FFT_CASCADES }, (_, c) => {
      const t = new DataTexture(new Float32Array(FFT_SIZE * FFT_SIZE * 4), FFT_SIZE, FFT_SIZE, RGBAFormat, FloatType)
      t.name = `ocean fft ${name} ${c}`
      t.wrapS = t.wrapT = RepeatWrapping
      t.magFilter = LinearFilter
      t.minFilter = LinearMipmapLinearFilter
      t.generateMipmaps = false
      t.anisotropy = anisotropy
      return t
    })
  return {
    displacement: maps('displacement', 1),
    slope: maps('slope', 8),
    moments: maps('moments', 8),
    patch: Array.from({ length: FFT_CASCADES }, () => uniform(new Vector3(0, 0, 1)))
  }
}

/** The textures and uniforms of an FFT ocean (see {@link createFftMaps}). */
export type FftMaps = ReturnType<typeof createFftMaps>

/**
 * Points `maps` at `ocean`'s current grids and queues their upload. `offset[c]` is the float64 grid
 * origin (tangent-plane metres) for cascade `c` (x at `2c`, z at `2c + 1`); it is reduced modulo the
 * patch here, so the shader's coordinates stay small however far the camera travels.
 * `textures: false` moves only the patch offsets and leaves the uploaded grids as they are.
 */
export function uploadFft(maps: FftMaps, ocean: FftOcean, offset: ArrayLike<number>, textures = true): void {
  for (let c = 0; c < FFT_CASCADES; c++) {
    const cas = ocean.cascades[c]
    const size = cas.size
    maps.patch[c].value.set(mod(offset[c * 2], size), mod(offset[c * 2 + 1], size), size)
    if (!textures) continue
    for (const [t, levels] of [
      [maps.displacement[c], cas.displacement],
      [maps.slope[c], cas.slope],
      [maps.moments[c], cas.moments]
    ] as const) {
      if ((t.mipmaps[0] as { data?: unknown } | undefined)?.data !== levels[0]) {
        t.image = { data: levels[0], width: FFT_SIZE, height: FFT_SIZE } as any
        t.mipmaps = levels.map((data, i) => ({
          data,
          width: FFT_SIZE >> i,
          height: FFT_SIZE >> i
        })) as any
      }
      t.needsUpdate = true
    }
  }
}

const mod = (a: number, m: number) => a - m * Math.floor(a / m)

const TAU = Math.PI * 2
/** Metres a screen-space reflection ray travels before it falls back to the environment, by default. */
const REFLECTION_REACH = 250
/** Taps each side of the planar reflection's streak blur (`reflectionBlur`). */
const PLANAR_BLUR_TAPS = 7
/** March steps for one reflection ray; the depth crossing is then bisected a few times. */
const REFLECTION_STEPS = 32
/** Seconds foam lingers behind a breaking crest, and the fraction of the crest's coverage it keeps. */
const FOAM_LIFETIME = 0.35
const FOAM_DECAY = 0.5
/**
 * Screen-space taps (offset in pixels, weight) for contact foam: foam gathers where geometry stands
 * in front of the surface (banks, rocks, hulls), which is the only obstacle information a water
 * fragment has.
 */
const CONTACT_TAPS: readonly [x: number, y: number, weight: number][] = [
  [2, 0, 1],
  [-2, 0, 1],
  [0, 2, 1],
  [0, -2, 1],
  [3.5, 3.5, 0.6],
  [3.5, -3.5, 0.6],
  [-3.5, 3.5, 0.6],
  [-3.5, -3.5, 0.6]
]

/**
 * Raw scene depth reads that share one framebuffer copy and one texture binding. Every
 * `viewportDepthTexture()` node keeps its own copy of the depth buffer (copied each frame) and its own
 * binding, so a dozen inline reads (contact taps, refraction) cost a dozen copies and used up the fragment
 * stage's 16 sampled textures. Reads are `.sample()`s of one base node, which share its texture; only the
 * base copies the framebuffer. `depth.base` must be used in the material (it is: the own-pixel read).
 */
const createSceneDepth = () => {
  const base = sceneDepthTexture()
  const read = (uv: any) => {
    const t = base.sample(uv) as any
    t.updateBeforeType = NodeUpdateType.NONE
    return t.x
  }
  read.base = base
  return read
}

/** View-space z of the opaque scene behind a screen position, for plain, reversed, and logarithmic depth buffers. */
const sceneViewZ = (sceneDepth: ReturnType<typeof createSceneDepth>, uv: any) =>
  Fn((builder) => {
    const d = sceneDepth(uv)
    return builder.renderer.logarithmicDepthBuffer
      ? logarithmicDepthToViewZ(d, cameraNear, cameraFar)
      : perspectiveDepthToViewZ(d, cameraNear, cameraFar)
  })()

/** Rotates a tangent-plane vector at planar offset `p` onto the sphere of `radius` (identity on flat surfaces). */
const tilt = (v: any, p: any, radius: any) => {
  const r = max(length(p), 1e-9)
  const th = r.div(radius)
  const k = vec3(p.y.div(r), 0, p.x.div(r).negate())
  const c = cos(th),
    s = sin(th)
  return v
    .mul(c)
    .add(cross(k, v).mul(s))
    .add(k.mul(dot(k, v).mul(float(1).sub(c))))
}

/**
 * Builds a water material.
 *
 * - `'waves'` (oceans, lakes): geometry x/z (× `gridScale`) are tangent-plane metres and y a base height;
 *   the vertex stage sums Gerstner waves on that grid and bends
 *   it onto the sea sphere; the fragment stage re-evaluates the waves per pixel for crisp normals,
 *   fading each wave once it is smaller than a few pixels (or vertices) so the far sea never aliases.
 *   With `fft` maps (oceans, `waveModel: 'fft'`) the waves come from the FFT cascades instead: the vertex
 *   stage reads the displacement at the mip level of its vertex spacing, the fragment stage the slopes,
 *   Jacobian and foam trail, mip-filtered by the hardware, with the slope variance each mip averaged away
 *   (LEAN) added to roughness.
 * - `'flow'` (rivers): flat geometry with per-vertex `aFlow` (velocity, m/s, x/z) and `aLocal`
 *   (continuous x/z for noise); flow-mapped ripples and foam move downstream.
 *
 * Both share the shading: Fresnel reflection traced in screen space against the scene depth, falling
 * back to the environment or a sky gradient where the ray leaves the frame (and blurring into it as
 * the surface roughens), a GGX sun glint, refraction of the bed through the surface, Beer–Lambert
 * absorption of it by path length with a scattering tint, and foam where the water breaks: whitecaps
 * where the wave Jacobian says the surface is being squeezed to a break (with a short-lived trail
 * behind them), shoreline foam concentrated in the shallow band, and contact foam where geometry
 * (banks, rocks, hulls) stands in front of the surface. The surface's coverage fades out over the last
 * few centimetres of depth, so the waterline blends into the bed instead of stair-stepping, and every
 * procedural mask (foam, whitecaps, rapids, ripples) is filtered by its own screen-space change so it
 * cannot alias at a grazing angle or with distance.
 */
export function createWaterMaterial(
  u: WaterUniforms,
  kind: 'waves' | 'flow',
  environment: Texture | null = null,
  prepass: WaterPrepass | null = null,
  fft: FftMaps | null = null,
  /**
   * A planar reflection of the scene about the water's level (a three.js `reflector()` node, its target placed at the
   * surface facing up): exact for flat water, and it holds what stands off screen. Used where the surface stands at
   * `planarHeight`; elsewhere the screen-space reflection.
   */
  // biome-ignore lint/suspicious/noExplicitAny: a TSL texture node (ReflectorNode)
  planar: any = null
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: FrontSide })
  material.transparent = true // draw after opaque geometry, so the depth and colour behind are available
  // Ocean/lakes write depth so deep-horizon dome passes with depthTest never bleed behind waves; river ribbons keep depthWrite off to blend over ocean mouths.
  material.depthWrite = kind === 'waves'
  material.name = kind === 'waves' ? 'Water (waves)' : 'Water (flow)'
  // A scene prepass (optional) makes the scene's depth, view-space normals and colour available on
  // the material for shading that wants it. The shading below keeps the renderer's own full-resolution
  // depth and colour readback (so the shoreline never coarsens and attaching a pass never changes the look).
  material.userData.prepass = prepass
  const sceneDepth = createSceneDepth()
  let envNode: ReturnType<typeof pmremTexture> | null = null

  const vP = varyingProperty('vec2', 'vWaterP')
  const vWaveH = kind === 'waves' ? varyingProperty('float', 'vWaveH') : null
  if (kind === 'waves') {
    material.positionNode = Fn(() => {
      const local = positionGeometry.xz.mul(u.gridScale)
      const d = length(local)
      const dc = min(d, u.maxArc)
      const p = local.mul(dc.div(max(d, 1e-9))).toVar()
      vP.assign(p)
      const spacing = max(u.gridMinSpacing, dc.mul(u.gridAngle))
      const dx = float(0).toVar(),
        dy = float(0).toVar(),
        dz = float(0).toVar()
      if (fft) {
        // The mip whose texels are ~1.5 vertex spacings: a box filter there drops the waves shorter than
        // ~3 spacings, the same cut as the Gerstner fade below.
        for (let c = 0; c < FFT_CASCADES; c++) {
          const patch = fft.patch[c]
          const lod = max(log2(spacing.mul(1.5 * FFT_SIZE).div(patch.z)), 0)
          const d = texture(fft.displacement[c], p.add(patch.xy).div(patch.z), lod)
          dx.addAssign(d.x)
          dy.addAssign(d.y)
          dz.addAssign(d.z)
        }
      } else {
        Loop({ start: int(0), end: u.waveCount, type: 'int', condition: '<' }, ({ i }: any) => {
          const a = u.waveA.element(i) as any
          const b = u.waveB.element(i) as any
          const fade = smoothstep(3.5, 7.0, float(TAU).div(a.z.mul(spacing)))
          const ph = dot(a.xy, p).mul(a.z).add(b.y)
          const c = cos(ph).mul(b.x).mul(fade)
          dx.addAssign(a.x.mul(c))
          dz.addAssign(a.y.mul(c))
          dy.addAssign(a.w.mul(sin(ph)).mul(fade))
        })
      }
      vWaveH!.assign(dy)
      // Bend onto the sphere. For small angles the series keep float32 exact (R·sinθ and R(1 − cosθ)
      // would lose metres to cancellation on an Earth-sized planet).
      const q = p.add(vec2(dx, dz))
      const r = max(length(q), 1e-9)
      const th = r.div(u.radius)
      const th2 = th.mul(th)
      const small = th.lessThan(0.3)
      const across = select(small, r.mul(float(1).sub(th2.div(6)).add(th2.mul(th2).div(120))), u.radius.mul(sin(th)))
      const drop = select(
        small,
        r.mul(th).mul(float(0.5).sub(th2.div(24)).add(th2.mul(th2).div(720))),
        u.radius.mul(float(1).sub(cos(th)))
      )
      const dir = q.div(r)
      const sinT = across.div(u.radius)
      const up = vec3(dir.x.mul(sinT), cos(th), dir.y.mul(sinT))
      return vec3(dir.x.mul(across), drop.negate(), dir.y.mul(across)).add(up.mul(dy.add(positionGeometry.y)))
    })()
  }

  voxelizeMaterial(material, u)

  const aFlow = kind === 'flow' ? varying(attribute('aFlow', 'vec2')) : null
  const aLocal = kind === 'flow' ? varying(attribute('aLocal', 'vec2')) : null

  material.colorNode = Fn(() => {
    const p = (kind === 'waves' ? vP : aLocal!) as any
    const upModel = kind === 'waves' ? tilt(vec3(0, 1, 0), p, u.radius) : vec3(0, 1, 0)
    const U = normalize(modelWorldMatrix.mul(vec4(upModel, 0)).xyz)
    const V = normalize(cameraPosition.sub(positionWorld))
    const dist = length(positionView)
    // Metres per pixel along the surface, from the screen derivative of the surface coordinate:
    // exact at grazing angles (a distance estimate flattens out there) and with distance. Every
    // procedural mask below is filtered by this so it cannot alias.
    const dp = fwidth(p) as any
    const footprint = max(max(dp.x, dp.y), 1e-4)
    // Keep a feature only while it spans several pixels (shading is nonlinear, so 2 is not enough).
    const keep = (wavelength: any) =>
      smoothstep(FILTER_KEEP_PIXELS[0], FILTER_KEEP_PIXELS[1], wavelength.div(footprint))
    // Anti-aliased half-width of a mask threshold: never changes over less than ~2 px. Mirrors `antiAlias`.
    const aa = (base: any, change: any, pixels = 2) => max(base, max(change, 0).mul(pixels))
    const nx = float(0).toVar(),
      ny = float(1).toVar(),
      nz = float(0).toVar()
    const lost = float(0).toVar() // slope variance of detail too small to draw → extra roughness
    const surfaceFoam = float(0).toVar()
    const sprayMist = float(0).toVar()
    const waveCrestMod = float(1).toVar()
    const windRoughFactor = float(1).toVar()

    if (kind === 'waves') {
      const drift = u.detailDirection.mul(u.time.mul(u.detailSpeed))
      const perpDir = vec2(u.detailDirection.y.negate(), u.detailDirection.x)
      const perpDrift = vec2(drift.y.negate(), drift.x)
      // Fold (1 − det J) now, and one foam lifetime ago (FFT: the held, decaying fold).
      const fold = float(0).toVar(),
        older = float(0).toVar()
      if (fft) {
        // Slopes, Jacobian and foam trail of the FFT cascades at the pixel's rest point. The hardware
        // mip-filters each map by the pixel's footprint (anisotropically at grazing angles), and the slope
        // variance a mip averaged away (mean of s² minus the squared mean slope: LEAN) joins roughness, so
        // the far sea smooths into a wide sky reflection instead of sparkling.
        const sx = float(0).toVar(),
          sz = float(0).toVar(),
          jx = float(0).toVar(),
          jz = float(0).toVar(),
          jc = float(0).toVar(),
          trail = float(0).toVar()
        for (let c = 0; c < FFT_CASCADES; c++) {
          const patch = fft.patch[c]
          const uv = p.add(patch.xy).div(patch.z)
          const sl = texture(fft.slope[c], uv)
          const mo = texture(fft.moments[c], uv)
          sx.addAssign(sl.x)
          sz.addAssign(sl.y)
          jx.addAssign(sl.z)
          jz.addAssign(sl.w)
          jc.addAssign(mo.x)
          lost.addAssign(max(mo.y.sub(sl.x.mul(sl.x).add(sl.y.mul(sl.y))), 0))
          trail.assign(max(trail, mo.z))
        }
        // Normal of the displaced surface: the cross product of its tangents along z and x,
        // (∂Dx/∂z, ∂h/∂z, 1 + ∂Dz/∂z) × (1 + ∂Dx/∂x, ∂h/∂x, ∂Dz/∂x); its y is det J.
        const det = float(1).add(jx).mul(float(1).add(jz)).sub(jc.mul(jc))
        nx.assign(sz.mul(jc).sub(float(1).add(jz).mul(sx)))
        ny.assign(max(det, 0.25))
        nz.assign(sx.mul(jc).sub(float(1).add(jx).mul(sz)))
        fold.assign(float(1).sub(det))
        older.assign(trail)
        // Capillary ripples finer than the spectrum's shortest wave; the swell-scale noise layers of the
        // Gerstner path are left out (the spectrum has those waves for real).
        const scale3 = u.detailScale.mul(0.17)
        const n1 = mx_noise_vec3(vec3(p.add(drift).div(u.detailScale), u.time.mul(0.15)))
        const n2 = mx_noise_vec3(vec3(p.sub(drift.mul(0.6)).div(u.detailScale.mul(0.43)), u.time.mul(0.23).add(7.1)))
        const n3 = mx_noise_vec3(
          vec3(p.add(drift.mul(0.35)).add(perpDrift.mul(0.25)).div(scale3), u.time.mul(0.37).add(13.7))
        )
        const f1 = keep(u.detailScale),
          f2 = keep(u.detailScale.mul(0.43)),
          f3 = keep(scale3)
        const ripple = n1.xy
          .mul(f1)
          .add(n2.xy.mul(f2.mul(0.5)))
          .add(n3.xy.mul(f3.mul(0.25)))
          .mul(u.detail)
        nx.addAssign(ripple.x)
        nz.addAssign(ripple.y)
        lost.addAssign(
          u.detail
            .mul(u.detail)
            .mul(max(float(1.75).sub(f1).sub(f2.mul(0.5)).sub(f3.mul(0.25)), float(0)))
            .mul(0.08)
        )
      } else {
        // Organic domain-warped Gerstner crests + wave-group envelope so distant swells break
        // out of uniform cross-hatched diamond lattices across wide coastal bays.
        const pWave = p.add(mx_noise_vec3(vec3(p.div(42.0).sub(drift.mul(0.05)), u.time.mul(0.03))).xy.mul(9.5))
        const jxx = float(1).toVar(),
          jxz = float(0).toVar(),
          jzz = float(1).toVar()
        const oxx = float(1).toVar(),
          oxz = float(0).toVar(),
          ozz = float(1).toVar()
        Loop({ start: int(0), end: u.waveCount, type: 'int', condition: '<' }, ({ i }: any) => {
          const a = u.waveA.element(i) as any
          const b = u.waveB.element(i) as any
          const fade = keep(float(TAU).div(a.z))
          const ph = dot(a.xy, pWave).mul(a.z).add(b.y)
          const s = sin(ph),
            c = cos(ph)
          const ka = a.z.mul(a.w)
          nx.subAssign(a.x.mul(ka).mul(c).mul(fade))
          nz.subAssign(a.y.mul(ka).mul(c).mul(fade))
          const kc = a.z.mul(b.x).mul(s).mul(fade)
          ny.subAssign(kc)
          lost.addAssign(ka.mul(ka).mul(float(1).sub(fade)))
          const wk = a.z.mul(b.x).mul(fade)
          const cur = wk.mul(s),
            prev = wk.mul(sin(ph.add(b.z.mul(FOAM_LIFETIME))))
          jxx.subAssign(cur.mul(a.x.mul(a.x)))
          jxz.subAssign(cur.mul(a.x).mul(a.y))
          jzz.subAssign(cur.mul(a.y.mul(a.y)))
          oxx.subAssign(prev.mul(a.x.mul(a.x)))
          oxz.subAssign(prev.mul(a.x).mul(a.y))
          ozz.subAssign(prev.mul(a.y.mul(a.y)))
        })
        const waveGroup = mx_noise_float(vec3(p.div(58.0).sub(drift.mul(0.06)), u.time.mul(0.035)))
          .mul(0.5)
          .add(0.5)
        waveCrestMod.assign(smoothstep(0.32, 0.85, waveGroup))
        const groupGain = mix(float(0.28), float(1.42), waveGroup)
        nx.mulAssign(groupGain)
        nz.mulAssign(groupGain)

        // Ripples: fine close-up capillary cascades + multi-scale wind-driven wavelets/gusts so coastal
        // overlooks up to 450+ m retain organic surface breakup without sub-pixel aliasing.
        const scale3 = u.detailScale.mul(0.17)
        const scaleSwell = u.detailScale.mul(8.0)
        const scaleWind = u.detailScale.mul(22.0)
        const scaleGust = u.detailScale.mul(52.0)
        const pRot = vec2(p.x.mul(0.8).sub(p.y.mul(0.6)), p.x.mul(0.6).add(p.y.mul(0.8)))
        const gustPatch = mx_noise_float(vec3(p.sub(drift.mul(0.2)).div(u.detailScale.mul(18.0)), u.time.mul(0.06)))
          .mul(0.5)
          .add(0.5)
        const n1 = mx_noise_vec3(vec3(p.add(drift).div(u.detailScale), u.time.mul(0.15)))
        const n2 = mx_noise_vec3(vec3(p.sub(drift.mul(0.6)).div(u.detailScale.mul(0.43)), u.time.mul(0.23).add(7.1)))
        const n3 = mx_noise_vec3(
          vec3(p.add(drift.mul(0.35)).add(perpDrift.mul(0.25)).div(scale3), u.time.mul(0.37).add(13.7))
        )
        const nSwell = mx_noise_vec3(vec3(pRot.add(drift.mul(0.4)).div(scaleSwell), u.time.mul(0.1).add(3.3)))
        const nWind = mx_noise_vec3(vec3(p.sub(drift.mul(0.25)).div(scaleWind), u.time.mul(0.07).add(19.4)))
        const nGust = mx_noise_vec3(vec3(pRot.add(drift.mul(0.15)).div(scaleGust), u.time.mul(0.05).add(27.1)))
        const f1 = keep(u.detailScale),
          f2 = keep(u.detailScale.mul(0.43)),
          f3 = keep(scale3),
          fSwell = keep(scaleSwell),
          fWind = keep(scaleWind),
          fGust = keep(scaleGust)
        const oceanSwell = smoothstep(0.06, 0.25, u.crest)
        const swellGain = mix(float(0.32), float(1.0), oceanSwell)
        const gustGain = mix(float(0.55), float(1.45), gustPatch)
        const ripple = n1.xy
          .mul(f1)
          .add(n2.xy.mul(f2.mul(0.5)))
          .add(n3.xy.mul(f3.mul(0.25)))
          .add(nSwell.xy.mul(fSwell.mul(1.15).mul(swellGain)))
          .add(nWind.xy.mul(fWind.mul(0.95).mul(swellGain)))
          .add(nGust.xy.mul(fGust.mul(0.65).mul(swellGain)))
          .mul(u.detail)
          .mul(gustGain)
        nx.addAssign(ripple.x)
        nz.addAssign(ripple.y)
        lost.addAssign(
          u.detail
            .mul(u.detail)
            .mul(
              max(
                float(1.75)
                  .add(float(2.75).mul(swellGain))
                  .sub(f1)
                  .sub(f2.mul(0.5))
                  .sub(f3.mul(0.25))
                  .sub(fSwell.mul(1.15).mul(swellGain))
                  .sub(fWind.mul(0.95).mul(swellGain))
                  .sub(fGust.mul(0.65).mul(swellGain)),
                float(0)
              )
            )
            .mul(0.08)
            .mul(gustGain)
        )
        fold.assign(float(1).sub(jxx.mul(jzz).sub(jxz.mul(jxz))))
        older.assign(float(1).sub(oxx.mul(ozz).sub(oxz.mul(oxz))))
      }
      // Whitecaps: only where the surface is squeezed past the whitecap threshold. Breakup noise is
      // stretched anisotropically along `u.detailDirection` so storm whitecaps elongate into wind-
      // sheared foam streaks instead of round blobs, and the mask one lifetime ago leaves a fading trail.
      const windCoord = vec2(
        dot(p, u.detailDirection).sub(u.time.mul(u.detailSpeed).mul(0.6)).div(u.detailScale.mul(7.0)),
        dot(p, perpDir).div(u.detailScale.mul(1.4))
      )
      if (!fft) {
        const windSlick = mx_noise_float(vec3(windCoord.mul(0.28), u.time.mul(0.04)))
          .mul(0.5)
          .add(0.5)
        windRoughFactor.assign(mix(float(0.75), float(1.38), windSlick))
      }
      const windFine = vec2(
        dot(p, u.detailDirection).sub(u.time.mul(u.detailSpeed).mul(0.9)).div(u.detailScale.mul(2.8)),
        dot(p, perpDir).div(u.detailScale.mul(0.65))
      )
      const fCapMacro = keep(u.detailScale.mul(1.4))
      const fCapFine = keep(u.detailScale.mul(0.65))
      const breakupMacro = mx_noise_float(vec3(windCoord, u.time.mul(0.22))).mul(fCapMacro)
      const breakupFine = mx_noise_float(vec3(windFine, u.time.mul(0.31).add(4.3))).mul(fCapFine)
      const breakup = breakupMacro.mul(0.065).add(breakupFine.mul(0.03))
      const streakFilter = mix(float(1), smoothstep(-0.4, 0.35, breakupMacro.add(breakupFine.mul(0.6))), fCapMacro)
      const cut = float(WHITECAP_THRESHOLD.base).add(float(1).sub(u.whitecaps).mul(WHITECAP_THRESHOLD.range))
      // Widen the threshold upward only: anti-aliasing can make a crest fade in over a pixel or two,
      // but it can never make foam appear where the surface is not being squeezed.
      const foldAA = min(aa(0.06, fwidth(fold) as any), 0.25)
      const whitecap = smoothstep(cut, cut.add(foldAA.mul(2)), fold.add(breakup))
        .mul(streakFilter)
        .mul(smoothstep(0.12, 0.4, u.crest)) // calm water cannot whitecap
        .mul(smoothstep(0, 0.02, u.whitecaps))
      const whitecapOlder = smoothstep(cut, cut.add(foldAA.mul(2)), older.add(breakup))
        .mul(streakFilter)
        .mul(smoothstep(0.12, 0.4, u.crest))
        .mul(smoothstep(0, 0.02, u.whitecaps))
      surfaceFoam.assign(max(whitecap, whitecapOlder.mul(FOAM_DECAY)))
      sprayMist.assign(
        smoothstep(cut.mul(0.78), cut.add(0.42), fold)
          .mul(smoothstep(0.35, 0.85, u.whitecaps))
          .mul(smoothstep(0.25, 0.7, u.crest))
          .mul(streakFilter)
      )
    } else {
      // Flow map: three noise layers advected downstream, half a cycle apart, cross-faded so neither
      // stretches too far before it resets.
      const flow = aFlow! as any
      const t0 = fract(u.time.div(u.flowPeriod))
      const t1 = fract(u.time.div(u.flowPeriod).add(0.5))
      const w0 = float(1).sub(abs(t0.mul(2).sub(1)))
      const f0 = keep(u.detailScale.mul(5.0)),
        f1 = keep(u.detailScale),
        f2 = keep(u.detailScale.div(2.3)),
        f3 = keep(u.detailScale.div(5.8))
      const layer = (t: any, offset: number) => {
        const q = p
          .sub(flow.mul(t.mul(u.flowPeriod)))
          .div(u.detailScale)
          .add(offset)
        return mx_noise_vec3(vec3(q.div(5.0), 8.9))
          .xy.mul(f0.mul(0.28))
          .add(mx_noise_vec3(vec3(q, 0.0)).xy.mul(f1))
          .add(mx_noise_vec3(vec3(q.mul(2.3), 3.7)).xy.mul(f2.mul(0.5)))
          .add(mx_noise_vec3(vec3(q.mul(5.8), 11.1)).xy.mul(f3.mul(0.25)))
      }
      const strength = u.detail.mul(float(1).add(length(flow).mul(0.3)))
      const ripple = mix(layer(t1, 17.3), layer(t0, 0), w0).mul(strength)
      nx.addAssign(ripple.x)
      nz.addAssign(ripple.y)
      lost.addAssign(
        strength
          .mul(strength)
          .mul(max(float(1.98).sub(f0.mul(0.28)).sub(f1.mul(0.95)).sub(f2.mul(0.5)).sub(f3.mul(0.25)), float(0)))
          .mul(0.08)
      )
      // Rapids: foam streaks where the water runs fast. The streak is filtered out once it is
      // sub-pixel (keep), and its threshold is widened by its screen derivative before that.
      const streak = mix(
        mx_noise_float(vec3(p.sub(flow.mul(t1.mul(u.flowPeriod))).div(u.detailScale.mul(1.7)), 1.3)),
        mx_noise_float(vec3(p.sub(flow.mul(t0.mul(u.flowPeriod))).div(u.detailScale.mul(1.7)), 1.3)),
        w0
      )
      const streakAA = aa(0.25, fwidth(streak) as any)
      surfaceFoam.assign(
        smoothstep(u.rapids, u.rapids.mul(1.8), length(flow))
          .mul(smoothstep(float(0.15).sub(streakAA), float(0.15).add(streakAA), streak))
          .mul(keep(u.detailScale.mul(1.7)))
      )
    }

    // Tangent-plane normal → model space (bent onto the sphere for oceans) → world.
    const nTangent = normalize(vec3(nx, max(ny, 0.02), nz))
    const nModel = kind === 'waves' ? tilt(nTangent, p, u.radius) : nTangent
    const nWave = normalize(modelWorldMatrix.mul(vec4(nModel, 0)).xyz)
    const N = voxelNormal(nWave, u.voxel)
    const NdotV = max(dot(N, V), 1e-3)
    const L = u.sunDirection
    const sunUp = dot(L, U)
    const sunScale = smoothstep(-0.1, 0.32, sunUp)
    const sunLin = vec3(1).mul(u.sunColor)
    const skyAmbLum = clamp(dot(mix(u.horizonColor, u.skyColor, 0.5), vec3(0.2126, 0.7152, 0.0722)), 0.04, 1.0)
    const directSunLum = clamp(dot(sunLin, vec3(0.2126, 0.7152, 0.0722)).div(3.0), 0.0, 1.2)
    // Physical night luminance (~0.018-0.026) instead of a 0.15 floor so nocturnal foam never glows white;
    // overcast storm daylight weights ambient sky luminance alongside direct sunUp.
    const nightFloor = float(0.018).add(directSunLum.mul(0.04)).clamp(0.015, 0.028)
    const day = mix(
      nightFloor,
      clamp(sunScale.mul(0.55).add(skyAmbLum.mul(0.55)).add(directSunLum.mul(0.3)), 0.3, 1.0),
      sunScale
    )
    const foamLight = mix(nightFloor, clamp(directSunLum.mul(0.58).add(skyAmbLum.mul(0.52)), 0.28, 1.0), sunScale)
    const rough = clamp(
      sqrt(u.roughness.mul(u.roughness).add(lost.mul(SLOPE_VARIANCE_SCALE))).mul(windRoughFactor),
      0.01,
      1
    )

    // Reflection: environment map, or a sky gradient with horizon scattering and solar Mie glow.
    const R = reflect(V.negate(), N)
    const RdotU = dot(R, U)
    // Keep sky/environment lookups and the screen-space march in the upper hemisphere so grazing wave
    // back-slopes never sample the PMREM's dark olive ground hemisphere (single-bounce self-occlusion)
    // and trace the waterline of what stands in the water. `reflectionDirection` mirrors this.
    const Rsky = normalize(R.add(U.mul(max(float(HORIZON_LIFT).sub(RdotU), float(0)))))
    const RdotL = max(dot(Rsky, L), 0)
    const horizonBand = float(1).sub(smoothstep(0, 0.22, max(RdotU, 0)))
    const mieGlow = pow(RdotL, 14)
      .mul(0.32)
      .add(pow(RdotL, 140).mul(0.85))
      .mul(smoothstep(-0.08, 0.18, sunUp))
    const skyGradient = mix(u.horizonColor, u.skyColor, smoothstep(0, 0.48, max(RdotU, 0)))
      .mul(day)
      .add(u.horizonColor.mul(horizonBand.mul(0.12).mul(day)))
      .add(sunLin.div(sunLin.add(vec3(1.5))).mul(mieGlow))
    envNode = environment ? pmremTexture(environment, Rsky, rough) : null
    const sky = envNode ? envNode.rgb.mul(u.environmentIntensity) : skyGradient
    const F = u.reflectivity.add(
      float(1)
        .sub(u.reflectivity)
        .mul(pow(float(1).sub(NdotV), 5))
    )

    // Screen-space reflection: march the mirrored view ray against the prepass depth and read the
    // scene colour where it crosses. It needs the prepass (same frame, water excluded, and the depth
    // of what the ray crosses); without one the reflection is the environment/sky only. A ray that
    // leaves the frame, finds nothing, or crosses something below the surface (the bed) falls back to
    // the environment/sky, and rough water blends into it.
    let reflection = sky as any
    // (Screen-space reflection runs after `depth` & `coverage` below so ultra-shallow shoals avoid half-res shore hairlines.)

    // Sun glint: GGX distribution with Schlick Fresnel, height-correlated Smith visibility, and
    // screen-space normal-derivative roughness filtering to prevent 1 px specular aliasing hairlines.
    const dNdx = dFdx(N)
    const dNdy = dFdy(N)
    const normalVariance = dot(dNdx, dNdx).add(dot(dNdy, dNdy))
    const glintRough = min(sqrt(rough.mul(rough).add(min(normalVariance.mul(0.5), 0.16))), 1)
    const hVec = L.add(V)
    const H = hVec.div(max(length(hVec), 1e-5))
    const NdotH = clamp(dot(N, H), 0, 1)
    const NdotL = max(dot(N, L), 0)
    const alpha = glintRough.mul(glintRough).max(1e-4)
    const a2 = alpha.mul(alpha)
    const denom = NdotH.mul(NdotH).mul(a2.sub(1)).add(1)
    const D = a2.div(denom.mul(denom).mul(Math.PI))
    const gv = NdotL.mul(sqrt(a2.add(float(1).sub(a2).mul(NdotV.mul(NdotV)))))
    const gl = NdotV.mul(sqrt(a2.add(float(1).sub(a2).mul(NdotL.mul(NdotL)))))
    const V_smith = float(0.5).div(max(gv.add(gl), 1e-5))
    const Fh = u.reflectivity.add(
      float(1)
        .sub(u.reflectivity)
        .mul(pow(float(1).sub(clamp(dot(H, V), 0, 1)), 5))
    )
    const rawGlint = u.sunColor
      .mul(D.mul(Fh).mul(V_smith).mul(NdotL).mul(u.specular))
      .mul(smoothstep(-0.02, 0.05, sunUp))
    // Softly compress high-intensity sun paths so river & ocean glints do not clip flat white.
    const glint = rawGlint.div(rawGlint.mul(0.18).add(1.0))

    // What is behind the surface: compute vertical depth first from screenUV, reject any terrain pixel at/above
    // the undisturbed water surface elevation so wave crests or expanded bank triangles never bleed onto dry land,
    // and taper refraction/SSS smoothly near the waterline.
    const viewZ = positionView.z
    const ownZ = sceneViewZ(sceneDepth, screenUV)
    const rawSceneD = sceneDepth.base.x
    const isFarSky = rawSceneD
      .lessThanEqual(1e-6)
      .or(rawSceneD.greaterThanEqual(1 - 1e-6))
      .or(ownZ.lessThanEqual(cameraFar.negate().mul(0.95)))
    const path = min(max(dist.mul(min(ownZ, viewZ).div(viewZ).sub(1)), 0), float(2000))
    // The shoreline stays on the full-resolution depth, so it does not coarsen.
    const rawDepth = path.mul(max(dot(V, U), 0.02)) // ≈ vertical water depth
    // The scene point behind the surface: the bed, or a submerged wall (hull, post).
    const terrainView = positionView.mul(ownZ.div(min(viewZ, float(-1e-4))))
    const upView = cameraViewMatrix.mul(vec4(U, 0)).xyz
    let depth: typeof rawDepth = rawDepth
    let dryDiscard: ReturnType<typeof isFarSky.not>
    if (kind === 'waves') {
      const terrainWorld = cameraWorldMatrix.mul(vec4(terrainView, 1)).xyz
      const seaPoint = positionWorld.sub(U.mul(vWaveH!))
      const bedDelta = terrainWorld.sub(seaPoint)
      const invR = float(1).div(u.radius)
      const lenRatio = length(U.add(bedDelta.mul(invR)))
      const terrainAboveSea = float(2).mul(dot(bedDelta, U)).add(dot(bedDelta, bedDelta).mul(invR)).div(lenRatio.add(1))
      const undisturbedDepth = select(isFarSky, float(2000), terrainAboveSea.negate())
      const fromAbove = dot(V, U).greaterThan(0)
      dryDiscard = fromAbove.and(isFarSky.not()).and(undisturbedDepth.lessThanEqual(0.002))
      depth = select(fromAbove, min(rawDepth, max(undisturbedDepth, float(0))), rawDepth)
    } else {
      dryDiscard = isFarSky.not().and(rawDepth.lessThanEqual(0.002))
    }
    // Shoreline: compute the anti-aliased transition width once up front so wetBed can wait until the surface reaches full coverage.
    const depthStep = fwidth(depth) as any
    // Clamp depth before taking the screen derivative for shoreline AA: deep open-water pixels or
    // 2x2 quads straddling a horizon / seabed-cliff edge must not inflate `band` to thousands of metres.
    const shoreDepth = min(depth, max(u.foamWidth.mul(2), float(1.5)))
    const shoreStep = fwidth(shoreDepth) as any
    // Mirrors `shoreBand`: widened by the quad's depth change, but capped so a steep quad off the
    // waterline cannot make deep water translucent.
    const band = min(
      max(aa(u.foamWidth.mul(0.15), shoreStep, COVERAGE_AA_PIXELS), float(0.06)),
      max(max(u.foamWidth.mul(0.5), footprint.mul(0.25)), float(0.06))
    )
    const coverage = smoothstep(0.002, band, depth)
    if (prepass) {
      // March the same lifted direction the sky fallback looks up: a back-slope ray that sees the sky
      // just above the horizon must also meet a hull or bank at its waterline, or every grazing (high
      // Fresnel) spot falls back to pale sky with only its steeper rim tracing the object: dark outlines.
      const mirrored = normalize(cameraViewMatrix.mul(vec4(Rsky, 0)).xyz).toVar()
      const rayEnd = positionView.add(mirrored.mul(u.reflectionReach)).toVar()
      If(rayEnd.z.greaterThan(cameraNear.negate()), () => {
        // A ray coming back towards the camera stops at the near plane.
        rayEnd.assign(
          positionView.add(mirrored.mul(cameraNear.negate().sub(positionView.z).div(max(mirrored.z, 1e-6))))
        )
      })
      const hit = bool(false).toVar()
      const hitUv = vec2(0).toVar()
      const hitRayZ = float(0).toVar()
      const from = float(0).toVar(),
        to = float(1).toVar()
      Loop(
        {
          start: int(1),
          end: int(REFLECTION_STEPS + 1),
          type: 'int',
          condition: '<'
        },
        ({ i }: any) => {
          // Denser steps near the surface: near objects are what a reflection shows first.
          const s = pow(float(i).div(REFLECTION_STEPS), 2).toVar()
          // Step in view space and project each sample: rayPos.z is exact for that screen position.
          const rayPos = mix(positionView, rayEnd, s).toVar()
          const uv = getScreenPosition(rayPos, cameraProjectionMatrix).toVar()
          If(uv.x.lessThan(0).or(uv.x.greaterThan(1)).or(uv.y.lessThan(0)).or(uv.y.greaterThan(1)), () => Break())
          // Depth is negative in front of the camera: the ray is behind the scene once it is more negative.
          If(rayPos.z.lessThanEqual(prepass.viewZ(uv)), () => {
            from.assign(pow(float(i).sub(1).div(REFLECTION_STEPS), 2))
            to.assign(s)
            hit.assign(true)
            hitUv.assign(uv)
            hitRayZ.assign(rayPos.z)
            Break()
          })
        }
      )
      // Bisect the bracket so the reflection lands on the object's edge, not the nearest whole step.
      If(hit, () => {
        Loop({ start: int(0), end: int(4), type: 'int', condition: '<' }, () => {
          const s = from.add(to).mul(0.5).toVar()
          const rayPos = mix(positionView, rayEnd, s).toVar()
          const midUv = getScreenPosition(rayPos, cameraProjectionMatrix).toVar()
          const crossed = rayPos.z.lessThanEqual(prepass.viewZ(midUv))
          to.assign(select(crossed, s, to))
          hitUv.assign(select(crossed, midUv, hitUv))
          hitRayZ.assign(select(crossed, rayPos.z, hitRayZ))
          from.assign(select(crossed, from, s))
        })
      })
      // Water reflects the air hemisphere only: the lifted ray only rises, so a hit below the reflecting
      // point is the bed seen through the water (`surfaceHitWeight` mirrors the fade). A height ramp
      // offset above the surface would reject every waterline hit of a grazing ray. Ultra-shallow shoals
      // fade by water depth instead, so half-res prepass depth texels never trace dark contours onto sandbars;
      // a submerged wall (hull, post) behind the surface is not a shoal, so the trace reaches its waterline.
      const hitPos = getViewPosition(hitUv, prepass.depth(hitUv), cameraProjectionMatrixInverse)
      const above = dot(hitPos.sub(positionView), upView)
      // A wall's reflection lands nearly straight above the point behind the surface; a bank's lies off to
      // the side. `shallowReflectionWeight` mirrors this.
      const fromBehind = hitPos.sub(terrainView)
      const rise = dot(fromBehind, upView).div(max(length(fromBehind), 1e-6))
      const zDiff = prepass.viewZ(hitUv).sub(hitRayZ)
      const maxThick = max(float(2.0), dist.mul(0.06))
      const validHit = hit.and(zDiff.greaterThanEqual(float(-0.25))).and(zDiff.lessThan(maxThick))
      const edge = max(min(min(hitUv.x, float(1).sub(hitUv.x)), min(hitUv.y, float(1).sub(hitUv.y))), 0)
      const weight = smoothstep(0, SURFACE_HIT_FADE, above)
        .mul(mix(smoothstep(0.12, 0.5, depth), float(1), smoothstep(0.75, 0.9, rise)))
        .mul(smoothstep(0, 0.08, edge))
        .mul(smoothstep(0.08, 0.45, rough).oneMinus())
        .mul(smoothstep(6, 1.5, footprint))
      const traced = select(validHit, weight, float(0))
      reflection = mix(sky, prepass.colour(hitUv), traced)
    }
    if (planar) {
      // The mirrored render, sampled where this pixel's mirror image is (the render is flipped across), bent by the
      // surface normal and blurred up and down by the wind's roughness.
      const onPlane = float(1)
        .sub(smoothstep(0.4, 1.2, abs(positionWorld.y.sub(u.planarHeight))))
        .mul(u.planarStrength)
      const tilt = cameraViewMatrix.mul(vec4(N.sub(U), 0)).xy
      const base = vec2(float(1).sub(screenUV.x), screenUV.y).add(
        vec2(tilt.x.negate(), tilt.y.negate())
          .mul(u.planarDistortion)
          .mul(max(u.planarDistortionFloor, min(float(1), float(30).div(dist))))
      )
      // A Gaussian of σ = half the blur, in PLANAR_BLUR_TAPS taps each side (7 left a seven-step staircase in a long
      // streak; a mirror, blur 0, samples one point however many taps).
      const R = PLANAR_BLUR_TAPS
      const step = u.reflectionBlur.div(screenSize).div(R)
      let sum: any = vec3(0)
      let total = 0
      for (let k = -R; k <= R; k++) {
        const w = Math.exp((-2 * k * k) / (R * R))
        const at = base.add(step.mul(k)).clamp(0.0005, 0.9995)
        sum = sum.add(planar.sample(at).rgb.mul(w))
        total += w
      }
      reflection = mix(reflection, sum.div(total), onPlane)
    }
    // A stylised lake: the reflection pulled toward a slate tint and darkened.
    reflection = mix(reflection, u.reflectionTint.mul(day), u.reflectionTintAmount)
      .mul(u.reflectionDarken)
      .mul(u.reflectionScale)
      .add(
        u.distantReflectionLight.mul(
          dist
            .sub(u.distantReflectionRamp.x)
            .div(u.distantReflectionRamp.y.sub(u.distantReflectionRamp.x).max(1e-3))
            .clamp(0, 1)
        )
      )
    const shallowTaper = smoothstep(0.05, 1.2, depth)
    const bend = cameraViewMatrix.mul(vec4(N.sub(U), 0)).xy
    const offset = vec2(bend.x, bend.y.negate())
      .mul(u.refraction)
      .mul(min(float(1), float(10).div(dist)))
      .mul(shallowTaper)
    const refractedUv = clamp(screenUV.add(offset), vec2(0.001), vec2(0.999))
    const refractedZ = sceneViewZ(sceneDepth, refractedUv)
    const useRefracted = refractedZ.lessThan(viewZ)
    const uv = select(useRefracted, refractedUv, screenUV)
    const behind = viewportSharedTexture(uv).rgb
    // Wet bed darkening starts smoothly past the shoreline transition band so distant shallow slopes never show a dark contour ring.
    const wetBed = smoothstep(max(band.mul(0.85), float(0.06)), max(band.mul(1.9), float(0.36)), depth).mul(
      exp(depth.negate().mul(0.32))
    )
    const wetBehind = behind.mul(mix(float(1), float(0.62), wetBed))
    const baseCScale = clamp(u.detailScale.mul(0.95), float(0.4), float(1.1))
    const targetCScale = clamp(max(baseCScale, footprint.mul(2.8)), float(0.4), float(1.6))
    const cOct = max(log2(targetCScale.div(baseCScale)), float(0))
    const cLo = floor(cOct)
    const cBlend = fract(cOct)
    const cScaleA = baseCScale.mul(pow(float(2), cLo))
    const cScaleB = cScaleA.mul(2)
    const causticEnv = smoothstep(0.03, 0.2, depth)
      .mul(exp(depth.negate().mul(0.7)))
      .mul(smoothstep(0.02, 0.25, sunUp))
      .mul(smoothstep(0.7, 0.14, footprint))
    const caustic = float(0).toVar()
    const evalVoronoiRidge = (scale: any, weight: any) => {
      const pRot = vec2(p.x.mul(0.8).sub(p.y.mul(0.6)), p.x.mul(0.6).add(p.y.mul(0.8)))
      const adv = u.detailDirection.mul(u.time.mul(0.24))
      const warpCoarse = mx_noise_vec3(vec3(p.div(scale.mul(1.9)), u.time.mul(0.16))).xy.mul(0.65)
      const warpFine = mx_noise_vec3(vec3(pRot.div(scale.mul(0.75)), u.time.mul(0.27).add(4.1))).xy.mul(0.26)
      const cUv1 = p.div(scale).add(adv).add(warpCoarse).add(warpFine)
      const cUv2 = pRot
        .div(scale.mul(0.82))
        .sub(u.detailDirection.mul(u.time.mul(0.19)))
        .add(vec2(5.3, 2.9))
        .sub(warpCoarse.mul(0.85))
        .add(warpFine.mul(1.1))
      const cw1 = mx_worley_noise_vec2(cUv1)
      const cw2 = mx_worley_noise_vec2(cUv2)
      const e1 = sqrt(max(cw1.y, 0)).sub(sqrt(max(cw1.x, 0)))
      const e2 = sqrt(max(cw2.y, 0)).sub(sqrt(max(cw2.x, 0)))
      const r1 = pow(float(1).sub(smoothstep(0, 0.26, e1)), 3.2)
      const r2 = pow(float(1).sub(smoothstep(0, 0.26, e2)), 3.2)
      const waveInt = sin(cUv1.x.mul(4.2).add(cos(cUv2.y.mul(3.7))))
        .mul(0.5)
        .add(0.5)
      const filament = r1.mul(r2).mul(2.2).add(r1.add(r2).mul(0.07).mul(waveInt))
      const cluster = mx_noise_float(vec3(p.div(scale.mul(3.2)), u.time.mul(0.08)))
        .mul(0.35)
        .add(0.65)
      return filament.mul(cluster).mul(weight)
    }
    If(causticEnv.greaterThan(0.005), () => {
      const vA = evalVoronoiRidge(cScaleA, float(1))
      const vB = evalVoronoiRidge(cScaleB, float(1))
      caustic.assign(mix(vA, vB, cBlend).mul(causticEnv))
    })
    const bedLum = dot(wetBehind, vec3(0.2126, 0.7152, 0.0722))
    const bedSunMask = smoothstep(0.015, 0.14, bedLum)
    const causticSun = sunLin.div(sunLin.add(vec3(1.0)))
    const litBehind = wetBehind.add(
      wetBehind
        .mul(0.82)
        .add(vec3(0.02, 0.045, 0.055))
        .mul(causticSun)
        .mul(caustic)
        .mul(bedSunMask)
        .mul(0.38)
    )
    // Beer–Lambert: each channel keeps exp(−σ·path) of the bed (red first), and the rest is light
    // scattered back out of the water body, so shallows show the bed tinted and deep water is scatter.
    const absorbPath = min(path, depth.div(max(dot(V, U), 0.02)))
    const transmit = exp(absorbPath.negate().mul(u.absorption))
    const waveH = kind === 'waves' ? vWaveH!.mul(shallowTaper) : float(0)
    const crestMask =
      kind === 'waves'
        ? smoothstep(0.18, 0.55, waveH)
            .mul(shallowTaper)
            .mul(smoothstep(1.2, 0.2, footprint))
            .mul(waveCrestMod)
        : float(0)
    const sssSun = sunLin.div(sunLin.add(vec3(1)))
    const sssView = pow(max(dot(V, normalize(L.negate().add(N.mul(0.35)))), 0), 4)
    const sss = vec3(0.03, 0.18, 0.16).mul(sssSun).mul(sssView.mul(0.75).add(0.03)).mul(crestMask)
    const body = litBehind
      .mul(transmit)
      .add(u.scatterColor.mul(day).mul(float(1).sub(transmit)))
      .add(sss)

    // Shoreline coverage & step were already resolved above so wetBed waits for full surface coverage.
    // Shore foam: domain-warped multi-octave fBm froth + soft bubble filaments, tightened to close-mid view.
    const baseFScale = max(u.detailScale.mul(0.5), 0.35)
    const targetFScale = min(max(baseFScale, footprint.mul(3.2)), float(2.2))
    const fOct = max(log2(targetFScale.div(baseFScale)), float(0))
    const fLo = floor(fOct)
    const fBlend = fract(fOct)
    const fScaleA = baseFScale.mul(pow(float(2), fLo))
    const fScaleB = fScaleA.mul(2)
    const laceVis = smoothstep(2.5, 0.45, footprint)
    const patchScale = min(max(u.detailScale.mul(6.5), footprint.mul(10.0)), float(18.0))
    const shorePatch = mx_noise_float(vec3(p.div(patchScale), u.time.mul(0.14)))
      .mul(0.5)
      .add(0.5)
    const foamLace = float(0).toVar()
    const evalFoamLace = (scale: any) => {
      const pFlow = kind === 'flow' ? p.sub(aFlow!.mul(u.time.mul(0.18))) : p
      const warpCoarse = mx_noise_vec3(vec3(pFlow.div(scale.mul(1.6)), u.time.mul(0.16))).xy.mul(0.62)
      const warpFine = mx_noise_vec3(vec3(pFlow.div(scale.mul(0.55)), u.time.mul(0.26).add(3.7))).xy.mul(0.24)
      const uvF = pFlow.div(scale).add(warpCoarse).add(warpFine)
      const w = mx_worley_noise_vec2(uvF)
      const edge = sqrt(max(w.y, 0)).sub(sqrt(max(w.x, 0)))
      const lace = pow(float(1).sub(smoothstep(0.02, 0.4, edge)), 1.45)
      const froth = smoothstep(
        -0.08,
        0.58,
        mx_noise_float(vec3(uvF.mul(2.1), u.time.mul(0.22)))
          .mul(0.65)
          .add(mx_noise_float(vec3(uvF.mul(4.8), u.time.mul(0.35).add(9.1))).mul(0.35))
      )
      return mix(lace.mul(froth), froth.mul(0.75), 0.35).clamp(0, 1)
    }
    If(laceVis.greaterThan(0.005), () => {
      const lA = evalFoamLace(fScaleA)
      const lB = evalFoamLace(fScaleB)
      foamLace.assign(
        mix(lA, lB, fBlend)
          .mul(smoothstep(0.34, 0.84, shorePatch))
          .clamp(0, 1)
      )
    })
    const fallbackPatch = smoothstep(0.45, 0.86, shorePatch).mul(0.26)
    const foamCellular = mix(fallbackPatch, foamLace, laceVis)
    const levels = depth.div(u.foamWidth)
    const laceLevels = depth.div(u.foamWidth.mul(1.6))
    const lap = sin(u.time.mul(1.3).sub(laceLevels.mul(5)))
      .mul(0.12)
      .add(shorePatch.sub(0.5).mul(0.28))
      .mul(smoothstep(0.06, 0.45, laceLevels))
    const laceLevelsPerPixel = fwidth(laceLevels) as any
    const laceLevelAA = min(aa(0.1, laceLevelsPerPixel), 0.5)
    // The band's own width in pixels. Past this range the whole band is thinner than a pixel, no ramp
    // can keep it smooth, so it is dimmed by the fraction of a pixel it covers: otherwise the outer
    // edge of the foam aliases into a hard ring at aerial range.
    const laceLevelSpan = float(FOAM_SPAN).add(laceLevelAA.mul(2))
    const laceBandPixels = laceLevelSpan.div(max(laceLevelsPerPixel, 1e-6))
    // Foam belongs to a bank, not a thin sheet over near-flat ground: require the bed to rise about
    // 0.5 … 3% across the surface, so a shallow flat shelf stays clear instead of foaming all over.
    const bank = smoothstep(0.005, 0.03, depthStep.div(max(footprint, 1e-4)))
    const calmShore =
      kind === 'flow'
        ? smoothstep(0.3, 1.5, length(aFlow!)).mul(0.78).add(0.12)
        : smoothstep(0.06, 0.35, u.crest).mul(0.9)
    const swashFloor = float(0.16)
      .mul(calmShore)
      .mul(float(1).sub(smoothstep(0, 0.06, levels)))
      .mul(smoothstep(0.22, 0.78, shorePatch))
    const edgeSoft = smoothstep(0.01, 0.075, depth)
    const shore = float(1)
      .sub(smoothstep(float(0.15).add(lap).sub(laceLevelAA), float(1).add(lap).add(laceLevelAA), laceLevels))
      .mul(max(swashFloor, foamCellular.mul(mix(float(0.42), float(1), calmShore))))
      .mul(smoothstep(0, 1, laceBandPixels))
      .mul(bank)
      .mul(edgeSoft)
    // Contact foam: smooth noise-modulated weighted average over screen-space taps gated by depth,
    // breaking organically around rocks and piers instead of drawing a chalk sticker outline.
    const pxStep = vec2(dFdx(screenUV.x), dFdy(screenUV.y))
    const dZdx = dFdx(viewZ)
    const dZdy = dFdy(viewZ)
    const contactSum = float(0).toVar()
    let weightSum = 0
    for (const [tx, ty, weight] of CONTACT_TAPS) {
      const tapZ = sceneViewZ(sceneDepth, screenUV.add(pxStep.mul(vec2(tx, ty))))
      const expectedZ = viewZ.add(dZdx.mul(tx)).add(dZdy.mul(ty))
      const front = tapZ.sub(expectedZ)
      contactSum.addAssign(smoothstep(0.02, 0.25, front).mul(weight))
      weightSum += weight
    }
    const contactAvg = contactSum.div(weightSum)
    const contactScale = smoothstep(u.foamWidth.mul(3.5), u.foamWidth.mul(1.0), footprint)
    const contactDepthGate = smoothstep(0.01, 0.16, depth)
    const contactTex = mix(
      smoothstep(0.38, 0.86, shorePatch).mul(0.45),
      foamLace
        .mul(0.88)
        .add(smoothstep(0.42, 0.88, shorePatch).mul(0.32))
        .clamp(0, 1),
      laceVis
    )
    const flowBoost = kind === 'flow' ? float(1.4) : float(1.0)
    const contactFoam = contactAvg.mul(flowBoost).clamp(0, 1).mul(contactDepthGate).mul(contactTex).mul(contactScale)
    const foam = max(max(shore, contactFoam), surfaceFoam).mul(u.foam).clamp(0, 1)

    // Shoreline: the water darkens over its first metres of depth (the shore's reflection and the bed's shade), and a
    // stylised band of shore colour marks the waterline a few pixels wide at any distance.
    const darken = float(1).sub(u.shoreDarkening.mul(float(1).sub(smoothstep(0.2, 2.5, depth))))
    // Fresnel does not depend on depth: a film of water reflects the sky as much as the open sea does, so
    // the shoreline fades the surface out through alpha (`coverage`) only. Scaling the reflection down there
    // as well left the dark scattering body showing through the 1–2 px partly covered rows at grazing
    // angles: a dark dashed outline round every shallow patch.
    const lit = mix(body, reflection, F).add(glint.mul(coverage)).mul(darken)
    const mistTerm = sprayMist
      .mul(pow(float(1).sub(NdotV), 1.7))
      .mul(0.42)
      .mul(coverage)
    const litWithSpray = mix(lit, u.horizonColor.mul(foamLight.mul(0.85).add(0.15)), mistTerm)
    const shorePixels = depth.div(max(depthStep, 1e-5))
    const shoreLine = float(1)
      .sub(smoothstep(u.shoreBandPixels.mul(0.5), u.shoreBandPixels, shorePixels))
      .mul(u.shoreBand)
    const shaded = mix(litWithSpray, u.shoreBandColor.mul(day), shoreLine)
    If(dryDiscard, () => {
      Discard()
    })
    return vec4(mix(shaded, u.foamColor.mul(foamLight), foam), max(coverage, shoreLine).mul(u.opacity))
  })()

  material.userData.environmentNode = envNode

  return material
}
