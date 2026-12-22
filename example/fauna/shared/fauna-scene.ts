import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  cameraWorldMatrix,
  color,
  cos,
  dot,
  exp,
  float,
  fract,
  length,
  max,
  mix,
  mx_noise_float,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uv,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { createSample, mulberry32, type LocalFrame, type World } from 'threejs-biomes'
import { cloneBlenderTemplate } from 'threejs-city'
import { Grass, presets as grassPresets, type PresetName } from 'threejs-grass'
import { Scatter, disposeLayers, type ScatterLayer } from 'threejs-scatter'
import { createVegetationLayers, type VegetationSpecies } from 'threejs-trees'
import { globeDrop } from '../../shared/globe'

export const BLENDER_LIVESTOCK_IDS = [
  'livestock-cow-holstein',
  'livestock-cow-brown',
  'livestock-sheep',
  'livestock-pig',
  'livestock-chicken-white',
  'livestock-chicken-brown'
] as const

export const LIVESTOCK_OFFSETS: readonly [number, number, number][] = [
  [0, 0, 0.3],
  [3.4, 1.2, -1.1],
  [-3.0, 2.0, 1.9],
  [2.3, -2.5, -2.4],
  [1.5, 2.7, 0.7],
  [-1.5, 2.9, -0.6]
]

/** Dual-layer warped interference caustics (0..1 bright underwater light filaments, no textures). */
export function causticPattern(xz: THREE.Node<'vec2'>, t: THREE.Node<'float'>) {
  const warp = mx_noise_float(vec3(xz.x.mul(0.55), t.mul(0.18), xz.y.mul(0.55))).mul(0.45)
  const p = xz.add(warp)
  const uv1 = p.mul(0.9).add(vec2(t.mul(0.28), t.mul(0.19)))
  const uv2 = p.mul(1.32).sub(vec2(t.mul(0.22), t.mul(-0.27)))
  const w1 = sin(uv1.x.mul(2.1).add(cos(uv1.y.mul(1.9).add(t)))).add(
    cos(uv1.y.mul(2.3).add(sin(uv1.x.mul(1.7).sub(t.mul(0.8)))))
  )
  const w2 = sin(uv2.x.mul(2.7).sub(sin(uv2.y.mul(2.4).add(t.mul(1.1))))).add(
    cos(uv2.y.mul(2.5).add(cos(uv2.x.mul(2.2).add(t.mul(0.7)))))
  )
  const r1 = float(1).sub(abs(w1).mul(0.5).clamp(0, 1))
  const r2 = float(1).sub(abs(w2).mul(0.5).clamp(0, 1))
  return pow(max(r1.mul(r2), 1e-4), 3.0)
}

/** Bakes an underwater PMREM environment (bright cyan Snell's window above, teal seabed bounce below). */
export function createUnderwaterEnvironment(r: THREE.WebGPURenderer) {
  const pmrem = new THREE.PMREMGenerator(r)
  const envScene = new THREE.Scene()
  const dir = normalize(positionLocal)
  const up = dir.y
  const sunDir = normalize(vec3(0.28, 0.9, 0.34))
  const sunDot = max(dot(dir, sunDir), 1e-4)

  const abyss = vec3(0.018, 0.09, 0.14)
  const midWater = vec3(0.05, 0.3, 0.42)
  const upperWater = vec3(0.14, 0.62, 0.74)
  const snellWindow = vec3(0.68, 0.96, 1.0)
  const seabedBounce = vec3(0.07, 0.2, 0.23)

  const lower = mix(abyss, seabedBounce, smoothstep(-0.85, -0.05, up))
  const upper = mix(midWater, upperWater, smoothstep(0.0, 0.55, up))
  const snell = smoothstep(0.55, 0.92, up)
  const solar = vec3(0.95, 1.0, 1.0)
    .mul(pow(sunDot, 10))
    .mul(1.4)
    .mul(smoothstep(0.15, 0.65, up))
  const col = mix(lower, mix(upper, snellWindow, snell).add(solar), smoothstep(-0.15, 0.1, up))

  const envMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false })
  envMat.colorNode = col
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), envMat)
  envScene.add(sphere)
  const target = pmrem.fromScene(envScene, 0.02, 0.1, 100)
  return {
    texture: target.texture,
    dispose: () => {
      sphere.geometry.dispose()
      envMat.dispose()
      target.dispose()
      pmrem.dispose()
    }
  }
}

