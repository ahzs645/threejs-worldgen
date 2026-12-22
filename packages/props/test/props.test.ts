import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DynamicDrawUsage, Matrix4, type MeshStandardNodeMaterial, Quaternion, Vector3 } from 'three/webgpu'
import { float, normalView, time } from 'three/tsl'
import { World, createSample } from 'threejs-biomes'
import {
  buildProp,
  bump,
  catenaryParameter,
  catenaryPoints,
  CENTRE_LINES,
  createPropMaterial,
  createPropUniforms,
  decorateRoads,
  DEFAULT_PROPS,
  DEFAULT_ROAD_SURFACE,
  planPowerLine,
  propAssets,
  PROP_KIND_IDS,
  PROP_KINDS,
  PROP_MATERIALS,
  Props,
  resolvePropsOptions,
  RoadPath,
  roadRibbon,
  ROAD_PART,
  RoadSurface,
  SHAPES,
  shapeData,
  type PropPlacement,
  type RoadNetworkLike
} from '../src/index.ts'

const world = new World({ seed: 7 })
const C = [-3000, 2000] as const

// A small town: a primary avenue (x) crossed by a minor street (z), and a rural dirt road leaving east.
const net: RoadNetworkLike = {
  nodes: [
    { x: C[0], z: C[1] },
    { x: C[0] - 160, z: C[1] },
    { x: C[0] + 160, z: C[1] },
    { x: C[0], z: C[1] - 140 },
    { x: C[0], z: C[1] + 140 },
    { x: C[0] + 400, z: C[1] + 60 },
    { x: C[0] + 650, z: C[1] - 20 }
  ],
  edges: [
    { a: 0, b: 1, type: 'primary', width: 10, sidewalk: 3, surface: 'asphalt' },
    { a: 0, b: 2, type: 'primary', width: 10, sidewalk: 3, surface: 'asphalt' },
    { a: 0, b: 3, type: 'minor', width: 7, sidewalk: 2, surface: 'asphalt' },
    { a: 0, b: 4, type: 'minor', width: 7, sidewalk: 2, surface: 'asphalt' },
    { a: 2, b: 5, type: 'minor', width: 5, sidewalk: 0, surface: 'dirt' },
    { a: 5, b: 6, type: 'minor', width: 5, sidewalk: 0, surface: 'dirt' }
  ]
}

function distToEdge(x: number, z: number, e: RoadNetworkLike['edges'][number]) {
  const a = net.nodes[e.a],
    b = net.nodes[e.b]
  const dx = b.x - a.x,
    dz = b.z - a.z
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)))
  return Math.hypot(a.x + dx * t - x, a.z + dz * t - z)
}

test('shapes: finite, indices in range, unit normals, outward-facing triangles, inside the unit box', () => {
  for (const id of SHAPES) {
    const m = shapeData(id)
    const nv = m.position.length / 3
    for (const v of [...m.position, ...m.normal, ...m.uv]) assert.ok(Number.isFinite(v), `${id}: non-finite`)
    for (const i of m.index) assert.ok(i < nv, `${id}: index out of range`)
    for (let i = 0; i < nv; i++) {
      assert.ok(
        Math.abs(Math.hypot(m.normal[i * 3], m.normal[i * 3 + 1], m.normal[i * 3 + 2]) - 1) < 1e-4,
        `${id}: normal length`
      )
      assert.ok(
        Math.abs(m.position[i * 3]) <= 0.5 + 1e-6 && Math.abs(m.position[i * 3 + 2]) <= 0.5 + 1e-6,
        `${id}: outside x/z`
      )
      assert.ok(m.position[i * 3 + 1] >= -1e-6 && m.position[i * 3 + 1] <= 1 + 1e-6, `${id}: outside y`)
    }
    let bad = 0
    for (let t = 0; t < m.index.length; t += 3) {
      const [a, b, c] = [m.index[t], m.index[t + 1], m.index[t + 2]]
      const p = (k: number) => new Vector3(m.position[k * 3], m.position[k * 3 + 1], m.position[k * 3 + 2])
      const fn = p(b)
        .sub(p(a))
        .cross(p(c).sub(p(a)))
      if (fn.lengthSq() < 1e-12) continue
      const vn = new Vector3(
        m.normal[a * 3] + m.normal[b * 3] + m.normal[c * 3],
        m.normal[a * 3 + 1] + m.normal[b * 3 + 1] + m.normal[c * 3 + 1],
        m.normal[a * 3 + 2] + m.normal[b * 3 + 2] + m.normal[c * 3 + 2]
      )
      if (fn.dot(vn) <= 0) bad++
    }
    assert.equal(bad, 0, `${id}: ${bad} triangles wound against their normals`)
  }
})

