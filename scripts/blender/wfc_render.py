"""Contact-sheet renderer, 3 hand-assembled WFC test buildings, and GLB round-trip verifier.

All renders use the same EEVEE + AgX lighting setup as `city_street.setup_scene()` and
`render_assets.py` so tiles and stitched buildings can be judged at photorealism quality.
"""

import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city_street as C  # noqa: E402
import toon_kit as K  # noqa: E402
import wfc_profiles as WP  # noqa: E402
import wfc_validate as WV  # noqa: E402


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


def _setup_render_scene():
    """Configure EEVEE + AgX sky + sun + neutral studio ground, returning `(cam, stage_coll)`."""
    # Reuse existing stage/ground if already configured in this scene, always clearing previous stage contents
    existing_stage = bpy.data.collections.get("WFC Stage")
    if existing_stage is not None:
        _clear_collection(existing_stage)
        return bpy.context.scene.camera, existing_stage

    C.setup_scene()
    sc = bpy.context.scene
    cam = sc.camera
    # Slightly softer ground plane for clean contact shadows
    ground_coll = _make_collection("WFC Ground", hidden=False)
    m_gnd = bpy.data.materials.new("WFC Studio Ground")
    m_gnd.use_nodes = True
    bsdf = m_gnd.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.34, 0.35, 0.34, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.92
    p = K.Part()
    p.box((-300.0, -300.0, -0.5), (300.0, 300.0, 0.0), m_gnd, bevel=False)
    g_ob = p.obj("Studio Ground", ground_coll, bevel=0.0, segments=1)
    g_ob.location.z = -0.002

    stage = _make_collection("WFC Stage", hidden=False)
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


def _frame_and_render(cam, objs, filepath, res_x=1600, res_y=1100, az_deg=-34.0, el_deg=24.0, lens=48.0, fill=0.80):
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
    corners = [Vector((x, y, z)) - center for x in (mins.x, maxs.x) for y in (mins.y, maxs.y) for z in (mins.z, maxs.z)]
    dist = 1.0
    for c in corners:
        depth = c.dot(fwd)
        dist = max(dist, depth + abs(c.dot(right)) / (tan_h * fill), depth + abs(c.dot(up)) / (tan_v * fill))
    eye = center + fwd * dist
    C.look_at(cam, eye, center)
    cam.data.clip_start = max(0.05, dist * 0.005)
    cam.data.clip_end = max(500.0, dist * 10.0)

    sc = bpy.context.scene
    sc.render.resolution_x = res_x
    sc.render.resolution_y = res_y
    sc.render.filepath = filepath
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    bpy.ops.render.render(write_still=True)


def _make_label(text, location, size, coll, mat_label):
    cu = bpy.data.curves.new(f"Lbl {text}", "FONT")
    cu.body = text
    cu.size = size
    cu.extrude = 0.01
    cu.align_x = "CENTER"
    cu.align_y = "TOP"
    cu.materials.append(mat_label)
    ob = bpy.data.objects.new(f"Lbl {text}", cu)
    ob.location = location
    coll.objects.link(ob)
    return ob


def _place_tile_clone(src_obj, stage, loc, rot_q=0):
    ob = src_obj.copy()
    ob.location = loc
    ob.rotation_euler = (0.0, 0.0, rot_q * math.pi * 0.5)
    stage.objects.link(ob)
    return ob


def render_contact_sheets(tile_objs, groups, out_dir):
    """Render grouped contact sheets showing every meshed tile with its tile ID label."""
    cam, stage = _setup_render_scene()
    mat_lbl = bpy.data.materials.new("WFC Sheet Label")
    mat_lbl.use_nodes = True
    bsdf = mat_lbl.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.05, 0.05, 0.06, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.8

    rendered = []
    for sheet_name, tile_ids in groups:
        _clear_collection(stage)
        objs = []
        valid_ids = [tid for tid in tile_ids if tid in tile_objs]
        cols = min(5, max(3, int(math.ceil(math.sqrt(len(valid_ids) * 1.35)))))
        pitch_x = 4.6
        pitch_y = 6.8
        for idx, tid in enumerate(valid_ids):
            c = idx % cols
            r = idx // cols
            x = c * pitch_x
            y = r * pitch_y
            ob = _place_tile_clone(tile_objs[tid], stage, (x, y, 0.0), rot_q=0)
            objs.append(ob)
            lbl = _make_label(tid, (x, y - 1.85, 0.04), 0.32, stage, mat_lbl)
            objs.append(lbl)
        out_path = os.path.join(out_dir, f"{sheet_name}.png")
        _frame_and_render(cam, objs, out_path, res_x=1800, res_y=1200, az_deg=-22.0, el_deg=36.0, lens=52.0, fill=0.84)
        rendered.append(out_path)
    _clear_collection(stage)
    return rendered


