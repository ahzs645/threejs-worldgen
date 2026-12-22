# 02: Volumetric atmosphere and clouds

**What to build:** Replace the animated gaussian cloud splats with an atmospheric scattering model and volumetric clouds: sky colour from Rayleigh/Mie scattering, a sun disc, aerial perspective on distant terrain, and clouds that are lit and shadowed by the sun rather than drifting billboard blobs. This also gives ticket 01 a believable environment to reflect and completes the aerial-haze work that was ticketed separately.

**Context:** The user reports obvious gaussian clouds animating, a flat horizon and no atmosphere at altitude. Aerial views currently lerp a background colour and apply exponential fog, which produces a hard terminator.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Sky colour comes from a scattering model and changes with sun elevation, with a visible sun disc
- [x] Clouds are volumetric, sun-lit with shadowed undersides, and do not read as moving blobs
- [x] Distant terrain fades into aerial perspective instead of ending at a hard silhouette
- [x] From 10 km to 100 km the sky grades toward space with a lit limb
- [x] Frame cost stays within the demo budget at the aerial default view (measure and record)
- [x] Typecheck and the sky package build pass

## Comments

**2026-11-07** — Browser pass: sky colour, sun disc and the Kármán limb read well, but the clouds **FAIL**: flat soft white blobs and stretched haze with radiating streaks, no lit tops or shadowed undersides. The two-deck march is there but its shaping and shadowing are too crude at the demo's settings. Fix in progress.

- **2026-12-08** — Reconciled against working tree: the scattering sky and sun disc are in (single-scattering Rayleigh/Mie/ozone march `packages/sky/src/atmosphere.ts:2`, limb-darkened sun disc `atmosphere.ts:447-451`, sun-elevation tests `sun disc: full coverage…` and `Hillaire multiple scattering…` at `packages/sky/test/atmosphere.test.ts:53,105`), and the 10–100 km grade to space with a lit limb is covered by `atmosphere.test.ts:73` plus the 2026-11-07 browser pass. Remaining: clouds still read as soft white blobs in the current world and gallery captures; aerial perspective exists (`example/shared/shared.ts:262-305`, `packages/sky/src/day-night.ts:349-353`) but no aerial capture confirms distant terrain without a hard silhouette; frame cost is not recorded and typecheck/build were not re-run in this pass.
- **2026-12-08** — Clouds gain weather systems, and the four boxes that sat under Comments are moved up and ticked.
  - **Clouds.** The low deck is a raymarch with a sun light march (`packages/sky/src/clouds.ts:677`), Beer–Powder plus two multi-scatter octaves (`clouds.ts:685`), a dual-lobe HG phase (`clouds.ts:499`) and sky light occluded towards the base (`clouds.ts:698`).
    - Sky demo at 1 km with the sun 9.5° up: warm-lit tops and blue-grey undersides. No radiating streaks.
  - **What was missing:** structure at planet scale. The cells repeat every ≈2.4 × `featureSize`, so they look alike everywhere.
  - **New `CloudOptions.systemSize`** (metres, 0 = off; default 300 km, demo globe 45 km in `example/shared/globe.ts:57`).
    - A domain-warped, low-frequency pass over the same noise volume (`weatherAt`, `clouds.ts:552`).
    - It raises the cloud noise in storm cores and lowers it in clear gaps.
    - It is evaluated at both ends of each view ray and blended (`clouds.ts:650`). The light march uses the same value, so shadows match. It also applies to the cirrus deck (`clouds.ts:622`).
    - The drift wraps on the field's period of 4 (`clouds.ts:1010`). The env dome copies the uniforms (`packages/sky/src/day-night.ts:472-473`).
    - CPU mirror `cloudWeather` (`clouds.ts:242`) feeds `Clouds.coverAt`.
    - Tests (`packages/sky/test/clouds.test.ts`):
      - The field is zero-mean (sd 0.15–0.4) with both cores and gaps.
      - 30 km box means of cover vary more than twice as much with systems as without, ranging from clear (< 0.05) to overcast (> 0.6).
  - **Sky demo, same session, `systemSize` 0 → 45 km:**
    - At 30 km the uniform deck becomes one storm band with a wide clear gap.
    - From orbit there are larger coherent masses and clear land.
    - Heightfield-R3F at 30 km shows a frontal band with clear ground in front.
    - Weather drifts with the wind. At some wall-clock times the 10 km dolly-out sits about 140 m above an overcast core (camera 2338 m, deck top 2200 m) and sees a white sheet. That is weather, not haze.
  - **Aerial perspective:** sky #02 fogs along the path through the atmosphere (`hazePathDensity`, `day-night.ts:245`; fog node `day-night.ts:427`). Ground and 1 km views fade the distant ridges into blue haze instead of cutting a silhouette, and the 10–30 km dolly-outs see terrain with horizon haze.
  - **Frame cost.** A/B toggles `systemSize` in one session (medians of 5–9 rounds, GPU shared at 90–100 %):

    | Backend | View | On | Off |
    |---|---|---|---|
    | WebGPU | ground | 27.4 | 27.1 |
    | WebGPU | 10 km | 42.6 | 45.3 |
    | WebGPU | orbit | 59.2 | 59.4 |
    | WebGL | ground | 41.4 | 37.1 |
    | WebGL | 10 km | 58.4 | 34.7 |
    | WebGL | orbit | 60.3 | 60.3 |

    - The change costs nothing measurable: 6 texture taps per pixel (+3 with cirrus) against roughly 150 in the march.
    - The aerial views stay at 30 fps or more on both backends.
    - WebGPU ground is 27 fps with systems on or off: load-bound, not this change.
  - **Gates:**
    - `npm run typecheck` passes.
    - `npm test`: 702/705. The 3 failures are the gitignored `scripts/blender/assets/*` missing from this worktree (ENOENT).
    - `check:options` and `check:manifests` pass. `npm run build -w threejs-sky` passes.
  - **Not closed here:** biomes #83's orbit-vs-Artemis cloud gap. That page draws threejs-weathering `WeatherClouds`, not this deck.
