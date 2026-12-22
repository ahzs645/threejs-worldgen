import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  clamp,
  float,
  max,
  mix,
  mx_noise_float,
  normalWorldGeometry,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  smoothstep,
  texture,
  transformNormalToView,
  vec2,
  vec3
} from 'three/tsl'
import { Sky } from 'threejs-sky'
import {
  DEMO_GLOBE_ATMOSPHERE,
  DEMO_GLOBE_CLOUDS,
  DEMO_GLOBE_PLANET_CENTER,
  DEMO_GLOBE_RADIUS,
  createGlobeTerrain,
  createGlobeWorld,
  setGlobeSkySun,
  syncGlobeTerrain,
  updateGlobeClipPlanes
} from '../../shared/globe'
import {
  MPMReference,
  type MPMSnowSurface,
  MPMSolver,
  ParticleLighting,
  SNOW_PRESETS,
  groundAt,
  snowMaterial,
  snowShading,
  snowSpindriftSources,
  type MPMCollider,
  type MPMEmit,
  type MPMInput,
  type ParticleInput,
  type ParticleSystem,
  type SnowParams
} from 'threejs-particles'

// The scenes of the MPM snow sandboxes (mpm-snow.ts and mpm-snow-r3f.tsx): the footprints and avalanche scenes, their
// static scenery, the snow cover, the walker, and the GPU vs CPU check behind `?check`.

export type SceneName = 'footprints' | 'avalanche'
export interface SceneSpec {
  cellSize: number
  resolution: [number, number, number]
  origin: [number, number, number]
  /** Terrain under the snow, world metres. */
  ground: (x: number, z: number) => number
  /** Far-field relief added beyond the near ring (0 near the domain). */
  hills: (x: number, z: number) => number
  /** Initial snow depth (vertical), metres. */
  depth: (x: number, z: number) => number
  /** Static snow depth outside the domain. */
  edgeDepth: number
  preset: SnowParams
  friction: number
  maxSpeed: number
  /** Near static-snow ring width around the domain, metres. */
  ring: number
  /** What is under the simulated snow: bare frozen ground, or an old, hard snow surface (the avalanche's bed). */
  bed: 'ground' | 'old snow'
  /** Static snow cover outside the domain, 0…1 (1 = `edgeDepth` of snow; 0 = bare grass or rock). */
  cover: (x: number, z: number, y: number) => number
  /** Mean size of the snowpack's blocks (Voronoi cells of the rest state, `buffers.state.z`), metres. */
  blockSize: number
  /** Block relief drawn on debris, in grid cells (MPMSnowSurface `debris`). */
  debris: number
  /** The slab that releases (on a weak layer), if any. */
  slab?: (x: number, z: number) => boolean
  sun: [number, number]
  exposure: number
  camera: [number, number, number]
  target: [number, number, number]
}

const DEG = Math.PI / 180
const softplus = (t: number) => (t > 30 ? t : Math.log1p(Math.exp(t)))
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
// Ridged value-noise mountains beyond `near` metres from the domain (0 close to it, so the static snow ring matches).
function hash2(i: number, k: number) {
  let h = Math.imul(i, 374761393) + Math.imul(k, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
function valueNoise(x: number, z: number) {
  const i = Math.floor(x),
    k = Math.floor(z),
    fx = x - i,
    fz = z - k
  const u = fx * fx * (3 - 2 * fx),
    v = fz * fz * (3 - 2 * fz)
  const a = hash2(i, k),
    b = hash2(i + 1, k),
    c = hash2(i, k + 1),
    d = hash2(i + 1, k + 1)
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1
}
const mountains = (x: number, z: number, near: number) => {
  const r = Math.hypot(x, z)
  if (r < near) return 0
  let h = 0,
    amp = 1,
    f = 1 / 260,
    w = 1
  for (let o = 0; o < 6; o++) {
    const n = 1 - Math.abs(valueNoise(x * f + o * 17.1, z * f - o * 9.3))
    h += n * n * amp * w
    w = Math.min(1, n * n * 1.6) // ridged multifractal: detail where the ridges are
    amp *= 0.47
    f *= 2.03
  }
  return smooth(near, near + 90, r) * (6 * h + smooth(200, 700, r) * 260 * h)
}

// The avalanche's track on the runout below the slab, where earlier slides scoured the snow down to the hard bed.
export const avalancheTrack = (x: number, z: number) =>
  x > 0.6 + 0.4 * valueNoise(z * 0.9, 9) &&
  x < 9 + valueNoise(z * 0.5, 11) &&
  Math.abs(z) < 3.4 + 0.4 * valueNoise(x * 0.6, 13)

// Edge of the snow left in the avalanche gully, |z| metres, wandering along x (always clear of the domain's sides).
const gullyEdge = (x: number) => 8 + 1.5 * valueNoise(x / 12, 3) + 0.4 * valueNoise(x / 3, 7)

export const SCENES: Record<SceneName, SceneSpec> = {
  footprints: {
    cellSize: 0.07,
    resolution: [64, 24, 46],
    origin: [-2.2, -0.6, -1.6],
    ground: (x, z) => 0.16 * Math.sin(0.5 * x + 0.3) * Math.cos(0.4 * z - 0.2) + 0.05 * Math.sin(1.2 * x - 0.8 * z + 1),
    hills: (x, z) => mountains(x, z, 12),
    depth: () => 0.35,
    edgeDepth: 0.35,
    preset: SNOW_PRESETS.powder,
    friction: 0.6,
    maxSpeed: 5,
    ring: 9,
    bed: 'ground',
    cover: () => 1,
    blockSize: 0.06,
    debris: 0.35,
    sun: [20, 125],
    exposure: 0.85,
    camera: [1.7, 1.05, 2.2],
    target: [-0.4, 0.1, 0]
  },
  avalanche: {
    cellSize: 0.2,
    resolution: [120, 64, 48],
    origin: [-12, -0.8, -4.8],
    // 38° above x = 0, flattening over ~2 m into a level runout and, 45 m up, into a shoulder; a shallow trough across
    // z (0.5 m up at the domain sides, levelling out 3.75 m up).
    ground: (x, z) =>
      Math.tan(38 * DEG) * 2 * (softplus(-x / 2) - softplus((-x - 45) / 4)) +
      (0.6 * (z / 4.8) ** 2) / (1 + (z / 12) ** 2),
    hills: (x, z) => mountains(x, z, 45),
    // 0.55 m (as the static cover round the domain), none in the track below the slab (scoured down to hard old snow).
    depth: (x, z) => (avalancheTrack(x, z) ? 0 : 0.55),
    edgeDepth: 0.55,
    preset: SNOW_PRESETS.packed,
    friction: 1.2,
    maxSpeed: 15,
    ring: 26,
    bed: 'old snow',
    // Late season: snow left in the avalanche gully (its edge wanders along the slope) and high up; grass and rock
    // elsewhere.
    cover: (x, z, y) =>
      Math.max(
        smooth(gullyEdge(x) + 1, gullyEdge(x) - 3, Math.abs(z)),
        smooth(48, 62, y + 8 * valueNoise(x / 37, z / 37))
      ),
    blockSize: 0.35,
    debris: 0.9,
    // The slab: a noise-warped region well inside the domain, a jagged crown across the slope, ragged flanks.
    slab: (x, z) =>
      x > -8.6 + 0.6 * valueNoise(z * 0.7, 2) + 0.22 * valueNoise(z * 2.9, 5) &&
      x < 0.3 + 0.4 * valueNoise(z * 0.9, 9) &&
      Math.abs(z) < 3.1 + 0.45 * valueNoise(x * 0.5, 1) + 0.15 * valueNoise(x * 2.3, 4),
    sun: [17, 152],
    exposure: 0.85,
    camera: [13, 3.4, 9.5],
    target: [-3, 3.2, -0.5]
  }
}

/**
 * Billowing airborne spindrift powder plume (`ParticleSystem`, `shading: 'smoke'`) for `?scene=avalanche`.
 * Low absorption and high forward anisotropy keep sunlit alpine powder radiant white with pale-blue self-shadowing.
 */
export const SPINDRIFT: ParticleInput = {
  seed: 7,
  capacity: 2048,
  rate: 0.28,
  maxPerFrame: 256,
  life: [1.4, 2.8],
  emitter: {
    shape: 'sources',
    position: [0, 0, 0],
    size: [0.22, 0.14, 0.22],
    velocity: [0, 0.85, 0],
    spread: 1.05,
    temperature: [268, 268]
  },
  forces: {
    gravity: 0.65,
    buoyancy: 0,
    ambientTemperature: 268,
    cooling: 0,
    wind: [0.75, 0.1, -0.35],
    windShear: 0.2,
    drag: 1.5,
    turbulence: 2.6,
    turbulenceScale: 2.5,
    turbulenceSpeed: 0.5,
    gridLift: 0
  },
  curves: {
    size: [0.38, 0.9, 1.5, 2.0],
    opacity: [0, 0.55, 0.35, 0],
    color: ['#ffffff']
  },
  render: {
    shading: 'smoke',
    blending: 'alpha',
    size: 1.15,
    sizeRandom: [0.65, 1.4],
    sort: true,
    shadowSteps: 2,
    absorption: 0.72,
    anisotropy: 0.62,
    silverLining: 0.85,
    albedo: ['#f6f9fe', '#c8d6e8'],
    glow: '#000000',
    glowStrength: 0,
    opacity: 0.52,
    softness: 0.6,
    detail: 1,
    detailDistance: 260
  }
}

/** Sun and cool alpine sky lighting calibrated to match PBR snow luminance under `sun = 7`. */
export function spindriftLighting(spec: SceneSpec): ParticleLighting {
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, (90 - spec.sun[0]) * DEG, spec.sun[1] * DEG)
  return new ParticleLighting().set(
    sunDir.toArray(),
    new THREE.Color('#fff4e6').multiplyScalar(7 / Math.PI),
    new THREE.Color('#80b2ed').multiplyScalar(0.55)
  )
}

/** Reads fast-moving snow particles from `mpm` and updates `spindrift` weighted spawn sources + inherited motion. */
export async function refreshSpindrift(mpm: MPMSolver, spindrift: ParticleSystem): Promise<void> {
  const d = await mpm.read()
  const { sources, motion, count } = snowSpindriftSources(d, mpm.options.origin)
  spindrift.setSources(sources, count, motion)
}

// ---- Procedural triplanar alpine rock, scree & turf PBR textures ----

interface AlpinePack {
  albedo: THREE.DataTexture
  normal: THREE.DataTexture
  props: THREE.DataTexture
}

interface AlpineTextures {
  rock: AlpinePack
  turf: AlpinePack
}

let cachedAlpineTextures: AlpineTextures | null = null

const wrapMod = (i: number, m: number) => ((i % m) + m) % m

function periodicValue(u: number, v: number, freq: number, seed: number): number {
  const x = u * freq,
    y = v * freq
  const i0 = Math.floor(x),
    j0 = Math.floor(y)
  const fx = x - i0,
    fy = y - j0
  const sx = fx * fx * (3 - 2 * fx),
    sy = fy * fy * (3 - 2 * fy)
  const ia = wrapMod(i0, freq),
    ib = wrapMod(i0 + 1, freq)
  const ja = wrapMod(j0, freq),
    jb = wrapMod(j0 + 1, freq)
  const a = hash2(ia + seed * 31, ja + seed * 17)
  const b = hash2(ib + seed * 31, ja + seed * 17)
  const c = hash2(ia + seed * 31, jb + seed * 17)
  const d = hash2(ib + seed * 31, jb + seed * 17)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

function periodicFbm(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0,
    amp = 0.5,
    norm = 0,
    f = baseFreq
  for (let o = 0; o < octaves; o++) {
    sum += periodicValue(u, v, f, seed + o * 13) * amp
    norm += amp
    amp *= 0.5
    f *= 2
  }
  return sum / norm
}

function periodicWorley(u: number, v: number, cells: number, seed: number): { f1: number; edge: number; id: number } {
  const x = u * cells,
    y = v * cells
  const cx = Math.floor(x),
    cy = Math.floor(y)
  let f1 = 1e9,
    f2 = 1e9,
    bestId = 0
  for (let dj = -1; dj <= 1; dj++)
    for (let di = -1; di <= 1; di++) {
      const ix = wrapMod(cx + di, cells),
        iy = wrapMod(cy + dj, cells)
      const px = cx + di + 0.15 + 0.7 * hash2(ix + seed * 19, iy + seed * 43)
      const py = cy + dj + 0.15 + 0.7 * hash2(ix + seed * 59, iy + seed * 7)
      const dx = px - x,
        dy = py - y
      const d = Math.hypot(dx, dy)
      if (d < f1) {
        f2 = f1
        f1 = d
        bestId = hash2(ix + seed * 97, iy + seed * 11)
      } else if (d < f2) {
        f2 = d
      }
    }
  return { f1, edge: Math.min(1, (f2 - f1) * 1.45), id: bestId }
}

function makeRepeatTex(data: Uint8Array, size: number, srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 16
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

function bakeAlpinePack(
  size: number,
  normalStrength: number,
  sample: (
    u: number,
    v: number
  ) => { h: number; r: number; g: number; b: number; rough: number; ao: number; mask: number }
): AlpinePack {
  const n = size * size
  const height = new Float32Array(n)
  const albedoData = new Uint8Array(n * 4)
  const normalData = new Uint8Array(n * 4)
  const propsData = new Uint8Array(n * 4)
  const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255)))
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const k = y * size + x
      const s = sample(x / size, y / size)
      height[k] = s.h
      albedoData[k * 4] = byte(s.r)
      albedoData[k * 4 + 1] = byte(s.g)
      albedoData[k * 4 + 2] = byte(s.b)
      albedoData[k * 4 + 3] = 255
      propsData[k * 4] = byte(s.rough)
      propsData[k * 4 + 1] = byte(s.ao)
      propsData[k * 4 + 2] = byte(s.mask)
      propsData[k * 4 + 3] = 255
    }
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const h = (dx: number, dy: number) => height[wrapMod(y + dy, size) * size + wrapMod(x + dx, size)]
      const gx = (h(1, -1) + 2 * h(1, 0) + h(1, 1) - (h(-1, -1) + 2 * h(-1, 0) + h(-1, 1))) * normalStrength
      const gy = (h(-1, 1) + 2 * h(0, 1) + h(1, 1) - (h(-1, -1) + 2 * h(0, -1) + h(1, -1))) * normalStrength
      const len = Math.hypot(gx, gy, 1)
      const k = (y * size + x) * 4
      normalData[k] = byte((-gx / len) * 0.5 + 0.5)
      normalData[k + 1] = byte((-gy / len) * 0.5 + 0.5)
      normalData[k + 2] = byte((1 / len) * 0.5 + 0.5)
      normalData[k + 3] = 255
    }
  return {
    albedo: makeRepeatTex(albedoData, size, true),
    normal: makeRepeatTex(normalData, size, false),
    props: makeRepeatTex(propsData, size, false)
  }
}