test('every kind and variant builds valid, seeded parts', () => {
  for (const kind of PROP_KIND_IDS) {
    for (const variant of PROP_KINDS[kind].variants) {
      const a = buildProp({ kind, seed: 42, variant })
      assert.ok(a.parts.length > 0, `${kind}/${variant}: no parts`)
      assert.deepEqual(buildProp({ kind, seed: 42, variant }), a, `${kind}/${variant}: not deterministic`)
      for (const p of a.parts) {
        for (const v of [...p.p, ...p.q, ...p.s, ...p.color])
          assert.ok(Number.isFinite(v), `${kind}/${variant}: non-finite part`)
        assert.ok(
          p.s.every((s) => s > 0),
          `${kind}/${variant}: non-positive size`
        )
        assert.ok(Math.abs(Math.hypot(...p.q) - 1) < 1e-9, `${kind}/${variant}: quaternion not unit`)
        assert.ok(p.color.every((c) => c >= 0 && c <= 1))
      }
    }
  }
  const seeds = new Set(
    Array.from({ length: 12 }, (_, i) =>
      JSON.stringify(buildProp({ kind: 'mailbox-us', seed: i }).parts.map((p) => p.color))
    )
  )
  assert.ok(seeds.size > 2, 'seeds should vary colours')
  assert.equal(buildProp({ kind: 'power-pole', seed: 1 }).attach.length, 3)
  assert.equal(buildProp({ kind: 'pylon', seed: 1 }).attach.length, 5)
})

test('catenary: endpoints exact, sag exact at midspan, symmetric, below the chord', () => {
  const a = [0, 10, 0],
    b = [100, 10, 0]
  for (const sag of [0.5, 2.5, 10, 40]) {
    const pts = catenaryPoints(a, b, sag, 20)
    assert.deepEqual([...pts.slice(0, 3)], a)
    assert.deepEqual([...pts.slice(-3)], b)
    assert.ok(Math.abs(10 - pts[10 * 3 + 1] - sag) < 1e-3 * Math.max(1, sag), `sag ${sag}: got ${10 - pts[31]}`)
    for (let i = 0; i <= 20; i++) {
      assert.ok(Math.abs(pts[i * 3 + 1] - pts[(20 - i) * 3 + 1]) < 1e-4, 'not symmetric')
      assert.ok(pts[i * 3 + 1] <= 10 + 1e-6, 'above the chord')
      if (i > 0 && i <= 10) assert.ok(pts[i * 3 + 1] < pts[(i - 1) * 3 + 1], 'not falling to midspan')
    }
  }
  // A catenary is steeper near the supports than a parabola of the same sag would be at large sag.
  const k = catenaryParameter(100, 40)
  assert.ok(Math.abs(k * (Math.cosh(50 / k) - 1) - 40) < 1e-6)
  // Inclined span: still exact at the ends; no sag = a straight line.
  const inc = catenaryPoints([0, 0, 0], [30, 12, 40], 1.2, 8)
  assert.ok(Math.abs(inc[8 * 3 + 1] - 12) < 1e-5 && Math.abs(inc[8 * 3 + 2] - 40) < 1e-5)
  const straight = catenaryPoints([0, 0, 0], [10, 5, 0], 0, 4)
  for (let i = 0; i <= 4; i++) assert.ok(Math.abs(straight[i * 3 + 1] - i * 1.25) < 1e-6)
})

test('road ribbon: valid mesh, carriageway faces up and stays above the ground', () => {
  const pts: [number, number][] = [
    [C[0], C[1]],
    [C[0] + 60, C[1] + 20],
    [C[0] + 140, C[1] + 5]
  ]
  for (const sidewalk of [0, 2]) {
    const d = roadRibbon(pts, { width: 6, sidewalk }, world.height)
    const nv = d.position.length / 3
    assert.ok(nv > 0 && d.index.length % 3 === 0)
    for (const v of d.position) assert.ok(Number.isFinite(v))
    for (const i of d.index) assert.ok(i < nv)
    assert.ok(Math.abs(d.length - (Math.hypot(60, 20) + Math.hypot(80, 15))) < 1e-6)
    for (let i = 0; i < nv; i++) {
      if (d.part[i] !== ROAD_PART.carriageway) continue
      assert.ok(d.normal[i * 3 + 1] > (Math.abs(d.uv[i * 2]) < 3 - 1e-6 ? 0.5 : 0), 'carriageway or verge facing down')
      if (Math.abs(d.uv[i * 2]) >= 3 - 1e-6) continue
      const x = d.position[i * 3],
        y = d.position[i * 3 + 1],
        z = d.position[i * 3 + 2]
      assert.ok(y >= world.height(x, z) - 0.05, 'carriageway under the ground')
    }
    if (sidewalk) assert.ok(d.part.includes(ROAD_PART.sidewalk) && d.part.includes(ROAD_PART.curb))
  }
})

