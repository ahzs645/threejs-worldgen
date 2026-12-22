# 42: New package threejs-wave-function-collapse (tile-based 3D WFC)

**What to build:** A new published package `threejs-wave-function-collapse` at `packages/wave-function-collapse`,
following the repo conventions (README.md, AGENTS.md: fully parametric options, seeded determinism, plain three.js
first with an optional React Three Fiber wrapper, InstancedMesh and typed-array BufferGeometry, tests, the same
package.json / tsup / exports layout as the other packages).

- **Core:** generic, with no three.js dependency in the solver. Tileset loading and rotation expansion follow the
  contract below; adjacency tables are built from the socket rules; propagation uses bitset domains with AC-3/AC-4
  style arc consistency; collapse is minimum-entropy with tile weights and seeded tie-breaking; contradictions are
  handled with backtracking or restart with a bounded budget.
- **Constraints:** fixed cells, boundary sockets (for example air outside a footprint), tag and level rules (ground
  tiles only at y = 0), and an optional footprint / height-field mask, so generation can follow a lot outline.
- **Results:** a plain array of tile id + rotation per cell.
- **three.js layer:** loads `tileset.json` and the tile GLBs (GLTFLoader), builds one InstancedMesh per
  (tile, material) for the result, and disposes correctly. Optional R3F component.
- **Extensibility:** design the public types so a second, grid-free generator (44, Merrell graph grammars) can live
  in the same package and share code: a common base for seeded synthesis, weights, constraint interfaces, result
  geometry / instancing output, and a shared tileset/primitive asset abstraction. Document the extension points.
- **Demo page:** add one to the example site, using a synthetic tileset built in code (coloured boxes with sockets)
  until 41's tiles exist.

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

**Status:** resolved

## Acceptance

- [x] `packages/wave-function-collapse` scaffolded like the other packages; it builds with tsup and typechecks
- [x] Solver tests: socket matching (symmetric, flipped, vertical rotation), rotation expansion, propagation
  correctness, determinism per seed, contradiction recovery, constraints (boundary, fixed cells, levels, footprint)
- [x] Performance: a 20×12×20 grid with about 200 rotated tiles solves in under 2 s in Node
- [x] three.js layer: instanced output from a manifest; dispose test; optional R3F wrapper
- [x] Demo page with the synthetic tileset; README with the contract and the extension points for 44

## Comments

- 2026-12-06: Filed on request. It runs in parallel with 41 (the Blender tileset); the contract section is shared
  verbatim.
- 2026-12-06: Extra reference from the user: https://forums.tigsource.com/index.php?topic=54424.msg1232002 . It sits behind a Cloudflare challenge (curl, Wayback and headless Chrome all blocked, so it could not be read automatically). Use it if you can open it; don't guess at its contents.
- 2026-12-06: Implemented `threejs-wave-function-collapse` at `packages/wave-function-collapse` with zero-three.js core (`./core`), three.js instanced layer (`.`), and React Three Fiber wrappers (`./react`), plus vanilla and R3F demo pages using a synthetic building tileset. All 16 package tests pass (including 20×12×20 grid with 211 rotated prototypes solving in 66.5–462.9 ms, avg 318.3 ms in Node), tsup ESM+DTS build passes, full repo `tsc --noEmit` passes, TypeDoc passes with 0 warnings, and `check:manifests` / `check:options` pass. Also restored this ticket's body, which had been truncated during an earlier note append (tickets 43 and 44 remain untouched per file ownership).
- 2026-12-13: Closed. All five acceptance boxes were ticked on 2026-12-06 and the follow-ups (43 to 46) are done; nothing in the ticket asks for a human decision.
