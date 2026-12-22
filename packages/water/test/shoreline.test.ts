import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BufferAttribute,
  BufferGeometry,
  GLSLNodeBuilder,
  Mesh,
  PerspectiveCamera,
  Scene,
  WGSLNodeBuilder,
  WebGPURenderer
} from 'three/webgpu'
import {
  COVERAGE_AA_PIXELS,
  antiAlias,
  causticAttenuation,
  createWaterMaterial,
  createWaterUniforms,
  shallowDepthTaper,
  shoreBand,
  shoreCoverage
} from '../src/material.ts'
import { WaterPrepass } from '../src/prepass.ts'

/** Largest coverage step between samples `step / 2` apart (fwidth sums both screen axes). */
function maxStep(band: number, step: number): number {
  let worst = 0
  const dx = step / 2
  for (let d = 0; d <= band * 2; d += dx) {
    worst = Math.max(worst, Math.abs(shoreCoverage(d + dx, band) - shoreCoverage(d, band)))
  }
  return worst
}

test('antiAlias: at least the base width, and it grows with the pixel change', () => {
  assert.equal(antiAlias(0.15, 0), 0.15, 'a smooth mask keeps its base width')
  assert.equal(antiAlias(0.15, 1e-4), 0.15, 'near-camera detail stays crisp')
  assert.equal(antiAlias(0.15, 0.2), 0.4, 'two pixels of change per unit step')
  assert.ok(Math.abs(antiAlias(0.15, 0.2, 3) - 0.6) < 1e-9, 'the pixel count is configurable')
  assert.equal(antiAlias(0.15, -1), 0.15, 'a negative change cannot shrink the width')
  assert.ok(antiAlias(0.05, 1) > antiAlias(0.05, 0.1), 'monotone in the screen change')
})

test('shoreCoverage: 0 at the waterline, 1 at the band, monotone in between', () => {
  for (const band of [0.09, 1, 40]) {
    assert.equal(shoreCoverage(0, band), 0)
    assert.equal(shoreCoverage(band, band), 1)
    assert.equal(shoreCoverage(-1, band), 0, 'negative depth stays dry')
    assert.equal(shoreCoverage(2 * band, band), 1)
    let last = 0
    for (let d = 0; d <= band; d += band / 200) {
      const c = shoreCoverage(d, band)
      assert.ok(c >= last && c <= 1, `coverage is monotone at depth ${d}`)
      last = c
    }
    // Half depth is exactly the smoothstep midpoint.
    assert.ok(Math.abs(shoreCoverage(band / 2, band) - 0.5) < 1e-9)
  }
})

test('shoreline: the fade stays anti-aliased at 0.5 m and at 5 km', () => {
  const base = 0.6 * 0.15 // foamWidth 0.6 m → 9 cm of depth
  // fwidth is the depth change across a pixel: a fraction of a millimetre near the camera, metres at 5 km.
  for (const step of [1e-4, 0.02, 5, 200]) {
    const band = antiAlias(base, step)
    assert.ok(band >= base, `a ${step} m/pixel step never thins the base band`)
    assert.ok(maxStep(band, step) <= 0.5, `coverage changes by at most half its range per pixel at ${step} m/pixel`)
  }
  // The near camera is band-limited by the base; the far one by its pixel footprint.
  assert.equal(antiAlias(base, 1e-4), base)
  assert.equal(antiAlias(base, 5), 10)
  assert.ok(antiAlias(base, 5) > base * 50, 'at 5 km the fade widens to cover the pixel')
})

test('shoreline: a jittering depth buffer cannot flicker a pixel on and off', () => {
  // Depth quantises by ±q at the crossing; the fade must stay partial, never snap between 0 and 1.
  const base = 0.09
  const step = 0.5
  const band = antiAlias(base, step)
  assert.ok(shoreCoverage(0.25, band) > 0, 'a pixel just wet is not fully land')
  assert.ok(shoreCoverage(0.25, band) < 0.6, 'and not fully water either')
})

/** Largest change in `shoreCoverage` between two samples exactly one pixel apart. */
function worstPixelStep(band: number, step: number): number {
  let worst = 0
  for (let d = 0; d <= 4 * band; d += step / 64) {
    worst = Math.max(worst, Math.abs(shoreCoverage(d + step, band) - shoreCoverage(d, band)))
  }
  return worst
}

test('shoreCoverage: adjacent pixels never jump more than half the alpha range', () => {
  const base = 0.6 * 0.15
  for (const step of [1e-4, 0.005, 0.02, 0.5, 5, 200]) {
    const band = antiAlias(base, step, COVERAGE_AA_PIXELS)
    const worst = worstPixelStep(band, step)
    assert.ok(worst <= 0.5, `${worst.toFixed(3)} of the range per pixel at ${step} m/pixel`)
  }
})

