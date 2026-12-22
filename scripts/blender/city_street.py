"""Toy-town city street: ten gradient-descent building types along a main street with two cross streets.

    Street Geometry Nodes   road, raised sidewalks with curbs (mesh boolean), centre and lane dashes, zebra crosswalks,
                            trees, lamps, hydrants, parked cars, traffic lights at one crossing, stop signs at the other
    Building Geometry Nodes gd_building.py, one object per lot, modules from building_types.py
    Lot packing (Python)    seeded; every type appears at least once, then weighted picks fill the blocks

    blender -b --python scripts/blender/city_street.py -- --seed 3 --check --render /tmp/street --save /tmp/street.blend
"""

import argparse
import math
import os
import random
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import building_types as B  # noqa: E402
import gd_building as G  # noqa: E402
import roads as R  # noqa: E402
import ts_assets as TS  # noqa: E402
import toon_kit as K  # noqa: E402
from toon_kit import Part, mat  # noqa: E402

STREET = dict(length=170.0, road=11.0, sidewalk=4.5, curb=0.18, cross=(-42.0, 42.0), cross_width=10.0, depth=30.0,
              crosswalk=3.2)


# ---- props (metres; cars face +X, signs and signals face -Y, lamp arms reach toward -Y) --------------------------------

def collection(name, parent=None, hidden=True):
    c = bpy.data.collections.new(name)
    (parent or bpy.context.scene.collection).children.link(c)
    c.hide_render = c.hide_viewport = hidden
    return c


