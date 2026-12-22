# 113: Canopy shading at distance (T4)

**Status:** done
**Blocked by:** [112 — Cover field v1](112-cover-field-v1.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Build a camera-centred cover texture from the lattice and shade it in the terrain material: canopy colour, roughness and self-shadow where cover is high. Distant hills look forested to the horizon, past the last impostor.

## Acceptance

- [x] The cover texture follows the camera and updates incrementally, within the upload budget
- [x] Terrain far away shows canopy where cover is high and ground where it isn't
- [x] No visible seam where tree instances end and canopy shading takes over (shot)
- [x] Works on WebGPU and WebGL2
- [x] Gate 110 passes

## Comments

- **2026-12-13** — Unblocked by 112 (done on main, `e1342b64`). Claimed by a delegated agent (own worktree, pushes to `main`).
- **2026-12-13** — Done; landed on `main` with this commit. The README's "Distant canopy" section documents it.
  - **Cover texture.** `CanopyCover` (`packages/biomes/src/canopy.ts`) is an RG8 `DataArrayTexture` with three 512²
    layers: cover lattice levels 1, 3 and 5 (32, 128 and 512 m spacing; 16, 65 and 262 km across).
    - Each layer is 8×8 tiles of 64². It moves in whole tiles with a quarter-tile hysteresis, addressed toroidally
      (`RepeatWrapping`).
    - Only tiles entering a layer are written, nearest first, at 8 KB each, through `copyTextureToTexture` from a
      staging texture. Writes are capped at `canopy.uploadKB` (64) per frame.
    - G marks written texels, so tiles not yet written shade as ground.
    - Tiles are `CoverLattice` jobs on the world worker pool.
    - `heightfield`'s scene listeners now get the renderer, so the terrain can upload from `onBeforeRender`.
  - **Shading** (`terrain-material.ts`).
    - Maps the world position into each layer through the gnomonic frame, reads the finest layer with data there, and
      fades out at the layer's reach.
    - Ramps in from `canopy.start` to `canopy.end`: 600–1,400 m by default; the scatter demo uses 240–300 m, the last
      fifth of its 300 m trees.
    - Canopy colour is each biome's `canopy`, weighted per vertex by cover: a new chunk attribute.
    - Lighting: view gap fraction 1−(1−c)^(1/μv), crown light with a hot spot, ground in the gaps shadowed by
      (1−c)^(1/μs).
    - Worley crowns (domes about 10 m across) plus a 45 m clump tint, in colour and in the bump map (`relief` 1.1,
      `height` 18 m). Roughness 0.95, specular 0.04.
    - Stand edges wander ±28 m (90 m wavelength, band-limited) so they don't follow the lattice cells in steps.
    - Ground under cover darkens (`floor` 0.82) only past 140–240 m, where 125's litter fades out, so near ground
      is not darkened twice.
    - Fog, weathering and night lighting apply on top, as they do to ground.
  - **Upload.**
    - Node test: a 100 m/s flight averages under 1 KB/frame.
    - Browser flight, scatter vanilla, seed 11: 300 m/s for 900 frames (4.5 km). Canopy uploads averaged 0.21 KB/frame,
      p95 0, max 64 KB, in 3 frames. WebGPU and `?webgl` gave the same numbers.
    - For scale, the whole page uploaded 520 KB/frame on average on WebGPU and 644 KB on WebGL, mostly scatter.
  - **Shots** in `~/.cache/threejs-worldgen-coord/shots/forest-113/final/`: vanilla and R3F, each on WebGPU and WebGL.
    Views: `1km`, `5km`, `30km`, `seamNW`, `seamSW`, and `flight-end` (vanilla).
    - 1 km: crowned stands with hard edges against grassland.
    - `seamNW`: instance trees run into canopy crowns with no line between them.
    - 5 km: mostly haze.
    - 30 km: the planet map; blending live canopy into the baked map is 128.
    - Gallery at 1 km (`gate3/gallery--1km--*.jpg`): forest with farm parcels and the river cut out.
  - **Gate 110.**
    - Before the last rebase: 24/24 (`gate2`).
    - On the rebased tree, with the new gallery views: 38/40 (`gate3`). The two failures were
      `scatter|ground|webgpu` (9.89 ms vs 5.38) and `scatter|treetop|webgpu` (6.89 vs 4.68). Load was about 22 of 48
      cores and pages took 50 s to load against 16 s before. The same views passed on R3F WebGPU and on WebGL in
      that run.
    - A re-run of the vanilla scatter WebGPU views passed 6/6 (`gate4`): ground 6.06 ms, treetop 5.84 ms.
    - Canopy on/off A/B, main-thread ms, vanilla WebGPU: 5km 3.58/3.44, 30km 2.98/2.98, orbit 2.51/2.50.
  - **Found on the way.** After the rebase onto 123, `CoverLattice.request` also called `world.landUse.request` over
    the canopy's radii: up to about 185 km at level 5, or about 137k one-kilometre land-use jobs.
    - The 30km and orbit views went to 11–16 ms on the main thread, and the WebGL orbit page crashed.
    - Fixed here with `CoverLatticeOptions.sampled`: false skips the land-use request. Tiles built on the workers
      still include land use. A test covers it.
  - **Vertex buffers.** The terrain mesh now has eight vertex buffers, WebGPU's default `maxVertexBuffers`. A ninth
    per-vertex attribute has to be packed into an existing one. This is noted in `terrain.ts`.
  - **Left to other tickets.**
    - Blending live canopy into the baked planet-map cover between 10 and 30 km: 128, unblocked by this.
    - Haze, snow, wetness and night on the distant canopy: 129, which still waits on 117.
    - 140 is unblocked.
  - **Checks.**
    - Tests: 974/974 (packages, examples, scripts) on the final rebase.
    - `tsc` clean. `biome check` on the changed files: pre-existing warnings only.
    - `check:options` needed a skip for `canopy.levels` in the world panel; fixed here.
    - `check:manifests` clean.
