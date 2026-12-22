import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { GLSLNodeBuilder, type Mesh, PerspectiveCamera, Scene, WGSLNodeBuilder, WebGPURenderer } from 'three/webgpu'
import { Grass, presets, type GrassLOD, type PresetName } from '../src/index.ts'
import { resolveSettings } from '../src/grass-settings.ts'
import { createGrassMaterial, createGrassUniforms } from '../src/material.ts'
import { float } from 'three/tsl'

type Vec4 = [number, number, number, number]

/** Independent transcription of the shader curve in src/material.ts: four LOD levels, linearly
 *  interpolated between consecutive distances, clamped outside the first and last. */
function shaderDensity(dist: number, d: Vec4, k: Vec4) {
  const seg = (a: number, b: number) => Math.min(1, Math.max(0, (dist - a) / Math.max(b - a, 1e-3)))
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  return mix(mix(mix(k[0], k[1], seg(d[0], d[1])), k[2], seg(d[1], d[2])), k[3], seg(d[2], d[3]))
}

const field = (lods?: GrassLOD[]) => new Grass({ camera: new PerspectiveCamera(), lods })

const near = (a: number, b: number) => Math.abs(a - b) < 1e-12

test('lod density: CPU densityAt matches the shader curve at every LOD distance and segment midpoint', () => {
  const lods: GrassLOD[] = [
    { distance: 5, density: 0.9, segments: 5 },
    { distance: 18, density: 0.4, segments: 3 },
    { distance: 41, density: 0.12, segments: 2 },
    { distance: 90, density: 0.02, segments: 1 }
  ]
  const d: Vec4 = [5, 18, 41, 90]
  const k: Vec4 = [0.9, 0.4, 0.12, 0.02]
  const grass = field(lods)

  // The GPU reads the same thresholds and densities as the CPU curve.
  assert.deepEqual(grass.uniforms.lodDistances.value.toArray(), [...d])
  assert.deepEqual(grass.uniforms.lodDensities.value.toArray(), [...k])

  // Each LOD distance, one midpoint per segment, and the clamped ends.
  const samples = [0, d[0], (d[0] + d[1]) / 2, d[1], (d[1] + d[2]) / 2, d[2], (d[2] + d[3]) / 2, d[3], d[3] + 110]
  for (const dist of samples) assert.ok(near(grass.densityAt(dist), shaderDensity(dist, d, k)), `density at ${dist}`)

  // The control points are hit exactly (within float error).
  for (let i = 0; i < 4; i++) assert.ok(near(grass.densityAt(d[i]), k[i]), `control point ${i}`)
  grass.dispose()
})

test('lod density: documented default LODs also follow the formula (the preset values are not pinned)', () => {
  const grass = field()
  const lods = grass.settings.lods
  assert.equal(lods.length, 4)
  const d = lods.map((l) => l.distance) as Vec4
  const k = lods.map((l) => l.density) as Vec4
  for (let i = 0; i < 3; i++) {
    for (const dist of [d[i], (d[i] + d[i + 1]) / 2, d[i + 1]]) {
      assert.ok(near(grass.densityAt(dist), shaderDensity(dist, d, k)), `default density at ${dist}`)
    }
  }
  grass.dispose()
})

test('lod density: material.ts still implements the pinned four-level curve', () => {
  // A text pin: the CPU values alone cannot catch the shader drifting away from this formula.
  // shortcut: pins source text, not evaluated behaviour; upgrade if the shader becomes runnable headless.
  const squash = (s: string) => s.replace(/\s+/g, '')
  const src = squash(readFileSync(new URL('../src/material.ts', import.meta.url), 'utf8'))
  for (const line of [
    'const seg = (a: any, b: any) => dist.sub(a).div(max(b.sub(a), 1e-3)).clamp(0, 1)',
    'return mix(mix(mix(k.x, k.y, seg(d.x, d.y)), k.z, seg(d.y, d.z)), k.w, seg(d.z, d.w))'
  ])
    assert.ok(src.includes(squash(line)), `material.ts lost: ${line}`)
})

test('lod density: tuned default LODs taper smoothly across mid-far distances', () => {
  const grass = field()
  const lods = grass.settings.lods
  for (let i = 1; i < lods.length; i++) {
    assert.ok(lods[i].distance > lods[i - 1].distance, `LOD ${i} distance increases`)
    assert.ok(lods[i].density < lods[i - 1].density, `LOD ${i} density decreases`)
    assert.ok(lods[i].segments <= lods[i - 1].segments, `LOD ${i} segments taper`)
  }
  assert.ok(lods[0].distance >= 10 && lods[1].distance >= 25 && lods[2].distance >= 60 && lods[3].distance >= 120)
  assert.ok(grass.densityAt(grass.settings.maxDistance) <= 0.03, 'far field density stays sparse')
  grass.dispose()
})

