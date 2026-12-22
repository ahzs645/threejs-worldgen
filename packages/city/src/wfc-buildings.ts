import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  type Material,
  Mesh,
  MeshStandardNodeMaterial,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  type BufferAttribute
} from 'three/webgpu'
import { hash01 } from 'threejs-biomes'
import {
  AssetLibrary,
  compileConfigSet,
  createSyntheticConfigSet,
  createSyntheticConfigSetAssetLibrary,
  createSyntheticBuildingAssetLibrary,
  createSyntheticBuildingTileset,
  detailSolutionToPlacements,
  InstancedSynthesisView,
  loadAssetLibrary,
  loadConfigSetAssetLibrary,
  loadConfigSetManifest,
  loadTilesetManifest,
  pickMaterialVariantForSeed,
  resolveDevConfigSetUrl,
  resolveDevTilesetUrl,
  VolumeDetailSession,
  VolumeGrid,
  VolumeInstancedView,
  WaveFunctionCollapseSolver,
  type CompiledConfigSet,
  type ConfigSetManifest,
  type DetailRegionRule,
  type FootprintGrid,
  type LoadedAsset,
  type SynthesisPlacement,
  type TilesetManifest
} from 'threejs-wave-function-collapse'
import type { Building } from './buildings.ts'
import type { CityPlan } from './plan.ts'
import type { FacadeOptions, WeatherOptions, WfcBuildingMode, WfcBuildingsOptions } from './options.ts'
import { MeshBuilder, type MeshData } from './mesh-builder.ts'
import { orientedBox } from './polygon.ts'
import { candidateBlenderAssetUrls } from './blender-assets.ts'

/** Massing archetype used to sculpt voxel building footprints before detail WFC runs. */
export type WfcMassingArchetype =
  | 'steppedTower'
  | 'courtyardBlock'
  | 'lWingBlock'
  | 'terraceBlock'
  | 'podiumMidrise'
  | 'industrialHall'

/** Source of the active WFC `configset.json` asset bundle. */
export type CityWfcAssetSource = 'blender' | 'synthetic'

/** Loaded configset bundle ready for {@link planCityWfcBuildings} and {@link CityWfcView}. */
export interface LoadedCityWfcBundle {
  readonly source: CityWfcAssetSource
  readonly manifestUrl: string | null
  readonly manifest: ConfigSetManifest
  readonly compiled: CompiledConfigSet
  readonly library: AssetLibrary
}

/** Planned WFC placements and foundation plinths for a subset of a settlement's buildings. */
export interface CityWfcPlan {
  readonly buildingIds: Set<number>
  readonly archetypes: Record<number, WfcMassingArchetype>
  readonly placements: SynthesisPlacement[]
  readonly plinths: MeshData
}

/** Planned socket WFC (`tileset.json`) placements and foundation plinths for a subset of buildings. */
export interface CitySocketWfcPlan {
  readonly buildingIds: Set<number>
  readonly placements: SynthesisPlacement[]
  readonly plinths: MeshData
}

/** Loaded classic Socket WFC tileset manifest + cached asset library. */
export interface LoadedCitySocketWfcBundle {
  readonly source: CityWfcAssetSource
  readonly manifestUrl: string | null
  readonly manifest: TilesetManifest
  readonly library: AssetLibrary
}

export interface LoadedSocketManifestRecord {
  readonly source: CityWfcAssetSource
  readonly manifestUrl: string | null
  readonly baseUrl: string
  readonly manifest: TilesetManifest
}

const assetCache = new Map<string, Promise<LoadedCityWfcBundle | null>>()
const socketManifestCache = new Map<string, Promise<LoadedSocketManifestRecord | null>>()
const socketAssetCache = new Map<string, Promise<LoadedAsset | null>>()
const _color = new Color()
let warnedBlenderUnavailable = false

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/** Chooses a deterministic architectural massing archetype suited to the building's district and proportions. */
export function chooseWfcArchetype(b: Building, spotW: number, spotD: number, levels: number): WfcMassingArchetype {
  if (b.district === 'industrial' || b.style === 'shed') return 'industrialHall'
  const h = hash01(b.id, Math.round(b.seed * 1e6), 41, 17)
  if (b.style === 'tower' || b.floors >= 7 || levels >= 6) {
    return h < 0.55 ? 'steppedTower' : 'podiumMidrise'
  }
  if (spotW >= 5 && spotD >= 5 && levels >= 3) {
    if (h < 0.34) return 'courtyardBlock'
    if (h < 0.67) return 'terraceBlock'
    return 'podiumMidrise'
  }
  const choices: readonly WfcMassingArchetype[] = ['lWingBlock', 'terraceBlock', 'podiumMidrise', 'steppedTower']
  return choices[Math.floor(h * choices.length) % choices.length]
}

