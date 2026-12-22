/**
 * Volumetric clouds: a raymarched shell of cloud around the planet, drawn as one camera-pinned
 * far-dome mesh. The shell is seeded 3D noise shaped by a height profile (flat bases, rounded tops),
 * lit by a short march towards the sun through the same density field, so bases fall into shadow,
 * tops catch the sun and the edges glow when you look towards it. Clouds are composited over the
 * already-drawn sky, so the sun disc, the horizon haze and the atmosphere all show through.
 *
 * The weather field (coverage, feature size, weather systems, wind) is shared with {@link cloudCover}
 * and {@link cloudWeather}, which you can use to align rain, shadows or gameplay with the cloudy parts of
 * the sky.
 */
import {
  BackSide,
  Data3DTexture,
  LinearFilter,
  Matrix3,
  Mesh,
  NodeMaterial,
  RGBAFormat,
  RepeatWrapping,
  SphereGeometry,
  UnsignedByteType,
  Vector3
} from 'three/webgpu'
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  dot,
  exp,
  float,
  fract,
  interleavedGradientNoise,
  length,
  logarithmicDepthToViewZ,
  max,
  min,
  mix,
  normalize,
  perspectiveDepthToViewZ,
  screenCoordinate,
  select,
  smoothstep,
  sqrt,
  texture3D,
  uniform,
  vec3,
  vec4
} from 'three/tsl'
import { FarDomeMaterial, domeDirection } from './atmosphere.ts'
import type { SkyState } from './observer.ts'
import { surfaceFrame } from './observer.ts'
import {
  CLOUD_NOISE_SIZE,
  bakeCloudNoiseVolume,
  createCloudNoiseTexture,
  ensureCloudVolumeAsync,
  getCachedCloudVolume
} from './cloud-noise.ts'
import { merge, sceneDepthTexture } from 'threejs-heightfield'
import { hash3, hexToLinear, mulberry32, seedOf, smoothstep as smooth, type DeepPartial, type Vec3 } from './util.ts'

/** One cloud genus. Plain JSON. */
export interface CloudGenus {
  /** How much of this genus to place, 0..2 (0 = none). */
  amount: number
  /** Base altitude range, metres (Earth scale; scaled with the atmosphere). */
  altitude: [number, number]
  /** Horizontal size range of a cluster, metres. */
  size: [number, number]
}

/** Cloud settings. Plain JSON. */
export interface CloudOptions {
  /** Draw clouds. */
  enabled: boolean
  /** Seed for the weather field and the cloud noise. */
  seed: number | string
  /** Fraction of the sky covered, 0..1. */
  coverage: number
  /** Optical density multiplier. */
  density: number
  /** Size of cloud clusters (the cells inside a weather system), metres. */
  featureSize: number
  /**
   * Size of weather systems, metres (0 = off): storm bands and overcast cores with clear gaps between
   * them, the structure you see from orbit. Without it the cells repeat uniformly across the planet.
   */
  systemSize: number
  /** Cumulus: puffy clusters with flat bases (sets the low deck's base altitude). */
  cumulus: CloudGenus
  /** Stratus: low flat sheets. When `amount > 0` it lowers the low deck's base (both share one slab). */
  stratus: CloudGenus
  /** Cirrus: thin, wind-stretched streaks, drawn as a separate high deck in the same march. */
  cirrus: CloudGenus
  /** Wind as [east, north] metres per second (simulation time). */
  wind: [number, number]
  /** Depth of the cloud layer above its base, metres. */
  depth: number
  /** Ray-march samples through the cloud layer (cost vs. quality). Default 32. */
  steps: number
  /** Samples towards the sun per cloud sample (self-shadowing). Default 4; 3 flattens bases. */
  lightSteps: number
  /** Cloud albedo colour (`#rrggbb`). */
  color: string
  /** Strength of the bright rim when looking towards the sun. */
  silverLining: number
  /** Multiplier on sky (ambient) light. */
  ambient: number
  /** Distance at which clouds fade about two thirds of the way into the horizon haze, metres. */
  haze: number
}

/** Fair-weather defaults. */
export const DEFAULT_CLOUDS: CloudOptions = {
  enabled: true,
  seed: 1,
  coverage: 0.35,
  density: 1,
  featureSize: 12_000,
  systemSize: 300_000,
  cumulus: { amount: 1, altitude: [1200, 2400], size: [700, 2200] },
  stratus: { amount: 0.25, altitude: [950, 1700], size: [2500, 5000] },
  cirrus: { amount: 0.6, altitude: [7000, 10_000], size: [3000, 8000] },
  wind: [6, 1.5],
  depth: 2000,
  steps: 48,
  lightSteps: 4,
  color: '#ffffff',
  silverLining: 1,
  ambient: 1,
  haze: 70_000
}

/** Input for {@link Clouds}: any subset of {@link CloudOptions}. */
export type CloudInput = DeepPartial<CloudOptions>

// ---- Seeded value noise (CPU), for the weather field and the cover query ----

function valueNoise(seed: number, x: number, y: number, z: number): number {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    iz = Math.floor(z)
  const fx = x - ix,
    fy = y - iy,
    fz = z - iz
  const u = fx * fx * (3 - 2 * fx),
    v = fy * fy * (3 - 2 * fy),
    w = fz * fz * (3 - 2 * fz)
  const h = (a: number, b: number, c: number) => hash3(a ^ seed, b, c) / 4294967296
  const l = (a: number, b: number, t: number) => a + (b - a) * t
  return l(
    l(l(h(ix, iy, iz), h(ix + 1, iy, iz), u), l(h(ix, iy + 1, iz), h(ix + 1, iy + 1, iz), u), v),
    l(l(h(ix, iy, iz + 1), h(ix + 1, iy, iz + 1), u), l(h(ix, iy + 1, iz + 1), h(ix + 1, iy + 1, iz + 1), u), v),
    w
  )
}

function fbm(seed: number, x: number, y: number, z: number): number {
  let sum = 0,
    amp = 0.5,
    f = 1
  for (let o = 0; o < 5; o++) {
    sum += amp * valueNoise(seed + o * 1013, x * f, y * f, z * f)
    f *= 2.03
    amp *= 0.5
  }
  return sum / 0.97
}

/**
 * Cloud cover 0..1 of the weather field at a point on the planet (any frame, metres), for `genus` 0
 * (cumulus/stratus) or 1 (cirrus). Pure and deterministic; the GPU field is drawn from the same
 * coverage statistic, so this is the field to query for rain or cloud shadows.
 */
