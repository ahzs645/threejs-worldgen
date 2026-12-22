"""1 m camera-distance stitching test suite for the corner-configuration (dual-grid) tileset (Ticket 43a).

Loads the ACTUAL exported GLBs referenced by `configset.json`, assembles:
  1. All 14 non-trivial horizontal 4-bit face patterns (every compatible adjacent horizontal pair across px/nx)
  2. All 14 non-trivial vertical 4-bit face patterns (every compatible adjacent vertical pair across py/ny)
  3. All 16 key subtype-to-subtype, corner, parapet, roof, deck, and multi-block adjacent pairs

Every single pair is photographed from ~1.0 m camera distance aimed directly at the seam line at an
oblique raking angle (so geometry gaps, overlaps, normal steps, UV discontinuities, and material
mismatches are immediately visible), then composited into high-resolution labeled contact sheets.

Usage:
    blender -b --factory-startup --python scripts/blender/cfg_stitch.py -- \\
        --manifest scripts/blender/assets/cfg/configset.json \\
        --out /tmp/.../renders/43a/before
"""

import argparse
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cfg_math as CM  # noqa: E402
import cfg_render as CR  # noqa: E402

CELL_W = CM.CELL_W
CELL_H = CM.CELL_H
HALF_W = CM.HALF_W
HALF_H = CM.HALF_H


def _import_glb_baked_object(glb_path, name, store_coll):
    """Import a GLB and bake all its mesh nodes into one clean origin-centered Object in `store_coll`."""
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


def _place_cfg_byte(byte, sid, loc, lib, stage):
    """Place a spot with world byte `byte` using subtype `sid` (or its canonical base) at Blender `loc`."""
    entry = CM.CONFIG_TABLE[byte]
    c = entry["canonical"]
    if c in (0, 255):
        return None
    use_id = sid if (sid and sid in lib) else f"cfg_{CM.bits8(c)}__base_0"
    if use_id not in lib:
        return None
    rot_z, scale = CM.blender_trs_for_transform(entry["k"], entry["mirror"])
    ob = lib[use_id].copy()
    ob.location = loc
    ob.rotation_euler = (0.0, 0.0, rot_z)
    ob.scale = scale
    stage.objects.link(ob)
    return ob


def _place_raw(sid, loc, lib, stage, rot_z=0.0, scale=(1.0, 1.0, 1.0)):
    if sid not in lib:
        return None
    ob = lib[sid].copy()
    ob.location = loc
    ob.rotation_euler = (0.0, 0.0, rot_z)
    ob.scale = scale
    stage.objects.link(ob)
    return ob


def _render_tile_closeup(cam, eye, target, filepath, res_x=560, res_y=400, lens=45.0):
    sc = bpy.context.scene
    # Keep the studio key sun in the same hemisphere as the camera so +Y-facing panels (H-01, H-04,
    # H-05, H-06, H-07) receive identical 3/4 raking daylight to -Y-facing panels (H-09, H-11) rather
    # than sitting in deep backlit wall shadow!
    sun = bpy.data.objects.get("CFG Sun")
    if sun is not None:
        yaw_deg = 142.0 if (eye[1] > target[1] + 0.05) else -38.0
        sun.rotation_euler = (math.radians(50.0), 0.0, math.radians(yaw_deg))
    cam.data.lens = lens
    cam.data.clip_start = 0.05
    cam.data.clip_end = 200.0
    CR.look_at(cam, Vector(eye), Vector(target))
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.filepath = filepath
    bpy.ops.render.render(write_still=True)


def _compose_contact_sheet(panels, out_path, cols=4, title="", tile_w=560, tile_h=400):
    """Stitch `(label, png_path)` panels into one crisp labeled contact sheet."""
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
        font_lbl = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSans.ttf", 15)
    except OSError:
        try:
            font_hdr = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 22)
            font_lbl = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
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
        draw.text((x0 + 8, y0 + tile_h + 7), label, fill=(230, 234, 240), font=font_lbl)

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    canvas.save(out_path)