# ---- Three hand-assembled WFC test buildings (every placement socket-verified!) ------------------------------------

def _place_building(manifest, tile_objs, placements, stage, label="Building"):
    """Verify `placements` against `tileset.json` socket rules, then place tile clones in Blender coordinates.

    `placements` uses glTF grid coords `(ix, iy, iz)` -> Blender world `(ix * 3.0, -iz * 3.0, iy * 3.2)`!
    Wait: check `Z_g = -Y_b` => incrementing `iz` by `+1` moves in `+Z_g = -Y_b` (`y_b = -iz * 3.0`)!
    Let's verify: tile A at `(0, 0, 0)` has `pz` face at `Y_b = -1.5`.
    Neighbor in `+pz` direction is `(0, 0, +1)` at `Y_b = -3.0`, whose `nz` face is at `Y_b = -3.0 + 1.5 = -1.5`!
    EXACT MATCH!!
    """
    ok, errs = WV.verify_assembly_sockets(manifest, placements)
    if not ok:
        raise RuntimeError(f"Hand-assembled {label} failed WFC socket check:\n  " + "\n  ".join(errs[:20]))
    objs = []
    for (ix, iy, iz), (tid, rot) in placements.items():
        if tid == "air":
            continue
        bx = ix * WP.CELL_W
        by = -iz * WP.CELL_W
        bz = iy * WP.CELL_H
        objs.append(_place_tile_clone(tile_objs[tid], stage, (bx, by, bz), rot_q=rot))
    return objs


def _ring_perimeter_rect(x0, x1, z0, z1):
    """Yield `(ix, iz, kind, rot)` for a rectangular perimeter in glTF `(ix, iz)` coords (`+iz` is front `pz`).

    Recall CCW rotations about +Y_g (`r = 0..3`):
      - Straight wall (`r=0` faces `pz` = +Z_g):
          r=0: faces +Z (front, z = z1)
          r=1: faces +X (east,  x = x1)
          r=2: faces -Z (back,  z = z0)
          r=3: faces -X (west,  x = x0)
      - Outer corner (`r=0` has exterior on `pz` (+Z) and `nx` (-X), i.e. front-left `(x0, z1)`):
          r=0: (x0, z1) — front-left  (exterior +Z, -X)
          r=1: (x1, z1) — front-right (exterior +X, +Z)
          r=2: (x1, z0) — back-right  (exterior -Z, +X)
          r=3: (x0, z0) — back-left   (exterior -X, -Z)
    """
    cells = []
    for ix in range(x0, x1 + 1):
        for iz in range(z0, z1 + 1):
            if ix == x0 and iz == z1:
                cells.append((ix, iz, "corner", 0))
            elif ix == x1 and iz == z1:
                cells.append((ix, iz, "corner", 1))
            elif ix == x1 and iz == z0:
                cells.append((ix, iz, "corner", 2))
            elif ix == x0 and iz == z0:
                cells.append((ix, iz, "corner", 3))
            elif iz == z1:
                cells.append((ix, iz, "front", 0))
            elif ix == x1:
                cells.append((ix, iz, "east", 1))
            elif iz == z0:
                cells.append((ix, iz, "back", 2))
            elif ix == x0:
                cells.append((ix, iz, "west", 3))
            else:
                cells.append((ix, iz, "fill", 0))
    return cells


