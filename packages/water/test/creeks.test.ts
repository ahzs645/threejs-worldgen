import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PerspectiveCamera, type BufferAttribute, type Material, type Mesh } from 'three/webgpu'
import { createSample, creekSegments, creekTile, SEGMENT_STRIDE, World } from '../../biomes/src/index.ts'
import { creekRibbonLift, DEFAULT_RIVERS, Rivers, waterAt } from '../src/rivers.ts'

const world = new World({ seed: 11, creeks: { enabled: true } })

test('Rivers draws creek ribbons at the creek water surface, sitting in the carved channels', () => {
  const tile = creekTile(world, 0, 0)
  const camera = new PerspectiveCamera()
  camera.position.set(tile.px[0], 60, tile.pz[0])
  camera.updateMatrixWorld()
  const rivers = new Rivers({ camera, world, maxDistance: 200 })
  rivers.update(0, 5000)
  assert.ok(rivers.stats.creeks > 0, 'creek ribbon meshes')
  const s = createSample(8)
  let centres = 0
  let wet = 0
  for (const child of rivers.object.children) {
    if (!child.name.startsWith('Creek tile')) continue
    const mesh = child as Mesh
    // No empty draw groups: WebGPU warns on a draw of no indices (most creek tiles hold no pond).
    assert.ok(mesh.geometry.groups.length > 0 && mesh.geometry.groups.every((g) => g.count > 0), 'no empty groups')
    const pos = mesh.geometry.getAttribute('position') as BufferAttribute
    const flow = mesh.geometry.getAttribute('aFlow') as BufferAttribute
    const across = mesh.geometry.getAttribute('aAcross') as BufferAttribute
    const rise = mesh.geometry.getAttribute('aRise') as BufferAttribute
    for (let v = 0; v < pos.count; v++) assert.ok(rise.getX(v) >= 0 && rise.getX(v) < 50, 'ground over the water')
    // Quads: (left, right) at the segment start, then at its end.
    for (let v = 0; v < pos.count; v += 2) {
      // aAcross runs from the centreline to the vertex: the two edges sit either side of it (ponds have none).
      for (const k of across.getX(v) || across.getZ(v) ? [0, 1, 2] : []) {
        assert.ok(Math.abs(across.getComponent(v, k) + across.getComponent(v + 1, k)) < 1e-4)
        assert.ok(
          Math.abs(
            across.getComponent(v + 1, k) -
              across.getComponent(v, k) -
              pos.getComponent(v + 1, k) +
              pos.getComponent(v, k)
          ) < 1e-4
        )
      }
      const x = (pos.getX(v) + pos.getX(v + 1)) / 2 + mesh.position.x
      const y = (pos.getY(v) + pos.getY(v + 1)) / 2 + mesh.position.y
      const z = (pos.getZ(v) + pos.getZ(v + 1)) / 2 + mesh.position.z
      const c = world.creekAt(x, z)
      if (c.distance > 0.01) continue
      centres++
      assert.ok(Math.abs(y - c.surface) < 0.01, `ribbon at the water surface: ${y} vs ${c.surface}`)
      if (world.sampleAt(x, 0, z, s, 0, 0.5).elevation < y) wet++
      assert.ok(Math.hypot(flow.getX(v), flow.getY(v)) > 0.1, 'water flows')
    }
  }
  assert.ok(centres > 50, `${centres} ribbon centres on creeks`)
  assert.ok(wet / centres > 0.95, `${wet} of ${centres} ribbon centres above the carved ground`)
  rivers.dispose()
})

