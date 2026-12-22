import assert from 'node:assert/strict'
import test from 'node:test'
import { Color, MeshStandardNodeMaterial, Vector3 } from 'three/webgpu'
import { float, normalize, positionWorld, uniform, vec2, vec3 } from 'three/tsl'
import { World } from 'threejs-biomes'
import {
  DEFAULT_STATE_LOOK,
  StateField,
  StateLook,
  applyMaterialStates,
  applyMaterialStatesTo,
  createMaterialStateUniforms,
  setMaterialStateUniforms
} from '../src/index.ts'
import { Weather, type ClimatePoint, type SurfaceSample } from '../src/weather.ts'

interface TslNodeLike {
  isNode?: boolean
  method?: string
  value?: unknown
  isConstNode?: boolean
}

function collectTslNodes(root: unknown): TslNodeLike[] {
  const seen = new Set<unknown>()
  const out: TslNodeLike[] = []
  const visit = (item: unknown) => {
    if (!item || typeof item !== 'object' || seen.has(item)) return
    seen.add(item)
    const node = item as TslNodeLike
    if (node.isNode) out.push(node)
    for (const v of Object.values(item)) {
      if (Array.isArray(v)) {
        for (const el of v) visit(el)
      } else if (v && typeof v === 'object') {
        visit(v)
      }
    }
  }
  visit(root)
  return out
}

const smoothstepJs = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

test('DEFAULT_STATE_LOOK rebalances wet darkening and wet roughness and syncs uniforms', () => {
  assert.ok(
    DEFAULT_STATE_LOOK.wetDarkening <= 0.32,
    `expected wetDarkening <= 0.32, got ${DEFAULT_STATE_LOOK.wetDarkening}`
  )
  assert.ok(
    Math.abs(DEFAULT_STATE_LOOK.wetRoughness - 0.26) <= 0.03,
    `expected wetRoughness ~0.26, got ${DEFAULT_STATE_LOOK.wetRoughness}`
  )

  // Combined wet albedo stays >= 0.55x across plain wet ground, vertical bark streaks, capillary rim, and pool core.
  const baseWet = 1 - DEFAULT_STATE_LOOK.wetDarkening
  const withDefaultStreaks = baseWet * (1 - DEFAULT_STATE_LOOK.streaks * 0.22)
  const withMaxStreaks = baseWet * (1 - 0.22)
  const withCapillaryRim = baseWet * 0.84
  const withPoolCore = baseWet * 0.84 * 0.95
  assert.ok(baseWet >= 0.55, `base wet albedo ${baseWet} < 0.55`)
  assert.ok(withDefaultStreaks >= 0.55, `streak wet albedo ${withDefaultStreaks} < 0.55`)
  assert.ok(withMaxStreaks >= 0.55, `max-streak wet albedo ${withMaxStreaks} < 0.55`)
  assert.ok(withCapillaryRim >= 0.55, `capillary rim albedo ${withCapillaryRim} < 0.55`)
  assert.ok(withPoolCore >= 0.55, `pool core albedo ${withPoolCore} < 0.55`)

  // Non-puddle wet roughness on rough soil (0.95) and bark (0.85) sits realistically around ~0.26–0.30.
  for (const baseRough of [0.85, 0.95]) {
    const wetRough = baseRough + (Math.min(baseRough, DEFAULT_STATE_LOOK.wetRoughness) - baseRough) * 0.95
    assert.ok(wetRough >= 0.24 && wetRough <= 0.31, `expected wet roughness ~0.26..0.30, got ${wetRough}`)
  }

  const look = new StateLook({ wetDarkening: 0.2, snowColor: '#e8f0ff' })
  assert.equal(look.uniforms.wetDarkening.value, 0.2)
  assert.equal(look.uniforms.wetRoughness.value, DEFAULT_STATE_LOOK.wetRoughness)
  const expectedSnow = new Color('#e8f0ff')
  assert.ok(Math.abs(look.uniforms.snowColor.value.r - expectedSnow.r) < 1e-5)

  look.set({ wetRoughness: 0.31, puddles: 0.8 })
  assert.equal(look.uniforms.wetRoughness.value, 0.31)
  assert.equal(look.uniforms.puddles.value, 0.8)

  look.reset()
  assert.equal(look.uniforms.wetDarkening.value, DEFAULT_STATE_LOOK.wetDarkening)
  assert.equal(look.uniforms.wetRoughness.value, DEFAULT_STATE_LOOK.wetRoughness)
})

