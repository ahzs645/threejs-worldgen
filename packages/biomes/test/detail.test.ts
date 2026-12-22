import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BUMP_OVERSAMPLE,
  DETAIL_PERIOD,
  FAR_DETAIL_OCTAVES,
  FORMATION_BEDS,
  HILL_BREAK_OCTAVES,
  MID_DETAIL_BAND,
  OCTAVE_FULL,
  OCTAVE_ZERO,
  bumpOctaveWeight,
  detailCycles,
  detailOffset,
  farDetailAt,
  farDetailOffset,
  farWeight,
  midWeight,
  octaveWeight,
  voxelOffset
} from '../src/detail.ts'

test('octave weight falls smoothly from one to zero as the pixel footprint grows', () => {
  for (const { wavelength } of FAR_DETAIL_OCTAVES) {
    assert.equal(octaveWeight(wavelength, 0), 1, 'full weight at zero footprint')
    assert.equal(octaveWeight(wavelength, wavelength * OCTAVE_FULL), 1, 'still full at a quarter wavelength')
    assert.equal(octaveWeight(wavelength, wavelength * OCTAVE_ZERO), 0, 'gone at half a wavelength')
    let prev = 1
    for (let i = 1; i <= 200; i++) {
      const w = octaveWeight(wavelength, (wavelength * i) / 100)
      assert.ok(w >= 0 && w <= 1, `weight in range at ${i}% of ${wavelength} m`)
      assert.ok(w <= prev + 1e-12, `weight rose at ${i}% of ${wavelength} m`)
      prev = w
    }
  }
})

test('finer octaves are band-limited before coarser ones', () => {
  const coarse = FAR_DETAIL_OCTAVES[0].wavelength
  const footprint = coarse * 0.4
  const weights = FAR_DETAIL_OCTAVES.map((o) => octaveWeight(o.wavelength, footprint))
  assert.ok(weights[0] > 0, 'the 2.4 km octave still contributes')
  assert.equal(weights[1], 0, '760 m is below the footprint')
  assert.equal(weights[2], 0, '240 m is below the footprint')
})

test('far octave amplitudes are normalised', () => {
  const sum = FAR_DETAIL_OCTAVES.reduce((a, o) => a + o.amplitude, 0)
  assert.ok(Math.abs(sum - 1) < 1e-12, `amplitudes sum to ${sum}`)
})

test('far detail is continuous across a chunk boundary', () => {
  const h = 1e-3
  for (let z = -1000; z <= 1000; z += 211) {
    const a = farDetailAt(4096 - h, 42, z, 5)
    const b = farDetailAt(4096 + h, 42, z, 5)
    assert.ok(Math.abs(a - b) < 1e-4, `jump of ${Math.abs(a - b)} at the 4 km grid line, z ${z}`)
  }

  // The shader builds its coordinate as vertex-local + `farDetailOffset(chunk centre)`. Adjacent chunks must map a
  // shared world vertex to the same coordinate (this is what stops a seam), including across the plane origin and
  // the planet axes, where a plain `centre mod period` wrapped and drew a straight tone seam (biomes #90).
  const coord = (world: number, center: number) => world - center + farDetailOffset(center)
  for (const [centerA, size] of [
    [100_000, 4096],
    [-37_000, 8192],
    [200_000, 16_384],
    [-2048, 4096],
    [-512, 1024],
    [-8, 16],
    [-120_000, 32_768]
  ]) {
    const centerB = centerA + size
    for (let i = 0; i <= 8; i++) {
      const world = centerA + (size * i) / 8
      assert.equal(coord(world, centerA), coord(world, centerB), `chunk coordinates disagree at ${world}`)
    }
  }
  // Centred: the offset stays within half a period (float32-safe), and is the centre itself near the origin.
  for (const c of [-131_000, -1, 0, 5, 120_000, 131_000, 400_000, -6_371_000])
    assert.ok(Math.abs(farDetailOffset(c)) <= 131_072, `offset ${farDetailOffset(c)} for centre ${c}`)
  assert.equal(farDetailOffset(-2048), -2048)
})

