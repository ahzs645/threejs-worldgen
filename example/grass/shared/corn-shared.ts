// Shared by the corn sandboxes (corn.ts, corn-r3f.tsx): gently rolling farmland, three corn fields in the shape
// threejs-city's farm planner hands over, a grass meadow around them, and a threejs-vehicles tractor driving laps
// through the mature field.
import * as THREE from 'three/webgpu'
import { GrassMap, pointInPolygon, type Corn, type CornField, type CornInput } from 'threejs-grass'
import { Scatter, disposeLayers } from 'threejs-scatter'
import { createVegetationLayers, type VegetationSpecies } from 'threejs-trees'
import { Vehicle } from 'threejs-vehicles'

import { createGlobePatchGeometry, globeDrop } from '../../shared/globe'

/** Gently rolling farmland sitting on the spherical globe surface. */
export const farm = (x: number, z: number) =>
  Math.sin(x * 0.006) * 3 + Math.cos(z * 0.0045) * 2.5 + Math.sin((x - z) * 0.013) * 0.8 - globeDrop(x, z)

export function farmGeometry(size = 1800, segments = 240) {
  return createGlobePatchGeometry(size, segments, farm, { lift: 0, edgeDrop: 0, taperStart: 0.48 })
}

const field = (polygon: [number, number][], rowSpacing = 0.76, rowDirection?: number): CornField => {
  const [[x0, z0], [x1, z1]] = polygon
  return { polygon, rowDirection: rowDirection ?? Math.atan2(z1 - z0, x1 - x0), rowSpacing }
}

/** Three fields at different stages, each one Corn instance: mature (with the tractor), harvested, young. */
export const FIELDS: { name: string; field: CornField; input: CornInput }[] = [
  {
    name: 'mature',
    field: field([
      [-120, -90],
      [140, -100],
      [150, 85],
      [-110, 95]
    ]),
    input: { growth: 0.8 }
  },
  {
    name: 'harvested',
    field: field(
      [
        [165, -100],
        [330, -112],
        [342, 88],
        [172, 84]
      ],
      0.76,
      Math.PI / 2 - 0.05
    ),
    input: { growth: 1, harvested: true, seed: 2 }
  },
  {
    name: 'young',
    field: field(
      [
        [-108, 112],
        [152, 102],
        [162, 262],
        [-96, 270]
      ],
      0.76
    ),
    input: { growth: 0.38, seed: 3 }
  }
]

/** Grass everywhere except the fields (with a 1.5 m headland of grass) and the farm track between them. */
export function farmGrassMap() {
  const map = new GrassMap({ center: [100, 80], size: 760, resolution: 1024 })
  const r = map.resolution
  const texel = map.size / r
  for (let j = 0; j < r; j++) {
    for (let i = 0; i < r; i++) {
      const x = map.minX + (i + 0.5) * texel
      const z = map.minZ + (j + 0.5) * texel
      const inField = FIELDS.some(({ field }) => pointInPolygon(field.polygon, x, z))
      const track =
        Math.abs(x - 157 - Math.sin(z * 0.02) * 1.5) < 2.2 || Math.abs(z - 98 - Math.sin(x * 0.015) * 1.2) < 2
      if (inField || track) map.data[(j * r + i) * 4] = 0
    }
  }
  map.texture.needsUpdate = true
  return map
}

/** The tractor's lap: two passes along the rows of the mature field, joined by headland turns. 3 m/s. */
const LANES = { x0: -40, x1: 60, z: -8, gap: 12, speed: 3 }
const turn = Math.PI * (LANES.gap / 2)
const lap = 2 * (LANES.x1 - LANES.x0) + 2 * turn

/** Tractor position (XZ) and heading (unit XZ) at time `t` seconds. */
export function tractorAt(t: number): { x: number; z: number; dx: number; dz: number } {
  const { x0, x1, z, gap } = LANES
  let s = (((t * LANES.speed) % lap) + lap) % lap
  const straight = x1 - x0
  const r = gap / 2
  if (s < straight) return { x: x0 + s, z, dx: 1, dz: 0 }
  s -= straight
  if (s < turn) {
    const a = s / r - Math.PI / 2
    return { x: x1 + Math.cos(a) * r, z: z + r + Math.sin(a) * r, dx: -Math.sin(a), dz: Math.cos(a) }
  }
  s -= turn
  if (s < straight) return { x: x1 - s, z: z + gap, dx: -1, dz: 0 }
  s -= straight
  const a = s / r + Math.PI / 2
  return { x: x0 + Math.cos(a) * r, z: z + r + Math.sin(a) * r, dx: -Math.sin(a), dz: Math.cos(a) }
}

/** Tractor radius (metres) for its interactor: the strip it flattens is twice this. */
export const TRACTOR_RADIUS = 1.4

/** Detailed agricultural tractor from `threejs-vehicles` (lugged wheels, glazed cab, lofted hood, exhaust), origin on the ground under its centre. */
export function createTractor(): THREE.Group {
  const g = new THREE.Group()
  g.name = 'Tractor'
  const vehicle = new Vehicle({
    type: 'tractor',
    seed: 7,
    params: { family: 'red', cab: 'cab', size: 0.92 },
    speed: LANES.speed
  })
  // threejs-vehicles models face +Z; driveTractor() aligns +X with the heading. YXZ order applies pitch/roll before yaw.
  vehicle.object.rotation.order = 'YXZ'
  vehicle.object.rotation.y = Math.PI / 2
  g.add(vehicle.object)
  g.userData.vehicle = vehicle
  return g
}

