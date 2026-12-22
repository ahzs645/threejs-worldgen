import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEG } from '../src/util.ts'
import {
  DEFAULT_ATMOSPHERE,
  densityAt,
  luminance,
  multipleScattering,
  multipleScatteringFactor,
  skyRadiance,
  sunDisc,
  transmittance,
  type AtmosphereOptions
} from '../src/scattering.ts'
import { LUNAR_RADIANCE_SCALE, lunarCraterProfile, lunarLommelSeeliger } from '../src/moon.ts'
import { createSkyDome, createSkyUniforms } from '../src/atmosphere.ts'

const R = 6.371e6
const SUN_RADIUS = 0.00465 // the sun's angular radius, radians (≈ 0.27°)
const DEGREE = Math.PI / 180

const sunAt = (elevation: number): [number, number, number] => [
  0,
  Math.sin(elevation * DEGREE),
  Math.cos(elevation * DEGREE)
]

/** Ray-marched sky seen from `altitude` metres, `down` radians below the local horizontal. */
function sky(altitude: number, elevation: number, a: AtmosphereOptions = DEFAULT_ATMOSPHERE) {
  const d: [number, number, number] = [0, Math.sin(elevation * DEGREE), Math.cos(elevation * DEGREE)]
  return skyRadiance(a, R, [0, R + altitude, 0], d, sunAt(40))
}

test('density profile: exponential air and haze, a tent-shaped ozone layer', () => {
  const a = DEFAULT_ATMOSPHERE
  const at = (h: number) => densityAt(a, h)
  assert.equal(at(0)[0], 1) // sea level, density 1
  assert.ok(Math.abs(at(a.rayleighScaleHeight)[0] - Math.exp(-1)) < 1e-12)
  assert.ok(at(3 * a.rayleighScaleHeight)[0] < at(2 * a.rayleighScaleHeight)[0])
  // Haze is thinner than air: it falls away faster with height.
  assert.ok(at(5000)[1] < at(5000)[0])
  assert.ok(at(5000)[1] / at(0)[1] < at(5000)[0] / at(0)[0])
  // Ozone peaks at its centre altitude and is gone at centre ± width.
  assert.ok(Math.abs(at(a.ozoneCenter)[2] - 1) < 1e-12)
  assert.equal(at(a.ozoneCenter + a.ozoneWidth)[2], 0)
  assert.equal(at(0)[2], 0)
  // The density multiplier scales every species; 0 is airless.
  const thin = densityAt({ ...a, density: 0.5 }, 0)
  assert.deepEqual([at(0)[0] * 0.5, at(0)[1] * 0.5], [thin[0], thin[1]])
  assert.deepEqual(densityAt({ ...a, density: 0 }, 0), [0, 0, 0])
})

test('sun disc: full coverage inside the limb, none outside, limb darkening at the edge', () => {
  const centre = sunDisc(0, SUN_RADIUS)
  assert.equal(centre.coverage, 1)
  assert.equal(centre.limb, 1)
  // Real angular size: about 0.53° across, so the disc is present but small.
  assert.ok(Math.abs(2 * SUN_RADIUS - 0.533 * DEG) < 0.02 * DEG)
  assert.equal(sunDisc(SUN_RADIUS * 0.99, SUN_RADIUS).coverage, 1)
  assert.equal(sunDisc(SUN_RADIUS * 1.01, SUN_RADIUS).coverage, 0)
  assert.ok(sunDisc(SUN_RADIUS * 0.99, SUN_RADIUS).limb < 0.6, 'limb darkening towards the edge')
  // Anti-aliasing: at the limb, a soft edge is half covered.
  assert.ok(Math.abs(sunDisc(SUN_RADIUS, SUN_RADIUS, SUN_RADIUS * 0.1).coverage - 0.5) < 1e-9)
  // Past the disc it only dims, never brightens.
  let previous = Infinity
  for (let x = 0; x <= 2 * SUN_RADIUS; x += SUN_RADIUS / 8) {
    const limb = sunDisc(x, SUN_RADIUS).limb
    assert.ok(limb <= previous + 1e-12, `limb rose at ${x}`)
    previous = limb
  }
})

