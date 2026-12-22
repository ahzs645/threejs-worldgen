import { createSample, hexToRgb, type LocalFrame, type World } from './world.ts'
import { clamp, lerp, smoothstep } from './noise.ts'

/** What a world map shows. */
export type MapMode =
  | 'biomes'
  | 'height'
  | 'temperature'
  | 'moisture'
  | 'continentalness'
  | 'erosion'
  | 'rivers'
  | 'ground'

/** Settings for {@link renderWorldMap}. */
export interface MapOptions {
  /** What to draw. */
  mode: MapMode
  /** Centre in local frame coordinates `[x, z]` (flat world, or the world's `origin` frame on a planet). */
  center: [number, number]
  /** Edge length of the mapped square, metres. */
  size: number
  /** Pixels per side. */
  resolution: number
  /** Add hill shading. */
  shade: boolean
}

/** Default map: a 40 km biome map, 256 px, shaded. */
export const DEFAULT_MAP: MapOptions = { mode: 'biomes', center: [0, 0], size: 40_000, resolution: 256, shade: true }

const ramp = (stops: [number, [number, number, number]][], t: number): [number, number, number] => {
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, a] = stops[i - 1],
        [t1, b] = stops[i]
      const k = (t - t0) / (t1 - t0 || 1)
      return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)]
    }
  }
  return stops[stops.length - 1][1]
}
const HEIGHT_RAMP: [number, [number, number, number]][] = [
  [0, [0.05, 0.12, 0.3]],
  [0.48, [0.2, 0.45, 0.7]],
  [0.5, [0.85, 0.82, 0.6]],
  [0.55, [0.35, 0.6, 0.3]],
  [0.75, [0.55, 0.5, 0.35]],
  [0.9, [0.6, 0.58, 0.56]],
  [1, [1, 1, 1]]
]
const HEAT_RAMP: [number, [number, number, number]][] = [
  [0, [0.2, 0.3, 0.9]],
  [0.5, [0.95, 0.95, 0.8]],
  [1, [0.9, 0.2, 0.1]]
]
// The sea colour threejs-water renders (`DEFAULT_APPEARANCE.scatterColor`). Kept as a literal so the map
// package does not depend on the water package.
const SEA_COLOR = '#0b3247'

interface WorldMapState {
  o: MapOptions
  n: number
  out: Uint8ClampedArray<ArrayBuffer>
  s: ReturnType<typeof createSample>
  heights: Float32Array
  sea: number
  span: number
  weights: Float32Array
  color: Float32Array
  seaRgb: [number, number, number]
  cell: number
  groundMode: boolean
  world: World
  frame: LocalFrame
}

function initWorldMapState(world: World, input: Partial<MapOptions>, frame: LocalFrame): WorldMapState {
  const o = { ...DEFAULT_MAP, ...input }
  const n = o.resolution
  return {
    o,
    n,
    out: new Uint8ClampedArray(n * n * 4),
    s: createSample(),
    heights: new Float32Array(n * n),
    sea: world.options.seaLevel,
    span: Math.max(1, world.options.mountains.height + 200),
    weights: new Float32Array(7),
    color: new Float32Array(3),
    seaRgb: hexToRgb(SEA_COLOR),
    cell: o.size / n,
    // Ground colours need the slope, which is only known once every height is sampled, so they are
    // painted in the second pass — with the same palette the 3D material uses.
    groundMode: o.mode === 'biomes' || o.mode === 'ground',
    world,
    frame
  }
}

function renderWorldMapPass1Row(st: WorldMapState, j: number): void {
  const { o, n, out, s, heights, sea, span, cell, groundMode, frame } = st
  for (let i = 0; i < n; i++) {
    const x = o.center[0] + (i + 0.5 - n / 2) * cell
    const z = o.center[1] + (j + 0.5 - n / 2) * cell
    frame.sample(x, z, s, cell)
    heights[j * n + i] = s.elevation
    if (groundMode) continue
    let rgb: [number, number, number] = [0, 0, 0]
    switch (o.mode) {
      case 'height':
        rgb = ramp(HEIGHT_RAMP, clamp(0.5 + (s.elevation - sea) / (2 * span), 0, 1))
        break
      case 'temperature':
        rgb = ramp(HEAT_RAMP, clamp((s.temperature + 25) / 60, 0, 1))
        break
      case 'moisture':
        rgb = ramp(
          [
            [0, [0.75, 0.6, 0.35]],
            [1, [0.1, 0.35, 0.8]]
          ],
          s.moisture
        )
        break
      case 'continentalness':
        rgb = ramp(HEAT_RAMP, 0.5 + 0.5 * s.continentalness)
        break
      case 'erosion':
        rgb = [s.erosion, s.erosion, s.erosion]
        break
      case 'rivers':
        rgb = [0.15 + 0.6 * s.valley, 0.15 + 0.6 * s.valley, 0.2 + 0.8 * Math.max(s.valley, s.river)]
        break
    }
    const p = (j * n + i) * 4
    out[p] = rgb[0] * 255
    out[p + 1] = rgb[1] * 255
    out[p + 2] = rgb[2] * 255
    out[p + 3] = 255
  }
}