export function cloudCover(
  options: Pick<CloudOptions, 'coverage' | 'featureSize'>,
  seed: number,
  p: Vec3,
  genus = 0,
  weather = 0
): number {
  const s = 1 / Math.max(1, options.featureSize * (genus ? 1.8 : 1))
  // `weather` ({@link cloudWeather}) shifts the field the same way it shifts the shader's noise (similar spread).
  const v = fbm(seed + genus * 7919, p[0] * s, p[1] * s, p[2] * s) + weather
  // The fBm is roughly normal (median 0.52, sd 0.09): threshold at the (1 − coverage) quantile, so
  // `coverage` is the fraction of the sky covered.
  const c = Math.min(0.999, Math.max(0.001, options.coverage * (genus ? 0.8 : 1)))
  const t = 0.52 + (0.09 * Math.log((1 - c) / c)) / 1.702
  return smooth(t - 0.03, t + 0.03, v)
}

// Weather systems: a domain-warped, low-frequency pass over the cloud volume. Mean and gain standardise the
// blend (measured over seeds: mean 0.513, sd 0.08) so one sd moves the cloud noise by 0.26, enough to empty
// a region or fill it.
const WEATHER_MEAN = 0.513
const WEATHER_GAIN = 3.25

/** Trilinear, repeat-wrapped sample (RGB, 0..1) of an RGBA `n`³ volume at texture coordinates, like the GPU's linear filter. */
function sampleVolume(vol: Uint8Array, x: number, y: number, z: number): Vec3 {
  const n = Math.round(Math.cbrt(vol.length / 4))
  const fx = x * n - 0.5,
    fy = y * n - 0.5,
    fz = z * n - 0.5
  const x0 = Math.floor(fx),
    y0 = Math.floor(fy),
    z0 = Math.floor(fz)
  const tx = fx - x0,
    ty = fy - y0,
    tz = fz - z0
  const wrap = (i: number) => ((i % n) + n) % n
  const out: Vec3 = [0, 0, 0]
  for (let c = 0; c < 8; c++) {
    const dx = c & 1,
      dy = (c >> 1) & 1,
      dz = c >> 2
    const w = ((dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz)) / 255
    const i = ((wrap(z0 + dz) * n + wrap(y0 + dy)) * n + wrap(x0 + dx)) * 4
    out[0] += w * vol[i]
    out[1] += w * vol[i + 1]
    out[2] += w * vol[i + 2]
  }
  return out
}

/**
 * Weather-system shift of the cloud field at body-frame point `p` (metres from the planet centre): positive
 * in storm cores, negative in the clear gaps, about 0 on average, smooth over `systemSize` (0 = off, returns 0).
 * `volume` is the seeded cloud noise (`getCachedCloudVolume`); `offset` is the seeded shift in system
 * units. Mirrors the shader's `weatherAt`; keep the two in step.
 */
export function cloudWeather(volume: Uint8Array, p: Vec3, systemSize: number, offset: Vec3 = [0, 0, 0]): number {
  if (!(systemSize > 0)) return 0
  const x = p[0] / systemSize + offset[0],
    y = p[1] / systemSize + offset[1],
    z = p[2] / systemSize + offset[2]
  const a = sampleVolume(volume, x * 0.25 + 0.13, y * 0.25 + 0.71, z * 0.25 + 0.37)
  const b = sampleVolume(
    volume,
    x * 0.5 + 0.24 * (a[0] - 0.5) + 0.41,
    y * 0.5 + 0.24 * (a[1] - 0.5) + 0.07,
    z * 0.5 + 0.24 * (a[2] - 0.5) + 0.83
  )
  const c = sampleVolume(
    volume,
    x * 0.25 + 0.2 * (b[0] - 0.5) + 0.29,
    y * 0.25 + 0.2 * (b[1] - 0.5) + 0.61,
    z * 0.25 + 0.2 * (b[2] - 0.5) + 0.17
  )
  return (0.6 * c[0] + 0.4 * a[0] - WEATHER_MEAN) * WEATHER_GAIN
}

/**
 * Height signature of a cloud deck at fractional height `h` (0 = base, 1 = top): a hard flat base and a
 * rounded cap. Mirrors the shader's `shape`; keep the two in step.
 */
export function cloudShape(h: number, capFrom = 0.42): number {
  const cap = Math.max(1 - Math.max((h - capFrom) / (1 - capFrom), 0) ** 2, 0)
  return smooth(0, 0.05, h) * Math.sqrt(cap)
}

/** Weather-field threshold for a coverage fraction 0..1, for `genus` 0 (cumulus/stratus) or 1 (cirrus). */
export function coverageThreshold(coverage: number, genus = 0): number {
  const c = Math.min(1, Math.max(0, coverage))
  return genus ? 0.78 - 0.16 * c : 0.68 - 0.34 * c
}

/**
 * Low-deck density 0..1 at fractional height `h`, weather value `n` (0..1), coverage threshold `t` and
 * edge-erosion `bump` 0..1 (the cauliflower detail). Mirrors the shader's `lowDeck`; keep in step.
 */
export function cloudDensity(n: number, t: number, h: number, bump = 0.5): number {
  const cover = smooth(t, t + 0.2, n)
  const erode = Math.max(h, 0) ** 1.45 + (bump - 0.5) * 0.2
  return Math.min(Math.max(cover - erode, 0) * 3, 1) * cloudShape(h)
}

/** Henyey–Greenstein phase at cosine `mu`; forward-peaked for g > 0. */
export function cloudPhase(mu: number, g = 0.6): number {
  return (1 - g * g) / (4 * Math.PI * Math.max(1 + g * g - 2 * g * mu, 1e-4) ** 1.5)
}

/**
 * Dual-lobe Henyey–Greenstein phase combining strong forward silver-lining scatter (`g1`) with a
 * secondary backscatter lobe (`g2`). Mirrors the TSL lighting in {@link cloudColorNode}.
 */
export function dualCloudPhase(mu: number, g1 = 0.78, g2 = -0.25, weight = 0.28): number {
  return (1 - weight) * cloudPhase(mu, g1) + weight * cloudPhase(mu, g2)
}

/**
 * Beer–Powder direct attenuation `2 · exp(-τ·σ) · (1 - exp(-2·τ·σ))` giving dark-edge sugar
 * contrast and puffy cloud-crest self-brightening.
 */
