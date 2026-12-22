import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { Sky } from '../src/sky.ts'
import { DEFAULT_SHOOTING_STARS, meteorsAt } from '../src/shooting-stars.ts'
import { DEFAULT_LIGHTING, computeLighting, hazePathDensity } from '../src/day-night.ts'
import { StarSystem } from '../src/bodies.ts'
import { observe, type ObserverOptions } from '../src/observer.ts'
import { DEFAULT_ATMOSPHERE } from '../src/scattering.ts'
import { galacticMatrix, DEFAULT_MILKY_WAY } from '../src/milky-way.ts'
import { mulVec } from '../src/util.ts'
import { toSimTime } from '../src/time.ts'

test('meteor schedule is seeded, deterministic and matches the rate', () => {
  const o = { ...DEFAULT_SHOOTING_STARS, rate: 120 }
  let seen = 0
  const starts = new Set<number>()
  for (let t = 0; t < 3600; t += 0.1) for (const m of meteorsAt(o, t)) starts.add(m.start)
  seen = starts.size
  assert.ok(seen > 80 && seen < 160, `${seen} meteors in an hour at 120/h`)
  assert.deepEqual(meteorsAt(o, 1234.5), meteorsAt(o, 1234.5))
  const other = new Set<number>()
  for (let t = 0; t < 600; t += 0.1) for (const m of meteorsAt({ ...o, seed: 99 }, t)) other.add(m.start)
  assert.notDeepEqual(
    [...starts].filter((s) => s < 600),
    [...other]
  )
  for (let t = 0; t < 600; t += 0.5)
    for (const m of meteorsAt(o, t)) {
      const mid = [(m.from[0] + m.to[0]) / 2, (m.from[1] + m.to[1]) / 2, (m.from[2] + m.to[2]) / 2]
      assert.ok(mid[1] / Math.hypot(...mid) > Math.sin(((o.minElevation - 1) * Math.PI) / 180), 'above minElevation')
    }
})

test('shower meteors move away from the radiant', () => {
  const o = { ...DEFAULT_SHOOTING_STARS, rate: 0, shower: 600, radiant: [90, 45] as [number, number] }
  const r = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4), 0]
  let n = 0
  for (let t = 0; t < 600; t += 0.5)
    for (const m of meteorsAt(o, t)) {
      const a = Math.acos(m.from[0] * r[0] + m.from[1] * r[1] + m.from[2] * r[2]),
        b = Math.acos(m.to[0] * r[0] + m.to[1] * r[1] + m.to[2] * r[2])
      assert.ok(b > a, 'ends farther from the radiant than it starts')
      n++
    }
  assert.ok(n > 0)
})

test('lighting: bright warm-white noon, red low sun, dark night with stars out', () => {
  const s = new StarSystem()
  const at = (date: string) =>
    observe(s, toSimTime(date), { frame: 'local', latitude: 45, longitude: 0, planetCenter: [0, 0, 0] }, [0, 2, 0])
  const ctx = { starTemperature: 5772, moonSkyIntensity: 0.02 }
  const noon = computeLighting(at('2026-06-21T12:00:00Z'), DEFAULT_ATMOSPHERE, DEFAULT_LIGHTING, ctx)
  assert.ok(noon.sunIntensity > 2.5 && noon.night === 0)
  assert.ok(noon.sunColor[0] >= noon.sunColor[2])
  const dusk = computeLighting(at('2026-06-21T19:30:00Z'), DEFAULT_ATMOSPHERE, DEFAULT_LIGHTING, ctx)
  assert.ok(dusk.sunColor[2] < 0.5 * dusk.sunColor[0], `dusk colour ${dusk.sunColor}`)
  const midnight = computeLighting(at('2026-06-22T00:00:00Z'), DEFAULT_ATMOSPHERE, DEFAULT_LIGHTING, ctx)
  assert.equal(midnight.sunIntensity, 0)
  assert.ok(midnight.night > 0.99 && midnight.skyLuminance < 1e-3 && midnight.exposure > noon.exposure)
  // Never pitch black: starlight/airglow fill stays on at night, whatever the moon does.
  assert.ok(
    midnight.ambientIntensity >= DEFAULT_LIGHTING.nightAmbient * 0.99,
    `night fill ${midnight.ambientIntensity}`
  )
})