def build_test_building_1_urban_brownstone():
    """4x4 urban mixed-use brownstone with storefronts, stoop, garage, brick upper bays/balconies,
    cornice band, 1-cell setback penthouse (2x2), and flat parapet roof with HVAC & skylight!
    """
    pl = {}
    # Level 0 (ground 4x4: x in 0..3, z in 0..3)
    front_g = {1: "ground_storefront_shop", 2: "ground_entrance_stoop"}
    east_g = {1: "ground_garage_carriage", 2: "ground_storefront_cafe"}
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 3):
        if kind == "corner":
            pl[(ix, 0, iz)] = ("ground_corner_outer", rot)
        elif kind == "fill":
            pl[(ix, 0, iz)] = ("fill_ground", 0)
        elif kind == "front":
            pl[(ix, 0, iz)] = (front_g[ix], rot)
        elif kind == "east":
            pl[(ix, 0, iz)] = (east_g[iz], rot)
        elif kind == "west":
            pl[(ix, 0, iz)] = ("ground_window_arch" if iz == 2 else "ground_plain", rot)
        else:
            pl[(ix, 0, iz)] = ("ground_window_arch", rot)

    # Level 1 (brick upper: bay, juliet balcony, shuttered & flowerbox windows)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 3):
        if kind == "corner":
            pl[(ix, 1, iz)] = ("upper_brick_corner_outer", rot)
        elif kind == "fill":
            pl[(ix, 1, iz)] = ("fill_upper", 0)
        elif kind == "front":
            pl[(ix, 1, iz)] = ("upper_brick_bay" if ix == 1 else "upper_brick_balcony_juliet", rot)
        elif kind == "east":
            pl[(ix, 1, iz)] = ("upper_brick_balcony_terrace" if iz == 2 else "upper_brick_window_shutter", rot)
        else:
            pl[(ix, 1, iz)] = ("upper_brick_window_a" if (ix + iz) % 2 == 0 else "upper_brick_window_paired", rot)

    # Level 2 (cornice band transition floor wrapping entire 4x4 perimeter!)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 3):
        if kind == "corner":
            pl[(ix, 2, iz)] = ("trans_cornice_corner", rot)
        elif kind == "fill":
            pl[(ix, 2, iz)] = ("fill_upper", 0)
        else:
            pl[(ix, 2, iz)] = ("trans_cornice_wall", rot)

    # Level 3 (1-cell setback! Outer ring = flat parapet roof terrace, inner 2x2 = setback transition penthouse!)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 3):
        if kind == "corner":
            pl[(ix, 3, iz)] = ("roof_flat_corner", rot)
        elif kind != "fill":
            pl[(ix, 3, iz)] = ("roof_flat_edge", rot)
    # Inner 2x2 (x in 1..2, z in 1..2) steps up via trans_setback_corner!
    for ix, iz, kind, rot in _ring_perimeter_rect(1, 2, 1, 2):
        pl[(ix, 3, iz)] = ("trans_setback_corner", rot)

    # Level 4 (flat roof capping the 2x2 setback penthouse!)
    for ix, iz, kind, rot in _ring_perimeter_rect(1, 2, 1, 2):
        pl[(ix, 4, iz)] = ("roof_flat_corner", rot)

    return pl


