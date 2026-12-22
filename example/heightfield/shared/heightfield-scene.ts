import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  dFdx,
  dFdy,
  distance,
  float,
  floor,
  fract,
  fwidth,
  max,
  mix,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalView,
  normalWorld,
  normalize,
  positionView,
  positionWorld,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import { Sky } from 'threejs-sky'
import { Grass } from 'threejs-grass'
import { Scatter, disposeLayers, type ScatterLayer } from 'threejs-scatter'
import { createVegetationLayers, setTreeEnvironment, type VegetationSpecies } from 'threejs-trees'
import type { World, WorldTerrain } from 'threejs-biomes'
import { slopeAt, type HeightFn } from 'threejs-heightfield'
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

// Shared highland valley scene for the threejs-heightfield sandboxes (heightfield.ts and heightfield-r3f.tsx):
// ridged-fBm hills + steep cliff crest at x = 30, surrounding horizon terrain skirt, threejs-sky + PMREM IBL + shadows,
// TSL slope-driven triplanar PBR terrain, a weathered stone masonry arch bridge, a stratified rock outcrop,
// and terrain-projected elevation contours + slope heatmap + surface-aligned ray-hit reticle.

// biome-ignore lint/suspicious/noExplicitAny: TSL node graphs are dynamically typed across scalar/vector nodes
type N = any

/** The sampled square, metres. */
export const SIZE = 200

/** The baked mesh patch size, metres (NaN outside it when sampling meshSource). */
export const PATCH_SIZE = 140

/** Default camera framing showing the rock outcrop, masonry arch bridge, cliff crest, and distant valley sky. */
export const CAMERA_POSITION: [number, number, number] = [-102, 38, 100]
export const CAMERA_TARGET: [number, number, number] = [-5, 3, -12]

const SURVEY_RES = 256
const BRIDGE_CENTER: [number, number] = [-7, -40]
const OUTCROP_CENTER: [number, number] = [-35, 10]
const OUTCROP_ROT_Y = 0.6

// ---------- Deterministic Noise & Highland Terrain ----------

const smooth01 = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))
const smoothstepJS = (a: number, b: number, x: number) => smooth01((x - a) / (b - a))

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function hash3(ix: number, iy: number, iz: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Smooth 2D value noise in [-1, 1]. */
function valueNoise2(x: number, z: number): number {
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const fx = x - ix
  const fz = z - iz
  const ux = fx * fx * (3 - 2 * fx)
  const uz = fz * fz * (3 - 2 * fz)
  const a = hash2(ix, iz)
  const b = hash2(ix + 1, iz)
  const c = hash2(ix, iz + 1)
  const d = hash2(ix + 1, iz + 1)
  return (a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz) * 2 - 1
}

/** Multi-octave 2D fBm in [-1, 1]. */
function fbm2(x: number, z: number, octaves = 4): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise2(x + o * 19.3, z - o * 11.7) * amp
    norm += amp
    x *= 2.03
    z *= 2.03
    amp *= 0.5
  }
  return sum / norm
}

/** Multi-octave 2D ridged multifractal in [0, 1]. */
function ridgedFbm2(x: number, z: number, octaves = 4): number {
  let sum = 0
  let amp = 0.5
  let weight = 1
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(valueNoise2(x + o * 17.1, z - o * 9.3))
    const ridge = n * n * weight
    sum += ridge * amp
    norm += amp
    weight = Math.min(1, Math.max(0.2, n * n * 1.5))
    x *= 2.04
    z *= 2.04
    amp *= 0.48
  }
  return sum / norm
}

/** Smooth 3D value noise in [0, 1]. */
function valueNoise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  const fx = x - ix
  const fy = y - iy
  const fz = z - iz
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const uz = fz * fz * (3 - 2 * fz)
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  return lerp(
    lerp(
      lerp(hash3(ix, iy, iz), hash3(ix + 1, iy, iz), ux),
      lerp(hash3(ix, iy + 1, iz), hash3(ix + 1, iy + 1, iz), ux),
      uy
    ),
    lerp(
      lerp(hash3(ix, iy, iz + 1), hash3(ix + 1, iy, iz + 1), ux),
      lerp(hash3(ix, iy + 1, iz + 1), hash3(ix + 1, iy + 1, iz + 1), ux),
      uy
    ),
    uz
  )
}

function fbm3(x: number, y: number, z: number, octaves = 4): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise3(x + o * 7.3, y - o * 4.1, z + o * 11.9) * amp
    norm += amp
    x *= 2.02
    y *= 2.02
    z *= 2.02
    amp *= 0.5
  }
  return sum / norm
}

function worley3(x: number, y: number, z: number, seed: number): [number, number] {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  let f1 = Infinity
  let f2 = Infinity
  for (let a = -1; a <= 1; a++) {
    for (let b = -1; b <= 1; b++) {
      for (let c = -1; c <= 1; c++) {
        const h = hash3(ix + a + seed, iy + b, iz + c)
        const px = ix + a + h
        const py = iy + b + hash3(ix + a, iy + b + seed, iz + c)
        const pz = iz + c + hash3(ix + a, iy + b, iz + c + seed)
        const d = Math.hypot(px - x, py - y, pz - z)
        if (d < f1) {
          f2 = f1
          f1 = d
        } else if (d < f2) {
          f2 = d
        }
      }
    }
  }
  return [f1, f2]
}

/**
 * Rolling highland valley with multi-octave ridged fBm rock detail, a natural valley swale under the stone
 * arch bridge, and a steep craggy cliff crest along z at x = 30.
 */
export const hills: HeightFn = (x, z) => {
  const macro = 6.4 * Math.sin(x * 0.042) * Math.cos(z * 0.036) + 2.4 * Math.sin((x + 1.8 * z) * 0.085)
  const valleyCenter = -7 + 6.5 * Math.sin((z + 40) * 0.028)
  const valleyDip = -5.6 * Math.exp(-(((x - valleyCenter) / 13) ** 2))
  const ridgeEnv = Math.exp(-(((x - 30) / 11.5) ** 2))
  const ridge = 15.2 * ridgeEnv
  const rock = ridgedFbm2(x * 0.028 + 3.1, z * 0.028 - 1.7, 4)
  const detail = fbm2(x * 0.075 - 2.4, z * 0.075 + 4.8, 3)
  const crags = (1.5 + 4.4 * ridgeEnv) * rock + (0.6 + 1.2 * ridgeEnv) * detail
  return macro + valleyDip + ridge + crags
}

/** Distant mountain skirt seamlessly matching `hills` inside ±100 m and rising to smooth alpine ridges at the horizon. */
export const skirtHeight: HeightFn = (x, z) => {
  const base = hills(x, z)
  const d = Math.max(Math.abs(x), Math.abs(z)) - SIZE / 2
  if (d <= 0) return base
  const blend = smoothstepJS(0, 240, d)
  const far = smoothstepJS(140, 1100, d)
  // Fade out periodic macro sine waves in the far field so distant hills have organic, non-repeating silhouettes.
  const n1 = 1 - Math.abs(valueNoise2(x * 0.0011 + 5.7, z * 0.0011 - 3.4))
  const n2 = 1 - Math.abs(valueNoise2(x * 0.0023 - 1.9, z * 0.0023 + 4.1))
  const ridge = n1 * n1 * 0.65 + n2 * n2 * 0.35
  const mountains = (18 + 94 * far) * ridge + 16 * fbm2(x * 0.0032 - 1.2, z * 0.0032 + 2.9, 3) - 5
  return base * (1 - 0.92 * blend) + blend * mountains
}

function writeGradientNormal(out: Float32Array, idx: number, heightFn: HeightFn, x: number, z: number, eps = 0.25) {
  const hx = (heightFn(x + eps, z) - heightFn(x - eps, z)) / (2 * eps)
  const hz = (heightFn(x, z + eps) - heightFn(x, z - eps)) / (2 * eps)
  const len = Math.hypot(hx, 1, hz) || 1
  out[idx] = -hx / len
  out[idx + 1] = 1 / len
  out[idx + 2] = -hz / len
}

/** The height function as a `size` m square mesh with `segments` quads a side and seamless gradient normals. */
export function surface(size: number, segments: number, heightFn: HeightFn = hills): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2)
  const pos = geo.attributes.position
  const nrm = geo.attributes.normal.array as Float32Array
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    pos.setY(i, heightFn(x, z))
    writeGradientNormal(nrm, i * 3, heightFn, x, z)
  }
  geo.attributes.normal.needsUpdate = true
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

/** Marker colour from slope (rise / run): green flat -> amber mid -> red at 45°+; grey where null. */
export function slopeColor(slope: number | null, out: THREE.Color): THREE.Color {
  return slope === null ? out.set('#8a8a8a') : out.setHSL(0.33 * (1 - Math.min(1, slope)), 0.75, 0.45)
}

/** Counts valid (finite) height samples across an `n × n` grid over `size` m. */
export function countSurveyHits(sample: HeightFn, gridN: number, size = SIZE): number {
  let hits = 0
  for (let j = 0; j < gridN; j++) {
    const z = (j / (gridN - 1) - 0.5) * size
    for (let i = 0; i < gridN; i++) {
      const x = (i / (gridN - 1) - 0.5) * size
      const y = sample(x, z)
      if (y === y) hits++
    }
  }
  return hits
}

