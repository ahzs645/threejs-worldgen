import {
  AddEquation,
  BufferAttribute,
  Color,
  CustomBlending,
  type DepthTexture,
  type DirectionalLight,
  FloatType,
  HalfFloatType,
  InstancedBufferGeometry,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  NearestFilter,
  type Object3D,
  OneFactor,
  PCFShadowMap,
  PlaneGeometry,
  QuadMesh,
  RedFormat,
  RenderTarget,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  type Camera,
  type PerspectiveCamera,
  type Renderer,
  type Texture
} from 'three/webgpu'
import {
  BasicShadowFilter,
  Discard,
  Fn,
  If,
  Loop,
  PCFShadowFilter,
  abs,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraWorldMatrix,
  clamp,
  cos,
  cross,
  dot,
  exp,
  floor,
  float,
  fract,
  fwidth,
  instanceIndex,
  ivec3,
  length,
  lightShadowMatrix,
  logarithmicDepthToViewZ,
  max,
  min,
  mix,
  modelWorldMatrix,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalize,
  orthographicDepthToViewZ,
  perspectiveDepthToViewZ,
  pmremTexture,
  positionGeometry,
  positionView,
  pow,
  reflect,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  viewZToLogarithmicDepth,
  viewZToOrthographicDepth,
  viewZToPerspectiveDepth,
  viewZToReversedOrthographicDepth,
  viewZToReversedPerspectiveDepth,
  viewportSharedTexture
} from 'three/tsl'
import { ParticleLighting, sceneDepthAt } from './system.ts'
import { merge, type DeepPartial } from './options.ts'
import { applySchema, type Schema } from './sanitize.ts'

/** Settings of a {@link FluidSurface}. Plain JSON; all live through `set`. */
export interface FluidSurfaceOptions {
  /** Particle sphere radius, in particle spacings (Δx/2). About 1 makes neighbours overlap into one surface. */
  radius: number
  /** Radius multiplier of tagged particles (`buffers.state.z` ≠ 0, e.g. rain splashes): small drops, not blobs. */
  tagRadius: number
  /** Resolution of the offscreen passes relative to the drawing buffer (0.25…1). */
  resolution: number
  /** Depth smoothing radius, in particle radii (world space; the bilateral filter keeps silhouettes). */
  smoothing: number
  /** Smoothing passes (each a horizontal and a vertical blur), 0…4. */
  iterations: number
  /** Beer–Lambert absorption of the water, per metre (linear RGB): pure water loses red first. */
  absorption: [number, number, number]
  /** In-scattering by suspended matter, per metre: 0 is glass-clear, tens is opaque mud within centimetres. */
  turbidity: number
  /** Colour of the in-scattered light (silt, algae), `#rrggbb`. */
  scatterColor: string
  /** Colour of whitewater (aerated, fast or broken water), `#rrggbb`. */
  foamColor: string
  /** Speeds (m/s) over which water turns to whitewater: none below the first, all above the second. */
  foamSpeed: [number, number]
  /** Most whitewater coverage, 0…1. */
  foam: number
  /** How opaque aerated water gets per metre of thickness (whitewater is translucent where thin). */
  foamDensity: number
  /** Contrast of the flow-aligned streaks in falling whitewater, 0…1. */
  streaks: number
  /**
   * Spray: water where the solver's grid is nearly empty (a node mass of a full cell of 1000 kg/m³ = 1) is drawn as soft
   * mist, not as surface; all mist below the first value, all surface above the second (needs a source with a grid).
   */
  spray: [number, number]
  /** Opacity of one spray particle's mist. */
  mist: number
  /** Width of a spray particle's mist, in particle spacings. */
  mistSize: number
  /** Exposure time of the mist's motion blur, seconds (streak length = speed × shutter). */
  shutter: number
  /** Index of refraction (sets the Fresnel reflectance; 1.333 for water). */
  ior: number
  /** How far the background shifts through the surface, per metre of water thickness (screen fraction). */
  refraction: number
  /** Microfacet roughness of the sun highlight (0.02 glassy … 0.3 rippled). */
  roughness: number
  /** Water thickness (m) over which the rim of the water fades in (anti-aliased edges; a thin film is still a reflecting surface). */
  edge: number
  /** Reflected sky when no `envMap`: zenith, horizon and ground colours, `#rrggbb` (scaled by the lighting's ambient). */
  sky: [string, string, string]
}

/** Partial {@link FluidSurfaceOptions}. */
export type FluidSurfaceInput = DeepPartial<FluidSurfaceOptions>

/** Default surface: clear water. */
export const DEFAULT_FLUID_SURFACE: FluidSurfaceOptions = {
  radius: 1.4,
  tagRadius: 0.38,
  resolution: 1,
  smoothing: 3,
  iterations: 2,
  absorption: [0.45, 0.07, 0.03],
  turbidity: 0.4,
  scatterColor: '#9fc4c8',
  foamColor: '#f4f7f8',
  foamSpeed: [2, 3.4],
  foam: 0.85,
  foamDensity: 45,
  streaks: 0.85,
  spray: [0.05, 0.14],
  mist: 0.05,
  mistSize: 4,
  shutter: 1 / 30,
  ior: 1.333,
  refraction: 0.06,
  roughness: 0.1,
  edge: 0.0005,
  sky: ['#6f93c0', '#c5d3df', '#4a4a40']
}

/** What a {@link FluidSurface} draws: an `MPMSolver` (or anything with its pool buffers). */
export interface FluidSource {
  /**
   * Pool buffers: position xyz (local to `object`), velocity xyz and w > 0 when alive; optionally a state with a tag in z,
   * and the solver's grid (w: node mass) with its `resolution`, which tells spray from bulk water.
   */
  buffers: {
    /** Particle positions xyz (local to `object`), metres. */
    position: any
    /** Particle velocities xyz; w > 0 when alive. */
    velocity: any
    /** Optional particle state; the tag is in z. */
    state?: any
    /** Optional solver grid; w is node mass. */
    grid?: any
  }
  /** Grid nodes along x, y, z (with `buffers.grid`). */
  resolution?: readonly number[]
  /** Pool size. */
  capacity: number
  /** The object the positions are local to. */
  object: {
    /** The object's world matrix, whose elements are column-major. */
    matrixWorld: {
      /** The 16 matrix elements, column-major. */
      elements: ArrayLike<number>
    }
  }
  /** `cellSize` sets the particle spacing (Δx/2). */
  options: {
    /** Solver cell size, metres. */
    cellSize: number
  }
}

/** Bilateral depth filter range in particle radii (narrowed to limit thin-sheet beading). */
export const FLUID_BILATERAL_RANGE_RADII = 1.75

/** Distance (metres) over which mist spray fades in front of opaque scene geometry. */
export const FLUID_MIST_DEPTH_FADE = 0.05

/** Distance (metres) behind the water surface over which refraction ramps in so foreground edges never bleed. */
export const FLUID_REFRACT_DEPTH_RAMP = 0.02

