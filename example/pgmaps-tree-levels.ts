// The meshes PGMaps' trees are drawn with near and far, apart from anything that needs a GPU so tests can measure them.
import { generateTreeLevels, type TreeGeometry, type TreeParams } from 'threejs-trees'

/** Triangle budgets of the simplified and coarse meshes (see `TreeDetailOptions.maxTriangles`). */
export const TRIANGLES = { simplified: 2500, coarse: 1300 }

/**
 * The full mesh, with its leaf cards as flat quads (2 triangles): the generator's cupped cards have 6, most of what made
 * a full-detail conifer 1.7 to 2.6 times as heavy. At 14 m the outline is the same and an aspen's shading too; a
 * spruce's boughs read up to a fifth darker towards the sun and a tenth lighter against it.
 */
export function fullTree(params: TreeParams, seed: number): TreeGeometry {
  const [round, flat] = generateTreeLevels(params, seed, [1, { maxTriangles: Infinity }])
  return { ...flat, trunk: round.trunk }
}

/**
 * The coarse mesh. It keeps about one leaf card in twenty by chance, and now and then drops every one at the tip: a 31 m
 * spruce came out 4 m short. Such a tree is grown again with a slightly larger budget until its crown reaches the top.
 */
export function coarseTree(params: TreeParams, seed: number): TreeGeometry {
  let tree = generateTreeLevels(params, seed, [{ maxTriangles: TRIANGLES.coarse }])[0]
  for (let k = 1.1; k < 1.45 && leafTop(tree) < 0.94 * params.height; k += 0.1) {
    tree = generateTreeLevels(params, seed, [{ maxTriangles: Math.round(TRIANGLES.coarse * k) }])[0]
  }
  return tree
}

/** Height of the highest leaf card's corner, metres; Infinity for a tree without leaves. */
function leafTop(tree: TreeGeometry): number {
  if (!tree.leaves) return Infinity
  tree.leaves.computeBoundingBox()
  return tree.leaves.boundingBox?.max.y ?? Infinity
}
