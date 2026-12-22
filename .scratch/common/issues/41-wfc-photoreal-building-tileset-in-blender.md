# 41: Photoreal building tileset for 3D wave function collapse (Blender)

**What to build:** A Blender-authored tileset for a tile-based 3D wave function collapse (WFC) building generator,
in the style of socket-based 3D WFC (reference: https://www.youtube.com/watch?v=MyMbbmWVCDw). Build the tiles by
copying and adapting the existing building geometry (`scripts/blender/building_types.py`, `suburban_types.py`,
`rural_types.py` modules; materials from `toon_kit.py`, ticket 30). Copy and modify the geometry so it fits the
tile cell and socket format; never edit those source files. Tiles to cover:
- ground-floor facades (storefront, entrance, garage, plain), upper-floor facades (window variants, balcony, bay);
- inner and outer corners, wall ends;
- interior fill (solid, never visible);
- roof pieces (flat with parapet, gable and hip slopes, ridges, eaves, corner hips, valleys);
- an air tile, and transitions (setback ledges, cornice bands).
Every tile carries GLB-safe PBR materials (ticket 30's `mat()`) and UVs, so it survives export.

**Output:**
- `scripts/blender/wfc_tiles.py` (re-runnable, seeded), writing `scripts/blender/assets/wfc/tileset.json` plus one GLB
  per tile under `scripts/blender/assets/wfc/tiles/` (gitignored, regenerated);
- a validator that checks every tile's border geometry against its declared sockets (matching sockets must have
  matching border profiles);
- contact sheets of all tiles, plus a few hand-assembled test buildings that show the tiles stitching.

## Tileset contract (shared by 41 and 42; change only by editing this section in both tickets)

**Axes and units:** three.js / glTF convention, metres, +Y up. The Blender exporter maps Blender (x, y, z) to glTF
(x, z, −y), so author tiles in Blender with Z up and let the glTF exporter convert.

**Cell:** `cellSize = [3.0, 3.2, 3.0]` (x, y, z): a 3 m square footprint, so quarter-turns about +Y are valid, and a
3.2 m storey. Tile mesh origin: x and z at the cell centre, y = 0 at the cell bottom. The tile occupies
x ∈ [−1.5, 1.5], y ∈ [0, 3.2], z ∈ [−1.5, 1.5]. Geometry may overhang a face only when the matching socket says so
(for example cornices); it must never cross the opposite neighbour's interior.

**Faces:** `px` (+X), `nx` (−X), `pz` (+Z), `nz` (−Z), `py` (+Y, top), `ny` (−Y, bottom).

**Rotation:** `r` quarter-turns counter-clockwise about +Y seen from above (a three.js `rotation.y = r·π/2`). One
quarter-turn maps the horizontal faces px → nz → nx → pz → px. A rotated tile's socket on face `f` is the source
tile's socket on the face that rotates into `f`.

**Socket matching:**
- **Horizontal (px, nx, pz, nz):** a string. `"-1"` means empty (air). A socket ending in `s` is symmetric and
  matches only itself (`"wall0s"` ↔ `"wall0s"`). Otherwise an asymmetric socket `"N"` matches its mirror `"Nf"`
  (`"wall1"` ↔ `"wall1f"`), because neighbouring faces are seen from opposite sides.
- **Vertical (py, ny):** `"v<name>_<r>"`, where `r` is a rotation index 0–3, or `"v<name>_i"` for rotation-invariant
  sockets. `"-1"` means empty. A top socket matches the bottom socket of the tile above when the names are equal and
  either both are invariant or the rotation indices are equal. Rotating a tile by `k` adds `k` (mod 4) to the
  rotation index of its non-invariant vertical sockets.

**Manifest:** `tileset.json`:
```json
{
  "name": "photoreal-buildings",
  "version": 1,
  "cellSize": [3.0, 3.2, 3.0],
  "tiles": [
    {
      "id": "wall_window_a",
      "mesh": "tiles/wall_window_a.glb",
      "weight": 1.0,
      "rotations": [0, 1, 2, 3],
      "sockets": { "px": "wall0s", "nx": "-1", "pz": "facadeA", "nz": "interior_s", "py": "vfloor_i", "ny": "vfloor_i" },
      "tags": ["wall", "upper"],
      "levels": { "min": 1 }
    }
  ]
}
```
- `rotations` lists the allowed quarter-turns (`[0]` means fixed).
- `tags` are free-form labels the solver can constrain on. Reserved tags: `air` (the empty tile), `ground`
  (bottom-level only) and `roof`.
- `levels` (optional) restricts which y-levels the tile may occupy.
- The empty tile `{ "id": "air", "mesh": null, "sockets": all "-1", "tags": ["air"] }` must exist.


**Blocked by:** None (can start immediately)

**Status:** done

## Acceptance

- [x] `tileset.json` validates against the contract (every socket used has a match; the air tile exists; no tile is unplaceable)
- [x] At least about 40 base tiles (before rotation), covering facades, corners, roofs, transitions and fill, with
  geometry copied and adapted from the existing modules (no edits to the module source files)
- [x] The border-profile validator passes: adjacent matching faces line up (no gaps or overlaps above 1 mm)
- [x] Tiles carry GLB-safe PBR materials and UVs; the GLB round trip of a few tiles keeps the materials
- [x] Contact sheets plus three hand-assembled buildings (rendered) show seamless stitching

## Comments

- 2026-12-06: Filed on request. It runs in parallel with 42 (the TS solver package); the contract section is shared
  verbatim. 43 (photorealism and stitching pass) follows both.
- 2026-12-06: Extra reference from the user: https://forums.tigsource.com/index.php?topic=54424.msg1232002 . It sits behind a Cloudflare challenge (curl, Wayback and headless Chrome all blocked, so it could not be read automatically). Use it if you can open it; don't guess at its contents.
- 2026-12-06: Implemented the Blender 5.3 photoreal WFC building tileset (`scripts/blender/wfc_tiles.py`, `wfc_profiles.py`, `wfc_validate.py`, `wfc_render.py`), generating `scripts/blender/assets/wfc/tileset.json` and 64 GLBs under `scripts/blender/assets/wfc/tiles/` (65 base tiles including `air`, 232 rotated states, 64,096 tris total). All facade details are copied and adapted read-only from `building_types.py`, `suburban_types.py`, `rural_types.py`, and `city_street.py` with `toon_kit.mat()` GLB-safe PBR materials and cell-periodic metric UVs (`tile=(1.5, 1.6)` walls, `(1.5, 1.5)` roofs).
  - **Validator:** PASS — 390/390 sub-millimetre (0.8 mm < 1.0 mm) horizontal & vertical border-profile checks, bounds, UVs, normals, socket matchability, and per-level placeability all pass with 0 errors.
  - **GLB round-trip:** PASS — 6 sample tiles (`ground_storefront_shop`, `upper_brick_bay`, `upper_brick_balcony_terrace`, `trans_cornice_corner`, `roof_hip_corner`, `roof_flat_center_hvac`) re-imported into an empty Blender scene preserve 100% of UVs and textured normal-mapped Principled BSDF materials.
  - **Sockets:** 26 horizontal (`-1`, `fill_s`, `w_base`/`w_basef`, `w_brick`/`w_brickf`, `w_stone`/`w_stonef`, `w_siding`/`w_sidingf`, `w_cornice`/`w_cornicef`, `w_setback`/`w_setbackf`, `wing_base_s`, `wing_brick_s`, `rflat_s`, `rflat_p`/`rflat_pf`, `rflat_wing_s`, `rslope1_s`, `reave_p`/`reave_pf`, `rgable1`/`rgable1f`, `rridge_cap_s`) and 24 vertical (`-1`, `vfill_i`, `vwall_0..3`, `vcorner_0..3`, `vicorner_0..3`, `vwing_e_0..3`, `vwing_m_0..1`, `vwjunc_0..3`).
  - **Renders (`/tmp/gdshots/wfc41/`):**
    - Contact sheets: `/tmp/gdshots/wfc41/sheet-01-ground-and-fill.png`, `/tmp/gdshots/wfc41/sheet-02-upper-brick.png`, `/tmp/gdshots/wfc41/sheet-03-stone-siding-transitions.png`, `/tmp/gdshots/wfc41/sheet-04-roofs.png`
    - Hand-assembled socket-verified test buildings: `/tmp/gdshots/wfc41/building-01-urban-brownstone.png`, `/tmp/gdshots/wfc41/building-01-seam-closeup.png`, `/tmp/gdshots/wfc41/building-02-suburban-gable-l.png`, `/tmp/gdshots/wfc41/building-03-civic-hipped.png`, `/tmp/gdshots/wfc41/building-04-wing-and-rooftop.png`
    - GLB round-trip render: `/tmp/gdshots/wfc41/roundtrip-check.png`
  - **Note on ticket recovery:** This ticket (along with 42–44) had been accidentally truncated by the parent thread's append command (`open(p, "w").write(open(p).read()...)`); ticket 41 was restored verbatim from the parent thread log before ticking acceptance boxes. Tickets 42–44 were not touched.
- 2026-12-06 (coordinator re-review): socket tileset re-rendered tile pair by tile pair at 1 m in ticket 43a round 2 (`renders/43a-r2/after/wfc-stitch-0{1,2,3}-*.png` in the coordinator scratchpad); seams clean, validator 429 checks pass. Stays done.
