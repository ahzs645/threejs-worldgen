# 29: Blender world: suburbs and farms, Gemini photorealism pass, TS export and three.js port

**What to build:** Extend the Blender example (ticket 27) outward from the city. A four-lane divided avenue runs east
through suburbs: winding subdivision roads, dead-end cul-de-sacs, single-family homes, supermarkets set back behind
parking lots further from the centre, and an RV park. Then a two-lane country road runs through farms: corn rows,
wheat, cows, sheep, pigs, chickens, tractors, barns, silos and farmhouses. Suburban and farm buildings use the same
gradient-descent building generator as the city, with their own module sets. Gemini 4 Neon (via Antigravity) then
reviews every asset for photorealism, implements all of its recommendations, and exports every asset individually for
the TypeScript library. The building generator is also ported to three.js, so the TS library generates buildings the
same way.

Files: `scripts/blender/world.py` (entry), `suburbs.py`, `suburban_types.py`, `roads.py` (road node group),
`rural.py`, `rural_types.py`, plus the shared `gd_building.py` (adds a Garage slot) and `building_types.py`
(`build_modules(types=...)`).

**Blocked by:** steps 2 and 3 below are blocked by 28 (the review).

**Status:** in-progress

## Acceptance

- [x] Suburban building types (6 house styles, a supermarket, an RV-park office) on the same GD generator, with a garage slot
- [x] Road node group from curves: avenue (2+2 lanes, raised median), streets with sidewalks split at junction mouths, cul-de-sac bulbs, gravel country road
- [x] Suburbs: winding collectors with cul-de-sac branches, houses facing the road without overlaps, driveways, walkways, mailboxes, yard trees
- [x] Two supermarkets set back behind striped parking lots (cars, lamps, cart corrals); RV park loop with pads, RVs and an office
- [x] Farms: farmhouse, barn, machine shed, chicken coop, silos, corn and wheat rows, fenced pastures with cows, sheep, pigs and chickens, TS tractors
- [x] `world.py --check` passes (city, suburbs and rural checks)
- [x] Gemini review written (ticket 28, R1–R67)
- [ ] Gemini implements the GLB-retainable recommendations, split into common 30–38 and vehicles 01, props 01–02, trees 01
- [x] Gemini exports every asset individually for the TS library (common 39)
- [x] The building generator is ported to three.js and generates the same buildings, with tests (city 01)
- [ ] Human review of the renders (photorealism gate) before any commit

## Comments

- 2026-12-06: Steps 1 to 6 done. Seed 3 gives 186 houses in all 6 styles, 30 cul-de-sacs, 2 supermarkets with 223
  parked cars, 30 RV pads, 3 farmsteads, 5 corn fields (130k plants), 3 wheat fields, 21 cows, 41 sheep, 15 pigs,
  42 chickens and 6 tractors. A full world build takes about 4 minutes.
  Bugs found while building:
  (1) Resample Curve and Set Curve Normal take their mode as a menu socket in Blender 5.3.
  (2) Curve to Mesh with Z-up normals maps profile +y to world −z.
  (3) A cyclic curve must not repeat its first point (it leaves a degenerate seam).
  (4) Calling rural after the city loads a second copy of the TS fence and tractor meshes.
  The user asked for "Gemini 4 Argon"; that model only exists on Cursor, which needs a paid plan. The user then chose
  Gemini 4 Neon on Antigravity.
- 2026-12-06: Independent photorealism evaluation by Claude, made from Gemini's 56 per-asset renders and the world
  shots; Gemini's own review (28) was still running. Overall about 2/10. Scores: TS trees 4, crop fields 4 from a
  distance and 2 up close, tractors and vintage car 3, buildings 2, roads 2, low-poly TS cars 1.5, livestock 1,
  sky and ground 1.
  Giveaways, in order: a single hard sun with a flat sky and no aerial perspective; opaque teal glass with no
  reflections or interiors; uniform albedo, roughness and procedural patterns with no weathering; no grass, dirt or
  edging on the ground; perfect repetition and spacing; stylised elements (cupcake, neon star, BIJOU sign, pastel
  palette, box livestock); razor-sharp or uniformly bevelled geometry, and roofs with no gutters or shingle thickness;
  missing clutter (power lines, signs, drains, bins); god's-eye camera framing.
  Proposed fixes:
  P0: a physical sky or HDRI with haze; CC0 PBR texture sets (`cc0-assets.json`, `scripts/fetch-assets.mjs`) with box
  mapping, macro variation and per-instance tint; reflective glass with interior maps and blinds; real grass.
  P1: weathering (AO grime, rain streaks, moss, rust, oil stains, road cracks), transform jitter, replacement
  livestock and car models, no cartoon signage.
  P2: clutter (power poles, signs, drains, bins, gardens) and eye-level cameras with slight depth of field and grain.
  Merge these into 28 once Gemini's review lands, so the implementation pass covers both.
