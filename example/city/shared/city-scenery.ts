import * as THREE from 'three/webgpu'
import { hash01, mulberry32, seedOf, type World } from 'threejs-biomes'
import { pointInPolygon, type City, type CityPlan } from 'threejs-city'
import type { Grass } from 'threejs-grass'
import {
  createBarkMaterial,
  createLeafMaterial,
  generateTree,
  setTreeEnvironment,
  species,
  type SpeciesName
} from 'threejs-trees'
import { Traffic } from 'threejs-vehicles'
import type { MaterialStates } from 'threejs-weathering'
import { yieldToMain } from '../../shared/loading'

export const CITY_SCENERY_SPECIES: readonly SpeciesName[] = [
  'maple',
  'oak',
  'birch',
  'spruce',
  'olive',
  'palm',
  'juniper',
  'scrubOak',
  'sagebrush',
  'rabbitbrush',
  'bunchgrass'
]

interface TreeProto {
  trunkGeo: THREE.BufferGeometry
  leavesGeo: THREE.BufferGeometry | null
  barkMat: THREE.MeshStandardNodeMaterial
  leafMat: THREE.MeshStandardNodeMaterial
}

interface CityClearanceIndex {
  cellSize: number
  edgeCells: Map<number, number[]>
  buildingCells: Map<number, number[]>
  edgeSegs: { ax: number; az: number; dx: number; dz: number; invL2: number; padBase: number }[]
  buildingBoxes: { minX: number; maxX: number; minZ: number; maxZ: number; poly: [number, number][] }[]
}

const clearanceCache = new WeakMap<CityPlan, CityClearanceIndex>()
const cellKey = (i: number, j: number) => ((i + 32768) & 0xffff) | (((j + 32768) & 0xffff) << 16)

function getClearanceIndex(plan: CityPlan): CityClearanceIndex {
  const cached = clearanceCache.get(plan)
  if (cached) return cached

  const cellSize = 32
  const edgeCells = new Map<number, number[]>()
  const edgeSegs: CityClearanceIndex['edgeSegs'] = []
  for (const e of plan.graph.edges) {
    const a = plan.graph.nodes[e.a],
      b = plan.graph.nodes[e.b]
    const dx = b.x - a.x,
      dz = b.z - a.z
    const idx = edgeSegs.length
    const padBase = e.width / 2 + e.sidewalk
    edgeSegs.push({ ax: a.x, az: a.z, dx, dz, invL2: 1 / (dx * dx + dz * dz || 1), padBase })
    const r = padBase + 4
    const x0 = Math.floor((Math.min(a.x, b.x) - r) / cellSize)
    const x1 = Math.floor((Math.max(a.x, b.x) + r) / cellSize)
    const z0 = Math.floor((Math.min(a.z, b.z) - r) / cellSize)
    const z1 = Math.floor((Math.max(a.z, b.z) + r) / cellSize)
    for (let i = x0; i <= x1; i++) {
      for (let j = z0; j <= z1; j++) {
        const k = cellKey(i, j)
        let list = edgeCells.get(k)
        if (!list) edgeCells.set(k, (list = []))
        list.push(idx)
      }
    }
  }

  const buildingCells = new Map<number, number[]>()
  const buildingBoxes: CityClearanceIndex['buildingBoxes'] = []
  for (const b of plan.buildings) {
    for (const part of b.parts) {
      const poly = part.tiers[0].polygon as [number, number][]
      let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity
      for (const [x, z] of poly) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (z < minZ) minZ = z
        if (z > maxZ) maxZ = z
      }
      const idx = buildingBoxes.length
      buildingBoxes.push({ minX, maxX, minZ, maxZ, poly })
      const x0 = Math.floor((minX - 4) / cellSize)
      const x1 = Math.floor((maxX + 4) / cellSize)
      const z0 = Math.floor((minZ - 4) / cellSize)
      const z1 = Math.floor((maxZ + 4) / cellSize)
      for (let i = x0; i <= x1; i++) {
        for (let j = z0; j <= z1; j++) {
          const k = cellKey(i, j)
          let list = buildingCells.get(k)
          if (!list) buildingCells.set(k, (list = []))
          list.push(idx)
        }
      }
    }
  }

  const built = { cellSize, edgeCells, buildingCells, edgeSegs, buildingBoxes }
  clearanceCache.set(plan, built)
  return built
}