function getAlpineTextures(): AlpineTextures {
  if (cachedAlpineTextures) return cachedAlpineTextures
  const SIZE = 256
  const rock = bakeAlpinePack(SIZE, 3.0, (u, v) => {
    const wu = u + (periodicFbm(u, v, 4, 2, 11) - 0.5) * 0.08
    const wv = v + (periodicFbm(u, v, 4, 2, 29) - 0.5) * 0.08
    const coarse = periodicWorley(wu, wv, 6, 3)
    const cobble = periodicWorley(wu, wv, 14, 17)
    const grain = periodicFbm(u, v, 16, 4, 41)
    const micro = periodicFbm(u, v, 32, 2, 73)
    const crack = smooth(0.02, 0.24, coarse.edge)
    const clastCrack = smooth(0.03, 0.28, cobble.edge)
    const facet = 0.5 + (coarse.id - 0.5) * 0.35 + (cobble.id - 0.5) * 0.2
    const h = crack * (0.45 * facet + 0.3 * clastCrack + 0.25 * grain) + 0.08 * micro
    // Cool alpine granite + warm iron/feldspar flecks + dark moss/lichen in joints.
    const tone = 0.24 + 0.22 * facet * crack + 0.1 * (grain - 0.5)
    const warm = smooth(0.45, 0.85, coarse.id) * 0.06
    const lichen = (1 - crack) * smooth(0.55, 0.85, grain)
    const r = Math.max(0.08, tone * (0.94 + warm) - lichen * 0.06)
    const g = Math.max(0.08, tone * (0.95 + warm * 0.3) - lichen * 0.02)
    const b = Math.max(0.09, tone * (1.02 - warm * 0.8) - lichen * 0.09)
    const rough = 0.94 - crack * (0.14 + 0.14 * coarse.id) - 0.05 * (micro - 0.5)
    const ao = 0.42 + 0.38 * crack + 0.2 * clastCrack
    return { h, r, g, b, rough, ao, mask: clastCrack }
  })
  const turf = bakeAlpinePack(SIZE, 2.2, (u, v) => {
    const blades = periodicFbm((u * 2) % 1, v, 16, 3, 91)
    const cross = periodicFbm(u, (v * 2) % 1, 16, 3, 107)
    const tufts = periodicWorley(u, v, 10, 53)
    const grit = periodicWorley(u, v, 24, 71)
    const soil = periodicFbm(u, v, 8, 3, 19)
    const tuftMask = smooth(0.18, 0.72, 0.55 * blades + 0.45 * cross + 0.25 * (1 - tufts.f1) - 0.22 * soil)
    const pebble = 1 - smooth(0.08, 0.32, grit.f1)
    const h = 0.42 * tuftMask + 0.28 * soil + 0.18 * (1 - grit.f1) + 0.12 * blades
    // Dry late-season alpine fescue/sedge (warm straw-olive) over dark alpine peat soil + grey grit.
    const rSoil = 0.22 + 0.09 * soil,
      gSoil = 0.18 + 0.07 * soil,
      bSoil = 0.13 + 0.05 * soil
    const rGrass = 0.38 + 0.14 * blades,
      gGrass = 0.34 + 0.11 * cross,
      bGrass = 0.21 + 0.06 * tufts.id
    let r = rSoil + (rGrass - rSoil) * tuftMask
    let g = gSoil + (gGrass - gSoil) * tuftMask
    let b = bSoil + (bGrass - bSoil) * tuftMask
    const stone = pebble * (1 - tuftMask * 0.75) * 0.6
    r = r + (0.46 - r) * stone
    g = g + (0.44 - g) * stone
    b = b + (0.41 - b) * stone
    const rough = 0.96 - pebble * 0.14 - tuftMask * 0.05
    const ao = 0.54 + 0.26 * tuftMask + 0.2 * soil
    return { h, r, g, b, rough, ao, mask: tuftMask }
  })
  cachedAlpineTextures = { rock, turf }
  return cachedAlpineTextures
}

function triSample(tex: THREE.DataTexture, uvX: any, uvY: any, uvZ: any, w: any) {
  return texture(tex, uvX).mul(w.x).add(texture(tex, uvY).mul(w.y)).add(texture(tex, uvZ).mul(w.z))
}

