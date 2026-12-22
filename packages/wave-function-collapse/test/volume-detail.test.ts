import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { BufferAttribute, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, Vector3 } from 'three/webgpu'
import {
  DEFAULT_CHUNK_SIZE,
  InstancedSynthesisView,
  VOLUME_INSTANCE_ATTRIBUTES,
  VolumeBuildingModel,
  VolumeDetailSession,
  VolumeGrid,
  VolumeSolverClient,
  buildGreedyColliders,
  buildVolumeChunks,
  compileConfigSet,
  createSyntheticConfigSet,
  createSyntheticConfigSetAssetLibrary,
  createVolumeWorkerState,
  detailSolutionToPlacements,
  executeVolumeWorkerRequest,
  matchMultiBlockAt,
  solveVolumeDetail,
  stampMultiBlocks,
  validateConfigSet,
  type MultiBlockDefinition,
  type VolumeWorkerRequest,
  type VolumeWorkerResponse,
  type WorkerLike
} from '../src/index.ts'

describe('ConfigSet validation & Detail WFC determinism, sockets, tags & rules', () => {
  it('validates the built-in 55-configuration synthetic configset with zero errors or warnings', () => {
    const configSet = createSyntheticConfigSet()
    const check = validateConfigSet(configSet)
    assert.equal(check.valid, true, check.errors.map((e) => e.message).join('; '))
    assert.equal(check.warnings.length, 0)
    assert.equal(configSet.configurations.length, 55)
    assert.equal(configSet.multiBlocks?.length, 4)
  })

  it('produces deterministic detail WFC solutions per seed and enforces ground tags & region rules', () => {
    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const grid = new VolumeGrid([10, 6, 10])
    grid.fillBox([2, 0, 2], [7, 3, 7])

    // Street-facing storefront band rule on +Z ground-floor spots.
    const opts = {
      seed: 42,
      enableMultiBlocks: false,
      regionRules: [
        {
          min: [0, 0, 0] as const,
          max: [8, 0, 8] as const,
          facing: ['pz' as const],
          requireTags: ['storefront']
        }
      ]
    }

    const solA = solveVolumeDetail(grid, compiled, opts)
    const solB = solveVolumeDetail(grid, compiled, opts)
    const solOther = solveVolumeDetail(grid, compiled, { ...opts, seed: 99 })

    assert.equal(solA.status, 'solved')
    assert.deepEqual(solA.subtypeIndices, solB.subtypeIndices)
    assert.deepEqual(solA.transformIds, solB.transformIds)

    // Different seed produces at least one different detail choice.
    let diffCount = 0
    for (let i = 0; i < solA.subtypeIndices.length; i++) {
      if (solA.subtypeIndices[i] !== solOther.subtypeIndices[i]) diffCount++
    }
    assert.ok(diffCount > 0, 'Expected different seeds to vary detail subtypes')

    // Verify ground-tag enforcement & +Z ground storefront rule.
    const [sx, sy, sz] = solA.spotDims
    let pzGroundWalls = 0
    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        for (let x = 0; x < sx; x++) {
          const idx = x + sx * (z + sz * y)
          const subIdx = solA.subtypeIndices[idx]
          if (subIdx < 0) continue
          const sub = compiled.subtypes[subIdx]
          if (y > 0) {
            assert.equal(sub.isGround, false, `Ground-tagged subtype ${sub.def.id} placed at y=${y}`)
          }
          // +Z facing wall at y=0 (byte 00110011 = 0x33) must be a storefront.
          if (y === 0 && solA.spotBytes[idx] === 0x33) {
            pzGroundWalls++
            assert.equal(sub.def.category, 'wall_storefront')
          }
        }
      }
    }
    assert.ok(pzGroundWalls >= 4)
  })

  it('preserves vertical socket continuity (fire escape stack) across adjacent floors', () => {
    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const grid = new VolumeGrid([8, 7, 8])
    grid.fillBox([2, 0, 2], [5, 4, 5])

    // Force fire-escape column at spot (3, 1, 5) to verify vertical socket propagation.
    const sol = solveVolumeDetail(grid, compiled, {
      seed: 17,
      enableMultiBlocks: false,
      regionRules: [
        {
          min: [3, 1, 5],
          max: [3, 1, 5],
          categories: ['wall_fire_escape'],
          filterMode: 'strict'
        }
      ]
    })
    assert.equal(sol.status, 'solved')

    const [sx, , sz] = sol.spotDims
    const subAt = (x: number, y: number, z: number) => {
      const idx = sol.subtypeIndices[x + sx * (z + sz * y)]
      return idx >= 0 ? compiled.subtypes[idx].def.id : null
    }
    const mid = subAt(3, 1, 5)
    const below = subAt(3, 0, 5)
    assert.ok(mid?.includes('wall_fire_escape'), `Expected fire escape at (3,1,5), got ${mid}`)
    assert.ok(below?.includes('wall_fire_escape_base'), `Expected fire escape base below, got ${below}`)
  })
})