function pointNearRoad(idx: CityClearanceIndex, x: number, z: number, pad: number, skipEdge = -1): boolean {
  const k = cellKey(Math.floor(x / idx.cellSize), Math.floor(z / idx.cellSize))
  const list = idx.edgeCells.get(k)
  if (!list) return false
  for (const ei of list) {
    if (ei === skipEdge) continue
    const s = idx.edgeSegs[ei]
    const t = Math.min(1, Math.max(0, ((x - s.ax) * s.dx + (z - s.az) * s.dz) * s.invL2))
    const d = Math.hypot(x - (s.ax + s.dx * t), z - (s.az + s.dz * t))
    if (d < s.padBase + pad) return true
  }
  return false
}

function pointNearBuilding(idx: CityClearanceIndex, x: number, z: number, pad: number): boolean {
  const k = cellKey(Math.floor(x / idx.cellSize), Math.floor(z / idx.cellSize))
  const list = idx.buildingCells.get(k)
  if (!list) return false
  for (const bi of list) {
    const b = idx.buildingBoxes[bi]
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (pointInPolygon(x, z, b.poly)) return true
    if (pad > 0) {
      const poly = b.poly
      for (let m = 0; m < poly.length; m++) {
        const [ax, az] = poly[m],
          [bx, bz] = poly[(m + 1) % poly.length]
        const dx = bx - ax,
          dz = bz - az,
          l2 = dx * dx + dz * dz || 1
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2))
        if (Math.hypot(x - (ax + dx * t), z - (az + dz * t)) < pad) return true
      }
    }
  }
  return false
}

const distToSeg2D = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
  const dx = bx - ax,
    dz = bz - az,
    l2 = dx * dx + dz * dz || 1
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2))
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t))
}

/**
 * Spatial exclusion predicate for `DemoWorld` ambient grass (`detail: 'ambient'`) around a `City`:
 * excludes all roads, sidewalks, bridges, building footprints (with foundation pad), farm yards/fields,
 * and wet terrain/water.
 */
export function isExcludedByCity(
  city: City | null | undefined,
  world: World,
  x: number,
  z: number,
  isTall: boolean
): boolean {
  const plan = city?.plan
  if (!plan) return true
  const idx = getClearanceIndex(plan)
  if (pointNearRoad(idx, x, z, isTall ? 2.4 : 1.15)) return true
  if (pointNearBuilding(idx, x, z, isTall ? 2.6 : 1.35)) return true
  const farm = plan.farm
  if (farm) {
    if (pointInPolygon(x, z, farm.yard)) return true
    if (farm.fields.some((f) => pointInPolygon(x, z, f.polygon))) return true
  }
  if (plan.site.contains(x, z) && plan.site.wet(x, z)) return true
  const smp = world.sample(x, z)
  if (smp.river > 0.04) return true
  if (!Number.isNaN(smp.waterLevel) && smp.elevation <= smp.waterLevel + 0.55) return true
  if (isTall && distToSeg2D(x, z, plan.center[0] + 28, plan.center[1] + 36, plan.center[0], plan.center[1]) < 9)
    return true
  return false
}

export interface CityTreeSystem {
  group: THREE.Group
  sync: (city: City) => boolean
  clear: () => void
  dispose: () => void
}

/**
 * Pre-generated instanced street, park, and Plains/Utah outskirts tree & scrub layers shared by
 * `city.ts` and `city-r3f.tsx`. Renders cleanly at both street-level and 1.2 km aerial views.
 */
function buildTreeProto(name: SpeciesName): TreeProto {
  const p = species[name]
  const detail =
    name === 'sagebrush' || name === 'rabbitbrush' || name === 'bunchgrass'
      ? 0.14
      : name === 'juniper' || name === 'scrubOak'
        ? 0.16
        : 0.18
  const geo = generateTree(p, 11 + name.length * 17, { detail })
  return {
    trunkGeo: geo.trunk,
    leavesGeo: geo.leaves,
    barkMat: createBarkMaterial(p),
    leafMat: createLeafMaterial(p)
  }
}

