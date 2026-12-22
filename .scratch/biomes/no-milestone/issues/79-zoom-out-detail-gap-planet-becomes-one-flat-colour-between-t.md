# 79: Zoom-out detail gap: planet becomes one flat colour between terrain patch and visible atmosphere

**What to build:** When zooming out, the skybox becomes extremely low-detail for a brief moment while the Earth still fills the screen, before the atmosphere is visible.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#51](https://github.com/AskAlice/threejs-worldgen/issues/51)
- State: OPEN
- Milestone: none
- Labels: bug, ready-for-agent, story, project:threejs-worldgen, package:biomes, package:sky
- Packages: biomes, sky
- Opened: 2026-10-13

## Request

When zooming out, the skybox becomes extremely low-detail for a brief moment while the Earth still fills the screen, before the atmosphere is visible.

## Cause

* In the sky demo, the only terrain is a 6 km sine-hill patch.
* Past it, the planet surface comes from the sky shader's fallback (`skyColorNode`, `hitsGround` branch in sky `atmosphere.ts`): one flat `groundColor` uniform with Lambert lighting.
* At mid altitudes (roughly 10–300 km) the patch no longer covers the view and the limb isn't visible yet, so the whole screen is a single flat colour.

## Root causes found (2026-12-08)

Captured the full zoom-out before changing shading (sky demo dolly 2 m → 1,000 km; terrain demo 2 m → 1,000 km).

* **Sky demo, 10–30 km:** the scene `FogExp2` (`fogDensity` × `hazeFade`) only fades with camera *altitude*. A dolly-out stays 0.5–5 km up, so the ground-view haze (50 % at ~3.8 km) painted the whole frame pale blue. Filed as sky #02.
* **Sky `'local'` frame:** the atmosphere planet was centred under the camera (`cameraToPlanet = [0, R + y, 0]`), not under the render origin. Off-axis zoom drew a second planet ball with a wrong limb and wrong haze.
* **Sky fallback:** one flat `groundColor`. The sky demo had no planet-map bake, so seas were black from orbit and land was camo.
* **Terrain material, 1–5 km:** the far octaves (2.4 km / 760 m / 240 m) were gated by the `farBand` distance cross-fade (1.3–5.9 km at `detailDistance` 420). The mid octaves had already passed Nyquist, so this band had neither. The far modulation was also only ±4 % (octave sum σ ≈ 0.14), and the vertex colour is one biome mix. The result was one flat tan from 1 to 30 km.

## Fix (landed)

1. **Sky package:**
   * `Sky.setGroundMap(texture | null)` is the planet albedo input for the `hitsGround` fallback. It is equirect, +Y north, lon 0 on +Z, with explicit LOD from `fwidth`.
   * On a sphere World in a `'local'` frame, the ground is sampled in the World's body frame (`localToBody`). The atmosphere planet stays R below the render origin (`observe(..., curved)`), so terrain and atmosphere share one planet.
   * Not built: the procedural default (seeded continents with no host map). Hosts pass `createPlanetTextures(bakePlanetMaps(world)).albedoMap`; open a ticket if a map-less host needs it.
2. **Terrain material:**
   * Kilometre-scale ground cover from the raw far octaves. Each octave still fades at its own Nyquist footprint. It is no longer distance-gated, so 1–5 km gets it.
   * ±25 % albedo at 1σ, between drier ground and darker-greener cover.
   * The same factor rides on the orbital map past `planetBlend`, so the patches carry on.
   * Macro hand-off: the planet albedo becomes the soil base once a pixel covers a few metres (dry texels only).
3. **Sky demo:**
   * One 2048×1024 `bakePlanetMapsAsync` feeds both `terrain.setPlanetMaps` and `sky.setGroundMap`.
   * Haze clamped so the orbit target is at most ~30 % fogged.
   * The Ocean mesh fades at 10–20 km altitude, as in the terrain demo.

**Forest cover (tier T5 in `.scratch/common/research/forest-lod.md`):** not built.
* **Bake:** it slots into `packages/biomes/src/planet-maps.ts` `bakePlanetShadeRows`, right after the biome recolour step (tropicalLush / borealDark / desertBelt) and before the tonal pass. The albedo map's alpha is always 255 and unused, so it can carry a per-texel cover fraction; a third map also works.
* **Shader:** the consumer is `farCoverTint` / `farMod` in `terrain-material.ts`. A cover channel there replaces or weights the procedural `coverTone`, and the same factor already reaches the orbital map.

## Original fix plan

1. **Sky package:**
   * an optional planet albedo input (node or texture; the host can pass threejs-biomes `renderWorldMap`);
   * a procedural default with seeded continents and oceans, ice caps, biome bands, distance-gated detail octaves, ocean glint and cloud shadows;
   * aerial perspective matched so the handoff from terrain to fallback is invisible.
