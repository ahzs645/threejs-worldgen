/**
 * 2D planar graph -> 3D extruded building massing specification and continuous-orientation
 * `SynthesisPlacement[]` decorator (compatible with WFC tilesets, CFG configsets, and synthetic
 * libraries via `AssetLibrary` + `InstancedSynthesisView`).
 *
 * Coordinate convention:
 * - 2D synthesis plane `(x, y)` maps into three.js `+Y`-up world space as `(x, heightY, -y)`,
 *   preserving right-handed CCW top-down orientation.
 * - A facade edge going from `A` to `B` with building interior on the LEFT and exterior on the RIGHT
 *   has 2D outward normal `n2 = (+dy/L, -dx/L)` which maps to 3D outward normal `n3 = (n2x, 0, -n2y)`.
 * - Local WFC/CFG wall tiles face `+Z` (`pz = "-1"`), so Euler `ry = atan2(n3.x, n3.z)` aligns
 *   local `+Z` directly along the continuous outward facade normal at ANY angle (30°, 45°, 60°, curved!).
 *
 * Pure TypeScript (zero three.js imports).
 */
import type { SynthesisPlacement, Vec3 } from '../core/base.ts'
import type { TilesetManifest } from '../core/contract.ts'
import { hashSeed, SeededRng } from '../core/rng.ts'
import { dist2D, pointInOrOnPolygon } from './half-edge.ts'
import {
  EXTERIOR_FACE_LABEL,
  type BuildingExtrusionOptions,
  type DecorationCatalogMapping,
  type EmbeddedPlanarGraph,
  type ExtrudedBuildingSpec,
  type ExtrudedBuildingVolume,
  type ExtrudedFacadeSegment,
  type Vec2
} from './types.ts'

/** Default architectural extrusion and decoration options (matching WFC/CFG 3.0m × 3.2m pitch). */
export const DEFAULT_BUILDING_EXTRUSION_OPTIONS: BuildingExtrusionOptions = {
  floorHeight: 3.2,
  bayWidth: 3.0,
  parapetHeight: 0.72,
  plinthHeight: 0.35,
  defaultMinFloors: 2,
  defaultMaxFloors: 5,
  includeRoofProps: true,
  includeCornerPilasters: true,
  facadeDepthScale: 0.24
}

/**
 * Default semantic asset mapping matching the built-in synthetic grammar library
 * (and automatically adaptable to `/assets/wfc/tileset.json` via {@link buildDecorationCatalogFromTileset}).
 */
export const DEFAULT_SYNTHETIC_DECORATION_CATALOG: DecorationCatalogMapping = {
  groundPlain: ['gram_ground_plain'],
  groundWindow: ['gram_ground_window'],
  groundStorefront: ['gram_ground_storefront'],
  groundEntrance: ['gram_ground_entrance'],
  upperPlain: ['gram_upper_plain'],
  upperWindow: ['gram_upper_window'],
  upperBalcony: ['gram_upper_balcony'],
  cornice: ['gram_cornice'],
  roofEdge: ['gram_roof_parapet'],
  roofProps: ['gram_roof_hvac', 'gram_roof_skylight', 'gram_roof_solar'],
  cornerPilaster: ['gram_corner_pilaster']
}

/**
 * Build a {@link DecorationCatalogMapping} directly from a loaded WFC {@link TilesetManifest}
 * (such as `/assets/wfc/tileset.json` or `createSyntheticBuildingTileset()`), picking coherent
 * brick/stone wall, window, balcony, storefront, entrance, cornice, and roof-prop tile IDs.
 */