describe('Multi-block matcher & seeded stamping', () => {
  it('matches rotated patterns accurately and enforces non-overlap, minSpacing & WFC exclusion', () => {
    const configSet = createSyntheticConfigSet()
    const mbDefs = configSet.multiBlocks ?? []
    const grandEntrance = mbDefs.find((m) => m.id === 'mb_grand_entrance')
    assert.ok(grandEntrance)

    const grid = new VolumeGrid([14, 6, 14])
    grid.fillBox([2, 0, 2], [11, 3, 11])

    // Spot (4, 0, 11) sits along the +Z wall (k=0), spot (11, 0, 4) along +X wall (k=3), spot (1, 0, 4) along -X (k=1).
    assert.equal(matchMultiBlockAt(grid, grandEntrance, 4, 0, 11, 0, false), true)
    assert.equal(matchMultiBlockAt(grid, grandEntrance, 4, 0, 11, 2, false), false)
    assert.equal(matchMultiBlockAt(grid, grandEntrance, 1, 0, 4, 1, false), true)
    assert.equal(matchMultiBlockAt(grid, grandEntrance, 11, 0, 4, 3, false), true)

    // Test minSpacing and determinism on stamping.
    const tightDef: MultiBlockDefinition = {
      ...grandEntrance,
      minSpacing: 6
    }
    const resA = stampMultiBlocks(grid, [tightDef], { seed: 11 })
    const resB = stampMultiBlocks(grid, [tightDef], { seed: 11 })
    assert.deepEqual(resA.placements, resB.placements)
    assert.ok(resA.placements.length >= 2)

    for (let i = 0; i < resA.placements.length; i++) {
      for (let j = i + 1; j < resA.placements.length; j++) {
        const a = resA.placements[i]
        const b = resA.placements[j]
        const dx = a.anchor[0] + a.spotSize[0] * 0.5 - (b.anchor[0] + b.spotSize[0] * 0.5)
        const dy = a.anchor[1] + a.spotSize[1] * 0.5 - (b.anchor[1] + b.spotSize[1] * 0.5)
        const dz = a.anchor[2] + a.spotSize[2] * 0.5 - (b.anchor[2] + b.spotSize[2] * 0.5)
        assert.ok(Math.hypot(dx, dy, dz) >= 6 - 1e-6, 'minSpacing violated')
      }
    }

    // Verify reserved spots emit no duplicate single-spot placements during detail solve.
    const compiled = compileConfigSet(configSet)
    const sol = solveVolumeDetail(grid, compiled, { seed: 11, enableMultiBlocks: true })
    assert.equal(sol.status, 'solved')
    assert.ok(sol.multiBlockPlacements.length > 0)

    const placements = detailSolutionToPlacements(sol, compiled, { seed: 11 })
    const singleSpotKeys = new Set(
      placements
        .filter((p) => p.meta?.multiBlock !== 1)
        .map((p) => `${p.meta?.spotX},${p.meta?.spotY},${p.meta?.spotZ}`)
    )
    for (const mb of sol.multiBlockPlacements) {
      for (let dy = 0; dy < mb.spotSize[1]; dy++) {
        for (let dz = 0; dz < mb.spotSize[2]; dz++) {
          for (let dx = 0; dx < mb.spotSize[0]; dx++) {
            const key = `${mb.anchor[0] + dx},${mb.anchor[1] + dy},${mb.anchor[2] + dz}`
            assert.equal(singleSpotKeys.has(key), false, `Reserved spot ${key} should be excluded from WFC placements`)
          }
        }
      }
    }
  })
})