test('decorateRoads: deterministic, off the carriageway, out of water, the right props in the right places', () => {
  const place = () => decorateRoads(net, world, { seed: 3 })
  const a = place()
  assert.deepEqual(place(), a)
  assert.notDeepEqual(decorateRoads(net, world, { seed: 4 }), a)
  const count = (k: string) => a.filter((p) => p.kind === k).length
  for (const k of ['street-light', 'hydrant', 'traffic-light', 'power-pole', 'bin']) assert.ok(count(k) > 0, `no ${k}`)
  const s = createSample()
  const urban = net.edges.filter((e) => e.sidewalk > 0),
    rural = net.edges.filter((e) => e.sidewalk === 0)
  for (const p of a) {
    world.sample(p.x, p.z, s)
    assert.ok(!(s.waterLevel > s.elevation), `${p.kind} in water`)
    for (const e of net.edges) assert.ok(distToEdge(p.x, p.z, e) > e.width / 2 + 0.2, `${p.kind} on the carriageway`)
    const nearUrban = Math.min(...urban.map((e) => distToEdge(p.x, p.z, e) - e.width / 2 - e.sidewalk))
    const nearRural = Math.min(...rural.map((e) => distToEdge(p.x, p.z, e) - e.width / 2))
    if (p.kind === 'hydrant' || p.kind === 'bin' || p.kind === 'bench' || p.kind === 'street-light')
      assert.ok(nearUrban <= 0.01, `${p.kind} off the sidewalk`)
    if (p.kind === 'power-pole') assert.ok(nearRural < 6 && nearUrban > 0, 'power pole away from the rural road')
    if (p.kind === 'traffic-light')
      assert.ok(Math.hypot(p.x - C[0], p.z - C[1]) < 25, 'traffic light away from the junction')
    assert.ok(Math.abs(p.y - world.height(p.x, p.z)) < 3, `${p.kind} floating or buried`)
  }
  // Props never overlap.
  for (let i = 0; i < a.length; i++)
    for (let j = i + 1; j < a.length; j++) {
      if (a[i].kind === 'hay-bale' || a[j].kind === 'hay-bale') continue
      assert.ok(Math.hypot(a[i].x - a[j].x, a[i].z - a[j].z) > 0.3, `${a[i].kind} on ${a[j].kind}`)
    }
  // Power poles: one line along the rural run, roughly evenly spaced.
  const poles = a.filter((p) => p.kind === 'power-pole')
  assert.equal(new Set(poles.map((p) => p.line)).size, 1)
  for (let i = 1; i < poles.length; i++) {
    const d = Math.hypot(poles[i].x - poles[i - 1].x, poles[i].z - poles[i - 1].z)
    assert.ok(d > 25 && d < 100, `pole spacing ${d.toFixed(1)}`)
  }
  // Mailboxes go to lot frontages when lots are given.
  const lots = [
    { district: 'residential', building: 0, frontage: { x: C[0] + 300, z: C[1] + 38, nx: 0, nz: 1, edge: 4 } }
  ]
  const withLots = decorateRoads(net, world, { seed: 3 }, { lots })
  const box = withLots.find((p) => p.kind === 'mailbox-us')
  assert.ok(box && Math.hypot(box.x - (C[0] + 300), box.z - (C[1] + 38)) < 40, 'mailbox not at the lot')
})

test('planPowerLine: evenly spaced pylons on one line, turned across it, never in water', () => {
  const line = planPowerLine(
    [
      [C[0] - 600, C[1] - 400],
      [C[0] + 600, C[1] + 300]
    ],
    world,
    { seed: 2, spacing: 250 }
  )
  assert.deepEqual(
    planPowerLine(
      [
        [C[0] - 600, C[1] - 400],
        [C[0] + 600, C[1] + 300]
      ],
      world,
      { seed: 2, spacing: 250 }
    ),
    line
  )
  assert.ok(line.length >= 5)
  assert.equal(new Set(line.map((p) => p.line)).size, 1)
  const s = createSample()
  for (const p of line) {
    world.sample(p.x, p.z, s)
    assert.ok(!(s.waterLevel > s.elevation))
    assert.ok(Math.abs(Math.sin(p.yaw) - 1200 / Math.hypot(1200, 700)) < 1e-6, 'pylon not along the line')
  }
})