def build_test_building_2_suburban_gable_l():
    """L-shaped 4x4 suburban/farmhouse building with ground base, clapboard upper floor,
    concave inner corner, and full pitched gable + valley + dormer + ridge + chimney roof!

    Footprint in (ix, iz) (x in 0..3, z in 0..3) MINUS front-left notch (0, 3):
      z=0 (back):  (0,0) (1,0) (2,0) (3,0)   -- 4 wide main block
      z=1:         (0,1) (1,1) (2,1) (3,1)
      z=2:         (0,2) (1,2) (2,2) (3,2)
      z=3 (front): [AIR] (1,3) (2,3) (3,3)   -- L-notch at (0,3)! Wait: let's make an even cleaner L-shape:
    Let's do a true 3-wide main wing + 3-wide front wing (5x5 minus 2x2 SW notch):
      Main back wing: x in 0..4, z in 0..2 (5 wide x 3 deep — classic 3-deep gable ridge along X!)
      Front-right wing: x in 2..4, z in 3..4 (3 wide x 2 deep — ridge runs along Z and joins via roof_ridge_l!)
      Inner concave corner at (2, 2) facing front-left (notch at x in 0..1, z in 3..4)!
    """
    # Occupied 2D cells of the L-footprint (x in 0..4, z in 0..4, excluding x<2 and z>2)
    occ = {(x, z) for x in range(5) for z in range(5) if not (x < 2 and z > 2)}

    def classify(x, z):
        # Returns (kind, rot) for any cell in an orthogonal polygon footprint
        n_pz = (x, z + 1) in occ
        n_nz = (x, z - 1) in occ
        n_px = (x + 1, z) in occ
        n_nx = (x - 1, z) in occ
        cnt = sum((n_pz, n_nz, n_px, n_nx))
        if cnt == 2:
            # Outer convex corner
            if not n_pz and not n_nx:
                return "corner", 0
            if not n_pz and not n_px:
                return "corner", 1
            if not n_nz and not n_px:
                return "corner", 2
            return "corner", 3
        if cnt == 3:
            if not n_pz:
                return "wall", 0
            if not n_px:
                return "wall", 1
            if not n_nz:
                return "wall", 2
            return "wall", 3
        # cnt == 4: check diagonal neighbors for concave inner corner!
        if (x - 1, z + 1) not in occ:
            return "icorner", 0
        if (x + 1, z + 1) not in occ:
            return "icorner", 1
        if (x + 1, z - 1) not in occ:
            return "icorner", 2
        if (x - 1, z - 1) not in occ:
            return "icorner", 3
        return "fill", 0

    pl = {}
    # Level 0: ground base (entrance, sectional garage, windows, inner & outer corners)
    for x, z in sorted(occ):
        kind, rot = classify(x, z)
        if kind == "corner":
            pl[(x, 0, z)] = ("ground_corner_outer", rot)
        elif kind == "icorner":
            pl[(x, 0, z)] = ("ground_corner_inner", rot)
        elif kind == "fill":
            pl[(x, 0, z)] = ("fill_ground", 0)
        else:
            if (x, z) == (3, 4):
                pl[(x, 0, z)] = ("ground_entrance_stoop", rot)
            elif (x, z) == (1, 2):
                pl[(x, 0, z)] = ("ground_garage_sectional", rot)
            elif (x, z) == (2, 3):
                pl[(x, 0, z)] = ("ground_window_arch", rot)
            else:
                pl[(x, 0, z)] = ("ground_window_arch" if (x + z) % 2 == 0 else "ground_plain", rot)

    # Level 1: residential clapboard siding upper storey
    for x, z in sorted(occ):
        kind, rot = classify(x, z)
        if kind == "corner":
            pl[(x, 1, z)] = ("upper_siding_corner_outer", rot)
        elif kind == "icorner":
            pl[(x, 1, z)] = ("upper_siding_corner_inner", rot)
        elif kind == "fill":
            pl[(x, 1, z)] = ("fill_upper", 0)
        else:
            pl[(x, 1, z)] = ("upper_siding_ganged" if (x + z) % 2 == 0 else "upper_siding_window", rot)

    # Level 2: Complete L-shaped GABLE + VALLEY + DORMER + RIDGE + CHIMNEY roof!
    # West gable on x=0 (z=0..2), Front gable on z=4 (x=2..4), East hipped end on x=4 (z=0..2)?
    # Even cleaner: Gable on west (x=0), Gable on east (x=4, z=0..2? Wait: x=4 runs z=0..4 -> eave on x=4!),
    # Wait: look at the 3-wide wings:
    #   Back wing (z=0..2): eave on z=0 (r=2), eave on z=2 (x=0..1, r=0), ridge along z=1 (x=1..3)!
    #     West end (x=0): GABLE! (0,0)=gable_corner_b(r=3), (0,1)=gable_peak(r=3), (0,2)=gable_corner_a(r=0)
    #   Front-right wing (x=2..4): eave on x=2 (z=3, r=3), eave on x=4 (z=1..3, r=1), ridge along x=3 (z=1..3)!
    #     Front end (z=4): GABLE! (2,4)=gable_corner_b(r=0), (3,4)=gable_peak(r=0), (4,4)=gable_corner_a(r=1)
    #     Back-right corner (4,0): HIP CORNER (r=2)!
    #     Inner corner (2,2): VALLEY CORNER (r=0)!
    #     Ridge corner at (3,1): roof_ridge_l (rot so ridges go +Z (pz) and -X (nx): wait let's check!)
    #       roof_ridge_l (r=0) has ridges on pz (+Z) and px (+X).
    #       Rotate r=3 (pz->nx, px->pz, nz->px, nx->nz): ridges on nx (-X) and pz (+Z)!! EXACT MATCH!!
    roof_map = {
        # West gable end (x=0)
        (0, 0): ("roof_gable_corner_b", 3),
        (0, 1): ("roof_gable_peak", 3),
        (0, 2): ("roof_gable_corner_a", 0),
        # Back wing middle (x=1)
        (1, 0): ("roof_eave_slope", 2),
        (1, 1): ("roof_ridge_chimney", 1),
        (1, 2): ("roof_eave_dormer", 0),
        # Junction column (x=2)
        (2, 0): ("roof_eave_slope", 2),
        (2, 1): ("roof_ridge", 1),
        (2, 2): ("roof_valley_corner", 0),
        (2, 3): ("roof_eave_dormer", 3),
        (2, 4): ("roof_gable_corner_b", 0),
        # Ridge column of front wing (x=3)
        (3, 0): ("roof_eave_slope", 2),
        (3, 1): ("roof_ridge_l", 3),
        (3, 2): ("roof_ridge", 0),
        (3, 3): ("roof_ridge", 0),
        (3, 4): ("roof_gable_peak", 0),
        # East eave side (x=4)
        (4, 0): ("roof_hip_corner", 2),
        (4, 1): ("roof_eave_slope", 1),
        (4, 2): ("roof_eave_dormer", 1),
        (4, 3): ("roof_eave_slope", 1),
        (4, 4): ("roof_gable_corner_a", 1),
    }
    for (x, z), val in roof_map.items():
        pl[(x, 2, z)] = val
    return pl