test('far creek ribbons rise over the coarse terrain drawn at their distance, no higher than their ground', () => {
  // The demo globe's terrain (lodFactor 1.35, 33-vertex chunks) draws ground d metres away with vertices d/110 … d/55
  // apart, geomorphing towards twice its own spacing. Its band-limited creek channels are shallow troughs that often
  // stand above the water: a ribbon left at the water surface shows only in dashes. Lifted, it must clear such a mesh
  // by the water's shoreline band (6 cm, or a quarter of a pixel's footprint at 720p and fov 50) to show in full, while
  // rising no more than the creek's uncut ground stands over its water (plus that margin).
  const s = createSample(8)
  const heights = new Map<string, number>()
  const vertex = (i: number, j: number, grid: number, carve: number) => {
    const key = `${grid},${carve},${i},${j}`
    let h = heights.get(key)
    if (h === undefined) heights.set(key, (h = world.sampleAt(i * grid, 0, j * grid, s, 0, carve).elevation))
    return h
  }
  // A terrain chunk's mesh (triangles split as `chunkIndex` splits them), vertices `grid` apart, carved for `carve`.
  const mesh = (x: number, z: number, grid: number, carve: number) => {
    const i = Math.floor(x / grid)
    const j = Math.floor(z / grid)
    const u = x / grid - i
    const v = z / grid - j
    if (u + v <= 1) {
      const a = vertex(i, j, grid, carve)
      return a + u * (vertex(i + 1, j, grid, carve) - a) + v * (vertex(i, j + 1, grid, carve) - a)
    }
    const d = vertex(i + 1, j + 1, grid, carve)
    return d + (1 - u) * (vertex(i, j + 1, grid, carve) - d) + (1 - v) * (vertex(i + 1, j, grid, carve) - d)
  }
  const centres: [x: number, z: number, surface: number, over: number][] = []
  const seg = creekSegments(world, 0, 0)
  for (let o = 0; o < seg.length; o += SEGMENT_STRIDE) {
    if (!(seg[o + 16] > 0 && seg[o + 17] > 0)) continue // dry washes have no ribbon
    const len = Math.hypot(seg[o + 8] - seg[o], seg[o + 9] - seg[o + 1])
    for (let t = 0; t < len; t += 2) {
      const f = t / len
      const [x, z] = [seg[o] + (seg[o + 8] - seg[o]) * f, seg[o + 1] + (seg[o + 9] - seg[o + 1]) * f]
      const y = seg[o + 4] + (seg[o + 12] - seg[o + 4]) * f
      centres.push([x, z, y, Math.max(0, world.sampleAt(x, 0, z, s, 0, Infinity).elevation - y)])
    }
  }
  assert.ok(centres.length > 300, `${centres.length} ribbon centres`)
  for (const d of [40, 150, 600, 1200]) {
    const band = Math.max(0.06, 0.25 * 0.0013 * d)
    let flat = 0
    let hidden = 0
    let thin = 0
    for (const [x, z, y, ground] of centres) {
      const lift = creekRibbonLift(d, DEFAULT_RIVERS.creekLift, ground)
      assert.ok(lift <= ground + 0.05 + 0.0005 * d + 1e-9, 'no higher than the ground stands over the water')
      const [fine, coarse] = [d / 110, d / 55]
      const over = Math.max(mesh(x, z, fine, fine), mesh(x, z, coarse, coarse), mesh(x, z, coarse, fine)) - y
      if (over > 0.002) flat++
      if (lift - over < 0.002) hidden++
      if (lift - over < band) thin++
    }
    const n = centres.length
    if (d >= 150)
      assert.ok(flat / n > 0.5, `at ${d} m, ${flat} of ${n} ribbon centres would be under the terrain unlifted`)
    assert.ok(hidden / n < 0.03, `at ${d} m, ${hidden} of ${n} lifted ribbon centres under the terrain`)
    assert.ok(thin / n < 0.12, `at ${d} m, ${thin} of ${n} lifted ribbon centres in the shoreline band`)
  }
})

test('waterAt reports creek water: level, depth and flow downstream', () => {
  const tile = creekTile(world, 0, 0)
  let checked = 0
  for (let q = 0; q < tile.count; q += 5) {
    const w = waterAt(world, tile.px[q], tile.pz[q])
    const c = world.creekAt(tile.px[q], tile.pz[q])
    if (w.kind !== 'creek') continue
    checked++
    assert.ok(Math.abs(w.level - c.surface) < 1e-9)
    assert.ok(w.depth > 0)
    assert.ok(w.flowX * c.flowX + w.flowZ * c.flowZ > 0, 'flows downstream')
  }
  assert.ok(checked > tile.count / 10, `${checked} creek points`)
})

