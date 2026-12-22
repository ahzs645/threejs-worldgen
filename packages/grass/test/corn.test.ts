import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ClampToEdgeWrapping,
  DirectionalLight,
  GLSLNodeBuilder,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Object3D,
  PerspectiveCamera,
  Scene,
  WGSLNodeBuilder,
  WebGLBackend,
  WebGPUBackend,
  WebGPURenderer
} from 'three/webgpu'
import { lights } from 'three/tsl'
import {
  Corn,
  FlattenMap,
  PLANT_STRIDE,
  createCanopyGeometry,
  createCornGeometry,
  createCornUniforms,
  plantRows,
  pointInPolygon,
  type CornField
} from '../src/index.ts'
import { createCanopyMaterial, createCornMaterial, getCornLeafTexture, getTasselTexture } from '../src/corn-material.ts'

// An L-shaped (concave) field with rows at 30°.
const L: CornField = {
  polygon: [
    [0, 0],
    [40, 0],
    [40, 15],
    [15, 15],
    [15, 40],
    [0, 40]
  ],
  rowDirection: Math.PI / 6,
  rowSpacing: 0.76
}
const opts = { plantSpacing: 0.18, seed: 7 }

const plants = (a: Float32Array) =>
  Array.from({ length: a.length / PLANT_STRIDE }, (_, i) =>
    Array.from(a.subarray(i * PLANT_STRIDE, (i + 1) * PLANT_STRIDE))
  )

test('rows: every plant is inside the field polygon, on the row lattice', () => {
  const out = plantRows([L], -10, -10, 50, 50, opts)
  const n = out.length / PLANT_STRIDE
  // ~ area / (row spacing × plant spacing), less the gaps.
  const area = 40 * 15 + 15 * 25
  assert.ok(n > (area / (0.76 * 0.18)) * 0.9 && n < (area / (0.76 * 0.18)) * 1.02, `plant count ${n}`)
  const bx = -Math.sin(L.rowDirection),
    bz = Math.cos(L.rowDirection)
  const v0 = L.polygon[0][0] * bx + L.polygon[0][1] * bz
  for (const [x, z] of plants(out)) {
    assert.ok(pointInPolygon(L.polygon, x, z), `(${x}, ${z}) inside`)
    assert.ok(!(x > 15.01 && z > 15.01), `(${x}, ${z}) not in the notch`)
    // Across-row position is (k + 0.5) row spacings from the first vertex, give or take 2 cm.
    const rows = (x * bx + z * bz - v0) / L.rowSpacing
    assert.ok(Math.abs(rows - Math.floor(rows) - 0.5) < 0.03, `row offset ${rows}`)
  }
})

test('rows: chunks stitch exactly (each plant in exactly one chunk)', () => {
  const whole = plants(plantRows([L], 0, 0, 40, 40, opts))
    .map((p) => p.join())
    .sort()
  const parts = [
    [0, 0],
    [16, 0],
    [32, 0],
    [0, 16],
    [16, 16],
    [32, 16],
    [0, 32],
    [16, 32],
    [32, 32]
  ]
    .flatMap(([x, z]) => plants(plantRows([L], x, z, x + 16, z + 16, opts)).map((p) => p.join()))
    .sort()
  assert.deepEqual(parts, whole)
})

test('rows: deterministic from the seed, sorted by rank', () => {
  const a = plantRows([L], 0, 0, 20, 20, opts)
  assert.deepEqual(a, plantRows([L], 0, 0, 20, 20, opts))
  assert.notDeepEqual(a, plantRows([L], 0, 0, 20, 20, { ...opts, seed: 8 }))
  const ranks = plants(a).map((p) => p[4])
  for (let i = 1; i < ranks.length; i++) assert.ok(ranks[i] >= ranks[i - 1])
  // A rank prefix is an even thinning: the first quarter of the plants spreads over the whole chunk.
  const quarter = plants(a).slice(0, ranks.length / 4)
  const west = quarter.filter(([x]) => x < 10).length
  assert.ok(Math.abs(west / quarter.length - 0.5) < 0.1)
})

