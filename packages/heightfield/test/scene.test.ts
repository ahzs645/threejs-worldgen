import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Object3D } from 'three/webgpu'
import { subscribeScene } from '../src/index.ts'

// A second instance of the module, as when two package versions each bundle their own copy (common #71).
const { subscribeScene: subscribeSceneCopy } = (await import(
  new URL('../src/scene.ts?copy', import.meta.url).href
)) as {
  subscribeScene: typeof subscribeScene
}

const render = (scene: Object3D) => (scene.onBeforeRender as () => void).call(scene)

function counters(scene: Object3D, n: number, subscribe = subscribeScene) {
  const counts = Array<number>(n).fill(0)
  const unsubscribe = counts.map((_, i) => subscribe(scene, () => counts[i]++))
  return { counts, unsubscribe }
}

test('first-in-first-out unsubscribe: the survivor keeps updating and the disposed one never runs', () => {
  const scene = new Object3D()
  const { counts, unsubscribe } = counters(scene, 2)
  render(scene)
  assert.deepEqual(counts, [1, 1])
  unsubscribe[0]()
  render(scene)
  assert.deepEqual(counts, [1, 2], 'B keeps updating, A never runs again')
  unsubscribe[1]()
  render(scene)
  assert.deepEqual(counts, [1, 2], 'neither runs after both left')
})

test('any unsubscribe order leaves exactly the live subscribers running', () => {
  for (const order of [
    [0, 1, 2],
    [2, 1, 0],
    [1, 0, 2],
    [1, 2, 0]
  ]) {
    const scene = new Object3D()
    const { counts, unsubscribe } = counters(scene, 3)
    const live = new Set([0, 1, 2])
    for (const i of order) {
      unsubscribe[i]()
      live.delete(i)
      const before = [...counts]
      render(scene)
      counts.forEach((c, j) => assert.equal(c - before[j], live.has(j) ? 1 : 0, `order ${order}, subscriber ${j}`))
    }
  }
})

test("the scene's own callback keeps running and is restored once the last subscriber leaves", () => {
  const scene = new Object3D()
  let own = 0
  const original = () => void own++
  scene.onBeforeRender = original
  const { counts, unsubscribe } = counters(scene, 2)
  render(scene)
  assert.deepEqual([own, ...counts], [1, 1, 1])
  unsubscribe[1]()
  unsubscribe[0]()
  assert.equal(scene.onBeforeRender, original)
  unsubscribe[0]() // a second unsubscribe is a no-op
  assert.equal(scene.onBeforeRender, original)
})

test('a callback wrapped on top of the hook (old capture-and-restore pattern) is never dropped', () => {
  const scene = new Object3D()
  const { counts, unsubscribe } = counters(scene, 1)
  let foreign = 0
  const previous = scene.onBeforeRender
  scene.onBeforeRender = (...args) => {
    previous.apply(scene, args)
    foreign++
  }
  unsubscribe[0]()
  render(scene)
  assert.deepEqual([counts[0], foreign], [0, 1], 'the foreign wrapper survives; the subscriber does not run')
  const later = counters(scene, 1)
  render(scene)
  assert.deepEqual([later.counts[0], foreign], [1, 2], 'a new subscriber under the foreign wrapper still runs')
})

test('two copies of the module share one hook per scene, so their subscribers survive any order', () => {
  assert.notEqual(subscribeSceneCopy, subscribeScene, 'really a second module instance')
  const scene = new Object3D()
  const a = counters(scene, 1, subscribeScene)
  const b = counters(scene, 1, subscribeSceneCopy)
  a.unsubscribe[0]()
  render(scene)
  assert.deepEqual([a.counts[0], b.counts[0]], [0, 1])
  b.unsubscribe[0]()
  render(scene)
  assert.deepEqual([a.counts[0], b.counts[0]], [0, 1])
})

test('a subscriber that unsubscribes a sibling mid-render stops that sibling in the same frame', () => {
  const scene = new Object3D()
  let b = 0
  let unsubscribeB = () => {}
  subscribeScene(scene, () => unsubscribeB())
  unsubscribeB = subscribeScene(scene, () => void b++)
  render(scene)
  assert.equal(b, 0)
})
