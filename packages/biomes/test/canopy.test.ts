import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BIOMES,
  buildChunk,
  canopySlot,
  canopyWindow,
  COVER_CELLS,
  coverAt,
  CoverLattice,
  coverSpacing,
  enteringTiles,
  World
} from '../src/index.ts'

const TILE_BYTES = COVER_CELLS * COVER_CELLS * 2

test('the canopy clipmap follows the camera in whole lattice tiles, writing only the tiles that enter it', () => {
  const tiles = 8
  const ts = COVER_CELLS * coverSpacing(1) // 2048 m
  const start = canopyWindow(100, -300, ts, tiles)
  // The camera sits within half a tile of the window's centre.
  for (const [v, s] of [
    [100, start[0]],
    [-300, start[1]]
  ])
    assert.ok(Math.abs(v / ts - (s + tiles / 2)) <= 0.5)
  assert.equal(enteringTiles(start, tiles).length, tiles * tiles, 'a new window writes every tile')

  // A lattice cell's move, and a hover at the window's switch point, write nothing.
  assert.deepEqual(canopyWindow(132, -300, ts, tiles, start), start)
  const edge = (start[0] + tiles / 2 + 0.5) * ts
  let prev = start
  for (const x of [edge - 1, edge + 1, edge - 1, edge + 1]) {
    const next = canopyWindow(x, -300, ts, tiles, prev)
    assert.deepEqual(next, start, 'no row is rewritten for a camera hovering at a tile edge')
    prev = next
  }

  // One tile east: one column of tiles enters, into the slots of the column that left; the others keep theirs.
  const east = canopyWindow(100 + 1.8 * ts, -300, ts, tiles, start)
  assert.deepEqual(east, [start[0] + 2, start[1]])
  const enter = enteringTiles(east, tiles, start)
  assert.equal(enter.length, 2 * tiles)
  const left = enteringTiles(start, tiles, east)
  const slots = (list: [number, number][]) => list.map(([x, z]) => canopySlot(x, z, tiles).join()).sort()
  assert.deepEqual(slots(enter), slots(left), 'entering tiles reuse exactly the leaving tiles’ texels')
  for (const [x, z] of enter) assert.ok(x >= start[0] + tiles, `tile ${x},${z} is new`)
})

test('a 100 m/s flight writes a few KB of canopy cover per frame on average, one column of tiles at most', () => {
  // The default clipmap: levels 1, 3 and 5 (32, 128 and 512 m points), 512 points (8 tiles) per side.
  const tiles = 8
  const levels = [1, 3, 5].map((l) => ({ ts: COVER_CELLS * coverSpacing(l), start: null as [number, number] | null }))
  let bytes = 0
  let peak = 0
  const frames = 60 * 120
  for (let f = 0; f < frames; f++) {
    // Two minutes heading east-north-east at 100 m/s, 60 frames a second.
    const x = 5000 + f * (100 / 60) * 0.92
    const z = -2000 - f * (100 / 60) * 0.39
    let frame = 0
    for (const l of levels) {
      const next = canopyWindow(x, z, l.ts, tiles, l.start)
      if (f > 0) frame += enteringTiles(next, tiles, l.start).length * TILE_BYTES
      l.start = next
    }
    bytes += frame
    peak = Math.max(peak, frame)
  }
  const perFrameKB = bytes / (frames - 1) / 1024
  assert.ok(perFrameKB < 1, `average ${perFrameKB.toFixed(2)} KB/frame`)
  // Each level moves its window at most one tile per axis at a time: a row plus a column of tiles.
  assert.ok(peak <= (2 * tiles - 1) * TILE_BYTES * levels.length, `peak ${peak / 1024} KB in one frame`)
})

test('terrain chunks carry the canopy colour of the biomes that grow trees there', () => {
  const world = new World({ seed: 2 })
  const chunk = buildChunk(world, { face: -1, level: 2, x: 1, y: 1 }, { resolution: 9, rootSize: 4096, skirt: 0.03 })
  assert.equal(chunk.canopy.length, (chunk.positions.length / 3) * 4)
  for (let v = 0; v < chunk.canopy.length; v += 4) {
    assert.equal(chunk.canopy[v + 3], 255)
    // A green, as every canopy colour in the biome table is.
    assert.ok(chunk.canopy[v + 1] > chunk.canopy[v] && chunk.canopy[v + 1] > chunk.canopy[v + 2])
  }
  assert.ok(
    BIOMES.filter((b) => (b.cover ?? 0) >= 0.3).every((b) => b.canopy),
    'every wooded biome sets one'
  )
})

test('canopy lattices load no land use: their coarse levels span hundreds of kilometres', async () => {
  const world = new World({ seed: 2 })
  const radii: number[] = []
  world.landUse = {
    data: null,
    at: (_x, _z, out) => out,
    request: async (_x, _z, radius) => void radii.push(radius)
  }
  await new CoverLattice({ world, level: 5, sampled: false }).request(0, 0, 0)
  assert.deepEqual(radii, [], 'a lattice read only from its tiles')
  await new CoverLattice({ world, level: 5 }).request(0, 0, 0)
  assert.deepEqual(radii, [0], 'a sampled lattice still loads it')
})

test('cover reads land use only on lattices no coarser than a farmland parcel (common 140)', () => {
  const world = new World({ seed: 2 })
  let reads = 0
  world.landUse = {
    data: null,
    at: (_x, _z, out) => {
      reads++
      return out
    },
    request: async () => {}
  }
  const parcel = world.options.cover.farmland.parcel
  for (let level = 0; level <= 5; level++) {
    reads = 0
    for (let i = 0; i < 20; i++) coverAt(world, i * 997, -i * 613, undefined, level)
    if (coverSpacing(level) <= parcel) assert.ok(reads > 0, `level ${level} reads land use`)
    else assert.equal(reads, 0, `level ${level} (${coverSpacing(level)} m) reads none`)
  }
})
