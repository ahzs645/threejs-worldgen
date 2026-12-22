# 69: Research: creek networks in infinite and planet worlds

**Map:** [Forests from ground to orbit](../map.md)

**Type:** research (AFK)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

How can creeks (small streams below today's river size class) be generated deterministically in infinite and planet worlds, where today rivers are a single noise field (packages/biomes/src/world.ts:79-95) and flow-accumulated hydrology (packages/water/src/hydrology.ts) only runs on bounded maps? Survey stream-order (Strahler) approaches, noise/graph/erosion-based creek generators, local tile-wise flow routing, terrain carving at creek scale, and riparian vegetation patterns; list the options with cost and fit.

## Acceptance

- [x] Summary in `.scratch/common/research/creeks.md` with sources and 2–4 candidate approaches compared
- [x] A recommended approach and what it needs from biomes, water and scatter

## Comments

- **2026-12-08** — Charted by `/wayfinder` from Alice's forest request (common 63).
- **2026-12-08** — Claimed and resolved by the P-10 research agent; asset at
  [`research/creeks.md`](../research/creeks.md). Evidence: repo code read (`world.ts:79-95,584-608`, `hydrology.ts`,
  `rivers.ts`, `chunk.ts`, `planet-maps.ts`, `demo-world.ts:986`). Probe runs on the default world measured `sampleAt`
  cost, the noise rivers' drainage, tile-seam agreement and coarse-lattice and proxy agreement (§2 of the asset).
  The survey table covers 16 sources, with snippet-only sources marked.

## Answer

**Use "creek tiles".** Route flow tile by tile on a fixed, world-anchored lattice, with a padding (halo) of context
around each tile. This is LayerProcGen's padding ≥ effect distance. It reuses the Priority-Flood+ε → D8 →
accumulation code already in `hydrology.ts`. Defaults:

- 16 m cells;
- 1 km tiles with a 512 m halo, built deterministically in workers;
- outlets: the sea plus today's noise-river channels;
- creeks from a catchment of 0.04 km²;
- size from the catchment area clamped at 0.25 km²: 0.6–3 m wide, with a riparian strip of 20–80 m;
- a monotone bed that breaches pits ≤ 2 m deep.

Creeks therefore run downhill on the real terrain, branch, grow with their catchment, and end in rivers or the sea.

Measured against a 6 km reference:

- creek mask: 100 %;
- D8 directions: 100 %;
- Strahler order: 98 %;
- clamped area within 5 %: 99 %.

That costs ≈ 105 ms per tile, or ≈ 26 ms with a shared height-sample cache. A size clamp of 1 km² drops area agreement
to 83 %, so size must saturate early.

The other candidates were rejected:

- **Noise creeks** have no direction or confluences. 91 % of today's noise-river channel cells drain less than
  0.04 km².
- **Dendry** is the best pure function, but it must own the terrain and costs about 30–40× `sampleAt`.
- **Partition-local tracing** (plates) has exact seams but leaves channel-free bands along partition borders.
- **Erosion simulation** only works on bounded maps.

Far from the camera, creeks act only as forest cover, through a coarser second level of tiles: 32 m lattice, 2 km
tiles, to ~8 km. That level is crossfaded in the T2→T3 band. Pure proxies reach only ~28 % IoU with the real strips,
so they are good enough only for the statistical T5 planet tint.

What each package needs:

- **heightfield**: the routing primitives move here (water re-exports them), plus an outlet mask and the breach bed
  pass.
- **biomes**:
  - `creeks` options;
  - a creek-tile cache, also built inside `worker.ts` rather than shipped as modifiers;
  - `world.creekAt()`;
  - a carve in `sampleAt` that is band-limited by the chunk vertex spacing;
  - `climate.z = max(river, creekWet)`;
  - the riparian term of the forest-cover function, for the T4 attribute and the T5 bake;
  - cube-face lattices on planets.
- **water**: a `Creeks` ribbon renderer with flow from the polylines, and creeks in `waterAt`.
- **scatter** (demo density callbacks): clear the channel, plus bank and riparian species weights from `creekAt`.

Sharp questions raised, for the coordinator:

1. Planet cube-face edges: lattices are discontinuous there, so creeks may not meet across them.
2. Should creeks end in ponds at deep pits? Lake detection is only seam-safe inside a tile core.
3. Should arid biomes have dry washes, and above what aridity?
4. Should the noise rivers eventually be replaced by coarse routed "big creeks"? Their surfaces have pits and they do
   not follow drainage.
5. Roads crossing creeks need culverts or bridges (with common 68).
6. Is an L2 level (64 m, to ~25 km) needed for riparian strips seen from 1.5–10 km altitude?
