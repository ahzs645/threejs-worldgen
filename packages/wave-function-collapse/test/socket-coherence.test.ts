import { readFileSync } from 'node:fs'
import { hasRealAsset } from './real-asset.ts'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, Group, Mesh, MeshStandardNodeMaterial } from 'three/webgpu'
import {
  DEFAULT_MATERIAL_VARIANTS,
  InstancedSynthesisView,
  VolumeBuildingModel,
  VolumeGrid,
  WFCModel,
  WaveFunctionCollapseSolver,
  createSyntheticBuildingAssetLibrary,
  createSyntheticBuildingTileset,
  createSyntheticConfigSet,
  loadAssetLibrary,
  loadConfigSetAssetLibrary,
  pickMaterialVariantForSeed,
  verifyGridAdjacency,
  verifyGridCoherence,
  verifyGridPlausibility,
  type ConfigSetManifest,
  type GLTFLoaderLike,
  type SynthesisPlacement,
  type TilesetManifest,
  type Vec3
} from '../src/index.ts'

const REAL_WFC_PATH = fileURLToPath(new URL('../../../scripts/blender/assets/wfc/tileset.json', import.meta.url))
const REAL_CFG_PATH = fileURLToPath(new URL('../../../scripts/blender/assets/cfg/configset.json', import.meta.url))

function buildLShapeFootprint(nx: number, ny: number, nz: number) {
  return (x: number, z: number) => {
    const inBox = x >= 1 && x < nx - 1 && z >= 1 && z < nz - 1
    if (!inBox) return false
    const relX = (x - 1) / Math.max(1, nx - 3)
    const relZ = (z - 1) / Math.max(1, nz - 3)
    return !(relX > 0.55 && relZ > 0.55) ? ny : false
  }
}