// ---------- Horizon Terrain Skirt (Eliminates Floating Slab) ----------

function buildCollarGeometry(outerHalf: number, innerHalf: number, step: number): THREE.BufferGeometry {
  const n = Math.round((outerHalf * 2) / step) + 1
  const pos = new Float32Array(n * n * 3)
  const nrm = new Float32Array(n * n * 3)
  for (let k = 0; k < n; k++) {
    const z = -outerHalf + k * step
    for (let i = 0; i < n; i++) {
      const x = -outerHalf + i * step
      const idx = (k * n + i) * 3
      pos[idx] = x
      pos[idx + 1] = skirtHeight(x, z)
      pos[idx + 2] = z
      writeGradientNormal(nrm, idx, skirtHeight, x, z)
    }
  }
  const indices: number[] = []
  const eps = 1e-4
  for (let k = 0; k < n - 1; k++) {
    const z0 = -outerHalf + k * step
    const z1 = z0 + step
    for (let i = 0; i < n - 1; i++) {
      const x0 = -outerHalf + i * step
      const x1 = x0 + step
      if (x0 >= -innerHalf - eps && x1 <= innerHalf + eps && z0 >= -innerHalf - eps && z1 <= innerHalf + eps) {
        continue
      }
      const a = k * n + i
      indices.push(a, a + n, a + 1, a + 1, a + n, a + n + 1)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3))
  geo.setIndex(indices)
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

function buildRadialHorizonGeometry(
  innerHalf: number,
  outerHalf: number,
  sideSegs: number,
  rings: number
): THREE.BufferGeometry {
  const perRing = sideSegs * 4
  const totalVerts = (rings + 1) * perRing
  const pos = new Float32Array(totalVerts * 3)
  const nrm = new Float32Array(totalVerts * 3)

  for (let r = 0; r <= rings; r++) {
    const t = r / rings
    const h = innerHalf + 1.5 * r + (outerHalf - innerHalf - 1.5 * rings) * t ** 2.4
    const rowBase = r * perRing
    let v = 0
    const write = (x: number, z: number) => {
      const idx = (rowBase + v) * 3
      const edgeFade = smoothstepJS(innerHalf + 20, outerHalf, Math.max(Math.abs(x), Math.abs(z)))
      const y = skirtHeight(x, z) - 7 * edgeFade
      pos[idx] = x
      pos[idx + 1] = y
      pos[idx + 2] = z
      writeGradientNormal(
        nrm,
        idx,
        (sx, sz) =>
          skirtHeight(sx, sz) - 7 * smoothstepJS(innerHalf + 20, outerHalf, Math.max(Math.abs(sx), Math.abs(sz))),
        x,
        z,
        Math.max(0.25, h * 0.004)
      )
      v++
    }
    for (let i = 0; i < sideSegs; i++) write(-h + (2 * h * i) / sideSegs, -h)
    for (let i = 0; i < sideSegs; i++) write(h, -h + (2 * h * i) / sideSegs)
    for (let i = 0; i < sideSegs; i++) write(h - (2 * h * i) / sideSegs, h)
    for (let i = 0; i < sideSegs; i++) write(-h, h - (2 * h * i) / sideSegs)
  }

  const indices = new Uint32Array(rings * perRing * 6)
  let q = 0
  for (let r = 0; r < rings; r++) {
    const cur = r * perRing
    const nxt = (r + 1) * perRing
    for (let i = 0; i < perRing; i++) {
      const iNext = (i + 1) % perRing
      const a = cur + i
      const b = cur + iNext
      const c = nxt + i
      const d = nxt + iNext
      indices[q++] = a
      indices[q++] = b
      indices[q++] = c
      indices[q++] = b
      indices[q++] = d
      indices[q++] = c
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3))
  geo.setIndex(new THREE.BufferAttribute(indices, 1))
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

/** Surrounding terrain skirt (inner `70..100 m` apron for mesh mode + `100..2200 m` mountain basin to the horizon). */
export function createHorizonSkirt(): {
  outerSkirt: THREE.Mesh
  meshApron: THREE.Mesh
  dispose: () => void
} {
  const mat = createTerrainMaterial()
  const outerGeo = buildRadialHorizonGeometry(SIZE / 2, 195, 160, 14)
  const apronGeo = buildCollarGeometry(SIZE / 2, PATCH_SIZE / 2, 1.25)

  const outerSkirt = new THREE.Mesh(outerGeo, mat)
  outerSkirt.name = 'heightfield-outer-skirt'
  outerSkirt.receiveShadow = true
  outerSkirt.castShadow = false

  const meshApron = new THREE.Mesh(apronGeo, mat)
  meshApron.name = 'heightfield-mesh-apron'
  meshApron.receiveShadow = true
  meshApron.castShadow = false

  return {
    outerSkirt,
    meshApron,
    dispose() {
      outerGeo.dispose()
      apronGeo.dispose()
      mat.dispose()
    }
  }
}

// ---------- threejs-sky, PMREM IBL, Directional Sun Shadows, Aerial Haze ----------

export interface HeightfieldEnvironment {
  world: World
  terrain: WorldTerrain
  sky: Sky
  sun: THREE.DirectionalLight
  hemi: THREE.HemisphereLight
  update: (dt?: number) => void
  dispose: () => void
}

/**
 * Physical outdoor atmosphere + spherical globe terrain for WebGPURenderer (WebGPU + `?webgl` compatible):
 * `threejs-sky` atmosphere + clouds in `planet` frame, streaming spherical `WorldTerrain`, PMREM sky-lit environment IBL,
 * directional shadow-casting sun, and aerial haze.
 */
export function createHeightfieldEnvironment(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera?: THREE.Camera
): HeightfieldEnvironment {
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.54
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap

  const world = createGlobeWorld({ flatPad: { radius: 135, falloff: 190, elevation: -4.5 } })
  const activeCamera = camera ?? new THREE.PerspectiveCamera(50, 1, 0.5, 350_000)
  const terrain = createGlobeTerrain(world, activeCamera, scene, { castShadow: false })

  const sky = new Sky({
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
    clouds: { ...DEMO_GLOBE_CLOUDS, coverage: 0.42 },
    lighting: {
      shadows: true,
      lightDistance: 260,
      sunIntensity: 3.8,
      environmentIntensity: 0.36,
      environmentFacesPerFrame: 6,
      fogDensity: 0.00085,
      autoExposure: false
    }
  })
  setGlobeSkySun(sky, 19, 56)

  const sun = sky.sun
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, {
    left: -135,
    right: 135,
    top: 135,
    bottom: -135,
    near: 10,
    far: 650
  })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.06
  sun.shadow.radius = 2.5
  sky.follow(new THREE.Vector3(0, 4, -8))
  sky.update(0)
  syncGlobeTerrain(terrain, world, sky.state.sunDirection)

  const update = (dt = 0) => {
    if (camera instanceof THREE.PerspectiveCamera) {
      updateGlobeClipPlanes(camera, DEMO_GLOBE_PLANET_CENTER, DEMO_GLOBE_RADIUS, 0.5)
    }
    sky.update(dt)
    syncGlobeTerrain(terrain, world, sky.state.sunDirection)
    terrain.update()
  }

  return {
    world,
    terrain,
    sky,
    sun,
    hemi: sky.dayNight.fill,
    update,
    dispose() {
      terrain.dispose()
      sky.dispose()
      scene.environment = null
      scene.fog = null
    }
  }
}

// ---------- Survey Overlay State (Contours + Slope Heatmap + Ray Reticle) ----------

function createSurveyUniforms() {
  return {
    showContours: uniform(1),
    showHeatmap: uniform(1),
    hitPos: uniform(new THREE.Vector3()),
    hitActive: uniform(0)
  }
}

type SurveyUniforms = ReturnType<typeof createSurveyUniforms>

export interface SurveyState {
  texture: THREE.DataTexture
  showContours: SurveyUniforms['showContours']
  showHeatmap: SurveyUniforms['showHeatmap']
  hitPos: SurveyUniforms['hitPos']
  hitActive: SurveyUniforms['hitActive']
  updateSurvey: (sample: HeightFn, slopeE: number) => void
  updateHit: (hit: THREE.Vector3 | null) => void
  dispose: () => void
}

/** Shared GPU survey texture (`R = height`, `G = slope`, `B = valid mask`) and live TSL uniforms. */
export function createSurveyState(): SurveyState {
  const data = new Uint16Array(SURVEY_RES * SURVEY_RES * 4)
  const tex = new THREE.DataTexture(data, SURVEY_RES, SURVEY_RES, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true

  const { showContours, showHeatmap, hitPos, hitActive } = createSurveyUniforms()

  const heights = new Float32Array(SURVEY_RES * SURVEY_RES)
  const slopes = new Float32Array(SURVEY_RES * SURVEY_RES)
  const valid = new Uint8Array(SURVEY_RES * SURVEY_RES)

  const updateSurvey = (sample: HeightFn, slopeE: number) => {
    const toHalf = THREE.DataUtils.toHalfFloat
    for (let j = 0; j < SURVEY_RES; j++) {
      const z = ((j + 0.5) / SURVEY_RES - 0.5) * SIZE
      for (let i = 0; i < SURVEY_RES; i++) {
        const x = ((i + 0.5) / SURVEY_RES - 0.5) * SIZE
        const k = j * SURVEY_RES + i
        const y = sample(x, z)
        if (y === y) {
          const s = slopeAt(sample, x, z, slopeE)
          heights[k] = Math.max(-500, Math.min(500, y))
          slopes[k] = Number.isFinite(s) ? Math.min(50, Math.max(0, s)) : 0
          valid[k] = 1
        } else {
          heights[k] = 0
          slopes[k] = 0
          valid[k] = 0
        }
      }
    }
    // 1-texel neighbor dilation of height/slope across invalid boundaries prevents false LinearFilter ramps at edges.
    for (let j = 0; j < SURVEY_RES; j++) {
      for (let i = 0; i < SURVEY_RES; i++) {
        const k = j * SURVEY_RES + i
        let h = heights[k]
        let s = slopes[k]
        const v = valid[k]
        if (!v) {
          let sumH = 0
          let sumS = 0
          let count = 0
          for (const [di, dj] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1]
          ]) {
            const ii = i + di
            const jj = j + dj
            if (ii < 0 || jj < 0 || ii >= SURVEY_RES || jj >= SURVEY_RES) continue
            const nk = jj * SURVEY_RES + ii
            if (valid[nk]) {
              sumH += heights[nk]
              sumS += slopes[nk]
              count++
            }
          }
          if (count > 0) {
            h = sumH / count
            s = sumS / count
          }
        }
        data[k * 4] = toHalf(h)
        data[k * 4 + 1] = toHalf(s)
        data[k * 4 + 2] = toHalf(v)
        data[k * 4 + 3] = toHalf(1)
      }
    }
    tex.needsUpdate = true
  }

  const updateHit = (hit: THREE.Vector3 | null) => {
    if (hit) {
      hitPos.value.copy(hit)
      hitActive.value = 1
    } else {
      hitActive.value = 0
    }
  }

  return {
    texture: tex,
    showContours,
    showHeatmap,
    hitPos,
    hitActive,
    updateSurvey,
    updateHit,
    dispose: () => tex.dispose()
  }
}

