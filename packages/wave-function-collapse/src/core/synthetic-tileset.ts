/**
 * Pure-data synthetic building tileset adhering verbatim to the binding tileset contract.
 *
 * Exercises every contract feature: `"-1"` empty sockets, symmetric `"*s"` sockets,
 * asymmetric `"N"` ↔ `"Nf"` mirror sockets, rotation-invariant `"v<name>_i"` vertical sockets,
 * rotation-oriented `"v<name>_<r>"` vertical sockets, `levels` bounds, and reserved tags
 * (`"air"`, `"ground"`, `"roof"`).
 *
 * Zero three.js imports; used by unit tests, benchmarks and the interactive demo page.
 */
import { EMPTY_SOCKET, type Rotation, type TileDefinition, type TilesetManifest } from './contract.ts'

const ALL_ROTS: readonly Rotation[] = [0, 1, 2, 3]
const FIXED_ROT: readonly Rotation[] = [0]

/**
 * Create a self-contained synthetic architectural building tileset manifest
 * (`cellSize = [3.0, 3.2, 3.0]`, 17 base tiles → 58 expanded prototypes).
 *
 * Orientation convention at `rotation = 0`:
 * - Straight walls face exterior `+Z` (`pz = "-1"`), interior `-Z` (`nz = "int_s"`),
 *   left `-X` (`nx = "*f"`), right `+X` (`px = "*"`).
 * - Outer corners face exterior `+X` and `+Z` (`px = "-1"`, `pz = "-1"`),
 *   connecting to walls on `-X` (`nx = "*f"`) and `-Z` (`nz = "*"`).
 * - Inner corners have interior on `-X` and `-Z` (`nx = "int_s"`, `nz = "int_s"`),
 *   connecting to walls on `+X` (`px = "*"`) and `+Z` (`pz = "*f"`).
 */
