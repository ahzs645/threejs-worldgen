import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyForestLight, canopyGain, groundGain, floorMix, cutRGB } from './pgmaps-forest-light.ts'

test('material gains never change one another and defaults remove the forest palette', () => {
  applyForestLight({ canopyEV: 1, groundEV: -1, floor: { litter: 0, moss: 0, cut: 0xff0000 } })
  assert.deepEqual([canopyGain.value, groundGain.value, floorMix.value], [2, 0.5, 1])
  assert.deepEqual(cutRGB.value.toArray(), [1, 0, 0])
  applyForestLight({ canopyEV: Infinity, floor: { cut: 0 } })
  assert.deepEqual([canopyGain.value, groundGain.value, floorMix.value], [1, 1, 0])
})