// ---------- TSL Triplanar PBR Materials & Projected Survey Overlay ----------

function perturbNormal(height: N, scale: N): N {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const n = normalView
  const r1 = sy.cross(n)
  const r2 = n.cross(sx)
  const det = sx.dot(r1)
  const dh = vec2(dFdx(height), dFdy(height)).mul(scale)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  return det.abs().max(1e-6).mul(n).sub(grad).normalize()
}

function triplanarWeights(n: N): N {
  const a = (abs(n) as N).pow(4.0)
  return a.div(a.x.add(a.y).add(a.z).add(1e-5))
}

function triplanarNoise(p: N, w: N, scale: number): N {
  const nx = mx_noise_float(p.yz.mul(scale))
  const ny = mx_noise_float(p.xz.mul(scale))
  const nz = mx_noise_float(p.xy.mul(scale))
  return nx.mul(w.x).add(ny.mul(w.y)).add(nz.mul(w.z))
}

function triplanarWorley(p: N, w: N, scale: number): N {
  const cx = mx_worley_noise_vec2(p.yz.mul(scale))
  const cy = mx_worley_noise_vec2(p.xz.mul(scale))
  const cz = mx_worley_noise_vec2(p.xy.mul(scale))
  return cx.mul(w.x).add(cy.mul(w.y)).add(cz.mul(w.z))
}

function stoneCourses(uCoord: N, vCoord: N, w: number, h: number, joint: number): { joint: N; cell: N; fade: N } {
  const row = floor(vCoord.div(h))
  const rowOdd = step(0.5, fract(row.mul(0.5)))
  const x = uCoord.div(w).add(rowOdd.mul(0.5))
  const col = floor(x)
  const fu = abs(fract(x).sub(0.5).mul(w))
  const fv = abs(fract(vCoord.div(h)).sub(0.5).mul(h))
  const aau = fwidth(uCoord).add(1e-4)
  const aav = fwidth(vCoord).add(1e-4)
  const jU = smoothstep(float(w * 0.5 - joint).sub(aau), float(w * 0.5 - joint).add(aau), fu)
  const jV = smoothstep(float(h * 0.5 - joint).sub(aav), float(h * 0.5 - joint).add(aav), fv)
  const jointMask = max(jU, jV)
  const fade = float(1).sub(smoothstep(0.15, 0.55, fwidth(vCoord).div(h)))
  const cell = fract(sin(col.mul(127.1).add(row.mul(311.7))).mul(43758.5453))
  return { joint: jointMask.mul(fade), cell, fade }
}

/** Projects translucent slope heatmap, 2 m / 10 m elevation contours, boundary frame, and ray-hit reticle onto surfaces. */
function applySurveyOverlay(baseColor: N, material: THREE.MeshStandardNodeMaterial, survey?: SurveyState): void {
  if (!survey) {
    material.colorNode = baseColor
    return
  }
  const p = positionWorld
  const n = normalize(normalWorld)
  const uv = p.xz.div(SIZE).add(0.5)
  const inRect = step(0.0, uv.x).mul(step(uv.x, 1.0)).mul(step(0.0, uv.y)).mul(step(uv.y, 1.0))
  const sampleVal = texture(survey.texture, clamp(uv, 0.001, 0.999))
  const slopeVal = sampleVal.g
  const validMask = sampleVal.b
  const active = smoothstep(0.35, 0.65, validMask).mul(inRect)

  // Keep heatmap off sheer vertical bridge/rock walls (> ~65 deg) so masonry blocks & strata remain sharp.
  const nonVertical = smoothstep(0.16, 0.42, clamp(n.y, 0.0, 1.0))

  // Translucent cartographic slope heatmap: green flat -> amber mid -> terracotta/crimson steep (>= 45 deg).
  const t = clamp(slopeVal, 0.0, 1.0)
  const flatCol = vec3(0.08, 0.28, 0.14)
  const midCol = vec3(0.58, 0.42, 0.09)
  const steepCol = vec3(0.56, 0.12, 0.08)
  const heatCol = mix(mix(flatCol, midCol, smoothstep(0.05, 0.48, t)), steepCol, smoothstep(0.45, 0.95, t))
  let color = mix(baseColor, heatCol, active.mul(nonVertical).mul(survey.showHeatmap).mul(0.24))

  // Antialiased elevation contours (2 m minor + 10 m major index contours).
  const elev2 = p.y.div(2.0)
  const minorDist = abs(fract(elev2.sub(0.5)).sub(0.5)).div(max(fwidth(elev2), 1e-4))
  const minorFade = float(1).sub(smoothstep(0.35, 0.85, fwidth(elev2)))
  const minorLine = float(1)
    .sub(smoothstep(0.4, 1.25, minorDist))
    .mul(minorFade)

  const majorCoord = p.y.div(10.0)
  const majorDist = abs(fract(majorCoord.sub(0.5)).sub(0.5)).div(max(fwidth(majorCoord), 1e-4))
  const majorFade = float(1).sub(smoothstep(0.45, 1.0, fwidth(majorCoord)))
  const majorLine = float(1)
    .sub(smoothstep(0.6, 1.6, majorDist))
    .mul(majorFade)
  const majorHalo = float(1)
    .sub(smoothstep(1.1, 2.3, majorDist))
    .mul(majorFade)

  const contourMask = active.mul(nonVertical).mul(survey.showContours)
  color = mix(color, vec3(0.85, 0.84, 0.76), minorLine.mul(contourMask).mul(0.2))
  color = mix(color, vec3(0.05, 0.05, 0.04), majorHalo.mul(contourMask).mul(0.28))
  color = mix(color, vec3(0.95, 0.9, 0.74), majorLine.mul(contourMask).mul(0.52))

  // Dashed surveyor boundary frame where baked mesh coverage drops off to NaN.
  const boundary = smoothstep(0.05, 0.35, validMask)
    .mul(smoothstep(0.95, 0.65, validMask))
    .mul(inRect)
  const dashCoord = p.x.add(p.z).mul(0.4)
  const dash = step(0.38, fract(dashCoord))
  color = mix(
    color,
    vec3(0.85, 0.58, 0.18),
    boundary.mul(dash).mul(survey.showContours.max(survey.showHeatmap)).mul(0.65)
  )

  // Surface-projected ray-hit survey reticle (concentric rings + cardinal crosshairs).
  const deltaXZ = p.xz.sub(survey.hitPos.xz)
  const dXZ = deltaXZ.length()
  const vertGate = float(1).sub(smoothstep(1.4, 3.2, abs(p.y.sub(survey.hitPos.y))))
  const aaD = max(fwidth(dXZ), 0.03)
  const outerRing = float(1).sub(smoothstep(0.05, aaD.add(0.14), abs(dXZ.sub(2.4))))
  const innerRing = float(1).sub(smoothstep(0.04, aaD.add(0.1), abs(dXZ.sub(0.75))))
  const crossBand = max(
    float(1).sub(smoothstep(0.04, aaD.add(0.1), abs(deltaXZ.x))),
    float(1).sub(smoothstep(0.04, aaD.add(0.1), abs(deltaXZ.y)))
  )
  const crossSpan = smoothstep(0.9, 1.1, dXZ).mul(float(1).sub(smoothstep(2.7, 2.95, dXZ)))
  const reticle = clamp(outerRing.add(innerRing).add(crossBand.mul(crossSpan)), 0.0, 1.0)
    .mul(vertGate)
    .mul(survey.hitActive)

  const reticleCol = vec3(1.0, 0.48, 0.1)
  material.colorNode = mix(color, reticleCol, reticle.mul(0.85))
  material.emissiveNode = reticleCol.mul(reticle.mul(0.65))
}

