/**
 * Built-in architectural 2D planar example graphs for Merrell's automatic graph grammar builder.
 *
 * Includes orthogonal courtyard blocks, 45°/135° chamfered European manors, 60°/120° hexagonal
 * civic pavilions (impossible on square WFC grids), stepped multi-tier towers, and multi-room
 * floor plans. Each example is constructed through {@link createExampleFromPolygons} so all
 * half-edges, turning angles, and T-junctions are exact by construction.
 *
 * Pure TypeScript (zero three.js imports).
 */
import { createExampleFromPolygons } from './half-edge.ts'
import type { ArchitecturalExamplePreset, FaceStyleSpec, PlanarGraph, PlanarPolygonInput } from './types.ts'

/** All built-in architectural example preset names. */
export const ARCHITECTURAL_EXAMPLE_PRESETS: readonly ArchitecturalExamplePreset[] = [
  'courtyard-house',
  'chamfered-manor',
  'hex-pavilion',
  'stepped-tower',
  'floor-plan'
] as const

/**
 * Create an enclosed quadrangular courtyard-house block (`main` taller back L-wing with a stepped
 * outer corner, `wing` lower front L-wing, and a central open `courtyard` enclosed on all 4 sides).
 * Carrying both `90°` convex and `270°` reflex exterior corners lets Merrell's grammar builder
 * automatically discover perimeter bump-outs, stepped wings, and courtyard variations while every
 * derived layout preserves a genuine inner courtyard.
 */
function buildCourtyardHouseExample(): PlanarGraph {
  const polygons: PlanarPolygonInput[] = [
    // Taller north-west L-block with a stepped NW corner (introduces both +90° and -90° exterior turns).
    {
      label: 'main',
      vertices: [
        [0, 0],
        [6, 0],
        [6, 14],
        [20, 14],
        [20, 20],
        [3, 20],
        [3, 17],
        [0, 17]
      ]
    },
    // Lower south-east L-wing enclosing the remaining two sides of the inner courtyard.
    {
      label: 'wing',
      vertices: [
        [6, 0],
        [20, 0],
        [20, 14],
        [14, 14],
        [14, 6],
        [6, 6]
      ]
    },
    // Inner open courtyard completely enclosed on all 4 sides by `main` and `wing`.
    {
      label: 'courtyard',
      vertices: [
        [6, 6],
        [14, 6],
        [14, 14],
        [6, 14]
      ]
    }
  ]

  const faceStyles: Record<string, FaceStyleSpec> = {
    main: { minFloors: 3, maxFloors: 5, roofStyle: 'flat' },
    wing: { minFloors: 2, maxFloors: 3, roofStyle: 'flat' },
    courtyard: { minFloors: 0, maxFloors: 0, isOpen: true }
  }

  return createExampleFromPolygons(polygons, faceStyles)
}

/**
 * Create a 45°/135° chamfered European manor footprint (`main` chamfered block + `pavilion`
 * octagonal bay + `terrace`). Introduces `+45°`, `-45°`, `+90°`, and `-90°` turns so Merrell's
 * boundary-string matcher automatically discovers diagonal bays and chamfered corners!
 */
function buildChamferedManorExample(): PlanarGraph {
  const s = 3.5 // 45° diagonal chamfer / bay leg
  const polygons: PlanarPolygonInput[] = [
    // Chamfered manor body with 90° corners, 45° chamfered corners, AND an outward 45° bay window
    // along the south facade so Merrell's grammar automatically discovers chamfered-corner and
    // octagonal-bay production rules!
    {
      label: 'main',
      vertices: [
        [0, 0],
        [4, 0],
        [4 + s, -s],
        [9 + s, -s],
        [9 + 2 * s, 0],
        [19, 0],
        [19 + s, s],
        [19 + s, 10],
        [14, 10],
        [14, 14],
        [s, 14],
        [0, 14 - s]
      ]
    },
    // Lower corner terrace wing sharing the north-east setback.
    {
      label: 'terrace',
      vertices: [
        [14, 10],
        [19 + s, 10],
        [19 + s, 14],
        [14, 14]
      ]
    }
  ]

  const faceStyles: Record<string, FaceStyleSpec> = {
    main: { minFloors: 3, maxFloors: 5, roofStyle: 'mansard' },
    terrace: { minFloors: 1, maxFloors: 2, roofStyle: 'flat' }
  }

  return createExampleFromPolygons(polygons, faceStyles)
}

/**
 * Create a 60°/120° hexagonal civic pavilion (`hall` + `annex`).
 * Completely grid-free: 60°/120° turning angles cannot exist on any orthogonal WFC grid.
 */