export function beerPowder(tau: number, extinction = 0.0035): number {
  const x = Math.max(0, tau * extinction)
  return 2 * Math.exp(-x) * (1 - Math.exp(-2 * x))
}

export { CLOUD_NOISE_SIZE, bakeCloudNoiseVolume, createCloudNoiseTexture, ensureCloudVolumeAsync }
export type { CloudVolumeAsyncOptions } from './cloud-noise.ts'

/** Shared snapshot published by `Clouds.update` so `DayNight.envScene` mirrors live clouds. */
export interface CloudEnvSnapshot {
  uniforms: CloudUniforms
  seed: number
  enabled: boolean
}

const cloudEnvStates = new WeakMap<SkyState, CloudEnvSnapshot>()

/** Returns the latest cloud snapshot associated with `state`, if any (used by `DayNight`). */
export function getCloudEnvState(state: SkyState): CloudEnvSnapshot | undefined {
  return cloudEnvStates.get(state)
}

/**
 * Sun transmittance through the low deck from fractional height `h`, mirroring the shader's light
 * march: `taps` samples spread over the slab left above the point, Beer–Lambert on each.
 */
export function sunTransmittance(
  h: number,
  density: (h: number) => number,
  { depth = 2800, extinction = 0.0035, sunUp = 1, taps = 4 } = {}
): number {
  const slant = Math.max(sunUp, 0.12)
  const remain = Math.max(1 - h, 0)
  const step = (depth * remain) / (taps * slant) // metres along the sun ray per tap
  let tau = 0
  for (let j = 0; j < taps; j++) tau += density(h + ((j + 0.5) * remain) / taps) * extinction * step
  return Math.exp(-tau)
}

/** Creates the uniforms shared by the cloud dome and the sky. */
export function createCloudUniforms() {
  return {
    /** Render-space planet centre. */
    planetCenter: uniform(new Vector3(0, -6.371e6, 0)),
    /** Planet radius, metres. */
    planetRadius: uniform(6.371e6),
    /** Render → body rotation, so the noise field is fixed to the planet. */
    rotation: uniform(new Matrix3()),
    /** Wind drift in noise units. */
    wind: uniform(new Vector3()),
    /** Seeded offset in noise units (different seeds = different weather). */
    offset: uniform(new Vector3()),
    /** Cloud layer base altitude, metres. */
    base: uniform(1200),
    /** Cloud layer top altitude, metres. */
    top: uniform(4000),
    /** Detail size of the noise (cloud cluster size), metres. */
    feature: uniform(18_000),
    /** Weather-system size, metres (0 = off). */
    system: uniform(0),
    /** Wind drift of the weather systems in system units (wrapped to the field's period of 4). */
    systemWind: uniform(new Vector3()),
    /** Noise threshold: lower = more cloud. */
    threshold: uniform(0.55),
    /** Cirrus deck: base altitude, metres (0 = no cirrus). */
    cirrusBottom: uniform(0),
    /** Cirrus deck: top altitude, metres. */
    cirrusTop: uniform(0),
    /** Cirrus deck: density multiplier (0 = none). */
    cirrusDensity: uniform(0),
    /** Cirrus deck: noise threshold. */
    cirrusThreshold: uniform(0.8),
    /** Detail size of the cirrus noise, metres. */
    cirrusFeature: uniform(32_000),
    /** Horizontal direction of the cirrus streaks in noise space (cos, sin of the wind's bearing). */
    cirrusOrientation: uniform(new Vector3(1, 0, 0)),
    /** Wind drift of the cirrus field in noise units. */
    cirrusWind: uniform(new Vector3()),
    /** Density multiplier. */
    density: uniform(1),
    /** Extinction per metre of density. */
    extinction: uniform(0.0035),
    /** With the sun below this (cosine of the local up), clouds are unlit: dark bases at dusk. */
    sunDirection: uniform(new Vector3(0, 1, 0)),
    /** Sun radiance on clouds. */
    sunColor: uniform(new Vector3(5, 5, 5)),
    /** Moonlight radiance on clouds. */
    moonColor: uniform(new Vector3()),
    /** Sky light radiance on clouds. */
    ambientColor: uniform(new Vector3(0.5, 0.6, 0.8)),
    /** Haze colour (horizon sky). */
    hazeColor: uniform(new Vector3(0.6, 0.7, 0.8)),
    /** Haze distance, metres (0 = none, e.g. in space). */
    haze: uniform(70_000),
    /** Cloud albedo colour. */
    color: uniform(new Vector3(1, 1, 1)),
    /** Silver-lining strength. */
    silverLining: uniform(1),
    /** Master opacity (0 hides the layer). */
    opacity: uniform(1)
  }
}

/** Cloud uniforms (`clouds.uniforms`). */
export type CloudUniforms = ReturnType<typeof createCloudUniforms>

/** Options for {@link cloudColorNode} and {@link createCloudDome}. */
export interface CloudNodeOptions {
  /** View-ray samples through the low cloud shell. Default 48. */
  steps?: number
  /** Sun-ray shadow samples per cloud sample. Default 4. */
  lightSteps?: number
  /** Apply screen-space IGN ray-start jitter to eliminate slicing. Default true. */
  jitter?: boolean
  /** Composite above-cloud views against `viewportDepthTexture()` terrain depth (main scene only). Default false. */
  sceneOcclusion?: boolean
}

/**
 * Builds the volumetric cloud colour and transmittance TSL nodes from `u` and a tileable 3D
 * Perlin–Worley `noiseTex`. Returns `{ color, transmittance }` (`color` is premultiplied by alpha;
 * `transmittance` is `1 - alpha` in `0..1` for compositing and occlusion).
 */