function buildStratifiedRockColor(p: N, n: N, w: N): { color: N; bump: N; roughness: N } {
  const macro = mx_noise_float(p.mul(0.045))
  const strataWarp = mx_noise_float(p.mul(0.085))
    .mul(2.8)
    .add(mx_noise_float(p.mul(0.32)).mul(0.65))
  const strataPos = p.y.mul(1.15).add(strataWarp)
  const bandA = sin(strataPos.mul(2.4)).mul(0.5).add(0.5)
  const bandB = sin(strataPos.mul(6.7).add(1.3)).mul(0.5).add(0.5)
  const strata = mix(bandA, bandB, 0.35)

  const worley = triplanarWorley(p, w, 0.42)
  const crack = float(1).sub(smoothstep(0.0, 0.14, worley.y.sub(worley.x)))
  const grain = triplanarNoise(p, w, 2.2)
  const grit = triplanarNoise(p, w, 8.5)

  // Physically calibrated linear PBR rock albedos.
  const buffRock = vec3(0.22, 0.19, 0.155)
  const slateRock = vec3(0.095, 0.102, 0.112)
  const ironRock = vec3(0.17, 0.125, 0.085)

  let rockCol = mix(slateRock, buffRock, strata)
  rockCol = mix(rockCol, ironRock, smoothstep(0.15, 0.65, macro).mul(0.45))
  rockCol = rockCol.mul(float(1).add(grain.mul(0.22)).add(grit.mul(0.1)))
  rockCol = mix(rockCol, vec3(0.035, 0.033, 0.03), crack.mul(0.68))

  // Highland lichen & moss on sheltered upper ledges.
  const up = clamp(n.y, 0.0, 1.0)
  const mossNoise = mx_noise_float(p.mul(0.18).add(3.7))
  const ledgeMoss = smoothstep(0.68, 0.9, up)
    .mul(smoothstep(0.02, 0.38, mossNoise))
    .mul(0.55)
  rockCol = mix(rockCol, vec3(0.075, 0.105, 0.035), ledgeMoss)

  const bump = strata.mul(0.45).add(grain.mul(0.35)).add(grit.mul(0.2)).sub(crack.mul(0.6))
  const roughness = clamp(mix(float(0.72), float(0.93), crack.max(ledgeMoss)).sub(strata.mul(0.08)), 0.5, 0.96)
  return { color: rockCol, bump, roughness }
}

/** TSL slope-driven triplanar PBR terrain: meadow flats, damp hollows, scree transition, stratified cliffs. */
export function createTerrainMaterial(survey?: SurveyState): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial()
  const p = positionWorld
  const n = normalize(normalWorld)
  const w = triplanarWeights(n)
  const up = clamp(n.y, 0.0, 1.0)

  const macro = mx_noise_float(p.mul(0.032))
  const mid = mx_noise_float(p.mul(0.14))
  const turf = triplanarNoise(p, w, 2.8)
  const fine = triplanarNoise(p, w, 9.0)

  // Meadow flats: physically calibrated linear greens and dry golden highland fescue.
  const lushMeadow = vec3(0.065, 0.11, 0.032)
  const sunlitMeadow = vec3(0.115, 0.145, 0.045)
  const dryFescue = vec3(0.185, 0.15, 0.065)
  let meadow = mix(lushMeadow, sunlitMeadow, smoothstep(-0.2, 0.35, macro))
  meadow = mix(meadow, dryFescue, smoothstep(0.15, 0.55, mid.add(macro.mul(0.35))).mul(0.6))
  meadow = meadow.mul(float(1).add(turf.mul(0.22)).add(fine.mul(0.1)))

  // Damp hollows: low elevation + gentle slope collects moisture and rich dark peat/sedge.
  const dampFactor = smoothstep(0.0, -5.6, p.y.add(macro.mul(2.1))).mul(smoothstep(0.66, 0.88, up))
  const dampCol = mix(vec3(0.04, 0.055, 0.024), vec3(0.068, 0.05, 0.03), smoothstep(-0.3, 0.3, mid))
  const flatGround = mix(meadow, dampCol, dampFactor.mul(0.85))

  // Scree & heather collar transitioning between meadow flats and steep cliff rock.
  const screeCol = vec3(0.135, 0.115, 0.085).mul(float(1).add(fine.mul(0.22)).add(turf.mul(0.16)))
  const rock = buildStratifiedRockColor(p, n, w)

  const screeMask = smoothstep(0.84, 0.66, up.add(macro.mul(0.06)))
  const cliffMask = smoothstep(0.7, 0.52, up.add(macro.mul(0.05)))
  const baseColor = mix(mix(flatGround, screeCol, screeMask), rock.color, cliffMask)

  const bumpFade = smoothstep(260.0, 26.0, distance(p, cameraPosition))
  const groundBump = turf.mul(0.42).add(fine.mul(0.22))
  const combinedBump = mix(groundBump, rock.bump, cliffMask)

  const meadowRough = mix(float(0.86), float(0.95), turf.mul(0.5).add(0.5))
  const dampRough = float(0.44)
  const flatRough = mix(meadowRough, dampRough, dampFactor.mul(0.85))
  material.roughnessNode = clamp(mix(flatRough, rock.roughness, cliffMask), 0.38, 0.98)
  material.metalnessNode = float(0.0)
  material.normalNode = perturbNormal(combinedBump, bumpFade.mul(mix(float(0.045), float(0.12), cliffMask)))

  applySurveyOverlay(baseColor, material, survey)
  return material
}

/** TSL triplanar stratified rock outcrop PBR material (blends vertex AO + geological striations). */
export function createOutcropMaterial(survey?: SurveyState): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial()
  const p = positionWorld
  const n = normalize(normalWorld)
  const w = triplanarWeights(n)
  const vCol = attribute('color', 'vec3')
  const rock = buildStratifiedRockColor(p, n, w)
  const baseColor = rock.color.mul(vCol)

  const bumpFade = smoothstep(260.0, 22.0, distance(p, cameraPosition))
  material.roughnessNode = rock.roughness
  material.metalnessNode = float(0.0)
  material.normalNode = perturbNormal(rock.bump, bumpFade.mul(0.13))
  applySurveyOverlay(baseColor, material, survey)
  return material
}

/** TSL weathered stone masonry PBR material for the arch bridge (triplanar running-bond courses + moss + dampness). */
export function createMasonryMaterial(survey?: SurveyState): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial()
  const p = positionWorld
  const n = normalize(normalWorld)
  const w = triplanarWeights(n)
  const vCol = attribute('color', 'vec3')

  const cx = stoneCourses(p.z, p.y, 1.05, 0.48, 0.032)
  const cz = stoneCourses(p.x, p.y, 1.05, 0.48, 0.032)
  const cy = stoneCourses(p.x, p.z, 0.56, 0.42, 0.024)

  const joint = cx.joint.mul(w.x).add(cz.joint.mul(w.z)).add(cy.joint.mul(w.y))
  const cell = cx.cell.mul(w.x).add(cz.cell.mul(w.z)).add(cy.cell.mul(w.y))
  const stoneGrain = triplanarNoise(p, w, 3.6)
  const finePitting = triplanarNoise(p, w, 12.0)
  const grime = mx_noise_float(p.mul(0.24))

  // Physically calibrated weathered highland sandstone & granite ashlar albedos.
  const warmStone = vec3(0.24, 0.21, 0.165)
  const coolStone = vec3(0.155, 0.15, 0.135)
  const mortarCol = vec3(0.065, 0.06, 0.052)

  let stoneCol = mix(coolStone, warmStone, cell)
  stoneCol = stoneCol.mul(float(0.9).add(stoneGrain.mul(0.18)).add(finePitting.mul(0.08)))
  stoneCol = stoneCol.mul(float(1).sub(smoothstep(0.05, 0.58, grime).mul(0.22)))
  stoneCol = mix(stoneCol, mortarCol, joint.mul(0.75))

  // Creeping moss on upward parapets/copings and dampness near the hollow floor.
  const up = clamp(n.y, 0.0, 1.0)
  const mossMask = smoothstep(0.66, 0.92, up)
    .mul(smoothstep(0.08, 0.45, mx_noise_float(p.mul(0.35))))
    .mul(0.5)
  stoneCol = mix(stoneCol, vec3(0.07, 0.105, 0.032), mossMask)

  const baseColor = stoneCol.mul(vCol)
  const bumpFade = smoothstep(240.0, 20.0, distance(p, cameraPosition))
  const bump = stoneGrain.mul(0.35).add(finePitting.mul(0.2)).sub(joint.mul(0.7))

  material.roughnessNode = clamp(mix(float(0.75), float(0.95), joint.max(mossMask)), 0.55, 0.97)
  material.metalnessNode = float(0.0)
  material.normalNode = perturbNormal(bump, bumpFade.mul(0.1))
  applySurveyOverlay(baseColor, material, survey)
  return material
}

