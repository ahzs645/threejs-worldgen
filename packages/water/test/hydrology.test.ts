import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Mesh } from 'three/webgpu'
import { World } from '../../biomes/src/world.ts'
import { Lakes } from '../src/lakes.ts'
import {
  analyzeHydrology,
  computeHydrology,
  fillDepressions,
  flowAccumulation,
  flowReceivers,
  hydrologyWaterAt,
  lakeModifiers,
  riverModifiers,
  sampleGrid,
  type HydrologyGrid
} from '../src/hydrology.ts'

const grid = (cols: number, rows: number, f: (c: number, r: number) => number, cellSize = 1): HydrologyGrid => {
  const heights = new Float64Array(cols * rows)
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) heights[r * cols + c] = f(c, r)
  return { cols, rows, cellSize, x0: 0, z0: 0, heights }
}

// A bowl with a rim at 10 and one notch in the rim at 6: water fills it to exactly 6.
const basin = grid(21, 21, (c, r) => {
  const edge = c === 0 || r === 0 || c === 20 || r === 20
  if (edge) return c === 10 && r === 0 ? 6 : 10
  return 2 + Math.hypot(c - 10, r - 10) * 0.1
})

test('a closed basin fills exactly to its spill level', () => {
  const filled = fillDepressions(basin.heights, basin.cols, basin.rows, 0)
  for (let r = 1; r < 20; r++) for (let c = 1; c < 20; c++) assert.equal(filled[r * 21 + c], 6)
  // Nothing is ever lowered.
  for (let i = 0; i < filled.length; i++) assert.ok(filled[i] >= basin.heights[i])
})

test('after an ε-fill every non-outlet cell drains strictly downhill to an outlet', () => {
  const g = grid(40, 30, (c, r) => Math.sin(c * 0.7) * 3 + Math.cos(r * 0.5) * 2 + ((c * 7 + r * 13) % 5) * 0.4)
  const filled = fillDepressions(g.heights, g.cols, g.rows, 1e-3)
  const receivers = flowReceivers(filled, g.cols, g.rows)
  for (let i = 0; i < receivers.length; i++) {
    const c = i % g.cols,
      r = (i / g.cols) | 0
    const edge = c === 0 || r === 0 || c === g.cols - 1 || r === g.rows - 1
    if (receivers[i] < 0) {
      assert.ok(edge, `interior sink at ${c},${r}`)
      continue
    }
    assert.ok(filled[receivers[i]] < filled[i], 'flow goes downhill')
    // Following receivers always ends at an outlet (no cycles).
    let j = i,
      steps = 0
    while (receivers[j] >= 0) {
      j = receivers[j]
      assert.ok(++steps <= receivers.length)
    }
  }
})

test('flow accumulation conserves area: outlets receive every cell exactly once', () => {
  const g = grid(25, 25, (c, r) => (c - 12) ** 2 * 0.01 + r * 0.3 + Math.sin(c + r) * 0.2, 2)
  const filled = fillDepressions(g.heights, g.cols, g.rows, 1e-3)
  const receivers = flowReceivers(filled, g.cols, g.rows)
  const { accumulation, order } = flowAccumulation(receivers, 4)
  let atOutlets = 0
  for (let i = 0; i < receivers.length; i++) if (receivers[i] < 0) atOutlets += accumulation[i]
  assert.equal(atOutlets, g.cols * g.rows * 4)
  assert.equal(new Set(order).size, receivers.length, 'order visits every cell once')
  for (let i = 0; i < receivers.length; i++)
    if (receivers[i] >= 0) assert.ok(accumulation[receivers[i]] > accumulation[i])
})

test('sea cells are outlets and are never filled', () => {
  const g = grid(20, 20, (c) => c - 5) // sea (≤ 0) on the west
  const result = analyzeHydrology(g, { seaLevel: 0, riverArea: 1e9 })
  for (let i = 0; i < g.heights.length; i++) {
    if (g.heights[i] <= 0) {
      assert.equal(result.filled[i], g.heights[i])
      assert.equal(result.receivers[i], -1)
    }
  }
})

test('lakes: the basin is one lake at its spill level with the right area and depth', () => {
  const result = analyzeHydrology(basin, { minLakeArea: 1, minLakeDepth: 0.1 })
  assert.equal(result.lakes.length, 1)
  const lake = result.lakes[0]
  assert.equal(lake.level, 6)
  assert.equal(lake.area, 19 * 19)
  assert.ok(Math.abs(lake.maxDepth - 4) < 1e-9)
  assert.equal(
    lake.mask.reduce((a, b) => a + b, 0),
    19 * 19
  )
  assert.equal(hydrologyWaterAt(result, 10, 10).kind, 'lake')
  assert.equal(hydrologyWaterAt(result, 10, 10).depth, 4)
  // Too-small lakes are dropped.
  assert.equal(analyzeHydrology(basin, { minLakeArea: 1000 }).lakes.length, 0)
})

