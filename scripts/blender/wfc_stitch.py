"""1 m camera-distance stitching test suite for the Ticket 41 socket WFC tileset (Ticket 43a).

Loads the ACTUAL exported GLBs referenced by `tileset.json`, verifies every pair's socket compatibility
via `wfc_validate`, and photographs EVERY compatible horizontal and vertical socket family at ~1.0 m
camera distance aimed obliquely at the seam line, composited into crisp labeled contact sheets:
  1. `wfc-stitch-01-horiz-walls.png`   — Ground, brick, stone, siding, cornice, setback, and wing wall pairs
  2. `wfc-stitch-02-horiz-roofs.png`   — Flat parapet, pitched eave/dormer/hip/valley/gable/ridge roof pairs
  3. `wfc-stitch-03-vert-stacking.png` — Vertical floor-to-floor, corner, wing, setback, and wall-to-roof seams

Usage:
    blender -b --factory-startup --python scripts/blender/wfc_stitch.py -- \\
        --manifest scripts/blender/assets/wfc/tileset.json \\
        --out /tmp/.../renders/43a/before
"""

import argparse
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cfg_render as CR  # noqa: E402
import wfc_profiles as WP  # noqa: E402
import wfc_validate as WV  # noqa: E402

CELL_W = WP.CELL_W
CELL_H = WP.CELL_H
WALL_FACE = WP.WALL_FACE


def _import_glb_baked_object(glb_path, name, store_coll):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    bpy.context.view_layer.update()
    added = [o for o in bpy.data.objects if o not in before]
    mesh_objs = [o for o in added if o.type == "MESH" and o.data is not None and len(o.data.polygons) > 0]

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = []

    def get_mi(m):
        if m not in mats:
            mats.append(m)
        return mats.index(m)

    for ob in mesh_objs:
        mtx = ob.matrix_world.copy()
        det = mtx.determinant()
        tmp = bmesh.new()
        tmp.from_mesh(ob.data)
        bmesh.ops.transform(tmp, matrix=mtx, verts=tmp.verts)
        if det < 0.0:
            bmesh.ops.reverse_faces(tmp, faces=tmp.faces)
        src_uv = tmp.loops.layers.uv.active
        ob_mats = list(ob.data.materials)
        vmap = {v: bm.verts.new(v.co) for v in tmp.verts}
        for f in tmp.faces:
            verts = [vmap[v] for v in f.verts]
            if len(set(verts)) < 3:
                continue
            try:
                nf = bm.faces.new(verts)
            except ValueError:
                continue
            src_m = ob_mats[f.material_index] if f.material_index < len(ob_mats) else None
            nf.material_index = get_mi(src_m)
            nf.smooth = f.smooth
            if src_uv is not None:
                for sl, dl in zip(f.loops, nf.loops):
                    dl[uv_layer].uv = sl[src_uv].uv
        tmp.free()

    for o in added:
        bpy.data.objects.remove(o, do_unlink=True)

    bm.normal_update()
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        if m is not None:
            me.materials.append(m)
    out = bpy.data.objects.new(name, me)
    store_coll.objects.link(out)
    return out


def _place_wfc(tid, rot_r, loc, lib, stage):
    ob = lib[tid].copy()
    ob.location = loc
    ob.rotation_euler = (0.0, 0.0, (rot_r % 4) * math.pi * 0.5)
    ob.scale = (1.0, 1.0, 1.0)
    stage.objects.link(ob)
    return ob


def _verify_pair(by_id, id_a, rot_a, face_a, id_b, rot_b):
    opp = {"px": "nx", "nx": "px", "pz": "nz", "nz": "pz", "py": "ny", "ny": "py"}[face_a]
    sa = WV.rotated_sockets(by_id[id_a]["sockets"], rot_a)[face_a]
    sb = WV.rotated_sockets(by_id[id_b]["sockets"], rot_b)[opp]
    ok = WV.sockets_match(face_a, sa, sb)
    assert ok, f"Stitch test pair mismatch: {id_a}(r={rot_a}).{face_a}={sa} vs {id_b}(r={rot_b}).{opp}={sb}"
    return sa


def _render_closeup(cam, eye, target, filepath, res_x=560, res_y=400, lens=45.0):
    sc = bpy.context.scene
    cam.data.lens = lens
    cam.data.clip_start = 0.05
    cam.data.clip_end = 200.0
    CR.look_at(cam, Vector(eye), Vector(target))
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.filepath = filepath
    bpy.ops.render.render(write_still=True)


