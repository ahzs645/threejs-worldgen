import * as THREE from 'three/webgpu'
import {
  cameraPosition,
  clamp,
  distance,
  float,
  fwidth,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalView,
  positionWorld,
  smoothstep,
  vec3
} from 'three/tsl'
import { createSample, type World } from 'threejs-biomes'
import { Grass, GrassMap } from 'threejs-grass'
import {
  PROP_KIND_IDS,
  PROP_KINDS,
  Props,
  ROAD_PART,
  RoadPath,
  bump,
  computeNormals,
  decorateRoads,
  planPowerLine,
  type DecorateOptions,
  type PropPlacement,
  type RoadNetworkLike
} from 'threejs-props'
import { Scatter, disposeLayers, type ScatterLayer } from 'threejs-scatter'
import { createVegetationLayers, setTreeEnvironment, type VegetationSpecies } from 'threejs-trees'
import { warmGrassAsync, yieldToMain } from '../../shared/loading'
import {
  applyMaterialStatesTo,
  createMaterialStateUniforms,
  setMaterialStateUniforms,
  type MaterialStateUniforms,
  type MaterialStates
} from 'threejs-weathering'

export const C: [number, number] = [-3000, 2000]
export const G: [number, number] = [C[0] - 130, C[1] - 260]
export const R = 140
export const avenue = { width: 10, sidewalk: 3 }
export const street = { width: 7, sidewalk: 2 }
export const jx = street.width / 2 + street.sidewalk
export const jz = avenue.width / 2 + avenue.sidewalk

export const inGallery = (x: number, z: number): boolean =>
  x >= G[0] - 6 && x <= G[0] + 110 && z >= G[1] - 20 && z <= G[1] + 106

export const smooth01 = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export const smoothCurve = (pts: [number, number][], segs = 4): [number, number][] => {
  const out: [number, number][] = [pts[0], pts[1]]
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1],
      p1 = pts[i],
      p2 = pts[i + 1],
      p3 = pts[Math.min(pts.length - 1, i + 2)]
    for (let s = 1; s <= segs; s++) {
      const t = s / segs,
        t2 = t * t,
        t3 = t2 * t
      out.push([
        0.5 *
          (2 * p1[0] +
            (-p0[0] + p2[0]) * t +
            (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
            (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 *
          (2 * p1[1] +
            (-p0[1] + p2[1]) * t +
            (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
            (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
      ])
    }
  }
  return out
}

const westCtrl: [number, number][] = [
  [C[0] - jx, C[1]],
  [C[0] - 28, C[1]],
  [C[0] - 78, C[1]],
  [C[0] - 145, C[1] - 12],
  [C[0] - 235, C[1] - 38],
  [C[0] - 335, C[1] - 58],
  [C[0] - 450, C[1] - 52]
]
const northCtrl: [number, number][] = [
  [C[0], C[1] - jz],
  [C[0], C[1] - 30],
  [C[0], C[1] - 75],
  [C[0] - 14, C[1] - 150],
  [C[0] - 46, C[1] - 240],
  [C[0] - 96, C[1] - 340],
  [C[0] - 170, C[1] - 450]
]
const southCtrl: [number, number][] = [
  [C[0], C[1] + jz],
  [C[0], C[1] + 30],
  [C[0], C[1] + 75],
  [C[0] + 15, C[1] + 150],
  [C[0] + 48, C[1] + 240],
  [C[0] + 72, C[1] + 340],
  [C[0] + 62, C[1] + 450]
]

export const eastCtrl: [number, number][] = [
  [C[0] + jx, C[1]],
  [C[0] + R, C[1]]
]
export const westPts = smoothCurve(westCtrl, 4)
export const northPts = smoothCurve(northCtrl, 4)
export const southPts = smoothCurve(southCtrl, 4)
export const rural = smoothCurve(
  [
    [C[0] + R, C[1]],
    [C[0] + 230, C[1] + 25],
    [C[0] + 330, C[1] + 10],
    [C[0] + 440, C[1] + 60],
    [C[0] + 560, C[1] + 40],
    [C[0] + 720, C[1] + 5],
    [C[0] + 900, C[1] - 60],
    [C[0] + 1080, C[1] - 120]
  ],
  3
)

export const dirtP0: [number, number] = [C[0] + 330, C[1] + 10]
const dirtP1: [number, number] = [C[0] + 345, C[1] - 60]
const dirtLen01 = Math.hypot(dirtP1[0] - dirtP0[0], dirtP1[1] - dirtP0[1])
export const dirtUx = (dirtP1[0] - dirtP0[0]) / dirtLen01
export const dirtUz = (dirtP1[1] - dirtP0[1]) / dirtLen01
export const dirtLx = -dirtUz
export const dirtLz = dirtUx
export const dirtApronEnd = 7.5
export const dirtStart: [number, number] = [dirtP0[0] + dirtUx * dirtApronEnd, dirtP0[1] + dirtUz * dirtApronEnd]
export const dirtPts = smoothCurve(
  [
    dirtStart,
    dirtP1,
    [C[0] + 330, C[1] - 160],
    [C[0] + 310, C[1] - 260],
    [C[0] + 275, C[1] - 375],
    [C[0] + 245, C[1] - 490]
  ],
  3
)

export const BLENDER_PROP_IDS = [
  'prop-picnic-table',
  'prop-cart-corral',
  'clutter-ac',
  'clutter-vent',
  'clutter-skylight',
  'clutter-dish',
  'farm-concrete-silo',
  'farm-harvestore-silo',
  'farm-water-trough',
  'farm-round-bale',
  'crop-corn-stalk',
  'crop-wheat-tuft'
] as const

interface ArmSeg {
  ax: number
  az: number
  dx: number
  dz: number
  len: number
  invL2: number
  s0: number
}

interface ArmChain {
  hw: number
  roadHw: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  segs: ArmSeg[]
}

const buildArmChain = (pts: [number, number][], hw: number, roadHw: number, startDist: number): ArmChain => {
  const segs: ArmSeg[] = []
  let sAcc = startDist
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity
  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
    if (i > 0) {
      const [ax, az] = pts[i - 1]
      const dx = x - ax,
        dz = z - az,
        len = Math.hypot(dx, dz) || 1
      segs.push({ ax, az, dx, dz, len, invL2: 1 / (len * len), s0: sAcc })
      sAcc += len
    }
  }
  return { hw, roadHw, minX, maxX, minZ, maxZ, segs }
}

const urbanArms: ArmChain[] = [
  buildArmChain(westPts, jz, avenue.width / 2, jx),
  buildArmChain(eastCtrl, jz, avenue.width / 2, jx),
  buildArmChain(northPts, jx, street.width / 2, jz),
  buildArmChain(southPts, jx, street.width / 2, jz)
]

const ruralArms: ArmChain[] = [buildArmChain(rural, 2.5, 2.5, 0), buildArmChain([dirtP0, ...dirtPts], 1.6, 1.6, 0)]

const nearestArm = (chains: ArmChain[], x: number, z: number) => {
  let bestD = Infinity,
    bestRoadD = Infinity,
    bestCx = x,
    bestCz = z,
    bestS = 0
  for (const arm of chains) {
    const boxDx = Math.max(arm.minX - x, 0, x - arm.maxX)
    const boxDz = Math.max(arm.minZ - z, 0, z - arm.maxZ)
    if (Math.hypot(boxDx, boxDz) - arm.hw >= bestD) continue
    for (const seg of arm.segs) {
      const t = Math.max(0, Math.min(1, ((x - seg.ax) * seg.dx + (z - seg.az) * seg.dz) * seg.invL2))
      const cx = seg.ax + seg.dx * t,
        cz = seg.az + seg.dz * t
      const dist = Math.hypot(x - cx, z - cz)
      const d = dist - arm.hw
      if (d < bestD) {
        bestD = d
        bestRoadD = dist - arm.roadHw
        bestCx = cx
        bestCz = cz
        bestS = seg.s0 + seg.len * t
      }
    }
  }
  return { d: bestD, roadD: bestRoadD, cx: bestCx, cz: bestCz, s: bestS }
}

/** Signed distance outside all urban junction + arm sidewalks (`<= 0` inside sidewalks/junction). */
export const urbanSidewalkDist = (x: number, z: number): number => {
  let d = Math.max(Math.abs(x - C[0]) - jx, Math.abs(z - C[1]) - jz)
  if (Math.abs(x - C[0]) < 490 && Math.abs(z - C[1]) < 490) {
    const near = nearestArm(urbanArms, x, z)
    if (near.d < d) d = near.d
  }
  return d
}

/** Signed distance outside the urban asphalt carriageway cross & arms (`<= 0` inside asphalt). */
export const urbanAsphaltDist = (x: number, z: number): number => {
  const dx = Math.abs(x - C[0]),
    dz = Math.abs(z - C[1])
  const inJuncCross = Math.min(Math.max(dx - jx, dz - avenue.width / 2), Math.max(dx - street.width / 2, dz - jz))
  let d = inJuncCross
  if (dx < 490 && dz < 490) {
    const near = nearestArm(urbanArms, x, z)
    if (near.roadD < d) d = near.roadD
  }
  return d
}

type RoadSeg = { ax: number; az: number; dx: number; dz: number; invL2: number; hw: number; urban: boolean }
type RoadBranch = { minX: number; maxX: number; minZ: number; maxZ: number; segs: RoadSeg[] }

const makeBranch = (pts: [number, number][], hw: number, urban: boolean): RoadBranch => {
  const segs: RoadSeg[] = []
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity
  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
    if (i > 0) {
      const [ax, az] = pts[i - 1]
      const dx = x - ax,
        dz = z - az
      segs.push({ ax, az, dx, dz, invL2: 1 / (dx * dx + dz * dz || 1), hw, urban })
    }
  }
  const pad = hw + 32
  return { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad, segs }
}

const roadBranches: RoadBranch[] = [
  makeBranch(eastCtrl, jz + 0.4, true),
  makeBranch(westPts, jz + 0.4, true),
  makeBranch(northPts, jx + 0.4, true),
  makeBranch(southPts, jx + 0.4, true),
  makeBranch(rural, 3.3, false),
  makeBranch([dirtP0, ...dirtPts], 2.5, false)
]

export const roadClearance = (x: number, z: number): { distFromEdge: number; isUrban: boolean } => {
  let minD = Math.max(Math.abs(x - C[0]) - (jx + 0.4), Math.abs(z - C[1]) - (jz + 0.4))
  let isUrban = minD < 25
  for (const br of roadBranches) {
    if (x < br.minX || x > br.maxX || z < br.minZ || z > br.maxZ) continue
    for (const s of br.segs) {
      const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) * s.invL2))
      const d = Math.hypot(s.ax + s.dx * t - x, s.az + s.dz * t - z) - s.hw
      if (d < minD) {
        minD = d
        isUrban = s.urban
      }
    }
  }
  const dApron = Math.hypot(x - dirtP0[0], z - dirtP0[1]) - 5.2
  if (z < dirtP0[1] + 1 && dApron < minD) {
    minD = dApron
    isUrban = false
  }
  return { distFromEdge: minD, isUrban }
}

