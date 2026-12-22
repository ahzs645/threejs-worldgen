import assert from 'node:assert/strict'
import test from 'node:test'
import { bakeCloudNoiseSlab, bakeCloudNoiseVolume, ensureCloudVolumeAsync } from '../src/cloud-noise.ts'
import { handleCloudNoiseMessage } from '../src/cloud-noise-worker.ts'

/** In-process stand-in for `cloud-noise-worker.ts`, using the same message handler. */
function fakeWorker(): Worker {
  const w = {
    onmessage: null as ((e: MessageEvent) => void) | null,
    onerror: null,
    postMessage(msg: Parameters<typeof handleCloudNoiseMessage>[0]) {
      const data = handleCloudNoiseMessage(msg)
      setTimeout(() => w.onmessage?.({ data } as MessageEvent), 0)
    },
    terminate() {}
  }
  return w as unknown as Worker
}

test('bakeCloudNoiseSlab returns exactly the z-slices of the full volume', () => {
  const n = 16
  const full = bakeCloudNoiseVolume(n, 5)
  const slab = bakeCloudNoiseSlab(n, 5, 6, 11)
  assert.deepEqual(slab, full.subarray(6 * n * n * 4, 11 * n * n * 4))
})

test('ensureCloudVolumeAsync in workers matches the main-thread bake byte-for-byte', async () => {
  const n = 16
  const seed = 4242
  let made = 0
  const progress: number[] = []
  const out = await ensureCloudVolumeAsync(n, seed, {
    workers: 3,
    createWorker: () => (made++, fakeWorker()),
    onProgress: (f) => progress.push(f)
  })
  assert.equal(made, 3)
  assert.deepEqual(out, bakeCloudNoiseVolume(n, seed))
  assert.equal(progress[progress.length - 1], 1)
})

test('ensureCloudVolumeAsync shares one in-flight bake and falls back when workers fail', async () => {
  const n = 12
  const seed = 777
  const opts = {
    createWorker: (): Worker => {
      throw new Error('no workers')
    }
  }
  const [a, b] = await Promise.all([ensureCloudVolumeAsync(n, seed, opts), ensureCloudVolumeAsync(n, seed, opts)])
  assert.equal(a, b)
  assert.deepEqual(a, bakeCloudNoiseVolume(n, seed))
})
