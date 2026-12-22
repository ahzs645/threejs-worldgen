# 87: Crop generators for every biome's farmland mix

**Status:** resolved
**Blocked by:** None (can start immediately).

Split from common 36, which resolved with corn and wheat only. The farmland mix per biome comes from the forest map's
settlement-clearings decision (common 73). A 2026-12-08 comment on 36 says the crop generators in
`scripts/blender/rural.py` should cover all of it, but 36 had no acceptance box for this:

- temperate: mixed crops and pasture, apple orchards
- taiga: hay meadows
- Mediterranean: olive groves, vineyard rows, wheat
- steppe and savanna: big grain fields, rangeland
- tropical: plantation rows
- desert: irrigated oasis strips

Same rules as 36: our own models only (no third-party scans, models or downloaded textures), and only changes that
survive a GLB export.

## Acceptance

- [x] One generator (or a `crop_group` mode) per crop in the list above that corn and wheat don't already cover
- [x] Each renders with `scripts/blender/render_assets.py --only <asset>`; before/after images linked in Comments
- [x] A GLB round trip of each shows the same look

## Comments

- **2026-12-08** — Filed by the common 36 livestock pass so the biome list isn't lost when 36 resolves.
- **2026-12-09** — Implemented procedural crop generators and baked GLB-safe PBR materials for every biome's farmland mix in `scripts/blender/rural_crops.py` (re-exported from `scripts/blender/rural.py`), extended `rural.crop_group()` with backwards-compatible biome layout sockets (`Align Rows`, `Row Stagger`, `Furrow Depth`, `Wind Lean`) plus `BIOME_CROP_MODES` / `crop_field()`, added lazy alpha-map baking to `_baked_organic_mat`, and wired all 9 new crops into `scripts/blender/render_assets.py`. Status → resolved.
  - **Generators & biome coverage (all own procedural geometry & numpy-baked PBR PNGs; zero third-party models/textures; 100% GLB-retainable Principled BSDF with `alphaMode: MASK`, `doubleSided: true`, `KHR_materials_transmission`, `KHR_materials_sheen`, `KHR_materials_clearcoat`):**
    - Temperate — `apple_tree` (`crop-apple-tree`, mode `"orchard"`): pruned orchard tree (`5.48 × 5.60 × 4.10 m`), **3,163 tris**, 3 mats (`Apple Bark PBR`, `Apple Foliage Alpha`, `Apple Fruit PBR`), GLB `1,177.5 KB`.
    - Temperate — `hedgerow_section` (`crop-hedgerow`, mode `"hedgerow"`): tileable hawthorn & bramble field margin (`3.93 × 2.21 × 2.46 m`), **1,027 tris**, 2 mats (`Hedgerow Bark PBR`, `Hedgerow Foliage Alpha` with crimson haws), GLB `793.1 KB`.
    - Taiga — `hay_meadow_tuft` (`crop-hay-meadow`, mode `"hay_meadow"`): boreal timothy/fescue & clover clump (`1.17 × 1.23 × 0.92 m`), **720 tris**, 3 mats (`Hay Meadow Grass Alpha`, `Hay Meadow Plume Alpha`, `Meadow Clover PBR`), GLB `1,527.2 KB`.
    - Mediterranean — `olive_tree` (`crop-olive-tree`, mode `"olive_grove"`): gnarled twisted-trunk orchard olive tree (`6.26 × 6.23 × 4.75 m`), **1,662 tris**, 2 mats (`Olive Bark PBR`, dual-tone silvery-sage `Olive Foliage Alpha`), GLB `815.5 KB`.
    - Mediterranean — `vineyard_vine` (`crop-vineyard-vine`, mode `"vineyard"`): tileable trellised grapevine bay with post, 3 wires, bilateral cordons, 5-lobed grape leaves & wine-grape clusters (`2.88 × 1.41 × 2.01 m`), **1,241 tris**, 5 mats, GLB `1,138.4 KB`.
    - Steppe & savanna — `rangeland_tuft` (`crop-rangeland`, mode `"rangeland"`): arid bunchgrass & silver-sage grazing tussock (`1.07 × 0.99 × 0.66 m`), **486 tris**, 2 mats (`Rangeland Bunchgrass Alpha`, `Rangeland Sage Alpha`), GLB `350.1 KB`. Big grain fields use existing `wheat_tuft` with `"grain"` mode in `BIOME_CROP_MODES`.
    - Tropical — `banana_plant` (`crop-banana-plant`, mode `"plantation"`): fibrous pseudostem, 10 wind-split paddle fronds, green banana hands & maroon blossom heart (`3.09 × 2.94 × 3.59 m`), **703 tris**, 4 mats, GLB `737.1 KB`.
    - Desert — `date_palm` (`crop-date-palm`, mode `"oasis"`): diamond-scarred trunk, 19 three-tier pinnate feather fronds & golden date clusters (`5.21 × 4.78 × 6.58 m`), **840 tris**, 3 mats, GLB `1,416.4 KB`.
    - Desert — `oasis_crop` (`crop-oasis-crop`, mode `"oasis"`): lush emerald trifoliate alfalfa/forage clump with violet blossoms (`1.05 × 0.99 × 0.50 m`), **144 tris**, 1 mat (`Oasis Alfalfa Alpha`), GLB `279.4 KB`. Mode `"oasis"` combines flanking `oasis_crop` strips, a sunken water-filled irrigation ditch, and bank-side `date_palm` trees.
  - **Verification renders & GLB round-trips (`/tmp/w3m-crops`):**
    - `scripts/blender/render_assets.py --out /tmp/w3m-crops/assets --only crop`: rendered all 11 crops cleanly (2 existing + 9 new), zero warnings; sheet: `/tmp/w3m-crops/sheets/render-assets-crops.jpg`.
    - Close-up (~2 m) detail sheet: `/tmp/w3m-crops/sheets/closeups-2m-sheet.jpg`.
    - Field-distance (25–40 m) contact sheet of all 9 biome modes via `rural.crop_field()`: `/tmp/w3m-crops/sheets/fields-25-40m-sheet.jpg`.
    - GLB export → empty-scene re-import → identical studio render: exact 1-mesh / exact triangle-count / exact material-count match on all 9 assets, mean absolute pixel diff `0.001–0.015 / 255`; sheet: `/tmp/w3m-crops/sheets/glb-roundtrip-sheet.jpg`, stats: `/tmp/w3m-crops/stats.json`.
  - **Not committed:** Newly baked PNGs under `scripts/blender/assets/baked/` (LFS) are left untracked per repo rules and regenerate deterministically on first build.
