# 91: Steep terrain faces show fine hatching at 3-8 km

**Status:** resolved

**Blocked by:** None

Mountain faces on the plane terrain seen from 3-8 km show a fine, regular hatch (thin near-vertical lines a few
pixels apart) that looks like aliasing. Common 05 band-limited every strata, joint and bedding-noise term in
`strataDetail` (`packages/biomes/src/terrain-material.ts`) to its own Nyquist footprint and the hatch stayed, so it
comes from something else: mesh-scale shading (per-vertex curvature or normals), the hill-break bump, or the mid band.

- [x] Identify the term that draws the hatch (toggle bump, curvature accents and mid band one at a time)
- [x] Steep faces at 3 and 8 km show no regular hatch, with no loss of resolved relief at 1 km

## Comments

- **2026-12-08** — Found while capturing common 05. Same hatch before and after that change:
  `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/cd-side8k.jpg` (top: committed shader, bottom: common 05).
- **2026-12-08** — Root cause: the shader read two values as 0 past the near range.
  - **Which term:** toggles at 8 km (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/91-tog/sheet*.png`) left the hatch only on stratified rock. The strata
    beds and the triplanar `triBed`/`crack` noise carried it together. Bump, curvature and the mid band did not.
  - **Why it read 0:** TSL emits a node that several branches share where it is first built. `pxFootprint` was
    first built inside `If(nearMix > 0.002)` (about 3 km) and `p` inside the near `If` (220 m). In the dumped WGSL
    both are `var<private>` assigned only in those branches, so past them they read 0.
  - **What that did:** with `p` at 0, `tp = p * 0.22` left the bedding and crack noise varying with height alone,
    which drew contour stripes. With `pxFootprint` at 0 past 3 km, no band limit applied, so the stripes aliased
    into the hatch. The same dead footprint also disabled `planetBlend`, `orbitalNightFade`, `sandFade` and the far
    octave weights past 3 km.
  - **Fix** (`terrain-material.ts`): the colour node, the first output the fragment stage builds, now starts by
    assigning `pxFootprint` and `p` to vars, so both are emitted at the top of `main` ahead of every branch. They
    are assigned rather than just `.toVar()`ed because three's `StackNode` drops a var nothing reads; the first try
    did exactly that.
  - **Leak check:** a scan of the dumped fragment WGSL for vars assigned in a branch and read outside it went from
    2 leaks to 0.
  - **3 and 8 km:** the hatch is gone (2× crops, before on top: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/91-zoom-3000.jpg`, `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/91-zoom-8000.jpg`).
  - **1 km:** the gullies and the macro and formation beds stay. The fine 3 px contour lines go, and they were this
    same `tp = 0` artifact (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/91-attr-1k.jpg`, rows: before / footprint only / `p` only / both; the `p` hoist
    alone gives the after look). A/B sheet: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/91-ab-sheet.jpg` (left before, right after, 1/3/8 km).
  - **Performance:** plane 1/3/8 km runs at 59.8–60 fps before and after.
  - **Other pages:** sky 1/5/10 km, heightfield and terrain look the same (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/branch-ab-sheet.jpg`).
  - **Not covered by a test:** a WGSL emission check needs a WebGPU device, which node does not have, so the
    browser scan is the evidence.
