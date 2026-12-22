import {
  Box3,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  type Object3D,
  Quaternion,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  Vector3
} from 'three/webgpu'
import { hash01 } from 'threejs-biomes'
import { BLENDER_ASSET_CATALOG, type BlenderAssetPlacement, type BlenderCatalogEntry } from './blender-assets.ts'
import type { Building } from './buildings.ts'
import { MeshBuilder, type MeshData } from './mesh-builder.ts'
import type { WfcBuildingsOptions } from './options.ts'
import type { CityPlan } from './plan.ts'
import { orientedBox, pointInPolygon, polygonCentroid, type Vec2 } from './polygon.ts'

/** Planned standalone Blender buildings and contextual props/livestock/crops/RVs/clutter for one {@link City}. */
export interface CityBlenderPlan {
  readonly buildingIds: Set<number>
  readonly buildingPlacements: BlenderAssetPlacement[]
  readonly propPlacements: BlenderAssetPlacement[]
  readonly plinths: MeshData
}

const ALL_BUILDING_ROUND_ROBIN = [
  'city-brownstone',
  'city-diner',
  'city-bakery',
  'city-fire-station',
  'city-library',
  'city-apartments',
  'city-cinema',
  'city-school',
  'city-town-hall'
] as const

const SUBURBAN_HOUSE_ROUND_ROBIN = [
  'suburban-ranch-house',
  'suburban-colonial',
  'suburban-craftsman',
  'suburban-cape-cod',
  'suburban-modern-farmhouse',
  'suburban-mid-century'
] as const

const CLUTTER_IDS = ['clutter-ac', 'clutter-vent', 'clutter-skylight', 'clutter-dish'] as const
const RV_IDS = ['rv-motorhome-sand', 'rv-motorhome-white', 'rv-travel-trailer', 'rv-aluminium-caravan'] as const
const GRAZING_IDS = ['livestock-cow-holstein', 'livestock-cow-brown', 'livestock-sheep', 'livestock-pig'] as const
const CHICKEN_IDS = ['livestock-chicken-white', 'livestock-chicken-brown'] as const

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function appendPlinth(
  mb: MeshBuilder,
  cx: number,
  cz: number,
  rx: number,
  rz: number,
  fx: number,
  fz: number,
  hr: number,
  hf: number,
  y0: number,
  y1: number
): void {
  if (y1 <= y0 + 1e-3) return
  const pts: [number, number][] = [
    [cx - rx * hr - fx * hf, cz - rz * hr - fz * hf],
    [cx + rx * hr - fx * hf, cz + rz * hr - fz * hf],
    [cx + rx * hr + fx * hf, cz + rz * hr + fz * hf],
    [cx - rx * hr + fx * hf, cz - rz * hr + fz * hf]
  ]
  mb.set('normal', 0, 1, 0)
  mb.quad(
    [
      [pts[0][0], y1, pts[0][1]],
      [pts[1][0], y1, pts[1][1]],
      [pts[2][0], y1, pts[2][1]],
      [pts[3][0], y1, pts[3][1]]
    ],
    [0, 0, hr * 2, 0, hr * 2, hf * 2, 0, hf * 2]
  )
  for (let i = 0; i < 4; i++) {
    const a = pts[i]
    const n = pts[(i + 1) % 4]
    const dx = n[0] - a[0]
    const dz = n[1] - a[1]
    const len = Math.hypot(dx, dz) || 1
    mb.set('normal', -dz / len, 0, dx / len)
    mb.quad(
      [
        [a[0], y0, a[1]],
        [a[0], y1, a[1]],
        [n[0], y1, n[1]],
        [n[0], y0, n[1]]
      ],
      [0, 0, 0, y1 - y0, len, y1 - y0, len, 0]
    )
  }
}

function projectPolyOnFacing(
  poly: readonly Vec2[],
  nx: number,
  nz: number
): { cx: number; cz: number; width: number; depth: number; rx: number; rz: number; fx: number; fz: number } {
  const len = Math.hypot(nx, nz) || 1
  const fx = nx / len
  const fz = nz / len
  const rx = fz
  const rz = -fx

  let minR = Infinity
  let maxR = -Infinity
  let minF = Infinity
  let maxF = -Infinity
  for (let i = 0; i < poly.length; i++) {
    const [x, z] = poly[i]
    const pr = x * rx + z * rz
    const pf = x * fx + z * fz
    if (pr < minR) minR = pr
    if (pr > maxR) maxR = pr
    if (pf < minF) minF = pf
    if (pf > maxF) maxF = pf
  }
  const midR = 0.5 * (minR + maxR)
  const midF = 0.5 * (minF + maxF)
  return {
    cx: midR * rx + midF * fx,
    cz: midR * rz + midF * fz,
    width: Math.max(2, maxR - minR),
    depth: Math.max(2, maxF - minF),
    rx,
    rz,
    fx,
    fz
  }
}

