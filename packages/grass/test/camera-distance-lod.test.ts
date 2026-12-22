import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera } from 'three/webgpu'
import { Grass, type GrassLOD } from '../src/index.ts'
import type { TileStream } from '../src/grass-tiles.ts'

// common 105: grass LOD (tiles, blades per cell, segments) comes only from 3D camera distance.

const lods: GrassLOD[] = [
  { distance: 6, density: 1, segments: 4 },
  { distance: 15, density: 0.4, segments: 3 },
  { distance: 30, density: 0.12, segments: 2 },
  { distance: 50, density: 0.03, segments: 1 }
]

function field(detail?: 'full' | 'ambient') {
  const camera = new PerspectiveCamera()
  const grass = new Grass({ camera, preset: 'tallFescue', tileSize: 10, maxDistance: 50, lods, detail })
  const at = (x: number, y: number, z: number, look: [number, number, number] = [x, y - 1, z + 5]) => {
    camera.position.set(x, y, z)
    camera.lookAt(...look)
    camera.updateMatrixWorld()
    grass.update(Infinity)
    const segments = [...(grass as unknown as { stream: TileStream }).stream.tiles.values()]
      .map((t) => `${t.ix},${t.iz}:${t.segments}`)
      .sort()
    return { instances: grass.stats.instances, tiles: grass.stats.tiles, segments: segments.join(' ') }
  }
  return { grass, at }
}

test('camera LOD: moving only the camera changes the level; raising it straight up thins and then drops grass', () => {
  const { grass, at } = field()
  const ground = at(0, 1.7, 0)
  const aside = at(20, 1.7, 0)
  assert.notEqual(aside.segments, ground.segments, 'moving the camera sideways changes tile levels')

  const up20 = at(0, 20, 0)
  assert.ok(up20.instances < ground.instances * 0.6, `20 m up: ${up20.instances} vs ${ground.instances} on the ground`)
  assert.notEqual(up20.segments, ground.segments, 'raising the camera lowers the segment level below it')
  const up300 = at(0, 300, 0)
  assert.equal(up300.instances, 0, 'a camera 300 m up gets no grass below it')
  assert.equal(up300.tiles, 0, 'and streams no tiles')

  // Coming back down restores the ground-level result.
  assert.deepEqual(at(0, 1.7, 0), ground)
  grass.dispose()
})

test('camera LOD: moving only the look-at target (camera fixed) changes nothing', () => {
  const { grass, at } = field()
  const a = at(3, 1.7, -2, [3, 0, 10])
  for (const look of [
    [40, 0, -2],
    [-30, 5, -40],
    [3, -50, -1]
  ] as [number, number, number][])
    assert.deepEqual(at(3, 1.7, -2, look), a, `target ${look}`)
  grass.dispose()
})

test('camera LOD: detail tier applies no flat density multiplier outside the distance curve', () => {
  // Same lods and range: the tier must not scale blade counts on its own.
  const full = field('full')
  const ambient = field('ambient')
  assert.equal(ambient.at(0, 1.7, 0).instances, full.at(0, 1.7, 0).instances)
  full.grass.dispose()
  ambient.grass.dispose()
})
