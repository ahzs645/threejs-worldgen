import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as THREE from 'three'
import {
  applyGdTextureFilteringToMaterial,
  blenderPerlin4D,
  blenderRandomFloat,
  blenderRandomInt,
  buildGdRoofGeometries,
  DEFAULT_GD_BUILDING,
  disposeGdRoofGeometries,
  extractGdLandmarkUnitBounds,
  GD_BUILDING_WING_RANGES,
  GD_FOOTPRINTS,
  GD_MODULE_SLOTS,
  GD_ROOF_STYLES,
  GdBuilding,
  inferGdCorniceProfile,
  resolveGdBuildingOptions,
  selectGdBuildingForm,
  solveGdBuilding,
  type GdBuildingAssets,
  type GdBuildingInput,
  type GdBuildingTypeSpec,
  type GdLoadedModule,
  type GdModuleSlot,
  type GdUnitBounds
} from '../src/index.ts'

interface FixtureInstance {
  assetId: string
  isLandmark: boolean
  isClutter: boolean
  pos: [number, number, number]
  rotZDeg: number
}

interface FixtureCase {
  type: string
  slug: string
  seed: number
  size: [number, number, number]
  footprint: string
  roof: string
  footprints: readonly ('rect' | 'L' | 'U' | 'T' | 'courtyard')[]
  roofs: readonly ('flat' | 'gable' | 'hip')[]
  modules: Record<GdModuleSlot, string | null>
  clutter: string[]
  inputs: Record<string, number>
  landmarkUnitBounds: GdUnitBounds | null
  field: {
    target: number[]
    occ: number[]
    solid: number[]
    e0: number[]
    e1: number[]
    e2: number[]
    e3: number[]
    g0: number[]
    g1: number[]
    g2: number[]
    g3: number[]
  }
  instances: FixtureInstance[]
  roofMesh: {
    vertCount: number
    faceCount: number
    boundsMin: [number, number, number]
    boundsMax: [number, number, number]
    byMaterial: Record<
      string,
      { faces: number; tris: number; min: [number, number, number]; max: [number, number, number] }
    >
  } | null
}

interface FixtureFile {
  blenderVersion: string
  probe: {
    n92: number[]
    n109: number[]
    n0: number[]
    n_frac: number[]
    rf: number[]
    ri_big: number[]
    ri_rot: number[]
  }
  cases: Record<string, FixtureCase>
}

const fixture: FixtureFile = JSON.parse(
  readFileSync(new URL('./fixtures/gd-building-reference.json', import.meta.url), 'utf8')
)

function inputFromFixture(c: FixtureCase): GdBuildingInput {
  const inp = c.inputs
  return {
    seed: inp['Seed'],
    sizeX: inp['Size X'],
    sizeY: inp['Size Y'],
    sizeZ: inp['Size Z'],
    cellWidth: inp['Cell Width'],
    floorHeight: inp['Floor Height'],
    roofHeight: inp['Roof Height'],
    setback: inp['Setback'],
    heightNoise: inp['Height Noise'],
    noiseScale: inp['Noise Scale'],
    footprint: GD_FOOTPRINTS[inp['Footprint']],
    wingDrop: inp['Wing Drop'],
    roofStyle: GD_ROOF_STYLES[inp['Roof Style']],
    roofPitch: inp['Roof Pitch'],
    roofMaxRise: inp['Roof Max Rise'],
    roofThickness: inp['Roof Thickness'],
    iterations: inp['Iterations'],
    stepSize: inp['Step Size'],
    targetWeight: inp['Target Weight'],
    smoothness: inp['Smoothness'],
    support: inp['Support'],
    binarize: inp['Binarize'],
    clutterDensity: inp['Clutter Density'],
    clutterCount: c.clutter.length,
    eaveOverhang: inp['Eave Overhang'],
    rakeOverhang: inp['Rake Overhang'],
    eaveLift: inp['Eave Lift']
  }
}

function blenderBoundsOf(geoms: (THREE.BufferGeometry | null)[]): {
  tris: number
  min: [number, number, number]
  max: [number, number, number]
} | null {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  let tris = 0
  for (const g of geoms) {
    if (!g) continue
    const pos = g.getAttribute('position')
    tris += pos.count / 3
    for (let i = 0; i < pos.count; i++) {
      const bx = pos.getX(i)
      const by = -pos.getZ(i)
      const bz = pos.getY(i)
      if (bx < min[0]) min[0] = bx
      if (bx > max[0]) max[0] = bx
      if (by < min[1]) min[1] = by
      if (by > max[1]) max[1] = by
      if (bz < min[2]) min[2] = bz
      if (bz > max[2]) max[2] = bz
    }
  }
  return tris > 0 ? { tris, min, max } : null
}

