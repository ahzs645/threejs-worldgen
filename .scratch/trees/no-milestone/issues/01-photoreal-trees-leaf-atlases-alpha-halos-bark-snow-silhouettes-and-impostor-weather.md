# 01: Fix leaf alpha halos, upgrade species leaf atlases, crown density, bark, snow, silhouettes, branch collars & impostor weather

**What to build:** Remove grey/white `alphaTest` fringes on tree silhouettes (`packages/trees/src/materials.ts:364`), upgrade `drawLeafImage` (`leaf-texture.ts`) to `512×512` species-specific foliage sprays + normal/thickness maps with edge RGB dilation, boost broadleaf crown fullness (`species.ts`, `leaves.ts`), sharpen bark fissures + basal moss, localize sparkly snow onto upper leaf ridges, fix `applyImpostorWeather()` Swiss-cheese alpha cutouts (`materials.ts`) and bump default impostor `size` to `1024` (`layers.ts`), refine artificial crown silhouettes (`jungleEmergent`, `baobab`, `pine`, `redwood`) in `species.ts` / `space-colonization.ts`, and add flared trunk-to-limb branch collars (`tree.ts`).

**Priority:** P1
**Photorealism Audit:** `threejs-trees` & `weathering-plane` (`scatter.ts`: 5.2/10; `weathering-plane.png`: 6.0/10)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately; Wave 2 `scatter #81` handles `packages/scatter/src/impostor.ts` & `example/scatter/vanilla/scatter.ts`).
**Status:** resolved

- [x] Tree silhouettes against bright water/sky (`weathering-plane.png`, `scatter.png`) have zero white/light-grey border halo fringes (`dilate` border RGB into transparent texels + `alphaToCoverage` / crisp mip-preserving cutoff)
- [x] `leaf-texture.ts` generates `512×512` species-differentiated leaf sprays (lobed oak/maple, dense birch/beech, layered conifer boughs) with companion normal + roughness/thickness maps; `createLeafMaterial` blends per-leaf normals, spherical crown normals & warm yellow-green SSS; `createBarkMaterial` adds sharper fissured relief + basal moss
- [x] `weathered()` localizes clumped, sparkling snow onto upper card ridges instead of turning whole leaf cards flat white; `applyImpostorWeather()` modulates coverage smoothly instead of binary `s.mask` Swiss-cheese holes; default `layers.ts` impostor size defaults to `1024`
- [x] Broadleaf crowns (`birch`, `oak`, `beech`) gain fuller canopy density, while `jungleEmergent`, `baobab`, `pine`, and `redwood` show organic multi-tiered silhouettes with flared trunk-to-limb branch collars; `packages/trees` tests & `check:options` pass

## Owned Files (Disjoint Scope)
*Consolidated from old `trees #01` + `trees #02` + `packages/trees/src/{layers,materials}.ts` portions of old `scatter #82`. Do not edit `packages/scatter/**` or `example/scatter/**` (handled in Wave 2 `scatter #81`).*
- `packages/trees/src/leaf-texture.ts`
- `packages/trees/src/materials.ts`
- `packages/trees/src/layers.ts`
- `packages/trees/src/species.ts`
- `packages/trees/src/leaves.ts`
- `packages/trees/src/space-colonization.ts`
- `packages/trees/src/tree.ts`
- `packages/trees/test/trees.test.ts`

## Visual Defects / Root Cause
- **Leaf alpha halos & binary impostor burn (`materials.ts:364`, `leaf-texture.ts`):** Transparent padding carries light background RGB into mipmaps causing grey halo borders over lake reflections under `alphaTest = 0.5`; every broadleaf species shares one 256px 8-leaflet greyscale SDF; `applyImpostorWeather()` applies hard alpha thresholding on linearly filtered `s.mask`, burning horizon trees into Swiss-cheese dots; `layers.ts` defaults impostor size to `512`.
- **Uniform foliage, blurry bark & artificial silhouettes (`species.ts`, `leaves.ts`, `space-colonization.ts`, `tree.ts`):** `birch` crowns are sparse, snow turns whole cards flat white, `jungleEmergent`/`baobab`/`pine`/`redwood` read as overly symmetric primitives, and child branches lack flared collars.

## Implementation
- `packages/trees/src/leaf-texture.ts`: Expand to `512×512` species-morphological sprays + companion normal/thickness maps; dilate opaque leaf RGB cleanly outward into `alpha === 0` pixels.
- `packages/trees/src/materials.ts` & `layers.ts`: Enable `alphaToCoverage` (or clean dilated cutoff), blend per-leaf normals + warm chlorophyll SSS, sharpen bark fissures + moss base, restrict snow accumulation to upper card ridges + granular sparkle, replace binary `s.mask` cutouts in `applyImpostorWeather` with coverage-preserving alpha modulation, and set default impostor `size` to `1024`.
- `packages/trees/src/species.ts`, `leaves.ts`, `space-colonization.ts`, `tree.ts`: Raise leaf fullness (`birch`/`oak`/`beech`), tune asymmetric crown envelopes/sub-canopy tiers/twig taper (`jungleEmergent`/`baobab`/`pine`/`redwood`), and add flared branch-collar vertex weighting where child tubes meet parent stems.

## Related
- scatter #80, scatter #81 (Wave 2 impostor bake/sampler upgrade)

## Comments

- **2026-12-08** — Reconciled against working tree: leaf atlases default to 512 px species sprays with normal/surface maps and RGB edge dilation (`leaf-texture.ts:918,1060,1120`), leaf material uses alphaToCoverage + crown-normal blend + backlit SSS (`materials.ts:488-529`), bark has fissures + basal moss (`:333-396`), snow is ridge-localized (`weathered`, `:179-196`), `applyImpostorWeather` modulates alpha smoothly (`:628-665`), impostors bake at 1024 (`layers.ts:166`), and tree.ts adds flared branch collars (`:216-224`). Tests `trees.test.ts:334,394,414` pass (26/26) with `check:options`, and the scatter capture shows clean conifer silhouettes against the sky.
