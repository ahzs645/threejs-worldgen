import { readFileSync } from 'node:fs'
import { hasRealAsset } from './real-asset.ts'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  ROOF_CONFIG_BYTE,
  VolumeGrid,
  WaveFunctionCollapseSolver,
  airBoundary,
  compileConfigSet,
  createSyntheticBuildingTileset,
  createSyntheticConfigSet,
  normalizeConfigSetManifest,
  solveVolumeDetail,
  validateTileset,
  verifyGridAdjacency,
  verifyGridPlausibility,
  verifyVolumePlausibility,
  type ConfigSetManifest,
  type TilesetManifest
} from '../src/core.ts'

const REAL_CFG_PATH = fileURLToPath(new URL('../../../scripts/blender/assets/cfg/configset.json', import.meta.url))
const REAL_WFC_PATH = fileURLToPath(new URL('../../../scripts/blender/assets/wfc/tileset.json', import.meta.url))

function buildCourtyardVolume(): VolumeGrid {
  const grid = new VolumeGrid([16, 10, 16])
  grid.fillBox([3, 0, 3], [12, 4, 12])
  grid.carve([6, 0, 6], [9, 4, 9])
  grid.fillBox([3, 5, 3], [12, 6, 5])
  grid.fillBox([3, 5, 6], [5, 5, 10])
  grid.carve([3, 0, 11], [4, 6, 12])
  return grid
}