export function cloudColorNode(
  u: CloudUniforms,
  noiseTex: Data3DTexture,
  { steps = 48, lightSteps = 4, jitter = true, sceneOcclusion = false }: CloudNodeOptions = {}
): { color: any; transmittance: any } {
  const stepCount = Math.max(2, Math.round(steps))
  const lightCount = Math.max(1, Math.round(lightSteps))
  const out = Fn(() => {
    const d = domeDirection()
    const o = cameraPosition.sub(u.planetCenter)
    const R = u.planetRadius
    // Closest-approach form: exact from the ground and from orbit.
    const b = dot(o, d)
    const p = o.sub(d.mul(b))
    const p2 = dot(p, p)
    const rTop = R.add(u.top),
      rBase = R.add(u.base)
    const hTop2 = rTop.mul(rTop).sub(p2)
    const hBase2 = rBase.mul(rBase).sub(p2)
    const hPlanet2 = R.mul(R).sub(p2)
    const hTop = sqrt(max(hTop2, 0)),
      hBase = sqrt(max(hBase2, 0)),
      hPlanet = sqrt(max(hPlanet2, 0))
    const tTopNear = b.negate().sub(hTop),
      tTopFar = b.negate().add(hTop)
    const tBaseNear = b.negate().sub(hBase),
      tBaseFar = b.negate().add(hBase)
    const tPlanetNear = b.negate().sub(hPlanet)
    const alt = length(o).sub(R)
    const inside = alt.greaterThan(u.base).and(alt.lessThan(u.top))
    const sceneInfo = sceneOcclusion
      ? (() => {
          const sz = Fn((builder: any) => {
            const ds = sceneDepthTexture().x
            return builder.renderer?.logarithmicDepthBuffer
              ? logarithmicDepthToViewZ(ds, cameraNear, cameraFar).negate()
              : perspectiveDepthToViewZ(ds, cameraNear, cameraFar).negate()
          })().toVar()
          const dView = normalize(cameraViewMatrix.mul(vec4(d, 0)).xyz)
          const tScene = sz.div(max(dView.z.negate(), float(1e-4)))
          const hasScene = sz.lessThan(cameraFar.mul(0.92)).and(tScene.greaterThan(0))
          return { hasScene, tScene }
        })()
      : null
    const occludeWithScene = sceneInfo ? alt.greaterThan(u.top).and(sceneInfo.hasScene) : float(0).greaterThan(1)
    // March ONLY the low cumulus/stratus slab so every step lands in cloud rather than clear mid-air.
    const start = alt.lessThan(u.base).select(max(tBaseFar, 0), inside.select(float(0), max(tTopNear, 0)))
    let end: any = hBase2
      .greaterThan(0)
      .and(tBaseNear.greaterThan(start))
      .and(tBaseNear.lessThan(tTopFar))
      .select(tBaseNear, tTopFar)
    // The planet ends the march wherever it is hit, even before `start`: from under the deck a downward ray's only
    // slab crossing is on the far side of the planet, and marching it painted clouds over the ground (sky #03).
    end = hPlanet2.greaterThan(0).and(tPlanetNear.greaterThan(0)).select(min(end, tPlanetNear), end)
    if (sceneInfo) {
      end = occludeWithScene.select(min(end, sceneInfo.tScene), end)
    }
    const slabThickness = max(u.top.sub(u.base), float(200))
    const maxLen = alt.greaterThan(u.top).select(float(90_000), max(slabThickness.mul(18), float(42_000)))
    const len = min(max(end.sub(start), 0), maxLen)

    const trans = float(1).toVar()
    const col = vec3(0).toVar()
    const sunDir = u.sunDirection
    const mu = dot(d, sunDir)
    // Dual-lobe HG: tight forward silver lining (g1 = 0.78) + warm backscatter lobe (g2 = -0.25).
    const g1 = 0.78,
      g2 = -0.25,
      g1Mid = g1 * 0.45
    const hg1 = float(1 - g1 * g1).div(max(float(1 + g1 * g1).sub(mu.mul(2 * g1)), 1e-4).pow(1.5))
    const hg2 = float(1 - g2 * g2).div(max(float(1 + g2 * g2).sub(mu.mul(2 * g2)), 1e-4).pow(1.5))
    const dual0 = mix(hg1.min(18), hg2, 0.28)
    const hg1Mid = float(1 - g1Mid * g1Mid).div(max(float(1 + g1Mid * g1Mid).sub(mu.mul(2 * g1Mid)), 1e-4).pow(1.5))
    const dual1 = mix(hg1Mid, float(1), 0.35)

    // Softened base transition prevents single grazing steps from snapping into opaque flat bottom slabs.
    const shape = (hb: any) =>
      smoothstep(float(0), float(0.14), hb).mul(
        sqrt(
          max(
            float(1).sub(
              max(hb.sub(0.42), 0)
                .mul(1 / 0.58)
                .pow(2)
            ),
            0
          )
        )
      )
    // Low deck: wide smooth coverage ramp + gentle optical slope eliminates binary 3D voxel planes.
    const lowDeck = (hb: any, n: any, bump: any) => {
      const cover = smoothstep(u.threshold, u.threshold.add(0.24), n)
      const erode = hb.pow(1.45).add(bump.sub(0.5).mul(0.38))
      return min(max(cover.sub(erode), 0).mul(1.85), float(1)).mul(shape(hb))
    }
    // Keep 3D UVs wrapped into [0, 1) with explicit LOD 0 so J2000 wind never quantizes float32 sampling.
    const wrapQ = (pos: any, feat: any) => u.rotation.mul(vec3(pos)).div(feat).mod(50)
    const sampleMacro = (q: any) => texture3D(noiseTex, fract(q.mul(0.42)), float(0))
    const sampleDetail = (q: any) => texture3D(noiseTex, fract(q.mul(3.1).add(vec3(0.37, 0.19, 0.61))), float(0))
    const sampleMicro = (q: any) => texture3D(noiseTex, fract(q.mul(6.8).add(vec3(0.11, 0.53, 0.29))), float(0))
    // Cirrus: wind-aligned streaks from the same tileable volume across two sheared strata.
    const cirrusField = (pos: any, shift = vec3(0)) => {
      const q = wrapQ(pos, u.cirrusFeature)
      const c = u.cirrusOrientation.x,
        s = u.cirrusOrientation.y
      const cq = vec3(q.x.mul(c).add(q.z.mul(s)).mul(0.55), q.y.mul(1.6), q.z.mul(c).sub(q.x.mul(s)).mul(1.35))
        .add(u.offset)
        .add(u.cirrusWind)
        .add(vec3(0.17, 0.43, 0.71))
        .add(shift)
      const cs = sampleMacro(cq)
      const cd = sampleDetail(cq)
      return mix(cs.r, cs.g, 0.32).sub(cd.b.sub(0.5).mul(0.12))
    }
    const cirrusSheet = (hb: any, n: any) =>
      smoothstep(u.cirrusThreshold, u.cirrusThreshold.add(0.2), n)
        .mul(smoothstep(0, 0.4, hb))
        .mul(float(1).sub(smoothstep(0.6, 1, hb)))
        .mul(u.cirrusDensity)
    // Weather systems (3 taps; mirrors `cloudWeather`): shifts the cloud noise up in storm cores and down in
    // the clear gaps. Evaluated per ray, not per sample; it changes over tens of kilometres.
    const hasSystems = u.system.greaterThan(0)
    const weatherAt = Fn(([pos]: [any]) => {
      const x = u.rotation
        .mul(vec3(pos))
        .div(max(u.system, float(1)))
        .mod(4)
        .add(u.offset)
        .add(u.systemWind)
      const a = texture3D(noiseTex, fract(x.mul(0.25).add(vec3(0.13, 0.71, 0.37))), float(0))
      const bq = x
        .mul(0.5)
        .add(a.rgb.sub(0.5).mul(0.24))
        .add(vec3(0.41, 0.07, 0.83))
      const bw = texture3D(noiseTex, fract(bq), float(0))
      const cq = x
        .mul(0.25)
        .add(bw.rgb.sub(0.5).mul(0.2))
        .add(vec3(0.29, 0.61, 0.17))
      const c = texture3D(noiseTex, fract(cq), float(0))
      return c.r.mul(0.6).add(a.r.mul(0.4)).sub(WEATHER_MEAN).mul(WEATHER_GAIN)
    })
    // Fast macro low-deck density for the sun light march (1 hardware 3D tap).
    const lowLightDensityAt = Fn(([pos, weather]: [any, any]) => {
      const den = float(0).toVar()
      const h = length(pos).sub(R)
      const hb = h.sub(u.base).div(max(u.top.sub(u.base), float(1)))
      If(hb.greaterThan(0).and(hb.lessThan(1)), () => {
        const q = wrapQ(pos, u.feature).add(u.offset).add(u.wind)
        const macro = sampleMacro(q)
        const n = mix(macro.r, macro.g, 0.18).add(weather)
        const hbWarped = clamp(hb.add(macro.g.sub(0.5).mul(0.08)), 0, 1)
        den.assign(lowDeck(hbWarped, n, macro.g))
      })
      return den
    })
    // Multi-octave domain-warped low deck for the view march (3 hardware 3D taps); cirrus evaluates separately.
    const lowDensityAt = Fn(([pos, weather]: [any, any]) => {
      const den = float(0).toVar()
      const h = length(pos).sub(R)
      const hb = h.sub(u.base).div(max(u.top.sub(u.base), float(1)))
      If(hb.greaterThan(0).and(hb.lessThan(1)), () => {
        const q = wrapQ(pos, u.feature).add(u.offset).add(u.wind)
        const macro = sampleMacro(q)
        const warp = macro.gb.sub(0.5).mul(0.06)
        const qDet = q.add(vec3(warp.x, warp.y.mul(0.5), warp.y))
        const detail = sampleDetail(qDet)
        const micro = sampleMicro(qDet)
        const n = mix(macro.r, macro.g, 0.18).add(weather)
        const bump = detail.g.mul(0.52).add(detail.b.mul(0.24)).add(detail.a.mul(0.12)).add(micro.g.mul(0.12))
        const hbWarped = clamp(hb.add(macro.g.sub(0.5).mul(0.08)), 0, 1)
        den.assign(lowDeck(hbWarped, n, bump))
      })
      return den.mul(u.density)
    })

    // Analytic two-stratum cirrus layer evaluated and composited in depth order around the low deck.
    const cirrusAlt = mix(u.cirrusBottom, u.cirrusTop, 0.5)
    const rCMid = R.add(cirrusAlt)
    const hc2 = rCMid.mul(rCMid).sub(p2)
    const hc = sqrt(max(hc2, 0))
    const tcNear = b.negate().sub(hc),
      tcFar = b.negate().add(hc)
    const tc = alt.lessThan(cirrusAlt).select(tcFar, tcNear.greaterThan(0).select(tcNear, tcFar))
    let blockedByPlanet: any = hPlanet2.greaterThan(0).and(tPlanetNear.greaterThan(0)).and(tPlanetNear.lessThan(tc))
    if (sceneInfo) {
      blockedByPlanet = blockedByPlanet.or(occludeWithScene.and(sceneInfo.tScene.lessThan(tc)))
    }
    const cirrusBeforeLow = tc.lessThan(start)
    const cCol = vec3(0).toVar()
    const cA = float(0).toVar()
    If(
      u.cirrusDensity
        .greaterThan(0)
        .and(u.opacity.greaterThan(0))
        .and(hc2.greaterThan(0))
        .and(tc.greaterThan(0))
        .and(blockedByPlanet.not()),
      () => {
        const cPos = p.add(d.mul(tc.add(b)))
        const cSin = max(abs(dot(normalize(cPos), d)), float(0.16))
        const cWeather = float(0).toVar()
        If(hasSystems, () => {
          cWeather.assign(weatherAt(cPos))
        })
        const cn0 = cirrusField(cPos, vec3(0, 0, 0)).add(cWeather)
        const cn1 = cirrusField(cPos, vec3(0.08, 0.24, -0.06)).add(cWeather)
        const cDen = mix(cirrusSheet(float(0.35), cn0), cirrusSheet(float(0.65), cn1), 0.45).mul(u.density)
        If(cDen.greaterThan(0.001), () => {
          const cThick = min(max(u.cirrusTop.sub(u.cirrusBottom), float(1)).mul(0.035).div(cSin), float(650))
          cA.assign(float(1).sub(exp(cDen.mul(u.extinction).mul(cThick).negate())))
          const cSunUp = dot(normalize(cPos), sunDir)
          const cDaylight = smoothstep(-0.1, 0.06, cSunUp)
          const cWarm = mix(vec3(1, 0.5, 0.28), vec3(1), smoothstep(0.02, 0.35, cSunUp))
          const cScatter = dual0.mul(0.08).mul(u.silverLining).add(dual1.mul(0.28)).add(0.52)
          const cSun = u.sunColor.mul(cWarm).mul(cDaylight).mul(cScatter)
          const cAmb = u.ambientColor.mul(0.95)
          const cMoon = u.moonColor.mul(0.85)
          const cHaze = select(u.haze.greaterThan(0), float(1).sub(exp(tc.negate().div(u.haze))), float(0)).mul(0.8)
          cCol.assign(mix(u.color.mul(cSun.add(cAmb).add(cMoon)), u.hazeColor, cHaze))
        })
      }
    )

    const stepJitter = jitter ? interleavedGradientNoise(screenCoordinate.xy) : float(0.5)
    If(cirrusBeforeLow.and(cA.greaterThan(0)), () => {
      col.addAssign(trans.mul(cCol).mul(cA))
      trans.mulAssign(float(1).sub(cA))
    })
    If(len.greaterThan(0).and(hTop2.greaterThan(0)).and(u.opacity.greaterThan(0)).and(trans.greaterThan(0.02)), () => {
      // Weather at both ends of the march, blended along it.
      const w0 = float(0).toVar(),
        w1 = float(0).toVar()
      If(hasSystems, () => {
        w0.assign(weatherAt(p.add(d.mul(start.add(b)))))
        w1.assign(weatherAt(p.add(d.mul(start.add(len).add(b)))))
      })
      Loop(stepCount, ({ i }) => {
        const u0 = float(i).div(stepCount),
          u1 = float(i).add(1).div(stepCount)
        // Tighter near-camera step distribution with IGN jitter softens grazing horizon shells.
        const uSample = float(i).add(stepJitter).div(stepCount)
        const t = start.add(len.mul(uSample.pow(1.75)))
        const dt = len.mul(u1.pow(1.75).sub(u0.pow(1.75)))
        const pos = p.add(d.mul(t.add(b)))
        const weather = mix(w0, w1, uSample.pow(1.75))
        const den = lowDensityAt(pos, weather)
        If(den.greaterThan(0.001), () => {
          const h = length(pos).sub(R)
          const hb = min(max(h.sub(u.base).div(max(u.top.sub(u.base), float(1))), float(0)), float(1))
          const pNorm = normalize(pos)
          const sampleSunUp = dot(pNorm, sunDir)
          const daylight = smoothstep(-0.1, 0.06, sampleSunUp)
          const warm = mix(vec3(1, 0.5, 0.28), vec3(1), smoothstep(0.02, 0.35, sampleSunUp))
          const slant = max(sampleSunUp, float(0.12))
          const remain = max(float(1).sub(hb), float(0))
          const lightStep = max(u.top.sub(u.base), float(1)).mul(remain).div(float(lightCount).mul(slant))
          const tau = float(0).toVar()
          Loop(lightCount, ({ i: j }) => {
            tau.addAssign(
              lowLightDensityAt(pos.add(sunDir.mul(lightStep.mul(float(j).add(0.5)))), weather).mul(lightStep)
            )
            If(tau.mul(u.extinction).greaterThan(6), () => {
              Break()
            })
          })
          // Beer–Powder direct term + two multi-scattering octaves for luminous cauliflower tops and soft bases.
          const tauExt = tau.mul(u.extinction)
          const beer = exp(tauExt.negate())
          const powder = float(1).sub(exp(tauExt.mul(-2)))
          const bp0 = mix(beer, beer.mul(powder).mul(2), 0.72)
          const ms1 = exp(tauExt.mul(-0.3)).mul(0.32)
          const ms2 = exp(tauExt.mul(-0.08)).mul(0.1)
          const scatter = bp0
            .mul(dual0.mul(0.14).mul(u.silverLining).add(0.1))
            .add(ms1.mul(dual1.mul(0.28).add(0.36)))
            .add(ms2)
          const sunLight = u.sunColor.mul(warm).mul(daylight).mul(scatter)
          // Sky light is occluded lower down: a cloud's underside is blue-grey, its top bright.
          const ambient = u.ambientColor.mul(mix(float(0.26), float(0.82), hb))
          const moon = u.moonColor.mul(mix(float(0.5), float(1), hb)).mul(0.4)
          const hazeMix = select(u.haze.greaterThan(0), float(1).sub(exp(t.negate().div(u.haze))), float(0)).mul(0.85)
          const horizonSoftFade = alt
            .greaterThan(u.top)
            .select(float(1), float(1).sub(smoothstep(maxLen.mul(0.68), maxLen, t.sub(start))))
          const lit = mix(u.color.mul(sunLight.add(ambient).add(moon)), u.hazeColor, hazeMix)
          const a = float(1)
            .sub(exp(den.mul(u.extinction).mul(dt).negate()))
            .mul(horizonSoftFade)
          col.addAssign(trans.mul(lit).mul(a))
          trans.mulAssign(float(1).sub(a))
        })
        If(trans.lessThan(0.02), () => {
          Break()
        })
      })
    })

    If(cirrusBeforeLow.not().and(cA.greaterThan(0)).and(trans.greaterThan(0.02)), () => {
      col.addAssign(trans.mul(cCol).mul(cA))
      trans.mulAssign(float(1).sub(cA))
    })

    const alpha = float(1).sub(trans).mul(u.opacity)
    return vec4(col.mul(u.opacity), float(1).sub(alpha))
  })()
  return { color: out.xyz, transmittance: out.w }
}