test('Props: one instanced mesh per (shape, material), cables per span, damage leans, states reach the shader attribute', () => {
  const placements: PropPlacement[] = [
    { kind: 'power-pole', x: 0, y: 0, z: 0, yaw: 0, seed: 1, line: 1 },
    { kind: 'power-pole', x: 0, y: 0, z: 40, yaw: 0, seed: 2, line: 1 },
    { kind: 'power-pole', x: 0, y: 0, z: 80, yaw: 0, seed: 3, line: 1 },
    { kind: 'street-light', x: 5, y: 0, z: 0, yaw: 0, seed: 4 },
    { kind: 'fence', x: 9, y: 0, z: 0, yaw: 0, seed: 5, variant: 'adobe', length: 3 }
  ]
  const props = new Props({ placements, cables: { segments: 6 } })
  const keys = [...props.meshes.keys()]
  assert.equal(new Set(keys).size, keys.length)
  const parts = placements.reduce((n, p) => n + buildProp(p).parts.length, 0)
  const instanced = [...props.meshes.entries()].filter(([k]) => k !== 'cables').reduce((n, [, m]) => n + m.count, 0)
  assert.equal(instanced, parts)
  assert.equal(props.meshes.get('cables')!.count, 2 * 3 * 6)
  for (const m of props.meshes.values()) {
    assert.ok(!Array.isArray(m.material), 'multi-material mesh')
    assert.equal(m.instanceColor, null, 'instanceColor tints snow')
    assert.ok(m.geometry.getAttribute('aTint') && m.geometry.getAttribute('aStates'))
    // three re-uploads dynamic attributes every frame; matrices only change on update().
    assert.notEqual(m.instanceMatrix.usage, DynamicDrawUsage, `${m.name} matrices re-upload every frame`)
  }
  // The middle pole's top before and after full damage.
  const poleTop = () => {
    const pole = props.meshes.get('cylinder|wood')!
    const m = new Matrix4().fromArray(pole.instanceMatrix.array as Float32Array, 16)
    const p = new Vector3(),
      q = new Quaternion(),
      s = new Vector3()
    m.decompose(p, q, s)
    return new Vector3(0, 1, 0).applyQuaternion(q)
  }
  assert.ok(poleTop().y > 0.9999)
  const matrices = () => props.meshes.get('cylinder|wood')?.instanceMatrix.version ?? -1
  const version = matrices()
  props.update()
  assert.equal(matrices(), version, 'unchanged props re-upload')
  props.states.set(1, { damage: 1, snow: 0.5 })
  props.update()
  assert.ok(matrices() > version, 'changed props not re-uploaded')
  assert.ok(Math.acos(poleTop().y) > 0.3, 'damaged pole does not lean')
  const st = props.meshes.get('cylinder|wood')!.geometry.getAttribute('aStates').array
  assert.equal(st[4 + 3], 1)
  assert.equal(st[4 + 1], 0.5)
  props.set({ placements: placements.slice(3) })
  assert.equal(props.meshes.has('cables'), false)
  assert.equal(props.states.count, 2)
  props.dispose()
})

test('propAssets: unique ids, valid rules, every kind and fence style covered', () => {
  const defs = propAssets()
  assert.equal(new Set(defs.map((d) => d.id)).size, defs.length)
  for (const kind of PROP_KIND_IDS) assert.ok(defs.some((d) => d.id === `props/${kind}`))
  for (const s of ['picket', 'rail', 'adobe', 'stone'])
    assert.ok(defs.find((d) => d.id === `props/fence-${s}`)!.placement.biomes!.length > 0)
  const ids = new Set(world.options.biomes.map((b) => b.id))
  for (const d of defs) {
    for (const b of d.placement.biomes ?? []) assert.ok(ids.has(b), `${d.id}: unknown biome ${b}`)
    if (d.placement.slope) assert.ok(d.placement.slope[0] <= d.placement.slope[1])
    assert.equal(d.package, 'threejs-props')
  }
  assert.ok(defs.find((d) => d.id === 'props/fence-adobe')!.placement.biomes!.includes('desert'))
  assert.ok(defs.find((d) => d.id === 'props/hay-bale')!.placement.biomes!.includes('grassland'))
})

test('RoadSurface: marking options reach the uniforms, per-edge inputs override them', () => {
  const r = new RoadSurface()
  assert.equal(r.uniforms.markings.value, 1)
  assert.equal(r.uniforms.centre.value, CENTRE_LINES.indexOf('dashed'))
  r.set({ markings: false, centreLine: 'double', lanes: 2.4, laneLines: false, edgeLines: false })
  assert.equal(r.uniforms.markings.value, 0, 'markings not painted off')
  assert.equal(r.uniforms.centre.value, 3, 'double centre line not selected')
  assert.equal(r.uniforms.lanes.value, 2, 'lanes not rounded')
  assert.equal(r.uniforms.laneLines.value, 0)
  assert.equal(r.uniforms.edgeLines.value, 0)
  r.reset()
  assert.equal(r.uniforms.markings.value, 1)
  r.dispose()

  // Per-edge inputs (here the same values a road mesh attribute would give) replace the uniforms in the shader.
  assert.equal(CENTRE_LINES.length, 4)
  const edge = new RoadSurface(
    { lanes: 1, centreLine: 'none' },
    {
      lanes: float(2),
      centreLine: float(CENTRE_LINES.indexOf('double')),
      laneLines: float(1),
      edgeLines: float(0)
    }
  )
  assert.equal(edge.material.name, 'props/road-surface')
  assert.equal(edge.uniforms.lanes.value, 1, 'the look is still the fallback')
  assert.equal(edge.uniforms.centre.value, 0)
  edge.dispose()
})