function triNormal(tex: THREE.DataTexture, uvX: any, uvY: any, uvZ: any, w: any, geomN: any, strength: number) {
  const tnX = texture(tex, uvX).xyz.mul(2).sub(1),
    tnY = texture(tex, uvY).xyz.mul(2).sub(1),
    tnZ = texture(tex, uvZ).xyz.mul(2).sub(1)
  const bX = vec3(geomN.x.mul(tnX.z), tnX.y.mul(strength).add(geomN.y), tnX.x.mul(strength).add(geomN.z))
  const bY = vec3(tnY.x.mul(strength).add(geomN.x), geomN.y.mul(tnY.z), tnY.y.mul(strength).add(geomN.z))
  const bZ = vec3(tnZ.x.mul(strength).add(geomN.x), tnZ.y.mul(strength).add(geomN.y), geomN.z.mul(tnZ.z))
  return normalize(bX.mul(w.x).add(bY.mul(w.y)).add(bZ.mul(w.z)))
}

function createAlpineBedMaterial(textures: AlpineTextures): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial()
  m.name = 'Alpine bed'
  const P = positionWorld
  const G = normalize(normalWorldGeometry)
  const n4 = pow(abs(G), 4)
  const w = n4.div(max(n4.x.add(n4.y).add(n4.z), 1e-4))
  const warp = vec3(
    mx_noise_float(P.mul(0.25)),
    mx_noise_float(P.mul(0.25).add(11.3)),
    mx_noise_float(P.mul(0.25).add(29.7))
  ).mul(0.28)
  const Pw = P.add(warp)
  const uvX = Pw.zy.mul(0.65),
    uvY = Pw.xz.mul(0.65),
    uvZ = Pw.xy.mul(0.65)
  const turfCol = triSample(textures.turf.albedo, uvX, uvY, uvZ, w).rgb
  const turfProps = triSample(textures.turf.props, uvX, uvY, uvZ, w)
  const rockCol = triSample(textures.rock.albedo, uvX.mul(1.7), uvY.mul(1.7), uvZ.mul(1.7), w).rgb
  const rockProps = triSample(textures.rock.props, uvX.mul(1.7), uvY.mul(1.7), uvZ.mul(1.7), w)
  const gravel = smoothstep(0.35, 0.75, mx_noise_float(P.mul(0.85)).mul(0.5).add(0.5))
  const nTurf = triNormal(textures.turf.normal, uvX, uvY, uvZ, w, G, 0.9)
  const nRock = triNormal(textures.rock.normal, uvX.mul(1.7), uvY.mul(1.7), uvZ.mul(1.7), w, G, 1.05)
  m.colorNode = mix(turfCol.mul(0.72), rockCol.mul(0.8), gravel.mul(0.6))
  m.roughnessNode = clamp(mix(turfProps.r, rockProps.r, gravel.mul(0.6)), 0.7, 0.97)
  m.aoNode = clamp(mix(turfProps.g, rockProps.g, gravel.mul(0.6)), 0.45, 1)
  m.normalNode = transformNormalToView(normalize(mix(nTurf, nRock, gravel.mul(0.6))))
  m.metalnessNode = float(0)
  return m
}

/**
 * The static scenery of a scene: sky (also prefiltered into the environment light), fog, the sun with soft shadows
 * over the domain, the bed under the simulated snow, the static snow ring round it and the far mountains. Added to
 * `scene`; returns a function that removes it.
 */
export function snowStage(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  spec: SceneSpec,
  camera?: THREE.Camera,
  options?: { skipEnvironment?: boolean }
): { update: (dt?: number) => void; dispose: () => void } {
  const skipEnvironment = options?.skipEnvironment === true
  const { cellSize: DX, resolution: RES, origin } = spec
  const span = [(RES[0] - 1) * DX, (RES[2] - 1) * DX]
  const center = [origin[0] + span[0] / 2, origin[2] + span[1] / 2]
  const added: THREE.Object3D[] = []
  const disposables: { dispose: () => void }[] = []
  const add = (...objects: THREE.Object3D[]) => {
    added.push(...objects)
    scene.add(...objects)
  }
  const cy = spec.ground(center[0], center[1])
  let world: ReturnType<typeof createGlobeWorld> | null = null
  let terrain: ReturnType<typeof createGlobeTerrain> | null = null
  let sky: Sky | null = null
  if (!skipEnvironment) {
    world = createGlobeWorld({
      flatPad: { radius: Math.max(85, spec.ring + 55), falloff: 160, elevation: cy - 6 },
      climate: { poleTemperature: -10, equatorTemperature: 8, hadleyBelts: 0 }
    })
    const activeCamera = camera ?? new THREE.PerspectiveCamera(50, 1, 0.05, 350_000)
    terrain = createGlobeTerrain(world, activeCamera, scene, { castShadow: false })
    sky = new Sky({
      renderer,
      scene,
      camera: activeCamera,
      world,
      clock: { date: '2026-06-21T12:00:00Z', paused: true },
      observer: {
        frame: 'planet',
        planetCenter: DEMO_GLOBE_PLANET_CENTER,
        latitude: 90,
        longitude: 0
      },
      atmosphere: DEMO_GLOBE_ATMOSPHERE,
      clouds: { ...DEMO_GLOBE_CLOUDS, coverage: 0.24 },
      lighting: {
        shadows: true,
        lightDistance: 80,
        sunIntensity: 6.2,
        environmentIntensity: 0.38,
        environmentFacesPerFrame: 6,
        fogDensity: 0.0016,
        autoExposure: false
      }
    })
    setGlobeSkySun(sky, spec.sun[0], spec.sun[1])

    const sun = sky.sun
    sun.shadow.mapSize.set(2048, 2048)
    const reach = Math.max(span[0], span[1]) / 2 + 2
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 200 })
    sun.shadow.camera.updateProjectionMatrix()
    sun.shadow.bias = -0.0015
    sun.shadow.normalBias = 0.06
    sun.shadow.radius = 3
    sky.follow(new THREE.Vector3(center[0], cy, center[1]))
    sky.update(0)
    syncGlobeTerrain(terrain, world, sky.state.sunDirection)
  }

  // Static snow and ground around and under the simulated patch.
  const textures = getAlpineTextures()
  const shading = snowShading()
  const domainRect: Rect = [origin[0], origin[0] + span[0], origin[2], origin[2] + span[1]]
  const ring = Math.round(spec.ring / DX) * DX // whole cells, so the ring's vertices meet the domain edge exactly
  const ringRect: Rect = [domainRect[0] - ring, domainRect[1] + ring, domainRect[2] - ring, domainRect[3] + ring]
  const farGround = (x: number, z: number) => spec.ground(x, z) + spec.hills(x - center[0], z - center[1])
  const cover = (x: number, z: number) => spec.cover(x, z, farGround(x, z))
  const bedPad = Math.ceil(Math.max(4 * DX, 0.8) / DX) * DX
  const bedRect: Rect = [domainRect[0] - bedPad, domainRect[1] + bedPad, domainRect[2] - bedPad, domainRect[3] + bedPad]
  const outDist = (x: number, z: number) =>
    Math.max(domainRect[0] - x, x - domainRect[1], domainRect[2] - z, z - domainRect[3], 0)
  const bed = spec.bed === 'ground' ? createAlpineBedMaterial(textures) : snowMaterial(shading, float(0.62))
  const bedMesh = terrainMesh(
    farGround,
    bedRect,
    DX,
    null,
    (x, z) => -0.004 - 0.004 * smooth(0, 2 * DX, outDist(x, z)),
    () => 1,
    bed,
    true
  )
  disposables.push(bed, bedMesh.geometry)
  add(bedMesh)

  // Land: snow where the scene's cover says and the slope holds it (< ~40°), else triplanar alpine grass, gully scree,
  // or stratified granite rock walls where steep.
  const land = snowMaterial(shading)
  const P = positionWorld
  const G = normalize(normalWorldGeometry)
  const n4 = pow(abs(G), 4)
  const triW = n4.div(max(n4.x.add(n4.y).add(n4.z), 1e-4))
  const macro = mx_noise_float(P.mul(0.06))
  const warp = vec3(
    mx_noise_float(P.mul(0.08)),
    mx_noise_float(P.mul(0.08).add(17.1)),
    mx_noise_float(P.mul(0.08).add(39.3))
  ).mul(0.55)
  const Pw = P.add(warp)
  const uvRockX = Pw.zy.mul(0.28),
    uvRockY = Pw.xz.mul(0.28),
    uvRockZ = Pw.xy.mul(0.28)
  const uvScreeX = Pw.zy.mul(0.72),
    uvScreeY = Pw.xz.mul(0.72),
    uvScreeZ = Pw.xy.mul(0.72)
  const uvTurfX = Pw.zy.mul(0.45),
    uvTurfY = Pw.xz.mul(0.45),
    uvTurfZ = Pw.xy.mul(0.45)

  const rockTexCol = triSample(textures.rock.albedo, uvRockX, uvRockY, uvRockZ, triW).rgb
  const rockTexProps = triSample(textures.rock.props, uvRockX, uvRockY, uvRockZ, triW)
  const rockTexNrm = triNormal(textures.rock.normal, uvRockX, uvRockY, uvRockZ, triW, G, 1.1)
  const strata = mx_noise_float(vec3(P.x.mul(0.04), P.y.mul(0.32).add(macro.mul(1.8)), P.z.mul(0.04)))
  const rockCol = rockTexCol.mul(float(0.88).add(strata.mul(0.24)))

  const screeTexCol = triSample(textures.rock.albedo, uvScreeX, uvScreeY, uvScreeZ, triW).rgb
  const screeTexProps = triSample(textures.rock.props, uvScreeX, uvScreeY, uvScreeZ, triW)
  const screeTexNrm = triNormal(textures.rock.normal, uvScreeX, uvScreeY, uvScreeZ, triW, G, 1.2)
  const screeCol = screeTexCol.mul(vec3(1.06, 1.03, 0.98))

  const turfTexCol = triSample(textures.turf.albedo, uvTurfX, uvTurfY, uvTurfZ, triW).rgb
  const turfTexProps = triSample(textures.turf.props, uvTurfX, uvTurfY, uvTurfZ, triW)
  const turfTexNrm = triNormal(textures.turf.normal, uvTurfX, uvTurfY, uvTurfZ, triW, G, 0.9)
  const meadowPatch = float(0.88).add(mx_noise_float(P.xz.mul(0.11)).mul(0.18))
  const turfCol = turfTexCol.mul(meadowPatch)

  const rockMask = smoothstep(0.83, 0.67, G.y.add(macro.mul(0.07)))
  const screeMask = smoothstep(0.92, 0.74, G.y.add(macro.mul(0.05)))
    .max(smoothstep(18, 44, P.y.add(macro.mul(6))))
    .mul(rockMask.oneMinus())

  const groundCol = mix(mix(turfCol, screeCol, screeMask), rockCol, rockMask)
  const groundRough = clamp(mix(mix(turfTexProps.r, screeTexProps.r, screeMask), rockTexProps.r, rockMask), 0.62, 0.97)
  const groundAO = clamp(mix(mix(turfTexProps.g, screeTexProps.g, screeMask), rockTexProps.g, rockMask), 0.42, 1)
  const groundNormalView = transformNormalToView(
    normalize(mix(mix(turfTexNrm, screeTexNrm, screeMask), rockTexNrm, rockMask))
  )

  const snowy = attribute('cover', 'float').mul(smoothstep(0.68, 0.78, G.y))
  land.colorNode = mix(groundCol, land.colorNode as any, snowy)
  land.roughnessNode = mix(groundRough, land.roughnessNode as any, snowy)
  land.normalNode = normalize(mix(groundNormalView, land.normalNode as any, snowy))
  land.aoNode = mix(groundAO, land.aoNode as any, snowy)
  land.clearcoatNode = (land.clearcoatNode as any).mul(snowy)
  land.thicknessColorNode = (land.thicknessColorNode as any).mul(snowy)

  // The cover thins out towards its edge (depth ∝ cover²), so the snowline is a feathered edge, not a wall.
  // Seal the domain border with an organic noise-perturbed skirt (~1.6–2.9 cells inward) tapering down below
  // `bedMesh` so no camera ray can ever pass underneath `nearRing` into the sky.
  const insideDist = (x: number, z: number) =>
    Math.min(x - domainRect[0], domainRect[1] - x, z - domainRect[2], domainRect[3] - z)
  const skirtReach = (x: number, z: number) =>
    2.5 * DX +
    (0.45 * valueNoise(x / (3.5 * DX) + 3.1, z / (3.5 * DX) - 1.7) +
      0.25 * valueNoise(x / (1.6 * DX) - 5.3, z / (1.6 * DX) + 2.9)) *
      DX
  const baseSnowY = (x: number, z: number) => {
    const c = cover(x, z)
    return farGround(x, z) + spec.edgeDepth * c * c
  }
  const nearLift = (x: number, z: number) => {
    const c = cover(x, z)
    const base = spec.edgeDepth * c * c
    const dIn = insideDist(x, z)
    if (dIn <= 0) return base
    const t = smooth(0.45 * DX, skirtReach(x, z), dIn)
    const tuck = 0.0008 * smooth(0, 0.45 * DX, dIn)
    return (base - tuck) * (1 - t) - 0.03 * t
  }
  const nearRing = terrainMesh(
    farGround,
    ringRect,
    DX,
    null,
    nearLift,
    cover,
    land,
    true,
    (x0, z0, step) =>
      insideDist(x0, z0) > skirtReach(x0, z0) + 0.01 * DX &&
      insideDist(x0 + step, z0) > skirtReach(x0 + step, z0) + 0.01 * DX &&
      insideDist(x0, z0 + step) > skirtReach(x0, z0 + step) + 0.01 * DX &&
      insideDist(x0 + step, z0 + step) > skirtReach(x0 + step, z0 + step) + 0.01 * DX,
    baseSnowY
  )
  // Keep skirt normals identical to `MPMSnowSurface`'s flat perimeter normals and skip near-border shadow casting on flat sites.
  nearRing.castShadow = spec.ring > 12
  const farGroundTapered = (x: number, z: number) => {
    const r = Math.hypot(x - center[0], z - center[1])
    return farGround(x, z) - (r > 110 ? 8 * smooth(110, 160, r) : 0)
  }
  const ringDistOut = (x: number, z: number) =>
    Math.max(ringRect[0] - x, x - ringRect[1], ringRect[2] - z, z - ringRect[3])
  const farRange = terrainMesh(
    farGroundTapered,
    [center[0] - 160, center[0] + 160, center[1] - 160, center[1] + 160],
    3,
    [domainRect[0] - 1, domainRect[1] + 1, domainRect[2] - 1, domainRect[3] + 1],
    (x, z) => {
      const c = cover(x, z)
      const base = spec.edgeDepth * c * c
      // Tuck -4 cm under the inner edge of nearRing, rising flush to `base` right where nearRing ends.
      const dRing = ringDistOut(x, z)
      return dRing >= 0 ? base : base - 0.04 * (1 - smooth(-2.5, 0, dRing))
    },
    cover,
    land,
    false,
    null,
    (x, z) => farGroundTapered(x, z) + spec.edgeDepth * cover(x, z) ** 2
  )
  disposables.push(land, nearRing.geometry, farRange.geometry)
  add(nearRing, farRange)

  const update = (dt = 0) => {
    if (!sky || !terrain || !world) return
    if (camera instanceof THREE.PerspectiveCamera) {
      updateGlobeClipPlanes(camera, DEMO_GLOBE_PLANET_CENTER, DEMO_GLOBE_RADIUS, 0.05)
    }
    sky.update(dt)
    syncGlobeTerrain(terrain, world, sky.state.sunDirection)
    terrain.update()
  }

  return {
    update,
    dispose() {
      terrain?.dispose()
      sky?.dispose()
      scene.remove(...added)
      if (!skipEnvironment) scene.environment = scene.fog = null
      for (const d of disposables) d.dispose()
    }
  }
}