export interface PropsLandscape {
  juncGround: number
  galElev: number
  urbanH: (x: number, z: number) => number
  H: (x: number, z: number) => number
  hillyFrame: World['frame']
}

/**
 * Builds the coherent countryside + road-corridor heightfield around `C`, `G`, `rural`, and `pylons`:
 * damps extreme regional cliff slopes across the props valley, levels the gallery terrace `G`, grades
 * all 4 urban arms seamlessly across their full sidewalk width (`urbanSidewalkDist`), and keeps rural
 * lanes level cross-sectionally without clipping.
 */
export function createPropsLandscape(world: World): PropsLandscape {
  const cBase = world.height(C[0], C[1])
  const gentleWorld = (x: number, z: number) => {
    const dVal = smooth01(380, 1450, Math.hypot(x - (C[0] + 60), z - C[1]))
    return cBase + (world.height(x, z) - cBase) * (0.06 + 0.94 * dVal)
  }

  const hillOffset = (x: number, z: number) => {
    const dCity = smooth01(65, 195, Math.hypot(x - C[0], z - C[1]))
    const gx = Math.max(0, G[0] - 8 - x, x - (G[0] + 112))
    const gz = Math.max(0, G[1] - 22 - z, z - (G[1] + 108))
    const dGal = smooth01(12, 75, Math.hypot(gx, gz))
    const dRural = smooth01(46, 135, Math.hypot(x - (C[0] + 325), z - (C[1] + 15)))
    const dFar = smooth01(180, 900, Math.hypot(x - (C[0] + 100), z - (C[1] + 80)))
    const n1 = Math.sin(x * 0.0055 + 0.4) * Math.cos(z * 0.0048 - 0.6) * 0.5 + 0.5
    const n2 = Math.sin(x * 0.013 - z * 0.011 + 1.1) * 0.5 + 0.5
    const mid = (3.5 + n1 * 9.5 + n2 * 4.5) * dCity * dGal * dRural
    const ridge =
      (12 + (Math.sin(x * 0.0021 + 0.3) * Math.cos(z * 0.0019 + 0.8) * 0.5 + 0.5) * 26 + n1 * 10) * dFar * dGal * dCity
    return mid + ridge
  }

  const unflatH = (x: number, z: number) => gentleWorld(x, z) + hillOffset(x, z)
  const galElev = unflatH(G[0] + 50, G[1] + 40)
  const galDist = (x: number, z: number) =>
    Math.hypot(Math.max(0, G[0] - 8 - x, x - (G[0] + 112)), Math.max(0, G[1] - 22 - z, z - (G[1] + 108)))

  const baseWithGal = (x: number, z: number) => {
    const r = unflatH(x, z)
    const t = smooth01(0, 42, galDist(x, z))
    return galElev * (1 - t) + r * t
  }

  const juncGround = baseWithGal(C[0], C[1])

  const urbanH = (x: number, z: number): number => {
    const bg = baseWithGal(x, z)
    const dx = Math.abs(x - C[0]),
      dz = Math.abs(z - C[1])
    if (dx < 505 && dz < 505) {
      const jEx = Math.max(0, dx - (jx + 3.5))
      const jEz = Math.max(0, dz - (jz + 3.5))
      const dJunc = Math.hypot(jEx, jEz)
      if (dJunc <= 0) return juncGround

      const near = nearestArm(urbanArms, x, z)
      const sBlend = smooth01(14, 78, near.s)
      const armTarget = juncGround * (1 - sBlend) + baseWithGal(near.cx, near.cz) * sBlend
      const armW = 1 - smooth01(0.8, 18, near.d)
      const juncW = 1 - smooth01(0, 14, dJunc)
      const wTotal = Math.max(armW, juncW)
      if (wTotal > 0) {
        const roadElev = (juncGround * juncW + armTarget * armW) / (juncW + armW)
        return bg * (1 - wTotal) + roadElev * wTotal
      }
    }

    // Gently level cross-slope under rural gravel road & dirt lane so shoulders stay flush.
    if (x > C[0] + 125 && x < C[0] + 1110 && z > C[1] - 520 && z < C[1] + 100) {
      const rNear = nearestArm(ruralArms, x, z)
      if (rNear.d < 6.5) {
        const rw = 1 - smooth01(0.8, 6.5, rNear.d)
        const rElev = baseWithGal(rNear.cx, rNear.cz)
        return bg * (1 - rw) + rElev * rw
      }
    }
    return bg
  }

  const lawnBerm = (x: number, z: number): number => {
    if (Math.abs(x - C[0]) > 490 || Math.abs(z - C[1]) > 490) return 0
    const d = urbanSidewalkDist(x, z)
    if (d <= -0.08 || d >= 9.0) return 0
    return 0.16 * smooth01(-0.08, 0.25, d) * (1 - smooth01(2.2, 9.0, d))
  }

  const H = (x: number, z: number) => urbanH(x, z) + lawnBerm(x, z)
  const hillyFrame = Object.create(world.frame) as World['frame']
  hillyFrame.height = H
  hillyFrame.sample = (x, z, out) => {
    const s = world.frame.sample(x, z, out)
    s.elevation = H(x, z)
    return s
  }

  return { juncGround, galElev, urbanH, H, hillyFrame }
}