export function buildDecorationCatalogFromTileset(
  manifest: TilesetManifest,
  materialFamily: 'brick' | 'stone' | 'siding' = 'brick'
): DecorationCatalogMapping {
  const ids = new Set(manifest.tiles.filter((t) => t.mesh !== null).map((t) => t.id))
  const pickExisting = (preferred: readonly string[], tagFilter: (tags: readonly string[]) => boolean): string[] => {
    const out = preferred.filter((id) => ids.has(id))
    if (out.length > 0) return out
    return manifest.tiles.filter((t) => t.mesh !== null && t.tags && tagFilter(t.tags)).map((t) => t.id)
  }

  const upperPlainPref =
    materialFamily === 'stone'
      ? ['upper_stone_plain', 'upper_brick_plain', 'upper_wall_plain']
      : ['upper_brick_plain', 'upper_stone_plain', 'upper_wall_plain']
  const upperWinPref =
    materialFamily === 'stone'
      ? ['upper_stone_arch', 'upper_brick_window_paired', 'upper_wall_window']
      : materialFamily === 'siding'
        ? ['upper_siding_window', 'upper_siding_ganged', 'upper_brick_window_paired', 'upper_wall_window']
        : ['upper_brick_window_paired', 'upper_brick_window_arch', 'upper_brick_window_a', 'upper_wall_window']
  const upperBalcPref =
    materialFamily === 'stone'
      ? ['upper_stone_palladian', 'upper_brick_balcony_juliet', 'upper_wall_balcony']
      : ['upper_brick_balcony_juliet', 'upper_brick_balcony_terrace', 'upper_brick_bay', 'upper_wall_balcony']

  const groundPlain = pickExisting(
    ['ground_plain', 'ground_wall_plain'],
    (t) => t.includes('ground') && t.includes('plain')
  )
  const groundWindow = pickExisting(
    ['ground_window_paired', 'ground_window_arch', 'ground_wall_window'],
    (t) => t.includes('ground') && t.includes('window')
  )
  const groundStorefront = pickExisting(
    ['ground_storefront_shop', 'ground_storefront_cafe', 'ground_window_paired'],
    (t) => t.includes('storefront')
  )
  const groundEntrance = pickExisting(
    ['ground_entrance_civic', 'ground_entrance_stoop', 'ground_wall_door'],
    (t) => t.includes('entrance') || t.includes('door')
  )
  const upperPlain = pickExisting(upperPlainPref, (t) => t.includes('upper') && t.includes('plain'))
  const upperWindow = pickExisting(upperWinPref, (t) => t.includes('upper') && t.includes('window'))
  const upperBalcony = pickExisting(upperBalcPref, (t) => t.includes('balcony') || t.includes('bay'))
  const cornice = pickExisting(['trans_cornice_wall'], (t) => t.includes('cornice'))
  const roofEdge = pickExisting(['roof_flat_edge', 'roof_edge'], (t) => t.includes('roof') && t.includes('flat_roof'))
  const roofProps = pickExisting(
    ['roof_flat_center_hvac', 'roof_flat_center_skylight', 'roof_flat_center_solar', 'roof_center'],
    (t) => t.includes('mechanical') || t.includes('skylight') || t.includes('solar')
  )

  return {
    groundPlain: groundPlain.length > 0 ? groundPlain : DEFAULT_SYNTHETIC_DECORATION_CATALOG.groundPlain,
    groundWindow: groundWindow.length > 0 ? groundWindow : groundPlain,
    groundStorefront: groundStorefront.length > 0 ? groundStorefront : groundWindow,
    groundEntrance: groundEntrance.length > 0 ? groundEntrance : groundPlain,
    upperPlain: upperPlain.length > 0 ? upperPlain : DEFAULT_SYNTHETIC_DECORATION_CATALOG.upperPlain,
    upperWindow: upperWindow.length > 0 ? upperWindow : upperPlain,
    upperBalcony: upperBalcony.length > 0 ? upperBalcony : upperWindow,
    cornice,
    roofEdge,
    roofProps,
    cornerPilaster: ['gram_corner_pilaster']
  }
}

/** Map a 2D synthesis point `(x, y)` and elevation `elevY` to three.js world `(x, elevY, -y)`. */
export function toWorld3D(p: Vec2, elevY: number): Vec3 {
  return [p[0], elevY, -p[1]]
}

/**
 * Extract the sampled polyline points for a directed half-edge `heId` (respecting curved edges
 * when present, reversing the stored canonical curve if `heId > he.twin`).
 */
function getDirectedEdgePolyline(embedded: EmbeddedPlanarGraph, heId: number): readonly Vec2[] {
  const he = embedded.graph.halfEdges[heId]
  const canonicalId = Math.min(he.id, he.twin)
  const curve = embedded.edgeCurves.get(canonicalId)
  if (!curve) {
    const start = embedded.graph.vertices[he.origin].position
    const end = embedded.graph.vertices[embedded.graph.halfEdges[he.twin].origin].position
    return [start, end]
  }
  return he.id === canonicalId ? curve.points : [...curve.points].reverse()
}

