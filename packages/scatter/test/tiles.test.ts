import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BoxGeometry,
  type InstancedBufferGeometry,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  type InstancedMesh,
  type Mesh
} from 'three/webgpu'
import {
  SCATTER_TILE_JOB,
  Scatter,
  type ScatterLayerInput,
  type ScatterPool,
  type ScatterRules,
  scatterJobs
} from '../src/index.ts'

// The tile pyramid and slabs of common 115, through the public API: what a scatter draws (its pooled meshes), what it
// answers to `query`, and what it marks for upload (`stats.uploaded`) as the camera moves.

const hills = (x: number, z: number) => 30 * Math.sin(x / 40) * Math.cos(z / 50) + 5 * Math.sin(x / 7 + z / 9)

const box = new BoxGeometry(2, 10, 2).translate(0, 5, 0)
const material = new MeshBasicNodeMaterial()

/** A forest-like set: a canopy group (full mesh, far mesh, impostor out to `far`), understory and rocks. */
function forest(far = 340): ScatterLayerInput[] {
  const lods = (near: number, mid: number) => [
    { distance: near, geometry: box, material, castShadow: true, fade: 4 },
    { distance: mid, geometry: box, material, castShadow: false }
  ]
  return [
    {
      name: 'oak',
      group: 'canopy',
      spacing: 6,
      density: 0.5,
      maxSlope: 1,
      scale: [0.8, 1.2],
      lods: lods(40, 120),
      impostor: { distance: far, geometry: box, material, castShadow: false }
    },
    {
      name: 'pine',
      group: 'canopy',
      spacing: 6,
      density: 0.4,
      lods: lods(40, 120),
      impostor: { distance: far, geometry: box, material, castShadow: false }
    },
    { name: 'fern', spacing: 2, density: 0.5, lods: [{ distance: 30, geometry: box, material, castShadow: false }] },
    { name: 'rock', spacing: 12, density: 0.3, sink: 0.2, align: 1, lods: lods(30, 90) }
  ]
}

/** Every instance the scatter draws, as sorted `layer:level|x|y|z|random` keys (slab order is not part of it). */
function drawn(scatter: Scatter): string[] {
  const out: string[] = []
  const seen = new Set<unknown>()
  for (const child of scatter.object.children as (InstancedMesh | Mesh<InstancedBufferGeometry>)[]) {
    if (!child.visible) continue
    const level = child.name.split(':').slice(0, 2).join(':')
    const params = child.geometry.getAttribute('scatterParams')
    if (seen.has(params)) continue // the material groups of one level share their buffers
    seen.add(params)
    const p = params.array as Float32Array
    if ((child as InstancedMesh).isInstancedMesh) {
      const m = (child as InstancedMesh).instanceMatrix.array as Float32Array
      for (let n = 0; n < (child as InstancedMesh).count; n++)
        out.push(`${level}|${m[n * 16 + 12]}|${m[n * 16 + 13]}|${m[n * 16 + 14]}|${p[n * 4 + 2]}`)
    } else {
      const g = child.geometry as InstancedBufferGeometry
      const pos = g.getAttribute('scatterPosition').array as Float32Array
      for (let n = 0; n < g.instanceCount; n++)
        out.push(`${level}|${pos[n * 4]}|${pos[n * 4 + 1]}|${pos[n * 4 + 2]}|${p[n * 4 + 2]}`)
    }
  }
  return out.sort()
}

function camera(x: number, z: number, y = 20): PerspectiveCamera {
  const c = new PerspectiveCamera(60, 16 / 9, 0.5, 4000)
  c.position.set(x, y, z)
  c.lookAt(x - 1, y - 0.2, z - 1)
  c.updateMatrixWorld()
  return c
}

function moveTo(scatter: Scatter, x: number, z: number, budget = Infinity) {
  const c = scatter.camera
  c.position.set(x, c.position.y, z)
  c.lookAt(x - 1, c.position.y - 0.2, z - 1)
  c.updateMatrixWorld()
  scatter.update(budget)
}

test('same seed, same instances whatever path the camera took (tiles of every pyramid level)', () => {
  // The impostor reaches 900 m, past the first pyramid level's 600 m: it streams on 256 m tiles. No hysteresis, so
  // the level each instance draws at depends only on where the camera is now, not on where it came from.
  const make = (x: number, z: number) =>
    Scatter.create({
      camera: camera(x, z),
      terrain: hills,
      seed: 7,
      maxDistance: 900,
      lodHysteresis: 0,
      layers: forest(900)
    })
  const a = make(0, 0)
  const b = make(700, -500)
  // A flies straight there in small steps; B jumps around first, building one tile per update for a while.
  for (let t = 1; t <= 20; t++) moveTo(a, 15 * t, 12 * t)
  for (const [x, z] of [
    [-400, 300],
    [900, 900],
    [100, 50]
  ])
    for (let k = 0; k < 6; k++) moveTo(b, x + k, z, 0)
  moveTo(b, 300, 240)
  moveTo(a, 300, 240)
  assert.ok(a.stats.tiles > 0 && a.stats.visible > 0)
  assert.equal(a.stats.tiles, b.stats.tiles)
  const levels = new Set(
    [...(a as unknown as { tiles: Map<string, { level: number }> }).tiles.values()].map((t) => t.level)
  )
  assert.deepEqual([...levels].sort(), [0, 1], 'near levels on 64 m tiles, the far impostor on 256 m tiles')
  const da = drawn(a)
  assert.deepEqual(drawn(b), da, 'the same instances drawn at the same levels')
  assert.ok(da.some((k) => k.startsWith('oak#') || k.startsWith('oak:impostor')))
  assert.deepEqual(b.query(250, 200, 60), a.query(250, 200, 60))
  // A fresh scatter that starts there agrees too.
  const c = make(300, 240)
  assert.deepEqual(drawn(c), da)
  for (const s of [a, b, c]) s.dispose()
})

