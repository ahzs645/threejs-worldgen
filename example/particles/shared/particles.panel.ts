import * as THREE from 'three/webgpu'
import {
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  length,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalView,
  normalWorld,
  normalize,
  positionView,
  positionWorld,
  pow,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import {
  DEFAULT_GRID,
  DEFAULT_PARTICLES,
  blackbodyColor,
  blackbodyNode,
  merge,
  pcg,
  resolveParticleOptions,
  type GridOptions,
  type ParticleInput
} from 'threejs-particles'
import type { Sky, SkyInput } from 'threejs-sky'
import type { PanelClassSpec, PanelSpec } from '../../shared/panel'

// Panel manifest and shared bonfire scene of the particles sandboxes (particles.ts and particles-r3f.tsx); checked
// by scripts/options-coverage.mjs. A grounded bonfire (scorched earth, stone ring, blackbody ember bed, crossed
// charred logs, shadowed noise-flickering firelight, dusk threejs-sky) with four GPU particle systems (premultiplied
// blackbody flames, lit volumetric smoke with a plume grid, spark streaks, rising heat haze).

/** Flames: blackbody tongues with premultiplied blending so bright cores emit HDR light and occlude behind. */
export const FLAMES: ParticleInput = {
  capacity: 1500,
  rate: 140,
  life: [0.5, 0.9],
  emitter: {
    shape: 'disc',
    position: [0, 0.18, 0],
    size: [0.75, 0, 0],
    velocity: [0, 1.35, 0],
    spread: 0.45,
    temperature: [1750, 2100]
  },
  forces: {
    buoyancy: 0.18,
    ambientTemperature: 300,
    cooling: 0.45,
    wind: [1.4, 0, 0],
    drag: 2.5,
    turbulence: 5.5,
    turbulenceScale: 1.15,
    turbulenceSpeed: 1.5
  },
  curves: { size: [0.55, 1, 0.85, 0.48], opacity: [0, 1, 0.85, 0], color: ['#ffffff'] },
  render: {
    shading: 'flame',
    blending: 'premultiplied',
    size: 0.74,
    sizeRandom: [0.65, 1.35],
    aspect: 2.2,
    stretch: 0.1,
    intensity: 1.35,
    opacity: 0.82,
    blackbody: true,
    softness: 0.45
  }
}

/** Smoke: lit, sorted, lifted by the grid's heat and shadowed by its density. */
export const SMOKE: ParticleInput = {
  capacity: 2500,
  rate: 55,
  life: [8, 13],
  emitter: {
    shape: 'disc',
    position: [0, 1.45, 0],
    size: [0.85, 0, 0],
    velocity: [0, 1.05, 0],
    spread: 0.38,
    temperature: [470, 560]
  },
  forces: {
    buoyancy: 0.14,
    ambientTemperature: 290,
    cooling: 0.16,
    wind: [1.4, 0, 0],
    windShear: 0.7,
    drag: 0.45,
    turbulence: 1.0,
    turbulenceScale: 4.5,
    turbulenceSpeed: 0.12,
    gridLift: 0.9
  },
  curves: { size: [0.45, 0.95, 1.5, 2.1, 2.7], opacity: [0, 0.72, 0.85, 0.65, 0.35, 0], color: ['#ffffff'] },
  render: {
    shading: 'smoke',
    blending: 'alpha',
    sort: true,
    size: 2.4,
    opacity: 0.76,
    softness: 1.5,
    albedo: ['#d6d3ce', '#483e36'],
    glow: '#ff7a30',
    glowStrength: 2.4
  }
}

/** Sparks: thin blackbody streaks. */
export const SPARKS: ParticleInput = {
  capacity: 1500,
  rate: 120,
  life: [1.4, 3.4],
  emitter: {
    shape: 'disc',
    position: [0, 0.2, 0],
    size: [0.85, 0, 0],
    velocity: [0, 3.4, 0],
    spread: 1.9,
    temperature: [1550, 1900]
  },
  forces: {
    gravity: 2.4,
    buoyancy: 0.05,
    cooling: 0.3,
    wind: [1.4, 0, 0],
    drag: 0.75,
    turbulence: 7.5,
    turbulenceScale: 2,
    turbulenceSpeed: 0.8,
    gridLift: 1.2
  },
  curves: { size: [1], opacity: [0, 1, 1, 0], color: ['#ffffff'] },
  render: { shading: 'spark', blending: 'additive', size: 0.03, stretch: 0.07, intensity: 4.8, blackbody: true }
}

/** Heat haze: rising refractive air shimmer above the flames. */
export const HAZE: ParticleInput = {
  capacity: 600,
  rate: 45,
  life: [1.0, 1.8],
  emitter: {
    shape: 'disc',
    position: [0, 0.75, 0],
    size: [1.05, 0, 0],
    velocity: [0, 2.4, 0],
    spread: 0.4,
    temperature: [420, 560]
  },
  forces: {
    buoyancy: 0.2,
    ambientTemperature: 290,
    cooling: 0.35,
    wind: [2, 0, 0],
    drag: 0.6,
    turbulence: 1.8,
    turbulenceScale: 2.2,
    turbulenceSpeed: 0.6
  },
  curves: { size: [0.7, 1.1, 1.5], opacity: [0, 1, 0.65, 0], color: ['#ffffff'] },
  render: {
    shading: 'haze',
    blending: 'alpha',
    size: 1.75,
    aspect: 1.45,
    opacity: 0.85,
    refraction: 0.008,
    softness: 0.55
  }
}

/** The plume grid: heat (channel 0) rises and drifts with the wind; smoke density (channel 1) shadows the smoke. */
export const GRID: Partial<GridOptions> = {
  resolution: [24, 32, 24],
  min: [-30, 0, -30],
  size: [90, 120, 60],
  wind: [1.4, 0, 0],
  rise: 2.2
}

const fixed = 'fixed at construction (rebuilds the GPU buffers, passes or material); this fire is built around it'
const system = (input: ParticleInput): PanelClassSpec => ({
  defaults: DEFAULT_PARTICLES,
  target: resolveParticleOptions(input),
  arrays: true,
  skip: { capacity: fixed, shading: fixed, blending: fixed, sort: fixed, shadowSteps: fixed, lightSteps: fixed },
  choices: { shape: ['point', 'box', 'disc', 'sphere', 'sources'] },
  ranges: {
    seed: [0, 1000, 1],
    rate: [0, 1000, 1],
    maxPerFrame: [1, 4096, 1],
    life: [0.05, 30, 0.05],
    temperature: [250, 2500, 1],
    ambientTemperature: [250, 320, 1],
    detail: [0, 1, 0.01],
    anisotropy: [0, 0.95, 0.01],
    refraction: [0, 0.2, 0.001],
    opacity: [0, 1, 0.01],
    softness: [0, 4, 0.01]
  }
})

export const panels: PanelSpec = {
  'threejs-particles': {
    flames: system(FLAMES),
    smoke: system(SMOKE),
    sparks: system(SPARKS),
    haze: system(HAZE),
    grid: {
      defaults: DEFAULT_GRID,
      target: merge(structuredClone(DEFAULT_GRID), GRID),
      arrays: true,
      skip: { resolution: 'fixed at construction (a new resolution needs a new grid and new splat passes)' },
      ranges: { advect: [0, 1, 1], decay: [0, 2, 0.01], rise: [0, 20, 0.1] }
    }
  }
}

/** The classes particles-r3f.tsx shows (with `useSpec`, from this manifest); checked the same way. */
export const r3f = { 'particles/react/particles-r3f.tsx': ['flames', 'smoke', 'sparks', 'haze', 'grid'] }

// ---- shared bonfire stage (ground, ember bed, stone ring, crossed charred logs, dusk sky & flickering firelight) ----

/** Hero framing showing the grounded stone ring, logs and embers in the foreground and the rising smoke plume. */
export const BONFIRE_VIEW = {
  position: [6.5, 2.3, 8.2] as [number, number, number],
  target: [0.8, 1.7, 0] as [number, number, number]
}

/** Flat spherical stage pad under the bonfire ground patch so it blends cleanly into WorldTerrain. */
export const BONFIRE_FLAT_PAD = { radius: 22, falloff: 60, elevation: -0.14 } as const

/** Golden-hour / dusk sky settings shared between vanilla and R3F sandboxes. */
export const BONFIRE_SKY: SkyInput = {
  clock: { date: '2026-07-20T12:00:00Z', paused: true },
  clouds: { enabled: true, coverage: 0.38 },
  lighting: {
    autoExposure: true,
    exposureRange: [0.65, 1.35],
    exposureKey: 0.32,
    environmentIntensity: 0.35,
    fogDensity: 0.0022,
    twilight: [14, -10],
    nightAmbient: 0.38,
    nightAmbientColors: ['#6e8ec4', '#261e16']
  }
}

/** Local solar time (hours) for low golden-hour / dusk sunlight (~3.8° above the horizon). */
export const BONFIRE_SOLAR_TIME = 19.05

/** Configures a `threejs-sky` instance for golden-hour dusk with crisp local shadows over the fire pit. */
export function configureBonfireSky(sky: Sky, followTarget?: THREE.Vector3 | null): void {
  if (sky.settings.observer.frame !== 'planet') sky.setTimeOfDay(BONFIRE_SOLAR_TIME)
  sky.sun.shadow.mapSize.set(2048, 2048)
  sky.sun.shadow.bias = -0.0004
  sky.sun.shadow.normalBias = 0.025
  Object.assign(sky.sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 260 })
  sky.sun.shadow.camera.updateProjectionMatrix()
  if (followTarget) sky.follow(followTarget)
  sky.update(0)
}