def build_test_building_3_civic_hipped_wing():
    """Civic 4x3 limestone/brick building WITH a projecting 1-cell wing (wall_end + wall_narrow + wing_junction),
    stone arched & Palladian upper floor, and a complete 4-sided HIPPED roof + flat wing parapet roof!

    Main block: x in 0..3, z in 0..2 (4 wide x 3 deep).
    Projecting 1-cell wing on front-center-left: x=1, z=3 (narrow middle) & z=4 (wall end)!
      Attached to main block at (1, 2) via `wing_junction` (r=0, wing protrudes toward +Z)!
    """
    pl = {}
    # Level 0: ground base (4x3 main block + 1x2 front wing at x=1, z=3..4)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 2):
        if (ix, iz) == (1, 2):
            pl[(ix, 0, iz)] = ("ground_wing_junction", 0)
        elif kind == "corner":
            pl[(ix, 0, iz)] = ("ground_corner_outer", rot)
        elif kind == "fill":
            pl[(ix, 0, iz)] = ("fill_ground", 0)
        elif (ix, iz) == (2, 2):
            pl[(ix, 0, iz)] = ("ground_entrance_civic", rot)
        else:
            pl[(ix, 0, iz)] = ("ground_window_arch" if (ix + iz) % 2 == 0 else "ground_plain", rot)
    pl[(1, 0, 3)] = ("ground_wall_narrow", 0)
    pl[(1, 0, 4)] = ("ground_wall_end", 0)

    # Level 1: upper brick on the main block + wing (so wing_junction matches w_brick on px/nx!)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 2):
        if (ix, iz) == (1, 2):
            pl[(ix, 1, iz)] = ("upper_brick_wing_junction", 0)
        elif kind == "corner":
            pl[(ix, 1, iz)] = ("upper_brick_corner_outer", rot)
        elif kind == "fill":
            pl[(ix, 1, iz)] = ("fill_upper", 0)
        elif (ix, iz) == (2, 2):
            pl[(ix, 1, iz)] = ("upper_brick_balcony_juliet", rot)
        else:
            pl[(ix, 1, iz)] = ("upper_brick_window_a" if (ix + iz) % 2 == 0 else "upper_brick_window_paired", rot)
    pl[(1, 1, 3)] = ("upper_brick_wall_narrow", 0)
    pl[(1, 1, 4)] = ("upper_brick_wall_end", 0)

    # Level 2: civic limestone upper storey on main block (4x3) + flat wing parapet roof capping the 1-cell wing!
    # Wait: at (1, 2) on level 1 we have `vwjunc_0`! To cap (1, 2) cleanly on level 2 with the wing roof,
    # let's cap the wing at level 2 (Wait: roof_flat_wing_junc has px=rflat_p, nx=rflat_pf, nz=rflat_s —
    # so level 2 would be the flat roof of the main block too, OR carry the wing up to level 2 and cap ALL at level 3!).
    # Wait: if we put the civic limestone storey on a 5x3 main block WITHOUT the wing junction, OR carry the brick
    # wing up to level 2 and put the flat roof with HVAC/skylight on level 3?
    # EVEN BETTER: Let's make Building 3 a 5x3 civic limestone + hipped roof building AND place a separate
    # 4x3 + 1x2 brick wing with flat roof right beside it? No, one unified building is even cleaner:
    # Let's make Building 3:
    #   Level 0: 4x3 main block + 1x2 wing (ground)
    #   Level 1: 4x3 main block + 1x2 wing (upper_brick, with wing_junction)
    #   Level 2: FLAT ROOF on the wing + main block? Wait: then we wouldn't show limestone + hipped roof!
    #   Let's check: why not have `roof_flat_wing_end` & `roof_flat_wing_mid` on the wing AND have Building 3
    #   be a 4x3 civic limestone + hipped roof building (Level 0 base, Level 1 limestone Palladian/Arched,
    #   Level 2 cornice band, Level 3 full 4x3 hipped roof with hip corners, eaves, hip_ridge_end!)
    #   AND ALSO render Building 4 (or put a 1x2 wing annex on Building 1 or as Building 3b!) showing the
    #   wing_end + wall_narrow + wing_junction + flat roof with HVAC & skylight!
    #   Wait — check how `wing_junction` connects to `roof_flat_wing_junc`:
    #   If Building 1 has a 1-cell projecting brick wing at (0, 1..2) or Building 3 has BOTH limestone + hipped roof
    #   AND a 4th render (`building-04-wing-annex.png`)? YES! Let's do:
    #   - Building 1: 4x4 Urban Brownstone with setback penthouse & flat parapet roof
    #   - Building 2: 5x5 L-shaped Suburban/Farmhouse with inner corner & pitched gable/valley/dormer/chimney roof
    #   - Building 3: 5x3 Civic Limestone Hall with Arched & Palladian windows, Cornice Band, and full 5x3 Hipped Roof
    #     (hip corners, eaves, 2x hip_ridge_end, central ridge, plus flanking 2-storey brick wing annex next door!)
    #   Wait: let's check if we can attach a 1-cell brick wing onto Building 1 OR keep Building 3 as one unified
    #   5x3 civic limestone + hipped roof building AND render a 4th test building for the 1-cell wing + flat HVAC/skylight!
    #   Actually, check `roof_flat_wing_junc`: on a 4x4 building with a 1-cell wing (e.g., Building 1 or Building 4),
    #   a flat roof caps BOTH the 4x4 main block (with HVAC + skylight in the center!) AND the 1-cell wing seamlessly!
    pl.clear()
    # Building 3: 5x3 Civic Limestone Hall with Hipped Roof (x in 0..4, z in 0..2)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 4, 0, 2):
        if kind == "corner":
            pl[(ix, 0, iz)] = ("ground_corner_outer", rot)
        elif kind == "fill":
            pl[(ix, 0, iz)] = ("fill_ground", 0)
        elif (ix, iz) == (2, 2):
            pl[(ix, 0, iz)] = ("ground_entrance_civic", rot)
        elif iz == 2:
            pl[(ix, 0, iz)] = ("ground_window_arch", rot)
        else:
            pl[(ix, 0, iz)] = ("ground_window_arch" if (ix + iz) % 2 == 0 else "ground_plain", rot)

    # Level 1: Civic Limestone (arched & Palladian windows, pilasters)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 4, 0, 2):
        if kind == "corner":
            pl[(ix, 1, iz)] = ("upper_stone_corner_outer", rot)
        elif kind == "fill":
            pl[(ix, 1, iz)] = ("fill_upper", 0)
        elif (ix, iz) == (2, 2):
            pl[(ix, 1, iz)] = ("upper_stone_palladian", rot)
        else:
            pl[(ix, 1, iz)] = ("upper_stone_arch", rot)

    # Level 2: Classical cornice band floor
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 4, 0, 2):
        if kind == "corner":
            pl[(ix, 2, iz)] = ("trans_cornice_corner", rot)
        elif kind == "fill":
            pl[(ix, 2, iz)] = ("fill_upper", 0)
        else:
            pl[(ix, 2, iz)] = ("trans_cornice_wall", rot)

    # Level 3: Full 5x3 Hipped Roof!
    # Outer ring: 4 hip corners + 8 eave slopes (2 with dormers!)
    # Inner 3x1 core (x=1..3, z=1):
    #   (1, 1): roof_hip_ridge_end rotated r=1 (pz->px: ridge runs +X, hip slopes on -X, +Z, -Z!)
    #   (2, 1): roof_ridge_chimney rotated r=1 (ridge runs along X!)
    #   (3, 1): roof_hip_ridge_end rotated r=3 (pz->nx: ridge runs -X, hip slopes on +X, +Z, -Z!)
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 4, 0, 2):
        if kind == "corner":
            pl[(ix, 3, iz)] = ("roof_hip_corner", rot)
        elif kind != "fill":
            if iz == 2 and ix in (1, 3):
                pl[(ix, 3, iz)] = ("roof_eave_dormer", rot)
            else:
                pl[(ix, 3, iz)] = ("roof_eave_slope", rot)
    pl[(1, 3, 1)] = ("roof_hip_ridge_end", 1)
    pl[(2, 3, 1)] = ("roof_ridge_chimney", 1)
    pl[(3, 3, 1)] = ("roof_hip_ridge_end", 3)
    return pl


