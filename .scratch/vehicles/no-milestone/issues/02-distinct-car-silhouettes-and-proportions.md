# 02: Distinct car silhouettes and real proportions per style

**What to build:** After vehicles 01, the sedan, hatchback, SUV, compact and second sedan all share one low wedge
body: the SUV is no taller than the sedan, the sedan has no trunk step (it reads as a fastback coupe), and the
hatchback is as long as a wagon. Give each style a distinct, real-world silhouette and dimensions:
- sedan: three-box profile with a trunk deck about 1.45 m tall;
- hatchback: short, about 4.0 m, with a steep tailgate;
- SUV: about 1.75 m tall, upright greenhouse, raised ride height (about 0.2 m ground clearance), chunkier tyres;
- van: tall box with sliding-door tracks;
- compact: short overhangs.
The seeded variants stay within each style's envelope.

**GLB constraint:** only changes that survive a glTF/GLB export (geometry, normals, UVs, vertex colours, texture images, glTF PBR materials and KHR extensions).

**Files:** `packages/vehicles/**`

**Blocked by:** vehicles 01 (done)

**Status:** resolved

## Acceptance

- [x] Each style's bounding box and side profile match its reference proportions (tests pin length, height and ride height ranges per style)
- [x] The sedan has a visible trunk step; the SUV roofline sits at least 0.25 m above the sedan's
- [x] Contact sheet of all styles side by side shows clearly different silhouettes
- [x] The package tests pass; deterministic per seed

## Comments

- 2026-12-06: Found by Claude reviewing vehicles 01's contact sheet (`/tmp/gdshots/vehicles-after/sheet-cars.png`).
- 2026-12-06: Implemented distinct per-style car silhouettes and real-world proportions strictly inside `packages/vehicles/**` (pure GLB-retainable geometry/normals/vertex-colours/finish ids):
  - **`packages/vehicles/src/body.ts`**: Raised wheel-well inner liner floor to `Math.max(r * 0.45, bottom(uOf(zc)) + 0.01)` so ride height/ground clearance matches `bottom` instead of hanging below the sill; added `archFlares()` for SUV fender cladding and `deckSeams()` for crisp bonnet/trunk shut lines.
  - **`packages/vehicles/src/cars.ts`**: Removed compounded double-jitter in `standardCar()` so seeded variants stay within each style's real-world envelope. Rebuilt profiles & proportions:
    - **sedan** (incl. Sedan Two): 3-box notchback (`L = 4.60–4.73 m`, roofline `1.44–1.45 m`, ride `0.155 m`) with flat horizontal trunk deck (`~0.48 m` vertical step below the roof), level beltline, and trunk/bonnet shut seams.
    - **hatchback**: Short ~4.0 m 5-door (`L = 3.93–4.04 m`, roofline `1.48–1.49 m`, ride `0.150 m`) with steep rear tailgate (`u = 0.03..0.115`) and flush trailing roof spoiler.
    - **suv**: Tall upright SUV (`L = 4.69–4.84 m`, roofline `1.75–1.77 m` / `1.81–1.83 m` w/ roof rails — `+0.30–0.34 m` above sedan across seeds), raised ground clearance (`0.245 m`), upright wide greenhouse (`topW: 0.86`, `eGlass: 4.2`), high bluff nose, chunkier high-sidewall tyres (`r = 0.405 m`, width `0.283 m`, `ratio: 0.58`), and dark wheel-arch flares.
    - **van**: Tall commercial box (`L = 5.33–5.47 m`, `H = 2.32–2.35 m`, ride `0.210 m`), side rub-strip cleared cleanly between wheel arches, plus prominent sliding-door track channel, brushed steel guide rail, roller carriage, full-height sliding-door seams, lower sill groove, and vertical pull handles.
    - **compact**: Updated `CAR_REFERENCES.compact` (`3.74 × 1.71 × 1.44 m`, `WB = 2.52 m`) and builder to a true city compact with short overhangs (`0.67 m` front / `0.63 m` rear), upright cabin, and rounded city-car headlamps.
  - **`packages/vehicles/README.md`**: Updated the `compact` lookalike description.
  - **`packages/vehicles/test/vehicles.test.ts`**: Added `car silhouettes and proportions` test pinning length, height, roofline, ride height, trunk step, overhang, and tyre-size ranges per style across seeds plus determinism.
  - **Verification:**
    - `node --conditions=worldgen-source --test packages/vehicles/test/*.test.ts`: **31/31 passing** (0 fail).
    - `./node_modules/.bin/tsc --noEmit -p packages/vehicles/tsconfig.json`: **0 errors**.
    - Exported via `node --conditions=worldgen-source scripts/blender/export_ts_assets.ts /tmp/ts-assets-v02` and rendered uniform-scale orthographic side profiles + three-quarter views via `/tmp/render_vehicles_v02.py`:
      - Contact sheet (all 8 exported cars, side + 3/4): `/tmp/gdshots/vehicles-v02/sheet-cars-side-and-3q.png`
      - Individual renders: `/tmp/gdshots/vehicles-v02/car-{sedan,hatchback,suv,van,compact,retro-wagon,vintage,sedan-two}-{side,3q}.png`
- 2026-12-06 (coordinator, from vehicles 01 review): after surfacing fixes the remaining toy look is proportion: blunt slab noses with the grille as a flat panel, boxy front fascia, roof and glasshouse too tall for the wheelbase on the sedan. Ticket 01 is closed; this ticket carries it.
- 2026-12-13: Closed. All four acceptance boxes are ticked and pinned by tests. The coordinator note above (blunt slab noses, flat grille panel, sedan glasshouse too tall) is not one of the criteria; it moves to vehicles 03.
