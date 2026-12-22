import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BIOMES, World, createSample, earthLike, hexToRgb } from '../src/index.ts'

test('BIOMES includes Utah and Great Plains flora across matching ecological scatter tables', () => {
  assert.equal(BIOMES.length, 20)
  const byId = new Map(BIOMES.map((b) => [b.id, b]))
  assert.equal(byId.size, 20, 'unique biome ids')

  const scatterOf = (id: string) => {
    const biome = byId.get(id)
    assert.ok(biome, `biome ${id} exists`)
    return new Set(biome.scatter.map((entry) => entry.species))
  }

  for (const sp of ['pinyon', 'juniper', 'scrubOak', 'sagebrush', 'rabbitbrush', 'creosote', 'yucca', 'bunchgrass']) {
    assert.ok(scatterOf('badlands').has(sp), `badlands includes ${sp}`)
  }
  for (const sp of [
    'sagebrush',
    'rabbitbrush',
    'bunchgrass',
    'savannahGrass',
    'juniper',
    'pinyon',
    'scrubOak',
    'cottonwood'
  ]) {
    assert.ok(scatterOf('steppe').has(sp), `steppe includes ${sp}`)
  }
  for (const sp of ['cottonwood', 'savannahGrass', 'bunchgrass', 'rabbitbrush', 'scrubOak']) {
    assert.ok(scatterOf('grassland').has(sp), `grassland includes ${sp}`)
  }
  for (const sp of ['creosote', 'yucca', 'sagebrush', 'bunchgrass']) {
    assert.ok(scatterOf('desert').has(sp), `desert includes ${sp}`)
  }
  assert.ok(scatterOf('savanna').has('savannahGrass'), 'savanna includes savannahGrass')
  assert.ok(scatterOf('wetland').has('cottonwood'), 'wetland includes riparian cottonwood')
  assert.ok(scatterOf('deciduousForest').has('cottonwood'), 'deciduousForest includes cottonwood')
  assert.ok(scatterOf('mediterranean').has('scrubOak') && scatterOf('mediterranean').has('juniper'))
  assert.ok(scatterOf('alpineMeadow').has('bunchgrass') && scatterOf('tundra').has('bunchgrass'))

  for (const biome of BIOMES) {
    for (const entry of biome.scatter) {
      assert.ok(entry.spacing > 0 && Number.isFinite(entry.spacing), `${biome.id}.${entry.species} valid spacing`)
      assert.ok(entry.probability > 0 && entry.probability <= 1, `${biome.id}.${entry.species} valid probability`)
      assert.ok(entry.cluster >= 0 && entry.cluster <= 1, `${biome.id}.${entry.species} valid cluster`)
    }
  }
})