/** Translucent heightfield survey ghost material when `showSource = false`. */
export function createSurveyOverlayMaterial(survey: SurveyState): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({
    roughness: 0.72,
    metalness: 0.0,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide
  })
  applySurveyOverlay(vec3(0.14, 0.16, 0.15), material, survey)
  return material
}

/** Builds a triangle mesh directly from a HeightFn (skipping NaN cells) for inspecting the baked heightfield. */
export function createSurveyMeshGeometry(sample: HeightFn, size = SIZE, segments = 160): THREE.BufferGeometry {
  const n = segments + 1
  const pos = new Float32Array(n * n * 3)
  const valid = new Uint8Array(n * n)
  for (let j = 0; j < n; j++) {
    const z = (j / segments - 0.5) * size
    for (let i = 0; i < n; i++) {
      const x = (i / segments - 0.5) * size
      const k = j * n + i
      const y = sample(x, z)
      if (y === y) {
        pos[k * 3] = x
        pos[k * 3 + 1] = y + 0.04
        pos[k * 3 + 2] = z
        valid[k] = 1
      }
    }
  }
  const indices: number[] = []
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * n + i
      const b = a + 1
      const c = a + n
      const d = c + 1
      if (valid[a] && valid[c] && valid[b]) indices.push(a, c, b)
      if (valid[b] && valid[c] && valid[d]) indices.push(b, c, d)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

// ---------- Procedural Geometry Builders (Masonry Arch Bridge + Rock Outcrop) ----------

interface GeometryBuilder {
  positions: number[]
  normals: number[]
  colors: number[]
  indices: number[]
}

function createBuilder(): GeometryBuilder {
  return { positions: [], normals: [], colors: [], indices: [] }
}

function pushVertex(
  b: GeometryBuilder,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  r: number,
  g: number,
  bl: number
): number {
  const idx = b.positions.length / 3
  b.positions.push(x, y, z)
  b.normals.push(nx, ny, nz)
  b.colors.push(r, g, bl)
  return idx
}

function pushQuad(
  b: GeometryBuilder,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  c0: [number, number, number],
  c1 = c0,
  c2 = c0,
  c3 = c0
) {
  const e1x = p1[0] - p0[0]
  const e1y = p1[1] - p0[1]
  const e1z = p1[2] - p0[2]
  const e2x = p2[0] - p0[0]
  const e2y = p2[1] - p0[1]
  const e2z = p2[2] - p0[2]
  let nx = e1y * e2z - e1z * e2y
  let ny = e1z * e2x - e1x * e2z
  let nz = e1x * e2y - e1y * e2x
  const len = Math.hypot(nx, ny, nz) || 1
  nx /= len
  ny /= len
  nz /= len
  const i0 = pushVertex(b, p0[0], p0[1], p0[2], nx, ny, nz, c0[0], c0[1], c0[2])
  const i1 = pushVertex(b, p1[0], p1[1], p1[2], nx, ny, nz, c1[0], c1[1], c1[2])
  const i2 = pushVertex(b, p2[0], p2[1], p2[2], nx, ny, nz, c2[0], c2[1], c2[2])
  const i3 = pushVertex(b, p3[0], p3[1], p3[2], nx, ny, nz, c3[0], c3[1], c3[2])
  b.indices.push(i0, i1, i2, i0, i2, i3)
}

function addPrism(
  b: GeometryBuilder,
  ptsBot: [number, number, number][],
  ptsTop: [number, number, number][],
  colorTop: [number, number, number],
  colorBot: [number, number, number]
) {
  const [b0, b1, b2, b3] = ptsBot
  const [t0, t1, t2, t3] = ptsTop
  pushQuad(b, t0, t1, t2, t3, colorTop)
  pushQuad(b, b3, b2, b1, b0, colorBot)
  pushQuad(b, b0, b1, t1, t0, colorBot, colorBot, colorTop, colorTop)
  pushQuad(b, b1, b2, t2, t1, colorBot, colorBot, colorTop, colorTop)
  pushQuad(b, b2, b3, t3, t2, colorBot, colorBot, colorTop, colorTop)
  pushQuad(b, b3, b0, t0, t3, colorBot, colorBot, colorTop, colorTop)
}

function addBox(
  b: GeometryBuilder,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  colorTop: [number, number, number],
  colorBot = colorTop
) {
  addPrism(
    b,
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y0, z0],
      [x0, y0, z0]
    ],
    [
      [x0, y1, z1],
      [x1, y1, z1],
      [x1, y1, z0],
      [x0, y1, z0]
    ],
    colorTop,
    colorBot
  )
}

function finalizeGeometry(b: GeometryBuilder): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.normals, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(b.colors, 3))
  geo.setIndex(b.indices)
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

/**
 * Weathered highland packhorse stone masonry arch bridge at `(-7, 0, -40)` anchored smoothly to both banks:
 * vaulted arch barrel, individual tapered voussoirs + keystone, battered cutwater piers,
 * flared wing walls, string-course moldings, parapets with coping slabs, and a cambered cobbled deck.
 */
