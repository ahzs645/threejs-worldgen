# 01: Fix city spire degenerate normals, oblique facade stippling, panel aliasing & add PBR bumps, interior depth and rooftop/plaza detail

**What to build:** Fix zero-length degenerate normals on square `hip` roof spires (`L === W`, `rl = 0`) that turn church spires `#000000` black, harden `MeshBuilder.quad`/`flatNormal`, enrich church towers & rooftop mechanical details (`HVAC`, water towers, chimneys) plus commercial/downtown plaza paving (`lots.ts`), fix 1D vertical `fwidth(v)` oblique window stippling + `panel` confetti + `bond()` horizontal AA + roof glazing metalness (`0.6 -> 0.06`), and add TSL `bump()` normal relief, recessed window shadows/interior parallax depth, and wall-base contact AO across facades and roofs.

**Priority:** P0
**Photorealism Audit:** `threejs-city` (`city.ts`: 3.8/10; `city-street-zoom.png`: 5.5/10 NEEDS FIX)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately).
**Status:** done

- [x] Unit test verifies all vertex normals on `buildingGeometry()` for a square `hip` spire (`L === W`, `roofHeight = 12`) have unit length (`|n| > 0.999`) and outward upward component (`ny > 0`); `MeshBuilder.quad()` / `flatNormal()` safely handles coinciding vertices
- [x] Steep spires clamp eave overhang drop cleanly; church landmarks feature lancet/arched window styles, belfry louvers, and finial cross details; rooftop `detailGeometry` replaces plain boxes with louvered HVAC units, water tanks, and chimneys; commercial/downtown `lots.ts` feature plaza apron paving
- [x] Oblique close-up street captures (`city-street-zoom`) render continuous upper-floor window panes with zero vertical dashed stippling (`aax = max(fwidth(wuv.x), 0.003)` & `aay = max(fwidth(v), 0.003)` + area-weighted sub-pixel prefiltering), fade `panel` (`mat === 4`) seams & `bond()` horizontal joints cleanly, and set roof glazing `metalness: 0.06`
- [x] Facades and pitched roofs render screen-space `bump()` normal relief on brick mortar, stone courses, planks, panel seams, tiles/slates, and window recesses, subtle interior room depth/gradient tint, and ground-contact AO (`smoothstep(0, 1.5, v)`); `packages/city` tests pass

## Owned Files (Disjoint Scope)
*Consolidated from old `city #01`, `city #02`, and building/facade/roof/lot portions of old `city #04`. Do not edit `terrain.ts`, `road-mesh.ts`, `road-material.ts`, `population-map.ts`, `population-overlay.ts`, `example/city/vanilla/city.ts`, or `packages/city/src/index.ts` (parallel `city #02` and `city #03` run concurrently).*
- `packages/city/src/building-mesh.ts`
- `packages/city/src/mesh-builder.ts`
- `packages/city/src/landmarks.ts`
- `packages/city/src/facade-material.ts`
- `packages/city/src/shader-utils.ts`
- `packages/city/src/lots.ts`
- `packages/city/test/lots.test.ts`
- `packages/city/test/buildings-facades.test.ts` (new)

## Visual Defects / Root Cause
- **Degenerate spire quads (`city-street-zoom.png`, `landmarks.ts:209`, `building-mesh.ts:311-318`, `mesh-builder.ts:112-143`):** Square church towers (`L === W`, `rl = 0`) emit `[at(-Lo, s*Wo, eave), at(Lo, s*Wo, eave), apex, apex]`, yielding zero cross-product normal on 2 of 4 faces and hanging eaves ~1.8 m below tower top without soffits; `landmarks.ts:204,211` sets `blank: true`; `detailGeometry` (`building-mesh.ts:468-473`) emits bare boxes.
- **1D `fwidth` aliasing & unfiltered panels (`facade-material.ts:259-288,397`, `shader-utils.ts:14-24`):** `aa = fwidth(v).add(0.003)` ignores horizontal `fwidth(wuv.x)` on grazing street facades, fragmenting vertical mullions into dashed stipples; `mat === 4` panels lack `fwidth` fadeout; `bond()` checks only `fwidth(v).div(h)`; roof glazing uses `metalness: 0.6`.
- **Flat matte facades & bare commercial lots (`facade-material.ts`, `lots.ts`):** Facades/roofs lack `normalNode` bump relief, recessed window shadows/interior depth, and ground-contact AO.

## Implementation
- `packages/city/src/building-mesh.ts`, `mesh-builder.ts`, `landmarks.ts`, `lots.ts`: Emit 3-vertex triangles whenever `rl < 1e-4` in `'hip'` roofs and clamp steep eave overhang drop; harden `quad()` / `flatNormal()` via Newell's method or fallback cross `(c - a) × (d - a)`; add lancet/arched church window style, belfry louvers, and finial cross on spires; enrich rooftop `detailGeometry` (HVAC fans, water towers, chimneys) and commercial/downtown plaza paving in `lots.ts` cleanly behind existing APIs.
- `packages/city/src/facade-material.ts` & `shader-utils.ts`: Compute separable anisotropic `aax = max(fwidth(wuv.x), 0.003)` and `aay = max(fwidth(v), 0.003)`, area-average sub-pixel bay grids above `aax / bayW > 0.35`, fade `panel` seams and update `bond()` with `max(fwidth(u).div(w), fwidth(v).div(h))`, set roof glazing `metalness: 0.06`, and add procedural `bump()` normals, recessed window interior parallax/tint, and wall-base contact AO.

## Related
- city #02, city #03
