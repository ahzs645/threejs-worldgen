# 02: Irregular crowns, visible scaffold branches and lifted canopies

**What to build:** After trees 01, maple, oak and apple render as near-identical spheres on short trunks
("lollipop" trees). Real street trees have irregular, asymmetric crowns with gaps and sky holes, visible scaffold
limbs, a crown lifted to about 2.5–3 m clear trunk (pruned for pedestrians and vehicles), and species-typical
silhouettes:
- oak: broad, spreading, with heavy horizontal limbs;
- maple: oval to rounded with dense clusters;
- birch: narrow, with pendulous tips;
- apple: low, wide and gnarled (orchard, not street);
- cypress: narrow columnar or conical with soft foliage masses, not spruce-like tiers.
Leaf cards should clump on twigs rather than fill the envelope evenly.

**GLB constraint:** only changes that survive a glTF/GLB export (geometry, normals, UVs, vertex colours, texture images, glTF PBR materials and KHR extensions).

**Files:** `packages/trees/**`

**Blocked by:** trees 01 (done)

**Status:** done

## Acceptance

- [x] The crown envelope is perturbed per seed (noise and lobes), with measurable gaps where light passes through
- [x] Scaffold limbs are visible through the crown from three-quarter views
- [x] `streetTrees` presets have clear trunk heights of 2.5–3 m
- [x] Species silhouettes are distinguishable in a side-by-side contact sheet
- [x] The package tests pass; deterministic per seed

## Comments

- 2026-12-06: Found by Claude reviewing trees 01's renders (`/tmp/gdshots/sheet-trees-after.png`).
- 2026-12-06: Implemented irregular lobed crowns, exposed structural scaffold limbs, lifted 2.5–3 m clear trunks on `streetTrees`, twig-clumped foliage with cluster-aware normals, pendulous birch tips, and a soft narrow flame silhouette for cypress — pure GLB-retainable geometry/normals/UVs/vertex colours, backward compatible, 19/19 tests passing (`node --conditions=worldgen-source --test packages/trees/test/*.test.ts`), ESM+DTS build clean, 0 removed exports.
  - **Key changes in `packages/trees/`:**
    - `src/space-colonization.ts`: added `'flame'` crown profile for Mediterranean cypress; added seed-perturbed radial/vertical harmonic crown modulation (`crownIrregularity`), asymmetric sub-crown foliage lobes (`crownLobes`), sky-gap voids (`crownGaps`) and hollowed lower-central scaffold vaults in `createCrownField`/`sampleCrown`; added pre-grown primary + secondary structural scaffold limbs (`scaffoldBranches`, `scaffoldSpread`, `scaffoldAngle`) with bare inner segments so primary limbs stay clearly visible; prevented branches from sprouting on the clear lower trunk; added outer pendulous weeping shoots (`pendulous`) for birch.
    - `src/leaves.ts`: clumped broadleaf leaf cards onto outer twig tips (`leafClump`) in 3D fanned bouquets while skipping thick structural scaffold limbs; lifted low-crown cards cleanly above the pedestrian/vehicle clear-trunk floor (including cypress); added steeply ascending fastigiate cypress plume orientation (eliminating spruce-like horizontal tiers) and downward-draping orientation on pendulous birch shoots; switched vertex normals from a single giant sphere normal to a local-clump + macro-crown + card blend with deeper interior canopy AO.
    - `src/species.ts`: added defaulted parametric fields on `TreeParams`/`DEFAULT_TREE_PARAMS`; tuned distinct silhouettes across `species` and `streetTrees` (broad horizontal-limbed oak 15.5×18.0 m, upright billowy oval maple 14.0×10.8 m, tall cathedral silver-grey beech 17.5×12.3 m, narrow airy pendulous birch 13.5×8.4 m, low wide gnarled orchard apple 10.0×12.6 m / base orchard 5.8 m, narrow soft flame cypress 16.0×4.6 m — all `streetTrees` with 2.65–3.0 m clear trunks).
    - `test/trees.test.ts`: added tests for per-seed crown lobe asymmetry, measurable sky gaps, exposed thick scaffold limbs, backward-compatible smooth-crown overrides, 2.5–3 m `streetTrees` clear-trunk foliage clearance, distinct species width/height aspect ratios, and pendulous birch tips.
  - **Verification renders (side-by-side Blender EEVEE contact sheet & 1:1 true-scale lineup, all 6 GLBs exported):**
    - Side-by-side 2×3 contact sheet: `/tmp/ts-assets-trees-02/renders/sheet-trees-02.png`
    - 1:1 true-scale 6-tree lineup: `/tmp/ts-assets-trees-02/renders/lineup-trees-02.png`
    - Individual 3/4 renders: `/tmp/ts-assets-trees-02/renders/tree-maple.png`, `/tmp/ts-assets-trees-02/renders/tree-oak.png`, `/tmp/ts-assets-trees-02/renders/tree-beech.png`, `/tmp/ts-assets-trees-02/renders/tree-birch.png`, `/tmp/ts-assets-trees-02/renders/tree-apple.png`, `/tmp/ts-assets-trees-02/renders/tree-cypress.png`
    - Exported GLBs: `/tmp/ts-assets-trees-02/glb/tree-{maple,oak,beech,birch,apple,cypress}.glb`
