# 03: `StateField.updateFromWeather` runs 3–4× over its time budget

**Status:** resolved
**Blocked by:** None (can start immediately).

Found while fixing [worldgen 03](../../../worldgen/no-milestone/issues/03-world-demo-weather-realism-snow-edge-and-rain-under-blue-sky.md).
`updateFromWeather(weather, time, budget)` only checks the budget after a whole row. A row is `resolution` texels ×
`surface.samples` history samples of `Weather.at`. The world page calls it with `budget = 1` ms on a 128² field
(12 samples), so a row is ~1,500 weather samples. Measured on `world.html?view=forest&weather=snow` (headless
WebGPU, 180-frame mean): 3.2–3.9 ms of main-thread time per frame, with the sky's cloud source and with the
weather's own cover alike. On `weather=storm`, `Precipitation.update` adds another 2.4–2.7 ms per frame (storm
evaluation at the camera).

- [x] `updateFromWeather` stays within ~1.5× its `budget` per call (check the budget inside the row, or split rows)
- [x] Storm-preset `Precipitation.update` cost found and reduced, or recorded why it is inherent
- [x] Re-measure both on the world page; a full field pass still completes within a few seconds

## Comments

- **2026-12-08** — Filed from worldgen 03 (timings from wrapping the calls in the page for 180 frames).
- **2026-12-08** — Fixed. Two causes, both found by wrapping the calls in the page (`world.html?view=forest`, headless,
  600 frames, the same harness as above).
  - `StateField.updateFromWeather` (`state-field.ts`) checked its budget only after a whole row (128 texels × 12
    samples). It now walks a texel cursor and checks the budget after each texel. The climate rows still load ±2 rows
    ahead at a row start. Test: `states.test.ts` "checks its budget inside a row" uses a slow weather (0.2 ms per
    texel, budget 1 ms). Before the fix it took 32 texels per call; now it takes ≤ 8, and every texel is still written
    exactly once.
  - Storm `Precipitation.update`: the world page drove the drops with the sky's time-lapse clock (`dayLength: 600`,
    144× real time). Every splash outlived its lifetime each frame and respawned, which is 450 `World.sampleAt` calls
    per frame (3.3 ms). `update(time, animationTime = time)` now takes a separate animation clock; weather lookups stay
    on `time`. The world page passes real seconds. So do the two other callers with a sped-up clock: the weathering
    sandbox (`clock.scale` 60; 60.3 fps after, no errors) and the React `<Precipitation>` (`<Weather timeScale>`). Test: `precipitation.test.ts` "update animates by its own clock".
    A 2.4 s-per-frame weather clock with a real-time animation clock now samples the ground < 4× per splash over 60
    frames, against 42,000 samples for 700 splashes before.
  - Measured (WebGPU unless noted; 1 ms budget; 128² field):

    | Case | `updateFromWeather` per call | `Precipitation.update` | fps |
    | --- | --- | --- | --- |
    | storm, before | mean 3.38–3.54, p95 4.4–5.3 ms | 3.21–3.43 ms | 23–27 |
    | storm, after | mean 1.13, p50 1.1, p95 1.3, max 2.2 ms | 0.25 ms (27 `sampleAt` per frame) | 49 |
    | storm, WebGL2, after | mean 1.12, p50 1.1, p95 1.2, max 2.0 ms | 0.22 ms | 53.5 |
    | snow, after | mean 1.15–1.16, p50 1.1, p95 1.7–1.8, max 2.5 ms | 0.03 ms | 51.6 (15 while another agent held the GPU at 100%) |

  - The overshoot past the budget is now bounded by one texel (12 weather samples) plus the frame's main-thread
    jitter (load average ~24). A full field pass takes 159–300 calls, about 3–6 s at 50 fps (before: 95–128 calls).
    The ≥ 30 fps target on `weather=storm` holds on both backends.