export function createSyntheticBuildingTileset(): TilesetManifest {
  const tiles: TileDefinition[] = [
    // Reserved empty air tile
    {
      id: 'air',
      mesh: null,
      weight: 1.8,
      rotations: FIXED_ROT,
      sockets: {
        px: EMPTY_SOCKET,
        nx: EMPTY_SOCKET,
        pz: EMPTY_SOCKET,
        nz: EMPTY_SOCKET,
        py: EMPTY_SOCKET,
        ny: EMPTY_SOCKET
      },
      tags: ['air']
    },

    // Solid interior fill (never visible on exterior)
    {
      id: 'interior_fill',
      mesh: 'synthetic://interior_fill',
      weight: 2.8,
      rotations: FIXED_ROT,
      sockets: {
        px: 'int_s',
        nx: 'int_s',
        pz: 'int_s',
        nz: 'int_s',
        py: 'vint_i',
        ny: 'vint_i'
      },
      tags: ['interior']
    },

    // ---- Ground-floor facades (y = 0 only via reserved "ground" tag + levels) ----
    {
      id: 'ground_wall_plain',
      mesh: 'synthetic://ground_wall_plain',
      weight: 2.2,
      rotations: ALL_ROTS,
      sockets: {
        px: 'gwall',
        nx: 'gwallf',
        pz: EMPTY_SOCKET,
        nz: 'int_s',
        py: 'vwall_0',
        ny: 'vwall_0'
      },
      tags: ['wall', 'ground'],
      levels: { min: 0, max: 0 }
    },
    {
      id: 'ground_wall_door',
      mesh: 'synthetic://ground_wall_door',
      weight: 0.85,
      rotations: ALL_ROTS,
      sockets: {
        px: 'gwall',
        nx: 'gwallf',
        pz: EMPTY_SOCKET,
        nz: 'int_s',
        py: 'vwall_0',
        ny: 'vwall_0'
      },
      tags: ['wall', 'ground', 'entrance'],
      levels: { min: 0, max: 0 }
    },
    {
      id: 'ground_wall_storefront',
      mesh: 'synthetic://ground_wall_storefront',
      weight: 1.8,
      rotations: ALL_ROTS,
      sockets: {
        px: 'gwall',
        nx: 'gwallf',
        pz: EMPTY_SOCKET,
        nz: 'int_s',
        py: 'vwall_0',
        ny: 'vwall_0'
      },
      tags: ['wall', 'ground', 'storefront'],
      levels: { min: 0, max: 0 }
    },
    {
      id: 'ground_corner_outer',
      mesh: 'synthetic://ground_corner_outer',
      weight: 0.6,
      rotations: ALL_ROTS,
      sockets: {
        px: EMPTY_SOCKET,
        nx: 'gwallf',
        pz: EMPTY_SOCKET,
        nz: 'gwall',
        py: 'vouter_0',
        ny: 'vouter_0'
      },
      tags: ['corner', 'ground'],
      levels: { min: 0, max: 0 }
    },
    {
      id: 'ground_corner_inner',
      mesh: 'synthetic://ground_corner_inner',
      weight: 0.7,
      rotations: ALL_ROTS,
      sockets: {
        px: 'gwall',
        nx: 'int_s',
        pz: 'gwallf',
        nz: 'int_s',
        py: 'vinner_0',
        ny: 'vinner_0'
      },
      tags: ['corner', 'ground'],
      levels: { min: 0, max: 0 }
    },

    // ---- Upper-floor facades (y >= 1) ----
    {
      id: 'upper_wall_window',
      mesh: 'synthetic://upper_wall_window',
      weight: 3.2,
      rotations: ALL_ROTS,
      sockets: {
        px: 'uwall',
        nx: 'uwallf',
        pz: EMPTY_SOCKET,
        nz: 'int_s',
        py: 'vwall_0',
        ny: 'vwall_0'
      },
      tags: ['wall', 'upper'],
      levels: { min: 1 }
    },
    {
      id: 'upper_wall_balcony',
      mesh: 'synthetic://upper_wall_balcony',
      weight: 0.85,
      rotations: ALL_ROTS,
      sockets: {
        px: 'uwall',
        nx: 'uwallf',
        pz: EMPTY_SOCKET,
        nz: 'int_s',
        py: 'vwall_0',
        ny: 'vwall_0'
      },
      tags: ['wall', 'upper', 'balcony'],
      levels: { min: 1 }
    },
    {
      id: 'upper_wall_bay',
      mesh: 'synthetic://upper_wall_bay',
      weight: 0.75,
      rotations: ALL_ROTS,
      sockets: {
        px: 'uwall',
        nx: 'uwallf',
        pz: EMPTY_SOCKET,
        nz: 'int_s',
        py: 'vwall_0',
        ny: 'vwall_0'
      },
      tags: ['wall', 'upper', 'bay'],
      levels: { min: 1 }
    },
    {
      id: 'upper_wall_plain',
      mesh: 'synthetic://upper_wall_plain',
      weight: 1.2,
      rotations: ALL_ROTS,
      sockets: {
        px: 'uwall',
        nx: 'uwallf',
        pz: EMPTY_SOCKET,
        nz: 'int_s',
        py: 'vwall_0',
        ny: 'vwall_0'
      },
      tags: ['wall', 'upper'],
      levels: { min: 1 }
    },
    {
      id: 'upper_corner_outer',
      mesh: 'synthetic://upper_corner_outer',
      weight: 0.6,
      rotations: ALL_ROTS,
      sockets: {
        px: EMPTY_SOCKET,
        nx: 'uwallf',
        pz: EMPTY_SOCKET,
        nz: 'uwall',
        py: 'vouter_0',
        ny: 'vouter_0'
      },
      tags: ['corner', 'upper'],
      levels: { min: 1 }
    },
    {
      id: 'upper_corner_inner',
      mesh: 'synthetic://upper_corner_inner',
      weight: 0.7,
      rotations: ALL_ROTS,
      sockets: {
        px: 'uwall',
        nx: 'int_s',
        pz: 'uwallf',
        nz: 'int_s',
        py: 'vinner_0',
        ny: 'vinner_0'
      },
      tags: ['corner', 'upper'],
      levels: { min: 1 }
    },

    // ---- Roof pieces (closed top: py = "-1") ----
    {
      id: 'roof_flat_interior',
      mesh: 'synthetic://roof_flat_interior',
      weight: 2.6,
      rotations: FIXED_ROT,
      sockets: {
        px: 'roof_s',
        nx: 'roof_s',
        pz: 'roof_s',
        nz: 'roof_s',
        py: EMPTY_SOCKET,
        ny: 'vint_i'
      },
      tags: ['roof'],
      levels: { min: 1 }
    },
    {
      id: 'roof_parapet_edge',
      mesh: 'synthetic://roof_parapet_edge',
      weight: 1.8,
      rotations: ALL_ROTS,
      sockets: {
        px: 'parapet',
        nx: 'parapetf',
        pz: EMPTY_SOCKET,
        nz: 'roof_s',
        py: EMPTY_SOCKET,
        ny: 'vwall_0'
      },
      tags: ['roof'],
      levels: { min: 1 }
    },
    {
      id: 'roof_parapet_corner_outer',
      mesh: 'synthetic://roof_parapet_corner_outer',
      weight: 0.65,
      rotations: ALL_ROTS,
      sockets: {
        px: EMPTY_SOCKET,
        nx: 'parapetf',
        pz: EMPTY_SOCKET,
        nz: 'parapet',
        py: EMPTY_SOCKET,
        ny: 'vouter_0'
      },
      tags: ['roof'],
      levels: { min: 1 }
    },
    {
      id: 'roof_parapet_corner_inner',
      mesh: 'synthetic://roof_parapet_corner_inner',
      weight: 0.75,
      rotations: ALL_ROTS,
      sockets: {
        px: 'parapet',
        nx: 'roof_s',
        pz: 'parapetf',
        nz: 'roof_s',
        py: EMPTY_SOCKET,
        ny: 'vinner_0'
      },
      tags: ['roof'],
      levels: { min: 1 }
    }
  ]

  return {
    name: 'synthetic-buildings',
    version: 1,
    cellSize: [3.0, 3.2, 3.0],
    tiles
  }
}