export function createCityTreeSystem(world: World, parent?: THREE.Object3D): CityTreeSystem {
  const treeProtos = new Map<SpeciesName, TreeProto>()
  for (const name of CITY_SCENERY_SPECIES) {
    treeProtos.set(name, buildTreeProto(name))
  }
  return assembleCityTreeSystem(world, treeProtos, parent)
}

/** Time-sliced async variant of {@link createCityTreeSystem} yielding every 12 ms across species builds. */
export async function createCityTreeSystemAsync(
  world: World,
  parent?: THREE.Object3D,
  onProgress?: (fraction: number, detail: string) => void
): Promise<CityTreeSystem> {
  const treeProtos = new Map<SpeciesName, TreeProto>()
  const total = Math.max(1, CITY_SCENERY_SPECIES.length)
  let sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now()
  for (let i = 0; i < CITY_SCENERY_SPECIES.length; i++) {
    const name = CITY_SCENERY_SPECIES[i]
    onProgress?.(i / total, `Generating urban flora (${name})…`)
    treeProtos.set(name, buildTreeProto(name))
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (now - sliceStart >= 12 && i + 1 < CITY_SCENERY_SPECIES.length) {
      await yieldToMain()
      sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now()
    }
  }
  onProgress?.(1, 'Urban flora ready…')
  return assembleCityTreeSystem(world, treeProtos, parent)
}

