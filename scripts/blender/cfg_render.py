"""Self-contained EEVEE + AgX studio renderer for the corner-configuration tileset.

Produces:
  - Contact sheet of all 55 canonical base configurations (`sheet-01-base-55-all.png`)
  - Subtype contact sheets:
      `sheet-02-subtypes-walls.png`
      `sheet-03-subtypes-roofs-decks.png`
      `sheet-04-subtypes-corners-parapets-multiblocks.png`
  - 3 test buildings assembled from hand-made `VolumeGrid`s through the EXACT 256-entry
    lookup table (`cfg_math.CONFIG_TABLE`), with architectural subtype variety & multi-blocks:
      `building-01-urban-mixed-use.png`
      `building-02-courtyard-campus-overhang.png`
      `building-03-civic-stepped-tower.png`
  - Tight ~1 m seam close-ups inspecting wall-to-wall, corner, parapet & setback junctions:
      `closeup-01-facade-corner-seam.png`
      `closeup-02-parapet-setback-seam.png`

Does NOT import `city_street.py`, `building_types.py`, `suburban_types.py`, `rural_types.py`, or `rural.py`.
"""

import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cfg_math as CM  # noqa: E402
import toon_kit as K  # noqa: E402


def _make_collection(name, parent=None, hidden=False):
    c = bpy.data.collections.new(name)
    (parent or bpy.context.scene.collection).children.link(c)
    c.hide_render = c.hide_viewport = hidden
    return c


def _clear_collection(coll):
    for ob in list(coll.objects):
        data = ob.data
        bpy.data.objects.remove(ob, do_unlink=True)
        if data is not None and data.users == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Curve):
                bpy.data.curves.remove(data)


def look_at(cam, eye, target):
    cam.location = eye
    cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()


def setup_render_scene():
    """Configure EEVEE + AgX sunlit daylight studio scene, returning `(cam, stage_coll)`."""
    existing_stage = bpy.data.collections.get("CFG Stage")
    if existing_stage is not None:
        _clear_collection(existing_stage)
        return bpy.context.scene.camera, existing_stage

    sc = bpy.context.scene
    sc.render.engine = "BLENDER_EEVEE"
    for k, v in (("use_raytracing", True), ("use_shadows", True), ("taa_render_samples", 64), ("use_fast_gi", True)):
        try:
            setattr(sc.eevee, k, v)
        except (AttributeError, TypeError):
            pass
    sc.view_settings.view_transform = "AgX"
    for look in ("AgX - Punchy", "Punchy"):
        try:
            sc.view_settings.look = look
            break
        except TypeError:
            pass

    world = bpy.data.worlds.new("CFG Studio Sky")
    sc.world = world
    nt = world.node_tree
    ambient = nt.nodes["Background"]
    ambient.inputs["Color"].default_value = (0.64, 0.74, 0.90, 1.0)
    ambient.inputs["Strength"].default_value = 0.58
    sky = nt.nodes.new("ShaderNodeBackground")
    sky.inputs["Color"].default_value = (0.34, 0.62, 0.96, 1.0)
    sky.inputs["Strength"].default_value = 1.05
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(nt.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"], mix.inputs[0])
    nt.links.new(ambient.outputs[0], mix.inputs[1])
    nt.links.new(sky.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], nt.nodes["World Output"].inputs["Surface"])

    sun = bpy.data.objects.new("CFG Sun", bpy.data.lights.new("CFG Sun", "SUN"))
    sun.data.energy = 5.4
    sun.data.angle = math.radians(2.8)
    sun.data.color = (1.0, 0.92, 0.80)
    sun.rotation_euler = (math.radians(50), 0.0, math.radians(-38))
    sc.collection.objects.link(sun)

    cam = bpy.data.objects.new("CFG Camera", bpy.data.cameras.new("CFG Camera"))
    sc.collection.objects.link(cam)
    sc.camera = cam

    ground_coll = _make_collection("CFG Studio Ground", hidden=False)
    m_gnd = bpy.data.materials.new("CFG Neutral Ground")
    m_gnd.use_nodes = True
    bsdf = m_gnd.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.34, 0.35, 0.34, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.92
    p = K.Part()
    p.box((-400.0, -400.0, -0.5), (400.0, 400.0, 0.0), m_gnd, bevel=False)
    g_ob = p.obj("Studio Ground", ground_coll, bevel=0.0, segments=1)
    g_ob.location.z = -0.002

    stage = _make_collection("CFG Stage", hidden=False)
    return cam, stage


