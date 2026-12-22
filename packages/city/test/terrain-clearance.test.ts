import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World } from 'threejs-biomes'
import {
  cityModifiers,
  DEFAULT_SIZE_CLASSES,
  fieldGeometry,
  modifierPoint,
  planCity,
  resettleBuilding,
  resolveCityOptions,
  ROAD_PARTS,
  roadGeometry,
  runToEnd,
  Site,
  type SettlementSize
} from '../src/index.ts'

// Hilly ground (~37 m of relief across 600 m) on a flat world: steep junction crests, cut-and-fill frontage, bank
// approaches. Plans the settlement, lets the world apply its flatten modifiers as `City` does, then reads the ground.
const CENTER: [number, number] = [-4200, 2800]
function settle(size: SettlementSize) {
  const world = new World({ seed: 11 })
  const frame = world.frame
  const o = resolveCityOptions({ size, seed: 3, center: CENTER, radius: DEFAULT_SIZE_CLASSES[size].radius[0] })
  const plan = runToEnd(planCity(Site.frameFn(frame), o, null))
  const to = (x: number, z: number, y: number) => modifierPoint(world, frame, x, z, y)
  world.options.modifiers.push(...cityModifiers(plan, to, o.terrain, (x, z) => frame.height(x, z)))
  world.set({})
  const ground = (x: number, z: number) => frame.height(x, z)
  for (const b of plan.buildings) resettleBuilding(b, ground, o.terrain)
  return { o, plan, ground }
}

// Every top face of the mesh, sampled at its corners and centroid: the ground there must not rise above it.
function worstPokeThrough(
  mesh: { attributes: Record<string, Float32Array>; index: ArrayLike<number> },
  ground: (x: number, z: number) => number,
  skip: (vertex: number) => boolean = () => false
) {
  const { position: p, normal: n } = mesh.attributes
  const idx = mesh.index
  let worst = -Infinity
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]]
    if (n[a * 3 + 1] < 0.9 || skip(a)) continue
    for (const [wa, wb, wc] of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1 / 3, 1 / 3, 1 / 3]
    ]) {
      const at = (k: number) => p[a * 3 + k] * wa + p[b * 3 + k] * wb + p[c * 3 + k] * wc
      worst = Math.max(worst, ground(at(0), at(2)) - at(1))
    }
  }
  return worst
}

test('terrain stays under every road surface, at junction crests, frontage and bridge approaches', () => {
  for (const size of ['village', 'city'] as const) {
    const { o, plan, ground } = settle(size)
    const mesh = roadGeometry(plan.graph, plan.profiles, [0, 0], (x, z) => plan.site.height(x, z), {
      kerbHeight: o.roadLook.kerbHeight,
      offset: o.terrain.roadOffset,
      deckThickness: 1.2,
      pierSpacing: 24
    })
    // Kerb faces and bridge piers reach down into the ground by design; their tops are covered by the rest.
    const part = (v: number) => mesh.attributes.road[v * 4 + 3]
    const worst = worstPokeThrough(mesh, ground, (v) => part(v) === ROAD_PARTS.kerb || part(v) === ROAD_PARTS.concrete)
    assert.ok(worst <= 1e-3, `${size}: ground pokes ${worst.toFixed(3)} m through a road surface`)
  }
})

test('buildings stand on the flattened ground: no wall buried by a street, no gap under a wall', () => {
  for (const size of ['town', 'city'] as const) {
    const { plan, ground } = settle(size)
    let buried = -Infinity,
      gap = Infinity
    for (const b of plan.buildings) {
      if (b.stilts > 0) continue
      for (const part of b.parts) {
        const poly = part.tiers[0].polygon
        for (let i = 0; i < poly.length; i++) {
          const [ax, az] = poly[i],
            [bx, bz] = poly[(i + 1) % poly.length]
          for (let t = 0; t < 1; t += 0.1) {
            const g = ground(ax + (bx - ax) * t, az + (bz - az) * t)
            buried = Math.max(buried, g - b.base)
            gap = Math.min(gap, g - b.bottom)
          }
        }
      }
    }
    // Before: streets buried frontage walls by up to 10 m and lower neighbours' pads opened 6 m gaps under walls.
    assert.ok(buried < 0.5, `${size}: ground stands ${buried.toFixed(2)} m up a wall`)
    assert.ok(gap > 0, `${size}: ${(-gap).toFixed(2)} m gap under a wall`)
  }
})

test('farm fields lie over the ground as drawn, not under its relief', () => {
  const { o, plan, ground } = settle('farmstead')
  assert.ok(plan.farm, 'a farm on the hillside')
  const fm = o.farm
  const look = {
    rowContrast: fm.rowContrast,
    tramlines: fm.tramlines,
    yardColor: fm.yardColor,
    offset: fm.fieldOffset,
    step: fm.fieldStep
  }
  const fields = fieldGeometry(plan.farm, [0, 0], ground, look, (x, z) => plan.site.height(x, z))
  const worst = worstPokeThrough(fields, ground)
  assert.ok(worst <= 0, `ground pokes ${worst.toFixed(3)} m through a field`)
})