/** Stamps a solid architectural massing mask onto `grid` inside `[1..nx-2] × [0..levels-1] × [1..nz-2]`. */
function stampArchetypeMassing(
  grid: VolumeGrid,
  archetype: WfcMassingArchetype,
  wPts: number,
  dPts: number,
  levels: number,
  seedVal: number
): void {
  const x0 = 1
  const x1 = wPts
  const z0 = 1
  const z1 = dPts
  const flipX = hash01(seedVal, 3, 5, 1) > 0.5
  const flipZ = hash01(seedVal, 7, 11, 2) > 0.5

  for (let y = 0; y < levels; y++) {
    const t = y / Math.max(1, levels - 1)
    for (let x = x0; x <= x1; x++) {
      const rx = (x - x0) / Math.max(1, x1 - x0)
      const ux = flipX ? 1 - rx : rx
      for (let z = z0; z <= z1; z++) {
        const rz = (z - z0) / Math.max(1, z1 - z0)
        const uz = flipZ ? 1 - rz : rz
        let solid = true

        switch (archetype) {
          case 'industrialHall':
            solid = y < Math.max(1, levels - (t > 0.72 && ux > 0.65 ? 1 : 0))
            break
          case 'steppedTower': {
            const margin = t > 0.68 ? 0.22 : t > 0.36 ? 0.1 : 0
            solid = ux >= margin && ux <= 1 - margin && uz >= margin && uz <= 1 - margin
            break
          }
          case 'podiumMidrise': {
            if (y >= Math.max(1, Math.floor(levels * 0.42))) {
              solid = ux <= 0.72 && uz <= 0.85
            }
            break
          }
          case 'lWingBlock': {
            if (y >= 1) {
              const cutX = wPts >= 4 ? 0.48 : 0.35
              const cutZ = dPts >= 4 ? 0.48 : 0.35
              if (ux > cutX && uz > cutZ) solid = false
            }
            break
          }
          case 'terraceBlock': {
            const cut = t * 0.52
            if (uz > 1 - cut && levels >= 3 && y >= 1) solid = false
            break
          }
          case 'courtyardBlock': {
            if (y >= 1 && wPts >= 5 && dPts >= 5) {
              if (ux > 0.28 && ux < 0.72 && uz > 0.28 && uz < 0.72) solid = false
            }
            break
          }
        }
        if (solid) grid.set(x, y, z, 1)
      }
    }
  }
}

/** Builds district- and lot-appropriate WFC region rules for street storefronts, residential bays and industrial docks. */
function buildingRegionRules(b: Building, levels: number): DetailRegionRule[] {
  const rules: DetailRegionRule[] = []
  if (b.shops || b.district === 'downtown') {
    rules.push({
      min: [0, 0, 0],
      max: [32, 0, 32],
      categories: ['wall'],
      requireAnyTag: ['storefront', 'entrance'],
      filterMode: 'matching-only'
    })
  }
  if (b.district === 'residential' && levels >= 2) {
    rules.push({
      min: [0, 1, 0],
      max: [32, levels, 32],
      categories: ['wall'],
      forbidTags: ['louver', 'loading', 'mechanical'],
      filterMode: 'matching-only'
    })
  }
  if (b.district === 'industrial') {
    rules.push({
      min: [0, 0, 0],
      max: [32, 0, 32],
      requireAnyTag: ['loading', 'industrial', 'plain'],
      filterMode: 'matching-only'
    })
  }
  return rules
}