/** Builds a far-dome volumetric cloud mesh (`steps` view samples, `lightSteps` shadow samples). */
export function createCloudDome(
  u: CloudUniforms,
  noiseTex: Data3DTexture,
  options: CloudNodeOptions = {}
): Mesh<SphereGeometry, NodeMaterial> {
  const { color, transmittance } = cloudColorNode(u, noiseTex, options)
  const m = new FarDomeMaterial()
  m.side = BackSide
  m.transparent = true
  m.premultipliedAlpha = true
  m.depthWrite = false
  m.fog = false
  m.colorNode = vec4(color, float(1).sub(transmittance))
  const mesh = new Mesh(new SphereGeometry(1, 48, 24), m)
  mesh.name = 'Clouds'
  mesh.frustumCulled = false
  mesh.renderOrder = -999
  return mesh
}

/** Builds the cloud dome material: one camera-pinned sphere, raymarched per pixel. */
function cloudMaterial(
  u: CloudUniforms,
  noiseTex: Data3DTexture,
  steps: number,
  lightSteps: number,
  sceneOcclusion = true
): NodeMaterial {
  const { color, transmittance } = cloudColorNode(u, noiseTex, {
    steps,
    lightSteps,
    jitter: true,
    sceneOcclusion
  })
  const m = new FarDomeMaterial()
  m.side = BackSide
  m.transparent = true
  m.premultipliedAlpha = true
  m.depthWrite = false
  m.depthTest = !sceneOcclusion
  m.fog = false
  m.colorNode = vec4(color, float(1).sub(transmittance))
  return m
}

