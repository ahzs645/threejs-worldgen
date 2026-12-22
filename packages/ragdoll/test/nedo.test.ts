import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_CLOTH_MATERIAL,
  DEFAULT_CLOTH_PHYSICS,
  bending,
  buildClothModel,
  clothState,
  contactPlanes,
  stepCloth,
  stretchCoefficients,
  stretching,
  type ClothColliders
} from '../src/nedo/model.ts'
import { PARAMETERS, nedoForward, nedoWeights } from '../src/nedo/network.ts'
import { clothGrid } from '../src/cloth.ts'

const golden = JSON.parse(readFileSync(new URL('./fixtures/nedo-golden.json', import.meta.url), 'utf8'))

test('NeDO weights decode to the checkpoint parameter count', () => {
  const w = nedoWeights()
  assert.equal(w.length, PARAMETERS)
  assert.equal(PARAMETERS, 113574)
  assert.ok(w.every(Number.isFinite))
})

test('NeDO network forward matches the torch checkpoint', () => {
  const n: number = golden.vertices
  const rows: number[][] = Array.from({ length: n }, (_, i) => [i])
  for (const [a, b] of golden.edges as [number, number][]) {
    rows[a].push(b)
    rows[b].push(a)
  }
  const rowStart = new Int32Array(n + 1)
  const neighbors: number[] = []
  rows.forEach((r, i) => {
    neighbors.push(...r)
    rowStart[i + 1] = neighbors.length
  })
  const pinned = new Uint8Array(n)
  for (const p of golden.pinned) pinned[p] = 1
  const gradient = Float32Array.from(golden.gradient)
  for (const p of golden.pinned) gradient.fill(0, 3 * p, 3 * p + 3)
  const { update, logScale } = nedoForward(
    gradient,
    {
      lastGradient: Float32Array.from(golden.lastGradient),
      lastUpdate: Float32Array.from(golden.lastUpdate),
      logScale: Float32Array.from(golden.logScale)
    },
    pinned,
    { rowStart, neighbors: Int32Array.from(neighbors) }
  )
  for (let i = 0; i < update.length; i++) assert.ok(Math.abs(update[i] - golden.update[i]) < 1e-7, `update ${i}`)
  for (let a = 0; a < 3; a++) assert.ok(Math.abs(logScale[a] - golden.nextLogScale[a]) < 1e-5, `log scale ${a}`)
})

// Finite differences of the energies against their analytic gradients, at a seeded deformed state.
test('stretching and bending gradients match finite differences', () => {
  let s = 3
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1
  const { mu, bulk, slope } = stretchCoefficients(DEFAULT_CLOTH_MATERIAL)
  const dm = [12, -3, 1, 9]
  const a: [number, number, number] = [0.1 + 0.02 * rnd(), 0.01 * rnd(), 0.01 * rnd()]
  const b: [number, number, number] = [0.03 * rnd(), 0.12 + 0.02 * rnd(), 0.01 * rnd()]
  const h = 1e-6
  const s0 = stretching(a, b, dm, 0.004, mu, bulk, slope)
  for (let k = 0; k < 3; k++) {
    const ap = [...a] as typeof a
    ap[k] += h
    const am = [...a] as typeof a
    am[k] -= h
    const fd =
      (stretching(ap, b, dm, 0.004, mu, bulk, slope).value - stretching(am, b, dm, 0.004, mu, bulk, slope).value) /
      (2 * h)
    assert.ok(Math.abs(fd - s0.g1[k]) < 1e-5 * Math.max(1, Math.abs(fd)), `stretch g1[${k}] ${fd} vs ${s0.g1[k]}`)
  }
  const xs: [number, number, number][] = [
    [0.5, 1, 0.3],
    [0.5, -1, -0.2],
    [0, 0, 0],
    [1, 0.1, 0]
  ]
  const b0 = bending(xs[0], xs[1], xs[2], xs[3], 0.7)
  for (let v = 0; v < 4; v++)
    for (let k = 0; k < 3; k++) {
      const plus = xs.map((x) => [...x] as [number, number, number])
      const minus = xs.map((x) => [...x] as [number, number, number])
      plus[v][k] += h
      minus[v][k] -= h
      const fd =
        (bending(plus[0], plus[1], plus[2], plus[3], 0.7).value -
          bending(minus[0], minus[1], minus[2], minus[3], 0.7).value) /
        (2 * h)
      assert.ok(Math.abs(fd - b0.g[v][k]) < 1e-5, `bend vertex ${v} axis ${k}: ${fd} vs ${b0.g[v][k]}`)
    }
})

test('a capsule contact plane faces out of the capsule at its surface', () => {
  // A vertical capsule at the origin, radius 0.1, half height 0.2, that moved 0.01 in +X over the step.
  const capsules = new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 1, -0.01, 0, 0, 0.2, 0, 0, 0, 1])
  const colliders: ClothColliders = { capsules, count: 1, ground: null }
  const [plane] = contactPlanes([0.3, 0.05, 0], colliders)
  assert.deepEqual(
    plane.normal.map((v) => Math.round(v * 1e6) / 1e6),
    [1, 0, 0]
  )
  assert.ok(Math.abs(plane.point[0] - 0.1) < 1e-7)
  assert.ok(Math.abs(plane.moved[0] - 0.01) < 1e-7)
})

test('NeDO hangs a pinned cloth stably on the CPU solver', () => {
  // 0.4 m square, 9 x 9 vertices, pinned along one edge and released horizontal: it swings down like a pendulum.
  const { positions, faces } = clothGrid(9, 9, 0.4, 0.4)
  const pinned = new Uint8Array(81).fill(1, 72)
  const model = buildClothModel(positions, faces, pinned)
  const state = clothState(model)
  const colliders: ClothColliders = { capsules: new Float32Array(0), count: 0, ground: null }
  const top = positions.slice()
  let lowest = 0
  for (let step = 0; step < 100; step++) {
    stepCloth(model, DEFAULT_CLOTH_MATERIAL, DEFAULT_CLOTH_PHYSICS, state, colliders, top)
    lowest = Math.min(lowest, state.positions[3 * 4 + 1])
  }
  const x = state.positions
  assert.ok(x.every(Number.isFinite), 'finite')
  // Edge lengths stay near rest: no blow-up, no collapse.
  let worst = 0
  for (let t = 0; t < faces.length / 3; t++)
    for (let c = 0; c < 3; c++) {
      const i = faces[3 * t + c]
      const j = faces[3 * t + ((c + 1) % 3)]
      const len = (p: Float32Array) =>
        Math.hypot(p[3 * i] - p[3 * j], p[3 * i + 1] - p[3 * j + 1], p[3 * i + 2] - p[3 * j + 2])
      worst = Math.max(worst, Math.abs(len(x) / len(positions) - 1))
    }
  assert.ok(worst < 0.25, `edge strain ${worst}`)
  // The free edge swings down through the bottom, a cloth length below the pins, at about a quarter period (0.3 s).
  assert.ok(lowest < -0.36, `free edge lowest at ${lowest}`)
  for (let c = 0; c < 9; c++) assert.equal(x[3 * (80 - c) + 1], positions[3 * (80 - c) + 1], 'pins hold')
})