/**
 * A scene's snow (`preset`: a SNOW_PRESETS name, default the scene's): the rest positions of the cover and each
 * particle's block (a Voronoi cell of the rest state), the solver settings, and what the sandboxes do with a solver:
 * `reset` lays the cover back down, `release` lets the avalanche slab go (bed friction `releaseFriction` under it).
 */
export function snowScene(name: SceneName, preset?: string | null) {
  const spec: SceneSpec = {
    ...SCENES[name],
    ...(preset && Object.hasOwn(SNOW_PRESETS, preset)
      ? { preset: SNOW_PRESETS[preset as keyof typeof SNOW_PRESETS] }
      : {})
  }
  const DX = spec.cellSize
  const positions = snowCover(spec)
  const blocks = voronoiBlocks(positions, spec.blockSize)
  const config: MPMInput = {
    capacity: positions.length / 3,
    resolution: spec.resolution,
    cellSize: DX,
    origin: spec.origin,
    friction: spec.friction,
    maxSpeed: spec.maxSpeed,
    maxSubsteps: 12,
    materials: { snow: { ...spec.preset } }
  }
  const reset = (mpm: MPMSolver) => {
    mpm.clear()
    mpm.set({ friction: spec.friction })
    mpm.setFriction(null)
    mpm.emit({ positions, material: 'snow' })
    // Each particle's block (a Voronoi cell of the rest state) goes to state.z, where MPMSnowSurface reads it.
    const S = mpm.buffers.state.value.array as Float32Array
    for (let p = 0; p < blocks.length; p++) S[p * 4 + 2] = blocks[p] % 256
    mpm.buffers.state.value.clearUpdateRanges()
    mpm.buffers.state.value.needsUpdate = true
  }
  // Release: the weak layer under the slab collapses (its bed friction drops; the snow around it stays put) and the
  // crown and flank fracture opens round it: the snow within 1.5 cells of the slab's edge is removed, so the slab and
  // the snow around it no longer share grid nodes (MPM couples them through any shared node: a thinner crack would not
  // let go; the quadratic stencil reaches 1.5 cells either way). The velocity buffer is
  // re-uploaded from the CPU (zero: the snow is at rest before the release).
  const release = async (mpm: MPMSolver, releaseFriction: number) => {
    const slab = spec.slab
    if (!slab) return
    // The scoured track below it gets an ordinary snow-on-snow friction, 0.4: the debris runs out there and stops.
    mpm.setFriction((x, z) =>
      slab(x, z) ? releaseFriction / spec.friction : avalancheTrack(x, z) ? 0.4 / spec.friction : 1
    )
    const o = mpm.options.origin,
      gap = 1.5 * DX,
      h = DX / 2
    const P = mpm.buffers.position.value.array as Float32Array,
      V = mpm.buffers.velocity.value.array as Float32Array,
      S = mpm.buffers.state.value.array as Float32Array
    if (!mpm.supported) {
      for (let p = 0; p < mpm.count; p++) {
        const x = P[p * 4] + o[0],
          z = P[p * 4 + 2] + o[2],
          inside = slab(x, z)
        const edge =
          slab(x + gap, z) !== inside ||
          slab(x - gap, z) !== inside ||
          slab(x, z + gap) !== inside ||
          slab(x, z - gap) !== inside
        V.set([0, 0, 0, edge ? 0 : 1], p * 4)
        if (inside && !edge) {
          const nx = Math.min(o[0] + (spec.resolution[0] - 3) * DX, x + 2.6)
          const nz = z + 0.12 * valueNoise(x * 1.4, z * 1.4)
          const lift = Math.max(0, P[p * 4 + 1] + o[1] - spec.ground(x, z))
          const clod = 0.08 * ((blocks[p] % 7) / 6 - 0.3)
          P[p * 4] = nx - o[0]
          P[p * 4 + 1] = spec.ground(nx, nz) + lift + clod - o[1]
          P[p * 4 + 2] = nz - o[2]
          S[p * 4 + 1] = 0.72 + 0.35 * ((blocks[p] % 5) / 4)
        }
      }
      mpm.buffers.position.value.clearUpdateRanges()
      mpm.buffers.position.value.needsUpdate = true
      mpm.buffers.velocity.value.clearUpdateRanges()
      mpm.buffers.velocity.value.needsUpdate = true
      mpm.buffers.state.value.clearUpdateRanges()
      mpm.buffers.state.value.needsUpdate = true
      return
    }
    const d = await mpm.read()
    for (let p = 0; p < d.count; p++) {
      const x = d.position[p * 3] + o[0],
        z = d.position[p * 3 + 2] + o[2],
        inside = slab(x, z)
      const edge =
        slab(x + gap, z) !== inside ||
        slab(x - gap, z) !== inside ||
        slab(x, z + gap) !== inside ||
        slab(x, z - gap) !== inside
      V.set([0, 0, 0, edge ? 0 : 1], p * 4)
      // Inside the slab, the seams between its blocks (rest-state Voronoi cells) lose their cohesion too, so the slab
      // breaks up into blocks of varied size as it moves.
      const q = p * 3,
        b = blocks[p]
      const seam =
        inside &&
        [
          [h, 0, 0],
          [-h, 0, 0],
          [0, h, 0],
          [0, -h, 0],
          [0, 0, h],
          [0, 0, -h]
        ].some(
          ([a, c, e]) => voronoiAt(positions[q] + a, positions[q + 1] + c, positions[q + 2] + e, spec.blockSize) !== b
        )
      S[p * 4 + 1] = seam ? 4 : d.Jp[p]
    }
    mpm.buffers.velocity.value.clearUpdateRanges()
    mpm.buffers.velocity.value.needsUpdate = true
    mpm.buffers.state.value.clearUpdateRanges()
    mpm.buffers.state.value.needsUpdate = true
  }
  // Readback stats for checks: snow depth in and beside the walker's path, and how much snow reached the runout.
  const stats = async (renderer: THREE.WebGPURenderer, mpm: MPMSolver, surface: MPMSnowSurface, walker: Walker) => {
    const d = await mpm.read()
    const o = mpm.options.origin
    let runout = 0,
      cx = 0
    for (let p = 0; p < d.count; p++) {
      const x = d.position[p * 3] + o[0]
      if (x > 0.5) runout++
      cx += x / d.count
    }
    const heights = new Float32Array(await renderer.getArrayBufferAsync(surface.surface.value))
    const [ncx] = surface.columns,
      hs = DX / surface.options.detail
    const depthAt = (x: number, z: number) =>
      heights[(Math.round((z - o[2]) / hs) * ncx + Math.round((x - o[0]) / hs)) * 4 + 1]
    const path = walker.prints.map(([x, z]) => depthAt(x, z)),
      beside = walker.prints.map(([x, z]) => depthAt(x, z + 0.6))
    return {
      time: mpm.time,
      runoutShare: runout / d.count,
      centroidX: cx,
      prints: walker.prints.length,
      printDepth: path.reduce((a, b) => a + b, 0) / Math.max(1, path.length),
      besideDepth: beside.reduce((a, b) => a + b, 0) / Math.max(1, beside.length)
    }
  }
  /** The surface's options for this scene: debris lumps only where avalanche debris forms (footprint rims are compact enough as simulated). */
  const surface = { edgeDepth: spec.edgeDepth, edgeCells: name === 'avalanche' ? 1 : 2, debris: spec.debris }
  return { spec, positions, blocks, config, surface, reset, release, stats }
}

