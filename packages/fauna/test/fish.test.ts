import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { vec3 } from 'three/tsl'
import { World } from 'threejs-biomes'
import { deformBeforeInstancing, rotateNormalLateralShear } from '../src/common.ts'
import { DEFAULT_FISH_DETAIL, PART, buildFishMesh } from '../src/fish-geometry.ts'
import { applyFishSpecies, applyStates, createFishMaterial, createFishUniforms } from '../src/fish-material.ts'
import { FISH_SPECIES } from '../src/fish-species.ts'
import { Fauna } from '../src/fauna.ts'
import { Fish, FishSchools } from '../src/fish.ts'
import { DEFAULT_LAYER } from '../src/layer.ts'

test('swimming normal transform: orthogonal to deformed tangent and unit length', () => {
  const amp = 0.1
  const k = Math.PI * 2
  const phase = 0.9
  const bend = 0.22
  const dxOfS = (s: number) => {
    const env = 0.15 * s + 0.85 * s * s
    return amp * env * Math.sin(k * s - phase) + bend * s * s
  }
  const dxdzOfS = (s: number) => {
    const env = 0.15 * s + 0.85 * s * s
    const dEnvDs = 0.15 + 1.7 * s
    const dWaveDs = amp * (k * Math.cos(k * s - phase) * env + Math.sin(k * s - phase) * dEnvDs)
    const dBendDs = 2 * bend * s
    return -(dWaveDs + dBendDs)
  }

  const eps = 1e-6
  for (const s of [0.1, 0.35, 0.65, 0.95]) {
    const dxdz = dxdzOfS(s)
    // Numerical deformed longitudinal tangent P'(z + eps) - P'(z - eps), where s = 0.5 - z.
    const tx = (dxOfS(s - eps) - dxOfS(s + eps)) / (2 * eps)
    const ty = 0
    for (const [nx, ny, nz] of [
      [1, 0, 0],
      [-1, 0, 0],
      [0.6, 0.7, 0.38729833],
      [0, 1, 0],
      [0, 0, 1]
    ]) {
      const out = rotateNormalLateralShear(nx, ny, nz, dxdz)
      const len = Math.hypot(out[0], out[1], out[2])
      assert.ok(Math.abs(len - 1) < 1e-6, `s=${s}: non-unit length ${len}`)
      for (const v of out) assert.ok(Number.isFinite(v), `s=${s}: non-finite normal`)
      // Original tangent in z: rest tangent (tx0, 0, 1) satisfies nx*tx0 + nz*1 = 0 -> tx0 = -nz/nx (when nx != 0).
      if (Math.abs(nx) > 1e-3) {
        const restTx = -nz / nx
        const restTy = 0
        const restTz = 1
        const defTx = restTx + tx * restTz
        const defTy = restTy + ty * restTz
        const defTz = restTz
        const dot = out[0] * defTx + out[1] * defTy + out[2] * defTz
        assert.ok(Math.abs(dot) < 1e-5, `s=${s}: deformed normal not orthogonal to deformed tangent (${dot})`)
      } else {
        assert.ok(Math.abs(out[2] - nz) < 1e-6)
      }
    }
  }
})

test('deformBeforeInstancing supports optional normal node while preserving 2-arg callers', () => {
  const u = createFishUniforms()
  const mat = createFishMaterial(u)
  assert.equal(typeof mat.setupPosition, 'function')
  // Two-argument call (used by BirdFlocks) remains valid and returns the same material.
  const mat2 = createFishMaterial(u)
  const res = deformBeforeInstancing(mat2, vec3(0, 0, 0))
  assert.equal(res, mat2)
})

test('createFishMaterial wires scale bump, clearcoat, cornea, sheen, and opaque rendering', () => {
  const u = createFishUniforms()
  const mesh = buildFishMesh(FISH_SPECIES.trout.shape)
  applyFishSpecies(u, FISH_SPECIES.trout, mesh)
  applyStates(u)
  const m = createFishMaterial(u)

  assert.equal(m.transparent, false, 'fish material stays in opaque pass for water refraction and school depth sorting')
  assert.equal(m.useClearcoat, true)
  assert.equal(m.useIridescence, true)
  assert.equal(m.useSheen, true)

  for (const key of [
    'colorNode',
    'normalNode',
    'roughnessNode',
    'metalnessNode',
    'clearcoatNode',
    'clearcoatRoughnessNode',
    'clearcoatNormalNode',
    'iorNode',
    'iridescenceNode',
    'iridescenceIORNode',
    'iridescenceThicknessNode',
    'sheenNode',
    'sheenRoughnessNode',
    'emissiveNode'
  ] as const) {
    const node = m[key] as { isNode?: boolean } | null
    assert.ok(node?.isNode, `missing TSL node ${key}`)
  }

  // Shark vs bony species configure distinct gill-slit mode and scale frequencies.
  const sharkU = createFishUniforms()
  const sharkMesh = buildFishMesh(FISH_SPECIES.shark.shape)
  applyFishSpecies(sharkU, FISH_SPECIES.shark, sharkMesh)
  assert.equal(sharkU.detail.value.x, 1)
  assert.equal(u.detail.value.x, 0)
  assert.ok(sharkU.scales.value.x > u.scales.value.x, 'shark dermal denticles are finer than trout scales')
})

