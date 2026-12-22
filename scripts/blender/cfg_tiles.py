"""Programmatic generation of all 55 canonical dual-grid configurations, photoreal subtypes, and 4 multi-blocks.

Every base configuration `cfg_<bits8>__base_0` is built by a pure rule table placing linked
component instances (`ob.data = kit[comp_id]`) parented under an Empty holder named
`cfg_<bits8>__<category>_<index>`.

Subtypes for frequent configurations (walls, roofs, ground decks, outer/inner corners, parapet
edges, setback steps) are built using the same shared PBR material library (`cfg_kit.make_cfg_materials`)
and preserve the exact 0.000 mm spot-boundary cross-sections of their base configuration.
"""

import math
import os
import sys

import bmesh
import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cfg_kit as CK  # noqa: E402
import cfg_math as CM  # noqa: E402
import toon_kit as K  # noqa: E402

HALF_W = CM.HALF_W
HALF_H = CM.HALF_H
CELL_W = CM.CELL_W
CELL_H = CM.CELL_H
T = CM.SHELL_T
OCT_HALF = CK.OCT_HALF

# Quadrant rotation about +Z in Blender from canonical quadrant (cx=0, cz=0) -> (X<0, Y>0)
QUAD_ROT = {
    (0, 0): 0.0,
    (0, 1): math.pi * 0.5,
    (1, 1): math.pi,
    (1, 0): -math.pi * 0.5,
}


def _link_component(name, mesh, parent, coll, loc=(0.0, 0.0, 0.0), rot_z=0.0):
    """Instantiate a linked component mesh under `parent` Empty with rigid transform."""
    ob = bpy.data.objects.new(name, mesh)
    ob.parent = parent
    ob.location = loc
    ob.rotation_euler = (0.0, 0.0, rot_z)
    ob.scale = (1.0, 1.0, 1.0)
    coll.objects.link(ob)
    return ob


def _attach_part_child(name, p, parent, coll, half_x=HALF_W, half_y=HALF_W, z_min=0.0, z_max=CELL_H):
    """Convert a `toon_kit.Part` to a mesh child object under `parent` Empty (metric UVs, sharp borders)."""
    p._build_slabs()
    p._build_interiors(name)
    p.bm.normal_update()
    CK.clear_boundary_bevel(p, half_x=half_x, half_y=half_y, z_min=z_min, z_max=z_max)
    CK.apply_world_metric_uvs(p)
    me = bpy.data.meshes.new(name)
    p.bm.to_mesh(me)
    p.bm.free()
    for m in p.mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    ob.parent = parent
    coll.objects.link(ob)
    return ob


# ---- Rule table: build any of the 55 canonical base configurations from linked component instances -----------------

def assemble_base_config(byte, kit, coll, holder_name=None):
    """Create a holder Empty `cfg_<bits8>__base_0` and populate it with linked component instances by rule.

    Empty (`00000000`) and full (`11111111`) configurations intentionally receive 0 component instances
    (producing `mesh: null` in `configset.json`).
    """
    bstr = CM.bits8(byte)
    hname = holder_name or f"cfg_{bstr}__base_0"
    holder = bpy.data.objects.new(hname, None)
    holder.empty_display_type = "PLAIN_AXES"
    holder.empty_display_size = 0.25
    coll.objects.link(holder)

    if byte == 0 or byte == 255:
        return holder

    occ = lambda cx, cy, cz: 1 if CM.has_corner(byte, cx, cy, cz) else 0
    idx = [0]

    def place(comp_id, loc=(0.0, 0.0, 0.0), rot_z=0.0):
        idx[0] += 1
        _link_component(f"{hname}_c{idx[0]:02d}_{comp_id}", kit[comp_id], holder, coll, loc=loc, rot_z=rot_z)

    # 1. Exposed vertical half-walls + face-local horizontal edge trims (parapet, setback curb, soffit drip/inner)
    # 1a. Along Y_b = 0 (separating cz=0 [Y>0] and cz=1 [Y<0]), for cx in (0, 1)
    for cx in (0, 1):
        x_pos = -OCT_HALF if cx == 0 else OCT_HALF
        b0, b1 = occ(cx, 0, 0), occ(cx, 0, 1)
        t0, t1 = occ(cx, 1, 0), occ(cx, 1, 1)
        if b0 != b1:
            bot_comp = "wall_half_bot_roof" if (b0, b1, t0, t1) in ((1, 0, 0, 1), (0, 1, 1, 0)) else "wall_half_bot"
            place(bot_comp, (x_pos, 0.0, 0.0), 0.0 if b0 else math.pi)
        if t0 != t1:
            b_solid = b0 if t0 else b1
            top_comp = "wall_half_top_soffit" if b_solid == 0 else "wall_half_top"
            place(top_comp, (x_pos, 0.0, 0.0), 0.0 if t0 else math.pi)
        state = (b0, b1, t0, t1)
        # If the neighboring quadrant across X=0 is empty on bottom, trim the inner flashing end by 3 cm
        # so the perpendicular outer parapet brick face at X=0 has zero coplanar Z-fighting!
        other_b0 = occ(1 - cx, 0, 0)
        other_b1 = occ(1 - cx, 0, 1)
        if state == (1, 0, 0, 0):
            comp = ("parapet_run_trim_hi" if cx == 0 else "parapet_run_trim_lo") if not other_b0 else "parapet_run"
            place(comp, (x_pos, 0.0, 0.0), 0.0)
        elif state == (0, 1, 0, 0):
            comp = ("parapet_run_trim_lo" if cx == 0 else "parapet_run_trim_hi") if not other_b1 else "parapet_run"
            place(comp, (x_pos, 0.0, 0.0), math.pi)
        elif state == (1, 1, 1, 0):
            place("setback_curb_run", (x_pos, 0.0, 0.0), 0.0)
        elif state == (1, 1, 0, 1):
            place("setback_curb_run", (x_pos, 0.0, 0.0), math.pi)
        elif state == (0, 0, 1, 0):
            place("soffit_drip_run", (x_pos, 0.0, 0.0), 0.0)
        elif state == (0, 0, 0, 1):
            place("soffit_drip_run", (x_pos, 0.0, 0.0), math.pi)
        elif state == (1, 0, 1, 1):
            place("soffit_inner_run", (x_pos, 0.0, 0.0), 0.0)
        elif state == (0, 1, 1, 1):
            place("soffit_inner_run", (x_pos, 0.0, 0.0), math.pi)

    # 1b. Along X_b = 0 (separating cx=0 [X<0] and cx=1 [X>0]), for cz in (0, 1)
    for cz in (0, 1):
        y_pos = OCT_HALF if cz == 0 else -OCT_HALF
        b0, b1 = occ(0, 0, cz), occ(1, 0, cz)
        t0, t1 = occ(0, 1, cz), occ(1, 1, cz)
        if b0 != b1:
            bot_comp = "wall_half_bot_roof" if (b0, b1, t0, t1) in ((1, 0, 0, 1), (0, 1, 1, 0)) else "wall_half_bot"
            place(bot_comp, (0.0, y_pos, 0.0), math.pi * 0.5 if b0 else -math.pi * 0.5)
        if t0 != t1:
            b_solid = b0 if t0 else b1
            top_comp = "wall_half_top_soffit" if b_solid == 0 else "wall_half_top"
            place(top_comp, (0.0, y_pos, 0.0), math.pi * 0.5 if t0 else -math.pi * 0.5)
        state = (b0, b1, t0, t1)
        other_b0 = occ(0, 0, 1 - cz)
        other_b1 = occ(1, 0, 1 - cz)
        if state == (1, 0, 0, 0):
            # rot_z = +pi/2 maps local +X -> world +Y; cz=0 has Y in [0, +1.5] so center is local -X (trim_lo)
            comp = ("parapet_run_trim_lo" if cz == 0 else "parapet_run_trim_hi") if not other_b0 else "parapet_run"
            place(comp, (0.0, y_pos, 0.0), math.pi * 0.5)
        elif state == (0, 1, 0, 0):
            # rot_z = -pi/2 maps local +X -> world -Y; cz=0 has Y in [0, +1.5] so center is local +X (trim_hi)
            comp = ("parapet_run_trim_hi" if cz == 0 else "parapet_run_trim_lo") if not other_b1 else "parapet_run"
            place(comp, (0.0, y_pos, 0.0), -math.pi * 0.5)
        elif state == (1, 1, 1, 0):
            place("setback_curb_run", (0.0, y_pos, 0.0), math.pi * 0.5)
        elif state == (1, 1, 0, 1):
            place("setback_curb_run", (0.0, y_pos, 0.0), -math.pi * 0.5)
        elif state == (0, 0, 1, 0):
            place("soffit_drip_run", (0.0, y_pos, 0.0), math.pi * 0.5)
        elif state == (0, 0, 0, 1):
            place("soffit_drip_run", (0.0, y_pos, 0.0), -math.pi * 0.5)
        elif state == (1, 0, 1, 1):
            place("soffit_inner_run", (0.0, y_pos, 0.0), math.pi * 0.5)
        elif state == (0, 1, 1, 1):
            place("soffit_inner_run", (0.0, y_pos, 0.0), -math.pi * 0.5)

    # 2. Exposed horizontal roof decks & ceiling soffits (4 quadrants)
    #    Use trimmed kit variants along internal X=0 / Y=0 edges abutting wall_half_bot / wall_half_top
    #    so roof_quad and soffit_quad NEVER Z-fight coplanarly with adjacent brick walls (fixes H-09/H-08/H-04!).
    for cx in (0, 1):
        for cz in (0, 1):
            x_pos = -OCT_HALF if cx == 0 else OCT_HALF
            y_pos = OCT_HALF if cz == 0 else -OCT_HALF
            b = occ(cx, 0, cz)
            t = occ(cx, 1, cz)
            if b == 1 and t == 0:
                bnx, tnx = occ(1 - cx, 0, cz), occ(1 - cx, 1, cz)
                bny, tny = occ(cx, 0, 1 - cz), occ(cx, 1, 1 - cz)
                mx = "f" if bnx == 1 else ("c" if tnx == 1 else "i")
                my = "f" if bny == 1 else ("c" if tny == 1 else "i")
                comp = "roof_quad" if (mx == "f" and my == "f") else f"roof_quad_{cx}{cz}_{mx}{my}"
                place(comp, (x_pos, y_pos, 0.0), 0.0)
            elif b == 0 and t == 1:
                tx = 1 if occ(1 - cx, 1, cz) == 0 else 0
                ty = 1 if occ(cx, 1, 1 - cz) == 0 else 0
                comp = "soffit_quad" if (tx == 0 and ty == 0) else f"soffit_quad_{cx}{cz}_{tx}{ty}"
                place(comp, (x_pos, y_pos, 0.0), 0.0)

    # 3. Vertical outer & inner corner columns per layer (face-local on ny / py!)
    for cy in (0, 1):
        for cx in (0, 1):
            for cz in (0, 1):
                s = occ(cx, cy, cz)
                nx = occ(1 - cx, cy, cz)
                nz = occ(cx, cy, 1 - cz)
                dg = occ(1 - cx, cy, 1 - cz)
                rz = QUAD_ROT[(cx, cz)]
                if s == 1 and nx == 0 and nz == 0:
                    place("outer_corner_bot" if cy == 0 else "outer_corner_top", (0.0, 0.0, 0.0), rz)
                elif s == 1 and nx == 1 and nz == 1 and dg == 0:
                    if cy == 0:
                        comp = "inner_corner_bot_roof" if occ(cx, 1, cz) == 0 else "inner_corner_bot"
                        place(comp, (0.0, 0.0, 0.0), rz)
                    else:
                        place("inner_corner_top", (0.0, 0.0, 0.0), rz)

    # 4. Parapet, setback, soffit-drip corner miters & 3-way structural tie blocks (interior to spot center)
    for cx in (0, 1):
        for cz in (0, 1):
            rz = QUAD_ROT[(cx, cz)]
            bs, bx, bz, bd = occ(cx, 0, cz), occ(1 - cx, 0, cz), occ(cx, 0, 1 - cz), occ(1 - cx, 0, 1 - cz)
            ts, tx, tz, td = occ(cx, 1, cz), occ(1 - cx, 1, cz), occ(cx, 1, 1 - cz), occ(1 - cx, 1, 1 - cz)

            if bs == 1 and bx == 0 and bz == 0 and ts == 0 and tx == 0 and tz == 0:
                place("parapet_outer_corner", (0.0, 0.0, 0.0), rz)
            if bs == 1 and bx == 1 and bz == 1 and bd == 0 and ts == 0 and tx == 0 and tz == 0 and td == 0:
                place("parapet_inner_corner", (0.0, 0.0, 0.0), rz)
            if ts == 1 and tx == 0 and tz == 0 and bs == 1 and bx == 1 and bz == 1:
                place("setback_outer_corner", (0.0, 0.0, 0.0), rz)
            if ts == 1 and tx == 0 and tz == 0 and bs == 0 and bx == 0 and bz == 0:
                place("soffit_drip_outer_corner", (0.0, 0.0, 0.0), rz)

            # 3-way concave core tie blocks (only needed when 3 face-adjacent octants are solid & opposite isn't all full)
            if bs == 1 and bx == 1 and bz == 1 and ts == 1 and not (bd and tx and tz and td):
                place("center_tie_bot", (0.0, 0.0, 0.0), rz)
            if ts == 1 and tx == 1 and tz == 1 and bs == 1 and not (td and bx and bz and bd):
                place("center_tie_top", (0.0, 0.0, 0.0), rz)

    return holder


