import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, MeshBasicNodeMaterial, PerspectiveCamera, type InstancedMesh } from 'three/webgpu'
import { Scatter } from 'threejs-scatter'
import { createExclusionPredicate } from './shared/demo-world-config.ts'
import { CLEARING_PAD, type Clearing, SIGHTLINE_PAD, clearingBounds, inClearing } from './worldgen/shared/clearings.ts'

// The gallery on the shared world (common 127): placed assets clear the vegetation createDemoWorld scatters, through
// its `exclude` mask, and a framed asset keeps its sightline free of trees.

test('a clearing takes shrubs and grass off the footprint, trees off a wider ring and, once framed, the sightline', () => {
  const c: Clearing = { x: 10, z: -4, radius: 3 }
  assert.ok(inClearing([c], 10 + 3 + CLEARING_PAD.small - 0.1, -4, false))
  assert.ok(!inClearing([c], 10 + 3 + CLEARING_PAD.small + 0.1, -4, false))
  assert.ok(inClearing([c], 10, -4 + 3 + CLEARING_PAD.tall - 0.1, true))
  assert.ok(!inClearing([c], 10, -4 + 3 + CLEARING_PAD.tall + 0.1, true))
  // Framed from 40 m to the east: trees go along the way there, the ground plants stay.
  c.eye = [50, -4]
  assert.ok(inClearing([c], 45, -4 + 3 + SIGHTLINE_PAD - 0.1, true))
  assert.ok(!inClearing([c], 45, -4 + 3 + SIGHTLINE_PAD + 0.1, true))
  assert.ok(!inClearing([c], 45, -4, false))
  assert.ok(!inClearing([c], 55 + SIGHTLINE_PAD, -4, true), 'nothing past the camera')
  // The bounds hold the whole clearing.
  const b = clearingBounds(c)
  for (const [x, z] of [
    [10 - 3 - CLEARING_PAD.tall, -4],
    [50 + 3 + SIGHTLINE_PAD, -4],
    [50, -4 + 3 + SIGHTLINE_PAD]
  ])
    assert.ok(Math.hypot(x - b.x, z - b.z) <= b.radius, `${x}, ${z} inside the bounds`)
})

test("createDemoWorld's exclusion mask passes tall to the page's exclude: grass and shrubs keep the sightline", () => {
  const clearings: Clearing[] = [{ x: 0, z: 0, radius: 2, eye: [30, 0] }]
  const excluded = createExclusionPredicate({ exclude: (x, z, tall) => inClearing(clearings, x, z, tall) })
  assert.equal(excluded(20, 0, true), true, 'trees off the sightline')
  assert.equal(excluded(20, 0, false), false, 'grass and shrubs on it')
  assert.equal(excluded(1, 1, false), true, 'nothing on the footprint')
})

test('placing and framing an asset in a forest clears its footprint and sightline, and only there', () => {
  const box = new BoxGeometry(1, 4, 1)
  const material = new MeshBasicNodeMaterial()
  const clearings: Clearing[] = []
  const excluded = createExclusionPredicate({ exclude: (x, z, tall) => inClearing(clearings, x, z, tall) })
  const layer = (name: string, spacing: number, tall: boolean) => ({
    name,
    spacing,
    density: (x: number, z: number) => (excluded(x, z, tall) ? 0 : 1),
    lods: [{ distance: 200, geometry: box, material }]
  })
  const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 2000)
  camera.position.set(0, 30, 0)
  camera.lookAt(0, 0, -1)
  camera.updateMatrixWorld()
  const scatter = Scatter.create({
    camera,
    terrain: () => 0,
    seed: 9,
    maxDistance: 200,
    lodHysteresis: 0,
    layers: [layer('oak', 6, true), layer('fern', 2, false)]
  })
  scatter.update(Infinity)
  const bases = () => {
    const out: { name: string; x: number; z: number }[] = []
    for (const child of scatter.object.children as InstancedMesh[]) {
      if (!child.visible || !child.isInstancedMesh) continue
      const m = child.instanceMatrix.array
      for (let n = 0; n < child.count; n++)
        out.push({ name: child.name.split(':')[0], x: m[n * 16 + 12], z: m[n * 16 + 14] })
    }
    return out
  }
  const before = bases()
  const key = (b: { name: string; x: number; z: number }) => `${b.name}|${b.x}|${b.z}`

  // Placed at (-40, 25), then framed from 35 m to the south-east.
  const asset: Clearing = { x: -40, z: 25, radius: 4 }
  clearings.push(asset)
  scatter.regenerate(clearingBounds(asset))
  scatter.update(Infinity)
  asset.eye = [-15, 50]
  scatter.regenerate(clearingBounds(asset))
  scatter.update(Infinity)
  const after = bases()

  const offFootprint = (b: { x: number; z: number }) => Math.hypot(b.x - asset.x, b.z - asset.z)
  for (const b of after) {
    if (b.name === 'oak') assert.ok(!inClearing([asset], b.x, b.z, true), `oak at ${b.x}, ${b.z} in the clearing`)
    else assert.ok(offFootprint(b) >= asset.radius + CLEARING_PAD.small, `fern at ${b.x}, ${b.z} on the footprint`)
  }
  assert.ok(
    after.some((b) => b.name === 'fern' && inClearing([asset], b.x, b.z, true)),
    'ferns still grow along the sightline'
  )
  const removed = before.filter((b) => inClearing([asset], b.x, b.z, b.name === 'oak')).map(key)
  assert.ok(removed.length > 10)
  assert.deepEqual(
    after.map(key).sort(),
    before
      .map(key)
      .filter((k) => !removed.includes(k))
      .sort(),
    'nothing else moved'
  )
  scatter.dispose()
})