/**
 * Volumetric clouds. Created by `Sky` (`sky.clouds`), which drives them every frame; use
 * {@link Clouds.coverAt} to ask how cloudy it is anywhere (e.g. to make it rain under clouds).
 */
export class Clouds {
  /** The cloud dome. Added to the sky's group. */
  readonly object: Mesh
  /** Shared uniforms. */
  readonly uniforms: CloudUniforms = createCloudUniforms()
  /** Tileable 3D Perlin–Worley volume texture sampled by the cloud march. */
  readonly noiseTexture: Data3DTexture
  /** Resolved settings. Change them with {@link Clouds.set} / {@link Clouds.reset}. */
  settings: CloudOptions = structuredClone(DEFAULT_CLOUDS)
  private seed = 0
  private bakedSeed = Number.NaN
  private scale = 1
  private radius = 6.371e6
  private anchor = { up: [0, 1, 0] as Vec3, east: [1, 0, 0] as Vec3, north: [0, 0, -1] as Vec3 }
  private frame: 'local' | 'planet' = 'local'
  private planetCenter: Vec3 = [0, 0, 0]
  private marchKey = `${DEFAULT_CLOUDS.steps}|${DEFAULT_CLOUDS.lightSteps}`
  private activeSteps = DEFAULT_CLOUDS.steps
  private activeLightSteps = DEFAULT_CLOUDS.lightSteps
  private groundMat: NodeMaterial | null = null
  private orbitMat: NodeMaterial | null = null
  private aboveDeck = false
  private wind: [number, number] = [0, 0]
  private offset: Vec3 = [0, 0, 0]