test('antiAlias: two pixels is too narrow for a smoothstep, four is not', () => {
  // A smoothstep's peak slope is 1.5 / width: a 2-pixel band steps by 0.75 of the range per pixel,
  // which is the hard edge the waterline still showed.
  const base = 0.6 * 0.15
  const step = 1
  assert.ok(worstPixelStep(antiAlias(base, step, 2), step) > 0.5, 'a 2-pixel band steps too far')
  assert.ok(worstPixelStep(antiAlias(base, step, COVERAGE_AA_PIXELS), step) <= 0.5, 'four is enough')
})

test('shoreCoverage: the fade spans at least 4 pixels at every range', () => {
  const base = 0.6 * 0.15
  for (const step of [0.02, 0.5, 5, 200]) {
    const band = antiAlias(base, step, COVERAGE_AA_PIXELS)
    assert.ok(band / step >= COVERAGE_AA_PIXELS - 1e-9, `the ${step} m/pixel fade spans ${(band / step).toFixed(2)} px`)
  }
})

test('shoreCoverage: clamping shore depth keeps open water opaque beside horizon discontinuities', () => {
  const base = 0.6 * 0.15
  const maxShore = Math.max(0.6 * 2, 1.5)
  // Simulate a 2x2 quad in 80 m water beside a 2000 m horizon depth jump: clamped derivative stays 0.
  const openDepth = 80
  const horizonDepth = 2000
  const unclampedStep = Math.abs(horizonDepth - openDepth)
  const clampedStep = Math.abs(Math.min(horizonDepth, maxShore) - Math.min(openDepth, maxShore))
  assert.ok(shoreCoverage(openDepth, antiAlias(base, unclampedStep, COVERAGE_AA_PIXELS)) < 0.05)
  assert.equal(shoreCoverage(openDepth, antiAlias(base, clampedStep, COVERAGE_AA_PIXELS)), 1)
  // Shallow beaches (< 1.5 m) keep full 4-pixel smoothing untouched.
  const beachStep = Math.abs(Math.min(0.8, maxShore) - Math.min(0.3, maxShore))
  const beachBand = antiAlias(base, beachStep, COVERAGE_AA_PIXELS)
  assert.ok(shoreCoverage(0.3, beachBand) > 0 && shoreCoverage(0.3, beachBand) < 0.6)
})

test('shallowDepthTaper: refraction and wave jitter taper smoothly to 0 as vertical depth -> 0', () => {
  assert.equal(shallowDepthTaper(0), 0)
  assert.equal(shallowDepthTaper(0.05), 0)
  assert.equal(shallowDepthTaper(1.2), 1)
  assert.equal(shallowDepthTaper(5), 1)
  let prev = 0
  for (let d = 0.05; d <= 1.2; d += 0.02) {
    const t = shallowDepthTaper(d)
    assert.ok(t >= prev - 1e-12 && t <= 1, `monotone shallow taper at ${d} m`)
    prev = t
  }
})

test('causticAttenuation: present on shallow sunlit beds, decays with depth and vanishes in darkness or dry ground', () => {
  assert.equal(causticAttenuation(0, 0.8), 0)
  assert.equal(causticAttenuation(0.02, 0.8), 0)
  assert.equal(causticAttenuation(0.5, 0), 0)
  assert.equal(causticAttenuation(0.5, -0.2), 0)
  assert.ok(causticAttenuation(0.5, 0.8) > 0.5, 'bright caustics in sunlit half-metre water')
  assert.ok(causticAttenuation(10, 0.8) < 0.02, 'exponentially absorbed in deep water')
})