test('World.sampleAt tapers coastal river waterLevel smoothly into sea without a +0.4 m shelf', () => {
  const world = new World({ seed: 1 })
  const uncarved = new World({ seed: 1, rivers: { enabled: false } })
  const sea = world.options.seaLevel
  const s = createSample()
  const sUncarved = createSample()

  // Previously perched coastal beach / ocean river points must no longer jump to sea + 0.4.
  for (const [px, pz] of [
    [-8480, -6960],
    [-8460, -6960],
    [-8440, -6960],
    [-11720, -2960],
    [-7320, 6760]
  ]) {
    world.sampleAt(px, 0, pz, s)
    if (!Number.isNaN(s.waterLevel)) {
      assert.ok(
        s.waterLevel <= sea + 0.08,
        `coastal spot (${px}, ${pz}) waterLevel ${s.waterLevel.toFixed(3)} near sea ${sea} (elev ${s.elevation.toFixed(3)})`
      )
    }
  }

  // Scan across seed 1: coastal rivers (where uncarved terrain is <= sea + 0.5 m) never perch >= +0.35 m
  // above sea level, while upstream rivers inland remain visibly watered above sea level.
  let inlandRiverWet = 0
  let coastalPerched = 0
  for (let x = -10_000; x <= 10_000; x += 80) {
    for (let z = -10_000; z <= 10_000; z += 80) {
      world.sampleAt(x, 0, z, s)
      if (s.river > 0.02 && !Number.isNaN(s.waterLevel)) {
        uncarved.sampleAt(x, 0, z, sUncarved)
        if (sUncarved.elevation <= sea + 0.5) {
          if (s.waterLevel > sea + 0.35) coastalPerched++
        } else if (sUncarved.elevation >= sea + 5 && s.waterLevel > sea + 0.4) {
          inlandRiverWet++
        }
      }
    }
  }
  assert.equal(coastalPerched, 0, 'no river surface perched >= +0.35 m above sea along coastal flats/shorelines')
  assert.ok(inlandRiverWet > 200, `upstream rivers stay well watered inland (${inlandRiverWet} samples)`)

  // Verify the same smooth coastal transition on spherical earthLike terrain and non-zero seaLevel.
  const shiftedSea = new World({ seed: 1, seaLevel: 15 })
  shiftedSea.sampleAt(-8440, 0, -6960, s)
  assert.ok(Number.isNaN(s.waterLevel) || s.waterLevel <= 15.05, 'non-zero seaLevel tapers relative to sea')

  const planet = new World(earthLike({ seed: 7, radius: 60_000 }))
  const f = planet.frameAt(-16, 32)
  const mouthLevels: number[] = []
  for (const dz of [850, 900, 950, 1000, 1050]) {
    const p = f.basePoint(-150, dz)
    planet.sampleAt(p[0], p[1], p[2], s)
    assert.ok(!Number.isNaN(s.waterLevel), `planet river mouth dz=${dz} has water`)
    mouthLevels.push(s.waterLevel)
  }
  for (let i = 1; i < mouthLevels.length; i++) {
    assert.ok(mouthLevels[i] < mouthLevels[i - 1], `planet river mouth descends monotonically (${mouthLevels})`)
  }
  assert.ok(
    mouthLevels[mouthLevels.length - 1] <= planet.options.seaLevel + 0.2,
    `planet coastal river mouth waterLevel (${mouthLevels[mouthLevels.length - 1]}) tapers near sea`
  )
})

test('World height stays continuous across a mountain range edge (no cliff at the ridged-noise early-out)', () => {
  // The worldgen gallery world: a straight ~0.9 m cliff used to run where the range mask crossed the
  // `rangeMask > 0.001` early-out, because mountains = height × ridge × mask jumped from ~0.95 m to 0.
  const world = new World({
    seed: 7,
    surface: 'sphere',
    radius: 120_000,
    origin: [90, 0],
    seaLevel: -12,
    continents: { landBias: 0.22 },
    climate: { poleTemperature: 16 }
  })
  const s = createSample()
  // Transect perpendicular to the old cliff line (local x, z), from inside the range out past its edge.
  const [cx, cz, px, pz] = [74.15, -61.0, 0.9304, 0.3667]
  const at = (o: number) => world.frame.sample(cx + px * o, cz + pz * o, s)
  assert.ok(at(-10).mountain > 0, 'transect starts inside the mountain range mask')
  assert.equal(at(150).mountain, 0, 'transect ends outside the mountain range mask')
  const step = 0.05
  let prev = at(-10).elevation
  let worst = 0
  let worstAt = -10
  for (let o = -10 + step; o <= 150; o += step) {
    const h = at(o).elevation
    if (Math.abs(h - prev) > worst) [worst, worstAt] = [Math.abs(h - prev), o]
    prev = h
  }
  assert.ok(worst < 0.05, `height jumps ${worst.toFixed(3)} m over ${step} m at offset ${worstAt.toFixed(2)} m`)
})