describe('Ticket 43b: Architectural plausibility constraints & weight balance', () => {
  it('enforces zero floating pieces, grounded ground floor, and closed roofs on synthetic socket WFC across 10 seeds', () => {
    const manifest = createSyntheticBuildingTileset()
    for (let seed = 1; seed <= 10; seed++) {
      // Open lot + L-shape lot both satisfy every plausibility invariant.
      for (const withFootprint of [false, true]) {
        const solver = new WaveFunctionCollapseSolver(manifest, {
          seed,
          size: [10, 5, 10],
          footprint: withFootprint ? (x, z) => x >= 1 && x <= 8 && z >= 1 && z <= 8 && !(x > 5 && z > 5) : undefined
        })
        const res = solver.solve()
        assert.equal(res.status, 'solved', `seed=${seed} fp=${withFootprint} failed to solve`)
        assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary), [])
        const report = verifyGridPlausibility(solver.compiled, res.payload)
        assert.equal(
          report.plausible,
          true,
          `seed=${seed} fp=${withFootprint} implausible: floating=${report.floatingCells.length} ground=${report.groundViolations.join(';')} openRoof=${report.openRoofCells.length}`
        )
        assert.equal(report.hasGroundFloor, true)
        assert.equal(report.floatingCells.length, 0)
        assert.equal(report.groundViolations.length, 0)
        assert.equal(report.openRoofCells.length, 0)
      }
    }
  })

  it('blocks floating ny=-1 tiles at y>=1 and unclosed py=-1 non-roof tiles even when manifest allows them', () => {
    // Adversarial tileset containing a high-weight floating cube (ny="-1", py="-1", no roof/ground tags)
    // and an upper wall lacking levels.min: solver constraints must still yield zero floating / open-roof pieces.
    const adversarial: TilesetManifest = {
      name: 'adversarial-plausibility',
      version: 1,
      cellSize: [3, 3.2, 3],
      tiles: [
        {
          id: 'air',
          mesh: null,
          weight: 1,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['air']
        },
        {
          id: 'ground_block',
          mesh: 'g.glb',
          weight: 1,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: 'vc_i', ny: '-1' },
          tags: ['ground']
        },
        {
          id: 'upper_block',
          mesh: 'u.glb',
          weight: 1,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: 'vc_i', ny: 'vc_i' },
          tags: ['upper']
        },
        {
          id: 'roof_cap',
          mesh: 'r.glb',
          weight: 1,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: 'vc_i' },
          tags: ['roof']
        },
        {
          id: 'floating_trap',
          mesh: 'f.glb',
          weight: 500,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['decoration']
        }
      ]
    }

    const solver = new WaveFunctionCollapseSolver(adversarial, {
      seed: 3,
      size: [3, 4, 3],
      boundary: airBoundary(false),
      requireSolidGround: true,
      preventFloating: true,
      enforceGroundTag: true,
      enforceClosedRoofs: true
    })
    const res = solver.solve()
    assert.equal(res.status, 'solved')
    const report = verifyGridPlausibility(solver.compiled, res.payload)
    assert.equal(report.plausible, true)
    assert.equal(report.floatingCells.length, 0)
    assert.equal(report.openRoofCells.length, 0)
    assert.equal(report.groundViolations.length, 0)
    for (const p of res.placements) {
      assert.notEqual(p.assetId, 'floating_trap', 'Floating trap tile must never be placed')
    }
  })

  it('prunes floating volume islands and closes open top roofs via VolumeGrid plausibility helpers', () => {
    const grid = new VolumeGrid([10, 6, 10])
    // Grounded tower reaching top lattice y=5 (open roof) + disconnected floating island at y=3..4.
    grid.fillBox([2, 0, 2], [4, 5, 4])
    grid.fillBox([7, 3, 7], [8, 4, 8])

    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const beforeSol = solveVolumeDetail(grid, compiled, { seed: 5 })
    const beforeAudit = verifyVolumePlausibility(grid, compiled, beforeSol)
    assert.equal(beforeAudit.plausible, false)
    assert.ok(
      beforeAudit.floatingPoints.length === 8,
      `Expected 8 floating points, got ${beforeAudit.floatingPoints.length}`
    )
    assert.ok(
      beforeAudit.openRoofPoints.length === 9,
      `Expected 9 open roof points at y=5, got ${beforeAudit.openRoofPoints.length}`
    )

    const pruned = grid.pruneFloatingPoints()
    const capped = grid.ensureClosedRoof()
    assert.equal(pruned, 8)
    assert.equal(capped, 9)

    const afterSol = solveVolumeDetail(grid, compiled, { seed: 5 })
    const afterAudit = verifyVolumePlausibility(grid, compiled, afterSol)
    assert.equal(afterAudit.plausible, true)
    assert.equal(afterAudit.floatingPoints.length, 0)
    assert.equal(afterAudit.openRoofPoints.length, 0)
    assert.equal(afterAudit.groundFloorViolations.length, 0)
    assert.equal(afterAudit.roofClosedRatio, 1)
  })

  it('enforces plausibility and balanced plain-roof dominance across 10 seeds on real Blender configset.json', (t) => {
    if (!hasRealAsset(REAL_CFG_PATH)) {
      t.skip(`Real Blender configset not present at ${REAL_CFG_PATH}`)
      return
    }
    const raw = JSON.parse(readFileSync(REAL_CFG_PATH, 'utf8')) as ConfigSetManifest
    const manifest = normalizeConfigSetManifest(raw)
    const compiled = compileConfigSet(manifest)
    const grid = buildCourtyardVolume()

    let totalRoofSpots = 0
    let plainRoofSpots = 0

    for (let seed = 1; seed <= 10; seed++) {
      const sol = solveVolumeDetail(grid, compiled, {
        seed,
        enableMultiBlocks: true,
        regionRules: [
          {
            min: [0, 0, 0],
            max: [14, 0, 14],
            facing: ['pz'],
            requireTags: ['storefront'],
            filterMode: 'matching-only'
          }
        ]
      })
      assert.equal(sol.status, 'solved', `seed=${seed} failed`)
      const report = verifyVolumePlausibility(grid, compiled, sol)
      assert.equal(
        report.plausible,
        true,
        `real configset seed=${seed} implausible: ${report.groundFloorViolations.slice(0, 3).join('; ')}`
      )

      const [sx, sy, sz] = sol.spotDims
      for (let y = 1; y < sy; y++) {
        for (let z = 0; z < sz; z++) {
          for (let x = 0; x < sx; x++) {
            const idx = x + sx * (z + sz * y)
            if (sol.reservedSpots[idx] !== 0) continue
            if (sol.spotBytes[idx] !== ROOF_CONFIG_BYTE) continue
            const si = sol.subtypeIndices[idx]
            if (si < 0) continue
            totalRoofSpots++
            if (compiled.subtypes[si].def.category === 'base') plainRoofSpots++
          }
        }
      }
    }

    const plainRatio = plainRoofSpots / Math.max(1, totalRoofSpots)
    assert.ok(
      plainRatio >= 0.45,
      `Expected plain roof membrane to dominate (>= 45% of upper roofs) after cosmetic weight normalization, got ${(plainRatio * 100).toFixed(1)}%`
    )
  })

  it('solves real ticket 41 Blender socket tileset.json plausibly across 10 seeds', (t) => {
    if (!hasRealAsset(REAL_WFC_PATH)) {
      t.skip(`Real ticket 41 tileset not present at ${REAL_WFC_PATH}`)
      return
    }
    const manifest = JSON.parse(readFileSync(REAL_WFC_PATH, 'utf8')) as TilesetManifest
    const check = validateTileset(manifest)
    assert.equal(check.valid, true, check.errors.map((e) => e.message).join('; '))

    for (let seed = 1; seed <= 10; seed++) {
      const solver = new WaveFunctionCollapseSolver(manifest, {
        seed,
        size: [10, 5, 10],
        footprint: (x, z) => x >= 1 && x <= 8 && z >= 1 && z <= 8 && !(x > 5 && z > 5)
      })
      const res = solver.solve()
      assert.equal(res.status, 'solved', `real socket tileset seed=${seed} failed`)
      assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary), [])
      const report = verifyGridPlausibility(solver.compiled, res.payload)
      assert.equal(report.plausible, true)
      assert.ok(res.placements.length >= 40)
    }
  })
})
