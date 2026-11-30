import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ACCEPTS, unpackArrays } from './pgmaps-packed.ts'

/** What PGMaps' packScene does to a long array: the same doubles, NaN for null. */
const packed = (values: Array<number | null>): Float64Array =>
  Float64Array.from(values, (v) => (v === null ? Number.NaN : v))

test('packed arrays come back as the plain arrays they were, nulls and all, wherever they sit', () => {
  const heights = Array.from({ length: 2000 }, (_, i) => (i % 97 === 0 ? null : 700 + Math.sin(i) * 80.123456789))
  const cover = Array.from({ length: 2000 }, (_, i) => i % 8)
  const data = Array.from({ length: 2100 }, (_, i) => -0.5 + i * 0.731)
  const plain = {
    format: 'pgmaps-forest-scene',
    terrain: { columns: 40, heights, cover, burntYear: heights.map(() => null) },
    trees: { fields: ['x', 'y'], count: 300, data },
    models: { fir: { positions: data.slice(0, 1500) } },
    water: [
      {
        rings: [
          [
            [0, 1],
            [2, 3]
          ]
        ],
        elevationMeters: null
      }
    ],
    notes: ['a note']
  }
  // biome-ignore lint/suspicious/noExplicitAny: a package as it arrives, before it is checked
  const sent = structuredClone(plain) as Record<string, any>
  sent.terrain.heights = packed(heights)
  sent.terrain.cover = packed(cover)
  sent.terrain.burntYear = packed(plain.terrain.burntYear)
  sent.trees.data = packed(data)
  sent.models.fir.positions = packed(plain.models.fir.positions)
  assert.equal(unpackArrays(sent), 5)
  assert.deepEqual(sent, plain)
  assert.ok(Array.isArray(sent.terrain.heights) && sent.terrain.heights[0] === null)
})

test('a plain package is left exactly as it is', () => {
  const plain = { terrain: { heights: [1, null, 3] }, openings: [{ rings: [[[0, 0]]] }], notes: [] }
  const copy = structuredClone(plain)
  assert.equal(unpackArrays(copy), 0)
  assert.deepEqual(copy, plain)
  assert.equal(unpackArrays(null), 0)
})

test('the hello advertises additive components, stand fields and adapter render options', () => {
  assert.deepEqual(
    [...ACCEPTS],
    ['packed-arrays', 'packed-arrays-v2', 'scene-keys', 'stand-components-v1', 'stand-fields-v1', 'render-options-v1']
  )
})

/** PGMaps' `narrowNumbers` (scenePosting.ts) in short: the smallest exact type, integers over a power of ten. */
function narrow(values: Float64Array) {
  for (const divisor of [1, 10, 100, 1000, 10000]) {
    const k = Array.from(values, (v) => (Number.isNaN(v) ? Number.NaN : Math.round(v * divisor)))
    if (!k.every((x, i) => Number.isNaN(x) || (x / divisor === values[i] && Math.abs(x) <= 2147483647))) continue
    const finite = k.filter((x) => !Number.isNaN(x))
    const [min, max] = [Math.min(...finite), Math.max(...finite)]
    const [type, nullValue, data] =
      min >= 0 && max <= 254
        ? (['uint8', 255, new Uint8Array(k.length)] as const)
        : min >= -32767 && max <= 32767
          ? (['int16', -32768, new Int16Array(k.length)] as const)
          : (['int32', -2147483648, new Int32Array(k.length)] as const)
    k.forEach((x, i) => {
      data[i] = Number.isNaN(x) ? nullValue : x
    })
    return { $packed: type, data, nullValue, ...(divisor > 1 ? { divisor } : {}) }
  }
  if (Array.from(values).every((v) => Number.isNaN(v) || Math.fround(v) === v))
    return { $packed: 'float32' as const, data: Float32Array.from(values), nullValue: Number.NaN }
  return values
}

test('packed-arrays-v2: narrowed arrays come back as the same doubles and nulls', () => {
  assert.ok((ACCEPTS as readonly string[]).includes('packed-arrays-v2'))
  const arrays: Record<string, Array<number | null>> = {
    cover: Array.from({ length: 500 }, (_, i) => (i % 50 === 0 ? null : i % 8)),
    burntYear: Array.from({ length: 500 }, (_, i) => (i % 3 ? null : 1996 + (i % 30))),
    heights: Array.from({ length: 500 }, (_, i) => (i % 97 === 0 ? null : Math.round((612 + i * 0.37) * 100) / 100)),
    canopy: Array.from({ length: 500 }, (_, i) => Math.round((((i * 37) % 101) / 100) * 1000) / 1000),
    tone: Array.from({ length: 500 }, (_, i) => (i * 0.125) % 3),
    huge: Array.from({ length: 500 }, (_, i) => -2_000_000 + i * 7919),
    zeros: Array.from({ length: 500 }, (_, i) => (i % 2 ? -0 : 0)),
    doubles: Array.from({ length: 500 }, (_, i) => Math.sin(i) * 1000)
  }
  const scene: Record<string, unknown> = { terrain: {} }
  const kinds: Record<string, string> = {}
  for (const [name, values] of Object.entries(arrays)) {
    const n = narrow(Float64Array.from(values, (v) => (v === null ? Number.NaN : v)))
    kinds[name] = '$packed' in n ? `${n.$packed}${'divisor' in n ? `/${n.divisor}` : ''}` : 'float64'
    ;(scene.terrain as Record<string, unknown>)[name] = n
  }
  assert.deepEqual(kinds, {
    cover: 'uint8',
    burntYear: 'int16',
    heights: 'int32/100',
    canopy: 'uint8/100',
    tone: 'int16/1000',
    huge: 'int32',
    zeros: 'uint8',
    doubles: 'float64'
  })
  assert.equal(unpackArrays(scene), 8)
  for (const [name, values] of Object.entries(arrays)) {
    const back = (scene.terrain as Record<string, Array<number | null>>)[name]
    assert.ok(Array.isArray(back), name)
    // -0 comes back as 0, as the plain package's JSON writes it.
    assert.deepEqual(
      back,
      values.map((v) => (Object.is(v, -0) ? 0 : v)),
      name
    )
  }
})
