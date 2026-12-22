# 02: Implement missing world.html combined multi-package showcase demo

**What to build:** Create the missing `example/world.html` and `example/worldgen/vanilla/world.ts` referenced by `example/demos.html:62` composing `WorldTerrain`, `Sky`, `threejs-water`, `Scatter`/`Trees`/`Grass`, `Fauna`, and `Weather` on a single shared seed with `AgXToneMapping` and camera showcase presets (`example/demos.html` card activation runs in Wave 2 `common #29`).

**Priority:** P0
**Photorealism Audit:** `threejs-worldgen` (`demos.html` / `world.html`: 3.5/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately; `common #29` activates the `demos.html` card once this lands).
**Status:** done

- [x] `example/world.html` renders a working, chrome-clean combined showcase composing terrain, ocean/rivers, atmosphere/clouds, scattered trees/grass, fauna, and live weather from a single seed with `AgXToneMapping`
- [x] Camera showcase presets showcase coastal vista, forest valley, river bank, and orbital panorama smoothly without streaming stalls
- [x] Workspace build, `check:options`, and headless browser verification pass on `example/world.html` with zero console errors

## Owned Files (Disjoint Scope)
*`example/demos.html` card activation & thumbnail wiring are owned exclusively by Wave 2 `common #29`.*
- `example/world.html` (new)
- `example/worldgen/vanilla/world.ts` (new)

## Visual Defects / Root Cause
- `example/demos.html:62` lists `threejs-worldgen` pointing to `world.html` with `thumb: null`, while `example/world.html` does not exist yet on disk (leaving the flagship multi-package showcase absent).

## Implementation
- `example/world.html` & `example/worldgen/vanilla/world.ts`: Compose `World` (`earthLike` or temperate region), `WorldTerrain`, `Sky` / `WeatherAtmosphere` + `WeatherClouds`, `Ocean` + `Rivers`, `Scatter` + `Trees` + `Grass`, `Fauna`, and `Rain`/`Lightning` on one seed with `AgXToneMapping` and showcase view presets.

## Related
- #29, common #29 (Wave 2 `demos.html` wiring), worldgen #01, biomes #09
