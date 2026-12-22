import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BufferAttribute,
  BufferGeometry,
  GLSLNodeBuilder,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  RepeatWrapping,
  Scene,
  Vector3,
  WGSLNodeBuilder,
  WebGPURenderer
} from 'three/webgpu'
import { getTerrainDetailTextures } from '../src/terrain-detail-textures.ts'
import { createTerrainMaterial, DEFAULT_TERRAIN_MATERIAL, type TerrainDebug } from '../src/terrain-material.ts'

test('createTerrainMaterial wires TSL nodes and supports live debug view switching', () => {
  const { material, uniforms, setDebug } = createTerrainMaterial()
  assert.ok(material instanceof MeshStandardNodeMaterial)
  assert.ok(material instanceof MeshPhysicalNodeMaterial)
  assert.equal(material.name, 'WorldTerrain')
  assert.equal(material.wireframe, false)

  assert.ok(material.positionNode, 'positionNode configured for geomorph')
  assert.ok(material.colorNode, 'colorNode configured for strata, talus, and cavity AO')
  assert.ok(material.normalNode, 'normalNode configured for triplanar rock & micro relief')
  assert.ok(material.roughnessNode, 'roughnessNode configured')
  assert.ok(material.metalnessNode, 'metalnessNode configured')
  assert.ok(material.specularIntensityNode, 'specularIntensityNode configured')
  assert.ok(material.clearcoatNode, 'clearcoatNode configured for wet shorelines')
  assert.ok(material.aoNode, 'aoNode configured for macro cavities and pebble crevices')
  assert.ok(material.emissiveNode, 'emissiveNode configured for planet night lights')

  assert.equal(uniforms.detail.value, DEFAULT_TERRAIN_MATERIAL.detail)
  assert.equal(uniforms.bump.value, DEFAULT_TERRAIN_MATERIAL.bump)
  assert.equal(uniforms.rockSlope.value, 0.85)

  const seenNodes = new Set<unknown>()
  for (const mode of ['none', 'biomes', 'lod', 'splat'] satisfies TerrainDebug[]) {
    setDebug(mode)
    assert.ok(material.colorNode, `debug mode ${mode} provides a colorNode`)
    seenNodes.add(material.colorNode)
  }
  assert.equal(seenNodes.size, 4, 'each debug mode switches to a distinct colorNode')
  setDebug('none')
})

test('createTerrainMaterial respects input overrides', () => {
  const { material, uniforms } = createTerrainMaterial({
    debug: 'splat',
    detail: 0.4,
    detailScale: 2,
    detailDistance: 400,
    bump: 0.2,
    brightness: 1.15,
    saturation: 0.9,
    wireframe: true
  })

  assert.equal(material.wireframe, true)
  assert.equal(uniforms.detail.value, 0.4)
  assert.equal(uniforms.detailScale.value, 2)
  assert.equal(uniforms.detailDistance.value, 400)
  assert.equal(uniforms.bump.value, 0.2)
  assert.equal(uniforms.brightness.value, 1.15)
  assert.equal(uniforms.saturation.value, 0.9)
})

test('createTerrainMaterial compiles clean WGSL and GLSL shaders and delays planetBlend to orbital footprints', () => {
  const { material } = createTerrainMaterial()
  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), 3))
  geo.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3))
  geo.setAttribute('color', new BufferAttribute(new Float32Array([0.3, 0.5, 0.2, 0.3, 0.5, 0.2, 0.3, 0.5, 0.2]), 3))
  geo.setAttribute(
    'biomeColor',
    new BufferAttribute(new Float32Array([0.3, 0.5, 0.2, 0.3, 0.5, 0.2, 0.3, 0.5, 0.2]), 3)
  )
  geo.setAttribute('climate', new BufferAttribute(new Float32Array([1, 20, 0, 0.1, 1, 20, 0, 0.1, 1, 20, 0, 0.1]), 4))
  geo.setAttribute('morphPosition', new BufferAttribute(new Float32Array(9), 3))
  geo.setAttribute(
    'forestFloor',
    new BufferAttribute(new Float32Array([0.1, 0.06, 0.03, 0.9, 0.1, 0.06, 0.03, 0.9, 0.1, 0.06, 0.03, 0.9]), 4)
  )
  const mesh = new Mesh(geo, material)
  mesh.userData = { detailOffset: new Vector3(), farOffset: new Vector3(), level: 0, morphRange: { x: 0, y: -1 } }

  const camera = new PerspectiveCamera(52, 16 / 9, 0.1, 1e6)
  for (const forceWebGL of [false, true]) {
    const canvas = {
      width: 640,
      height: 480,
      style: {},
      addEventListener: () => {},
      removeEventListener: () => {}
    } as unknown as HTMLCanvasElement
    const renderer = new WebGPURenderer({ canvas, forceWebGL })
    renderer.hasFeature = () => true
    renderer.hasCompatibility = () => true
    renderer.getMaxAnisotropy = () => 16
    const builder = (forceWebGL
      ? new GLSLNodeBuilder(mesh, renderer)
      : new WGSLNodeBuilder(mesh, renderer)) as unknown as {
      scene: Scene
      camera: PerspectiveCamera
      vertexShader: string
      fragmentShader: string
      build(): void
    }
    builder.scene = new Scene()
    builder.camera = camera
    builder.build()
    assert.ok(builder.vertexShader.length > 0 && builder.fragmentShader.length > 0)
  }

  const src = readFileSync(new URL('../src/terrain-material.ts', import.meta.url), 'utf8')
  assert.ok(src.includes('smoothstep(120, 320, pxFootprint)'), 'planetBlend delayed to 120-320 m/px')
  assert.ok(src.includes('float(0.38)'), 'cloud shadow minimum ambient floor protects overcast terrain')
  geo.dispose()
  material.dispose()
})

