import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BoxGeometry,
  type InstancedMesh,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  type InstancedBufferGeometry,
  type Renderer
} from 'three/webgpu'
import {
  INSTANCE_STRIDE,
  Scatter,
  bakeImpostor,
  impostorFromAtlas,
  directionToFrame,
  frameDirection,
  octDecode,
  octEncode,
  placeTile,
  poissonDisk,
  resolveLayer,
  selectLod
} from '../src/index.ts'

function minDistance(points: Float32Array | number[], stride = 3) {
  let best = Infinity
  for (let a = 0; a < points.length; a += stride) {
    for (let b = a + stride; b < points.length; b += stride) {
      best = Math.min(best, Math.hypot(points[a] - points[b], points[a + 1] - points[b + 1]))
    }
  }
  return best
}

const sortKey = (p: number[]) => p.map((v) => v.toFixed(4)).join(',')
function triples(points: Float32Array) {
  const out: number[][] = []
  for (let i = 0; i < points.length; i += 3) out.push([points[i], points[i + 1], points[i + 2]])
  return out.map(sortKey).sort()
}

test('poisson disk: spacing holds within and across tiles, and tiles stitch exactly', () => {
  const spacing = 3
  const size = 20
  const tiles = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ].map(([i, j]) => poissonDisk(i * size, j * size, size, spacing, 42))
  const union = tiles.flatMap((t) => [...t])
  assert.ok(union.length / 3 > 50, 'enough points')
  assert.ok(minDistance(union) >= spacing - 1e-3, `min distance ${minDistance(union)}`)

  // One big tile over the same area gives exactly the same points as the four small ones: no seams, no gaps.
  const big = poissonDisk(0, 0, size * 2, spacing, 42)
  assert.deepEqual(triples(new Float32Array(union)), triples(big))

  // Deterministic, and seed-dependent.
  assert.deepEqual([...poissonDisk(20, 0, size, spacing, 42)], [...tiles[1]])
  assert.notDeepEqual([...poissonDisk(0, 0, size, spacing, 43)], [...tiles[0]])
})

test('poisson disk: packs densely (blue noise, not sparse dart throwing)', () => {
  const spacing = 2
  const pts = poissonDisk(-50, -50, 100, spacing, 7)
  const density = (pts.length / 3 / (100 * 100)) * spacing * spacing
  // Random sequential packing saturates near 0.70 / r²; a single Matérn-II pass would give at most 0.32.
  assert.ok(density > 0.5 && density < 0.7, `density ${density}`)
})

const flat = () => 0
const layer = (name: string, extra: object = {}) => resolveLayer({ name, spacing: 2, ...extra })

test('placement: deterministic, respects density and filters', () => {
  const a = placeTile([layer('a')], 0, 0, 30, 9, flat)[0]
  const b = placeTile([layer('a')], 0, 0, 30, 9, flat)[0]
  assert.deepEqual([...a], [...b])
  assert.ok(a.length / INSTANCE_STRIDE > 100)

  assert.equal(placeTile([layer('a', { density: 0 })], 0, 0, 30, 9, flat)[0].length, 0)
  const half = placeTile([layer('a', { density: 0.5 })], 0, 0, 30, 9, flat)[0].length / a.length
  assert.ok(half > 0.35 && half < 0.65, `half density kept ${half}`)

  const slope = (x: number) => x * 0.8 // slope 0.8 everywhere
  assert.equal(placeTile([layer('a', { maxSlope: 0.5 })], 0, 0, 30, 9, slope)[0].length, 0)
  assert.ok(placeTile([layer('a', { minSlope: 0.5 })], 0, 0, 30, 9, slope)[0].length > 0)
  assert.equal(placeTile([layer('a', { minHeight: 1 })], 0, 0, 30, 9, flat)[0].length, 0)
  assert.equal(placeTile([layer('a')], 0, 0, 30, 9, () => NaN)[0].length, 0, 'no terrain, no instances')

  // Function densities see world coordinates.
  const east = placeTile([layer('a', { density: (x: number) => (x > 15 ? 1 : 0) })], 0, 0, 30, 9, flat)[0]
  for (let o = 0; o < east.length; o += INSTANCE_STRIDE) assert.ok(east[o + 12] > 15)
})