test('rivers: a valley gives a river that widens and never rises downstream', () => {
  // A V-shaped valley draining south (+z) with a little noise.
  const g = grid(61, 121, (c, r) => Math.abs(c - 30) * 0.5 + (120 - r) * 0.2 + Math.sin(c * 1.3 + r * 0.7) * 0.05, 10)
  const result = analyzeHydrology(g, { riverArea: 50_000, smoothing: 1 })
  assert.ok(result.rivers.length >= 1)
  const main = result.rivers.reduce((a, b) => (a.points.length > b.points.length ? a : b))
  assert.ok(main.points.length > 50, 'main stem runs down the valley')
  for (let i = 1; i < main.points.length; i++) {
    assert.ok(main.bed[i] <= main.bed[i - 1] + 1e-12, 'bed descends')
    assert.ok(main.surface[i] <= main.surface[i - 1] + 1e-12, 'surface descends')
    assert.ok(main.area[i] >= main.area[i - 1], 'area grows')
    assert.ok(main.surface[i] > main.bed[i])
  }
  assert.ok(main.width.at(-1)! > main.width[0])
  const mods = riverModifiers(result)
  assert.ok(mods.length > 0)
  for (const m of mods) {
    assert.equal(m.type, 'path')
    for (const [, y] of m.points) assert.equal(y, 0) // flat world: points are [x, 0, z, height]
    for (let i = 1; i < m.points.length; i++) assert.ok(m.points[i][3] <= m.points[i - 1][3] + 1e-12)
  }
  const mid = main.points[Math.floor(main.points.length / 2)]
  const w = hydrologyWaterAt(result, mid[0], mid[1])
  assert.equal(w.kind, 'river')
  assert.ok(w.flowZ > 0, 'flows south, downhill')
})

test('sampleGrid covers the region edges', () => {
  const g = sampleGrid((x, z) => x + z * 100, { x: -10, z: 5, width: 20, depth: 10, cellSize: 2 })
  assert.equal(g.cols, 11)
  assert.equal(g.rows, 6)
  assert.equal(g.heights[0], -10 + 500)
  assert.equal(g.heights[g.heights.length - 1], 10 + 1500)
})

// --- gravity: solve on hydraulic head, report frame-local y ---------------------------------------

/** A constant-height patch; cell (col, row) sits at `x0 + col·cs, z0 + row·cs`. */
const planeGrid = (cols: number, rows: number, cs: number, x0: number, z0: number, height: number): HydrologyGrid => ({
  cols,
  rows,
  cellSize: cs,
  x0,
  z0,
  heights: new Float64Array(cols * rows).fill(height)
})

/** The sphere's surface below the tangent plane at (x, z), the offset the solver adds. */
const dropAt = (x: number, z: number, R: number) => R - Math.sqrt(R * R - x * x - z * z)

/** A walled bowl with one notch at 6 in the north rim; the map edge is high ground (1000). */
const bowlAt = (x0: number, z0: number): HydrologyGrid => {
  const heights = new Float64Array(21 * 21)
  for (let r = 0; r < 21; r++)
    for (let c = 0; c < 21; c++) {
      const edge = c === 0 || r === 0 || c === 20 || r === 20
      heights[r * 21 + c] = edge ? (c === 10 && r === 0 ? 6 : 1000) : 2 + Math.hypot(c - 10, r - 10) * 0.1
    }
  return { cols: 21, rows: 21, cellSize: 10, x0, z0, heights }
}

test('gravity: a patch away from the tangent point drains toward the planet centre', () => {
  // 5-6 km east of the tangent point and 0–1 km north: the geoid falls steadily toward x = 0, z = 0.
  const result = analyzeHydrology(planeGrid(11, 11, 100, 5000, 0, 0), { gravity: { radius: 60_000 } })
  for (let i = 0; i < 11 * 11; i++) {
    const c = i % 11,
      r = (i / 11) | 0
    if (c === 0) continue // nothing to the west of the first column
    const j = result.receivers[i]
    assert.ok(j >= 0, `cell ${c}, ${r} drains`)
    assert.ok(j % 11 < c, `cell ${c}, ${r} drains west, not east`)
  }
  assert.equal(result.lakes.length, 0, 'a monotone slope has no lake')
})

test('gravity: a lake surface is one equipotential, reported as frame-local y', () => {
  const R = 60_000,
    x0 = 5_000
  const flat = analyzeHydrology(bowlAt(0, 0))
  const curved = analyzeHydrology(bowlAt(x0, 0), { gravity: { radius: R } })
  assert.equal(flat.lakes.length, 1)
  assert.equal(curved.lakes.length, 1)
  assert.ok(Math.abs(flat.lakes[0].level - 6) < 1e-9, 'flat: the notch height')
  // One equipotential across the lake: local y at its centre plus the drop there is the spill head.
  const [c0, r0, bw, bh] = curved.lakes[0].bounds
  const cx = x0 + (c0 + ((bw - 1) >> 1)) * 10,
    cz = (r0 + ((bh - 1) >> 1)) * 10
  const head = curved.lakes[0].level + dropAt(cx, cz, R)
  assert.ok(Math.abs(head - (6 + dropAt(x0 + 100, 0, R))) < 0.01, `surface head ${head}`)
  assert.notEqual(curved.lakes[0].level, flat.lakes[0].level, 'the geoid moves the local level')
  for (let i = 0; i < curved.filled.length; i++)
    assert.ok(curved.filled[i] >= curved.grid.heights[i] - 1e-9, 'fill never lowers the ground')
})