test('cables: segments >= 16 by default and castShadow stays false', () => {
  assert.ok(DEFAULT_PROPS.cables.segments >= 16, `expected segments >= 16, got ${DEFAULT_PROPS.cables.segments}`)
  const placements: PropPlacement[] = [
    { kind: 'power-pole', x: 0, y: 0, z: 0, yaw: 0, seed: 1, line: 1 },
    { kind: 'power-pole', x: 0, y: 0, z: 40, yaw: 0, seed: 2, line: 1 }
  ]
  const props = new Props({ placements, castShadow: true })
  const cables = props.meshes.get('cables')
  assert.ok(cables)
  assert.equal(cables.count, 3 * DEFAULT_PROPS.cables.segments)
  assert.equal(cables.castShadow, false)
  assert.equal(props.meshes.get('cylinder|wood')?.castShadow, true)
  props.set({ castShadow: true })
  assert.equal(cables.castShadow, false, 'set({ castShadow: true }) must keep cable shadows disabled')
  props.dispose()
})

test('createPropMaterial: bump normals, dielectric glass, and cable snow attenuation', () => {
  const uniforms = createPropUniforms()
  const ctx = { uniforms, night: uniforms.night, time }
  const baseScalar = (node: unknown): number | undefined => {
    let cur = node as Record<string, unknown> | undefined
    while (cur && typeof cur === 'object') {
      if ('value' in cur && typeof cur.value === 'number') return cur.value
      cur = (cur.aNode ?? cur.node ?? cur.xNode) as Record<string, unknown> | undefined
    }
    return undefined
  }
  const hasConst = (root: unknown, target: number): boolean => {
    const seen = new Set<unknown>()
    const stack = [root]
    while (stack.length) {
      const cur = stack.pop()
      if (!cur || typeof cur !== 'object' || seen.has(cur)) continue
      seen.add(cur)
      if ('value' in cur && cur.value === target) return true
      for (const v of Object.values(cur)) stack.push(v)
    }
    return false
  }
  for (const id of ['wood', 'stone', 'hay', 'concrete', 'steel', 'adobe', 'paint', 'glass'] as const) {
    const mat = createPropMaterial(id, ctx)
    assert.equal(mat.name, `props/${id}`)
    assert.ok(mat.normalNode, `${id} should set normalNode bump relief`)
    if (id === 'glass') {
      const mVal = baseScalar(mat.metalnessNode)
      const rVal = baseScalar(mat.roughnessNode)
      assert.equal(mVal, 0.05, `glass metalness should be dielectric (0.05), got ${mVal}`)
      assert.ok(rVal !== undefined && rVal <= 0.1, `glass roughness should be low, got ${rVal}`)
    }
    mat.dispose()
  }
  const cable = createPropMaterial('cable', ctx)
  assert.ok(hasConst(cable.colorNode, 0.25), 'cable snow should attenuate by 0.25')
  cable.dispose()
  for (const id of PROP_MATERIALS) {
    const mat = createPropMaterial(id, ctx)
    assert.ok(mat.colorNode && mat.normalNode)
    mat.dispose()
  }
  assert.ok(bump(normalView, float(0)))
})

test('RoadSurface & RoadPath: bump normalNode, crosswalk and stopBar uniforms/context', () => {
  assert.equal(DEFAULT_ROAD_SURFACE.crosswalk, false)
  assert.equal(DEFAULT_ROAD_SURFACE.stopBar, false)
  const r = new RoadSurface({ crosswalk: true, stopBar: true })
  assert.ok(r.material.normalNode, 'RoadSurface should compute bump normalNode')
  assert.equal(r.uniforms.crosswalk.value, 1)
  assert.equal(r.uniforms.stopBar.value, 1)
  r.set({ crosswalk: false, stopBar: false })
  assert.equal(r.uniforms.crosswalk.value, 0)
  assert.equal(r.uniforms.stopBar.value, 0)
  r.set({ crosswalk: true })
  r.reset()
  assert.equal(r.uniforms.crosswalk.value, 0)
  assert.equal(r.uniforms.stopBar.value, 0)
  r.dispose()

  const path = new RoadPath({
    points: [
      [0, 0],
      [0, 40]
    ],
    width: 10,
    surface: { crosswalk: true, stopBar: true },
    part: float(ROAD_PART.junction)
  })
  assert.equal(path.surface.uniforms.crosswalk.value, 1)
  assert.equal(path.surface.uniforms.stopBar.value, 1)
  path.dispose()
})