test('placement: a group shares one point set, so its layers never overlap', () => {
  const [oak, birch] = placeTile([layer('oak', { density: 0.5 }), layer('birch', { density: 0.5 })], 0, 0, 40, 3, flat)
  assert.ok(oak.length > 0 && birch.length > 0)
  const both: number[] = []
  for (const d of [oak, birch]) for (let o = 0; o < d.length; o += INSTANCE_STRIDE) both.push(d[o + 12], d[o + 14])
  assert.ok(minDistance(both, 2) >= 2 - 1e-3)
})

test('placement: scale range, sink, clustering and alignment', () => {
  const [d] = placeTile([layer('r', { scale: [2, 3], sink: 0.5 })], 0, 0, 30, 1, () => 10)
  for (let o = 0; o < d.length; o += INSTANCE_STRIDE) {
    assert.ok(d[o + 17] >= 2 && d[o + 17] <= 3)
    assert.ok(Math.abs(d[o + 13] - 9.5) < 1e-5)
  }
  const even = placeTile([layer('c')], 0, 0, 200, 1, flat)[0].length
  const clumped = placeTile(
    [layer('c', { cluster: { scale: 40, threshold: 0.5, strength: 1 } })],
    0,
    0,
    200,
    1,
    flat
  )[0].length
  assert.ok(clumped < even * 0.75 && clumped > even * 0.2, `clumped ${clumped / even}`)

  // align = 1 on a 45° slope tilts the instance's up axis onto the terrain normal.
  const [t] = placeTile([layer('t', { align: 1, randomYaw: false })], 0, 0, 10, 1, (x) => x)
  const upX = t[4]
  const upY = t[5]
  assert.ok(Math.abs(Math.atan2(-upX, upY) - Math.PI / 4) < 1e-3)
})

test('placement: tilt leans instances by at most `tilt`', () => {
  const [d] = placeTile([layer('t', { tilt: 0.2 })], 0, 0, 30, 1, flat)
  let max = 0
  for (let o = 0; o < d.length; o += INSTANCE_STRIDE) max = Math.max(max, Math.acos(Math.min(1, d[o + 5] / d[o + 17])))
  assert.ok(max > 0.1 && max <= 0.2 + 1e-4, `max lean ${max}`)
})

test('selectLod: thresholds and hysteresis', () => {
  const d = [10, 50, 200]
  assert.equal(selectLod(5, d), 0)
  assert.equal(selectLod(10, d), 1)
  assert.equal(selectLod(199, d), 2)
  assert.equal(selectLod(250, d), -1)
  assert.equal(selectLod(10.5, d, 0, 0.1), 0, 'stays near while inside the band')
  assert.equal(selectLod(11.5, d, 0, 0.1), 1, 'switches once past the band')
  assert.equal(selectLod(9.5, d, 1, 0.1), 1)
  assert.equal(selectLod(8.5, d, 1, 0.1), 0)
  assert.equal(selectLod(190, d, -1, 0.1), -1, 'hidden stays hidden just inside the range')
  assert.equal(selectLod(170, d, -1, 0.1), 2)
})

