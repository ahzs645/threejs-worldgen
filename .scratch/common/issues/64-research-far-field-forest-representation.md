# 64: Research: how to render forests from ground to orbit

**Map:** [Forests from ground to orbit](../map.md)

**Type:** research (AFK)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

Which tier chain (near mesh → simplified mesh → per-tree impostor → stand/clump impostor → canopy shading in the terrain material → planet albedo) renders wooded hillsides from the ground out to orbit within 60 fps WebGPU / 30 fps WebGL2 in three.js (TSL, WebGPU + WebGL2 backends)? Survey how shipped engines do it (Microsoft Flight Simulator 2020/2024, Outerra, Horizon/Decima, Ghost Recon Wildlands, UE5 Nanite foliage + HLOD, SpeedTree, hierarchical/octahedral impostors, canopy height-field parallax), then map each technique onto what packages/scatter, packages/trees and packages/biomes already have (layers.ts LOD scaling, impostor.ts octahedral atlas, terrain-material.ts ground mix, planet-maps.ts).

## Acceptance

- [x] A summary in `.scratch/common/research/forest-lod.md` covering at least 6 engines/techniques with sources, costs and fit for three.js WebGPU + WebGL2
- [x] A recommended tier chain with switch distances, draw-call/instance/triangle estimates and what each tier needs from the existing packages
- [x] Open risks listed (streaming, popping, lighting continuity, WebGL2 limits)

## Comments

- **2026-12-08** — Charted by `/wayfinder` from Alice's forest request (common 63).
- **2026-12-08** — Claimed and resolved by the P-7 research agent; asset at
  [`research/forest-lod.md`](../research/forest-lod.md).

## Answer

Use the chain every surveyed engine converges on: mesh trees near, per-tree octahedral impostors out to ~1.5 km, and
the far forest as shading in the terrain material, not as more geometry. MSFS, X-Plane 12, Ghost Recon Wildlands,
Serious Sam 4, SpeedTree, Bruneton & Neyret and a three.js 200k-tree precedent all follow this pattern. UE5 Nanite
voxels are out of reach in WebGPU.

Recommended tiers, for a 15 m tree. T0–T2 keep the existing per-species `k` scaling; `?webgl` values are in brackets.

- **T0** full mesh, 0–40 m (30 m)
- **T1** new far mesh of ≤ 3k triangles, 40–120 m (90 m). Today's simplified level measures 7–16k.
- **T2** existing `bakeImpostor`, 120 m – 1.5 km (0.8 km), drawn from one texture-array atlas per species with baked AO
- **T3** the same impostors thinned by a stable rank (keep (1.5 km/d)²) and enlarged, 1.5–6 km (off on WebGL2)
- **T4** per-vertex forest cover → floor tint plus view- and sun-dependent canopy shading in `terrain-material.ts`,
  alone up to ~150 km altitude
- **T5** the same cover and canopy colour baked into `planet-maps.ts`, on the existing 120–320 m/px blend

Worst case for a fully forested view: ~100k visible impostor quads, ~2.5M triangles (+3.4M in T0 shadows) and ~72 main
draws.

The binding risks are CPU streaming, not GPU triangles:

- the refresh that walks all instances every 1 m
- main-thread placement
- no frustum culling
- no compute or indirect draw on WebGL2

The other open risks are popping at hard switches, flat-lit far impostors, planet tangent-frame curvature for T3, and
impostor VRAM and bake time. Full survey with sources, per-tier budgets, package hooks and risks:
[`.scratch/common/research/forest-lod.md`](../research/forest-lod.md).
