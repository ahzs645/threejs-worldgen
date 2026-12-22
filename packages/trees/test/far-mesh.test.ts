import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BufferGeometry } from 'three/webgpu'
import {
  createVegetationLayers,
  drawLeafImage,
  generateTreeLevels,
  species,
  streetTrees,
  type TreeGeometry,
  type TreeParams
} from '../src/index.ts'

// Far meshes (T1, common 114): every species fits 3k triangles and looks like its full mesh from 40 m on.
const FAR_TRIANGLES = 3000
const ALL: [string, TreeParams][] = [
  ...Object.entries(species),
  ...Object.entries(streetTrees).map(([name, p]): [string, TreeParams] => [`streetTrees.${name}`, p])
]
const SEEDS = [3, 7]
const triangles = (t: TreeGeometry) =>
  [t.trunk, t.leaves, t.fruit].reduce((n, g) => n + (g ? (g.index?.count ?? 0) / 3 : 0), 0)

test('every species has a far mesh of at most 3k triangles', () => {
  for (const [name, params] of ALL)
    for (const seed of SEEDS) {
      const [full, far] = generateTreeLevels(params, seed, [1, { maxTriangles: FAR_TRIANGLES }])
      const n = triangles(far)
      assert.ok(n > 0 && n <= FAR_TRIANGLES, `${name} #${seed}: far mesh has ${n} triangles`)
      assert.ok(n <= triangles(full), `${name} #${seed}: far mesh has more triangles than the full mesh`)
    }
})

test('far meshes are deterministic', () => {
  const a = generateTreeLevels(species.oak, 5, [{ maxTriangles: 2000 }])[0]
  const b = generateTreeLevels(species.oak, 5, [{ maxTriangles: 2000 }])[0]
  assert.deepEqual(a.leaves!.getAttribute('position').array, b.leaves!.getAttribute('position').array)
  assert.ok(triangles(a) <= 2000)
})

// A small software rasteriser: three orthographic views (front, side, top) of a tree on a grid about as fine as the
// tree is on screen at the T0 -> T1 switch (~100-250 px), leaf cards alpha-tested against their real texture like the
// leaf material (alphaTest 0.45), colour = vertex colour x texture. Only the part above the ground counts.
const GRID = 64
const VIEWS = [
  [0, 1, 2],
  [2, 1, 0],
  [0, 2, 1]
] as const
interface Image {
  covered: Uint8Array
  color: Float32Array
}
const textures = new Map<string, { data: Uint8Array; size: number }>()
function leafTexture(p: TreeParams) {
  const key = `${p.leafShape}:${p.leafStyle}`
  let t = textures.get(key)
  if (!t) textures.set(key, (t = drawLeafImage(p.leafShape === 'none' ? 'broad' : p.leafShape, 128, p.leafStyle)))
  return t
}
function rasterize(tree: TreeGeometry, p: TreeParams, min: number[], cell: number, view: readonly number[]): Image {
  const [ua, va, da] = view
  const depth = new Float32Array(GRID * GRID).fill(Infinity)
  const color = new Float32Array(GRID * GRID * 3)
  const tex = leafTexture(p)
  const parts: [BufferGeometry | null, boolean][] = [
    [tree.trunk, false],
    [tree.leaves, true],
    [tree.fruit, false]
  ]
  for (const [g, textured] of parts) {
    if (!g) continue
    const P = g.getAttribute('position').array
    const C = g.getAttribute('color').array
    const UV = g.getAttribute('uv').array
    const I = g.index!.array
    const u = [0, 0, 0]
    const v = [0, 0, 0]
    const d = [0, 0, 0]
    for (let t = 0; t < I.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const i = I[t + k]
        u[k] = (P[i * 3 + ua] - min[ua]) / cell
        v[k] = (P[i * 3 + va] - min[va]) / cell
        d[k] = da === 1 ? -P[i * 3 + 1] : P[i * 3 + da]
      }
      const area = (u[1] - u[0]) * (v[2] - v[0]) - (u[2] - u[0]) * (v[1] - v[0])
      if (Math.abs(area) < 1e-12) continue
      const x0 = Math.max(0, Math.floor(Math.min(u[0], u[1], u[2])))
      const x1 = Math.min(GRID - 1, Math.floor(Math.max(u[0], u[1], u[2])))
      const y0 = Math.max(0, Math.floor(Math.min(v[0], v[1], v[2])))
      const y1 = Math.min(GRID - 1, Math.floor(Math.max(v[0], v[1], v[2])))
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5
          const py = y + 0.5
          if (va === 1 && min[1] + py * cell < 0) continue
          const w0 = ((u[1] - px) * (v[2] - py) - (u[2] - px) * (v[1] - py)) / area
          const w1 = ((u[2] - px) * (v[0] - py) - (u[0] - px) * (v[2] - py)) / area
          const w2 = 1 - w0 - w1
          if (w0 < 0 || w1 < 0 || w2 < 0) continue
          const z = w0 * d[0] + w1 * d[1] + w2 * d[2]
          const c = y * GRID + x
          if (z >= depth[c]) continue
          const [a, b, e] = [I[t], I[t + 1], I[t + 2]]
          let r = 1
          let gr = 1
          let bl = 1
          if (textured) {
            const tu = w0 * UV[a * 2] + w1 * UV[b * 2] + w2 * UV[e * 2]
            const tv = w0 * UV[a * 2 + 1] + w1 * UV[b * 2 + 1] + w2 * UV[e * 2 + 1]
            const tx = Math.min(tex.size - 1, Math.max(0, Math.floor(tu * tex.size)))
            const ty = Math.min(tex.size - 1, Math.max(0, Math.floor(tv * tex.size)))
            const o = (ty * tex.size + tx) * 4
            if (tex.data[o + 3] < 0.45 * 255) continue
            r = tex.data[o] / 255
            gr = tex.data[o + 1] / 255
            bl = tex.data[o + 2] / 255
          }
          depth[c] = z
          color[c * 3] = (w0 * C[a * 3] + w1 * C[b * 3] + w2 * C[e * 3]) * r
          color[c * 3 + 1] = (w0 * C[a * 3 + 1] + w1 * C[b * 3 + 1] + w2 * C[e * 3 + 1]) * gr
          color[c * 3 + 2] = (w0 * C[a * 3 + 2] + w1 * C[b * 3 + 2] + w2 * C[e * 3 + 2]) * bl
        }
    }
  }
  return { covered: depth.map((z) => (z < Infinity ? 1 : 0)) as unknown as Uint8Array, color }
}
const srgb = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