test('ground.grassCover leans grassy soil towards its turf so land reads as grass past the blades (grass #03)', () => {
  const idx = (w: World, id: string) => w.options.biomes.findIndex((b) => b.id === id)
  const groundOf = (grassCover: number, id: string) => {
    const w = new World({ seed: 3, ground: { ...new World().options.ground, grassCover } })
    const s = createSample()
    s.count = 1
    s.biomes[0] = idx(w, id)
    s.weights[0] = 1
    const g = w.ground(s, 0, undefined, undefined, false)
    return { weights: Array.from(g.weights), color: Array.from(g.color) }
  }
  // GROUND_MATERIALS order: grass, dryGrass, dirt, sand, rock, snow, mud.
  const bare = groundOf(0, 'steppe')
  assert.deepEqual(
    bare.weights.map((v) => Math.round(v * 100) / 100),
    [0, 0.7, 0.3, 0, 0, 0, 0],
    'grassCover 0 keeps the biome soil mix'
  )
  const covered = groundOf(0.6, 'steppe')
  const sum = covered.weights.reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(sum - 1) < 1e-6, 'weights still sum to 1')
  // steppe: autumnHaze coverage 0.9 → turf 0.54 of its own (dry) grass.
  assert.ok(Math.abs(covered.weights[2] - 0.3 * (1 - 0.54)) < 1e-6, `dirt shrinks: ${covered.weights[2]}`)
  assert.ok(Math.abs(covered.weights[1] - (0.7 * (1 - 0.54) + 0.54)) < 1e-6, `dry grass grows: ${covered.weights[1]}`)
  // A green biome stays green; a biome without grass keeps its soil.
  assert.ok(
    groundOf(0.6, 'grassland').weights[0] > groundOf(0, 'grassland').weights[0],
    'grassland turf is green grass'
  )
  assert.deepEqual(groundOf(0.6, 'desert').weights, groundOf(0, 'desert').weights, 'no grass, no turf')
  // A grassy biome whose soil has no grass material (badlands) gets dry-grass turf.
  assert.ok(groundOf(0.6, 'badlands').weights[1] > 0, 'badlands turf falls back to dry grass')
  // Turf shows the grass colour, not the biome's soil tint (badlands' red would turn it orange).
  const redness = (c: number[]) => c[0] / c[1]
  const dryGrass = Array.from(hexToRgb(new World().options.ground.colors.dryGrass))
  const coveredBadlands = groundOf(1, 'badlands').color
  assert.ok(redness(coveredBadlands) < redness(groundOf(0, 'badlands').color), 'turf pulls badlands off red soil')
  assert.ok(
    Math.abs(redness(groundOf(10, 'savanna').color) - redness(dryGrass)) < 1e-6,
    'full turf is the untinted grass colour'
  )
  assert.ok(new World().options.ground.grassCover > 0, 'grass cover is on by default')
})

test('earthLike climate follows Earth latitude belts: warm subtropics, temperate mid-latitudes, cold caps', () => {
  const R = 120_000
  const w = new World(earthLike({ seed: 7, radius: R }))
  const s = createSample()
  // Mean temperature around a parallel (noise and terrain average out over 120 longitudes).
  const meanT = (lat: number) => {
    let t = 0
    const la = (lat * Math.PI) / 180
    for (let lon = -180; lon < 180; lon += 3) {
      const lo = (lon * Math.PI) / 180
      w.sampleAt(R * Math.cos(la) * Math.sin(lo), R * Math.sin(la), R * Math.cos(la) * Math.cos(lo), s)
      t += s.temperature
    }
    return t / 120
  }
  // Earth's zonal means: about 25 °C at 20°, 13 °C at 40°, 0 °C at 60°, −15 °C at 75°.
  assert.ok(meanT(20) > 20, `20°: ${meanT(20).toFixed(1)} °C`)
  const t40 = meanT(40)
  assert.ok(t40 > 6 && t40 < 18, `40°: ${t40.toFixed(1)} °C`)
  assert.ok(meanT(-40) > 6, `−40°: ${meanT(-40).toFixed(1)} °C`)
  assert.ok(meanT(75) < -8, `75°: ${meanT(75).toFixed(1)} °C`)
  // Other planets keep the default, colder curve.
  const plain = new World({ surface: 'sphere', radius: R, seed: 7 })
  assert.equal(plain.options.climate.latitudeExponent, 1.3)
})

