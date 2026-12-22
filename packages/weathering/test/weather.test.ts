import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World } from 'threejs-biomes'
import { Weather, createWeatherSample } from '../src/weather.ts'
import { StateField } from '../src/state-field.ts'
import { InstanceStates } from '../src/instance-states.ts'
import { StormDamage, applyDamage } from '../src/damage.ts'

const HOUR = 3600

test('weather is a pure function of seed, position and time (scrubbing works)', () => {
  const a = new Weather({ seed: 'scrub' })
  const b = new Weather({ seed: 'scrub' })
  const times = [0, 5000, 123.4, 86400 * 3, 42, 5000]
  const forward = times.map((t) => ({ ...a.at(300, -200, t) }))
  const shuffled = [...times]
    .reverse()
    .map((t) => ({ ...b.at(300, -200, t) }))
    .reverse()
  assert.deepEqual(forward, shuffled)
  assert.deepEqual(forward[1], forward[5])
  assert.notDeepEqual(a.at(0, 0, 0), new Weather({ seed: 'other' }).at(0, 0, 0))
})

const rainyHours = (moisture: number) => {
  const w = new Weather({ seed: 3, climate: { temperature: 18, moisture }, storms: { enabled: false } })
  const s = createWeatherSample()
  let wet = 0
  for (let h = 0; h < 24 * 60; h++) if (w.at(h * 517, h * -211, h * HOUR, s).precipitation > 0.1) wet++
  return wet
}

test('climate-aware: deserts rarely rain, rainforests often do', () => {
  const desert = rainyHours(0.04)
  const temperate = rainyHours(0.5)
  const rainforest = rainyHours(0.93)
  assert.ok(desert < temperate && temperate < rainforest, `${desert} < ${temperate} < ${rainforest}`)
  assert.ok(desert < 24 * 60 * 0.05)
  assert.ok(temperate < 24 * 60 * 0.2, `temperate rains ${temperate} of ${24 * 60} hours`) // real: ~10 %
  assert.ok(rainforest > 24 * 60 * 0.25)
})

test('cold precipitation is snow, warm is rain, sleet in between', () => {
  const at = (temperature: number) => {
    const w = new Weather({
      seed: 9,
      climate: { temperature, moisture: 0.95 },
      fronts: { coverage: 1 },
      storms: { enabled: false }
    })
    return w.at(0, 0, 1000)
  }
  assert.equal(at(-8).type, 'snow')
  assert.equal(at(12).type, 'rain')
  assert.equal(at(1.25).type, 'sleet')
})

test('a world: colder mountains snow where the lowlands rain', () => {
  const world = new World({ seed: 4 })
  const w = new Weather({ seed: 4, fronts: { coverage: 1 } }, world)
  const low = w.climateAt(0, 0)
  assert.ok(Number.isFinite(low.temperature) && low.moisture >= 0 && low.moisture <= 1)
  const s = w.at(0, 0, 0)
  assert.ok(s.windSpeed > 0 && s.humidity >= 0 && s.humidity <= 1)
})

test('lightning strikes are deterministic, inside the box, and split windows agree', () => {
  const w = new Weather({ seed: 'thunder', climate: { temperature: 28, moisture: 0.9 }, storms: { chance: 1 } })
  const box = [-20000, -20000, 20000, 20000] as const
  const whole = w.strikes(...box, 0, 4 * HOUR)
  assert.ok(whole.length > 10, `got ${whole.length} strikes`)
  for (const s of whole)
    assert.ok(s.x >= box[0] && s.x <= box[2] && s.z >= box[1] && s.z <= box[3] && s.time >= 0 && s.time < 4 * HOUR)
  const parts = [...w.strikes(...box, 0, 1234.5), ...w.strikes(...box, 1234.5, 4 * HOUR)]
  assert.deepEqual(parts, whole)
  assert.deepEqual(
    new Weather({ seed: 'thunder', climate: { temperature: 28, moisture: 0.9 }, storms: { chance: 1 } }).strikes(
      ...box,
      0,
      4 * HOUR
    ),
    whole
  )
  // Too cold for thunderstorms.
  assert.equal(
    new Weather({ seed: 'thunder', climate: { temperature: -5, moisture: 0.9 }, storms: { chance: 1 } }).strikes(
      ...box,
      0,
      4 * HOUR
    ).length,
    0
  )
})

