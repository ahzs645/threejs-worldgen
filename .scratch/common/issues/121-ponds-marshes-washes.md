# 121: Ponds, marshes and washes

**Status:** done
**Blocked by:** [120 — Creek tiles](120-creek-tiles.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Creek character depends on climate: ponds and marshes in wet flats, dry washes in arid biomes. Creeks hand off cleanly to rivers where they join.

## Acceptance

- [x] Wet biomes show ponds and marsh; arid ones show dry washes (shots)
- [x] Creek→river joins have no gap or overlap
- [x] Cover and scatter react to marsh and wash zones

## Comments

- **2026-12-13** — Unblocked by 120 (done, `093c36ab`). Claimed by the forest coordinator; a delegated agent is on it.
- **2026-12-13** — Done. Commits on main: `b4d4a09b` (zones, mouths, ponds, Rivers), `fc1ffff5` (scatter and grass
  rules), `030d0267` (pond basins, docs), `d7414d95` (farmland leaves marsh wild).
  - **Design.** Everything is decided per creek tile on the 16 m lattice, so it is seamless and the same in any build
    order and on workers.
    - *Running vs dry.* A creek runs when its catchment beats a need that grows as moisture falls:
      `need = sourceArea · exp(ln(4·maxArea/sourceArea) · (1 − smoothstep(wash[0], wash[1], moisture)))`. Below
      `wash[0]` nothing runs. A dry creek is a wash: the channel is still cut, but there is no water ribbon and no
      wetness.
    - *Ponds.* Closed hollows (filled − ground > 0.1 m, not an outlet, inside the tile core) that no creek drains,
      that are at least `pondDepth` deep and whose mean moisture is at least `marsh[0]`. The level is the hollow's
      spill height − 0.1 m. `sampleAt` deepens the basin to 3× the hollow, so ponds read as water from the air (up
      to ~1.1 m deep).
    - *Marsh.* 1 on ponds and their shore ring; `smoothstep(marsh[0], marsh[1], moisture)` on other hollow cells;
      bilinear between lattice points. Arid pits stay dry playas.
    - *Mouths.* For a creek whose receiver is sea or river, bisect along the last segment to where fine-detail water
      begins. The segment ends there, at that water's level, and the bed is clamped to it.
    - *Confluences.* A tributary stops half the main creek's width short of the join point, keeping its own width and
      heading. This fixes 120's known limit "ribbons overlap at confluences".
  - **API additions** (existing fields unchanged):
    - `CreekSample.running` (0 = dry wash … 1).
    - `CreekCarve.wash`; `WorldSample.wash` and `WorldSample.marsh`.
    - `World.wetlandAt(x, z)` → `{ marsh, pond }`; `wetlandAt`, `wetlandAtPoint`, `pondSquares`,
      `createWetlandSample`.
    - Tile fields: `mouth`, `running`, `side`, `marsh`, `pond`. `SEGMENT_STRIDE` 16 → 18 (aRunning, bRunning).
    - Options: `creeks.wash [0.22, 0.42]`, `creeks.marsh [0.4, 0.7]`, `creeks.pondDepth 0.4`, `cover.marsh 0.85`.
    - Water: `waterAt` kind `'pond'`. Rivers draws ponds as flat quads and skips dry segments.
    - For 124: `creekAt` keeps its fields and meaning; dry washes still report `distance`, `width` and
      `depth`, with `surface` = `bed` (no water above the bed) and `running` 0.
  - **Cover and scatter.**
    - Cover: marsh × (1 − 0.85·marsh); ponds 0; the riparian strip is ×(0.35 + 0.65·running).
    - Farmland: a parcel whose centre is marsh stays wild. Before, 2300 of 6477 marsh cells on the demo globe were
      under fields; now 427 are, at parcel edges.
    - Terrain: marsh tints the ground through the existing wetness channel (`river = max(river, creek, 0.6·marsh)`).
      No terrain-material edits.
    - Scatter rules (data, `VEG_RULES`): marsh adds tussocks and ferns and removes the rest; wash beds take only rocks
      (density 0.7) and no grass.
  - **Numbers** (flat world, seed 11, tiles −1…1):

    | Moisture bias | Creek points | Dry | Pond cells | Marsh cells |
    | --- | --- | --- | --- | --- |
    | 0 | 600 | 29 | 23 | 460 |
    | −0.45 | 748 | 719 | 0 | 0 |
    | +0.35 | 631 | 0 | 23 | 875 |

    9-tile build time 462 ms vs 451 ms before.
  - **Tests.** New biomes creek tests: arid washes and semi-arid flow; wet ponds and marsh, arid dry (ponds deeper
    than 0.5 m); marsh determinism across build order and the worker pool, with seams; farmland never on a marsh
    centre; river mouth hand-off and tributary trim. Plus water `Rivers` ponds and `waterAt` 'pond', and scatter
    worker/main parity with marsh/wash rules. Results: `npm test` 988/988 (before `d7414d95`); after it, biomes,
    city and scatter-rules tests 209/209. `tsc` clean; options coverage clean.
  - **Gate.** `npm run gate:forest`: 46 of 48 ok on the first run. The vanilla scatter WebGPU 30km and orbit views
    failed because I edited `cover.ts` mid-run and Vite reloaded the page (the orbit frame was at sea level). The
    re-run `--only scatter` passed on both backends, all views 48–60 fps (`shots/forest-121/gate2/gate.log`).
  - **Shots** (`~/.cache/threejs-worldgen-coord/shots/forest-121/`; vanilla and R3F WebGPU, vanilla WebGL, no
    errors):
    - Pond: `run2/*/pond-ground.png`, `pond-80m.png` (marsh ring and tussocks round the water).
    - Marsh: `run3/*/marsh-ground.png`, `marsh-150m.png` (thinned, dark, wet ground in deciduous forest).
    - Wash: `run3/*/wash-ground.png`, `wash-30m.png` (badlands, moisture 0.07: a bare dry bed).
    - Mouth: `run2/*/mouth-ground.png`, `mouth-60m.png` (the creek ends at the river's edge).
  - **Open.** Distant ribbons break into dashes and banks show a sawtooth at mid distance; both predate 121
    ([147](147-distant-creek-ribbons-break-into-dashes.md)). Marsh at farmland parcel edges (decided at the parcel
    centre). Creeks at the dry/wet edge run only near their mouths, by design.