# ---- Subtype builders (photoreal architectural variants preserving exact 0.000 mm border profiles) -----------------

def _make_holder(name, coll):
    holder = bpy.data.objects.new(name, None)
    holder.empty_display_type = "PLAIN_AXES"
    holder.empty_display_size = 0.25
    coll.objects.link(holder)
    return holder


# --- A. Wall `00110011` subtypes (12 extra + 1 base = 13 total; guide requires >= 8) ---

def _build_wall_single_window(M, coll, name):
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-0.62, 0.62, 0.88, 2.58)])
    CK.add_framed_window(p, M, 0.0, 0.88, 1.24, 1.70, muntins=(1, 1), room_style="blinds", seed=11)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_paired_windows(M, coll, name):
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-1.08, -0.22, 0.90, 2.54), (0.22, 1.08, 0.90, 2.54)])
    CK.add_framed_window(p, M, -0.65, 0.90, 0.86, 1.64, muntins=(1, 1), shutters=False, room_style="curtains", seed=22)
    CK.add_framed_window(p, M, 0.65, 0.90, 0.86, 1.64, muntins=(1, 1), shutters=False, room_style="blinds", seed=23)
    # Flanking shutters on the outer edges only (stay strictly inside X in [-1.42, +1.42])
    for sx0, sx1 in ((-1.40, -1.11), (1.11, 1.40)):
        p.box((sx0, -0.05, 0.92), (sx1, 0.005, 2.52), M["shutter_green"], bevel=True)
        for k in range(6):
            lz = 1.02 + 1.40 * (k + 0.5) / 6.0
            p.box((sx0 + 0.025, -0.065, lz - 0.01), (sx1 - 0.025, -0.04, lz + 0.01), M["shutter_green"], bevel=False)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_arched_window(M, coll, name):
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-0.68, 0.68, 0.82, 2.50)])
    CK.add_framed_window(p, M, 0.0, 0.82, 1.36, 1.68, muntins=(2, 1), arch=True, room_style="curtains", seed=33)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_balcony(M, coll, name):
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Tall French-door opening
    CK.add_wall_shell_with_openings(p, M, [(-0.68, 0.68, 0.34, 2.58)])
    CK.add_framed_window(p, M, 0.0, 0.34, 1.36, 2.24, frame_m=M["door_wood"], muntins=(1, 2), room_style="curtains", seed=44)
    # Stone balcony slab + carved corbels (strictly inside X in [-1.18, +1.18], Y in [-0.78, 0.02])
    p.box((-1.15, -0.78, 0.20), (1.15, 0.02, 0.34), M["trim_stone"], bevel=True)
    for cx in (-0.90, 0.0, 0.90):
        p.box((cx - 0.08, -0.64, 0.10), (cx + 0.08, 0.01, 0.20), M["trim_stone"], bevel=True)
        p.box((cx - 0.07, -0.38, 0.04), (cx + 0.07, 0.01, 0.10), M["trim_stone"], bevel=True)
    # Wrought-iron balustrade (Z in [0.34, 1.24])
    z_top = 1.22
    p.box((-1.12, -0.76, z_top - 0.035), (1.12, -0.70, z_top), M["iron"], bevel=False)
    p.box((-1.12, -0.76, 0.38), (1.12, -0.70, 0.415), M["iron"], bevel=False)
    for sx in (-1.10, 1.10):
        p.box((sx - 0.022, -0.76, z_top - 0.035), (sx + 0.022, 0.01, z_top), M["iron"], bevel=False)
        p.box((sx - 0.022, -0.76, 0.38), (sx + 0.022, 0.01, 0.415), M["iron"], bevel=False)
        p.box((sx - 0.028, -0.76, 0.34), (sx + 0.028, -0.70, z_top + 0.02), M["iron"], bevel=False)
        for by in (-0.56, -0.36, -0.16):
            p.box((sx - 0.01, by - 0.01, 0.38), (sx + 0.01, by + 0.01, z_top - 0.03), M["iron"], bevel=False)
    for k in range(13):
        bx = -1.00 + 2.00 * k / 12.0
        p.box((bx - 0.01, -0.74, 0.38), (bx + 0.01, -0.72, z_top - 0.03), M["iron"], bevel=False)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_bay_window(M, coll, name):
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-0.96, 0.96, 0.62, 2.62)])
    # Projecting 3-facet canted bay shell (stays inside X in [-1.14, +1.14], Y in [-0.66, 0.02])
    # Stone plinth & base bracket
    base_poly = [(-1.08, 0.02), (-0.70, -0.64), (0.70, -0.64), (1.08, 0.02)]
    p.prism(base_poly, 0.36, 0.66, M["trim_stone"], bevel=True, plane="XY")
    # Sloped copper standing-seam bay roof cap
    p.prism(base_poly, 2.58, 2.74, M["trim_stone"], bevel=True, plane="XY")
    roof_top = [(-0.96, 0.02), (-0.52, -0.44), (0.52, -0.44), (0.96, 0.02)]
    # Tapered copper hip roof via bmesh loft
    r0 = [p.bm.verts.new((x, y, 2.74)) for x, y in base_poly]
    r1 = [p.bm.verts.new((x, y, 2.98)) for x, y in roof_top]
    faces = [p.bm.faces.new(r1)]
    for i in range(4):
        j = (i + 1) % 4
        faces.append(p.bm.faces.new((r0[i], r0[j], r1[j], r1[i])))
    import bmesh
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish(r0 + r1, M["copper"], False)

    # Corner mullions & framed glazing panels on the 3 front/canted faces
    corners = [(-1.04, 0.01), (-0.67, -0.60), (0.67, -0.60), (1.04, 0.01)]
    for cx, cy in corners:
        p.box((cx - 0.045, cy - 0.045, 0.66), (cx + 0.045, cy + 0.045, 2.58), M["trim_white"], bevel=False)
    for i in range(3):
        ax, ay = corners[i]
        bx, by = corners[i + 1]
        # Inset transmissive glass quad
        p.quad([(ax, ay, 0.72), (bx, by, 0.72), (bx, by, 2.52), (ax, ay, 2.52)], M["glass"])
        # Horizontal transom bar at Z = 1.98
        p.quad([(ax, ay - 0.01, 1.95), (bx, by - 0.01, 1.95), (bx, by - 0.01, 2.01), (ax, ay - 0.01, 2.01)], M["trim_white"])
    # Center mullion on front bay facet
    p.box((-0.025, -0.63, 0.66), (0.025, -0.57, 2.58), M["trim_white"], bevel=False)
    # Dark interior room behind bay opening
    CK.add_recessed_room_box(p, M, -0.92, 0.92, 0.66, 2.56, y_front=0.22, style="curtains", seed=55)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_fire_escape(M, coll, name):
    """Wrought-iron exterior fire escape balcony landing + diagonal stair flight (vertical continuity)."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Paired narrow service windows behind fire escape
    CK.add_wall_shell_with_openings(p, M, [(-1.04, -0.26, 0.72, 2.48), (0.26, 1.04, 0.72, 2.48)])
    CK.add_framed_window(p, M, -0.65, 0.72, 0.78, 1.76, frame_m=M["iron"], muntins=(0, 1), room_style="blinds", seed=66)
    CK.add_framed_window(p, M, 0.65, 0.72, 0.78, 1.76, frame_m=M["iron"], muntins=(0, 1), room_style="blinds", seed=67)

    # Steel grate landing deck at Z = 0.22..0.29, Y in [-0.96, 0.0], X in [-1.28, +1.28]
    p.box((-1.28, -0.96, 0.22), (1.28, 0.01, 0.29), M["iron"], bevel=False)
    # Diagonal steel wall brackets
    for bx in (-1.15, 0.0, 1.15):
        CK.add_tube(p, (bx, 0.0, 0.04), (bx, -0.90, 0.23), 0.024, M["iron"], seg=6)
    # Guardrails around landing (Z in [0.29, 1.24])
    for z_bar in (0.62, 0.94, 1.24):
        p.box((-1.28, -0.96, z_bar - 0.016), (1.28, -0.92, z_bar + 0.016), M["iron"], bevel=False)
        for sx in (-1.28, 1.28):
            p.box((sx - 0.016, -0.96, z_bar - 0.016), (sx + 0.016, 0.01, z_bar + 0.016), M["iron"], bevel=False)
    for px in (-1.26, -0.64, 0.0, 0.64, 1.26):
        p.box((px - 0.018, -0.96, 0.24), (px + 0.018, -0.92, 1.26), M["iron"], bevel=False)
    # Diagonal iron stair stringers & treads climbing from (X=-0.95, Z=0.28) to (X=+0.95, Z=3.172)
    # Note: angled cylinder end-cap of radius 0.032 adds ~0.018 m in Z, so 3.172 keeps max Z <= 3.190 < 3.1995!
    y_st0, y_st1 = -0.84, -0.34
    for sy in (y_st0, y_st1):
        CK.add_tube(p, (-0.98, sy, 0.28), (0.98, sy, 3.172), 0.032, M["iron"], seg=6)
        # Parallel stair handrail rising cleanly to landing rail above
        CK.add_tube(p, (-0.98, sy, 1.14), (0.98, sy, 3.182), 0.018, M["iron"], seg=6)
    n_treads = 11
    for ti in range(n_treads):
        frac = (ti + 0.5) / n_treads
        tx = -0.92 + 1.84 * frac
        tz = 0.34 + 2.78 * frac
        p.box((tx - 0.08, y_st0, tz - 0.015), (tx + 0.08, y_st1, tz + 0.015), M["iron"], bevel=False)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_ladder(M, coll, name):
    """Industrial steel service ladder with safety cage hoops, rail splice plates & wall standoffs."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [])
    # Twin vertical steel rails running 0.002..3.198 so stacked ladders stitch with ZERO floating gap!
    for rx in (-0.22, 0.22):
        CK.add_tube(p, (rx, -0.20, 0.002), (rx, -0.20, 3.198), 0.020, M["galv_dark"], seg=8)
        # Bolted steel rail splice cuffs near bottom/top seam
        p.box((rx - 0.028, -0.225, 0.002), (rx + 0.028, -0.175, 0.065), M["iron"], bevel=False)
        p.box((rx - 0.028, -0.225, 3.135), (rx + 0.028, -0.175, 3.198), M["iron"], bevel=False)
        for sz in (0.35, 1.55, 2.75):
            p.box((rx - 0.025, -0.20, sz - 0.025), (rx + 0.025, 0.01, sz + 0.025), M["galv_dark"], bevel=False)
    # Horizontal rungs every 0.30 m
    for k in range(10):
        rz = 0.22 + k * 0.30
        CK.add_tube(p, (-0.22, -0.20, rz), (0.22, -0.20, rz), 0.013, M["galv_steel"], seg=8)
    # Protective safety cage hoops (Z = 0.55, 1.45, 2.35, 3.05) + 3 continuous vertical straps (0.002..3.198)
    cage_r = 0.38
    cy_c = -0.56
    n_arc = 10
    for hz in (0.55, 1.45, 2.35, 3.05):
        pts = [
            (cage_r * math.cos(math.pi * i / n_arc), cy_c - cage_r * math.sin(math.pi * i / n_arc))
            for i in range(n_arc + 1)
        ]
        for i in range(n_arc):
            CK.add_tube(p, (pts[i][0], pts[i][1], hz), (pts[i + 1][0], pts[i + 1][1], hz), 0.014, M["galv_dark"], seg=6)
        # Connect hoop ends back to wall rails
        CK.add_tube(p, (-0.22, -0.20, hz), (-cage_r, cy_c, hz), 0.014, M["galv_dark"], seg=6)
        CK.add_tube(p, (0.22, -0.20, hz), (cage_r, cy_c, hz), 0.014, M["galv_dark"], seg=6)
    for ang in (math.pi * 0.25, math.pi * 0.5, math.pi * 0.75):
        vx = cage_r * math.cos(ang)
        vy = cy_c - cage_r * math.sin(ang)
        CK.add_tube(p, (vx, vy, 0.002), (vx, vy, 3.198), 0.012, M["galv_dark"], seg=6)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_vent_grille(M, coll, name):
    """Mechanical brick wall with recessed galvanized louvered intake grille & exterior exhaust duct."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-0.88, 0.88, 1.05, 2.35)])
    # Dark plenum backing inside opening
    p.box((-0.88, 0.20, 1.05), (0.88, 0.28, 2.35), M["int_dark"], bevel=False)
    # Heavy galvanized frame surround
    p.box((-0.94, -0.05, 0.99), (0.94, 0.20, 1.07), M["galv_dark"], bevel=True)
    p.box((-0.94, -0.05, 2.33), (0.94, 0.20, 2.41), M["galv_dark"], bevel=True)
    p.box((-0.94, -0.05, 1.07), (-0.86, 0.20, 2.33), M["galv_dark"], bevel=True)
    p.box((0.86, -0.05, 1.07), (0.94, 0.20, 2.33), M["galv_dark"], bevel=True)
    p.box((-0.03, -0.04, 1.07), (0.03, 0.16, 2.33), M["galv_dark"], bevel=False)
    # Angled rain-shedding louver blades
    for k in range(11):
        lz = 1.14 + k * 0.108
        CK.add_angled_box(p, (0.0, 0.03, lz), (1.70, 0.12, 0.018), (math.radians(-34), 0.0, 0.0), M["galv_steel"])
    # Secondary round steel exhaust hood & conduit to the right
    p.box((0.96, -0.18, 0.36), (1.26, 0.01, 0.82), M["galv_steel"], bevel=True)
    CK.add_tube(p, (1.11, -0.09, 0.82), (1.11, -0.09, 2.86), 0.055, M["galv_steel"], seg=10)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_ground_door(M, coll, name):
    """Ground-floor civic/brownstone entrance door with mahogany double leaf, transom, stoop & granite plinth."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-0.72, 0.72, 0.18, 2.66)], wall_mat=M["limestone"], skip_string_x=(-0.84, 0.84))
    # Granite lower plinth flanks (strictly clear of X = +-1.50? Keep flush X in [-1.42, -0.84] & [+0.84, +1.42]
    # so X = +-1.50 border cross-section matches base wall!)
    p.box((-1.36, -0.045, CK.STRING_Z1), (-0.84, 0.01, 0.68), M["plinth_granite"], bevel=True)
    p.box((0.84, -0.045, CK.STRING_Z1), (1.36, 0.01, 0.68), M["plinth_granite"], bevel=True)
    # Stone door surround pilasters + moulded pediment hood
    for sx in (-0.80, 0.80):
        p.box((sx - 0.09, -0.12, 0.14), (sx + 0.09, 0.04, 2.74), M["trim_stone"], bevel=True)
    p.box((-1.02, -0.22, 2.72), (1.02, 0.04, 2.94), M["lintel_stone"], bevel=True)
    # Recessed mahogany double door (Z in [0.22, 2.22]) + upper glass transom (Z in [2.26, 2.62])
    y_d = 0.18
    p.box((-0.72, 0.02, 2.20), (0.72, y_d + 0.04, 2.28), M["trim_white"], bevel=False)
    p.quad([(-0.68, y_d, 2.28), (0.68, y_d, 2.28), (0.68, y_d, 2.62), (-0.68, y_d, 2.62)], M["glass"])
    # Door leaves with raised mahogany panels & glazed upper lights + brass handles
    for side in (-1, 1):
        dx0 = -0.68 if side < 0 else 0.02
        dx1 = -0.02 if side < 0 else 0.68
        p.box((dx0, y_d, 0.22), (dx1, y_d + 0.05, 1.18), M["door_wood"], bevel=True)
        p.box((dx0, y_d, 1.98), (dx1, y_d + 0.05, 2.20), M["door_wood"], bevel=False)
        p.box((dx0, y_d, 1.18), (dx0 + 0.10, y_d + 0.05, 1.98), M["door_wood"], bevel=False)
        p.box((dx1 - 0.10, y_d, 1.18), (dx1, y_d + 0.05, 1.98), M["door_wood"], bevel=False)
        p.quad([(dx0 + 0.10, y_d + 0.02, 1.18), (dx1 - 0.10, y_d + 0.02, 1.18),
                (dx1 - 0.10, y_d + 0.02, 1.98), (dx0 + 0.10, y_d + 0.02, 1.98)], M["glass"])
        # Brass pull handle
        hx = -0.09 if side < 0 else 0.09
        CK.add_tube(p, (hx, y_d - 0.045, 1.02), (hx, y_d - 0.045, 1.28), 0.014, M["gold"], seg=8)
    # Recessed foyer room behind door
    CK.add_recessed_room_box(p, M, -0.68, 0.68, 0.24, 2.60, y_front=y_d + 0.06, style="residential", seed=77)
    # Limestone stoop steps & wrought-iron handrails (strictly Z >= 0.02 so ny border stays clean!)
    p.box((-0.94, -0.58, 0.02), (0.94, 0.04, 0.22), M["trim_stone"], bevel=True)
    p.box((-0.90, -0.92, 0.02), (0.90, -0.58, 0.11), M["trim_stone"], bevel=True)
    for rx in (-0.86, 0.86):
        CK.add_tube(p, (rx, -0.86, 0.11), (rx, -0.86, 0.92), 0.018, M["iron"], seg=8)
        CK.add_tube(p, (rx, -0.06, 0.22), (rx, -0.06, 1.05), 0.018, M["iron"], seg=8)
        CK.add_tube(p, (rx, -0.86, 0.92), (rx, -0.04, 1.05), 0.020, M["iron"], seg=8)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_chicago_window(M, coll, name):
    """Upper brick wall with wide tripartite Chicago studio window & bronze mullions (breaks repetition)."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-1.02, 1.02, 0.84, 2.54)])
    CK.add_framed_window(
        p, M, 0.0, 0.84, 2.04, 1.70,
        frame_m=M["bronze"], muntins=(2, 1), room_style="blinds", seed=108,
    )
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_flowerbox_window(M, coll, name):
    """Upper brick wall with shuttered sash window, wrought-iron window box & trailing greenery."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-0.60, 0.60, 0.90, 2.56)])
    CK.add_framed_window(p, M, 0.0, 0.90, 1.20, 1.66, muntins=(1, 1), shutters=True, room_style="curtains", seed=109)
    # Recessed wood/iron flower box sitting cleanly below sill (X in [-0.66, +0.66], Y in [-0.30, -0.02])
    p.box((-0.66, -0.28, 0.58), (0.66, -0.02, 0.80), M["iron"], bevel=True)
    p.box((-0.60, -0.24, 0.72), (0.60, -0.06, 0.80), M["soil"], bevel=False)
    for sx in (-0.52, 0.52):
        CK.add_tube(p, (sx, 0.0, 0.44), (sx, -0.24, 0.60), 0.014, M["iron"], seg=6)
    for idx, (bx, by) in enumerate((
        (-0.48, -0.15), (-0.30, -0.18), (-0.12, -0.14), (0.06, -0.17), (0.24, -0.15), (0.44, -0.17),
    )):
        _add_organic_shrub(p, M, bx, by, 0.77, 0.105, 0.125, seed=idx + 90)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_blind_arch(M, coll, name):
    """Upper brick wall with classical recessed blind-arch pier relief & limestone impost blocks."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [])
    # Subtle framed masonry piers & recessed panel relief (strictly inside X in [-1.18, +1.18])
    p.box((-1.12, -0.04, 0.12), (-0.82, 0.01, 2.86), M["brick"], bevel=True)
    p.box((0.82, -0.04, 0.12), (1.12, 0.01, 2.86), M["brick"], bevel=True)
    p.box((-1.16, -0.06, 2.24), (-0.78, 0.01, 2.38), M["trim_stone"], bevel=True)
    p.box((0.78, -0.06, 2.24), (1.16, 0.01, 2.38), M["trim_stone"], bevel=True)
    p.box((-1.16, -0.05, 2.84), (1.16, 0.01, 2.98), M["lintel_stone"], bevel=True)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_ground_storefront(M, coll, name, style="shop"):
    """Ground-floor commercial storefront with plate-glass display, stocked shop interior, & sculpted canvas awning."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-1.24, 1.24, 0.42, 2.52)], wall_mat=M["limestone"])
    # Honed granite stallriser / bulkhead under shop glass
    p.box((-1.26, -0.05, CK.STRING_Z1), (1.26, 0.22, 0.48), M["plinth_granite"], bevel=True)
    if style == "cafe":
        fm = M["door_wood"]
        fascia_m = M["shutter_green"]
        awn_pri = M["awning_green"]
        drop, out = 0.48, 0.80
        seed = 88
    elif style == "boutique":
        fm = M["iron"]
        fascia_m = M["awning_navy"]
        awn_pri = M["awning_navy"]
        drop, out = 0.44, 0.74
        seed = 90
    else:
        fm = M["bronze"]
        fascia_m = M["iron"]
        awn_pri = M["awning_red"]
        drop, out = 0.42, 0.70
        seed = 89
    y_gl = 0.18
    p.box((-1.24, 0.02, 0.46), (-1.16, y_gl + 0.04, 2.52), fm, bevel=False)
    p.box((1.16, 0.02, 0.46), (1.24, y_gl + 0.04, 2.52), fm, bevel=False)
    p.box((-1.24, 0.02, 2.44), (1.24, y_gl + 0.04, 2.52), fm, bevel=False)
    p.box((-1.24, 0.02, 2.02), (1.24, y_gl + 0.04, 2.08), fm, bevel=False)
    for mx in (-0.42, 0.42):
        p.box((mx - 0.032, 0.06, 0.48), (mx + 0.032, y_gl + 0.03, 2.46), fm, bevel=False)
    # Large transmissive display glass
    p.quad([(-1.16, y_gl, 0.48), (1.16, y_gl, 0.48), (1.16, y_gl, 2.44), (-1.16, y_gl, 2.44)], M["glass"])
    # Recessed stocked shop interior
    CK.add_recessed_room_box(p, M, -1.16, 1.16, 0.48, 2.44, y_front=y_gl + 0.03, y_back=0.92, style="shop", seed=seed)
    # Signboard fascia frieze & sculpted sagged canvas awning with scalloped valance
    p.box((-1.32, -0.07, 2.54), (1.32, 0.02, 2.94), fascia_m, bevel=True)
    p.box((-1.34, -0.10, 2.94), (1.34, 0.02, 3.04), M["lintel_stone"], bevel=True)
    CK.add_striped_awning(p, M, -1.26, 1.26, 2.54, drop=drop, out=out, stripes=8, primary_mat=awn_pri, secondary_mat=M["awning_cream"])
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_wall_ground_plinth_window(M, coll, name):
    """Ground-floor rusticated limestone ashlar wall with recessed arched window & heavy plinth."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    CK.add_wall_shell_with_openings(p, M, [(-0.62, 0.62, 0.88, 2.48)], wall_mat=M["limestone"])
    p.box((-1.38, -0.045, CK.STRING_Z1), (1.38, 0.01, 0.64), M["plinth_granite"], bevel=True)
    CK.add_framed_window(p, M, 0.0, 0.88, 1.24, 1.60, muntins=(1, 1), arch=True, room_style="blinds", seed=91)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


# --- B. Roof & Ground-Deck `00001111` subtypes (6 extra roof + 4 ground-deck + 1 base = 11 total) ---

def _add_canonical_deck_slab(p, M, top_mat):
    """Canonical `00001111` slab (`X, Y in [-1.5, +1.5], Z in [1.32, 1.60]`) matching `kit_roof_quad` to 0.000 mm."""
    p.box((-HALF_W, -HALF_W, HALF_H - T), (HALF_W, HALF_W, HALF_H - 0.04), M["interior_core"], bevel=False)
    p.box((-HALF_W, -HALF_W, HALF_H - 0.04), (HALF_W, HALF_W, HALF_H), top_mat, bevel=False)


def _build_roof_hatch(M, coll, name):
    """Insulated steel rooftop access hatch on curb with safety guardrail & interior ladder stub."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    z0 = HALF_H
    # Insulated galvanized steel curb & hinged lid (slightly propped / latched)
    p.box((-0.62, -0.52, z0), (0.62, 0.52, z0 + 0.34), M["galv_dark"], bevel=True)
    p.box((-0.68, -0.58, z0 + 0.34), (0.68, 0.58, z0 + 0.42), M["galv_steel"], bevel=True)
    # Grab handle & latch on hatch lid
    CK.add_tube(p, (-0.18, -0.44, z0 + 0.44), (0.18, -0.44, z0 + 0.44), 0.015, M["iron"], seg=6)
    # OSHA safety-yellow perimeter guardrail around hatch (open entry gate on -Y)
    for sx in (-0.82, 0.82):
        for sy in (-0.72, 0.72):
            CK.add_tube(p, (sx, sy, z0), (sx, sy, z0 + 1.06), 0.022, M["safety_yellow"], seg=8)
    for rz in (z0 + 0.54, z0 + 1.04):
        CK.add_tube(p, (-0.82, 0.72, rz), (0.82, 0.72, rz), 0.020, M["safety_yellow"], seg=8)
        CK.add_tube(p, (-0.82, -0.72, rz), (-0.82, 0.72, rz), 0.020, M["safety_yellow"], seg=8)
        CK.add_tube(p, (0.82, -0.72, rz), (0.82, 0.72, rz), 0.020, M["safety_yellow"], seg=8)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_roof_hvac(M, coll, name):
    """Commercial rooftop HVAC condensing unit."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    CK.add_rooftop_hvac_unit(p, M, cx=0.0, cy=0.0, z0=HALF_H)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_roof_skylight(M, coll, name):
    """Architectural hipped glass skylight on dark metal curb with mullion rafters & dark shaft."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    z0 = HALF_H
    # Insulated curb & dark interior light-well backing
    p.box((-0.96, -0.74, z0), (0.96, 0.74, z0 + 0.24), M["galv_dark"], bevel=True)
    p.box((-0.86, -0.64, z0 + 0.04), (0.86, 0.64, z0 + 0.25), M["int_dark"], bevel=False)
    # Hipped glazed roof slopes (4 facets rising from Z = z0+0.24 to ridge at Z = z0+0.78)
    z1, z2 = z0 + 0.24, z0 + 0.78
    c_bl, c_br, c_tr, c_tl = (-0.90, -0.68, z1), (0.90, -0.68, z1), (0.90, 0.68, z1), (-0.90, 0.68, z1)
    r_l, r_r = (-0.34, 0.0, z2), (0.34, 0.0, z2)
    p.quad([c_bl, c_br, r_r, r_l], M["glass"])
    p.quad([c_tr, c_tl, r_l, r_r], M["glass"])
    p.quad([c_tl, c_bl, r_l], M["glass"])
    p.quad([c_br, c_tr, r_r], M["glass"])
    # Dark aluminum hip rafters, ridge bar & intermediate mullions
    for a, b in ((c_bl, r_l), (c_tl, r_l), (c_br, r_r), (c_tr, r_r), (r_l, r_r)):
        CK.add_tube(p, a, b, 0.026, M["iron"], seg=6)
    for mx in (-0.34, 0.0, 0.34):
        CK.add_tube(p, (mx, -0.68, z1), (mx, 0.0, z2), 0.018, M["iron"], seg=6)
        CK.add_tube(p, (mx, 0.68, z1), (mx, 0.0, z2), 0.018, M["iron"], seg=6)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_roof_solar(M, coll, name):
    """Two tilted rows of photovoltaic solar panels on galvanized ballast racks."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    z0 = HALF_H
    tilt = math.radians(24)
    for row_y in (-0.64, 0.54):
        # Concrete ballast blocks + aluminum racking rails
        for bx in (-0.88, 0.0, 0.88):
            p.box((bx - 0.14, row_y - 0.36, z0), (bx + 0.14, row_y + 0.36, z0 + 0.08), M["soffit_concrete"], bevel=False)
            CK.add_tube(p, (bx, row_y - 0.30, z0 + 0.08), (bx, row_y - 0.30, z0 + 0.22), 0.02, M["galv_steel"], seg=6)
            CK.add_tube(p, (bx, row_y + 0.30, z0 + 0.08), (bx, row_y + 0.30, z0 + 0.50), 0.02, M["galv_steel"], seg=6)
        # 2 solar modules per row (aluminum frame + dark photovoltaic glass face)
        for px in (-0.60, 0.60):
            CK.add_angled_box(p, (px, row_y, z0 + 0.36), (1.14, 0.86, 0.036), (tilt, 0.0, 0.0), M["galv_steel"])
            CK.add_angled_box(p, (px, row_y - 0.008, z0 + 0.376), (1.06, 0.78, 0.014), (tilt, 0.0, 0.0), M["solar_cell"])
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _add_organic_shrub(p, M, cx, cy, z0, radius, height, seed=0):
    """Build a realistic multi-tuft landscaped shrub (irregular jittered leaf clusters + woody stems).

    Avoids cartoonish smooth spheres by composing layered angular foliage sub-tufts in three
    calibrated botanical tones (`foliage`, `foliage_dark`, `foliage_olive`) over woody stems.
    """
    mats = (M["foliage"], M["foliage_dark"], M["foliage_olive"])
    # Subtle woody basal stems
    for si in range(3):
        ang = seed * 1.7 + si * 2.094
        CK.add_tube(
            p, (cx, cy, z0),
            (cx + radius * 0.28 * math.cos(ang), cy + radius * 0.28 * math.sin(ang), z0 + height * 0.45),
            0.016, M["bark"], seg=5,
        )
    # 7 overlapping irregular faceted foliage tufts (sub=1 icospheres with deterministic vertex displacement!)
    offsets = [
        (0.0, 0.0, 0.62, 0.56),
        (0.46, 0.18, 0.44, 0.46),
        (-0.44, 0.22, 0.46, 0.45),
        (0.18, -0.46, 0.42, 0.44),
        (-0.24, -0.40, 0.48, 0.43),
        (0.32, 0.36, 0.54, 0.38),
        (-0.30, -0.10, 0.66, 0.40),
    ]
    for idx, (ox, oy, oz, rf) in enumerate(offsets):
        ang = seed * 0.91 + idx * 1.37
        ca, sa = math.cos(ang), math.sin(ang)
        rx = (ox * ca - oy * sa) * radius
        ry = (ox * sa + oy * ca) * radius
        rz = z0 + oz * height
        r_tuft = radius * rf
        verts = bmesh.ops.create_icosphere(p.bm, subdivisions=1, radius=r_tuft)["verts"]
        # Deterministic organic perturbation per vertex so foliage reads as crisp irregular leaf clusters
        for vi, v in enumerate(verts):
            h_hash = math.sin((seed + 1) * 17.3 + idx * 31.7 + vi * 53.1)
            h_hash2 = math.cos((seed + 2) * 23.1 + idx * 19.3 + vi * 41.7)
            v.co.x *= 1.0 + 0.24 * h_hash
            v.co.y *= 1.0 + 0.24 * h_hash2
            v.co.z *= (height / max(radius, 0.1)) * (0.72 + 0.22 * h_hash)
            v.co.x += cx + rx
            v.co.y += cy + ry
            v.co.z += rz
        p._finish(verts, mats[(seed + idx) % len(mats)], False)


def _build_roof_green(M, coll, name):
    """Intensive green roof modular bed with limestone curbing, soil, sedum strips & organic shrub beds."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    z0 = HALF_H
    # Perimeter stone tray curb leaving a 22 cm gravel drainage border
    c_out, c_in, ch = 1.24, 1.12, 0.22
    p.box((-c_out, -c_out, z0), (c_out, -c_in, z0 + ch), M["trim_stone"], bevel=True)
    p.box((-c_out, c_in, z0), (c_out, c_out, z0 + ch), M["trim_stone"], bevel=True)
    p.box((-c_out, -c_in, z0), (-c_in, c_in, z0 + ch), M["trim_stone"], bevel=True)
    p.box((c_in, -c_in, z0), (c_out, c_in, z0 + ch), M["trim_stone"], bevel=True)
    # Soil substrate & terraced sedum groundcover strips
    p.box((-c_in, -c_in, z0), (c_in, c_in, z0 + 0.15), M["soil"], bevel=False)
    p.box((-c_in + 0.03, -c_in + 0.03, z0 + 0.15), (c_in - 0.03, c_in - 0.03, z0 + 0.19), M["grass"], bevel=False)
    # Central architectural stone walkway stepping strip across green roof tray
    p.box((-0.18, -c_in + 0.04, z0 + 0.18), (0.18, c_in - 0.04, z0 + 0.22), M["pavers"], bevel=True)
    # Organic multi-tuft perennial shrub plantings on left & right beds
    for idx, (mx, my, r, hh) in enumerate((
        (-0.66, -0.58, 0.30, 0.30),
        (-0.62, 0.12, 0.26, 0.26),
        (-0.60, 0.66, 0.28, 0.32),
        (0.62, -0.52, 0.28, 0.28),
        (0.64, 0.20, 0.30, 0.34),
        (0.56, 0.72, 0.24, 0.24),
    )):
        _add_organic_shrub(p, M, mx, my, z0 + 0.17, r, hh, seed=idx + 10)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_roof_vents(M, coll, name):
    """Twin galvanized rooftop mushroom exhaust ventilators + insulated duct run."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    z0 = HALF_H
    # Twin galvanized exhaust ventilators
    for vx, vy, r in ((-0.58, -0.35, 0.28), (0.52, 0.40, 0.24)):
        p.box((vx - r, vy - r, z0), (vx + r, vy + r, z0 + 0.20), M["galv_dark"], bevel=True)
        p.cyl((vx, vy, z0 + 0.20), r * 0.72, 0.36, M["galv_steel"], seg=14)
        p.cyl((vx, vy, z0 + 0.52), r * 1.18, 0.14, M["galv_steel"], seg=14, r2=r * 0.82)
        p.cyl((vx, vy, z0 + 0.66), r * 0.82, 0.05, M["galv_dark"], seg=14, r2=0.04)
    # Galvanized rectangular plenum duct & support stanchions
    p.box((-0.92, 0.46, z0 + 0.18), (0.04, 0.84, z0 + 0.54), M["galv_steel"], bevel=True)
    for sx in (-0.76, -0.14):
        p.box((sx - 0.04, 0.48, z0), (sx + 0.04, 0.82, z0 + 0.18), M["galv_dark"], bevel=False)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_roof_bulkhead(M, coll, name):
    """Rooftop brick & zinc stair bulkhead access housing with steel fire door & roof coping."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    z0 = HALF_H
    # Compact brick stair-tower bulkhead (X in [-0.88, +0.88], Y in [-0.72, +0.92], Z in [z0, z0+1.52])
    p.box((-0.88, -0.72, z0), (0.88, 0.92, z0 + 1.44), M["brick"], bevel=False)
    p.box((-0.94, -0.78, z0 + 1.44), (0.94, 0.98, z0 + 1.54), M["trim_stone"], bevel=True)
    p.box((-0.90, -0.74, z0), (0.90, 0.94, z0 + 0.14), M["zinc_flash"], bevel=False)
    # Recessed steel rooftop access door on -Y face
    p.box((-0.44, -0.76, z0 + 0.08), (0.44, -0.70, z0 + 1.32), M["galv_dark"], bevel=True)
    p.box((-0.38, -0.74, z0 + 0.12), (0.38, -0.68, z0 + 1.26), M["galv_steel"], bevel=False)
    CK.add_tube(p, (0.26, -0.78, z0 + 0.62), (0.26, -0.78, z0 + 0.78), 0.012, M["iron"], seg=6)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_deck_pavers(M, coll, name):
    """Ground-deck architectural stone pavers courtyard with clean ashlar border & linear brass slot drain."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["pavers"])
    z0 = HALF_H
    # Subtle architectural limestone banding inset + slim linear bronze trench drain (no dark blotch!)
    p.box((-1.10, -0.055, z0), (1.10, 0.055, z0 + 0.008), M["galv_dark"], bevel=False)
    for k in range(11):
        gx = -1.00 + 0.20 * k
        p.box((gx - 0.014, -0.045, z0 + 0.006), (gx + 0.014, 0.045, z0 + 0.012), M["galv_steel"], bevel=False)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_deck_asphalt(M, coll, name):
    """Ground-deck asphalt roadway/lot with painted thermoplastic lane dash & subtle cast-iron utility cover."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["asphalt"])
    z0 = HALF_H
    # Painted lane markings (strictly interior to +-1.25 m so boundary profile matches exact slab!)
    p.box((-0.82, -0.065, z0), (0.82, 0.065, z0 + 0.005), M["paint_line"], bevel=False)
    # Realistic weathered dark-steel utility ring + recessed cover flush with pavement
    p.cyl((0.78, 0.78, z0), 0.28, 0.007, M["galv_dark"], seg=16)
    p.cyl((0.78, 0.78, z0 + 0.004), 0.24, 0.005, M["plinth_granite"], seg=16)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_deck_grass(M, coll, name):
    """Ground-deck urban lawn turf with inset limestone stepping stones."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["grass"])
    z0 = HALF_H
    # Inset stone stepping pavers (strictly interior so border stays 0.000 mm exact)
    for sx, sy in ((-0.75, -0.12), (0.0, 0.08), (0.75, -0.06)):
        p.box((sx - 0.28, sy - 0.24, z0), (sx + 0.28, sy + 0.24, z0 + 0.028), M["pavers"], bevel=True)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_deck_planter(M, coll, name):
    """Ground-deck stone plaza with raised limestone planter box, soil, and clipped evergreen shrubs."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["pavers"])
    z0 = HALF_H
    # Raised limestone planter bench-curb (X, Y in [-0.94, +0.94], Z in [z0, z0 + 0.48])
    p.box((-0.94, -0.94, z0), (0.94, 0.94, z0 + 0.42), M["trim_stone"], bevel=True)
    p.box((-1.00, -1.00, z0 + 0.42), (1.00, -0.78, z0 + 0.50), M["trim_stone"], bevel=True)
    p.box((-1.00, 0.78, z0 + 0.42), (1.00, 1.00, z0 + 0.50), M["trim_stone"], bevel=True)
    p.box((-1.00, -0.78, z0 + 0.42), (-0.78, 0.78, z0 + 0.50), M["trim_stone"], bevel=True)
    p.box((0.78, -0.78, z0 + 0.42), (1.00, 0.78, z0 + 0.50), M["trim_stone"], bevel=True)
    p.box((-0.78, -0.78, z0 + 0.34), (0.78, 0.78, z0 + 0.44), M["soil"], bevel=False)
    # Layered organic ornamental shrubs & central clipped evergreen treelet (no cartoon spheres!)
    for idx, (sx, sy, r, hh) in enumerate((
        (-0.42, -0.38, 0.28, 0.34),
        (0.40, -0.34, 0.26, 0.30),
        (-0.36, 0.40, 0.28, 0.36),
        (0.42, 0.38, 0.27, 0.32),
        (0.0, 0.0, 0.38, 0.56),
    )):
        _add_organic_shrub(p, M, sx, sy, z0 + 0.42, r, hh, seed=idx + 40)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