test('ticket 01 photoreal street props: signal state, visors, stop border/text, hydrant nuts, lamp/bench/bin/bus-stop/fence details', () => {
  // R38: Traffic light has exactly ONE lit lens per head (1 for post, 2 matching for mast), visors, and base bolts.
  for (const seed of [1, 2, 3, 7, 15]) {
    const post = buildProp({ kind: 'traffic-light', variant: 'post', seed })
    const postLit = post.parts.filter((p) => p.glow && p.glow[0] > 0)
    const postUnlit = post.parts.filter((p) => p.shape === 'dome' && p.material === 'glass' && !p.glow)
    assert.equal(postLit.length, 1, `post seed ${seed}: expected 1 lit lens, got ${postLit.length}`)
    assert.equal(postLit[0].shape, 'dome', `post seed ${seed}: lit lens should be domed lens geometry`)
    assert.equal(postUnlit.length, 2, `post seed ${seed}: expected 2 unlit dark glass lenses`)
    assert.equal(post.parts.filter((p) => p.shape === 'visor').length, 3, 'post missing 3 visors')
    assert.ok(
      post.parts.some((p) => p.shape === 'cylinder6'),
      'post missing anchor bolts'
    )

    const mast = buildProp({ kind: 'traffic-light', variant: 'mast', seed })
    const mastLit = mast.parts.filter((p) => p.glow && p.glow[0] > 0)
    assert.equal(mastLit.length, 2, `mast seed ${seed}: expected 2 lit lenses (1 per head), got ${mastLit.length}`)
    assert.equal(mastLit[0].glow![0], mastLit[1].glow![0], 'mast heads should share active signal state')
    assert.equal(mast.parts.filter((p) => p.shape === 'visor').length, 6, 'mast missing 6 visors')
  }

  // R39: Stop sign has U-channel post, inset white border ring8 proud of red face, and raised geometric STOP lettering.
  const stop = buildProp({ kind: 'sign', variant: 'stop', seed: 1 })
  assert.ok(
    stop.parts.some((p) => p.shape === 'u-channel'),
    'stop sign missing U-channel post'
  )
  const border = stop.parts.find((p) => p.shape === 'ring8')
  const redOct = stop.parts.find((p) => p.shape === 'cylinder8' && p.material === 'paint')
  assert.ok(border && redOct, 'stop sign missing border or red octagon')
  assert.ok(border.p[2] > redOct.p[2], 'stop sign white border must sit in front of red face')
  const textBoxes = stop.parts.filter((p) => p.shape === 'box' && p.material === 'paint' && p.p[2] > redOct.p[2])
  assert.ok(textBoxes.length >= 12, `stop sign missing STOP lettering strokes (got ${textBoxes.length})`)

  // R40: Hydrant has smooth dome bonnet, pentagonal nuts (top + 3 nozzles), hex flange bolts, and retaining chains.
  const hydrant = buildProp({ kind: 'hydrant', variant: 'us', seed: 1 })
  assert.ok(
    hydrant.parts.some((p) => p.shape === 'dome'),
    'hydrant missing smooth dome bonnet'
  )
  assert.equal(hydrant.parts.filter((p) => p.shape === 'cylinder5').length, 4, 'hydrant needs 4 pentagonal nuts')
  assert.ok(
    hydrant.parts.filter((p) => p.shape === 'cylinder6').length >= 14,
    'hydrant needs base + bonnet flange bolts'
  )

  // R41: Street lamp has tapered pole, anchor bolts, cooling fins, photocell, and prismatic glass refractor.
  const lamp = buildProp({ kind: 'street-light', variant: 'cobra', seed: 2 })
  assert.ok(
    lamp.parts.some((p) => p.shape === 'taper'),
    'street lamp missing tapered pole'
  )
  assert.ok(
    lamp.parts.some((p) => p.shape === 'cylinder6'),
    'street lamp missing base anchor bolts'
  )
  assert.ok(
    lamp.parts.some((p) => p.material === 'glass'),
    'street lamp missing glass refractor'
  )

  // R42: Mailbox has arched barrel, door pull handle, red flag, and post brace.
  const mb = buildProp({ kind: 'mailbox-us', variant: 'post', seed: 1 })
  assert.ok(mb.parts.filter((p) => p.shape === 'arch').length >= 2, 'mailbox missing body + front door arch')
  assert.ok(
    mb.parts.some((p) => p.color[0] > 0.65 && p.color[1] < 0.25),
    'mailbox missing red outgoing flag'
  )

  // R43: Bench has bevelled wood slats and steel carriage bolts.
  const bench = buildProp({ kind: 'bench', variant: 'wood', seed: 1 })
  assert.ok(
    bench.parts.filter((p) => p.shape === 'bevel-box' && p.material === 'wood').length >= 9,
    'bench missing bevelled slats'
  )
  assert.ok(
    bench.parts.some((p) => p.shape === 'cylinder8' && p.material === 'steel'),
    'bench missing carriage bolts'
  )

  // R44: Metal bin has hooded rain dome, slatted body, and interior liner.
  const bin = buildProp({ kind: 'bin', variant: 'metal', seed: 1 })
  assert.ok(
    bin.parts.some((p) => p.shape === 'dome'),
    'bin missing hooded rain dome'
  )
  assert.ok(bin.parts.filter((p) => p.shape === 'bevel-box').length >= 16, 'bin missing slatted body')

  // R45: Bus stop has glass panels, route sign lettering, and slatted shelter bench.
  const bus = buildProp({ kind: 'bus-stop', variant: 'shelter', seed: 1 })
  assert.ok(bus.parts.filter((p) => p.material === 'glass').length >= 5, 'bus stop missing glass panels')
  assert.ok(
    bus.parts.some((p) => p.material === 'wood'),
    'bus stop missing slatted bench'
  )

  // R46: Picket fence uses dog-eared pickets and weathered organic variation; rail fence has per-rail variation.
  const picketFence = buildProp({ kind: 'fence', variant: 'picket', seed: 4, length: 3 })
  assert.ok(
    picketFence.parts.filter((p) => p.shape === 'picket').length >= 15,
    'picket fence missing dog-eared pickets'
  )
  const railFence = buildProp({ kind: 'fence', variant: 'rail', seed: 3, length: 3 })
  const railCols = new Set(railFence.parts.filter((p) => p.material === 'wood').map((p) => p.color.join(',')))
  assert.ok(railCols.size >= 4, 'rail fence should vary wood tint across posts and rails')
})