test('galactic frame: pole and centre map to galactic axes', () => {
  const m = galacticMatrix(DEFAULT_MILKY_WAY)
  const l = (DEFAULT_MILKY_WAY.pole[0] * Math.PI) / 180,
    b = (DEFAULT_MILKY_WAY.pole[1] * Math.PI) / 180
  const pole = mulVec(m, [Math.cos(b) * Math.cos(l), Math.sin(b), -Math.cos(b) * Math.sin(l)])
  assert.ok(Math.abs(pole[1] - 1) < 1e-9)
})

test('day/night phase follows the sun angle as the planet turns', () => {
  const s = new StarSystem({ moon: null, planets: 0 })
  const obs: ObserverOptions = { frame: 'local', latitude: 45, longitude: 0, planetCenter: [0, 0, 0] }
  const ctx = { starTemperature: s.star.temperature, moonSkyIntensity: 0.02 }
  const [dayEdge, nightEdge] = DEFAULT_LIGHTING.twilight // 2° … −12°
  const light = (t: number) => {
    const st = observe(s, t, obs, [0, 2, 0])
    return { st, l: computeLighting(st, DEFAULT_ATMOSPHERE, DEFAULT_LIGHTING, ctx) }
  }
  const day = s.solarDay(),
    from = toSimTime('2026-03-20T00:00:00Z')
  const samples = Array.from({ length: 97 }, (_, i) => light(from + (day * i) / 96))
  // Above the upper edge it is day, below the lower edge night, between them a partial phase.
  for (const { st, l } of samples) {
    if (st.sunElevation >= dayEdge) assert.equal(l.night, 0, `${st.sunElevation}° should be day`)
    else if (st.sunElevation <= nightEdge) assert.equal(l.night, 1, `${st.sunElevation}° should be night`)
    else assert.ok(l.night > 0 && l.night < 1, `${st.sunElevation}° should be twilight, night ${l.night}`)
  }
  // Sun angle alone decides the phase: night never rises as the sun climbs.
  const byAngle = [...samples].sort((a, b) => a.st.sunElevation - b.st.sunElevation)
  for (let i = 1; i < byAngle.length; i++) {
    assert.ok(byAngle[i].l.night <= byAngle[i - 1].l.night + 1e-12, `night rose at ${byAngle[i].st.sunElevation}°`)
  }
  // Rotation drives it: local noon is day and local midnight is night.
  const near = (hours: number) =>
    samples.reduce((a, b) => (Math.abs(b.st.solarTime - hours) < Math.abs(a.st.solarTime - hours) ? b : a))
  assert.equal(near(12).l.night, 0)
  assert.equal(near(0).l.night, 1)
  // Deterministic and parametric: the same instant gives the same phase, and a custom twilight band moves the ramp.
  const a = light(from + day * 0.37),
    b = light(from + day * 0.37)
  assert.deepEqual(a.l, b.l)
  const dusk = samples.find(({ st }) => st.sunElevation < -4 && st.sunElevation > nightEdge)!
  assert.ok(dusk.l.night > 0 && dusk.l.night < 1, `mid-twilight night ${dusk.l.night}`)
  const narrow = computeLighting(dusk.st, DEFAULT_ATMOSPHERE, { ...DEFAULT_LIGHTING, twilight: [0, -4] }, ctx)
  assert.equal(narrow.night, 1)
})

test('Sky constructs in Node, syncs low-step clouds into DayNight.envScene, and disposes cleanly', async () => {
  const sky = await Sky.create({ clouds: { coverage: 0.99 } })
  sky.update(0.016)
  const envScene = (sky.dayNight as unknown as { envScene: { children: { name: string; visible: boolean }[] } })
    .envScene
  const names = envScene.children.map((c) => c.name)
  assert.ok(names.includes('SkyDome'))
  assert.ok(names.includes('Clouds'))
  assert.equal(envScene.children.find((c) => c.name === 'Clouds')?.visible, true)
  assert.ok(sky.clouds.transmittanceAt(0, 0, 0) < 1)
  sky.set({ clouds: { enabled: false } })
  sky.update(0.016)
  assert.equal(envScene.children.find((c) => c.name === 'Clouds')?.visible, false)
  assert.equal(sky.clouds.transmittanceAt(0, 0, 0), 1)
  sky.dispose()
})

