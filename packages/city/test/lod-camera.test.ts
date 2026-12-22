import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BoxGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Vector3
} from 'three/webgpu'
import { World } from 'threejs-biomes'
import {
  BLENDER_ASSET_CATALOG,
  City,
  CityBlenderView,
  planCityBlenderAssets,
  resolveCityOptions,
  type CityWfcView
} from 'threejs-city'

// Common 105: LOD comes only from the camera's distance. Moving the camera with the orbit target fixed changes a
// modular building's level; turning the camera to a new target without moving it changes nothing.

interface CityInternals {
  wfcView: CityWfcView
  batches: { mesh: { getVisibleAt(i: number): boolean }; instance: number[]; far: boolean }[]
}

test('lod: WFC buildings swap to the simple box by camera distance, not by orbit target', async () => {
  const camera = new PerspectiveCamera()
  const city = await City.create({
    world: new World({ seed: 11 }),
    seed: 7,
    size: 'village',
    camera,
    props: { enabled: false },
    wfc: { mode: 'synthetic', share: 0.5, maxBuildings: 16 }
  })
  const plan = city.plan!
  const { wfcView, batches } = city as unknown as CityInternals
  const nearBatch = batches.find((b) => !b.far)!
  const [ox, oz] = plan.center
  const local = (b: (typeof plan.buildings)[number], dx: number, dy: number, dz: number) =>
    city.object.localToWorld(new Vector3(b.center[0] - ox + dx, b.base + b.height * 0.5 + dy, b.center[1] - oz + dz))

  // Find a WFC building: put the camera far away so every modular building hides.
  camera.position.copy(local(plan.buildings[0], 0, 5000, 0))
  city.update()
  const b = plan.buildings.find((x) => wfcView.hidden.has(x.id))
  assert.ok(b, 'synthetic WFC placed at least one building')
  const focus = local(b, 0, 0, 0)
  const boxShown = () => nearBatch.mesh.getVisibleAt(nearBatch.instance[b.id])

  // Camera 30 m away, looking at the building: full modular detail, no box.
  camera.position.copy(local(b, 20, 10, 20))
  camera.lookAt(focus)
  city.update()
  assert.equal(wfcView.hidden.has(b.id), false)
  assert.equal(boxShown(), false)

  // Orbit target moves 2 km away, camera stays: same level.
  camera.lookAt(local(b, 2000, 0, 0))
  city.update()
  assert.equal(wfcView.hidden.has(b.id), false)
  assert.equal(boxShown(), false)

  // Camera moves 1 km away, still looking at the building: modular geometry collapses, the simple box shows.
  camera.position.copy(local(b, 0, 1000, 0))
  camera.lookAt(focus)
  city.update()
  assert.equal(wfcView.hidden.has(b.id), true)
  assert.equal(boxShown(), true)
  const ranges = (wfcView as unknown as { ranges: Map<number, { mesh: Mesh; start: number; end: number }[]> }).ranges
  const slices = ranges.get(b.id) ?? []
  assert.ok(slices.length > 0, 'building has merged vertex ranges')
  for (const r of slices) {
    const pos = r.mesh.geometry.getAttribute('position').array as Float32Array
    assert.ok(
      pos.subarray(r.start, r.end).every((v) => v === 0),
      'hidden placement collapsed'
    )
  }
  city.dispose()
})

test('lod: Blender buildings and props hide by camera distance', async () => {
  const world = new World({ seed: 11 })
  const city = await City.create({ world, seed: 19, size: 'town', props: { enabled: false }, wfc: { mode: 'off' } })
  const opts = resolveCityOptions({ wfc: { mode: 'blender', share: 0.65, maxBuildings: 28, blenderCatalog: true } })
  const plan = planCityBlenderAssets(city.plan!, opts.wfc, BLENDER_ASSET_CATALOG, new Set())
  // Synthetic stand-ins for the untracked GLBs: one 10 m box per catalog id.
  const geometry = new BoxGeometry(10, 10, 10)
  const material = new MeshBasicMaterial()
  const templates = new Map(
    BLENDER_ASSET_CATALOG.map((e) => [e.id, new Group().add(new Mesh(geometry, material))] as const)
  )
  const view = new CityBlenderView(plan, templates)
  const m = new Matrix4()
  const hiddenCount = () => {
    let n = 0
    for (const c of view.object.children) {
      if (!(c instanceof InstancedMesh)) continue
      for (let i = 0; i < c.count; i++) if ((c.getMatrixAt(i, m), m.elements[0] === 0 && m.elements[5] === 0)) n++
    }
    return n
  }
  assert.equal(hiddenCount(), 0)

  const prop = plan.propPlacements[0]
  const at = new Vector3(...prop.position)
  const camera = new PerspectiveCamera()
  camera.position.copy(at).add(new Vector3(10, 5, 10))
  camera.lookAt(at)
  view.updateProps(camera.position, 450)
  const near = hiddenCount()
  camera.lookAt(at.clone().add(new Vector3(3000, 0, 0)))
  view.updateProps(camera.position, 450)
  assert.equal(hiddenCount(), near, 'turning the camera to a new target changes nothing')
  camera.position.y += 5000
  view.updateProps(camera.position, 450)
  assert.ok(hiddenCount() > near, 'moving the camera away hides props')

  const id = plan.buildingPlacements[0].buildingId!
  const before = hiddenCount()
  view.setBuildingVisible(id, false)
  assert.ok(hiddenCount() > before)
  view.setBuildingVisible(id, true)
  assert.equal(hiddenCount(), before)
  view.dispose()
  city.dispose()
})