/** Creates the shadow-casting point light inside the heart of the bonfire. */
export function createFireLight(): THREE.PointLight {
  const light = new THREE.PointLight('#ff8234', 32, 34, 1.65)
  light.position.set(0, 0.72, 0)
  light.castShadow = true
  light.shadow.mapSize.set(512, 512)
  light.shadow.radius = 2.5
  light.shadow.bias = -0.0015
  light.shadow.normalBias = 0.02
  light.shadow.camera.near = 0.15
  light.shadow.camera.far = 34
  return light
}

// Smooth 1D seeded value noise (cubic Hermite) for natural multi-octave firelight flicker.
function valueNoise1D(x: number, seed: number): number {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)
  const a = pcg(((i >>> 0) + seed * 1013) >>> 0)
  const b = pcg((((i + 1) >>> 0) + seed * 1013) >>> 0)
  return a + (b - a) * u
}

const _fireRgb: [number, number, number] = [1, 0.5, 0.2]

/** Drives the bonfire PointLight intensity, position sway and blackbody colour from multi-octave noise. */
export function updateFireLight(light: THREE.PointLight, t: number): void {
  const fbm =
    0.55 * valueNoise1D(t * 4.2, 11) + 0.3 * valueNoise1D(t * 9.7, 23) + 0.15 * valueNoise1D(t * 19.3, 37) - 0.5
  const gust = valueNoise1D(t * 1.15, 53) - 0.5
  light.intensity = Math.max(12, 34 * (1 + 0.4 * fbm + 0.2 * gust))
  light.position.set(
    (valueNoise1D(t * 5.3, 71) - 0.5) * 0.24,
    0.72 + (valueNoise1D(t * 6.1, 83) - 0.5) * 0.16,
    (valueNoise1D(t * 4.9, 97) - 0.5) * 0.24
  )
  blackbodyColor(1860 + 300 * (fbm + 0.5 * gust), _fireRgb)
  light.color.setRGB(_fireRgb[0], _fireRgb[1], _fireRgb[2])
}