test('Blender 5.3 4D Perlin noise and FunctionNodeRandomValue match reference probe', () => {
  const { probe } = fixture
  for (let i = 0; i < 25; i++) {
    const cx = i % 5
    const cy = Math.floor(i / 5)
    assert.ok(
      Math.abs(blenderPerlin4D(Math.fround(cx / 3), Math.fround(cy / 3), 0, Math.fround(92 * 1.618)) - probe.n92[i]) <
        1e-6,
      `n92[${i}] mismatch`
    )
    assert.ok(
      Math.abs(blenderPerlin4D(Math.fround(cx / 3), Math.fround(cy / 3), 0, Math.fround(109 * 1.618)) - probe.n109[i]) <
        1e-6,
      `n109[${i}] mismatch`
    )
    assert.ok(Math.abs(blenderPerlin4D(cx, cy, 0, 0) - probe.n0[i]) < 1e-6, `n0[${i}] mismatch`)
    assert.ok(
      Math.abs(blenderPerlin4D(Math.fround(cx * 0.37), Math.fround(cy * 0.37), 0, 1.25) - probe.n_frac[i]) < 1e-6,
      `n_frac[${i}] mismatch`
    )
    assert.ok(Math.abs(blenderRandomFloat(i, 7 + 101) - probe.rf[i]) < 1e-6, `rf[${i}] mismatch`)
    assert.equal(blenderRandomInt(i, 7 + 202, 0, 1000), probe.ri_big[i], `ri_big[${i}] mismatch`)
    assert.equal(blenderRandomInt(i, 7 + 303, 0, 3), probe.ri_rot[i], `ri_rot[${i}] mismatch`)
  }
})

test('pure-TS solver pins occupancy field, solid mask, eave/gable edges, and all placements against Blender', () => {
  for (const [caseId, ref] of Object.entries(fixture.cases)) {
    // Seeded form parity (Python MT19937 random.Random(seed * 7919 + 13))
    const form = selectGdBuildingForm(ref.seed, ref.footprints, ref.roofs, GD_BUILDING_WING_RANGES[ref.slug] ?? [0, 0])
    assert.equal(form.footprint, ref.footprint, `${caseId}: footprint`)
    assert.equal(form.roofStyle, ref.roof, `${caseId}: roofStyle`)
    assert.equal(form.wingDrop, ref.inputs['Wing Drop'], `${caseId}: wingDrop`)

    const layout = solveGdBuilding(inputFromFixture(ref))
    assert.equal(layout.cellCount, ref.field.solid.length, `${caseId}: cellCount`)

    // Occupancy, target, solid mask, and exterior eave/gable edges
    for (let i = 0; i < layout.cellCount; i++) {
      assert.ok(Math.abs(layout.target[i] - ref.field.target[i]) < 2e-5, `${caseId}: target[${i}]`)
      assert.ok(Math.abs(layout.occupancy[i] - ref.field.occ[i]) < 2e-5, `${caseId}: occ[${i}]`)
      assert.equal(layout.solid[i], ref.field.solid[i], `${caseId}: solid[${i}]`)
      for (let k = 0; k < 4; k++) {
        const eKey = `e${k}` as 'e0' | 'e1' | 'e2' | 'e3'
        const gKey = `g${k}` as 'g0' | 'g1' | 'g2' | 'g3'
        assert.equal(layout.eaveEdges[k][i], ref.field[eKey][i], `${caseId}: ${eKey}[${i}]`)
        assert.equal(layout.gableEdges[k][i], ref.field[gKey][i], `${caseId}: ${gKey}[${i}]`)
      }
    }

    // Module + clutter placements
    const tsItems = [
      ...layout.modules
        .filter((m) => ref.modules[m.slot] != null)
        .map((m) => ({
          assetId: ref.modules[m.slot]!,
          isLandmark: m.slot === 'landmark',
          pos: m.blenderPosition,
          rotZDeg: (m.face * 90) % 360
        })),
      ...layout.clutter.map((c) => ({
        assetId: ref.clutter[c.variantIndex],
        isLandmark: false,
        pos: c.blenderPosition,
        rotZDeg: (c.quarterTurn * 90) % 360
      }))
    ].sort(
      (a, b) =>
        a.assetId.localeCompare(b.assetId) ||
        a.pos[0] - b.pos[0] ||
        a.pos[1] - b.pos[1] ||
        a.pos[2] - b.pos[2] ||
        a.rotZDeg - b.rotZDeg
    )

    const refItems = [...ref.instances].sort(
      (a, b) =>
        a.assetId.localeCompare(b.assetId) ||
        a.pos[0] - b.pos[0] ||
        a.pos[1] - b.pos[1] ||
        a.pos[2] - b.pos[2] ||
        a.rotZDeg - b.rotZDeg
    )

    assert.equal(tsItems.length, refItems.length, `${caseId}: total instance count`)
    for (let i = 0; i < tsItems.length; i++) {
      const a = tsItems[i]
      const b = refItems[i]
      assert.equal(a.assetId, b.assetId, `${caseId}: inst[${i}] assetId`)
      assert.equal(a.rotZDeg, b.rotZDeg, `${caseId}: inst[${i}] rotZDeg`)
      assert.ok(Math.abs(a.pos[0] - b.pos[0]) < 1e-4, `${caseId}: inst[${i}] pos.x`)
      assert.ok(Math.abs(a.pos[1] - b.pos[1]) < 1e-4, `${caseId}: inst[${i}] pos.y`)
      // Note: Blender's `mix(same_lvl, d_m, 1e6)` quantizes float32 `rd` to 1/16 m (~0.02 m Z max on pitched landmarks),
      // while TS uses exact float64 Chebyshev distance.
      const zTol = a.isLandmark && ref.roof !== 'flat' ? 0.025 : 1e-4
      assert.ok(Math.abs(a.pos[2] - b.pos[2]) < zTol, `${caseId}: inst[${i}] pos.z (${a.pos[2]} vs ${b.pos[2]})`)
    }
  }
})