test('Dunes fade into a desert beach without a berm: no hump behind the waterline (biomes #87)', () => {
  // The water demo planet. Its dune troughs sank 0.3 × 9 m below the unshaped ground; as the coast biome took
  // over the beach, that offset faded faster than the beach rose and lifted a ~0.9 m berm at the waterline.
  const R = 120_000
  const only = (shaped: boolean) =>
    BIOMES.map((b) => ({ ...structuredClone(b), shape: shaped && b.id === 'desert' ? b.shape : ('none' as const) }))
  const base = earthLike({ seed: 7, radius: R, origin: [12, -125] })
  const dunes = new World({ ...base, biomes: only(true) })
  const flat = new World({ ...base, biomes: only(false) })
  const sea = dunes.options.seaLevel
  const desert = dunes.options.biomes.findIndex((b) => b.id === 'desert')
  const s = createSample()
  type V = [number, number, number]
  const along = (p: V, d: V, t: number): V => {
    const q: V = [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t]
    const l = Math.hypot(...q) / R
    return [q[0] / l, q[1] / l, q[2] / l]
  }
  const height = (w: World, q: V) => w.sampleAt(q[0], q[1], q[2], s).elevation - sea
  const desertWeight = () => {
    for (let k = 0; k < s.count; k++) if (s.biomes[k] === desert) return s.weights[k]
    return 0
  }
  // How far the profile drops below its running maximum: a hump on the way inland.
  const dip = (profile: number[]) => {
    let top = -Infinity
    let worst = 0
    for (const h of profile) {
      top = Math.max(top, h)
      worst = Math.max(worst, top - h)
    }
    return worst
  }
  let checked = 0
  const n = 120_000
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n
    const r = Math.sqrt(1 - y * y)
    const a = i * Math.PI * (3 - Math.sqrt(5))
    let p: V = [Math.cos(a) * r * R, y * R, Math.sin(a) * r * R]
    if (Math.abs(height(flat, p)) > 6) continue
    // Walk across world x, the way a planet's dune lines run, so a transect can follow one dune trough.
    const len = Math.hypot(p[1], p[2]) / R
    if (len < 0.3) continue
    let d: V = [0, p[2] / R / len, -p[1] / R / len]
    // Find the unshaped shoreline along d, then face inland.
    let t = 0
    for (let k = 0; k < 20 && Number.isFinite(t); k++) {
      const slope = (height(flat, along(p, d, t + 6)) - height(flat, along(p, d, t - 6))) / 12
      const step = Math.abs(slope) < 0.004 ? NaN : Math.max(-150, Math.min(150, -height(flat, along(p, d, t)) / slope))
      t += step
      if (Math.abs(step) < 0.3) break
    }
    if (!Number.isFinite(t) || Math.abs(height(flat, along(p, d, t))) > 0.3) continue
    p = along(p, d, t)
    if (height(flat, along(p, d, 10)) < height(flat, along(p, d, -10))) d = [-d[0], -d[1], -d[2]]
    // Inland from the waterline across the beach, to where the desert has fully taken over from the coast.
    const shaped: number[] = []
    const unshaped: number[] = []
    let peak = 0
    for (let o = 0; o <= 140; o += 2) {
      const q = along(p, d, o)
      shaped.push(height(dunes, q))
      const w = desertWeight()
      unshaped.push(height(flat, q))
      peak = Math.max(peak, w)
      if (w > 0.5 && w >= peak * 0.98 && unshaped.at(-1)! > 2.2) break
    }
    // Only desert coasts, and only transects that stay in a trough: a dune crest is relief, not a berm.
    if (peak < 0.5 || shaped.some((h, k) => h > unshaped[k] + 0.05)) continue
    checked++
    const hump = dip(shaped) - dip(unshaped)
    assert.ok(hump < 0.25, `desert coast transect ${i}: a ${hump.toFixed(2)} m berm behind the waterline`)
  }
  assert.ok(checked >= 5, `only ${checked} desert coast trough transects`)
})

test('Sphere height is smooth at millimetre scale around the pole origin (biomes #89)', () => {
  // The demo globe (`createGlobeWorld`, no flat pad). The rain shadow's wind used to be the normalised local
  // east, which spins round the pole, so the upwind sample jumped and heights changed by up to 26 cm over 2 mm.
  const world = new World({
    seed: 11,
    surface: 'sphere',
    radius: 120_000,
    origin: [90, 0],
    seaLevel: -12,
    continents: { landBias: 0.22 },
    climate: { poleTemperature: 16, equatorTemperature: 28, hadleyBelts: 0 }
  })
  const step = 0.002
  // Largest height change between samples 2 mm apart, around a ring of radius `r` about the origin.
  const ringJump = (r: number) => {
    let worst = 0
    for (let a = 0; a < 48; a++) {
      const x = r * Math.cos((a / 48) * Math.PI * 2),
        z = r * Math.sin((a / 48) * Math.PI * 2)
      const h = world.height(x, z)
      worst = Math.max(worst, Math.abs(world.height(x + step, z) - h), Math.abs(world.height(x, z + step) - h))
    }
    return worst
  }
  const far = Math.max(ringJump(100), ringJump(50), ringJump(20))
  for (const r of [0.03, 0.1, 0.5, 1, 2, 5]) {
    const jump = ringJump(r)
    assert.ok(
      jump <= far * 1.5,
      `${r} m from the pole: ${(jump * 1000).toFixed(2)} mm per 2 mm (far: ${(far * 1000).toFixed(2)} mm)`
    )
  }
  // A 5 mm grid over the 10 cm square around the origin: neighbours never differ by more than a millimetre.
  let worst = 0
  for (let i = -10; i <= 10; i++)
    for (let j = -10; j <= 10; j++) {
      const h = world.height(i * 0.005, j * 0.005)
      worst = Math.max(worst, Math.abs(world.height(i * 0.005 + 0.005, j * 0.005) - h))
      worst = Math.max(worst, Math.abs(world.height(i * 0.005, j * 0.005 + 0.005) - h))
    }
  assert.ok(worst < 0.001, `5 mm grid at the pole: neighbours differ by ${(worst * 1000).toFixed(2)} mm`)
})

