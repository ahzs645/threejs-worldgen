import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fresnel,
  reflectionDirection,
  screenEdgeFade,
  screenReflectionWeight,
  shallowReflectionWeight,
  surfaceHitWeight
} from '../src/material.ts'

test('fresnel: reflectivity head-on, 1 at grazing, monotonic in between', () => {
  assert.equal(fresnel(1, 0.02), 0.02, 'looking straight down gives F0')
  assert.equal(fresnel(0, 0.02), 1, 'grazing incidence is a perfect mirror')
  assert.ok(Math.abs(fresnel(0.5, 0.02) - 0.050625) < 1e-12, 'Schlick at 60° off normal')
  assert.equal(fresnel(-1, 0.02), 1, 'clamped below 0')
  assert.equal(fresnel(2, 0.02), 0.02, 'clamped above 1')

  let previous = 1
  for (let i = 0; i <= 100; i++) {
    const f = fresnel(i / 100, 0.02)
    assert.ok(f <= previous + 1e-12, `Fresnel must not rise with N·V (at ${i / 100})`)
    previous = f
  }
  const water = fresnel(0.1, 0.02)
  assert.ok(water > 0.5 && water < 1, 'near-grazing water reflects most of what it sees')
})

test('screen reflection weight: sharp on calm water, environment on rough water', () => {
  assert.equal(screenReflectionWeight(0.06), 1, 'the default calm surface traces the full reflection')
  assert.equal(screenReflectionWeight(0.02), 1, 'mirror-calm')
  assert.equal(screenReflectionWeight(0.45), 0, 'rough water is all environment')
  assert.equal(screenReflectionWeight(1), 0, 'clamped at 0 above the threshold')

  const mid = screenReflectionWeight(0.2)
  assert.ok(mid > 0 && mid < 1, 'transitions between the two')
  let previous = 1
  for (let i = 0; i <= 100; i++) {
    const w = screenReflectionWeight(i / 100)
    assert.ok(w <= previous + 1e-12, `weight must not rise with roughness (at ${i / 100})`)
    assert.ok(w >= 0 && w <= 1)
    previous = w
  }
})

test('screen edge fade: full inside the frame, 0 at and beyond its border', () => {
  assert.equal(screenEdgeFade(0.5, 0.5), 1, 'the middle of the frame is untouched')
  assert.equal(screenEdgeFade(0, 0.5), 0, 'left border')
  assert.equal(screenEdgeFade(1, 0.5), 0, 'right border')
  assert.equal(screenEdgeFade(0.5, 0), 0, 'bottom border')
  assert.equal(screenEdgeFade(0.5, 1), 0, 'top border')
  assert.equal(screenEdgeFade(-0.2, 0.5), 0, 'outside the frame')
  assert.ok(Math.abs(screenEdgeFade(0.04, 0.5) - 0.5) < 1e-12, 'halfway through the default 0.08 band')
  assert.ok(Math.abs(screenEdgeFade(0.5, 0.02, 0.08) - 0.15625) < 1e-12, 'quarter of the way through')

  let previous = 0
  for (let i = 0; i <= 50; i++) {
    const f = screenEdgeFade(i / 100, 0.5)
    assert.ok(f >= previous - 1e-12, 'fade grows towards the middle')
    previous = f
  }
})

test('fallback selection: a hit at the frame edge or on rough water reads the environment', () => {
  // What the shader does: traced = hit ? screenEdgeFade(hitUv) : 0, then × (1 − rough fade).
  const weight = (hit: boolean, u: number, v: number, roughness: number) =>
    (hit ? screenEdgeFade(u, v) : 0) * screenReflectionWeight(roughness)

  assert.equal(weight(true, 0.5, 0.5, 0.06), 1, 'a calm hit in the frame is fully traced')
  assert.equal(weight(false, 0.5, 0.5, 0.06), 0, 'a miss is fully environment')
  assert.equal(weight(true, 0, 0.5, 0.06), 0, 'a hit on the border is environment')
  assert.equal(weight(true, 0.5, 0.5, 0.6), 0, 'a hit on rough water is environment')
  assert.ok(weight(true, 0.52, 0.5, 0.06) > 0.9, 'just inside the border still traces')
  assert.ok(weight(true, 0.5, 0.5, 0.2) > 0.5, 'slightly rough water still traces mostly')
})

