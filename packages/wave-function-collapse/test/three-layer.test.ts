import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  BoxGeometry,
  BufferAttribute,
  DataTexture,
  Group,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  NearestFilter
} from 'three/webgpu'
import {
  type AssetLibrary,
  DEFAULT_TEXTURE_ANISOTROPY,
  InstancedSynthesisView,
  WFCModel,
  applyInstanceAttributesToMaterial,
  applyTextureFilteringToLibrary,
  createSyntheticBuildingAssetLibrary,
  createSyntheticBuildingTileset,
  loadAssetLibrary,
  mergeBakedGeometries,
  type GLTFLoaderLike,
  type SynthesisPlacement,
  type TilesetManifest
} from '../src/index.ts'

describe('Three.js layer: instancing, GLB loading & disposal', () => {
  it('merges sub-parts per material per chunk by default (with picking + legacy instanced mode) and disposes cleanly', () => {
    const manifest = createSyntheticBuildingTileset()
    const library = createSyntheticBuildingAssetLibrary(manifest)
    const model = new WFCModel(manifest, library, {
      seed: 7,
      size: [6, 4, 6],
      footprint: (x, z) => x >= 1 && x <= 4 && z >= 1 && z <= 4
    })

    const res = model.result()
    assert.ok(res && res.status === 'solved')
    assert.ok(res.placements.length > 0)

    const meshes = model.view.meshes
    assert.ok(meshes.length > 0)
    assert.equal(model.view.batchMode, 'merged')

    // Verify draw calls equal distinct materials used across placed tiles in 1 chunk.
    const usedMaterials = new Set<unknown>()
    const placedAssetIds = new Set(res.placements.map((p) => p.assetId))
    let legacyDrawCalls = 0
    for (const id of placedAssetIds) {
      const asset = library.get(id)
      if (!asset) continue
      legacyDrawCalls += asset.parts.length
      for (const part of asset.parts) usedMaterials.add(part.material)
    }
    assert.equal(meshes.length, usedMaterials.size)
    assert.ok(
      meshes.length < legacyDrawCalls,
      `Expected merged draw calls (${meshes.length}) < legacy per-(tile,mat) (${legacyDrawCalls})`
    )

    for (const mesh of meshes) {
      assert.ok(mesh instanceof Mesh)
      assert.ok(mesh.geometry.boundingSphere !== null && mesh.geometry.boundingSphere.radius > 0)
      assert.ok(mesh.geometry.boundingBox !== null && !mesh.geometry.boundingBox.isEmpty())
      assert.equal(mesh.castShadow, true)
      assert.equal(mesh.receiveShadow, true)
      // Picking works in O(log N) via faceIndex on every merged chunk mesh.
      const hit = model.view.getPlacementForFace(mesh, 0)
      assert.ok(hit && hit.placement !== undefined)
      assert.equal(hit.instanceId, 0)
      const resolved = model.view.resolveHit({ object: mesh, faceIndex: 0 })
      assert.equal(resolved?.placement, hit.placement)
    }

    // Opt-in legacy instanced mode emits one InstancedMesh per (tile, material) and supports instanceId picking.
    const prevResult = model.result()
    model.set({ batchMode: 'instanced' })
    assert.equal(model.result(), prevResult, 'batchMode switch should rebuild view without re-solving')
    assert.equal(model.view.drawCallCount, legacyDrawCalls)
    for (const mesh of model.view.meshes) {
      assert.ok(mesh instanceof InstancedMesh)
      assert.ok(mesh.boundingSphere !== null && mesh.boundingSphere.radius > 0)
      assert.ok(mesh.boundingBox !== null && !mesh.boundingBox.isEmpty())
      assert.ok(model.view.getPlacementForInstance(mesh, 0) !== undefined)
    }

    // Switch back to merged mode and check render-only flag updates without re-solving.
    model.set({ batchMode: 'merged', castShadow: false, receiveShadow: false })
    assert.equal(model.result(), prevResult)
    for (const mesh of model.view.meshes) {
      assert.equal(mesh.castShadow, false)
      assert.equal(mesh.receiveShadow, false)
    }

    // Solver option set() triggers re-solve.
    model.set({ seed: 99 })
    assert.notEqual(model.result(), prevResult)

    // Model does not own caller's library -> disposing model leaves library intact.
    model.dispose()
    assert.equal(model.disposed, true)
    assert.equal(model.object.children.length, 0)
    assert.equal(model.view.drawCallCount, 0)
    assert.equal(library.disposed, false)

    // Idempotent double dispose.
    model.dispose()
    library.dispose()
    assert.equal(library.disposed, true)
    library.dispose()
  })

  it('loads a manifest and GLBs via WFCModel.create(), merges sub-meshes by material, and disposes owned library', async () => {
    const manifest: TilesetManifest = {
      name: 'mock-glb-tileset',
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
          id: 'block',
          mesh: 'tiles/block.glb',
          rotations: [0, 1, 2, 3],
          sockets: { px: 's', nx: 's', pz: 's', nz: 's', py: 'vb_i', ny: 'vb_i' },
          tags: ['solid']
        }
      ]
    }

    const loadedUrls: string[] = []
    const mockLoader: GLTFLoaderLike = {
      async loadAsync(url: string) {
        loadedUrls.push(url)
        const root = new Group()
        const sharedMat = new MeshStandardNodeMaterial({ color: '#cccccc' })
        const accentMat = new MeshStandardNodeMaterial({ color: '#335577' })
        // Two sub-meshes sharing sharedMat should merge into ONE geometry part; plus 1 accentMat part = 2 parts total.
        const m1 = new Mesh(new BoxGeometry(3, 1.6, 3), sharedMat)
        m1.position.y = 0.8
        const m2 = new Mesh(new BoxGeometry(3, 1.6, 3), sharedMat)
        m2.position.y = 2.4
        const m3 = new Mesh(new BoxGeometry(1, 1, 0.2), accentMat)
        m3.position.set(0, 1.6, 1.4)
        root.add(m1, m2, m3)
        return { scene: root }
      }
    }

    const mockFetch = (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => manifest
      }) as Response) as typeof fetch

    const model = await WFCModel.create(
      'https://example.test/assets/wfc/tileset.json',
      {
        seed: 5,
        size: [2, 2, 2],
        boundary: {},
        requireSolidGround: true
      },
      { loader: mockLoader, fetch: mockFetch }
    )

    assert.deepEqual(loadedUrls, ['https://example.test/assets/wfc/tiles/block.glb'])
    assert.equal(model.result()?.status, 'solved')
    // 2 merged material parts for 'block' -> 2 InstancedMesh draw calls, regardless of 3 source sub-meshes.
    assert.equal(model.library.get('block')?.parts.length, 2)
    assert.equal(model.view.drawCallCount, 2)

    // WFCModel.create() owns its library, so disposing model also disposes the library.
    model.dispose()
    assert.equal(model.disposed, true)
    assert.equal(model.library.disposed, true)
  })

  it('InstancedSynthesisView renders arbitrary continuous grid-free placements (ticket 44 extension point)', async () => {
    const manifest: TilesetManifest = {
      name: 'edge-details',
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
          id: 'wall_segment',
          mesh: 'wall.glb',
          rotations: [0],
          sockets: { px: '-1', nx: '-1', pz: '-1', nz: '-1', py: '-1', ny: '-1' },
          tags: ['edge']
        }
      ]
    }
    const loader: GLTFLoaderLike = {
      async loadAsync() {
        const g = new Group()
        g.add(new Mesh(new BoxGeometry(1, 3, 0.3), new MeshStandardNodeMaterial({ color: '#ddd' })))
        return { scene: g }
      }
    }
    const lib: AssetLibrary = await loadAssetLibrary(manifest, { loader })

    // Non-orthogonal continuous placements (e.g. from a Merrell graph grammar).
    const placements: SynthesisPlacement[] = [
      { assetId: 'wall_segment', position: [1.37, 0, -2.14], rotation: [0, 0.63, 0], scale: [2.4, 1, 1] },
      { assetId: 'wall_segment', position: [4.12, 0, 0.88], rotation: [0, 2.15, 0], scale: [1.75, 1, 1] }
    ]

    const view = new InstancedSynthesisView()
    view.setPlacements(placements, lib)
    assert.equal(view.drawCallCount, 1)
    assert.equal(view.instanceCount, 2)
    assert.ok(view.meshes[0].geometry.boundingSphere !== null && view.meshes[0].geometry.boundingSphere.radius > 1)

    view.dispose()
    lib.dispose()
  })

  it('bounds GLB concurrency, deduplicates named textured materials, and falls back via WFCModel.createWithFallback()', async () => {
    const manifest: TilesetManifest = {
      name: 'concurrency-test',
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
        ...Array.from({ length: 12 }, (_, i) => ({
          id: `tile_${i}`,
          mesh: `tiles/tile_${i}.glb`,
          rotations: [0 as const],
          sockets: { px: 's', nx: 's', pz: 's', nz: 's', py: 'v_i', ny: 'v_i' },
          tags: ['solid']
        }))
      ]
    }

    let inFlight = 0
    let maxInFlight = 0
    const loader: GLTFLoaderLike = {
      async loadAsync(url: string) {
        inFlight++
        if (inFlight > maxInFlight) maxInFlight = inFlight
        await new Promise((r) => setTimeout(r, 2))
        inFlight--
        const g = new Group()
        // Same named material across all GLBs -> deduplicated to 1 shared Material instance.
        const mat = new MeshStandardNodeMaterial({ color: '#b4afa5', roughness: 0.85 })
        mat.name = url.endsWith('_0.glb') || url.endsWith('_1.glb') ? 'SharedBrick' : 'SharedLimestone'
        g.add(new Mesh(new BoxGeometry(3, 3.2, 3), mat))
        return { scene: g }
      }
    }

    const lib = await loadAssetLibrary(manifest, { loader, maxConcurrent: 3 })
    assert.ok(maxInFlight <= 3, `Expected maxConcurrent <= 3, saw ${maxInFlight}`)
    const distinctMats = new Set<unknown>()
    for (const id of lib.ids()) {
      for (const p of lib.get(id)?.parts ?? []) distinctMats.add(p.material)
    }
    assert.equal(
      distinctMats.size,
      2,
      `Expected 12 GLBs to deduplicate to 2 shared materials, got ${distinctMats.size}`
    )
    lib.dispose()

    // Fallback when remote URL fails.
    const fb = createSyntheticBuildingTileset()
    const failingFetch = (async () => ({ ok: false, status: 404 }) as Response) as typeof fetch
    const res = await WFCModel.createWithFallback(
      '/missing/tileset.json',
      fb,
      { seed: 4, size: [6, 4, 6] },
      { fetch: failingFetch }
    )
    assert.equal(res.usedFallback, true)
    assert.equal(res.loadedUrl, null)
    assert.equal(res.model.result()?.status, 'solved')
    res.model.dispose()
  })

  it('preserves tangent/uv1 in mergeBakedGeometries, upgrades GLB materials to NodeMaterials, and populates aAo', async () => {
    const g1 = new BoxGeometry(1, 1, 1)
    const vCount = g1.getAttribute('position').count
    const tanArr = new Float32Array(vCount * 4)
    const uv1Arr = new Float32Array(vCount * 2)
    for (let i = 0; i < vCount; i++) {
      tanArr[i * 4] = 1
      tanArr[i * 4 + 3] = 1
      uv1Arr[i * 2] = 0.25
      uv1Arr[i * 2 + 1] = 0.75
    }
    g1.setAttribute('tangent', new BufferAttribute(tanArr, 4))
    g1.setAttribute('uv1', new BufferAttribute(uv1Arr, 2))
    const mirror = new Matrix4().makeScale(-1, 1, 1)
    const merged = mergeBakedGeometries([{ geometry: g1, matrix: mirror }])
    assert.ok(merged)
    const mTan = merged.getAttribute('tangent')
    const mUv1 = merged.getAttribute('uv1')
    assert.ok(mTan && mTan.getW(0) === -1, 'negative determinant flips tangent handedness')
    assert.ok(mUv1 && Math.abs(mUv1.getX(0) - 0.25) < 1e-6 && Math.abs(mUv1.getY(0) - 0.75) < 1e-6)
    g1.dispose()
    merged.dispose()

    const manifest: TilesetManifest = {
      name: 'classic-glb-mat',
      version: 1,
      cellSize: [3, 3.2, 3],
      tiles: [
        {
          id: 'win',
          mesh: 'tiles/win.glb',
          rotations: [0, 1, 2, 3],
          sockets: { px: 's', nx: 's', pz: 's', nz: 's', py: 'vb_i', ny: 'vb_i' },
          tags: ['solid']
        }
      ]
    }
    const roughMap = new DataTexture(new Uint8Array([180, 180, 180, 255]), 1, 1)
    const aoMap = new DataTexture(new Uint8Array([220, 220, 220, 255]), 1, 1)
    aoMap.channel = 1
    const loader: GLTFLoaderLike = {
      async loadAsync() {
        const g = new Group()
        const classicMat = new MeshStandardMaterial({
          name: 'GlassPane',
          color: '#121820',
          roughness: 0.2,
          metalness: 0.4,
          roughnessMap: roughMap,
          aoMap
        })
        const box = new BoxGeometry(3, 3.2, 3)
        const n = box.getAttribute('position').count
        box.setAttribute('uv1', new BufferAttribute(new Float32Array(n * 2).fill(0.5), 2))
        box.setAttribute('tangent', new BufferAttribute(new Float32Array(n * 4).fill(1), 4))
        g.add(new Mesh(box, classicMat))
        return { scene: g }
      }
    }
    const lib = await loadAssetLibrary(manifest, { loader })
    const loadedPartMat = lib.get('win')?.parts[0]?.material
    assert.ok(loadedPartMat instanceof MeshStandardNodeMaterial)
    assert.ok(loadedPartMat.colorNode !== null)
    assert.ok(loadedPartMat.roughnessNode !== null)
    assert.ok(loadedPartMat.aoNode !== null)

    const model = new WFCModel(manifest, lib, { seed: 3, size: [1, 1, 1], boundary: {} }, true)
    assert.equal(model.result()?.status, 'solved')
    const mesh = model.view.meshes[0]
    assert.ok(mesh.material instanceof MeshStandardNodeMaterial)
    assert.ok(mesh.material.colorNode !== null)
    assert.ok(mesh.material.roughnessNode !== null)
    assert.ok(mesh.material.aoNode !== null)
    const prevColor = mesh.material.colorNode
    const prevAo = mesh.material.aoNode
    applyInstanceAttributesToMaterial(mesh.material, { enableEmission: true })
    assert.equal(mesh.material.colorNode, prevColor, 'applyInstanceAttributesToMaterial should be idempotent')
    assert.equal(mesh.material.aoNode, prevAo, 'applyInstanceAttributesToMaterial should keep aoNode on repeat calls')
    assert.ok((mesh.material.userData as { uEmissionGain?: { value: number } }).uEmissionGain !== undefined)
    assert.ok(mesh.geometry.getAttribute('aAo') !== undefined)
    assert.ok(mesh.geometry.getAttribute('tangent') !== undefined)
    assert.ok(mesh.geometry.getAttribute('uv1') !== undefined)

    const synthLib = createSyntheticBuildingAssetLibrary(createSyntheticBuildingTileset())
    for (const id of synthLib.ids()) {
      for (const part of synthLib.get(id)?.parts ?? []) {
        assert.ok(part.material instanceof MeshStandardNodeMaterial)
        assert.ok(part.material.colorNode !== null)
        assert.ok(part.material.roughnessNode !== null)
        assert.ok(part.material.aoNode !== null)
      }
    }
    synthLib.dispose()
    roughMap.dispose()
    aoMap.dispose()
    model.dispose()
  })

  it('sets max anisotropy and mipmapped linear filtering on all loaded GLB textures (default + variants)', async () => {
    const manifest: TilesetManifest = {
      name: 'anisotropy-test',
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
          id: 'textured_roof',
          mesh: 'roof.glb',
          rotations: [0],
          sockets: { px: 's', nx: 's', pz: 's', nz: 's', py: 'v_i', ny: 'v_i' },
          tags: ['solid']
        }
      ]
    }

    const makeUnfilteredTex = () => {
      const t = new DataTexture(new Uint8Array([200, 190, 180, 255]), 1, 1)
      t.generateMipmaps = false
      t.minFilter = NearestFilter
      t.magFilter = NearestFilter
      t.anisotropy = 1
      return t
    }

    const createdTextures: DataTexture[] = []
    const loader: GLTFLoaderLike = {
      async loadAsync() {
        const albedo = makeUnfilteredTex()
        const normal = makeUnfilteredTex()
        const rough = makeUnfilteredTex()
        const variantAlbedo = makeUnfilteredTex()
        createdTextures.push(albedo, normal, rough, variantAlbedo)

        const baseMat = new MeshStandardNodeMaterial({ color: '#ffffff' })
        baseMat.name = 'RoofBallast'
        baseMat.map = albedo
        baseMat.normalMap = normal
        baseMat.roughnessMap = rough

        const varMat = new MeshStandardNodeMaterial({ color: '#eeeeee' })
        varMat.name = 'RoofBallast [limestone]'
        varMat.map = variantAlbedo

        const mesh = new Mesh(new BoxGeometry(3, 0.4, 3), baseMat)
        mesh.userData.variantMaterials = { limestone: varMat }
        const root = new Group()
        root.add(mesh)
        return { scene: root }
      }
    }

    // 1. Renderer option (WebGPURenderer-style getMaxAnisotropy()).
    const lib = await loadAssetLibrary(manifest, {
      loader,
      renderer: { getMaxAnisotropy: () => 16 }
    })
    assert.equal(createdTextures.length, 4)
    for (const tex of createdTextures) {
      assert.equal(tex.generateMipmaps, true)
      assert.equal(tex.minFilter, LinearMipmapLinearFilter)
      assert.equal(tex.magFilter, LinearFilter)
      assert.equal(tex.anisotropy, 16)
    }

    // 2. Re-applying with a WebGLRenderer-style capabilities.getMaxAnisotropy() updates every texture.
    const updated = applyTextureFilteringToLibrary(lib, { capabilities: { getMaxAnisotropy: () => 8 } })
    assert.equal(updated, 4)
    for (const tex of createdTextures) {
      assert.equal(tex.anisotropy, 8)
    }
    lib.dispose()

    // 3. Default when no renderer/anisotropy option is provided uses DEFAULT_TEXTURE_ANISOTROPY.
    createdTextures.length = 0
    const libDefault = await loadAssetLibrary(manifest, { loader })
    for (const tex of createdTextures) {
      assert.equal(tex.anisotropy, DEFAULT_TEXTURE_ANISOTROPY)
      assert.equal(tex.generateMipmaps, true)
      assert.equal(tex.minFilter, LinearMipmapLinearFilter)
    }
    libDefault.dispose()
  })
})
