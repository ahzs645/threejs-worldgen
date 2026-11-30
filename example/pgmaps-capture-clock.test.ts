import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  REPLY_RESERVE_MS,
  REPLY_RESERVE_PER_FRAME_MS,
  replyDeadline,
  sampleDeadline,
  WATCHDOG_LEAD_MS,
  watchdogDelay
} from './pgmaps-capture-clock.ts'

test('a request without time left keeps the capture its own budget and the watchdog its own delay', () => {
  for (const left of [undefined, null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, '9000'])
    assert.equal(replyDeadline(1000, left), null)
  assert.equal(sampleDeadline(5000, 120_000, null, 3), 125_000)
  assert.equal(watchdogDelay(1000, null, 170_000), 170_000)
})

test("a build that ate PGMaps' clock cuts the samples so the reply still arrives in time", () => {
  // PGMaps posted the scene at 0 and waits 180 s; the build and first frame took 70 s, the request came at 72 s.
  const arrivedAt = 72_000
  const replyBy = replyDeadline(arrivedAt, 180_000 - arrivedAt)
  assert.equal(replyBy, 180_000)
  const settledAt = 72_500
  const deadline = sampleDeadline(settledAt, 120_000, replyBy, 3)
  assert.equal(deadline, 180_000 - REPLY_RESERVE_MS - 3 * REPLY_RESERVE_PER_FRAME_MS)
  assert.ok(deadline < settledAt + 120_000)
  // The watchdog answers before PGMaps stops listening, not 170 s after the request.
  assert.equal(watchdogDelay(arrivedAt, replyBy, 170_000), 180_000 - WATCHDOG_LEAD_MS - arrivedAt)
})

test('time left beyond the own budget changes nothing, and a deadline already past keeps the first sample', () => {
  assert.equal(sampleDeadline(1000, 120_000, 1000 + 15 * 60_000, 2), 121_000)
  // A caller that waits longer (PGMaps' background renders: 15 min) is not answered with an error at 170 s.
  assert.equal(watchdogDelay(0, 15 * 60_000, 170_000), 15 * 60_000 - WATCHDOG_LEAD_MS)
  assert.equal(sampleDeadline(50_000, 120_000, 40_000, 4), 50_000)
  assert.equal(watchdogDelay(50_000, 40_000, 170_000), 0)
})