/** Sample a closed face cycle into a 2D polygon contour with curved edges expanded. */
function buildCycleContour(embedded: EmbeddedPlanarGraph, cycle: readonly number[]): Vec2[] {
  const contour: Vec2[] = []
  for (const hid of cycle) {
    const pts = getDirectedEdgePolyline(embedded, hid)
    // Append all points except the final endpoint (shared with the next edge's start).
    for (let i = 0; i < pts.length - 1; i++) {
      contour.push(pts[i])
    }
  }
  return contour
}

/**
 * Extrude a solved 2D {@link EmbeddedPlanarGraph} into 3D architectural building volumes,
 * exposed exterior facade segments (including curved subsegments and height setbacks), and corners.
 */
export function extrudePlanarBuilding(
  embedded: EmbeddedPlanarGraph,
  seed: number,
  options: BuildingExtrusionOptions = DEFAULT_BUILDING_EXTRUSION_OPTIONS
): ExtrudedBuildingSpec {
  const { graph } = embedded
  const rng = new SeededRng(hashSeed(seed, 0x45585452))
  const faceStyles = graph.faceStyles ?? {}

  // 1. Assign deterministic storey counts per bounded face (consistent per label, with slight variation).
  const faceFloors = new Map<number, number>()
  const labelBaseFloors = new Map<string, number>()

  for (const face of graph.faces) {
    if (face.isExterior) {
      faceFloors.set(face.id, 0)
      continue
    }
    const style = faceStyles[face.label]
    if (style?.isOpen || face.label === 'courtyard' || face.label === 'plaza') {
      faceFloors.set(face.id, 0)
      continue
    }
    const minF = style ? style.minFloors : options.defaultMinFloors
    const maxF = style ? style.maxFloors : options.defaultMaxFloors
    let base = labelBaseFloors.get(face.label)
    if (base === undefined) {
      base = minF + rng.nextInt(Math.max(1, maxF - minF + 1))
      labelBaseFloors.set(face.label, base)
    }
    // Slight deterministic per-face step variation within `[minF, maxF]` for varied skyline silhouettes.
    const jitter = maxF > minF ? rng.nextInt(3) - 1 : 0
    const floors = Math.max(minF, Math.min(maxF, base + jitter))
    faceFloors.set(face.id, floors)
  }

  // 2. Build extruded volume contours (including inner courtyard hole contours).
  const volumes: ExtrudedBuildingVolume[] = []
  for (const face of graph.faces) {
    if (face.isExterior || face.cycles.length === 0) continue
    const floors = faceFloors.get(face.id) ?? 0
    const style = faceStyles[face.label]
    const outerContour = buildCycleContour(embedded, face.cycles[0])
    const holeContours = face.cycles.slice(1).map((c) => buildCycleContour(embedded, c))
    volumes.push({
      faceId: face.id,
      label: face.label,
      isOpen: floors <= 0,
      floors,
      height: floors * options.floorHeight,
      outerContour,
      holeContours,
      roofStyle: style?.roofStyle ?? 'flat'
    })
  }

  // 3. Collect all exposed exterior facade segments (edges where `leftFloors > rightFloors`).
  const facadeSegments: ExtrudedFacadeSegment[] = []
  const cornerMaxHeight = new Map<number, { pos: Vec2; height: number; normalSum: [number, number] }>()

  for (const he of graph.halfEdges) {
    const tw = graph.halfEdges[he.twin]
    const leftFloors = faceFloors.get(he.face) ?? 0
    const rightFloors = faceFloors.get(tw.face) ?? 0
    if (leftFloors <= rightFloors) continue

    const pts = getDirectedEdgePolyline(embedded, he.id)
    const isCurved = pts.length > 2

    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s]
      const b = pts[s + 1]
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const len = Math.hypot(dx, dy)
      if (len < 1e-4) continue
      // Building interior is on the LEFT of `a -> b`, so outward normal points RIGHT: `(+dy/len, -dx/len)`.
      const nx = dy / len
      const ny = -dx / len
      facadeSegments.push({
        halfEdgeId: he.id,
        start: a,
        end: b,
        length: len,
        outwardNormal: [nx, ny],
        angleRad: Math.atan2(dy, dx),
        startFloor: rightFloors,
        endFloor: leftFloors,
        faceLabel: he.leftFace,
        outsideLabel: he.rightFace,
        isCurvedSubsegment: isCurved
      })

      // Track exterior corners at graph vertices for architectural corner pilasters.
      const hMetres = leftFloors * options.floorHeight
      if (s === 0) {
        const prev = cornerMaxHeight.get(he.origin)
        if (!prev) {
          cornerMaxHeight.set(he.origin, { pos: a, height: hMetres, normalSum: [nx, ny] })
        } else {
          if (hMetres > prev.height) prev.height = hMetres
          prev.normalSum[0] += nx
          prev.normalSum[1] += ny
        }
      }
      if (s === pts.length - 2) {
        const endV = tw.origin
        const prev = cornerMaxHeight.get(endV)
        if (!prev) {
          cornerMaxHeight.set(endV, { pos: b, height: hMetres, normalSum: [nx, ny] })
        } else {
          if (hMetres > prev.height) prev.height = hMetres
          prev.normalSum[0] += nx
          prev.normalSum[1] += ny
        }
      }
    }
  }

  const corners = [...cornerMaxHeight.values()].map((c) => {
    const n3x = c.normalSum[0]
    const n3z = -c.normalSum[1]
    return {
      position: c.pos,
      height: c.height,
      angleRad: Math.atan2(n3x, n3z)
    }
  })

  return {
    volumes,
    facadeSegments,
    corners,
    floorHeight: options.floorHeight,
    parapetHeight: options.parapetHeight,
    plinthHeight: options.plinthHeight
  }
}