test('local heights sit on the rendered sphere far from the frame origin (common 140)', () => {
  // The terrain mesh is the true sphere, (R + h)·p̂. Something placed at (x, height(x, z), z) must land on it: the old
  // frame read heights on the radial through the tangent-plane point (x, 0, z), which meets the ground nearer the
  // origin, so far out everything floated by about d⁴ / 2R³ (25 m here at 17.6 km, 33 m at 18.4 km). What is left is
  // the ground's slope times d·h/R (the read is on the base sphere's radial; see `LocalFrame.localHeight`).
  const R = 120_000
  const world = new World({ seed: 11, surface: 'sphere', radius: R, origin: [90, 0], seaLevel: -12 })
  const f = world.frame
  const s = createSample(8)
  const offSphere = (x: number, y: number, z: number) => {
    const P = [0, 1, 2].map((i) => f.origin[i] + f.east[i] * x + f.up[i] * y - f.north[i] * z)
    world.sampleAt(P[0], P[1], P[2], s)
    return Math.hypot(P[0], P[1], P[2]) - (R + s.elevation)
  }
  for (const [x, z, near] of [
    [0, 0, 0.01],
    [120, -340, 0.01],
    [1500, 900, 0.01],
    [-4800, 2600, Infinity],
    [16583.1, -6084.3, 0.1], // the 140 view
    [-12000, -14000, 0.1]
  ]) {
    const y = f.height(x, z)
    const p = f.basePoint(x, z)
    const h = world.sampleAt(p[0], p[1], p[2]).elevation
    const off = Math.abs(offSphere(x, y, z))
    assert.ok(off < near, `${x}, ${z}: ${off.toFixed(3)} m off the rendered sphere`)
    assert.ok(
      off < (Math.hypot(x, z) * Math.abs(h)) / R + 0.01,
      `${x}, ${z}: ${off.toFixed(3)} m, more than slope 1 explains`
    )
    // A shell (sea level) straight below (x, z), and basePoint / localOf as inverses.
    assert.ok(Math.abs(Math.hypot(x, R + f.localHeight(x, z, -12), z) - (R - 12)) < 1e-6, `sea shell at ${x}, ${z}`)
    const [lx, lz] = f.localOf(p)
    assert.ok(Math.abs(lx - x) < 1e-6 && Math.abs(lz - z) < 1e-6, `localOf(basePoint) at ${x}, ${z}: ${lx}, ${lz}`)
  }
})

test('projecting cached raw terrain heights matches a fresh frame sample on a flat world', () => {
  // (On a planet `sample` re-reads on the radial through the ground it found, see the test above.)
  const flat = new World({ seed: 9 })
  for (const [x, z] of [
    [0, 0],
    [50, -100],
    [-2100, 1500]
  ])
    assert.equal(flat.frame.localHeight(x, z, flat.sampleAt(x, 0, z).elevation), flat.frame.height(x, z))
})

test('a __proto__ key in options leaves the resolved prototype alone', () => {
  const world = new World(JSON.parse('{"__proto__": {"polluted": 1}, "seaLevel": 3}'))
  assert.equal(world.options.seaLevel, 3)
  assert.equal(Object.getPrototypeOf(world.options), Object.prototype)
  world.set(JSON.parse('{"continents": {"__proto__": {"polluted": 1}}}'))
  assert.equal(Object.getPrototypeOf(world.options.continents), Object.prototype)
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
})