test('octahedral mapping: round trips and frame lookup', () => {
  for (const hemisphere of [true, false]) {
    for (let k = 0; k < 200; k++) {
      const theta = (k * 2.399) % (Math.PI * 2)
      const y = hemisphere ? (k % 50) / 50 : (k % 50) / 25 - 1
      const r = Math.sqrt(1 - y * y)
      const dir = [Math.cos(theta) * r, y, Math.sin(theta) * r]
      const [u, v] = octEncode(dir[0], dir[1], dir[2], hemisphere)
      assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1)
      const back = octDecode(u, v, hemisphere)
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(back[c] - dir[c]) < 1e-9, `${hemisphere} ${dir} -> ${back}`)
    }
    const frames = 8
    for (let i = 0; i < frames; i++) {
      for (let j = 0; j < frames; j++) {
        const d = frameDirection(i, j, frames, hemisphere)
        assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-9)
        // Every frame direction maps back to its own frame (corners of the full map share one pole direction).
        const [fi, fj] = directionToFrame(d[0], d[1], d[2], frames, hemisphere)
        const same = frameDirection(fi, fj, frames, hemisphere)
        assert.ok(Math.hypot(same[0] - d[0], same[1] - d[1], same[2] - d[2]) < 1e-9)
      }
    }
  }
  assert.deepEqual(
    octDecode(0.5, 0.5, true).map((v) => Math.round(v * 1e9) / 1e9),
    [0, 1, 0],
    'centre of the hemi map looks straight down'
  )
  assert.ok(Math.abs(frameDirection(0, 0, 8, true)[1]) < 1e-9, 'corner frames sit on the horizon')
})

test('Scatter streams tiles around the camera, pools by LOD and answers queries', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(0, 2, 0)
  camera.updateMatrixWorld()
  const geometry = new BoxGeometry()
  const material = new MeshBasicNodeMaterial()
  const scatter = Scatter.create({
    camera,
    tileSize: 20,
    layers: [
      {
        name: 'box',
        spacing: 4,
        lods: [
          { distance: 20, geometry, material },
          { distance: 60, geometry, material }
        ],
        colorVariation: 0.2
      }
    ]
  })
  assert.ok(scatter.stats.tiles > 0)
  assert.ok(scatter.stats.visible > 0 && scatter.stats.visible <= scatter.stats.instances)
  const meshes = scatter.object.children as InstancedMesh[]
  assert.equal(meshes.length, 2, 'one pooled mesh per LOD')
  const params = meshes[0].geometry.getAttribute('scatterParams').array
  assert.ok(params[2] > 0 && params[2] < 1, 'per-instance random reaches the GPU')
  // The colorVariation tint rides in scatterParams.y for materials to fold in before weather, never as instanceColor:
  // three.js multiplies instanceColor in after colorNode, which would tint snow and ash (ASK-248).
  const tints = Array.from({ length: meshes[0].count }, (_, n) => params[n * 4 + 1])
  assert.ok(tints.every((t) => t >= 0.8 && t <= 1.2) && new Set(tints).size > 1, 'per-instance tint reaches the GPU')
  for (const mesh of meshes) assert.equal(mesh.instanceColor, null, 'no instanceColor')
  assert.equal(
    meshes[0].geometry.getAttribute('position'),
    geometry.getAttribute('position'),
    'pools share the level geometry buffers'
  )
  assert.ok(meshes[0].count > 0 && meshes[1].count > meshes[0].count)

  const near = scatter.query(0, 0, 30)
  assert.ok(near.length > 0 && near.every((i) => Math.hypot(i.x, i.z) <= 30 && i.layer === 'box'))
  const visible = scatter.stats.visible
  const tiles = scatter.stats.tiles
  scatter.setInstanceVisibility((x) => x > 0)
  scatter.update(Infinity)
  assert.ok(scatter.stats.visible > 0 && scatter.stats.visible < visible)
  assert.equal(scatter.stats.tiles, tiles)
  assert.deepEqual(scatter.query(0, 0, 30), near)
  scatter.setInstanceVisibility(null)
  scatter.update(Infinity)
  assert.equal(scatter.stats.visible, visible)
  // Far away (not streamed in) gives the same answer as a fresh scatter would.
  const far = scatter.query(5000, 5000, 15)
  assert.deepEqual(
    far,
    Scatter.create({
      camera,
      tileSize: 20,
      layers: [{ name: 'box', spacing: 4, lods: [{ distance: 60, geometry, material }] }]
    }).query(5000, 5000, 15)
  )

  camera.position.set(1000, 2, 0)
  camera.updateMatrixWorld()
  scatter.update(Infinity)
  assert.ok(scatter.query(0, 0, 30).length === near.length, 'queries stay deterministic after tiles are released')

  // Changing only the draw distance keeps placement; changing spacing regenerates.
  scatter.set({ layers: [{ name: 'box', spacing: 4, lods: [{ distance: 80, geometry, material }] }] })
  scatter.update(Infinity)
  assert.ok(scatter.stats.visible > 0)
  scatter.dispose()
  assert.equal(scatter.object.parent, null)
})