/**
 * Convert an extruded 2D graph-grammar building into continuous-position, arbitrary-orientation
 * {@link SynthesisPlacement}s ready for `InstancedSynthesisView` + `AssetLibrary`.
 *
 * Reuses WFC / CFG / synthetic tile and module geometry along every straight or curved facade
 * bay, corner pilaster, cornice line, and rooftop deck without snapping anything to a grid.
 */
export function graphResultToPlacements(
  building: ExtrudedBuildingSpec,
  seed: number,
  options: BuildingExtrusionOptions = DEFAULT_BUILDING_EXTRUSION_OPTIONS,
  catalog: DecorationCatalogMapping = DEFAULT_SYNTHETIC_DECORATION_CATALOG
): SynthesisPlacement[] {
  const placements: SynthesisPlacement[] = []
  const rng = new SeededRng(hashSeed(seed, 0x4445434f))
  const pick = (list: readonly string[]): string | null => (list.length === 0 ? null : list[rng.nextInt(list.length)])

  const cellWidth = 3.0
  const cellHeight = 3.2
  const scaleY = options.floorHeight / cellHeight
  const depthScale = Math.max(0.08, Math.min(0.6, options.facadeDepthScale))
  // Real WFC wall tiles have exterior plane near `z = +1.32` with recessed window glass around `z = +1.05`.
  // Inset so the watertight masonry core sits cleanly behind every recessed window glass & doorway
  // (`z ≈ +0.88` in local tile space) while the tile interior backing still embeds solidly in the core.
  const facadeInset = 0.88 * depthScale

  // Pick a coherent primary upper-floor window style per building (classical elevation coherence).
  const primaryWindow = pick(catalog.upperWindow)
  const pianoNobileWindow =
    catalog.upperWindow.length > 1 ? catalog.upperWindow[(seed >>> 0) % catalog.upperWindow.length] : primaryWindow
  const primaryBalcony = pick(catalog.upperBalcony)
  const primaryGroundPlain = pick(catalog.groundPlain)
  const primaryUpperPlain = pick(catalog.upperPlain)
  const primaryStorefront = pick(catalog.groundStorefront)
  const primaryEntrance = pick(catalog.groundEntrance)
  const primaryGroundWindow = pick(catalog.groundWindow)

  // Choose one primary street-facing ground-floor segment for a civic entrance.
  let entranceSegIdx = -1
  let longestGroundLen = 0
  for (let i = 0; i < building.facadeSegments.length; i++) {
    const seg = building.facadeSegments[i]
    if (
      seg.startFloor === 0 &&
      seg.outsideLabel === EXTERIOR_FACE_LABEL &&
      !seg.isCurvedSubsegment &&
      seg.length > longestGroundLen
    ) {
      longestGroundLen = seg.length
      entranceSegIdx = i
    }
  }

  for (let segIdx = 0; segIdx < building.facadeSegments.length; segIdx++) {
    const seg = building.facadeSegments[segIdx]
    const bayCount = Math.max(1, Math.round(seg.length / options.bayWidth))
    const actualBayWidth = seg.length / bayCount
    // Keep subtle margin at extreme angles so adjacent curved/diagonal bays never overlap awkwardly.
    const scaleX = (actualBayWidth / cellWidth) * (seg.isCurvedSubsegment ? 0.96 : 0.985)

    // Outward 3D normal `(nx, 0, -ny)`. Local tile `+Z` faces outward when `ry = atan2(n3x, n3z)`.
    const n3x = seg.outwardNormal[0]
    const n3z = -seg.outwardNormal[1]
    const ry = Math.atan2(n3x, n3z)

    const isStreetSide = seg.outsideLabel === EXTERIOR_FACE_LABEL
    const hasBalconyColumn = !seg.isCurvedSubsegment && bayCount >= 3 && isStreetSide && rng.next() < 0.45
    const balconyBay = Math.floor(bayCount / 2)

    for (let floor = seg.startFloor; floor < seg.endFloor; floor++) {
      const yPos = floor * options.floorHeight
      for (let bay = 0; bay < bayCount; bay++) {
        const t = (bay + 0.5) / bayCount
        const px2 = seg.start[0] + (seg.end[0] - seg.start[0]) * t
        const py2 = seg.start[1] + (seg.end[1] - seg.start[1]) * t
        // Inset center inward along `-outwardNormal` by `facadeInset`.
        const wx = px2 - n3x * facadeInset
        const wz = -py2 - n3z * facadeInset

        let assetId: string | null = null
        if (floor === 0) {
          if (segIdx === entranceSegIdx && bay === Math.floor(bayCount / 2) && primaryEntrance) {
            assetId = primaryEntrance
          } else if (
            isStreetSide &&
            !seg.isCurvedSubsegment &&
            bayCount >= 2 &&
            primaryStorefront &&
            rng.next() < 0.55
          ) {
            assetId = primaryStorefront
          } else if (bayCount >= 2 && (bay === 0 || bay === bayCount - 1) && primaryGroundPlain) {
            assetId = primaryGroundPlain
          } else {
            assetId = primaryGroundWindow ?? primaryGroundPlain
          }
        } else {
          // Upper floors: coherent vertical bay alignment (balcony/bay stack, piano nobile, shaft).
          const isEdgePier =
            !seg.isCurvedSubsegment && bayCount >= 4 && (bay === 0 || bay === bayCount - 1) && rng.next() < 0.35
          if (hasBalconyColumn && bay === balconyBay && floor >= 1 && floor < seg.endFloor - 1 && primaryBalcony) {
            assetId = primaryBalcony
          } else if (isEdgePier && primaryUpperPlain) {
            assetId = primaryUpperPlain
          } else {
            assetId = floor === 1 ? (pianoNobileWindow ?? primaryWindow) : primaryWindow
          }
        }

        if (!assetId) continue
        placements.push({
          assetId,
          position: [wx, yPos, wz],
          rotation: [0, ry, 0],
          scale: [scaleX, scaleY, depthScale],
          tags: [floor === 0 ? 'ground' : 'upper', 'facade', seg.faceLabel],
          meta: {
            halfEdgeId: seg.halfEdgeId,
            floor,
            bay,
            faceLabel: seg.faceLabel
          }
        })
      }
    }

    // Optional cornice / parapet trim along the top edge of each exterior facade run.
    const topTrimId = pick(catalog.cornice) ?? pick(catalog.roofEdge)
    if (topTrimId && seg.endFloor >= 2) {
      const topY = seg.endFloor * options.floorHeight
      for (let bay = 0; bay < bayCount; bay++) {
        const t = (bay + 0.5) / bayCount
        const px2 = seg.start[0] + (seg.end[0] - seg.start[0]) * t
        const py2 = seg.start[1] + (seg.end[1] - seg.start[1]) * t
        const wx = px2 - n3x * facadeInset
        const wz = -py2 - n3z * facadeInset
        placements.push({
          assetId: topTrimId,
          position: [wx, topY, wz],
          rotation: [0, ry, 0],
          scale: [scaleX, 0.32, depthScale],
          tags: ['roof', 'cornice', seg.faceLabel],
          meta: { halfEdgeId: seg.halfEdgeId, floor: seg.endFloor, bay }
        })
      }
    }
  }

  // Corner pilasters at exterior vertices bridge arbitrary continuous angles (45°, 60°, 90°, 120°).
  const pilasterId = pick(catalog.cornerPilaster)
  if (options.includeCornerPilasters && pilasterId) {
    for (let i = 0; i < building.corners.length; i++) {
      const c = building.corners[i]
      if (c.height <= 0.5) continue
      placements.push({
        assetId: pilasterId,
        position: toWorld3D(c.position, 0),
        rotation: [0, c.angleRad, 0],
        scale: [1.08, (c.height + options.parapetHeight * 0.92) / cellHeight, 1.08],
        tags: ['corner', 'pilaster'],
        meta: { cornerIndex: i }
      })
    }
  }

  // Rooftop props (HVAC, skylights, solar arrays) placed strictly inside each flat roof polygon.
  if (options.includeRoofProps && catalog.roofProps.length > 0) {
    for (const vol of building.volumes) {
      if (vol.isOpen || vol.floors <= 0 || vol.roofStyle !== 'flat') continue
      const pts = vol.outerContour
      if (pts.length < 3) continue
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const p of pts) {
        if (p[0] < minX) minX = p[0]
        if (p[1] < minY) minY = p[1]
        if (p[0] > maxX) maxX = p[0]
        if (p[1] > maxY) maxY = p[1]
      }
      const step = 4.2
      const margin = 1.9
      const placedCenters: Vec2[] = []
      let propCount = 0
      const maxProps = 6

      for (let gx = minX + margin; gx <= maxX - margin && propCount < maxProps; gx += step) {
        for (let gy = minY + margin; gy <= maxY - margin && propCount < maxProps; gy += step) {
          const cand: Vec2 = [gx + (rng.next() - 0.5) * 0.8, gy + (rng.next() - 0.5) * 0.8]
          if (!pointInOrOnPolygon(cand, pts)) continue
          // Ensure candidate is not inside any courtyard hole.
          if (vol.holeContours.some((h) => pointInOrOnPolygon(cand, h))) continue
          // Ensure safe distance from all polygon boundary edges so props never clip parapets.
          let nearEdge = false
          for (let i = 0; i < pts.length; i++) {
            const a = pts[i]
            const b = pts[(i + 1) % pts.length]
            const dx = b[0] - a[0]
            const dy = b[1] - a[1]
            const len2 = dx * dx + dy * dy
            const t = len2 > 1e-8 ? Math.max(0, Math.min(1, ((cand[0] - a[0]) * dx + (cand[1] - a[1]) * dy) / len2)) : 0
            if (Math.hypot(cand[0] - (a[0] + t * dx), cand[1] - (a[1] + t * dy)) < margin) {
              nearEdge = true
              break
            }
          }
          if (nearEdge) continue
          if (placedCenters.some((p) => dist2D(p, cand) < 3.4)) continue
          if (rng.next() > 0.55) continue

          const propId = pick(catalog.roofProps)
          if (!propId) continue
          placedCenters.push(cand)
          propCount++
          // Orient roof prop parallel to the longest edge of this volume!
          let bestAngle = 0
          let bestLen = 0
          for (let i = 0; i < pts.length; i++) {
            const a = pts[i]
            const b = pts[(i + 1) % pts.length]
            const l = dist2D(a, b)
            if (l > bestLen) {
              bestLen = l
              bestAngle = Math.atan2(-(b[1] - a[1]), b[0] - a[0])
            }
          }
          placements.push({
            assetId: propId,
            position: toWorld3D(cand, vol.height + 0.04),
            rotation: [0, bestAngle, 0],
            scale: [0.85, 0.85, 0.85],
            tags: ['roof', 'prop', vol.label],
            meta: { faceId: vol.faceId, propIndex: propCount }
          })
        }
      }
    }
  }

  return placements
}
