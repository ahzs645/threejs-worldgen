import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StageTimeout, StageTracker, within } from './pgmaps-stage.ts'

test('a stage that never answers fails with its name once its limit runs out', async () => {
  const never = new Promise<number>(() => {})
  const tracker = new StageTracker()
  tracker.set('frame 2 of 3')
  const failed = within(never, 20, () => `${tracker.current}: reading back the passes`)
  tracker.set('frame 3 of 3')
  await assert.rejects(failed, (error: unknown) => {
    assert.ok(error instanceof StageTimeout)
    assert.equal(error.stage, 'frame 3 of 3: reading back the passes', 'named when the limit runs out')
    assert.match(error.message, /^The capture stopped at frame 3 of 3: reading back the passes: no answer in 0 s\.$/)
    return true
  })
  await assert.rejects(
    within(never, 10, 'building the ground', "the scene's build"),
    /The scene's build stopped at building the ground/
  )
})

test('a stage that answers in time gives its value or its own error, and its timer is cleared', async () => {
  let cleared = 0
  const timers = {
    set: ((fn: () => void, ms: number) => setTimeout(fn, ms)) as typeof setTimeout,
    clear: ((t: ReturnType<typeof setTimeout>) => {
      cleared++
      clearTimeout(t)
    }) as typeof clearTimeout
  }
  assert.equal(await within(Promise.resolve(7), 1000, 'x', undefined, timers), 7)
  await assert.rejects(
    within(Promise.reject(new Error('lost the device')), 1000, 'x', undefined, timers),
    /lost the device/
  )
  assert.equal(cleared, 2)
  // No limit: the work itself.
  const work = Promise.resolve(1)
  assert.equal(within(work, 0, 'x'), work)
  assert.equal(within(work, Number.POSITIVE_INFINITY, 'x'), work)
})

test("the default timers work where setTimeout must not be called as another object's method (browsers)", async () => {
  const real = globalThis.setTimeout
  // A browser's setTimeout throws "Illegal invocation" when `this` is neither the global object nor undefined.
  globalThis.setTimeout = function (this: unknown, ...args: Parameters<typeof setTimeout>) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation')
    return real(...args)
  } as typeof setTimeout
  try {
    assert.equal(await within(Promise.resolve(3), 1000, 'x'), 3)
  } finally {
    globalThis.setTimeout = real
  }
})
