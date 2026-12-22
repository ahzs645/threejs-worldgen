import assert from 'node:assert/strict'
import test from 'node:test'
import { World, createSample, earthLike } from 'threejs-biomes'
import {
  createPlanetNightLightsTexture,
  generatePlanetPopulation,
  renderPlanetNightLights
} from '../src/planet-population.ts'

const DEG = Math.PI / 180

test('generatePlanetPopulation places to-scale settlements and corridors strictly on dry land', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const a = generatePlanetPopulation(world, { seed: 7 })
  const b = generatePlanetPopulation(world, { seed: 7 })
  assert.deepEqual(a, b)
  assert.ok(a.settlements.length >= 25, `expected >= 25 settlements, got ${a.settlements.length}`)
  assert.ok(a.totalPopulation > 1_000_000, `expected >1M total population, got ${a.totalPopulation}`)

  const tiers = new Set(a.settlements.map((s) => s.tier))
  assert.ok(tiers.has('metropolis'), 'expected metropolises')
  assert.ok(tiers.has('city'), 'expected cities')

  const sample = createSample()
  const R = world.options.radius
  const sea = world.options.seaLevel
  for (const s of a.settlements) {
    assert.ok(s.radiusRad > 0 && s.radiusRad < 0.012, `angular radius out of scale: ${s.radiusRad}`)
    const lat = s.lat * DEG
    const lon = s.lon * DEG
    const cl = Math.cos(lat)
    world.sampleAt(cl * Math.sin(lon) * R, Math.sin(lat) * R, cl * Math.cos(lon) * R, sample)
    assert.ok(
      sample.elevation > sea,
      `settlement ${s.id} (${s.tier}) must be on dry land, elevation=${sample.elevation}`
    )
  }

  assert.ok(a.corridors.length > 0, 'expected land-only inter-city corridors')
  for (const c of a.corridors) {
    for (const [latDeg, lonDeg] of c.points) {
      const lat = latDeg * DEG
      const lon = lonDeg * DEG
      const cl = Math.cos(lat)
      world.sampleAt(cl * Math.sin(lon) * R, Math.sin(lat) * R, cl * Math.cos(lon) * R, sample)
      assert.ok(sample.elevation > sea, `corridor waypoint must stay on dry land, elevation=${sample.elevation}`)
    }
  }
})

test('renderPlanetNightLights produces bright land lights and dark open oceans', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const pop = generatePlanetPopulation(world, { seed: 7 })
  const width = 256
  const height = 128
  const pixels = renderPlanetNightLights(pop, { width, height })
  assert.equal(pixels.length, width * height * 4)

  const s = createSample()
  const R = world.options.radius
  let litLand = 0
  let oceanChecked = 0
  for (const metro of pop.settlements.slice(0, 6)) {
    const px = Math.floor(((metro.lon / 360 + 0.5) * width + width) % width)
    const py = Math.min(height - 1, Math.max(0, Math.floor((metro.lat / 180 + 0.5) * height)))
    const r = pixels[(py * width + px) * 4]
    if (r > 20) litLand++
  }
  assert.ok(litLand >= 3, `expected bright night-light pixels at metro cores, got ${litLand}`)

  for (let j = 16; j < height - 16; j += 8) {
    const lat = ((j + 0.5) / height - 0.5) * Math.PI
    const cl = Math.cos(lat)
    for (let i = 0; i < width; i += 8) {
      const lon = ((i + 0.5) / width - 0.5) * 2 * Math.PI
      world.sampleAt(cl * Math.sin(lon) * R, Math.sin(lat) * R, cl * Math.cos(lon) * R, s)
      if (s.elevation < -200 && s.continentalness < -0.25) {
        oceanChecked++
        const p = (j * width + i) * 4
        assert.equal(pixels[p], 0, `deep ocean pixel should have zero night lights, got ${pixels[p]}`)
      }
    }
  }
  assert.ok(oceanChecked > 30)

  const tex = createPlanetNightLightsTexture(pixels, width, height)
  assert.equal(tex.flipY, false)
  assert.equal(tex.generateMipmaps, true)
})