test('far detail varies at mid scales and vanishes once the footprint outgrows it', () => {
  const samples = new Set<number>()
  for (let x = 0; x < 20_000; x += 250) samples.add(farDetailAt(x, 30, 1200, 4))
  assert.ok(samples.size > 20, `only ${samples.size} distinct values over 20 km`)

  const coarse = FAR_DETAIL_OCTAVES[0].wavelength
  assert.equal(farDetailAt(1, 2, 3, coarse * OCTAVE_ZERO), 0, 'all octaves band-limited away')
})

test('mid and far opacities sum to one, so the hand-over neither gaps nor doubles', () => {
  const detailDistance = 220
  for (let m = 0; m <= 50_000; m += 37) {
    const sum = midWeight(m, detailDistance) + farWeight(m, detailDistance)
    assert.ok(Math.abs(sum - 1) < 1e-12, `opacities sum to ${sum} at ${m} m`)
  }
  assert.equal(midWeight(detailDistance * MID_DETAIL_BAND.fadeStart, detailDistance), 1)
  assert.equal(midWeight(detailDistance * MID_DETAIL_BAND.fadeEnd, detailDistance), 0)
  assert.equal(farWeight(detailDistance * MID_DETAIL_BAND.fadeEnd, detailDistance), 1)
  assert.equal(farWeight(50_000, detailDistance), 1)
})

test('hill-break relief octaves fade out before the screen-space bump undersamples them', () => {
  // The bump differentiates the relief across a pixel quad. On a crest seen edge-on one pixel spans metres down the
  // slope (1.5 m at 60 m, 4 m at 100 m on the volcano flank of the MPM lava demo); relief octaves still drawn there
  // shaded as a dotted dark line along the crest (biomes #20).
  assert.ok(HILL_BREAK_OCTAVES.length > 0)
  for (const o of HILL_BREAK_OCTAVES) {
    const name = `${o.wavelength.toFixed(1)} m octave`
    assert.ok(o.wavelength > 0 && o.amplitude > 0, `${name} has a wavelength and an amplitude`)
    assert.equal(bumpOctaveWeight(o.wavelength, 0.3), 1, `${name} keeps its relief at walking range`)
    assert.equal(bumpOctaveWeight(o.wavelength, o.wavelength / (2 * BUMP_OVERSAMPLE)), 0, `${name} past its bump band`)
    assert.equal(bumpOctaveWeight(o.wavelength, 4), 0, `${name} drawn at the crest's 4 m footprint`)
    assert.ok(
      bumpOctaveWeight(o.wavelength, 1) <= octaveWeight(o.wavelength, 1),
      `${name} bump band stricter than colour`
    )
  }
})

test('formation beds stay drawn at aerial footprints and fade before they alias (common #05)', () => {
  // Rock strata pixel footprints in the terrain demo (52° fov, 720 px, camera 1 rad above the horizon):
  // about 9 m at 5 km up, 36 m at 20 km and 90 m at 50 km. Some bed must be fully drawn at each.
  for (const footprint of [9, 36, 90]) {
    assert.ok(
      FORMATION_BEDS.some((b) => octaveWeight(b.wavelength, footprint) === 1),
      `a formation bed is fully drawn at ${footprint} m/px`
    )
  }
  for (const b of FORMATION_BEDS) {
    // Gone by the time a pixel spans half a bed of height, so they never alias into stripes.
    assert.equal(octaveWeight(b.wavelength, b.wavelength * OCTAVE_ZERO), 0)
    // Coarser than the near strata's 24 m macro bed, so they add a scale instead of doubling one.
    assert.ok(b.wavelength > 48, `${b.wavelength} m bed is coarser than the near strata`)
  }
})

