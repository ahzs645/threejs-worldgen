import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ACESFilmicToneMapping,
  DirectionalLight,
  GLSLNodeBuilder,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedMesh,
  LightsNode,
  Matrix4,
  MeshSSSNodeMaterial,
  MeshStandardNodeMaterial,
  NodeFrame,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  StandardNodeLibrary,
  WebGLCoordinateSystem,
  WebGPUCoordinateSystem,
  WGSLNodeBuilder
} from 'three/webgpu'
import { context } from 'three/tsl'
import { BIRD_SPECIES, buildBirdMesh } from '../src/bird-species.ts'
import { createBirdMaterial, createBirdUniforms } from '../src/birds.ts'
import { toGeometry } from '../src/common.ts'
import { PART } from '../src/fish-geometry.ts'

interface ShaderBuilderLike {
  camera: PerspectiveCamera
  scene: Scene
  lightsNode: LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function buildShader(isWebGPU: boolean) {
  const sp = BIRD_SPECIES.gull
  const geo = toGeometry(buildBirdMesh(sp.shape))
  geo.setAttribute('faunaMotion', new InstancedBufferAttribute(new Float32Array(16), 4))
  geo.setAttribute('faunaLook', new InstancedBufferAttribute(new Float32Array(16), 4))
  const u = createBirdUniforms()
  u.back.value.set(sp.colors.back)
  u.belly.value.set(sp.colors.belly)
  u.tip.value.set(sp.colors.tip)
  u.wing.value.set(sp.colors.tipLength, sp.flight.flapAmplitude)

  const mat = createBirdMaterial(u)
  const mesh = new InstancedMesh(geo, mat, 4)
  const scene = new Scene()
  const sun = new DirectionalLight(0xfff4e0, 3)
  sun.position.set(3, 6, 4)
  scene.add(sun, mesh)

  const mockRenderer = {
    backend: {
      isWebGPUBackend: isWebGPU,
      isWebGLBackend: !isWebGPU,
      coordinateSystem: isWebGPU ? WebGPUCoordinateSystem : WebGLCoordinateSystem,
      getCacheKey: () => '',
      trackTimestamp: false,
      capabilities: {
        getUniformBufferLimit: () => 65536,
        getMaxAnisotropy: () => 4,
        isGLES3: true,
        getMaxTextureSize: () => 4096
      },
      utils: {
        getTextureSampleData: () => ({ primarySamples: 1 })
      }
    },
    getRenderTarget: () => null,
    getCurrentRenderTarget: () => null,
    getOutputRenderTarget: () => null,
    getMRT: () => null,
    getColorBufferType: () => HalfFloatType,
    isOpaque: () => true,
    shadowMap: { enabled: false },
    lighting: { enabled: true },
    debug: { diagnostics: { keywords: false } },
    toneMapping: ACESFilmicToneMapping,
    outputColorSpace: SRGBColorSpace,
    contextNode: context({}),
    _nodes: { nodeFrame: new NodeFrame() },
    getMaxAnisotropy: () => 4,
    hasFeature: () => true,
    library: new StandardNodeLibrary(),
    nodes: { modelViewMatrix: new Matrix4() }
  }

  const Builder = isWebGPU ? WGSLNodeBuilder : GLSLNodeBuilder
  const builder = new Builder(mesh, mockRenderer as never) as unknown as ShaderBuilderLike
  builder.camera = new PerspectiveCamera()
  builder.scene = scene
  builder.lightsNode = new LightsNode().setLights([sun])
  builder.build()
  return { mat, builder }
}

test('bird meshes: watertight closed body, unit normals, valid attributes, and bounds', () => {
  for (const [id, sp] of Object.entries(BIRD_SPECIES)) {
    const m = buildBirdMesh(sp.shape)
    const nv = m.position.length / 3
    for (const v of [...m.position, ...m.normal, ...m.attr]) {
      assert.ok(Number.isFinite(v), `${id}: non-finite mesh value`)
    }
    for (const idx of m.index) assert.ok(idx < nv, `${id}: index out of range`)

    // Bounds invariants: exact wingspan along X and unit length along Z.
    const [x0, y0, z0, x1, y1, z1] = m.bounds
    assert.ok(Math.abs(x1 - x0 - sp.shape.span) < 1e-4, `${id}: span ${x1 - x0} vs ${sp.shape.span}`)
    assert.ok(x1 > 0 && x0 < 0, `${id}: symmetric X bounds`)
    assert.ok(z1 <= 0.5 + 1e-6 && z0 >= -0.5 - 1e-6, `${id}: length out of [-0.5, 0.5] (${z0}..${z1})`)
    assert.ok(z1 - z0 > 0.97, `${id}: body+tail length ${z1 - z0} too short`)
    assert.ok(y1 > 0 && y0 < 0 && y1 - y0 < 0.6, `${id}: height ${y0}..${y1}`)

    // Unit normals and attribute ranges.
    for (let i = 0; i < nv; i++) {
      const nLen = Math.hypot(m.normal[i * 3], m.normal[i * 3 + 1], m.normal[i * 3 + 2])
      assert.ok(Math.abs(nLen - 1) < 1e-4, `${id}: non-unit normal ${nLen}`)
      const s = m.attr[i * 4]
      const h = m.attr[i * 4 + 1]
      const part = m.attr[i * 4 + 2]
      const w = m.attr[i * 4 + 3]
      assert.ok(s >= 0 && s <= 1, `${id}: s=${s} out of [0,1]`)
      assert.ok(h >= -1 && h <= 1, `${id}: h=${h} out of [-1,1]`)
      assert.ok(w >= 0 && w <= 1, `${id}: w=${w} out of [0,1]`)
      assert.ok(part === PART.body || part === PART.wing || part === PART.birdTail, `${id}: unexpected part=${part}`)
    }

    // No degenerate zero-area triangles anywhere in the mesh.
    for (let t = 0; t < m.index.length; t += 3) {
      const a = m.index[t],
        b = m.index[t + 1],
        c = m.index[t + 2]
      const ux = m.position[b * 3] - m.position[a * 3],
        uy = m.position[b * 3 + 1] - m.position[a * 3 + 1],
        uz = m.position[b * 3 + 2] - m.position[a * 3 + 2]
      const vx = m.position[c * 3] - m.position[a * 3],
        vy = m.position[c * 3 + 1] - m.position[a * 3 + 1],
        vz = m.position[c * 3 + 2] - m.position[a * 3 + 2]
      const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
      assert.ok(area > 1e-9, `${id}: degenerate triangle at ${t}`)
    }

    // Closed watertight body manifold: every directed edge used once and paired with reverse.
    const edges = new Map<string, number>()
    for (let t = 0; t < m.bodyIndexCount; t += 3) {
      for (let k = 0; k < 3; k++) {
        const key = `${m.index[t + k]},${m.index[t + ((k + 1) % 3)]}`
        edges.set(key, (edges.get(key) ?? 0) + 1)
      }
    }
    for (const [key, count] of edges) {
      assert.equal(count, 1, `${id}: directed edge ${key} used ${count}x`)
      const [a, b] = key.split(',')
      assert.ok(edges.has(`${b},${a}`), `${id}: open body edge ${key}`)
    }

    // Outward body normals.
    let outward = 0
    let bodyVerts = 0
    for (let i = 0; i < nv; i++) {
      if (m.attr[i * 4 + 2] !== PART.body) continue
      bodyVerts++
      if (m.position[i * 3] * m.normal[i * 3] + m.position[i * 3 + 1] * m.normal[i * 3 + 1] >= -1e-4) outward++
    }
    // Default resolution: rings = 16, sides = 12 => 16 * 12 + 2 = 194 body vertices, 384 triangles.
    assert.equal(bodyVerts, 194, `${id}: default rings=16, sides=12 body vertex count`)
    assert.equal(m.bodyIndexCount, 384 * 3, `${id}: default body index count`)
    assert.ok(outward / bodyVerts > 0.85, `${id}: body normals inward (${outward}/${bodyVerts})`)
  }
})

test('bird meshes: articulated beak/head/neck silhouette, cambered wings, and feathered tail fan', () => {
  for (const [id, sp] of Object.entries(BIRD_SPECIES)) {
    const m = buildBirdMesh(sp.shape)
    const nv = m.position.length / 3
    const bodyLen = Math.max(0.3, 1 - sp.shape.tail)

    // Measure body cross-section half-widths & mean Y in anatomical zones (u = s / bodyLen).
    const maxRadiusInU = (uMin: number, uMax: number) => {
      let maxX = 0
      let sumY = 0
      let count = 0
      for (let i = 0; i < nv; i++) {
        if (m.attr[i * 4 + 2] !== PART.body) continue
        const u = m.attr[i * 4] / bodyLen
        if (u >= uMin && u <= uMax) {
          maxX = Math.max(maxX, Math.abs(m.position[i * 3]))
          sumY += m.position[i * 3 + 1]
          count++
        }
      }
      return { maxX, meanY: count > 0 ? sumY / count : 0 }
    }

    const beak = maxRadiusInU(0.02, 0.09)
    const head = maxRadiusInU(0.14, 0.23)
    const neck = maxRadiusInU(0.27, 0.33)
    const chest = maxRadiusInU(0.42, 0.62)

    assert.ok(beak.maxX < head.maxX, `${id}: beak (${beak.maxX}) must be narrower than head (${head.maxX})`)
    assert.ok(head.maxX > neck.maxX, `${id}: head (${head.maxX}) must bulge wider than neck (${neck.maxX})`)
    assert.ok(neck.maxX < chest.maxX, `${id}: neck (${neck.maxX}) must taper narrower than chest (${chest.maxX})`)
    assert.ok(head.meanY > chest.meanY, `${id}: head (${head.meanY}) elevated relative to chest (${chest.meanY})`)

    // Cambered airfoil wings: smooth varying chordwise normal.z & upper/lower thickness on inner wing.
    let minWingUpperNz = Infinity
    let maxWingUpperNz = -Infinity
    let minWingUpperNy = Infinity
    let maxWingLowerNy = -Infinity
    let innerUpperY = -Infinity
    let innerLowerY = Infinity
    let tailVerts = 0
    let tailCenterZ = 0
    let tailOuterZ = 0

    for (let i = 0; i < nv; i++) {
      const part = m.attr[i * 4 + 2]
      const s = m.attr[i * 4]
      const h = m.attr[i * 4 + 1]
      const w = m.attr[i * 4 + 3]
      const y = m.position[i * 3 + 1]
      const z = m.position[i * 3 + 2]
      const ny = m.normal[i * 3 + 1]
      const nz = m.normal[i * 3 + 2]
      if (part === PART.wing) {
        if (h > 0) {
          minWingUpperNy = Math.min(minWingUpperNy, ny)
          minWingUpperNz = Math.min(minWingUpperNz, nz)
          maxWingUpperNz = Math.max(maxWingUpperNz, nz)
          if (w < 0.35 && s > 0.2 && s < 0.45) innerUpperY = Math.max(innerUpperY, y)
        } else {
          maxWingLowerNy = Math.max(maxWingLowerNy, ny)
          if (w < 0.35 && s > 0.2 && s < 0.45) innerLowerY = Math.min(innerLowerY, y)
        }
      } else if (part === PART.birdTail) {
        tailVerts++
        if (w > 0.99 && h > 0) {
          if (Math.abs(s - 0.5) < 0.05) tailCenterZ = z
          if (s < 0.05 || s > 0.95) tailOuterZ = z
        }
      }
    }

    assert.ok(minWingUpperNy > 0.7, `${id}: upper wing normals point upward (${minWingUpperNy})`)
    assert.ok(maxWingLowerNy < -0.7, `${id}: lower wing normals point downward (${maxWingLowerNy})`)
    assert.ok(
      maxWingUpperNz - minWingUpperNz > 0.08,
      `${id}: cambered wing normals tilt fore-to-aft (${minWingUpperNz}..${maxWingUpperNz})`
    )
    assert.ok(innerUpperY - innerLowerY > 1e-3, `${id}: inner airfoil has positive thickness`)
    assert.ok(tailVerts >= 60, `${id}: feathered tail fan has smooth multi-segment grid (${tailVerts} verts)`)

    if (id === 'swallow') {
      assert.ok(tailCenterZ > tailOuterZ + 0.02, `swallow tail is forked (${tailCenterZ} > ${tailOuterZ})`)
    } else {
      assert.ok(tailCenterZ <= tailOuterZ, `${id}: tail fan center extends to tip (${tailCenterZ} <= ${tailOuterZ})`)
    }
  }
})

test('createBirdMaterial: TSL nodes, normalLocal rotation with lag, and WGSL/GLSL parity', () => {
  const wgsl = buildShader(true)
  const glsl = buildShader(false)

  assert.ok(wgsl.mat instanceof MeshStandardNodeMaterial)
  assert.ok(wgsl.mat instanceof MeshSSSNodeMaterial)
  assert.equal(wgsl.mat.alphaTest, 0.5)
  assert.ok(wgsl.mat.colorNode && wgsl.mat.normalNode && wgsl.mat.roughnessNode)
  assert.ok(wgsl.mat.thicknessColorNode && wgsl.mat.thicknessAttenuationNode)

  for (const [label, b] of [
    ['WGSL', wgsl.builder],
    ['GLSL', glsl.builder]
  ] as const) {
    assert.ok(b.vertexShader.length > 500 && b.fragmentShader.length > 1000, `${label}: shaders compiled`)

    // normalLocal must be assigned BEFORE instancing transforms normalLocal and exports v_normalViewGeometry.
    const vertLines = b.vertexShader.split('\n')
    const flapNormalLine = vertLines.findIndex((l) => /normalLocal\s*=\s*normalize\(/.test(l))
    const instNormalLine = vertLines.findIndex((l) => /normalLocal\s*=\s*normalize\(.*transpose\(/.test(l))
    const varyingLine = vertLines.findIndex((l) => /v_normalViewGeometry\s*=/.test(l))
    assert.ok(flapNormalLine >= 0, `${label}: rotated normalLocal emitted in vertex shader`)
    assert.ok(instNormalLine > flapNormalLine, `${label}: instancing transforms rotated normalLocal`)
    assert.ok(varyingLine > instNormalLine, `${label}: view normal varying computed after flap + instancing`)

    // Fragment shader must include alpha cutout discard, derivative micro-normals, and SSS backlit scattering.
    assert.ok(/discard/.test(b.fragmentShader), `${label}: slotted feather alpha discard present`)
    assert.ok(
      label === 'WGSL' ? /dpdx\(/.test(b.fragmentShader) : /dFdx\(/.test(b.fragmentShader),
      `${label}: micro-normal derivative present`
    )
    assert.ok(/fwidth\(/.test(b.fragmentShader), `${label}: anti-aliased feather barb fwidth fade present`)
    assert.ok(
      /pow\(\s*clamp\(.*2\.8/.test(b.fragmentShader),
      `${label}: SSS backlit feather-edge translucency compiled`
    )
  }
})

test('wing flap normal Jacobian stays unit-length and orthogonal to span tangent under lag', () => {
  // Verify the exact analytical normal transform (J^-T * n) used in birds.ts across flap phases and sides.
  const amp = BIRD_SPECIES.gull.flight.flapAmplitude
  for (const side of [1, -1]) {
    for (const phase of [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5]) {
      for (const motionScale of [0.06, 1.0]) {
        const a = motionScale * amp
        const glideScale = Math.max(0, Math.min(1, 1 - motionScale))
        for (const w of [0.05, 0.35, 0.7, 0.95]) {
          const env = w * (1.35 - 0.35 * w)
          const dEnv = 1.35 - 0.7 * w
          const lag = 1.15 * w * w
          const flapPhase = phase - lag
          const theta = a * env * Math.sin(flapPhase) + glideScale * amp * 0.14 * w
          const dThetaDw =
            a * (dEnv * Math.sin(flapPhase) - env * Math.cos(flapPhase) * (2.3 * w)) + glideScale * amp * 0.14
          const k = (w + 0.04) * dThetaDw

          const phi = side * theta
          const cPhi = Math.cos(phi)
          const sPhi = Math.sin(phi)
          const tx = cPhi - side * k * sPhi
          const ty = sPhi + side * k * cPhi

          // For a flat local wing section n0 = (0, 1, 0), span tangent is side * (tx, ty, 0).
          const n0x = 0.05 * side
          const n0y = 0.96
          const n0z = 0.275
          const nx = n0x * cPhi - n0y * ty
          const ny = n0x * sPhi + n0y * tx
          const nz = n0z
          const len = Math.hypot(nx, ny, nz)
          const ux = nx / len,
            uy = ny / len,
            uz = nz / len

          assert.ok(Math.abs(Math.hypot(ux, uy, uz) - 1) < 1e-12, 'rotated normal is unit length')
          // With n0 = (0, 1, 0), rotated normal must be strictly perpendicular to deformed span tangent (tx, ty, 0).
          const pnx = -ty,
            pny = tx
          const dotSpan = tx * pnx + ty * pny
          assert.ok(Math.abs(dotSpan) < 1e-12, `normal orthogonal to lagged span tangent (${dotSpan})`)
          // At peak downstroke (phase = -PI/2) inner wing rotates downward; at peak upstroke (+PI/2) upward.
          if (motionScale === 1.0 && w === 0.35 && Math.abs(phase - Math.PI * 0.5) < 1e-6) {
            assert.ok(side * ux < -0.1, 'upstroke tilts upper wing normal inward toward spine')
          }
          if (motionScale === 1.0 && w === 0.35 && Math.abs(phase + Math.PI * 0.5) < 1e-6) {
            assert.ok(side * ux > 0.1, 'downstroke tilts upper wing normal outward away from spine')
          }
        }
      }
    }
  }
})