def _byte_for_horiz_face_px(bl, br, tl, tr):
    """Build a minimal 2x2x2 spot byte whose px (x=1) face has corners (bl, br, tl, tr) and x=0 mirrors x=1."""
    # px face in CM.face_corner_bits: (bl=(1,0,1), br=(1,0,0), tl=(1,1,1), tr=(1,1,0))
    # Mirror x=0 to match x=1 so the seam forms a clean continuous extrusion across X = +1.5!
    byte = 0
    for cx in (0, 1):
        if bl:
            byte |= 1 << CM.bit_index(cx, 0, 1)
        if br:
            byte |= 1 << CM.bit_index(cx, 0, 0)
        if tl:
            byte |= 1 << CM.bit_index(cx, 1, 1)
        if tr:
            byte |= 1 << CM.bit_index(cx, 1, 0)
    return byte


def _byte_for_vert_face_py(c00, c10, c01, c11, fill_below=True):
    """Build a spot byte whose top (y=1) face has corners (c00, c10, c01, c11)."""
    byte = 0
    for (cx, cz, val) in ((0, 0, c00), (1, 0, c10), (0, 1, c01), (1, 1, c11)):
        if val:
            byte |= 1 << CM.bit_index(cx, 1, cz)
            if fill_below:
                byte |= 1 << CM.bit_index(cx, 0, cz)
    return byte


def _byte_for_vert_face_ny(c00, c10, c01, c11, fill_above=True):
    """Build a spot byte whose bottom (y=0) face has corners (c00, c10, c01, c11)."""
    byte = 0
    for (cx, cz, val) in ((0, 0, c00), (1, 0, c10), (0, 1, c01), (1, 1, c11)):
        if val:
            byte |= 1 << CM.bit_index(cx, 0, cz)
            if fill_above:
                byte |= 1 << CM.bit_index(cx, 1, cz)
    return byte