/**
 * Beer-Lambert blue-cyan water-column dome with overhead Snell's window and drifting caustic sunbeams.
 * Uses camera-centered world coordinates so depth tinting reacts naturally as the view tilts up or down.
 */
export function createUnderwaterDome(radius: number, uTime: THREE.Node<'float'>, uOpacity: THREE.Node<'float'>) {
  const dir = normalize(positionWorld.sub(cameraPosition))
  const up = dir.y
  const downDepth = float(1).sub(up).mul(1.85)
  const beerLambert = exp(vec3(0.55, 0.2, 0.12).negate().mul(downDepth))
  const baseColumn = vec3(0.13, 0.62, 0.75).mul(beerLambert)
  const snell = smoothstep(0.24, 0.9, up)
  const sunDir = normalize(vec3(0.28, 0.9, 0.34))
  const sunGlow = pow(max(dot(dir, sunDir), 1e-4), 7)
    .mul(0.55)
    .mul(smoothstep(0.05, 0.55, up))

  const beamAngle = dir.x.mul(7.5).add(dir.z.mul(5.8))
  const shafts = pow(
    max(
      sin(beamAngle.add(uTime.mul(0.55)))
        .mul(0.5)
        .add(0.5),
      1e-4
    ),
    2.6
  )
    .mul(
      pow(
        max(
          cos(dir.z.mul(9.2).sub(uTime.mul(0.4)))
            .mul(0.5)
            .add(0.5),
          1e-4
        ),
        2.0
      )
    )
    .mul(smoothstep(-0.35, 0.55, up))
    .mul(float(1).sub(snell.mul(0.45)))

  const horizonFade = smoothstep(-0.02, 0.36, up)
  const waterCol = mix(baseColumn, vec3(0.44, 0.88, 0.96), snell.mul(0.8))
    .add(vec3(0.28, 0.7, 0.8).mul(shafts.mul(0.42)))
    .add(vec3(0.75, 0.96, 1.0).mul(sunGlow))
  const col = mix(color('#0b4861'), waterCol, horizonFade)

  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    transparent: true,
    fog: false
  })
  mat.colorNode = vec4(col, uOpacity)
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 36, 24), mat)
  mesh.name = 'UnderwaterDome'
  mesh.frustumCulled = false
  return mesh
}

/**
 * Overhead rippled water-surface underside for the gallery so the top of the frame unmistakably reads as
 * submerged below a sunlit surface (Snell's window + internal reflection ripples) rather than open sky.
 */
export function createGalleryWaterSurface(y: number, uTime: THREE.Node<'float'>) {
  const geo = new THREE.PlaneGeometry(160, 160, 48, 48).rotateX(Math.PI / 2)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    pos.setY(i, y + Math.sin(x * 0.45 + z * 0.35) * 0.04 + Math.cos(z * 0.6 - x * 0.25) * 0.03)
  }
  geo.computeVertexNormals()
  const dir = normalize(positionWorld.sub(cameraPosition))
  const up = max(dir.y, 0)
  const snell = smoothstep(0.12, 0.52, up)
  const caust = causticPattern(positionWorld.xz.mul(0.85), uTime)
  const wave = sin(positionWorld.x.mul(1.8).add(uTime.mul(1.1))).mul(cos(positionWorld.z.mul(1.5).sub(uTime.mul(0.9))))
  const tirTint = vec3(0.09, 0.46, 0.62)
  const snellGlow = vec3(0.68, 0.96, 1.0).add(vec3(0.24, 0.36, 0.4).mul(caust.mul(0.75)))
  const col = mix(tirTint, snellGlow, snell).add(vec3(0.12, 0.28, 0.32).mul(wave.mul(0.5).add(0.5)))
  const distFade = float(1).sub(smoothstep(24, 72, length(positionWorld.xz)))

  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    fog: false
  })
  mat.colorNode = vec4(col, mix(0.58, 0.9, snell).mul(distFade))
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'GalleryWaterSurface'
  return mesh
}

