import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createCityUniforms,
  DEFAULT_SIZE_CLASSES,
  planCity,
  resolveCityOptions,
  ROAD_MARKINGS,
  roadSurfaceLook,
  runToEnd,
  SETTLEMENT_SIZES
} from '../src/index.ts'
import { RoadGraph, type RoadType } from '../src/graph.ts'
import { createRoadMaterial } from '../src/road-material.ts'
import { ROAD_PARTS, roadGeometry } from '../src/road-mesh.ts'
import { Site } from '../src/site.ts'
import { DEFAULT_TERRAIN, gradeRoads, roadModifiers } from '../src/terrain.ts'

const CLASSES: readonly RoadType[] = ['primary', 'secondary', 'minor']

test('every road class gets its own markings', () => {
  assert.equal(new Set(CLASSES.map((t) => JSON.stringify(ROAD_MARKINGS[t]))).size, CLASSES.length)
  // Arterials: a double centre line and two lanes each way. Collectors: one dashed line, one lane. Local streets: bare edges.
  assert.equal(ROAD_MARKINGS.primary.centreLine, 'double')
  assert.equal(ROAD_MARKINGS.primary.lanes, 2)
  assert.ok(ROAD_MARKINGS.primary.laneLines && ROAD_MARKINGS.primary.edgeLines)
  assert.equal(ROAD_MARKINGS.secondary.centreLine, 'dashed')
  assert.equal(ROAD_MARKINGS.secondary.lanes, 1)
  assert.equal(ROAD_MARKINGS.secondary.laneLines, false)
  assert.equal(ROAD_MARKINGS.minor.centreLine, 'none')
  assert.equal(ROAD_MARKINGS.minor.lanes, 1)
  assert.equal(ROAD_MARKINGS.minor.edgeLines, false)
  for (const t of CLASSES) {
    assert.ok(ROAD_MARKINGS[t].lanes >= 1, `${t}: no lanes`)
    assert.ok(['none', 'dashed', 'solid', 'double'].includes(ROAD_MARKINGS[t].centreLine), `${t}: bad centre line`)
  }
})

test('markings are a material-wide paint switch, the styles come from the road class attribute', () => {
  const look = resolveCityOptions({}).roadLook
  assert.equal(roadSurfaceLook(look).markings, true)
  assert.equal(roadSurfaceLook({ ...look, markings: false }).markings, false)
  // One material draws every class, so it carries no material-wide centre line, lane or edge style.
  const s = roadSurfaceLook(look)
  assert.equal(s.centreLine, undefined)
  assert.equal(s.laneLines, undefined)
  assert.equal(s.edgeLines, undefined)
})

test('the road material builds with the per-class inputs', () => {
  const r = createRoadMaterial(createCityUniforms(), resolveCityOptions({}).roadLook)
  assert.equal(r.material.name, 'props/road-surface')
  r.dispose()
})

function assertValidRoadMesh(mesh: ReturnType<typeof roadGeometry>, label: string) {
  const { position, normal, uv, road } = mesh.attributes
  assert.ok(mesh.count > 0, `${label}: non-empty mesh`)
  assert.equal(position.length, mesh.count * 3, `${label}: position length`)
  assert.equal(normal.length, mesh.count * 3, `${label}: normal length`)
  assert.equal(uv.length, mesh.count * 2, `${label}: uv length`)
  assert.equal(road.length, mesh.count * 4, `${label}: road length`)
  for (const [name, arr] of [
    ['position', position],
    ['normal', normal],
    ['uv', uv],
    ['road', road]
  ] as const) {
    for (let i = 0; i < arr.length; i++) {
      assert.ok(Number.isFinite(arr[i]), `${label}: finite ${name}[${i}]`)
    }
  }
  assert.ok(mesh.index.length > 0 && mesh.index.length % 3 === 0, `${label}: triangle index count`)
  for (let i = 0; i < mesh.index.length; i++) {
    assert.ok(mesh.index[i] < mesh.count, `${label}: index in range`)
  }
  // The road material culls back faces: every surface shaded as facing up must be wound counter-clockwise seen from
  // above, or it vanishes and the ground below shows through (junction cores did).
  const part = (v: number) => road[v * 4 + 3]
  for (let i = 0; i < mesh.index.length; i += 3) {
    const [a, b, c] = [mesh.index[i], mesh.index[i + 1], mesh.index[i + 2]]
    if (normal[a * 3 + 1] < 0.9) continue
    const [ux, uz] = [position[b * 3] - position[a * 3], position[b * 3 + 2] - position[a * 3 + 2]]
    const [vx, vz] = [position[c * 3] - position[a * 3], position[c * 3 + 2] - position[a * 3 + 2]]
    const up = uz * vx - ux * vz
    // Slivers (doubled area under 1e-3 m²) are invisible either way and Float32 rounding can flip them.
    assert.ok(up > -1e-3, `${label}: upward ${part(a)}-part triangle ${i / 3} is wound facing down (culled)`)
  }
}

