import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { VolumeDetailSession, VolumeGrid, compileConfigSet, createSyntheticConfigSet } from '../src/core.ts'

describe('Volume pipeline performance benchmarks (ticket 46 acceptance)', () => {
  it('solves 64×16×64 volume points (59,535 spots) in under 1 s', () => {
    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const grid = new VolumeGrid([64, 16, 64])

    // Populate a realistic multi-building city block across the 64×16×64 volume:
    // 4×4 grid of varied-height stepped architectural buildings with courtyards.
    for (let bz = 0; bz < 4; bz++) {
      for (let bx = 0; bx < 4; bx++) {
        const x0 = 2 + bx * 15
        const z0 = 2 + bz * 15
        const h = 4 + ((bx * 3 + bz * 5) % 8) // heights 4..11
        grid.fillBox([x0, 0, z0], [x0 + 11, h, z0 + 11])
        // Carve an inner courtyard on larger buildings.
        if ((bx + bz) % 2 === 0) {
          grid.carve([x0 + 4, 0, z0 + 4], [x0 + 7, h, z0 + 7])
        }
        // Add a stepped penthouse setback.
        if (h >= 7) {
          grid.fillBox([x0 + 2, h + 1, z0 + 2], [x0 + 8, Math.min(13, h + 2), z0 + 8])
        }
      }
    }

    const session = new VolumeDetailSession(grid, compiled, { seed: 7 })
    const sol = session.solveFull()

    assert.equal(sol.status, 'solved')
    assert.ok(sol.stats.wfcSpots > 1000, `Expected substantial active WFC spots, got ${sol.stats.wfcSpots}`)
    assert.ok(sol.stats.elapsedMs < 1000, `64×16×64 solve took ${sol.stats.elapsedMs.toFixed(1)} ms (budget < 1000 ms)`)

    console.log(
      `[benchmark] 64×16×64 points (${sol.spotBytes.length} spots): ` +
        `${sol.stats.elapsedMs.toFixed(1)}ms | wfcSpots=${sol.stats.wfcSpots} | ` +
        `preCollapsed=${sol.stats.preCollapsedSpots} | activeChunks=${sol.stats.activeChunks} | ` +
        `multiBlocks=${sol.stats.multiBlocksPlaced}`
    )
  })

  it('updates a 1-point edit incrementally in under 16 ms on a 64×16×64 volume', () => {
    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const grid = new VolumeGrid([64, 16, 64])

    for (let bz = 0; bz < 4; bz++) {
      for (let bx = 0; bx < 4; bx++) {
        const x0 = 2 + bx * 15
        const z0 = 2 + bz * 15
        grid.fillBox([x0, 0, z0], [x0 + 11, 6, z0 + 11])
      }
    }

    const session = new VolumeDetailSession(grid, compiled, { seed: 13 })
    const initial = session.solveFull()
    assert.equal(initial.status, 'solved')

    const edits: readonly (readonly [number, number, number, number])[] = [
      [5, 7, 5, 1],
      [20, 3, 13, 0],
      [35, 7, 22, 1],
      [50, 2, 48, 0],
      [8, 6, 8, 0]
    ]

    const timings: number[] = []
    for (const [x, y, z, val] of edits) {
      grid.set(x, y, z, val)
      const res = session.solveIncremental()
      assert.equal(res.solution.status, 'solved')
      assert.ok(
        res.recomputedConfigSpots <= 8,
        `Expected <= 8 recomputed config spots, got ${res.recomputedConfigSpots}`
      )
      assert.ok(
        res.solution.stats.elapsedMs < 16,
        `1-point edit at (${x},${y},${z}) took ${res.solution.stats.elapsedMs.toFixed(2)} ms (budget < 16 ms)`
      )
      timings.push(res.solution.stats.elapsedMs)
    }

    const avg = timings.reduce((a, b) => a + b, 0) / timings.length
    const max = Math.max(...timings)
    console.log(
      `[benchmark] 1-point edit on 64×16×64: ` +
        `[${timings.map((t) => `${t.toFixed(2)}ms`).join(', ')}], avg ${avg.toFixed(2)}ms, max ${max.toFixed(2)}ms`
    )
  })
})
