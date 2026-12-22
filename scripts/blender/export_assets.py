"""Standalone GLB asset catalog exporter for scripts/blender/.

Exports all 44 procedural assets authored across scripts/blender/ (10 city buildings,
8 suburban buildings, 4 rural buildings, 4 rooftop clutter units, 4 RVs, 2 suburban props,
6 livestock animals, 4 farm structures/props, and 2 crop models) into compact Y-up `.glb`
meshes with SHA-256 deduplicated external WebP textures and a `catalog.json` manifest.

Usage:
    blender -b --factory-startup --python scripts/blender/export_assets.py -- \\
        --out scripts/blender/assets/catalog --validate
"""

import argparse
import json
import math
import os
import struct
import sys

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import building_types as B  # noqa: E402
import cfg_export as CFG  # noqa: E402
import city_street as C  # noqa: E402
import gd_building as G  # noqa: E402
import rural  # noqa: E402
import rural_types as R  # noqa: E402
import suburban_types as S  # noqa: E402
import suburbs  # noqa: E402
import toon_kit as K  # noqa: E402

DEFAULT_SEED = 7

REPRESENTATIVE_SIZES = {
    # City (10)
    "Brownstone": (3, 3, 4),
    "Diner": (5, 3, 1),
    "Bakery": (3, 3, 3),
    "Fire Station": (3, 4, 2),
    "Library": (5, 5, 3),
    "Office Tower": (5, 5, 11),
    "Apartments": (5, 5, 6),
    "Town Hall": (5, 4, 3),
    "Cinema": (5, 5, 2),
    "School": (5, 4, 2),
    # Suburban (8)
    "Ranch House": (5, 3, 1),
    "Colonial": (5, 3, 2),
    "Craftsman": (4, 3, 1),
    "Cape Cod": (3, 3, 1),
    "Modern Farmhouse": (4, 3, 2),
    "Mid-Century": (5, 3, 1),
    "Supermarket": (10, 8, 1),
    "RV Park Office": (3, 2, 1),
    # Rural (4)
    "Farmhouse": (3, 3, 2),
    "Barn": (3, 4, 2),
    "Machine Shed": (3, 3, 1),
    "Chicken Coop": (3, 2, 1),
}

FLOOR_ESTIMATES = {
    "Brownstone": 4,
    "Diner": 1,
    "Bakery": 3,
    "Fire Station": 2,
    "Library": 3,
    "Office Tower": 11,
    "Apartments": 6,
    "Town Hall": 3,
    "Cinema": 2,
    "School": 2,
    "Ranch House": 1,
    "Colonial": 2,
    "Craftsman": 1,
    "Cape Cod": 1,
    "Modern Farmhouse": 2,
    "Mid-Century": 1,
    "Supermarket": 1,
    "RV Park Office": 1,
    "Farmhouse": 2,
    "Barn": 2,
    "Machine Shed": 1,
    "Chicken Coop": 1,
}


def slugify(text):
    out = []
    dash = False
    for ch in text.lower():
        if ch.isalnum():
            out.append(ch)
            dash = False
        elif not dash:
            out.append("-")
            dash = True
    return "".join(out).strip("-")


def make_collection(name, parent=None, hidden=False):
    c = bpy.data.collections.new(name)
    (parent or bpy.context.scene.collection).children.link(c)
    c.hide_render = c.hide_viewport = hidden
    return c


def clear_collection(coll):
    for ob in list(coll.objects):
        data = ob.data
        bpy.data.objects.remove(ob, do_unlink=True)
        if data is not None and data.users == 0 and isinstance(data, bpy.types.Mesh):
            bpy.data.meshes.remove(data)


def clone_object_to(src, coll):
    cp = src.copy()
    cp.data = src.data.copy()
    cp.location = (0.0, 0.0, 0.0)
    cp.rotation_euler = (0.0, 0.0, 0.0)
    cp.scale = (1.0, 1.0, 1.0)
    coll.objects.link(cp)
    return cp


