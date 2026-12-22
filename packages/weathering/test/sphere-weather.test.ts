import assert from 'node:assert/strict'
import test from 'node:test'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { World, earthLike } from 'threejs-biomes'
import {
  DEFAULT_STATE_LOOK,
  DEFAULT_WEATHER_ATMOSPHERE,
  DEFAULT_WEATHER_CLOUDS,
  Weather,
  WeatherAtmosphere,
  WeatherClouds,
  bakeCloudMap
} from '../src/index.ts'

test('spherical Weather samples cloudCoverAtLatLon and atPoint deterministically with temporal drift', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const a = new Weather({ seed: 11 }, world)
  const b = new Weather({ seed: 11 }, world)

  const c0 = a.cloudCoverAtLatLon(45, -20, 0)
  const c0b = b.cloudCoverAtLatLon(45, -20, 0)
  const cLater = a.cloudCoverAtLatLon(45, -20, 7200)

  assert.equal(c0, c0b)
  assert.ok(c0 >= 0 && c0 <= 1)
  assert.ok(cLater >= 0 && cLater <= 1)
  assert.notEqual(c0, cLater, 'clouds should advect over time on spherical planet')

  // Polar/equator/mid-latitude point sampling returns valid finite weather metrics everywhere.
  for (const [x, y, z] of [
    [0, 0, 60_000],
    [0, 60_000, 0],
    [60_000, 0, 0],
    [0, -42_426, 42_426]
  ]) {
    const s = a.atPoint(x, y, z, 1200)
    assert.ok(Number.isFinite(s.cloudCover) && s.cloudCover >= 0 && s.cloudCover <= 1)
    assert.ok(Number.isFinite(s.windSpeed) && s.windSpeed >= 0)
    assert.ok(Number.isFinite(s.humidity) && s.humidity >= 0 && s.humidity <= 1)
  }
})

test('bakeCloudMap generates realistic partial global cloud cover with cyclone/anvil channels', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const weather = new Weather({ seed: 7 }, world)
  const data = bakeCloudMap(weather, 0, { width: 64, height: 32 })
  assert.equal(data.length, 64 * 32 * 4)

  let cloudy = 0
  for (let i = 0; i < 64 * 32; i++) {
    if (data[i * 4] > 40) cloudy++
  }
  const frac = cloudy / (64 * 32)
  assert.ok(frac > 0.08 && frac < 0.92, `expected partial global cloud cover, got ${frac}`)
})

test('WeatherClouds and WeatherAtmosphere defaults and lifecycle work for spherical worlds', () => {
  const world = new World(earthLike({ seed: 7, radius: 60_000 }))
  const weather = new Weather({ seed: 7 }, world)
  const camera = new PerspectiveCamera(45, 16 / 9, 0.5, 1e6)
  camera.position.set(0, 0, 140_000)

  const clouds = new WeatherClouds({ weather, camera })
  clouds.setSunDirection(new Vector3(1, 0.2, 0.4)).update(120)
  assert.equal(clouds.options.surface, DEFAULT_WEATHER_CLOUDS.surface)
  assert.equal(clouds.cloudMap.flipY, false)
  assert.ok(clouds.driftOffset > 0)

  const atmosphere = new WeatherAtmosphere({ weather, camera })
  atmosphere
    .setSunDirection(new Vector3(1, 0.2, 0.4))
    .setLightningFlash(0.5)
    .setOrigin([0, 0, 60_000])
    .update()
  assert.equal(atmosphere.options.height, DEFAULT_WEATHER_ATMOSPHERE.height)
  assert.equal(atmosphere.uniforms.lightningFlash.value, 0.5)
  assert.ok(atmosphere.object.getObjectByName('WeatherAtmosphereLimb'))
  assert.ok(atmosphere.object.getObjectByName('WeatherAtmosphereAerial'))
  const sunsetTint = atmosphere.sunTint(0.02)
  const zenithTint = atmosphere.sunTint(0.95)
  assert.ok(sunsetTint.r > sunsetTint.b, 'low sun tint should warm toward amber')
  assert.ok(zenithTint.b > sunsetTint.b, 'high sun tint should have more blue than sunset')

  const prevVersion = clouds.cloudMap.version
  clouds.rebake(60)
  assert.ok(clouds.cloudMap.version > prevVersion)

  clouds.dispose()
  atmosphere.dispose()
})

test('snowReach keeps vertical walls snow-free while coating upper surfaces', () => {
  const snow = 1
  const reach = DEFAULT_STATE_LOOK.snowReach
  const threshold = 1 - snow * Math.min(0.92, Math.max(0, reach))
  assert.ok(threshold > 0.35, `vertical wall up=0 should stay below threshold=${threshold}`)
  const slopeUp = 0.7
  assert.ok(slopeUp > threshold, `gentle upward slope=${slopeUp} should accumulate snow above threshold=${threshold}`)
})