test('impostor far level: one pooled mesh with the baked geometry, per-instance yaw/tint/scale', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(0, 2, 0)
  camera.updateMatrixWorld()
  const far = new MeshBasicNodeMaterial()
  const scatter = Scatter.create({
    camera,
    tileSize: 20,
    layers: [
      {
        name: 'box',
        spacing: 4,
        colorVariation: 0.2,
        lods: [{ distance: 20, geometry: new BoxGeometry(), material: new MeshBasicNodeMaterial() }],
        // What `bakeImpostor` returns: its quad, its baked material and its draw distance.
        impostor: { distance: 60, geometry: new BoxGeometry(), material: far, castShadow: false }
      }
    ]
  })
  const meshes = scatter.object.children as Mesh[]
  assert.equal(meshes.length, 2, 'one pooled mesh per level, impostor included: no draw call per instance')
  const impostor = meshes.find((m) => m.name === 'box:impostor')!
  assert.ok(impostor, 'the far level is drawn')
  assert.ok(
    !(impostor as unknown as InstancedMesh).isInstancedMesh,
    'one mesh over an InstancedBufferGeometry, not one per instance'
  )
  assert.equal(impostor.material, far, 'draws with the material weather is re-shaded onto')
  assert.equal(impostor.castShadow, false)

  // Instances past the last mesh level land here, and carry what a weather shader reads per instance.
  const geometry = impostor.geometry as InstancedBufferGeometry
  const count = geometry.instanceCount
  assert.ok(count > 0, 'distant instances land on the impostor')
  const pos = geometry.getAttribute('scatterPosition').array
  const par = geometry.getAttribute('scatterParams').array
  const range = (a: ArrayLike<number>, c: number, k: number) => Array.from({ length: c }, (_, n) => a[n * 4 + k])
  assert.ok(
    range(pos, count, 3).every((s) => s > 0),
    'scale in scatterPosition.w (baked bounds are unit)'
  )
  const tints = range(par, count, 1)
  assert.ok(tints.every((t) => t >= 0.8 && t <= 1.2) && new Set(tints).size > 1, 'per-instance tint in scatterParams.y')
  assert.ok(
    range(par, count, 2).every((r) => r > 0 && r < 1),
    'per-instance random in scatterParams.z (weather variation)'
  )
  scatter.dispose()
})