test('flying at 100 m/s uploads only what joins the slabs: within 256 KB a frame, never a whole slab', () => {
  const scatter = Scatter.create({ camera: camera(0, 0), terrain: hills, seed: 3, maxDistance: 340, layers: forest() })
  const slabBytes = () => {
    let bytes = 0
    for (const child of scatter.object.children as InstancedMesh[]) {
      if (!child.visible) continue
      const count = child.isInstancedMesh ? child.count : (child.geometry as InstancedBufferGeometry).instanceCount
      bytes += count * (child.isInstancedMesh ? 96 : 32)
    }
    return bytes
  }
  const first = scatter.stats.uploaded
  assert.ok(first > 0, 'the first frame writes every tile once')
  const perFrame: number[] = []
  for (let f = 1; f <= 600; f++) {
    // 100 m/s at 60 fps, heading north-west (the way the camera looks), turning slowly.
    const a = f / 600
    moveTo(scatter, -1.67 * f * Math.cos(a), -1.67 * f * Math.sin(a + 0.6))
    perFrame.push(scatter.stats.uploaded)
  }
  const max = Math.max(...perFrame)
  const mean = perFrame.reduce((s, b) => s + b, 0) / perFrame.length
  const slabs = slabBytes()
  console.log(
    `flight: first frame ${(first / 1024).toFixed(0)} KB, then mean ${(mean / 1024).toFixed(1)} KB/frame, max ${(max / 1024).toFixed(1)} KB/frame; slabs hold ${(slabs / 1024).toFixed(0)} KB (re-sent every metre before), ${scatter.stats.visible} drawn, ${scatter.stats.culled} tile groups culled`
  )
  assert.ok(max <= 256 * 1024, `upload ${max} B in one frame`)
  assert.ok(mean < slabs / 8, 'frames write what joins the slabs, not the slabs')
  scatter.dispose()
})

test('tiles outside the view leave the slabs of levels that cast no shadows; turning uploads only tiles coming in', () => {
  const layers = forest()
  const scatter = Scatter.create({ camera: camera(0, 0), terrain: hills, seed: 3, maxDistance: 340, layers })
  const cam = scatter.camera as PerspectiveCamera
  assert.ok(scatter.stats.culled > 0, 'some tile groups are behind the camera')
  const inView = drawn(scatter)
  // Far and impostor levels only hold instances whose tiles are in view: nothing far behind the camera.
  const behind = inView.filter((k) => {
    const [level, x, , z] = k.split('|')
    if (level.endsWith(':lod0')) return false // full meshes cast shadows: never culled
    return Number(x) + Number(z) > 2 * 64 + 40 // the camera looks along (-1, -1)
  })
  assert.deepEqual(behind, [])
  const fullMeshes = inView.filter((k) => k.split('|')[0].endsWith(':lod0')).length

  // Turn around without moving: the slabs swap their culled tiles, nothing else changes.
  cam.lookAt(1, cam.position.y - 0.2, 1)
  cam.updateMatrixWorld()
  scatter.update()
  const turned = drawn(scatter)
  assert.notDeepEqual(turned, inView)
  assert.equal(turned.filter((k) => k.split('|')[0].endsWith(':lod0')).length, fullMeshes, 'shadow casters stay')
  assert.ok(scatter.stats.uploaded > 0 && scatter.stats.uploaded <= 256 * 1024)
  // Standing still uploads nothing.
  scatter.update()
  assert.equal(scatter.stats.uploaded, 0)
  scatter.dispose()
})

test('regenerating around a point rebuilds only the tiles there: a new clearing empties, nothing else changes', () => {
  // A page clears vegetation round something it places (common 127): its density returns 0 there from now on.
  const clearing = { x: 0, z: 0, r: 0 }
  let reads = 0
  const layers = forest().map((l) => ({
    ...l,
    density: (x: number, z: number) => {
      reads++
      return Math.hypot(x - clearing.x, z - clearing.z) < clearing.r ? 0 : (l.density as number)
    }
  }))
  const scatter = Scatter.create({ camera: camera(30, 30), terrain: hills, seed: 5, maxDistance: 340, layers })
  scatter.update(Infinity)
  const before = drawn(scatter)
  const builtAll = reads
  Object.assign(clearing, { x: -60, z: 40, r: 25 })
  const inside = (k: string) => {
    const [, x, , z] = k.split('|').map(Number)
    return Math.hypot(x - clearing.x, z - clearing.z) < clearing.r
  }
  assert.ok(before.filter(inside).length > 20, 'trees and rocks stand where the clearing goes')

  reads = 0
  scatter.regenerate({ x: clearing.x, z: clearing.z, radius: clearing.r })
  scatter.update(Infinity)
  assert.deepEqual(
    drawn(scatter),
    before.filter((k) => !inside(k)),
    'the clearing is empty, every other instance stays'
  )
  assert.ok(reads > 0 && reads < builtAll / 4, `rebuilt ${reads} of ${builtAll} density reads`)
  scatter.dispose()
})