function collectParts(mesh: ReturnType<typeof roadGeometry>): Set<number> {
  const parts = new Set<number>()
  const road = mesh.attributes.road
  for (let i = 0; i < mesh.count; i++) parts.add(road[i * 4 + 3])
  return parts
}

test('roadGeometry emits curb-filleted corners, continuous sidewalks, crosswalks, and stop bars on 4-way asphalt intersections', () => {
  const g = new RoadGraph(40)
  const c = g.addNode(0, 0)
  const n = g.addNode(0, -60)
  const s = g.addNode(0, 60)
  const e = g.addNode(60, 0)
  const w = g.addNode(-60, 0)
  g.addEdge(c, n, 'primary', 10, 2.5)
  g.addEdge(c, s, 'primary', 10, 2.5)
  g.addEdge(c, e, 'secondary', 7.5, 2)
  g.addEdge(c, w, 'secondary', 7.5, 2)

  const site = Site.around(0, 0, 80, 4).fill(() => ({ height: 10, waterLevel: NaN }))
  const profiles = gradeRoads(g, site, DEFAULT_TERRAIN)
  const mesh = roadGeometry(g, profiles, [0, 0], (x, z) => site.height(x, z), {
    kerbHeight: 0.16,
    offset: DEFAULT_TERRAIN.roadOffset,
    deckThickness: 1.2,
    pierSpacing: 24
  })

  assertValidRoadMesh(mesh, '4-way junction')
  const parts = collectParts(mesh)
  assert.ok(parts.has(ROAD_PARTS.carriageway), 'carriageway part emitted')
  assert.ok(parts.has(ROAD_PARTS.sidewalk), 'sidewalk part emitted')
  assert.ok(parts.has(ROAD_PARTS.kerb), 'kerb part emitted')
  assert.ok(parts.has(ROAD_PARTS.junction), 'junction core part emitted')
  assert.ok(parts.has(5), 'crosswalk sub-part emitted')
  assert.ok(parts.has(6) || parts.has(7), 'stop-bar sub-part emitted')

  // Verify corner sidewalks occupy the rounded quadrant pockets outside the road widths
  // and adaptive outer kerb skirts drop below local ground so terrain slopes stay hidden.
  const pos = mesh.attributes.position
  const road = mesh.attributes.road
  let cornerSidewalkPts = 0
  let minKerbY = Infinity
  for (let i = 0; i < mesh.count; i++) {
    const x = pos[i * 3],
      y = pos[i * 3 + 1],
      z = pos[i * 3 + 2]
    const part = road[i * 4 + 3]
    if (
      part === ROAD_PARTS.sidewalk &&
      Math.abs(x) > 5.2 &&
      Math.abs(z) > 4.0 &&
      Math.abs(x) < 18 &&
      Math.abs(z) < 18
    ) {
      cornerSidewalkPts++
    }
    if (part === ROAD_PARTS.kerb) minKerbY = Math.min(minKerbY, y)
  }
  assert.ok(cornerSidewalkPts >= 12, `continuous filleted corner sidewalk points (${cornerSidewalkPts})`)
  assert.ok(minKerbY <= 9.5, `adaptive curb skirt drops below ground (${minKerbY})`)
})

