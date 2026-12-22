# 04: Seabed depth shading

**What to build:** Under the new sea surface, the submerged ground must read as underwater: shallow shelves turquoise, mid depths blue-green, deep ocean dark. Today the sea floor keeps its dry mud and sand colours, so even with water added the ocean will look like flooded desert.

**Context:** The ground material already knows the waterline for the sand band; this extends that knowledge to depth below sea level. The water package's refraction and depth tint assume something sensible beneath it.

**Blocked by:** None (its original blocker was completed and removed).

**Status:** resolved

- [x] Ground colour is driven by depth below the local water surface: shallow, mid and deep bands distinguishable
- [x] The shoreline transition between sand and submerged colour is smooth and noise-broken, not a hard ring
- [x] Underwater ground darkens with depth so deep ocean reads dark rather than pale
- [x] No banding or hard contour lines at depth thresholds in an aerial view
- [x] The effect uses the same water surface the ocean renders, so a changing sea level moves the colour bands with it
- [x] Typecheck and the terrain demo build pass

## Comments

**2026-11-07** — Browser check at 2.54 km: shallow/mid/deep colours read correctly, but the band edges ran as **stepped dashed contours along triangle chords**. Cause: depth was `-climate.x` (a per-vertex attribute) plus patch noise, and the patch noise is exactly zero beyond the 220 m detail fade, so at aerial range the bands were pure iso-height curves of the interpolated attribute.

`9961d72`: depth and the sand edge also take the world-anchored far-detail jitter (per fragment, band-limited, its opacity the complement of the near patch layer), so edges wander with the terrain at every range. `seabedWeightsAtHeight` documents the fragment-height contract. Biomes 31 tests pass.

**Second browser check still FAILS**, but the aerial image changes the diagnosis: the waterline still has a hard pale ring, and over the open sea there is a regular diagonal lattice of white dashes. A lattice that is periodic in screen space is not a terrain attribute or a band edge; it is a periodic shader stage (whitecaps, ripples or the reflection prepass). A controlled toggle experiment is naming it. The seabed jitter may still be right for its own bands, but it is not what these images show.

- **2026-12-08** — Reconciled against working tree: the five ticked boxes stand (`SEA_BANDS`/`seabedWeightsAtHeight` in `packages/biomes/src/seabed.ts:2,27`, world-anchored far jitter on the sand and depth edges in `packages/biomes/src/terrain-material.ts:506-514,564-567`, test `the far-range jitter moves the shallow band edges…` at `packages/biomes/test/seabed.test.ts:122`). Remaining: no current aerial capture of the sea exists and the last recorded browser check still failed, so the no-banding box stays open.
- **2026-12-08** — Aerial check after water #22 (`5b6b150`). Captures were taken on the planet coast
  (`water.html?clean`) at 0.6, 1.7, 5.1 and 13.5 km, and in plane mode (`?surface=plane`) at 2 and 5 km. Each was
  taken with and without the ocean mesh, at 60 fps on WebGPU.
  - **Seabed bands.** With the water removed, the bed runs from shore to abyss as a smooth gradient, with no
    contour at the shelf/slope/abyss thresholds or at the `submerge` ramp. Evidence: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/aer/a2b-2km-noocean.png`,
    `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/aer/a3b-6km-noocean.png`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/plane-aer/p1b-2km-noocean.png`. Decoded `shelf`/`deepShelfFade`/`submerge`
    channels across the waterline ramp over 2–3 px with no step: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/tdn-chan*/s6k.png`. With the water on, the
    sea at 5 km is a flat blue (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/aer/a3-6km.png`). Box ticked.
  - **"Hard pale ring" at the waterline** (previous comment). It is not a depth threshold. It is identical with the
    ocean removed (diff 0 on the rim), and it stays with a flat grey albedo and in the `biomes`/`lod` debug views. It
    is per-vertex ridge/cavity curvature (+4 % / −11 %) alternating along a ~0.9 m beach berm. The berm is made by
    the desert `dunes` shape's `− 0.3 × amount` offset fading out where the coast biome takes over. Filed as biomes
    #87, with root cause, regression test and trade-off: every height fix moves the water demo's `locateCoast()` hero
    site.
  - **"Diagonal lattice of white dashes"** over the open sea at ~2 km (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/aer/a2-2km.png`). This is the
    periodic sum of Gerstner waves catching the sun. It belongs to water #81 (FFT spectrum), which comes next.