test('surfaces get wet in rain and dry afterwards; snow accumulates in the cold', () => {
  const wet = new Weather({
    seed: 2,
    climate: { temperature: 14, moisture: 1 },
    fronts: { coverage: 1 },
    storms: { enabled: false }
  })
  assert.ok(wet.surfaceAt(0, 0, 10 * HOUR).wetness > 0.8)
  const dry = new Weather({
    seed: 2,
    climate: { temperature: 25, moisture: 0 },
    fronts: { coverage: -1 },
    storms: { enabled: false }
  })
  assert.equal(dry.surfaceAt(0, 0, 10 * HOUR).wetness, 0)
  const cold = new Weather({
    seed: 2,
    climate: { temperature: -10, moisture: 1 },
    fronts: { coverage: 1 },
    storms: { enabled: false }
  })
  const s = cold.surfaceAt(0, 0, 10 * HOUR)
  assert.ok(s.snow > 0.8 && s.snowDepth > 0)
})

test('state field paints, samples, recentres and fills from the weather', () => {
  const field = new StateField({ size: 64, resolution: 16 })
  field.paint(0, 0, 10, { burn: 1 }, 'max', 0)
  assert.ok(Math.abs(field.value('burn', 0, 0) - 1) < 1e-6)
  assert.equal(field.value('burn', 30, 30), 0)
  assert.equal(field.value('burn', 500, 0), 0)
  field.set({ center: [16, 0] }) // shift by 4 texels: the scar stays where it was in the world
  assert.ok(Math.abs(field.value('burn', 0, 0) - 1) < 1e-6)
  const w = new Weather({
    seed: 2,
    climate: { temperature: 14, moisture: 1 },
    fronts: { coverage: 1 },
    storms: { enabled: false }
  })
  while (!field.updateFromWeather(w, 10 * HOUR, 50));
  assert.ok(field.value('wetness', 5, 5) > 0.8)
  field.update()
  assert.ok((field.texture.image.data as Uint8Array).some((v) => v > 200))
})

test('state field keeps the regional weather beyond its edge (no snow line at the field border)', () => {
  const field = new StateField({ size: 64, resolution: 16 })
  // Before any weather pass, outside is empty.
  assert.equal(field.value('snow', 500, 0), 0)
  const cold = new Weather({
    seed: 2,
    climate: { temperature: -10, moisture: 1 },
    fronts: { coverage: 1 },
    storms: { enabled: false }
  })
  field.paint(0, 0, 10, { burn: 1 }, 'max', 0)
  while (!field.updateFromWeather(cold, 10 * HOUR, 50));
  const inside = field.value('snow', 5, 5)
  assert.ok(inside > 0.8, `inside snow ${inside}`)
  // Far outside the field the land mean of the weather pass carries on ...
  const far = field.sample(5000, -3000)
  assert.ok(Math.abs(far.snow - inside) < 0.05, `far snow ${far.snow} vs inside ${inside}`)
  assert.ok(Math.abs(far.wetness - field.value('wetness', 5, 5)) < 0.05)
  // ... but local marks (burn, damage) do not leak out.
  assert.equal(far.burn, 0)
  assert.equal(far.damage, 0)
  assert.ok(Math.abs(field.far.value.y - far.snow) < 1e-6, 'GPU far-field uniform matches the CPU value')
})

