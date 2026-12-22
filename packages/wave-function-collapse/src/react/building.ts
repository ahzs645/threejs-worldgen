/**
 * High-level one-line `<Building lot={polygon} style="brownstone" floors={[3, 6]} seed={3} />`
 * component running the full massing scalar field → `VolumeGrid.fromField` → `ConfigurationLayer`
 * → detail WFC → instanced rendering pipeline.
 */
import { createElement, useMemo, type ReactNode, type Ref } from 'react'
import type { Vec3 } from '../core/base.ts'
import { hashSeed } from '../core/rng.ts'
import { DEFAULT_SPOT_SIZE } from '../volume/configset.ts'
import type { DetailRegionRule } from '../volume/detail-wfc.ts'
import { VolumeGrid } from '../volume/volume-grid.ts'
import { ConfigSet } from './config-set.ts'
import type { VolumePickInfo, VolumePickMode } from './picking.ts'
import {
  VolumeBuilding,
  type AnimateCollapseOptions,
  type VolumeBuildingHandle,
  type VolumeBuildingStats
} from './volume-building.ts'
import type { WFCStatus } from './use-wfc.ts'
import { Volume, type FloorsSpec } from './volume.ts'

/** Built-in architectural building styles (all restrained photoreal palettes, zero toy colours). */
export type BuildingStyle = 'concrete' | 'limestone' | 'brownstone' | 'slate' | 'industrial' | (string & {})

/** Props for the one-line `<Building>` component. */
export interface BuildingProps {
  /** 2D lot polygon vertices `[[x, z], ...]`. */
  readonly lot: readonly (readonly [number, number])[]
  /** Architectural style / material variant (e.g. `'brownstone'`, `'concrete'`, `'limestone'`, `'slate'`, `'industrial'`). */
  readonly style?: BuildingStyle
  /** Uniform floor count, `[minFloors, maxFloors]` stepped massing range, or `(x, z) => floors` callback (default `[3, 5]`). */
  readonly floors?: FloorsSpec
  /** Deterministic seed driving massing setbacks, detail WFC, and per-instance attributes (default `1`). */
  readonly seed?: number
  /** Spot pitch `[sx, sy, sz]` in metres (default `[3.0, 3.2, 3.0]`). */
  readonly cell?: Vec3
  /**
   * Coordinate interpretation for `lot`:
   * - `'auto'` (default): treats polygon spans > 18 units as world metres (divided by `cell`), otherwise as grid points.
   * - `'meters'`: always divides polygon coordinates by `[cell[0], cell[2]]`.
   * - `'grid'`: uses polygon coordinates directly as grid points.
   */
  readonly lotUnits?: 'auto' | 'meters' | 'grid'
  /** Optional `configset.json` URL (uses enclosing `<ConfigSet>` or synthetic grey fallback when omitted). */
  readonly configSetUrl?: string
  /** Optional `KHR_materials_variants` name override (defaults to `style`). */
  readonly variant?: string
  /** World-space origin `[x, y, z]` (default `[0, 0, 0]`). */
  readonly origin?: Vec3
  /** Center XZ footprint around `origin` (default `true`). */
  readonly centerFootprint?: boolean
  /** Enable street-facing ground-floor storefront band (default `true`). */
  readonly streetStorefronts?: boolean
  /** Enable multi-block architectural stamps (default `true`). */
  readonly enableMultiBlocks?: boolean
  /** Dispatch solves via Web Worker when available (default `true`). */
  readonly worker?: boolean
  /** Optional progressive collapse spring reveal in `useFrame` (default `false`). */
  readonly animateCollapse?: boolean | AnimateCollapseOptions
  /** Pointer pick mode (`'auto' | 'add' | 'remove' | 'spot'`). */
  readonly pickMode?: VolumePickMode
  readonly onPointPick?: (point: Vec3, info: VolumePickInfo) => void
  readonly onPointHover?: (point: Vec3 | null, info: VolumePickInfo | null) => void
  readonly onPointerDown?: (info: VolumePickInfo) => void
  readonly onPointerOver?: (info: VolumePickInfo) => void
  readonly onPointerOut?: () => void
  readonly hoverHighlight?: boolean | Vec3
  readonly onStatusChange?: (status: WFCStatus, progress: number, stats: VolumeBuildingStats) => void
  readonly castShadow?: boolean
  readonly receiveShadow?: boolean
  readonly frustumCulled?: boolean
  /** Receives `{ solve, volume, stats, view, placements, colliders }`. */
  readonly ref?: Ref<VolumeBuildingHandle | null>
  /** Optional child components mounted inside the building's `<Volume>` (e.g. `<BuildingColliders />`). */
  readonly children?: ReactNode
}