def _bounds_of(objs):
    mins = Vector((float("inf"), float("inf"), float("inf")))
    maxs = Vector((float("-inf"), float("-inf"), float("-inf")))
    found = False
    for ob in objs:
        if ob.type not in ("MESH", "FONT", "CURVE"):
            continue
        if ob.type == "MESH" and len(ob.data.vertices) == 0:
            continue
        for corner in ob.bound_box:
            w = ob.matrix_world @ Vector(corner)
            mins.x = min(mins.x, w.x)
            mins.y = min(mins.y, w.y)
            mins.z = min(mins.z, w.z)
            maxs.x = max(maxs.x, w.x)
            maxs.y = max(maxs.y, w.y)
            maxs.z = max(maxs.z, w.z)
            found = True
    if not found:
        return Vector((-1, -1, 0)), Vector((1, 1, 2))
    return mins, maxs


def frame_and_render(cam, objs, filepath, res_x=1800, res_y=1200, az_deg=-34.0, el_deg=24.0, lens=48.0, fill=0.82):
    bpy.context.view_layer.update()
    mins, maxs = _bounds_of(objs)
    center = (mins + maxs) * 0.5
    az = math.radians(az_deg)
    el = math.radians(el_deg)
    fwd = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el))).normalized()
    right = Vector((0.0, 0.0, 1.0)).cross(fwd)
    right = Vector((1.0, 0.0, 0.0)) if right.length < 1e-5 else right.normalized()
    up = fwd.cross(right).normalized()

    cam.data.lens = lens
    cam.data.sensor_fit = "HORIZONTAL"
    tan_h = (cam.data.sensor_width * 0.5) / lens
    tan_v = tan_h / (res_x / res_y)
    corners = [
        Vector((x, y, z)) - center
        for x in (mins.x, maxs.x)
        for y in (mins.y, maxs.y)
        for z in (mins.z, maxs.z)
    ]
    dist = 1.0
    for c in corners:
        depth = c.dot(fwd)
        dist = max(dist, depth + abs(c.dot(right)) / (tan_h * fill), depth + abs(c.dot(up)) / (tan_v * fill))
    eye = center + fwd * dist
    look_at(cam, eye, center)
    cam.data.clip_start = max(0.05, dist * 0.004)
    cam.data.clip_end = max(600.0, dist * 10.0)

    sc = bpy.context.scene
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.filepath = filepath
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    bpy.ops.render.render(write_still=True)


def _make_label(text, location, size, coll, mat_label):
    cu = bpy.data.curves.new(f"Lbl_{text}", "FONT")
    cu.body = text
    cu.size = size
    cu.extrude = 0.012
    cu.align_x = "CENTER"
    cu.align_y = "TOP"
    cu.materials.append(mat_label)
    ob = bpy.data.objects.new(f"Lbl_{text}", cu)
    ob.location = location
    coll.objects.link(ob)
    return ob


def _make_placeholder_cube(name, loc, coll, mat_ph, solid=False):
    """Subtle wireframe/pedestal marker for 00000000 (empty) and 11111111 (full interior) on the 55-config sheet."""
    p = K.Part()
    if solid:
        p.box((-0.65, -0.65, 0.05), (0.65, 0.65, 1.35), mat_ph, bevel=False)
    else:
        # Thin ground outline frame
        p.box((-0.85, -0.85, 0.01), (0.85, -0.75, 0.08), mat_ph, bevel=False)
        p.box((-0.85, 0.75, 0.01), (0.85, 0.85, 0.08), mat_ph, bevel=False)
        p.box((-0.85, -0.75, 0.01), (-0.75, 0.75, 0.08), mat_ph, bevel=False)
        p.box((0.75, -0.75, 0.01), (0.85, 0.75, 0.08), mat_ph, bevel=False)
    ob = p.obj(name, coll, bevel=0.0, segments=1)
    ob.location = loc
    return ob


