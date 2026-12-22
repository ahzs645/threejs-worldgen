import assert from 'node:assert/strict'
import test from 'node:test'
import { isJobCancelled, jobKind, WorldWorkers, type JobHandler, type WorkerLike } from '../src/world-workers.ts'
import { channelWorker } from './channel-worker.ts'

const ECHO = jobKind<string, string>('echo')

/** A one-worker pool that hands out one job at a time and records the order jobs ran in. */
function serialPool(extra: Record<string, JobHandler> = {}) {
  const ran: string[] = []
  const pool = new WorldWorkers({
    createWorker: () =>
      channelWorker({
        [ECHO]: (s: string) => {
          ran.push(s)
          return { result: s }
        },
        ...extra
      }),
    count: 1,
    jobsPerWorker: 1
  })
  return { pool, ran }
}

test('WorldWorkers runs waiting jobs lowest priority first, equal priorities in order', async () => {
  const { pool, ran } = serialPool()
  await Promise.all([
    pool.run(ECHO, 'far', { priority: 5 }),
    pool.run(ECHO, 'near', { priority: 1 }),
    pool.run(ECHO, 'mid', { priority: 3 }),
    pool.run(ECHO, 'near too', { priority: 1 })
  ])
  assert.deepEqual(ran, ['near', 'near too', 'mid', 'far'])
  pool.dispose()
})

test('WorldWorkers queues a key once; running it again while it waits only updates its priority', async () => {
  const { pool, ran } = serialPool()
  const first = pool.run(ECHO, 'tile', { key: 'tile', priority: 5 })
  const other = pool.run(ECHO, 'other', { priority: 3 })
  const again = pool.run(ECHO, 'tile again', { key: 'tile', priority: 1 })
  assert.equal(again, first)
  assert.equal(await again, 'tile')
  await other
  assert.deepEqual(ran, ['tile', 'other'])
  pool.dispose()
})

test('WorldWorkers cancel drops a waiting job before it runs; a running job finishes', async () => {
  const { pool, ran } = serialPool()
  const a = pool.run(ECHO, 'a', { key: 'a' })
  const b = pool.run(ECHO, 'b', { key: 'b' })
  const c = pool.run(ECHO, 'c', { key: 'c' })
  await Promise.resolve() // jobs start on the next microtask: 'a' is now running
  assert.equal(pool.cancel('a'), false, 'a running job cannot be cancelled')
  assert.equal(pool.cancel('b'), true)
  assert.equal(pool.cancel('b'), false, 'already gone')
  await assert.rejects(b, (err) => isJobCancelled(err))
  assert.equal(await a, 'a')
  assert.equal(await c, 'c')
  assert.deepEqual(ran, ['a', 'c'])
  pool.dispose()
})

test('WorldWorkers results come back with their buffers transferred, not copied', async () => {
  const BUFFER = jobKind<number, { values: Float32Array }>('buffer')
  let sent: Float32Array | null = null
  const { pool } = serialPool({
    [BUFFER]: (n: number) => {
      sent = new Float32Array(n).fill(7)
      return { result: { values: sent }, transfer: [sent.buffer] }
    }
  })
  const { values } = await pool.run(BUFFER, 4)
  assert.deepEqual([...values], [7, 7, 7, 7])
  assert.equal(sent!.byteLength, 0, "the worker's buffer is detached: it moved instead of being copied")
  pool.dispose()
})

test('WorldWorkers shares a value with every worker before later jobs', async () => {
  const READ = jobKind<string, unknown>('read')
  const pool = new WorldWorkers({
    createWorker: () => channelWorker({ [READ]: (key: string, shared) => ({ result: shared.get(key) }) }),
    count: 3,
    jobsPerWorker: 1
  })
  pool.share('world', { seed: 7 })
  const got = await Promise.all([0, 1, 2].map(() => pool.run(READ, 'world')))
  assert.deepEqual(got, [{ seed: 7 }, { seed: 7 }, { seed: 7 }])
  pool.share('world', undefined)
  assert.equal(await pool.run(READ, 'world'), undefined)
  pool.dispose()
})

test('WorldWorkers rejects a job whose handler throws and keeps serving', async () => {
  const BOOM = jobKind<null, never>('boom')
  const { pool } = serialPool({
    [BOOM]: () => {
      throw new Error('bad tile')
    }
  })
  await assert.rejects(pool.run(BOOM, null), /bad tile/)
  assert.equal(await pool.run(ECHO, 'after'), 'after')
  pool.dispose()
})

test('WorldWorkers drops a worker that fails to load; with none left its jobs reject', async () => {
  let fail: ((e: ErrorEvent) => void) | null | undefined
  const broken: WorkerLike = {
    postMessage() {},
    onmessage: null,
    set onerror(f: ((e: ErrorEvent) => void) | null | undefined) {
      fail = f
    },
    terminate() {}
  }
  const pool = new WorldWorkers({ createWorker: () => broken, count: 1 })
  const job = pool.run(ECHO, 'lost')
  await Promise.resolve()
  fail!({ message: 'script failed to load' } as ErrorEvent)
  await assert.rejects(job, /script failed to load/)
  assert.equal(pool.size, 0)
  await assert.rejects(pool.run(ECHO, 'later'), /no live workers/)
})

test('WorldWorkers sizes itself from hardwareConcurrency: one core for the main thread, 1 to 8 workers', () => {
  const nav = globalThis.navigator
  try {
    for (const [cores, expected] of [
      [1, 1],
      [4, 3],
      [48, 8]
    ]) {
      Object.defineProperty(nav, 'hardwareConcurrency', { value: cores, configurable: true })
      let made = 0
      const pool = new WorldWorkers({ createWorker: () => (made++, channelWorker({})) })
      assert.equal(made, expected, `${cores} cores`)
      assert.equal(pool.size, expected)
      pool.dispose()
    }
  } finally {
    delete (nav as { hardwareConcurrency?: number }).hardwareConcurrency
  }
})
