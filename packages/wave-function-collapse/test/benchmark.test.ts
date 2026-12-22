import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  WaveFunctionCollapseSolver,
  airBoundary,
  createSyntheticBuildingTileset,
  validateTileset,
  verifyGridAdjacency,
  type TileDefinition,
  type TilesetManifest
} from '../src/core.ts'

/**
 * Expand the synthetic building tileset with realistic architectural variants so it reaches
 * ~200 expanded (rotated) prototypes, matching the performance benchmark target in ticket 42.
 */
function create200ProtoTileset(): TilesetManifest {
  const base = createSyntheticBuildingTileset()
  const tiles: TileDefinition[] = [...base.tiles]

  // Add realistic facade, corner and roof style variants (36 extra rotatable base tiles → 144 extra prototypes).
  const variantSpecs: readonly { readonly sourceId: string; readonly count: number; readonly prefix: string }[] = [
    { sourceId: 'ground_wall_plain', count: 5, prefix: 'ground_wall_plain_v' },
    { sourceId: 'ground_wall_storefront', count: 5, prefix: 'ground_wall_shop_v' },
    { sourceId: 'ground_wall_door', count: 3, prefix: 'ground_wall_entry_v' },
    { sourceId: 'ground_corner_outer', count: 3, prefix: 'ground_corner_v' },
    { sourceId: 'upper_wall_window', count: 8, prefix: 'upper_wall_win_v' },
    { sourceId: 'upper_wall_balcony', count: 4, prefix: 'upper_wall_balc_v' },
    { sourceId: 'upper_wall_bay', count: 4, prefix: 'upper_wall_bay_v' },
    { sourceId: 'upper_corner_outer', count: 3, prefix: 'upper_corner_v' },
    { sourceId: 'roof_parapet_edge', count: 3, prefix: 'roof_edge_v' }
  ]

  for (const spec of variantSpecs) {
    const src = base.tiles.find((t) => t.id === spec.sourceId)!
    for (let i = 1; i <= spec.count; i++) {
      tiles.push({
        ...src,
        id: `${spec.prefix}${i}`,
        mesh: `synthetic://${spec.prefix}${i}`,
        weight: (src.weight ?? 1) * (0.75 + (i % 3) * 0.2)
      })
    }
  }

  return {
    name: 'benchmark-buildings-200',
    version: 1,
    cellSize: base.cellSize,
    tiles
  }
}

describe('Performance benchmark (ticket 42 acceptance)', () => {
  it('solves a 20×12×20 grid with ~200 rotated tiles in under 2 s in Node', () => {
    const manifest = create200ProtoTileset()
    const check = validateTileset(manifest)
    assert.equal(check.valid, true, check.errors.map((e) => e.message).join('; '))

    const solver = new WaveFunctionCollapseSolver(manifest, {
      size: [20, 12, 20],
      boundary: airBoundary(false),
      requireSolidGround: true,
      footprint: (x, z) => {
        // Large compound building footprint with inner courtyard inside a 20×20 lot.
        if (x < 1 || x > 18 || z < 1 || z > 18) return false
        if (x >= 7 && x <= 12 && z >= 7 && z <= 12) return false
        return 11
      }
    })

    assert.ok(solver.compiled.protoCount >= 200, `Expected ~200 rotated prototypes, got ${solver.compiled.protoCount}`)

    const timings: number[] = []
    for (const seed of [1, 7, 42]) {
      const res = solver.solve({ seed })
      assert.equal(res.status, 'solved', `seed ${seed} failed with status ${res.status}`)
      assert.ok(res.placements.length > 500, 'expected substantial building placements')
      const violations = verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary)
      assert.deepEqual(violations, [])
      timings.push(res.stats.elapsedMs)
      assert.ok(res.stats.elapsedMs < 2000, `seed ${seed} took ${res.stats.elapsedMs.toFixed(1)} ms (budget < 2000 ms)`)
    }

    const avg = timings.reduce((a, b) => a + b, 0) / timings.length
    console.log(
      `[benchmark] 20×12×20 (4800 cells), ${solver.compiled.protoCount} rotated prototypes: ` +
        `seeds [1,7,42] = [${timings.map((t) => `${t.toFixed(1)}ms`).join(', ')}], avg ${avg.toFixed(1)}ms`
    )
  })
})