function buildHexPavilionExample(): PlanarGraph {
  const R = 6
  const h = (Math.sqrt(3) * R) / 2 // ≈ 5.19615
  // Two joined hexagons forming a twin-lobed 60°/120° hull with reflex 240° waist corners!
  // Wait: put a single concave twin-hex `hall` plus an attached hex `annex` so the `hall/exterior`
  // boundary has BOTH +60° convex corners AND -60° reflex corners -> automatic hex wing bump-out rules!
  const polygons: PlanarPolygonInput[] = [
    {
      label: 'hall',
      vertices: [
        [0, 0],
        [R, 0],
        [1.5 * R, h],
        [2.5 * R, h],
        [3 * R, 2 * h],
        [2.5 * R, 3 * h],
        [1.5 * R, 3 * h],
        [R, 2 * h],
        [0, 2 * h],
        [-0.5 * R, h]
      ]
    },
    {
      label: 'annex',
      vertices: [
        [R, 0],
        [2 * R, 0],
        [2.5 * R, h],
        [1.5 * R, h]
      ]
    }
  ]

  const faceStyles: Record<string, FaceStyleSpec> = {
    hall: { minFloors: 3, maxFloors: 4, roofStyle: 'flat' },
    annex: { minFloors: 1, maxFloors: 2, roofStyle: 'flat' }
  }

  return createExampleFromPolygons(polygons, faceStyles)
}

/**
 * Create a stepped setback tower footprint (`core` tall tower + `wing` midrise + `podium` low base)
 * producing dramatic multi-tier architectural massing when extruded.
 */
function buildSteppedTowerExample(): PlanarGraph {
  const polygons: PlanarPolygonInput[] = [
    // Tall central core (U-notched so it carries both convex and reflex corners).
    {
      label: 'core',
      vertices: [
        [0, 0],
        [10, 0],
        [10, 10],
        [6, 10],
        [6, 6],
        [4, 6],
        [4, 10],
        [0, 10]
      ]
    },
    // Midrise west wing.
    {
      label: 'wing',
      vertices: [
        [-6, 0],
        [0, 0],
        [0, 10],
        [-6, 10]
      ]
    },
    // Low entrance podium filling the north notch and extending east.
    {
      label: 'podium',
      vertices: [
        [4, 6],
        [6, 6],
        [6, 10],
        [4, 10]
      ]
    }
  ]

  const faceStyles: Record<string, FaceStyleSpec> = {
    core: { minFloors: 5, maxFloors: 7, roofStyle: 'flat' },
    wing: { minFloors: 3, maxFloors: 4, roofStyle: 'flat' },
    podium: { minFloors: 1, maxFloors: 2, roofStyle: 'flat' }
  }

  return createExampleFromPolygons(polygons, faceStyles)
}

/**
 * Create a multi-room architectural floor plan (`living`, `suite`, `corridor`, `courtyard`)
 * with shared interior partition walls and an exterior perimeter.
 */
function buildFloorPlanExample(): PlanarGraph {
  const polygons: PlanarPolygonInput[] = [
    // L-shaped living hall with an alcove/bay so exterior wall bump-out and stepped-corner rules emerge.
    {
      label: 'living',
      vertices: [
        [0, 0],
        [6, 0],
        [6, -3],
        [12, -3],
        [12, 6],
        [0, 6]
      ]
    },
    {
      label: 'corridor',
      vertices: [
        [0, 6],
        [12, 6],
        [12, 10],
        [0, 10]
      ]
    },
    {
      label: 'suite',
      vertices: [
        [0, 10],
        [6, 10],
        [6, 16],
        [0, 16]
      ]
    },
    {
      label: 'courtyard',
      vertices: [
        [6, 10],
        [12, 10],
        [12, 16],
        [6, 16]
      ]
    }
  ]

  const faceStyles: Record<string, FaceStyleSpec> = {
    living: { minFloors: 2, maxFloors: 4, roofStyle: 'flat' },
    corridor: { minFloors: 2, maxFloors: 3, roofStyle: 'flat' },
    suite: { minFloors: 3, maxFloors: 4, roofStyle: 'flat' },
    courtyard: { minFloors: 0, maxFloors: 0, isOpen: true }
  }

  return createExampleFromPolygons(polygons, faceStyles)
}

/**
 * Return one of the built-in 2D planar architectural example graphs ready for {@link buildGraphGrammar}.
 */
export function createArchitecturalExample(preset: ArchitecturalExamplePreset): PlanarGraph {
  switch (preset) {
    case 'courtyard-house':
      return buildCourtyardHouseExample()
    case 'chamfered-manor':
      return buildChamferedManorExample()
    case 'hex-pavilion':
      return buildHexPavilionExample()
    case 'stepped-tower':
      return buildSteppedTowerExample()
    case 'floor-plan':
      return buildFloorPlanExample()
  }
}