test('atmosphere grades to space from 10 km to the Kármán line, with a lit limb', () => {
  const sea = sky(0, 90)
  const ten = sky(10e3, 90)
  const hundred = sky(100e3, 90)
  assert.ok(sea[2] > sea[0], 'zenith is blue at sea level')
  const seaL = luminance(sea)
  assert.ok(luminance(ten) < seaL * 0.5 && luminance(ten) > seaL * 0.1, `10 km zenith ${luminance(ten)}`)
  assert.ok(luminance(hundred) <= 1e-6, `100 km zenith ${luminance(hundred)} is space`)
  // From 100 km the horizon has dipped ~10°; a ray just above it crosses the dense limb and glows.
  const dip = Math.acos(R / (R + 100e3)) / DEGREE
  const limb = sky(100e3, -(dip - 0.5))
  assert.ok(luminance(limb) > seaL, `limb ${luminance(limb)}`)
  // No hard terminator: the limb fades smoothly away from the horizon, with no step between elevations.
  let previous = luminance(sky(100e3, -(dip - 0.1)))
  assert.ok(previous > luminance(limb))
  for (let e = dip - 0.35; e > dip - 5; e -= 0.25) {
    const l = luminance(sky(100e3, -e))
    assert.ok(l > 0 && l < previous, `fades away from the horizon at ${e.toFixed(2)}°`)
    assert.ok(previous / l < 3, `hard edge at ${e.toFixed(2)}° (${previous} → ${l})`)
    previous = l
  }
})

test('sun disc is visible from the ground but blocked through the planet', () => {
  const a = DEFAULT_ATMOSPHERE
  const o: [number, number, number] = [0, R + 2, 0]
  const toSun = transmittance(a, R, o, sunAt(40))
  const throughPlanet = transmittance(a, R, o, sunAt(-40))
  assert.ok(Math.min(...toSun) > 0.5, `sunlight reaches the ground: ${toSun}`)
  assert.deepEqual(throughPlanet, [0, 0, 0])
})

test('Hillaire multiple scattering adds blue zenith fill by day, warm glow at twilight, and zero at night', () => {
  const a = DEFAULT_ATMOSPHERE
  const fms = multipleScatteringFactor(a, 0)
  assert.ok(fms[2] > fms[1] && fms[1] > fms[0], `Rayleigh dominates f_ms: ${fms}`)
  assert.ok(fms.every((v) => v >= 0 && v <= 0.85))
  const noon = multipleScattering(a, 0, Math.sin(45 * DEGREE))
  assert.ok(noon[2] > noon[0], `noon multiple scattering is blue: ${noon}`)
  const twilight = multipleScattering(a, 0, Math.sin(-4 * DEGREE))
  assert.ok(twilight[0] > twilight[2] && twilight[0] > 1e-4, `twilight multiple scattering is warm: ${twilight}`)
  const deepNight = multipleScattering(a, 0, Math.sin(-15 * DEGREE))
  assert.deepEqual(deepNight, [0, 0, 0])
  // Twilight horizon sky retains warm multi-scattered radiance even after direct sun dips below horizon.
  const horizonTwilight = skyRadiance(a, R, [0, R + 2, 0], [0, Math.sin(5 * DEGREE), Math.cos(5 * DEGREE)], sunAt(-3))
  assert.ok(luminance(horizonTwilight) > 1e-3, `twilight horizon luminance ${luminance(horizonTwilight)}`)
})