test('multi-material levels pool as single-material meshes sharing instance buffers (no shared shadow render object)', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(0, 2, 0)
  camera.updateMatrixWorld()
  const geometry = new BoxGeometry() // 6 groups, material indices 0..5
  const materials = Array.from({ length: 6 }, () => new MeshBasicNodeMaterial())
  const scatter = Scatter.create({
    camera,
    tileSize: 20,
    layers: [{ name: 'box', spacing: 4, lods: [{ distance: 40, geometry, material: materials }], colorVariation: 0.2 }]
  })
  const meshes = scatter.object.children as InstancedMesh[]
  assert.equal(meshes.length, 6, 'one mesh per material group')
  assert.equal(scatter.stats.meshes, 6)
  for (const [k, mesh] of meshes.entries()) {
    assert.ok(!Array.isArray(mesh.material), 'never a material array')
    assert.equal(mesh.material, materials[geometry.groups[k].materialIndex!])
    assert.equal(mesh.geometry.groups.length, 0)
    assert.deepEqual(
      [mesh.geometry.drawRange.start, mesh.geometry.drawRange.count],
      [geometry.groups[k].start, geometry.groups[k].count]
    )
    assert.equal(mesh.instanceMatrix, meshes[0].instanceMatrix, 'matrices shared')
    assert.equal(mesh.instanceColor, null, 'tint in the shared scatterParams, not instanceColor')
    assert.equal(
      mesh.geometry.getAttribute('scatterParams'),
      meshes[0].geometry.getAttribute('scatterParams'),
      'params shared'
    )
    assert.ok(mesh.count > 0 && mesh.count === meshes[0].count)
  }
  scatter.dispose()
})

test('bakeImpostor: the surface carries normal, roughness and mask, and the material shades with them', async () => {
  // A renderer stand-in: the bake only submits draws, so the atlas contents and node wiring can be checked without a GPU.
  const renderer = {
    autoClear: true,
    getRenderTarget: () => null,
    setRenderTarget() {},
    getClearColor: (c: unknown) => c,
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compileAsync: async () => {},
    render() {}
  } as unknown as Renderer
  const source = new MeshStandardNodeMaterial({ roughness: 0.4 })
  const impostor = await bakeImpostor(renderer, new Mesh(new BoxGeometry(), source), { size: 64, frames: 4 })
  for (const k of ['color', 'alpha', 'normal', 'roughness', 'mask'] as const)
    assert.ok(impostor.surface[k], `surface.${k}`)
  // The baked roughness (the source material's) lights the impostor, instead of one constant for every material.
  assert.equal(impostor.material.roughnessNode, impostor.surface.roughness)
  impostor.dispose()
})

test('bakeImpostor: with coverage mips the baked colour target is freed once its read-back replaces it', async () => {
  const targets: Array<{ width: number; disposed: boolean; texture: unknown }> = []
  const renderer = {
    autoClear: true,
    getRenderTarget: () => null,
    setRenderTarget(target: (typeof targets)[number] | null) {
      if (target && !targets.includes(target)) {
        targets.push(target)
        ;(target as unknown as { addEventListener: (t: string, f: () => void) => void }).addEventListener(
          'dispose',
          () => (target.disposed = true)
        )
      }
    },
    getClearColor: (c: unknown) => c,
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compileAsync: async () => {},
    render() {},
    // An opaque square atlas, as the GPU would hand it back.
    readRenderTargetPixelsAsync: async (_t: unknown, _x: number, _y: number, w: number, h: number) =>
      new Uint8Array(w * h * 4).fill(255)
  } as unknown as Renderer
  const impostor = await bakeImpostor(renderer, new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial()), {
    size: 64,
    frames: 4,
    mipmaps: 'coverage'
  })
  assert.equal(targets.length, 2, 'albedo and normal targets')
  const [albedo, normal] = targets
  assert.notEqual(impostor.texture, albedo.texture, 'drawn from the read-back atlas')
  assert.ok(albedo.disposed, 'the baked colour target is freed at once')
  assert.ok(!normal.disposed, 'the normal target is still drawn from')
  impostor.dispose()
  assert.ok(normal.disposed)
})

