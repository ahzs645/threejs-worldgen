import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DemoLoader,
  createShaderWarmupDismiss,
  warmGrassAsync,
  warmRiversAsync,
  warmTerrainAsync,
  yieldToMain
} from './shared/loading.ts'
import { installDemoFpsCounter } from './shared/fps-counter.ts'

test('DemoLoader coordinates weighted tasks monotonically in Node without DOM', () => {
  const loader = new DemoLoader({ title: 'Test Demo' })
  assert.equal(loader.title, 'Test Demo')
  assert.equal(loader.visible, false)
  assert.equal(loader.progress, 0)

  const worldTask = loader.task('world', 60, 'Initializing world…')
  const tilesTask = loader.task('tiles', 40, 'Loading tileset…')
  assert.equal(loader.visible, true)
  assert.equal(loader.hasPendingTasks(), true)
  assert.equal(loader.progress, 0)

  worldTask.update(0.5, 'Building terrain…')
  assert.ok(Math.abs(loader.progress - 0.3) < 1e-6)
  assert.equal(loader.detail, 'Building terrain…')

  tilesTask.update(0.5, 'Loading GLBs (35/70)…')
  assert.ok(Math.abs(loader.progress - 0.5) < 1e-6)
  assert.equal(loader.detail, 'Loading GLBs (35/70)…')

  // Out-of-order lower progress on one task never regresses overall progress bar.
  tilesTask.update(0.1)
  assert.ok(Math.abs(loader.progress - 0.5) < 1e-6)

  tilesTask.done()
  assert.ok(Math.abs(loader.progress - 0.7) < 1e-6)
  // Completing one task falls back to remaining active task detail instead of stale done text.
  assert.equal(loader.detail, 'Building terrain…')
  assert.equal(loader.hasPendingTasks(), true)

  worldTask.done('World ready')
  assert.equal(loader.progress, 1)
  assert.equal(loader.hasPendingTasks(), false)

  loader.done()
  assert.equal(loader.visible, false)
})

test('DemoLoader resets state on show() and captures fail() errors cleanly', () => {
  const loader = new DemoLoader({ title: 'Reset Test' })
  const t1 = loader.task('a', 10, 'Step A')
  t1.done('Finished A')
  assert.equal(loader.progress, 1)

  loader.show('Reloading scene…')
  assert.equal(loader.visible, true)
  assert.equal(loader.progress, 0)
  assert.equal(loader.failed, false)
  assert.equal(loader.errorMessage, null)
  assert.equal(loader.detail, 'Reloading scene…')
  assert.equal(loader.hasPendingTasks(), false)

  loader.set(0.45, 'Loading assets…')
  assert.ok(Math.abs(loader.progress - 0.45) < 1e-6)
  loader.set(0.2, 'Backwards ignored')
  assert.ok(Math.abs(loader.progress - 0.45) < 1e-6)

  loader.fail(new Error('WebGPU adapter missing'))
  assert.equal(loader.failed, true)
  assert.equal(loader.errorMessage, 'WebGPU adapter missing')
  assert.ok(loader.detail.includes('WebGPU adapter missing'))

  // Subsequent set() calls after fail() do not clear the error state.
  loader.set(0.9, 'Should stay failed')
  assert.equal(loader.failed, true)
  loader.done()
  assert.equal(loader.visible, false)
})

test('warmTerrainAsync, warmRiversAsync, warmGrassAsync and yieldToMain work in Node', async () => {
  await yieldToMain()

  let terrainCalls = 0
  const terrain = {
    stats: { queued: 4 },
    update() {
      terrainCalls++
      if (terrainCalls >= 3) terrain.stats.queued = 0
    }
  }
  const terrainProgress: number[] = []
  await warmTerrainAsync(terrain, 250, (f) => terrainProgress.push(f))
  assert.equal(terrainCalls, 3)
  assert.ok(terrainProgress.length === 3)

  let riverCalls = 0
  const rivers = {
    stats: { pending: 5 },
    update() {
      riverCalls++
      rivers.stats.pending = Math.max(0, rivers.stats.pending - 2)
    }
  }
  await warmRiversAsync(rivers, 250)
  assert.equal(riverCalls, 3)

  let grassCalls = 0
  await warmGrassAsync({
    update() {
      grassCalls++
    }
  })
  assert.equal(grassCalls, 1)
})

test('createShaderWarmupDismiss waits for tasks, minFrames, and queue.onSubmittedWorkDone', async () => {
  const loader = new DemoLoader({ title: 'GPU Wait' })
  const task = loader.task('world', 100, 'Building…')
  let resolveGpu!: () => void
  const gpuPromise = new Promise<void>((resolve) => {
    resolveGpu = resolve
  })
  const mockRenderer = {
    backend: {
      device: {
        queue: {
          onSubmittedWorkDone: () => gpuPromise
        }
      }
    }
  }
  const dismiss = createShaderWarmupDismiss(loader, mockRenderer, 4)

  // Pending task blocks frame progression and dismissal.
  for (let i = 0; i < 6; i++) {
    dismiss.beforeRender()
    dismiss.afterRender()
  }
  assert.equal(loader.visible, true)

  task.done('Ready')
  for (let i = 0; i < 4; i++) {
    dismiss.beforeRender()
    dismiss.afterRender()
  }
  // 4 frames elapsed, but GPU queue has not settled yet.
  assert.equal(loader.visible, true)

  resolveGpu()
  await yieldToMain()

  dismiss.beforeRender()
  dismiss.afterRender()
  assert.equal(loader.visible, false)

  // Reset allows reuse after another show().
  loader.show('Reloading…')
  dismiss.reset()
  dismiss.beforeRender()
  dismiss.afterRender()
  assert.equal(loader.visible, true)
})

test('installDemoFpsCounter is safely DOM-guarded in Node', () => {
  assert.equal(installDemoFpsCounter(), null)
})
