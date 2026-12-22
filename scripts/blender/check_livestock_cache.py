"""Self-check for the sculpted-livestock mesh cache in rural.py (common 86), in a throwaway cache directory.

    blender -b --factory-startup --python scripts/blender/check_livestock_cache.py

A cache hit must rebuild the fresh mesh exactly (every attribute, and the exported GLB byte for byte); changing the
decimate target or the sculpt code must miss; changing unrelated code must still hit.
"""

import glob
import os
import random
import shutil
import sys
import tempfile

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bake as BAKE  # noqa: E402
import rural  # noqa: E402
import toon_kit as K  # noqa: E402

BAKE.BAKED_DIR = tempfile.mkdtemp(prefix="livestock-cache-")
coll = bpy.data.collections.new("check")
bpy.context.scene.collection.children.link(coll)


def sculpt():
    sc, lm = rural._chicken_sculpt(random.Random(31))
    return sc, lm, rural._chicken_shade(True, 31, lm)


def parts(bm, uv, lm):
    rural._add_uv_ellipsoid(bm, uv, 1, lm["eyes"][0], (0.0042, 0.0042, 0.004), seg_u=8, seg_v=6)


def build(target=2600):
    """(object, cache files written by this build)."""
    before = {p: os.path.getmtime(p) for p in glob.glob(os.path.join(BAKE.BAKED_DIR, "*_mesh.npz"))}
    ob = rural._assemble_animal(sculpt, target, 64, "Check Hen", {}, parts, [rural._animal_common_mats()["eye"]], 1.0,
                                coll, "Check Hen")
    after = {p: os.path.getmtime(p) for p in glob.glob(os.path.join(BAKE.BAKED_DIR, "*_mesh.npz"))}
    return ob, [p for p in after if before.get(p) != after[p]]


def attrs(me):
    out = {"loop_start": np.array([p.loop_start for p in me.polygons])}
    for a in me.attributes:
        if a.data_type in rural._ATTR_IO and not a.name.startswith((".select", ".uv_select")):
            w, prop, dt = rural._ATTR_IO[a.data_type]
            buf = np.empty(len(a.data) * w, dt)
            a.data.foreach_get(prop, buf)
            out[a.name] = buf
    cn = np.empty(len(me.loops) * 3, np.float32)
    me.corner_normals.foreach_get("vector", cn)
    out["corner_normals"] = cn
    return out


def glb(ob, path):
    for o in bpy.context.scene.objects:
        o.select_set(o == ob)
    bpy.ops.export_scene.gltf(filepath=path, use_selection=True, export_format="GLB")
    with open(path, "rb") as f:
        return f.read()


fresh, wrote = build()
assert len(wrote) == 1, f"a cold build writes one cache file, wrote {wrote}"
K._mats.pop("Check Hen")  # make the hit build its own hide material, so its texture key is checked too
hit, wrote = build()
assert not wrote, "the second build must hit the cache"
a, b = attrs(fresh.data), attrs(hit.data)
assert a.keys() == b.keys(), (a.keys(), b.keys())
for k in a:
    assert np.array_equal(a[k], b[k]), f"attribute {k} differs on a cache hit"
tex = [ob.data.materials[0].node_tree.nodes["BaseColorTex"].image.filepath for ob in (fresh, hit)]
assert tex[0] == tex[1], f"hide texture key differs on a cache hit: {tex}"

name = fresh.name
g_fresh = glb(fresh, os.path.join(BAKE.BAKED_DIR, "fresh.glb"))
fresh.name = fresh.data.name = fresh.data.materials[0].name = "old"
hit.name = hit.data.name = name
hit.data.materials[0].name = "Check Hen"
assert g_fresh == glb(hit, os.path.join(BAKE.BAKED_DIR, "hit.glb")), "GLB of a cache hit differs"

assert len(build(target=2000)[1]) == 1, "a new decimate target must miss"

src = "def _sculpt_mesh(sc, name, target_tris):\n    return _sculpt_mesh_orig(sc, name, target_tris)\n"
rural._sculpt_mesh_orig = rural._sculpt_mesh
exec(src, rural.__dict__)  # same behaviour, different code: must miss
assert len(build()[1]) == 1, "changing code the build runs must miss"
rural._sculpt_mesh = rural._sculpt_mesh_orig

exec("def crop_group():\n    return None\n", rural.__dict__)  # code the build never runs: must still hit
assert not build()[1], "changing unrelated code must still hit"
shutil.rmtree(BAKE.BAKED_DIR)
print("check_livestock_cache: OK")