test('lunar crater profile has flat floor and raised rim, and sunlit luminance stays below daylight white clip', () => {
  const depth = 0.024
  const rim = 0.012
  // Flat floor near the crater centre: zero slope inside r <= 0.35.
  assert.equal(lunarCraterProfile(0, depth, rim), -depth)
  assert.equal(lunarCraterProfile(0.3, depth, rim), -depth)
  // Raised rim peaking at r = 1, fading smoothly back to 0 on outer plains.
  assert.ok(Math.abs(lunarCraterProfile(1.0, depth, rim) - rim) < 1e-12)
  assert.equal(lunarCraterProfile(1.4, depth, rim), 0)
  // Lommel–Seeliger is 0 on the terminator and bounded at grazing limbs.
  assert.equal(lunarLommelSeeliger(0, 0.5), 0)
  assert.ok(lunarLommelSeeliger(0.95, 0.01) <= 1.35)
  // Even bright ray ejecta crests stay well below daylight white clip / bloom threshold (2.5).
  const peakMoon =
    (0.24 * lunarLommelSeeliger(0.95, 0.2) * DEFAULT_ATMOSPHERE.sunIntensity * LUNAR_RADIANCE_SCALE) / Math.PI
  assert.ok(peakMoon < 1.0, `peak lunar radiance ${peakMoon} should stay below 1.0`)
})

test('createSkyDome attaches OrbitalAtmosphere overlay only when discs are enabled', () => {
  const u = createSkyUniforms()
  const mainDome = createSkyDome(u, { discs: true, steps: 8, lightSteps: 2 })
  const overlay = mainDome.children.find((c) => c.name === 'OrbitalAtmosphere')
  assert.ok(overlay, 'main sky dome carries OrbitalAtmosphere overlay')
  assert.equal(overlay.renderOrder, 1)
  const envDome = createSkyDome(u, { discs: false, steps: 8, lightSteps: 2 })
  assert.equal(envDome.children.length, 0, 'envScene sky dome skips orbital screen-depth overlay')
  mainDome.geometry.dispose()
  mainDome.material.dispose()
  envDome.geometry.dispose()
  envDome.material.dispose()
})

test('far-dome depth comes from the dome direction under a logarithmic depth buffer (sky #03)', async () => {
  const { Clouds } = await import('../src/clouds.ts')
  const { Stars } = await import('../src/stars.ts')
  const { PerspectiveCamera, Scene, WGSLNodeBuilder, WebGPURenderer } = await import('three/webgpu')
  // The sky demo at 1 km: near 17.6 m, far 4.06e8 m. three rebuilds a `vertexNode` material's view position as
  // P⁻¹·clip, which at 0.98 × far cancels to float32 noise, so the log depth must not come from that rebuild.
  const camera = new PerspectiveCamera(55, 16 / 9, 17.6, 4.06e8)
  const fragment = (object: import('three/webgpu').Mesh, logarithmicDepthBuffer: boolean) => {
    const canvas = { width: 640, height: 360, style: {}, addEventListener() {}, removeEventListener() {} }
    const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement, logarithmicDepthBuffer })
    renderer.hasFeature = () => true
    const builder = new WGSLNodeBuilder(object, renderer) as unknown as {
      scene: InstanceType<typeof Scene>
      camera: InstanceType<typeof PerspectiveCamera>
      fragmentShader: string
      build(): void
    }
    builder.scene = new Scene()
    builder.camera = camera
    builder.build()
    return builder.fragmentShader
  }
  const clouds = new Clouds()
  const stars = new Stars()
  for (const [name, object] of [
    ['clouds', clouds.object],
    ['stars', stars.object]
  ] as const) {
    const log = fragment(object as never, true)
    assert.ok(log.includes('frag_depth'), `${name}: writes a logarithmic depth`)
    assert.ok(!log.includes('cameraProjectionMatrixInverse'), `${name}: depth is not rebuilt from clip space`)
    // Without a log depth buffer the hardware depth is exact: keep it (and early-z for the cloud march).
    assert.ok(!fragment(object as never, false).includes('frag_depth'), `${name}: no depth write without log depth`)
  }
})