/** Deterministic seeded PRNG backed by `pcg`. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 1) >>> 0
    return pcg(state)
  }
}

function smoothstepJS(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** Screen-space derivative bump mapping (Mikkelsen 2010), guarded against degenerate triangles. */
function bumpNormal(height: THREE.Node<'float'>, strength: number | THREE.Node<'float'>): THREE.Node<'vec3'> {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const n = normalView
  const r1 = sy.cross(n)
  const r2 = n.cross(sx)
  const det = sx.dot(r1)
  const dh = vec2(dFdx(height), dFdy(height)).mul(strength)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  const perturbed = det.abs().mul(n).sub(grad)
  return normalize(select(dot(perturbed, perturbed).greaterThan(1e-20), perturbed, n))
}

function emberBedElevation(x: number, z: number): number {
  const r = Math.hypot(x, z)
  const mound = 0.125 * smoothstepJS(1.55, 0.1, r)
  const lumps = 0.018 * Math.sin(x * 7.2 + 0.4) * Math.cos(z * 6.8 - 0.3) + 0.01 * Math.sin((x + z) * 14.3 + 1.1)
  return Math.max(-0.015, mound + lumps * smoothstepJS(1.55, 0.4, r) - 0.012)
}

function createLogGeometry(lengthM: number, radius: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(radius * 0.9, radius * 1.05, lengthM, 16, 12)
  const pos = geo.attributes.position
  const halfLen = lengthM * 0.5
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i)
    const r = Math.hypot(x, z)
    const t = y / halfLen // -1..1
    const bowX = 0.035 * Math.sin(t * Math.PI * 0.8 + seed)
    const bowZ = 0.03 * Math.cos(t * Math.PI * 0.65 - seed * 1.3)
    if (r > 1e-4) {
      const theta = Math.atan2(z, x)
      const bark =
        0.075 * Math.sin(theta * 7 + seed) +
        0.04 * Math.sin(theta * 15 + t * 3.5 + seed * 2.1) +
        0.025 * Math.cos(theta * 23 - t * 2.1 + seed * 0.7)
      // Taper slightly at the inner fire end (negative y before orientation) and roughen cut ends.
      const endSplit = 1 - 0.14 * smoothstepJS(0.75, 1.0, Math.abs(t))
      const scale = (1 + bark) * endSplit
      pos.setX(i, x * scale + bowX)
      pos.setZ(i, z * scale + bowZ)
    } else {
      pos.setX(i, x + bowX)
      pos.setZ(i, z + bowZ)
    }
    const endBevel = 0.022 * radius * Math.sin(Math.atan2(z, x) * 5 + seed) * smoothstepJS(0.85, 1.0, Math.abs(t))
    pos.setY(i, y + endBevel)
  }
  geo.computeVertexNormals()
  return geo
}

function createRockGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 2)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i)
    const crag =
      1 +
      0.16 * Math.sin(x * 3.1 + seed) * Math.cos(z * 2.9 - seed * 0.7) +
      0.1 * Math.sin((x + y) * 5.7 - seed * 1.4) +
      0.06 * Math.cos((y - z) * 8.3 + seed * 2.2)
    let ny = y * crag
    // Flatten underside so each stone embeds naturally into the soil without rolling.
    if (ny < -0.25) ny = -0.25 + (ny + 0.25) * 0.35
    pos.setXYZ(i, x * crag, ny, z * crag)
  }
  geo.computeVertexNormals()
  return geo
}

function createCoalGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 1)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i)
    const chip = 0.78 + 0.38 * pcg((Math.imul(i + 1, 73856093) ^ seed) >>> 0)
    pos.setXYZ(i, x * chip, y * chip * 0.65, z * chip)
  }
  geo.computeVertexNormals()
  return geo
}

export interface BonfireScene {
  object: THREE.Group
  time: THREE.UniformNode<'float', number>
  dispose: () => void
}

/** Builds the grounded bonfire props: scorched PBR ground, blackbody ember bed & coals, stone ring, crossed charred logs. */
export function createBonfireScene(
  buildGroundMaterial: (grass?: undefined, weather?: { burn?: THREE.Node | number }) => THREE.Material = () =>
    new THREE.MeshStandardNodeMaterial({ color: '#403428', roughness: 0.94 })
): BonfireScene {
  const group = new THREE.Group()
  group.name = 'Bonfire'
  const uTime = uniform(0)
  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const rand = createSeededRng(4021)

  // 1. Scorched PBR ground (flat clearing around the fire pit, gentle positive forest-floor relief tapering cleanly below WorldTerrain).
  const groundGeo = new THREE.PlaneGeometry(52, 52, 96, 96).rotateX(-Math.PI / 2)
  const gPos = groundGeo.attributes.position
  for (let i = 0; i < gPos.count; i++) {
    const x = gPos.getX(i),
      z = gPos.getZ(i)
    const r = Math.hypot(x, z)
    const reliefWave =
      0.5 + 0.35 * Math.sin(x * 0.09 + 0.4) * Math.cos(z * 0.08 - 0.3) + 0.15 * Math.sin((x - z) * 0.14)
    const moundFade = 1 - smoothstepJS(14.5, 20.5, r)
    const hill = r <= 5.5 ? 0 : smoothstepJS(5.5, 13.5, r) * moundFade * 0.34 * Math.max(0, reliefWave)
    const taper = smoothstepJS(17.5, 25.5, Math.max(Math.abs(x), Math.abs(z)))
    gPos.setY(i, hill - 0.46 * taper)
  }
  groundGeo.computeVertexNormals()
  const pXZ = positionWorld.xz
  const burnNoise = mx_noise_float(pXZ.mul(1.7))
    .mul(0.32)
    .add(mx_noise_float(pXZ.mul(5.2)).mul(0.12))
  const burn = smoothstep(3.6, 1.4, length(pXZ).add(burnNoise))
  const groundMat = buildGroundMaterial(undefined, { burn })
  const ground = new THREE.Mesh(groundGeo, groundMat)
  ground.name = 'ScorchedGround'
  ground.receiveShadow = true
  geometries.push(groundGeo)
  materials.push(groundMat)
  group.add(ground)

  // 2. Ash & blackbody-glowing ember bed + scattered 3D charcoal chunks.
  const bedGeo = new THREE.PlaneGeometry(3.4, 3.4, 56, 56).rotateX(-Math.PI / 2)
  const bPos = bedGeo.attributes.position
  for (let i = 0; i < bPos.count; i++) bPos.setY(i, emberBedElevation(bPos.getX(i), bPos.getZ(i)))
  bedGeo.computeVertexNormals()

  const pBed = positionWorld
  const warpBed = vec2(mx_noise_float(pBed.xz.mul(2.1)), mx_noise_float(pBed.xz.mul(2.1).add(17.3))).mul(0.4)
  const bedCells = mx_worley_noise_vec2(pBed.xz.mul(6.5).add(warpBed))
  const crack = smoothstep(0.18, 0.015, bedCells.y.sub(bedCells.x))
  const hotCore = smoothstep(0.42, 0.05, bedCells.x)
  const ashNoise = mx_fractal_noise_float(pBed.xz.mul(3.4), 3, 2.0, 0.5).mul(0.5).add(0.5)
  const radialBed = smoothstep(1.42, 0.18, length(pBed.xz))
  const breath = mx_noise_float(vec3(pBed.xz.mul(1.8), uTime.mul(0.75)))
    .mul(0.5)
    .add(0.5)
  const pulse = mx_noise_float(vec3(pBed.xz.mul(4.5).add(9.2), uTime.mul(1.6)))
    .mul(0.5)
    .add(0.5)
  const bedHeat = clamp(
    radialBed
      .mul(crack.mul(0.85).add(hotCore.mul(0.55)))
      .mul(breath.mul(0.55).add(0.45))
      .mul(pulse.mul(0.35).add(0.7)),
    0,
    1
  )
  const tBed = mix(float(750), float(1620), bedHeat)
  const emberMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.94, metalness: 0 })
  emberMat.name = 'BlackbodyEmberBed'
  emberMat.colorNode = mix(vec3(0.032, 0.025, 0.021), vec3(0.24, 0.22, 0.2), ashNoise.mul(bedHeat.mul(0.85).oneMinus()))
  emberMat.normalNode = bumpNormal(bedCells.x.mul(0.28).add(ashNoise.mul(0.15)), 0.18)
  emberMat.emissiveNode = blackbodyNode(tBed)
    .mul(pow(tBed.div(1400), 4))
    .mul(smoothstep(0.14, 0.72, bedHeat))
    .mul(1.45)

  const emberBed = new THREE.Mesh(bedGeo, emberMat)
  emberBed.name = 'EmberBed'
  emberBed.receiveShadow = true
  geometries.push(bedGeo)
  materials.push(emberMat)
  group.add(emberBed)

  const coalCount = 96
  const coalGeo = createCoalGeometry(77)
  const coalMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.94, metalness: 0 })
  coalMat.name = 'GlowingCoals'
  const cCells = mx_worley_noise_vec2(positionWorld.mul(14))
  const cCrack = smoothstep(0.2, 0.02, cCells.y.sub(cCells.x))
  const cUnder = smoothstep(0.45, -0.5, normalWorld.y)
  const cRadial = smoothstep(1.35, 0.15, length(positionWorld.xz))
  const cBreath = mx_noise_float(vec3(positionWorld.xz.mul(2.4), uTime.mul(0.9)))
    .mul(0.5)
    .add(0.5)
  const cHeat = clamp(cRadial.mul(cUnder.mul(0.75).add(cCrack.mul(0.55))).mul(cBreath.mul(0.5).add(0.5)), 0, 1)
  const tCoal = mix(float(750), float(1560), cHeat)
  coalMat.colorNode = mix(
    vec3(0.02, 0.017, 0.015),
    vec3(0.28, 0.26, 0.24),
    smoothstep(0.2, 0.85, normalWorld.y).mul(0.45)
  )
  coalMat.normalNode = bumpNormal(cCells.x.mul(0.25), 0.14)
  coalMat.emissiveNode = blackbodyNode(tCoal)
    .mul(pow(tCoal.div(1400), 4))
    .mul(smoothstep(0.18, 0.7, cHeat))
    .mul(1.3)

  const coals = new THREE.InstancedMesh(coalGeo, coalMat, coalCount)
  coals.name = 'CharcoalChunks'
  coals.castShadow = true
  coals.receiveShadow = true
  const dummy = new THREE.Object3D()
  for (let i = 0; i < coalCount; i++) {
    const a = rand() * Math.PI * 2
    const r = Math.sqrt(rand()) * 1.24
    const x = Math.cos(a) * r,
      z = Math.sin(a) * r
    const sx = 0.045 + rand() * 0.065
    dummy.position.set(x, emberBedElevation(x, z) + sx * 0.35, z)
    dummy.rotation.set(rand() * Math.PI, rand() * Math.PI * 2, rand() * Math.PI)
    dummy.scale.set(sx, sx * (0.65 + rand() * 0.45), sx * (0.8 + rand() * 0.5))
    dummy.updateMatrix()
    coals.setMatrixAt(i, dummy.matrix)
  }
  coals.instanceMatrix.needsUpdate = true
  geometries.push(coalGeo)
  materials.push(coalMat)
  group.add(coals)

  // 3. Crossed charred logs (3 base crib logs + 4 angled crossed logs leaning into the heart).
  const logMat = new THREE.MeshStandardNodeMaterial({ metalness: 0 })
  logMat.name = 'CharredLogs'
  const pLog = positionWorld
  const fireDist = length(pLog.sub(vec3(0, 0.18, 0)))
  const heatZone = smoothstep(
    1.24,
    0.52,
    fireDist.add(normalWorld.y.mul(0.18)).add(mx_noise_float(pLog.mul(3.8)).mul(0.16))
  )
  const woodGrain = mx_noise_float(vec3(pLog.x.mul(7), pLog.y.mul(14), pLog.z.mul(7))).add(
    mx_noise_float(pLog.mul(22)).mul(0.35)
  )
  const barkCol = mix(vec3(0.085, 0.052, 0.032), vec3(0.19, 0.125, 0.075), woodGrain.mul(0.45).add(0.5))
  const scorchBand = smoothstep(0.05, 0.42, heatZone).mul(smoothstep(0.75, 0.42, heatZone))
  const logCells = mx_worley_noise_vec2(pLog.mul(14))
  const logCrack = smoothstep(0.14, 0.01, logCells.y.sub(logCells.x))
  const charMask = smoothstep(0.38, 0.62, heatZone)
  const logAsh = smoothstep(0.25, 0.85, normalWorld.y)
    .mul(mx_noise_float(pLog.mul(8)).mul(0.5).add(0.5))
    .mul(charMask)
    .mul(0.42)
  const charCol = mix(vec3(0.015, 0.013, 0.012), vec3(0.26, 0.24, 0.22), logAsh)
  const logColor = mix(mix(barkCol, barkCol.mul(0.42), scorchBand), charCol, charMask)
  const logBreath = mx_noise_float(pLog.mul(2.5).add(vec3(0, uTime.mul(0.8), 0)))
    .mul(0.5)
    .add(0.5)
  const logEmber = smoothstep(0.62, 0.95, heatZone).mul(logCrack).mul(logBreath.mul(0.55).add(0.45))
  const tLog = mix(float(750), float(1480), logEmber)
  logMat.colorNode = logColor
  logMat.roughnessNode = mix(float(0.88), float(0.96), charMask)
  logMat.normalNode = bumpNormal(woodGrain.mul(0.14).add(logCells.x.mul(charMask).mul(0.25)), 0.16)
  logMat.emissiveNode = blackbodyNode(tLog)
    .mul(pow(tLog.div(1400), 4))
    .mul(smoothstep(0.2, 0.7, logEmber))
    .mul(1.25)
  materials.push(logMat)

  const logsGroup = new THREE.Group()
  logsGroup.name = 'CrossedLogs'
  const baseSpecs: { len: number; rad: number; yaw: number; offset: number; y: number; tilt: number }[] = [
    { len: 2.35, rad: 0.14, yaw: 0.25, offset: -0.22, y: 0.13, tilt: 0.03 },
    { len: 2.25, rad: 0.13, yaw: 2.28, offset: 0.2, y: 0.14, tilt: -0.03 },
    { len: 2.15, rad: 0.125, yaw: 4.35, offset: -0.15, y: 0.15, tilt: 0.02 }
  ]
  baseSpecs.forEach((s, idx) => {
    const geo = createLogGeometry(s.len, s.rad, 11 + idx * 19)
    geometries.push(geo)
    const mesh = new THREE.Mesh(geo, logMat)
    mesh.position.set(Math.cos(s.yaw) * s.offset, s.y, -Math.sin(s.yaw) * s.offset)
    mesh.rotation.order = 'YXZ'
    mesh.rotation.y = s.yaw
    mesh.rotation.x = Math.PI / 2 + s.tilt
    mesh.castShadow = true
    mesh.receiveShadow = true
    logsGroup.add(mesh)
  })
  // Upper crossed logs: outer butt grounded inside the stone ring, inner charred tip leaning across the base crib.
  const upperSpecs: { len: number; rad: number; yaw: number; rOuter: number; yOuter: number; pitch: number }[] = [
    { len: 2.0, rad: 0.12, yaw: 0.58, rOuter: 1.32, yOuter: 0.11, pitch: 0.29 },
    { len: 1.9, rad: 0.115, yaw: 2.12, rOuter: 1.28, yOuter: 0.11, pitch: 0.31 },
    { len: 2.05, rad: 0.125, yaw: 3.68, rOuter: 1.34, yOuter: 0.11, pitch: 0.28 },
    { len: 1.85, rad: 0.11, yaw: 5.26, rOuter: 1.26, yOuter: 0.11, pitch: 0.33 }
  ]
  upperSpecs.forEach((s, idx) => {
    const geo = createLogGeometry(s.len, s.rad, 83 + idx * 29)
    geometries.push(geo)
    const mesh = new THREE.Mesh(geo, logMat)
    const rMid = s.rOuter - 0.5 * s.len * Math.cos(s.pitch)
    const yMid = s.yOuter + 0.5 * s.len * Math.sin(s.pitch)
    mesh.position.set(Math.cos(s.yaw) * rMid, yMid, Math.sin(s.yaw) * rMid)
    mesh.rotation.order = 'YXZ'
    mesh.rotation.y = -s.yaw - Math.PI / 2
    mesh.rotation.x = Math.PI / 2 - s.pitch
    mesh.castShadow = true
    mesh.receiveShadow = true
    logsGroup.add(mesh)
  })
  group.add(logsGroup)

  // 4. Stone ring encircling the fire pit (16 boulders from 4 sculpted variants).
  const rockVariants = [0, 1, 2, 3].map((k) => {
    const g = createRockGeometry(17 + k * 31)
    geometries.push(g)
    return g
  })
  const stoneMat = new THREE.MeshStandardNodeMaterial({ metalness: 0 })
  stoneMat.name = 'FireRingStones'
  const pStone = positionWorld
  const granite = mx_fractal_noise_float(pStone.mul(6.5), 3, 2.0, 0.5).mul(0.5).add(0.5)
  const speckle = mx_noise_float(pStone.mul(28)).mul(0.5).add(0.5)
  const mineral = mix(vec3(0.14, 0.13, 0.12), vec3(0.32, 0.295, 0.265), granite.mul(0.7).add(speckle.mul(0.3)))
  const toFire = normalize(vec3(0, 0.2, 0).sub(pStone))
  const facingFire = clamp(dot(normalWorld, toFire).mul(0.6).add(0.4), 0, 1)
  const soot = smoothstep(2.15, 1.5, length(pStone.xz))
    .mul(facingFire)
    .mul(smoothstep(0.3, 0.8, granite))
  stoneMat.colorNode = mix(mineral, vec3(0.03, 0.025, 0.022), soot.mul(0.82))
  stoneMat.roughnessNode = mix(float(0.84), float(0.95), soot)
  stoneMat.normalNode = bumpNormal(granite.mul(0.25).add(speckle.mul(0.08)), 0.22)
  materials.push(stoneMat)

  const stonesGroup = new THREE.Group()
  stonesGroup.name = 'StoneRing'
  const stoneCount = 16
  for (let i = 0; i < stoneCount; i++) {
    const theta = (i / stoneCount) * Math.PI * 2 + (rand() - 0.5) * 0.14
    const rad = 1.85 + (rand() - 0.5) * 0.24
    const sx = 0.26 + rand() * 0.14
    const sy = 0.17 + rand() * 0.11
    const sz = 0.24 + rand() * 0.14
    const stone = new THREE.Mesh(rockVariants[i % rockVariants.length], stoneMat)
    stone.position.set(Math.cos(theta) * rad, sy * 0.36, Math.sin(theta) * rad)
    stone.rotation.set((rand() - 0.5) * 0.25, theta + (rand() - 0.5) * 0.8, (rand() - 0.5) * 0.25)
    stone.scale.set(sx, sy, sz)
    stone.castShadow = true
    stone.receiveShadow = true
    stonesGroup.add(stone)
  }
  group.add(stonesGroup)

  return {
    object: group,
    time: uTime,
    dispose() {
      group.removeFromParent()
      for (const g of geometries) g.dispose()
      for (const m of materials) m.dispose()
    }
  }
}