def build_clutter(P, coll):
    import bmesh
    from mathutils import Matrix

    galv = mat("AC Grey", (0.58, 0.60, 0.62), rough=0.40, metal=0.82, archetype="painted_metal", weathering=0.42)
    galv_dark = mat("Clutter Steel Dark", (0.28, 0.30, 0.33), rough=0.48, metal=0.78, archetype="painted_metal", weathering=0.45)
    dark = P["charcoal"]
    rubber = P["rubber"]
    copper = mat("Clutter Copper Pipe", (0.56, 0.31, 0.19), rough=0.36, metal=0.90, archetype="brushed_metal", weathering=0.30)
    concrete = mat("Clutter Ballast Concrete", (0.46, 0.45, 0.42), rough=0.88, archetype="concrete", weathering=0.40)
    dish_white = mat("Dish Reflector", (0.64, 0.65, 0.66), rough=0.42, metal=0.22, archetype="painted_metal", weathering=0.28)
    sky_frame = mat("Skylight Frame", (0.12, 0.13, 0.14), rough=0.40, metal=0.75, archetype="painted_metal", weathering=0.25)
    sky_glass = mat("Skylight Glass", (0.045, 0.068, 0.088), rough=0.04, coat=0.75, archetype="glass", transmission=0.62, ior=1.52)
    well_dark = mat("Skylight Well Dark", (0.032, 0.034, 0.038), rough=0.92, archetype="stucco", weathering=0.10)

    def _tube(p, a, b, r, m, seg=10, r2=None, bevel=False):
        va, vb = Vector(a), Vector(b)
        d = vb - va
        h = d.length
        if h < 1e-5:
            return
        verts = bmesh.ops.create_cone(
            p.bm, cap_ends=True, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=h
        )["verts"]
        quat = Vector((0.0, 0.0, 1.0)).rotation_difference(d.normalized())
        mtx = Matrix.Translation((va + vb) * 0.5) @ quat.to_matrix().to_4x4()
        bmesh.ops.transform(p.bm, matrix=mtx, verts=verts)
        p._finish(verts, m, bevel)

    def _angled_box(p, center, size, euler, m, bevel=False):
        verts = bmesh.ops.create_cube(p.bm, size=1.0)["verts"]
        bmesh.ops.scale(p.bm, vec=size, verts=verts)
        mtx = (
            Matrix.Translation(center)
            @ Matrix.Rotation(euler[2], 4, "Z")
            @ Matrix.Rotation(euler[1], 4, "Y")
            @ Matrix.Rotation(euler[0], 4, "X")
        )
        bmesh.ops.transform(p.bm, matrix=mtx, verts=verts)
        p._finish(verts, m, bevel)

    def _loft(p, rings, m, cap_start=True, cap_end=True, bevel=False):
        vrings = [[p.bm.verts.new(pt) for pt in ring] for ring in rings]
        faces = []
        n = len(vrings[0])
        for k in range(len(vrings) - 1):
            r0, r1 = vrings[k], vrings[k + 1]
            for i in range(n):
                j = (i + 1) % n
                faces.append(p.bm.faces.new((r0[i], r0[j], r1[j], r1[i])))
        if cap_start and n >= 3:
            faces.append(p.bm.faces.new(vrings[0][::-1]))
        if cap_end and n >= 3:
            faces.append(p.bm.faces.new(vrings[-1]))
        bmesh.ops.recalc_face_normals(p.bm, faces=faces)
        p._finish([v for r in vrings for v in r], m, bevel)

    # 1. Clutter AC: galvanized commercial condensing unit on roof curb with recessed fan well, blades, grille, louvers & lines
    p = Part()
    # Roof curb & rubber isolation rails resting on z = 0
    for y in (-0.37, 0.37):
        p.box((-0.55, y - 0.045, 0.0), (0.55, y + 0.045, 0.05), rubber, bevel=False)
    p.box((-0.52, -0.40, 0.05), (0.52, 0.40, 0.11), galv_dark, bevel=False)
    # Main cabinet shell around recessed top fan well (z = 0.11..0.72)
    # Recessed dark condenser interior core + fan well bottom
    p.box((-0.47, -0.35, 0.12), (0.47, 0.35, 0.56), well_dark, bevel=False)
    # Corner structural posts
    for sx in (-1, 1):
        for sy in (-1, 1):
            p.box((sx * 0.46 - 0.04, sy * 0.34 - 0.04, 0.11), (sx * 0.46 + 0.04, sy * 0.34 + 0.04, 0.72), galv, bevel=True)
    # Solid lower & upper side skirts framing louver openings on front/back (-Y/+Y) and left/right (-X/+X)
    for sy in (-1, 1):
        y0, y1 = (0.35, 0.39) if sy > 0 else (-0.39, -0.35)
        p.box((-0.48, y0, 0.11), (0.48, y1, 0.18), galv, bevel=False)
        p.box((-0.48, y0, 0.65), (0.48, y1, 0.72), galv, bevel=False)
        # Angled louvered intake slats
        for i in range(5):
            lz = 0.22 + i * 0.095
            _angled_box(p, (0.0, sy * 0.378, lz), (0.82, 0.040, 0.014), (sy * math.radians(32), 0.0, 0.0), galv_dark)
    # Left (-X) louvered panel + right (+X) solid service access door with disconnect box & refrigerant lines
    p.box((-0.50, -0.36, 0.11), (-0.46, 0.36, 0.18), galv, bevel=False)
    p.box((-0.50, -0.36, 0.65), (-0.46, 0.36, 0.72), galv, bevel=False)
    for i in range(5):
        lz = 0.22 + i * 0.095
        _angled_box(p, (-0.488, 0.0, lz), (0.040, 0.60, 0.014), (0.0, math.radians(-32), 0.0), galv_dark)
    # Service panel side (+X)
    p.box((0.46, -0.36, 0.11), (0.50, 0.36, 0.72), galv, bevel=False)
    p.box((0.495, -0.26, 0.17), (0.512, 0.16, 0.64), galv_dark, bevel=False)  # access hatch
    p.box((0.50, 0.20, 0.38), (0.57, 0.33, 0.58), galv_dark, bevel=True)  # electrical disconnect box
    # Insulated suction line + copper liquid line sweeping down to roof pitch pocket
    p.cyl((0.64, -0.05, 0.0), 0.075, 0.06, galv_dark, seg=8, bevel=False)  # roof penetration boot
    for ly, rad, lm in ((-0.10, 0.022, rubber), (-0.01, 0.012, copper)):
        _tube(p, (0.50, ly, 0.26), (0.64, ly, 0.24), rad, lm, seg=5)
        _tube(p, (0.64, ly, 0.24), (0.64, ly, 0.02), rad, lm, seg=5)
    # Top deck surrounding the recessed circular fan shroud (z = 0.56..0.72)
    r_well = 0.31
    ring_seg = 14
    # Build top deck as 4 perimeter slabs + circular shroud collar so the fan well is genuinely hollow
    p.box((-0.51, -0.40, 0.68), (-0.31, 0.40, 0.73), galv, bevel=False)
    p.box((0.31, -0.40, 0.68), (0.51, 0.40, 0.73), galv, bevel=False)
    p.box((-0.32, -0.40, 0.68), (0.32, -0.31, 0.73), galv, bevel=False)
    p.box((-0.32, 0.31, 0.68), (0.32, 0.40, 0.73), galv, bevel=False)
    # Circular recessed fan shroud cylinder ring (outer r=0.34, inner r=0.305)
    shroud_rings = []
    for rad, zz in ((0.305, 0.56), (0.305, 0.735), (0.345, 0.735), (0.345, 0.68)):
        shroud_rings.append([(rad * math.cos(2 * math.pi * i / ring_seg), rad * math.sin(2 * math.pi * i / ring_seg), zz)
                             for i in range(ring_seg)])
    shroud_rings.append(shroud_rings[0])
    _loft(p, shroud_rings, galv_dark, cap_start=False, cap_end=False)
    # Central fan motor + 4 angled metal fan blades inside the well
    p.cyl((0.0, 0.0, 0.56), 0.075, 0.11, dark, seg=8, bevel=False)
    for k in range(4):
        ang = k * math.pi * 0.5 + 0.35
        cx, cy = 0.175 * math.cos(ang), 0.175 * math.sin(ang)
        _angled_box(p, (cx, cy, 0.64), (0.21, 0.095, 0.008), (math.radians(24), 0.0, ang), galv_dark)
    # Concentric wire fan safety grille cage above well (z = 0.745): continuous 3-sided rings for low poly count
    wire_r = 0.006
    for rad in (0.11, 0.21, 0.30):
        n_g = 10
        w_rings = []
        for dr, dz in ((wire_r, 0.0), (-wire_r * 0.5, wire_r * 0.866), (-wire_r * 0.5, -wire_r * 0.866)):
            rr = rad + dr
            w_rings.append([(rr * math.cos(2 * math.pi * i / n_g), rr * math.sin(2 * math.pi * i / n_g), 0.748 + dz)
                            for i in range(n_g)])
        w_rings.append(w_rings[0])
        _loft(p, w_rings, dark, cap_start=False, cap_end=False)
    for k in range(4):
        ang = k * math.pi * 0.5
        _tube(p, (0.0, 0.0, 0.752), (0.34 * math.cos(ang), 0.34 * math.sin(ang), 0.740), 0.007, dark, seg=4)
    p.obj("Clutter AC", coll, bevel=0.008, segments=1)

    # 2. Clutter Vent: galvanized sheet-metal stack with flashing cone, crimped seam bands & 3 standoff struts to rain cap
    p = Part()
    # Base flashing apron plate + tapered rubber/lead storm boot
    p.box((-0.26, -0.26, 0.0), (0.26, 0.26, 0.016), galv_dark, bevel=False)
    p.cyl((0.0, 0.0, 0.014), 0.22, 0.16, rubber, seg=20, r2=0.148, bevel=False)
    p.cyl((0.0, 0.0, 0.155), 0.154, 0.024, P["chrome"], seg=20, bevel=False)  # stainless storm collar clamp
    # Hollow-look galvanized duct stack (outer wall + dark inner bore mouth at top)
    p.cyl((0.0, 0.0, 0.16), 0.14, 0.66, galv, seg=20, bevel=False)
    p.cyl((0.0, 0.0, 0.78), 0.126, 0.044, well_dark, seg=18, bevel=False)  # dark open exhaust throat
    # Crimped reinforcing seam beads + rolled upper lip
    for bz in (0.36, 0.58, 0.805):
        p.cyl((0.0, 0.0, bz), 0.148, 0.018, galv_dark, seg=20, bevel=False)
    # 3 standoff struts supporting the conical rain cap with visible open air gap
    for k in range(3):
        ang = k * 2.0 * math.pi / 3.0 + math.pi / 6.0
        _tube(p, (0.132 * math.cos(ang), 0.132 * math.sin(ang), 0.77),
              (0.185 * math.cos(ang), 0.185 * math.sin(ang), 0.935), 0.009, galv_dark, seg=6)
    # Conical rain cap with underside thickness and outer skirt lip
    cap_seg = 20
    cap_rings = []
    for rad, zz in ((0.012, 1.045), (0.255, 0.935), (0.255, 0.915), (0.242, 0.915), (0.242, 0.928), (0.012, 1.032)):
        cap_rings.append([(rad * math.cos(2 * math.pi * i / cap_seg), rad * math.sin(2 * math.pi * i / cap_seg), zz)
                          for i in range(cap_seg)])
    _loft(p, cap_rings, galv, cap_start=True, cap_end=True)
    p.obj("Clutter Vent", coll, bevel=0.006, segments=2)

    # 3. Clutter Skylight: flashed curb, recessed dark light-well interior, slim aluminum mullions & transparent Fresnel glass
    p = Part()
    # Base roof flashing flange & insulated curb walls framing a hollow dark interior light-well
    p.box((-0.68, -0.68, 0.0), (0.68, 0.68, 0.025), galv_dark, bevel=False)
    # Dark interior well bottom & recessed walls (visible through clear pyramid glass)
    p.box((-0.52, -0.52, 0.025), (0.52, 0.52, 0.045), well_dark, bevel=False)
    # 4 perimeter insulated curb walls (leaving interior hollow)
    p.box((-0.62, -0.62, 0.025), (0.62, -0.52, 0.18), sky_frame, bevel=True)
    p.box((-0.62, 0.52, 0.025), (0.62, 0.62, 0.18), sky_frame, bevel=True)
    p.box((-0.62, -0.52, 0.025), (-0.52, 0.52, 0.18), sky_frame, bevel=True)
    p.box((0.52, -0.52, 0.025), (0.62, 0.52, 0.18), sky_frame, bevel=True)
    # Upper glazing sill retainer cap
    for a, b in (((-0.635, -0.635, 0.175), (0.635, -0.53, 0.21)),
                 ((-0.635, 0.53, 0.175), (0.635, 0.635, 0.21)),
                 ((-0.635, -0.53, 0.175), (-0.53, 0.53, 0.21)),
                 ((0.53, -0.53, 0.175), (0.635, 0.53, 0.21))):
        p.box(a, b, sky_frame, bevel=False)
    # Transparent hip-pyramid glass shell (real double-sided thin thickness 12 mm so it refracts cleanly over dark well)
    z_base, z_apex = 0.20, 0.58
    r_out, r_in = 0.575, 0.555
    glass_rings = [
        [(-r_out, -r_out, z_base), (r_out, -r_out, z_base), (r_out, r_out, z_base), (-r_out, r_out, z_base)],
        [(-0.02, -0.02, z_apex), (0.02, -0.02, z_apex), (0.02, 0.02, z_apex), (-0.02, 0.02, z_apex)],
        [(-0.02, -0.02, z_apex - 0.018), (0.02, -0.02, z_apex - 0.018), (0.02, 0.02, z_apex - 0.018), (-0.02, 0.02, z_apex - 0.018)],
        [(-r_in, -r_in, z_base), (r_in, -r_in, z_base), (r_in, r_in, z_base), (-r_in, r_in, z_base)],
    ]
    _loft(p, glass_rings, sky_glass, cap_start=False, cap_end=False)
    # 4 corner hip glazing rafters + 4 mid-side intermediate mullions + apex finial cap
    for sx in (-1, 1):
        for sy in (-1, 1):
            _tube(p, (sx * 0.585, sy * 0.585, z_base), (sx * 0.02, sy * 0.02, z_apex + 0.005), 0.018, sky_frame, seg=6)
    for mx, my in ((0.0, -0.585), (0.0, 0.585), (-0.585, 0.0), (0.585, 0.0)):
        _tube(p, (mx, my, z_base), (mx * 0.05, my * 0.05, z_apex + 0.004), 0.012, sky_frame, seg=6)
    p.box((-0.055, -0.055, z_apex - 0.005), (0.055, 0.055, z_apex + 0.03), sky_frame, bevel=True)
    p.obj("Clutter Skylight", coll, bevel=0.006, segments=2)

    # 4. Clutter Dish: weighted ballast sled + tripod, 38-deg tilted concave parabolic reflector, offset LNB feed horn on boom
    p = Part()
    # Non-penetrating galvanized roof ballast sled frame + 2 concrete ballast blocks
    for y in (-0.34, 0.34):
        p.box((-0.36, y - 0.022, 0.0), (0.36, y + 0.022, 0.035), galv_dark, bevel=False)
    for x in (-0.34, 0.0, 0.34):
        p.box((x - 0.022, -0.36, 0.0), (x + 0.022, 0.36, 0.035), galv_dark, bevel=False)
    for sx in (-1, 1):
        p.box((sx * 0.17 - 0.12, -0.30, 0.035), (sx * 0.17 + 0.12, 0.30, 0.125), concrete, bevel=True)
    # Central galvanized mast & 3 tripod stabilizer struts
    p.cyl((0.0, 0.0, 0.03), 0.032, 0.52, galv, seg=14, bevel=False)
    for sx, sy in ((-0.32, 0.30), (0.32, 0.30), (0.0, -0.32)):
        _tube(p, (sx, sy, 0.03), (0.0, 0.0, 0.44), 0.014, galv_dark, seg=8)
    # Elevation/azimuth yoke mount cleanly behind dish (never poking through concave front face)
    dish_pivot = Vector((0.0, -0.06, 0.68))
    p.box((-0.055, 0.02, 0.50), (0.055, 0.11, 0.62), dark, bevel=False)
    # Build true concave parabolic dish (0.84 m dia, depth 0.10 m, 10 mm thick closed shell) facing -Y and tilted up 38 deg
    # Local dish coords: +Z is boresight (open concave side), radius r in [0, R_dish], z_local = (r/R)^2 * depth
    R_dish = 0.42
    depth = 0.095
    thick = 0.012
    n_az = 24
    r_steps = (0.025, 0.12, 0.24, 0.35, R_dish)
    # Tilt matrix: local +Z -> rotated around X by +(90 - 38) = +52 deg so boresight points toward -Y and +Z (38 deg elevation)
    tilt_mtx = Matrix.Translation(dish_pivot) @ Matrix.Rotation(math.radians(52.0), 4, "X")

    def _dish_ring(rad, z_off):
        pts = []
        for i in range(n_az):
            a = 2.0 * math.pi * i / n_az
            pt = tilt_mtx @ Vector((rad * math.cos(a), rad * math.sin(a), z_off))
            pts.append((pt.x, pt.y, pt.z))
        return pts

    dish_rings = []
    # Front concave surface (center -> rim)
    for rad in r_steps:
        dish_rings.append(_dish_ring(rad, depth * (rad / R_dish) ** 2))
    # Rolled outer lip
    dish_rings.append(_dish_ring(R_dish + 0.008, depth - 0.004))
    # Back convex surface (rim -> center)
    for rad in reversed(r_steps):
        dish_rings.append(_dish_ring(rad, depth * (rad / R_dish) ** 2 - thick))
    _loft(p, dish_rings, dish_white, cap_start=True, cap_end=True)

    # Rear structural mounting collar & yoke strut on dish back (strictly at negative local Z behind back face)
    back_c = tilt_mtx @ Vector((0.0, 0.0, -0.016))
    back_b = tilt_mtx @ Vector((0.0, 0.0, -0.10))
    _tube(p, back_b, back_c, 0.085, dark, seg=14)
    _tube(p, (0.0, 0.04, 0.56), back_b, 0.028, dark, seg=10)
    # Offset LNB feed boom arm extending from lower dish bracket forward to focal point
    p_arm0 = tilt_mtx @ Vector((0.0, -0.18, -0.04))
    p_arm1 = tilt_mtx @ Vector((0.0, -0.26, 0.44))
    p_focus = tilt_mtx @ Vector((0.0, -0.11, 0.50))
    _tube(p, p_arm0, p_arm1, 0.015, galv_dark, seg=8)
    _tube(p, p_arm1, p_focus, 0.013, galv_dark, seg=8)
    # LNB receiver housing & weatherproof feed-horn cap pointing back toward dish center
    p_lnb_back = tilt_mtx @ Vector((0.0, -0.13, 0.54))
    p_lnb_tip = tilt_mtx @ Vector((0.0, -0.06, 0.43))
    _tube(p, p_lnb_back, p_focus, 0.032, dark, seg=12)
    _tube(p, p_focus, p_lnb_tip, 0.026, dish_white, seg=12, r2=0.034)
    p.obj("Clutter Dish", coll, bevel=0.006, segments=2)


