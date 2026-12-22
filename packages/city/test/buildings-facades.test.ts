import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildingGeometry,
  BuildingWeather,
  createCityUniforms,
  createFacadeMaterial,
  createRoofMaterial,
  DETAIL_SHAPES,
  detailGeometry,
  MeshBuilder,
  planCity,
  resolveCityOptions,
  ROOF_PARTS,
  runToEnd,
  type Building
} from '../src/index.ts'

function checkNormals(normals: Float32Array, label: string, requireUp = false) {
  assert.ok(normals.length >= 3 && normals.length % 3 === 0, `${label}: non-empty normals`)
  for (let i = 0; i < normals.length; i += 3) {
    const nx = normals[i],
      ny = normals[i + 1],
      nz = normals[i + 2]
    const len = Math.hypot(nx, ny, nz)
    assert.ok(Number.isFinite(len) && len > 0.999 && len < 1.001, `${label} vertex ${i / 3}: |n| = ${len}`)
    if (requireUp) assert.ok(ny > 0, `${label} vertex ${i / 3}: expected ny > 0, got ${ny}`)
  }
}

test('square hip spire (L === W, roofHeight = 12) has unit upward normals and clamped eave drop', () => {
  const spire: Building = {
    id: 0,
    lot: 0,
    district: 'residential',
    style: 'house',
    parts: [
      {
        tiers: [
          {
            polygon: [
              [-3, -3],
              [3, -3],
              [3, 3],
              [-3, 3]
            ],
            top: 20
          }
        ],
        rect: { center: [0, 0], axis: [1, 0], halfLength: 3, halfWidth: 3 },
        roof: 'hip',
        roofHeight: 12,
        blank: true
      }
    ],
    material: 'stone',
    roofMaterial: 'slate',
    floors: 1,
    floorHeight: 20,
    height: 20,
    base: 0,
    bottom: -1.5,
    stilts: 0,
    center: [0, 0],
    area: 36,
    seed: 0.25,
    population: 0,
    details: [],
    balconies: [],
    shops: false,
    entrance: { x: 0, z: -3, nx: 0, nz: -1 },
    use: null
  }
  const mesh = buildingGeometry(spire, [0, 0], {
    wall: [0.8, 0.8, 0.8],
    roof: [0.3, 0.3, 0.35],
    overhang: 0.6,
    parapet: 0
  })
  // 4 triangular faces × 3 vertices = 12 vertices (no degenerate 4-corner apex quads).
  assert.equal(mesh.roofs.count, 12)
  checkNormals(mesh.roofs.attributes.normal, 'square hip spire roof', true)
  checkNormals(mesh.walls.attributes.normal, 'square hip spire walls')
  const pos = mesh.roofs.attributes.position
  let minY = Infinity,
    maxY = -Infinity
  for (let i = 1; i < pos.length; i += 3) {
    minY = Math.min(minY, pos[i])
    maxY = Math.max(maxY, pos[i])
  }
  assert.ok(Math.abs(maxY - 32) < 1e-4, `apex at 32m, got ${maxY}`)
  assert.ok(minY >= 20 - 0.3, `steep spire eave drop clamped cleanly, got minY = ${minY}`)
})

test('MeshBuilder.quad and MeshBuilder.tri produce valid unit normals when vertices coincide', () => {
  const m = new MeshBuilder({ position: 3, normal: 3, uv: 2 })
  const uvs = [0, 0, 1, 0, 1, 1, 0, 1]
  const a: [number, number, number] = [0, 0, 0]
  const b: [number, number, number] = [2, 0, 0]
  const c: [number, number, number] = [1, 3, 2]
  // Coinciding pairs in every slot around a quad.
  m.quad([a, a, b, c], uvs)
  m.quad([a, b, b, c], uvs)
  m.quad([a, b, c, c], uvs)
  m.quad([a, b, c, a], uvs)
  // Completely collapsed quad & collinear triangle fall back safely to unit up normal.
  m.quad([a, a, a, a], uvs)
  m.tri([a, b, b], [0, 0, 1, 0, 1, 1])
  const data = m.build()
  checkNormals(data.attributes.normal, 'MeshBuilder coinciding vertices')
})

test('church landmarks emit lancet facade style, valid normals, belfry louvers, finial cross, and plaza apron', () => {
  const ground = () => ({ height: 0, waterLevel: NaN })
  const plan = runToEnd(
    planCity(ground, resolveCityOptions({ size: 'town', seed: 3 }), {
      temperature: 12,
      moisture: 0.5,
      biome: 'grassland'
    })
  )
  const church = plan.buildings.find((b) => b.use === 'church')
  assert.ok(church, 'town plan includes a church')
  assert.equal(church.parts[0].blank, undefined, 'church nave has windows')
  assert.equal(church.parts[1].blank, undefined, 'church tower has windows')

  const m = buildingGeometry(church, plan.center, {
    wall: [0.8, 0.78, 0.72],
    roof: [0.32, 0.34, 0.38],
    overhang: 0.45,
    parapet: 0
  })
  checkNormals(m.walls.attributes.normal, 'church walls')
  checkNormals(m.roofs.attributes.normal, 'church roofs')
  checkNormals(m.simpleWalls.attributes.normal, 'church simpleWalls')
  checkNormals(m.simpleRoofs.attributes.normal, 'church simpleRoofs')

  // Verify lancet window style flags (+16 nave / +32 tower) on windowed wall vertices.
  const facade = m.walls.attributes.facade
  let hasChurchStyle = false
  for (let i = 0; i < facade.length; i += 4) {
    if (facade[i] >= 16 && facade[i + 2] > 0) hasChurchStyle = true
  }
  assert.ok(hasChurchStyle, 'church walls carry lancet facade style codes')

  // Verify belfry louver wood, finial metal, and plaza paving parts exist in roofs batch.
  const rFacade = m.roofs.attributes.facade
  const seenParts = new Set<number>()
  for (let i = 0; i < rFacade.length; i += 4) seenParts.add(rFacade[i])
  assert.ok(seenParts.has(ROOF_PARTS.wood), 'church tower has wood belfry louvers')
  assert.ok(seenParts.has(ROOF_PARTS.metal), 'church spire has metal finial cross')
  assert.ok(seenParts.has(ROOF_PARTS.paving), 'church has paved stone forecourt apron')
})