test('flatten map: a stamp flattens exactly its radius, falling along the travel direction', () => {
  const map = new FlattenMap(-10, -10, 10, 10, 0.1)
  map.stamp(0, 0, 1.5, 1, 0)
  // Flat out to a texel inside the radius, standing from a texel outside it (the rim is antialiased).
  assert.equal(map.sample(0, 0), 1)
  assert.equal(map.sample(1.38, 0), 1)
  assert.equal(map.sample(0, -1.38), 1)
  assert.equal(map.sample(-0.97, 0.97), 1)
  assert.equal(map.sample(1.62, 0), 0)
  assert.equal(map.sample(0, 1.62), 0)
  assert.equal(map.sample(1.2, 1.2), 0)
  // Fall direction (G/B bytes) points forwards (+X) on the centreline.
  const o = (100 * map.width + 100) * 4
  assert.ok(map.data[o + 1] > 240 && Math.abs(map.data[o + 2] - 128) < 3)
  map.clear()
  assert.equal(map.sample(0, 0), 0)
})

test('corn: an interactor flattens its radius along the path it drives', () => {
  const tractor = new Object3D()
  tractor.position.set(10, 0.5, 10)
  const camera = new PerspectiveCamera()
  camera.position.set(10, 2, 0)
  const corn = new Corn({ camera, fields: [L], interactors: [{ object: tractor, radius: 1.2 }] })
  corn.update(Infinity)
  assert.ok(corn.stats.chunks > 0 && corn.stats.plants > 0)
  // Flat within the radius (less one 0.5 m texel), standing beyond it (plus one texel).
  const texel = corn.flattenMap.texel
  assert.equal(texel, 0.5)
  assert.equal(corn.flattened(10, 10), 1)
  assert.equal(corn.flattened(10 + 1.2 - texel, 10), 1)
  assert.equal(corn.flattened(10, 10 - 1.2 + texel), 1)
  assert.equal(corn.flattened(10 + 1.2 + texel, 10), 0)
  assert.equal(corn.flattened(10 - 1.2 - texel, 10), 0)
  // Driving 5 m in one frame flattens the whole strip, not just both ends.
  tractor.position.set(10, 0.5, 5)
  corn.update(0)
  for (const z of [5, 6, 7.5, 9]) assert.equal(corn.flattened(10.6, z), 1, `z = ${z}`)
  assert.equal(corn.flattened(12, 7.5), 0)
  // High above the corn (a drone, a bird) it flattens nothing.
  tractor.position.set(5, 30, 5)
  corn.update(0)
  tractor.position.set(5, 30, 2)
  corn.update(0)
  assert.equal(corn.flattened(5, 3), 0)
  // Interaction off: nothing new is flattened.
  corn.set({ interactionStrength: 0 })
  tractor.position.set(3, 0, 3)
  corn.update(0)
  assert.equal(corn.flattened(3, 3), 0)
  // Back on: the track restarts where the tractor is now, with no stripe from where it was before the pause.
  corn.set({ interactionStrength: 1 })
  corn.update(0)
  assert.equal(corn.flattened(3, 3), 1)
  assert.equal(corn.flattened(4.5, 2.25), 0, 'no stripe back to the position before interaction was off')
  corn.dispose()
})

test('corn: set/reset, plain-JSON settings, and plants only near the camera', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(5, 1.7, 5)
  const corn = new Corn({ camera, fields: [L], growth: 0.3 })
  corn.update(Infinity)
  const near = corn.stats.plants
  assert.equal(corn.settings.growth, 0.3)
  corn.set({ harvested: true, wind: { strength: 0 } })
  assert.equal(corn.settings.harvested, true)
  assert.equal(corn.settings.wind.speed, 0.7)
  corn.reset({ fields: [L] })
  assert.equal(corn.settings.growth, 0.8)
  const { interactors: _i, sun: _s, ...json } = corn.settings
  assert.deepEqual(JSON.parse(JSON.stringify(json)), json)
  // From 200 m up there are no plants, only the canopy.
  camera.position.set(5, 200, 5)
  corn.update(Infinity)
  assert.equal(corn.stats.plants, 0)
  assert.ok(near > 0)
  corn.dispose()
})