test('ticket 02 street-clutter props: all new kinds, variants, transformer pole, and Props instancing', () => {
  const expectedNewKinds = [
    'storm-drain',
    'manhole',
    'street-name-sign',
    'speed-limit-sign',
    'curbside-bin',
    'hedge-block',
    'garden-bed'
  ] as const
  for (const kind of expectedNewKinds) {
    assert.ok(PROP_KIND_IDS.includes(kind), `missing kind ${kind}`)
    const info = PROP_KINDS[kind]
    assert.ok(info.variants.length >= 2, `${kind} should have at least 2 variants`)
    const variantShapes = new Set(
      info.variants.map((v) => JSON.stringify(buildProp({ kind, variant: v, seed: 5 }).parts.length))
    )
    assert.ok(variantShapes.size >= 1)
    for (const variant of info.variants) {
      const m = buildProp({ kind, variant, seed: 5 })
      assert.ok(m.parts.length >= 8, `${kind}/${variant}: expected detailed geometry, got ${m.parts.length} parts`)
    }
  }
  // Power pole extended with transformer variant (always mounts transformer, keeps 3 wire attach points).
  assert.ok(PROP_KINDS['power-pole'].variants.includes('transformer'))
  const poleX = buildProp({ kind: 'power-pole', variant: 'transformer', seed: 1 })
  assert.equal(poleX.attach.length, 3)
  assert.ok(
    poleX.parts.some((p) => p.material === 'cable'),
    'transformer pole missing jumper cables'
  )
  assert.ok(
    poleX.parts.some((p) => p.shape === 'taper'),
    'transformer pole missing HV bushings'
  )

  // Curbside bin uses tapered molded body & thin flush lid with muted weathered HDPE colours.
  for (const variant of ['trash', 'recycling', 'compost'] as const) {
    const bin = buildProp({ kind: 'curbside-bin', variant, seed: 1 })
    const bodyPart = bin.parts.find((p) => p.shape === 'bin-body')
    const lidPart = bin.parts.find((p) => p.shape === 'bin-lid')
    assert.ok(bodyPart && lidPart, `curbside-bin/${variant}: missing molded bin-body or bin-lid`)
    assert.ok(lidPart.s[1] < 0.08, `curbside-bin/${variant}: lid too thick (${lidPart.s[1]})`)
    const maxC = Math.max(...bodyPart.color)
    const minC = Math.min(...bodyPart.color)
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0
    assert.ok(sat < 0.55, `curbside-bin/${variant}: HDPE colour too saturated (${sat.toFixed(2)})`)
  }

  // Hedge block and garden bed honour length and use foliage/soil materials.
  const hedgeShort = buildProp({ kind: 'hedge-block', variant: 'trimmed', seed: 2, length: 1.5 })
  const hedgeLong = buildProp({ kind: 'hedge-block', variant: 'trimmed', seed: 2, length: 4.0 })
  assert.ok(hedgeLong.parts.length > hedgeShort.parts.length, 'longer hedge should have more clusters')
  assert.ok(hedgeShort.parts.some((p) => p.material === 'foliage'))
  const bed = buildProp({ kind: 'garden-bed', variant: 'stone', seed: 3, length: 2.4 })
  assert.ok(bed.parts.some((p) => p.material === 'soil'))
  assert.ok(bed.parts.some((p) => p.material === 'foliage'))

  // Every new kind instantiates cleanly through Props with zero errors.
  const placements: PropPlacement[] = expectedNewKinds.map((kind, i) => ({
    kind,
    x: i * 4,
    y: 0,
    z: 0,
    yaw: 0,
    seed: i + 10
  }))
  placements.push({ kind: 'power-pole', variant: 'transformer', x: 40, y: 0, z: 0, yaw: 0, seed: 99, line: 7 })
  const props = new Props({ placements })
  assert.equal(props.count, placements.length)
  assert.ok(props.meshes.size > 0)
  props.dispose()
})