def run_cfg_stitch(manifest_path, out_dir):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    base_dir = os.path.dirname(os.path.abspath(manifest_path))

    store = CR._make_collection("CFG_GLB_Store", hidden=True)
    lib = {}
    for cfg in manifest["configurations"]:
        for sub in cfg["subtypes"]:
            if sub.get("mesh"):
                gp = os.path.join(base_dir, sub["mesh"])
                lib[sub["id"]] = _import_glb_baked_object(gp, sub["id"], store)
    for mb in manifest.get("multiBlocks", []):
        if mb.get("mesh"):
            gp = os.path.join(base_dir, mb["mesh"])
            lib[mb["id"]] = _import_glb_baked_object(gp, mb["id"], store)

    cam, stage = CR.setup_render_scene()
    tmp_dir = os.path.join(out_dir, "_tmp_cfg_stitch")
    os.makedirs(tmp_dir, exist_ok=True)
    outputs = []

    # ---- Sheet 1: ALL 14 non-trivial horizontal face patterns (px of A meets nx of B at X = +1.50) ----
    # Each spot A is at (0,0,0), spot B is at (+3.0,0,0). Seam plane is X = +1.50.
    panels_h = []
    for pat in range(1, 15):
        bl = (pat >> 0) & 1
        br = (pat >> 1) & 1
        tl = (pat >> 2) & 1
        tr = (pat >> 3) & 1
        byte_a = _byte_for_horiz_face_px(bl, br, tl, tr)
        # B has the exact same x=0 face as A's x=1 face -> byte_b = byte_a (extruded across seam)
        byte_b = byte_a
        CR._clear_collection(stage)
        _place_cfg_byte(byte_a, None, (0.0, 0.0, 0.0), lib, stage)
        _place_cfg_byte(byte_b, None, (CELL_W, 0.0, 0.0), lib, stage)
        # Choose ~1.0 m camera target directly on the visible exterior seam at X = +1.50
        has_top = bool(tl or tr)
        has_bot = bool(bl or br)
        tz = 1.65 if (has_top and has_bot) else (2.25 if has_top else 1.35)
        # Look from empty side (-Y if br/tr is full & bl/tl empty, else +Y if reversed, else angled -Y/top)
        if (br or tr) and not (bl or tl):
            target = (1.50, 0.0, tz)
            eye = (1.50 - 0.36, -0.92, tz + 0.16)
        elif (bl or tl) and not (br or tr):
            target = (1.50, 0.0, tz)
            eye = (1.50 + 0.36, 0.92, tz + 0.16)
        elif has_bot and not has_top:
            # Roof deck seam (1,1,0,0): look down at Z = 1.60
            target = (1.50, 0.0, 1.60)
            eye = (1.50 - 0.38, -0.78, 2.25)
        elif has_top and not has_bot:
            # Soffit deck seam (0,0,1,1): look up at Z = 1.60
            target = (1.50, 0.0, 1.60)
            eye = (1.50 - 0.38, -0.82, 1.15)
        elif tl and not tr:
            # Exposed upper face on +Y (e.g. H-07 setback 1110): view from exterior +Y side!
            target = (1.50, 0.0, 1.65)
            eye = (1.50 + 0.36, 0.88, 2.02)
        else:
            target = (1.50, 0.0, 1.60)
            eye = (1.50 - 0.36, -0.88, 2.02)
        p_img = os.path.join(tmp_dir, f"h_{pat:02d}.png")
        _render_tile_closeup(cam, eye, target, p_img)
        lbl = f"H-{pat:02d} ({bl}{br}{tl}{tr}) cfg {CM.bits8(byte_a)}"
        panels_h.append((lbl, p_img))

    out_h = os.path.join(out_dir, "cfg-stitch-01-horiz-faces.png")
    _compose_contact_sheet(panels_h, out_h, cols=4, title="CFG Tileset: All 14 Non-Trivial Horizontal Face Seams (~1.0 m camera)")
    outputs.append(out_h)

    # ---- Sheet 2: ALL 14 non-trivial vertical face patterns (py of A meets ny of B at Z = 3.20) ----
    panels_v = []
    for pat in range(1, 15):
        c00 = (pat >> 0) & 1
        c10 = (pat >> 1) & 1
        c01 = (pat >> 2) & 1
        c11 = (pat >> 3) & 1
        byte_a = _byte_for_vert_face_py(c00, c10, c01, c11, fill_below=True)
        # Alternate top piece: if wall/corner, show both continuation and parapet/roof cap on alternate patterns
        cap_top = (pat in (1, 3, 7))
        byte_b = _byte_for_vert_face_ny(c00, c10, c01, c11, fill_above=not cap_top)
        CR._clear_collection(stage)
        _place_cfg_byte(byte_a, None, (0.0, 0.0, 0.0), lib, stage)
        _place_cfg_byte(byte_b, None, (0.0, 0.0, CELL_H), lib, stage)
        # Pick ~1.0 m camera on an exposed exterior side facing Z = 3.20
        if c00 and not c01:
            target = (-0.45, 0.0, CELL_H)
            eye = (-0.85, -0.92, CELL_H + 0.16)
        elif c10 and not c11:
            target = (0.45, 0.0, CELL_H)
            eye = (0.85, -0.92, CELL_H + 0.16)
        elif c01 and not c00:
            target = (-0.45, 0.0, CELL_H)
            eye = (-0.85, 0.92, CELL_H + 0.16)
        else:
            target = (0.45, 0.0, CELL_H)
            eye = (0.85, 0.92, CELL_H + 0.16)
        p_img = os.path.join(tmp_dir, f"v_{pat:02d}.png")
        _render_tile_closeup(cam, eye, target, p_img)
        lbl = f"V-{pat:02d} ({c00}{c10}{c01}{c11}) {CM.bits8(byte_a)} / {CM.bits8(byte_b)}"
        panels_v.append((lbl, p_img))

    out_v = os.path.join(out_dir, "cfg-stitch-02-vert-faces.png")
    _compose_contact_sheet(panels_v, out_v, cols=4, title="CFG Tileset: All 14 Non-Trivial Vertical Face Seams (~1.0 m camera)")
    outputs.append(out_v)

    # ---- Sheet 3: All key subtype-to-subtype & multi-block adjacent seams at ~1.0 m ----
    # Canonical 00110011 (51) has wall at Y=0 facing -Y, solid Y in [0, 0.28].
    # Canonical 00010001 (17) has solid quadrant X<0, Y>0 -> exterior faces at Y=0 (X<0) and X=0 (Y>0), so placing at
    # X = +3.0 has its X<0 wall run X in [1.5, 3.0] meeting 00110011's X in [-1.5, 1.5] at X = +1.5!
    # Canonical 01110111 (119) has empty notch X>0, Y<0 -> solid wall at Y=0 for X in [0, +1.5], so placing at X=-3.0
    # meets 00110011 at X=-1.5! Wait: let's verify bytes via VolumeGrid or exact byte!
    #   In 00110011 (51): cz=0 (Y>0) full, cz=1 (Y<0) empty.
    #   Outer corner on right (+X) of wall 51: cz=0, cx=0 full -> byte = 00010001 (17) at X = +3.0!
    #   Inner corner on left (-X) of wall 51: cz=0 full + (cx=0,cz=1) full -> byte = 01110111 (119) at X = -3.0?
    #     Wait: in 119 = 0b01110111: missing bits are b3=(1,0,1) and b7=(1,1,1) -> empty notch is cx=1 (X>0), cz=1 (Y<0)!
    #     So at X=+1.5 (px of 119), cz=0 is full and cz=1 is empty -> matches nx of 51 at X=+1.5!
    #     So 119 at (0,0,0) + 51 at (+3.0,0,0) meets cleanly at X=+1.5!
    subtype_cases = [
        ("gnd_store1 + gnd_store2", lambda: (_place_raw("cfg_00110011__ground_1", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__ground_2", (3, 0, 0), lib, stage)), (1.5, -0.05, 1.75), (1.15, -1.02, 1.88)),
        ("gnd_store1 + gnd_door", lambda: (_place_raw("cfg_00110011__ground_1", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__ground_0", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.40), (1.12, -0.95, 1.52)),
        ("gnd_plinth + gnd_outer_cor", lambda: (_place_raw("cfg_00110011__ground_3", (0, 0, 0), lib, stage), _place_raw("cfg_00010001__ground_0", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.45), (1.12, -0.94, 1.55)),
        ("gnd_store1 / wall_window (V)", lambda: (_place_raw("cfg_00110011__ground_1", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__wall_0", (0, 0, 3.2), lib, stage)), (0.0, 0.0, 3.20), (-0.36, -0.94, 3.28)),
        ("wall_win + wall_paired", lambda: (_place_raw("cfg_00110011__wall_0", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__wall_1", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.60), (1.14, -0.94, 1.72)),
        ("wall_arch + outer_pilaster", lambda: (_place_raw("cfg_00110011__wall_2", (0, 0, 0), lib, stage), _place_raw("cfg_00010001__corner_0", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.60), (1.14, -0.94, 1.72)),
        ("icorner_base + wall_win", lambda: (_place_raw("cfg_01110111__base_0", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__wall_0", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.60), (1.18, -0.95, 1.72)),
        ("wall_balcony + wall_bay", lambda: (_place_raw("cfg_00110011__wall_3", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__wall_4", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.50), (1.12, -0.96, 1.62)),
        ("fire_escape stack (V)", lambda: (_place_raw("cfg_00110011__wall_5", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__wall_5", (0, 0, 3.2), lib, stage)), (0.0, -0.40, 3.20), (-0.42, -1.35, 3.32)),
        ("ladder stack (V)", lambda: (_place_raw("cfg_00110011__wall_6", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__wall_6", (0, 0, 3.2), lib, stage)), (0.0, -0.25, 3.20), (-0.40, -1.20, 3.30)),
        ("parapet_base + parapet_ped", lambda: (_place_raw("cfg_00000011__base_0", (0, 0, 0), lib, stage), _place_raw("cfg_00000011__parapet_0", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.72), (1.12, -0.96, 1.92)),
        ("parapet_scup + corner_finial", lambda: (_place_raw("cfg_00000011__parapet_1", (0, 0, 0), lib, stage), _place_raw("cfg_00000001__parapet_0", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.75), (1.12, -0.96, 1.96)),
        ("wall_win / parapet_base (V)", lambda: (_place_raw("cfg_00110011__wall_0", (0, 0, 0), lib, stage), _place_raw("cfg_00000011__base_0", (0, 0, 3.2), lib, stage)), (0.0, 0.0, 3.20), (-0.36, -0.94, 3.32)),
        ("deck_pavers + deck_asphalt", lambda: (_place_raw("cfg_00001111__deck_0", (0, 0, 0), lib, stage), _place_raw("cfg_00001111__deck_1", (3, 0, 0), lib, stage)), (1.5, 0.0, 1.60), (1.12, -0.78, 2.25)),
        ("mb_grand_entrance + gnd_3", lambda: (_place_raw("mb_grand_entrance", (0, -1.5, 0), lib, stage), _place_raw("cfg_00110011__ground_3", (4.5, 0, 0), lib, stage)), (3.0, 0.0, 1.55), (2.62, -0.96, 1.68)),
        ("mb_loading_dock + gnd_3", lambda: (_place_raw("mb_loading_dock", (0, 0, 0), lib, stage), _place_raw("cfg_00110011__ground_3", (6.0, 0, 0), lib, stage)), (4.5, 0.0, 1.55), (4.12, -0.96, 1.68)),
    ]

    panels_s = []
    for idx, (label, builder, target, eye) in enumerate(subtype_cases):
        CR._clear_collection(stage)
        builder()
        p_img = os.path.join(tmp_dir, f"s_{idx:02d}.png")
        _render_tile_closeup(cam, eye, target, p_img)
        panels_s.append((label, p_img))

    out_s = os.path.join(out_dir, "cfg-stitch-03-subtypes-multiblocks.png")
    _compose_contact_sheet(panels_s, out_s, cols=4, title="CFG Tileset: Subtype-to-Subtype & Multi-Block Seams (~1.0 m camera)")
    outputs.append(out_s)

    # ---- Sheet 4: Roof gravel membrane 1 m vs 30 m anti-sparkle verification ----
    if "cfg_00001111__base_0" in lib:
        CR._clear_collection(stage)
        for gx in range(-2, 3):
            for gy in range(-2, 3):
                _place_raw("cfg_00001111__base_0", (gx * CELL_W, gy * CELL_W, 0.0), lib, stage)
        p_1m = os.path.join(tmp_dir, "gravel_1m.png")
        p_30m = os.path.join(tmp_dir, "gravel_30m.png")
        _render_tile_closeup(cam, (1.12, -0.78, 2.25), (1.50, 0.0, 1.60), p_1m, res_x=720, res_y=520, lens=45.0)
        _render_tile_closeup(cam, (-15.0, -24.0, 14.0), (0.0, 0.0, 1.60), p_30m, res_x=720, res_y=520, lens=45.0)
        out_g = os.path.join(out_dir, "cfg-roof-gravel-1m-30m.png")
        _compose_contact_sheet(
            [("CFG Roof Gravel Membrane at 1 m (H-03 seam)", p_1m), ("CFG Roof Gravel Membrane at 30 m (5x5 expanse)", p_30m)],
            out_g, cols=2, title="CFG Roof Gravel Membrane: 1 m Close-Up vs 30 m Distance Check", tile_w=720, tile_h=520,
        )
        outputs.append(out_g)

    # Clean up temp panel PNGs
    for fn in os.listdir(tmp_dir):
        os.remove(os.path.join(tmp_dir, fn))
    os.rmdir(tmp_dir)

    # ---- Optional 4-palette KHR_materials_variants showcase (re-imported from GLB!) ----
    v_names = manifest.get("materialVariants", [])
    if v_names:
        out_var = render_variants_showcase(manifest_path, out_dir, v_names)
        if out_var:
            outputs.append(out_var)

    print("CFG stitching sheets rendered:")
    for p in outputs:
        print(f"  {p}")
    return outputs


def render_variants_showcase(manifest_path, out_dir, variant_names):
    """Re-import exported GLBs with native KHR_materials_variants and render all building palettes side by side."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.addons["io_scene_gltf2"].preferences.KHR_materials_variants_ui = True
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    base_dir = os.path.dirname(os.path.abspath(manifest_path))

    wanted = [
        "cfg_00110011__ground_1",
        "cfg_00110011__wall_0",
        "cfg_00000011__parapet_2",
        "cfg_00010001__ground_0",
        "cfg_00010001__base_0",
        "cfg_00000001__parapet_0",
    ]
    mesh_map = {}
    for cfg in manifest["configurations"]:
        for sub in cfg["subtypes"]:
            if sub["id"] in wanted and sub.get("mesh"):
                mesh_map[sub["id"]] = os.path.join(base_dir, sub["mesh"])

    cam, stage = CR.setup_render_scene()
    tmp_dir = os.path.join(out_dir, "_tmp_cfg_variants")
    os.makedirs(tmp_dir, exist_ok=True)
    panels = []

    for vi, vname in enumerate(variant_names):
        CR._clear_collection(stage)
        placed = []
        layout = [
            ("cfg_00110011__ground_1", (0.0, 0.0, 0.0)),
            ("cfg_00110011__wall_0", (0.0, 0.0, CELL_H)),
            ("cfg_00000011__parapet_2", (0.0, 0.0, CELL_H * 2.0)),
            ("cfg_00010001__ground_0", (CELL_W, 0.0, 0.0)),
            ("cfg_00010001__base_0", (CELL_W, 0.0, CELL_H)),
            ("cfg_00000001__parapet_0", (CELL_W, 0.0, CELL_H * 2.0)),
        ]
        for sid, loc in layout:
            gp = mesh_map.get(sid)
            if not gp:
                continue
            before = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=gp)
            added = [o for o in bpy.data.objects if o not in before]
            for o in added:
                if o.parent is None:
                    o.location = (o.location.x + loc[0], o.location.y + loc[1], o.location.z + loc[2])
                if o.type == "MESH" and o.data is not None:
                    # Apply variant `vi` (`vname`) from re-imported KHR_materials_variants mesh data
                    # (all exported GLBs share exact canonical order ['default', 'brownstone', 'limestone', 'industrial'])
                    sc_vars = bpy.context.scene.gltf2_KHR_materials_variants_variants
                    for vd in getattr(o.data, "gltf2_variant_mesh_data", []):
                        for vp in vd.variants:
                            v_idx = vp.variant.variant_idx
                            v_nm = sc_vars[v_idx].name if v_idx < len(sc_vars) else vp.variant.name
                            if (v_nm == vname or v_idx == vi) and vd.material is not None:
                                if vd.material_slot_index < len(o.data.materials):
                                    o.data.materials[vd.material_slot_index] = vd.material
                    placed.append(o)
                if o.name not in stage.objects:
                    stage.objects.link(o)
                if o.name in bpy.context.scene.collection.objects:
                    bpy.context.scene.collection.objects.unlink(o)

        p_img = os.path.join(tmp_dir, f"var_{vi:02d}_{vname}.png")
        CR.frame_and_render(cam, placed, p_img, res_x=640, res_y=760, az_deg=-26.0, el_deg=14.0, lens=44.0, fill=0.84)
        panels.append((f"KHR_materials_variants[{vi}]: {vname}", p_img))

    out_path = os.path.join(out_dir, "cfg-variants-4-palettes.png")
    _compose_contact_sheet(
        panels, out_path, cols=4,
        title="CFG Tileset: Per-Building KHR_materials_variants (Re-Imported GLBs)",
        tile_w=640, tile_h=760,
    )
    for fn in os.listdir(tmp_dir):
        os.remove(os.path.join(tmp_dir, fn))
    os.rmdir(tmp_dir)
    return out_path


def main():
    argv = sys.argv[1:]
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    ap = argparse.ArgumentParser(description="1 m stitching test suite for CFG tileset")
    ap.add_argument("--manifest", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "cfg", "configset.json"))
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    run_cfg_stitch(args.manifest, args.out)


if __name__ == "__main__":
    main()