export interface PropsScenePlan {
  gallery: PropPlacement[]
  ruralWell: PropPlacement
  net: RoadNetworkLike
  lots: {
    district: string
    building: number
    frontage: { x: number; z: number; nx: number; nz: number; edge: number }
  }[]
  pylons: PropPlacement[]
  placementsFor: (decorate: DecorateOptions) => PropPlacement[]
}

/** Deterministic prop gallery, town junction network, rural lots, and pylon line shared by vanilla & R3F. */
export function buildPropsScenePlan(world: World, landscape: PropsLandscape): PropsScenePlan {
  const { H, urbanH, hillyFrame } = landscape
  const gallery: PropPlacement[] = []
  PROP_KIND_IDS.forEach((kind, row) => {
    if (kind === 'pylon' || kind === 'power-pole') return
    const step = kind === 'bus-stop' ? 6 : kind === 'fence' ? 3.5 : 3
    let col = 0
    for (const variant of PROP_KINDS[kind].variants)
      for (let seed = 1; seed <= 3; seed++, col++) {
        const x = G[0] + col * step,
          z = G[1] + row * 7
        gallery.push({ kind, variant, seed: seed * 7919 + row, x, y: H(x, z), z, yaw: 0, length: 3 })
      }
  })
  for (const [i, variant] of ['wood', 'concrete'].entries())
    for (let k = 0; k < 3; k++) {
      const x = G[0] + 70 + i * 8,
        z = G[1] + k * 30
      gallery.push({ kind: 'power-pole', variant, seed: k + i * 10, x, y: H(x, z), z, yaw: 0, line: 900 + i })
    }
  for (let k = 0; k < 2; k++) {
    const x = G[0] + 100,
      z = G[1] + k * 90
    gallery.push({ kind: 'pylon', seed: k, x, y: H(x, z), z, yaw: 0, line: 902 })
  }

  const nodes: { x: number; y?: number; z: number }[] = [{ x: C[0], y: urbanH(C[0], C[1]) + 0.06, z: C[1] }]
  const edges: RoadNetworkLike['edges'][number][] = []
  const addChain = (
    pts: [number, number][],
    startIdx: number,
    edgeSpec: Omit<RoadNetworkLike['edges'][number], 'a' | 'b'>
  ) => {
    let prev = startIdx
    for (let i = 1; i < pts.length; i++) {
      const idx = nodes.length
      nodes.push({ x: pts[i][0], z: pts[i][1] })
      edges.push({ a: prev, b: idx, ...edgeSpec })
      prev = idx
    }
    return prev
  }
  addChain(westPts, 0, { type: 'primary', ...avenue, surface: 'asphalt' })
  const eastNode = addChain(eastCtrl, 0, { type: 'primary', ...avenue, surface: 'asphalt' })
  addChain(northPts, 0, { type: 'minor', ...street, surface: 'asphalt' })
  addChain(southPts, 0, { type: 'minor', ...street, surface: 'asphalt' })
  addChain(rural, eastNode, { type: 'minor', width: 5, sidewalk: 0, surface: 'gravel' })
  const net: RoadNetworkLike = { nodes, edges }

  const lots = [
    [200, 30],
    [300, -25],
    [380, 52],
    [470, 75],
    [520, 20]
  ].map(([dx, dz]) => ({
    district: 'farmland',
    building: 0,
    frontage: { x: C[0] + dx, z: C[1] + dz, nx: 0, nz: 1, edge: -1 }
  }))

  const pylons = planPowerLine(
    [
      [C[0] - 500, C[1] + 330],
      [C[0] + 550, C[1] + 420]
    ],
    world,
    { seed: 3, spacing: 260 },
    hillyFrame
  )

  const ruralWell: PropPlacement = {
    kind: 'well',
    variant: 'stone',
    seed: 42,
    x: C[0] + 323,
    y: H(C[0] + 323, C[1] + 22.5),
    z: C[1] + 22.5,
    yaw: 0.45
  }

  const placementsFor = (decorate: DecorateOptions) => [
    ...gallery,
    ruralWell,
    ...decorateRoads(net, world, decorate, { lots, frame: hillyFrame }),
    ...pylons
  ]

  return { gallery, ruralWell, net, lots, pylons, placementsFor }
}

/**
 * High-resolution seamless terrain mesh (`~2.4 m` quads across the active town/gallery/rural core,
 * smoothly expanded to `±6000 m` horizon hills) with carriageway recess so zero terrain pokes through roads.
 */