test('bakeImpostor keeps its atlases as bytes, and impostorFromAtlas makes the same impostor from them', async () => {
  let reads = 0
  const renderer = {
    autoClear: true,
    getRenderTarget: () => null,
    setRenderTarget() {},
    getClearColor: (c: unknown) => c,
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compileAsync: async () => {},
    render() {},
    // Each read-back a different pattern: the colour atlas first, then the surface atlas.
    readRenderTargetPixelsAsync: async (_t: unknown, _x: number, _y: number, w: number, h: number) => {
      const k = ++reads
      return Uint8Array.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * k) % 251))
    }
  } as unknown as Renderer
  const baked = await bakeImpostor(renderer, new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial()), {
    size: 64,
    frames: 4,
    mipmaps: 'coverage',
    keepAtlas: true
  })
  assert.equal(reads, 2)
  const atlas = baked.atlas
  assert.ok(atlas, 'kept')
  assert.equal(atlas.albedo.length, 3, '16, 8 and 4 px cells')
  const kept = structuredClone(atlas)
  const again = impostorFromAtlas(kept, baked.options)
  assert.deepEqual(
    (again.texture.image as { data: Uint8Array }).data,
    (baked.texture.image as { data: Uint8Array }).data
  )
  assert.deepEqual(
    (again.texture as unknown as { mipmaps: Array<{ data: Uint8Array }> }).mipmaps.map((m) => m.data),
    (baked.texture as unknown as { mipmaps: Array<{ data: Uint8Array }> }).mipmaps.map((m) => m.data)
  )
  assert.deepEqual((again.normalTexture.image as { data: Uint8Array }).data, atlas.surface)
  assert.deepEqual(again.bounds, baked.bounds)
  assert.equal(again.texture.colorSpace, baked.texture.colorSpace)
  assert.ok(again.surface.color && again.surface.normal)
  // Without keepAtlas the surface atlas is not read back.
  reads = 0
  const plain = await bakeImpostor(renderer, new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial()), {
    size: 64,
    frames: 4,
    mipmaps: 'coverage'
  })
  assert.equal(reads, 1)
  assert.equal(plain.atlas, undefined)
  for (const i of [baked, again, plain]) i.dispose()
})

test('fixed instances: each tile takes the ones inside it, stood on the terrain at their own size', () => {
  // x, z, yaw, width scale, height scale
  const instances = new Float32Array([5, 5, 0.5, 3, 20, 25, 12, 0, 4, 30, 35, 5, 0, 2, 10])
  const slope = (x: number) => x * 0.1
  const tile = placeTile([layer('stand', { instances })], 0, 0, 30, 9, slope)[0]
  // The third lies in the next tile.
  assert.equal(tile.length / INSTANCE_STRIDE, 2)
  const next = placeTile([layer('stand', { instances })], 30, 0, 30, 9, slope)[0]
  assert.equal(next.length / INSTANCE_STRIDE, 1)
  // Translation on the terrain, height scale in y, width scale in x and z.
  assert.deepEqual(
    [tile[12], tile[13], tile[14]].map((v) => +v.toFixed(4)),
    [5, 0.5, 5]
  )
  const column = (o: number, c: number) => Math.hypot(tile[o + c * 4], tile[o + c * 4 + 1], tile[o + c * 4 + 2])
  assert.equal(+column(0, 0).toFixed(4), 3)
  assert.equal(+column(0, 1).toFixed(4), 20)
  assert.equal(+column(0, 2).toFixed(4), 3)
  // Yaw and the height (the impostor's scale) in the trailing params.
  assert.equal(+tile[16].toFixed(4), 0.5)
  assert.equal(tile[17], 20)
})

test('fixed instances: a layer with a list takes no blue-noise points, and the others in its group still do', () => {
  const instances = new Float32Array([5, 5, 0, 1, 1])
  const [fixed, scattered] = placeTile(
    [layer('fixed', { group: 'g', instances }), layer('free', { group: 'g' })],
    0,
    0,
    30,
    9,
    flat
  )
  assert.equal(fixed.length / INSTANCE_STRIDE, 1)
  assert.ok(scattered.length / INSTANCE_STRIDE > 50)
  // Gaps in the terrain drop a fixed instance just as they drop a point.
  assert.equal(placeTile([layer('fixed', { instances })], 0, 0, 30, 9, () => Number.NaN)[0].length, 0)
})
