import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash, hashString } from 'threejs-scatter'
import { generateTreeLevels, type TreeGeometry, type TreeParams } from 'threejs-trees'
import { drawLeafImage } from '../packages/trees/src/leaf-texture.ts'
import { binCrownWidth, binSeed, TREE_HEIGHT_LADDER } from './pgmaps-tree-bins.ts'
import { coarseTree, fullTree, TRIANGLES } from './pgmaps-tree-levels.ts'
import { recipe } from './pgmaps-tree-recipes.ts'

// An upstream merge once thinned every aspen, birch and cottonwood by a third without failing a test: the leaf images
// and the species presets had changed, not this code. So the trees are drawn here as PGMaps draws them (its recipes,
// seeds, levels and the package's leaf images cut out at 0.5), side on, and what a viewer sees is measured.

/** Side-on pixel size, metres. */
const PIXEL = 0.08
const HEIGHTS = [16, 22, 31]

/**
 * Per species: PGMaps' crown base and crown ratio, the least share of the inventory's crown outline that leaves cover,
 * and how much wider than the inventory's crown the drawn one may be (conifers' boughs overhang a narrow cone's foot).
 * With the species presets of that merge the full meshes at 16, 22 and 31 m covered 17, 22 and 16 % (aspen), 21, 18 and
 * 18 % (birch), 41, 30 and 28 % (cottonwood), 32-38 % (pine) and 60-66 % (spruce): every species here failed.
 */
const SPECIES: Record<string, { base: number; ratio: number; cover: number; widest: number }> = {
  aspen: { base: 0.44, ratio: 0.22, cover: 0.28, widest: 1.1 },
  birch: { base: 0.48, ratio: 0.2, cover: 0.25, widest: 1.1 },
  cottonwood: { base: 0.42, ratio: 0.24, cover: 0.44, widest: 1.1 },
  pine: { base: 0.54, ratio: 0.14, cover: 0.58, widest: 1.5 },
  spruce: { base: 0.3, ratio: 0.17, cover: 0.72, widest: 1.5 },
  fir: { base: 0.25, ratio: 0.12, cover: 0.6, widest: 1.45 },
  douglasFir: { base: 0.36, ratio: 0.2, cover: 0.76, widest: 1.45 },
  hemlock: { base: 0.28, ratio: 0.19, cover: 0.85, widest: 1.5 },
  blackSpruce: { base: 0.3, ratio: 0.09, cover: 0.64, widest: 1.8 }
}

/** What the leaf cards draw, side on: the share of the crown's outline covered, the drawn width and the top. */
function drawnCrown(tree: TreeGeometry, p: TreeParams) {
  assert.ok(tree.leaves?.index, 'the tree has leaves')
  const position = tree.leaves.attributes.position.array
  const uv = tree.leaves.attributes.uv.array
  const index = tree.leaves.index.array
  const image = leafImage(p)
  const size = Math.sqrt(image.length / 4)
  const columns = Math.ceil((p.crownRadius * 6) / PIXEL)
  const rows = Math.ceil((p.height + 4) / PIXEL)
  const drawn = new Uint8Array(columns * rows)
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i], index[i + 1], index[i + 2]]
    const x = [a, b, c].map((v) => position[v * 3] / PIXEL + columns / 2)
    const y = [a, b, c].map((v) => position[v * 3 + 1] / PIXEL)
    const area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0])
    if (Math.abs(area) < 1e-6) continue
    const bottom = Math.max(0, Math.ceil(Math.min(...y)))
    const top = Math.min(rows - 1, Math.max(...y))
    const left = Math.max(0, Math.ceil(Math.min(...x)))
    const right = Math.min(columns - 1, Math.max(...x))
    for (let row = bottom; row <= top; row++) {
      for (let column = left; column <= right; column++) {
        const s = ((column - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (row - y[0])) / area
        const t = ((x[1] - x[0]) * (row - y[0]) - (column - x[0]) * (y[1] - y[0])) / area
        if (s < 0 || t < 0 || s + t > 1) continue
        const at = (k: 0 | 1) => {
          const value = uv[a * 2 + k] * (1 - s - t) + uv[b * 2 + k] * s + uv[c * 2 + k] * t
          return Math.min(size - 1, Math.max(0, Math.floor(value * size)))
        }
        if (image[(at(1) * size + at(0)) * 4 + 3] > 127) drawn[row * columns + column] = 1
      }
    }
  }
  let outline = 0
  let covered = 0
  let left = columns
  let right = 0
  let top = 0
  for (let row = 0; row < rows; row++) {
    const up = (row * PIXEL - p.trunkHeight) / p.crownHeight
    const share = up < 0 || up > 1 ? 0 : p.crownShape === 'cone' ? 1 - up : Math.sqrt(1 - (2 * up - 1) ** 2)
    for (let column = 0; column < columns; column++) {
      const on = drawn[row * columns + column] === 1
      if (Math.abs(column - columns / 2) * PIXEL < share * p.crownRadius) {
        outline++
        if (on) covered++
      }
      if (!on) continue
      left = Math.min(left, column)
      right = Math.max(right, column)
      top = row
    }
  }
  return { cover: covered / outline, width: (right - left) * PIXEL, top: top * PIXEL }
}