test('threejs-sky shading & contact AO integration: Props aBase/aoNode/roughnessNode and RoadSurface nodes', () => {
  const placements: PropPlacement[] = [
    { kind: 'power-pole', variant: 'wood', x: 10, y: 12.5, z: -4, yaw: 0, seed: 1, line: 1 },
    { kind: 'power-pole', variant: 'concrete', x: 10, y: 15.25, z: 36, yaw: 0, seed: 2, line: 1 },
    { kind: 'fence', variant: 'stone', x: 20, y: 8.5, z: 2, yaw: 0, seed: 3, length: 2.5 },
    { kind: 'fence', variant: 'adobe', x: 25, y: 9.25, z: 2, yaw: 0, seed: 4, length: 2.5 },
    { kind: 'hay-bale', x: 30, y: 6.5, z: 2, yaw: 0, seed: 5 },
    { kind: 'bus-stop', x: 35, y: 11.0, z: 2, yaw: 0, seed: 6 },
    { kind: 'street-light', x: 40, y: 11.0, z: 2, yaw: 0, seed: 7 },
    { kind: 'curbside-bin', x: 45, y: 11.0, z: 2, yaw: 0, seed: 8 },
    { kind: 'garden-bed', variant: 'stone', x: 50, y: 11.0, z: 2, yaw: 0, seed: 9, length: 2.4 }
  ]
  const props = new Props({ placements })
  const seenMaterials = new Map<string, MeshStandardNodeMaterial>()
  for (const [key, mesh] of props.meshes) {
    const baseAttr = mesh.geometry.getAttribute('aBase')
    assert.ok(baseAttr, `${key} missing aBase attribute`)
    assert.equal(baseAttr.itemSize, 3, `${key} aBase should be vec3`)
    assert.equal(baseAttr.count, mesh.count, `${key} aBase count should match instance count`)
    if (key !== 'cables') {
      const matId = key.split('|')[1]
      seenMaterials.set(matId, mesh.material as MeshStandardNodeMaterial)
      for (let i = 0; i < baseAttr.count; i++) {
        assert.ok(baseAttr.getY(i) >= 6.5, `${key} instance ${i} expected elevated ground y in aBase`)
      }
    } else {
      seenMaterials.set('cable', mesh.material as MeshStandardNodeMaterial)
    }
  }

  const groundedOpaque = ['concrete', 'stone', 'adobe', 'soil', 'hay', 'wood', 'steel', 'paint', 'plastic', 'foliage']
  for (const id of groundedOpaque) {
    const mat = seenMaterials.get(id)
    assert.ok(mat, `expected mesh for material ${id}`)
    assert.ok(mat.aoNode, `${id} should wire applyContactAO into aoNode`)
    assert.ok(mat.roughnessNode, `${id} should wire specularAARoughnessNode into roughnessNode`)
    assert.ok(mat.colorNode && mat.normalNode, `${id} should wire colorNode and normalNode`)
  }
  for (const id of ['cable', 'lamp', 'glass'] as const) {
    const mat = seenMaterials.get(id)
    assert.ok(mat, `expected mesh for material ${id}`)
    assert.equal(mat.aoNode, null, `${id} should not apply ground contact AO`)
    assert.ok(mat.roughnessNode, `${id} should wire specularAARoughnessNode into roughnessNode`)
  }
  props.dispose()

  const roadDefault = new RoadSurface()
  assert.ok(roadDefault.material.aoNode, 'RoadSurface should wire applyContactAO into aoNode')
  assert.ok(roadDefault.material.roughnessNode, 'RoadSurface should wire specularAARoughnessNode into roughnessNode')
  assert.ok(roadDefault.material.colorNode && roadDefault.material.normalNode)
  roadDefault.dispose()

  const roadEdge = new RoadSurface(
    { surface: 'gravel' },
    { part: float(ROAD_PART.curb), halfWidth: float(4.5), surfaceIndex: float(2) }
  )
  assert.ok(roadEdge.material.aoNode && roadEdge.material.roughnessNode && roadEdge.material.normalNode)
  roadEdge.dispose()
})

test('a __proto__ key in options leaves the resolved prototype alone', () => {
  const road = new RoadSurface(JSON.parse('{"__proto__": {"polluted": 1}, "width": 9}'))
  assert.equal(road.options.width, 9)
  assert.equal(Object.getPrototypeOf(road.options), Object.prototype)
  const placements = [] as never[]
  const props = resolvePropsOptions({ ...JSON.parse('{"__proto__": {"polluted": 1}}'), placements })
  assert.equal(Object.getPrototypeOf(props), Object.prototype)
  assert.equal(props.placements, placements, 'placements stay by reference')
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
})