describe('Ticket 58: Socket-tile facade coherence (WaveFunctionCollapseSolver)', () => {
  it('enforces single wall material, floor window alignment, vertical stacking, and no windowless bands across 10 seeds on real tileset.json', (t) => {
    if (!hasRealAsset(REAL_WFC_PATH)) {
      t.skip(`Real ticket 41 tileset not present at ${REAL_WFC_PATH}`)
      return
    }
    const manifest = JSON.parse(readFileSync(REAL_WFC_PATH, 'utf8')) as TilesetManifest
    const size: Vec3 = [10, 5, 10]
    const seenMaterials = new Set<string>()

    for (let seed = 1; seed <= 10; seed++) {
      const solver = new WaveFunctionCollapseSolver(manifest, {
        seed,
        size,
        footprint: buildLShapeFootprint(size[0], size[1], size[2])
      })
      const res = solver.solve()
      assert.equal(res.status, 'solved', `seed=${seed} failed to solve`)
      assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary), [])

      const plaus = verifyGridPlausibility(solver.compiled, res.payload)
      assert.equal(plaus.plausible, true, `seed=${seed} implausible`)

      const coh = verifyGridCoherence(solver.compiled, res.payload)
      assert.equal(
        coh.coherent,
        true,
        `seed=${seed} incoherent: materials=${coh.wallMaterials.join(',')} bands=${coh.windowlessBands.join(';')} mixedWin=${coh.mixedFloorWindows.join(';')} stack=${coh.verticalStackViolations.slice(0, 3).join(';')} ground=${coh.groundViolations.slice(0, 3).join(';')} plainRuns=${coh.plainRunViolations.slice(0, 3).join(';')}`
      )
      assert.deepEqual(coh.plainRunViolations, [])
      assert.equal(coh.wallMaterials.length, 1, `seed=${seed} expected exactly 1 upper wall material`)
      seenMaterials.add(coh.wallMaterials[0])

      // Verify zero sawtooth adjacent gable_peak pairs.
      for (let y = 0; y < size[1]; y++) {
        for (let z = 0; z < size[2]; z++) {
          for (let x = 0; x < size[0]; x++) {
            const c = res.payload.get(x, y, z)
            if (!c || !c.tileId.includes('gable_peak')) continue
            for (const [dx, dz] of [
              [1, 0],
              [0, 1]
            ]) {
              const n = res.payload.get(x + dx, y, z + dz)
              assert.ok(
                !(n && n.tileId.includes('gable_peak')),
                `seed=${seed} placed adjacent gable_peak sawtooth pair at (${x},${y},${z})`
              )
            }
          }
        }
      }

      // Determinism: repeating the same seed yields identical cells.
      const repeat = solver.solve({ seed })
      assert.deepEqual(repeat.payload.cells, res.payload.cells)
    }

    // Across 10 seeds, all 3 upper wall material families (brick, stone, siding) appear deterministically.
    assert.ok(seenMaterials.size >= 3, `Expected brick/stone/siding variety across 10 seeds, saw ${[...seenMaterials]}`)

    // Explicit wallMaterial override works cleanly for each family.
    for (const mat of ['brick', 'stone', 'siding'] as const) {
      const solver = new WaveFunctionCollapseSolver(manifest, {
        seed: 7,
        size,
        facadeCoherence: { wallMaterial: mat },
        footprint: buildLShapeFootprint(size[0], size[1], size[2])
      })
      const res = solver.solve()
      assert.equal(res.status, 'solved', `explicit wallMaterial=${mat} failed`)
      const coh = verifyGridCoherence(solver.compiled, res.payload)
      assert.equal(coh.coherent, true)
      assert.deepEqual(coh.wallMaterials, [mat])
    }

    // Courtyard footprint (previously produced 4 adjacent ground_plain walls on seed 4) stays bounded <= 2.
    const courtyardFp = (x: number, z: number) => {
      const inBox = x >= 1 && x < 9 && z >= 1 && z < 9
      if (!inBox) return false
      const relX = (x - 1) / 7
      const relZ = (z - 1) / 7
      return !(relX > 0.3 && relX < 0.7 && relZ > 0.3 && relZ < 0.7) ? 5 : false
    }
    for (const seed of [4, 8]) {
      const solver = new WaveFunctionCollapseSolver(manifest, { seed, size, footprint: courtyardFp })
      const res = solver.solve()
      assert.equal(res.status, 'solved', `courtyard seed=${seed} failed`)
      const coh = verifyGridCoherence(solver.compiled, res.payload)
      assert.equal(coh.coherent, true, `courtyard seed=${seed} incoherent: ${coh.plainRunViolations.join(';')}`)
      assert.deepEqual(coh.plainRunViolations, [])
      assert.deepEqual(coh.blankFacades, [])
    }

    // Ticket 62: U-shape with 3-cell wings (seeds 5 and 10 previously had blank wing ends) gets >= 1 window/entrance per floor on every 2+ bay exterior facade.
    const uShapeFp = (x: number, z: number) => {
      const inBox = x >= 1 && x < 9 && z >= 1 && z < 9
      if (!inBox) return false
      const relX = (x - 1) / 7
      const relZ = (z - 1) / 7
      return !(relX > 0.34 && relX < 0.66 && relZ > 0.45) ? 5 : false
    }
    for (const seed of [1, 2, 5, 7, 10]) {
      const solver = new WaveFunctionCollapseSolver(manifest, { seed, size, footprint: uShapeFp })
      const res = solver.solve()
      assert.equal(res.status, 'solved', `u-shape seed=${seed} failed`)
      assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary), [])
      const coh = verifyGridCoherence(solver.compiled, res.payload)
      assert.equal(
        coh.coherent,
        true,
        `u-shape seed=${seed} incoherent: blank=${coh.blankFacades.join(';')} plainRuns=${coh.plainRunViolations.join(';')}`
      )
      assert.deepEqual(coh.blankFacades, [], `u-shape seed=${seed} had blank exterior facades`)
    }

    // Negative check: verifyGridCoherence flags a 2-cell-wide wing [corner_outer, corner_outer] as blank.
    const narrowWingFp = (x: number, z: number) => {
      const inBox = x >= 1 && x < 9 && z >= 1 && z < 9
      if (!inBox) return false
      const relX = (x - 1) / 7
      const relZ = (z - 1) / 7
      return !(relX > 0.28 && relX < 0.72 && relZ > 0.45) ? 5 : false
    }
    const narrowSolver = new WaveFunctionCollapseSolver(manifest, { seed: 5, size, footprint: narrowWingFp })
    const narrowRes = narrowSolver.solve()
    assert.equal(narrowRes.status, 'solved')
    const narrowCoh = verifyGridCoherence(narrowSolver.compiled, narrowRes.payload)
    assert.ok(narrowCoh.blankFacades.length > 0, 'Expected verifyGridCoherence to flag blank 2-corner wing ends')
  })

  it('enforces vertical stacking and ground coherence on synthetic building tileset', () => {
    const manifest = createSyntheticBuildingTileset()
    for (let seed = 1; seed <= 10; seed++) {
      const solver = new WaveFunctionCollapseSolver(manifest, {
        seed,
        size: [8, 5, 8],
        footprint: buildLShapeFootprint(8, 5, 8)
      })
      const res = solver.solve()
      assert.equal(res.status, 'solved', `synthetic seed=${seed} failed`)
      assert.deepEqual(verifyGridAdjacency(solver.compiled, res.payload, solver.options.boundary), [])
      const coh = verifyGridCoherence(solver.compiled, res.payload)
      assert.equal(
        coh.coherent,
        true,
        `synthetic seed=${seed} incoherent: stack=${coh.verticalStackViolations.join(';')} ground=${coh.groundViolations.join(';')}`
      )
    }
  })
})

