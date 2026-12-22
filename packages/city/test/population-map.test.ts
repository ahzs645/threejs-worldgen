import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../../biomes/src/world.ts'
import { generatePopulation } from '../src/population-model.ts'
import { compositePopulationMap, DEFAULT_STYLE, renderPopulationMap } from '../src/population-map.ts'

const px = (...rgba: number[]) => new Uint8ClampedArray(rgba) as Uint8ClampedArray<ArrayBuffer>

test('compositePopulationMap: transparent overlay pixels keep the world map colour', () => {
  const base = px(10, 20, 30, 255)
  assert.deepEqual([...compositePopulationMap(base, px(200, 0, 0, 0))], [10, 20, 30, 255])
})

test('compositePopulationMap: opaque overlay pixels blend at alpha and keep the base alpha', () => {
  const base = px(0, 0, 0, 255)
  assert.deepEqual([...compositePopulationMap(base, px(100, 200, 0, 255))], [75, 150, 0, 255])
  assert.deepEqual([...compositePopulationMap(px(0, 0, 0, 255), px(100, 200, 0, 255), 1)], [100, 200, 0, 255])
})

test('compositePopulationMap: composes pixel by pixel and returns the base', () => {
  const base = px(0, 0, 0, 255, 10, 20, 30, 255)
  const top = px(255, 255, 255, 255, 0, 0, 0, 0)
  assert.equal(compositePopulationMap(base, top), base)
  assert.deepEqual([...base], [191, 191, 191, 255, 10, 20, 30, 255])
})

test('renderPopulationMap draws non-farmstead settlements as outlined rings with legible interiors', () => {
  const world = new World({ seed: 1 })
  const data = generatePopulation(world, { radius: 7000, totalPopulation: 250_000 })
  const main = data.settlements.filter((s) => s.class !== 'farmstead').sort((a, b) => b.population - a.population)[0]
  assert.ok(main, 'generated region has a town/city')

  const n = 256
  const size = main.radius * 8
  const baseOpts = {
    mode: 'landUse' as const,
    center: main.position,
    size,
    resolution: n,
    networks: false
  }
  const withoutMarkers = renderPopulationMap(data, { ...baseOpts, settlements: false })
  const withMarkers = renderPopulationMap(data, { ...baseOpts, settlements: true })

  const pxSize = size / n
  const rawR = main.radius / pxSize
  const cx = n / 2
  const cy = n / 2

  const pixelAt = (buf: Uint8ClampedArray, x: number, y: number) => {
    const p = (y * n + x) * 4
    return [buf[p], buf[p + 1], buf[p + 2], buf[p + 3]]
  }
  const nearOtherSettlement = (x: number, y: number) => {
    const wx = main.position[0] + ((x + 0.5) / n - 0.5) * size
    const wz = main.position[1] + ((y + 0.5) / n - 0.5) * size
    return data.settlements.some(
      (s) =>
        s.id !== main.id &&
        Math.hypot(wx - s.position[0], wz - s.position[1]) < Math.max(s.radius + pxSize * 3, pxSize * 5)
    )
  }

  // Center pixel carries the crisp center dot instead of remaining bare land-use fill.
  const centerIdx = Math.floor(cx)
  assert.notDeepEqual(pixelAt(withMarkers, centerIdx, centerIdx), pixelAt(withoutMarkers, centerIdx, centerIdx))

  // Interior pixels between center dot and ring stay untouched so underlying hex layers remain readable.
  let interiorChecked = 0
  let ringMarked = 0
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (nearOtherSettlement(x, y)) continue
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
      if (d > 4 && d < rawR - 3) {
        interiorChecked++
        assert.deepEqual(
          pixelAt(withMarkers, x, y),
          pixelAt(withoutMarkers, x, y),
          `interior pixel (${x}, ${y}) stayed uncluttered`
        )
      } else if (Math.abs(d - rawR) < 0.45) {
        const a = pixelAt(withMarkers, x, y)
        const b = pixelAt(withoutMarkers, x, y)
        if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) ringMarked++
      }
    }
  }
  assert.ok(interiorChecked > 100, `checked ${interiorChecked} interior pixels`)
  assert.ok(ringMarked > 40, `outlined ${ringMarked} ring perimeter pixels`)
  assert.equal(DEFAULT_STYLE.settlement, '#1a1a1a')
})
