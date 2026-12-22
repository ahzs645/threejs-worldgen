# 93: Near and mid terrain detail is cut along straight lines every 4096 m

**Status:** resolved

**Blocked by:** None (can start immediately).

`WorldTerrain` builds the near and mid detail coordinate (`pRaw` in `packages/biomes/src/terrain-material.ts`) as
vertex-local position + `userData.detailOffset`, the chunk centre modulo `DETAIL_PERIOD = 4096`
(`packages/biomes/src/terrain.ts`). The noise it feeds (`mx_noise_float`: mid band meso/coarse/fine/grain/clump/tuft,
patches, rock grain, hill-break bump, strata and clasts) is not periodic, so where a chunk centre crosses a multiple of
4096 m (every root-tile edge on a plane, the planes x/y/z = k × 4096 on a planet) neighbouring chunks sample a field
shifted by 4096 m and the texture is cut along a straight line. The far band had the same bug through the origin
(biomes 90). Centring the wrap only moves these lines by 2 km, and a much larger period costs float32 precision for
the fine octaves (8 cm sparkle, 19 cm clasts) and the detail textures, so this needs a design choice: periodic noise
(frequencies chosen so 4096 × f is an integer, lattice hashed modulo that), a cross-fade in a band either side of
each wrap line, or a two-part (integer + fraction) coordinate per octave.

Seen on `biomes/vanilla/terrain.html?surface=plane&clean&distance=120&azimuth=3.74&elevation=0.6` (WebGPU): two
perpendicular straight cuts through the grass blotches meeting at the plane origin. Visible up to about 1 km; past
that the mid band has faded and the far band takes over.

- [x] No straight detail cut at a 4096 m line on the plane at 120 m, 400 m and 1 km in a before/after capture
- [x] Fine near octaves (sparkle, clasts, detail textures) keep their resolution
- [x] A test pins the coordinate continuity across a wrap line

## Comments

- **2026-12-08** — Found while fixing biomes 90 (far-detail seam through the origin). Close shot:
  `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3b-biomes/90-expA/biomes__vanilla__terrain.html?surface=plane&clean&distance=120&azimuth=3.74&elevation=0.6.jpg`
  (the cuts run from the upper left and from the centre down-left, through the focus).
- **2026-12-08** — Fixed with periodic noise: every near and mid octave and detail texture now tiles on the 4096 m period.
  - **Choice and why:**
    - Every near and mid octave now tiles exactly on `DETAIL_PERIOD`. The far band is untouched.
    - Why not the alternatives:
      - Periodic noise keeps the coordinate exactly as it was: chunk-local plus the centre modulo 4096 m, the same
        float32 magnitudes. So the fine octaves lose nothing.
      - It costs no extra uniforms.
      - A two-part (integer + fraction) coordinate would need per-octave CPU uniforms for every octave.
      - A cross-fade band would double the noise cost in the band and blur it.
    - `mx_noise_float` hashes its lattice with no period, so it cannot tile. The shader now uses `tiledNoise`
      (`packages/biomes/src/terrain-material.ts`): the same Perlin gradient set, fade and 0.982 scale. Its corner
      gradient comes from `mx_cell_noise_float` on the lattice cell wrapped modulo a per-axis period. The wrap is exact
      integer arithmetic in float32, plus two corrections for a rounded quotient.
    - Each octave runs at `detailCycles(f)` = round(4096·f) whole cycles per period
      (`packages/biomes/src/detail.ts`). The octaves are:
      - mid meso, coarse, fine, grain, clump and tuft
      - patches and the hill-break octaves
      - the `detailScale` ones, whose cycles are rounded live in the shader: rock grain, 8 cm sparkle, strata bedding
        and joints, scree, 19 cm clasts
    - Strata axes that run along height or a constant wrap at 4096 cells, which is out of their range.
    - The detail textures' rotations are now Pythagorean triples: 12/5/13, 35/12/37 and 20/21/29, within 0.6° of the
      old angles. Their repeats per period are rounded to a multiple of the triple's h, so a rotated tile still
      repeats a whole number of times across the period.
    - Every frequency moves by under half a cycle per 4096 m: 0.6 % for the 118 m meso octave, 0 for sparkle. Texture
      scales move 0.1-2 %.
    - `DETAIL_PERIOD` and `detailOffset` moved from `terrain.ts` to `detail.ts`.
  - **Captures** (WebGPU, `biomes/vanilla/terrain.html?surface=plane&clean&azimuth=3.74&elevation=0.6`). A/B sheet,
    rows 120 m, 400 m, 1 km and 8 m: `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3i-biomes/93-ab-sheet.jpg`.
    - Before, 120 m: the two cuts (one also through the shallow seabed).
    - Before, 400 m: one cut, clear in a high-pass (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3i-biomes/93-before/hp-400.png`).
    - Before, 8 m (`distance=8&elevation=0.5`): the origin corner, a straight-edged quadrant.
    - Before, 1 km: no line visible in this frame (the mid band is fading).
    - After: no line at any distance (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3i-biomes/93-after/hp-400.png`, `hp-1000.png`).
  - **Resolution:**
    - The coordinate is built exactly as before. The test bounds every octave's tiled frequency within 0.5 cycle per
      period of the requested one.
    - The 8 m capture keeps the same micro mottling and detail-texture grain.
  - **Test:** `packages/biomes/test/detail.test.ts`, "near detail is continuous across a 4096 m wrap line (biomes #93)".
    - For every shader octave (the `detailScale` ones at 0.5-4×), it asserts the same wrapped lattice cell and
      fraction from the chunks either side of wrap lines at 0, ±4096 m and 6.37 Mm.
    - It shows that the raw 0.0085/m falls in different cells.
    - It checks that the texture triples repeat whole.
    - It guards that plain `mx_noise_float` only reads the far coordinate.
    - It fails if `detailCycles` stops rounding.
  - **fps:** base vs fix, runs alternated A1 B1 A2 B2 (shared, loaded GPU). Shots in `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/w3i-biomes/93-A*/` and `93-B*/`.
    Terrain default and plane 1 km got two more 4 s rounds (A3 B3 A4 B4).

    | page | base | fix |
    |---|---|---|
    | terrain default | 52.1 / 50.0 / 53.2 / 54.0 | 51.2 / 45.7 / 54.3 / 52.5 |
    | heightfield | 50.5 / 54.9 | 58.9 / 47.0 |
    | plane 1 km | 30.8 / 30.7 / 29.4 / 30.6 | 31.2 / 29.5 / 30.9 / 28.3 |
    | plane 3 km | 59.9 / 59.8 | 59.9 / 59.8 |
    | plane 8 km | 59.7 / 59.6 | 59.8 / 59.7 |
    | sky 1 km | 59.9 / 59.8 | 59.8 / 59.8 |
    | sky 5 km | 60.0 / 22.5 | 59.8 / 19.1 |
    | sky 10 km | 59.9 / 46.5 | 59.8 / 59.8 |

    - No difference beyond run-to-run noise.
    - The heightfield page does not use this material, yet swung 8 fps.
    - Sky 5 km stalled in both second runs.
    - Plane 1 km (`surface=plane&clean&distance=1000`, 1.5M tris) sits at about 30 fps on the base as well.
  - **Gates:** typecheck, `npm test` 778/778 (0 skipped), `check:options`, `check:manifests` all pass.