describe('Ticket 58: InstancedSynthesisView per-material chunk merging & picking', () => {
  it('merges across tiles per material per chunk, partitions multi-chunk worlds, and resolves faceIndex picking', () => {
    const manifest = createSyntheticBuildingTileset()
    const library = createSyntheticBuildingAssetLibrary(manifest)
    const placements: SynthesisPlacement[] = [
      // Chunk (0, 0, 0)
      { assetId: 'ground_wall_plain', position: [0, 0, 0], rotation: [0, 0, 0], meta: { id: 'p0' } },
      { assetId: 'ground_wall_storefront', position: [3, 0, 0], rotation: [0, 0, 0], meta: { id: 'p1' } },
      { assetId: 'upper_wall_window', position: [0, 3.2, 0], rotation: [0, 0, 0], meta: { id: 'p2' } },
      { assetId: 'upper_wall_balcony', position: [3, 3.2, 0], rotation: [0, 0, 0], meta: { id: 'p3' } },
      // Far chunk (2, 0, 0)
      { assetId: 'ground_wall_plain', position: [96, 0, 0], rotation: [0, 0, 0], meta: { id: 'p4' } }
    ]

    const view = new InstancedSynthesisView({ batchMode: 'merged', worldChunkSize: [48, 25.6, 48] })
    view.setPlacements(placements, library)
    assert.equal(view.chunkCount, 2, 'Expected 2 spatial chunks for placements 96 m apart')

    const instancedView = new InstancedSynthesisView({ batchMode: 'instanced', worldChunkSize: [48, 25.6, 48] })
    instancedView.setPlacements(placements, library)
    assert.ok(
      view.drawCallCount < instancedView.drawCallCount,
      `Expected merged draw calls (${view.drawCallCount}) < instanced (${instancedView.drawCallCount})`
    )

    // Verify picking every single triangle slice in merged meshes resolves back to a valid placement.
    const pickedIds = new Set<string>()
    for (const mesh of view.meshes) {
      const meta = view.getBatchMeta(mesh)
      if (!meta) {
        assert.fail('Expected merged batch metadata')
      }
      for (let i = 0; i < meta.placements.length; i++) {
        const triStart: number = meta.triStarts[i]
        const triEnd: number = meta.triStarts[i + 1]
        assert.ok(triEnd > triStart)
        const hitStart = view.getPlacementForFace(mesh, triStart)
        const hitLast = view.getPlacementForFace(mesh, triEnd - 1)
        assert.equal(hitStart?.placement, meta.placements[i])
        assert.equal(hitLast?.placement, meta.placements[i])
        assert.equal(hitStart?.instanceId, i)
        pickedIds.add(String(hitStart?.placement.meta?.id))

        const viaResolve = view.resolveHit({ object: mesh, faceIndex: triStart })
        assert.equal(viaResolve?.placement, meta.placements[i])
      }
      assert.equal(view.getPlacementForFace(mesh, meta.triStarts[meta.placements.length]), undefined)
    }
    assert.deepEqual([...pickedIds].sort(), ['p0', 'p1', 'p2', 'p3', 'p4'])

    view.dispose()
    instancedView.dispose()
    library.dispose()
  })
})