test('OrbitalAtmosphere draws only above the altitude where its shader stops discarding (common 83)', () => {
  const sky = new Sky()
  const overlay = sky.dome.children.find((c) => c.name === 'OrbitalAtmosphere')!
  const at = (y: number) => {
    ;(sky as unknown as { camera: { matrixWorld: { elements: number[] }; updateMatrixWorld(): void } }).camera = {
      matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1] },
      updateMatrixWorld() {}
    }
    sky.update(0)
    return overlay.visible
  }
  const h = sky.uniforms.atmosphereHeight.value
  // On the ground every fragment discards, so drawing it only costs a depth copy and a full-screen pass.
  assert.equal(at(2), false)
  assert.equal(at(0.2 * h), false)
  assert.equal(at(0.3 * h), true)
  assert.equal(at(4e7), true)
  assert.equal(at(2), false)
  sky.dispose()
})

test('Sky ground map: a sphere World in a local frame keeps its own body frame and planet centre', async () => {
  const { DataTexture } = await import('three/webgpu')
  const world = { options: { surface: 'sphere', radius: 120_000, origin: [90, 0] as [number, number] } }
  // The observer's latitude only places the sun; the World's tangent point (the north pole) is the render origin.
  const sky = new Sky({ world, observer: { latitude: 47, longitude: 8 } })
  sky.update(0)
  const u = sky.uniforms
  assert.equal(u.useGroundMap.value, 0)
  const map = new DataTexture(new Uint8Array(8 * 4 * 4), 8, 4)
  sky.setGroundMap(map)
  assert.equal(u.useGroundMap.value, 1)
  assert.equal(u.groundMap.value, map)
  assert.equal(u.groundMapWidth.value, 8)
  // Render +y (up at the origin) maps to body +Y (the World's north pole), not the observer's 47° N.
  const up = new Vector3(0, 1, 0).applyMatrix3(u.groundMatrix.value)
  assert.ok(up.distanceTo(new Vector3(0, 1, 0)) < 1e-9, `${up.toArray()}`)
  // A camera 50 km east of the origin sees the same planet the terrain is on, centred R below the origin.
  ;(sky as unknown as { camera: { matrixWorld: { elements: number[] }; updateMatrixWorld(): void } }).camera = {
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 50_000, 1000, 0, 1] },
    updateMatrixWorld() {}
  }
  sky.update(0)
  assert.deepEqual(u.cameraToPlanet.value.toArray(), [50_000, 121_000, 0])
  sky.setGroundMap(null)
  assert.equal(u.useGroundMap.value, 0)
  assert.notEqual(u.groundMap.value, map)
  sky.dispose()
})

test('scene haze follows the path through the atmosphere, not camera altitude alone (sky #02)', () => {
  const H = 450 // the demo globe's Mie scale height
  // Mean haze density along a straight path, relative to sea level: symmetric, 1 along the ground, smooth at Δh → 0.
  assert.ok(Math.abs(hazePathDensity(0, 0, H) - 1) < 1e-12)
  assert.ok(Math.abs(hazePathDensity(2338, 0, H) - hazePathDensity(0, 2338, H)) < 1e-12)
  assert.ok(Math.abs(hazePathDensity(100, 100 + 1e-4, H) - Math.exp(-100 / H)) < 1e-6)
  assert.ok(hazePathDensity(2, 0, H) > 0.99, 'ground views keep the host fogDensity')
  // FogExp2 fraction with the path density, as the shader does: 1 - exp(-(ρ·d·mean)²).
  const fogged = (rho: number, d: number, mean: number) => 1 - Math.exp(-((rho * d * mean) ** 2))
  const rho = 0.00022 // sky demo fogDensity (50 % at ≈ 3.8 km along the ground)
  // Sky demo dolly-out: at 10 km the camera is 2.3 km up, at 30 km 9.2 km up (the small globe curves away).
  const t10 = fogged(rho, 10_000, hazePathDensity(2338, 0, H))
  const t30 = fogged(rho, 30_000, hazePathDensity(9217, 0, H))
  assert.ok(t10 < 0.3, `target at 10 km is ${(t10 * 100).toFixed(0)} % fogged`)
  assert.ok(t30 < 0.3, `target at 30 km is ${(t30 * 100).toFixed(0)} % fogged`)
  // Altitude-only haze (the old model) buried the same target.
  assert.ok(fogged(rho, 10_000, 1) > 0.99)
  // The horizon still thickens: from the same 2.3 km, ground 60 km out along a grazing ray is mostly haze.
  assert.ok(fogged(rho, 60_000, hazePathDensity(2338, 0, H)) > 0.9)
})

