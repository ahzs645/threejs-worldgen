# 01: Upgrade fish material & gallery (scales, clearcoat, animated normals, IBL) and rebuild fauna ?world scene

**What to build:** Give procedural fish in `packages/fauna/` overlapping scale bump normals, wet mucus clearcoat, corneal eyes, translucent rayed fins (`fish-material.ts`, `fish-geometry.ts`), and deformed swimming normals (`common.ts:172-179`); upgrade `gallery()` in `example/fauna/vanilla/fauna.ts` with `AgXToneMapping`, underwater PMREM IBL, Beer-Lambert depth fog, caustics, and marine snow; and rebuild `worldMode()` (`fauna.ts?world`) with `threejs-sky`, `WorldTerrain` gravel/banks, `threejs-water`, fish shadow casting (`layer.ts`), underwater caustics, and terrain-clamped underwater camera bounds fixing the `fish-close.jpg` bottom black bar.

**Priority:** P0
**Photorealism Audit:** `threejs-fauna` (`fauna.ts`: 2.5/10 gallery, 1.5/10 world)
**Parallel Wave:** Wave 1 (parallel)
**Blocked by:** None (can start immediately; bird geometry/feather shader runs concurrently in `fauna #02`).
**Status:** resolved

- [x] `deformBeforeInstancing()` in `packages/fauna/src/common.ts:172-179` rotates `normalLocal` consistently using `dx/dz` derivatives of `wave + bend` so specular highlights ripple accurately as fish swim
- [x] `createFishMaterial()` evaluates overlapping procedural scale normal bumps, wet mucus `clearcoat`/`clearcoatRoughness`, operculum crease + lateral line, spherical corneal eye dome (`roughness: 0.04`), scale-warped markings, and translucent rayed fins; `DEFAULT_FISH_DETAIL` (`fish-geometry.ts`) adds clean snout/jaw/eye fidelity without breaking watertightness
- [x] `example/fauna/vanilla/fauna.ts` `gallery()` renders with `AgXToneMapping`, underwater PMREM IBL (fixing black metallic silvery fish), vertical blue-cyan Beer-Lambert fog, animated caustics, and marine snow
- [x] `fauna.html?world` replaces `#9cc4e4` backdrop, coarse `3.2 m/vert` terrain, and unlit `opacity: 0.35` water quad with `threejs-sky` + PMREM IBL + haze, PBR riverbed gravel/banks (`WorldTerrain`), refractive `threejs-water`, `shadowMap` + `castShadow` on fish schools (`layer.ts`), underwater caustics, and terrain-clamped camera bounds eliminating the `fish-close.jpg` black bottom strip; `packages/fauna` tests pass

## Owned Files (Disjoint Scope)
*Consolidated from old `fauna #01` + `fauna #02` (`landing/media/fauna/fish-close.jpg` recapture runs in Wave 3 `common #30`). Do not edit `bird-species.ts`, `birds.ts`, `fauna.test.ts`, or `packages/fauna/src/index.ts` (parallel `fauna #02` runs concurrently).*
- `example/fauna/vanilla/fauna.ts`
- `packages/fauna/src/common.ts`
- `packages/fauna/src/fish-material.ts`
- `packages/fauna/src/fish-geometry.ts`
- `packages/fauna/src/layer.ts`
- `packages/fauna/test/fish.test.ts` (new)

## Visual Defects / Root Cause
- **Plastic fish & dark un-IBL'd gallery (`fauna/hero,gallery.jpg`, `common.ts:172-179`):** `createFishMaterial` lacks scale bump, clearcoat, translucent rayed fins, and corneal eyes; `deformBeforeInstancing()` transforms `positionLocal` without rotating `normalLocal`; `fauna.ts` lacks `scene.environment` IBL for silvery fish.
- **N64 `?world` terrain/water & black bottom bar (`fauna.ts:71-154`, `layer.ts:97`, `fish-close.jpg`):** Uses flat `#9cc4e4` sky, coarse `3.2 m/vert` `buildTerrain()`, unlit `MeshBasicNodeMaterial` water (`opacity: 0.35`), disabled `castShadow`, zero underwater turbidity/caustics, and allows underwater close-up cameras to intersect terrain skirts.

## Implementation
- `packages/fauna/src/common.ts`: Transform `normalLocal` consistently inside `deformBeforeInstancing()`.
- `packages/fauna/src/fish-material.ts`, `fish-geometry.ts`, `layer.ts`: Add procedural scale bump, clearcoat, eye cornea, operculum/lateral line, translucent rayed fin shading, refined head proportions (`rings: 28, sides: 16, finColumns: 10`), and clean `castShadow` option per layer/school.
- `example/fauna/vanilla/fauna.ts`: Add `AgXToneMapping`, underwater PMREM IBL, Beer-Lambert depth fog, projected caustics, and marine snow to `gallery()`; in `worldMode()` / `buildTerrain()`, integrate `Sky` + IBL + haze, PBR `WorldTerrain` riverbed, `threejs-water`, `shadowMap` + `fish.castShadow`, underwater caustics, and safe ground clearance clamping.

## Related
- fauna #02, common #30 (Wave 3 landing recapture)

## Comments

- **2026-12-08** — Reconciled against working tree: `deformBeforeInstancing` takes a deformed normal (`common.ts:192-200`) fed by the wave+bend dx/dz shear in `fish-material.ts:155-178`; the fish material has scale bumps, operculum/lateral line, cornea dome (roughness 0.04), clearcoat, fin rays and translucent fin sheen/glow (`fish-material.ts:188-450`) and `DEFAULT_FISH_DETAIL` is 28/16/10 (`fish-geometry.ts:61`). Gallery uses AgX (`fauna.ts:50`), PMREM underwater IBL + Beer-Lambert dome (`fauna-scene.ts:72,112-120`), caustics and marine snow (`fauna.ts:105,155`). `?world` uses createDemoWorld Sky/IBL/fog + WorldTerrain gravel/caustics + Ocean/Rivers with prepass, fish `castShadow` (`layer.ts:97,335`) and a terrain-clamped camera (`fauna.ts:398-405`); 15/15 fauna tests pass.