/**
 * Deterministically assigns Blender's 44 standalone catalog GLBs across matching city, suburban, and
 * rural lots, landmarks, rooftops, parks, RV spots, and farmsteads without overlapping `excludeIds`.
 */
export function planCityBlenderAssets(
  plan: CityPlan,
  wfc: WfcBuildingsOptions,
  catalogEntries: readonly BlenderCatalogEntry[] = BLENDER_ASSET_CATALOG,
  excludeIds: ReadonlySet<number> = new Set(),
  heightAt?: (frameX: number, frameZ: number) => number
): CityBlenderPlan {
  const plinthBuilder = new MeshBuilder({ position: 3, normal: 3, uv: 2 })
  const buildingIds = new Set<number>()
  const buildingPlacements: BlenderAssetPlacement[] = []
  const propPlacements: BlenderAssetPlacement[] = []

  if (wfc.mode === 'off' || !wfc.blenderCatalog) {
    return { buildingIds, buildingPlacements, propPlacements, plinths: plinthBuilder.build() }
  }

  const byId = new Map<string, BlenderCatalogEntry>(catalogEntries.map((e) => [e.id, e]))
  const [ox, oz] = plan.center
  const groundY = (fx: number, fz: number) => (heightAt ? heightAt(fx, fz) : plan.site.height(fx, fz))

  // Keep XZ bounding circles of every building in city-local coordinates to prevent yard props intersecting walls.
  const buildingObstacles: { x: number; z: number; r: number }[] = []
  for (const b of plan.buildings) {
    const poly = b.parts[0]?.tiers[0]?.polygon
    if (!poly || poly.length < 3) continue
    const box = orientedBox(poly)
    buildingObstacles.push({
      x: box.center[0] - ox,
      z: box.center[1] - oz,
      r: Math.hypot(box.halfLength, box.halfWidth) + 1.2
    })
  }
  const isClearOfBuildings = (lx: number, lz: number, clearance = 2.0): boolean => {
    for (let i = 0; i < buildingObstacles.length; i++) {
      const o = buildingObstacles[i]
      if (Math.hypot(lx - o.x, lz - o.z) < o.r + clearance) return false
    }
    return true
  }

  const placeOnLot = (b: Building, assetId: string): boolean => {
    if (buildingIds.has(b.id) || excludeIds.has(b.id)) return false
    const entry = byId.get(assetId)
    const poly = b.parts[0]?.tiers[0]?.polygon
    if (!entry || !poly || poly.length < 3) return false

    const rotY = Math.atan2(b.entrance.nx, b.entrance.nz)
    const proj = projectPolyOnFacing(poly, b.entrance.nx, b.entrance.nz)
    const fitW = (proj.width * 0.9) / Math.max(1, entry.footprint[0])
    const fitD = (proj.depth * 0.9) / Math.max(1, entry.footprint[1])
    const scaleXZ = clamp(Math.min(fitW, fitD), assetId === 'suburban-supermarket' ? 0.36 : 0.52, 1.4)
    const targetH = b.height > 0.5 ? b.height : entry.size[1]
    const scaleY = clamp(scaleXZ * 0.55 + (targetH / Math.max(1.5, entry.size[1])) * 0.45, 0.65, 1.35)

    const lcX = proj.cx - ox
    const lcZ = proj.cz - oz
    buildingIds.add(b.id)
    buildingPlacements.push({
      id: assetId,
      position: [lcX, b.base, lcZ],
      rotationY: rotY,
      scale: [scaleXZ, scaleY, scaleXZ],
      buildingId: b.id
    })

    const halfR = Math.min(proj.width * 0.48, entry.footprint[0] * scaleXZ * 0.49)
    const halfF = Math.min(proj.depth * 0.48, entry.footprint[1] * scaleXZ * 0.49)
    appendPlinth(plinthBuilder, lcX, lcZ, proj.rx, proj.rz, proj.fx, proj.fz, halfR, halfF, b.bottom, b.base + 0.14)
    return true
  }

  // ---- A. Farmsteads (rural buildings, silos, coop, troughs, hay bales, livestock, corn & wheat) ----
  const farm = plan.farm
  if (farm) {
    let siloIdx = 0
    let siloAnchor: { x: number; z: number; base: number } | null = null

    for (const b of plan.buildings) {
      if (b.use === 'farmhouse') placeOnLot(b, 'rural-farmhouse')
      else if (b.use === 'barn') placeOnLot(b, 'rural-barn')
      else if (b.use === 'machineShed') placeOnLot(b, 'rural-machine-shed')
      else if (b.use === 'silo') {
        const sid = siloIdx % 2 === 0 ? 'farm-concrete-silo' : 'farm-harvestore-silo'
        if (placeOnLot(b, sid) && !siloAnchor) {
          siloAnchor = { x: b.center[0] - ox, z: b.center[1] - oz, base: b.base }
        }
        siloIdx++
      }
    }

    const [yardCx, yardCz] = polygonCentroid(farm.yard)
    // Guarantee both concrete and harvestore silos appear on a farmstead when possible.
    if (siloIdx <= 1) {
      const neededIds = siloIdx === 0 ? ['farm-concrete-silo', 'farm-harvestore-silo'] : ['farm-harvestore-silo']
      const anchorLx = siloAnchor ? siloAnchor.x : yardCx - ox
      const anchorLz = siloAnchor ? siloAnchor.z : yardCz - oz
      for (const sid of neededIds) {
        let placed = false
        for (let r = 8; r <= 26 && !placed; r += 3.5) {
          for (let k = 0; k < 16; k++) {
            const ang = (k / 16) * Math.PI * 2 + (sid === 'farm-harvestore-silo' ? 0.35 : 0)
            const lx = anchorLx + Math.cos(ang) * r
            const lz = anchorLz + Math.sin(ang) * r
            const fx = ox + lx
            const fz = oz + lz
            if (!pointInPolygon(fx, fz, farm.yard) || !isClearOfBuildings(lx, lz, 2.2)) continue
            propPlacements.push({
              id: sid,
              position: [lx, groundY(fx, fz), lz],
              rotationY: 0,
              scale: [0.9, 0.9, 0.9]
            })
            buildingObstacles.push({ x: lx, z: lz, r: 3.6 })
            placed = true
            break
          }
        }
      }
    }

    // Place a Chicken Coop + chickens + Water Trough + Hay Bales inside the farmyard in clear spots.
    let coopSpot: [number, number] | null = null
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2 + 0.35
      const rad = 11 + (k % 3) * 5
      const fx = yardCx + Math.cos(ang) * rad
      const fz = yardCz + Math.sin(ang) * rad
      const lx = fx - ox
      const lz = fz - oz
      if (!pointInPolygon(fx, fz, farm.yard) || !isClearOfBuildings(lx, lz, 3.8)) continue
      coopSpot = [lx, lz]
      propPlacements.push({
        id: 'rural-chicken-coop',
        position: [lx, groundY(fx, fz), lz],
        rotationY: ang + Math.PI * 0.5,
        scale: [0.85, 0.85, 0.85]
      })
      buildingObstacles.push({ x: lx, z: lz, r: 3.6 })
      for (let c = 0; c < 6; c++) {
        const ca = (c / 6) * Math.PI * 2 + hash01(k, c, 3, 1) * 0.5
        const cr = 3.2 + (c % 2) * 1.4
        const cfx = fx + Math.cos(ca) * cr
        const cfz = fz + Math.sin(ca) * cr
        propPlacements.push({
          id: CHICKEN_IDS[c % CHICKEN_IDS.length],
          position: [cfx - ox, groundY(cfx, cfz), cfz - oz],
          rotationY: hash01(c, k, 9, 2) * Math.PI * 2,
          scale: [1.1, 1.1, 1.1]
        })
      }
      break
    }

    // Water trough in yard.
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2 + 1.1
      const fx = yardCx + Math.cos(ang) * 13
      const fz = yardCz + Math.sin(ang) * 13
      const lx = fx - ox
      const lz = fz - oz
      if (!pointInPolygon(fx, fz, farm.yard) || !isClearOfBuildings(lx, lz, 2.0)) continue
      propPlacements.push({
        id: 'farm-water-trough',
        position: [lx, groundY(fx, fz), lz],
        rotationY: ang,
        scale: [1, 1, 1]
      })
      break
    }

    // Scatter round bales, livestock herds & showcase crops on matching fields (with yard edge fallbacks).
    let placedGrazers = 0
    let placedBales = 0
    let placedCorn = 0
    let placedWheat = 0

    for (const fl of farm.fields) {
      const [fcx, fcz] = polygonCentroid(fl.polygon)
      if (fl.crop === 'pasture') {
        for (let i = 0; i < 8; i++) {
          const ang = (i / 8) * Math.PI * 2 + hash01(fl.id, i, 4, 2) * 0.6
          const rad = 8 + hash01(fl.id, i, 7, 5) * 16
          const fx = fcx + Math.cos(ang) * rad
          const fz = fcz + Math.sin(ang) * rad
          if (!pointInPolygon(fx, fz, fl.polygon)) continue
          propPlacements.push({
            id: GRAZING_IDS[(placedGrazers + i) % GRAZING_IDS.length],
            position: [fx - ox, groundY(fx, fz), fz - oz],
            rotationY: hash01(fl.id, i, 11, 3) * Math.PI * 2,
            scale: [1, 1, 1]
          })
          placedGrazers++
        }
      } else if (fl.crop === 'corn' && placedCorn < 12) {
        for (let i = 0; i < 6; i++) {
          const d = (i - 2.5) * 2.2
          const fx = fcx + fl.rows[0] * d
          const fz = fcz + fl.rows[1] * d
          if (!pointInPolygon(fx, fz, fl.polygon)) continue
          propPlacements.push({
            id: 'crop-corn-stalk',
            position: [fx - ox, groundY(fx, fz), fz - oz],
            rotationY: hash01(fl.id, i, 19, 8) * Math.PI * 2,
            scale: [1, 1, 1]
          })
          placedCorn++
        }
      } else if ((fl.crop === 'wheat' || fl.crop === 'fallow') && placedWheat < 14) {
        for (let i = 0; i < 6; i++) {
          const d = (i - 2.5) * 1.8
          const fx = fcx + fl.rows[0] * d
          const fz = fcz + fl.rows[1] * d
          if (!pointInPolygon(fx, fz, fl.polygon)) continue
          propPlacements.push({
            id: 'crop-wheat-tuft',
            position: [fx - ox, groundY(fx, fz), fz - oz],
            rotationY: hash01(fl.id, i, 23, 9) * Math.PI * 2,
            scale: [1.1, 1.1, 1.1]
          })
          placedWheat++
        }
        if (placedBales < 4) {
          propPlacements.push({
            id: 'farm-round-bale',
            position: [fcx - ox, groundY(fcx, fcz), fcz - oz],
            rotationY: hash01(fl.id, 1, 29, 3) * Math.PI,
            scale: [1, 1, 1]
          })
          placedBales++
        }
      }
    }

    // Fallbacks on farmyard perimeter if seed lacked pasture/corn/wheat fields.
    if (placedGrazers === 0) {
      for (let i = 0; i < GRAZING_IDS.length; i++) {
        const ang = (i / GRAZING_IDS.length) * Math.PI * 2 + 0.4
        const fx = yardCx + Math.cos(ang) * 16
        const fz = yardCz + Math.sin(ang) * 16
        if (!isClearOfBuildings(fx - ox, fz - oz, 1.5)) continue
        propPlacements.push({
          id: GRAZING_IDS[i],
          position: [fx - ox, groundY(fx, fz), fz - oz],
          rotationY: ang,
          scale: [1, 1, 1]
        })
      }
    }
    if (placedBales === 0 && coopSpot) {
      const fx = ox + coopSpot[0] + 4.2
      const fz = oz + coopSpot[1]
      propPlacements.push({
        id: 'farm-round-bale',
        position: [coopSpot[0] + 4.2, groundY(fx, fz), coopSpot[1]],
        rotationY: 0.4,
        scale: [1, 1, 1]
      })
    }

    return { buildingIds, buildingPlacements, propPlacements, plinths: plinthBuilder.build() }
  }

  // ---- B. Settlements (hamlet -> metropolis) ----
  // 1. Landmarks: Town Hall uses the Blender Town Hall GLB.
  for (const b of plan.buildings) {
    if (b.use === 'townHall' && !excludeIds.has(b.id)) {
      placeOnLot(b, 'city-town-hall')
    }
  }

  // 2. Gather eligible non-excluded lots sorted deterministically for balanced district representation.
  const towers: { b: Building; area: number; minSide: number }[] = []
  const commercial: { b: Building; area: number; minSide: number }[] = []
  const houses: { b: Building; area: number; minSide: number; distFromCenter: number }[] = []

  for (const b of plan.buildings) {
    if (b.use !== null || b.stilts > 0 || excludeIds.has(b.id) || buildingIds.has(b.id)) continue
    if (b.district === 'park' || b.district === 'farmland') continue
    const poly = b.parts[0]?.tiers[0]?.polygon
    if (!poly || poly.length < 3) continue
    const box = orientedBox(poly)
    const minSide = Math.min(box.halfLength * 2, box.halfWidth * 2)
    if (minSide < 5.5) continue
    if (b.style === 'tower' || b.floors >= 7) {
      towers.push({ b, area: b.area, minSide })
    } else if (b.district === 'downtown' || b.shops) {
      commercial.push({ b, area: b.area, minSide })
    } else if (b.style === 'house' || b.district === 'residential') {
      houses.push({
        b,
        area: b.area,
        minSide,
        distFromCenter: Math.hypot(b.center[0] - ox, b.center[1] - oz)
      })
    }
  }

  towers.sort((a, b) => b.area - a.area || a.b.id - b.b.id)
  commercial.sort((a, b) => b.area - a.area || a.b.id - b.b.id)
  houses.sort((a, b) => a.b.id - b.b.id)

  const maxBlenderBuildings = Math.max(8, Math.round(wfc.maxBuildings * 1.15))
  const houseReserve =
    houses.length > 0 ? Math.min(houses.length, Math.max(2, Math.floor(maxBlenderBuildings * 0.25))) : 0
  const commercialReserve =
    commercial.length > 0 ? Math.min(commercial.length, Math.max(2, Math.floor(maxBlenderBuildings * 0.25))) : 0

  // Place tall/office/apartment assets cleanly.
  let placedCount = 0
  const towerCap = Math.max(1, maxBlenderBuildings - houseReserve - commercialReserve)
  for (let i = 0; i < towers.length && placedCount < towerCap; i++) {
    const id = i % 2 === 0 ? 'city-office-tower' : 'city-apartments'
    if (placeOnLot(towers[i].b, id)) placedCount++
  }

  // Place largest commercial lot as Supermarket + Shopping Cart Corral near street entrance.
  let supermarketPlaced = false
  const commercialCap = Math.max(1, maxBlenderBuildings - houseReserve)
  for (let i = 0; i < commercial.length && placedCount < commercialCap; i++) {
    const item = commercial[i]
    if (!supermarketPlaced && item.minSide >= 13) {
      if (placeOnLot(item.b, 'suburban-supermarket')) {
        supermarketPlaced = true
        placedCount++
        const b = item.b
        const cx = b.entrance.x + b.entrance.nx * 3.8 - ox
        const cz = b.entrance.z + b.entrance.nz * 3.8 - oz
        const fx = ox + cx
        const fz = oz + cz
        propPlacements.push({
          id: 'prop-cart-corral',
          position: [cx, groundY(fx, fz), cz],
          rotationY: Math.atan2(b.entrance.nx, b.entrance.nz) + Math.PI * 0.5,
          scale: [0.85, 0.85, 0.85]
        })
      }
      continue
    }
    const id = ALL_BUILDING_ROUND_ROBIN[(i - (supermarketPlaced ? 1 : 0)) % ALL_BUILDING_ROUND_ROBIN.length]
    if (placeOnLot(item.b, id)) placedCount++
  }

  // Place one outer residential lot as RV Park Office + parked RVs + Picnic Table, and cycle all 6 house styles.
  let rvOfficePlaced = false
  const outerHouses = [...houses].sort((a, b) => b.distFromCenter - a.distFromCenter)
  if (outerHouses.length > 0 && placedCount < maxBlenderBuildings) {
    const rvLot = outerHouses[0]
    if (placeOnLot(rvLot.b, 'suburban-rv-park-office')) {
      rvOfficePlaced = true
      placedCount++
      const b = rvLot.b
      const rotY = Math.atan2(b.entrance.nx, b.entrance.nz)
      const perpX = Math.cos(rotY)
      const perpZ = -Math.sin(rotY)
      const lcX = b.center[0] - ox
      const lcZ = b.center[1] - oz
      // Place RVs along open bays beside/ahead of RV Park Office only where clear of neighbor buildings.
      for (let r = 0; r < RV_IDS.length; r++) {
        const offsetSide = (r - 1.5) * 5.4
        const offsetFwd = 9.5 + (r % 2) * 2.0
        const lx = lcX + perpX * offsetSide + b.entrance.nx * offsetFwd
        const lz = lcZ + perpZ * offsetSide + b.entrance.nz * offsetFwd
        if (!isClearOfBuildings(lx, lz, 2.2)) continue
        const fx = ox + lx
        const fz = oz + lz
        propPlacements.push({
          id: RV_IDS[r],
          position: [lx, groundY(fx, fz), lz],
          rotationY: rotY,
          scale: [0.85, 0.85, 0.85]
        })
      }
      const pfx = b.entrance.x + perpX * 4.5 + b.entrance.nx * 3.5
      const pfz = b.entrance.z + perpZ * 4.5 + b.entrance.nz * 3.5
      if (isClearOfBuildings(pfx - ox, pfz - oz, 0.8)) {
        propPlacements.push({
          id: 'prop-picnic-table',
          position: [pfx - ox, groundY(pfx, pfz), pfz - oz],
          rotationY: rotY,
          scale: [1, 1, 1]
        })
      }
    }
  }

  // Fallback RVs + picnic tables in large park lots if outer lot lacked clearance or residential houses.
  let houseIdx = 0
  for (let i = 0; i < houses.length && placedCount < maxBlenderBuildings; i++) {
    const b = houses[i].b
    if (buildingIds.has(b.id)) continue
    const id = SUBURBAN_HOUSE_ROUND_ROBIN[houseIdx % SUBURBAN_HOUSE_ROUND_ROBIN.length]
    if (placeOnLot(b, id)) {
      placedCount++
      houseIdx++
    }
  }

  // 3. Parks: scatter Picnic Tables cleanly inside park lots (plus fallback RV showcase if rvOfficePlaced had cramped bays).
  let parkTables = 0
  for (const lot of plan.lots) {
    if (lot.district !== 'park' || parkTables >= 12) continue
    const [lxFrame, lzFrame] = polygonCentroid(lot.polygon)
    const lx = lxFrame - ox
    const lz = lzFrame - oz
    if (!isClearOfBuildings(lx, lz, 1.5)) continue
    propPlacements.push({
      id: 'prop-picnic-table',
      position: [lx, groundY(lxFrame, lzFrame), lz],
      rotationY: hash01(lot.id, 3, 7, 1) * Math.PI,
      scale: [1, 1, 1]
    })
    parkTables++
    if (!rvOfficePlaced) {
      for (let r = 0; r < 2; r++) {
        const px = lxFrame + (r - 0.5) * 5.0
        const pz = lzFrame + 4.5
        if (!pointInPolygon(px, pz, lot.polygon)) continue
        propPlacements.push({
          id: RV_IDS[r],
          position: [px - ox, groundY(px, pz), pz - oz],
          rotationY: 0,
          scale: [0.85, 0.85, 0.85]
        })
      }
      rvOfficePlaced = true
    }
  }

  // 4. Rooftop Clutter (all 4: AC, Vent, Skylight, Dish) mounted cleanly on remaining procedural flat-roof buildings.
  let clutterCount = 0
  for (let i = 0; i < plan.buildings.length && clutterCount < 64; i++) {
    const b = plan.buildings[i]
    if (buildingIds.has(b.id) || excludeIds.has(b.id) || b.stilts > 0) continue
    const part = b.parts[0]
    if (part?.roof !== 'flat' || !part.tiers.length) continue
    const roofPoly = part.tiers[part.tiers.length - 1].polygon
    const roofBox = orientedBox(roofPoly)
    if (Math.min(roofBox.halfLength, roofBox.halfWidth) < 2.2) continue

    const cid = CLUTTER_IDS[clutterCount % CLUTTER_IDS.length]
    const lx = roofBox.center[0] - ox
    const lz = roofBox.center[1] - oz
    const rotY = Math.atan2(-roofBox.axis[1], roofBox.axis[0])
    propPlacements.push({
      id: cid,
      position: [lx, b.base + b.height, lz],
      rotationY: rotY,
      scale: [1, 1, 1],
      buildingId: b.id
    })
    clutterCount++
  }

  return { buildingIds, buildingPlacements, propPlacements, plinths: plinthBuilder.build() }
}