const images = new Map<string, ReturnType<typeof drawLeafImage>['data']>()
function leafImage(p: TreeParams) {
  const key = `${p.leafShape}/${p.leafStyle}`
  let image = images.get(key)
  if (!image) images.set(key, (image = drawLeafImage(p.leafShape, 128, p.leafStyle).data))
  return image
}

const triangles = (tree: TreeGeometry) => ((tree.leaves?.index?.count ?? 0) + (tree.trunk?.index?.count ?? 0)) / 3

for (const [name, want] of Object.entries(SPECIES)) {
  test(`${name}: every level draws the inventory's crown, as full near as far`, () => {
    for (const height of HEIGHTS) {
      const bin = TREE_HEIGHT_LADDER.indexOf(height)
      const width = binCrownWidth(name, bin, want.ratio)
      const p = recipe(name, height, width, want.base)
      const seed = hash(binSeed(name, bin), hashString(`${name}@${height}`), 0)
      const levels = [
        fullTree(p, seed),
        generateTreeLevels(p, seed, [{ maxTriangles: TRIANGLES.simplified }])[0],
        coarseTree(p, seed)
      ]
      const crowns = levels.map((tree) => drawnCrown(tree, p))
      crowns.forEach((crown, i) => {
        const what = `${name} ${height} m, ${['full', 'simplified', 'coarse'][i]}`
        const seen = `cover ${crown.cover.toFixed(2)}, ${(crown.width / width).toFixed(2)} x the width, top at ${(crown.top / height).toFixed(2)}`
        if (process.env.CROWNS) console.log(what, seen, triangles(levels[i]))
        assert.ok(crown.cover >= want.cover, `${what}: too thin (${seen})`)
        assert.ok(crown.width > 0.8 * width && crown.width < want.widest * width, `${what}: width (${seen})`)
        assert.ok(crown.top > 0.94 * height && crown.top < 1.09 * height, `${what}: height (${seen})`)
      })
      const covers = crowns.map((crown) => crown.cover)
      // Conifers' far cards overlap less than the many they stand for: 31 m pine 1.32 (1.39 before that merge).
      const most = p.leafShape === 'needle' ? 1.35 : 1.2
      assert.ok(Math.max(...covers) / Math.min(...covers) < most, `${name} ${height} m: levels differ, ${covers}`)
      assert.ok(triangles(levels[0]) < 650 * height, `${name} ${height} m: ${triangles(levels[0])} triangles near`)
      assert.ok(triangles(levels[1]) <= TRIANGLES.simplified, `${name} ${height} m: simplified over budget`)
      assert.ok(triangles(levels[2]) <= 1.45 * TRIANGLES.coarse, `${name} ${height} m: coarse over budget`)
      for (const tree of levels) for (const g of [tree.leaves, tree.trunk, tree.fruit]) g?.dispose()
    }
  })
}

test('broadleaves are a mid green, pale-barked aspen and birch', () => {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  for (const name of ['aspen', 'birch', 'cottonwood']) {
    const p = recipe(name, 22, 7, 0.44)
    const [r, g, b] = rgb(p.leafColor)
    assert.ok(g > r && r > b, `${name} leaves ${p.leafColor}`)
    assert.ok(g > 110 && g < 160 && r / g < 0.85 && b / g < 0.6, `${name} leaves ${p.leafColor}`)
    if (name !== 'cottonwood') assert.ok(Math.min(...rgb(p.barkColor)) > 160, `${name} bark ${p.barkColor}`)
  }
})