function assembleCityTreeSystem(
  world: World,
  treeProtos: Map<SpeciesName, TreeProto>,
  parent?: THREE.Object3D
): CityTreeSystem {
  const group = new THREE.Group()
  group.name = 'CityTrees'
  parent?.add(group)

  let lastPlan: CityPlan | null = null

  function clear() {
    for (const child of group.children) {
      if (child instanceof THREE.InstancedMesh) child.dispose()
    }
    group.clear()
  }

  function sync(city: City): boolean {
    const plan = city.plan
    if (!plan || plan === lastPlan) return false
    lastPlan = plan
    clear()

    const idx = getClearanceIndex(plan)
    const palette: SpeciesName[] =
      plan.architecture === 'cold'
        ? ['spruce', 'birch']
        : plan.architecture === 'arid'
          ? ['olive', 'palm', 'juniper', 'scrubOak']
          : ['maple', 'oak', 'birch']
    const streetSpecies: SpeciesName =
      plan.architecture === 'cold' ? 'birch' : plan.architecture === 'arid' ? 'olive' : 'birch'
    const scrubPalette: SpeciesName[] =
      plan.architecture === 'cold'
        ? ['bunchgrass', 'juniper', 'rabbitbrush']
        : ['sagebrush', 'rabbitbrush', 'bunchgrass', 'juniper', 'scrubOak']

    const buckets = new Map<SpeciesName, THREE.Matrix4[]>()
    for (const name of CITY_SCENERY_SPECIES) buckets.set(name, [])

    const maxTotal = 300
    let total = 0

    const pushInst = (name: SpeciesName, x: number, y: number, z: number, scale: number, yaw: number) => {
      if (total >= maxTotal) return
      const list = buckets.get(name)
      if (!list) return
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
        new THREE.Vector3(scale, scale, scale)
      )
      list.push(m)
      total++
    }

    const rand = mulberry32(seedOf(city.options.seed) ^ 0x74ee)
    const treeOffset = city.options.terrain.roadOffset + city.options.roadLook.kerbHeight - 0.04
    const clearSight = (px: number, pz: number) =>
      distToSeg2D(px, pz, plan.center[0] + 28, plan.center[1] + 36, plan.center[0], plan.center[1]) >= 8.5

    // 1. Park trees & understory tufts inside park lots.
    for (const lot of plan.lots) {
      if (lot.district !== 'park' || total >= maxTotal) continue
      let minX = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxZ = -Infinity
      for (const [x, z] of lot.polygon) {
        minX = Math.min(minX, x)
        minZ = Math.min(minZ, z)
        maxX = Math.max(maxX, x)
        maxZ = Math.max(maxZ, z)
      }
      const step = 14
      for (let x = minX + step * 0.5; x < maxX && total < maxTotal; x += step) {
        for (let z = minZ + step * 0.5; z < maxZ && total < maxTotal; z += step) {
          const px = x + (rand() - 0.5) * step * 0.7
          const pz = z + (rand() - 0.5) * step * 0.7
          if (!pointInPolygon(px, pz, lot.polygon)) continue
          if (plan.site.wet(px, pz) || pointNearRoad(idx, px, pz, 2.5) || pointNearBuilding(idx, px, pz, 2.0)) continue
          const sp = palette[Math.floor(rand() * palette.length)]
          pushInst(sp, px, world.height(px, pz) - 0.08, pz, 0.65 + rand() * 0.4, rand() * Math.PI * 2)
        }
      }
      const scrubStep = 9
      for (let x = minX + scrubStep * 0.5; x < maxX && total < maxTotal; x += scrubStep) {
        for (let z = minZ + scrubStep * 0.5; z < maxZ && total < maxTotal; z += scrubStep) {
          if (rand() > 0.45) continue
          const px = x + (rand() - 0.5) * scrubStep * 0.7
          const pz = z + (rand() - 0.5) * scrubStep * 0.7
          if (!pointInPolygon(px, pz, lot.polygon)) continue
          if (plan.site.wet(px, pz) || pointNearRoad(idx, px, pz, 1.8) || pointNearBuilding(idx, px, pz, 1.5)) continue
          const sp = scrubPalette[Math.floor(rand() * 3)]
          pushInst(sp, px, world.height(px, pz) - 0.04, pz, 0.7 + rand() * 0.45, rand() * Math.PI * 2)
        }
      }
    }

    // 2. Street trees along urban paved sidewalks (clear of crossing roads and buildings).
    for (const e of plan.graph.edges) {
      if (total >= maxTotal) break
      if (e.bridge || e.surface !== 'asphalt' || e.sidewalk < 1.8) continue
      const len = plan.graph.length(e.id)
      const usable = len - 24
      if (usable <= 0) continue
      const n = Math.max(1, Math.floor(usable / 28))
      const a = plan.graph.nodes[e.a],
        b = plan.graph.nodes[e.b]
      const ux = (b.x - a.x) / len,
        uz = (b.z - a.z) / len
      const lx = -uz,
        lz = ux
      const pts = plan.profiles[e.id].points
      const yAt = (t: number) => {
        const f = t * (pts.length - 1)
        const i = Math.min(pts.length - 2, Math.floor(f))
        return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * (f - i)
      }
      const lat = e.width / 2 + Math.min(e.sidewalk - 0.5, 0.85)
      for (let i = 0; i < n && total < maxTotal; i++) {
        const t = (12 + ((i + 0.5) / n) * usable) / len
        const side = (i + e.id) % 2 === 0 ? 1 : -1
        const px = a.x + ux * (t * len) + lx * side * lat
        const pz = a.z + uz * (t * len) + lz * side * lat
        if (plan.site.wet(px, pz) || pointNearBuilding(idx, px, pz, 1.2) || pointNearRoad(idx, px, pz, 1.2, e.id))
          continue
        const sp = e.type === 'primary' && palette.length > 0 ? palette[i % palette.length] : streetSpecies
        const scale = sp === 'birch' ? 0.42 + rand() * 0.14 : 0.46 + rand() * 0.14
        pushInst(sp, px, yAt(t) + treeOffset, pz, scale, rand() * Math.PI * 2)
      }
    }

    // 3. Countryside trees & Plains/Utah outskirts scatter (juniper, scrubOak, sagebrush, rabbitbrush, bunchgrass)
    //    strictly outside roads, sidewalks, buildings, farm yards/fields, and water.
    const farm = plan.farm
    const rOut = plan.radius
    const outskirtsQuota = Math.min(130, Math.max(60, maxTotal - total))
    for (let i = 0; i < outskirtsQuota * 3 && total < maxTotal; i++) {
      const ang = hash01(i, 19, 3, seedOf(city.options.seed)) * Math.PI * 2
      const u = hash01(i, 31, 7, seedOf(city.options.seed))
      const dist = rOut * (0.48 + u * 1.45)
      const px = plan.center[0] + Math.cos(ang) * dist
      const pz = plan.center[1] + Math.sin(ang) * dist
      if (pointNearBuilding(idx, px, pz, 3.2) || pointNearRoad(idx, px, pz, 4.2)) continue
      if (farm) {
        if (pointInPolygon(px, pz, farm.yard)) continue
        if (farm.fields.some((f) => pointInPolygon(px, pz, f.polygon))) continue
      }
      const smp = world.sample(px, pz)
      if (smp.river > 0.04) continue
      if (!Number.isNaN(smp.waterLevel) && smp.elevation <= smp.waterLevel + 0.55) continue
      if (plan.site.contains(px, pz)) {
        if (plan.site.wet(px, pz) || plan.site.slope(px, pz) > 0.58) continue
      }
      const roll = hash01(i, 47, 13, seedOf(city.options.seed))
      if (roll < 0.35 && clearSight(px, pz)) {
        const sp = palette[i % palette.length]
        pushInst(sp, px, smp.elevation - 0.1, pz, 0.72 + (i % 5) * 0.08, ang)
      } else {
        const sp = scrubPalette[i % scrubPalette.length]
        const isWoodland = sp === 'juniper' || sp === 'scrubOak'
        if (isWoodland && !clearSight(px, pz)) continue
        const sc = isWoodland ? 0.65 + (i % 4) * 0.12 : 0.75 + (i % 5) * 0.14
        pushInst(sp, px, smp.elevation - 0.05, pz, sc, ang)
      }
    }

    for (const [sp, matrices] of buckets) {
      if (!matrices.length) continue
      const proto = treeProtos.get(sp)
      if (!proto) continue
      const trunk = new THREE.InstancedMesh(proto.trunkGeo, proto.barkMat, matrices.length)
      trunk.castShadow = false
      trunk.receiveShadow = true
      for (let i = 0; i < matrices.length; i++) trunk.setMatrixAt(i, matrices[i])
      trunk.instanceMatrix.needsUpdate = true
      trunk.computeBoundingSphere()
      group.add(trunk)
      if (proto.leavesGeo) {
        const leaves = new THREE.InstancedMesh(proto.leavesGeo, proto.leafMat, matrices.length)
        leaves.castShadow = false
        leaves.receiveShadow = true
        for (let i = 0; i < matrices.length; i++) leaves.setMatrixAt(i, matrices[i])
        leaves.instanceMatrix.needsUpdate = true
        leaves.computeBoundingSphere()
        group.add(leaves)
      }
    }
    return true
  }

  function dispose() {
    clear()
    group.removeFromParent()
    for (const proto of treeProtos.values()) {
      proto.trunkGeo.dispose()
      proto.leavesGeo?.dispose()
      proto.barkMat.dispose()
      proto.leafMat.dispose()
    }
  }

  return { group, sync, clear, dispose }
}