# --- C. Outer Corner `00010001`, Inner Corner `01110111`, Parapet Edge `00000011`,
#        Parapet Corner `00000001`, Setback `00111111` subtypes ---

def _build_outer_corner_pilaster(M, kit, coll, name):
    """Outer corner `00010001` with classical fluted limestone corner pilasters instead of quoins."""
    h = _make_holder(name, coll)
    # Link exact boundary-preserving half-walls from kit!
    _link_component(f"{name}_w1", kit["wall_half_bot"], h, coll, loc=(-OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_w2", kit["wall_half_top"], h, coll, loc=(-OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_w3", kit["wall_half_bot"], h, coll, loc=(0.0, OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    _link_component(f"{name}_w4", kit["wall_half_top"], h, coll, loc=(0.0, OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    # Custom classical corner pilaster (strictly inside Z in [0.03, 3.16], zero boundary impact!)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Mitered stringcourse corner
    p.box((-0.01, -CK.STRING_PROJ, CK.STRING_Z0), (CK.STRING_PROJ, 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    # Continuous corner pilaster shaft (Z in [CK.STRING_Z1, 3.00]) + base & Doric capital
    p.box((-0.26, -0.05, CK.STRING_Z1), (0.05, 0.02, 3.00), M["trim_stone"], bevel=True)
    p.box((-0.02, -0.05, CK.STRING_Z1), (0.05, 0.26, 3.00), M["trim_stone"], bevel=True)
    # Capital abacus
    p.box((-0.30, -0.09, 2.94), (0.09, 0.02, 3.12), M["trim_stone"], bevel=True)
    p.box((-0.02, -0.09, 2.94), (0.09, 0.30, 3.12), M["trim_stone"], bevel=True)
    _attach_part_child(f"{name}_pilaster", p, h, coll)
    return h


def _build_outer_corner_ground(M, coll, name):
    """Ground-floor outer corner `00010001` with civic limestone + rusticated granite corner pier."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Exact canonical outer-corner wall shells
    p.box((-HALF_W, 0.0, 0.0), (0.0, T, CELL_H), M["limestone"], bevel=False)
    p.box((-T, 0.0, 0.0), (0.0, HALF_W, CELL_H), M["limestone"], bevel=False)
    # Canonical stringcourse runs + miter
    p.box((-HALF_W, -CK.STRING_PROJ, CK.STRING_Z0), (CK.STRING_PROJ, 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    p.box((-0.01, -CK.STRING_PROJ, CK.STRING_Z0), (CK.STRING_PROJ, HALF_W, CK.STRING_Z1), M["trim_stone"], bevel=False)
    # Heavy granite ground corner pier (stays strictly away from X=-1.50, Y=+1.50, Z=0/3.2!)
    p.box((-0.44, -0.045, CK.STRING_Z1), (0.045, 0.02, 0.72), M["plinth_granite"], bevel=True)
    p.box((-0.02, -0.045, CK.STRING_Z1), (0.045, 0.44, 0.72), M["plinth_granite"], bevel=True)
    # Heavy rusticated limestone corner quoins above plinth
    for i in range(6):
        zb = 0.76 + i * 0.38
        zt = zb + 0.34
        lx = 0.38 if i % 2 == 0 else 0.24
        ly = 0.24 if i % 2 == 0 else 0.38
        p.box((-lx, -0.04, zb), (0.04, 0.02, zt), M["trim_stone"], bevel=True)
        p.box((-0.02, -0.04, zb), (0.04, ly, zt), M["trim_stone"], bevel=True)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_outer_corner_plain(M, kit, coll, name):
    """Clean brick outer corner `00010001` with subtle vertical stone edge fillet (no heavy quoins)."""
    h = _make_holder(name, coll)
    _link_component(f"{name}_w1", kit["wall_half_bot"], h, coll, loc=(-OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_w2", kit["wall_half_top"], h, coll, loc=(-OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_w3", kit["wall_half_bot"], h, coll, loc=(0.0, OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    _link_component(f"{name}_w4", kit["wall_half_top"], h, coll, loc=(0.0, OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Mitered stringcourse corner matching STRING_PROJ cleanly
    p.box((-0.01, -CK.STRING_PROJ, CK.STRING_Z0), (CK.STRING_PROJ, 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    _attach_part_child(f"{name}_miter", p, h, coll)
    return h


def _build_inner_corner_chamfer(M, kit, coll, name):
    """Concave inner corner `01110111` with chamfered limestone fillet & continuous utility conduit risers."""
    h = _make_holder(name, coll)
    _link_component(f"{name}_w1", kit["wall_half_bot"], h, coll, loc=(OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_w2", kit["wall_half_top"], h, coll, loc=(OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_w3", kit["wall_half_bot"], h, coll, loc=(0.0, -OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    _link_component(f"{name}_w4", kit["wall_half_top"], h, coll, loc=(0.0, -OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Exact canonical T x T solid corner tie post (flush Z=0..3.2!)
    p.box((-T, 0.0, 0.0), (0.0, T, CELL_H), M["brick"], bevel=False)
    # Chamfered limestone corner fillet (Z in [0.12, 3.198]) + continuous twin steel conduit pipes
    p.prism([(0.0, 0.0), (0.14, 0.0), (0.0, -0.14)], 0.12, 3.198, M["trim_stone"], bevel=False, plane="XY")
    CK.add_tube(p, (0.20, -0.045, 0.002), (0.20, -0.045, 3.198), 0.018, M["galv_dark"], seg=8)
    CK.add_tube(p, (0.045, -0.20, 0.002), (0.045, -0.20, 3.198), 0.018, M["galv_dark"], seg=8)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_inner_corner_ground(M, coll, name):
    """Ground-floor concave inner corner `01110111` with limestone walls, granite plinth & cast-iron drain shoe."""
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((0.0, 0.0, 0.0), (HALF_W, T, CELL_H), M["limestone"], bevel=False)
    p.box((-T, -HALF_W, 0.0), (0.0, 0.0, CELL_H), M["limestone"], bevel=False)
    p.box((-T, 0.0, 0.0), (0.0, T, CELL_H), M["limestone"], bevel=False)
    # Canonical stringcourses on both half-walls
    p.box((0.0, -CK.STRING_PROJ, CK.STRING_Z0), (HALF_W, 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    p.box((-0.01, -HALF_W, CK.STRING_Z0), (CK.STRING_PROJ, 0.0, CK.STRING_Z1), M["trim_stone"], bevel=False)
    # Granite lower plinth trim (interior to notch) + continuous cast-iron downspout shoe & top collar
    p.box((0.0, -0.045, CK.STRING_Z1), (1.30, 0.01, 0.64), M["plinth_granite"], bevel=True)
    p.box((-0.01, -1.30, CK.STRING_Z1), (0.045, 0.0, 0.64), M["plinth_granite"], bevel=True)
    CK.add_tube(p, (0.075, -0.075, 0.24), (0.075, -0.075, 3.198), 0.042, M["zinc_flash"], seg=10)
    CK.add_tube(p, (0.075, -0.075, 3.148), (0.075, -0.075, 3.198), 0.050, M["iron"], seg=10)
    CK.add_tube(p, (0.075, -0.075, 0.24), (0.20, -0.20, 0.04), 0.050, M["iron"], seg=10)
    _attach_part_child(f"{name}_mesh", p, h, coll)
    return h


def _build_parapet_pediment(M, kit, coll, name):
    """Crown parapet edge `00000011` with raised stepped limestone pediment crest & sculpted crown corbels."""
    h = _make_holder(name, coll)
    # Keep exact base linked assembly so all 6 boundary faces match 0.000 mm!
    for cx in (0, 1):
        x_pos = -OCT_HALF if cx == 0 else OCT_HALF
        _link_component(f"{name}_wb{cx}", kit["wall_half_bot"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_pr{cx}", kit["parapet_run"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_cb{cx}", kit["cornice_corbels"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_rq{cx}", kit["roof_quad"], h, coll, loc=(x_pos, OCT_HALF, 0.0), rot_z=0.0)
    # Raised central pediment crest strictly inside X in [-1.12, +1.12]
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-1.08, 0.0, CK.COPING_TOP_Z), (1.08, T, CK.COPING_TOP_Z + 0.34), M["brick"], bevel=False)
    p.box((-1.14, -0.07, CK.COPING_TOP_Z + 0.34), (1.14, T + 0.05, CK.COPING_TOP_Z + 0.44), M["trim_stone"], bevel=True)
    # Recessed limestone tablet plaque centered on parapet face
    p.box((-0.78, -0.04, HALF_H + 0.14), (0.78, 0.02, CK.PARAPET_TOP_Z - 0.10), M["trim_stone"], bevel=True)
    _attach_part_child(f"{name}_crest", p, h, coll)
    return h


def _build_parapet_scupper_rail(M, kit, coll, name):
    """Crown parapet edge `00000011` with galvanized rooftop safety guardrail, zinc scupper & crown corbels."""
    h = _make_holder(name, coll)
    for cx in (0, 1):
        x_pos = -OCT_HALF if cx == 0 else OCT_HALF
        _link_component(f"{name}_wb{cx}", kit["wall_half_bot"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_pr{cx}", kit["parapet_run"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_cb{cx}", kit["cornice_corbels"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_rq{cx}", kit["roof_quad"], h, coll, loc=(x_pos, OCT_HALF, 0.0), rot_z=0.0)
    _link_component(f"{name}_scup", kit["gutter_scupper"], h, coll, loc=(0.0, 0.0, 0.0), rot_z=0.0)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Galvanized steel rooftop fall-arrest rail above coping (strictly X in [-1.20, +1.20])
    z_base = CK.COPING_TOP_Z
    for sx in (-1.15, 0.0, 1.15):
        CK.add_tube(p, (sx, T * 0.5, z_base), (sx, T * 0.5, z_base + 0.44), 0.018, M["galv_steel"], seg=8)
    CK.add_tube(p, (-1.15, T * 0.5, z_base + 0.44), (1.15, T * 0.5, z_base + 0.44), 0.020, M["galv_steel"], seg=8)
    CK.add_tube(p, (-1.15, T * 0.5, z_base + 0.22), (1.15, T * 0.5, z_base + 0.22), 0.016, M["galv_steel"], seg=8)
    _attach_part_child(f"{name}_rail", p, h, coll)
    return h


def _build_parapet_corbel_crown(M, kit, coll, name):
    """Main top-tier crown parapet edge `00000011` with sculpted classical modillion corbels under the cornice."""
    h = _make_holder(name, coll)
    for cx in (0, 1):
        x_pos = -OCT_HALF if cx == 0 else OCT_HALF
        _link_component(f"{name}_wb{cx}", kit["wall_half_bot"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_pr{cx}", kit["parapet_run"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_cb{cx}", kit["cornice_corbels"], h, coll, loc=(x_pos, 0.0, 0.0), rot_z=0.0)
        _link_component(f"{name}_rq{cx}", kit["roof_quad"], h, coll, loc=(x_pos, OCT_HALF, 0.0), rot_z=0.0)
    return h


def _build_parapet_corner_finial(M, kit, coll, name):
    """Crown parapet outer corner `00000001` with carved limestone corner pier, finial cap & crown corbels."""
    h = assemble_base_config(1, kit, coll, holder_name=name)
    # Matching crown corbels on both exposed corner half-runs
    _link_component(f"{name}_cb0", kit["cornice_corbels"], h, coll, loc=(-OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_cb1", kit["cornice_corbels"], h, coll, loc=(0.0, OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Raised corner pier block sitting strictly on the corner inside X in [-0.42, 0.06], Y in [-0.06, 0.42]
    p.box((-0.36, -0.02, CK.COPING_TOP_Z), (0.02, 0.36, CK.COPING_TOP_Z + 0.34), M["trim_stone"], bevel=True)
    p.box((-0.40, -0.06, CK.COPING_TOP_Z + 0.34), (0.06, 0.40, CK.COPING_TOP_Z + 0.44), M["trim_stone"], bevel=True)
    p.sphere((-0.17, 0.17, CK.COPING_TOP_Z + 0.54), 0.11, M["trim_stone"], sub=2)
    _attach_part_child(f"{name}_finial", p, h, coll)
    return h


def _build_parapet_corner_corbel(M, kit, coll, name):
    """Crown parapet outer corner `00000001` with matching sculpted corbels (clean roofline without finial)."""
    h = assemble_base_config(1, kit, coll, holder_name=name)
    _link_component(f"{name}_cb0", kit["cornice_corbels"], h, coll, loc=(-OCT_HALF, 0.0, 0.0), rot_z=0.0)
    _link_component(f"{name}_cb1", kit["cornice_corbels"], h, coll, loc=(0.0, OCT_HALF, 0.0), rot_z=math.pi * 0.5)
    return h


def _build_setback_ground_bulkhead(M, kit, coll, name):
    """Setback / ground step edge `00111111` with sidewalk cellar window well & cast-iron safety grate."""
    h = assemble_base_config(63, kit, coll, holder_name=name)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Sidewalk cellar grate & stone curbing sitting cleanly on the front terrace deck (Y in [-0.88, -0.10], Z = 1.60)
    z0 = HALF_H
    p.box((-0.82, -0.86, z0), (0.82, -0.08, z0 + 0.08), M["trim_stone"], bevel=True)
    p.box((-0.72, -0.78, z0 + 0.04), (0.72, -0.14, z0 + 0.085), M["int_dark"], bevel=False)
    for k in range(11):
        gx = -0.68 + 1.36 * k / 10.0
        p.box((gx - 0.012, -0.78, z0 + 0.075), (gx + 0.012, -0.14, z0 + 0.095), M["iron"], bevel=False)
    _attach_part_child(f"{name}_bulkhead", p, h, coll)
    return h


# ---- Multi-Blocks (4 hero architectural features spanning multiple spots, with volume patterns) --------------------

def build_multiblocks(M, coll):
    """Build the 4 multi-block Blender holder hierarchies and return metadata list for `configset.json`.

    Multi-block origins sit at the centre of their `(sx, sy, sz)` spot footprint in X/Z and `Z_b = 0`
    at the bottom corners (`x in [-sx*1.5, +sx*1.5]`, `y_b in [-sz*1.5, +sz*1.5]`, `z_b in [0, sy*3.2]`).
    """
    specs = []

    # 1. Grand Entrance Portico: size [2, 1, 2] spots (6.0 m wide x 3.2 m tall x 6.0 m deep)
    #    Spans 2 back wall spots (00110011) + 2 front air spots (00000000) for a projecting colonnade portico.
    #    Volume pattern dims (3, 2, 3) in glTF (x, y, z):
    #      z=0 (back): all full (1); z=1 (mid): all full (1)? Wait: for back spots (sz=0) to be 00110011,
    #      back corners z=0 must be 1, mid corners z=1 must be 0, front corners z=2 must be 0!
    #      Let's verify!
    #      - Spot (sx=0, sy=0, sz=0): corners z=0 are 1, corners z=1 are 0 -> byte = 00110011 (51)!
    #      - Spot (sx=1, sy=0, sz=0): corners z=0 are 1, corners z=1 are 0 -> byte = 00110011 (51)!
    #      - Spot (sx=0, sy=0, sz=1): corners z=1 are 0, corners z=2 are 0 -> byte = 00000000 (0)!
    #      - Spot (sx=1, sy=0, sz=1): corners z=1 are 0, corners z=2 are 0 -> byte = 00000000 (0)!
    #    Wall plane sits at z_g = -1.50 (which is y_b = +1.50 in the 2x1x2 multi-block centered at z_g=0)!
    name = "mb_grand_entrance"
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    wy = 1.50  # Back wall plane in Blender Y_b (middle of sz=0 spot!)
    # 6.0 m wide limestone wall shell (X in [-3.0, +3.0], Y_b in [wy, wy+T], Z in [0, 3.2]) with grand arched portal cutout
    # Left & right wall flanks + header
    p.box((-3.0, wy, 0.0), (-1.45, wy + T, CELL_H), M["limestone"], bevel=False)
    p.box((1.45, wy, 0.0), (3.0, wy + T, CELL_H), M["limestone"], bevel=False)
    p.box((-1.45, wy, 2.74), (1.45, wy + T, CELL_H), M["limestone"], bevel=False)
    # Canonical bottom stringcourse flanks matching adjacent wall spots at X = +-3.0!
    p.box((-3.0, wy - CK.STRING_PROJ, CK.STRING_Z0), (-1.80, wy + 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    p.box((1.80, wy - CK.STRING_PROJ, CK.STRING_Z0), (3.0, wy + 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    # Deep recessed bronze-and-glass vestibule + twin double bronze doors + sidelights
    y_gl = wy + 0.24
    p.box((-1.45, wy + 0.02, 2.28), (1.45, y_gl + 0.04, 2.38), M["bronze"], bevel=True)
    for mx in (-1.40, -0.78, 0.0, 0.78, 1.40):
        p.box((mx - 0.04, wy + 0.04, 0.24), (mx + 0.04, y_gl + 0.04, 2.74), M["bronze"], bevel=False)
    p.quad([(-1.40, y_gl, 0.26), (1.40, y_gl, 0.26), (1.40, y_gl, 2.72), (-1.40, y_gl, 2.72)], M["glass"])
    # Brass push bars on central twin doors
    for dx0, dx1 in ((-0.70, -0.08), (0.08, 0.70)):
        CK.add_tube(p, (dx0, y_gl - 0.05, 1.12), (dx1, y_gl - 0.05, 1.12), 0.016, M["gold"], seg=8)
    # Shaded marble lobby vestibule behind glass
    p.quad([(-1.42, wy + 1.15, 0.24), (1.42, wy + 1.15, 0.24), (1.42, wy + 1.15, 2.74), (-1.42, wy + 1.15, 2.74)], M["int_wall_warm"])
    p.quad([(-1.42, y_gl, 0.24), (1.42, y_gl, 0.24), (1.42, wy + 1.15, 0.24), (-1.42, wy + 1.15, 0.24)], M["int_floor_tile"])
    p.quad([(-1.42, y_gl, 2.74), (-1.42, wy + 1.15, 2.74), (1.42, wy + 1.15, 2.74), (1.42, y_gl, 2.74)], M["int_ceiling"])
    # Stepped granite grand portico plinth & 3 broad entrance stairs (extending to Y_b = -1.65)
    p.box((-2.50, -0.95, 0.02), (2.50, wy + 0.04, 0.28), M["trim_stone"], bevel=True)
    p.box((-2.25, -1.35, 0.02), (2.25, -0.95, 0.18), M["trim_stone"], bevel=True)
    p.box((-2.05, -1.72, 0.02), (2.05, -1.35, 0.09), M["trim_stone"], bevel=True)
    # Four fluted classical limestone portico columns supporting entablature canopy
    for col_x in (-2.05, -0.95, 0.95, 2.05):
        col_y = -0.58
        p.box((col_x - 0.24, col_y - 0.24, 0.28), (col_x + 0.24, col_y + 0.24, 0.44), M["trim_stone"], bevel=True)
        p.cyl((col_x, col_y, 0.44), 0.19, 2.18, M["limestone"], seg=16, r2=0.17)
        p.box((col_x - 0.24, col_y - 0.24, 2.62), (col_x + 0.24, col_y + 0.24, 2.74), M["trim_stone"], bevel=True)
    # Portico entablature frieze, bronze cornice & copper roof deck
    p.box((-2.48, -0.94, 2.74), (2.48, wy + 0.02, 3.04), M["trim_stone"], bevel=True)
    p.box((-2.60, -1.06, 3.04), (2.60, wy + 0.02, 3.16), M["trim_stone"], bevel=True)
    p.box((-2.42, -0.88, 3.14), (2.42, wy, 3.19), M["copper"], bevel=False)
    _attach_part_child(f"{name}_mesh", p, h, coll, half_x=3.0, half_y=3.0, z_min=0.0, z_max=CELL_H)

    # Volume pattern for [2, 1, 2] -> point dims [3, 2, 3] in (x + 3*(z + 3*y))
    ge_pts = []
    for y in range(2):
        for z in range(3):
            for x in range(3):
                ge_pts.append(1 if z == 0 else 0)
    specs.append({
        "id": name,
        "mesh": f"meshes/{name}.glb",
        "size": [2, 1, 2],
        "weight": 1.0,
        "minSpacing": 5,
        "tags": ["ground", "entrance", "civic"],
        "levels": {"min": 0, "max": 0},
        "rotations": [0, 1, 2, 3],
        "pattern": {"dims": [3, 2, 3], "points": ge_pts},
        "spotBytes": [51, 51, 0, 0],
    })

    # 2. Industrial Loading Dock: size [3, 1, 1] spots (9.0 m wide x 3.2 m tall x 3.0 m deep)
    #    Spans 3 consecutive ground wall spots (00110011 x 3).
    #    Uses matching ground-floor dressed limestone outer shell + granite plinth flanks so the
    #    X = +-4.5 border stitches seamlessly in BOTH material & geometry with adjacent ground tiles!
    name = "mb_loading_dock"
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # 9.0 m dressed limestone wall shell with 2 wide roll-up freight bay openings (X in [-3.4, -0.6] and [+0.6, +3.4], Z in [0.55, 2.68])
    for x0, x1 in ((-4.5, -3.4), (-0.6, 0.6), (3.4, 4.5)):
        p.box((x0, 0.0, 0.0), (x1, T, CELL_H), M["limestone"], bevel=False)
    p.box((-3.4, 0.0, 0.0), (-0.6, T, 0.55), M["limestone"], bevel=False)
    p.box((0.6, 0.0, 0.0), (3.4, T, 0.55), M["limestone"], bevel=False)
    p.box((-3.4, 0.0, 2.68), (-0.6, T, CELL_H), M["limestone"], bevel=False)
    p.box((0.6, 0.0, 2.68), (3.4, T, CELL_H), M["limestone"], bevel=False)
    # Canonical bottom stringcourse flanks matching adjacent wall spots at X = +-4.5!
    p.box((-4.5, -CK.STRING_PROJ, CK.STRING_Z0), (-3.75, 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    p.box((3.75, -CK.STRING_PROJ, CK.STRING_Z0), (4.5, 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    # Honed granite plinth flanks matching ground_3 / ground_0 (kept strictly inside +-4.36)
    p.box((-4.36, -0.045, CK.STRING_Z1), (-3.78, 0.01, 0.64), M["plinth_granite"], bevel=True)
    p.box((3.78, -0.045, CK.STRING_Z1), (4.36, 0.01, 0.64), M["plinth_granite"], bevel=True)
    # Concrete raised loading platform apron (X in [-3.75, +3.75], Y in [-1.18, 0.04], Z in [0.02, 0.55])
    p.box((-3.75, -1.18, 0.02), (3.75, 0.04, 0.55), M["soffit_concrete"], bevel=True)
    # Twin corrugated steel overhead roll-up doors (one closed, one partially raised showing dark bay!)
    for bi, (bx0, bx1, open_h) in enumerate(((-3.4, -0.6, 0.0), (0.6, 3.4, 1.35))):
        # Steel lintel I-beam & jambs
        p.box((bx0 - 0.08, -0.06, 2.66), (bx1 + 0.08, 0.24, 2.80), M["galv_dark"], bevel=False)
        p.box((bx0 - 0.06, -0.03, 0.55), (bx0 + 0.02, 0.22, 2.68), M["galv_dark"], bevel=False)
        p.box((bx1 - 0.02, -0.03, 0.55), (bx1 + 0.06, 0.22, 2.68), M["galv_dark"], bevel=False)
        # Corrugated steel shutter leaf
        p.box((bx0 + 0.02, 0.14, 0.55 + open_h), (bx1 - 0.02, 0.22, 2.66), M["corrugated"], bevel=False)
        # Dark interior loading bay behind open door
        if open_h > 0.1:
            p.box((bx0 + 0.02, 0.22, 0.55), (bx1 - 0.02, 0.92, 0.60), M["int_floor_tile"], bevel=False)
            p.quad([(bx0 + 0.02, 0.92, 0.55), (bx1 - 0.02, 0.92, 0.55),
                    (bx1 - 0.02, 0.92, 2.66), (bx0 + 0.02, 0.92, 2.66)], M["int_dark"])
            p.quad([(bx0 + 0.02, 0.22, 0.55), (bx0 + 0.02, 0.92, 0.55),
                    (bx0 + 0.02, 0.92, 2.66), (bx0 + 0.02, 0.22, 2.66)], M["int_wall_cool"])
            p.quad([(bx1 - 0.02, 0.92, 0.55), (bx1 - 0.02, 0.22, 0.55),
                    (bx1 - 0.02, 0.22, 2.66), (bx1 - 0.02, 0.92, 2.66)], M["int_wall_cool"])
        # Heavy rubber dock bumpers flanking each bay
        for rbx in (bx0 - 0.18, bx1 + 0.18):
            p.box((rbx - 0.10, -1.28, 0.18), (rbx + 0.10, -1.16, 0.54), M["rubber"], bevel=True)
    # Safety yellow steel guard bollards at dock corners
    for bol_x in (-3.68, 0.0, 3.68):
        p.cyl((bol_x, -1.26, 0.02), 0.075, 0.88, M["safety_yellow"], seg=12)
    # Cantilevered galvanized steel freight canopy + tension tie rods
    p.box((-3.95, -1.36, 2.86), (3.95, 0.02, 2.98), M["galv_dark"], bevel=True)
    for tx in (-3.45, -0.30, 0.30, 3.45):
        CK.add_tube(p, (tx, -1.22, 2.98), (tx, 0.0, 3.16), 0.020, M["iron"], seg=6)
    _attach_part_child(f"{name}_mesh", p, h, coll, half_x=4.5, half_y=1.5, z_min=0.0, z_max=CELL_H)

    ld_pts = []
    for y in range(2):
        for z in range(2):
            for x in range(4):
                ld_pts.append(1 if z == 0 else 0)
    specs.append({
        "id": name,
        "mesh": f"meshes/{name}.glb",
        "size": [3, 1, 1],
        "weight": 0.9,
        "minSpacing": 6,
        "tags": ["ground", "industrial", "loading"],
        "levels": {"min": 0, "max": 0},
        "rotations": [0, 1, 2, 3],
        "pattern": {"dims": [4, 2, 2], "points": ld_pts},
        "spotBytes": [51, 51, 51],
    })

    # 3. Rooftop Water Tower: size [1, 2, 1] spots (3.0 m x 6.4 m x 3.0 m)
    #    Bottom spot is roof deck `00001111` (15); top spot is air `00000000` (0).
    name = "mb_rooftop_water_tower"
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    _add_canonical_deck_slab(p, M, M["roof_membrane"])
    z0 = HALF_H
    # Concrete support piers + steel X-braced trestle frame (Z in [1.60, 3.50])
    leg_r = 0.86
    legs = [(-leg_r, -leg_r), (leg_r, -leg_r), (leg_r, leg_r), (-leg_r, leg_r)]
    for lx, ly in legs:
        p.box((lx - 0.16, ly - 0.16, z0), (lx + 0.16, ly + 0.16, z0 + 0.20), M["soffit_concrete"], bevel=True)
        CK.add_tube(p, (lx, ly, z0 + 0.20), (lx * 0.86, ly * 0.86, z0 + 1.95), 0.055, M["iron"], seg=8)
    # Horizontal steel ring beams & X-bracing struts
    for i in range(4):
        ax, ay = legs[i]
        bx, by = legs[(i + 1) % 4]
        CK.add_tube(p, (ax * 0.86, ay * 0.86, z0 + 1.95), (bx * 0.86, by * 0.86, z0 + 1.95), 0.048, M["iron"], seg=6)
        CK.add_tube(p, (ax * 0.93, ay * 0.93, z0 + 1.06), (bx * 0.93, by * 0.93, z0 + 1.06), 0.032, M["iron"], seg=6)
        CK.add_tube(p, (ax, ay, z0 + 0.24), (bx * 0.86, by * 0.86, z0 + 1.92), 0.022, M["iron"], seg=6)
        CK.add_tube(p, (bx, by, z0 + 0.24), (ax * 0.86, ay * 0.86, z0 + 1.92), 0.022, M["iron"], seg=6)
    # Central insulated riser pipe box
    p.cyl((0.0, 0.0, z0), 0.16, 2.02, M["galv_dark"], seg=12)
    # Timber-stave cylindrical tank (Z in [3.55, 5.45], radius 1.08 m)
    p.cyl((0.0, 0.0, z0 + 1.95), 1.14, 0.10, M["iron"], seg=20)
    p.cyl((0.0, 0.0, z0 + 2.05), 1.06, 1.88, M["cedar_wood"], seg=20)
    # Galvanized iron tension hoops around wooden barrel (tighter spacing near bottom)
    for hz in (2.18, 2.34, 2.54, 2.78, 3.06, 3.40, 3.74):
        p.cyl((0.0, 0.0, z0 + hz), 1.085, 0.032, M["galv_dark"], seg=20)
    # Conical slate roof & copper finial
    p.cyl((0.0, 0.0, z0 + 3.92), 1.22, 0.72, M["slate"], seg=20, r2=0.05)
    p.cyl((0.0, 0.0, z0 + 4.62), 0.04, 0.16, M["copper"], seg=10, r2=0.01)
    # Side steel access ladder running up trestle & tank
    for rx in (-0.18, 0.18):
        CK.add_tube(p, (rx, -1.16, z0 + 0.05), (rx, -1.16, z0 + 3.92), 0.016, M["iron"], seg=6)
    for k in range(12):
        rz = z0 + 0.24 + k * 0.31
        CK.add_tube(p, (-0.18, -1.16, rz), (0.18, -1.16, rz), 0.011, M["iron"], seg=6)
    _attach_part_child(f"{name}_mesh", p, h, coll, half_x=1.5, half_y=1.5, z_min=0.0, z_max=CELL_H * 2.0)

    wt_pts = []
    for y in range(3):
        for z in range(2):
            for x in range(2):
                wt_pts.append(1 if y == 0 else 0)
    specs.append({
        "id": name,
        "mesh": f"meshes/{name}.glb",
        "size": [1, 2, 1],
        "weight": 0.8,
        "minSpacing": 5,
        "tags": ["roof", "landmark", "water_tower"],
        "levels": {"min": 1},
        "rotations": [0, 1, 2, 3],
        "pattern": {"dims": [2, 3, 2], "points": wt_pts},
        "spotBytes": [15, 0],
    })

    # 4. Corner Tower Cap: size [2, 2, 1] spots (6.0 m wide x 6.4 m tall x 3.0 m deep)
    #    Bottom row sits over 2 roof-edge spots: (00000011 [3], 00000001 [1]) — parapet edge + parapet outer corner!
    #    Top row is air (00000000, 00000000). Adds a grand slate mansard pavilion roof, copper cresting,
    #    dormers & octagonal copper cupola clock lantern!
    name = "mb_corner_tower_cap"
    h = _make_holder(name, coll)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Preserve EXACT lower parapet-edge + parapet-corner base across X in [-3.0, +3.0], Y in [-1.5, +1.5], Z in [0, 1.6]
    # Left spot (X in [-3.0, 0.0]) is 00000011 (back Y in [0, +1.5] full, Z in [0, 1.6])
    # Right spot (X in [0.0, +3.0]) is 00000001 (back-left X in [0, +1.5], Y in [0, +1.5] full, Z in [0, 1.6])
    # Wait: in 00000001, ONLY b0=(0,0,0) -> X in [-1.5, 0] of right spot = global X in [0.0, +1.5], Y in [0.0, +1.5]!
    # So solid bottom roof slab spans X in [-3.0, +1.5], Y in [0.0, +1.5]!
    p.box((-3.0, 0.0, 0.0), (1.5, T, HALF_H), M["brick"], bevel=False)
    p.box((1.5 - T, 0.0, 0.0), (1.5, 1.5, HALF_H), M["brick"], bevel=False)
    p.box((-3.0, 0.0, HALF_H - T), (1.5, 1.5, HALF_H - 0.04), M["interior_core"], bevel=False)
    p.box((-3.0, 0.0, HALF_H - 0.04), (1.5, 1.5, HALF_H), M["roof_membrane"], bevel=False)
    # Canonical bottom stringcourse + cornice + parapet along front (Y=0) & east (X=+1.5)
    p.box((-3.0, -CK.STRING_PROJ, CK.STRING_Z0), (1.5 + CK.STRING_PROJ, 0.01, CK.STRING_Z1), M["trim_stone"], bevel=False)
    p.box((1.5 - 0.01, -CK.STRING_PROJ, CK.STRING_Z0), (1.5 + CK.STRING_PROJ, 1.5, CK.STRING_Z1), M["trim_stone"], bevel=False)
    # Cornice crown
    p.box((-3.0, -CK.CORNICE_PROJ, 1.47), (1.5 + CK.CORNICE_PROJ, 0.01, HALF_H), M["trim_stone"], bevel=False)
    p.box((1.5 - 0.01, -CK.CORNICE_PROJ, 1.47), (1.5 + CK.CORNICE_PROJ, 1.5, HALF_H), M["trim_stone"], bevel=False)
    p.box((-3.0, -0.075, CK.CORNICE_Z0), (1.5 + 0.075, 0.01, 1.47), M["trim_stone"], bevel=False)
    p.box((1.5 - 0.01, -0.075, CK.CORNICE_Z0), (1.5 + 0.075, 1.5, 1.47), M["trim_stone"], bevel=False)
    # Base parapet + coping matching X = -3.0 & Y = +1.5 borders!
    p.box((-3.0, 0.0, HALF_H), (1.5, T, CK.PARAPET_TOP_Z), M["brick"], bevel=False)
    p.box((1.5 - T, 0.0, HALF_H), (1.5, 1.5, CK.PARAPET_TOP_Z), M["brick"], bevel=False)
    p.box((-3.0, -CK.COPING_OUT, CK.PARAPET_TOP_Z), (1.5 + CK.COPING_OUT, T + CK.COPING_IN, CK.COPING_TOP_Z), M["trim_stone"], bevel=False)
    p.box((1.5 - T - CK.COPING_IN, -CK.COPING_OUT, CK.PARAPET_TOP_Z), (1.5 + CK.COPING_OUT, 1.5, CK.COPING_TOP_Z), M["trim_stone"], bevel=False)

    # Grand French Mansard Pavilion Crown rising strictly inside X in [-2.65, +1.42], Y in [0.06, 1.42], Z in [1.60, 5.85]!
    # Sloped slate mansard pyramid frustum
    import bmesh
    m_bot = [(-2.60, 0.08), (1.40, 0.08), (1.40, 1.40), (-2.60, 1.40)]
    m_top = [(-2.05, 0.34), (0.88, 0.34), (0.88, 1.18), (-2.05, 1.18)]
    z_mb, z_mt = CK.COPING_TOP_Z - 0.04, 4.15
    vb = [p.bm.verts.new((x, y, z_mb)) for x, y in m_bot]
    vt = [p.bm.verts.new((x, y, z_mt)) for x, y in m_top]
    mfaces = [p.bm.faces.new(vt)]
    for i in range(4):
        j = (i + 1) % 4
        mfaces.append(p.bm.faces.new((vb[i], vb[j], vt[j], vt[i])))
    bmesh.ops.recalc_face_normals(p.bm, faces=mfaces)
    p._finish(vb + vt, M["slate"], False)
    # Mansard top copper cornice cresting
    p.box((-2.12, 0.28, z_mt), (0.94, 1.24, z_mt + 0.14), M["copper"], bevel=True)
    # Two front limestone dormer windows projecting from mansard slope
    for dx in (-1.52, -0.08):
        p.box((dx - 0.36, -0.02, 2.48), (dx + 0.36, 0.56, 3.68), M["limestone"], bevel=True)
        p.prism([(dx - 0.44, 3.68), (dx + 0.44, 3.68), (dx, 4.08)], -0.08, 0.62, M["trim_stone"], bevel=True, plane="XZ")
        p.box((dx - 0.24, -0.04, 2.62), (dx + 0.24, 0.04, 3.52), M["int_dark"], bevel=False)
        p.quad([(dx - 0.24, -0.045, 2.62), (dx + 0.24, -0.045, 2.62),
                (dx + 0.24, -0.045, 3.52), (dx - 0.24, -0.045, 3.52)], M["glass"])
        p.box((dx - 0.018, -0.055, 2.62), (dx + 0.018, -0.03, 3.52), M["trim_white"], bevel=False)
        p.box((dx - 0.24, -0.055, 3.04), (dx + 0.24, -0.03, 3.08), M["trim_white"], bevel=False)
    # Octagonal limestone & copper cupola lantern rising to Z = 5.95 m!
    cx_cup, cy_cup = -0.58, 0.76
    p.cyl((cx_cup, cy_cup, z_mt + 0.14), 0.58, 0.18, M["trim_stone"], seg=8)
    p.cyl((cx_cup, cy_cup, z_mt + 0.32), 0.44, 0.74, M["int_dark"], seg=8)
    for k in range(8):
        ang = k * math.pi * 0.25
        px = cx_cup + 0.46 * math.cos(ang)
        py = cy_cup + 0.46 * math.sin(ang)
        p.cyl((px, py, z_mt + 0.32), 0.055, 0.74, M["trim_stone"], seg=8)
    p.cyl((cx_cup, cy_cup, z_mt + 1.06), 0.56, 0.12, M["trim_stone"], seg=8)
    # Copper ogee dome & spire finial
    p.cyl((cx_cup, cy_cup, z_mt + 1.18), 0.52, 0.42, M["copper"], seg=12, r2=0.22)
    p.cyl((cx_cup, cy_cup, z_mt + 1.60), 0.22, 0.32, M["copper"], seg=12, r2=0.03)
    p.cyl((cx_cup, cy_cup, z_mt + 1.92), 0.025, 0.28, M["gold"], seg=8, r2=0.006)
    _attach_part_child(f"{name}_mesh", p, h, coll, half_x=3.0, half_y=1.5, z_min=0.0, z_max=CELL_H * 2.0)

    # Volume pattern for [2, 2, 1] -> dims [3, 3, 2]:
    # y=0, z=0: x=0,1 full (1), x=2 empty (0); all other points empty (0)!
    # Spot (0,0,0): bottom z=0 has x=0,1 full -> byte 00000011 (3)
    # Spot (1,0,0): bottom z=0 has x=0 full (point x=1), x=1 empty (point x=2) -> byte 00000001 (1)
    # Spots (0,1,0), (1,1,0): byte 00000000 (0)
    ct_pts = []
    for y in range(3):
        for z in range(2):
            for x in range(3):
                ct_pts.append(1 if (y == 0 and z == 0 and x in (0, 1)) else 0)
    specs.append({
        "id": name,
        "mesh": f"meshes/{name}.glb",
        "size": [2, 2, 1],
        "weight": 0.7,
        "minSpacing": 6,
        "tags": ["roof", "landmark", "tower_cap"],
        "levels": {"min": 1},
        "rotations": [0, 1, 2, 3],
        "pattern": {"dims": [3, 3, 2], "points": ct_pts},
        "spotBytes": [3, 1, 0, 0],
    })

    return specs


# ---- Master builder for the full source scene (55 base configs + all subtypes + 4 multi-blocks) --------------------

def build_all_holders(M, kit, parent_coll):
    """Build all 55 canonical base configs, all subtypes, and all 4 multi-blocks as holder Empties.

    Returns `(subtype_meta_by_name, multiblock_specs)` where `subtype_meta_by_name` stores weights,
    tags, optional sockets, and optional level restrictions for every `cfg_<bits8>__<cat>_<idx>`.
    """
    meta = {}

    # 1. All 55 canonical base configurations built strictly by linked-component rule table
    for byte in CM.CANONICAL_BYTES:
        bstr = CM.bits8(byte)
        name = f"cfg_{bstr}__base_0"
        assemble_base_config(byte, kit, parent_coll, holder_name=name)
        tags = []
        if byte == 0:
            tags = ["air"]
        elif byte == 255:
            tags = ["interior"]
        elif byte == 15:
            tags = ["roof"]
        elif byte in (1, 3, 7):
            tags = ["roof", "parapet"]
        elif byte == 51:
            tags = ["wall"]
        meta[name] = {
            "weight": 1.0 if byte == 51 else 2.0,
            "tags": tags,
        }

    # 2. Wall `00110011` subtypes (16 extra + base = 17 total; >= 8 required)
    wall_subtypes = [
        ("cfg_00110011__wall_0", _build_wall_single_window, 2.4, ["wall", "window"], None, None),
        ("cfg_00110011__wall_1", _build_wall_paired_windows, 2.0, ["wall", "window"], None, None),
        ("cfg_00110011__wall_2", _build_wall_arched_window, 1.6, ["wall", "window"], None, None),
        ("cfg_00110011__wall_3", _build_wall_balcony, 1.2, ["wall", "balcony"], None, None),
        ("cfg_00110011__wall_4", _build_wall_bay_window, 1.1, ["wall", "bay"], None, None),
        (
            "cfg_00110011__wall_5", _build_wall_fire_escape, 0.9, ["wall", "fire_escape"],
            {"py": "vfire_escape_0", "ny": "vfire_escape_0"}, None,
        ),
        (
            "cfg_00110011__wall_6", _build_wall_ladder, 0.7, ["wall", "ladder"],
            {"py": "vladder_0", "ny": "vladder_0"}, None,
        ),
        ("cfg_00110011__wall_7", _build_wall_vent_grille, 0.8, ["wall", "mechanical"], None, None),
        ("cfg_00110011__wall_8", _build_wall_chicago_window, 1.5, ["wall", "window"], None, None),
        ("cfg_00110011__wall_9", _build_wall_flowerbox_window, 1.3, ["wall", "window"], None, None),
        ("cfg_00110011__wall_10", _build_wall_blind_arch, 0.9, ["wall", "plain"], None, None),
        ("cfg_00110011__ground_0", _build_wall_ground_door, 1.4, ["wall", "ground", "entrance"], None, {"max": 0}),
        (
            "cfg_00110011__ground_1",
            lambda M_, c_, n_: _build_wall_ground_storefront(M_, c_, n_, style="shop"),
            1.7, ["wall", "ground", "storefront"],
            {"px": "storefront_s", "nx": "storefront_s"}, {"max": 0},
        ),
        (
            "cfg_00110011__ground_2",
            lambda M_, c_, n_: _build_wall_ground_storefront(M_, c_, n_, style="cafe"),
            1.5, ["wall", "ground", "storefront"],
            {"px": "storefront_s", "nx": "storefront_s"}, {"max": 0},
        ),
        ("cfg_00110011__ground_3", _build_wall_ground_plinth_window, 1.2, ["wall", "ground"], None, {"max": 0}),
        (
            "cfg_00110011__ground_4",
            lambda M_, c_, n_: _build_wall_ground_storefront(M_, c_, n_, style="boutique"),
            1.4, ["wall", "ground", "storefront"],
            {"px": "storefront_s", "nx": "storefront_s"}, {"max": 0},
        ),
    ]
    for sname, fn, wt, tags, socks, lvls in wall_subtypes:
        fn(M, parent_coll, sname)
        entry = {"weight": wt, "tags": tags}
        if socks:
            entry["sockets"] = socks
        if lvls:
            entry["levels"] = lvls
        meta[sname] = entry

    # 3. Roof & Ground-deck `00001111` subtypes (7 roof + 4 ground-deck + base = 12 total)
    roof_deck_subtypes = [
        ("cfg_00001111__roof_0", _build_roof_hatch, 0.7, ["roof", "hatch"], None),
        ("cfg_00001111__roof_1", _build_roof_hvac, 1.1, ["roof", "hvac"], None),
        ("cfg_00001111__roof_2", _build_roof_skylight, 0.9, ["roof", "skylight"], None),
        ("cfg_00001111__roof_3", _build_roof_solar, 0.9, ["roof", "solar"], None),
        ("cfg_00001111__roof_4", _build_roof_green, 0.8, ["roof", "green_roof"], None),
        ("cfg_00001111__roof_5", _build_roof_vents, 0.7, ["roof", "mechanical"], None),
        ("cfg_00001111__roof_6", _build_roof_bulkhead, 0.6, ["roof", "mechanical"], None),
        ("cfg_00001111__deck_0", _build_deck_pavers, 1.6, ["ground", "ground_deck", "pavers"], {"max": 0}),
        ("cfg_00001111__deck_1", _build_deck_asphalt, 1.5, ["ground", "ground_deck", "asphalt"], {"max": 0}),
        ("cfg_00001111__deck_2", _build_deck_grass, 1.2, ["ground", "ground_deck", "grass"], {"max": 0}),
        ("cfg_00001111__deck_3", _build_deck_planter, 0.9, ["ground", "ground_deck", "planter"], {"max": 0}),
    ]
    for sname, fn, wt, tags, lvls in roof_deck_subtypes:
        fn(M, parent_coll, sname)
        entry = {"weight": wt, "tags": tags}
        if lvls:
            entry["levels"] = lvls
        meta[sname] = entry

    # 4. Outer corner `00010001` (3 extra + base = 4), Inner corner `01110111` (2 extra + base = 3),
    #    Parapet edge `00000011` (3 extra + base = 4), Parapet corner `00000001` (2 extra + base = 3),
    #    Setback step `00111111` (1 extra + base = 2)
    _build_outer_corner_pilaster(M, kit, parent_coll, "cfg_00010001__corner_0")
    meta["cfg_00010001__corner_0"] = {"weight": 1.2, "tags": ["outer_corner"]}

    _build_outer_corner_plain(M, kit, parent_coll, "cfg_00010001__corner_1")
    meta["cfg_00010001__corner_1"] = {"weight": 1.1, "tags": ["outer_corner"]}

    _build_outer_corner_ground(M, parent_coll, "cfg_00010001__ground_0")
    meta["cfg_00010001__ground_0"] = {"weight": 1.6, "tags": ["outer_corner", "ground"], "levels": {"max": 0}}

    _build_inner_corner_chamfer(M, kit, parent_coll, "cfg_01110111__icorner_0")
    meta["cfg_01110111__icorner_0"] = {"weight": 1.0, "tags": ["inner_corner"]}

    _build_inner_corner_ground(M, parent_coll, "cfg_01110111__ground_0")
    meta["cfg_01110111__ground_0"] = {"weight": 1.4, "tags": ["inner_corner", "ground"], "levels": {"max": 0}}

    _build_parapet_pediment(M, kit, parent_coll, "cfg_00000011__parapet_0")
    meta["cfg_00000011__parapet_0"] = {"weight": 0.9, "tags": ["roof", "parapet", "crown"]}

    _build_parapet_scupper_rail(M, kit, parent_coll, "cfg_00000011__parapet_1")
    meta["cfg_00000011__parapet_1"] = {"weight": 1.0, "tags": ["roof", "parapet", "crown"]}

    _build_parapet_corbel_crown(M, kit, parent_coll, "cfg_00000011__parapet_2")
    meta["cfg_00000011__parapet_2"] = {"weight": 1.6, "tags": ["roof", "parapet", "crown"]}

    _build_parapet_corner_finial(M, kit, parent_coll, "cfg_00000001__parapet_0")
    meta["cfg_00000001__parapet_0"] = {"weight": 0.9, "tags": ["roof", "parapet", "crown"]}

    _build_parapet_corner_corbel(M, kit, parent_coll, "cfg_00000001__parapet_1")
    meta["cfg_00000001__parapet_1"] = {"weight": 1.3, "tags": ["roof", "parapet", "crown"]}

    _build_setback_ground_bulkhead(M, kit, parent_coll, "cfg_00111111__ground_0")
    meta["cfg_00111111__ground_0"] = {"weight": 1.1, "tags": ["ground", "setback"], "levels": {"max": 0}}

    # 5. Multi-blocks (4 hero multi-blocks)
    multiblock_specs = build_multiblocks(M, parent_coll)

    return meta, multiblock_specs
