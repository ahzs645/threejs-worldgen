# 86: Cache the sculpted livestock meshes between world builds

**Status:** resolved
**Blocked by:** None (can start immediately).

Found while doing common 36 (R53–R56). The livestock builders in `scripts/blender/rural.py` (`cow`, `sheep`, `pig`,
`chicken`) now sculpt each animal as an SDF. Then they mesh it with OpenVDB, decimate it and run Smart UV Project on
every build. The baked textures are cached (`scripts/blender/assets/baked`, keyed by mesh, UVs and shading code), but
the geometry is not. Under the same machine load, a warm `world.py --seed 3 --check` went from about 62–68 s to
67–90 s. That is roughly +13 s, almost all of it the sheep (about 4 s each) and the cows (about 1–1.6 s each).

The sculpt is deterministic per seed, so the decimated mesh, its custom normals and its UVs can be cached next to the
baked textures. Reasonable keys are the sculpt code (`_code_key`), the seed and the decimate target.

## Acceptance

- [x] Warm `blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check` time is within 2 s of
      the pre-36 baseline, measured A/B under the same load
- [x] A cache hit gives the same vertex positions, UVs and texture cache key as a fresh build
- [x] Changing the sculpt code or the decimate target misses the cache

## Comments

- **2026-12-08** — Filed by the common 36 livestock pass. A/B logs: `check-ab.log` in that pass's shot dir.
- **2026-12-09** — Implemented sculpted livestock mesh caching in `scripts/blender/rural.py` (`_deps_key`, `_save_mesh`, `_load_mesh`, `_assemble_animal`) and fixed the pre-existing `NameError: lazy` in `_baked_pbr_mat` on cold builds. Status → resolved.
  - **Cache key & invalidation.** `_deps_key` hashes generator params (`body_target`, `scale`), Blender version, and the bytecode, defaults, and closure values of `sculpt`, `parts`, `_assemble_animal`, and every `rural.py` function/class/constant reachable by name. Cached `.npz` files store vertex/edge/loop/polygon counts, `loop_start`, all mesh attributes (positions, UVs, custom split normals, material indices, sharpness), and the `geo` texture cache key. Missing hide PNGs on a mesh hit fall back to deterministic re-sculpting to re-bake them.
  - **Parity & invalidation check.** `blender -b --factory-startup --python scripts/blender/check_livestock_cache.py` passes (`check_livestock_cache: OK`): cold vs warm hen meshes have identical attributes, corner normals, hide texture filepath/key, and byte-identical exported GLB; changing `body_target` or `_sculpt_mesh` code misses the cache; changing unrelated code (`crop_group`) still hits.
  - **A/B benchmarks (`blender -b --factory-startup --python scripts/blender/world.py -- --seed 3 --check`, all `check: ok`, identical rural counts):**
    - Round 1 (load 15.8–22.3): pre-36 (`9c947c7`) **36.59 s**, pre-86 (`e7b14d9`) **46.18 s**, post-86 (`b8fca33`) **36.91 s** (+0.32 s vs pre-36, -9.27 s vs pre-86).
    - Round 2 (load 25.1–31.4): pre-36 (`9c947c7`) **35.81 s**, pre-86 (`e7b14d9`) **50.54 s**, post-86 (`b8fca33`) **37.64 s** (+1.83 s vs pre-36, -12.90 s vs pre-86).
    - 2-round mean: pre-36 **36.20 s** vs post-86 **37.28 s** (**+1.08 s**, within the 2 s budget; **-11.08 s** vs pre-86 **48.36 s**).
    - Cold → warm mesh cache on post-86 (after deleting `*_mesh.npz`): **48.08 s** cold → **38.17 s** warm (-9.91 s).