export function createPropsTerrainMesh(landscape: PropsLandscape, terrainStates: MaterialStateUniforms): THREE.Mesh {
  const { H } = landscape
  const segs = 380
  const geo = new THREE.PlaneGeometry(2, 2, segs, segs).rotateX(-Math.PI / 2)
  const pos = geo.attributes.position as THREE.BufferAttribute
  const cx = C[0] + 70
  const cz = C[1] + 20
  const uCore = 0.8
  const coreSpan = 500
  const outerSpan = 5600
  const mapCoord = (u: number) => {
    const s = Math.sign(u),
      a = Math.abs(u)
    if (a <= uCore) return s * (a / uCore) * coreSpan
    const t = (a - uCore) / (1 - uCore)
    return s * (coreSpan + outerSpan * t * t * (0.35 + 0.65 * t))
  }

  for (let i = 0; i < pos.count; i++) {
    const x = cx + mapCoord(pos.getX(i))
    const z = cz + mapCoord(pos.getZ(i))
    let y = H(x, z)

    if (Math.abs(x - C[0]) < 500 && Math.abs(z - C[1]) < 500) {
      const aDist = urbanAsphaltDist(x, z)
      const sDist = urbanSidewalkDist(x, z)
      if (aDist < 0.25) {
        y -= 0.1 * (1 - smooth01(-0.35, 0.25, aDist))
      } else if (sDist < -0.15) {
        y -= 0.045 * (1 - smooth01(-0.6, -0.15, sDist))
      }
    } else if (x > C[0] + 130 && x < C[0] + 1100 && z > C[1] - 510 && z < C[1] + 85) {
      const rNear = nearestArm(ruralArms, x, z)
      const dApron = Math.hypot(x - dirtP0[0], z - dirtP0[1]) - 4.8
      const dMin = z < dirtP0[1] + 1 ? Math.min(rNear.d, dApron) : rNear.d
      if (dMin < 0.2) y -= 0.08 * (1 - smooth01(-0.4, 0.2, dMin))
    }

    pos.setXYZ(i, x, y, z)
  }
  pos.needsUpdate = true
  geo.computeVertexNormals()
  geo.computeBoundingSphere()

  const terrainMat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.94 })
  const wp = positionWorld
  const pMacro = mx_fractal_noise_float(wp.mul(0.016), 4, 2.1, 0.52)
  const pPatch = mx_fractal_noise_float(wp.mul(0.095), 4, 2.0, 0.52)
  const pMid = mx_fractal_noise_float(wp.mul(0.55), 3, 2.1, 0.52)
  const pSoil = mx_noise_float(wp.mul(3.4))
  const pPebble = mx_noise_float(wp.mul(14.0))
  const pxFoot = max(length(fwidth(wp)), 1e-5)
  const midFade = smoothstep(950, 50, distance(wp, cameraPosition))
  const nearFade = smoothstep(280, 22, distance(wp, cameraPosition))
  const microFade = smoothstep(0.18, 0.02, pxFoot)
  const pebbleMask = smoothstep(0.35, 0.68, pPebble).mul(microFade)
  const meadowDeep = mix(
    vec3(0.044, 0.082, 0.018),
    vec3(0.095, 0.16, 0.036),
    smoothstep(-0.4, 0.5, pMacro.mul(0.65).add(pPatch.mul(0.35)))
  )
  const meadowSun = mix(
    meadowDeep,
    vec3(0.13, 0.2, 0.048),
    smoothstep(-0.2, 0.55, pPatch.mul(0.55).add(pMid.mul(0.45))).mul(0.6)
  )
  const loamCol = mix(meadowSun, vec3(0.145, 0.125, 0.062), smoothstep(0.45, 0.88, pMid).mul(0.18))
  terrainMat.colorNode = loamCol
    .mul(float(1).add(pPatch.mul(0.08)).add(pMid.mul(0.16).mul(midFade)).add(pSoil.mul(0.16).mul(nearFade)))
    .mul(mix(float(1), vec3(0.84, 0.82, 0.78), pebbleMask.mul(0.35)))
  terrainMat.roughnessNode = clamp(float(0.95).sub(pSoil.mul(0.05)).sub(pebbleMask.mul(0.07)), 0.74, 1)
  terrainMat.normalNode = bump(
    normalView,
    pMid.mul(0.035).mul(midFade).add(pSoil.mul(0.016).mul(nearFade)).add(pPebble.mul(0.005).mul(microFade))
  )
  applyMaterialStatesTo(terrainMat, terrainStates, { streaks: false, puddles: true })

  const terrain = new THREE.Mesh(geo, terrainMat)
  terrain.name = 'PropsTerrain'
  terrain.receiveShadow = true
  return terrain
}