test('getTerrainDetailTextures produces cached seamless mipmapped soil and sand DataTextures', () => {
  const first = getTerrainDetailTextures()
  const second = getTerrainDetailTextures()
  assert.equal(first, second, 'caches deterministic procedural textures')

  for (const tex of [first.soilNormalMap, first.soilSurfaceMap, first.sandNormalMap]) {
    assert.equal(tex.wrapS, RepeatWrapping)
    assert.equal(tex.wrapT, RepeatWrapping)
    assert.equal(tex.minFilter, LinearMipmapLinearFilter)
    assert.equal(tex.magFilter, LinearFilter)
    assert.equal(tex.generateMipmaps, true)
  }

  assert.equal(first.soilNormalMap.image.width, 512)
  assert.equal(first.soilSurfaceMap.image.width, 512)
  assert.equal(first.sandNormalMap.image.width, 256)

  const channelStats = (data: Uint8Array, channel: number) => {
    const n = data.length / 4
    let sum = 0
    let sumSq = 0
    for (let i = channel; i < data.length; i += 4) {
      const v = data[i]
      sum += v
      sumSq += v * v
    }
    const mean = sum / n
    return { mean, sd: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) }
  }

  const soilNorm = first.soilNormalMap.image.data as Uint8Array
  const nxStat = channelStats(soilNorm, 0)
  const nyStat = channelStats(soilNorm, 1)
  const aoStat = channelStats(soilNorm, 2)
  assert.ok(nxStat.sd >= 38, `soilNormal nx sd >= 38 (got ${nxStat.sd.toFixed(1)})`)
  assert.ok(nyStat.sd >= 38, `soilNormal ny sd >= 38 (got ${nyStat.sd.toFixed(1)})`)
  assert.ok(
    aoStat.mean <= 228 && aoStat.sd >= 22,
    `soil AO contrast (mean ${aoStat.mean.toFixed(1)}, sd ${aoStat.sd.toFixed(1)})`
  )

  const surf = first.soilSurfaceMap.image.data as Uint8Array
  const albStat = channelStats(surf, 0)
  const roughStat = channelStats(surf, 1)
  const pebStat = channelStats(surf, 3)
  const meanAlbedoVar = albStat.mean / 255
  assert.ok(meanAlbedoVar > 0.44 && meanAlbedoVar < 0.56, `neutral soil albedo mean (got ${meanAlbedoVar.toFixed(3)})`)
  assert.ok(albStat.sd >= 30, `soil albedo sd >= 30 (got ${albStat.sd.toFixed(1)})`)
  assert.ok(roughStat.sd >= 22, `soil roughness sd >= 22 (got ${roughStat.sd.toFixed(1)})`)
  assert.ok(pebStat.mean >= 25, `soil pebble coverage mean >= 25 (got ${pebStat.mean.toFixed(1)})`)

  const sandNorm = first.sandNormalMap.image.data as Uint8Array
  const sandX = channelStats(sandNorm, 0)
  const sandY = channelStats(sandNorm, 1)
  const sandRatio = Math.min(sandX.sd, sandY.sd) / Math.max(sandX.sd, sandY.sd)
  assert.ok(sandRatio >= 0.7, `sand multi-directional isotropy ratio >= 0.70 (got ${sandRatio.toFixed(2)})`)
})
