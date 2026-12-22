# 03: World demo weather realism: snow stops at a hard line, rain falls under a blue sky

**What to build:** Make the combined world demo's weather read as one weather everywhere in frame. Today the snow
preset whitens only a 1 km square around the camera focus, so distant hills stay green behind a hard line, and the
rain and storm presets drop rain on sunlit ground under a clear blue sky for at least the first ~15 s.

**Blocked by:** None (can start immediately).

**Status:** resolved

**Type:** bug

- [x] `world.html?clean&weather=snow&view=forest`: no visible snow/no-snow boundary on terrain in frame (the field
      fades out with distance, or a far-field snow term covers terrain outside the `StateField`)
- [x] `world.html?clean&weather=rain` and `weather=storm`: once rain is falling at the camera, the sky over the camera
      is overcast (clouds cover it, direct sun and hard shadows dimmed)
- [x] The HUD fps line agrees with the frame meter (or the discrepancy is explained)

## Evidence

Captured 2026-12-08 with the headless WebGPU harness at seed 7, 12–15 s settle (screenshots not committed):

- **Snow edge.** `weather=snow&view=forest`: trees and the near slope are white, the hilltop behind them is green, with a
  hard horizontal boundary between them. Cause: the demo's `StateField` is
  `new StateField({ center: [controls.target.x, controls.target.z], size: 1024, resolution: 128 })`
  (example/worldgen/vanilla/world.ts:677), so terrain more than ~512 m from the focus never receives snow. The coastal
  view hides it (sea beyond), which is why the lander uses that framing.
- **Rain under a blue sky.** `weather=rain` and `weather=storm` (coastal view): rain streaks over sunlit grass with
  crisp tree shadows under a mostly clear blue sky with a few cumulus. The presets set `fronts.coverage` 0.85–0.9
  (world.ts WEATHER_CONFIGS), but the cloud cover at the camera stays low while precipitation is already on.
- **HUD fps.** In the same runs the page's frame meter read 14–26 fps while the HUD line read `0.5`–`1.3 fps`
  (world.ts:1514-1518 computes it per loop call). Cause not investigated; may be harness-specific.

## Comments

- **2026-12-08** — Filed while capturing landing media for worldgen #29; the lander avoids these frames (snow is shown
  at the coastal view, no rain/storm stills).
- **2026-12-08** — Root causes (WebGPU, seed 7, headless harness):
  1. **Two cloud fields.** Rain came from `threejs-weathering`'s fronts while the drawn sky stayed at coverage 0.25,
     and the page synced cover only to the hidden `WeatherClouds`.
  2. **Two clocks.** The weather ran on `weatherTime` (30×); the sky and its cloud drift ran on the sky clock (600 s
     day, ~144×).
  3. **`Precipitation` and `Lightning` had no `setOrigin`.** They read the weather at the equator, so the snow preset
     rained at +8 °C at the camera.
  4. **`StateField` read 0 outside its 1 km square,** which drew the snow line.
  5. **The HUD's own fps counter** averaged in the ≥1 s stalls that the page meter drops.

  Fixes:
  - weathering: `Weather.setCloudSource(fn)` makes cover, rain, snow, storms and lightning follow an external cloud
    field. `StateField.far` (the land mean of the last pass) shades terrain beyond the field.
  - sky: `sky.cloudCover(x, y, z, time)` gives the cover the drifting clouds have at any clock time.
  - world page:
    - The source is `sky.cloudCover × coverage`, and the surface weather runs on `sky.state.time`, so wet ground and
      snow integrate the clouds that actually passed.
    - Each preset sets the sky. The wet presets use an overcast deck (coverage 1, no weather-system gaps); breezy and
      clear keep 0.25 / 0.05 cumulus, which never rains.
    - The sun is dimmed by `clouds.transmittanceAt` at the camera, eased over 1.5 s because single clouds cross in
      about a second at the time-lapse rate.
    - Rain and lightning get `setOrigin(world.frame.origin)`.
    - The HUD reads `installDemoFpsCounter()`.
    - The 30× slider now drives only the orbit view, renamed "orbit weather speed".

  Evidence, page evals once per second for 16 s after an 8 s settle:
  - `weather=rain` and `storm`: sky cover at the camera 1.0 in every sample, rain 4.1 mm/h, cloud transmittance
    0.02, sun intensity 0.15 → 0.08 (no hard shadows in the stills). `weather=breezy`: cover 0, no rain, sun 3.2.
  - Before the overcast deck, the series showed rain only in samples with cover 1.0.
  - `weather=snow&view=forest`: field snow 1.0 at 0, 50, 150, 300, 500, 700 and 1000 m along the view, and
    `field.far` snow 1.0. The still shows trees, ground and the far hill white with no boundary; it rains under the
    rain preset at +12 °C with snow 0.
  - HUD vs meter in the same frame: 37/36.9, 51/51.4, 50/49.7, 55/55.4, 46/46.4, 18/18.2.

  Cost: the sky cloud source is not slower than the weather's own cover (`StateField.updateFromWeather` 3.2 vs
  3.9 ms per frame). That overshoot of its 1 ms budget is filed as
  [weathering 03](../../../weathering/no-milestone/issues/03-statefield-update-overshoots-its-time-budget.md).

  fps (demo-shot, 4 s window after a 10 s settle; machine load average 18–165 from other agents):

  | view | fps |
  |---|---|
  | snow forest | 32.6 |
  | rain | 43.8 |
  | coastal | 47.3 |
  | orbit | 59.9 |
  | storm (three runs) | 22.1, 19.9, 39.9 |