/** Continuous filleted corner sidewalk pads + curb faces filling all 4 intersection quadrants flush to `juncGround`. */
export function createJunctionCornerSidewalks(juncGround: number, material: THREE.Material): THREE.Mesh {
  const ix = street.width / 2,
    ox = jx,
    iz = avenue.width / 2,
    oz = jz,
    rc = 1.2
  const yTop = juncGround + 0.21,
    yBot = juncGround + 0.055,
    yOuterBot = juncGround - 0.12
  const pos: number[] = [],
    uvs: number[] = [],
    parts: number[] = [],
    idx: number[] = []
  const pushV = (x: number, y: number, z: number, u: number, v: number, part: number) => {
    const k = pos.length / 3
    pos.push(x, y, z)
    uvs.push(u, v)
    parts.push(part)
    return k
  }
  const pushTriUp = (a: number, b: number, c: number) => {
    const ux = pos[b * 3] - pos[a * 3],
      uz = pos[b * 3 + 2] - pos[a * 3 + 2]
    const vx = pos[c * 3] - pos[a * 3],
      vz = pos[c * 3 + 2] - pos[a * 3 + 2]
    if (uz * vx - ux * vz >= 0) idx.push(a, b, c)
    else idx.push(a, c, b)
  }
  const pushQuadFace = (a: number, b: number, c: number, d: number, nx: number, nz: number) => {
    const e1x = pos[b * 3] - pos[a * 3],
      e1y = pos[b * 3 + 1] - pos[a * 3 + 1],
      e1z = pos[b * 3 + 2] - pos[a * 3 + 2]
    const e2x = pos[c * 3] - pos[a * 3],
      e2y = pos[c * 3 + 1] - pos[a * 3 + 1],
      e2z = pos[c * 3 + 2] - pos[a * 3 + 2]
    const tx = e1y * e2z - e1z * e2y,
      tz = e1x * e2y - e1y * e2x
    if (tx * nx + tz * nz >= 0) idx.push(a, b, c, a, c, d)
    else idx.push(a, c, b, a, d, c)
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const curve: [number, number][] = [
        [sx * ox, sz * iz],
        [sx * (ix + rc), sz * iz]
      ]
      for (let stepIdx = 1; stepIdx <= 8; stepIdx++) {
        const th = (stepIdx / 8) * (Math.PI / 2)
        curve.push([sx * (ix + rc * (1 - Math.sin(th))), sz * (iz + rc * (1 - Math.cos(th)))])
      }
      curve.push([sx * ix, sz * oz])
      const oIdx = pushV(C[0] + sx * ox, yTop, C[1] + sz * oz, sx * ox, sz * oz, ROAD_PART.sidewalk)
      const topIds = curve.map(([dx, dz]) => pushV(C[0] + dx, yTop, C[1] + dz, dx, dz, ROAD_PART.sidewalk))
      for (let k = 0; k < topIds.length - 1; k++) pushTriUp(oIdx, topIds[k], topIds[k + 1])
      let sAcc = 0
      for (let k = 0; k < curve.length - 1; k++) {
        const [ax, az] = curve[k],
          [bx, bz] = curve[k + 1]
        const segLen = Math.hypot(bx - ax, bz - az) || 1
        const c0t = pushV(C[0] + ax, yTop, C[1] + az, 0.15, sAcc, ROAD_PART.curb)
        const c0b = pushV(C[0] + ax, yBot, C[1] + az, 0, sAcc, ROAD_PART.curb)
        const c1b = pushV(C[0] + bx, yBot, C[1] + bz, 0, sAcc + segLen, ROAD_PART.curb)
        const c1t = pushV(C[0] + bx, yTop, C[1] + bz, 0.15, sAcc + segLen, ROAD_PART.curb)
        pushQuadFace(c0t, c0b, c1b, c1t, -sx, -sz)
        sAcc += segLen
      }
      const outerEdges: [[number, number], [number, number], number, number][] = [
        [[sx * ox, sz * iz], [sx * ox, sz * oz], sx, 0],
        [[sx * ox, sz * oz], [sx * ix, sz * oz], 0, sz]
      ]
      for (const [[ax, az], [bx, bz], nx, nz] of outerEdges) {
        const len = Math.hypot(bx - ax, bz - az) || 1
        const c0t = pushV(C[0] + ax, yTop, C[1] + az, 0.15, 0, ROAD_PART.curb)
        const c0b = pushV(C[0] + ax, yOuterBot, C[1] + az, 0, 0, ROAD_PART.curb)
        const c1b = pushV(C[0] + bx, yOuterBot, C[1] + bz, 0, len, ROAD_PART.curb)
        const c1t = pushV(C[0] + bx, yTop, C[1] + bz, 0.15, len, ROAD_PART.curb)
        pushQuadFace(c0t, c0b, c1b, c1t, nx, nz)
      }
    }
  }
  const cPos = new Float32Array(pos),
    cIdx = new Uint32Array(idx)
  const cornerGeo = new THREE.BufferGeometry()
  cornerGeo.setIndex(new THREE.BufferAttribute(cIdx, 1))
  cornerGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3))
  cornerGeo.setAttribute('normal', new THREE.BufferAttribute(computeNormals(cPos, cIdx), 3))
  cornerGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2))
  cornerGeo.setAttribute('roadPart', new THREE.BufferAttribute(new Float32Array(parts), 1))
  cornerGeo.computeBoundingSphere()
  const corners = new THREE.Mesh(cornerGeo, material)
  corners.name = 'JunctionCornerSidewalks'
  corners.receiveShadow = true
  return corners
}

/** Flared bell-mouth apron joining the dirt lane smoothly into the gravel road shoulder without Z-fighting. */
export function createDirtJunctionApron(
  H: (x: number, z: number) => number,
  gravelRoadMesh: THREE.Mesh,
  dirtRoadMesh: THREE.Mesh,
  material: THREE.Material
): THREE.Mesh {
  const gPos = gravelRoadMesh.geometry.attributes.position
  const gPart = gravelRoadMesh.geometry.attributes.roadPart
  const gUv = gravelRoadMesh.geometry.attributes.uv
  const nearestGravel = (qx: number, qz: number) => {
    let bestY = H(qx, qz) + 0.09,
      bestD = Infinity
    for (let i = 0; i < gPos.count; i++) {
      if (gPart.getX(i) !== 0 || Math.abs(gUv.getX(i)) > 2.51) continue
      const d = Math.hypot(gPos.getX(i) - qx, gPos.getZ(i) - qz)
      if (d < bestD) {
        bestD = d
        bestY = gPos.getY(i)
      }
    }
    return bestY
  }
  const gravelDist = (qx: number, qz: number) => {
    let minD = Infinity
    for (let i = 1; i < rural.length; i++) {
      const [ax, az] = rural[i - 1],
        [bx, bz] = rural[i]
      const dx = bx - ax,
        dz = bz - az,
        l2 = dx * dx + dz * dz || 1
      const t = Math.max(0, Math.min(1, ((qx - ax) * dx + (qz - az) * dz) / l2))
      minD = Math.min(minD, Math.hypot(ax + dx * t - qx, az + dz * t - qz))
    }
    return minD
  }
  const dPos = dirtRoadMesh.geometry.attributes.position
  const dUv = dirtRoadMesh.geometry.attributes.uv
  let ySum = 0,
    yCnt = 0
  for (let i = 0; i < dPos.count; i++) {
    if (Math.abs(dUv.getY(i)) < 1e-4 && Math.abs(dUv.getX(i)) <= 1.61) {
      ySum += dPos.getY(i)
      yCnt++
    }
  }
  const yDirtStart = yCnt ? ySum / yCnt : H(dirtStart[0], dirtStart[1]) + 0.09
  const stations = 14,
    d0 = 1.4,
    vergeW = 1.1
  const pos: number[] = [],
    uvs: number[] = [],
    parts: number[] = [],
    idx: number[] = []
  const rows: { x: number; z: number; y: number; hw: number; s: number }[] = []
  for (let k = 0; k <= stations; k++) {
    const t = k / stations
    const s = d0 + t * (dirtApronEnd - d0)
    const cx = dirtP0[0] + dirtUx * s,
      cz = dirtP0[1] + dirtUz * s
    const hw = 1.6 + 3.0 * (1 - t) * (1 - t)
    const yG = nearestGravel(cx, cz)
    let y: number
    if (s <= 2.6) {
      y = yG - 0.004 - 0.004 * ((2.6 - s) / (2.6 - d0))
    } else {
      const u = (s - 2.6) / (dirtApronEnd - 2.6)
      const sm = u * u * (3 - 2 * u)
      y = yG + 0.003 + (yDirtStart - (yG + 0.003)) * sm
      if (k < stations) y = Math.max(y, H(cx, cz) + 0.07)
    }
    if (k === stations) y = yDirtStart
    rows.push({ x: cx, z: cz, y, hw, s })
  }
  const apronYAt = (r: (typeof rows)[number], lat: number) => {
    const wx = r.x + dirtLx * lat,
      wz = r.z + dirtLz * lat
    if (r.s > 3.6) return r.y
    const dg = gravelDist(wx, wz)
    const blend = smooth01(2.25, 2.85, dg)
    const yg = nearestGravel(wx, wz)
    return yg - 0.004 + (r.y - (yg - 0.004)) * blend
  }
  const addStrip = (fn: (r: (typeof rows)[number]) => [number, number, number][]) => {
    const base = pos.length / 3
    for (const r of rows) {
      for (const [lat, y, part] of fn(r)) {
        pos.push(r.x + dirtLx * lat, y, r.z + dirtLz * lat)
        uvs.push(lat, r.s - dirtApronEnd)
        parts.push(part)
      }
    }
    for (let i = 0; i < rows.length - 1; i++) {
      const a = base + i * 2,
        b = a + 1,
        c = a + 2,
        d = a + 3
      const e1x = pos[b * 3] - pos[a * 3],
        e1z = pos[b * 3 + 2] - pos[a * 3 + 2]
      const e2x = pos[c * 3] - pos[a * 3],
        e2z = pos[c * 3 + 2] - pos[a * 3 + 2]
      if (e1z * e2x - e1x * e2z >= 0) idx.push(a, b, c, b, d, c)
      else idx.push(a, c, b, b, c, d)
    }
  }
  addStrip((r) => [
    [-r.hw, apronYAt(r, -r.hw), 0],
    [r.hw, apronYAt(r, r.hw), 0]
  ])
  addStrip((r) => {
    const rx = r.x + dirtLx * (r.hw + vergeW),
      rz = r.z + dirtLz * (r.hw + vergeW)
    return [
      [r.hw, apronYAt(r, r.hw), 0],
      [r.hw + vergeW, H(rx, rz) - 0.24, 0]
    ]
  })
  addStrip((r) => {
    const lx = r.x - dirtLx * (r.hw + vergeW),
      lz = r.z - dirtLz * (r.hw + vergeW)
    return [
      [-(r.hw + vergeW), H(lx, lz) - 0.24, 0],
      [-r.hw, apronYAt(r, -r.hw), 0]
    ]
  })
  const position = new Float32Array(pos),
    index = new Uint32Array(idx)
  const apronGeo = new THREE.BufferGeometry()
  apronGeo.setIndex(new THREE.BufferAttribute(index, 1))
  apronGeo.setAttribute('position', new THREE.BufferAttribute(position, 3))
  apronGeo.setAttribute('normal', new THREE.BufferAttribute(computeNormals(position, index), 3))
  apronGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2))
  apronGeo.setAttribute('roadPart', new THREE.BufferAttribute(new Float32Array(parts), 1))
  apronGeo.computeBoundingSphere()
  const apron = new THREE.Mesh(apronGeo, material)
  apron.name = 'DirtJunctionApron'
  apron.receiveShadow = true
  return apron
}