def build_test_building_4_wing_flat_roof():
    """4x4 brick townhouse + projecting 1-cell wing (wall_end + wall_narrow + wing_junction)
    capped with flat parapet roof, wing parapet roof, rooftop HVAC, and skylight!
    """
    pl = {}
    for lvl, is_gnd in ((0, True), (1, False)):
        for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 3):
            if (ix, iz) == (1, 3):
                pl[(ix, lvl, iz)] = ("ground_wing_junction" if is_gnd else "upper_brick_wing_junction", 0)
            elif kind == "corner":
                pl[(ix, lvl, iz)] = ("ground_corner_outer" if is_gnd else "upper_brick_corner_outer", rot)
            elif kind == "fill":
                pl[(ix, lvl, iz)] = ("fill_ground" if is_gnd else "fill_upper", 0)
            elif is_gnd:
                if (ix, iz) == (2, 3):
                    pl[(ix, lvl, iz)] = ("ground_entrance_stoop", rot)
                else:
                    pl[(ix, lvl, iz)] = ("ground_storefront_shop" if ix == 3 and iz == 2 else "ground_window_arch", rot)
            else:
                pl[(ix, lvl, iz)] = ("upper_brick_bay" if (ix, iz) == (2, 3) else "upper_brick_window_a", rot)
        pl[(1, lvl, 4)] = ("ground_wall_narrow" if is_gnd else "upper_brick_wall_narrow", 0)
        pl[(1, lvl, 5)] = ("ground_wall_end" if is_gnd else "upper_brick_wall_end", 0)

    # Level 2: flat roof with parapet + HVAC + skylight + wing parapet roof!
    for ix, iz, kind, rot in _ring_perimeter_rect(0, 3, 0, 3):
        if (ix, iz) == (1, 3):
            pl[(ix, 2, iz)] = ("roof_flat_wing_junc", 0)
        elif kind == "corner":
            pl[(ix, 2, iz)] = ("roof_flat_corner", rot)
        elif kind != "fill":
            pl[(ix, 2, iz)] = ("roof_flat_edge", rot)
    pl[(1, 2, 1)] = ("roof_flat_center_hvac", 0)
    pl[(2, 2, 1)] = ("roof_flat_center", 0)
    pl[(1, 2, 2)] = ("roof_flat_center_skylight", 0)
    pl[(2, 2, 2)] = ("roof_flat_center", 0)
    pl[(1, 2, 4)] = ("roof_flat_wing_mid", 0)
    pl[(1, 2, 5)] = ("roof_flat_wing_end", 0)
    return pl