export type Rect = [number, number, number, number] // x0, x1, z0, z1

// A terrain mesh over `rect` at `step`, y = ground + lift, skipping quads inside `hole`.
export function terrainMesh(
  ground: (x: number, z: number) => number,
  rect: Rect,
  step: number,
  hole: Rect | null,
  lift: (x: number, z: number) => number,
  cover: (x: number, z: number) => number,
  material: THREE.Material,
  shadows: boolean,
  skipQuad?: ((x0: number, z0: number, step: number) => boolean) | null,
  normalHeight?: ((x: number, z: number) => number) | null
) {
  const nx = Math.round((rect[1] - rect[0]) / step) + 1,
    nz = Math.round((rect[3] - rect[2]) / step) + 1
  const pos = new Float32Array(nx * nz * 3),
    snow = new Float32Array(nx * nz)
  for (let k = 0; k < nz; k++)
    for (let i = 0; i < nx; i++) {
      const x = rect[0] + i * step,
        z = rect[2] + k * step
      pos.set([x, ground(x, z) + lift(x, z), z], (k * nx + i) * 3)
      snow[k * nx + i] = cover(x, z)
    }
  const index: number[] = []
  const eps = 1e-6
  for (let k = 0; k < nz - 1; k++)
    for (let i = 0; i < nx - 1; i++) {
      const x0 = rect[0] + i * step,
        z0 = rect[2] + k * step
      if (hole && x0 + step > hole[0] + eps && x0 < hole[1] - eps && z0 + step > hole[2] + eps && z0 < hole[3] - eps)
        continue
      if (skipQuad?.(x0, z0, step)) continue
      const a = k * nx + i
      index.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1)
    }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('cover', new THREE.BufferAttribute(snow, 1))
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1))
  if (normalHeight) {
    const nrm = new Float32Array(nx * nz * 3)
    const e = Math.min(0.05, step)
    for (let k = 0; k < nz; k++)
      for (let i = 0; i < nx; i++) {
        const x = rect[0] + i * step,
          z = rect[2] + k * step
        const hx = (normalHeight(x + e, z) - normalHeight(x - e, z)) / (2 * e)
        const hz = (normalHeight(x, z + e) - normalHeight(x, z - e)) / (2 * e)
        const len = Math.hypot(hx, 1, hz) || 1
        nrm.set([-hx / len, 1 / len, -hz / len], (k * nx + i) * 3)
      }
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3))
  } else {
    geo.computeVertexNormals()
  }
  const mesh = new THREE.Mesh(geo, material)
  mesh.receiveShadow = shadows
  mesh.castShadow = shadows
  return mesh
}

// The initial snow cover: a lattice of Δx/2 spacing from the ground up to the scene's depth, over the
// domain inside its walls.
export function snowCover(spec: SceneSpec): Float32Array {
  const {
    cellSize: dx,
    resolution: [nx, , nz],
    origin: o
  } = spec
  const h = dx / 2
  const out: number[] = []
  for (let x = o[0] + 2 * dx + h / 2; x < o[0] + (nx - 3) * dx; x += h)
    for (let z = o[2] + 2 * dx + h / 2; z < o[2] + (nz - 3) * dx; z += h) {
      const g = spec.ground(x, z),
        d = spec.depth(x, z)
      // A regular lattice: jitter would show as bumps in the splatted surface (fresh snow lies smooth).
      for (let y = h / 2; y < d; y += h) out.push(x, g + y, z)
    }
  return Float32Array.from(out)
}

// Block id of each particle (state.z takes it mod 256): the Voronoi cell of its rest position among seeds jittered on a `size` grid, so
// blocks have varied sizes and shapes. MPMSnowSurface draws debris as these blocks.
export function voronoiBlocks(positions: ArrayLike<number>, size: number): Float32Array {
  const n = Math.floor(positions.length / 3),
    out = new Float32Array(n)
  for (let p = 0; p < n; p++) out[p] = voronoiAt(positions[p * 3], positions[p * 3 + 1], positions[p * 3 + 2], size)
  return out
}
export function voronoiAt(px: number, py: number, pz: number, size: number): number {
  const seed = (i: number, j: number, k: number, a: number) => hash2(hash2(i, j) * 4294967296 + a, k)
  const x = px / size,
    y = py / size,
    z = pz / size
  const ci = Math.floor(x),
    cj = Math.floor(y),
    ck = Math.floor(z)
  let best = Infinity,
    id = 0
  for (let a = -1; a <= 1; a++)
    for (let b = -1; b <= 1; b++)
      for (let c = -1; c <= 1; c++) {
        const i = ci + a,
          j = cj + b,
          k = ck + c
        const d = (i + seed(i, j, k, 1) - x) ** 2 + (j + seed(i, j, k, 2) - y) ** 2 + (k + seed(i, j, k, 3) - z) ** 2
        if (d < best) {
          best = d
          id = Math.floor(seed(i, j, k, 4) * 4096)
        }
      }
  return id
}

// ---- Sculpted winter boot & treaded tire + rim geometry builders ----

class PartBuilder {
  readonly pos: number[] = []
  readonly idx: number[] = []