def realize_to_single_mesh(target_objs, stage_coll, rot_z=0.0, name="ExportAsset"):
    """Realize regular meshes and Geometry Nodes instances into one single mesh at (0, 0, z_min=0)."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    targets = {o.original for o in target_objs}

    parts = []
    for inst in dg.object_instances:
        if inst.is_instance:
            if inst.parent is None or inst.parent.original not in targets:
                continue
        else:
            if inst.object.original not in targets:
                continue

        ob_eval = inst.object
        if ob_eval.type != "MESH" or ob_eval.data is None or len(ob_eval.data.vertices) == 0:
            continue

        me = bpy.data.meshes.new_from_object(ob_eval, preserve_all_data_layers=True, depsgraph=dg)
        if me is None or len(me.vertices) == 0:
            if me is not None and me.users == 0:
                bpy.data.meshes.remove(me)
            continue

        mtx = inst.matrix_world.copy()
        me.transform(mtx)
        if mtx.determinant() < 0.0:
            me.flip_normals()
        me.update()

        tmp = bpy.data.objects.new(f"{name}_part_{len(parts)}", me)
        stage_coll.objects.link(tmp)
        parts.append(tmp)

    if not parts:
        raise RuntimeError(f"Asset {name!r} evaluated to empty geometry")

    if len(parts) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for ob in parts:
            ob.select_set(True)
        bpy.context.view_layer.objects.active = parts[0]
        bpy.ops.object.join()

    joined = parts[0]
    joined.name = name

    if abs(rot_z) > 1e-6:
        joined.data.transform(Matrix.Rotation(rot_z, 4, "Z"))
        joined.data.update()

    # Center horizontally around (0, 0) and rest base flush at z = 0 (glTF y = 0).
    verts = joined.data.vertices
    xs = [v.co.x for v in verts]
    ys = [v.co.y for v in verts]
    zs = [v.co.z for v in verts]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    min_z, max_z = min(zs), max(zs)

    cx = 0.5 * (min_x + max_x)
    cy = 0.5 * (min_y + max_y)
    joined.data.transform(Matrix.Translation(Vector((-cx, -cy, -min_z))))
    joined.data.update()

    # Ensure every face material is preserved and mesh has valid normals/bounds.
    dims_yup = [round(max_x - min_x, 3), round(max_z - min_z, 3), round(max_y - min_y, 3)]
    tris = sum(max(0, len(p.vertices) - 2) for p in joined.data.polygons)
    return joined, dims_yup, tris


def export_catalog_glb(ob, glb_path, textures_dir, tex_registry):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    os.makedirs(os.path.dirname(glb_path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=85,
    )
    CFG._externalize_glb_textures(glb_path, textures_dir, "../textures", tex_registry)


def validate_catalog(out_dir, manifest_path):
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    assets = manifest.get("assets", [])
    assert assets, "catalog.json has zero assets"
    errors = []
    for entry in assets:
        aid = entry["id"]
        glb_path = os.path.join(out_dir, entry["mesh"])
        if not os.path.isfile(glb_path):
            errors.append(f"{aid}: missing GLB at {glb_path}")
            continue
        with open(glb_path, "rb") as gf:
            raw = gf.read()
        if len(raw) < 20 or struct.unpack("<I", raw[:4])[0] != 0x46546C67:
            errors.append(f"{aid}: invalid GLB header")
            continue
        j_len, j_type = struct.unpack("<II", raw[12:20])
        if j_type != 0x4E4F534A:
            errors.append(f"{aid}: invalid GLB JSON chunk")
            continue
        gltf = json.loads(raw[20 : 20 + j_len].decode("utf-8"))
        if not gltf.get("meshes"):
            errors.append(f"{aid}: GLB contains no meshes")
        for im in gltf.get("images", []):
            uri = im.get("uri")
            if uri:
                resolved = os.path.normpath(os.path.join(os.path.dirname(glb_path), uri))
                if not os.path.isfile(resolved):
                    errors.append(f"{aid}: missing externalized texture {resolved}")
        sz = entry.get("size", [0, 0, 0])
        if min(sz) <= 0.0 or entry.get("triangles", 0) <= 0:
            errors.append(f"{aid}: degenerate size={sz} tris={entry.get('triangles')}")
    if errors:
        raise RuntimeError("Catalog validation failed:\n  " + "\n  ".join(errors))
    print(f"Validated {len(assets)} catalog GLBs and all externalized WebP textures cleanly.", flush=True)


def run_export(out_dir, only_filter="", seed=DEFAULT_SEED, do_validate=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    K._mats.clear()
    K.set_daylight(True)
    P = K.palette()

    lib = make_collection("ExportLibrary", hidden=True)
    work = make_collection("ExportWork", hidden=False)
    stage = make_collection("ExportStage", hidden=False)

    G.build_group()
    clutter = make_collection("Rooftop Clutter", lib, hidden=True)
    C.build_clutter(P, clutter)
    no_clutter = make_collection("Empty Clutter", lib, hidden=True)

    city_mods = B.build_modules(P, make_collection("City Modules", lib, hidden=True), types=B.TYPES)
    suburban_mods = B.build_modules(P, make_collection("Suburban Modules", lib, hidden=True), types=S.ALL)
    rural_mods = B.build_modules(P, make_collection("Rural Modules", lib, hidden=True), types=R.TYPES)

    misc = make_collection("Misc Assets", lib, hidden=True)
    rv_objs = suburbs.rv_models(P, misc)
    picnic_ob = suburbs.picnic_table(P, misc)
    corral_ob = suburbs.cart_corral(P, misc)
    livestock_objs = [
        ("Cow Holstein", ["holstein", "cattle", "dairy"], rural.cow(P, misc, "Cow Holstein", True, seed + 1)),
        ("Cow Brown", ["cattle", "beef", "brown"], rural.cow(P, misc, "Cow Brown", False, seed + 3)),
        ("Sheep", ["flock", "wool", "pasture"], rural.sheep(P, misc, "Sheep", seed + 4)),
        ("Pig", ["hog", "swine", "farm"], rural.pig(P, misc, "Pig")),
        ("Chicken White", ["hen", "poultry", "coop"], rural.chicken(P, misc, "White", (0.92, 0.90, 0.85))),
        ("Chicken Brown", ["hen", "poultry", "coop"], rural.chicken(P, misc, "Brown", (0.55, 0.28, 0.12))),
    ]
    corn_ob = rural.corn_stalk(misc, "Corn Stalk", 2.4, seed)
    wheat_ob = rural.wheat_tuft(misc, "Wheat Tuft", seed + 10)
    silo_objs = [
        ("Concrete Silo", ["silo", "tower", "concrete", "grain"], rural.silo(P, misc, "Silo Concrete", False)),
        ("Harvestore Silo", ["silo", "tower", "blue", "grain"], rural.silo(P, misc, "Silo Harvestore", True)),
    ]
    trough_ob = rural.trough(misc)
    bale_ob = rural.hay_bale(misc)

    jobs = []

    def add_job(asset_id, name, category, group, fn, rot_z=0.0, floors=None, tags=()):
        if only_filter and only_filter.lower() not in asset_id.lower() and only_filter.lower() not in name.lower():
            return
        jobs.append(
            dict(
                id=asset_id,
                name=name,
                category=category,
                group=group,
                fn=fn,
                rot_z=rot_z,
                floors=floors,
                tags=list(tags),
            )
        )

    # 1. Buildings (10 city + 8 suburban + 4 rural = 22)
    building_groups = [
        ("city", B.TYPES, city_mods, clutter),
        ("suburban", S.ALL, suburban_mods, clutter),
        ("rural", R.TYPES, rural_mods, no_clutter),
    ]
    for grp, types_list, mods_map, clut in building_groups:
        for idx, kind in enumerate(types_list):
            tname = kind["name"]
            slug = slugify(tname)
            size = REPRESENTATIVE_SIZES[tname]
            bseed = seed + idx * 17
            tags = [grp, "building", tname.lower(), *[w.strip() for w in kind.get("role", "").lower().split() if len(w) > 2]]
            add_job(
                f"{grp}-{slug}",
                tname,
                "building",
                grp,
                lambda k=kind, m=mods_map[tname], cl=clut, sz=size, sd=bseed: [
                    G.make_building(k["name"], k, m, cl, sd, sz, work)
                ],
                rot_z=0.0,
                floors=FLOOR_ESTIMATES.get(tname, size[2]),
                tags=tags,
            )

    # 2. Rooftop clutter (4)
    clutter_tags = {
        "Clutter AC": ("Rooftop AC Unit", ["rooftop", "hvac", "ac", "condenser"]),
        "Clutter Vent": ("Rooftop Exhaust Vent", ["rooftop", "vent", "exhaust"]),
        "Clutter Skylight": ("Rooftop Skylight", ["rooftop", "skylight", "glass"]),
        "Clutter Dish": ("Rooftop Satellite Dish", ["rooftop", "dish", "satellite", "antenna"]),
    }
    for ob in sorted(clutter.objects, key=lambda o: o.name):
        nice_name, tags = clutter_tags.get(ob.name, (ob.name, ["rooftop", "clutter"]))
        cid = slugify(ob.name)
        add_job(cid, nice_name, "prop", "clutter", lambda o=ob: [clone_object_to(o, work)], tags=tags)

    # 3. RVs (4)
    rv_tags = {
        "RV Motorhome Sand": ["rv", "motorhome", "camper", "vehicle", "sand"],
        "RV Motorhome White": ["rv", "motorhome", "camper", "vehicle", "white"],
        "RV Travel Trailer": ["rv", "trailer", "caravan", "camper", "vehicle"],
        "RV Aluminium Caravan": ["rv", "caravan", "airstream", "aluminium", "trailer", "vehicle"],
    }
    for ob in rv_objs:
        rid = slugify(ob.name)
        add_job(
            rid,
            ob.name,
            "vehicle",
            "rv",
            lambda o=ob: [clone_object_to(o, work)],
            rot_z=-math.pi / 2.0,
            tags=rv_tags.get(ob.name, ["rv", "vehicle"]),
        )

    # 4. Suburban props (2)
    add_job(
        "prop-picnic-table",
        "Picnic Table",
        "prop",
        "suburban-prop",
        lambda o=picnic_ob: [clone_object_to(o, work)],
        tags=["picnic", "table", "bench", "park", "campground"],
    )
    add_job(
        "prop-cart-corral",
        "Shopping Cart Corral",
        "prop",
        "suburban-prop",
        lambda o=corral_ob: [clone_object_to(o, work)],
        rot_z=-math.pi / 2.0,
        tags=["shopping", "cart", "corral", "supermarket", "parking"],
    )

    # 5. Livestock (6)
    for label, extra_tags, ob in livestock_objs:
        lid = f"livestock-{slugify(label)}"
        add_job(
            lid,
            label,
            "fauna",
            "livestock",
            lambda o=ob: [clone_object_to(o, work)],
            rot_z=-math.pi / 2.0,
            tags=["livestock", "animal", "farm", *extra_tags],
        )

    # 6. Farm structures & props (4)
    for label, extra_tags, ob in silo_objs:
        sid = f"farm-{slugify(label)}"
        add_job(sid, label, "structure", "farm", lambda o=ob: [clone_object_to(o, work)], tags=["farm", *extra_tags])

    add_job(
        "farm-water-trough",
        "Water Trough",
        "prop",
        "farm",
        lambda o=trough_ob: [clone_object_to(o, work)],
        tags=["farm", "trough", "water", "livestock"],
    )
    add_job(
        "farm-round-bale",
        "Round Hay Bale (Blender)",
        "prop",
        "farm",
        lambda o=bale_ob: [clone_object_to(o, work)],
        tags=["farm", "hay", "bale", "straw"],
    )

    # 7. Crops (2)
    add_job(
        "crop-corn-stalk",
        "Corn Stalk",
        "crop",
        "crop",
        lambda o=corn_ob: [clone_object_to(o, work)],
        tags=["crop", "corn", "maize", "farm"],
    )
    add_job(
        "crop-wheat-tuft",
        "Wheat Tuft",
        "crop",
        "crop",
        lambda o=wheat_ob: [clone_object_to(o, work)],
        tags=["crop", "wheat", "grain", "farm"],
    )

    os.makedirs(out_dir, exist_ok=True)
    meshes_dir = os.path.join(out_dir, "meshes")
    textures_dir = os.path.join(out_dir, "textures")
    os.makedirs(meshes_dir, exist_ok=True)
    os.makedirs(textures_dir, exist_ok=True)
    if not only_filter:
        for old in os.listdir(textures_dir):
            if old.endswith((".webp", ".png", ".jpg")):
                os.remove(os.path.join(textures_dir, old))

    tex_registry = {}
    catalog_entries = []

    total = len(jobs)
    for i, job in enumerate(jobs, 1):
        clear_collection(work)
        clear_collection(stage)
        src_objs = job["fn"]()
        joined, dims_yup, tris = realize_to_single_mesh(src_objs, stage, rot_z=job["rot_z"], name=job["id"])
        glb_rel = f"meshes/{job['id']}.glb"
        glb_path = os.path.join(out_dir, glb_rel)
        export_catalog_glb(joined, glb_path, textures_dir, tex_registry)

        entry = {
            "id": job["id"],
            "name": job["name"],
            "category": job["category"],
            "group": job["group"],
            "mesh": glb_rel,
            "size": dims_yup,
            "footprint": [dims_yup[0], dims_yup[2]],
            "tags": job["tags"],
            "triangles": tris,
        }
        if job["floors"] is not None:
            entry["floors"] = job["floors"]
        catalog_entries.append(entry)
        clear_collection(work)
        clear_collection(stage)
        print(f"[{i}/{total}] Exported {job['id']} ({dims_yup[0]:.2f}x{dims_yup[1]:.2f}x{dims_yup[2]:.2f} m, {tris} tris)", flush=True)

    manifest_path = os.path.join(out_dir, "catalog.json")
    manifest = {
        "name": "blender-world-assets",
        "version": 1,
        "assets": catalog_entries,
    }
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(f"Wrote {len(catalog_entries)} assets and {len(tex_registry)} unique WebP textures to {out_dir}.", flush=True)
    if do_validate:
        validate_catalog(out_dir, manifest_path)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "catalog"))
    ap.add_argument("--only", default="")
    ap.add_argument("--seed", type=int, default=DEFAULT_SEED)
    ap.add_argument("--validate", action="store_true")
    args = ap.parse_args(argv)
    run_export(args.out, only_filter=args.only, seed=args.seed, do_validate=args.validate)


if __name__ == "__main__":
    main()