test('generated hip, gable, and mansard-cap roofs match Blender triangle counts and bounds', () => {
  // Flat building produces all-null roof geometries
  const flatLayout = solveGdBuilding(inputFromFixture(fixture.cases['office-tower-92']))
  const flatGeoms = buildGdRoofGeometries(flatLayout)
  assert.equal(flatGeoms.roof, null)
  assert.equal(flatGeoms.ridge, null)
  assert.equal(flatGeoms.gable, null)
  assert.equal(flatGeoms.trim, null)
  assert.equal(flatGeoms.gutter, null)

  // Pitched cases: bakery (mansard cap), colonial (L-shaped gable + overhangs + gutters), library (T-shaped hip + curb)
  for (const caseId of ['bakery-41', 'colonial-24', 'library-75'] as const) {
    const ref = fixture.cases[caseId]
    assert.ok(ref.roofMesh, `${caseId} must have roofMesh reference`)
    const layout = solveGdBuilding(inputFromFixture(ref))
    const geoms = buildGdRoofGeometries(layout, { landmarkUnitBounds: ref.landmarkUnitBounds })

    try {
      assert.ok(geoms.roof, `${caseId}: roof shell generated`)
      assert.ok(geoms.ridge, `${caseId}: ridge/hip caps generated`)

      // Exact roof + ridge triangle count parity with Blender
      const roofAndRidge = blenderBoundsOf([geoms.roof, geoms.ridge])!
      const refRoofMatName =
        caseId === 'bakery-41' ? 'Mansard Slate' : caseId === 'colonial-24' ? 'Shingle Slate' : 'Copper Patina'
      assert.equal(
        roofAndRidge.tris,
        ref.roofMesh.byMaterial[refRoofMatName].tris,
        `${caseId}: roof+ridge triangle count`
      )

      // Overall Z bounds match closely (within float32 1e6 quantization)
      const all = blenderBoundsOf([geoms.roof, geoms.ridge, geoms.gable, geoms.trim, geoms.gutter])!
      assert.ok(Math.abs(all.min[2] - ref.roofMesh.boundsMin[2]) < 0.025, `${caseId}: min Z`)
      assert.ok(Math.abs(all.max[2] - ref.roofMesh.boundsMax[2]) < 0.025, `${caseId}: max Z`)

      if (caseId === 'bakery-41') {
        // Mansard cap: parapet keeps zero overhang -> no gable, no gutter, exact flashing curb
        assert.equal(geoms.gable, null)
        assert.equal(geoms.gutter, null)
        const curb = blenderBoundsOf([geoms.trim])!
        assert.equal(curb.tris, 12)
        for (let ax = 0; ax < 3; ax++) {
          assert.ok(Math.abs(curb.min[ax] - ref.roofMesh.byMaterial['Bakery Stone Trim'].min[ax]) < 1e-4)
          assert.ok(Math.abs(curb.max[ax] - ref.roofMesh.byMaterial['Bakery Stone Trim'].max[ax]) < 1e-4)
        }
      }

      if (caseId === 'colonial-24') {
        // L-shaped gable with overhangs, bargeboards, soffits, fascias, and gutters
        assert.ok(geoms.gable, 'gable walls generated')
        assert.ok(geoms.trim, 'trim (soffits/fascias/bargeboards) generated')
        assert.ok(geoms.gutter, 'gutters generated')
        const gut = blenderBoundsOf([geoms.gutter])!
        assert.equal(gut.tris, ref.roofMesh.byMaterial['Colonial Gutter'].tris)
        for (let ax = 0; ax < 3; ax++) {
          assert.ok(Math.abs(all.min[ax] - ref.roofMesh.boundsMin[ax]) < 0.02)
          assert.ok(Math.abs(all.max[ax] - ref.roofMesh.boundsMax[ax]) < 0.02)
        }
      }

      // Verify every non-null geometry has unit normals and finite UVs
      for (const g of [geoms.roof, geoms.ridge, geoms.gable, geoms.trim, geoms.gutter]) {
        if (!g) continue
        const nrm = g.getAttribute('normal')
        const uv = g.getAttribute('uv')
        assert.ok(nrm && uv)
        for (let i = 0; i < nrm.count; i++) {
          const len = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i))
          assert.ok(Math.abs(len - 1) < 1e-4, `${caseId}: unit normal`)
          assert.ok(Number.isFinite(uv.getX(i)) && Number.isFinite(uv.getY(i)), `${caseId}: finite UV`)
        }
      }
    } finally {
      disposeGdRoofGeometries(geoms)
    }
  }
})

