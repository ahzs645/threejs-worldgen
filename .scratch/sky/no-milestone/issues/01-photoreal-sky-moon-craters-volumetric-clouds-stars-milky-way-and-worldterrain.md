# 01: Fix Moon crater frame & exposure, sky dithering, volumetric 3D clouds, pinpoint stars, Milky Way dust lanes, orbital lights & demo terrain

**What to build:** Transform Moon crater normals between body frame and render space in `packages/sky/src/moon.ts` with multi-scale flat-floored craters and calibrated daytime luminance; add sub-LSB triangular dithering + Hillaire multiple scattering to `atmosphere.ts` / `scattering.ts`; upgrade volumetric clouds (`clouds.ts`, `day-night.ts`) to tileable 3D Perlin-Worley cauliflower erosion, IGN/blue-noise ray jitter, dual-lobe HG + Beer-Powder lighting, and low-step IBL cloud baking; tighten starfield PSF (`stars.ts`) and add warped Milky Way dust lanes (`milky-way.ts`) + filamentary orbital night lights (`night-lights.ts`); and upgrade `example/sky/vanilla/sky.ts` from a green sine slab + grey box to `WorldTerrain` + water.

**Priority:** P0
**Photorealism Audit:** `threejs-sky` (`sky.ts`: 4.5/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately; landing screenshot recapture runs in Wave 3 `common #30`).
**Status:** done

- [x] Lunar crater bump gradients evaluate 3D tangent-plane derivatives rotated cleanly between Moon body coordinates and render space (`transpose(u.moonMatrix)`), and sunlit lunar surface peak luminance remains below white-clip threshold under `Sky` daylight exposure (crisp mare/highland & terminator relief instead of a `#ffffff` disc)
- [x] `skyColorNode` (`packages/sky/src/atmosphere.ts:373`) applies sub-LSB triangular dithering (zero concentric 8-bit sky gradient banding) plus Hillaire isotropic multiple-scattering twilight/zenith warmth shared via `scattering.ts`
- [x] Volumetric clouds (`clouds.ts`) sample a tileable `64³`/`96³` 3D Perlin-Worley `Data3DTexture` with IGN/blue-noise ray-start jitter (eliminating 24-step slicing), evaluate dual-lobe HG (`g1 ~ 0.78`, `g2 ~ -0.25`) + Beer-Powder multiple scattering, and bake a fast low-step cloud shell into `DayNight.envScene` (`day-night.ts:258`)
- [x] Night views render crisp 1–2 px pinpoint stars (`l0` cells `48 -> 96`, `autoExposure`-aware gain), filamentary domain-warped Milky Way dust lanes, and fine coastal/filament orbital city-light networks instead of 20 km blobs
- [x] `example/sky/vanilla/sky.ts` showcases `WorldTerrain` + water patch instead of the 3-sine `PlaneGeometry` (`#4d6b3a`) and grey `BoxGeometry`; `threejs-sky` tests & typecheck pass

## Owned Files (Disjoint Scope)
*Consolidated from old `sky #01`, `sky #02`, and `sky #03` (`landing/media/sky/moon.jpg` recapture handled by Wave 3 `common #30`).*
- `example/sky/vanilla/sky.ts`
- `packages/sky/src/moon.ts`
- `packages/sky/src/atmosphere.ts`
- `packages/sky/src/scattering.ts`
- `packages/sky/src/clouds.ts`
- `packages/sky/src/day-night.ts`
- `packages/sky/src/stars.ts`
- `packages/sky/src/milky-way.ts`
- `packages/sky/src/night-lights.ts`
- `packages/sky/test/atmosphere.test.ts`
- `packages/sky/test/clouds.test.ts`
- `packages/sky/test/sky.test.ts`

## Visual Defects / Root Cause
- **Moon frame & overexposure (`moon.ts:55-68`):** Samples 2D `craterGrad` (`y = 0`) in Moon body space (`nb`) and adds directly to render-space `n` without rotating via `transpose(u.moonMatrix)`; Worley F1 forms inverted cones and `~1.0–2.1` radiance + bloom clips daytime Moon to `#ffffff`.
- **Clouds & IBL (`clouds.ts:282-440`, `day-night.ts:258`):** Fixed 24-step 3-octave Perlin clouds without ray jitter produce horizontal slicing, single-lobe HG lacks Beer-Powder silver linings, and `DayNight` omits clouds from its PMREM cubemap.
- **8-bit banding, polka-dot stars, orbital blobs & toy ground (`atmosphere.ts:373`, `stars.ts:153-232`, `milky-way.ts:118-122`, `night-lights.ts:138-167`, `sky.ts:37-52`):** Undithered sky gradients band in twilight; `l0` (`cells: 48`) + `autoExposure` (`8x`) + bloom bloat stars into discs; Milky Way lacks warped dust filaments; `night-lights.ts` draws 20 km Gaussian blotches over a flat `#2c3b2e` `hitsGround` ball; `sky.ts` uses a bare sine plane and grey box.

## Implementation
- `packages/sky/src/moon.ts`: Project `u.sunDirection` into body frame with `u.moonMatrix` (or transform 3D tangent-plane gradient back via `transpose(u.moonMatrix)`), shape multi-scale Worley F1 into rimmed flat-floored craters + ray ejecta albedo, and calibrate `moonBrightness` against `Sky` luminance.
- `packages/sky/src/atmosphere.ts` & `scattering.ts`: Add screen/direction triangular sub-LSB dithering to `skyColorNode` and Hillaire isotropic multiple-scattering (`f_ms`).
- `packages/sky/src/clouds.ts` & `day-night.ts`: Bake tileable `64³`/`96³` 3D Perlin-Worley `Data3DTexture`, add IGN ray-start jitter, upgrade lighting to dual-lobe HG + Beer-Powder multi-scattering, expose cloud transmittance, and render a low-step cloud shell into `DayNight.envScene`.
- `packages/sky/src/stars.ts`, `milky-way.ts`, `night-lights.ts`: Tighten star PSF (`px * 0.35`, `l0` cells `96`, clamp bright cores, attenuate gain under night `autoExposure`), add domain-warped dark dust lanes + fine star grain to Milky Way, and sharpen orbital urban light filaments & coastal hierarchies.
- `example/sky/vanilla/sky.ts`: Replace bare sine slab and grey box with `WorldTerrain` + water patch.

## Related
- common #30 (Wave 3 landing media recapture)