export interface PropsFoliageHandle {
  grass: Grass
  scatter: Scatter
  rebuildPropCells: (placements: readonly PropPlacement[]) => void
  syncWeather: (states: MaterialStates, sun: THREE.DirectionalLight | null) => void
  update: (force?: boolean) => void
  dispose: () => void
}

const heroCorridors: [number, number, number, number, number][] = [
  [C[0] + 18, C[1] + 22, C[0] + 2, C[1] - 2, 9],
  [C[0] + 300, C[1] + 34, C[0] + 328, C[1] + 9, 13],
  [C[0] + 314, C[1] + 21, C[0] + 334, C[1] + 5, 11],
  [G[0] + 13, G[1] + 101, G[0] + 8, G[1] + 85, 10],
  [C[0] - 10, C[1] + 320, C[0] + 25, C[1] + 375, 10]
]

const distToSeg = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
  const dx = bx - ax,
    dz = bz - az
  const l2 = dx * dx + dz * dz || 1
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2))
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t))
}

/**
 * Ambient roadside & meadow `Grass` (`detail: 'ambient'`) plus Plains/Utah verge `Scatter`
 * (`sagebrush`, `rabbitbrush`, `bunchgrass`, `juniper`, `scrubOak`, `oak`, `birch`, `shrub`, `fern`),
 * kept strictly outside asphalt/sidewalks (`urbanSidewalkDist > 1.2`) and `rural`/`dirt` footprints.
 */