test('applyMaterialStates builds soft 2-stage puddles, transient Worley ripples, and wind-drifted SSS snow', () => {
  const states = createMaterialStateUniforms({ wetness: 1, snow: 0.9, burn: 0.2, damage: 0.1, heat: 0.3 })
  setMaterialStateUniforms(states, { wetness: 0.85 })
  assert.equal(states.wetness.value, 0.85)

  const sun = uniform(new Vector3(0.4, 0.7, 0.5).normalize())
  const wind = uniform(new Vector3(1, 0, 0.3))
  const animTime = uniform(12.5)

  // Planar ground with puddles, drips, snow drifts, and custom sun/wind.
  const out = applyMaterialStates({ color: vec3(0.32, 0.24, 0.18), roughness: 0.9 }, states, {
    time: animTime,
    sunDirection: sun,
    windDirection: wind,
    puddles: true,
    streaks: true
  })
  assert.ok(out.color && out.roughness && out.normal && out.emissive && out.opacity && out.metalness)

  // Puddle mask uses smoothstep ramps (halo + pool) rather than a single hard aaStep cutout,
  // and snow applies directional dot(N, L) cool-blue shadow SSS tint.
  const colorNodes = collectTslNodes(out.color)
  const colorMethods = new Set(colorNodes.map((n) => n.method).filter(Boolean))
  assert.ok(colorMethods.has('smoothstep'), 'expected smoothstep ramps in puddle/snow color graph')
  const consts = colorNodes.filter((n) => n.isConstNode).map((n) => n.value)
  assert.ok(consts.includes(-0.15) && consts.includes(0.03), 'expected feathered capillary halo ramp bounds')
  assert.ok(consts.includes(0.08), 'expected smooth pool core ramp bound')
  assert.ok(consts.includes(0.84) && consts.includes(0.95), 'expected capillary rim + pool albedo factors')
  assert.ok(
    consts.some(
      (v) =>
        v instanceof Vector3 && Math.abs(v.x - 0.72) < 1e-4 && Math.abs(v.y - 0.84) < 1e-4 && Math.abs(v.z - 1) < 1e-4
    ),
    'expected cool-blue snow subsurface shadow tint'
  )

  // Normal graph includes transient ripple function calls and wind-drift relief.
  const normalNodes = collectTslNodes(out.normal)
  const normalMethods = new Set(normalNodes.map((n) => n.method).filter(Boolean))
  assert.ok(normalMethods.has('smoothstep') && normalMethods.has('dFdx') && normalMethods.has('dFdy'))

  // Spherical planet context (with upDirection) constructs triplanar-safe nodes cleanly.
  const sphereOut = applyMaterialStates(
    { color: vec3(0.32, 0.24, 0.18), roughness: 0.9 },
    { wetness: float(1), snow: float(1) },
    { upDirection: normalize(positionWorld), time: animTime }
  )
  assert.ok(sphereOut.color && sphereOut.roughness && sphereOut.normal)

  // Transient ripple phase/decay envelope smoothly starts and ends at 0 across the fract wrap.
  const envelope = (phase: number) =>
    smoothstepJs(0, 0.06, phase) * Math.exp(-phase * 3.2) * (1 - smoothstepJs(0.72, 1, phase))
  assert.equal(envelope(0), 0)
  assert.ok(
    envelope(0.15) > 0.5 && envelope(0.5) < envelope(0.15),
    'ripple envelope peaks early and decays exponentially'
  )
  assert.equal(envelope(1), 0)
})