def _place_clone(src_obj, stage, loc, rot_z=0.0, scale=(1.0, 1.0, 1.0)):
    ob = src_obj.copy()
    ob.location = loc
    ob.rotation_euler = (0.0, 0.0, rot_z)
    ob.scale = scale
    stage.objects.link(ob)
    return ob


# ---- Contact Sheets -------------------------------------------------------------------------------------------------

def render_contact_sheets(exported_objs, out_dir):
    cam, stage = setup_render_scene()
    mat_lbl = bpy.data.materials.new("CFG Sheet Label")
    mat_lbl.use_nodes = True
    bsdf = mat_lbl.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.04, 0.04, 0.05, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.85

    mat_ph = bpy.data.materials.new("CFG Placeholder Marker")
    mat_ph.use_nodes = True
    bsdf_p = mat_ph.node_tree.nodes["Principled BSDF"]
    bsdf_p.inputs["Base Color"].default_value = (0.22, 0.24, 0.27, 1.0)
    bsdf_p.inputs["Roughness"].default_value = 0.75

    rendered = []

    # Sheet 1: ALL 55 canonical base configurations (8 cols x 7 rows, generous pitch so all 55 labels are 100% clear)
    _clear_collection(stage)
    objs = []
    cols = 8
    pitch_x, pitch_y = 5.0, 7.6
    for idx, c_byte in enumerate(CM.CANONICAL_BYTES):
        bstr = CM.bits8(c_byte)
        sid = f"cfg_{bstr}__base_0"
        c = idx % cols
        r = idx // cols
        x = c * pitch_x
        y = -r * pitch_y
        if sid in exported_objs:
            objs.append(_place_clone(exported_objs[sid], stage, (x, y, 0.0)))
        else:
            objs.append(_make_placeholder_cube(f"PH_{bstr}", (x, y, 0.0), stage, mat_ph, solid=(c_byte == 255)))
        lbl_txt = f"{bstr} ({'empty' if c_byte == 0 else 'full'})" if c_byte in (0, 255) else bstr
        objs.append(_make_label(lbl_txt, (x, y - 2.15, 0.04), 0.42, stage, mat_lbl))
    p1 = os.path.join(out_dir, "sheet-01-base-55-all.png")
    frame_and_render(cam, objs, p1, res_x=2400, res_y=1800, az_deg=-15.0, el_deg=48.0, lens=54.0, fill=0.86)
    rendered.append(p1)

    # Sheet 2: All 17 wall (`00110011`) subtypes
    wall_ids = [
        "cfg_00110011__base_0",
        "cfg_00110011__wall_0", "cfg_00110011__wall_1", "cfg_00110011__wall_2",
        "cfg_00110011__wall_3", "cfg_00110011__wall_4", "cfg_00110011__wall_5",
        "cfg_00110011__wall_6", "cfg_00110011__wall_7", "cfg_00110011__wall_8",
        "cfg_00110011__wall_9", "cfg_00110011__wall_10",
        "cfg_00110011__ground_0", "cfg_00110011__ground_1", "cfg_00110011__ground_2",
        "cfg_00110011__ground_3", "cfg_00110011__ground_4",
    ]
    _clear_collection(stage)
    objs = []
    cols = 6
    for idx, sid in enumerate(wall_ids):
        if sid not in exported_objs:
            continue
        x = (idx % cols) * 4.8
        y = -(idx // cols) * 7.8
        objs.append(_place_clone(exported_objs[sid], stage, (x, y, 0.0)))
        objs.append(_make_label(sid.replace("cfg_00110011__", ""), (x, y - 1.95, 0.04), 0.36, stage, mat_lbl))
    p2 = os.path.join(out_dir, "sheet-02-subtypes-walls.png")
    frame_and_render(cam, objs, p2, res_x=2200, res_y=1450, az_deg=-18.0, el_deg=34.0, lens=50.0, fill=0.84)
    rendered.append(p2)

    # Sheet 3: All 12 roof & ground-deck (`00001111`) subtypes
    roof_ids = [
        "cfg_00001111__base_0",
        "cfg_00001111__roof_0", "cfg_00001111__roof_1", "cfg_00001111__roof_2",
        "cfg_00001111__roof_3", "cfg_00001111__roof_4", "cfg_00001111__roof_5",
        "cfg_00001111__roof_6",
        "cfg_00001111__deck_0", "cfg_00001111__deck_1", "cfg_00001111__deck_2",
        "cfg_00001111__deck_3",
    ]
    _clear_collection(stage)
    objs = []
    cols = 4
    for idx, sid in enumerate(roof_ids):
        if sid not in exported_objs:
            continue
        x = (idx % cols) * 4.5
        y = -(idx // cols) * 5.6
        objs.append(_place_clone(exported_objs[sid], stage, (x, y, 0.0)))
        objs.append(_make_label(sid.replace("cfg_00001111__", ""), (x, y - 1.85, 0.04), 0.34, stage, mat_lbl))
    p3 = os.path.join(out_dir, "sheet-03-subtypes-roofs-decks.png")
    frame_and_render(cam, objs, p3, res_x=2000, res_y=1350, az_deg=-26.0, el_deg=42.0, lens=50.0, fill=0.84)
    rendered.append(p3)

    # Sheet 4: Corner/Parapet/Setback subtypes + all 4 Multi-Blocks
    misc_ids = [
        "cfg_00010001__base_0", "cfg_00010001__corner_0", "cfg_00010001__corner_1", "cfg_00010001__ground_0",
        "cfg_01110111__base_0", "cfg_01110111__icorner_0", "cfg_01110111__ground_0",
        "cfg_00000011__base_0", "cfg_00000011__parapet_0", "cfg_00000011__parapet_1", "cfg_00000011__parapet_2",
        "cfg_00000001__base_0", "cfg_00000001__parapet_0", "cfg_00000001__parapet_1",
        "cfg_00111111__base_0", "cfg_00111111__ground_0",
    ]
    mb_ids = ["mb_grand_entrance", "mb_loading_dock", "mb_rooftop_water_tower", "mb_corner_tower_cap"]
    _clear_collection(stage)
    objs = []
    cols = 6
    for idx, sid in enumerate(misc_ids):
        if sid not in exported_objs:
            continue
        x = (idx % cols) * 5.0
        y = -(idx // cols) * 7.2
        objs.append(_place_clone(exported_objs[sid], stage, (x, y, 0.0)))
        objs.append(_make_label(sid.replace("cfg_", ""), (x, y - 2.05, 0.04), 0.30, stage, mat_lbl))
    # Row 4: the 4 multi-blocks spaced generously
    mb_xs = [-1.0, 8.2, 15.6, 22.4]
    for mb_id, mx in zip(mb_ids, mb_xs):
        if mb_id not in exported_objs:
            continue
        my = -25.0
        objs.append(_place_clone(exported_objs[mb_id], stage, (mx, my, 0.0)))
        objs.append(_make_label(mb_id, (mx, my - 3.6, 0.04), 0.40, stage, mat_lbl))
    p4 = os.path.join(out_dir, "sheet-04-subtypes-corners-parapets-multiblocks.png")
    frame_and_render(cam, objs, p4, res_x=2200, res_y=1550, az_deg=-20.0, el_deg=38.0, lens=48.0, fill=0.84)
    rendered.append(p4)

    _clear_collection(stage)
    return rendered


# ---- Volume-to-Building Assembly via the 256-entry lookup table (`CM.CONFIG_TABLE`) ---------------------------------

def _assemble_volume_building(grid, exported_objs, stage, subtype_picker, multiblocks=None):
    """Assemble a building from `VolumeGrid` using the EXACT 256-entry `CM.CONFIG_TABLE` lookup.

    `multiblocks` is a list of `(mb_id, (sx0, sy0, sz0), (sx_sz, sy_sz, sz_sz), rot_z)` whose covered
    spots are reserved (skipped by normal spot spawning) just like Ticket 46's multi-block stamper.
    """
    reserved = set()
    objs = []
    for mb_id, (sx0, sy0, sz0), (dx, dy, dz), rot_z in (multiblocks or []):
        for y in range(sy0, sy0 + dy):
            for z in range(sz0, sz0 + dz):
                for x in range(sx0, sx0 + dx):
                    reserved.add((x, y, z))
        # Center of the (dx, dy, dz) spot footprint in Blender world coords (x_b = x_g, y_b = -z_g, z_b = y_g)
        cx = (sx0 + (dx - 1) * 0.5) * CM.CELL_W
        cy = -(sz0 + (dz - 1) * 0.5) * CM.CELL_W
        cz = sy0 * CM.CELL_H
        objs.append(_place_clone(exported_objs[mb_id], stage, (cx, cy, cz), rot_z=rot_z))

    for sx, sy, sz, byte, entry in grid.spot_entries():
        if (sx, sy, sz) in reserved:
            continue
        c = entry["canonical"]
        if c == 0 or c == 255:
            continue
        sid = subtype_picker(sx, sy, sz, byte, entry)
        if sid not in exported_objs:
            sid = f"cfg_{CM.bits8(c)}__base_0"
        rot_z, scale = CM.blender_trs_for_transform(entry["k"], entry["mirror"])
        loc = (sx * CM.CELL_W, -sz * CM.CELL_W, sy * CM.CELL_H)
        objs.append(_place_clone(exported_objs[sid], stage, loc, rot_z=rot_z, scale=scale))

    return objs


def render_test_buildings(exported_objs, out_dir):
    """Assemble and render 3 distinct photoreal test buildings from hand-made `VolumeGrid`s + 2 tight 1 m seam close-ups."""
    cam, stage = setup_render_scene()
    rendered = []

    # ---- Building 1: Urban Mixed-Use Corner Block with 2-Storey Setback Penthouse, Fire Escape, Storefronts & Water Tower ----
    # Volume points: 9 x 7 x 9 -> spots: 8 x 6 x 8
    g1 = CM.VolumeGrid(9, 7, 9)
    # Main building volume: x in 2..6 (5 pts -> 15 m), z in 2..6 (5 pts -> 15 m), y in 0..2
    g1.fill_box(2, 0, 2, 7, 3, 7, 1)
    # Stepped 2-storey upper penthouse: x in 3..5, z in 2..4, y in 3..4 (gives full windowed upper storey!)
    g1.fill_box(3, 3, 2, 6, 5, 5, 1)

    def pick_b1(sx, sy, sz, byte, entry):
        c = entry["canonical"]
        if c == 51:  # Wall
            if sy == 0:
                if sz == 6 and sx == 2:
                    return "cfg_00110011__ground_1"  # burgundy/cream shop storefront
                if sz == 6 and sx == 3:
                    return "cfg_00110011__ground_4"  # navy/cream boutique storefront
                if sz == 6 and sx == 4:
                    return "cfg_00110011__ground_0"  # civic entrance door
                if sz == 6 and sx == 5:
                    return "cfg_00110011__ground_2"  # forest-green/cream cafe storefront
                return "cfg_00110011__ground_3"
            # Stacked wrought-iron fire escape clearly visible on the west (-X) facade (sx == 1, sz == 4)!
            if sx == 1 and sz == 4 and sy in (1, 2):
                return "cfg_00110011__wall_5"
            if sz == 6 and sx == 3 and sy == 1:
                return "cfg_00110011__wall_4"  # canted bay window
            if sz == 6 and sx == 4 and sy in (1, 2):
                return "cfg_00110011__wall_3"  # Juliet balcony
            if sz == 6 and sx == 2 and sy == 1:
                return "cfg_00110011__wall_9"  # shuttered window with flower box
            if sy == 3:
                return "cfg_00110011__wall_8" if (sx + sz) % 2 == 0 else "cfg_00110011__wall_2"
            if (sx + sy + sz) % 3 == 0:
                return "cfg_00110011__wall_1"  # paired shuttered windows
            if (sx + sy + sz) % 3 == 1:
                return "cfg_00110011__wall_0"  # single sash window
            return "cfg_00110011__wall_2"      # arched keystone window
        if c == 17:  # Outer corner
            return "cfg_00010001__ground_0" if sy == 0 else ("cfg_00010001__corner_1" if sy >= 3 else "cfg_00010001__base_0")
        if c == 119:  # Inner corner
            return "cfg_01110111__ground_0" if sy == 0 else "cfg_01110111__base_0"
        if c == 3:  # Parapet edge: clean belt-course base_0 on lower terrace (sy==2), corbels ONLY under crown cornice (sy>=4)!
            if sy < 4:
                if sx == 4 and sz == 6:
                    return "cfg_00000011__base_0"
                return "cfg_00000011__base_0"
            if sx == 4 and sz == 4:
                return "cfg_00000011__parapet_0"
            if (sx + sz) % 3 == 1:
                return "cfg_00000011__parapet_1"
            return "cfg_00000011__parapet_2"
        if c == 1:  # Parapet corner: clean belt-course on lower terrace, corbelled finial on top crown!
            return "cfg_00000001__parapet_0" if sy >= 4 else "cfg_00000001__base_0"
        if c == 15:  # Roof deck
            if (sx, sz) == (4, 5):
                return "cfg_00001111__roof_2"  # skylight
            if (sx, sz) == (2, 5):
                return "cfg_00001111__roof_1"  # HVAC
            if (sx, sz) == (3, 5):
                return "cfg_00001111__roof_4"  # green roof
            if (sx, sz) == (4, 3):
                return "cfg_00001111__roof_0"  # roof hatch
            if (sx, sz) == (3, 3):
                return "cfg_00001111__roof_3"  # solar panels
            return "cfg_00001111__base_0"
        return f"cfg_{CM.bits8(c)}__base_0"

    # Stamp Rooftop Water Tower multi-block at penthouse roof spot (sx=3, sy=4, sz=2)
    assert g1.spot_byte(3, 4, 2) == 15 and g1.spot_byte(3, 5, 2) == 0
    _clear_collection(stage)
    b1_objs = _assemble_volume_building(
        g1, exported_objs, stage, pick_b1,
        multiblocks=[("mb_rooftop_water_tower", (3, 4, 2), (1, 2, 1), 0.0)],
    )
    p_b1 = os.path.join(out_dir, "building-01-urban-mixed-use.png")
    frame_and_render(cam, b1_objs, p_b1, res_x=1800, res_y=1200, az_deg=-38.0, el_deg=23.0, lens=44.0, fill=0.82)
    rendered.append(p_b1)

    # Seam close-up 1 (~1.8 m from front-left outer corner + storefront + wall-to-wall + floor-slab junction)
    # Front-left outer corner is at (sx=1, sz=6) -> corner edge at x_b = 3.0, y_b = -18.0, z_b = 3.2!
    target1 = Vector((4.6, -18.0, 3.2))
    eye1 = Vector((2.6, -21.2, 3.6))
    cam.data.lens = 50.0
    look_at(cam, eye1, target1)
    cam.data.clip_start = 0.05
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = 1600, 1100
    p_c1 = os.path.join(out_dir, "closeup-01-facade-corner-seam.png")
    sc.render.filepath = p_c1
    bpy.ops.render.render(write_still=True)
    rendered.append(p_c1)

    # Seam close-up 2 (~1.8 m from parapet + cornice + scupper + corner finial + setback junction at Z ~ 8.0 m)
    target2 = Vector((16.5, -18.0, 8.1))
    eye2 = Vector((19.0, -20.5, 9.2))
    look_at(cam, eye2, target2)
    p_c2 = os.path.join(out_dir, "closeup-02-parapet-setback-seam.png")
    sc.render.filepath = p_c2
    bpy.ops.render.render(write_still=True)
    rendered.append(p_c2)

    # ---- Building 2: L-Shaped Courtyard & Overhang Campus with Loading Dock Multi-Block & Ground Decks ----
    # Volume points: 10 x 5 x 10 -> spots: 9 x 4 x 9
    # Ground courtyard deck at y=0 across x in 1..8, z in 1..8 (gives paved/asphalt/grass/planter ground decks!)
    # L-shaped 3-storey building rising at y=1..2 + cantilevered upper wing overhang at y=2!
    g2 = CM.VolumeGrid(10, 5, 10)
    # Ground slab everywhere in yard (y=0)
    g2.fill_box(1, 0, 1, 9, 1, 9, 1)
    # Main back wing: x in 1..8, z in 1..4, y in 0..3 (full height)
    g2.fill_box(1, 0, 1, 9, 3, 5, 1)
    # Right wing forming L-courtyard: x in 5..8, z in 4..8, y in 0..3
    g2.fill_box(5, 0, 4, 9, 3, 9, 1)
    # Cantilevered bridge/overhang projecting out over courtyard at y=2: x in 2..5, z in 5..7
    g2.fill_box(2, 2, 5, 5, 3, 7, 1)
    # Carve ground under loading dock at front-back-west (x in 1..4, z=5..9 is courtyard ground deck!)

    def pick_b2(sx, sy, sz, byte, entry):
        c = entry["canonical"]
        if c == 15:  # Roof or Ground Deck
            if sy == 0:
                if sx == 2 and sz == 6:
                    return "cfg_00001111__deck_3"  # raised plaza planter
                if sx == 3 and sz == 6:
                    return "cfg_00001111__deck_2"  # lawn grass
                if sz == 7:
                    return "cfg_00001111__deck_1"  # asphalt drive lane
                return "cfg_00001111__deck_0"      # stone pavers courtyard
            # Upper roof
            if (sx, sz) == (6, 2):
                return "cfg_00001111__roof_4"      # green roof
            if (sx, sz) == (7, 2):
                return "cfg_00001111__roof_3"      # solar panels
            if (sx, sz) == (6, 6):
                return "cfg_00001111__roof_1"      # HVAC
            if (sx, sz) == (3, 2):
                return "cfg_00001111__roof_5"      # roof vents
            return "cfg_00001111__base_0"
        if c == 51:
            if sx == 4 and sz == 6 and sy == 1:
                return "cfg_00110011__wall_6"      # utility service ladder
            if sx == 2 and sz == 4 and sy == 1:
                return "cfg_00110011__wall_7"      # louvered vent grille
            return "cfg_00110011__wall_1" if (sx + sz) % 2 == 0 else "cfg_00110011__wall_0"
        if c == 119:
            return "cfg_01110111__icorner_0" if sy == 1 else "cfg_01110111__base_0"
        if c == 63:  # Setback / ground step edge
            return "cfg_00111111__ground_0" if (sy == 0 and (sx + sz) % 2 == 0) else "cfg_00111111__base_0"
        if c == 3:
            # Clean belt-course parapet (no corbels!) on ground courtyard wall (sy==0);
            # corbelled crown cornice ONLY on the main roof parapet (sy>=2)!
            if sy == 0:
                return "cfg_00000011__base_0"
            return "cfg_00000011__parapet_1" if (sx + sz) % 2 == 0 else "cfg_00000011__parapet_2"
        if c == 1:
            return "cfg_00000001__base_0" if sy == 0 else "cfg_00000001__parapet_1"
        return f"cfg_{CM.bits8(c)}__base_0"

    # Also test Loading Dock on a 3-spot clean wall bay (we place a clean ground bay without yard under z=9:
    # at sz=8, sx=5..7, y=0..1, points z=8 are full (1), z=9 are empty (0)! Let's verify spot_byte == 51!)
    assert g2.spot_byte(5, 0, 8) == 51 and g2.spot_byte(6, 0, 8) == 51 and g2.spot_byte(7, 0, 8) == 51
    _clear_collection(stage)
    b2_objs = _assemble_volume_building(
        g2, exported_objs, stage, pick_b2,
        multiblocks=[("mb_loading_dock", (5, 0, 8), (3, 1, 1), 0.0)],
    )
    p_b2 = os.path.join(out_dir, "building-02-courtyard-campus-overhang.png")
    frame_and_render(cam, b2_objs, p_b2, res_x=1800, res_y=1200, az_deg=-42.0, el_deg=28.0, lens=42.0, fill=0.80)
    rendered.append(p_b2)

    # ---- Building 3: Civic Stepped Hall with Grand Entrance Portico & Corner Tower Cap Multi-Blocks ----
    # Volume points: 9 x 6 x 8 -> spots: 8 x 5 x 7
    g3 = CM.VolumeGrid(9, 6, 8)
    # Main 6x4 civic block (x in 1..6, z in 1..4, y in 0..2)
    g3.fill_box(1, 0, 1, 7, 3, 5, 1)
    # Recessed upper east pavilion wing (x in 4..6, z in 1..3, y = 3)
    g3.fill_box(4, 3, 1, 7, 4, 4, 1)

    def pick_b3(sx, sy, sz, byte, entry):
        c = entry["canonical"]
        if c == 51:
            if sy == 0:
                return "cfg_00110011__ground_3"
            if sy == 1:
                return "cfg_00110011__wall_2" if (sx + sz) % 2 == 0 else "cfg_00110011__wall_3"
            return "cfg_00110011__wall_1"
        if c == 17:
            return "cfg_00010001__ground_0" if sy == 0 else "cfg_00010001__corner_0"
        if c == 3:
            # Clean belt-course on lower podium roof (sy==2), corbelled crown + pediment ONLY on upper crown (sy>=3)
            if sy < 3:
                return "cfg_00000011__base_0"
            if sz == 4 and sx in (2, 3):
                return "cfg_00000011__parapet_0"
            return "cfg_00000011__parapet_2"
        if c == 1:
            return "cfg_00000001__base_0" if sy < 3 else "cfg_00000001__parapet_1"
        if c == 15:
            return "cfg_00001111__roof_2" if sx == 2 else "cfg_00001111__base_0"
        return f"cfg_{CM.bits8(c)}__base_0"

    # Verify multi-block slots match required spotBytes:
    # 1. Grand Entrance [2, 1, 2] at (sx=2, sy=0, sz=4): spots (2,0,4)=51, (3,0,4)=51, (2,0,5)=0, (3,0,5)=0!
    assert g3.spot_byte(2, 0, 4) == 51 and g3.spot_byte(3, 0, 4) == 51
    assert g3.spot_byte(2, 0, 5) == 0 and g3.spot_byte(3, 0, 5) == 0
    # 2. Corner Tower Cap [2, 2, 1] at (sx=5, sy=3, sz=3): spots (5,3,3)=3 (parapet edge), (6,3,3)=1 (parapet corner), top=0,0!
    assert g3.spot_byte(5, 3, 3) == 3 and g3.spot_byte(6, 3, 3) == 1
    assert g3.spot_byte(5, 4, 3) == 0 and g3.spot_byte(6, 4, 3) == 0

    _clear_collection(stage)
    b3_objs = _assemble_volume_building(
        g3, exported_objs, stage, pick_b3,
        multiblocks=[
            ("mb_grand_entrance", (2, 0, 4), (2, 1, 2), 0.0),
            ("mb_corner_tower_cap", (5, 3, 3), (2, 2, 1), 0.0),
        ],
    )
    p_b3 = os.path.join(out_dir, "building-03-civic-stepped-tower.png")
    frame_and_render(cam, b3_objs, p_b3, res_x=1800, res_y=1200, az_deg=-30.0, el_deg=22.0, lens=44.0, fill=0.80)
    rendered.append(p_b3)

    _clear_collection(stage)
    return rendered


def render_all_deliverables(manifest, exported_objs, out_dir):
    """Render all required contact sheets, test buildings, and ~1 m seam close-ups."""
    os.makedirs(out_dir, exist_ok=True)
    paths = []
    paths.extend(render_contact_sheets(exported_objs, out_dir))
    paths.extend(render_test_buildings(exported_objs, out_dir))
    return paths