const hermite = (x: number): number => {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

const FLUID_RAIN_KEY = Symbol.for('threejs-particles.fluidRain')
const getFluidRainMap = (): WeakMap<object, number> => {
  const g = globalThis as Record<PropertyKey, unknown>
  if (!(g[FLUID_RAIN_KEY] instanceof WeakMap)) g[FLUID_RAIN_KEY] = new WeakMap<object, number>()
  return g[FLUID_RAIN_KEY] as WeakMap<object, number>
}

/**
 * Validates a refracted screen UV against the opaque scene depth at that target pixel: if the refracted sample lands
 * on foreground geometry (`refractedSceneZ <= surfaceZ`), falls back to the unrefracted pixel UV so foreground rock
 * rims and waterfall lips do not bleed into the water. Over `[0, ramp]` m behind the surface, refraction fades in smoothly.
 */
export function fluidRefractUV(
  uv: readonly [number, number],
  offset: readonly [number, number],
  surfaceZ: number,
  refractedSceneZ: number,
  ramp = FLUID_REFRACT_DEPTH_RAMP
): [number, number] {
  const cu = Math.min(0.999, Math.max(0.001, uv[0]))
  const cv = Math.min(0.999, Math.max(0.001, uv[1]))
  const tu = Math.min(0.999, Math.max(0.001, uv[0] + offset[0]))
  const tv = Math.min(0.999, Math.max(0.001, uv[1] + offset[1]))
  const ok = hermite((refractedSceneZ - surfaceZ) / Math.max(ramp, 1e-6))
  if (ok <= 0) return [cu, cv]
  if (ok >= 1) return [tu, tv]
  return [cu + (tu - cu) * ok, cv + (tv - cv) * ok]
}

/**
 * Screen-UV offset of the refracted background sample for a view-space surface normal (`nx`, `ny`): a ray entering the
 * fluid bends toward -N, and screen v runs down while view y runs up, so u takes -nx and v takes +ny (particles #48).
 */
export function fluidRefractOffset(nx: number, ny: number, refraction: number, thick: number): [number, number] {
  const k = refraction * Math.min(thick, 0.5)
  return [-nx * k, ny * k]
}

/**
 * Wet darkening (0.6…1) of the refracted background: only where the fluid touches what lies behind it (`bedDepth` from
 * the front surface within a few particle radii of the chord `thick`), not ground metres behind a jelly's rim.
 */
export function fluidSoak(thick: number, bedDepth: number, radius: number): number {
  const wet = 1 - hermite((bedDepth - thick - radius) / (3 * radius))
  return 1 - 0.4 * hermite(thick / 0.01) * wet
}

/**
 * Attenuation factor (0…1) for underwater caustics on a pool bed: zero at/above the waterline, rising in shallow
 * clear water, decaying with depth, turbidity, foam, and sun shadow.
 */
export function fluidCausticAttenuation(depth: number, turbidity: number, sunShadow = 1, foam = 0): number {
  if (!(depth > 0)) return 0
  const turb = Math.max(0, turbidity)
  const scatter = 1 - Math.exp(-turb * depth)
  return (
    hermite((depth - 0.008) / (0.06 - 0.008)) *
    Math.exp(-depth * 1.4) *
    Math.exp(-turb * depth * 0.45) *
    (1 - scatter) *
    Math.min(1, Math.max(0, sunShadow)) *
    (1 - Math.min(1, Math.max(0, foam)))
  )
}

/**
 * Depth occlusion multiplier (0…1) for spray mist: fades tightly to zero where opaque scene geometry (`sceneZ`) sits
 * in front of `mistDepth`, and attenuates mist hidden behind an opaque/thick water surface (`surfaceDepth`, `coverage`).
 */
export function fluidMistOcclusion(
  sceneZ: number,
  mistDepth: number,
  surfaceDepth = Infinity,
  coverage = 0,
  fadeRange = FLUID_MIST_DEPTH_FADE
): number {
  const sceneOcc = hermite((sceneZ - mistDepth) / Math.max(fadeRange, 1e-6))
  const waterOcc = 1 - hermite((mistDepth - surfaceDepth + 0.02) / 0.07)
  const cov = Math.min(1, Math.max(0, coverage))
  return sceneOcc * (1 + (waterOcc - 1) * cov)
}

/**
 * Depth slope (metres per texel) the bilateral blur removes before range-weighting, from linear depths `d0` at the
 * pixel and symmetric neighbours at `±b` (`dp`, `dm`), optional mid-span `±k` (`dpk`, `dmk`) and one-sided `±k/±2k`
 * (`dp2k`, `dm2k`), falling back to `±1` (`dp1`, `dm1`) and one-sided `±1/±2` (`dp2`, `dm2`); 0 where neighbours are
 * empty or off the pixel's plane (another surface).
 */
export function fluidBlurSlope(
  d0: number,
  dp: number,
  dm: number,
  b: number,
  radius: number,
  dp1 = 0,
  dm1 = 0,
  k = 0,
  dpk = 0,
  dmk = 0,
  dp2k = 0,
  dm2k = 0
): number {
  const limit = radius * FLUID_BILATERAL_RANGE_RADII * 1.5
  // Any three equally spaced samples (a, mid, c) on one plane are linear in 1/depth, so |mid/a + mid/c - 2|·mid ≈ 0;
  // a drop in front of a pool has large bend and is rejected.
  const planar3 = (a: number, mid: number, c: number, lim = limit) =>
    a > 0 && mid > 0 && c > 0 && Math.abs(mid / a + mid / c - 2) * mid < lim
  if (planar3(dm, d0, dp)) return (dp - dm) / (2 * b)
  if (k > 0) {
    if (planar3(dmk, d0, dpk)) return (dpk - dmk) / (2 * k)
    // Near a silhouette (within b texels of empty sky), probe inward on one side using the interior pair (dpk, dp2k)
    // rather than d0 so raw edge-sphere bumps are smoothed onto the interior plane instead of amplified (particles #50).
    // Tighter planarity tolerance keeps one-sided extrapolation on genuinely flat grazing faces, not curved rims.
    const edgeLimit = radius * FLUID_BILATERAL_RANGE_RADII * 0.75
    if (planar3(d0, dpk, dp2k, edgeLimit)) return (dp2k - dpk) / k
    if (planar3(dm2k, dmk, d0, edgeLimit)) return (dmk - dm2k) / k
  }
  // A strip thinner than 2k texels (a top face at an extreme grazing angle): adjacent texels still carry the slope.
  if (planar3(dm1, d0, dp1)) return (dp1 - dm1) / 2
  return 0
}

/**
 * Depth-aware 2×2 bilinear sample of a nearest-filtered depth buffer at fractional texel offset `(fx, fy)` ∈ [0, 1]²:
 * averages only non-zero taps within `range` of the nearest non-zero tap (preventing depth smearing between a
 * foreground drop and a background pool), returns the effective center-of-mass offset `(ex, ey)` of the valid taps
 * so edge normals never collapse their span, and returns bilinear silhouette occupancy `allOcc` (0…1, 1 whenever all
 * 4 taps are covered, including drop-over-pool).
 */
export function fluidBilinearDepth(
  d00: number,
  d10: number,
  d01: number,
  d11: number,
  fx: number,
  fy: number,
  range: number
): { depth: number; occ: number; ex: number; ey: number } {
  const w00 = (1 - fx) * (1 - fy)
  const w10 = fx * (1 - fy)
  const w01 = (1 - fx) * fy
  const w11 = fx * fy
  const allOcc = (d00 > 0 ? w00 : 0) + (d10 > 0 ? w10 : 0) + (d01 > 0 ? w01 : 0) + (d11 > 0 ? w11 : 0)
  let dMin = Infinity
  if (d00 > 0 && d00 < dMin) dMin = d00
  if (d10 > 0 && d10 < dMin) dMin = d10
  if (d01 > 0 && d01 < dMin) dMin = d01
  if (d11 > 0 && d11 < dMin) dMin = d11
  if (!Number.isFinite(dMin)) return { depth: 0, occ: 0, ex: fx, ey: fy }
  const k00 = d00 > 0 && d00 - dMin < range ? w00 : 0
  const k10 = d10 > 0 && d10 - dMin < range ? w10 : 0
  const k01 = d01 > 0 && d01 - dMin < range ? w01 : 0
  const k11 = d11 > 0 && d11 - dMin < range ? w11 : 0
  const wSum = k00 + k10 + k01 + k11
  if (wSum <= 1e-5) return { depth: 0, occ: 0, ex: fx, ey: fy }
  return {
    depth: (d00 * k00 + d10 * k10 + d01 * k01 + d11 * k11) / wSum,
    occ: allOcc,
    ex: (k10 + k11) / wSum,
    ey: (k01 + k11) / wSum
  }
}

/** Construction options: settings plus object inputs. */
export interface FluidSurfaceConfig extends FluidSurfaceInput {
  /** Sun and sky light (default: a new one; call `fluid.lighting.fromScene(scene)`). */
  lighting?: ParticleLighting
  /** Environment for reflections, e.g. `scene.environment` (PMREM, equirectangular or cube; default: the `sky` gradient). */
  envMap?: Texture | null
  /** Shadow-casting directional sun light (optional: auto-discovered from the parent scene during `render`). */
  sun?: DirectionalLight | null
}

/**
 * Screen-space fluid rendering of particles (van der Laan et al. 2009): the particles are drawn as sphere
 * impostors into a linear depth buffer and as additive thickness splats, the depth is smoothed by a separable
 * bilateral filter, and a full-screen pass in your scene rebuilds normals from it and shades a water surface:
 * Fresnel reflection of the sky, a GGX sun highlight, refraction of what is behind (the scene's own colour
 * buffer), Beer–Lambert absorption and turbid in-scattering by thickness, and whitewater where the water is fast.
 * Thin sheets and lone drops fade out by thickness, so edges are soft. Needs the WebGPU backend.
 *
 * @example
 * ```ts
 * const fluid = new FluidSurface(mpm, WATER_PRESETS.clear.surface)
 * scene.add(fluid.object)
 * mpm.object.visible = false
 * // each frame, before rendering the scene:
 * fluid.lighting.fromScene(scene)
 * fluid.render(renderer, camera)
 * ```
 */
export class FluidSurface {
  /** Resolved settings. */
  options: FluidSurfaceOptions
  /** Add this to your scene: the full-screen composite (drawn after the opaque scene, it reads its colour and depth). */
  readonly object: Mesh
  /** Sun and sky light. */
  readonly lighting: ParticleLighting
  /** Shader uniforms. */
  readonly uniforms = {
    /** Sphere radius, metres. */ radius: uniform(0.1),
    /** Radius multiplier of tagged particles. */ tagRadius: uniform(1),
    /** Thickness scale: particle volume over sphere volume (overlapping spheres would overcount). */ volume:
      uniform(1),
    /** Camera right, world. */ right: uniform(new Vector3(1, 0, 0)),
    /** Camera up, world. */ up: uniform(new Vector3(0, 1, 0)),
    /** Projection [0][0] and [1][1]. */ projection: uniform(new Vector2(1, 1)),
    /** One texel of the offscreen passes. */ texel: uniform(new Vector2(1, 1)),
    /** Blur direction (texels). */ direction: uniform(new Vector2(1, 0)),
    /** Smoothing radius, metres. */ smoothing: uniform(0.1),
    /** Absorption per metre. */ absorption: uniform(new Vector3()),
    /** Turbidity per metre. */ turbidity: uniform(0),
    /** Scatter colour (linear). */ scatterColor: uniform(new Color()),
    /** Foam colour (linear). */ foamColor: uniform(new Color()),
    /** Foam speeds. */ foamSpeed: uniform(new Vector2(2, 4)),
    /** Foam amount. */ foam: uniform(1),
    /** Fresnel F0. */ f0: uniform(0.02),
    /** Refraction. */ refraction: uniform(0.05),
    /** Roughness. */ roughness: uniform(0.06),
    /** Edge thickness. */ edge: uniform(0.004),
    /** Foam opacity per metre. */ foamDensity: uniform(45),
    /** Streak contrast. */ streaks: uniform(0.65),
    /** Spray node-mass thresholds. */ spray: uniform(new Vector2(0.07, 0.2)),
    /** Mist opacity. */ mist: uniform(0.1),
    /** Mist width, metres. */ mistSize: uniform(0.06),
    /** Shutter, seconds. */ shutter: uniform(1 / 60),
    /** 1/Δx of the source. */ invDx: uniform(1),
    /** Seconds (streak animation). */ time: uniform(0),
    /** Sky zenith (linear). */ zenith: uniform(new Color()),
    /** Sky horizon (linear). */ horizon: uniform(new Color()),
    /** Ground (linear). */ ground: uniform(new Color())
  }

  private readonly source: FluidSource
  private readonly depthMesh: Mesh
  private readonly thickMesh: Mesh
  private readonly mistMesh: Mesh
  private readonly depthScene = new Scene()
  private readonly thickScene = new Scene()
  private readonly mistScene = new Scene()
  private readonly depthRT: RenderTarget
  private readonly tempRT: RenderTarget
  private readonly smoothRT: RenderTarget
  private readonly thickRT: RenderTarget
  private readonly mistRT: RenderTarget
  private readonly blurInput: any
  private readonly blur: QuadMesh
  private env: Texture | null
  private explicitSun: DirectionalLight | null
  private sun: DirectionalLight | null = null
  private shadowDepth: DepthTexture | null = null
  private readonly shadowBias = uniform(0)
  private readonly shadowNormalBias = uniform(0)
  private readonly shadowIntensity = uniform(1)
  private readonly rain = uniform(0)
  private readonly size = new Vector2()
  private readonly clear = new Color()

  /** A surface for `source`'s particles. */
  constructor(source: FluidSource, { lighting, envMap = null, sun = null, ...input }: FluidSurfaceConfig = {}) {
    this.source = source
    this.options = resolveFluidSurfaceOptions(input)
    this.lighting = lighting ?? new ParticleLighting()
    const target = (type: typeof FloatType | typeof HalfFloatType, format?: typeof RedFormat, depth = false) => {
      const rt = new RenderTarget(1, 1, {
        type,
        format,
        depthBuffer: depth,
        magFilter: type === FloatType ? NearestFilter : LinearFilter,
        minFilter: type === FloatType ? NearestFilter : LinearFilter,
        generateMipmaps: false
      })
      return rt
    }
    this.depthRT = target(FloatType, RedFormat, true)
    this.tempRT = target(FloatType, RedFormat)
    this.smoothRT = target(FloatType, RedFormat)
    this.thickRT = target(HalfFloatType)
    this.mistRT = target(HalfFloatType)

    const g = new InstancedBufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3))
    g.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1))
    g.instanceCount = source.capacity
    g.boundingSphere = new Sphere(new Vector3(), 1e9)
    this.depthMesh = this.particleMesh(g, false)
    this.thickMesh = this.particleMesh(g, true)
    this.mistMesh = this.mistParticles(g)
    this.depthScene.add(this.depthMesh)
    this.thickScene.add(this.thickMesh)
    this.mistScene.add(this.mistMesh)

    this.blurInput = texture(this.depthRT.texture)
    this.blur = new QuadMesh(this.blurMaterial())
    this.env = envMap
    this.explicitSun = sun
    this.sun = sun
    this.object = new Mesh(new PlaneGeometry(2, 2), this.compositeMaterial())
    this.object.frustumCulled = false
    this.object.renderOrder = 1000
    this.object.name = 'Fluid surface'
    this.applyOptions()
  }

  /** Merges `input` into the settings. */
  set(input: FluidSurfaceInput): this {
    this.options = resolveFluidSurfaceOptions(merge(structuredClone(this.options), input))
    return this.applyOptions()
  }

  /** Replaces the reflected environment (`null`: the `sky` gradient). Rebuilds the composite material. */
  setEnvironment(envMap: Texture | null): this {
    if (envMap === this.env) return this
    this.env = envMap
    ;(this.object.material as MeshBasicNodeMaterial).dispose()
    this.object.material = this.compositeMaterial()
    return this
  }

  /** Draws the offscreen passes for `camera` (call each frame before rendering the scene that holds `object`). */
  render(renderer: Renderer, camera: Camera): this {
    this.syncRain()
    const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend
    if (!backend?.isWebGPUBackend) {
      this.object.visible = false
      return this
    }
    this.syncShadow(renderer)
    const o = this.options,
      u = this.uniforms
    renderer.getDrawingBufferSize(this.size)
    const w = Math.max(1, Math.round(this.size.x * o.resolution)),
      h = Math.max(1, Math.round(this.size.y * o.resolution))
    for (const rt of [this.depthRT, this.tempRT, this.smoothRT, this.thickRT, this.mistRT])
      if (rt.width !== w || rt.height !== h) rt.setSize(w, h)
    u.texel.value.set(1 / w, 1 / h)
    const p = (camera as PerspectiveCamera).projectionMatrix.elements
    u.projection.value.set(p[0], p[5])
    camera.updateMatrixWorld()
    const m = camera.matrixWorld.elements
    u.right.value.set(m[0], m[1], m[2]).normalize()
    u.up.value.set(m[4], m[5], m[6]).normalize()
    u.time.value = (performance.now() / 1000) % 1000
    for (const mesh of [this.depthMesh, this.thickMesh, this.mistMesh]) {
      mesh.matrix.fromArray(this.source.object.matrixWorld.elements)
      mesh.matrixWorld.copy(mesh.matrix)
    }

    const prevTarget = renderer.getRenderTarget(),
      prevAlpha = renderer.getClearAlpha(),
      prevAuto = renderer.autoClear
    renderer.getClearColor(this.clear)
    renderer.autoClear = false
    renderer.setClearColor(0x000000, 0)
    renderer.setRenderTarget(this.depthRT)
    renderer.clear()
    renderer.render(this.depthScene, camera)
    renderer.setRenderTarget(this.thickRT)
    renderer.clear()
    renderer.render(this.thickScene, camera)
    renderer.setRenderTarget(this.mistRT)
    renderer.clear()
    renderer.render(this.mistScene, camera)
    let src = this.depthRT
    for (let i = 0; i < o.iterations; i++) {
      for (const [dir, dst] of [
        [[1, 0], this.tempRT],
        [[0, 1], this.smoothRT]
      ] as const) {
        this.blurInput.value = src.texture
        u.direction.value.set(dir[0], dir[1])
        renderer.setRenderTarget(dst)
        this.blur.render(renderer)
        src = dst
      }
    }
    if (o.iterations === 0) {
      this.blurInput.value = this.depthRT.texture
      u.direction.value.set(0, 0)
      renderer.setRenderTarget(this.smoothRT)
      this.blur.render(renderer)
    }
    renderer.setRenderTarget(prevTarget)
    renderer.setClearColor(this.clear, prevAlpha)
    renderer.autoClear = prevAuto
    return this
  }

  /** Frees the GPU resources. */
  dispose(): void {
    for (const rt of [this.depthRT, this.tempRT, this.smoothRT, this.thickRT, this.mistRT]) rt.dispose()
    for (const mesh of [this.depthMesh, this.thickMesh, this.mistMesh, this.object])
      (mesh.material as MeshBasicNodeMaterial).dispose()
    this.depthMesh.geometry.dispose()
    this.object.geometry.dispose()
    ;(this.blur.material as MeshBasicNodeMaterial).dispose()
    this.object.removeFromParent()
  }

  private applyOptions(): this {
    const o = this.options,
      u = this.uniforms
    const spacing = this.source.options.cellSize / 2
    u.radius.value = o.radius * spacing
    u.tagRadius.value = o.tagRadius
    u.volume.value = spacing ** 3 / ((4 / 3) * Math.PI * (o.radius * spacing) ** 3)
    u.smoothing.value = o.smoothing * o.radius * spacing
    u.absorption.value.fromArray(o.absorption)
    u.turbidity.value = o.turbidity
    u.scatterColor.value.set(o.scatterColor)
    u.foamColor.value.set(o.foamColor)
    u.foamSpeed.value.fromArray(o.foamSpeed)
    u.foam.value = o.foam
    u.foamDensity.value = o.foamDensity
    u.streaks.value = o.streaks
    u.spray.value.fromArray(o.spray)
    u.mist.value = o.mist
    u.mistSize.value = o.mistSize * spacing
    u.shutter.value = o.shutter
    u.invDx.value = 1 / this.source.options.cellSize
    u.f0.value = ((o.ior - 1) / (o.ior + 1)) ** 2
    u.refraction.value = o.refraction
    u.roughness.value = o.roughness
    u.edge.value = o.edge
    u.zenith.value.set(o.sky[0])
    u.horizon.value.set(o.sky[1])
    u.ground.value.set(o.sky[2])
    return this
  }

  // How much of particle `i` (local position P) is spray: tagged drops never; else by the grid mass at its nearest node.
  private sprayOf(P: any): any {
    const b = this.source.buffers,
      res = this.source.resolution,
      u = this.uniforms
    if (!b.grid || !res) return float(0)
    const [nx, ny, nz] = res
    // Trilinear between the 8 surrounding nodes (the nearest node alone would size particles in cell-sized blocks).
    const x: any = clamp(P.mul(u.invDx), vec3(0), vec3(nx - 1.001, ny - 1.001, nz - 1.001)).toVar()
    const i0: any = (ivec3 as any)(floor(x)).toVar()
    const f: any = x.sub(floor(x)).toVar()
    const at = (di: number, dj: number, dk: number) =>
      b.grid.element(
        i0.z
          .add(dk)
          .mul(nx * ny)
          .add(i0.y.add(dj).mul(nx))
          .add(i0.x.add(di))
      ).w
    const lerp = (a: any, c: any, t: any) => a.add(c.sub(a).mul(t))
    const mass = lerp(
      lerp(lerp(at(0, 0, 0), at(1, 0, 0), f.x), lerp(at(0, 1, 0), at(1, 1, 0), f.x), f.y),
      lerp(lerp(at(0, 0, 1), at(1, 0, 1), f.x), lerp(at(0, 1, 1), at(1, 1, 1), f.x), f.y),
      f.z
    )
    const tagged = b.state ? b.state.element(instanceIndex).z.notEqual(0) : null
    const s = smoothstep(u.spray.y, u.spray.x, mass)
    return tagged ? select(tagged, float(0), s) : s
  }

  // Camera-facing quads around each live particle: sphere impostor depth (front surface), or an additive chord-length
  // thickness splat (water volume per pixel, metres) with its whitewater share in G, tagged-drop share in B and falling
  // share in A. Spray shrinks out of both (it is drawn as mist).
  private particleMesh(g: InstancedBufferGeometry, thickness: boolean): Mesh {
    const u = this.uniforms,
      b = this.source.buffers
    const m = new MeshBasicNodeMaterial({ depthTest: !thickness, depthWrite: !thickness })
    m.fog = false
    m.toneMapped = false
    if (thickness)
      Object.assign(m, {
        transparent: true,
        blending: CustomBlending,
        blendEquation: AddEquation,
        blendSrc: OneFactor,
        blendDst: OneFactor,
        blendSrcAlpha: OneFactor,
        blendDstAlpha: OneFactor
      })
    const P = b.position.element(instanceIndex),
      V = b.velocity.element(instanceIndex)
    const keep = select(V.w.greaterThan(0), float(1), float(0))
    const scale = b.state ? select(b.state.element(instanceIndex).z.notEqual(0), u.tagRadius, float(1)) : float(1)
    // Sparse water: fast, it is spray (drawn as mist, so it shrinks out of the surface); slow, it is a film on the ground
    // (wider, flatter discs that merge into one sheet instead of beading).
    const sparse = this.sprayOf(P.xyz),
      fast = smoothstep(2.5, 4, length(V.xyz))
    const film: any = varying(sparse.mul(fast.oneMinus()))
    const radius: any = varying(
      u.radius
        .mul(scale)
        .mul(float(1).sub(sparse.mul(fast)))
        .mul(film.mul(0.4).add(1))
    )
    const corner = positionGeometry.xy
    m.positionNode = P.xyz.add(u.right.mul(corner.x).add(u.up.mul(corner.y)).mul(radius.mul(keep)))
    const q = varying(corner)
    const speed = length(V.xyz)
    const fallingNow = smoothstep(0.4, 0.85, V.y.negate().div(max(speed, 1e-4))).mul(smoothstep(1.8, 2.8, speed))
    // Fast water is aerated, and so is water falling free (a fall entrains air from its lip on).
    const foamy = varying(max(smoothstep(u.foamSpeed.x, u.foamSpeed.y, speed), fallingNow.mul(0.85)))
    const falling = varying(fallingNow)
    const r2 = dot(q, q)
    const nz: any = sqrt(max(float(1).sub(r2), 0)).mul(float(1).sub(film.mul(0.6)))
    if (thickness) {
      // Chord through the sphere, scaled so the splat holds the particle's own water volume.
      const chord = nz.mul(radius.mul(2)).mul(u.volume).div(scale.mul(scale).mul(scale))
      m.colorNode = vec4(
        chord,
        chord.mul(foamy),
        chord.mul(select(scale.notEqual(1), float(1), float(0))),
        chord.mul(falling)
      )
    } else {
      m.colorNode = Fn(() => {
        If(r2.greaterThan(1), () => {
          Discard()
        })
        return vec4(positionView.z.add(nz.mul(radius)).negate(), 0, 0, 1)
      })()
      m.depthNode = Fn((builder: any) => {
        const vz = positionView.z.add(nz.mul(radius))
        if (builder.camera?.isOrthographicCamera) {
          return builder.renderer?.reversedDepthBuffer
            ? viewZToReversedOrthographicDepth(vz, cameraNear, cameraFar)
            : viewZToOrthographicDepth(vz, cameraNear, cameraFar)
        }
        const safeVz = min(vz, cameraNear.negate())
        if (builder.renderer?.logarithmicDepthBuffer) return viewZToLogarithmicDepth(safeVz, cameraNear, cameraFar)
        return builder.renderer?.reversedDepthBuffer
          ? viewZToReversedPerspectiveDepth(safeVz, cameraNear, cameraFar)
          : viewZToPerspectiveDepth(safeVz, cameraNear, cameraFar)
      })()
    }
    const mesh = new Mesh(g, m)
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    return mesh
  }

  // Spray as mist: soft Gaussian splats stretched along the velocity by the shutter (motion blur), accumulated additively
  // (R: opacity, G: opacity × view depth for the occlusion test; B: film, slow sparse water). Bulk water collapses to nothing.
  private mistParticles(g: InstancedBufferGeometry): Mesh {
    const u = this.uniforms,
      b = this.source.buffers
    const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true })
    Object.assign(m, {
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneFactor
    })
    m.fog = false
    m.toneMapped = false
    const P = b.position.element(instanceIndex),
      V = b.velocity.element(instanceIndex)
    const speed = length(V.xyz)
    const sparse = this.sprayOf(P.xyz).mul(select(V.w.greaterThan(0), float(1), float(0)))
    const fast = smoothstep(2.5, 4, speed)
    const amount = sparse.mul(fast),
      film = sparse.mul(fast.oneMinus())
    const keep = select(sparse.greaterThan(0.01), float(1), float(0))
    const toCam = normalize(cameraPosition.sub(modelWorldMatrix.mul(vec4(P.xyz, 1)).xyz))
    const axis = select(speed.greaterThan(0.05), V.xyz.div(max(speed, 0.05)), u.up)
    const side = normalize(cross(axis, toCam))
    const corner = positionGeometry.xy
    const half = u.mistSize.add(speed.mul(u.shutter))
    m.positionNode = P.xyz.add(
      side
        .mul(corner.x.mul(u.mistSize))
        .add(axis.mul(corner.y.mul(half)))
        .mul(keep)
    )
    const q = varying(corner),
      a = varying(amount),
      fl = varying(film)
    const r2 = dot(q, q)
    const profile: any = exp(r2.mul(-5)).mul(smoothstep(1, 0.45, r2))
    const alpha = profile.mul(a).mul(u.mist)
    // B: where slow sparse water lies as a film (the composite draws it as a faint wet sheen, not as a surface of beads).
    m.colorNode = vec4(alpha, alpha.mul(positionView.z.negate()), profile.mul(fl), 1)
    const mesh = new Mesh(g, m)
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    return mesh
  }

  private syncRain(): void {
    const rate = getFluidRainMap().get(this.source) ?? 0
    this.rain.value = Math.min(1, Math.max(0, rate) / 15)
  }

  // Tracks the scene's shadow-casting directional light and rebuilds the composite pass when its depth map appears/changes.
  private syncShadow(renderer: Renderer): void {
    const r = renderer as unknown as { shadowMap?: { enabled?: boolean } }
    let sun = this.explicitSun ?? this.sun
    if (sun && !this.explicitSun && !sun.parent) sun = null
    if (!sun && this.object.parent) {
      let root: Object3D = this.object
      while (root.parent) root = root.parent
      root.traverse((o) => {
        const d = o as DirectionalLight
        if (d.isDirectionalLight && (!sun || (d.castShadow && !sun.castShadow))) sun = d
      })
    }
    if (sun) {
      this.shadowBias.value = sun.shadow.bias
      this.shadowNormalBias.value = sun.shadow.normalBias
      this.shadowIntensity.value = sun.shadow.intensity
    }
    const nextShadow =
      r.shadowMap?.enabled && sun?.castShadow && sun.shadow?.map?.depthTexture
        ? (sun.shadow.map.depthTexture as DepthTexture)
        : null
    if (sun !== this.sun || nextShadow !== this.shadowDepth) {
      this.sun = sun
      this.shadowDepth = nextShadow
      ;(this.object.material as MeshBasicNodeMaterial).dispose()
      this.object.material = this.compositeMaterial()
    }
  }

  // Separable bilateral blur of the linear depth: Gaussian in screen space with a radius of `smoothing` metres at that
  // depth, weighted down across depth jumps (so drops in front of a pool keep their silhouettes). Empty pixels stay empty.
  private blurMaterial(): MeshBasicNodeMaterial {
    const u = this.uniforms
    const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false })
    m.toneMapped = false
    m.colorNode = Fn(() => {
      const c = screenUV
      const d0 = this.blurInput.sample(c).x.toVar()
      const out = d0.toVar()
      If(u.direction.x.add(u.direction.y).greaterThan(0).and(d0.greaterThan(0)), () => {
        // Filter radius in texels: smoothing (m) projected at depth d0, capped.
        const px = min(u.smoothing.mul(u.projection.x).div(d0).mul(0.5).div(u.texel.x), 14)
        const sigma = max(px.mul(0.45), 0.5)
        const range = u.radius.mul(FLUID_BILATERAL_RANGE_RADII)
        const sum = float(0).toVar(),
          wsum = float(0).toVar()
        // Filter the residual from the local depth slope, not the depth itself: a slanted surface (a pool seen at a grazing
        // angle) keeps its plane instead of being cut into terraces by the range weights. Require both neighbours on the
        // surface so thin-sheet edges do not curl into beads.
        const step = u.direction.mul(u.texel)
        const b = clamp(px.mul(0.5).floor(), 2, 7)
        const k = max(b.mul(0.5).floor(), 2)
        const dp = this.blurInput.sample(c.add(step.mul(b))).x,
          dm = this.blurInput.sample(c.sub(step.mul(b))).x
        // A neighbour off the plane (a drop in front of the pool) is another surface: excluded. Any 3 equally spaced
        // samples (a, mid, q) on one plane are linear in 1/depth, so |mid/a + mid/q - 2|·mid ≈ 0 (particles #47).
        // Within b texels of a silhouette, step down to ±k then one-sided +k/+2k and -k/-2k so the grazing plane keeps
        // its macro slope right up to the far edge instead of collapsing toward the camera (particles #50), with ±1 and
        // ±1/±2 fallbacks for strips thinner than 2k texels (particles #49). Mirrored by `fluidBlurSlope`.
        const planar3 = (a: any, mid: any, q: any, lim: any) => {
          const on = a.greaterThan(0).and(mid.greaterThan(0)).and(q.greaterThan(0))
          const sMid = select(on, mid, float(1))
          const sA = select(on, a, float(1))
          const sQ = select(on, q, float(1))
          const bend = abs(sMid.div(sA).add(sMid.div(sQ)).sub(2)).mul(sMid)
          return on.and(bend.lessThan(lim))
        }
        const limSym = range.mul(1.5)
        const limEdge = range.mul(0.75)
        const dpk = this.blurInput.sample(c.add(step.mul(k))).x,
          dmk = this.blurInput.sample(c.sub(step.mul(k))).x
        const dp2k = this.blurInput.sample(c.add(step.mul(k.mul(2)))).x,
          dm2k = this.blurInput.sample(c.sub(step.mul(k.mul(2)))).x
        const dp1 = this.blurInput.sample(c.add(step)).x,
          dm1 = this.blurInput.sample(c.sub(step)).x
        const slope = select(
          planar3(dm, d0, dp, limSym),
          dp.sub(dm).div(b.mul(2)),
          select(
            planar3(dmk, d0, dpk, limSym),
            dpk.sub(dmk).div(k.mul(2)),
            select(
              planar3(d0, dpk, dp2k, limEdge),
              dp2k.sub(dpk).div(k),
              select(
                planar3(dm2k, dmk, d0, limEdge),
                dmk.sub(dm2k).div(k),
                select(planar3(dm1, d0, dp1, limSym), dp1.sub(dm1).div(2), float(0))
              )
            )
          )
        ).toVar()
        // Every texel out to the cap (skipping texels, or fractional offsets on this nearest-sampled float buffer, aliases
        // into stripes across the blur direction).
        Loop({ start: -14, end: 15, type: 'int', condition: '<' }, ({ i }: { i: any }) => {
          const t = float(i)
          const d = this.blurInput.sample(c.add(step.mul(t))).x
          const r = d.sub(slope.mul(t))
          const dz = r.sub(d0).div(range)
          const w = exp(t.mul(t).div(sigma.mul(sigma).mul(-2)))
            .mul(exp(dz.mul(dz).negate()))
            .mul(select(d.greaterThan(0), float(1), float(0)))
          sum.addAssign(r.mul(w))
          wsum.addAssign(w)
        })
        out.assign(sum.div(max(wsum, 1e-6)))
      })
      return vec4(out, 0, 0, 1)
    })()
    return m
  }

  // The water surface over the scene: normals from the smoothed depth, Fresnel sky reflection and sun highlight,
  // depth-validated refraction of the scene behind with shallow caustics, Beer–Lambert absorption and scattering,
  // shadowed whitewater by speed, soft thin edges, and depth-occluded spray mist.
  private compositeMaterial(): MeshBasicNodeMaterial {
    const u: any = this.uniforms,
      L: any = this.lighting.uniforms
    const m = new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false })
    m.fog = false
    m.vertexNode = vec4(positionGeometry.xy, 0, 1)
    const depthTex = texture(this.smoothRT.texture),
      thickTex = texture(this.thickRT.texture),
      rawTex = texture(this.depthRT.texture)
    const view = (c: any, d: any): any =>
      (vec3 as any)(
        c.x.mul(2).sub(1).mul(d).div(u.projection.x),
        float(1).sub(c.y.mul(2)).mul(d).div(u.projection.y),
        d.negate()
      )
    const sceneZAt = (uvCoord: any) =>
      Fn((builder: any) => {
        const d = sceneDepthAt(uvCoord)
        if (builder.camera?.isOrthographicCamera) return orthographicDepthToViewZ(d, cameraNear, cameraFar).negate()
        return builder.renderer?.logarithmicDepthBuffer
          ? logarithmicDepthToViewZ(d, cameraNear, cameraFar).negate()
          : perspectiveDepthToViewZ(d, cameraNear, cameraFar).negate()
      })()
    const sky = (dir: any): any => {
      if (this.env) return pmremTexture(this.env, dir, u.roughness).rgb
      const grad: any = select(
        dir.y.greaterThan(0),
        mix(u.horizon, u.zenith, pow(clamp(dir.y, 0, 1), 0.5)),
        mix(u.horizon, u.ground, clamp(dir.y.negate().mul(4), 0, 1))
      )
      return grad.mul(dot(L.ambient, vec3(1 / 3)).mul(1.5))
    }
    const mixv = mix as any
    const mistTex = texture(this.mistRT.texture)
    const boundSun = this.sun
    const boundShadowDepth = this.shadowDepth
    const color = Fn(() => {
      const c = screenUV
      const sceneZ = sceneZAt(c).toVar()
      const T = thickTex.sample(c).toVar()
      const drop = clamp(T.z.div(max(T.x, 1e-6)), 0, 1).toVar()
      const depthAt = (cc: any): any => mix(depthTex.sample(cc).x, rawTex.sample(cc).x, drop)
      const range = u.radius.mul(FLUID_BILATERAL_RANGE_RADII)
      // Depth-aware 2×2 bilinear sample of the nearest-filtered depth buffer (mirrored by `fluidBilinearDepth`):
      // eliminates depth-texel stair-steps at resolution < 1 while keeping drop-over-pool silhouettes un-smeared,
      // and at resolution = 1 reduces cleanly to the single texel at `c` (particles #50).
      const bilinDepth = (uv: any) => {
        const pos: any = uv.div(u.texel).sub(0.5)
        const f: any = fract(pos)
        const base: any = floor(pos).add(0.5).mul(u.texel)
        const d00 = depthAt(base)
        const d10 = depthAt(base.add(vec2(u.texel.x, 0)))
        const d01 = depthAt(base.add(vec2(0, u.texel.y)))
        const d11 = depthAt(base.add(u.texel))
        const w00: any = f.x.oneMinus().mul(f.y.oneMinus())
        const w10: any = f.x.mul(f.y.oneMinus())
        const w01: any = f.x.oneMinus().mul(f.y)
        const w11: any = f.x.mul(f.y)
        const allOcc: any = select(d00.greaterThan(0), w00, float(0))
          .add(select(d10.greaterThan(0), w10, float(0)))
          .add(select(d01.greaterThan(0), w01, float(0)))
          .add(select(d11.greaterThan(0), w11, float(0)))
        const big = float(1e9)
        const dMin: any = min(
          min(select(d00.greaterThan(0), d00, big), select(d10.greaterThan(0), d10, big)),
          min(select(d01.greaterThan(0), d01, big), select(d11.greaterThan(0), d11, big))
        )
        const ok = (dk: any) => dk.greaterThan(0).and(dk.sub(dMin).lessThan(range))
        const k00: any = select(ok(d00), w00, float(0))
        const k10: any = select(ok(d10), w10, float(0))
        const k01: any = select(ok(d01), w01, float(0))
        const k11: any = select(ok(d11), w11, float(0))
        const wSum: any = k00.add(k10).add(k01).add(k11)
        const safeW: any = max(wSum, 1e-5)
        const depth: any = select(
          wSum.greaterThan(1e-5),
          d00.mul(k00).add(d10.mul(k10)).add(d01.mul(k01)).add(d11.mul(k11)).div(safeW),
          float(0)
        )
        const uvEff: any = base.add(vec2(k10.add(k11).div(safeW), k01.add(k11).div(safeW)).mul(u.texel))
        return { depth, occ: allOcc, uvEff }
      }
      const centerSample = bilinDepth(c)
      const d = centerSample.depth.toVar()
      const edgeOcc = centerSample.occ.toVar()
      const cEff = centerSample.uvEff.toVar()
      const hasWater = d.greaterThan(0).and(edgeOcc.greaterThan(0.002))
      const P: any = view(select(hasWater, cEff, c), select(hasWater, d, sceneZ)).toVar()
      const Pw: any = cameraWorldMatrix.mul(vec4(P, 1)).xyz.toVar()
      const rippleAA = smoothstep(0.008, 0.002, fwidth(float(Pw.x)))
      // Sample the scene sun shadow map in uniform control flow before entering per-pixel branches.
      const sunVis = float(1).toVar()
      if (boundSun && boundShadowDepth) {
        const pcfFilter = PCFShadowFilter as unknown as (inputs: Record<string, unknown>) => any
        const basicFilter = BasicShadowFilter as unknown as (inputs: Record<string, unknown>) => any
        sunVis.assign(
          Fn((builder: any) => {
            if (
              builder.renderer.shadowMap?.enabled === false ||
              !boundSun.castShadow ||
              !boundShadowDepth.compareFunction
            )
              return float(1)
            const sp = lightShadowMatrix(boundSun).mul(vec4(Pw.add(L.sunDirection.mul(this.shadowNormalBias)), 1))
            const invW = float(1).div(select(abs(sp.w).greaterThan(1e-5), sp.w, float(1)))
            const coord = sp.xyz.mul(invW)
            const sc = vec3(
              coord.x,
              coord.y.oneMinus(),
              builder.renderer.reversedDepthBuffer ? coord.z.sub(this.shadowBias) : coord.z.add(this.shadowBias)
            ).toVar()
            const inBox = sc.x
              .greaterThanEqual(0)
              .and(sc.x.lessThanEqual(1))
              .and(sc.y.greaterThanEqual(0))
              .and(sc.y.lessThanEqual(1))
              .and(sc.z.lessThanEqual(1))
            const clamped = vec3(clamp(sc.xy, 0, 1), clamp(sc.z, 0, 1))
            const filtered = (
              builder.renderer.shadowMap.type === PCFShadowMap
                ? pcfFilter({
                    depthTexture: boundShadowDepth,
                    shadowCoord: clamped,
                    shadow: boundSun.shadow,
                    depthLayer: 0
                  })
                : basicFilter({ depthTexture: boundShadowDepth, shadowCoord: clamped, depthLayer: 0 })
            ).toVar()
            return select(inBox, mix(float(1), filtered, this.shadowIntensity), float(1))
          })()
        )
      }

      const scatterLight: any = L.ambient
        .add(L.sunColor.mul(clamp(L.sunDirection.y, 0, 1).mul(0.5)).mul(mix(float(0.45), float(1), sunVis)))
        .toVar()
      const mistLight: any = L.ambient
        .add(L.sunColor.mul(clamp(L.sunDirection.y, 0, 1).mul(0.5)).mul(mix(float(0.35), float(1), sunVis)))
        .toVar()
      const M = mistTex.sample(c).toVar()
      const mistDepth = M.y.div(max(M.x, 1e-6))
      const mistColor = u.foamColor.mul(mistLight).mul(0.9)
      const surface = vec3(0).toVar(),
        coverage = float(0).toVar()
      If(hasWater, () => {
        // Normal: central difference when both sides lie on one plane (smooth, unbiased), else the smaller one-sided
        // difference (no smearing across silhouettes), evaluated at `cEff` so sub-texel edges keep their full span.
        const tx = u.texel.x,
          ty = u.texel.y
        const axisDiff = (dc: any): any => {
          const dcLen2 = max(dot(dc, dc), 1e-12)
          const sp = bilinDepth(cEff.add(dc))
          const sm = bilinDepth(cEff.sub(dc))
          const dp = sp.depth,
            dm = sm.depth
          // Effective step in texels along `dc`: reject neighbours whose valid footprint collapsed back toward `cEff`
          // at an edge, and normalize by the actual step so one-sided / central differences stay unbiased.
          const stepP = dot(sp.uvEff.sub(cEff), dc).div(dcLen2)
          const stepM = dot(cEff.sub(sm.uvEff), dc).div(dcLen2)
          const pOn = dp.greaterThan(0).and(stepP.greaterThanEqual(0.5))
          const mOn = dm.greaterThan(0).and(stepM.greaterThanEqual(0.5))
          const vp = view(sp.uvEff, dp),
            vm = view(sm.uvEff, dm)
          const rawP = vp.sub(P).div(max(stepP, 0.5))
          const rawM = P.sub(vm).div(max(stepM, 0.5))
          const flat = view(cEff.add(dc), d).sub(P)
          const diffP: any = select(pOn, rawP, select(mOn, rawM, flat))
          const diffM: any = select(mOn, rawM, select(pOn, rawP, flat))
          const onPlane = pOn.and(mOn).and(abs(diffP.z.sub(diffM.z)).lessThan(range.mul(0.5)))
          return select(onPlane, diffP.add(diffM).mul(0.5), select(abs(diffP.z).lessThan(abs(diffM.z)), diffP, diffM))
        }
        const ddx: any = axisDiff(vec2(tx, 0))
        const ddy: any = axisDiff(vec2(0, ty))
        const nv: any = normalize(cross(ddy, ddx)).toVar()
        If(dot(nv, P).greaterThan(0), () => {
          nv.assign(nv.negate())
        })
        const Vv: any = normalize(P.negate())
        const N = normalize(cameraWorldMatrix.mul(vec4(nv, 0)).xyz).toVar()
        const Vw = normalize(cameraWorldMatrix.mul(vec4(Vv, 0)).xyz).toVar()
        const thick = T.x
        const fall = clamp(T.w.div(max(thick, 1e-5)), 0, 1)
        const foamyShare = clamp(T.y.div(max(thick, 1e-5)), 0, 1)
        const rippleMask = smoothstep(0.35, 0.85, float(N.y))
          .mul(float(1).sub(fall))
          .mul(float(1).sub(drop))
          .mul(float(1).sub(foamyShare.mul(this.uniforms.foam).mul(0.8)))
          .mul(rippleAA)
          .mul(this.rain)
          .toVar()
        If(this.rain.greaterThan(0.001).and(rippleMask.greaterThan(0.001)), () => {
          const p = Pw.xz
          const g = vec2(0).toVar()
          for (const [cell, off, speed] of [
            [0.14, 0, 1],
            [0.19, 0.41, 1.27]
          ] as const) {
            const q = p.div(cell).add(off)
            const id = floor(q)
            for (let j = -1; j <= 1; j++) {
              for (let i = -1; i <= 1; i++) {
                const cCell = id.add(vec2(i, j))
                const h1 = fract(sin(dot(cCell, vec2(127.1, 311.7))).mul(43758.5453))
                const h2 = fract(sin(dot(cCell, vec2(269.5, 183.3))).mul(43758.5453))
                const h3 = fract(sin(dot(cCell, vec2(419.2, 371.9))).mul(43758.5453))
                const age = fract(u.time.mul(speed * 1.35).add(h3))
                const delta = q.sub(cCell.add(vec2(h1, h2).mul(0.7).add(0.15))).mul(cell)
                const r = length(delta)
                const R = age.mul(0.095)
                const x = r.sub(R)
                const env = exp(x.mul(x).mul(-2600)).mul(float(1).sub(age).pow(2))
                const slope = cos(x.mul((Math.PI * 2) / 0.02))
                  .mul(env)
                  .mul(0.075)
                g.addAssign(delta.div(max(r, 1e-4)).mul(slope))
              }
            }
          }
          g.mulAssign(rippleMask)
          N.assign(normalize(N.add(vec3(g.x.negate(), 0, g.y.negate()))))
        })
        const NdV = clamp(dot(N, Vw), 0, 1)
        const F = u.f0.add(
          float(1)
            .sub(u.f0)
            .mul(pow(float(1).sub(NdV), 5))
        )
        const R = reflect(Vw.negate(), N)
        // GGX sun highlight (capped: a sharp highlight on per-pixel normals would otherwise sparkle, masked by sun shadow).
        const Ls = L.sunDirection
        const H = normalize(Ls.add(Vw))
        const a2 = u.roughness.mul(u.roughness).mul(u.roughness).mul(u.roughness)
        const NdH = clamp(dot(N, H), 0, 1),
          NdL = clamp(dot(N, Ls), 0, 1)
        const D = a2.div(NdH.mul(NdH).mul(a2.sub(1)).add(1).pow(2).mul(Math.PI))
        const spec = L.sunColor
          .mul(
            min(
              D.mul(F)
                .mul(NdL)
                .div(max(NdV.mul(4), 0.1)),
              4
            )
          )
          .mul(sunVis)
        const reflection = sky(R).mul(F).add(spec)
        // Whitewater: aerated where fast, translucent where thin, and in falling water streaked along the fall (bands of
        // aerated and glassy water a few cm across, moving down with it; faded out by fwidth before they could alias).
        const across = dot(Pw, u.right).mul(60)
        const n = mx_noise_float(vec3(across, Pw.y.mul(2.5).add(u.time.mul(8)), 0.5))
        const streak = mix(
          float(1),
          smoothstep(-0.3, 0.35, n).mul(0.85).add(0.15),
          fall.mul(u.streaks).mul(smoothstep(1, 0.35, fwidth(across)))
        )
        const whitewater = foamyShare
          .mul(u.foam)
          .mul(streak)
          .mul(float(1).sub(exp(thick.mul(u.foamDensity).negate())))
        // Through the water: validate refracted UV against sceneZ so foreground rocks/lips never bleed halos.
        // Bent toward -N: view x is screen u, but view y runs up and screen v down (mirrored by `fluidRefractOffset`;
        // taking nv.xy as-is folded the background into a mirror at the jelly's side silhouettes, particles #48).
        const rawOffset = vec2(nv.x.negate(), nv.y).mul(u.refraction).mul(min(thick, 0.5))
        const testUv = clamp((c as any).add(rawOffset), vec2(0.001), vec2(0.999)).toVar()
        const testZ = sceneZAt(testUv).toVar()
        const refractOk = smoothstep(0, FLUID_REFRACT_DEPTH_RAMP, testZ.sub(min(d, sceneZ)))
        const refractUv = mix(c, testUv, refractOk).toVar()
        const refractZ = mix(sceneZ, testZ, refractOk).toVar()
        const behind = viewportSharedTexture(refractUv).rgb
        // Shallow pool caustics on the refracted bed: world-locked dual Worley filaments, attenuated by depth, turbidity,
        // whitewater and sun shadow.
        const bedDepth = max(refractZ.sub(d), 0)
        const bedWorld: any = cameraWorldMatrix.mul(vec4(view(refractUv, refractZ), 1)).xyz
        const causticXZ: any = bedWorld.xz.add((Ls.xz as any).div(max(Ls.y, 0.25)).mul(bedDepth).mul(0.35))
        const warp = mx_noise_float(vec3(causticXZ.mul(2.4), u.time.mul(0.25))).mul(0.35)
        const w1 = mx_worley_noise_vec2(
          causticXZ
            .mul(4.5)
            .add(vec2(u.time.mul(0.32), u.time.mul(-0.21)))
            .add(warp)
        )
        const w2 = mx_worley_noise_vec2(
          causticXZ
            .mul(6.2)
            .add(vec2(u.time.mul(-0.27), u.time.mul(0.38)))
            .sub(warp.mul(0.7))
        )
        const r1 = pow(max(clamp(float(1).sub(w1.y.sub(w1.x)), 0, 1), 1e-4), 3.5)
        const r2 = pow(max(clamp(float(1).sub(w2.y.sub(w2.x)), 0, 1), 1e-4), 3.5)
        const causticPattern = pow(max(r1.mul(0.55).add(r2.mul(0.55)), 1e-4), 2.0)
        const scatter = float(1).sub(exp(u.turbidity.mul(thick).negate()))
        const causticAA = smoothstep(0.06, 0.015, length(fwidth(bedWorld.xz)))
        const causticAtten = smoothstep(0.008, 0.06, bedDepth)
          .mul(exp(bedDepth.mul(-1.4)))
          .mul(exp(u.turbidity.mul(max(thick, bedDepth)).mul(-0.45)))
          .mul(float(1).sub(scatter))
          .mul(clamp(Ls.y, 0, 1))
          .mul(sunVis)
          .mul(float(1).sub(whitewater))
          .mul(causticAA)
        const litBehind = behind.add(
          max(behind, vec3(0.04))
            .mul(L.sunColor.mul(vec3(0.85, 0.96, 1.0)))
            .mul(causticPattern)
            .mul(causticAtten)
            .mul(0.55)
        )
        const absorbed: any = exp(u.absorption.mul(thick).negate())
        // Wet darkening only where the fluid touches the bed behind it (mirrored by `fluidSoak`): a jelly's rim over
        // ground metres away stays clear (particles #48).
        const wet = float(1).sub(smoothstep(u.radius, u.radius.mul(4), bedDepth.sub(thick)))
        const soaked = mix(float(1), float(0.6), smoothstep(0, 0.01, thick).mul(wet))
        const body = mixv(litBehind.mul(absorbed).mul(soaked), u.scatterColor.mul(scatterLight).mul(0.6), scatter)
        const foamLit = u.foamColor.mul(L.ambient.add(L.sunColor.mul(NdL.mul(0.6).add(0.25)).mul(sunVis)))
        surface.assign(mixv(body.mul(float(1).sub(F)).add(reflection), foamLit, whitewater))
        // Soft edges (thickness with a one-pixel fwidth ramp), and a soft fade behind the opaque scene: tested with the raw
        // sphere depth (smoothing sinks a film into the ground it lies on), with a particle radius of slack for spheres
        // poking into the ground they rest on.
        const fw = fwidth(thick)
        const rawC = rawTex.sample(c).x
        const hidden = select(rawC.greaterThan(0), rawC, d).sub(sceneZ)
        const film = clamp(M.z.mul(0.7), 0, 1)
        coverage.assign(
          smoothstep(u.edge.mul(0.15).sub(fw), u.edge.add(fw), thick)
            .mul(edgeOcc)
            .mul(smoothstep(u.radius.mul(2), u.radius, hidden))
            .mul(mix(float(1), float(0.3), film))
        )
      })
      const mistOcc = smoothstep(0, FLUID_MIST_DEPTH_FADE, sceneZ.sub(mistDepth)).mul(
        mix(float(1), smoothstep(0.05, -0.02, mistDepth.sub(d)), coverage)
      )
      const mistAlpha = float(1).sub(exp(M.x.negate())).mul(mistOcc).toVar()
      const alpha = coverage.mul(float(1).sub(mistAlpha)).add(mistAlpha)
      If(alpha.lessThan(0.002), () => {
        Discard()
      })
      return vec4(surface.mul(coverage).mul(float(1).sub(mistAlpha)).add(mistColor.mul(mistAlpha)).div(alpha), alpha)
    })()
    m.colorNode = color
    m.opacityNode = color.w
    return m
  }
}