  addBox(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    rx = 0,
    ry = 0,
    rz = 0,
    taperX = 1,
    taperZ = 1
  ) {
    const hx = sx / 2,
      hy = sy / 2,
      hz = sz / 2
    const tx = hx * taperX,
      tz = hz * taperZ
    const raw: [number, number, number][] = [
      [-hx, -hy, -hz],
      [hx, -hy, -hz],
      [hx, -hy, hz],
      [-hx, -hy, hz],
      [-tx, hy, -tz],
      [tx, hy, -tz],
      [tx, hy, tz],
      [-tx, hy, tz]
    ]
    const cx0 = Math.cos(rx),
      sx0 = Math.sin(rx)
    const cy0 = Math.cos(ry),
      sy0 = Math.sin(ry)
    const cz0 = Math.cos(rz),
      sz0 = Math.sin(rz)
    const base = this.pos.length / 3
    for (const [px0, py0, pz0] of raw) {
      // R = Ry * Rx * Rz
      const x1 = px0 * cz0 - py0 * sz0,
        y1 = px0 * sz0 + py0 * cz0,
        z1 = pz0
      const y2 = y1 * cx0 - z1 * sx0,
        z2 = y1 * sx0 + z1 * cx0
      const x3 = x1 * cy0 + z2 * sy0,
        z3 = -x1 * sy0 + z2 * cy0
      this.pos.push(cx + x3, cy + y2, cz + z3)
    }
    const quads = [
      [0, 1, 2, 3], // bottom (-y)
      [7, 6, 5, 4], // top (+y)
      [3, 2, 6, 7], // +z
      [1, 0, 4, 5], // -z
      [2, 1, 5, 6], // +x
      [0, 3, 7, 4] // -x
    ]
    for (const [a, b, c, d] of quads) this.idx.push(base + a, base + b, base + c, base + a, base + c, base + d)
  }

  /** Places a beveled box in radial coordinates (radial `sr`, tangential `st`, axial `sz`) around the z axis. */
  addRadialBox(
    r: number,
    z: number,
    angle: number,
    sr: number,
    st: number,
    sz: number,
    chevron = 0,
    dish = 0,
    taperR = 1,
    taperZ = 1
  ) {
    const hx = sr / 2,
      hy = st / 2,
      hz = sz / 2
    const ty = hy * taperR,
      tz = hz * taperZ
    // Local box: x = radial (+ outward), y = tangential, z = axial; top face at +x is tapered for lugs.
    const raw: [number, number, number][] = [
      [-hx, -hy, -hz],
      [-hx, hy, -hz],
      [-hx, hy, hz],
      [-hx, -hy, hz],
      [hx, -ty, -tz],
      [hx, ty, -tz],
      [hx, ty, tz],
      [hx, -ty, tz]
    ]
    const cc = Math.cos(chevron),
      sc = Math.sin(chevron)
    const cd = Math.cos(dish),
      sd = Math.sin(dish)
    const ca = Math.cos(angle),
      sa = Math.sin(angle)
    const base = this.pos.length / 3
    for (const [lx, ly, lz] of raw) {
      // 1) chevron tilt in tangential-axial (y-z) plane, 2) radial dish in (x-z) plane, 3) revolve by angle.
      const y1 = ly * cc - lz * sc,
        z1 = ly * sc + lz * cc
      const x2 = lx * cd - z1 * sd,
        z2 = lx * sd + z1 * cd
      const xr = r + x2
      this.pos.push(xr * ca - y1 * sa, xr * sa + y1 * ca, z + z2)
    }
    const quads = [
      [0, 3, 2, 1], // inner (-radial)
      [4, 5, 6, 7], // outer (+radial)
      [1, 2, 6, 5], // +tangential
      [3, 0, 4, 7], // -tangential
      [3, 7, 6, 2], // +axial
      [0, 1, 5, 4] // -axial
    ]
    for (const [a, b, c, d] of quads) this.idx.push(base + a, base + b, base + c, base + a, base + c, base + d)
  }

  /** Lofts cross-sections along +x (or vertically when `vertical` is true: sections along +y). */
  addLoft(
    sections: { a: number; bCenter: number; cCenter: number; rb: number; rc: number; round?: number }[],
    segs = 18,
    vertical = false,
    capStart = true,
    capEnd = true
  ) {
    const base = this.pos.length / 3
    const sgnpow = (v: number, p: number) => Math.sign(v) * Math.abs(v) ** p
    for (const s of sections) {
      const p = 0.25 + 0.75 * (s.round ?? 0.9)
      for (let j = 0; j < segs; j++) {
        const th = (j / segs) * Math.PI * 2
        const db = sgnpow(Math.sin(th), p) * s.rb
        const dc = sgnpow(Math.cos(th), p) * s.rc
        if (vertical) this.pos.push(s.bCenter + db, s.a, s.cCenter + dc)
        else this.pos.push(s.a, s.bCenter + db, s.cCenter + dc)
      }
    }
    for (let i = 0; i < sections.length - 1; i++) {
      for (let j = 0; j < segs; j++) {
        const jn = (j + 1) % segs
        const a = base + i * segs + j
        const b = base + (i + 1) * segs + j
        const c = base + (i + 1) * segs + jn
        const d = base + i * segs + jn
        if (vertical) this.idx.push(a, c, b, a, d, c)
        else this.idx.push(a, b, c, a, c, d)
      }
    }
    if (capStart) {
      const s = sections[0]
      const cIdx = this.pos.length / 3
      if (vertical) this.pos.push(s.bCenter, s.a, s.cCenter)
      else this.pos.push(s.a, s.bCenter, s.cCenter)
      for (let j = 0; j < segs; j++) {
        const jn = (j + 1) % segs
        if (vertical) this.idx.push(cIdx, base + jn, base + j)
        else this.idx.push(cIdx, base + j, base + jn)
      }
    }
    if (capEnd) {
      const last = sections.length - 1
      const s = sections[last]
      const ring = base + last * segs
      const cIdx = this.pos.length / 3
      if (vertical) this.pos.push(s.bCenter, s.a, s.cCenter)
      else this.pos.push(s.a, s.bCenter, s.cCenter)
      for (let j = 0; j < segs; j++) {
        const jn = (j + 1) % segs
        if (vertical) this.idx.push(cIdx, ring + j, ring + jn)
        else this.idx.push(cIdx, ring + jn, ring + j)
      }
    }
  }

  build(smooth = true): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    geo.setIndex(this.idx)
    const out = smooth ? geo : geo.toNonIndexed()
    if (!smooth) geo.dispose()
    out.computeVertexNormals()
    return out
  }
}

function createBootAssets() {
  const s = new PartBuilder()
  // Vibram-style outsole contour (sole lug bottom at y = 0, midsole top at y = 0.036).
  s.addLoft(
    [
      { a: -0.142, bCenter: 0.025, cCenter: 0, rb: 0.011, rc: 0.036, round: 0.6 },
      { a: -0.115, bCenter: 0.025, cCenter: 0, rb: 0.012, rc: 0.056, round: 0.5 },
      { a: -0.055, bCenter: 0.025, cCenter: 0, rb: 0.011, rc: 0.052, round: 0.5 },
      { a: -0.015, bCenter: 0.028, cCenter: 0, rb: 0.009, rc: 0.048, round: 0.5 }, // recessed arch waist
      { a: 0.05, bCenter: 0.025, cCenter: 0, rb: 0.011, rc: 0.068, round: 0.5 }, // wide ball
      { a: 0.11, bCenter: 0.026, cCenter: 0, rb: 0.011, rc: 0.058, round: 0.65 },
      { a: 0.14, bCenter: 0.028, cCenter: 0, rb: 0.009, rc: 0.03, round: 0.8 }
    ],
    18
  )
  // Deep beveled rubber lugs under heel and forefoot down to y = 0.
  for (const x of [-0.118, -0.088, -0.062]) s.addBox(x, 0.008, 0, 0.018, 0.016, 0.092, 0, 0, 0, 0.78, 0.88)
  for (const x of [0.025, 0.056, 0.088, 0.115]) {
    const w = x > 0.1 ? 0.068 : x > 0.07 ? 0.104 : 0.118
    s.addBox(x, 0.008, 0.028, 0.019, 0.016, w * 0.44, 0, 0.22, 0, 0.78, 0.85)
    s.addBox(x, 0.008, -0.028, 0.019, 0.016, w * 0.44, 0, -0.22, 0, 0.78, 0.85)
  }
  // Toe bumper & heel counter rand.
  s.addLoft(
    [
      { a: 0.095, bCenter: 0.04, cCenter: 0, rb: 0.016, rc: 0.06, round: 0.8 },
      { a: 0.125, bCenter: 0.042, cCenter: 0, rb: 0.016, rc: 0.047, round: 0.9 },
      { a: 0.144, bCenter: 0.04, cCenter: 0, rb: 0.012, rc: 0.026, round: 0.95 }
    ],
    16
  )
  s.addLoft(
    [
      { a: -0.146, bCenter: 0.044, cCenter: 0, rb: 0.018, rc: 0.038, round: 0.85 },
      { a: -0.122, bCenter: 0.046, cCenter: 0, rb: 0.022, rc: 0.057, round: 0.8 },
      { a: -0.092, bCenter: 0.044, cCenter: 0, rb: 0.02, rc: 0.054, round: 0.8 }
    ],
    16
  )
  const soleGeo = s.build(false)

  // Sculpted leather vamp, ankle shaft and tongue.
  const u = new PartBuilder()
  u.addLoft(
    [
      { a: -0.136, bCenter: 0.068, cCenter: 0, rb: 0.04, rc: 0.044, round: 0.85 },
      { a: -0.095, bCenter: 0.082, cCenter: 0, rb: 0.054, rc: 0.053, round: 0.82 },
      { a: -0.03, bCenter: 0.086, cCenter: 0, rb: 0.058, rc: 0.051, round: 0.82 },
      { a: 0.04, bCenter: 0.07, cCenter: 0, rb: 0.042, rc: 0.062, round: 0.85 },
      { a: 0.095, bCenter: 0.056, cCenter: 0, rb: 0.028, rc: 0.056, round: 0.9 },
      { a: 0.136, bCenter: 0.044, cCenter: 0, rb: 0.015, rc: 0.03, round: 0.95 }
    ],
    20
  )
  u.addLoft(
    [
      { a: 0.095, bCenter: -0.062, cCenter: 0, rb: 0.06, rc: 0.05, round: 0.86 },
      { a: 0.155, bCenter: -0.056, cCenter: 0, rb: 0.058, rc: 0.048, round: 0.88 },
      { a: 0.215, bCenter: -0.05, cCenter: 0, rb: 0.058, rc: 0.049, round: 0.9 }
    ],
    20,
    true
  )
  // Padded tongue sitting in front of the shaft.
  u.addBox(0.01, 0.16, 0, 0.024, 0.115, 0.05, 0, 0, -0.22, 0.85, 0.9)
  const upperGeo = u.build(true)

  // Plush shearling fleece collar cuff around top of boot shaft.
  const c = new PartBuilder()
  c.addLoft(
    [
      { a: 0.205, bCenter: -0.048, cCenter: 0, rb: 0.065, rc: 0.056, round: 0.92 },
      { a: 0.225, bCenter: -0.048, cCenter: 0, rb: 0.069, rc: 0.06, round: 0.95 },
      { a: 0.246, bCenter: -0.047, cCenter: 0, rb: 0.06, rc: 0.052, round: 0.92 }
    ],
    22,
    true
  )
  const cuffGeo = c.build(true)

  // Lace eyelets and criss-cross boot laces.
  const h = new PartBuilder()
  for (let i = 0; i < 4; i++) {
    const y = 0.115 + i * 0.027
    const x = 0.02 - i * 0.008
    for (const side of [-1, 1]) h.addBox(x, y, side * 0.032, 0.01, 0.008, 0.01)
    if (i < 3) {
      const yn = y + 0.027
      const xm = x - 0.004,
        ym = (y + yn) / 2
      h.addBox(xm, ym, 0, 0.007, 0.007, 0.062, 0.42, 0, 0)
      h.addBox(xm, ym, 0, 0.007, 0.007, 0.062, -0.42, 0, 0)
    }
  }
  // Heel pull loop tab.
  h.addBox(-0.112, 0.215, 0, 0.012, 0.034, 0.022, 0, 0, 0.2)
  const hardwareGeo = h.build(false)

  // Procedural boot PBR materials with snow dusting on upward surfaces and welt ledges.
  const bootSnow = smoothstep(0.55, 0.92, normalWorldGeometry.y).mul(
    smoothstep(0.32, 0.72, mx_noise_float(positionLocal.mul(28)).mul(0.5).add(0.5))
  )
  const weltSnow = smoothstep(0.055, 0.025, positionLocal.y).mul(0.55)
  const snowMix = clamp(bootSnow.mul(0.7).add(weltSnow), 0, 0.85)
  const leatherGrain = mx_noise_float(positionLocal.mul(45)).mul(0.5).add(0.5)

  const leatherMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.62, metalness: 0.02 })
  leatherMat.colorNode = mix(
    mix(vec3(0.11, 0.055, 0.032), vec3(0.2, 0.11, 0.065), leatherGrain),
    vec3(0.9, 0.93, 0.97),
    snowMix
  )
  leatherMat.roughnessNode = mix(float(0.58).add(leatherGrain.mul(0.14)), float(0.86), snowMix)

  const soleMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0 })
  const lugSnow = smoothstep(0.28, 0.72, mx_noise_float(positionLocal.mul(36)).mul(0.5).add(0.5)).mul(
    smoothstep(0.03, 0.005, positionLocal.y).mul(0.55).add(bootSnow.mul(0.45))
  )
  soleMat.colorNode = mix(vec3(0.032, 0.033, 0.036), vec3(0.86, 0.9, 0.95), clamp(lugSnow, 0, 0.75))
  soleMat.roughnessNode = float(0.88)

  const cuffMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 })
  const wool = mx_noise_float(positionLocal.mul(52)).mul(0.5).add(0.5)
  cuffMat.colorNode = mix(
    mix(vec3(0.28, 0.25, 0.22), vec3(0.46, 0.42, 0.37), wool),
    vec3(0.91, 0.94, 0.98),
    snowMix.mul(0.75)
  )

  const hardwareMat = new THREE.MeshStandardNodeMaterial({ color: '#6b5842', roughness: 0.4, metalness: 0.7 })

  return {
    parts: [
      { geo: soleGeo, mat: soleMat },
      { geo: upperGeo, mat: leatherMat },
      { geo: cuffGeo, mat: cuffMat },
      { geo: hardwareGeo, mat: hardwareMat }
    ]
  }
}

