// forest-light-v1. One presentation environment per worker, shared by live
// tiles, the permanent scene and final renders. No instance data is rewritten.
import { Vector3 } from 'three/webgpu'
import { uniform } from 'three/tsl'

type Palette = { litter: number; moss: number; cut: number }
export type ForestLight = { canopyEV: number; groundEV: number; floor: Palette | null }

export function readForestLight(input: unknown): ForestLight {
  const value = input as Partial<ForestLight> | undefined
  const stops = (v?: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(2, Math.max(-2, v)) : 0)
  const f = value?.floor
  const floor =
    f && [f.litter, f.moss, f.cut].every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffffff)
      ? { litter: f.litter, moss: f.moss, cut: f.cut }
      : null
  return { canopyEV: stops(value?.canopyEV), groundEV: stops(value?.groundEV), floor }
}

export const canopyGain = uniform(1),
  groundGain = uniform(1),
  floorMix = uniform(0)
export const litterRGB = uniform(new Vector3()),
  mossRGB = uniform(new Vector3()),
  cutRGB = uniform(new Vector3())
export function applyForestLight(input: unknown): ForestLight {
  const light = readForestLight(input)
  canopyGain.value = 2 ** light.canopyEV
  groundGain.value = 2 ** light.groundEV
  const f = light.floor
  floorMix.value = f ? 1 : 0
  if (f) {
    const set = (v: Vector3, rgb: number) => {
      const linear = (n: number) => ((n & 255) / 255) ** 2.2
      v.set(linear(rgb >> 16), linear(rgb >> 8), linear(rgb))
    }
    set(litterRGB.value, f.litter)
    set(mossRGB.value, f.moss)
    set(cutRGB.value, f.cut)
  }
  return light
}