/** Rules of {@link resolveFluidSurfaceOptions} (see {@link applySchema}). */
const FLUID_SURFACE_SCHEMA: Schema = {
  radius: { type: 'number', min: 0.1, max: 4 },
  tagRadius: { type: 'number', min: 0.05, max: 4 },
  resolution: { type: 'number', min: 0.25, max: 1 },
  smoothing: { type: 'number', min: 0, max: 16 },
  iterations: { type: 'integer', min: 0, max: 4 },
  absorption: { type: 'number[]', min: 0 },
  turbidity: { type: 'number', min: 0 },
  scatterColor: { type: 'color' },
  foamColor: { type: 'color' },
  foamSpeed: { type: 'number[]', min: 0 },
  foam: { type: 'number', min: 0, max: 1 },
  foamDensity: { type: 'number', min: 0 },
  streaks: { type: 'number', min: 0, max: 1 },
  spray: { type: 'number[]', min: 0 },
  mist: { type: 'number', min: 0, max: 1 },
  mistSize: { type: 'number', min: 0.1, max: 16 },
  shutter: { type: 'number', min: 0, max: 1 },
  ior: { type: 'number', min: 1, max: 3 },
  refraction: { type: 'number', min: 0 },
  roughness: { type: 'number', min: 0.01, max: 1 },
  edge: { type: 'number', min: 1e-5 },
  sky: { type: 'color[]' }
}

/** `structuredClone(DEFAULT_FLUID_SURFACE)` merged with `input`, sanitized. */
export function resolveFluidSurfaceOptions(input: unknown): FluidSurfaceOptions {
  return applySchema(merge(structuredClone(DEFAULT_FLUID_SURFACE), input), FLUID_SURFACE_SCHEMA, DEFAULT_FLUID_SURFACE)
}