test('Rivers draws ponds as still water at their level, and nothing along dry washes', () => {
  // Seed 11's creek tile (0, -1) holds a pond in a wetter climate; tile (-1, 0) of a dry one only dry washes.
  const wet = new World({ seed: 11, creeks: { enabled: true }, climate: { moistureBias: 0.35 } })
  const draw = (w: World, x: number, z: number) => {
    const camera = new PerspectiveCamera()
    camera.position.set(x, 60, z)
    camera.updateMatrixWorld()
    const rivers = new Rivers({ camera, world: w, maxDistance: 1500 })
    rivers.update(0, 20_000)
    return rivers
  }
  let rivers = draw(wet, 512, 0)
  let still = 0
  let pondTris = 0
  for (const child of rivers.object.children) {
    if (!child.name.startsWith('Creek tile')) continue
    const mesh = child as Mesh
    const pos = mesh.geometry.getAttribute('position') as BufferAttribute
    const flow = mesh.geometry.getAttribute('aFlow') as BufferAttribute
    // Ponds draw in their own group with the plain creek water, not the ribbon material (it lost them on the GPU).
    const materials = mesh.material as Material[]
    assert.ok(
      Array.isArray(materials) && materials.length === 2 && materials[0] !== materials[1],
      'ribbon and pond materials'
    )
    // Every triangle is in one group and no group is empty (WebGPU warns on a draw of no indices).
    const groups = mesh.geometry.groups
    const index = mesh.geometry.getIndex()!
    assert.ok(groups.length > 0 && groups.every((g) => g.count > 0), 'no empty groups')
    assert.equal(
      groups.reduce((n, g) => n + g.count, 0),
      index.count,
      'every triangle drawn'
    )
    for (const g of groups)
      for (let i = g.start; i < g.start + g.count; i++) {
        const v = index.getX(i)
        const pond = flow.getX(v) === 0 && flow.getY(v) === 0
        assert.equal(pond, g.materialIndex === 1, 'ponds alone in group 1, ribbons in group 0')
        if (pond) pondTris++
      }
    for (let v = 0; v < pos.count; v++) {
      if (flow.getX(v) !== 0 || flow.getY(v) !== 0) continue
      // Ponds are drawn as they are: no ribbon edge to widen, no lift (their basins stay in coarse terrain).
      assert.equal(mesh.geometry.getAttribute('aAcross').getX(v), 0)
      assert.equal(mesh.geometry.getAttribute('aRise').getX(v), 0)
      const x = pos.getX(v) + mesh.position.x
      const z = pos.getZ(v) + mesh.position.z
      const level = wet.wetlandAt(x + (x % 16 === 0 ? 0.01 : 0), z).pond
      if (Number.isNaN(level)) continue
      still++
      assert.ok(Math.abs(pos.getY(v) + mesh.position.y - level) < 0.01, 'pond water at its level')
    }
  }
  assert.ok(still >= 8, `${still} pond vertices`)
  assert.ok(pondTris >= 6, `${pondTris} pond triangle corners`)
  const w = waterAt(wet, ...pondPoint(wet))
  assert.equal(w.kind, 'pond')
  rivers.dispose()

  const arid = new World({ seed: 11, creeks: { enabled: true }, climate: { moistureBias: -0.6 } })
  rivers = draw(arid, 512, 512)
  assert.equal(rivers.stats.creeks, 0, 'no creek water in arid country')
  rivers.dispose()
})

/** A point in a pond of `w` whose ground is below the water. */
function pondPoint(w: World): [number, number] {
  const s = createSample(8)
  for (let tz = -1; tz <= 1; tz++)
    for (let tx = -1; tx <= 1; tx++) {
      const tile = creekTile(w, tx, tz)
      for (let i = 0; i < tile.pond.length; i++) {
        if (Number.isNaN(tile.pond[i])) continue
        const x = (tx * 64 + (i % 64)) * 16
        const z = (tz * 64 + Math.floor(i / 64)) * 16
        if (w.sampleAt(x, 0, z, s).elevation < tile.pond[i]) return [x, z]
      }
    }
  throw new Error('no pond')
}