export function createStoneArchBridge(survey?: SurveyState): {
  group: THREE.Group
  dispose: () => void
} {
  const [cx, cz] = BRIDGE_CENTER
  const halfSpan = 9.0
  const halfLen = 19.5
  const halfW = 3.55

  const groundL = hills(cx - halfLen, cz)
  const groundR = hills(cx + halfLen, cz)
  const groundC = hills(cx, cz)
  const minGround = Math.min(groundL, groundR, groundC) - 6.0
  const leftEndY = groundL + 0.3
  const rightEndY = groundR + 0.35
  const deckCrown = Math.max(leftEndY, rightEndY) + 3.5

  // Smooth asymmetric highland packhorse arch profile meeting both bank heights cleanly.
  const deckY = (lx: number) => {
    const u = (lx + halfLen) / (2 * halfLen) // 0 at left end, 1 at right end
    const endSlope = leftEndY * (1 - u) + rightEndY * u
    const hump = Math.sin(Math.PI * u) ** 1.45
    const midLift = deckCrown - (leftEndY + rightEndY) * 0.5
    return endSlope + Math.max(0, midLift) * hump
  }

  const springY = groundC - 0.15
  const crownIntrados = deckCrown - 1.25
  const archRy = Math.max(4.4, crownIntrados - springY)

  const masonry = createBuilder()
  const rand = mulberry32(4109)

  // 1. Vaulted arch barrel & spandrel walls over [-halfSpan, +halfSpan].
  const archSegs = 28
  const spandrelTop: [number, number, number] = [0.95, 0.94, 0.91]
  const spandrelBot: [number, number, number] = [0.58, 0.56, 0.54]
  const vaultColor: [number, number, number] = [0.46, 0.45, 0.43]

  for (let i = 0; i < archSegs; i++) {
    const a0 = Math.PI * (1 - i / archSegs)
    const a1 = Math.PI * (1 - (i + 1) / archSegs)
    const x0 = Math.cos(a0) * halfSpan
    const y0 = springY + Math.sin(a0) * archRy
    const x1 = Math.cos(a1) * halfSpan
    const y1 = springY + Math.sin(a1) * archRy
    const d0 = deckY(x0) - 0.12
    const d1 = deckY(x1) - 0.12

    pushQuad(masonry, [x0, y0, -halfW], [x1, y1, -halfW], [x1, y1, halfW], [x0, y0, halfW], vaultColor)
    pushQuad(
      masonry,
      [x0, y0, halfW],
      [x1, y1, halfW],
      [x1, d1, halfW],
      [x0, d0, halfW],
      spandrelBot,
      spandrelBot,
      spandrelTop,
      spandrelTop
    )
    pushQuad(
      masonry,
      [x1, y1, -halfW],
      [x0, y0, -halfW],
      [x0, d0, -halfW],
      [x1, d1, -halfW],
      spandrelBot,
      spandrelBot,
      spandrelTop,
      spandrelTop
    )
  }

  // 2. Individual tapered voussoir arch ring stones + protruding keystone on both facades.
  const numVoussoirs = 23
  for (let i = 0; i < numVoussoirs; i++) {
    const isKey = i === Math.floor(numVoussoirs / 2)
    const a0 = Math.PI * (1 - i / numVoussoirs)
    const a1 = Math.PI * (1 - (i + 1) / numVoussoirs)
    const ringH = isKey ? 1.24 : 0.92 + (rand() - 0.5) * 0.08
    const outZ = isKey ? 0.24 : 0.14
    const ix0 = Math.cos(a0) * (halfSpan - 0.05)
    const iy0 = springY + Math.sin(a0) * (archRy - 0.05)
    const ix1 = Math.cos(a1) * (halfSpan - 0.05)
    const iy1 = springY + Math.sin(a1) * (archRy - 0.05)
    const ox0 = Math.cos(a0) * (halfSpan + ringH)
    const oy0 = springY + Math.sin(a0) * (archRy + ringH)
    const ox1 = Math.cos(a1) * (halfSpan + ringH)
    const oy1 = springY + Math.sin(a1) * (archRy + ringH)

    const tone = isKey ? 1.05 : 0.85 + (i % 2) * 0.09 + (rand() - 0.5) * 0.06
    const col: [number, number, number] = [tone, tone * 0.98, tone * 0.94]
    const darkCol: [number, number, number] = [tone * 0.72, tone * 0.71, tone * 0.69]
    for (const sgn of [1, -1]) {
      const zIn = sgn * (halfW - 0.05)
      const zOut = sgn * (halfW + outZ)
      const zA = sgn > 0 ? zIn : zOut
      const zB = sgn > 0 ? zOut : zIn
      addPrism(
        masonry,
        [
          [ix0, iy0, zB],
          [ix1, iy1, zB],
          [ix1, iy1, zA],
          [ix0, iy0, zA]
        ],
        [
          [ox0, oy0, zB],
          [ox1, oy1, zB],
          [ox1, oy1, zA],
          [ox0, oy0, zA]
        ],
        col,
        darkCol
      )
    }
  }

  // 3. Battered main piers, cutwater plinths, abutment causeways, and flared wing walls.
  for (const sgn of [-1, 1]) {
    const xInner = sgn * halfSpan
    const xPierOut = sgn * (halfSpan + 3.0)
    const xAbutEnd = sgn * halfLen
    const xMin = Math.min(xInner, xPierOut)
    const xMax = Math.max(xInner, xPierOut)
    const pierTop = Math.max(deckY(xInner), deckY(xPierOut)) - 0.12

    addBox(masonry, xMin, xMax, minGround, pierTop, -halfW, halfW, spandrelTop, spandrelBot)
    addBox(
      masonry,
      xMin - 0.24,
      xMax + 0.24,
      minGround,
      springY + 0.7,
      -(halfW + 0.48),
      halfW + 0.48,
      [0.72, 0.71, 0.68],
      [0.48, 0.47, 0.45]
    )
    addBox(
      masonry,
      xMin + 0.45,
      xMax - 0.45,
      springY + 0.7,
      pierTop + 1.0,
      -(halfW + 0.36),
      halfW + 0.36,
      [0.94, 0.93, 0.89],
      [0.64, 0.63, 0.6]
    )

    const abMin = Math.min(xPierOut, xAbutEnd)
    const abMax = Math.max(xPierOut, xAbutEnd)
    const abSegs = 6
    for (let k = 0; k < abSegs; k++) {
      const lx0 = abMin + ((abMax - abMin) * k) / abSegs
      const lx1 = abMin + ((abMax - abMin) * (k + 1)) / abSegs
      const dy0 = deckY(lx0) - 0.12
      const dy1 = deckY(lx1) - 0.12
      const f0 = Math.max(0, (Math.abs(lx0) - (halfSpan + 3.0)) / (halfLen - halfSpan - 3.0))
      const f1 = Math.max(0, (Math.abs(lx1) - (halfSpan + 3.0)) / (halfLen - halfSpan - 3.0))
      const w0 = halfW + f0 * 0.9
      const w1 = halfW + f1 * 0.9
      addPrism(
        masonry,
        [
          [lx0, minGround, w0],
          [lx1, minGround, w1],
          [lx1, minGround, -w1],
          [lx0, minGround, -w0]
        ],
        [
          [lx0, dy0, w0],
          [lx1, dy1, w1],
          [lx1, dy1, -w1],
          [lx0, dy0, -w0]
        ],
        spandrelTop,
        spandrelBot
      )
    }
  }

  // 4. String-course cornice moldings, parapet walls, coping stones, and end pilasters.
  const paraSegs = 26
  for (let i = 0; i < paraSegs; i++) {
    const lx0 = -halfLen + (2 * halfLen * i) / paraSegs
    const lx1 = -halfLen + (2 * halfLen * (i + 1)) / paraSegs
    const dy0 = deckY(lx0)
    const dy1 = deckY(lx1)
    const copingJit = (rand() - 0.5) * 0.025
    const stoneTone = 0.88 + (rand() - 0.5) * 0.12
    const cTop: [number, number, number] = [stoneTone, stoneTone * 0.98, stoneTone * 0.94]
    const cBot: [number, number, number] = [stoneTone * 0.78, stoneTone * 0.77, stoneTone * 0.74]

    for (const sgn of [-1, 1]) {
      const zMid = sgn * (halfW - 0.24)
      const zCornOut = sgn * (halfW + 0.18)
      const zCornIn = sgn * (halfW - 0.45)
      addPrism(
        masonry,
        [
          [lx0, dy0 - 0.22, Math.max(zCornIn, zCornOut)],
          [lx1, dy1 - 0.22, Math.max(zCornIn, zCornOut)],
          [lx1, dy1 - 0.22, Math.min(zCornIn, zCornOut)],
          [lx0, dy0 - 0.22, Math.min(zCornIn, zCornOut)]
        ],
        [
          [lx0, dy0 - 0.04, Math.max(zCornIn, zCornOut)],
          [lx1, dy1 - 0.04, Math.max(zCornIn, zCornOut)],
          [lx1, dy1 - 0.04, Math.min(zCornIn, zCornOut)],
          [lx0, dy0 - 0.04, Math.min(zCornIn, zCornOut)]
        ],
        cTop,
        cBot
      )
      addPrism(
        masonry,
        [
          [lx0, dy0 - 0.04, zMid + 0.24],
          [lx1, dy1 - 0.04, zMid + 0.24],
          [lx1, dy1 - 0.04, zMid - 0.24],
          [lx0, dy0 - 0.04, zMid - 0.24]
        ],
        [
          [lx0, dy0 + 0.84, zMid + 0.24],
          [lx1, dy1 + 0.84, zMid + 0.24],
          [lx1, dy1 + 0.84, zMid - 0.24],
          [lx0, dy0 + 0.84, zMid - 0.24]
        ],
        cTop,
        cBot
      )
      addPrism(
        masonry,
        [
          [lx0 + 0.03, dy0 + 0.84, zMid + 0.3],
          [lx1 - 0.03, dy1 + 0.84, zMid + 0.3],
          [lx1 - 0.03, dy1 + 0.84, zMid - 0.3],
          [lx0 + 0.03, dy0 + 0.84, zMid - 0.3]
        ],
        [
          [lx0 + 0.05, dy0 + 0.99 + copingJit, zMid + 0.28],
          [lx1 - 0.05, dy1 + 0.99 + copingJit, zMid + 0.28],
          [lx1 - 0.05, dy1 + 0.99 + copingJit, zMid - 0.28],
          [lx0 + 0.05, dy0 + 0.99 + copingJit, zMid - 0.28]
        ],
        cTop,
        cBot
      )
    }
  }

  for (const sx of [-1, 1]) {
    const px = sx * (halfLen - 0.5)
    const py = deckY(px)
    for (const sz of [-1, 1]) {
      const pz = sz * (halfW + 0.06)
      addBox(
        masonry,
        px - 0.45,
        px + 0.45,
        py - 0.8,
        py + 1.18,
        pz - 0.45,
        pz + 0.45,
        [0.95, 0.93, 0.89],
        [0.68, 0.66, 0.63]
      )
      addBox(
        masonry,
        px - 0.52,
        px + 0.52,
        py + 1.18,
        py + 1.34,
        pz - 0.52,
        pz + 0.52,
        [0.98, 0.96, 0.92],
        [0.82, 0.8, 0.77]
      )
    }
  }

  // 5. Cambered cobbled stone road deck between the parapets.
  const deck = createBuilder()
  const deckSegsX = 32
  const deckSegsZ = 8
  const deckHalfW = halfW - 0.48
  const deckVerts = (deckSegsX + 1) * (deckSegsZ + 1)
  for (let i = 0; i <= deckSegsX; i++) {
    const lx = -halfLen + (2 * halfLen * i) / deckSegsX
    const baseY = deckY(lx)
    for (let j = 0; j <= deckSegsZ; j++) {
      const tz = j / deckSegsZ - 0.5
      const lz = tz * 2 * deckHalfW
      const crown = 0.09 * (1 - (tz * 2) ** 2)
      const rut = -0.025 * (Math.exp(-((lz - 1.1) ** 2) / 0.18) + Math.exp(-((lz + 1.1) ** 2) / 0.18))
      const wear = 0.82 + 0.1 * (1 - Math.abs(tz * 2))
      pushVertex(deck, lx, baseY + crown + rut, lz, 0, 1, 0, wear, wear * 0.98, wear * 0.94)
    }
  }
  for (let i = 0; i < deckSegsX; i++) {
    for (let j = 0; j < deckSegsZ; j++) {
      const a = i * (deckSegsZ + 1) + j
      const b = a + 1
      const c = a + (deckSegsZ + 1)
      const d = c + 1
      if (a < deckVerts && d < deckVerts) deck.indices.push(a, b, c, b, d, c)
    }
  }

  const masonryGeo = finalizeGeometry(masonry)
  const deckGeo = finalizeGeometry(deck)
  deckGeo.computeVertexNormals()
  const mat = createMasonryMaterial(survey)

  const masonryMesh = new THREE.Mesh(masonryGeo, mat)
  masonryMesh.name = 'stone-arch-masonry'
  masonryMesh.castShadow = true
  masonryMesh.receiveShadow = true

  const deckMesh = new THREE.Mesh(deckGeo, mat)
  deckMesh.name = 'stone-arch-deck'
  deckMesh.castShadow = true
  deckMesh.receiveShadow = true

  const group = new THREE.Group()
  group.name = 'stone-arch-bridge'
  group.position.set(cx, 0, cz)
  group.add(masonryMesh, deckMesh)

  return {
    group,
    dispose() {
      masonryGeo.dispose()
      deckGeo.dispose()
      mat.dispose()
    }
  }
}