describe('Incremental local re-solve, greedy colliders, chunking & worker protocol', () => {
  it('incrementally re-solves a 1-point edit locally while preserving distant spots', () => {
    const configSet = createSyntheticConfigSet()
    const grid = new VolumeGrid([16, 6, 16])
    grid.fillBox([2, 0, 2], [6, 3, 6])
    grid.fillBox([10, 0, 10], [13, 3, 13])

    const session = new VolumeDetailSession(grid, configSet, { seed: 5, enableMultiBlocks: false })
    const initial = session.solveFull()
    assert.equal(initial.status, 'solved')
    const farBefore = new Int16Array(initial.subtypeIndices)

    // Edit 1 point on building 1 (x=4, y=4, z=4).
    grid.set(4, 4, 4, 1)
    const inc = session.solveIncremental()
    assert.equal(inc.solution.status, 'solved')
    assert.equal(inc.recomputedConfigSpots, 8)
    assert.ok(inc.solution.stats.localMarginUsed >= 1)

    // Distant building 2 (x >= 9, z >= 9) must be completely untouched.
    const [sx, sy, sz] = inc.solution.spotDims
    for (let y = 0; y < sy; y++) {
      for (let z = 9; z < sz; z++) {
        for (let x = 9; x < sx; x++) {
          const idx = x + sx * (z + sz * y)
          assert.equal(inc.solution.subtypeIndices[idx], farBefore[idx])
        }
      }
    }
  })

  it('widens local re-solve margin cleanly when a pinned neighbor causes a local contradiction', () => {
    const configSet = createSyntheticConfigSet()
    const grid = new VolumeGrid([8, 8, 8])
    grid.fillBox([2, 0, 2], [5, 5, 5])

    // Create a tall vertical fire-escape column from y=0..4 at spot (3, y, 5).
    const session = new VolumeDetailSession(grid, configSet, {
      seed: 17,
      enableMultiBlocks: false,
      regionRules: [
        {
          min: [3, 3, 5],
          max: [3, 3, 5],
          categories: ['wall_fire_escape'],
          filterMode: 'strict'
        }
      ]
    })
    assert.equal(session.solveFull().status, 'solved')

    // Now remove the rule and carve the ground point below the fire escape so the local neighborhood
    // must adapt across margins without failing.
    session.setOptions({ regionRules: [] })
    grid.set(3, 0, 5, 0)
    const inc = session.solveIncremental()
    assert.equal(inc.solution.status, 'solved')
    assert.ok(inc.recomputedConfigSpots <= 8)
  })

  it('merges full volume points into minimal non-overlapping greedy box colliders', () => {
    // 1. Solid 10×5×10 block should merge into exactly 1 collider box!
    const solid = new VolumeGrid([12, 7, 12])
    solid.fillBox([1, 0, 1], [10, 4, 10])
    const singleBoxes = buildGreedyColliders(solid)
    assert.equal(singleBoxes.length, 1)
    assert.deepEqual(singleBoxes[0].minPoint, [1, 0, 1])
    assert.deepEqual(singleBoxes[0].maxPoint, [10, 4, 10])

    // 2. Courtyard building: verify exact point coverage & zero overlap between boxes.
    const court = new VolumeGrid([10, 5, 10])
    court.fillBox([1, 0, 1], [8, 3, 8])
    court.carve([3, 0, 3], [6, 3, 6])
    const boxes = buildGreedyColliders(court)
    assert.ok(boxes.length >= 4 && boxes.length <= 8, `Expected ~4 merged courtyard boxes, got ${boxes.length}`)

    const covered = new Uint8Array(court.length)
    for (const box of boxes) {
      for (let y = box.minPoint[1]; y <= box.maxPoint[1]; y++) {
        for (let z = box.minPoint[2]; z <= box.maxPoint[2]; z++) {
          for (let x = box.minPoint[0]; x <= box.maxPoint[0]; x++) {
            const idx = court.index(x, y, z)
            assert.equal(court.data[idx] !== 0, true, 'Collider covered an empty point')
            assert.equal(covered[idx], 0, 'Collider boxes overlapped')
            covered[idx] = 1
          }
        }
      }
    }
    for (let i = 0; i < court.length; i++) {
      assert.equal(covered[i], court.data[i] !== 0 ? 1 : 0, 'Occupied point missed by colliders')
    }
  })

  it('partitions placements cleanly into 16×8×16 chunks without dropping or duplicating items', () => {
    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const grid = new VolumeGrid([26, 12, 26])
    grid.fillBox([2, 0, 2], [22, 9, 22])

    const sol = solveVolumeDetail(grid, compiled, { seed: 3, chunkSize: DEFAULT_CHUNK_SIZE })
    assert.equal(sol.status, 'solved')

    const flat = detailSolutionToPlacements(sol, compiled, { seed: 3, chunkSize: DEFAULT_CHUNK_SIZE })
    const chunks = buildVolumeChunks(sol, compiled, { seed: 3, chunkSize: DEFAULT_CHUNK_SIZE })
    assert.ok(chunks.length >= 4)
    const chunkTotal = chunks.reduce((sum, c) => sum + c.placements.length, 0)
    assert.equal(chunkTotal, flat.length)
  })

  it('runs via transferable Web Worker protocol and falls back synchronously in Node', async () => {
    const configSet = createSyntheticConfigSet()
    const grid = new VolumeGrid([10, 6, 10])
    grid.fillBox([2, 0, 2], [7, 3, 7])

    // 1. Sync fallback client (no Worker in Node).
    const syncClient = new VolumeSolverClient()
    assert.equal(syncClient.usesWorker, false)
    const syncSol = await syncClient.solve(grid, configSet, { seed: 12 })
    assert.equal(syncSol.status, 'solved')
    syncClient.dispose()

    // 2. Mock transferable Worker verifying zero-copy transfer lists on request and response.
    const workerState = createVolumeWorkerState()
    let reqTransfers = 0
    let resTransfers = 0
    const mockWorker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg: VolumeWorkerRequest, transfer?: Transferable[]) {
        reqTransfers += transfer?.length ?? 0
        const { response, transfer: outTransfer } = executeVolumeWorkerRequest(msg, workerState)
        resTransfers += outTransfer.length
        queueMicrotask(() => {
          mockWorker.onmessage?.({ data: response as VolumeWorkerResponse })
        })
      },
      terminate() {
        // no-op
      }
    }

    const workerClient = new VolumeSolverClient({ worker: mockWorker })
    assert.equal(workerClient.usesWorker, true)
    const workerSol = await workerClient.solve(grid, configSet, { seed: 12 })
    assert.equal(workerSol.status, 'solved')
    assert.ok(reqTransfers >= 1, 'Expected transferable request buffers')
    assert.ok(resTransfers >= 4, 'Expected transferable response buffers')
    assert.deepEqual(workerSol.subtypeIndices, syncSol.subtypeIndices)
    assert.deepEqual(workerSol.transformIds, syncSol.transformIds)

    // Incremental solve over the worker path.
    grid.set(4, 4, 4, 1)
    const incSol = await workerClient.solveIncremental(
      grid,
      configSet,
      { min: [3, 3, 3], max: [4, 4, 4] },
      { seed: 12 }
    )
    assert.equal(incSol.status, 'solved')
    workerClient.dispose()
  })
})