test('roadGeometry handles tight short arms gracefully and omits crosswalks on rural/degree-2 roads', () => {
  // Tight urban Y-junction with a short 8 m arm
  const tight = new RoadGraph(20)
  const c = tight.addNode(0, 0)
  const shortArm = tight.addNode(8, 0)
  const diagA = tight.addNode(-30, 22)
  const diagB = tight.addNode(-30, -22)
  tight.addEdge(c, shortArm, 'primary', 10, 2.5)
  tight.addEdge(c, diagA, 'secondary', 7.5, 2)
  tight.addEdge(c, diagB, 'minor', 6, 1.5)
  const flatSite = Site.around(0, 0, 50, 4).fill(() => ({ height: 0, waterLevel: NaN }))
  const tightMesh = roadGeometry(tight, gradeRoads(tight, flatSite, DEFAULT_TERRAIN), [0, 0], () => 0, {
    kerbHeight: 0.16,
    offset: DEFAULT_TERRAIN.roadOffset,
    deckThickness: 1.2,
    pierSpacing: 24
  })
  assertValidRoadMesh(tightMesh, 'short-arm Y-junction')

  // Degree-2 rural gravel bend on sloped terrain: no crosswalks/stop bars, verge skirts reach down to low ground
  const rural = new RoadGraph(40)
  const r0 = rural.addNode(-40, 0)
  const r1 = rural.addNode(0, 0)
  const r2 = rural.addNode(40, 15)
  const e0 = rural.addEdge(r0, r1, 'minor', 5.5, 0)
  const e1 = rural.addEdge(r1, r2, 'minor', 5.5, 0)
  rural.edges[e0].surface = 'gravel'
  rural.edges[e1].surface = 'gravel'
  const slopeFn = (x: number, z: number) => 5 - Math.min(3, Math.abs(z) * 0.25 + Math.abs(x) * 0.01)
  const ruralSite = Site.around(0, 0, 60, 4).fill((x, z) => ({ height: slopeFn(x, z), waterLevel: NaN }))
  const ruralMesh = roadGeometry(rural, gradeRoads(rural, ruralSite, DEFAULT_TERRAIN), [0, 0], slopeFn, {
    kerbHeight: 0.16,
    offset: DEFAULT_TERRAIN.roadOffset,
    deckThickness: 1.2,
    pierSpacing: 24
  })
  assertValidRoadMesh(ruralMesh, 'rural gravel bend')
  const parts = collectParts(ruralMesh)
  assert.ok(!parts.has(5) && !parts.has(6) && !parts.has(7), 'no crosswalks or stop bars on rural gravel bends')
  assert.ok(!parts.has(ROAD_PARTS.kerb), 'rural road omits urban kerb part')
  const ruralPos = ruralMesh.attributes.position
  const ruralUv = ruralMesh.attributes.uv
  let minRuralSkirtY = Infinity
  for (let i = 0; i < ruralMesh.count; i++) {
    if (Math.abs(ruralUv[i * 2]) > 2.8) minRuralSkirtY = Math.min(minRuralSkirtY, ruralPos[i * 3 + 1])
  }
  assert.ok(minRuralSkirtY < 2.2, `adaptive rural verge skirt drops into slope (${minRuralSkirtY})`)
})

test('gradeRoads and roadModifiers clear bridge riverbanks and recess roadbeds across all 6 settlement sizes', () => {
  // Bridge crossing a steep riverbank valley
  const bg = new RoadGraph(40)
  const ba = bg.addNode(-32, 0)
  const bb = bg.addNode(32, 0)
  bg.addEdge(ba, bb, 'primary', 10, 2, true)
  const riverSite = Site.around(0, 0, 50, 2).fill((x) => {
    if (Math.abs(x) < 16) return { height: -2, waterLevel: 4 }
    return { height: 7.5, waterLevel: NaN }
  })
  const bProfiles = gradeRoads(bg, riverSite, DEFAULT_TERRAIN)
  for (const pt of bProfiles[0].points) {
    if (!riverSite.wet(pt[0], pt[2])) {
      assert.ok(pt[1] >= riverSite.height(pt[0], pt[2]), `bridge clears dry bank at x=${pt[0]}`)
    }
    assert.ok(
      pt[1] >= 4 + DEFAULT_TERRAIN.bridgeClearance * 0.85,
      `bridge deck remains elevated across span at x=${pt[0]}`
    )
  }

  // Verify every settlement size grades cleanly, emits ordered recessed flatteners, and produces valid road meshes
  const worldGround = (x: number, z: number) => ({
    height: Math.sin(x / 300) * 16 + Math.cos(z / 410) * 10,
    waterLevel: Math.abs(x - 250) < 22 ? -4 : NaN
  })
  for (const size of SETTLEMENT_SIZES) {
    const o = resolveCityOptions({ size, seed: 3, radius: DEFAULT_SIZE_CLASSES[size].radius[0] })
    const p = runToEnd(
      planCity(worldGround, o, {
        temperature: 12,
        moisture: 0.5,
        biome: 'grassland'
      })
    )
    const mods = roadModifiers(p.graph, p.profiles, (x, z, y) => [x, 0, z, y], o.terrain)
    let prevW = 0
    for (const m of mods) {
      assert.ok(m.width >= prevW - 1e-6, `${size}: narrower roads precede wider roads`)
      prevW = m.width
    }
    if (p.graph.edges.length > 0) {
      const mesh = roadGeometry(p.graph, p.profiles, [0, 0], (x, z) => p.site.height(x, z), {
        kerbHeight: o.roadLook.kerbHeight,
        offset: o.terrain.roadOffset,
        deckThickness: 1.2,
        pierSpacing: 24
      })
      assertValidRoadMesh(mesh, `${size} road mesh`)
    }
  }
})