/** Rippled gallery seabed that slopes gently upward into misty cyan fog so no sharp beach horizon appears. */
export function createGallerySeabed(uTime: THREE.Node<'float'>) {
  const bedGeo = new THREE.PlaneGeometry(160, 160, 110, 110).rotateX(-Math.PI / 2)
  const bedPos = bedGeo.attributes.position
  for (let i = 0; i < bedPos.count; i++) {
    const x = bedPos.getX(i)
    const z = bedPos.getZ(i)
    const r = Math.hypot(x, z)
    const ripple = Math.sin(x * 2.1 + Math.cos(z * 1.4) * 0.7) * 0.032 + Math.cos(z * 1.7 - x * 0.9) * 0.02
    const slope = Math.min(0.6, Math.max(0, r - 6) * 0.012)
    bedPos.setY(i, -0.78 + ripple + slope)
  }
  bedGeo.computeVertexNormals()
  const bedMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
  const grain = mx_noise_float(vec3(positionWorld.x.mul(7), 0, positionWorld.z.mul(7)))
  const sandBase = mix(vec3(0.18, 0.25, 0.23), vec3(0.29, 0.34, 0.28), grain.mul(0.5).add(0.5))
  const caust = causticPattern(positionWorld.xz.mul(1.15), uTime)
  bedMat.colorNode = sandBase.mul(float(1).add(caust.mul(1.25))).add(vec3(0.12, 0.34, 0.38).mul(caust.mul(0.42)))
  const seabed = new THREE.Mesh(bedGeo, bedMat)
  seabed.receiveShadow = true
  seabed.name = 'GallerySeabed'
  return seabed
}

/**
 * Instanced camera-facing marine snow flecks wrapping seamlessly inside a box around the camera.
 * Clips strictly below `uWaterLevel` so particles never appear above the water surface.
 */
export function createMarineSnow(
  count: number,
  boxSize: [number, number, number],
  uTime: THREE.Node<'float'>,
  uWaterLevel: THREE.Node<'float'>
) {
  const geo = new THREE.InstancedBufferGeometry()
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3)
  )
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2))
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1))

  const rand = mulberry32(4207)
  const aRand = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    aRand[i * 4] = rand()
    aRand[i * 4 + 1] = rand()
    aRand[i * 4 + 2] = rand()
    aRand[i * 4 + 3] = rand()
  }
  geo.setAttribute('aSnow', new THREE.InstancedBufferAttribute(aRand, 4))
  geo.instanceCount = count
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6)

  const aSnow = attribute('aSnow', 'vec4')
  const box = vec3(...boxSize)
  const half = box.mul(0.5)
  const fall = uTime.mul(mix(0.05, 0.14, aSnow.w))
  const sway = vec3(
    sin(uTime.mul(0.55).add(aSnow.w.mul(19))).mul(0.14),
    float(0),
    cos(uTime.mul(0.45).add(aSnow.x.mul(17))).mul(0.14)
  )
  const basePos = vec3(aSnow.x, aSnow.y, aSnow.z)
    .mul(box)
    .add(vec3(0, fall.negate(), 0))
    .add(sway)
  const wrapped = fract(basePos.sub(cameraPosition).add(half).div(box)).mul(box).sub(half).add(cameraPosition)

  const camRight = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
  const camUp = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz
  const size = mix(0.0055, 0.015, aSnow.w)

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: true
  })
  mat.positionNode = wrapped
    .add(camRight.mul(positionGeometry.x.mul(size)))
    .add(camUp.mul(positionGeometry.y.mul(size)))
  const radial = float(1).sub(smoothstep(0.08, 0.5, length(uv().sub(0.5))))
  const belowSurface = float(1).sub(smoothstep(uWaterLevel.sub(0.35), uWaterLevel.sub(0.08), wrapped.y))
  const glint = mix(
    0.26,
    0.62,
    pow(
      max(
        sin(uTime.mul(1.8).add(aSnow.w.mul(40)))
          .mul(0.5)
          .add(0.5),
        1e-4
      ),
      2.0
    )
  )
  mat.colorNode = vec4(vec3(0.76, 0.94, 0.99), radial.mul(glint).mul(belowSurface))

  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'MarineSnow'
  mesh.frustumCulled = false
  return mesh
}