describe('Three.js volume layer: InstancedSynthesisView, per-material batching, per-instance attributes & mirrored winding', () => {
  it('merges sub-parts per material across subtypes so draw calls scale with material count while keeping attributes, picking & incremental edits', () => {
    const configSet = createSyntheticConfigSet()
    const library = createSyntheticConfigSetAssetLibrary(configSet)
    const grid = new VolumeGrid([10, 6, 10])
    grid.fillBox([2, 0, 2], [7, 3, 7])
    // Add an asymmetric corner notch to guarantee mirrored configurations occur.
    grid.carve([6, 2, 6], [7, 3, 7])
    grid.set(6, 2, 5, 0)

    const model = new VolumeBuildingModel(grid, configSet, library, { seed: 9 })
    assert.equal(model.solution?.status, 'solved')
    assert.ok(model.view.instanceCount > 0)
    assert.ok(model.view.drawCallCount > 0)

    // Collect distinct Material instances used across all merged batch meshes (draw calls === distinct materials per chunk!).
    const usedMaterials = new Set()
    for (const mesh of model.view.meshes) {
      assert.ok(mesh instanceof Mesh)
      usedMaterials.add(mesh.material)
      assert.ok(mesh.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint) instanceof BufferAttribute)
      assert.ok(mesh.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.wear) instanceof BufferAttribute)
      assert.ok(mesh.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.emission) instanceof BufferAttribute)
      assert.ok(mesh.geometry.boundingBox && !mesh.geometry.boundingBox.isEmpty())
      assert.ok(mesh.geometry.boundingSphere && mesh.geometry.boundingSphere.radius > 0)
      // Verify faceIndex lookup resolves back to a real placement in O(log N).
      const hit = model.view.getPlacementForFace(mesh, 0)
      assert.ok(hit !== undefined && hit.placement !== undefined)
      assert.equal(hit.instanceId, 0)
    }
    assert.ok(
      usedMaterials.size <= 6,
      `Expected <= 6 shared materials (zero material variants), got ${usedMaterials.size}`
    )
    assert.equal(
      model.view.drawCallCount,
      usedMaterials.size,
      `Expected merged drawCallCount (${model.view.drawCallCount}) to equal distinct material count (${usedMaterials.size})`
    )

    // Compare against legacy per-(asset, mirror, material) InstancedMesh mode to prove massive draw-call reduction.
    const legacyInstanced = new VolumeBuildingModel(grid, configSet, library, { seed: 9, batchMode: 'instanced' })
    assert.ok(
      legacyInstanced.view.drawCallCount > model.view.drawCallCount * 3,
      `Expected merged draw calls (${model.view.drawCallCount}) to be far fewer than legacy instanced (${legacyInstanced.view.drawCallCount})`
    )
    const mat = new Matrix4()
    const pos = new Vector3()
    const scale = new Vector3()
    for (const mesh of legacyInstanced.view.meshes) {
      assert.ok(mesh instanceof InstancedMesh)
      assert.ok(mesh.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint) instanceof InstancedBufferAttribute)
      mesh.getMatrixAt(0, mat)
      mat.decompose(pos, mesh.quaternion.clone(), scale)
      assert.ok(mat.determinant() > 0, `Expected positive determinant for ${mesh.name}`)
    }
    legacyInstanced.dispose()

    // Confirm raw SynthesisPlacements also feed ticket 42's InstancedSynthesisView directly.
    const placements = model.session.toPlacements()
    const legacyView = new InstancedSynthesisView()
    legacyView.setPlacements(placements, library)
    assert.ok(legacyView.instanceCount > 0)
    legacyView.dispose()

    // Confirm incremental single-point edit updates model cleanly and keeps draw calls bounded by material count.
    const editRes = model.setPoint(4, 4, 4, 1)
    assert.equal(editRes.changed, true)
    assert.equal(editRes.recomputedConfigSpots, 8)
    assert.equal(editRes.solution?.status, 'solved')
    assert.ok(model.view.drawCallCount <= 6)

    const colliders = model.getColliders()
    assert.ok(colliders.length >= 1)

    model.dispose()
    assert.equal(model.disposed, true)
    assert.equal(library.disposed, false)
    library.dispose()
    assert.equal(library.disposed, true)
  })
})