function buildBufferGeometry(d: MeshData): BufferGeometry {
  const g = new BufferGeometry()
  for (const [k, a] of Object.entries(d.attributes)) g.setAttribute(k, new Float32BufferAttribute(a, d.itemSizes[k]))
  g.setIndex(
    d.index instanceof Uint16Array ? new Uint16BufferAttribute(d.index, 1) : new Uint32BufferAttribute(d.index, 1)
  )
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

interface Bucket {
  readonly part: {
    readonly geometry: BufferGeometry
    readonly material: Material | Material[]
    readonly localMatrix: Matrix4
  }
  readonly castShadow: boolean
  readonly matrices: Matrix4[]
  mesh: InstancedMesh | null
}

/** One instance of one GLB part inside a shared {@link Bucket}. */
interface Slot {
  readonly bucket: Bucket
  readonly index: number
}

const _hidden = new Matrix4().makeScale(0, 0, 0)

/** Hides instances with a zero matrix (no draw, no shadow) and restores their placement matrix. */
function setSlotsVisible(slots: readonly Slot[], visible: boolean): void {
  for (const { bucket, index } of slots) {
    if (!bucket.mesh) continue
    bucket.mesh.setMatrixAt(index, visible ? bucket.matrices[index] : _hidden)
    bucket.mesh.instanceMatrix.needsUpdate = true
  }
}

/**
 * Renderable Three.js view mounting cloned standalone Blender catalog GLBs and foundation plinths for one `City`.
 * Shared template geometries and materials remain cached in `blender-assets.ts`; `dispose()` only releases
 * per-city plinth resources and removes the cloned instance hierarchy.
 */
export class CityBlenderView {
  readonly object = new Group()
  private plinthMesh: Mesh | null = null
  private plinthMaterial: MeshStandardNodeMaterial | null = null
  private disposed = false
  /** Instance slots per building id, and per prop placement (with its position), for distance LOD. */
  private readonly buildingSlots = new Map<number, Slot[]>()
  private readonly props: { position: Vector3; slots: Slot[]; visible: boolean }[] = []

  constructor(plan: CityBlenderPlan, templates: ReadonlyMap<string, Object3D>) {
    this.object.name = 'CityBlenderAssets'

    interface TemplatePart {
      readonly geometry: BufferGeometry
      readonly material: Material | Material[]
      readonly localMatrix: Matrix4
      readonly localMaxDim: number
      readonly localVolume: number
      readonly transparent: boolean
      shadowEligible: boolean
    }

    const tmpBox = new Box3()
    const tmpSize = new Vector3()
    const partsById = new Map<string, TemplatePart[]>()
    const extractParts = (id: string, tpl: Object3D): TemplatePart[] => {
      let parts = partsById.get(id)
      if (parts) return parts
      parts = []
      tpl.updateMatrixWorld(true)
      const invRoot = new Matrix4().copy(tpl.matrixWorld).invert()
      tpl.traverse((node) => {
        const mesh = node as Mesh
        if (!mesh.isMesh || !mesh.geometry || !mesh.material) return
        const localMatrix = new Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld)
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
        let localMaxDim = 0
        let localVolume = 0
        if (mesh.geometry.boundingBox) {
          tmpBox.copy(mesh.geometry.boundingBox).applyMatrix4(localMatrix)
          tmpBox.getSize(tmpSize)
          localMaxDim = Math.max(tmpSize.x, tmpSize.y, tmpSize.z)
          localVolume = tmpSize.x * tmpSize.y * tmpSize.z
        }
        const transparent = Array.isArray(mesh.material)
          ? mesh.material.some((m) => Boolean(m?.transparent))
          : Boolean(mesh.material?.transparent)
        parts!.push({
          geometry: mesh.geometry,
          material: mesh.material,
          localMatrix,
          localMaxDim,
          localVolume,
          transparent,
          shadowEligible: false
        })
      })
      const shadowCandidates = parts
        .filter((part) => !part.transparent && part.localMaxDim >= 3.5 && part.localVolume >= 12)
        .sort((a, b) => b.localVolume - a.localVolume)
      for (let i = 0; i < Math.min(2, shadowCandidates.length); i++) {
        shadowCandidates[i].shadowEligible = true
      }
      partsById.set(id, parts)
      return parts
    }

    const buckets = new Map<string, Bucket>()
    const pos = new Vector3()
    const quat = new Quaternion()
    const scl = new Vector3()
    const yAxis = new Vector3(0, 1, 0)
    const placeMat = new Matrix4()

    const pushPlacements = (items: readonly BlenderAssetPlacement[], defaultShadow: boolean) => {
      for (let i = 0; i < items.length; i++) {
        const p = items[i]
        const tpl = templates.get(p.id)
        if (!tpl) continue
        const parts = extractParts(p.id, tpl)
        if (!parts.length) continue
        const building = defaultShadow ? p.buildingId : undefined
        const slots = (building !== undefined && this.buildingSlots.get(building)) || []
        if (building !== undefined) this.buildingSlots.set(building, slots)
        else if (!defaultShadow) this.props.push({ position: new Vector3(...p.position), slots, visible: true })
        const castShadow = defaultShadow || p.id.startsWith('rv-') || p.id.startsWith('farm-')
        pos.set(p.position[0], p.position[1], p.position[2])
        quat.setFromAxisAngle(yAxis, p.rotationY)
        scl.set(p.scale[0], p.scale[1], p.scale[2])
        placeMat.compose(pos, quat, scl)
        for (let pi = 0; pi < parts.length; pi++) {
          const part = parts[pi]
          const partShadow = castShadow && part.shadowEligible
          const key = `${p.id}|${pi}|${partShadow ? 1 : 0}`
          let bucket = buckets.get(key)
          if (!bucket) {
            bucket = { part, castShadow: partShadow, matrices: [], mesh: null }
            buckets.set(key, bucket)
          }
          slots.push({ bucket, index: bucket.matrices.length })
          bucket.matrices.push(new Matrix4().multiplyMatrices(placeMat, part.localMatrix))
        }
      }
    }

    pushPlacements(plan.buildingPlacements, true)
    pushPlacements(plan.propPlacements, false)

    for (const [key, bucket] of buckets) {
      const { part, castShadow, matrices } = bucket
      const inst = new InstancedMesh(part.geometry, part.material, matrices.length)
      bucket.mesh = inst
      inst.name = `CityBlender_${key}`
      inst.castShadow = castShadow
      inst.receiveShadow = true
      for (let i = 0; i < matrices.length; i++) inst.setMatrixAt(i, matrices[i])
      inst.instanceMatrix.needsUpdate = true
      inst.computeBoundingSphere()
      inst.matrixAutoUpdate = false
      inst.updateMatrix()
      this.object.add(inst)
    }

    if (plan.plinths.count > 0) {
      this.plinthMaterial = new MeshStandardNodeMaterial({ color: '#6b675f', roughness: 0.92, metalness: 0.02 })
      this.plinthMesh = new Mesh(buildBufferGeometry(plan.plinths), this.plinthMaterial)
      this.plinthMesh.name = 'BlenderPlinths'
      this.plinthMesh.castShadow = true
      this.plinthMesh.receiveShadow = true
      this.object.add(this.plinthMesh)
    }
  }

  /** Shows or hides one building's catalog GLB (`City.updateLod` swaps it for the simple box when far). */
  setBuildingVisible(buildingId: number, visible: boolean): void {
    const slots = this.buildingSlots.get(buildingId)
    if (slots) setSlotsVisible(slots, visible)
  }

  /** Hides props farther than `hide` from `camera` (in this view's parent space). */
  updateProps(camera: Vector3, hide: number): void {
    for (const p of this.props) {
      const visible = p.position.distanceTo(camera) <= hide
      if (visible === p.visible) continue
      p.visible = visible
      setSlotsVisible(p.slots, visible)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const child of this.object.children) {
      if (child instanceof InstancedMesh) child.dispose()
    }
    this.object.clear()
    if (this.plinthMesh) {
      this.plinthMesh.geometry.dispose()
      this.plinthMesh.removeFromParent()
      this.plinthMesh = null
    }
    this.plinthMaterial?.dispose()
    this.plinthMaterial = null
    this.object.removeFromParent()
  }
}