def _compose_contact_sheet(panels, out_path, cols=4, title="", tile_w=560, tile_h=400):
    if not panels:
        return
    rows = math.ceil(len(panels) / cols)
    pad = 14
    lbl_h = 34
    hdr_h = 46 if title else 12
    sheet_w = pad + cols * (tile_w + pad)
    sheet_h = hdr_h + rows * (tile_h + lbl_h + pad) + pad
    canvas = Image.new("RGB", (sheet_w, sheet_h), (28, 30, 34))
    draw = ImageDraw.Draw(canvas)
    try:
        font_hdr = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", 22)
        font_lbl = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSans.ttf", 14)
    except OSError:
        try:
            font_hdr = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 22)
            font_lbl = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 14)
        except OSError:
            font_hdr = ImageFont.load_default()
            font_lbl = ImageFont.load_default()

    if title:
        draw.text((pad, 12), title, fill=(238, 240, 244), font=font_hdr)

    for idx, (label, path) in enumerate(panels):
        c = idx % cols
        r = idx // cols
        x0 = pad + c * (tile_w + pad)
        y0 = hdr_h + r * (tile_h + lbl_h + pad)
        im = Image.open(path).convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS)
        canvas.paste(im, (x0, y0))
        draw.rectangle([x0, y0 + tile_h, x0 + tile_w, y0 + tile_h + lbl_h], fill=(20, 22, 26))
        draw.text((x0 + 8, y0 + tile_h + 8), label, fill=(230, 234, 240), font=font_lbl)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    canvas.save(out_path)