# Trees, cars and street furniture come from the TypeScript packages (threejs-trees, threejs-vehicles, threejs-props)
# through export_ts_assets.ts and ts_assets.py.


# ---- street node group ------------------------------------------------------------------------------------------------

def build_street_group(mats):
    ng = bpy.data.node_groups.get("GD Street") or bpy.data.node_groups.new("GD Street", "GeometryNodeTree")
    ng.nodes.clear()
    ng.interface.clear()
    t = G.Tree(ng)
    F, I, O, C = "NodeSocketFloat", "NodeSocketInt", "NodeSocketObject", "NodeSocketCollection"
    s = STREET
    G.add_inputs(ng, [
        ("Seed", I, 3, 0, 100000), ("Length", F, s["length"], 10.0, 2000.0), ("Road Width", F, s["road"], 4.0, 40.0),
        ("Sidewalk Width", F, s["sidewalk"], 1.0, 20.0), ("Curb Height", F, s["curb"], 0.0, 1.0),
        ("Cross 1 X", F, s["cross"][0]), ("Cross 2 X", F, s["cross"][1]), ("Cross Width", F, s["cross_width"], 4.0, 40.0),
        ("Block Depth", F, s["depth"], 0.0, 500.0), ("Crosswalk Depth", F, s["crosswalk"], 1.0, 10.0),
        ("Tree Spacing", F, 10.0, 2.0, 100.0), ("Lamp Spacing", F, 20.0, 2.0, 200.0), ("Hydrant Spacing", F, 34.0, 2.0, 500.0),
        ("Car Spacing", F, 6.4, 3.0, 50.0), ("Car Fill", F, 0.6, 0.0, 1.0),
        ("Hydrant", O), ("Stop Sign", O), ("Traffic Light", O), ("Street Lamp", O), ("Trees", C), ("Cars", C),
    ])
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    g = t.node("NodeGroupInput").outputs
    L, RW, SW, CH, RC, CD = g["Length"], g["Road Width"], g["Sidewalk Width"], g["Curb Height"], g["Cross Width"], g["Crosswalk Depth"]
    X = (g["Cross 1 X"], g["Cross 2 X"])
    half_r, half_c = t.mul(RW, 0.5), t.mul(RC, 0.5)
    E = t.add(t.add(half_r, SW), g["Block Depth"])  # half-depth of the whole street block

    def cube(size, at, m=None):
        geo = t.node("GeometryNodeTransform", {"Geometry": t.node("GeometryNodeMeshCube", {"Size": size}).outputs[0],
                                               "Translation": at}).outputs[0]
        return t.node("GeometryNodeSetMaterial", {"Geometry": geo, "Material": m}).outputs[0] if m else geo

    def join(geos):
        j = t.node("GeometryNodeJoinGeometry")
        for x in reversed(geos):
            t.links.new(x, j.inputs[0])
        return j.outputs[0]

    # Raised sidewalk platform with the roads cut out: the cut faces are the curbs.
    platform = cube(t.xyz(L, t.mul(E, 2.0), CH), t.xyz(z=t.mul(CH, 0.5)))
    cutters = [cube(t.xyz(t.add(L, 4.0), RW, 2.0), t.xyz())]
    cutters += [cube(t.xyz(RC, t.add(t.mul(E, 2.0), 4.0), 2.0), t.xyz(x)) for x in X]
    boolean = t.node("GeometryNodeMeshBoolean", {"Mesh 1": platform}, operation="DIFFERENCE", solver="MANIFOLD")
    for c in cutters:
        t.links.new(c, boolean.inputs["Mesh 2"])
    sidewalk = t.node("GeometryNodeSetMaterial", {"Geometry": boolean.outputs["Mesh"], "Material": mats["sidewalk"]}).outputs[0]
    sw_pos = t.sep(t.pos())
    sw_n = t.sep(t.field_on(t.node("GeometryNodeInputNormal").outputs["True Normal"], domain="FACE", kind="FLOAT_VECTOR"))
    sw_top = t.gt(t.abs(sw_n["Z"]), 0.5)
    sw_xface = t.gt(t.abs(sw_n["X"]), t.abs(sw_n["Y"]))
    sw_u = t.mix(sw_top, sw_pos["X"], t.mix(sw_xface, sw_pos["Y"], sw_pos["X"]))
    sw_v = t.mix(sw_top, sw_pos["Y"], sw_pos["Z"])
    sidewalk = t.store(sidewalk, "UVMap", t.xyz(sw_u, sw_v, 0.0), kind="FLOAT2", domain="CORNER")
    asphalt = cube(t.xyz(L, t.mul(E, 2.0), 0.2), t.xyz(z=-0.1), mats["asphalt"])
    asph_sep = t.node("ShaderNodeSeparateXYZ", {0: t.node("GeometryNodeInputPosition").outputs[0]}).outputs
    asphalt = t.store(asphalt, "UVMap", t.xyz(asph_sep["X"], asph_sep["Y"], 0.0), kind="FLOAT2", domain="CORNER")

    def line(count, start, offset):
        return t.node("GeometryNodeMeshLine", {"Count": count, "Start Location": start, "Offset": offset}).outputs[0]

    pos = t.node("GeometryNodeInputPosition").outputs[0]
    sep = t.node("ShaderNodeSeparateXYZ", {0: pos}).outputs
    px, py = sep["X"], sep["Y"]

    def clear_of_crossings(margin):
        """1 where |x - X_i| > half cross width + margin for both crossings."""
        ok = 1.0
        for x in X:
            ok = t.mul(ok, t.gt(t.math("ABSOLUTE", t.sub(px, x)), t.add(half_c, margin)))
        return ok

    def scatter(points, inst, sel, rot=None, scale=None, pick=False, seed_off=0):
        ins = {"Points": points, "Selection": sel, "Instance": inst}
        if pick:
            ins.update({"Pick Instance": True, "Instance Index": t.rand(t.add(g["Seed"], seed_off), kind="INT", lo=0, hi=1000)})
        if rot is not None:
            ins["Rotation"] = rot
        if scale is not None:
            ins["Scale"] = scale
        return t.node("GeometryNodeInstanceOnPoints", ins).outputs[0]

    def obj(name):
        return t.node("GeometryNodeObjectInfo", {"Object": g[name], "As Instance": True}).outputs["Geometry"]

    def coll(name):
        return t.node("GeometryNodeCollectionInfo", {"Collection": g[name], "Separate Children": True,
                                                     "Reset Children": True}).outputs[0]

    paint = []
    period = 6.0  # dash + gap
    dash = cube((3.0, 0.16, 0.012), (0, 0, 0), mats["yellow"])
    centre = line(t.math("FLOOR", t.math("DIVIDE", L, period)), t.xyz(t.fma(L, -0.5, period / 2), 0, 0.006), (period, 0, 0))
    paint.append(scatter(centre, dash, clear_of_crossings(t.add(CD, 1.5))))
    cdash = cube((0.16, 3.0, 0.012), (0, 0, 0), mats["white"])
    for x in X:
        pts = line(t.math("FLOOR", t.math("DIVIDE", t.mul(E, 2.0), period)), t.xyz(x, t.fma(E, -1.0, period / 2), 0.006), (0, period, 0))
        paint.append(scatter(pts, cdash, t.gt(t.math("ABSOLUTE", py), t.add(half_r, t.add(CD, 1.5)))))

    # Zebra crosswalks on all four arms of both crossings.
    step = 1.1
    bar_main = cube(t.xyz(CD, 0.55, 0.012), (0, 0, 0), mats["white"])
    bar_cross = cube(t.xyz(0.55, CD, 0.012), (0, 0, 0), mats["white"])
    n_main = t.add(t.math("FLOOR", t.math("DIVIDE", t.sub(RW, 1.4), step)), 1)
    n_cross = t.add(t.math("FLOOR", t.math("DIVIDE", t.sub(RC, 1.4), step)), 1)
    arm = t.add(t.mul(CD, 0.5), 0.6)
    for x in X:
        for sgn in (-1, 1):
            at = t.fma(t.add(half_c, arm), sgn, x)
            paint.append(scatter(line(n_main, t.xyz(at, t.sub(0.7, half_r), 0.007), (0, step, 0)), bar_main, True))
            paint.append(scatter(line(n_cross, t.xyz(t.sub(t.add(x, 0.7), half_c), t.mul(t.add(half_r, arm), sgn), 0.007),
                                      (step, 0, 0)), bar_cross, True))

    props = []
    for side in (-1, 1):
        def along(spacing, offset, y):
            return line(t.math("FLOOR", t.math("DIVIDE", L, spacing)),
                        t.xyz(t.fma(L, -0.5, t.add(t.mul(spacing, 0.5), offset)), t.mul(y, side), CH), t.xyz(spacing))

        rand_turn = t.xyz(z=t.mul(t.rand(t.add(g["Seed"], 7 + side)), 6.283))
        size = t.rand(t.add(g["Seed"], 11 + side))
        scale = t.node("ShaderNodeCombineXYZ", {"X": t.fma(size, 0.35, 0.85), "Y": t.fma(size, 0.35, 0.85), "Z": t.fma(size, 0.35, 0.85)}).outputs[0]
        props.append(scatter(along(g["Tree Spacing"], 0.0, t.add(half_r, 1.4)), coll("Trees"), clear_of_crossings(2.5),
                             rot=rand_turn, scale=scale, pick=True, seed_off=21 + side))
        facing = t.xyz(z=0.0 if side > 0 else math.pi)  # lamp arms reach toward the road
        props.append(scatter(along(g["Lamp Spacing"], t.mul(g["Tree Spacing"], 0.5), t.add(half_r, 0.6)), obj("Street Lamp"),
                             clear_of_crossings(1.5), rot=facing, scale=(0.68, 0.68, 0.68)))  # TS cobra lamps are 8.9 m
        props.append(scatter(along(g["Hydrant Spacing"], 7.0, t.add(half_r, 0.55)), obj("Hydrant"), clear_of_crossings(1.0)))
        cars = along(g["Car Spacing"], 0.0, t.sub(half_r, 1.3))
        park = t.mul(clear_of_crossings(t.add(CD, 2.6)), t.lt(t.rand(t.add(g["Seed"], 31 + side)), g["Car Fill"]))
        park = t.mul(park, t.lt(t.math("ABSOLUTE", px), t.sub(t.mul(L, 0.5), 9.0)))
        props.append(scatter(cars, coll("Cars"), park, rot=t.xyz(z=math.pi if side > 0 else 0.0), pick=True, seed_off=41 + side))

    # Corner furniture: traffic lights at crossing 1, stop signs at crossing 2, facing oncoming right-hand traffic.
    idx = t.node("GeometryNodeInputIndex").outputs[0]
    sx = t.fma(t.math("MODULO", idx, 2), 2.0, -1.0)
    sy = t.fma(t.math("FLOOR", t.math("DIVIDE", idx, 2)), 2.0, -1.0)
    turn = t.node("GeometryNodeIndexSwitch", {"Index": idx}, data_type="FLOAT")
    turn.index_switch_items.new()
    turn.index_switch_items.new()
    for i, a in enumerate((-90, 0, 180, 90)):
        turn.inputs[i + 1].default_value = math.radians(a)
    for x, name in zip(X, ("Traffic Light", "Stop Sign")):
        corner = t.xyz(t.fma(sx, t.add(half_c, 0.7), x), t.mul(sy, t.add(half_r, 0.7)), CH)
        pts = t.node("GeometryNodePoints", {"Count": 4, "Position": corner}).outputs[0]
        props.append(scatter(pts, obj(name), True, rot=t.xyz(z=turn.outputs[0])))

    t.links.new(join([sidewalk, asphalt] + paint + props), t.node("NodeGroupOutput").inputs["Geometry"])
    G.layout(ng)
    return ng