function pointInPolygon2D(px: number, pz: number, polygon: readonly (readonly [number, number])[]): boolean {
  const n = polygon.length
  if (n < 3) return false
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i][0]
    const zi = polygon[i][1]
    const xj = polygon[j][0]
    const zj = polygon[j][1]
    const intersects = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

/**
 * Generate a deterministic 3D massing scalar `"solid"` field over a padded lot polygon and threshold
 * it into a watertight {@link VolumeGrid} via `VolumeGrid.fromField`.
 */
export function buildMassingVolumeFromLot(
  lot: readonly (readonly [number, number])[],
  options: {
    readonly floors?: FloorsSpec
    readonly seed?: number
    readonly style?: string
    readonly cell?: Vec3
    readonly lotUnits?: 'auto' | 'meters' | 'grid'
  } = {}
): VolumeGrid {
  const cell = options.cell ?? DEFAULT_SPOT_SIZE
  const seed = options.seed ?? 1
  const style = (options.style ?? 'concrete').toLowerCase()
  const floors = options.floors ?? [3, 5]

  if (lot.length < 3) {
    return new VolumeGrid([4, 4, 4])
  }

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (const [x, z] of lot) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }

  const rawSpan = Math.max(maxX - minX, maxZ - minZ)
  const useMeters = options.lotUnits === 'meters' || (options.lotUnits !== 'grid' && rawSpan > 18)
  const scaleX = useMeters ? cell[0] : 1
  const scaleZ = useMeters ? cell[2] : 1

  // Normalize polygon into padded grid space [1 .. spanX + 1] × [1 .. spanZ + 1] so all 4 exterior walls close.
  const pad = 1
  const gridPoly: [number, number][] = lot.map(([x, z]) => [(x - minX) / scaleX + pad, (z - minZ) / scaleZ + pad])

  const spanX = Math.max(2, Math.ceil((maxX - minX) / scaleX))
  const spanZ = Math.max(2, Math.ceil((maxZ - minZ) / scaleZ))
  const minF =
    typeof floors === 'number'
      ? Math.max(1, Math.floor(floors))
      : Array.isArray(floors)
        ? Math.max(1, Math.floor(Math.min(floors[0], floors[1])))
        : 3
  const maxF =
    typeof floors === 'number'
      ? minF
      : Array.isArray(floors)
        ? Math.max(minF, Math.floor(Math.max(floors[0], floors[1])))
        : 6

  const nx = spanX + pad * 2 + 1
  const ny = maxF + 3 // Extra empty top layers so flat roof decks & rooftop multi-blocks close cleanly
  const nz = spanZ + pad * 2 + 1

  const field = new Float32Array(nx * ny * nz)
  const cx = pad + spanX * 0.5
  const cz = pad + spanZ * 0.5
  const halfW = Math.max(1, spanX * 0.5)
  const halfD = Math.max(1, spanZ * 0.5)

  const hSeed = hashSeed(seed, 71, 13)
  const shiftX = (((hSeed & 0xff) / 255) * 2 - 1) * halfW * 0.3
  const shiftZ = ((((hSeed >>> 8) & 0xff) / 255) * 2 - 1) * halfD * 0.3
  const hasCourtyard = spanX >= 7 && spanZ >= 7 && ((hSeed >>> 16) & 3) === 0 && style !== 'industrial'

  for (let z = pad; z < nz - pad; z++) {
    for (let x = pad; x < nx - pad; x++) {
      // Sample center of column inside normalized polygon.
      if (!pointInPolygon2D(x + 0.01, z + 0.01, gridPoly) && !pointInPolygon2D(x, z, gridPoly)) continue

      // Optional central architectural light-well / courtyard for large urban blocks.
      if (hasCourtyard) {
        const dxC = Math.abs(x - cx)
        const dzC = Math.abs(z - cz)
        if (dxC < halfW * 0.32 && dzC < halfD * 0.32) continue
      }

      let colHeight: number
      if (typeof floors === 'function') {
        colHeight = Math.max(1, Math.min(ny - 2, Math.floor(floors(x - pad, z - pad))))
      } else if (minF === maxF) {
        colHeight = minF
      } else if (style === 'brownstone') {
        // Brownstones hold a crisp street cornice line with subtle rear-wing setback.
        const rear = (z - pad) / Math.max(1, spanZ) < 0.28
        colHeight = rear ? Math.max(minF, maxF - 1) : maxF
      } else if (style === 'industrial') {
        // Industrial halls favor wide lower bays with one taller monitor/crane bay.
        const inBay = Math.abs(x - (cx + shiftX)) < halfW * 0.45
        colHeight = inBay ? maxF : minF
      } else {
        // Stepped urban podium + setback tower massing driven by seed.
        const dx = Math.abs(x - (cx + shiftX)) / halfW
        const dz = Math.abs(z - (cz + shiftZ)) / halfD
        const t = Math.max(0, Math.min(1, 1.15 - Math.max(dx, dz)))
        colHeight = minF + Math.round(t * (maxF - minF))
      }

      // Write smooth scalar occupancy density > 0.5 inside the target column height.
      for (let y = 0; y < Math.min(ny - 2, colHeight); y++) {
        field[x + nx * (z + nz * y)] = 1.0
      }
    }
  }

  return VolumeGrid.fromField(field, [nx, ny, nz], 0.5)
}