test('lod density: densityNode exposes the shader curve to terrain materials (grass #01 mid-band soil)', () => {
  // The blade shader and grass.densityNode() share one TSL helper, so a ground material fading its soil
  // by the same thinning can never drift from the blades.
  const squash = (s: string) => s.replace(/\s+/g, '')
  const material = squash(readFileSync(new URL('../src/material.ts', import.meta.url), 'utf8'))
  assert.ok(material.includes(squash("export function lodDensityNode(u: GrassUniforms, dist: Node<'float'>)")))
  assert.ok(material.includes(squash('const density = lodDensityNode(u, dist)')), 'blades use the shared curve')
  const grass = field()
  assert.equal(typeof grass.densityNode, 'function')
  const node = grass.densityNode(float(12)) as unknown as { isNode?: boolean }
  assert.ok(node.isNode, 'returns a TSL node')
  grass.dispose()
})

test('lod density: ambient LODs keep the ground covered past the first few metres (grass #03)', () => {
  // Relative projected blade area per square metre: thinned density times the shader's capped width
  // compensation (`min(1 / sqrt(density), 2.8)` in src/material.ts). Below ~0.35 the soil shows through.
  const s = resolveSettings({ detail: 'ambient' })
  const d = s.lods.map((l) => l.distance) as Vec4
  const k = s.lods.map((l) => l.density) as Vec4
  const cover = (density: number) => density * Math.min(1 / Math.sqrt(Math.max(density, 0.05)), 2.8)
  // Ambient's ×0.4 blade budget now lives in `lods` (common 105) instead of a flat multiplier the shader never saw,
  // so width compensation sees the real density. Pin: coverage is never below what the old split gave
  // (0.4 × blades, compensated for the unscaled curve).
  const before = (density: number) => 0.4 * cover(density / 0.4)
  // Until the blades start fading out at 76% of maxDistance.
  for (let dist = 10; dist <= s.maxDistance * 0.76; dist += 5) {
    const density = shaderDensity(dist, d, k)
    assert.ok(cover(density) >= before(density) - 1e-12, `ambient cover at ${dist} m: ${cover(density)}`)
    if (dist <= 30) assert.ok(cover(density) >= 0.35, `ambient near cover at ${dist} m: ${cover(density)}`)
  }
  for (let i = 1; i < 4; i++) {
    assert.ok(d[i] > d[i - 1] && k[i] < k[i - 1], `ambient LOD ${i} still thins with distance`)
    assert.ok(s.lods[i].segments <= s.lods[i - 1].segments, `ambient LOD ${i} segments taper`)
  }
})

interface BuiltShader {
  scene: Scene
  camera: PerspectiveCamera
  vertexShader: string
  fragmentShader: string
  build(): void
}

function buildShader(mesh: Mesh, camera: PerspectiveCamera, forceWebGL: boolean): BuiltShader {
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
    : new WGSLNodeBuilder(mesh, renderer)) as unknown as BuiltShader
  builder.scene = new Scene()
  builder.camera = camera
  builder.build()
  return builder
}

