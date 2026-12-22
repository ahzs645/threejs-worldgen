import { DEFAULT_WFC_MODEL_OPTIONS, type FootprintGrid, type Vec3 } from 'threejs-wave-function-collapse'
import type { PanelSpec } from '../../shared/panel'

/** Footprint preset names offered by the WFC sandboxes. */
export type FootprintPreset = 'l-shape' | 'rectangle' | 'courtyard' | 'u-shape' | 'open'

/** All footprint preset choices. */
export const FOOTPRINT_PRESETS: readonly FootprintPreset[] = ['l-shape', 'rectangle', 'courtyard', 'u-shape', 'open']

/**
 * Build a deterministic 2D footprint / height-field mask for the given grid size `[nx, ny, nz]`.
 * Returns `undefined` for `'open'` (unconstrained lot).
 */
export function buildFootprintPreset(preset: FootprintPreset, size: Vec3): FootprintGrid | undefined {
  if (preset === 'open') return undefined
  const [nx, ny, nz] = size
  const cells: (boolean | number)[] = new Array(nx * nz).fill(false)

  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      // Keep a 1-cell air margin around the border when large enough so exterior facades are always visible.
      const padX = nx >= 5 ? 1 : 0
      const padZ = nz >= 5 ? 1 : 0
      const inBox = x >= padX && x < nx - padX && z >= padZ && z < nz - padZ
      if (!inBox) continue

      const relX = (x - padX) / Math.max(1, nx - 2 * padX - 1)
      const relZ = (z - padZ) / Math.max(1, nz - 2 * padZ - 1)
      const idx = x + z * nx

      if (preset === 'rectangle') {
        cells[idx] = ny
      } else if (preset === 'l-shape') {
        // Cut out the (+X, +Z) quadrant to force inner corners and two wings.
        if (!(relX > 0.55 && relZ > 0.55)) cells[idx] = ny
      } else if (preset === 'courtyard') {
        // Hollow middle courtyard when wide enough for a 2-cell ring.
        const inHole = nx >= 8 && nz >= 8 && relX > 0.3 && relX < 0.7 && relZ > 0.3 && relZ < 0.7
        if (!inHole) cells[idx] = ny
      } else if (preset === 'u-shape') {
        // Keep wings at least 3 cells wide when `nx >= 9` so wing ends have a straight-wall opening bay.
        const inNotch = (nx >= 9 ? relX > 0.34 && relX < 0.66 : relX > 0.28 && relX < 0.72) && relZ > 0.45
        if (!inNotch) cells[idx] = ny
      }
    }
  }
  return { width: nx, depth: nz, cells }
}

// Panel manifest of the WFC sandboxes (wfc.ts and wfc-r3f.tsx); checked by scripts/options-coverage.mjs.
export const panels: PanelSpec = {
  'threejs-wave-function-collapse': {
    WFCModel: {
      defaults: DEFAULT_WFC_MODEL_OPTIONS,
      target: {
        ...structuredClone(DEFAULT_WFC_MODEL_OPTIONS),
        seed: 7,
        size: [10, 5, 10]
      },
      arrays: true,
      skip: {
        fixedCells: 'empty by default; programmatically supplied per scene or lot',
        levelRules: 'empty by default; programmatically supplied per tileset policy',
        regionRules: 'empty by default; programmatically supplied per region',
        boundary: 'managed by the air-boundary preset so buildings close cleanly at the grid edges',
        periodic: 'non-periodic finite building lot in this sandbox'
      },
      choices: {
        recovery: ['hybrid', 'backtrack', 'restart'],
        batchMode: ['merged', 'instanced'],
        materialVariant: ['auto', 'default', 'brownstone', 'limestone', 'industrial']
      },
      ranges: {
        seed: [1, 200, 1],
        maxBacktracks: [0, 1024, 16],
        maxRestarts: [0, 64, 1],
        maxSteps: [0, 20000, 100]
      }
    }
  }
}

/** The classes wfc-r3f.tsx shows (with `useSpec`, from this manifest); checked by scripts/options-coverage.mjs. */
export const r3f = {
  'wave-function-collapse/react/wfc-r3f.tsx': ['WFCModel']
}
