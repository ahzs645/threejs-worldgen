import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, type Mesh } from 'three/webgpu'
import { chunkId } from '../src/chunk.ts'
import { World } from '../src/world.ts'
import { WorldTerrain } from '../src/terrain.ts'
import { biomesJobs, CHUNK_JOB, type ChunkJob } from '../src/worker-jobs.ts'
import { WorldWorkers } from '../src/world-workers.ts'
import { channelWorker } from './channel-worker.ts'

test('WorldTerrain keeps the drawn chunk set stable under a static camera past keepAlive', () => {
  // Split ancestors are never drawn, so `keepAlive` used to evict them; the LOD walk then lost their bounds,
  // fell back to coarse parents for a few frames (torn hills, buried props) and rebuilt them, every keepAlive.
  const world = new World({ seed: 3 })
  const camera = new PerspectiveCamera()
  camera.position.set(10, 25, 10)
  camera.updateMatrixWorld()
  const keepAlive = 4
  const terrain = new WorldTerrain({
    world,
    camera,
    resolution: 9,
    rootSize: 512,
    minChunkSize: 16,
    viewDistance: 600,
    keepAlive
  })
  const drawn = () =>
    terrain.object.children
      .filter((m) => m.visible)
      .map((m) => m.name)
      .sort()
      .join()
  for (let i = 0; i < 40 && (i === 0 || terrain.stats.queued > 0); i++) terrain.update(1e9)
  assert.equal(terrain.stats.queued, 0, 'terrain converged')
  const settled = drawn()
  const cached = terrain.stats.cached
  for (let frame = 0; frame < keepAlive * 4; frame++) {
    terrain.update(1e9)
    assert.equal(drawn(), settled, `drawn chunks changed on static frame ${frame}`)
    assert.equal(terrain.stats.cached, cached, `chunk cache churned on static frame ${frame}`)
  }
  terrain.dispose()
})

test('WorldTerrain.distanceBelow bounds how near anything lower than the drawn terrain can show', () => {
  const world = new World({ seed: 3 })
  const camera = new PerspectiveCamera()
  camera.position.set(10, 25, 10)
  camera.updateMatrixWorld()
  const terrain = new WorldTerrain({ world, camera, resolution: 9, rootSize: 512, minChunkSize: 16, viewDistance: 600 })
  assert.equal(terrain.distanceBelow(1e9), 0, 'nothing drawn yet: no bound')
  for (let i = 0; i < 40 && (i === 0 || terrain.stats.queued > 0); i++) terrain.update(1e9)
  assert.equal(terrain.distanceBelow(-1e9), Infinity, 'every drawn chunk stays above')
  const under = terrain.distanceBelow(1e9)
  assert.ok(under >= 0 && under < 25, `the chunk under the camera is within its height (${under})`)
  // Chunks reaching below their own ground level farther out are never nearer than the one underfoot.
  const ground = world.sample(10, 10).elevation
  assert.ok(terrain.distanceBelow(ground - 50) >= under)
  terrain.object.visible = false
  assert.equal(terrain.distanceBelow(-1e9), 0, 'hidden terrain bounds nothing')
  terrain.dispose()
})

/** Runs frames until nothing is queued or building (workers answer between frames). */
async function settle(terrain: WorldTerrain) {
  for (let i = 0; i < 400; i++) {
    terrain.update(1e9)
    if (i > 0 && terrain.stats.queued + terrain.stats.building === 0) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  assert.fail('terrain did not settle')
}

const drawnGeometry = (terrain: WorldTerrain) =>
  Object.fromEntries(
    (terrain.object.children as Mesh[])
      .filter((m) => m.visible)
      .map((m) => [m.name, [m.geometry.getAttribute('position').array, m.geometry.index!.array]])
  )

test('WorldTerrain built on a worker pool draws exactly what it draws built on the main thread', async () => {
  const world = new World({ seed: 3 })
  const camera = new PerspectiveCamera()
  camera.position.set(10, 25, 10)
  camera.updateMatrixWorld()
  const settings = { resolution: 9, rootSize: 512, minChunkSize: 16, viewDistance: 600 }
  const main = new WorldTerrain({ world, camera, ...settings })
  await settle(main)
  const pool = new WorldWorkers({ createWorker: () => channelWorker(biomesJobs), count: 2 })
  // Chunk scheduling only: no canopy cover jobs on the pool.
  const pooled = new WorldTerrain({ world, camera, pool, ...settings, canopy: { enabled: false } })
  await settle(pooled)
  const expected = drawnGeometry(main)
  assert.ok(Object.keys(expected).length > 4)
  assert.deepEqual(drawnGeometry(pooled), expected)
  main.dispose()
  pooled.dispose()
  pool.dispose()
})

test('WorldTerrain drops waiting chunk jobs once the camera has left those chunks', async () => {
  const world = new World({ seed: 3 })
  const camera = new PerspectiveCamera()
  camera.position.set(10, 25, 10)
  camera.updateMatrixWorld()
  const built: string[] = []
  const pool = new WorldWorkers({
    createWorker: () =>
      channelWorker({
        [CHUNK_JOB]: (job: ChunkJob, shared) => {
          built.push(chunkId(job.key))
          return biomesJobs[CHUNK_JOB](job, shared)
        }
      }),
    count: 1,
    jobsPerWorker: 1
  })
  const terrain = new WorldTerrain({
    world,
    camera,
    pool,
    resolution: 9,
    rootSize: 512,
    viewDistance: 600,
    canopy: { enabled: false } // chunk jobs only
  })
  terrain.update()
  assert.ok(terrain.stats.building > 1, 'several chunks wait at the start')
  await Promise.resolve() // the pool hands out the first job
  camera.position.set(50_000, 25, 50_000)
  camera.updateMatrixWorld()
  await settle(terrain)
  const nearStart = built.filter((id) => {
    const [, level, x, y] = id.split('/').map(Number)
    const size = 512 / 2 ** level
    return Math.hypot((x + 0.5) * size, (y + 0.5) * size) < 5000
  })
  assert.equal(nearStart.length, 1, 'only the job already running at the start was built')
  assert.ok(built.length > nearStart.length, 'the new view was built')
  terrain.dispose()
  pool.dispose()
})

test('WorldTerrain on a busy pool rebuilds every chunk a world change made stale', async () => {
  const world = new World({ seed: 3 })
  const camera = new PerspectiveCamera()
  camera.position.set(10, 25, 10)
  camera.updateMatrixWorld()
  // One job at a time, so the stale rebuilds wait across frames while their chunks keep drawing.
  const pool = new WorldWorkers({ createWorker: () => channelWorker(biomesJobs), count: 1, jobsPerWorker: 1 })
  const terrain = new WorldTerrain({
    world,
    camera,
    pool,
    resolution: 9,
    rootSize: 512,
    viewDistance: 600,
    canopy: { enabled: false } // chunk jobs only
  })
  await settle(terrain)
  world.set({ seed: 4 })
  await settle(terrain)
  type Cached = { data?: { version: number }; mesh?: Mesh }
  const entries = (terrain as unknown as { entries: Map<string, Cached> }).entries
  const drawn = [...entries].filter(([, e]) => e.mesh?.visible)
  assert.ok(drawn.length > 1)
  const old = drawn.filter(([, e]) => e.data?.version !== world.version).map(([id]) => id)
  assert.deepEqual(old, [], 'drawn chunks still built from the old world')
  terrain.dispose()
  pool.dispose()
})