test('fish meshes: refined detail stays watertight and bounded across all species', () => {
  assert.ok(DEFAULT_FISH_DETAIL.rings >= 28)
  assert.ok(DEFAULT_FISH_DETAIL.sides >= 16)
  assert.ok(DEFAULT_FISH_DETAIL.finColumns >= 10)

  for (const [id, sp] of Object.entries(FISH_SPECIES)) {
    const m = buildFishMesh(sp.shape)
    const nv = m.position.length / 3
    assert.ok(nv > 600, `${id}: expected refined vertex count (${nv})`)
    for (const v of [...m.position, ...m.normal, ...m.attr]) assert.ok(Number.isFinite(v), `${id}: non-finite value`)

    const [x0, y0, z0, x1, y1, z1] = m.bounds
    assert.ok(z1 <= 0.5 + 1e-6 && z0 >= -0.5 - 1e-6, `${id}: z bounds ${z0}..${z1}`)
    assert.ok(z1 - z0 > 0.97, `${id}: length ${z1 - z0}`)
    assert.ok(x0 < 0 && x1 > 0 && x1 - x0 < 0.8, `${id}: x bounds ${x0}..${x1}`)
    assert.ok(y0 < 0 && y1 > 0 && y1 - y0 < 1, `${id}: y bounds ${y0}..${y1}`)

    // Watertightness: every directed edge in [0, bodyIndexCount) appears once and has a reverse edge.
    const edges = new Map<string, number>()
    for (let t = 0; t < m.bodyIndexCount; t += 3) {
      for (let k = 0; k < 3; k++) {
        const key = `${m.index[t + k]},${m.index[t + ((k + 1) % 3)]}`
        edges.set(key, (edges.get(key) ?? 0) + 1)
      }
    }
    for (const [key, count] of edges) {
      assert.equal(count, 1, `${id}: duplicate directed edge ${key}`)
      const [a, b] = key.split(',')
      assert.ok(edges.has(`${b},${a}`), `${id}: open boundary edge ${key}`)
    }

    // Valid part tags & fin root/edge weights.
    const parts = new Set<number>()
    for (let i = 0; i < nv; i++) {
      const part = m.attr[i * 4 + 2]
      const w = m.attr[i * 4 + 3]
      parts.add(part)
      assert.ok(w >= 0 && w <= 1, `${id}: w out of range ${w}`)
    }
    assert.ok(parts.has(PART.body) && parts.has(PART.tail))
  }
})

test('castShadow defaults on and toggles cleanly per FishSchools layer and hero Fish', () => {
  assert.equal(DEFAULT_LAYER.castShadow, true)

  const world = new World({ seed: 1 })
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000)
  const origin: [number, number, number] = [-10400, 0, 6200]
  camera.position.set(0, 5, 10)
  camera.lookAt(new Vector3(40, 0, 0))
  camera.updateMatrixWorld()

  const schools = new FishSchools({ camera, world, origin, density: 600 })
  schools.update(0, 200)
  const meshes: { castShadow: boolean; receiveShadow: boolean }[] = []
  schools.object.traverse((obj) => {
    if ('isInstancedMesh' in obj && obj.isInstancedMesh) {
      meshes.push(obj as unknown as { castShadow: boolean; receiveShadow: boolean })
    }
  })
  assert.ok(meshes.length > 0, 'expected spawned fish school meshes around river mouth')
  for (const m of meshes) {
    assert.equal(m.castShadow, true)
    assert.equal(m.receiveShadow, true)
  }

  schools.set({ castShadow: false })
  for (const m of meshes) assert.equal(m.castShadow, false)

  schools.set({ castShadow: true })
  for (const m of meshes) assert.equal(m.castShadow, true)
  schools.dispose()

  const fauna = new Fauna({
    camera,
    world,
    origin,
    fish: { density: 600, castShadow: true },
    birds: { castShadow: false }
  })
  fauna.update(0)
  assert.equal(fauna.layers.fish?.settings.castShadow, true)
  assert.equal(fauna.layers.birds?.settings.castShadow, false)
  fauna.dispose()

  const hero = new Fish({ preset: 'perch' })
  assert.equal(hero.settings.castShadow, true)
  hero.set({ castShadow: false })
  assert.equal(hero.settings.castShadow, false)
  hero.dispose()
})