export async function createPropsFoliage({
  world,
  landscape,
  ruralWell,
  renderer,
  scene,
  camera,
  sun,
  initialPlacements,
  impostors = true,
  onProgress
}: {
  world: World
  landscape: PropsLandscape
  ruralWell: PropPlacement
  renderer: THREE.WebGPURenderer
  scene: THREE.Scene
  camera: THREE.Camera
  sun: THREE.DirectionalLight | null
  initialPlacements: readonly PropPlacement[]
  impostors?: boolean
  onProgress?: (fraction: number, detail: string) => void
}): Promise<PropsFoliageHandle> {
  const { H } = landscape

  const mapCenter: [number, number] = [C[0] + 30, C[1] + 60]
  const mapSize = 1400
  const grassMap = new GrassMap({ center: mapCenter, size: mapSize, resolution: 512, coverage: 0, height: 1 })
  {
    const gridN = 128
    const dryGrid = new Uint8Array(gridN * gridN)
    const sTmp = createSample(8)
    let sliceStart = performance.now()
    for (let j = 0; j < gridN; j++) {
      const z = grassMap.minZ + ((j + 0.5) / gridN) * mapSize
      for (let i = 0; i < gridN; i++) {
        const x = grassMap.minX + ((i + 0.5) / gridN) * mapSize
        world.sample(x, z, sTmp)
        dryGrid[j * gridN + i] = sTmp.waterLevel > sTmp.elevation - 0.15 ? 0 : 1
      }
      if (performance.now() - sliceStart >= 12) {
        onProgress?.(0.15 * (j / gridN), 'Sampling props valley moisture…')
        await yieldToMain()
        sliceStart = performance.now()
      }
    }
    const res = grassMap.resolution
    sliceStart = performance.now()
    for (let j = 0; j < res; j++) {
      const z = grassMap.minZ + ((j + 0.5) / res) * mapSize
      const gj = Math.min(gridN - 1, Math.floor((j / res) * gridN))
      for (let i = 0; i < res; i++) {
        const x = grassMap.minX + ((i + 0.5) / res) * mapSize
        const gi = Math.min(gridN - 1, Math.floor((i / res) * gridN))
        const k = (j * res + i) * 4
        if (!dryGrid[gj * gridN + gi]) {
          grassMap.data[k] = 0
          grassMap.data[k + 1] = 128
          grassMap.data[k + 3] = 255
          continue
        }
        const swDist = urbanSidewalkDist(x, z)
        const { distFromEdge, isUrban } = roadClearance(x, z)
        let cov = 0
        let h = 1.0
        const clear = isUrban ? swDist >= 1.2 && distFromEdge >= 0.6 : distFromEdge >= 0.8
        if (clear) {
          const edgeD = isUrban ? swDist : distFromEdge
          const patch = 0.5 + 0.35 * Math.sin(x * 0.047 + z * 0.031) * Math.cos(x * 0.023 - z * 0.041)
          if (edgeD < 6.5) {
            const verge = Math.min(1, (edgeD - (isUrban ? 1.2 : 0.8)) / 1.1)
            cov = verge * (isUrban ? 0.94 : 0.98) * (0.86 + 0.14 * patch)
            h = isUrban ? 0.8 : 1.1
          } else if (inGallery(x, z)) {
            cov = 0.95
            h = 0.72
          } else {
            cov = 0.9 + 0.1 * patch
            h = 0.95 + 0.28 * patch
          }
          const dWell = Math.hypot(x - ruralWell.x, z - ruralWell.z)
          if (dWell < 2.2) {
            const wt = Math.max(0, (dWell - 1.0) / 1.2)
            cov = cov * (0.1 + 0.9 * wt)
            h = Math.min(h, 0.18 + h * wt)
          }
        }
        grassMap.data[k] = Math.round(Math.max(0, Math.min(1, cov)) * 255)
        grassMap.data[k + 1] = Math.round(Math.max(0, Math.min(1, h / 2)) * 255)
        grassMap.data[k + 2] = 0
        grassMap.data[k + 3] = 255
      }
      if (performance.now() - sliceStart >= 12) {
        onProgress?.(0.15 + 0.25 * (j / res), 'Baking roadside grass mask…')
        await yieldToMain()
        sliceStart = performance.now()
      }
    }
    grassMap.texture.needsUpdate = true
  }

  const grassTerrain = (x: number, z: number) => {
    if (urbanSidewalkDist(x, z) <= 0.8) return NaN
    const { distFromEdge, isUrban } = roadClearance(x, z)
    if (distFromEdge <= (isUrban ? 0.4 : 0.5)) return NaN
    return H(x, z)
  }

  const grass = await Grass.create({
    camera,
    scene,
    renderer,
    terrain: grassTerrain,
    grassMap,
    detail: 'ambient',
    maxDistance: 155,
    lods: [
      { distance: 12, density: 1.0, segments: 3 },
      { distance: 28, density: 0.38, segments: 2 },
      { distance: 65, density: 0.09, segments: 1 },
      { distance: 155, density: 0.02, segments: 1 }
    ],
    preset: 'kentuckyBluegrass',
    density: 115,
    clumping: 0.12,
    bladeWidth: 0.056,
    baseColor: '#2a4514',
    tipColor: '#82ae3b',
    bladeHeight: 0.46,
    patchiness: 0.15,
    castShadow: false,
    receiveShadow: true,
    sun: sun ?? undefined,
    onProgress: (f, d) => onProgress?.(0.4 + f * 0.2, d)
  })

  const baseGrassColor = new THREE.Color(grass.settings.baseColor)
  const tipGrassColor = new THREE.Color(grass.settings.tipColor)
  const baseGrassHeight = grass.settings.bladeHeight

  let propCellMap = new Map<number, number[]>()
  const cellKey = (i: number, j: number) => ((i + 32768) & 0xffff) | (((j + 32768) & 0xffff) << 16)
  const rebuildPropCells = (placements: readonly PropPlacement[]) => {
    propCellMap = new Map()
    for (const p of placements) {
      const k = cellKey(Math.floor(p.x / 6), Math.floor(p.z / 6))
      let list = propCellMap.get(k)
      if (!list) propCellMap.set(k, (list = []))
      list.push(p.x, p.z)
    }
  }
  rebuildPropCells(initialPlacements)

  const nearProp = (x: number, z: number, minD: number) => {
    const ci = Math.floor(x / 6),
      cj = Math.floor(z / 6)
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        const list = propCellMap.get(cellKey(i, j))
        if (!list) continue
        for (let m = 0; m < list.length; m += 2) {
          if (Math.hypot(list[m] - x, list[m + 1] - z) < minD) return true
        }
      }
    }
    return false
  }

  const treeSample = createSample(8)
  let lastTreeX = NaN
  let lastTreeZ = NaN
  const sampleTreeCached = (x: number, z: number) => {
    if (x === lastTreeX && z === lastTreeZ) return treeSample
    lastTreeX = x
    lastTreeZ = z
    world.sample(x, z, treeSample)
    return treeSample
  }
  const vegSpecies: VegetationSpecies[] = [
    { name: 'oak', density: 0.18, group: 'canopy', cluster: { scale: 90, threshold: 0.42, strength: 0.85 } },
    { name: 'birch', density: 0.14, group: 'canopy', cluster: { scale: 80, threshold: 0.45, strength: 0.8 } },
    {
      name: 'juniper',
      density: 0.16,
      group: 'aridWoodland',
      spacing: 7.5,
      cluster: { scale: 76, threshold: 0.44, strength: 0.76 }
    },
    {
      name: 'scrubOak',
      density: 0.16,
      group: 'aridWoodland',
      spacing: 6.5,
      cluster: { scale: 70, threshold: 0.42, strength: 0.74 }
    },
    {
      name: 'sagebrush',
      density: 0.36,
      group: 'shrub',
      spacing: 3.0,
      cluster: { scale: 42, threshold: 0.38, strength: 0.72 }
    },
    {
      name: 'rabbitbrush',
      density: 0.28,
      group: 'shrub',
      spacing: 3.0,
      cluster: { scale: 38, threshold: 0.4, strength: 0.7 }
    },
    {
      name: 'bunchgrass',
      density: 0.42,
      group: 'understory',
      spacing: 2.1,
      cluster: { scale: 26, threshold: 0.36, strength: 0.72 }
    },
    { name: 'shrub', density: 0.4, cluster: { scale: 35, threshold: 0.4, strength: 0.7 } },
    { name: 'fern', density: 0.48, cluster: { scale: 25, threshold: 0.42, strength: 0.7 } }
  ]

  const vegDensity = (name: string, x: number, z: number) => {
    if (Math.abs(x - (C[0] + 100)) > 1500 || Math.abs(z - (C[1] + 80)) > 1500) return 0
    if (inGallery(x, z)) return 0
    if (urbanSidewalkDist(x, z) <= 1.2) return 0
    for (const [ax, az, bx, bz, r] of heroCorridors) if (distToSeg(x, z, ax, az, bx, bz) < r) return 0
    const s = sampleTreeCached(x, z)
    if (s.waterLevel > s.elevation - 0.3) return 0
    const { distFromEdge, isUrban } = roadClearance(x, z)
    const isTree = name === 'oak' || name === 'birch' || name === 'juniper' || name === 'scrubOak'
    if (distFromEdge < (isTree ? 4.5 : isUrban ? 1.4 : 2.0)) return 0
    if (nearProp(x, z, isTree ? 3.5 : 1.8)) return 0
    if (isTree) return distFromEdge < 26 ? 0.85 : 0.28
    return distFromEdge < 10 ? 0.88 : 0.26
  }

  const vegLayers = await createVegetationLayers({
    species: vegSpecies,
    variants: 1,
    seed: 7,
    simplifiedDetail: 0.22,
    castShadow: true,
    renderer: null,
    lodDistances: [60, 145, 280],
    density: vegDensity,
    onProgress: (done, total, d) => onProgress?.(0.6 + (total > 0 ? done / total : 1) * 0.2, d)
  })
  const scatter = await Scatter.createAsync({
    camera,
    scene,
    terrain: H,
    layers: vegLayers,
    seed: 7,
    maxDistance: 240,
    buildBudget: 6,
    warmupMs: 500,
    onProgress: (f, d) => onProgress?.(0.8 + f * 0.12, d)
  })
  await warmGrassAsync(grass, 180, (f, d) => onProgress?.(0.92 + f * 0.08, d))
  onProgress?.(1, 'Roadside foliage ready')

  const tmpBase = new THREE.Color(),
    tmpTip = new THREE.Color(),
    charColor = new THREE.Color('#1b1612'),
    snowGrassColor = new THREE.Color('#e2e9f2')

  const syncWeather = (states: MaterialStates, sunLight: THREE.DirectionalLight | null) => {
    setTreeEnvironment({ sun: sunLight, ...states })
    tmpBase.copy(baseGrassColor)
    tmpTip.copy(tipGrassColor)
    if (states.wetness > 0) {
      tmpBase.multiplyScalar(1 - 0.35 * states.wetness)
      tmpTip.multiplyScalar(1 - 0.35 * states.wetness)
    }
    if (states.burn > 0) {
      tmpBase.lerp(charColor, states.burn * 0.9)
      tmpTip.lerp(charColor, states.burn * 0.9)
    }
    if (states.snow > 0) {
      const sAmt = Math.min(1, states.snow * 1.1)
      tmpBase.lerp(snowGrassColor, sAmt)
      tmpTip.lerp(snowGrassColor, sAmt)
    }
    grass.set({
      baseColor: `#${tmpBase.getHexString()}`,
      tipColor: `#${tmpTip.getHexString()}`,
      bladeHeight: baseGrassHeight * (1 - states.snow * 0.55)
    })
  }

  return {
    grass,
    scatter,
    rebuildPropCells,
    syncWeather,
    update: (force = false) => {
      if (!force) return
      grass.update(12)
      scatter.update(12)
    },
    dispose: () => {
      grass.dispose()
      scatter.dispose()
      disposeLayers(vegLayers)
    }
  }
}