describe('Ticket 58: KHR_materials_variants extraction, deduplication & per-building palette selection', () => {
  function createVariantMockLoader(): GLTFLoaderLike {
    // Deliberately vary variant index order between GLBs (default/brownstone/limestone/industrial vs
    // default/limestone/brownstone/industrial) just like Blender's exported tilesets, to prove name-based mapping.
    return {
      async loadAsync(url: string) {
        const swapOrder = url.includes('tile_b') || url.includes('wall')
        const variants = swapOrder
          ? [{ name: 'default' }, { name: 'limestone' }, { name: 'brownstone' }, { name: 'industrial' }]
          : [{ name: 'default' }, { name: 'brownstone' }, { name: 'limestone' }, { name: 'industrial' }]

        const matDefault = new MeshStandardNodeMaterial({ color: '#9c4c3a', roughness: 0.85 })
        matDefault.name = 'Shared Brick'
        const matBrownstone = new MeshStandardNodeMaterial({ color: '#6b4436', roughness: 0.88 })
        matBrownstone.name = 'Shared Brick [brick_brownstone]'
        const matLimestone = new MeshStandardNodeMaterial({ color: '#d4c9b4', roughness: 0.82 })
        matLimestone.name = 'Shared Brick [brick_buff]'
        const matIndustrial = new MeshStandardNodeMaterial({ color: '#4d4644', roughness: 0.92 })
        matIndustrial.name = 'Shared Brick [weathered]'
        const matGlass = new MeshStandardNodeMaterial({ color: '#243440', roughness: 0.14 })
        matGlass.name = 'Window Glass'

        const matTable = swapOrder
          ? [matDefault, matLimestone, matBrownstone, matIndustrial]
          : [matDefault, matBrownstone, matLimestone, matIndustrial]

        const root = new Group()
        const wallMesh = new Mesh(new BoxGeometry(3, 3.2, 3), matDefault)
        wallMesh.name = 'WallPrim'
        wallMesh.userData.gltfExtensions = {
          KHR_materials_variants: {
            mappings: [
              { material: 0, variants: [0] },
              { material: 1, variants: [1] },
              { material: 2, variants: [2] },
              { material: 3, variants: [3] }
            ]
          }
        }
        const glassMesh = new Mesh(new BoxGeometry(1, 1.4, 0.1), matGlass)
        glassMesh.name = 'GlassPrim'
        root.add(wallMesh, glassMesh)

        return {
          scene: root,
          userData: { gltfExtensions: { KHR_materials_variants: { variants } } },
          parser: {
            json: { extensions: { KHR_materials_variants: { variants } } },
            async getDependency(type: string, index: number) {
              if (type === 'material') return matTable[index]
              return undefined
            }
          }
        }
      }
    }
  }

  it('picks deterministic palettes covering all 4 KHR_materials_variants across seeds 1..10', () => {
    const seen = new Set<string>()
    for (let seed = 1; seed <= 10; seed++) {
      const a = pickMaterialVariantForSeed(seed, DEFAULT_MATERIAL_VARIANTS)
      const b = pickMaterialVariantForSeed(seed, DEFAULT_MATERIAL_VARIANTS)
      assert.equal(a, b, 'Variant pick must be deterministic per seed')
      assert.ok((DEFAULT_MATERIAL_VARIANTS as readonly string[]).includes(a))
      seen.add(a)
    }
    assert.equal(seen.size, 4, `Expected all 4 variants across seeds 1..10, got ${[...seen]}`)
  })

  it('extracts and deduplicates KHR_materials_variants across GLBs and applies per-building variant in both WFCModel and VolumeBuildingModel', async () => {
    const manifest: TilesetManifest = {
      name: 'variant-socket-test',
      version: 1,
      cellSize: [3, 3.2, 3],
      tiles: [
        {
          id: 'air',
          mesh: null,
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['air']
        },
        {
          id: 'tile_a',
          mesh: 'tile_a.glb',
          rotations: [0],
          sockets: { px: 's', nx: 's', pz: 's', nz: 's', py: 'vb_i', ny: 'vb_i' },
          tags: ['solid']
        },
        {
          id: 'tile_b',
          mesh: 'tile_b.glb',
          rotations: [0],
          sockets: { px: 's', nx: 's', pz: 's', nz: 's', py: 'vb_i', ny: 'vb_i' },
          tags: ['solid']
        }
      ]
    }

    const library = await loadAssetLibrary(manifest, { loader: createVariantMockLoader() })
    assert.deepEqual(library.materialVariants, ['default', 'brownstone', 'limestone', 'industrial'])

    // Verify deduplication across tile_a and tile_b (including swapped-order variant materials!).
    const partA = library.get('tile_a')!.parts.find((p) => p.material.name === 'Shared Brick')!
    const partB = library.get('tile_b')!.parts.find((p) => p.material.name === 'Shared Brick')!
    assert.equal(partA.material, partB.material)
    assert.equal(partA.variantMaterials?.brownstone, partB.variantMaterials?.brownstone)
    assert.equal(partA.variantMaterials?.limestone, partB.variantMaterials?.limestone)
    assert.equal(partA.variantMaterials?.industrial, partB.variantMaterials?.industrial)
    assert.equal(partA.variantMaterials?.brownstone?.name, 'Shared Brick [brick_brownstone]')
    assert.equal(partA.variantMaterials?.limestone?.name, 'Shared Brick [brick_buff]')
    assert.equal(partA.variantMaterials?.industrial?.name, 'Shared Brick [weathered]')

    // Socket WFCModel picks one deterministic variant per seed and swaps materials without re-solving.
    const model = new WFCModel(manifest, library, {
      seed: 3,
      size: [2, 2, 2],
      boundary: {},
      requireSolidGround: true
    })
    assert.equal(model.activeMaterialVariant, pickMaterialVariantForSeed(3, library.materialVariants))
    const initialRes = model.result()
    assert.equal(
      model.view.drawCallCount,
      2,
      'Shared Brick + Window Glass merged across tile_a & tile_b = 2 draw calls'
    )

    model.set({ materialVariant: 'limestone' })
    assert.equal(model.result(), initialRes, 'Variant change should not re-solve WFC')
    assert.equal(model.activeMaterialVariant, 'limestone')
    assert.ok(model.view.meshes.some((m) => (m.material as { name?: string }).name === 'Shared Brick [brick_buff]'))

    model.set({ materialVariant: 'industrial' })
    assert.ok(model.view.meshes.some((m) => (m.material as { name?: string }).name === 'Shared Brick [weathered]'))
    model.dispose()
    library.dispose()

    // VolumeBuildingModel also extracts variants via loadConfigSetAssetLibrary and applies them deterministically per seed.
    const rawCfg = createSyntheticConfigSet()
    const miniCfg: ConfigSetManifest = {
      ...rawCfg,
      configurations: rawCfg.configurations.map((c) => ({
        ...c,
        subtypes: c.subtypes.map((s) => ({ ...s, mesh: s.mesh ? `meshes/${s.id}.glb` : null }))
      })),
      multiBlocks: []
    }
    const cfgLib = await loadConfigSetAssetLibrary(miniCfg, { loader: createVariantMockLoader() })
    assert.deepEqual(cfgLib.materialVariants, ['default', 'brownstone', 'limestone', 'industrial'])

    const grid = new VolumeGrid([6, 4, 6])
    grid.fillBox([1, 0, 1], [4, 2, 4])
    const volModel = new VolumeBuildingModel(grid, miniCfg, cfgLib, { seed: 3 })
    assert.equal(volModel.activeMaterialVariant, pickMaterialVariantForSeed(3, cfgLib.materialVariants))
    assert.ok(
      volModel.view.meshes.some((m) => (m.material as { name?: string }).name === 'Shared Brick [brick_brownstone]'),
      `Expected seed 3 (brownstone) to bind brownstone variant material`
    )

    volModel.setMaterialVariant('limestone')
    assert.equal(volModel.activeMaterialVariant, 'limestone')
    assert.ok(
      volModel.view.meshes.some((m) => (m.material as { name?: string }).name === 'Shared Brick [brick_buff]'),
      'Expected setMaterialVariant("limestone") to bind buff limestone variant material'
    )

    volModel.dispose()
    cfgLib.dispose()
  })

  it('verifies real exported WFC and CFG manifests declare all 4 KHR_materials_variants when present', (t) => {
    if (!hasRealAsset(REAL_WFC_PATH) || !hasRealAsset(REAL_CFG_PATH)) {
      t.skip('Real Blender tilesets not present on disk')
      return
    }
    const wfcJson = JSON.parse(readFileSync(REAL_WFC_PATH, 'utf8')) as { materialVariants?: string[] }
    const cfgJson = JSON.parse(readFileSync(REAL_CFG_PATH, 'utf8')) as { materialVariants?: string[] }
    for (const v of DEFAULT_MATERIAL_VARIANTS) {
      assert.ok(wfcJson.materialVariants?.includes(v), `WFC manifest missing variant ${v}`)
      assert.ok(cfgJson.materialVariants?.includes(v), `CFG manifest missing variant ${v}`)
    }
  })
})