function renderWorldMapPass2Row(st: WorldMapState, j: number): void {
  const { o, n, out, s, heights, sea, weights, color, seaRgb, cell, groundMode, world, frame } = st
  const h = (a: number, b: number) => heights[clamp(b, 0, n - 1) * n + clamp(a, 0, n - 1)]
  for (let i = 0; i < n; i++) {
    const p = (j * n + i) * 4
    const dx = (h(i + 1, j) - h(i - 1, j)) / (2 * cell),
      dz = (h(i, j + 1) - h(i, j - 1)) / (2 * cell)
    if (groundMode) {
      const x = o.center[0] + (i + 0.5 - n / 2) * cell
      const z = o.center[1] + (j + 0.5 - n / 2) * cell
      frame.sample(x, z, s, cell)
      const wet = !Number.isNaN(s.waterLevel) && s.waterLevel > s.elevation
      let rgb: [number, number, number]
      if (wet) rgb = seaRgb
      else {
        world.ground(s, Math.hypot(dx, dz), weights, color)
        rgb = [color[0], color[1], color[2]]
      }
      // Water is flat in the map: only land takes the hill shading the 3D ground has.
      const light = clamp(0.75 + (-dx - dz) * 0.6, 0.4, 1.3)
      const k = o.shade && !wet ? lerp(1, light, smoothstep(sea - 1, sea + 1, heights[j * n + i])) : 1
      out[p] = rgb[0] * 255 * k
      out[p + 1] = rgb[1] * 255 * k
      out[p + 2] = rgb[2] * 255 * k
      out[p + 3] = 255
    } else {
      const light = clamp(0.75 + (-dx - dz) * 0.6, 0.4, 1.3)
      const k = lerp(1, light, smoothstep(sea - 1, sea + 1, heights[j * n + i]))
      out[p] *= k
      out[p + 1] *= k
      out[p + 2] *= k
    }
  }
}

/**
 * Renders a top-down map of the world into RGBA bytes (row 0 = −Z edge). Pure (no DOM), so it also
 * runs in workers and tests; draw it with `new ImageData(pixels, resolution)` or into a `DataTexture`.
 * @param frame Local frame the map is centred in (default: the world's own frame; on planets use
 *   `world.frameAt(lat, lon)` to map anywhere).
 */
export function renderWorldMap(
  world: World,
  input: Partial<MapOptions> = {},
  frame: LocalFrame = world.frame
): Uint8ClampedArray<ArrayBuffer> {
  const st = initWorldMapState(world, input, frame)
  for (let j = 0; j < st.n; j++) renderWorldMapPass1Row(st, j)
  if (st.groundMode || st.o.shade) {
    for (let j = 0; j < st.n; j++) renderWorldMapPass2Row(st, j)
  }
  return st.out
}

/**
 * Asynchronous time-sliced variant of {@link renderWorldMap} yielding every `budgetMs` (`12 ms`)
 * so large minimaps never block the browser main thread.
 */
export async function renderWorldMapAsync(
  world: World,
  input: Partial<MapOptions> = {},
  frame: LocalFrame = world.frame,
  asyncOpts: { budgetMs?: number; onProgress?: (fraction: number, detail: string) => void } = {}
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const st = initWorldMapState(world, input, frame)
  const budgetMs = Math.max(4, asyncOpts.budgetMs ?? 12)
  const twoPass = st.groundMode || st.o.shade
  const yieldTick = () =>
    typeof setTimeout === 'function' ? new Promise<void>((resolve) => setTimeout(resolve, 0)) : Promise.resolve()
  let sliceStart = performance.now()
  for (let j = 0; j < st.n; j++) {
    renderWorldMapPass1Row(st, j)
    if (performance.now() - sliceStart >= budgetMs && j + 1 < st.n) {
      const f = (j + 1) / Math.max(1, st.n)
      asyncOpts.onProgress?.(twoPass ? f * 0.5 : f, 'Rendering regional terrain map…')
      await yieldTick()
      sliceStart = performance.now()
    }
  }
  if (twoPass) {
    for (let j = 0; j < st.n; j++) {
      renderWorldMapPass2Row(st, j)
      if (performance.now() - sliceStart >= budgetMs && j + 1 < st.n) {
        const f = (j + 1) / Math.max(1, st.n)
        asyncOpts.onProgress?.(0.5 + f * 0.5, 'Shading regional terrain map…')
        await yieldTick()
        sliceStart = performance.now()
      }
    }
  }
  asyncOpts.onProgress?.(1, 'Regional map ready…')
  return st.out
}
