import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as heightfield from 'threejs-heightfield'
import * as water from '../src/index.ts'

test('water re-exports the routing primitives from heightfield (same functions, not copies)', () => {
  assert.equal(water.fillDepressions, heightfield.fillDepressions)
  assert.equal(water.flowReceivers, heightfield.flowReceivers)
  assert.equal(water.flowAccumulation, heightfield.flowAccumulation)
  assert.equal(water.monotoneBed, heightfield.monotoneBed)
})