function buildStratifiedRockMass(
  rx: number,
  ry: number,
  rz: number,
  detail: number,
  seed: number,
  terraced: boolean
): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, detail)
  const pos = geo.attributes.position
  const colors = new Float32Array(pos.count * 3)
  const dip = 0.24 // ~14 deg geological bedding dip
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i)
    const uy = pos.getY(i)
    const uz = pos.getZ(i)
    const qx = ux * 2.1 + seed * 0.37
    const qy = uy * 2.1 - seed * 0.21
    const qz = uz * 2.1 + seed * 0.53
    const lumps = fbm3(qx, qy, qz, 4) * 2 - 1
    const [f1, f2] = worley3(qx * 1.45, qy * 1.45, qz * 1.45, seed)
    const crack = Math.max(0, 1 - (f2 - f1) * 5.0)

    // Angular facet carving + stepped bedding planes for sharp tor/crag silhouette.
    let r = 1.05 + lumps * 0.18 - f1 * 0.3 - crack * 0.14
    const strataY = uy + ux * dip
    if (terraced) {
      const shelf = Math.sin(strataY * 9.0 + lumps * 1.4) * 0.08
      r += shelf
    }
    let px = ux * rx * r
    let py = uy * ry * r
    let pz = uz * rz * r
    if (uy < -0.25) {
      const flare = 1 + (-uy - 0.25) * 0.55
      px *= flare
      pz *= flare
    }
    if (terraced && uy > 0.22) {
      // Quantized flat shelf tops with tilted sedimentary bedding.
      const stepped = Math.floor((py + px * dip * 0.4) / 1.45) * 1.45 + 0.5
      py = py * 0.45 + stepped * 0.55
    }
    pos.setXYZ(i, px, py, pz)
    const ao = Math.min(1, 0.5 + 0.5 * smoothstepJS(-ry * 0.7, ry * 0.4, py) - crack * 0.28)
    colors[i * 3] = ao
    colors[i * 3 + 1] = ao * 0.99
    colors[i * 3 + 2] = ao * 0.97
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

function mergeGeometries(
  geos: { geo: THREE.BufferGeometry; offset: [number, number, number]; rotY: number }[]
): THREE.BufferGeometry {
  const pos: number[] = []
  const nrm: number[] = []
  const col: number[] = []
  const idx: number[] = []
  const mat = new THREE.Matrix4()
  const v = new THREE.Vector3()
  const n = new THREE.Vector3()
  const normalMat = new THREE.Matrix3()
  let baseVertex = 0

  for (const item of geos) {
    mat.makeRotationY(item.rotY).setPosition(item.offset[0], item.offset[1], item.offset[2])
    normalMat.getNormalMatrix(mat)
    const g = item.geo
    const pAttr = g.attributes.position
    const nAttr = g.attributes.normal
    const cAttr = g.attributes.color
    for (let i = 0; i < pAttr.count; i++) {
      v.fromBufferAttribute(pAttr, i).applyMatrix4(mat)
      n.fromBufferAttribute(nAttr, i).applyMatrix3(normalMat).normalize()
      pos.push(v.x, v.y, v.z)
      nrm.push(n.x, n.y, n.z)
      if (cAttr) col.push(cAttr.getX(i), cAttr.getY(i), cAttr.getZ(i))
      else col.push(1, 1, 1)
    }
    const gIdx = g.index
    if (gIdx) {
      for (let i = 0; i < gIdx.count; i++) idx.push(baseVertex + gIdx.getX(i))
    } else {
      for (let i = 0; i < pAttr.count; i++) idx.push(baseVertex + i)
    }
    baseVertex += pAttr.count
  }

  const merged = new THREE.BufferGeometry()
  merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3))
  merged.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  merged.setIndex(idx)
  merged.computeBoundingBox()
  merged.computeBoundingSphere()
  return merged
}

/**
 * Weathered stratified rock outcrop + angular talus boulders at `(-35, hills(-35, 10), 10)` rotated `0.6` rad,
 * replacing the raw BoxGeometry with craggy stepped bedrock ledges and flanking boulders.
 */
export function createRockOutcrop(survey?: SurveyState): {
  mesh: THREE.Mesh
  dispose: () => void
} {
  const [ox, oz] = OUTCROP_CENTER
  const baseY = hills(ox, oz)
  const parts = [
    {
      geo: buildStratifiedRockMass(8.5, 6.8, 12.5, 3, 17, true),
      offset: [0, 3.2, 0] as [number, number, number],
      rotY: 0
    },
    {
      geo: buildStratifiedRockMass(5.4, 5.2, 7.2, 2, 43, true),
      offset: [4.8, 2.2, -4.8] as [number, number, number],
      rotY: 0.4
    },
    {
      geo: buildStratifiedRockMass(4.6, 3.8, 5.8, 2, 79, true),
      offset: [-5.2, 1.4, 5.6] as [number, number, number],
      rotY: -0.5
    },
    {
      geo: buildStratifiedRockMass(3.4, 2.5, 4.1, 2, 107, false),
      offset: [6.2, 0.2, 7.2] as [number, number, number],
      rotY: 1.1
    },
    {
      geo: buildStratifiedRockMass(3.6, 2.8, 4.4, 2, 131, false),
      offset: [-4.4, 0.6, -7.8] as [number, number, number],
      rotY: 0.8
    },
    {
      geo: buildStratifiedRockMass(2.6, 1.9, 3.1, 2, 173, false),
      offset: [-7.5, -0.3, -1.2] as [number, number, number],
      rotY: 2.1
    }
  ]
  const geo = mergeGeometries(parts)
  for (const p of parts) p.geo.dispose()

  const mat = createOutcropMaterial(survey)
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'stratified-rock-outcrop'
  mesh.position.set(ox, baseY, oz)
  mesh.rotation.y = OUTCROP_ROT_Y
  mesh.castShadow = true
  mesh.receiveShadow = true

  return {
    mesh,
    dispose() {
      geo.dispose()
      mat.dispose()
    }
  }
}

// ---------- Surface-Aligned Ray-Hit Survey Reticle ----------

export interface SurveyReticle {
  object: THREE.Group
  update: (hit: THREE.Vector3 | null, sample: HeightFn, slopeE: number) => void
  dispose: () => void
}

const UP = new THREE.Vector3(0, 1, 0)

/** Sleek 3D surface-normal-aligned survey reticle + normal stem + beacon bead. */
export function createReticle(): SurveyReticle {
  const object = new THREE.Group()
  object.name = 'survey-reticle'
  object.visible = false

  const ringGeo = new THREE.RingGeometry(0.88, 1.06, 36).rotateX(-Math.PI / 2)
  const stemGeo = new THREE.CylinderGeometry(0.055, 0.055, 2.4, 10).translate(0, 1.2, 0)
  const beadGeo = new THREE.SphereGeometry(0.26, 16, 12)

  const ringMat = new THREE.MeshStandardNodeMaterial({
    color: '#ffd088',
    emissive: '#ff7a22',
    emissiveIntensity: 0.7,
    roughness: 0.35,
    side: THREE.DoubleSide
  })
  const beadMat = new THREE.MeshStandardNodeMaterial({
    color: '#ffffff',
    emissive: '#ff6e20',
    emissiveIntensity: 0.9,
    roughness: 0.25
  })

  const ring = new THREE.Mesh(ringGeo, ringMat)
  ring.position.y = 0.08
  const stem = new THREE.Mesh(stemGeo, ringMat)
  const bead = new THREE.Mesh(beadGeo, beadMat)
  bead.position.y = 2.45
  object.add(ring, stem, bead)

  const nrm = new THREE.Vector3()

  function update(hit: THREE.Vector3 | null, sample: HeightFn, slopeE: number) {
    object.visible = !!hit
    if (!hit) return
    object.position.copy(hit)
    const e = Math.max(0.05, slopeE)
    const hx1 = sample(hit.x + e, hit.z)
    const hx0 = sample(hit.x - e, hit.z)
    const hz1 = sample(hit.x, hit.z + e)
    const hz0 = sample(hit.x, hit.z - e)
    const dx = Number.isFinite(hx1) && Number.isFinite(hx0) ? (hx1 - hx0) / (2 * e) : 0
    const dz = Number.isFinite(hz1) && Number.isFinite(hz0) ? (hz1 - hz0) / (2 * e) : 0
    nrm.set(-dx, 1, -dz).normalize()
    object.quaternion.setFromUnitVectors(UP, nrm)
  }

  return {
    object,
    update,
    dispose() {
      ringGeo.dispose()
      stemGeo.dispose()
      beadGeo.dispose()
      ringMat.dispose()
      beadMat.dispose()
    }
  }
}