test('instance bases sit on the terrain, slopes included', () => {
  // Rolling hills to the west (bases read the tile's height lattice), rough steep ground to the east (exact heights).
  const ground = (x: number, z: number) =>
    30 * Math.sin(x / 120) * Math.cos(z / 150) + (x > 0 ? 5 * Math.sin(x / 7 + z / 9) : 0)
  const layers = forest()
  const sinks = new Map(layers.map((l) => [l.name, l.sink ?? 0]))
  const scatter = Scatter.create({ camera: camera(0, 0), terrain: ground, seed: 5, maxDistance: 340, layers })
  const worst = { gentle: 0, rough: 0 }
  let steep = 0
  for (const i of scatter.query(0, 0, 300)) {
    const e = 0.5
    const slope =
      Math.hypot(ground(i.x + e, i.z) - ground(i.x - e, i.z), ground(i.x, i.z + e) - ground(i.x, i.z - e)) / 2 / e
    if (slope > 0.6) steep++
    const error = Math.abs(i.y + sinks.get(i.layer)! - ground(i.x, i.z))
    const side = i.x > 0 ? 'rough' : 'gentle'
    worst[side] = Math.max(worst[side], error)
  }
  console.log(
    `bases: worst height error ${worst.gentle.toFixed(3)} m on lattice ground, ${worst.rough.toFixed(3)} m on rough ground (${steep} bases on slopes over 0.6)`
  )
  assert.ok(steep > 50, 'the test terrain has steep ground with instances on it')
  assert.ok(worst.gentle > 0 && worst.gentle < 0.05, 'bilinear lattice heights stay within 5 cm')
  assert.ok(worst.rough < 1e-3, 'steep and rough ground takes the exact height')
  scatter.dispose()
})

test('tiles built by worker jobs (rule specs) match tiles built on the main thread', async () => {
  // Density and terrain as rule specs: the same rules on both sides, the world they read passed through `shared`.
  const rules: ScatterRules = {
    density: {
      band:
        ({ k }: { k: number }, shared) =>
        (x) =>
          k * (0.5 + 0.5 * Math.sin(x / (shared.get('w') as number)))
    },
    height: { hills: () => hills }
  }
  const shared = new Map([['w', 25]])
  const layers = forest().map((l, i) => ({ ...l, density: { rule: 'band', params: { k: 0.3 + 0.1 * i } } }))
  const terrain = { rule: 'hills' }
  // An in-process pool: jobs run on later microtasks through the worker handler, results cloned as if transferred.
  const handler = scatterJobs(rules)[SCATTER_TILE_JOB]
  const runs: string[] = []
  const cancelled: string[] = []
  const queued = new Map<string, () => void>()
  const pool: ScatterPool = {
    run: (kind, request, { key }) => {
      runs.push(key)
      return new Promise((resolve, reject) => {
        queued.set(key, () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })))
        setTimeout(() => {
          if (!queued.delete(key)) return
          resolve(structuredClone(handler(structuredClone(request), shared).result))
        })
      })
    },
    cancel: (key) => {
      cancelled.push(key)
      queued.get(key)?.()
      return queued.delete(key)
    }
  }
  const settle = async (s: Scatter) => {
    for (let i = 0; i < 50; i++) {
      s.update()
      await new Promise((r) => setTimeout(r))
    }
    s.update()
  }
  const main = Scatter.create({ camera: camera(0, 0), terrain, rules, shared, seed: 5, lodHysteresis: 0, layers })
  const pooled = Scatter.create({
    camera: camera(0, 0),
    terrain,
    rules,
    shared,
    pool,
    seed: 5,
    lodHysteresis: 0,
    layers
  })
  assert.equal(pooled.stats.instances, 0, 'nothing builds on the main thread')
  await settle(pooled)
  assert.ok(runs.length > 0 && main.stats.visible > 0)
  assert.equal(pooled.stats.tiles, main.stats.tiles)
  assert.deepEqual(drawn(pooled), drawn(main))
  assert.deepEqual(pooled.query(30, -20, 50), main.query(30, -20, 50))
  // Tiles that leave before their job ran are cancelled, and late results are dropped.
  moveTo(pooled, 2000, 2000)
  moveTo(pooled, 0, 0)
  assert.ok(cancelled.length > 0, 'jobs of tiles that left were cancelled')
  await settle(pooled)
  moveTo(main, 2000, 2000)
  moveTo(main, 0, 0)
  assert.deepEqual(drawn(pooled), drawn(main))
})