- 2026-12-06: The Gemini review landed as ticket 28 (63 recommendations; Claude added R64–R67). On request, the work
  is split into per-area tickets limited to GLB-retainable changes (see ticket 28's last comment).
- 2026-12-06: Props 01 and 02 landed (Gemini; 11/11 props tests pass, GLB round trip verified). Claude reviewed the
  contact sheets: the stop sign, signals, bus shelter, bin and the new clutter kinds read as real; the hedges are a
  little blobby. Filed common 40 to integrate the props, vehicles and trees bridge changes in one pass.
- 2026-12-06: Ticket 30 (materials) landed; Claude accepted it from the before/after sheet (`/tmp/gdshots/sheet-t30-before-after.png`): real brick, siding and corrugated roofs, grounded albedo. The glass is still too opaque (31). Started 31, 37 and 38. 33, 34 and 35 wait on 32.
- 2026-12-06: vehicles 02 (31/31) and trees 02 (19/19) landed. Claude accepted both from their contact sheets: the car silhouettes are distinct (sedan trunk step, tall SUV, short hatchback, cargo van), and the tree crowns are irregular with scaffold limbs and 2.65–3 m clear trunks. Remaining nits: the sedan glasshouse is boxy; foliage clusters are a little blobby up close. They reach the Blender world when ticket 40 re-runs the exporter.
- 2026-12-06: All Gemini agents finished: 31, 32, 37, 38, 40, 41 and 42 done (the coordinator has not reviewed their
  renders yet). Read the Phantom Brigade devlog (pages and images in `.scratch/common/research/phantom-brigade-wfc/`)
  and wrote `.scratch/common/research/wfc-implementation-guide.md` (volume → 55 corner configurations →
  detail WFC → R3F). Filed 45–47. Committed in 11 semantic commits and pushed branch
  `t3/blender-gradient-descent-building-nodes`. Coordination handed off to a new T3 Code thread on alice-linux.

- 2026-12-06: Coordination moved to a Linux machine (Blender 5.3.0, Node 24). Setup: `npm ci` failed because
  `package-lock.json` lacked the new `threejs-wave-function-collapse` workspace; `npm install` fixed the lock
  (committed). CC0 PBR fetch 17/17, TS asset export OK, `world.py --seed 3 --no-rural --check` → `check: ok` (44 s).
  WFC baseline 16/16 tests, root typecheck clean. Dispatched wave 3 in parallel (Gemini 4 Neon, thought_level high,
  disjoint files): 45 (`scripts/blender/cfg_*.py`), 46 (`packages/wave-function-collapse/src/volume/**`, tests,
  `example/wave-function-collapse/**`), 33 (`building_types.py`), 34 (`suburban_types.py`), 35 (`rural_types.py` +
  `silo`/`trough`/`hay_bale` in `rural.py`). 36 waits on 35. Render review of 31, 32, 37, 38, 40, 41, 42 is still
  owed by the coordinator; their Mac /tmp renders are not here, so they get re-rendered after this wave lands.
- 2026-12-06 (coordinator rule): Run at most ONE Blender-rendering agent at a time. Concurrent EEVEE renders from parallel agents deadlocked the host NVIDIA driver (`os_acquire_rwlock_write`, D-state Blender, hung `nvidia-smi`); the host was restarted and `/tmp` (agent renders, coordinator scratchpad) was wiped. TS/headless-Chrome agents may run beside one Blender agent. Fallback renderer if the GPU hangs: Mesa llvmpipe (`EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1`).
- **2026-12-08** — Reconciled against working tree. Ticked two boxes. The per-asset export is done: common 39 is resolved, with `scripts/blender/export_glb.py`, `scripts/blender/assets/glb/manifest.json` and 271 GLBs under `example/dist/assets/glb`. The three.js port is done: city 01 is done, with `packages/city/src/gd-building-{solver,roof,three}.ts`, and `packages/city/test/gd-building.test.ts:182,256` pins occupancy, placements and roofs against Blender. Remaining: the GLB-retainable pass is not finished, because common 36 (livestock R53–R56) is needs-info while 30–35, 37, 38, vehicles 01, props 01–02 and trees 01 are done. The human photorealism review gate also has no recorded sign-off.