test('geometry: plant model levels of detail and the canopy surface', () => {
  const counts = [0, 1, 2].map((d) => createCornGeometry(d).getAttribute('position').count)
  assert.ok(counts[0] > counts[1] && counts[1] > counts[2], `vertex counts ${counts}`)
  const g = createCanopyGeometry([L], 1, () => 0)
  const pos = g.getAttribute('position')
  const nrm = g.getAttribute('normal')
  const wall = g.getAttribute('aCanopy')
  let wallVerts = 0
  for (let i = 0; i < pos.count; i++) {
    if (wall.getZ(i) > 0.5) {
      wallVerts++
      const len = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i))
      assert.ok(Math.abs(len - 1) < 1e-3, `wall vertex ${i} unit normal`)
      assert.ok(nrm.getY(i) > 0.5, `wall vertex ${i} tilts upward to catch sky light`)
    }
  }
  assert.ok(wallVerts > 0, 'canopy geometry includes perimeter wall skirt vertices')
  let topArea = 0
  const idx = g.index!.array
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]]
    if (wall.getZ(a) || wall.getZ(b) || wall.getZ(c)) continue
    const ux = pos.getX(b) - pos.getX(a),
      uz = pos.getZ(b) - pos.getZ(a)
    const vx = pos.getX(c) - pos.getX(a),
      vz = pos.getZ(c) - pos.getZ(a)
    topArea += Math.abs(ux * vz - uz * vx) / 2
  }
  assert.ok(Math.abs(topArea - (40 * 15 + 15 * 25)) < 1, `canopy area ${topArea}`)
})

test('corn: update() after dispose() is a no-op and rebuilds no chunks (grass #04)', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(10, 2, 10)
  const corn = new Corn({ camera, fields: [L] })
  corn.update(Infinity)
  assert.ok(corn.stats.chunks > 0)
  corn.dispose()
  const children = corn.object.children.length // the canopy surface, if any; chunk meshes are gone
  assert.doesNotThrow(() => corn.update(Infinity), 'update() after dispose()')
  assert.equal(corn.object.children.length, children, 'no chunk meshes rebuilt')
  assert.equal(corn.stats.chunks, 0)
  assert.equal(corn.stats.plants, 0)
})

test('corn: two fields on one scene update independently, disposing one leaves the other running', () => {
  const scene = new Scene()
  const camera = new PerspectiveCamera()
  const a = new Corn({ camera, scene, fields: [L] })
  const b = new Corn({ camera, scene, fields: [L] })
  let ca = 0
  let cb = 0
  a.update = () => {
    ca++
  }
  b.update = () => {
    cb++
  }
  const render = () => scene.onBeforeRender(null as never, scene, camera, null as never, null as never, null as never)

  render()
  assert.deepEqual([ca, cb], [1, 1])
  a.dispose()
  render()
  assert.deepEqual([ca, cb], [1, 2], 'B keeps updating and A never runs again')
  b.dispose()
  render()
  assert.deepEqual([ca, cb], [1, 2])
})

test('corn: chunk planting is deterministic from the seed', () => {
  const camera = new PerspectiveCamera()
  camera.position.set(10, 2, 10)
  const plant = (seed: number) => {
    const corn = new Corn({ camera, fields: [L], seed })
    corn.update(Infinity)
    const offsets: number[] = []
    for (const child of corn.object.children) {
      const attribute = (child as Mesh).geometry.getAttribute?.('aOffset')
      if (attribute) offsets.push(...Array.from((attribute.array as Float32Array).subarray(0, attribute.count * 4)))
    }
    const plants = corn.stats.plants
    corn.dispose()
    return { offsets, plants }
  }
  const a = plant(3)
  const b = plant(3)
  assert.ok(a.plants > 0)
  assert.equal(b.plants, a.plants)
  assert.deepEqual(b.offsets, a.offsets, 'the same seed plants the same chunk contents')
  assert.notDeepEqual(plant(4).offsets, a.offsets, 'a different seed plants a different layout')
})

test('corn: an interactor given as a ref (a React ref to the tractor) flattens once it mounts', () => {
  const tractor = new Object3D()
  tractor.position.set(10, 0.5, 10)
  const ref: { current: Object3D | null } = { current: null }
  const camera = new PerspectiveCamera()
  camera.position.set(10, 2, 0)
  const corn = new Corn({ camera, fields: [L], interactors: [{ object: ref, radius: 1.2 }] })
  corn.update(Infinity)
  assert.equal(corn.flattened(10, 10), 0, 'an unmounted ref flattens nothing')
  ref.current = tractor
  corn.update(0)
  assert.equal(corn.flattened(10, 10), 1, 'the mounted tractor flattens its radius')
  assert.equal(corn.flattened(10 + 1.2 + corn.flattenMap.texel, 10), 0)
  corn.dispose()
})

