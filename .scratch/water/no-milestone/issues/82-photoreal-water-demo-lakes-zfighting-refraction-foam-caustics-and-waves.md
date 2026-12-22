# 82: Upgrade water demo to Sky/earthLike/WorldTerrain, fix Lakes Z-fighting & coastal striping, and add lacy foam, caustics & hairline fix

**What to build:** Upgrade `example/water/vanilla/water.ts` from flat `#9cc4e4` backdrop, `ACESFilmicToneMapping`, null IBL reflections, and a coarse square slab to `AgXToneMapping`, physical `Sky` / `WeatherAtmosphere`, `earthLike` planet maps, live sky IBL, and `WorldTerrain`; eliminate `Lakes` basin Z-fighting confetti and shallow coastal refraction striping; and upgrade shore foam, storm whitecaps, seabed caustics, and capillary wave variation while fixing the 1 px diagonal ocean sunglint hairline in `packages/water/`.

**Priority:** P0
**Photorealism Audit:** `threejs-water` (`example/water/vanilla/water.ts`: 4.0/10 standalone demo vs 7.5/10 in integrated biomes; `planet-coast`: 6.5/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** done

- [x] `water.html?planet` renders black space, tight Rayleigh limb, clouds, and `earthLike` continents/bathymetry (no flat baby-blue `#9cc4e4` backdrop), and `storm` preset synchronizes overcast dark clouds, wind waves, and dim diffuse lighting
- [x] Flat/coastal views pass live sky PMREM `environment` to `Ocean`, `Rivers`, and `Lakes`, with `WorldTerrain` (or smooth noise-blended coastal geometry) replacing sharp 90° square table-edge cutoffs
- [x] Hydrology lakes in `water.html` render contiguous translucent water with zero white/green scanline Z-fighting against the bed (verified by unit test on interior lake basin clearance below `lake.level`)
- [x] Close-up coastal water (`terrain.html?view=coast`) renders smooth turquoise depth absorption gradients with zero coarse foreground pixel blocks, diagonal cyan zebra striping, or bottom-right 1 px diagonal sunglint hairline
- [x] Shoreline foam (`material.ts:945-955`) uses a cellular lacy pattern dropping cleanly to `0` alpha in gaps; storm whitecaps elongate along `u.detailDirection`; shallow beds show animated Voronoi caustics + wet sand darkening; and open water adds capillary detail breaking periodic Gerstner stripes while passing `foam.test.ts` and `shoreline.test.ts`

## Owned Files (Disjoint Scope)
*Consolidated from old `water #82`, `water #83`, `water #84`, plus `packages/water/src/material.ts` sunglint hairline check from old `biomes #84` (`example/biomes/vanilla/terrain.ts` `WaterPrepass` budget moved to `biomes #84`).*
- `example/water/vanilla/water.ts`
- `packages/water/src/material.ts`
- `packages/water/src/lakes.ts`
- `packages/water/src/hydrology.ts`
- `packages/water/src/waves.ts`
- `packages/water/test/foam.test.ts`
- `packages/water/test/hydrology.test.ts`
- `packages/water/test/shoreline.test.ts`

## Visual Defects / Root Cause
- **Dated standalone demo (`example/water/vanilla/water.ts:30-63, 230-276`):** Uses `ACESFilmicToneMapping`, flat `#9cc4e4` `scene.background` (even in `?planet` mode), hard `if/else` vertex colors on a coarse `192×192` square mesh with sharp table-edge cutoffs, and `environment: null` for `Ocean`/`Rivers`/`Lakes`.
- **Lake Z-fighting (`lakes.jpg`):** `packages/water/src/lakes.ts:305-360` and `example/water/vanilla/water.ts:339-373` generate dilated flat `8 m` lake quads that collide and coplanar-fight with `8.33 m` terrain triangles above `lake.level`.
- **Shallow coastal striping & glint hairline (`planet-coast.png`):** `packages/water/src/material.ts:885-907` samples half-res `WaterPrepass` `viewportSharedTexture(refractedUv)` without vertical depth tapering in ultra-shallow `< 1.5 m` zones, producing blocky surf and diagonal cyan stripes; occasional 1 px diagonal sunglint hairline appears in bottom-right ocean highlights.
- **Opaque ribbon foam, dot whitecaps & periodic Gerstner bands:** `material.ts:948` clamps shore foam alpha at `>= 0.55`; `:721` breaks whitecaps with isotropic low-frequency noise; `waves.ts:5` (`count = 12`) forms visible parallel horizon stripes.

## Implementation
- `example/water/vanilla/water.ts`: Switch to `AgXToneMapping`; integrate `Sky` + live PMREM `environment` passed into `Ocean`/`Rivers`/`Lakes` for flat/coastal scenes; integrate `earthLike` + `bakePlanetMaps` + `WeatherAtmosphere` + `WeatherClouds` for `?planet`; replace coarse `buildTerrain` / `buildPlanet` with `WorldTerrain` (or smooth textured/noise-blended coastal geometry); wire `storm` preset to darken sky/clouds alongside waves and whitecaps.
- `packages/water/src/lakes.ts` & `hydrology.ts`: Depress interior lakebed terrain modifiers slightly below `lake.level` (`>= 0.15 m` clearance in basin interior) and prevent dilated lake quads from extending onto rising dry banks above `lake.level + 0.05`.
- `packages/water/src/material.ts`: Taper `refraction` offset & `vWaveH` jitter smoothly toward zero as vertical `depth -> 0` (`smoothstep(0.05, 1.2, depth)`); fix any radial/ring sunglint seam causing a 1 px diagonal hairline; build a 2-octave lacy cellular shore foam web allowing `0` coverage in gaps; warp storm `whitecap` breakup anisotropically along `u.detailDirection`; project dual-layer scrolling Voronoi caustics into `behind` (`exp(-depth * ...) * sunUp`) + wet-sand bank darkening; add a 3rd high-frequency capillary ripple cascade.
- `packages/water/src/waves.ts`: Tune default directional spread / wavelength spacing (preserving determinism & wave tests) to break periodic moiré striping.

## Related
- #81, common #01, common #04, common #22, biomes #84