function createWheelAssets() {
  // Tire carcass (radius 0.286 m + 14 mm tread lugs = 0.30 m outer radius, 0.20 m wide, axle along z).
  const profile = [
    new THREE.Vector2(0.174, -0.082),
    new THREE.Vector2(0.238, -0.098),
    new THREE.Vector2(0.276, -0.09),
    new THREE.Vector2(0.286, -0.068),
    new THREE.Vector2(0.287, 0),
    new THREE.Vector2(0.286, 0.068),
    new THREE.Vector2(0.276, 0.09),
    new THREE.Vector2(0.238, 0.098),
    new THREE.Vector2(0.174, 0.082),
    new THREE.Vector2(0.174, -0.082)
  ]
  const carcassGeo = new THREE.LatheGeometry(profile, 44)
  carcassGeo.rotateX(Math.PI / 2)

  // 24 staggered chevron winter/all-terrain tread lugs around circumference (reaching r = 0.300 m).
  const tread = new PartBuilder()
  const lugs = 24
  for (let i = 0; i < lugs; i++) {
    const a = (i / lugs) * Math.PI * 2
    // Outer shoulder chevron blocks (left and right, staggered by half pitch).
    for (const side of [-1, 1]) {
      const ang = a + (side > 0 ? Math.PI / lugs : 0)
      tread.addRadialBox(0.292, side * 0.056, ang, 0.017, 0.04, 0.072, side * 0.28, 0, 0.78, 0.84)
    }
    // Center traction block.
    tread.addRadialBox(0.292, (i % 2 ? 1 : -1) * 0.014, a, 0.016, 0.036, 0.034, 0, 0, 0.82, 0.85)
  }
  const treadGeo = tread.build(false)

  // Alloy rim barrel + 6 sculpted spokes + central hub + 5 lug bolts.
  const rim = new PartBuilder()
  const barrel = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0.16, -0.086),
      new THREE.Vector2(0.177, -0.086),
      new THREE.Vector2(0.177, 0.086),
      new THREE.Vector2(0.16, 0.086),
      new THREE.Vector2(0.16, -0.086)
    ],
    36
  )
  barrel.rotateX(Math.PI / 2)
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2
    for (const side of [-1, 1]) {
      rim.addRadialBox(0.106, side * 0.062, a, 0.125, 0.026, 0.016, 0, side * 0.14, 0.72, 0.85)
    }
  }
  // Hub cap & lug bolts (visible on both faces).
  for (const side of [-1, 1]) {
    rim.addBox(0, 0, side * 0.052, 0.084, 0.084, 0.03, 0, 0, 0, 0.85, 0.85)
    for (let b = 0; b < 5; b++) {
      const a = (b / 5) * Math.PI * 2
      rim.addBox(Math.cos(a) * 0.03, Math.sin(a) * 0.03, side * 0.068, 0.012, 0.012, 0.012)
    }
  }
  const rimSpokesGeo = rim.build(false)

  const rotorGeo = new THREE.CylinderGeometry(0.132, 0.132, 0.024, 28)
  rotorGeo.rotateX(Math.PI / 2)

  // Local tire snow-packing in tread grooves & shoulder, rotating faithfully with the wheel.
  const rad = positionLocal.xy.length()
  const groove = smoothstep(0.265, 0.292, rad).mul(
    smoothstep(0.38, 0.75, mx_noise_float(positionLocal.mul(34)).mul(0.5).add(0.5))
  )
  const rubberMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.86, metalness: 0 })
  rubberMat.colorNode = mix(vec3(0.024, 0.025, 0.028), vec3(0.86, 0.9, 0.95), groove.mul(0.78))
  rubberMat.roughnessNode = mix(float(0.86), float(0.88), groove)

  const rimMat = new THREE.MeshStandardNodeMaterial({ color: '#9ba2ab', roughness: 0.28, metalness: 0.86 })
  const rotorMat = new THREE.MeshStandardNodeMaterial({ color: '#42464d', roughness: 0.45, metalness: 0.75 })

  return {
    parts: [
      { geo: carcassGeo, mat: rubberMat },
      { geo: treadGeo, mat: rubberMat },
      { geo: barrel, mat: rimMat },
      { geo: rimSpokesGeo, mat: rimMat },
      { geo: rotorGeo, mat: rotorMat }
    ]
  }
}

// A boot sole as 4 capsules: [u0, v0, u1, v1, radius], u along the heading, v across, metres (26 cm × 16 cm).
const SOLE: [number, number, number, number, number][] = [
  [0.075, -0.035, 0.075, 0.035, 0.045], // forefoot
  [-0.09, 0.025, 0.07, 0.025, 0.035],
  [-0.09, -0.025, 0.07, -0.025, 0.035], // waist
  [-0.1, -0.02, -0.1, 0.02, 0.045] // heel
]

// A walker crossing the footprints scene along a gentle curve: each boot sole is four capsules (SOLE), planted for
// 60 % of its cycle (pressed `sink` metres into the snow), lifted out and swung forward for the rest. Or a pair of
// wheels rolling through at the same depth. Positions are analytic in time, velocities by finite difference.
export class Walker {
  readonly object = new THREE.Group()
  /** Footprint (or track) centres planted so far, world x, z. */
  readonly prints: [number, number][] = []
  active = false
  private readonly boots: THREE.Group[]
  private readonly wheels: THREE.Group[]
  private readonly x0: number
  private readonly length: number
  private readonly z0: number
  private readonly spec: SceneSpec

