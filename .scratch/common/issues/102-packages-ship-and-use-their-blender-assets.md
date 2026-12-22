# 102: Each package ships and uses its own Blender assets

**Status:** ready-for-human
**Blocked by:** common 104 (procedural port) decides most of what still ships. The distribution decision below comes first.

**Rule (maintainer, 2026-12-10):** the libraries use the Blender assets. Each exported model lives in the package that
matches its type. Any Blender model that isn't exported yet gets exported.

## Today

- **No package ships a GLB.** Every package's `files` is `["dist"]`. `packages/city/src/blender-assets.ts`
  (`catalog.json`), `packages/city/src/gd-building-three.ts` (`/assets/glb/manifest.json`) and the WFC loaders
  (`configset.json`, `tileset.json`) fetch from `scripts/blender/assets/`, which only the demo's Vite aliases
  (`example/vite.config.ts:163-173`) serve. From npm, users get tinted boxes or the synthetic WFC kit.
- **`scripts/blender/assets/glb/` (271 GLBs, 114 MB) isn't in git.** It exists only in the main checkout. Worktrees,
  CI and the Pages build don't have it, so `example/city/vanilla/gd-building.ts` falls back there. 192 of these files are
  building modules (`module-*`), and 3 are road pieces (`road-avenue`, `road-residential-culdesac`, `road-country`),
  which exist nowhere else.
- **The synthetic multiblock fallback is out of step with Blender.** In `packages/wave-function-collapse/src/volume/configset.ts`
  the fallback is `mb_water_tower`, but Blender exports `mb_rooftop_water_tower` (`scripts/blender/cfg_tiles.py:1211`).
  `mb_corner_tower_cap` (`cfg_tiles.py:1271`) has no fallback at all, so without the real `configset.json` no tower caps
  ever appear.
- The catalog (44), cfg (95) and wfc (70) sets are tracked through LFS (`.gitattributes`), and the loaders read every
  entry. Those sets have no coverage gap, only a distribution gap.

## Target home by model type

| Blender asset (ids) | Package |
|---|---|
| `city-*`, `suburban-*` (incl. `rv-park-office`, `supermarket`), `rural-*` buildings; `module-*` building modules; `clutter-*` rooftop clutter | city |
| cfg volume tiles + `mb_*` multiblocks (`configset.json`); wfc modules (`tileset.json`) | wave-function-collapse |
| `prop-*` (picnic table, cart corral, 21 street props); `farm-*` (silos, bale, trough); `road-*` pieces | props |
| `livestock-*` | fauna |
| `rv-*`; `vehicle-car-*`, `vehicle-tractor-*` | vehicles |
| `crop-corn-stalk`, `crop-wheat-tuft` | grass (corn fields) |
| `tree-*` | trees |

The cars, tractors, street props and trees start in TS (`export_ts_assets.ts` → Blender), so their GLBs are only
worth shipping if the Blender-baked PBR version looks better than the procedural one. Measure that first, and don't
duplicate them otherwise.

## Decision needed (why ready-for-human)

How the assets reach users. The catalog alone is 110 MB with textures, which is too big for every package's npm
tarball. Options:
1. A per-package `assets/` folder in the tarball with a size budget (KTX2, LOD0 only). Larger sets download from a CDN.
2. Dist stays code-only, and every loader takes an `assetBase` URL. Releases attach the assets to a GitHub release or a
   CDN, and the docs say where. jsDelivr can't serve LFS objects, so the files have to be uploaded as real objects.
3. A separate `threejs-worldgen-assets` package per type that the libraries use when it's installed.

## Acceptance

- [ ] Distribution approach chosen and written down here
- [ ] Each asset family from the table loads from its package, or from that package's `assetBase`, with no
      dependency on `scripts/blender/assets/` or the demo's Vite aliases
- [ ] `assets/glb/` is exported reproducibly (`export_glb.py --seed 7 --validate`) and committed through LFS (or
      published as decided), including the `module-*` and `road-*` sets
- [ ] Every Blender-generated model that isn't exported yet (anything a `scripts/blender/*_tiles.py` / `*_types.py` /
      `rural*.py` builder makes) is exported, or listed here with a reason
- [ ] The synthetic fallback matches Blender ids: `mb_rooftop_water_tower` (alias or rename `mb_water_tower`) and a
      synthetic `mb_corner_tower_cap`
- [ ] A test fails when a Blender manifest id has no consumer in its package, or a package registry id has no Blender
      asset
- [ ] Fallbacks still render (tinted boxes, synthetic kit) when the assets can't be fetched, with a console note
- [ ] Demos (vanilla and R3F) load the assets through the package path; `npm test` and `npm run build:site` pass

## Comments

- **2026-12-10** — Filed from the "what Blender models aren't in the libraries?" audit. All 44 catalog ids are
  registered in `blender-assets.ts`. All 95 cfg GLBs are in `configset.json` and all 70 wfc GLBs are in
  `tileset.json`, and the TS loaders consume every entry. The Python building types (10 city, 6 suburban, 4 rural) all
  export to the catalog. The gaps are the ones listed above: distribution, the untracked `glb/` set, and the fallback
  ids.
- **2026-12-10** — The maintainer's sentence ended at "any assets that aren't exported from blender should be". Read as
  "…should be exported". Correct this if something else was meant.
- **2026-12-10** — Direction changed by common 104. Every family except livestock can be generated in TS, so this ticket
  shrinks to shipping the livestock GLBs (about 1.3 MB) plus one material atlas (about 1.5–3 MB) inside their packages.
  The other Blender GLBs become parity references for 104's tests and aren't shipped. The tiny size makes option 1
  (inside the package tarball) viable.
- **2026-12-10** — Related bug in common 103: the production build (`example/vite.config.ts:207`) copies the Blender
  assets into `example/dist` instead of the build output folder, and `blender-assets.ts:272` requests root-absolute
  `/assets/...` URLs that 404 under `/demo/`. So the deployed site doesn't load the Blender models either.
- **2026-12-13** — Common 134 LFS-tracks `scripts/blender/assets/glb/` (merged to main)
  and has the Pages build pull the GD building subset, so the demo site works. npm distribution is still open here.