test('corn geometry: stalk nodes, sheaths, flag collar, ruffled leaves, panicle tassels and valid triangles', () => {
  for (const d of [0, 1, 2]) {
    const g = createCornGeometry(d)
    const pos = g.getAttribute('position')
    const nrm = g.getAttribute('normal')
    const idx = g.index!.array
    for (let i = 0; i < nrm.count; i++) {
      const len = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i))
      assert.ok(Math.abs(len - 1) < 1e-3, `LOD ${d} vertex ${i} unit normal`)
    }
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]]
      const ux = pos.getX(b) - pos.getX(a),
        uy = pos.getY(b) - pos.getY(a),
        uz = pos.getZ(b) - pos.getZ(a)
      const vx = pos.getX(c) - pos.getX(a),
        vy = pos.getY(c) - pos.getY(a),
        vz = pos.getZ(c) - pos.getZ(a)
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
      assert.ok(area > 1e-9, `LOD ${d} triangle ${t / 3} non-degenerate`)
    }
  }

  const g0 = createCornGeometry(0)
  const pos = g0.getAttribute('position')
  const uv = g0.getAttribute('uv')
  const part = g0.getAttribute('aPart')

  let nodeVertices = 0
  let maxNodeRadius = 0
  let minMidRadius = Infinity
  let sheathVerts = 0
  let flagCollarVerts = 0
  let tasselVerts = 0
  let tasselMinY = Infinity
  let tasselMaxY = -Infinity

  for (let i = 0; i < pos.count; i++) {
    const p = part.getX(i)
    const node = part.getY(i)
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i)
    const r = Math.hypot(x, z)
    if (p === 0 && y > 0.2 && y < 1.9) {
      if (node > 0.9) {
        nodeVertices++
        maxNodeRadius = Math.max(maxNodeRadius, r)
      } else if (node === 0) {
        minMidRadius = Math.min(minMidRadius, r)
      }
    }
    if (p === 1) {
      if (uv.getY(i) < 0.08 && r < 0.03) sheathVerts++
      if (y > 1.95 && y < 2.1 && r < 0.03) flagCollarVerts++
    }
    if (p === 2) {
      tasselVerts++
      tasselMinY = Math.min(tasselMinY, y)
      tasselMaxY = Math.max(tasselMaxY, y)
    }
  }

  assert.ok(nodeVertices > 0 && maxNodeRadius > minMidRadius * 1.15, 'stalk has swollen nodal rings')
  assert.ok(sheathVerts > 50, 'leaves wrap the stalk in clasping sheaths')
  assert.ok(flagCollarVerts > 0, 'flag-leaf collar frames STALK_TOP')
  assert.ok(tasselVerts >= 200, `LOD 0 panicle tassel has rich crossed spikelet ribbons (${tasselVerts} verts)`)
  assert.ok(tasselMinY < 2.05 && tasselMaxY > 2.35, 'tassel emerges inside flag collar and reaches full height')
})

test('corn textures: tassel spikelet alpha and parallel leaf venation are deterministic and mipmapped', () => {
  const tt = getTasselTexture()
  assert.equal(tt, getTasselTexture(), 'tassel texture is cached')
  assert.equal(tt.image.width, 256)
  assert.equal(tt.image.height, 256)
  assert.equal(tt.wrapS, ClampToEdgeWrapping)
  assert.equal(tt.wrapT, ClampToEdgeWrapping)
  assert.equal(tt.generateMipmaps, true)
  const td = tt.image.data as Uint8Array
  let opaque = 0
  let clear = 0
  let blackHalo = 0
  for (let i = 0; i < td.length; i += 4) {
    if (td[i + 3] > 200) opaque++
    else if (td[i + 3] === 0) {
      clear++
      if (td[i] < 40 || td[i + 1] < 40) blackHalo++
    }
  }
  assert.ok(opaque > 10000 && clear > 20000, 'tassel card has distinct spikelet silhouette and gaps')
  assert.equal(blackHalo, 0, 'transparent texels hold warm spikelet RGB so mipmaps never darken edges')

  const lt = getCornLeafTexture()
  assert.equal(lt, getCornLeafTexture(), 'leaf texture is cached')
  assert.equal(lt.image.width, 512)
  assert.equal(lt.image.height, 256)
  assert.equal(lt.wrapS, ClampToEdgeWrapping)
  const ld = lt.image.data as Uint8Array
  let minR = 255
  let maxR = 0
  let frayedTip = 0
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 512; x++) {
      const o = (y * 512 + x) * 4
      minR = Math.min(minR, ld[o])
      maxR = Math.max(maxR, ld[o])
      if (y < 180) assert.equal(ld[o + 3], 255, 'lower blade is solid')
      if (y > 220 && ld[o + 3] < 100) frayedTip++
    }
  }
  assert.ok(maxR - minR > 120, 'leaf texture encodes high-contrast parallel veins and midrib')
  assert.ok(frayedTip > 5000, 'leaf tip encodes frayed longitudinal fiber splits')
})