/** Finds a gentle, completely dry coastal meadow site well clear of sea level and river banks. */
export function findDryLivestockSite(frame: LocalFrame, seaLevel: number): [number, number] | null {
  const probe = createSample(8)
  for (let r = 18; r <= 200; r += 6) {
    for (let k = 0; k < 24; k++) {
      const ang = (k / 24) * Math.PI * 2
      const x = Math.cos(ang) * r
      const z = Math.sin(ang) * r
      frame.sample(x, z, probe, 1)
      if (!Number.isNaN(probe.waterLevel) || probe.elevation <= seaLevel + 2.2 || probe.river > 0.08) continue
      const sx = (frame.height(x + 1.5, z) - frame.height(x - 1.5, z)) / 3
      const sz = (frame.height(x, z + 1.5) - frame.height(x, z - 1.5)) / 3
      if (Math.hypot(sx, sz) > 0.32) continue

      let dryClear = true
      for (const ring of [4.2, 7.2]) {
        for (const [ox, oz] of [
          [ring, 0],
          [-ring, 0],
          [0, ring],
          [0, -ring],
          [ring * 0.7, ring * 0.7],
          [-ring * 0.7, ring * 0.7],
          [ring * 0.7, -ring * 0.7],
          [-ring * 0.7, -ring * 0.7]
        ]) {
          frame.sample(x + ox, z + oz, probe, 1)
          if (!Number.isNaN(probe.waterLevel) || probe.elevation <= seaLevel + 1.6 || probe.river > 0.12) {
            dryClear = false
            break
          }
        }
        if (!dryClear) break
      }
      if (dryClear) return [x, z]
    }
  }
  return null
}

/** Grounds all 6 Blender livestock GLBs on the chosen dry pasture site with feet flush on terrain. */
export function mountLivestockHerd(
  group: THREE.Group,
  templates: ReadonlyMap<string, THREE.Object3D>,
  frame: LocalFrame,
  seaLevel: number
): [number, number] | null {
  const site = findDryLivestockSite(frame, seaLevel)
  if (!site) return null
  const [px, pz] = site
  const probe = createSample(8)
  const box = new THREE.Box3()
  group.clear()
  BLENDER_LIVESTOCK_IDS.forEach((id, i) => {
    const tpl = templates.get(id)
    if (!tpl) return
    const [dx, dz, yaw] = LIVESTOCK_OFFSETS[i]
    frame.sample(px + dx, pz + dz, probe, 1)
    const dry = Number.isNaN(probe.waterLevel) && probe.river <= 0.12
    const ax = dry ? px + dx : px
    const az = dry ? pz + dz : pz
    const inst = cloneBlenderTemplate(tpl)
    inst.rotation.y = yaw
    inst.updateMatrixWorld(true)
    box.setFromObject(inst)
    const minY = Number.isFinite(box.min.y) ? box.min.y : 0
    inst.position.set(ax, frame.height(ax, az) - minY - 0.015, az)
    group.add(inst)
  })
  return [px, pz]
}