test('gravity: seaLevel is an elevation, so a flat patch straddles the sea', () => {
  const result = analyzeHydrology(planeGrid(21, 2, 1000, 0, 0, -5), {
    seaLevel: 0,
    gravity: { radius: 60_000 }
  })
  assert.ok(result.geoid)
  const near = hydrologyWaterAt(result, 0, 0)
  assert.equal(near.kind, 'sea')
  assert.ok(Math.abs(near.level) < 1e-9, 'sea at the tangent point is local y 0')
  assert.equal(near.depth, 5)
  const far = hydrologyWaterAt(result, 20_000, 0)
  assert.notEqual(far.kind, 'sea', 'the same height is above the sea once the geoid drops')
  assert.ok(result.geoid![20] > 1000, 'the geoid has dropped kilometres 20 km out')
})

test('lakeModifiers: interior lake basin maintains >= 0.15 m clearance below lake.level without z-fighting', () => {
  const world = new World({ seed: 1 })
  const region = { x: -11100, z: 5500, width: 1400, depth: 1400, cellSize: 8 }
  const hydrology = computeHydrology(world.height, region, {
    seaLevel: world.options.seaLevel,
    riverArea: 60_000,
    minLakeArea: 200
  })
  assert.ok(hydrology.lakes.length >= 1, 'seed 1 coastal patch has lakes')
  const lMods = lakeModifiers(hydrology, world.frame)
  assert.ok(lMods.length > 0, 'shallow lake basins emit depression modifiers')
  world.set({ rivers: { enabled: false } })
  world.addModifier(...riverModifiers(hydrology, world.frame))

  const { x0, z0, cellSize: cs } = hydrology.grid
  let checked = 0
  for (const lake of hydrology.lakes) {
    const [c0, r0, bw, bh] = lake.bounds
    for (let r = 0; r < bh; r++) {
      for (let c = 0; c < bw; c++) {
        if (!lake.mask[r * bw + c]) continue
        let interior = true
        for (let dr = -1; dr <= 1 && interior; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr,
              cc = c + dc
            if (rr < 0 || cc < 0 || rr >= bh || cc >= bw || !lake.mask[rr * bw + cc]) {
              interior = false
              break
            }
          }
        }
        if (!interior) continue
        const cx = x0 + (c0 + c) * cs,
          cz = z0 + (r0 + r) * cs
        for (const dz of [-2, 0, 2]) {
          for (const dx of [-2, 0, 2]) {
            const clearance = lake.level - world.height(cx + dx, cz + dz)
            assert.ok(
              clearance >= 0.15,
              `interior lake sample at (${cx + dx}, ${cz + dz}) has clearance ${clearance.toFixed(4)} m < 0.15 m`
            )
            checked++
          }
        }
      }
    }
  }
  assert.ok(checked > 50, `checked ${checked} interior lake samples`)
})

test('Lakes: dilated quads never extend onto rising dry banks above lake.level + 0.05', () => {
  const world = new World({ seed: 1 })
  const region = { x: -11100, z: 5500, width: 1400, depth: 1400, cellSize: 8 }
  const hydrology = computeHydrology(world.height, region, {
    seaLevel: world.options.seaLevel,
    riverArea: 60_000,
    minLakeArea: 200
  })
  const lakes = new Lakes({ hydrology })
  const mesh = lakes.object.children.find((m) => m.name === 'Lakes') as Mesh | undefined
  assert.ok(mesh, 'lake mesh created')
  const pos = mesh.geometry.attributes.position
  const idx = mesh.geometry.index
  assert.ok(idx, 'lake mesh indexed')
  const { cellSize: cs, cols, rows, heights } = hydrology.grid
  for (let i = 0; i < idx.count; i += 6) {
    let cx = 0,
      cz = 0,
      cy = 0
    const seen = new Set<number>()
    for (let k = 0; k < 6; k++) {
      const v = idx.getX(i + k)
      if (!seen.has(v)) {
        seen.add(v)
        cx += pos.getX(v)
        cz += pos.getZ(v)
        cy = pos.getY(v)
      }
    }
    cx /= seen.size
    cz /= seen.size
    const c = Math.round(cx / cs),
      r = Math.round(cz / cs)
    if (c >= 0 && r >= 0 && c < cols && r < rows) {
      const ground = heights[r * cols + c]
      assert.ok(
        ground <= cy + 0.05 + 1e-6,
        `lake quad at cell (${c}, ${r}) has ground ${ground.toFixed(3)} m above lake.level + 0.05 (${(cy + 0.05).toFixed(3)} m)`
      )
    }
  }
  lakes.dispose()
})