test('Sky drives scene haze through a path-integrated fog node it owns, and leaves a host fog node alone', async () => {
  const { Scene } = await import('three/webgpu')
  const scene = new Scene()
  const sky = new Sky({ scene, lighting: { fogDensity: 0.0003 } })
  sky.update(0)
  const node = (scene as unknown as { fogNode?: unknown }).fogNode
  assert.ok(node, 'fog node installed')
  assert.ok(Math.abs((scene.fog as { density: number }).density - 0.0003) < 1e-9, 'ground density kept')
  assert.equal(sky.lighting?.hazeScaleHeight, sky.atmosphere.mieScaleHeight)
  // Density 0 hands fog back to the host: our node goes, a host's own node stays.
  sky.set({ lighting: { fogDensity: 0 } })
  sky.update(0)
  assert.equal((scene as unknown as { fogNode?: unknown }).fogNode ?? null, null)
  const mine = {}
  ;(scene as unknown as { fogNode?: unknown }).fogNode = mine
  sky.set({ lighting: { fogDensity: 0.0003 } })
  sky.update(0)
  assert.equal((scene as unknown as { fogNode?: unknown }).fogNode, mine)
  sky.dispose()
  assert.equal((scene as unknown as { fogNode?: unknown }).fogNode, mine)
})

test('shadows centre half a shadow box ahead of the camera: moving only the camera moves them, moving only an orbit target does not (common 105)', () => {
  const sky = new Sky()
  const camera = new PerspectiveCamera()
  sky.camera = camera
  const box = sky.sun.shadow.camera
  Object.assign(box, { left: -50, right: 50 })
  const orbitTarget = new Vector3(0, 0, 0)
  sky.follow(orbitTarget) // deprecated and ignored: an old caller handing in its orbit target must not steer shadows
  camera.position.set(10, 2, -5) // looks down -Z by default
  sky.update(0)
  assert.deepEqual(sky.dayNight.target.toArray(), [10, 2, -55], '50 m (half the box) along the view ray')
  camera.position.set(400, 3, 250)
  sky.update(0)
  assert.deepEqual(sky.dayNight.target.toArray(), [400, 3, 200], 'camera moved: shadow centre follows')
  orbitTarget.set(-900, 0, 900)
  sky.update(0)
  assert.deepEqual(sky.dayNight.target.toArray(), [400, 3, 200], 'target moved: shadow centre stays')
  sky.dispose()
})

test('a __proto__ key in options leaves the resolved prototype alone', () => {
  const system = new StarSystem(JSON.parse('{"__proto__": {"polluted": 1}, "home": {"__proto__": {"polluted": 1}}}'))
  assert.equal((system as unknown as Record<string, unknown>).polluted, undefined)
  const sky = new Sky({ camera: new PerspectiveCamera() })
  sky.set(JSON.parse('{"__proto__": {"polluted": 1}, "sun": {"__proto__": {"polluted": 1}, "discScale": 2}}'))
  assert.equal(sky.settings.sun.discScale, 2)
  assert.equal(Object.getPrototypeOf(sky.settings), Object.prototype)
  assert.equal(Object.getPrototypeOf(sky.settings.sun), Object.prototype)
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
  sky.dispose()
})
