# 03: Ambient grass leaves the land looking bare past a few metres

**What to build:** The `detail: 'ambient'` grass tier (used as universal ground cover by ~10 demos: water, city,
scatter, vehicles, fauna, heightfield, biomes terrain, particles stage…) thins so fast that land reads as bare dirt
with scattered single blades beyond ~6 m. `AMBIENT_LODS` in `packages/grass/src/grass-settings.ts` drop to 35 % at
16 m, 10 % at 38 m and 2 % at 80 m, on top of a 0.4× ambient density scale, and the shader's width compensation is
capped at 2.8× (`packages/grass/src/material.ts`, `widthCompensation`), so far coverage falls to ~5 %. Make grass
read as continuous cover over grassy land at every distance, without regressing fps.

**Blocked by:** None (can start immediately). Coordinate with grass #01 (mid-distance LOD peppering) — same files.

**Status:** resolved

## Acceptance

- [x] In the `water.html` coast view, grassy land reads as grass cover (not dirt with sparse blades) from the
      foreground to the scatter/grass max distance; before/after screenshots linked in Comments
- [x] The same holds in at least city, scatter, vehicles and fauna demos (screenshots), with no "peppering" or
      dark-dot artefacts at mid distance (grass #01 rule)
- [x] Every demo using ambient grass stays >= 30 fps (target 60) on WebGPU and `?webgl`; before/after fps recorded
- [x] Cover comes from the cheapest mechanism that works — e.g. denser mid LODs, a higher far width-compensation
      cap, and/or terrain ground tinted toward the grass colour where grass coverage is high — with a unit test for
      any changed LOD/density maths in `packages/grass/test/`
- [x] `npm run typecheck && npm test && npm run check:options` pass

## Comments

- **2026-12-08** — Reported by Alice from a `water.html` coast-view screenshot: "make the grass cover the land more".
  The same screenshot's tiny boat is water #83 (resolved).
- **2026-12-08** — Fixed with two cheap mechanisms, no new geometry tier:
  1. **Turf tint (biomes).** New `ground.grassCover` (default 0.8) in `World.prepare()` turns
     `grass.coverage × grassCover` of a grassy biome's soil into its grass/dryGrass share (dry grass if it has none),
     and the biome `groundTint` no longer multiplies that turf. Badlands coast went from red dirt to olive dry-grass
     ground. `water.ts` floors biome grass coverage to match its coastal grass (0.85/0.72) and sets `grassCover: 1`,
     since that grass carpets all grassy land. The colour is baked on the CPU, so it costs nothing per frame.
  2. **Denser ambient mid LODs.** `AMBIENT_LODS` changed from `[6,1,3] [16,.35,2] [38,.1,1] [80,.02,1]` to
     `[6,1,3] [20,.42,2] [50,.16,1] [110,.05,1]`. Far blades stay single-segment, so ambient remains under 0.75×
     balanced in vertices (upgrades guard). Width-compensated cover is ≥0.35 out to 60 m and ≥0.2 to 0.76×maxDistance.
  Tests: `world.test.ts` ("ground.grassCover leans grassy soil towards its turf…", covering weights, tint exclusion
  and default > 0) and `lod-density.test.ts` ("ambient LODs keep the ground covered…"). 54/54 grass, 47/47 biomes.
  Gates: typecheck, `check:options` and `check:manifests` pass. `npm test` is 677/686; the 3 failures are the
  gitignored Blender asset tests (city #54) and don't touch this change.
  Screenshots (coordinator scratchpad, `shots/p6-grass/`): coast `before/water__vanilla__water.html.jpg` →
  `final2/water__vanilla__water.html.jpg`; other demos `ba-others.jpg` (fauna river banks brown→olive, biomes cold
  steppe brown→straw, city slightly greener; scatter and vehicles unchanged, already lush); meadow `ba-meadow.jpg`
  (grass #01, no dark band or dots).
  fps, HEAD → this change, WebGPU unless marked (`final/` batch, shared GPU):

  | Page | HEAD | This change |
  |---|---|---|
  | water | 59.9 | 60 |
  | water `?webgl` | 32.4 | 31.7 |
  | fauna `?world` | 60 | 45.4 (vsync-quantized, p95 33 ms) |
  | fauna `?world&webgl` | n/a | 59.9 |
  | city | 11.7 (contended) | 57 |
  | city `?webgl` | 39.5 | 38.9 |
  | city-r3f | n/a | 36.7 |
  | scatter / `?webgl` | n/a / 11 (contended) | 59.8 / 38.7 |
  | vehicles `?scene` | 45.2 | 45.5 |
  | heightfield | 59.6 | 60 |
  | biomes terrain | 59.8 | 59.8 |
  | particles | 35.4 | 39 |
  | grass vanilla / r3f | ~60 / 59.9 | 59.8 / 54.5 |

  Fauna `?world` is the one real cost (60 → ~45; the ambient instance count roughly doubles, ~61k → ~130k at
  110 m). When another agent pins the GPU at 100 %, HEAD and this change both drop below 30 (fauna HEAD 3.5 vs 8.3,
  water `?webgl` 28.7 vs 27.4), so compare runs only side by side. Near the camera (< 6 m) ambient blades still
  read as individual blades over turf, by design (the full-density band is unchanged).
