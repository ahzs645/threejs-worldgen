import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type InstancedBufferGeometry, type Mesh, PerspectiveCamera } from 'three/webgpu'
import { Grass } from '../src/grass.ts'

// grass 28: tile builds sample the terrain once per grid corner, not per blade, and stop at the frame budget.

const hills = (x: number, z: number) =>
  Math.sin(x * 0.09) * 2.5 + Math.cos(z * 0.07) * 1.8 + Math.sin((x + z) * 0.21) * 0.3

function cameraAt(x: number, y: number, z: number) {
  const cam = new PerspectiveCamera()
  cam.position.set(x, y, z)
  cam.updateMatrixWorld()
  return cam
}

function blades(grass: Grass, visit: (x: number, y: number, z: number) => void) {
  for (const child of grass.object.children) {
    const mesh = child as Mesh<InstancedBufferGeometry>
    const offsets = mesh.geometry.getAttribute('aOffset')
    if (!offsets) continue
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
      visit(mesh.position.x + offsets.getX(i), offsets.getY(i), mesh.position.z + offsets.getZ(i))
    }
  }
}

test('tiles sample the terrain per grid corner, not per blade, and blades still sit on the ground', () => {
  let calls = 0
  const grass = new Grass({
    camera: cameraAt(0, hills(0, 0) + 1.7, 0),
    terrain: (x, z) => {
      calls++
      return hills(x, z)
    },
    tileSize: 25,
    maxDistance: 40,
    maxSlope: 0.8
  })
  calls = 0
  grass.update(Infinity)
  const instances = grass.stats.instances
  assert.ok(instances > 20_000, `${instances} blades`)
  // Per blade this was 1 height + 4 slope samples (more with density/colour callbacks).
  assert.ok(calls < instances / 4, `${calls} terrain samples for ${instances} blades`)

  let worst = 0
  blades(grass, (x, y, z) => {
    worst = Math.max(worst, Math.abs(y - hills(x, z)))
  })
  assert.ok(worst < 0.05, `blade base off the ground by up to ${worst.toFixed(3)} m`)
  grass.dispose()
})

test('a terrain hole still drops exactly the blades over it', () => {
  const grass = new Grass({
    camera: cameraAt(0, 1.7, 0),
    terrain: (x, z) => (Math.hypot(x - 6, z - 4) < 3.3 ? NaN : hills(x, z)),
    tileSize: 25,
    maxDistance: 30,
    clumping: 0
  })
  grass.update(Infinity)
  let n = 0
  blades(grass, (x, _y, z) => {
    assert.ok(Math.hypot(x - 6, z - 4) >= 3.3 - 1e-4, `blade at (${x}, ${z}) inside the hole`)
    n++
  })
  assert.ok(n > 0)
  grass.dispose()
})

test('the build budget holds inside a tile, so a slow terrain spreads the warm-up over frames', (t) => {
  // Charge exactly 20 µs per terrain query, independent of concurrent test workers and GC pauses.
  let elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  const slow = (x: number, z: number) => {
    elapsed += 0.02
    return hills(x, z)
  }
  const grass = new Grass({ camera: cameraAt(0, 1.7, 0), terrain: slow, tileSize: 25, maxDistance: 40 })
  const budget = 4
  let frames = 0
  let worst = 0
  let pending = Infinity
  while (pending > 0 && frames < 500) {
    const t0 = performance.now()
    grass.update(budget)
    worst = Math.max(worst, performance.now() - t0)
    const { tiles } = (grass as unknown as { stream: { tiles: Map<string, { lastCamX: number }> } }).stream
    pending = [...tiles.values()].filter((t) => Number.isNaN(t.lastCamX)).length
    frames++
  }
  assert.equal(pending, 0, 'warm-up finished')
  assert.ok(frames > 2, `warm-up took ${frames} frames`)
  // Slack: one budget check covers DEADLINE_STRIDE candidates plus the tile-centre ground samples outside the build loop.
  assert.ok(worst < budget + 6, `a frame spent ${worst.toFixed(1)} ms on a ${budget} ms budget`)
  grass.dispose()
})

test('a tile whose centre is a hole is not rebuilt every frame under a high camera (grass 29)', () => {
  let calls = 0
  const grass = new Grass({
    camera: cameraAt(12.5, 5000, 12.5),
    // A 4 m channel through the centre of tile (0, 0).
    terrain: (x, z) => {
      calls++
      return Math.hypot(x - 12.5, z - 12.5) < 2 ? NaN : hills(x, z)
    },
    tileSize: 25,
    maxDistance: 95
  })
  grass.update(Infinity)
  grass.update(Infinity)
  calls = 0
  for (let f = 0; f < 4; f++) grass.update(Infinity)
  assert.equal(calls, 0, `${calls} terrain samples in 4 frames with nothing in reach`)
  grass.dispose()
})