test('applyMaterialStatesTo wires material nodes, folds vertexColors, and sets alphaTest for foliage/cutout', () => {
  const mat = new MeshStandardNodeMaterial({ color: '#7d6b56', roughness: 0.88 })
  mat.vertexColors = true
  const field = new StateField({ size: 64, resolution: 16 })
  const returned = applyMaterialStatesTo(mat, field.node(), { foliage: true, cutout: true })
  assert.equal(returned, mat)
  assert.equal(mat.vertexColors, false)
  assert.equal(mat.alphaTest, 0.5)
  assert.ok(
    mat.colorNode && mat.roughnessNode && mat.normalNode && mat.emissiveNode && mat.opacityNode && mat.metalnessNode
  )
  field.dispose()
})

test('StateField.node() feathers boundary masks with smoothstep(0, 0.04, ...)', () => {
  const field = new StateField({ size: 128, resolution: 32 })
  const nodes = field.node(vec2(10, 20))
  for (const key of ['wetness', 'snow', 'burn', 'damage'] as const) {
    assert.ok(nodes[key], `missing channel ${key}`)
  }
  const tree = collectTslNodes(nodes.snow)
  const methods = new Set(tree.map((n) => n.method).filter(Boolean))
  assert.ok(methods.has('smoothstep'), 'expected smoothstep boundary feathering')
  assert.ok(methods.has('min'), 'expected symmetric min(uv, 1 - uv) edge distance')
  assert.ok(!methods.has('step'), 'should not use hard step() boundary cutoff')
  const consts = tree.filter((n) => n.isConstNode).map((n) => n.value)
  assert.ok(consts.includes(0.04), 'expected 0.04 UV feather width')
  field.dispose()
})

test('StateField.updateFromWeather checks its budget inside a row (weathering 03)', () => {
  // Each texel costs >= 0.2 ms, so a 32-texel row costs >= 6.4 ms: a 1 ms budget must stop mid-row.
  let calls = 0
  class SlowWeather extends Weather {
    override surfaceAt(
      _x: number,
      _z: number,
      _time: number,
      out: SurfaceSample = { wetness: 0, snow: 0, snowDepth: 0, water: 0 }
    ): SurfaceSample {
      calls++
      const until = performance.now() + 0.2
      while (performance.now() < until);
      out.wetness = 0.5
      out.snow = 0.25
      return out
    }
  }
  const w = new SlowWeather({ seed: 1 })
  const field = new StateField({ size: 256, resolution: 32 })
  const perCall: number[] = []
  let done = false
  while (!done) {
    const before = calls
    done = field.updateFromWeather(w, 0, 1)
    perCall.push(calls - before)
  }
  assert.equal(calls, 32 * 32, 'one full pass samples every texel once')
  assert.ok(Math.max(...perCall) <= 8, `a 1 ms call sampled ${Math.max(...perCall)} texels (a row is 32)`)
  assert.equal(field.sample(0, 0).snow, 0.25)
})