test('determinism, options resolution, grounding invariant, and all 5 footprints', () => {
  const opts = resolveGdBuildingOptions({ seed: 42, sizeX: 6, sizeY: 5, sizeZ: 6, setback: 0.4, heightNoise: 0.3 })
  assert.equal(opts.noiseScale, DEFAULT_GD_BUILDING.noiseScale)
  assert.equal(opts.iterations, DEFAULT_GD_BUILDING.iterations)

  const a = solveGdBuilding(opts)
  const b = solveGdBuilding(opts)
  assert.deepEqual(Array.from(a.solid), Array.from(b.solid))
  assert.deepEqual(a.modules, b.modules)
  assert.deepEqual(a.clutter, b.clutter)

  // Grounding invariant: no solid cell at cz > 0 may float above an empty cell
  const { sizeX: NX, sizeY: NY, sizeZ: NZ } = opts
  for (const fp of GD_FOOTPRINTS) {
    const lay = solveGdBuilding({ ...opts, footprint: fp, roofStyle: 'hip' })
    assert.ok(lay.solidCount > 0, `footprint ${fp} produces solid cells`)
    for (let cz = 1; cz < NZ; cz++) {
      for (let cy = 0; cy < NY; cy++) {
        for (let cx = 0; cx < NX; cx++) {
          const i = cx + cy * NX + cz * NX * NY
          if (lay.solid[i]) {
            assert.equal(lay.solid[i - NX * NY], 1, `no floating cell in footprint ${fp}`)
          }
        }
      }
    }
  }
})