const grassColorCache = new WeakMap<Grass, { base: THREE.Color; tip: THREE.Color; height: number }>()
const _tmpBase = new THREE.Color()
const _tmpTip = new THREE.Color()
const _charColor = new THREE.Color('#1b1612')
const _snowColor = new THREE.Color('#e2e9f2')

/** Syncs `DemoWorld` ambient grass tint and height with city weather states (snow, wetness, burn). */
export function syncCityGrassWeather(grass: Grass | null | undefined, states: Partial<MaterialStates>): void {
  if (!grass) return
  let orig = grassColorCache.get(grass)
  if (!orig) {
    orig = {
      base: new THREE.Color(grass.settings.baseColor),
      tip: new THREE.Color(grass.settings.tipColor),
      height: grass.settings.bladeHeight
    }
    grassColorCache.set(grass, orig)
  }
  const wet = states.wetness ?? 0
  const snow = states.snow ?? 0
  const burn = states.burn ?? 0
  _tmpBase.copy(orig.base)
  _tmpTip.copy(orig.tip)
  if (wet > 0) {
    _tmpBase.multiplyScalar(1 - 0.35 * wet)
    _tmpTip.multiplyScalar(1 - 0.35 * wet)
  }
  if (burn > 0) {
    _tmpBase.lerp(_charColor, burn * 0.9)
    _tmpTip.lerp(_charColor, burn * 0.9)
  }
  if (snow > 0) {
    const sAmt = Math.min(1, snow * 1.1)
    _tmpBase.lerp(_snowColor, sAmt)
    _tmpTip.lerp(_snowColor, sAmt)
  }
  grass.set({
    baseColor: `#${_tmpBase.getHexString()}`,
    tipColor: `#${_tmpTip.getHexString()}`,
    bladeHeight: orig.height * (1 - snow * 0.55)
  })
}