# ---- city ------------------------------------------------------------------------------------------------------------

def segments():
    s = STREET
    edges = [-s["length"] / 2]
    for x in s["cross"]:
        edges += [x - s["cross_width"] / 2 - s["sidewalk"], x + s["cross_width"] / 2 + s["sidewalk"]]
    edges.append(s["length"] / 2)
    return [(edges[i], edges[i + 1]) for i in range(0, len(edges), 2)]


def plan_lots(seed):
    """Seeded lot packing. Returns [(type, x_centre, side, size, building seed)]; every type appears at least once."""
    rng = random.Random(seed)
    queue = B.TYPES[:]
    rng.shuffle(queue)
    lots, prev = [], None
    for side in (1, -1):
        for a, b in segments():
            x = a + 0.5
            while True:
                room = b - 0.5 - x
                fits = [t for t in B.TYPES if t["nx"][0] * t["cell"][0] <= room and (t is not prev or t["name"] == "Brownstone")]
                if not fits:
                    break
                pending = [t for t in queue if t in fits]
                kind = pending[0] if pending else rng.choices(fits, weights=[t["weight"] for t in fits])[0]
                if kind in queue:
                    queue.remove(kind)
                w = kind["cell"][0]
                nx = rng.randint(kind["nx"][0], min(kind["nx"][1], int(room // w)))
                size = (nx, rng.randint(*kind["ny"]), rng.randint(*kind["nz"]))
                lots.append((kind, x + nx * w / 2, side, size, rng.randint(0, 99999)))
                x += nx * w + (0.0 if kind["name"] == "Brownstone" and rng.random() < 0.7 else rng.uniform(0.6, 2.0))
                prev = kind
    assert not queue, f"lots too short for {[t['name'] for t in queue]}"
    return lots


def build_city(seed):
    P = K.palette()
    lib = collection("Toy Town Library")
    modules = B.build_modules(P, collection("Building Modules", lib))
    clutter = collection("Rooftop Clutter", lib)
    build_clutter(P, clutter)
    trees, cars, props = collection("Trees", lib), collection("Cars", lib), collection("Street Props", lib)
    TS.load_trees(trees)
    TS.load_cars(cars)
    TS.load_props(props)

    mats = {"asphalt": R.road_materials()["asphalt"],
            "sidewalk": mat("Sidewalk", (0.78, 0.76, 0.72), rough=0.8, paving=((0.62, 0.6, 0.57), 0.6)),
            "white": mat("Paint White", (0.95, 0.95, 0.92), rough=0.6), "yellow": mat("Paint Yellow", (0.98, 0.78, 0.15), rough=0.6)}
    street = bpy.data.objects.new("Street", bpy.data.meshes.new("Street"))
    bpy.context.scene.collection.objects.link(street)
    smod = street.modifiers.new("Street", "NODES")
    smod.node_group = build_street_group(mats)
    for k, v in {"Seed": seed, "Hydrant": props.objects["Hydrant"], "Stop Sign": props.objects["Stop Sign"],
                 "Traffic Light": props.objects["Traffic Light"], "Street Lamp": props.objects["Street Lamp"],
                 "Trees": trees, "Cars": cars}.items():
        G.set_input(street, smod, k, v)

    G.build_group()
    town = collection("Buildings", hidden=False)
    front = STREET["road"] / 2 + STREET["sidewalk"]
    buildings = []
    for i, (kind, x, side, size, bseed) in enumerate(plan_lots(seed)):
        ob = G.make_building(f"{i:02d} {kind['name']}", kind, modules[kind["name"]], clutter, bseed, size, town)
        ob.location = (x, side * front, STREET["curb"])
        ob.rotation_euler.z = 0.0 if side > 0 else math.pi
        buildings.append(ob)

    ground = bpy.data.objects.new("Ground", bpy.data.meshes.new("Ground"))
    p = Part()
    p.box((-400, -400, -0.4), (400, 400, -0.02), mat("Lawn", (0.42, 0.62, 0.3), rough=0.9), bevel=False)
    p.bm.to_mesh(ground.data)
    ground.data.materials.append(p.mats[0])
    bpy.context.scene.collection.objects.link(ground)
    return street, buildings


# ---- checks, scene, render -------------------------------------------------------------------------------------------

def instance_counts(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    gs = ob.evaluated_get(dg).evaluated_geometry()
    refs, pc = gs.instance_references(), gs.instances_pointcloud()
    counts = {}
    if pc:
        for d in pc.attributes[".reference_index"].data:
            r = refs[d.value]
            name = r.name if hasattr(r, "name") else "geometry"
            counts[name] = counts.get(name, 0) + 1
    return counts


def check(street, buildings):
    types = {b["building_type"] for b in buildings}
    assert len(types) == 10, f"only {len(types)} building types placed: {sorted(types)}"
    for b in buildings:
        c = instance_counts(b)
        kind = b["building_type"]
        for slot in ("Ground", "Entrance", "Wall", "Cornice", "Roof", "Landmark"):
            if slot == "Ground" and b["size"][0] == 1:
                continue  # a one-bay lot has only the entrance
            if slot == "Roof" and b["roof"] != "flat":
                continue  # pitched roofs are generated meshes, not Roof modules
            assert c.get(f"{kind} {slot}", 0) > 0, f"{b.name}: no {slot} ({c})"
        assert c[f"{kind} Landmark"] == 1, f"{b.name}: {c[f'{kind} Landmark']} landmarks"
        assert c[f"{kind} Entrance"] == 1, f"{b.name}: {c[f'{kind} Entrance']} entrances"
        assert instance_counts(b) == c, f"{b.name}: not deterministic"
    s = instance_counts(street)
    for name in ("Hydrant", "Stop Sign", "Traffic Light", "Street Lamp"):
        assert s.get(name, 0) > 0, f"street has no {name}: {s}"
    assert s["Stop Sign"] == 4 and s["Traffic Light"] == 4, s
    assert sum(v for k, v in s.items() if k.startswith("Car ")) > 6, s
    assert sum(v for k, v in s.items() if k.startswith("Tree ")) > 6, s
    print("buildings:", {t: sum(1 for b in buildings if b["building_type"] == t) for t in sorted(types)})
    print("forms:", sorted({(b["building_type"], b["footprint"], b["roof"]) for b in buildings}))
    print("street:", s)
    print("check: ok")


def look_at(cam, eye, target):
    cam.location = eye
    cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()


def setup_scene():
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
            print("look:", look)
            break
        except TypeError:
            pass
    # The camera sees a vivid sky; the scene is lit by a softer, less blue ambient.
    world = bpy.data.worlds.new("Toy Sky")
    sc.world = world
    nt = world.node_tree
    ambient = nt.nodes["Background"]
    ambient.inputs["Color"].default_value, ambient.inputs["Strength"].default_value = (0.62, 0.72, 0.9, 1), 0.55
    sky = nt.nodes.new("ShaderNodeBackground")
    sky.inputs["Color"].default_value, sky.inputs["Strength"].default_value = (0.3, 0.6, 1.0, 1), 1.1
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(nt.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"], mix.inputs[0])
    nt.links.new(ambient.outputs[0], mix.inputs[1])
    nt.links.new(sky.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], nt.nodes["World Output"].inputs["Surface"])
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    sun.data.energy, sun.data.angle, sun.data.color = 5.5, math.radians(3), (1.0, 0.9, 0.76)
    sun.rotation_euler = (math.radians(52), 0, math.radians(-38))
    sc.collection.objects.link(sun)
    cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
    sc.collection.objects.link(cam)
    sc.camera = cam
    return cam


SHOTS = {
    "aerial": dict(eye=(-80, -105, 78), target=(2, 4, 4), lens=38),
    "street": dict(eye=(-84, -0.4, 4.4), target=(-40, 3.0, 8.5), lens=26),
    "crossing": dict(eye=(30, -26, 12), target=(46, 6, 4), lens=26),
}


def render(cam, prefix, shots=SHOTS):
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = 1920, 1080
    for name, shot in shots.items():
        look_at(cam, shot["eye"], shot["target"])
        cam.data.lens, cam.data.clip_end = shot["lens"], 3000
        sc.render.filepath = f"{prefix}-{name}.png"
        bpy.ops.render.render(write_still=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=3)
    ap.add_argument("--save")
    ap.add_argument("--render", help="output prefix; writes <prefix>-<shot>.png")
    ap.add_argument("--shots", default=",".join(SHOTS))
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    for ob in list(bpy.data.objects):  # start from an empty scene
        bpy.data.objects.remove(ob)
    street, buildings = build_city(a.seed)
    cam = setup_scene()
    if a.check:
        check(street, buildings)
    if a.render:
        render(cam, a.render, {k: SHOTS[k] for k in a.shots.split(",")})
    if a.save:
        bpy.ops.wm.save_as_mainfile(filepath=a.save)


if __name__ == "__main__":
    main()
