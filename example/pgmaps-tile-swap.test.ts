import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tileSwap, MAX_TILE_HOLD_MS } from './pgmaps-tile-swap.ts'

function fixture() {
  const resident = new Map<string, string>()
  const shown: string[] = [],
    dropped: string[] = [],
    masks: string[][] = []
  const swap = tileSwap(
    resident,
    (item) => shown.push(item),
    (item) => dropped.push(item),
    () => masks.push([...resident.keys()])
  )
  swap.stage([], [['a', 'old']], true, 0)
  return { swap, shown, dropped, masks }
}
test('show cold tile immediately, then publish a camera change and its mask in one step', () => {
  const { swap, shown, dropped, masks } = fixture()
  swap.stage(['a'], [['b', 'east']], true, 1)
  swap.publish(MAX_TILE_HOLD_MS)
  assert.deepEqual(masks, [['a']])
  assert.deepEqual(dropped, [])
  swap.stage([], [['c', 'west']], false, MAX_TILE_HOLD_MS)
  assert.deepEqual(masks, [['a'], ['b', 'c']])
  assert.deepEqual(shown, ['old', 'east', 'west'])
  assert.deepEqual(dropped, ['old'])
})
test('bounded wait and disposal keep only the latest pending version', () => {
  const { swap, dropped, masks } = fixture()
  swap.stage([], [['a', 'v2']], true, 10)
  swap.stage([], [['a', 'v3']], true, 20)
  swap.publish(10 + MAX_TILE_HOLD_MS)
  assert.deepEqual(masks, [['a'], ['a']])
  swap.stage(['a'], [['b', 'v4']], true, 1000)
  swap.dispose()
  assert.deepEqual(dropped, ['v2', 'old', 'v4'])
})