test('GdBuilding renders modules and clutter with InstancedMesh, cornice profiling, and clean disposal', () => {
  const boxGeo = new THREE.BoxGeometry(1, 1, 1)
  const wallMat = new THREE.MeshStandardMaterial({ name: 'Test Wall', color: 0xcccccc })
  const corniceMat = new THREE.MeshStandardMaterial({ name: 'Test Trim', color: 0xffffff })
  const gutterMat = new THREE.MeshStandardMaterial({ name: 'Test Gutter', color: 0x444444 })
  const roofMat = new THREE.MeshStandardMaterial({ name: 'Test Roof', color: 0x333333 })

  // Verify texture filtering helper updates anisotropy + mipmaps + optional repeat wrapping
  const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  wallMat.map = dummyTex
  const updatedCount = applyGdTextureFilteringToMaterial(wallMat, 8, true)
  assert.equal(updatedCount, 1)
  assert.equal(dummyTex.anisotropy, 8)
  assert.equal(dummyTex.wrapS, THREE.RepeatWrapping)
  assert.equal(dummyTex.minFilter, THREE.LinearMipmapLinearFilter)

  const makeMod = (id: string, mat: THREE.Material, cellOffsetY = 0, w = 3.2, h = 3.0): GdLoadedModule => ({
    id,
    parts: [{ geometry: boxGeo, material: mat, localMatrix: new THREE.Matrix4() }],
    cellOffsetY,
    exportCellWidth: w,
    exportFloorHeight: h,
    materials: [mat]
  })

  // Create a parapet cornice extending above z = 1.05 in unit-cell coords (y_glb + cellOffsetY > 1.05 * 3.0)
  const parapetGeo = new THREE.BoxGeometry(3.2, 0.3, 0.4)
  parapetGeo.translate(0, 0.15, 1.55) // glTF z = +1.55 -> Blender y = -1.55/3.2 = -0.484 < -0.42
  const parapetCornice: GdLoadedModule = {
    id: 'mod-cornice',
    parts: [{ geometry: parapetGeo, material: corniceMat, localMatrix: new THREE.Matrix4() }],
    cellOffsetY: 2.95, // (0.3 + 2.95) / 3.0 = 1.083 > 1.03 -> parapet detected!
    exportCellWidth: 3.2,
    exportFloorHeight: 3.0,
    materials: [corniceMat, gutterMat]
  }
  const profParapet = inferGdCorniceProfile({ cornice: parapetCornice }, 3.2, 3.0, 2, 0.5, 0.2)
  assert.equal(profParapet.eaveOverhang, 0)
  assert.equal(profParapet.rakeOverhang, 0)

  const wallMod = makeMod('mod-wall', wallMat)
  const roofMod = makeMod('mod-roof', roofMat, 3.0)
  const landmarkMod = makeMod('mod-landmark', corniceMat, 3.0)
  const clutterMod = makeMod('mod-clutter-0', gutterMat, 0, 1, 1)

  const lmBounds = extractGdLandmarkUnitBounds(landmarkMod)
  assert.ok(lmBounds !== null)

  const modules = {} as Record<GdModuleSlot, GdLoadedModule | null>
  for (const s of GD_MODULE_SLOTS) modules[s] = wallMod
  modules.cornice = parapetCornice
  modules.roof = roofMod
  modules.roof_corner = null
  modules.landmark = landmarkMod

  const typeSpec: GdBuildingTypeSpec = {
    name: 'Test Type',
    group: 'city',
    role: 'Test',
    motif: 'Test',
    cell: [3.2, 3.0],
    cellSize: [3.2, 3.0, 3.2],
    representativeSize: [3, 3, 2],
    representativeSeed: 7,
    buildingAsset: 'city-test',
    footprints: ['rect'],
    roofs: ['gable'],
    roofPitch: 0.5,
    roofMaxRise: 1.0,
    roofHeight: 1.0,
    setback: 0,
    heightNoise: 0,
    clutterDensity: 0.5,
    roofMaterial: 'Test Roof',
    gableMaterial: 'Test Wall',
    modules: {
      ground: 'mod-wall',
      garage: 'mod-wall',
      entrance: 'mod-wall',
      wall: 'mod-wall',
      wall_alt: 'mod-wall',
      feature: 'mod-wall',
      attic: 'mod-wall',
      corner: 'mod-wall',
      cornice: 'mod-cornice',
      roof: 'mod-roof',
      roof_corner: null,
      landmark: 'mod-landmark'
    },
    clutter: ['mod-clutter-0']
  }

  const assets: GdBuildingAssets = {
    slug: 'test-type',
    typeSpec,
    modules,
    clutter: [clutterMod],
    roofMaterials: {
      roof: roofMat,
      ridge: roofMat,
      gable: wallMat,
      trim: corniceMat,
      gutter: gutterMat
    },
    landmarkUnitBounds: lmBounds,
    dispose: () => {}
  }

  const bldg = new GdBuilding(assets, { roofStyle: 'gable', eaveOverhang: 0.42, rakeOverhang: 0.3 })
  assert.equal(bldg.stats.solidCells, 18)
  assert.ok(bldg.stats.instancedMeshCount >= 3, 'uses one InstancedMesh per unique module mesh/material')
  assert.ok(bldg.stats.roofMeshCount >= 3, 'builds generated roof/ridge/gable/trim/gutter meshes')
  assert.ok(bldg.stats.roofTriangles > 0)
  assert.ok(!bldg.stats.bounds.isEmpty())

  // Switch live to flat roof with clutter
  bldg.set({ roofStyle: 'flat', clutterDensity: 1.0 })
  assert.equal(bldg.stats.roofMeshCount, 0)
  assert.ok(bldg.stats.clutterInstances > 0, 'places rooftop clutter on flat roofs')

  bldg.dispose()
  assert.equal(bldg.object.children.length, 0)

  boxGeo.dispose()
  parapetGeo.dispose()
  dummyTex.dispose()
  wallMat.dispose()
  corniceMat.dispose()
  gutterMat.dispose()
  roofMat.dispose()
})