def run_wfc_stitch(manifest_path, out_dir):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    base_dir = os.path.dirname(os.path.abspath(manifest_path))
    by_id = {t["id"]: t for t in manifest["tiles"]}

    store = CR._make_collection("WFC_GLB_Store", hidden=True)
    lib = {}
    for t in manifest["tiles"]:
        if t.get("mesh"):
            gp = os.path.join(base_dir, t["mesh"])
            lib[t["id"]] = _import_glb_baked_object(gp, t["id"], store)

    cam, stage = CR.setup_render_scene()
    tmp_dir = os.path.join(out_dir, "_tmp_wfc_stitch")
    os.makedirs(tmp_dir, exist_ok=True)
    outputs = []

    # Offsets in Blender coordinates for face_a of tile A at (0,0,0)
    FACE_OFFSET = {
        "px": (CELL_W, 0.0, 0.0),
        "nx": (-CELL_W, 0.0, 0.0),
        "pz": (0.0, -CELL_W, 0.0),
        "nz": (0.0, CELL_W, 0.0),
        "py": (0.0, 0.0, CELL_H),
        "ny": (0.0, 0.0, -CELL_H),
    }

    # ---- Sheet 1: Horizontal wall, corner, transition & wing socket families (~1.0 m) ----
    # Note: wall face is at Y = WALL_FACE = -1.25 m; px seam is at X = +1.50 m!
    horiz_wall_cases = [
        # (label, id_a, rot_a, face_a, id_b, rot_b, target, eye)
        ("w_base: plain + arch", "ground_plain", 0, "px", "ground_window_arch", 0, (1.50, WALL_FACE, 1.50), (1.14, WALL_FACE - 0.94, 1.64)),
        ("w_base: shop + cafe", "ground_storefront_shop", 0, "px", "ground_storefront_cafe", 0, (1.50, WALL_FACE, 1.65), (1.14, WALL_FACE - 0.96, 1.78)),
        ("w_base: corner + stoop", "ground_corner_outer", 0, "px", "ground_entrance_stoop", 0, (1.50, WALL_FACE, 1.50), (1.14, WALL_FACE - 0.94, 1.64)),
        ("w_base: garage + civic", "ground_garage_sectional", 0, "px", "ground_entrance_civic", 0, (1.50, WALL_FACE, 1.50), (1.14, WALL_FACE - 0.94, 1.64)),
        ("w_base: icorner + arch", "ground_corner_inner", 0, "pz", "ground_window_arch", 3, (WALL_FACE, -1.50, 1.50), (WALL_FACE - 0.92, -1.86, 1.64)),
        ("w_brick: win_a + shutter", "upper_brick_window_a", 0, "px", "upper_brick_window_shutter", 0, (1.50, WALL_FACE, 1.60), (1.14, WALL_FACE - 0.94, 1.72)),
        ("w_brick: terrace + bay", "upper_brick_balcony_terrace", 0, "px", "upper_brick_bay", 0, (1.50, WALL_FACE, 1.55), (1.14, WALL_FACE - 0.96, 1.68)),
        ("w_brick: corner + paired", "upper_brick_corner_outer", 0, "px", "upper_brick_window_paired", 0, (1.50, WALL_FACE, 1.60), (1.14, WALL_FACE - 0.94, 1.72)),
        ("w_brick: icorner + plain", "upper_brick_corner_inner", 0, "pz", "upper_brick_plain", 3, (WALL_FACE, -1.50, 1.60), (WALL_FACE - 0.92, -1.86, 1.72)),
        ("w_stone: corner + arch", "upper_stone_corner_outer", 0, "px", "upper_stone_arch", 0, (1.50, WALL_FACE, 1.60), (1.14, WALL_FACE - 0.94, 1.72)),
        ("w_stone: arch + palladian", "upper_stone_arch", 0, "px", "upper_stone_palladian", 0, (1.50, WALL_FACE, 1.60), (1.14, WALL_FACE - 0.94, 1.72)),
        ("w_siding: corner + win", "upper_siding_corner_outer", 0, "px", "upper_siding_window", 0, (1.50, WALL_FACE, 1.60), (1.14, WALL_FACE - 0.94, 1.72)),
        ("w_siding: win + ganged", "upper_siding_window", 0, "px", "upper_siding_ganged", 0, (1.50, WALL_FACE, 1.60), (1.14, WALL_FACE - 0.94, 1.72)),
        ("w_cornice: corner + wall", "trans_cornice_corner", 0, "px", "trans_cornice_wall", 0, (1.50, WALL_FACE, 2.75), (1.14, WALL_FACE - 0.96, 2.65)),
        ("w_setback: corner + wall", "trans_setback_corner", 0, "px", "trans_setback_wall", 0, (1.50, WALL_FACE, 0.55), (1.14, WALL_FACE - 0.94, 0.85)),
        ("wing_brick: end + narrow", "upper_brick_wall_end", 0, "nz", "upper_brick_wall_narrow", 0, (WALL_FACE, 1.50, 1.60), (WALL_FACE - 0.92, 1.14, 1.72)),
    ]

    panels_1 = []
    for idx, (label, ida, ra, fa, idb, rb, target, eye) in enumerate(horiz_wall_cases):
        _verify_pair(by_id, ida, ra, fa, idb, rb)
        CR._clear_collection(stage)
        _place_wfc(ida, ra, (0.0, 0.0, 0.0), lib, stage)
        _place_wfc(idb, rb, FACE_OFFSET[fa], lib, stage)
        p_img = os.path.join(tmp_dir, f"w1_{idx:02d}.png")
        _render_closeup(cam, eye, target, p_img)
        panels_1.append((label, p_img))

    out_1 = os.path.join(out_dir, "wfc-stitch-01-horiz-walls.png")
    _compose_contact_sheet(panels_1, out_1, cols=4, title="WFC Socket Tileset: Horizontal Wall, Corner, Transition & Wing Seams (~1.0 m)")
    outputs.append(out_1)

    # ---- Sheet 2: Horizontal roof socket families (flat parapet + pitched eave/hip/valley/gable/ridge) ----
    # Optional extra neighbor tuple (id_c, rot_c, face_c) continues inner-corner wings so open tile cut-ends
    # don't cast artificial light leaks across the corner!
    horiz_roof_cases = [
        ("rflat_p: corner + edge", "roof_flat_corner", 0, "px", "roof_flat_edge", 0, (1.50, WALL_FACE, 0.62), (1.10, WALL_FACE - 0.96, 0.90), None),
        ("rflat_p: icorner + edge", "roof_flat_icorner", 0, "pz", "roof_flat_edge", 3, (WALL_FACE, -1.50, 0.62), (WALL_FACE - 0.96, -1.88, 0.90), ("roof_flat_edge", 0, "nx")),
        ("rflat_s: edge + center", "roof_flat_edge", 0, "nz", "roof_flat_center", 0, (0.0, 1.50, 0.25), (-0.42, 0.76, 0.95), None),
        ("rflat_s: hvac + skylight", "roof_flat_center_hvac", 0, "px", "roof_flat_center_skylight", 0, (1.50, 0.0, 0.30), (1.08, -0.75, 0.95), None),
        ("rflat_wing: end + mid", "roof_flat_wing_end", 0, "nz", "roof_flat_wing_mid", 0, (WALL_FACE, 1.50, 0.62), (WALL_FACE - 0.96, 1.12, 0.92), None),
        ("rflat_wing: junc + mid", "roof_flat_wing_junc", 0, "pz", "roof_flat_wing_mid", 0, (WALL_FACE, -1.50, 0.62), (WALL_FACE - 0.96, -1.88, 0.92), ("roof_flat_edge", 0, "nx")),
        ("reave_p: eave + dormer", "roof_eave_slope", 0, "px", "roof_eave_dormer", 0, (1.50, -0.95, 0.45), (1.12, -1.86, 0.85), None),
        ("reave_p: hip_cor + eave", "roof_hip_corner", 0, "px", "roof_eave_slope", 0, (1.50, -1.10, 0.35), (1.12, -1.98, 0.78), None),
        ("reave_p: valley + eave", "roof_valley_corner", 0, "pz", "roof_eave_slope", 3, (-1.10, -1.50, 0.35), (-1.98, -1.86, 0.78), None),
        ("reave_p: gable_a + eave", "roof_gable_corner_a", 0, "px", "roof_eave_slope", 0, (1.50, -1.10, 0.35), (1.12, -1.98, 0.78), None),
        ("rgable1: gable_b + peak", "roof_gable_corner_b", 0, "px", "roof_gable_peak", 0, (1.50, -1.35, 1.50), (1.10, -2.26, 1.38), None),
        ("rgable1: peak + gable_a(r1)", "roof_gable_peak", 0, "px", "roof_gable_corner_a", 1, (1.50, -1.35, 1.50), (1.10, -2.26, 1.38), None),
        ("rridge: gable_peak + ridge", "roof_gable_peak", 0, "nz", "roof_ridge", 0, (0.0, 1.50, 2.35), (-0.65, 0.82, 2.75), None),
        ("rridge: ridge + hip_end", "roof_ridge", 0, "nz", "roof_hip_ridge_end", 0, (0.0, 1.50, 2.35), (-0.65, 0.82, 2.75), None),
        ("rridge: ridge_l + ridge_t", "roof_ridge_l", 0, "px", "roof_ridge_t", 0, (1.50, 0.0, 2.35), (0.85, -0.72, 2.75), None),
        ("rslope1: eave + ridge", "roof_eave_slope", 0, "nz", "roof_ridge", 1, (0.0, 1.50, 1.62), (-0.62, 0.75, 2.15), None),
    ]

    panels_2 = []
    for idx, (label, ida, ra, fa, idb, rb, target, eye, extra) in enumerate(horiz_roof_cases):
        _verify_pair(by_id, ida, ra, fa, idb, rb)
        CR._clear_collection(stage)
        _place_wfc(ida, ra, (0.0, 0.0, 0.0), lib, stage)
        _place_wfc(idb, rb, FACE_OFFSET[fa], lib, stage)
        if extra is not None:
            idc, rc, fc = extra
            _verify_pair(by_id, ida, ra, fc, idc, rc)
            _place_wfc(idc, rc, FACE_OFFSET[fc], lib, stage)
        p_img = os.path.join(tmp_dir, f"w2_{idx:02d}.png")
        _render_closeup(cam, eye, target, p_img)
        panels_2.append((label, p_img))

    out_2 = os.path.join(out_dir, "wfc-stitch-02-horiz-roofs.png")
    _compose_contact_sheet(panels_2, out_2, cols=4, title="WFC Socket Tileset: Horizontal Roof (Flat & Pitched) Seams (~1.0 m)")
    outputs.append(out_2)

    # ---- Sheet 3: Vertical stacking socket families (py of A meets ny of B at Z = 3.20) ----
    vert_cases = [
        ("vwall: gnd_arch / brick_win", "ground_window_arch", 0, "py", "upper_brick_window_a", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.94, CELL_H + 0.14)),
        ("vwall: gnd_shop / brick_bay", "ground_storefront_shop", 0, "py", "upper_brick_bay", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.96, CELL_H + 0.14)),
        ("vwall: brick_win / brick_balc", "upper_brick_window_a", 0, "py", "upper_brick_balcony_terrace", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.96, CELL_H + 0.14)),
        ("vwall: brick_win / stone_arch", "upper_brick_window_a", 0, "py", "upper_stone_arch", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.94, CELL_H + 0.14)),
        ("vwall: brick_win / cornice", "upper_brick_window_a", 0, "py", "trans_cornice_wall", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.94, CELL_H + 0.14)),
        ("vwall: cornice / flat_edge", "trans_cornice_wall", 0, "py", "roof_flat_edge", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.96, CELL_H + 0.16)),
        ("vwall: siding_win / eave", "upper_siding_window", 0, "py", "roof_eave_slope", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.96, CELL_H + 0.12)),
        ("vwall: siding_win / gable_pk", "upper_siding_window", 0, "py", "roof_gable_peak", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.96, CELL_H + 0.14)),
        ("vcorner: gnd / brick_cor", "ground_corner_outer", 0, "py", "upper_brick_corner_outer", 0, (WALL_FACE, WALL_FACE, CELL_H), (WALL_FACE - 0.72, WALL_FACE - 0.72, CELL_H + 0.14)),
        ("vcorner: cornice / flat_cor", "trans_cornice_corner", 0, "py", "roof_flat_corner", 0, (WALL_FACE, WALL_FACE, CELL_H), (WALL_FACE - 0.74, WALL_FACE - 0.74, CELL_H + 0.16)),
        ("vcorner: siding / hip_cor", "upper_siding_corner_outer", 0, "py", "roof_hip_corner", 0, (WALL_FACE, WALL_FACE, CELL_H), (WALL_FACE - 0.74, WALL_FACE - 0.74, CELL_H + 0.14)),
        ("vcorner: siding / gable_a", "upper_siding_corner_outer", 0, "py", "roof_gable_corner_a", 0, (WALL_FACE, WALL_FACE, CELL_H), (WALL_FACE - 0.74, WALL_FACE - 0.74, CELL_H + 0.14)),
        ("vicorner: brick / flat_icor", "upper_brick_corner_inner", 0, "py", "roof_flat_icorner", 0, (WALL_FACE, WALL_FACE, CELL_H), (WALL_FACE - 0.74, WALL_FACE - 0.74, CELL_H + 0.16)),
        ("vwing_e: gnd / brick_end", "ground_wall_end", 0, "py", "upper_brick_wall_end", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.94, CELL_H + 0.14)),
        ("vwing_e: brick / flat_end", "upper_brick_wall_end", 0, "py", "roof_flat_wing_end", 0, (0.0, WALL_FACE, CELL_H), (-0.36, WALL_FACE - 0.96, CELL_H + 0.16)),
        ("vfill: fill / setback_wall", "fill_upper", 0, "py", "trans_setback_wall", 0, (0.0, WALL_FACE, CELL_H + 0.10), (-0.38, WALL_FACE - 0.94, CELL_H + 0.35)),
    ]

    panels_3 = []
    for idx, (label, ida, ra, fa, idb, rb, target, eye) in enumerate(vert_cases):
        _verify_pair(by_id, ida, ra, fa, idb, rb)
        CR._clear_collection(stage)
        _place_wfc(ida, ra, (0.0, 0.0, 0.0), lib, stage)
        _place_wfc(idb, rb, FACE_OFFSET[fa], lib, stage)
        p_img = os.path.join(tmp_dir, f"w3_{idx:02d}.png")
        _render_closeup(cam, eye, target, p_img)
        panels_3.append((label, p_img))

    out_3 = os.path.join(out_dir, "wfc-stitch-03-vert-stacking.png")
    _compose_contact_sheet(panels_3, out_3, cols=4, title="WFC Socket Tileset: Vertical Stacking Seams (~1.0 m camera)")
    outputs.append(out_3)

    # ---- Sheet 4: WFC roof gravel membrane 1 m vs 30 m anti-sparkle verification ----
    if "roof_flat_center" in lib and "roof_flat_edge" in lib:
        CR._clear_collection(stage)
        for gx in range(-2, 3):
            for gy in range(-2, 3):
                _place_wfc("roof_flat_center", 0, (gx * CELL_W, gy * CELL_W, 0.0), lib, stage)
        p_1m = os.path.join(tmp_dir, "wfc_gravel_1m.png")
        p_30m = os.path.join(tmp_dir, "wfc_gravel_30m.png")
        _render_closeup(cam, (-0.42, 0.76, 0.95), (0.0, 1.50, 0.25), p_1m, res_x=720, res_y=520, lens=45.0)
        _render_closeup(cam, (-15.0, -24.0, 13.0), (0.0, 0.0, 0.20), p_30m, res_x=720, res_y=520, lens=45.0)
        out_g = os.path.join(out_dir, "wfc-roof-gravel-1m-30m.png")
        _compose_contact_sheet(
            [("WFC Roof Gravel Membrane at 1 m (rflat_s seam)", p_1m), ("WFC Roof Gravel Membrane at 30 m (5x5 expanse)", p_30m)],
            out_g, cols=2, title="WFC Roof Gravel Membrane: 1 m Close-Up vs 30 m Distance Check", tile_w=720, tile_h=520,
        )
        outputs.append(out_g)

    # ---- Sheet 5: Pitched roof valley / hip / deck corner flashing close-up (Ticket 62) ----
    if all(k in lib for k in ("roof_valley_corner", "roof_hip_deck", "roof_hip_peak", "roof_hip_ridge_end", "roof_eave_slope", "roof_hip_corner", "roof_ridge")):
        cluster = [
            (6, 6, "roof_valley_corner", 3),
            (7, 6, "roof_hip_deck", 0),
            (8, 6, "roof_eave_slope", 1),
            (6, 5, "roof_eave_slope", 3),
            (7, 5, "roof_hip_peak", 0),
            (8, 5, "roof_eave_slope", 1),
            (5, 6, "roof_eave_slope", 2),
            (5, 7, "roof_ridge", 1),
            (6, 7, "roof_hip_ridge_end", 3),
            (7, 7, "roof_hip_peak", 0),
            (8, 7, "roof_eave_slope", 1),
            (6, 8, "roof_eave_slope", 0),
            (7, 8, "roof_eave_slope", 0),
            (8, 8, "roof_hip_corner", 1),
        ]
        CR._clear_collection(stage)
        for gx, gz, tid, r in cluster:
            _place_wfc(tid, r, ((gx - 6.5) * CELL_W, -(gz - 6.5) * CELL_W, 0.0), lib, stage)
        vh_panels = []
        p1 = os.path.join(tmp_dir, "vh_p1.png")
        _render_closeup(cam, (-1.8, 1.9, 3.3), (0.0, 0.0, 1.68), p1, res_x=640, res_y=460, lens=48.0)
        vh_panels.append(("1. Seed-4 4-way corner: valley + hip_deck + hip_peak + ridge_end", p1))
        p2 = os.path.join(tmp_dir, "vh_p2.png")
        _render_closeup(cam, (-0.75, 1.05, 2.45), (0.12, 0.12, 1.62), p2, res_x=640, res_y=460, lens=50.0)
        vh_panels.append(("2. Tight close-up (1.1 m): valley_corner + hip_deck corner miter", p2))
        p3 = os.path.join(tmp_dir, "vh_p3.png")
        _render_closeup(cam, (5.2, -5.8, 5.2), (-0.4, 0.4, 1.85), p3, res_x=640, res_y=460, lens=42.0)
        vh_panels.append(("3. Seed-4 oblique roof view (valley + hip_deck + hip_peak)", p3))

        CR._clear_collection(stage)
        _place_wfc("roof_valley_corner", 0, (-1.5, -1.5, 0.0), lib, stage)
        _place_wfc("roof_hip_deck", 0, (1.5, -1.5, 0.0), lib, stage)
        _place_wfc("roof_hip_deck", 0, (-1.5, 1.5, 0.0), lib, stage)
        _place_wfc("roof_hip_corner", 2, (1.5, 1.5, 0.0), lib, stage)
        p4 = os.path.join(tmp_dir, "vh_p4.png")
        _render_closeup(cam, (-1.3, -1.3, 2.75), (0.0, 0.0, 1.62), p4, res_x=640, res_y=460, lens=48.0)
        vh_panels.append(("4. Valley + two hip_decks + hip_corner 4-way corner", p4))

        out_vh = os.path.join(out_dir, "wfc-valley-hip-closeup.png")
        _compose_contact_sheet(
            vh_panels, out_vh, cols=2,
            title="WFC Pitched Roof Valley / Hip Corner Flashing Close-Up", tile_w=640, tile_h=460,
        )
        outputs.append(out_vh)

    for fn in os.listdir(tmp_dir):
        os.remove(os.path.join(tmp_dir, fn))
    os.rmdir(tmp_dir)

    print("WFC stitching sheets rendered:")
    for p in outputs:
        print(f"  {p}")
    return outputs


def main():
    argv = sys.argv[1:]
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    ap = argparse.ArgumentParser(description="1 m stitching test suite for WFC socket tileset")
    ap.add_argument("--manifest", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "wfc", "tileset.json"))
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    run_wfc_stitch(args.manifest, args.out)


if __name__ == "__main__":
    main()