test('corn materials: LOD 0 and canopy compile cleanly to WGSL and GLSL with expected PBR/SSS nodes', () => {
  const canvas = { style: {}, width: 800, height: 600, addEventListener: () => {}, removeEventListener: () => {} }
  const scene = new Scene()
  const camera = new PerspectiveCamera()
  const sun = new DirectionalLight('#fff', 3)
  const u = createCornUniforms()
  const base = createCornGeometry(0)
  const g = new InstancedBufferGeometry()
  g.setIndex(base.index)
  for (const name of ['position', 'normal', 'uv', 'aPart']) g.setAttribute(name, base.getAttribute(name))
  g.setAttribute('aOffset', new InstancedBufferAttribute(new Float32Array([0, 0, 0, 0]), 4))
  g.setAttribute('aPlant', new InstancedBufferAttribute(new Float32Array([0.5, 0.5]), 2))
  g.instanceCount = 1
  const cornMat = createCornMaterial(u, 0)
  assert.ok(cornMat.alphaTest > 0.3 && cornMat.alphaTest < 0.6)
  assert.ok(cornMat.aoNode, 'corn material configures aoNode')
  const cornMesh = new Mesh(g, cornMat)
  const canopyMat = createCanopyMaterial(u)
  assert.ok(canopyMat.emissiveNode, 'canopy material configures backlitSSSNode emissiveNode')
  assert.ok(canopyMat.aoNode, 'canopy material configures contactAONode aoNode')
  assert.ok(canopyMat.specularIntensityNode, 'canopy material configures specularIntensityNode')
  assert.ok(canopyMat.specularColorNode, 'canopy material configures specularColorNode')
  const canopyMesh = new Mesh(
    createCanopyGeometry([L], 1, () => 0),
    canopyMat
  )
  scene.add(sun, cornMesh, canopyMesh)

  interface CompiledBuilder {
    scene: Scene
    camera: PerspectiveCamera
    lightsNode: unknown
    build(): void
    vertexShader: string
    fragmentShader: string
  }

  for (const [label, Builder, Backend] of [
    ['WGSL', WGSLNodeBuilder, WebGPUBackend],
    ['GLSL', GLSLNodeBuilder, WebGLBackend]
  ] as const) {
    const compile = (mesh: Mesh) => {
      const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement })
      const be = new Backend({}) as unknown as {
        renderer: WebGPURenderer
        hasFeature: () => boolean
        compatibilityCheck: () => boolean
        getMaxAnisotropy: () => number
      }
      be.renderer = renderer
      be.hasFeature = () => true
      be.compatibilityCheck = () => true
      be.getMaxAnisotropy = () => 4
      ;(renderer as unknown as { backend: typeof be; hasFeature: () => boolean }).backend = be
      ;(renderer as unknown as { hasFeature: () => boolean }).hasFeature = () => true
      const b = new Builder(mesh, renderer) as unknown as CompiledBuilder
      b.scene = scene
      b.camera = camera
      b.lightsNode = lights([sun])
      b.build()
      return b
    }

    const cb = compile(cornMesh)
    assert.ok(!/dFdx|dFdy|fwidth|dpdx|dpdy/.test(cb.vertexShader), `${label} corn VS free of derivatives`)
    assert.ok(/dpdx|dFdx/.test(cb.fragmentShader), `${label} corn FS computes vein normal derivatives`)
    assert.ok(cb.fragmentShader.includes('discard'), `${label} corn FS compiles alpha cutout`)
    assert.ok(
      cb.fragmentShader.includes('0.35') && cb.fragmentShader.includes('0.75'),
      `${label} upper/lower roughness`
    )
    assert.ok(cb.fragmentShader.includes('0.55'), `${label} warm SSS translucency`)
    assert.ok(!/NaN|undefined/.test(cb.fragmentShader))

    const kb = compile(canopyMesh)
    assert.ok(!/dFdx|dFdy|fwidth|dpdx|dpdy/.test(kb.vertexShader), `${label} canopy VS free of derivatives`)
    assert.ok(/dpdx|dFdx/.test(kb.fragmentShader), `${label} canopy FS computes row/streak normal derivatives`)
    assert.ok(kb.fragmentShader.includes('3.2'), `${label} canopy FS compiles matching backlit SSS lobe`)
    assert.ok(!/NaN|undefined/.test(kb.fragmentShader))
  }
})