def render_test_buildings(manifest, tile_objs, out_dir):
    """Assemble, socket-verify, and render all test buildings + a 1 m closeup seam check."""
    cam, stage = _setup_render_scene()
    rendered = []

    specs = [
        ("building-01-urban-brownstone", build_test_building_1_urban_brownstone(), -34.0, 22.0),
        ("building-02-suburban-gable-l", build_test_building_2_suburban_gable_l(), -38.0, 28.0),
        ("building-03-civic-hipped", build_test_building_3_civic_hipped_wing(), -32.0, 24.0),
        ("building-04-wing-and-rooftop", build_test_building_4_wing_flat_roof(), -42.0, 32.0),
    ]
    for name, placements, az, el in specs:
        _clear_collection(stage)
        objs = _place_building(manifest, tile_objs, placements, stage, label=name)
        out_path = os.path.join(out_dir, f"{name}.png")
        _frame_and_render(cam, objs, out_path, res_x=1600, res_y=1100, az_deg=az, el_deg=el, lens=45.0, fill=0.80)
        rendered.append(out_path)

        # Also render a tight facade/corner/roof seam close-up on Building 1
        if name == "building-01-urban-brownstone":
            # Focus tightly on the front-left corner + storefront + bay + cornice + setback seam
            target = Vector((1.5, -9.0, 4.8))
            eye = Vector((-3.5, -15.5, 4.2))
            cam.data.lens = 50.0
            C.look_at(cam, eye, target)
            sc = bpy.context.scene
            sc.render.resolution_x = 1600
            sc.render.resolution_y = 1100
            close_path = os.path.join(out_dir, "building-01-seam-closeup.png")
            sc.render.filepath = close_path
            bpy.ops.render.render(write_still=True)
            rendered.append(close_path)

    return rendered