2. **Sky demo:** replace the sine patch with the biomes streaming planet (`World` sphere plus `WorldTerrain`), and feed the fallback a `renderWorldMap` of the same world.

## Acceptance

* Zoom from 2 m to 1,000 km+ is continuously detailed, with no flat-colour band.
* The far planet's colours match the near terrain.
* Before/after zoom sequence at 1 / 10 / 30 / 100 / 300 / 1,000 km.
* fps reported at 30 and 300 km.

<details><summary>Linear discussion (1 comment)</summary>

**Alice Knag** · 2026-10-11

2026-10-11: agent report in. **Photorealism gate: FAIL**, not committed. The sky demo also depends on the uncommitted biomes `earthLike()` from #40/260.

Done so far:
- cause confirmed (flat fallback, plus fog hiding the patch);
- new `ground.ts` with an albedo map or a procedural Earth, using fwidth-capped octaves and packed-neighbour noise that fixed the stair-stepped coasts;
- a structured-weather cloud shell (`cloud-shell.ts`) with shadows;
- the sky dome drawn last among opaque objects;
- the demo moved to an Earth-radius biomes planet with floating origin and a baked albedo;
- AgX tone mapping;
- 29/29 tests, clean typecheck.

Review against the reference photos (Artemis II; the RITCHIE balloon photo at about 30 km; an ISS photo):
- **30 km:** the frame is washed-out sky blue, with the ground invisible and a sun blob. Exposure 2.13, in-scatter too strong. 5 fps.
- **300 km:** a huge round glare disc on the ocean, blurry coast, no clouds.
- **1,000 km:** muddy and low-contrast, blurry continents, rainbow limb banding, faint clouds.

Sent back with fixes:
- auto exposure meters the ground and clamps;
- Cox–Munk GGX glint;
- crisp coasts;
- Earth albedos and contrast (ocean about 0.06, land 0.15–0.3, clouds 0.7–0.9);
- less in-scatter;
- limb banding fixed with more steps near the limb or a precomputed transmittance table;
- crisp cloud systems at about 60–70% coverage;
- the 5 fps profiled;
- every altitude re-captured.

Needs from biomes:
- an equirectangular whole-planet `renderWorldMap`;
- `earthLike()` kept exported;
- a terrain-material hook for the sky's aerial perspective and cloud shadows.

</details>

Related: #40, #13, #57, #55

---
<sub>Migrated from Linear ASK-256 · created 2026-10-11 by Alice Knag · </sub>
<!-- linear-id: ASK-256 -->

## Comments

- **2026-12-08** — Reconciled against working tree: the sky demo now uses a biomes globe world + streaming WorldTerrain instead of the sine patch (example/sky/vanilla/sky.ts:20, :63). The sky fallback is still a flat `groundColor` uniform with Lambert lighting (packages/sky/src/atmosphere.ts:82, :425-439) with no albedo input or procedural Earth (no ground.ts/cloud-shell.ts in packages/sky/src); landing/media/sky/orbit.jpg still shows blotchy flat ground. The albedo input, continuous 1–1,000 km detail, colour match, zoom sequence and fps numbers remain.
- **2026-12-08** — Resolved.
  - Before/after zoom sequences (2 m, 1, 10, 30, 100, 300, 1,000 km), sky demo:
    - **10 km:** clear coast, lakes and ridges. The white in the default frame is the camera at 2.3 km inside the cumulus deck (cover 1.0 at the camera); it is not a render gap.
    - **30 km and up:** one coherent planet with continents, lakes, clouds and limb. Before: fog wash and a second camo ball.
  - Terrain demo: 1/3/10 km land std rises from ≈1.7 to visible dry/lush patches; 30 km+ unchanged in framing.
  - **Colours:** terrain and sky fallback sample the same bake.
  - **fps:** the machine was heavily contended (load average 24–84 from other jobs), so absolute fps swung 4–60 on unchanged frames. Raw readings:
    - WebGPU sky dolly: 30 km 17–25 fps, 300 km 17–55 fps.
    - `?webgl`: terrain 45 fps; sky ground view 34–37 fps (one run 23.9).
  - **A/B in one page** (my additions toggled off/on, interleaved):
    - 30 km: 17.4 vs 17.4 fps. 300 km: on 55/18 vs off 28/24 fps.
    - Far-noise gate in the WebGL ground view: new 37.5/34.8/34.8 vs old 34.9/35.5/33.8 fps.
    - No measurable cost. Re-check absolute ≥60 fps on an idle machine.
  - Tests: sky + biomes 100/100. New tests cover the observer curved-frame centre and `Sky.setGroundMap` / body frame.

