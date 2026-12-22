# 01: Fix props unweathered terrain, night blackout & dotted cable shadows, and add PBR bumps, crosswalks & Sky backdrop

**What to build:** Sync terrain weathering (`snow`, `wetness`, `burn`) and `AgXToneMapping` in `example/props/vanilla/props.ts`, illuminate `night = 1` street scenes with warm ground light pools under streetlamps, disable dotted sub-texel shadow casting on thin catenary cables (`packages/props/src/props.ts`) and lighten cable snow (`materials.ts`), add TSL screen-space normal bumps (`bump()`) + horizontal `bond()` AA + junction crosswalks (`roads.ts`, `materials.ts`), and upgrade `props.ts` with `threejs-sky`, roadside verge greenery, blended T-junction, and ~2.5× closer hero framing.

**Priority:** P0
**Photorealism Audit:** `threejs-props` (`props.ts`: 3.4/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** done

- [x] `props.html` with `snow = 1`, `wetness = 1`, or `burn > 0` weathers the surrounding ground consistently with soil/grass/pebble micro-texture & bump alongside roads and props (no white snowy props on dry brown dirt)
- [x] `props.html` with `night = 1` renders warm pooled illumination beneath lit `street-light` placements onto wet/dry asphalt and sidewalks instead of a pitch-black void
- [x] `cables` in `packages/props/src/props.ts:252-255` keep `castShadow = false` and `segments >= 16` (zero dotted dash shadows in `rural` / `pylons`), and snow on `'cable'` surfaces attenuates cleanly (`snow * 0.25`) instead of chalk white
- [x] `RoadSurface` (`packages/props/src/roads.ts`) adds `bump()` normal relief across cobblestones, asphalt aggregate, sidewalk joints, gravel, and dirt ruts plus horizontal `fwidth` in `bond()` (`L176`) and junction crosswalk markings; `createPropMaterial` (`materials.ts`) adds `bump()` normals for wood, stone mortar, hay, concrete, metal, and dielectric `'glass'` (`metalness: 0.05`)
- [x] `example/props/vanilla/props.ts` switches to `AgXToneMapping`, integrates `threejs-sky`, blends the dirt-lane T-junction seam (`L230-240`), scatters roadside grass/trees, and moves `spots` (`street`, `gallery`, `rural`, `pylons`) ~2.5× closer; `packages/props` tests & `check:options` pass

## Owned Files (Disjoint Scope)
*Consolidated from old `props #01` + `props #02`.*
- `example/props/vanilla/props.ts`
- `packages/props/src/props.ts`
- `packages/props/src/materials.ts`
- `packages/props/src/roads.ts`
- `packages/props/test/props.test.ts`

## Visual Defects / Root Cause
- **Unweathered ground, blackout & dotted wires (`props.ts:31,61-64,248-258`, `packages/props/src/props.ts:252-255`, `materials.ts:116-161`):** Plain `MeshStandardNodeMaterial({ vertexColors: true })` lacks `applyMaterialStatesTo` and uses `ACESFilmicToneMapping`; `night = 1` drops sun (`0.02`), hemi (`0.06`), and IBL (`0.03`) while lighting only bulb voxels; `cables` cast sub-texel shadows (`0.03 m` vs `~15 cm/texel`) creating dotted ground lines and turn solid chalk white in snow.
- **Flat surfaces & barren desert backdrop (`roads.ts:176`, `materials.ts`, `props.ts:230-240`):** Neither `RoadSurface` nor `createPropMaterial` uses `normalNode` bump perturbation, `bond()` omits `fwidth(u).div(w)`, and `props.ts` stages assets in a barren flat desert (`spots` at `55–80 m`) with `#9ec4e6` backdrop and clipped dirt-road overlap.

## Implementation
- `example/props/vanilla/props.ts`: Switch to `AgXToneMapping`, apply `applyMaterialStatesTo` + soil/grass/pebble micro-texture & bump synced with `applyWeather()`, add warm pooled `PointLight`s / instanced soft additive light-pool decals under `street-light` placements scaled by `night * alive`, wire `Sky` + roadside verge grass/trees, smooth T-junction apron transition, and pull camera `spots` ~2.5× closer.
- `packages/props/src/props.ts`: Set `castShadow = false` on catenary cables and raise default `cables.segments` from `10` to `16`.
- `packages/props/src/materials.ts` & `roads.ts`: Attenuate snow on `'cable'`; add screen-space `bump()` normals across prop material tags and road surfaces, add `fwidth(u)` to `bond()`, add junction crosswalk/stop-bar options, and tune `'glass'` (`metalness: 0.05`, low roughness).

## Related
- common #30 (Wave 3 landing media recapture)
