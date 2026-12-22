# 48: MPM Jelly side faces show a streaky translucent rim inside the silhouette

**What to build:** The jelly's side faces in `mpm.html` / `mpm-r3f.html` should run smoothly into their silhouette.
Right now there is a ~20 px translucent rim of darkened grass, stacked with horizontal streaks.

**Context:** Found while fixing #47. That fix put the silhouette on the particle hull, but a rim remains *inside* the
hull, where the corner chords are short. The faint tint there is expected from Beer–Lambert absorption. The streaks
are not: each particle row draws its own line.

They persist with `refraction: 0`, with `absorption: [0,0,0], turbidity: 0`, and with `smoothing: 5`
(`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3e-sky-particles/u-*.png`), so the likely source is per-row bumps in the composite normals or in the unsmoothed thickness
(`thickRT`). The `soaked` 0.6 darkening of whatever lies behind the surface also darkens this rim, even though
the gel there is not touching the ground. Not yet root-caused.

**Root cause (triaged 2026-12-08):** the gel draws no streaks of its own. Over a flat grey background the rim is smooth
(`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3h-fluid/ev48/flat-background.png`), and the ratio render/bare-scene is smooth too (`ratio-render-over-bare.png`). The
streaks are the terrain's own clod-noise bands behind the rim, foreshortened at grazing, and two composite bugs made them
read as a gel artefact:

1. **Mirrored refraction.** `rawOffset` used view-space `nv.xy` as a screen-UV offset, but a ray entering the gel bends
   toward -N. View x matches screen u, so u needs `-nx`. View y runs up while screen v runs down, so v keeps `+ny`. With
   the wrong x sign the offset swung from -2 px to -46 px over the 16 px rim, folding the background into a mirror at
   each side silhouette (grid background: `grid-fold-old.png` vs `grid-fold-fixed.png`).
2. **Soak everywhere.** `soaked` (0.6 wet darkening) applied wherever there was any thickness, so the grass seen metres
   behind the rim was darkened like a wet bed. It now applies only where the bed lies within a few particle radii
   behind the chord (`bedDepth - thick`): the pool bed and the jelly's ground contact stay wet; the rim does not.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] At the default camera, the gel adds no horizontal streaks of its own in the rim near the silhouette: over a flat
      background the rim is smooth, and the terrain seen through it is neither mirrored nor darkened (the terrain's own
      bands stay visible through the clear rim, as they do beside the jelly)
- [x] Water demos (`mpm-water.html`) are unchanged or better

## Comments

- **2026-12-08** — Fixed in `fluid-surface.ts`: refraction offset `(-nx, +ny)` (mirror `fluidRefractOffset`) and wet
  darkening gated on bed contact (mirror `fluidSoak`). Test: `mpm-water.test.ts` "refraction bends toward the surface
  normal and soaks only the bed it touches (particles #48)". Default camera, frozen pose, old / sign / sign+soak:
  `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3h-fluid/ev48/old-sign-sign+soak.png` (fold gone, rim clear, bottom contact still dark). Box 1 re-worded at triage: the
  original "no horizontal streaks" cannot hold for a clear gel over banded terrain; what it asked for, no gel-made
  streaks, is met. Water frozen with `mpm-water.html?pause=9`, old vs new in one load: `ev48/water-drops-pre48-48-49.png`
  (left two), 3553 px differ at 2 % fuzz vs 3794–4029 px between frames at the same setting (rain keeps falling), and
  the sheet and drop silhouettes are unchanged. fps (shared GPU, load avg ~88, so noisy): mpm 49.8 → 59.6,
  mpm-r3f 57.5 → 40.8–43, mpm-water 46.8 → 40.5, mpm-water-r3f 59.8 → 28–29.9. The change adds a negate and one
  smoothstep per pixel; the same build measured 59.6 and then 17.2 fps on mpm.html minutes apart, so the swings are load.
- **2026-12-08** — fps check, interleaved on the same server (fluid-surface.ts at 416446c vs HEAD, alternating):
  mpm-water-r3f before 12.9 / 19 vs after 2.6 / 28 fps, mpm-r3f before 40.9 / 51.9 vs after 37.5 / 51.0 fps, load
  average 40–106. No consistent difference: the earlier single-run drops were load from other agents, not the change.
  `mpm.html?check`: max |Δ| position 1.22e-6 at 24 substeps (parity with #47).
