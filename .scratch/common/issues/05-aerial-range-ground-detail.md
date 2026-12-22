# 05: Aerial-range ground detail

**What to build:** At aerial range the ground is bare per-vertex colour because procedural detail fades out 220 m from the camera. A real aerial photograph is full of mid-scale texture — rock striations, sediment fans, snow fields, vegetation patches. Add a detail layer that survives 1–50 km without shimmering, using distance-stable noise or tiling that does not crawl as the camera moves.

**Context:** Detail currently combines five noise lookups gated by a fade that ends at 220 m; the biome colour beneath it is flat between vertices. The demo's default view is 4 km up, so almost none of the existing detail is visible.

**Blocked by:** None (its original blocker was completed and removed).

**Status:** resolved

- [x] Ground at 5, 20 and 50 km altitude shows visible mid-scale variation rather than flat colour

## Comments

**2026-11-07** — The browser pass at 2.54 km found land variation present and stable (no crawl), but the **waterline** had a hard white band. That part was the water shader and the seabed jitter, not this detail layer: fixed in `48890aa` (foam AA and sub-pixel dimming) and `9961d72` (far-detail jitter in the seabed depth). This ticket's own 5/20/50 km check is still unverified.
- [x] The detail does not shimmer or crawl in a static frame, nor swim when the camera moves slowly
- [x] Detail is continuous across chunk boundaries with no visible tiling seam
- [x] Near-ground detail from the existing layer is not lost or doubled
- [x] Frame cost at the default aerial view stays within the demo's budget (measure and record)
- [x] Typecheck and the terrain demo build pass

- **2026-12-08** — Reconciled against working tree: the far-detail layer is in (`FAR_DETAIL_OCTAVES` 2.4 km/760 m/240 m at `packages/biomes/src/detail.ts:13`, world-anchored and band-limited per octave by pixel footprint at `packages/biomes/src/terrain-material.ts:463-485`, test `octave weight falls smoothly…` at `packages/biomes/test/detail.test.ts:14`, plus the 2.54 km no-crawl browser pass); it is seamless across chunks (`farOffset` modulo period at `packages/biomes/src/terrain.ts:528-533`, test `far detail is continuous across a chunk boundary` at `detail.test.ts:43`); and the mid/far hand-over neither gaps nor doubles (`farBand = midBand.oneMinus()` at `terrain-material.ts:272`, test at `detail.test.ts:78`). Remaining: no 5/20/50 km captures, no recorded frame cost, and typecheck/build were not re-run in this pass.
- **2026-12-08** — Reconciled, then filled the gaps (commit on `t3/desert-coast-berm-aerial-ground-detail`).
  Already true at HEAD: km-scale ground cover (biomes 79) patches the land ±25 % between dry and lush at every
  distance (`packages/biomes/src/terrain-material.ts:880-881`, also on the orbital map at `:901`); the planet map
  hands its macro colour to the ground from 3-18 m/px (`:302`); the far octaves are world-anchored and band-limited
  per octave (`:505`, `packages/biomes/src/detail.ts:13`); biomes 20 band-limits the hill-break bump at 4× the
  footprint (`terrain-material.ts:636-649`, `detail.ts:72`). So vegetation patches were already there. Missing,
  and added, all driven by physical fields with noise only perturbing edges:
  - **Rock striations:** formation-scale bedding of 62/170/440 m of height (`detail.ts:24`), folded by the far
    octaves and each faded at its own Nyquist footprint, as an albedo tone on rock *and* talus (`terrain-material.ts:724-731`);
    at aerial LOD the vertex slope seldom reaches the rock threshold, so talus carries most mountain flanks. The existing
    strata, bedding noise and joint terms kept drawing past Nyquist (10.6 m and 2.7 m beds to 5.5 and 1.3 m/px,
    `triBed` to 45 m/px, joints to 18 m/px); each is now band-limited by its own wavelength (`:665-698`, common 19).
  - **Snow fields:** each unit of slope counts as 2.5 °C warmer, so near the snowline snow lies on benches and sheds off
    faces, and the far octaves lobe the snowline by about ±1 °C (`:536`); mirrored in `World.ground`
    (`packages/biomes/src/world.ts:928`) so the 2D map and CPU weights agree.
  - **Sediment:** pale silt on near-flat ground with sparse cover (red ≥ green), i.e. river-flattened valley floors
    and outwash plains (`:837`). Subtle by design.
  - Test: `formation beds stay drawn at aerial footprints and fade before they alias` (`packages/biomes/test/detail.test.ts:112`), red then green.
  Evidence, same-session A/B on the plane (sun behind the camera, 1/5/3-oblique/20/50 km):
  `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/ab05-final-plane.jpg`; first-pass captures at the original views
  `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/ab05-plane.jpg` and `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/ab05-planet.jpg`; bedding bands on the mountains at 3 km
  `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/cd-side3k.jpg`. 50 km on the plane needs `viewDistance` 120 km (default 24 km culls every
  chunk above 24 km: biomes 92). Water coast at 2.4 km and the lava ridge (`mpm-lava.html`, `?nolava`) unchanged, no
  dotted ridge line: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/ab05c-planet-water-lava.jpg`. Water at 6 km is black on WebGPU in both states
  without `?clean` (water 86, not this change).
  Frame cost (headless Chrome, 1280×720, shared GPU, A/B alternated in one session): plane at 5 km, WebGPU, 3 rounds of
  6 s + 8 s windows after load: on 59.7-59.9 fps, off 59.7-59.9 fps, p95 16.7-16.8 ms in both (vsync-bound). 4 s
  windows straight after load were noisy in both states: planet default view WebGPU off 53.7/25.5 vs on 40.4/58.9,
  WebGL off 36.7/57.8 vs on 48.5/42.0; plane 5 km WebGL off 50.0/58.1 vs on 52.9/60.0. The change adds three
  `sin` and a few mixes per pixel. Gates: `npm run typecheck && npm test && npm run check:options && npm run check:manifests`
  pass (718 tests, 0 fail, 9 skipped); `vite build example` builds `biomes/vanilla/terrain.html`.
  Seen and filed, not caused by this change: biomes 90 (straight tone seam on the plane at 1-5 km) and biomes 91 (fine
  hatching on steep faces at 3-8 km, still there with every strata term band-limited).