test('createWaterMaterial compiles WGSL and GLSL cleanly with bounded physical caustics and night foam floor', () => {
  const cam = new PerspectiveCamera(52, 16 / 9, 0.1, 1e6)
  const prepass = new WaterPrepass({ camera: cam })
  const waveGeo = new BufferGeometry()
  waveGeo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), 3))
  const flowGeo = new BufferGeometry()
  flowGeo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), 3))
  flowGeo.setAttribute('aFlow', new BufferAttribute(new Float32Array([1, 0, 1, 0, 1, 0]), 2))
  flowGeo.setAttribute('aLocal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2))

  const waveMat = createWaterMaterial(createWaterUniforms(), 'waves', null, prepass)
  const flowMat = createWaterMaterial(createWaterUniforms(), 'flow', null, prepass)

  assert.equal(waveMat.transparent, true)
  assert.equal(
    waveMat.depthWrite,
    true,
    'waves material writes depth so sky/atmosphere domes cannot bleed through ocean'
  )
  assert.equal(flowMat.transparent, true)
  assert.equal(flowMat.depthWrite, false, 'flow river material disables depthWrite to blend over ocean mouths')

  for (const [mesh, label] of [
    [new Mesh(waveGeo, waveMat), 'waves'],
    [new Mesh(flowGeo, flowMat), 'flow']
  ] as const) {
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
      ;(renderer.backend as unknown as { renderer: unknown }).renderer = renderer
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
      builder.camera = cam
      builder.build()
      assert.ok(builder.vertexShader.length > 0 && builder.fragmentShader.length > 0, `${label} compiled`)
    }
  }

  const src = readFileSync(new URL('../src/material.ts', import.meta.url), 'utf8')
  assert.ok(!src.includes('footprint.mul(8.5)'), 'no giant 8.5x aerial Voronoi blowup')
  assert.ok(src.includes('smoothstep(0.7, 0.14, footprint)'), 'caustics fade at shallow physical range')
  assert.ok(src.includes('smoothstep(2.5, 0.45, footprint)'), 'laceVis tightened to close-mid range')
  assert.ok(src.includes('undisturbedDepth.lessThanEqual(0.002)'), 'waves discard dry terrain above seaLevel')
  assert.ok(src.includes('rawDepth.lessThanEqual(0.002)'), 'flow rivers discard dry bank overlap')
  assert.ok(src.includes('smoothstep(0.002, band, depth)'), 'shoreline alpha feathers smoothly to 0 at discard edge')
  assert.ok(src.includes('float(0.06)'), 'minimum 6 cm shoreline feather band prevents hard contour rings')
  assert.ok(
    src.includes('smoothstep(max(band.mul(0.85), float(0.06)), max(band.mul(1.9), float(0.36)), depth)'),
    'wetBed darkening starts past shoreline feather band'
  )
  assert.ok(!src.includes('smoothstep(0, 0.06, depth)'), 'no 0..6 cm immediate black wetBed contour')
  assert.ok(
    src.includes('min(path, depth.div(max(dot(V, U), 0.02)))'),
    'absorption path tapers with shallow undisturbed depth'
  )
  assert.ok(
    src.indexOf('If(dryDiscard') > src.lastIndexOf('fwidth(') &&
      src.indexOf('If(dryDiscard') > src.lastIndexOf('dFdx('),
    'Discard runs after derivative ops so 2x2 shoreline quads keep valid fwidth'
  )

  waveGeo.dispose()
  flowGeo.dispose()
  waveMat.dispose()
  flowMat.dispose()
  prepass.dispose()
})

test('shoreBand: a quad straddling a steep bank cannot turn deep water translucent (#22 dashed outline)', () => {
  // One pixel column measured on the water demo at 2.6 m altitude (rows from the waterline outward):
  // depth per pixel and `fwidth` of the clamped depth of the 2×2 quad each pixel belongs to. The bank
  // steepens 5 px from the shore, so that quad's fwidth is 4× its neighbours'.
  const rows: [depth: number, quadStep: number][] = [
    [0.118, 0.105],
    [0.218, 0.105],
    [0.321, 0.098],
    [0.418, 0.107],
    [0.554, 0.397],
    [0.938, 0.407],
    [1.848, 0],
    [1.917, 0]
  ]
  const footprint = 0.1
  let last = 0
  for (const [depth, step] of rows) {
    const c = shoreCoverage(depth, shoreBand(0.6, step, footprint))
    assert.ok(c >= last - 1e-9, `coverage falls from ${last.toFixed(2)} to ${c.toFixed(2)} at ${depth} m`)
    last = c
  }
  assert.ok(shoreCoverage(0.554, shoreBand(0.6, 0.397, footprint)) > 0.95, 'half a metre of water is opaque')
})

test('shoreBand: at least the base, widened by the pixel change, capped by half the foam width or the footprint', () => {
  assert.ok(Math.abs(shoreBand(0.6, 0, 0.1) - 0.09) < 1e-9, 'flat water keeps 0.15 × foamWidth')
  assert.equal(shoreBand(0.1, 0, 0.1), 0.06, 'never thinner than 6 cm')
  assert.ok(Math.abs(shoreBand(0.6, 0.05, 0.1) - 0.05 * COVERAGE_AA_PIXELS) < 1e-9, 'widens over the AA pixels')
  assert.equal(shoreBand(0.6, 1, 0.1), 0.3, 'capped at half the foamWidth near the camera')
  assert.equal(shoreBand(0.6, 2, 20), 5, 'aerial range: the cap grows with the footprint, so the edge stays smooth')
})