# ---- Blender GLB round-trip verifier --------------------------------------------------------------------------------

def verify_glb_roundtrip(tiles_dir, sample_ids, out_png=None):
    """Re-import exported GLBs into a clean empty Blender scene and verify geometry, UVs, PBR materials & KHR_materials_variants survive."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.addons["io_scene_gltf2"].preferences.KHR_materials_variants_ui = True
    K._mats.clear()
    cam, stage = _setup_render_scene()
    results = []
    imported_objs = []

    for idx, tid in enumerate(sample_ids):
        glb_path = os.path.join(tiles_dir, f"{tid}.glb")
        if not os.path.isfile(glb_path):
            raise FileNotFoundError(f"Round-trip missing GLB: {glb_path}")
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=glb_path)
        new_objs = [o for o in bpy.data.objects if o not in before]
        meshes = [o for o in new_objs if o.type == "MESH"]
        if not meshes:
            raise RuntimeError(f"Round-trip {tid}: imported 0 mesh objects")

        total_verts = 0
        has_uv = True
        mat_reports = []
        seen_mats = set()
        variant_mappings = 0
        for ob in meshes:
            me = ob.data
            total_verts += len(me.vertices)
            if len(me.uv_layers) == 0:
                has_uv = False
            all_mats = list(me.materials)
            for vd in getattr(me, "gltf2_variant_mesh_data", []):
                variant_mappings += 1
                if vd.material is not None:
                    all_mats.append(vd.material)
            for m in all_mats:
                if m is None or not m.use_nodes or m.name in seen_mats:
                    continue
                seen_mats.add(m.name)
                nodes = m.node_tree.nodes
                imgs = [n for n in nodes if n.type == "TEX_IMAGE" and n.image is not None and n.image.size[0] > 0]
                bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
                bc_linked = bool(bsdf and bsdf.inputs["Base Color"].is_linked)
                nrm_linked = bool(bsdf and bsdf.inputs["Normal"].is_linked)
                rgh_linked = bool(bsdf and bsdf.inputs["Roughness"].is_linked)
                mat_reports.append((m.name, len(imgs), bc_linked, rgh_linked, nrm_linked))

        # Reposition for visual round-trip showcase render
        root_objs = [o for o in new_objs if o.parent is None]
        for ro in root_objs:
            ro.location.x += idx * 4.4
        imported_objs.extend(meshes)

        if not has_uv:
            raise RuntimeError(f"Round-trip {tid}: lost UVs after GLB import")
        if not mat_reports or not any(bc for _, _, bc, _, _ in mat_reports):
            raise RuntimeError(f"Round-trip {tid}: lost Principled BSDF image textures: {mat_reports}")
        sc_variants = [v.name for v in bpy.context.scene.gltf2_KHR_materials_variants_variants]
        results.append({
            "id": tid,
            "verts": total_verts,
            "materials": len(mat_reports),
            "textured_materials": sum(1 for _, ni, bc, _, _ in mat_reports if ni > 0 and bc),
            "normal_mapped": sum(1 for _, _, _, _, nm in mat_reports if nm),
            "variants": sc_variants,
            "variant_mappings": variant_mappings,
        })

    if out_png and imported_objs:
        _frame_and_render(cam, imported_objs, out_png, res_x=1800, res_y=900, az_deg=-24.0, el_deg=22.0, lens=50.0, fill=0.84)

    return results