/**
 * One-line high-level R3F building component:
 * `<Building lot={polygon} style="brownstone" floors={[3, 6]} seed={3} />`
 *
 * Runs the complete massing → `VolumeGrid` → `ConfigurationLayer` → detail WFC → instanced rendering pipeline.
 */
export function Building({
  lot,
  style = 'concrete',
  floors = [3, 5],
  seed = 1,
  cell = DEFAULT_SPOT_SIZE,
  lotUnits = 'auto',
  configSetUrl,
  variant,
  origin = [0, 0, 0],
  centerFootprint = true,
  streetStorefronts = true,
  enableMultiBlocks = true,
  worker = true,
  animateCollapse = false,
  pickMode = 'auto',
  onPointPick,
  onPointHover,
  onPointerDown,
  onPointerOver,
  onPointerOut,
  hoverHighlight,
  onStatusChange,
  castShadow = true,
  receiveShadow = true,
  frustumCulled = true,
  ref,
  children
}: BuildingProps): React.JSX.Element {
  const lotKey = JSON.stringify(lot)
  const floorsKey = typeof floors === 'function' ? '__fn__' : JSON.stringify(floors)
  const cellKey = `${cell[0]},${cell[1]},${cell[2]}`

  const grid = useMemo(
    () => buildMassingVolumeFromLot(lot, { floors, seed, style, cell, lotUnits }),
    [lotKey, floorsKey, seed, style, cellKey, lotUnits]
  )

  const regionRules = useMemo<readonly DetailRegionRule[]>(() => {
    if (!streetStorefronts) return []
    const sx = Math.max(0, grid.dims[0] - 2)
    const sz = Math.max(0, grid.dims[2] - 2)
    return [
      {
        min: [0, 0, 0],
        max: [sx, 0, sz],
        facing: ['pz'],
        requireTags: ['storefront'],
        filterMode: 'matching-only'
      }
    ]
  }, [streetStorefronts, grid.dims[0], grid.dims[2]])

  const volumeNode = createElement(
    Volume,
    { grid, cell, seed, origin, centerFootprint },
    createElement(VolumeBuilding, {
      ref,
      seed,
      origin,
      centerFootprint,
      variant: variant ?? style,
      regionRules,
      enableMultiBlocks,
      worker,
      animateCollapse,
      pickMode,
      onPointPick,
      onPointHover,
      onPointerDown,
      onPointerOver,
      onPointerOut,
      hoverHighlight,
      onStatusChange,
      castShadow,
      receiveShadow,
      frustumCulled
    }),
    children
  )

  if (configSetUrl) {
    return createElement(ConfigSet, { src: configSetUrl, cell }, volumeNode)
  }

  return volumeNode
}