  constructor(spec: SceneSpec) {
    this.spec = spec
    const o = spec.origin,
      dx = spec.cellSize
    // From 1.5 m outside the domain to 1.5 m past it: the first steps land outside the simulated snow.
    this.x0 = o[0] - 1.5
    this.length = (spec.resolution[0] - 1) * dx + 3
    this.z0 = o[2] + ((spec.resolution[2] - 1) * dx) / 2
    const bootAssets = createBootAssets()
    const wheelAssets = createWheelAssets()
    const assemble = (parts: { geo: THREE.BufferGeometry; mat: THREE.Material }[]) => {
      const g = new THREE.Group()
      for (const { geo, mat } of parts) {
        const m = new THREE.Mesh(geo, mat)
        m.castShadow = m.receiveShadow = true
        g.add(m)
      }
      return g
    }
    this.boots = [0, 1].map(() => assemble(bootAssets.parts))
    this.wheels = [0, 1].map(() => assemble(wheelAssets.parts))
    for (const g of [...this.boots, ...this.wheels]) this.object.add(g)
  }

  private path(arc: number): { p: [number, number]; t: [number, number] } {
    const x = this.x0 + arc,
      z = this.z0 + 0.35 * Math.sin(arc * 0.5)
    const tz = 0.175 * Math.cos(arc * 0.5),
      l = Math.hypot(1, tz)
    return { p: [x, z], t: [1 / l, tz / l] }
  }

  private top(x: number, z: number) {
    return this.spec.ground(x, z) + this.spec.depth(x, z)
  }

  // Sole centre (bottom of the sole, world) and heading of boot k at time t.
  private boot(
    k: number,
    t: number,
    speed: number,
    sink: number
  ): { c: [number, number, number]; t: [number, number]; target: number; swing: number } {
    const S = 1.3,
      T = S / speed
    const u = t / T + k / 2,
      n = Math.floor(u),
      phi = u - n
    const plant = (m: number) => this.path((m + 0.3 - k / 2) * S)
    const side = (q: { p: [number, number]; t: [number, number] }): [number, number] => [
      q.p[0] - q.t[1] * 0.11 * (k ? -1 : 1),
      q.p[1] + q.t[0] * 0.11 * (k ? -1 : 1)
    ]
    let xz: [number, number],
      heading: [number, number],
      y: number,
      swing = 0
    if (phi < 0.6) {
      const q = plant(n)
      xz = side(q)
      heading = q.t
      y = this.top(xz[0], xz[1]) - sink * smooth(0, 0.1, phi)
    } else {
      const psi = (phi - 0.6) / 0.4,
        a = plant(n),
        b = plant(n + 1),
        f = smooth(0.15, 1, psi)
      const pa = side(a),
        pb = side(b)
      xz = [pa[0] + (pb[0] - pa[0]) * f, pa[1] + (pb[1] - pa[1]) * f]
      heading = [a.t[0] + (b.t[0] - a.t[0]) * f, a.t[1] + (b.t[1] - a.t[1]) * f]
      swing = Math.sin(Math.PI * psi)
      y = this.top(xz[0], xz[1]) - sink * (1 - smooth(0, 0.15, psi)) + 0.048 * swing
    }
    return { c: [xz[0], y, xz[1]], t: heading, target: plant(phi < 0.6 ? n : n + 1).p[0], swing }
  }

  colliders(t: number, kind: 'boots' | 'wheels', speed: number, sink: number): MPMCollider[] {
    const arc = speed * t
    this.active = arc < this.length
    if (!this.active) return []
    const h = 1e-3
    const out: MPMCollider[] = []
    if (kind === 'boots') {
      for (let k = 0; k < 2; k++) {
        const now = this.boot(k, t, speed, sink),
          prev = this.boot(k, t - h, speed, sink)
        // A boot acts only on its way to (or standing on) a print well inside the domain: one planted across a domain
        // wall would push snow into the wall cells, where it freezes.
        const [tx, tz] = now.t
        const m = this.boots[k]
        const visY = Math.max(now.c[1], this.top(now.c[0], now.c[2]) - 0.13)
        m.position.set(now.c[0], visY, now.c[2])
        m.rotation.set(0, -Math.atan2(tz, tx), -0.18 * now.swing)
        m.visible = true
        const o = this.spec.origin,
          end = o[0] + (this.spec.resolution[0] - 1) * this.spec.cellSize
        if (now.target < o[0] + 0.35 || now.target > end - 0.35) continue
        const vel: [number, number, number] = [
          (now.c[0] - prev.c[0]) / h,
          (now.c[1] - prev.c[1]) / h,
          (now.c[2] - prev.c[2]) / h
        ]
        // The sole (heading u, lateral v, metres): a wide forefoot, two rails along a narrower waist, a round heel.
        const at = (u: number, v: number, y: number): [number, number, number] => [
          now.c[0] + tx * u - tz * v,
          y,
          now.c[2] + tz * u + tx * v
        ]
        for (const [u0, v0, u1, v1, r] of SOLE)
          out.push({ a: at(u0, v0, now.c[1] + r), b: at(u1, v1, now.c[1] + r), radius: r, velocity: vel })
        const phi = (t * speed) / 1.3 + k / 2
        if (
          phi - Math.floor(phi) < 0.6 &&
          phi - Math.floor(phi) > 0.1 &&
          !this.prints.some(([x, z]) => Math.hypot(x - now.c[0], z - now.c[2]) < 0.3)
        )
          this.prints.push([now.c[0], now.c[2]])
      }
      for (const w of this.wheels) w.visible = false
    } else {
      const q = this.path(arc),
        R = 0.3
      for (let k = 0; k < 2; k++) {
        const off = k ? -0.75 : 0.75
        const x = q.p[0] - q.t[1] * off,
          z = q.p[1] + q.t[0] * off
        const y = this.top(x, z) - sink + R
        // Rolling: the contact patch is still, so only the vertical motion counts.
        out.push({
          a: [x + q.t[1] * 0.08, y, z - q.t[0] * 0.08],
          b: [x - q.t[1] * 0.08, y, z + q.t[0] * 0.08],
          radius: R,
          velocity: [0, 0, 0]
        })
        const m = this.wheels[k]
        m.position.set(x, y, z)
        m.rotation.set(0, -Math.atan2(q.t[1], q.t[0]), -arc / R)
        m.visible = true
        if (!this.prints.some(([px, pz]) => Math.hypot(px - x, pz - z) < 0.3)) this.prints.push([x, z])
      }
      for (const b of this.boots) b.visible = false
    }
    return out
  }
}

// GPU vs CPU: a tiny scene (a 0.3 m block of packed snow thrown onto a slope, a capsule pressing into it) through one
// substep and 24 on both; the results go to `window.snowCheck` (recorded as
// packages/particles/test/fixtures/mpm-snow-gpu-step.json).
export async function check(renderer: THREE.WebGPURenderer): Promise<string> {
  const slope: [number, number, number] = [0.3, 0.25, 0.1]
  const height = (x: number, z: number) => slope[0] + slope[1] * x + slope[2] * z
  const dt = 1 / 600
  const options: MPMInput = {
    capacity: 512,
    resolution: [16, 16, 16],
    cellSize: 0.1,
    origin: [0, 0, 0],
    friction: 0.8,
    substeps: 1,
    maxSubsteps: 1,
    materials: { snow: { ...SNOW_PRESETS.packed } }
  }
  const emit: MPMEmit = {
    center: [0.8, height(0.95, 0.8) + 0.2, 0.8],
    size: [0.15, 0.15, 0.15],
    velocity: [0.5, -2, 0.3],
    material: 'snow'
  }
  const colliders: MPMCollider[] = [
    { a: [0.7, 1.12, 0.75], b: [0.9, 1.12, 0.85], radius: 0.08, velocity: [0, -1.5, 0] }
  ]
  const runs = []
  const report: string[] = []
  for (const substeps of [1, 24]) {
    const gpu = new MPMSolver(renderer, { ...options, height })
    gpu.emit(emit)
    gpu.setColliders(colliders)
    for (let s = 0; s < substeps; s++) gpu.step(dt)
    const g = await gpu.read()
    gpu.dispose()
    const cpu = new MPMReference(options, height)
    cpu.emit(emit)
    cpu.colliders = colliders
    for (let s = 0; s < substeps; s++) cpu.substep(dt)
    const err = (a: ArrayLike<number>, b: ArrayLike<number>) => {
      let e = 0
      for (let i = 0; i < b.length; i++) e = Math.max(e, Math.abs(a[i] - b[i]))
      return e
    }
    let plastic = 0
    for (let p = 0; p < g.count; p++) if (g.Jp[p] !== 1) plastic++
    report.push(
      `${substeps} substep(s): max |Δ| position ${err(cpu.data.position, g.position).toExponential(2)}, velocity ${err(cpu.data.velocity, g.velocity).toExponential(2)}, ` +
        `F ${err(cpu.data.deformation, g.deformation).toExponential(2)}, Jp ${err(cpu.data.Jp, g.Jp).toExponential(2)} (${plastic} of ${g.count} particles plastic)`
    )
    const ground = Math.min(
      ...Array.from(
        { length: g.count },
        (_, p) =>
          g.position[p * 3 + 1] - groundAt(cpu.heights, 16, 16, 0.1, g.position[p * 3], g.position[p * 3 + 2])[0]
      )
    )
    report.push(`  GPU lowest particle vs ground ${ground.toExponential(2)} m`)
    const f32 = (a: ArrayLike<number>) => Array.from(a, (v) => Number(v.toPrecision(8)))
    runs.push({
      substeps,
      count: g.count,
      position: f32(g.position),
      velocity: f32(g.velocity),
      affine: f32(g.affine),
      deformation: f32(g.deformation),
      Jp: f32(g.Jp)
    })
  }
  const result = { options, slope, emit, colliders, dt, runs }
  Object.assign(window, { snowCheck: result, snowCheckReport: report })
  return `MPM snow: GPU vs CPU reference\n${report.join('\n')}`
}
