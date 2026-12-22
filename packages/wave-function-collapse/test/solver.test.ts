import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_SOCKET,
  WaveFunctionCollapseSolver,
  airBoundary,
  createSyntheticBuildingTileset,
  verifyGridAdjacency,
  type SynthesisConstraint,
  type TilesetManifest,
  type WFCConstraintContext
} from '../src/core.ts'

describe('WaveFunctionCollapseSolver: correctness & determinism', () => {
  const manifest = createSyntheticBuildingTileset()

  it('solves deterministically per seed with zero adjacency or boundary violations', () => {
    const solverA = new WaveFunctionCollapseSolver(manifest, {
      seed: 42,
      size: [8, 5, 8],
      boundary: airBoundary(false),
      requireSolidGround: true
    })
    const solverB = new WaveFunctionCollapseSolver(manifest, {
      seed: 42,
      size: [8, 5, 8],
      boundary: airBoundary(false),
      requireSolidGround: true
    })

    const resA = solverA.solve()
    const resB = solverB.solve()
    assert.equal(resA.status, 'solved')
    assert.equal(resB.status, 'solved')
    assert.deepEqual(resA.payload.cells, resB.payload.cells)
    assert.deepEqual(resA.placements, resB.placements)

    const violations = verifyGridAdjacency(solverA.compiled, resA.payload, solverA.options.boundary)
    assert.deepEqual(violations, [])
    assert.ok(resA.placements.length > 0, 'requireSolidGround should produce non-empty building')

    // Different seed produces a different valid layout.
    const resC = solverA.solve({ seed: 1337 })
    assert.equal(resC.status, 'solved')
    assert.deepEqual(verifyGridAdjacency(solverA.compiled, resC.payload, solverA.options.boundary), [])
    assert.notDeepEqual(resA.payload.cells, resC.payload.cells)
  })

  it('enforces level bounds and reserved ground tag (ground tiles only at y = 0)', () => {
    const solver = new WaveFunctionCollapseSolver(manifest, {
      seed: 19,
      size: [7, 5, 7],
      footprint: (x, z) => x >= 1 && x <= 5 && z >= 1 && z <= 5
    })
    const res = solver.solve()
    assert.equal(res.status, 'solved')

    const tileMap = new Map(manifest.tiles.map((t) => [t.id, t]))
    const [nx, ny, nz] = res.payload.size
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const cell = res.payload.get(x, y, z)!
          const tile = tileMap.get(cell.tileId)!
          if (tile.tags?.includes('ground')) {
            assert.equal(y, 0, `ground tile "${tile.id}" appeared at y=${y}`)
          }
          if (tile.levels?.min !== undefined) {
            assert.ok(y >= tile.levels.min, `tile "${tile.id}" violated min level at y=${y}`)
          }
          if (tile.levels?.max !== undefined) {
            assert.ok(y <= tile.levels.max, `tile "${tile.id}" violated max level at y=${y}`)
          }
        }
      }
    }
  })

  it('enforces fixedCells, footprint masks (boolean + height-field), levelRules, and custom constraints', () => {
    // 1. L-shaped height-field footprint: solid footprint inside, air outside and above height cap.
    const solver = new WaveFunctionCollapseSolver(manifest, {
      seed: 7,
      size: [8, 6, 8],
      footprint: (x, z) => {
        if (x < 1 || x > 6 || z < 1 || z > 6) return false
        if (x >= 4 && z >= 4) return false // notch for L-shape
        return 4 // cap height to 4 cells (y = 0..3), y = 4..5 must be air
      },
      fixedCells: [{ x: 2, y: 0, z: 6, tileId: 'ground_wall_door', rotation: 0 }],
      levelRules: [{ minY: 3, maxY: 3, requireAnyTag: ['air', 'roof'] }]
    })
    const res = solver.solve()
    assert.equal(res.status, 'solved')
    assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary), [])

    // Fixed cell honored.
    assert.deepEqual(res.payload.get(2, 0, 6), { tileId: 'ground_wall_door', rotation: 0 })

    // Outside footprint and above height cap are strictly air.
    assert.equal(res.payload.get(0, 0, 0)?.tileId, 'air')
    assert.equal(res.payload.get(5, 0, 5)?.tileId, 'air')
    assert.equal(res.payload.get(2, 4, 2)?.tileId, 'air')
    assert.equal(res.payload.get(2, 5, 2)?.tileId, 'air')

    // Inside footprint at y=0 is non-air; at y=3 is roof or air.
    assert.notEqual(res.payload.get(2, 0, 2)?.tileId, 'air')
    const topCell = res.payload.get(2, 3, 2)!
    const topTile = manifest.tiles.find((t) => t.id === topCell.tileId)!
    assert.ok(topTile.tags?.includes('roof') || topTile.tags?.includes('air'))

    // 2. Pluggable SynthesisConstraint<WFCConstraintContext>.
    const forceBalcony: SynthesisConstraint<WFCConstraintContext> = {
      name: 'force-balcony-at-2-1-6',
      apply(ctx) {
        return ctx.pinCell(2, 1, 6, 'upper_wall_balcony', 0)
      }
    }
    const res2 = solver.solve({ customConstraints: [forceBalcony] })
    assert.equal(res2.status, 'solved')
    assert.deepEqual(res2.payload.get(2, 1, 6), { tileId: 'upper_wall_balcony', rotation: 0 })
  })

  it('supports periodic wrapping boundaries', () => {
    const periodicManifest: TilesetManifest = {
      name: 'checker',
      version: 1,
      cellSize: [1, 1, 1],
      tiles: [
        {
          id: 'air',
          mesh: null,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['air']
        },
        {
          id: 'a',
          mesh: 'a.glb',
          rotations: [0],
          sockets: { px: 'ab', nx: 'ab', pz: 'ab', nz: 'ab', py: 'va_i', ny: 'va_i' },
          tags: ['solid']
        },
        {
          id: 'b',
          mesh: 'b.glb',
          rotations: [0],
          sockets: { px: 'abf', nx: 'abf', pz: 'abf', nz: 'abf', py: 'va_i', ny: 'va_i' },
          tags: ['solid']
        }
      ]
    }
    // Even dimensions wrap cleanly for a bipartite checkerboard.
    const solver = new WaveFunctionCollapseSolver(periodicManifest, {
      seed: 3,
      size: [6, 2, 6],
      periodic: [true, false, true],
      boundary: {},
      requireSolidGround: true
    })
    const res = solver.solve()
    assert.equal(res.status, 'solved')
    assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, {}, [true, false, true]), [])
  })

  it('recovers from contradictions via backtracking and restarts, and reports impossible constraints', () => {
    // 3-tile chain where a high-weight trap tile causes contradictions unless backtracked.
    // On a 5×1×1 strip with fixed endpoints 'end_l' at x=0 and 'end_r' at x=4:
    // 'trap' has weight 100 and connects to end_l on nx, but its px socket 'dead' only connects to 'trap2'
    // whose px socket 'dead2' cannot connect to 'end_r' (which expects 'ok' on nx).
    const trapManifest: TilesetManifest = {
      name: 'backtrack-test',
      version: 1,
      cellSize: [1, 1, 1],
      tiles: [
        {
          id: 'air',
          mesh: null,
          weight: 0.01,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['air']
        },
        {
          id: 'start',
          mesh: 's.glb',
          weight: 1,
          rotations: [0],
          sockets: { px: 'branch', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['s']
        },
        {
          id: 'trap_a',
          mesh: 'ta.glb',
          weight: 500,
          rotations: [0],
          sockets: { px: 't1', nx: 'branchf', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['s']
        },
        {
          id: 'trap_b',
          mesh: 'tb.glb',
          weight: 500,
          rotations: [0],
          sockets: { px: 't2', nx: 't1f', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['s']
        },
        {
          id: 'trap_c',
          mesh: 'tc.glb',
          weight: 500,
          rotations: [0],
          sockets: { px: 'branch', nx: 't2f', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['s']
        },
        {
          id: 'good',
          mesh: 'g.glb',
          weight: 1,
          rotations: [0],
          sockets: { px: 'ok', nx: 'branchf', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['s']
        },
        {
          id: 'bridge',
          mesh: 'br.glb',
          weight: 1,
          rotations: [0],
          sockets: { px: 'ok', nx: 'okf', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['s']
        },
        {
          id: 'end',
          mesh: 'e.glb',
          weight: 1,
          rotations: [0],
          sockets: { px: '-1', nx: 'okf', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['s']
        }
      ]
    }

    const solver = new WaveFunctionCollapseSolver(trapManifest, {
      seed: 1,
      size: [5, 1, 1],
      boundary: airBoundary(true),
      requireSolidGround: false,
      recovery: 'backtrack',
      maxBacktracks: 64,
      fixedCells: [
        { x: 0, y: 0, z: 0, tileId: 'start', rotation: 0 },
        { x: 4, y: 0, z: 0, tileId: 'end', rotation: 0 }
      ]
    })

    const res = solver.solve()
    assert.equal(res.status, 'solved')
    assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary), [])
    assert.equal(res.payload.get(1, 0, 0)?.tileId, 'good')
    assert.equal(res.payload.get(2, 0, 0)?.tileId, 'bridge')
    assert.equal(res.payload.get(3, 0, 0)?.tileId, 'bridge')

    // Unsatisfiable pin (air next to non-air horizontal socket that doesn't accept "-1").
    const impossible = solver.solve({
      fixedCells: [
        { x: 0, y: 0, z: 0, tileId: 'start', rotation: 0 },
        { x: 1, y: 0, z: 0, tileId: 'air', rotation: 0 }
      ]
    })
    assert.equal(impossible.status, 'contradiction')
    assert.equal(impossible.placements.length, 0)
  })

  it('supports BaseSynthesisGenerator set/reset option lifecycle', () => {
    const solver = new WaveFunctionCollapseSolver(manifest)
    solver.set({ seed: 12, size: [6, 4, 6] })
    assert.equal(solver.options.seed, 12)
    assert.deepEqual(solver.options.size, [6, 4, 6])
    solver.reset({ seed: 99 })
    assert.equal(solver.options.seed, 99)
    assert.deepEqual(solver.options.size, [8, 5, 8])
    assert.equal(EMPTY_SOCKET, '-1')
  })
})