/** Appends a watertight concrete/stone foundation plinth under `box` from `y0` to `y1`. */
function appendPlinth(
  mb: MeshBuilder,
  cx: number,
  cz: number,
  ux: number,
  uz: number,
  hl: number,
  hw: number,
  y0: number,
  y1: number
): void {
  if (y1 <= y0 + 1e-3) return
  const vx = -uz
  const vz = ux
  const pts: [number, number][] = [
    [cx - ux * hl - vx * hw, cz - uz * hl - vz * hw],
    [cx + ux * hl - vx * hw, cz + uz * hl - vz * hw],
    [cx + ux * hl + vx * hw, cz + uz * hl + vz * hw],
    [cx - ux * hl + vx * hw, cz - uz * hl + vz * hw]
  ]
  mb.set('normal', 0, 1, 0)
  mb.quad(
    [
      [pts[0][0], y1, pts[0][1]],
      [pts[1][0], y1, pts[1][1]],
      [pts[2][0], y1, pts[2][1]],
      [pts[3][0], y1, pts[3][1]]
    ],
    [0, 0, hl * 2, 0, hl * 2, hw * 2, 0, hw * 2]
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

interface WfcBuildingCandidate {
  building: Building
  box: ReturnType<typeof orientedBox>
}

interface CityWfcPrep {
  empty?: CityWfcPlan
  resolvedCompiled?: CompiledConfigSet
  chosen?: WfcBuildingCandidate[]
  plinthBuilder: MeshBuilder
  buildingIds: Set<number>
  archetypes: Record<number, WfcMassingArchetype>
  placements: SynthesisPlacement[]
  cellX: number
  cellY: number
  cellZ: number
  ox: number
  oz: number
  nightScale: number
  litRatio: number
}

function prepareCityWfcPlan(
  plan: CityPlan,
  wfc: WfcBuildingsOptions,
  manifest: ConfigSetManifest,
  facade: FacadeOptions,
  compiled?: CompiledConfigSet,
  excludeIds?: ReadonlySet<number>
): CityWfcPrep {
  const plinthBuilder = new MeshBuilder({ position: 3, normal: 3, uv: 2 })
  const buildingIds = new Set<number>()
  const archetypes: Record<number, WfcMassingArchetype> = {}
  const placements: SynthesisPlacement[] = []

  if (wfc.mode === 'off' || wfc.share <= 0 || wfc.maxBuildings <= 0) {
    return {
      empty: { buildingIds, archetypes, placements, plinths: plinthBuilder.build() },
      plinthBuilder,
      buildingIds,
      archetypes,
      placements,
      cellX: 0,
      cellY: 0,
      cellZ: 0,
      ox: 0,
      oz: 0,
      nightScale: 0,
      litRatio: 0
    }
  }

  const resolvedCompiled = compiled ?? compileConfigSet(manifest, { facadeCoherence: wfc.facadeCoherence })
  const [cellX, cellY, cellZ] = resolvedCompiled.manifest.cellSize
  const [ox, oz] = plan.center

  const candidates: { building: Building; box: ReturnType<typeof orientedBox>; score: number }[] = []
  for (const b of plan.buildings) {
    if (b.use !== null || b.stilts > 0 || excludeIds?.has(b.id)) continue
    if (b.district === 'park' || b.district === 'farmland') continue
    const poly = b.parts[0]?.tiers[0]?.polygon
    if (!poly || poly.length < 3) continue
    const box = orientedBox(poly)
    const width = box.halfLength * 2
    const depth = box.halfWidth * 2
    if (width < 5.5 || depth < 5.5) continue
    const h = hash01(b.id, Math.round(b.seed * 1e6), 91, 13)
    if (h > wfc.share) continue
    const priority = (b.style === 'tower' ? 2.5 : b.style === 'block' ? 1.8 : 1.0) * Math.max(1, b.area) * b.floors
    candidates.push({ building: b, box, score: priority })
  }

  candidates.sort((a, b) => b.score - a.score || a.building.id - b.building.id)
  const chosen = candidates.slice(0, wfc.maxBuildings)
  const nightScale = clamp(facade.night, 0, 1) * clamp(facade.lightIntensity / 2.2, 0.25, 2.5)
  const litRatio = facade.windows.block.lit
  return {
    resolvedCompiled,
    chosen,
    plinthBuilder,
    buildingIds,
    archetypes,
    placements,
    cellX,
    cellY,
    cellZ,
    ox,
    oz,
    nightScale,
    litRatio
  }
}

function appendCityWfcBuilding(
  prep: CityWfcPrep,
  wfc: WfcBuildingsOptions,
  facade: FacadeOptions,
  weather: WeatherOptions,
  cand: WfcBuildingCandidate
): void {
  const { building: b, box } = cand
  const {
    resolvedCompiled,
    plinthBuilder,
    buildingIds,
    archetypes,
    placements,
    cellX,
    cellY,
    cellZ,
    ox,
    oz,
    nightScale,
    litRatio
  } = prep
  if (!resolvedCompiled) return
  const lotL = box.halfLength * 2
  const lotW = box.halfWidth * 2
  const wPts = clamp(Math.round((lotL * 0.9) / cellX), 2, 7)
  const dPts = clamp(Math.round((lotW * 0.9) / cellZ), 2, 7)
  const levels = clamp(Math.round(b.height / cellY), 2, 8)
  const nx = wPts + 2
  const ny = levels + 2
  const nz = dPts + 2

  const archetype = chooseWfcArchetype(b, wPts, dPts, levels)
  const grid = new VolumeGrid([nx, ny, nz])
  const seedInt = Math.max(1, Math.floor(hash01(b.id, Math.round(b.seed * 1e6), 27, 5) * 0x7fffffff))
  stampArchetypeMassing(grid, archetype, wPts, dPts, levels, seedInt)

  const session = new VolumeDetailSession(grid, resolvedCompiled, {
    seed: seedInt,
    enableMultiBlocks: wfc.enableMultiBlocks,
    facadeCoherence: wfc.facadeCoherence,
    regionRules: buildingRegionRules(b, levels),
    litWindowRatio: litRatio
  })
  const solution = session.solveFull()
  const rawPlacements = detailSolutionToPlacements(solution, resolvedCompiled, {
    seed: seedInt,
    centerFootprint: true,
    includeInstanceAttributes: true,
    litWindowRatio: litRatio
  })
  if (rawPlacements.length === 0) return

  buildingIds.add(b.id)
  archetypes[b.id] = archetype

  const approxSpanX = wPts * cellX
  const approxSpanZ = dPts * cellZ
  const fitXZ = clamp(Math.min((lotL * 0.94) / approxSpanX, (lotW * 0.94) / approxSpanZ), 0.72, 1.15)
  const fitY = clamp(b.height / Math.max(cellY, levels * cellY), 0.85, 1.2)

  const [ux, uz] = box.axis
  const rotLot = Math.atan2(-uz, ux)
  const vx = -uz
  const vz = ux
  const bcx = box.center[0] - ox
  const bcz = box.center[1] - oz

  const wallPalette = facade.walls[b.material]
  const hex = b.tint ?? (wallPalette[Math.floor(b.seed * wallPalette.length) % wallPalette.length] || '#d6cfc2')
  const k = 1 + (hash01(b.id, 7, 3, 1) - 0.5) * 2 * facade.variation
  _color.set(hex)
  const tintR = clamp(_color.r * k, 0.08, 1.0)
  const tintG = clamp(_color.g * k, 0.08, 1.0)
  const tintB = clamp(_color.b * k, 0.08, 1.0)
  const wearBase = clamp(Math.max(weather.walls.damage, weather.walls.burn * 0.65) + hash01(b.id, 3, 9, 4) * 0.14, 0, 1)

  for (let i = 0; i < rawPlacements.length; i++) {
    const p = rawPlacements[i]
    const lx = p.position[0] * fitXZ
    const ly = p.position[1] * fitY
    const lz = p.position[2] * fitXZ
    const wx = bcx + lx * ux + lz * vx
    const wz = bcz + lx * uz + lz * vz
    const sx = (p.scale?.[0] ?? 1) * fitXZ
    const sy = (p.scale?.[1] ?? 1) * fitY
    const sz = (p.scale?.[2] ?? 1) * fitXZ
    const baseEmission = typeof p.meta?.emission === 'number' ? p.meta.emission : 0

    placements.push({
      assetId: p.assetId,
      position: [wx, b.base + ly, wz],
      rotation: [p.rotation[0], rotLot + p.rotation[1], p.rotation[2]],
      scale: [sx, sy, sz],
      tags: p.tags,
      meta: {
        ...p.meta,
        buildingId: b.id,
        baseEmission,
        tintR: typeof p.meta?.tintR === 'number' ? clamp(tintR * (0.65 + 0.35 * p.meta.tintR), 0.06, 1) : tintR,
        tintG: typeof p.meta?.tintG === 'number' ? clamp(tintG * (0.65 + 0.35 * p.meta.tintG), 0.06, 1) : tintG,
        tintB: typeof p.meta?.tintB === 'number' ? clamp(tintB * (0.65 + 0.35 * p.meta.tintB), 0.06, 1) : tintB,
        wear: wearBase,
        emission: baseEmission * nightScale
      }
    })
  }

  appendPlinth(
    plinthBuilder,
    bcx,
    bcz,
    ux,
    uz,
    approxSpanX * fitXZ * 0.48,
    approxSpanZ * fitXZ * 0.48,
    b.bottom,
    b.base + 0.14
  )
}

/**
 * Deterministically selects eligible hero/mixed buildings from `plan` and synthesizes their modular geometry
 * via `VolumeDetailSession` and `manifest`. Returns city-local `SynthesisPlacement` items plus plinth geometry
 * and the set of building IDs replaced so procedural batches can skip them cleanly.
 */
export function planCityWfcBuildings(
  plan: CityPlan,
  wfc: WfcBuildingsOptions,
  manifest: ConfigSetManifest,
  facade: FacadeOptions,
  weather: WeatherOptions,
  compiled?: CompiledConfigSet,
  excludeIds?: ReadonlySet<number>
): CityWfcPlan {
  const prep = prepareCityWfcPlan(plan, wfc, manifest, facade, compiled, excludeIds)
  if (prep.empty) return prep.empty
  for (const cand of prep.chosen!) appendCityWfcBuilding(prep, wfc, facade, weather, cand)
  return {
    buildingIds: prep.buildingIds,
    archetypes: prep.archetypes,
    placements: prep.placements,
    plinths: prep.plinthBuilder.build()
  }
}

/** Time-sliced async variant of {@link planCityWfcBuildings} yielding every `budgetMs` (`12 ms`). */
export async function planCityWfcBuildingsAsync(
  plan: CityPlan,
  wfc: WfcBuildingsOptions,
  manifest: ConfigSetManifest,
  facade: FacadeOptions,
  weather: WeatherOptions,
  compiled?: CompiledConfigSet,
  excludeIds?: ReadonlySet<number>,
  asyncOpts: { budgetMs?: number } = {}
): Promise<CityWfcPlan> {
  const prep = prepareCityWfcPlan(plan, wfc, manifest, facade, compiled, excludeIds)
  if (prep.empty) return prep.empty
  const budgetMs = Math.max(4, asyncOpts.budgetMs ?? 12)
  const chosen = prep.chosen!
  let sliceStart = performance.now()
  for (let i = 0; i < chosen.length; i++) {
    appendCityWfcBuilding(prep, wfc, facade, weather, chosen[i])
    if (performance.now() - sliceStart >= budgetMs && i + 1 < chosen.length && typeof setTimeout === 'function') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
  }
  return {
    buildingIds: prep.buildingIds,
    archetypes: prep.archetypes,
    placements: prep.placements,
    plinths: prep.plinthBuilder.build()
  }
}

/** Builds a centered `[1..wPts] x [1..dPts]` footprint grid inside a `[wPts+2, dPts+2]` socket-WFC grid. */
function buildSocketFootprint(wPts: number, dPts: number, levels: number, seedVal: number): FootprintGrid {
  const nx = wPts + 2
  const nz = dPts + 2
  const cells = new Array<boolean | number>(nx * nz).fill(false)
  const useL = wPts >= 4 && dPts >= 4 && hash01(seedVal, 17, 29, 3) > 0.55
  const flipX = hash01(seedVal, 5, 11, 7) > 0.5
  const flipZ = hash01(seedVal, 13, 19, 9) > 0.5

  for (let z = 1; z <= dPts; z++) {
    const rz = (z - 1) / Math.max(1, dPts - 1)
    const uz = flipZ ? 1 - rz : rz
    for (let x = 1; x <= wPts; x++) {
      const rx = (x - 1) / Math.max(1, wPts - 1)
      const ux = flipX ? 1 - rx : rx
      if (useL && ux > 0.52 && uz > 0.52) continue
      cells[x + z * nx] = levels
    }
  }
  return { width: nx, depth: nz, cells }
}

interface CitySocketPrep {
  empty?: CitySocketWfcPlan
  chosen?: WfcBuildingCandidate[]
  plinthBuilder: MeshBuilder
  buildingIds: Set<number>
  placements: SynthesisPlacement[]
  cellX: number
  cellY: number
  cellZ: number
  ox: number
  oz: number
}

function prepareCitySocketWfcPlan(
  plan: CityPlan,
  wfc: WfcBuildingsOptions,
  manifest: TilesetManifest,
  excludeIds?: ReadonlySet<number>
): CitySocketPrep {
  const plinthBuilder = new MeshBuilder({ position: 3, normal: 3, uv: 2 })
  const buildingIds = new Set<number>()
  const placements: SynthesisPlacement[] = []

  if (wfc.mode === 'off' || !wfc.socketWfc || wfc.share <= 0 || wfc.maxBuildings <= 0) {
    return {
      empty: { buildingIds, placements, plinths: plinthBuilder.build() },
      plinthBuilder,
      buildingIds,
      placements,
      cellX: 0,
      cellY: 0,
      cellZ: 0,
      ox: 0,
      oz: 0
    }
  }

  const [cellX, cellY, cellZ] = manifest.cellSize
  const [ox, oz] = plan.center
  const candidates: { building: Building; box: ReturnType<typeof orientedBox>; score: number }[] = []
  for (const b of plan.buildings) {
    if (b.use !== null || b.stilts > 0 || excludeIds?.has(b.id)) continue
    if (b.district === 'park' || b.district === 'farmland' || b.floors > 5) continue
    const poly = b.parts[0]?.tiers[0]?.polygon
    if (!poly || poly.length < 3) continue
    const box = orientedBox(poly)
    const width = box.halfLength * 2
    const depth = box.halfWidth * 2
    if (width < 6 || depth < 6) continue
    const h = hash01(b.id, Math.round(b.seed * 1e6), 53, 19)
    if (h > Math.max(0.25, wfc.share)) continue
    const pitchedBoost = b.district === 'residential' || b.style === 'house' ? 1.6 : 1.0
    const score = pitchedBoost * Math.max(1, b.area) * (0.6 + h)
    candidates.push({ building: b, box, score })
  }

  candidates.sort((a, b) => b.score - a.score || a.building.id - b.building.id)
  return {
    chosen: candidates.slice(0, wfc.maxBuildings),
    plinthBuilder,
    buildingIds,
    placements,
    cellX,
    cellY,
    cellZ,
    ox,
    oz
  }
}

function appendCitySocketWfcBuilding(
  prep: CitySocketPrep,
  wfc: WfcBuildingsOptions,
  manifest: TilesetManifest,
  cand: WfcBuildingCandidate
): void {
  const { building: b, box } = cand
  const { plinthBuilder, buildingIds, placements, cellX, cellY, cellZ, ox, oz } = prep
  const lotL = box.halfLength * 2
  const lotW = box.halfWidth * 2
  const wPts = clamp(Math.round((lotL * 0.88) / cellX), 2, 6)
  const dPts = clamp(Math.round((lotW * 0.88) / cellZ), 2, 6)
  const levels = clamp(Math.round(b.height / cellY) + 1, 3, 5)
  const nx = wPts + 2
  const nz = dPts + 2

  const seedInt = Math.max(1, Math.floor(hash01(b.id, Math.round(b.seed * 1e6), 67, 23) * 0x7fffffff))
  const footprint = buildSocketFootprint(wPts, dPts, levels, seedInt)
  const solver = new WaveFunctionCollapseSolver(manifest, {
    seed: seedInt,
    size: [nx, levels, nz],
    maxRestarts: 4,
    maxBacktracks: 200,
    centerFootprint: true,
    facadeCoherence: wfc.facadeCoherence,
    footprint
  })
  const result = solver.solve()
  if (result.status !== 'solved' || result.placements.length === 0) return

  buildingIds.add(b.id)
  const buildingVariant =
    b.district === 'industrial'
      ? 'industrial'
      : b.material === 'stone'
        ? 'limestone'
        : pickMaterialVariantForSeed(seedInt)
  const approxSpanX = wPts * cellX
  const approxSpanZ = dPts * cellZ
  const fitXZ = clamp(Math.min((lotL * 0.94) / approxSpanX, (lotW * 0.94) / approxSpanZ), 0.7, 1.2)
  const fitY = clamp(b.height / Math.max(cellY, (levels - 1) * cellY), 0.8, 1.25)

  const [ux, uz] = box.axis
  const rotLot = Math.atan2(-uz, ux)
  const vx = -uz
  const vz = ux
  const bcx = box.center[0] - ox
  const bcz = box.center[1] - oz

  for (let i = 0; i < result.placements.length; i++) {
    const p = result.placements[i]
    const lx = p.position[0] * fitXZ
    const ly = p.position[1] * fitY
    const lz = p.position[2] * fitXZ
    const wx = bcx + lx * ux + lz * vx
    const wz = bcz + lx * uz + lz * vz
    placements.push({
      assetId: p.assetId,
      position: [wx, b.base + ly, wz],
      rotation: [p.rotation[0], rotLot + p.rotation[1], p.rotation[2]],
      scale: [fitXZ, fitY, fitXZ],
      tags: p.tags,
      meta: { ...p.meta, buildingId: b.id, variant: buildingVariant }
    })
  }

  appendPlinth(
    plinthBuilder,
    bcx,
    bcz,
    ux,
    uz,
    approxSpanX * fitXZ * 0.48,
    approxSpanZ * fitXZ * 0.48,
    b.bottom,
    b.base + 0.14
  )
}

/**
 * Synthesizes pitched/mansard/historic brick, stone and clapboard-siding buildings from
 * classic socket-based WFC (`assets/wfc/tileset.json`, 64 Blender GLB tiles) without overlapping `excludeIds`.
 */
export function planCitySocketWfcBuildings(
  plan: CityPlan,
  wfc: WfcBuildingsOptions,
  manifest: TilesetManifest,
  _facade: FacadeOptions,
  _weather: WeatherOptions,
  excludeIds?: ReadonlySet<number>
): CitySocketWfcPlan {
  const prep = prepareCitySocketWfcPlan(plan, wfc, manifest, excludeIds)
  if (prep.empty) return prep.empty
  for (const cand of prep.chosen!) appendCitySocketWfcBuilding(prep, wfc, manifest, cand)
  return { buildingIds: prep.buildingIds, placements: prep.placements, plinths: prep.plinthBuilder.build() }
}

/** Time-sliced async variant of {@link planCitySocketWfcBuildings} yielding every `budgetMs` (`12 ms`). */
export async function planCitySocketWfcBuildingsAsync(
  plan: CityPlan,
  wfc: WfcBuildingsOptions,
  manifest: TilesetManifest,
  _facade: FacadeOptions,
  _weather: WeatherOptions,
  excludeIds?: ReadonlySet<number>,
  asyncOpts: { budgetMs?: number } = {}
): Promise<CitySocketWfcPlan> {
  const prep = prepareCitySocketWfcPlan(plan, wfc, manifest, excludeIds)
  if (prep.empty) return prep.empty
  const budgetMs = Math.max(4, asyncOpts.budgetMs ?? 12)
  const chosen = prep.chosen!
  let sliceStart = performance.now()
  for (let i = 0; i < chosen.length; i++) {
    appendCitySocketWfcBuilding(prep, wfc, manifest, chosen[i])
    if (performance.now() - sliceStart >= budgetMs && i + 1 < chosen.length && typeof setTimeout === 'function') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
  }
  return { buildingIds: prep.buildingIds, placements: prep.placements, plinths: prep.plinthBuilder.build() }
}

function directoryOf(url: string): string {
  const clean = url.split('?')[0].split('#')[0]
  const slash = clean.lastIndexOf('/')
  return slash >= 0 ? clean.slice(0, slash + 1) : './'
}

function candidateManifestUrls(mode: WfcBuildingMode, overrideUrl: string, assetBase: string): string[] {
  if (mode === 'off' || mode === 'synthetic') return []
  return candidateBlenderAssetUrls('cfg/configset.json', assetBase, overrideUrl, resolveDevConfigSetUrl())
}

function createSyntheticBundle(): LoadedCityWfcBundle {
  const manifest = createSyntheticConfigSet()
  const compiled = compileConfigSet(manifest, { facadeCoherence: true })
  const library = createSyntheticConfigSetAssetLibrary(manifest)
  return { source: 'synthetic', manifestUrl: null, manifest, compiled, library }
}

/**
 * Loads (and caches) the WFC modular asset library + compiled configset manifest according to `options.mode`:
 * - `'off'`: resolves immediately to `null`.
 * - `'synthetic'` (or Node / headless environments without browser `fetch`): builds the lightweight synthetic fallback.
 * - `'auto'` / `'blender'`: attempts to load Blender `configset.json` GLBs from `/assets/cfg/` (or `manifestUrl`),
 *   falling back to synthetic in `'auto'` if unavailable.
 */
export function loadCityWfcBundle(options: WfcBuildingsOptions): Promise<LoadedCityWfcBundle | null> {
  if (options.mode === 'off') return Promise.resolve(null)
  const key = `${options.mode}|${options.manifestUrl.trim()}|${options.assetBase}`
  const existing = assetCache.get(key)
  if (existing) return existing

  const promise = (async (): Promise<LoadedCityWfcBundle | null> => {
    const canFetchBrowser = typeof window !== 'undefined' && typeof fetch === 'function'
    if (options.mode === 'synthetic' || !canFetchBrowser) {
      return options.mode === 'blender' ? null : createSyntheticBundle()
    }

    for (const url of candidateManifestUrls(options.mode, options.manifestUrl, options.assetBase)) {
      try {
        const manifest = await loadConfigSetManifest(url)
        const library = await loadConfigSetAssetLibrary(manifest, { baseUrl: directoryOf(url) })
        const compiled = compileConfigSet(manifest, { facadeCoherence: true })
        return { source: 'blender', manifestUrl: url, manifest, compiled, library }
      } catch {
        // Try next candidate manifest path.
      }
    }

    if (options.mode === 'blender') {
      if (!warnedBlenderUnavailable) {
        warnedBlenderUnavailable = true
        console.warn('[threejs-city] Blender configset.json could not be fetched; keeping procedural buildings.')
      }
      return null
    }
    return createSyntheticBundle()
  })()

  assetCache.set(key, promise)
  return promise
}

/**
 * Synchronous synthetic bundle accessor for immediate first-frame rendering while Blender GLBs load asynchronously.
 */
export function getSyntheticCityWfcBundle(): LoadedCityWfcBundle {
  return createSyntheticBundle()
}

function candidateSocketManifestUrls(mode: WfcBuildingMode, overrideUrl: string, assetBase: string): string[] {
  if (mode === 'off' || mode === 'synthetic') return []
  return candidateBlenderAssetUrls('wfc/tileset.json', assetBase, overrideUrl, resolveDevTilesetUrl())
}

/** Loads (and caches) only the classic Socket WFC `tileset.json` manifest (fast JSON fetch before GLB streaming). */
export function loadCitySocketWfcManifest(options: WfcBuildingsOptions): Promise<LoadedSocketManifestRecord | null> {
  if (options.mode === 'off' || !options.socketWfc) return Promise.resolve(null)
  const canFetchBrowser = typeof window !== 'undefined' && typeof fetch === 'function'
  if (options.mode === 'synthetic' || !canFetchBrowser) {
    if (options.mode === 'blender') return Promise.resolve(null)
    const manifest = createSyntheticBuildingTileset()
    return Promise.resolve({ source: 'synthetic', manifestUrl: null, baseUrl: '', manifest })
  }

  const key = `${options.mode}|${options.tilesetUrl.trim()}|${options.assetBase}`
  const existing = socketManifestCache.get(key)
  if (existing) return existing

  const promise = (async (): Promise<LoadedSocketManifestRecord | null> => {
    for (const url of candidateSocketManifestUrls(options.mode, options.tilesetUrl, options.assetBase)) {
      try {
        const manifest = await loadTilesetManifest(url)
        return { source: 'blender', manifestUrl: url, baseUrl: directoryOf(url), manifest }
      } catch {
        // Try next candidate tileset path.
      }
    }
    if (options.mode === 'blender') return null
    const manifest = createSyntheticBuildingTileset()
    return { source: 'synthetic', manifestUrl: null, baseUrl: '', manifest }
  })()

  socketManifestCache.set(key, promise)
  return promise
}

/**
 * Loads (and caches per tile ID) the socket-WFC tile GLBs referenced by `requiredTileIds`,
 * avoiding fetching unused tiles across settlements.
 */
export async function loadCitySocketWfcBundle(
  options: WfcBuildingsOptions,
  requiredTileIds?: ReadonlySet<string>
): Promise<LoadedCitySocketWfcBundle | null> {
  const record = await loadCitySocketWfcManifest(options)
  if (!record) return null
  if (record.source === 'synthetic') {
    return {
      source: 'synthetic',
      manifestUrl: null,
      manifest: record.manifest,
      library: createSyntheticBuildingAssetLibrary(record.manifest)
    }
  }

  const wantIds = requiredTileIds
    ? new Set(requiredTileIds)
    : new Set(record.manifest.tiles.filter((t) => t.mesh !== null).map((t) => t.id))

  const missingTiles = record.manifest.tiles.filter((t) => {
    if (t.mesh === null || !wantIds.has(t.id)) return false
    return !socketAssetCache.has(`${record.baseUrl}|${t.id}`)
  })

  if (missingTiles.length > 0) {
    const partialManifest: TilesetManifest = { ...record.manifest, tiles: missingTiles }
    const batchPromise = loadAssetLibrary(partialManifest, { baseUrl: record.baseUrl })
    for (const t of missingTiles) {
      socketAssetCache.set(
        `${record.baseUrl}|${t.id}`,
        batchPromise.then((lib) => lib.get(t.id) ?? null).catch(() => null)
      )
    }
    await batchPromise
  }

  const assets: LoadedAsset[] = []
  const variantSet = new Set<string>()
  await Promise.all(
    [...wantIds].map(async (id) => {
      const p = socketAssetCache.get(`${record.baseUrl}|${id}`)
      const loaded = p ? await p : null
      if (loaded) {
        assets.push(loaded)
        for (const part of loaded.parts) {
          if (part.variantMaterials) {
            for (const name of Object.keys(part.variantMaterials)) variantSet.add(name)
          }
        }
      }
    })
  )
  return {
    source: 'blender',
    manifestUrl: record.manifestUrl,
    manifest: record.manifest,
    library: new AssetLibrary(assets, undefined, [...variantSet])
  }
}

/** Returns a synchronous synthetic socket-WFC bundle for headless/Node execution. */
export function getSyntheticCitySocketWfcBundle(): LoadedCitySocketWfcBundle {
  const manifest = createSyntheticBuildingTileset()
  return {
    source: 'synthetic',
    manifestUrl: null,
    manifest,
    library: createSyntheticBuildingAssetLibrary(manifest)
  }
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

/**
 * Renderable Three.js view holding Volume WFC + Socket WFC modular building batches and foundation plinths for one `City`.
 */
export class CityWfcView {
  readonly object = new Group()
  readonly view = new VolumeInstancedView({ batchMode: 'merged', castShadow: true, receiveShadow: true })
  readonly socketView = new InstancedSynthesisView({
    batchMode: 'merged',
    worldChunkSize: null,
    castShadow: true,
    receiveShadow: true
  })
  private plinthMeshes: Mesh[] = []
  private plinthMaterial: Material | null = null
  private lastNight = -1
  private disposed = false
  /** Hidden building ids, each building's merged vertex ranges (built on first use) and the unhidden positions. */
  readonly hidden = new Set<number>()
  private ranges: Map<number, { mesh: Mesh; start: number; end: number }[]> | null = null
  private readonly positions = new Map<Mesh, Float32Array>()

  constructor(
    plan: CityWfcPlan | null,
    bundle: LoadedCityWfcBundle | null,
    facade: FacadeOptions,
    socketPlan?: CitySocketWfcPlan | null,
    socketBundle?: LoadedCitySocketWfcBundle | null
  ) {
    this.object.name = 'CityWfcBuildings'
    if (plan && bundle && plan.placements.length > 0) {
      this.view.setPlacements(plan.placements, bundle.library)
      this.object.add(this.view.object)
    }
    if (socketPlan && socketBundle && socketPlan.placements.length > 0) {
      this.socketView.setPlacements(socketPlan.placements, socketBundle.library)
      this.object.add(this.socketView.object)
    }
    const fineDetailRe =
      /glass|window|trim|frame|mullion|sign|lamp|door|gutter|rail|plant|flower|awning|balcony|ac|vent|pipe|wire|shutter|sill/i
    for (const root of [this.view.object, this.socketView.object]) {
      root.traverse((obj) => {
        const mesh = obj as Mesh
        if (!mesh.isMesh) return
        const mat = mesh.material
        const isTransparent = Array.isArray(mat) ? mat.some((m) => Boolean(m?.transparent)) : Boolean(mat?.transparent)
        const matName = Array.isArray(mat) ? mat.map((m) => m?.name ?? '').join(' ') : (mat?.name ?? '')
        const g = mesh.geometry
        const tris = g?.index ? g.index.count / 3 : (g?.attributes?.position?.count ?? 0) / 3
        if (isTransparent || fineDetailRe.test(`${matName} ${mesh.name ?? ''}`) || tris < 1500) {
          mesh.castShadow = false
        }
      })
    }

    const plinthGeos: MeshData[] = []
    if (plan && plan.plinths.count > 0) plinthGeos.push(plan.plinths)
    if (socketPlan && socketPlan.plinths.count > 0) plinthGeos.push(socketPlan.plinths)

    if (plinthGeos.length > 0) {
      this.plinthMaterial = new MeshStandardNodeMaterial({ color: '#706c64', roughness: 0.92, metalness: 0.02 })
      for (const data of plinthGeos) {
        const mesh = new Mesh(buildBufferGeometry(data), this.plinthMaterial)
        mesh.name = 'WfcPlinths'
        mesh.castShadow = true
        mesh.receiveShadow = true
        this.object.add(mesh)
        this.plinthMeshes.push(mesh)
      }
    }

    this.setNight(facade.night, facade.lightIntensity)
  }

  /** Updates per-vertex WFC window emission when the time of day / `facade.night` changes. */
  setNight(night: number, lightIntensity = 2.2): void {
    if (this.disposed) return
    const strength = clamp(night, 0, 1) * clamp(lightIntensity / 2.2, 0.25, 2.5)
    if (Math.abs(strength - this.lastNight) < 1e-3) return
    this.lastNight = strength

    for (const mesh of this.view.meshes) {
      const attr = mesh.geometry.getAttribute('aEmission') as BufferAttribute | undefined
      const meta = this.view.getBatchMeta(mesh)
      if (!attr || !meta || !(attr.array instanceof Float32Array)) continue
      const arr = attr.array
      for (let i = 0; i < meta.placements.length; i++) {
        const raw = meta.placements[i].meta?.baseEmission
        const baseE = typeof raw === 'number' ? raw : 0
        const vStart = meta.vertStarts[i]
        const vEnd = meta.vertStarts[i + 1]
        arr.fill(baseE * strength, vStart, vEnd)
      }
      attr.needsUpdate = true
    }
  }

  /**
   * Shows or hides one building's modular geometry (`City.updateLod` swaps it for the simple box when far).
   * Hidden placements collapse to degenerate triangles inside the merged batches: no draw, no shadow.
   */
  setBuildingVisible(buildingId: number, visible: boolean): void {
    if (this.disposed || visible !== this.hidden.has(buildingId)) return
    if (visible) this.hidden.delete(buildingId)
    else this.hidden.add(buildingId)
    if (!this.ranges) {
      this.ranges = new Map()
      for (const view of [this.view, this.socketView])
        for (const mesh of view.meshes) {
          const meta = view.getBatchMeta(mesh)
          if (!meta) continue
          for (let i = 0; i < meta.placements.length; i++) {
            const id = meta.placements[i].meta?.buildingId
            if (typeof id !== 'number') continue
            const list = this.ranges.get(id) ?? []
            list.push({ mesh, start: meta.vertStarts[i] * 3, end: meta.vertStarts[i + 1] * 3 })
            this.ranges.set(id, list)
          }
        }
    }
    for (const { mesh, start, end } of this.ranges.get(buildingId) ?? []) {
      const attr = mesh.geometry.getAttribute('position') as BufferAttribute
      const arr = attr.array as Float32Array
      let orig = this.positions.get(mesh)
      if (!orig) this.positions.set(mesh, (orig = arr.slice()))
      if (visible) arr.set(orig.subarray(start, end), start)
      else arr.fill(0, start, end)
      attr.needsUpdate = true
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.view.dispose()
    this.socketView.dispose()
    for (const mesh of this.plinthMeshes) {
      mesh.geometry.dispose()
      mesh.removeFromParent()
    }
    this.plinthMeshes = []
    this.plinthMaterial?.dispose()
    this.plinthMaterial = null
    this.object.removeFromParent()
  }
}