test('near detail is continuous across a 4096 m wrap line (biomes #93)', () => {
  // The shader's near and mid coordinate is vertex-local + `detailOffset(chunk centre)`, which jumps by a period between
  // chunks either side of a multiple of it. Each octave scales it to `detailCycles` whole cycles per period and wraps
  // its noise lattice there, so at a shared point both chunks must land on the same lattice cell and fraction.
  const lattice = (world: number, center: number, cycles: number) => {
    const x = ((world - center + detailOffset(center)) * cycles) / DETAIL_PERIOD
    const cell = Math.floor(x)
    return { cell: ((cell % cycles) + cycles) % cycles, frac: x - cell }
  }
  // The shader's octaves: mid band, patches, hill breaks, then the `detailScale` ones (rock grain, snow sparkle,
  // strata bedding and joints, scree, clasts) over the slider's range.
  const fixed = [
    0.0085,
    0.024,
    0.085,
    0.35,
    0.19,
    0.85,
    0.045,
    0.13,
    ...HILL_BREAK_OCTAVES.map((o) => 1 / o.wavelength)
  ]
  const scaled = [1.2, 12, 0.22 * 0.55, 0.22 * 0.9, 0.22 * 2.4, 0.22 * 0.45, 0.22 * 1.6, 1.9, 5.2]
  const frequencies = [...fixed, ...[0.5, 1, 1.25, 4].flatMap((s) => scaled.map((f) => f * s))]
  for (const f of frequencies) {
    const n = detailCycles(f)
    assert.ok(Number.isInteger(n) && n >= 1, `${n} cycles for ${f}/m`)
    // Resolution kept: the tiled frequency is within half a cycle per period of the requested one.
    assert.ok(Math.abs(n / DETAIL_PERIOD - f) <= 0.5 / DETAIL_PERIOD, `${n} cycles for ${f}/m`)
    for (const [line, size] of [
      [DETAIL_PERIOD, 64],
      [0, 16],
      [-2 * DETAIL_PERIOD, 1024],
      [1555 * DETAIL_PERIOD, 512]
    ]) {
      for (let i = 0; i <= 8; i++) {
        const world = line - size / 2 + (size * i) / 8
        const a = lattice(world, line - size / 2, n)
        const b = lattice(world, line + size / 2, n)
        assert.equal(a.cell, b.cell, `${f}/m: cells disagree at ${world} across the line at ${line}`)
        assert.ok(Math.abs(a.frac - b.frac) < 1e-6, `${f}/m: fractions disagree at ${world}`)
      }
    }
  }
  // The untiled frequency cuts: 0.0085/m makes 34.8 cycles per period, so the two chunks fall in different cells.
  const raw = (world: number, center: number) => Math.floor((world - center + detailOffset(center)) * 0.0085)
  assert.notEqual(raw(DETAIL_PERIOD, DETAIL_PERIOD - 32) % 35, raw(DETAIL_PERIOD, DETAIL_PERIOD + 32) % 35)
  // Detail textures rotated by a Pythagorean triple (a, b) / h repeat whole across the period at a multiple of h.
  for (const [a, b, h] of [
    [12, 5, 13],
    [35, 12, 37],
    [20, 21, 29]
  ]) {
    const n = detailCycles(0.275, h)
    assert.ok(Number.isInteger((n * a) / h) && Number.isInteger((n * b) / h), `${n} repeats for (${a}, ${b}) / ${h}`)
  }
  // No near or mid octave bypasses the tiling: plain `mx_noise_float` only reads the far coordinate.
  const src = readFileSync(new URL('../src/terrain-material.ts', import.meta.url), 'utf8')
  for (const call of src.matchAll(/mx_noise_float\(\s*([^\n]*)/g))
    assert.match(call[1], /^(f\b|f\.|vec3\(fSea)/, `untiled noise on ${call[1]}`)
})

test('voxel snap puts a point shared by two chunks on one world lattice point, across a period line (biomes #43)', () => {
  const f = Math.fround
  // Shader mirror: chunk-local position (float32) + the chunk's voxel offset (float32 uniform), snapped to the
  // nearest lattice point; the world position is the chunk centre + local + that delta.
  const snapWorld = (center: number, world: number, size: number) => {
    const local = f(world - center)
    const p = f(local + f(voxelOffset(center, size)))
    return center + local + (Math.floor(p / size + 0.5) * size - p)
  }
  for (const size of [1, 0.25, 1.5, 3]) {
    for (const [a, b] of [
      [4064, 4128],
      [-40, 24],
      [1555 * 4096 - 96, 1555 * 4096 + 32]
    ]) {
      for (let k = 0; k <= 16; k++) {
        const world = (a + b) / 2 + (k - 8) * 0.37
        const fromA = snapWorld(a, world, size)
        const fromB = snapWorld(b, world, size)
        assert.ok(Math.abs(fromA - fromB) < 1e-3, `size ${size}: ${world} -> ${fromA} vs ${fromB}`)
        assert.ok(Math.abs(fromA / size - Math.round(fromA / size)) < 1e-3, `size ${size}: ${fromA} is on the lattice`)
      }
    }
  }
})