/** Places the tractor at time `t` on the terrain, facing its heading and tilted to match the slope. */
export function driveTractor(tractor: THREE.Object3D, t: number) {
  const p = tractorAt(t)
  tractor.position.set(p.x, farm(p.x, p.z), p.z)
  tractor.rotation.y = Math.atan2(-p.dz, p.dx)
  const vehicle = tractor.userData.vehicle as Vehicle | undefined
  if (vehicle) {
    const eps = 1.2
    const slopeFwd = (farm(p.x + p.dx * eps, p.z + p.dz * eps) - farm(p.x - p.dx * eps, p.z - p.dz * eps)) / (2 * eps)
    const slopeLeft = (farm(p.x + p.dz * eps, p.z - p.dx * eps) - farm(p.x - p.dz * eps, p.z + p.dx * eps)) / (2 * eps)
    vehicle.object.rotation.x = -Math.atan(slopeFwd)
    vehicle.object.rotation.z = Math.atan(slopeLeft)
    const lastT = tractor.userData.lastT as number | undefined
    const dt = lastT === undefined ? 0 : Math.max(0, t - lastT)
    tractor.userData.lastT = t
    vehicle.update(dt)
  }
}

/** Flattens the path the tractor drove from 0 to `t` seconds (so a freshly loaded page shows its track). */
export function predrive(corn: Corn, t: number) {
  for (let s = 0; s <= t; s += 0.15) {
    const p = tractorAt(s)
    corn.flatten(p.x, p.z, TRACTOR_RADIUS, p.dx, p.dz)
  }
}

/** Sun elevation and azimuth (degrees) for the sandboxes: mid-morning light from the side of the default views. */
export const SUN: [elevation: number, azimuth: number] = [38, 140]

/** Camera views (`?view=2|20|200|path`): eye height or altitude in metres. */
export const VIEWS: Record<string, { position: [number, number, number]; target: [number, number, number] }> = {
  2: { position: [-6, 1.7, -97.2], target: [8, 1.5, -91] },
  20: { position: [-34, 20, -112], target: [0, 0, -62] },
  200: { position: [-90, 200, -270], target: [40, 0, 10] },
  path: { position: [2, 26, -48], target: [12, 0, -2] }
}

/** A view's camera position and target, with heights measured from the ground. */
export function view(name: string) {
  const v = VIEWS[name] ?? VIEWS[20]
  const [px, py, pz] = v.position
  const [tx, ty, tz] = v.target
  return {
    position: [px, farm(px, pz) + py, pz] as [number, number, number],
    target: [tx, farm(tx, tz) + ty, tz] as [number, number, number]
  }
}

const VERGE_SPECIES: VegetationSpecies[] = [
  {
    name: 'cottonwood',
    density: 0.34,
    variants: 1,
    group: 'windbreak',
    spacing: 13,
    maxSlope: 0.55,
    cluster: { scale: 95, threshold: 0.38, strength: 0.72 }
  },
  {
    name: 'juniper',
    density: 0.24,
    variants: 1,
    group: 'windbreak',
    spacing: 11,
    maxSlope: 0.65,
    cluster: { scale: 75, threshold: 0.42, strength: 0.7 }
  },
  {
    name: 'sagebrush',
    density: 0.48,
    variants: 1,
    group: 'verge',
    spacing: 3.2,
    maxSlope: 0.75,
    cluster: { scale: 40, threshold: 0.36, strength: 0.7 }
  },
  {
    name: 'rabbitbrush',
    density: 0.36,
    variants: 1,
    group: 'verge',
    spacing: 3.2,
    maxSlope: 0.75,
    cluster: { scale: 36, threshold: 0.4, strength: 0.68 }
  },
  {
    name: 'bunchgrass',
    density: 0.52,
    variants: 1,
    group: 'vergeGrass',
    spacing: 2.2,
    maxSlope: 0.8,
    cluster: { scale: 26, threshold: 0.35, strength: 0.7 }
  }
]

/**
 * Subtle Plains/Utah shelterbelt trees and sagebrush verge along the far outer farm borders, strictly clear of
 * every corn polygon, access track, and camera sightline.
 */
export async function createFarmVergeScatter(camera: THREE.Camera, scene: THREE.Scene) {
  const inOuterVerge = (x: number, z: number): boolean => {
    if (Math.max(Math.abs(x), Math.abs(z)) > 410) return false
    const onFarBorder = z > 278 || x > 350 || x < -134
    if (!onFarBorder) return false
    if (Math.abs(x - 157 - Math.sin(z * 0.02) * 1.5) < 6.5) return false
    if (Math.abs(z - 98 - Math.sin(x * 0.015) * 1.2) < 6.5) return false
    for (const { field } of FIELDS) {
      if (pointInPolygon(field.polygon, x, z)) return false
      for (const [ox, oz] of [
        [8, 0],
        [-8, 0],
        [0, 8],
        [0, -8]
      ]) {
        if (pointInPolygon(field.polygon, x + ox, z + oz)) return false
      }
    }
    return true
  }

  const layers = await createVegetationLayers({
    species: VERGE_SPECIES,
    variants: 1,
    seed: 19,
    simplifiedDetail: 0.35,
    castShadow: true,
    renderer: null,
    density: (name, x, z) => {
      if (!inOuterVerge(x, z)) return 0
      if (name === 'cottonwood' || name === 'juniper') return z > 282 || x > 354 || x < -138 ? 0.65 : 0
      return 0.85
    }
  })
  const scatter = Scatter.create({ camera, scene, terrain: farm, layers, seed: 19, maxDistance: 560, buildBudget: 3 })
  scatter.update(14)
  return {
    scatter,
    dispose: () => {
      scatter.dispose()
      disposeLayers(layers)
    }
  }
}