test('grass material: blades and billboards compile clean WGSL and GLSL with upgraded shading nodes', () => {
  const u = createGrassUniforms()
  const blades = createGrassMaterial(u, 'blades')
  const billboards = createGrassMaterial(u, 'billboards')

  for (const [name, m] of [
    ['blades', blades],
    ['billboards', billboards]
  ] as const) {
    for (const key of [
      'positionNode',
      'normalNode',
      'colorNode',
      'roughnessNode',
      'aoNode',
      'emissiveNode',
      'specularIntensityNode',
      'specularColorNode'
    ] as const) {
      assert.ok(m[key], `${name} configures ${key}`)
    }
  }
  assert.equal(blades.alphaToCoverage, true)
  assert.ok(blades.alphaTest > 0)
  assert.equal(billboards.alphaToCoverage, true)
  assert.ok(billboards.alphaTest > 0)
  blades.dispose()
  billboards.dispose()

  const src = readFileSync(new URL('../src/material.ts', import.meta.url), 'utf8')
  const codeOnly = src.replace(/\/\/.*$/gm, '')
  assert.ok(!/\bsign\s*\(/.test(codeOnly), 'bladeNormal must not use hard sign() crease')
  assert.ok(src.includes("from 'threejs-sky'"), 'material reuses shared primitives from threejs-sky')
  assert.ok(
    src.includes('backlitSSSNode') && src.includes('specularAARoughnessNode') && src.includes('contactAONode'),
    'material wires backlitSSSNode, specularAARoughnessNode, and contactAONode'
  )
  assert.ok(src.includes('vec3(1.4, 1.35, 0.45)'), 'warm chlorophyll translucency tint present')
  assert.ok(src.includes('pow(') && src.includes('2.5'), 'softer pow(..., 2.5) translucency falloff present')
  assert.ok(src.includes('mix(float(0.48), float(1), farness)'), 'far root AO ramps smoothly to 1.0')
  assert.ok(src.includes('2.8') && src.includes('2.4'), 'widthCompensation is capped <= 3.0')

  for (const type of ['blades', 'billboards'] as const) {
    const camera = new PerspectiveCamera()
    const grass = new Grass({ camera, type, maxDistance: 25 })
    grass.update(Infinity)
    const mesh = grass.object.children.find((o) => o.visible) as Mesh | undefined
    assert.ok(mesh, `${type} builds visible tile mesh`)
    for (const forceWebGL of [false, true]) {
      const built = buildShader(mesh, camera, forceWebGL)
      const label = `${type} ${forceWebGL ? 'GLSL' : 'WGSL'}`
      assert.ok(built.vertexShader.length > 0 && built.fragmentShader.length > 0, `${label} compiled`)
      assert.ok(!/\bsign\b/.test(built.fragmentShader), `${label} has no sign() crease`)
      assert.ok(/2\.5/.test(built.fragmentShader), `${label} uses pow(..., 2.5)`)
      assert.ok(/fwidth|dFdx/.test(built.fragmentShader), `${label} uses screen-space derivative antialiasing`)
      if (type === 'billboards') {
        const loopStart = built.fragmentShader.indexOf('for (')
        assert.ok(loopStart >= 0, `${label} compiles multi-strand Loop`)
        const loopEnd = built.fragmentShader.indexOf('}', loopStart)
        const loopBody = built.fragmentShader.slice(loopStart, loopEnd)
        assert.ok(!/fwidth|dFdx/.test(loopBody), `${label} keeps derivative calls outside Loop`)
      }
    }
    grass.dispose()
  }
})

const hexToRgb = (hex: string): [number, number, number] => {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `valid hex color: ${hex}`)
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16)
  ]
}

test('presets: real-species palettes avoid cyan/teal hues and grazing washout, and sync roughness', () => {
  const realSpecies: PresetName[] = [
    'kentuckyBluegrass',
    'perennialRyegrass',
    'tallFescue',
    'bermudaGrass',
    'zoysiaGrass',
    'stAugustineGrass',
    'buffaloGrass',
    'fineFescue'
  ]

  for (const name of realSpecies) {
    const p = presets[name]
    for (const hex of [p.baseColor, p.tipColor]) {
      const [r, g, b] = hexToRgb(hex)
      assert.ok(g > r && r >= b, `${name} (${hex}) keeps warm chlorophyll green with zero cyan/teal shift`)
    }
    assert.ok(
      p.roughness !== undefined && p.roughness >= 0.35 && p.roughness <= 0.65,
      `${name} roughness (${p.roughness}) calibrated in [0.35, 0.65]`
    )
  }

  assert.ok(presets.stAugustineGrass.bladeWidth <= 0.075, 'stAugustineGrass width calibrated against ribbon glare')
  assert.ok((presets.stAugustineGrass.roughness ?? 0) >= 0.55, 'stAugustineGrass roughness suppresses grazing blowout')

  const grass = field()
  grass.update(Infinity)
  const initialMaterial = (grass.object.children[0] as Mesh | undefined)?.material
  for (const name of Object.keys(presets) as PresetName[]) {
    const resolved = resolveSettings({ preset: name })
    assert.ok(resolved.roughness !== undefined && resolved.roughness >= 0.35 && resolved.roughness <= 0.65)
    grass.reset({ preset: name })
    assert.equal(grass.uniforms.roughness.value, resolved.roughness, `${name} updates roughness uniform`)
  }
  if (initialMaterial) {
    const currentMaterial = (grass.object.children[0] as Mesh | undefined)?.material
    assert.equal(currentMaterial, initialMaterial, 'switching presets keeps the material instance')
  }
  grass.dispose()
})