const COAST_SPECIES: VegetationSpecies[] = [
  // Plains & Utah scrub + dry woodland
  {
    name: 'sagebrush',
    density: 0.45,
    group: 'shrub',
    spacing: 2.8,
    maxSlope: 0.82,
    cluster: { scale: 42, threshold: 0.36, strength: 0.72 }
  },
  {
    name: 'rabbitbrush',
    density: 0.35,
    group: 'shrub',
    spacing: 2.8,
    maxSlope: 0.82,
    cluster: { scale: 38, threshold: 0.4, strength: 0.7 }
  },
  {
    name: 'bunchgrass',
    density: 0.5,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.85,
    cluster: { scale: 26, threshold: 0.34, strength: 0.72 }
  },
  {
    name: 'savannahGrass',
    density: 0.38,
    group: 'understory',
    spacing: 2.0,
    maxSlope: 0.84,
    cluster: { scale: 30, threshold: 0.38, strength: 0.7 }
  },
  {
    name: 'juniper',
    density: 0.3,
    group: 'aridWoodland',
    spacing: 7.2,
    maxSlope: 0.74,
    cluster: { scale: 68, threshold: 0.42, strength: 0.76 }
  },
  {
    name: 'pinyon',
    density: 0.22,
    group: 'aridWoodland',
    spacing: 8.0,
    maxSlope: 0.74,
    cluster: { scale: 76, threshold: 0.46, strength: 0.76 }
  },
  {
    name: 'scrubOak',
    density: 0.26,
    group: 'aridWoodland',
    spacing: 6.5,
    maxSlope: 0.76,
    cluster: { scale: 65, threshold: 0.42, strength: 0.74 }
  },
  // Temperate coastal & riparian woodland
  {
    name: 'oak',
    density: 0.28,
    group: 'broadleaf',
    spacing: 9.5,
    maxSlope: 0.65,
    cluster: { scale: 95, threshold: 0.42, strength: 0.78 }
  },
  {
    name: 'beech',
    density: 0.2,
    group: 'broadleaf',
    spacing: 9.5,
    maxSlope: 0.65,
    cluster: { scale: 100, threshold: 0.45, strength: 0.78 }
  },
  {
    name: 'cottonwood',
    density: 0.24,
    group: 'broadleaf',
    spacing: 10.0,
    maxSlope: 0.6,
    cluster: { scale: 88, threshold: 0.44, strength: 0.78 }
  },
  {
    name: 'fern',
    density: 0.3,
    group: 'understory',
    spacing: 2.1,
    maxSlope: 0.8,
    cluster: { scale: 26, threshold: 0.44, strength: 0.72 }
  },
  { name: 'boulder', density: 0.12 },
  { name: 'rock', density: 0.18 }
]
const SMALL_COAST_RE = /^(?:sagebrush|rabbitbrush|bunchgrass|savannahGrass|fern|boulder|rock)(?:#|$)/

export interface CoastalFloraHandle {
  scatter: Scatter
  grass: Grass
  setOrigin: (origin: readonly number[]) => void
  dispose: () => void
}

/**
 * Populates bare coastal river-mouth banks with water-masked Plains/Utah scrub (`sagebrush`, `rabbitbrush`,
 * `bunchgrass`, `juniper`, …), temperate trees, and view-safe `detail: 'ambient'` `Grass` (`frame` + `origin`
 * + `setOrigin`) strictly above sea and river water levels.
 */
export async function createCoastalFlora(opts: {
  world: World
  frame: LocalFrame
  origin: readonly number[]
  camera: THREE.Camera
  scene: THREE.Scene
  renderer: THREE.WebGPURenderer
  sun: THREE.DirectionalLight | null
  livestockCenter: [number, number] | null
  cameraPoints?: readonly (readonly [number, number])[]
  onProgress?: (fraction: number, detail: string) => void
}): Promise<CoastalFloraHandle> {
  const { world, frame, origin, camera, scene, renderer, sun, livestockCenter, cameraPoints = [], onProgress } = opts
  const seaLevel = world.options.seaLevel
  const floraSample = createSample(8)
  const nbrSample = createSample(8)
  const grassSample = createSample(8)
  const grassDensitySample = createSample(8)
  const grassColorSample = createSample(8)

  const isDryPoint = (lx: number, lz: number, bufferM: number, minAboveSea: number, minAboveWater: number): boolean => {
    frame.sample(lx, lz, floraSample, 1)
    const localSea = seaLevel - globeDrop(lx, lz)
    if (floraSample.elevation < localSea + minAboveSea) return false
    if (!Number.isNaN(floraSample.waterLevel) && floraSample.elevation <= floraSample.waterLevel + minAboveWater)
      return false
    if (floraSample.river > 0.2) return false
    if (floraSample.temperature < world.options.ground.snowTemperature) return false
    if (bufferM > 0) {
      for (const [ox, oz] of [
        [bufferM, 0],
        [-bufferM, 0],
        [0, bufferM],
        [0, -bufferM]
      ]) {
        frame.sample(lx + ox, lz + oz, nbrSample, 1)
        const nSea = seaLevel - globeDrop(lx + ox, lz + oz)
        if (nbrSample.elevation < nSea + minAboveSea * 0.75) return false
        if (!Number.isNaN(nbrSample.waterLevel) && nbrSample.elevation <= nbrSample.waterLevel + minAboveWater)
          return false
        if (nbrSample.river > 0.22) return false
      }
    }
    return true
  }

  const seed = typeof world.options.seed === 'number' ? world.options.seed : 26
  const scatterLayers = await createVegetationLayers({
    species: COAST_SPECIES,
    variants: 1,
    seed,
    simplifiedDetail: 0.35,
    castShadow: true,
    renderer: null,
    onProgress: (done, total, detail) => onProgress?.((total > 0 ? done / total : 1) * 0.6, detail),
    density: (name, lx, lz) => {
      const isSmall = SMALL_COAST_RE.test(name)
      for (const [cx, cz] of cameraPoints) {
        if (Math.hypot(lx - cx, lz - cz) < (isSmall ? 4.5 : 10.5)) return 0
      }
      if (livestockCenter) {
        const dHerd = Math.hypot(lx - livestockCenter[0], lz - livestockCenter[1])
        if (dHerd < (isSmall ? 5.5 : 12.5)) return 0
      }
      if (!isDryPoint(lx, lz, isSmall ? 1.4 : 2.8, isSmall ? 0.85 : 1.35, isSmall ? 0.55 : 0.8)) return 0

      let w = 0
      for (let k = 0; k < floraSample.count; k++) {
        const entry = world.options.biomes[floraSample.biomes[k]]?.scatter.find((e) => e.species === name)
        if (entry) w += floraSample.weights[k] * entry.probability
      }
      if (w > 0) return Math.min(1, w * (isSmall ? 1.25 : 0.95))
      const aboveSea = floraSample.elevation - (seaLevel - globeDrop(lx, lz))
      const shoreFade = THREE.MathUtils.smoothstep(aboveSea, 0.8, 2.2)
      if (name === 'sagebrush' || name === 'bunchgrass') return 0.58 * shoreFade
      if (name === 'rabbitbrush' || name === 'savannahGrass') return 0.44 * shoreFade
      if (name === 'juniper' || name === 'scrubOak' || name === 'pinyon') {
        return 0.32 * THREE.MathUtils.smoothstep(aboveSea, 1.4, 4.2)
      }
      if (name === 'cottonwood' && floraSample.valley > 0.12) return 0.24 * shoreFade
      if (name === 'rock' || name === 'boulder') return 0.18
      return 0
    }
  })

  const scatter = Scatter.create({
    camera,
    scene,
    frame,
    origin,
    terrain: frame.height,
    layers: scatterLayers,
    seed,
    maxDistance: 360,
    buildBudget: 3
  })

  const baseStyle = grassPresets.utahSteppe
  const bc0 = new THREE.Color(baseStyle.baseColor)
  const bc1 = new THREE.Color(baseStyle.tipColor)
  const bm = [bc0.r * 0.45 + bc1.r * 0.55, bc0.g * 0.45 + bc1.g * 0.55, bc0.b * 0.45 + bc1.b * 0.55]
  const biomeTintTable = new Float32Array(world.options.biomes.length * 3)
  const tc0 = new THREE.Color()
  const tc1 = new THREE.Color()
  const gc = new THREE.Color()
  for (let i = 0; i < world.options.biomes.length; i++) {
    const b = world.options.biomes[i]
    const pName = (b.grass.preset && b.grass.preset in grassPresets ? b.grass.preset : 'utahSteppe') as PresetName
    const st = grassPresets[pName]
    tc0.set(st.baseColor)
    tc1.set(st.tipColor)
    gc.set(b.groundTint)
    const tr = (tc0.r * 0.45 + tc1.r * 0.55) * 0.72 + bm[0] * gc.r * 1.25 * 0.28
    const tg = (tc0.g * 0.45 + tc1.g * 0.55) * 0.72 + bm[1] * gc.g * 1.25 * 0.28
    const tb = (tc0.b * 0.45 + tc1.b * 0.55) * 0.72 + bm[2] * gc.b * 1.25 * 0.28
    biomeTintTable[i * 3] = Math.min(1.45, Math.max(0.72, (tr + 0.04) / (bm[0] + 0.04)))
    biomeTintTable[i * 3 + 1] = Math.min(1.45, Math.max(0.72, (tg + 0.04) / (bm[1] + 0.04)))
    biomeTintTable[i * 3 + 2] = Math.min(1.45, Math.max(0.72, (tb + 0.04) / (bm[2] + 0.04)))
  }

  const grassTerrain = (lx: number, lz: number): number => {
    frame.sample(lx, lz, grassSample, 1)
    const localSea = seaLevel - globeDrop(lx, lz)
    if (grassSample.elevation < localSea + 0.85) return NaN
    if (!Number.isNaN(grassSample.waterLevel) && grassSample.elevation <= grassSample.waterLevel + 0.55) return NaN
    if (grassSample.river > 0.2) return NaN
    if (grassSample.temperature < world.options.ground.snowTemperature) return NaN
    for (const [ox, oz] of [
      [1.0, 0],
      [-1.0, 0],
      [0, 1.0],
      [0, -1.0]
    ]) {
      frame.sample(lx + ox, lz + oz, nbrSample, 1)
      if (!Number.isNaN(nbrSample.waterLevel) && nbrSample.elevation <= nbrSample.waterLevel + 0.45) return NaN
      if (nbrSample.river > 0.22) return NaN
    }
    return grassSample.elevation
  }

  const grassDensity = (lx: number, lz: number): number => {
    frame.sample(lx, lz, grassDensitySample, 1)
    const localSea = seaLevel - globeDrop(lx, lz)
    if (grassDensitySample.elevation < localSea + 0.85) return 0
    if (
      !Number.isNaN(grassDensitySample.waterLevel) &&
      grassDensitySample.elevation <= grassDensitySample.waterLevel + 0.55
    ) {
      return 0
    }
    if (grassDensitySample.river > 0.2) return 0
    const seaFade = THREE.MathUtils.smoothstep(grassDensitySample.elevation, localSea + 0.85, localSea + 2.4)
    const riverFade = THREE.MathUtils.smoothstep(0.2, 0.08, grassDensitySample.river)
    const snowTemp = world.options.ground.snowTemperature
    const snowFade = THREE.MathUtils.smoothstep(grassDensitySample.temperature, snowTemp, snowTemp + 3.0)
    // Short grazed pasture around livestock so small chickens remain clearly visible.
    const herdFade = livestockCenter
      ? THREE.MathUtils.lerp(
          0.32,
          1.0,
          THREE.MathUtils.smoothstep(Math.hypot(lx - livestockCenter[0], lz - livestockCenter[1]), 3.5, 8.5)
        )
      : 1
    let cov = 0.48
    for (let k = 0; k < grassDensitySample.count; k++) {
      const b = world.options.biomes[grassDensitySample.biomes[k]]
      if (b?.grass.preset) cov += grassDensitySample.weights[k] * b.grass.coverage * 0.45
    }
    return Math.min(1, cov * seaFade * riverFade * snowFade * herdFade)
  }

  const grassRgb: [number, number, number] = [1, 1, 1]
  const grassColor = (lx: number, lz: number): [number, number, number] => {
    frame.sample(lx, lz, grassColorSample, 1)
    let r = 0
    let g = 0
    let b = 0
    let wSum = 0
    for (let k = 0; k < grassColorSample.count; k++) {
      const idx = grassColorSample.biomes[k]
      const w = grassColorSample.weights[k]
      r += biomeTintTable[idx * 3] * w
      g += biomeTintTable[idx * 3 + 1] * w
      b += biomeTintTable[idx * 3 + 2] * w
      wSum += w
    }
    if (wSum <= 1e-4) return [1, 1, 1]
    grassRgb[0] = r / wSum
    grassRgb[1] = g / wSum
    grassRgb[2] = b / wSum
    return grassRgb
  }

  const grass = await Grass.create({
    camera,
    scene,
    renderer,
    frame,
    origin,
    terrain: grassTerrain,
    sun,
    preset: 'utahSteppe',
    detail: 'ambient',
    tileSize: 25,
    // Same reach as the shared demo world's ambient grass. Past the last LOD (110 m) the biome turf
    // (`ground.grassCover`) already reads as grass, and blades there are sub-pixel specks. 175 m cost
    // 180 tiles / ~94k blades for them; 110 m costs 82 / ~43k (grass #05).
    maxDistance: 110,
    maxBladeHeight: 0.3,
    cameraClearance: 2.6,
    maxSlope: 0.82,
    density: grassDensity,
    sampleColor: grassColor,
    buildBudget: 3,
    onProgress: (f, d) => onProgress?.(0.6 + f * 0.4, d)
  })
  grass.setOrigin(origin, frame)
  scatter.setOrigin(origin, frame)

  return {
    scatter,
    grass,
    setOrigin: (nextOrigin: readonly number[]) => {
      grass.setOrigin(nextOrigin, frame)
      scatter.setOrigin(nextOrigin, frame)
    },
    dispose: () => {
      grass.dispose()
      scatter.dispose()
      disposeLayers(scatterLayers)
    }
  }
}