  /** Creates the cloud dome; anything not given uses {@link DEFAULT_CLOUDS}. */
  constructor(input: CloudInput = {}) {
    const initialSeed = seedOf(input.seed ?? DEFAULT_CLOUDS.seed)
    this.noiseTexture = createCloudNoiseTexture(initialSeed, CLOUD_NOISE_SIZE)
    this.bakedSeed = initialSeed
    this.groundMat = cloudMaterial(this.uniforms, this.noiseTexture, this.activeSteps, this.activeLightSteps, false)
    this.object = new Mesh(new SphereGeometry(1, 48, 24), this.groundMat)
    this.object.name = 'Clouds'
    this.object.frustumCulled = false
    this.object.renderOrder = -999
    this.set(input)
  }

  private materialFor(aboveDeck: boolean): NodeMaterial {
    if (aboveDeck) {
      return (this.orbitMat ??= cloudMaterial(
        this.uniforms,
        this.noiseTexture,
        this.activeSteps,
        this.activeLightSteps,
        true
      ))
    }
    return (this.groundMat ??= cloudMaterial(
      this.uniforms,
      this.noiseTexture,
      this.activeSteps,
      this.activeLightSteps,
      false
    ))
  }

  /** Merges settings. */
  set(input: CloudInput): this {
    merge(this.settings, input)
    return this.apply()
  }

  /** Replaces all settings; anything not given goes back to {@link DEFAULT_CLOUDS}. */
  reset(input: CloudInput = {}): this {
    this.settings = merge(structuredClone(DEFAULT_CLOUDS), input)
    return this.apply()
  }

  private apply(): this {
    const o = this.settings,
      u = this.uniforms
    this.seed = seedOf(o.seed)
    if (this.seed !== this.bakedSeed) {
      this.bakedSeed = this.seed
      ;(this.noiseTexture.image.data as Uint8Array).set(getCachedCloudVolume(CLOUD_NOISE_SIZE, this.seed))
      this.noiseTexture.needsUpdate = true
    }
    const rand = mulberry32(hash3(this.seed, 0xc10d))
    this.offset = [rand() * 50, rand() * 50, rand() * 50]
    u.offset.value.set(...this.offset)
    u.density.value = o.density
    u.extinction.value = 0.0035
    u.color.value.set(...hexToLinear(o.color))
    u.silverLining.value = o.silverLining
    // Higher coverage lowers the noise threshold (more cloud), the same statistic as `cloudCover`.
    u.threshold.value = coverageThreshold(o.coverage)
    u.cirrusThreshold.value = coverageThreshold(o.coverage, 1)
    u.cirrusDensity.value = o.cirrus.amount > 0 ? Math.min(1.5, o.cirrus.amount) * 0.35 : 0
    this.object.visible = o.enabled
    const nextSteps = Math.max(4, Math.round(o.steps))
    const nextLightSteps = Math.max(1, Math.round(o.lightSteps))
    const marchKey = `${nextSteps}|${nextLightSteps}`
    if (marchKey !== this.marchKey) {
      this.marchKey = marchKey
      this.activeSteps = nextSteps
      this.activeLightSteps = nextLightSteps
      this.groundMat?.dispose()
      this.orbitMat?.dispose()
      this.groundMat = null
      this.orbitMat = null
      this.object.material = this.materialFor(this.aboveDeck)
    }
    return this
  }

  /** Point on the planet (body frame, metres) under tangent coordinates (x east, z south) of the anchor. */
  private bodyPoint(x: number, z: number): Vec3 {
    const { up, east, north } = this.anchor,
      R = this.radius
    const p: Vec3 = [
      up[0] * R + east[0] * x - north[0] * z,
      up[1] * R + east[1] * x - north[1] * z,
      up[2] * R + east[2] * x - north[2] * z
    ]
    const l = Math.hypot(p[0], p[1], p[2])
    return [(p[0] / l) * R, (p[1] / l) * R, (p[2] / l) * R]
  }

  /** Tangent coordinates of the anchor from a render-space position. */
  private toTangent(p: Vec3): [number, number] {
    if (this.frame === 'local') return [p[0], p[2]]
    const { up, east, north } = this.anchor,
      R = this.radius
    const r: Vec3 = [
      p[0] - this.planetCenter[0] - up[0] * R,
      p[1] - this.planetCenter[1] - up[1] * R,
      p[2] - this.planetCenter[2] - up[2] * R
    ]
    return [r[0] * east[0] + r[1] * east[1] + r[2] * east[2], -(r[0] * north[0] + r[1] * north[1] + r[2] * north[2])]
  }