test('detailGeometry builds detailed rooftop hardware and open railings within unit bounds', () => {
  for (const shape of DETAIL_SHAPES) {
    const g = detailGeometry(shape)
    assert.ok(g.count > 0, `${shape}: non-empty`)
    checkNormals(g.attributes.normal, `detail:${shape}`)
    const pos = g.attributes.position
    for (let i = 0; i < pos.length; i += 3) {
      assert.ok(pos[i] >= -0.5001 && pos[i] <= 0.5001, `${shape} x out of bounds: ${pos[i]}`)
      assert.ok(pos[i + 1] >= -0.0001 && pos[i + 1] <= 1.0001, `${shape} y out of bounds: ${pos[i + 1]}`)
      assert.ok(pos[i + 2] >= -0.5001 && pos[i + 2] <= 0.5001, `${shape} z out of bounds: ${pos[i + 2]}`)
    }
    if (['plant', 'tank', 'chimney', 'ac', 'antenna', 'railing'].includes(shape)) {
      // Bare single 4-sided box has 20 vertices (5 faces × 4); compound shapes must exceed that.
      assert.ok(g.count > 24, `${shape} should have compound multi-part geometry, got ${g.count} vertices`)
    }
  }
})

test('downtown/commercial buildings emit plaza apron paving and stilt houses skip it', () => {
  const ground = () => ({ height: 0, waterLevel: NaN })
  const town = runToEnd(
    planCity(ground, resolveCityOptions({ size: 'town', seed: 3 }), {
      temperature: 12,
      moisture: 0.5,
      biome: 'grassland'
    })
  )
  const downtown = town.buildings.find((b) => b.district === 'downtown' && !b.use)
  assert.ok(downtown, 'town has downtown building')
  const dm = buildingGeometry(downtown, town.center, {
    wall: [0.7, 0.7, 0.7],
    roof: [0.4, 0.4, 0.4],
    overhang: 0.45,
    parapet: 0.9
  })
  const df = dm.roofs.attributes.facade
  let hasPaving = false
  for (let i = 0; i < df.length; i += 4) if (df[i] === ROOF_PARTS.paving) hasPaving = true
  assert.ok(hasPaving, 'downtown building emits plaza apron paving')

  const wet = runToEnd(
    planCity(ground, resolveCityOptions({ size: 'village', seed: 3, architecture: 'wetland' }), {
      temperature: 22,
      moisture: 0.9,
      biome: 'wetland'
    })
  )
  const stiltHouse = wet.buildings.find((b) => b.stilts > 0)
  assert.ok(stiltHouse, 'wetland village has stilt house')
  const wm = buildingGeometry(stiltHouse, wet.center, {
    wall: [0.7, 0.6, 0.5],
    roof: [0.5, 0.5, 0.5],
    overhang: 0.7,
    parapet: 0
  })
  const wf = wm.roofs.attributes.facade
  let stiltHasPaving = false
  for (let i = 0; i < wf.length; i += 4) if (wf[i] === ROOF_PARTS.paving) stiltHasPaving = true
  assert.equal(stiltHasPaving, false, 'stilt house does not emit ground plaza paving')
})

test('facade and roof TSL materials construct with procedural normalNode bumps and nodes', () => {
  const uniforms = createCityUniforms()
  const weather = new BuildingWeather(4)
  const facadeMat = createFacadeMaterial(uniforms, weather)
  const roofMat = createRoofMaterial(uniforms, weather)
  const detailMat = createRoofMaterial(uniforms, null)
  for (const mat of [facadeMat, roofMat, detailMat]) {
    assert.ok(mat.colorNode, 'colorNode present')
    assert.ok(mat.roughnessNode, 'roughnessNode present')
    assert.ok(mat.metalnessNode, 'metalnessNode present')
    assert.ok(mat.emissiveNode, 'emissiveNode present')
    assert.ok(mat.normalNode, 'normalNode present for bump relief')
    assert.ok(mat.aoNode, 'aoNode present for contact and crevice AO')
  }
  weather.dispose()
  facadeMat.dispose()
  roofMat.dispose()
  detailMat.dispose()
})

test('city uniforms start in fair weather (no damage until weather is set)', () => {
  // Users that never apply weather (FarmlandTiles' fields) drew black holes: Vector4's default w (damage) is 1.
  const u = createCityUniforms()
  for (const w of [u.wallWeather, u.roofWeather, u.roadWeather]) assert.deepEqual(w.value.toArray(), [0, 0, 0, 0])
})