const BLOCK = 4

/**
 * Worst view of: outline overlap on a coarse grid of 4 x 4 pixel blocks (IoU; a block counts as covered when a quarter
 * of its pixels are, so two different scatters of the same leaves agree), covered-area ratio, and mean colour difference
 * in 8-bit sRGB (worst channel). Also the largest difference of the two bounding boxes, relative to the full tree's size.
 */
export function compareTrees(full: TreeGeometry, far: TreeGeometry, p: TreeParams) {
  const box = full.bounds.clone().union(far.bounds)
  const min = box.min.toArray()
  const max = box.max.toArray()
  const size = full.bounds.max.clone().sub(full.bounds.min)
  const size0 = Math.max(size.x, size.y, size.z)
  const bbox = Math.max(
    full.bounds.min.distanceTo(far.bounds.min) / size0,
    full.bounds.max.distanceTo(far.bounds.max) / size0
  )
  let iou = 1
  let area = 1
  let colour = 0
  const B = GRID / BLOCK
  for (const view of VIEWS) {
    const cell = Math.max(max[view[0]] - min[view[0]], max[view[1]] - min[view[1]]) / GRID
    const a = rasterize(full, p, min, cell, view)
    const b = rasterize(far, p, min, cell, view)
    let na = 0
    let nb = 0
    const ca = [0, 0, 0]
    const cb = [0, 0, 0]
    const ba = new Uint16Array(B * B)
    const bb = new Uint16Array(B * B)
    for (let c = 0; c < GRID * GRID; c++) {
      const block = Math.floor(Math.floor(c / GRID) / BLOCK) * B + Math.floor((c % GRID) / BLOCK)
      if (a.covered[c]) {
        na++
        ba[block]++
        for (let k = 0; k < 3; k++) ca[k] += a.color[c * 3 + k]
      }
      if (b.covered[c]) {
        nb++
        bb[block]++
        for (let k = 0; k < 3; k++) cb[k] += b.color[c * 3 + k]
      }
    }
    let inter = 0
    let union = 0
    const on = (n: number) => n >= (BLOCK * BLOCK) / 4
    for (let k = 0; k < B * B; k++) {
      if (on(ba[k]) && on(bb[k])) inter++
      if (on(ba[k]) || on(bb[k])) union++
    }
    iou = Math.min(iou, union ? inter / union : 1)
    if (Math.abs(nb / na - 1) > Math.abs(area - 1)) area = nb / na
    for (let k = 0; k < 3; k++) colour = Math.max(colour, Math.abs(srgb(cb[k] / nb) - srgb(ca[k] / na)))
  }
  return { iou, area, colour, bbox }
}

// Tolerances for the worst view: block IoU, covered area, mean colour (8-bit sRGB) and bounding box.
const IOU = 0.65
const AREA = 0.25
const COLOUR = 20
const BBOX = 0.08

test('far meshes keep the outline and average colour of the full mesh', () => {
  const report: string[] = []
  for (const [name, params] of ALL)
    for (const seed of SEEDS) {
      const [full, far] = generateTreeLevels(params, seed, [1, { maxTriangles: FAR_TRIANGLES }])
      const r = compareTrees(full, far, params)
      const line = `${name} #${seed}: IoU ${r.iou.toFixed(2)}, area x${r.area.toFixed(2)}, colour ${r.colour.toFixed(1)}/255, bbox ${(r.bbox * 100).toFixed(1)}%`
      if (process.env.FAR_MESH_REPORT) report.push(line)
      assert.ok(r.iou >= IOU && Math.abs(r.area - 1) <= AREA && r.colour <= COLOUR && r.bbox <= BBOX, line)
    }
  if (report.length) console.log(report.join('\n'))
})

test('vegetation layers draw the full mesh to 40 m, crossfading into the far mesh', async () => {
  const layers = await createVegetationLayers({
    species: [
      { name: 'oak', density: 0.5 },
      { name: 'redwood', density: 0.2 },
      { name: 'fern', density: 0.5 }
    ],
    variants: 1
  })
  for (const layer of layers) {
    const [full, far] = layer.lods
    const k = Math.min(1, Math.max(0.12, species[layer.name.split('#')[0] as keyof typeof species].height / 15))
    assert.ok(
      Math.abs(full.distance - 40 * k) < 1e-9 && full.distance <= 40,
      `${layer.name}: full mesh to ${full.distance} m`
    )
    assert.ok(Math.abs((full.fade ?? 0) - 8 * k) < 1e-9, `${layer.name}: ${full.fade} m crossfade`)
    assert.ok((far.geometry.index?.count ?? 0) / 3 <= FAR_TRIANGLES, `${layer.name}: far mesh within budget`)
    for (const m of full.material as unknown as { maskNode: unknown }[])
      assert.ok(m.maskNode, `${layer.name}: materials fade`)
  }
})