  /**
   * Cloud cover 0..1 in the weather field at a render-space position (drifting with the wind), right
   * now or at sky-clock `time` (seconds, like `SkyState.time`). Use it to align rain, shadows or
   * gameplay with the clouds; `time` lets a rain history follow the clouds that passed.
   */
  coverAt(x: number, y: number, z: number, time?: number): number {
    const [tx, tz] = this.toTangent([x, y, z])
    const o = this.settings
    const [wx, wz] = time === undefined ? this.wind : [o.wind[0] * time, -o.wind[1] * time]
    const p = this.fieldPoint(tx - wx, tz - wz)
    const systems = this.settings.systemSize > 0 ? Math.max(200, this.settings.systemSize * this.scale) : 0
    const weather = systems
      ? cloudWeather(getCachedCloudVolume(CLOUD_NOISE_SIZE, this.seed), p, systems, this.offset)
      : 0
    return cloudCover(this.scaled(), this.seed, p, 0, weather)
  }

  /**
   * Direct sunlight transmittance 0..1 through the cloud layer above render-space `(x, y, z)` at sun
   * cosine `sunUp`. Returns 1 when clouds are disabled or the sky is clear there.
   */
  transmittanceAt(x: number, y: number, z: number, sunUp = 1): number {
    if (!this.settings.enabled) return 1
    const cover = this.coverAt(x, y, z)
    if (cover <= 0) return 1
    const slant = Math.max(sunUp, 0.12)
    const depth = this.settings.depth * this.scale
    return Math.exp(-(cover * this.settings.density * depth * 0.0035 * 0.45) / slant)
  }

  private scaled() {
    return { coverage: this.settings.coverage, featureSize: this.settings.featureSize * this.scale }
  }

  /** Where the weather field is sampled for cloud-space tangent coordinates. */
  private fieldPoint(x: number, z: number): Vec3 {
    const { up, east, north } = this.anchor,
      R = this.radius
    return [
      up[0] * R + east[0] * x - north[0] * z,
      up[1] * R + east[1] * x - north[1] * z,
      up[2] * R + east[2] * x - north[2] * z
    ]
  }

  /**
   * Places and lights the clouds for this frame. Called by `Sky`.
   * @param state Sky state (frame, camera position relative to the planet, sun and moon).
   * @param camera Camera position, render space.
   * @param light Radiances (direct sun, moon, sky ambient, haze colour; linear RGB) and `hazeFade` 0..1 (0 above the Kármán line).
   * @param altitudeScale Atmosphere altitude scale (planet radius / Earth radius, or 1).
   */
  update(
    state: SkyState,
    camera: Vec3,
    light: { sun: Vec3; moon: Vec3; ambient: Vec3; haze: Vec3; hazeFade: number },
    altitudeScale: number
  ): void {
    const o = this.settings,
      u = this.uniforms
    cloudEnvStates.set(state, { uniforms: u, seed: this.seed, enabled: o.enabled })
    if (!o.enabled) return
    this.frame = state.frame
    this.scale = altitudeScale
    this.radius = state.planetRadius
    this.planetCenter = [
      camera[0] - state.cameraToPlanet[0],
      camera[1] - state.cameraToPlanet[1],
      camera[2] - state.cameraToPlanet[2]
    ]
    this.anchor =
      state.frame === 'planet'
        ? surfaceFrame(state.latitude, state.longitude)
        : surfaceFrame(state.latitude, state.longitude)
    const s = altitudeScale
    u.planetCenter.value.set(...this.planetCenter)
    u.planetRadius.value = state.planetRadius
    u.rotation.value.fromArray(state.bodyMatrix)
    // Cumulus and stratus share the low deck; stratus lowers its base when present.
    const low = o.stratus.amount > 0 ? Math.min(o.cumulus.altitude[0], o.stratus.altitude[0]) : o.cumulus.altitude[0]
    u.base.value = low * s
    u.top.value = u.base.value + o.depth * s
    u.feature.value = Math.max(200, o.featureSize * s)
    u.system.value = o.systemSize > 0 ? Math.max(200, o.systemSize * s) : 0
    const cirrus = o.cirrus.amount > 0
    u.cirrusBottom.value = cirrus ? o.cirrus.altitude[0] * s : 0
    u.cirrusTop.value = cirrus ? o.cirrus.altitude[1] * s : 0
    u.cirrusFeature.value = Math.max(200, o.featureSize * 1.6 * s)
    u.sunDirection.value.set(...state.sunDirection)
    u.sunColor.value.set(...light.sun)
    u.moonColor.value.set(...light.moon)
    u.ambientColor.value.set(...light.ambient).multiplyScalar(o.ambient)
    u.hazeColor.value.set(...light.haze)
    u.haze.value = light.hazeFade > 1e-3 ? (o.haze * s) / light.hazeFade : 0
    this.wind = [o.wind[0] * state.time, -o.wind[1] * state.time]
    const f = Math.max(200, o.featureSize * s)
    const fc = Math.max(200, o.featureSize * 1.6 * s)
    const wrapUv = (v: number) => ((v % 50) + 50) % 50
    u.wind.value.set(wrapUv((this.wind[0] * s) / f), 0, wrapUv((this.wind[1] * s) / f))
    u.cirrusWind.value.set(wrapUv((this.wind[0] * s) / fc), 0, wrapUv((this.wind[1] * s) / fc))
    // The weather field repeats every 4 system units, so wrap its drift there (50 would jump).
    const sys = Math.max(1, u.system.value)
    const wrap4 = (v: number) => ((v % 4) + 4) % 4
    u.systemWind.value.set(wrap4((this.wind[0] * s) / sys), 0, wrap4((this.wind[1] * s) / sys))
    const camAlt = Math.hypot(...state.cameraToPlanet) - state.planetRadius
    const aboveDeck = camAlt > u.top.value + 50
    const nextOrder = aboveDeck ? 2 : -999
    if (this.object.renderOrder !== nextOrder) this.object.renderOrder = nextOrder
    if (aboveDeck !== this.aboveDeck) {
      this.aboveDeck = aboveDeck
      this.object.material = this.materialFor(aboveDeck)
    }
    // Cirrus streaks run along the wind, not along the render axes.
    const drift = Math.hypot(this.wind[0], this.wind[1])
    u.cirrusOrientation.value.set(drift > 1e-6 ? this.wind[0] / drift : 1, drift > 1e-6 ? this.wind[1] / drift : 0, 0)
    cloudEnvStates.set(state, { uniforms: u, seed: this.seed, enabled: o.enabled })
  }

  /** Frees GPU resources. */
  dispose(): void {
    this.object.removeFromParent()
    this.groundMat?.dispose()
    this.orbitMat?.dispose()
    this.groundMat = null
    this.orbitMat = null
    this.object.geometry.dispose()
    this.noiseTexture.dispose()
  }
}
