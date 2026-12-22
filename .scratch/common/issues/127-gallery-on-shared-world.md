# 127: Gallery on the shared world

**Status:** resolved
**Blocked by:** [112 — Cover field v1](112-cover-field-v1.md), [115 — Scatter tile pyramid and slabs](115-scatter-tile-pyramid-and-slabs.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Remove the gallery's own vegetation and run it on the shared world. Add an asset clearing and a sightline so each showcased asset stays visible. Add 4 gallery views to gate 110.

## Acceptance

- [x] The gallery has no separate vegetation code
- [x] Showcased assets sit in a clearing with a clear sightline
- [x] The 4 gallery views are in gate 110 and pass

## Comments

- **2026-12-13** — Unblocked by 115 (done, `8cfd8e2e`). Claimed by the forest coordinator; a delegated agent is on it.
- **2026-12-13** — Done in `51d994a1` (scatter and grass regenerate), `e5adfa17` (gallery on the shared world),
  `04269a78` (gate views) and `313d86eb` (gallery baseline); filed 143 (`7a550cf3`).

  **Deleted:** 457 lines across the three gallery files.
  - `gallery-scene.ts`: `GALLERY_SPECIES`, `SMALL_GALLERY_FLORA`, `GALLERY_VEGETATION`, `GALLERY_SCATTER`,
    `GALLERY_GRASS`, `galleryFlora` (its density, grass terrain, grass density, colour sampler and biome tint table)
    and `refreshFloraMask`.
  - `gallery.ts`: the flora scatter, the impostor bake, the grass, `floraTask`, and the per-frame tree environment,
    scatter and grass updates.
  - `gallery-r3f.tsx`: the `Flora` component and `floraTask`.
  - Both pages: `clearRadius: 130`. `GALLERY_OMIT` is now `['props', 'vehicles']`, so createDemoWorld's trees,
    scatter and grass cover the gallery as on every other page. Since 133, that is the cover field: the seed-7 centre
    is open meadow and the western hills are forest.

  **Clearings:**
  - `example/worldgen/shared/clearings.ts` (pure) gives each placed ground asset a clearing: the footprint radius plus
    8.5 m for trees, or plus 2 m for grass and shrubs.
  - Once the asset is framed, trees are also kept out of a band (radius + 2 m) from the asset to the camera, so the
    sightline is clear. The previous sightline regrows.
  - The gallery passes `inClearing` as createDemoWorld's `exclude`, which now gets a `tall` flag (trees). Grass and
    shrubs therefore still grow along the sightline. Land-use corridors are consulted at the same place.
  - `Scatter.regenerate({ x, z, radius })` rebuilds only the tiles around a change; `Grass.regenerate()` keeps old
    blades until each tile is rebuilt.
  - Unlike 75's "fed to the cover field", this does not write to `coverAt`. Its 16 m lattice is too coarse for a
    footprint-tight ring, and changing it would mean invalidating cover tiles.
  - Tests: `example/gallery-clearings.test.ts` (three tests, including a Scatter end to end), and one new
    regenerate test each in `packages/scatter/test/tiles.test.ts` and `packages/grass/test/upgrades.test.ts`.

  **Gate:** pages now carry their own view lists. Gallery and gallery-r3f run `?seed=7` with these views:
  - `overview`: the opening framing;
  - `hills`: `cam=60,16,20,-600,120,0`. Alice's bare-hills screenshot had no camera recorded anywhere, so this view
    is reconstructed: it looks the same way, past the exhibits at the western hills;
  - `1km`: `cam=520,1000,-520,0,10,0`;
  - `focus`: a pickup placed in the deep forest at (-450, -150) and framed through `window.__GALLERY__`.
  The full gate passes 36/40 against the first recorded gallery baseline. The 24 scatter views all pass, with no
  regression from the scatter change. The four gallery FAILs were against that first baseline, not code regressions:
  - the record run's load climbed from 20 to 68 on 48 cores (R3F views at 4–11 fps);
  - gallery upload switches between about 460 and 800 KB per frame from run to run.
  The committed gallery baseline was merged by hand (filed as 143). A confirmation run on main `7a550cf3`
  (`npm run gate:forest -- --only gallery`) passes 16/16:

  | view | vanilla WebGPU | vanilla WebGL | R3F WebGPU | R3F WebGL |
  |---|---|---|---|---|
  | overview | ok 55 fps | ok 40.4 fps | ok 60 fps | ok 42.7 fps |
  | hills | ok 60 | ok 60 | ok 60 | ok 60 |
  | 1km | ok 60 | ok 60 | ok 60 | ok 60 |
  | focus | ok 60 | ok 60 | ok 60 | ok 60 |

  fps (60 Hz cap) and GPU memory, before (main `2ed0181e`, the old gallery flora) → after (full run, load ~22):

  | view | vanilla WebGPU | vanilla WebGL | R3F WebGPU | R3F WebGL |
  |---|---|---|---|---|
  | overview | 60 → 60 | 52.7 → 44.1 | 60 → 60 | 53.7 → 43.1 |
  | hills | 60 → 60 | 59.7 → 60 | 60 → 60 | 60 → 60 |
  | 1km | 60 → 60 | 60 → 60 | 60 → 60 | 60 → 60 |
  | focus | 60 → 60 | 60 → 60 | 60 → 60 | 60 → 60 |
  | GPU MB | 581–624 → 783–811 | 481–569 → 647–751 | 552–613 → 807–811 | 479–559 → 595–763 |

  - The WebGL overview drops to 43–44 fps, still above the 30 fps floor; main thread rose from 14–15 to 23 ms.
  - GPU memory is +160–200 MB, from the shared world's forests and grass.
  - Before, `focus` was just the camera, since the old page had no `__GALLERY__`.

  Shots are in `~/.cache/threejs-worldgen-coord/shots/forest-127/`: `before/` (main), `full/` and `confirm/`
  (after) and `record/`. `full/gallery--focus--webgpu.jpg` shows the pickup in its clearing in forest, with a clear sightline.

  **Open:**
  - In the overview, exhibits can still be hidden by trees between them and the overview camera. Only the inspection
    sightline is cleared, as 75 decided.
  - `?focus=<id>` frames an already placed instance when one exists, so `focus` places its pickup with `place()`
    instead.