test('StateField.updateFromWeather feathers waterline snow and shoreline wetness across coasts and rivers', () => {
  // Mock Weather subclass with a vertical shoreline (x < 0 is water) and a narrow 1-texel river at x = 60.
  class CoastWeather extends Weather {
    override climateAt(
      x: number,
      _z: number,
      out: ClimatePoint = { temperature: 0, moisture: 0, elevation: 0, water: false }
    ): ClimatePoint {
      out.temperature = -10
      out.moisture = 0.9
      const isCoastWater = x < 0
      const isRiver = Math.abs(x - 60) < 4
      out.water = isCoastWater || isRiver
      out.elevation = out.water ? -2 : 4
      return out
    }
    override surfaceAt(
      _x: number,
      _z: number,
      _time: number,
      out: SurfaceSample = { wetness: 0, snow: 0, snowDepth: 0, water: 0 }
    ): SurfaceSample {
      out.wetness = 0
      out.snow = 1
      out.snowDepth = 20
      out.water = 0
      return out
    }
  }

  const w = new CoastWeather({ seed: 1 })
  // 256 m field at 8 m/texel (32x32).
  const field = new StateField({ center: [0, 0], size: 256, resolution: 32 })
  while (!field.updateFromWeather(w, 0, 100));

  // Verify smooth coastal transition across x = -4 (water) -> +4 (bank 1) -> +12 (bank 2) -> +28 (inland).
  const water = field.sample(-4, 0)
  const bank1 = field.sample(4, 0)
  const bank2 = field.sample(12, 0)
  const inland = field.sample(28, 0)

  assert.equal(water.snow, 0, 'underwater texel stays snow-free')
  assert.equal(water.wetness, 1, 'underwater texel has wetness = 1')

  assert.ok(bank1.snow > 0 && bank1.snow < 0.55, `coast bank1 snow=${bank1.snow} should be partially attenuated`)
  assert.ok(bank2.snow > bank1.snow && bank2.snow < 0.95, `coast bank2 snow=${bank2.snow} should ramp up smoothly`)
  assert.equal(inland.snow, 1, 'inland texels >= 3 texels away keep full snow')

  assert.ok(bank1.wetness > 0.5 && bank1.wetness < 1, `coast bank1 wetness=${bank1.wetness} should form damp shore`)
  assert.ok(
    bank2.wetness > 0 && bank2.wetness < bank1.wetness,
    `coast bank2 wetness=${bank2.wetness} should taper inland`
  )
  assert.equal(inland.wetness, 0, 'inland dry snow stays dry outside shore margin')

  // Narrow 1-texel river at x = 60 (texel i = 23 center at 60) feathers both banks smoothly.
  const riverCenter = field.sample(60, 0)
  const riverBank = field.sample(68, 0)
  assert.equal(riverCenter.snow, 0)
  assert.ok(riverBank.snow > 0.1 && riverBank.snow < 0.65, `river bank snow=${riverBank.snow} should soften`)
  assert.ok(riverBank.wetness > 0.4 && riverBank.wetness < 1, `river bank wetness=${riverBank.wetness} should soften`)

  // Multi-frame budgeted update (budget = 0 => 1 row per call) matches single-pass update identically.
  const budgeted = new StateField({ center: [0, 0], size: 256, resolution: 32 })
  let passes = 0
  while (!budgeted.updateFromWeather(w, 0, 0)) passes++
  assert.ok(passes > 1, 'budget = 0 should spread update across multiple calls')
  for (let idx = 0; idx < field.data.length; idx++) {
    assert.ok(Math.abs(field.data[idx] - budgeted.data[idx]) < 1e-6, `budget mismatch at index ${idx}`)
  }

  // Real biomes World coastal/river sample runs without NaNs or out-of-range values.
  const world = new World({ seed: 7 })
  const realWeather = new Weather({ seed: 7, fronts: { coverage: 1 }, temperatureOffset: -20 }, world)
  const worldField = new StateField({ size: 256, resolution: 32 })
  while (!worldField.updateFromWeather(realWeather, 10_000, 50));
  for (const v of worldField.data) {
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `invalid StateField value ${v}`)
  }

  field.dispose()
  budgeted.dispose()
  worldField.dispose()
})

test('StateField.follow keeps the field around the camera, not an orbit target (common 105)', () => {
  const field = new StateField({ center: [0, 0], size: 1024, resolution: 128 })
  const camera = new Vector3(0, 30, 0)
  const orbitTarget = new Vector3(0, 0, 0)
  field.follow(camera.set(100, 30, 0))
  assert.deepEqual(field.options.center, [0, 0], 'small camera moves keep the field (slack = size / 4)')
  field.follow(camera.set(2000, 30, -1200))
  assert.deepEqual(field.options.center, [2000, -1200], 'camera moved far: field recentres on it')
  orbitTarget.set(-5000, 0, 5000)
  field.follow(camera)
  assert.deepEqual(field.options.center, [2000, -1200], 'target moved, camera fixed: field stays')
  field.dispose()
})
