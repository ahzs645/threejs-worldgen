# 80: Photoreal vegetation (MSFS 2020 look): CC0 PBR textures + photogrammetry trees + upgraded procedural trees

**What to build:** The weathering demo looks poor overall. The tree assets are cartoonish, while the aim is the look of Microsoft Flight Simulator 2020, or something photorealistic.

**Blocked by:** the forest spec from the map [Forests from ground to orbit](../../../common/map.md) (its destination, handed to `/to-spec`).

**Status:** needs-info

- [ ] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#52](https://github.com/AskAlice/threejs-worldgen/issues/52)
- State: OPEN
- Milestone: none
- Labels: enhancement, ready-for-agent, story, project:threejs-worldgen, package:scatter, package:trees
- Packages: scatter, trees
- Opened: 2026-10-13

## Request

The weathering demo looks poor overall. The tree assets are cartoonish, while the aim is the look of Microsoft Flight Simulator 2020, or something photorealistic.

Decision (user, 2026-10-11):

Use a hybrid of CC0 textures and procedural generation: keep the procedural trees, load optional CC0 PBR texture sets, and also obtain SpeedTree exports or photogrammetry assets of trees.

## Plan (agent running)

* **CC0 assets:** photogrammetry trees and plants (Poly Haven / ambientCG), fetched by `scripts/fetch-assets.mjs` from a committed manifest (source, licence, author, checksum) into a gitignored `assets/`, budget about 150 MB. Not committed; fetched for demos and the site build.
* **SpeedTree:** licensed per user, so not redistributable in the public repo. Instead, a loader for any user glTF (SpeedTree exports, scans), documented.
* **Loaded models become species:**
  * single-material parts (#43);
  * LODs plus octahedral impostors with weather (#44);
  * attribute tint (#8);
  * full weather states;
  * mapped onto the BIOMES scatter tables.
* **Procedural fallback upgraded:**
  * PBR bark (CC0 sets or procedural);
  * a textured, translucent, two-sided leaf atlas;
  * canopy normals, alpha-to-coverage, denser natural branching;
  * hierarchical wind and crown-depth ambient occlusion.
* **Demo:** the scatter demo defaults to a photoreal forest, with a photoreal/procedural toggle and graceful fallback when assets are missing.

## Acceptance

* Reads as photoreal at eye level and from about 300 m.
* About 60 fps at 1280×720 for a dense forest.
* Licence-clean.
* Before/after screenshots.

## Related

* Ground CC0 PBR textures for the terrain: #53 (after #40).
* Weathering demo rebuilt on real terrain and trees: #50.

## Progress so far

Assessed at migration against committed code (`worldgen-design` at 6f1b8ff): **partial**.

- [x] Weather states on impostor far LODs (via #44)
- [x] Attribute tint applied before weather (via #8)
- [ ] ~~CC0 photogrammetry trees/plants fetched by scripts/fetch-assets.mjs from a committed manifest into a gitignored assets/~~ (dropped 2026-12-08: superseded by the own-procedural-models decision)
- [ ] Documented loader for user glTF (SpeedTree exports, scans)
- [ ] Loaded models become species: single-material parts, LODs and impostors, BIOMES scatter mapping
- [ ] Procedural fallback upgrade: PBR bark, translucent two-sided leaf atlas, canopy normals, alpha-to-coverage, denser branching, hierarchical wind, crown AO
- [ ] Scatter demo defaults to a photoreal forest with a photoreal/procedural toggle and fallback
- [ ] Reads as photoreal at eye level and from about 300 m
- [ ] About 60 fps at 1280x720 for a dense forest
- [x] Licence-clean
- [ ] Before/after screenshots

Evidence:
- Prerequisite from #44 is committed: impostors bake a material mask and trees.applyImpostorWeather applies tint, burn, wet and snow to far LODs. (a74abec)
- Prerequisite from #8 is committed: instance tint moved into the base colour before weather states, and instanceColor was dropped. (1f889a2)
- Octahedral impostors and LODs already exist in scatter/trees. (b563543)
- No CC0 manifest, fetch-assets script, glTF loader or model-species code is committed. cc0-assets.json, src/assets.ts, loader.ts, models.ts and scripts/fetch-assets.mjs are all untracked. (packages/trees)
- Procedural bark texture anisotropy is hard-coded to 4, not max anisotropy. There is no committed PBR bark or leaf-atlas upgrade. (packages/trees/src/materials.ts)

Related: #40, #44, #8, #50, #43

---
<sub>Migrated from Linear ASK-257 · created 2026-10-11 by Alice Knag · </sub>
<!-- linear-id: ASK-257 -->

## Comments

- **2026-12-08** — Reconciled against working tree: licence-clean is verified — scripts/fetch-assets.mjs:40 rejects any non-`CC0-1.0` entry, and packages/trees/cc0-assets.json (27 entries, 11 models) plus the only committed set (example/public/cc0, forrest_ground_01) are all CC0 with source/author/sha256. The procedural fallback is partly upgraded: procedural PBR bark/leaf textures (`getBarkPBRTextures`/`getLeafPBRTextures`, glb-materials.ts) and a two-sided alpha-to-coverage leaf material (materials.ts:494-497). Still open: CC0 assets download to the non-gitignored example/public/cc0, and the model set was pruned in 9187cce. There is no user glTF/SpeedTree loader, no model-to-species mapping, and no photoreal/procedural toggle in example/scatter/vanilla/scatter.ts. Hierarchical wind and crown AO are unverified, the photoreal look and the 60 fps target are unmet or unmeasured (the /tmp/perf-qa scatter capture still looks stylized), and there are no before/after shots.
- **2026-12-08** — Coordinator: re-scoped. On the forest map Alice chose own procedural vegetation models ("Own procedural") over CC0 or photogrammetry trees, and the map lists this ticket's CC0 path as out of scope. The photoreal look (eye level and about 300 m, about 60 fps in a dense forest) now belongs to the forest spec: tiers (common 64), cover (67) and flora (70). That leaves the documented loader for user glTF (SpeedTree exports, scans), still wanted, and the procedural-fallback upgrades the spec will cover. Blocked until the spec exists; nothing here needs to change before then.