// ---------- Highland Plains & Utah Vegetation + Universal Ambient Grass ----------

export const HEIGHTFIELD_FLORA_SPECIES: VegetationSpecies[] = [
  {
    name: 'sagebrush',
    density: 0.46,
    group: 'shrub',
    spacing: 2.8,
    maxSlope: 0.68,
    cluster: { scale: 36, threshold: 0.36, strength: 0.72 }
  },
  {
    name: 'rabbitbrush',
    density: 0.36,
    group: 'shrub',
    spacing: 2.8,
    maxSlope: 0.68,
    cluster: { scale: 34, threshold: 0.4, strength: 0.7 }
  },
  {
    name: 'creosote',
    density: 0.24,
    group: 'shrub',
    spacing: 3.3,
    maxSlope: 0.66,
    cluster: { scale: 42, threshold: 0.44, strength: 0.68 }
  },
  {
    name: 'yucca',
    density: 0.22,
    group: 'shrub',
    spacing: 3.2,
    maxSlope: 0.66,
    cluster: { scale: 40, threshold: 0.45, strength: 0.7 }
  },
  {
    name: 'savannahGrass',
    density: 0.48,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.64,
    cluster: { scale: 26, threshold: 0.35, strength: 0.74 }
  },
  {
    name: 'bunchgrass',
    density: 0.52,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.66,
    cluster: { scale: 22, threshold: 0.34, strength: 0.72 }
  },
  {
    name: 'juniper',
    density: 0.28,
    group: 'aridWoodland',
    spacing: 7.5,
    maxSlope: 0.48,
    cluster: { scale: 68, threshold: 0.42, strength: 0.76 }
  },
  {
    name: 'pinyon',
    density: 0.25,
    group: 'aridWoodland',
    spacing: 8.0,
    maxSlope: 0.48,
    cluster: { scale: 74, threshold: 0.44, strength: 0.76 }
  },
  {
    name: 'scrubOak',
    density: 0.28,
    group: 'aridWoodland',
    spacing: 6.5,
    maxSlope: 0.5,
    cluster: { scale: 64, threshold: 0.42, strength: 0.74 }
  },
  {
    name: 'cottonwood',
    density: 0.22,
    group: 'broadleaf',
    spacing: 11.5,
    maxSlope: 0.4,
    cluster: { scale: 82, threshold: 0.46, strength: 0.78 }
  },
  { name: 'boulder', density: 0.14, maxSlope: 0.72 },
  { name: 'rock', density: 0.18, maxSlope: 0.75 }
]

const SMALL_HEIGHTFIELD_FLORA = /^(sagebrush|rabbitbrush|creosote|yucca|savannahGrass|bunchgrass|boulder|rock)$/

function distToSegment2D(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax
  const abz = bz - az
  const len2 = abx * abx + abz * abz
  if (len2 < 1e-6) return Math.hypot(px - ax, pz - az)
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / len2))
  return Math.hypot(px - (ax + t * abx), pz - (az + t * abz))
}

/** Excludes bridge, approach trail, rock outcrop, and showcase camera sightlines from heightfield flora. */
export function isHeightfieldStructureOrSightline(x: number, z: number, pad: number, includeTrees = false): boolean {
  // 1. Stone arch bridge & cobbled deck + approach shoulders at (-7, -40).
  const bx = x - BRIDGE_CENTER[0]
  const bz = z - BRIDGE_CENTER[1]
  if (Math.abs(bx) < 23.0 + pad && Math.abs(bz) < 5.6 + pad) return true

  // 2. Stratified rock outcrop + talus apron at (-35, 10), rotated OUTCROP_ROT_Y.
  const ox = x - OUTCROP_CENTER[0]
  const oz = z - OUTCROP_CENTER[1]
  const c = Math.cos(-OUTCROP_ROT_Y)
  const sn = Math.sin(-OUTCROP_ROT_Y)
  const lx = ox * c - oz * sn
  const lz = ox * sn + oz * c
  const rx = 12.2 + pad
  const rz = 16.0 + pad
  if ((lx * lx) / (rx * rx) + (lz * lz) / (rz * rz) < 1) return true

  // 3. Keep tall trees out of the three showcase shot cameras and sightline corridors.
  if (includeTrees) {
    if (Math.hypot(x - CAMERA_POSITION[0], z - CAMERA_POSITION[2]) < 22) return true
    if (distToSegment2D(x, z, -25, -16, -7, -40) < 16) return true
    if (distToSegment2D(x, z, -56, 29, -35, 10) < 14) return true
  }
  return false
}

export interface HeightfieldFlora {
  group: THREE.Group
  scatter: Scatter
  grass: Grass
  layers: ScatterLayer[]
  update: (sun?: THREE.DirectionalLight | null) => void
  dispose: () => void
}

/**
 * Populates the heightfield highland valley (0..146 m) with Plains & Utah scatter (`sagebrush`, `rabbitbrush`,
 * `creosote`, `yucca`, `savannahGrass`, `bunchgrass`, `juniper`, `pinyon`, `scrubOak`, `cottonwood`) and
 * view-safe universal ambient `Grass` blades, masked strictly off the bridge, outcrop, and cliff faces.
 */
export async function createHeightfieldFlora(options: {
  camera: THREE.Camera
  renderer: THREE.WebGPURenderer
  sun?: THREE.DirectionalLight | null
  seed?: number
}): Promise<HeightfieldFlora> {
  const { camera, renderer, sun = null, seed = 7 } = options
  const group = new THREE.Group()
  group.name = 'heightfield-flora'

  const slopeValue = (x: number, z: number): number => {
    const e = 0.75
    const hx = (skirtHeight(x + e, z) - skirtHeight(x - e, z)) / (2 * e)
    const hz = (skirtHeight(x, z + e) - skirtHeight(x, z - e)) / (2 * e)
    return Math.hypot(hx, hz)
  }

  const layers = await createVegetationLayers({
    species: HEIGHTFIELD_FLORA_SPECIES,
    variants: 1,
    seed,
    simplifiedDetail: 0.22,
    castShadow: true,
    renderer: null,
    lodDistances: [45, 130, 360],
    density: (name, x, z) => {
      const r = Math.hypot(x, z)
      if (r > 184) return 0
      const isSmall = SMALL_HEIGHTFIELD_FLORA.test(name)
      if (isHeightfieldStructureOrSightline(x, z, isSmall ? 1.8 : 6.0, !isSmall)) return 0
      const sl = slopeValue(x, z)
      if (!isSmall && sl > 0.45) return 0
      if (isSmall && sl > 0.68) return 0
      const h = skirtHeight(x, z)
      if (name === 'cottonwood') {
        // Riparian cottonwoods favor the lower valley swale while staying clear of the bridge.
        return h < -2.0 ? 0.55 : 0.08
      }
      if (name === 'juniper' || name === 'pinyon' || name === 'scrubOak') {
        return 0.42 * smoothstepJS(0.45, 0.12, sl)
      }
      return 0.72 * smoothstepJS(0.68, 0.25, sl)
    }
  })

  const scatter = Scatter.create({
    camera,
    terrain: skirtHeight,
    layers,
    seed,
    maxDistance: 210,
    buildBudget: 4
  })
  group.add(scatter.object)

  const grassTerrain = (x: number, z: number): number => {
    if (Math.hypot(x, z) > 184) return NaN
    if (isHeightfieldStructureOrSightline(x, z, 1.4, false)) return NaN
    if (slopeValue(x, z) > 0.58) return NaN
    return skirtHeight(x, z)
  }

  const grass = await Grass.create({
    camera,
    renderer,
    terrain: grassTerrain,
    sun,
    preset: 'plainsPrairie',
    type: 'blades',
    detail: 'ambient',
    tileSize: 25,
    maxDistance: 160,
    bladeWidth: 0.048,
    lods: [
      { distance: 24, density: 1, segments: 3 },
      { distance: 65, density: 0.5, segments: 2 },
      { distance: 135, density: 0.22, segments: 1 },
      { distance: 225, density: 0.08, segments: 1 }
    ],
    maxBladeHeight: 0.34,
    cameraClearance: 2.6,
    maxSlope: 0.58,
    buildBudget: 4,
    density: (x, z) => {
      const r = Math.hypot(x, z)
      if (r > 184) return 0
      if (isHeightfieldStructureOrSightline(x, z, 1.4, false)) return 0
      const sl = slopeValue(x, z)
      if (sl > 0.58) return 0
      const slopeFade = smoothstepJS(0.58, 0.26, sl)
      const edgeFade = smoothstepJS(184, 170, r)
      return 0.85 * slopeFade * edgeFade
    }
  })
  group.add(grass.object)

  let lastSun: THREE.DirectionalLight | null = sun
  const update = (nextSun: THREE.DirectionalLight | null = sun) => {
    if (nextSun && nextSun !== lastSun) {
      lastSun = nextSun
      setTreeEnvironment({ sun: nextSun })
      grass.set({ sun: nextSun })
    }
    scatter.update()
    grass.update()
  }

  return {
    group,
    scatter,
    grass,
    layers,
    update,
    dispose() {
      grass.dispose()
      scatter.dispose()
      disposeLayers(layers)
      group.removeFromParent()
    }
  }
}