/** Camera height above the ground under it: the zoom measure for shadow extent and traffic radius. */
export function cameraHeight(camera: THREE.Camera, world: World): number {
  return Math.max(0, camera.position.y - world.height(camera.position.x, camera.position.z))
}

/** Sun-shadow half-extent (m) from camera height: crisp at street level, covers the city from above. */
export function shadowHalfExtent(height: number): number {
  return Math.round(THREE.MathUtils.clamp(height * 0.9, 90, 700) / 20) * 20
}

export interface CityTrafficController {
  traffic: Traffic
  sync: (city: City, world: World) => boolean
  update: (dt: number, camera: THREE.Camera, city: City, camHeight: number) => void
  dispose: () => void
}

/** Ambient traffic synced to a `City` road graph with warm-start population on Frame 1. */
export function createCityTrafficController(parent?: THREE.Object3D): CityTrafficController {
  const traffic = new Traffic({ max: 48, spawnRate: 30, population: 0.5, parked: 0.2 })
  parent?.add(traffic.object)
  const warmCam = new THREE.PerspectiveCamera(50, 1, 1, 100)
  let lastPlan: CityPlan | null = null
  let lastOuterRadius = -1

  function applyTrafficShadows() {
    traffic.object.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = false
        obj.receiveShadow = true
      }
    })
  }

  function sync(city: City, world: World): boolean {
    const plan = city.plan
    if (!plan || plan === lastPlan) return false
    lastPlan = plan
    const sizePop: Record<string, number> = {
      farmstead: 0.12,
      hamlet: 0.2,
      village: 0.35,
      town: 0.6,
      city: 0.85,
      metropolis: 0.9
    }
    const sizeParked: Record<string, number> = {
      farmstead: 0.05,
      hamlet: 0.08,
      village: 0.15,
      town: 0.25,
      city: 0.3,
      metropolis: 0.3
    }
    const sz = city.options.size
    const [sx, szz] = plan.center
    traffic.object.position.y = city.options.terrain.roadOffset
    traffic.set({
      seed: city.options.seed,
      population: sizePop[sz] ?? 0.5,
      parked: sizeParked[sz] ?? 0.2,
      innerRadius: 12,
      outerRadius: Math.min(680, Math.max(360, plan.radius * 1.25)),
      spawnRate: 120
    })
    traffic.setRoads(city.graph)
    traffic.fleet.set({ castShadow: false })
    applyTrafficShadows()

    const y = world.height(sx, szz)
    warmCam.position.set(sx, y + 60, szz)
    warmCam.lookAt(sx, y + 500, szz)
    warmCam.updateMatrixWorld()
    for (let i = 0; i < 35; i++) traffic.update(0.1, warmCam)

    traffic.set({
      innerRadius: Math.min(70, Math.max(24, plan.radius * 0.2)),
      outerRadius: Math.min(680, Math.max(360, plan.radius * 1.25)),
      spawnRate: 30
    })
    lastOuterRadius = -1
    return true
  }

  function update(dt: number, camera: THREE.Camera, city: City, camHeight: number) {
    const r = city.plan?.radius ?? 500
    const nextOuter = Math.round(Math.min(680, Math.max(360, camHeight * 2 + r)))
    if (Math.abs(nextOuter - lastOuterRadius) > 25) {
      lastOuterRadius = nextOuter
      traffic.set({ outerRadius: nextOuter })
    }
    traffic.update(dt, camera)
  }

  function dispose() {
    traffic.dispose()
    traffic.object.removeFromParent()
  }

  return { traffic, sync, update, dispose }
}

/** Globe sun elevation/azimuth matching `city.ts`'s `syncGlobeSun`. */
export function cityGlobeSunAngles(hour: number, nightBlend = 0): { elevation: number; azimuth: number } {
  const dayPhase = Math.sin(((hour - 6) / 12) * Math.PI)
  const dayElev = hour >= 6 && hour <= 18 ? 4 + 44 * Math.max(0, dayPhase) : -14
  const elevation = THREE.MathUtils.lerp(dayElev, -14, nightBlend)
  const azimuth = ((hour - 6) * 15 + 90) % 360
  return { elevation, azimuth }
}

export { setTreeEnvironment }