test('reflection direction: grazing back-slopes trace just above the horizon, as the sky lookup does', () => {
  const up = [0, 1, 0] as const
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const ray = (rise: number) => {
    const l = Math.hypot(1, rise)
    return [1 / l, rise / l, 0] as const
  }

  const steep = ray(0.4)
  const kept = reflectionDirection(steep, up)
  assert.ok(Math.hypot(kept[0] - steep[0], kept[1] - steep[1]) < 1e-12, 'a ray clearly above the horizon is unchanged')
  for (const rise of [0.02, 0, -0.05, -0.3]) {
    const d = reflectionDirection(ray(rise), up)
    assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-12, 'unit length')
    assert.ok(dot(d, up) > 0.02, `R·U ${rise}: marched above the horizon, never into the bed`)
  }
  // Continuous across the lift threshold, so the trace never pops against the sky fallback.
  const a = reflectionDirection(ray(0.0301), up)
  const b = reflectionDirection(ray(0.0299), up)
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-3)
})

test('surface hit weight: hits above the reflecting point trace, sub-surface ones fall back', () => {
  // A grazing ray lifted to the horizon meets a hull 5 m away ~0.15 m above the water: a reflection.
  assert.ok(surfaceHitWeight(5 * 0.03) > 0.99, 'a hull hit near the waterline is fully traced')
  assert.equal(surfaceHitWeight(1.2), 1, 'well above the surface')
  assert.equal(surfaceHitWeight(0), 0, 'level with the reflecting point')
  assert.equal(surfaceHitWeight(-0.3), 0, 'the bed seen through the water is not a reflection')
  let previous = 0
  for (let i = -10; i <= 20; i++) {
    const w = surfaceHitWeight(i / 100)
    assert.ok(w >= previous - 1e-12 && w >= 0 && w <= 1, 'rises with height')
    previous = w
  }
})

test('shallow reflection weight: a shallow bed fades the trace, a submerged wall does not', () => {
  // Next to a hull the point behind the water is the hull wall a few centimetres down and the hit is its
  // mirror image straight above it (rise ≈ 1): the trace must reach the waterline. A hit on a bank or bed
  // lies off to the side of the point behind (rise ≈ 0.1–0.3) and fades out in shallow water, as before.
  for (const depth of [0, 0.03, 0.1, 0.3]) {
    assert.equal(shallowReflectionWeight(depth, 1), 1, `hull wall ${depth} m down: fully traced`)
    assert.equal(shallowReflectionWeight(depth, 0.92), 1, `wall hit deflected sideways by a ripple: traced`)
  }
  assert.equal(shallowReflectionWeight(0.05, 0.15), 0, 'sandbar 5 cm down: sky only')
  assert.equal(shallowReflectionWeight(0.05, 0.5), 0, 'a steep bank is still a bank')
  assert.equal(shallowReflectionWeight(0.6, 0.15), 1, 'bed 0.6 m down: fully traced')
  let previous = 0
  for (let i = 0; i <= 60; i++) {
    const w = shallowReflectionWeight(i / 100, 0.15)
    assert.ok(w >= previous - 1e-12 && w >= 0 && w <= 1, 'rises with depth over a bed')
    previous = w
  }
  previous = 0
  for (let i = -100; i <= 100; i++) {
    const w = shallowReflectionWeight(0.05, i / 100)
    assert.ok(w >= previous - 1e-12 && w >= 0 && w <= 1, 'rises as the hit moves from beside to above the point')
    previous = w
  }
})