interface LampPool {
  propIdx: number
  px: number
  py: number
  pz: number
  bulbY: number
  intensity: number
}

export interface StreetLampPoolHandle {
  rebuild: (placements: readonly PropPlacement[]) => void
  update: (
    night: number,
    statesAttr: { array: ArrayLike<number>; version: number },
    weather: MaterialStates,
    camera: THREE.Camera,
    target: THREE.Vector3,
    force?: boolean
  ) => void
  dispose: () => void
}

/** View-prioritized pool of physical `PointLight`s under nearby street lamps for night wet reflections. */
export function createStreetLampPool(
  scene: THREE.Scene,
  initialPlacements: readonly PropPlacement[]
): StreetLampPoolHandle {
  const POOL_LIGHTS = 14
  const pointLights = Array.from({ length: POOL_LIGHTS }, () => {
    const l = new THREE.PointLight('#ffbd66', 0, 48, 2)
    l.castShadow = false
    l.visible = false
    scene.add(l)
    return l
  })

  let lampPools: LampPool[] = []
  const rebuild = (placements: readonly PropPlacement[]) => {
    lampPools = []
    placements.forEach((p, idx) => {
      if (p.kind !== 'street-light') return
      const isPost = p.variant === 'post'
      const reach = isPost ? 0 : 2.15
      const fx = Math.sin(p.yaw),
        fz = Math.cos(p.yaw)
      const px = p.x + fx * reach,
        pz = p.z + fz * reach
      lampPools.push({
        propIdx: idx,
        px,
        py: p.y,
        pz,
        bulbY: p.y + (isPost ? 3.9 : 8.1),
        intensity: isPost ? 65 : 195
      })
    })
  }
  rebuild(initialPlacements)

  let lastStatesVer = -1
  let lastPoolX = Infinity,
    lastPoolZ = Infinity,
    lastPoolNight = -1

  const update = (
    night: number,
    statesAttr: { array: ArrayLike<number>; version: number },
    weather: MaterialStates,
    camera: THREE.Camera,
    target: THREE.Vector3,
    force = false
  ) => {
    const ver = statesAttr.version
    const tx = target.x,
      tz = target.z
    if (!force && ver === lastStatesVer && night === lastPoolNight && Math.hypot(tx - lastPoolX, tz - lastPoolZ) < 1)
      return
    lastStatesVer = ver
    lastPoolX = tx
    lastPoolZ = tz
    lastPoolNight = night
    const wetGain = 1 + weather.wetness * 0.25
    const cx = camera.position.x,
      cz = camera.position.z
    const vdx = tx - cx,
      vdz = tz - cz,
      vlen = Math.hypot(vdx, vdz) || 1
    const fwdX = vdx / vlen,
      fwdZ = vdz / vlen
    const st = statesAttr.array
    const active: { idx: number; score: number; level: number }[] = []
    if (night > 0.005) {
      for (let i = 0; i < lampPools.length; i++) {
        const lp = lampPools[i]
        const dmg = Math.max(st[lp.propIdx * 4 + 3] ?? 0, weather.damage)
        const brn = Math.max(st[lp.propIdx * 4 + 2] ?? 0, weather.burn)
        const alive = (1 - smooth01(0.55, 0.75, dmg)) * (1 - smooth01(0.4, 0.7, brn))
        const level = night * alive
        if (level > 0.01) {
          const dx = lp.px - tx,
            dz = lp.pz - tz
          const cdx = lp.px - cx,
            cdz = lp.pz - cz,
            cd = Math.hypot(cdx, cdz) || 1
          const dot = (cdx * fwdX + cdz * fwdZ) / cd
          active.push({ idx: i, score: (dx * dx + dz * dz) * (dot < -0.15 ? 3.5 : 1), level })
        }
      }
      active.sort((a, b) => a.score - b.score)
    }
    for (let i = 0; i < POOL_LIGHTS; i++) {
      const pl = pointLights[i]
      const hit = active[i]
      if (hit) {
        const lp = lampPools[hit.idx]
        pl.position.set(lp.px, lp.bulbY, lp.pz)
        pl.intensity = lp.intensity * hit.level * wetGain
        pl.visible = true
      } else {
        pl.intensity = 0
        pl.visible = false
      }
    }
  }

  return {
    rebuild,
    update,
    dispose: () => {
      for (const pl of pointLights) {
        pl.removeFromParent()
        pl.dispose()
      }
    }
  }
}

export { createMaterialStateUniforms, setMaterialStateUniforms, setTreeEnvironment }
export type { MaterialStateUniforms }