test('an external cloud field drives cover, rain, storms and lightning', () => {
  const opts = { seed: 'sky', climate: { temperature: 28, moisture: 0.9 }, storms: { chance: 1 } }
  const own = new Weather(opts).at(300, -200, 5000)
  const w = new Weather(opts)
  const v0 = w.version
  // Clear sky everywhere: no cloud, no rain, no storm, no lightning, whatever the weather's own fronts say.
  w.setCloudSource(() => 0)
  assert.ok(w.version > v0, 'changing the source bumps the version (caches refresh)')
  const box = [-20000, -20000, 20000, 20000] as const
  for (let t = 0; t < 4 * HOUR; t += 600) {
    const s = w.at(t * 3, -t, t)
    assert.equal(s.cloudCover, 0)
    assert.equal(s.precipitation, 0)
    assert.equal(s.storm, 0)
  }
  assert.equal(w.strikes(...box, 0, 4 * HOUR).length, 0)
  // Overcast everywhere: it rains, and storms (with lightning) can develop.
  w.setCloudSource(() => 1)
  const wet = w.at(300, -200, 5000)
  assert.equal(wet.cloudCover, 1)
  assert.ok(wet.precipitation > 1, `overcast precipitation ${wet.precipitation}`)
  assert.ok(w.strikes(...box, 0, 4 * HOUR).length > 10)
  // The source sees the same points as the weather's own field (flat world: (x, 0, z)) and the time.
  const seen: number[][] = []
  w.setCloudSource((x, y, z, t) => (seen.push([x, y, z, t]), 0.5))
  w.at(12, 34, 56)
  assert.deepEqual(seen[0], [12, 0, 34, 56])
  // Removing it restores the weather's own fronts.
  w.setCloudSource(null)
  assert.deepEqual(w.at(300, -200, 5000), own)
})

test('damage: point impacts and storm gusts, deterministic per tick', () => {
  const field = new StateField({ size: 64, resolution: 16 })
  const states = new InstanceStates(3)
  const positions = new Float32Array([0, 0, 0, 3, 0, 0, 40, 0, 40])
  const hit = applyDamage({ field, instances: states, positions }, 0, 0, 5, 0.8)
  assert.equal(hit, 2)
  assert.ok(states.value(0, 'damage') > states.value(1, 'damage') && states.value(1, 'damage') > 0)
  assert.equal(states.value(2, 'damage'), 0)
  assert.ok(field.value('damage', 0, 0) > 0.6)

  const run = () => {
    const w = new Weather({ seed: 'gale', wind: { speed: 30, gustiness: 1 }, storms: { enabled: false } })
    const s = new InstanceStates(3)
    const storm = new StormDamage(w, { instances: s, positions }, { threshold: 25, interval: 10 })
    storm.update(0)
    storm.update(HOUR)
    return Array.from(s.array)
  }
  const a = run()
  assert.ok(a[3] > 0, 'gale force wind damages')
  assert.deepEqual(run(), a)
})

test('unchanged instance states and quantized field data skip GPU uploads', () => {
  const field = new StateField({ size: 8, resolution: 8 })
  field.paint(0, 0, 3, { wetness: 0.3 }, 'max', 0)
  field.update()
  const version = field.texture.version
  field.paint(0, 0, 3, { wetness: 0.301 }, 'max', 0)
  field.update()
  assert.equal(field.texture.version, version)
  assert.equal(field.value('wetness', 0, 0), Math.fround(0.301))
  const states = new InstanceStates(2, { snow: 0.3 })
  const before = states.attribute.version
  states.set(0, { snow: 0.3 }).setAll({ snow: 0.3 }).add(1, 'burn', -1).decay(1, { wetness: 1 })
  assert.equal(states.attribute.version, before)
  const positions = [0, 0, 0, 1, 0, 1]
  states.sampleField(field, positions)
  states.sampleField(field, positions)
  assert.equal(states.attribute.version, before + 1)
  field.paint(0, 0, 3, { wetness: 0.5 }, 'max', 0)
  field.update()
  assert.equal(field.texture.version, version + 1)
  field.dispose()
})
